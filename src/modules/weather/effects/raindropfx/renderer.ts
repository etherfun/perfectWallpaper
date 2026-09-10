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

/** 雾 mask 小图尺寸：CSS 端按 100% 100% 拉伸，模糊本身是软的，低分辨率足够 */
const MIST_MASK_W = 160;
const MIST_MASK_H = 90;

/*
 * 透明叠加层适配（vendored 基线 5807ca9 = raindrop-fx 1.0.8）：
 * - 本项目把渲染层作为透明 canvas 叠在壁纸 DOM 之上，不采样任何背景图：
 *   移除原版背景管线（originalBackground/background/blurryBackground/mistBackground、
 *   blurBackground/drawBackground/reloadBackground、MistBackgroundCompose）与
 *   background/backgroundBlurSteps/mistBlurStep/refractBase/refractScale 选项。
 * - 清屏改为全透明；雾层并入 FinalCompose（雾色 = uColor = options.mistColor，
 *   雾 alpha = mist × mistColor.a），水珠本体只保留漫反射/高光着色项。
 * - 保留的必要修复：贴图 Image 解码（TextureImporter.buffer 对 Vite URL 会永久挂起）、
 *   dropletVert 用 hash12 替代 gold_noise（连续实例 id 会累积出对角晶格伪影）、
 *   drawDroplet 小数生成数累积、FinalCompose 的 alpha 线性混合。
 * 其余管线、选项与默认值均与上游一致。
 */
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
const composeFrag = `#version 300 es
precision mediump float;

in vec4 vColor;
in vec4 vPos;
in vec2 vUV;

uniform sampler2D uMainTex;
uniform sampler2D uRaindropTex;
uniform sampler2D uDropletTex;
uniform sampler2D uMistTex;
uniform vec4 uColor;
uniform vec2 uSmoothRaindrop;
uniform vec2 uRefractParams; // (refractBase, refractScale)
uniform float uDropOpacity; // 水珠不透明度：<1 时水珠与背后内容混合，观感更通透
uniform vec4 uLightPos;
uniform vec4 uDiffuseColor; // (color.rgb, shadowOffset)
uniform vec4 uSpecularParams; // (color.rgb, exponent)

out vec4 fragColor;

void main()
{
    // vec3 lightPos = vec3(0.5, 1, 1);

    vec4 raindrop = texture(uRaindropTex, vUV.xy).rgba;
    vec4 droplet = texture(uDropletTex, vUV.xy).rgba;
    float mist = texture(uMistTex, vUV.xy).r;

    vec4 compose = vec4(raindrop.rgb + droplet.rgb - vec3(2.0) * raindrop.rgb * droplet.rgb, max(droplet.a, raindrop.a));

    float mask = smoothstep(uSmoothRaindrop.x, uSmoothRaindrop.y, compose.a);

    vec2 uv = vUV.xy + -(compose.xy - vec2(0.5)) * vec2(compose.b * uRefractParams.y + uRefractParams.x);
    vec3 normal = normalize(vec3((compose.xy - vec2(0.5)) * vec2(2), 1.0));

    // vec3 lightDir = lightPos - vec3(vUV, 0);
    vec3 lightDir = uLightPos.xyz - uLightPos.w * vec3(vUV.xy, 0.0);
    vec3 viewDir = vec3(0, 0, 1);
    vec3 halfDir = normalize(lightDir + viewDir);
    float lambertian = clamp(dot(normalize(lightDir), normal), 0.0, 1.0);
    float blinnPhon = pow(max(dot(normal, halfDir), 0.0), uSpecularParams.a);


    // offset = pow(offset, vec2(2));
    // 有可选折射源时 uMainTex=模糊背景（水珠折射采样，原版行为）；
    // 无源时绑定为 1×1 黑纹理，水珠只剩着色项（负值在混合时钳为 0）
    vec4 color = texture(uMainTex, uv.xy).rgba;
    color.rgb += vec3((lambertian - uDiffuseColor.a) * uDiffuseColor.rgb);
    color.rgb += vec3(blinnPhon) * uSpecularParams.rgb;

    // 原版雾由 MistBackgroundCompose 单独叠加（更糊背景 + mistColor）；
    // 透明版并入 compose：雾色 = uColor(mistColor)，alpha = mist × mistColor.a
    float mistAlpha = clamp(mist, 0.0, 1.0) * uColor.a;
    float dropAlpha = mask * uDropOpacity;
    // rgb 按各自 alpha 加权：水珠区一律取**完整折射色**，不再向雾色混。
    // 旧写法 rgb = mix(uColor.rgb, color.rgb, mask) 会让羽化环按 mask 被雾色（近黑）压暗，
    // 每颗水珠外圈因此有一圈可见的暗边框——就是"融不进背景、像贴片"的边框感来源。
    float wsum = dropAlpha + mistAlpha;
    vec3 rgb = wsum > 0.0001
        ? (color.rgb * dropAlpha + uColor.rgb * mistAlpha) / wsum
        : uColor.rgb;

    // fragColor = vec4(mask, mask, mask, 1);
    // color = color * vec3(uColor);

    // uDropOpacity：水珠整体不透明度。rgb 仍取完整折射色，只调 alpha，
    // 于是 <1 时水珠按比例与背后内容混合（更通透），而不是被压暗。
    fragColor = vec4(rgb, max(dropAlpha, mistAlpha));// vec4(color.rgb, mask);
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
// 雾擦除的"残留下限"补偿 pass（加性）：与上面的 RaindropErase 串起来，
// 净效果 dst = dst*(1-a) + floor*a —— 即把被擦处 lerp 到 floor 而不是乘到 0。
//
// 为什么必须拆成两 pass：单个 pass 无法同时满足 rgb 与 alpha 的 lerp。
// 若用 blend [SrcAlpha, OneMinusSrcAlpha] 并输出 rgb=floor，alpha 通道会变成
// a²+dst(1-a)（a=1 时完全不擦），凝结层就再也擦不掉了。所以：
//   pass1 = 原版乘性擦除（[Zero, OneMinusSrcAlpha]，擦到 0）
//   pass2 = 加性补回 floor*a（[One, One]）
// floor=0 时跳过 pass2，行为与上游完全一致。
const eraserFloor = `#version 300 es
precision mediump float;

