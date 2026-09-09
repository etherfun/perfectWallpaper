<!--
  Weather.vue — 天气组件（真 Vue 化）
  替换原 src/weather/* 模块 + index.html 中预置的 #weather 主面板。

  架构：
    - useWeatherStore（Pinia）为唯一状态源，提供 data / address / ui 等响应式状态
    - 模板直接绑定响应式数据，不再使用 elementManager DOM 写入
    - 预警 / 小时详情 tooltip 改为模板驱动（alertTip / hourlyTip ref），
      不再使用命令式 tooltip 模块
    - API 层（qweather/openmeteo 等）为纯函数 fetcher，由 store 编排调用
-->

<template>
    <div id="weather" ref="weatherRootRef" v-show="ui.visible">
        <div class="weather-container">
            <!-- 加载 / 错误状态 -->
            <div v-if="ui.loading" class="weather-loading">{{ $t('weather_loading') }}</div>
            <div v-else-if="ui.error" class="weather-error" style="color: #ff6b6b">
                {{ ui.error }}
            </div>

            <template v-else>
                <div class="weather-left">
                    <div class="weather-icon" id="weatherIcon" v-html="iconSvg"></div>
                    <div class="weather-temp" id="weatherTemp">
                        {{ data.temperature }}{{ unit.temp || '℃' }}
                    </div>
                    <div class="weather-text" id="weatherText">{{ data.weathernow }}</div>
                    <div v-if="showFeels" class="weather-feels" id="weatherFeels">
                        {{ $t('weather_feels_label') }} {{ data.feels }}{{ unit.temp || '℃' }}
                    </div>
                    <div v-if="showCity" class="weather-city" id="weatherCity">
                        {{ address.cityname }}
                    </div>
                </div>
                <div class="weather-right">
                    <div class="weather-right-content">
                        <!-- 主信息行 -->
                        <div class="weather-main-row">
                            <div class="weather-info-item temp-range" id="weatherTempRange">
                                {{ data.temperature_max }} ~ {{ data.temperature_min }}℃
                            </div>
                            <div
                                v-if="showHumidity"
                                class="weather-info-item humidity"
                                id="weatherHumidity"
                            >
                                {{ $t('weather_humidity_label') }}{{ data.humidity }}%
                            </div>
                            <div class="weather-info-item wind-direction" id="weatherWindDirection">
                                {{ data.wind }}
                            </div>
                            <div
                                v-if="showWindLevel"
                                class="weather-info-item wind-level"
                                id="weatherWindLevel"
                            >
                                {{ data.windLv }}{{ $t('weather_wind_level_label') }}
                            </div>
                            <div
                                v-if="showWindSpeed"
                                class="weather-info-item wind-speed"
                                id="weatherWindSpeed"
                            >
                                {{ data.windSpeed }}{{ unit.wind || 'km/h' }}
                            </div>
                            <div
                                v-if="showVisibility"
                                class="weather-info-item visibility"
                                id="weatherVisibility"
                            >
                                {{ $t('weather_visibility_label') }}{{ data.vis
                                }}{{ unit.vis || 'km' }}
                            </div>
                        </div>
                        <!-- 详情行 -->
                        <div v-if="showDetailRow" class="weather-detail-row" id="weatherDetailRow">
                            <div class="weather-detail-item uv-index" id="weatherUvIndex">
                                {{ $t('weather_uv_label') }}{{ data.uvindex }}
                            </div>
                            <div v-if="showCloud" class="weather-info-item cloud" id="weatherCloud">
                                {{ $t('weather_cloud_label') }}{{ data.cloud }}%
                            </div>
                            <div class="weather-detail-item sunrise" id="weatherSunrise">
                                {{ $t('weather_sunrise_label') }}{{ formatTime(data.sunrise) }}
                            </div>
                            <div class="weather-detail-item sunset" id="weatherSunset">
                                {{ $t('weather_sunset_label') }}{{ formatTime(data.sunset) }}
                            </div>
                            <div
                                v-if="showMoonphase"
                                class="weather-detail-item moonphase"
                                id="weatherMoonphase"
                            >
                                <svg
                                    v-if="moonPreviewPath"
                                    class="moonphase-preview"
                                    viewBox="0 0 100 100"
                                    aria-hidden="true"
                                >
                                    <circle class="moon-dark" cx="50" cy="50" r="48" />
                                    <path class="moon-lit" :d="moonPreviewPath" />
                                </svg>
                                <span>{{ data.moonphase }}</span>
                            </div>
                        </div>
                        <!-- 空气质量 / 预警行 -->
                        <div v-if="showAirRow" class="weather-air-row" id="weatherAirRow">
                            <div class="weather-air-item air-quality" id="weatherAirQuality">
                                {{ $t('weather_air_quality_label') }}
                            </div>
                            <div class="weather-air-item air-value" id="weatherAirValue">
                                {{ airQualityText }}
                            </div>
                            <div
                                v-if="alertHtml"
                                class="weather-alert-container"
                                id="weatherAlertContainer"
                            >
                                {{ $t('weather_alert_label') }}
                                <div class="weather-alert-items-warp">
                                    <div class="weather-alert-items">
                                        <span
                                            v-for="a in alertItems"
                                            :key="a.alert"
                                            class="weather-alert-item"
                                            :style="{
                                                color: `rgb(${a.color})`,
                                                fontWeight: 'bold',
                                                marginRight: '10px',
                                            }"
                                            :data-id="a.ids.join(',')"
                                            @mouseenter="onAlertEnter($event, a.alert)"
                                            @mousemove="onAlertMove"
                                            @mouseleave="onAlertLeave"
                                            >{{ a.alert }}</span
                                        >
                                    </div>
                                </div>
                            </div>
                        </div>
                        <!-- 降水/温度切换容器 -->
                        <div
                            v-if="showPrecip"
                            class="weather-precip-container"
                            id="weatherPrecipContainer"
                        >
                            <div
                                class="precip-label"
                                id="weatherPrecipLabel"
                                :class="{ animate: isLabelAnimating }"
                                :data-display-type="precipDisplayType"
                                :data-i18n="precipLabelKey"
                            >
                                {{ precipLabel }}
                            </div>
                            <div class="precip-content">
                                <div class="precip-times" id="weatherPrecipTimes">
                                    <span
                                        v-for="(t, i) in hourlyTimes"
                                        :key="'t' + i"
                                        class="precip-time-cell"
                                        :class="{ hovered: hoveredIndex === i }"
                                        @mouseenter="onHourlyEnter($event, i)"
                                        @mousemove="onHourlyMove"
                                        @mouseleave="onHourlyLeave"
                                    >
                                        {{ t }}
                                    </span>
                                </div>
                                <div class="precip-values" id="weatherPrecipValues">
                                    <span
                                        v-for="(v, i) in displayedValues"
                                        :key="'v' + i"
                                        :class="[
                                            'precip-value-cell',
                                            displayedCellClass,
                                            { hovered: hoveredIndex === i },
                                            valuesPhase === 'out'
                                                ? 'fade-out'
                                                : valuesPhase === 'in'
                                                  ? 'fade-in'
                                                  : '',
                                        ]"
                                        @mouseenter="onHourlyEnter($event, i)"
                                        @mousemove="onHourlyMove"
                                        @mouseleave="onHourlyLeave"
                                    >
                                        {{ v }}
                                    </span>
                                </div>
                            </div>
                        </div>
                        <!-- 每日提示 -->
                        <div v-if="tip" class="weather-tip" id="weatherTip">
                            {{ tip }}
                        </div>
                    </div>
                </div>
            </template>
        </div>
    </div>

    <!-- 天气预警 tooltip（模板驱动，结构对齐旧 #weatherAlerttooltipCardTemplate） -->
    <div
        ref="alertTooltipRef"
        id="weatherAlertTooltip"
        class="weather-tooltip"
        :class="{ show: alertTip.show, glow: alertTip.show }"
        :style="{ left: alertTip.pos.left, top: alertTip.pos.top }"
    >
        <div class="tooltip-cards-container">
            <div
                v-for="(a, i) in alertTip.alerts"
                :key="a.id || i"
                class="tooltip-card glow"
                :style="{ '--alert-color': a.color }"
            >
                <div class="tooltip-header">
                    <div class="left">
                        <div class="tooltip-title">{{ a.alert }}</div>
                        <div class="sender">{{ a.sender }}</div>
                        <div class="tooltip-time">
                            <span class="text">{{ formatTime(a.releaseTime, true) }}</span>
                            <span class="state">{{ $t(`weather_alert_${a.status}`) }}</span>
                        </div>
                        <div class="tooltip-event">
                            <div class="event-severity">
                                <span class="severity-badge">{{
                                    $t(`weather_alert_severity_${a.level}`) || a.level
                                }}</span>
                            </div>
                            <div class="event-timing">
                                <span class="start" data-i18n="weather_alert_start_time">
                                    <span class="time">{{ formatTime(a.startTime, false) }}</span>
                                </span>
                                <br />
                                <span class="end" data-i18n="weather_alert_expect_end_time">
                                    <span class="time">{{ formatTime(a.endTime, false) }}</span>
                                </span>
                            </div>
                        </div>
                    </div>
                    <div class="tooltip-icon">
                        <template v-if="isIconUrl(alertIconCode(a))"
                            ><img :src="alertIconCode(a)" alt=""
                        /></template>
                        <template v-else
                            ><span
                                class="tooltip-icon-svg"
                                v-html="alertIconSvg(alertIconCode(a))"
                            ></span
                        ></template>
                    </div>
                </div>
                <div class="tooltip-headline">{{ a.title }}</div>
                <div class="tooltip-description">{{ a.description }}</div>
                <div class="tooltip-criteria">{{ a.criteria }}</div>
                <div v-if="a.instruction" class="tooltip-instructions">
                    <strong data-i18n="weather_alert_action">{{
                        $t('weather_alert_action')
                    }}</strong>
                    <ol>
                        <li v-for="(line, li) in a.instruction.split('\n')" :key="li">
                            {{ line }}
                        </li>
                    </ol>
                </div>
                <div class="tooltip-source">{{ a.source }}</div>
            </div>
        </div>
    </div>

    <!-- 小时详情 tooltip（模板驱动） -->
    <div
        ref="hourlyTooltipRef"
        id="weatherHourlyTooltip"
        role="document"
        :class="{ show: hourlyTip.show }"
        :style="{ left: hourlyTip.pos.left, top: hourlyTip.pos.top }"
    >
        <div class="popup-main" v-if="hourlyTip.index >= 0">
            <div>
                <div class="big-icon" id="pIcon">
                    <div id="pIconImg" class="icon-box" v-html="hourlyIconSvg"></div>
                    <div>
                        <div class="big-temp" id="pTemp">
                            {{ data.sevenHourlyData.Temps[hourlyTip.index] || '--'
                            }}{{ unit.temp || '℃' }}
                        </div>
                    </div>
                </div>
            </div>
            <div>
                <!-- 标题行：所悬停时次 + 现象（气温在左侧大字展示，不重复） -->
                <div class="popup-header">
                    <span class="popup-time">{{
                        data.sevenHourlyData.Times[hourlyTip.index] || '--:--'
                    }}</span>
                    <span class="popup-cond">{{
                        data.sevenHourlyData.Texts[hourlyTip.index] ||
                        $t('weather_tooltip_default_weather')
                    }}</span>
                </div>
                <div class="details-grid">
                    <div class="detail-item">
                        <div class="detail-label">
                            {{ $t('weather_tooltip_relative_humidity') }}
                        </div>
                        <div class="detail-value" id="pHumidity">
                            {{ data.sevenHourlyData.Humidities[hourlyTip.index] || '--'
                            }}<span class="detail-unit">%</span>
                        </div>
                    </div>
                    <div class="detail-item">
                        <div class="detail-label">
                            {{ $t('weather_tooltip_precipitation_rate') }}
                        </div>
                        <div class="detail-value" id="pPrecip">
                            {{ data.sevenHourlyData.Pops[hourlyTip.index] || '--'
                            }}<span class="detail-unit">%</span> /
                            {{ data.sevenHourlyData.Precips[hourlyTip.index] || '--'
                            }}<span class="detail-unit">mm</span>
                        </div>
                    </div>
                    <div class="detail-item">
                        <div class="detail-label">{{ $t('weather_tooltip_pressure') }}</div>
                        <div class="detail-value" id="pPressure">
                            {{ data.sevenHourlyData.Pressures[hourlyTip.index] || '--'
                            }}<span class="detail-unit">hPa</span>
                        </div>
                    </div>
                    <div class="detail-item">
                        <div class="detail-label">{{ $t('weather_tooltip_cloud_cover') }}</div>
                        <div class="detail-value" id="pClouds">
                            {{ data.sevenHourlyData.Clouds[hourlyTip.index] || '--'
                            }}<span class="detail-unit">%</span>
                        </div>
                    </div>
                    <div class="detail-item">
                        <div class="detail-label">{{ $t('weather_tooltip_dew_point') }}</div>
                        <div class="detail-value" id="pDew">
                            {{ data.sevenHourlyData.Dews[hourlyTip.index] || '--'
                            }}<span class="detail-unit">°C</span>
                        </div>
                    </div>
                    <div class="detail-item">
                        <div class="detail-label">{{ $t('weather_tooltip_wind_direction') }}</div>
                        <div class="detail-value" id="pWindDir">
                            {{ data.sevenHourlyData.Winds[hourlyTip.index] || '--' }} /
                            {{ data.sevenHourlyData.Wind360s[hourlyTip.index] || '--'
                            }}<span class="detail-unit">°</span>
                        </div>
                    </div>
                    <div class="detail-item">
                        <div class="detail-label">{{ $t('weather_tooltip_wind_level') }}</div>
                        <div class="detail-value" id="pWindLv">
                            {{ data.sevenHourlyData.WindLvs[hourlyTip.index] || '--' }}
                        </div>
                    </div>
                    <div class="detail-item">
                        <div class="detail-label">{{ $t('weather_tooltip_wind_speed') }}</div>
                        <div class="detail-value" id="pWindSpeed">
                            {{ data.sevenHourlyData.WindSpeeds[hourlyTip.index] || '--'
                            }}<span class="detail-unit">m/s</span>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * 天气组件脚本（store 驱动）
 *  - 所有响应式数据 / UI 状态 / 降水切换来自 useWeatherStore
 *  - 条件显示由 config.weather_api_choose 的允许列表 computed 驱动
 *  - 图标 v-html 绑定 getIconSvg() 结果（watch data.icon）— SVG 来源为本地
 *    qweather-icons 资源（受信任），已在 getIconSvg 缓存层限制路径；此处
 *    仅渲染受信任来源，预警 HTML 由 formatters.generateAlertHTML 经
 *    escapeHtml 消毒后产出
 *  - 预警 / 小时详情 tooltip 改为模板驱动（见下方模板）
 */

