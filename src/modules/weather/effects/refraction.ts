/**
 * 窗上水滴折射源追踪 —— 把壁纸背景图交给特效引擎做透镜采样
 *
 * 壁纸背景是 #background-layer1 / #background-layer2 的 CSS background-image
 * （background-size: cover，幻灯片轮播时两层交替）。这里用 MutationObserver
 * 监听两层样式变化，读取当前可见层的图片 URL，加载为 Image 后交给引擎与
 * GL 雨滴层（raindrop-fx 的可选折射源：有源=水珠折射，无源=着色降级，不作启动条件）；
 * 视频壁纸模式（wallpaper_mode !== 1）不支持，保持 null 走降级。
 */

import { useConfigStore } from '@/stores/config';
import { debugLogger } from '@/utils/logger';

import { getRaindropFxTargetRect, setRaindropFxBackgroundImage } from './raindropFxAdapter';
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

/**
 * 按壁纸在 DOM 上的真实绘制几何（`.background-layer` = 铺满视口 + cover + center）
 * 裁出 GL 画布矩形对应的那一块，再喂给 GL 层。
 *
 * 为什么不直接喂整张图：GL 渲染器会把整张图 cover 到**画布矩形**上，而画布在面板模式下
 * 只是宿主那一小块。于是水珠内部折射的是"整张壁纸压进面板"，与它背后壁纸实际显示的那块
 * 内容完全对不上——这正是水珠看起来像贴片、融不进背景的根因。
 * 裁切后裁块宽高比 = 画布宽高比，渲染器的 cover 变成 1:1，水珠折射的内容与背景完全对齐。
 * 全屏模式下画布即视口，此函数退化为恒等裁切。
 */
function cropForHost(img: HTMLImageElement, layer: HTMLElement): HTMLCanvasElement | null {
    const target = getRaindropFxTargetRect();
    if (!target) return null;
    const lr = layer.getBoundingClientRect();
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    if (!(iw > 0 && ih > 0) || !(lr.width > 0 && lr.height > 0)) return null;

    // CSS background-size: cover + background-position: center 的映射
    const scale = Math.max(lr.width / iw, lr.height / ih);
    const offX = lr.left + (lr.width - iw * scale) / 2;
    const offY = lr.top + (lr.height - ih * scale) / 2;
    const sx = (target.left - offX) / scale;
    const sy = (target.top - offY) / scale;
    const sw = target.width / scale;
    const sh = target.height / scale;
    if (!(sw > 0 && sh > 0)) return null;

    // 画布分辨率取源裁块的像素数（不额外放大/缩小），宽高比严格等于画布矩形
    const cw = Math.max(2, Math.min(4096, Math.round(sw)));
    const ch = Math.max(2, Math.round(cw * (target.height / target.width)));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
    return canvas;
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
        // 2D 引擎按"整视口 cover"语义使用源图，故仍喂原图；GL 层需要按宿主位置裁切
        // （见 cropForHost），否则面板模式下折射内容与背景错位。
        setWeatherFxRefractionSource({
            image: img,
            width: img.naturalWidth,
            height: img.naturalHeight,
        });
        setRaindropFxBackgroundImage(cropForHost(img, layer) ?? img);
        debugLogger.info('[WeatherFx] refraction source loaded', { url, cropped: true });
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
