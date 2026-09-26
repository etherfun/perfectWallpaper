// @vitest-environment jsdom
/**
 * Tests for src/modules/hdr/useHDRProperties.ts
 *
 * Covers:
 *   - handler patches store and syncs the HDR effect (body class / CSS var / inline styles)
 *   - HDR target text gets background-clip:text inline styles; dark text stays untouched
 *   - disabling removes inline styles and state hooks
 *   - unsupported environments (matchMedia reports standard range) keep everything SDR
 *   - unrelated pushes early-exit without touching store or DOM
 *   - hdr_debug button opens the HDR debugger panel (FirstLoad guarded)
 *   - debugger force override / inspectHDRTargets / intensity control
 */

import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { closeHDRDebugger, setHDRIntensity, showHDRDebugger } from '@/modules/hdr/debugger';
import { useHDRDebuggerStore } from '@/modules/hdr/debugger/store';
import { inspectHDRTargets } from '@/modules/hdr/dom';
import { getHDRDebugState, setHDRForceSupported } from '@/modules/hdr/index';
import { useHDRProperties } from '@/modules/hdr/useHDRProperties';
import { useConfigStore } from '@/stores/config';

const WALLPAPER_HTML = `
    <div id="clock"><div class="min" style="color: rgb(255, 255, 255)">12:34</div></div>
    <div id="hitokoto"><div class="text2" style="color: rgb(80, 80, 80)">——作者</div></div>
`;

const stubMatchMedia = (hdr: boolean): void => {
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: hdr && query === '(dynamic-range: high)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }));
};

