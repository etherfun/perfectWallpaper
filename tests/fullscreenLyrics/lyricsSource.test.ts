// @vitest-environment jsdom
/**
 * Tests for src/modules/fullscreenLyrics/source/lyricsSource.ts
 *
 * Covers:
 *   - WS open → HTTP polling not started
 *   - WS close → HTTP fallback polling starts + WS reconnect scheduled
 *   - HTTP polling backs off exponentially on failures, resets on success
 *   - WS reconnect attempts with exponential backoff, capped
 *   - WS reconnect success stops HTTP polling
 *   - disconnect() closes the socket and stops all timers/chains
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

class MockWebSocket {
    static instances: MockWebSocket[] = [];
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    closed = false;

    constructor(public url: string) {
        MockWebSocket.instances.push(this);
    }

    close(): void {
        this.closed = true;
    }
}

const mockFetch = vi.fn();

beforeEach(() => {
    vi.useFakeTimers();
    MockWebSocket.instances = [];
    mockFetch.mockReset();
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.stubGlobal('fetch', mockFetch);
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

import { connectLyricsSource } from '@/modules/fullscreenLyrics/source/lyricsSource';

describe('connectLyricsSource', () => {
    test('creates a WebSocket immediately and does not poll while open', async () => {
        mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
        connectLyricsSource(() => {});

        expect(MockWebSocket.instances).toHaveLength(1);
        MockWebSocket.instances[0]!.onopen?.();
        await vi.advanceTimersByTimeAsync(5000);

        expect(mockFetch).not.toHaveBeenCalled();
    });

    test('WS close starts HTTP fallback and schedules a WS reconnect', async () => {
        mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
        connectLyricsSource(() => {});
        const ws = MockWebSocket.instances[0]!;
        ws.onclose?.();

        // 降级轮询立即开始
        await vi.advanceTimersByTimeAsync(0);
        expect(mockFetch).toHaveBeenCalledTimes(1);

        // WS 重连定时器（2s 基础间隔）到点后发起新连接
        await vi.advanceTimersByTimeAsync(2000);
        expect(MockWebSocket.instances).toHaveLength(2);
    });

    test('HTTP polling backs off exponentially on failures', async () => {
        mockFetch.mockRejectedValue(new TypeError('network down'));
        connectLyricsSource(() => {});
        MockWebSocket.instances[0]!.onclose?.();

        await vi.advanceTimersByTimeAsync(0); // 第 1 次（失败，下次 +1000ms）
        expect(mockFetch).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(999);
        expect(mockFetch).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1); // 第 2 次（失败，下次 +2000ms）
        expect(mockFetch).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(1999);
        expect(mockFetch).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1); // 第 3 次（失败，下次 +4000ms）
        expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    test('HTTP polling resets backoff after a success', async () => {
        mockFetch.mockRejectedValueOnce(new TypeError('down'));
        mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });

        connectLyricsSource(() => {});
        MockWebSocket.instances[0]!.onclose?.();

        await vi.advanceTimersByTimeAsync(0); // 第 1 次失败（下次 +1000ms）
        await vi.advanceTimersByTimeAsync(1000); // 第 2 次成功（下次 +1000ms）
        expect(mockFetch).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(999);
        expect(mockFetch).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    test('WS reconnect stops HTTP polling on success', async () => {
        mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
        connectLyricsSource(() => {});
        const ws1 = MockWebSocket.instances[0]!;
        ws1.onclose?.();

        await vi.advanceTimersByTimeAsync(0); // 降级轮询第 1 次
        expect(mockFetch).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(2000); // 重连
        const ws2 = MockWebSocket.instances[1]!;
        expect(ws2.url).toBe(ws1.url);
        ws2.onopen?.();

        const callsAtOpen = mockFetch.mock.calls.length;
        await vi.advanceTimersByTimeAsync(10000);
        expect(mockFetch.mock.calls.length).toBe(callsAtOpen);
    });

    test('reconnect delay is capped at 30s', async () => {
        mockFetch.mockRejectedValue(new TypeError('down'));
        connectLyricsSource(() => {});
        MockWebSocket.instances[0]!.onclose?.();

        await vi.advanceTimersByTimeAsync(0);

        // 依次重连失败：+2s、+4s、+8s、+16s（此时 wsFailures=4，下次 32s→封顶 30s）。
        // Mock WebSocket 不会自动触发 onclose，每轮手动驱动失败链。
        for (const delay of [2000, 4000, 8000, 16000]) {
            await vi.advanceTimersByTimeAsync(delay);
            MockWebSocket.instances[MockWebSocket.instances.length - 1]!.onclose?.();
        }
        expect(MockWebSocket.instances).toHaveLength(5);
        await vi.advanceTimersByTimeAsync(29999);
        expect(MockWebSocket.instances).toHaveLength(5);
        await vi.advanceTimersByTimeAsync(1);
        expect(MockWebSocket.instances).toHaveLength(6);
    });

    test('disconnect closes the socket and stops polling and reconnect timers', async () => {
        mockFetch.mockRejectedValue(new TypeError('down'));
        const handle = connectLyricsSource(() => {});
        const ws = MockWebSocket.instances[0]!;

        // socket 仍开启时断开：应调用 close
        handle.disconnect();
        expect(ws.closed).toBe(true);

        // 断开后 WS onclose 不再触发降级/重连
        ws.onclose?.();
        await vi.advanceTimersByTimeAsync(60000);

        expect(mockFetch).not.toHaveBeenCalled();
        expect(MockWebSocket.instances).toHaveLength(1);
    });

    test('onUpdate receives parsed WS messages', () => {
        const onUpdate = vi.fn();
        connectLyricsSource(onUpdate);
        const ws = MockWebSocket.instances[0]!;

        ws.onmessage?.({ data: JSON.stringify({ text: 'hello', time: 1 }) });
        expect(onUpdate).toHaveBeenCalledWith({ text: 'hello', time: 1 });

        // 非法 JSON 不抛出、不调用回调
        expect(() => ws.onmessage?.({ data: 'not-json' })).not.toThrow();
        expect(onUpdate).toHaveBeenCalledTimes(1);
    });
});
