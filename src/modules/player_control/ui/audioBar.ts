/**
 * 播放器底部的音频可视化（条形 / 折线两种模式）。
 *
 * 每次调用 `pc_aubar()` 会先作废旧的可视化循环（代数令牌）再启动新的
 * requestAnimationFrame 循环；当 `aubarstop` 被置 true、
 * 或可视化被关闭、或播放器停止时自动退出。
 */
import { useConfigStore } from '@/stores/config';
import { ensureHDRCanvas, tickHDRCanvas } from '@/modules/hdr/canvasHDR';
import { useRuntimeStore } from '@/stores/runtime';
import { elements } from '@/utils/elementManager';

const config = useConfigStore();
const runtimeStore = useRuntimeStore();

import { AUDIO_BAR_COUNT } from '../constants';
import { PLAYER_STATE } from '../types';

/**
 * 可视化循环的代数令牌。pc_aubar 每次启动都会递增；
 * 旧代数的循环在下一帧检测到换代后直接退出。
 * 若只依赖 aubarstop 标志，新调用把它重置为 false 会让旧链永不退出，
 * 媒体事件频繁触发时会叠加出多个常驻 rAF 循环。
 */
let currentGeneration = 0;
/** 当前挂起的 rAF 请求 id，新循环启动前用于取消旧请求 */
let pendingRafId: number | null = null;
/** 布局未就绪时的重试帧数上限（约 2 秒），防止布局长期不就绪时每帧重入 */
const MAX_LAYOUT_RETRIES = 120;
let layoutRetries = 0;

/** 当前可视化的布局上下文（整个应用只有一个 aubar 画布） */
let activeLayout: {
    full: HTMLElement;
    usage: HTMLElement;
    aubar: HTMLCanvasElement;
} | null = null;
/** 布局变化观察者：标题文字长度改变 min-content 宽度时自动同步 canvas 尺寸 */
let layoutObserver: ResizeObserver | null = null;
/** jsdom 等环境没有 ResizeObserver，回退为每帧轮询 */
const hasResizeObserver = typeof ResizeObserver !== 'undefined';

/**
 * 循环退出时释放布局观察并清空布局引用：
 * 否则 observer 在可视化停止后仍常驻挂载，持有 full/usage/aubar 的
 * 强引用（DOM 重建后引用变陈旧），布局变化时还在做无意义的尺寸同步。
 * 下次 pc_aubar 启动会重新 observe。
 */
function releaseLayoutObserver(): void {
    layoutObserver?.disconnect();
    activeLayout = null;
}

/** 按容器布局同步 canvas 尺寸（含 backing store） */
function syncCanvasSize(): void {
    if (!activeLayout) return;
    const { full, usage, aubar } = activeLayout;
    const newHeight = full.clientHeight - usage.clientHeight;
    const newWidth = usage.clientWidth;
    if (newHeight > 0 && newWidth > 0 && (newWidth !== aubar.width || newHeight !== aubar.height)) {
        aubar.width = newWidth;
        aubar.height = newHeight;
        aubar.style.width = `${newWidth}px`;
        aubar.style.height = `${newHeight}px`;
    }
}

/** 挂起下一帧并记录 id，便于新循环启动前取消 */
function scheduleNext(frame: () => void): void {
    pendingRafId = requestAnimationFrame(() => {
        pendingRafId = null;
        frame();
    });
}

/**
 * 渲染循环是否应当继续。
 * （停止标志位、配置项、播放状态任意一个失效都退出。）
 */
function shouldContinueDrawing(): boolean {
    return (
        !runtimeStore.playerInfo.aubarstop &&
        Boolean(config.player_control_visualaudiobar) &&
        runtimeStore.playerInfo.playerState !== PLAYER_STATE.STOPPED
    );
}

/**
 * 启动音频可视化（柱状图或折线）。
 */
