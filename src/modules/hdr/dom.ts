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
 * - 应用时清零祖先链上会把元素提升为**合成器层**的属性（backdrop-filter / will-change），
 *   只有这类才阻断；绘制期表面（opacity / filter / clip-path / mask）不阻断，
 *   动了反而造成观感回归——判据与实测见下方 suppressCompositorLayers。
 */

/**
 * HDR 目标选择器清单。
 *
 * 纳入标准（95 项矩阵 + 逐组件核验）：
 * - 元素自身**没有背景板**——HDR 会用 background-color 覆盖目标自身的背景，
 *   像天气的 .weather-info-item（自带 rgba(255,255,255,.1) 胶囊底）、sysmon 的 .tag
 *   （自带蓝色徽章底）这类元素一律排除，否则底色会被吃掉；
 * - 文字亮度达标（机制内置 LUMINANCE_THRESHOLD 过滤深色文字）；
 * - 半透明文字一并纳入：元素自身 opacity 会等比压暗 HDR 亮度，明暗层级自动保留。
 *
 * 已知不阻断但会改变观感的处理：应用时目标会带上 text-shadow: none（继承自
 * yakeli 面板的深色阴影会透过透明字形把 HDR 文字压脏），移除效果时自动还原。
 */
const HDR_TARGET_SELECTORS = [
    // 时钟 / 日期 / 倒数日 / 一言
    '#clock .min',
    '#clock .sec',
    '#oDate .text',
    '#countdown .text',
    '#hitokoto .text',
    '#hitokoto .text1',
    '#hitokoto .text2',
    // 天气（左侧主信息列；右侧 .weather-info-item 因自带胶囊底排除）
    '#weatherTemp',
    '#weatherText',
    '#weatherFeels',
    '#weatherCity',
    // 图片信息（yakeli 板在 .info 容器上，文字 span 自身无背景）
    // 播放器（.title/.artist/.albumTitle 内是 span + svg 图标，只取文字 span）
    // ↑ 两处文字色来自取色主题（--picture-info-color / --player-color），
    //   会随歌曲/壁纸变成深色 → 移入下方 THEME 列表跳过亮度门槛
    // 系统监控（rows 与 cards 两种模式；排除自带徽章底的 .tag）
    '#system-monitor .sysmon-label',
    '#system-monitor .sysmon-value',
    '#system-monitor .sysmon-extra',
    '#system-monitor .sysmon-net-down',
    '#system-monitor .sysmon-net-up',
    '#system-monitor .sysmon-card__value',
    '#system-monitor .sysmon-card__label',
    // 全屏歌词（.word.active 的高亮色由 _fullscreen-lyrics.scss 的 hdr-active 规则保留）
    '#fullscreen-lyrics .lyric-line .original',
    '#fullscreen-lyrics .lyric-line .translation',
    '#fullscreen-lyrics .lyric-line .roman',
    '#lyrics-clock',
];

/**
 * 主题驱动的文字目标：颜色来自取色主题（随歌曲/壁纸变成任意深浅），
 * 不做亮度门槛——用户确认「不用管亮度，HDR 倍率自己会映射」，
 * 深色主题色同样跟随面板发光（同 img 图标的处理原则）。
 */
const HDR_THEME_TARGET_SELECTORS = [
    // 图片信息（取色主题 --picture-info-color）
    '#picture_info .info .title span.right',
    '#picture_info .info .title span.left',
    '#picture_info .info .author span.right',
    '#picture_info .info .author span.left',
    '#picture_info .info .description',
    // 播放器（取色主题 --player-color）
    '#player_control .info .title span.right',
    '#player_control .info .title span.left',
    '#player_control .info .artist span.right',
    '#player_control .info .artist span.left',
    '#player_control .info .albumTitle span.right',
    '#player_control .info .albumTitle span.left',
];

/**
 * HDR 图标目标（内联 SVG，fill="currentColor" 跟随 CSS color）。
 *
 * SVG 路径用不上文字方案的 background-clip: text，改为把超范围值**双写**到
 * CSS `color`（currentColor 图标跟随它）与 SVG `fill`（优先级高于标记里的
 * fill 属性）：哪条路径 Chrome 保留超范围值哪条生效，被钳回白色的一侧就是
 * 图标现状——最坏情况「无变化」，无害探测。
 *
 * 层里的探针仍来自 index.ts 的宿主注入（HDR_PROBE_HOST_SELECTORS）：
 * 这些容器没有 overflow 裁剪，视口外探针与图标同层（同 #clock 的已验证模式）。
 * 图标本身不做亮度门槛以外的任何视觉改动，深色图标（如预警红色）自动跳过。
 */
