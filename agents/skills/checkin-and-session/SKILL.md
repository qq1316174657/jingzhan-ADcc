---
name: checkin-and-session
description: 处理 镜站 并行刷新/签到、自定义签到按钮与自动发现、实时账号状态识别、失败原因透出、Cookie/Session 防掉落加固及重点站点登录兼容性。
---

# 签到与会话持久化规范

修改 `bg_engine.rs`、`jni_bridge.rs`、`RustCoreBridge.java`、`MirrorNativeKit.java`、`01-core-bridge-state.js`、`03-adapters-refresh.js` 或站点签到适配器时，按以下规则执行：

## 1. 并行刷新与签到逻辑
1. 保持多站点并行刷新与并行签到能力，使用带 owner token 租约的刷新锁避免并发覆盖。
2. 支持自定义签到按钮与自动发现机制，优先复用站点已识别的签到入口（如 `LiZi Ai` / `tokenrouter.cv/benefits/` 横幅直接点击`立即签到`）。
3. 实时区分账号状态：将封禁/禁用账号与普通登录失效明确分开，禁止笼统归类为未登录。
4. 透出真实的签到失败原因与返回消息，禁止在未确认时默认假设“今日额度已满”。

## 2. Cookie / Session 防掉落加固
1. 执行快照恢复前，严禁先登出当前仍健康的会话。
2. 恢复快照时覆盖陈旧 Cookie；手动登录完成后及时恢复并同步对应快照。
3. 严格保持并发写入安全：先写 `refresh_token`（write-ahead）、身份不匹配时走 pending 槽位、同步 `commit()`、带代次号（generation）的 CAS 补丁、`awaitCookieManagerBarrier` 同步屏障，并确保原生桥接写入返回明确布尔结果。
4. 自动重登失败时必须提供手动重试入口，避免会话卡死在失败态。

## 3. 登录方式与重点站点适配
1. 校验内置浏览器与外部浏览器登录流程，确保外部/内置登录完成后均可正确自动回传 Cookie。
2. 重点回归验证以下目标站点与场景：
   - GitHub / Linux.do 会话长期保持及 GitHub 登出重登签到流程
   - `agentrouter.org` 与 `freegg.app` 的登录及签到稳定性
   - Cloudflare Turnstile 人机验证感知与提示，避免静默卡住或误判失败
3. 禁止在代码、日志或配置中硬编码任何站点密码、Cookie 或私密令牌。
