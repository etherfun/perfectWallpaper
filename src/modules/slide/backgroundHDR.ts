/**
 * 背景图片 HDR 增益层（bg-image）
 *
 * 壁纸背景是 CSS background-image 双层交叉淡化（transition.ts），没有像素级
 * canvas 可接 HDR 管线。这里用一块离屏源画布**逐帧镜像背景合成**（双层
 * 透明度 / background-size / position / 容器底色），接入 canvasHDR 增益管线
 * （v3 增益图算法，与樱花/音频可视化同一条 shader），显示画布挂载到
 * #background-container 覆盖整个背景。
 *
 * 节奏（mirrorLoop.ts）：过渡期间逐帧（透明度在交叉淡化期间逐帧变化，会自动
 * 跟随 CSS 过渡），静止时降到 500ms 轮询——背景层的 inline style 写入由
 * MutationObserver 唤醒，所以降频不会漏掉过渡；HDR 关闭时同样只慢轮询。
 *
 * 像素来源：优先 createImageBitmap 离线程解码并按 cover 目标尺寸预缩放
 * （drawImage 退化为 1:1 拷贝）；解码不可用/被拒时退回 img 元素本身
 * （img.decode 异步解码后直接 drawImage）。跨域图片无 CORS 头时浏览器禁止
 * 读取像素（createImageBitmap 拒绝 + 画布被污染），此时 HDR 增益对这张图
 * 不可能实现——1×1 读回探针判定后优雅跳过（拆层让 CSS 背景原样显示、
 * 不反复重建），原因写进 debugLogger 与 dev 浮层。
 *
 * 壁纸模式切到无图模式（视频/纯色等）时自动拆除，切回时自动恢复（HDR 开关
 * 热切换同理由 canvasHDR 的 pending/retry 机制 + 本循环的重试覆盖）。
 *
 * 显示样式（bg_style）支持 cover / stretch / contain / center / 百分比；
 * tile(repeat) 回退为 center 单幅（HDR 层不复制平铺）。
 */
import { useConfigStore } from '@/stores/config';
import { debugLogger } from '@/utils/logger';

import {
    ensureHDRCanvas,
    isHDRCanvasActive,
    removeHDRCanvas,
    setHDRCanvasKneeOverride,
    tickHDRCanvas,
} from '@/modules/hdr/canvasHDR';

import { createMirrorLoop } from './mirrorLoop';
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

/** 静止背景的轮询间隔（ms）；过渡期与有待完成的重绘时回到逐帧 */
const IDLE_DELAY = 500;
/** 快照（getComputedStyle）采样间隔（ms） */
const PROBE_INTERVAL = 100;
/** 合成节流（ms）——过渡期间快照逐帧变化，重绘按固定间隔执行 */
const COMPOSITE_INTERVAL = 120;
/** 检测到透明度变化后保持逐帧的时长（ms，覆盖一次交叉淡化） */
const FADE_HOLD = 1500;
/** 位图缓存上限（每张 4K 位图 ~33MB，防多图轮播内存无界） */
const IMG_CACHE_MAX = 6;
/** 图片加载失败后的重试退避（ms） */
const IMG_RETRY_DELAY = 5000;
/** 激活失败退避：1s 起逐次翻倍、上限 30s（避免不可能成功时反复建/拆画布） */
const ACTIVATE_BACKOFF_MIN = 1000;
const ACTIVATE_BACKOFF_MAX = 30000;
/** 已判定不可读 / 可读的 URL 记录上限（远程源 URL 会不断轮换） */
const URL_MEMO_MAX = 32;
/** 模糊背板降采样倍数：blur 半径同比缩小，CPU 与内存约省 n² 倍 */
const BLUR_DOWNSCALE = 4;
const BLUR_RADIUS = 24;
/** 自适应膝点采样宽度（px）与采样间隔（ms）；P98 与膝点的偏移 */
const KNEE_SAMPLE_WIDTH = 128;
const KNEE_SAMPLE_INTERVAL = 1000;
const KNEE_P98_OFFSET = 0.12;
const KNEE_MIN = 0.5;
const KNEE_MAX = 0.8;

