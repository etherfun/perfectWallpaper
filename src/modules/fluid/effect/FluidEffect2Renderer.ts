/**
 * 流体效果渲染器
 *
 * 单一职责：基于 SVG feTurbulence + feDisplacementMap 滤镜和 2x2 canvas 网格，
 * 把源图片绘制成有流体变形视觉的画面。状态机协调由 `FluidEffect` 处理。
 *
 * 叶子逻辑（SVG 滤镜、画布网格布局、图片切片绘制）已抽到独立模块，
 * 本类只负责持有状态并把这些能力串起来。
 */

import { debugLogger } from '@/utils/logger';

import type { FluidEffectOptions } from '../types';
import { DEFAULT_FLUID_EFFECT_OPTIONS } from '../types';
import {
    type CanvasGrid,
    createCanvasGrid,
    layoutCanvasGrid,
    randomizeCanvasOffsets,
    unmountCanvasGrid,
} from './canvasLayout';
import { drawImageToCanvasGrid, loadImageFromUrl } from './imageSource';
import {
    type BakedNoiseTexture,
    bakeNoiseTexture,
    computeNoiseTextureSize,
} from './noiseTexture';
import { setAnimationPlayState } from './playbackState';
import { type RotationDriver,startFluidRotationDriver } from './rotationDriver';
import {
    applyFilterGeometry,
    computeFilterRegion,
    mountSvgFilter,
    type SvgFilterBundle,
    unmountSvgFilter,
} from './svgFilter';

/**
 * 渲染器类 - 创建基于 SVG 滤镜和 Canvas 的流体变形效果
 */
export class FluidEffect2Renderer {
    container: HTMLElement;
    options: Required<FluidEffectOptions>;

    private grid: CanvasGrid | null = null;
    private svg: SVGElement | null = null;
    private feTurbulence: SVGFETurbulenceElement | null = null;
    private feDisplacementMap: SVGFEDisplacementMapElement | null = null;
    private isRunning = false;
    private currentImage: HTMLImageElement | null = null;
    private playState = true;
    private _currentImageUrl: string = '';
    private _lastDisplaySize = 0;
    private _lastDpr = 1;
    private _cachedBlur: number = -1;
    private _cachedFreq: number = -1;
    private _cachedOctaves: number = -1;
    private _cachedScale: number = -1;
    private resizeHandler: (() => void) | null = null;
    private _resizeRafId: number | null = null;
    /** 滤镜节点集合（feImage 烘焙路径 / feTurbulence 降级路径） */
    private _bundle: SvgFilterBundle | null = null;
    /** 最近一次测得的容器尺寸，filter region 与噪声烘焙的基准 */
    private _containerWidth = 0;
    private _containerHeight = 0;
    /** JS 旋转驱动（替代 CSS 动画，30fps 节流滤镜输入变化） */
    private _rotationDriver: RotationDriver | null = null;
    /** setPlayState 的内存标志（当前无外部调用方，暂停主走 body.paused 轮询） */
    private _playStatePlaying = true;

    constructor(container: HTMLElement, options: FluidEffectOptions = {}) {
        this.container = container;
        const d = DEFAULT_FLUID_EFFECT_OPTIONS;
        this.options = {
            resolution: options.resolution ?? d.resolution,
            blurAmount: options.blurAmount ?? d.blurAmount,
            displacementScale: options.displacementScale ?? d.displacementScale,
            turbulenceSeed: options.turbulenceSeed ?? (Math.random() * 1000 | 0),
            turbulenceFrequency: options.turbulenceFrequency ?? d.turbulenceFrequency,
            turbulenceOctaves: options.turbulenceOctaves ?? d.turbulenceOctaves,
            canvasDisplacementAmplitude:
                options.canvasDisplacementAmplitude ?? d.canvasDisplacementAmplitude,
            fullscreen: options.fullscreen ?? d.fullscreen,
        };
        this._cachedBlur = this.options.blurAmount;
        this._cachedFreq = this.options.turbulenceFrequency;
        this._cachedOctaves = this.options.turbulenceOctaves;
        this._cachedScale = this.options.displacementScale;
        this.init();
    }

