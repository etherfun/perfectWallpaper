/**
 * 天气特效框架单测
 *
 * 覆盖 conditions.ts 的规则表解析、季节/昼夜/风场判定与闪电剖面纯函数，
 * 以及各粒子插件的 applies/targetCount 预算行为。引擎（weatherFx.ts）
 * 依赖真实 canvas 2D，不在 node 环境测试。
 */
import { describe, expect, test } from 'vitest';

import { initSevenHourlyData } from '@/modules/weather/api/types';
import {
    generateBolt,
    getSeason,
    isDaytime,
    nextStrikeDelayMs,
    planStrike,
    resolveWeatherScene,
    resolveWind,
} from '@/modules/weather/effects/conditions';
import {
    DryLeavesSystem,
    FirefliesSystem,
    PetalsSystem,
    SnowDustSystem,
} from '@/modules/weather/effects/systems/ambient';
import {
    FogSystem,
    MotesSystem,
    SandSystem,
    WindStreaksSystem,
} from '@/modules/weather/effects/systems/atmosphere';
import { HailSystem, RainSystem, SnowSystem } from '@/modules/weather/effects/systems/precip';
import type { Rng } from '@/modules/weather/effects/types';
import type { WeatherData } from '@/modules/weather/types';

// ===== 测试数据工厂 =====
function makeData(overrides: Partial<WeatherData> = {}): WeatherData {
    return {
        updateTime: '',
        icon: '',
        temperature: '',
        feels: '',
        weathernow: '',
        windSpeed: '',
        humidity: '',
        temperature_max: '',
        temperature_min: '',
        feels_max: '',
        feels_min: '',
        wind: '',
        precip: '',
        precipcover: '',
        precipprob: '',
        snow: '',
        snowdepth: '',
        preciptype: '',
        windgust: '',
        visibility: '',
        solarradiation: '',
        uvindex: '',
        sunrise: '',
        sunset: '',
        moonphase: '',
        cloud: '',
        vis: '',
        dew: '',
        pressure: '',
        rangefeelstemperature: '',
        rangetemperature: '',
        obstime: '',
        windLv: '',
        air: '',
        weatherAlert: [],
        weatherAlertColor: '',
        sevenHourlyData: initSevenHourlyData(),
        ...overrides,
    };
}

/** 固定序列伪随机（按序消耗，末位重复兜底） */
function queueRng(values: number[]): Rng {
    let i = 0;
    return () => {
        const v = values[Math.min(i, values.length - 1)];
        i++;
        return v ?? 0.5;
    };
}

