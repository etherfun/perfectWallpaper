// @vitest-environment jsdom
/**
 * Tests for src/modules/core/useLoadingOverlayProperties.ts
 *
 * Covers:
 *   - handler applies font/text/image to #app-loading and patches the store
 *   - handler persists values to localStorage (including empty = cleared)
 *   - unrelated pushes early-exit without writing
 *   - restoreLoadingOverlayStyle reapplies persisted values on startup
 */

import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, test } from 'vitest';

import {
    restoreLoadingOverlayStyle,
    useLoadingOverlayProperties,
} from '@/modules/core/useLoadingOverlayProperties';
import { useConfigStore } from '@/stores/config';

const OVERLAY_HTML = `<div id="app-loading" class="app-loading">
    <div class="app-loading__spinner"></div>
    <div class="app-loading__text">完美壁纸</div>
</div>`;

beforeEach(() => {
    setActivePinia(createPinia());
    document.body.innerHTML = OVERLAY_HTML;
    localStorage.clear();
});

const overlayEl = (): HTMLElement | null => document.getElementById('app-loading');

describe('useLoadingOverlayProperties', () => {
    test('applies custom font/text/image to the overlay and patches the store', () => {
        const store = useConfigStore();
        useLoadingOverlayProperties(
            {
                loadingFont: { value: 'HYWenHei 75W;MIsana' },
                loadingText: { value: 'Hello' },
                loadingImage: { value: 'C:\\imgs\\bg.png' },
            } as never
        );

        expect(store.loading_font).toBe('HYWenHei 75W;MIsana');
        expect(store.loading_text).toBe('Hello');
        expect(store.loading_image).toBe('C:\\imgs\\bg.png');

        expect(overlayEl()?.style.getPropertyValue('--app-loading-font')).toBe(
            '"HYWenHei 75W", MIsana'
        );
        expect(document.querySelector('.app-loading__text')?.textContent).toBe('Hello');
        expect(overlayEl()?.style.backgroundImage).toBe('url("C:/imgs/bg.png")');
    });

    test('persists values to localStorage', () => {
        useLoadingOverlayProperties(
            {
                loadingFont: { value: 'Arial' },
                loadingText: { value: '加载中' },
                loadingImage: { value: 'bg.jpg' },
            } as never
        );

        expect(localStorage.getItem('perfectwall_loading_font')).toBe('Arial');
        expect(localStorage.getItem('perfectwall_loading_text')).toBe('加载中');
        expect(localStorage.getItem('perfectwall_loading_image')).toBe('bg.jpg');
    });

    test('empty values reset to defaults and clear localStorage', () => {
        localStorage.setItem('perfectwall_loading_font', 'Arial');
        localStorage.setItem('perfectwall_loading_text', 'Hello');
        localStorage.setItem('perfectwall_loading_image', 'bg.jpg');

        useLoadingOverlayProperties(
            {
                loadingFont: { value: '' },
                loadingText: { value: '' },
                loadingImage: { value: '' },
            } as never
        );

        expect(overlayEl()?.style.getPropertyValue('--app-loading-font')).toBe('');
        expect(document.querySelector('.app-loading__text')?.textContent).toBe('完美壁纸');
        expect(overlayEl()?.style.backgroundImage).toBe('none');
        expect(localStorage.getItem('perfectwall_loading_font')).toBe('');
        expect(localStorage.getItem('perfectwall_loading_text')).toBe('');
        expect(localStorage.getItem('perfectwall_loading_image')).toBe('');
    });

    test('early-exits on unrelated pushes without touching DOM or storage', () => {
        useLoadingOverlayProperties({ tX: { value: 50 } } as never);

        expect(document.querySelector('.app-loading__text')?.textContent).toBe('完美壁纸');
        expect(localStorage.getItem('perfectwall_loading_font')).toBeNull();
    });
});

describe('restoreLoadingOverlayStyle', () => {
    test('reapplies persisted values to overlay and store', () => {
        localStorage.setItem('perfectwall_loading_font', 'Microsoft YaHei');
        localStorage.setItem('perfectwall_loading_text', '加载中');
        localStorage.setItem('perfectwall_loading_image', 'bg.png');

        restoreLoadingOverlayStyle();

        const store = useConfigStore();
        expect(store.loading_font).toBe('Microsoft YaHei');
        expect(store.loading_text).toBe('加载中');
        expect(store.loading_image).toBe('bg.png');
        expect(overlayEl()?.style.getPropertyValue('--app-loading-font')).toBe(
            '"Microsoft YaHei"'
        );
        expect(document.querySelector('.app-loading__text')?.textContent).toBe('加载中');
        expect(overlayEl()?.style.backgroundImage).toBe('url("bg.png")');
    });

    test('no persisted values → overlay keeps defaults', () => {
        restoreLoadingOverlayStyle();

        expect(overlayEl()?.style.getPropertyValue('--app-loading-font')).toBe('');
        expect(document.querySelector('.app-loading__text')?.textContent).toBe('完美壁纸');
        expect(overlayEl()?.style.backgroundImage).toBe('none');
    });
});