import { computed, ref, useTemplateRef, watch } from 'vue';
import { storeToRefs } from 'pinia';

import { useConfigStore } from '@/stores/config';
import { registerDeferred } from '@/utils/deferredScheduler';

import {
    API_ICUFREE,
    API_OPENMETEO,
    API_QWEATHER,
    API_VISUALCROSSING,
    API_YIKETIANQI,
    EMPTY_ICON_CODE,
} from './constants';
import { resolveWeatherScene } from './effects/conditions';
import { startRefractionSourceTracking } from './effects/refraction';
import { updateRaindropFx } from './effects/raindropFxAdapter';
import {
    setWeatherFxEnabled,
    setWeatherFxDensity,
    setWeatherFxTarget,
    setWeatherScene,
} from './effects/weatherFx';
import { getIconSvg, iconSvgPath } from './icons';
import { useWeatherStore } from './store';
import { formatTime, moonPhaseLitPath } from './utils';
import { tooltipPosition } from './tooltipPosition';
import type { WeatherScene } from './effects/types';

const config = useConfigStore();
const store = useWeatherStore();
// Pinia setup store 返回的 reactive/ref 需用 storeToRefs 保持响应式，直接解构会丢失响应
const { data, address, ui, currentHourlyField } = storeToRefs(store);

