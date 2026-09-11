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
 *   刷新期间短暂断开 observer，避免自身 inline 写入回环触发；
 * - 应用时清除祖先链上的「合成隔离」属性（opacity<1 / backdrop-filter / filter），
 *   否则子树被单独栅格化回 SDR，超范围颜色被钳制——详见下方 suppressIsolators。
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
 * HDR 应用期间被临时清零的「合成隔离」属性。
 *
 * 原理（教程 + hdr-test 实测）：Chrome 在页面存在 Rec2020 ICC 图时会把**整页**
 * 合成为 Rec2020 并保留超范围背景色；但一旦某个元素被提升为独立渲染表面，
 * 它会在 sRGB 下单独栅格化、再混合回父层，超范围值就在这一步被钳制回 SDR。
 * 这就是「调试器色样条发光、组件文字不发光」的根因——色样条是裸元素，
 * 组件文字却层层套着会建表面的属性：
 *
 * - `opacity < 1`：组件根的 `opacity: var(--*-opacity)`（_base.scss 默认 0.8，
 *   用户在设置里能改）→ 透明图层；
 * - `backdrop-filter`：yakeli mixin 恒写入 `blur(calc(...))`，即使毛玻璃开关
 *   为 0，计算的也是 `blur(0px)` 而非 `none`，照样建表面；
 * - `filter`：同上，任何非 none 值都建表面。
 *
 * 应用期间临时清零，移除效果时按原值恢复。透明度不是白丢的：清零时把原始 α
 * 记下来连乘，作为颜色整体系数乘回增强色（见 refresh），于是 100% 强度下的
 * 观感与原透明度一致，100% 以上的部分才是真正新增的 HDR 亮度。
 */
interface OverrideEntry {
    /** 覆盖前的 inline 值（null = 原本没有 inline，恢复时 removeProperty） */
    prev: string | null;
    /** 覆盖前的 computed 值（调试器扫描要看到「真凶」而不是被我们清掉后的样子） */
    original: string;
}
/** node → (被清除的属性 → 原始值记录) */
const overrides = new Map<HTMLElement, Map<string, OverrideEntry>>();
/** node → 清除前的 computed opacity（每轮 refresh 重建，反映最新透明度配置） */
const originalOpacity = new Map<HTMLElement, number>();

/** 会把子树压回 SDR 的滤镜类属性 */
const SUPPRESSED_PROPS = ['backdrop-filter', 'filter'] as const;

function setOverride(node: HTMLElement, prop: string, value: string, original: string): void {
    let record = overrides.get(node);
    if (!record) {
        record = new Map();
        overrides.set(node, record);
    }
    if (!record.has(prop)) {
        record.set(prop, { prev: node.style.getPropertyValue(prop) || null, original });
    }
    node.style.setProperty(prop, value);
}

/**
 * 沿祖先链（含自身）清除合成隔离属性，返回被清除的透明度乘积 α。
 * 必须在写入增强色**之前**调用：α 只在 computed opacity 还没被清除时读得到。
 */
function suppressIsolators(el: HTMLElement): number {
    let alpha = 1;
    let node: HTMLElement | null = el;
    while (node && node !== document.body) {
        const cs = getComputedStyle(node);
        let orig = originalOpacity.get(node);
        if (orig === undefined) {
            const parsed = parseFloat(cs.opacity);
            orig = Number.isFinite(parsed) ? parsed : 1;
            originalOpacity.set(node, orig);
        }
        if (orig < 1) {
            alpha *= orig;
            setOverride(node, 'opacity', '1', String(orig));
        }
        for (const prop of SUPPRESSED_PROPS) {
            const value = cs.getPropertyValue(prop);
            if (value && value !== 'none') {
                setOverride(node, prop, 'none', value);
                break; // 每个节点清一种即可
            }
        }
        node = node.parentElement;
    }
    return alpha;
}

/** 还原所有被临时清除的属性（移除效果 / 每轮 refresh 开头调用） */
function restoreOverrides(): void {
    for (const [node, record] of overrides) {
        for (const [prop, entry] of record) {
            if (entry.prev) node.style.setProperty(prop, entry.prev);
            else node.style.removeProperty(prop);
        }
    }
    overrides.clear();
    originalOpacity.clear();
}

