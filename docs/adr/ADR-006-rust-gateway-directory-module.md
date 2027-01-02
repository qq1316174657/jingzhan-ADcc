# ADR-006：Rust 聚合网关 `gateway.rs` 目录模块化拆分

- **状态**：已采纳（Wave 3 落地）
- **背景**：`rust-core/src/gateway.rs` 膨胀至 11,036 行（311 函数 / 34 结构体），将 HTTP 有界帧解析、客户端预算 RAII、路由策略、协议互译、4 代理 Handler、LAN 自签 TLS、JNI 导出及 1,828 行单测全部混排于单文件。
- **决策**：
  1. 将 `rust-core/src/gateway.rs` 转为 Rust 目录模块 `rust-core/src/gateway/`（8 个高内聚文件：`mod.rs`、`budget.rs`、`http_framing.rs`、`router.rs`、`translate.rs`、`handlers.rs`、`tls.rs`、`tests.rs`）。
  2. 严格遵守既有约束「网关三 handler 骨架不合并（防双扣语义不同）」，4 个代理 handler 完整保留于 `handlers.rs` 零逻辑变更。
  3. 采用 `mod.rs` 顶层 `include!(...)` 组织，保证 100% 同一模块命名空间与零 JNI/ABI/可见性漂移；`tests.rs` 首行保留 `#[cfg(test)]` 与生产零 `unwrap/expect` 门禁兼容。
  4. 抽离共享测试工具 `web/test/_rust-gateway-src.mjs` 统一升级全部 12 份读取网关源码的测试；由于 `rust-core/src/` 变更，交付包须经 GitHub Actions (`SKIP_RUST_BUILD=0`) 跑通 `cargo test --locked` 并原子重建 `libmirror_core.so`。
