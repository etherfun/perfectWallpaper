/**
 * HDR 支持检测（HDR 分支的门控）
 *
 * 参考 https://flyhigher.top/develop/2693.html（Web HDR 教程）：
 * - 主流浏览器用媒体查询 `(dynamic-range: high)`；
 * - Safari 需叠加 `screen.colorDepth > 24`（iOS Safari ≤18 会虚假上报支持）；
 * - `dynamic-range` 与 `color-gamut` 是相互独立的能力，
 *   不要用 `(dynamic-range: high) and (color-gamut: p3)` 联合判断（教程指出的错误做法）。
 */

/** 当前环境是否支持 HDR 输出（每次调用实时探测，代价是一次 matchMedia 查询） */
export function detectHDRSupport(): boolean {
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
