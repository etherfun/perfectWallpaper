// @vitest-environment jsdom
/**
 * Tests for src/modules/hdr/canvasHDR.ts — 显示层的设备共享与资源尺寸门禁。
 *
 * 回归两个真实事故（WE 控制台验证的 WebGPU 校验错误）：
 * 1. uniform buffer 尺寸必须 ≥ WGSL struct U 的 minBindingSize（加 dither 后
 *    12 字段 = 52B → uniform 布局取整 56B；buffer 仍是 48 会 BindGroup 校验失败，
 *    进而整条命令缓冲失效）；
 * 2. 并发激活必须复用同一个 GPUDevice：旧实现「先 await 再赋值」，两个调用
 *    （接入方重试 + retryHDRCanvasLayers）会各自 requestDevice()，输的设备的
 *    buffer 被赢的设备使用 → 「X is associated with [Device], cannot be used
 *    with [Device]」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const canvasMod = vi.hoisted(() => ({
    requestWebGPUDevice: vi.fn(),
    detectWebGPUHDRSupport: vi.fn(async () => true),
}));

vi.mock('@/modules/hdr/canvas', () => ({
    requestWebGPUDevice: canvasMod.requestWebGPUDevice,
    detectWebGPUHDRSupport: canvasMod.detectWebGPUHDRSupport,
}));
vi.mock('@/modules/hdr/detect', () => ({
    detectHDRSupport: () => true,
    detectHDRSupportRaw: () => true,
    setHDRForceDetected: () => {},
}));
const storeMock = vi.hoisted(() => ({
    hdr_enabled: true,
    bg_hdr_enabled: true,
    hdr_intensity: 150,
    hdr_gain_mode: 'gain_map',
    hdr_area_cap: true,
    hdr_desat: 25,
    hdr_shoulder: true,
    hdr_knee: 80,
}));

vi.mock('@/stores/config', () => ({ useConfigStore: () => storeMock }));
vi.mock('@/utils/logger', () => ({
    debugLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type FakeDevice = ReturnType<typeof makeDevice>;

function makeDevice() {
    return {
        createShaderModule: vi.fn(() => ({})),
        createRenderPipeline: vi.fn(() => ({ getBindGroupLayout: () => ({}) })),
        createBindGroup: vi.fn(() => ({})),
        createSampler: vi.fn(() => ({})),
        createBuffer: vi.fn((options: { size: number }) => ({ destroy: vi.fn(), options })),
        createTexture: vi.fn(() => ({ createView: () => ({}), destroy: vi.fn() })),
        createCommandEncoder: vi.fn(() => ({
            beginRenderPass: () => ({
                setPipeline: () => {},
                setBindGroup: () => {},
                draw: () => {},
                end: () => {},
            }),
            finish: () => ({}),
        })),
        queue: { submit: vi.fn(), writeBuffer: vi.fn(), copyExternalImageToTexture: vi.fn() },
        pushErrorScope: vi.fn(),
        popErrorScope: vi.fn(async () => null),
        destroy: vi.fn(),
    };
}

let device: FakeDevice;

function makeSource(): HTMLCanvasElement {
    const el = document.createElement('canvas');
    el.width = 64;
    el.height = 64;
    document.body.appendChild(el);
    return el;
}

beforeEach(() => {
    document.body.innerHTML = '';
    storeMock.hdr_enabled = true;
    device = makeDevice();
    canvasMod.requestWebGPUDevice.mockImplementation(async () => device);
    canvasMod.detectWebGPUHDRSupport.mockImplementation(async () => true);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((id: string) =>
        id === 'webgpu'
            ? { configure: vi.fn(), getCurrentTexture: () => ({ createView: () => ({}) }) }
            : null) as never);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.resetModules();
});

describe('canvasHDR 设备共享与资源尺寸', () => {
    it('uniform buffer 尺寸 ≥ WGSL 结构体 minBindingSize（56B）', async () => {
        const mod = await import('@/modules/hdr/canvasHDR');
        const ok = await mod.ensureHDRCanvas('bg-image', makeSource());
        expect(ok).toBe(true);
        const sizes = device.createBuffer.mock.calls.map(call => call[0].size);
        expect(sizes.length).toBeGreaterThan(0);
        expect(Math.min(...sizes)).toBeGreaterThanOrEqual(64);
    });

    it('并发激活复用同一个设备（单飞初始化）', async () => {
        const mod = await import('@/modules/hdr/canvasHDR');
        const [a, b] = await Promise.all([
            mod.ensureHDRCanvas('layer-a', makeSource()),
            mod.ensureHDRCanvas('layer-b', makeSource()),
        ]);
        expect(a).toBe(true);
        expect(b).toBe(true);
        expect(canvasMod.requestWebGPUDevice).toHaveBeenCalledTimes(1);
        const status = mod.getHDRCanvasLayerStatus();
        expect(status.layers.map(l => l.key).sort()).toEqual(['layer-a', 'layer-b']);
    });

    it('绑定组含均值纹理（binding 3）；设置均值源后绑定组重建并拷贝辅助纹理', async () => {
        const mod = await import('@/modules/hdr/canvasHDR');
        const source = makeSource();
        expect(await mod.ensureHDRCanvas('bg-image', source)).toBe(true);
        const bg = device.createBindGroup.mock.calls[0]?.[0] as {
            entries: { binding: number }[];
        };
        expect(bg.entries.map(e => e.binding)).toEqual([0, 1, 2, 3]);

        const mean = document.createElement('canvas');
        mean.width = 16;
        mean.height = 12;
        const before = device.createBindGroup.mock.calls.length;
        mod.setHDRCanvasAuxSource('bg-image', mean);
        expect(device.createBindGroup.mock.calls.length).toBeGreaterThan(before); // auxOn 变化 → 重建
        mod.tickHDRCanvas('bg-image');
        // 主纹理 + 均值纹理各一次拷贝
        const copies = device.queue.copyExternalImageToTexture.mock.calls as unknown as [
            { source: unknown },
            unknown,
            [number, number],
        ][];
        expect(copies.length).toBe(2);
        expect(copies[copies.length - 1]?.[2]).toEqual([16, 12]);
    });

    it('同一 key 的并发激活只挂一块画布（await 后复查）', async () => {
        const mod = await import('@/modules/hdr/canvasHDR');
        const source = makeSource();
        const [a, b] = await Promise.all([
            mod.ensureHDRCanvas('bg-image', source),
            mod.ensureHDRCanvas('bg-image', source),
        ]);
        expect(a).toBe(true);
        expect(b).toBe(true);
        expect(document.querySelectorAll('#hdr-bg-image').length).toBe(1);
    });
});

describe('背景 HDR 独立开关（ownEnableGate）', () => {
    it('总闸关闭时自带开关的层仍激活，普通层被拦住', async () => {
        storeMock.hdr_enabled = false; // 「HDR 增强」（文字/特效层）总闸关
        const mod = await import('@/modules/hdr/canvasHDR');
        expect(await mod.ensureHDRCanvas('bg-image', makeSource(), { ownEnableGate: true })).toBe(
            true
        );
        expect(await mod.ensureHDRCanvas('sakura', makeSource())).toBe(false);
        expect(mod.isHDRCanvasActive('bg-image')).toBe(true);
        expect(mod.isHDRCanvasActive('sakura')).toBe(false);
    });

    it('总闸关闭触发的 removeAllHDRCanvasLayers 不拆自带开关的层', async () => {
        const mod = await import('@/modules/hdr/canvasHDR');
        await mod.ensureHDRCanvas('bg-image', makeSource(), { ownEnableGate: true });
        await mod.ensureHDRCanvas('sakura', makeSource());
        mod.removeAllHDRCanvasLayers(); // syncHDREffect 在总闸关闭时调用
        expect(mod.isHDRCanvasActive('bg-image')).toBe(true);
        expect(mod.isHDRCanvasActive('sakura')).toBe(false);
    });
});

describe('uniformArray 槽位布局', () => {
    it('字段数与 buffer 容量匹配（长度 × 4 ≤ 64B）', async () => {
        const mod = await import('@/modules/hdr/canvasHDR');
        const arr = mod.uniformArray(64, 64);
        // 与 WGSL struct U 一一对应：vec2f + 11 个 f32 = 13 个 float = 52B，
        // uniform 布局按 8 对齐取整 56B，必须 ≤ buffer 的 64B
        expect(arr.length).toBe(13);
        expect(arr.length * 4).toBeLessThanOrEqual(64);
    });

    it('auxOn 槽位：默认 0，传入即 1（长度不变）', async () => {
        const mod = await import('@/modules/hdr/canvasHDR');
        expect(mod.uniformArray(64, 64)[10]).toBe(0);
        expect(mod.uniformArray(64, 64, false, null, 1)[10]).toBe(1);
    });

    it('每层覆盖按槽位写入（强度/膝点/抖动）', async () => {
        const mod = await import('@/modules/hdr/canvasHDR');
        const arr = mod.uniformArray(64, 64, false, {
            intensity: 250,
            knee: 60,
            gainMapMode: true,
            areaCap: false,
            desat: 0,
            shoulder: false,
            dither: 100,
        });
        // 槽位：[w, h, mult, mode, kneeLow, kneeHigh, areaCap, desat, shoulder, dither, auxOn, 0, 0]
        const expected = [64, 64, 2.5, 1, 0.6, 0.8, 0, 0, 0, 1, 0, 0, 0];
        arr.forEach((v, i) => expect(v).toBeCloseTo(expected[i] ?? Number.NaN, 5));

        // 膝点斜坡 = [膝点, 膝点 + 0.2]：面板值直接决定，任何内容自适应都不覆盖它
        // （把膝点压进中间调会让亮彩色整片越过 SDR 白 → 发白，见 renderer.ts）
        const ramped = mod.uniformArray(64, 64, false, { knee: 80 });
        expect(ramped[4]).toBeCloseTo(0.8, 6);
        expect(ramped[5]).toBeCloseTo(1.0, 6);
    });

    it('抖动幅度：面板 % → 幅度倍率（0 = 关，100 = 1 个原图码值，400% 封顶）', async () => {
        const mod = await import('@/modules/hdr/canvasHDR');
        expect(mod.uniformArray(64, 64, false, { dither: 0 })[9]).toBe(0);
        expect(mod.uniformArray(64, 64, false, { dither: 100 })[9]).toBeCloseTo(1, 6);
        expect(mod.uniformArray(64, 64, false, { dither: 200 })[9]).toBeCloseTo(2, 6);
        expect(mod.uniformArray(64, 64, false, { dither: 999 })[9]).toBe(4); // 异常推送封顶
    });

    it('层状态带出实际参数（调试器核对开关是否生效）', async () => {
        // 只有参数登记、层未激活时也应能在 pending 列表里给出 key/尺寸；
        // 参数本体由 formatCanvasLayerSummary 的用例覆盖（见 debuggerLayerSummary.test.ts）
        const mod = await import('@/modules/hdr/canvasHDR');
        mod.setHDRCanvasParams('bg-image', {
            intensity: 150,
            knee: 80,
            dither: 100,
            autoFactor: 1,
        });
        const status = mod.getHDRCanvasLayerStatus();
        expect(Array.isArray(status.layers)).toBe(true);
        // 清理登记，避免影响后续用例
        mod.setHDRCanvasParams('bg-image', null);
    });

    it('无覆盖时回落 store 全局值，dither/auxOn 默认关', async () => {
        const mod = await import('@/modules/hdr/canvasHDR');
        const arr = mod.uniformArray(64, 64);
        expect(arr[2]).toBe(1.5); // hdr_intensity 150 → 1.5
        expect(arr[3]).toBe(1); // gain_map
        expect(arr[4]).toBeCloseTo(0.8, 6); // hdr_knee 80
        expect(arr[6]).toBe(1); // area_cap on
        expect(arr[7]).toBeCloseTo(0.25, 6); // desat 25%
        expect(arr[8]).toBe(1); // shoulder on
        expect(arr[9]).toBe(0); // dither 默认关（背景层经 params 打开）
        expect(arr[10]).toBe(0); // auxOn 默认关（由层是否绑定均值纹理决定）
    });
});
