<div align="center">
  <img src="./icon-plan-a-512.png" width="110" height="110" alt="镜站 Logo" />
  <h1>镜站 (MirrorStation)</h1>
  <p><strong>集多中转站全自动运维、签到与端侧 Rust 本地/局域网聚合网关于一体的 Android 客户端</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Version-v4.2.2-0071e3?style=flat-square" alt="Version" />
    <img src="https://img.shields.io/badge/Core-Rust%20%2B%20JNI-orange?style=flat-square&logo=rust" alt="Rust Core" />
    <img src="https://img.shields.io/badge/Platform-Android%207.0%2B%20(API%2024--34)-3DDC84?style=flat-square&logo=android" alt="Android" />
    <img src="https://img.shields.io/badge/Storage-SQLite%20WAL%20%2B%20Keystore-003B57?style=flat-square&logo=sqlite" alt="SQLite" />
    <img src="https://img.shields.io/badge/License-MIT-brightgreen?style=flat-square" alt="MIT License" />
    <a href="./README_EN.md"><img src="https://img.shields.io/badge/Docs-English-lightgrey?style=flat-square" alt="English README" /></a>
  </p>
</div>

---

## 简介

**镜站（MirrorStation）** 是一款面向 AI API 中转站/镜像站重度用户打造的 Android 移动端管理与聚合网关客户端。

项目采用**零 Gradle、零 AndroidX** 的 **Rust Core + Android Native + 100% 离线 WebView + SQLite WAL** 三层混合架构：将多站余额与模型巡检、全链路自动签到与静默重登、端侧本地/局域网多协议聚合网关、异常处理中心与原生桌面小组件完整整合在一部手机中，无需桌面环境或外部云服务即可独立运行。

---

## 核心特性

### 1. 多站聚合运维与精细化账本
- **全家族与多账号隔离**：原生适配 New API / Veloera / Sub2API / VoAPI / 通用中转站及免密钥本地引擎（Ollama / vLLM / LM Studio）；同站支持多账号独立 Cookie/WebStorage 会话槽与自动防串号拦截。
- **分币种原值资产与消耗预测**：严格按美元、人民币、欧元、港币、积分、Tokens、次卡等原币种与计费单位分账核算，绝不盲猜汇率混算；基于近 7 个完整自然日核算日均消耗、可用天数及签到净变化，显式区分套餐周期与受限额度。
- **智能预警与个性化视图**：支持异常消耗预警（超 7 日均 2.5×）与套餐到期前 3 天损失预警；支持站点收藏置顶、自定义分组/标签、跨站搜索，以及紧凑/标准/详细三档密度与首页/工具栏模块自定义。
- **一键批量运维与配置导出**：支持批量连通性探测、节点测速、并发拉取与逐模型验证、自动密钥采集，以及一键导出 **Claude Code**、**Codex CLI**、**curl** 与通用 JSON 连接配置。

### 2. 全链路自动签到、重登恢复与 StationPack 热适配
- **全形态签到引擎**：双轨并发一键签到（API 轨 + 离屏页面轨按源互斥）；原生支持家族接口、自定义 HTTP 模板、可视化多级菜单/按钮定位、首登/访问即领，以及 GitHub / Linux.do / 账密静默重登签到。
- **严格防双提交与外部同步**：提交守卫绑定分站业务日跨日自动失效，已提交未确认项强制先「只读查账」绝不重提；支持分站显式时区（`tzOffsetMin`）与跨午夜签到时间窗；支持通过 Chrome 油猴脚本（最小权限专用 `checkinAckKey`）或系统分享 / `jingzhan://` Deep Link 同步官网手动签到状态。
- **StationPack 声明式站型包**：支持在线拉取社区热适配模板与 3 版本安全回退；所有请求经 Rust 逐跳域名白名单校验与原生凭据代注，密钥永不进入插件作用域。
- **后台静默巡检**：结合 Rust 后台状态机（`bg_engine`）与 Android `JobScheduler` / `AlarmManager`，划掉后台后仍可按时静默签到、每 30 分钟刷新余额、同步桌面小组件并推送汇总通知。

