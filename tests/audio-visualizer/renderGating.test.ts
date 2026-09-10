// @vitest-environment jsdom
/**
 * Tests for audioVisualizer.renderAudioVisualization mode gating
 *
 * Locks in:
 *   - visual_audio_model 1/2/3 时每个音频回调都清屏+绘制
 *   - 模式切到 0（关闭）/4（粒子）后：不再每回调清屏，仅切出后的
 *     第一次回调清屏一次防残影
 *   - 切回绘制模式恢复正常绘制
 *
 * canvas 2D 上下文以桩替代；PWCircle/PWLine 绘制模块整组 mock。
 */
import { createPinia, setActivePinia } from 'pinia';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const clearCalls: string[] = [];

const ctxStub = {
    clearRect: vi.fn((_x?: number, _y?: number, w?: number) => {
        clearCalls.push(`ctx:${w}`);
    }),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    arc: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    closePath: vi.fn(),
    setTransform: vi.fn(),
    scale: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: '',
    lineJoin: '',
    globalAlpha: 1,
    setLineDash: vi.fn(),
};

vi.mock('@/modules/audio-visualizer/circle/PWCircle', () => ({
    createPoint: vi.fn(),
    setCan: vi.fn(),
    style1: () => {},
    style2: () => {},
    style3: () => {},
}));
vi.mock('@/modules/audio-visualizer/line/PWLine', () => ({
    PWLineCreatePoint: vi.fn(),
    PWLineStyle1: vi.fn(),
    PWLineStyle2: vi.fn(),
    PWLineStyle3: vi.fn(),
    setCTXLine: vi.fn(),
}));

let mod: typeof import('@/modules/audio-visualizer/audioVisualizer');
let store: ReturnType<typeof useConfigStore>;

import { useConfigStore } from '@/stores/config';

let renderAudioVisualization: () => void;

beforeAll(async () => {
    setActivePinia(createPinia());
    // 页面里放置音频可视化使用的两个画布
    const can = document.createElement('canvas');
    can.id = 'can';
    const canLine = document.createElement('canvas');
    canLine.id = 'CanLine';
    document.body.append(can, canLine);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
        ctxStub as unknown as CanvasRenderingContext2D
    );

    ({ renderAudioVisualization } = await import(
        '@/modules/audio-visualizer/audioVisualizer'
    ));
    store = useConfigStore();

    // 预置双声道数据
    const runtime = (await import('@/stores/runtime')).useRuntimeStore();
    runtime.playerInfo.audioLeft = Array.from({ length: 128 }, () => 0.5);
    runtime.playerInfo.audioRight = Array.from({ length: 128 }, () => 0.5);
});

beforeEach(() => {
    clearCalls.length = 0;
    ctxStub.clearRect.mockClear();
    store.visual_audio_model = 1;
});

describe('renderAudioVisualization mode gating', () => {
    test('model 1 clears and renders every call', () => {
        store.visual_audio_model = 1;
        renderAudioVisualization();
        renderAudioVisualization();
        // clearRect 来自 clearCanvases（2 画布）+ 绘制内部清屏
        expect(ctxStub.clearRect).toHaveBeenCalled();
        expect(clearCalls.length).toBeGreaterThanOrEqual(4);
    });

    test('model 0 clears once on transition then stops clearing', () => {
        store.visual_audio_model = 1;
        renderAudioVisualization();
        const duringRender = clearCalls.length;

        store.visual_audio_model = 0;
        renderAudioVisualization(); // 切出后的第一次：清屏一次
        const afterClear = clearCalls.length;
        expect(afterClear).toBeGreaterThan(duringRender);

        renderAudioVisualization();
        renderAudioVisualization();
        expect(clearCalls.length).toBe(afterClear); // 不再清屏
    });

    test('returning to a render mode resumes drawing', async () => {
        store.visual_audio_model = 0;
        renderAudioVisualization();
        renderAudioVisualization();

        store.visual_audio_model = 2;
        // 折线绘制入口要求 PWLineParam 存在（正常由 PWLine 初始化创建）
        const runtime = (await import('@/stores/runtime')).useRuntimeStore();
        runtime.PWLineParam = { showLine: true, style: 1 } as never;
        renderAudioVisualization();
        // 绘制派发到被 mock 的折线风格函数（stroke 在其内部）
        const pwLine = await import('@/modules/audio-visualizer/line/PWLine');
        expect(pwLine.PWLineStyle1).toHaveBeenCalled();
    });
});
