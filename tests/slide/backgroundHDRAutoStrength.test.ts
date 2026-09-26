/**
 * 背景 HDR 自适应强度（见 renderer.ts 的 autoStrengthFactor / effectiveIntensity）
 * - 判据是「画面平均提亮权重」= 每像素线性 max 过膝点斜坡 smoothstep 的均值，
 *   反映「多少画面正在吃增益」。不用参考实现的 P_ov（纯白 ≥254 占比）：实测普通
 *   照片纯白只占 0.019%、远低于其 5% 阈值 → 该开关在真实内容上永远不动；改成
 *   权重后，普通照片实测 0.002（不降档）、纯白图 1.0（打满降档）。
 * - 8% 起降、45% 打满，最多降 30%；膝点固定不动（自适应只动乘子）。
 * - 下调下限 min(强度, 140%)：肩部起点 0.75·Lmax 必须 ≥ 1，否则连 SDR 白都会被压暗。
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/config', () => ({ useConfigStore: () => ({}) }));
vi.mock('@/utils/logger', () => ({
    debugLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { autoStrengthFactor, effectiveIntensity } from '@/modules/slide/renderer';

describe('autoStrengthFactor（平均提亮权重 → 强度因子）', () => {
    it('权重 ≤8% 不降档（普通照片实测 0.002）', () => {
        expect(autoStrengthFactor(0)).toBe(1);
        expect(autoStrengthFactor(0.002)).toBe(1);
        expect(autoStrengthFactor(0.08)).toBe(1);
    });

    it('权重 ≥45% 打满，最多下调 30%（纯白图 = 1.0 → 0.7）', () => {
        expect(autoStrengthFactor(0.45)).toBeCloseTo(0.7, 6);
        expect(autoStrengthFactor(1)).toBeCloseTo(0.7, 6);
    });

    it('区间内单调（吃增益的画面越多降得越多）', () => {
        const a = autoStrengthFactor(0.2);
        const b = autoStrengthFactor(0.35);
        expect(a).toBeLessThan(1);
        expect(a).toBeGreaterThan(b);
        expect(b).toBeGreaterThan(0.7);
    });

    it('非有限输入回退 1（不降档）', () => {
        expect(autoStrengthFactor(Number.NaN)).toBe(1);
    });
});

describe('effectiveIntensity', () => {
    it('正常图片（因子 1）强度不变', () => {
        expect(effectiveIntensity(150, 1)).toBe(150);
    });

    it('大面积过曝时强度按因子下调（下限之上等比例）', () => {
        expect(effectiveIntensity(300, 0.7)).toBeCloseTo(210, 6);
        expect(effectiveIntensity(200, 0.85)).toBeCloseTo(170, 6);
    });

    it('下限 min(强度, 140%)：150% 最多降到 140%（肩部起点仍 ≥ 1）', () => {
        expect(effectiveIntensity(150, 0.5)).toBe(140);
        expect(effectiveIntensity(400, 0.7)).toBe(280);
    });

    it('强度面板值低于下限时保持面板值（例如 120% 不会被抬到 140%）', () => {
        expect(effectiveIntensity(120, 0.7)).toBe(120);
    });

    it('无效因子回退面板强度', () => {
        expect(effectiveIntensity(150, Number.NaN)).toBe(150);
        expect(effectiveIntensity(150, 0)).toBe(150);
    });
});