// ===== 规则表解析 =====
describe('resolveWeatherScene 规则表', () => {
    test('空数据 → 全空场景', () => {
        const scene = resolveWeatherScene(makeData(), new Date(2026, 8, 7, 12), null);
        expect(scene.precip).toBeNull();
        expect(scene.thunder).toBeNull();
        expect(scene.fog).toBeNull();
        expect(scene.sand).toBeNull();
        expect(scene.ambient).toBeNull();
        expect(scene.motes).toBe(false);
    });

    test('雷阵雨 302 = 雨 + 闪电；强雷阵雨 303 闪电强度更高', () => {
        const s302 = resolveWeatherScene(makeData({ icon: '302' }), new Date(), null);
        expect(s302.precip).toEqual({ type: 'rain', level: 3 });
        expect(s302.thunder).toEqual({ intensity: 2 });
        const s303 = resolveWeatherScene(makeData({ icon: '303' }), new Date(), null);
        expect(s303.thunder).toEqual({ intensity: 3 });
    });

    test('雷阵雨伴冰雹 304 = 冰雹 + 闪电', () => {
        const scene = resolveWeatherScene(makeData({ icon: '304' }), new Date(), null);
        expect(scene.precip).toEqual({ type: 'hail', level: 3 });
        expect(scene.thunder).toEqual({ intensity: 3 });
    });

    test('雪 403 暴雪为最高级；400 小雪为最低级', () => {
        expect(resolveWeatherScene(makeData({ icon: '403' }), new Date(), null).precip).toEqual({
            type: 'snow',
            level: 4,
        });
        expect(resolveWeatherScene(makeData({ icon: '400' }), new Date(), null).precip).toEqual({
            type: 'snow',
            level: 1,
        });
    });

    test('雨夹雪 404 → sleet（雨雪混下）', () => {
        expect(resolveWeatherScene(makeData({ icon: '404' }), new Date(), null).precip).toEqual({
            type: 'sleet',
            level: 2,
        });
    });

    test('雾 501 灰色；霾 502 黄色', () => {
        const fog = resolveWeatherScene(makeData({ icon: '501' }), new Date(), null);
        expect(fog.fog).toEqual({ level: 2, tint: 'gray' });
        const haze = resolveWeatherScene(makeData({ icon: '502' }), new Date(), null);
        expect(haze.fog).toEqual({ level: 2, tint: 'yellow' });
    });

    test('沙尘 503/507/508 分级 + 沙尘暴强风', () => {
        expect(resolveWeatherScene(makeData({ icon: '503' }), new Date(), null).sand).toEqual({
            level: 1,
        });
        expect(resolveWeatherScene(makeData({ icon: '507' }), new Date(), null).sand).toEqual({
            level: 2,
        });
        const severe = resolveWeatherScene(makeData({ icon: '508' }), new Date(), null);
        expect(severe.sand).toEqual({ level: 3 });
        expect(severe.thunder).toBeNull();
    });

    test('文本回退：无图标码时按 weathernow 关键词', () => {
        const lightRain = resolveWeatherScene(makeData({ weathernow: '小雨' }), new Date(), null);
        expect(lightRain.precip).toEqual({ type: 'rain', level: 1 });
        const sleet = resolveWeatherScene(makeData({ weathernow: '雨夹雪' }), new Date(), null);
        expect(sleet.precip).toEqual({ type: 'sleet', level: 2 });
        const sandstorm = resolveWeatherScene(makeData({ weathernow: '沙尘暴' }), new Date(), null);
        expect(sandstorm.sand).toEqual({ level: 3 });
    });

    test('preciptype 覆写：图标码丢失冰雹语义时以实况为准', () => {
        const scene = resolveWeatherScene(
            makeData({ icon: '499', preciptype: 'Hail' }),
            new Date(),
            null
        );
        expect(scene.precip?.type).toBe('hail');
    });

    test('实况降水量升档：小雨遇到 10mm 升为最高级', () => {
        const scene = resolveWeatherScene(
            makeData({ icon: '305', precip: '10' }),
            new Date(),
            null
        );
        expect(scene.precip).toEqual({ type: 'rain', level: 4 });
    });

    test('晴天白天 → 光尘；晴天夜间 → 无光尘', () => {
        const day = resolveWeatherScene(
            makeData({ icon: '100', sunrise: '06:00', sunset: '18:42' }),
            new Date(2026, 8, 7, 10),
            null
        );
        expect(day.motes).toBe(true);
        const night = resolveWeatherScene(
            makeData({ icon: '100', sunrise: '06:00', sunset: '18:42' }),
            new Date(2026, 8, 7, 20),
            null
        );
        expect(night.motes).toBe(false);
    });
});

