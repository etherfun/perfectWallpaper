/**
 * Tests for src/utils/fonts.ts — parseFontFamilyList
 */

import { describe, expect, test } from 'vitest';

import { parseFontFamilyList } from '@/utils/fonts';

describe('parseFontFamilyList', () => {
    test('splits semicolon-separated fonts and joins with comma', () => {
        expect(parseFontFamilyList('Arial;Consolas')).toBe('Arial, Consolas');
    });

    test('quotes font names containing spaces', () => {
        expect(parseFontFamilyList('Microsoft YaHei')).toBe('"Microsoft YaHei"');
        expect(parseFontFamilyList('HYWenHei 75W;MIsana')).toBe('"HYWenHei 75W", MIsana');
    });

    test('keeps existing quotes untouched', () => {
        expect(parseFontFamilyList('"Microsoft YaHei"')).toBe('"Microsoft YaHei"');
        expect(parseFontFamilyList("'Noto Sans SC'")).toBe("'Noto Sans SC'");
    });

    test('trims whitespace around entries', () => {
        expect(parseFontFamilyList('  Arial  ;  Consolas  ')).toBe('Arial, Consolas');
    });

    test('filters empty segments', () => {
        expect(parseFontFamilyList('Arial;;Consolas;')).toBe('Arial, Consolas');
    });

    test('returns empty string for empty/blank input', () => {
        expect(parseFontFamilyList('')).toBe('');
        expect(parseFontFamilyList('   ')).toBe('');
        expect(parseFontFamilyList(';;;')).toBe('');
    });
});
