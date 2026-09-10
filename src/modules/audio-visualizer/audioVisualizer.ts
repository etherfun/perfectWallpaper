/**
 * 音频可视化模块
 * 注册 Wallpaper Engine 音频监听器，将音频数据存储到 config.runtime
 * 并在音频数据到达时触发 PWCircle 和 PWLine 的绘制
 */

import { useConfigStore } from "@/stores/config";
import { useRuntimeStore } from '@/stores/runtime';

import { debugLogger } from '../../utils/logger';

const runtimeStore = useRuntimeStore();

// PWCircle 绘制函数

/** 预分配的缓冲区（避免每帧分配新数组） */
let _clampBuffer: number[] = [];
let _spatialBuffer: number[] = [];
/** 双声道原始数据 / 平滑输出缓冲（每帧原地更新，消费者同步读取） */
let _leftRaw: number[] = [];
let _rightRaw: number[] = [];
let _left: number[] = [];
let _right: number[] = [];
/** 上一帧的响应阶段输出（变化幅度 EMA 记忆，按声道独立，始终执行） */
let _respLeft: number[] | null = null;
let _respRight: number[] | null = null;
let _respLeftBuf: number[] = [];
let _respRightBuf: number[] = [];

/** WE 音频数组的单声道长度（128 = 64 左 + 64 右） */
const CHANNEL_BINS = 64;

/** 确保缓冲区大小匹配，必要时重新分配 */
function ensureBufferSize(buffer: number[], size: number): number[] {
    if (buffer.length !== size) {
        buffer.length = size;
    }
    return buffer;
}

/**
 * 限制音频值在合理范围内（原地操作）
 */
function clampAudioData(data: number[], output: number[]): number[] {
    for (let i = 0; i < data.length; i++) {
        const v = data[i] ?? 0;
        output[i] = v < 0 ? 0 : v > 1 ? 1 : v;
    }
    return output;
}

/**
 * 首尾接缝融合（原地操作）
 *
 * 圆环可视化中 index 0（低频，幅度大）与 index len-1（高频，幅度小）
 * 在闭合点相邻，直接相连会出现明显的高低差。本步骤把两端各 fade 个
 * 频段向公共均值 seamAvg 线性渐变，端点精确等于 seamAvg，
 * 保证闭合点两侧高度一致、无突跳。
 *
 * 无论平滑开关是否启用都执行（接缝问题是几何闭合固有的，与平滑无关）。
 * 导出仅供单元测试使用。
 */
export function blendSeam(data: number[]): number[] {
    const len = data.length;
    if (len < 8) return data;
    // 渐变区长度：约 1/16 频谱（128 → 8），限制在 [2, 16]
    const fade = Math.max(2, Math.min(16, len >> 4));
    let headSum = 0;
    let tailSum = 0;
    for (let i = 0; i < fade; i++) {
        headSum += data[i] ?? 0;
        tailSum += data[len - 1 - i] ?? 0;
    }
    // 公共基准：两端均值的平均，保证闭合点两侧高度一致
    const seamAvg = (headSum + tailSum) / (fade * 2);
    for (let i = 0; i < fade; i++) {
        // t=0 在最端点（完全取 seamAvg），向内线性衰减回原值
        const t = i / fade;
        const inv = 1 - t;
        data[i] = seamAvg * inv + (data[i] ?? 0) * t;
        const j = len - 1 - i;
        data[j] = seamAvg * inv + (data[j] ?? 0) * t;
    }
    return data;
}

/**
 * 对数组应用空间平滑（相邻频段平均）— 滑动窗口 O(len)，收敛为 O(128)
 */
function spatialSmooth(data: number[], windowSize: number, output: number[]): number[] {
    const half = Math.floor(windowSize / 2);
    const len = data.length;
    const count = half * 2 + 1;
    if (len === 0) return output;
    // 初始窗口和：[-half .. half]
    let sum = 0;
    for (let j = -half; j <= half; j++) sum += data[(((j % len) + len) % len)] ?? 0;
    for (let i = 0; i < len; i++) {
        output[i] = sum / count;
        // 滑动：移出 i-half，移入 i+half+1（循环索引）
        const outIdx = (((i - half) % len) + len) % len;
        const inIdx = (((i + half + 1) % len) + len) % len;
        sum += (data[inIdx] ?? 0) - (data[outIdx] ?? 0);
    }
    return output;
}

