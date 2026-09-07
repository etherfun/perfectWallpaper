/**
 * 樱花画布尺寸控制
 *
 * 两个外部画布：
 *   - #sakura       WebGL 画布（preserveDrawingBuffer，直接显示）
 *   - #sakurashow   隐藏的 2D 快照缓冲（removesakura 一次性写入，
 *                   不再参与每帧渲染，永久 display:none）
 *
 * 关闭樱花时把两个画布尺寸置 0，释放位图内存。
 */

export function makeCanvasFullScreen(
    canvas: HTMLCanvasElement,
    canvasshow: HTMLCanvasElement
): void {
    canvas.style.display = '';
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    canvasshow.width = window.innerWidth;
    canvasshow.height = window.innerHeight;
}

export function makeCanvasHide(canvas: HTMLCanvasElement, canvasshow: HTMLCanvasElement): void {
    // 清空 2D 快照缓冲（必须在设 width=0 之前，否则坐标空间为 0）
    const ctx = canvasshow.getContext('2d');
    if (ctx) {
        ctx.clearRect(0, 0, canvasshow.width, canvasshow.height);
    }
    // 然后归零尺寸（清空内部 bitmap，释放显存/内存）
    canvas.width = 0;
    canvas.height = 0;
    canvasshow.width = 0;
    canvasshow.height = 0;
    // #sakura 的 display 由 v-show / 属性 handler 控制
    canvas.style.display = 'none';
}
