/**
 * 背景过渡缓动 —— 原 CSS transition 曲线的 JS 实现
 *
 * 背景改为 canvas 逐帧绘制后（renderer.ts），交叉淡化由渲染器驱动，
 * transition_mode 配置的曲线不再写成 CSS transition 字符串，而是在 JS 里求值：
 * - linear / ease-in / ease-out / ease-in-out / cubic-bezier(...)：标准三次贝塞尔；
 * - CSS linear() 缓动（transition_mode_choose_0 的弹跳曲线）：分段线性插值，
 *   保留 >1 的过冲语义（原曲线数据原样迁移）；
 * - 自定义字符串（transition_mode_choose_4）尽力解析 cubic-bezier / linear()，
 *   时长从字符串里的 'Ns' 提取，解析不出按 1s 线性（与原 CSS 行为一致）。
 */

export type EasingFn = (t: number) => number;

export interface TransitionCurve {
    /** 过渡时长（ms） */
    duration: number;
    /** 归一化进度 [0,1] → 已完成比例（linear() 曲线可短暂 >1） */
    ease: EasingFn;
}

/** transition_mode_choose_0 的三条 linear() 弹跳曲线（原 styles.ts 数据原样迁移） */
const LINEAR_EASING_TEXTS: Record<number, string> = {
    1: 'linear(0 0%, 0.22 2.1%, 0.86 6.5%, 1.11 8.6%, 1.3 10.7%, 1.35 11.8%, 1.37 12.9%, 1.37 13.7%, 1.36 14.5%, 1.32 16.2%, 1.03 21.8%, 0.94 24%, 0.89 25.9%, 0.88 26.85%, 0.87 27.8%, 0.87 29.25%, 0.88 30.7%, 0.91 32.4%, 0.98 36.4%, 1.01 38.3%, 1.04 40.5%, 1.05 42.7%, 1.05 44.1%, 1.04 45.7%, 1 53.3%, 0.99 55.4%, 0.98 57.5%, 0.99 60.7%, 1 68.1%, 1.01 72.2%, 1 86.7%, 1 100%)',
    2: 'linear(0 0%, 0 2.27%, 0.02 4.53%, 0.04 6.8%, 0.06 9.07%, 0.1 11.33%, 0.14 13.6%, 0.25 18.15%, 0.39 22.7%, 0.56 27.25%, 0.77 31.8%, 1 36.35%, 0.89 40.9%, 0.85 43.18%, 0.81 45.45%, 0.79 47.72%, 0.77 50%, 0.75 52.27%, 0.75 54.55%, 0.75 56.82%, 0.77 59.1%, 0.79 61.38%, 0.81 63.65%, 0.85 65.93%, 0.89 68.2%, 1 72.7%, 0.97 74.98%, 0.95 77.25%, 0.94 79.53%, 0.94 81.8%, 0.94 84.08%, 0.95 86.35%, 0.97 88.63%, 1 90.9%, 0.99 93.18%, 0.98 95.45%, 0.99 97.73%, 1 100%)',
    3: 'linear(0 0%, 0 1.8%, 0.01 3.6%, 0.03 6.35%, 0.07 9.1%, 0.13 11.4%, 0.19 13.4%, 0.27 15%, 0.34 16.1%, 0.54 18.35%, 0.66 20.6%, 0.72 22.4%, 0.77 24.6%, 0.81 27.3%, 0.85 30.4%, 0.88 35.1%, 0.92 40.6%, 0.94 47.2%, 0.96 55%, 0.98 64%, 0.99 74.4%, 1 86.4%, 1 100%)',
};

/** transition_mode_choose_1 的 cubic-bezier 预设（0 号 = ease-in-out） */
const BEZIER_PRESETS: Record<number, [number, number, number, number]> = {
    0: [0.42, 0, 0.58, 1], // CSS 关键字 ease-in-out
    1: [0.45, 0.05, 0.55, 0.95],
    2: [0.46, 0.03, 0.52, 0.96],
    3: [0.65, 0.05, 0.36, 1],
    4: [0.4, 0, 0.2, 1],
};

const EASE_IN = cubicBezier(0.42, 0, 1, 1);
const EASE_OUT = cubicBezier(0, 0, 0.58, 1);

/**
 * 标准三次贝塞尔缓动（CSS cubic-bezier 语义）。
 * 曲线 x(t)/y(t) 均为三次多项式；x 单调（控制点 x∈[0,1]），牛顿迭代解
 * x(t)=x，发散时二分兜底。
 */
export function cubicBezier(p1x: number, p1y: number, p2x: number, p2y: number): EasingFn {
    const cx = 3 * p1x;
    const bx = 3 * (p2x - p1x) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * p1y;
    const by = 3 * (p2y - p1y) - cy;
    const ay = 1 - cy - by;
    const sampleX = (t: number): number => ((ax * t + bx) * t + cx) * t;
    const sampleY = (t: number): number => ((ay * t + by) * t + cy) * t;
    const sampleDX = (t: number): number => (3 * ax * t + 2 * bx) * t + cx;
    return (x: number) => {
        if (x <= 0) return 0;
        if (x >= 1) return 1;
        let t = x;
        for (let i = 0; i < 8; i++) {
            const err = sampleX(t) - x;
            if (Math.abs(err) < 1e-6) return sampleY(t);
            const d = sampleDX(t);
            if (Math.abs(d) < 1e-6) break;
            t -= err / d;
        }
        let lo = 0;
        let hi = 1;
        t = x;
        for (let i = 0; i < 24; i++) {
            const cur = sampleX(t);
            if (Math.abs(cur - x) < 1e-6) break;
            if (cur < x) lo = t;
            else hi = t;
            t = (lo + hi) / 2;
        }
        return sampleY(t);
    };
}

