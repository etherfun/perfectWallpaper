/**
 * HDR 调试器视觉验证色样 —— 教程示例的精确复刻
 *
 * 逐元素对照 https://flyhigher.top/develop/2693.html 的演示 DOM：
 * - HDR 色阶（#hdr-levels）：21 格网格，-1 到 3 步长 0.2，
 *   `color(display-p3 v v v)` 背景、`rgba(128,128,128,0.3)` 描边、
 *   整数值（-1/0/1/2/3）在格子内居中标注；0-1 为 SDR 区间，
 *   ≥1 的格子用超范围分量渲染，HDR 屏上应比 SDR 白明显更亮。
 * - HDR 颜色：单条 `linear-gradient(90deg, ...)`，7 个 color()
 *   停靠点（红→黄→绿→青→蓝→品红→红，分量 >1），高 20px 圆角。
 *
 * 纯函数、无 DOM 依赖，便于单测。
 */

/** HDR 色阶采样值：-1 到 3、步长 0.2，共 21 格（与教程一致） */
export const WHITE_SCALE_VALUES: readonly number[] = Array.from(
    { length: 21 },
    (_, i) => (i - 5) / 5
);

/** 色阶格子内标注的整数值（教程仅标注 -1/0/1/2/3） */
export const WHITE_LABEL_VALUES: readonly number[] = [-1, 0, 1, 2, 3];

/** color() 分量格式化：钳到 3 位小数并去尾零 */
export function formatComponent(v: number): string {
    return String(Math.round(v * 1000) / 1000);
}

/** 色阶格子的 CSS 值（v 为负时由渲染端钳制为黑，同教程示例） */
export function whiteSwatchCssText(v: number): string {
    const c = formatComponent(v);
    return `color(display-p3 ${c} ${c} ${c})`;
}

/** HDR 颜色条的渐变停靠点（r,g,b 分量，教程原始取值） */
export const HDR_GRADIENT_STOPS: readonly (readonly [number, number, number])[] = [
    [2, 0, 0],
    [1.5, 1.5, 0],
    [0, 2, 0],
    [0, 1.5, 1.5],
    [0, 0, 2],
    [1.5, 0, 1.5],
    [2, 0, 0],
];

/** 任意 RGB 分量的 color() CSS 值 */
export function rgbSwatchCssText(r: number, g: number, b: number): string {
    return `color(display-p3 ${formatComponent(r)} ${formatComponent(g)} ${formatComponent(b)})`;
}

/** HDR 颜色条的完整 background 值（与教程逐字一致） */
export function hdrGradientCssText(): string {
    const stops = HDR_GRADIENT_STOPS.map(([r, g, b]) => rgbSwatchCssText(r, g, b)).join(', ');
    return `linear-gradient(90deg, ${stops})`;
}
