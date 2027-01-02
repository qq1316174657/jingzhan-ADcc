# ADR-005：MainActivity 四委托拆分与 42 个退役高危桥接下线

- **状态**：已采纳（Wave 2 落地）
- **背景**：AI 助手一级 Tab 已退役，但 `MainActivity.java` 仍通过 WebView `@JavascriptInterface` 暴露 `shellRun`、`sandboxRunJs`、`sandboxRunPy`、`openNativePreview`、`wsWriteFile`、`wsDeleteFile`、`netWebSearch` 等 42 个零调用高危接口；同时 12,617 行的 `MainActivity` 混杂了加密库、网关、会话、备份等核心逻辑。
- **决策**：
  1. 彻底下线 56 个零调用的退役 AI 助手/工作区/代码沙箱/语音草稿原生桥接（同步从 `MainActivity.java`、`BridgeRegistry.java`、`muse-bridge.d.ts` 移除），显著收敛 WebView 暴露面。
  2. 严格保留 `WorkspaceKit.java` 中仍被非聊天链路依赖的 SSRF 校验方法与旧用户 SQLite 迁移读取接口（`listAllWorkspaceArchivesForMigration` / `listChatDraftsJson`），保障老版本覆盖升级零丢数据。
  3. 抽离 4 个包内无状态委托类：`VaultDelegate`、`GatewayDelegate`、`WebLoginDelegate`、`SyncBackupDelegate`，保持 `MuseBridge` 对外签名与全部锁守卫检查零破坏。
