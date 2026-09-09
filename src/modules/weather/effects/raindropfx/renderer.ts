// @ts-nocheck -- vendored third-party source (raindrop-fx MIT)，不做严格类型检查
import
{
    Blending, Color, DepthTest, mat4, MaterialFromShader, MeshBuilder, quat, RenderBuffer,
    RenderTarget, RenderTexture, Shader, shaderProp, SimpleTexturedMaterial, Texture, Texture2D, TextureData,
    TextureFormat, TextureImporter, Utils, vec2, vec4, WrapMode, ZograRenderer
} from "@sardinefish/zogra-renderer";
import raindropTexture from "./assets/raindrop.png";
import { BlurRenderer } from "./blur";
import { RainDrop } from "./raindrop";
import { randomRange } from "./random";
const defaultFrag = `#version 300 es
precision mediump float;

in vec4 vColor;
in vec4 vPos;
in vec2 vUV;

uniform sampler2D uMainTex;
uniform vec4 uColor;

out vec4 fragColor;

void main()
{
    vec4 color = texture(uMainTex, vUV.xy).rgba;
    color.rgba = color * uColor;
    fragColor = color.rgba;
}`;
const defaultVert = `#version 300 es
precision mediump float;

in vec3 aPos;
in vec4 aColor;
in vec2 aUV;
in vec3 aNormal;

uniform mat4 uTransformM;
uniform mat4 uTransformVP;
uniform mat4 uTransformMVP;
uniform mat4 uTransformM_IT;

out vec4 vColor;
out vec4 vPos;
out vec2 vUV;
out vec3 vNormal;
out vec3 vWorldPos;

void main()
{
    gl_Position = uTransformMVP * vec4(aPos, 1);
    vPos = gl_Position;
    vColor = aColor;
    vUV = aUV;
    vNormal = (uTransformM_IT *  vec4(aNormal, 0)).xyz;
    vWorldPos = (uTransformM * vec4(aPos, 1)).xyz;
    
}`;
const mistBackground = `#version 300 es
precision mediump float;

in vec2 vUV;

uniform sampler2D uMainTex;
uniform sampler2D uMistTex;
uniform vec4 uMistColor;

out vec4 fragColor;

void main()
{
    vec4 color = texture(uMainTex, vUV.xy).rgba;
    color.rgb += vec3(uMistColor);
    color.a = texture(uMistTex, vUV.xy).r * uMistColor.a;
    fragColor = color.rgba;
}`;
const composeFrag = `#version 300 es
precision mediump float;

in vec4 vColor;
in vec4 vPos;
in vec2 vUV;

uniform sampler2D uMainTex;
uniform vec4 uBackgroundSize; // (x, y, 1/x, 1/y)
uniform sampler2D uRaindropTex;
uniform sampler2D uDropletTex;
uniform sampler2D uMistTex;
uniform sampler2D uMistBgTex;
uniform vec4 uColor;
uniform vec2 uSmoothRaindrop;
uniform vec2 uRefractParams; // (refractBase, refractScale)
uniform vec4 uLightPos;
uniform vec4 uDiffuseColor; // (color.rgb, shadowOffset)
uniform vec4 uSpecularParams; // (color.rgb, exponent)
uniform float uBump;
uniform float uMistStrength;

out vec4 fragColor;

void main()
{
    // vec3 lightPos = vec3(0.5, 1, 1);

    vec4 raindrop = texture(uRaindropTex, vUV.xy).rgba;
    vec4 droplet = texture(uDropletTex, vUV.xy).rgba;
    float mist = texture(uMistTex, vUV.xy).r;

    vec4 compose = vec4(raindrop.rgb + droplet.rgb - vec3(2.0) * raindrop.rgb * droplet.rgb, max(droplet.a, raindrop.a));

    float mask = smoothstep(uSmoothRaindrop.x, uSmoothRaindrop.y, compose.a);

    // 水珠折射位移（仅作用于水珠本体的背景采样）
    vec2 uv = vUV.xy + -(compose.xy - vec2(0.5)) * vec2(compose.b * uRefractParams.y + uRefractParams.x);

    float mistAlpha = clamp(mist, 0.0, 1.0) * uMistStrength;

    vec3 normal = normalize(vec3((compose.xy - vec2(0.5)) * vec2(2), 1.0));

    // vec3 lightDir = lightPos - vec3(vUV, 0);
    vec3 lightDir = uLightPos.xyz - uLightPos.w * vec3(vUV.xy, 0.0);
    vec3 viewDir = vec3(0, 0, 1);
    vec3 halfDir = normalize(lightDir + viewDir);
    float lambertian = clamp(dot(normalize(lightDir), normal), 0.0, 1.0);
    float blinnPhon = pow(max(dot(normal, halfDir), 0.0), uSpecularParams.a);


    // offset = pow(offset, vec2(2));
    vec4 color = texture(uMainTex, uv.xy).rgba;
    vec3 diffuse = vec3((lambertian - uDiffuseColor.a) * uDiffuseColor.rgb);

    color.rgb += vec3((lambertian - uDiffuseColor.a) * uDiffuseColor.rgb);
    color.rgb += vec3(blinnPhon) * uSpecularParams.rgb;

    // 全局模糊雾（对齐原版层次）：雾层用无折射、无光照的干净模糊背景，
    // 与水珠本体按 mask 混合——水珠外围的法线过渡带不再以雾 alpha 显形，
    // 消除"水珠周围一圈水迹"
    vec3 fogRgb = texture(uMistBgTex, vUV.xy).rgb;
    vec3 rgb = mix(fogRgb, color.rgb, mask);

    // fragColor = vec4(mask, mask, mask, 1);
    // color = color * vec3(uColor);

    fragColor = vec4(rgb, max(mask, mistAlpha));// vec4(color.rgb, mask);
}`;
const dropletVert = `#version 300 es
precision mediump float;

in vec3 aPos;
in vec2 aUV;

uniform mat4 uTransformVP;

uniform float uSeed;
uniform vec4 uSpawnRect; // (xmin, ymin, xsize, ysize)
uniform vec2 uSizeRange; 

out vec2 vUV;

// Gold Noise ©2015 dcerisano@standard3d.com 基于 tan()，对连续实例 id 存在
// 对角晶格相关：凝结层逐帧累积后随机点会连成可见的对角虚线。
// 这里改用 Dave Hoskins 的 hash12（分布均匀，无结构性伪影）。
float hash12(vec2 p)
{
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

vec2 lerp(vec2 a, vec2 b, vec2 t)
{
    return a + (b - a) * t;
}

void main()
{
    int id = gl_InstanceID + 1;
    vec2 pos = uSpawnRect.xy + uSpawnRect.zw * vec2(
        hash12(vec2(float(id), uSeed + 1.0)),
        hash12(vec2(float(id), uSeed + 2.0)));

    vec2 size = vec2(
        hash12(vec2(float(id), uSeed + 3.0)),
        hash12(vec2(float(id), uSeed + 4.0)));
    size = lerp(vec2(uSizeRange.x), vec2(uSizeRange.y), size);
    
    mat4 model = mat4(size.x, 0.0, 0.0, 0.0,  
                      0.0, size.x, 0.0, 0.0,  
                      0.0, 0.0, 1, 0.0,  
                      pos.x, pos.y, 0.0, 1.0); 
    mat4 mvp = uTransformVP * model;
    gl_Position = mvp * vec4(aPos, 1);
    vUV = aUV;
}`;
const dropletFrag = `#version 300 es
precision mediump float;

in vec2 vUV;

uniform sampler2D uMainTex;
uniform vec4 uColor;

out vec4 fragColor;

void main()
{
    vec4 color = texture(uMainTex, vUV.xy).rgba;
    color.rgb *= color.a;
    fragColor = vec4(color.rg, 0.0, color.a);
}`;
const raindropErase = `#version 300 es
precision mediump float;

in vec4 vColor;
in vec4 vPos;
in vec2 vUV;

uniform sampler2D uMainTex;
uniform vec4 uColor;
uniform vec2 uEraserSmooth;

out vec4 fragColor;

void main()
{
    vec4 color = texture(uMainTex, vUV.xy).rgba;
    color.a = smoothstep(uEraserSmooth.x, uEraserSmooth.y, color.a);
    fragColor = color.rgba;
}`;
// 雾的"延迟恢复"擦除：经过的水珠把雾纹理直接置为负值（恢复债），
// drawMist 的渐近正积累在约 mistTime 秒内偿清债务，该区域随后重新起雾
const mistWipeFrag = `#version 300 es
precision mediump float;

in vec2 vUV;

uniform sampler2D uMainTex;
uniform vec2 uEraserSmooth;
uniform float uWipeDepth;

out vec4 fragColor;

void main()
{
    float m = texture(uMainTex, vUV.xy).a;
    m = smoothstep(uEraserSmooth.x, uEraserSmooth.y, m);
    fragColor = vec4(max(-uWipeDepth * m, -1.0), 0.0, 0.0, 0.0);
}`;
const raindropFrag = `#version 300 es
precision mediump float;

in vec4 vColor;
in vec4 vPos;
in vec2 vUV;
in float vSize;

uniform sampler2D uMainTex;
uniform float uSize;

out vec4 fragColor;

void main()
{
    vec4 color = texture(uMainTex, vUV.xy).rgba;
    
    fragColor = vec4(color.rg * color.a, vSize * color.a, color.a);
}`;
const raindropVert = `#version 300 es
precision mediump float;

in vec3 aPos;
in vec4 aColor;
in vec2 aUV;
in vec3 aNormal;

in float aSize;
in mat4 aModelMatrix;

uniform mat4 uTransformM;
uniform mat4 uTransformVP;
uniform mat4 uTransformMVP;
uniform mat4 uTransformM_IT;

out vec4 vColor;
out vec4 vPos;
out vec2 vUV;
out vec3 vNormal;
out vec3 vWorldPos;
out float vSize;

void main()
{
    mat4 mvp = uTransformVP * aModelMatrix;
    gl_Position = mvp * vec4(aPos, 1);
    vPos = gl_Position;
    vColor = aColor;
    vUV = aUV;
    vNormal = (uTransformM_IT *  vec4(aNormal, 0)).xyz;
    vWorldPos = (uTransformM * vec4(aPos, 1)).xyz;
    vSize = aSize;
}`;
import { Time } from "./utils";

