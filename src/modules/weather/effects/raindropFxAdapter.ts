/**
 * raindrop-fx 适配器 —— 用第三方 WebGL2 库（MIT）渲染"窗上雨滴"前台层
 *
 * 透明独立层：vendored 渲染器原生输出 alpha=水珠 mask 的透明画布（清屏即全透明），
 * 壁纸/文字可透过未覆盖区域。雾层为 CSS backdrop-filter 磨砂（mask 由 GL 雾图
 * 合成，见 ensureFrostLayer），GL 内仅在水汽滑条驱动下保留压暗纱回退。
 * 水珠折射源为**可选**（setRaindropFxBackgroundImage）：有源=折射采样（demo 观感），
 * 无源=着色玻璃感降级，均不影响启动。
 *
 * 选项面 = raindrop-fx 1.0.8 原版参数；密度/宿主尺寸/模式仅影响传给
 * 原版参数的"值"（见 currentSpawnOptions）。层叠：panel 模式画布在宿主内
 * z=2（文字之上），磨砂层为宿主前置兄弟；fullscreen 模式磨砂层 z=996、
 * 画布 z=997。无 WebGL2 / 初始化失败时不渲染窗上水珠层（其余天气特效
 * 不受影响），失败原因可通过 getRaindropFxFailureReason 与
 * window.__raindropFxProbe 诊断。
 */

import { WINDOW_RAIN } from './fxConfig';
import type { FxCanvasMode } from './types';
/* global WebGL2RenderingContext, CSS, TexImageSource */

