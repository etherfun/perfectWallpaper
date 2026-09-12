/**
 * 天气特效场景引擎（双画布：后台层 + 前台层）
 *
 * 职责：
 *   - 持有粒子系统注册表（systems/ 下插件在此注册，新特效 = 新插件 + 注册一行）
 *   - 渲染分层：每个系统必须声明 layer——
 *       background = 面板文字之下的背景氛围（雨丝/雪/雾/沙/风线/水花/积雪）
 *       foreground = 面板文字之上的前景效果（窗上水滴/闪电/花瓣/光尘）
 *     引擎为两层各维护一块画布（panel 模式下 bg 在文字下 z=-1、fg 在文字上 z=2）
 *   - 维护共享环境 SceneEnv：统一风场（风向角→吹向向量）、阵风振荡器、
 *     密度系数、dpr 缩放；所有插件同帧取同一风向量，风向一变全场同步偏转
 *   - 粒子预算（目标数量×密度）按指数逼近渐变，场景切换不突兀
 *   - 跨系统服务：水花（雨/雹落底）、积雪高度（雪落推进/无雪消融）、
 *     全屏压暗 alpha（雷暴）、body class 临时挂载（闪电面板增亮联动）
 *
 * 生命周期：场景为空 / 未启用 / 页面隐藏时暂停 rAF；canvas 懒创建，
 * 2D 上下文不可用（如测试环境）时静默降级为 no-op。
 */

import { FX_ENGINE, GUST, PRECIP } from './fxConfig';
import { ensureHDRCanvas, tickHDRCanvas } from '@/modules/hdr/canvasHDR';
import {
    DryLeavesSystem,
    FirefliesSystem,
    GreenLeavesSystem,
    PetalsSystem,
    SnowDustSystem,
} from './systems/ambient';
import { FogSystem, MotesSystem, SandSystem, WindStreaksSystem } from './systems/atmosphere';
import { HailSystem, RainSystem, SnowSystem } from './systems/precip';
import { thunderGustBoost } from './systems/thunder';
import { ThunderSystem } from './systems/thunder';
import { clamp, levelOf, rand } from './systems/util';
import type {
    FxCanvasMode,
    FxLayer,
    FxServices,
    ParticleSystem,
    RefractionSource,
    SceneEnv,
    WeatherScene,
} from './types';

// ===== 内置粒子系统注册表（同层内渲染顺序 = 数组顺序：大气 → 降水 → 氛围 → 水滴 → 雷暴） =====
const SYSTEMS: ParticleSystem[] = [
    new FogSystem(),
    new SandSystem(),
    new WindStreaksSystem(),
    new RainSystem(),
    new SnowSystem(),
    new HailSystem(),
    new MotesSystem(),
    new PetalsSystem(),
    new GreenLeavesSystem(),
    new DryLeavesSystem(),
    new FirefliesSystem(),
    new SnowDustSystem(),
    new ThunderSystem(),
];

/** 注册自定义粒子系统（扩展点：新特效插件由此接入，layer 自声明渲染层） */
export function registerWeatherFxSystem(system: ParticleSystem): void {
    if (!SYSTEMS.some(s => s.id === system.id)) {
        SYSTEMS.push(system);
    }
}

// ===== 引擎状态 =====
interface Splash {
    x: number;
    y: number;
    vx: number;
    vy: number;
    life: number;
    maxLife: number;
}

interface LayerState {
    canvas: HTMLCanvasElement | null;
    ctx: CanvasRenderingContext2D | null;
    width: number;
    height: number;
    dpr: number;
}

const LAYERS: readonly FxLayer[] = ['background', 'foreground'];

const layers: Record<FxLayer, LayerState> = {
    background: { canvas: null, ctx: null, width: 0, height: 0, dpr: 1 },
    foreground: { canvas: null, ctx: null, width: 0, height: 0, dpr: 1 },
};

/** 显示模式与宿主（两层共用；panel 模式下宿主需自身建立层叠上下文） */
const display = {
    mode: 'panel' as FxCanvasMode,
    host: null as HTMLElement | null,
    resizeObserver: null as ResizeObserver | null,
};

/** 两层共用的视口尺寸（CSS 像素） */
const view = { width: 0, height: 0 };

/** 窗上水滴折射源（壁纸背景图）；引用身份变化时插件会重建折射缓存 */
let refractionSource: RefractionSource | null = null;

const engine = {
    scene: null as WeatherScene | null,
    enabled: true,
    running: false,
    rafId: 0,
    lastTs: 0,
    time: 0,
    budgets: new Map<string, number>(),
    wasActive: new Map<string, boolean>(),
    density: 1,
    gust: 1,
};

