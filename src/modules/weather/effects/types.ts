/**
 * 天气特效框架类型定义
 *
 * 三层分离：
 *   - WeatherScene：由 conditions.ts 规则表解析出的"当前应呈现什么"（纯数据）
 *   - ParticleSystem：粒子插件接口（systems/ 下每个插件实现一个或多个系统）
 *   - SceneEnv：引擎每帧提供给插件的共享环境（风场/阵风/画布/服务句柄）
 * 新增特效 = 实现 ParticleSystem + 在引擎注册；新增现象 = 在 conditions.ts
 * 规则表加一条；调参 = 改 fxConfig.ts。
 */

/** 降水种类 */
export type PrecipType = 'rain' | 'snow' | 'sleet' | 'hail';

/** 雾/霾色调（yellow 供霾与沙尘幕复用） */
export type FogTint = 'gray' | 'yellow';

/** 季节氛围层种类 */
export type AmbientKind = 'petals' | 'green-leaves' | 'dry-leaves' | 'fireflies' | 'snow-dust';

/** 季节（已含半球修正） */
export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

/**
 * 特效渲染层：
 *   - background：后台效果，渲染在面板文字之下（纯背景氛围，如雨丝/雪/雾）
 *   - foreground：前台效果，渲染在面板文字之上（可覆盖文字，如窗上水滴/闪电/花瓣）
 * 引擎为两层各维护一块画布，按系统声明的 layer 分流渲染。
 */
export type FxLayer = 'background' | 'foreground';

/** 天气场景 —— 多现象并存、互相组合（雷暴=雨+闪电+强阵风等） */
export interface WeatherScene {
    /** 降水；sleet 引擎内为雨雪混下、hail 为雨+冰雹粒 */
    precip: { type: PrecipType; level: number } | null;
    /** 雷暴闪电系统（叠加在降水上） */
    thunder: { intensity: number } | null;
    /** 雾/霾幕 */
    fog: { level: number; tint: FogTint } | null;
    /** 沙尘（含黄尘幕） */
    sand: { level: number } | null;
    /** 季节氛围层（无降水/沙尘/雾时按季节+风力叠加） */
    /** 季节氛围层（风级 ≥1 时叠加；弱风按 share 缩减数量） */
    ambient: {
        kind: AmbientKind;
        level: number;
        /** 弱风数量占比 0~1（1 级风 15%、2 级风 35%），缺省全量 */
        share?: number;
    } | null;
    /** 晴天白天光尘 */
    motes: boolean;
    /** 全场景共享风场：angleDeg 为风"来向"方位角（0=北），strength 0~1 */
    wind: { angleDeg: number; strength: number };
}

/** 引擎服务句柄（插件通过 env.services 联动 UI / 跨系统效果） */
export interface FxServices {
    /** 水花：雨/雹落底时按概率调用，由引擎统一渲染 */
    splash(x: number, y: number, power: number): void;
    /** 积雪状态（雪系统写入 level，引擎根据增量推进高度并渲染） */
    accumulation: { /** 当前积雪目标等级 0~4，0 表示无雪 */ level: number };
    /** 全屏压暗 alpha（thunder 系统驱动，引擎最后绘制） */
    veil: { alpha: number };
    /** 给 body 挂临时 class（闪电面板增亮联动），到时自动移除 */
    setBodyClass(className: string, durationMs: number): void;
}

/** 窗上水滴折射源：代表整个视口的图像（壁纸背景图等，cover 显示语义） */
export interface RefractionSource {
    // eslint-disable-next-line no-undef -- CanvasImageSource 是 TS DOM 类型而非运行时全局
    image: CanvasImageSource;
    width: number;
    height: number;
}

/** 引擎每帧提供给插件的共享环境 */
export interface SceneEnv {
    /** 画布 CSS 尺寸（ctx 已按 dpr 缩放，插件用 CSS 像素坐标即可） */
    width: number;
    height: number;
    /** 帧间隔（秒，已钳制，防切后台后暴冲） */
    dt: number;
    /** 引擎累计运行时间（秒），供相位/振荡器使用 */
    time: number;
    /** 风"吹向"单位向量 * strength（已含阵风乘数），粒子直接用作漂移 */
    windX: number;
    windY: number;
    /** 0~1 原始风力（不含阵风） */
    windStrength: number;
    /** 本帧阵风乘数（约 0.55~1.45，雷暴时波动放大） */
    gust: number;
    /** 粒子密度系数（用户设置 20%~1000% → 0.2~10） */
    density: number;
    /** 折射源（壁纸背景图），供窗上水滴做透镜采样；null 时退化为纯着色 */
    refraction: RefractionSource | null;
    services: FxServices;
}

/**
 * 粒子系统插件接口
 * 引擎负责：场景匹配、预算（目标粒子数）渐变、渲染顺序；插件只管池内行为。
 */
export interface ParticleSystem {
    readonly id: string;
    /** 渲染层：必须显式声明渲染在文字之后（background）还是之前（foreground） */
    readonly layer: FxLayer;
    /** 该系统是否参与当前场景（决定预算是否收敛到 targetCount） */
    applies(scene: WeatherScene): boolean;
    /** 目标粒子数（不含密度系数，引擎统一乘 density 并做渐变） */
    targetCount(scene: WeatherScene): number;
    /**
     * 推进粒子行为。budget 为引擎渐变后的实际粒子数配额（已含密度系数）；
     * 插件保证池内活跃粒子数收敛到 budget（超出立即回收，不足逐帧补充）。
     */
    update(env: SceneEnv, scene: WeatherScene, budget: number): void;
    /** 绘制活跃粒子（ctx 已按 dpr 缩放；scene 供需要场景状态的系统使用） */
    render(ctx: CanvasRenderingContext2D, env: SceneEnv, scene: WeatherScene): void;
    /** 可选：系统从活跃转为不活跃时由引擎调用（清理跨帧状态） */
    deactivate?(env: SceneEnv): void;
}

/** 闪电折线（主干 + 分叉） */
export interface BoltPath {
    main: Array<[number, number]>;
    branches: Array<Array<[number, number]>>;
}

/** 单次雷击计划（planStrike 纯函数产出，thunder 系统按时间轴执行） */
export interface StrikePlan {
    /** 近雷=压暗+闪电+强反光；远雷=仅组件轻微反光 */
    kind: 'close' | 'far';
    /** 各次频闪的时间轴（ms，自雷击起点计） */
    strobes: Array<{ startMs: number; durationMs: number }>;
    /** 枝状闪电路径（仅近雷） */
    bolt: BoltPath | null;
    /** 全屏压暗剖面（仅近雷） */
    veil: { peak: number; rampMs: number; decayMs: number } | null;
    /** 挂到 body 的 class（CSS 负责玻璃组件增亮） */
    panelClass: 'pw-lightning-close' | 'pw-lightning-far';
    panelClassMs: number;
    /** 整次雷击总时长（ms），期间引擎保持雷击态 */
    totalMs: number;
}

/** 伪随机数发生器（注入便于单测） */
export type Rng = () => number;

/** 特效画布显示模式：panel=限制在天气面板内（默认），fullscreen=覆盖全屏 */
export type FxCanvasMode = 'panel' | 'fullscreen';
