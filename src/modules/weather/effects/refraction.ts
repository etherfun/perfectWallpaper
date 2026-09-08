/**
 * 窗上水滴折射源追踪 —— 把壁纸背景图交给特效引擎做透镜采样
 *
 * 壁纸背景是 #background-layer1 / #background-layer2 的 CSS background-image
 * （background-size: cover，幻灯片轮播时两层交替）。这里用 MutationObserver
 * 监听两层样式变化，读取当前可见层的图片 URL，加载为 Image 后交给引擎；
 * 视频壁纸模式（wallpaper_mode !== 1）不支持，保持 null 走纯着色退化。
 */

import { useConfigStore } from '@/stores/config';
import { debugLogger } from '@/utils/logger';

import { setRaindropFxBackgroundImage } from './raindropFxAdapter';
import { setWeatherFxRefractionSource } from './weatherFx';

let observer: MutationObserver | null = null;
let loadToken = 0;
let lastUrl = '';

function currentVisibleLayer(): HTMLElement | null {
    const l1 = document.querySelector<HTMLElement>('#background-layer1');
    const l2 = document.querySelector<HTMLElement>('#background-layer2');
    // 轮播交替显示：取不透明度更高的那层；都读不到就退回 layer1
    const o1 = l1 ? Number(getComputedStyle(l1).opacity) : -1;
    const o2 = l2 ? Number(getComputedStyle(l2).opacity) : -1;
    if (o2 > o1) return l2;
    return l1;
}

function loadFromLayer(layer: HTMLElement | null): void {
    if (!layer) return;
    const url = getComputedStyle(layer).backgroundImage.match(/url\("?([^")]+)"?\)/)?.[1];
    if (!url || url === lastUrl) return;
    const token = ++loadToken;
    const img = new Image();
    img.onload = () => {
        // 过期响应（期间又切换了背景）直接丢弃
        if (token !== loadToken) return;
        lastUrl = url;
        setWeatherFxRefractionSource({
            image: img,
            width: img.naturalWidth,
            height: img.naturalHeight,
        });
        setRaindropFxBackgroundImage(img);
        debugLogger.info('[WeatherFx] refraction source loaded', { url });
    };
    img.src = url;
}

function refresh(): void {
    const mode = useConfigStore().wallpaper_mode;
    // 非静态图片壁纸（视频等）暂不支持折射
    if (mode != null && mode !== 1) {
        lastUrl = '';
        setWeatherFxRefractionSource(null);
        setRaindropFxBackgroundImage(null);
        return;
    }
    loadFromLayer(currentVisibleLayer());
}

/** 启动背景图追踪（幂等）。Weather.vue 挂载后调用一次即可 */
export function startRefractionSourceTracking(): void {
    if (observer) return;
    const container = document.querySelector<HTMLElement>('#background-container');
    if (!container) return;
    refresh();
    observer = new MutationObserver(() => refresh());
    observer.observe(container, { subtree: true, attributes: true, attributeFilter: ['style'] });
}
