/**
 * 大气层粒子插件：雾/霾（灰/黄）、沙尘（含黄尘幕）、晴天光尘、大风风线
 */

import { ATMOS, WIND } from '../fxConfig';
import type { ParticleSystem, SceneEnv, WeatherScene } from '../types';
import { levelOf, rand, TAU, wrapX } from './util';

/** 雾团：大半径径向渐变随风横漂 + 整体薄幕 */
interface FogBlob {
    x: number;
    y: number;
    r: number;
    drift: number;
    alpha: number;
}

export class FogSystem implements ParticleSystem {
    readonly id = 'fog';
    readonly layer = 'background' as const;
    private blobs: FogBlob[] = [];

    applies(scene: WeatherScene): boolean {
        return scene.fog !== null;
    }

    targetCount(scene: WeatherScene): number {
        return levelOf(ATMOS.fogBlobBase, scene.fog?.level ?? 1);
    }

    update(env: SceneEnv, scene: WeatherScene, budget: number): void {
        const target = Math.floor(budget);
        while (this.blobs.length < target) {
            this.blobs.push(this.spawn(env));
        }
        while (this.blobs.length > target) {
            this.blobs.pop();
        }
        for (const b of this.blobs) {
            b.x += (env.windX * 46 + b.drift) * env.dt;
            if (b.x < -b.r) b.x = env.width + b.r;
            if (b.x > env.width + b.r) b.x = -b.r;
        }
    }

    private spawn(env: SceneEnv): FogBlob {
        return {
            x: rand(0, env.width),
            y: rand(env.height * 0.2, env.height * 1.05),
            r: rand(env.width * 0.22, env.width * 0.42),
            drift: rand(-8, 8),
            alpha: rand(0.05, 0.13),
        };
    }

    render(ctx: CanvasRenderingContext2D, env: SceneEnv, scene: WeatherScene): void {
        const tint = scene.fog?.tint ?? 'gray';
        const rgb = tint === 'yellow' ? '205, 185, 135' : '200, 210, 225';
        for (const b of this.blobs) {
            const gradient = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
            gradient.addColorStop(0, `rgba(${rgb}, ${b.alpha})`);
            gradient.addColorStop(1, `rgba(${rgb}, 0)`);
            ctx.fillStyle = gradient;
            ctx.fillRect(b.x - b.r, b.y - b.r, b.r * 2, b.r * 2);
        }
        // 整体薄幕
        const veilAlpha = levelOf(ATMOS.fogVeilAlpha, scene.fog?.level ?? 1);
        ctx.fillStyle = `rgba(${rgb}, ${veilAlpha})`;
        ctx.fillRect(0, 0, env.width, env.height);
    }
}

interface SandGrain {
    x: number;
    y: number;
    len: number;
    speed: number;
    alpha: number;
}

export class SandSystem implements ParticleSystem {
    readonly id = 'sand';
    readonly layer = 'background' as const;
    private grains: SandGrain[] = [];

    applies(scene: WeatherScene): boolean {
        return scene.sand !== null;
    }

    targetCount(scene: WeatherScene): number {
        return levelOf(ATMOS.sandBaseCount, scene.sand?.level ?? 1);
    }

    update(env: SceneEnv, _scene: WeatherScene, budget: number): void {
        const target = Math.floor(budget);
        while (this.grains.length < target) {
            this.grains.push(this.spawn(env));
        }
        while (this.grains.length > target) {
            this.grains.pop();
        }
        for (const g of this.grains) {
            if (!g) continue;
            g.x += env.windX * g.speed * env.dt;
            g.y += (26 + g.speed * 0.08) * env.dt;
            if (g.y > env.height) {
                g.y = rand(-20, 0);
                g.x = wrapX(g.x, env.width);
            } else if (g.x < -60 || g.x > env.width + 60) {
                g.x = wrapX(g.x, env.width);
            }
        }
    }

    private spawn(env: SceneEnv): SandGrain {
        return {
            x: rand(0, env.width),
            y: rand(0, env.height),
            len: rand(5, 16),
            speed: rand(300, 560),
            alpha: rand(0.12, 0.3),
        };
    }

    render(ctx: CanvasRenderingContext2D, env: SceneEnv, scene: WeatherScene): void {
        ctx.strokeStyle = 'rgba(212, 180, 132, 0.55)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        for (const g of this.grains) {
            ctx.globalAlpha = g.alpha;
            ctx.moveTo(g.x, g.y);
            ctx.lineTo(g.x - Math.sign(env.windX || 1) * g.len, g.y - 3);
        }
        ctx.globalAlpha = 1;
        ctx.stroke();
        // 黄尘幕：沙尘等级越高越浑浊
        const veilAlpha = levelOf(ATMOS.sandVeilAlpha, scene.sand?.level ?? 1);
        ctx.fillStyle = `rgba(186, 154, 100, ${veilAlpha})`;
        ctx.fillRect(0, 0, env.width, env.height);
    }
}

