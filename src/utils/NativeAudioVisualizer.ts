/**
 * Native AudioVisualizer - jQuery-free audio visualizer
 *
 * Based on:
 * jQuery AudioVisualizer plugin v0.0.1
 * Original author: Alice
 * Project: http://steamcommunity.com/sharedfiles/filedetails/?id=921617616&searchtext=
 * Copyright (c) 2017 Alice
 * Licensed under the MIT License
 *
 * Refactored to TypeScript and modified by etherfun
 */

interface AudioVisualizerOptions {
    opacity: number;
    color: string;
    shadowColor: string;
    shadowBlur: number;
    offsetX: number;
    offsetY: number;
    isClickOffset: boolean;
    amplitude: number;
    decline: number;
    isRing: boolean;
    isStaticRing: boolean;
    isInnerRing: boolean;
    isOuterRing: boolean;
    radius: number;
    ringRotation: number;
    isLineTo: boolean;
    firstPoint: number;
    secondPoint: number;
    pointNum: number;
    distance: number;
    lineWidth: number;
    isBall: boolean;
    ballSpacer: number;
    ballSize: number;
    ballRotation: number;
}

const DEFAULTS: AudioVisualizerOptions = {
    opacity: 0.9,
    color: '255,255,255',
    shadowColor: '255,255,255',
    shadowBlur: 15,
    offsetX: 0.5,
    offsetY: 0.5,
    isClickOffset: false,
    amplitude: 5,
    decline: 0.2,
    isRing: true,
    isStaticRing: false,
    isInnerRing: true,
    isOuterRing: true,
    radius: 0.5,
    ringRotation: 0,
    isLineTo: false,
    firstPoint: 2,
    secondPoint: 3,
    pointNum: 120,
    distance: 0,
    lineWidth: 5,
    isBall: true,
    ballSpacer: 3,
    ballSize: 3,
    ballRotation: 0,
};

interface Point {
    x: number;
    y: number;
}

export class NativeAudioVisualizer {
    private canvas!: HTMLCanvasElement;
    private context!: CanvasRenderingContext2D;
    private canvasWidth = 0;
    private canvasHeight = 0;
    private originX = 0;
    private originY = 0;
    private minLength = 300;

    // 预分配的点数组：每帧原地更新坐标，避免每帧 ~400 个短命对象的 GC 压力
    private pointArray1: Point[] = [];
    private pointArray2: Point[] = [];
    private staticPointsArray: Point[] = [];
    private ballPointArray: Point[] = [];

    // 静态环缓存：半径固定、角度为 0，不依赖音频值，仅几何参数变化时重算
    private staticOriginX = NaN;
    private staticOriginY = NaN;
    private staticMinLength = NaN;
    private staticPointNum = NaN;
    private staticRadius = NaN;
    private staticAudioLen = NaN;

    private lastAudioSamples: number[] = Array(128).fill(0);
    private rotationAngle1 = 0;
    private rotationAngle2 = 0;

    // Options
    opacity = DEFAULTS.opacity;
    color = DEFAULTS.color;
    shadowColor = DEFAULTS.shadowColor;
    shadowBlur = DEFAULTS.shadowBlur;
    offsetX = DEFAULTS.offsetX;
    offsetY = DEFAULTS.offsetY;
    isClickOffset = DEFAULTS.isClickOffset;
    amplitude = DEFAULTS.amplitude;
    decline = DEFAULTS.decline;
    isRing = DEFAULTS.isRing;
    isStaticRing = DEFAULTS.isStaticRing;
    isInnerRing = DEFAULTS.isInnerRing;
    isOuterRing = DEFAULTS.isOuterRing;
    radius = DEFAULTS.radius;
    ringRotation = DEFAULTS.ringRotation;
    isLineTo = DEFAULTS.isLineTo;
    firstPoint = DEFAULTS.firstPoint;
    secondPoint = DEFAULTS.secondPoint;
    pointNum = DEFAULTS.pointNum;
    distance = DEFAULTS.distance;
    lineWidth = DEFAULTS.lineWidth;
    isBall = DEFAULTS.isBall;
    ballSpacer = DEFAULTS.ballSpacer;
    ballSize = DEFAULTS.ballSize;
    ballRotation = DEFAULTS.ballRotation;

