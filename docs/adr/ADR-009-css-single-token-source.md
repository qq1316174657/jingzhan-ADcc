# ADR-009：单一语义 Token 真源与全版本 WebView 兼容样式收敛（ADR-001 收官）

- **状态**：已采纳（Wave 5 落地，收官 ADR-001）
- **决策**：保留 `01`–`09` 文件名与确定性加载顺序，不使用有老版 Android WebView 白屏风险的 `@layer`；将 `01-base-layout.css` 确立为唯一默认日/夜语义色板真源，清除 `04-liquid-glass.css` 中 4 组历史重复默认语义色板覆盖及 `09-unified-refresh.css` 中重复基础色板声明。
