/**
 * useBackgroundProperties 的刷新时序（回归：「换壁纸不刷新」）
 *
 * 本处理器在末尾才统一 `store.$patch(patch)`，但 shouldShow/changeBackground 会
 * **同步读 store**。曾出现：模式 9 改 `background_wallpapermode_9_URL` 时先调
 * changeBackground、patch 还没落地 → 加载器读到的仍是旧 pictures_url，等于重载旧图
 * （dev 预览实测 renders 完全不变，画面永远不换）。`image`(custom)/`chiyuanapi`/
 * `customdirectory` 同类。
 *
 * 这里锁定契约：回调被触发时 store 里已经是新值。
 */
// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const slideApi = vi.hoisted(() => ({
    changeBackground: vi.fn(),
    shouldShow: vi.fn(),
    applyBackgroundStyle: vi.fn(),
    TransitionSwith: vi.fn(),
}));
const coreVideo = vi.hoisted(() => ({
    ChangeVideoModel: vi.fn(),
    ChangeAudioModel: vi.fn(),
    updateMusicPlaylist: vi.fn(),
}));
const timers = vi.hoisted(() => ({
    create: vi.fn(),
    remove: vi.fn(),
    pause: vi.fn(),
    has: vi.fn(() => false),
}));

vi.mock('@/modules/slide', () => slideApi);
vi.mock('@/modules/core/video', () => coreVideo);
vi.mock('@/utils/timer', () => ({ timerManager: timers }));
vi.mock('@/utils/logger', () => ({
    debugLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { useConfigStore } from '@/stores/config';
import { useBackgroundProperties } from '@/modules/slide/useBackgroundProperties';

beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
});

describe('useBackgroundProperties 刷新时序', () => {
    it('模式 9 改 URL：changeBackground 触发时 store 已是新 URL', async () => {
        const store = useConfigStore();
        store.$patch({ wallpaper_mode: 9, pictures_url: 'old.jpg' });
        let seen = '';
        slideApi.changeBackground.mockImplementation(() => {
            seen = useConfigStore().pictures_url ?? '';
        });

        useBackgroundProperties(
            { background_wallpapermode_9_URL: { value: 'new.jpg' } } as never,
            false
        );

        expect(seen).toBe('new.jpg'); // 旧实现读到 'old.jpg' → 加载旧图 = 不刷新
        expect(useConfigStore().pictures_url).toBe('new.jpg');
    });

    it('单图模式换图：shouldShow 触发时 store.custom 已是新路径', async () => {
        const store = useConfigStore();
        store.$patch({ wallpaper_mode: 1, custom: 'C:/old.jpg' });
        let seen = '';
        slideApi.shouldShow.mockImplementation(() => {
            seen = useConfigStore().custom ?? '';
        });

        useBackgroundProperties({ image: { value: 'C:/new.jpg' } } as never, false);

        expect(seen).toBe('C:/new.jpg');
    });

    it('次元 API 换源：shouldShow 触发时 store.chiyuanapi 已是新地址', async () => {
        const store = useConfigStore();
        store.$patch({ wallpaper_mode: 7, chiyuanapi: 'https://t.alcy.cc/ycy/?json' });
        let seen = '';
        slideApi.shouldShow.mockImplementation(() => {
            seen = useConfigStore().chiyuanapi ?? '';
        });

        useBackgroundProperties({ chiyuanapi: { value: 3 } } as never, false);

        expect(seen).toBe('https://t.alcy.cc/ai/?json');
    });
});
