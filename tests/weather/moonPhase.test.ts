/**
 * 月相预览纯函数单测
 *
 * 覆盖 moonPhaseLitPath 的亮面几何（新月零面积、弦月半圆、满月全亮、
 * 盈亏镜像对称）与 moonPhaseTextToValue 的中英文案映射。
 */
import { describe, expect, test } from 'vitest';

import { moonPhaseLitPath, moonPhaseTextToValue } from '@/modules/weather/utils';

/** 从 path 中提取明暗界线弧的 x 半径（第二段 A 命令的第 1 个半径参数） */
function terminatorRx(d: string): number {
    const arcs = d.match(/A\s+[\d.]+\s+[\d.]+/g) ?? [];
    expect(arcs.length).toBe(2);
    return Number.parseFloat(arcs[1].split(/\s+/)[1] ?? '');
}

/** 提取两段弧的 sweep 标志 */
function sweeps(d: string): [number, number] {
    const flags = d.match(/0\s[01]\s\d/g) ?? [];
    expect(flags.length).toBe(2);
    return flags.map(f => Number.parseInt(f.slice(-1), 10)) as [number, number];
}

describe('moonPhaseLitPath', () => {
    test('无效值返回空串', () => {
        expect(moonPhaseLitPath(-1)).toBe('');
        expect(moonPhaseLitPath(1)).toBe('');
        expect(moonPhaseLitPath(NaN)).toBe('');
    });

    test('新月（0）：界线与亮缘重合，亮面近似零面积', () => {
        const d = moonPhaseLitPath(0);
        expect(d).not.toBe('');
        expect(terminatorRx(d)).toBeCloseTo(48, 0);
        // 两段弧扫向相反 → 路径无面积
        expect(sweeps(d)).toEqual([1, 0]);
    });

    test('上弦（0.25）：界线退化为直线，右半亮', () => {
        const d = moonPhaseLitPath(0.25);
        expect(terminatorRx(d)).toBe(0);
        expect(sweeps(d)[0]).toBe(1);
    });

    test('下弦（0.75）：界线退化为直线，左半亮（镜像）', () => {
        const d = moonPhaseLitPath(0.75);
        expect(terminatorRx(d)).toBe(0);
        expect(sweeps(d)[0]).toBe(0);
    });

    test('满月（0.5）：整圆亮面', () => {
        const d = moonPhaseLitPath(0.5);
        expect(terminatorRx(d)).toBeCloseTo(48, 0);
        // 盈月亮缘 + 界线弯向暗侧（同向）→ 覆盖整圆
        expect(sweeps(d)).toEqual([1, 1]);
    });

    test('盈亏镜像：相同照度比例时界线半径一致、两段弧扫向翻转', () => {
        const cases: Array<[number, number]> = [
            [0.4, 0.6],
            [0.1, 0.9],
        ];
        for (const [waxing, waning] of cases) {
            const dWax = moonPhaseLitPath(waxing);
            const dWan = moonPhaseLitPath(waning);
            expect(terminatorRx(dWan)).toBe(terminatorRx(dWax));
            const [limbWax, termWax] = sweeps(dWax);
            const [limbWan, termWan] = sweeps(dWan);
            expect(limbWan).toBe(1 - limbWax);
            expect(termWan).toBe(1 - termWax);
        }
    });
});

describe('moonPhaseTextToValue', () => {
    test('中文文案', () => {
        expect(moonPhaseTextToValue('新月')).toBe(0);
        expect(moonPhaseTextToValue('满月')).toBe(0.5);
        expect(moonPhaseTextToValue('上弦月')).toBe(0.25);
        expect(moonPhaseTextToValue('残月')).toBe(0.8125);
        expect(moonPhaseTextToValue('蛾眉月')).toBe(moonPhaseTextToValue('娥眉月'));
    });

    test('英文文案（大小写不敏感）', () => {
        expect(moonPhaseTextToValue('Full Moon')).toBe(0.5);
        expect(moonPhaseTextToValue('  new moon ')).toBe(0);
        expect(moonPhaseTextToValue('Last Quarter')).toBe(0.75);
    });

    test('未知文案返回 -1', () => {
        expect(moonPhaseTextToValue('unknown phase')).toBe(-1);
        expect(moonPhaseTextToValue('')).toBe(-1);
    });
});
