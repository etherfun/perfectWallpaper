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

import { detectHDRSupport, watchHDRSupport } from './detect';
import { applyHDREffect, removeHDREffect } from './dom';
import { HDR_PROBE_PNG_BASE64 } from './probe';

const DEFAULT_INTENSITY = 150;
const MAX_MULTIPLIER = 4;

let probeInjected = false;
let initialized = false;
/** 调试器强制视为支持（忽略 detect 结果；SDR 环境下超范围值只会被钳制到白，无害） */
let forceSupported = false;

function ensureProbe(): void {
    if (probeInjected || !document.body) return;
    const img = document.createElement('img');
    img.className = 'hdr-probe';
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
    document.body.appendChild(img);
    probeInjected = true;
    // Chrome 对图片惰性解码，而"页面含 Rec2020 ICC 图 → 保留超范围背景色"
    // 的判定发生在解码/色彩管理阶段：显式强制解码，确保判定尽早发生
    img.decode?.().catch(() => {
        // 主源失败时 onerror 会切到 base64 并再次 decode
    });
}

/** 按 store 当前状态同步 HDR 效果（handler 与初始化共用） */
export function syncHDREffect(): void {
    let enabled = false;
    let intensity = DEFAULT_INTENSITY;
    try {
        const store = useConfigStore();
        enabled = store.hdr_enabled === true;
        if (typeof store.hdr_intensity === 'number') intensity = store.hdr_intensity;
    } catch {
        // pinia 未就绪（极端时序）→ 按关闭处理，首帧属性推送会再触发
    }

    const active = enabled && (forceSupported || detectHDRSupport());
    document.body.classList.toggle('hdr-active', active);
    if (active) {
        const multiplier = Math.min(MAX_MULTIPLIER, Math.max(1, intensity / 100));
        ensureProbe();
        document.body.style.setProperty('--hdr-level', multiplier.toFixed(2));
        applyHDREffect(multiplier);
    } else {
        document.body.style.removeProperty('--hdr-level');
        removeHDREffect();
    }
}

/** 初始化：监听系统 HDR 热切换（如 Windows HDR 开关）并做首次同步 */
export function initHDR(): void {
    if (initialized) return;
    initialized = true;
    // 探针无条件常驻：它是 color() 超范围值生效的前提（页面须含 Rec2020 ICC 图），
    // 若仅在效果开启时注入，重载后（hdr_enabled 默认关）调试器色阶条会退回 SDR，
    // 视觉验证就失去了意义。4px 不透明小方块常驻角落，无副作用。
    ensureProbe();
    watchHDRSupport(() => syncHDREffect());
    syncHDREffect();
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
    /** 探针图是否已注入 */
    probeInjected: boolean;
    /**
     * 探针是否真的被绘制在视口内。
     * 这是 HDR 的静默前提：文档里有图但没被绘制（例如落在视口外被
     * overflow:hidden 裁掉）时，超范围 color() 会被全部钳制回 SDR，
     * 而检测、inline 样式看起来都正常——排查成本极高，故单列一项。
     */
    probePainted: boolean;
}

/**
 * 探针是否真的落在视口内并被绘制。
 * 尺寸、透明度、位置任一不满足都会让 HDR 静默失效，四项都查。
 */
function isProbePainted(): boolean {
    const probe = document.querySelector<HTMLElement>('.hdr-probe');
    if (!probe) return false;
    const cs = getComputedStyle(probe);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (!(parseFloat(cs.opacity) > 0.01)) return false;
    const rect = probe.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    return (
        rect.bottom > 0 &&
        rect.right > 0 &&
        rect.top < (window.innerHeight || 0) &&
        rect.left < (window.innerWidth || 0)
    );
}

/** 采集 HDR 运行状态（调试器面板展示用） */
export function getHDRDebugState(): HDRStateInfo {
    const detected = detectHDRSupport();
    let enabled = false;
    let intensity = DEFAULT_INTENSITY;
    try {
        const store = useConfigStore();
        enabled = store.hdr_enabled === true;
        if (typeof store.hdr_intensity === 'number') intensity = store.hdr_intensity;
    } catch {
        // pinia 未就绪 → 与 syncHDREffect 同样按默认关闭处理
    }
    const multiplier = Math.min(MAX_MULTIPLIER, Math.max(1, intensity / 100));
    return {
        detected,
        forceEnabled: forceSupported,
        supported: detected || forceSupported,
        enabled,
        intensity,
        multiplier,
        active: enabled && (detected || forceSupported),
        cssLevel: document.body?.style.getPropertyValue('--hdr-level') ?? '',
        probeInjected,
        probePainted: isProbePainted(),
    };
}

/** 调试器强制覆盖检测结果（关闭传 false） */
export function setHDRForceSupported(force: boolean): void {
    forceSupported = force;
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