in vec4 vColor;
in vec4 vPos;
in vec2 vUV;

uniform sampler2D uMainTex;
uniform vec4 uColor;
uniform vec2 uEraserSmooth;
uniform float uEraserFloor;

out vec4 fragColor;

void main()
{
    float a = smoothstep(uEraserSmooth.x, uEraserSmooth.y, texture(uMainTex, vUV.xy).a);
    float v = a * uEraserFloor;
    fragColor = vec4(vec3(v), v);
}`;
// 雾 → RGBA8 小图 alpha（供宿主 CSS backdrop-filter 的 mask-image）：
// 输出 alpha = 雾值 × uColor.a（水汽滑条强度）；rgb 写白避免 PNG 预乘边缘。
// 水珠孔洞由后续两次 RaindropErase blit（droplet/raindrop）负责挖出。
const mistMaskFrag = `#version 300 es
precision mediump float;

in vec4 vColor;
in vec4 vPos;
in vec2 vUV;

uniform sampler2D uMainTex;
uniform vec4 uColor;

out vec4 fragColor;

void main()
{
    float mist = clamp(texture(uMainTex, vUV.xy).r, 0.0, 1.0);
    fragColor = vec4(1.0, 1.0, 1.0, mist * uColor.a);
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

/**
 * 直接 texImage2D 上传 TexImageSource，绕过 Texture2D.setData→flipTexture。
 * flipTexture 内部的搬运绘制不重置 GL 全局状态（blend/cull/viewport 为上一次
 * drawMesh 的遗留值），与渲染循环 / 雾 mask 间隔任务的 drawMesh 交错时会静默
 * 画出空纹理——折射源全黑、水珠只剩暗色着色（且因 import/interval 竞速而时好
 * 时坏）。texImage2D 不经过光栅化管线，不受这些状态影响。UNPACK_FLIP_Y 与
 * 原版 flipTexture 的绘制翻转保持一致。
 */
function uploadTexImageDirect(gl: WebGL2RenderingContext, tex: Texture2D, source: TexImageSource): void
{
    const unit = gl.TEXTURE7; // 高档位，避免覆盖渲染循环占用的低号绑定
    gl.activeTexture(unit);
    const prev = gl.getParameter(gl.TEXTURE_BINDING_2D);
    gl.bindTexture(gl.TEXTURE_2D, tex.glTex());
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.bindTexture(gl.TEXTURE_2D, prev);
}

/** 用 Image 元素解码贴图（URL / data URL 均可，失败会 reject 而不是永久挂起） */
async function loadRaindropTexture(src: string, gl: WebGL2RenderingContext): Promise<Texture2D>
{
    const img = new Image();
    await new Promise<void>((resolve, reject) =>
    {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error(`raindrop texture decode failed: ${src.slice(0, 64)}`));
        img.src = src;
    });
    const tex = new Texture2D(img.naturalWidth, img.naturalHeight);
    uploadTexImageDirect(gl, tex, img);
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
    // 默认 alpha 通道同为 SrcAlpha 混合会把 alpha 平方（a×a），雾/水珠透明度被压得过低；
    // alpha 用线性混合
    blendAlpha: [Blending.One, Blending.OneMinusSrcAlpha],
    depth: DepthTest.Disable,
    zWrite: false
}))
{
    // uColor 在透明版承载 mistColor：rgb=雾色，a=雾层强度（CSS 磨砂层可用时为 0）
    @shaderProp("uColor", "color")
    color: Color = new Color(0.01, 0.01, 0.01, 1);

    @shaderProp("uMainTex", "tex2d")
    background: Texture | null = null;

    @shaderProp("uRaindropTex", "tex2d")
    raindropTex: Texture | null = null;

    @shaderProp("uDropletTex", "tex2d")
    dropletTex: Texture | null = null;

    @shaderProp("uMistTex", "tex2d")
    mistTex: Texture | null = null;

    @shaderProp("uSmoothRaindrop", "vec2")
    smoothRaindrop: vec2 = vec2(0.95, 1.0);

    @shaderProp("uDropOpacity", "float")
    dropOpacity = 1;

    @shaderProp("uRefractParams", "vec2")
    refractParams: vec2 = vec2(0.4, 0.6);

    @shaderProp("uLightPos", "vec4")
    lightPos: vec4 = vec4(.5, .5, 2, 1);

    @shaderProp("uDiffuseColor", "color")
    diffuseLight: Color = new Color(0.3, 0.3, 0.3, 0.8);

    @shaderProp("uSpecularParams", "vec4")
    specularParams: vec4 = vec4(1, 1, 1, 32);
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

/** 雾擦除残留下限补偿（加性）：与 RaindropErase 同款取样，但不擦、只把 floor*a 加回去 */
class MistEraseFloor extends SimpleTexturedMaterial(new Shader(defaultVert, eraserFloor, {
    blend: [Blending.One, Blending.One]
}))
{
    @shaderProp("uEraserSmooth", "vec2")
    eraserSize: vec2 = vec2(0.93, 1.0);

    @shaderProp("uEraserFloor", "float")
    eraserFloor = 0;
}

const MistAccumulate = SimpleTexturedMaterial(new Shader(defaultVert, defaultFrag, {
    blend: [Blending.One, Blending.One]
}));

/** 雾 mask 基底材质：mist → alpha（替换写入；×uColor.a 强度） */
const MistMaskBase = SimpleTexturedMaterial(new Shader(defaultVert, mistMaskFrag, {
    blend: [Blending.One, Blending.Zero]
}));


export interface RenderOptions
{
    canvas: HTMLCanvasElement;
    width: number;
    height: number;
    /**
     * 可选折射源（TexImageSource 或 URL）：提供时水珠折射采样其模糊版本
     * （原版行为）；不提供时水珠退化为着色玻璃感，渲染层照常工作。
     */
    background: TextureData | string;
    /**
     * Background blur steps used for raindrop refract image.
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
     * Tiny droplet spawn rate.
     */
    dropletsPerSeconds: number;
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
     * 水珠不透明度（0..1，1=完全遮住背后内容）。rgb 仍是完整折射色，只改 alpha：
     * <1 时水珠按比例与背后内容混合，观感更通透（透明层叠加场景下用来减轻"贴片感"）。
     * Recommend (0.7..1)
     */
    dropOpacity: number;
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
     * 雾擦除残留下限（0..1）。0 = 擦到 0（原版行为：核心处雾归零）。
     * >0 时被擦处收敛到该值，水痕/水珠内部会保留这一段雾，不会"擦得干干净净"。
     * Recommend (0.1..0.3)
     */
    mistEraseFloor: number;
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
    /** 可选折射源（原始图 / cover 缩放后 / 模糊链输出）；无源时为空，水珠退化为着色 */
    private originalBackground: Texture2D = null as any;
    private background: RenderTexture;
    private blurryBackground: RenderTexture;
    /** 无折射源时 compose 的 1×1 黑占位纹理 */
    private fallbackBackground: Texture2D = new Texture2D(1, 1);
    private raindropComposeTex: RenderTexture;
    private dropletTexture: RenderTexture;
    private mistTexture: RenderTexture;
    /** 雾 mask 降采样读取目标（RGBA8，供 CSS mask；尺寸固定，CSS 端拉伸） */
    private mistMaskRT: RenderTexture;
    private mistMaskPixels = new Uint8Array(MIST_MASK_W * MIST_MASK_H * 4);

    private matrlCompose = new FinalCompose();
    private matrlRaindrop = new RaindropMaterial();
    private matrlDroplet = new DropletMaterial();
    private matrlErase = new RaindropErase();
    private matrlEraseFloor = new MistEraseFloor();
    private matrlMist = new MistAccumulate();
    private matrlMistMask = new MistMaskBase();
    private blurRenderer: BlurRenderer;

    private projectionMatrix: mat4;
    private mesh = MeshBuilder.quad();
    private dropletCarry = 0;
    private raindropBuffer = new RenderBuffer({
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
        this.dropletTexture = new RenderTexture(options.width, options.height, false);
        this.mistTexture = new RenderTexture(options.width, options.height, false, TextureFormat.R16F);
        this.mistMaskRT = new RenderTexture(MIST_MASK_W, MIST_MASK_H, false);
        this.background = new RenderTexture(options.width, options.height, false);
        this.blurryBackground = new RenderTexture(options.width, options.height, false);

        this.blurRenderer = new BlurRenderer(this.renderer);

        this.renderer.setViewProjection(mat4.identity(), this.projectionMatrix);
    }
    async loadAssets()
    {
        // this.renderer.blit(null, RenderTarget.CanvasTarget);
        // TextureImporter.buffer 只接受 ArrayBuffer 且内部 Image 无 onerror，
        // Vite 会把 png import 成 URL 字符串，解码失败时 Promise 永久挂起拖死 start()；
        // 改用自带 onerror 的 Image 解码
        this.raindropTex = await loadRaindropTexture(raindropTexture, this.renderer.gl);

        this.matrlRaindrop.texture = this.raindropTex;
        this.matrlDroplet.texture = this.raindropTex;

        if (this.options.background)
            await this.reloadBackground();
    }
    async reloadBackground()
    {
        this.originalBackground?.destroy();
        if (!this.options.background)
        {
            // 无折射源：清空，compose 回退 1×1 黑占位（水珠退化为着色）
            this.originalBackground = null as any;
            return;
        }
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
            // 直接 texImage2D 上传（见 uploadTexImageDirect 注释）；wrapMode 顺序与原版一致
            const source = this.options.background;
            const w = source.naturalWidth || source.width;
            const h = source.naturalHeight || source.height;
            this.originalBackground = new Texture2D(w, h);
            this.originalBackground.wrapMode = WrapMode.Clamp;
            uploadTexImageDirect(this.renderer.gl, this.originalBackground, source);
            this.originalBackground.updateParameters();
        }
        const [srcRect, dstRect] = Utils.imageResize(this.originalBackground.size, this.background.size, Utils.ImageSizing.Cover);
        this.renderer.blit(this.originalBackground, this.background, this.renderer.assets.materials.blitCopy, srcRect, dstRect);
        this.background.generateMipmap();

        this.blurBackground();
    }
    /** 折射源模糊链（原版非雾分支：N 级降/升采样 → blurryBackground） */
    private blurBackground()
    {
        if (!this.originalBackground)
            return;
        this.blurRenderer.blur(this.background, this.options.backgroundBlurSteps, this.blurryBackground);
    }
    resize()
    {
        this.renderer.setSize(this.options.width, this.options.height);
        this.projectionMatrix = mat4.ortho(0, this.options.width, 0, this.options.height, 1, -1);
        this.renderer.setViewProjection(mat4.identity(), this.projectionMatrix);

        this.raindropComposeTex.resize(this.options.width, this.options.height);
        this.dropletTexture.resize(this.options.width, this.options.height);
        this.mistTexture.resize(this.options.width, this.options.height);
        this.background.resize(this.options.width, this.options.height);
        this.blurryBackground.resize(this.options.width, this.options.height);
        if (this.originalBackground)
        {
            const [srcRect, dstRect] = Utils.imageResize(this.originalBackground.size, this.background.size, Utils.ImageSizing.Cover);
            this.renderer.blit(this.originalBackground, this.background, this.renderer.assets.materials.blitCopy, srcRect, dstRect);
            this.background.generateMipmap();

            this.blurBackground();
        }
    }

    /**
     * 合成最终雾 mask 并读入 2D canvas（160×90，rgb=白、alpha=雾×(1-水珠)×alphaScale），
     * 宿主用它生成 dataURL 作为 CSS backdrop-filter 层的 mask-image——
     * 雾处磨砂模糊、滑动水珠与其轨迹处为清晰水痕；凝结小珠不挖孔
     * （它们由 GL 层画成雾上的折射水珠）。行序翻转为 CSS 坐标（readPixels 自底向上）。
     * 用已验证的原语 blit 串联合成（多纹理自定义材质在 zogra 上绑定异常，弃用）。
     */
    readMistMask(target: HTMLCanvasElement, alphaScale: number)
    {
        // 1) 雾 → alpha 基底
        this.matrlMistMask.color = new Color(1, 1, 1, alphaScale);
        this.renderer.blit(this.mistTexture, this.mistMaskRT, this.matrlMistMask);
        // 2) 水珠（及其滑动轨迹）按 alpha 挖孔（与擦除 pass 同款 RaindropErase）；
        //    再补回 mistEraseFloor 的余雾，水珠处不会变成一块完全清晰的磨砂
        this.matrlErase.eraserSize = vec2(...this.options.raindropEraserSize);
        this.renderer.blit(this.raindropComposeTex, this.mistMaskRT, this.matrlErase);
        this.restoreEraseFloor(this.mistMaskRT);
        this.renderer.setRenderTarget(this.mistMaskRT);
        const glc = this.renderer.gl;
        glc.readPixels(0, 0, MIST_MASK_W, MIST_MASK_H, glc.RGBA, glc.UNSIGNED_BYTE, this.mistMaskPixels);
        this.renderer.setRenderTarget(RenderTarget.CanvasTarget);
        const ctx = target.getContext("2d");
        if (!ctx)
            return;
        const imageData = ctx.createImageData(MIST_MASK_W, MIST_MASK_H);
        const data = imageData.data;
        const px = this.mistMaskPixels;
        for (let y = 0; y < MIST_MASK_H; y++)
        {
            const src = (MIST_MASK_H - 1 - y) * MIST_MASK_W * 4;
            const dst = y * MIST_MASK_W * 4;
            for (let x = 0; x < MIST_MASK_W; x++)
            {
                const s = src + x * 4 + 3;
                const d = dst + x * 4;
                data[d] = 255;
                data[d + 1] = 255;
                data[d + 2] = 255;
                data[d + 3] = px[s];
            }
        }
        ctx.putImageData(imageData, 0, 0);
    }
    render(raindrops: RainDrop[], time: Time)
    {
        this.drawDroplet(time);
        this.drawMist(time.dt);
        this.drawRaindrops(raindrops);

        this.renderer.setRenderTarget(RenderTarget.CanvasTarget);
        // 透明叠加层：清屏为全透明（原版为不透明黑 + drawBackground）
        this.renderer.clear(Color.black.transparent());

        this.matrlCompose.color = new Color(...this.options.mistColor);
        this.matrlCompose.background = this.originalBackground ? this.blurryBackground : this.fallbackBackground;
        this.matrlCompose.refractParams = vec2(this.options.refractBase, this.options.refractScale);
        this.matrlCompose.raindropTex = this.raindropComposeTex;
        this.matrlCompose.dropletTex = this.dropletTexture;
        this.matrlCompose.mistTex = this.mistTexture;
        this.matrlCompose.smoothRaindrop = vec2(...this.options.smoothRaindrop);
        this.matrlCompose.dropOpacity = this.options.dropOpacity;
        this.matrlCompose.lightPos = vec4(...this.options.raindropLightPos);
        this.matrlCompose.diffuseLight = new Color(...this.options.raindropDiffuseLight, this.options.raindropShadowOffset);
        this.matrlCompose.specularParams = vec4(...this.options.raindropSpecularLight, this.options.raindropSpecularShininess);

        this.renderer.blit(null, RenderTarget.CanvasTarget, this.matrlCompose);
    }

    private drawMist(dt: number)
    {
        if (!this.options.mist)
            return;
        this.matrlMist.color.r = dt / this.options.mistTime;
        this.renderer.blit(this.renderer.assets.textures.default, this.mistTexture, this.matrlMist);
    }

    private drawRaindrops(raindrops: RainDrop[])
    {
        if (raindrops.length > this.raindropBuffer.length)
            this.raindropBuffer.resize(this.raindropBuffer.length * 2);
        this.renderer.setRenderTarget(this.raindropComposeTex);
        this.renderer.clear(Color.black.transparent());
        for (let i = 0; i < raindrops.length; i++)
        {
            const raindrop = raindrops[i];
            const model = mat4.rts(quat.identity(), raindrop.pos.toVec3(), raindrop.size.toVec3(1));
            this.raindropBuffer[i].modelMatrix.set(model);
            this.raindropBuffer[i].size[0] = raindrop.size.x / 100;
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
                    blendRGB: [Blending.One, Blending.OneMinusSrcAlpha],
                });
                break;
        }
        this.renderer.drawMeshInstance(this.mesh, this.raindropBuffer, this.matrlRaindrop, raindrops.length);
        this.matrlErase.eraserSize = vec2(...this.options.raindropEraserSize);
        // 凝结层要彻底扫掉（残留会在原地永久留下小珠印），故不补下限
        this.renderer.blit(this.raindropComposeTex, this.dropletTexture, this.matrlErase);
        if (this.options.mist)
        {
            this.renderer.blit(this.raindropComposeTex, this.mistTexture, this.matrlErase);
            this.restoreEraseFloor(this.mistTexture);
        }
    }

    /**
     * 雾擦除的残留下限补偿：紧跟在 RaindropErase 之后再加性写入 floor*a，
     * 使被擦处收敛到 floor 而不是 0（floor=0 时直接跳过，行为与上游一致）。
     */
    private restoreEraseFloor(target: RenderTexture)
    {
        const floor = this.options.mistEraseFloor;
        if (!(floor > 0))
            return;
        this.matrlEraseFloor.eraserSize = vec2(...this.options.raindropEraserSize);
        this.matrlEraseFloor.eraserFloor = floor;
        this.renderer.blit(this.raindropComposeTex, target, this.matrlEraseFloor);
    }

    private drawDroplet(time: Time)
    {
        this.renderer.setRenderTarget(this.dropletTexture);
        // 逐帧生成数 <1 时直接取整会因小数截断导致凝结珠断续生成；保留小数到下一帧
        const raw = this.options.dropletsPerSeconds * time.dt + this.dropletCarry;
        const count = Math.floor(raw);
        this.dropletCarry = raw - count;
        this.matrlDroplet.spawnRect = vec4(0, 0, this.options.width, this.options.height);
        this.matrlDroplet.sizeRange = vec2(...this.options.dropletSize);
        this.matrlDroplet.seed = randomRange(0, 133);
        this.renderer.drawMeshProceduralInstance(this.mesh, this.matrlDroplet, count);
    }
}