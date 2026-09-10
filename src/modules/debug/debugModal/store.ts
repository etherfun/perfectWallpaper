/**
 * 调试日志控制台 — Pinia store
 *
 * 取代原 debugModal/state.ts 的模块级 reactive 单例 debugModalState，
 * 成为调试控制台的唯一响应式状态源。消费方通过 useDebugStore() 获取同一实例，
 * 用法与旧单例一致（debugModalState.visible / .filtered / .expanded 等）。
 *
 * 衍生字段（filtered / logCountText / statusText / emptyText / hasLogs 等）
 * 全部为 computed getter：旧实现由 renderLogs 手动同步 6 个衍生字段，每个
 * 搜索字符触发全量重算 + 6 次状态写入；现在由响应系统按依赖自动失效，
 * 状态不再可能漂移。statusText 的临时提示（如"已复制"）走 statusOverride。
 */

import { defineStore } from 'pinia';
import { computed, reactive, toRefs } from 'vue';

import type { LogEntry } from '../../../utils/logger';

/** 预计算搜索干草堆（message + 序列化后的 extraData），按日志对象缓存 */
const searchHaystacks = new WeakMap<LogEntry, string>();

function searchHaystack(log: LogEntry): string {
    let hay = searchHaystacks.get(log);
    if (hay === undefined) {
        hay =
            log.message.toLowerCase() +
            (log.extraData ? ` ${JSON.stringify(log.extraData).toLowerCase()}` : '');
        searchHaystacks.set(log, hay);
    }
    return hay;
}

export const useDebugStore = defineStore('debug', () => {
    const state = reactive({
        /** 是否显示（原 #debug-log-modal 存在性） */
        visible: false,
        /** 全部日志快照（每次刷新时从 debugLogger.logs 同步） */
        logs: [] as LogEntry[],
        /** 当前过滤级别（-1 = 全部，原 .debug-filter-btn.active data-level） */
        filterLevel: -1,
        /** 搜索文本（原 #debug-search-input value） */
        searchText: '',
        /** 展开的日志 id（原 expandedLogs Set） */
        expanded: new Set<number>(),
        /** 状态栏临时提示（复制成功等）；null 时回退到派生文案 */
        statusOverride: null as string | null,
        /** 是否自动滚动到底部（原 #debug-auto-scroll checked） */
        autoScroll: true,
    });

    /** 过滤/搜索后的显示列表（模板 v-for） */
    const filtered = computed<LogEntry[]>(() => {
        let result = state.logs;
        const filterLevel = state.filterLevel;
        const searchText = state.searchText.toLowerCase();
        if (filterLevel >= 0) {
            result = result.filter(log => log.level === filterLevel);
        }
        if (searchText) {
            result = result.filter(log => searchHaystack(log).includes(searchText));
        }
        return result;
    });

    /** 日志总数文本（原 #debug-log-count textContent） */
    const logCountText = computed(() => `${state.logs.length} 条日志`);

    /** 搜索命中文本（原 #debug-search-count textContent） */
    const searchCountText = computed(() =>
        state.searchText ? `${filtered.value.length}/${state.logs.length}` : ''
    );

    /** 状态栏文本（原 #debug-status-info textContent） */
    const statusText = computed(
        () =>
            state.statusOverride ??
            (state.searchText
                ? `找到 ${filtered.value.length} 条匹配`
                : `共 ${state.logs.length} 条`)
    );

    /** 空状态文本（原 .debug-console-empty span，暂无日志/无匹配结果） */
    const emptyText = computed(() => (state.searchText ? '无匹配结果' : '暂无日志'));

    /** 是否有可显示日志（原 emptyState style.display 写入） */
    const hasLogs = computed(() => filtered.value.length > 0);

    return {
        ...toRefs(state),
        filtered,
        logCountText,
        searchCountText,
        statusText,
        emptyText,
        hasLogs,
    };
});
