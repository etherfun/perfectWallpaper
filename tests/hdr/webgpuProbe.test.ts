// @vitest-environment jsdom
/**
 * Tests for src/modules/hdr/canvas.ts — WebGPU HDR 探测的缓存策略。
 *
 * 回归点：负结果曾永久缓存（`probe = probeWebGPUHDR().catch(() => false)` 只探一次），
 * 首次探测早于 GPU/合成器就绪时，HDR 显示层就永远停在 pending——即「HDR 无法初始化」。
 * 现在负结果带 TTL 可重探，正结果永久缓存（探测通过就是通过）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeAdapter {
    requestDevice: ReturnType<typeof vi.fn>;
}

let adapterCalls = 0;
let adapterReady = false;
let fakeNow = 0;

function installGpu(): void {
    adapterCalls = 0;
    adapterReady = false;
    Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        value: {
            requestAdapter: vi.fn(async () => {
                adapterCalls++;
                if (!adapterReady) return null;
                return { requestDevice: vi.fn(async () => ({ destroy: vi.fn() })) } as FakeAdapter;
            }),
        },
    });
}

beforeEach(() => {
    fakeNow = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    installGpu();
    // 探测在离屏画布上 configure rgba16float + extended：jsdom 无 webgpu 上下文
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
        configure: vi.fn(),
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    delete (navigator as unknown as { gpu?: unknown }).gpu;
});

describe('detectWebGPUHDRSupport 缓存策略', () => {
    it('负结果在 TTL 内命中缓存，不重复请求 adapter', async () => {
        const { detectWebGPUHDRSupport } = await import('@/modules/hdr/canvas');

        expect(await detectWebGPUHDRSupport()).toBe(false);
        expect(adapterCalls).toBe(1);
        fakeNow = 1000; // 仍在 TTL（5s）内
        expect(await detectWebGPUHDRSupport()).toBe(false);
        expect(adapterCalls).toBe(1);
    });

    it('TTL 到期后重探：GPU 就绪即自行恢复为可用', async () => {
        const { detectWebGPUHDRSupport } = await import('@/modules/hdr/canvas');

        expect(await detectWebGPUHDRSupport()).toBe(false);
        expect(adapterCalls).toBe(1);

        adapterReady = true;
        fakeNow = 5001; // 越过负结果 TTL
        expect(await detectWebGPUHDRSupport()).toBe(true);
        expect(adapterCalls).toBe(2);
    });

    it('resetWebGPUHDRProbe 立即作废负结果（HDR 开关切换 / 页面重新可见）', async () => {
        const { detectWebGPUHDRSupport, resetWebGPUHDRProbe } =
            await import('@/modules/hdr/canvas');

        expect(await detectWebGPUHDRSupport()).toBe(false);
        adapterReady = true;
        resetWebGPUHDRProbe();
        expect(await detectWebGPUHDRSupport()).toBe(true);
        expect(adapterCalls).toBe(2);
        expect(await detectWebGPUHDRSupport()).toBe(true);
        expect(adapterCalls).toBe(2);
    });

    it('正结果永久缓存：TTL 与 reset 都不触发重探', async () => {
        const { detectWebGPUHDRSupport, resetWebGPUHDRProbe } =
            await import('@/modules/hdr/canvas');

        adapterReady = true;
        expect(await detectWebGPUHDRSupport()).toBe(true);
        fakeNow = 10 * 60 * 1000;
        resetWebGPUHDRProbe();
        expect(await detectWebGPUHDRSupport()).toBe(true);
        expect(adapterCalls).toBe(1);
    });
});
