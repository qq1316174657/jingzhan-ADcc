<div align="center">
  <img src="./icon-plan-a-512.png" width="110" height="110" alt="镜站 Logo" />
  <h1>镜站 (Mirror Station)</h1>
  <p><strong>集多中转站管理、本地 Rust 网关与 AI Agent 工作台于一体的 Android 混合架构客户端</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Version-v4.1.13-blue?style=flat-square" alt="Version" />
    <img src="https://img.shields.io/badge/Core-Rust%20%2B%20JNI-orange?style=flat-square&logo=rust" alt="Rust Core" />
    <img src="https://img.shields.io/badge/Platform-Android-3DDC84?style=flat-square&logo=android" alt="Android" />
    <img src="https://img.shields.io/badge/Frontend-Vite%20%2B%20TypeScript-646CFF?style=flat-square&logo=vite" alt="Vite" />
    <a href="./README_EN.md"><img src="https://img.shields.io/badge/Docs-English-lightgrey?style=flat-square" alt="English README" /></a>
  </p>
</div>

---

## 简介

**镜站** 是一款面向 API 中转站/镜像站重度用户与 AI 工作流使用者的 Android 客户端。项目采用 **Rust Core + Android Native + Modern Web** 三层混合架构，将多站点运维自动化、本地 API 网关转发，以及具备工具调用和持续任务循环能力的 AI 工作台深度整合在移动端中。

---

## 核心特性

### 1. 多站管理与全自动运维
- **多站适配与账号管理**：统一管理多个中转站/镜像站账号、额度、模型列表与状态刷新。
- **自动签到与续登引擎**：内置签到引擎与每日任务调度，支持登录态自动维护与重登恢复。
- **连通性探测**：支持站点与接口的连通性检查及可用性诊断。
- **双层后台调度**：结合 Rust 后台引擎（`bg_engine`）与 Android `JobScheduler` / `AlarmManager`，保障定时任务稳定执行。

### 2. 本地 Rust 网关（Local Gateway）
- **端侧高性能内核**：基于 Rust 实现 HTTP/SSE 流式传输、多协议适配与本地网关服务，通过 JNI 与 Android 原生层直接通信。
- **安全与云端同步**：内置加密与安全校验模块，支持 **WebDAV 云同步** 与 **ZIP 归档备份/恢复**。

### 3. AI 工作台与 Agent 引擎
- **对话沙盒与工作区**：集成代码/预览沙盒（Sandbox）与原生文件工作区（Workspace），支持多文件读写与本地搜索。
- **连接器与工具执行器**：支持外部连接器接入与多工具调度执行。
- **持续任务循环（Continuous Loop）**：搭配 Android 前台服务（`ContinuousTaskService`），支持多步骤长程任务的持续自主运行。
- **Canvas 画布、模型 PK 与语音**：内置可视化画布、多模型对比评测（PK）及语音交互能力。

### 4. Android 原生体验与液态玻璃 UI
- **桌面小组件与快捷方式**：提供原生桌面 Widget（完整适配浅色/深色模式及 Android 12+ 动态圆角规范）与 App Shortcuts。
- **应用内更新**：内置 APK 更新分发通道，升级更便捷。
- **现代视觉与动效**：采用 **Liquid Glass 液态玻璃质感**、**OKLCH 动态色彩系统**、**Youth Motion 动效引擎** 及 iOS 风格页面转场动画。

---

## 技术架构

详细设计文档可参阅 [`RUST_WEB_ARCH.md`](./RUST_WEB_ARCH.md)、[`PRODUCT.md`](./PRODUCT.md) 与 [`DESIGN.md`](./DESIGN.md)。

```text
┌─────────────────────────────────────────────────────────┐
│                Web UI Layer (web/)                      │
│  Vite + TypeScript · Liquid Glass · OKLCH · 18 Modules  │
├─────────────────────────────────────────────────────────┤
│           Android Native Layer (native-patch/)          │
│  MainActivity · LoginActivity · WorkspaceKit · SQLite   │
│  App Widget · JobService · ContinuousTaskService · APK  │
├───────────────────────── JNI ───────────────────────────┤
│               Rust Core Layer (rust-core/)              │
│  gateway · bg_engine · http/sse · protocol · search     │
│  workspace · webdav · crypto/security · zip_ops         │
└─────────────────────────────────────────────────────────┘
```

---

## 目录结构

```text
.
├── rust-core/             # Rust 核心库（本地网关、HTTP/SSE、协议、后台引擎、WebDAV、加解密、JNI 桥接）
├── native-patch/          # Android 原生源码与资源（Activity、数据库、桌面小组件、后台服务、更新模块）
├── web/                   # 前端源码（Vite + TS 核心桥接、18 个功能模块、Liquid Glass 与动效样式）
├── scripts/               # Web 构建脚本（build-web.py）与 UI 质量审计脚本（impeccable-ui-audit.py）
├── .github/workflows/     # GitHub Actions 自动化构建工作流（build-rust-web-apk.yml）
├── build-rust-web-apk.sh  # Rust Core + Web 一体化 APK 构建脚本
├── build-native-apk.sh    # 原生层 APK 构建脚本
├── RUST_WEB_ARCH.md       # Rust + Web 混合架构说明
├── PRODUCT.md             # 产品规划与功能说明
└── DESIGN.md              # 视觉与交互设计规范
```

---

## 下载

前往 [Releases](../../releases) 下载最新的 `jingzhan-v<版本号>-rust-web-mobile.apk` 安装就行，后续在 App 里检查更新覆盖升级。

---

## 构建与开发

### 方式一：GitHub Actions 自动构建（推荐）
仓库已配置 `.github/workflows/build-rust-web-apk.yml`，推送代码或手动触发 Workflow 即可自动编译 Rust 核心、打包前端资源并输出 APK。

### 方式二：本地构建
> 请先确保本地已安装 Android SDK/NDK、Rust 工具链（含 Android target）、Node.js 与 Python 3。

```bash
# 1. 安装前端依赖并构建 Web 资源
cd web && npm install && cd ..
python3 scripts/build-web.py

# 2. 编译 Rust 核心并打包完整 APK
bash build-rust-web-apk.sh
```

> 提示：若仅调试原生补丁层，可使用 `bash build-native-apk.sh`；提交 UI 改动前可运行 `python3 scripts/impeccable-ui-audit.py` 进行视觉与规范检查。

---

## 文档导航

- [产品说明 (`PRODUCT.md`)](./PRODUCT.md)
- [设计规范 (`DESIGN.md`)](./DESIGN.md)
- [Rust + Web 架构说明 (`RUST_WEB_ARCH.md`)](./RUST_WEB_ARCH.md)
- [English Documentation (`README_EN.md`)](./README_EN.md)

## 开源协议

本项目采用 [MIT 协议](./LICENSE) 开源。