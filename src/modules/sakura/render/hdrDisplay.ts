/**
 * 樱花 HDR 显示层（WebGPU rgba16float + extended toneMapping）
 *
 * 背景（实测，hdr-test/canvas-hdr.html，Chrome 146 / Edge 2026-09）：
 * WebGL 上下文无 HDR 色彩空间可用（rec2100-hlg 不在稳定版枚举里，赋值抛错），
 * WebGPU 的 rgba16float 画布 + display-p3 + toneMapping extended 可以把
 * 线性值 >1 的部分直出 HDR 亮度（无需 flag）。
 *
 * 架构：现有 WebGL 渲染管线原样保留（输出 sRGB 的 #sakura 画布），本层在
 * 每帧渲染后把 #sakura 内容拷入 rgba16float 纹理（copyExternalImageToTexture
 * 自动做 sRGB→线性转换），对高亮区域（花瓣近白部分）做软膝增益后经
 * extended toneMapping 输出——亮处成为真 HDR 高亮，暗处保持原样。
 * 显示画布换成 #sakura-hdr（WebGPU），#sakura 隐藏但仍被 WebGL 正常渲染。
 *
 * 全程运行时探测（hdr/canvas.ts）：WebGPU 不可用 / configure 失败时保持
 * 未激活，#sakura 照常显示，行为与关闭 HDR 完全一致。
 */

import { useConfigStore } from '@/stores/config';
import { debugLogger } from '@/utils/logger';

import { detectHDRSupport } from '@/modules/hdr/detect';
import { detectWebGPUHDRSupport, requestWebGPUDevice } from '@/modules/hdr/canvas';

/* ── 最小结构类型（避免引入 @webgpu/types）── */
interface GPUBufferLike {
    destroy(): void;
}
interface GPUTextureLike {
    createView(): unknown;
    destroy(): void;
}
interface GPUPipelineLike {
    getBindGroupLayout(index: number): unknown;
}
interface GPUDeviceLike {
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
    queue: {
        submit(command: unknown): void;
        writeBuffer(buffer: GPUBufferLike, offset: number, data: Float32Array): void;
        copyExternalImageToTexture(
            source: unknown,
            destination: unknown,
            size: [number, number]
        ): void;
    };
    pushErrorScope(scope: string): void;
    popErrorScope(): Promise<{ message: string } | null>;
    destroy(): void;
}
interface GPUContextLike {
    configure(options: Record<string, unknown>): void;
    getCurrentTexture(): { createView(): unknown };
}

// GPUTextureUsage / GPUBufferUsage 数值常量（lib.dom 无 WebGPU 类型）
const TEXTURE_USAGE =
    0x04 /* TEXTURE_BINDING */ | 0x02 /* COPY_DST */ | 0x10; /* RENDER_ATTACHMENT */
const BUFFER_USAGE = 0x40 /* UNIFORM */ | 0x08; /* COPY_DST */

/** 高亮增益曲线：lum < 0.35 不动，0.35→0.95 线性爬升到 GAIN 倍。
 * 花瓣近白区 lum≈0.8-1.0，得到约 3 倍增益进 HDR；夜空/暗背景 ≈1 倍不变。 */
const GAIN = 2.2;
const KNEE_START = 0.35;
const KNEE_END = 0.95;

const WGSL = `
struct U { size: vec2f, }
@group(0) @binding(0) var s: sampler;
@group(0) @binding(1) var t: texture_2d<f32>;
@group(0) @binding(2) var<uniform> u: U;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    // 单个大三角形覆盖全屏（无条带共享斜边，排除两三角形接缝类渲染错误）
    var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    return vec4f(p[i], 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let uv = pos.xy / u.size;
    var c = textureSample(t, s, uv);
    let lum = dot(c.rgb, vec3f(0.2126, 0.7152, 0.0722));
    let gain = 1.0 + ${GAIN.toFixed(4)} * smoothstep(${KNEE_START.toFixed(4)}, ${KNEE_END.toFixed(4)}, lum);
    return vec4f(c.rgb * gain, c.a);
}`;

let active = false;
let sourceCanvas: HTMLCanvasElement | null = null;
let displayCanvas: HTMLCanvasElement | null = null;
let device: GPUDeviceLike | null = null;
let context: GPUContextLike | null = null;
let texture: GPUTextureLike | null = null;
let texWidth = 0;
let texHeight = 0;
let pipeline: GPUPipelineLike | null = null;
let bindGroup: unknown = null;
let uniformBuffer: GPUBufferLike | null = null;
let sampler: unknown = null;

/** HDR 显示层是否处于激活状态（#sakura-hdr 正在接管显示） */
export function isSakuraHDRDisplayActive(): boolean {
    return active;
}

