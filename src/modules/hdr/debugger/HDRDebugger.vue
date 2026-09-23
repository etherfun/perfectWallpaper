<!--
  HDRDebugger.vue — HDR 调试器面板（真 Vue 薄壳）

  结构仿 DebugModal.vue：本组件常驻 App 根组件，v-if 绑定
  useHDRDebuggerStore().visible；快照数据由 ./index.ts 的
  refreshHDRDebugger 整体采集写入 store，模板只读渲染。

  首屏为教程示例的精确复刻（./demo.ts 纯函数计算，
  https://flyhigher.top/develop/2693.html）：21 格 HDR 色阶
  （-1→3 步长 0.2，0-1 为 SDR 区间）+ 7 停靠点 HDR 颜色渐变，
  肉眼即可判断当前环境是否直出 HDR；点击格子/色条复制其 CSS。

  打开途径：WE 设置面板 hdr_debug 按钮 → useHDRProperties →
  showHDRDebugger()；面板打开期间默认 1Hz 自动刷新快照
  （可关，方便对照 color_rhythm 变色或检查瞬时状态）。
-->
<template>
    <div v-if="dbg.visible" id="hdr-debugger" class="hdr-debugger-modal">
        <div class="hdr-debugger-overlay" @click="onClose"></div>
        <div class="hdr-debugger-container">
            <!-- 标题栏 -->
            <div class="hdr-debugger-header">
                <div class="hdr-debugger-title">
                    <span class="hdr-debugger-icon">HDR</span>
                    <span>HDR 调试器</span>
                    <span class="hdr-debug-badge" :class="activeBadge.class">
                        {{ activeBadge.text }}
                    </span>
                </div>
                <div class="hdr-debugger-controls">
                    <button class="hdr-debugger-btn" title="复制诊断信息" @click="onCopy">
                        复制
                    </button>
                    <button
                        class="hdr-debugger-btn hdr-btn-close"
                        title="关闭 (Esc)"
                        @click="onClose"
                    >
                        ×
                    </button>
                </div>
            </div>

            <!-- 主体 -->
            <div class="hdr-debugger-body">
                <!-- 视觉验证（教程示例的精确复刻，首屏） -->
                <section class="hdr-debug-section hdr-demo-section">
                    <h3>视觉验证</h3>

                    <div class="hdr-demo-block">
                        <span class="hdr-demo-tag">样例：Rec2020 ICC</span>
                        <div class="hdr-icc-compare">
                            <!--
                              这里原本内嵌一张教程原图并放大显示，作为「ICC 图可直出 HDR」的
                              实样。但探针默认已移出画面（壁纸上不该出现白点），面板里再摆一张
                              放大的探针图会让人误以为探针没挪走，故改为纯文字说明。
                            -->
                            <p class="hdr-demo-caption">
                                当前效果用的是同一张 Rec2020 PQ ICC 图作为探针，已在效果开启时
                                注入到各组件所在的绘制层，并统一移出画面（<code>left: -9999px</code
                                >）， 壁纸上不会出现任何白点。是否直出 HDR 请看下面的 color() 色阶。
                            </p>
                        </div>
                    </div>

                    <div class="hdr-demo-block">
                        <span class="hdr-demo-tag">关键对照：实心色块 vs 背景裁剪文字</span>
                        <div class="hdr-demo-forms">
                            <div class="hdr-demo-form">
                                <div class="hdr-demo-solid" :style="cellStyle(FORM_VALUE)"></div>
                                <span class="hdr-demo-form-cap">
                                    实心色块<br />color(display-p3 {{ FORM_VALUE }} …)
                                </span>
                            </div>
                            <div class="hdr-demo-form">
                                <span class="hdr-demo-clip" :style="clipTextStyle(FORM_VALUE)">
                                    HDR 文字
                                </span>
                                <span class="hdr-demo-form-cap">
                                    同一颜色的文字<br />-webkit-text-fill-color
                                </span>
                            </div>
                            <div class="hdr-demo-form">
                                <span class="hdr-demo-clip" :style="clipTextStyleColor(FORM_VALUE)">
                                    HDR 文字
                                </span>
                                <span class="hdr-demo-form-cap">
                                    同一颜色的文字<br />color: transparent
                                </span>
                            </div>
                            <div class="hdr-demo-form">
                                <span
                                    class="hdr-demo-clip"
                                    :style="clipTextStyleShadow(FORM_VALUE)"
                                >
                                    HDR 文字
                                </span>
                                <span class="hdr-demo-form-cap">
                                    文字 + 模糊阴影<br />（组件原状写法）
                                </span>
                            </div>
                            <div class="hdr-demo-form">
                                <span class="hdr-demo-clip-sdr">SDR 文字</span>
                                <span class="hdr-demo-form-cap">#fff 文字（SDR 基准）</span>
                            </div>
                        </div>
                        <p class="hdr-demo-caption">
                            五格颜色值相同。组件文字用的是第 2 格写法，但组件额外带
                            <b>模糊 text-shadow</b>（第 4 格，文字模糊发光功能开启时才有值）。
                            模糊阴影需要独立离屏图层才能模糊，文字裁剪出的超范围填充会被
                            栅格化进那个图层、钳制回 SDR —— 所以第 4 格应当不亮。
                            该阴影已由效果层自动临时清零，组件文字因此恢复发光。
                        </p>
                    </div>

                    <div class="hdr-demo-block">
                        <span class="hdr-demo-tag">示例：HDR 色阶</span>
                        <div class="hdr-demo-grid">
                            <div
                                v-for="v in WHITE_SCALE_VALUES"
                                :key="v"
                                class="hdr-demo-cell"
                                :class="{ bright: v >= 1 }"
                                :style="cellStyle(v)"
                                :title="`${whiteSwatchCssText(v)}（点击复制 CSS）`"
                                @click="onCopySwatch(whiteSwatchCssText(v))"
                            >
                                {{ WHITE_LABEL_VALUES.includes(v) ? v : '' }}
                            </div>
                        </div>
                        <p class="hdr-demo-caption">
                            SDR 范围为 0-1 区间（值为 1 的格子即 SDR 白）；其右侧 ≥1.2
                            的格子应明显更亮，若与 SDR 白无法区分，说明当前环境未直出
                            HDR。格子呈斜纹 = 渲染器不支持 color()。点击任意格子复制其 CSS。
                        </p>
                    </div>

                    <div class="hdr-demo-block">
                        <span class="hdr-demo-tag">示例：HDR 颜色</span>
                        <div
                            class="hdr-demo-gradient"
                            :style="gradientStyle"
                            :title="`${gradientCss}（点击复制 CSS）`"
                            @click="onCopySwatch(gradientCss)"
                        ></div>
                        <p class="hdr-demo-caption">
                            与教程一致的 7 个 color() 渐变停靠点（红→黄→绿→青→蓝→品红→红，分量
                            &gt;1），HDR 屏上应比 SDR 同色更亮更通透。色条呈斜纹 = 渲染器不支持
                            color()。
                        </p>
                    </div>
                </section>

                <!-- 支持检测 -->
                <section class="hdr-debug-section">
                    <h3>支持检测</h3>
                    <div v-if="dbg.detection" class="hdr-debug-grid">
                        <span class="k">(dynamic-range: high)</span>
                        <span class="v" :class="dbg.detection.mediaQueryMatches ? 'ok' : 'bad'">
                            {{ dbg.detection.mediaQueryMatches ? '匹配 ✓' : '不匹配 ✗' }}
                        </span>
                        <span class="k">screen.colorDepth</span>
                        <span class="v">{{ dbg.detection.colorDepth }}</span>
                        <span class="k">Safari 系 UA</span>
                        <span class="v">{{
                            dbg.detection.safariLike ? '是（需 colorDepth > 24）' : '否'
                        }}</span>
                        <span class="k">userAgent</span>
                        <span class="v hdr-debug-ua" :title="dbg.detection.userAgent">
                            {{ dbg.detection.userAgent || '(无)' }}
                        </span>
                        <span class="k">canvas 2D display-p3</span>
                        <span class="v" :class="canvasSupport.canvas2dP3 ? 'ok' : 'bad'">
                            {{ canvasSupport.canvas2dP3 ? '支持（仅扩色域）' : '不支持' }}
                        </span>
                        <span class="k">canvas WebGPU</span>
                        <span class="v" :class="canvasSupport.webgpu ? 'ok' : 'bad'">
                            {{
                                canvasSupport.webgpu
                                    ? `入口可用（rgba16float+extended 实测见 hdr-test/canvas-hdr.html，Chrome ${canvasSupport.chromeVersion ?? '?'}）`
                                    : '不支持（樱花保持 sRGB 显示）'
                            }}
                        </span>
                    </div>
                </section>

                <!-- 运行状态 -->
                <section class="hdr-debug-section">
                    <h3>运行状态</h3>
                    <div v-if="dbg.info" class="hdr-debug-grid">
                        <span class="k">检测支持</span>
                        <span class="v" :class="dbg.info.detected ? 'ok' : 'bad'">
                            {{ dbg.info.detected ? '✓' : '✗' }}
                        </span>
                        <span class="k">有效支持</span>
                        <span class="v" :class="dbg.info.supported ? 'ok' : 'bad'">
                            {{ dbg.info.supported ? '✓' : '✗' }}
                        </span>
                        <span class="k">store.hdr_enabled</span>
                        <span class="v">{{ dbg.info.enabled }}</span>
                        <span class="k">强度 / 倍率</span>
                        <span class="v"
                            >{{ dbg.info.intensity }}% / ×{{ dbg.info.multiplier }}</span
                        >
                        <span class="k">body.hdr-active</span>
                        <span class="v">{{ dbg.info.active }}</span>
                        <span class="k">--hdr-level</span>
                        <span class="v">{{ dbg.info.cssLevel || '(未设置)' }}</span>
                        <span class="k">Rec2020 探针</span>
                        <span class="v" :class="dbg.info.probeInjected ? 'ok' : ''">
                            {{ dbg.info.probeInjected ? '已注入' : '未注入' }}
                        </span>
                        <span class="k">探针就绪</span>
                        <span class="v" :class="dbg.info.probeReady ? 'ok' : 'bad'">
                            {{
                                dbg.info.probeReady
                                    ? '✓ 已注入并解码（视口外为设计摆放）'
                                    : '✗ 未注入或未解码（HDR 必然失效）'
                            }}
                        </span>
                        <span class="k">探针所在宿主</span>
                        <span class="v" :class="dbg.info.probeHosts > 0 ? 'ok' : 'bad'">
                            {{ dbg.info.probeHosts }} 个层（需与内容同层才生效）
                        </span>
                        <span class="k">兼容模式</span>
                        <span class="v" :class="dbg.info.compatMode ? 'warn-soft' : ''">
                            {{ dbg.info.compatMode ? '开（保守回退）' : '关' }}
                        </span>
                        <span class="k">增益算法</span>
                        <span class="v">
                            {{
                                dbg.info.gainMode === 'gain_map'
                                    ? '增益图（v3：仅高光）'
                                    : '均匀倍率（v2 兼容）'
                            }}
                        </span>
                        <span class="k">大亮区限幅</span>
                        <span class="v">{{ dbg.info.areaCap ? '开' : '关' }}</span>
                        <span class="k">肩部压缩</span>
                        <span class="v">{{ dbg.info.shoulder ? '开' : '关' }}</span>
                        <span class="k">去饱和</span>
                        <span class="v">{{ dbg.info.desat }}%</span>
                        <span class="k">增益膝点</span>
                        <span class="v">{{ dbg.info.knee }}%</span>
                        <span class="k">canvas HDR 层</span>
                        <span class="v" :class="canvasLayerSummary.active ? 'ok' : ''">
                            {{ canvasLayerSummary.text }}
                        </span>
                    </div>
                </section>

                <!-- 调试控件 -->
                <section class="hdr-debug-section">
                    <h3>调试控件</h3>
                    <div class="hdr-debug-control-row">
                        <label class="hdr-debug-checkbox">
                            <input
                                type="checkbox"
                                :checked="dbg.info?.forceEnabled ?? false"
                                @change="onForceChange"
                            />
                            强制视为 HDR 支持（忽略检测；SDR 下超范围值被钳制为白，无害）
                        </label>
                    </div>
                    <div class="hdr-debug-control-row">
                        <label class="hdr-debug-checkbox">
                            <input
                                type="checkbox"
                                :checked="dbg.info?.compatMode ?? false"
                                @change="onCompatChange"
                            />
                            兼容模式（保守回退：清零亚克力 backdrop-filter、探针留在组件内； WE
                            里新机制失效时开这个）
                        </label>
                    </div>
                    <div class="hdr-debug-control-row">
                        <span class="k">强度</span>
                        <input
                            class="hdr-debug-range"
                            type="range"
                            min="100"
                            max="300"
                            step="5"
                            :value="dbg.info?.intensity ?? 150"
                            @input="onIntensityInput"
                        />
                        <span class="v">{{ dbg.info?.intensity ?? 150 }}%</span>
                    </div>
                    <div class="hdr-debug-control-row hdr-debug-actions">
                        <button class="hdr-debugger-btn" @click="onReapply">重新应用</button>
                        <button class="hdr-debugger-btn" @click="onRemove">临时移除</button>
                        <button class="hdr-debugger-btn" @click="onCopy">复制诊断</button>
                    </div>
                </section>

                <!-- 目标元素 -->
                <section class="hdr-debug-section">
                    <h3>目标元素（{{ dbg.targets.length }}）</h3>
                    <div v-if="dbg.targets.length === 0" class="hdr-debug-empty">
                        无目标元素（相关组件未显示或未匹配选择器）
                    </div>
                    <table v-else class="hdr-debug-table">
                        <thead>
                            <tr>
                                <th>选择器</th>
                                <th>文本</th>
                                <th>亮度</th>
                                <th>资格</th>
                                <th>内联背景色</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="(t, i) in dbg.targets" :key="t.selector + i">
                                <td class="mono">{{ t.selector }}</td>
                                <td class="mono" :title="t.color">{{ t.text || '(空)' }}</td>
                                <td class="mono">{{ t.luminance }}</td>
                                <td>
                                    <span
                                        class="hdr-debug-badge"
                                        :class="t.eligible ? 'on' : 'off'"
                                    >
                                        {{ t.eligible ? '增强' : '跳过' }}
                                    </span>
                                </td>
                                <td class="mono">
                                    <span
                                        v-if="t.inlineColor"
                                        class="hdr-debug-swatch"
                                        :style="{ background: t.inlineColor }"
                                    ></span>
                                    {{ t.inlineColor || '—' }}
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </section>

                <!-- 现场排查（逐个开关找变量） -->
                <section class="hdr-debug-section">
                    <h3>现场排查（{{ appliedBisectCount }} 项已开启）</h3>
                    <p class="hdr-debug-note">
                        页面级 HDR 判定没有对外可读的信号，只能靠试。逐个打开下面的开关，
                        每次看<b>时钟文字是否发光</b>——让文字亮起来的那一项就是变量所在。
                        也可先用「只留 #app-root」确认这个页面到底能不能出 HDR。 开关只改临时 inline
                        样式，随时可全部还原。
                    </p>
                    <div class="hdr-debug-control-row">
                        <button class="hdr-debugger-btn" @click="onResetBisect">全部还原</button>
                        <button class="hdr-debugger-btn" @click="onCopyBisectResult">
                            复制排查结论
                        </button>
                    </div>
                    <div class="hdr-debug-bisect">
                        <label
                            v-for="b in dbg.bisect"
                            :key="b.id"
                            class="hdr-debug-checkbox hdr-debug-bisect-item"
                            :class="{ on: b.applied }"
                        >
                            <input
                                type="checkbox"
                                :checked="b.applied"
                                @change="onBisectChange(b.id, $event)"
                            />
                            <span class="hdr-debug-bisect-label">{{ b.label }}</span>
                            <span class="hdr-debug-bisect-hint">{{ b.hint }}</span>
                        </label>
                    </div>
                </section>

                <!-- 合成阻断扫描 -->
                <section class="hdr-debug-section">
                    <h3>合成阻断扫描（{{ dbg.blockers.length }}）</h3>
                    <p class="hdr-debug-note">
                        判据来自 hdr-test/css-matrix.html 的 95 项实测：只有把元素提升为
                        <b>合成器层</b>的属性才阻断 HDR —— <code>position: fixed/sticky</code>、
                        定位元素上非 auto 的 <code>z-index</code>、<code>contain: strict</code>、 非
                        normal 的 <code>mix-blend-mode</code>、3D 变换、
                        <code>backface-visibility: hidden</code>、<code>backdrop-filter</code>、
                        <code>will-change: transform/opacity/filter</code>、运行中的
                        <code>animation</code>。
                        绘制期表面（<code>opacity</code>、<code>filter</code>、<code>clip-path</code>、
                        <code>mask</code>、2D
                        <code>transform</code>、<code>text-shadow</code>）与父层 共用
                        backing，实测<b>不</b>阻断。 「已被同层探针覆盖」= 该层里已有 Rec2020
                        探针，层提升不再有害 （宿主自身建层属于这种）。
                    </p>
                    <div v-if="dbg.blockers.length === 0" class="hdr-debug-empty">
                        链上无任何可疑属性 —— 若仍不发光，问题在渲染环境 （系统 HDR 开关 /
                        该窗口所在显示器 / 合成器），不在 CSS。
                    </div>
                    <table v-else class="hdr-debug-table">
                        <thead>
                            <tr>
                                <th>节点</th>
                                <th>属性</th>
                                <th>值</th>
                                <th>说明</th>
                                <th>判定</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="(b, i) in dbg.blockers" :key="b.node + b.prop + i">
                                <td class="mono">{{ b.node }}</td>
                                <td class="mono">{{ b.prop }}</td>
                                <td class="mono" :title="b.value">{{ b.value }}</td>
                                <td :title="b.selectors.join(', ')">{{ b.note }}</td>
                                <td>
                                    <span
                                        class="hdr-debug-badge"
                                        :class="
                                            b.verdict === 'cleared'
                                                ? 'on'
                                                : b.verdict === 'unhandled'
                                                  ? 'warn'
                                                  : b.verdict === 'covered'
                                                    ? 'on'
                                                    : 'off'
                                        "
                                    >
                                        {{
                                            b.verdict === 'cleared'
                                                ? '阻断·已清除'
                                                : b.verdict === 'unhandled'
                                                  ? '阻断·未处理'
                                                  : b.verdict === 'covered'
                                                    ? '阻断·已被探针覆盖'
                                                    : '非阻断'
                                        }}
                                    </span>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </section>
            </div>

            <!-- 状态栏 -->
            <div class="hdr-debugger-status">
                <span>{{ dbg.statusText }}</span>
                <label class="hdr-debug-auto-refresh">
                    <input v-model="autoRefresh" type="checkbox" />
                    自动刷新 (1s)
                </label>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import {
    closeHDRDebugger,
    copyHDRDiagnostics,
    copyText,
    reapplyHDREffect,
    refreshHDRDebugger,
    removeHDREffectTemporarily,
    resetHDRBisect,
    setHDRIntensity,
    toggleForce,
    toggleHDRBisect,
    toggleHDRCompatMode,
} from './index';
import {
    hdrGradientCssText,
    WHITE_LABEL_VALUES,
    WHITE_SCALE_VALUES,
    whiteSwatchCssText,
} from './demo';
import { getHDRCanvasSupport } from '../canvas';
import { useHDRDebuggerStore } from './store';

