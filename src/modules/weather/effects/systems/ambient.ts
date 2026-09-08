/**
 * 季节氛围层粒子插件：花瓣（春）/ 绿叶 / 枯叶（秋）/ 萤火虫（夏夜）/ 雪末霜尘（冬）
 *
 * 所有系统共用 SceneEnv 的风场：花瓣/落叶被风主导漂移并翻滚，
 * 萤火虫缓慢随风漂移，雪末几乎全速随风疾驰。
 * 季节 → 氛围种类的映射在 fxConfig.AMBIENT.seasonTable，改表即改行为。
 */

import { AMBIENT } from '../fxConfig';
import type { AmbientKind, ParticleSystem, SceneEnv, WeatherScene } from '../types';
import { levelOf, pick, rand, TAU, wrapX } from './util';

const PETAL_COLORS = ['#ffc9d8', '#ffd9e3', '#fff1f4', '#f8b5c8'];
const LEAFLET_COLORS = ['#7cbf5a', '#95d178', '#5da845', '#8ccf6b'];
const DRY_LEAF_COLORS = ['#c98a3d', '#b5651d', '#8b4513', '#a0522d', '#d9a441'];

/** 漂浮物（花瓣/叶片共用结构；leaf 区分叶片与花瓣的画法） */
interface Floater {
    x: number;
    y: number;
    size: number;
    rot: number;
    rotSpeed: number;
    vy: number;
    phase: number;
    freq: number;
    color: string;
    leaf: boolean;
}

/** 环绕回卷边界（粒子完全离开可视区外沿的余量） */
const FLOATER_WRAP_MARGIN = 80;

abstract class FloaterSystem implements ParticleSystem {
    readonly layer = 'foreground' as const;
    /** 系统 id 直接取氛围种类，子类无需重复声明 */
    get id(): string {
        return this.kind();
    }

    protected floaters: Floater[] = [];
    protected abstract kind(): AmbientKind;
    /** 生成一个粒子（子类决定颜色/大小/花瓣或叶片），横向全宽均匀分布 */
    protected abstract createFloater(env: SceneEnv): Floater;
    /** 单个粒子绘制 */
    protected abstract drawOne(ctx: CanvasRenderingContext2D, f: Floater): void;

    applies(scene: WeatherScene): boolean {
        return scene.ambient?.kind === this.kind();
    }

    targetCount(scene: WeatherScene): number {
        const level = scene.ambient?.level ?? 1;
        const share = scene.ambient?.share ?? 1;
        return Math.round(levelOf(AMBIENT.baseCount[this.kind()], level) * share);
    }

    update(env: SceneEnv, _scene: WeatherScene, budget: number): void {
        const target = Math.floor(budget);
        while (this.floaters.length < target) {
            this.floaters.push(this.createFloater(env));
        }
        while (this.floaters.length > target) {
            this.floaters.pop();
        }
        for (const f of this.floaters) {
            if (!f) continue;
            this.step(env, f);
            if (f.y - f.size > env.height + 20) {
                // 底部离开 → 回到顶部，横向环绕回卷保持全宽均匀
                f.y = rand(-60, -10);
                f.x = wrapX(f.x + rand(-40, 40), env.width, FLOATER_WRAP_MARGIN);
            } else if (f.x < -FLOATER_WRAP_MARGIN || f.x > env.width + FLOATER_WRAP_MARGIN) {
                // 侧向离开 → 环绕到另一侧（保持高度）
                f.x = wrapX(f.x, env.width, FLOATER_WRAP_MARGIN);
            }
        }
    }

    /** 默认漂浮运动：下沉 + 风漂移 + 正弦摆动 + 翻滚 */
    protected step(env: SceneEnv, f: Floater): void {
        f.y += f.vy * env.gust * env.dt;
        f.x += env.windX * 150 * env.dt + Math.sin(env.time * f.freq + f.phase) * 34 * env.dt;
        f.rot += f.rotSpeed * env.dt;
    }

    render(ctx: CanvasRenderingContext2D, env: SceneEnv): void {
        void env;
        for (const f of this.floaters) {
            ctx.save();
            ctx.translate(f.x, f.y);
            ctx.rotate(f.rot);
            this.drawOne(ctx, f);
            ctx.restore();
        }
    }

