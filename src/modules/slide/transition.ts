/**
 * Background transition logic
 *
 * 交叉淡化由 renderer.ts 原生驱动（canvas 双槽位 + bgEasing 曲线），
 * 这里只保留旧的模块边界：sources/loader 等调用 transitionBackground()，
 * 播放列表管理 updateFileList()。
 */
import { useRuntimeStore } from '@/stores/runtime';

import { setBackgroundUrl } from './renderer';

const runtimeStore = useRuntimeStore();

/** 把图片应用为背景（canvas 渲染器交叉淡化） */
export function transitionBackground(newImageUrl: string): void {
    setBackgroundUrl(newImageUrl);
}

/** Update playlist */
export function updateFileList(currentFiles: string[]): void {
    for (let i = 0; i < currentFiles.length; ++i) {
        const file = currentFiles[i];
        if (file && runtimeStore.myList.indexOf(file) === -1) {
            runtimeStore.myList.push(file);
        }
    }
}
