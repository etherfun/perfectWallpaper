/**
 * 粒子绘制逻辑：形状绘制、粒子绘制、连线绘制。
 *
 * 从 `src/utils/NativeParticles.ts` 类中拆出的私有方法，
 * 原 `this` 字段改为显式参数传入（行为与拆分前完全一致）。
 *
 * 性能说明：drawParticlesBatched / drawAllLines 是每帧热路径，
 * 相同样式只设置一次、连线 alpha 字符串走缓存，避免每帧上百次
 * save/restore 与字符串分配。
 */

import type { Particle } from './types';

/** 连线 alpha 字符串缓存的步长（1/100，视觉上不可分辨） */
const ALPHA_STEPS = 100;
let alphaCache: string[] = [];
let alphaCacheColor = '';

/** 按 linkColor 缓存 rgba 字符串表，颜色变化时重建 */
function getStrokeStyle(linkColor: string, alphaIndex: number): string {
    if (alphaCacheColor !== linkColor || alphaCache.length !== ALPHA_STEPS + 1) {
        alphaCacheColor = linkColor;
        alphaCache = new Array(ALPHA_STEPS + 1);
        for (let i = 0; i <= ALPHA_STEPS; i++) {
            alphaCache[i] = `rgba(${linkColor}, ${i / ALPHA_STEPS})`;
        }
    }
    return alphaCache[alphaIndex]!;
}

export function drawShape(
    ctx: CanvasRenderingContext2D,
    startX: number,
    startY: number,
    sideLength: number,
    sideCountNumerator: number,
    sideCountDenominator: number
): void {
    const sideCount = sideCountNumerator * sideCountDenominator;
    const decimalSides = sideCountNumerator / sideCountDenominator;
    const interiorAngleDegrees = (180 * (decimalSides - 2)) / decimalSides;
    const interiorAngle = Math.PI - (Math.PI * interiorAngleDegrees) / 180;
    ctx.translate(startX, startY);
    ctx.moveTo(0, 0);
    for (let i = 0; i < sideCount; i++) {
        ctx.lineTo(sideLength, 0);
        ctx.translate(sideLength, 0);
        ctx.rotate(interiorAngle);
    }
}

