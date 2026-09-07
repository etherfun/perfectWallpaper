// @vitest-environment jsdom
/**
 * Tests for per-component acrylic background shadow (每组件背景阴影)
 *
 * 覆盖三层：
 *   - buildAcrylicShadow：强度 0..100 → 透明度 0..0.75 的映射与钳制
 *   - applyGlass boxShadow 令牌：string 写入 / null 删除 / undefined 不动，
 *     且独立于全局亚克力覆盖（覆盖生效期间仍即时落盘，关闭后从缓存回放）
 *   - handler 分支：clock（store 键合并）与 dockbar（模块级状态合并）
 */
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockDockbar } = vi.hoisted(() => ({
    mockDockbar: {
        ensureInitialized: vi.fn(),
        updateConfig: vi.fn(),
        setEnabled: vi.fn(),
    },
}));

vi.mock('@/modules/dockbar', () => ({
    getDockBar: vi.fn(() => mockDockbar),
    initDockBar: vi.fn(),
}));
vi.mock('@/utils/elementManager', () => ({
    elements: {
        body: document.body,
        clock: { container: document.createElement('div') },
        date: { container: document.createElement('div') },
        countdown: { container: document.createElement('div') },
        hitokoto: { container: document.createElement('div') },
        playerControl: { container: document.createElement('div') },
        sakura: document.createElement('canvas'),
        myvideo: document.createElement('video'),
        myAudio: document.createElement('audio'),
    },
}));

import { useTimeProperties } from '@/modules/clock/useTimeProperties';
import { useDockBarProperties } from '@/modules/dockbar/useDockBarProperties';
import { useConfigStore } from '@/stores/config';
import { applyGlass, applyGlobalGlassOverride, buildAcrylicShadow } from '@/tokens/glass.tokens';
import type { WallpaperProperties } from '@/types/types';

beforeEach(() => {
    setActivePinia(createPinia());
    document.body.removeAttribute('style');
    if (typeof globalThis.ResizeObserver === 'undefined') {
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        } as unknown as typeof ResizeObserver;
    }
    mockDockbar.ensureInitialized.mockClear();
    mockDockbar.updateConfig.mockClear();
});

function shadowVar(prefix: string): string {
    return document.body.style.getPropertyValue(`--${prefix}-box-shadow`);
}

describe('buildAcrylicShadow — 强度映射', () => {
    test('0 → 全透明，50 → 0.375，100 → 0.750', () => {
        expect(buildAcrylicShadow(0)).toBe('0 8px 24px rgba(0, 0, 0, 0.000)');
        expect(buildAcrylicShadow(50)).toBe('0 8px 24px rgba(0, 0, 0, 0.375)');
        expect(buildAcrylicShadow(100)).toBe('0 8px 24px rgba(0, 0, 0, 0.750)');
    });

    test('超界值被钳制', () => {
        expect(buildAcrylicShadow(-5)).toBe('0 8px 24px rgba(0, 0, 0, 0.000)');
        expect(buildAcrylicShadow(999)).toBe('0 8px 24px rgba(0, 0, 0, 0.750)');
    });
});

describe('applyGlass boxShadow 令牌', () => {
    test('string 写入、null 删除、undefined 不动', () => {
        applyGlass('clock', { boxShadow: '0 8px 24px rgba(0, 0, 0, 0.375)' });
        expect(shadowVar('clock')).toBe('0 8px 24px rgba(0, 0, 0, 0.375)');

        applyGlass('clock', { yakeli: 0.5 });
        expect(shadowVar('clock')).toBe('0 8px 24px rgba(0, 0, 0, 0.375)');

        applyGlass('clock', { boxShadow: null });
        expect(shadowVar('clock')).toBe('');
    });

    test('独立于全局亚克力覆盖：覆盖生效期间仍即时落盘', () => {
        applyGlobalGlassOverride(true, { yakeliEnabled: true, yakeli: 0.5 });
        applyGlass('clock', { boxShadow: '0 8px 24px rgba(0, 0, 0, 0.500)' });
        expect(shadowVar('clock')).toBe('0 8px 24px rgba(0, 0, 0, 0.500)');
        // 覆盖接管 yakeli 但不接管阴影
        expect(document.body.style.getPropertyValue('--clock-yakeli')).toBe('0.5');
    });

    test('覆盖关闭后从组件令牌缓存回放阴影值', () => {
        applyGlass('clock', { boxShadow: '0 8px 24px rgba(0, 0, 0, 0.375)' });
        applyGlobalGlassOverride(true, { yakeliEnabled: true, yakeli: 0.9 });
        applyGlass('clock', { boxShadow: '0 8px 24px rgba(0, 0, 0, 0.750)' });
        applyGlobalGlassOverride(false, {});
        expect(shadowVar('clock')).toBe('0 8px 24px rgba(0, 0, 0, 0.750)');
    });
});

describe('useTimeProperties — clock 阴影分支（store 键合并）', () => {
    test('开启 + 强度一次推送：写入 store 与 CSS 变量', () => {
        const store = useConfigStore();
        useTimeProperties(
            {
                oclock_shadow_show: { value: true },
                oclock_shadow_strength: { value: 80 },
            } as never as WallpaperProperties,
            false
        );
        expect(store.oclock_shadow_show).toBe(true);
        expect(store.oclock_shadow_strength).toBe(80);
        expect(shadowVar('clock')).toBe('0 8px 24px rgba(0, 0, 0, 0.600)');
    });

    test('仅推送强度：show 取 store 值，不覆盖已有开关', () => {
        const store = useConfigStore();
        useTimeProperties(
            { oclock_shadow_show: { value: true } } as never as WallpaperProperties,
            false
        );
        useTimeProperties(
            { oclock_shadow_strength: { value: 100 } } as never as WallpaperProperties,
            false
        );
        expect(store.oclock_shadow_show).toBe(true);
        expect(store.oclock_shadow_strength).toBe(100);
        expect(shadowVar('clock')).toBe('0 8px 24px rgba(0, 0, 0, 0.750)');
    });

    test('关闭：删除 CSS 变量（SCSS 回退默认）', () => {
        useTimeProperties(
            { oclock_shadow_show: { value: true } } as never as WallpaperProperties,
            false
        );
        expect(shadowVar('clock')).not.toBe('');
        useTimeProperties(
            { oclock_shadow_show: { value: false } } as never as WallpaperProperties,
            false
        );
        expect(shadowVar('clock')).toBe('');
    });
});

describe('useDockBarProperties — dockbar 阴影分支（模块级状态合并）', () => {
    test('show 与 strength 分开推送仍正确合并', () => {
        useDockBarProperties(
            { dockbar_shadow_show: { value: true } } as never as WallpaperProperties,
            false
        );
        expect(shadowVar('dockbar')).toBe('0 8px 24px rgba(0, 0, 0, 0.375)');
        useDockBarProperties(
            { dockbar_shadow_strength: { value: 0 } } as never as WallpaperProperties,
            false
        );
        expect(shadowVar('dockbar')).toBe('0 8px 24px rgba(0, 0, 0, 0.000)');
    });

    test('关闭：删除变量，dockbar 回退其原静态阴影（SCSS 默认值）', () => {
        useDockBarProperties(
            { dockbar_shadow_show: { value: true } } as never as WallpaperProperties,
            false
        );
        useDockBarProperties(
            { dockbar_shadow_show: { value: false } } as never as WallpaperProperties,
            false
        );
        expect(shadowVar('dockbar')).toBe('');
    });
});
