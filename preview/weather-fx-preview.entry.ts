/**
 * 天气彩蛋特效预览页入口
 *
 * 直接驱动壁纸同源的 effects 引擎（weatherFx.ts / conditions.ts），
 * 不含任何复刻逻辑——预览效果即壁纸实际效果。
 * 由 scripts/build-weather-fx-preview.mjs 用 esbuild 打包为 IIFE，
 * 内联进 preview/weather-fx-preview.html（双击即可打开）。
 */

import type { WeatherScene } from '@/modules/weather/effects/types';
import {
    setWeatherFxEnabled,
    setWeatherFxDensity,
    setWeatherFxRefractionSource,
    setWeatherFxTarget,
    setWeatherScene,
} from '@/modules/weather/effects/weatherFx';
import {
    getRaindropFxFailureReason,
    getRaindropFxSimulatorProbe,
    getRaindropFxTargetRect,
    isRaindropFxGlActive,
    setRaindropFxBackgroundImage,
    updateRaindropFx,
} from '@/modules/weather/effects/raindropFxAdapter';

// ===== 场景预设 =====

function makeScene(partial: Partial<WeatherScene>): WeatherScene {
    return {
        precip: null,
        thunder: null,
        fog: null,
        sand: null,
        ambient: null,
        motes: false,
        wind: { angleDeg: 315, strength: 0.3 },
        ...partial,
    };
}

interface Preset {
    id: string;
    label: string;
    desc: string;
    scene: WeatherScene;
}

const PRESETS: Preset[] = [
    {
        id: 'rain-light',
        label: '🌧 小雨',
        desc: '1 级降水：稀疏雨丝，无水花',
        scene: makeScene({
            precip: { type: 'rain', level: 1 },
            wind: { angleDeg: 315, strength: 0.2 },
        }),
    },
    {
        id: 'rain-heavy',
        label: '🌧 大雨',
        desc: '3 级降水：密集雨丝 + 落底水花',
        scene: makeScene({
            precip: { type: 'rain', level: 3 },
            wind: { angleDeg: 315, strength: 0.4 },
        }),
    },
    {
        id: 'thunder',
        label: '⛈ 雷暴',
        desc: '暴雨 + 枝状闪电（5~14s 自动落雷）：近雷全屏压暗 + 玻璃面板闪光，远雷仅面板微亮',
        scene: makeScene({
            precip: { type: 'rain', level: 4 },
            thunder: { intensity: 3 },
            wind: { angleDeg: 315, strength: 0.7 },
        }),
    },
    {
        id: 'hail',
        label: '🌨 雷暴冰雹',
        desc: '冰雹粒（落底反弹）+ 雨 + 闪电',
        scene: makeScene({
            precip: { type: 'hail', level: 3 },
            thunder: { intensity: 2 },
            wind: { angleDeg: 315, strength: 0.5 },
        }),
    },
    {
        id: 'snow-light',
        label: '❄ 小雪',
        desc: '1 级降雪：零星雪花，底缘缓慢积雪',
        scene: makeScene({
            precip: { type: 'snow', level: 1 },
            wind: { angleDeg: 315, strength: 0.15 },
        }),
    },
    {
        id: 'snow-blizzard',
        label: '❄ 暴雪',
        desc: '4 级降雪：大雪量 + 明显积雪',
        scene: makeScene({
            precip: { type: 'snow', level: 4 },
            wind: { angleDeg: 315, strength: 0.6 },
        }),
    },
    {
        id: 'sleet',
        label: '🌧 雨夹雪',
        desc: 'sleet：雨雪同屏混下（60%/40%）',
        scene: makeScene({
            precip: { type: 'sleet', level: 2 },
            wind: { angleDeg: 315, strength: 0.3 },
        }),
    },
    {
        id: 'fog',
        label: '🌫 雾',
        desc: '雾团横漂 + 整体薄幕',
        scene: makeScene({
            fog: { level: 3, tint: 'gray' },
            wind: { angleDeg: 315, strength: 0.2 },
        }),
    },
    {
        id: 'haze',
        label: '😷 霾',
        desc: '霾：黄色调薄幕',
        scene: makeScene({
            fog: { level: 2, tint: 'yellow' },
            wind: { angleDeg: 315, strength: 0.15 },
        }),
    },
    {
        id: 'sand',
        label: '🌪 沙尘暴',
        desc: '3 级沙尘：沙粒疾驰 + 黄尘幕 + 强风',
        scene: makeScene({ sand: { level: 3 }, wind: { angleDeg: 285, strength: 0.85 } }),
    },
    {
        id: 'motes',
        label: '☀ 晴天光尘',
        desc: '白天晴天：稀疏暖色光尘呼吸',
        scene: makeScene({ motes: true, wind: { angleDeg: 315, strength: 0.1 } }),
    },
    {
        id: 'spring',
        label: '🌸 春·花瓣',
        desc: '春季氛围层：零星花瓣 + 嫩叶（70/30），风大更多',
        scene: makeScene({
            ambient: { kind: 'petals', level: 2, share: 1 },
            wind: { angleDeg: 315, strength: 0.5 },
        }),
    },
    {
        id: 'spring-weak',
        label: '🌸 春·微风',
        desc: '1 级弱风：花瓣占比 15%（2 级 35%、≥3 级全量）',
        scene: makeScene({
            ambient: { kind: 'petals', level: 1, share: 0.15 },
            wind: { angleDeg: 315, strength: 0.1 },
        }),
    },
    {
        id: 'autumn',
        label: '🍂 秋·枯叶',
        desc: '秋季氛围层：多色枯叶翻滚',
        scene: makeScene({
            ambient: { kind: 'dry-leaves', level: 2, share: 1 },
            wind: { angleDeg: 315, strength: 0.6 },
        }),
    },
    {
        id: 'fireflies',
        label: '✨ 夏夜萤火虫',
        desc: '夏夜氛围层：光斑呼吸闪烁、随风漂移',
        scene: makeScene({
            ambient: { kind: 'fireflies', level: 2, share: 1 },
            wind: { angleDeg: 315, strength: 0.2 },
        }),
    },
    {
        id: 'snow-dust',
        label: '❄ 冬·雪末',
        desc: '冬季大风：雪末霜尘贴地疾驰',
        scene: makeScene({
            ambient: { kind: 'snow-dust', level: 2, share: 1 },
            wind: { angleDeg: 300, strength: 0.8 },
        }),
    },
    {
        id: 'windy',
        label: '💨 大风',
        desc: '无降水强风：淡白气流弧掠过',
        scene: makeScene({ wind: { angleDeg: 315, strength: 0.9 } }),
    },
];

