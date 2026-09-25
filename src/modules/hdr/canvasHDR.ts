/**
 * canvas HDR 显示层管理器（WebGPU rgba16float + extended toneMapping）
 *
 * 从樱花 hdrDisplay.ts 通用化的共享底座；当前接入樱花、播放器 aubar 与背景图
 * （slide/renderer.ts 的 'bg-image' 层，直接以背景 canvas 为源）。
 *
 * 增益有两条路径，域语义不同（2026-09 按业界规范校正，见各处注释）：
 * - v2「均匀倍率」：编码域 × mult 再解码（mult=1.5 时线性约 2.54×）。与 DOM 文字
 *   HDR（dom.ts hdrColorValue 的 color(display-p3 编码值×倍率)）同域同曲线，
 *   这是 CSS 文字唯一能表达的语义，保留为兼容模式；
 * - v3「增益图」：**线性域** out = c·k（ISO 21496-1 / Ultra HDR 的
 *   HDR = SDR × 2^logBoost 语义，也是 hdr-test 参考实现的默认域）。膝点、Lmax
 *   （mult）、肩部、去饱和阈值都在线性尺度上定义，必须在同一域里应用。
 *   曾按编码域乘 k：实际线性增益 ≈ k^2.4，高光被多提 1.7~2 倍——颗粒感的主因。
 *
 * 颗粒/色带的三道处理（均由调用方按层开启，见 HDRCanvasParams）：
 * - 增益平滑：膝点由「局部均值 + 自身」混合驱动，避免逐像素噪声调制增益；
 * - 大亮区限幅：亮平坦区（天空/白墙）增益减半；
 * - 输出抖动：编码域、量化前，10-bit 半 LSB、三角分布（过强会自己变成颗粒）。
 *
 * ⚠️ 带辉光的内容（shadowBlur 一类模糊）**不要直接接入**：辉光与清晰主体
 * 在像素域不可分（8937 实测：圆环本体峰值 α 0.847、无 >0.95 像素，α 软膝/
 * 锐度门控/边缘膨胀三种曲线仿真都无法把辉光增益压到 1.0 同时让主体吃满
 * 倍率）。正确做法是绘制时分离——辉光留在 SDR 源画布，清晰主体另绘到
 * crisp 画布再接显示层（见 audioVisualizer.ts 的双绘）。
 *
 * 共享资源：全部显示层共用一个 GPUDevice、一条管线、一个采样器
 * （管线用 uniform 传尺寸，与画布分辨率无关）；每层独享画布/纹理/uniform。
 * 设备初始化是单飞 Promise——并发激活（调用方重试 + retryHDRCanvasLayers）
 * 必须复用同一个设备，否则会出现「X is associated with [Device], cannot be
 * used with [Device]」的跨设备校验失败。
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

const WGSL = `
struct U {
    size: vec2f,
    mult: f32,        // 生效倍率（v3 语义 = 输出亮度上限 Lmax；v2 = 均匀倍率）
    mode: f32,        // 0 = 均匀倍率(v2 兼容)，1 = 增益图(v3)
    kneeLow: f32,     // ITU 固定 0.80（max 通道，BT.2446-B）
    kneeHigh: f32,    // 1.00
    areaCapOn: f32,   // 大亮区限幅 0/1
    desat: f32,       // 峰值去饱和 0~1
    shoulderOn: f32,  // 指数肩部 0/1
    dither: f32,      // 输出抖动 0/1（抑制增益放大 8-bit 量化台阶的可见色带）
    smoothOn: f32,    // 增益平滑 0/1（局部均值驱动膝点，抑制逐像素噪声调制出的颗粒）
    pad1: f32,
    pad2: f32,
}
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
fn lumaE(c: vec3f) -> f32 {
    return dot(linearToSrgb(c), vec3f(0.2126, 0.7152, 0.0722));
}
// interleaved gradient noise（Jimenez 2014）：廉价的空间去相关噪声
fn ign(p: vec2f) -> f32 {
    return fract(52.9829189 * fract(0.06711056 * p.x + 0.00583715 * p.y));
}
// 高光肩部：x ≤ t 恒等；x > t 指数收敛于 lmax（t 处导数连续，BT.2446-B 同构）
fn shoulderC(x: f32, lmax: f32, t: f32) -> f32 {
    return select(t + (lmax - t) * (1.0 - exp(-(x - t) / (lmax - t))), x, x <= t);
}
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    // 单个大三角形覆盖全屏（无条带共享斜边，避免两三角形接缝类渲染错误）
    var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    return vec4f(p[i], 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
    let uv = pos.xy / u.size;
    let c = textureSample(t, s, uv);
    if (u.mode < 0.5) {
        // v2 兼容：均匀倍率（编码域 × mult 再解码）
        let boosted0 = linearToSrgb(c.rgb) * u.mult;
        return vec4f(srgbToLinear(boosted0), c.a);
    }
    // v3 增益图（hdr-test/sdr-to-hdr.html 同款算法）：
    // 膝点判据用 max(R,G,B)——饱和彩色的亮度天然低于膝点，亮度判据会让彩色无效果
    let m = max(c.r, max(c.g, c.b));
    var mDrive = m; // 驱动膝点的亮度（可换成局部均值，见下）
    var capFactor = 1.0; // 大亮区限幅系数
    if (u.smoothOn > 0.5 || u.areaCapOn > 0.5) {
        // 8-tap 圆形采样（半径 = 短边 1/16，Rempel 视场角约束 ≤0.5cyc/deg 的简化）
        let rad = min(u.size.x, u.size.y) / 16.0 / u.size;
        var accM = 0.0;
        var accL = 0.0;
        for (var i = 0; i < 8; i++) {
            let ang = f32(i) * 0.7853981634;
            let smp = textureSample(t, s, clamp(uv + vec2f(cos(ang), sin(ang)) * rad, vec2f(0.0), vec2f(1.0)));
            accM += max(smp.r, max(smp.g, smp.b));
            accL += lumaE(smp.rgb);
        }
        // 增益平滑：膝点由「局部均值 75% + 自身 25%」混合驱动。逐像素亮度驱动时，
        // 图像噪声会让增益逐像素起伏（放大成可见颗粒）；局部均值让增益在空间上
        // 平滑变化——Ultra HDR 的 gain map 同样是低分辨率存储 + 双线性上采样。
        // 保留 25% 自身值以维持边缘处的局部适应性。
        if (u.smoothOn > 0.5) { mDrive = mix(m, accM / 8.0, 0.75); }
        // 大亮区限幅：天空/白墙等大面积亮区增益减半
        if (u.areaCapOn > 0.5) { capFactor = 1.0 - 0.5 * smoothstep(0.4, 0.8, accL / 8.0); }
    }
    let h = smoothstep(u.kneeLow, u.kneeHigh, mDrive) * capFactor;
    let gain = 1.0 + h * (u.mult - 1.0);
    var mout = m * gain;
    if (u.shoulderOn > 0.5) { mout = shoulderC(mout, u.mult, 0.75 * u.mult); }
    // k 恒 ≥ 1：gain map 只提不压（肩部在 Lmax 偏小时可能压出负增益）
    let k = max(mout / max(m, 1e-4), 1.0);
    // 线性域增益（HDR = SDR × 2^logBoost，ISO 21496-1 / Ultra HDR 语义，也是
    // hdr-test 参考实现的默认域）。曾在编码域乘 k：k 是按线性域算出的比值，
    // 再经 sRGB 曲线解码输出，实际线性增益 ≈ k^2.4（mult 1.5 时实为 2.54×），
    // 肩部的 Lmax 上限与去饱和阈值全部失准——多出来的那 1.7 倍正是颗粒放大器
    var outL = c.rgb * k;
    if (u.desat > 0.001) {
        // 峰值去饱和：max 通道超 SDR 白（1.0）后向亮度收敛，防通道裁剪偏色。
        // 线性域与 mult（Lmax，线性）同尺度，阈值不再失准
        let mc = max(outL.r, max(outL.g, outL.b));
        let td = smoothstep(1.0, u.mult, mc) * u.desat;
        let l2 = dot(outL, vec3f(0.2126, 0.7152, 0.0722));
        outL = mix(outL, vec3f(l2), vec3f(td));
    }
    if (u.dither > 0.001) {
        // 抖动：编码域、量化前，幅度 = 10-bit 半 LSB，三角分布（两个独立 IGN 之和）。
        // 原先 ±0.5/255 是按 8-bit 输出取的振幅，HDR 链路实际是 10-bit 级，
        // 大了 4 倍——本身就会读成细颗粒（见 momentsingraphics.de/BlueNoise.html）
        let n1 = ign(pos.xy);
        let n2 = ign(pos.xy * 1.6180339887 + vec2f(17.0, 31.0));
        let n = (n1 + n2 - 1.0) * (0.5 / 1023.0);
        return vec4f(srgbToLinear(linearToSrgb(outL) + vec3f(n)), c.a);
    }
    return vec4f(outL, c.a);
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
    /** 上次同步的源 inline cssText（变化时重拷样式，如天气面板模式切换） */
    lastCssText: string;
    /** 源为离屏画布时跳过样式同步/源定位（显示画布由 placement 自行挂载） */
    noStyleSync: boolean;
    /** 显示画布的自定义挂载（重试/重开 HDR 时需原样重放） */
    placement?: HDRCanvasPlacement;
    /** 上次写入的 uniform 快照（静态源跳帧后，参数变化仍能触发一次重渲） */
    lastUniform: Float32Array | null;
    /** 每图自适应膝点覆盖（null = 用 store 的手动膝点；背景层按图片内容计算） */
    kneeOverride: number | null;
    /** 每层增益参数覆盖（背景层：独立强度/膝点/抖动，不牵动全局 HDR 设置） */
    params: HDRCanvasParams | null;
}

