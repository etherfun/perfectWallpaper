/**
 * 窗上雨滴插件（玻璃水珠层）—— 雨/雨夹雪时叠加在雨丝之上（前台层）
 *
 * 动态采用"质量驱动生命周期"（成熟窗雨实现的核心手感）：
 *   - 一切水滴有质量 mass，半径 = R_SCALE × √mass
 *   - 静态小珠：呼吸式质量扰动（雾气凝聚/蒸发），质量耗尽消散重生
 *   - 滑落水滴：停滞时吸附雾气增重 → 超过阈值触发"钉扎-跳步"滑行
 *     （接触线滞后：一顿一顿地跳，绝不匀速滑行）；每段滑行随机方向
 *     （可偏左/偏右），路径为自然折线
 *   - 碰撞与合并：滑滴互撞大吞小；停滞/滑行吞并路径上的静态小珠；
 *     相邻静态小珠缓慢聚合成大珠，大到阈值晋升为滑落水滴（涌现）
 *   - 滑痕 = 残影链（RainyDay 式）：滚过的旧位置留下与本体同宽的缩小
 *     水珠残影，逐颗缩小蒸发，连成一条粗水迹。按"年龄平方"精确渐隐
 *     （destination-out 有 8-bit 舍入残影，禁用）。
 * 形状：小珠近圆，越大越呈竖向拉长的泪滴形（顶部收细，参考真实窗雨）。
 * 折射（RainyDay 技法）：低透明度叠入翻转缩小的背景采样——文字与背景
 * 仍可透过水珠，只保留轻微透镜畸变与边缘着色；静态水珠按颗缓存。
 */

import { WINDOW_RAIN } from '../fxConfig';
import type { ParticleSystem, RefractionSource, SceneEnv, WeatherScene } from '../types';
import { levelOf, rand, TAU } from './util';

/** 质量 → 半径换算系数 */
const R_SCALE = 2.2;
/** 静态小珠最小质量（低于即消散重生） */
const BEAD_MIN_MASS = 0.08;
/** 滑落水滴最小质量（低于即化为静态小珠） */
const RUNNER_MIN_MASS = 1.1;

/** 水滴形状参数：横向压缩 / 纵向拉伸 / 顶部收细程度 */
interface DropletShape {
    sx: number;
    sy: number;
    tail: number;
}

interface Bead {
    x: number;
    y: number;
    mass: number;
    /** 出生时间（引擎时间），用于渐显 */
    born: number;
    shape: DropletShape;
    /** 预渲染的折射水珠缓存（背景静态时每颗只需算一次；mass/shape 变化即失效） */
    cache: HTMLCanvasElement | null;
    cacheMass: number;
}

/** 滑痕残影：水滴滚过旧位置留下的缩小水珠 */
interface Residue {
    x: number;
    y: number;
    r0: number;
    born: number;
}

interface Runner {
    x: number;
    y: number;
    /** 上一帧位置（残影盖印点） */
    px: number;
    py: number;
    mass: number;
    shape: DropletShape;
    /** 状态计时器（秒）：stall 吸水时长 / slip 剩余滑行时长 */
    timer: number;
    /** stall=吸附停滞；slip=钉扎-跳步滑行 */
    mode: 'stall' | 'slip';
    /** 微观钉扎-跳步：是否处于跳步中、跳步速度（px/s）与剩余时长（秒） */
    jerking: boolean;
    jerkV: number;
    jerkTimer: number;
    /** 本段滑行的方向角（弧度，0=竖直向下，负=偏左，正=偏右） */
    dirAngle: number;
    /** 距上次沉积小珠的累计概率（slip 时累积） */
    deposit: number;
}

/** 质量 → 半径 */
function radiusOf(mass: number): number {
    return R_SCALE * Math.sqrt(Math.max(mass, 0.02));
}