// 允许列表常量（与原 updaters.ts 保持一致）
const API_WITH_FEELS = [API_QWEATHER, API_YIKETIANQI, API_VISUALCROSSING, API_OPENMETEO];
const API_WITH_CITY = [API_QWEATHER, API_ICUFREE, API_YIKETIANQI, API_VISUALCROSSING];
const API_WITH_HUMIDITY = [API_QWEATHER, API_YIKETIANQI, API_VISUALCROSSING, API_OPENMETEO];
const API_WITH_WIND_LEVEL = [API_QWEATHER, API_ICUFREE];
const API_WITH_WIND_SPEED = [API_QWEATHER, API_YIKETIANQI, API_VISUALCROSSING, API_OPENMETEO];
const API_WITH_VISIBILITY = [API_QWEATHER];
const API_WITH_DETAIL = [API_QWEATHER, API_YIKETIANQI, API_VISUALCROSSING, API_OPENMETEO];
const API_WITH_CLOUD = [API_QWEATHER, API_VISUALCROSSING, API_OPENMETEO];
const API_WITH_MOON = [API_QWEATHER, API_VISUALCROSSING];
const API_WITH_AIR = [API_QWEATHER, API_ICUFREE, API_YIKETIANQI];
const API_WITH_PRECIP = [API_QWEATHER, API_VISUALCROSSING, API_OPENMETEO];
const API_ICON_FETCH = [API_QWEATHER, API_VISUALCROSSING, API_OPENMETEO];

