// @vitest-environment jsdom
/**
 * Tests for src/modules/slide/renderer.ts — 原生 canvas 背景渲染器。
 *
 * 覆盖：
 * 1. immediate 首图 / 交叉淡化生命周期（挂起解码 → 起过渡 → 推进 → 终态写 stable URL）；
 * 2. 同图去重、过渡中换图（旧过渡瞬间推到终态）；
 * 3. HDR 层维持：hdr 开 + 内容可读 → ensure/tick；关 → remove；跨域污染只停 HDR、
 *    SDR 照常绘制；
 * 4. tile 原生平铺。
 *
 * canvasHDR / store / logger 全部打桩；时钟用可控 performance 桩，rAF 手动泵帧。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hdrCanvas = vi.hoisted(() => ({
    ensureHDRCanvas: vi.fn(async () => true),
    isHDRCanvasActive: vi.fn(() => false),
    removeHDRCanvas: vi.fn(),
    tickHDRCanvas: vi.fn(),
    setHDRCanvasParams: vi.fn(),
    setHDRCanvasAuxSource: vi.fn(),
}));

const logger = vi.hoisted(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
}));

const storeState = vi.hoisted(() => ({
    wallpaper_mode: 1,
    bg_hdr_enabled: true,
    hdr_intensity: 150,
    hdr_gain_mode: 'gain_map',
    hdr_area_cap: true,
    hdr_desat: 25,
    hdr_shoulder: true,
    hdr_knee: 80,
    bg_hdr_intensity: 150,
    bg_hdr_gain_mode: 'gain_map',
    bg_hdr_knee: 80,
    bg_hdr_area_cap: true,
    bg_hdr_desat: 25,
    bg_hdr_shoulder: true,
    bg_hdr_auto_strength: true,
    bg_hdr_dither: 100,
}));

vi.mock('@/modules/hdr/canvasHDR', () => hdrCanvas);
vi.mock('@/stores/config', () => ({ useConfigStore: () => storeState }));
vi.mock('@/utils/logger', () => ({ debugLogger: logger }));

let rafQueue: FrameRequestCallback[] = [];
let ctxStub: Record<string, unknown>;
let fakeImages: FakeImage[] = [];
const clock = { now: 10_000 };
const bitmapStub = { width: 1920, height: 1080, close: vi.fn() };

/** 只记录 src 赋值的 Image 替身：jsdom 不加载图片，onload/onerror 由测试触发 */
class FakeImage {
    private currentSrc = '';
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    crossOrigin: string | null = null;
    naturalWidth = 3840;
    naturalHeight = 2160;
    complete = true;
    decode = vi.fn(async () => undefined);

    constructor() {
        fakeImages.push(this);
    }

    get src(): string {
        return this.currentSrc;
    }

    set src(value: string) {
        this.currentSrc = value;
    }
}

function drainFrames(): number {
    const queue = rafQueue;
    rafQueue = [];
    for (const cb of queue) cb(clock.now);
    return queue.length;
}

/** 泵 n 帧（每帧推进 16ms 模拟 60fps） */
function pump(n: number, stepMs = 16): void {
    for (let i = 0; i < n; i++) {
        clock.now += stepMs;
        drainFrames();
    }
}

/** 触发最近一张 FakeImage 的加载完成并泵帧到稳定 */
async function loadLastImage(): Promise<void> {
    const img = fakeImages[fakeImages.length - 1];
    img?.onload?.();
    for (let i = 0; i < 6; i++) await Promise.resolve(); // createImageBitmap 微任务链
    pump(3);
}

type RendererModule = typeof import('@/modules/slide/renderer');
let mod: RendererModule | null = null;

/** stable URL 与 renderer 同属一次 resetModules 内的实例，须动态取 */
async function stableUrl(): Promise<string | null> {
    const api = await import('@/modules/slide/imageApi');
    return api.getStableUrl();
}