    protected baseFloater(
        env: SceneEnv,
        minSize: number,
        maxSize: number,
        fall: (size: number) => number,
        colors: readonly string[],
        leaf: boolean
    ): Floater {
        const size = rand(minSize, maxSize);
        return {
            x: rand(-40, env.width + 40),
            y: rand(-env.height, env.height * 0.6),
            size,
            rot: rand(0, TAU),
            rotSpeed: rand(-2.4, 2.4),
            vy: fall(size),
            phase: rand(0, TAU),
            freq: rand(0.7, 1.7),
            color: pick(colors),
            leaf,
        };
    }

    /** 叶片画法：椭圆 + 主叶脉 */
    protected drawLeaf(ctx: CanvasRenderingContext2D, f: Floater, squish = 0.55): void {
        ctx.fillStyle = f.color;
        ctx.beginPath();
        ctx.ellipse(0, 0, f.size, f.size * squish, 0, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.18)';
        ctx.lineWidth = Math.max(0.6, f.size * 0.08);
        ctx.beginPath();
        ctx.moveTo(-f.size, 0);
        ctx.lineTo(f.size, 0);
        ctx.stroke();
    }
}

/** 春：零星花瓣（占 1-春季嫩叶比）+ 嫩绿新叶 */
export class PetalsSystem extends FloaterSystem {
    protected kind(): AmbientKind {
        return 'petals';
    }

    protected createFloater(env: SceneEnv): Floater {
        const isLeaf = Math.random() < AMBIENT.springLeafletShare;
        return this.baseFloater(
            env,
            2.6,
            5.6,
            size => 22 + size * 5,
            isLeaf ? LEAFLET_COLORS : PETAL_COLORS,
            isLeaf
        );
    }

    protected drawOne(ctx: CanvasRenderingContext2D, f: Floater): void {
        if (f.leaf) {
            this.drawLeaf(ctx, f, 0.5);
        } else {
            // 花瓣：略带尖端的水滴椭圆
            ctx.fillStyle = f.color;
            ctx.beginPath();
            ctx.ellipse(0, 0, f.size, f.size * 0.6, 0, 0, TAU);
            ctx.fill();
        }
    }
}

/** 绿叶（季节表可切换到的独立种类） */
export class GreenLeavesSystem extends FloaterSystem {
    protected kind(): AmbientKind {
        return 'green-leaves';
    }

    protected createFloater(env: SceneEnv): Floater {
        return this.baseFloater(env, 3.4, 6.4, size => 26 + size * 5, LEAFLET_COLORS, true);
    }

    protected drawOne(ctx: CanvasRenderingContext2D, f: Floater): void {
        this.drawLeaf(ctx, f);
    }
}

/** 秋：多色枯叶，更大、翻滚更剧烈、落得更快 */
export class DryLeavesSystem extends FloaterSystem {
    protected kind(): AmbientKind {
        return 'dry-leaves';
    }

    protected createFloater(env: SceneEnv): Floater {
        const f = this.baseFloater(env, 4, 8, size => 34 + size * 4.5, DRY_LEAF_COLORS, true);
        f.rotSpeed = rand(-3.4, 3.4);
        return f;
    }

    protected step(env: SceneEnv, f: Floater): void {
        super.step(env, f);
        // 枯叶颤动更强：叠加高频摆动
        f.x += Math.sin(env.time * f.freq * 2.6 + f.phase) * 26 * env.dt;
    }

    protected drawOne(ctx: CanvasRenderingContext2D, f: Floater): void {
        this.drawLeaf(ctx, f, 0.62);
    }
}

/** 夏夜萤火虫：光斑呼吸闪烁、缓慢随风漂移 */
interface Firefly {
    x: number;
    y: number;
    phase: number;
    blinkFreq: number;
    wanderPhase: number;
}

export class FirefliesSystem implements ParticleSystem {
    readonly id = 'fireflies';
    readonly layer = 'foreground' as const;
    private flies: Firefly[] = [];

    applies(scene: WeatherScene): boolean {
        return scene.ambient?.kind === 'fireflies';
    }

