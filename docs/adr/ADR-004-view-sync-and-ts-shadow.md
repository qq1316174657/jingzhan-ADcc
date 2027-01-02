# ADR-004：ViewSyncDispatcher 视图调度与 TS 影子层定位

- **状态**：已采纳（Wave 1 落地）
- **背景**：11 个业务模块共 174 处直接调用 `syncOverviewInPlace` / `syncToolsBodyInPlace` / `syncDetailInPlace`；同时 `web/src/core/*.ts` 仅作为 CI 类型检查影子层存在。
- **决策**：
  1. 新增 `web/src/modules/01c-view-sync.js`（`window.ViewSync`），提供微任务合帧去重、动效期避让与按领域派发，保留旧同步函数作为薄兼容入口。
  2. 明确保留 `web/src/core/*.ts` 作为 CI `npm run typecheck` / `build:core` 契约门禁，不打入 APK。
  3. 配套纯 Node 行为单测 `web/test/view-sync-dispatcher.test.mjs`。
