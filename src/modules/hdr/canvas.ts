/**
 * canvas HDR 支持（实验性）
 *
 * DOM 文字 HDR 靠「元素所在层里存在 Rec2020 ICC 图」；canvas 是独立的绘制层，
 * CSS 那套无效，只能走上下文自身的色彩空间。实测（hdr-test/canvas-hdr.html，
 * Chrome 146 / Edge，2026-09）：
 *
 * - Canvas2D `colorSpace: 'display-p3'`：可用，但只扩色域（更饱和），无亮度增益；
 * - WebGL `drawingBufferColorSpace: 'rec2100-hlg'`：**死路**——稳定版
 *   PredefinedColorSpace 枚举只有 srgb/display-p3，创建参数被忽略、属性赋值
 *   直接抛 TypeError（教程「Chrome 121+」的说法不成立）；
 * - WebGPU `rgba16float` 画布 + `colorSpace: 'display-p3'` +
 *   `toneMapping: { mode: 'extended' }`：**可用**，线性值 >1 直出 HDR 亮度，
 *   Chrome/Edge 113+（WebGPU）起步、无需 flag。用户 HDR 屏目视确认。
 *
 * 结论：canvas 真 HDR 只走 WebGPU。WE 的 CEF 版本不可控（WebGPU 大概率未开），
 * 一切接入必须运行时探测 + 原渲染路径回退；探测结果展示在 HDR 调试器。
 */

export interface HDRCanvasSupport {
    /** 2D 上下文能以 display-p3 创建（只扩色域，无亮度增益） */
    canvas2dP3: boolean;
    /** WebGPU 入口存在（同步粗探测；rgba16float+extended 能力用 detectWebGPUHDRSupport） */
    webgpu: boolean;
    /** UA 里的 Chrome 主版本号（解析失败为 null） */
    chromeVersion: number | null;
}

let cached: HDRCanvasSupport | null = null;

/** 从 UA 提取 Chrome 主版本号 */
function chromeVersionFromUA(): number | null {
    try {
        const m = /Chrome\/(\d+)/.exec(navigator.userAgent ?? '');
        return m ? Number(m[1]) : null;
    } catch {
        return null;
    }
}

/** 2D 上下文能否以 display-p3 创建 */
function detect2DP3(): boolean {
    try {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { colorSpace: 'display-p3' }) as
            | (CanvasRenderingContext2D & {
                  getContextAttributes?: () => { colorSpace?: string };
              })
            | null;
        if (!ctx) return false;
        // 无 getContextAttributes 的实现退回创建参数本身（不受支持时会被忽略，
        // 此时按不支持处理，避免误报）
        const attrs = ctx.getContextAttributes?.();
        return attrs ? attrs.colorSpace === 'display-p3' : false;
    } catch {
        return false;
    }
}

/** 同步能力快照（进程内缓存；调试器展示用） */
export function getHDRCanvasSupport(): HDRCanvasSupport {
    if (!cached) {
        const gpuExists =
            typeof navigator !== 'undefined' &&
            'gpu' in navigator &&
            (navigator as unknown as { gpu?: unknown }).gpu != null;
        cached = {
            canvas2dP3: detect2DP3(),
            webgpu: gpuExists,
            chromeVersion: chromeVersionFromUA(),
        };
    }
    return cached;
}

/* ── WebGPU HDR 异步探测 ──
 * WebGPU 全程异步且类型不在 lib.dom（避免引入 @webgpu/types，这里用最小
 * 结构类型 + Record 传参）。探测一次缓存 Promise：真请求 adapter/device，
 * 在离屏画布上 configure rgba16float + display-p3 + extended，成功即可用。 */

