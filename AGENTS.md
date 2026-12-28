# 镜站 (`com.adcc.relaypreview`) Agent 协作规范

## 1. 目录结构
- `web/src/styles/`：前端样式源码，由 `scripts/build-web.py` 打包输出。
- `web/src/modules/`：前端核心模块（状态桥接 `01-core-bridge-state.js`、刷新适配 `03-adapters-refresh.js`、本地网关 `17-local-gateway.js`）。
- `rust-core/`：Rust 原生核心（`Cargo.toml`、`src/gateway.rs`、`src/http.rs`、`src/bg_engine.rs`、`src/jni_bridge.rs`）。
- `native-patch/`：Android 宿主与数据层（`native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java`、`RustCoreBridge.java`、`MirrorNativeKit.java`，清单 `native-patch/AndroidManifest.xml`）。
- `scripts/`：构建与审计脚本（`build-web.py`、`impeccable-ui-audit.py`）。
- `agents/skills/`：按需加载的模块化技能目录，执行对应领域任务前先读取对应 `SKILL.md`。

## 2. 验证命令
- Web 构建与校验：`python3 scripts/build-web.py --verify`
- UI 与样式审计：`python3 scripts/impeccable-ui-audit.py`
- Rust 单元测试：`cargo test`（在 `rust-core/` 目录下执行）
- 打包完整性校验：`python3 -m zipfile -t <package.zip>`（检查语法与 CRC，确保平铺无多层嵌套）

## 3. 模型与任务路由
- 大型需求先拆分为简短 spec 与可独立验证的子任务，无依赖任务并行执行。
- 高频/大批量结构化筛选、日志分类或候选评分先用轻量/决策模型粗筛，再交推理模型深入处理。
- 涉及构建打包与 Rust `.so` 重建：加载 `agents/skills/build-and-verify/SKILL.md`。
- 涉及网关路由、协议探测、生图接口或 HTTP 解析：加载 `agents/skills/gateway-and-protocol/SKILL.md`。
- 涉及签到、Cookie/Session 持久化或站点登录适配：加载 `agents/skills/checkin-and-session/SKILL.md`。
- 涉及界面、主题、账本图表、文本截断或动效：加载 `agents/skills/ui-and-motion/SKILL.md`。
- 涉及 SQLite 安全、原子写入或 Drive 发布同步：加载 `agents/skills/drive-release-sync/SKILL.md`。

## 4. 不可妥协的安全与质量规则
- **禁止跳过端到端验证**：修改源码不等于修复完成，打包前必须通过构建、审计、单测与 CRC 校验。
- **全链路重建 Rust `.so`**：只要改动 `rust-core/`，必须执行暂存式原子重建并更新 `.rust-build-stamp`，严禁复用旧 `.so`。
- **保持覆盖安装兼容**：维持同版本号覆盖策略与既有签名证书，禁止轮换证书或丢失本地数据。
- **保护关键文件与基线**：禁止用过期本地文件覆盖已同步的 `design-final.html`；CI 构建报错时先回传日志，禁止为绕过错误盲目打补丁。
- **零密钥泄露与零损坏写入**：禁止写入密码、私钥或令牌；SQLite 严禁 `CONFLICT_REPLACE`，下载与备份必须走临时文件原子替换。

## 5. 冲突裁定（2026-12-25 最新定版）
- 本文件与既有规矩冲突时，以最新定版规矩为准。Drive 上传已停用（2026-12-25 用户明确先不用上传到 Drive），恢复须用户明确下令并确认，不自动执行。

## 自动填入实测（2026-12-26 用户定）
- 改自动登录/填表（LOGIN_JS / LOGIN_PW_JS / webLoginPw）后必须实测：`node scripts/test-login-autofill-real.mjs`（真 Chrome 跑普通邮箱、中文账号+协议勾选、延迟渲染、React 受控、贾维斯形状（勾选同意+Turnstile 双门控/同意文字兄弟节点/自定义勾选框/token 只进 JS 状态）共 10 种表单形状，验证填入并提交成功 stage=done verified）。模拟/源码核对不算实测；实测不过不许打包交付。
