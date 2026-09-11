// @vitest-environment jsdom
/**
 * Tests for src/modules/hdr/dom.ts — 合成隔离属性的清除与恢复。
 *
 * 背景：Chrome 在页面存在 Rec2020 ICC 图时把整页合成为 Rec2020 并保留超范围
 * 背景色；一旦元素被提升为独立渲染表面（透明图层 / 滤镜 / 背景滤镜），超范围
 * 值会在栅格化时被钳制回 SDR。组件根默认带 opacity: 0.8、yakeli mixin 恒写入
 * backdrop-filter，是「色样条发光、文字不发光」的根因。
 *
 * 本测试用 inline 的 opacity + filter 覆盖两条路径
 * （jsdom 不支持 backdrop-filter，该属性得靠 hdr-test/matrix.html 目视验证）。
 */

import { afterEach, describe, expect, test } from 'vitest';

import { applyHDREffect, inspectCompositingBlockers, inspectHDRTargets, removeHDREffect } from '@/modules/hdr/dom';

interface Fixture {
    root: HTMLElement;
    block: HTMLElement;
    min: HTMLElement;
}

/** 复刻真实组件结构：#clock(opacity) > .clock-block(filter) > .min(文字) */
function buildClock(textColor = 'rgb(255, 255, 255)', rootOpacity = '0.8'): Fixture {
    document.body.innerHTML = `
        <div id="clock" style="opacity: ${rootOpacity}">
            <div class="clock-block" style="filter: blur(0px)">
                <div class="min" style="color: ${textColor}">12</div>
            </div>
        </div>`;
    return {
        root: document.getElementById('clock') as HTMLElement,
        block: document.querySelector('.clock-block') as HTMLElement,
        min: document.querySelector('#clock .min') as HTMLElement,
    };
}

afterEach(() => {
    removeHDREffect();
    document.body.innerHTML = '';
});

describe('applyHDREffect — 合成隔离清除', () => {
    test('清除祖先 opacity<1 与 filter，并把原始 α 折算进增强色', () => {
        const { root, block, min } = buildClock();
        applyHDREffect(1.5);

        // opacity 0.8 → 1（透明图层消失），filter blur(0px) → none（不再是表面）
        expect(root.style.getPropertyValue('opacity')).toBe('1');
        expect(block.style.getPropertyValue('filter')).toBe('none');

        // 1.0（白） × 1.5（强度） × 0.8（原 α） = 1.2，超范围 → HDR
        expect(min.style.getPropertyValue('background-color')).toBe('color(display-p3 1.2 1.2 1.2)');
        // 注：jsdom(cssstyle) 不存带前缀的 -webkit-background-clip，只断言无前缀项
        expect(min.style.getPropertyValue('background-clip')).toBe('text');
        expect(min.style.getPropertyValue('-webkit-text-fill-color')).toBe('transparent');
        expect(min.getAttribute('data-hdr-text')).toBe('1');
    });

    test('100% 强度下观感与原始透明度一致（α 折算而非丢失）', () => {
        const { min } = buildClock();
        applyHDREffect(1);
        expect(min.style.getPropertyValue('background-color')).toBe('color(display-p3 0.8 0.8 0.8)');
    });

    test('多层 opacity 连乘', () => {
        const { block, min } = buildClock();
        block.style.setProperty('opacity', '0.5');
        applyHDREffect(1.5);
        // 0.8 × 0.5 = 0.4 → 1 × 1.5 × 0.4 = 0.6
        expect(min.style.getPropertyValue('background-color')).toBe('color(display-p3 0.6 0.6 0.6)');
    });

    test('深色文字不增强，祖先合成属性原样不动', () => {
        const { root, block, min } = buildClock('rgb(20, 20, 20)');
        applyHDREffect(1.5);

        expect(min.style.getPropertyValue('background-color')).toBe('');
        expect(min.hasAttribute('data-hdr-text')).toBe(false);
        expect(root.style.getPropertyValue('opacity')).toBe('0.8');
        expect(block.style.getPropertyValue('filter')).toBe('blur(0px)');
    });

    test('目标由合格变不合格时，上一轮的清除被还原（不残留 opacity:1）', () => {
        const { root, min } = buildClock();
        applyHDREffect(1.5);
        expect(root.style.getPropertyValue('opacity')).toBe('1');

        min.style.setProperty('color', 'rgb(20, 20, 20)');
        applyHDREffect(1.5);
        expect(root.style.getPropertyValue('opacity')).toBe('0.8');
        expect(min.style.getPropertyValue('background-color')).toBe('');
    });

    test('强度变化可反复重算，不会累积错值', () => {
        const { min } = buildClock();
        applyHDREffect(1.5);
        applyHDREffect(2);
        expect(min.style.getPropertyValue('background-color')).toBe('color(display-p3 1.6 1.6 1.6)');
    });
});

describe('removeHDREffect — 精确恢复', () => {
    test('还原被清除的 opacity/filter 与增强 inline，无残留', () => {
        const { root, block, min } = buildClock();
        applyHDREffect(1.5);
        removeHDREffect();

        expect(root.style.getPropertyValue('opacity')).toBe('0.8');
        expect(block.style.getPropertyValue('filter')).toBe('blur(0px)');
        expect(min.style.getPropertyValue('background-color')).toBe('');
        expect(min.style.getPropertyValue('background-clip')).toBe('');
        expect(min.style.getPropertyValue('-webkit-text-fill-color')).toBe('');
        expect(min.hasAttribute('data-hdr-text')).toBe(false);
    });
});

describe('inspectHDRTargets', () => {
    test('只读枚举目标，不留下增强 inline', () => {
        buildClock();
        const info = inspectHDRTargets();

        const min = info.find(t => t.selector === '#clock .min');
        expect(min).toBeDefined();
        expect(min?.eligible).toBe(true);
        expect(min?.applied).toBe(false);
        expect(document.querySelector('#clock .min')?.hasAttribute('data-hdr-text')).toBe(false);
    });
});

describe('inspectCompositingBlockers', () => {
    const byProp = (prop: string) => inspectCompositingBlockers().filter(b => b.prop === prop);

    test('列出会阻断 HDR 的祖先属性并标注是否已自动清除', () => {
        buildClock();

        // opacity 0.8 与 filter blur(0px) 都是阻断项，且 dom 层会自动清零
        const opacity = byProp('opacity')[0];
        expect(opacity?.handled).toBe(true);
        expect(opacity?.value).toBe('0.8');
        expect(opacity?.node).toBe('div#clock');
        expect(opacity?.selectors).toContain('#clock .min');
        expect(byProp('filter')[0]?.handled).toBe(true);
    });

    test('未处理的阻断项（transform）也会被列出', () => {
        const { root } = buildClock();
        root.style.setProperty('transform', 'translate(-50%, -50%)');

        const transform = byProp('transform')[0];
        expect(transform?.handled).toBe(false);
        expect(transform?.node).toBe('div#clock');
    });

    test('效果激活时报告的是清除前的原值，而非被清零后的样子', () => {
        buildClock();
        applyHDREffect(1.5);

        // 激活后 computed opacity 已是 1、filter 已是 none，但扫描应还原真相
        expect(byProp('opacity')[0]?.value).toBe('0.8');
        expect(byProp('filter')[0]?.value).toBe('blur(0px)');
    });

    test('祖先链干净时返回空数组', () => {
        document.body.innerHTML = '<div id="clock"><div class="min" style="color:#fff">12</div></div>';
        expect(inspectCompositingBlockers()).toEqual([]);
    });
});
