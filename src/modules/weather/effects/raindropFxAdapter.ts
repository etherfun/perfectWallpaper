/**
 * raindrop-fx 适配器 —— 用第三方 WebGL2 库（MIT）渲染"窗上雨滴"前台层
 *
 * 透明化原理：raindrop-fx 的 compose 着色器本就输出 alpha=水珠 mask
 * （水珠外全透明），但其 render() 每帧先 clear(黑) 再由 drawBackground
 * 铺一层不透明模糊背景，导致画布不透明。这里打透明化补丁：clear 改为
 * 全透明清屏、drawBackground 置空——画布上只剩水珠层（含折射采样），
 * 文字与壁纸可透过未覆盖区域。雾气（mist）只在 drawBackground 里可见，
 * 补丁置空后无视觉效果，统一关闭。
 *
 * 层叠：panel 模式画布在宿主内 z=2（文字之上）；fullscreen 模式 fixed
 * z=997（所有组件之上）。无 WebGL2 / 初始化失败时不渲染窗上水珠层
 * （其余天气特效不受影响），失败原因可通过 getRaindropFxFailureReason
 * 与 window.__raindropFxProbe 诊断。
 */

import { WINDOW_RAIN } from './fxConfig';
import type { FxCanvasMode } from './types';
/* global WebGL2RenderingContext, TexImageSource */

interface RaindropFxParams {
    /** 雨/雨夹雪场景（true=应显示窗上水珠层） */
    active: boolean;
    mode: FxCanvasMode;
    host: HTMLElement | null;
    /** 密度系数 0.2~10 */
    density: number;
    /** 水汽强度 0~1（0=关闭；驱动轻微扭曲与雾层） */
    mist: number;
}

interface RaindropSimulatorLike {
    raindrops: Array<{
        pos: { x: number; y: number };
        velocity: { x: number; y: number };
        size: { x: number; y: number };
        mass: number;
        destroied: boolean;
    }>;
    options: Record<string, unknown>;
    resize(): void;
}

type RaindropFxInstance = {
    options: Record<string, unknown> & {
        width: number;
        height: number;
        spawnLimit: number;
        dropletsPerSeconds: number;
        spawnInterval: [number, number];
        spawnSize: [number, number];
        mist: boolean;
    };
    /** RaindropRenderer（外层渲染器），drawBackground 私有方法在此遮蔽 */
    renderer: {
        drawBackground?: () => void;
        /** ZograRenderer 实例，clear 私有方法在其上遮蔽 */
        renderer?: {
            gl?: WebGL2RenderingContext;
            clear?: (color?: unknown) => void;
        };
    };
    /** 模拟器（公开字段），resize 网格重建需要 */
    simulator?: RaindropSimulatorLike;
    start(): Promise<void>;
    stop(): void;
    resize(width: number, height: number): void;
    setBackground(background: unknown): Promise<void>;
};

type RaindropFxCtor = new (options: Record<string, unknown> & { canvas: HTMLCanvasElement }) => RaindropFxInstance;

const GL_CANVAS_STYLE: Record<FxCanvasMode, string> = {
    panel: 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;',
    fullscreen: 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:997;',
};

/** 调试日志（浏览器端可通过 window.__fxlog 查看） */
const fxLog: string[] = [];
function fxlog(msg: string): void {
    fxLog.push(msg);
    if (fxLog.length > 50) fxLog.shift();
}
if (typeof window !== 'undefined') {
    (window as unknown as Record<string, unknown>).__fxlog = fxLog;
}

const state = {
    canvas: null as HTMLCanvasElement | null,
    gl: null as RaindropFxInstance | null,
    /** GL 渲染循环是否已成功启动（start() resolve 后才置位） */
    started: false,
    /** GL 彻底不可用（无 WebGL2 / 初始化或启动失败），此后不再尝试 */
    failed: false,
    lastError: null as string | null,
    loading: false,
    active: false,
    mode: 'panel' as FxCanvasMode,
    host: null as HTMLElement | null,
    density: 1,
    /** 水汽强度 0~1 */
    mist: 0,
    bgSource: null as TexImageSource | null,
    bgDirty: false,
};

function markFailed(context: string, error: unknown): void {
    state.failed = true;
    state.lastError = error instanceof Error ? `${context}: ${error.message}` : `${context}: ${String(error)}`;
    state.started = false;
    fxlog(`FAILED ${state.lastError}`);
}