/** 按质量随机生成形状：小珠近圆，越大越拉长、顶部越收细 */
function randomShape(mass: number): DropletShape {
    const deform = Math.min(1, mass / 2.4);
    return {
        sx: 1 - (0.04 + rand(0, 0.18)) * deform,
        sy: 1 + (WINDOW_RAIN.shapeStretchBase - 1 + rand(0, WINDOW_RAIN.shapeStretchRand)) * deform,
        tail: rand(0.15, WINDOW_RAIN.shapeTailMax) * deform,
    };
}

/** 泪滴形路径：底部圆润、顶部按 tail 收细（以原点为中心） */
function teardropPath(ctx: CanvasRenderingContext2D, w: number, h: number, tail: number): void {
    ctx.beginPath();
    ctx.moveTo(0, -h);
    ctx.bezierCurveTo(w * (0.22 + 0.4 * tail), -h * 0.5, w, -h * 0.16, w, h * 0.32);
    ctx.bezierCurveTo(w, h * 0.78, w * 0.55, h, 0, h);
    ctx.bezierCurveTo(-w * 0.55, h, -w, h * 0.78, -w, h * 0.32);
    ctx.bezierCurveTo(-w, -h * 0.16, -w * (0.22 + 0.4 * tail), -h * 0.5, 0, -h);
    ctx.closePath();
}

/** 预渲染一颗玻璃水珠 sprite（残影与退化渲染用，近圆形） */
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
    const lens = ctx.createLinearGradient(0, cy - r, 0, cy + r);
    lens.addColorStop(0, 'rgba(8, 14, 30, 0.14)');
    lens.addColorStop(0.55, 'rgba(120, 150, 190, 0.04)');
    lens.addColorStop(1, 'rgba(235, 246, 255, 0.12)');
    ctx.fillStyle = lens;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.fill();
    const rim = ctx.createRadialGradient(cx, cy, r * 0.55, cx, cy, r);
    rim.addColorStop(0, 'rgba(10, 16, 30, 0)');
    rim.addColorStop(0.78, 'rgba(10, 16, 30, 0.06)');
    rim.addColorStop(0.96, 'rgba(226, 240, 255, 0.13)');
    rim.addColorStop(1, 'rgba(235, 246, 255, 0.24)');
    ctx.fillStyle = rim;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.38)';
    ctx.beginPath();
    ctx.ellipse(cx - r * 0.34, cy - r * 0.4, r * 0.16, r * 0.1, -0.6, 0, TAU);
    ctx.fill();
    return c;
}

/** 内置 2D 水珠层开关：raindrop-fx GL 层接管时置为 false */
let legacyWindowRainEnabled = true;

/** 由 raindrop-fx 适配器调用：GL 层可用时关闭 2D 回退层 */
export function setWindowRainLegacyEnabled(enabled: boolean): void {
    legacyWindowRainEnabled = enabled;
}

export class WindowRainSystem implements ParticleSystem {
    readonly id = 'window-rain';
    readonly layer = 'foreground' as const;
    private beads: Bead[] = [];
    private runners: Runner[] = [];
    private residues: Residue[] = [];
    private sprite = makeSprite();
    private lastRefraction: RefractionSource | null = null;
    private time = 0;

    applies(scene: WeatherScene): boolean {
        if (!legacyWindowRainEnabled) return false;
        const t = scene.precip?.type;
        return t === 'rain' || t === 'sleet';
    }

    targetCount(scene: WeatherScene): number {
        return levelOf(WINDOW_RAIN.beadBaseCount, scene.precip?.level ?? 1);
    }

    /** 场景离开雨/雨夹雪时由引擎调用 */
    deactivate(env: SceneEnv): void {
        this.beads = [];
        this.runners = [];
        this.residues = [];
        void env;
    }