const dbg = useHDRDebuggerStore();

/** canvas HDR 能力（进程内缓存，首次取值后不再变化） */
const canvasSupport = getHDRCanvasSupport();

/** canvas HDR 显示层状态摘要（读 store 快照，随 1s 自动刷新更新；直接读模块
 * 状态会被 computed 缓存住、永远停在面板首次渲染时的值） */
const canvasLayerSummary = computed(() => {
    const layers = dbg.canvasLayers;
    if (layers.length === 0) {
        return { active: false, text: '无注册层（HDR 关闭或无接入方）' };
    }
    const on = layers.filter(l => l.active);
    const off = layers.filter(l => !l.active);
    const detail = on
        .map(l => `${l.key} ${l.sourceSize}${l.bypass ? '（SDR 对照中）' : ''}`)
        .join('、');
    const offText = off.length
        ? `；待激活: ${off.map(l => `${l.key}（${l.reason || '等待重试'}）`).join('、')}`
        : '';
    return {
        active: on.length > 0,
        text: `${on.length}/${layers.length} 激活: ${detail}${offText}`,
    };
});

/** 激活状态徽章（标题栏） */
const activeBadge = computed(() => {
    if (dbg.info?.active) return { text: '效果激活中', class: 'on' };
    if (dbg.info?.supported) return { text: '支持但未启用', class: 'off' };
    return { text: '环境不支持 HDR', class: 'off' };
});

