// @vitest-environment jsdom
/**
 * Tests for src/modules/slide/sources/loader.ts — onImageLoad 的转存集成。
 *
 * 远程图加载完成后应先转存（blob:），背景过渡与 RGB 取色都用转存后的 URL
 * （防直链地址不再被二次请求）；runtime.photo.currentImg 保留原始 URL——
 * 本地播放列表把它当游标用（nextImage 的 indexOf）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runtimePhoto = vi.hoisted(() => ({
    currentImg: null as string | null,
    nextphoto: false,
}));

const transitionBackground = vi.hoisted(() => vi.fn());
const background2canvas = vi.hoisted(() => vi.fn());

vi.mock('@/stores/runtime', () => ({
    useRuntimeStore: () => ({ photo: runtimePhoto, myList: [] }),
}));
vi.mock('@/stores/config', () => ({
    useConfigStore: () => ({ rgb_show: true }),
}));
vi.mock('@/utils/logger', () => ({
    debugLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/modules/slide/transition', () => ({ transitionBackground }));
vi.mock('@/modules/rgb-effect/RGB', () => ({ background2canvas }));

let objectUrlSeq = 0;
const realCreateObjectUrl = URL.createObjectURL;

beforeEach(() => {
    objectUrlSeq = 0;
    vi.useFakeTimers();
    runtimePhoto.currentImg = null;
    runtimePhoto.nextphoto = false;
    vi.stubGlobal(
        'fetch',
        vi.fn(
            async () =>
                ({
                    ok: true,
                    status: 200,
                    blob: async () => new Blob(['image-bytes']),
                }) as unknown as Response
        )
    );
    URL.createObjectURL = vi.fn(
        () => `blob:mock-${++objectUrlSeq}`
    ) as unknown as typeof URL.createObjectURL;
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
    URL.createObjectURL = realCreateObjectUrl;
    transitionBackground.mockClear();
    background2canvas.mockClear();
});

describe('onImageLoad 转存集成', () => {
    it('背景过渡与 RGB 都用转存后的 blob URL，currentImg 保留原始 URL', async () => {
        vi.resetModules();
        const { onImageLoad } = await import('@/modules/slide/sources/loader');
        const raw = 'https://cdn.example.com/pic/uuid-1.jpg';

        await onImageLoad(raw);
        vi.advanceTimersByTime(100); // RGB 的 100ms 延迟同步

        expect(runtimePhoto.currentImg).toBe(raw);
        expect(transitionBackground).toHaveBeenCalledTimes(1);
        const display = transitionBackground.mock.calls[0]?.[0] as string;
        expect(display).toMatch(/^blob:/);
        expect(background2canvas).toHaveBeenCalledWith(display, false);
    });

    it('rgb_show 关闭时不触发 background2canvas', async () => {
        vi.resetModules();
        vi.doMock('@/stores/config', () => ({ useConfigStore: () => ({ rgb_show: false }) }));
        const { onImageLoad } = await import('@/modules/slide/sources/loader');

        await onImageLoad('https://cdn.example.com/pic/uuid-2.jpg');
        vi.advanceTimersByTime(200);

        expect(transitionBackground).toHaveBeenCalledTimes(1);
        expect(background2canvas).not.toHaveBeenCalled();
    });

    it('转存失败时回退原始 URL，行为与现状一致', async () => {
        vi.resetModules();
        // 前一个用例的 doMock（rgb_show:false）对后续 import 仍生效，这里恢复默认
        vi.doMock('@/stores/config', () => ({ useConfigStore: () => ({ rgb_show: true }) }));
        vi.stubGlobal(
            'fetch',
            vi.fn(
                async () =>
                    ({
                        ok: false,
                        status: 403,
                        blob: async () => new Blob(),
                    }) as unknown as Response
            )
        );
        const { onImageLoad } = await import('@/modules/slide/sources/loader');
        const raw = 'https://cdn.example.com/pic/uuid-3.jpg';

        await onImageLoad(raw);
        vi.advanceTimersByTime(100);

        expect(transitionBackground).toHaveBeenCalledWith(raw);
        expect(background2canvas).toHaveBeenCalledWith(raw, false);
    });
});
