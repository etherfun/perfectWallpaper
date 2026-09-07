/**
 * SVG 流体变形滤镜的构造与挂载
 *
 * 滤镜链（烘焙路径，默认）：
 *   feImage（静态噪声纹理，由 noiseTexture.ts 一次性烘焙）
 *     → feDisplacementMap（每帧只剩纹理采样，替代程序化噪声计算）
 *
 * 降级路径（烘焙不可用的环境）：
 *   feTurbulence → feDisplacementMap（与历史实现一致）
 *
 * filter region 按位移量动态收紧：region 决定每帧滤镜处理的像素数，
 * 余量只需覆盖 displacement 的最大偏移（scale/2），小 scale 时显著省
 * 像素；上下限 2%..10%（10% 与历史固定值一致，防止极端位移裁边）。
 */

import type { FluidEffectOptions } from '../types';
import { DEFAULT_FLUID_EFFECT_OPTIONS } from '../types';
import type { BakedNoiseTexture } from './noiseTexture';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const FILTER_ID = 'fluid-filter-2';

/** region 余量上下限（objectBoundingBox 百分比） */
const REGION_MARGIN_MIN_PCT = 2;
const REGION_MARGIN_MAX_PCT = 10;

export interface SvgFilterBundle {
    svg: SVGElement;
    filter: SVGFilterElement;
    /** 降级路径的在线噪声；烘焙路径下为 null */
    feTurbulence: SVGFETurbulenceElement | null;
    feDisplacementMap: SVGFEDisplacementMapElement;
    /** 烘焙路径的静态噪声纹理；降级路径下为 null */
    feImage: SVGFEImageElement | null;
}

export interface MountSvgFilterInit {
    /** 宿主元素（容器）尺寸，用于初始 region 计算 */
    width: number;
    height: number;
    /** 已烘焙的噪声纹理；null 走 feTurbulence 降级路径 */
    noise: BakedNoiseTexture | null;
}

function resolveOptions(options: Partial<FluidEffectOptions>): Required<FluidEffectOptions> {
    return {
        resolution: options.resolution ?? DEFAULT_FLUID_EFFECT_OPTIONS.resolution,
        blurAmount: options.blurAmount ?? DEFAULT_FLUID_EFFECT_OPTIONS.blurAmount,
        displacementScale:
            options.displacementScale ?? DEFAULT_FLUID_EFFECT_OPTIONS.displacementScale,
        turbulenceSeed: options.turbulenceSeed ?? Math.floor(Math.random() * 1000),
        turbulenceFrequency:
            options.turbulenceFrequency ?? DEFAULT_FLUID_EFFECT_OPTIONS.turbulenceFrequency,
        turbulenceOctaves:
            options.turbulenceOctaves ?? DEFAULT_FLUID_EFFECT_OPTIONS.turbulenceOctaves,
        canvasDisplacementAmplitude:
            options.canvasDisplacementAmplitude ??
            DEFAULT_FLUID_EFFECT_OPTIONS.canvasDisplacementAmplitude,
        fullscreen: options.fullscreen ?? DEFAULT_FLUID_EFFECT_OPTIONS.fullscreen,
    };
}

function clamp(v: number, min: number, max: number): number {
    return v < min ? min : v > max ? max : v;
}

/**
 * 计算 filter region。
 * 返回 objectBoundingBox 百分比（写入 filter 元素）与对应的 user space
 * 像素范围（写入 feImage 几何）。
 */
export function computeFilterRegion(
    width: number,
    height: number,
    scale: number
): { xPct: number; yPct: number; widthPct: number; heightPct: number; px: { x: number; y: number; width: number; height: number } } {
    // displacement 最大偏移 = scale/2，上下各留这个余量采样 region 外的内容
    const marginXPct = clamp((scale / 2 / Math.max(1, width)) * 100, REGION_MARGIN_MIN_PCT, REGION_MARGIN_MAX_PCT);
    const marginYPct = clamp((scale / 2 / Math.max(1, height)) * 100, REGION_MARGIN_MIN_PCT, REGION_MARGIN_MAX_PCT);
    return {
        xPct: -marginXPct,
        yPct: -marginYPct,
        widthPct: 100 + marginXPct * 2,
        heightPct: 100 + marginYPct * 2,
        px: {
            x: (-marginXPct / 100) * width,
            y: (-marginYPct / 100) * height,
            width: width * (1 + (marginXPct * 2) / 100),
            height: height * (1 + (marginYPct * 2) / 100),
        },
    };
}

