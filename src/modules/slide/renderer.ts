/**
 * 背景原生渲染器 —— #background-container 里的一块 2D canvas 全面接管背景绘制
 *
 * 取代旧方案（#background-layer1/2 + #background-blur-layer1/2 的 CSS
 * background-image 交叉淡化 + backgroundHDR.ts 的逐帧 DOM 镜像）：
 *
 * - 双槽位 A/B 保存已解码图片，交叉淡化由渲染器逐帧推进透明度（bgEasing.ts
 *   求值 transition_mode 的曲线）；过渡结束写 stable URL 并通知折射源订阅方；
 * - Fit 模式（cover/stretch/contain/tile/center/free）在 drawImage 层实现；
 *   tile 为原生平铺（旧 CSS 方案下 HDR 增益层画不出平铺）。模糊背板按
 *   URL+尺寸缓存、1/4 降采样（blur 半径同比缩小），近似旧 CSS 的
 *   blur(20px) + brightness(0.8)；
 * - HDR：这块 canvas 直接作为 canvasHDR 的源（'bg-image' 层，标准挂载——
 *   激活后源被隐藏、WebGPU 画布顶上，拆除时自动还原），渲染后 tick 上传；
 *   过渡期 tick 限频（40ms，≈25fps）平衡平滑度与纹理上传开销；
 * - 跨域污染只影响像素读取（HDR 增益 + 自适应强度采样），2D 显示照常——比旧镜像
 *   方案（不可读 → 整层不画、只剩 CSS 背景）的降级更合理；
 * - 图片解码：createImageBitmap 离线程解码 + cover 预缩放（drawImage 退化为
 *   1:1 拷贝），失败退回 img.decode() 路径；URL+目标尺寸为缓存键。
 *
 * 帧驱动：mirrorLoop（过渡期 rAF 逐帧，静止 500ms 兜底轮询）。没有 DOM 采样、
 * 没有 MutationObserver——渲染完全事件驱动（换图/参数/resize 置 dirty 后 wake）。
 * 后续特效（shader 转场、Ken Burns、粒子叠加等）都在 render() 一处扩展。
 */
import {
    ensureHDRCanvas,
    isHDRCanvasActive,
    removeHDRCanvas,
    setHDRCanvasAuxSource,
    setHDRCanvasParams,
    tickHDRCanvas,
} from '@/modules/hdr/canvasHDR';
import { useConfigStore } from '@/stores/config';
import { debugLogger } from '@/utils/logger';

import { resolveTransitionCurve, type TransitionCurve } from './bgEasing';
import { setStableUrl } from './imageApi';
import { createMirrorLoop } from './mirrorLoop';
import { WALLPAPER_MODE } from './types';

const KEY = 'bg-image';
const CONTAINER_ID = 'background-container';
const CANVAS_ID = 'background-canvas';
// 有静态背景图的壁纸模式（唯视频 3 排除：它走 <video>，没有可增益的画布内容）。
// 必应 4 / NASA 6 / 自定义 URL 9 早期被误排除，导致这些模式下背景 HDR 静默失效——
// 它们的加载器同样走 onImageLoad → transitionBackground，与 picsum/聚焦一致。
// 跨域图会被污染探针判为不可读，HDR 自动跳过、SDR 照常（不会硬撑出错误画面）。
const IMAGE_MODES = new Set<number>([
    WALLPAPER_MODE.SINGLE,
    WALLPAPER_MODE.RANDOM,
    WALLPAPER_MODE.BING,
    WALLPAPER_MODE.LOREM_PICSUM,
    WALLPAPER_MODE.NASA,
    WALLPAPER_MODE.CIYUAN,
    WALLPAPER_MODE.WINDOWS,
    WALLPAPER_MODE.CUSTOM,
]);

/** 静止时的兜底轮询间隔（ms）；渲染是事件驱动的，轮询只负责参数/开关变化 */
const IDLE_DELAY = 500;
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
/** 自适应强度采样宽度（px）与采样间隔（ms） */
const STATS_SAMPLE_WIDTH = 128;
const STATS_SAMPLE_INTERVAL = 1000;
/** 自适应判据：画面「平均提亮权重」（每像素 smoothstep 膝点斜坡的均值）。
 * 不用参考实现的 P_ov（纯白 ≥254 占比）：实测普通照片纯白只占 0.019%，
 * 远低于其 5% 阈值 → 该开关在真实内容上永远不动（用户报「疑似无效」即此）。
 * 改测「有多少画面正在吃增益」——普通照片实测 0.002、白图 1.0，阈值取 8%~45%。 */
const BOOST_WEIGHT_LO = 0.08;
const BOOST_WEIGHT_HI = 0.45;
const BOOST_MAX_DROP = 0.3;
/** 下调后的强度下限（140%）：肩部起点 t = 0.75·Lmax 必须 ≥ 1，
 * 否则连 SDR 白都会被肩部压暗（参考实现 strengthEff 的下限） */