/** 用 Image 元素解码贴图（URL / data URL 均可，失败会 reject 而不是永久挂起） */
async function loadRaindropTexture(src: string): Promise<Texture2D>
{
    const img = new Image();
    await new Promise<void>((resolve, reject) =>
    {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error(`raindrop.png decode failed: ${src.slice(0, 64)}...`));
        img.src = src;
    });
    const tex = new Texture2D(img.naturalWidth, img.naturalHeight);
    tex.setData(img);
    tex.updateParameters();
    return tex;
}


class RaindropMaterial extends MaterialFromShader(new Shader(raindropVert, raindropFrag, {
    blendRGB: [Blending.OneMinusDstColor, Blending.OneMinusSrcColor],
    depth: DepthTest.Disable,
    zWrite: false,
    attributes: {
        size: "aSize",
        modelMatrix: "aModelMatrix",
    }
}))
{
    @shaderProp("uMainTex", "tex2d")
    texture: Texture | null = null;

    @shaderProp("uSize", "float")
    size: number = 0;
}

class DropletMaterial extends MaterialFromShader(new Shader(dropletVert, dropletFrag, {
    blendRGB: [Blending.OneMinusDstColor, Blending.OneMinusSrcColor],
    depth: DepthTest.Disable,
    zWrite: false,
    attributes: {
        size: "aSize",
        modelMatrix: "aModelMatrix",
    }
}))
{
    @shaderProp("uMainTex", "tex2d")
    texture: Texture | null = null;

    @shaderProp("uSpawnRect", "vec4")
    spawnRect: vec4 = vec4(0, 0, 1, 1);

    @shaderProp("uSizeRange", "vec2")
    sizeRange: vec2 = vec2(10, 20);

    @shaderProp("uSeed", "float")
    seed: number = 1;
}

