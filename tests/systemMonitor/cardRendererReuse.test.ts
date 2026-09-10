// @vitest-environment jsdom
/**
 * Tests for card-mode DOM reuse in cardRenderer/update.ts
 *
 * Locks in the diff-update behavior:
 *   - structural updates reuse spark canvas / pair / meta span nodes
 *     (no teardown-rebuild per poll cycle)
 *   - text content still updates
 *   - changing the spark layout signature rebuilds the spark area
 *   - disk cards are reused by index; only the delta is created/removed
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { buildCards, destroyCards } from '@/modules/systemMonitor/ui/cardRenderer';
import { updateCards } from '@/modules/systemMonitor/ui/cardRenderer/update';
import type { CardPayload, CardRenderData } from '@/modules/systemMonitor/types';

vi.mock('@/utils/i18n', () => ({
    globalT: vi.fn((key: string) => key),
}));

function payload(overrides: Partial<CardPayload> = {}): CardPayload {
    return {
        label: 'CPU',
        value: '13%',
        extra: null,
        meta: [{ label: 'Freq', value: '5.0 GHz' }],
        sparks: [
            { kind: 'util', history: [1, 2, 3] },
            { kind: 'temp', history: [40, 50, 60], range: { lo: 30, hi: 100, crit: 90 } },
        ],
        sparkLayout: 'dual',
        ...overrides,
    };
}

function renderData(cpu: CardPayload | null, disks: CardPayload[] = []): CardRenderData {
    return { cpu, gpu: null, memory: null, network: null, disks };
}

let parent: HTMLElement;
let refs: ReturnType<typeof buildCards>;

beforeEach(() => {
    document.body.innerHTML = '';
    parent = document.createElement('div');
    document.body.appendChild(parent);
    refs = buildCards(parent);
});

afterEach(() => {
    destroyCards(parent);
    document.body.innerHTML = '';
});

describe('updateCards DOM reuse', () => {
    test('second update reuses spark canvases and meta spans', () => {
        const data = renderData(payload());
        updateCards(refs, data);
        const canvasesBefore = [...parent.querySelectorAll('canvas')];
        const metaSpansBefore = [...parent.querySelectorAll('.sysmon-card__meta span')];
        const pairsBefore = parent.querySelectorAll('.spark-pair');
        expect(canvasesBefore.length).toBe(2);

        const data2 = renderData(
            payload({
                value: '42%',
                meta: [{ label: 'Freq', value: '5.2 GHz' }],
                sparks: [
                    { kind: 'util', history: [2, 3, 4] },
                    { kind: 'temp', history: [50, 60, 70], range: { lo: 30, hi: 100, crit: 90 } },
                ],
            })
        );
        updateCards(refs, data2);

        // 节点身份保持：无整删整建
        expect([...parent.querySelectorAll('canvas')]).toEqual(canvasesBefore);
        expect([...parent.querySelectorAll('.sysmon-card__meta span')]).toEqual(metaSpansBefore);
        expect(parent.querySelectorAll('.spark-pair')).toHaveLength(pairsBefore.length);

        // 文本内容已更新
        const cpuCard = parent.querySelector('.sysmon-card--cpu')!;
        expect(cpuCard.querySelector('.sysmon-card__value')!.textContent).toBe('42%');
        expect(cpuCard.querySelector('.sysmon-card__meta span')!.textContent).toContain('5.2 GHz');
    });

    test('same-shape update with identical content skips DOM writes', () => {
        updateCards(refs, renderData(payload()));
        const headBefore = parent.querySelector('.head')!.innerHTML;
        const metaHtmlBefore = parent.querySelector('.sysmon-card__meta')!.innerHTML;

        updateCards(refs, renderData(payload()));
        expect(parent.querySelector('.head')!.innerHTML).toBe(headBefore);
        expect(parent.querySelector('.sysmon-card__meta')!.innerHTML).toBe(metaHtmlBefore);
    });

    test('changing spark structure rebuilds the spark area', () => {
        updateCards(refs, renderData(payload()));
        const canvasesBefore = [...parent.querySelectorAll('canvas')];

        updateCards(
            refs,
            renderData(payload({ sparks: [{ kind: 'util', history: [1] }], sparkLayout: 'solo' }))
        );
        const canvasesAfter = [...parent.querySelectorAll('canvas')];
        expect(canvasesAfter).not.toEqual(canvasesBefore);
        expect(canvasesAfter).toHaveLength(1);
    });

    test('disk cards are reused by index, delta created/removed', () => {
        updateCards(refs, renderData(payload(), [payload({ label: 'DISK 0' })]));
        const diskCard1 = parent.querySelector('[data-disk-index="1"]');
        expect(diskCard1).toBeNull();
        const disk0 = parent.querySelector('[data-disk-index="0"]')!;

        // 扩容：DISK 0 复用，仅新建 DISK 1
        updateCards(
            refs,
            renderData(payload(), [payload({ label: 'DISK 0' }), payload({ label: 'DISK 1' })])
        );
        expect(parent.querySelector('[data-disk-index="0"]')).toBe(disk0);
        expect(parent.querySelector('[data-disk-index="1"]')).not.toBeNull();

        // 缩容：DISK 1 移除，DISK 0 保留
        updateCards(refs, renderData(payload(), [payload({ label: 'DISK 0 v2' })]));
        expect(parent.querySelector('[data-disk-index="0"]')).toBe(disk0);
        expect(parent.querySelector('[data-disk-index="1"]')).toBeNull();
        expect(disk0.textContent).toContain('DISK 0 v2');
    });
});