/**
 * 显示画布的自定义挂载（源为离屏画布等无法"插到源之后"定位的场景）。
 * 提供后：显示画布由 mount 挂载定位，并跳过源样式同步与源位置跟随。
 */
export interface HDRCanvasPlacement {
    mount: (canvas: HTMLCanvasElement) => void;
    skipStyleSync?: boolean;
}

/** HDR 强度百分比 → 生效倍率（DOM 文字与 canvas 层共用的单点换算，index.ts 同源复用） */
export function hdrIntensityToMultiplier(intensity: number): number {
    return Math.min(4, Math.max(1, intensity / 100));
}

/**
 * 每层的增益参数覆盖（背景层用：独立于全局 HDR 设置——调背景不牵动
 * 文字/樱花/音频层）。未提供的字段回落到 store 的全局值。
 */
export interface HDRCanvasParams {
    /** 强度 %（100 = 1x，与 hdrIntensityToMultiplier 同一换算） */
    intensity?: number;
    /** 增益膝点 %（50-95）；被 kneeOverride（每图自适应）覆盖 */
    knee?: number;
    /** 增益图模式（false = 均匀倍率 v2） */
    gainMapMode?: boolean;
    /** 大亮区限幅 */
    areaCap?: boolean;
    /** 峰值去饱和 %（0-100） */
    desat?: number;
    /** 指数肩部 */
    shoulder?: boolean;
    /** 输出抖动（抑制增益放大 8-bit 量化台阶的可见色带，默认关） */
    dither?: boolean;
    /** 增益平滑：膝点由局部均值驱动（抑制逐像素噪声调制出的颗粒，默认关） */
    gainSmooth?: boolean;
}

