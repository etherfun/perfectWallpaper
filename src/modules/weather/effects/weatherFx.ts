/**
 * 天气特效场景引擎
 *
 * 职责：
 *   - 持有粒子系统注册表（systems/ 下插件在此注册，新特效 = 新插件 + 注册一行）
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
import type { FxCanvasMode, FxServices, ParticleSystem, SceneEnv, WeatherScene } from './types';

// ===== 内置粒子系统注册表（渲染顺序 = 数组顺序：大气 → 降水 → 氛围 → 雷暴） =====
const SYSTEMS: ParticleSystem[] = [
    new FogSystem(),
    new SandSystem(),
    new MotesSystem(),
    new WindStreaksSystem(),
    new RainSystem(),
    new SnowSystem(),
    new HailSystem(),
    new PetalsSystem(),
    new GreenLeavesSystem(),
    new DryLeavesSystem(),
    new FirefliesSystem(),
    new SnowDustSystem(),
    new ThunderSystem(),
];

/** 注册自定义粒子系统（扩展点：新特效插件由此接入） */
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

const canvasState = {
    canvas: null as HTMLCanvasElement | null,
    ctx: null as CanvasRenderingContext2D | null,
    width: 0,
    height: 0,
    dpr: 1,
    /** 显示模式：panel=限制在天气面板内（默认），fullscreen=覆盖全屏 */
    mode: 'panel' as FxCanvasMode,
    /** panel 模式的宿主元素（#weather 根节点） */
    host: null as HTMLElement | null,
    resizeObserver: null as ResizeObserver | null,
};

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
const FX_CANVAS_STYLE_PANEL =
    'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
const FX_CANVAS_STYLE_FULLSCREEN =
    'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:997;';

/** 按当前模式把画布挂到正确宿主并重设尺寸（模式切换 / 首次创建共用） */
function applyCanvasTarget(): void {
    const { canvas, mode, host } = canvasState;
    if (!canvas) return;
    if (mode === 'panel' && host) {
        canvas.style.cssText = FX_CANVAS_STYLE_PANEL;
        if (canvas.parentElement !== host) host.appendChild(canvas);
        observeHost(host);
    } else {
        canvas.style.cssText = FX_CANVAS_STYLE_FULLSCREEN;
        if (canvas.parentElement !== document.body) document.body.appendChild(canvas);
        unobserveHost();
    }
    resizeCanvas();
}

function observeHost(host: HTMLElement): void {
    if (canvasState.resizeObserver) return;
    if (typeof ResizeObserver === 'undefined') return;
    canvasState.resizeObserver = new ResizeObserver(() => resizeCanvas());
    canvasState.resizeObserver.observe(host);
}

function unobserveHost(): void {
    canvasState.resizeObserver?.disconnect();
    canvasState.resizeObserver = null;
}

function ensureCanvas(): boolean {
    if (canvasState.ctx) return true;
    if (typeof document === 'undefined') return false;
    const canvas = document.createElement('canvas');
    canvas.id = 'weather-fx';
    canvasState.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        // 2D 上下文不可用（测试环境等）：静默降级
        canvas.remove();
        canvasState.canvas = null;
        return false;
    }
    canvasState.ctx = ctx;
    applyCanvasTarget();
    window.addEventListener('resize', resizeCanvas);
    return true;
}

function resizeCanvas(): void {
    const { canvas, ctx, mode, host } = canvasState;
    if (!canvas || !ctx) return;
    // panel 模式尺寸取宿主（面板）实际大小；面板尚未布局（隐藏/首帧）时跳过
    const inPanel = mode === 'panel' && host !== null;
    const w = inPanel ? (host?.clientWidth ?? 0) : window.innerWidth;
    const h = inPanel ? (host?.clientHeight ?? 0) : window.innerHeight;
    if (inPanel && (w === 0 || h === 0)) return;
    const dpr = Math.min(window.devicePixelRatio || 1, FX_ENGINE.dprCap);
    canvasState.dpr = dpr;
    canvasState.width = w;
    canvasState.height = h;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

// ===== 主循环 =====
function frame(ts: number): void {
    if (!engine.running) return;
    const ctx = canvasState.ctx;
    if (!ctx) {
        engine.running = false;
        return;
    }
    const dt = clamp((ts - engine.lastTs) / 1000 || FX_ENGINE.maxDtSec, 0.001, FX_ENGINE.maxDtSec);
    engine.lastTs = ts;
    engine.time += dt;

    const scene = engine.scene;
    const activeAny = advance(dt, scene, ctx);
    if (!activeAny) {
        // 粒子已完全收尾：停帧，等下次 setWeatherScene/maybeStart 再启动
        engine.running = false;
        return;
    }
    engine.rafId = requestAnimationFrame(frame);
}

/** 推进一帧；返回是否仍有活跃粒子（供停帧判断） */
function advance(dt: number, scene: WeatherScene | null, ctx: CanvasRenderingContext2D): boolean {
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
        width: canvasState.width,
        height: canvasState.height,
        dt,
        time: engine.time,
        windX: 0,
        windY: 0,
        windStrength: 0,
        gust: engine.gust,
        density: engine.density,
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

    ctx.clearRect(0, 0, env.width, env.height);

    let activeAny = false;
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
        system.render(ctx, env, scene ?? emptyScene);
    }

    renderServices(ctx, env, dt);
    return activeAny || splashes.length > 0 || accumulationHeight > 0.1;
}

// ===== 跨系统服务渲染（水花 + 积雪） =====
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
    if (!ensureCanvas()) return;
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
 * 可在运行期切换，已有画布节点会被移动到新宿主。
 */
export function setWeatherFxTarget(mode: FxCanvasMode, host: HTMLElement | null): void {
    canvasState.mode = mode;
    canvasState.host = host;
    if (canvasState.canvas) applyCanvasTarget();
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
