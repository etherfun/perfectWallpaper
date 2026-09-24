import { describe, expect, test } from 'vitest';

import { cubicBezier, parseLinearEasing, resolveTransitionCurve } from '@/modules/slide/bgEasing';

describe('cubicBezier', () => {
    test('端点固定为 0 → 0、1 → 1', () => {
        const ease = cubicBezier(0.65, 0.05, 0.36, 1);
        expect(ease(0)).toBe(0);
        expect(ease(1)).toBe(1);
        expect(ease(-0.5)).toBe(0);
        expect(ease(1.5)).toBe(1);
    });

    test('ease-in-out 中点约为 0.5 且单调', () => {
        const ease = cubicBezier(0.42, 0, 0.58, 1);
        expect(ease(0.5)).toBeCloseTo(0.5, 2);
        let prev = 0;
        for (let x = 0; x <= 1.0001; x += 0.05) {
            const y = ease(x);
            expect(y).toBeGreaterThanOrEqual(prev - 1e-9);
            prev = y;
        }
        expect(prev).toBeCloseTo(1, 6);
    });

    test('ease-in 前慢后快、ease-out 前快后慢', () => {
        const easeIn = cubicBezier(0.42, 0, 1, 1);
        const easeOut = cubicBezier(0, 0, 0.58, 1);
        expect(easeIn(0.25)).toBeLessThan(0.25);
        expect(easeOut(0.25)).toBeGreaterThan(0.25);
    });
});

describe('parseLinearEasing', () => {
    test('分段线性插值 + 过冲保留', () => {
        const ease = parseLinearEasing('linear(0 0%, 0.5 50%, 1 100%)');
        expect(ease).not.toBeNull();
        expect(ease!(0)).toBe(0);
        expect(ease!(0.25)).toBeCloseTo(0.25, 6);
        expect(ease!(0.5)).toBeCloseTo(0.5, 6);
        expect(ease!(1)).toBe(1);
    });

    test('弹跳曲线的过冲值原样保留', () => {
        const ease = parseLinearEasing('linear(0 0%, 1.3 10.7%, 1 100%)');
        expect(ease).not.toBeNull();
        expect(ease!(0.107)).toBeCloseTo(1.3, 6);
    });

    test('无 % 端点时按规范复制首末点', () => {
        const ease = parseLinearEasing('linear(0.2, 0.8)');
        expect(ease).not.toBeNull();
        expect(ease!(0)).toBeCloseTo(0.2, 6);
        expect(ease!(1)).toBeCloseTo(0.8, 6);
        expect(ease!(0.5)).toBeCloseTo(0.5, 6);
    });

    test('解析失败返回 null', () => {
        expect(parseLinearEasing('opacity 1s ease')).toBeNull();
        expect(parseLinearEasing('linear()')).toBeNull();
    });
});

describe('resolveTransitionCurve', () => {
    test('mode 0 / choose 0 → 线性 1s', () => {
        const curve = resolveTransitionCurve(0, 0, undefined, undefined);
        expect(curve.duration).toBe(1000);
        expect(curve.ease(0.3)).toBe(0.3);
    });

    test('mode 0 / choose 1 → 弹跳 linear() 曲线', () => {
        const curve = resolveTransitionCurve(0, 1, undefined, undefined);
        expect(curve.ease(0.021)).toBeCloseTo(0.22, 5);
        expect(curve.ease(0.107)).toBeCloseTo(1.3, 5);
    });

    test('mode 1 / choose 0 → ease-in-out（cubic-bezier）', () => {
        const curve = resolveTransitionCurve(1, undefined, 0, undefined);
        expect(curve.ease(0.5)).toBeCloseTo(0.5, 2);
    });

    test('mode 2/3 → ease-in / ease-out', () => {
        expect(resolveTransitionCurve(2, undefined, undefined, undefined).ease(0.25)).toBeLessThan(
            0.25
        );
        expect(
            resolveTransitionCurve(3, undefined, undefined, undefined).ease(0.25)
        ).toBeGreaterThan(0.25);
    });

    test('mode 4 自定义字符串：bezier + 时长解析', () => {
        const curve = resolveTransitionCurve(
            4,
            undefined,
            undefined,
            'opacity 2s cubic-bezier(0.65, 0.05, 0.36, 1) 0s'
        );
        expect(curve.duration).toBe(2000);
        expect(curve.ease(0.25)).toBeLessThan(0.25);
    });

    test('未知配置回退线性 1s', () => {
        const curve = resolveTransitionCurve(undefined, undefined, undefined, undefined);
        expect(curve.duration).toBe(1000);
        expect(curve.ease(0.7)).toBe(0.7);
    });
});