/** GL 画布目标尺寸：panel=宿主尺寸，fullscreen=窗口尺寸（宿主不可测时回退窗口） */
function targetSize(): { w: number; h: number } {
    const w = state.mode === 'panel' && state.host ? state.host.clientWidth : window.innerWidth;
    const h = state.mode === 'panel' && state.host ? state.host.clientHeight : window.innerHeight;
    if (w > 0 && h > 0) return { w, h };
    return { w: window.innerWidth, h: window.innerHeight };
}

/**
 * spawnSize 按宿主高度缩放：水珠渲染宽 ≈ 1.5×size。
 * 库默认 [60,100]（≈90~150px）适合整窗；小面板（如 131px 高）等比缩小，
 * 高度回到 ~720px 时即还原库默认。
 */
function spawnSizeFor(height: number): [number, number] {
    const min = Math.round(Math.min(WINDOW_RAIN.spawnSizeMax[0], Math.max(WINDOW_RAIN.spawnSizeMin[0], height * WINDOW_RAIN.spawnSizeFactorMin)));
    const max = Math.round(Math.min(WINDOW_RAIN.spawnSizeMax[1], Math.max(WINDOW_RAIN.spawnSizeMin[1], height * WINDOW_RAIN.spawnSizeFactorMax)));
    return [min, Math.max(min, max)];
}

/** 重力按宿主高度缩放（下限 0.35）：小面板上水珠滑落速度与整窗观感一致 */
function gravityFor(height: number): number {
    const scale = Math.max(WINDOW_RAIN.gravityScaleMin, Math.min(1, height / WINDOW_RAIN.gravityRefHeight));
    return Math.round(WINDOW_RAIN.gravity * scale);
}

/** 画布面积占参考面积（1280×720）的比例，钳制 [0.05,1]：小面板按比例缩减生成量 */
function areaRatio(): number {
    const { w, h } = targetSize();
    const ref = WINDOW_RAIN.areaRefWidth * WINDOW_RAIN.areaRefHeight;
    return Math.max(0.05, Math.min(1, (w * h) / ref));
}

/**
 * GL 层当前是否应运行：雨/雨夹雪场景 + 已有背景纹理（折射采样必需）+ 未失败。
 * 面板与全屏两种模式均可用（compose 的 alpha=水珠 mask，水珠外透明不遮文字）。
 */
function glWanted(): boolean {
    return state.active && state.bgSource !== null && !state.failed;
}

/** 清扫大水珠尺寸：按宿主高度缩放（渲染宽≈1.5×size），钳制到区间 */
function cleanerSizeFor(height: number): [number, number] {
    const min = Math.round(Math.min(WINDOW_RAIN.cleanerClampMax * 0.6, Math.max(WINDOW_RAIN.cleanerClampMin, height * WINDOW_RAIN.cleanerFactorMin)));
    const max = Math.round(Math.min(WINDOW_RAIN.cleanerClampMax, Math.max(WINDOW_RAIN.cleanerClampMin, height * WINDOW_RAIN.cleanerFactorMax)));
    return [min, Math.max(min, max)];
}

/** 当前密度/面积/模式下的生成类参数（ctor 与运行时 applyOptions 共用，保证一致） */
function currentSpawnOptions(): {
    spawnLimit: number;
    dropletsPerSeconds: number;
    spawnInterval: [number, number];
    spawnSize: [number, number];
    dropletSize: [number, number];
    gravity: number;
    cleanerInterval: [number, number];
    cleanerSize: [number, number];
} {
    const d = state.density;
    const h = targetSize().h;
    const area = areaRatio();
    // 同屏水珠上限（含拖尾小珠）
    const spawnLimit = WINDOW_RAIN.spawnLimit;
    // 凝结水珠按面积^指数缩减（小面积上饱和更快）
    const dropletsPerSeconds = Math.round(
        Math.min(
            600,
            WINDOW_RAIN.dropletsPerSecondsBase *
                d *
                Math.max(0.1, Math.pow(area, WINDOW_RAIN.condensationAreaExponent))
        )
    );
    const intervalFactor = state.mode === 'panel' ? WINDOW_RAIN.panelSpawnIntervalFactor : 1;
    const spawnInterval: [number, number] = [
        Math.max(0.08, (WINDOW_RAIN.spawnIntervalBase[0] * intervalFactor) / d),
        Math.max(0.2, (WINDOW_RAIN.spawnIntervalBase[1] * intervalFactor) / d),
    ];
    // 凝结小珠颗粒按宿主高度等比变细（下限 0.35）
    const grain = Math.max(WINDOW_RAIN.condensationSizeScaleMin, Math.min(1, h / WINDOW_RAIN.gravityRefHeight));
    const dropletSize: [number, number] = [10 * grain, 30 * grain];
    return {
        spawnLimit,
        dropletsPerSeconds,
        spawnInterval,
        spawnSize: spawnSizeFor(h),
        dropletSize,
        gravity: gravityFor(h),
        cleanerInterval: [WINDOW_RAIN.cleanerInterval[0], WINDOW_RAIN.cleanerInterval[1]],
        cleanerSize: cleanerSizeFor(h),
    };
}

