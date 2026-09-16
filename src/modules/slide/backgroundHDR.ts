/**
 * 背景图片 HDR 增益层（bg-image）
 *
 * 壁纸背景是 CSS background-image 双层交叉淡化（transition.ts），没有像素级
 * canvas 可接 HDR 管线。这里用一块离屏源画布**逐帧镜像背景合成**（双层
 * 透明度 / background-size / position / 容器底色），接入 canvasHDR 增益管线
 * （v3 增益图算法，与樱花/音频可视化同一条 shader），显示画布挂载到
 * #background-container 覆盖整个背景。
 *
 * 镜像在快照（背景 URL / 透明度 / 尺寸 / 视口）变化时才重绘；透明度在
 * 交叉淡化期间逐帧变化，会自动跟随 CSS 过渡。壁纸模式切到无图模式
 * （视频/纯色等）时自动拆除，切回时自动恢复（HDR 开关热切换同理由
 * canvasHDR 的 pending/retry 机制 + 本循环的重试节流覆盖）。
 *
 * 显示样式（bg_style）支持 cover / stretch / contain / center / 百分比；
 * tile(repeat) 回退为 center 单幅（HDR 层不复制平铺）。
 */
import { useConfigStore } from '@/stores/config';

import {
    ensureHDRCanvas,
    isHDRCanvasActive,
    removeHDRCanvas,
    tickHDRCanvas,
} from '@/modules/hdr/canvasHDR';

import { backgroundLayers, WALLPAPER_MODE } from './types';

const KEY = 'bg-image';
// 有背景图像的壁纸模式（视频 3 / 纯色 4 / NASA 6 / 自定义 URL 9 不走图像增益）
const IMAGE_MODES = new Set<number>([
    WALLPAPER_MODE.SINGLE,
    WALLPAPER_MODE.RANDOM,
    WALLPAPER_MODE.LOREM_PICSUM,
    WALLPAPER_MODE.CIYUAN,
    WALLPAPER_MODE.WINDOWS,
]);

let source: HTMLCanvasElement | null = null;
let lastSnapshot = '';
let lastActivateAt = 0;
let contentDrawn = false; // 最近一次合成是否真的画到了图像（防黑屏：无内容不激活层）
let contentDirty = false; // 合成后待上传的新内容（静态背景跳帧，有变化才 tick）
let needComposite = false; // 快照已变、等节流窗口的重绘请求
let lastCompositeAt = 0;
let lastProbeAt = 0; // 快照（getComputedStyle）采样节流
let blurCache: { url: string; w: number; h: number; canvas: HTMLCanvasElement } | null = null;
const IMG_CACHE_MAX = 6; // 位图缓存上限（每张 4K 位图 ~33MB，防多图轮播内存无界）
const imgCache = new Map<string, ImgEntry>();

interface ImgEntry {
    bitmap: ImageBitmap | null; // 离线程解码结果（drawImage 用它，避免主线程同步解码卡顿）
    ready: boolean;
}

/** 从 background-image 样式解析 url（transition 写入格式 url('...')） */
function imageUrlOf(layer: HTMLElement): string | null {
    const m = /url\(['"]?([^'")]+)['"]?\)/.exec(layer.style.backgroundImage);
    return m ? (m[1] ?? null) : null;
}

/** 图片缓存：同一 URL 解码一次且在后台线程完成（createImageBitmap），并按当前
 * 视口的 cover 目标尺寸预缩放——把大图解码/缩放/上传的开销全部移出主线程，
 * drawImage 退化为 1:1 拷贝（切换壁纸卡顿的主因就是原图整幅上传+每帧缩放）。
 * 解码完成作废快照触发重绘。超上限时关闭最旧位图释放显存/内存。 */
