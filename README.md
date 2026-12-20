<div align="center">
  <img src="icon-plan-a-512.png" width="108" height="108" alt="镜站 MirrorStation Logo" />
  <h1>镜站 · MirrorStation</h1>
  <p><strong>一站式 AI API 中转站聚合管理 · 自动签到账本 · 桌面小组件 · 移动 AI 工作站</strong></p>
  <p><strong>简体中文</strong> | <a href="README_EN.md">English</a></p>

  <p>
    <img src="https://img.shields.io/badge/Version-v4.1.12-4338ca?style=flat-square" alt="Version" />
    <img src="https://img.shields.io/badge/Platform-Android%207.0%2B%20(API%2024--34)-10b981?style=flat-square" alt="Android" />
    <img src="https://img.shields.io/badge/Build-Zero%20Gradle%20%7C%20Native%20aapt2%20%2B%20d8-2563eb?style=flat-square" alt="Build" />
    <img src="https://img.shields.io/badge/Security-Android%20Keystore%20AES--256--GCM-f59e0b?style=flat-square" alt="Security" />
  </p>
</div>

---

## ✨ 项目简介

**镜站（MirrorStation）** 是一款专为 Android 设计的轻量级、高安全性的 AI API 中转站聚合管理工具与移动 AI 工作站。

无需电脑或外部依赖，即可在手机上统一监控多家 New API / Veloera / Sub2API / VoAPI 及通用中转站的余额、连通性与可用模型；支持全链路后台静默签到、收益趋势记账、多账号 Cookie 硬件级隔离、桌面小组件实时刷新，并内置跨站聚合 AI 助手与本地代码工作区。

---

## 🚀 核心功能

### 1. 中转站聚合监控与多账号隔离
* **多站型兼容**：支持常规令牌、仅密钥、网页登录等多种接入方式，内置登录窗支持 Cloudflare Turnstile、GitHub / LinuxDo / Google OAuth 及 Telegram 授权登录。
* **同站多账号隔离**：每个账号拥有独立的隔离 Cookie 与 LocalStorage 快照，自由切换主号/小号，杜绝串号与覆盖。
* **站点主页备注栏**：详情页余额卡片下方自带备注栏与快捷标签（`+赠送`、`+充值`、`+活动`、`+公益`、`+限速`），首页站点列表直观呈现。
* **单站网络与请求头定制**：支持为单个站点独立配置自定义请求头（JSON）与网络代理分流（跟随系统 / 直连 / HTTP / SOCKS5）。

### 2. 全链路智能签到与收益账本
* **单站签到硬开关**：不需要签到的站点可在详情页、自定义签到中心、编辑表单或整理模式一键关闭，彻底跳过批量签到、触发检测、后台定时与小组件统计，杜绝误报异常。
* **可视化定位与自动学习**：支持在站内网页直接点选签到按钮、录制最多 4 步多级菜单路径与屏幕/语义锚点，并自动学习直调签到接口；兼容重登型、首登/访问即领型与安全验证型签到。
* **签到收益账本与趋势图**：每次签到进账自动记账，提供近 7 天 / 30 天动态柱状趋势图（支持点按单柱查看当日明细）。

### 3. 批量运维工具与客户端导出
* **一键批量运维**：支持全站批量签到、连通性检测、节点测速明细、一键拉取与逐模型验证、掉线账号自动填表重登，以及网页内自动捕获/批量提取 API 密钥。
* **一键导出客户端配置**：直接生成当前站点的 **Claude Code**、**Codex CLI**、**curl 测试** 与 **通用 JSON** 配置，一键复制即用。

### 4. 原生后台调度与桌面小组件
* **划掉后台也能运行**：基于 Android 原生 `JobScheduler` 与 `AlarmManager` 定时执行每日自动签到与每 30 分钟静默刷新，支持通知栏结果汇总、掉线提醒与低余额预警。
* **自适应桌面小组件**：支持随尺寸自适应展示 2–6 家站点状态、总余额、今日已签进度与异常标签，桌面一键触发刷新与签到。

### 5. 内置跨站 AI 助手与移动工作站
* **跨站模型聚合与路由**：聚合所有已配置密钥的中转站模型，支持智能自动选模（省钱优先 / 均衡推荐 / 旗舰质量）、备用链自动故障转移、双模型 PK 对比与 AI 画图/手绘标注画板。
* **零密钥联网与全格式附件**：开箱即用内置联网搜索（支持可选 Tavily 加速）、网页正文阅读与搜图；原生解析图片（含超长截图自动切片）、PDF、Word (`.docx`)、Excel (`.xlsx`)、PPT (`.pptx`)、ZIP 及任意二进制文件。
* **独立存档工作区与持续模式**：支持创建多工作区彻底隔离会话与跨会话记忆，支持手机目录挂载（SAF）、ZIP 工程导入导出、GitHub / Gitee / GitLab / Gitea 连接器、修改前自动快照一键撤回、内置运行沙盒、原生前台保活持续推理，以及进阶 Shell（自动注入 Termux PATH）与可选 Root 能力。

