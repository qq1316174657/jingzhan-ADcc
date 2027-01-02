# ADR-007：内嵌签到引擎单一真源（CheckinPageEngine）与区域校验收口

- **状态**：已采纳（Wave 4 落地）
- **决策**：抽离共享纯 JS 核心至 `web/src/native/checkin-page-core.js`（11 区块）+ `checkin-autock-entry.js` / `checkin-act-entry.js`，由 `scripts/build-web.py --verify` 强制双端同步零漂移；Java 侧区域校验统一委托 `BgPageExecLogic.cleanRegion`。