class FinalCompose extends MaterialFromShader(new Shader(defaultVert, composeFrag, {
    blend: [Blending.SrcAlpha, Blending.OneMinusSrcAlpha],
    // alpha 线性写入（默认会 SrcAlpha² 平方，把雾/水珠透明度压得过低）
    blendAlpha: [Blending.One, Blending.OneMinusSrcAlpha],
    depth: DepthTest.Disable,
    zWrite: false
}))
{
    @shaderProp("uMainTex", "tex2d")
    background: Texture | null = null;

    @shaderProp("uBackgroundSize", "vec4")
    backgroundSize: vec4 = vec4.one();

    @shaderProp("uRaindropTex", "tex2d")
    raindropTex: Texture | null = null;

    @shaderProp("uDropletTex", "tex2d")
    dropletTex: Texture | null = null;

    @shaderProp("uMistTex", "tex2d")
    mistTex: Texture | null = null;

    @shaderProp("uSmoothRaindrop", "vec2")
    smoothRaindrop: vec2 = vec2(0.95, 1.0);

    @shaderProp("uRefractParams", "vec2")
    refractParams: vec2 = vec2(0.4, 0.6);

    @shaderProp("uLightPos", "vec4")
    lightPos: vec4 = vec4(.5, .5, 2, 1);

    @shaderProp("uDiffuseColor", "color")
    diffuseLight: Color = new Color(0.3, 0.3, 0.3, 0.8);

    @shaderProp("uSpecularParams", "vec4")
    specularParams: vec4 = vec4(1, 1, 1, 32);

    @shaderProp("uBump", "float")
    bump: number = 1;

    @shaderProp("uMistStrength", "float")
    mistStrength: number = 0;

    @shaderProp("uMistBgTex", "tex2d")
    mistBgTex: Texture | null = null;
}