    constructor(container: HTMLElement, options: Partial<AudioVisualizerOptions> = {}) {
        Object.assign(this, DEFAULTS, options);

        this.initCanvas(container);
        this.setupPointerEvents();
    }

    private initCanvas(container: HTMLElement): void {
        this.canvas = document.getElementById('canvas-audio') as HTMLCanvasElement;
        if (!this.canvas) {
            this.canvas = document.createElement('canvas');
            this.canvas.id = 'canvas-audio';
            container.appendChild(this.canvas);
        }

        Object.assign(this.canvas.style, {
            position: 'absolute',
            top: '0',
            left: '0',
            'z-index': '2',
            opacity: String(this.opacity),
        });

        this.canvasWidth =
            window.innerWidth || document.documentElement.clientWidth || document.body.clientWidth;
        this.canvasHeight =
            window.innerHeight ||
            document.documentElement.clientHeight ||
            document.body.clientHeight;
        this.canvas.width = this.canvasWidth;
        this.canvas.height = this.canvasHeight;

        this.minLength = Math.min(this.canvasWidth, this.canvasHeight);
        this.originX = this.canvasWidth * this.offsetX;
        this.originY = this.canvasHeight * this.offsetY;

        this.context = this.canvas.getContext('2d')!;
        this.applyContextStyles();
    }

    private applyContextStyles(): void {
        this.context.fillStyle = `rgb(${this.color})`;
        this.context.lineWidth = this.lineWidth;
        this.context.strokeStyle = `rgb(${this.color})`;
        this.context.shadowColor = `rgb(${this.color})`;
        this.context.shadowBlur = this.shadowBlur;
    }

    private resizeHandler = (): void => {
        this.canvasWidth =
            window.innerWidth ||
            document.documentElement.clientWidth ||
            document.body.clientWidth;
        this.canvasHeight =
            window.innerHeight ||
            document.documentElement.clientHeight ||
            document.body.clientHeight;
        this.minLength = Math.min(this.canvasWidth, this.canvasHeight);
        this.originX = this.canvasWidth * this.offsetX;
        this.originY = this.canvasHeight * this.offsetY;
        // 更新画布分辨率（赋值会重置 2D 上下文状态）
        this.canvas.width = this.canvasWidth;
        this.canvas.height = this.canvasHeight;
        this.applyContextStyles();
    };

    private clickHandler = (e: MouseEvent): void => {
        if (this.isClickOffset) {
            this.offsetX = e.clientX / this.canvasWidth;
            this.offsetY = e.clientY / this.canvasHeight;
        }
    };

    private setupPointerEvents(): void {
        this.canvas.addEventListener('click', this.clickHandler);
        window.addEventListener('resize', this.resizeHandler);
    }

    /**
     * 把点数组调整为指定长度，复用已有点对象，仅在新增长度时分配。
     */
    private ensurePointArray(arr: Point[], size: number): void {
        while (arr.length < size) {
            arr.push({ x: 0, y: 0 });
        }
        if (arr.length > size) {
            arr.length = size;
        }
    }

    /**
     * getRingArray 旧实现（拷贝后交替 shift/pop）的返回值只被用于取
     * `.length`，其结果恒等于 min(sampleLen, num)，直接计算即可。
     */
    private ringLength(sampleLen: number, num: number): number {
        return Math.min(sampleLen, num);
    }

    /**
     * 交替移除首尾后保留下来的窗口起始 bin 下标。
     * shift 从头部移除、pop 从尾部移除，头部移除 ceil(max/2) 个，
     * 据此把环形点位对齐到真实频谱区间（修复值与位置错位）。
     */
    private ringStartIndex(sampleLen: number, num: number): number {
        const max = Math.max(0, sampleLen - num);
        return Math.ceil(max / 2);
    }

    private getAudioSamples(
        audioSamples: number[],
        index: number,
        decline: number,
        isChange: boolean
    ): number {
        let audioValue = audioSamples[index] ? audioSamples[index] : 0;
        audioValue = Math.max(audioValue, (this.lastAudioSamples[index] || 0) - decline || 0.1);
        audioValue = Math.min(audioValue, 1.5);
        if (isChange) {
            this.lastAudioSamples[index] = audioValue;
        }
        return audioValue;
    }

