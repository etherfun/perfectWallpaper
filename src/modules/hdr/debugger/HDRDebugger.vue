<!--
  HDRDebugger.vue — HDR 调试器面板（真 Vue 薄壳）

  结构仿 DebugModal.vue：本组件常驻 App 根组件，v-if 绑定
  useHDRDebuggerStore().visible；快照数据由 ./index.ts 的
  refreshHDRDebugger 整体采集写入 store，模板只读渲染。

  打开途径：WE 设置面板 hdr_debug 按钮 → useHDRProperties →
  showHDRDebugger()；面板打开期间默认 1Hz 自动刷新快照
  （可关，方便对照 color_rhythm 变色或检查瞬时状态）。
-->
<template>
    <div v-if="dbg.visible" id="hdr-debugger" class="hdr-debugger-modal">
        <div class="hdr-debugger-overlay" @click="onClose"></div>
        <div class="hdr-debugger-container">
            <!-- 标题栏 -->
            <div class="hdr-debugger-header">
                <div class="hdr-debugger-title">
                    <span class="hdr-debugger-icon">HDR</span>
                    <span>HDR 调试器</span>
                    <span class="hdr-debug-badge" :class="activeBadge.class">
                        {{ activeBadge.text }}
                    </span>
                </div>
                <div class="hdr-debugger-controls">
                    <button class="hdr-debugger-btn" title="复制诊断信息" @click="onCopy">
                        复制
                    </button>
                    <button
                        class="hdr-debugger-btn hdr-btn-close"
                        title="关闭 (Esc)"
                        @click="onClose"
                    >
                        ×
                    </button>
                </div>
            </div>

            <!-- 主体 -->
            <div class="hdr-debugger-body">
                <!-- 支持检测 -->
                <section class="hdr-debug-section">
                    <h3>支持检测</h3>
                    <div v-if="dbg.detection" class="hdr-debug-grid">
                        <span class="k">(dynamic-range: high)</span>
                        <span class="v" :class="dbg.detection.mediaQueryMatches ? 'ok' : 'bad'">
                            {{ dbg.detection.mediaQueryMatches ? '匹配 ✓' : '不匹配 ✗' }}
                        </span>
                        <span class="k">screen.colorDepth</span>
                        <span class="v">{{ dbg.detection.colorDepth }}</span>
                        <span class="k">Safari 系 UA</span>
                        <span class="v">{{
                            dbg.detection.safariLike ? '是（需 colorDepth > 24）' : '否'
                        }}</span>
                        <span class="k">userAgent</span>
                        <span class="v hdr-debug-ua" :title="dbg.detection.userAgent">
                            {{ dbg.detection.userAgent || '(无)' }}
                        </span>
                    </div>
                </section>

                <!-- 运行状态 -->
                <section class="hdr-debug-section">
                    <h3>运行状态</h3>
                    <div v-if="dbg.info" class="hdr-debug-grid">
                        <span class="k">检测支持</span>
                        <span class="v" :class="dbg.info.detected ? 'ok' : 'bad'">
                            {{ dbg.info.detected ? '✓' : '✗' }}
                        </span>
                        <span class="k">有效支持</span>
                        <span class="v" :class="dbg.info.supported ? 'ok' : 'bad'">
                            {{ dbg.info.supported ? '✓' : '✗' }}
                        </span>
                        <span class="k">store.hdr_enabled</span>
                        <span class="v">{{ dbg.info.enabled }}</span>
                        <span class="k">强度 / 倍率</span>
                        <span class="v"
                            >{{ dbg.info.intensity }}% / ×{{ dbg.info.multiplier }}</span
                        >
                        <span class="k">body.hdr-active</span>
                        <span class="v">{{ dbg.info.active }}</span>
                        <span class="k">--hdr-level</span>
                        <span class="v">{{ dbg.info.cssLevel || '(未设置)' }}</span>
                        <span class="k">Rec2020 探针</span>
                        <span class="v" :class="dbg.info.probeInjected ? 'ok' : ''">
                            {{ dbg.info.probeInjected ? '已注入' : '未注入' }}
                        </span>
                    </div>
                </section>

                <!-- 调试控件 -->
                <section class="hdr-debug-section">
                    <h3>调试控件</h3>
                    <div class="hdr-debug-control-row">
                        <label class="hdr-debug-checkbox">
                            <input
                                type="checkbox"
                                :checked="dbg.info?.forceEnabled ?? false"
                                @change="onForceChange"
                            />
                            强制视为 HDR 支持（忽略检测；SDR 下超范围值被钳制为白，无害）
                        </label>
                    </div>
                    <div class="hdr-debug-control-row">
                        <span class="k">强度</span>
                        <input
                            class="hdr-debug-range"
                            type="range"
                            min="100"
                            max="300"
                            step="5"
                            :value="dbg.info?.intensity ?? 150"
                            @input="onIntensityInput"
                        />
                        <span class="v">{{ dbg.info?.intensity ?? 150 }}%</span>
                    </div>
                    <div class="hdr-debug-control-row hdr-debug-actions">
                        <button class="hdr-debugger-btn" @click="onReapply">重新应用</button>
                        <button class="hdr-debugger-btn" @click="onRemove">临时移除</button>
                        <button class="hdr-debugger-btn" @click="onCopy">复制诊断</button>
                    </div>
                </section>

                <!-- 目标元素 -->
                <section class="hdr-debug-section">
                    <h3>目标元素（{{ dbg.targets.length }}）</h3>
                    <div v-if="dbg.targets.length === 0" class="hdr-debug-empty">
                        无目标元素（相关组件未显示或未匹配选择器）
                    </div>
                    <table v-else class="hdr-debug-table">
                        <thead>
                            <tr>
                                <th>选择器</th>
                                <th>文本</th>
                                <th>亮度</th>
                                <th>资格</th>
                                <th>内联背景色</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="(t, i) in dbg.targets" :key="t.selector + i">
                                <td class="mono">{{ t.selector }}</td>
                                <td class="mono" :title="t.color">{{ t.text || '(空)' }}</td>
                                <td class="mono">{{ t.luminance }}</td>
                                <td>
                                    <span
                                        class="hdr-debug-badge"
                                        :class="t.eligible ? 'on' : 'off'"
                                    >
                                        {{ t.eligible ? '增强' : '跳过' }}
                                    </span>
                                </td>
                                <td class="mono">
                                    <span
                                        v-if="t.inlineColor"
                                        class="hdr-debug-swatch"
                                        :style="{ background: t.inlineColor }"
                                    ></span>
                                    {{ t.inlineColor || '—' }}
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </section>
            </div>

            <!-- 状态栏 -->
            <div class="hdr-debugger-status">
                <span>{{ dbg.statusText }}</span>
                <label class="hdr-debug-auto-refresh">
                    <input v-model="autoRefresh" type="checkbox" />
                    自动刷新 (1s)
                </label>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import {
    closeHDRDebugger,
    copyHDRDiagnostics,
    reapplyHDREffect,
    refreshHDRDebugger,
    removeHDREffectTemporarily,
    setHDRIntensity,
    toggleForce,
} from './index';
import { useHDRDebuggerStore } from './store';