beforeEach(async () => {
    storeState.bg_hdr_enabled = false;
    storeState.bg_hdr_intensity = 150;
    storeState.bg_hdr_gain_mode = 'gain_map';
    storeState.bg_hdr_knee = 80;
    storeState.bg_hdr_area_cap = true;
    storeState.bg_hdr_desat = 25;
    storeState.bg_hdr_shoulder = true;
    storeState.bg_hdr_auto_strength = true;
    storeState.bg_hdr_dither = 100;
    hdrCanvas.ensureHDRCanvas.mockImplementation(async () => true);
    hdrCanvas.isHDRCanvasActive.mockReturnValue(false);
    rafQueue = [];
    fakeImages = [];
    clock.now = 10_000;
    vi.stubGlobal('performance', { now: () => clock.now } as unknown as typeof performance);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback): number => {
        rafQueue.push(cb);
        return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.stubGlobal(
        'createImageBitmap',
        vi.fn(async () => bitmapStub) as unknown as typeof createImageBitmap
    );
    vi.stubGlobal('Image', FakeImage as unknown as typeof Image);
    ctxStub = {
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([120, 120, 120, 255]) })),
        globalAlpha: 1,
        fillStyle: '',
        filter: 'none',
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((id: string) =>
        id === '2d' ? (ctxStub as unknown as CanvasRenderingContext2D) : null) as never);
    document.body.innerHTML = '<div id="background-container"></div>';
    mod = await import('@/modules/slide/renderer');
});

afterEach(async () => {
    mod?.stopBackgroundRenderer();
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
    mod = null;
});

function drawCalls(): number {
    return (ctxStub.drawImage as ReturnType<typeof vi.fn>).mock.calls.length;
}

describe('renderer 首图与过渡生命周期', () => {
    it('immediate 首图：建 canvas、解码后直接就位、写 stable URL', async () => {
        mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        expect(document.querySelector('#background-canvas')).not.toBeNull();
        expect(drawCalls()).toBeGreaterThan(0);
        expect(mod!.isTransitioning()).toBe(false);
        expect(mod!.getBackgroundImageUrl()).toBe('file:///a.jpg');
        expect(await stableUrl()).toBe('file:///a.jpg');
    });

    it('交叉淡化：解码完才起过渡，逐帧推进，结束写 stable URL 并通知监听器', async () => {
        await mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        const seen: string[] = [];
        mod!.onBackgroundImageChange(url => seen.push(url));

        mod!.setBackgroundUrl('file:///b.jpg');
        // 未解码：过渡还没开始
        pump(3);
        expect(mod!.isTransitioning()).toBe(false);
        await loadLastImage(); // b.jpg 解码完成 → 自动起过渡

        expect(mod!.isTransitioning()).toBe(true);
        expect(seen).toContain('file:///b.jpg');
        const midAlphaCalls = drawCalls();
        pump(30); // ~480ms
        expect(drawCalls()).toBeGreaterThan(midAlphaCalls);
        expect(mod!.isTransitioning()).toBe(true);
        pump(40); // 越过 1s 过渡
        expect(mod!.isTransitioning()).toBe(false);
        expect(await stableUrl()).toBe('file:///b.jpg');
        expect(mod!.getBackgroundImageUrl()).toBe('file:///b.jpg');
    });

    it('同图重复请求 no-op', async () => {
        await mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        const before = fakeImages.length;
        mod!.setBackgroundUrl('file:///a.jpg');
        pump(3);
        expect(fakeImages.length).toBe(before);
        expect(mod!.isTransitioning()).toBe(false);
    });

    it('过渡中换图：旧过渡瞬间推到终态，新图照常淡入', async () => {
        await mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        mod!.setBackgroundUrl('file:///b.jpg');
        await loadLastImage(); // A→B 过渡进行中
        expect(mod!.isTransitioning()).toBe(true);

        mod!.setBackgroundUrl('file:///c.jpg');
        await loadLastImage();
        expect(mod!.isTransitioning()).toBe(true); // B→C 新过渡
        pump(80);
        expect(mod!.isTransitioning()).toBe(false);
        expect(await stableUrl()).toBe('file:///c.jpg');
    });
});