    update(env: SceneEnv, scene: WeatherScene, budget: number): void {
        this.time = env.time;
        const level = scene.precip?.level ?? 1;

        // 折射源更换（切换壁纸）→ 静态水珠缓存全部失效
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
        for (let i = this.beads.length - 1; i >= 0; i--) {
            const b = this.beads[i];
            if (!b) continue;
            // 呼吸式质量扰动：总体守恒（一半在凝聚、一半在蒸发）
            b.mass += rand(-1, 0.8) * WINDOW_RAIN.mistRate * env.dt;
            if (b.mass < BEAD_MIN_MASS) {
                this.beads[i] = this.spawnBead(env);
            } else if (b.cache && Math.abs(b.cacheMass - b.mass) > b.cacheMass * 0.18) {
                b.cache = null; // 半径变化明显时才重建缓存
            }
        }

        // 碰撞检测：相邻静态小珠缓慢聚合成大珠；大到晋升阈值就化为滑落水滴
        const coalesceChecks = Math.min(48, this.beads.length * 2);
        for (let c = 0; c < coalesceChecks && this.beads.length > 1; c++) {
            const i = Math.floor(Math.random() * this.beads.length);
            const j = Math.floor(Math.random() * this.beads.length);
            if (i === j) continue;
            const a = this.beads[i];
            const b = this.beads[j];
            if (!a || !b) continue;
            const ra = radiusOf(a.mass);
            const rb = radiusOf(b.mass);
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const touch = (ra + rb) * 0.55;
            if (dx * dx + dy * dy < touch * touch && Math.random() < 0.35) {
                const total = a.mass + b.mass;
                a.x = (a.x * a.mass + b.x * b.mass) / total;
                a.y = (a.y * a.mass + b.y * b.mass) / total;
                a.mass = total;
                a.shape = randomShape(total); // 合并后重新随机形状（不规则水珠）
                a.cache = null;
                const moved = this.beads.pop();
                if (moved && j < this.beads.length) {
                    this.beads[j] = moved;
                }
                if (a.mass >= WINDOW_RAIN.beadPromoteMass) {
                    // 聚合成大珠 → 晋升为滑落水滴（立即开始滑行）
                    this.runners.push({
                        x: a.x,
                        px: a.x,
                        y: a.y,
                        py: a.y,
                        mass: a.mass,
                        shape: a.shape,
                        timer: rand(0.5, 1.2),
                        mode: 'slip',
                        jerking: false,
                        jerkV: 0,
                        jerkTimer: 0,
                        dirAngle: rand(-WINDOW_RAIN.slideDirMaxRad, WINDOW_RAIN.slideDirMaxRad),
                        deposit: 0,
                    });
                    this.beads.splice(i, 1);
                    break;
                }
            }
        }

        // 滑落水滴
        const runnerTarget = Math.round(levelOf(WINDOW_RAIN.runnerBaseCount, level) * env.density);
        while (this.runners.length < runnerTarget) {
            this.runners.push(this.spawnRunner(env));
        }
        while (this.runners.length > runnerTarget) {
            this.runners.pop();
        }
        this.stepRunners(env);

        // 滑痕残影老化
        const lifetime = WINDOW_RAIN.residueLifetimeSec;
        for (let i = this.residues.length - 1; i >= 0; i--) {
            const res = this.residues[i];
            if (!res || env.time - res.born > lifetime) {
                this.residues.splice(i, 1);
            }
        }
    }