const STRENGTH_FLOOR = 140;
/** 过渡期间 HDR 纹理上传的最小间隔（ms，≈25fps） */
const FADE_TICK_MIN = 40;
/** 局部均值画布的总降采样倍数（两级 4× 抽样的乘积）：1/16 分辨率，
 * 与 Ultra HDR gain map 的默认比例一致 */
const MEAN_DOWNSCALE = 16;
const MEAN_STEP = 4;

type ImgState = 'loading' | 'ready' | 'error';

interface ImgEntry {
    url: string;
    img: HTMLImageElement;
    /** 离线程解码结果（drawImage 用它，避免主线程同步解码卡顿）；解码失败退回 img */
    bitmap: ImageBitmap | null;
    state: ImgState;
    /** 上次失败时间（onerror；过了退避窗口才允许重新加载） */
    failAt: number;
}

interface Slot {
    entry: ImgEntry | null;
    alpha: number;
}

/** Fit 绘制规格（styles.ts 的 applyBackgroundStyle 换算而来） */
interface FitSpec {
    mode: 'cover' | 'stretch' | 'contain' | 'tile' | 'center' | 'free';
    /** 模糊背板（旧 CSS：fit/center/free 模式下 blur 层可见） */
    board: boolean;
    /** free 模式的 background-size（如 '150%'） */
    size: string;
    /** free 模式的 background-position（'x y'） */
    position: string;
}

const imgCache = new Map<string, ImgEntry>();
/** 已判定不可读的 URL（跨域无 CORS：像素不可读，HDR 增益对其不可能） */
const unreadableUrls = new Set<string>();
/** 已通过 1×1 读回探针的 URL */
const readableUrls = new Set<string>();
/** 模糊背板缓存（key = url|w×h；上限 2：过渡期间新旧各一） */
const blurCache = new Map<string, HTMLCanvasElement>();

const slots: [Slot, Slot] = [
    { entry: null, alpha: 0 },
    { entry: null, alpha: 0 },
];
let activeSlot: 0 | 1 = 0; // 当前（或过渡后）显示的槽位
let fade: { from: 0 | 1; start: number; dur: number; ease: (t: number) => number } | null = null;
let pendingUrl: string | null = null; // 过渡已请求、图片解码未就绪
let transitioning = false;
let curve: TransitionCurve = resolveTransitionCurve(undefined, undefined, undefined, undefined);
let fit: FitSpec = { mode: 'cover', board: false, size: 'cover', position: 'center' };

let boundCanvas: HTMLCanvasElement | null = null;
let resizeBound = false;
let renderDirty = false; // 静止时的待重绘（fit/参数/resize/解码完成）
let hdrNeedsTick = false; // HDR 层刚激活（纹理是空的）→ 强制一次上传
let contentDrawn = false; // 最近一次渲染是否画到了图像（防黑屏：无内容不激活 HDR 层）
let lastRenderReadable: boolean | null = null; // 最近一次有内容的渲染里像素是否全部可读
let lastSig = ''; // HDR 参数 + 开关签名
let lastTickAt = 0; // HDR 纹理上传节流
let lastActivateAt = -Infinity; // 首次激活不等退避
let activateBackoff = ACTIVATE_BACKOFF_MIN;
let lastStatsSampleAt = -Infinity;
let strengthFactor = 1; // 自适应强度因子（1 = 不降档）
/** 已下发的层参数（去重：自适应每秒算一次，值没变就不重算 uniform） */
let pushedParams: {
    intensity: number;
    knee: number;
    areaCap: boolean;
    desat: number;
    shoulder: boolean;
    dither: number;
    autoFactor: number;
} | null = null;
let statsSampler: HTMLCanvasElement | null = null;
/** 可读性探针画布（1×1，willReadFrequently） */
let probeCanvas: HTMLCanvasElement | null = null;
/** 局部均值画布（1/16）与其中间降采样暂存 */
let meanCanvas: HTMLCanvasElement | null = null;
let meanScratch: HTMLCanvasElement | null = null;
let statsExposed = false;
const stats = {
    frames: 0,
    renders: 0,
    ticks: 0,
    skip: '',
    boostWeight: null as number | null,
    strengthFactor: 1,
};

const imageListeners = new Set<(url: string) => void>();

