/**
 * HDR 调试器面板 — 对外动作入口
 *
 * 结构与 debugModal/index.ts 同构：本模块只写 `useHDRDebuggerStore()` 的
 * visible / 快照字段，面板 DOM 由 HDRDebugger.vue 常驻渲染（v-if）。
 *
 * 打开途径：
 * - WE 设置面板按钮 `hdr_debug`（useHDRProperties 处理，FirstLoad 守卫）
 * - 调试控制台/控制台脚本 import 本模块调用 showHDRDebugger()
 *
 * Pinia 惰性访问：模块加载期不触碰 store（单测/极端时序安全）。
 */

import { useConfigStore } from '@/stores/config';
import { debugLogger } from '@/utils/logger';

import { getHDRCanvasLayerStatus, type HDRCanvasLayerStatus } from '../canvasHDR';
import { getHDRDetectionInfo } from '../detect';
import { inspectCompositingBlockers, inspectHDRTargets } from '../dom';
import {
    clearHDREffectNow,
    ensureHDRProbes,
    getHDRDebugState,
    setHDRCompatMode,
    setHDRForceSupported,
    syncHDREffect,
} from '../index';
import {
    appliedBisectIds,
    applyBisect,
    HDR_BISECT_ITEMS,
    revertAllBisect,
    revertBisect,
} from './bisect';
import { useHDRDebuggerStore } from './store';

function getState() {
    return useHDRDebuggerStore();
}

/** 采集检测明细 + 运行状态 + 目标元素快照 + 阻断扫描 + 排查开关写入 store */
export function refreshHDRDebugger(): void {
    const state = getState();
    // 面板是独立层，先确保这一层里有探针，面板内的视觉验证样本才可信
    ensureHDRProbes();
    state.detection = getHDRDetectionInfo();
    state.info = getHDRDebugState();
    state.targets = inspectHDRTargets();
    state.blockers = inspectCompositingBlockers();
    // canvas 层状态走 store：组件 computed 只依赖响应式数据，直接读模块状态
    // 会被缓存住、永远停在面板首次渲染时的值
    state.canvasLayers = getHDRCanvasLayerStatus().layers;
    const applied = new Set(appliedBisectIds());
    state.bisect = HDR_BISECT_ITEMS.map(item => ({ ...item, applied: applied.has(item.id) }));
}

/**
 * canvas HDR 显示层状态摘要文本（纯函数，便于单测）。
 * 背景层会带上「实际生效」的增益参数——自适应强度与输出抖动这两个开关过去在
 * 真实内容上看不出反应（判据阈值 5% 纯白、噪声 0.5 码，都低于可见阈值），
 * 把实际档位摆出来才能核对开关到底有没有生效。
 */
export function formatCanvasLayerSummary(layers: HDRCanvasLayerStatus[]): {
    active: boolean;
    text: string;
} {
    if (layers.length === 0) {
        return { active: false, text: '无注册层（HDR 关闭或无接入方）' };
    }
    const on = layers.filter(l => l.active);
    const off = layers.filter(l => !l.active);
    const detail = on
        .map(l => {
            const p = l.params;
            const tuned = p
                ? `（强度 ${Math.round(p.intensity)}%` +
                  `${p.autoFactor < 0.999 ? ` ×${p.autoFactor.toFixed(2)} 自适应` : ''}` +
                  `${p.knee != null ? `，膝点 ${p.knee}%` : ''}` +
                  `，抖动 ${p.dither}%）`
                : '';
            return `${l.key} ${l.sourceSize}${l.bypass ? '（SDR 对照中）' : ''}${tuned}`;
        })
        .join('、');
    const offText = off.length
        ? `；待激活: ${off.map(l => `${l.key}（${l.reason || '等待重试'}）`).join('、')}`
        : '';
    return {
        active: on.length > 0,
        text: `${on.length}/${layers.length} 激活: ${detail}${offText}`,
    };
}

/** 打开面板并刷新快照 */
export function showHDRDebugger(): void {
    getState().visible = true;
    refreshHDRDebugger();
    debugLogger.info('[HDR] 调试器已打开');
}

/** 关闭面板 */
export function closeHDRDebugger(): void {
    getState().visible = false;
}

/** 状态栏临时提示（1.5s 后回落） */
export function flashStatus(text: string): void {
    const state = getState();
    state.statusOverride = text;
    window.setTimeout(() => {
        state.statusOverride = null;
    }, 1500);
}

/** 强制视为 HDR 支持（忽略检测结果） */
export function toggleForce(force: boolean): void {
    setHDRForceSupported(force);
    refreshHDRDebugger();
}

