/**
 * 背景图转存（远程图 → 页内 Blob ObjectURL）
 *
 * 远程图源的地址常常是一次性/防直链的：uuid 路径、签名会过期、同一地址二次请求
 * 可能 403 或返回另一张图。而同一张图在页面里会被多处使用——CSS 背景、背景 HDR
 * 镜像、RGB 取色——各自 new Image() 就是对原始地址的又一次请求。
 *
 * 这里在图片加载完成后把它 fetch 成 Blob 转成 ObjectURL（blob: 同源、字节常驻
 * 内存），之后所有使用方都读这一份：
 * - 对原始地址只有源加载器那一次请求，防直链站不会再拿到另一张图/404；
 * - blob: 同源 ⇒ 画布像素可读 ⇒ 背景 HDR 对这些远程源从「规范上读不到」变为可用；
 * - 原始 URL 语义（图片信息、本地播放列表游标 runtime.photo.currentImg）不变。
 *
 * fetch 用 cache:'force-cache'：源加载器的 Image 刚下载过同一地址，通常直接命中
 * HTTP 缓存，转存近乎零成本。拿不到（no-store / 跨域拒绝 / 网络失败）就原样返回
 * 原始 URL，行为退化为现状。同源与 file:/blob:/data: 地址没有防直链问题，直接透传。
 */

/** 转存缓存：原始 URL → blob URL（Map 迭代按插入序，队尾为新，实现 LRU） */
const cache = new Map<string, string>();
/** 进行中的转存（并发调用共享同一次 fetch） */
const inflight = new Map<string, Promise<string>>();
/** 淘汰后挂起的回收定时器（blobUrl → timer；blobUrl 唯一对应一次回收） */
const revokeTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** 缓存上限：轮播场景同一批图反复出现，留几份避免重复转存 */
const CACHE_MAX = 6;
/** 淘汰后延迟回收：交叉淡出的旧层可能还在显示这个 blob URL（过渡 1s，留足余量） */
const REVOKE_DELAY_MS = 60_000;

function isCrossOriginHttp(url: string): boolean {
    try {
        const u = new URL(url, location.href);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
        return u.origin !== location.origin;
    } catch {
        return false;
    }
}

/** 该地址重新被使用：挪到队尾（LRU 续命）。缓存命中的 blob 不会有挂起的回收
 * ——挂起回收只在淘汰时创建、且以 blobUrl 为键，与缓存条目一一对应。 */
function touch(url: string, blobUrl: string): void {
    cache.delete(url);
    cache.set(url, blobUrl);
}

/** 淘汰最旧的转存项；blob URL 延迟回收，给还在显示的旧层留缓冲 */
function trim(keepUrl: string): void {
    while (cache.size > CACHE_MAX) {
        let evicted: { url: string; blobUrl: string } | null = null;
        for (const [url, blobUrl] of cache) {
            if (url === keepUrl) continue;
            evicted = { url, blobUrl };
            break;
        }
        if (!evicted) break;
        const { url, blobUrl } = evicted;
        cache.delete(url);
        revokeTimers.set(
            blobUrl,
            setTimeout(() => {
                revokeTimers.delete(blobUrl);
                URL.revokeObjectURL(blobUrl);
            }, REVOKE_DELAY_MS)
        );
    }
}

/** 把远程图转存为页内 blob URL；失败/无需转存时原样返回入参（永不 reject） */
export function toStableImageUrl(url: string): Promise<string> {
    if (!isCrossOriginHttp(url)) return Promise.resolve(url);
    const cached = cache.get(url);
    if (cached !== undefined) {
        touch(url, cached);
        return Promise.resolve(cached);
    }
    const running = inflight.get(url);
    if (running) return running;
    const stored: Promise<string> = fetch(url, { cache: 'force-cache' })
        .then(res => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.blob();
        })
        .then(blob => {
            const blobUrl = URL.createObjectURL(blob);
            cache.set(url, blobUrl);
            trim(url);
            return blobUrl;
        })
        .catch(() => url)
        .finally(() => {
            inflight.delete(url);
        });
    inflight.set(url, stored);
    return stored;
}
