# -*- coding: utf-8 -*-
"""补丁：滑落方向随机化（左/右/斜）+ 方向游走 + lint 修复"""
import io

# ===== 1. window.ts =====
path = 'src/modules/weather/effects/systems/window.ts'
src = io.open(path, encoding='utf-8').read()

# Runner 接口加 dirAngle
old = """    /** 微观钉扎-跳步：是否处于跳步中、跳步速度（px/s）与剩余时长（秒） */
    jerking: boolean;
    jerkV: number;
    jerkTimer: number;"""
new = """    /** 微观钉扎-跳步：是否处于跳步中、跳步速度（px/s）与剩余时长（秒） */
    jerking: boolean;
    jerkV: number;
    jerkTimer: number;
    /** 本段滑行的方向角（弧度，0=竖直向下，负=偏左，正=偏右） */
    dirAngle: number;"""
assert old in src, 'runner interface'
src = src.replace(old, new, 1)

# slip 触发时随机化方向
old = """                if (r.timer <= 0 && r.mass >= WINDOW_RAIN.slipMassThreshold) {
                    r.mode = 'slip';
                    r.timer = rand(0.4, 1.2);
                    r.jerking = false;
                    r.jerkTimer = 0;
                } else if (r.timer <= 0) {"""
new = """                if (r.timer <= 0 && r.mass >= WINDOW_RAIN.slipMassThreshold) {
                    r.mode = 'slip';
                    r.timer = rand(0.4, 1.2);
                    r.jerking = false;
                    r.jerkTimer = 0;
                    // 每段滑行随机换方向（可能偏左、偏右或接近竖直）
                    r.dirAngle = rand(-WINDOW_RAIN.slideDirMaxRad, WINDOW_RAIN.slideDirMaxRad);
                } else if (r.timer <= 0) {"""
assert old in src, 'slip dir randomize'
src = src.replace(old, new, 1)

# 跳步沿方向角移动 + 方向缓慢游走（替换纯竖直下坠）
old = """                if (r.jerking) {
                    r.y += r.jerkV * env.dt;
                    // 湿痕蒸发：只在实际移动时流失质量
                    r.mass -= WINDOW_RAIN.trailMassLoss * env.dt;"""
new = """                if (r.jerking) {
                    // 沿本段方向角移动，并带轻微游走（路径呈自然折线）
                    r.dirAngle += rand(-0.12, 0.12) * env.dt * 60 * 0.05;
                    const step = r.jerkV * env.dt;
                    r.x += Math.sin(r.dirAngle) * step;
                    r.y += Math.cos(r.dirAngle) * step;
                    // 湿痕蒸发：只在实际移动时流失质量
                    r.mass -= WINDOW_RAIN.trailMassLoss * env.dt;"""
assert old in src, 'jerk movement'
src = src.replace(old, new, 1)

# 边界：横向出界时折回（重随机方向并夹回面板内）
old = """            // 生命周期终点：出屏 / 质量耗尽
            if (r.y > env.height + 12 || r.mass < RUNNER_MIN_MASS) {"""
new = """            // 横向到边：夹回并换一个偏向面板内的方向
            if (r.x < 8) {
                r.x = 8;
                r.dirAngle = rand(0.1, WINDOW_RAIN.slideDirMaxRad);
            } else if (r.x > env.width - 8) {
                r.x = env.width - 8;
                r.dirAngle = rand(-WINDOW_RAIN.slideDirMaxRad, -0.1);
            }

            // 生命周期终点：出屏 / 质量耗尽
            if (r.y > env.height + 12 || r.mass < RUNNER_MIN_MASS) {"""
assert old in src, 'side bounce'
src = src.replace(old, new, 1)

# spawnRunner 加 dirAngle
old = """        return {
            x: rand(16, Math.max(17, env.width - 16)),
            y: rand(-60, env.height * 0.35),
            mass: rand(mMin, mMax),
            timer: rand(0.6, 2.4),
            mode: 'stall',
            jerking: false,
            jerkV: 0,
            jerkTimer: 0,
            deposit: 0,
        };"""
new = """        return {
            x: rand(16, Math.max(17, env.width - 16)),
            y: rand(-60, env.height * 0.35),
            mass: rand(mMin, mMax),
            timer: rand(0.6, 2.4),
            mode: 'stall',
            jerking: false,
            jerkV: 0,
            jerkTimer: 0,
            dirAngle: rand(-WINDOW_RAIN.slideDirMaxRad, WINDOW_RAIN.slideDirMaxRad),
            deposit: 0,
        };"""
assert old in src, 'spawnRunner dirAngle'
src = src.replace(old, new, 1)

io.open(path, 'w', encoding='utf-8', newline='\n').write(src)
print('window.ts patched')

# ===== 2. fxConfig: 滑行方向最大偏角 =====
path2 = 'src/modules/weather/effects/fxConfig.ts'
src2 = io.open(path2, encoding='utf-8').read()
old2 = """    /** 钉扎-跳步滑行：跳步速度范围（px/s），一顿一顿地跳才是真实手感 */
    jerkSpeedMin: 55,
    jerkSpeedMax: 175,"""
new2 = """    /** 钉扎-跳步滑行：跳步速度范围（px/s），一顿一顿地跳才是真实手感 */
    jerkSpeedMin: 55,
    jerkSpeedMax: 175,
    /** 滑落方向相对竖直的最大偏角（弧度，≈66°；可向左也可向右） */
    slideDirMaxRad: 1.15,"""
assert old2 in src2, 'fxConfig slideDir'
src2 = src2.replace(old2, new2, 1)
io.open(path2, 'w', encoding='utf-8', newline='\n').write(src2)
print('fxConfig patched')

# ===== 3. types.ts: CanvasImageSource no-undef 修复 =====
path3 = 'src/modules/weather/effects/types.ts'
src3 = io.open(path3, encoding='utf-8').read()
if 'eslint-disable-next-line no-undef' not in src3:
    old3 = """export interface RefractionSource {
    image: CanvasImageSource;"""
    new3 = """export interface RefractionSource {
    // eslint-disable-next-line no-undef -- CanvasImageSource 是 TS DOM 类型而非运行时全局
    image: CanvasImageSource;"""
    assert old3 in src3, 'types lint fix'
    src3 = src3.replace(old3, new3, 1)
    io.open(path3, 'w', encoding='utf-8', newline='\n').write(src3)
    print('types lint fixed')
