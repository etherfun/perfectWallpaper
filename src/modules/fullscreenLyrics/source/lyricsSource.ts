/**
 * Lyrics data source: WebSocket with HTTP polling fallback.
 * Owns the WS connection and the polling timer; exposes a handle to disconnect.
 *
 * 健壮性说明：WS 断开后进入 HTTP 轮询降级，同时按指数退避尝试 WS 重连
 * （恢复后自动停掉轮询）；HTTP 轮询连续失败时同样指数退避——歌词助手
 * （localhost:42954）未运行时不再固定 1s 高频空打。
 */

import { debugLogger } from '@/utils/logger';

import { HTTP_POLL_INTERVAL_MS, LYRICS_API_URL, LYRICS_HTTP_URL } from '../constants';
import type { LyricsData } from '../types';

/** WS 重连基础间隔与上限 */
const WS_RECONNECT_BASE_MS = 2000;
const WS_RECONNECT_MAX_MS = 30000;
const WS_RECONNECT_MAX_EXPONENT = 4;
/** HTTP 轮询连续失败的退避上限 */
const HTTP_POLL_MAX_BACKOFF_MS = 16000;
const HTTP_POLL_MAX_EXPONENT = 4;

/** Disposable handle returned by connectLyricsSource */
export interface LyricsSourceHandle {
    /** Stop WS + polling, release timers */
    disconnect: () => void;
}

/**
 * Connect to the lyrics WebSocket. If WS fails or disconnects, transparently
 * falls back to HTTP polling. The returned handle must be `disconnect()`-ed
 * by the caller to release resources.
 */
export function connectLyricsSource(onUpdate: (data: LyricsData) => void): LyricsSourceHandle {
    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let wsFailures = 0;

    let polling = false;
    let pollTimer: number | null = null;
    let pollFailures = 0;

    const scheduleReconnect = (): void => {
        if (disposed || reconnectTimer !== null) return;
        const delay = Math.min(
            WS_RECONNECT_BASE_MS * 2 ** Math.min(wsFailures, WS_RECONNECT_MAX_EXPONENT),
            WS_RECONNECT_MAX_MS
        );
        wsFailures++;
        reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            connect();
        }, delay);
    };

    const handleMessage = (event: MessageEvent): void => {
        try {
            const data = JSON.parse(event.data) as LyricsData;
            onUpdate(data);
        } catch (e) {
            debugLogger.error('[FullscreenLyrics] Failed to parse lyrics data', { error: e });
        }
    };

    const connect = (): void => {
        if (disposed) return;
        try {
            ws = new WebSocket(LYRICS_API_URL);
        } catch (e) {
            debugLogger.error('[FullscreenLyrics] Failed to connect to lyrics server', {
                error: e,
            });
            ws = null;
            startHTTPPolling();
            scheduleReconnect();
            return;
        }

        ws.onopen = () => {
            debugLogger.info('[FullscreenLyrics] WebSocket connected');
            wsFailures = 0;
            // WS 恢复，停掉降级轮询
            stopHTTPPolling();
        };

        ws.onmessage = handleMessage;

        ws.onclose = () => {
            if (disposed) return;
            ws = null;
            debugLogger.info('[FullscreenLyrics] WebSocket disconnected, falling back to HTTP');
            startHTTPPolling();
            scheduleReconnect();
        };

        ws.onerror = error => {
            debugLogger.error('[FullscreenLyrics] WebSocket error', { error });
            // onclose 会紧随触发并负责降级与重连调度
        };
    };

    const startHTTPPolling = (): void => {
        if (disposed || polling) return;
        polling = true;
        pollFailures = 0;
        void pollOnce();
    };

    const stopHTTPPolling = (): void => {
        polling = false;
        if (pollTimer !== null) {
            clearTimeout(pollTimer);
            pollTimer = null;
        }
    };

    const pollOnce = async (): Promise<void> => {
        let ok = false;
        try {
            const response = await fetch(LYRICS_HTTP_URL);
            if (response.ok) {
                const data = (await response.json()) as LyricsData;
                onUpdate(data);
                ok = true;
            }
        } catch (e) {
            debugLogger.info('[FullscreenLyrics] HTTP polling failed', { error: String(e) });
        }
        if (disposed || !polling) return;
        const delay = ok
            ? HTTP_POLL_INTERVAL_MS
            : Math.min(
                  HTTP_POLL_INTERVAL_MS * 2 ** Math.min(pollFailures, HTTP_POLL_MAX_EXPONENT),
                  HTTP_POLL_MAX_BACKOFF_MS
              );
        pollFailures = ok ? 0 : pollFailures + 1;
        pollTimer = window.setTimeout(() => {
            pollTimer = null;
            void pollOnce();
        }, delay);
    };

    connect();

    return {
        disconnect: () => {
            disposed = true;
            stopHTTPPolling();
            if (reconnectTimer !== null) {
                clearTimeout(reconnectTimer);
                reconnectTimer = null;
            }
            if (ws) {
                ws.onclose = null;
                ws.onerror = null;
                ws.close();
                ws = null;
            }
        },
    };
}
