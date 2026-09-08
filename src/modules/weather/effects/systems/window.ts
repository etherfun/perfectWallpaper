/**
 * 窗上雨滴插件（玻璃水珠层）—— 雨/雨夹雪时叠加在雨丝之上（前台层）
 *
 * 组成：
 *   1. 静态水珠：随机分布的小水珠，渐显/渐隐循环（预渲染 sprite 缩放绘制）
 *   2. 滑落水滴：更大的水滴做"粘滑运动"——停滞数秒后加速滑行一段，
 *      横向正弦摆动，落底后回顶部重生
 *   3. 滑痕：滑落水滴的轨迹点按"年龄平方"精确渐隐（逐段透明度）。
 *      不用 destination-out 离屏衰减——低 alpha 擦除有 8-bit 舍入问题，
 *      尾段永远擦不净，轨迹会无限累积成满屏乱线。
 * sprite 在无 2D 上下文环境（测试）下安全降级为 no-op。
 */

import { WINDOW_RAIN } from '../fxConfig';
import type { ParticleSystem, RefractionSource, SceneEnv, WeatherScene } from '../types';
import { levelOf, rand, TAU } from './util';

interface Bead {
    x: number;
    y: number;
    r: number;
    life: number;
    maxLife: number;
    /** 预渲染的折射水珠缓存（背景静态时每颗只需算一次） */
    cache: HTMLCanvasElement | null;
}

interface TrailPoint {
    x: number;
    y: number;
    /** 引擎时间（秒），用于精确年龄渐隐 */
    t: number;
}

interface Runner {
    x0: number;
    x: number;
    y: number;
    r: number;
    vy: number;
    phase: number;
    wobbleFreq: number;
    /** stall=吸附停滞（极缓慢下渗）；slip=加速滑行 */
    mode: 'stall' | 'slip';
    timer: number;
    trail: TrailPoint[];
}

/** 预渲染一颗玻璃水珠 sprite（中心透明 → 边缘水痕 + 下缘阴影 + 左上高光） */
function makeSprite(): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const c = document.createElement('canvas');
    c.width = 48;
    c.height = 48;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    const cx = 24;
    const cy = 24;
    const r = 16;
    const body = ctx.createRadialGradient(cx, cy, r * 0.2, cx, cy, r);
    body.addColorStop(0, 'rgba(205, 228, 250, 0.04)');
    body.addColorStop(0.72, 'rgba(205, 228, 250, 0.09)');
    body.addColorStop(0.92, 'rgba(222, 240, 255, 0.26)');
    body.addColorStop(1, 'rgba(235, 246, 255, 0.38)');
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.fill();
    // 下缘阴影：水珠受重力下坠的体积感
    const shade = ctx.createRadialGradient(cx, cy + r * 0.45, 1, cx, cy + r * 0.45, r * 0.75);
    shade.addColorStop(0, 'rgba(8, 14, 30, 0.16)');
    shade.addColorStop(1, 'rgba(8, 14, 30, 0)');
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.45, r * 0.75, 0, TAU);
    ctx.fill();
    // 左上高光
    ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.beginPath();
    ctx.ellipse(cx - r * 0.32, cy - r * 0.38, r * 0.18, r * 0.12, -0.6, 0, TAU);
    ctx.fill();
    return c;
}

export class WindowRainSystem implements ParticleSystem {
    readonly id = 'window-rain';
    readonly layer = 'foreground' as const;
    private beads: Bead[] = [];
    private runners: Runner[] = [];
    private sprite = makeSprite();
    private lastRefraction: RefractionSource | null = null;

    applies(scene: WeatherScene): boolean {
        const t = scene.precip?.type;
        return t === 'rain' || t === 'sleet';
    }

    targetCount(scene: WeatherScene): number {
        return levelOf(WINDOW_RAIN.beadBaseCount, scene.precip?.level ?? 1);
    }

    /** 场景离开雨/雨夹雪时由引擎调用：清空水珠/滑滴与轨迹 */
    deactivate(env: SceneEnv): void {
        this.beads = [];
        this.runners = [];
        void env;
    }

    update(env: SceneEnv, scene: WeatherScene, budget: number): void {
        const level = scene.precip?.level ?? 1;

        // 折射源更换（切换壁纸）→ 静态水珠缓存全部失效，按新背景重建
        if (env.refraction !== this.lastRefraction) {
            this.lastRefraction = env.refraction;
            for (const b of this.beads) b.cache = null;
        }

        // 静态水珠
        const target = Math.floor(budget);
        while (this.beads.length < target) {
            this.beads.push(this.spawnBead(env));
        }
        while (this.beads.length > target) {
            this.beads.pop();
        }
        for (const b of this.beads) {
            b.life += env.dt;
            if (b.life >= b.maxLife) {
                Object.assign(b, this.spawnBead(env));
            }
        }

        // 滑落水滴（数量随雨级与密度，内部自管）
        const runnerTarget = Math.round(levelOf(WINDOW_RAIN.runnerBaseCount, level) * env.density);
        while (this.runners.length < runnerTarget) {
            this.runners.push(this.spawnRunner(env));
        }
        while (this.runners.length > runnerTarget) {
            this.runners.pop();
        }
        this.slideRunners(env);
    }

