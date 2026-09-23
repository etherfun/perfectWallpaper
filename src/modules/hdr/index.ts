/**
 * HDR 效果分支入口
 *
 * 实现 https://flyhigher.top/develop/2693.html 中可迁移到壁纸的两项 Web HDR 技术：
 * 1. 支持检测：`(dynamic-range: high)` + Safari colorDepth 校验（detect.ts），
 *    不支持时整体降级为 SDR 原样——即"HDR 分支"；
 * 2. Chrome HDR 颜色 hack：超范围 `color(display-p3 N N N)` 用作背景色 +
 *    `background-clip: text` 渲染超白文字（dom.ts）。
 *    Chrome 要求页面存在含 Rec2020 ICC 的图片才保留超范围背景色，
 *    故注入 probe.ts 的 1px 探针图（近不可见，fixed 定位避免被跳过解码）。
 *
 * 该行为是非规范 hack（教程明示随时可能变更），故配置默认关闭；
 * WE 的 CEF 合成器是否直出 HDR 未经官方验证，效果仅在支持的渲染环境可见。
 */
import { useConfigStore } from '@/stores/config';
import { debugLogger } from '@/utils/logger';

import { resetWebGPUHDRProbe } from './canvas';
import {
    hdrIntensityToMultiplier,
    removeAllHDRCanvasLayers,
    retryHDRCanvasLayers,
} from './canvasHDR';
import {
    detectHDRSupport,
    detectHDRSupportRaw,
    setHDRForceDetected,
    watchHDRSupport,
} from './detect';
import { applyHDREffect, removeHDREffect } from './dom';
import { HDR_PROBE_PNG_BASE64 } from './probe';

const DEFAULT_INTENSITY = 150;

/**
 * 需要各自放入一张探针图的宿主。
 *
 * 实测（用户逐项开关验证）：**Chrome 的「保留超范围背景色」是按绘制层生效的**，
 * Rec2020 ICC 图必须与 HDR 内容处在同一个层里。组件根带 transform/opacity，
 * 自成一层，所以只在 body 放探针时组件文字仍被钳制；把探针放进 #clock 后立刻发光。
 * 这也解释了为何独立测试页（探针与内容同在 body 层）一直正常。
 *
 * `pinned`：探针不再挪出视口，而是钉在宿主左上角（1px，效果开启才不透明）。
 * 用于探针会被宿主的 overflow 裁掉的场合——挪出视口的内容一旦被祖先
 * overflow 裁剪就不再被绘制，层里等于没有图。
 *
 * 组件根都可能晚于初始化挂载，故每次同步效果都重新检查一遍。
 */
const HDR_PROBE_HOST_SELECTORS: { selector: string; pinned?: boolean }[] = [
    { selector: '#clock' },
    { selector: '#oDate' },
    { selector: '#countdown' },
    { selector: '#hitokoto' },
    // 图标目标（dom.ts HDR_ICON_TARGET_SELECTORS）自身带不了探针——
    // background-clip: text 对 SVG 路径无效，层里的 Rec2020 图只能靠宿主注入。
    // 这些容器没有 overflow 裁剪，视口外探针与图标同层（同 #clock 已验证模式）。
    // 月相的探针放外层 #weatherMoonphase（.moon-lit 是 path，不能塞子元素）。
    { selector: '#weatherIcon' },
    { selector: '#pIconImg' },
    { selector: '#weatherMoonphase' },
    { selector: '#player_control .pause-overlay' },
    { selector: '#player_control .aubar-controls' },
    { selector: '.dockbar-add-btn' },
    // 调试器面板的 demo 色块全部位于 .hdr-debugger-body（overflow-y:auto 的
    // 滚动容器，Chrome 给它独立的栅格层）。探针挂在面板根上时与 demo 内容
    // 不同层，面板内的 HDR 样例仍被钳制（实测：模板内的 ICC 样例图被移除后
    // 面板不亮）。故探针必须挂进滚动容器内部并与内容同层，且因 overflow
    // 裁剪不能挪出视口 → pinned 钉在左上角，1px 对肉眼不可见。
    { selector: '.hdr-debugger-body', pinned: true },
];

