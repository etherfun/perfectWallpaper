/**
 * PWLine 共享模块状态
 *
 * 从 `line/PWLine.ts` 拆出的模块级变量与惰性 store 访问器，
 * 由同目录其他模块 import 共享（对象属性可写，行为与拆分前一致）。
 */

import { useRuntimeStore } from '@/stores/runtime';

/** Lazy accessor — defers store resolution until first use (avoids Pinia init order issues). */
export function rt() {
    return useRuntimeStore();
}

// Global canvas and context
export const state: {
    w: number;
    h: number;
    minW: number;
    maxW: number;
    CanLine: HTMLCanvasElement;
    CTXLine: CanvasRenderingContext2D;
    color: string | CanvasGradient;
    originX: number;
    originY: number;
    lineR: number;
    sw: number;
    /** 彩虹模式固定色相时的 gradient 缓存（几何变化才重建） */
    rainbowGradient: CanvasGradient | null;
    gradX: number;
    gradY: number;
    gradR: number;
    hue1: number;
    hue2: number;
    hue3: number;
    hue4: number;
    hue5: number;
    hue6: number;
    hue7: number;
    hue8: number;
    hue9: number;
    hue10: number;
    hue: number;
} = {
    w: 0,
    h: 0,
    minW: 0,
    maxW: 0,
    CanLine: undefined as unknown as HTMLCanvasElement,
    CTXLine: undefined as unknown as CanvasRenderingContext2D,
    color: undefined as unknown as string | CanvasGradient,
    originX: 0,
    originY: 0,
    lineR: 0,
    sw: 0,
    rainbowGradient: null,
    // NaN 使首次几何比较必然失败，强制构建首个 gradient
    gradX: NaN,
    gradY: NaN,
    gradR: NaN,
    hue1: 0,
    hue2: 25,
    hue3: 50,
    hue4: 75,
    hue5: 100,
    hue6: 125,
    hue7: 150,
    hue8: 175,
    hue9: 200,
    hue10: 225,
    hue: 0,
};