const DIR_NAMES = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];

function dirName(deg: number): string {
    return DIR_NAMES[Math.round(deg / 45) % 8] ?? '北';
}

// ===== 样式 =====

const STYLE = `
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 100%; height: 100%; overflow: hidden; }
body {
    font-family: 'Microsoft YaHei', 'PingFang SC', sans-serif;
    background:
        radial-gradient(ellipse at 75% 15%, rgba(255, 214, 156, 0.12), transparent 45%),
        url('assets/img/bg.jpg') center / cover no-repeat,
        linear-gradient(180deg, #23324e 0%, #4a628a 45%, #87a4c4 80%, #b8c9dc 100%);
    color: #eef2f8;
}
#demo-panel {
    position: absolute; left: 4vw; bottom: 6vh;
    z-index: 1500; /* 全屏 GL 雨层(z=997)之上：面板浮在玻璃前 */
    min-width: 460px; max-width: 620px;
    padding: 18px 22px;
    border-radius: 16px;
    color: #fff;
    background:
        linear-gradient(165deg, rgba(255,255,255,0.10), rgba(255,255,255,0.02) 40%, rgba(0,0,0,0.08)),
        rgba(13, 17, 27, 0.55);
    backdrop-filter: blur(18px) saturate(1.3);
    border: 1px solid rgba(255,255,255,0.14);
    box-shadow: inset 0 1px 0 rgba(255,255,255,0.12), 0 24px 60px rgba(0,0,0,0.4);
    text-shadow: 0 1px 2px rgba(0,0,0,0.35);
    transition: filter 0.7s ease;
    /* 双画布分层：保证层叠上下文（bg 画布 z=-1 在文字下、fg 画布 z=2 在文字上），并裁剪圆角 */
    isolation: isolate;
    overflow: hidden;
}
#demo-panel .row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
#demo-panel .chip {
    padding: 3px 12px; border-radius: 999px; font-size: 13px;
    background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.12);
}
#demo-panel .big { font-size: 34px; font-weight: 800; }
#demo-panel .muted { opacity: 0.75; font-size: 13px; }
body.pw-lightning-close #demo-panel {
    transition: filter 0.09s ease-out;
    filter: brightness(1.5) saturate(1.1);
}
body.pw-lightning-far #demo-panel {
    transition: filter 0.12s ease-out;
    filter: brightness(1.22);
}
#controls {
    position: absolute; top: 3vh; right: 2vw;
    z-index: 2000; /* 控制面板始终可交互 */
    width: 330px; max-height: 92vh; overflow-y: auto;
    padding: 16px;
    border-radius: 14px;
    background: rgba(16, 20, 30, 0.78);
    backdrop-filter: blur(16px);
    border: 1px solid rgba(255,255,255,0.12);
    box-shadow: 0 16px 44px rgba(0,0,0,0.45);
    font-size: 13px;
}
#controls h1 { font-size: 15px; margin-bottom: 2px; }
#controls .sub { opacity: 0.65; font-size: 11px; margin-bottom: 10px; line-height: 1.5; }
#controls .group { margin: 10px 0 4px; font-weight: 700; opacity: 0.85; }
#preset-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
#preset-grid button {
    padding: 7px 6px; border-radius: 8px; cursor: pointer;
    background: rgba(255,255,255,0.08); color: inherit;
    border: 1px solid rgba(255,255,255,0.12); font-size: 12px;
    transition: background 0.15s ease;
}
#preset-grid button:hover { background: rgba(255,255,255,0.16); }
#preset-grid button.active { background: rgba(110, 150, 255, 0.35); border-color: rgba(140, 170, 255, 0.6); }
#controls label { display: flex; align-items: center; gap: 8px; margin: 7px 0; }
#controls input[type="range"] { flex: 1; accent-color: #7ea0ff; }
#controls .val { min-width: 74px; text-align: right; opacity: 0.85; font-variant-numeric: tabular-nums; }
#controls .modes { display: flex; gap: 14px; margin: 6px 0; }
#controls .modes label { margin: 0; }
#desc { margin-top: 10px; padding: 8px 10px; border-radius: 8px; background: rgba(255,255,255,0.06); line-height: 1.5; }
#stop-btn {
    width: 100%; margin-top: 10px; padding: 8px; border-radius: 8px; cursor: pointer;
    background: rgba(255, 120, 120, 0.18); color: inherit;
    border: 1px solid rgba(255, 130, 130, 0.4); font-size: 13px;
}
#stop-btn:hover { background: rgba(255, 120, 120, 0.3); }
`;