    private init(): void {
        debugLogger.info('[FluidEffect2] 流体效果初始化中...');
        try {
            // 先测容器尺寸：filter region 与噪声烘焙的覆盖范围都以此为准。
            // 容器尚未布局时 rect 为 0，region 计算退化为 10% 封顶，onResize 修正。
            const rect = this.container.getBoundingClientRect();
            this._containerWidth = rect.width;
            this._containerHeight = rect.height;

            // 噪声场烘焙：静态纹理替代每帧的 feTurbulence 程序化计算；
            // 烘焙失败（无 2D 上下文等）自动降级回在线计算路径
            const bundle = mountSvgFilter(this.options, {
                width: this._containerWidth,
                height: this._containerHeight,
                noise: this.bakeNoise(this._containerWidth, this._containerHeight),
            });
            this._bundle = bundle;
            this.svg = bundle.svg;
            this.feTurbulence = bundle.feTurbulence;
            this.feDisplacementMap = bundle.feDisplacementMap;

            this.grid = createCanvasGrid(
                this.container,
                this.options.resolution,
                this.options.canvasDisplacementAmplitude,
                this.options.fullscreen
            );

            // JS 旋转驱动：canvas 旋转是滤镜的输入，其变化频率决定滤镜链与
            // backdrop-filter 的重跑频率。30fps 节流把这两项每帧开销减半。
            // 暂停信号 = body.paused class（WE 暂停时由 player_control 切换）
            this._rotationDriver = startFluidRotationDriver(
                this.grid.rect,
                this.grid.canvases,
                () => !this._playStatePlaying || document.body.classList.contains('paused')
            );

            // resize 事件用 rAF 合并：拖拽窗口时一帧只处理一次，
            // 与 canvasLayout.ts 注释的"上层已防抖"语义保持一致
            this.resizeHandler = () => {
                if (this._resizeRafId !== null) return;
                this._resizeRafId = requestAnimationFrame(() => {
                    this._resizeRafId = null;
                    this.onResize();
                });
            };
            window.addEventListener('resize', this.resizeHandler);
            this.onResize();
            debugLogger.info(
                `[FluidEffect2] 流体效果初始化完成（噪声${
                    bundle.feImage ? '烘焙纹理' : '在线计算（降级）'
                }）`
            );
        } catch (error) {
            debugLogger.error('FluidEffect2 初始化出错', { error });
        }
    }

    /** 按当前参数烘焙噪声纹理；失败返回 null（调用方降级） */
    private bakeNoise(width: number, height: number): BakedNoiseTexture | null {
        const region = computeFilterRegion(width, height, this.options.displacementScale);
        const coverageW = Math.max(1, region.px.width);
        const coverageH = Math.max(1, region.px.height);
        return bakeNoiseTexture({
            coverageWidth: coverageW,
            coverageHeight: coverageH,
            textureSize: computeNoiseTextureSize(
                Math.max(coverageW, coverageH),
                this.options.turbulenceFrequency,
                this.options.turbulenceOctaves
            ),
            baseFrequency: this.options.turbulenceFrequency,
            octaves: this.options.turbulenceOctaves,
            seed: this.options.turbulenceSeed,
        });
    }

    /**
     * 参数/尺寸变化后重烘焙噪声并同步 feImage（模块内缓存会跳过未变的组合）。
     * reseed=true 时随机换 seed（换图时刷新噪声场）。
     * 降级路径下仅同步 feTurbulence 的 seed。
     */
    private refreshNoise(reseed: boolean): void {
        const bundle = this._bundle;
        if (!bundle) return;
        if (reseed) {
            this.options.turbulenceSeed = (Math.random() * 1000) | 0;
        }
        if (bundle.feImage) {
            const baked = this.bakeNoise(this._containerWidth, this._containerHeight);
            if (baked) {
                applyFilterGeometry(
                    bundle,
                    this._containerWidth,
                    this._containerHeight,
                    this.options.displacementScale,
                    baked.url
                );
            }
            return;
        }
        if (reseed) {
            this.feTurbulence?.setAttribute('seed', String(this.options.turbulenceSeed));
        }
    }

