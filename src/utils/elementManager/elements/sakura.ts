/**
 * 樱花相关 DOM 元素
 *
 * lazy getter：#sakura / #sakurashow 由 Sakura.vue 渲染，
 * 在 Vue mount 后才存在于 DOM 中。
 *
 * 注意必须以 getter 形式暴露：`{ sakura: lazyElements.sakura }` 的写法会在
 * 模块加载期（Vue mount 之前）立即求值，把 null 固化成普通属性——
 * elementManager/index.ts 用 getOwnPropertyDescriptors 合并，getter 能保留，
 * 普通值不能。此前就是这个问题导致 showSakura 的 show/hide 副作用
 * （makeCanvasFullScreen / makeCanvasHide / HDR 显示层重建）全部静默跳过。
 */
import { makeLazyIdMap } from '../lazyMap';

const lazyElements = makeLazyIdMap({
    sakura: 'sakura',
    sakurashow: 'sakurashow',
});

export const sakuraElements = {
    get sakura(): HTMLCanvasElement {
        return lazyElements.sakura as HTMLCanvasElement;
    },
    get sakurashow(): HTMLCanvasElement {
        return lazyElements.sakurashow as HTMLCanvasElement;
    },
};
