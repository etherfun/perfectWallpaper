/**
 * Tests for src/modules/hdr/debugger/demo.ts（视觉验证色样纯函数）
 */

import { describe, expect, test } from 'vitest';

import {
    formatComponent,
    hslToRgb,
    hueSwatchCssText,
    hueSwatchRgb,
    SDR_WHITE_VALUE,
    WHITE_SCALE_VALUES,
    WHITE_TICK_VALUES,
    whiteSwatchCssText,
} from '@/modules/hdr/debugger/demo';

describe('hdr debugger demo helpers', () => {
    test('white scale spans from black through SDR white into HDR over-white', () => {
        expect(WHITE_SCALE_VALUES[0]).toBe(-1);
        expect(WHITE_SCALE_VALUES).toContain(SDR_WHITE_VALUE);
        expect(WHITE_SCALE_VALUES[WHITE_SCALE_VALUES.length - 1]).toBeGreaterThan(SDR_WHITE_VALUE);
        // 每个刻度都必须能在标尺上找到对应格子
        for (const tick of WHITE_TICK_VALUES) {
            expect(WHITE_SCALE_VALUES).toContain(tick);
        }
    });

    test('whiteSwatchCssText formats components without trailing zeros', () => {
        expect(whiteSwatchCssText(1)).toBe('color(display-p3 1 1 1)');
        expect(whiteSwatchCssText(1.5)).toBe('color(display-p3 1.5 1.5 1.5)');
        expect(whiteSwatchCssText(0.25)).toBe('color(display-p3 0.25 0.25 0.25)');
        expect(whiteSwatchCssText(-1)).toBe('color(display-p3 -1 -1 -1)');
    });

    test('formatComponent clamps to 3 decimals and trims zeros', () => {
        expect(formatComponent(0.123456)).toBe('0.123');
        expect(formatComponent(2)).toBe('2');
        expect(formatComponent(-0.5)).toBe('-0.5');
    });

    test('hslToRgb hits primary/secondary hues exactly at 30° multiples', () => {
        expect(hslToRgb(0, 1, 0.5)).toEqual([1, 0, 0]);
        expect(hslToRgb(60, 1, 0.5)).toEqual([1, 1, 0]);
        expect(hslToRgb(120, 1, 0.5)).toEqual([0, 1, 0]);
        expect(hslToRgb(240, 1, 0.5)).toEqual([0, 0, 1]);
        // 色相绕圈等价
        expect(hslToRgb(360, 1, 0.5)).toEqual(hslToRgb(0, 1, 0.5));
    });

    test('hueSwatchCssText applies the HDR multiplier to the hue', () => {
        expect(hueSwatchCssText(0, 2)).toBe('color(display-p3 2 0 0)');
        expect(hueSwatchCssText(120, 2)).toBe('color(display-p3 0 2 0)');
        expect(hueSwatchRgb(0, 3)).toEqual([3, 0, 0]);
    });
});