    private onResize(): void {
        if (!this.grid) return;

        // 容器尺寸变化 → filter region 与噪声覆盖范围同步（烘焙 key 变化时重烘）。
        // 放在 displaySize 早退之前：宽/高变化但 max 边未变时画布布局不动，
        // 噪声 region 仍需跟随。
        const rect = this.container.getBoundingClientRect();
        if (rect.width !== this._containerWidth || rect.height !== this._containerHeight) {
            this._containerWidth = rect.width;
            this._containerHeight = rect.height;
            this.refreshNoise(false);
        }

        const { displaySize, dpr } = layoutCanvasGrid(
            this.grid,
            this.container,
            this.options.blurAmount
        );
        // 尺寸未变化则跳过重绘，避免多余的 drawImage 切片与 blur 滤镜写入
        if (displaySize === this._lastDisplaySize && dpr === this._lastDpr) return;
        this._lastDisplaySize = displaySize;
        this._lastDpr = dpr;

        // 仅在已有图像时触发切片重绘，避免首次 layout 的空图像 draw
        if (this.currentImage?.complete) {
            this.setSourceFromImage(this.currentImage);
        }
    }

    setSourceFromImage(image: HTMLImageElement): void {
        if (!this.grid) return;

        if (!image || !image.complete) {
            debugLogger.warn('setSourceFromImage: 图像无效或未加载完成', {
                image: image ? 'exists' : 'null',
                complete: image ? image.complete : 'N/A',
            });
            return;
        }

        const imageUrl = image.src || image.currentSrc || '';
        // 同 URL 且已有缓存尺寸则直接跳过 — onResize 已保证 displaySize 一致，无需再读 canvas.width
        if (imageUrl === this._currentImageUrl && this._currentImageUrl !== '') {
            return;
        }

        this.currentImage = image;
        this._currentImageUrl = imageUrl;

        drawImageToCanvasGrid(this.grid.contexts, this.grid.canvases, image, this._lastDisplaySize);

        // 换图时随机刷新噪声场（烘焙路径重烘焙；降级路径在 refreshNoise 内 set seed）
        this.refreshNoise(true);
    }

    setSourceFromUrl(url: string): void {
        loadImageFromUrl(url, image => this.setSourceFromImage(image));
    }

    setDisplacementScale(scale: number): void {
        if (!this.feDisplacementMap) return;
        if (scale === this._cachedScale) return;
        // 缓存 + 直接写入，避免 parseFloat + 插值带来的额外样式抖动
        this._cachedScale = scale;
        this.options.displacementScale = scale;
        this.feDisplacementMap.setAttribute('scale', String(scale));
        // region 随位移量收紧/放宽；噪声覆盖范围变化触发重烘焙
        if (this._bundle) {
            applyFilterGeometry(
                this._bundle,
                this._containerWidth,
                this._containerHeight,
                scale,
                null
            );
            this.refreshNoise(false);
        }
    }

    start(): void {
        if (this.isRunning) {
            debugLogger.warn('FluidEffect2 已经运行中，跳过启动');
            return;
        }
        this.isRunning = true;
        debugLogger.info('[FluidEffect2] 流体效果已启动');
    }

    stop(): void {
        if (!this.isRunning) {
            debugLogger.warn('FluidEffect2 已经停止，无需再次停止');
            return;
        }
        this.isRunning = false;
        debugLogger.info('[FluidEffect2] 流体效果已停止');
    }

    setPlayState(playing: boolean): void {
        if (this.playState === playing) return;
        this.playState = playing;
        this._playStatePlaying = playing;
        if (this.grid) {
            setAnimationPlayState(this.grid.rect, this.grid.canvases, playing);
        }
    }

