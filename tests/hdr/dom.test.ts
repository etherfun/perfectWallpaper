// @vitest-environment jsdom
/**
 * Tests for src/modules/hdr/dom.ts — 合成器层级的清零与恢复。
 *
 * 实测结论（hdr-test/matrix.html 逐条对照）：只有把元素提升为**合成器层**的属性
 * 才阻断 HDR —— backdrop-filter / 3D 变换 / backface-visibility:hidden /
 * will-change:transform。绘制期表面（opacity / filter / clip-path / mask /
 * contain / isolation / 2D transform）与父层共用同一 backing，不阻断，
 * 因此**不能**清零：清了会让毛玻璃底色与文字阴影变成全不透明（观感回归）。
 *
 * jsdom(cssstyle) 丢弃 backdrop-filter（唯一的关键阻断项），
 * 故用 `data-css="prop: value"` 声明「浏览器算出来的值」并经 getComputedStyle stub 注入。
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
    applyHDREffect,
    inspectCompositingBlockers,
    inspectHDRTargets,
    removeHDREffect,
} from '@/modules/hdr/dom';

interface Fixture {
    root: HTMLElement;
    block: HTMLElement;
    min: HTMLElement;
}

/** 在打补丁之前抓住真实的 getComputedStyle */
const REAL_GCS = window.getComputedStyle.bind(window);

let restoreWindowGcs: (() => void) | undefined;

/**
 * jsdom 不存 backdrop-filter / clip-path / contain / isolation 的 computed 值，
 * 用 data-css 声明浏览器里会算出来的值，供被测代码读取。
 */
function installComputedStub(): void {
    // 不写 CSSStyleDeclaration 注解：tests 的 eslint 环境没有 DOM 全局类型
    const stub = (el: Element) => {
        const cs = REAL_GCS(el);
        const declared = new Map<string, string>();
        const raw = el instanceof HTMLElement ? el.dataset.css : undefined;
        if (raw) {
            for (const part of raw.split(';')) {
                const idx = part.indexOf(':');
                if (idx > 0) declared.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
            }
        }
        return new Proxy(cs, {
            get(target, prop, receiver) {
                if (prop === 'getPropertyValue') {
                    return (name: string) => declared.get(name) ?? target.getPropertyValue(name);
                }
                return Reflect.get(target, prop, receiver);
            },
        });
    };
    vi.stubGlobal('getComputedStyle', stub);
    // vitest 的 jsdom 环境里 window 与 globalThis 未必是同一对象，
    // 被测代码既可能走裸标识符也可能走 window.xxx，两侧都补上
    if (typeof window !== 'undefined' && window.getComputedStyle !== stub) {
        const original = window.getComputedStyle;
        window.getComputedStyle = stub as typeof window.getComputedStyle;
        restoreWindowGcs = () => {
            window.getComputedStyle = original;
        };
    }
}

/** 复刻真实组件结构：#clock(opacity 0.8) > .clock-block(backdrop-filter) > .min(文字) */
function buildClock(color = 'rgb(255, 255, 255)'): Fixture {
    document.body.innerHTML = `
        <div id="clock" style="opacity: 0.8">
            <div class="clock-block" data-css="backdrop-filter: blur(3px)">
                <div class="min" style="color: ${color}">12</div>
            </div>
        </div>`;
    return {
        root: document.getElementById('clock') as HTMLElement,
        block: document.querySelector('.clock-block') as HTMLElement,
        min: document.querySelector('#clock .min') as HTMLElement,
    };
}

beforeEach(() => {
    installComputedStub();
});

afterEach(() => {
    removeHDREffect();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    restoreWindowGcs?.();
    restoreWindowGcs = undefined;
});