/**
 * 增益参数快照（store + 每层覆盖 → shader uniform；任何读取失败回退 v2 均匀倍率语义）
 * 布局与 WGSL struct U 一致：[size.x, size.y, mult, mode, kneeLow, kneeHigh,
 * areaCapOn, desat, shoulderOn, dither, smoothOn, 0]
 * （导出供单测锁定槽位顺序——曾因字段追加后 buffer 尺寸没跟上导致 WebGPU 校验失败）
 */
export function uniformArray(
    width: number,
    height: number,
    bypass = false,
    kneeOverride?: number | null,
    params?: HDRCanvasParams | null
): Float32Array {
    if (bypass) {
        // SDR 对照：mode=0（均匀路径）+ mult=1 ⇒ 输出与源逐像素一致。
        // 调试器用它做肉眼 A/B：切开关看画面变不变，区分「管线没输出」与
        // 「合成器把 >1 钳回 SDR」。
        return new Float32Array([width, height, 1, 0, 0.8, 1.0, 0, 0, 0, 0, 0, 0]);
    }
    let intensity = 150;
    let mode = 0;
    let areaCapOn = 0;
    let desat = 0;
    let shoulderOn = 0;
    let kneeLow = 0.8;
    let dither = 0;
    let smoothOn = 0;
    try {
        const config = useConfigStore();
        if (typeof config.hdr_intensity === 'number') intensity = config.hdr_intensity;
        mode = config.hdr_gain_mode === 'uniform' ? 0 : 1;
        areaCapOn = config.hdr_area_cap === true ? 1 : 0;
        shoulderOn = config.hdr_shoulder === true ? 1 : 0;
        const d = typeof config.hdr_desat === 'number' ? config.hdr_desat : 25;
        desat = Math.min(1, Math.max(0, d / 100));
        // 膝点（%）：默认 80。越低 → 越多的高光/亮部参与提亮（体感越明显）。
        // 0.8 在普通照片上只有 ~0.02% 像素产生可见变化（实测扫描），所以开放可调。
        if (typeof config.hdr_knee === 'number' && Number.isFinite(config.hdr_knee)) {
            kneeLow = Math.min(0.95, Math.max(0.5, config.hdr_knee / 100));
        }
    } catch {
        /* store 不可用时按 v2 均匀倍率渲染 */
    }
    // 每层覆盖（背景层：独立强度/膝点/抖动/平滑，不牵动全局设置）
    if (params) {
        if (typeof params.intensity === 'number' && Number.isFinite(params.intensity)) {
            intensity = params.intensity;
        }
        if (typeof params.knee === 'number' && Number.isFinite(params.knee)) {
            kneeLow = Math.min(0.95, Math.max(0.5, params.knee / 100));
        }
        if (params.gainMapMode !== undefined) mode = params.gainMapMode ? 1 : 0;
        if (params.areaCap !== undefined) areaCapOn = params.areaCap ? 1 : 0;
        if (typeof params.desat === 'number' && Number.isFinite(params.desat)) {
            desat = Math.min(1, Math.max(0, params.desat / 100));
        }
        if (params.shoulder !== undefined) shoulderOn = params.shoulder ? 1 : 0;
        if (params.dither !== undefined) dither = params.dither ? 1 : 0;
        if (params.gainSmooth !== undefined) smoothOn = params.gainSmooth ? 1 : 0;
    }
    if (kneeOverride != null && Number.isFinite(kneeOverride)) {
        // 每图自适应膝点覆盖（背景层按合成结果采样；手动膝点在此模式下不生效）
        kneeLow = Math.min(0.95, Math.max(0.5, kneeOverride));
    }
    return new Float32Array([
        width,
        height,
        hdrIntensityToMultiplier(intensity),
        mode,
        kneeLow,
        Math.min(1, kneeLow + 0.2),
        areaCapOn,
        desat,
        shoulderOn,
        dither,
        smoothOn,
        0,
    ]);
}