/** HDR 颜色条的 background 值（教程逐字复刻，静态） */
const gradientCss = hdrGradientCssText();

/**
 * color() 不支持时的兜底斜纹：与 color() 值先后声明在同一 background 中，
 * 支持时被后者覆盖；不支持时格子/色条呈斜纹而非透明——
 * 用于区分「渲染器丢弃 color()」和「解析成功但无 HDR 管线（≥1 全钳为白）」。
 */
const FALLBACK_HATCH = 'repeating-linear-gradient(45deg, #262626 0 4px, #4d4d4d 4px 8px)';

/** 色阶格子内联样式（兜底斜纹在前，color() 在后） */
function cellStyle(v: number): string {
    return `background:${FALLBACK_HATCH};background:${whiteSwatchCssText(v)}`;
}

/** 形态对照用的固定 HDR 值 */
const FORM_VALUE = 2.4;

/**
 * 「背景裁剪文字」形态的内联样式：与组件文字完全同一条渲染路径。
 * 用 cellStyle 同款兜底，保证不支持 color() 时显示斜纹而不是变透明。
 */
function clipTextStyle(v: number): string {
    return (
        cellStyle(v) +
        ';-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent'
    );
}

/**
 * 另一种「文字裁剪」写法：不动 -webkit-text-fill-color，改为把 color 设为透明。
 * 两者视觉等价，但可能走不同的绘制路径——如果 -webkit-text-fill-color 那条被钳制
 * 而这条没有，组件就该换用这条。
 */
