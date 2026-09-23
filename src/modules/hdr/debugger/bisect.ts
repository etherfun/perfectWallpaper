/**
 * HDR 现场排查开关（调试器专用）
 *
 * 背景：`color()` 超范围值是否直出 HDR 由 Chrome 的页面级判定决定，而这个判定
 * 没有对外可读的信号——检测通过、inline 样式正确、日志干净，也可能整页仍被钳制。
 * 静态读代码排查的代价极高（本项目已因此误判两次），所以把「候选变量」做成
 * 一键开关：逐个打开，看哪一个让文字发光，答案立刻确定。
 *
 * 候选分两类：
 * 1. 探针位置/形态 —— 探针图必须被真实绘制，且可能与 HDR 内容是否同处一个
 *    绘制层/堆叠上下文有关（matrix.html 里探针与内容是同一层，正常工作）；
 * 2. 页面级合成干扰 —— 全屏 video/canvas/背景层、#app-root 的堆叠上下文。
 *
 * 还原用「首次改动前的 inline 快照」而不是链式 undo 闭包：开关之间会重叠
 * （例如「只留 #app-root」也隐藏 video），链式 undo 会互相覆盖，留下还原不净的
 * 中间态。快照方案对任意重叠/任意顺序都成立。非样式类开关（如 canvas 层的
 * SDR 对照）走 REVERT_ACTIONS 显式还原。
 */

import { setHDRCanvasBypass } from '../canvasHDR';

/** 调试器展示用的开关描述 */
export interface HDRBisectItem {
    id: string;
    label: string;
    hint: string;
}

export const HDR_BISECT_ITEMS: HDRBisectItem[] = [
    {
        id: 'bg-canvas-sdr',
        label: '背景 HDR 层切 SDR 对照',
        hint: '把 bg-image 层的增益强制为 1（输出=源图）。切开关看背景变不变：有变化 ⇒ 管线与合成器都在直出 HDR，效果强弱只是增益参数问题；毫无变化 ⇒ 当前环境的合成器把 >1 钳回了 SDR（canvas HDR 在此环境不可用）',
    },
    {
        id: 'probe-abs-body',
        label: '探针：body 内绝对定位 32px',
        hint: '换成 absolute（不进合成层）+ 放大 + 不透明，排除「fixed 自成一层的探针不触发页面判定」',
    },
    {
        id: 'probe-inflow-body',
        label: '探针：文档流内 32px',
        hint: '对齐 matrix.html 里已验证可用的形态（静态、在流、显眼）',
    },
    {
        id: 'probe-in-app-root',
        label: '探针：移入 #app-root',
        hint: '与时钟文字同一子树/堆叠上下文（matrix 页探针与内容同层，怀疑这是关键）',
    },
    {
        id: 'probe-in-clock',
        label: '探针：移入 #clock',
        hint: '与目标元素同层同堆叠上下文，最贴近「同层才生效」的假设',
    },
    {
        id: 'hide-video',
        label: '隐藏全屏 <video>',
        hint: '#myvideo 是铺满视口的合成层，视频层可能把整帧输出拉回 SDR',
    },
    {
        id: 'hide-canvas',
        label: '隐藏全部 <canvas>',
        hint: 'sakura/音频可视化/粒子都是铺满视口的 canvas，同样是独立合成层',
    },
    {
        id: 'hide-background',
        label: '隐藏背景层 #background-container',
        hint: '铺满视口且 .background-layer 带 will-change: filter（强制合成层）',
    },
    {
        id: 'app-root-unstack',
        label: '#app-root 取消 position/z-index',
        hint: '去掉 #app-root 的堆叠上下文（position: relative + z-index: 1）',
    },
    {
        id: 'hide-extras',
        label: '只留 #app-root（隐藏其余一切）',
        hint: 'video + canvas + audio + 背景层一起隐藏，最干净的最小页面',
    },
    {
        id: 'strip-text-decor',
        label: '剥离文字装饰（阴影/滤镜）',
        hint: '目标及祖先的 text-shadow / box-shadow / filter / backdrop-filter / will-change 全部清零',
    },
    {
        id: 'strip-box-decor',
        label: '剥离盒子装饰（背景/边框/圆角/内边距）',
        hint: 'background-color / background-image / border / border-radius / padding / overflow',
    },
    {
        id: 'strip-layer-css',
        label: '剥离图层类 CSS（透明度/过渡/动画/混合/遮罩/裁剪）',
        hint: 'opacity / transition / animation / mix-blend-mode / isolation / contain / mask / clip-path',
    },
    {
        id: 'strip-all',
        label: '移除全部与布局无关的 CSS',
        hint: '上面三组一起剥离，目标与祖先只留布局属性——用于确认是否还有装饰性 CSS 在钳制',
    },
    {
        id: 'clone-at-clock',
        label: '在时钟位置插入 HDR 文字克隆',
        hint: 'A 放在 #app-root 内、时钟上方（祖先链无 transform）；B 放进 #clock 内（共享 transform）。用来区分「组件 CSS」与「#app-root 上下文」',
    },
    {
        id: 'clock-no-transform',
        label: '组件根去掉居中 transform（改等效负 margin）',
        hint: '组件居中写的是 transform: translate(-50%,-50%)。用负 margin 把位置保持得一模一样、只去掉 transform，验证「2D 变换把子树提升为独立图层」——祖先链上最后一个可疑属性',
    },
    {
        id: 'probe-invisible',
        label: '探针完全透明（opacity: 0）',
        hint: '探针默认已缩到 1×1。这一项把它设为完全透明，用来验证「完全不显示时是否仍能生效」——若时钟仍发光，就把默认值改成完全透明，壁纸上彻底看不到',
    },
    {
        id: 'probe-offscreen',
        label: '探针位移移出画面（left: -9999px）',
        hint: '仍然留在宿主所在的层里，只是用位移挪到视口外。用来验证 Chrome 的色彩空间判定是看「层里的绘制记录」还是看「真正落盘的像素」——若时钟仍发光，就说明可以彻底挪出画面、壁纸上完全不存在',
    },
];