    targetCount(scene: WeatherScene): number {
        const share = scene.ambient?.share ?? 1;
        return Math.round(levelOf(AMBIENT.baseCount.fireflies, scene.ambient?.level ?? 1) * share);
    }

    update(env: SceneEnv, _scene: WeatherScene, budget: number): void {
        const target = Math.floor(budget);
        while (this.flies.length < target) {
            this.flies.push({
                x: rand(0, env.width),
                y: rand(env.height * 0.15, env.height * 0.9),
                phase: rand(0, TAU),
                blinkFreq: rand(0.5, 1.4),
                wanderPhase: rand(0, TAU),
            });
        }
        while (this.flies.length > target) {
            this.flies.pop();
        }
        for (const f of this.flies) {
            // 随风缓漂 + 布朗式游走
            f.x += env.windX * 34 * env.dt + Math.sin(env.time * 0.6 + f.wanderPhase) * 14 * env.dt;
            f.y += Math.cos(env.time * 0.45 + f.wanderPhase * 1.7) * 10 * env.dt;
            // 环绕回绕，避免飘出屏幕
            if (f.x < -20) f.x = env.width + 20;
            if (f.x > env.width + 20) f.x = -20;
            f.y = Math.min(Math.max(f.y, 10), env.height - 10);
        }
    }

    render(ctx: CanvasRenderingContext2D, env: SceneEnv): void {
        ctx.save();
        for (const f of this.flies) {
            const blink = Math.sin(env.time * f.blinkFreq + f.phase);
            const alpha = Math.pow(Math.max(0, blink), 2) * 0.9;
            if (alpha < 0.02) continue;
            ctx.globalAlpha = alpha;
            ctx.fillStyle = '#d8f0a0';
            ctx.shadowColor = 'rgba(216, 240, 160, 0.9)';
            ctx.shadowBlur = 12;
            ctx.beginPath();
            ctx.arc(f.x, f.y, 1.8, 0, TAU);
            ctx.fill();
        }
        ctx.restore();
    }
}

/** 冬：大风无降雪时吹起的雪末霜尘，近乎全速随风疾驰 */
interface DustStreak {
    x: number;
    y: number;
    len: number;
    speed: number;
    alpha: number;
}

export class SnowDustSystem implements ParticleSystem {
    readonly id = 'snow-dust';
    readonly layer = 'foreground' as const;
    private streaks: DustStreak[] = [];

    applies(scene: WeatherScene): boolean {
        return scene.ambient?.kind === 'snow-dust';
    }

    targetCount(scene: WeatherScene): number {
        const share = scene.ambient?.share ?? 1;
        return Math.round(
            levelOf(AMBIENT.baseCount['snow-dust'], scene.ambient?.level ?? 1) * share
        );
    }

    update(env: SceneEnv, _scene: WeatherScene, budget: number): void {
        const target = Math.floor(budget);
        while (this.streaks.length < target) {
            this.streaks.push(this.spawn(env));
        }
        while (this.streaks.length > target) {
            this.streaks.pop();
        }
        for (const s of this.streaks) {
            if (!s) continue;
            s.x += env.windX * s.speed * env.dt;
            s.y += (Math.sin(env.time + s.len) * 12 + 18) * env.dt;
            if (s.y > env.height) {
                s.y = rand(-20, 0);
                s.x = wrapX(s.x, env.width);
            } else if (s.x < -60 || s.x > env.width + 60) {
                s.x = wrapX(s.x, env.width);
            }
        }
    }

    private spawn(env: SceneEnv): DustStreak {
        return {
            x: rand(0, env.width),
            y: rand(0, env.height),
            len: rand(6, 18),
            speed: rand(260, 460),
            alpha: rand(0.08, 0.22),
        };
    }

    render(ctx: CanvasRenderingContext2D, env: SceneEnv): void {
        ctx.strokeStyle = 'rgba(240, 246, 255, 0.5)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (const s of this.streaks) {
            ctx.globalAlpha = s.alpha;
            ctx.moveTo(s.x, s.y);
            ctx.lineTo(s.x - Math.sign(env.windX || 1) * s.len, s.y - 2);
        }
        ctx.globalAlpha = 1;
        ctx.stroke();
    }
}