/** 滑条% → 雾层 alpha：全屏模式可开到接近全雾（demo 观感），面板保持文字可读的保守强度 */
function mistStrength(): number {
    const fullscreen = state.mode === 'fullscreen';
    const scale = fullscreen ? WINDOW_RAIN.mistStrengthScaleFullscreen : WINDOW_RAIN.mistStrengthScale;
    const max = fullscreen ? WINDOW_RAIN.mistStrengthMaxFullscreen : WINDOW_RAIN.mistStrengthMax;
    return Math.min(max, state.mist * scale);
}

function applyOptions(): void {
    const gl = state.gl;
    if (!gl) return;
    Object.assign(gl.options, currentSpawnOptions());
    // 水汽层：强度>0 时启用累积，并在合成着色器里驱动轻微扭曲与雾层
    gl.options.mist = state.mist > 0;
    gl.options.mistStrength = mistStrength();
    gl.options.mistTime = WINDOW_RAIN.mistTime;
}

function startGl(): void {
    const gl = state.gl;
    if (!gl || state.started) return;
    fxlog('gl start...');
    gl.start()
        .then(() => {
            state.started = true;
            fxlog('gl start ok');
        })
        .catch(error => {
            markFailed('gl start', error);
            if (state.canvas) state.canvas.style.display = 'none';
        });
}

function stopGl(): void {
    if (!state.gl || !state.started) return;
    state.gl.stop();
    state.started = false;
}

/** 按模式定位画布（panel=宿主内前景 / fullscreen=全屏前景）并同步尺寸 */
function applyCanvasTarget(): void {
    const c = state.canvas;
    if (!c) return;
    if (state.mode === 'panel' && state.host) {
        c.style.cssText = GL_CANVAS_STYLE.panel;
        // 面板模式水珠半透明，避免亮色折射斑块遮挡文字
        c.style.opacity = String(WINDOW_RAIN.panelCanvasOpacity);
        if (c.parentElement !== state.host) state.host.appendChild(c);
    } else {
        c.style.cssText = GL_CANVAS_STYLE.fullscreen;
        c.style.opacity = '1';
        if (c.parentElement !== document.body) document.body.appendChild(c);
    }
    const { w, h } = targetSize();
    if (w > 0 && h > 0) {
        state.gl?.resize(w, h);
    }
}

/**
 * 透明化补丁：raindrop-fx 的 compose 着色器已输出 alpha=水珠 mask，
 * 但 render() 每帧先 clear(黑) 再 drawBackground() 铺不透明模糊背景，
 * 导致画布不透明。这里把 clear 替换为全透明清屏、drawBackground 置空
 * （实例属性遮蔽原型方法）——画布只剩水珠层，文字与壁纸可透过未覆盖区域。
 */
function applyTransparencyPatch(gl: RaindropFxInstance): void {
    // 结构：fx.renderer = RaindropRenderer；fx.renderer.renderer = ZograRenderer（其 .gl 为 WebGL2 上下文）
    const zr = gl.renderer?.renderer;
    const glc = zr?.gl;
    if (zr) {
        zr.clear = function () {
            if (!glc) return;
            glc.clearColor(0, 0, 0, 0);
            glc.clear(glc.COLOR_BUFFER_BIT);
        };
    }
    // drawBackground 里含 mist 合成与不透明背景 blit，均与透明层设计冲突
    if (gl.renderer) {
        (gl.renderer as { drawBackground?: () => void }).drawBackground = function () {};
    }
}

