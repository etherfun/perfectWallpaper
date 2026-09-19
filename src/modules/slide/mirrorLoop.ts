/**
 * 镜像循环唤醒调度（背景 HDR 用）
 *
 * 目标：过渡期间逐帧跟随，隐藏页/静止时既不空转也不停摆。
 *
 * ⚠️ 双唤醒只能用**代际令牌**判定谁该执行，不能用「是否已排程」布尔量：
 * loop 在返回前会重新排程，布尔量立刻被置回「已排程」，于是同代残留回调
 * 照样执行、每次唤醒又新挂 2 个 → 待处理回调指数增长，可见页 1 秒内打爆
 * 主线程（b1077a4 的整页卡死即此）。代际令牌下同代最多一次 onTick：
 * 谁先到谁执行，另一路（含跨帧残留）在 `id !== gen` 处直接作废。
 */

export interface MirrorLoopOptions {
    /** 每轮回调；返回值 = 下一轮期望延迟（0 = 下一帧 rAF，>0 = 定时器毫秒） */
    onTick: () => number;
    /** rAF 被暂停时的兜底延迟（ms）；<= 0 关闭兜底 */
    fallbackDelayMs?: number;
    /** 隐藏页 / 无 rAF 环境下的排程延迟（ms） */
    hiddenDelayMs?: number;
}

export interface MirrorLoop {
    /** 启动（重复调用无副作用） */
    start(): void;
    /** 停止并作废所有在途唤醒 */
    stop(): void;
    /** 立即重排（事件唤醒：0 = 回到逐帧）；未启动时忽略 */
    wake(delayMs?: number): void;
    isRunning(): boolean;
}

const DEFAULT_FALLBACK_DELAY = 250;
const DEFAULT_HIDDEN_DELAY = 500;

/** rAF 存在（测试环境可注入 globalThis.requestAnimationFrame 驱动） */
function hasRaf(): boolean {
    return typeof requestAnimationFrame === 'function';
}

function isHidden(): boolean {
    return typeof document !== 'undefined' && document.hidden === true;
}

export function createMirrorLoop(options: MirrorLoopOptions): MirrorLoop {
    const fallbackDelay = options.fallbackDelayMs ?? DEFAULT_FALLBACK_DELAY;
    const hiddenDelay = options.hiddenDelayMs ?? DEFAULT_HIDDEN_DELAY;
    let gen = 0;
    let running = false;

    function arm(delayMs: number): void {
        if (!running) return;
        const id = ++gen;
        const fire = (): void => {
            if (id !== gen || !running) return; // 同代已被其他唤醒消费 / 已停止
            const next = options.onTick();
            // onTick 内部可能已自行 wake()（代际前进）→ 不再重复排程
            if (gen === id) arm(next);
        };
        if (delayMs <= 0 && !isHidden() && hasRaf()) {
            requestAnimationFrame(fire);
            // rAF 在部分环境（隐藏页、合成器离屏）会被暂停，定时器兜底防停摆
            if (fallbackDelay > 0) setTimeout(fire, fallbackDelay);
        } else {
            const delay = delayMs > 0 ? delayMs : hiddenDelay;
            setTimeout(fire, isHidden() ? Math.max(delay, hiddenDelay) : delay);
        }
    }

    return {
        start(): void {
            if (running) return;
            running = true;
            arm(0);
        },
        stop(): void {
            running = false;
            gen++; // 作废全部在途回调
        },
        wake(delayMs = 0): void {
            if (!running) return;
            arm(delayMs);
        },
        isRunning(): boolean {
            return running;
        },
    };
}
