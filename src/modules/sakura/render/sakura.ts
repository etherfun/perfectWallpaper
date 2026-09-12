/**
 * 樱花效果主入口
 *
 * 对外暴露：
 *   sakuraReLoadEffect       重新编译效果库（亮度等参数变化时）
 *   sakuraResize             触发窗口尺寸重置
 *   sakuraLoad               初始化 WebGL 上下文并启动场景
 *   removesakura             把当前帧快照到隐藏的 2D 画布（防御性保留）
 *   initSakura              注册 window load 事件（模块加载时自动执行一次）
 *   applySakuraTransparency 设置 #sakura（显示画布）的 CSS opacity
 *
 * 显示架构：WebGL 画布 #sakura 以 preserveDrawingBuffer 直接显示；
 * #sakurashow 仅作隐藏的快照缓冲，不再参与每帧渲染。
 *
 * 模块加载时自动调用 initSakura()，bundle.ts 只需 import './sakura' 即可挂载。
 */

import { useConfigStore } from '@/stores/config';
import { debugLogger } from '@/utils/logger';

import { animate } from '../effect/animation';
import { createEffectLib } from '../effect/effects';
import { gl, setAnimating, setGl, timeInfo } from '../state/state';
import { makeCanvasFullScreen, makeCanvasHide } from './canvas';
import { ensureSakuraHDRDisplay } from './hdrDisplay';
import { createScene, initScene, onResize, setViewports } from './scene';

// HDR 显示层的开关由 useSakuraProperties 在樱花 show/hide 分支调用
export { ensureSakuraHDRDisplay, removeSakuraHDRDisplay } from './hdrDisplay';

const config = useConfigStore();

/** 重新编译效果库（sakura_back_light 改变时） */
export function sakuraReLoadEffect(): void {
    setAnimating(false);
    createEffectLib();
    setAnimating(true);
    // animate() 内部有 rafRunning 防重入：循环仍在跑时是 no-op；
    // 循环已停（如隐藏期间改参数）时负责重启，避免动画冻结
    animate();
}

/** 触发窗口尺寸重置（粒子数量变化时） */
export function sakuraResize(): void {
    setAnimating(false);
    onResize();
    setAnimating(true);
    // 同 sakuraReLoadEffect：循环不在跑时重启，修复改粒子数后动画冻结
    animate();
}

/** 初始化 WebGL 上下文并启动场景 */
export function sakuraLoad(): void {
    // Phase 7 保护：canvas 元素从 index.html 迁移至 Sakura.vue，
    // window.load / onMounted 都可能触发此函数。gl 非空表示已初始化，跳过。
    if (gl) return;

    // showSakura 关闭时不创建 WebGL 上下文/场景/rAF。WE 首帧推送早于
    // window.load 时，Sakura.vue 的 mount 隐藏分支已执行，但 load 监听仍会
    // 无条件走到这里并启动常驻渲染循环；在此统一门控（默认开启/未推送时
    // 不受影响），用户重新启用时 property handler 会带着新值再调本函数。
    if (config.showSakura === false) return;

    const canvasshow = document.getElementById('sakurashow') as HTMLCanvasElement | null;
    const canvas = document.getElementById('sakura') as HTMLCanvasElement | null;

    if (!canvas || !canvasshow) {
        // window.load 早于 Vue mount 时画布尚不存在属预期时序，
        // Sakura.vue 的 onMounted 会补一次 sakuraLoad，这里只记 info
        debugLogger.info('[Sakura] Canvas elements not ready yet (will retry on mount)', {
            hasSakura: !!canvas,
            hasSakurashow: !!canvasshow,
        });
        return;
    }

    try {
        makeCanvasFullScreen(canvas, canvasshow);
        // preserveDrawingBuffer：rAF 暂停（WE 暂停/被全屏应用遮挡）期间页面
        // 仍会因其他元素更新而重合成，无此选项 WebGL 画布会被清成透明，
        // 这正是旧实现每帧把 WebGL 拷贝到 2D 画布的原因。开启后帧内容
        // 常驻，#sakura 可直接作为显示画布。
        setGl(canvas.getContext('webgl', { preserveDrawingBuffer: true }));
    } catch (e: unknown) {
        const errMsg = e instanceof Error ? e.message : String(e);
        // 不用 alert()：壁纸环境里原生弹窗会阻塞整个 CEF 渲染进程
        debugLogger.error('[Sakura] WebGL not supported: ' + errMsg, { error: e });
        return;
    }

    if (!gl) {
        debugLogger.error('[Sakura] Failed to get WebGL context', null);
        return;
    }

    setViewports();
    createScene();
    initScene();

    timeInfo.start = Date.now();
    timeInfo.prev = timeInfo.start;

    animate();

    // HDR 显示层（WebGPU）：探测通过且 HDR 开启时接管显示（异步，不阻塞首帧）。
    // 失败/不支持时保持 #sakura 直显，行为与关闭 HDR 完全一致。
    void ensureSakuraHDRDisplay(canvas);
}

/** 把当前 WebGL 帧快照到隐藏的 2D 画布（樱花切换为显示/恢复播放时调用，防御性保留） */
export function removesakura(): void {
    const raw = document.getElementById('sakura') as HTMLCanvasElement | null;
    const showCanvas = document.getElementById('sakurashow') as HTMLCanvasElement | null;
    const ctx = showCanvas?.getContext('2d') ?? null;
    if (!ctx || !raw) return;

    if (raw.width > 0 && config.showSakura) {
        ctx.drawImage(
            raw,
            0,
            0,
            window.innerWidth,
            window.innerHeight,
            0,
            0,
            window.innerWidth,
            window.innerHeight
        );
    }
}

/** 注册 window load 事件；模块加载时即执行 */
export function initSakura(): void {
    window.addEventListener('load', sakuraLoad);
}

/** 把 #sakura（显示画布）的 opacity 设为 config.sakura_transparency */
export function applySakuraTransparency(): void {
    const transparency = config.sakura_transparency;
    const canvas = document.getElementById('sakura') as HTMLCanvasElement | null;
    if (canvas) {
        canvas.style.opacity = String(transparency);
    }
    // HDR 显示层接管时透明度同步到 #sakura-hdr
    const hdrCanvas = document.getElementById('sakura-hdr');
    if (hdrCanvas) {
        hdrCanvas.style.opacity = String(transparency);
    }
}

// 保留 canvas 显隐工具的对外可访问性（propertyHandler 也用得到）
export { makeCanvasFullScreen, makeCanvasHide };

// 模块加载即注册 load 监听器（与原文件底部 initSakura() 调用一致）
initSakura();