    private stepRunners(env: SceneEnv): void {
        for (let ri = 0; ri < this.runners.length; ri++) {
            const r = this.runners[ri];
            if (!r) continue;
            r.timer -= env.dt;
            r.px = r.x;
            r.py = r.y;

            if (r.mode === 'stall') {
                // 吸附停滞：钉在原地吸水增重（半径可见变大，无滑痕）
                r.mass += WINDOW_RAIN.absorbRate * env.dt;
                if (r.timer <= 0 && r.mass >= WINDOW_RAIN.slipMassThreshold) {
                    r.mode = 'slip';
                    r.timer = rand(0.4, 1.2);
                    r.jerking = false;
                    r.jerkTimer = 0;
                    // 每段滑行随机换方向（可能偏左、偏右或接近竖直）
                    r.dirAngle = rand(-WINDOW_RAIN.slideDirMaxRad, WINDOW_RAIN.slideDirMaxRad);
                } else if (r.timer <= 0) {
                    r.timer = rand(0.3, 0.9); // 还不够重，继续吸
                }
            } else {
                // 滑行 = 微观"钉扎-跳步"：接触线滞后使水滴一顿一顿下坠，
                // 跳步间钉住（无位移无滑痕），绝不匀速滑行
                r.jerkTimer -= env.dt;
                if (r.jerkTimer <= 0) {
                    if (r.jerking) {
                        r.jerking = false;
                        r.jerkTimer = rand(WINDOW_RAIN.pinnedMin, WINDOW_RAIN.pinnedMax);
                    } else {
                        r.jerking = true;
                        r.jerkV = rand(WINDOW_RAIN.jerkSpeedMin, WINDOW_RAIN.jerkSpeedMax);
                        r.jerkTimer = rand(WINDOW_RAIN.jerkDurationMin, WINDOW_RAIN.jerkDurationMax);
                    }
                }
                if (r.jerking) {
                    // 沿本段方向角移动，并带轻微游走（路径呈自然折线）
                    r.dirAngle += rand(-0.12, 0.12);
                    const step = r.jerkV * env.dt;
                    r.x += Math.sin(r.dirAngle) * step;
                    r.y += Math.cos(r.dirAngle) * step;
                    // 湿痕蒸发：只在实际移动时流失质量
                    r.mass -= WINDOW_RAIN.trailMassLoss * env.dt;
                    // 跳步中沿迹沉积小水珠
                    r.deposit += env.dt * WINDOW_RAIN.satelliteChance;
                    if (r.deposit >= 1) {
                        r.deposit -= 1;
                        if (this.beads.length < WINDOW_RAIN.beadBaseCount[3] * this.denCap) {
                            this.beads.push({
                                x: r.x,
                                y: r.y - radiusOf(r.mass),
                                mass: WINDOW_RAIN.satelliteMass,
                                born: this.time,
                                shape: randomShape(WINDOW_RAIN.satelliteMass),
                                cache: null,
                                cacheMass: 0,
                            });
                        }
                    }
                }
                if (r.timer <= 0) {
                    // 滑行段结束：钉住继续吸水
                    r.mode = 'stall';
                    r.timer = rand(0.8, 3);
                    r.jerking = false;
                }
            }

            // 碰撞检测：吞并路径/贴身上的静态小珠（滑行时吸收半径更大）
            const rad = radiusOf(r.mass);
            const absorbFactor = r.mode === 'slip' ? WINDOW_RAIN.mergeRadiusFactor : 1.0;
            for (let bi = this.beads.length - 1; bi >= 0; bi--) {
                const b = this.beads[bi];
                if (!b) continue;
                const dx = b.x - r.x;
                const dy = b.y - r.y;
                if (dx * dx + dy * dy < Math.pow(rad * absorbFactor, 2)) {
                    r.mass += b.mass * (r.mode === 'slip' ? 0.8 : 1);
                    this.beads.splice(bi, 1);
                }
            }

            // 盖印滑痕残影：水滴滚过的旧位置留下缩小水珠，按间距采样连成粗水迹
            const moved = Math.hypot(r.x - r.px, r.y - r.py);
            if (moved >= 0.5) {
                const steps = Math.ceil(moved / WINDOW_RAIN.residueSpacingPx);
                for (let s = 0; s < steps; s++) {
                    const k = (s + 1) / steps;
                    this.stampResidue(
                        r.px + (r.x - r.px) * k,
                        r.py + (r.y - r.py) * k,
                        rad * WINDOW_RAIN.residueRadiusFactor
                    );
                }
            }

            // 生命周期终点：出屏 / 质量耗尽
            if (r.y > env.height + 12 || r.mass < RUNNER_MIN_MASS) {
                if (r.y <= env.height + 12) {
                    // 未出屏就耗尽：化为静态小珠留在原地
                    this.beads.push({
                        x: r.x,
                        y: r.y,
                        mass: rand(0.4, 0.8),
                        born: this.time,
                        shape: randomShape(0.6),
                        cache: null,
                        cacheMass: 0,
                    });
                }
                this.runners[ri] = this.spawnRunner(env);
            }
        }
    }