interface RaindropFxParams {
    /** 雨/雨夹雪场景（true=应显示窗上水珠层） */
    active: boolean;
    mode: FxCanvasMode;
    host: HTMLElement | null;
    /** 密度系数 0.2~10 */
    density: number;
    /** 水汽强度 0~1（0=关闭；映射到原版 mistColor.a / mist 开关） */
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
    /** RaindropRenderer（外层渲染器），探针读取底层 gl 上下文、雾 mask 读取用 */
    renderer: {
        renderer?: {
            gl?: WebGL2RenderingContext;
        };
        readMistMask?(target: HTMLCanvasElement, alphaScale: number): void;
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
    /** 可选折射源（壁纸背景图/预览画布）：有源=水珠折射（demo 观感），无源=着色降级，不作启动条件 */
    bgSource: null as TexImageSource | null,
    bgDirty: false,
    /** CSS 磨砂雾层：backdrop-filter 元素 + 雾 mask 源 canvas（见 ensureFrostLayer） */
    frostBase: null as HTMLDivElement | null,
    frostDiv: null as HTMLDivElement | null,
    frostCanvas: null as HTMLCanvasElement | null,
    frostMaskTimer: 0 as unknown as ReturnType<typeof setInterval> | 0,
    /** CSS backdrop-filter 是否可用（不可用则回退 GL 内压暗雾纱） */
    cssFog: typeof CSS !== 'undefined'
        && (CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)')),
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
 * 宿主缩放系数：按画布短边相对参考短边（720px）取值，上限 1。
 * 注意生成尺寸 ∝ 比例、质量 ∝ 比例²，所以一切"质量/秒"类参数都必须按**比例平方**缩放，
 * 否则小画布（天气卡片只有 131px 高 → 比例 0.18）上水珠和拖尾珠的寿命会短到看不见。
 */
function hostScale(width: number, height: number): number {
    return Math.min(1, Math.min(width, height) / WINDOW_RAIN.sizeRefShortSide);
}

/**
 * spawnSize 按画布**短边**缩放：水珠渲染宽 ≈ 1.5×size。
 * 基准：短边 720px → 库默认 [60,100]（≈90~150px）。小面板等比缩小。
 * 以前只按高度缩放，在窄面板上会生成占画面宽度 1/3 的巨珠，故改用 min(宽,高)。
 */
function spawnSizeFor(width: number, height: number): [number, number] {
    const scale = hostScale(width, height);
    const min = Math.max(WINDOW_RAIN.spawnSizeFloor[0], Math.round(WINDOW_RAIN.spawnSizeDefault[0] * scale));
    const max = Math.max(WINDOW_RAIN.spawnSizeFloor[1], Math.round(WINDOW_RAIN.spawnSizeDefault[1] * scale));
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
 * GL 层当前是否应运行：雨/雨夹雪场景 + 未失败。
 * 面板与全屏两种模式均可用（compose 的 alpha=水珠/雾 mask，其余区域透明不遮文字）。
 */
function glWanted(): boolean {
    return state.active && !state.failed;
}

/** 当前密度/面积/模式下的生成类参数（ctor 与运行时 applyOptions 共用，保证一致） */
function currentSpawnOptions(): {
    spawnLimit: number;
    dropletsPerSeconds: number;
    spawnInterval: [number, number];
    spawnSize: [number, number];
    spawnTopMargin: number;
    dropletSize: [number, number];
    gravity: number;
    slipRate: number;
    motionInterval: [number, number];
    xShifting: [number, number];
    evaporate: number;
    trailMinMass: number;
    trailDropDensity: number;
    trailDistance: [number, number];
    trailDropSize: [number, number];
} {
    const d = state.density;
    const { w, h } = targetSize();
    const area = areaRatio();
    const scale = hostScale(w, h);
    const spawnSize = spawnSizeFor(w, h);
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
        Math.max(WINDOW_RAIN.spawnIntervalFloor[0], (WINDOW_RAIN.spawnIntervalBase[0] * intervalFactor) / d),
        Math.max(WINDOW_RAIN.spawnIntervalFloor[1], (WINDOW_RAIN.spawnIntervalBase[1] * intervalFactor) / d),
    ];
    // 凝结小珠颗粒按宿主高度等比变细（下限 0.35）
    const grain = Math.max(WINDOW_RAIN.condensationSizeScaleMin, Math.min(1, h / WINDOW_RAIN.gravityRefHeight));
    const dropletSize: [number, number] = [10 * grain, 30 * grain];
    return {
        spawnLimit,
        dropletsPerSeconds,
        spawnInterval,
        spawnSize,
        spawnTopMargin: WINDOW_RAIN.spawnTopMargin,
        // 拖尾珠阈值随宿主缩放（质量 ∝ 尺寸²）：小画布上也要掉得出拖尾珠
        trailMinMass: Math.max(1, Math.round(spawnSize[0] * spawnSize[0] * WINDOW_RAIN.trailMinMassFactor)),
        dropletSize,
        gravity: gravityFor(h),
        slipRate: WINDOW_RAIN.slipRate,
        motionInterval: [WINDOW_RAIN.motionInterval[0], WINDOW_RAIN.motionInterval[1]],
        xShifting: [WINDOW_RAIN.xShifting[0], WINDOW_RAIN.xShifting[1]],
        // 蒸发的单位是"质量/秒"，质量 ∝ 尺寸² → 必须按宿主比例的**平方**缩放，
        // 否则卡片尺寸（比例 0.18）上拖尾珠寿命只有 0.03 秒，等于没有水渍
        evaporate: Math.max(0.05, WINDOW_RAIN.evaporate * scale * scale),
        trailDropDensity: WINDOW_RAIN.trailDropDensity,
        trailDistance: [WINDOW_RAIN.trailDistance[0], WINDOW_RAIN.trailDistance[1]],
        trailDropSize: [WINDOW_RAIN.trailDropSize[0], WINDOW_RAIN.trailDropSize[1]],
    };
}

/** 水汽滑条 → 原版 mistColor：rgb 取配置雾色，alpha = 滑条强度（0~1） */
function mistColorFor(): [number, number, number, number] {
    const c = WINDOW_RAIN.mistColor;
    // CSS 磨砂雾层可用时雾完全交给 backdrop-filter（GL 内不再画压暗纱）
    const a = state.cssFog ? 0 : state.mist;
    return [c[0], c[1], c[2], a];
}

/**
 * CSS 磨砂雾层：**两层** backdrop-filter 叠加，对应原版的 `blurryBackground` + `mistBackground`。
 *
 *   底层 #weather-fx-frost-base  固定基础模糊，**不带 mask、永不被擦除** → 这就是"最低值"：
 *        水珠/水痕擦掉的只是上层，多次滑过也不会变成完全无雾的清晰区。
 *   上层 #weather-fx-frost-mist  mask-image 每帧由 GL 雾积累图（readMistMask）生成，
 *        水珠擦除处 mask→0，于是只剩底层基础模糊。
 *
 * 原版就是这个结构：雾是"基础模糊 ↔ 更糊一级"的交叉淡入淡出（MistBackgroundCompose），
 * 所以雾=0 时看到的仍是基础模糊背景，而不是清晰背景——不存在"擦到 0"。
 *
 * 定位：fullscreen = fixed 全屏 z=996（GL 画布 997 之下）；
 * panel = 以宿主为基准的 fixed 层，作为宿主的**前置兄弟**插入（宿主若自带
 * backdrop-filter 会成为 backdrop root，嵌套子元素的模糊只能取到宿主自身
 * 背景，因此必须同级且绘制在宿主之下——雾模糊宿主背后的内容，面板文字不受影响）。
 */
function ensureFrostLayer(): void {
    if (!state.cssFog || typeof document === 'undefined') return;
    if (!state.frostDiv) {
        const base = document.createElement('div');
        base.id = 'weather-fx-frost-base';
        base.style.cssText =
            'position:fixed;inset:0;pointer-events:none;display:none;' +
            `backdrop-filter:blur(${WINDOW_RAIN.frostBaseBlurPx}px);` +
            `-webkit-backdrop-filter:blur(${WINDOW_RAIN.frostBaseBlurPx}px);`;
        const div = document.createElement('div');
        div.id = 'weather-fx-frost';
        div.style.cssText =
            'position:fixed;inset:0;pointer-events:none;display:none;' +
            `backdrop-filter:blur(${WINDOW_RAIN.frostMistBlurPx}px);` +
            `-webkit-backdrop-filter:blur(${WINDOW_RAIN.frostMistBlurPx}px);` +
            'mask-size:100% 100%;-webkit-mask-size:100% 100%;' +
            'mask-repeat:no-repeat;-webkit-mask-repeat:no-repeat;';
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = 90;
        state.frostBase = base;
        state.frostDiv = div;
        state.frostCanvas = canvas;
        if (!state.frostMaskTimer) {
            state.frostMaskTimer = setInterval(updateFrostMask, WINDOW_RAIN.maskUpdateMs);
        }
    }
    const base = state.frostBase;
    const mist = state.frostDiv;
    if (!base || !mist || !glWanted()) return;
    base.style.display = 'block';
    mist.style.display = 'block';
    if (state.mode === 'panel' && state.host) {
        // 顺序必须是 base → mist → 宿主（都在宿主之前，即绘制在宿主下方）
        const parent = state.host.parentElement;
        if (!parent) return;
        if (base.parentElement !== parent) parent.insertBefore(base, state.host);
        if (mist.parentElement !== parent) parent.insertBefore(mist, state.host);
        else if (base.nextSibling !== mist) parent.insertBefore(mist, base.nextSibling);
        syncFrostRect();
    } else {
        if (base.parentElement !== document.body) document.body.insertBefore(base, state.canvas);
        if (mist.parentElement !== document.body) document.body.insertBefore(mist, state.canvas);
        else if (base.nextSibling !== mist) document.body.insertBefore(mist, base.nextSibling);
    }
}

/** 面板模式：雾层矩形对齐宿主（getBoundingClientRect + fixed）；两层用同一矩形 */
function syncFrostRect(): void {
    if (!state.frostDiv || state.mode !== 'panel' || !state.host) return;
    const r = state.host.getBoundingClientRect();
    for (const el of [state.frostBase, state.frostDiv]) {
        if (!el) continue;
        // 注意 inset 简写会重置 left/top，必须先于具体坐标设置
        el.style.inset = 'auto';
        el.style.left = `${r.left}px`;
        el.style.top = `${r.top}px`;
        el.style.width = `${r.width}px`;
        el.style.height = `${r.height}px`;
    }
}

/** 定时把 GL 雾积累图写入上层磨砂的 mask（雾处磨砂、水痕处只剩底层基础模糊） */
function updateFrostMask(): void {
    const div = state.frostDiv;
    const canvas = state.frostCanvas;
    const gl = state.gl;
    if (!div || !canvas) return;
    // 两层模糊半径支持运行时调整（调参页滑条写 gl.options），故放在下面提前返回之前
    const opts = gl?.options as { frostBaseBlurPx?: number; frostMistBlurPx?: number; frostVeilAlpha?: number } | undefined;
    if (opts) {
        if (state.frostBase && typeof opts.frostBaseBlurPx === 'number') {
            state.frostBase.style.backdropFilter = `blur(${opts.frostBaseBlurPx}px)`;
            state.frostBase.style.setProperty('-webkit-backdrop-filter', `blur(${opts.frostBaseBlurPx}px)`);
        }
        if (typeof opts.frostMistBlurPx === 'number') {
            div.style.backdropFilter = `blur(${opts.frostMistBlurPx}px)`;
            div.style.setProperty('-webkit-backdrop-filter', `blur(${opts.frostMistBlurPx}px)`);
        }
    }
    // 雾的色调分量：只挂在上层（带 mask），所以水珠擦过处色调与模糊一起消失。
    // 没有它会变成"模糊叠模糊"——卡片自带毛玻璃时几乎看不出雾（详见 fxConfig.frostVeilAlpha）
    if (state.mist > 0) {
        const c = WINDOW_RAIN.mistColor;
        const strength = typeof opts?.frostVeilAlpha === 'number' ? opts.frostVeilAlpha : WINDOW_RAIN.frostVeilAlpha;
        const a = Math.min(1, state.mist * strength);
        div.style.backgroundColor = `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${a.toFixed(3)})`;
    } else {
        div.style.backgroundColor = 'transparent';
    }
    if (!glWanted() || !gl || state.mist <= 0) {
        if (div.style.maskImage) {
            div.style.maskImage = 'none';
            div.style.webkitMaskImage = 'none';
        }
        return;
    }
    // 面板模式宿主矩形可能在初始布局后变化，定时对齐（getBoundingClientRect 稳态下开销极低）
    syncFrostRect();
    if (!gl.renderer.readMistMask) return;
    gl.renderer.readMistMask(canvas, state.mist);
    const url = canvas.toDataURL();
    div.style.maskImage = `url("${url}")`;
    div.style.webkitMaskImage = `url("${url}")`;
}

function applyOptions(): void {
    const gl = state.gl;
    if (!gl) return;
    Object.assign(gl.options, currentSpawnOptions());
    // 水汽层：强度>0 时启用雾积累，强度即原版 mistColor.a
    gl.options.mist = state.mist > 0;
    gl.options.mistColor = mistColorFor();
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
        // 画布整体保持 1；水珠的通透度由 dropOpacity 逐像素控制（两种模式一致）
        c.style.opacity = '1';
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
            smoothRaindrop: [WINDOW_RAIN.smoothRaindrop[0], WINDOW_RAIN.smoothRaindrop[1]],
            raindropEraserSize: [WINDOW_RAIN.raindropEraserSize[0], WINDOW_RAIN.raindropEraserSize[1]],
            mistEraseFloor: WINDOW_RAIN.mistEraseFloor,
            frostBaseBlurPx: WINDOW_RAIN.frostBaseBlurPx,
            frostMistBlurPx: WINDOW_RAIN.frostMistBlurPx,
            frostVeilAlpha: WINDOW_RAIN.frostVeilAlpha,
            dropOpacity: WINDOW_RAIN.dropOpacity,
            mist: state.mist > 0,
            mistColor: mistColorFor(),
            mistTime: WINDOW_RAIN.mistTime,
            colliderSize: WINDOW_RAIN.colliderSize,
        });
        state.gl = gl;
        if (state.bgSource) {
            // 折射源就绪后 resize 才不会触发无源 blit（renderer.resize 会重建模糊链）
            await gl.setBackground(state.bgSource);
            state.bgDirty = false;
        }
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
        if (state.frostBase) state.frostBase.style.display = 'none';
        if (state.frostDiv) state.frostDiv.style.display = 'none';
        return;
    }
    if (state.canvas) state.canvas.style.display = 'block';
    ensureFrostLayer();
    void ensureInstance()
        .then(gl => {
            fxlog(`ensureInstance -> ${gl ? 'ok' : 'null'}`);
            if (!glWanted()) {
                stopGl();
                return;
            }
            applyCanvasTarget();
            // 折射源就绪/更新：喂给 GL（可选，不作为启动条件）
            if (gl && state.bgDirty && state.bgSource) {
                void gl.setBackground(state.bgSource).catch(err => fxlog(`setBackground: ${String(err)}`));
                state.bgDirty = false;
            }
            // 模式切换后宿主尺寸剧变，旧水珠位置/大小失配（如全屏水珠挤进小面板）
            if (gl && modeChanged && gl.simulator) {
                gl.simulator.raindrops.length = 0;
            }
            startGl();
        })
        .catch(error => markFailed('update chain', error));
}