// ===== 季节氛围层 =====
describe('季节氛围层', () => {
    test('春季：≥3 级风全量；1/2 级弱风少量(15%/35%)；0 级/无数据无', () => {
        const windy = resolveWeatherScene(
            makeData({ windLv: '4' }),
            new Date(2026, 3, 15, 12),
            null
        );
        expect(windy.ambient).toEqual({ kind: 'petals', level: 1, share: 1 });
        const stronger = resolveWeatherScene(
            makeData({ windLv: '8' }),
            new Date(2026, 3, 15, 12),
            null
        );
        expect(stronger.ambient).toEqual({ kind: 'petals', level: 2, share: 1 });
        // 1 级弱风：仍有少量花瓣（占比 15%）
        const weak = resolveWeatherScene(
            makeData({ windLv: '1' }),
            new Date(2026, 3, 15, 12),
            null
        );
        expect(weak.ambient).toEqual({ kind: 'petals', level: 1, share: 0.15 });
        // 2 级风：占比 35%
        const mild = resolveWeatherScene(
            makeData({ windLv: '2' }),
            new Date(2026, 3, 15, 12),
            null
        );
        expect(mild.ambient).toEqual({ kind: 'petals', level: 1, share: 0.35 });
        // 0 级风 / 无风力数据 → 无氛围层
        const calm = resolveWeatherScene(
            makeData({ windLv: '0' }),
            new Date(2026, 3, 15, 12),
            null
        );
        expect(calm.ambient).toBeNull();
        const noData = resolveWeatherScene(makeData(), new Date(2026, 3, 15, 12), null);
        expect(noData.ambient).toBeNull();
    });

    test('仅风速数据时按蒲福级推算弱风占比（8km/h ≈ 2 级 → 35%）', () => {
        const scene = resolveWeatherScene(
            makeData({ windSpeed: '8' }),
            new Date(2026, 3, 15, 12),
            null
        );
        expect(scene.ambient).toEqual({ kind: 'petals', level: 1, share: 0.35 });
    });

    test('秋季枯叶 / 冬季雪末', () => {
        const autumn = resolveWeatherScene(
            makeData({ windSpeed: '20' }),
            new Date(2026, 9, 15, 12),
            null
        );
        expect(autumn.ambient?.kind).toBe('dry-leaves');
        const winter = resolveWeatherScene(
            makeData({ windLv: '5' }),
            new Date(2026, 0, 15, 12),
            null
        );
        expect(winter.ambient?.kind).toBe('snow-dust');
    });

    test('夏季白天无氛围层；夏夜萤火虫', () => {
        const day = resolveWeatherScene(
            makeData({ windLv: '4', sunrise: '06:00', sunset: '18:00' }),
            new Date(2026, 6, 15, 12),
            null
        );
        expect(day.ambient).toBeNull();
        const night = resolveWeatherScene(
            makeData({ windLv: '4', sunrise: '06:00', sunset: '18:00' }),
            new Date(2026, 6, 15, 20),
            null
        );
        expect(night.ambient?.kind).toBe('fireflies');
    });

    test('南半球季节对调：4 月（北半球春）→ 南半球秋', () => {
        const scene = resolveWeatherScene(
            makeData({ windLv: '4' }),
            new Date(2026, 3, 15, 12),
            -30
        );
        expect(scene.ambient?.kind).toBe('dry-leaves');
    });

    test('降水/沙尘优先于氛围层', () => {
        const scene = resolveWeatherScene(
            makeData({ icon: '305', windLv: '5' }),
            new Date(2026, 3, 15, 12),
            null
        );
        expect(scene.precip).not.toBeNull();
        expect(scene.ambient).toBeNull();
    });
});

// ===== 风场回退链 =====
describe('resolveWind 回退链', () => {
    test('优先 Wind360s[0] 实际角度', () => {
        const wind = resolveWind(
            makeData({
                wind: '北风',
                sevenHourlyData: { ...initSevenHourlyData(), Wind360s: ['225'] },
            })
        );
        expect(wind.angleDeg).toBe(225);
    });

    test('无角度时回退风向文本（复合方向优先匹配）', () => {
        const wind = resolveWind(makeData({ wind: '西南风' }));
        expect(wind.angleDeg).toBe(225);
    });

    test('无任何风向数据 → 默认西北', () => {
        expect(resolveWind(makeData()).angleDeg).toBe(315);
    });

    test('风力归一化：windLv 12 → 1，windSpeed 30km/h → 0.5', () => {
        expect(resolveWind(makeData({ windLv: '12' })).strength).toBe(1);
        expect(resolveWind(makeData({ windSpeed: '30' })).strength).toBeCloseTo(0.5);
    });
});

