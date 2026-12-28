---
name: ui-and-motion
description: 指导 镜站 前端界面视觉、分组与平铺总览、今日消耗卡片、stringers v5 详情页一致性、账本柱状图、Flex 截断修复与无闪烁 GPU 合成动效规范。
---

# UI 设计与动效规范

编写或审计 `web/src/styles/` 与 `web/src/modules/` 的界面与动画时，严格遵守以下标准：

## 1. 视觉方向与总览布局
1. 坚持“新颖、青春”的视觉风格，拒绝泛化的纯白/米色极简模板。
2. 总览页支持 **分组 ⇄ 平铺** 切换：优先自定义分组，无自定义时按**家族分组**（New API / Sub2API / VoAPI / Veloera / One Hub / 官方直连 / 付费中转 / 本地引擎等，见 `stationGroupInfo`/`stationFamilyBadgeText`）。`付费中转`只是家族标签之一，付费/公益是站点 kind pill（付费站/公益站），不是分组标签——此为用户已定 UI 行为，保留家族分组实现，不改回付费/公益二分分组。
3. 使用 **`今日消耗`** 卡片（配动态进度条）替代原有`异常状态`；分类背景采用半透明/毛玻璃质感，避免生硬的纯白底块。
4. 保持界面简洁：不保留冗余右上角数字、不恢复 `#ovActionTicker` 提醒条、不在站点名称下方叠加多余进度条。

## 2. 详情页、设置与数据展示
1. 对齐 `stringers v5` 详情页布局与结构，同时严格保留 镜站 自身配色方案，进入详情页使用 `0.5x` 速率平滑过渡。
2. 自定义请求头统一收纳在 **`更多设置`** 下，保持按钮位置与现有界面风格一致。
3. 模型连通性徽章必须诚实反映实测结果，严禁将未测试模型标记为可达。
4. 签到账本柱状图与消费账本 `renderSpendLedger` 保持视觉与动效风格完全一致。
5. 修复所有 Flex 容器文本截断隐患：对 `display: flex / inline-flex` 内的省略文本正确设置 `min-width: 0`、`overflow: hidden`、`text-overflow: ellipsis` 与 `white-space: nowrap`。

## 3. 无闪烁 GPU 合成动效
1. 仅使用 `transform` 与 `opacity` 实现动画，采用平滑阻尼曲线 `cubic-bezier(0.22, 1, 0.36, 1)`，杜绝过度回弹与掉帧。
2. 严禁使用 `transition: all`、`backdrop-filter` 动画、`box-shadow` 动画、闪烁色块以及静止状态下的进度条循环动画。
3. 列表入场动画仅在首次挂载或单个新增项时触发，禁止因全量 DOM 重绘反复触发动画。
4. 优化点击/按压反馈，移除全页面生硬的矩形 `.pressing` 高亮框，确保下拉刷新弹窗与交互过渡顺滑无闪烁。