function loadImage(url: string): ImgEntry {
    const hit = imgCache.get(url);
    if (hit) return hit;
    const entry: ImgEntry = { bitmap: null, ready: false };
    imgCache.set(url, entry);
    const img = new Image();
    img.onload = () => {
        // cover 目标尺寸：铺满当前源画布所需的缩放结果（DPR 已含在源画布尺寸里）
        const [cw, ch] = sourceSize();
        const iw = img.naturalWidth || cw;
        const ih = img.naturalHeight || ch;
        const k = Math.max(cw / iw, ch / ih);
        const rw = Math.min(4096, Math.max(1, Math.round(iw * k)));
        const rh = Math.min(4096, Math.max(1, Math.round(ih * k)));
        const opts: ImageBitmapOptions | undefined =
            rw < iw || rh < ih
                ? { resizeWidth: rw, resizeHeight: rh, resizeQuality: 'medium' }
                : undefined;
        if (typeof createImageBitmap === 'function') {
            createImageBitmap(img, opts)
                .then((bm) => {
                    entry.bitmap = bm;
                    entry.ready = true;
                    if (imgCache.size > IMG_CACHE_MAX) {
                        for (const [k2, v] of imgCache) {
                            if (v === entry) continue;
                            v.bitmap?.close();
                            imgCache.delete(k2);
                            break; // 每次只淘汰一张
                        }
                    }
                    lastSnapshot = ''; // 解码完成，下一轮强制重绘
                })
                .catch(() => {
                    entry.ready = true; // 退回主线程同步解码路径（drawImage 直接用 img）
                    entry.bitmap = null;
                    lastSnapshot = '';
                });
        } else {
            entry.ready = true;
            lastSnapshot = '';
        }
    };
    img.src = url;
    return entry;
}

/** CSS background-size/position → drawImage 参数（cover/stretch/contain/百分比/center） */
function drawFit(
    ctx: CanvasRenderingContext2D,
    src: CanvasImageSource,
    iw: number,
    ih: number,
    w: number,
    h: number,
    size: string,
    position: string
): void {
    let dw = w;
    let dh = h;
    if (size === 'cover') {
        const k = Math.max(w / iw, h / ih);
        dw = iw * k;
        dh = ih * k;
    } else if (size === 'contain') {
        const k = Math.min(w / iw, h / ih);
        dw = iw * k;
        dh = ih * k;
    } else if (size === '100% 100%') {
        dw = w;
        dh = h;
    } else {
        // 百分比/像素/auto：解析宽度（单值时按纵横比），相对元素尺寸
        const parts = size.trim().split(/\s+/);
        const wPart: string | undefined = parts[0];
        const wNum = wPart !== undefined ? parseFloat(wPart) : NaN;
        const hPart: string | undefined = parts.length > 1 ? parts[1] : undefined;
        const hNum = hPart !== undefined ? parseFloat(hPart) : NaN;
        if (isFinite(wNum)) {
            dw = wPart !== undefined && wPart.endsWith('%') ? (wNum / 100) * w : wNum;
            if (isFinite(hNum) && hPart !== undefined) {
                dh = hPart.endsWith('%') ? (hNum / 100) * h : hNum;
            } else {
                dh = dw * (ih / iw); // 单值：保持纵横比
            }
        } else {
            dh = (dw * ih) / iw; // auto：保持纵横比
        }
    }
    // position：百分比按 CSS 语义（图的 X% 对齐区域的 X%），center=50%
    const posParts = position.trim().split(/\s+/);
    const xPart: string | undefined = posParts[0];
    const xNum = xPart !== undefined ? parseFloat(xPart) : NaN;
    const posX = isFinite(xNum) ? (xPart !== undefined && xPart.endsWith('%') ? (w - dw) * (xNum / 100) : xNum) : (w - dw) / 2;
    const yPart: string | undefined = posParts.length > 1 ? posParts[1] : undefined;
    const yNum = yPart !== undefined ? parseFloat(yPart) : NaN;
    const posY = isFinite(yNum) ? (yPart !== undefined && yPart.endsWith('%') ? (h - dh) * (yNum / 100) : yNum) : (h - dh) / 2;
    ctx.drawImage(src, posX, posY, dw, dh);
}

