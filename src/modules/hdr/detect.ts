/**
 * HDR 支持检测（HDR 分支的门控）
 *
 * 参考 https://flyhigher.top/develop/2693.html（Web HDR 教程）：
 * - 主流浏览器用媒体查询 `(dynamic-range: high)`；
 * - Safari 需叠加 `screen.colorDepth > 24`（iOS Safari ≤18 会虚假上报支持）；
 * - `dynamic-range` 与 `color-gamut` 是相互独立的能力，
 *   不要用 `(dynamic-range: high) and (color-gamut: p3)` 联合判断（教程指出的错误做法）。
 */

/** 调试器「强制视为支持」覆盖（写入后 detectHDRSupport 恒真；canvas 层门禁同样生效） */
let forceDetected = false;
export function setHDRForceDetected(force: boolean): void {
    forceDetected = force;
}

/** 当前环境是否支持 HDR 输出（每次调用实时探测，代价是一次 matchMedia 查询） */
export function detectHDRSupport(): boolean {
    if (forceDetected) return true;
    return matchHDRSupport();
}

/** 原始检测结果（忽略调试器强制覆盖）。调试器要同时展示「真实检测」与
 * 「强制视为支持」两项，detectHDRSupport 已把强制覆盖算进去，故单列一条。 */
export function detectHDRSupportRaw(): boolean {
    return matchHDRSupport();
}

function matchHDRSupport(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return false;
    }
    try {
        if (!window.matchMedia('(dynamic-range: high)').matches) return false;
        const ua = navigator.userAgent;
        const isSafariLike =
            /safari/i.test(ua) && !/chrome|chromium|crios|android|firefox|edg/i.test(ua);
        if (isSafariLike && (window.screen?.colorDepth ?? 24) <= 24) return false;
        return true;
    } catch {
        return false;
    }
}

/** 检测明细（HDR 调试器展示用） */
export interface HDRDetectionInfo {
    /** `(dynamic-range: high)` 媒体查询结果 */
    mediaQueryMatches: boolean;
    /** screen.colorDepth（Safari 判定用） */
    colorDepth: number;
    /** 是否 Safari 系 UA（需叠加 colorDepth 校验） */
    safariLike: boolean;
    userAgent: string;
}

/** 采集检测明细（调试器用；各字段独立取值，不影响 detectHDRSupport 判定） */
export function getHDRDetectionInfo(): HDRDetectionInfo {
    const info: HDRDetectionInfo = {
        mediaQueryMatches: false,
        colorDepth: 0,
        safariLike: false,
        userAgent: '',
    };
    if (typeof window === 'undefined') return info;
    info.userAgent = navigator.userAgent ?? '';
    info.safariLike =
        /safari/i.test(info.userAgent) &&
        !/chrome|chromium|crios|android|firefox|edg/i.test(info.userAgent);
    info.colorDepth = window.screen?.colorDepth ?? 0;
    try {
        info.mediaQueryMatches =
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(dynamic-range: high)').matches;
    } catch {
        info.mediaQueryMatches = false;
    }
    return info;
}

/**
 * 监听系统 HDR 开关切换（如 Windows HDR 模式热切换），变化时回调。
 * 返回解绑函数；环境不支持监听时返回 undefined。
 */
export function watchHDRSupport(onChange: (supported: boolean) => void): (() => void) | undefined {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return undefined;
    }
    let mq: MediaQueryList;
    try {
        mq = window.matchMedia('(dynamic-range: high)');
    } catch {
        return undefined;
    }
    const handler = (): void => onChange(detectHDRSupport());
    if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', handler);
        return () => mq.removeEventListener('change', handler);
    }
    // 旧版 Safari 的 legacy API
    if (typeof mq.addListener === 'function') {
        mq.addListener(handler);
        return () => mq.removeListener(handler);
    }
    return undefined;
}
