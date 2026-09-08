/**
 * 降水粒子插件：雨 / 雪 / 雨夹雪 / 冰雹
 *
 * - 雨夹雪 = RainSystem + SnowSystem 按 sleetRainShare 分摊预算
 * - 冰雹场景 = 雨（baseCount.hail）+ 稀少冰雹粒（hailStoneCount，落底反弹）
 * - 落底行为：雨按概率触发水花服务；雪推进引擎积雪高度
 */

import { PRECIP } from '../fxConfig';
import type { ParticleSystem, SceneEnv, WeatherScene } from '../types';
import { levelOf, rand, wrapX } from './util';

interface Raindrop {
    x: number;
    y: number;
    len: number;
    speed: number;
    alpha: number;
}

/** 雨丝透明度分档（单次 stroke 无法逐段透明，按每滴 alpha 分桶描边） */
const RAIN_ALPHA_BUCKETS = [
    { min: 0, max: 0.7, alpha: 0.22 },
    { min: 0.7, max: 0.85, alpha: 0.34 },
    { min: 0.85, max: 2, alpha: 0.46 },
] as const;

export class RainSystem implements ParticleSystem {
    readonly id = 'rain';
    readonly layer = 'background' as const;
    private drops: Raindrop[] = [];

    applies(scene: WeatherScene): boolean {
        return (
            scene.precip?.type === 'rain' ||
            scene.precip?.type === 'sleet' ||
            scene.precip?.type === 'hail'
        );
    }

    targetCount(scene: WeatherScene): number {
        const type = scene.precip?.type;
        const level = scene.precip?.level ?? 1;
        if (type === 'sleet')
            return Math.floor(levelOf(PRECIP.baseCount.sleet, level) * PRECIP.sleetRainShare);
        return levelOf(PRECIP.baseCount.rain, level);
    }

    update(env: SceneEnv, scene: WeatherScene, budget: number): void {
        const level = scene.precip?.level ?? 1;
        const target = Math.floor(budget);
        const base = levelOf(PRECIP.rainSpeed, level);
        while (this.drops.length < target) {
            this.drops.push(this.spawn(env));
        }
        while (this.drops.length > target) {
            this.drops.pop();
        }
        const splashProb = levelOf(PRECIP.splashProbability, level);
        for (const d of this.drops) {
            if (!d) continue;
            const vx = env.windX * 260;
            d.x += vx * env.dt;
            d.y += d.speed * base * env.gust * env.dt;
            if (d.y > env.height) {
                if (Math.random() < splashProb) {
                    env.services.splash(d.x, env.height, level);
                }
                // 回到顶部并横向环绕回卷：保持全宽均匀覆盖，避免下风侧枯竭
                d.y = rand(-140, -10);
                d.x = wrapX(d.x + rand(-40, 40), env.width);
                continue;
            }
            if (d.x < -60 || d.x > env.width + 60) {
                d.x = wrapX(d.x, env.width);
            }
        }
    }

    private spawn(env: SceneEnv): Raindrop {
        return {
            x: rand(-40, env.width + 40),
            y: rand(-env.height, 0),
            len: rand(10, 22),
            speed: rand(0.85, 1.25),
            alpha: rand(0.55, 1),
        };
    }

    render(ctx: CanvasRenderingContext2D, env: SceneEnv, scene: WeatherScene): void {
        const base = levelOf(PRECIP.rainSpeed, scene.precip?.level ?? 1);
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(198, 217, 244, 1)';
        ctx.lineWidth = 1.35;
        for (const bucket of RAIN_ALPHA_BUCKETS) {
            ctx.globalAlpha = bucket.alpha;
            ctx.beginPath();
            for (const d of this.drops) {
                if (!d || d.alpha < bucket.min || d.alpha >= bucket.max) continue;
                const vx = env.windX * 260;
                const vy = d.speed * base * env.gust;
                const speed = Math.max(1, Math.hypot(vx, vy));
                // 运动模糊拖尾：长度 ∝ 每帧真实位移 × 拉伸，再带个体差异
                const len = Math.max(9, Math.min(44, speed * env.dt * 2.4)) * (d.len / 16);
                const scale = len / speed;
                ctx.moveTo(d.x, d.y);
                ctx.lineTo(d.x - vx * scale, d.y - vy * scale);
            }
            ctx.stroke();
        }
        ctx.globalAlpha = 1;
        ctx.restore();
    }
}

interface Snowflake {
    x: number;
    y: number;
    r: number;
    speed: number;
    phase: number;
    freq: number;
    alpha: number;
}

export class SnowSystem implements ParticleSystem {
    readonly id = 'snow';
    readonly layer = 'background' as const;
    private flakes: Snowflake[] = [];

    applies(scene: WeatherScene): boolean {
        return scene.precip?.type === 'snow' || scene.precip?.type === 'sleet';
    }