/** 把当前背景合成状态画进离屏源画布（双层透明度 + 容器底色 + Fit 模式模糊背板）。
 * blur(24px) 全屏是纯 CPU 大开销（切壁纸卡死的主因），按 URL+尺寸缓存到独立画布。 */
function composite(): void {
    if (!source) return;
    const ctx = source.getContext('2d');
    if (!ctx) return;
    const w = source.width;
    const h = source.height;
    const container = backgroundLayers.container;
    ctx.globalAlpha = 1;
    ctx.fillStyle = container.style.backgroundColor || '#000';
    ctx.fillRect(0, 0, w, h);
    let drew = false;
    for (const layer of [backgroundLayers.layer1, backgroundLayers.layer2]) {
        if (!layer) continue;
        const cs = getComputedStyle(layer);
        const alpha = parseFloat(cs.opacity);
        if (!(alpha > 0.01)) continue;
        const url = imageUrlOf(layer);
        if (!url) continue;
        const entry = loadImage(url);
        // 只等离线程解码结果：drawImage 直接画未解码的 img 会同步解码（切换卡顿来源）
        if (!entry.ready || !entry.bitmap) continue;
        ctx.globalAlpha = alpha;
        // Fit 模式的模糊背板：容器有底色且主层为 contain 时，先画 cover 模糊层近似
        if (cs.backgroundSize === 'contain' && container.style.backgroundColor) {
            let cache =
                blurCache && blurCache.url === url && blurCache.w === w && blurCache.h === h
                    ? blurCache
                    : null;
            if (!cache) {
                const bc = document.createElement('canvas');
                bc.width = w;
                bc.height = h;
                const bctx = bc.getContext('2d');
                if (bctx) {
                    const saved = bctx.filter;
                    try {
                        bctx.filter = 'blur(24px)';
                        drawFit(bctx, entry.bitmap, entry.bitmap.width, entry.bitmap.height, w, h, 'cover', 'center');
                    } finally {
                        bctx.filter = saved;
                    }
                    blurCache = { url, w, h, canvas: bc };
                    cache = blurCache;
                }
            }
            if (cache) ctx.drawImage(cache.canvas, 0, 0);
        }
        drawFit(ctx, entry.bitmap, entry.bitmap.width, entry.bitmap.height, w, h, cs.backgroundSize, cs.backgroundPosition);
        drew = true;
    }
    ctx.globalAlpha = 1;
    contentDrawn = drew;
}

/** 视口尺寸（DPR 上限 2、像素上限 3840，与樱花层同量级） */
function sourceSize(): [number, number] {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.min(3840, Math.round(window.innerWidth * dpr));
    const h = Math.min(3840, Math.round(window.innerHeight * dpr));
    return [Math.max(2, w), Math.max(2, h)];
}

/** 源画布惰性创建 + 视口定尺寸（composite 的前置条件；尺寸变化时作废快照强制重绘） */
function ensureSource(): HTMLCanvasElement {
    if (!source) source = document.createElement('canvas');
    const [w, h] = sourceSize();
    if (source.width !== w || source.height !== h) {
        // 改尺寸会清空画布内容 → 作废快照，让本轮 mirror 重新 composite
        source.width = w;
        source.height = h;
        lastSnapshot = '';
    }
    return source;
}

async function activate(): Promise<boolean> {
    ensureSource(); // 尺寸已就绪（mirror 每轮维护）；不在此处改尺寸——会清掉已合成的画面
    return ensureHDRCanvas(KEY, source!, {
        skipStyleSync: true,
        mount: (canvas) => {
            const container = backgroundLayers.container;
            if (container) container.appendChild(canvas);
            canvas.style.position = 'absolute';
            canvas.style.top = '0';
            canvas.style.left = '0';
            canvas.style.width = '100%';
            canvas.style.height = '100%';
            canvas.style.pointerEvents = 'none';
        },
    });
}