class RaindropErase extends SimpleTexturedMaterial(new Shader(defaultVert, raindropErase, {
    // blend: [Blending.Zero, Blending.OneMinusSrcAlpha],
    blendRGB: [Blending.Zero, Blending.OneMinusSrcAlpha],
    blendAlpha: [Blending.Zero, Blending.OneMinusSrcAlpha],
}))
{
    @shaderProp("uEraserSmooth", "vec2")
    eraserSize: vec2 = vec2(0.93, 1.0);
}

/** 雾延迟恢复擦除：向雾纹理累加负债（additive），债务偿还前该区域无雾 */
class MistWipe extends MaterialFromShader(new Shader(defaultVert, mistWipeFrag, {
    blend: [Blending.One, Blending.One],
    depth: DepthTest.Disable,
    zWrite: false,
}))
{
    @shaderProp("uEraserSmooth", "vec2")
    eraserSmooth: vec2 = vec2(0.93, 1.0);

    @shaderProp("uWipeDepth", "float")
    wipeDepth: number = 1;
}

/** 雾积累：src=白纹理×k 以 [One, OneMinusSrcAlpha] 混合，dst.r 渐近逼近 1（永不超过），
 *  水珠擦除写入的负值负债清晰可见，偿清后按同样速率渐恢复 */
const MistAccumulate = SimpleTexturedMaterial(new Shader(defaultVert, defaultFrag, {
    blend: [Blending.One, Blending.OneMinusSrcAlpha]
}));

/** 凝结层蒸发：每帧把 dropletTexture 整层乘以 (1-fade)，长时间运行趋于动态平衡不糊屏 */
const DropletFade = SimpleTexturedMaterial(new Shader(defaultVert, defaultFrag, {
    blendRGB: [Blending.Zero, Blending.OneMinusSrcAlpha],
    blendAlpha: [Blending.Zero, Blending.OneMinusSrcAlpha],
}));

class MistBackgroundCompose extends SimpleTexturedMaterial(new Shader(defaultVert, mistBackground, {
    blend: [Blending.SrcAlpha, Blending.OneMinusSrcAlpha]
}))
{
    @shaderProp("uMistColor", "color")
    mistColor: Color = new Color(0.01, 0.01, 0.01, 1);

    @shaderProp("uMistTex", "tex2d")
    mistTex: Texture | null = null;
}


