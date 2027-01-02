# ADR-014：镜站 v4.2.1 现代精简终版 v3（现代引擎闭环 + JZ-01~JZ-07 & JZ-R01 深度安全全修复）

- **状态**：已定版落地
- **现代原生技术闭环**：
  1. 移除实验性 Compose/Kotlin 重型依赖，仅保留纯 Java + 3 个精简 AndroidX 引擎（`webkit:1.12.1`、`browser:1.8.0`、`work-runtime:2.9.1`）。
  2. `ProfileStore` 首次建档优先走 `WebViewCompat.getProfile(webView)` + `getOrCreateProfile`，`BgPageActExecutor` / `BgReloginExecutor` 同步等待 `profileCm` 屏障，`MainActivity` 双向同步站点与 OAuth Cookie 并提供 `deleteAccountProfile` 回收。
  3. `CustomTabsLauncher` 设 `ignoreDefault=true` 严格优先拉起 Chrome 复用登录态与过盾；`MirrorWorkScheduler` / `MirrorBgWorker` 并行护航；`MainActivity` 动态注册 `Api33BackHelper` 实现真·Android 14/15 预测性返回桌面缩放动画。
- **深度安全全修复（JZ-01 ~ JZ-07 + JZ-R01）**：
  - **JZ-01**：详情页保存与清空自定义请求头统一经 `splitAndStoreStationCustomHeaders()` 同步删除并核验原生 Vault 回执与回读。
  - **JZ-02**：`isSensitiveHeaderKey()` 扩充 `auth/session/password/credential/cookie/token/secret/key/jwt/bearer/signature` 全家族并对未知头 fail-closed；`publicBackupHeaders()` 严格采用公开头白名单。
  - **JZ-03**：`MirrorNativeKit.saveWebDavConfig()` 在 `WEBDAV_CFG_LOCK` 下实现原子事务、校验每步 Vault 与 `commit()` 回执及回读，任一步失败自动回滚旧配置与密码；前端强核验返回与回读。
  - **JZ-04**：`MainActivity.webdavUpload()` 在锁内单次读取加密口令快照直传 `MirrorNativeKit.webdavUpload(ctx, content, encPassSnapshot, requireEncrypted)`，前端 `_wdBusy` 期间禁用保存/清除，根除并发明文窗口。
  - **JZ-05**：`MainActivity.isExactOriginForPw()`、`LOGIN_PW_JS` 与 `BgReloginExecutor` 统一收紧为完整 HTTPS origin 精确匹配，杜绝跨端口、HTTP 降级及裸域/www 误填。
  - **JZ-06**：升级 `vite` 至 `^6.4.6`、`vite-plugin-singlefile` 至 `^2.3.4`，移除旧版 `package-lock.json`，并在 `vite.config.ts` 显式锁定 `127.0.0.1`。
  - **JZ-07**：Rust `redact_upstream_error()` 收集并脱敏全部路由非公开自定义头值（按长度降序精确替换）并补齐 Rust 单测。
  - **JZ-R01**：`checkin-page-core.js` 的 `sameSiteHost()` 去除不完整公共后缀推断，改为严格完整 `origin` 相等校验。

- **真实输出 TPS、Agent 测速与拉模加速、社区已分享识别闭环（v8）**：
  - 真实输出 TPS 与真实首字 TTFT：前端 `calcGwLogGenMs`/`calcGwLogTps` 对齐中转站后台端到端口径 `output_tokens / total_duration`，消除思考模型扣减 TTFT 导致的 30%~55% 虚高；Rust `handlers.rs` 在首个非空上游 SSE 字节到达时即打 `first_sse_chunk_at` 记录真实首字延迟；`TailTapStream` 扩至 64KB 并增加超长 `response.completed` 尾段 `cached_tokens` 兜底扫描；
  - Agent 测速连通修复：新增 `sanitize_http_header_value()` 对中文站名/模型名出站响应头做 RFC 7230 安全 ASCII 转义，彻底解决 Android OkHttp/Ktor 客户端因非 ASCII 响应头判测速失败；短测速（`max_tokens <= 32`）禁 `auto_continue` 误续写；`SseVisibilityProbe` 遇到正常终局事件放行不误报 `empty-sse`；回环地址预鉴权并发放宽至 32；
  - `/v1/models` 毫秒级加速：`build_models_list_json_for_client` 改 `HashSet` 降为 $O(N)$，新增按配置版本缓存的 `get_cached_models_list_string()`，`preauth_gate` 零深拷贝 `RuntimeConfig`，补齐 `GET /v1beta/models`；
  - 删站重加后「已分享」稳定识别：`19-community.js` 修复演示态判断（改用 `!communityDemoByKind('station')`），新增 `communityCanonicalSiteKey()` 自动归一登录/控制台/充值子路径，展开面板时自动补拉分页与云端我的投稿对账。