const layers = new Map<string, Layer>();

/** 注册了但尚未激活成功的层（HDR 后开/画布暂不可达等），状态变化时统一重试 */
const pending = new Map<string, { source: HTMLCanvasElement; placement?: HDRCanvasPlacement }>();

/** 调试器「SDR 对照」中的层：输出与源一致（uniform mode=0 + mult=1） */
const bypassKeys = new Set<string>();

/** 每层最近一次网关判定/异常原因（调试面板展示；dist 里 devLog 浮层不存在） */
const gateReasons = new Map<string, string>();

/** 记录并转发到 dev 浮层 */
function noteGate(key: string, message: string): void {
    gateReasons.set(key, message);
    devLog(`${key}: ${message}`);
}

/** 调试器「SDR 对照」切换：立即重渲一帧（uniform 变化由 paramsChanged 捕获） */
export function setHDRCanvasBypass(key: string, on: boolean): void {
    if (on) bypassKeys.add(key);
    else bypassKeys.delete(key);
    tickHDRCanvas(key);
}

/** 设置每图自适应膝点覆盖（null = 恢复 store 的手动膝点）。只写状态，由调用方
 * 的下一次 tick 带上——背景镜像在合成后的同一次 tick 里应用，避免重复上传。 */
export function setHDRCanvasKneeOverride(key: string, knee: number | null): void {
    const layer = layers.get(key);
    if (!layer) return;
    layer.kneeOverride = knee;
}

