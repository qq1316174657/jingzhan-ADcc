# 镜站（v4.2.2）移动端 Rust + Web + SQLite 全栈架构说明（Phase 8 终极全量收官版）

## 一、三层架构 100% 落地总览

1. **Rust Core（`rust-core/` -> `libmirror_core.so`，12 个 `.rs` 模块 / 36 个 JNI 导出 / 22 项能力 / 26 个单元测试）**
   - **Android Java 层真正 0 `HttpURLConnection`**：已彻底退役 `MainActivity`、`WorkspaceKit`、`MirrorNativeKit` 中全部旧 Java HTTP 回退、`openConnection` 与 `ValidatingSSLSocketFactory`；全 App 所有网络流量（主连接池、后台同步、SSE 流式、APK 进度下载、WebDAV、联网搜索/Tavily/搜图/正文读取、Git 连接器）100% 统一走 Rust `reqwest + rustls` + 自定义 `SafeDnsResolver`（DNS 解析后全 IPv4/IPv6 黑名单校验，保留 Clash Fake-IP `198.18.0.0/15` 豁免）。
   - **跨平台协议与后台引擎**：`protocol.rs`（客户端身份头、模型目录、站点快照、全家族 R-05 签到解析）+ `bg_engine.rs`（异步后台账号刷新/探针/签到状态机 `run_bg_account_sync_json` + 桌面小组件聚合排序引擎 `build_widget_snapshot_json`）。
   - **JNI 崩溃安全**：`Cargo.toml` 启用 `panic = "unwind"`，36 个 JNI 导出全量 `catch_unwind`，生产代码 0 `unwrap`/`expect`。

2. **SQLite 原生存储引擎（`MirrorDbHelper.java`，12 张表 / WAL + 外键 + 降级只读保护 / Step 1–4 全生命周期）**
   - **Step 1**：首次启动自动合并 `localStorage` + 原生 `WorkspaceKit` 加密归档旧会话 + 原生/网页草稿，事务内核对行数、总余额与账本总额，**绝不删除原数据**。
   - **Step 2 & Step 3**：支持在「工具 → 数据与高级 → SQLite 存储引擎」一键切换 **双写兼容（Step 2）↔ 纯 SQLite 停写旧影子（Step 3）**；24 项 KV 偏好自动写穿、后台任务直读直写 SQLite、超大聊天会话冷启动 `LIMIT 50` 懒加载翻页。
   - **Step 4 & 整库加密备份**：内置「WAL 落盘」、「整库加密导出（WAL Checkpoint + AES-256-GCM + SQLite3 魔数与 `user_version` 校验）」、「导出旧数据」及「清理旧影子」。

3. **Web 工程化前端（`web/` -> `design-final.html`）**
   - 8 层 CSS 样式 + 23 个业务 JS 模块（按 `web/manifest.json` 组装为 100% 离线单文件 `design-final.html`）；`web/src/core/` 保留为 CI `npm run typecheck` / `build:core` 影子实现（不打入 APK）。CI 自动执行 `cargo test --locked`、全量 `web/test` 回归、桥接注册表校验与 APK 签名发布。

## 二、测试与编译命令

```bash
cargo test --locked --manifest-path rust-core/Cargo.toml
chmod +x build-rust-web-apk.sh build-native-apk.sh scripts/build-web.py scripts/impeccable-ui-audit.py
RUST_ABIS="arm64-v8a armeabi-v7a" ./build-rust-web-apk.sh
```

## 三、精简项现状与待拍板项（2026-12-25 核对更新）

- **已落地项**：
  - 后台签到与同步 Rust `bg_engine` 已接线（`MirrorNativeKit.bgSyncAccountViaRust`），旧 Java 后台同步实现已退役。
  - 站型包（StationPack）已落地 Phase 2（`20-checkin-plugins.js` + `station-packs/index.json` + 4 个官方标杆包 + `spSessionFetch` 原生代注）。
  - `ov-ticker` / `#ovActionTicker` 提醒栏的 DOM、JS 与全部残留 CSS 样式已彻底清理并接入 `agentskit-audit.test.mjs` 守卫。
  - 离屏签到队列全链路门控（`WEB_ACT_JS_MAX = 4`、`dryProbeCheckinPage` / `tryReadRenderedDomBalance` 锁序对齐、只读/未注入槽位 `offscreenCancel` 主动释放）已合入。
- **保留与待拍板项**：
  - `design-final.html` 为构建产物（打包链与 `prebuild-verify.sh` 由 `scripts/build-web.py` 校验/组装）。
  - 三层 CSS 覆盖拍平（04+05+06）与双动效引擎（YouthMotion `16+05` / DemoMotion `18+06`）择一退役：涉及大量视觉与测试基线，待真机手感定版后专项处理。
  - `web/src/core/` TS 影子实现继续保留作为 CI `npm run typecheck` / `build:core` 门禁。
  - 网关三 handler 骨架不抽（防双扣语义不同）；工作区 FS 本地 Java 兜底保留（SAF 分支必需）；Main/Login 内嵌 JS 同源段未抽（登录态敏感）。

## Wave 4–6 架构深化收官补充（ADR-007 ~ ADR-011）
- `CheckinPageEngine`、`NetSafetyKit`、`OffscreenWebExecutor`、单一语义 Token 真源、三大深模块接管、`ClientProfiles` 单一真源与 Rust 网关 10 文件高内聚结构已全部落地。

## Wave 7 流畅度深度优化与测通真用根治（ADR-012）
- 逐模型探针快照与 Gemini 双向互译 + `SurfaceRenderPolicy` / `CredSnapshotCache` / `IncrementalListPatcher`。

## Wave 8 UI 架构收敛（ADR-013）
- 7 档语义 Z-Index 标尺（修复飘字/粒子越过应用锁）、三端色板同源、静态光学银镜全站贯通与三色板联动。
