/**
 * Tests for src/modules/slide/backgroundHDR.ts — kneeFromP98（每图自适应膝点公式）。
 *
 * 公式：knee = clamp(P98 - 0.12, 0.5, 0.8)。亮图钳在高值（维持 v3 的高光克制），
 * 暗图最多降到 0.5（低于它普通照片才有可见增益，dev 扫描：0.8 → 0.02% 可见，
 * 0.5 → 2.4%）。非有限输入回退 0.8。
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/config', () => ({ useConfigStore: () => ({}) }));
vi.mock('@/utils/logger', () => ({
    debugLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { kneeFromP98 } from '@/modules/slide/backgroundHDR';

describe('kneeFromP98', () => {
    it('亮图（P98 > 0.92）钳在 0.8：维持 v3 高光克制', () => {
        expect(kneeFromP98(0.965)).toBe(0.8);
        expect(kneeFromP98(1)).toBe(0.8);
    });

    it('暗图钳在 0.5：普通照片进入可见增益区间', () => {
        expect(kneeFromP98(0.3)).toBe(0.5);
        expect(kneeFromP98(0.62)).toBe(0.5);
    });

    it('中间调按 P98 - 0.12 落点', () => {
        expect(kneeFromP98(0.7)).toBe(0.58);
        expect(kneeFromP98(0.8)).toBe(0.68);
    });

    it('非有限输入回退 0.8', () => {
        expect(kneeFromP98(Number.NaN)).toBe(0.8);
    });
});
