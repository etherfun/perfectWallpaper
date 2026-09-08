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

// ===== 窗上雨滴（玻璃水珠层，雨/雨夹雪时叠加；质量驱动生命周期） =====
export const WINDOW_RAIN = {
    /** 静态水珠基数（按雨级） */
    beadBaseCount: [26, 46, 70, 100],
    /** 静态水珠出生质量范围（半径 = R_SCALE×√mass） */
    beadMass: [0.8, 3.0],
    /** 滑落水滴基数（按雨级） */
    runnerBaseCount: [2, 3, 5, 7],
    /** 滑落水滴出生质量范围（半径 = R_SCALE×√mass） */
    runnerMass: [2.5, 7],
    /** 停滞吸水后的滑落质量阈值 */
    slipMassThreshold: 4.2,
    /** 停滞吸附雾气增速（mass/s，吸到阈值触发滑落） */
    absorbRate: 0.9,
    /** 静态水珠呼吸式质量扰动（凝聚/蒸发） */
    mistRate: 0.06,
    /** 钉扎-跳步滑行：跳步速度范围（px/s），一顿一顿地跳才是真实手感 */
    jerkSpeedMin: 55,
    jerkSpeedMax: 175,
    /** 滑落方向相对竖直的最大偏角（弧度，≈66°；可向左也可向右） */
    slideDirMaxRad: 1.15,
    /** 跳步时长（秒）与跳步间钉住间隙（秒） */
    jerkDurationMin: 0.03,
    jerkDurationMax: 0.1,
    pinnedMin: 0.02,
    pinnedMax: 0.09,
    /** 跳步中水滴纵向拉伸（接触线滞后的形变感） */
    slideStretch: 1.28,
    /** 滑行质量流失（湿痕蒸发，mass/s，仅实际移动时流失） */
    trailMassLoss: 1.4,
    /** 滑行沉积小珠的期望频率（次/秒，仅跳步中）与每颗质量 */
    satelliteChance: 1.4,
    satelliteMass: 0.18,
    /** 吸收路径上静态小珠的判定半径倍数 */
    mergeRadiusFactor: 1.3,
    /** 静态小珠聚合到该质量即晋升为滑落水滴 */
    beadPromoteMass: 3.2,
    /** 滑痕残影链：单颗残影可见时长（秒）与峰值透明度（随年龄平方衰减） */
    residueLifetimeSec: 2.2,
    residueAlpha: 0.55,
    /** 残影初始半径 = 水滴半径 × 系数；蒸发后收缩到 × residueShrink */
    residueRadiusFactor: 0.8,
    residueShrink: 0.45,
    /** 残影盖印间距（px），保证连成一条粗水迹 */
    residueSpacingPx: 3,
    residueMax: 340,
    /** 折射透镜缩放：水滴内显示的背景区域 = 水滴直径 × zoom（翻转采样） */
    refractZoom: 2.4,
    /** 折射采样叠加透明度（滑落水滴；低值让文字可透过） */
    refractAlpha: 0.42,
    /** 静置水珠折射叠加透明度（更强，保证静置水珠可见） */
    refractAlphaStatic: 0.75,
    /** 静置水珠着色增益（边缘暗环/高光等 × 该系数） */
    shadeBoostStatic: 2.4,
    /** 形变：竖向拉伸基准、随机幅度上限、顶部收细上限 */
    shapeStretchBase: 1.12,
    shapeStretchRand: 0.55,
    shapeTailMax: 0.5,
    /** 每帧实时折射采样的滑落水滴上限 */
    refractRunnerCap: 24,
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