const HDR_ICON_TARGET_SELECTORS = [
    '#weatherIcon', // 天气主图标（qweather svg，scss 设 color: white）
    '#pIconImg', // 天气逐小时面板大图标
    '#weatherMoonphase .moon-lit', // 月相亮面（.moon-dark 保持 0.25 透明度不发光）
    '#player_control .pause-overlay', // 封面暂停遮罩图标
    '#player_control .control-btn', // 上一首 / 播放暂停 / 下一首
    '.dockbar-add-btn', // Dock「添加项目」按钮
    // base64 img 图标（黑/灰 SVG 平移出视野，可见的是 drop-shadow 位移换色，
    // 见 _mixins.scss icon-position-hide + _picture-info.scss/_player.scss）：
    // 这类改写 inline filter——保留位移与模糊，仅把阴影色换成超范围值
    '#picture_info .titleicon',
    '#picture_info .authoricon',
    '#picture_info .locationicon',
    '#player_control .titleicon',
    '#player_control .artisticon',
    '#player_control .albumTitleicon',
];

/** observer 挂载的容器根（覆盖目标元素及其运行时替换/变色） */
const HDR_ROOT_SELECTORS = [
    '#clock',
    '#oDate',
    '#countdown',
    '#hitokoto',
    '#weather',
    '#picture_info',
    '#player_control',
    '#system-monitor',
    '#fullscreen-lyrics',
];

/** 相对亮度阈值：低于此值（偏暗）的文字不做 HDR 增强 */
const LUMINANCE_THRESHOLD = 0.5;

/**
 * 目标自身携带的探针：把 Rec2020 ICC 图画进目标自己的背景层。
 *
 * 为什么需要它：实测阻断的全部原因是「内容所在的绘制层里没有 Rec2020 ICC 图」。
 * 组件里会建层的元素不止宿主根（例如 yakeli 亚克力的 backdrop-filter 就建在
 * `.clock-block` / `.text` 上），而上层探针进不到这些层里。与其把亚克力这类
 * 壁纸效果清零（观感回归），不如让**每个目标自己带一张探针**——目标就在那一层里，
 * 于是任何祖先建层都不再有影响，壁纸效果可以原样保留。
 *
 * 用背景层而非插入子节点：这些文字元素由 Vue 以单个文本插值渲染
 * （如 `<div class="text">{{ dateText }}</div>`），Vue 更新时会写 textContent，
 * 插进去的子节点会被抹掉；背景层不会有这个问题，也不动 DOM 结构。
 * background-clip 同样用 text：探针那 1 像素因此落在字形内部，与文字本身
 * 混在一起看不出来；HDR 填充色本来也裁到文字上，两者一致。
 * （背景图无法靠 background-position 挪出盒子——超出 clip 盒的背景不会被绘制，
 * 所以「隐形」只能靠 1px + 与文字同域。）
 */
const PROBE_BACKGROUND = [
    ['background-image', 'url("__HDR_PROBE_URL__"), none'],
    ['background-size', '1px 1px, auto'],
    ['background-position', '0 0, 0 0'],
    ['background-repeat', 'no-repeat, no-repeat'],
    ['background-clip', 'text'],
    ['-webkit-background-clip', 'text'],
] as const;

function probeBackgroundValue(prop: string): string {
    const entry = PROBE_BACKGROUND.find(([p]) => p === prop);
    if (!entry) return '';
    return entry[1].replace('__HDR_PROBE_URL__', probeUrl());
}

function probeUrl(): string {
    try {
        return new URL('hdr-probe.png', document.baseURI).href;
    } catch {
        return '';
    }
}

const HDR_PROPS = [
    'background-color',
    'background-image',
    'background-size',
    'background-position',
    'background-repeat',
    '-webkit-background-clip',
    'background-clip',
    '-webkit-text-fill-color',
    // 继承自 yakeli 面板的深色阴影会透过透明字形显形，把 HDR 文字压脏，
    // 应用期间置 none；不阻断（95 项矩阵实测），纯观感处理
    'text-shadow',
] as const;

const applied = new Set<HTMLElement>();
/** 已应用 HDR 的图标目标（容器 HTML 元素或 SVG 形状元素） */
const appliedIcons = new Set<HDRStyledElement>();
/** 图标应用前的 inline color/fill 记录（每轮 refresh 开头还原基色用） */
const iconOverrides = new Map<HDRStyledElement, Map<string, string | null>>();
let observer: MutationObserver | undefined;
let currentMultiplier = 1;
/** 兼容模式（scheduleRefresh 的 rAF 重放也要沿用同一状态） */
let currentCompatMode = false;
let refreshQueued = false;

/** 单个目标的匹配信息（调试器展示选择器用） */
interface CollectedTarget {
    el: Element;
    selector: string;
    kind: 'text' | 'icon';
    /** 主题驱动（取色主题色，可为任意深浅）：跳过亮度门槛 */
    theme?: boolean;
}

function collectTargets(kind: 'text' | 'icon' | 'all' = 'all'): CollectedTarget[] {
    const out: CollectedTarget[] = [];
    const seen = new Set<Element>();
    const scan = (selectors: string[], targetKind: 'text' | 'icon', theme = false): void => {
        if (kind !== 'all' && kind !== targetKind) return;
        for (const selector of selectors) {
            document.querySelectorAll(selector).forEach(el => {
                if (!seen.has(el)) {
                    seen.add(el);
                    out.push({ el, selector, kind: targetKind, theme });
                }
            });
        }
    };
    scan(HDR_TARGET_SELECTORS, 'text');
    scan(HDR_THEME_TARGET_SELECTORS, 'text', true);
    scan(HDR_ICON_TARGET_SELECTORS, 'icon');
    return out;
}

