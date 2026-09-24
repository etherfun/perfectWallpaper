/**
 * Slide module type definitions
 */

// DOM elements for picture info (queried lazily, not at module-load time)
export const pictures = {
    get picture_info(): HTMLElement {
        return document.querySelector('#picture_info') as HTMLElement;
    },
    get info(): HTMLElement {
        return document.querySelector('#picture_info .info') as HTMLElement;
    },
    get title(): HTMLElement {
        return document.querySelector('#picture_info .title') as HTMLElement;
    },
    get author(): HTMLElement {
        return document.querySelector('#picture_info .author') as HTMLElement;
    },
    get where(): HTMLElement {
        return document.querySelector('#picture_info .location') as HTMLElement;
    },
    get text(): HTMLElement {
        return document.querySelector('#picture_info .description') as HTMLElement;
    },
};

// 背景的 DOM 双层结构（#background-layer1/2 + blur 层）已由 renderer.ts 的
// canvas 原生渲染取代，backgroundLayers 状态与其类型一并移除。

// Photo info structure
export interface PhotoInfo {
    title: string;
    copyright: string;
    where: string;
    text: string;
}

// Wallpaper mode constants
export const WALLPAPER_MODE = {
    SINGLE: 1,
    RANDOM: 2,
    VIDEO: 3,
    BING: 4,
    LOREM_PICSUM: 5,
    NASA: 6,
    CIYUAN: 7,
    WINDOWS: 8,
    CUSTOM: 9,
} as const;