### 6. 隐私安全、备份与个性化体验
* **硬件级加密**：API 密钥、登录凭据与敏感会话均通过 Android Keystore（`AES-256-GCM`）加密落盘；支持指纹/面容应用锁（启动锁定 / 敏感操作锁定）。
* **加密备份与 WebDAV 云同步**：支持本地导出与 WebDAV 自动同步，采用 `PBKDF2-SHA256 + AES-256-GCM` 口令加密，换机免重登。
* **自适应交互与外观**：日间 / 夜间 / 跟随系统主题、三档物理动效（超Q弹 / Q弹 / 省电关闭）、触感震动反馈、页面 DPI 与字号实时调节，以及内置全量脱敏诊断日志与 GitHub Release 应用内校验覆盖升级。

---

## 🛠️ 技术架构

本项目采用**零 Gradle、零 AndroidX 第三方重依赖**的纯原生 Android SDK + WebView 混合架构，包体精简、编译极速：

| 目录 / 文件 | 说明 |
| :--- | :--- |
| `design-final.html` | 单文件前端应用（UI、状态管理、动效系统、运维逻辑与 AI 助手工作台） |
| `native-patch/src/.../MainActivity.java` | 主宿主、JS-Native 桥接、多账号 Cookie 隔离、应用锁与更新安装 |
| `native-patch/src/.../LoginActivity.java` | 站内登录、可视化选按钮、自动签到执行与密钥捕获 WebView |
| `native-patch/src/.../MirrorNativeKit.java` | Keystore 加密库、WebDAV 同步、代理路由、后台同步调度与脱敏日志 |
| `native-patch/src/.../WorkspaceKit.java` | 真流式 SSE、联网搜图、办公文档解析、工作区文件/快照、Git 连接器与 Shell |
| `native-patch/src/.../MirrorWidgetProvider.java` | Android 原生桌面小组件渲染与快捷事件处理 |
| `native-patch/src/.../ContinuousTaskService.java` | 持续自主任务前台保活服务与通知栏暂停/停止控制 |
| `build-native-apk.sh` | 原生命令行编译脚本（`aapt2` + `javac` + `d8` + `zipalign` + `apksigner`） |
| `rust-core/` | Rust 核心（HTTP/SSE、加密、SQLite 数据层），编成 libmirror_core.so |
| `web/` | 模块化前端源码，构建生成 design-final.html |
| `build-rust-web-apk.sh` / `.github/workflows/build-rust-web-apk.yml` | Rust+Web 版打包脚本与自动构建流水线 |
| `.github/workflows/build-apk.yml` | GitHub Actions 自动构建、签名与 Release 发布工作流 |

---

## 📦 构建与安装

### 方式一：下载已编译 APK（推荐）
前往本仓库的 **[Releases](../../releases)** 页面，下载最新的 `jingzhan-v<版本号>-rust-web-mobile.apk` 安装即可；后续可直接在 App 内「工具 → 检查更新」自动校验 SHA-256 与签名后覆盖升级。

### 方式二：GitHub Actions 自动构建
1. Fork 本仓库。
2. 在仓库 `Settings → Secrets and variables → Actions` 配置自己的签名 Secrets：`KEYSTORE_BASE64`、`KEYSTORE_PASS`、`KEY_ALIAS`、`KEY_PASS` 四个必须全配（只配一部分构建会直接报错）。不要使用他人的 keystore 签名发布。
3. 推送代码或在 **Actions** 页面手动触发工作流，只会产出构建产物（artifact）；只有推送 `v*` 格式的 tag（如 `v4.0.98`，须与 manifest 的 versionName 一致）才会生成 Release。

### 方式三：本地命令行极速编译（无需 Gradle）
环境要求：JDK 17、bash、Android SDK（`platforms;android-34` 及 `build-tools;34.0.0`，版本固定，缺失时脚本会报错并提示安装命令）、`zip`。

```bash
chmod +x build-native-apk.sh
./build-native-apk.sh
```

如需指定自定义 Keystore 与输出路径（密码只走环境变量，不要写进命令行）：

```bash
KEYSTORE_PASS=<store_pass> KEY_PASS=<key_pass> ./build-native-apk.sh <keystore_path> <key_alias> <output_apk>
```

---

## 🔒 隐私与免责声明

* **纯本地优先**：所有站点地址、API 密钥、账号凭据与对话记录均仅保存在用户本机加密存储（或用户自行配置的 WebDAV 空间），应用不包含任何第三方数据收集或遥测服务器。
* **使用须知**：本项目仅作为个人 API 站点管理与开发效率工具提供。请遵守各中转站及模型服务商的使用条款，妥善保管个人密钥与加密备份口令；进阶 Shell / Root 能力默认关闭，请仅在充分理解风险的情况下按需开启。

## 📄 开源协议

本项目以 MIT 协议开源，详见 [LICENSE](LICENSE)。可以自由使用、修改和分发，保留版权声明即可；软件按「现状」提供，不作任何担保。
