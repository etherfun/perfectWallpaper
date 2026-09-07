/**
 * 模块副作用：
 *   1. 把 4 个 wallpaperMedia* 监听器注册到 window
 *   2. 初始化 .play-pause/.prev/.next 控制按钮
 *
 * `import './bootstrap'` 触发，无导出。
 *
 * 控制按钮的 DOM 操作通过 registerDeferred 延后到 Vue mount 之后执行。
 *
 * 注册时机：WE 真实环境下 wallpaperRegister* 在 bundle 之前就绪，立即
 * 注册；dev-kit 预览（build:dev）里 dev-kit 脚本在 bundle 之后加载，
 * 模块执行时函数不存在，`?.` 会静默跳过——补一次 load 后重注册，
 * 否则 dev 预览的媒体链路（播放器/流体效果）永远收不到媒体事件。
 */
import { wallpaperMediaPlaybackListener } from './media/mediaPlaybackListener';
import { wallpaperMediaPropertiesListener } from './media/mediaPropertiesListener';
import { wallpaperMediaThumbnailListener } from './media/mediaThumbnailListener';
import { initPlayerControls } from './ui/controlsUI';
import { wallpaperMediaTimelineListener } from './ui/timeline';

let mediaListenersRegistered = false;

function registerMediaListeners(): void {
    if (mediaListenersRegistered) return;
    if (!window.wallpaperRegisterMediaPropertiesListener) return;
    window.wallpaperRegisterMediaThumbnailListener?.(wallpaperMediaThumbnailListener);
    window.wallpaperRegisterMediaTimelineListener?.(wallpaperMediaTimelineListener);
    window.wallpaperRegisterMediaPropertiesListener?.(wallpaperMediaPropertiesListener);
    window.wallpaperRegisterMediaPlaybackListener?.(wallpaperMediaPlaybackListener);
    mediaListenersRegistered = true;
}

registerMediaListeners();
if (document.readyState === 'complete') {
    registerMediaListeners();
} else {
    window.addEventListener('load', registerMediaListeners, { once: true });
}

initPlayerControls();
