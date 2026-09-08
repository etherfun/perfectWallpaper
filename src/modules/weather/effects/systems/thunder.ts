/**
 * 雷暴插件：枝状闪电网绘 + 全屏压暗脉动 + 玻璃组件增亮联动
 *
 * 交互模型（见 planStrike 剖面）：
 *   - 近雷（概率随 intensity 提升）：canvas 上画枝状闪电（辉光+白芯双描边，
 *     双频闪）+ 全屏压暗脉动（快起缓落）+ body 加 pw-lightning-close（CSS
 *     让玻璃面板 brightness(1.5) + 内发白光，形成"闪电照亮玻璃"对比）
 *   - 远雷：仅 body 加 pw-lightning-far（轻微反光脉冲），无压暗无闪电
 */

import { nextStrikeDelayMs, planStrike } from '../conditions';
import { GUST } from '../fxConfig';
import type { ParticleSystem, Rng, SceneEnv, StrikePlan, WeatherScene } from '../types';

export class ThunderSystem implements ParticleSystem {
    readonly id = 'thunder';
    readonly layer = 'foreground' as const;
    private rng: Rng;
    private plan: StrikePlan | null = null;
    private elapsedMs = 0;
    private countdownMs = 1600; // 场景建立后先给 1.6s 静默再第一道雷

    constructor(rng: Rng = Math.random) {
        this.rng = rng;
    }

    applies(scene: WeatherScene): boolean {
        return scene.thunder !== null;
    }

    targetCount(_scene: WeatherScene): number {
        return 1;
    }

    /** 场景不再含雷暴时由引擎调用：清理 body class 与压暗状态 */
    deactivate(env: SceneEnv): void {
        this.plan = null;
        env.services.veil.alpha = 0;
        document.body.classList.remove('pw-lightning-close', 'pw-lightning-far');
    }

    update(env: SceneEnv, scene: WeatherScene, _budget: number): void {
        const intensity = scene.thunder?.intensity ?? 1;
        if (!this.plan) {
            this.countdownMs -= env.dt * 1000;
            if (this.countdownMs <= 0) {
                this.plan = planStrike(this.rng, intensity, env.width, env.height);
                this.elapsedMs = 0;
                env.services.setBodyClass(this.plan.panelClass, this.plan.panelClassMs);
            }
            env.services.veil.alpha = 0;
            return;
        }

        // 推进当前雷击时间轴
        this.elapsedMs += env.dt * 1000;
        const plan = this.plan;
        env.services.veil.alpha = this.veilAlphaAt(plan, this.elapsedMs);
        if (this.elapsedMs >= plan.totalMs) {
            this.plan = null;
            this.countdownMs = nextStrikeDelayMs(this.rng, intensity);
        }
    }

    /** 压暗剖面：ramp 快起 → 线性缓落（近雷专属，配合组件增亮） */
    private veilAlphaAt(plan: StrikePlan, elapsedMs: number): number {
        const veil = plan.veil;
        if (!veil) return 0;
        if (elapsedMs < veil.rampMs) return veil.peak * (elapsedMs / veil.rampMs);
        const decayed = (elapsedMs - veil.rampMs) / veil.decayMs;
        return Math.max(0, veil.peak * (1 - decayed));
    }

    render(ctx: CanvasRenderingContext2D, env: SceneEnv, _scene: WeatherScene): void {
        const plan = this.plan;
        // 1) 全屏压暗（暗幕盖住粒子与壁纸，凸显组件增亮的对比）
        const veilAlpha = env.services.veil.alpha;
        if (veilAlpha > 0.002) {
            ctx.fillStyle = `rgba(10, 14, 22, ${veilAlpha})`;
            ctx.fillRect(0, 0, env.width, env.height);
        }
        // 2) 枝状闪电（辉光层 + 白芯层，随频闪衰减）
        if (!plan?.bolt) return;
        const boltAlpha = this.boltAlphaAt(plan, this.elapsedMs);
        if (boltAlpha <= 0.01) return;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        // 辉光层
        ctx.globalAlpha = 0.5 * boltAlpha;
        ctx.strokeStyle = 'rgba(170, 198, 255, 1)';
        ctx.shadowColor = 'rgba(160, 190, 255, 0.95)';
        ctx.shadowBlur = 20;
        ctx.lineWidth = 7;
        this.strokeBolt(ctx, plan.bolt);
        // 白芯层
        ctx.shadowBlur = 0;
        ctx.globalAlpha = 0.95 * boltAlpha;
        ctx.strokeStyle = 'rgba(246, 249, 255, 1)';
        ctx.lineWidth = 2.2;
        this.strokeBolt(ctx, plan.bolt);
        ctx.restore();
    }

    /** 频闪时间轴上的闪电亮度（多段频闪各自衰减） */
    private boltAlphaAt(plan: StrikePlan, elapsedMs: number): number {
        let alpha = 0;
        for (const strobe of plan.strobes) {
            const t = elapsedMs - strobe.startMs;
            if (t >= 0 && t <= strobe.durationMs) {
                alpha = Math.max(alpha, 1 - t / strobe.durationMs);
            }
        }
        return alpha;
    }

    private strokeBolt(ctx: CanvasRenderingContext2D, bolt: NonNullable<StrikePlan['bolt']>): void {
        ctx.beginPath();
        const main = bolt.main;
        const first = main[0];
        if (first) ctx.moveTo(first[0], first[1]);
        for (let i = 1; i < main.length; i++) {
            const p = main[i];
            if (p) ctx.lineTo(p[0], p[1]);
        }
        ctx.stroke();
        ctx.lineWidth = Math.max(1.2, ctx.lineWidth * 0.45);
        for (const branch of bolt.branches) {
            const b0 = branch[0];
            if (!b0) continue;
            ctx.beginPath();
            ctx.moveTo(b0[0], b0[1]);
            for (let i = 1; i < branch.length; i++) {
                const p = branch[i];
                if (p) ctx.lineTo(p[0], p[1]);
            }
            ctx.stroke();
        }
    }
}

/** 雷暴阵风放大（供引擎阵风振荡器使用） */
export function thunderGustBoost(scene: WeatherScene | null): number {
    return scene?.thunder ? GUST.thunderBoost : 1;
}
