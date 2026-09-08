/**
 * 生成天气彩蛋特效单文件预览页
 *
 * 用 esbuild 把 preview/weather-fx-preview.entry.ts（壁纸同源 effects 引擎）
 * 打包为 IIFE 并内联进 preview/weather-fx-preview.html —— 产物双击即可打开，
 * 无需 dev server。运行：yarn build:preview（或 node scripts/build-weather-fx-preview.mjs）
 */

import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const result = await build({
    entryPoints: [resolve(root, 'preview/weather-fx-preview.entry.ts')],
    bundle: true,
    format: 'iife',
    target: ['chrome110'],
    minify: true,
    write: false,
    alias: { '@': resolve(root, 'src') },
    loader: { '.png': 'dataurl', '.glsl': 'text' },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'warning',
});

const js = result.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>天气彩蛋特效预览 — PerfectWall</title>
</head>
<body>
<script>${js}</script>
</body>
</html>
`;

mkdirSync(resolve(root, 'preview'), { recursive: true });
writeFileSync(resolve(root, 'preview/weather-fx-preview.html'), html, 'utf8');
console.log(`[preview] generated: preview/weather-fx-preview.html (${(html.length / 1024).toFixed(1)} KB)`);