/** 幂等初始化：探测 + 建显示画布。返回是否激活。 */
function devLog(text: string): void {
    // dev 构建专属调试通道（build-dev.mjs 注入 #__dev_status 浮层）；dist 无此元素
    const overlay = document.getElementById('__dev_status');
    if (overlay) overlay.textContent += `\n[HDR] ${text}`;
}
export async function ensureSakuraHDRDisplay(source: HTMLCanvasElement): Promise<boolean> {
    devLog('ensure called');
    if (active) return true;
    const config = useConfigStore();
    if (config.hdr_enabled !== true || !detectHDRSupport()) {
        devLog(`gate: hdr_enabled=${config.hdr_enabled} detect=${detectHDRSupport()}`);
        return false;
    }
    if (!(await detectWebGPUHDRSupport())) {
        devLog('gate: WebGPU HDR 探测未通过');
        return false;
    }
    if (!source.isConnected || source.width === 0 || source.height === 0) {
        devLog(
            `gate: source 不可用 connected=${source.isConnected} ${source.width}x${source.height}`
        );
        return false;
    }
    try {
        await setup(source);
        active = true;
        // 不隐藏 #sakura：本层完全覆盖其上，底层可见可避免隐藏画布的
        // 拷贝失效问题，也让显示层异常时樱花仍可直显
        devLog('已激活');
        debugLogger.info('[Sakura] HDR 显示层已激活（WebGPU rgba16float extended）');
        return true;
    } catch (e) {
        debugLogger.warn('[Sakura] HDR 显示层初始化失败，保持 sRGB 显示', e);
        devLog(`setup 抛错: ${e instanceof Error ? e.message : String(e)}`);
        teardown();
        return false;
    }
}

/** 拆除显示层（樱花关闭时调用），恢复 #sakura 直显 */
export function removeSakuraHDRDisplay(): void {
    if (!active && !displayCanvas) return;
    teardown();
}

async function setup(source: HTMLCanvasElement): Promise<void> {
    sourceCanvas = source;
    device = (await requestWebGPUDevice()) as GPUDeviceLike | null;
    if (!device) throw new Error('WebGPU device 不可用');

    displayCanvas = document.createElement('canvas');
    displayCanvas.id = 'sakura-hdr';
    displayCanvas.setAttribute('aria-hidden', 'true');
    displayCanvas.width = source.width;
    displayCanvas.height = source.height;
    // 与 #sakura 同位同大小（透明度同步在 applySakuraTransparency）。
    // #sakura 的定位来自样式表（position:absolute + 容器原点），cssText 只带
    // inline（opacity），需显式补齐定位——否则本层以 static 流内尺寸渲染，
    // 与底层错位出现楔形渲染错误
    displayCanvas.style.cssText = source.style.cssText;
    displayCanvas.style.position = 'absolute';
    displayCanvas.style.top = '0';
    displayCanvas.style.left = '0';
    source.insertAdjacentElement('afterend', displayCanvas);

    context = displayCanvas.getContext('webgpu') as GPUContextLike | null;
    if (!context) throw new Error('getContext(webgpu) 为空');
    context.configure({
        device,
        format: 'rgba16float',
        colorSpace: 'display-p3',
        toneMapping: { mode: 'extended' },
        alphaMode: 'premultiplied',
    });

    sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    uniformBuffer = device.createBuffer({ size: 8, usage: BUFFER_USAGE });
    const module = device.createShaderModule({ code: WGSL });
    pipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
    });

    texWidth = 0;
    texHeight = 0;
    recreateTexture(source.width, source.height);
}

function recreateTexture(width: number, height: number): void {
    if (!device || !pipeline || !uniformBuffer || !sampler) return;
    texture?.destroy();
    texWidth = width;
    texHeight = height;
    texture = device.createTexture({
        size: [width, height, 1],
        format: 'rgba16float',
        usage: TEXTURE_USAGE,
    });
    device.queue.writeBuffer(uniformBuffer, 0, new Float32Array([width, height]));
    bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
            { binding: 0, resource: sampler },
            { binding: 1, resource: texture.createView() },
            { binding: 2, resource: { buffer: uniformBuffer } },
        ],
    });
}

/** 每帧调用（renderScene 之后）：拷贝 #sakura → 高光增益 → extended 输出 */
export function renderSakuraHDRFrame(): void {
    if (!active || !sourceCanvas) return;
    const src = sourceCanvas;
    if (!src.isConnected || src.width === 0 || src.height === 0) return;
    if (src.width !== texWidth || src.height !== texHeight) {
        recreateTexture(src.width, src.height);
        displayCanvas!.width = src.width;
        displayCanvas!.height = src.height;
        context!.configure({
            device: device!,
            format: 'rgba16float',
            colorSpace: 'display-p3',
            toneMapping: { mode: 'extended' },
            alphaMode: 'premultiplied',
        });
    }
    try {
        device!.queue.copyExternalImageToTexture(
            { source: src },
            { texture: texture!, premultipliedAlpha: true },
            [texWidth, texHeight]
        );
        const encoder = device!.createCommandEncoder();
        const pass = encoder.beginRenderPass({
            colorAttachments: [
                {
                    view: context!.getCurrentTexture().createView(),
                    loadOp: 'clear',
                    storeOp: 'store',
                    clearValue: { r: 0, g: 0, b: 0, a: 0 },
                },
            ],
        });
        pass.setPipeline(pipeline!);
        pass.setBindGroup(0, bindGroup);
        pass.draw(3);
        pass.end();
        device!.queue.submit([encoder.finish()]);
    } catch (e) {
        // 单帧失败不影响壁纸：记一次日志后停用（下次属性推送重新初始化）
        debugLogger.warn('[Sakura] HDR 显示层单帧失败，停用', e);
        teardown();
    }
}

function teardown(): void {
    active = false;
    if (sourceCanvas) sourceCanvas.style.visibility = '';
    displayCanvas?.remove();
    texture?.destroy();
    uniformBuffer?.destroy();
    device?.destroy();
    displayCanvas = null;
    device = null;
    context = null;
    texture = null;
    uniformBuffer = null;
    pipeline = null;
    bindGroup = null;
    sampler = null;
    // sourceCanvas 引用保留：next ensure 用 WeakRef 语义没必要，直接置空
    sourceCanvas = null;
}
