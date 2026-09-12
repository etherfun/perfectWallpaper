/**
 * canvas HDR 支持（实验性）
 *
 * DOM 文字 HDR 靠「元素所在层里存在 Rec2020 ICC 图」；canvas 是独立的绘制层，
 * CSS 那套无效，只能走上下文自身的色彩空间：
 *
 * - Canvas2D：`getContext('2d', { colorSpace: 'display-p3' })` —— 只扩色域
 *   （更饱和），没有亮度增益（Chrome 111+）；
 * - WebGL/WebGL2：`drawingBufferColorSpace = 'rec2100-hlg'` —— HLG 信号下
 *   0.75 以上即高亮区，配合 shader 输出可实现真 HDR 亮度（Chrome 121+ 起）。
 *
 * WE 的 CEF 版本无任何记录，两者都必须运行时探测；不支持时调用方回退 sRGB。
 *
 * ── 结论（2026-09，用户 HDR 屏目视 + 教程作者结论）：不做 canvas 迁移 ──
 * 教程（flyhigher.top/develop/2693.html「HDR 画布」节）明确：所有浏览器的
 * HDR 画布都在初级阶段，当前只有 Chrome 且需 enable-experimental-web-platform-
 * features flag 才部分可用，且存在「无法导入 HDR 纹理」等生产级阻断。WE 的 CEF
 * 版本不可控也开不了 flag，目视对比（hdr-test/canvas-hdr.html）未见 hlg 亮度差。
 * 故樱花/天气特效/音频可视化保留各自原渲染器，不迁 WebGL。
 * 本文件的探测与上下文助手保留：HDR 调试器展示支持状态，未来 CEF 落地后
 * 可按同一入口接入。
 */

export interface HDRCanvasSupport {
    /** 2D 上下文能以 display-p3 创建（只扩色域，无亮度增益） */
    canvas2dP3: boolean;
    /** WebGL 上下文能把 drawingBufferColorSpace 设为 rec2100-hlg（真 HDR 亮度） */
    webglHlg: boolean;
    /** UA 里的 Chrome 主版本号（解析失败为 null） */
    chromeVersion: number | null;
}

let cached: HDRCanvasSupport | null = null;

/** 从 UA 提取 Chrome 主版本号 */
function chromeVersionFromUA(): number | null {
    try {
        const m = /Chrome\/(\d+)/.exec(navigator.userAgent ?? '');
        return m ? Number(m[1]) : null;
    } catch {
        return null;
    }
}

/** 2D 上下文能否以 display-p3 创建 */
function detect2DP3(): boolean {
    try {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { colorSpace: 'display-p3' }) as
            | (CanvasRenderingContext2D & {
                  getContextAttributes?: () => { colorSpace?: string };
              })
            | null;
        if (!ctx) return false;
        // 无 getContextAttributes 的实现退回创建参数本身（不受支持时会被忽略，
        // 此时按不支持处理，避免误报）
        const attrs = ctx.getContextAttributes?.();
        return attrs ? attrs.colorSpace === 'display-p3' : false;
    } catch {
        return false;
    }
}

/** WebGL 上下文能否把 drawingBufferColorSpace 设为 rec2100-hlg */
function detectWebGLHLG(): boolean {
    try {
        const canvas = document.createElement('canvas');
        const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as
            | (Omit<WebGLRenderingContext, 'drawingBufferColorSpace'> & {
                  drawingBufferColorSpace?: unknown;
              })
            | null;
        if (!gl || !('drawingBufferColorSpace' in gl)) return false;
        // 属性的 TS 类型还没有 rec2100-hlg（较新的 Chrome 才支持），用 unknown 规避
        gl.drawingBufferColorSpace = 'rec2100-hlg';
        return gl.drawingBufferColorSpace === 'rec2100-hlg';
    } catch {
        return false;
    }
}

/** 探测结果（进程内缓存；canvas 能力在页面生命周期内不会变化） */
export function getHDRCanvasSupport(): HDRCanvasSupport {
    if (!cached) {
        cached = {
            canvas2dP3: detect2DP3(),
            webglHlg: detectWebGLHLG(),
            chromeVersion: chromeVersionFromUA(),
        };
    }
    return cached;
}

/**
 * 以 display-p3 创建 2D 上下文（不支持时静默回退 sRGB）。
 * 注意：colorSpace 必须在**首次**取上下文时传入——已创建过的 2D 上下文
 * 无法事后切换色彩空间，所以接入方要在第一次 getContext 前调用本函数。
 */
export function get2DContextP3(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
    if (getHDRCanvasSupport().canvas2dP3) {
        const ctx = canvas.getContext('2d', { colorSpace: 'display-p3' });
        if (ctx) return ctx;
    }
    return canvas.getContext('2d');
}

/**
 * 创建支持 rec2100-hlg 的 WebGL 上下文（不支持时回退 sRGB 参数）。
 * 返回 hdr=false 表示回退到 sRGB，调用方保持原有输出即可（无需任何 shader 改动）。
 */
export function getHDRWebGLContext(
    canvas: HTMLCanvasElement,
    attributes: Record<string, unknown> = {}
): { gl: WebGLRenderingContext | null; hdr: boolean } {
    const getContext = canvas.getContext.bind(canvas) as (
        contextId: string,
        options?: Record<string, unknown>
    ) => WebGLRenderingContext | null;

    if (getHDRCanvasSupport().webglHlg) {
        const gl = getContext('webgl2', {
            ...attributes,
            drawingBufferColorSpace: 'rec2100-hlg',
        });
        if (gl) return { gl, hdr: true };
    }
    return { gl: getContext('webgl', attributes), hdr: false };
}