    private stampResidue(x: number, y: number, r0: number): void {
        if (r0 < 0.8) return;
        if (this.residues.length >= WINDOW_RAIN.residueMax) {
            this.residues.shift();
        }
        this.residues.push({ x, y, r0, born: this.time });
    }

    private get denCap(): number {
        return 4; // 沉积上限基数（×密度前的 beadBaseCount 最大档）
    }

    private spawnBead(env: SceneEnv): Bead {
        const mass = rand(WINDOW_RAIN.beadMass[0] ?? 0.5, WINDOW_RAIN.beadMass[1] ?? 2.4);
        return {
            x: rand(0, env.width),
            y: rand(0, env.height),
            mass,
            born: this.time,
            shape: randomShape(mass),
            cache: null,
            cacheMass: 0,
        };
    }

    private spawnRunner(env: SceneEnv): Runner {
        const [mMin, mMax] = WINDOW_RAIN.runnerMass;
        const mass = rand(mMin, mMax);
        const x = rand(16, Math.max(17, env.width - 16));
        return {
            x,
            px: x,
            y: rand(-60, env.height * 0.35),
            py: 0,
            mass,
            shape: randomShape(mass),
            timer: rand(0.6, 2.4),
            mode: 'stall',
            jerking: false,
            jerkV: 0,
            jerkTimer: 0,
            dirAngle: rand(-WINDOW_RAIN.slideDirMaxRad, WINDOW_RAIN.slideDirMaxRad),
            deposit: 0,
        };
    }

