/**
 * 天气现象 → 特效场景 解析（纯函数，可单测）
 *
 * 设计为"声明式规则表 + 折叠解析"：
 *   - 新增现象 = 往 PRIMARY_RULES / TEXT_FALLBACK_RULES 加一条表项
 *   - 解析顺序：图标码规则（最权威）→ 文本关键词回退（无图标码 API）→
 *     preciptype 覆写（冰雹）→ 实况降水升档 → 风场 → 季节氛围层
 * 闪电剖面（planStrike / generateBolt / nextStrikeDelayMs）同样为纯函数，
 * 参数全部来自 fxConfig.LIGHTNING。
 */

import { globalT } from '@/utils/i18n';

import type { WeatherData } from '../types';
import { AMBIENT, LIGHTNING, WIND } from './fxConfig';
import type {
    AmbientKind,
    BoltPath,
    FogTint,
    PrecipType,
    Rng,
    Season,
    StrikePlan,
    WeatherScene,
} from './types';

// ============================================================
// 场景与规则表
// ============================================================

/** 单条规则的场景贡献（仅声明差异字段；sand 直接写等级数值） */
export interface SceneContribution {
    precip?: { type: PrecipType; level: number };
    thunder?: { intensity: number };
    fog?: { level: number; tint: FogTint };
    sandLevel?: number;
    motes?: boolean;
}

export interface ConditionRule {
    /** 和风 icon 码集合（命中任意即匹配） */
    codes?: readonly number[];
    /** weathernow 文本关键词（任意命中即匹配，不区分大小写） */
    text?: readonly string[];
    scene: SceneContribution;
}

function createEmptyScene(): WeatherScene {
    return {
        precip: null,
        thunder: null,
        fog: null,
        sand: null,
        ambient: null,
        motes: false,
        wind: { angleDeg: WIND.defaultFromDeg, strength: WIND.defaultStrength },
    };
}

/** 主要现象规则（图标码），顺序=特定→宽泛，首个命中即用 */
export const PRIMARY_RULES: readonly ConditionRule[] = [
    // —— 雷暴 / 冰雹（最特定）——
    { codes: [304], scene: { precip: { type: 'hail', level: 3 }, thunder: { intensity: 3 } } },
    { codes: [303], scene: { precip: { type: 'rain', level: 3 }, thunder: { intensity: 3 } } },
    { codes: [302, 351], scene: { precip: { type: 'rain', level: 3 }, thunder: { intensity: 2 } } },
    // —— 雨（按量级降序）——
    { codes: [308, 310, 311, 312, 317, 318], scene: { precip: { type: 'rain', level: 4 } } },
    { codes: [301, 307, 316], scene: { precip: { type: 'rain', level: 3 } } },
    { codes: [300, 306, 313, 315, 399], scene: { precip: { type: 'rain', level: 2 } } },
    { codes: [305, 309, 314], scene: { precip: { type: 'rain', level: 1 } } },
    // —— 雪 ——
    { codes: [403, 410], scene: { precip: { type: 'snow', level: 4 } } },
    { codes: [402, 409], scene: { precip: { type: 'snow', level: 3 } } },
    { codes: [401, 407, 408, 456, 457, 499], scene: { precip: { type: 'snow', level: 2 } } },
    { codes: [400], scene: { precip: { type: 'snow', level: 1 } } },
    // —— 雨夹雪 ——
    { codes: [404, 405, 406], scene: { precip: { type: 'sleet', level: 2 } } },
    // —— 沙尘 ——
    { codes: [508], scene: { sandLevel: 3 } },
    { codes: [507], scene: { sandLevel: 2 } },
    { codes: [503, 504], scene: { sandLevel: 1 } },
    // —— 雾霾 ——
    { codes: [510, 515], scene: { fog: { level: 4, tint: 'gray' } } },
    { codes: [509, 514], scene: { fog: { level: 3, tint: 'gray' } } },
    { codes: [502, 511, 512, 513], scene: { fog: { level: 2, tint: 'yellow' } } },
    { codes: [501], scene: { fog: { level: 2, tint: 'gray' } } },
    { codes: [500], scene: { fog: { level: 1, tint: 'gray' } } },
];

