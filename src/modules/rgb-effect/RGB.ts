/**
 * RGB 灯光效果模块
 * 将视频/图片/樱花/粒子/音频可视化效果合成为 LED 灯光数据
 */
import { useConfigStore } from '@/stores/config';
import { useRuntimeStore } from '@/stores/runtime';

import { elements } from '../../utils/elementManager';
import { debugLogger } from '../../utils/logger';
import { getStableUrl } from '../slide/imageApi';
import { backgroundLayers } from '../slide/types';

function cfg() {
    return useConfigStore();
}
function rt() {
    return useRuntimeStore();
}

// 单条定时链管理
/** RGB 刷新调度用的 setTimeout id（非 rAF；历史命名误导过维护者） */
let currentRefreshTimerId: number | null = null;
let lastRafVideoMode: boolean | null = null;

// 背景图跨帧缓存
let globalCachedSrc: string | null = null;
let globalCachedImg: HTMLImageElement | null = null;

// 复用编码缓冲
const ENCODED_CHANNEL_COUNT = 100 * 20 * 3;
const _rgbColorArray: number[] = new Array(ENCODED_CHANNEL_COUNT);
// 分块编码缓冲：避免把 6000 个参数一次性塞给 fromCharCode.apply
const ENCODE_CHUNK = 1024;
const _rgbChunkBuf: number[] = new Array(ENCODE_CHUNK);
let _rgbCanvasCtx: CanvasRenderingContext2D | null | undefined;

// 整数色相的 hsl 字符串缓存（彩虹模式避免每帧 128 条字符串分配）
const _hslCache: string[] = new Array(360);
function hslFill(hue: number): string {
    const h = ((Math.round(hue) % 360) + 360) % 360;
    return (_hslCache[h] ??= `hsl(${h}, 100%, 50%)`);
}

// 静态帧检测：内容未变化时跳过 LED 重编码（null = 上一帧是动态帧）
let lastStaticKey: string | null = null;

/** 页面恢复可见时恢复 RGB 定时链（由 RgbEffect.vue 的生命周期监听调用） */
export function resumeRGB(): void {
    if (document.visibilityState === 'visible' && cfg().rgb_show) {
        debugLogger.log('RGB: visibility restored, resuming RAF');
        background2canvas(null, lastRafVideoMode ?? undefined);
    }
}

function getEncodedCanvasImageData(canvas: HTMLCanvasElement): string {
    if (_rgbCanvasCtx === undefined)
        _rgbCanvasCtx = canvas.getContext('2d', { willReadFrequently: true });
    const ctx = _rgbCanvasCtx;
    if (!ctx) return '';
    const imageData = ctx.getImageData(0, 0, 100, 20);
    const data = imageData.data;
    for (let d = 0, w = 0; d < data.length; d += 4, w += 3) {
        _rgbColorArray[w] = data[d] ?? 0;
        _rgbColorArray[w + 1] = data[d + 1] ?? 0;
        _rgbColorArray[w + 2] = data[d + 2] ?? 0;
    }
    // 分块转换：6000 参数一次性 apply 逼近引擎参数上限且占用大栈
    let out = '';
    for (let off = 0; off < ENCODED_CHANNEL_COUNT; off += ENCODE_CHUNK) {
        const end = Math.min(off + ENCODE_CHUNK, ENCODED_CHANNEL_COUNT);
        const n = end - off;
        for (let i = 0; i < n; i++) {
            _rgbChunkBuf[i] = _rgbColorArray[off + i] ?? 0;
        }
        // 整块直接复用缓冲，仅最后不满一块时临时切片
        out +=
            n === ENCODE_CHUNK
                ? String.fromCharCode.apply(null, _rgbChunkBuf as unknown as number[])
                : String.fromCharCode.apply(null, _rgbChunkBuf.slice(0, n) as unknown as number[]);
    }
    return out;
}

