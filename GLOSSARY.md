# 镜站（MirrorStation）领域词表 · GLOSSARY.md

> 本词表用于统一开发、审查与多模型协作时的项目专属术语，避免同义词混用与冗长解释。新增核心概念或架构边界时同步更新。

| 领域术语 | 精准定义 | 权威实现位置 |
| :--- | :--- | :--- |
| **分币种原值分账** | 严格按 USD / CNY / EUR / HKD / 积分 / Tokens / 套餐 原单位独立核算余额与消耗，绝不盲猜汇率混算 | `web/src/modules/01-core-bridge-state.js`、`02-views-render.js` |
| **同源会话槽 (Origin Slot)** | 同域名下多账号隔离的 Cookie + WebStorage 快照单元，受 `_slotGen` 代次与同源互斥锁保护 | `web/src/modules/01b-session-boundary.js` |
| **AccountSessionBoundary** | 收口同源锁（可重入）、Cookie/LS 双回执切换、`_slotGen` 代次 CAS 与 Fail-Closed 回滚的深模块边界 | `web/src/modules/01b-session-boundary.js` |
| **ViewSyncDispatcher** | 单向领域脏标记调度器（`window.ViewSync`），负责微任务合帧去重、动效期避让与按可见 Tab 精准刷新 | `web/src/modules/01c-view-sync.js` |
| **MirrorMotionCore** | 统一动效核心（`window.MirrorMotionCore`），收敛弹簧折叠、胶囊滑块、数字滚动与撒花原语，保留旧名只读薄别名 | `web/src/modules/18b-motion-core.js` |
| **站型包 (StationPack)** | 声明式签到热适配模板；请求经 Rust 逐跳域名白名单校验与原生凭据代注，密钥永不入插件作用域 | `web/src/modules/20-checkin-plugins.js`、`rust-core/src/stationpack.rs` |
| **网关脉搏条 (GW Pulse)** | 首页双联卡下方单行实时状态入口（`#ovGwPulseBar`），展示本地聚合网关端口、通道数与 GPU 呼吸灯 | `web/src/modules/02-views-render.js`、`17-local-gateway.js` |
| **液态玻璃层 (Liquid Glass)** | 半透明磨砂表面 + Fresnel 顶边高光 + 按需 SVG 边缘折射，滚动/滑页期自动卸载 `backdrop-filter` 保 120Hz 零闪烁 | `web/src/styles/09-unified-refresh.css`、`04-liquid-glass.css` |
| **TS 影子门禁层** | `web/src/core/*.ts`（9 文件），仅用于 CI `typecheck` 与 `build:core` 契约校验，不直接打入 APK | `web/src/core/` |
| **Native 四委托 (ADR-005)** | `VaultDelegate` / `GatewayDelegate` / `WebLoginDelegate` / `SyncBackupDelegate`，承接 `MainActivity.MuseBridge` 内部逻辑并下线 42 个退役沙箱桥 | `native-patch/src/com/adcc/relaypreview/` |
| **Rust 网关目录模块 (ADR-006)** | `rust-core/src/gateway/` 8 文件高内聚结构（`mod` / `budget` / `http_framing` / `router` / `translate` / `handlers` / `tls` / `tests`），JNI 签名零变化 | `rust-core/src/gateway/` |

### Wave 4–6 架构深化收官边界（ADR-007 ~ ADR-011）
- **CheckinPageEngine**：`web/src/native/checkin-page-core.js` 收口双端内嵌签到核心，`BgPageExecLogic.cleanRegion` 收口 Java 区域校验。
- **NetSafetyKit / OffscreenWebExecutor**：Android 原生 SSRF 校验与离屏 WebView 资源拦截/脚本常量深模块。
- **单一语义 Token 真源（ADR-009）**：`01-base-layout.css` 独占默认日/夜语义色板真源。
- **三大深模块底层接管（ADR-010）**：`AccountSessionBoundary`、`ViewSync`、`MirrorMotionCore` 完成底层接管。
- **ClientProfiles 单一真源 & Rust 网关十模块（ADR-011）**：`web/src/client-profiles.json` 与 `gateway/{translate,session_fold,error_policy}.rs`。

### Wave 7 流畅度深化边界（ADR-012）
- **SurfaceRenderPolicy**：滚动区静态光学银镜表面 + 列表 `content-visibility: auto`。
- **CredSnapshotCache / PersistPipeline**：60s 安全兜底精准失效凭据缓存 + 空闲帧合批落盘。
- **IncrementalListPatcher**：网关日志增量头插 + 批量刷新 180ms 尾随合帧。

### Wave 8 UI 架构收敛边界（ADR-013）
- **语义 Z-Index 标尺**：`01-base-layout.css` 统一 7 档层级，强制 `--z-lock (400)` 绝对居顶，动效 `--z-fx (280)` 永不越过应用锁。
- **OpticalMirrorTokens & ModalSurface**：`--mirror-*` 提升至 `01-base-layout.css` 单源，三端色板（WebView / Android `colors.xml` / `DESIGN.md`）同源，静态银镜贯通详情/工具/弹层并联动三套色板。