const services: FxServices = {
    splash(x: number, y: number, power: number): void {
        const count = 2 + Math.floor(Math.random() * 3) + power;
        for (let i = 0; i < count; i++) {
            if (splashes.length >= 120) break;
            splashes.push({
                x,
                y,
                vx: rand(-70, 70),
                vy: rand(-170, -60),
                life: 0,
                maxLife: rand(0.25, 0.45),
            });
        }
    },
    accumulation: { level: 0 },
    veil: { alpha: 0 },
    setBodyClass(className: string, durationMs: number): void {
        const body = document.body;
        body.classList.add(className);
        window.setTimeout(() => body.classList.remove(className), durationMs);
    },
};

const splashes: Splash[] = [];

const emptyScene: WeatherScene = {
    precip: null,
    thunder: null,
    fog: null,
    sand: null,
    ambient: null,
    motes: false,
    wind: { angleDeg: 315, strength: 0 },
};

/** 积雪当前高度（px），随降雪推进、无雪消融 */
let accumulationHeight = 0;

// ===== 画布管理 =====
// panel 模式：bg 画布 z=-1（宿主需建立层叠上下文，负 z 子元素在宿主背景之上、
// 文字流内容之下）；fg 画布 z=2（文字流之上）。
// fullscreen 模式：bg 盖在壁纸上、位于 UI 组件之下(z=1)；fg 盖在一切组件上(z=997)。
const CANVAS_STYLE: Record<FxLayer, Record<FxCanvasMode, string>> = {
    background: {
        panel: 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:-1;',
        fullscreen: 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:1;',
    },
    foreground: {
        panel: 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;',
        fullscreen:
            'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:997;',
    },
};

/** 按当前模式把某层画布挂到正确宿主（模式切换 / 首次创建共用） */
function applyCanvasTarget(layer: FxLayer): void {
    const st = layers[layer];
    if (!st.canvas) return;
    if (display.mode === 'panel' && display.host) {
        st.canvas.style.cssText = CANVAS_STYLE[layer].panel;
        if (st.canvas.parentElement !== display.host) display.host.appendChild(st.canvas);
        observeHost();
    } else {
        st.canvas.style.cssText = CANVAS_STYLE[layer].fullscreen;
        if (st.canvas.parentElement !== document.body) document.body.appendChild(st.canvas);
    }
}

function observeHost(): void {
    if (display.resizeObserver || !display.host) return;
    if (typeof ResizeObserver === 'undefined') return;
    display.resizeObserver = new ResizeObserver(() => resizeCanvas());
    display.resizeObserver.observe(display.host);
}

// 全屏模式画布挂在 body 上、没有宿主 ResizeObserver，窗口尺寸变化需要走 window 监听
if (typeof window !== 'undefined') {
    window.addEventListener('resize', () => resizeCanvas());
}

function ensureCanvas(layer: FxLayer): boolean {
    const st = layers[layer];
    if (st.ctx) return true;
    if (typeof document === 'undefined') return false;
    const canvas = document.createElement('canvas');
    canvas.id = `weather-fx-${layer}`;
    st.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        // 2D 上下文不可用（测试环境等）：静默降级
        canvas.remove();
        st.canvas = null;
        return false;
    }
    st.ctx = ctx;
    applyCanvasTarget(layer);
    // HDR 显示层（WebGPU）：探测通过且 HDR 开启时注册，tick 在每帧渲染后
    void ensureHDRCanvas(`weather-${layer}`, canvas);
    return true;
}

