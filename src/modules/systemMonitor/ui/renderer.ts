import { getColorForValue } from '../api/formatters';
import { MAX_HISTORY_LENGTH } from '../constants';

/**
 * Pure functions that update the visual representation of monitor rows.
 *
 * The DOM contract is fixed in `index.html`:
 *   <div class="sysmon-row" data-metric="...">
 *       <div class="sysmon-text">
 *           <span class="sysmon-label">…</span>           <!-- cpu/gpu/memory only -->
 *           <span class="sysmon-value">…</span>          <!-- cpu/gpu/memory only -->
 *           <span class="sysmon-extra">…</span>          <!-- cpu/gpu/memory only -->
 *           <span class="sysmon-net sysmon-net-down">…</span> <!-- network only -->
 *           <span class="sysmon-net sysmon-net-up">…</span>   <!-- network only -->
 *       </div>
 *       <div class="sysmon-viz"></div>                   <!-- bar / curve go here -->
 *   </div>
 *
 * SCSS owns the placement of label vs value vs bar/curve (via the
 * `sysmon-row--curve` modifier class on the row and `sysmon-viz--bar` /
 * `sysmon-viz--curve` modifier classes on the viz slot). The renderer
 * only writes text into existing slots and creates/removes bar / canvas
 * children of `.sysmon-viz`.
 */

export type HistoryType = 'cpu' | 'gpu' | 'memory';
export type DisplayMode = 'text' | 'curve' | 'bar' | 'none';
export type Metric = 'cpu' | 'gpu' | 'memory' | 'network';

/** Payload describing the textual and numeric content of a row. */
export interface RowPayload {
    /** Primary numeric value 0–100 (drives bar width / curve color).
     *  Required for cpu/gpu/memory rows. Network rows can omit it because
     *  they expose two values (rx/tx) instead of a single one. */
    value?: number;
    /** Optional secondary text shown next to the value (e.g. "56°C"). */
    extra?: string;
    /** Network only: download text (e.g. "↓ 382.5 B/s"). */
    netRx?: string;
    /** Network only: upload text (e.g. "↑ 902.5 B/s"). */
    netTx?: string;
    /** Network only: download bar percentage 0–100. */
    netRxPct?: number;
    /** Network only: upload bar percentage 0–100. */
    netTxPct?: number;
}

/** Append a value to a rolling history buffer, capped at MAX_HISTORY_LENGTH. */
export function pushHistory(history: number[], value: number): void {
    history.push(value);
    if (history.length > MAX_HISTORY_LENGTH) {
        history.shift();
    }
}

/**
 * Clear any visualization (canvas, bar, dual-bar) currently inside the row's
 * `.sysmon-viz` slot. Uses a `while` loop instead of `innerHTML = ''` so
 * event listeners (e.g. canvas-bound ResizeObservers) are torn down cleanly
 * across all browsers and test environments.
 */
function clearViz(row: HTMLElement): void {
    const viz = row.querySelector<HTMLElement>('.sysmon-viz');
    if (!viz) return;
    while (viz.firstChild) {
        viz.removeChild(viz.firstChild);
    }
}

/**
 * Set the simple-row textual content: `<value>%` plus an optional `(extra)`.
 * The HTML defines a `.sysmon-value` and `.sysmon-extra` slot inside
 * `.sysmon-text`; we only update the text, never the structure.
 */
/** 行内槽位引用缓存：DOM 契约固定，行元素生命周期内只需查询一次 */
interface RowRefs {
    viz: HTMLElement | null;
    valueEl: Element | null;
    extraEl: Element | null;
    downEl: Element | null;
    upEl: Element | null;
}
const rowRefs = new WeakMap<HTMLElement, RowRefs>();

