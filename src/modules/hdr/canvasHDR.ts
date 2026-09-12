/**
 * canvas HDR 显示层管理器（WebGPU rgba16float + extended toneMapping）
 *
 * 从樱花 hdrDisplay.ts 通用化的共享底座；当前接入樱花与播放器 aubar。
 *
 * 增益与 DOM 文字 HDR（dom.ts hdrColorValue 的 color(display-p3 编码值×倍率)）
 * 严格同一条变换：copyExternalImageToTexture 已把源 sRGB 编码转线性，shader
 * 先按 CSS Color 4 的**分段 sRGB 曲线**重编码回编码域 × 倍率、再解码输出；
 * 倍率与文字同源（hdrIntensityToMultiplier 单点换算，每帧随 tick 刷新），
 * 强度滑条对两侧即时同步。曾用 pow 2.2 近似曲线——暗部（sRGB 线性 toe 区，
 * 相对偏差可达 ~25%）与亮部（2.4 γ + 0.055 偏移，150% 差 ~4%、400% 差
 * ~20%）都偏离文字的分段曲线，正是「canvas 层与文字倍率不一致」的来源。
 *
 * crisp 模式（av-circle/av-line）：canvas 2D 的 shadowBlur 辉光是低亮度/低α
 * 的半透明像素，uniform 增益会把光雾一起放大成大片发灰光晕（用户实测观感
 * 奇怪）。改用 m = max(亮度, α) 软膝门控：清晰主体（不透明高亮）吃满与
 * 文字一致的线性倍数（mult^2.2，标量乘不偏色相），辉光保持 SDR 原样。
 *
 * 共享资源：全部显示层共用一个 GPUDevice、一条管线、一个采样器
 * （管线用 uniform 传尺寸，与画布分辨率无关）；每层独享画布/纹理/uniform。
 *
 * 接入方式：
 *   1. 源画布创建后 `void ensureHDRCanvas(key, canvas)`（幂等，异步探测）；
 *   2. 每帧渲染后 `tickHDRCanvas(key)`；
 *   3. 源销毁时 `removeHDRCanvas(key)`（不调也会在源断连后自动停渲染）。
 */

import { useConfigStore } from '@/stores/config';
import { debugLogger } from '@/utils/logger';

import {
    detectWebGPUHDRSupport,
    type GPUBufferLike,
    type GPUDeviceLike,
    type GPUPipelineLike,
    type GPUTextureLike,
    requestWebGPUDevice,
} from './canvas';
import { detectHDRSupport } from './detect';

// GPUTextureUsage / GPUBufferUsage 数值常量（lib.dom 无 WebGPU 类型）
const TEXTURE_USAGE =
    0x04 /* TEXTURE_BINDING */ | 0x02 /* COPY_DST */ | 0x10; /* RENDER_ATTACHMENT */
const BUFFER_USAGE = 0x40 /* UNIFORM */ | 0x08; /* COPY_DST */

/** crisp 模式软膝：m = max(亮度, α)，低于 START 不增益，高于 START→END 升满 */
const KNEE_START = 0.35;
const KNEE_END = 0.95;

const WGSL = `
struct U { size: vec2f, mult: f32, curve: f32 }
@group(0) @binding(0) var s: sampler;
@group(0) @binding(1) var t: texture_2d<f32>;
@group(0) @binding(2) var<uniform> u: U;
// CSS Color 4 的 sRGB 分段传递函数（display-p3 沿用同一条曲线）；
// >1 的扩展分量走同一公式，与 DOM 文字 HDR 的 color() 编解码路径一致
fn srgbToLinear(c: vec3f) -> vec3f {
    return select(c / vec3f(12.92), pow((c + vec3f(0.055)) / vec3f(1.055), vec3f(2.4)), c > vec3f(0.04045));
}
fn linearToSrgb(c: vec3f) -> vec3f {
    return select(c * vec3f(12.92), pow(c, vec3f(1.0 / 2.4)) * vec3f(1.055) - vec3f(0.055), c > vec3f(0.0031308));
}
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    // 单个大三角形覆盖全屏（无条带共享斜边，避免两三角形接缝类渲染错误）
    var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    return vec4f(p[i], 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let uv = pos.xy / u.size;
    let c = textureSample(t, s, uv);
    // curve > 0.5 = crisp：清晰主体吃满倍率、辉光（shadowBlur 类低 m 半透明
    // 像素）保持 SDR。编码域 ×mult 与线性 ×mult^2.2 数学等价（标量乘不偏
    // 色相），膝上主体与 uniform/文字同亮度
    if (u.curve > 0.5) {
        let m = max(dot(c.rgb, vec3f(0.2126, 0.7152, 0.0722)), c.a);
        let t = smoothstep(${KNEE_START.toFixed(4)}, ${KNEE_END.toFixed(4)}, m);
        let gain = 1.0 + (pow(u.mult, 2.2) - 1.0) * t;
        return vec4f(c.rgb * gain, c.a);
    }
    // 拷贝已把源（sRGB 编码）转线性；重编码回编码域 × 倍率再解码——
    // 与文字 HDR（编码值 × 倍率）同一域、同一条分段曲线、同一倍率，
    // 逐通道严格一致（线性域直接乘会推偏色相；pow 2.2 近似会在暗 toe
    // 区与高亮区偏离文字的观感倍率）
    let boosted = linearToSrgb(c.rgb) * u.mult;
    return vec4f(srgbToLinear(boosted), c.a);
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
    /** 增益曲线：0 = uniform（编码域 × mult，与文字一致），1 = crisp（辉光不增益） */
    curve: number;
    /** 上次同步的源 inline cssText（变化时重拷样式，如天气面板模式切换） */
    lastCssText: string;
}

/** 增益曲线选项：uniform（默认，编码域 × mult，与文字一致）/ crisp（辉光保持 SDR） */
export interface HDRCanvasLayerOptions {
    mode?: 'uniform' | 'crisp';
}

/** HDR 强度百分比 → 生效倍率（DOM 文字与 canvas 层共用的单点换算，index.ts 同源复用） */
export function hdrIntensityToMultiplier(intensity: number): number {
    return Math.min(4, Math.max(1, intensity / 100));
}

/** 当前 HDR 倍率（store.hdr_intensity，默认 150 → 1.5） */
function currentMultiplier(): number {
    try {
        const config = useConfigStore();
        const intensity = typeof config.hdr_intensity === 'number' ? config.hdr_intensity : 150;
        return hdrIntensityToMultiplier(intensity);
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
        new Float32Array([width, height, currentMultiplier(), layer.curve])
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
    // 源上的 visibility:hidden 是我们为防双绘写的（setSourceHidden），
    // 不能随 cssText 传播到显示画布——否则源因 resize/透明度等任何外部
    // cssText 变化触发重同步后，显示画布跟着被隐藏，内容整个消失
    // （实测：换歌改 aubar 宽度即触发）。显示画布自身永远不带 inline
    // visibility；组件级隐藏走父容器 visibility/display（继承或随拷贝）。
    layer.canvas.style.removeProperty('visibility');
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
            curve: opts.mode === 'crisp' ? 1 : 0,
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
            new Float32Array([layer.texWidth, layer.texHeight, currentMultiplier(), layer.curve])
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
