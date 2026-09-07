import { globalT } from '@/utils/i18n';
import { debugLogger } from '@/utils/logger';

import { EMPTY_TIME_TEXT } from './constants';
import { OPEN_METEO_TO_QWEATHER } from './types';

/** 风向角 → i18n key（每 45° 一档，共 8 个方向） */
const WIND_DIRECTIONS = [
    'weather_wind_north',
    'weather_wind_northeast',
    'weather_wind_east',
    'weather_wind_southeast',
    'weather_wind_south',
    'weather_wind_southwest',
    'weather_wind_west',
    'weather_wind_northwest',
];

/**
 * 将风向角度（0~360）转换为方向 i18n key
 */
export function windDirectionToText(windDirection: number): string {
    const dirIndex = Math.floor((windDirection + 22.5) / 45) % 8;
    return globalT(WIND_DIRECTIONS[dirIndex] ?? 'weather_no_data');
}

/** 夜间时段边界（小时）：18 点后、6 点前视为夜间 */
const NIGHT_START_HOUR = 18;
const NIGHT_END_HOUR = 6;

/**
 * 格式化时间（用于日出日落等时间显示）
 * @param timeString - 时间字符串
 * @returns 格式化后的时间字符串（HH:mm）
 */
export function formatTime(timeString: Date | string | undefined, showDate = false): string {
    if (!timeString) return EMPTY_TIME_TEXT;

    try {
        const date = timeString instanceof Date ? timeString : new Date(timeString);
        if (isNaN(date.getTime())) {
            const str = timeString instanceof Date ? '' : timeString;
            const timeMatch = str.match(/(\d{1,2}):(\d{1,2})/);
            if (timeMatch?.[1] && timeMatch?.[2]) {
                const hours = timeMatch[1].padStart(2, '0');
                const minutes = timeMatch[2].padStart(2, '0');
                return `${hours}:${minutes}`;
            }
            return str;
        }

        const hours = date.getHours().toString().padStart(2, '0');
        const minutes = date.getMinutes().toString().padStart(2, '0');
        const time = `${hours}:${minutes}`;
        if (!showDate) return time;

        const month = (date.getMonth() + 1).toString().padStart(2, '0');
        const day = date.getDate().toString().padStart(2, '0');
        return `${month}-${day} ${time}`;
    } catch (error) {
        debugLogger.error('[Weather] Failed to format time', { timeString, error });
        return timeString instanceof Date ? timeString.toISOString() : (timeString ?? EMPTY_TIME_TEXT);
    }
}

/**
 * 月相圆盘亮面 SVG path（viewBox 0 0 100 100，圆心 (50,50)，半径 48）
 * @param phase - 月相周期值 0~1（0=新月，0.25=上弦，0.5=满月，0.75=下弦），未知传负数
 * @returns 亮面区域 path，北半球惯例：盈月亮面在右、亏月在左；无效值返回空串
 */
export function moonPhaseLitPath(phase: number): string {
    if (!Number.isFinite(phase) || phase < 0 || phase >= 1) return '';

    const cx = 50;
    const cy = 50;
    const r = 48;
    const waxing = phase <= 0.5;
    // 亏月与盈月镜像，归一到盈月半周期后统一计算，再翻转两段弧的绕向
    const q = waxing ? phase : 1 - phase;
    // 界线椭圆 x 半径：cos>0 峨眉（界线弯向亮侧），cos<0 凸月（弯向暗侧）
    const cos = Math.cos(2 * Math.PI * q);
    const rx = (Math.abs(cos) * r).toFixed(2);
    const limbSweep = waxing ? 1 : 0;
    const terminatorSweep = waxing ? (cos >= 0 ? 0 : 1) : cos >= 0 ? 1 : 0;
    // 界线 x 半径为 0（上/下弦）时按 SVG 规范退化为直线，恰好得到半圆亮面
    return [
        `M ${cx} ${cy - r}`,
        `A ${r} ${r} 0 0 ${limbSweep} ${cx} ${cy + r}`,
        `A ${rx} ${r} 0 0 ${terminatorSweep} ${cx} ${cy - r}`,
        'Z',
    ].join(' ');
}

/**
 * 和风天气 moonPhase 文案（zh/en 均有）→ 月相周期值，取各月相中点；
 * 无法识别返回 -1（预览隐藏，仅显示文字）
 */
const MOON_PHASE_TEXT_VALUES: Record<string, number> = {
    新月: 0,
    娥眉月: 0.1875,
    蛾眉月: 0.1875,
    上弦月: 0.25,
    渐盈凸月: 0.375,
    满月: 0.5,
    渐亏凸月: 0.625,
    下弦月: 0.75,
    残月: 0.8125,
    'new moon': 0,
    'waxing crescent': 0.1875,
    'first quarter': 0.25,
    'waxing gibbous': 0.375,
    'full moon': 0.5,
    'waning gibbous': 0.625,
    'last quarter': 0.75,
    'waning crescent': 0.8125,
};

export function moonPhaseTextToValue(text: string): number {
    return MOON_PHASE_TEXT_VALUES[text.trim().toLowerCase()] ?? -1;
}

/**
 * 获取 Open-Meteo 天气代码对应的和风天气图标
 * @param weatherCode - Open-Meteo 天气代码
 * @param timeString - 时间字符串（用于区分白天/夜间图标）
 * @returns 和风天气图标编号
 */
export function getOpenMeteoIcon(weatherCode: number, timeString?: string): number {
    const defaultIcon = { day: 100, night: 150 };
    const iconMapping = OPEN_METEO_TO_QWEATHER[weatherCode] || defaultIcon;

    let isNight = false;
    if (timeString) {
        const time = new Date(timeString);
        const hour = time.getHours();
        isNight = hour >= NIGHT_START_HOUR || hour < NIGHT_END_HOUR;
    }

    return isNight ? iconMapping.night : iconMapping.day;
}

/** 与降雨相关的 Open-Meteo 天气代码 */
const RAIN_CODES = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99];
/** 与降雪相关的 Open-Meteo 天气代码 */
const SNOW_CODES = [71, 73, 75, 77, 85, 86];
/** 冻雨相关天气代码 */
const FREEZING_RAIN_CODES = [56, 57, 66, 67];
/** 冰雹相关天气代码 */
const HAIL_CODES = [77];

/**
 * 根据 Open-Meteo 天气代码推断降水类型
 * @param weatherCode - Open-Meteo 天气代码
 * @returns 降水类型文本
 */
export function getPrecipTypeFromCode(weatherCode: number): string {
    if (RAIN_CODES.includes(weatherCode)) {
        if (FREEZING_RAIN_CODES.includes(weatherCode)) {
            return globalT('weather_precip_type_freezing_rain');
        }
        if (HAIL_CODES.includes(weatherCode)) {
            return globalT('weather_precip_type_hail');
        }
        return globalT('weather_precip_type_rain');
    }
    if (SNOW_CODES.includes(weatherCode)) {
        return globalT('weather_precip_type_snow');
    }

    return globalT('weather_precip_type_none');
}
