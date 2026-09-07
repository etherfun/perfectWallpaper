/**
 * 流体旋转动画驱动（JS 节流版）
 *
 * 为什么不用 CSS 动画：4 个 canvas 的旋转是 SVG 位移滤镜（挂在
 * .fluid-effect-rect 上）的输入——输入每帧变化就强制滤镜链每帧重跑，
 * 同时 wrapper 的 backdrop-filter 也因内容变化每帧重新模糊。CSS 动画
 * 以显示刷新率（60Hz+）推进，等于让最贵的两个每帧开销跑满刷新率。
 *
 * 旋转本身极慢（canvas 6°/s、rect 2.4°/s），以 30fps 量化完全不可感知，
 * 却把滤镜重跑与 backdrop 重模糊的频率减半。两段旋转都改为合成器友好的
 * transform 写入，由单个 rAF 循环驱动。
 *
 * 暂停：WE 暂停时 body 会挂 .paused class（player_control/state 切换），
 * 循环每 tick 检查，暂停期间不再写 transform（等价于原 body.paused
 * CSS 规则暂停动画的行为）。
 */

import { ANIMATION_DELAYS } from './canvasLayout';

/** 旋转更新的节流帧率：30fps 对 6°/s 的旋转 = 每步 0.2°，视觉平滑 */
const THROTTLE_MS = 1000 / 30;

/** canvas 旋转周期（原 fluid-block-rotate 60s linear，0→360deg） */
const CANVAS_PERIOD_MS = 60_000;
/** rect 旋转周期（原 fluid-container-rotate 150s linear，0→-360deg） */
const RECT_PERIOD_MS = 150_000;
/** rect 的固定缩放（原 keyframes 里带 scale(1.2)） */
const RECT_SCALE = 1.2;

/**
 * t 时刻的旋转角（度，[0, 360)）。
 * phaseOffsetMs 模拟 CSS 负 animation-delay：delay -5s 等价于
 * t=0 时动画已进行 5s（+30°）。
 */
export function rotationAngleDeg(elapsedMs: number, periodMs: number, phaseOffsetMs: number): number {
    const progressed = ((elapsedMs + phaseOffsetMs) % periodMs + periodMs) % periodMs;
    return (progressed / periodMs) * 360;
}

export interface RotationDriver {
    stop: () => void;
}

/**
 * 启动旋转驱动循环。
 * @param rect 滤镜宿主元素（反向慢速旋转）
 * @param canvases 2x2 网格画布（正向旋转，相位错开）
 * @param isPaused 每 tick 轮询的暂停信号
 */
export function startFluidRotationDriver(
    rect: HTMLElement | null,
    canvases: HTMLCanvasElement[],
    isPaused: () => boolean
): RotationDriver {
    // 无宿主元素（测试 mock / 异常布局）直接返回空驱动
    if (!rect) return { stop: () => {} };

    let rafId: number | null = null;
    let lastWrite = 0;
    let stopped = false;

    const tick = (now: number): void => {
        if (stopped) return;
        rafId = requestAnimationFrame(tick);
        // 节流：两次写入间隔不足 THROTTLE_MS 时跳过本帧
        if (now - lastWrite < THROTTLE_MS) return;
        lastWrite = now;

        if (isPaused()) return;

        const t = performance.now();
        const rectAngle = -rotationAngleDeg(t, RECT_PERIOD_MS, 0);
        rect.style.transform = `scale(${RECT_SCALE}) rotate(${rectAngle.toFixed(2)}deg)`;

        for (let i = 0; i < canvases.length; i++) {
            const canvas = canvases[i];
            if (!canvas) continue;
            // ANIMATION_DELAYS 为负值（-5/-10/-15s），与原 CSS 负 delay 语义一致
            const phase = -(ANIMATION_DELAYS[i] ?? 0) * 1000;
            const angle = rotationAngleDeg(t, CANVAS_PERIOD_MS, phase);
            canvas.style.transform = `rotate(${angle.toFixed(2)}deg)`;
        }
    };

    rafId = requestAnimationFrame(tick);

    return {
        stop: () => {
            stopped = true;
            if (rafId !== null) {
                cancelAnimationFrame(rafId);
                rafId = null;
            }
        },
    };
}
