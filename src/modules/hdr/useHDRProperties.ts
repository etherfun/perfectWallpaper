import { useConfigStore } from '@/stores/config';
import type { WallpaperProperties } from '@/types/types';

import { showHDRDebugger } from './debugger';
import { syncHDREffect } from './index';

/**
 * HDR 效果属性处理器（HDR 分支）
 *
 * 仅当推送中出现 hdr_* key 才处理：与 HDR 无关的推送（如改时钟颜色）早退，
 * 避免每次设置变动都重放 DOM 扫描。实际视觉同步由 syncHDREffect 读取 store 完成，
 * 不支持的渲染环境（detect.ts 判定）会自动保持 SDR 原样。
 *
 * hdr_debug 是按钮型 bool（打开 HDR 调试器面板）：每次点击都会翻转 T/F，
 * 故不管值只看 key 是否出现在非首帧推送中（与 wallpaper_updata 同款守卫）。
 */
export function useHDRProperties(properties: WallpaperProperties, FirstLoad: boolean): void {
    const hasHDRKeys =
        properties.hdr_enabled !== undefined ||
        properties.hdr_intensity !== undefined ||
        properties.hdr_compat_mode !== undefined ||
        properties.hdr_debug !== undefined;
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
    if (properties.hdr_compat_mode !== undefined) {
        patch.hdr_compat_mode = properties.hdr_compat_mode.value === true;
    }
    if (Object.keys(patch).length > 0) store.$patch(patch);

    syncHDREffect();

    // 放在 sync 之后打开面板，快照反映本次推送后的最终状态
    if (!FirstLoad && properties.hdr_debug != null) {
        showHDRDebugger();
    }
}