/** 已放入探针的宿主（WeakSet 便于宿主被移除后自然回收） */
const probeHosts = new WeakSet<HTMLElement>();
let initialized = false;
/** 调试器强制视为支持（忽略 detect 结果；SDR 环境下超范围值只会被钳制到白，无害） */
let forceSupported = false;
/** 上次同步的 hdr_enabled（关闭→开启时作废 WebGPU 探测的负结果缓存） */
let lastEnabled: boolean | null = null;

function createProbe(pinned = false): HTMLImageElement {
    const img = document.createElement('img');
    img.className = pinned ? 'hdr-probe hdr-probe--pinned' : 'hdr-probe';
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    // 优先加载真实图片资源（ardov demo 同款：文档流内普通图片）；
    // 加载失败（如仅拷贝了 bundle.js）时回退内嵌 base64
    img.onerror = () => {
        img.onerror = null;
        img.src = `data:image/png;base64,${HDR_PROBE_PNG_BASE64}`;
        img.decode?.().catch(() => {
            // 解码失败不影响页面，仅失去 HDR 意图标记
        });
    };
    img.src = new URL('hdr-probe.png', document.baseURI).href;
    // Chrome 对图片惰性解码，而层色彩空间的判定发生在解码/色彩管理阶段：
    // 显式强制解码，确保判定尽早发生
    img.decode?.().catch(() => {
        // 主源失败时 onerror 会切到 base64 并再次 decode
    });
    return img;
}

/** 给某个宿主补一张探针（已有则跳过） */
function ensureProbeIn(host: HTMLElement, pinned = false): void {
    if (probeHosts.has(host)) return;
    if (host.querySelector(':scope > .hdr-probe')) {
        probeHosts.add(host);
        return;
    }
    host.appendChild(createProbe(pinned));
    probeHosts.add(host);
}

/** 给 body 与所有 HDR 宿主各补一张探针（幂等；宿主晚挂载也能补上） */
function ensureProbe(): void {
    if (!document.body) return;
    ensureProbeIn(document.body);
    for (const { selector, pinned } of HDR_PROBE_HOST_SELECTORS) {
        document
            .querySelectorAll<HTMLElement>(selector)
            .forEach(host => ensureProbeIn(host, pinned));
    }
}

/**
 * 对外暴露的探针补注入口。
 * 调试器面板自身是 position: fixed（自成一层），其「视觉验证」样本只有在
 * 面板这一层里也有探针时才可信；面板每次刷新快照时调用一次。
 */
export function ensureHDRProbes(): void {
    ensureProbe();
}

/** 按 store 当前状态同步 HDR 效果（handler 与初始化共用） */
export function syncHDREffect(): void {
    let enabled = false;
    let intensity = DEFAULT_INTENSITY;
    let compat = false;
    try {
        const store = useConfigStore();
        enabled = store.hdr_enabled === true;
        if (typeof store.hdr_intensity === 'number') intensity = store.hdr_intensity;
        compat = store.hdr_compat_mode === true;
    } catch {
        // pinia 未就绪（极端时序）→ 按关闭处理，首帧属性推送会再触发
    }

    // 关闭 → 开启：作废 WebGPU 探测的负结果缓存（首次探测可能早于 GPU 就绪，
    // 永久缓存会让显示层永远停在 pending = 「HDR 无法初始化」）
    if (enabled && lastEnabled === false) resetWebGPUHDRProbe();
    lastEnabled = enabled;
    const active = enabled && (forceSupported || detectHDRSupport());
    document.body.classList.toggle('hdr-active', active);
    document.body.classList.toggle('hdr-compat', compat);
    if (active) {
        // 与 canvas HDR 层同一单点换算（canvasHDR.ts），两侧倍率永不漂移
        const multiplier = hdrIntensityToMultiplier(intensity);
        ensureProbe();
        document.body.style.setProperty('--hdr-level', multiplier.toFixed(2));
        applyHDREffect(multiplier, compat);
        // canvas HDR 显示层：HDR 开启（或热切换）时重试 pending 层
        retryHDRCanvasLayers();
    } else {
        document.body.style.removeProperty('--hdr-level');
        removeHDREffect();
        // HDR 关闭：拆掉全部 canvas HDR 显示层（pending 保留，重开后重试恢复）
        removeAllHDRCanvasLayers();
    }
}

