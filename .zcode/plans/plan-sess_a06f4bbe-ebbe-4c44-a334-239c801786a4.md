## 全部亚克力新增"背景阴影"功能

给 9 个亚克力元素（clock / date / hitokoto / countdown / weather / player / picture-info / sysmon / dockbar）统一添加可开关的背景阴影。按用户确认：**独立开关分组，仅暴露"启用开关 + 强度"两个属性**；阴影形状固定为 `0 8px 24px rgba(0,0,0,α)`，强度滑条 0-100 映射 α = 强度/100 × 0.75（100 → 0.75）。范围不含天气 tooltip、模态框等非亚克力元素。

### 1. project.json（WE 属性声明 + 双语文案）
- 在 `global_yakeli_roundedcorners`（约 1246 行）之后、`sep_audio_dsp` 之前插入 3 个属性（index/order 取全文件当前最大值 +1 起、order = index + 100，实施时用脚本核实最大值）：
  - `sep_global_shadow`：`type:"text"`、`text:"ui_sep_global_shadow"`、**无条件**（分组标题常显，比现有 sep_global_acrylic 的条件隐藏更直观）
  - `global_shadow_enabled`：`type:"bool"`、`value:false`、无条件
  - `global_shadow_strength`：`type:"slider"`、`min:0 max:100 value:50`、`condition:"global_shadow_enabled.value == true"`
- 本地化 4 处补 `ui_sep_global_shadow` / `ui_global_shadow_enabled` / `ui_global_shadow_strength`（跟随 `ui_global_yakeli_enabled` 在各 map 的出现位置）：en-us labels、en-us description、zh-chs labels、zh-chs description。文案：Background Shadow/背景阴影，Shadow Strength/阴影强度。

### 2. 类型与 store
- `src/types/types/wallpaper-global.ts`：加 `global_shadow_enabled?: { value: boolean }`、`global_shadow_strength?: { value: number }`
- `src/stores/types/config.ts`：加 `global_shadow_enabled?: boolean`、`global_shadow_strength?: number`（Global shadow 注释区）
- `src/stores/config.ts` `BUILTIN_DEFAULTS`：`global_shadow_enabled: false`、`global_shadow_strength: 50`

### 3. 令牌与处理器
- `src/tokens/glass.tokens.ts`：新增并导出 `applyGlobalShadow(enabled: boolean, strength: number)`——对 `GLASS_PREFIXES` 全部 9 个前缀：enabled 时 `setProperty('--{prefix}-box-shadow', '0 8px 24px rgba(0,0,0,' + α + ')')`，disabled 时 `removeProperty`。与 `applyGlobalGlassOverride` 完全独立（后者不触碰 `-box-shadow` 变量，两者可叠加，互不干扰回放/缓存逻辑）
- 新建 `src/modules/core/useGlobalShadowProperties.ts`：仿照 `useGlobalYakeliProperties.ts`——早退守卫（仅含 `global_shadow_*` 键时处理）→ `parseColorString` 不需要 → `store.$patch` → 调 `applyGlobalShadow(store.global_shadow_enabled, store.global_shadow_strength)`
- `src/modules/core/wallpaperPropertyListener.ts`：在 `useGlobalYakeliProperties`（最后一项）之后注册新处理器

### 4. SCSS 消费
- `src/scss/_mixins.scss` `yakeli-effect($prefix)`（26-35 行）加一行：`box-shadow: var(--#{$prefix}-box-shadow, none);` —— 覆盖 clock/date/hitokoto/countdown/weather/picture-info/sysmon（含 sysmon-cards 布局）
- `src/scss/_player.scss` `.background`：加 `box-shadow: var(--player-box-shadow, none);`
- `src/scss/_dockbar.scss` `.dockbar-background`（29 行）：把现有静态 `box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);` 改为 `box-shadow: var(--dockbar-box-shadow, 0 8px 32px rgba(0, 0, 0, 0.2));` —— 功能关闭时保持原观感

### 5. 测试与验证
- 新建 `tests/composables/useGlobalShadowProperties.test.ts`（镜像现有全局亚克力 handler 测试结构）：守卫早退、store patch 值、启用时 9 个前缀 CSS 变量值、关闭时变量被移除
- `yarn typecheck`、`yarn lint`、`yarn test`、`yarn build` 全部通过

### 行为说明
- 默认关闭，构建后所有壁纸外观零变化（CSS 变量回退 none / dockbar 原静态阴影）
- 开关切换即时生效（写/删 CSS 变量），与"全局亚克力覆盖"开关无耦合；新分组在设置面板按 order 排在面板末尾（沿用仓库 index/order 惯例，不重排现有属性）