/** 首次改动前的 inline 快照 */
const savedStyles = new Map<HTMLElement, string>();
let savedProbeHome: { parent: Node; next: Node | null } | null = null;
/** 开关自己创建的节点（还原时要删掉） */
const createdNodes: HTMLElement[] = [];

/** 已应用的开关（保持开启顺序） */
const applied = new Set<string>();

/** 需要保留的布局/文字外观属性之外，其余一律可剥离 */
const STRIP_GROUPS: Record<string, [string, string][]> = {
    'strip-text-decor': [
        ['text-shadow', 'none'],
        ['box-shadow', 'none'],
        ['filter', 'none'],
        ['backdrop-filter', 'none'],
        ['will-change', 'auto'],
    ],
    'strip-box-decor': [
        ['background-color', 'transparent'],
        ['background-image', 'none'],
        ['border', 'none'],
        ['border-radius', '0'],
        ['padding', '0'],
        ['overflow', 'visible'],
    ],
    'strip-layer-css': [
        ['opacity', '1'],
        ['transition', 'none'],
        ['animation', 'none'],
        ['mix-blend-mode', 'normal'],
        ['isolation', 'auto'],
        ['contain', 'none'],
        ['mask-image', 'none'],
        ['-webkit-mask-image', 'none'],
        ['clip-path', 'none'],
    ],
};

/** 需要遍历的 HDR 目标（与 dom.ts 的选择器一致） */
const TARGET_SELECTORS = [
    '#clock .min',
    '#clock .sec',
    '#oDate .text',
    '#countdown .text',
    '#hitokoto .text',
    '#hitokoto .text1',
    '#hitokoto .text2',
];

function eachTargetChain(visit: (node: HTMLElement) => void): void {
    const seen = new Set<HTMLElement>();
    for (const selector of TARGET_SELECTORS) {
        for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
            let node: HTMLElement | null = el;
            while (node && node !== document.body) {
                if (!seen.has(node)) {
                    seen.add(node);
                    visit(node);
                }
                node = node.parentElement;
            }
        }
    }
}

