/**
 * 调试日志控制台模态框
 * 类似 DevTools Console 的界面
 *
 * 真 Vue 化：原 showDebugLogModal 动态创建 modal HTML 并渲染日志；
 * 现在只写 `debugModalState`（visible），弹窗结构由
 * DebugModal.vue 模板渲染。
 *
 * 拆分说明：日志渲染 → ./render，事件绑定与关闭 → ./events，
 * 响应式状态 → ./state。对外 API：showDebugLogModal / refreshDebugLogs。
 * （曾经的 window 全局导出已删除：全仓没有任何内联 onclick 依赖它们，
 * DebugModal.vue 直接从 ./events、./render 导入。）
 */

import { debugLogger, type LogEntry } from '../../../utils/logger';
import { handleConsoleKeydown } from './events';
import { renderLogs } from './render';
import { useDebugStore } from './store';

// Pinia 惰性访问：避免模块加载期无 Pinia 调用（Top-level useDebugStore() 在测试环境会报错）
function getState() {
    return useDebugStore();
}

/**
 * 显示调试日志控制台模态框（原创建 DOM；现写 visible 并渲染日志）
 */
export function showDebugLogModal(): void {
    getState().visible = true;

    const logs: LogEntry[] = debugLogger?.logs || [];

    renderLogs(logs);

    document.addEventListener('keydown', handleConsoleKeydown);
}

/** 刷新日志列表（外部/组件在日志变化后调用） */
export function refreshDebugLogs(): void {
    renderLogs(debugLogger?.logs || []);
}