type ImgState = 'loading' | 'ready' | 'error';
/** 合成结果：ok = 有内容可喂；none = 无内容（解码中/无背景）；polluted = 遇到
 * 不可读图片（画布已作废，需尽快重建重绘） */
type CompositeResult = 'ok' | 'none' | 'polluted';

interface ImgEntry {
    url: string;
    img: HTMLImageElement;
    /** 离线程解码结果（drawImage 用它，避免主线程同步解码卡顿）；解码失败退回 img */
    bitmap: ImageBitmap | null;
    state: ImgState;
    /** 上次失败时间（onerror；过了退避窗口才允许重新加载） */
    failAt: number;
}

const imgCache = new Map<string, ImgEntry>();
/** 已判定不可读的 URL（跨域无 CORS：像素不可读，HDR 增益对其不可能） */
const unreadableUrls = new Set<string>();
/** 已通过 1×1 读回探针的 URL */
const readableUrls = new Set<string>();

let source: HTMLCanvasElement | null = null;
let blurCache: { url: string; w: number; h: number; canvas: HTMLCanvasElement } | null = null;
let lastSnapshot = '';
let lastOpacity1 = NaN; // 上次采样的图层透明度（NaN = 还没采过，不触发逐帧）
let lastOpacity2 = NaN;
let lastActivateAt = -Infinity; // 首次激活不等退避（退避只管重试间隔）
let activateBackoff = ACTIVATE_BACKOFF_MIN;
let contentDrawn = false; // 最近一次合成是否真的画到了图像（防黑屏：无内容不激活层）
let contentDirty = false; // 合成后待上传的新内容（静态背景跳帧，有变化才 tick）
// 初始为真：首帧合成前保持逐帧，否则慢轮询会把启动首帧拖到 500ms 之后
let needComposite = true; // 快照已变、等节流窗口的重绘请求
let awaitingDecode = false; // 有图层在等图片加载/解码（决定空内容时的轮询节奏）
let lastCompositeAt = 0;
let lastProbeAt = 0; // 快照（getComputedStyle）采样节流
let lastParams = ''; // HDR 参数签名（静态背景下拖滑条也要重渲一次）
let paceUntil = 0; // 逐帧保持到此刻（过渡期）
let lastKneeSampleAt = -Infinity;
let appliedKneeOverride: number | null = null;
let kneeSampler: HTMLCanvasElement | null = null;
let observer: MutationObserver | null = null;
let observedLayer: HTMLElement | null = null;
let statsExposed = false;
const stats = { ticks: 0, composites: 0, uploads: 0, skip: '', autoKnee: null as number | null };

/** 从 background-image 样式解析 url（transition 写入格式 url('...')） */
function imageUrlOf(layer: HTMLElement): string | null {
    const m = /url\(['"]?([^'")]+)['"]?\)/.exec(layer.style.backgroundImage);
    return m ? (m[1] ?? null) : null;
}

/** 跨域 http(s) 判定（file://、data:、blob:、同源、相对路径都不做 CORS 试探） */
function isCrossOriginHttp(url: string): boolean {
    try {
        const u = new URL(url, location.href);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
        return u.origin !== location.origin;
    } catch {
        return false;
    }
}

/** 有上限的 URL 记录（远程源 URL 不断轮换，集合不能无界增长） */
function rememberUrl(set: Set<string>, url: string): void {
    set.add(url);
    while (set.size > URL_MEMO_MAX) {
        const oldest = set.values().next().value;
        if (oldest === undefined) break;
        set.delete(oldest);
    }
}

/** 视口尺寸（DPR 上限 2、像素上限 3840，与樱花层同量级） */
function sourceSize(): [number, number] {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.min(3840, Math.round(window.innerWidth * dpr));
    const h = Math.min(3840, Math.round(window.innerHeight * dpr));
    return [Math.max(2, w), Math.max(2, h)];
}

/** 图片缓存键：URL + 目标（cover）尺寸——视口/DPR 变化后必须重新解码，
 * 否则复用的是尺寸不对的位图（铺不满或浪费内存） */