    render(ctx: CanvasRenderingContext2D, env: SceneEnv): void {
        if (!this.sprite) return;
        // 滑痕残影链：水滴同宽的缩小水珠逐颗蒸发（粗水迹质感）
        const life = WINDOW_RAIN.residueLifetimeSec;
        for (const res of this.residues) {
            if (!res) continue;
            const age = env.time - res.born;
            const k = Math.max(0, 1 - age / life);
            const r = res.r0 * (WINDOW_RAIN.residueShrink + (1 - WINDOW_RAIN.residueShrink) * k);
            ctx.globalAlpha = k * k * WINDOW_RAIN.residueAlpha;
            ctx.drawImage(this.sprite, res.x - r, res.y - r, r * 2, r * 2);
        }
        // 静态水珠：出生渐显 + 折射缓存（质量/形状变化即重建）
        for (const b of this.beads) {
            if (!b) continue;
            const r = radiusOf(b.mass);
            if (r < 0.45) continue;
            const age = env.time - b.born;
            const envelope = Math.min(1, age / 0.35);
            const cache = b.cache ?? this.buildDropletCache(env, b.x, b.y, r, b.shape, {
                strength: WINDOW_RAIN.shadeBoostStatic,
                refractionAlpha: WINDOW_RAIN.refractAlphaStatic,
            });
            b.cache = cache;
            b.cacheMass = cache ? b.mass : b.cacheMass;
            if (!cache) continue;
            const hw = r * b.shape.sx + 1;
            const hh = r * b.shape.sy + 1;
            ctx.globalAlpha = envelope;
            ctx.drawImage(cache, b.x - hw, b.y - hh, hw * 2, hh * 2);
        }
        // 滑落水滴：折射实时采样（限流）或 sprite
        let refracted = 0;
        for (const r of this.runners) {
            if (!r) continue;
            const rad = radiusOf(r.mass);
            const sample = env.refraction && refracted < WINDOW_RAIN.refractRunnerCap;
            if (sample) refracted++;
            const cache = sample ? this.buildDropletCache(env, r.x, r.y, rad, r.shape) : null;
            // 跳步中纵向拉伸（接触线滞后的形变），钉住时恢复原形
            const stretch = r.jerking ? WINDOW_RAIN.slideStretch : 1;
            const hw = rad * r.shape.sx + 1;
            const hh = rad * r.shape.sy * stretch + 1;
            ctx.globalAlpha = 0.92;
            if (cache) {
                ctx.drawImage(cache, r.x - hw, r.y - hh, hw * 2, hh * 2);
            } else {
                ctx.globalAlpha = 0.85;
                ctx.drawImage(
                    this.sprite,
                    r.x - rad * r.shape.sx,
                    r.y - rad * r.shape.sy * stretch,
                    rad * 2 * r.shape.sx,
                    rad * 2 * r.shape.sy * stretch
                );
            }
            ctx.globalAlpha = 0.35;
            ctx.fillStyle = 'rgba(240, 248, 255, 1)';
            ctx.beginPath();
            ctx.arc(r.x - rad * 0.3, r.y - rad * 0.35 * stretch, rad * 0.2, 0, TAU);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
    }

    /**
     * 构建一颗水滴的折射缓存（RainyDay 技法：背景中该点垂直翻转、
     * 缩小的区域以低透明度叠入泪滴形裁剪内——文字与背景可透过水珠；
     * 再叠边缘暗环/顶暗底亮/高光。形状随质量与随机形变参数变化。
     */
    private buildDropletCache(
        env: SceneEnv,
        x: number,
        y: number,
        r: number,
        shape: DropletShape,
        opts?: { strength?: number; refractionAlpha?: number }
    ): HTMLCanvasElement | null {
        const strength = opts?.strength ?? 1;
        const refractAlpha = opts?.refractionAlpha ?? WINDOW_RAIN.refractAlpha;
        const hw = r * shape.sx;
        const hh = r * shape.sy;
        const w = Math.ceil(hw * 2) + 2;
        const h = Math.ceil(hh * 2) + 2;
        if (w <= 2 || h <= 2 || typeof document === 'undefined') return null;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const cc = c.getContext('2d');
        if (!cc) return null;
        const cx = w / 2;
        const cy = h / 2;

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
            const rw = (hw * 2 * zoom) / scale;
            const rh = (hh * 2 * zoom) / scale;
            cc.save();
            teardropPath(cc, hw, hh, shape.tail);
            cc.clip();
            cc.translate(cx, cy);
            cc.scale(1, -1);
            // 低透明度叠入：背景文字/图像仍可透过水珠，仅轻微畸变感
            cc.globalAlpha = refractAlpha;
            try {
                cc.drawImage(ref.image, sx - rw / 2, flipSy - rh / 2, rw, rh, -hw, -hh, hw * 2, hh * 2);
            } catch {
                // 源未就绪等异常：留空，仅着色
            }
            cc.restore();
        }

        // 玻璃着色（低不透明度，保持通透）：边缘暗环 + 顶暗底亮 + 左上高光
        cc.save();
        teardropPath(cc, hw, hh, shape.tail);
        cc.clip();
        const rim = cc.createRadialGradient(cx, cy, Math.min(hw, hh) * 0.5, cx, cy, Math.max(hw, hh));
        rim.addColorStop(0, 'rgba(10, 16, 30, 0)');
        rim.addColorStop(0.8, `rgba(10, 16, 30, ${0.05 * strength})`);
        rim.addColorStop(0.96, `rgba(226, 240, 255, ${Math.min(1, 0.14 * strength)})`);
        rim.addColorStop(1, `rgba(235, 246, 255, ${Math.min(1, 0.24 * strength)})`);
        cc.fillStyle = rim;
        cc.fillRect(cx - hw, cy - hh, hw * 2, hh * 2);
        const lens = cc.createLinearGradient(0, cy - hh, 0, cy + hh);
        lens.addColorStop(0, `rgba(8, 14, 30, ${Math.min(1, 0.12 * strength)})`);
        lens.addColorStop(0.55, 'rgba(8, 14, 30, 0)');
        lens.addColorStop(1, `rgba(235, 246, 255, ${Math.min(1, 0.1 * strength)})`);
        cc.fillStyle = lens;
        cc.fillRect(cx - hw, cy - hh, hw * 2, hh * 2);
        cc.fillStyle = `rgba(255, 255, 255, ${Math.min(1, 0.34 * strength)})`;
        cc.beginPath();
        cc.ellipse(cx - hw * 0.32, cy - hh * 0.4, hw * 0.16, hh * 0.09, -0.6, 0, TAU);
        cc.fill();
        cc.restore();
        return c;
    }
}
