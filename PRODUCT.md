# PRODUCT.md — 镜站（MirrorStation）产品与工程红线

## 产品定位
镜站（MirrorStation）是一款面向 Android（API 24–34）的轻量级、高安全性 AI API 中转站聚合管理工具与移动 AI 工作站，采用零 Gradle、零 AndroidX 的纯原生 Android SDK + 离线单文件 WebView（`design-final.html`）混合架构。

## 核心用户与使用场景
- **高频运维**：单手快速巡检多家 New API / Veloera / Sub2API / VoAPI 站点余额、连通状态、可用模型与每日签到进账。
- **移动 AI 工作站**：聚合全站可用模型进行对话、代码编辑、联网搜索、识图分析、AI 画图与多工作区隔离持久化。
- **原生能力融合**：桌面小组件、后台定时签到/刷新、指纹/面容应用锁、Android Keystore（AES-256-GCM）硬件加密。

## 不可触碰的工程约束（Impeccable & Coding Agent 必读）
1. **100% 离线单文件铁律**：`design-final.html` 运行于 `file:///android_asset/design-final.html`，`MainActivity.java` 已启用 `setAllowFileAccess(false)` 与 `setAllowFileAccessFromFileURLs(false)`。严禁在 `design-final.html` 中引入任何外部 CDN 字体、样式或脚本；第三方前端库（如 `motion`）必须在构建期通过 `build-native-apk.sh` 内联至临时打包副本中。
2. **原生桥接协议锁定**：严禁重命名、删除或变更以下接口签名：
   - `window.MuseBridge.*`（全部原生桥方法）
   - `window.__museHttpResult`、`window.__museWebDone`、`window.__museWebActResult`、`window.__museWebCopyResult`、`window.__museWebLoginResult`、`window.__museWebLsResult`、`window.__museBackupSaved`、`window.__museBackupPicked`、`window.__museBackupDecrypted`、`window.__museWebDavResult`、`window.__museBiometricResult`
   - `window.handleNativeBack`、`window.__nativeDark`、`window.__mirrorShortcutAction`、`window.__mirrorOnNativeResume`
3. **关键 DOM 与弹层栈 ID 锁定**：严禁删除或改名 `#tabViewport`、`#tabTrack`、`#pagesRoot`、`#chatView`、`#toolsView`、`#detailHost`、`#manageHost`、`#liquidTabbar`、`#toast`、`#appLockMask` 以及 `LAYER_DEFS` 注册的全部弹层与遮罩 ID。
4. **外观、DPI 与动效联动铁律**：所有视觉与交互改动必须同时兼容：
   - 主题态：`html:not(.dark)`（日间）与 `html.dark`（夜间）
   - 动效三档：`jelly`（超Q弹）、`html.fx-soft`（Q弹）、`html.fx-simple`（省电关闭）及 `@media (prefers-reduced-motion: reduce)`
   - 弹性缩放：`--ui-scale`（DPI 80%–120%）、`--font-scale`（字号 85%–160%）、`--chrome-font-scale`（胶囊上限 130%）
5. **跨端视觉同源**：调整主色、状态色或弱文字色后，必须同步更新 `native-patch/res/values/colors.xml`、`native-patch/res/values-night/colors.xml` 及 `native-patch/res/drawable*/widget_*.xml`，保证 WebView 与 Android 桌面小组件色彩一致。
6. **无障碍与安全底线**：禁止恢复 `user-scalable=no` / `maximum-scale=1.0`；禁止使用未包裹 `@media (hover: hover) and (pointer: fine)` 的 `:hover` 滤镜；所有可交互表单控件必须具备清晰的无障碍名称（`aria-label` 或关联 `<label>`）。