### 3. 端侧 Rust 本地与局域网聚合网关
- **多协议直通与双向互译**：原生暴露 OpenAI `/v1/chat/completions`、`/v1/responses`、Anthropic `/v1/messages`、Gemini 原生接口、Embeddings 及生图/修图（`/v1/images/generations`、`/v1/images/edits`）；支持 OpenAI ↔ Anthropic（含 SSE 流式）无缝互译与非流式长输出自动续写。
- **`auto/` 智能路由与模型独立策略**：强制过滤已删除模型、严格隔离图像模型不进文本 `auto/` 池；支持按完整模型名或前缀通配（如 `claude-*`）配置**优先级 / 成本（无价不默认免费）/ 延迟 / 稳定性 / 近期到期**独立策略，支持会话亲和、首字节前无感故障转移，以及按模型族粒度的兼容参数运行时自愈。
- **多客户端子密钥与预算控制**：支持为不同外部客户端签发可撤销独立密钥、模型白名单、`/v1/models` 作用域过滤，以及基于 RAII 的并发请求/Token 预扣、失败回滚、流式中途断连防白嫖结算与重启持久化恢复。
- **局域网安全与可观测性**：可选开启局域网自签 TLS（新建证书 SAN 自动包含当前私网局域网 IP，已有有效证书绝不静默换证以保护已 pinning 客户端）；内置离线路由候选解释器与脱敏实时转发日志（TTFT、总耗时、Token 用量、回退链、客户端名与生效策略）。注：`/v1/mirror/checkin-ack` 外部签到回执端点在开放模式（主密钥与 `checkinAckKey` 均为空）下会显式返回 `403 master_key_required`，须配置主密钥或独立回执密钥后使用。

### 4. 异常处理中心、健康档案与性能观测
- **统一异常处理中心**：按「登录 / 网络 / 验证 / 低余额 / 签到」五类自动归类并持久化去重合并异常台账；「安全批量恢复」仅执行网络刷新与待核实签到只读查账，绝不擅自重登或重复签到。
- **实测健康档案与卡顿录制**：基于真实留存样本呈现近 7 天可用率/均速、近 30 天签到率、脱敏登录故障与网关成功率（样本不足显式标注）；内置 30 秒按需卡顿录制，采集 Android 窗口绘制帧 P95、主线程长任务与在途批量任务并支持一键脱敏复制。

### 5. 安全底座、原生体验与社区共享
- **硬件级安全与离线存储**：全 App 网络流量统一走 Rust `reqwest + rustls` + `SafeDnsResolver`（IPv4/IPv6 SSRF 防护，兼容 Fake-IP 代理；浏览器纯预览无原生桥时回退 `fetch`）；凭据由 Android Keystore（AES-256-GCM）硬件加密，支持指纹/面容应用锁（锁屏立即擦除内存密钥）；269 项原生桥接方法默认拒绝（`BridgeRegistry`，196 个敏感接口全守卫）；12 表 SQLite WAL 引擎支持降级只读保护、本地/WebDAV AES-256-GCM 加密备份与整库导出。
- **液态玻璃 UI 与原生融合**：Liquid Glass 质感 + OKLCH 动态色板 + 0.5× 物理弹簧动效（GPU 仅合成 `transform`/`opacity`）；支持深浅色自适应桌面小组件、App Shortcuts、应用内校验更新（SHA-256 与签名一致性校验），以及内置中转站与活动分享社区。

---

## 技术架构

详细架构与设计规范可参阅 [`RUST_WEB_ARCH.md`](./RUST_WEB_ARCH.md)、[`PRODUCT.md`](./PRODUCT.md) 与 [`DESIGN.md`](./DESIGN.md)。