/** 初始化：监听系统 HDR 热切换（如 Windows HDR 开关）并做首次同步 */
export function initHDR(): void {
    if (initialized) return;
    initialized = true;
    // 探针在 body 与各 HDR 宿主各放一张：Chrome 保留超范围背景色是按绘制层
    // 生效的，探针必须与内容同层（见 HDR_PROBE_HOST_SELECTORS 注释）。
    ensureProbe();
    watchHDRSupport(() => syncHDREffect());
    // 页面重新可见时重探 WebGPU（WE 从其他全屏应用回来、合成器才就绪的情形）
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            resetWebGPUHDRProbe();
            retryHDRCanvasLayers();
        }
    });
    syncHDREffect();
    // 组件（#clock 等）晚于本模块挂载，挂载后再补一次探针并重同步
    const raf =
        typeof window.requestAnimationFrame === 'function'
            ? window.requestAnimationFrame.bind(window)
            : (cb: () => void): number => window.setTimeout(cb, 0) as unknown as number;
    raf(() => {
        try {
            ensureProbe();
            syncHDREffect();
        } catch {
            // 时序环境异常不影响已有状态
        }
    });
}

/** 调试器状态快照 */
export interface HDRStateInfo {
    /** 真实检测结果（不含强制覆盖） */
    detected: boolean;
    /** 调试器强制视为支持 */
    forceEnabled: boolean;
    /** effective 支持 = detected || force */
    supported: boolean;
    /** store.hdr_enabled */
    enabled: boolean;
    /** store.hdr_intensity（百分比） */
    intensity: number;
    /** 生效倍率（intensity/100 钳制到 1..4） */
    multiplier: number;
    /** 效果是否处于激活状态（body.hdr-active） */
    active: boolean;
    /** body 上的 --hdr-level 内联值（未激活为空串） */
    cssLevel: string;
    /** 探针图是否已注入（任意一张） */
    probeInjected: boolean;
    /** 已放入探针的 HDR 宿主数量（组件根 + 调试器面板） */
    probeHosts: number;
    /** 兼容模式（保守回退：清零 backdrop-filter、探针留在组件内） */
    compatMode: boolean;
    /**
     * 是否至少有一张探针处于可绘制状态（已注入、可见、尺寸 ≥1、已解码）。
     * 视口外不算失效：left:-9999px 是默认机制的摆放位，Chrome 按绘制层内的
     * 解码 Rec2020 图判定 HDR，与探针是否落在视口内无关（实测确认）。
     * 真正让 HDR 静默失效的是未注入、display:none、opacity:0、尺寸为 0、解码失败。
     */
    probeReady: boolean;
    /** canvas 层增益算法：gain_map = v3 增益图，uniform = 均匀倍率（v2 兼容） */
    gainMode: string;
    /** 大亮区限幅（仅增益图模式生效） */
    areaCap: boolean;
    /** 高光去饱和 %（仅增益图模式生效） */
    desat: number;
    /** 高光肩部压缩（仅增益图模式生效） */
    shoulder: boolean;
    /** 增益膝点（%，50-95） */
    knee: number;
}

/**
 * 探针是否处于可绘制状态。
 * 视口外（left:-9999px）是默认机制的摆放位，不算失效——Chrome 判定层
 * 色彩空间看的是层内是否有解码过的 Rec2020 图，与探针是否落在视口内
 * 无关（实测确认）。真正让 HDR 静默失效的是：未注入、display:none、
 * opacity:0、尺寸为 0、图片没解码成功。
 */
