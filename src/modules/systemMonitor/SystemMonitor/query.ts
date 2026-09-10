import { fetchAggregate } from '../api/api';
import type { AggregateInfo } from '../types';

/** State the polling loop needs from the SystemMonitor instance. */
export interface PollOwner {
    enabled: boolean;
    config: { serverUrl: string; disconnectTimeout: number; updateInterval: number };
    hasEverConnected: boolean;
    lastConnectedTime: number;
    disconnectTimer: number | null;
    pollInterval: number | null;
    /** 连续失败计数（由 query.ts 维护，用于指数退避） */
    consecutiveFailures: number;
    /** 轮询世代：stopPollingLoop 递增，使在途 fetch 的迟到调度失效 */
    pollGeneration: number;
    updateDisplay(data: AggregateInfo): void;
    destroy(): void;
}

/** 连续失败时的重试间隔上限（服务器未启动时避免固定间隔高频空打） */
const POLL_MAX_BACKOFF_MS = 30000;
/** 退避指数上限：base * 2^5 之后只靠上限封顶 */
const POLL_MAX_BACKOFF_EXPONENT = 5;
/** updateInterval 合理下限（防止异常配置把轮询打到极高频率） */
const POLL_MIN_INTERVAL_MS = 250;

/**
 * One poll cycle: fetch the aggregate data and update the display.
 * The caller (SystemMonitor) decides whether polling is enabled.
 * Returns whether the fetch succeeded (polling loop uses it for backoff).
 */
export async function pollDataOnce(owner: PollOwner): Promise<boolean> {
    if (!owner.enabled) return false;

    const data = await fetchAggregate(owner.config.serverUrl);
    if (data) {
        owner.consecutiveFailures = 0;
        // Mark as connected on first success
        if (!owner.hasEverConnected) {
            owner.hasEverConnected = true;
        }
        // Reset disconnect timer on successful connection
        owner.lastConnectedTime = Date.now();
        if (owner.disconnectTimer) {
            clearTimeout(owner.disconnectTimer);
            owner.disconnectTimer = null;
        }
        owner.updateDisplay(data);
        return true;
    }

    owner.consecutiveFailures++;

    // fetchAggregate already logged the
    // underlying error (HTTP / network /
    // server message). Only start the
    // disconnect timer if we've ever
    // connected before – first-poll failure
    // during startup is expected (server
    // might still be initializing).
    if (owner.hasEverConnected && !owner.disconnectTimer) {
        owner.disconnectTimer = window.setTimeout(() => {
            owner.destroy();
        }, owner.config.disconnectTimeout);
    }
    return false;
}

/** 成功按 updateInterval 正常调度；连续失败时指数退避至上限 */
function scheduleNextPoll(owner: PollOwner, success: boolean): void {
    const base = Math.max(POLL_MIN_INTERVAL_MS, owner.config.updateInterval);
    const delay = success
        ? base
        : Math.min(
              base * 2 ** Math.min(owner.consecutiveFailures, POLL_MAX_BACKOFF_EXPONENT),
              POLL_MAX_BACKOFF_MS
          );
    const generation = owner.pollGeneration;
    owner.pollInterval = window.setTimeout(() => {
        owner.pollInterval = null;
        // stopPollingLoop 已执行时丢弃这次迟到调度
        if (owner.pollGeneration === generation) void pollCycle(owner);
    }, delay);
}

async function pollCycle(owner: PollOwner): Promise<void> {
    if (!owner.enabled) return;
    const generation = owner.pollGeneration;
    const success = await pollDataOnce(owner);
    // stopPollingLoop 发生在 fetch 在途期间：本轮作废，不再排程，
    // 否则会留下僵尸定时器（pollInterval 非空导致下次 startPollingLoop 拒绝启动）
    if (generation !== owner.pollGeneration) return;
    if (owner.enabled) scheduleNextPoll(owner, success);
}

/** Kick off the polling loop (idempotent — skips when already running). */
export function startPollingLoop(owner: PollOwner): void {
    if (owner.pollInterval) return;
    void pollCycle(owner);
}

/** Stop the polling loop and any pending disconnect timer. */
export function stopPollingLoop(owner: PollOwner): void {
    owner.pollGeneration++;
    if (owner.pollInterval) {
        clearTimeout(owner.pollInterval);
        owner.pollInterval = null;
    }
    if (owner.disconnectTimer) {
        clearTimeout(owner.disconnectTimer);
        owner.disconnectTimer = null;
    }
}