/** 每帧镜像：快照变化重绘 + 激活/重试 + 喂 tick（不自调度，由 scheduleLoop 驱动） */
function mirror(): void {
    let mode = 1;
    let hdrOn = false;
    try {
        const config = useConfigStore();
        mode = Number(config.wallpaper_mode ?? 1);
        hdrOn = config.hdr_enabled === true;
    } catch {
        return; // pinia 未就绪
    }
    if (!hdrOn || !IMAGE_MODES.has(mode)) {
        if (isHDRCanvasActive(KEY)) removeHDRCanvas(KEY);
        return;
    }
    const l1 = backgroundLayers.layer1;
    const l2 = backgroundLayers.layer2;
    if (!l1 || !l2 || !backgroundLayers.container) return;

    const cs1 = getComputedStyle(l1);
    const cs2 = getComputedStyle(l2);
    const container = backgroundLayers.container;
    ensureSource(); // composite 的前置条件（源画布不存在时 composite 是 no-op）
    const now = performance.now();
    // 快照采样节流（getComputedStyle 非免费；100ms 采样率远超合成/上传的 120ms 节流即可）
    if (now - lastProbeAt >= 100) {
        lastProbeAt = now;
        const snapshot = [
            cs1.backgroundImage,
            cs1.opacity,
            cs1.backgroundSize,
            cs1.backgroundPosition,
            cs2.backgroundImage,
            cs2.opacity,
            cs2.backgroundSize,
            cs2.backgroundPosition,
            container.style.backgroundColor,
            String(window.innerWidth),
            String(window.innerHeight),
            String(window.devicePixelRatio),
        ].join('|');
        if (snapshot !== lastSnapshot) {
            lastSnapshot = snapshot;
            needComposite = true; // 节流：过渡动画期间快照逐帧变化，重绘按固定间隔执行
        }
    }
    if (needComposite && now - lastCompositeAt >= 120) {
        needComposite = false;
        lastCompositeAt = now;
        composite();
        if (contentDrawn) contentDirty = true;
    }
    // 无内容（图片未解码/无背景）时不激活/不喂帧——避免不透明黑层盖住整个壁纸
    if (!contentDrawn) {
        if (isHDRCanvasActive(KEY)) removeHDRCanvas(KEY);
        return;
    }
    if (!isHDRCanvasActive(KEY)) {
        // 重试节流 1s（ensure 内部有探测缓存，代价可控）
        if (now - lastActivateAt > 1000) {
            lastActivateAt = now;
            void activate().then((ok) => {
                if (ok) contentDirty = true; // 激活后强制首帧上传（纹理刚建，内容还没拷过）
            });
        }
        return;
    }
    // 静态背景跳帧：只在合成出新内容（或参数变化，tick 内部检测）时上传+渲染
    if (contentDirty) {
        contentDirty = false;
        tickHDRCanvas(KEY);
    }
}

/** 循环调度：前台 rAF；同时挂 setTimeout 兜底——非活动标签页/隐藏页的 rAF 会被
 * 暂停（visibilityState 仍可能报 visible），无兜底时循环整体停摆、层永远待重试。
 * fire 用 loopScheduled 防双触发；后台标签的 setTimeout 被 Chrome 钳到 ≥1s，仅影响镜像频率。 */
let loopScheduled = false;
function scheduleLoop(): void {
    if (loopScheduled) return;
    loopScheduled = true;
    const fire = () => {
        if (!loopScheduled) return;
        loopScheduled = false;
        loop();
    };
    if (typeof document !== 'undefined' && document.hidden) {
        setTimeout(fire, 500);
    } else {
        requestAnimationFrame(fire);
        setTimeout(fire, 250);
    }
}
function loop(): void {
    try {
        mirror();
    } catch {
        // 单帧异常不终止循环
    }
    scheduleLoop();
}

// 模块加载即启动镜像循环（bundle.ts 聚合 import；无 DOM 的测试环境跳过）
if (typeof document !== 'undefined') {
    scheduleLoop();
}

export function stopBackgroundHDR(): void {
    loopScheduled = true; // 停止调度
    removeHDRCanvas(KEY);
}
