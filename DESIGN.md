# DESIGN.md — 镜站（MirrorStation）视觉设计系统规范

## 1. 品牌视觉语言
- **信息架构**：三 Tab 横滑轨道（`站点` ↔ `助手` ↔ `工具`）+ 单实例视差 Push 详情层 + 黄金视线区悬浮弹层与液态玻璃底栏。
- **设计原则**：高信息密度但不拥挤（首行基线对齐、单层柔和卡片、1px 发丝线分隔）、数字一律等宽对齐（`tabular-nums`）、严格遵循 WCAG 2.1 AA 对比度与 ≥44dp 触控热区。

## 2. 双主题语义色板（WebView ↔ Android 原生同源）

| 语义 Token | 别名 | 日间模式（晴昼靛蓝 × 暖橙） | 夜间模式（极光薄荷青 × 柔粉） | Android 资源键 |
| :--- | :--- | :--- | :--- | :--- |
| 页面底色 | `--bg` | `#f7f8fc` | `#0b0e14` | `widget_bg.xml` |
| 次级底色 | `--bg-sub` | `#eef0f8` | `#131823` | — |
| 卡片底色 | `--card` | `#ffffff` | `#171d2b` | `widget_card_bg.xml` |
| 主文字 | `--ink` | `#181a2a` | `#f2f6ff` | `w_ink` |
| 次文字 | `--sub` | `#5e647b` | `#9aa6c0` | `w_sub` |
| 弱文字（≥4.6:1） | `--dim` | `#525972` | `#8896b8` | `w_dim` |
| 主强调色 | `--accent` / `--blue` | `#4338ca` | `#00e5b0` | `w_accent` |
| 主强调前景 | `--on-accent` | `#ffffff` | `#071a15` | `w_on_accent` |
| 次强调色 | `--accent2` | `#c2410c` | `#e879a6` | — |
| 成功 / 正常 | `--green` | `#047857` | `#4ade80` | `w_green` |
| 警示 / 待签 | `--amber` | `#b45309` | `#ffb84d` | `w_amber` |
| 危险 / 异常 | `--red` | `#be123c` | `#ff5e7e` | `w_red` |

### 关键对比度约束
- 日间 `.dock-btn.warn`：`#9a3412` 底配 `#ffffff` 字（7.5:1）。
- 夜间 `.dock-btn.warn`：`#ffb84d` 底配 `#1f1400` 字（11.4:1），严禁回归 `#e88900` 配白字。
- 夜间 `#toast` 信息态统一使用极光青系渐变（`#0f766e` → `#0d9488`），避免违和蓝紫渐变。

## 3. 排版与字阶
- **系统字体栈**：`-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", sans-serif`；数值/延迟/密钥强制 `var(--mono)` + `font-variant-numeric: tabular-nums`。
- **可读字号硬下限**：全站任何可读标签、徽章、次级计数均不得小于 `0.6875rem`（11px）。
- **宽屏中轴对齐**：视口 `>= 480px` 时，主内容区与助手顶底栏统一居中约束 `max-width: 34rem`。

## 4. 动效架构（CSS `linear()` + `MirrorMotion` 混合物理引擎）
- **GPU 合成层铁律**：所有高频动效只驱动 `transform` 与 `opacity`；滑切页与滚动期暂停呼吸动画并卸载 `#liquidGlassLens` SVG 折射滤镜。
- **职责分工**：
  - **状态型确定过渡**（按钮按压、开关、弹窗开合、Toast）：保留零开销原生 CSS `linear()` 45 点物理弹簧曲线。
  - **速度继承手势与动态布局**（拖拽排序 FLIP、橡皮筋回弹、置顶/排序换位、列表/弹窗交错入场）：交由 `MirrorMotion` 驱动（CI 构建期自动树摇内联 `motiondivision/motion` 的 `animate` / `spring` / `stagger`，无打包环境自动回退至内置 RK4 阻尼谐振子 WAAPI 求解器）。
- **零强制回流**：拖拽排序、排序换位与列表错落入场严禁使用 `void el.offsetHeight` / `void el.offsetWidth` 同步强排。
