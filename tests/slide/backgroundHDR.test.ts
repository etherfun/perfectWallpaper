// @vitest-environment jsdom
/**
 * Tests for src/modules/slide/backgroundHDR.ts — 背景图 HDR 的像素来源与激活门禁。
 *
 * 覆盖三条 P0 根因中的两条：
 * 1. 解码回退不能是死代码：createImageBitmap 被拒时必须退回 img 元素出图，
 *    否则 contentDrawn 恒为 false、HDR 层永不激活（06d7bbc 的「无法初始化」）；
 * 2. 跨域不可读（画布被污染）必须优雅跳过：拆层让 CSS 背景原样显示，不反复重试；
 * 3. 跨域 http 图片先带 CORS 试探、失败再去掉 crossOrigin 重试一次。
 *
 * canvasHDR / store / logger 全部打桩，循环用假时钟 + 手动 rAF 驱动。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hdrCanvas = vi.hoisted(() => ({
    ensureHDRCanvas: vi.fn(async () => true),
    isHDRCanvasActive: vi.fn(() => false),
    removeHDRCanvas: vi.fn(),
    tickHDRCanvas: vi.fn(),
    setHDRCanvasKneeOverride: vi.fn(),
}));

const logger = vi.hoisted(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
}));

const storeState = vi.hoisted(() => ({
    hdr_enabled: true,
    wallpaper_mode: 1,
    hdr_intensity: 150,
    hdr_gain_mode: 'gain_map',
    hdr_area_cap: true,
    hdr_desat: 25,
    hdr_shoulder: true,
}));

vi.mock('@/modules/hdr/canvasHDR', () => hdrCanvas);
vi.mock('@/stores/config', () => ({ useConfigStore: () => storeState }));
vi.mock('@/utils/logger', () => ({ debugLogger: logger }));

let rafQueue: FrameRequestCallback[] = [];
let ctxStub: Record<string, unknown>;
let fakeImages: FakeImage[] = [];
let bitmapStub: { width: number; height: number; close: ReturnType<typeof vi.fn> };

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
    /** 每次 src 赋值时的快照（用于断言 CORS 试探顺序） */
    assigns: { src: string; crossOrigin: string | null }[] = [];

    constructor() {
        fakeImages.push(this);
    }

    get src(): string {
        return this.currentSrc;
    }

    set src(value: string) {
        this.currentSrc = value;
        this.assigns.push({ src: value, crossOrigin: this.crossOrigin });
    }
}

function drainFrames(): number {
    const queue = rafQueue;
    rafQueue = [];
    for (const cb of queue) cb(0);
    return queue.length;
}

/** 推进假时钟并跑每帧回调（模拟 60fps 前台） */
function tickFrames(totalMs: number, stepMs = 16): void {
    for (let elapsed = 0; elapsed < totalMs; elapsed += stepMs) {
        vi.advanceTimersByTime(stepMs);
        drainFrames();
    }
}

async function flush(): Promise<void> {
    for (let i = 0; i < 8; i++) await Promise.resolve();
}

function setupDom(url: string, opacity1 = '1', opacity2 = '0'): void {
    document.body.innerHTML =
        '<div id="background-container">' +
        '<div id="background-blur-layer1"></div><div id="background-blur-layer2"></div>' +
        '<div id="background-layer1"></div><div id="background-layer2"></div></div>';
    const l1 = document.getElementById('background-layer1') as HTMLElement;
    l1.style.backgroundImage = `url('${url}')`;
    l1.style.opacity = opacity1;
    (document.getElementById('background-layer2') as HTMLElement).style.opacity = opacity2;
}

/** img 元素路径：模拟 createImageBitmap 拒绝（跨域不可读 / 环境不支持重载） */
function rejectBitmap(): void {
    vi.stubGlobal(
        'createImageBitmap',
        vi.fn(() => Promise.reject(new Error('SecurityError')))
    );
}

function resolveBitmap(): void {
    vi.stubGlobal(
        'createImageBitmap',
        vi.fn(async () => bitmapStub)
    );
}