const api = computed(() => config.weather_api_choose ?? 0);

const showFeels = computed(() => API_WITH_FEELS.includes(api.value));
const showCity = computed(() => API_WITH_CITY.includes(api.value));
const showHumidity = computed(() => API_WITH_HUMIDITY.includes(api.value));
const showWindLevel = computed(() => API_WITH_WIND_LEVEL.includes(api.value));
const showWindSpeed = computed(() => API_WITH_WIND_SPEED.includes(api.value));
const showVisibility = computed(() => API_WITH_VISIBILITY.includes(api.value));
const showDetailRow = computed(() => API_WITH_DETAIL.includes(api.value));
const showCloud = computed(() => API_WITH_CLOUD.includes(api.value));
const showMoonphase = computed(() => API_WITH_MOON.includes(api.value));
// 月相预览：按周期值（0=新月，0.5=满月）绘制亮面；未知值 path 为空则只显示文字
const moonPreviewPath = computed(() => moonPhaseLitPath(data.value.moonphaseValue ?? -1));
const showAirRow = computed(() => API_WITH_AIR.includes(api.value));
const showPrecip = computed(() => API_WITH_PRECIP.includes(api.value));

const unit = computed(() => store.unitConfig);

// tooltip 容器改为模板 ref，避免 document.getElementById 破坏封装/SSR 竞态
const alertTooltipRef = useTemplateRef<HTMLElement>('alertTooltipRef');
const hourlyTooltipRef = useTemplateRef<HTMLElement>('hourlyTooltipRef');

