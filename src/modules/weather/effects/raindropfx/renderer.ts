// @ts-nocheck -- vendored third-party source (raindrop-fx MIT)，不做严格类型检查
import
{
    Blending, Color, DepthTest, mat4, MaterialFromShader, MeshBuilder, quat, RenderBuffer,
    RenderTarget, RenderTexture, Shader, shaderProp, SimpleTexturedMaterial, Texture, Texture2D,
    TextureFormat, vec2, vec4, ZograRenderer
} from "@sardinefish/zogra-renderer";
import raindropTexture from "./assets/raindrop.png";
import { RainDrop } from "./raindrop";
import { randomRange } from "./random";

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

uniform sampler2D uRaindropTex;
uniform sampler2D uDropletTex;
uniform sampler2D uMistTex;
uniform vec4 uColor;
uniform vec2 uSmoothRaindrop;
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

    vec3 normal = normalize(vec3((compose.xy - vec2(0.5)) * vec2(2), 1.0));

    // vec3 lightDir = lightPos - vec3(vUV, 0);
    vec3 lightDir = uLightPos.xyz - uLightPos.w * vec3(vUV.xy, 0.0);
    vec3 viewDir = vec3(0, 0, 1);
    vec3 halfDir = normalize(lightDir + viewDir);
    float lambertian = clamp(dot(normalize(lightDir), normal), 0.0, 1.0);
    float blinnPhon = pow(max(dot(normal, halfDir), 0.0), uSpecularParams.a);


    // offset = pow(offset, vec2(2));
    // 透明版不采样背景：水珠本体只有着色项（原版叠加在被折射的背景上），
    // 负值着色在混合时钳为 0，呈暗色玻璃感
    vec3 color = vec3(0.0);
    color.rgb += vec3((lambertian - uDiffuseColor.a) * uDiffuseColor.rgb);
    color.rgb += vec3(blinnPhon) * uSpecularParams.rgb;

    // 原版雾由 MistBackgroundCompose 单独叠加（更糊背景 + mistColor）；
    // 透明版并入 compose：雾色 = uColor(mistColor)，alpha = mist × mistColor.a
    float mistAlpha = clamp(mist, 0.0, 1.0) * uColor.a;
    vec3 rgb = mix(uColor.rgb, color.rgb, mask);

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
        img.onerror = () => reject(new Error(`raindrop texture decode failed: ${src.slice(0, 64)}`));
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
    // 默认 alpha 通道同为 SrcAlpha 混合会把 alpha 平方（a×a），雾/水珠透明度被压得过低；
    // alpha 用线性混合
    blendAlpha: [Blending.One, Blending.OneMinusSrcAlpha],
    depth: DepthTest.Disable,
    zWrite: false
}))
{
    // uColor 在透明版承载 mistColor：rgb=雾色，a=雾层强度
    @shaderProp("uColor", "color")
    color: Color = new Color(0.01, 0.01, 0.01, 1);

    @shaderProp("uRaindropTex", "tex2d")
    raindropTex: Texture | null = null;

    @shaderProp("uDropletTex", "tex2d")
    dropletTex: Texture | null = null;

    @shaderProp("uMistTex", "tex2d")
    mistTex: Texture | null = null;

    @shaderProp("uSmoothRaindrop", "vec2")
    smoothRaindrop: vec2 = vec2(0.95, 1.0);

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

const MistAccumulate = SimpleTexturedMaterial(new Shader(defaultVert, defaultFrag, {
    blend: [Blending.One, Blending.One]
}));


export interface RenderOptions
{
    canvas: HTMLCanvasElement;
    width: number;
    height: number;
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
    private raindropComposeTex: RenderTexture;
    private dropletTexture: RenderTexture;
    private mistTexture: RenderTexture;

    private matrlCompose = new FinalCompose();
    private matrlRaindrop = new RaindropMaterial();
    private matrlDroplet = new DropletMaterial();
    private matrlErase = new RaindropErase();
    private matrlMist = new MistAccumulate();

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

        this.renderer.setViewProjection(mat4.identity(), this.projectionMatrix);
    }
    async loadAssets()
    {
        // this.renderer.blit(null, RenderTarget.CanvasTarget);
        // TextureImporter.buffer 只接受 ArrayBuffer 且内部 Image 无 onerror，
        // Vite 会把 png import 成 URL 字符串，解码失败时 Promise 永久挂起拖死 start()；
        // 改用自带 onerror 的 Image 解码
        this.raindropTex = await loadRaindropTexture(raindropTexture);

        this.matrlRaindrop.texture = this.raindropTex;
        this.matrlDroplet.texture = this.raindropTex;
    }
    resize()
    {
        this.renderer.setSize(this.options.width, this.options.height);
        this.projectionMatrix = mat4.ortho(0, this.options.width, 0, this.options.height, 1, -1);
        this.renderer.setViewProjection(mat4.identity(), this.projectionMatrix);

        this.raindropComposeTex.resize(this.options.width, this.options.height);
        this.dropletTexture.resize(this.options.width, this.options.height);
        this.mistTexture.resize(this.options.width, this.options.height);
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
        this.matrlCompose.raindropTex = this.raindropComposeTex;
        this.matrlCompose.dropletTex = this.dropletTexture;
        this.matrlCompose.mistTex = this.mistTexture;
        this.matrlCompose.smoothRaindrop = vec2(...this.options.smoothRaindrop);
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
        this.renderer.blit(this.raindropComposeTex, this.dropletTexture, this.matrlErase);
        if (this.options.mist)
            this.renderer.blit(this.raindropComposeTex, this.mistTexture, this.matrlErase);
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