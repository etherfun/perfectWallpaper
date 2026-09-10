/**
 * 水珠参数对比调参页
 *
 * 左：我们的玻璃效果（GL 透明水珠层叠加在 CSS 背景图上，不采样背景）；
 * 右：官方 raindrop-fx demo（库默认参数）。
 * 下方参数面板实时调节 fx.options（全部为 raindrop-fx 原版参数），
 * 每项标注 demo 默认值，方便对齐与对比。
 * 运行：yarn build:preview 后打开 preview/weather-fx-tuning.html（需本地服务器，demo 对比需联网）
 */

import {
    getRaindropFxSimulatorProbe,
    setRaindropFxOptions,
    updateRaindropFx,
} from '@/modules/weather/effects/raindropFxAdapter';

const DEMO_IFRAME_SRC = 'https://sardinefish.github.io/raindrop-fx/';
const BG_IMAGE_SRC = 'assets/img/bg.jpg';

/** 官方 demo 的实际参数 = 库默认值（demo 页面只传 canvas 与背景图） */
const DEMO_DEFAULTS: Record<string, unknown> = {
    spawnInterval: [0.1, 0.1],
    spawnSize: [60, 100],
    spawnLimit: 2000,
    slipRate: 0,
    motionInterval: [0.1, 0.4],
    colliderSize: 1,
    dropletsPerSeconds: 500,
    dropletSize: [10, 30],
    mistTime: 10,
    mistColor: [0.01, 0.01, 0.01, 1],
    smoothRaindrop: [0.96, 0.99],
    raindropShadowOffset: 0.8,
    raindropLightBump: 1,
};

interface Tunable {
    key: string;
    idx?: number;
    label: string;
    min: number;
    max: number;
    step: number;
    demo: number | string;
}

/** 全部为 raindrop-fx 原版参数；mistColor[3] 即雾层 alpha */
const TUNABLES: Tunable[] = [
    { key: 'spawnInterval', idx: 1, label: '大水珠生成间隔 s(上限)', min: 0.05, max: 3, step: 0.05, demo: 0.1 },
    { key: 'spawnSize', idx: 0, label: '水珠最小尺寸', min: 10, max: 120, step: 2, demo: 60 },
    { key: 'spawnSize', idx: 1, label: '水珠最大尺寸', min: 20, max: 160, step: 2, demo: 100 },
    { key: 'spawnLimit', label: '同屏水珠上限', min: 10, max: 500, step: 5, demo: 2000 },
    { key: 'slipRate', label: '滑落概率', min: 0, max: 1, step: 0.05, demo: 0 },
    { key: 'motionInterval', idx: 1, label: '阻力重掷间隔 s(上限)', min: 0.05, max: 1, step: 0.05, demo: 0.4 },
    { key: 'colliderSize', label: '合并半径系数', min: 0.5, max: 1.5, step: 0.05, demo: 1 },
    { key: 'dropletsPerSeconds', label: '凝结珠速率(/s)', min: 20, max: 800, step: 10, demo: 500 },
    { key: 'dropletSize', idx: 1, label: '凝结珠尺寸(上限)', min: 5, max: 40, step: 1, demo: 30 },
    { key: 'mistColor', idx: 3, label: '雾强度(0~1)', min: 0, max: 1, step: 0.05, demo: 1 },
    { key: 'mistTime', label: '雾恢复时间 s', min: 1, max: 20, step: 0.5, demo: 10 },
    { key: 'smoothRaindrop', idx: 0, label: '水珠边缘平滑起点', min: 0.8, max: 0.99, step: 0.01, demo: 0.96 },
    { key: 'raindropShadowOffset', label: '阴影强度', min: 0, max: 1.5, step: 0.05, demo: 0.8 },
    { key: 'raindropLightBump', label: '立体感(法线系数)', min: 0.1, max: 2, step: 0.05, demo: 1 },
];

const STYLE = `
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 100%; height: 100%; overflow: hidden; }
body {
    display: flex;
    font-family: 'Microsoft YaHei', 'PingFang SC', sans-serif;
    background:
        radial-gradient(ellipse at 75% 15%, rgba(255, 214, 156, 0.12), transparent 45%),
        url('${BG_IMAGE_SRC}') center / cover no-repeat,
        linear-gradient(180deg, #23324e 0%, #4a628a 45%, #87a4c4 80%, #b8c9dc 100%);
    color: #eef2f8;
}
#our-side { flex: 1 1 40%; position: relative; min-width: 320px; }
#our-side .tag {
    position: absolute; top: 10px; left: 10px; z-index: 10;
    padding: 4px 10px; border-radius: 6px;
    background: rgba(16, 20, 30, 0.6); font-size: 12px;
}
#demo-side { flex: 1 1 40%; position: relative; min-width: 320px; border-left: 1px solid rgba(255,255,255,0.15); }
#demo-side iframe { width: 100%; height: 100%; border: none; }
#demo-side .tag {
    position: absolute; top: 10px; left: 10px; z-index: 10;
    padding: 4px 10px; border-radius: 6px;
    background: rgba(16, 20, 30, 0.6); font-size: 12px;
}
#panel {
    flex: 0 0 320px; overflow-y: auto;
    padding: 14px; border-left: 1px solid rgba(255,255,255,0.15);
    background: rgba(16, 20, 30, 0.82);
    font-size: 13px;
}
#panel h1 { font-size: 15px; margin-bottom: 4px; }
#panel .sub { opacity: 0.7; font-size: 12px; margin-bottom: 10px; line-height: 1.5; }
#panel label { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
#panel label .name { flex: 0 0 150px; }
#panel label .demo { flex: 0 0 64px; opacity: 0.55; font-size: 11px; text-align: right; }
#panel input[type="range"] { flex: 1; }
#panel .btns { display: flex; gap: 8px; margin-top: 12px; }
#panel button {
    flex: 1; padding: 7px 4px; border-radius: 8px; cursor: pointer; font-size: 12px;
    background: rgba(110, 150, 255, 0.25); color: inherit; border: 1px solid rgba(140, 170, 255, 0.5);
}
#panel button:hover { background: rgba(110, 150, 255, 0.4); }
#probe { margin-top: 10px; opacity: 0.8; font-size: 12px; }
`;