/** 文本关键词回退规则（无图标码的 API），顺序敏感（特定→宽泛） */
export const TEXT_FALLBACK_RULES: readonly ConditionRule[] = [
    { text: ['沙尘暴', 'sandstorm'], scene: { sandLevel: 3 } },
    { text: ['扬沙', '浮尘', '沙暴', 'blowing sand', 'dust'], scene: { sandLevel: 2 } },
    {
        text: ['冰雹', 'hail'],
        scene: { precip: { type: 'hail', level: 3 }, thunder: { intensity: 2 } },
    },
    { text: ['雨夹雪', '雨雪', 'sleet'], scene: { precip: { type: 'sleet', level: 2 } } },
    { text: ['沙', '尘'], scene: { sandLevel: 1 } },
    {
        text: ['雷', 'thunder'],
        scene: { precip: { type: 'rain', level: 3 }, thunder: { intensity: 2 } },
    },
    { text: ['暴雨', 'extreme rain', 'rainstorm'], scene: { precip: { type: 'rain', level: 4 } } },
    { text: ['大雨', 'heavy rain'], scene: { precip: { type: 'rain', level: 3 } } },
    { text: ['冻雨', 'freezing rain'], scene: { precip: { type: 'rain', level: 2 } } },
    {
        text: ['小雨', '毛毛雨', '细雨', 'drizzle', 'light rain'],
        scene: { precip: { type: 'rain', level: 1 } },
    },
    { text: ['阵雨', 'shower'], scene: { precip: { type: 'rain', level: 2 } } },
    { text: ['中雨', 'moderate rain'], scene: { precip: { type: 'rain', level: 2 } } },
    { text: ['雨', 'rain'], scene: { precip: { type: 'rain', level: 2 } } },
    { text: ['暴雪', 'heavy snow', 'snowstorm'], scene: { precip: { type: 'snow', level: 4 } } },
    { text: ['大雪'], scene: { precip: { type: 'snow', level: 3 } } },
    { text: ['阵雪', '中雪', 'snow showers'], scene: { precip: { type: 'snow', level: 2 } } },
    { text: ['雪', 'snow'], scene: { precip: { type: 'snow', level: 1 } } },
    { text: ['霾', 'haze'], scene: { fog: { level: 2, tint: 'yellow' } } },
    { text: ['雾', 'mist', 'fog'], scene: { fog: { level: 2, tint: 'gray' } } },
];

/** preciptype 覆写规则：实况降水类型与图标码冲突时以实况为准 */
export const PRECIPTYPE_OVERRIDE_RULES: readonly {
    keywords: readonly string[];
    type: PrecipType;
}[] = [{ keywords: ['hail', '雹'], type: 'hail' }];

// ============================================================
// 内部工具
// ============================================================

function parseIconCode(icon: string): number | null {
    const n = parseInt(icon, 10);
    return Number.isFinite(n) ? n : null;
}

function matchRule(
    rules: readonly ConditionRule[],
    iconCode: number | null,
    weatherText: string
): ConditionRule | null {
    const lowerText = weatherText.toLowerCase();
    for (const rule of rules) {
        if (iconCode !== null && rule.codes?.includes(iconCode)) return rule;
        if (rule.text?.some(k => lowerText.includes(k.toLowerCase()))) return rule;
    }
    return null;
}

/** 解析 HH:mm（兼容 Date ISO 串），返回当日分钟数；失败返回 null */
function parseDayMinutes(value: string | undefined): number | null {
    if (!value) return null;
    const m = value.match(/(\d{1,2}):(\d{2})/);
    if (!m?.[1] || !m[2]) return null;
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    if (!Number.isFinite(h) || !Number.isFinite(min)) return null;
    return h * 60 + min;
}

