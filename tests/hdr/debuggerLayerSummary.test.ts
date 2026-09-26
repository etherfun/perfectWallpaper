/**
 * HDR 调试器「canvas HDR 层」摘要文本（纯函数）。
 *
 * 重点是背景层要带出**实际生效**的增益参数：自适应强度与输出抖动过去在真实内容上
 * 看不出反应（判据是「纯白 ≥254 占比 ≥5%」，实测普通照片只有 0.019%；噪声幅度 0.5
 * 个显示码），所以把「强度 % / 自适应 ×因子 / 膝点 % / 抖动 %」摆到面板上，
 * 用户才能核对开关到底有没有生效（而不是靠肉眼猜）。
 */
import { describe, expect, it } from 'vitest';

import { formatCanvasLayerSummary } from '@/modules/hdr/debugger';
import type { HDRCanvasLayerStatus } from '@/modules/hdr/canvasHDR';

const layer = (over: Partial<HDRCanvasLayerStatus> = {}): HDRCanvasLayerStatus => ({
    key: 'bg-image',
    active: true,
    sourceSize: '1920x1080',
    bypass: false,
    reason: '',
    params: null,
    ...over,
});

describe('formatCanvasLayerSummary', () => {
    it('空列表提示无注册层', () => {
        expect(formatCanvasLayerSummary([])).toEqual({
            active: false,
            text: '无注册层（HDR 关闭或无接入方）',
        });
    });

    it('背景层带出实际档位（含自适应因子与抖动幅度）', () => {
        const r = formatCanvasLayerSummary([
            layer({
                params: { intensity: 140, knee: 80, dither: 100, autoFactor: 0.7 },
            }),
        ]);
        expect(r.active).toBe(true);
        expect(r.text).toContain('bg-image 1920x1080');
        expect(r.text).toContain('强度 140%');
        expect(r.text).toContain('×0.70 自适应');
        expect(r.text).toContain('膝点 80%');
        expect(r.text).toContain('抖动 100%');
    });

    it('未降档（因子 1）不显示自适应标记——普通照片的常态', () => {
        const r = formatCanvasLayerSummary([
            layer({ params: { intensity: 150, knee: 80, dither: 100, autoFactor: 1 } }),
        ]);
        expect(r.text).toContain('强度 150%');
        expect(r.text).not.toContain('自适应');
    });

    it('抖动关掉时显示 0%，便于确认滑杆生效', () => {
        const r = formatCanvasLayerSummary([
            layer({ params: { intensity: 150, knee: 80, dither: 0, autoFactor: 1 } }),
        ]);
        expect(r.text).toContain('抖动 0%');
    });

    it('无参数的层（樱花/音频条等）不带括号', () => {
        const r = formatCanvasLayerSummary([layer({ key: 'sakura', params: null })]);
        expect(r.text).toContain('sakura 1920x1080');
        expect(r.text).not.toContain('强度');
    });

    it('未激活的层列出原因（为什么没激活）', () => {
        const r = formatCanvasLayerSummary([
            layer({ active: false, reason: 'gate hdr_enabled=false' }),
            layer({ key: 'sakura', params: null }),
        ]);
        expect(r.text).toContain('1/2 激活');
        expect(r.text).toContain('待激活: bg-image（gate hdr_enabled=false）');
    });
});