function init(): void {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);

    document.body.innerHTML = `
        <div id="our-side"><span class="tag">我们的效果（可实时调参）</span></div>
        <div id="demo-side">
            <span class="tag">官方 raindrop-fx demo（库默认参数）</span>
            <iframe src="${DEMO_IFRAME_SRC}" allow="fullscreen"></iframe>
        </div>
        <div id="panel">
            <h1>水珠参数对比调参</h1>
            <div class="sub">拖动滑条实时生效（右侧为官方 demo 对照）。每项标注 [demo 默认值]。均为 raindrop-fx 原版参数。</div>
            <div id="tunables"></div>
            <div class="btns">
                <button id="btn-demo">恢复 demo 默认</button>
                <button id="btn-reload">恢复壁纸默认</button>
            </div>
            <div id="probe">水珠统计加载中…</div>
        </div>
    `;

    // 我们的玻璃：面板模式画布挂在 #our-side（GL 层透明叠加，无需喂背景）
    const ourSide = document.getElementById('our-side');

    updateRaindropFx({
        active: true,
        mode: 'panel',
        host: ourSide,
        density: 1,
        mist: 1,
    });

    // 参数面板
    const tunablesEl = document.getElementById('tunables');
    if (tunablesEl) {
        for (const t of TUNABLES) {
            const label = document.createElement('label');
            const demoText = typeof t.demo === 'number' ? `demo ${t.demo}` : String(t.demo);
            label.innerHTML = `<span class="name">${t.label}</span>` +
                `<input type="range" data-key="${t.key}" data-idx="${t.idx ?? 1}" min="${t.min}" max="${t.max}" step="${t.step}">` +
                `<span class="demo">${demoText}</span>`;
            const input = label.querySelector('input') as HTMLInputElement;
            input.addEventListener('input', () => {
                input.dataset.dragging = String(Date.now());
                setTunable(t, Number(input.value));
            });
            tunablesEl.appendChild(label);
        }
    }
    document.getElementById('btn-demo')?.addEventListener('click', () => {
        setRaindropFxOptions(DEMO_DEFAULTS);
    });
    document.getElementById('btn-reload')?.addEventListener('click', () => {
        window.location.reload();
    });

    // GL 实例异步创建：就绪后周期把滑条同步为实际参数值（用户拖动后 1.5s 内不覆盖）
    const syncSliders = (): void => {
        const opts = fxOptions();
        if (!opts) return;
        for (const t of TUNABLES) {
            const input = document.querySelector<HTMLInputElement>(
                `#tunables input[data-key="${t.key}"][data-idx="${t.idx ?? 1}"]`
            );
            if (!input) continue;
            const draggedAt = Number(input.dataset.dragging || 0);
            if (Date.now() - draggedAt < 1500) continue;
            const v = getTunable(t);
            if (typeof v === 'number') input.value = String(v);
        }
    };
    window.setInterval(syncSliders, 600);

    // 水珠统计
    window.setInterval(() => {
        const p = getRaindropFxSimulatorProbe();
        const el = document.getElementById('probe');
        if (el) el.textContent = p ? `水珠 ${p.count} · 滑落中 ${p.sliding}` : 'GL 未启动';
    }, 600);
}

function fxOptions(): Record<string, unknown> | null {
    const owner = window as unknown as { __raindropFxOptions?: () => Record<string, unknown> | null };
    return owner.__raindropFxOptions ? owner.__raindropFxOptions() : null;
}

function getTunable(t: Tunable): number | undefined {
    const opts = fxOptions();
    if (!opts) return undefined;
    const v = opts[t.key];
    if (Array.isArray(v)) return typeof v[t.idx ?? 1] === 'number' ? (v[t.idx ?? 1] as number) : undefined;
    return typeof v === 'number' ? v : undefined;
}

function setTunable(t: Tunable, value: number): void {
    const opts = fxOptions();
    if (!opts) return;
    const cur = opts[t.key];
    if (Array.isArray(cur)) {
        const next = cur.slice() as number[];
        next[t.idx ?? 1] = value;
        setRaindropFxOptions({ [t.key]: next });
    } else {
        setRaindropFxOptions({ [t.key]: value });
    }
}

init();