// ===== 昼夜与季节 =====
describe('isDaytime / getSeason', () => {
    test('日出日落区间判定', () => {
        const data = makeData({ sunrise: '06:12', sunset: '18:42' });
        expect(isDaytime(data, new Date(2026, 8, 7, 10))).toBe(true);
        expect(isDaytime(data, new Date(2026, 8, 7, 20))).toBe(false);
    });

    test('无日出落数据 → 6~18 点兜底', () => {
        expect(isDaytime(makeData(), new Date(2026, 8, 7, 7))).toBe(true);
        expect(isDaytime(makeData(), new Date(2026, 8, 7, 23))).toBe(false);
    });

    test('气象季节 + 南半球对调', () => {
        expect(getSeason(new Date(2026, 3, 1), null)).toBe('spring');
        expect(getSeason(new Date(2026, 6, 1), null)).toBe('summer');
        expect(getSeason(new Date(2026, 9, 1), null)).toBe('autumn');
        expect(getSeason(new Date(2026, 0, 1), null)).toBe('winter');
        expect(getSeason(new Date(2026, 3, 1), -30)).toBe('autumn');
    });
});

// ===== 闪电剖面 =====
describe('planStrike / generateBolt / nextStrikeDelayMs', () => {
    test('近雷：压暗 + 枝状闪电 + close 面板 class', () => {
        const plan = planStrike(queueRng([0.1]), 2, 1000, 800);
        expect(plan.kind).toBe('close');
        expect(plan.veil).not.toBeNull();
        expect(plan.bolt).not.toBeNull();
        expect(plan.panelClass).toBe('pw-lightning-close');
        expect(plan.strobes.length).toBeGreaterThanOrEqual(1);
    });

    test('远雷：无压暗无闪电，仅组件轻微反光', () => {
        const plan = planStrike(queueRng([0.95]), 1, 1000, 800);
        expect(plan.kind).toBe('far');
        expect(plan.veil).toBeNull();
        expect(plan.bolt).toBeNull();
        expect(plan.panelClass).toBe('pw-lightning-far');
    });

    test('双频闪概率命中时 strobes 为两段', () => {
        const plan = planStrike(queueRng([0.1, 0.1]), 1, 1000, 800);
        expect(plan.strobes.length).toBe(2);
    });

    test('generateBolt：主干折线合法、分叉不超标', () => {
        const bolt = generateBolt(queueRng([0.5]), 1000, 800);
        expect(bolt.main.length).toBeGreaterThanOrEqual(2);
        const first = bolt.main[0] as [number, number];
        const last = bolt.main[bolt.main.length - 1] as [number, number];
        expect(last[1]).toBeGreaterThan(first[1]);
        expect(last[1]).toBeLessThanOrEqual(800);
        expect(bolt.branches.length).toBeLessThanOrEqual(2);
    });

    test('nextStrikeDelayMs：intensity 3 时区间为 4000~8000', () => {
        expect(nextStrikeDelayMs(queueRng([0]), 3)).toBe(4000);
        expect(nextStrikeDelayMs(queueRng([1]), 3)).toBe(8000);
        expect(nextStrikeDelayMs(queueRng([0]), 1)).toBe(9000);
    });
});