/**
 * 解析 CSS linear(...) 缓动为分段线性函数。
 * 数据点 "y x%"（x 缺省按剩余位置均分，CSS 语法糖）；缺 0%/100% 端点时
 * 按规范复制首/末点。解析失败返回 null。
 */
export function parseLinearEasing(text: string): EasingFn | null {
    const m = /linear\(([^)]*)\)/.exec(text);
    if (!m || !m[1]?.trim()) return null;
    const parts = m[1].split(',');
    const entries: { x: number | null; y: number }[] = [];
    for (const part of parts) {
        const seg = part.trim().split(/\s+/);
        const yRaw = seg[0];
        if (!yRaw) continue;
        const y = parseFloat(yRaw);
        if (!Number.isFinite(y)) continue;
        let x: number | null = null;
        const xRaw = seg[1];
        if (xRaw?.endsWith('%')) {
            const v = parseFloat(xRaw);
            if (Number.isFinite(v)) x = v / 100;
        }
        entries.push({ x, y });
    }
    if (entries.length === 0) return null;
    // 缺省 x 均分补齐
    const missing = entries.filter(e => e.x === null).length;
    if (missing > 0) {
        const step = 1 / missing;
        let slot = 0;
        for (const e of entries) {
            if (e.x === null) {
                e.x = step * (slot + 0.5);
                slot++;
            }
        }
    }
    const pts = entries
        .map(e => ({ x: Math.min(1, Math.max(0, e.x ?? 0)), y: e.y }))
        .sort((a, b) => a.x - b.x);
    // 端点补齐：缺 0 / 1 时复制首/末点（CSS 规范语义）
    if (pts[0]!.x > 0) pts.unshift({ x: 0, y: pts[0]!.y });
    if (pts[pts.length - 1]!.x < 1) pts.push({ x: 1, y: pts[pts.length - 1]!.y });
    return (x: number) => {
        if (x <= 0) return pts[0]!.y;
        if (x >= 1) return pts[pts.length - 1]!.y;
        for (let i = 1; i < pts.length; i++) {
            const b = pts[i]!;
            if (x <= b.x) {
                const a = pts[i - 1]!;
                const span = b.x - a.x;
                if (span <= 0) return b.y;
                return a.y + ((b.y - a.y) * (x - a.x)) / span;
            }
        }
        return pts[pts.length - 1]!.y;
    };
}

/** 从 CSS transition 字符串提取时长（'Ns' → 毫秒；解析不出返回 null） */
function parseDurationMs(text: string): number | null {
    const m = /([\d.]+)s/.exec(text);
    if (!m) return null;
    const v = parseFloat(m[1] ?? '');
    return Number.isFinite(v) && v > 0 ? v * 1000 : null;
}

/** 从自定义字符串解析缓动曲线（先 cubic-bezier 后 linear()，都没有按线性） */
function parseCustomEasing(text: string): EasingFn {
    const bz = /cubic-bezier\(([^)]+)\)/.exec(text);
    if (bz?.[1]) {
        const nums = bz[1].split(',').map(s => parseFloat(s.trim()));
        if (nums.length >= 4 && nums.every(n => Number.isFinite(n))) {
            return cubicBezier(nums[0]!, nums[1]!, nums[2]!, nums[3]!);
        }
    }
    return parseLinearEasing(text) ?? (t => t);
}

/**
 * transition_mode 配置 → 过渡曲线（renderer 每次过渡取 duration/ease 求值）。
 * 曲线语义与原 styles.TransitionSwith 拼出的 CSS transition 完全一致。
 */
export function resolveTransitionCurve(
    mode: number | undefined,
    choose0: number | undefined,
    choose1: number | undefined,
    custom: string | undefined
): TransitionCurve {
    let ease: EasingFn = t => t;
    let duration = 1000;
    switch (mode) {
        case 0: {
            const text = choose0 != null ? LINEAR_EASING_TEXTS[choose0] : undefined;
            ease = (text && parseLinearEasing(text)) || (t => t);
            break;
        }
        case 1: {
            const p = (choose1 != null ? BEZIER_PRESETS[choose1] : undefined) ?? BEZIER_PRESETS[0]!;
            ease = cubicBezier(p[0], p[1], p[2], p[3]);
            break;
        }
        case 2:
            ease = EASE_IN;
            break;
        case 3:
            ease = EASE_OUT;
            break;
        case 4: {
            const text = custom ?? '';
            ease = text ? parseCustomEasing(text) : t => t;
            duration = parseDurationMs(text) ?? 1000;
            break;
        }
        default:
            break; // 线性 1s
    }
    return { duration, ease };
}
