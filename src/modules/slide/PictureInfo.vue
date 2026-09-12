<!-- PictureInfo — 真 Vue 化：响应式展示图片版权/作者/地点/描述；显隐与亚克力由 tokens 令牌统一驱动（CSS 变量） -->
<template>
    <div id="picture_info" v-show="hasAny">
        <div class="info">
            <div v-if="title" class="title">
                <span :class="rorL ? 'left' : 'right'" style="display: none"></span>
                <span class="titleicon" aria-hidden="true"></span>
                <span :class="rorL ? 'left' : 'right'">{{ title }}</span>
            </div>
            <div v-if="author" class="author">
                <span :class="rorL ? 'right' : 'left'" style="display: none"></span>
                <span class="authoricon" aria-hidden="true"></span>
                <span :class="rorL ? 'left' : 'right'">{{ `Author: ${author}` }}</span>
            </div>
            <div v-if="location" class="location">
                <span :class="rorL ? 'left' : 'right'" style="display: none"></span>
                <span class="locationicon" aria-hidden="true"></span>
                <span :class="rorL ? 'right' : 'left'" style="display: none"></span>
            </div>
            <span class="description">{{ description }}</span>
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';

import { usePictureInfo } from './composables/usePictureInfo';

const { title, author, location, description, rorL } = usePictureInfo();

/** 无任何元数据时整块隐藏（单图模式等场景），不再渲染 UNKNOWN 占位噪声 */
const hasAny = computed(() =>
    Boolean(title.value || author.value || location.value || description.value)
);
</script>
