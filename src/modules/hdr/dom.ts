/**
 * HDR 文字增强 DOM 层
 *
 * 原理（https://flyhigher.top/develop/2693.html）：
 * Chrome 会把用作**背景色**的超范围 `color()` 分量直出 HDR 亮度；
 * 文字 HDR 借助 `background-clip: text` + `-webkit-text-fill-color: transparent`
 * 把该背景裁剪进字形实现。配合探针图（probe.ts，页面需存在 Rec2020 ICC 图片）生效。
 *
 * 策略：
 * - 只增强高亮度（近白）文字：按 computed color 的原色相 × 强度系数缩放，
 *   深色文字（如一言的作者行）保持 SDR 原样，维持明暗层级；
 * - inline 写入三件套并打 data 标记，移除时精确清除；
 * - MutationObserver 跟踪容器的 style/class/子树变化
 *   （时钟/日期的 color_rhythm 会逐帧改容器颜色），rAF 去抖后重算；
 *   刷新期间短暂断开 observer，避免自身 inline 写入回环触发。
 */

const HDR_TARGET_SELECTORS = [
    '#clock .min',
    '#clock .sec',
    '#oDate .text',
    '#countdown .text',
    '#hitokoto .text',
    '#hitokoto .text1',
    '#hitokoto .text2',
];

/** observer 挂载的容器根（覆盖目标元素及其运行时替换/变色） */
const HDR_ROOT_SELECTORS = ['#clock', '#oDate', '#countdown', '#hitokoto'];

/** 相对亮度阈值：低于此值（偏暗）的文字不做 HDR 增强 */
const LUMINANCE_THRESHOLD = 0.5;

const HDR_PROPS = [
    'background-color',
    '-webkit-background-clip',
    'background-clip',
    '-webkit-text-fill-color',
] as const;

const applied = new Set<HTMLElement>();
let observer: MutationObserver | undefined;
let currentMultiplier = 1;
let refreshQueued = false;

/** 单个目标的匹配信息（调试器展示选择器用） */
interface CollectedTarget {
    el: HTMLElement;
    selector: string;
}

function collectTargets(): CollectedTarget[] {
    const out: CollectedTarget[] = [];
    const seen = new Set<HTMLElement>();
    for (const selector of HDR_TARGET_SELECTORS) {
        document.querySelectorAll<HTMLElement>(selector).forEach(el => {
            if (!seen.has(el)) {
                seen.add(el);
                out.push({ el, selector });
            }
        });
    }
    return out;
}

/** 解析 rgb()/rgba() 计算值（兼容逗号与空格 + `/` 两种现代语法、百分比分量） */
function parseRgb(color: string): [number, number, number] | undefined {
    const inner = color.match(/rgba?\(([^)]+)\)/i)?.[1];
    if (!inner) return undefined;
    const parts = inner
        .replace(/\//g, ' ')
        .split(/[\s,]+/)
        .filter(Boolean);
    const [p0, p1, p2] = parts;
    if (p0 === undefined || p1 === undefined || p2 === undefined) return undefined;
    const num = (raw: string): number | undefined => {
        const t = raw.trim();
        if (t.endsWith('%')) {
            const v = parseFloat(t);
            return Number.isFinite(v) ? (v / 100) * 255 : undefined;
        }
        const v = parseFloat(t);
        return Number.isFinite(v) ? v : undefined;
    };
    const r = num(p0);
    const g = num(p1);
    const b = num(p2);
    if (r === undefined || g === undefined || b === undefined) return undefined;
    return [r, g, b];
}

function readColor(el: HTMLElement): string {
    try {
        const cs = window.getComputedStyle(el).color;
        if (cs) return cs;
    } catch {
        // getComputedStyle 不可用（极端环境）→ 退回 inline 值
    }
    return el.style.color || '';
}

function clearInlineHDR(el: HTMLElement): void {
    for (const prop of HDR_PROPS) el.style.removeProperty(prop);
    el.removeAttribute('data-hdr-text');
}

/**
 * HDR 应用期间被临时清零的祖先滤镜（亚克力毛玻璃）。
 * 实测（hdr-test 对照 + dev 页验证）：backdrop-filter / filter 会把所在
 * 子树压回 SDR 合成，color() 超范围背景落在其中被钳制为普通白——
 * 时钟等组件的亚克力正是文字不发光的元凶，应用期间必须临时清零，
 * 移除效果时按原值恢复（毛玻璃还原）。
 */
interface FilterOverride {
    node: HTMLElement;
    prop: string;
    prev: string | null;
}
const filterOverrides = new Map<HTMLElement, FilterOverride[]>();

const SUPPRESSED_PROPS = ['backdrop-filter', 'filter'] as const;

function suppressAncestorFilters(targets: HTMLElement[]): void {
    for (const el of targets) {
        if (filterOverrides.has(el)) continue;
        const records: FilterOverride[] = [];
        let node: HTMLElement | null = el;
        while (node && node !== document.body) {
            const cs = getComputedStyle(node);
            for (const prop of SUPPRESSED_PROPS) {
                const value = cs.getPropertyValue(prop);
                if (value && value !== 'none') {
                    records.push({
                        node,
                        prop,
                        prev: node.style.getPropertyValue(prop) || null,
                    });
                    node.style.setProperty(prop, 'none');
                    break; // 每个节点清一种即可
                }
            }
            node = node.parentElement;
        }
        filterOverrides.set(el, records);
    }
}

