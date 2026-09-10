/**
 * PWCircle 颜色逻辑：颜色模式样式设置与节奏色获取
 *
 * 从 `circle/PWCircle.ts` 拆出的 setCan（getColor 为模块私有）。
 */

import { rt, state } from './state';

const HUE_KEYS = [
    'hue1',
    'hue2',
    'hue3',
    'hue4',
    'hue5',
    'hue6',
    'hue7',
    'hue8',
    'hue9',
    'hue10',
] as const;

/**
 * Set canvas context style based on color mode
 */
export function setCan(): void {
    if (!state.ctx) return;

    // 整个函数只用一个 store 快照，避免每帧 20+ 次 Pinia 查找
    const param = rt().param;

    switch (param.ColorMode) {
        case 1:
            state.ctx.strokeStyle = param.color;
            state.ctx.shadowColor = param.blurColor;
            break;
        case 2:
            {
                if (state.hue > 255) {
                    param.TagNow *= -1;
                    state.hue = 255;
                }
                if (state.hue < 0) {
                    param.TagNow *= -1;
                    state.hue = 0;
                }
                const color = `hsl(${state.hue},90%,50%)`;
                state.hue += param.TagNow / param.GradientRate;

                if (param.SolidColorGradient) {
                    state.ctx.strokeStyle = color;
                } else {
                    state.ctx.strokeStyle = param.color;
                }
                if (param.BlurColorGradient) {
                    state.ctx.shadowColor = color;
                } else {
                    state.ctx.shadowColor = param.blurColor;
                }
            }
            break;
        case 3:
            {
                const ranX = (state.rainRad / 3) * Math.cos(state.roh) + state.w;
                const ranY = (state.rainRad / 3) * Math.sin(state.roh) + state.h;
                state.roh = (state.roh + Math.PI / 300) % (2 * Math.PI);
                state.circleX = state.w * param.cX;
                state.circleY = state.h * param.cY;
                // 外圈中心随 roh 逐帧漂移（视觉效果本体），gradient 无法跨帧复用
                const rainbow = state.ctx.createRadialGradient(
                    state.circleX,
                    state.circleY,
                    0,
                    ranX / 2,
                    ranY / 2,
                    state.w / 3
                );

                if (param.ColorRhythm) {
                    const dh = param.TagNow / param.GradientRate;
                    rainbow.addColorStop(0.1, getColor(10, dh));
                    rainbow.addColorStop(0.2, getColor(9, dh));
                    rainbow.addColorStop(0.3, getColor(8, dh));
                    rainbow.addColorStop(0.4, getColor(7, dh));
                    rainbow.addColorStop(0.5, getColor(6, dh));
                    rainbow.addColorStop(0.6, getColor(5, dh));
                    rainbow.addColorStop(0.7, getColor(4, dh));
                    rainbow.addColorStop(0.8, getColor(3, dh));
                    rainbow.addColorStop(0.9, getColor(2, dh));
                    rainbow.addColorStop(1.0, getColor(1, dh));
                } else {
                    rainbow.addColorStop(0, 'magenta');
                    rainbow.addColorStop(0.25, 'blue');
                    rainbow.addColorStop(0.5, 'green');
                    rainbow.addColorStop(0.75, 'yellow');
                    rainbow.addColorStop(1.0, 'red');
                }
                state.ctx.fillStyle = rainbow;
                state.ctx.strokeStyle = rainbow;
                state.ctx.shadowColor = param.blurColor;
            }
            break;
    }
}

/**
 * Get color based on case value for color rhythm effect
 * （dh 为每步色相增量，由调用方计算一次传入，避免 10 次重复的 store 读取）
 */
function getColor(casev: number, dh: number): string {
    const key = HUE_KEYS[casev - 1] ?? 'hue1';
    const hue = state[key];
    state[key] = (hue + dh) % 255;
    return `hsl(${hue},90%,50%)`;
}