export function drawParticles(
    ctx: CanvasRenderingContext2D,
    currantCanvas: HTMLCanvasElement,
    particles: Particle
): void {
    ctx.save();
    ctx.fillStyle = `rgb(${particles.color})`;
    ctx.shadowColor = `rgb(${particles.shadowColor})`;
    ctx.shadowBlur = particles.shadowBlur;
    ctx.globalAlpha = particles.opacity;
    ctx.beginPath();

    switch (particles.shapeType) {
        case 'circle':
            ctx.arc(particles.x, particles.y, particles.radius, 0, Math.PI * 2, false);
            break;
        case 'edge':
            ctx.rect(
                particles.x - particles.radius,
                particles.y - particles.radius,
                particles.radius * 2,
                particles.radius * 2
            );
            break;
        case 'triangle':
            drawShape(
                ctx,
                particles.x - particles.radius,
                particles.y + particles.radius / 1.66,
                particles.radius * 2,
                3,
                2
            );
            break;
        case 'star':
            drawShape(
                ctx,
                particles.x - (particles.radius * 2) / (5 / 4),
                particles.y - particles.radius / ((2 * 2.66) / 3.5),
                (particles.radius * 2 * 2.66) / (5 / 3),
                5,
                2
            );
            break;
        case 'image':
            if (
                currantCanvas.width > particles.radius * 10 ||
                currantCanvas.height > particles.radius * 10
            ) {
                let scaling: number;
                let width: number, height: number;
                if (currantCanvas.width > currantCanvas.height) {
                    scaling = (particles.radius * 10) / currantCanvas.width;
                } else {
                    scaling = (particles.radius * 10) / currantCanvas.height;
                }
                width = currantCanvas.width * scaling;
                height = currantCanvas.height * scaling;
                ctx.drawImage(currantCanvas, particles.x, particles.y, width, height);
            }
            break;
    }

    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

/**
 * 批量绘制全部粒子。circle/edge 不依赖 transform，可按样式分组累积
 * 子路径：相同样式只设置一次、只 fill 一次（默认配置全部粒子同样式
 * → 每帧 1 次 beginPath/fill，替代逐粒子 save/restore/fill）。
 * triangle/star 依赖 translate/rotate 累积变换、image 直接 drawImage，
 * 逐粒子回退到 drawParticles。
 */
export function drawParticlesBatched(
    ctx: CanvasRenderingContext2D,
    currantCanvas: HTMLCanvasElement,
    particlesArray: Particle[]
): void {
    let curColor = '';
    let curShadowColor = '';
    let curBlur = -1;
    let curOpacity = -1;
    let pathOpen = false;

    const flush = (): void => {
        if (pathOpen) {
            ctx.fill();
            pathOpen = false;
        }
    };

    /** 结束当前累积路径，按新样式重设状态并开新路径 */
    const startPath = (p: Particle): void => {
        flush();
        if (p.color !== curColor) {
            ctx.fillStyle = `rgb(${p.color})`;
            curColor = p.color;
        }
        if (p.shadowColor !== curShadowColor) {
            ctx.shadowColor = `rgb(${p.shadowColor})`;
            curShadowColor = p.shadowColor;
        }
        if (p.shadowBlur !== curBlur) {
            ctx.shadowBlur = p.shadowBlur;
            curBlur = p.shadowBlur;
        }
        if (p.opacity !== curOpacity) {
            ctx.globalAlpha = p.opacity;
            curOpacity = p.opacity;
        }
        ctx.beginPath();
        pathOpen = true;
    };

    const needsNewPath = (p: Particle): boolean =>
        !pathOpen ||
        p.color !== curColor ||
        p.shadowColor !== curShadowColor ||
        p.shadowBlur !== curBlur ||
        p.opacity !== curOpacity;

    for (let i = 0; i < particlesArray.length; i++) {
        const p = particlesArray[i]!;
        if (p.shapeType === 'circle') {
            if (needsNewPath(p)) startPath(p);
            // moveTo 防止同一路径内的多个圆弧被弦线连接
            ctx.moveTo(p.x + p.radius, p.y);
            ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2, false);
        } else if (p.shapeType === 'edge') {
            if (needsNewPath(p)) startPath(p);
            ctx.rect(
                p.x - p.radius,
                p.y - p.radius,
                p.radius * 2,
                p.radius * 2
            );
        } else {
            // triangle/star/image：回退逐粒子绘制（含各自的 save/restore）
            flush();
            drawParticles(ctx, currantCanvas, p);
        }
    }
    flush();
}

/**
 * 一帧内绘制全部连线。
 * 与原 drawLine 逐有序对绘制的语义一致（每对线画两次是既有视觉行为，
 * 双重 alpha 合成不加倍透明度），但用平方距离做快速剔除、去掉
 * save/restore，且 strokeStyle 字符串走缓存。
 */
export function drawAllLines(
    ctx: CanvasRenderingContext2D,
    particlesArray: Particle[],
    linkDistance: number,
    linkWidth: number,
    linkColor: string,
    linkOpacity: number
): void {
    const linkDistSq = linkDistance * linkDistance;
    const len = particlesArray.length;
    for (let i = 0; i < len; i++) {
        const p1 = particlesArray[i]!;
        for (let j = 0; j < len; j++) {
            if (j === i) continue;
            const p2 = particlesArray[j]!;
            const dx = p1.x - p2.x;
            const dy = p1.y - p2.y;
            const distSq = dx * dx + dy * dy;
            if (distSq > linkDistSq) continue;
            const dist = Math.sqrt(distSq);
            const d = (linkDistance - dist) / linkDistance;
            ctx.lineWidth = d * linkWidth;
            const alpha = Math.min(d, linkOpacity);
            const alphaIndex = Math.min(
                Math.max(Math.round(alpha * ALPHA_STEPS), 0),
                ALPHA_STEPS
            );
            ctx.strokeStyle = getStrokeStyle(linkColor, alphaIndex);
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.closePath();
            ctx.stroke();
        }
    }
}
