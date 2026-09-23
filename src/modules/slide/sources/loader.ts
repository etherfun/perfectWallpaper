/**
 * 图片加载通用工具
 * - transitionBackground：把图片应用为背景
 * - applyRgbForTransition：rgb 模式下同步把图片抓成画布
 * - onImageLoad/onImageError：统一的 onload/onerror 钩子
 *
 * Stage 3.5-A3: rgb_show 改读 Pinia；runtime.photo.* 保留 appConfig。
 */

import { useConfigStore } from '@/stores/config';
import { useRuntimeStore } from '@/stores/runtime';

import { debugLogger } from '../../../utils/logger';
import { background2canvas } from '../../rgb-effect/RGB';
import { prewarmBackgroundImage } from '../backgroundHDR';
import { toStableImageUrl } from '../imageStore';
import { transitionBackground } from '../transition';

const runtimeStore = useRuntimeStore();

export async function onImageLoad(url: string): Promise<void> {
    // 先转存为页内 blob URL（blob: 同源、字节常驻内存）：背景 / 背景 HDR 镜像 /
    // RGB 都读这一份，不再对防直链的原始地址发起二次请求——那种地址二次请求可能
    // 403 或直接换一张图。转存失败（跨域无 CORS 等）原样返回，行为同现状。
    const display = await toStableImageUrl(url);
    // 转存完成后立刻预热镜像缓存：解码提前到过渡开始前，切换首帧即出图
    if (display !== url) prewarmBackgroundImage(display);

    // 同步当前图片到 store（兜底，与 transition.ts 冗余但安全）；
    // 这里保持原始 URL——本地播放列表把它当游标用（nextImage 的 indexOf）
    runtimeStore.photo.currentImg = url;

    transitionBackground(display);
    const store = useConfigStore();
    if (store.rgb_show) {
        runtimeStore.photo.nextphoto = true;
        setTimeout(() => {
            background2canvas(display, false);
            runtimeStore.photo.nextphoto = false;
        }, 100);
    }
}

export function onImageError(label: string, url: string): void {
    debugLogger.error(`${label}图片加载失败: ${url}`);
}
