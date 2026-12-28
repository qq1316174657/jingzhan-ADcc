---
name: build-and-verify
description: 构建、测试、审计与打包 镜站 (com.adcc.relaypreview) Android 工程的标准化验证流程，涵盖 Web 构建、UI 审计、Rust 单测、原子 .so 重建及 ZIP 完整性检查。
---

# 构建与验证流程

执行任何构建、修复验收或打包发布前，按以下顺序逐项完成：

## 1. Web 构建与 UI 审计
1. 运行 `python3 scripts/build-web.py --verify`，确认 `web/src/styles/` 与 `web/src/modules/` 编译产物与源状态一致。
2. 运行 `python3 scripts/impeccable-ui-audit.py`，修复报告中的全部样式、布局与一致性问题。
3. 禁止用过期的本地文件覆盖已同步的 `design-final.html`。

## 2. Rust 核心测试与 `.so` 原子重建
1. 在 `rust-core/` 目录执行 `cargo test`，确保网关、HTTP 解析与后台引擎单测全部通过。
2. 只要 `rust-core/` 有任何代码或依赖变更，必须执行全链路暂存式原子重建 `libmirror_core.so`：先编译至临时目录，校验产物完整后再原子替换目标 `.so` 并更新 `.rust-build-stamp`。
3. 严禁复用陈旧或版本不匹配的 `.so` 文件直接打包。

## 3. 工程包打包与校验
1. 确保打包内容平铺在压缩包根目录，禁止出现多余嵌套文件夹，禁止混入旧版本包或 `.idsig` 文件。
2. 保持同版本号覆盖升级策略与既有签名证书，禁止擅自更换签名导致覆盖安装失败与用户数据丢失。
3. 对输出的 `.zip` 包执行语法与 CRC 校验：
   - `python3 -m zipfile -t <package.zip>`
   - 检查所有变更过的 `.py` / `.js` 脚本语法无误。
4. 遇到 GitHub 云端或本地构建报错时，先完整收集并回传构建日志，禁止为绕过编译失败盲目篡改源码。
5. 全部命令验证通过后再标记任务完成，不得仅凭源码修改宣称问题已修复。