    private slideRunners(env: SceneEnv): void {
        const cutoff = env.time - WINDOW_RAIN.trailLifetimeSec;
        for (const r of this.runners) {
            if (!r) continue;
            r.timer -= env.dt;
            if (r.timer <= 0) {
                if (r.mode === 'stall') {
                    r.mode = 'slip';
                    r.timer = rand(
                        WINDOW_RAIN.slipSeconds[0] ?? 0.5,
                        WINDOW_RAIN.slipSeconds[1] ?? 1.6
                    );
                } else {
                    r.mode = 'stall';
                    r.timer = rand(
                        WINDOW_RAIN.stallSeconds[0] ?? 0.8,
                        WINDOW_RAIN.stallSeconds[1] ?? 3
                    );
                }
            }
            // 停滞时仍以 6% 速度缓慢下渗，滑行时全速；滑行时缓慢蒸发缩小
            const slipping = r.mode === 'slip';
            const vy = r.vy * (slipping ? 1 : 0.06);
            r.x = r.x0 + Math.sin(env.time * r.wobbleFreq + r.phase) * WINDOW_RAIN.wobbleAmplitude;
            r.y += vy * env.dt;
            if (slipping) r.r = Math.max(1.2, r.r - r.r * 0.12 * env.dt);
            // 记录轨迹点：仅明显移动时（避免停滞期原地堆积），并裁掉过期点
            const last = r.trail[r.trail.length - 1];
            if (!last || Math.hypot(r.x - last.x, r.y - last.y) >= WINDOW_RAIN.trailMinMovePx) {
                r.trail.push({ x: r.x, y: r.y, t: env.time });
            }
            while (r.trail.length > 0 && (r.trail[0]?.t ?? 0) < cutoff) {
                r.trail.shift();
            }
            if (r.y > env.height + 10) {
                Object.assign(r, this.spawnRunner(env));
            }
        }
    }

    private spawnBead(env: SceneEnv): Bead {
        const [rMin, rMax] = WINDOW_RAIN.beadRadius;
        return {
            x: rand(0, env.width),
            y: rand(0, env.height),
            r: rand(rMin, rMax),
            life: 0,
            maxLife: rand(6, 16),
            cache: null,
        };
    }

    private spawnRunner(env: SceneEnv): Runner {
        const [rMin, rMax] = WINDOW_RAIN.runnerRadius;
        const [sMin, sMax] = WINDOW_RAIN.runnerSpeed;
        const x0 = rand(16, Math.max(17, env.width - 16));
        return {
            x0,
            x: x0,
            y: rand(-50, env.height * 0.4),
            r: rand(rMin, rMax),
            vy: rand(sMin, sMax),
            phase: rand(0, TAU),
            wobbleFreq: rand(1.1, 2.2),
            mode: Math.random() < 0.5 ? 'stall' : 'slip',
            timer: rand(0.4, 1.6),
            trail: [],
        };
    }

