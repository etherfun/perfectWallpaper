// @vitest-environment jsdom
/**
 * Tests for src/modules/slide/imageStore.ts — 远程图转存（blob ObjectURL）。
 *
 * 防直链图源（uuid 路径 / 签名地址）对二次请求不友好：可能 403、也可能换一张图。
 * 转存后页内只有一份字节（blob: 同源），背景 / HDR 镜像 / RGB 都读它。
 * 关键行为：转存成功且复用、并发共享一次 fetch、失败回退原始 URL 且不进缓存、
 * 同源与 file:/blob:/data: 透传、缓存超限淘汰并延迟回收。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CROSS = 'https://cdn.example.com/pic/550e8400-uuid.jpg';

function blobResponse(ok = true): Response {
    return {
        ok,
        status: ok ? 200 : 403,
        blob: async () => new Blob(['image-bytes']),
    } as unknown as Response;
}

let objectUrlSeq = 0;
const createdObjectUrls: string[] = [];
const realCreateObjectUrl = URL.createObjectURL;
const realRevokeObjectUrl = URL.revokeObjectURL;

beforeEach(() => {
    objectUrlSeq = 0;
    createdObjectUrls.length = 0;
    vi.useFakeTimers();
    URL.createObjectURL = vi.fn(() => {
        const u = `blob:mock-${++objectUrlSeq}`;
        createdObjectUrls.push(u);
        return u;
    }) as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
    URL.createObjectURL = realCreateObjectUrl;
    URL.revokeObjectURL = realRevokeObjectUrl;
});

async function fresh() {
    vi.resetModules();
    return import('@/modules/slide/imageStore');
}

describe('toStableImageUrl', () => {
    it('跨域 http 图转存为 blob URL（force-cache fetch）', async () => {
        const fetchMock = vi.fn(async () => blobResponse());
        vi.stubGlobal('fetch', fetchMock);
        const { toStableImageUrl } = await fresh();

        const out = await toStableImageUrl(CROSS);

        expect(out).toMatch(/^blob:mock-1$/);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0]?.[0]).toBe(CROSS);
        expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: 'force-cache' });
    });

    it('同 URL 复用缓存，不再发起第二次 fetch', async () => {
        const fetchMock = vi.fn(async () => blobResponse());
        vi.stubGlobal('fetch', fetchMock);
        const { toStableImageUrl } = await fresh();

        const first = await toStableImageUrl(CROSS);
        const second = await toStableImageUrl(CROSS);

        expect(second).toBe(first);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('并发调用共享同一次转存（inflight 去重）', async () => {
        let resolveFetch: ((r: Response) => void) | undefined;
        const fetchMock = vi.fn(() => new Promise<Response>(resolve => (resolveFetch = resolve)));
        vi.stubGlobal('fetch', fetchMock);
        const { toStableImageUrl } = await fresh();

        const p1 = toStableImageUrl(CROSS);
        const p2 = toStableImageUrl(CROSS);
        resolveFetch?.(blobResponse());
        const [a, b] = await Promise.all([p1, p2]);

        expect(a).toBe(b);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('转存失败回退原始 URL，且不进缓存（下次会重试）', async () => {
        const fetchMock = vi.fn(async () => blobResponse(false));
        vi.stubGlobal('fetch', fetchMock);
        const { toStableImageUrl } = await fresh();

        await expect(toStableImageUrl(CROSS)).resolves.toBe(CROSS);
        await expect(toStableImageUrl(CROSS)).resolves.toBe(CROSS);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(URL.createObjectURL).not.toHaveBeenCalled();
    });

    it('同源 / file: / blob: / data: 地址直接透传', async () => {
        const fetchMock = vi.fn(async () => blobResponse());
        vi.stubGlobal('fetch', fetchMock);
        const { toStableImageUrl } = await fresh();

        for (const url of [
            './source/imgs/1.jpg',
            'file:///C:/wallpapers/a.jpg',
            'blob:http://localhost:3000/xxxx',
            'data:image/png;base64,AAAA',
        ]) {
            await expect(toStableImageUrl(url)).resolves.toBe(url);
        }
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('缓存超限淘汰最旧项并延迟回收；被淘汰的 URL 再次使用会重新转存', async () => {
        const fetchMock = vi.fn(async () => blobResponse());
        vi.stubGlobal('fetch', fetchMock);
        const { toStableImageUrl } = await fresh();

        const urls = Array.from({ length: 7 }, (_, i) => `https://cdn.example.com/${i}.jpg`);
        for (const url of urls) await toStableImageUrl(url);

        expect(URL.revokeObjectURL).not.toHaveBeenCalled(); // 淘汰后仍在延迟期
        vi.advanceTimersByTime(60_000);
        expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1); // 只回收被淘汰的那张
        expect(URL.revokeObjectURL).toHaveBeenCalledWith(createdObjectUrls[0]);

        await toStableImageUrl(urls[0]);
        expect(fetchMock).toHaveBeenCalledTimes(8); // 已被回收 → 重新转存
    });

    it('被淘汰项重新使用会重新转存，旧 blob 到期仍被回收', async () => {
        const fetchMock = vi.fn(async () => blobResponse());
        vi.stubGlobal('fetch', fetchMock);
        const { toStableImageUrl } = await fresh();

        const urls = Array.from({ length: 7 }, (_, i) => `https://cdn.example.com/${i}.jpg`);
        for (const url of urls) await toStableImageUrl(url);

        await toStableImageUrl(urls[0]); // 重新转存：新的 blob URL，并把 urls[1] 挤出缓存
        expect(fetchMock).toHaveBeenCalledTimes(8);
        expect(createdObjectUrls.length).toBe(8);

        vi.advanceTimersByTime(60_000);
        // 回收的是两个被淘汰项（urls[0] 的旧 blob 与被挤出缓存的 urls[1]）；
        // urls[0] 的新 blob 仍在缓存中，不回收
        expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
        expect(URL.revokeObjectURL).toHaveBeenCalledWith(createdObjectUrls[0]);
        expect(URL.revokeObjectURL).toHaveBeenCalledWith(createdObjectUrls[1]);
    });
});