function resizeCanvas(): void {
    // panel 模式尺寸取宿主（面板）实际大小；面板尚未布局（隐藏/首帧）时跳过
    const inPanel = display.mode === 'panel' && display.host !== null;
    const w = inPanel ? (display.host?.clientWidth ?? 0) : window.innerWidth;
    const h = inPanel ? (display.host?.clientHeight ?? 0) : window.innerHeight;
    if (inPanel && (w === 0 || h === 0)) return;
    view.width = w;
    view.height = h;
    const dpr = Math.min(window.devicePixelRatio || 1, FX_ENGINE.dprCap);
    for (const layer of LAYERS) {
        const st = layers[layer];
        if (!st.canvas || !st.ctx) continue;
        st.dpr = dpr;
        st.width = w;
        st.height = h;
        st.canvas.width = Math.floor(w * dpr);
        st.canvas.height = Math.floor(h * dpr);
        st.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
}

// ===== 主循环 =====
function frame(ts: number): void {
    if (!engine.running) return;
    if (!layers.background.ctx && !layers.foreground.ctx) {
        engine.running = false;
        return;
    }
    const dt = clamp((ts - engine.lastTs) / 1000 || FX_ENGINE.maxDtSec, 0.001, FX_ENGINE.maxDtSec);
    engine.lastTs = ts;
    engine.time += dt;

    const scene = engine.scene;
    const activeAny = advance(dt, scene);
    if (!activeAny) {
        // 粒子已完全收尾：停帧，等下次 setWeatherScene/maybeStart 再启动
        engine.running = false;
        return;
    }
    engine.rafId = requestAnimationFrame(frame);
}

/** 推进一帧；返回是否仍有活跃粒子（供停帧判断） */
function advance(dt: number, scene: WeatherScene | null): boolean {
    // 阵风振荡器：双正弦叠加，雷暴时波动放大
    const boost = thunderGustBoost(scene);
    engine.gust =
        1 +
        GUST.amplitude *
            boost *
            ((Math.sin((engine.time * Math.PI * 2) / GUST.basePeriodSec) +
                0.5 * Math.sin((engine.time * Math.PI * 2) / GUST.variancePeriodSec + 1.3)) /
                1.5);
    engine.gust = clamp(engine.gust, 0.15, 2.2);

    const env: SceneEnv = {
        width: view.width,
        height: view.height,
        dt,
        time: engine.time,
        windX: 0,
        windY: 0,
        windStrength: 0,
        gust: engine.gust,
        density: engine.density,
        refraction: refractionSource,
        services,
    };
    if (scene) {
        // 风来向 → 吹向单位向量（屏幕坐标：x 向东，y 向南）
        const toRad = ((scene.wind.angleDeg + 180) * Math.PI) / 180;
        env.windStrength = scene.wind.strength;
        env.windX = Math.sin(toRad) * scene.wind.strength * engine.gust;
        env.windY = -Math.cos(toRad) * scene.wind.strength * engine.gust;
    }

    // 积雪等级意图：仅降雪时推进，其余天气缓慢消融
    services.accumulation.level = scene?.precip?.type === 'snow' ? scene.precip.level : 0;

    let activeAny = false;
    const perLayer = new Map<FxLayer, ParticleSystem[]>();
    for (const system of SYSTEMS) {
        const applies = scene !== null && system.applies(scene);
        const wasActive = engine.wasActive.get(system.id) ?? false;
        if (wasActive && !applies) {
            system.deactivate?.(env);
        }
        engine.wasActive.set(system.id, applies);

        // 预算渐变：目标 = (活跃 ? targetCount×密度 : 0)，指数逼近
        const target = applies ? system.targetCount(scene) * engine.density : 0;
        const current = engine.budgets.get(system.id) ?? 0;
        const budget = current + (target - current) * Math.min(1, FX_ENGINE.budgetLerpRate * dt);
        engine.budgets.set(system.id, budget);

        const effective = Math.max(budget, applies ? 1 : 0);
        if (effective < 0.5) continue;
        activeAny = activeAny || applies || budget > 0.5;

        system.update(env, scene ?? emptyScene, budget);
        const list = perLayer.get(system.layer) ?? [];
        list.push(system);
        perLayer.set(system.layer, list);
    }

    // 按层渲染：background（文字之下）→ 前景服务（水花/积雪属背景氛围）→ foreground（文字之上）
    for (const layer of LAYERS) {
        const ctx = layers[layer].ctx;
        if (!ctx) continue;
        ctx.clearRect(0, 0, view.width, view.height);
        if (layer === 'background') {
            renderServices(ctx, env, dt);
        }
        const list = perLayer.get(layer);
        if (!list) continue;
        for (const system of list) {
            system.render(ctx, env, scene ?? emptyScene);
        }
        // HDR 显示层同步（未激活时零开销 no-op）
        tickHDRCanvas(`weather-${layer}`);
    }

    return activeAny || splashes.length > 0 || accumulationHeight > 0.1;
}

// ===== 跨系统服务渲染（水花 + 积雪，背景层） =====
function renderServices(ctx: CanvasRenderingContext2D, env: SceneEnv, dt: number): void {
    // 水花
    if (splashes.length > 0) {
        ctx.strokeStyle = 'rgba(210, 228, 250, 0.6)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = splashes.length - 1; i >= 0; i--) {
            const s = splashes[i];
            if (!s) continue;
            s.life += dt;
            if (s.life >= s.maxLife) {
                splashes.splice(i, 1);
                continue;
            }
            s.vy += 900 * dt;
            s.x += s.vx * dt;
            s.y += s.vy * dt;
            const t = 1 - s.life / s.maxLife;
            ctx.globalAlpha = t * 0.7;
            ctx.moveTo(s.x, s.y);
            ctx.lineTo(s.x - s.vx * 0.02, s.y - s.vy * 0.02);
        }
        ctx.globalAlpha = 1;
        ctx.stroke();
    }

    // 积雪：底缘白色缓升，转非雪缓慢消融
    const level = services.accumulation.level;
    const maxHeight = PRECIP.snowMaxHeightPx;
    if (level > 0) {
        const rise = levelOf(PRECIP.snowRiseRate, level) * dt;
        accumulationHeight = Math.min(maxHeight, accumulationHeight + rise);
    } else if (accumulationHeight > 0) {
        accumulationHeight = Math.max(0, accumulationHeight - PRECIP.snowMeltRate * dt);
    }
    if (accumulationHeight > 0.3) {
        const gradient = ctx.createLinearGradient(
            0,
            env.height - accumulationHeight,
            0,
            env.height
        );
        gradient.addColorStop(0, 'rgba(244, 249, 255, 0.28)');
        gradient.addColorStop(0.4, 'rgba(244, 249, 255, 0.8)');
        gradient.addColorStop(1, 'rgba(240, 246, 255, 0.92)');
        ctx.fillStyle = gradient;
        ctx.fillRect(0, env.height - accumulationHeight, env.width, accumulationHeight);
    }
}