/** 按组剥离装饰性 CSS（不影响布局：position/top/left/transform/display/尺寸/字号不变） */
function stripGroup(group: string): void {
    const props = STRIP_GROUPS[group];
    if (!props) return;
    eachTargetChain(node => {
        remember(node);
        for (const [prop, value] of props) node.style.setProperty(prop, value);
    });
}

function probe(): HTMLElement | null {
    return document.querySelector<HTMLElement>('.hdr-probe');
}

/** 记录节点的原始 inline 样式（只记第一次） */
function remember(node: HTMLElement): void {
    if (!savedStyles.has(node)) savedStyles.set(node, node.style.cssText);
}

function rememberProbeHome(el: HTMLElement): void {
    if (!savedProbeHome && el.parentNode) {
        savedProbeHome = { parent: el.parentNode, next: el.nextSibling };
    }
}

function hideOne(selector: string): void {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) return;
    remember(el);
    el.style.display = 'none';
}

function hideAll(selector: string): void {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
        remember(el);
        el.style.display = 'none';
    }
}

function moveProbe(host: HTMLElement | null): void {
    const el = probe();
    if (!el) return;
    rememberProbeHome(el);
    (host ?? document.body).appendChild(el);
}

const ACTIONS: Record<string, () => void> = {
    'bg-canvas-sdr': () => setHDRCanvasBypass('bg-image', true),
    'probe-abs-body': () => {
        const el = probe();
        if (!el) return;
        remember(el);
        Object.assign(el.style, {
            position: 'absolute',
            top: '0',
            left: '0',
            width: '32px',
            height: '32px',
            opacity: '1',
            zIndex: '0',
        });
    },
    'probe-inflow-body': () => {
        const el = probe();
        if (!el) return;
        remember(el);
        Object.assign(el.style, {
            position: 'static',
            display: 'inline-block',
            width: '32px',
            height: '32px',
            opacity: '1',
        });
    },
    'probe-in-app-root': () => {
        const el = probe();
        if (!el) return;
        remember(el);
        Object.assign(el.style, { position: 'absolute', top: '0', left: '0', opacity: '1' });
        moveProbe(document.getElementById('app-root'));
    },
    'probe-in-clock': () => {
        const el = probe();
        if (!el) return;
        remember(el);
        Object.assign(el.style, { position: 'absolute', top: '0', left: '0', opacity: '1' });
        moveProbe(document.getElementById('clock'));
    },
    'hide-video': () => hideAll('video'),
    'hide-canvas': () => hideAll('canvas'),
    'hide-background': () => hideOne('#background-container'),
    'app-root-unstack': () => {
        const el = document.getElementById('app-root');
        if (!el) return;
        remember(el);
        el.style.position = 'static';
        el.style.zIndex = 'auto';
    },
    'hide-extras': () => {
        hideAll('video');
        hideAll('canvas');
        hideAll('audio');
        hideOne('#background-container');
    },
    'strip-text-decor': () => stripGroup('strip-text-decor'),
    'strip-box-decor': () => stripGroup('strip-box-decor'),
    'strip-layer-css': () => stripGroup('strip-layer-css'),
    'strip-all': () => {
        stripGroup('strip-text-decor');
        stripGroup('strip-box-decor');
        stripGroup('strip-layer-css');
    },
    'clone-at-clock': () => {
        const clock = document.getElementById('clock');
        const appRoot = document.getElementById('app-root');
        if (!clock || !appRoot) return;
        const cr = clock.getBoundingClientRect();
        const ar = appRoot.getBoundingClientRect();
        const base =
            'position:absolute;z-index:2147483000;pointer-events:none;' +
            'white-space:nowrap;padding:4px;font:700 52px/1.1 system-ui,sans-serif;' +
            'background-color:color(display-p3 3 3 3);' +
            '-webkit-background-clip:text;background-clip:text;' +
            '-webkit-text-fill-color:transparent;';

        // A：放在 #app-root 里、时钟上方——祖先链里没有 #clock 的 transform
        const a = document.createElement('div');
        a.id = 'hdr-clone-a';
        a.textContent = 'A 克隆（仅 #app-root 内）';
        a.style.cssText =
            base +
            `left:${Math.round(cr.left - ar.left)}px;` +
            `top:${Math.round(cr.top - ar.top - 96)}px;`;
        appRoot.appendChild(a);
        createdNodes.push(a);

        // B：放进 #clock 内部——与组件文字共享同一 transform/堆叠上下文
        const b = document.createElement('div');
        b.id = 'hdr-clone-b';
        b.textContent = 'B 克隆（#clock 内）';
        b.style.cssText = base + `left:0;top:${Math.round(cr.height + 8)}px;font-size:40px;`;
        clock.appendChild(b);
        createdNodes.push(b);
    },
    'clock-no-transform': () => {
        // component-position mixin 用 transform: translate(-50%,-50%) 居中。
        // 用负 margin 复现同样的位置（offsetWidth/Height 是不含变换的布局尺寸），
        // 位置应当完全不变，只是不再有 transform。
        for (const id of ['clock', 'oDate', 'countdown', 'hitokoto']) {
            const el = document.getElementById(id);
            if (!el) continue;
            remember(el);
            const w = el.offsetWidth;
            const h = el.offsetHeight;
            el.style.transform = 'none';
            el.style.marginLeft = `${-w / 2}px`;
            el.style.marginTop = `${-h / 2}px`;
        }
    },
    'probe-invisible': () => {
        // opacity: 0 仍属「被绘制」，但是否仍能标记层的色彩空间未知——
        // 这一项就是用来实测这个边界的。
        for (const probe of Array.from(document.querySelectorAll<HTMLElement>('.hdr-probe'))) {
            remember(probe);
            probe.style.opacity = '0';
        }
    },
    'probe-offscreen': () => {
        // 仍在宿主所在的层里，只用位移挪到视口外（会被 body{overflow:hidden} 裁掉，
        // 因此落盘像素为 0）。若仍生效，说明 Chrome 看的是层里的绘制记录，
        // 那就可以把探针彻底挪出画面。
        for (const probe of Array.from(document.querySelectorAll<HTMLElement>('.hdr-probe'))) {
            remember(probe);
            probe.style.left = '-9999px';
        }
    },
};

