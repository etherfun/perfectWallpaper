// @vitest-environment jsdom
/**
 * Tests for core/useUpdateInterval — Clock/Countdown/Hitokoto 共用的
 * 定时器 composable。
 *
 * Locks in:
 *   - 默认 immediate：启动时先执行一次回调
 *   - stop/restart 手动控制；restart 读取最新间隔值
 *   - 组件卸载自动清理
 */
import { mount } from '@vue/test-utils';
import { defineComponent, h, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { useUpdateInterval } from '@/modules/core/useUpdateInterval';

beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

function mountWith(setup: () => unknown): { vm: ReturnType<typeof mount>; unmount: () => void } {
    const Host = defineComponent({
        setup() {
            setup();
            return () => h('div');
        },
    });
    const vm = mount(Host);
    return { vm, unmount: () => vm.unmount() };
}

describe('useUpdateInterval', () => {
    test('immediate=true runs the callback once at start', () => {
        const spy = vi.fn();
        const { unmount } = mountWith(() => useUpdateInterval(1000, spy));
        expect(spy).toHaveBeenCalledTimes(1);
        unmount();
    });

    test('immediate=false skips the initial run', () => {
        const spy = vi.fn();
        const { unmount } = mountWith(() =>
            useUpdateInterval(1000, spy, { immediate: false })
        );
        expect(spy).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1000);
        expect(spy).toHaveBeenCalledTimes(1);
        unmount();
    });

    test('repeats at the configured interval', () => {
        const spy = vi.fn();
        const { unmount } = mountWith(() =>
            useUpdateInterval(500, spy, { immediate: false })
        );
        vi.advanceTimersByTime(1500);
        expect(spy).toHaveBeenCalledTimes(3);
        unmount();
    });

    test('reactive interval: restart picks up the new value', () => {
        const spy = vi.fn();
        const interval = ref(1000);
        let api: { stop: () => void; restart: () => void };
        const { unmount } = mountWith(() => {
            api = useUpdateInterval(interval, spy, { immediate: false });
        });
        vi.advanceTimersByTime(1000);
        expect(spy).toHaveBeenCalledTimes(1);

        // 设计约定：ms 变化不会自动重启，由调用方（watcher）调用 restart
        interval.value = 200;
        api.restart();
        vi.advanceTimersByTime(200);
        expect(spy).toHaveBeenCalledTimes(2);
        unmount();
    });

    test('stop halts the loop; restart resumes it', () => {
        const spy = vi.fn();
        let api: { stop: () => void; restart: () => void };
        const { unmount } = mountWith(() => {
            api = useUpdateInterval(300, spy, { immediate: false });
        });
        vi.advanceTimersByTime(300);
        expect(spy).toHaveBeenCalledTimes(1);

        api.stop();
        vi.advanceTimersByTime(900);
        expect(spy).toHaveBeenCalledTimes(1);

        api.restart();
        vi.advanceTimersByTime(300);
        expect(spy).toHaveBeenCalledTimes(2);
        unmount();
    });

    test('unmount cleans up the interval automatically', () => {
        const spy = vi.fn();
        const { unmount } = mountWith(() =>
            useUpdateInterval(300, spy, { immediate: false })
        );
        unmount();
        vi.advanceTimersByTime(3000);
        expect(spy).not.toHaveBeenCalled();
    });
});