/**
 * 对数组应用时序平滑（指数移动平均）
 * 基于上一帧数据平滑过渡，避免突变
 */
function temporalSmooth(
    data: number[],
    prevData: number[] | null,
    smoothFactor: number,
    output: number[]
): number[] {
    if (!prevData || prevData.length !== data.length) {
        return data;
    }

    for (let i = 0; i < data.length; i++) {
        const prev = prevData[i] ?? 0;
        // 指数移动平均：new = old * factor + prev * (1 - factor)
        output[i] = (data[i] ?? 0) * smoothFactor + prev * (1 - smoothFactor);
    }
    return output;
}

/**
 * 帧间响应 + 增益（原地操作）
 *
 * 合并自 audioBar 的两个本地效果，现对所有可视化生效：
 *   - 变化幅度（audio_response）：EMA 响应率，值越大跟随越紧；
 *     滑条 -1..1：-1 最慢(0.01)、0 直通无缓动(1)、1 最快(1)；
 *     无论平滑开关是否启用都执行（对应原 audioBar lerp 行为），
 *     0 档直通时跳过 EMA 仅做增益，保证与原版 raw 一致无缓动
 *   - 音频增益（audio_gain）：乘法增益后 clamp 到 [0,1]，滑条 -1..1 映射为
 *     0.8..1.2 倍（默认 1 = 不修改），>1 时波形更早饱和（对应原"高度阈值"语义）
 */
export function applyResponseGain(
    data: number[],
    prevResp: number[] | null,
    setPrevResp: (d: number[]) => void,
    responseRate: number,
    gain: number,
    prevOut?: number[]
): void {
    const len = data.length;
    /** 记忆写入：提供 prevOut 时原地复制（零分配），否则退回 slice */
    const storePrev = (): void => {
        if (prevOut) {
            for (let i = 0; i < len; i++) {
                prevOut[i] = data[i] ?? 0;
            }
            setPrevResp(prevOut);
        } else {
            setPrevResp(data.slice());
        }
    };
    // 0 档直通：跳过 EMA，只做增益，避免相较原版的缓动
    if (responseRate >= 1 || responseRate <= 0 || isNaN(responseRate)) {
        for (let i = 0; i < len; i++) {
            const v = (data[i] ?? 0) * gain;
            data[i] = v < 0 ? 0 : v > 1 ? 1 : v;
        }
        storePrev();
        return;
    }
    const hasPrev = prevResp !== null && prevResp.length === len;
    for (let i = 0; i < len; i++) {
        const cur = data[i] ?? 0;
        const prev = hasPrev ? (prevResp![i] ?? 0) : cur;
        const v = (cur * responseRate + prev * (1 - responseRate)) * gain;
        data[i] = v < 0 ? 0 : v > 1 ? 1 : v;
    }
    storePrev();
}

/**
 * 平滑单个声道（64 bin）
 * 1. 限制值范围
 * 2. 首尾接缝融合（声道内低频↔高频闭合处过渡）
 * 3. 空间平滑（0..1 强度，迁移之前算法：包含自身的滑动窗口平均，对多突峰更平滑）
 *    0 无平滑，1 绝对平滑（完全取空间均值），中间线性插值
 *    时序完全由变化幅度控制，避免与波形平滑叠加缓动
 */
function smoothChannel(
    rawData: number[],
    output: number[],
    smoothFactor: number,
    spatialWindow: number
): void {
    const len = rawData.length;

    // Step 1: 限制范围
    ensureBufferSize(_clampBuffer, len);
    clampAudioData(rawData, _clampBuffer);

    // Step 2: 首尾接缝融合（始终执行，消除声道内低频/高频端的高低差）
    blendSeam(_clampBuffer);

    // 未启用平滑：直接输出
    if (!config.audio_smooth_enabled) {
        for (let i = 0; i < len; i++) output[i] = _clampBuffer[i] ?? 0;
        return;
    }

    // 平滑强度 0..1：0 无平滑，1 绝对平滑（迁移之前算法，包含自身，对多突峰更佳）
    if (isNaN(smoothFactor) || smoothFactor <= 0) {
        for (let i = 0; i < len; i++) output[i] = _clampBuffer[i] ?? 0;
        return;
    }
    const factor = Math.max(0, Math.min(1, smoothFactor));

    // Step 3: 空间平滑（64 bin 循环索引，首尾天然相邻，包含自身，之前算法对多突峰更平滑）
    ensureBufferSize(_spatialBuffer, len);
    spatialSmooth(_clampBuffer, spatialWindow, _spatialBuffer);

    if (factor >= 1) {
        for (let i = 0; i < len; i++) output[i] = _spatialBuffer[i] ?? 0;
        return;
    }
    // 0<factor<1：在原值与空间均值间插值，保留多突峰细节但消除锯齿
    for (let i = 0; i < len; i++) {
        const orig = _clampBuffer[i] ?? 0;
        const avg = _spatialBuffer[i] ?? 0;
        output[i] = orig * (1 - factor) + avg * factor;
    }
}

