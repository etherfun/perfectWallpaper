// @vitest-environment jsdom
/**
 * Tests for buildDiskCards history pruning (format.ts)
 *
 * When a drive disappears (e.g. USB unplugged), its per-index history
 * entries must be pruned from the four history maps instead of lingering
 * forever.
 */
import { describe, expect, test, vi } from 'vitest';

import type { DiskCardHistories, DiskDriveInfo } from '@/modules/systemMonitor/types';

vi.mock('@/utils/i18n', () => ({
    globalT: (key: string) => key,
}));

import { buildDiskCards } from '@/modules/systemMonitor/SystemMonitor/format';

function makeHistories(): DiskCardHistories {
    return {
        diskHistories: new Map(),
        diskReadHistory: new Map(),
        diskWriteHistory: new Map(),
        diskActivityHistory: new Map(),
    };
}

function drive(): DiskDriveInfo {
    return {
        used_percent: 50,
        total_used_bytes: 1024,
        read_rate: 10,
        write_rate: 20,
        total_activity: 5,
    } as DiskDriveInfo;
}

const config = { showDisk: true };

describe('buildDiskCards history pruning', () => {
    test('creates history entries per drive index', () => {
        const h = makeHistories();
        const cards = buildDiskCards([drive(), drive()], config, h);
        expect(cards).toHaveLength(2);
        expect(h.diskHistories.get(0)).toHaveLength(1);
        expect(h.diskHistories.get(1)).toHaveLength(1);
        expect(h.diskReadHistory.get(1)?.[0]).toBe(10);
        expect(h.diskActivityHistory.get(1)?.[0]).toBe(5);
    });

    test('prunes stale entries when drive count shrinks', () => {
        const h = makeHistories();
        buildDiskCards([drive(), drive(), drive()], config, h);
        expect(h.diskHistories.size).toBe(3);

        buildDiskCards([drive()], config, h);
        expect(h.diskHistories.size).toBe(1);
        expect(h.diskHistories.has(1)).toBe(false);
        expect(h.diskWriteHistory.has(2)).toBe(false);
        expect(h.diskActivityHistory.has(0)).toBe(true);
    });

    test('returns empty and does not throw for no drives or showDisk off', () => {
        const h = makeHistories();
        expect(buildDiskCards([], config, h)).toEqual([]);
        expect(buildDiskCards([drive()], { showDisk: false }, h)).toEqual([]);
    });
});
