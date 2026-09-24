/**
 * Background styles and transition effects
 *
 * 原先把 transition 曲线 / Fit 模式写成 DOM 图层的 CSS 属性；背景改为 canvas
 * 原生渲染后，这里只做配置换算（委托给 renderer.ts 的绘制规格/缓动曲线），
 * 加上与图层无关的切换间隔计算。
 */

import { useConfigStore } from '@/stores/config';

import { debugLogger } from '../../utils/logger';
import { setFitFromConfig, setTransitionCurve } from './renderer';

const config = useConfigStore();

/** Get switch interval based on speed setting or custom input */
export function getSwitchInterval(): number {
    const speed = config.speed;
    if (String(speed) === 'custom') {
        const customInterval = Number(config.switch_interval_input);
        // 验证输入值：如果是 NaN 或小于等于0，使用默认值 60秒
        if (isNaN(customInterval) || customInterval <= 0) {
            debugLogger.warn(
                `无效的custom切换间隔: ${config.switch_interval_input}，使用默认值60秒`
            );
            return 60000;
        }
        return customInterval * 1000;
    }
    return calculate(Number(speed));
}

const SPEED_TO_SECONDS: Record<number, number> = {
    0.5: 30,
    1: 60,
    2: 5 * 60,
    3: 10 * 60,
    4: 30 * 60,
    5: 60 * 60,
};

/** Calculate switch interval from speed setting */
export function calculate(t: number): number {
    return (SPEED_TO_SECONDS[t] ?? 60) * 1000;
}

/** Switch transition effect：曲线解析进渲染器（bgEasing.ts，与原 CSS 曲线同语义） */
export function TransitionSwith(): void {
    setTransitionCurve(
        config.transition_mode,
        config.transition_mode_choose_0 as unknown as number,
        config.transition_mode_choose_1 as unknown as number,
        config.transition_mode_choose_4 as unknown as string
    );
}

/** Apply background style：bg_style/bgs/bgx/bgy → 渲染器 Fit 规格 */
export function applyBackgroundStyle(): void {
    setFitFromConfig(config.bg_style, config.bgs, config.bgx, config.bgy);

    // Clear body background styles（历史遗留：更早版本把背景写在 body 上）
    document.body.style.backgroundRepeat = '';
    document.body.style.backgroundSize = '';
    document.body.style.backgroundPosition = '';
    document.body.style.backgroundImage = '';
}