function isSvgElement(el: Element): el is SVGElement {
    return typeof SVGElement !== 'undefined' && el instanceof SVGElement;
}

function isImgElement(el: Element): el is HTMLImageElement {
    return typeof HTMLImageElement !== 'undefined' && el instanceof HTMLImageElement;
}

/** 取 computed filter 里单个 drop-shadow 的参数串。
 * 颜色含嵌套括号（rgb(...)），[^)]+ 会在颜色处提前截断，
 * 故锚定「整个 filter 就是一个 drop-shadow(...)」用贪婪匹配。 */
function shadowFilterInner(img: HTMLImageElement): string | undefined {
    const filter = getComputedStyle(img).getPropertyValue('filter').trim();
    return /^drop-shadow\((.*)\)$/.exec(filter)?.[1];
}

/** img 图标的显示色 = drop-shadow 的颜色（scss 位移换色法），也作亮度门槛依据 */
function readShadowIconColor(img: HTMLImageElement): [number, number, number] | undefined {
    const inner = shadowFilterInner(img);
    if (!inner) return undefined;
    return parseRgb(inner.match(/rgba?\([^)]+\)/)?.[0] ?? '');
}

/** 重建 img 图标的 filter：保留原位移与模糊，仅把阴影色换成超范围值。
 * 注意：原阴影若带 alpha（<1）会被替换成不透明超范围色（本项目阴影均为实色）。 */
function buildShadowFilter(img: HTMLImageElement, color: string): string | undefined {
    const inner = shadowFilterInner(img);
    if (!inner) return undefined;
    const px = Array.from(inner.matchAll(/(-?\d+(?:\.\d+)?)px/g), m => m[1]);
    const [x = '0', y = '0', blur = '0'] = px;
    return `drop-shadow(${x}px ${y}px ${blur}px ${color})`;
}

/** 图标目标必然是其一：HTML 容器宿主或 SVG 形状元素（两者都有 style） */
type HDRStyledElement = HTMLElement | SVGElement;

/** 生成超范围 color() 值（文字背景色与图标 color/fill 共用） */
function hdrColorValue(rgb: [number, number, number], multiplier: number): string {
    const [r, g, b] = rgb;
    const f = (v: number): string => String(Math.round((v / 255) * multiplier * 1000) / 1000);
    return `color(display-p3 ${f(r)} ${f(g)} ${f(b)})`;
}

/** SVG 图标当前的着色：优先 fill（显式指定时），currentColor/未指定回落到 color */
function readIconPaintColor(el: Element): string {
    const cs = getComputedStyle(el);
    if (isSvgElement(el)) {
        const fill = cs.getPropertyValue('fill');
        if (fill && fill !== 'none' && !/currentcolor/i.test(fill)) return fill;
    }
    return cs.getPropertyValue('color') || '';
}

/** 记录原值并写入 inline（value 传 undefined 表示移除） */
function setIconInline(
    el: HDRStyledElement,
    prop: 'color' | 'fill' | 'filter',
    value: string | undefined
): void {
    let record = iconOverrides.get(el);
    if (!record) {
        record = new Map();
        iconOverrides.set(el, record);
    }
    if (!record.has(prop)) record.set(prop, el.style.getPropertyValue(prop) || null);
    if (value === undefined) el.style.removeProperty(prop);
    else el.style.setProperty(prop, value);
}

/** 还原单个元素的 iconOverrides 记录 */
function restoreIconRecord(el: HDRStyledElement): void {
    const record = iconOverrides.get(el);
    if (record) {
        for (const [prop, prev] of record) {
            if (prev) el.style.setProperty(prop, prev);
            else el.style.removeProperty(prop);
        }
        iconOverrides.delete(el);
    }
}

/** 还原图标目标的 inline color/fill（移除效果 / 每轮 refresh 重算前）。
 * 容器宿主会连带还原其子 SVG 的 fill 记录——它们不在 appliedIcons 里，
 * 只走宿主自身的话 fill 会永远留在 HDR 值上。 */