    render(ctx: CanvasRenderingContext2D, env: SceneEnv): void {
        // 滑痕：逐段按年龄平方渐隐（新亮旧淡，精确消失无残影）
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = 'rgba(214, 233, 252, 1)';
        const life = WINDOW_RAIN.trailLifetimeSec;
        for (const r of this.runners) {
            if (!r || r.trail.length < 2) continue;
            ctx.lineWidth = r.r * 0.9;
            const trail = r.trail;
            for (let i = 1; i < trail.length; i++) {
                const prev = trail[i - 1];
                const cur = trail[i];
                if (!prev || !cur) continue;
                const age = env.time - cur.t;
                const k = Math.max(0, 1 - age / life);
                ctx.globalAlpha = k * k * WINDOW_RAIN.trailAlpha;
                ctx.beginPath();
                ctx.moveTo(prev.x, prev.y);
                ctx.lineTo(cur.x, cur.y);
                ctx.stroke();
            }
        }
        // 静态水珠：生命周期两端渐隐（折射缓存按需构建）
        for (const b of this.beads) {
            if (!b) continue;
            const t = b.life / b.maxLife;
            const envelope = t < 0.12 ? t / 0.12 : t > 0.8 ? Math.max(0, (1 - t) / 0.2) : 1;
            const cache = b.cache ?? this.buildBeadCache(env, b);
            b.cache = cache;
            if (!cache) continue;
            ctx.globalAlpha = envelope;
            ctx.drawImage(cache, b.x - b.r - 1, b.y - b.r - 1, b.r * 2 + 2, b.r * 2 + 2);
        }
        // 滑落水滴：折射实时采样（数量有限）或 sprite
        let refracted = 0;
        for (const r of this.runners) {
            if (!r) continue;
            const sample = env.refraction && refracted < WINDOW_RAIN.refractRunnerCap;
            if (sample) refracted++;
            const cache = sample ? this.buildDropletCache(env, r.x, r.y, r.r) : null;
            ctx.globalAlpha = 0.9;
            if (cache) {
                ctx.drawImage(cache, r.x - r.r - 1, r.y - r.r - 1, r.r * 2 + 2, r.r * 2 + 2);
            } else if (this.sprite) {
                ctx.drawImage(this.sprite, r.x - r.r, r.y - r.r, r.r * 2, r.r * 2);
            }
            ctx.globalAlpha = 0.45;
            ctx.fillStyle = 'rgba(240, 248, 255, 1)';
            ctx.beginPath();
            ctx.arc(r.x - r.r * 0.3, r.y - r.r * 0.35, r.r * 0.22, 0, TAU);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
    }

    /**
     * 构建一颗水珠的折射缓存（RainyDay 技法：把背景中该点垂直翻转、
     * 缩小的区域裁剪进水滴圆内，再叠边缘暗环/底部亮弧/高光）。
     * 静态水珠只算一次；无折射源返回 null（退化为 sprite）。
     */
    private buildBeadCache(env: SceneEnv, b: Bead): HTMLCanvasElement | null {
        return this.buildDropletCache(env, b.x, b.y, b.r);
    }

    private buildDropletCache(
        env: SceneEnv,
        x: number,
        y: number,
        r: number
    ): HTMLCanvasElement | null {
        const size = Math.ceil(r * 2) + 2;
        if (size <= 2) return null;
        if (typeof document === 'undefined') return null;
        const c = document.createElement('canvas');
        c.width = size;
        c.height = size;
        const cx2 = c.getContext('2d');
        if (!cx2) return null;
        const c0 = size / 2;

        const ref = env.refraction;
        if (ref && ref.width > 0 && ref.height > 0 && env.width > 0 && env.height > 0) {
            // cover 映射：视口坐标 → 源图像素
            const scale = Math.max(ref.width / env.width, ref.height / env.height);
            const dispW = ref.width / scale;
            const dispH = ref.height / scale;
            const offX = (env.width - dispW) / 2;
            const offY = (env.height - dispH) / 2;
            const sx = (x - offX) / scale;
            const sy = (y - offY) / scale;
            const flipSy = ref.height - sy;
            const zoom = WINDOW_RAIN.refractZoom;
            const rw = (r * 2 * zoom) / scale;
            const rh = (r * 2 * zoom) / scale;
            cx2.save();
            cx2.beginPath();
            cx2.arc(c0, c0, r, 0, TAU);
            cx2.clip();
            cx2.translate(c0, c0);
            cx2.scale(1, -1);
            try {
                cx2.drawImage(
                    ref.image,
                    sx - rw / 2,
                    flipSy - rh / 2,
                    rw,
                    rh,
                    -r,
                    -r,
                    r * 2,
                    r * 2
                );
            } catch {
                // 源未就绪等异常：留空，仅着色
            }
            cx2.restore();
        }

        // 玻璃着色：边缘暗环 + 顶部暗月牙 + 底部亮弧 + 左上高光
        const rim = cx2.createRadialGradient(c0, c0, r * 0.55, c0, c0, r);
        rim.addColorStop(0, 'rgba(10, 16, 30, 0)');
        rim.addColorStop(0.78, 'rgba(10, 16, 30, 0.08)');
        rim.addColorStop(0.96, 'rgba(226, 240, 255, 0.2)');
        rim.addColorStop(1, 'rgba(235, 246, 255, 0.34)');
        cx2.fillStyle = rim;
        cx2.beginPath();
        cx2.arc(c0, c0, r, 0, TAU);
        cx2.fill();
        const lens = cx2.createLinearGradient(0, c0 - r, 0, c0 + r);
        lens.addColorStop(0, 'rgba(8, 14, 30, 0.16)');
        lens.addColorStop(0.55, 'rgba(8, 14, 30, 0)');
        lens.addColorStop(1, 'rgba(235, 246, 255, 0.14)');
        cx2.fillStyle = lens;
        cx2.beginPath();
        cx2.arc(c0, c0, r, 0, TAU);
        cx2.fill();
        cx2.fillStyle = 'rgba(255, 255, 255, 0.5)';
        cx2.beginPath();
        cx2.ellipse(c0 - r * 0.34, c0 - r * 0.4, r * 0.16, r * 0.1, -0.6, 0, TAU);
        cx2.fill();
        return c;
    }
}
