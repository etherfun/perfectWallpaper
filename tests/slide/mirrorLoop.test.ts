/**
 * Tests for src/modules/slide/mirrorLoop.ts — 镜像循环的唤醒调度。
 *
 * 核心回归：b1077a4 的「rAF + 定时器」双唤醒用「是否已排程」布尔量做守卫，
 * 而 loop 在返回前会重新排程，标志立刻被置回 true，于是同代残留回调照样执行、
 * 每次唤醒又新挂 2 个 → 待处理回调指数增长（可见页 1 秒内打爆主线程）。
 * 这里用代际令牌保证：**每代最多一次 onTick、每帧恰好一次 tick、待处理 rAF ≤ 1**。
 *
 * rAF 由测试手动驱动（globalThis.requestAnimationFrame 桩），定时器用假时钟，
 * 两者都在掌握中才能断言「待处理唤醒数」这个关键不变量。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMirrorLoop } from '@/modules/slide/mirrorLoop';

let rafQueue: FrameRequestCallback[] = [];

/** 执行本帧排队的 rAF 回调，返回执行个数 */
function drainFrames(): number {
    const queue = rafQueue;
    rafQueue = [];
    for (const cb of queue) cb(0);
    return queue.length;
}

beforeEach(() => {
    rafQueue = [];
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
    });
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('createMirrorLoop', () => {
    it('每帧恰好一次 tick，且待处理 rAF 始终 ≤ 1（指数爆炸回归）', () => {
        let ticks = 0;
        const loop = createMirrorLoop({
            onTick: () => {
                ticks++;
                return 0; // 逐帧节奏
            },
        });
        loop.start();

        let fired = drainFrames();
        expect(fired).toBe(1);
        expect(ticks).toBe(1);

        for (let i = 0; i < 40; i++) {
            vi.advanceTimersByTime(16);
            fired += drainFrames();
            // 旧实现：同代残留回调也会执行并各挂 2 个唤醒 → 队列指数增长
            expect(rafQueue.length).toBeLessThanOrEqual(1);
        }

        expect(ticks).toBe(41);
        expect(fired).toBe(ticks); // 不存在没经过调度的 tick
        // 陈旧兜底定时器随代际累积但有界（≈ fallback 250ms / 16ms），不是指数增长
        expect(vi.getTimerCount()).toBeLessThanOrEqual(20);
    });

    it('同代两路唤醒（rAF 先到）只执行一次，兜底定时器只作废', () => {
        let ticks = 0;
        const loop = createMirrorLoop({
            onTick: () => {
                ticks++;
                return 500; // 空闲节奏：下一轮只用定时器
            },
        });
        loop.start();
        drainFrames(); // rAF 消费这一代
        expect(ticks).toBe(1);

        vi.advanceTimersByTime(250); // 该代的兜底定时器到期
        expect(ticks).toBe(1); // 必须只作废，不能再跑一轮
        expect(drainFrames()).toBe(0); // 空闲代不挂 rAF
        expect(ticks).toBe(1);
    });

    it('空闲节奏只挂定时器，wake(0) 立刻回到逐帧', () => {
        let ticks = 0;
        const loop = createMirrorLoop({
            onTick: () => {
                ticks++;
                return 500;
            },
        });
        loop.start();
        drainFrames(); // 起手用 rAF
        expect(ticks).toBe(1);

        vi.advanceTimersByTime(1000); // 500ms 两个轮询点
        expect(ticks).toBe(3);
        expect(rafQueue.length).toBe(0); // 空闲期零 rAF

        loop.wake(0); // 事件唤醒（背景层 style 写入）
        expect(rafQueue.length).toBe(1);
        expect(drainFrames()).toBe(1);
        expect(ticks).toBe(4);
    });

    it('stop() 后排队中的唤醒与在途定时器都不再执行', () => {
        let ticks = 0;
        const loop = createMirrorLoop({
            onTick: () => {
                ticks++;
                return 0;
            },
        });
        loop.start();
        drainFrames();
        expect(ticks).toBe(1);

        vi.advanceTimersByTime(100);
        loop.stop();
        expect(loop.isRunning()).toBe(false);

        expect(drainFrames()).toBe(1); // 回调仍会执行，但被代际令牌拦下
        vi.advanceTimersByTime(2000);
        expect(ticks).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('onTick 内部自行 wake() 时不重复排程（唤醒数仍为 1）', () => {
        let ticks = 0;
        const loop = createMirrorLoop({
            onTick: () => {
                ticks++;
                loop.wake(0); // 模拟 tick 内部主动请求重排
                return 0;
            },
        });
        loop.start();
        drainFrames();
        expect(ticks).toBe(1);
        expect(rafQueue.length).toBe(1); // 只有 tick 内部那一路，没有叠加
        expect(vi.getTimerCount()).toBeLessThanOrEqual(2);
    });
});