/** 兼容模式切换（写 store + 重同步 + 刷新快照） */
export function toggleHDRCompatMode(on: boolean): void {
    setHDRCompatMode(on);
    refreshHDRDebugger();
}

/** 重新同步效果（按 store 当前状态重新判定并应用） */
export function reapplyHDREffect(): void {
    syncHDREffect();
    refreshHDRDebugger();
    flashStatus('已重新应用');
}

/** 临时移除效果（store 不动，下次属性推送会恢复） */
export function removeHDREffectTemporarily(): void {
    clearHDREffectNow();
    refreshHDRDebugger();
    flashStatus('已临时移除（属性推送后恢复）');
}

/**
 * 现场排查开关切换。
 * 切换后重新同步效果：探针位置变化或元素隐藏都会改变 MutationObserver 的世界，
 * 重跑一遍能立刻反映到画面，用户可直接观察文字是否发光。
 */
export function toggleHDRBisect(id: string, on: boolean): void {
    if (on) applyBisect(id);
    else revertBisect(id);
    syncHDREffect();
    refreshHDRDebugger();
}

/** 还原全部现场排查开关 */
export function resetHDRBisect(): void {
    revertAllBisect();
    syncHDREffect();
    refreshHDRDebugger();
    flashStatus('排查开关已全部还原');
}

/** 调试器内直接调强度（写 store + 重同步，不必打开 WE 设置） */
export function setHDRIntensity(intensity: number): void {
    const store = useConfigStore();
    const clamped = Math.round(Math.min(300, Math.max(100, intensity)));
    store.$patch({ hdr_intensity: clamped });
    syncHDREffect();
    refreshHDRDebugger();
}

/** 组装诊断文本（复制用） */
export function buildHDRDiagnostics(): string {
    const state = getState();
    const lines: string[] = ['=== HDR Debugger ==='];
    if (state.detection) {
        lines.push(
            `userAgent: ${state.detection.userAgent}`,
            `dynamic-range:high 匹配: ${state.detection.mediaQueryMatches}`,
            `colorDepth: ${state.detection.colorDepth}`,
            `Safari 系 UA: ${state.detection.safariLike}`
        );
    }
    if (state.info) {
        lines.push(
            `检测支持: ${state.info.detected}`,
            `强制覆盖: ${state.info.forceEnabled}`,
            `有效支持: ${state.info.supported}`,
            `store.hdr_enabled: ${state.info.enabled}`,
            `store.hdr_intensity: ${state.info.intensity}%`,
            `倍率: ${state.info.multiplier}`,
            `激活中: ${state.info.active}`,
            `--hdr-level: ${state.info.cssLevel || '(未设置)'}`,
            `探针已注入: ${state.info.probeInjected}`,
            `探针宿主层数: ${state.info.probeHosts}`,
            `探针就绪(视口外=设计摆放): ${state.info.probeReady}`,
            `兼容模式: ${state.info.compatMode}`,
            `增益算法: ${state.info.gainMode === 'gain_map' ? '增益图(v3)' : '均匀倍率(v2)'}`,
            `大亮区限幅: ${state.info.areaCap}`,
            `肩部压缩: ${state.info.shoulder}`,
            `去饱和: ${state.info.desat}%`
        );
    }
    const bisectOn = state.bisect.filter(b => b.applied).map(b => b.label);
    lines.push(`现场排查开关已开启 (${bisectOn.length}): ${bisectOn.join(' / ') || '(无)'}`);
    if (state.blockers.length === 0) {
        lines.push('合成阻断扫描: 链上无可疑属性（若仍不发光则问题在渲染环境）');
    } else {
        for (const b of state.blockers) {
            lines.push(
                `[${b.verdict}] ${b.node} ${b.prop}=${b.value} (${b.note}) ` +
                    `影响: ${b.selectors.join(', ')}`
            );
        }
    }
    for (const t of state.targets) {
        lines.push(
            `[${t.selector}] "${t.text}" color=${t.color} lum=${t.luminance} ` +
                `eligible=${t.eligible} applied=${t.applied}${t.inlineColor ? ` inline=${t.inlineColor}` : ''}`
        );
    }
    return lines.join('\n');
}

/** 复制文本到剪贴板（clipboard API 不可用时 textarea 兜底），状态栏给提示 */
export function copyText(text: string, label = '已复制'): void {
    if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text);
    } else {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        try {
            document.execCommand('copy');
        } catch (err) {
            console.error('[HDR] 复制失败:', err);
        }
        document.body.removeChild(textarea);
    }
    flashStatus(label);
}

/** 复制诊断信息到剪贴板 */
export function copyHDRDiagnostics(): void {
    copyText(buildHDRDiagnostics(), '诊断信息已复制');
}
