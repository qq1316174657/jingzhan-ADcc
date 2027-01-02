# ADR-013：语义 Z-Index 标尺、单一光学银镜 Token 真源与三端色板同源

- **状态**：已采纳（Wave 8 落地）
- **决策**：
  1. **7 档语义 Z-Index 标尺**：在 `01-base-layout.css` 建立 `--z-base(1) / --z-dock(45) / --z-page(60) / --z-sheet(120) / --z-confirm(220) / --z-toast(260) / --z-fx(280) / --z-lock(400)`；将 `05-youth-motion.css` 与 `06-demo-motion.css` 中越界的 `9990/9991/9995` 收口至 `--z-fx(280)`，`#appLockMask` 锁定 `--z-lock(400)`，杜绝锁屏瞬间飘字/粒子越界透出。
  2. **三端色板同源**：以 `01-base-layout.css` 日间光学银镜色板（`#141923 / #647082 / #4C5667 / #0F766E`）为唯一真源，同步对齐 `native-patch/res/values/colors.xml` 与 `DESIGN.md`；将 `--mirror-*` 基础 Token 提升至 `01-base-layout.css`，消除 `09-unified-refresh.css` 重复声明。
  3. **全站静默光学银镜与三色板联动**：在不改变整局观感与布局、零新增实时 `backdrop-filter` 的前提下，将静态光学银镜表面贯通至详情页、工具页与 `.sheet2`/`.pop-card` 弹层，并补齐 `viridian`（青翠）与 `crimson`（绯红）色板联动。
