#!/usr/bin/env node
/**
 * LAN 静态服务器：同一端口提供壁纸构建产物与 HDR 测试页，方便局域网内其他设备访问。
 *
 *   http://<本机IP>:8123/            → dist/       （壁纸页面，yarn build 产物）
 *   http://<本机IP>:8123/hdr-test/   → hdr-test/   （HDR 测试页，sdr-to-hdr.html 等）
 *
 * 用法：yarn serve:lan  或  node scripts/serve-lan.mjs [端口]
 * 缓存全部 no-store（改完刷新即最新）；Windows 首次监听需在防火墙提示中放行 Node.js。
 */
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] ?? 8123);

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.woff2': 'font/woff2',
    '.icc': 'application/vnd.iccprofile',
    '.txt': 'text/plain; charset=utf-8',
};

// 路由：前缀 → 磁盘目录（先匹配者生效；'/' 兜底到 dist）
const ROUTES = [
    { prefix: '/hdr-test', dir: path.join(ROOT, 'hdr-test') },
    { prefix: '/', dir: path.join(ROOT, 'dist') },
];

async function resolveFile(urlPath) {
    for (const route of ROUTES) {
        // '/' 兜底路由匹配一切路径；带前缀的路由要求前缀精确命中（/hdr-test、/hdr-test/...）
        const matched =
            route.prefix === '/' || urlPath === route.prefix || urlPath.startsWith(route.prefix + '/');
        if (!matched) continue;
        const rel = urlPath.slice(route.prefix.length) || '/';
        let p = path.normalize(path.join(route.dir, decodeURIComponent(rel)));
        if (!p.startsWith(route.dir)) return null; // 防目录穿越
        let st = await fs.stat(p).catch(() => null);
        if (st?.isDirectory()) {
            p = path.join(p, 'index.html');
            st = await fs.stat(p).catch(() => null);
        }
        if (st?.isFile()) return p;
    }
    return null;
}

const server = http.createServer(async (req, res) => {
    try {
        const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        const file = await resolveFile(urlPath);
        if (!file) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(`404: ${urlPath}\n（壁纸在 /，测试页在 /hdr-test/）`);
            return;
        }
        const body = await fs.readFile(file);
        res.writeHead(200, {
            'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
            'Content-Length': body.length,
            'Cache-Control': 'no-cache, no-store, must-revalidate',
        });
        res.end(body);
    } catch (e) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`500: ${e?.message ?? e}`);
    }
});

server.listen(PORT, '0.0.0.0', () => {
    const nets = os.networkInterfaces();
    const urls = [];
    for (const list of Object.values(nets)) {
        for (const net of list ?? []) {
            if (net.family === 'IPv4' && !net.internal) urls.push(`http://${net.address}:${PORT}`);
        }
    }
    console.log(`[serve-lan] listening on 0.0.0.0:${PORT}`);
    console.log(`  本机:      http://localhost:${PORT}/           （壁纸）`);
    console.log(`             http://localhost:${PORT}/hdr-test/  （HDR 测试页）`);
    for (const u of urls) {
        console.log(`  局域网:    ${u}/           （壁纸）`);
        console.log(`             ${u}/hdr-test/  （HDR 测试页）`);
    }
    if (urls.length === 0) console.log('  （未检测到局域网 IPv4）');
    console.log('  提示：首次访问若被拒，放行 Windows 防火墙：');
    console.log(`    netsh advfirewall firewall add rule name="perfectwall serve-lan" dir=in action=allow protocol=TCP localport=${PORT}`);
});
