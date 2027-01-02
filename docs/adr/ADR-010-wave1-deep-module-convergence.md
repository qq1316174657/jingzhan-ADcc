# ADR-010：Wave 1 三大深模块底层接管与统一合帧收敛

- **状态**：已采纳（Wave 5 落地，收官 ADR-002 / ADR-003 / ADR-004）
- **决策**：`withOriginWebLock` / `_slotGen` 底层全面委托 `AccountSessionBoundary`，后台非强制 `syncOverviewInPlace` 与延迟排空收敛至 `ViewSync`，`MirrorMotionCore` 正式收编 `MirrorUpdates` 数字滚动与列表重排原语。