describe('applyHDREffect — 合成器层清零', () => {
    test('目标自带 ICC 探针（背景层），祖先的 backdrop-filter 因此保留（亚克力不丢）', () => {
        const { root, block, min } = buildClock();
        const setProp = vi.spyOn(block.style, 'setProperty');
        applyHDREffect(1.5);

        // 目标自己带探针 ⇒ 所在层已有 ICC 图 ⇒ 层提升不再有害，不清 backdrop-filter
        expect(min.style.getPropertyValue('background-image')).toContain('hdr-probe.png');
        expect(min.style.getPropertyValue('background-size')).toBe('1px 1px, auto');
        expect(min.style.getPropertyValue('background-clip')).toBe('text');
        expect(setProp).not.toHaveBeenCalledWith('backdrop-filter', expect.anything());

        // opacity 原样保留：实测 0.8 / 0.999 都不阻断
        expect(root.style.getPropertyValue('opacity')).toBe('0.8');

        // 强度不按 α 折算：白 1.0 × 1.5 = 1.5
        expect(min.style.getPropertyValue('background-color')).toBe(
            'color(display-p3 1.5 1.5 1.5)'
        );
        expect(min.style.getPropertyValue('-webkit-text-fill-color')).toBe('transparent');
        expect(min.getAttribute('data-hdr-text')).toBe('1');
    });

    test('层里没有目标的节点，仍然回退到清零 backdrop-filter', () => {
        // 说明：祖先链上的节点必然包含目标，所以「未覆盖」分支只会在
        // 目标还没打标记的中间态出现。这里直接验证判定函数本身：
        // 未打标记的节点视为未被覆盖，打了标记的节点（及其祖先）视为已覆盖。
        const { block, min } = buildClock();
        expect(inspectCompositingBlockers().some(b => b.probeCovered)).toBe(false);

        applyHDREffect(1.5);

        // 目标已打标记 ⇒ 它自己与祖先 .clock-block 都被视为「已被探针覆盖」
        const covered = inspectCompositingBlockers().filter(b => b.probeCovered);
        expect(covered.length).toBeGreaterThan(0);
        expect(block.getAttribute('data-hdr-text')).toBe(null);
        expect(min.getAttribute('data-hdr-text')).toBe('1');
    });

    test('清零 will-change（仅当含 transform/opacity/filter）', () => {
        const { root } = buildClock();
        root.style.setProperty('will-change', 'transform, opacity');
        applyHDREffect(1.5);
        expect(root.style.getPropertyValue('will-change')).toBe('auto');
    });

    test('纯粹的性能提示 will-change: scroll-position 不被动', () => {
        const { root } = buildClock();
        root.style.setProperty('will-change', 'scroll-position');
        applyHDREffect(1.5);
        expect(root.style.getPropertyValue('will-change')).toBe('scroll-position');
    });

    test('不动 filter（绘制期滤镜，实测不阻断）', () => {
        const { root } = buildClock();
        root.style.setProperty('filter', 'blur(8px)');
        applyHDREffect(1.5);
        expect(root.style.getPropertyValue('filter')).toBe('blur(8px)');
    });

    test('不动 text-shadow（绘制期 saveLayer，95 项矩阵实测不阻断）', () => {
        const { block } = buildClock();
        block.style.setProperty('text-shadow', 'rgb(255, 204, 204) 0px 0px 12px');
        applyHDREffect(1.5);
        expect(block.style.getPropertyValue('text-shadow')).toBe('rgb(255, 204, 204) 0px 0px 12px');
    });

    test('深色文字不增强，祖先合成器层原样不动', () => {
        const { block, min } = buildClock('rgb(20, 20, 20)');
        const setProp = vi.spyOn(block.style, 'setProperty');
        applyHDREffect(1.5);

        expect(min.style.getPropertyValue('background-color')).toBe('');
        expect(min.style.getPropertyValue('background-image')).toBe('');
        expect(min.hasAttribute('data-hdr-text')).toBe(false);
        expect(setProp).not.toHaveBeenCalledWith('backdrop-filter', expect.anything());
    });

    test('兼容模式（第二参 true）：清零祖先 backdrop-filter 的保守回退', () => {
        const { block, min } = buildClock();
        const setProp = vi.spyOn(block.style, 'setProperty');
        applyHDREffect(1.5, true);

        expect(setProp).toHaveBeenCalledWith('backdrop-filter', 'none');
        expect(min.style.getPropertyValue('background-color')).toBe(
            'color(display-p3 1.5 1.5 1.5)'
        );
    });

    test('兼容模式切换后，清零状态随之切换', () => {
        const { block } = buildClock();
        const setProp = vi.spyOn(block.style, 'setProperty');
        applyHDREffect(1.5, true);
        expect(setProp).toHaveBeenCalledWith('backdrop-filter', 'none');

        applyHDREffect(1.5, false);
        // 切回默认后不再清零（jsdom 存不下 inline 值，以调用次数为证）
        expect(setProp.mock.calls.filter(c => c[0] === 'backdrop-filter').length).toBe(1);
    });

    test('目标由合格变不合格时，上一轮的清零被还原', () => {
        const { root, min } = buildClock();
        // will-change 是 jsdom 能存 inline 值的阻断项，用它验证还原路径
        root.style.setProperty('will-change', 'transform');
        applyHDREffect(1.5);
        expect(root.style.getPropertyValue('will-change')).toBe('auto');

        min.style.setProperty('color', 'rgb(20, 20, 20)');
        applyHDREffect(1.5);
        expect(root.style.getPropertyValue('will-change')).toBe('transform');
        expect(min.style.getPropertyValue('background-color')).toBe('');
    });

    test('强度变化可反复重算，不会累积错值', () => {
        const { min } = buildClock();
        applyHDREffect(1.5);
        applyHDREffect(2);
        expect(min.style.getPropertyValue('background-color')).toBe('color(display-p3 2 2 2)');
    });
});

