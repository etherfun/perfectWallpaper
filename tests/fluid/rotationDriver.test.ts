import { describe, expect, test } from 'vitest';

import { rotationAngleDeg } from '@/modules/fluid/effect/rotationDriver';

describe('rotationAngleDeg — JS 旋转驱动的角度数学', () => {
    test('线性速率：60s 周期下 t=15s → 90°', () => {
        expect(rotationAngleDeg(15_000, 60_000, 0)).toBeCloseTo(90);
    });

    test('wrap-around：t 超过一个周期后回绕到 [0, 360)', () => {
        // 60s 周期，t=75s → 450° → 90°
        expect(rotationAngleDeg(75_000, 60_000, 0)).toBeCloseTo(90);
        // 多圈：185s % 60s = 5s → 30°
        expect(rotationAngleDeg(185_000, 60_000, 0)).toBeCloseTo(30);
    });

    test('负相位模拟 CSS 负 animation-delay：-5s 相位在 t=0 时为 +30°', () => {
        // ANIMATION_DELAYS[1] = -5s → phaseOffset = +5000ms
        expect(rotationAngleDeg(0, 60_000, 5_000)).toBeCloseTo(30);
        expect(rotationAngleDeg(0, 60_000, 15_000)).toBeCloseTo(90);
    });

    test('elapsed 为负（时钟偏移）时不产生负角度', () => {
        const a = rotationAngleDeg(-1000, 60_000, 0);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThan(360);
        expect(a).toBeCloseTo((59_000 / 60_000) * 360);
    });

    test('rect 参数（150s 周期）：t=75s → 180°（调用方取负后为 -180°）', () => {
        expect(rotationAngleDeg(75_000, 150_000, 0)).toBeCloseTo(180);
    });
});