/** 非 inline 样式类开关的还原动作（inline 快照机制覆盖不到的部分） */
const REVERT_ACTIONS: Record<string, () => void> = {
    'bg-canvas-sdr': () => setHDRCanvasBypass('bg-image', false),
};

/** 当前已应用的开关 id */
export function appliedBisectIds(): string[] {
    return Array.from(applied);
}

function applyOne(id: string): void {
    ACTIONS[id]?.();
}

/** 从快照整体还原 DOM（不清空 applied） */
function restoreSnapshot(): void {
    for (const [node, cssText] of savedStyles) node.style.cssText = cssText;
    savedStyles.clear();
    for (const node of createdNodes) node.remove();
    createdNodes.length = 0;
    const el = probe();
    if (el && savedProbeHome) {
        savedProbeHome.parent.insertBefore(el, savedProbeHome.next);
        savedProbeHome = null;
    }
}

/** 应用一个开关（幂等） */
export function applyBisect(id: string): void {
    if (applied.has(id) || !ACTIONS[id]) return;
    applied.add(id);
    applyOne(id);
}

/** 还原一个开关：整体还原后重放其余仍开启项，避免重叠开关互相覆盖 */
export function revertBisect(id: string): void {
    if (!applied.has(id)) return;
    applied.delete(id);
    const remain = Array.from(applied);
    restoreSnapshot();
    for (const keep of remain) applyOne(keep);
    REVERT_ACTIONS[id]?.();
}

/** 还原全部开关 */
export function revertAllBisect(): void {
    applied.clear();
    restoreSnapshot();
    for (const revert of Object.values(REVERT_ACTIONS)) revert();
}