// ===== 启停控制 =====
function maybeStart(): void {
    if (engine.running) return;
    if (!engine.enabled || !engine.scene || document.hidden) return;
    const bgOk = ensureCanvas('background');
    const fgOk = ensureCanvas('foreground');
    if (!bgOk && !fgOk) return;
    // 面板模式下布局可能在停帧期间变化（如天气面板从隐藏到显示），启动前校正尺寸
    resizeCanvas();
    engine.running = true;
    engine.lastTs = performance.now();
    engine.rafId = requestAnimationFrame(frame);
}

function handleVisibility(): void {
    if (document.hidden) {
        if (engine.running) {
            cancelAnimationFrame(engine.rafId);
            engine.running = false;
        }
    } else {
        maybeStart();
    }
}

if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibility);
}

// ===== 公共 API =====

/**
 * 设置画布显示目标：
 *   - 'panel'：特效限制在天气面板区域内（默认），host 为 #weather 根节点
 *   - 'fullscreen'：特效覆盖全屏（忽略 host）
 * 可在运行期切换，两层画布节点都会被移动到新宿主。
 */
export function setWeatherFxTarget(mode: FxCanvasMode, host: HTMLElement | null): void {
    display.mode = mode;
    display.host = host;
    for (const layer of LAYERS) {
        if (layers[layer].canvas) applyCanvasTarget(layer);
    }
    // 模式切换后宿主尺寸变化，必须重设 2D 画布绘图缓冲：
    // 此前缓冲停留在旧模式尺寸（如面板 458x131 被 CSS 拉伸到全屏），
    // 2D 雨丝/雨点会被纵向拉长成怪异水迹
    resizeCanvas();
}

/** 设置目标场景（null = 清空，粒子渐隐后停帧） */
export function setWeatherScene(scene: WeatherScene | null): void {
    engine.scene = scene;
    if (scene === null) {
        services.veil.alpha = 0;
        document.body.classList.remove('pw-lightning-close', 'pw-lightning-far');
    }
    maybeStart();
}

/** 总开关（设置面板 weather_fx_enabled） */
export function setWeatherFxEnabled(enabled: boolean): void {
    engine.enabled = enabled;
    if (!enabled) {
        setWeatherScene(null);
    } else {
        maybeStart();
    }
}

/** 设置密度系数（用户滑条 20%~1000% → 钳制到 0.2~10） */
export function setWeatherFxDensity(percent: number): void {
    const [min, max] = FX_ENGINE.densityClamp;
    engine.density = clamp(percent / 100, min, max);
}

/** 供调试/测试：引擎是否在运行 */
export function isWeatherFxRunning(): boolean {
    return engine.running;
}

/**
 * 设置窗上水滴的折射源（代表整个视口的壁纸背景图，cover 显示语义）。
 * 传 null 退化为纯着色水珠。引用身份变化时插件自动重建折射缓存。
 */
export function setWeatherFxRefractionSource(source: RefractionSource | null): void {
    refractionSource = source;
}