/** 供折射源裁切：GL 画布当前覆盖的矩形（panel=宿主矩形，fullscreen=视口），CSS px */
export function getRaindropFxTargetRect(): { left: number; top: number; width: number; height: number } | null {
    if (typeof document === 'undefined') return null;
    if (state.mode === 'panel' && state.host) {
        const r = state.host.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
            return { left: r.left, top: r.top, width: r.width, height: r.height };
        }
    }
    const { w, h } = targetSize();
    return w > 0 && h > 0 ? { left: 0, top: 0, width: w, height: h } : null;
}

/** 设置可选折射源（壁纸背景或预览画布）：有源=水珠折射采样，无源=着色降级；不触发启停 */
export function setRaindropFxBackgroundImage(source: TexImageSource | null): void {
    state.bgSource = source;
    state.bgDirty = true;
    // GL 已存在时立即喂源（null/空串=清空折射）；否则留待 ensureInstance 创建时喂入
    if (state.gl) {
        void state.gl
            .setBackground(source ?? '')
            .then(() => { state.bgDirty = false; })
            .catch(err => fxlog(`setBackground: ${String(err)}`));
    }
}

/** 运行时合并渲染/模拟选项（mistTime、raindropLightPos、spawnSize 等原版参数） */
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
    // 窗口尺寸变化：GL 画布随当前模式宿主自适应，面板模式雾层矩形同步宿主
    window.addEventListener('resize', () => {
        applyCanvasTarget();
        syncFrostRect();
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
    };
}
