# SDR → HDR 网页显示：调研结论与测试指南

> 配套测试页：`hdr-test/sdr-to-hdr.html`（单文件、零依赖、file:// 双击可运行）。
> 前置实测记录：`src/modules/hdr/canvas.ts:5-17`（Chrome 146 / Edge 稳定版，2026-09）。
> 本文回答任务书第十四节的 10 个问题，并给出三环境测试步骤与问题定位指引。

## 一、核心结论（10 问速答）

1. **Chrome/Edge 能否直出 HDR canvas？** 能。唯一稳定路径是 **WebGPU**：`rgba16float` + `colorSpace:'display-p3'` + `toneMapping:{mode:'extended'}`，线性值 >1 直出 HDR 亮度，无需 flag。Canvas2D / WebGL 均无稳定版 HDR 亮度路径。
2. **什么配置表示 HDR？** 如上；`toneMapping:'standard'` 时 >1 被压回 SDR 白（`hdr-test/canvas-hdr.html` 有左右对照）。
3. **>1.0 的 RGB 怎么表示？** rgba16float 纹理里存**线性光**值，1.5 = 1.5 倍 SDR 白。`copyExternalImageToTexture` 拷入 float 格式时浏览器自动做 sRGB→线性解码。
4. **浏览器最终用什么传输函数？** extended sRGB（分段 sRGB 曲线扩展到 >1），合成到 scRGB 后由 Windows DWM 按显示器峰值映射。应用层不需要做 PQ/HLG 编码。
5. **scRGB / PQ / Rec.2020 选哪个？** extended sRGB（WebGPU extended toneMapping）。PQ/HLG canvas 路径稳定版不可用：WebGL `drawingBufferColorSpace:'rec2100-hlg'` 赋值直接抛 TypeError（"Chrome 121+" 的说法不成立）；Canvas2D 的 `colorType:'float16'` / rec2100-linear 属实验特性（Chrome Floating Point Color Types，~136-137 分批落地，flag 后），只可 feature-detect 不可依赖。
6. **WebGPU 能直接建 HDR surface？** 能，见问题 1/2。真探测方法：离屏 4×4 画布 configure + `pushErrorScope('validation')`（`sdr-to-hdr.html` 的 `probeWebGPU`，与 `canvas.ts:141-166` 同款）。
7. **WE 的 Chromium 有什么限制？** WE 用自编译 CEF，WebGPU 大概率未开、合成器离屏输出。**必须运行时探测 + SDR 回退**，页面内把失败原因显示出来（本测试页已做）。
8. **需要 Windows HDR 开启吗？** 必须。`matchMedia('(dynamic-range: high)')` = 显示能力 **且** Windows HDR 开关，可作前置判断；不开则一切 >1 被压回 SDR。
9. **如何确认不是 SDR tone mapping？** 无法编程回读屏幕亮度，只能目视：HDR Window 图案中 2x/3x/4x 块应明显比 1x 块亮（刺眼）。截图/录屏管道常压回 SDR，**不可作为判据**。辅助手段：`dynamic-range-limit` CSS 属性做 A/B（Chrome ~134+）、对比 extended vs standard 两个 canvas。
10. **辅助工具？** `chrome://gpu`、`webgpureport.org`、DevTools Rendering 面板可模拟 `dynamic-range` 媒体查询（注意是模拟不是真输出）、`hdr-test/canvas-hdr.html`（本仓库最小验证页）。

## 二、三条显示通道

| 通道 | 机制 | HDR 能力 | 实时性 | 适用 |
|---|---|---|---|---|
| WebGPU canvas | rgba16float + display-p3 + extended toneMapping，shader 内算 Gain | ✅ 直出 >1 | 逐帧实时 | 交互主路径（Chrome/Edge 113+） |
| HDR `<img>` | 内存合成 **Ultra HDR JPEG**（不落盘）→ Blob URL → `<img>` | ✅（Chrome 116+ 原生解码，headroom 插值） | 按钮触发，改参数需重编码 | 验证解码器路径；WebGPU 不可用环境的候选 |
| SDR 2D canvas | 普通 srgb 上下文，输出钳 ≤1 | ❌ 仅算法预览 | 快 | 对照组 / 兜底 |