const dbg = useHDRDebuggerStore();

/** 激活状态徽章（标题栏） */
const activeBadge = computed(() => {
    if (dbg.info?.active) return { text: '效果激活中', class: 'on' };
    if (dbg.info?.supported) return { text: '支持但未启用', class: 'off' };
    return { text: '环境不支持 HDR', class: 'off' };
});

/** 自动刷新开关（面板打开期间 1Hz 采集快照） */
const autoRefresh = ref(true);
let refreshTimer: ReturnType<typeof setInterval> | null = null;

function stopTimer(): void {
    if (refreshTimer !== null) {
        clearInterval(refreshTimer);
        refreshTimer = null;
    }
}

watch(
    () => dbg.visible,
    visible => {
        stopTimer();
        if (visible && autoRefresh.value) {
            refreshTimer = setInterval(refreshHDRDebugger, 1000);
        }
    },
    { immediate: true }
);

watch(autoRefresh, enabled => {
    stopTimer();
    if (enabled && dbg.visible) {
        refreshTimer = setInterval(refreshHDRDebugger, 1000);
    }
});

function onClose(): void {
    closeHDRDebugger();
}

function onForceChange(event: Event): void {
    toggleForce((event.target as HTMLInputElement).checked);
}

function onIntensityInput(event: Event): void {
    setHDRIntensity(Number((event.target as HTMLInputElement).value));
}

function onReapply(): void {
    reapplyHDREffect();
}

function onRemove(): void {
    removeHDREffectTemporarily();
}

function onCopy(): void {
    copyHDRDiagnostics();
}

onBeforeUnmount(stopTimer);
</script>
