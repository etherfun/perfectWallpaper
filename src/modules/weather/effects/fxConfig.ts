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
    /** 同屏水珠数量上限（原版默认 2000）：上限含滑落珠沿途掉的拖尾珠。
     *  同屏滑落珠 ≈ 生成速率 × 单颗过屏耗时（本配置下约 1.5s），名额过低会卡住生成器 */
    spawnLimit: 600,
    /** 大水珠生成节奏（秒，除以密度系数；原版默认 [0.1,0.1]）：
     *  gravity 提到 15000 后过屏只要 0.4s，同屏滑落珠 ≈ 生成速率 × 过屏耗时，
     *  故靠生成速率把数量补回来（[0.01,0.03] ≈ 50 颗/秒） */
    spawnIntervalBase: [0.01, 0.03],
    /** 生成间隔下限（秒，除以密度系数后仍不低于此值）：高密度滑条（d 可达 10）会把间隔
     *  压到几毫秒、瞬间灌满同屏名额，这里留一道闸。取值需低于 spawnIntervalBase，
     *  否则会把上面的生成速率整段吞掉 */
    spawnIntervalFloor: [0.008, 0.025] as const,
    /** 生成区向上扩出的高度比例（× 画布高度；0=原版：只在可视区内生成）。
     *  0.25 = 水珠还能从屏幕上缘之外约 1/4 屏高处开始生成，再滑进画面——
     *  否则水珠会凭空出现在画面中间，很出戏。只影响生成位置，不改变碰撞/越界判定。 */
    spawnTopMargin: 0.25,
    /** 微小凝结水珠生成速率基数（个/模拟秒，密度=100% 时；原版默认 500）：
     *  原版满屏都是细密小水珠，之前取 90 导致画面"太干净"、几乎没有小水珠。
     *  提到 350 向原版靠拢（再乘面积^0.7 与密度系数，adapter 上限 600） */
    dropletsPerSecondsBase: 350,
    /** 水汽层：饱和/恢复所需秒数（原版默认 10；水珠划过擦除后约 mistTime 秒逐渐恢复）。
     *  这个值直接决定"水渍感"能留多久——之前取 5 只有原版一半，水痕 5 秒就补平了，
     *  画面因此显得"太干净"。取回原版 10，擦出的水痕/水渍能挂 10 秒 */
    mistTime: 10,
    /** 雾色 rgb（原版 mistColor 语义） */
    mistColor: [0.01, 0.01, 0.01],
    /** 雾的**色调**强度：磨砂层的 background-color 不透明度上限（× 水汽滑条）。
     *  为什么必须有这一项：真实天气卡片自带 yakeli-effect（backdrop-filter 毛玻璃），
     *  我们的雾若只表现为"再加一层模糊"，就是 18px → 24px 的模糊叠模糊，在已糊的背板上
     *  几乎看不出差别（实测卡片上"没有雾的效果"）。原版 bg-mist.glsl 除模糊外还做
     *  `color.rgb += mistColor`，这里的 veil 补上那个色调分量，水汽才有"看得见"的浓度。
     *  且 veil 挂在**被 mask 的**上层，水珠擦过处 veil 一并消失 → 水痕比周围更透亮。 */
    frostVeilAlpha: 0.35,
    /** CSS 磨砂**底层**模糊半径 px（原版 `blurryBackground` 的角色）：不带 mask、**永不被擦除**。
     *  这就是"最低值"——水珠和水痕擦掉的只是上层，擦再多遍也只回到这一层基础模糊，
     *  不会变成完全无雾的清晰区（原版雾=0 时看到的也正是基础模糊背景）。
     *  · 设为 0 = 关闭（水痕会一路擦到完全清晰，即改前的行为） */
    frostBaseBlurPx: 6,
    /** CSS 磨砂**上层**（雾）模糊半径 px（原版 `mistBackground` 的角色）：带 mask 会被水珠擦掉。
     *  与底层叠加后雾处的等效模糊 ≈ √(base² + mist²) ≈ 17px，与改前单层 18px 观感接近 */
    frostMistBlurPx: 16,
    /** 雾 mask 更新间隔 ms（雾变化缓慢，30Hz 足够且 dataURL 编码开销 ~1ms） */
    maskUpdateMs: 33,
    /** 折射源模糊级数（水珠折射采样，0~log2(背景尺寸)；原版默认 3）：
     *  水珠内部折射的就是这张模糊背景，越接近背后磨砂层的模糊程度（mistBlurPx=18px）
     *  越不像"贴上去的锐利玻璃片"，故取 4 */
    backgroundBlurSteps: 4,
    /** 水珠边缘平滑区间（原版默认 [0.96,0.99] 几乎等于硬边）。放宽会让边缘羽化，
     *  但同时**放大水珠的可见尺寸**（实测 alpha>0.376 的可见面积：0.96→1 是 0.033、
     *  0.7→1 是 0.099、0.55→1 是 0.132），所以只取一小档 [0.85,1]（≈0.075）。
     *  真正让水珠"融进背景"的不是这条边，而是折射内容与背景对齐（见 refraction.ts 的裁切） */
    smoothRaindrop: [0.85, 1] as const,
    /** 水珠不透明度（0~1，1=完全遮住背后内容；上游无此参数，本项目的透明叠加层新增）：
     *  rgb 仍是完整折射色，只缩放 alpha，所以 <1 是"按比例与背后内容混合"（更通透），
     *  不是把水珠压暗。透明层叠在壁纸 DOM 上时，稍降一点能明显减轻"贴片感"。 */
    dropOpacity: 0.8,
    /** 雾擦除残留下限（0~1）：擦除是 dst = dst·(1-a) + floor·a，0 即原版（核心处雾归零）。
     *  正常情况下应保持 0——"擦不到 0"由 frostBaseBlurPx 那层永不被擦的基础模糊提供，
     *  那是结构化的一层，比在这里留一个逐像素灰底更干净。此参数仅作为额外微调保留。 */
    mistEraseFloor: 0,
    /** 擦除边缘平滑区间（原版默认 [0.93,1.0]）：它同时管两件事——
     *  水珠对雾/凝结层的擦除强度，以及 CSS 磨砂层 mask 上给水珠挖的孔。
     *  取回原版 [0.93,1]：只有水珠核心擦得动，擦出的是一条**窄水痕**；
     *  之前放宽到 [0.6,1] 会让整个水珠范围内都被抹平，那才是"太干净、不像水渍"的主因。
     *  孔洞边缘的柔和度不必靠这里——底层基础模糊（frostBaseBlurPx）已经保证了孔边不硬 */
    raindropEraserSize: [0.93, 1] as const,
    /** 碰撞检测半径系数（原版建议 0.6~1.2）：越大越易合并成大水珠 */
    colliderSize: 1.1,
    /** 滑落判定比例（原版建议 0~1，越大水珠越容易挣脱阻力滑落；源码语义与直觉相反：maxResistance=lerp(spawnSize, 1-slipRate)²×4）
     *  取满 1.0：maxResistance 降到 spawnSizeMin²×4，滑落概率 = (尺寸/spawnSizeMin)²/4——
     *  尺寸达到 2×spawnSizeMin 的水珠恒定滑落，最小尺寸的珠单次重掷也有 25%。
     *  注意另有上游特性：质量只减不增（蒸发+split 掉拖尾），所以老珠的滑落概率只会变低，
     *  合并是唯一重新变大的途径——这也是"重拖尾"有害的原因（见 trailDropDensity） */
    slipRate: 1,
    /** 阻力重掷间隔（秒，原版默认 [0.1,0.4]）：每次重掷才决定下一段是滑落还是停顿，
     *  缩短到 [0.08,0.2] 让停顿更短、滑落更连续（观感上从"一顿一顿"变成"淌下来"） */
    motionInterval: [0.08, 0.2] as const,
    /** 拖尾珠质量密度（原版默认 0.2，推荐 0.1~0.3）：拖尾珠质量=(size×density)²，
     *  density 只决定**重量/寿命**（渲染宽度只由 size 决定）。0.25 让沿途残留的小珠
     *  挂 1.2~3 秒再蒸发，水痕上能看到"留下的小水渍"而不是一晃就没了 */
    trailDropDensity: 0.25,
    /** 拖尾珠生成距离间隔（原版默认 [20,30]）——**必须明显大于拖尾珠的渲染宽度**，
     *  否则一颗滑落珠沿途掉下的珠子彼此重叠，用 exclusion 混合连成"从上到下一串水珠"。
     *  [90,150]：过屏（约 820px）掉 5~9 颗（比之前的 3~6 颗更密，水痕更像"沿途水渍"），
     *  而间距 90~150px 仍远大于珠宽（约 22~34px），互不接触、不会重新连成串 */
    trailDistance: [90, 150] as const,
    /** 拖尾珠尺寸（原版默认 [0.3,0.5]，占滑落珠渲染宽的比例）：[0.18,0.28] 让沿途珠子
     *  明显小于主珠，既留下看得见的水渍又不会"拖着一串自己" */
    trailDropSize: [0.18, 0.28] as const,
    /** 重力加速度 px/s²（原版默认 2400）：直接决定滑落**速度**。
     *  实测（H=800 画布，全程 800px）——过屏耗时中位 / 速度中位：
     *    2400 → 1.02s / 505px/s（原版 demo 同画布实测 2.18s / 208px/s）
     *    6000 → 0.62s / 678   12000 → 0.45s / 1044   24000 → 0.35s / 1329
     *  15000 ≈ 过屏中位 0.40s、p10 0.18s，落在"100~400ms 滑到底部"的观感区间。
     *  代价：过屏耗时 ∝ 1/√gravity，同屏滑落珠数量随之下降，故生成速率要一起提（见下） */
    gravity: 15000,
    /** 横向游走比例（原版默认 [0,0.1]）：源码里 vx = |vy| × shifting，横向速度正比于下落速度，
     *  所以重力提高几倍后原本很微弱的横向偏移会变成肉眼可见的斜着淌。按速度等比收窄。 */
    xShifting: [0, 0.03] as const,
    /** 滑落珠掉拖尾珠的质量门槛（× spawnSizeMin²）：上游硬编码 mass≥1000，隐含假设
     *  生成尺寸 60~100（mass 3600+）。本项目生成尺寸按宿主缩放，卡片尺寸下 mass 只有
     *  121~324，硬编码门槛会让拖尾珠**永远不生成**（实测 0 颗）→ 水渍感全无。
     *  0.3 = 只要比最小生成珠稍大就能掉拖尾珠，与上游"所有生成珠都能掉"的关系一致 */
    trailMinMassFactor: 0.3,
    /** 每秒蒸发质量（原版建议 10~30）——注意单位是"质量/秒"，而质量 ∝ 尺寸²：
     *  适配器会按宿主比例的**平方**缩放它（见 raindropFxAdapter hostScale），
     *  这样小画布上水珠与拖尾珠的寿命才与整窗一致（否则卡片上拖尾珠 0.03 秒就没了）。 */
    evaporate: 20,
    // —— 宿主尺寸/密度缩放常量（只决定传给原版参数的值） ——
    /** 生成类参数按"画布面积/参考面积"缩放：参考尺寸、凝结速率面积指数 */
    areaRefWidth: 1280,
    areaRefHeight: 720,
    condensationAreaExponent: 0.7,
    /** 面板模式：生成间隔放大系数（面板是凝结层堆积的主要现场，不再放大生成间隔） */
    panelSpawnIntervalFactor: 1,
    /** 重力按宿主高度缩放的参考值与下限：小面板等比减慢滑落，观感与整窗一致 */
    gravityRefHeight: 720,
    gravityScaleMin: 0.35,
    /** 生成尺寸按画布**短边**缩放（水珠渲染宽≈1.5×size）：短边 720px 时正好还原库默认
     *  [60,100]（≈90~150px），更小则等比缩小、下限 [8,14]。
     *  只按高度缩放会在窄面板上失控：560px 宽的面板照样生成 105~180px 水珠 = 1/3 画面宽，
     *  非常突兀，故改用 min(宽,高) 做基准。 */
    spawnSizeDefault: [60, 100] as const,
    sizeRefShortSide: 720,
    spawnSizeFloor: [8, 14] as const,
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
