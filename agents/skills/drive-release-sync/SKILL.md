---
name: drive-release-sync
description: 【Drive 同步已停用，2026-12-25 用户明确先不用上传，恢复须用户下令】管理 镜站 工程包的 SQLite (MirrorDbHelper.java) 与文件下载/备份恢复原子安全校验；Drive 同步发布停用期间不得执行。
---

# Drive 发布同步与数据安全规范

完成工程包修改、验证并准备发布时，严格执行以下流程：

## 1. Google Drive 同步（已停用，2026-12-25 用户明确先不用上传到 Drive）
1. 在 `build-and-verify` 全部检查通过（Web 构建、UI 审计、Rust 单测、`.so` 重建与 ZIP CRC 校验）后，停用期间不得上传；恢复须用户明确下令，届时先向用户确认，确认后才将更新后的源码工程 `.zip` 包上传至 Google Drive 目标文件夹 **`镜站`**（Folder ID 通过本地环境变量 `DRIVE_RELEASE_FOLDER_ID` 配置，禁止硬编码进仓库）；未获确认不得自动上传。
2. 上传前确认压缩包命名清晰、结构平铺无嵌套，且不包含任何密钥、密码、私人令牌或无关临时文件。
3. 若本次同时产出增量补丁包，需确保其与完整工程包版本一致，避免混用旧包或 `.idsig`。

## 2. SQLite 与存储数据安全检查
1. 审查 `MirrorDbHelper.java` 写入逻辑：统一采用 **`UPDATE` 后 `INSERT`** 模式，严禁使用 `CONFLICT_REPLACE` 覆盖整行导致关联字段丢失。
2. 数据库备份与恢复必须先在临时 DB 文件中完成完整性校验，校验通过后再执行原子替换（atomic swap）。
3. 启用只读降级拦截，防止数据库版本回退或异常状态损坏现有用户数据。
4. `rust-core/src/http.rs` 中的文件下载必须先写入临时文件，校验完整后原子重命名为目标文件。
5. 统一数据库桥接回调 `__museDbResult`，确保前端能准确感知原生读写成功或失败状态。