let mod: typeof import('@/modules/slide/backgroundHDR') | null = null;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    rafQueue = [];
    fakeImages = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
    });
    vi.stubGlobal('Image', FakeImage as unknown as typeof Image);
    bitmapStub = { width: 3840, height: 2160, close: vi.fn() };
    ctxStub = {
        globalAlpha: 1,
        fillStyle: '',
        filter: '',
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(4) })),
    };
    HTMLCanvasElement.prototype.getContext = vi.fn(
        () => ctxStub
    ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

afterEach(() => {
    mod?.stopBackgroundHDR();
    mod = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    document.body.innerHTML = '';
});

async function boot(): Promise<void> {
    vi.resetModules();
    mod = await import('@/modules/slide/backgroundHDR');
}

describe('backgroundHDR 像素来源与激活', () => {
    it('createImageBitmap 被拒时退回 img 元素，仍能出图并激活 HDR 层', async () => {
        setupDom('a.jpg');
        rejectBitmap();
        await boot();

        tickFrames(200); // 首轮快照 + 首次合成（此时图片仍在加载）
        expect(fakeImages.length).toBe(1);

        fakeImages[0].onload?.(); // 加载完成 → 解码
        await flush();
        tickFrames(1600); // 覆盖 1s 的首次激活时机

        const drawImage = ctxStub.drawImage as ReturnType<typeof vi.fn>;
        expect(drawImage).toHaveBeenCalled();
        // 关键：画的是 img 元素本身（旧实现在这里留 bitmap=null → 永不绘制）
        expect(drawImage.mock.calls[0]?.[0]).toBe(fakeImages[0]);
        expect(hdrCanvas.ensureHDRCanvas).toHaveBeenCalled();
    });

    it('createImageBitmap 可用时用预缩放位图出图', async () => {
        setupDom('b.jpg');
        resolveBitmap();
        await boot();

        tickFrames(200);
        fakeImages[0].onload?.();
        await flush();
        tickFrames(1600);

        const drawImage = ctxStub.drawImage as ReturnType<typeof vi.fn>;
        expect(drawImage).toHaveBeenCalled();
        expect(drawImage.mock.calls[0]?.[0]).toBe(bitmapStub);
        expect(hdrCanvas.ensureHDRCanvas).toHaveBeenCalled();
    });

    it('图片不可读（画布被污染）时跳过并不再重试激活', async () => {
        setupDom('c.jpg');
        rejectBitmap();
        (ctxStub.getImageData as ReturnType<typeof vi.fn>).mockImplementation(() => {
            throw new DOMException('blocked', 'SecurityError');
        });
        await boot();

        tickFrames(200);
        fakeImages[0].onload?.();
        await flush();
        tickFrames(3000);

        // 无内容 → 不激活（避免不透明黑层盖住壁纸）
        expect(hdrCanvas.ensureHDRCanvas).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalled();
        const draws = (ctxStub.drawImage as ReturnType<typeof vi.fn>).mock.calls.length;

        tickFrames(1000);
        // 已知不可读：不再反复绘制（每次绘制都会污染新画布）
        expect((ctxStub.drawImage as ReturnType<typeof vi.fn>).mock.calls.length).toBe(draws);
        expect(hdrCanvas.ensureHDRCanvas).not.toHaveBeenCalled();
    });

    it('图片解码中时不激活（无内容不建层）', async () => {
        setupDom('d.jpg');
        resolveBitmap();
        await boot();

        tickFrames(3000); // 始终不触发 onload
        expect(hdrCanvas.ensureHDRCanvas).not.toHaveBeenCalled();
        expect((ctxStub.drawImage as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0);
    });

    it('跨域 http 图片先带 CORS 试探，失败后去掉 crossOrigin 重试一次', async () => {
        setupDom('https://example.com/e.jpg');
        await boot();

        tickFrames(200);
        const img = fakeImages[0];
        expect(img.assigns[0]).toEqual({
            src: 'https://example.com/e.jpg',
            crossOrigin: 'anonymous',
        });

        img.onerror?.();
        expect(img.assigns[1]).toEqual({
            src: 'https://example.com/e.jpg',
            crossOrigin: null,
        });

        img.onerror?.(); // 普通加载也失败 → 记录错误并排定重试
        expect(logger.warn).toHaveBeenCalled();
    });
});
