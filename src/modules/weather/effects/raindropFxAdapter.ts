/**
 * raindrop-fx 适配器 —— 用第三方 WebGL2 库（MIT）渲染"窗上雨滴"前台层
 *
 * 透明化原理：raindrop-fx 的 compose 着色器本就输出 alpha=水滴 mask
 * （水滴外全透明），但其 render() 每帧先 clear(黑) 再绘制整块背景导致
 * 画布不透明。这里打透明化补丁：clear 改为全透明清屏、drawBackground
 * 置空——画布上只剩水滴层（含折射采样），文字与壁纸可透过未覆盖区域。
 *
 * 层叠：panel 模式画布在宿主内 z=2（文字之上）；fullscreen 模式 fixed
 * z=997（所有组件之上）。无 WebGL2 / 初始化失败时回退内置 2D 水珠层。
 */

import { setWindowRainLegacyEnabled } from './systems/window';
import type { FxCanvasMode } from './types';
/* global WebGL2RenderingContext, TexImageSource */

interface RaindropFxParams {
    /** 雨/雨夹雪场景（true=应显示窗上水珠层） */
    active: boolean;
    mode: FxCanvasMode;
    host: HTMLElement | null;
    /** 密度系数 0.2~10 */
    density: number;
}

type RaindropFxInstance = {
    options: Record<string, unknown> & {
        width: number;
        height: number;
        spawnLimit: number;
        dropletsPerSeconds: number;
        spawnInterval: [number, number];
    };
    /** 内部渲染器（ZograRenderer 实例），用于透明化补丁 */
    renderer: {
        gl?: WebGL2RenderingContext;
        clear?: () => void;
        drawBackground?: () => void;
    };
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

const state = {
    canvas: null as HTMLCanvasElement | null,
    gl: null as RaindropFxInstance | null,
    /** GL 实例是否处于运行状态（防 start 重复调用） */
    started: false,
    /** GL 彻底不可用（无 WebGL2 / 初始化异常），此后始终走 2D 回退 */
    failed: false,
    loading: false,
    active: false,
    mode: 'panel' as FxCanvasMode,
    host: null as HTMLElement | null,
    density: 1,
    bgSource: null as TexImageSource | null,
    bgDirty: false,
};

/**
 * GL 层当前是否应运行：仅"全屏 + 雨/雨夹雪场景 + 已有背景纹理 + 未失败"。
 * 面板内模式 GL 会随微小水滴累积遮住面板文字，故 GL 仅用于全屏；
 * 面板内走 2D 透明水珠层。
 */
function glWanted(): boolean {
    return state.active && state.mode === 'fullscreen' && state.bgSource !== null && !state.failed;
}

function applyOptions(): void {
    const gl = state.gl;
    if (!gl) return;
    const d = state.density;
    gl.options.spawnLimit = Math.round(Math.min(2000, 400 * d));
    gl.options.dropletsPerSeconds = Math.round(Math.min(600, 50 * d));
    gl.options.spawnInterval = [
        Math.max(0.08, 1.2 / d),
        Math.max(0.2, 2.5 / d),
    ];
}

function startGl(): void {
    if (!state.gl || state.started) return;
    state.started = true;
    void state.gl.start();
}

function stopGl(): void {
    if (!state.started) return;
    state.gl?.stop();
    state.started = false;
}

/** 按模式定位画布（panel=宿主内前景 / fullscreen=全屏前景）并同步尺寸 */
function applyCanvasTarget(): void {
    const c = state.canvas;
    if (!c) return;
    if (state.mode === 'panel' && state.host) {
        c.style.cssText = GL_CANVAS_STYLE.panel;
        if (c.parentElement !== state.host) state.host.appendChild(c);
    } else {
        c.style.cssText = GL_CANVAS_STYLE.fullscreen;
        if (c.parentElement !== document.body) document.body.appendChild(c);
    }
    const w = state.mode === 'panel' && state.host ? state.host.clientWidth : window.innerWidth;
    const h = state.mode === 'panel' && state.host ? state.host.clientHeight : window.innerHeight;
    if (w > 0 && h > 0) {
        state.gl?.resize(w, h);
    }
}

/**
 * 透明化补丁：raindrop-fx 的 compose 着色器已输出 alpha=水滴 mask，
 * 但 render() 每帧先 clear(黑) 再绘制整块背景导致画布不透明。
 * 这里把 clear 替换为全透明清屏、drawBackground 置空——画布只剩水滴层，
 * 文字与壁纸可透过未覆盖区域。
 */
function applyTransparencyPatch(gl: RaindropFxInstance): void {
    // 结构：fx.renderer = RaindropRenderer；fx.renderer.renderer = ZograRenderer（其 .gl 为 WebGL2 上下文）
    const zr = (gl as unknown as { renderer?: { renderer?: { gl?: WebGL2RenderingContext; clear?: (color?: unknown) => void } } }).renderer?.renderer;
    if (!zr) return;
    const glc = zr.gl;
    // 清屏改为全透明（compose 着色器的 alpha=水滴 mask 负责最终透明度）
    zr.clear = function () {
        if (!glc) return;
        glc.clearColor(0, 0, 0, 0);
        glc.clear(glc.COLOR_BUFFER_BIT);
    };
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
            setWindowRainLegacyEnabled(true);
            return null;
        }
        const canvas = document.createElement('canvas');
        canvas.id = 'weather-fx-gl';
        state.canvas = canvas;
        const mod = (await import('raindrop-fx')) as unknown as { default?: RaindropFxCtor } & RaindropFxCtor;
        const Ctor: RaindropFxCtor = (mod.default ?? mod) as RaindropFxCtor;
        applyCanvasTarget();
        const { w, h } = { w: window.innerWidth, h: window.innerHeight };
        const gl = new Ctor({
            canvas,
            width: w,
            height: h,
            spawnLimit: Math.round(Math.min(2000, 400 * state.density)),
            dropletsPerSeconds: Math.round(Math.min(600, 50 * state.density)),
            gravity: 2400,
            backgroundBlurSteps: 3,
            mist: false,
            mistColor: [0.01, 0.01, 0.01, 1],
            mistBlurStep: 4,
            colliderSize: 0.9,
            slipRate: 0.6,
        });
        state.gl = gl;
        applyTransparencyPatch(gl);
        if (state.bgSource) {
            await gl.setBackground(state.bgSource);
        }
        gl.resize(w, h);
        return gl;
    } catch (error) {
        // 初始化失败（无 WebGL2 / 库异常）：回退到内置 Canvas2D 水珠
        state.failed = true;
        state.canvas?.remove();
        state.canvas = null;
        state.gl = null;
        state.started = false;
        setWindowRainLegacyEnabled(true);
        console.warn('[WeatherFx] raindrop-fx init failed, fallback to 2D', error);
        return null;
    } finally {
        state.loading = false;
    }
}