export interface RenderOptions
{
    canvas: HTMLCanvasElement;
    width: number;
    height: number;
    background: TextureData | string;
    /**
     * Background blur steps used for background & raindrop refract image.
     * Value should be integer from 0 to log2(backgroundSize).
     * Recommend 3 or 4
     */
    backgroundBlurSteps: number;
    /**
     * Enable blurry mist effect
     */
    mist: boolean;
    /**
     * [r, g, b, a] mist color, each component in range (0..1). 
     * The alpha is used for whole mist layer.
     * Recommend [0.01, 0.01, 0.01, 1]
     */
    mistColor: [number, number, number, number];
    /**
     * Describe how long takes mist alpha from 0 to 1
     */
    mistTime: number;
    /**
     * Background blur steps used for mist.
     * Value should be integer from 0 to log2(backgroundSize).
     * Recommended value = backgroundBlurSteps + 1
     */
    mistBlurStep: number;
    /**
     * Water mist veil alpha at full mist accumulation (0 disables the veil).
     * The mist slightly wobbles (distorts) the background sampling too.
     */
    mistStrength: number;
    /**
     * Minimal falling speed (px/s, positive) for a raindrop to count as "moving".
     * Only moving raindrops wipe the mist & condensation layers; pinned drops
     * leave no wipe marks. Recommend (5..30)
     */
    eraseVelocityMin: number;
    /**
     * Enable the wipe-trail effect: moving raindrops erase the mist &
     * condensation layers along their path. Disable for a uniformly fogged
     * glass without trail marks.
     */
    trailErase: boolean;
    /**
     * Mist wipe depth: a passing drop sets the fog to -depth (recovery debt).
     * Clamped to a lower bound of -1 in the shader so the fog never drops
     * further. The debt is repaid by drawMist over ~mistTime seconds.
     * Recommend 1
     */
    mistWipeDepth: number;
    /**
     * Tiny droplet spawn rate.
     */
    dropletsPerSeconds: number;
    /**
     * Condensation evaporation rate (1/s). The whole condensation layer fades
     * by this fraction per second so long-running sessions reach a dynamic
     * equilibrium instead of saturating into a blotchy mess. 0 disables fading.
     * Recommend (0.02..0.08)
     */
    condensationFadeRate: number;
    /**
     * Random size range of tiny drplets.
     * Recommend [10, 30]
     */
    dropletSize: [number, number];
    /**
     * Smooth range [a, b] of raindrop edge.
     * Recommend [0.96, 1.0]
     * 
     * Larger range of (b - a) have smoother edge.
     * 
     * Lower value b makes raindrop larger with a distort edge
     */
    smoothRaindrop: [number, number];
    /**
     * Refract uv scale of minimal raindrop.
     * Recommend in range (0.2, 0.6)
     */
    refractBase: number,
    /**
     * Refract uv scaled by raindrop size.
     * Rocommend in range (0.4, 0.8)
     */
    refractScale: number,
    /**
     * Describe how raindrops are composed.
     * 
     * - `smoother` compose raindrops normal with 'exclusion' blend mode
     * 
     * - `harder` compose raindrops normal with 'normal' blend mode
     */
    raindropCompose: "smoother" | "harder"
    /**
     * Screen space (0..1) light direction or position.
     * Recommend [-1, 1, 2, 0]
     * 
     * - Use [x, y, z, 0] to indicate a direction
     * 
     * - Use [x, y, z, 1] to indicate a position
     */
    raindropLightPos: [number, number, number, number];
    /**
     * Lambertian diffuse lighting Color.
     * Recommend [0.3, 0.3, 0.3]
     */
    raindropDiffuseLight: [number, number, number];
    /**
     * Higher value makes more shadow.
     * Recommend in range (0.6..0.8)
     */
    raindropShadowOffset: number;
    /**
     * Similar to `smoothRaindrop`. Used to erase droplets & mist.
     * Recommended value [0.93, 1.0]
     */
    raindropEraserSize: [number, number];
    /**
     * Specular light clor.
     * Recommend disable it with [0, 0, 0] :)
     */
    raindropSpecularLight: [number, number, number];
    /**
     * Blinn-Phong exponent representing shininess.
     * Value from 0 to 1024 is ok
     */
    raindropSpecularShininess: number;
    /**
     * Will apply to calculate screen space normal for lighting.
     * Larger value makes raindrops looks more flat.
     * Recommend in range (0.3..1)
     */
    raindropLightBump: number,

}

export class RaindropRenderer
{
    renderer: ZograRenderer;
    options: RenderOptions;

    private raindropTex: Texture2D = null as any;
    private originalBackground: Texture2D = null as any;
    private background: RenderTexture;
    private raindropComposeTex: RenderTexture;
    private raindropEraseTex: RenderTexture;
    private dropletTexture: RenderTexture;
    private mistTexture: RenderTexture;
    private blurryBackground: RenderTexture;
    private mistBackground: RenderTexture;
    private blurRenderer: BlurRenderer;

    private matrlCompose = new FinalCompose();
    private matrlRaindrop = new RaindropMaterial();
    private matrlDroplet = new DropletMaterial();
    private matrlErase = new RaindropErase();
    private matrlMist = new MistAccumulate();
    private matrlMistCompose = new MistBackgroundCompose();
    private matrlDropletFade = new DropletFade();
    private matrlMistWipe = new MistWipe();

