/**
 * PWLine 颜色逻辑：颜色模式样式设置与节奏色获取
 *
 * 从 `line/PWLine.ts` 拆出的 setCTXLine / getColor。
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
 * Set the canvas context style based on color mode
 */
export function setCTXLine(): void {
    // 整个函数只用一个 store 快照，避免每帧 20+ 次 Pinia 查找
    const param = rt().PWLineParam;

    switch (param.ColorMode) {
        case 1:
            state.CTXLine.strokeStyle = param.color;
            state.CTXLine.shadowColor = param.blurColor;
            break;
        case 2:
            if (state.hue > 255) {
                param.TagNow *= -1;
                state.hue = 255;
            }
            if (state.hue < 0) {
                param.TagNow *= -1;
                state.hue = 0;
            }
            state.color = `hsl(${state.hue},90%,50%)`;
            state.hue += param.TagNow / param.GradientRate;

            if (param.SolidColorGradient) {
                state.CTXLine.strokeStyle = state.color;
            } else {
                state.CTXLine.strokeStyle = param.color;
            }
            if (param.BlurColorGradient) {
                state.CTXLine.shadowColor = state.color as string;
            } else {
                state.CTXLine.shadowColor = param.blurColor;
            }
            break;
        case 3:
            {
                state.originX = state.maxW * param.LineX;
                state.originY = state.minW * param.LineY;
                const gradientRadius = state.lineR > 0 ? state.lineR : state.minW / 2;

                // 几何与颜色都固定时复用上一帧 gradient（colorStop 创建后不可变）
                if (
                    !param.ColorRhythm &&
                    state.rainbowGradient &&
                    state.gradX === state.originX &&
                    state.gradY === state.originY &&
                    state.gradR === gradientRadius
                ) {
                    state.color = state.rainbowGradient;
                    state.CTXLine.fillStyle = state.color;
                    state.CTXLine.strokeStyle = state.color;
                    state.CTXLine.shadowColor = param.blurColor;
                    break;
                }

                const rainbow = state.CTXLine.createRadialGradient(
                    state.originX,
                    state.originY,
                    0,
                    state.originX,
                    state.originY,
                    gradientRadius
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
                state.rainbowGradient = rainbow;
                state.gradX = state.originX;
                state.gradY = state.originY;
                state.gradR = gradientRadius;
                state.color = rainbow;
                state.CTXLine.fillStyle = state.color;
                state.CTXLine.strokeStyle = state.color;
                state.CTXLine.shadowColor = param.blurColor;
            }
            break;
    }
}

/**
 * Get color based on case value for color rhythm effect
 * （dh 为每步色相增量，由调用方计算一次传入，避免 10 次重复的 store 读取）
 */
export function getColor(casev: number, dh: number): string {
    const key = HUE_KEYS[casev - 1] ?? 'hue1';
    const hue = state[key];
    state[key] = (hue + dh) % 255;
    return `hsl(${hue},90%,50%)`;
}