function isProbeReady(probe: HTMLElement): boolean {
    const cs = getComputedStyle(probe);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (!(parseFloat(cs.opacity) > 0.01)) return false;
    const rect = probe.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    if (probe instanceof HTMLImageElement) {
        return probe.complete && probe.naturalWidth > 0;
    }
    return true;
}

/** 采集探针状态：总数、宿主数、是否有处于可绘制状态的 */
function probeStatus(): { injected: boolean; hosts: number; ready: boolean } {
    const all = Array.from(document.querySelectorAll<HTMLElement>('.hdr-probe'));
    let hosts = 0;
    for (const { selector } of HDR_PROBE_HOST_SELECTORS) {
        for (const host of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
            if (host.querySelector(':scope > .hdr-probe')) hosts++;
        }
    }
    return {
        injected: all.length > 0,
        hosts,
        ready: all.some(isProbeReady),
    };
}

/** 采集 HDR 运行状态（调试器面板展示用） */
export function getHDRDebugState(): HDRStateInfo {
    const detected = detectHDRSupportRaw(); // 「真实检测」不含调试器强制覆盖
    let enabled = false;
    let intensity = DEFAULT_INTENSITY;
    let compat = false;
    let gainMode = 'gain_map';
    let areaCap = true;
    let desat = 25;
    let shoulder = true;
    let knee = 80;
    try {
        const store = useConfigStore();
        enabled = store.hdr_enabled === true;
        if (typeof store.hdr_intensity === 'number') intensity = store.hdr_intensity;
        compat = store.hdr_compat_mode === true;
        gainMode = store.hdr_gain_mode === 'uniform' ? 'uniform' : 'gain_map';
        areaCap = store.hdr_area_cap === true;
        if (typeof store.hdr_desat === 'number') desat = store.hdr_desat;
        shoulder = store.hdr_shoulder === true;
        if (typeof store.hdr_knee === 'number') knee = store.hdr_knee;
    } catch {
        // pinia 未就绪 → 与 syncHDREffect 同样按默认关闭处理
    }
    const multiplier = hdrIntensityToMultiplier(intensity);
    const probe = probeStatus();
    return {
        detected,
        forceEnabled: forceSupported,
        supported: detected || forceSupported,
        enabled,
        intensity,
        multiplier,
        active: enabled && (detected || forceSupported),
        compatMode: compat,
        cssLevel: document.body?.style.getPropertyValue('--hdr-level') ?? '',
        probeInjected: probe.injected,
        probeHosts: probe.hosts,
        probeReady: probe.ready,
        gainMode,
        areaCap,
        desat,
        shoulder,
        knee,
    };
}

/** 调试器/WE 设置共用的兼容模式切换（写 store + 重同步） */
export function setHDRCompatMode(on: boolean): void {
    try {
        const store = useConfigStore();
        store.$patch({ hdr_compat_mode: on });
    } catch {
        debugLogger.warn('[HDR] 兼容模式写入 store 失败，仅同步效果');
    }
    syncHDREffect();
}

/** 调试器强制覆盖检测结果（关闭传 false） */
export function setHDRForceSupported(force: boolean): void {
    forceSupported = force;
    // 同步下沉到 detect 层：canvas 层门禁（canvasHDR ensure）也必须生效，
    // 否则调试器强制模式下樱花/音频/背景层依然全部待重试
    setHDRForceDetected(force);
    debugLogger.info(`[HDR] 调试器强制视为支持: ${force}`);
    syncHDREffect();
}

/** 临时移除效果（不清 store，下次属性推送/同步会恢复） */
export function clearHDREffectNow(): void {
    document.body.classList.remove('hdr-active');
    document.body.style.removeProperty('--hdr-level');
    removeHDREffect();
}

// 由 bundle.ts 以 side-effect import 引入（位于 piniaInit 之后）。
// 单测环境可能无 document / pinia，失败不影响后续模块加载。
if (typeof document !== 'undefined' && document.body) {
    try {
        initHDR();
    } catch (e) {
        debugLogger.warn('[HDR] init failed', e);
    }
}
