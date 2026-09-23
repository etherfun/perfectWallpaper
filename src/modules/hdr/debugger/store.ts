/**
 * HDR 调试器 — Pinia store
 *
 * 与 debugModal/store.ts 同构：面板唯一响应式状态源。
 * 检测明细 / 运行状态 / 目标元素快照由 debugger/index.ts 的
 * refreshHDRDebugger 整体采集写入，组件只读渲染。
 */

import { defineStore } from 'pinia';
import { computed, reactive, toRefs } from 'vue';

import type { HDRCanvasLayerStatus } from '../canvasHDR';
import type { HDRDetectionInfo } from '../detect';
import type { HDRBlockerInfo, HDRTargetInfo } from '../dom';
import type { HDRStateInfo } from '../index';
import type { HDRBisectItem } from './bisect';

/** 现场排查开关的展示项（含当前是否已应用） */
export interface HDRBisectView extends HDRBisectItem {
    applied: boolean;
}

export const useHDRDebuggerStore = defineStore('hdrDebugger', () => {
    const state = reactive({
        /** 是否显示面板 */
        visible: false,
        /** 检测明细快照 */
        detection: null as HDRDetectionInfo | null,
        /** 运行状态快照 */
        info: null as HDRStateInfo | null,
        /** 目标元素快照 */
        targets: [] as HDRTargetInfo[],
        /** 祖先链上的合成阻断属性扫描 */
        blockers: [] as HDRBlockerInfo[],
        /** canvas HDR 显示层状态（含待激活原因与 SDR 对照标记） */
        canvasLayers: [] as HDRCanvasLayerStatus[],
        /** 现场排查开关（候选变量逐个试） */
        bisect: [] as HDRBisectView[],
        /** 状态栏临时提示（如"已复制"）；null 时回退派生文案 */
        statusOverride: null as string | null,
    });

    /** 状态栏文本 */
    const statusText = computed(
        () => state.statusOverride ?? `目标元素 ${state.targets.length} 个`
    );

    return {
        ...toRefs(state),
        statusText,
    };
});