beforeEach(() => {
    setActivePinia(createPinia());
    document.body.innerHTML = WALLPAPER_HTML;
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const minEl = (): HTMLElement | null => document.querySelector('#clock .min');

describe('useHDRProperties', () => {
    test('patches the store and applies HDR styles to bright text', () => {
        stubMatchMedia(true);
        const store = useConfigStore();
        useHDRProperties({
            hdr_enabled: { value: true },
            hdr_intensity: { value: 150 },
        } as never);

        expect(store.hdr_enabled).toBe(true);
        expect(store.hdr_intensity).toBe(150);
        expect(document.body.classList.contains('hdr-active')).toBe(true);
        expect(document.body.style.getPropertyValue('--hdr-level')).toBe('1.50');

        const min = minEl();
        expect(min?.getAttribute('data-hdr-text')).toBe('1');
        expect(min?.style.getPropertyValue('background-color')).toBe(
            'color(display-p3 1.5 1.5 1.5)'
        );
        // 注：jsdom(cssstyle) 不支持存储带前缀的 -webkit-background-clip，
        // 这里只断言标准属性；浏览器端 dom.ts 会同时写入 -webkit- 前缀写法。
        // 列表形式：第一层是目标自带的 ICC 探针图（border-box 正常绘制），
        // 第二层与 background-color（HDR 填充色）仍裁到文字上。
        expect(min?.style.getPropertyValue('background-clip')).toBe('text');
        expect(min?.style.getPropertyValue('background-image')).toContain('hdr-probe.png');
        expect(min?.style.getPropertyValue('-webkit-text-fill-color')).toBe('transparent');
    });

    test('patches hdr_knee and clamps it into 50-95', () => {
        stubMatchMedia(true);
        const store = useConfigStore();
        useHDRProperties({
            hdr_enabled: { value: true },
            hdr_knee: { value: 60 },
        } as never);
        expect(store.hdr_knee).toBe(60);

        useHDRProperties({ hdr_knee: { value: 10 } } as never);
        expect(store.hdr_knee).toBe(50);
        useHDRProperties({ hdr_knee: { value: 120 } } as never);
        expect(store.hdr_knee).toBe(95);
        useHDRProperties({ hdr_knee: { value: Number.NaN } } as never);
        expect(store.hdr_knee).toBe(95); // 非法值不写入
    });

    test('patches bg_hdr_* (背景独立参数) with clamping', () => {
        stubMatchMedia(true);
        const store = useConfigStore();
        useHDRProperties({
            hdr_enabled: { value: true },
            hdr_intensity: { value: 150 },
            bg_hdr_enabled: { value: true },
            bg_hdr_intensity: { value: 260 },
            bg_hdr_gain_mode: { value: 'uniform' },
            bg_hdr_knee: { value: 60 },
            bg_hdr_area_cap: { value: false },
            bg_hdr_desat: { value: 300 },
            bg_hdr_shoulder: { value: false },
            bg_hdr_auto_strength: { value: true },
            bg_hdr_dither: { value: 150 },
        } as never);

        expect(store.bg_hdr_enabled).toBe(true);
        expect(store.bg_hdr_intensity).toBe(260);
        expect(store.bg_hdr_gain_mode).toBe('uniform');
        expect(store.bg_hdr_knee).toBe(60);
        expect(store.bg_hdr_area_cap).toBe(false);
        expect(store.bg_hdr_desat).toBe(100); // 300 钳到 100
        expect(store.bg_hdr_shoulder).toBe(false);
        expect(store.bg_hdr_auto_strength).toBe(true);
        expect(store.bg_hdr_dither).toBe(150);

        useHDRProperties({ bg_hdr_intensity: { value: 10 } } as never);
        expect(store.bg_hdr_intensity).toBe(100);
        useHDRProperties({ bg_hdr_intensity: { value: 999 } } as never);
        expect(store.bg_hdr_intensity).toBe(400);
        useHDRProperties({ bg_hdr_intensity: { value: Number.NaN } } as never);
        expect(store.bg_hdr_intensity).toBe(400); // 非法值不写入
        useHDRProperties({ bg_hdr_knee: { value: 10 } } as never);
        expect(store.bg_hdr_knee).toBe(50);
        useHDRProperties({ bg_hdr_knee: { value: 120 } } as never);
        expect(store.bg_hdr_knee).toBe(95);
        useHDRProperties({ bg_hdr_enabled: { value: false } } as never);
        expect(store.bg_hdr_enabled).toBe(false);
        useHDRProperties({ bg_hdr_gain_mode: { value: '乱码' } } as never);
        expect(store.bg_hdr_gain_mode).toBe('gain_map'); // 非法值回退增益图
        useHDRProperties({ bg_hdr_desat: { value: Number.NaN } } as never);
        expect(store.bg_hdr_desat).toBe(100); // 非法值不写入
        useHDRProperties({ bg_hdr_area_cap: { value: true } } as never);
        expect(store.bg_hdr_area_cap).toBe(true);
        useHDRProperties({ bg_hdr_shoulder: { value: true } } as never);
        expect(store.bg_hdr_shoulder).toBe(true);
        useHDRProperties({ bg_hdr_auto_strength: { value: false } } as never);
        expect(store.bg_hdr_auto_strength).toBe(false);
        useHDRProperties({ bg_hdr_dither: { value: 0 } } as never);
        expect(store.bg_hdr_dither).toBe(0);
        useHDRProperties({ bg_hdr_dither: { value: 999 } } as never);
        expect(store.bg_hdr_dither).toBe(200); // 上限钳制
        useHDRProperties({ bg_hdr_dither: { value: Number.NaN } } as never);
        expect(store.bg_hdr_dither).toBe(200); // 非法值不写入
    });

    test('bg_hdr_* push does not change the global text HDR level', () => {
        stubMatchMedia(true);
        useHDRProperties({
            hdr_enabled: { value: true },
            hdr_intensity: { value: 150 },
        } as never);
        expect(document.body.style.getPropertyValue('--hdr-level')).toBe('1.50');

        useHDRProperties({ bg_hdr_intensity: { value: 400 } } as never);
        // 文字层倍率仍按全局 hdr_intensity；背景走自己的 bg_hdr_intensity
        expect(document.body.style.getPropertyValue('--hdr-level')).toBe('1.50');
        expect(useConfigStore().bg_hdr_intensity).toBe(400);
        expect(useConfigStore().hdr_intensity).toBe(150);
    });

    test('patches hdr_compat_mode and toggles the compat body class', () => {
        stubMatchMedia(true);
        const store = useConfigStore();

        useHDRProperties({
            hdr_enabled: { value: true },
            hdr_compat_mode: { value: true },
        } as never);

        expect(store.hdr_compat_mode).toBe(true);
        // 兼容模式的可见信号：body 上的 hdr-compat 类（驱动探针位置等回退样式）
        expect(document.body.classList.contains('hdr-compat')).toBe(true);

        useHDRProperties({ hdr_compat_mode: { value: false } } as never);
        expect(store.hdr_compat_mode).toBe(false);
        expect(document.body.classList.contains('hdr-compat')).toBe(false);
    });

    test('leaves dark text untouched', () => {
        stubMatchMedia(true);
        useHDRProperties({ hdr_enabled: { value: true } } as never);

        const author = document.querySelector<HTMLElement>('#hitokoto .text2');
        expect(author?.getAttribute('data-hdr-text')).toBeNull();
        expect(author?.style.getPropertyValue('-webkit-text-fill-color')).toBe('');
    });

    test('disabling removes inline styles and state hooks', () => {
        stubMatchMedia(true);
        useHDRProperties({ hdr_enabled: { value: true } } as never);
        useHDRProperties({ hdr_enabled: { value: false } } as never);

        const store = useConfigStore();
        expect(store.hdr_enabled).toBe(false);
        expect(document.body.classList.contains('hdr-active')).toBe(false);
        expect(document.body.style.getPropertyValue('--hdr-level')).toBe('');
        const min = minEl();
        expect(min?.getAttribute('data-hdr-text')).toBeNull();
        expect(min?.style.getPropertyValue('background-color')).toBe('');
    });

    test('unsupported environment keeps everything SDR even when enabled', () => {
        stubMatchMedia(false);
        useHDRProperties({ hdr_enabled: { value: true } } as never);

        const store = useConfigStore();
        expect(store.hdr_enabled).toBe(true);
        expect(document.body.classList.contains('hdr-active')).toBe(false);
        expect(minEl()?.getAttribute('data-hdr-text')).toBeNull();
    });

    test('early-exits on unrelated pushes without touching store or DOM', () => {
        stubMatchMedia(true);
        useHDRProperties({ tX: { value: 50 } } as never);

        const store = useConfigStore();
        expect(store.hdr_enabled).toBe(false);
        expect(document.body.classList.contains('hdr-active')).toBe(false);
        expect(minEl()?.getAttribute('data-hdr-text')).toBeNull();
    });
});

describe('HDR debugger wiring', () => {
    test('hdr_debug push opens the panel with a fresh snapshot; FirstLoad does not', () => {
        stubMatchMedia(true);
        useHDRProperties({ hdr_debug: { value: true } } as never, true);
        expect(useHDRDebuggerStore().visible).toBe(false);

        useHDRProperties({ hdr_debug: { value: true } } as never, false);
        expect(useHDRDebuggerStore().visible).toBe(true);
        expect(useHDRDebuggerStore().info).not.toBeNull();
        expect(useHDRDebuggerStore().detection).not.toBeNull();

        closeHDRDebugger();
        expect(useHDRDebuggerStore().visible).toBe(false);
    });

    test('unrelated pushes do not reopen the closed panel', () => {
        stubMatchMedia(true);
        showHDRDebugger();
        closeHDRDebugger();
        useHDRProperties({ tX: { value: 1 } } as never);
        expect(useHDRDebuggerStore().visible).toBe(false);
    });

    test('force override enables the effect on unsupported environments', () => {
        stubMatchMedia(false);
        useHDRProperties({ hdr_enabled: { value: true } } as never);
        expect(document.body.classList.contains('hdr-active')).toBe(false);

        setHDRForceSupported(true);
        expect(document.body.classList.contains('hdr-active')).toBe(true);
        expect(getHDRDebugState()).toMatchObject({
            detected: false,
            forceEnabled: true,
            supported: true,
            active: true,
        });

        setHDRForceSupported(false);
        expect(document.body.classList.contains('hdr-active')).toBe(false);
    });

    test('inspectHDRTargets reports selector/luminance/eligibility and preserves inline styles', () => {
        stubMatchMedia(true);
        useHDRProperties({ hdr_enabled: { value: true } } as never);

        const infos = inspectHDRTargets();
        const min = infos.find(t => t.selector === '#clock .min');
        expect(min).toBeDefined();
        expect(min?.eligible).toBe(true);
        expect(min?.luminance).toBe(1);
        expect(min?.applied).toBe(true);
        expect(min?.inlineColor).toBe('color(display-p3 1.5 1.5 1.5)');

        const author = infos.find(t => t.selector === '#hitokoto .text2');
        expect(author?.eligible).toBe(false);
        expect(author?.applied).toBe(false);

        // inspector 不得破坏已应用的 inline（背景色须原样恢复）
        expect(minEl()?.style.getPropertyValue('background-color')).toBe(
            'color(display-p3 1.5 1.5 1.5)'
        );
        expect(minEl()?.getAttribute('data-hdr-text')).toBe('1');
    });

    test('debugger intensity slider patches the store and re-syncs', () => {
        stubMatchMedia(true);
        useHDRProperties({ hdr_enabled: { value: true } } as never);
        setHDRIntensity(200);
        const store = useConfigStore();
        expect(store.hdr_intensity).toBe(200);
        expect(document.body.style.getPropertyValue('--hdr-level')).toBe('2.00');
    });
});