    private projectionMatrix: mat4;
    private mesh = MeshBuilder.quad();
    private raindropBuffer = new RenderBuffer({
        size: "float",
        modelMatrix: "mat4",
    }, 3000);
    /** 擦除源缓冲：只装移动中的水珠，静止水珠不留擦痕 */
    private raindropMovingBuffer = new RenderBuffer({
        size: "float",
        modelMatrix: "mat4",
    }, 3000);

    // deubg: DebugLayerRenderer = new DebugLayerRenderer();

    constructor(options: RenderOptions)
    {
        this.renderer = new ZograRenderer(options.canvas);
        this.renderer.gl.getExtension("EXT_color_buffer_float");
        this.options = options;

        this.projectionMatrix = mat4.ortho(0, options.width, 0, options.height, 1, -1);
        this.raindropComposeTex = new RenderTexture(options.width, options.height, false);
        this.raindropEraseTex = new RenderTexture(options.width, options.height, false);
        this.background = new RenderTexture(options.width, options.height, false);
        this.dropletTexture = new RenderTexture(options.width, options.height, false);
        this.blurryBackground = new RenderTexture(options.width, options.height, false);
        this.mistBackground = new RenderTexture(options.width, options.height, false);
        this.mistTexture = new RenderTexture(options.width, options.height, false, TextureFormat.R16F);

        this.blurRenderer = new BlurRenderer(this.renderer);

        this.renderer.setViewProjection(mat4.identity(), this.projectionMatrix);
    }
    async loadAssets()
    {
        // this.renderer.blit(null, RenderTarget.CanvasTarget);
        // 本项目构建（Vite/esbuild）把 png import 成 URL/data URL 字符串，
        // 而 TextureImporter.buffer 只接受 ArrayBuffer 且其内部 Image 不挂
        // onerror（解码失败会永久 pending、静默挂死 start()），故自行解码。
        this.raindropTex = await loadRaindropTexture(String(raindropTexture));

        this.matrlRaindrop.texture = this.raindropTex;
        this.matrlDroplet.texture = this.raindropTex;

        await this.reloadBackground();

    }
    async reloadBackground()
    {
        this.originalBackground?.destroy();
        if (typeof (this.options.background) === "string")
        {
            this.originalBackground = await TextureImporter
                .url(this.options.background)
                .then(t => t.tex2d({ wrapMpde: WrapMode.Clamp }));

            this.originalBackground.wrapMode = WrapMode.Clamp;
            this.originalBackground.updateParameters();
        }
        else
        {
            this.originalBackground = new Texture2D();
            this.originalBackground.setData(this.options.background);
            this.originalBackground.updateParameters();
        }
        const [srcRect, dstRect] = Utils.imageResize(this.originalBackground.size, this.background.size, Utils.ImageSizing.Cover);
        this.renderer.blit(this.originalBackground, this.background, this.renderer.assets.materials.blitCopy, srcRect, dstRect);
        this.background.generateMipmap();

        this.blurBackground();
    }
    resize()
    {
        this.renderer.setSize(this.options.width, this.options.height);
        this.projectionMatrix = mat4.ortho(0, this.options.width, 0, this.options.height, 1, -1);
        this.renderer.setViewProjection(mat4.identity(), this.projectionMatrix);

        this.raindropComposeTex.resize(this.options.width, this.options.height);
        this.raindropEraseTex.resize(this.options.width, this.options.height);
        this.background.resize(this.options.width, this.options.height);
        this.dropletTexture.resize(this.options.width, this.options.height);
        this.blurryBackground.resize(this.options.width, this.options.height);
        this.mistBackground.resize(this.options.width, this.options.height);
        this.mistTexture.resize(this.options.width, this.options.height);

        const [srcRect, dstRect] = Utils.imageResize(this.originalBackground.size, this.background.size, Utils.ImageSizing.Cover);
        this.renderer.blit(this.originalBackground, this.background, this.renderer.assets.materials.blitCopy, srcRect, dstRect);
        this.background.generateMipmap();

        this.blurBackground();
    }
    render(raindrops: RainDrop[], time: Time)
    {
        this.drawDroplet(time);
        this.drawDropletFade(time.dt);
        this.drawMist(time.dt);
        this.drawRaindrops(raindrops);

        this.renderer.setRenderTarget(RenderTarget.CanvasTarget);
        this.renderer.clear(Color.black);

        this.drawBackground();

        this.matrlCompose.background = this.blurryBackground;
        this.matrlCompose.backgroundSize = vec4(this.options.width, this.options.height, 1 / this.options.width, 1 / this.options.height);
        this.matrlCompose.raindropTex = this.raindropComposeTex;
        this.matrlCompose.dropletTex = this.dropletTexture;
        this.matrlCompose.mistTex = this.mistTexture;
        this.matrlCompose.mistBgTex = this.mistBackground;
        this.matrlCompose.mistStrength = this.options.mistStrength;
        this.matrlCompose.smoothRaindrop = vec2(...this.options.smoothRaindrop);
        this.matrlCompose.refractParams = vec2(this.options.refractBase, this.options.refractScale);
        this.matrlCompose.lightPos = vec4(...this.options.raindropLightPos);
        this.matrlCompose.diffuseLight = new Color(...this.options.raindropDiffuseLight, this.options.raindropShadowOffset);
        this.matrlCompose.specularParams = vec4(...this.options.raindropSpecularLight, this.options.raindropSpecularShininess);
        this.matrlCompose.bump = this.options.raindropLightBump;

        this.renderer.blit(null, RenderTarget.CanvasTarget, this.matrlCompose);
    }