function clipTextStyleColor(v: number): string {
    return cellStyle(v) + ';-webkit-background-clip:text;background-clip:text;color:transparent';
}

/**
 * 组件原状：同一颜色的文字 + 模糊文字阴影（--*-blur-enabled 开启时的真实样子）。
 * 模糊阴影要独立离屏图层，文字裁剪填充在其中被钳制回 SDR——这一格用来证明机制。
 */
function clipTextStyleShadow(v: number): string {
    return clipTextStyle(v) + ';text-shadow:0 0 12px rgb(255, 204, 204)';
}

/** 颜色条内联样式 */
const gradientStyle = `background:${FALLBACK_HATCH};background:${gradientCss}`;

/** 点击色样/色条复制其 CSS */
function onCopySwatch(cssText: string): void {
    copyText(cssText, '颜色 CSS 已复制');
}

/** 自动刷新开关（面板打开期间 1Hz 采集快照） */
const autoRefresh = ref(true);
let refreshTimer: ReturnType<typeof setInterval> | null = null;

function stopTimer(): void {
    if (refreshTimer !== null) {
        clearInterval(refreshTimer);
        refreshTimer = null;
    }
}

watch(
    () => dbg.visible,
    visible => {
        stopTimer();
        if (visible && autoRefresh.value) {
            refreshTimer = setInterval(refreshHDRDebugger, 1000);
        }
    },
    { immediate: true }
);

