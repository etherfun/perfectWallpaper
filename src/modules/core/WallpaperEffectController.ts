/**
 * WallpaperController - Unified controller replacing jQuery plugin chain
 * Provides the same interface as: ($('body').particles({}).audiovisualizer({}))
 *
 * 惰性初始化：NativeParticles / NativeAudioVisualizer 各持有全屏 canvas，
 * 启动即创建意味着即使效果从未启用也有数十 MB 画布常驻。
 * 现在延迟到首次真正需要绘制的调用（startParticles/drawCanvas）才创建；
 * 创建前的 set/addParticles/particlesImage 缓冲下来，创建后按序重放。
 */

import { NativeParticles } from '../../utils/native-particles';
import { NativeAudioVisualizer } from '../../utils/NativeAudioVisualizer';
import { stopAuto as stopPWParticlesAuto } from '../audio-visualizer/particles/PWParticles';

export class WallpaperEffectController {
    private _container: HTMLElement;
    private _particles: NativeParticles | null = null;
    private _audiovisualizer: NativeAudioVisualizer | null = null;
    /** 创建前的指令缓冲（闭包形式），创建后按序重放并清空 */
    private _pendingParticles: Array<() => void> = [];
    private _pendingAudioSets: Array<() => void> = [];

    constructor(container: HTMLElement) {
        this._container = container;
    }

    private ensureParticles(): NativeParticles {
        if (!this._particles) {
            this._particles = new NativeParticles(this._container);
            const pending = this._pendingParticles.splice(0);
            for (const run of pending) run();
        }
        return this._particles;
    }

    private ensureAudioVisualizer(): NativeAudioVisualizer {
        if (!this._audiovisualizer) {
            this._audiovisualizer = new NativeAudioVisualizer(this._container);
            const pending = this._pendingAudioSets.splice(0);
            for (const run of pending) run();
        }
        return this._audiovisualizer;
    }

    /**
     * Call particle methods: wallpaper.particles('startParticles')
     * or chain: wallpaper.particles('clearCanvas').particles('stopParticles')
     */
    particles(method: string, ...args: unknown[]): WallpaperEffectController {
        switch (method) {
            case 'startParticles':
                // Stop PWParticles animation to avoid conflicts
                stopPWParticlesAuto();
                this.ensureParticles().startParticles();
                break;
            case 'stopParticles':
                // 未创建时没有循环在跑，无需停止
                this._particles?.stopParticles();
                break;
            case 'clearCanvas':
                this._particles?.clearCanvas();
                break;
            case 'addParticles':
                if (args[0] !== undefined) {
                    const num = args[0] as number;
                    if (this._particles) {
                        this._particles.addParticles(num);
                    } else {
                        this._pendingParticles.push(() => this._particles?.addParticles(num));
                    }
                }
                break;
            case 'particlesImage':
                {
                    const imgSrc = args[0] as string;
                    const blnDefault = args[1] as string | undefined;
                    if (this._particles) {
                        this._particles.particlesImage(imgSrc, blnDefault);
                    } else {
                        this._pendingParticles.push(() =>
                            this._particles?.particlesImage(imgSrc, blnDefault)
                        );
                    }
                }
                break;
            case 'set':
                {
                    if (args[0] !== undefined && args[1] !== undefined) {
                        const prop = args[0] as string;
                        const value = args[1];
                        if (this._particles) {
                            this._particles.set(prop, value);
                        } else {
                            this._pendingParticles.push(() => this._particles?.set(prop, value));
                        }
                    }
                }
                break;
        }
        return this;
    }

    /**
     * Call audiovisualizer methods: wallpaper.audiovisualizer('drawCanvas', audioData)
     * or chain: wallpaper.audiovisualizer('clearCanvas')
     */
    audiovisualizer(method: string, ...args: unknown[]): WallpaperEffectController {
        switch (method) {
            case 'clearCanvas':
                this._audiovisualizer?.clearCanvas();
                break;
            case 'drawCanvas':
                if (args[0] !== undefined) {
                    this.ensureAudioVisualizer().drawCanvas(args[0] as number[]);
                }
                break;
            case 'set':
                {
                    if (args[0] !== undefined && args[1] !== undefined) {
                        const prop = args[0] as string;
                        const value = args[1];
                        if (this._audiovisualizer) {
                            this._audiovisualizer.set(prop, value);
                        } else {
                            this._pendingAudioSets.push(() =>
                                this._audiovisualizer?.set(prop, value)
                            );
                        }
                    }
                }
                break;
            case 'destroy':
                this._audiovisualizer?.destroy();
                this._audiovisualizer = null;
                break;
        }
        return this;
    }

    // Direct access to underlying instances if needed（未创建时为 null）
    getParticles(): NativeParticles | null {
        return this._particles;
    }

    getAudioVisualizer(): NativeAudioVisualizer | null {
        return this._audiovisualizer;
    }
}