function getRowRefs(row: HTMLElement): RowRefs {
    let refs = rowRefs.get(row);
    if (!refs) {
        refs = {
            viz: row.querySelector<HTMLElement>('.sysmon-viz'),
            valueEl: row.querySelector('.sysmon-value'),
            extraEl: row.querySelector('.sysmon-extra'),
            downEl: row.querySelector('.sysmon-net-down'),
            upEl: row.querySelector('.sysmon-net-up'),
        };
        rowRefs.set(row, refs);
    }
    return refs;
}

function writeSimpleText(row: HTMLElement, value: number, extra: string | undefined): void {
    const { valueEl, extraEl } = getRowRefs(row);
    const valueText = `${value}%`;
    const extraText = extra ? `(${extra})` : '';
    // textContent 赋值即使内容相同也会替换文本节点；仅在变化时写入
    if (valueEl && valueEl.textContent !== valueText) valueEl.textContent = valueText;
    if (extraEl && extraEl.textContent !== extraText) extraEl.textContent = extraText;
}

/** Set the network-row textual content: `↓ rx  ↑ tx`. */
function writeNetworkText(row: HTMLElement, rx: string, tx: string): void {
    const { downEl, upEl } = getRowRefs(row);
    const downText = `↓${rx}`;
    const upText = `↑${tx}`;
    if (downEl && downEl.textContent !== downText) downEl.textContent = downText;
    if (upEl && upEl.textContent !== upText) upEl.textContent = upText;
}

/**
 * Render a single fill bar into a viz container.
 * `cls` lets callers (e.g. network) customize the fill class.
 */
function makeBar(fillPct: number, fillClass = 'sysmon-bar-fill'): HTMLElement {
    const clamped = Math.max(0, Math.min(100, fillPct));
    const track = document.createElement('div');
    track.className = 'sysmon-bar';
    const fill = document.createElement('div');
    fill.className = fillClass;
    fill.style.width = `${clamped}%`;
    fill.style.background = getColorForValue(clamped);
    track.appendChild(fill);
    return track;
}

/**
 * Draw a curve onto an existing canvas (or create a new one via drawCurveInto).
 *
 * Layout: the curve spans the FULL width of the canvas, with the most
 * recent data point pinned to the right edge. We scale the x-step so that
 * `MAX_HISTORY_LENGTH` samples would fill the canvas.
 *
 * Canvas is resized only when the parent's layout dimensions change,
 * avoiding unnecessary buffer reallocation on every poll cycle.
 */
function drawCurveOnCanvas(canvas: HTMLCanvasElement, history: number[]): void {
    if (history.length < 2) return;

    const parent = canvas.parentElement;
    if (!parent) return;

    const rect = parent.getBoundingClientRect();
    const cssWidth = Math.max(1, Math.round(rect.width) || 80);
    const cssHeight = Math.max(1, Math.round(rect.height) || 24);

    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const neededW = Math.round(cssWidth * dpr);
    const neededH = Math.round(cssHeight * dpr);

    // Only resize the canvas buffer when dimensions actually change
    if (canvas.width !== neededW || canvas.height !== neededH) {
        canvas.width = neededW;
        canvas.height = neededH;
        canvas.style.width = `${cssWidth}px`;
        canvas.style.height = `${cssHeight}px`;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Reset transform and clear before drawing
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const w = cssWidth;
    const h = cssHeight;
    const lastValue = history[history.length - 1] ?? 0;
    const stroke = getColorForValue(lastValue);
    const fill = getColorForValue(lastValue, 0.3);

    // ---- Baseline (subtle dashed line at 0%) ---------------------
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(0, h - 0.5);
    ctx.lineTo(w, h - 0.5);
    ctx.stroke();
    ctx.restore();

    // ---- Curve geometry ------------------------------------------
    const step = w / (MAX_HISTORY_LENGTH - 1);
    const startX = w - (history.length - 1) * step;

    // ---- Area fill (drawn first so the stroke sits on top) ------
    ctx.beginPath();
    ctx.moveTo(startX, h);
    history.forEach((value, index) => {
        const x = startX + index * step;
        const y = h - (value / 100) * h;
        ctx.lineTo(x, y);
    });
    const lastX = startX + (history.length - 1) * step;
    ctx.lineTo(lastX, h);
    ctx.closePath();
    const gradient = ctx.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, fill);
    gradient.addColorStop(1, 'transparent');
    ctx.fillStyle = gradient;
    ctx.fill();

    // ---- Stroke --------------------------------------------------
    ctx.beginPath();
    history.forEach((value, index) => {
        const x = startX + index * step;
        const y = h - (value / 100) * h;
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    });
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = stroke;
    ctx.stroke();

    // ---- End-point dot (current value marker) -------------------
    ctx.beginPath();
    ctx.arc(lastX, h - (lastValue / 100) * h, 1.8, 0, Math.PI * 2);
    ctx.fillStyle = stroke;
    ctx.fill();
}

