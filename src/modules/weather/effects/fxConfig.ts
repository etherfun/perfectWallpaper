/**
 * 天气特效可调参数集中配置
 *
 * 所有阈值/基数/剖面都收敛于此——调参、扩展现象不改逻辑代码。
 * 数组按强度等级（1 起）索引。
 */

import type { AmbientKind, PrecipType, Season } from './types';

// ===== 引擎 =====
export const FX_ENGINE = {
    /** 粒子预算向目标收敛速率（每秒，指数逼近系数） */
    budgetLerpRate: 2.4,
    /** 设备像素比上限（性能保护） */
    dprCap: 1.5,
    /** 密度系数钳制范围（用户滑条 20%~1000%） */
    densityClamp: [0.2, 10] as const,
    /** 单帧 dt 上限（秒），防切后台后暴冲 */
    maxDtSec: 0.05,
} as const;

// ===== 降水 =====
export const PRECIP = {
    /** 各类型/等级的粒子基数 */
    baseCount: {
        rain: [50, 100, 170, 260],
        snow: [60, 110, 180, 260],
        sleet: [70, 120, 190, 260],
        hail: [80, 110, 150, 190],
    } as Record<PrecipType, readonly number[]>,
    /** 下落速度 px/s（按等级） */
    rainSpeed: [520, 640, 780, 920],
    snowSpeed: [42, 58, 78, 102],
    hailSpeed: [700, 800, 900, 1000],
    /** 冰雹粒数量（雨滴数由 baseCount.hail 承担） */
    hailStoneCount: [10, 16, 24, 34],
    /** 雨夹雪中雨粒子占比 */
    sleetRainShare: 0.6,
    /** 雨滴落底触发水花的概率（按等级；0=不溅） */
    splashProbability: [0, 0.08, 0.16, 0.28],
    /** 积雪：上限、各级推进速率、消融速率 */
    snowMaxHeightPx: 26,
    snowRiseRate: [2, 3.5, 5, 7],
    snowMeltRate: 1.2,
} as const;

// ===== 风 =====
export const WIND = {
    /** 蒲福风级归一化上限 */
    maxLevel: 12,
    /** 风速归一化上限 km/h */
    maxSpeedKmh: 60,
    /** 无风向数据时的默认来向（西北风，吹向东南） */
    defaultFromDeg: 315,
    defaultStrength: 0.3,
    /** 氛围层起吹阈值：0 级风无氛围层，1 级起有少量 */
    ambientLevelMin: 1,
    ambientSpeedMinKmh: 1,
    /** 蒲福风级下限（km/h）：由风速推算风级用，索引 i 达标即 ≥ i+1 级 */
    beaufortThresholdsKmh: [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118],
    /** 风线（气流弧）起绘阈值（归一化风力） */
    streakStrengthMin: 0.55,
} as const;

// ===== 季节氛围层 =====
export const AMBIENT = {
    /** 季节 → 氛围种类（改表即改行为；null 表示该季无氛围层） */
    seasonTable: {
        spring: 'petals',
        summer: 'fireflies',
        autumn: 'dry-leaves',
        winter: 'snow-dust',
    } as Record<Season, AmbientKind | null>,
    /** 各氛围种类的粒子基数（按风力等级 1~3） */
    baseCount: {
        petals: [10, 16, 26],
        'green-leaves': [8, 12, 20],
        'dry-leaves': [8, 14, 22],
        fireflies: [12, 18, 26],
        'snow-dust': [60, 110, 170],
    } as Record<AmbientKind, readonly number[]>,
    /** 弱风时氛围层数量占比：索引 0=1 级风、1=2 级风；≥3 级为全量 */
    weakWindShares: [0.15, 0.35],
    /** 春季花瓣中嫩绿新叶的占比（其余为花瓣） */
    springLeafletShare: 0.3,
} as const;

// ===== 雾 / 沙尘 =====
export const ATMOS = {
    fogBlobBase: [4, 6, 8, 10],
    fogVeilAlpha: [0.04, 0.07, 0.1, 0.14],
    sandBaseCount: [70, 130, 210],
    sandVeilAlpha: [0.08, 0.14, 0.2],
    motesBaseCount: 14,
} as const;