async function ensureInstance(): Promise<RaindropFxInstance | null> {
    if (state.gl) return state.gl;
    if (state.failed || state.loading) return null;
    if (typeof document === 'undefined') return null;
    state.loading = true;
    try {
        // WebGL2 可用性检查（WE CEF 与现代浏览器均支持）
        const probe = document.createElement('canvas');
        if (!probe.getContext('webgl2')) {
            state.failed = true;
            state.lastError = 'WebGL2 unavailable';
            return null;
        }
        fxlog('probe webgl2...');
        const canvas = document.createElement('canvas');
        canvas.id = 'weather-fx-gl';
        state.canvas = canvas;
        applyCanvasTarget();
        const { w, h } = targetSize();
        const mod = await import('./raindropfx');
        const RaindropFX = (mod.default ?? mod) as unknown as RaindropFxCtor;
        const gl = new RaindropFX({
            canvas,
            width: w,
            height: h,
            ...currentSpawnOptions(),
            backgroundBlurSteps: WINDOW_RAIN.backgroundBlurSteps,
            mist: state.mist > 0,
            mistStrength: mistStrength(),
            mistTime: WINDOW_RAIN.mistTime,
            eraseVelocityMin: WINDOW_RAIN.eraseVelocityMin,
            trailErase: WINDOW_RAIN.trailErase,
            mistWipeDepth: WINDOW_RAIN.mistWipeDepth,
            condensationFadeRate: WINDOW_RAIN.condensationFadeRate,
            colliderSize: WINDOW_RAIN.colliderSize,
            slipRate: WINDOW_RAIN.slipRate,
            slideMinSize: WINDOW_RAIN.slideMinSize,
            slideAbsorbRate: WINDOW_RAIN.slideAbsorbRate,
        });
        state.gl = gl;
        applyTransparencyPatch(gl);
        if (state.bgSource) {
            // 背景（TexImageSource）路径同步完成，随后 resize 不会碰空纹理
            await gl.setBackground(state.bgSource);
        }
        // 注意：resize 会重建碰撞网格（vendor 补丁），但必须在背景加载后调用
        // （renderer.resize 里会读 originalBackground.size）
        gl.resize(w, h);
        return gl;
    } catch (error) {
        markFailed('init', error);
        state.canvas?.remove();
        state.canvas = null;
        state.gl = null;
        state.started = false;
        return null;
    } finally {
        state.loading = false;
    }
}

/** 更新 raindrop-fx 状态（懒初始化 + 启停 + 定位/尺寸/密度） */
export function updateRaindropFx(p: RaindropFxParams): void {
    fxlog(`update active=${p.active} mode=${p.mode} density=${p.density}`);
    const modeChanged = state.mode !== p.mode;
    state.active = p.active;
    state.mode = p.mode;
    state.host = p.host;
    state.density = Math.max(0.2, Math.min(10, p.density));
    state.mist = Math.max(0, Math.min(1, p.mist ?? 0));
    applyOptions();

    fxlog(`glWanted=${glWanted()}`);
    if (!glWanted()) {
        stopGl();
        if (state.canvas) state.canvas.style.display = 'none';
        return;
    }
    if (state.canvas) state.canvas.style.display = 'block';
    void ensureInstance()
        .then(gl => {
            fxlog(`ensureInstance -> ${gl ? 'ok' : 'null'}`);
            if (!glWanted()) {
                stopGl();
                return;
            }
            if (gl && state.bgDirty && state.bgSource) {
                void gl.setBackground(state.bgSource).catch(err => fxlog(`setBackground: ${String(err)}`));
                state.bgDirty = false;
            }
            applyCanvasTarget();
            // 模式切换后宿主尺寸剧变，旧水珠位置/大小失配（如全屏水珠挤进小面板）
            if (gl && modeChanged && gl.simulator) {
                gl.simulator.raindrops.length = 0;
            }
            startGl();
        })
        .catch(error => markFailed('update chain', error));
}