/**
 * Draw a single-line curve into a fresh <canvas> child of `parent`.
 * Returns the canvas (or null if there's not enough history).
 *
 * Prefer `drawCurveOnCanvas` in hot paths to reuse an existing canvas;
 * use this only when creating a canvas for the first time or after a
 * mode switch from bar/text → curve.
 */
function drawCurveInto(parent: HTMLElement, history: number[]): HTMLCanvasElement | null {
    if (history.length < 2) return null;

    const canvas = document.createElement('canvas');
    parent.appendChild(canvas);
    drawCurveOnCanvas(canvas, history);
    return canvas;
}

/** bar 可视化的节点对（track 内含 fill） */
interface BarItem {
    track: HTMLElement;
    fill: HTMLElement;
}

/**
 * viz 槽位当前的可视化结构缓存：跨轮询复用 bar/canvas 节点，
 * 模式切换（bar ↔ curve ↔ text）时才整删整建。
 */
type VizState =
    | { kind: 'bar'; items: BarItem[] }
    | { kind: 'curve'; canvas: HTMLCanvasElement }
    | { kind: 'net-curve'; rx: HTMLCanvasElement; tx: HTMLCanvasElement }
    | { kind: 'empty' };
const vizStates = new WeakMap<HTMLElement, VizState>();

/** 更新单个 bar fill 的宽度与配色（0-100） */
function setBarFill(fill: HTMLElement, pct: number): void {
    const clamped = Math.max(0, Math.min(100, pct));
    fill.style.width = `${clamped}%`;
    fill.style.background = getColorForValue(clamped);
}

/**
 * Render a metric row. Works for cpu / gpu / memory (simple) and network.
 *
 * - `text` mode: writes value/extra (or rx/tx for network) into existing slots.
 * - `bar` mode: writes text + adds a fill bar to the viz slot.
 *   For network, a stacked rx-over-tx bar is drawn.
 * - `curve` mode: writes text + draws a curve canvas into the viz slot.
 *   For network, two curves are drawn (rx above, tx below).
 * - `none` / default: hides the row.
 */
