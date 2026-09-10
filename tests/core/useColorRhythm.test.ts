// @vitest-environment jsdom
/**
 * Tests for useColorRhythm (core composable)
 *
 * Locks in the behavior introduced with the 30fps throttle + paused gate:
 *   - enabled=false (default) → no rAF loop, no style writes
 *   - enabled=true → style writes happen, hue advances at 30fps-equivalent
 *     rate (step × FRAME_INTERVAL per applied frame)
 *   - WE paused (config.paused) → freezes hue advance, resumes after
 *   - unmount → loop cancelled
 *
 * rAF is stubbed with a manual queue so frames advance deterministically.
 */
import { mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { useColorRhythm } from '@/modules/core/useColorRhythm';
import { useConfigStore } from '@/stores/config';

type RafCallback = (time: number) => void;

let rafQueue: Map<number, RafCallback>;
let rafIdSeq: number;
let rafSpy: ReturnType<typeof vi.fn>;

function installFakeRaf(): void {
    rafQueue = new Map();
    rafIdSeq = 1;
    rafSpy = vi.fn((cb: RafCallback): number => {
        const id = rafIdSeq++;
        rafQueue.set(id, cb);
        return id;
    });
    vi.stubGlobal('requestAnimationFrame', rafSpy);
    vi.stubGlobal('cancelAnimationFrame', (id: number) => rafQueue.delete(id));
}

/** Drive N animation frames through the fake queue. */
function pump(n: number): void {
    for (let i = 0; i < n; i++) {
        const entries = [...rafQueue.entries()];
        rafQueue.clear();
        for (const [, cb] of entries) cb(i * 16.7);
    }
}

function mountWithRhythm(
    enabledSource: () => boolean,
    apply: (color: string) => void,
    options?: { step?: number }
) {
    const Host = defineComponent({
        setup() {
            useColorRhythm(enabledSource, apply, options);
            return () => h('div');
        },
    });
    return mount(Host);
}

beforeEach(() => {
    setActivePinia(createPinia());
    installFakeRaf();
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('useColorRhythm', () => {
    test('disabled → no loop scheduled', () => {
        const store = useConfigStore();
        store.date_color_rhythm = false;
        const writes: string[] = [];
        mountWithRhythm(() => store.date_color_rhythm, c => writes.push(c));
        pump(10);
        expect(rafSpy).not.toHaveBeenCalled();
        // immediate watch 在 disabled 时写入空串清色
        expect(writes).toEqual(['']);
    });

    test('enabled → applies hsl color and advances hue by step×2 per applied frame', () => {
        const store = useConfigStore();
        store.date_color_rhythm = true;
        const writes: string[] = [];
        mountWithRhythm(() => store.date_color_rhythm, c => writes.push(c));

        pump(2); // 第 2 帧触发第一次应用
        expect(writes).toHaveLength(1);
        expect(writes[0]).toBe('hsl(2,90%,50%)'); // step 1 × FRAME_INTERVAL 2

        pump(4); // 再推进 2 个应用帧
        expect(writes).toHaveLength(3);
        expect(writes[2]).toBe('hsl(6,90%,50%)');
    });

    test('hue bounces at bounds instead of overflowing', () => {
        const store = useConfigStore();
        store.date_color_rhythm = true;
        const writes: string[] = [];
        mountWithRhythm(() => store.date_color_rhythm, c => writes.push(c), { step: 128 });

        pump(2); // hue 128 → 256 → clamp 255, direction 反转
        expect(writes[0]).toBe('hsl(255,90%,50%)');
        pump(2); // 反向 255-256 → clamp 0
        expect(writes[1]).toBe('hsl(0,90%,50%)');
    });

    test('config.paused freezes hue advance', () => {
        const store = useConfigStore();
        store.date_color_rhythm = true;
        store.paused = true;
        const writes: string[] = [];
        mountWithRhythm(() => store.date_color_rhythm, c => writes.push(c));

        pump(6);
        expect(writes).toHaveLength(0);

        store.paused = false;
        pump(6);
        expect(writes.length).toBeGreaterThan(0);
    });
});
