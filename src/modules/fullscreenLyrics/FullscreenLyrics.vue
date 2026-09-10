<!--
  FullscreenLyrics.vue — 全屏歌词组件（真 Vue 化）
  替换原 FullscreenLyrics.ts 动态创建的歌词 DOM。

  架构：
    - state.ts 提供 lyricsUiState 响应式状态（visible / lines / clockText /
      activeWordIndex 等），模板直接绑定
    - FullscreenLyrics 类只写状态（show/hide/数据更新/动画），不再创建 DOM
    - lyricsRenderer 渲染函数 → 写 lines（原 createLineElement 逐行 DOM）
    - wordHighlight → 写 activeWordIndex（原 .word.active class 写入）
    - visibility.ts 的 hideOtherElements/restoreOtherElements 保留（操作
      其他页面元素，非本组件 DOM）
    - canvas/动画/事件监听引擎保留：滚动位移、上浮淡出动画、WS 数据源

  保留的 DOM 写入：
    - 位置/透明度/模糊样式 → 由模板 :style 绑定 lines 状态渲染（行为一致）
    - 关闭按钮/时钟显隐 → v-show 绑定

  样式说明：静态布局样式统一定义在 src/scss/_fullscreen-lyrics.scss，
  不能放进本组件 <style> 块（Vite lib 构建会丢弃，见该文件头注释）；
  模板内联只保留随状态变化的动态 :style。
-->
<template>
    <!-- visible: 原 #fullscreen-lyrics style.display block/none 写入，改 v-show 绑定 -->
    <div id="fullscreen-lyrics" v-show="lyricsUiState.visible">
        <div class="lyrics-scroll-container">
            <!-- scrollTransform: 原 lyricsContainer style.transform 写入（滚动居中） -->
            <div id="lyrics-container" :style="{ transform: lyricsUiState.scrollTransform }">
                <!-- 歌词行：原 animateToNewLine 动态创建 .lyric-line，改 v-for 渲染 -->
                <div
                    v-for="line in lyricsUiState.lines"
                    :key="line.index"
                    class="lyric-line"
                    :class="{ active: line.active }"
                    :style="lineStyle(line)"
                >
                    <div v-if="line.line.originalLyric" class="original">
                        <!-- 字级高亮：原 splitLyricsToWords 生成 .word span，
                             高亮由原 updateWordHighlight 写 .active class -->
                        <template v-if="line.splitWords">
                            <span
                                v-for="(word, wi) in line.words"
                                :key="wi"
                                class="word"
                                :class="{
                                    active: line.active && wi === lyricsUiState.activeWordIndex,
                                }"
                                >{{ word }}</span
                            >
                        </template>
                        <template v-else>{{ line.line.originalLyric }}</template>
                    </div>
                    <div v-if="line.line.translatedLyric" class="translation">
                        {{ line.line.translatedLyric }}
                    </div>
                    <div v-if="line.line.romanLyric" class="roman">
                        {{ line.line.romanLyric }}
                    </div>
                </div>
            </div>
        </div>

        <!-- closeVisible: 原 closeButton style.display 写入；onClose 由类实例注册 -->
        <button
            id="lyrics-close"
            v-show="lyricsUiState.closeVisible"
            aria-label="Close lyrics"
            @click="onClose"
        >
            ✕
        </button>

        <!-- clockVisible/clockText: 原 clockElement display/textContent 写入 -->
        <div id="lyrics-clock" v-show="lyricsUiState.clockVisible">
            {{ lyricsUiState.clockText }}
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * 本组件职责：
 *   1. 渲染 <div id="fullscreen-lyrics"> 完整容器结构（对齐原 dom.ts 结构）
 *   2. 模板绑定 lyricsUiState（显隐 / 歌词行 / 时钟 / 字级高亮）
 *   3. 关闭按钮 → lyricsUiState.onClose（由 FullscreenLyrics 实例注册，
 *      避免组件反向 import 类模块触发顶层 Pinia 副作用）
 *
 * FullscreenLyrics 类仍由 propertyHandler / mediaPlaybackListener 驱动
 * （show/hide/checkPlayerState），本组件只负责渲染。
 */
import type { RenderedLyricLine } from './store';
import { useLyricsStore } from './store';

const lyricsUiState = useLyricsStore();

/** 关闭按钮：调用类实例注册的 hide 回调 */
function onClose(): void {
    lyricsUiState.onClose?.();
}

/** 行样式：原 updateLinePositions / startFloatingAnimation 的 style 写入 */
function lineStyle(line: RenderedLyricLine): Record<string, string> {
    const style: Record<string, string> = {
        transform: line.transform,
        opacity: String(line.opacity),
        filter: line.blur,
    };
    // 上浮淡出：原 startFloatingAnimation 设置的 inline transition
    // （覆盖 SCSS 的 .lyric-line transform/opacity 过渡，与原行为一致）
    if (line.floating) {
        style.transition = 'opacity 0.5s ease, transform 0.5s ease';
    }
    return style;
}
</script>