export function renderRow(
    row: HTMLElement | null,
    payload: RowPayload,
    mode: DisplayMode,
    history: number[]
): void {
    if (!row) return;

    const isNetwork = row.dataset.metric === 'network';
    const refs = getRowRefs(row);

    // Text content is always refreshed so the user sees current values,
    // regardless of which visualization is in front.
    if (isNetwork) {
        writeNetworkText(row, payload.netRx ?? '0 B/s', payload.netTx ?? '0 B/s');
    } else {
        // Simple rows always have a value; default to 0 if a caller forgot.
        writeSimpleText(row, payload.value ?? 0, payload.extra);
    }

    const viz = refs.viz;
    if (!viz) return;

    if (mode === 'text' || mode === 'none') {
        clearViz(row);
        vizStates.set(viz, { kind: 'empty' });
        if (mode === 'none') {
            row.style.display = 'none';
        } else {
            row.style.display = '';
        }
        // Drop the mode-driven layout classes on the row and viz slot so
        // the layout collapses back to the default column (text on top,
        // bar slot below). The viz slot itself still has its reserved
        // 6px height from SCSS, so toggling text ↔ bar doesn't reflow
        // neighboring rows.
        row.classList.remove('sysmon-row--curve');
        viz.classList.remove('sysmon-viz--bar', 'sysmon-viz--curve');
        return;
    }

    row.style.display = '';

    // Mark the row + viz slot with mode-driven modifier classes:
    //   - `sysmon-row--curve` switches the row from column to row, so the
    //     viz (first child) sits on the left and the text sits on the right.
    //   - `sysmon-viz--curve` on the viz slot grows its height to 24px.
    //   - `sysmon-viz--bar` is a no-op height-wise (the slot is already
    //     6px tall) but is kept for symmetry / future use.
    row.classList.toggle('sysmon-row--curve', mode === 'curve');
    viz.classList.toggle('sysmon-viz--bar', mode === 'bar');
    viz.classList.toggle('sysmon-viz--curve', mode === 'curve');

    if (mode === 'bar') {
        // 复用既有 bar 节点：结构（bar 数量）不变时只更新宽度/颜色，
        // 不再每轮询整删整建
        const wantCount = isNetwork ? 2 : 1;
        const state = vizStates.get(viz);
        let items: BarItem[];
        if (state?.kind === 'bar' && state.items.length === wantCount) {
            items = state.items;
        } else {
            clearViz(row);
            items = [];
            for (let i = 0; i < wantCount; i++) {
                const fillClass = isNetwork
                    ? `sysmon-bar-fill sysmon-bar-fill--${i === 0 ? 'rx' : 'tx'}`
                    : 'sysmon-bar-fill';
                const track = makeBar(0, fillClass);
                const fill = track.firstElementChild as HTMLElement;
                viz.appendChild(track);
                items.push({ track, fill });
            }
            vizStates.set(viz, { kind: 'bar', items });
        }
        if (isNetwork) {
            setBarFill(items[0]!.fill, payload.netRxPct ?? 0);
            setBarFill(items[1]!.fill, payload.netTxPct ?? 0);
        } else {
            setBarFill(items[0]!.fill, payload.value ?? 0);
        }
        return;
    }

    if (mode === 'curve') {
        if (isNetwork) {
            // Network: two side-by-side lanes — 复用 lane/canvas，仅在结构缺失时重建
            const state = vizStates.get(viz);
            if (state?.kind === 'net-curve') {
                drawCurveOnCanvas(state.rx, history);
                drawCurveOnCanvas(state.tx, history);
            } else {
                clearViz(row);
                const rxLane = document.createElement('div');
                rxLane.className = 'sysmon-viz sysmon-viz--curve';
                const txLane = document.createElement('div');
                txLane.className = 'sysmon-viz sysmon-viz--curve';
                const rx = document.createElement('canvas');
                const tx = document.createElement('canvas');
                rxLane.appendChild(rx);
                txLane.appendChild(tx);
                viz.appendChild(rxLane);
                viz.appendChild(txLane);
                vizStates.set(viz, { kind: 'net-curve', rx, tx });
                drawCurveOnCanvas(rx, history);
                drawCurveOnCanvas(tx, history);
            }
        } else if (history.length < 2) {
            // Not enough data — clear and bail out
            clearViz(row);
            vizStates.set(viz, { kind: 'empty' });
        } else {
            // Simple curve: reuse existing <canvas> to avoid per-poll allocations
            const state = vizStates.get(viz);
            const existingCanvas =
                state?.kind === 'curve'
                    ? state.canvas
                    : viz.querySelector<HTMLCanvasElement>('canvas');
            if (existingCanvas) {
                drawCurveOnCanvas(existingCanvas, history);
                vizStates.set(viz, { kind: 'curve', canvas: existingCanvas });
            } else {
                // First time or mode switch from bar/text → curve
                clearViz(row);
                const created = drawCurveInto(viz, history);
                vizStates.set(
                    viz,
                    created ? { kind: 'curve', canvas: created } : { kind: 'empty' }
                );
            }
        }
    }
}