const iconSvg = ref('');
// 预警图标缓存（icon 码 → svg 文本），用于 tooltip 右侧图标
const alertIconCache = ref<Record<string, string>>({});
function isIconUrl(icon: string): boolean {
    return icon.startsWith('http') || icon.startsWith('data:') || icon.startsWith('/');
}
// 解析预警图标码：优先 eventType.code，回退到 icon 字段（QWeather 两者值一致）
function alertIconCode(a: { code: string; icon: string }): string {
    return a.code || a.icon || '';
}
function alertIconSvg(icon: string): string {
    if (!icon || isIconUrl(icon)) return '';
    const cached = alertIconCache.value[icon];
    if (cached !== undefined) return cached;
    // 预警图标仅有普通版（无 -fill），优先取非 fill，失败再试 -fill
    void getIconSvg(iconSvgPath(icon, false)).then(svg => {
        if (svg) {
            alertIconCache.value = { ...alertIconCache.value, [icon]: svg };
        } else {
            void getIconSvg(iconSvgPath(icon, true)).then(svg2 => {
                alertIconCache.value = { ...alertIconCache.value, [icon]: svg2 || '' };
            });
        }
    });
    return '';
}
watch(
    () => data.value.icon,
    async icon => {
        if (!icon) return;
        if (!API_ICON_FETCH.includes(api.value)) return;
        const svg = await getIconSvg(iconSvgPath(icon, true));
        iconSvg.value = svg || (await getIconSvg(iconSvgPath(EMPTY_ICON_CODE, true)));
    },
    { immediate: true }
);

