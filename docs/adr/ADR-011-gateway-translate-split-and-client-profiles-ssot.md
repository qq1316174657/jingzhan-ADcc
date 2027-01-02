# ADR-011：客户端档案单一真源（ClientProfiles）与 Rust 网关 `translate.rs` 三轴拆分

- **状态**：已采纳（Wave 6 收官落地，延续 ADR-006）
- **决策**：新建 `web/src/client-profiles.json` 为官方客户端 UA 单一真源（`scripts/build-web.py` 同步与验证）；将 `rust-core/src/gateway/translate.rs` 按变更轴拆分为 `translate.rs`、`session_fold.rs` 与 `error_policy.rs`，由 `gateway/mod.rs` 统一 `include!()`。
