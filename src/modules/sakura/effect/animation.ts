/**
 * 动画主循环 + 启停控制
 *
 * animate() 由 requestAnimationFrame 驱动，每帧调用 renderScene。
 * WebGL 画布 #sakura 以 preserveDrawingBuffer 直接作为显示画布，
 * 不再每帧把内容拷贝到 2D 画布（旧实现的全屏 drawImage 是开启樱花
 * 时最大的单项渲染开销）。
 *
 * 暴露 stepAnimation 用于樱花关闭时按需启动一帧。
 */

import { renderScene } from '../render/scene';
import { renderSakuraHDRFrame } from '../render/hdrDisplay';
import { getAnimating, getRafRunning, setAnimating, setRafRunning, timeInfo } from '../state/state';

/** 单帧入口 */
function render(): void {
    renderScene();
    // HDR 显示层（WebGPU）：未激活时是零开销 no-op
    renderSakuraHDRFrame();
}

/** 推进时间信息并渲染一帧 */
function advanceTime(): void {
    const now = Date.now();
    timeInfo.elapsed = (now - timeInfo.start) / 1000.0;
    timeInfo.delta = (now - timeInfo.prev) / 1000.0;
    timeInfo.prev = now;

    render();
}

/** 如果动画未运行则启动（樱花隐藏期间被外部 setter 关闭后可重新激活） */
export function stepAnimation(): void {
    if (!getAnimating()) animate();
}

/** 启动 RAF 循环（防重入：同一时刻只有一个 RAF 循环在运行） */
export function animate(): void {
    if (getRafRunning()) return;
    setRafRunning(true);

    advanceTime();

    if (getAnimating()) {
        requestAnimationFrame(function tick() {
            advanceTime();

            if (getAnimating()) {
                requestAnimationFrame(tick);
            } else {
                setRafRunning(false);
            }
        });
    } else {
        setRafRunning(false);
    }
}

export { getAnimating, setAnimating };

/** 切换动画状态：开启时启动一帧；可选更新元素文本（"Start"/"Stop"） */
export function toggleAnimation(elm?: HTMLElement): void {
    setAnimating(!getAnimating());
    if (getAnimating()) animate();
    if (elm) {
        elm.innerHTML = getAnimating() ? 'Stop' : 'Start';
    }
}