// 预警图标预加载：数据到达即 fetch，对齐主图标 watch(data.value.icon) 模式，
// 避免依赖 hover 时 alertIconCache 响应式重渲染的不确定性
watch(
    () => data.value.weatherAlert,
    alerts => {
        if (!alerts?.length) return;
        if (!API_ICON_FETCH.includes(api.value)) return;
        for (const a of alerts) {
            const code = alertIconCode(a);
            if (!code || alertIconCache.value[code] !== undefined) continue;
            void getIconSvg(iconSvgPath(code, false)).then(svg => {
                if (svg) {
                    alertIconCache.value = { ...alertIconCache.value, [code]: svg };
                } else {
                    void getIconSvg(iconSvgPath(code, true)).then(svg2 => {
                        alertIconCache.value = { ...alertIconCache.value, [code]: svg2 || '' };
                    });
                }
            });
        }
    },
    { immediate: true }
);

const airQualityText = computed(() => store.airQualityText);
// 保留 alertHtml 兼容（若外部仍用），但模板已改 v-for 不再依赖 v-html
const alertHtml = computed(() => store.alertHtml);
const alertItems = computed(() => store.alertItems);
const tip = computed(() => store.tip);
const hourlyIconSvg = computed(() => {
    if (hourlyTip.value.index < 0) return iconSvg.value;
    const code = data.value.sevenHourlyData.Icons[hourlyTip.value.index];
    if (code && alertIconCache.value[code]) return alertIconCache.value[code] as string;
    return iconSvg.value;
});

// 降水/温度切换（直接复用 store 的派生 + 本地动画状态）
// 两段式替换动画：label 脉冲 + 数值 fade-out(0.25s 上浮淡出) → 完全隐藏后换值 →
// fade-in(0.25s 自下方上浮就位，见 _weather.scss .precip-value-cell / precip-value-rise)
// store 侧仅做布尔翻转与防抖，视图侧用本地 displayedValues / displayedCellClass 延迟换值以保留动画
const precipLabel = computed(() => store.precipLabel);
const precipLabelKey = computed(() => store.precipLabelKey);
const precipDisplayType = computed(() => store.precipDisplayType);
const precipCellClass = computed(() => store.precipCellClass);
const hourlyTimes = computed(() => store.hourlyTimes);
const hourlyValues = computed(() => store.hourlyValues);

// 本地动画状态：label 脉冲 + 数值两段式
const isLabelAnimating = ref(false);
const valuesPhase = ref<'idle' | 'out' | 'in'>('idle');
const displayedValues = ref<string[]>([...store.hourlyValues]);
const displayedCellClass = ref<string>(store.precipCellClass);

// 非切换引起的数据刷新（如首次加载）直接同步，不走动画。
// 注意：字段切换时 hourlyValues（computed）也会变化，且本 watcher 先于下方
// currentHourlyField watcher 执行，必须用 syncedField 识别并让位，否则数值会在
// fade-out 前被直接换新，两段式过渡动画失效（表现为瞬间换值）。
let syncedField = currentHourlyField.value;
watch(
    () => store.hourlyValues,
    newVals => {
        if (currentHourlyField.value !== syncedField) return;
        if (valuesPhase.value !== 'idle' || isLabelAnimating.value) return;
        displayedValues.value = [...newVals];
        displayedCellClass.value = store.precipCellClass;
    },
    { deep: true }
);