    updateOptions(newOptions: Partial<FluidEffectOptions>): void {
        if (!this.grid) return;

        // 逐项对比写入，避免 {...spread} 分配与无变化时的多余 DOM 操作
        if (newOptions.blurAmount !== undefined && newOptions.blurAmount !== this._cachedBlur) {
            const v = newOptions.blurAmount;
            this._cachedBlur = v;
            this.options.blurAmount = v;
            const filter = `blur(${v}px)`;
            const ctxs = this.grid.contexts;
            for (let i = 0; i < ctxs.length; i++) ctxs[i]!.filter = filter;
            if (v === 0) {
                const canvases = this.grid.canvases;
                for (let i = 0; i < canvases.length; i++) canvases[i]!.style.filter = '';
            }
        }

        if (
            newOptions.turbulenceFrequency !== undefined &&
            newOptions.turbulenceFrequency !== this._cachedFreq
        ) {
            const v = newOptions.turbulenceFrequency;
            this._cachedFreq = v;
            this.options.turbulenceFrequency = v;
            this.feTurbulence?.setAttribute('baseFrequency', String(v));
            // 频率变化 → 纹理内频率换算变化，重烘焙
            this.refreshNoise(false);
        }

        if (
            newOptions.turbulenceOctaves !== undefined &&
            newOptions.turbulenceOctaves !== this._cachedOctaves
        ) {
            const v = newOptions.turbulenceOctaves;
            this._cachedOctaves = v;
            this.options.turbulenceOctaves = v;
            this.feTurbulence?.setAttribute('numOctaves', String(v));
            // 八度变化 → 最高倍频变化，纹理尺寸与内容都变，重烘焙
            this.refreshNoise(false);
        }

        if (
            newOptions.displacementScale !== undefined &&
            newOptions.displacementScale !== this._cachedScale
        ) {
            const v = newOptions.displacementScale;
            this._cachedScale = v;
            this.options.displacementScale = v;
            this.feDisplacementMap?.setAttribute('scale', String(v));
            // region 收紧/放宽 + 噪声覆盖范围同步
            if (this._bundle) {
                applyFilterGeometry(
                    this._bundle,
                    this._containerWidth,
                    this._containerHeight,
                    v,
                    null
                );
                this.refreshNoise(false);
            }
        }

        if (newOptions.canvasDisplacementAmplitude !== undefined) {
            const amp = newOptions.canvasDisplacementAmplitude as number;
            // parseFloat 仅在可能为字符串时需要，此处已为 number，直接比较
            if (amp !== this.options.canvasDisplacementAmplitude) {
                this.options.canvasDisplacementAmplitude = amp;
                this.grid.offsets = randomizeCanvasOffsets(this.grid, amp);
                this.onResize();
            }
        }

        if (newOptions.resolution !== undefined && newOptions.resolution !== this.options.resolution) {
            const res = newOptions.resolution;
            this.options.resolution = res;
            const canvases = this.grid.canvases;
            for (let i = 0; i < canvases.length; i++) {
                canvases[i]!.width = res;
                canvases[i]!.height = res;
            }
            if (this.currentImage) {
                this.setSourceFromImage(this.currentImage);
            }
        }

        // 合并剩余未显式处理的字段（fullscreen 等低频项）；seed 变化刷新噪声场
        if (newOptions.turbulenceSeed !== undefined) {
            if (this.options.turbulenceSeed !== newOptions.turbulenceSeed) {
                this.options.turbulenceSeed = newOptions.turbulenceSeed;
                this.refreshNoise(false);
            }
        }
        if (newOptions.fullscreen !== undefined) this.options.fullscreen = newOptions.fullscreen;
    }

    destroy(): void {
        this.stop();

        this._rotationDriver?.stop();
        this._rotationDriver = null;

        if (this._resizeRafId !== null) {
            cancelAnimationFrame(this._resizeRafId);
            this._resizeRafId = null;
        }

        if (this.resizeHandler) {
            window.removeEventListener('resize', this.resizeHandler);
            this.resizeHandler = null;
        }

        if (this.grid) {
            unmountCanvasGrid(this.grid);
        }

        unmountSvgFilter(this.svg);

        this.grid = null;
        this.svg = null;
        this._bundle = null;
        this.feTurbulence = null;
        this.feDisplacementMap = null;
        this.currentImage = null;
    }
}