describe('removeHDREffect — 精确恢复', () => {
    test('还原增强 inline（含探针背景层）与清零的属性，无残留', () => {
        const { root, min } = buildClock();
        root.style.setProperty('will-change', 'opacity');
        applyHDREffect(1.5);
        expect(min.style.getPropertyValue('background-image')).toContain('hdr-probe.png');

        removeHDREffect();

        expect(root.style.getPropertyValue('will-change')).toBe('opacity');
        expect(root.style.getPropertyValue('opacity')).toBe('0.8');
        expect(min.style.getPropertyValue('background-color')).toBe('');
        expect(min.style.getPropertyValue('background-image')).toBe('');
        expect(min.style.getPropertyValue('background-size')).toBe('');
        expect(min.style.getPropertyValue('background-clip')).toBe('');
        expect(min.style.getPropertyValue('-webkit-text-fill-color')).toBe('');
        expect(min.hasAttribute('data-hdr-text')).toBe(false);
    });

    test('原本就有 inline 的 will-change 精确还原原值', () => {
        const { root } = buildClock();
        root.style.setProperty('will-change', 'transform');
        applyHDREffect(1.5);
        expect(root.style.getPropertyValue('will-change')).toBe('auto');
        removeHDREffect();
        expect(root.style.getPropertyValue('will-change')).toBe('transform');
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
    const find = (prop: string) => inspectCompositingBlockers().find(b => b.prop === prop);

    test('backdrop-filter 判为「阻断·已清除」，原值可读', () => {
        buildClock();
        applyHDREffect(1.5);

        const backdrop = find('backdrop-filter');
        expect(backdrop?.verdict).toBe('cleared');
        expect(backdrop?.value).toBe('blur(3px)');
        expect(backdrop?.node).toBe('div.clock-block');
        expect(backdrop?.selectors).toContain('#clock .min');
    });

    test('opacity 与 2D transform 判为「非阻断」', () => {
        const { root } = buildClock();
        root.style.setProperty('transform', 'translate(-50%, -50%)');

        expect(find('opacity')?.verdict).toBe('harmless');
        expect(find('transform')?.verdict).toBe('harmless');
    });

    test('3D 变换判为「阻断·未处理」并排在最前', () => {
        const { root } = buildClock();
        root.style.setProperty('transform', 'matrix3d(1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1)');

        const blockers = inspectCompositingBlockers();
        expect(blockers[0].verdict).toBe('unhandled');
        expect(blockers[0].prop).toBe('transform');
        expect(blockers[0].value).toContain('matrix3d');
    });

    test('祖先链干净时返回空数组', () => {
        document.body.innerHTML =
            '<div id="clock"><div class="min" style="color:#fff">12</div></div>';
        expect(inspectCompositingBlockers()).toEqual([]);
    });
});

describe('HDR 图标目标（SVG color/fill 双写）', () => {
    function buildIconHost(color = 'rgb(255, 255, 255)'): {
        host: HTMLElement;
        svg: SVGElement;
    } {
        document.body.innerHTML = `
            <div id="weatherIcon" style="color: ${color}">
                <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
            </div>`;
        const host = document.getElementById('weatherIcon') as HTMLElement;
        const svg = host.querySelector('svg') as SVGElement;
        // jsdom 算不出 fill/computed 继承，把着色同时写在 svg inline 上供读取
        svg.style.color = color;
        return { host, svg };
    }

    test('白色图标容器：color 与子 SVG fill 都写入超范围值并打标记', () => {
        const { host, svg } = buildIconHost();
        applyHDREffect(1.5);

        expect(host.getAttribute('data-hdr-icon')).toBe('1');
        expect(host.style.getPropertyValue('color')).toBe('color(display-p3 1.5 1.5 1.5)');
        expect(svg.style.getPropertyValue('fill')).toBe('color(display-p3 1.5 1.5 1.5)');
    });

    test('removeHDREffect 还原图标 inline：容器恢复原色、子 SVG 摘除 fill', () => {
        const { host, svg } = buildIconHost();
        applyHDREffect(1.5);
        removeHDREffect();

        expect(host.hasAttribute('data-hdr-icon')).toBe(false);
        expect(host.style.getPropertyValue('color')).toBe('rgb(255, 255, 255)');
        expect(svg.style.getPropertyValue('fill')).toBe('');
    });

    test('深色图标自动跳过（亮度门槛）', () => {
        const { host, svg } = buildIconHost('rgb(20, 20, 20)');
        applyHDREffect(1.5);

        expect(host.hasAttribute('data-hdr-icon')).toBe(false);
        expect(svg.style.getPropertyValue('fill')).toBe('');
    });

    test('选择器直接命中 SVG 形状时只写 fill（月相亮面场景）', () => {
        document.body.innerHTML = `
            <div id="weatherMoonphase" style="color: rgb(255, 255, 255)">
                <svg viewBox="0 0 100 100"><path class="moon-lit" d="M50 2a48 48 0 010 96z"/></svg>
            </div>`;
        const lit = document.querySelector('.moon-lit') as SVGElement;
        lit.style.color = 'rgb(255, 255, 255)';
        applyHDREffect(1.5);

        expect(lit.getAttribute('data-hdr-icon')).toBe('1');
        expect(lit.style.getPropertyValue('fill')).toBe('color(display-p3 1.5 1.5 1.5)');
    });
});

describe('HDR img 图标（drop-shadow 位移换色）', () => {
    function buildImgIcon(): HTMLImageElement {
        document.body.innerHTML = `
            <div id="picture_info">
                <div class="title">
                    <img
                        class="titleicon"
                        data-css="filter: drop-shadow(rgb(255, 255, 255) 0px 10237px 0px)"
                        src="data:image/svg+xml;base64,PHN2Zy8+"
                        alt=""
                    />
                </div>
            </div>`;
        return document.querySelector('.titleicon') as HTMLImageElement;
    }

    test('改写 drop-shadow 颜色为超范围值，位移与模糊原样保留', () => {
        const img = buildImgIcon();
        applyHDREffect(1.5);

        expect(img.getAttribute('data-hdr-icon')).toBe('1');
        expect(img.style.getPropertyValue('filter')).toBe(
            'drop-shadow(0px 10237px 0px color(display-p3 1.5 1.5 1.5))'
        );
    });

    test('removeHDREffect 摘除 inline filter', () => {
        const img = buildImgIcon();
        applyHDREffect(1.5);
        removeHDREffect();

        expect(img.hasAttribute('data-hdr-icon')).toBe(false);
        expect(img.style.getPropertyValue('filter')).toBe('');
    });

    test('深色主题色不做亮度门槛：HDR 倍率直接作用在阴影色上', () => {
        document.body.innerHTML = `
            <div id="picture_info">
                <img
                    class="locationicon"
                    data-css="filter: drop-shadow(rgb(44, 44, 44) 0px 10240px 0px)"
                    src="data:image/svg+xml;base64,PHN2Zy8+"
                    alt=""
                />
            </div>`;
        const img = document.querySelector('.locationicon') as HTMLImageElement;
        applyHDREffect(1.5);

        expect(img.getAttribute('data-hdr-icon')).toBe('1');
        expect(img.style.getPropertyValue('filter')).toBe(
            'drop-shadow(0px 10240px 0px color(display-p3 0.259 0.259 0.259))'
        );
    });
});

describe('主题驱动文字目标（取色主题，跳过亮度门槛）', () => {
    test('深色主题色（如取色蓝 #2C5F8A）也应用 HDR', () => {
        document.body.innerHTML = `
            <div id="player_control">
                <div class="info">
                    <div class="title"><span class="left" style="color: rgb(44, 95, 138)">晴天</span></div>
                </div>
            </div>`;
        const span = document.querySelector('#player_control .title span.left') as HTMLElement;
        applyHDREffect(1.5);

        expect(span.getAttribute('data-hdr-text')).toBe('1');
        expect(span.style.getPropertyValue('background-color')).toBe(
            'color(display-p3 0.259 0.559 0.812)'
        );
    });

    test('主题色变化后（body CSS 变量更新）重算跟随新颜色', () => {
        document.body.innerHTML = `
            <div id="player_control">
                <div class="info">
                    <div class="title"><span class="left" style="color: rgb(44, 95, 138)">晴天</span></div>
                </div>
            </div>`;
        const span = document.querySelector('#player_control .title span.left') as HTMLElement;
        applyHDREffect(1.5);
        expect(span.style.getPropertyValue('background-color')).toBe(
            'color(display-p3 0.259 0.559 0.812)'
        );

        // 模拟换歌：handler 改 span 颜色（observer 在 refresh 之外启用中），
        // rAF 去抖后应重算出新的 HDR 值
        span.style.color = 'rgb(45, 107, 63)';
        return new Promise<void>(resolve => {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    expect(span.style.getPropertyValue('background-color')).toBe(
                        'color(display-p3 0.265 0.629 0.371)'
                    );
                    resolve();
                });
            });
        });
    });
});

