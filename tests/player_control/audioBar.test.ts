// @vitest-environment jsdom
/**
 * Tests for player_control/ui/audioBar.ts
 *
 * Locks in:
 *   - pc_aubar 启动可视化循环并在条件下持续重绘（rAF 链）
 *   - 循环自然退出（播放停止）时释放布局观察者（releaseLayoutObserver）
 *   - 可视化关闭时不进入绘制循环
 *
 * jsdom 没有 2D canvas 后端与 ResizeObserver，均以桩替代；rAF 用手动
 * 队列驱动。audioBar 模块顶层绑定了 Pinia store，因此本文件全程共享
 * 同一个 Pinia 实例，测试间手动复位相关字段。
 */
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { PLAYER_STATE } from '@/modules/player_control/types';
import { elements } from '@/utils/elementManager';
import { useConfigStore } from '@/stores/config';
import { useRuntimeStore } from '@/stores/runtime';

// ── 桩件 ──────────────────────────────────────────────────────────────

type RafCallback = (time: number) => void;
let rafQueue: Map<number, RafCallback>;

function installFakeRaf(): void {
    rafQueue = new Map();
    let seq = 1;
    vi.stubGlobal('requestAnimationFrame', (cb: RafCallback): number => {
        const id = seq++;
        rafQueue.set(id, cb);
        return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => rafQueue.delete(id));
}

const ctx2dStub = {
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
};

const roInstances: { disconnect: ReturnType<typeof vi.fn> }[] = [];

function installLayout(): void {
    vi.stubGlobal(
        'ResizeObserver',
        class {
            disconnect = vi.fn();
            observe = vi.fn();
            unobserve = vi.fn();
            constructor(_cb: unknown) {
                roInstances.push(this);
            }
        }
    );

    // 布局尺寸：wrap 100px，info 30px → canvas 高 70
    const wrap = document.createElement('div');
    const info = document.createElement('div');
    const canvas = document.createElement('canvas');
    Object.defineProperty(wrap, 'clientHeight', { value: 100 });
    Object.defineProperty(info, 'clientHeight', { value: 30 });
    Object.defineProperty(info, 'clientWidth', { value: 200 });

    (elements as unknown as { playerControl: Record<string, unknown> }).playerControl = {
        thumbnailWrap: wrap,
        info,
        aubar: canvas,
    };
}

let pcAubar: () => void;
let store: ReturnType<typeof useConfigStore>;
let runtime: ReturnType<typeof useRuntimeStore>;

beforeAll(async () => {
    setActivePinia(createPinia());
    store = useConfigStore();
    runtime = useRuntimeStore();

    installLayout();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
        ctx2dStub as unknown as CanvasRenderingContext2D
    );
    ({ pc_aubar: pcAubar } = await import('@/modules/player_control/ui/audioBar'));
});

beforeEach(() => {
    installFakeRaf();
    installLayout();
    for (const fn of Object.values(ctx2dStub)) {
        if (typeof fn === 'function' && 'mockClear' in fn) {
            (fn as unknown as ReturnType<typeof vi.fn>).mockClear();
        }
    }
    store.player_control_visualaudiobar = true;
    store.player_control_barline = 1;
    runtime.updatePlayerInfo({
        playerState: PLAYER_STATE.PLAYING,
        aubarstop: false,
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
});

function pump(n: number): void {
    for (let i = 0; i < n; i++) {
        const entries = [...rafQueue.entries()];
        rafQueue.clear();
        for (const [, cb] of entries) cb(i * 16.7);
    }
}

function totalDisconnects(): number {
    return roInstances.reduce((n, ro) => n + ro.disconnect.mock.calls.length, 0);
}

describe('pc_aubar loop lifecycle', () => {
    test('draws while playing and releases layout observer on natural exit', () => {
        pcAubar();

        pump(3);
        expect(ctx2dStub.fillRect).toHaveBeenCalled();
        expect(rafQueue.size).toBe(1);

        // 播放停止 → 下一帧完成最后一次绘制后退出（先绘制后判退出的
        // 设计允许恰好一帧收尾），并释放布局观察者
        runtime.updatePlayerInfo({ playerState: PLAYER_STATE.STOPPED });
        const d0 = totalDisconnects();
        pump(1);
        expect(rafQueue.size).toBe(0);
        expect(totalDisconnects()).toBeGreaterThan(d0);

        // 退出后不再有任何绘制调度
        const writes = ctx2dStub.fillRect.mock.calls.length;
        pump(3);
        expect(ctx2dStub.fillRect.mock.calls.length).toBe(writes);
    });

    test('line mode exits via the same release path', () => {
        store.player_control_barline = 2;

        pcAubar();
        pump(3);
        expect(rafQueue.size).toBe(1);

        runtime.updatePlayerInfo({ playerState: PLAYER_STATE.STOPPED });
        const d0 = totalDisconnects();
        pump(1);
        expect(rafQueue.size).toBe(0);
        expect(totalDisconnects()).toBeGreaterThan(d0);
    });

    test('no draw scheduling when visualization is disabled', () => {
        store.player_control_visualaudiobar = false;

        pcAubar();
        pump(3);
        expect(rafQueue.size).toBe(0);
    });
});