// ===== UI 构建与事件 =====

const state = {
    preset: PRESETS[0] as Preset,
    windDeg: 315,
    windStrength: 0.3,
    running: true,
};

function currentScene(): WeatherScene {
    return {
        ...state.preset.scene,
        wind: { angleDeg: state.windDeg, strength: state.windStrength },
    };
}

/** 同步 GL 窗上水珠层：雨/雨夹雪场景激活 */
function syncGlWindowRain(): void {
    const s = currentScene();
    const t = s.precip?.type;
    const modeInput = document.querySelector('input[name="fxmode"]:checked') as HTMLInputElement | null;
    const densityInput = document.getElementById('density') as HTMLInputElement | null;
    const mistInput = document.getElementById('mist') as HTMLInputElement | null;
    updateRaindropFx({
        active: t === 'rain' || t === 'sleet',
        mode: modeInput?.value === 'fullscreen' ? 'fullscreen' : 'panel',
        host: document.getElementById('demo-panel'),
        density: (densityInput ? Number(densityInput.value) : 100) / 100,
        mist: (mistInput ? Number(mistInput.value) : 30) / 100,
    });
}

function updateDesc(): void {
    const el = document.getElementById('desc');
    if (el) {
        el.textContent = `【${state.preset.label}】${state.preset.desc} ｜ 风：${dirName(state.windDeg)}风 ${Math.round(state.windDeg)}° · 强度 ${Math.round(state.windStrength * 100)}%`;
    }
}

function setActiveButton(): void {
    document.querySelectorAll<HTMLButtonElement>('#preset-grid button').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.id === state.preset.id);
    });
}