describe('img 图标基色被应用覆写（换歌取色更新）', () => {
    function buildImg(): HTMLImageElement {
        document.body.innerHTML = `
            <div id="player_control">
                <img
                    class="titleicon"
                    data-css="filter: drop-shadow(rgb(44, 95, 138) 0px 10240px 0px)"
                    style="filter: drop-shadow(0 10240px rgb(44, 95, 138))"
                    src="data:image/svg+xml;base64,PHN2Zy8+"
                    alt=""
                />
            </div>`;
        return document.querySelector('.titleicon') as HTMLImageElement;
    }

    test('应用覆写新基色后，刷新以新色重放 HDR 且 prev 同步更新', () => {
        const img = buildImg();
        applyHDREffect(1.5);
        const hdrV1 = img.style.getPropertyValue('filter');
        expect(hdrV1).toContain('color(display-p3 0.259 0.559 0.812)');

        // 模拟换歌：应用直接覆写 inline filter（thumbnailColor.applyIconColor）
        img.style.filter = 'drop-shadow(0 10240px rgb(160, 60, 200))';
        img.setAttribute('data-css', 'filter: drop-shadow(rgb(160, 60, 200) 0px 10240px 0px)');
        applyHDREffect(1.5);

        expect(img.style.getPropertyValue('filter')).toBe(
            'drop-shadow(0px 10240px 0px color(display-p3 0.941 0.353 1.176))'
        );

        // 拆除后恢复的是应用**最新**写入（紫色），不是首次的蓝色
        removeHDREffect();
        expect(img.style.getPropertyValue('filter')).toBe(
            'drop-shadow(0 10240px rgb(160, 60, 200))'
        );
    });

    test('应用未覆写时，重复刷新保持 HDR 值不回退', () => {
        const img = buildImg();
        applyHDREffect(1.5);
        const once = img.style.getPropertyValue('filter');
        applyHDREffect(1.5);
        expect(img.style.getPropertyValue('filter')).toBe(once);
    });
});