    private blurBackground()
    {
        // Blur background with N steps downsample + N steps upsample
        if (!this.options.mist)
        {
            this.blurRenderer.blur(this.background, this.options.backgroundBlurSteps, this.blurryBackground);
        }
        else
        {
            // Downsample to max steps
            // Then upsample from a larger texture before smaller texture to avoid override
            this.blurRenderer.init(this.background);
            this.blurRenderer.downSample(this.background, Math.max(this.options.backgroundBlurSteps, this.options.mistBlurStep));

            if (this.options.backgroundBlurSteps === this.options.mistBlurStep)
            {
                this.blurRenderer.upSample(this.options.backgroundBlurSteps, this.blurryBackground);
                this.renderer.blit(this.blurryBackground, this.mistBackground);
            }
            else if (this.options.mistBlurStep > this.options.backgroundBlurSteps)
            {
                this.blurRenderer.upSample(this.options.backgroundBlurSteps, this.blurryBackground);
                this.blurRenderer.upSample(this.options.mistBlurStep, this.mistBackground);
            }
            else
            {
                this.blurRenderer.upSample(this.options.mistBlurStep, this.mistBackground);
                this.blurRenderer.upSample(this.options.backgroundBlurSteps, this.blurryBackground);
            }
        }
    }

    private drawMist(dt: number)
    {
        if (!this.options.mist)
            return;
        // 渐近混合 [One, OneMinusSrcAlpha] 的四个通道都必须写入 k：
        // src.a 参与 dst 因子，漏写 a 会导致 src.a=1 → 每帧 dst.r 被重置为 k，雾无法积累
        const k = Math.min(0.5, dt / this.options.mistTime);
        this.matrlMist.color.r = k;
        this.matrlMist.color.g = k;
        this.matrlMist.color.b = k;
        this.matrlMist.color.a = k;
        this.renderer.blit(this.renderer.assets.textures.default, this.mistTexture, this.matrlMist);
    }

    private drawBackground()
    {
        this.renderer.blit(this.blurryBackground, RenderTarget.CanvasTarget);

        if (this.options.mist)
        {
            this.matrlMistCompose.mistTex = this.mistTexture;
            this.matrlMistCompose.texture = this.mistBackground;
            this.matrlMistCompose.mistColor = new Color(...this.options.mistColor);
            this.renderer.blit(this.mistBackground, RenderTarget.CanvasTarget, this.matrlMistCompose);
        }

    }

