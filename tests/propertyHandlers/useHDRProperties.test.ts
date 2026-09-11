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
 */

import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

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
        expect(min?.style.getPropertyValue('background-clip')).toBe('text');
        expect(min?.style.getPropertyValue('-webkit-text-fill-color')).toBe('transparent');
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
