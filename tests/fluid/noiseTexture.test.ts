// @vitest-environment jsdom
/**
 * 流体滤镜优化的纯函数与降级路径测试：
 *   - computeNoiseTextureSize：噪声纹理边长的 clamp 与倍频增长
 *   - computeFilterRegion：filter region 的动态收紧与百分比/像素一致性
 *   - bakeNoiseTexture：无 2D 上下文环境返回 null（降级信号）
 */
import { describe, expect, test } from 'vitest';

import {
    bakeNoiseTexture,
    computeNoiseTextureSize,
} from '@/modules/fluid/effect/noiseTexture';
import { computeFilterRegion } from '@/modules/fluid/effect/svgFilter';

describe('computeNoiseTextureSize', () => {
    test('默认参数（4K region, f=0.005, 1 octave）落在下限 192', () => {
        // 4600 × 0.005 × 3 = 69 → clamp 到 192
        expect(computeNoiseTextureSize(4600, 0.005, 1)).toBe(192);
    });

    test('小覆盖区域也落在下限', () => {
        expect(computeNoiseTextureSize(300, 0.005, 1)).toBe(192);
    });

    test('高频设置升到 768 封顶', () => {
        // 4600 × 0.05 × 3 = 690 → 690；更高频封顶 768
        expect(computeNoiseTextureSize(4600, 0.05, 1)).toBe(690);
        expect(computeNoiseTextureSize(4600, 0.5, 1)).toBe(768);
    });

    test('octaves 增加时按 2^(n-1) 增长纹素需求', () => {
        const one = computeNoiseTextureSize(4600, 0.02, 1); // 276
        const two = computeNoiseTextureSize(4600, 0.02, 2); // 552
        expect(two).toBe(one * 2);
    });
});

describe('computeFilterRegion — 按位移量动态收紧', () => {
    test('scale=0 时收得最紧（2% 下限）', () => {
        const r = computeFilterRegion(1920, 1080, 0);
        expect(r.xPct).toBeCloseTo(-2);
        expect(r.widthPct).toBeCloseTo(104);
    });

    test('大 scale 封顶 10%（与历史固定 120% region 一致，无回归）', () => {
        // scale=400 → 偏移 200px；1080p 高度方向 200/1080 ≈ 18.5% → 封顶 10%
        const r = computeFilterRegion(1920, 1080, 400);
        expect(r.yPct).toBe(-10);
        expect(r.heightPct).toBe(120);
    });

    test('中等 scale 在上下限之间线性收紧', () => {
        // scale=192 → 偏移 96px；宽度方向 96/1920 = 5%
        const r = computeFilterRegion(1920, 1080, 192);
        expect(r.xPct).toBeCloseTo(-5);
        expect(r.widthPct).toBeCloseTo(110);
    });

    test('百分比与 user space 像素范围一致', () => {
        const r = computeFilterRegion(2000, 1000, 100);
        // 偏移 50px：y 方向 50/1000 = 5%（两侧共 10%）；x 方向 50/2000 = 2.5%（两侧共 5%）
        expect(r.px.x).toBeCloseTo(-50);
        expect(r.px.y).toBeCloseTo(-50);
        expect(r.px.width).toBeCloseTo(2100);
        expect(r.px.height).toBeCloseTo(1100);
    });
});

describe('bakeNoiseTexture — 降级路径', () => {
    test('无 2D 上下文的环境返回 null（调用方降级回 feTurbulence）', () => {
        // jsdom 未安装 canvas 包：getContext('2d') 为 null
        const result = bakeNoiseTexture({
            coverageWidth: 2000,
            coverageHeight: 1100,
            textureSize: 192,
            baseFrequency: 0.005,
            octaves: 1,
            seed: 42,
        });
        expect(result).toBeNull();
    });
});
