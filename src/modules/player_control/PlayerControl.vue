<!--
  PlayerControl.vue — 媒体播放控制组件（真 Vue 化）

  架构：
    - state/uiState.ts 提供 playerUiState 响应式状态（标题/艺术家/专辑/
      缩略图/进度/可见性/播放状态），模板直接绑定
    - 命令式模块（ui/titleDisplay、ui/timeline、ui/controlsUI、
      media/* 监听器、state/playbackState）只写状态，不再写 DOM 文本层
    - canvas 音频可视化（pc_aubar）保留：aubar canvas 仍由 audioBar.ts 驱动
    - 颜色提取（extractColorsFromThumbnail / thumbnailsue）在缩略图
      @load 时触发（对齐原 img.onload 逻辑）

  与 src/player_control/* 的契约：
    - 必须存在 <div id="player_control">，否则 elementManager.playerControl.* 全部为 null
    - 必须存在 .background / .thumbnail-wrap / .thumbnail / .info-container / .info
      / .title / .artist / .albumTitle / .timeline / .progress-bar / .aubar-wrapper
      / .aubar(canvas) / .aubar-controls / .prev / .play-pause / .next
      否则 canvas 引擎 / 事件委托 / 属性样式写入拿不到引用
-->
<template>
    <!-- visible: 原 style.display flex/none 写入；paused: 原 #player_control.paused class -->
    <div
        id="player_control"
        :class="{ paused: ui.paused }"
        :style="{ display: ui.visible ? 'flex' : 'none' }"
    >
        <div class="background">
            <div class="thumbnail-wrap">
                <!-- thumbnailUrl: 原 img.src 写入；@load 触发颜色提取 -->
                <img class="thumbnail" :src="ui.thumbnailUrl" @load="onThumbnailLoad" />
                <div class="pause-overlay">
                    <svg viewBox="0 0 24 24" fill="currentColor">
                        <rect x="6" y="4" width="4" height="16" />
                        <rect x="14" y="4" width="4" height="16" />
                    </svg>
                </div>
            </div>
            <div class="info-container">
                <div class="info">
                    <div class="title">
                        <!-- textOnRight: thumbnailrorl 决定文本渲染在哪一侧 span
                             （原 titleDisplay 按 thumbnailrorl 写 .right/.left） -->
                        <span class="right">{{ ui.textOnRight ? ui.title : '' }}</span>
                        <span class="titleicon" aria-hidden="true"></span>
                        <span class="left">{{
                            ui.textOnRight ? '' : ui.title || 'loading...'
                        }}</span>
                    </div>
                    <div class="artist">
                        <span class="right">{{ ui.textOnRight ? ui.artist : '' }}</span>
                        <span class="artisticon" aria-hidden="true"></span>
                        <span class="left">{{ ui.textOnRight ? '' : ui.artist }}</span>
                    </div>
                    <!-- albumVisible: 原 .albumTitle style.display 写入 -->
                    <div class="albumTitle" :style="{ display: ui.albumVisible ? '' : 'none' }">
                        <span class="right">{{ ui.textOnRight ? ui.albumTitle : '' }}</span>
                        <span class="albumTitleicon" aria-hidden="true"></span>
                        <span class="left">{{ ui.textOnRight ? '' : ui.albumTitle }}</span>
                    </div>
                    <div class="timeline">
                        <!-- progressPercent: 原 .progress-bar style.width 写入 -->
                        <div
                            class="progress-bar"
                            :style="{ width: ui.progressPercent + '%' }"
                        ></div>
                    </div>
                </div>
                <div class="aubar-wrapper">
                    <canvas class="aubar" width="0" height="0"></canvas>
                    <!-- controlsVisible: 原 .aubar-controls.visible class；
                         controlsEnabled: 原 --aubar-display CSS 变量（server_mode 探针） -->
                    <div
                        class="aubar-controls"
                        :class="{ visible: ui.controlsVisible }"
                        :style="{ '--aubar-display': ui.controlsEnabled ? '' : 'none' }"
                    >
                        <button class="control-btn prev" title="Previous">
                            <svg viewBox="0 0 24 24" fill="currentColor">
                                <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                            </svg>
                        </button>
                        <!-- playing: 原 .play-pause.playing class（切换播放/暂停图标） -->
                        <button
                            class="control-btn play-pause"
                            :class="{ playing: ui.playing }"
                            title="Play/Pause"
                        >
                            <svg class="play-icon" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M8 5v14l11-7z" />
                            </svg>
                            <svg class="pause-icon" viewBox="0 0 24 24" fill="currentColor">
                                <rect x="6" y="4" width="4" height="16" />
                                <rect x="14" y="4" width="4" height="16" />
                            </svg>
                        </button>
                        <button class="control-btn next" title="Next">
                            <svg viewBox="0 0 24 24" fill="currentColor">
                                <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
                            </svg>
                        </button>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * 监听器注册由 src/player_control/bootstrap.ts 在 bundle.ts 阶段同步完成，
 * Vue mount 不需要再处理注册。
 *
 * 本组件职责：
 *   1. 渲染 <div id="player_control"> 完整容器结构（契约见文件头）
 *   2. 模板绑定 playerUiState 响应式状态（文本层全部 Vue 化）
 *   3. 缩略图加载完成后触发颜色提取（原 img.onload 逻辑）
 *
 * 颜色提取函数经 '@/modules/player_control' barrel 导入：
 *   - 组件测试环境已 mock barrel，避免 colorExtraction 顶层 useConfigStore
 *     在无 active Pinia 的 import 阶段执行
 *   - 运行时 barrel 模块已被 bundle 缓存，不产生重复副作用
 */
import { extractColorsFromThumbnail, thumbnailsue } from '@/modules/player_control';
import { ITEM_ENTRANCE_DELAY_MS } from './constants';
import { clearPendingThumbnailEvent, pendingThumbnailEvent, usePlayerStore } from './state/store';

const playerUiState = usePlayerStore();

const ui = playerUiState;

/** 缩略图加载完成：提取颜色并刷新样式（对齐原 img.onload 回调） */
function onThumbnailLoad(): void {
    const event = pendingThumbnailEvent();
    clearPendingThumbnailEvent();
    void extractColorsFromThumbnail(event);
    setTimeout(() => thumbnailsue(), ITEM_ENTRANCE_DELAY_MS);
}
</script>
