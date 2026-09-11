// @vitest-environment jsdom
/**
 * Tests for version manager's init/show gating
 *
 * Locks in the Promise 闸门 behavior: showVersionInfo() called while
 * initUpdateModal() is in flight must WAIT for initialization to finish
 * (event-driven, no polling), then show the modal exactly once.
 *
 * manager.ts 在模块顶层绑定 Pinia store，本文件先激活 Pinia 再动态导入。
 * fillModalContent 的 Markdown 渲染被 mock 掉——初始化即使失败也会走
 * 兜底弹窗并置位 isInitialized，不影响闸门断言。
 */
import { mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { useVersionStore } from '@/modules/version/store';

const { mockGetVersionHistory } = vi.hoisted(() => ({
    mockGetVersionHistory: vi.fn(),
}));

vi.mock('@/modules/version/config', () => ({
    versionConfig: {
        CURRENT_VERSION: '9.9.9',
        SHOW_SETTINGS: {
            showOnUpdate: true,
            showOnFirstLoad: true,
            autoCloseDelay: 0,
        },
        VERSION_HISTORY: [],
        IMAGE_SETTINGS: { maxHeight: '200px' },
        // showVersionInfo 的 rAF 回调会触发 applyImageSourceFallback，关闭以跳过图片兜底
        GITHUB_IMAGE: { enabled: false, baseUrl: '', timeoutMs: 1000 },
    },
    getVersionHistoryPromise: mockGetVersionHistory,
}));

vi.mock('@/utils/i18n', () => ({
    globalT: (key: string) => key,
    i18n: { global: { locale: { value: 'zh-CN' } } },
}));

vi.mock('@/modules/version/simple-markdown', () => ({
    SimpleMarkdown: class {
        render(): string {
            return '';
        }
    },
}));

let versionManagerClass: typeof import('@/modules/version/manager').versionManager;

beforeAll(async () => {
    setActivePinia(createPinia());
    // Vue 宿主：version store 由 App 常驻组件消费，测试里挂一个空组件
    // 提供 app 上下文（manager 内部不依赖组件实例）
    const Host = defineComponent({ setup: () => () => h('div') });
    mount(Host);
    ({ versionManager: versionManagerClass } = await import('@/modules/version/manager'));
});

beforeEach(() => {
    vi.useFakeTimers();
    mockGetVersionHistory.mockReset();
    useVersionStore().visible = false;
});

describe('versionManager init/show gating', () => {
    test('showVersionInfo waits for in-flight init then shows modal', async () => {
        const mgr = new versionManagerClass();
        let resolveFetch!: (v: unknown) => void;
        mockGetVersionHistory.mockReturnValue(
            new Promise(resolve => {
                resolveFetch = resolve;
            })
        );

        const initPromise = mgr.initUpdateModal();
        await vi.advanceTimersByTimeAsync(0); // init 进入在途状态

        const showPromise = mgr.showVersionInfo();
        await vi.advanceTimersByTimeAsync(0);

        // 初始化未完成：弹窗不得显示
        expect(useVersionStore().visible).toBe(false);

        resolveFetch([
            {
                version: '1.0.0',
                date: '2026-01-01',
                titleKey: 'version_1_0_0_title',
                changesKey: 'version_1_0_0_changes',
            },
        ]);
        await vi.advanceTimersByTimeAsync(0); // 初始化完成 → 闸门放行
        await showPromise;

        // showModal 内部有 100ms 的过渡延迟
        vi.advanceTimersByTime(100);
        expect(useVersionStore().visible).toBe(true);
        await initPromise;
    });

    test('showVersionInfo shows modal immediately when not initializing', async () => {
        const mgr = new versionManagerClass();
        mockGetVersionHistory.mockResolvedValue([]);
        const showPromise = mgr.showVersionInfo();
        await vi.advanceTimersByTimeAsync(0); // 首次：初始化 + 显示

        vi.advanceTimersByTime(100);
        expect(useVersionStore().visible).toBe(true);
        await showPromise;
    });
});
