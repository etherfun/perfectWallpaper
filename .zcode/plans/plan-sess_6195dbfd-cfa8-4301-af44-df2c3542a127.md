# 给初始化覆盖层（#app-loading）添加自定义字体、文字、背景图（localStorage 持久化）

## 背景
初始化覆盖层是 `index.html:22-25` 的静态 DOM（spinner + "完美壁纸"文字），样式硬编码在 `src/scss/_base.scss:88-128`（纯黑背景、硬编码字体），当前无任何配置项。

按你的选择：背景**仅支持图片**（file 选择器，未设置保持纯黑），文字内容**顺带支持自定义**；且**设置持久化到 localStorage**——下次启动时在 WE 推送配置之前就立即应用，消除短暂默认闪烁。

## 新增 3 个 WE 属性（新分组放面板末尾）

WE key → store 字段 → localStorage key（`perfectwall_` 前缀惯例）：
- `loadingFont` (textinput) → `loading_font` → `perfectwall_loading_font`：覆盖层文字字体，多字体 `;` 分隔（同 fontSetting 语法）
- `loadingText` (textinput) → `loading_text` → `perfectwall_loading_text`：覆盖层文字内容，留空 = "完美壁纸"
- `loadingImage` (file) → `loading_image` → `perfectwall_loading_image`：覆盖层背景图片，未设置 = 纯黑

## 改动清单

1. **`project.json`**（注意：保持 UTF-8 编码，近期有过编码损坏修复）
   - localization：en-us（~347 行 ui_fontSetting 附近）和 zh-chs（~904 行）各加 4 个 key：`ui_loading_font`、`ui_loading_font_tip`、`ui_loading_text`、`ui_loading_image`
   - properties 末尾追加（当前 index 最大 503、order 最大 603，新项从 504/604 起）：
     - `loading_screen`：group 组标题，字面量 `"●  加载画面 Loading Screen"`（同 index 5 `setting` 组的字面量双语惯例）
     - `loadingFont`：textinput，value `""`；`loadingFont_tip`：txt（复制 fontSetting_tip 形状，project.json:1199-1205）
     - `loadingText`：textinput，value `""`
     - `loadingImage`：file（复制 `image` 属性形状，project.json:1468-1474，无 condition）

2. **`src/types/types/wallpaper-global.ts`**：加 `loadingFont?: { value: string }`、`loadingText?: { value: string }`（fontSetting 在此文件）
3. **`src/types/types/wallpaper-media.ts`**：加 `loadingImage?: { value: string }`（file 类型属性在此文件，同 `image`）
4. **`src/stores/config.ts`** BUILTIN_DEFAULTS + **`src/stores/types/config.ts`**：加 `loading_font: ''`、`loading_text: ''`、`loading_image: ''`（空 = 默认外观）

5. **新文件 `src/modules/core/useLoadingOverlayProperties.ts`**（核心，含持久化）：
   - **localStorage 读写**：key 常量 `perfectwall_loading_font/text/image`；容错封装（try/catch + debugLogger.warn，同 `dockbar/iconCache.ts:6-12` 模式）；**写入含空值**（清空属性时同步清 localStorage，下次启动恢复默认）
   - **`applyLoadingOverlayStyle({ font, text, image })`**：对 `#app-loading` 应用样式——
     - 字体：非空 → `el.style.setProperty('--app-loading-font', parseFontFamilyList(值))`；空 → `removeProperty`（空字符串自定义属性会让 var() 失效而非走 SCSS 回退，必须 remove）
     - 文字：`.app-loading__text` 的 `textContent = 值 || '完美壁纸'`
     - 图片：非空 → `el.style.backgroundImage = url("路径")`（原始路径直接用，同 `transition.ts:33` 现有做法），靠 SCSS `background-size: cover` 铺满；空 → `'none'`
     - 所有 DOM 访问可选链（覆盖层移除后 no-op）
   - **`restoreLoadingOverlayStyle()`**：启动时从 localStorage 读三值 → `applyLoadingOverlayStyle` + `store.$patch`，供 main.ts 最早时机调用
   - **默认导出 handler `useLoadingOverlayProperties(properties)`**：早退守卫（三 key 都未出现则 return，同 `useGlobalYakeliProperties.ts:16-22`）→ 解析三值 → `store.$patch` + `applyLoadingOverlayStyle` + localStorage 写入

6. **`src/modules/core/main.ts`**：模块顶层（`setupWallpaperPropertyListener()` 附近、bootstrap 之前）调用 `restoreLoadingOverlayStyle()`——bundle.js 在 body 末尾执行时覆盖层已存在，故自定义外观从第一帧生效，无需等 WE 首帧推送
7. **提取字体解析工具 `src/utils/fonts.ts`**：把 `wallpaperPropertyListener.ts:112-134` fontSetting 分支的分号拆分/含空格加引号/join 抽成 `parseFontFamilyList`；原分支改为调用它（行为不变），新 handler 复用
8. **`src/modules/core/wallpaperPropertyListener.ts`**：safeHandle 列表注册 `useLoadingOverlayProperties`
9. **`src/scss/_base.scss`**：
   - `.app-loading` 加 `background-size: cover; background-position: center;`（背景色保持 `$color-black` 作图片加载前兜底）
   - `&__text` 字体改为 `font-family: var(--app-loading-font, '等线 Light', 'Microsoft YaHei Light', 'PingFang SC', sans-serif);`（CSS var 回退值可含逗号，合法）

10. **测试**：`parseFontFamilyList` 单测（分号拆分、含空格字体名加引号、空串），纯函数测试；localStorage 读写用 tests/setup.ts 已注入的 stub 覆盖 restore 逻辑

## 时序与边界
- 启动：bundle 执行 → main.ts 顶层 `restoreLoadingOverlayStyle()` 立即应用 localStorage 中的上次设置（第一帧即自定义外观）→ WE 首帧推送 → handler 再次应用并刷新 localStorage（以 WE 为准）
- 覆盖层可见 ≥2s（main.ts:95），两条路径都落在可见窗口内
- WE 面板清空属性 → localStorage 同步清空 → 下次启动恢复默认黑底/默认字体/"完美壁纸"
- 覆盖层移除后的推送：可选链 no-op，但 localStorage 仍会更新（无害，下次启动生效）

## 验证
- `yarn typecheck` + `yarn lint` + `yarn test` 通过
- `yarn build` 构建成功（视觉需在 WE 中手动确认）