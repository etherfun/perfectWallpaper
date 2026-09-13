#!/usr/bin/env node
/**
 * LAN 静态服务器：同一进程提供 HTTP + HTTPS，服务壁纸构建产物与 HDR 测试页。
 *
 *   http://<IP>:8123/            → dist/ + hdr-test/   （兼容入口；HTTP 明文下
 *                                                   navigator.gpu 不会暴露，WebGPU 不可用）
 *   https://<IP>:8124/           → 同上（自签证书，首次打开需在浏览器接受警告；
 *                                                   接受后即为安全上下文，WebGPU 可用）
 *
 * 证书：首次启动（或本机 IP 变化时）自动调用 openssl 生成（Git for Windows 自带），
 * 写入 certs/（已 gitignore，含私钥勿提交）。
 *
 * 用法：yarn serve:lan  或  node scripts/serve-lan.mjs [http端口] [https端口]
 * Windows 首次监听需在防火墙提示中放行 Node.js。
 */
import http from 'node:http';
import https from 'node:https';
import { execSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTTP_PORT = Number(process.argv[2] ?? 8123);
const HTTPS_PORT = Number(process.argv[3] ?? 8124);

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

// 路由：前缀 → 磁盘目录（'/' 兜底到 dist）
const ROUTES = [
    { prefix: '/hdr-test', dir: path.join(ROOT, 'hdr-test') },
    { prefix: '/dev', dir: path.join(ROOT, 'dev') }, // yarn build:dev 产物（含 WE dev-kit 预览）
    { prefix: '/', dir: path.join(ROOT, 'dist') },
];

function lanIPs() {
    const out = [];
    for (const list of Object.values(os.networkInterfaces())) {
        for (const net of list ?? []) {
            if (net.family === 'IPv4' && !net.internal) out.push(net.address);
        }
    }
    return out;
}

/** 自签证书（SAN 含 localhost + 全部局域网 IPv4）；缺失或 IP 变化时重新生成 */
function ensureCert() {
    const dir = path.join(ROOT, 'certs');
    const keyP = path.join(dir, 'serve-lan-key.pem');
    const crtP = path.join(dir, 'serve-lan-cert.pem');
    const metaP = path.join(dir, 'serve-lan-ips.txt');
    const ips = lanIPs().join('\n');
    if (
        fsSync.existsSync(crtP) &&
        fsSync.existsSync(keyP) &&
        fsSync.existsSync(metaP) &&
        fsSync.readFileSync(metaP, 'utf8') === ips
    ) {
        return { key: fsSync.readFileSync(keyP), cert: fsSync.readFileSync(crtP) };
    }
    fsSync.mkdirSync(dir, { recursive: true });
    const san = ['DNS:localhost', 'IP:127.0.0.1', ...lanIPs().map((ip) => `IP:${ip}`)].join(',');
    console.log('[serve-lan] 生成自签证书（SAN: ' + san + '）…');
    execSync(
        `openssl req -x509 -newkey rsa:2048 -sha256 -days 825 -nodes ` +
            `-keyout "${keyP}" -out "${crtP}" -subj "/CN=perfectwall-lan" -addext "subjectAltName=${san}"`,
        { stdio: 'pipe' }
    );
    fsSync.writeFileSync(metaP, ips);
    return { key: fsSync.readFileSync(keyP), cert: fsSync.readFileSync(crtP) };
}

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

async function handler(req, res) {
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
}

function printUrls(scheme, port) {
    for (const list of Object.values(os.networkInterfaces())) {
        for (const net of list ?? []) {
            if (net.family === 'IPv4' && !net.internal) {
                console.log(`  ${scheme}://${net.address}:${port}/           （壁纸）`);
                console.log(`  ${scheme}://${net.address}:${port}/hdr-test/  （HDR 测试页）`);
            }
        }
    }
}

// ── HTTP（兼容入口；明文下 WebGPU 不暴露）──
http.createServer(handler).listen(HTTP_PORT, '0.0.0.0', () => {
    console.log(`[serve-lan] HTTP  listening on 0.0.0.0:${HTTP_PORT}`);
    printUrls('http', HTTP_PORT);
    console.log('  ⚠️ HTTP 明文 = 非安全上下文，navigator.gpu 不会暴露（WebGPU 不可用）');
});

// ── HTTPS（安全上下文；移动端 WebGPU 需走这里）──
try {
    const creds = ensureCert();
    https.createServer(creds, handler)
        .listen(HTTPS_PORT, '0.0.0.0', () => {
            console.log(`[serve-lan] HTTPS listening on 0.0.0.0:${HTTPS_PORT}（自签证书）`);
            printUrls('https', HTTPS_PORT);
            console.log('  首次打开需接受自签证书警告（iOS：显示详细信息→访问网站；Android：高级→继续前往）');
            console.log('  移动端 WebGPU 支持：iOS 26+ Safari / Android Chrome 121+（需 Vulkan 设备）');
        })
        .on('error', (e) => console.error(`[serve-lan] HTTPS 启动失败: ${e.message}（HTTP ${HTTP_PORT} 仍可用）`));
} catch (e) {
    console.error(`[serve-lan] 证书生成失败: ${e?.message ?? e}（需要 openssl，Git for Windows 自带）`);
    console.error('[serve-lan] 仅 HTTP 可用；WebGPU 测试需改用 https 或 localhost');
}
