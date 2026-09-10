// @vitest-environment jsdom
/**
 * Tests for src/modules/systemMonitor/SystemMonitor/query.ts
 *
 * Covers:
 *   - pollDataOnce success/failure semantics (return value, failure counter,
 *     disconnect timer arming)
 *   - startPollingLoop backoff: interval doubles on consecutive failures,
 *     resets on success, caps at 30s
 *   - stopPollingLoop: cancels pending schedule and ignores in-flight fetch
 *     completion (generation guard, no zombie timer)
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mockFetchAggregate = vi.hoisted(() => vi.fn());

vi.mock('@/modules/systemMonitor/api/api', () => ({
    fetchAggregate: mockFetchAggregate,
}));

import {
    pollDataOnce,
    startPollingLoop,
    stopPollingLoop,
    type PollOwner,
} from '@/modules/systemMonitor/SystemMonitor/query';

function makeOwner(): PollOwner {
    return {
        enabled: true,
        config: {
            serverUrl: 'http://localhost:27420',
            disconnectTimeout: 10000,
            updateInterval: 1000,
        },
        hasEverConnected: false,
        lastConnectedTime: 0,
        disconnectTimer: null,
        pollInterval: null,
        consecutiveFailures: 0,
        pollGeneration: 0,
        updateDisplay: vi.fn(),
        destroy: vi.fn(),
    };
}

beforeEach(() => {
    vi.useFakeTimers();
    mockFetchAggregate.mockReset();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('pollDataOnce', () => {
    test('success returns true, resets failure count, updates display', async () => {
        const owner = makeOwner();
        owner.consecutiveFailures = 3;
        mockFetchAggregate.mockResolvedValue({ cpu: {} });

        const result = await pollDataOnce(owner);

        expect(result).toBe(true);
        expect(owner.consecutiveFailures).toBe(0);
        expect(owner.hasEverConnected).toBe(true);
        expect(owner.lastConnectedTime).toBeGreaterThan(0);
        expect(owner.updateDisplay).toHaveBeenCalledTimes(1);
    });

    test('disabled owner is a no-op returning false', async () => {
        const owner = makeOwner();
        owner.enabled = false;

        expect(await pollDataOnce(owner)).toBe(false);
        expect(mockFetchAggregate).not.toHaveBeenCalled();
    });

    test('failure returns false and increments consecutiveFailures', async () => {
        const owner = makeOwner();
        mockFetchAggregate.mockResolvedValue(null);

        expect(await pollDataOnce(owner)).toBe(false);
        expect(owner.consecutiveFailures).toBe(1);
        expect(owner.updateDisplay).not.toHaveBeenCalled();
        // 首连前失败不启动 disconnect 计时（服务器可能仍在初始化）
        expect(owner.disconnectTimer).toBeNull();
        expect(owner.destroy).not.toHaveBeenCalled();
    });

    test('failure after a previous connection arms the disconnect timer', async () => {
        const owner = makeOwner();
        owner.hasEverConnected = true;
        mockFetchAggregate.mockResolvedValue(null);

        await pollDataOnce(owner);
        expect(owner.disconnectTimer).not.toBeNull();

        vi.advanceTimersByTime(10000);
        expect(owner.destroy).toHaveBeenCalledTimes(1);
    });
});

describe('startPollingLoop backoff', () => {
    test('interval doubles on consecutive failures and resets on success', async () => {
        const owner = makeOwner();
        mockFetchAggregate.mockResolvedValue(null); // 持续失败

        startPollingLoop(owner);
        await vi.advanceTimersByTimeAsync(0);
        expect(mockFetchAggregate).toHaveBeenCalledTimes(1);

        // 失败 ×1 → 下一次在 base*2 = 2000ms
        await vi.advanceTimersByTimeAsync(1999);
        expect(mockFetchAggregate).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(mockFetchAggregate).toHaveBeenCalledTimes(2);

        // 失败 ×2 → 4000ms
        await vi.advanceTimersByTimeAsync(3999);
        expect(mockFetchAggregate).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(mockFetchAggregate).toHaveBeenCalledTimes(3);

        // 恢复成功 → 回到 base 1000ms
        mockFetchAggregate.mockResolvedValue({ ok: 1 });
        await vi.advanceTimersByTimeAsync(8000);
        expect(mockFetchAggregate).toHaveBeenCalledTimes(4);
        await vi.advanceTimersByTimeAsync(1000);
        expect(mockFetchAggregate).toHaveBeenCalledTimes(5);

        stopPollingLoop(owner);
    });

    test('backoff caps at 30s', async () => {
        const owner = makeOwner();
        owner.consecutiveFailures = 20;
        mockFetchAggregate.mockResolvedValue(null);

        startPollingLoop(owner);
        await vi.advanceTimersByTimeAsync(0);
        expect(mockFetchAggregate).toHaveBeenCalledTimes(1);

        // base 1000 * 2^5 = 32000 → 封顶 30000
        await vi.advanceTimersByTimeAsync(29999);
        expect(mockFetchAggregate).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(mockFetchAggregate).toHaveBeenCalledTimes(2);

        stopPollingLoop(owner);
    });

    test('stopPollingLoop cancels pending schedules', async () => {
        const owner = makeOwner();
        mockFetchAggregate.mockResolvedValue(null);

        startPollingLoop(owner);
        await vi.advanceTimersByTimeAsync(0);
        stopPollingLoop(owner);

        const callsAfterStop = mockFetchAggregate.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60000);
        expect(mockFetchAggregate.mock.calls.length).toBe(callsAfterStop);
        expect(owner.pollInterval).toBeNull();
    });

    test('stop during in-flight fetch drops the late schedule (no zombie timer)', async () => {
        const owner = makeOwner();
        let resolveFetch!: (value: unknown) => void;
        mockFetchAggregate.mockReturnValue(
            new Promise(resolve => {
                resolveFetch = resolve;
            })
        );

        startPollingLoop(owner);
        await vi.advanceTimersByTimeAsync(0); // fetch 在途

        stopPollingLoop(owner); // 在途期间停止
        resolveFetch(null); // 迟到的失败结果
        await vi.advanceTimersByTimeAsync(60000);

        expect(mockFetchAggregate).toHaveBeenCalledTimes(1);
        // 关键：僵尸定时器不得残留，否则下次 startPollingLoop 会拒绝启动
        expect(owner.pollInterval).toBeNull();

        // 停止后能正常重启
        mockFetchAggregate.mockResolvedValue({ ok: 1 });
        startPollingLoop(owner);
        await vi.advanceTimersByTimeAsync(0);
        expect(mockFetchAggregate).toHaveBeenCalledTimes(2);
        stopPollingLoop(owner);
    });
});
