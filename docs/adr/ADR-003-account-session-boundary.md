# ADR-003：多账号会话锁与凭据边界收口（AccountSessionBoundary）

- **状态**：已采纳（Wave 1 落地）
- **背景**：`withOriginWebLock`、Cookie 槽切换、WebStorage 写回、`_slotGen` 代次校验与回滚散落于 `01`/`03`/`04`/`06`/`07` 五大模块，历史上引发取消重登死锁与迟到回调覆盖新 Token 等高危缺陷。
- **决策**：
  1. 新增深模块 `web/src/modules/01b-session-boundary.js`（`window.AccountSessionBoundary`），统一封装可重入同源锁、双回执切槽、`_slotGen` 代次 CAS、凭据读写与失败自动回滚。
  2. 严格执行 Fail-Closed 策略：切槽或 WebStorage 写回失败立即中止并保留待恢复态，绝不带着不确定会话继续签到或刷新。
  3. 配套纯 Node 行为单测 `web/test/session-boundary.test.mjs`。