watch(currentHourlyField, () => {
    syncedField = currentHourlyField.value;
    if (!data.value.sevenHourlyData?.Times?.length) {
        displayedValues.value = [...store.hourlyValues];
        displayedCellClass.value = store.precipCellClass;
        return;
    }
    isLabelAnimating.value = true;
    valuesPhase.value = 'out';
    const nextValues = [...store.hourlyValues];
    const nextClass = store.precipCellClass;
    // 换值必须等 fade-out 完全走完（SCSS .precip-value-cell.fade-out 0.25s），
    // 提前换文本会看到“先变字、再补上浮”；260ms 留出定时器抖动余量
    window.setTimeout(() => {
        displayedValues.value = nextValues;
        displayedCellClass.value = nextClass;
        valuesPhase.value = 'in';
        window.setTimeout(() => {
            valuesPhase.value = 'idle';
            // 动画期间被跳过的数据刷新在这里兜底同步
            displayedValues.value = [...store.hourlyValues];
            displayedCellClass.value = store.precipCellClass;
        }, 300);
    }, 260);
    window.setTimeout(() => {
        isLabelAnimating.value = false;
    }, 300);
});

// ===== 模板驱动 tooltip 状态 =====
const alertTip = ref<{
    show: boolean;
    pos: { left: string; top: string };
    alerts: typeof data.value.weatherAlert;
}>({ show: false, pos: { left: '0px', top: '0px' }, alerts: [] });
const hourlyTip = ref<{ show: boolean; pos: { left: string; top: string }; index: number }>({
    show: false,
    pos: { left: '0px', top: '0px' },
    index: -1,
});
// 降水/温度轮播条：悬停列高亮（时间格 + 同列数值格联动）
const hoveredIndex = ref(-1);

let alertHideTimer: number | null = null;
function onAlertEnter(e: MouseEvent, name: string): void {
    if (alertHideTimer) {
        clearTimeout(alertHideTimer);
        alertHideTimer = null;
    }
    if (name === '' || name === '一切正常') return;
    const matched = data.value.weatherAlert.filter(a => a.alert === name);
    // 旧链路在 mouseenter 时同步驱动图标 fetch 并在 then 中 innerHTML；
    // 这里改为触发缓存，v-html 的二次响应式更新会带出图标，避免首帧空白
    for (const a of matched) {
        // 预警图标使用预警码（eventType.code），与本地 QWeather-Icons 中按码命名的 SVG 一致；
        // 回退到 icon 字段（QWeather 两者值一致），避免 eventType.code 缺失时图标空白
        const icon = alertIconCode(a);
        if (icon && alertIconCache.value[icon] === undefined) {
            void getIconSvg(iconSvgPath(icon, false)).then(svg => {
                if (svg) {
                    alertIconCache.value = { ...alertIconCache.value, [icon]: svg };
                } else {
                    void getIconSvg(iconSvgPath(icon, true)).then(svg2 => {
                        alertIconCache.value = { ...alertIconCache.value, [icon]: svg2 || '' };
                    });
                }
            });
        }
    }
    alertTip.value = {
        show: true,
        pos: tooltipPosition(e, alertTooltipRef.value),
        alerts: matched,
    };
}
function onAlertMove(e: MouseEvent): void {
    if (!alertTip.value.show) return;
    alertTip.value.pos = tooltipPosition(e, alertTooltipRef.value);
}
function onAlertLeave(): void {
    alertTip.value.show = false;
    // 延时 250ms 再清数据，避免鼠标短暂离开再移回时的闪烁（对齐旧 hideTooltipAfter）
    if (alertHideTimer) clearTimeout(alertHideTimer);
    alertHideTimer = window.setTimeout(() => {
        if (!alertTip.value.show) alertTip.value.alerts = [];
        alertHideTimer = null;
    }, 250);
}
function onHourlyEnter(e: MouseEvent, i: number): void {
    hoveredIndex.value = i;
    const svg = data.value.sevenHourlyData.Icons[i];
    if (svg !== undefined && !alertIconCache.value[svg]) {
        void getIconSvg(iconSvgPath(svg, true)).then(s => {
            alertIconCache.value = { ...alertIconCache.value, [svg]: s || '' };
        });
    }
    hourlyTip.value = {
        show: true,
        pos: tooltipPosition(e, hourlyTooltipRef.value),
        index: i,
    };
}
function onHourlyMove(e: MouseEvent): void {
    if (!hourlyTip.value.show) return;
    hourlyTip.value.pos = tooltipPosition(e, hourlyTooltipRef.value);
}
function onHourlyLeave(): void {
    hoveredIndex.value = -1;
    hourlyTip.value.show = false;
}

