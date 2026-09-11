/**
 * Tests for src/modules/hdr/debugger/demo.ts（教程示例复刻的纯函数）
 */

import { describe, expect, test } from 'vitest';

import {
    formatComponent,
    HDR_GRADIENT_STOPS,
    hdrGradientCssText,
    rgbSwatchCssText,
    WHITE_LABEL_VALUES,
    WHITE_SCALE_VALUES,
    whiteSwatchCssText,
} from '@/modules/hdr/debugger/demo';

describe('hdr debugger demo helpers (tutorial replica)', () => {
    test('white scale: 21 cells from -1 to 3 in 0.2 steps, integers labeled', () => {
        expect(WHITE_SCALE_VALUES).toHaveLength(21);
        expect(WHITE_SCALE_VALUES[0]).toBe(-1);
        expect(WHITE_SCALE_VALUES[5]).toBe(0);
        expect(WHITE_SCALE_VALUES[10]).toBe(1);
        expect(WHITE_SCALE_VALUES[20]).toBe(3);
        // 标注值都是标尺上的格子且为整数
        for (const label of WHITE_LABEL_VALUES) {
            expect(WHITE_SCALE_VALUES).toContain(label);
            expect(Number.isInteger(label)).toBe(true);
        }
    });

    test('whiteSwatchCssText formats components without trailing zeros', () => {
        expect(whiteSwatchCssText(1)).toBe('color(display-p3 1 1 1)');
        expect(whiteSwatchCssText(1.2)).toBe('color(display-p3 1.2 1.2 1.2)');
        expect(whiteSwatchCssText(0.4)).toBe('color(display-p3 0.4 0.4 0.4)');
        expect(whiteSwatchCssText(-1)).toBe('color(display-p3 -1 -1 -1)');
    });

    test('formatComponent clamps to 3 decimals and trims zeros', () => {
        expect(formatComponent(0.123456)).toBe('0.123');
        expect(formatComponent(2)).toBe('2');
        expect(formatComponent(-0.5)).toBe('-0.5');
    });

    test('gradient matches the tutorial CSS verbatim', () => {
        expect(HDR_GRADIENT_STOPS).toHaveLength(7);
        // 首尾同为红色（红→黄→绿→青→蓝→品红→红）
        expect(HDR_GRADIENT_STOPS[0]).toEqual(HDR_GRADIENT_STOPS[6]);
        expect(hdrGradientCssText()).toBe(
            'linear-gradient(90deg, ' +
                [
                    'color(display-p3 2 0 0)',
                    'color(display-p3 1.5 1.5 0)',
                    'color(display-p3 0 2 0)',
                    'color(display-p3 0 1.5 1.5)',
                    'color(display-p3 0 0 2)',
                    'color(display-p3 1.5 0 1.5)',
                    'color(display-p3 2 0 0)',
                ].join(', ') +
                ')'
        );
    });

    test('rgbSwatchCssText formats arbitrary components', () => {
        expect(rgbSwatchCssText(2, 0, 0)).toBe('color(display-p3 2 0 0)');
        expect(rgbSwatchCssText(1.5, 1.5, 0)).toBe('color(display-p3 1.5 1.5 0)');
    });
});
