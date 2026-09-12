/**
 * Tests for src/modules/hdr/canvasHDR.ts — HDR 强度百分比 → 生效倍率的单点换算。
 *
 * DOM 文字 HDR（index.ts syncHDREffect）与 canvas HDR 层（tickHDRCanvas 每帧）
 * 都从这一个函数取倍率：同一换算保证两侧永不漂移（「canvas 层与文字倍率
 * 不统一」问题的防回归锚点）。
 */
import { describe, expect, it } from 'vitest';

import { hdrIntensityToMultiplier } from '@/modules/hdr/canvasHDR';

describe('hdrIntensityToMultiplier', () => {
    it('100% = 1.0（SDR 原样）', () => {
        expect(hdrIntensityToMultiplier(100)).toBe(1);
    });

    it('默认 150% = 1.5', () => {
        expect(hdrIntensityToMultiplier(150)).toBe(1.5);
    });

    it('400% = 4（上限）', () => {
        expect(hdrIntensityToMultiplier(400)).toBe(4);
    });

    it('低于 100% 钳到 1（只增强不压暗）', () => {
        expect(hdrIntensityToMultiplier(50)).toBe(1);
        expect(hdrIntensityToMultiplier(0)).toBe(1);
    });

    it('超过 400% 钳到 4', () => {
        expect(hdrIntensityToMultiplier(1000)).toBe(4);
    });
});