```text
┌──────────────────────────────────────────────────────────────────┐
│                  Offline Web UI Layer (web/)                     │
│  23 Modular JS + 8 CSS Layers (Liquid Glass & OKLCH; TS CI only) │
│  100% Offline Single-File Bundle (design-final.html, Zero CDN)   │
├──────────────────────────────────────────────────────────────────┤
│              Android Native Layer (native-patch/)                │
│  Zero Gradle / Zero AndroidX · 18 Java Classes · 269 Bridge APIs │
│  SQLite WAL (12 Tables) · Keystore AES-256-GCM · App Widget      │
│  JobScheduler / AlarmManager · Offscreen WebView · App Updater   │
├───────────────────────────── JNI ────────────────────────────────┤
│                 Rust Core Layer (rust-core/)                     │
│  14 Modules · 0 unwrap/expect in Prod · catch_unwind FFI Safety  │
│  gateway · bg_engine · http/sse · protocol · stationpack         │
│  webdav · crypto/security · zip_ops                              │
└──────────────────────────────────────────────────────────────────┘
```

---

## 目录结构

```text
.
├── rust-core/             # Rust 核心库（聚合网关、后台引擎、HTTP/SSE、协议解析、站型包代注、WebDAV、加解密、JNI）
├── native-patch/          # Android 原生源码与资源（宿主 Activity、SQLite 引擎、离屏执行器、桌面小组件、更新模块）
├── web/                   # 模块化前端源码（核心业务模块、TS Core、Liquid Glass 样式、全套回归测试）
├── station-packs/         # 声明式站型包社区索引与热适配配置
├── cloudbase/             # 社区站点/活动分享后端（11 个 CloudBase 云函数与全套单测）
├── scripts/               # Web 拼装、UI 审计、Rust 构建戳校验、桥接注册表检查与发版前 9 步门禁脚本
├── .github/workflows/     # GitHub Actions 自动化测试、Rust 交叉编译与 APK 打包工作流
├── build-rust-web-apk.sh  # Rust Core + Web 一体化原子重建与 APK 打包脚本
├── build-native-apk.sh    # 原生层 APK 打包脚本
├── RUST_WEB_ARCH.md       # 三层全栈架构说明
├── PRODUCT.md             # 产品定位与工程红线
└── DESIGN.md              # 视觉与动效设计规范
```

---

## 下载与安装

前往 [Releases](../../releases) 下载最新版本的 `jingzhan-v<版本号>-rust-web-mobile.apk` 安装即可；后续可直接在 App 内「工具 → 检查更新」校验 SHA-256 与签名一致性后同证书覆盖升级（保留全部本地加密数据）。

---

## 构建与校验

### 方式一：GitHub Actions 云端构建（推荐）
仓库已配置 `.github/workflows/build-rust-web-apk.yml`，推送代码或手动触发 `workflow_dispatch` 即可自动执行全量测试（Rust 单测、TypeScript 类型检查、UI 审计、Java `aapt2`/`javac`、Web/云函数测试）、交叉编译 `libmirror_core.so` 并输出签名 APK。

### 方式二：本地构建
> 环境要求：JDK 17、Android SDK/NDK（API 34 + NDK r26）、Rust + `cargo-ndk`、Node.js 20+、Python 3.10+。

```bash
# 1. 运行 Rust 核心单元测试
cargo test --locked --manifest-path rust-core/Cargo.toml

# 2. 运行前端类型检查、拼装与全套回归测试
cd web && npm ci --no-audit --no-fund && npm run typecheck && npm test && cd ..
python3 scripts/build-web.py

# 3. 执行发版前 9 步总门禁（含 UI 审计、零 unwrap 扫描、桥接注册表、aapt2/javac）
./scripts/prebuild-verify.sh --strict-version

# 4. 原子重建 Rust .so 并打包签名 APK（示例：arm64-v8a）
RUST_ABIS="arm64-v8a" ANDROID_MIN_API="24" ./build-rust-web-apk.sh signing/release.keystore <KEY_ALIAS>
```

> **注意**：只要改动 `rust-core/` 代码，请保持默认 `SKIP_RUST_BUILD=0` 执行原子重建，不要复用旧版本 `libmirror_core.so`。

---

## 文档导航

- [Rust + Web + SQLite 架构说明 (`RUST_WEB_ARCH.md`)](./RUST_WEB_ARCH.md)
- [产品规划与工程红线 (`PRODUCT.md`)](./PRODUCT.md)
- [视觉与动效设计规范 (`DESIGN.md`)](./DESIGN.md)
- [English Documentation (`README_EN.md`)](./README_EN.md)

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
