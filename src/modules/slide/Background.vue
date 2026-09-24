<!-- Background — 容器 + 单块 canvas：背景由 renderer.ts 原生绘制（交叉淡化/Fit/模糊背板/HDR） -->
<template>
    <div id="background-container">
        <canvas id="background-canvas"></canvas>
    </div>
</template>

<script setup lang="ts">
import { onMounted } from 'vue';

import { useConfigStore } from '@/stores/config';

import { changeBackground } from './index';
import { setBackgroundUrl } from './renderer';

const cfg = useConfigStore();

/** 首帧兜底图：属性未就绪时的默认背景，避免首帧黑屏 */
const FALLBACK_IMAGE = './source/imgs/1.jpg';

onMounted(() => {
    changeBackground();
    // 首帧兜底：changeBackground 依赖属性推送，这里先按当前 store 状态上一张图
    // （旧实现由模板 computed 直接写 CSS background-image，语义相同）
    const mode = cfg.wallpaper_mode;
    if (mode == null || mode === 1) {
        const url = cfg.custom ? `file:///${cfg.custom}` : (cfg.background_route ?? FALLBACK_IMAGE);
        setBackgroundUrl(url, { immediate: true });
    } else {
        setBackgroundUrl(FALLBACK_IMAGE, { immediate: true });
    }
    if (cfg.wallpaper_mode == null) {
        setTimeout(() => {
            if (cfg.wallpaper_mode == null) changeBackground();
        }, 200);
    }
});
</script>
