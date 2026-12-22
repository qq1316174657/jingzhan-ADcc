# 镜站（v4.1.15）移动端 Rust + Web + SQLite 全栈架构说明（Phase 8 终极全量收官版）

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
   - 4 层样式 + 16 个业务模块 + `web/src/core/` 9 个严格 TypeScript 模块（含 `db.ts`、`runtime.ts`）+ 完整覆盖 30+ 运行时字段的 `models.d.ts` + Vite `--mode core` 构建，CI 自动执行 `cargo test --locked`、`npm run typecheck`、`npm run build:core` 与双 ABI APK 签名发布。

## 二、测试与编译命令

```bash
cargo test --locked --manifest-path rust-core/Cargo.toml
chmod +x build-rust-web-apk.sh build-native-apk.sh scripts/build-web.py scripts/impeccable-ui-audit.py
RUST_ABIS="arm64-v8a armeabi-v7a" ./build-rust-web-apk.sh
```

## 三、精简未做项（2026-12-22 阶段2标注，待用户拍板）

- `design-final.html` 为构建产物，不入仓：打包链（build-rust-web-apk.sh / build-native-apk.sh / prebuild）均先由 `scripts/build-web.py` 从 `web/src` 生成；浏览器预览先跑一次该脚本。
- 三层 CSS 覆盖拍平（04+05+06）：级联顺序即视觉定版，需逐页真机回归，未做。
- 双动效引擎退役（YouthMotion 16+05 / DemoMotion 18+06）：真机手感定版后再退役一套，未做。
- ov-ticker 提醒栏被 06 层 `display:none` 整功能关闭，样式与 JS 更新保留；是否永久删除待拍板。
- core TS 影子实现保留作 typecheck 门禁（见 `web/src/core/index.ts` 注释），去留待拍板。
- 后台签到 Rust bg_engine 未接线：与 Java 版不等价（缺 token 刷新/凭据回写、visit 型假已签风险等，详见 `MirrorNativeKit.bgSyncAccountViaRust` 注释），补齐对等后才可切换并删 Java 旧实现。
- 网关三 handler 骨架不抽：防双扣语义不同；工作区 FS 本地 Java 兜底保留（Rust 库加载失败时可用，SAF 分支必需）；Main/Login 内嵌 JS 同源段未抽（登录态敏感，收益约 53 行）。