/** 更新 raindrop-fx 状态（懒初始化 + 启停 + 定位/尺寸/密度） */
export function updateRaindropFx(p: RaindropFxParams): void {
    state.active = p.active;
    state.mode = p.mode;
    state.host = p.host;
    state.density = Math.max(0.2, Math.min(10, p.density));
    applyOptions();

    if (!glWanted()) {
        stopGl();
        if (state.canvas) state.canvas.style.display = 'none';
        setWindowRainLegacyEnabled(true);
        return;
    }
    setWindowRainLegacyEnabled(false);
    if (state.canvas) state.canvas.style.display = 'block';
    void ensureInstance().then(gl => {
        if (!gl) return;
        if (!glWanted()) {
            stopGl();
            return;
        }
        if (state.bgDirty && state.bgSource) {
            void gl.setBackground(state.bgSource);
            state.bgDirty = false;
        }
        applyCanvasTarget();
        startGl();
    });
}

/** 设置折射/雾气用的背景图（壁纸背景或预览渐变画布） */
export function setRaindropFxBackgroundImage(source: TexImageSource | null): void {
    state.bgSource = source;
    state.bgDirty = true;
    // 背景纹理就绪后 GL 层才允许启动（此前 glWanted 为 false）
    if (glWanted()) {
        setWindowRainLegacyEnabled(false);
        void ensureInstance().then(gl => {
            if (!gl) return;
            if (state.bgDirty && state.bgSource) {
                void gl.setBackground(state.bgSource);
                state.bgDirty = false;
            }
            applyCanvasTarget();
            startGl();
        });
    }
}

/** 运行时合并渲染/模拟选项（refractBase、refractScale、mist、raindropLightPos 等） */
export function setRaindropFxOptions(options: Record<string, unknown>): void {
    const gl = state.gl;
    if (!gl) return;
    Object.assign(gl.options, options);
}

/** 供预览/调试：GL 层是否已接管 */
export function isRaindropFxGlActive(): boolean {
    return state.gl !== null && state.started;
}
