/**
 * canvas HDR 显示层管理器（WebGPU rgba16float + extended toneMapping）
 *
 * 从樱花 hdrDisplay.ts 通用化的共享底座；当前仅樱花使用。
 *
 * ⚠️ 适用边界（实测教训，勿随意扩大接入面）：显示层对源画布的任何增益
 * 变换本质上都是**提亮**——SDR 颜色绘制的画布（音频条/天气特效/可视化/
 * 粒子等面板内容）没有 >1 的源值，拷进 rgba16float 再增益，extended
 * toneMapping 映射回来就是「加亮度的 SDR」，且软膝曲线会推偏色相
 * （橙变黄），用户实测撤销。樱花例外：花瓣是暗背景上的小亮体，提亮
 * 读作辉光。接入面收敛回樱花后，此管理器保留作未来「真 >1 内容渲染」
 * （shader 直接输出超范围值）的通道。
 *
 * 共享资源：全部显示层共用一个 GPUDevice、一条管线、一个采样器
 * （管线用 uniform 传尺寸，与画布分辨率无关）；每层独享画布/纹理/uniform。
 *
 * 增益度量（软膝）：m = max(亮度, alpha)，m < 0.35 不动，0.35→0.95 升到
 * GAIN 倍。花瓣等不透明高亮体走亮度；半透明描边 premultiplied rgb 低但
 * alpha 显著，走 alpha——两类内容同一条曲线。
 *
 * 接入方式：
 *   1. 源画布创建后 `void ensureHDRCanvas(key, canvas)`（幂等，异步探测）；
 *   2. 每帧渲染后 `tickHDRCanvas(key)`；
 *   3. 源销毁时 `removeHDRCanvas(key)`（不调也会在源断连后自动停渲染）。
 */

import { useConfigStore } from '@/stores/config';
import { debugLogger } from '@/utils/logger';

import { detectHDRSupport } from './detect';
import {
    detectWebGPUHDRSupport,
    requestWebGPUDevice,
    type GPUDeviceLike,
    type GPUPipelineLike,
    type GPUTextureLike,
    type GPUBufferLike,
} from './canvas';

/** 高亮增益曲线：m = max(亮度, alpha)，m < 0.35 不动，0.35→0.95 升到 GAIN 倍 */
const GAIN = 2.2;
const KNEE_START = 0.35;
const KNEE_END = 0.95;

// GPUTextureUsage / GPUBufferUsage 数值常量（lib.dom 无 WebGPU 类型）
const TEXTURE_USAGE =
    0x04 /* TEXTURE_BINDING */ | 0x02 /* COPY_DST */ | 0x10; /* RENDER_ATTACHMENT */
const BUFFER_USAGE = 0x40 /* UNIFORM */ | 0x08; /* COPY_DST */

const WGSL = `
struct U { size: vec2f, mode: f32, mult: f32 }
@group(0) @binding(0) var s: sampler;
@group(0) @binding(1) var t: texture_2d<f32>;
@group(0) @binding(2) var<uniform> u: U;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    // 单个大三角形覆盖全屏（无条带共享斜边，避免两三角形接缝类渲染错误）
    var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    return vec4f(p[i], 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let uv = pos.xy / u.size;
    var c = textureSample(t, s, uv);
    // copyExternalImageToTexture 已把源（sRGB 编码）转成线性值。
    // mode <= 0.5 = uniform：先重编码回 sRGB 域再 × 倍率、解码输出——
    //   与文字 HDR 的变换（编码值 × --hdr-level）在同一域、同一倍率下
    //   逐通道等比，色相严格一致（线性域直接乘会推偏色相，橙变黄）。
    // mode > 0.5 = highlight（樱花软膝）：线性域亮度软膝，暗部保持。
    if (u.mode > 0.5) {
        let lum = dot(c.rgb, vec3f(0.2126, 0.7152, 0.0722));
        let m = max(lum, c.a);
        let gain = 1.0 + ${GAIN.toFixed(4)} * smoothstep(${KNEE_START.toFixed(4)}, ${KNEE_END.toFixed(4)}, m);
        return vec4f(c.rgb * gain, c.a);
    }
    let enc = pow(max(c.rgb, vec3f(0.0)), vec3f(1.0 / 2.2));
    let boosted = enc * u.mult;
    return vec4f(pow(boosted, vec3f(2.2)), c.a);
}`;