/** 每层参数覆盖的登记表：层还没激活（pending）时也要记住，激活后立即生效 */
const layerParams = new Map<string, HDRCanvasParams>();

/** 设置每层增益参数覆盖（null = 恢复全局设置）。传入后由该层下一次 tick 带上；
 * 层尚未激活时登记，ensureHDRCanvas 创建层时自动应用。 */
export function setHDRCanvasParams(key: string, params: HDRCanvasParams | null): void {
    if (params) layerParams.set(key, params);
    else layerParams.delete(key);
    const layer = layers.get(key);
    if (layer) layer.params = params;
}

let device: GPUDeviceLike | null = null;
let pipeline: GPUPipelineLike | null = null;
let sampler: unknown = null;
/** 共享初始化的单飞 Promise：并发激活（调用方重试 + retryHDRCanvasLayers）必须
 * 复用同一个设备，否则一次 await 期间另一个调用会再 requestDevice()，输的设备
 * 创建的 buffer/texture 被赢的设备使用 → 一串
 * 「X is associated with [Device], and cannot be used with [Device]」。 */
let sharedInit: Promise<boolean> | null = null;

/** 设备/管线惰性初始化（共享单例；失败返回 false 并允许下次重试） */
function ensureShared(): Promise<boolean> {
    if (device && pipeline) return Promise.resolve(true);
    if (!sharedInit) {
        sharedInit = initShared().finally(() => {
            sharedInit = null; // 成功后走上面短路；失败则允许下次重试
        });
    }
    return sharedInit;
}

async function initShared(): Promise<boolean> {
    const nextDevice = await requestWebGPUDevice();
    if (!nextDevice) return false;
    const module = nextDevice.createShaderModule({ code: WGSL });
    const nextPipeline = nextDevice.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
    });
    const nextSampler = nextDevice.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    // 全部就绪后才写共享变量：避免「device 已写、pipeline 未写」的半初始化窗口
    // 又触发第二次 requestDevice
    device = nextDevice;
    pipeline = nextPipeline;
    sampler = nextSampler;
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
        uniformArray(width, height, false, layer.kneeOverride, layer.params)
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
    placement?: HDRCanvasPlacement
): Promise<boolean> {
    const existing = layers.get(key);
    if (existing) return true;
    pending.set(key, { source, placement });
    // 全程包在 try 内：任何一步（含 store 读取、设备/管线创建）抛错都不得向调用方
    // reject——调用方多为「每轮调用 + void」的循环，未处理 rejection 会打断其重试
    try {
        const config = useConfigStore();
        if (config.hdr_enabled !== true || !detectHDRSupport()) {
            noteGate(key, `gate hdr_enabled=${config.hdr_enabled} detect=${detectHDRSupport()}`);
            return false;
        }
        if (!(await detectWebGPUHDRSupport())) {
            noteGate(key, 'gate WebGPU 探测未通过');
            return false;
        }
        // await 期间可能已有并发调用（pending 重试与调用方重试可能同时在飞）完成
        // 激活 → 复查：否则会挂出第二块画布，layers.set 覆盖后旧的成为孤儿 DOM 节点
        if (layers.get(key)) return true;
        // 离屏源（skipStyleSync）不要求连接 DOM——它只是像素供给方，显示画布由 placement 挂载
        const needsAttach = placement?.skipStyleSync !== true;
        if ((needsAttach && !source.isConnected) || source.width === 0 || source.height === 0) {
            noteGate(
                key,
                `gate source attached=${source.isConnected} ${source.width}x${source.height}`
            );
            return false;
        }
        if (!(await ensureShared())) {
            noteGate(key, 'device/pipeline 初始化失败');
            return false;
        }
        if (layers.get(key)) return true;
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
            // 64B ≥ WGSL struct U 的 minBindingSize：12 个字段 = 52B，uniform
            // 地址空间按 8 对齐取整到 56（48 会触发 CreateBindGroup 校验失败）
            uniformBuffer: device!.createBuffer({ size: 64, usage: BUFFER_USAGE }),
            bindGroup: null,
            texWidth: 0,
            texHeight: 0,
            lastCssText: '',
            noStyleSync: placement?.skipStyleSync === true,
            placement,
            lastUniform: null,
            kneeOverride: null,
            params: layerParams.get(key) ?? null,
        };
        layers.set(key, layer);
        if (!layer.noStyleSync) syncStyle(layer);
        const ctx = canvas.getContext('webgpu') as GPULayerContext | null;
        if (!ctx) throw new Error('getContext(webgpu) 为空');
        layer.ctx = ctx;
        recreateTexture(layer, source.width, source.height);
        if (placement?.mount) {
            placement.mount(canvas);
        } else {
            source.insertAdjacentElement('afterend', canvas);
        }
        configureLayer(layer);
        // 显示层接管显示：隐藏源避免同一内容双绘（渲染循环照常跑，
        // copyExternalImageToTexture 读的是 drawing buffer 不受影响）
        if (!layer.noStyleSync) setSourceHidden(layer, true);
        pending.delete(key);
        noteGate(key, `已激活 ${source.width}x${source.height}`);
        debugLogger.info(`[HDR] canvas 显示层已激活: ${key}`);
        return true;
    } catch (e) {
        noteGate(key, `初始化异常 ${e instanceof Error ? e.message : String(e)}`);
        debugLogger.warn(`[HDR] canvas 显示层初始化失败: ${key}`, e);
        destroyLayer(key);
        return false;
    }
}