/**
 * 平滑音频数据（双声道）
 *
 * WE 音频数组布局：0..63 = 左声道、64..127 = 右声道。
 * 拆分为两条独立声道分别做 clamp / 接缝融合 / 空间平滑 / 时序平滑，
 * 各消费者（圆环左右半圆、直线、音频条等）可自由拼接或混合。
 */
function smoothAudioData(
    rawData: number[]
): { left: number[]; right: number[] } {
    // 预分配缓冲区原地更新：替代每帧的 2 次 slice + 2 次 new Array + 2 次 prev slice
    const leftLen = Math.min(CHANNEL_BINS, rawData.length);
    const rightLen = Math.min(CHANNEL_BINS, Math.max(0, rawData.length - CHANNEL_BINS));
    ensureBufferSize(_leftRaw, leftLen);
    ensureBufferSize(_rightRaw, rightLen);
    for (let i = 0; i < leftLen; i++) {
        _leftRaw[i] = rawData[i] ?? 0;
    }
    for (let j = 0; j < rightLen; j++) {
        _rightRaw[j] = rawData[CHANNEL_BINS + j] ?? 0;
    }

    const smoothFactor = config.audio_smooth_factor as number; // 0..1 直接使用
    const spatialWindow = config.audio_spatial_window as number;

    ensureBufferSize(_left, leftLen);
    ensureBufferSize(_right, rightLen);

    smoothChannel(_leftRaw, _left, smoothFactor, spatialWindow);
    smoothChannel(_rightRaw, _right, smoothFactor, spatialWindow);

    // Step 5/6：帧间响应 + 增益（合并自 audioBar，始终执行，按声道独立记忆）
    // 时序完全由变化幅度控制，与波形平滑（纯空间）解耦，避免叠加缓动
    const responseRate = config.audio_response ?? 1;
    const gain = config.audio_gain ?? 1;
    if (responseRate >= 1) {
        _respLeft = null;
        _respRight = null;
    }
    ensureBufferSize(_respLeftBuf, leftLen);
    ensureBufferSize(_respRightBuf, rightLen);
    applyResponseGain(_left, _respLeft, d => {
        _respLeft = d;
    }, responseRate, gain, _respLeftBuf);
    applyResponseGain(_right, _respRight, d => {
        _respRight = d;
    }, responseRate, gain, _respRightBuf);

    return { left: _left, right: _right };
}

/**
 * 验证音频数据有效性，确保没有 NaN 或无效值
 */
function validateAudioData(data: number[]): boolean {
    if (!data || data.length === 0) return false;
    for (const v of data) {
        if (isNaN(v) || !isFinite(v)) {
            return false;
        }
    }
    return true;
}

import { createPoint, setCan, style1, style2, style3 } from './circle/PWCircle';
import { PWLineCreatePoint, PWLineStyle1, PWLineStyle2, PWLineStyle3, setCTXLine } from './line/PWLine';
import { toMono } from './mono';

const config = useConfigStore();

const circleStyles = [style1, style2, style3] as const;
const lineStyles = [PWLineStyle1, PWLineStyle2, PWLineStyle3] as const;

// 缓存的 Canvas Context（避免每帧查询）
let _circleCtx: CanvasRenderingContext2D | null = null;
let _lineCtx: CanvasRenderingContext2D | null = null;

/**
 * 初始化 Canvas Context 缓存
 */