// ===== 天气彩蛋特效（统一场景引擎驱动） =====
// 季节/昼夜在数据刷新时重估（各 API 自动刷新间隔 15~60min，足够及时）
const fxLatitude = computed(() => {
    const n = parseFloat(address.value.latitude);
    return Number.isFinite(n) ? n : null;
});
const fxScene = computed(() => resolveWeatherScene(data.value, new Date(), fxLatitude.value));

// 显示目标：默认限制在天气面板区域内，勾选"全屏显示"后覆盖全屏
const weatherRootRef = useTemplateRef<HTMLElement>('weatherRootRef');
// 窗上水滴折射源：追踪壁纸背景图（轮播/切换自动跟随）。
// Background 组件在模板中靠后挂载，用 deferredScheduler 等挂载完成后启动。
registerDeferred('weather:fx-refraction-source', () => {
    startRefractionSourceTracking();
});
// 窗上水珠层：GL 库（raindrop-fx）优先，引擎 2D 层自动回退
function syncWindowRainFx(scene: WeatherScene | null): void {
    const enabled = config.weather_fx_enabled !== false && ui.value.visible;
    const isRain = enabled && (scene?.precip?.type === 'rain' || scene?.precip?.type === 'sleet');
    updateRaindropFx({
        active: isRain,
        mode: config.weather_fx_fullscreen ? 'fullscreen' : 'panel',
        host: weatherRootRef.value ?? null,
        density: (config.weather_fx_density ?? 100) / 100,
        mist: Math.max(0, Math.min(1, (config.weather_fx_mist ?? 30) / 100)),
    });
}

watch(
    [() => config.weather_fx_fullscreen, weatherRootRef],
    ([fullscreen, el]) => {
        setWeatherFxTarget(fullscreen ? 'fullscreen' : 'panel', el ?? null);
        syncWindowRainFx(fxScene.value);
    },
    { immediate: true, flush: 'post' }
);

watch(
    fxScene,
    scene => {
        if (config.weather_fx_enabled === false || !ui.value.visible) {
            setWeatherScene(null);
        } else {
            setWeatherScene(scene);
        }
        syncWindowRainFx(scene);
    },
    { immediate: true }
);

watch(
    () => config.weather_fx_enabled,
    enabled => {
        setWeatherFxEnabled(enabled !== false);
        if (enabled !== false && ui.value.visible) setWeatherScene(fxScene.value);
        syncWindowRainFx(fxScene.value);
    },
    { immediate: true }
);

watch(
    () => config.weather_fx_density,
    density => {
        if (typeof density === 'number') setWeatherFxDensity(density);
        syncWindowRainFx(fxScene.value);
    },
    { immediate: true }
);

watch(
    () => config.weather_fx_mist,
    () => {
        syncWindowRainFx(fxScene.value);
    },
    { immediate: true }
);

watch(
    () => ui.value.visible,
    visible => {
        if (!visible) {
            setWeatherScene(null);
        } else if (config.weather_fx_enabled !== false) {
            setWeatherScene(fxScene.value);
        }
        syncWindowRainFx(fxScene.value);
    }
);
</script>
