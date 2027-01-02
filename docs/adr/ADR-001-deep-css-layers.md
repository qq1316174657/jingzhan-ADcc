# ADR-001：样式层清理与液态玻璃单一 Token 真源

- **状态**：已采纳（Wave 1 实施第一阶段）
- **背景**：前端样式曾叠至 `01`–`09` 九层（1,674 个 `!important`），且 `03-workstation-chat.css` 残留已退役 AI 助手的纯聊天死样式。
- **决策**：
  1. 保留日间纯净浅色 × 夜间 OLED 纯黑双主题、`cobalt / viridian / crimson` 三套色板、三档密度与完整液态玻璃特效。
  2. Wave 1 率先剔除 `03-workstation-chat.css` 中无引用的纯聊天死样式块（保留 137+ 个仍在使用的非聊天选择器），以 `09-unified-refresh.css` 作为液态玻璃 Token 真源；后续待旧静态测试迁移完毕后彻底拍平为 `tokens / layout / components / motion` 4 层。
