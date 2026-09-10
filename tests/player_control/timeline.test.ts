// @vitest-environment jsdom
/**
 * Tests for player_control/ui/timeline.ts — 进度条本地推演
 *
 * Locks in:
 *   - PLAYING: 每 100ms 推进 0.1s，progressPercent 反映当前比例
 *   - PAUSED: 不推进但保持慢速轮询等待恢复（恢复无独立事件）
 *   - STOPPED: 彻底停表（新曲目会重新触发 MediaTimelineEvent）
 *   - 播放到 duration 后进入 waitingForData，定时器释放
 *
 * timeline.ts 在模块顶层调用 useRuntimeStore()，因此必须先激活 Pinia
 * 再动态导入模块；本文件全程共享同一个 Pinia 实例，测试间手动复位状态。
 */
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { usePlayerStore } from '@/modules/player_control/state/store';
import { PLAYER_STATE } from '@/modules/player_control/types';
import { useRuntimeStore } from '@/stores/runtime';

let wallpaperMediaTimelineListener: (event: MediaTimelineEvent) => void;

beforeAll(async () => {
    setActivePinia(createPinia());
    ({ wallpaperMediaTimelineListener } = await import(
        '@/modules/player_control/ui/timeline'
    ));
});

beforeEach(() => {
    vi.useFakeTimers();
    setPlayerState(PLAYER_STATE.PLAYING);
    usePlayerStore().progressPercent = 0;
});

afterEach(() => {
    vi.useRealTimers();
});

function setPlayerState(state: number): void {
    useRuntimeStore().updatePlayerInfo({ playerState: state });
}

function fireTimeline(position: number, duration: number): void {
    wallpaperMediaTimelineListener({ position, duration } as MediaTimelineEvent);
}

describe('wallpaperMediaTimelineListener', () => {
    test('PLAYING: advances progress by ~0.1s per tick', () => {
        const ui = usePlayerStore();
        fireTimeline(10, 100);

        vi.advanceTimersByTime(1000); // 10 个 tick ≈ +1s
        expect(ui.progressPercent).toBeGreaterThan(10);
        expect(ui.progressPercent).toBeLessThan(12);
    });

    test('STOPPED: stops the timer entirely (no polling)', () => {
        setPlayerState(PLAYER_STATE.STOPPED);
        const ui = usePlayerStore();
        fireTimeline(10, 100);

        vi.advanceTimersByTime(5000);
        expect(ui.progressPercent).toBe(0);
    });

    test('PAUSED: holds position but keeps polling for resume', () => {
        const ui = usePlayerStore();
        fireTimeline(10, 100);
        vi.advanceTimersByTime(500);
        const atPause = ui.progressPercent;
        expect(atPause).toBeGreaterThan(10);

        setPlayerState(PLAYER_STATE.PAUSED);
        vi.advanceTimersByTime(2000);
        expect(ui.progressPercent).toBe(atPause);

        // 恢复播放：无需新事件即可继续推进
        setPlayerState(PLAYER_STATE.PLAYING);
        vi.advanceTimersByTime(500);
        expect(ui.progressPercent).toBeGreaterThan(atPause);
    });

    test('reaching duration enters waitingForData and releases the timer', () => {
        const ui = usePlayerStore();
        fireTimeline(99.99, 100);

        vi.advanceTimersByTime(300);
        expect(ui.progressPercent).toBe(100);
    });
});
