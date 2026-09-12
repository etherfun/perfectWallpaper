/**
 * 樱花 HDR 显示层（WebGPU rgba16float + extended toneMapping）
 *
 * 背景（实测，hdr-test/canvas-hdr.html，Chrome 146 / Edge 2026-09）：
 * WebGL 上下文无 HDR 色彩空间可用（rec2100-hlg 不在稳定版枚举里，赋值抛错），
 * WebGPU 的 rgba16float 画布 + display-p3 + toneMapping extended 可以把
 * 线性值 >1 的部分直出 HDR 亮度（无需 flag）。
 *
 * 架构：现有 WebGL 渲染管线原样保留（#sakura 画布），每帧渲染后经共享
 * 管理器（hdr/canvasHDR.ts）拷贝源内容、在编码域 × HDR 倍率（与文字 HDR
 * 同一变换、同一倍率源，随强度滑条即时同步）后经 extended toneMapping
 * 输出到 #sakura-hdr。探测不过/失败自动停用，回到 #sakura 直显
 * （激活期间源画布由管理器隐藏，防止同一内容双绘）。
 */

import {
    ensureHDRCanvas,
    isHDRCanvasActive,
    removeHDRCanvas,
    tickHDRCanvas,
} from '@/modules/hdr/canvasHDR';

const KEY = 'sakura';

/** HDR 显示层是否处于激活状态（#sakura-hdr 正在接管显示） */
export function isSakuraHDRDisplayActive(): boolean {
    return isHDRCanvasActive(KEY);
}

/** 幂等初始化：探测 + 建显示画布。返回是否激活。 */
export function ensureSakuraHDRDisplay(source: HTMLCanvasElement): Promise<boolean> {
    return ensureHDRCanvas(KEY, source);
}

/** 拆除显示层（樱花关闭时调用），恢复 #sakura 直显 */
export function removeSakuraHDRDisplay(): void {
    removeHDRCanvas(KEY);
}

/** 每帧调用（renderScene 之后）：未激活时是零开销 no-op */
export function renderSakuraHDRFrame(): void {
    tickHDRCanvas(KEY);
}
