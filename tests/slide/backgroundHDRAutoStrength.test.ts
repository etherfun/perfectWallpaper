/**
 * 背景 HDR 自适应强度（参考实现 hdr-test/sdr-to-hdr.html 的 computeAutoStrength /
 * strengthEff）：
 * - 过曝像素占比 P_ov 驱动**强度因子**，膝点固定不动——把膝点压进中间调会让亮彩色
 *   整片越过 SDR 白、三通道一起溢出成发白（实测踩过，见 renderer.ts 注释）；
 * - P_ov 5% 起负反馈、50% 打满，最多下调 30%；
 * - 下调下限 min(强度, 140%)：肩部起点 0.75·Lmax 必须 ≥ 1，否则连 SDR 白都被压暗。
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/config', () => ({ useConfigStore: () => ({}) }));
vi.mock('@/utils/logger', () => ({
    debugLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { autoStrengthFactor, effectiveIntensity } from '@/modules/slide/renderer';

describe('autoStrengthFactor', () => {
    it('过曝占比 ≤5% 不降档', () => {
        expect(autoStrengthFactor(0)).toBe(1);
        expect(autoStrengthFactor(0.05)).toBe(1);
    });

    it('过曝占比 ≥50% 打满，最多下调 30%', () => {
        expect(autoStrengthFactor(0.5)).toBeCloseTo(0.7, 6);
        expect(autoStrengthFactor(0.9)).toBeCloseTo(0.7, 6);
    });

    it('区间内单调（过曝越多降得越多）', () => {
        const a = autoStrengthFactor(0.15);
        const b = autoStrengthFactor(0.3);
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
