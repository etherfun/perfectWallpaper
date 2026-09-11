/**
 * Post-build script — runs after `vite build` to:
 *   1. Compile SCSS → dist/default.css
 *   2. Rewrite bundle.js paths (src/source/ → source/)
 *   3. Copy assets (index.html, source/, preview.jpg)
 *   4. Copy npm package assets (qweather-icons)
 *   5. Process index.html (path replacements)
 *   6. Generate THIRD_PARTY_LICENSES/DEPENDENCIES.md
 *
 * project.json 的复制与处理已剥离到 scripts/copy-project-json.mjs
 * （package.json 的 build 链在 post-build 之后单独调用）。
 *
 * Designed to work on top of a Vite IIFE bundle output at dist/bundle.js.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const srcDir = path.resolve(__dirname, '..');
const distDir = path.resolve(srcDir, 'dist');

// Files to copy to project root (for wallpaper engine)
// 注：project.json 由 scripts/copy-project-json.mjs 单独复制+处理
const copyFiles = [
    { src: 'index.html', dest: 'index.html', force: true },
    { src: 'source/i18n/', dest: 'source/i18n/', force: true },
    { src: 'source/imgs/', dest: 'source/imgs/' },
    { src: 'source/map/', dest: 'source/map/' },
    // HDR 探针图：真实 PNG 资源（而非 base64 data URI）供 src/modules/hdr 加载
    { src: 'scripts/rec2020-pq-probe.png', dest: 'hdr-probe.png', force: true },
    // update/ 不复制：dist/update/ 手动维护发布用压缩版（<150KB JPG），
    // 主目录 update/ 是交错化原图（推送到 GitHub 供更新日志加载）
    { src: 'preview.jpg', dest: 'preview.jpg' },
];

// npm package assets to copy
const npmAssets = [
    { from: 'node_modules/qweather-icons/icons', to: 'source/QWeather-Icons/icons' },
    { from: 'node_modules/qweather-icons/LICENSE', to: 'source/QWeather-Icons/LICENSE' },
];

// HTML path replacements for dist
const htmlPathReplacements = [
    // [original, replacement]
    ['./dist/', './'],
    ['dist/', './'],
    ['src/source/', 'source/'],
];

async function copyFile(src, dest, force = false) {
    if (!force && fs.existsSync(dest)) {
        return;
    }
    const destDir = path.dirname(dest);
    if (!destDir || destDir === '.') {
        // nothing
    } else if (!fs.existsSync(destDir)) {
        fs.mkdirSync(destDir, { recursive: true });
    }
    fs.copyFileSync(src, dest);
    console.log(`  Copy: ${path.relative(srcDir, src)} -> ${path.relative(srcDir, dest)}`);
}

async function copyDirectory(src, dest, force = false) {
    if (!fs.existsSync(dest)) {
        fs.mkdirSync(dest, { recursive: true });
    }
    const entries = fs.readdirSync(src, { withFileTypes: true });
    for (const entry of entries) {
        const srcPath = path.join(src, entry.name);
        const destPath = path.join(dest, entry.name);
        if (entry.isDirectory()) {
            await copyDirectory(srcPath, destPath, force);
        } else if (force || !fs.existsSync(destPath)) {
            fs.copyFileSync(srcPath, destPath);
        }
    }
}

/**
 * 清理历史构建的陈旧产物。
 *
 * vite emptyOutDir=false 且 post-build 从不清理 dist，早前构建的残留
 * （过期 sourcemap、Vite 从组件 <style> 抽取出的 style.css）会一直
 * 残留并随壁纸一起分发。只删除已知的构建输出，不碰用户维护的目录
 * （update/、source/、perfectwall-server/ 等）。
 */
function cleanStaleOutputs() {
    const staleFiles = ['bundle.js.map', 'style.css'];
    for (const name of staleFiles) {
        const target = path.join(distDir, name);
        if (fs.existsSync(target)) {
            fs.rmSync(target);
            console.log(`  Removed stale output: ${name}`);
        }
    }
}

async function processHtml() {
    const srcHtml = path.join(srcDir, 'index.html');
    const destHtml = path.join(distDir, 'index.html');
    if (!fs.existsSync(srcHtml)) {
        console.log(`  Warning: ${srcHtml} does not exist, skipping HTML processing`);
        return;
    }
    let content = fs.readFileSync(srcHtml, 'utf8');
    for (const [original, replacement] of htmlPathReplacements) {
        content = content.replaceAll(original, replacement);
    }
    // Hide the <audio> fallback "music note" icon that some browsers render
    // when <audio> has no src attribute. The audio element is still functional
    // (player_control.ts uses it for streaming) — just visually hidden.
    content = content.replaceAll(
        '<audio id="myAudio" autoplay loop></audio>',
        '<audio id="myAudio" autoplay loop style="display:none"></audio>'
    );
    fs.writeFileSync(destHtml, content);
    console.log(`  Processed: index.html`);
}