function initCanvasContexts(): void {
    const can = document.querySelector('#can') as HTMLCanvasElement | null;
    _circleCtx = can?.getContext('2d') ?? null;

    const canLine = document.querySelector('#CanLine') as HTMLCanvasElement | null;
    _lineCtx = canLine?.getContext('2d') ?? null;
}

/**
 * 清除画布
 */
function clearCanvases(): void {
    const wallpaper = runtimeStore.wallpaper as any;

    wallpaper?.audiovisualizer('clearCanvas');
    _lineCtx?.clearRect(0, 0, window.innerWidth, window.innerHeight);
    _circleCtx?.clearRect(0, 0, window.innerWidth, window.innerHeight);
}

/**
 * 渲染圆圈可视化（双声道）
 * 左声道 → 上半圆、右声道 → 下半圆，由 createPoint 内部处理
 */
function renderCircle(left: number[], right: number[]): void {
    const ctx = _circleCtx;
    const param = runtimeStore.param;

    if (!ctx || !param || !param.showCircle) return;

    setCan();
    createPoint(left, right);
    circleStyles[param.style - 1]?.();
}

/**
 * 渲染直线可视化（左右声道拼接为 128 bin mono）
 * 直线是水平布局，无声道语义；拼接保留全部频段分辨率，
 * 与旧单数组管线的输入完全一致
 */
function renderLine(left: number[], right: number[]): void {
    const ctx = _lineCtx;
    const param = runtimeStore.PWLineParam;

    if (!ctx || !param || !param.showLine) return;

    setCTXLine();
    PWLineCreatePoint(toMono(left, right));
    lineStyles[param.style - 1]?.();
}

/**
 * 音频数据监听回调
 * 仅负责将音频数据存储到 config.runtime
 * 由 Wallpaper Engine 调用，约30fps
 */
export function audioDataListener(audioData: number[]): void {
    // 验证原始数据有效性（平滑输出由 [0,1] 输入经线性运算得到，数学上保证有效）
    if (!validateAudioData(audioData)) {
        debugLogger.warn('[AudioVisual] Invalid audio data, skipping');
        return;
    }

    // 应用平滑处理（双声道独立 DSP），使波形更加连贯美观
    const { left, right } = smoothAudioData(audioData);

    // 存储处理后的双声道数据
    runtimeStore.playerInfo.audioLeft = left;
    runtimeStore.playerInfo.audioRight = right;

    // 触发渲染（渲染函数会自行判断当前模式）
    renderAudioVisualization();
}

/** 最近一次实际绘制过的可视化模式；0 表示当前无 Canvas 绘制 */
let lastRenderedModel = 0;

/**
 * 音频可视化渲染函数
 * 从 config.runtime 读取双声道数据并渲染到 Canvas
 */
export function renderAudioVisualization(): void {
    const left = runtimeStore.playerInfo.audioLeft;
    const right = runtimeStore.playerInfo.audioRight;
    if (!left?.length && !right?.length) {
        debugLogger.info('[AudioVisual] No audio data to render');
        return;
    }

    const model = config.visual_audio_model;
    if (model !== 1 && model !== 2 && model !== 3) {
        // 模式 0（关闭）/4（粒子）没有 Canvas 绘制：DSP 结果已写入 playerInfo
        // 供粒子/audioBar/RGB 等自行消费。原实现每个音频回调（约30fps）都会
        // 无条件 clearCanvases（全屏 clearRect×2 + 插件清屏），在关闭状态下
        // 纯属空转；改为仅在从绘制模式切出的第一次回调时清屏一次防残影。
        if (lastRenderedModel !== 0) {
            if (!_circleCtx) initCanvasContexts();
            clearCanvases();
            lastRenderedModel = 0;
        }
        return;
    }

    // 首次调用时初始化 Canvas Context
    if (!_circleCtx) {
        initCanvasContexts();
        debugLogger.info(
            `[AudioVisual] Canvas contexts initialized, circle: ${!!_circleCtx}, line: ${!!_lineCtx}`
        );
    }

    clearCanvases();
    lastRenderedModel = model;

    switch (model) {
        case 1:
            renderCircle(left, right);
            break;
        case 2:
            renderLine(left, right);
            break;
        case 3:
            // Alice 圆环为单数组接口：拼接为 128 bin mono（与原始布局一致）
            (runtimeStore.wallpaper as any)?.audiovisualizer(
                'drawCanvas',
                toMono(left, right)
            );
            break;
    }
}
