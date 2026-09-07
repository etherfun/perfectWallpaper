/**
 * 初始化覆盖层（#app-loading）属性处理器
 *
 * 覆盖层是 index.html 中的静态 DOM，在 Vue mount + 首次配置推送完成前显示。
 * 三个 WE 属性驱动其外观：
 *   - loadingFont (textinput) → loading_font → perfectwall_loading_font
 *   - loadingText (textinput) → loading_text → perfectwall_loading_text
 *   - loadingImage (file)     → loading_image → perfectwall_loading_image
 *
 * 所有设置同步持久化到 localStorage：启动时由 main.ts 调用
 * restoreLoadingOverlayStyle() 在 WE 首帧推送之前立即恢复上次外观，
 * 消除短暂默认闪烁；WE 推送到达后以 WE 值为准并刷新 localStorage。
 */

import { useConfigStore } from '@/stores/config';
import type { WallpaperProperties } from '@/types/types';
import { debugLogger } from '@/utils/logger';
import { parseFontFamilyList } from '@/utils/fonts';

/** 覆盖层文字默认内容（与 index.html 静态内容一致） */
const DEFAULT_LOADING_TEXT = '完美壁纸';

const STORAGE_KEY_FONT = 'perfectwall_loading_font';
const STORAGE_KEY_TEXT = 'perfectwall_loading_text';
const STORAGE_KEY_IMAGE = 'perfectwall_loading_image';

/** 覆盖层外观值（空字符串 = 使用默认外观） */
interface LoadingOverlayStyles {
    font: string;
    text: string;
    image: string;
}

/** 容错 localStorage 读：隐私模式 / 配额异常时不抛 */
function readStorage(key: string): string {
    try {
        return localStorage.getItem(key) ?? '';
    } catch (e) {
        debugLogger.warn('[LoadingOverlay] localStorage.getItem failed', { key, error: e });
        return '';
    }
}

/** 容错 localStorage 写（写入含空值：清空属性即清存储，下次启动恢复默认） */
function writeStorage(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch (e) {
        debugLogger.warn('[LoadingOverlay] localStorage.setItem failed', { key, error: e });
    }
}

/**
 * 将外观值应用到 #app-loading 元素。
 * 覆盖层移除后（正常启动约 2s）元素为 null，可选链直接 no-op。
 */
function applyLoadingOverlayStyle(styles: LoadingOverlayStyles): void {
    const el = document.getElementById('app-loading');

    // 空字符串的自定义属性会让 var() 整体失效而非走 SCSS 回退值，必须移除
    if (styles.font) {
        el?.style.setProperty('--app-loading-font', parseFontFamilyList(styles.font));
    } else {
        el?.style.removeProperty('--app-loading-font');
    }

    const textEl = el?.querySelector<HTMLElement>('.app-loading__text');
    if (textEl) {
        textEl.textContent = styles.text || DEFAULT_LOADING_TEXT;
    }

    if (el) {
        // CSS url() 中反斜杠是转义符，Windows 路径统一转正斜杠
        const imageUrl = styles.image.replace(/\\/g, '/');
        el.style.backgroundImage = imageUrl ? `url("${imageUrl}")` : 'none';
    }
}

/**
 * 启动时从 localStorage 恢复上次外观。
 * 由 main.ts 在模块顶层调用（bundle 执行时覆盖层已存在），第一帧即生效。
 */
export function restoreLoadingOverlayStyle(): void {
    const styles: LoadingOverlayStyles = {
        font: readStorage(STORAGE_KEY_FONT),
        text: readStorage(STORAGE_KEY_TEXT),
        image: readStorage(STORAGE_KEY_IMAGE),
    };
    applyLoadingOverlayStyle(styles);

    try {
        useConfigStore().$patch({
            loading_font: styles.font,
            loading_text: styles.text,
            loading_image: styles.image,
        });
    } catch (e) {
        debugLogger.warn('[LoadingOverlay] restore store patch failed', e);
    }
}

/**
 * WE 属性推送处理：解析三值 → store / DOM / localStorage 三同步。
 * 三个 key 都未出现在本次推送时早退，避免无关推送重复执行。
 */
export function useLoadingOverlayProperties(properties: WallpaperProperties): void {
    const hasLoadingKeys =
        properties.loadingFont !== undefined ||
        properties.loadingText !== undefined ||
        properties.loadingImage !== undefined;
    if (!hasLoadingKeys) return;

    const styles: LoadingOverlayStyles = {
        font: properties.loadingFont?.value?.trim() ?? '',
        text: properties.loadingText?.value?.trim() ?? '',
        image: properties.loadingImage?.value?.trim() ?? '',
    };

    applyLoadingOverlayStyle(styles);

    useConfigStore().$patch({
        loading_font: styles.font,
        loading_text: styles.text,
        loading_image: styles.image,
    });

    writeStorage(STORAGE_KEY_FONT, styles.font);
    writeStorage(STORAGE_KEY_TEXT, styles.text);
    writeStorage(STORAGE_KEY_IMAGE, styles.image);
}
