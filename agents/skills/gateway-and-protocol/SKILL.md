---
name: gateway-and-protocol
description: 维护 镜站 本地与局域网聚合网关 (17-local-gateway.js、gateway.rs、http.rs) 的路由筛选、auto/ 同名模型调度、多轮对话稳定性、有界 HTTP 解析、生图接口与 magpie 风格协议探测。
---

# 网关与协议探测规范

修改 `web/src/modules/17-local-gateway.js`、`rust-core/src/gateway.rs` 或 `rust-core/src/http.rs` 时，严格遵守以下约束：

## 1. 路由筛选与 `auto/` 调度
1. 构建网关可用模型列表与路由表时，强制过滤所有已删除模型，确保已删模型不会继续接收转发请求。
2. 对齐 `magpie` 同名模型 `auto/` 选择策略，优先稳定命中健康且匹配度最高的站点模型。
3. 保证多轮对话（AI 客户端连续上下文请求）回复完整不丢失，避免流式/非流式解析提前截断或状态串扰。

## 2. 有界 HTTP 头部解析
1. `read_line_bounded()` / `read_line_bounded_deadline()` 定义在 `rust-core/src/gateway/http_framing.rs`（`rust-core/src/gateway/` 网关目录模块，请求行/请求头/分块行均经它有界读取），不在 `http.rs`；改有界解析去 `gateway/http_framing.rs`。
2. 禁止使用无界 `read_line()` 处理不可信或局域网输入，防止异常长行导致内存耗尽或阻塞。

## 3. 生图模型完整支持
1. 完整支持 `POST /v1/images/generations` 与 `POST /v1/images/edits` 两个端点，保持请求参数、响应格式及错误码透传正确。
2. 将生图/编辑模型明确排除在 `auto/` 聊天模型池之外，避免文本对话请求误路由至图像模型。

## 4. `magpie` 风格协议探测
1. 根据站点已保存的登录状态动态展示可用协议选项，避免向未登录站点暴露无效选项。
2. 同时支持手动选择协议与自动连通性探测，探测逻辑紧密对齐 GitHub `magpie` 源码行为。
3. 仅在真实探测成功后标记协议或模型可达，禁止在未测试时虚报连通状态。
