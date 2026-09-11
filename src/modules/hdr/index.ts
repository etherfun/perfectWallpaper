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

function ensureProbe(): void {
    if (probeInjected || !document.body) return;
    const img = document.createElement('img');
    img.className = 'hdr-probe';
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    img.src = `data:image/png;base64,${HDR_PROBE_PNG_BASE64}`;
    document.body.appendChild(img);
    probeInjected = true;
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

    const active = enabled && detectHDRSupport();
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
    watchHDRSupport(() => syncHDREffect());
    syncHDREffect();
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