interface GPULayerContext {
    configure(options: Record<string, unknown>): void;
    getCurrentTexture(): { createView(): unknown };
}

interface Layer {
    source: HTMLCanvasElement;
    canvas: HTMLCanvasElement;
    ctx: GPULayerContext;
    texture: GPUTextureLike;
    uniformBuffer: GPUBufferLike;
    bindGroup: unknown;
    texWidth: number;
    texHeight: number;
    /** 增益模式：0 = uniform（编码域 × mult，与文字一致），1 = highlight（软膝） */
    mode: number;
    /** 上次同步的源 inline cssText（变化时重拷样式，如天气面板模式切换） */
    lastCssText: string;
}

/** 增益模式选项：uniform（默认，编码域 × mult，与文字一致）/ highlight（软膝提亮） */
export interface HDRCanvasLayerOptions {
    mode?: 'uniform' | 'highlight';
}

/** 当前 HDR 倍率（与文字 --hdr-level 同源：intensity/100 钳 1..4） */
function currentMultiplier(): number {
    try {
        const config = useConfigStore();
        const intensity = typeof config.hdr_intensity === 'number' ? config.hdr_intensity : 150;
        return Math.min(4, Math.max(1, intensity / 100));
    } catch {
        return 1.5;
    }
}

const layers = new Map<string, Layer>();

/** 注册了但尚未激活成功的层（HDR 后开/画布暂不可达等），状态变化时统一重试 */
const pending = new Map<string, HTMLCanvasElement>();

let device: GPUDeviceLike | null = null;
let pipeline: GPUPipelineLike | null = null;
let sampler: unknown = null;

/** 设备/管线惰性初始化（共享；失败返回 false 并保持无设备状态） */
async function ensureShared(): Promise<boolean> {
    if (device && pipeline) return true;
    device = await requestWebGPUDevice();
    if (!device) return false;
    const module = device.createShaderModule({ code: WGSL });
    pipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
    });
    sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    return true;
}

/** dev 构建专属调试通道（build-dev.mjs 注入 #__dev_status 浮层）；dist 无此元素 */
function devLog(text: string): void {
    const overlay = document.getElementById('__dev_status');
    if (overlay) overlay.textContent += `\n[HDR:${text}]`;
}

function configureLayer(layer: Layer): void {
    if (!layer.ctx || !device) return;
    layer.ctx.configure({
        device,
        format: 'rgba16float',
        colorSpace: 'display-p3',
        toneMapping: { mode: 'extended' },
        alphaMode: 'premultiplied',
    });
}

function recreateTexture(layer: Layer, width: number, height: number): void {
    if (!device || !pipeline) return;
    // texture 在 Layer 构造时为 null 占位，首次创建无旧纹理可销毁
    layer.texture?.destroy();
    layer.texWidth = width;
    layer.texHeight = height;
    layer.texture = device.createTexture({
        size: [width, height, 1],
        format: 'rgba16float',
        usage: TEXTURE_USAGE,
    });
    device.queue.writeBuffer(
        layer.uniformBuffer,
        0,
        new Float32Array([width, height, layer.mode, currentMultiplier()])
    );
    layer.bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
            { binding: 0, resource: sampler },
            { binding: 1, resource: layer.texture.createView() },
            { binding: 2, resource: { buffer: layer.uniformBuffer } },
        ],
    });
}

/** 复制源的定位信息到显示画布（cssText 只带 inline，定位常在样式表里） */
function syncStyle(layer: Layer): void {
    const src = layer.source;
    layer.lastCssText = src.style.cssText;
    layer.canvas.style.cssText = src.style.cssText;
    const cs = getComputedStyle(src);
    layer.canvas.style.position = cs.position === 'fixed' ? 'fixed' : 'absolute';
    layer.canvas.style.top = cs.top;
    layer.canvas.style.left = cs.left;
    layer.canvas.style.zIndex = cs.zIndex;
    layer.canvas.style.pointerEvents = 'none';
}

