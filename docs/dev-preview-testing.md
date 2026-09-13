# Dev 预览调试手册

本文记录在浏览器中调试/验证壁纸行为的方法，全部不依赖 Wallpaper Engine 本体。
由 perf-ui 迭代期间摸索总结（2026-09）。

## 1. 构建与服务

```bash
yarn build:dev                        # 生成自包含 dev/ 目录（含 dev-kit 注入）
npx http-server dev -p 5175 -c-1      # 起本地服务（-c-1 禁缓存）
```

打开 `http://127.0.0.1:5175/`（dev-kit 会自动附加 `?dev-kit=true`）。

**LAN 访问**：`yarn serve:lan`（或独立进程）同时服务 `http://<本机IP>:8123/dev/`——
dev/ 有变更需重跑 `yarn build:dev`；HTTP 明文下 WebGPU 不可用，远程测 HDR 用
`https://<本机IP>:8124/dev/`（自签证书，首次需接受警告）。

注意：改代码后需重新 `vite build` + `post-build` 并把 `dist/bundle.js`、
`dist/default.css` 拷进 `dev/`；浏览器端直接 `tab.reload()` 即可拿到新资源
（http-server 已禁缓存）。已知问题：IAB 截图偶发"tiled 旧帧"伪影与
`capture failed` 报错，DOM 探针（evaluate）始终可靠，截图异常时换探针。

## 2. 模拟 WE 属性推送

WE 对页面的所有属性推送最终走 `window.wallpaperPropertyListener`，
dev 环境下可直接在页面里调用（等价于设置面板改配置）：

```js
window.wallpaperPropertyListener.applyUserProperties({
    server_mode:        { value: true },   // sysmon/dockbar 功能的总门控
    sysmon_enabled:     { value: true },
    sysmon_display_style: { value: 1 },    // 0=rows 1=cards
    sysmon_show_cpu:    { value: true },   // sysmon_show_* 默认全 false！
    hitokoto_show:      { value: true },
});
```

坑位备忘：

- `sysmon_enabled` 分支有 `useConfigStore().server_mode === true` 门控，
  不推 `server_mode` 时监控完全不启动（无请求、无报错）。
- `sysmon_show_cpu/memory/network/disk` 默认全 false，只开
  `sysmon_enabled` 时卡片/行全部隐藏，不是 bug。
- 按钮型 bool（如 `debugger_copy`）靠"key 是否出现在推送"触发，
  重复推同一个 key 会重复触发动作。

## 3. 读取内部状态

- Pinia store：`document.querySelector('#app-root').__vue_app__.config
  .globalProperties.$pinia._s.get('config')`（`_s` 是全部 store 注册表）。
- 调试日志：`debugLogger` 单例不挂 window，但 debug 弹窗打开时会从
  logger 同步。绕过同步最直接的办法是劫持剪贴板后点"复制"按钮：

```js
navigator.clipboard.writeText = t => { window.__copied = t; return Promise.resolve(); };
document.querySelector('.debug-btn-copy').click();
// window.__copied 即 logger 全量文本
```

## 4. 系统监控活数据验证

`dev/perfectwall-server/perfectwall-server.exe` 可直接运行（非管理员模式
下 usage/temp 为 0 或缺失，但数据链路完整）。端点：`GET /api/sysinfo`。

验证卡片模式 diff 更新时，可对比两次轮询间 `.sysmon-cards canvas` 的
节点身份（应当不变），详见 `tests/systemMonitor/cardRendererReuse.test.ts`。

## 5. 已知环境怪癖

- `yarn format` 曾全库报错：Windows `core.autocrlf=true` 检出 CRLF 与
  prettier 默认 `endOfLine: lf` 冲突。已在 `.prettierrc` 配
  `"endOfLine": "auto"` 解决（1137ba6）。
- eslint 的 `no-undef` 需要 DOM 全局显式枚举（eslint.config.js 各块
  globals），新增 `AbortSignal`/`ErrorEvent` 这类构造器时记得补登记。
- dev 状态浮层（左上角绿字）的 `REJECT:` 行是未处理 Promise 拒绝的
  快速信号；`ResizeObserver loop completed` 警告可忽略。
