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
 * 中间态。快照方案对任意重叠/任意顺序都成立。
 */

/** 调试器展示用的开关描述 */
export interface HDRBisectItem {
    id: string;
    label: string;
    hint: string;
}

export const HDR_BISECT_ITEMS: HDRBisectItem[] = [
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
];

/** 首次改动前的 inline 快照 */
const savedStyles = new Map<HTMLElement, string>();
let savedProbeHome: { parent: Node; next: Node | null } | null = null;

/** 已应用的开关（保持开启顺序） */
const applied = new Set<string>();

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
}

/** 还原全部开关 */
export function revertAllBisect(): void {
    applied.clear();
    restoreSnapshot();
}