function cacheKey(url: string): string {
    const [cw, ch] = sourceSize();
    return `${url}|${cw}x${ch}`;
}

/** 绘制源的实际像素尺寸（位图为预缩放尺寸，img 为原始尺寸） */
function sourceDims(entry: ImgEntry): [number, number] {
    if (entry.bitmap) return [entry.bitmap.width, entry.bitmap.height];
    return [entry.img.naturalWidth, entry.img.naturalHeight];
}

/** 容器底色（inline 优先，其次计算样式；都没有返回 null 按黑底） */
function containerBackground(): string | null {
    const container = backgroundLayers.container;
    if (!container) return null;
    if (container.style.backgroundColor) return container.style.backgroundColor;
    try {
        const computed = getComputedStyle(container).backgroundColor;
        if (computed && computed !== 'transparent' && computed !== 'rgba(0, 0, 0, 0)') {
            return computed;
        }
    } catch {
        // 计算样式取不到 → 视为无底色
    }
    return null;
}

/** 位图缓存上限：超限关闭最旧位图释放显存/内存 */
function trimCache(keep: ImgEntry): void {
    while (imgCache.size > IMG_CACHE_MAX) {
        let removed = false;
        for (const [key, entry] of imgCache) {
            if (entry === keep) continue;
            entry.bitmap?.close();
            imgCache.delete(key);
            removed = true;
            break; // 每次只淘汰一张
        }
        if (!removed) break;
    }
}

/** 作废快照并唤醒循环（解码完成 / 视口变化等外部事件） */
function invalidate(): void {
    lastSnapshot = '';
    needComposite = true; // 不等下一次快照采样（最多 100ms），立刻进入重绘
    loop.wake(0);
}

/** 退回 img 元素路径：img.decode() 异步解码（不阻塞主线程）后照样出图；
 * decode 不可用/被拒也置 ready——drawImage 会同步解码、只是慢一点，但绝不能
 * 把图永远排除在外（旧实现在这里只置 ready 却留 bitmap=null，composite 又要求
 * bitmap ⇒ 图片永远画不出来、HDR 层永远不激活）。 */
function readyWithImg(entry: ImgEntry): void {
    const done = (): void => {
        entry.state = 'ready';
        trimCache(entry);
        invalidate();
    };
    const decoded = entry.img.decode?.();
    if (decoded && typeof decoded.then === 'function') decoded.then(done, done);
    else done();
}

/** 离线程解码：优先 createImageBitmap（按 cover 目标尺寸预缩放，drawImage 退化
 * 为 1:1 拷贝）；被拒（跨域不可读等）或不支持时退回 img 元素路径 */
function startDecode(entry: ImgEntry): void {
    const img = entry.img;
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
    if (typeof createImageBitmap !== 'function') {
        readyWithImg(entry);
        return;
    }
    createImageBitmap(img, opts)
        .then(bm => {
            entry.bitmap = bm;
            entry.state = 'ready';
            trimCache(entry);
            invalidate(); // 解码完成 → 立刻重绘
        })
        .catch(() => readyWithImg(entry));
}

/** 图片缓存：同一 URL+尺寸只解码一次。失败项过了退避窗口重建（一次网络失败
 * 不该永久毒化缓存）。 */
function loadImage(url: string): ImgEntry {
    const key = cacheKey(url);
    const hit = imgCache.get(key);
    if (hit) {
        if (hit.state !== 'error' || performance.now() - hit.failAt < IMG_RETRY_DELAY) return hit;
        imgCache.delete(key);
    }
    const entry: ImgEntry = { url, img: new Image(), bitmap: null, state: 'loading', failAt: 0 };
    imgCache.set(key, entry);
    const img = entry.img;
    // 可读性优先：跨域 http(s) 先带 CORS 试探（服务端带 ACAO 时像素可读），失败
    // 再退到普通加载（能画但污染画布 → 由 1×1 探针判定并优雅跳过）
    if (isCrossOriginHttp(url)) img.crossOrigin = 'anonymous';
    img.onload = () => startDecode(entry);
    img.onerror = () => {
        if (img.crossOrigin) {
            img.crossOrigin = null; // CORS 试探失败：去掉属性重试一次
            img.src = url;
            return;
        }
        entry.state = 'error';
        entry.failAt = performance.now();
        debugLogger.warn(`[HDR] 背景图加载失败（${IMG_RETRY_DELAY / 1000}s 后重试）: ${url}`);
        // 退避后主动重试：重绘只在快照变化时发生，不唤醒就永远轮不到重建
        setTimeout(() => invalidate(), IMG_RETRY_DELAY + 50);
    };
    img.src = url;
    return entry;
}

