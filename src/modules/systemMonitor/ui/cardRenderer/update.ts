/**
 * Card-mode DOM content updates for the System Monitor.
 *
 * Extracted from cardRenderer.ts (Card-mode renderer).
 *
 * DOM 复用说明：卡片每轮询周期（默认 2s）更新一次。早期实现每周期把
 * meta 网格与全部 spark canvas 整删整建（innerHTML='' + 重建节点），
 * 持续制造 DOM churn / GC / 回流；现在按结构签名 diff——结构不变时
 * 只更新变化的文本并重绘既有 canvas，结构变化（布局/通道增减）才重建。
 */

import { globalT } from '@/utils/i18n';

import { formatBytes } from '../../api/formatters';
import type {
    CardPayload,
    CardRenderData,
    SparkChannel,
    SystemMonitorCardDomRefs,
} from '../../types';
import { CARD_CLASS, createDiskCard } from './create';
import { routeSparkCanvas } from './sparks';

/** 单张卡片的 spark 结构缓存（按卡片元素隔离） */
interface SparkPairCache {
    /** 通道布局签名：layout + 各通道 kind 序列，变化即重建 */
    signature: string;
    heads: HTMLElement[];
    canvases: HTMLCanvasElement[];
    /** 上次写入的 head innerHTML，避免相同内容反复触发 HTML 解析 */
    headHtml: string[];
}

const sparkCaches = new WeakMap<HTMLElement, SparkPairCache>();
const metaHtmlCaches = new WeakMap<HTMLElement, string[]>();

/**
 * Update all card DOM elements with the latest render data.
 * Draws sparklines via requestAnimationFrame.
 */
export function updateCards(
    refs: SystemMonitorCardDomRefs,
    data: CardRenderData,
    style?: { monitorColor?: string; monitorSize?: number }
): void {
    updateSingleCard(refs.cards.cpu, data.cpu, refs.canvases, style);
    updateSingleCard(refs.cards.gpu, data.gpu, refs.canvases, style);
    updateSingleCard(refs.cards.memory, data.memory, refs.canvases, style);
    updateSingleCard(refs.cards.network, data.network, refs.canvases, style);
    updateDiskCards(refs, data.disks, style);
}

function updateSingleCard(
    cardEl: HTMLElement | null,
    payload: CardPayload | null,
    canvases: Map<string, HTMLCanvasElement>,
    style?: { monitorColor?: string; monitorSize?: number }
): void {
    if (!cardEl) return;
    if (!payload) {
        cardEl.style.display = 'none';
        return;
    }
    cardEl.style.display = '';

    // Apply font color and size from config
    if (style?.monitorColor) cardEl.style.color = style.monitorColor;
    if (style?.monitorSize) cardEl.style.fontSize = `${style.monitorSize}px`;

    // Label
    const labelEl = cardEl.querySelector<HTMLElement>(`.${CARD_CLASS}__label`);
    if (labelEl && labelEl.textContent !== payload.label) labelEl.textContent = payload.label;

    // Value + extra
    const valueEl = cardEl.querySelector<HTMLElement>(`.${CARD_CLASS}__value`);
    const extraEl = cardEl.querySelector<HTMLElement>(`.${CARD_CLASS}__extra`);
    if (valueEl && valueEl.textContent !== payload.value) valueEl.textContent = payload.value;
    if (extraEl && extraEl.textContent !== (payload.extra ?? '')) {
        extraEl.textContent = payload.extra ?? '';
    }

    // Meta grid
    updateMetaGrid(cardEl.querySelector<HTMLElement>(`.${CARD_CLASS}__meta`), payload.meta);

    // Sparks
    const sparksEl = cardEl.querySelector<HTMLElement>(`.${CARD_CLASS}__sparks`);
    if (!sparksEl) return;

    const metric = cardEl.dataset.metric ?? 'unknown';
    const kinds = payload.sparks.map(ch => ch?.kind ?? 'none');
    const signature = `${payload.sparkLayout}|${kinds.join(',')}`;
    const cache = sparkCaches.get(cardEl);

    if (!cache || cache.signature !== signature) {
        rebuildSparks(cardEl, sparksEl, metric, payload, canvases, signature);
    } else {
        refreshSparks(payload, cache);
    }
}