/** 隐藏源画布（显示层接管后避免同一内容双绘）；恢复时清空标记 */
function setSourceHidden(layer: Layer, hidden: boolean): void {
    layer.source.style.visibility = hidden ? 'hidden' : '';
    // 自己改的 cssText 不算「源外部变化」，刷新基线避免 tick 空转一次
    layer.lastCssText = layer.source.style.cssText;
}

/**
 * 为源画布注册/激活 HDR 显示层（幂等，可重复调用）。
 * key 唯一标识一层（如 'sakura'、'weather-background'）。
 * 激活失败的 key 进入 pending：HDR 开关变化时由 retryHDRCanvasLayers 重试，
 * 因此「先加载画布、后开 HDR」的时序无需接入方自行处理。
 */
export async function ensureHDRCanvas(
    key: string,
    source: HTMLCanvasElement,
    opts: HDRCanvasLayerOptions = {}
): Promise<boolean> {
    const existing = layers.get(key);
    if (existing) return true;
    pending.set(key, source);
    const config = useConfigStore();
    if (config.hdr_enabled !== true || !detectHDRSupport()) {
        devLog(`${key}: gate hdr_enabled=${config.hdr_enabled} detect=${detectHDRSupport()}`);
        return false;
    }
    if (!(await detectWebGPUHDRSupport())) {
        devLog(`${key}: gate WebGPU 探测未通过`);
        return false;
    }
    if (!source.isConnected || source.width === 0 || source.height === 0) {
        devLog(`${key}: gate source ${source.isConnected} ${source.width}x${source.height}`);
        return false;
    }
    if (!(await ensureShared())) {
        devLog(`${key}: device/pipeline 初始化失败`);
        return false;
    }
    try {
        const canvas = document.createElement('canvas');
        canvas.id = `hdr-${key}`;
        canvas.setAttribute('aria-hidden', 'true');
        canvas.width = source.width;
        canvas.height = source.height;
        const layer: Layer = {
            source,
            canvas,
            ctx: null as unknown as GPULayerContext,
            texture: null as unknown as GPUTextureLike,
            uniformBuffer: device!.createBuffer({ size: 16, usage: BUFFER_USAGE }),
            bindGroup: null,
            texWidth: 0,
            texHeight: 0,
            mode: opts.mode === 'highlight' ? 1 : 0,
            lastCssText: '',
        };
        layers.set(key, layer);
        syncStyle(layer);
        const ctx = canvas.getContext('webgpu') as GPULayerContext | null;
        if (!ctx) throw new Error('getContext(webgpu) 为空');
        layer.ctx = ctx;
        recreateTexture(layer, source.width, source.height);
        source.insertAdjacentElement('afterend', canvas);
        configureLayer(layer);
        // 显示层接管显示：隐藏源避免同一内容双绘（渲染循环照常跑，
        // copyExternalImageToTexture 读的是 drawing buffer 不受影响）
        setSourceHidden(layer, true);
        pending.delete(key);
        devLog(`${key}: 已激活 ${source.width}x${source.height}`);
        debugLogger.info(`[HDR] canvas 显示层已激活: ${key}`);
        return true;
    } catch (e) {
        devLog(`${key}: 初始化异常 ${e instanceof Error ? e.message : String(e)}`);
        debugLogger.warn(`[HDR] canvas 显示层初始化失败: ${key}`, e);
        destroyLayer(key);
        return false;
    }
}

