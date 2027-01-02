# ADR-002：收敛重叠动效为 MirrorMotionCore

- **状态**：已采纳（Wave 1 落地）
- **背景**：`YouthMotion`、`DemoMotion`、`MirrorSpringFold`、`MirrorJelly` 4 套机制共存，且废弃的 `#chatInput` 眼神监听与已隐藏的 `#jzBubbles` 30fps 粒子循环仍在空转。
- **决策**：
  1. 新增 `web/src/modules/18b-motion-core.js` 暴露统一深模块 `window.MirrorMotionCore`，提供 `fold / slidePill / countNumber / press / burst / cancelAll` 原语。
  2. 停用 `#chatInput` 眼神全局监听与 `#jzBubbles` 30fps 渲染循环（保留空 `#jzBubbles` 节点兼容现有回归脚本）。
  3. 保留 `MirrorSpringFold` / `YouthMotion` / `MirrorJelly` 全局别名确保零破坏。