/** meta 网格：条目数不变时逐 span 原地更新，仅变化项重写 innerHTML */
function updateMetaGrid(
    metaEl: HTMLElement | null,
    entries: { label: string; value: string }[]
): void {
    if (!metaEl) return;
    const htmls = entries.map(entry => `${entry.label} <b>${entry.value}</b>`);
    const cached = metaHtmlCaches.get(metaEl);

    if (!cached || cached.length !== htmls.length) {
        metaEl.innerHTML = '';
        for (const html of htmls) {
            const span = document.createElement('span');
            span.innerHTML = html;
            metaEl.appendChild(span);
        }
    } else {
        for (let i = 0; i < htmls.length; i++) {
            if (cached[i] === htmls[i]) continue;
            const span = metaEl.children[i] as HTMLElement | undefined;
            if (span) span.innerHTML = htmls[i]!;
        }
    }
    metaHtmlCaches.set(metaEl, htmls);
}

/** spark 结构未变：更新 head 文本并重绘既有 canvas（节点零增删） */
function refreshSparks(payload: CardPayload, cache: SparkPairCache): void {
    for (let i = 0; i < payload.sparks.length; i++) {
        const ch = payload.sparks[i];
        if (!ch) continue;

        const html = buildSparkHead(ch);
        if (cache.headHtml[i] !== html) {
            const head = cache.heads[i];
            if (head) head.innerHTML = html;
            cache.headHtml[i] = html;
        }

        const canvas = cache.canvases[i];
        if (canvas) {
            // Defer sparkline drawing to next frame so the canvas is laid out
            requestAnimationFrame(() => routeSparkCanvas(canvas, ch));
        }
    }
}

/** spark 结构变化（布局/通道增减）：整区重建并刷新缓存 */
function rebuildSparks(
    cardEl: HTMLElement,
    sparksEl: HTMLElement,
    metric: string,
    payload: CardPayload,
    canvases: Map<string, HTMLCanvasElement>,
    signature: string
): void {
    // 清掉该 metric 的旧映射，避免布局收缩后残留指向已脱离 DOM 的 canvas
    const prefix = `${metric}.`;
    for (const key of Array.from(canvases.keys())) {
        if (key.startsWith(prefix)) canvases.delete(key);
    }

    // Keep sysmon-card__sparks for CSS grid display + spark-cell for layout variants
    const nextClass = `sysmon-card__sparks spark-cell spark-cell--${payload.sparkLayout}`;
    if (sparksEl.className !== nextClass) sparksEl.className = nextClass;
    sparksEl.innerHTML = '';

    const cache: SparkPairCache = { signature, heads: [], canvases: [], headHtml: [] };

    for (let i = 0; i < payload.sparks.length; i++) {
        const ch = payload.sparks[i];
        if (!ch) continue;

        const pair = document.createElement('div');
        pair.className = 'spark-pair';

        // Head with label + current value
        const head = document.createElement('div');
        head.className = 'head';
        head.innerHTML = buildSparkHead(ch);
        pair.appendChild(head);

        // Canvas
        const canvas = document.createElement('canvas');
        canvas.className = 'spark';
        canvas.dataset.spark = metric;
        canvas.dataset.kind = ch.kind;
        // Give the canvas an initial fixed size so getBoundingClientRect
        // returns something meaningful even before the first layout pass.
        canvas.width = 180;
        canvas.height = 28;
        canvas.style.width = '100%';
        canvas.style.height = '28px';
        pair.appendChild(canvas);

        sparksEl.appendChild(pair);

        const key = `${metric}.${ch.kind}`;
        canvases.set(key, canvas);

        cache.heads.push(head);
        cache.canvases.push(canvas);
        cache.headHtml.push(head.innerHTML);

        // Defer sparkline drawing to next frame so the canvas is laid out
        requestAnimationFrame(() => routeSparkCanvas(canvas, ch));
    }

    sparkCaches.set(cardEl, cache);
}