/** 单层每帧同步 + 拷贝 + 渲染（未激活/源不可达时 no-op） */
export function tickHDRCanvas(key: string): void {
    const layer = layers.get(key);
    if (!layer || !device) return;
    const src = layer.source;
    if (!src.isConnected || src.width === 0 || src.height === 0) return;

    // 源样式/宿主变化（天气面板模式切换会改 cssText 并移动宿主）
    if (src.style.cssText !== layer.lastCssText) syncStyle(layer);
    if (layer.canvas.parentElement !== src.parentElement && src.parentElement) {
        src.parentElement.insertBefore(layer.canvas, src.nextSibling);
    }
    if (src.width !== layer.texWidth || src.height !== layer.texHeight) {
        layer.canvas.width = src.width;
        layer.canvas.height = src.height;
        recreateTexture(layer, src.width, src.height);
        configureLayer(layer);
    } else {
        // 倍率每帧同步（用户改 HDR 强度立即生效，不必等重建纹理）
        device.queue.writeBuffer(
            layer.uniformBuffer,
            0,
            new Float32Array([layer.texWidth, layer.texHeight, layer.mode, currentMultiplier()])
        );
    }
    try {
        device.queue.copyExternalImageToTexture(
            { source: src },
            { texture: layer.texture, premultipliedAlpha: true },
            [layer.texWidth, layer.texHeight]
        );
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
            colorAttachments: [
                {
                    view: layer.ctx.getCurrentTexture().createView(),
                    loadOp: 'clear',
                    storeOp: 'store',
                    clearValue: { r: 0, g: 0, b: 0, a: 0 },
                },
            ],
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, layer.bindGroup);
        pass.draw(3);
        pass.end();
        device.queue.submit([encoder.finish()]);
    } catch (e) {
        debugLogger.warn(`[HDR] canvas 显示层单帧失败，停用: ${key}`, e);
        destroyLayer(key);
    }
}

function destroyLayer(key: string): void {
    const layer = layers.get(key);
    // 先出 map：保证任何后续抛错都不会把半死 layer 留在 map 里
    // （卡在 map 的 layer 会让 ensure 的 existing 检查短路、pending 重试失效）
    layers.delete(key);
    if (!layer) return;
    try {
        setSourceHidden(layer, false);
        layer.canvas.remove();
        layer.texture?.destroy();
    } catch (e) {
        debugLogger.warn(`[HDR] canvas 显示层清理异常: ${key}`, e);
    }
}

/**
 * 重试所有 pending 层（HDR 开关/系统 HDR 热切换后调用）。
 * 激活成功即从 pending 移除；仍失败的留在 pending 等待下次重试。
 */
export function retryHDRCanvasLayers(): void {
    for (const [key, source] of Array.from(pending)) {
        void ensureHDRCanvas(key, source);
    }
}

/** 拆除显示层（源销毁/功能关闭时调用） */
export function removeHDRCanvas(key: string): void {
    destroyLayer(key);
    pending.delete(key);
}

/** 拆除全部已激活显示层（HDR 功能关闭时调用）；拆除的层重新入队 pending，
 * HDR 重新开启时由 retryHDRCanvasLayers 恢复（激活成功会清出 pending，
 * 所以必须在这里重新入队而不是指望它还在） */
export function removeAllHDRCanvasLayers(): void {
    for (const key of Array.from(layers.keys())) {
        const layer = layers.get(key);
        if (layer) pending.set(key, layer.source);
        destroyLayer(key);
    }
}

/** 该 key 的显示层当前是否激活 */
export function isHDRCanvasActive(key: string): boolean {
    return layers.has(key);
}

/** 单层状态快照（调试器展示用） */
export interface HDRCanvasLayerStatus {
    key: string;
    active: boolean;
    sourceSize: string;
}

/** 采集全部层的激活状态 + pending 数（HDR 调试器「canvas HDR 层」行） */
export function getHDRCanvasLayerStatus(): {
    layers: HDRCanvasLayerStatus[];
    pendingCount: number;
} {
    const list: HDRCanvasLayerStatus[] = [];
    for (const [key, layer] of layers) {
        list.push({
            key,
            active: true,
            sourceSize: `${layer.source.width}x${layer.source.height}`,
        });
    }
    for (const [key, source] of pending) {
        if (!layers.has(key)) {
            list.push({
                key,
                active: false,
                sourceSize: `${source.width}x${source.height}`,
            });
        }
    }
    return { layers: list, pendingCount: pending.size };
}