/** 昼夜判定：日出日落可用则用之，否则 6:00-18:00 兜底 */
export function isDaytime(data: WeatherData, now: Date): boolean {
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const sunrise = parseDayMinutes(data.sunrise);
    const sunset = parseDayMinutes(data.sunset);
    if (sunrise !== null && sunset !== null && sunset > sunrise) {
        return nowMin >= sunrise && nowMin < sunset;
    }
    return nowMin >= 6 * 60 && nowMin < 18 * 60;
}

/** 季节：本地月份气象季节；latitude<0 时南北半球对调 */
export function getSeason(now: Date, latitude: number | null): Season {
    const month = now.getMonth() + 1;
    let season: Season;
    if (month >= 3 && month <= 5) season = 'spring';
    else if (month >= 6 && month <= 8) season = 'summer';
    else if (month >= 9 && month <= 11) season = 'autumn';
    else season = 'winter';
    if (latitude !== null && latitude < 0) {
        const opposite: Record<Season, Season> = {
            spring: 'autumn',
            autumn: 'spring',
            summer: 'winter',
            winter: 'summer',
        };
        season = opposite[season];
    }
    return season;
}

/** 风向本地化文本 → 来向方位角（8 方向 45° 档）；未识别返回 null */
// 顺序敏感：必须先匹配复合方向（"西南风"含"南风"子串，先查短词会误判）
const WIND_TEXT_ORDER: Array<{ key: string; fromDeg: number }> = [
    { key: 'weather_wind_northeast', fromDeg: 45 },
    { key: 'weather_wind_southeast', fromDeg: 135 },
    { key: 'weather_wind_southwest', fromDeg: 225 },
    { key: 'weather_wind_northwest', fromDeg: 315 },
    { key: 'weather_wind_north', fromDeg: 0 },
    { key: 'weather_wind_east', fromDeg: 90 },
    { key: 'weather_wind_south', fromDeg: 180 },
    { key: 'weather_wind_west', fromDeg: 270 },
];

export function windTextToFromDeg(windText: string): number | null {
    if (!windText) return null;
    for (const entry of WIND_TEXT_ORDER) {
        if (windText.includes(globalT(entry.key))) return entry.fromDeg;
    }
    return null;
}

/**
 * 风场回退链：Wind360s[0]（和风/VC/Open-Meteo 均填充实际角度）
 * → data.wind 本地化文本 → 默认；风力：windLv/12 或 windSpeed/60 归一化
 */
export function resolveWind(data: WeatherData): { angleDeg: number; strength: number } {
    const hourly360 = data.sevenHourlyData?.Wind360s?.[0];
    const fromDeg = (() => {
        const n = parseInt(hourly360 ?? '', 10);
        if (Number.isFinite(n) && n >= 0 && n <= 360) return n % 360;
        return windTextToFromDeg(data.wind ?? '');
    })();

    const level = parseInt(data.windLv ?? '', 10);
    const speed = parseFloat(data.windSpeed ?? '');
    let strength: number = WIND.defaultStrength;
    if (Number.isFinite(level) && level > 0) {
        strength = Math.min(1, level / WIND.maxLevel);
    } else if (Number.isFinite(speed) && speed > 0) {
        strength = Math.min(1, speed / WIND.maxSpeedKmh);
    }

    return { angleDeg: fromDeg ?? WIND.defaultFromDeg, strength };
}

// ============================================================
// 闪电剖面（纯函数）
// ============================================================

