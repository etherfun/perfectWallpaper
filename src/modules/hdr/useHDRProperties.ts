import { useConfigStore } from '@/stores/config';
import type { WallpaperProperties } from '@/types/types';
import { syncHDREffect } from './index';

/**
 * HDR 效果属性处理器（HDR 分支）
 *
 * 仅当推送中出现 hdr_* key 才处理：与 HDR 无关的推送（如改时钟颜色）早退，
 * 避免每次设置变动都重放 DOM 扫描。实际视觉同步由 syncHDREffect 读取 store 完成，
 * 不支持的渲染环境（detect.ts 判定）会自动保持 SDR 原样。
 */
export function useHDRProperties(properties: WallpaperProperties): void {
    const hasHDRKeys =
        properties.hdr_enabled !== undefined || properties.hdr_intensity !== undefined;
    if (!hasHDRKeys) return;

    const store = useConfigStore();
    const patch: Record<string, unknown> = {};
    if (properties.hdr_enabled !== undefined) {
        patch.hdr_enabled = properties.hdr_enabled.value === true;
    }
    if (properties.hdr_intensity !== undefined) {
        const v = properties.hdr_intensity.value;
        if (typeof v === 'number' && Number.isFinite(v)) patch.hdr_intensity = v;
    }
    if (Object.keys(patch).length > 0) store.$patch(patch);

    syncHDREffect();
}
