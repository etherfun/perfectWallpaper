/**
 * 生成 1×1 Rec2020 ICC 探针 PNG，输出 src/modules/hdr/probe.ts（base64 常量）。
 *
 * 背景：Chrome 只在"页面中存在含 Rec2020 ICC 的图片"时才保留用作背景色的
 * 超范围 color() 分量（HDR 渲染管线开关）。实测自制 v2.4 gamma 矩阵剖面
 * 不被认可——Chrome 需要 HDR 意图标记（cicp 标签 / PQ 传递函数）。
 * 因此优先使用 scripts/rec2020-pq.icc：从教程页实测可用的测试图
 * （flyhigher.top/develop/2693.html 的 superbright.png，ICC v4.4 + cicp +
 * mAB PQ LUT）中原样提取的 9176 字节剖面。无该文件时退回自制剖面（仅占位）。
 *
 * 本脚本是一次性生成工具，产物 probe.ts 已提交仓库，不进构建流程；
 * 仅在需要更换探针（如改色彩空间/尺寸）时手动重跑：node scripts/gen-hdr-probe.js
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ---------- 通用二进制工具 ----------

/** u32 大端写入 */
function putU32(bytes, offset, value) {
    bytes[offset] = (value >>> 24) & 0xff;
    bytes[offset + 1] = (value >>> 16) & 0xff;
    bytes[offset + 2] = (value >>> 8) & 0xff;
    bytes[offset + 3] = value & 0xff;
}

/** u16 大端写入 */
function putU16(bytes, offset, value) {
    bytes[offset] = (value >>> 8) & 0xff;
    bytes[offset + 1] = value & 0xff;
}

/** ICC s15Fixed16 编码 */
const s15Fixed16 = value => Math.round(value * 65536) >>> 0;

/** 四字符码（FourCC）转整数 */
const fourcc = str =>
    (str.charCodeAt(0) << 24) |
    (str.charCodeAt(1) << 16) |
    (str.charCodeAt(2) << 8) |
    str.charCodeAt(3);

/** PNG CRC32 */
function crc32(buf) {
    let table = crc32.table;
    if (!table) {
        table = crc32.table = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            table[n] = c >>> 0;
        }
    }
    let crc = 0xffffffff;
    for (const byte of buf) crc = (crc >>> 8) ^ table[(crc ^ byte) & 0xff];
    return (crc ^ 0xffffffff) >>> 0;
}

// ---------- ICC：Rec2020（BT.2020 原色 + 2.4 gamma）矩阵/TRC 剖面 ----------

/**
 * 由色度坐标求 linear RGB → XYZ 矩阵：
 *   X = x/y, Y = 1, Z = (1-x-y)/y；解 M·s = W(白点) 得各通道缩放。
 */
