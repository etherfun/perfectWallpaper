/**
 * 流体位移噪声纹理烘焙
 *
 * 背景：feDisplacementMap 的输入噪声场（feTurbulence）是静态的——seed/
 * baseFrequency/numOctaves 不变时输出永远相同。但滤镜挂在持续旋转的
 * canvas 网格上，SourceGraphic 每帧变化导致整个滤镜 DAG（含 turbulence
 * 的逐像素程序化噪声计算）每帧重跑，4K 下约 1200 万像素/帧。
 *
 * 这里把噪声场一次性烘焙成静态 PNG dataURL，滤镜链改为
 * feImage（纹理采样）+ feDisplacementMap，每帧成本从"每像素噪声函数
 * 计算"降为"每像素纹理采样"。
 *
 * 烘焙直接复用渲染引擎自己的 feTurbulence 实现（Canvas2D ctx.filter
 * 引用临时 SVG 滤镜），与在线计算同源，视觉零差异；无 2D 上下文或
 * ctx.filter 不生效的环境返回 null，调用方降级回 feTurbulence 在线
 * 计算路径。
 */

const BAKE_FILTER_ID = 'fluid-noise-bake-filter';
const SVG_NS = 'http://www.w3.org/2000/svg';

/** 每个最小噪声周期至少覆盖的纹素数（欠采样会让位移场过度平滑） */
const TEXELS_PER_PERIOD = 3;
const MIN_TEXTURE_SIZE = 192;
const MAX_TEXTURE_SIZE = 768;

/**
 * 计算正方形噪声纹理的边长。
 * 覆盖区域越大、频率越高、八度越多需要越多纹素；默认参数
 * （f=0.005, 4K region）落在下限 192，高频设置最多升到 768。
 */
export function computeNoiseTextureSize(
    coverage: number,
    baseFrequency: number,
    octaves: number
): number {
    // 最高倍频的频率决定最小周期
    const fMax = Math.max(baseFrequency, 1e-6) * Math.pow(2, Math.max(0, octaves - 1));
    const size = Math.ceil(coverage * fMax * TEXELS_PER_PERIOD);
    return Math.max(MIN_TEXTURE_SIZE, Math.min(MAX_TEXTURE_SIZE, size));
}

export interface BakeNoiseParams {
    /** 噪声覆盖区域（filter region）的宽高，user space 像素 */
    coverageWidth: number;
    coverageHeight: number;
    /** 正方形纹理边长 */
    textureSize: number;
    baseFrequency: number;
    octaves: number;
    seed: number;
}

export interface BakedNoiseTexture {
    url: string;
    size: number;
}

/** 上一帧烘焙结果缓存：参数指纹相同（resize 抖动/重复推送）时零开销复用 */
let lastBake: { key: string; texture: BakedNoiseTexture } | null = null;

function bakeKey(p: BakeNoiseParams): string {
    return [
        p.coverageWidth,
        p.coverageHeight,
        p.textureSize,
        p.baseFrequency,
        p.octaves,
        p.seed,
    ].join('|');
}

/**
 * 烘焙噪声纹理。返回 null 表示当前环境无法烘焙（调用方降级）。
 * 同步执行（toDataURL）；纹理 ≤768²，PNG 编码约 5-40ms，仅在
 * 参数/尺寸变化时触发，属低频操作。
 */
export function bakeNoiseTexture(params: BakeNoiseParams): BakedNoiseTexture | null {
    const key = bakeKey(params);
    if (lastBake?.key === key) return lastBake.texture;

    const canvas = document.createElement('canvas');
    canvas.width = params.textureSize;
    canvas.height = params.textureSize;

    let ctx: CanvasRenderingContext2D | null;
    try {
        ctx = canvas.getContext('2d');
    } catch {
        return null;
    }
    if (!ctx) return null;

    // 临时挂一个只含 feTurbulence 的滤镜，借用引擎自己的实现渲染噪声
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    const filter = document.createElementNS(SVG_NS, 'filter');
    filter.setAttribute('id', BAKE_FILTER_ID);
    filter.setAttribute('color-interpolation-filters', 'sRGB');
    filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
    const turbulence = document.createElementNS(SVG_NS, 'feTurbulence');
    turbulence.setAttribute('type', 'fractalNoise');
    // 屏幕频率 f 对应纹理内频率 f × S/coverage；宽高不同时 x/y 分别换算，
    // 保证 feImage 拉伸回 region 后两个方向的屏幕频率都等于用户配置值
    turbulence.setAttribute(
        'baseFrequency',
        `${(params.baseFrequency * params.textureSize) / params.coverageWidth} ${
            (params.baseFrequency * params.textureSize) / params.coverageHeight
        }`
    );
    turbulence.setAttribute('numOctaves', String(params.octaves));
    turbulence.setAttribute('seed', String(params.seed));
    filter.appendChild(turbulence);
    svg.appendChild(filter);
    document.body.appendChild(svg);

    try {
        ctx.filter = `url(#${BAKE_FILTER_ID})`;
        ctx.fillRect(0, 0, params.textureSize, params.textureSize);
        ctx.filter = 'none';

        // 特性检测：ctx.filter 被忽略时画布是均匀的默认填充色，
        // 作为位移图会让画面整体恒定偏移——必须识别并降级
        const probe = ctx.getImageData(0, 0, 8, 8).data;
        let varying = false;
        for (let i = 3; i < probe.length; i += 4) {
            if (probe[i]! !== probe[3]!) {
                varying = true;
                break;
            }
        }
        if (!varying) return null;

        const texture: BakedNoiseTexture = {
            url: canvas.toDataURL('image/png'),
            size: params.textureSize,
        };
        lastBake = { key, texture };
        return texture;
    } catch {
        return null;
    } finally {
        svg.parentNode?.removeChild(svg);
    }
}