/** 枝状闪电路径：顶部起点向下锯齿主干 + 随机分叉 */
export function generateBolt(rng: Rng, width: number, height: number): BoltPath {
    const stepsRange = LIGHTNING.boltSteps;
    const steps = stepsRange[0] + Math.floor(rng() * (stepsRange[1] - stepsRange[0] + 1));
    const groundRange = LIGHTNING.boltGroundRatio;
    const endY = height * (groundRange[0] + rng() * (groundRange[1] - groundRange[0]));
    let x = width * 0.1 + rng() * width * 0.8;
    let y = -LIGHTNING.boltTopPadPx;

    const main: Array<[number, number]> = [[x, y]];
    for (let i = 1; i <= steps; i++) {
        const remain = steps - i + 1;
        y += ((endY - y) / remain) * (0.6 + rng() * 0.8);
        x += (rng() * 2 - 1) * LIGHTNING.boltJitterX;
        main.push([x, y]);
    }

    const branches: Array<Array<[number, number]>> = [];
    for (let i = 2; i < main.length - 2; i++) {
        if (rng() > LIGHTNING.branchProbability || branches.length >= 2) continue;
        const node = main[i];
        if (!node) continue;
        const branch: Array<[number, number]> = [[node[0], node[1]]];
        let bx = node[0];
        let by = node[1];
        const dirX = rng() > 0.5 ? 1 : -1;
        const branchLen = Math.max(
            2,
            Math.floor((main.length - i) * LIGHTNING.branchMaxLengthRatio * (0.5 + rng() * 0.5))
        );
        for (let j = 0; j < branchLen; j++) {
            bx += dirX * (10 + rng() * LIGHTNING.boltJitterX);
            by += ((endY - by) / (branchLen - j + 1)) * (0.4 + rng() * 0.6);
            branch.push([bx, by]);
        }
        branches.push(branch);
    }

    return { main, branches };
}

/** 掷一次雷击计划（远近雷概率、频闪次数、压暗剖面） */
export function planStrike(rng: Rng, intensity: number, width: number, height: number): StrikePlan {
    const closeProbability = Math.min(
        0.9,
        LIGHTNING.closeProbability + (intensity - 1) * LIGHTNING.closeProbabilityPerIntensity
    );
    const isClose = rng() < closeProbability;

    const strobes: Array<{ startMs: number; durationMs: number }> = [
        { startMs: 0, durationMs: LIGHTNING.strobeBoltMs },
    ];
    if (rng() < LIGHTNING.doubleStrobeProbability) {
        strobes.push({
            startMs: LIGHTNING.strobeBoltMs + LIGHTNING.strobeGapMs,
            durationMs: LIGHTNING.strobeBoltMs * 0.7,
        });
    }
    const lastStrobe = strobes[strobes.length - 1];
    const strobesEnd = (lastStrobe?.startMs ?? 0) + (lastStrobe?.durationMs ?? 0);

    if (!isClose) {
        return {
            kind: 'far',
            strobes,
            bolt: null,
            veil: null,
            panelClass: 'pw-lightning-far',
            panelClassMs: LIGHTNING.panelClassMs,
            totalMs: strobesEnd,
        };
    }

    return {
        kind: 'close',
        strobes,
        bolt: generateBolt(rng, width, height),
        veil: {
            peak: LIGHTNING.veilMaxAlpha,
            rampMs: LIGHTNING.veilRampMs,
            decayMs: LIGHTNING.veilDecayMs,
        },
        panelClass: 'pw-lightning-close',
        panelClassMs: LIGHTNING.panelClassMs,
        totalMs: Math.max(strobesEnd, LIGHTNING.veilRampMs + LIGHTNING.veilDecayMs),
    };
}

/** 下一次雷击间隔（intensity 越高越频繁） */
export function nextStrikeDelayMs(rng: Rng, intensity: number): number {
    const range = LIGHTNING.intervalRangeMs[Math.min(Math.max(intensity, 1), 3) - 1];
    const min = range?.[0] ?? 9000;
    const max = range?.[1] ?? 15000;
    return min + rng() * (max - min);
}

// ============================================================
// 主解析入口
// ============================================================

/** 氛围层风力等级：strength <0.45 → 1，<0.7 → 2，否则 3 */
function ambientLevel(strength: number): number {
    if (strength < 0.45) return 1;
    if (strength < 0.7) return 2;
    return 3;
}

/**
 * 天气实况 → 特效场景。
 * @param data      天气 store 数据
 * @param now       当前时间（季节/昼夜判定，注入便于测试）
 * @param latitude  纬度（null=未知，按北半球处理），用于季节半球对调
 */
