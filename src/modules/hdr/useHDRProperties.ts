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
        properties.hdr_debug !== undefined ||
        properties.hdr_gain_mode !== undefined ||
        properties.hdr_area_cap !== undefined ||
        properties.hdr_desat !== undefined ||
        properties.hdr_shoulder !== undefined ||
        properties.hdr_knee !== undefined ||
        properties.bg_hdr_enabled !== undefined ||
        properties.bg_hdr_intensity !== undefined ||
        properties.bg_hdr_gain_mode !== undefined ||
        properties.bg_hdr_knee !== undefined ||
        properties.bg_hdr_area_cap !== undefined ||
        properties.bg_hdr_desat !== undefined ||
        properties.bg_hdr_shoulder !== undefined ||
        properties.bg_hdr_auto_strength !== undefined ||
        properties.bg_hdr_dither !== undefined;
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
    if (properties.hdr_gain_mode !== undefined) {
        // combo 推 string；非法值回退 gain_map（v3 增益图）
        patch.hdr_gain_mode = properties.hdr_gain_mode.value === 'uniform' ? 'uniform' : 'gain_map';
    }
    if (properties.hdr_area_cap !== undefined) {
        patch.hdr_area_cap = properties.hdr_area_cap.value === true;
    }
    if (properties.hdr_desat !== undefined) {
        const v = properties.hdr_desat.value;
        if (typeof v === 'number' && Number.isFinite(v)) {
            patch.hdr_desat = Math.min(100, Math.max(0, v));
        }
    }
    if (properties.hdr_shoulder !== undefined) {
        patch.hdr_shoulder = properties.hdr_shoulder.value === true;
    }
    if (properties.hdr_knee !== undefined) {
        const v = properties.hdr_knee.value;
        if (typeof v === 'number' && Number.isFinite(v)) {
            patch.hdr_knee = Math.min(95, Math.max(50, v));
        }
    }
    // 背景专属参数（bg-image 层用，见 slide/renderer.ts）：不牵动文字/樱花/音频层
    if (properties.bg_hdr_enabled !== undefined) {
        patch.bg_hdr_enabled = properties.bg_hdr_enabled.value === true;
    }
    if (properties.bg_hdr_intensity !== undefined) {
        const v = properties.bg_hdr_intensity.value;
        if (typeof v === 'number' && Number.isFinite(v)) {
            patch.bg_hdr_intensity = Math.min(400, Math.max(100, v));
        }
    }
    if (properties.bg_hdr_gain_mode !== undefined) {
        // combo 推 string；非法值回退 gain_map（v3 增益图）
        patch.bg_hdr_gain_mode =
            properties.bg_hdr_gain_mode.value === 'uniform' ? 'uniform' : 'gain_map';
    }
    if (properties.bg_hdr_area_cap !== undefined) {
        patch.bg_hdr_area_cap = properties.bg_hdr_area_cap.value === true;
    }
    if (properties.bg_hdr_desat !== undefined) {
        const v = properties.bg_hdr_desat.value;
        if (typeof v === 'number' && Number.isFinite(v)) {
            patch.bg_hdr_desat = Math.min(100, Math.max(0, v));
        }
    }
    if (properties.bg_hdr_shoulder !== undefined) {
        patch.bg_hdr_shoulder = properties.bg_hdr_shoulder.value === true;
    }
    if (properties.bg_hdr_knee !== undefined) {
        const v = properties.bg_hdr_knee.value;
        if (typeof v === 'number' && Number.isFinite(v)) {
            patch.bg_hdr_knee = Math.min(95, Math.max(50, v));
        }
    }
    if (properties.bg_hdr_auto_strength !== undefined) {
        patch.bg_hdr_auto_strength = properties.bg_hdr_auto_strength.value === true;
    }
    if (properties.bg_hdr_dither !== undefined) {
        const v = properties.bg_hdr_dither.value;
        if (typeof v === 'number' && Number.isFinite(v)) {
            patch.bg_hdr_dither = Math.min(200, Math.max(0, v));
        }
    }
    if (Object.keys(patch).length > 0) store.$patch(patch);

    syncHDREffect();

    // 放在 sync 之后打开面板，快照反映本次推送后的最终状态
    if (!FirstLoad && properties.hdr_debug != null) {
        showHDRDebugger();
    }
}