/** 设置折射/雾气用的背景图（壁纸背景或预览渐变画布） */
export function setRaindropFxBackgroundImage(source: TexImageSource | null): void {
    state.bgSource = source;
    state.bgDirty = true;
    // 背景纹理就绪后 GL 层才允许启动（此前 glWanted 为 false）
    if (glWanted()) {
        void ensureInstance()
            .then(gl => {
                if (!gl) return;
                if (state.bgDirty && state.bgSource) {
                    void gl.setBackground(state.bgSource).catch(err => fxlog(`setBackground: ${String(err)}`));
                    state.bgDirty = false;
                }
                applyCanvasTarget();
                startGl();
            })
            .catch(error => markFailed('bg chain', error));
    }
}

/** 运行时合并渲染/模拟选项（refractBase、refractScale、raindropLightPos 等） */
export function setRaindropFxOptions(options: Record<string, unknown>): void {
    const gl = state.gl;
    if (!gl) return;
    Object.assign(gl.options, options);
}

/** 供预览/调试：GL 层渲染循环是否已成功启动 */
export function isRaindropFxGlActive(): boolean {
    return state.gl !== null && state.started;
}

/** 供预览/调试：GL 初始化失败原因（null=未失败） */
export function getRaindropFxFailureReason(): string | null {
    return state.failed ? state.lastError : null;
}

export interface RaindropFxSimulatorProbe {
    count: number;
    sliding: number;
    samples: Array<{ x: number; y: number; vy: number; sizeX: number; mass: number }>;
    options: {
        spawnInterval: unknown;
        spawnSize: unknown;
        slipRate: unknown;
        evaporate: unknown;
        gravity: unknown;
        motionInterval: unknown;
    };
    glError: number;
}

/**
 * 供预览/调试：模拟器内部状态快照（水珠数、正在滑落数、样本与关键参数）。
 * 浏览器控制台可直接调 window.__raindropFxProbe()。
 */
export function getRaindropFxSimulatorProbe(): RaindropFxSimulatorProbe | null {
    const gl = state.gl;
    if (!gl?.simulator) return null;
    const drops = gl.simulator.raindrops;
    const zr = gl.renderer?.renderer;
    const glError = zr?.gl ? zr.gl.getError() : -1;
    return {
        count: drops.length,
        sliding: drops.filter(d => d.velocity.y < -1).length,
        samples: drops.slice(0, 8).map(d => ({
            x: Math.round(d.pos.x),
            y: Math.round(d.pos.y),
            vy: Math.round(d.velocity.y),
            sizeX: Math.round(d.size.x),
            mass: Math.round(d.mass),
        })),
        options: {
            spawnInterval: gl.options.spawnInterval,
            spawnSize: gl.options.spawnSize,
            slipRate: gl.simulator.options.slipRate,
            evaporate: gl.simulator.options.evaporate,
            gravity: gl.simulator.options.gravity,
            motionInterval: gl.simulator.options.motionInterval,
        },
        glError,
    };
}

if (typeof window !== 'undefined') {
    (window as unknown as Record<string, unknown>).__raindropFxProbe = getRaindropFxSimulatorProbe;
    /** 调试钩子：隐藏窗口（RAF 节流）时手动泵帧验证用 */
    (window as unknown as Record<string, unknown>).__raindropFxInstance = () => state.gl;
    /** 调试钩子：当前 GL 实例 options（调参页实时读写） */
    (window as unknown as Record<string, unknown>).__raindropFxOptions = () =>
        state.gl ? (state.gl.options as Record<string, unknown>) : null;
    // 窗口尺寸变化：GL 画布随当前模式宿主自适应
    window.addEventListener('resize', () => {
        applyCanvasTarget();
    });
}

/** 供预览/调试：内部状态快照 */
export function getRaindropFxDebugState(): {
    active: boolean;
    mode: string;
    host: string | null;
    hasCanvas: boolean;
    hasGl: boolean;
    started: boolean;
    failed: boolean;
    lastError: string | null;
    loading: boolean;
    bgSourceNull: boolean;
} {
    return {
        active: state.active,
        mode: state.mode,
        host: state.host?.id ?? null,
        hasCanvas: state.canvas !== null,
        hasGl: state.gl !== null,
        started: state.started,
        failed: state.failed,
        lastError: state.lastError,
        loading: state.loading,
        bgSourceNull: state.bgSource === null,
    };
}