/** 预热图片缓存：onImageLoad 转存完成后立刻调用，把解码提前到过渡开始前——
 * 背景切换时增益层首帧即可出图（url 为转存后的显示地址）。 */
export function prewarmBackgroundImage(url: string): void {
    loadImage(url);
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
    let dh: number;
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
    const posX = isFinite(xNum)
        ? xPart !== undefined && xPart.endsWith('%')
            ? (w - dw) * (xNum / 100)
            : xNum
        : (w - dw) / 2;
    const yPart: string | undefined = posParts.length > 1 ? posParts[1] : undefined;
    const yNum = yPart !== undefined ? parseFloat(yPart) : NaN;
    const posY = isFinite(yNum)
        ? yPart !== undefined && yPart.endsWith('%')
            ? (h - dh) * (yNum / 100)
            : yNum
        : (h - dh) / 2;
    ctx.drawImage(src, posX, posY, dw, dh);
}

/** 读回 1×1 像素判定源画布是否可读。跨域图 drawImage 会让画布永久污染，之后
 * copyExternalImageToTexture 必然抛错 → 每个新 URL 只探一次，判定不可读即记下，
 * 并丢弃画布让下一轮重建干净的（污染不可逆）。 */
function probeReadable(ctx: CanvasRenderingContext2D, url: string): boolean {
    if (readableUrls.has(url)) return true;
    try {
        ctx.getImageData(0, 0, 1, 1);
        rememberUrl(readableUrls, url);
        return true;
    } catch {
        rememberUrl(unreadableUrls, url);
        stats.skip = `图片跨域不可读（响应无 CORS 头），HDR 增益跳过: ${url}`;
        debugLogger.warn(`[HDR] ${stats.skip}`);
        source = null; // 画布已污染：丢弃，下一轮 ensureSource 重建
        lastSnapshot = '';
        needComposite = true;
        return false;
    }
}

/** 把当前背景合成状态画进离屏源画布（双层透明度 + 容器底色 + Fit 模式模糊背板）。
 * blur 全屏是纯 CPU 大开销（切壁纸卡死的主因），按 URL+尺寸缓存到独立画布，
 * 且按 BLUR_DOWNSCALE 降采样渲染（半径同比缩小，观感等价）。 */