    private rotation(angle: number, deg: number): number {
        angle += (Math.PI / 180) * deg;
        angle = angle % (2 * Math.PI);
        return angle;
    }

    private getDeg(point: number, index: number, angle: number): number {
        return (Math.PI / 180) * (360 / point) * (index + angle / 3);
    }

    private setPoint(
        audioSamples: number[],
        direction: number,
        isChange: boolean,
        out: Point[]
    ): void {
        const ringLen = this.ringLength(audioSamples.length, this.pointNum);
        // 值与位置对齐：第 i 个点位对应保留窗口内的 bin (startIdx + i)，
        // 旧实现固定读 bins 0..119，与窗口错位且永不使用尾部样本
        const startIdx = this.ringStartIndex(audioSamples.length, this.pointNum);
        this.rotationAngle1 = this.rotation(this.rotationAngle1, this.ringRotation);
        this.ensurePointArray(out, ringLen);

        for (let i = 0; i < ringLen; i++) {
            const deg = this.getDeg(ringLen, i, this.rotationAngle1);
            const audioValue = this.getAudioSamples(
                audioSamples,
                startIdx + i,
                this.decline,
                isChange
            );
            const radius =
                this.radius * (this.minLength / 2) +
                direction * (this.distance + audioValue * (this.amplitude * 15));
            const point = out[i]!;
            point.x = Math.cos(deg) * radius + this.originX;
            point.y = Math.sin(deg) * radius + this.originY;
        }
    }

    private setStaticPoint(audioSamples: number[]): void {
        const audioLen = audioSamples.length;
        if (
            this.staticOriginX === this.originX &&
            this.staticOriginY === this.originY &&
            this.staticMinLength === this.minLength &&
            this.staticPointNum === this.pointNum &&
            this.staticRadius === this.radius &&
            this.staticAudioLen === audioLen
        ) {
            return;
        }
        this.staticOriginX = this.originX;
        this.staticOriginY = this.originY;
        this.staticMinLength = this.minLength;
        this.staticPointNum = this.pointNum;
        this.staticRadius = this.radius;
        this.staticAudioLen = audioLen;

        const ringLen = this.ringLength(audioLen, this.pointNum);
        this.ensurePointArray(this.staticPointsArray, ringLen);

        for (let i = 0; i < ringLen; i++) {
            const deg = this.getDeg(ringLen, i, 0);
            const radius = this.radius * (this.minLength / 2);
            const point = this.staticPointsArray[i]!;
            point.x = Math.cos(deg) * radius + this.originX;
            point.y = Math.sin(deg) * radius + this.originY;
        }
    }

    private setBall(audioSamples: number[]): void {
        // getBallArray 旧实现的返回值同样只被用于取 `.length`：
        // 全数组按 ballSpacer 步进采样，个数恒等于 ceil(len / ballSpacer)
        const len = audioSamples.length || 128;
        const ballLen = Math.ceil(len / this.ballSpacer);
        this.rotationAngle2 = this.rotation(this.rotationAngle2, this.ballRotation);
        this.ensurePointArray(this.ballPointArray, ballLen);

        // 值与位置对齐：第 i 个球对应 bin (i * ballSpacer)，
        // 旧实现固定读 audioSamples[i]，所有球只反映低频段
        for (let i = 0; i < ballLen; i++) {
            const deg = this.getDeg(ballLen, i, this.rotationAngle2);
            const bin = i * this.ballSpacer;
            const audioValue = Math.min(audioSamples[bin] ?? 0, 1);
            const radius =
                this.radius * (this.minLength / 2) + (this.distance + 50) + audioValue * 75;
            const point = this.ballPointArray[i]!;
            point.x = Math.cos(deg) * radius + this.originX;
            point.y = Math.sin(deg) * radius + this.originY;
        }
    }

    private getPointArray(num: number): Point[] {
        switch (num) {
            case 1:
                return this.staticPointsArray;
            case 2:
                return this.pointArray1;
            case 3:
                return this.pointArray2;
            default:
                return [];
        }
    }