/** 晴天白天光尘：稀疏暖色微粒，正弦呼吸 */
interface Mote {
    x: number;
    y: number;
    r: number;
    phase: number;
    freq: number;
}

export class MotesSystem implements ParticleSystem {
    readonly id = 'motes';
    readonly layer = 'foreground' as const;
    private motes: Mote[] = [];

    applies(scene: WeatherScene): boolean {
        return scene.motes;
    }

    targetCount(_scene: WeatherScene): number {
        return ATMOS.motesBaseCount;
    }

    update(env: SceneEnv, _scene: WeatherScene, budget: number): void {
        const target = Math.floor(budget);
        while (this.motes.length < target) {
            this.motes.push({
                x: rand(0, env.width),
                y: rand(0, env.height),
                r: rand(0.8, 2),
                phase: rand(0, TAU),
                freq: rand(0.25, 0.7),
            });
        }
        while (this.motes.length > target) {
            this.motes.pop();
        }
        for (const m of this.motes) {
            m.x += env.windX * 24 * env.dt + Math.sin(env.time * 0.4 + m.phase) * 8 * env.dt;
            m.y += (Math.sin(env.time * 0.3 + m.phase * 1.3) * 7 - 3) * env.dt;
            if (m.y < -8) m.y = env.height + 8;
            if (m.x < -8) m.x = env.width + 8;
            if (m.x > env.width + 8) m.x = -8;
        }
    }

    render(ctx: CanvasRenderingContext2D, env: SceneEnv): void {
        ctx.save();
        ctx.fillStyle = '#ffe9b8';
        for (const m of this.motes) {
            const a = (Math.sin(env.time * m.freq + m.phase) + 1) / 2;
            ctx.globalAlpha = a * 0.35;
            ctx.beginPath();
            ctx.arc(m.x, m.y, m.r, 0, TAU);
            ctx.fill();
        }
        ctx.restore();
    }
}

/** 大风风线：无降水/沙尘/雾时随强风掠过的淡白气流弧 */
interface WindStreak {
    x: number;
    y: number;
    len: number;
    speed: number;
    alpha: number;
    curve: number;
}

export class WindStreaksSystem implements ParticleSystem {
    readonly id = 'wind-streaks';
    readonly layer = 'background' as const;
    private streaks: WindStreak[] = [];

    applies(scene: WeatherScene): boolean {
        return (
            scene.wind.strength >= WIND.streakStrengthMin &&
            scene.precip === null &&
            scene.sand === null &&
            scene.fog === null
        );
    }

    targetCount(scene: WeatherScene): number {
        // 风越大风线越密
        return Math.round(4 + scene.wind.strength * 8);
    }

    update(env: SceneEnv, _scene: WeatherScene, budget: number): void {
        const target = Math.floor(budget);
        while (this.streaks.length < target) {
            this.streaks.push(this.spawn(env, true));
        }
        while (this.streaks.length > target) {
            this.streaks.pop();
        }
        for (let i = 0; i < this.streaks.length; i++) {
            const s = this.streaks[i];
            if (!s) continue;
            s.x += env.windX * s.speed * env.dt;
            s.y += Math.sin(env.time * 1.3 + s.curve) * 30 * env.dt;
            if (s.x < -s.len * 2 || s.x > env.width + s.len * 2) {
                this.streaks[i] = this.spawn(env, false);
            }
        }
    }

    private spawn(env: SceneEnv, anywhere: boolean): WindStreak {
        return {
            x: anywhere
                ? rand(0, env.width)
                : env.windX >= 0
                  ? -rand(60, 240)
                  : env.width + rand(60, 240),
            y: rand(0, env.height),
            len: rand(70, 190),
            speed: rand(420, 760),
            alpha: rand(0.05, 0.11),
            curve: rand(0, TAU),
        };
    }

    render(ctx: CanvasRenderingContext2D, env: SceneEnv): void {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (const s of this.streaks) {
            ctx.globalAlpha = s.alpha;
            const dir = Math.sign(env.windX || 1);
            ctx.moveTo(s.x, s.y);
            ctx.quadraticCurveTo(s.x - dir * s.len * 0.5, s.y - 8, s.x - dir * s.len, s.y);
        }
        ctx.globalAlpha = 1;
        ctx.stroke();
    }
}