function init(): void {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);

    document.body.innerHTML = `
        <div id="demo-panel">
            <div class="big">28℃</div>
            <div class="muted">天气面板（特效默认限制在这个面板内，切"全屏"可铺满整页）</div>
            <div class="row">
                <span class="chip">湿度 76%</span>
                <span class="chip">西北风 3 级</span>
                <span class="chip">能见度 30km</span>
            </div>
        </div>
        <div id="controls">
            <h1>天气彩蛋特效预览</h1>
            <div class="sub">与壁纸同源引擎（effects/ 框架直出）。雷暴场景每 5~14 秒自动落雷，可观察近雷压暗 + 面板闪光。</div>
            <div class="group">场景</div>
            <div id="preset-grid"></div>
            <div class="group">风</div>
            <label>风向<input id="wind-deg" type="range" min="0" max="360" step="5" value="315"><span class="val" id="wind-deg-val"></span></label>
            <label>风力<input id="wind-str" type="range" min="0" max="100" step="5" value="30"><span class="val" id="wind-str-val"></span></label>
            <div class="group">显示</div>
            <div class="modes">
                <label><input type="radio" name="fxmode" value="panel" checked>面板内</label>
                <label><input type="radio" name="fxmode" value="fullscreen">全屏</label>
            </div>
            <label>密度<input id="density" type="range" min="20" max="1000" step="10" value="200"><span class="val" id="density-val">200%</span></label>
            <label>水汽<input id="mist" type="range" min="0" max="100" step="5" value="30"><span class="val" id="mist-val">30%</span></label>
            <div id="desc"></div>
            <div id="fx-provider" style="margin-top:8px;opacity:0.8;">效果来源：检测中…</div>
            <button id="stop-btn">⏸ 暂停特效</button>
        </div>
    `;

    const grid = document.getElementById('preset-grid');
    if (grid) {
        for (const p of PRESETS) {
            const btn = document.createElement('button');
            btn.textContent = p.label;
            btn.dataset.id = p.id;
            btn.addEventListener('click', () => {
                state.preset = p;
                state.windDeg = p.scene.wind.angleDeg;
                state.windStrength = p.scene.wind.strength;
                syncWindInputs();
                setActiveButton();
                setWeatherScene(currentScene());
                syncGlWindowRain();
                updateDesc();
            });
            grid.appendChild(btn);
        }
    }

    const windDeg = document.getElementById('wind-deg') as HTMLInputElement | null;
    const windStr = document.getElementById('wind-str') as HTMLInputElement | null;
    const density = document.getElementById('density') as HTMLInputElement | null;
    const stopBtn = document.getElementById('stop-btn');

    windDeg?.addEventListener('input', () => {
        state.windDeg = Number(windDeg.value);
        document
            .getElementById('wind-deg-val')
            ?.replaceChildren(`${dirName(state.windDeg)}风 ${state.windDeg}°`);
        setWeatherScene(currentScene());
        updateDesc();
    });
    windStr?.addEventListener('input', () => {
        state.windStrength = Number(windStr.value) / 100;
        document.getElementById('wind-str-val')?.replaceChildren(`${windStr.value}%`);
        setWeatherScene(currentScene());
        updateDesc();
    });
    density?.addEventListener('input', () => {
        const v = Number(density.value);
        document.getElementById('density-val')?.replaceChildren(`${v}%`);
        setWeatherFxDensity(v);
    });
    document.getElementById('mist')?.addEventListener('input', event => {
        const v = Number((event.target as HTMLInputElement).value);
        document.getElementById('mist-val')?.replaceChildren(`${v}%`);
        syncGlWindowRain();
    });
    document.querySelectorAll<HTMLInputElement>('input[name="fxmode"]').forEach(radio => {
        radio.addEventListener('change', () => {
            if (radio.value === 'panel') {
                const panel = document.getElementById('demo-panel');
                setWeatherFxTarget('panel', panel);
            } else {
                setWeatherFxTarget('fullscreen', null);
            }
            syncGlWindowRain();
            // 画布矩形变了（卡片 ↔ 全屏），折射裁切必须跟着重算，否则折射内容错位
            paintBg();
        });
    });
    stopBtn?.addEventListener('click', () => {
        state.running = !state.running;
        setWeatherFxEnabled(state.running);
        stopBtn.textContent = state.running ? '⏸ 暂停特效' : '▶ 恢复特效';
    });

    // 折射源：优先用背景图片（cover 铺满，接近实拍玻璃观感），加载失败回退渐变。
    // 同时喂 2D 引擎与 GL 水珠层（GL 为可选折射源，不作为启动条件）
    const bgSource = document.createElement('canvas');
    const bgCrop = document.createElement('canvas');
    let bgImage: HTMLImageElement | null = null;
    const paintBg = (): void => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        // ① 2D 引擎按"整视口 cover"语义使用，保持视口尺寸原图
        bgSource.width = vw;
        bgSource.height = vh;
        const bctx = bgSource.getContext('2d');
        if (bctx && bgImage && bgImage.naturalWidth > 0) {
            const scale = Math.max(vw / bgImage.naturalWidth, vh / bgImage.naturalHeight);
            const dw = bgImage.naturalWidth * scale;
            const dh = bgImage.naturalHeight * scale;
            bctx.drawImage(bgImage, (vw - dw) / 2, (vh - dh) / 2, dw, dh);
        } else if (bctx) {
            const g = bctx.createLinearGradient(0, 0, 0, vh);
            g.addColorStop(0, '#23324e');
            g.addColorStop(0.45, '#4a628a');
            g.addColorStop(0.8, '#87a4c4');
            g.addColorStop(1, '#b8c9dc');
            bctx.fillStyle = g;
            bctx.fillRect(0, 0, vw, vh);
        }
        setWeatherFxRefractionSource({ image: bgSource, width: bgSource.width, height: bgSource.height });

        // ② GL 层：必须裁出"画布矩形在壁纸上的那一块"，否则面板模式下折射的是
        //    "整图压进卡片"，与卡片背后的壁纸完全错位（真实路径见 refraction.ts）。
        const target = getRaindropFxTargetRect()
            ?? { left: 0, top: 0, width: vw, height: vh };
        const cw = Math.max(2, Math.round(target.width));
        const ch = Math.max(2, Math.round(target.height));
        bgCrop.width = cw;
        bgCrop.height = ch;
        const cctx = bgCrop.getContext('2d');
        if (!cctx) return;
        if (bgImage && bgImage.naturalWidth > 0) {
            const iw = bgImage.naturalWidth;
            const ih = bgImage.naturalHeight;
            const s = Math.max(vw / iw, vh / ih);
            const offX = (vw - iw * s) / 2;
            const offY = (vh - ih * s) / 2;
            cctx.drawImage(
                bgImage,
                (target.left - offX) / s, (target.top - offY) / s, target.width / s, target.height / s,
                0, 0, cw, ch
            );
        } else {
            cctx.drawImage(bgSource, 0, 0, bgSource.width, bgSource.height, 0, 0, cw, ch);
        }
        setRaindropFxBackgroundImage(bgCrop);
    };
    const bgImg = new Image();
    bgImg.onload = () => {
        bgImage = bgImg;
        paintBg();
    };
    bgImg.src = 'assets/img/bg.jpg';
    paintBg();
    window.addEventListener('resize', paintBg);

    // 初始应用
    syncGlWindowRain();
    setWeatherFxDensity(200);
    // 状态显示：每秒刷新当前效果来源（GL 库 / 失败原因）+ 模拟器水珠/滑落计数
    const providerEl = document.getElementById('fx-provider');
    window.setInterval(() => {
        if (!providerEl) return;
        const fail = getRaindropFxFailureReason();
        providerEl.title = fail ?? '';
        if (fail) {
            providerEl.textContent = `⚠ raindrop-fx 初始化失败：${fail.split('\n')[0]}`;
            return;
        }
        if (!isRaindropFxGlActive()) {
            providerEl.textContent = '效果来源：raindrop-fx（WebGL2）· 启动中…';
            return;
        }
        const probe = getRaindropFxSimulatorProbe();
        const suffix = probe ? ` · 水珠 ${probe.count} 滑落中 ${probe.sliding}` : '';
        providerEl.textContent = `效果来源：raindrop-fx（WebGL2）${suffix}`;
    }, 1000);
    setWeatherFxTarget('panel', document.getElementById('demo-panel'));
    setActiveButton();
    syncWindInputs();
    setWeatherScene(currentScene());
    updateDesc();
}

function syncWindInputs(): void {
    const windDeg = document.getElementById('wind-deg') as HTMLInputElement | null;
    const windStr = document.getElementById('wind-str') as HTMLInputElement | null;
    if (windDeg) {
        windDeg.value = String(state.windDeg);
        document
            .getElementById('wind-deg-val')
            ?.replaceChildren(`${dirName(state.windDeg)}风 ${state.windDeg}°`);
    }
    if (windStr) {
        windStr.value = String(Math.round(state.windStrength * 100));
        document
            .getElementById('wind-str-val')
            ?.replaceChildren(`${Math.round(state.windStrength * 100)}%`);
    }
}

init();