另有 2D float16 实验通道（`colorType:'float16'` + `rec2100-linear`），稳定版未默认开放，页面运行时探测。

### Gain Map 算法 v2（三通道一致，防"过度 HDR"）

```
lum  = 0.2126R + 0.7152G + 0.0722B            （线性域）
h    = smoothstep(lowKnee, highKnee, lum)      （默认自适应：P85 → P98）
gain = 1 + h × (strength − 1)                  （strength = 输出亮度上限 Lmax，默认 1.5）
lout = shoulder(lum × gain)                    （肩部压缩：>0.75×Lmax 指数收敛于 Lmax，C1 连续）
k    = lout / lum                              （亮度守恒缩放，保色相）
hdr  = rgb × k                                 （编码域模式：k 作用于编码值）
desat: lout 接近 Lmax 时向自身亮度 luma(hdr) 收敛（默认 60%，防通道裁剪偏色）
```

设计依据（为何 v1 "十分容易过度 HDR"）：

1. **BT.2408 漫射白原则**：HDR Reference White = 203 nits（HLG 信号 75% / PQ 58%），该点位是
   "纸白/图形白"的归宿；**只有镜面高光（太阳、金属反光、灯光）才应超过它**。v1 默认从 lum 0.5
   就开始放大，等于把整片天空/亮部推过漫射白——大面积过曝的根源。v2 默认自适应膝点取
   P85/P98 分位，全额增益只给最亮 ~2% 像素。
2. **Banterle et al. 2007（逆色调映射奠基作）**：扩展应集中在高光区（其 expanded map 基于
   光源密度），中低段保持 SDR 外观。单图逆色调映射能恢复的只有 SDR 里被压扁的高光；
   中间调"变亮"只是变亮，不是 HDR。
3. **肩部压缩（camera ISP 实践）**：硬乘法在亮部产生硬截断与色相偏移；指数肩部让输出亮度
   平滑收敛于 Lmax（t 处导数连续），高光层次保留。
4. **高光去饱和**：真实光源接近峰值时趋向白色频谱；同时防止单通道先裁剪造成的偏色
   （如亮黄变橙、亮绿变青）。
5. 相关文献：Luzardo et al. 2020（全自动 ITM / 动态中间调）、Masood & Zhu 2009（感知驱动
   自动 ITM）、Eilertsen et al. 2017（HDRCNN：单曝光 HDR 重建，结论同样指向"只有饱和高光
   区域值得扩展"）、AIM 2025 ITM Challenge（当前单图 ITM 水平综述）。

### img 通道原理（为何 toBlob 不行、怎么合成）