async function copyAssets() {
    console.log('Copying assets...');
    for (const item of copyFiles) {
        const srcPath = path.join(srcDir, item.src);
        const destPath = path.join(distDir, item.dest);
        if (!fs.existsSync(srcPath)) {
            console.log(`  Warning: ${item.src} does not exist, skipping`);
            continue;
        }
        const stat = fs.statSync(srcPath);
        if (stat.isDirectory()) {
            await copyDirectory(srcPath, destPath, item.force);
        } else {
            await copyFile(srcPath, destPath, item.force);
        }
    }
    for (const asset of npmAssets) {
        const srcPath = path.join(srcDir, asset.from);
        const destPath = path.join(distDir, asset.to);
        if (!fs.existsSync(srcPath)) {
            console.log(`  Warning: ${asset.from} does not exist, skipping`);
            continue;
        }
        const stat = fs.statSync(srcPath);
        if (stat.isDirectory()) {
            await copyDirectory(srcPath, destPath, true);
        } else {
            await copyFile(srcPath, destPath, true);
        }
    }
}

async function generateThirdPartyLicenses() {
    console.log('Generating third-party licenses...');
    const srcLicense = path.join(srcDir, 'THIRD_PARTY_LICENSES');
    const destLicense = path.join(distDir, 'THIRD_PARTY_LICENSES');
    if (fs.existsSync(srcLicense)) {
        if (!fs.existsSync(destLicense)) {
            fs.mkdirSync(destLicense, { recursive: true });
        }
        const entries = fs.readdirSync(srcLicense, { withFileTypes: true });
        for (const entry of entries) {
            const srcPath = path.join(srcLicense, entry.name);
            const destPath = path.join(destLicense, entry.name);
            if (entry.isDirectory()) {
                await copyDirectory(srcPath, destPath);
            } else {
                fs.copyFileSync(srcPath, destPath);
            }
        }
        console.log('  Copied root THIRD_PARTY_LICENSES to dist');
    }
    const licensesPath = path.join(destLicense, 'DEPENDENCIES.md');
    try {
        execSync(
            `npx license-checker-rseidelsohn --markdown --out "${licensesPath}" --production`,
            {
                cwd: srcDir,
                stdio: 'inherit',
            }
        );
        console.log('  Generated DEPENDENCIES.md');
    } catch (err) {
        console.warn(`  Warning: license-checker failed (${err.message || err})`);
    }
}

async function rewriteBundlePaths() {
    const bundlePath = path.join(distDir, 'bundle.js');
    if (!fs.existsSync(bundlePath)) {
        console.log('  Warning: dist/bundle.js not found, skipping path rewrite');
        return;
    }
    let content = fs.readFileSync(bundlePath, 'utf8');
    content = content.replaceAll('src/source/', 'source/');
    fs.writeFileSync(bundlePath, content);
    console.log('  Rewrote paths in bundle.js');
}

async function compileScss() {
    const scssPath = path.resolve(srcDir, 'src/scss/main.scss');
    const cssOut = path.resolve(distDir, 'default.css');
    if (!fs.existsSync(scssPath)) {
        console.log('  SCSS source not found, skipping compilation');
        return;
    }
    console.log('Compiling SCSS...');
    execSync(`npx sass --style=compressed --no-source-map "${scssPath}" "${cssOut}"`, {
        stdio: 'inherit',
    });
    console.log('  SCSS compiled to dist/default.css');
}

async function main() {
    if (!fs.existsSync(distDir)) {
        fs.mkdirSync(distDir, { recursive: true });
    }
    cleanStaleOutputs();
    await compileScss();
    await rewriteBundlePaths();
    await copyAssets();
    await processHtml();
    await generateThirdPartyLicenses();

    const bundlePath = path.join(distDir, 'bundle.js');
    if (fs.existsSync(bundlePath)) {
        const bundleSize = fs.statSync(bundlePath).size;
        console.log(`  Bundle size: ${(bundleSize / 1024).toFixed(2)} KB`);
    }
    console.log('Post-build complete.');
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