watch(autoRefresh, enabled => {
    stopTimer();
    if (enabled && dbg.visible) {
        refreshTimer = setInterval(refreshHDRDebugger, 1000);
    }
});

/** 已开启的排查开关数（标题用） */
const appliedBisectCount = computed(() => dbg.bisect.filter(b => b.applied).length);

function onBisectChange(id: string, event: Event): void {
    toggleHDRBisect(id, (event.target as HTMLInputElement).checked);
}

function onResetBisect(): void {
    resetHDRBisect();
}

/** 复制「当前开着哪些开关」——排查结论全靠它回传 */
function onCopyBisectResult(): void {
    const on = dbg.bisect.filter(b => b.applied).map(b => b.label);
    const text =
        `=== HDR 现场排查 ===\n` +
        `已开启 (${on.length}): ${on.length ? on.join(' / ') : '(无)'}\n` +
        `未开启: ${
            dbg.bisect
                .filter(b => !b.applied)
                .map(b => b.label)
                .join(' / ') || '(无)'
        }\n` +
        `探针就绪(视口外=设计摆放): ${dbg.info?.probeReady ?? '?'}\n` +
        `效果激活: ${dbg.info?.active ?? '?'}`;
    copyText(text, '排查结论已复制');
}

function onClose(): void {
    closeHDRDebugger();
}

function onForceChange(event: Event): void {
    toggleForce((event.target as HTMLInputElement).checked);
}

function onCompatChange(event: Event): void {
    toggleHDRCompatMode((event.target as HTMLInputElement).checked);
}

function onIntensityInput(event: Event): void {
    setHDRIntensity(Number((event.target as HTMLInputElement).value));
}

function onReapply(): void {
    reapplyHDREffect();
}

function onRemove(): void {
    removeHDREffectTemporarily();
}

function onCopy(): void {
    copyHDRDiagnostics();
}

onBeforeUnmount(stopTimer);
</script>