function restoreAncestorFilters(): void {
    for (const records of filterOverrides.values()) {
        for (const { node, prop, prev } of records) {
            if (prev) node.style.setProperty(prop, prev);
            else node.style.removeProperty(prop);
        }
    }
    filterOverrides.clear();
}

/** 刷新所有目标：先摘除旧 inline（还原底色）再按当前 computed color 重算 */
function refresh(multiplier: number): void {
    setObserverEnabled(false);
    try {
        for (const { el } of collectTargets()) {
            if (applied.has(el)) clearInlineHDR(el);
            const rgb = parseRgb(readColor(el));
            let eligible = false;
            if (rgb) {
                const [r, g, b] = rgb;
                const luminance = 0.2126 * (r / 255) + 0.7152 * (g / 255) + 0.0722 * (b / 255);
                eligible = luminance >= LUMINANCE_THRESHOLD;
            }
            if (eligible && rgb) {
                const [r, g, b] = rgb;
                const f = (v: number): string =>
                    String(Math.round((v / 255) * multiplier * 1000) / 1000);
                el.style.setProperty(
                    'background-color',
                    `color(display-p3 ${f(r)} ${f(g)} ${f(b)})`
                );
                el.style.setProperty('-webkit-background-clip', 'text');
                el.style.setProperty('background-clip', 'text');
                el.style.setProperty('-webkit-text-fill-color', 'transparent');
                el.setAttribute('data-hdr-text', '1');
                applied.add(el);
            } else {
                applied.delete(el);
            }
        }
        suppressAncestorFilters(Array.from(applied));
    } finally {
        setObserverEnabled(true);
    }
}

function scheduleRefresh(): void {
    if (refreshQueued) return;
    refreshQueued = true;
    const raf =
        typeof window.requestAnimationFrame === 'function'
            ? window.requestAnimationFrame.bind(window)
            : (cb: () => void): number => window.setTimeout(cb, 0) as unknown as number;
    raf(() => {
        refreshQueued = false;
        refresh(currentMultiplier);
    });
}

function setObserverEnabled(enabled: boolean): void {
    if (enabled) {
        if (observer) return;
        observer = new MutationObserver(scheduleRefresh);
        for (const rootSelector of HDR_ROOT_SELECTORS) {
            document.querySelectorAll(rootSelector).forEach(root => {
                observer?.observe(root, {
                    attributes: true,
                    attributeFilter: ['style', 'class'],
                    childList: true,
                    subtree: true,
                });
            });
        }
    } else {
        observer?.disconnect();
        observer = undefined;
    }
}

/** 应用 HDR 增强（multiplier = 强度百分比 / 100，1.0 时视觉上等于 SDR 原色） */
export function applyHDREffect(multiplier: number): void {
    currentMultiplier = multiplier;
    refresh(multiplier);
}

/** 移除全部 HDR inline 样式并停止观察，恢复组件原样 */
export function removeHDREffect(): void {
    setObserverEnabled(false);
    restoreAncestorFilters();
    for (const el of Array.from(applied)) clearInlineHDR(el);
    applied.clear();
}

/** 调试器用的目标元素快照 */
export interface HDRTargetInfo {
    /** 命中的选择器 */
    selector: string;
    /** 文本内容摘要 */
    text: string;
    /** 当前 computed color（已应用时为摘除 inline 前的基础色） */
    color: string;
    /** 相对亮度 0..1 */
    luminance: number;
    /** 是否达到增强资格（亮度阈值） */
    eligible: boolean;
    /** 当前是否已应用 HDR inline */
    applied: boolean;
    /** 已应用的内联背景色（未应用为空串） */
    inlineColor: string;
}

/** 只读枚举当前目标状态，不做任何修改（调试器面板展示用） */
export function inspectHDRTargets(): HDRTargetInfo[] {
    const result: HDRTargetInfo[] = [];
    for (const { el, selector } of collectTargets()) {
        // 已应用元素先摘除 inline 才能读到基础色；摘除前先记下原内联背景色，
        // 读完原样恢复，避免 inspector 本身改变视觉
        const wasApplied = applied.has(el);
        const inlineColor = wasApplied ? el.style.getPropertyValue('background-color') : '';
        if (wasApplied) clearInlineHDR(el);
        const color = readColor(el);
        const rgb = parseRgb(color);
        let luminance = 0;
        let eligible = false;
        if (rgb) {
            const [r, g, b] = rgb;
            luminance =
                Math.round((0.2126 * (r / 255) + 0.7152 * (g / 255) + 0.0722 * (b / 255)) * 1000) /
                1000;
            eligible = luminance >= LUMINANCE_THRESHOLD;
        }
        if (wasApplied) {
            el.style.setProperty('background-color', inlineColor);
            el.style.setProperty('-webkit-background-clip', 'text');
            el.style.setProperty('background-clip', 'text');
            el.style.setProperty('-webkit-text-fill-color', 'transparent');
            el.setAttribute('data-hdr-text', '1');
        }
        result.push({
            selector,
            text: (el.textContent ?? '').trim().slice(0, 24),
            color,
            luminance,
            eligible,
            applied: wasApplied,
            inlineColor: wasApplied ? inlineColor : '',
        });
    }
    return result;
}