// ===== 粒子插件预算 =====
describe('粒子系统 applies / targetCount', () => {
    const baseScene = resolveWeatherScene(makeData(), new Date(2026, 8, 7, 12), null);

    test('雨系统：等级缩放 + 雨夹雪分摊 60%', () => {
        const rain = new RainSystem();
        expect(rain.applies(baseScene)).toBe(false);
        expect(rain.targetCount({ ...baseScene, precip: { type: 'rain', level: 1 } })).toBe(50);
        expect(rain.targetCount({ ...baseScene, precip: { type: 'rain', level: 4 } })).toBe(260);
        expect(rain.targetCount({ ...baseScene, precip: { type: 'sleet', level: 2 } })).toBe(72);
    });

    test('雪系统：雨夹雪分摊 40%', () => {
        const snow = new SnowSystem();
        expect(snow.targetCount({ ...baseScene, precip: { type: 'sleet', level: 2 } })).toBe(48);
    });

    test('冰雹系统：仅冰雹场景激活', () => {
        const hail = new HailSystem();
        expect(hail.applies({ ...baseScene, precip: { type: 'hail', level: 1 } })).toBe(true);
        expect(hail.applies({ ...baseScene, precip: { type: 'rain', level: 1 } })).toBe(false);
    });

    test('渲染分层：降水/大气在文字后（background），窗上水滴/闪电/氛围层在文字前（foreground）', async () => {
        const { RainSystem } = await import('@/modules/weather/effects/systems/precip');
        const { WindowRainSystem } = await import('@/modules/weather/effects/systems/window');
        const { ThunderSystem } = await import('@/modules/weather/effects/systems/thunder');
        expect(new RainSystem().layer).toBe('background');
        expect(new SnowSystem().layer).toBe('background');
        expect(new FogSystem().layer).toBe('background');
        expect(new WindowRainSystem().layer).toBe('foreground');
        expect(new ThunderSystem().layer).toBe('foreground');
        expect(new PetalsSystem().layer).toBe('foreground');
        // 窗上水滴仅雨/雨夹雪激活
        const win = new WindowRainSystem();
        expect(win.applies({ ...baseScene, precip: { type: 'rain', level: 2 } })).toBe(true);
        expect(win.applies({ ...baseScene, precip: { type: 'snow', level: 2 } })).toBe(false);
    });

    test('雾/沙尘/光尘/风线 applies', () => {
        const fog = new FogSystem();
        expect(fog.applies({ ...baseScene, fog: { level: 2, tint: 'gray' } })).toBe(true);
        const sand = new SandSystem();
        expect(sand.targetCount({ ...baseScene, sand: { level: 3 } })).toBe(210);
        const motes = new MotesSystem();
        expect(motes.applies({ ...baseScene, motes: true })).toBe(true);
        const streaks = new WindStreaksSystem();
        const windy = { ...baseScene, wind: { angleDeg: 225, strength: 0.9 } };
        expect(streaks.applies(windy)).toBe(true);
        // 有降水时不绘风线
        expect(streaks.applies({ ...windy, precip: { type: 'rain', level: 2 } })).toBe(false);
    });

    test('氛围层系统按 kind 匹配', () => {
        const petals = new PetalsSystem();
        expect(petals.applies({ ...baseScene, ambient: { kind: 'petals', level: 2 } })).toBe(true);
        expect(petals.targetCount({ ...baseScene, ambient: { kind: 'petals', level: 2 } })).toBe(
            16
        );
        // 弱风 share 缩减预算：1 级风 15% → round(10×0.15)=2
        expect(
            petals.targetCount({
                ...baseScene,
                ambient: { kind: 'petals', level: 1, share: 0.15 },
            })
        ).toBe(2);
        const dry = new DryLeavesSystem();
        expect(dry.applies({ ...baseScene, ambient: { kind: 'petals', level: 2 } })).toBe(false);
        const fireflies = new FirefliesSystem();
        expect(fireflies.applies({ ...baseScene, ambient: { kind: 'fireflies', level: 1 } })).toBe(
            true
        );
        const dust = new SnowDustSystem();
        expect(dust.applies({ ...baseScene, ambient: { kind: 'snow-dust', level: 3 } })).toBe(true);
    });
});
