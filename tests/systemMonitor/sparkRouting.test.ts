// @vitest-environment jsdom
/**
 * Tests for sparks.ts routeSparkCanvas channel routing
 *
 * Locks in:
 *   - every SparkChannel kind (incl. 'vram') routes to a renderer that
 *     actually sets up the canvas (no blank sparks)
 *   - empty history renders the N/A placeholder path without throwing
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { routeSparkCanvas } from '@/modules/systemMonitor/ui/cardRenderer/sparks';
import type { SparkChannel } from '@/modules/systemMonitor/types';

const ctxStub = {
    clearRect: vi.fn(),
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
    setLineDash: vi.fn(),
    fillText: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: '',
    lineJoin: '',
    globalAlpha: 1,
    globalCompositeOperation: '',
    font: '',
    textAlign: '',
    textBaseline: '',
};

beforeEach(() => {
    for (const fn of Object.values(ctxStub)) {
        if (typeof fn === 'function' && 'mockClear' in fn) {
            (fn as unknown as ReturnType<typeof vi.fn>).mockClear();
        }
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
        ctxStub as unknown as CanvasRenderingContext2D
    );
});

afterEach(() => {
    vi.restoreAllMocks();
});

function makeCanvas(): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = 180;
    c.height = 28;
    return c;
}

describe('routeSparkCanvas', () => {
    test.each(['util', 'temp', 'power', 'vram', 'read', 'write', 'rx', 'tx', 'activity'] as const)(
        'kind %s routes to a renderer that sets up the canvas',
        kind => {
            const canvas = makeCanvas();
            const channel: SparkChannel = {
                kind,
                history: [10, 50, 90],
                range: { lo: 30, hi: 100, crit: 90 },
            };
            routeSparkCanvas(canvas, channel);
            // setupCanvas 重设了 backing store → 说明真正进入了绘制器
            expect(canvas.width).not.toBe(180);
        }
    );

    test('vram kind draws like util (same 0-100% semantics)', () => {
        const canvas = makeCanvas();
        routeSparkCanvas(canvas, { kind: 'vram', history: [10, 20, 30] });
        // drawCurvePath → end dot arc
        expect(ctxStub.arc).toHaveBeenCalled();
    });

    test('combined rx-tx kind draws both directions', () => {
        const canvas = makeCanvas();
        routeSparkCanvas(canvas, {
            kind: 'rx-tx',
            history: [5, 10, 15],
            dirRx: [3, 6, 9],
        });
        expect(canvas.width).not.toBe(180);
    });

    test('empty history renders placeholder without throwing', () => {
        const canvas = makeCanvas();
        expect(() =>
            routeSparkCanvas(canvas, { kind: 'util', history: [] })
        ).not.toThrow();
    });
});
