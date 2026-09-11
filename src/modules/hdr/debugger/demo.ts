/**
 * HDR 调试器视觉验证色样（教程同款演示）
 *
 * 参考 https://flyhigher.top/develop/2693.html 的示例条构造：
 * - 亮白标尺：-1（黑）扫到 4（超白），0-1 为 SDR 区间，≥1 用超范围
 *   `color(display-p3 v v v)` 渲染——HDR 屏上应比 SDR 白明显更亮；
 *   SDR 屏上 ≥1 全部钳制为同一个白，即"未直出 HDR"的直观证据。
 * - 彩色标尺：色相环按当前倍率做 HDR 提亮。
 *
 * 纯函数、无 DOM 依赖，便于单测。
 */

/** 亮白标尺采样值（-1 黑 → 1 SDR 白 → 4 超白） */
export const WHITE_SCALE_VALUES: readonly number[] = [
    -1, -0.5, 0, 0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4,
];

/** 标尺下方刻度（均为 WHITE_SCALE_VALUES 中存在的值） */
export const WHITE_TICK_VALUES: readonly number[] = [-1, 0, 1, 2, 3, 4];

/** SDR 白基准值（虚线框标记的分界格子） */
export const SDR_WHITE_VALUE = 1;

/** 彩色标尺格子数（色相环均分） */
export const COLOR_SWATCH_COUNT = 36;

/** color() 分量格式化：钳到 3 位小数并去尾零 */
export function formatComponent(v: number): string {
    return String(Math.round(v * 1000) / 1000);
}

/** 亮白格子的 CSS 值（v 为负时由渲染端钳制为黑，同教程示例） */
export function whiteSwatchCssText(v: number): string {
    const c = formatComponent(v);
    return `color(display-p3 ${c} ${c} ${c})`;
}

/** HSL → RGB（h 单位度，s/l 0..1，返回 0..1 分量） */
export function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
    const h = ((hDeg % 360) + 360) % 360;
    const f = (n: number): number => {
        const k = (n + h / 30) % 12;
        const a = s * Math.min(l, 1 - l);
        return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    };
    return [f(0), f(8), f(4)];
}

/** 彩色格子 RGB（色相环取 s=1、l=0.5，按倍率提亮后的 display-p3 分量） */
export function hueSwatchRgb(hueDeg: number, multiplier: number): [number, number, number] {
    const [r, g, b] = hslToRgb(hueDeg, 1, 0.5);
    return [r * multiplier, g * multiplier, b * multiplier];
}

/** 彩色格子的 CSS 值 */
export function hueSwatchCssText(hueDeg: number, multiplier: number): string {
    const [r, g, b] = hueSwatchRgb(hueDeg, multiplier);
    return `color(display-p3 ${formatComponent(r)} ${formatComponent(g)} ${formatComponent(b)})`;
}
