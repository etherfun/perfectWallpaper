/** 粒子系统共用小工具（无状态） */

export const TAU = Math.PI * 2;

/** [min, max) 区间随机 */
export function rand(min: number, max: number): number {
    return min + Math.random() * (max - min);
}

export function clamp(v: number, min: number, max: number): number {
    return v < min ? min : v > max ? max : v;
}

/** O(1) 移除数组元素（无序池用） */
export function swapRemove<T>(arr: T[], index: number): void {
    const last = arr.pop();
    if (last !== undefined && index < arr.length) {
        arr[index] = last;
    }
}

/** 按等级（1 起）取配置数组项并兜底 */
export function levelOf(levels: readonly number[], level: number): number {
    return levels[Math.min(Math.max(level, 1), levels.length) - 1] ?? levels[0] ?? 0;
}

/** 随机取数组元素 */
export function pick<T>(items: readonly T[]): T {
    return items[Math.floor(Math.random() * items.length)] as T;
}

/**
 * 环绕回卷：把 x 限制在 [-margin, width+margin) 区间内循环。
 * 粒子从一侧离开后从另一侧回来，保证稳态下横向均匀覆盖
 * （否则固定在上风侧重生的粒子会向下风侧迁移，导致另一侧枯竭）。
 */
export function wrapX(x: number, width: number, margin = 80): number {
    const span = width + margin * 2;
    let v = (x + margin) % span;
    if (v < 0) v += span;
    return v - margin;
}