    private drawRaindrops(raindrops: RainDrop[])
    {
        if (raindrops.length > this.raindropBuffer.length)
            this.raindropBuffer.resize(this.raindropBuffer.length * 2);
        if (raindrops.length > this.raindropMovingBuffer.length)
            this.raindropMovingBuffer.resize(this.raindropMovingBuffer.length * 2);
        this.renderer.setRenderTarget(this.raindropComposeTex);
        this.renderer.clear(Color.black.transparent());
        let movingCount = 0;
        const eraseVelocityMin = this.options.eraseVelocityMin;
        const collectErase = this.options.trailErase;
        for (let i = 0; i < raindrops.length; i++)
        {
            const raindrop = raindrops[i];
            const model = mat4.rts(quat.identity(), raindrop.pos.toVec3(), raindrop.size.toVec3(1));
            this.raindropBuffer[i].modelMatrix.set(model);
            this.raindropBuffer[i].size[0] = raindrop.size.x / 100;
            // 擦除源只收移动中的水珠：静止水珠不擦雾/凝结，避免"不滚动也有滚动痕迹"
            if (collectErase && raindrop.velocity.y < -eraseVelocityMin)
            {
                this.raindropMovingBuffer[movingCount].modelMatrix.set(model);
                this.raindropMovingBuffer[movingCount].size[0] = raindrop.size.x / 100;
                movingCount++;
            }
        }
        switch (this.options.raindropCompose)
        {
            case "smoother":
                this.matrlRaindrop.shader.setPipelineStates({
                    blendRGB: [Blending.OneMinusDstColor, Blending.OneMinusSrcColor]
                });
                this.matrlDroplet.shader.setPipelineStates({
                    blendRGB: [Blending.OneMinusDstColor, Blending.OneMinusSrcColor],
                });
                break;
            case "harder":
                this.matrlRaindrop.shader.setPipelineStates({
                    blendRGB: [Blending.One, Blending.OneMinusSrcAlpha]
                });
                this.matrlDroplet.shader.setPipelineStates({
                    blendRGB: [Blending.One, Blending.OneMinusSrcAlpha]
                });
                break;
        }
        this.renderer.drawMeshInstance(this.mesh, this.raindropBuffer, this.matrlRaindrop, raindrops.length);
        // 擦除源：只画移动中的水珠（trailErase=false 时整段跳过，玻璃保持均匀雾面）
        this.renderer.setRenderTarget(this.raindropEraseTex);
        this.renderer.clear(Color.black.transparent());
        if (this.options.trailErase && movingCount > 0)
            this.renderer.drawMeshInstance(this.mesh, this.raindropMovingBuffer, this.matrlRaindrop, movingCount);
        this.matrlErase.eraserSize = vec2(...this.options.raindropEraserSize);
        this.renderer.blit(this.raindropEraseTex, this.dropletTexture, this.matrlErase);
        if (this.options.mist && this.options.trailErase && this.options.mistWipeDepth > 0)
        {
            // 雾的延迟恢复擦除：滑过处把雾置为负值（恢复债），drawMist 的渐近正积累
            // 偿清负债后才开始重新起雾；着色器内钳制债务下限 -1
            this.matrlMistWipe.eraserSmooth = vec2(...this.options.raindropEraserSize);
            this.matrlMistWipe.wipeDepth = this.options.mistWipeDepth;
            this.renderer.blit(this.raindropEraseTex, this.mistTexture, this.matrlMistWipe);
        }
    }

    /** 凝结珠生成进位（count 直接截断会在 dropletsPerSeconds < 帧率时一颗都画不出） */
    private dropletCarry = 0;

    /** 凝结层蒸发：整层按 condensationFadeRate（/秒）淡出，长时间运行动态平衡不糊屏 */
    private drawDropletFade(dt: number)
    {
        if (this.options.condensationFadeRate <= 0)
            return;
        this.matrlDropletFade.color.a = Math.min(0.5, dt * this.options.condensationFadeRate);
        this.renderer.blit(this.renderer.assets.textures.default, this.dropletTexture, this.matrlDropletFade);
    }

    private drawDroplet(time: Time)
    {
        this.renderer.setRenderTarget(this.dropletTexture);
        this.dropletCarry += this.options.dropletsPerSeconds * time.dt;
        const count = Math.floor(this.dropletCarry);
        this.dropletCarry -= count;
        if (count <= 0)
            return;
        this.matrlDroplet.spawnRect = vec4(0, 0, this.options.width, this.options.height);
        this.matrlDroplet.sizeRange = vec2(...this.options.dropletSize);
        this.matrlDroplet.seed = randomRange(0, 133);
        this.renderer.drawMeshProceduralInstance(this.mesh, this.matrlDroplet, count);
    }
}