/**
 * 同步 filter region、feImage 几何与噪声纹理 URL。
 * scale/容器尺寸变化（onResize、滑条推送）时调用。
 */
export function applyFilterGeometry(
    bundle: SvgFilterBundle,
    width: number,
    height: number,
    scale: number,
    noiseUrl: string | null
): void {
    const region = computeFilterRegion(width, height, scale);
    bundle.filter.setAttribute('x', `${region.xPct}%`);
    bundle.filter.setAttribute('y', `${region.yPct}%`);
    bundle.filter.setAttribute('width', `${region.widthPct}%`);
    bundle.filter.setAttribute('height', `${region.heightPct}%`);

    const feImage = bundle.feImage;
    if (!feImage) return;
    feImage.setAttribute('x', String(region.px.x));
    feImage.setAttribute('y', String(region.px.y));
    feImage.setAttribute('width', String(region.px.width));
    feImage.setAttribute('height', String(region.px.height));
    if (noiseUrl !== null) {
        // href（SVG2）+ xlink:href（旧引擎）双写保险
        feImage.setAttribute('href', noiseUrl);
        feImage.setAttributeNS(XLINK_NS, 'xlink:href', noiseUrl);
    }
}

/**
 * 创建并挂载流体变形 SVG 滤镜到 `<body>` 末尾。
 * 传入已烘焙的噪声纹理走 feImage 路径；noise=null 降级为 feTurbulence
 * 在线计算（行为与历史实现一致）。
 */
export function mountSvgFilter(
    options: Partial<FluidEffectOptions>,
    init: MountSvgFilterInit
): SvgFilterBundle {
    const resolved = resolveOptions(options);

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.style.position = 'absolute';

    const filter = document.createElementNS(SVG_NS, 'filter');
    filter.setAttribute('id', FILTER_ID);
    filter.setAttribute('filterUnits', 'objectBoundingBox');
    filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
    filter.setAttribute('color-interpolation-filters', 'sRGB');

    const feDisplacementMap = document.createElementNS(SVG_NS, 'feDisplacementMap');
    feDisplacementMap.setAttribute('in', 'SourceGraphic');
    feDisplacementMap.setAttribute('scale', resolved.displacementScale.toString());

    let feTurbulence: SVGFETurbulenceElement | null = null;
    let feImage: SVGFEImageElement | null = null;

    if (init.noise) {
        feImage = document.createElementNS(SVG_NS, 'feImage');
        feImage.setAttribute('result', 'noise');
        // preserveAspectRatio=none：正方形纹理拉伸覆盖整个 filter region
        feImage.setAttribute('preserveAspectRatio', 'none');
        filter.appendChild(feImage);
        feDisplacementMap.setAttribute('in2', 'noise');
    } else {
        feTurbulence = document.createElementNS(SVG_NS, 'feTurbulence');
        feTurbulence.setAttribute('type', 'fractalNoise');
        feTurbulence.setAttribute('baseFrequency', resolved.turbulenceFrequency.toString());
        feTurbulence.setAttribute('numOctaves', resolved.turbulenceOctaves.toString());
        feTurbulence.setAttribute('seed', resolved.turbulenceSeed.toString());
        feTurbulence.setAttribute('result', 'noise');
        filter.appendChild(feTurbulence);
        feDisplacementMap.setAttribute('in2', 'noise');
    }

    filter.appendChild(feDisplacementMap);
    svg.appendChild(filter);
    document.body.appendChild(svg);

    const bundle: SvgFilterBundle = { svg, filter, feTurbulence, feDisplacementMap, feImage };
    applyFilterGeometry(
        bundle,
        init.width,
        init.height,
        resolved.displacementScale,
        init.noise?.url ?? null
    );
    return bundle;
}

/** 卸载挂载到 `<body>` 的 SVG 滤镜节点 */
export function unmountSvgFilter(svg: SVGElement | null): void {
    if (svg?.parentNode) {
        svg.parentNode.removeChild(svg);
    }
}