export function pc_aubar(): void {
    const full = elements.playerControl.thumbnailWrap;
    const usage = elements.playerControl.info;
    const aubar = elements.playerControl.aubar;
    if (!aubar || !full || !usage) return;

    const rgbbg = aubar.getContext('2d');
    if (!rgbbg) return;

    // 作废上一代循环：先换代，再取消其挂起的 rAF
    const generation = ++currentGeneration;
    if (pendingRafId !== null) {
        cancelAnimationFrame(pendingRafId);
        pendingRafId = null;
    }

    // 沿用 main 分支的尺寸算法：让 CSS 把 .info 约束为 min-content（最长
    // 文本行宽），canvas 用 JS 显式 style.width 覆盖父级约束，从而：
    //   标题文字变长/变短 → .info 的 min-content 变化 →
    //   usage.clientWidth 变化 → canvas style.width 跟着变。
    const height = full.clientHeight - usage.clientHeight;
    const width = usage.clientWidth;
    if (height <= 0) {
        // 布局尚未完成，等下一帧再试（有上限）
        if (layoutRetries < MAX_LAYOUT_RETRIES) {
            layoutRetries += 1;
            scheduleNext(pc_aubar);
        }
        return;
    }
    layoutRetries = 0;

    aubar.width = width;
    aubar.height = height;
    aubar.style.width = `${width}px`;
    aubar.style.height = `${height}px`;

    // HDR 显示层（WebGPU）：注册幂等，tick 在 draw/drawline 每帧末尾
    void ensureHDRCanvas('pc-aubar', aubar);

    runtimeStore.updatePlayerInfo({ aubarstop: false });

    // 布局同步改由 ResizeObserver 推送，不再每帧读 clientHeight（强制布局）。
    // 断开重连：pc_aubar 可能在 DOM 结构变化后以新的元素被调用。
    activeLayout = { full, usage, aubar };
    if (hasResizeObserver) {
        layoutObserver ??= new ResizeObserver(() => syncCanvasSize());
        layoutObserver.disconnect();
        layoutObserver.observe(full);
        layoutObserver.observe(usage);
    }

    const draw = (): void => {
        if (generation !== currentGeneration) return; // 已被新循环取代
        if (!hasResizeObserver) syncCanvasSize();
        rgbbg.clearRect(0, 0, aubar.width, aubar.height);
        const barWidth = aubar.width / AUDIO_BAR_COUNT;
        rgbbg.fillStyle = 'rgb(' + runtimeStore.playerInfo.fontcolor + ')';

        const { audioLeft, audioRight } = runtimeStore.playerInfo;

        for (let i = 0; i < AUDIO_BAR_COUNT; ++i) {
            // 变化幅度/增益已在全局 DSP 链（audioVisualizer）应用，直接画目标高度
            const bar = ((audioLeft[i] ?? 0) + (audioRight[i] ?? 0)) / 2;
            const actualHeight = Math.min(aubar.height * Math.min(bar, 1), aubar.height);

            rgbbg.fillRect(barWidth * i, aubar.height - actualHeight, barWidth, actualHeight);
        }

        tickHDRCanvas('pc-aubar');
        if (shouldContinueDrawing()) {
            scheduleNext(draw);
        } else {
            rgbbg.clearRect(0, 0, aubar.width, aubar.height);
            // 层不拆除：清空后同步一次（拷到透明），换歌/暂停重启循环后内容恢复。
            // 拆了再注册要过 pending 异步激活，中间任何一环断了层就丢
            releaseLayoutObserver();
            tickHDRCanvas('pc-aubar');
        }
    };

    const drawline = (): void => {
        if (generation !== currentGeneration) return; // 已被新循环取代
        if (!hasResizeObserver) syncCanvasSize();
        rgbbg.clearRect(0, 0, aubar.width, aubar.height);
        rgbbg.lineWidth = 2;
        rgbbg.strokeStyle = 'rgb(' + runtimeStore.playerInfo.fontcolor + ')';
        const spacing = aubar.width / AUDIO_BAR_COUNT;

        const { audioLeft, audioRight } = runtimeStore.playerInfo;

        rgbbg.beginPath();

        const heights: number[] = [];
        for (let i = 0; i < AUDIO_BAR_COUNT; ++i) {
            // 变化幅度/增益已在全局 DSP 链应用，直接取目标高度
            const amplitude = ((audioLeft[i] ?? 0) + (audioRight[i] ?? 0)) / 2;
            const targetHeight = aubar.height - aubar.height * Math.min(amplitude, 1);
            heights.push(Math.max(0, Math.min(targetHeight, aubar.height)));
        }

        if (heights.length < 2) {
            if (shouldContinueDrawing()) {
                scheduleNext(drawline);
            } else {
                releaseLayoutObserver();
            }
            return;
        }

        rgbbg.moveTo(0, heights[0] ?? 0);

        // 用 Catmull-Rom → 三次贝塞尔 转换实现平滑折线
        for (let i = 0; i < heights.length - 1; i++) {
            const x0 = i > 0 ? spacing * (i - 1) : 0;
            const y0 = heights[i - 1] ?? heights[0] ?? 0;
            const x1 = spacing * i;
            const y1 = heights[i] ?? 0;
            const x2 = spacing * (i + 1);
            const y2 = heights[i + 1] ?? 0;
            const x3 = i < heights.length - 2 ? spacing * (i + 2) : x2;
            const y3 = heights[i + 2] ?? y2;

            const cp1x = x1 + (x2 - x0) / 6;
            const cp1y = y1 + (y2 - y0) / 6;
            const cp2x = x2 - (x3 - x1) / 6;
            const cp2y = y2 - (y3 - y1) / 6;

            rgbbg.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x2, y2);
        }

        rgbbg.stroke();

        tickHDRCanvas('pc-aubar');
        if (shouldContinueDrawing()) {
            scheduleNext(drawline);
        } else {
            rgbbg.clearRect(0, 0, aubar.width, aubar.height);
            releaseLayoutObserver();
            tickHDRCanvas('pc-aubar');
        }
    };

    const playerControlBarline = config.player_control_barline;
    const playerControlVisualaudiobar = config.player_control_visualaudiobar;

    if (playerControlVisualaudiobar && playerControlBarline == 2) {
        drawline();
    } else if (playerControlVisualaudiobar && playerControlBarline == 1) {
        draw();
    }
}
