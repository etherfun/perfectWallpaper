## 背景

截图里的"洗白面板"是旧构建的画面（WE 不热重载本地项目，今日 02:24 的 dist 已含未提交的深色玻璃重构但用户没看到）。本次在既有深色玻璃方向上继续三件事：**可读性拉满、布局紧凑、内容去重与单位排版**（用户已确认；不动动效）。

## 改动

### 1. `src/scss/_weather-tooltip.scss`
- **`weather-dark-glass` mixin 分层防御**：拆成 `background-color: rgba(13,16,24,.86)`（固定深色打底，独立声明永不失效）+ `background-image`（顶部高光渐变 + `--weather-yakeli-color` 染色层）——杜绝任何一层失效导致整条 background 报废、面板变透明被壁纸冲淡。
  - 打底透明度 .78→.86、描边 .14→.16、text-shadow 略加强。
- **面板内文字固定白色系**：tooltip 永远是深色面板，不再继承可能被用户配成深色的 `--weather-color`（两个 tooltip 都改，预警色点缀不受影响）。
- **布局紧凑化**：容器 padding 14/16→12/14；左列 128→104px、列间距 14→12；`.big-icon` 内容垂直居中（去掉 padding-top + flex-start，消除截图左下角死空间），图标 56→50px、容器高 72→64、big-temp 24→22px、外边距收紧；grid gap 7→6。
- **卡片与文字层级**：`.detail-item` 背景 .07→.09、描边 .08→.10、padding 7/8→6/9；label opacity .65→.72；value margin-top 4→2。
- 新增 `.detail-unit`（11px / weight 500 / opacity .6），用于数值单位弱化排版。

### 2. `src/modules/weather/Weather.vue`
- header 删掉右侧 `.popup-temp`（与左侧大温度完全重复）；左列删掉 `.popup-sub` 现象文字（与 header 的 cond 重复）→ 结果：**左列 = 图标+温度，header = 时间+现象**，每项信息只出现一次。
- 8 个 `detail-value` 的单位（%、mm、hPa、°、m/s；风力等级无单位）包上 `<span class="detail-unit">`。

### 3. 无 i18n / project.json 改动（无新增文案，单位符号语言无关）

## 验证
- `yarn build`（含 vue-tsc 类型检查）
- grep `dist/default.css` 确认新规则进入产物
- 提醒：需在 Wallpaper Engine 里刷新/重新应用壁纸才能看到新效果