- `canvas.toBlob()` 导出的 PNG/JPEG 一律 sRGB 钳制，HDR 值在编码时丢失 → 必须手工拼字节。
- Ultra HDR v1.1 = 主图 JPEG（SDR 底图）+ gain map JPEG（子图）+ 元数据，**内存 Blob 即可，无需落盘**：
  - 主图 APP1：GContainer 目录（`Item:Semantic="Primary"/"GainMap"` + `Item:Length`）+ `hdrgm:Version`；
  - **gain map 图的 APP1**：完整 `hdrgm` 元数据（解码器从这里读，ISO 21496-1 存在时优先）；
  - APP2 **MPF**：全大端（`MM` 字节序），偏移基准 = TIFF 头起点（`MPF\0` 签名之后）；主图 entry 属性 `0x00030000`。
  - 编码公式（与解码严格互逆）：`W = log2((H+1/64)/(S+1/64))`，`recovery = clamp(W/maxW)`（gamma=1），`byte = round(recovery×255)`；解码 `H = (S+1/64)·2^W − 1/64`。
  - 依据：libultrahdr `jpegr.cpp` / `multipictureformat.cpp` / `jpegrutils.cpp`（generateMpf / generateXmpForPrimaryImage / generateXmpForSecondaryImage）+ [Ultra HDR v1.1 规范](https://developer.android.com/media/platform/hdr-image-format)。
- 注意：img 通道按规范做 headroom 插值（`weight_factor` 由显示器当前 headroom 决定），峰值不足 `HDRCapacityMax` 时提升打折——比 WebGPU 通道略暗属正常。

### Gain Map 算法（三通道一致）

```
lum = 0.2126R + 0.7152G + 0.0722B        （线性域）
h  = smoothstep(lowKnee, highKnee, lum)  （默认 0.5 → 0.85）
gain = 1 + h × (strength − 1)            （strength 1.0–4.0）
HDR = RGB × gain                         （线性域；可选编码域：sRGB 解码→×gain→编码）
```

## 三、v3：文献驱动的参数修订（2026-09，两个研读 subagent 的结论）

### 采用的改动

| 改动 | v2 | v3 | 依据 |
|---|---|---|---|
| 膝点 | 自适应 P85/P98 | **ITU 固定 0.80**（默认）/自适应 P95→P98 夹 [0.72,0.88]/手动 三档 | BT.2446-1 Method B：~80% 信号位是 75 个节目统计的平均断点，膝下严格 1:1；Eilertsen 2017：τ=0.95 以下保持不动是用户偏好 |
| 去饱和默认 | 60% | **25%** | Apple（无去饱和，逐通道等增益）、libultrahdr（无）、ITU 反而 +7.5% 饱和度补偿；60% 远超所有参考实现 |
| 大亮区限幅 | 无 | **局部平均亮度 >0.4~0.8 渐入时高光权重减半**（1/8 分辨率盒式模糊 + 双线性采样；WGSL 用 8-tap 圆形采样） | Luzardo 2020 P_ov 全局负反馈的局部化 + Rempel 2007"峰值只出现在小饱和区" |
| 默认增益 | — | 保持 1.5×；ITU "subtle"=2.3×、手机实测 max boost 2.16 档(≈4.5×)、8-bit 精度建议 ≤2.2 档 | BT.2446-B、Ultra HDR 实测样张、ShareX-HDR 文档 |

### v3.1 修正（用户实测反馈）

1. **去饱和从未触发**：触发窗口原为 `smoothstep(0.75·Lmax, Lmax, lout)`，ITU 膝点下大部分高光的 lout < 0.75·Lmax，td 恒为 0。改为 `smoothstep(1.0, Lmax, lout)`——从 SDR 白起渐入。
2. **大亮区限幅测不到天空**：局部均值原用**线性域**亮度（阈值 0.4~0.8），而"大片亮区"在编码域是 0.4~0.8、线性域仅 0.1~0.5。改为 **sRGB 编码域均值**（WGSL 侧 8-tap 采样后 l2s 转换，与 JS 端一致）。
3. **「高光过曝成一片白」的显示链路解释**：超过显示器 headroom（峰值/203nits）的亮度全部被钳平为同一白。strength=4 需要 headroom≥2 档（峰值 ≈800+ nits）才有层次；ITU "subtle"=2.3×。这不是算法问题，已在页脚加入指引。

### v3.2 修正（用户实测反馈：彩色部分几乎没有 HDR 效果）

- **根因**：增益膝点判据用亮度（lum），而饱和彩色的亮度天然很低——纯红 (1,0,0) lum=0.21、纯蓝 0.07，全部落在膝点 0.80 之下，增益恒为 1。只有近白像素（R≈G≈B）亮度才接近 1，于是"只有白色部分有 HDR 效果"。
- **修复**：膝点与肩部的判据改为 **max(R,G,B)**（Masood-Zhu-Tappen 2009 的逐通道饱和掩码思想的连续版）：任一通道到达显示上限的像素即获得扩展，输出按 max 通道做肩部限幅（所有通道 ≤ Lmax），其余通道按同比例 k 缩放保持色相。白/灰像素 maxc≈lum，行为与 v3.1 完全一致。

### v3.3 修正（用户实测：ITU 固定 0.80 优于自适应 P95/P98 膝点）

- **证据链支持用户判断**：BT.2446-B 原文"断点不如乘子重要"（断点固定 80%）；HDRCNN 固定 τ=0.95；Rempel 固定 230/254；Akyüz 2007 证明 naive 简单方案优于复杂自适应操作（复杂 ITM 被评差于不处理）；Reinhard 的内容自适应放在曝光/key（`L̄_w = exp(mean(log(δ+L)))`，δ=1e-4）而非曲线形状；Luzardo 放在输出锚点。**没有任何主流实现用亮度分位数自适应膝点**——分位数不稳定（暗图 P95 被下限钳住后自适应失效、亮图收窄扩展区），且破坏"膝下 1:1"的 BT.2446 保守性。
- **'auto' 模式重定义**：膝点固定 ITU 0.80，内容自适应移到**乘子**——过曝像素占比 `P_ov`（任一通道 ≥254/255）5% 起负反馈、50% 打满，强度最低 ×0.7（Luzardo P_ov 方向）。暗图因子=1（高光本来就少，不需要补偿）。
- **配套修复**：①`k` 恒 ≥1 钳回（gain map 只提不压；自适应下调使 Lmax 接近 1 时肩部会把白像素压暗产生负增益）+ auto 模式 Lmax 下限 1.4；②渲染调度加 120ms setTimeout 兜底（rAF 在隐藏页暂停时 renderPending 卡死导致画布不刷新的又一变体）。

### 研究过但不采用（含原因）

- **Lottes/Luzardo filmic 双锚点曲线**（`f(L)=L^a/(L^(a·d)·b+c)`，a=1.25/d=4.0）：`f(1)=Lmax` 锚点会把漫射白（lum=1.0）直接推到峰值，与 BT.2408"漫射白≈203nits"冲突；且我们"膝下 gain=1"的结构已天然锚定中间调。保留 v2 的 smoothstep+C1 指数肩部——与 ITU Method B 自己描述的结构（膝点导数连续的指数函数）一致。
- **Luzardo m_o 中间调回归**（`m_o=0.017+0.097L_h+0.008C−0.028P_ov`）：其价值在"亮图压中间调"，但 BT.2446-B 的"膝下 1:1"原则下中间调本就不动，结构上无需回归；若将来做整体提亮版可再引入。
- **增益图金字塔模糊/边缘停止**（Rempel 2007 全套）：以"局部均值限幅"部分实现其平滑意图；完整金字塔 + flood-fill 边缘停止列为后续项（需要多 pass，复杂度收益比当前阶段低）。
- **Huo 2014 双边环绕局部增强**：文献结论"局部增强最后做、只做环绕式"，v3 暂不做。
- **暗部保护**（libultrahdr：SDR<2/255 时 gain 截 2^2.3）：本工具 strength≤4，条件恒不触发，无需实现。

### 参考实现参数速查（subagent 实测/原文）

参数与公式的来源链接见"四、来源"小节（ITU 报告 PDF、libultrahdr 源码、Apple 开发者文档、Android 规范）。

- BT.2446-B：断点 80% 信号（≈60 cd/m²）、高光扩展 2.3×（"subtle without banding"）、gamma 补偿 `1.111^(log2(boost))`
- libultrahdr：`kSdrWhiteNits=203`、暗部 `sdr<2/255 → gain≤2^2.3`、gain map 1/4 分辨率、Gamma=1
- Apple 自适应 HDR：`hdr = sdr*(1+(headroom-1)*gainmap)`，headroom 元数据 1.6~3 档（3~8×）
- 实机 Ultra HDR 样张：GainMapMax=2.16 档（≈4.47×）；行业区间 2~8×，主流 3~5×



## 四、测试步骤（v2 时期撰写，仍适用）

### Chrome / Edge（先做）

1. Windows HDR 开（设置 → 系统 → 屏幕 → HDR）。
2. 打开 `hdr-test/sdr-to-hdr.html`：参照行左块（紫）应比右块（白）亮，否则先解决系统 HDR。
3. 模式=HDR Test、通道=WebGPU、图案=HDR Window：**2x/3x/4x 块明显比 1x 亮 → 输出链路 OK**。诊断表 dynamic-range 应为 high、WebGPU 探针应通过。
4. 模式=SDR→HDR：选择图片/拖放/样例，拖 Gain 滑杆：高光变亮、暗部不变。
5. 通道=HDR `<img>` → 生成：目视同上（headroom 打折属正常）。

### Wallpaper Engine（最后做）

1. WE → 壁纸编辑器 → 创建壁纸 → 网页网页 → 选 `hdr-test/sdr-to-hdr.html`（或把 hdr-test 目录拷出独立加载）。
2. 看诊断表：Chrome 主版本（= CEF 版本指标）、`navigator.gpu` 是否存在、离屏 configure 是否通过、dynamic-range 媒体查询值。
3. 逐通道对比 Chrome 的表现。

### 问题定位（WE 与 Chrome 行为不一致时）

按顺序查，**不要动 Gain 算法**（若 HDR Test 图案在 Chrome 正常）：

1. `dynamic-range: standard` → WE 窗口所在显示器/会话未在 HDR 模式（WE 全屏壁纸模式下 Windows HDR 状态可能与桌面不同）。
2. `navigator.gpu` 不存在 / 探针失败 → CEF 未开 WebGPU：换 img 通道（解码路径与 GPU 无关）仍不行则看 3。
3. 两通道都不亮但媒体查询 high → CEF 合成器/交换链未放行 HDR（离屏合成 + 无 HDR swap chain），需要 WE 侧支持，网页端无解。
4. 诊断表 Chrome 主版本远低于 113 → CEF 太老，WebGPU/HDR 均无望。

## 五、来源

- [Ultra HDR Image Format v1.1（Android 官方规范）](https://developer.android.com/media/platform/hdr-image-format)
- [Report ITU-R BT.2408（HDR 制作运营实践，HDR Reference White 203 nits）](https://www.itu.int/dms_pub/itu-r/opb/rep/R-REP-BT.2408-9-2026-PDF-E.pdf)
- [Report ITU-R BT.2446-1（SDR↔HDR 转换方法，高光 ~90% 信号位阈值）](https://www.itu.int/dms_pub/itu-r/opb/rep/R-REP-BT.2446-1-2021-PDF-E.pdf)
- [Banterle et al., A Framework for Inverse Tone Mapping（The Visual Computer 2007）](https://link.springer.com/article/10.1007/s00371-007-0124-9)
- [AIM 2025 Challenge on Inverse Tone Mapping（arXiv 2025）](https://arxiv.org/html/2508.13479v2)
- [Luzardo et al., Fully-automatic Inverse Tone Mapping（APSIPA 2020）](https://www.cambridge.org/core/journals/apsipa-transactions-on-signal-and-information-processing/article/fullyautomatic-inverse-tone-mapping-algorithm-based-on-dynamic-midlevel-tone-mapping/3E58E1A14BC6543EB47B6C3B1A172C96)
- [libultrahdr 源码（Google）](https://github.com/google/libultrahdr)——`jpegr.cpp`（XMP 读写位置）、`multipictureformat.cpp`（MPF 字节布局）
- [CSS dynamic-range-limit（chromestatus）](https://chromestatus.com/feature/5146250411769856)（Chrome ~134+）
- [Canvas Floating Point Color Types（chromestatus）](https://cr-status.appspot.com/feature/5086141338877952)——2D float16 实验
- [PredefinedColorSpace srgb-linear / display-p3-linear（chromestatus）](https://chromestatus.com/feature/5122501071994880)
- [HDR CSS 媒体查询（chromestatus）](https://chromestatus.com/feature/5680926106320896)
- [ccameron 的 HDR canvas 示例](https://ccameron-chromium.github.io/webgl-examples/canvas-hdr.html)（Chrome 工程师，float16 + extended-sRGB demo）
- [Chrome 116+ 支持 JPEG HDR Gain Map（DPReview 讨论）](https://www.dpreview.com/forums/threads/google-chrome-browser-support-hdr-jpg-gain-map-aka-ultra-hdr-jpg.4741167/)
- 本仓库实测：`hdr-test/canvas-hdr.html`、`src/modules/hdr/canvas.ts`、`src/modules/hdr/canvasHDR.ts`、`src/modules/hdr/dom.ts`