export interface GPUAdapterLike {
    requestDevice(): Promise<Record<string, unknown>>;
}
export interface GPUPipelineLike {
    getBindGroupLayout(index: number): unknown;
}
export interface GPUBufferLike {
    destroy(): void;
}
export interface GPUTextureLike {
    createView(): unknown;
    destroy(): void;
}
export interface GPUQueueLike {
    submit(command: unknown): void;
    writeBuffer(buffer: GPUBufferLike, offset: number, data: Float32Array): void;
    copyExternalImageToTexture(source: unknown, destination: unknown, size: [number, number]): void;
}
export interface GPUDeviceLike {
    createShaderModule(options: { code: string }): unknown;
    createRenderPipeline(options: Record<string, unknown>): GPUPipelineLike;
    createBindGroup(options: Record<string, unknown>): unknown;
    createSampler(options?: Record<string, unknown>): unknown;
    createBuffer(options: Record<string, unknown>): GPUBufferLike;
    createTexture(options: Record<string, unknown>): GPUTextureLike;
    createCommandEncoder(): {
        beginRenderPass(options: Record<string, unknown>): {
            setPipeline(pipeline: unknown): void;
            setBindGroup(index: number, group: unknown): void;
            draw(count: number): void;
            end(): void;
        };
        finish(): unknown;
    };
    queue: GPUQueueLike;
    pushErrorScope(scope: string): void;
    popErrorScope(): Promise<{ message: string } | null>;
    destroy(): void;
}
interface GPUContextLike {
    configure(options: Record<string, unknown>): void;
    getCurrentTexture(): { createView(): unknown };
}
interface GPULike {
    requestAdapter(options?: Record<string, unknown>): Promise<GPUAdapterLike | null>;
}

function gpu(): GPULike | null {
    return (navigator as unknown as { gpu?: GPULike }).gpu ?? null;
}

/** 负结果缓存时长（ms）：首次探测可能早于 GPU/合成器就绪，永久缓存负结果会让
 * HDR 显示层永远停在 pending——即「HDR 无法初始化」。正结果永久有效。 */
const PROBE_NEGATIVE_TTL = 5000;
let probe: Promise<boolean> | null = null;
let probeResult = false;
let probeAt = 0;

/** WebGPU rgba16float + extended toneMapping 探测（正结果永久缓存；负结果带 TTL） */
export function detectWebGPUHDRSupport(): Promise<boolean> {
    if (probe && (probeResult || performance.now() - probeAt < PROBE_NEGATIVE_TTL)) {
        return probe;
    }
    const next = probeWebGPUHDR()
        .catch(() => false)
        .then((ok: boolean) => {
            probeResult = ok;
            probeAt = performance.now();
            return ok;
        });
    probe = next;
    return next;
}

/** 清掉负结果缓存（HDR 开关切换 / 页面重新可见时调用），下次调用重新探测。
 * 正结果不受影响——探测通过就是通过。 */
export function resetWebGPUHDRProbe(): void {
    if (probeResult) return;
    probe = null;
    probeAt = 0;
}

async function probeWebGPUHDR(): Promise<boolean> {
    const nav = gpu();
    if (!nav) return false;
    const adapter = await nav.requestAdapter();
    if (!adapter) return false;
    const device = (await adapter.requestDevice()) as unknown as GPUDeviceLike;
    try {
        const canvas = document.createElement('canvas');
        canvas.width = 4;
        canvas.height = 4;
        const ctx = canvas.getContext('webgpu') as GPUContextLike | null;
        if (!ctx) return false;
        ctx.configure({
            device,
            format: 'rgba16float',
            colorSpace: 'display-p3',
            toneMapping: { mode: 'extended' },
            alphaMode: 'premultiplied',
        });
        return true;
    } catch {
        return false;
    } finally {
        device.destroy();
    }
}

/** 供接入方请求 WebGPU 设备（探测通过后调用；与探测共用同一 adapter 路径） */
export async function requestWebGPUDevice(): Promise<GPUDeviceLike | null> {
    const nav = gpu();
    if (!nav) return null;
    try {
        const adapter = await nav.requestAdapter();
        if (!adapter) return null;
        return (await adapter.requestDevice()) as unknown as GPUDeviceLike;
    } catch {
        return null;
    }
}

/* ── 2D 上下文助手（扩色域；无亮度增益） ── */

/**
 * 以 display-p3 创建 2D 上下文（不支持时静默回退 sRGB）。
 * 注意：colorSpace 必须在**首次**取上下文时传入——已创建过的 2D 上下文
 * 无法事后切换色彩空间，所以接入方要在第一次 getContext 前调用本函数。
 */
export function get2DContextP3(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
    if (getHDRCanvasSupport().canvas2dP3) {
        const ctx = canvas.getContext('2d', { colorSpace: 'display-p3' });
        if (ctx) return ctx;
    }
    return canvas.getContext('2d');
}