    targetCount(scene: WeatherScene): number {
        const type = scene.precip?.type;
        const level = scene.precip?.level ?? 1;
        if (type === 'sleet') {
            return Math.floor(levelOf(PRECIP.baseCount.sleet, level) * (1 - PRECIP.sleetRainShare));
        }
        return levelOf(PRECIP.baseCount.snow, level);
    }

    update(env: SceneEnv, scene: WeatherScene, budget: number): void {
        const target = Math.floor(budget);
        const base = levelOf(PRECIP.snowSpeed, scene.precip?.level ?? 1);
        while (this.flakes.length < target) {
            this.flakes.push(this.spawn(env, true));
        }
        while (this.flakes.length > target) {
            this.flakes.pop();
        }
        for (let i = 0; i < this.flakes.length; i++) {
            const f = this.flakes[i];
            if (!f) continue;
            f.y += f.speed * base * env.gust * env.dt;
            // 雪花对风更敏感（轻），叠加正弦摆动
            f.x += env.windX * 90 * env.dt + Math.sin(env.time * f.freq + f.phase) * 22 * env.dt;
            if (f.y - f.r > env.height) {
                // 落底推进积雪（高度积分由引擎负责，这里只报等级意图）
                this.flakes[i] = this.spawn(env, false);
                continue;
            }
            if (f.x < -30 || f.x > env.width + 30) {
                this.flakes[i] = this.spawn(env, true);
            }
        }
    }

    private spawn(env: SceneEnv, anywhere: boolean): Snowflake {
        void anywhere;
        return {
            x: rand(-20, env.width + 20),
            y: anywhere ? rand(-env.height, 0) : rand(-60, -6),
            r: rand(1, 3.4),
            speed: rand(0.7, 1.35),
            phase: rand(0, Math.PI * 2),
            freq: rand(0.6, 1.6),
            alpha: rand(0.5, 0.95),
        };
    }

    render(ctx: CanvasRenderingContext2D, _env: SceneEnv): void {
        ctx.fillStyle = 'rgba(245, 249, 255, 0.9)';
        ctx.beginPath();
        for (const f of this.flakes) {
            ctx.globalAlpha = f.alpha;
            ctx.moveTo(f.x + f.r, f.y);
            ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        }
        ctx.globalAlpha = 1;
        ctx.fill();
    }
}

interface Hailstone {
    x: number;
    y: number;
    r: number;
    vy: number;
    bounces: number;
}

/** 冰雹下落重力加速度（px/s²），供反弹弧线用 */
const HAIL_GRAVITY = 1600;

export class HailSystem implements ParticleSystem {
    readonly id = 'hail';
    readonly layer = 'background' as const;
    private stones: Hailstone[] = [];

    applies(scene: WeatherScene): boolean {
        return scene.precip?.type === 'hail';
    }

    targetCount(scene: WeatherScene): number {
        return levelOf(PRECIP.hailStoneCount, scene.precip?.level ?? 1);
    }

    update(env: SceneEnv, scene: WeatherScene, budget: number): void {
        const target = Math.floor(budget);
        const baseSpeed = levelOf(PRECIP.hailSpeed, scene.precip?.level ?? 1);
        while (this.stones.length < target) {
            this.stones.push(this.spawn(env, baseSpeed));
        }
        while (this.stones.length > target) {
            this.stones.pop();
        }
        for (let i = 0; i < this.stones.length; i++) {
            const s = this.stones[i];
            if (!s) continue;
            s.vy = Math.min(s.vy + HAIL_GRAVITY * env.dt, baseSpeed * 1.15);
            s.x += env.windX * 140 * env.dt;
            s.y += s.vy * env.gust * env.dt;
            if (s.y + s.r >= env.height) {
                if (s.bounces < 2 && Math.abs(s.vy) > baseSpeed * 0.12) {
                    s.bounces++;
                    s.y = env.height - s.r;
                    s.vy = -s.vy * 0.38;
                } else {
                    this.stones[i] = this.spawn(env, baseSpeed);
                }
                continue;
            }
            if (s.x < -30 || s.x > env.width + 30) {
                this.stones[i] = this.spawn(env, baseSpeed);
            }
        }
    }

    private spawn(env: SceneEnv, baseSpeed: number): Hailstone {
        return {
            x: rand(0, env.width),
            y: rand(-80, -10),
            r: rand(1.6, 3.2),
            vy: baseSpeed * rand(0.85, 1.1),
            bounces: 0,
        };
    }

    render(ctx: CanvasRenderingContext2D, env: SceneEnv): void {
        void env;
        ctx.fillStyle = 'rgba(222, 236, 252, 0.88)';
        ctx.beginPath();
        for (const s of this.stones) {
            ctx.moveTo(s.x + s.r, s.y);
            ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        }
        ctx.fill();
    }
}