export function resolveWeatherScene(
    data: WeatherData,
    now: Date,
    latitude: number | null
): WeatherScene {
    const scene = createEmptyScene();
    const iconCode = parseIconCode(data.icon ?? '');

    // 1) 主现象：图标码优先，未命中再走文本关键词回退
    const primary =
        (iconCode !== null ? matchRule(PRIMARY_RULES, iconCode, '') : null) ??
        matchRule(TEXT_FALLBACK_RULES, null, data.weathernow ?? '');
    if (primary) {
        const c = primary.scene;
        if (c.precip) scene.precip = { ...c.precip };
        if (c.thunder) scene.thunder = { ...c.thunder };
        if (c.fog) scene.fog = { ...c.fog };
        if (c.sandLevel !== undefined) scene.sand = { level: c.sandLevel };
        if (c.motes) scene.motes = true;
    }

    // 2) 实况降水类型覆写（如 open-meteo 雹码被图标映射吞掉的情况）
    if (scene.precip) {
        const types = [data.preciptype ?? '', data.sevenHourlyData?.preciptype?.[0] ?? '']
            .join(',')
            .toLowerCase();
        for (const rule of PRECIPTYPE_OVERRIDE_RULES) {
            if (rule.keywords.some(k => types.includes(k.toLowerCase()))) {
                scene.precip = { type: rule.type, level: scene.precip.level };
                break;
            }
        }
        // 3) 实况降水量升档
        const mm = parseFloat(data.precip ?? '');
        if (Number.isFinite(mm) && mm > 0) {
            if (mm >= 8) scene.precip.level = Math.max(scene.precip.level, 4);
            else if (mm >= 2.5) scene.precip.level = Math.max(scene.precip.level, 3);
        }
    }

    // 4) 晴天白天光尘
    if (!scene.precip && !scene.fog && !scene.sand && iconCode === 100 && isDaytime(data, now)) {
        scene.motes = true;
    }

    // 5) 共享风场
    scene.wind = resolveWind(data);

    // 6) 季节氛围层：无降水/沙尘/雾 + 真实风力数据达标时按季节表叠加
    //    （只认 windLv/windSpeed 实数，默认兜底风力不算数；0 级风无氛围层，
    //     1/2 级弱风按 weakWindShares 给少量，≥3 级全量）
    const windLvNum = parseInt(data.windLv ?? '', 10);
    const windSpeedNum = parseFloat(data.windSpeed ?? '');
    const windOk =
        (Number.isFinite(windLvNum) && windLvNum >= WIND.ambientLevelMin) ||
        (Number.isFinite(windSpeedNum) && windSpeedNum >= WIND.ambientSpeedMinKmh);
    if (!scene.precip && !scene.sand && !scene.fog && windOk) {
        const kind: AmbientKind | null = AMBIENT.seasonTable[getSeason(now, latitude)];
        const night = !isDaytime(data, now);
        // 夏夜萤火虫；夏季白天无氛围层（晴天已有光尘）
        if (kind === 'fireflies' && !night) {
            scene.ambient = null;
        } else if (kind !== null) {
            scene.ambient = {
                kind,
                level: ambientLevel(scene.wind.strength),
                share: ambientWindShare(windLvNum, windSpeedNum),
            };
        }
    }

    return scene;
}

/** 风速 km/h → 蒲福风级（按 fxConfig 阈值表推算） */
function windSpeedToLevel(speed: number): number {
    let lv = 0;
    for (const threshold of WIND.beaufortThresholdsKmh) {
        if (speed >= threshold) lv++;
        else break;
    }
    return lv;
}

/** 弱风氛围数量占比：1 级风 15%、2 级风 35%，≥3 级全量（无风数据 0） */
function ambientWindShare(windLvNum: number, windSpeedNum: number): number {
    let lv: number;
    if (Number.isFinite(windLvNum) && windLvNum > 0) {
        lv = windLvNum;
    } else if (Number.isFinite(windSpeedNum) && windSpeedNum > 0) {
        lv = windSpeedToLevel(windSpeedNum);
    } else {
        return 0;
    }
    if (lv <= 1) return AMBIENT.weakWindShares[0] ?? 1;
    if (lv === 2) return AMBIENT.weakWindShares[1] ?? 1;
    return 1;
}