/**
 * 单层每帧同步 + 拷贝 + 渲染（未激活/源不可达时 no-op）。
 * dirty=false 时跳过纹理拷贝与渲染提交——静态源（如背景图）无需每帧重传，
 * WebGPU 画布保留上一帧内容；有变化的帧再传 true。
 */
export function tickHDRCanvas(key: string, dirty = true): void {
    const layer = layers.get(key);
    if (!layer || !device) return;
    const src = layer.source;
    // 离屏源（noStyleSync）不需要连接 DOM——跳帧的前置计算在下方 paramsChanged 之后
    if (!src.isConnected && !layer.noStyleSync) return;
    if (src.width === 0 || src.height === 0) return;

    // 静态源跳帧后，增益参数变化（强度/算法选项）仍需触发一次重渲
    const nextUniform = uniformArray(
        src.width,
        src.height,
        bypassKeys.has(key),
        layer.kneeOverride,
        layer.params
    );
    const prev = layer.lastUniform;
    const paramsChanged =
        !prev || prev.length !== nextUniform.length || nextUniform.some((v, i) => prev[i] !== v);
    if (!dirty && !paramsChanged) return;
    layer.lastUniform = nextUniform;

    // 源样式/宿主变化（天气面板模式切换会改 cssText 并移动宿主）；
    // 离屏源（noStyleSync）的显示画布由 placement 自行挂载，跳过这些同步
    if (!layer.noStyleSync && src.style.cssText !== layer.lastCssText) syncStyle(layer);
    if (
        !layer.noStyleSync &&
        layer.canvas.parentElement !== src.parentElement &&
        src.parentElement
    ) {
        src.parentElement.insertBefore(layer.canvas, src.nextSibling);
    }
    if (src.width !== layer.texWidth || src.height !== layer.texHeight) {
        layer.canvas.width = src.width;
        layer.canvas.height = src.height;
        recreateTexture(layer, src.width, src.height);
        configureLayer(layer);
    } else {
        // 增益参数同步（上面 paramsChanged 已判定需要时才会走到这里）
        device.queue.writeBuffer(layer.uniformBuffer, 0, nextUniform);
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
        noteGate(key, `单帧失败已停用 ${e instanceof Error ? e.message : String(e)}`);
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
    for (const [key, entry] of Array.from(pending)) {
        void ensureHDRCanvas(key, entry.source, entry.placement);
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
        if (layer) pending.set(key, { source: layer.source, placement: layer.placement });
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
    /** 调试器 SDR 对照中 */
    bypass: boolean;
    /** 最近一次网关判定/异常原因（待激活时就是「为什么没激活」） */
    reason: string;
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
            bypass: bypassKeys.has(key),
            reason: gateReasons.get(key) ?? '',
        });
    }
    for (const [key, entry] of pending) {
        if (!layers.has(key)) {
            list.push({
                key,
                active: false,
                sourceSize: `${entry.source.width}x${entry.source.height}`,
                bypass: bypassKeys.has(key),
                reason: gateReasons.get(key) ?? '等待激活重试',
            });
        }
    }
    return { layers: list, pendingCount: pending.size };
}