/** 从 style 值里裁掉空白 */
function cleanToken(value: string | undefined): string {
    return (value ?? '').trim();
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

/** 图片缓存键：URL + 目标（cover）尺寸——视口/DPR 变化后必须重新解码 */
function cacheKey(url: string): string {
    const [cw, ch] = sourceSize();
    return `${url}|${cw}x${ch}`;
}

/** 绘制源的实际像素尺寸（位图为预缩放尺寸，img 为原始尺寸） */
function sourceDims(entry: ImgEntry): [number, number] {
    if (entry.bitmap) return [entry.bitmap.width, entry.bitmap.height];
    return [entry.img.naturalWidth, entry.img.naturalHeight];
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

/** 作废渲染并唤醒循环（解码完成 / 视口变化等外部事件） */
function invalidate(): void {
    renderDirty = true;
    loop.wake(0);
}

/** 退回 img 元素路径：img.decode() 异步解码（不阻塞主线程）后照样出图 */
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

/** 离线程解码：优先 createImageBitmap（按 cover 目标尺寸预缩放）；被拒或不支持
 * 时退回 img 元素路径 */
function startDecode(entry: ImgEntry): void {
    const img = entry.img;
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
    // 再退到普通加载（能画但污染画布 → 由 1×1 探针判定，只停 HDR、SDR 照常显示）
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
        // 退避后主动重试：渲染是事件驱动的，不唤醒就永远轮不到重建
        setTimeout(() => invalidate(), IMG_RETRY_DELAY + 50);
    };
    img.src = url;
    return entry;
}

/** 预热图片缓存：onImageLoad 转存完成后立刻调用，把解码提前到过渡开始前——
 * 背景切换时首帧即可出图（url 为转存后的显示地址）。 */
export function prewarmBackgroundImage(url: string): void {
    loadImage(url);
}

/** CSS background-size/position → drawImage 参数（cover/stretch/contain/百分比/center/auto） */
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
    let dw: number;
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
    } else if (size === 'auto' || size === '') {
        dw = iw;
        dh = ih;
    } else {
        // 百分比/像素：解析宽度（单值时按纵横比），相对元素尺寸
        const parts = size.trim().split(/\s+/);
        const wPart: string | undefined = parts[0];
        const wNum = wPart !== undefined ? parseFloat(wPart) : NaN;
        const hPart: string | undefined = parts.length > 1 ? parts[1] : undefined;
        const hNum = hPart !== undefined ? parseFloat(hPart) : NaN;
        if (isFinite(wNum) && wPart !== undefined) {
            dw = wPart.endsWith('%') ? (wNum / 100) * w : wNum;
            if (isFinite(hNum) && hPart !== undefined) {
                dh = hPart.endsWith('%') ? (hNum / 100) * h : hNum;
            } else {
                dh = dw * (ih / iw); // 单值：保持纵横比
            }
        } else {
            dw = iw;
            dh = ih;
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

/** 原生平铺（旧 CSS background-repeat: repeat 的 canvas 实现）：
 * contain 尺寸瓷砖、居中相位，双向回绕铺满视口 */
function drawTiled(
    ctx: CanvasRenderingContext2D,
    src: CanvasImageSource,
    iw: number,
    ih: number,
    w: number,
    h: number
): void {
    const k = Math.min(w / iw, h / ih);
    const tw = iw * k;
    const th = ih * k;
    if (!(tw >= 1 && th >= 1)) return;
    for (let x = (((w - tw) / 2) % tw) - tw; x < w; x += tw) {
        for (let y = (((h - th) / 2) % th) - th; y < h; y += th) {
            ctx.drawImage(src, x, y, tw, th);
        }
    }
}

/** 读回 1×1 像素判定源画布是否可读。跨域图 drawImage 会让画布永久污染，之后
 * copyExternalImageToTexture 必然抛错——每个 URL 只探一次；污染只停 HDR 增益，
 * 2D 显示不受影响。读回走 1×1 的 willReadFrequently 小画布（污染随 drawImage
 * 传递，判定语义相同）：主画布（2560×1600）反复 getImageData 会触发 Chromium
 * 的 willReadFrequently 警告，且每次都带整幅回读的同步开销。 */
function probeReadable(ctx: CanvasRenderingContext2D, url: string): boolean {
    if (readableUrls.has(url)) return true;
    if (unreadableUrls.has(url)) return false;
    try {
        if (!probeCanvas) {
            probeCanvas = document.createElement('canvas');
            probeCanvas.width = 1;
            probeCanvas.height = 1;
        }
        const pctx = probeCanvas.getContext('2d', { willReadFrequently: true });
        if (!pctx) {
            rememberUrl(readableUrls, url); // 探针不可用：乐观放行（tick 的 try/catch 兜底）
            return true;
        }
        pctx.drawImage(ctx.canvas, 0, 0, 1, 1, 0, 0, 1, 1);
        pctx.getImageData(0, 0, 1, 1);
        rememberUrl(readableUrls, url);
        return true;
    } catch {
        rememberUrl(unreadableUrls, url);
        stats.skip = `图片跨域不可读（响应无 CORS 头），HDR 增益跳过（SDR 显示不受影响）: ${url}`;
        debugLogger.warn(`[HDR] ${stats.skip}`);
        return false;
    }
}

/** 模糊背板（近似旧 CSS blur(20px) brightness(0.8) scale(1.1)）：
 * 1/4 降采样 + blur(半径/4)，按 URL+尺寸缓存；亮度用黑罩 0.2 近似 */
function drawBoard(
    ctx: CanvasRenderingContext2D,
    entry: ImgEntry,
    alpha: number,
    w: number,
    h: number
): void {
    const bw = Math.max(2, Math.ceil(w / BLUR_DOWNSCALE));
    const bh = Math.max(2, Math.ceil(h / BLUR_DOWNSCALE));
    const key = `${entry.url}|${bw}x${bh}`;
    let board = blurCache.get(key);
    if (!board) {
        board = document.createElement('canvas');
        board.width = bw;
        board.height = bh;
        const bctx = board.getContext('2d');
        if (!bctx) return;
        const saved = bctx.filter;
        try {
            bctx.filter = `blur(${(BLUR_RADIUS / BLUR_DOWNSCALE).toFixed(1)}px)`;
            const [iw, ih] = sourceDims(entry);
            drawFit(bctx, entry.bitmap ?? entry.img, iw, ih, bw, bh, 'cover', 'center');
        } finally {
            bctx.filter = saved;
        }
        blurCache.set(key, board);
        while (blurCache.size > 2) {
            const oldest = blurCache.keys().next().value;
            if (oldest === undefined) break;
            blurCache.delete(oldest);
        }
    }
    ctx.globalAlpha = alpha;
    ctx.drawImage(board, 0, 0, w, h);
}

/** 把当前帧画进背景 canvas（底色 → 模糊背板 → 旧图 → 新图）。
 * probe = 是否顺带做像素可读性探针（HDR 开启时）。返回是否画到了图像。 */
function render(now: number, probe: boolean): boolean {
    const canvas = ensureCanvas();
    if (!canvas) return false;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    const w = canvas.width;
    const h = canvas.height;
    let readable = true;
    let drew = false;
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    const order: Slot[] = [slots[(1 - activeSlot) as 0 | 1], slots[activeSlot]]; // 旧槽位先画
    if (fit.board) {
        let boardDrawn = false;
        for (const s of order) {
            if (s.alpha > 0.01 && s.entry && s.entry.state === 'ready') {
                drawBoard(ctx, s.entry, s.alpha, w, h);
                boardDrawn = true;
            }
        }
        if (boardDrawn) {
            ctx.globalAlpha = 1;
            ctx.fillStyle = 'rgba(0, 0, 0, 0.2)';
            ctx.fillRect(0, 0, w, h);
        }
    }
    for (const s of order) {
        if (!(s.alpha > 0.01) || !s.entry || s.entry.state !== 'ready') continue;
        const [iw, ih] = sourceDims(s.entry);
        if (!iw || !ih) continue;
        const src: CanvasImageSource = s.entry.bitmap ?? s.entry.img;
        ctx.globalAlpha = s.alpha;
        if (fit.mode === 'tile') drawTiled(ctx, src, iw, ih, w, h);
        else drawFit(ctx, src, iw, ih, w, h, fit.size, fit.position);
        drew = true;
        if (probe && !probeReadable(ctx, s.entry.url)) readable = false;
    }
    ctx.globalAlpha = 1;
    stats.renders++;
    lastRenderReadable = drew ? readable : null;
    // HDR 开启且像素可读时，顺带生成 1/16 局部均值（增益的低通驱动源）
    if (probe && drew && readable) updateMeanCanvas(canvas);
    return drew;
}

/** 局部均值画布（两级 4× 抽样，避免一次 16× 双线性走样）：供 HDR 增益层
 * 做低通驱动（膝点平滑 / 大亮区限幅）——低通量必须来自真实降采样，
 * 稀疏采样估计会引入条纹状伪影 */
function updateMeanCanvas(source: HTMLCanvasElement): void {
    const mw = Math.max(2, Math.ceil(source.width / MEAN_DOWNSCALE));
    const mh = Math.max(2, Math.ceil(source.height / MEAN_DOWNSCALE));
    const sw = Math.max(2, Math.ceil(source.width / MEAN_STEP));
    const sh = Math.max(2, Math.ceil(source.height / MEAN_STEP));
    if (!meanCanvas) meanCanvas = document.createElement('canvas');
    if (!meanScratch) meanScratch = document.createElement('canvas');
    if (meanCanvas.width !== mw || meanCanvas.height !== mh) {
        meanCanvas.width = mw;
        meanCanvas.height = mh;
    }
    if (meanScratch.width !== sw || meanScratch.height !== sh) {
        meanScratch.width = sw;
        meanScratch.height = sh;
    }
    const sctx = meanScratch.getContext('2d');
    const mctx = meanCanvas.getContext('2d');
    if (!sctx || !mctx) return;
    sctx.drawImage(source, 0, 0, sw, sh);
    // 支撑域对齐参考实现（全分辨率半径 ≈ 短边/16）：模糊半径按 1/16 网格折算。
    // 否则降采样均值只反映十几像素的邻域，大亮区判定会过局部
    const blurPx = Math.max(2, Math.round(Math.min(source.width, source.height) / 256));
    const savedFilter = mctx.filter;
    try {
        mctx.filter = `blur(${blurPx}px)`;
        mctx.drawImage(meanScratch, 0, 0, mw, mh);
    } finally {
        mctx.filter = savedFilter;
    }
    setHDRCanvasAuxSource(KEY, meanCanvas);
}

function smoothstep(a: number, b: number, x: number): number {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
}

/** 画面平均提亮权重 → 强度因子（1 = 不降档）。
 * 内容自适应只体现在「乘子」上，膝点固定不动——BT.2446-B/HDRCNN 等参考实现的共识是
 * 「断点固定、乘子才是关键」；把膝点压进中间调会让亮彩色整片越过 SDR 白、三通道一起
 * 溢出成发白（实测踩过）。
 * 判据是「有多少画面在吃增益」（平均提亮权重）：吃到 8% 起轻微降档、45% 打满，
 * 最多降 30%。普通照片（权重 ~0.002）不降档，亮天/雪景/白墙等才会被压下来。 */
export function autoStrengthFactor(boostWeight: number): number {
    if (!Number.isFinite(boostWeight)) return 1;
    return 1 - BOOST_MAX_DROP * smoothstep(BOOST_WEIGHT_LO, BOOST_WEIGHT_HI, boostWeight);
}

/** 生效强度（%）：强度 × 自适应因子，下限 min(强度, 140%)——见 STRENGTH_FLOOR */
export function effectiveIntensity(intensity: number, factor: number): number {
    if (!Number.isFinite(factor) || factor <= 0) return intensity;
    return Math.max(intensity * factor, Math.min(intensity, STRENGTH_FLOOR));
}

/** 采样画面的「平均提亮权重」（128px 降采样读回；画布不可读时返回 null）。
 * 每像素取线性 max 通道过膝点斜坡 smoothstep(kneeLow, kneeHigh, m) 的值再平均，
 * 与着色器的 h 同款——这个量直接反映「多少画面正在吃增益」，也随膝点变化。 */
function sampleBoostWeight(kneeLow: number, kneeHigh: number): number | null {
    const canvas = boundCanvas;
    if (!canvas || canvas.width < 8) return null;
    if (!statsSampler) statsSampler = document.createElement('canvas');
    const w = STATS_SAMPLE_WIDTH;
    const h = Math.max(2, Math.round((w * canvas.height) / canvas.width));
    if (statsSampler.width !== w || statsSampler.height !== h) {
        statsSampler.width = w;
        statsSampler.height = h;
    }
    const ctx = statsSampler.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    try {
        ctx.drawImage(canvas, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
            let m = 0;
            for (let ch = 0; ch < 3; ch++) {
                const e = (data[i + ch] ?? 0) / 255;
                const lin = e <= 0.04045 ? e / 12.92 : Math.pow((e + 0.055) / 1.055, 2.4);
                if (lin > m) m = lin;
            }
            sum += smoothstep(kneeLow, kneeHigh, m);
            count++;
        }
        return count > 0 ? sum / count : null;
    } catch {
        return null; // 画布不可读（污染）——自适应跳过
    }
}

/** 背景画布惰性绑定（Background.vue 模板持有；缺失时自建兜底）+ 视口定尺寸 */
function ensureCanvas(): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    if (!boundCanvas || !boundCanvas.isConnected) {
        const el = document.getElementById(CANVAS_ID) as HTMLCanvasElement | null;
        if (el) {
            boundCanvas = el;
        } else {
            const container = document.getElementById(CONTAINER_ID);
            if (!container) return null;
            const created = document.createElement('canvas');
            created.id = CANVAS_ID;
            container.appendChild(created);
            boundCanvas = created;
        }
        boundCanvas.style.position = 'absolute';
        boundCanvas.style.top = '0';
        boundCanvas.style.left = '0';
        boundCanvas.style.width = '100%';
        boundCanvas.style.height = '100%';
        boundCanvas.style.pointerEvents = 'none';
        if (!resizeBound) {
            resizeBound = true;
            window.addEventListener('resize', onResize);
        }
    }
    const [w, h] = sourceSize();
    if (boundCanvas.width !== w || boundCanvas.height !== h) {
        // 改尺寸会清空画布 → 重绘
        boundCanvas.width = w;
        boundCanvas.height = h;
        blurCache.clear();
        renderDirty = true;
    }
    return boundCanvas;
}

/** store 读取快照（pinia 未就绪返回 null）。
 * 全部增益参数取背景自己的 bg_hdr_* 字段（独立于全局 HDR 设置，调背景不牵动
 * 文字/樱花/音频层）；「HDR 增强」组里的 hdr_* 只服务特效层。 */
type ConfigSnapshot = {
    mode: number;
    hdrOn: boolean;
    autoStrength: boolean;
    gainMapMode: boolean;
    bgIntensity: number;
    bgKnee: number;
    bgAreaCap: boolean;
    bgDesat: number;
    bgShoulder: boolean;
    /** 输出抖动幅度 %（0 = 关，100 = 1 个原图码值峰-峰） */
    bgDither: number;
    sig: string;
};

function readConfig(): ConfigSnapshot | null {
    try {
        const config = useConfigStore();
        return {
            mode: Number(config.wallpaper_mode ?? 1),
            // 背景 HDR 有自己的开关（bg_hdr_enabled）：「HDR 增强」组的总闸只管
            // 文字/特效层，两者互不影响
            hdrOn: config.bg_hdr_enabled === true,
            autoStrength: config.bg_hdr_auto_strength !== false,
            gainMapMode: config.bg_hdr_gain_mode !== 'uniform',
            bgIntensity:
                typeof config.bg_hdr_intensity === 'number' ? config.bg_hdr_intensity : 150,
            bgKnee: typeof config.bg_hdr_knee === 'number' ? config.bg_hdr_knee : 80,
            bgAreaCap: config.bg_hdr_area_cap !== false,
            bgDesat: typeof config.bg_hdr_desat === 'number' ? config.bg_hdr_desat : 25,
            bgShoulder: config.bg_hdr_shoulder !== false,
            bgDither: typeof config.bg_hdr_dither === 'number' ? config.bg_hdr_dither : 100,
            sig: [
                config.bg_hdr_enabled,
                config.bg_hdr_gain_mode,
                config.bg_hdr_area_cap,
                config.bg_hdr_desat,
                config.bg_hdr_shoulder,
                config.bg_hdr_intensity,
                config.bg_hdr_knee,
                config.bg_hdr_auto_strength,
                config.bg_hdr_dither,
            ].join(','),
        };
    } catch {
        return null; // pinia 未就绪
    }
}

/** HDR 增益层的维持（激活/拆除/参数/上传）。
 *
 * ⚠️ 每轮都要调用，不能只在「发生了渲染」时调用：静止壁纸下没有新渲染，而
 * HDR 开关、算法参数、可读性判定都可能在这一轮变化——早先把它关在
 * `if (renderDirty)` 分支里，实测两个后果：
 * 1) 开着 HDR 打开壁纸（静止）→ 背景层永不激活（dev 预览 uploads 恒为 0）；
 * 2) 关掉 HDR → 拆除代码不跑，旧显示画布留在源画布上方、源画布还是
 *    visibility:hidden → 画面卡在最后一帧 HDR，既不回退 SDR 也不随换图刷新。
 *
 * contentChanged = 本轮是否重绘了源内容：false 时给 tick 传 dirty=false，
 * 静态源不重传纹理（跳帧优化），但参数变化仍由 tick 内部的 uniform 比对触发。
 * fadeActive 用于上传限频。 */
function hdrOps(
    now: number,
    fadeActive: boolean,
    config: ConfigSnapshot,
    contentChanged: boolean
): void {
    const hdrWanted = config.hdrOn && IMAGE_MODES.has(config.mode);
    const allowed = hdrWanted && contentDrawn && lastRenderReadable === true;
    if (!allowed) {
        if (isHDRCanvasActive(KEY)) removeHDRCanvas(KEY);
        return;
    }
    if (!isHDRCanvasActive(KEY)) {
        if (now - lastActivateAt >= activateBackoff) {
            lastActivateAt = now;
            const canvas = ensureCanvas();
            if (!canvas) return;
            // ownEnableGate：本层由 bg_hdr_enabled 门控——不受 HDR 总闸影响，
            // 总闸关闭时的 removeAllHDRCanvasLayers 也不会把它拆掉
            void ensureHDRCanvas(KEY, canvas, { ownEnableGate: true }).then(
                ok => {
                    if (ok) {
                        activateBackoff = ACTIVATE_BACKOFF_MIN;
                        hdrNeedsTick = true; // 激活后强制首帧上传（纹理刚建，内容还没拷过）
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
        return;
    }
    const min = fadeActive ? FADE_TICK_MIN : 0;
    if (now - lastTickAt >= min) {
        lastTickAt = now;
        stats.ticks++;
        tickHDRCanvas(KEY, contentChanged || hdrNeedsTick);
        hdrNeedsTick = false;
        strengthOps(now, config, fadeActive);
    }
}

/** 把面板参数（含自适应因子）下发给 HDR 层；值没变则跳过（避免每秒重算 uniform） */
function pushLayerParams(config: ConfigSnapshot): void {
    const intensity = config.autoStrength
        ? effectiveIntensity(config.bgIntensity, strengthFactor)
        : config.bgIntensity;
    const prev = pushedParams;
    if (
        prev &&
        prev.intensity === intensity &&
        prev.knee === config.bgKnee &&
        prev.areaCap === config.bgAreaCap &&
        prev.desat === config.bgDesat &&
        prev.shoulder === config.bgShoulder &&
        prev.dither === config.bgDither &&
        prev.autoFactor === strengthFactor
    ) {
        return;
    }
    // 七项全部来自背景专属字段：背景 HDR 与「HDR 增强」组的特效层参数互不影响
    pushedParams = {
        intensity,
        knee: config.bgKnee,
        areaCap: config.bgAreaCap,
        desat: config.bgDesat,
        shoulder: config.bgShoulder,
        dither: config.bgDither,
        autoFactor: strengthFactor,
    };
    setHDRCanvasParams(KEY, {
        intensity,
        knee: config.bgKnee,
        gainMapMode: config.gainMapMode,
        areaCap: config.bgAreaCap,
        desat: config.bgDesat,
        shoulder: config.bgShoulder,
        dither: config.bgDither,
        autoFactor: strengthFactor,
    });
}

/** 自适应强度维护（关闭时因子回到 1）。过渡期间不采样：合成结果是两张图的
 * 混合，权重不能代表任何一张。膝点不受此影响——固定由面板决定。 */
function strengthOps(now: number, config: ConfigSnapshot, fadeActive: boolean): void {
    if (!config.autoStrength || !config.gainMapMode) {
        if (strengthFactor !== 1) {
            strengthFactor = 1;
            stats.boostWeight = null;
            stats.strengthFactor = 1;
            pushLayerParams(config);
        }
        return;
    }
    if (fadeActive) {
        lastStatsSampleAt = -Infinity; // 过渡一结束立刻按稳定的新图采样
        return;
    }
    if (now - lastStatsSampleAt < STATS_SAMPLE_INTERVAL) return;
    lastStatsSampleAt = now;
    // 膝点斜坡与 uniformArray 同款换算（50-95%，终点 +0.2）
    const kneeLow = Math.min(0.95, Math.max(0.5, config.bgKnee / 100));
    const weight = sampleBoostWeight(kneeLow, Math.min(1, kneeLow + 0.2));
    if (weight === null) return;
    const factor = autoStrengthFactor(weight);
    stats.boostWeight = weight;
    stats.strengthFactor = factor;
    if (Math.abs(factor - strengthFactor) > 1e-3) {
        strengthFactor = factor;
        pushLayerParams(config);
    }
}

/** 启动已就绪的挂起过渡（setBackgroundUrl 时图片未解码完的收尾） */
function maybeStartPendingFade(now: number): void {
    const url = pendingUrl;
    if (!url) return;
    const entry = loadImage(url);
    if (entry.state !== 'ready') return;
    pendingUrl = null;
    startFade(entry, now);
}

function startFade(entry: ImgEntry, now: number): void {
    const from = activeSlot;
    activeSlot = (1 - activeSlot) as 0 | 1;
    slots[activeSlot] = { entry, alpha: 0 };
    fade = { from, start: now, dur: curve.duration, ease: curve.ease };
    transitioning = true;
    notifyImageListeners(entry.url);
    loop.wake(0);
}

/** 过渡完成：释放旧槽位（位图仍在缓存）、写 stable URL */
function finishFade(): void {
    if (!fade) return;
    slots[fade.from] = { entry: null, alpha: 0 };
    fade = null;
    transitioning = false;
    const entry = slots[activeSlot].entry;
    setStableUrl(entry ? entry.url : null);
}

/** dev 构建专属诊断快照（build-dev 注入 #__dev_status；dist 无此元素） */
function exposeStats(): void {
    if (typeof document === 'undefined' || !document.getElementById('__dev_status')) return;
    (window as unknown as { __bgHdrStats?: typeof stats }).__bgHdrStats = stats;
    statsExposed = true;
}

/** 视口变化：重绘（模糊背板缓存按新尺寸自动失效） */
function onResize(): void {
    invalidate();
}

/** 每帧：挂起过渡 → 淡入淡出推进 → 脏重绘；返回下一轮延迟（0 = 逐帧） */
function frame(): number {
    stats.frames++;
    const config = readConfig();
    if (!config) return IDLE_DELAY;
    if (!IMAGE_MODES.has(config.mode)) {
        if (isHDRCanvasActive(KEY)) removeHDRCanvas(KEY);
        return IDLE_DELAY; // 无图模式：不渲染不激活，慢轮询等切回
    }
    const now = performance.now();
    // HDR 参数 / 开关变化（静止背景也要即时响应）
    if (config.sig !== lastSig) {
        lastSig = config.sig;
        lastStatsSampleAt = -Infinity; // 参数变了重新评估自适应强度
        // 背景专属参数：强度/膝点/抖动独立于全局 HDR 设置（层未激活时登记，激活即生效）
        pushLayerParams(config);
        if (contentDrawn) renderDirty = true;
    }
    if (!statsExposed) exposeStats();
    if (pendingUrl) maybeStartPendingFade(now);
    if (fade) {
        const t = (now - fade.start) / fade.dur;
        const tt = t >= 1 ? 1 : t <= 0 ? 0 : t;
        const e = fade.ease(tt);
        slots[fade.from].alpha = 1 - e;
        slots[activeSlot].alpha = e;
        if (tt >= 1) finishFade();
        contentDrawn = render(now, config.hdrOn);
        // 完成帧用 min=0：终态（alpha 精确到位）必须上传，不吃过渡期限频
        hdrOps(now, fade !== null, config, true);
        return fade ? 0 : IDLE_DELAY; // 过渡未完 → 下一帧继续
    }
    if (renderDirty) {
        renderDirty = false;
        contentDrawn = render(now, config.hdrOn);
        hdrOps(now, false, config, true);
    } else {
        // 静止背景：内容没变也要维护 HDR 层（开关 / 参数 / 可读性判定），
        // 只是不重传纹理（dirty=false 走 canvasHDR 的静态跳帧）
        hdrOps(now, false, config, false);
    }
    return IDLE_DELAY;
}

const loop = createMirrorLoop({
    onTick: () => {
        try {
            return frame();
        } catch {
            return IDLE_DELAY; // 单帧异常不终止循环
        }
    },
});

// 模块加载即启动循环（bundle.ts 聚合 import；无 DOM 的测试环境 frame 会安全空转）
if (typeof document !== 'undefined') {
    loop.start();
}

/** 停止循环并拆除显示层（测试 / 卸载用） */
export function stopBackgroundRenderer(): void {
    loop.stop();
    removeHDRCanvas(KEY);
}

/**
 * 把图片设为背景（等价旧 transitionBackground）。
 * - 同图重复请求 no-op；过渡中的新请求把旧过渡瞬间推到终态再淡入新图
 *   （旧实现直接丢弃请求，快速轮换的图源会丢帧）；
 * - 图片未解码完时挂起，就绪后自动开始过渡（旧 CSS 方案在解码期间会闪黑）。
 */
export function setBackgroundUrl(url: string, opts?: { immediate?: boolean }): void {
    if (!url || url === 'null' || url === 'undefined') return;
    if (pendingUrl === url) return;
    const activeEntry = slots[activeSlot].entry;
    if (activeEntry && activeEntry.url === url && (opts?.immediate !== true || !fade)) return;
    // 打断进行中的过渡：旧过渡瞬间推到终态（新图淡入照常）
    if (fade) {
        slots[fade.from] = { entry: null, alpha: 0 };
        slots[activeSlot].alpha = 1;
        fade = null;
    }
    const entry = loadImage(url);
    if (opts?.immediate) {
        // 首帧直接就位（无过渡）：旧槽清空
        slots[1 - activeSlot] = { entry: null, alpha: 0 };
        slots[activeSlot] = { entry, alpha: 1 };
        pendingUrl = null;
        transitioning = false;
        renderDirty = true;
        notifyImageListeners(url);
        setStableUrl(url);
        invalidate();
        return;
    }
    if (entry.state === 'ready') {
        startFade(entry, performance.now());
    } else {
        // 解码中/失败重试中：挂起，就绪后由 maybeStartPendingFade 启动过渡
        pendingUrl = url;
        loop.wake(0);
    }
}

/** 过渡是否进行中（RGB 取色用：过渡期间不切取色源） */
export function isTransitioning(): boolean {
    return transitioning;
}

/** 当前显示（或过渡目标）图片 URL；无内容为 null（天气折射源初始化用） */
export function getBackgroundImageUrl(): string | null {
    return slots[activeSlot].entry ? slots[activeSlot].entry!.url : null;
}

/** 订阅背景图变化（过渡开始时触发；天气折射源用）。返回退订函数。 */
export function onBackgroundImageChange(listener: (url: string) => void): () => void {
    imageListeners.add(listener);
    return () => imageListeners.delete(listener);
}

function notifyImageListeners(url: string): void {
    for (const listener of imageListeners) {
        try {
            listener(url);
        } catch (e) {
            debugLogger.warn('[renderer] 背景图监听器异常', e);
        }
    }
}

/** 背景容器显隐（视频模式隐藏整个背景；sources/index.ts 用） */
export function showBackgroundContainer(show: boolean): void {
    if (typeof document === 'undefined') return;
    const container = document.getElementById(CONTAINER_ID);
    if (container) container.style.display = show ? 'block' : 'none';
}

/** 背景容器是否就绪（shouldShow 的重试门禁） */
export function isBackgroundReady(): boolean {
    if (typeof document === 'undefined') return false;
    return Boolean(document.getElementById(CONTAINER_ID));
}

/** transition_mode 配置 → 过渡曲线（styles.TransitionSwith 委托到这里） */
export function setTransitionCurve(
    mode: number | undefined,
    choose0: number | undefined,
    choose1: number | undefined,
    custom: string | undefined
): void {
    curve = resolveTransitionCurve(mode, choose0, choose1, custom);
}

/** bg_style 配置 → Fit 绘制规格（styles.applyBackgroundStyle 委托到这里）。
 * 背板开关沿用旧 CSS 语义：contain/center/free 显示模糊背板。 */
export function setFitFromConfig(
    bgStyle: number | undefined,
    bgs: string | undefined,
    bgx: string | undefined,
    bgy: string | undefined
): void {
    const size = cleanToken(bgs) || '100% 100%';
    const position = `${cleanToken(bgx) || 'center'} ${cleanToken(bgy) || 'center'}`;
    switch (bgStyle) {
        case 2:
            fit = { mode: 'stretch', board: false, size: '100% 100%', position: 'center' };
            break;
        case 3:
            fit = { mode: 'contain', board: true, size: 'contain', position: 'center' };
            break;
        case 4:
            fit = { mode: 'tile', board: false, size: 'contain', position: 'center' };
            break;
        case 5:
            fit = { mode: 'center', board: true, size: 'auto', position: 'center' };
            break;
        case 6:
            fit = { mode: 'free', board: true, size, position };
            break;
        default:
            fit = { mode: 'cover', board: false, size: 'cover', position: 'center' };
    }
    invalidate();
}