describe('renderer HDR 层维持', () => {
    it('hdr 开 + 内容可读 → ensure + tick', async () => {
        storeState.bg_hdr_enabled = true;
        let active = false;
        hdrCanvas.ensureHDRCanvas.mockImplementation(async () => {
            active = true;
            return true;
        });
        hdrCanvas.isHDRCanvasActive.mockImplementation(() => active);
        mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        await Promise.resolve(); // ensure 成功回调（hdrNeedsTick = true）落地
        pump(3); // 激活后的强制首帧上传
        // ownEnableGate：背景层由 bg_hdr_enabled 自己门控（独立开关），
        // 不受 HDR 总闸 / removeAllHDRCanvasLayers 影响
        expect(hdrCanvas.ensureHDRCanvas).toHaveBeenCalledWith(
            'bg-image',
            expect.any(HTMLCanvasElement),
            { ownEnableGate: true }
        );
        expect(hdrCanvas.tickHDRCanvas).toHaveBeenCalledWith('bg-image', true); // 激活后强制首帧上传（dirty=true）
    });

    it('hdr 关 → removeHDRCanvas', async () => {
        storeState.bg_hdr_enabled = false;
        hdrCanvas.isHDRCanvasActive.mockReturnValue(true);
        await mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        pump(3);
        expect(hdrCanvas.removeHDRCanvas).toHaveBeenCalledWith('bg-image');
        expect(hdrCanvas.ensureHDRCanvas).not.toHaveBeenCalled();
    });

    it('跨域污染：只停 HDR，SDR 照常绘制', async () => {
        storeState.bg_hdr_enabled = true;
        (ctxStub.getImageData as ReturnType<typeof vi.fn>).mockImplementation(() => {
            throw new DOMException('SecurityError', 'SecurityError');
        });
        await mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        pump(3);
        expect(drawCalls()).toBeGreaterThan(0); // SDR 显示不受影响
        expect(hdrCanvas.ensureHDRCanvas).not.toHaveBeenCalled();
        expect(hdrCanvas.tickHDRCanvas).not.toHaveBeenCalled();
    });

    it('背景独立参数（bg_hdr_* 七项）同步进 HDR 层，不受全局 hdr_* 影响', async () => {
        storeState.bg_hdr_enabled = true;
        // 全局值只作用于文字/樱花/音频条等特效层
        storeState.hdr_intensity = 300;
        storeState.hdr_gain_mode = 'uniform';
        storeState.hdr_area_cap = false;
        storeState.hdr_desat = 0;
        storeState.hdr_shoulder = false;
        storeState.bg_hdr_intensity = 250;
        storeState.bg_hdr_knee = 60;
        storeState.bg_hdr_area_cap = true;
        storeState.bg_hdr_desat = 40;
        storeState.bg_hdr_shoulder = true;
        storeState.bg_hdr_dither = 0;
        mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        expect(hdrCanvas.setHDRCanvasParams).toHaveBeenCalledWith('bg-image', {
            intensity: 250,
            knee: 60,
            gainMapMode: true,
            areaCap: true,
            desat: 40,
            shoulder: true,
            dither: 0,
            autoFactor: 1,
        });
        // 参数变化（静止背景）：属性推送 → store → 下一轮帧循环带上新值
        storeState.bg_hdr_dither = 100;
        mod!.setFitFromConfig(1, undefined, undefined, undefined); // 触发一次唤醒
        pump(3);
        const calls = hdrCanvas.setHDRCanvasParams.mock.calls;
        expect(calls[calls.length - 1]?.[1]).toEqual({
            intensity: 250,
            knee: 60,
            gainMapMode: true,
            areaCap: true,
            desat: 40,
            shoulder: true,
            dither: 100,
            autoFactor: 1,
        });
    });

    it('静止背景下开启 HDR：没有新渲染也要激活（回归：hdrOps 曾只在渲染时跑）', async () => {
        vi.useFakeTimers();
        storeState.bg_hdr_enabled = false;
        mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        pump(3);
        expect(hdrCanvas.ensureHDRCanvas).not.toHaveBeenCalled();

        // 只让空闲轮询往前走，不触发任何 setBackgroundUrl/resize/参数变化
        storeState.bg_hdr_enabled = true;
        await vi.advanceTimersByTimeAsync(1500);
        // ownEnableGate：背景层由 bg_hdr_enabled 自己门控（独立开关），
        // 不受 HDR 总闸 / removeAllHDRCanvasLayers 影响
        expect(hdrCanvas.ensureHDRCanvas).toHaveBeenCalledWith(
            'bg-image',
            expect.any(HTMLCanvasElement),
            { ownEnableGate: true }
        );
    });

    it('静止背景下关闭 HDR：层被拆除（回归：否则旧显示画布残留、源画布保持隐藏）', async () => {
        vi.useFakeTimers();
        storeState.bg_hdr_enabled = true;
        let active = false;
        hdrCanvas.ensureHDRCanvas.mockImplementation(async () => {
            active = true;
            return true;
        });
        hdrCanvas.isHDRCanvasActive.mockImplementation(() => active);
        mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        await Promise.resolve();
        pump(3);
        expect(hdrCanvas.ensureHDRCanvas).toHaveBeenCalled();

        storeState.bg_hdr_enabled = false;
        await vi.advanceTimersByTimeAsync(1500);
        expect(hdrCanvas.removeHDRCanvas).toHaveBeenCalledWith('bg-image');
    });

    it('静止时 tick 传 dirty=false（静态源不重传纹理），有重绘时传 true', async () => {
        vi.useFakeTimers();
        storeState.bg_hdr_enabled = true;
        let active = false;
        hdrCanvas.ensureHDRCanvas.mockImplementation(async () => {
            active = true;
            return true;
        });
        hdrCanvas.isHDRCanvasActive.mockImplementation(() => active);
        mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        await Promise.resolve();
        pump(3);
        hdrCanvas.tickHDRCanvas.mockClear();

        // 静止若干轮：不应出现 dirty=true 的调用
        await vi.advanceTimersByTimeAsync(2500);
        const still = hdrCanvas.tickHDRCanvas.mock.calls;
        expect(still.length).toBeGreaterThan(0);
        expect(still.every(call => call[1] === false)).toBe(true);

        // 新图 → 渲染 → dirty=true
        hdrCanvas.tickHDRCanvas.mockClear();
        mod!.setBackgroundUrl('file:///b.jpg', { immediate: true });
        await loadLastImage();
        pump(3);
        expect(hdrCanvas.tickHDRCanvas.mock.calls.some(call => call[1] === true)).toBe(true);
    });

    it('静止背景下激活失败仍按退避重试（回归：hdrOps 必须每轮都跑）', async () => {
        vi.useFakeTimers();
        storeState.bg_hdr_enabled = true;
        hdrCanvas.ensureHDRCanvas.mockImplementation(async () => false); // 首次失败
        mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        await Promise.resolve();
        pump(3);
        const first = hdrCanvas.ensureHDRCanvas.mock.calls.length;
        expect(first).toBeGreaterThan(0);

        // 静止（无新渲染）：退避窗口过后必须再试一次
        // （performance.now 是本测试自己打桩的时钟，必须一并前进）
        clock.now += 2500;
        await vi.advanceTimersByTimeAsync(600);
        expect(hdrCanvas.ensureHDRCanvas.mock.calls.length).toBeGreaterThan(first);
    });

    it('hdr 开启时生成 1/16 局部均值画布并交给 HDR 层（低通驱动源）', async () => {
        storeState.bg_hdr_enabled = true;
        mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        expect(hdrCanvas.setHDRCanvasAuxSource).toHaveBeenCalledWith(
            'bg-image',
            expect.any(HTMLCanvasElement)
        );
        const aux = hdrCanvas.setHDRCanvasAuxSource.mock.calls[0]?.[1] as HTMLCanvasElement;
        // jsdom 视口 1024x768 → 1/16 = 64x48
        expect(aux.width).toBe(64);
        expect(aux.height).toBe(48);
    });

    it('画面几乎全亮（提亮权重 1.0）→ 自适应下调强度到下限 140%，膝点不受影响', async () => {
        storeState.bg_hdr_enabled = true;
        let active = false;
        hdrCanvas.ensureHDRCanvas.mockImplementation(async () => {
            active = true;
            return true;
        });
        hdrCanvas.isHDRCanvasActive.mockImplementation(() => active);
        // 全画布纯白：平均提亮权重 = 1 → 因子 0.7 → 150 × 0.7 = 105 < 下限 140
        (ctxStub.getImageData as ReturnType<typeof vi.fn>).mockImplementation(() => ({
            data: new Uint8ClampedArray([255, 255, 255, 255]),
        }));
        mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        await Promise.resolve();
        // 采样间隔 1s：每帧先唤醒（否则会落到 500ms 空闲定时器上）
        for (let i = 0; i < 70; i++) {
            mod!.setFitFromConfig(1, undefined, undefined, undefined);
            pump(1);
        }
        const calls = hdrCanvas.setHDRCanvasParams.mock.calls;
        const last = calls[calls.length - 1]?.[1] as { intensity: number; knee: number };
        expect(last.intensity).toBe(140); // 下调但守住肩部起点下限
        expect(last.knee).toBe(80); // 膝点固定由面板决定，内容不参与
    });

    it('关掉自适应强度 → 全亮画面也不降档（强度仍为面板值）', async () => {
        storeState.bg_hdr_enabled = true;
        storeState.bg_hdr_auto_strength = false;
        let active = false;
        hdrCanvas.ensureHDRCanvas.mockImplementation(async () => {
            active = true;
            return true;
        });
        hdrCanvas.isHDRCanvasActive.mockImplementation(() => active);
        (ctxStub.getImageData as ReturnType<typeof vi.fn>).mockImplementation(() => ({
            data: new Uint8ClampedArray([255, 255, 255, 255]),
        }));
        mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        await Promise.resolve();
        for (let i = 0; i < 70; i++) {
            mod!.setFitFromConfig(1, undefined, undefined, undefined);
            pump(1);
        }
        const calls = hdrCanvas.setHDRCanvasParams.mock.calls;
        const last = calls[calls.length - 1]?.[1] as { intensity: number };
        expect(last.intensity).toBe(150);
    });

    it('hdr 关闭时不生成均值画布（不做无谓降采样）', async () => {
        storeState.bg_hdr_enabled = false;
        mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        expect(hdrCanvas.setHDRCanvasAuxSource).not.toHaveBeenCalled();
    });
});

describe('renderer Fit 模式', () => {
    it('tile 原生平铺：多枚 drawImage', async () => {
        mod!.setFitFromConfig(4, undefined, undefined, undefined);
        await mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        // 1920x1080 位图铺 1024x768 视口 → 至少 2x2 枚
        expect(drawCalls()).toBeGreaterThanOrEqual(4);
    });

    it('cover 默认：单枚全幅绘制', async () => {
        await mod!.setBackgroundUrl('file:///a.jpg', { immediate: true });
        await loadLastImage();
        expect(drawCalls()).toBe(1);
        const call = (ctxStub.drawImage as ReturnType<typeof vi.fn>).mock.calls[0];
        expect(call[1]).toBeLessThanOrEqual(0); // cover 溢出裁切
        expect(Number(call[3])).toBeGreaterThanOrEqual(1024); // 宽铺满视口
    });
});
