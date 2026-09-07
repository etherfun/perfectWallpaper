// @vitest-environment jsdom
/**
 * Tests for NativeAudioVisualizer（Alice 圆环，visual_audio_model == 3）全数组采样：
 *   - setBall 覆盖全部 128 bin（旧实现硬编码 i < 120，丢弃尾部 8 个）
 *   - setBall 值与位置对齐（旧实现固定读 audioSamples[i]，球只反映低频段）
 *   - setPoint 值与保留窗口对齐（ringStartIndex）
 *
 * 注意：jsdom 的 canvas.getContext('2d') 返回 null，构造函数可正常完成
 * （非空断言仅编译期），但不可调用 drawCanvas 等绘制方法。
 * 重构后 setPoint/setBall 原地写入预分配数组（out/ballPointArray），
 * 不再每帧返回新数组，测试改为读取写入结果。
 */
import { beforeAll, describe, expect, test, vi } from 'vitest';

import { NativeAudioVisualizer } from '@/utils/NativeAudioVisualizer';

/**
 * jsdom 无 2D context 实现（getContext 返回 null），构造函数会立刻写
 * context.fillStyle 而崩溃。这里给原型挂一个属性 stub，仅满足初始化；
 * 被测方法（setBall/setPoint）是纯数学计算，不触碰 context。
 */
beforeAll(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 0,
        shadowColor: '',
        shadowBlur: 0,
    } as unknown as CanvasRenderingContext2D);
});

function createViz(): NativeAudioVisualizer {
    return new NativeAudioVisualizer(document.body, {});
}

/** 生成 128 bin 静音数组 */
function silent(): number[] {
    return new Array(128).fill(0);
}

/**
 * jsdom 默认视口 1024x768：originX/Y = (512, 384)，minLength = 768。
 * 半径公式：radius*(minLen/2) + 偏移，audioValue=1 的球/点比静音大 75px。
 */
const ORIGIN_X = 512;
const ORIGIN_Y = 384;

function distFromOrigin(p: { x: number; y: number }): number {
    return Math.hypot(p.x - ORIGIN_X, p.y - ORIGIN_Y);
}

describe('NativeAudioVisualizer — 全数组采样', () => {
    test('setBall：spacer=1 时覆盖全部 128 个 bin', () => {
        const viz = createViz() as unknown as {
            setBall: (a: number[]) => void;
            ballPointArray: { x: number; y: number }[];
            ballSpacer: number;
        };
        viz.ballSpacer = 1;
        const audio = silent();
        audio[127] = 1; // 尾部样本：旧实现永远读不到
        viz.setBall(audio);
        const points = viz.ballPointArray;
        expect(points.length).toBe(128);
        // 球 127 对应 bin 127：半径比相邻静音球大 75（audioValue*75）
        expect(distFromOrigin(points[127]!) - distFromOrigin(points[126]!)).toBeCloseTo(75, 0);
    });

    test('setBall：spacer=3 时采样跨度到达数组末尾', () => {
        const viz = createViz() as unknown as {
            setBall: (a: number[]) => void;
            ballPointArray: { x: number; y: number }[];
            ballSpacer: number;
        };
        viz.ballSpacer = 3;
        const audio = silent();
        audio[126] = 1;
        viz.setBall(audio);
        const points = viz.ballPointArray;
        // 0,3,...,126 → 43 个点，最后一个对应 bin 126
        expect(points.length).toBe(43);
        expect(distFromOrigin(points[42]!) - distFromOrigin(points[41]!)).toBeCloseTo(75, 0);
    });

    test('setBall：值对齐自身 bin（bin 6 峰值 → 第 2 个球响应）', () => {
        const viz = createViz() as unknown as {
            setBall: (a: number[]) => void;
            ballPointArray: { x: number; y: number }[];
            ballSpacer: number;
        };
        viz.ballSpacer = 3;
        const audio = silent();
        audio[6] = 1; // 仅 bin 6 有值
        viz.setBall(audio);
        const points = viz.ballPointArray;
        // 球 i 对应 bin i*3：bin 6 → 球 2，半径比静音球大 75
        const dists = points.map(distFromOrigin);
        expect(dists[2]! - dists[1]!).toBeCloseTo(75, 0);
    });

    test('ringStartIndex：交替移除后窗口起点 = ceil(max/2)', () => {
        const viz = createViz() as unknown as {
            ringStartIndex: (len: number, num: number) => number;
        };
        expect(viz.ringStartIndex(128, 120)).toBe(4);
        expect(viz.ringStartIndex(128, 128)).toBe(0);
        expect(viz.ringStartIndex(128, 100)).toBe(14);
    });

    test('setPoint：值对齐保留窗口（bin 10 峰值 → 窗口内第 6 个点响应）', () => {
        const viz = createViz() as unknown as {
            setPoint: (
                a: number[],
                d: number,
                c: boolean,
                out: { x: number; y: number }[]
            ) => void;
            pointNum: number;
            amplitude: number;
        };
        viz.pointNum = 120;
        viz.amplitude = 5;
        const audio = silent();
        audio[10] = 1; // 窗口起点 4 → 窗口内下标 6

        const out: { x: number; y: number }[] = [];
        viz.setPoint(audio, -1, true, out);
        expect(out.length).toBe(120);

        // 半径 = r*(minLen/2) + direction*(distance + audioValue*75)
        // direction=-1 向内偏移：峰值点半径比静音点小 75px（audioValue*75）
        const dists = out.map(distFromOrigin);
        const peakDist = dists[6]!;
        const quietDist = dists[60]!;
        expect(peakDist - quietDist).toBeCloseTo(-75, 0);
    });
});