function buildSparkHead(ch: SparkChannel): string {
    const { kind, displayValue, tag, range } = ch;
    const display = displayValue ?? '--';

    switch (kind) {
        case 'util':
            return `<span>${globalT('sysmon_card_util')} <b>${display}</b>${tag ? tagHtml(tag) : ''}</span><span class="axis">${globalT('sysmon_card_axis_util')}</span>`;
        case 'temp': {
            const rangeStr = range ? `${range.lo}–${range.hi}°C` : '';
            return `<span>${globalT('sysmon_card_temp')} <b>${display}</b>${tag ? tagHtml(tag) : ''}</span><span class="axis">${rangeStr}</span>`;
        }
        case 'power':
            return `<span>${globalT('sysmon_card_power')} <b>${display}</b>${tag ? tagHtml(tag) : ''}</span><span class="axis">${globalT('sysmon_card_axis_power')}</span>`;
        case 'vram':
            return `<span>${globalT('sysmon_card_vram')} <b>${display}</b></span><span class="axis">${globalT('sysmon_card_axis_util')}</span>`;
        case 'read': {
            const rangeStr = range ? `0–${formatBytes(range.hi)}/s` : '';
            return `<span>${globalT('sysmon_card_read')} <b>${display}</b></span><span class="axis">${rangeStr}</span>`;
        }
        case 'write': {
            const rangeStr = range ? `0–${formatBytes(range.hi)}/s` : '';
            return `<span>${globalT('sysmon_card_write')} <b>${display}</b></span><span class="axis">${rangeStr}</span>`;
        }
        case 'activity':
            return `<span>${globalT('sysmon_card_activity')} <b>${display}</b>${tag ? tagHtml(tag) : ''}</span><span class="axis">${globalT('sysmon_card_axis_activity')}</span>`;
        case 'rx':
            return `<span class="dir-rx">${globalT('sysmon_card_rx')} <b>${display}</b></span>`;
        case 'tx':
            return `<span class="dir-tx">${globalT('sysmon_card_tx')} <b>${display}</b></span>`;
        case 'rx-tx':
            return `<span><span class="dir-rx">${globalT('sysmon_card_rx')} <b>${display}</b></span> &nbsp; <span class="dir-tx">${globalT('sysmon_card_tx')} <b>${ch.dirTxDisplay ?? display}</b></span></span><span class="axis">${globalT('sysmon_card_axis_last_2_min')}</span>`;
        default:
            return `<span>${kind} <b>${display}</b></span>`;
    }
}

function tagHtml(text: string): string {
    return ` <span class="tag">${escapeHtml(text)}</span>`;
}

function escapeHtml(s: string): string {
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function updateDiskCards(
    refs: SystemMonitorCardDomRefs,
    disks: CardPayload[],
    style?: { monitorColor?: string; monitorSize?: number }
): void {
    const existing = refs.cards.disks;
    const anchor = refs.cards.network;

    // 磁盘数量减少：只移除多余的卡，不再整删整建
    while (existing.length > disks.length) {
        existing.pop()?.remove();
    }

    // 数量增加：按序复用既有卡、只为新卡建节点（保持在 network 卡之后）
    let last = anchor;
    for (let i = 0; i < disks.length; i++) {
        const disk = disks[i];
        if (!disk) continue;

        let cardEl = existing[i];
        if (!cardEl) {
            cardEl = createDiskCard(i);
            if (last) {
                last.after(cardEl);
            } else {
                refs.container.appendChild(cardEl);
            }
            existing[i] = cardEl;
        }
        updateSingleCard(cardEl, disk, refs.canvases, style);
        last = cardEl;
    }
}
