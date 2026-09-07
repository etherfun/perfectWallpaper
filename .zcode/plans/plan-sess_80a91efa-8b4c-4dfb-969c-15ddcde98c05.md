# PerfectWall 全面优化计划

基于三路扫描（核心架构 / 渲染热路径 / 构建工程）+ 关键发现人工验证。按优先级分四批执行，每批完成后跑 `yarn typecheck && yarn test` 回归。

## A. 随时间劣化的性能问题（最高优先）

1. **修复 pc_aubar rAF 循环泄漏**（`src/modules/player_control/ui/audioBar.ts:59`）
   模块级代数计数器：`pc_aubar()` 启动新循环前递增代数，draw/drawline 每帧校验自己是否仍是最新一代，非最新则直接退出——旧链不再依赖被新调用重置的 `aubarstop` 标志。顺带给 `height <= 0` 的 rAF 重试加上限（约 120 帧）。
2. **删除 savePropertiesToLocalStorage 死存储**（`src/modules/core/wallpaperPropertyListener.ts:53-66,213`）
   全仓无任何读取方，每次属性推送却做全量 JSON.parse+stringify+同步写 localStorage。直接删除函数与调用点。
3. **applyUserProperties 改单次批量 $patch**（`src/stores/config.ts:409-415`）
   首帧 ~200 键从逐键 $patch 聚合为一个对象单次 patch（保留 `k in $state` 过滤）。
4. **NativeAudioVisualizer 消除每帧对象分配**（`src/utils/NativeAudioVisualizer.ts:185-199,246-312`）
   预分配 ring/static/ball 点数组原地更新；`getRingArray` 改按 ringStartIndex 索引窗口零拷贝读取；静态环点缓存（仅圆心变化时重算）。顺带修两个正确性问题：resize 后重设 fillStyle/shadow 等状态、resize 监听器在 destroy() 中移除。
5. **NativeParticles 热路径优化**（`src/utils/native-particles/render.ts:100-127`、`motion.ts:59-128`、`index.ts:207-228`）
   距离比较改平方距离去 sqrt；`marginalCheck` 临时对象内联化；每粒子颜色字符串缓存（仅颜色变化时重建）；连线按颜色/宽度分桶合并 path 批量 stroke；粒子数量加上限（默认 500，超出拒绝 addParticles）。
6. **修复全屏歌词样式丢失（功能回归）**
   `src/modules/fullscreenLyrics/FullscreenLyrics.vue:178` 的 `<style>` 被 Vite 抽到 dist/style.css 但无人引用。将样式内容迁入 `src/scss/_fullscreen-lyrics.scss` 并在 main.scss 引入，删除 .vue 内 style 块。

## B. 渲染热路径

7. **sakura 架构修复：消除每帧全屏 WebGL→2D 拷贝**（`src/modules/sakura/effect/animation.ts:33-49`、`sakura.ts` 及相关显隐/透明度逻辑）
   直接显示 `#sakura`（WebGL 画布），把 `applySakuraTransparency` 的透明度应用到它；`copyCanvasTo2D` 只保留给 `removesakura` 暂停快照这条一次性路径。顺带修 sakuraResize 后动画冻结（`setAnimating(true)` 后调用 `stepAnimation()`）。完成后用 `yarn build:dev` 预览验证视觉一致。
8. **音频 DSP 链预分配缓冲**（`src/modules/audio-visualizer/audioVisualizer.ts:148,158,223-231`）
   left/right/prevResp 改模块级预分配 + 原地写入，`applyResponseGain` 双缓冲交换，沿用文件内已有的 `_clampBuffer` 模式。
9. **RGB tick 降本**（`src/modules/rgb-effect/RGB.ts:36-48,87-144`）
   cfg()/rt() store 读取提升到循环外；hue 量化（24 档）复用 fillStyle 字符串；6000 参数的 `String.fromCharCode.apply` 分块调用；静态背景且无音频/粒子动画时跳过重编码。顺带修 visibilitychange 双注册（保留 RgbEffect.vue 侧一份）。
10. **useColorRhythm 直写 DOM**（`src/modules/core/useColorRhythm.ts:38-49` + Clock.vue/Date.vue）
    60fps 回调改为直写 `element.style.color`，消除每帧 Vue ref 更新触发的组件 patch。
11. **PWCircle/PWLine 彩虹 gradient 降频**（`circle/PWCircle/color.ts:52-79`、`line/PWLine/color.ts:46-76`）
    hue 偏移变化小于阈值时复用上一帧 gradient；store 读取外提。
12. **pc_aubar 布局轮询改 ResizeObserver**（audioBar.ts:61-70）
    用 ResizeObserver 监听 thumbnailWrap/info 替代每帧 3 次 clientHeight/clientWidth 强制布局读取。
13. **Countdown/Clock 隐藏时停定时器**（`Countdown.vue:45-47`、`Clock.vue:75-77`）
    仿 `Hitokoto.vue:81-92` 模式，watch 对应 show 标志启停 interval。
14. **fluid resize 事件合并**（`FluidEffect2Renderer.ts:85-87`）
    rAF 合并连续 resize 事件，与 canvasLayout.ts 注释保持一致。

## C. 启动与配置层

15. **WallpaperEffectController 惰性初始化**（`src/modules/core/main.ts:37`）
    3 块全屏 canvas 与粒子贴图延迟到 particles()/audiovisualizer() 首次调用时创建。
16. **yakeli handler 早退**（`useGlobalYakeliProperties.ts:46,96-107`）
    本次推送不含 `global_yakeli*` 键时直接 return；replay 注册移到模块级只做一次。避免改时钟颜色等无关推送触发 60+ 次 setProperty。
17. **weather handler 聚合 $patch**（`useWeatherProperties.ts:114-222`）
    17 处单键 $patch 聚合为单次批量 patch，对齐 useTimeProperties 模式。
18. **version 历史惰性 fetch**（`version/config.ts:68`）
    `VERSION_HISTORY_PROMISE` 改首次使用时创建，模块加载不再无条件发起带退避重试的网络请求。

## D. 工程修复

19. **post-build 清理陈旧产物**（`scripts/post-build.js`）
    开头删除 dist/ 下已知构建输出（bundle.js.map、style.css 等）；删除死配置：vite.config.ts:51 的 external express/systeminformation、stripLegacyWidgets 死代码。
20. **vitest coverage 路径修正**（`vitest.config.ts:29-36`）
    8 条失效 include 路径补 `modules/` 前缀，覆盖率数字恢复真实。
21. **死代码/console 清理**
    删 window.SimpleMarkdown（version/index.ts:24）、debug window 导出（debugModal/index.ts:44-46）、从未赋值的 window.get_i18n_text 分支（utils/tool.ts:137-146）；video/index.ts 3 处 console.log 改 debugLogger；main.ts first_load watcher resolve 后 stop()。

## 验证

- 每批完成：`yarn typecheck && yarn lint && yarn test`
- 最终：`yarn build` 检查产物（无 style.css 残留、bundle 体积不回退），`yarn build:dev` 预览验证 sakura 视觉一致、音频条、歌词样式生效

## 明确不做（本次范围外）

i18n 预编译、QWeather 图标按需复制、大体积资源（2.7MB gif / 852KB jpg）压缩——属部署瘦身，建议后续单独处理。