function composite(): CompositeResult {
    if (!source) return 'none';
    const ctx = source.getContext('2d');
    if (!ctx) return 'none';
    const w = source.width;
    const h = source.height;
    const fill = containerBackground();
    ctx.globalAlpha = 1;
    ctx.fillStyle = fill ?? '#000';
    ctx.fillRect(0, 0, w, h);
    let drew = false;
    let usable = true;
    let polluted = false;
    let awaiting = false;
    for (const layer of [backgroundLayers.layer1, backgroundLayers.layer2]) {
        if (!layer) continue;
        const cs = getComputedStyle(layer);
        const alpha = parseFloat(cs.opacity);
        if (!(alpha > 0.01)) continue;
        const url = imageUrlOf(layer);
        if (!url) continue;
        // 已知不可读：不画（画了只会污染画布），整轮判定不可用 → 拆层让 CSS 原样显示
        if (unreadableUrls.has(url)) {
            usable = false;
            break;
        }
        const entry = loadImage(url);
        // 解码中/加载失败：本轮跳过这一层（解码完成会 invalidate 重绘；失败项由
        // 退避定时器触发重建）。这里不能判定整轮不可用——切换壁纸时新图解码的
        // 几十毫秒里旧图仍在淡出，拆层会让增益层在现场闪一下
        if (entry.state !== 'ready') {
            awaiting = true;
            continue;
        }
        const [sw, sh] = sourceDims(entry);
        if (!sw || !sh) continue;
        const src: CanvasImageSource = entry.bitmap ?? entry.img;
        ctx.globalAlpha = alpha;
        // Fit 模式的模糊背板：容器有底色且主层为 contain 时，先画 cover 模糊层近似
        if (cs.backgroundSize === 'contain' && fill) {
            let cache =
                blurCache && blurCache.url === url && blurCache.w === w && blurCache.h === h
                    ? blurCache
                    : null;
            if (!cache) {
                const bw = Math.max(2, Math.ceil(w / BLUR_DOWNSCALE));
                const bh = Math.max(2, Math.ceil(h / BLUR_DOWNSCALE));
                const bc = document.createElement('canvas');
                bc.width = bw;
                bc.height = bh;
                const bctx = bc.getContext('2d');
                if (bctx) {
                    const saved = bctx.filter;
                    try {
                        bctx.filter = `blur(${(BLUR_RADIUS / BLUR_DOWNSCALE).toFixed(1)}px)`;
                        drawFit(bctx, src, sw, sh, bw, bh, 'cover', 'center');
                    } finally {
                        bctx.filter = saved;
                    }
                    blurCache = { url, w, h, canvas: bc };
                    cache = blurCache;
                }
            }
            if (cache) ctx.drawImage(cache.canvas, 0, 0, w, h);
        }
        drawFit(ctx, src, sw, sh, w, h, cs.backgroundSize, cs.backgroundPosition);
        drew = true;
        if (!probeReadable(ctx, url)) {
            polluted = true;
            usable = false;
            break;
        }
    }
    ctx.globalAlpha = 1;
    contentDrawn = drew && usable;
    awaitingDecode = awaiting;
    if (polluted) return 'polluted';
    return contentDrawn ? 'ok' : 'none';
}

/** P98（合成结果 max 通道线性亮度的 98 分位）→ 增益膝点。
 * 有界 [0.5, 0.8]：亮图不低于 0.8（维持 v3 的高光克制），暗图最多降到 0.5
 * （dev 实测膝点 0.5 才能让普通照片产生可见增益，见 0.02% → 2.4% 的扫描数据）。 */
export function kneeFromP98(p98: number): number {
    if (!Number.isFinite(p98)) return KNEE_MAX;
    return Math.min(KNEE_MAX, Math.max(KNEE_MIN, p98 - KNEE_P98_OFFSET));
}

/** 采样合成结果的自适应膝点（128px 降采样读回；源不可读时返回 null） */
function sampleKnee(): number | null {
    if (!source || source.width < 8) return null;
    if (!kneeSampler) kneeSampler = document.createElement('canvas');
    const w = KNEE_SAMPLE_WIDTH;
    const h = Math.max(2, Math.round((w * source.height) / source.width));
    if (kneeSampler.width !== w || kneeSampler.height !== h) {
        kneeSampler.width = w;
        kneeSampler.height = h;
    }
    const ctx = kneeSampler.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    try {
        ctx.drawImage(source, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;
        const maxes: number[] = [];
        for (let i = 0; i < data.length; i += 4) {
            let m = 0;
            for (let k = 0; k < 3; k++) {
                const e = (data[i + k] ?? 255) / 255;
                const l = e <= 0.04045 ? e / 12.92 : Math.pow((e + 0.055) / 1.055, 2.4);
                if (l > m) m = l;
            }
            maxes.push(m);
        }
        maxes.sort((a, b) => a - b);
        const p98 = maxes[Math.min(maxes.length - 1, Math.floor(0.98 * maxes.length))] ?? 0;
        return kneeFromP98(p98);
    } catch {
        return null; // 画布不可读（污染）——自适应跳过
    }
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
        needComposite = true;
    }
    return source;
}