/** 刷新所有目标：先摘除旧 inline（还原底色）再按当前 computed color 重算 */
function refresh(multiplier: number): void {
    setObserverEnabled(false);
    try {
        // 每轮先整体还原再按需重算：目标可能从合格变为不合格（用户改色 / 明暗
        // 节奏逐帧变色），若只加不减，祖先 opacity 会永远停在 1——透明设置失效。
        // 还原与重新应用都在同一帧内同步完成，不会闪。
        restoreOverrides();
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
                // 先消除祖先合成隔离并取回原始 α，再按 α 折算增强色：
                // 100% 强度 ≈ 原透明度下的观感，超出部分才是 HDR 增量
                const alpha = suppressIsolators(el);
                const f = (v: number): string =>
                    String(Math.round((v / 255) * multiplier * alpha * 1000) / 1000);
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
    restoreOverrides();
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

/**
 * 会阻断 HDR 的祖先属性清单。
 *
 * 判据：是否把元素提升为独立渲染表面（或独立混合组）。一旦如此，超范围
 * color() 会在该表面内被钳制回 SDR。`handled` 表示 dom 层是否已在应用期间
 * 自动临时清零；未处理的项由调试器原样列出，交给人工判断。
 */
interface BlockerRule {
    prop: string;
    note: string;
    handled: boolean;
    isBlocker: (value: string) => boolean;
}
const BLOCKER_RULES: BlockerRule[] = [
    { prop: 'opacity', note: '透明图层（<1 即建表面）', handled: true, isBlocker: v => parseFloat(v) < 1 },
    { prop: 'backdrop-filter', note: '背景滤镜', handled: true, isBlocker: v => v !== 'none' },
    { prop: 'filter', note: '滤镜', handled: true, isBlocker: v => v !== 'none' },
    {
        prop: 'mix-blend-mode',
        note: '混合模式（非 normal 会建独立混合组）',
        handled: false,
        isBlocker: v => v !== 'normal',
    },
    { prop: 'isolation', note: '独立混合组', handled: false, isBlocker: v => v === 'isolate' },
    {
        prop: 'will-change',
        note: '预设合成层',
        handled: false,
        isBlocker: v => /transform|opacity|filter/.test(v),
    },
    {
        prop: 'contain',
        note: '绘制包含',
        handled: false,
        isBlocker: v => /paint|strict|content/.test(v),
    },
    { prop: 'clip-path', note: '裁剪层', handled: false, isBlocker: v => v !== 'none' },
    { prop: 'mask-image', note: '遮罩层', handled: false, isBlocker: v => v !== 'none' },
    {
        prop: 'transform',
        note: '变换层（组件居中用的 translate(-50%,-50%) 也在此列）',
        handled: false,
        isBlocker: v => v !== 'none',
    },
    {
        prop: 'backface-visibility',
        note: '强制合成层',
        handled: false,
        isBlocker: v => v === 'hidden',
    },
];

/** 单个阻断项（同一节点同一属性跨目标合并） */
export interface HDRBlockerInfo {
    node: string;
    prop: string;
    note: string;
    /** 清除前的 computed 值（效果激活时也能看到「真凶」原值） */
    value: string;
    /** 是否已在应用期间被自动清零 */
    handled: boolean;
    /** 受影响的 HDR 目标选择器 */
    selectors: string[];
}

function describeNode(node: HTMLElement): string {
    const tag = node.tagName.toLowerCase();
    const id = node.id ? `#${node.id}` : '';
    const cls =
        typeof node.className === 'string' && node.className.trim()
            ? `.${node.className.trim().split(/\s+/).join('.')}`
            : '';
    return `${tag}${id}${cls}`;
}

/**
 * 扫描所有目标到 body 的祖先链，列出会阻断 HDR 的属性。
 * 这是「不知道哪条 CSS 影响了效果」的答案来源：面板直接显示节点 + 属性 + 原值。
 */
export function inspectCompositingBlockers(): HDRBlockerInfo[] {
    const grouped = new Map<string, HDRBlockerInfo>();
    // 同一 tag+class 的不同节点（如各组件里的 div.text）必须分开成行，
    // 故用节点身份而非描述串做键
    const nodeIds = new WeakMap<HTMLElement, number>();
    let nextNodeId = 0;
    for (const { el, selector } of collectTargets()) {
        let node: HTMLElement | null = el;
        while (node && node !== document.body) {
            const cs = getComputedStyle(node);
            const record = overrides.get(node);
            let nodeId = nodeIds.get(node);
            if (nodeId === undefined) {
                nodeId = nextNodeId++;
                nodeIds.set(node, nodeId);
            }
            for (const rule of BLOCKER_RULES) {
                const props = rule.prop === 'mask-image' ? ['mask-image', '-webkit-mask-image'] : [rule.prop];
                let value = '';
                for (const p of props) {
                    const raw = record?.get(p)?.original ?? cs.getPropertyValue(p);
                    if (raw) {
                        value = raw;
                        break;
                    }
                }
                if (!value || !rule.isBlocker(value)) continue;
                const nodeName = describeNode(node);
                const key = `${nodeId}|${rule.prop}`;
                const existing = grouped.get(key);
                if (existing) {
                    if (!existing.selectors.includes(selector)) existing.selectors.push(selector);
                } else {
                    grouped.set(key, {
                        node: nodeName,
                        prop: rule.prop,
                        note: rule.note,
                        value,
                        handled: rule.handled,
                        selectors: [selector],
                    });
                }
            }
            node = node.parentElement;
        }
    }
    return Array.from(grouped.values());
}