    private drawRing(pointArray: Point[]): void {
        if (pointArray.length === 0) return;
        this.context.beginPath();
        this.context.moveTo(pointArray[0]!.x, pointArray[0]!.y);
        for (let i = 0; i < pointArray.length; i++) {
            this.context.lineTo(pointArray[i]!.x, pointArray[i]!.y);
        }
        this.context.closePath();
        this.context.stroke();
    }

    private drawBall(pointArray: Point[], ballSize: number): void {
        for (let i = 0; i < pointArray.length; i++) {
            this.context.beginPath();
            this.context.arc(
                pointArray[i]!.x - 0.5,
                pointArray[i]!.y - 0.5,
                ballSize,
                0,
                Math.PI * 2,
                false
            );
            this.context.closePath();
            this.context.fill();
        }
    }

    private drawLine(pointArray1: Point[], pointArray2: Point[]): void {
        this.context.beginPath();
        const max = Math.min(pointArray1.length, pointArray2.length);
        for (let i = 0; i < max; i++) {
            this.context.moveTo(pointArray1[i]!.x, pointArray1[i]!.y);
            this.context.lineTo(pointArray2[i]!.x, pointArray2[i]!.y);
        }
        this.context.closePath();
        this.context.stroke();
    }

    // Public API
    clearCanvas(): void {
        this.context.clearRect(0, 0, this.canvasWidth, this.canvasHeight);
    }

    drawCanvas(audioSamples: number[]): void {
        this.clearCanvas();
        this.originX = this.canvasWidth * this.offsetX;
        this.originY = this.canvasHeight * this.offsetY;

        this.setPoint(audioSamples, -1, true, this.pointArray1);
        this.setPoint(audioSamples, 1, false, this.pointArray2);
        this.setStaticPoint(audioSamples);
        this.setBall(audioSamples);

        // Draw rings
        if (this.isRing) {
            if (this.isStaticRing) {
                this.drawRing(this.staticPointsArray);
            }
            if (this.isInnerRing) {
                this.drawRing(this.pointArray1);
            }
            if (this.isOuterRing) {
                this.drawRing(this.pointArray2);
            }
        }

        // Draw lines
        const firstArray = this.getPointArray(this.firstPoint);
        const secondArray = this.getPointArray(this.secondPoint);
        if (this.isLineTo && this.firstPoint !== this.secondPoint) {
            this.drawLine(firstArray, secondArray);
        }

        // Draw balls
        if (this.isBall) {
            this.drawBall(this.ballPointArray, this.ballSize);
        }
    }

    set(property: string, value: unknown): void {
        switch (property) {
            case 'opacity':
                this.canvas.style.opacity = String(value);
                break;
            case 'color':
                this.color = value as string;
                this.context.fillStyle = `rgb(${value})`;
                this.context.strokeStyle = `rgb(${value})`;
                break;
            case 'shadowColor':
                this.shadowColor = value as string;
                this.context.shadowColor = `rgb(${value})`;
                break;
            case 'shadowBlur':
                this.shadowBlur = value as number;
                this.context.shadowBlur = this.shadowBlur;
                break;
            case 'lineWidth':
                this.lineWidth = value as number;
                this.context.lineWidth = this.lineWidth;
                break;
            case 'offsetX':
            case 'offsetY':
            case 'ringRotation':
            case 'radius':
            case 'amplitude':
            case 'decline':
            case 'distance':
            case 'firstPoint':
            case 'secondPoint':
            case 'pointNum':
            case 'ballSpacer':
            case 'ballSize':
            case 'ballRotation':
                (this as unknown as Record<string, unknown>)[property] = value;
                break;
            case 'isClickOffset':
                this.isClickOffset = value as boolean;
                break;
            case 'isRing':
                (this as unknown as Record<string, unknown>)[property] = value;
                break;
            case 'isStaticRing':
                this.isStaticRing = value as boolean;
                break;
            case 'isInnerRing':
            case 'isOuterRing':
            case 'isLineTo':
            case 'isBall':
                (this as unknown as Record<string, unknown>)[property] = value;
                break;
        }
    }

    destroy(): void {
        this.canvas.removeEventListener('click', this.clickHandler);
        window.removeEventListener('resize', this.resizeHandler);
        this.canvas.remove();
    }
}