function rgbToXyzMatrix(primaries, white) {
    const cols = primaries.map(({ x, y }) => [x / y, 1, (1 - x - y) / y]);
    const W = [white.x / white.y, 1, (1 - white.x - white.y) / white.y];

    // 3×3 求逆（伴随矩阵法），M = [[a,b,c],[d,e,f],[g,h,i]]
    const [[a, d, g], [b, e, h], [c, f, i]] = cols; // 列主序展开
    const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    if (Math.abs(det) < 1e-12) throw new Error('degenerate matrix');
    const inv = [
        [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
        [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
        [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det],
    ];
    const scale = inv.map(row => row.reduce((sum, v, k) => sum + v * W[k], 0));
    return cols.map((col, k) => col.map(v => v * scale[k])); // 每列 × 缩放 = rXYZ/gXYZ/bXYZ
}

function buildRec2020Icc() {
    const primaries = [
        { x: 0.708, y: 0.292 }, // R
        { x: 0.17, y: 0.797 }, // G
        { x: 0.131, y: 0.046 }, // B
    ];
    const white = { x: 0.3127, y: 0.329 }; // D65
    const matrix = rgbToXyzMatrix(primaries, white);

    const xyzTag = triplet => {
        const t = new Uint8Array(20);
        const dv = new DataView(t.buffer);
        dv.setUint32(0, fourcc('XYZ '));
        triplet.forEach((v, k) => dv.setInt32(8 + k * 4, s15Fixed16(v)));
        return t;
    };

    // 'curv' count=0 → 参数式 gamma（s15Fixed16）
    const gammaTag = gamma => {
        const t = new Uint8Array(16);
        const dv = new DataView(t.buffer);
        dv.setUint32(0, fourcc('curv'));
        dv.setUint32(4, 0); // reserved
        dv.setUint32(8, 0); // count = 0
        dv.setUint32(12, s15Fixed16(gamma));
        return t;
    };

    const descName = 'rec2020';
    const descTag = (() => {
        // v2 textDescriptionType：ascii + unicode + scriptcode 段
        const ascii = new Uint8Array(descName.length + 1);
        for (let k = 0; k < descName.length; k++) ascii[k] = descName.charCodeAt(k);
        const pad = (4 - (4 + 4 + ascii.length)) % 4;
        const size = 8 + ascii.length + pad + 2 + 4 + 2 + 1 + 67;
        const t = new Uint8Array(size);
        const dv = new DataView(t.buffer);
        dv.setUint32(0, fourcc('desc'));
        dv.setUint32(8, ascii.length);
        t.set(ascii, 12);
        // 其余（unicode/scriptcode 段）保持 0
        return t;
    })();

    const cprtTag = (() => {
        const text = 'Rec2020 HDR probe';
        const ascii = new Uint8Array(text.length + 1);
        for (let k = 0; k < text.length; k++) ascii[k] = text.charCodeAt(k);
        const t = new Uint8Array(8 + ascii.length);
        const dv = new DataView(t.buffer);
        dv.setUint32(0, fourcc('text'));
        t.set(ascii, 8);
        return t;
    })();

    const wtptTag = xyzTag([0, 0, 0]);
    const gamma = 2.4;
    const tags = {
        desc: descTag,
        cprt: cprtTag,
        wtpt: wtptTag,
        rXYZ: xyzTag(matrix[0]),
        gXYZ: xyzTag(matrix[1]),
        bXYZ: xyzTag(matrix[2]),
        rTRC: gammaTag(gamma),
        gTRC: gammaTag(gamma),
        bTRC: gammaTag(gamma),
    };

    const tagCount = Object.keys(tags).length;
    const tagTableSize = 4 + tagCount * 12;
    let bodyOffset = 128 + tagTableSize;
    const entries = [];
    const bodies = [];
    for (const [sig, data] of Object.entries(tags)) {
        const pad = (4 - (data.length % 4)) % 4;
        entries.push({ sig, offset: bodyOffset, size: data.length });
        const padded = new Uint8Array(data.length + pad);
        padded.set(data);
        bodies.push(padded);
        bodyOffset += data.length + pad;
    }

    const total = bodyOffset;
    const icc = new Uint8Array(total);
    const dv = new DataView(icc.buffer);
    putU32(icc, 0, total);
    putU32(icc, 4, 0); // preferred CMM
    putU32(icc, 8, 0x02400000); // 版本 2.4
    putU32(icc, 12, fourcc('mntr')); // device class
    putU32(icc, 16, fourcc('RGB '));
    putU32(icc, 20, fourcc('XYZ ')); // PCS
    putU16(icc, 24, 2025); // date
    putU16(icc, 26, 7);
    putU16(icc, 28, 7);
    putU16(icc, 30, 0);
    putU16(icc, 32, 0);
    putU16(icc, 34, 0);
    putU32(icc, 36, fourcc('acsp'));
    putU32(icc, 64, 0); // rendering intent: perceptual
    // PCS illuminant D50（ICC 规范固定值）
    const pcs = [0.9642, 1.0, 0.8249];
    pcs.forEach((v, k) => putU32(icc, 68 + k * 4, s15Fixed16(v)));

    putU32(icc, 128, tagCount);
    entries.forEach((e, k) => {
        const base = 132 + k * 12;
        putU32(icc, base, fourcc(e.sig));
        putU32(icc, base + 4, e.offset);
        putU32(icc, base + 8, e.size);
    });
    let cursor = 128 + tagTableSize;
    for (const body of bodies) {
        icc.set(body, cursor);
        cursor += body.length;
    }
    return icc;
}

// ---------- PNG 组装（1×1 RGB 中灰 + iCCP + cHRM） ----------

function pngChunk(type, data) {
    const out = new Uint8Array(12 + data.length);
    putU32(out, 0, data.length);
    for (let k = 0; k < 4; k++) out[4 + k] = type.charCodeAt(k);
    out.set(data, 8);
    putU32(out, 8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
}

/** Rec2020 色度 + D65 白点（cHRM，辅助部分校验器） */
function chrmChunkData() {
    const c = new Uint8Array(32);
    const values = [0.3127, 0.329, 0.708, 0.292, 0.17, 0.797, 0.131, 0.046];
    values.forEach((v, k) => putU32(c, k * 4, s15Fixed16(v)));
    return c;
}

function buildProbePng() {
    // 优先使用实测可用的真实 Rec2020 PQ ICC；无则退回自制剖面
    const realIccPath = join(__dirname, 'rec2020-pq.icc');
    const icc = existsSync(realIccPath)
        ? new Uint8Array(readFileSync(realIccPath))
        : buildRec2020Icc();
    const ihdr = new Uint8Array(13);
    putU32(ihdr, 0, 1); // width
    putU32(ihdr, 4, 1); // height
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // color type: truecolor RGB
    // 像素数据：filter 0 + 1 个中灰 RGB 像素
    const raw = new Uint8Array([0, 128, 128, 128]);
    const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return Buffer.concat([
        signature,
        pngChunk('IHDR', ihdr),
        pngChunk(
            'iCCP',
            Buffer.concat([
                Buffer.from('rec2020\0', 'latin1'),
                Buffer.from([0]), // compression method: zlib
                deflateSync(icc),
            ])
        ),
        pngChunk('cHRM', chrmChunkData()),
        pngChunk('IDAT', deflateSync(raw)),
        pngChunk('IEND', new Uint8Array(0)),
    ]);
}

// ---------- 输出 ----------

// 探针优先级（机制已由 hdr-test/ 加载顺序对照实验确认）：
//   color() 超范围值生效的唯一条件是「文档中存在已加载的 Rec2020 ICC 图片」，
//   与加载顺序、图片内容亮度、尺寸均无关（灰图/1×1 均可）；
//   但图片必须被浏览器接受解析——无 cicp 标记的自制剖面不被认作 Rec2020。
// 1. scripts/rec2020-pq-probe.jpg —— ardov demo magic.jpg（1×1，最小剖面 + cicp）；
// 2. scripts/rec2020-pq-probe.png —— 教程页 superbright.png（16×16 PQ 白 + cicp）；
// 3. 自建 1×1 PNG + rec2020-pq.icc；4. 自建 1×1 PNG + 手工剖面（无 cicp，占位）。
const candidates = [
    join(__dirname, 'rec2020-pq-probe.jpg'),
    join(__dirname, 'rec2020-pq-probe.png'),
];
const source = candidates.find(p => existsSync(p));
const png = source ? readFileSync(source) : buildProbePng();
const base64 = png.toString('base64');
const chunked = base64.match(/.{1,100}/g) ?? [];
const lines = chunked.map(part => `    '${part}'`).join(' +\n');
const ts = `/**
 * 1×1 Rec2020 ICC 探针 PNG（base64）。
 * 由 scripts/gen-hdr-probe.js 生成，勿手改；
 * 用途见 src/modules/hdr/index.ts 头注释。
 */
export const HDR_PROBE_PNG_BASE64 = ${lines};
`;
const outPath = join(__dirname, '..', 'src', 'modules', 'hdr', 'probe.ts');
writeFileSync(outPath, ts, 'utf8');
console.log(`probe written: ${outPath} (${base64.length} base64 chars)`);