// ===== 窗上雨滴（raindrop-fx WebGL2 渲染层） =====
// 选项面 = raindrop-fx 1.0.8 原版参数；此处只存原版参数的调校值，
// 以及宿主尺寸/密度 → 原版参数"值"的缩放常量（不引入新渲染参数）。
export const WINDOW_RAIN = {
    /** 同屏水珠数量上限（原版默认 2000；小面板防遮挡按面板面积调校） */
    spawnLimit: 30,
    /** 大水珠生成节奏（秒，除以密度系数；原版默认 [0.1,0.1]） */
    spawnIntervalBase: [0.9, 1.9],
    /** 微小凝结水珠生成速率基数（个/模拟秒，密度=100% 时；原版默认 500） */
    dropletsPerSecondsBase: 90,
    /** 水汽层：饱和/恢复所需秒数（原版默认 10；水珠划过擦除后约 mistTime 秒逐渐恢复） */
    mistTime: 5,
    /** 雾色 rgb（原版 mistColor 语义，近黑烟雾纱；alpha 由水汽滑条 0~100% 直接驱动） */
    mistColor: [0.01, 0.01, 0.01],
    /** 碰撞检测半径系数（原版建议 0.6~1.2）：越大越易合并成大水珠 */
    colliderSize: 1.1,
    /** 滑落判定比例（原版建议 0~1，越大水珠越容易挣脱阻力滑落；源码语义与直觉相反：maxResistance=lerp(spawnSize, 1-slipRate)²×4） */
    slipRate: 0.6,
    /** 重力加速度 px/s²（原版默认 2400） */
    gravity: 2400,
    // —— 宿主尺寸/密度缩放常量（只决定传给原版参数的值） ——
    /** 生成类参数按"画布面积/参考面积"缩放：参考尺寸、凝结速率面积指数 */
    areaRefWidth: 1280,
    areaRefHeight: 720,
    condensationAreaExponent: 0.7,
    /** 面板模式：生成间隔放大系数（降低小面积上的大水珠密度） */
    panelSpawnIntervalFactor: 1.6,
    /** 面板模式画布不透明度（保证文字可读） */
    panelCanvasOpacity: 0.85,
    /** 重力按宿主高度缩放的参考值与下限：小面板等比减慢滑落，观感与整窗一致 */
    gravityRefHeight: 720,
    gravityScaleMin: 0.35,
    /** 生成尺寸按宿主高度缩放：size=h×factor（水珠渲染宽≈1.5×size），再钳制到区间 */
    spawnSizeFactorMin: 0.1,
    spawnSizeFactorMax: 0.24,
    spawnSizeMin: [8, 14],
    spawnSizeMax: [70, 120],
    /** 凝结小珠尺寸按宿主高度缩放（下限系数）：小面板上颗粒成比例变细 */
    condensationSizeScaleMin: 0.35,
} as const;

// ===== 闪电 =====
export const LIGHTNING = {
    /** 两次雷击间隔 ms，按 thunder.intensity(1~3) 索引取 [min,max] 抖动 */
    intervalRangeMs: [
        [9000, 15000],
        [6000, 11000],
        [4000, 8000],
    ] as Array<readonly [number, number]>,
    /** 近雷基础概率，intensity 每升一级追加 */
    closeProbability: 0.35,
    closeProbabilityPerIntensity: 0.08,
    /** 双频闪概率 */
    doubleStrobeProbability: 0.45,
    strobeGapMs: 130,
    strobeBoltMs: 180,
    /** 全屏压暗峰值 alpha 与时序（快起缓落，避免突兀） */
    veilMaxAlpha: 0.25,
    veilRampMs: 90,
    veilDecayMs: 600,
    /** body class 持续时长（CSS 过渡：加 class 快、落 class 慢） */
    panelClassMs: 700,
    /** 枝状闪电几何参数 */
    boltTopPadPx: 30,
    boltGroundRatio: [0.5, 0.85] as const,
    boltSteps: [10, 18] as const,
    boltJitterX: 34,
    branchProbability: 0.5,
    branchMaxLengthRatio: 0.45,
} as const;

// ===== 阵风振荡器 =====
export const GUST = {
    basePeriodSec: 7,
    variancePeriodSec: 3.7,
    /** 阵风乘数波动幅度（乘数范围约 1±amplitude） */
    amplitude: 0.45,
    /** 雷暴时波动放大倍数 */
    thunderBoost: 1.8,
} as const;
