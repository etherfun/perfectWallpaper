/**
 * 进度条本地推演。
 *
 * WE 只会在歌曲时间发生变化时发一次 MediaTimelineEvent，
 * 期间需要本地用定时器每 100ms 推进 0.1 秒，营造平滑动画。
 *
 * 真 Vue 化：进度写入 playerUiState.progressPercent，
 * 由 PlayerControl.vue 模板 :style 绑定到 .progress-bar。
 */
import { useRuntimeStore } from '@/stores/runtime';

const runtimeStore = useRuntimeStore();

import { TIMELINE_STEP_SEC, TIMELINE_TICK_MS, TIMELINE_WAIT_MS } from '../constants';
import { usePlayerStore } from '../state/store';

const playerUiState = usePlayerStore();
import { PLAYER_STATE } from '../types';

let timelineTimer: ReturnType<typeof setTimeout> | null = null;
let currentPosition = 0;
let waitingForData = false;

/**
 * WE 进度条事件回调。每次收到时重置 position，启动新的推演循环。
 */
export function wallpaperMediaTimelineListener(event: MediaTimelineEvent): void {
    const { position: pos, duration: dur } = event;

    waitingForData = false;
    currentPosition = pos;

    if (timelineTimer) {
        clearTimeout(timelineTimer);
        timelineTimer = null;
    }

    function updateTimeline(): void {
        if (waitingForData) return;

        // 停止时彻底停表：换歌/重新播放会触发新的 MediaTimelineEvent 重启推演，
        // 不再以 TIMELINE_WAIT_MS 永久空转轮询
        if (runtimeStore.playerInfo.playerState === PLAYER_STATE.STOPPED) {
            timelineTimer = null;
            return;
        }

        // 暂停时只慢速轮询：恢复播放没有独立事件，靠轮询检测状态切回
        if (runtimeStore.playerInfo.playerState === PLAYER_STATE.PAUSED) {
            timelineTimer = setTimeout(updateTimeline, TIMELINE_WAIT_MS);
            return;
        }

        currentPosition += TIMELINE_STEP_SEC;
        if (currentPosition >= dur) {
            currentPosition = dur;
            waitingForData = true;
        }

        const progressPercent = (currentPosition / dur) * 100;
        playerUiState.progressPercent = progressPercent;

        if (!waitingForData) {
            timelineTimer = setTimeout(updateTimeline, TIMELINE_TICK_MS);
        } else {
            timelineTimer = null;
        }
    }

    updateTimeline();
}