function startRGBInternal(canvas: HTMLCanvasElement): void {
    const c = cfg();
    if (!c.wallpaper_settings?.ledPlugin || !c.rgb_show) return;
    const encoded = getEncodedCanvasImageData(canvas);
    window.wpPlugins?.led?.setAllDevicesByImageData(encoded, canvas.width, canvas.height);
}

export function background2canvas(src?: string | null, videoORimages?: boolean): void {
    lastRafVideoMode = videoORimages ?? null;
    // 每次显式重绘请求都强制重编码一帧（LED 插件加载/恢复可见后需重新初始化设备颜色）
    lastStaticKey = null;

    const sakura = elements.sakura;
    const particles = document.getElementById('canvas-particles') as HTMLCanvasElement | null;
    const bg = elements.slide.RGBuse as HTMLCanvasElement | null;
    if (!bg) return;
    const rgbbg = bg.getContext('2d') as CanvasRenderingContext2D | null;
    if (!rgbbg) return;

    let time = 0;

    function drawAudioBars(ctx: CanvasRenderingContext2D): void {
        const r = rt();
        const c = cfg();
        const { audioLeft, audioRight } = r.playerInfo;
        const audiobarRGB = c.audiobar_rgb;
        if (!audiobarRGB || !(audioLeft.length || audioRight.length)) return;

        // 128 根柱 = 左声道 64 + 右声道 64（与 WE 原始布局一致）
        const barCount = audioLeft.length + audioRight.length;
        if (!barCount) return;

        const barWidth = bg!.width / barCount;
        const scaleFactor = c.aurgbhigh ?? 1;
        const rainbow = c.audiobar_rainbow_color;
        const rainbowMove = c.rainbow_move;
        const hueStep = 360 / barCount;
        const solidFill = rainbow ? '' : `rgb(${c.aurgbcolor})`;

        if (!window.smoothedAudioArray || window.smoothedAudioArray.length !== barCount) {
            window.smoothedAudioArray = new Array(barCount).fill(0);
        }
        const smoothed = window.smoothedAudioArray;
        for (let i = 0; i < barCount; i++) {
            const raw =
                i < audioLeft.length
                    ? (audioLeft[i] ?? 0)
                    : (audioRight[i - audioLeft.length] ?? 0);
            smoothed[i] = (smoothed[i] ?? 0) + (raw - (smoothed[i] ?? 0)) * 0.1;
        }

        for (let i = 0; i < barCount; i++) {
            const height = Math.min(
                bg!.height * Math.min(smoothed[i] ?? 0, 1) * scaleFactor,
                bg!.height
            );
            const x = barWidth * i;
            ctx.fillStyle = rainbow ? hslFill(i * hueStep + time) : solidFill;
            ctx.fillRect(x, bg!.height - height, barWidth, height);
        }
        if (rainbow && rainbowMove) time += c.rainbow_move_speed ?? 1;
    }

    function drawLayers(backgroundActive: boolean, videoActive: boolean): void {
        const c = cfg();
        const r = rt();
        const ctx = rgbbg as CanvasRenderingContext2D;
        const sakuraRGB = c.sakura_rgb;
        const sakurause =
            sakuraRGB &&
            sakura.width === window.screen.width &&
            sakura.height === window.screen.height;
        const opacitySaRGB = c.opacity_sa_rgb ?? 1;
        const particlesRGB = c.particles_rgb;
        const audiobarRGB = c.audiobar_rgb;
        const hasAudio = !!(r.playerInfo.audioLeft.length || r.playerInfo.audioRight.length);

        ctx.save();
        ctx.globalAlpha = opacitySaRGB;
        if (sakurause) ctx.drawImage(sakura, 0, 0, sakura.width, sakura.height, 0, 0, 100, 20);
        ctx.globalAlpha = 1;
        if (particlesRGB && particles)
            ctx.drawImage(particles, 0, 0, particles.width, particles.height, 0, 0, 100, 20);

        // 统一音频柱绘制（消除两套几乎相同的分支）
        let fillFallback = false;
        if (audiobarRGB && hasAudio) drawAudioBars(ctx);

        const hasBgImage =
            backgroundActive &&
            (c.wallpaper_mode === 3 || (globalCachedSrc && globalCachedImg?.complete));
        if (c.rgb_show && !hasBgImage && !sakurause && !particlesRGB && !hasAudio) {
            ctx.fillStyle = `hsl(${(time * 5) % 360}, 80%, 40%)`;
            ctx.fillRect(0, 0, 100, 20);
            time += 0.5;
            fillFallback = true;
        }

        ctx.restore();

        // 静态帧跳过 LED 重编码：纯背景图内容不变时无需重发设备数据
        const isDynamicFrame =
            videoActive ||
            (audiobarRGB && hasAudio) ||
            !!sakurause ||
            !!particlesRGB ||
            fillFallback;
        if (isDynamicFrame) {
            if (bg) startRGBInternal(bg);
            lastStaticKey = null;
        } else {
            // 静态键包含图片加载状态：图片从加载中变为完成时必须重编码
            const staticKey =
                backgroundActive && !videoActive
                    ? `${globalCachedSrc ?? ''}:${globalCachedImg?.complete ? 1 : 0}`
                    : '';
            if (staticKey !== lastStaticKey) {
                if (bg) startRGBInternal(bg);
                lastStaticKey = staticKey;
            }
        }

        // 修复空转：任一有效源才继续调度，避免 `|| true` 导致无源空刷新
        const shouldContinue = Boolean(
            c.wallpaper_settings?.ledPlugin &&
            !c.nextphoto &&
            !c.paused &&
            c.rgb_show &&
            (c.wallpaper_mode === 3 || backgroundActive || sakurause || particlesRGB || hasAudio)
        );
        if (shouldContinue) {
            const refresh = c.rgb_refresh;
            const refreshMs = refresh !== undefined && refresh > 0 ? refresh : 33;
            currentRefreshTimerId = window.setTimeout(drawbackground, refreshMs);
        }
    }

    function drawbackground(): void {
        const c = cfg();
        if (!c.rgb_show) return;
        const ctx = rgbbg as CanvasRenderingContext2D;

        const backgroundRGB = c.background_rgb === true;
        const isVideoMode = videoORimages === true || c.wallpaper_mode === 3;

        let resolvedSrc: string | null = null;
        if (backgroundRGB && !isVideoMode) {
            // 优先读「稳定显示」的那份（transition.ts 过渡完成后写入；远程图转存后
            // 是 blob URL）——避免对防直链的原始地址再次请求（可能 403 或换一张图）
            resolvedSrc = getStableUrl() ?? rt().photo.currentImg;
            if (
                backgroundLayers.isTransitioning &&
                globalCachedSrc &&
                resolvedSrc !== globalCachedSrc
            ) {
                resolvedSrc = globalCachedSrc;
            }
        }

        ctx.clearRect(0, 0, 100, 20);

        let videoActive = false;
        if (backgroundRGB) {
            if (isVideoMode) {
                const video = elements.myvideo;
                if (video && !video.paused && !video.ended) {
                    ctx.drawImage(video, 0, 0, 100, 20);
                    videoActive = true;
                }
            } else if (resolvedSrc) {
                if (resolvedSrc !== globalCachedSrc) {
                    globalCachedSrc = resolvedSrc;
                    globalCachedImg = new Image();
                    globalCachedImg.src = resolvedSrc;
                }
                if (globalCachedImg?.complete && globalCachedImg.naturalWidth > 0)
                    ctx.drawImage(globalCachedImg, 0, 0, 100, 20);
            }
        }

        drawLayers(backgroundRGB, videoActive);
    }

    if (currentRefreshTimerId !== null) {
        clearTimeout(currentRefreshTimerId);
        currentRefreshTimerId = null;
    }
    currentRefreshTimerId = window.setTimeout(drawbackground, 0);
}