function restoreIconInline(el: HDRStyledElement): void {
    restoreIconRecord(el);
    el.removeAttribute('data-hdr-icon');
    if (!isSvgElement(el)) {
        el.querySelectorAll<SVGElement>('svg').forEach(restoreIconRecord);
    }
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
 * HDR 应用期间被临时清零的「合成器层级」属性。
 *
 * 原理（教程 + hdr-test/matrix.html 逐条实测）：Chrome 在页面存在 Rec2020 ICC 图时
 * 会把**整页**合成为 Rec2020 并保留超范围背景色。关键区别是表面建在哪一层：
 *
 * - **绘制期表面**（saveLayer，与父层同一个 backing）→ 不阻断，实测通过：
 *   `opacity < 1`（0.8 / 0.999 都通过）、`filter`、`clip-path`、`mask-image`、
 *   `contain: paint`、`isolation: isolate`、2D `transform`、`mix-blend-mode: normal`；
 * - **合成器层级提升**（自带 texture，合成时已丢色彩空间）→ 阻断，实测不发光：
 *   `backdrop-filter`、`translateZ(0)`、`backface-visibility: hidden`、
 *   `will-change: transform`。
 *
 * 所以判据不是「是否建表面」，而是「是否被提升为合成层」。
 * 本项目实际命中的只有 `backdrop-filter`：yakeli mixin 恒写入
 * `blur(calc(...))`，毛玻璃开关为 0 时算出来是 `blur(0px)` 而非 `none`，
 * 组件文字因此被整片压回 SDR——这就是「色样条发光、组件文字不发光」的根因。
 *
 * 可安全清零的只有纯渲染属性（清了不改变观感）：`backdrop-filter` 与 `will-change`
 * （后者只是性能提示）。3D transform / backface-visibility 一旦出现在链上只能上报，
 * 不能改写——会破坏布局。
 *
 * `opacity` 与 `filter` **刻意不动**：它们不阻断，清掉反而让组件的毛玻璃底色与
 * 文字阴影变成全不透明（观感回归）。
 */
interface OverrideEntry {
    /** 覆盖前的 inline 值（null = 原本没有 inline，恢复时 removeProperty） */
    prev: string | null;
    /** 覆盖前的 computed 值（调试器扫描要看到「真凶」而不是被我们清掉后的样子） */
    original: string;
}
/** node → (被清除的属性 → 原始值记录)；图标目标可能是 SVG 元素，故键为 Element */
const overrides = new Map<Element, Map<string, OverrideEntry>>();

function setOverride(node: HDRStyledElement, prop: string, value: string, original: string): void {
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

/** will-change 里出现这些关键字就会把元素提升为合成层 */
const WILL_CHANGE_BLOCKING = /transform|opacity|filter/;

/** 该节点所在的绘制层里是否已经有 ICC 探针（节点自身是目标，或子树里有目标） */
function layerHasProbeImage(node: Element): boolean {
    if (node.getAttribute('data-hdr-text') === '1') return true;
    if (node.getAttribute('data-hdr-icon') === '1') return true;
    return !!node.querySelector('[data-hdr-text="1"], [data-hdr-icon="1"]');
}

/**
 * 清零 will-change（纯性能提示，清了不影响观感）；兼容模式下连带清零
 * backdrop-filter（回到已验证最稳的旧机制，代价是亚克力在 HDR 下失效）。
 *
 * **默认（非兼容模式）backdrop-filter 不再清零**：95 项矩阵证明它阻断的唯一原因是
 * 把元素提升为独立层，而每个目标现在自带一张 ICC 探针背景层——目标本身就在那个
 * 被提升的层里，所以层提升不再有害。于是 yakeli 亚克力、毛玻璃这类壁纸效果在
 * HDR 模式下可以原样保留。
 */
function suppressCompositorLayers(el: Element, compatMode: boolean): void {
    let node: Element | null = el;
    while (node && node !== document.body) {
        const cs = getComputedStyle(node);
        if (compatMode) {
            const backdrop = cs.getPropertyValue('backdrop-filter');
            if (backdrop && backdrop !== 'none') {
                // 链上都是 HTML 元素（svg 形状无子元素链），收窄安全
                setOverride(node as HDRStyledElement, 'backdrop-filter', 'none', backdrop);
            }
        }
        const willChange = cs.getPropertyValue('will-change');
        if (willChange && WILL_CHANGE_BLOCKING.test(willChange)) {
            setOverride(node as HDRStyledElement, 'will-change', 'auto', willChange);
        }
        node = node.parentElement;
    }
}

/** 还原所有被临时清除的属性（移除效果 / 每轮 refresh 开头调用） */
function restoreOverrides(): void {
    for (const [node, record] of overrides) {
        // setOverride 只在 HTML 容器链上调用（svg 形状不进 overrides），收窄安全
        const styled = node as HDRStyledElement;
        for (const [prop, entry] of record) {
            if (entry.prev) styled.style.setProperty(prop, entry.prev);
            else styled.style.removeProperty(prop);
        }
    }
    overrides.clear();
}

/**
 * 刷新所有目标：先摘除旧 inline（还原底色）再按当前 computed color 重算。
 * compatMode = 兼容模式（清零祖先 backdrop-filter 的保守回退）。
 */
function refresh(multiplier: number, compatMode: boolean): void {
    setObserverEnabled(false);
    try {
        // 每轮先整体还原再按需重算：目标可能从合格变为不合格（用户改色 / 明暗
        // 节奏逐帧变色），若只加不减，兼容模式下祖先的 backdrop-filter 会永远停在
        // none（毛玻璃失效）。还原与重新应用都在同一帧内同步完成，不会闪。
        restoreOverrides();
        refreshTextTargets(multiplier, compatMode);
        refreshIconTargets(multiplier, compatMode);
    } finally {
        setObserverEnabled(true);
    }
}

function refreshTextTargets(multiplier: number, compatMode: boolean): void {
    for (const { el, theme } of collectTargets('text')) {
        const textEl = el as HTMLElement;
        if (applied.has(textEl)) clearInlineHDR(textEl);
        const rgb = parseRgb(readColor(textEl));
        let eligible = false;
        if (rgb) {
            if (theme) {
                // 主题驱动目标跳过亮度门槛（同 img 图标原则：HDR 倍率自己映射）
                eligible = true;
            } else {
                const [r, g, b] = rgb;
                const luminance = 0.2126 * (r / 255) + 0.7152 * (g / 255) + 0.0722 * (b / 255);
                eligible = luminance >= LUMINANCE_THRESHOLD;
            }
        }
        if (eligible && rgb) {
            // 目标自己带一张 ICC 探针（背景层），祖先建层就不再有害，
            // 于是 yakeli 亚克力这类壁纸效果可以原样保留
            for (const [prop] of PROBE_BACKGROUND) {
                textEl.style.setProperty(prop, probeBackgroundValue(prop));
            }
            // 先打标记：suppressCompositorLayers 据此判断「本层已有探针」
            textEl.setAttribute('data-hdr-text', '1');
            // 兼容模式下回退到清零祖先的合成器属性（保守机制）
            suppressCompositorLayers(textEl, compatMode);
            textEl.style.setProperty('background-color', hdrColorValue(rgb, multiplier));
            textEl.style.setProperty('-webkit-text-fill-color', 'transparent');
            // 面板继承下来的深色阴影会透过透明字形显形，把 HDR 文字压脏
            textEl.style.setProperty('text-shadow', 'none');
            applied.add(textEl);
        } else {
            applied.delete(textEl);
        }
    }
}

/** img 图标上一次写入的 inline filter 值（用于识别应用是否覆写了新基色） */
const iconAppliedFilter = new WeakMap<HTMLImageElement, string>();

/** 更新 iconOverrides 记录里某属性的「原始值」（应用覆写后 prev 要跟着新值走） */
function updateIconPrev(
    el: HDRStyledElement,
    prop: 'color' | 'fill' | 'filter',
    appValue: string
): void {
    const record = iconOverrides.get(el);
    if (record) record.set(prop, appValue);
}

function refreshIconTargets(multiplier: number, compatMode: boolean): void {
    for (const { el } of collectTargets('icon')) {
        const iconEl = el as HDRStyledElement;
        const isImg = isImgElement(iconEl);

        // img 位移换色图标的基色由**应用直接写 inline filter**（thumbnailColor
        // 的 applyIconColor，换歌即覆写）。若走「还原 prev 再重读」，prev 是
        // 应用第一次写的旧色——还原动作会把应用刚写的新色盖回旧色，图标永远
        // 停在旧主题。改为：inline 与我们上次写入的一致 → 未变，跳过；不一致
        // → 应用覆写了新基色，更新 prev 为应用新值并以它重放 HDR。
        if (appliedIcons.has(iconEl) && isImg) {
            const img = iconEl as HTMLImageElement;
            const appliedFilter = iconAppliedFilter.get(img);
            const cur = img.style.getPropertyValue('filter');
            if (appliedFilter !== undefined && cur === appliedFilter) continue;
            if (appliedFilter !== undefined && cur) {
                updateIconPrev(iconEl, 'filter', cur);
                const base = parseRgb(cur.match(/rgba?\([^)]+\)/)?.[0] ?? '');
                if (base) {
                    const filter = buildShadowFilter(img, hdrColorValue(base, multiplier));
                    if (filter) {
                        setIconInline(img, 'filter', filter);
                        iconAppliedFilter.set(img, filter);
                        continue;
                    }
                }
            }
            restoreIconInline(iconEl);
            iconAppliedFilter.delete(img);
        } else if (appliedIcons.has(iconEl)) {
            restoreIconInline(iconEl);
        }

        // 取色与写入值：img 图标取 drop-shadow 颜色，其余取 color/fill
        const rgb = isImg ? readShadowIconColor(iconEl) : parseRgb(readIconPaintColor(iconEl));
        let eligible = false;
        if (rgb) {
            if (isImg) {
                // img 位移换色图标不做亮度门槛（用户确认）：HDR 倍率直接作用在
                // 主题色上，深色主题色（如播放器取色）也要跟随面板整体发光
                eligible = true;
            } else {
                const [r, g, b] = rgb;
                const luminance = 0.2126 * (r / 255) + 0.7152 * (g / 255) + 0.0722 * (b / 255);
                eligible = luminance >= LUMINANCE_THRESHOLD;
            }
        }
        if (eligible && rgb) {
            const value = hdrColorValue(rgb, multiplier);
            if (isImgElement(iconEl)) {
                // 位移换色法：只换阴影色，位移/模糊原样保留
                const filter = buildShadowFilter(iconEl, value);
                if (filter) {
                    setIconInline(iconEl, 'filter', filter);
                    iconAppliedFilter.set(iconEl, filter);
                }
            } else if (isSvgElement(iconEl)) {
                // 选择器直接命中 SVG 形状（如月相亮面 path）：只写 fill
                setIconInline(iconEl, 'fill', value);
            } else {
                // 容器宿主：color 走 currentColor 图标，fill 直写子 SVG
                // （CSS fill 优先级高于标记里的 fill 属性）
                setIconInline(iconEl, 'color', value);
                iconEl
                    .querySelectorAll<SVGElement>('svg')
                    .forEach(svg => setIconInline(svg, 'fill', value));
                suppressCompositorLayers(iconEl, compatMode);
            }
            iconEl.setAttribute('data-hdr-icon', '1');
            appliedIcons.add(iconEl);
        } else {
            appliedIcons.delete(iconEl);
        }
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
        refresh(currentMultiplier, currentCompatMode);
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
        // body 的 inline style 是取色主题变量的挂载点（--player-color /
        // --picture-info-color 等）：换歌/换壁纸只改这里，组件根无任何
        // mutation，不观察 body 的话钉住的 HDR 颜色不会跟随主题更新
        if (document.body) {
            observer?.observe(document.body, {
                attributes: true,
                attributeFilter: ['style'],
            });
        }
    } else {
        observer?.disconnect();
        observer = undefined;
    }
}

/**
 * 应用 HDR 增强。
 * multiplier = 强度百分比 / 100（1.0 时视觉上等于 SDR 原色）；
 * compatMode = 兼容模式（清零祖先 backdrop-filter 的保守回退）。
 */
export function applyHDREffect(multiplier: number, compatMode = false): void {
    currentMultiplier = multiplier;
    currentCompatMode = compatMode;
    refresh(multiplier, compatMode);
}

/** 移除全部 HDR inline 样式并停止观察，恢复组件原样 */
export function removeHDREffect(): void {
    setObserverEnabled(false);
    restoreOverrides();
    for (const el of Array.from(applied)) clearInlineHDR(el);
    applied.clear();
    for (const el of Array.from(appliedIcons)) restoreIconInline(el);
    appliedIcons.clear();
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
    for (const { el, selector, kind } of collectTargets('all')) {
        // 已应用元素先摘除 inline 才能读到基础色；摘除前先记下原内联值，
        // 读完原样恢复，避免 inspector 本身改变视觉
        if (kind === 'icon') {
            const iconEl = el as HDRStyledElement;
            const wasApplied = appliedIcons.has(iconEl);
            const inlineValue =
                iconEl.style.getPropertyValue('fill') ||
                iconEl.style.getPropertyValue('color') ||
                iconEl.style.getPropertyValue('filter');
            if (wasApplied) restoreIconInline(iconEl);
            let color: string;
            if (isImgElement(iconEl)) {
                const shadowRgb = readShadowIconColor(iconEl);
                color = shadowRgb ? `rgb(${shadowRgb[0]}, ${shadowRgb[1]}, ${shadowRgb[2]})` : '';
            } else {
                color = readIconPaintColor(iconEl);
            }
            const rgb = parseRgb(color);
            const isImg = isImgElement(iconEl);
            let luminance = 0;
            let eligible = false;
            if (rgb) {
                const [r, g, b] = rgb;
                luminance =
                    Math.round(
                        (0.2126 * (r / 255) + 0.7152 * (g / 255) + 0.0722 * (b / 255)) * 1000
                    ) / 1000;
                // 与 refreshIconTargets 一致：img 位移换色图标不做亮度门槛
                eligible = isImg || luminance >= LUMINANCE_THRESHOLD;
            }
            if (wasApplied) {
                if (isImgElement(iconEl)) setIconInline(iconEl, 'filter', inlineValue || undefined);
                else if (isSvgElement(iconEl))
                    setIconInline(iconEl, 'fill', inlineValue || undefined);
                else {
                    setIconInline(iconEl, 'color', inlineValue || undefined);
                    iconEl
                        .querySelectorAll<SVGElement>('svg')
                        .forEach(svg => setIconInline(svg, 'fill', inlineValue || undefined));
                }
                iconEl.setAttribute('data-hdr-icon', '1');
            }
            result.push({
                selector,
                text: '(svg icon)',
                color,
                luminance,
                eligible,
                applied: wasApplied,
                inlineColor: wasApplied ? inlineValue : '',
            });
            continue;
        }
        const textEl = el as HTMLElement;
        const wasApplied = applied.has(textEl);
        const inlineColor = wasApplied ? textEl.style.getPropertyValue('background-color') : '';
        if (wasApplied) clearInlineHDR(textEl);
        const color = readColor(textEl);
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
            textEl.style.setProperty('background-color', inlineColor);
            textEl.style.setProperty('-webkit-background-clip', 'text');
            textEl.style.setProperty('background-clip', 'text');
            textEl.style.setProperty('-webkit-text-fill-color', 'transparent');
            textEl.setAttribute('data-hdr-text', '1');
        }
        result.push({
            selector,
            text: (textEl.textContent ?? '').trim().slice(0, 24),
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
 * 祖先属性扫描规则。
 *
 * 判据与清单来自 hdr-test/css-matrix.html 的 95 项实测（两种探针模式各一轮）：
 *
 * - 「行级探针」模式（探针在条件容器外）共 17 项不亮，逐项检查后**全部是会把元素
 *   提升为合成器层/表面的属性**：position:fixed/sticky、定位元素上非 auto 的
 *   z-index、contain:strict、mix-blend-mode≠normal、3D 变换、backface-visibility:hidden、
 *   backdrop-filter（含 blur(0px)）、will-change:transform/opacity/filter、运行中的 animation。
 * - 「格内探针」模式（探针随内容进入同一层）里这些全部恢复正常，说明它们不是钳制
 *   颜色，而是让内容离开了探针所在的层。
 * - 反过来说，**绘制期表面不阻断**：opacity、filter:blur/drop-shadow、clip-path、
 *   mask-image、contain:paint/layout/content、isolation、2D 变换、text-shadow、
 *   box-shadow、border-radius、overflow、writing-mode、columns 等实测全部通过。
 *
 * 也就是说：唯一要对付的是「合成器层级提升」。能安全清零的只有 backdrop-filter 与
 * will-change（纯渲染属性）；其余会破坏布局/功能，只上报。
 */
export type HDRBlockerVerdict = 'cleared' | 'covered' | 'unhandled' | 'harmless';

interface BlockerRule {
    prop: string;
    note: string;
    /** 实测是否阻断 HDR */
    blocking: boolean;
    /** dom 层是否已在应用期间自动清零 */
    handled: boolean;
    isBlocker: (value: string) => boolean;
}

/** 3D 变换强制合成层；2D 变换不会（实测 2D 全通过） */
const TRANSFORM_3D = /matrix3d|translate3d|translateZ|rotateX|rotateY|rotate3d|perspective/i;

const BLOCKER_RULES: BlockerRule[] = [
    // —— 实测阻断，且可安全清零
    {
        prop: 'backdrop-filter',
        note: '背景滤镜 → 合成层（blur(0px) 也算），已自动清零',
        blocking: true,
        handled: true,
        isBlocker: v => v !== 'none',
    },
    {
        prop: 'will-change',
        note: '预设合成层（transform/opacity/filter），已自动清零',
        blocking: true,
        handled: true,
        isBlocker: v => WILL_CHANGE_BLOCKING.test(v),
    },
    // —— 实测阻断，但清零会破坏布局/功能，只能上报
    {
        prop: 'position',
        note: 'fixed/sticky 会提升为合成层；不能清零（会破坏布局）',
        blocking: true,
        handled: false,
        isBlocker: v => v === 'fixed' || v === 'sticky',
    },
    {
        prop: 'z-index',
        note: '定位元素上非 auto 的 z-index 会建层；不能清零（会改变层叠次序）',
        blocking: true,
        handled: false,
        isBlocker: v => v !== 'auto',
    },
    {
        prop: 'transform',
        note: '3D 变换强制合成层；不能清零（会破坏布局）',
        blocking: true,
        handled: false,
        isBlocker: v => TRANSFORM_3D.test(v),
    },
    {
        prop: 'backface-visibility',
        note: 'hidden 强制合成层；不能清零（旋转元素会露出背面）',
        blocking: true,
        handled: false,
        isBlocker: v => v === 'hidden',
    },
    {
        prop: 'mix-blend-mode',
        note: '非 normal 需独立混合组（实测阻断）；不能清零（会改变混合效果）',
        blocking: true,
        handled: false,
        isBlocker: v => v !== 'normal',
    },
    {
        prop: 'contain',
        note: 'strict 实测阻断（paint/layout/content 单独用未阻断）；不能清零',
        blocking: true,
        handled: false,
        isBlocker: v => v.includes('strict'),
    },
    {
        prop: 'animation',
        note: '运行中的动画会提升为合成层；不能清零（会停掉动画）',
        blocking: true,
        handled: false,
        isBlocker: v => v !== 'none' && v !== '',
    },
    // —— 实测不阻断：绘制期表面与父层共用 backing，列出以便确认链上情况
    {
        prop: 'opacity',
        note: '绘制期透明组（组件根 --*-opacity），实测不阻断',
        blocking: false,
        handled: false,
        isBlocker: v => parseFloat(v) < 1,
    },
    {
        prop: 'filter',
        note: '绘制期滤镜（blur/drop-shadow 实测不阻断），实测不阻断',
        blocking: false,
        handled: false,
        isBlocker: v => v !== 'none',
    },
    {
        prop: 'transform',
        note: '2D 变换（组件居中用的 translate 在此列），实测不阻断',
        blocking: false,
        handled: false,
        isBlocker: v => v !== 'none',
    },
    {
        prop: 'clip-path',
        note: '绘制期裁剪，实测不阻断',
        blocking: false,
        handled: false,
        isBlocker: v => v !== 'none',
    },
    {
        prop: 'mask-image',
        note: '绘制期遮罩，实测不阻断',
        blocking: false,
        handled: false,
        isBlocker: v => v !== 'none',
    },
    {
        prop: 'text-shadow',
        note: '模糊阴影属绘制期 saveLayer，实测不阻断（早前误判为真凶）',
        blocking: false,
        handled: false,
        isBlocker: v => v !== 'none',
    },
    {
        prop: 'contain',
        note: 'paint/layout/content 单独使用实测不阻断',
        blocking: false,
        handled: false,
        isBlocker: v => /paint|layout|content/.test(v),
    },
    {
        prop: 'isolation',
        note: '独立混合组，实测不阻断',
        blocking: false,
        handled: false,
        isBlocker: v => v === 'isolate',
    },
];

/** 单个扫描项（同一节点同一属性跨目标合并） */
export interface HDRBlockerInfo {
    node: string;
    prop: string;
    note: string;
    /** 清除前的 computed 值（效果激活时也能看到「真凶」原值） */
    value: string;
    /** 实测是否阻断 HDR */
    blocking: boolean;
    /** 是否已在应用期间被自动清零 */
    handled: boolean;
    /**
     * 该节点内部是否已有探针。
     * 阻断的本质是「内容所在的层里没有 Rec2020 ICC 图」，而本项目会给每个 HDR
     * 宿主注入一张探针——所以宿主自身的层提升（如 #clock 的 z-index）会被探针
     * 覆盖而不再有害；宿主内部再冒出来的层才会真的断。
     */
    probeCovered: boolean;
    verdict: HDRBlockerVerdict;
    /** 受影响的 HDR 目标选择器 */
    selectors: string[];
}

function describeNode(node: Element): string {
    const tag = node.tagName.toLowerCase();
    const id = node.id ? `#${node.id}` : '';
    const cls =
        typeof node.className === 'string' && node.className.trim()
            ? `.${node.className.trim().split(/\s+/).join('.')}`
            : '';
    return `${tag}${id}${cls}`;
}

/** 排序权重：未处理的阻断项最需要被看到 */
const VERDICT_ORDER: Record<HDRBlockerVerdict, number> = {
    unhandled: 0,
    cleared: 1,
    covered: 2,
    harmless: 3,
};

/**
 * 扫描所有目标到 body 的祖先链，列出可疑属性及其实际影响。
 * 这是「不知道哪条 CSS 影响了效果」的答案来源：面板直接显示节点 + 属性 + 原值 + 判定。
 */
export function inspectCompositingBlockers(): HDRBlockerInfo[] {
    const grouped = new Map<string, HDRBlockerInfo>();
    // 同一 tag+class 的不同节点（如各组件里的 div.text）必须分开成行，
    // 故用节点身份而非描述串做键
    const nodeIds = new WeakMap<Element, number>();
    let nextNodeId = 0;
    for (const { el, selector } of collectTargets('all')) {
        let node: Element | null = el;
        while (node && node !== document.body) {
            const cs = getComputedStyle(node);
            const record = overrides.get(node);
            let nodeId = nodeIds.get(node);
            if (nodeId === undefined) {
                nodeId = nextNodeId++;
                nodeIds.set(node, nodeId);
            }
            for (const rule of BLOCKER_RULES) {
                const props =
                    rule.prop === 'mask-image' ? ['mask-image', '-webkit-mask-image'] : [rule.prop];
                let value = '';
                for (const p of props) {
                    const raw = record?.get(p)?.original ?? cs.getPropertyValue(p);
                    if (raw) {
                        value = raw;
                        break;
                    }
                }
                if (!value || !rule.isBlocker(value)) continue;
                // 同一属性可能有多条规则（transform 的 3D / 2D、contain 的 strict /
                // 其他值），先匹配到的胜出——规则表已把阻断的排在后面那条之前
                const key = `${nodeId}|${rule.prop}`;
                const existing = grouped.get(key);
                if (existing) {
                    if (!existing.selectors.includes(selector)) existing.selectors.push(selector);
                } else {
                    // 该层的 ICC 图来源有两种：宿主里注入的探针节点，
                    // 或目标自己用背景层带的探针（层提升不再有害）
                    const probeCovered =
                        !!node.querySelector('.hdr-probe') || layerHasProbeImage(node);
                    grouped.set(key, {
                        node: describeNode(node),
                        prop: rule.prop,
                        note: rule.note,
                        value,
                        blocking: rule.blocking,
                        handled: rule.handled,
                        probeCovered,
                        verdict: rule.handled
                            ? 'cleared'
                            : rule.blocking
                              ? probeCovered
                                  ? 'covered'
                                  : 'unhandled'
                              : 'harmless',
                        selectors: [selector],
                    });
                }
            }
            node = node.parentElement;
        }
    }
    return Array.from(grouped.values()).sort(
        (a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict]
    );
}