async function activate(): Promise<boolean> {
    ensureSource(); // 尺寸已就绪（mirror 每轮维护）；不在此处改尺寸——会清掉已合成的画面
    return ensureHDRCanvas(KEY, source!, {
        skipStyleSync: true,
        mount: canvas => {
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

/** HDR 增益参数签名（store 不可用返回空串；变化即让静态背景重渲一次） */
function paramsSig(): string {
    try {
        const config = useConfigStore();
        return [
            config.hdr_intensity,
            config.hdr_gain_mode,
            config.hdr_area_cap,
            config.hdr_desat,
            config.hdr_shoulder,
            config.hdr_knee,
            config.hdr_auto_knee,
        ].join(',');
    } catch {
        return '';
    }
}

/** 视口变化：作废快照与模糊背板并立刻回到逐帧（画布尺寸随 ensureSource 重建，
 * 图片缓存按新尺寸重新解码） */
function onResize(): void {
    blurCache = null;
    invalidate();
}

/** 背景层的 inline style 写入（transition.ts / styles.ts / Vue :style）是唯一的
 * 变化信号源：MutationObserver 把节奏立刻切回逐帧，500ms 轮询只作兜底
 * （元素被重建时重连，避免观察失效） */
function ensureObservers(layer1: HTMLElement): void {
    if (observedLayer === layer1 && observer) return;
    if (typeof MutationObserver === 'undefined') return;
    observer?.disconnect();
    observedLayer = layer1;
    const targets = [
        backgroundLayers.container,
        layer1,
        backgroundLayers.layer2,
        backgroundLayers.blurLayer1,
        backgroundLayers.blurLayer2,
    ].filter(Boolean) as HTMLElement[];
    observer = new MutationObserver(() => loop.wake(0));
    for (const el of targets)
        observer.observe(el, { attributes: true, attributeFilter: ['style'] });
    window.addEventListener('resize', onResize);
}

/** dev 构建专属诊断快照（build-dev 注入 #__dev_status；dist 无此元素） */
function exposeStats(): void {
    if (typeof document === 'undefined' || !document.getElementById('__dev_status')) return;
    (window as unknown as { __bgHdrStats?: typeof stats }).__bgHdrStats = stats;
    statsExposed = true;
}

/** 每帧镜像：快照变化重绘 + 激活/重试 + 喂 tick；返回下一轮延迟（0 = 逐帧） */
function mirror(): number {
    stats.ticks++;
    let mode: number;
    let hdrOn: boolean;
    let autoKnee: boolean;
    let gainMapMode: boolean;
    try {
        const config = useConfigStore();
        mode = Number(config.wallpaper_mode ?? 1);
        hdrOn = config.hdr_enabled === true;
        autoKnee = config.hdr_auto_knee !== false;
        gainMapMode = config.hdr_gain_mode !== 'uniform';
    } catch {
        return IDLE_DELAY; // pinia 未就绪
    }
    if (!hdrOn || !IMAGE_MODES.has(mode)) {
        if (isHDRCanvasActive(KEY)) removeHDRCanvas(KEY);
        return IDLE_DELAY; // 关闭态：无内容需要跟帧，慢轮询等重新开启
    }
    const l1 = backgroundLayers.layer1;
    const l2 = backgroundLayers.layer2;
    const container = backgroundLayers.container;
    if (!l1 || !l2 || !container) return IDLE_DELAY;

    ensureObservers(l1);
    ensureSource(); // composite 的前置条件（源画布不存在时 composite 是 no-op）

    const now = performance.now();
    // 参数变化（强度/算法选项）：静态背景下也要重渲一次，否则拖滑条无反应
    const params = paramsSig();
    if (params !== lastParams) {
        lastParams = params;
        contentDirty = true;
        needComposite = true; // 自适应膝点等参数需要重采样合成结果，别等下一次快照变化
    }
    // 快照采样节流（getComputedStyle 非免费，之前每帧两次纯属浪费）
    if (now - lastProbeAt >= PROBE_INTERVAL) {
        lastProbeAt = now;
        if (!statsExposed) exposeStats();
        const cs1 = getComputedStyle(l1);
        const cs2 = getComputedStyle(l2);
        const op1 = parseFloat(cs1.opacity);
        const op2 = parseFloat(cs2.opacity);
        // 透明度仍在变化 = 交叉淡化进行中 → 保持逐帧跟随（否则慢轮询把过渡拍成跳变）
        if (Math.abs(op1 - lastOpacity1) > 0.002 || Math.abs(op2 - lastOpacity2) > 0.002) {
            paceUntil = now + FADE_HOLD;
        }
        lastOpacity1 = op1;
        lastOpacity2 = op2;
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
    if (needComposite && now - lastCompositeAt >= COMPOSITE_INTERVAL) {
        needComposite = false;
        lastCompositeAt = now;
        stats.composites++;
        const result = composite();
        if (result === 'ok') contentDirty = true;
        if (result === 'polluted') {
            lastProbeAt = 0; // 立刻重新采样
            paceUntil = now + 150; // 保持逐帧，把干净画布补上
        }
        // 自适应膝点：按合成结果采样（限频 1s），覆盖随本帧的 tick 生效
        if (result === 'ok' && autoKnee && now - lastKneeSampleAt >= KNEE_SAMPLE_INTERVAL) {
            lastKneeSampleAt = now;
            const knee = sampleKnee();
            if (knee !== null && knee !== appliedKneeOverride) {
                appliedKneeOverride = knee;
                stats.autoKnee = knee;
                setHDRCanvasKneeOverride(KEY, knee);
            }
        }
    }
    // 关闭自适应（或切到均匀倍率）时清除覆盖，回落到手动膝点
    if (appliedKneeOverride !== null && (!autoKnee || !gainMapMode)) {
        appliedKneeOverride = null;
        stats.autoKnee = null;
        setHDRCanvasKneeOverride(KEY, null);
    }
    // 无内容（图片解码中/无背景/图片不可读）时不激活、不喂帧——避免不透明黑层盖住壁纸
    if (!contentDrawn) {
        if (isHDRCanvasActive(KEY)) removeHDRCanvas(KEY);
        if (needComposite) return 0; // 合成还没落地（节流窗口内）→ 逐帧尽快补上
        // 还在等图片解码 → 100ms 一轮（别把首帧拖到慢轮询后）；确实没有可画的图 → 慢轮询
        return awaitingDecode ? PROBE_INTERVAL : IDLE_DELAY;
    }
    if (!isHDRCanvasActive(KEY)) {
        // 退避重试（ensure 内部有探测缓存与 TTL；失败越多间隔越长，避免建/拆画布抖）
        if (now - lastActivateAt >= activateBackoff) {
            lastActivateAt = now;
            void activate().then(
                ok => {
                    if (ok) {
                        activateBackoff = ACTIVATE_BACKOFF_MIN;
                        contentDirty = true; // 激活后强制首帧上传（纹理刚建，内容还没拷过）
                        loop.wake(0);
                    } else {
                        activateBackoff = Math.min(ACTIVATE_BACKOFF_MAX, activateBackoff * 2);
                    }
                },
                () => {
                    // ensureHDRCanvas 内部已吞错，这里只兜未处理 rejection + 退避
                    activateBackoff = Math.min(ACTIVATE_BACKOFF_MAX, activateBackoff * 2);
                }
            );
        }
        return IDLE_DELAY; // 等异步探测落地，慢轮询即可（退避 ≥1s 比轮询更粗）
    }
    // 静态背景跳帧：只在合成出新内容（或参数变化，tick 内部检测）时上传+渲染
    if (contentDirty) {
        contentDirty = false;
        stats.uploads++;
        tickHDRCanvas(KEY);
    }
    // 过渡中 / 有待完成的重绘 → 逐帧；静止 → 慢轮询
    if (needComposite || now < paceUntil) return 0;
    return IDLE_DELAY;
}

const loop = createMirrorLoop({
    onTick: () => {
        try {
            return mirror();
        } catch {
            return IDLE_DELAY; // 单帧异常不终止循环
        }
    },
});

// 模块加载即启动镜像循环（bundle.ts 聚合 import；无 DOM 的测试环境跳过）
if (typeof document !== 'undefined') {
    loop.start();
}

/** 停止镜像循环并拆除显示层 */
export function stopBackgroundHDR(): void {
    loop.stop();
    removeHDRCanvas(KEY);
}
