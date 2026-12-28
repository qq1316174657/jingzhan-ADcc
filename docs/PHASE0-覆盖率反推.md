# 镜站站型包 Phase 0 覆盖率反推

> 范围：只读盘点 `web/src/modules/01-core-bridge-state.js`、`03-adapters-refresh.js`、`04-checkin-engine.js`（基线 stationpack-4116），对照 `镜站-站型包插件方案-三者定稿.md` 的 schema 要点（manifest/match/auth/metrics/checkin pipeline/evidence + fallbackPageSteps）。未改代码。
> 重要边界：三大家族的余额读数本体 `fetchNewApi/fetchSub2/fetchVoapi`、`stationFetcher`、`refreshNewApiSession`、`voapiCkStats` 定义在 02 模块，Sub2 刷新在 06 模块，不在本次盘点内；涉及它们的结论只到调用点与字段消费侧，家族余额字段链未全量核。原生 ACT_JS（页面点击判定本体）、Rust `parseCheckinResponse`、后台执行器同理只到 JS 侧接口面。

## 结论先行

- **85%–90% 不能当事实，且本次反推不支持把它当规划数。** 没有站点普查/遥测分母，代码里具名的站恰恰是出过问题的硬骨头样本，任何"野生站覆盖率"都无从计算。
- 能算的是**现有适配逻辑的纸面可表达率**，三个口径（分母定义见第二节）：
  - 全量 79 个适配单元：声明式 31（39.2%）+ 页面原语 10（12.7%）= **41/79 = 51.9%**；需脚本 3（3.8%）；留内核 35（44.3%）。
  - 非内核候选 44 个（已按定稿把四大家族与安全/编排内核剔出分母）：声明式+页面 = **41/44 = 93.2%**。这个数是"剔掉内核之后"的条件数，**不许单独引用为覆盖率**。
  - 按定稿 schema 要点的**字面版**（未明示候选端点 fallback、数组挑选、求和、日期优先级、anchor/region/frame、dry、waitChallenge 等语义）：严格可表达只有 **22/44 = 50.0%**（全量口径 22/79 = 27.8%）。93.2% 与 50.0% 之间的差，就是 Phase 1 详细设计必须先补的 schema 缺口（第六节）。
- 种子 5 站（星驰/casa/freegg/AgentRouter/omniai）**纯声明式包单独搞定 0/5**：配置形状 5/5 可声明，但执行分别压在家族内核、页面原语、重登内核上。这与定稿"家族留内核、包接管特判与魔改"的定位一致，也说明包的价值是增量适配层，不是替换引擎。
- 具名特判/魔改样本 14 例（第五节）：纯声明式 4 例，声明式+页面再加 5 例，合计 9/14 = 64.3%；其余压在重登/传输内核或证据不足。样本有偏（出过问题才被写进注释），只作下限参考。

## 一、盘点方法与分母口径

**计数单位**：一个"适配单元" = 一类站型相关机制/协议变体/判定分支，站型包要接管就必须能表达它。每行计 1，行内变体（如 Sub2 A/B 两式分开计、通用资料端点 18 条路径合一行）不重复计数。纯 UI 渲染、批量调度、文案不计；但安全判定、证据裁定、会话生命周期计入全量分母并标"留内核"，因为它们是现有适配逻辑的一部分，剔掉会虚增覆盖率。

**四类判定**（推荐处置，非纯可表达性；家族核心即使可声明式表达也按定稿标留内核，并注明）：
- **D 声明式**：定稿 schema 补齐第六节缺口后可纯声明表达，默认可后台。
- **P 页面原语**：需 fallbackPageSteps 类原语（goto/click/waitSelector 及待补的 anchor/region/frame/dry/waitChallenge/readDom 等），默认仅前台/离屏。
- **S 脚本（Phase 2）**：需循环/迭代/递归遍历类表达，声明式硬凑会变成变相脚本。
- **K 留内核**：家族核心、安全裁定、证据认定、会话/重登生命周期、学习与编排策略。

**三个分母**：
1. 全量 79：三文件内全部站型适配单元。回答"包能替换现有逻辑多少"。
2. 非内核候选 44 = 79 − 35 个 K。回答"定稿定位下，包的目标域内纸面能表达多少"。注意这是条件数。
3. 具名样本 14 例 / 种子 5 站：回答"真实出现过的站，包单独能搞定几家"。样本有偏，只作 sanity check。

## 二、现有适配逻辑盘点（按域）

### 2.1 站型判定

- `stationFamily`（03:2048）：`adapterResolved` 优先，否则 `type==='webview'`→sub2、其余一律 newapi。**默认偏向 NewAPI**，voapi/generic 只能靠实测判型落戳。
- `fetchSessionAuto`（03:2809）：按 hint 排四组顺序（newapi/sub2/voapi/generic 的排列）逐组真发带凭据请求试通，成功落 `adapterResolved` 持久化；`familyAbsent`（端点不存在）才换组，`needLogin` 且非 absent 以它为准，WAF/封禁/DNS 有专门短路；generic 的 webOnly 结果在已有家族证据时不许冒充成功。**判型是带凭据的试错，不是匿名探测**——与定稿"detect 默认匿名"有张力（见缺口 G2）。
- Veloera 是 NewAPI 的子型标记 `st.veloera`：靠 `/api/user/check_in_status` 有 `can_check_in`、或 `/api/status` 的 `check_in_enabled` 判（04:3514/3525/3596），徽标与 `Veloera-User` 头随之切换（01:4390、5652）。
- generic 子型 `genStyle` 四态（03:45 起）：`chatgpt2api`（`/auth/status` 回 `authenticated` 布尔 + subject）、`profile`（18 条通用资料端点之一回身份/余额）、`webdom`（离屏渲染页读 DOM 余额）、`webonly`（首页未跳登录页的纯 Cookie 兜底）。存量 generic 非三子型会被清掉重判（01:3162、03:3298）。
- `detectProviderKind`（01:2580）：按域名判 openrouter/deepseek/siliconflow/moonshot/direct_api（官方直连名单）/local_engine（noKey 或 11434/1234 端口）；徽标另有 onehub、subscription、paid_relay（01:5652）。
- 登录路径：`/api/status` 的 `version` 形如 v1.x → `/sign-in`（01:3397 applyStatusData）；freegg.app、wududu.edu.kg 域名硬编码 `/sign-in`，其余 `/login`（01:3417）。
- 传输型 `transportResolved='webview'`：纯 Cookie 站在登录窗读通后落戳，后续直走网页内读数（03:3475 applyWebLoginResult）。

### 2.2 特判 / 魔改站逻辑（具名）

代码里真正的站名/域名特判很少，多数已被收敛成通用机制 + 配置标记，这对站型包是好消息：

| 具名站 | 特判形态 | 位置 |
|---|---|---|
| freegg | 种子 `visitCk:true`、checkinPath `/dashboard/overview`；存量按 id/域名一次性迁移补标，之后纯配置判定 | 01:2900、3752；03:4181 |
| wududu.edu.kg | 仅登录路径 `/sign-in` 一处域名硬编码；其签到类型在三文件内无证据 | 01:3422 |
| AgentRouter | 种子 `reloginCk:true`、checkinPath `/login`；迁移含 `ps.air-outer.com`；重登证据/流水专属链；钥验证定点兜底（/models 拒、真钥可用） | 01:2912、3752；03:1434/2067；04:4698 起 |
| omniai | 种子 ckPage `/checkin/` + `ckPageDefault` 标记；Sub2 直调优先、自定义页兜底 | 01:2924、3763；04:1809 |
| casa | checkinPath `/redeem`；前端被墙未扒到，NewAPI 直调失败降级页面 | 01:2888；04:2176 注 |
| 星驰 | Sub2 型但 apiHost 与 siteUrl 分域（api.xingchiapi.com），checkinPath `/dashboard` | 01:2872 |
| chatgpt2api 站（如 image.a-j.app） | 整套 generic 子协议：/auth/status + /api/user/profile + /api/user/check-in | 03:1-363 |
| OneHub/DoneHub | 令牌列表信封 `data:{data:[…]}`，与 NewAPI `data:{items}`、OneAPI 裸数组三形同认 | 03:1229 |
| TokenFuture | 原生通道 403 非 JSON（WAF 指纹）→ 同请求改走 WebView 通道；Sub2 状态字段变体放宽源于其实探 | 03:1606；04:2693 |
| AIcodex | `ckNeedVisible` 历史标记曾把可后台站永久打回前台 → 改离屏优先 | 04:4654 |
| LiZi | 自定义词全等点击、iframe 递归、圈选区域、横幅一句话的页面判定体系 | 04:102 起、4492 |
| murk | /api/status 回 CNY+汇率但展示没落地 → 货币每刷必读 | 03:3135 |
| YeeMagine/NextAuth 类 | 通用资料端点组（含 /api/auth/session 的 user 嵌套） | 03:173 |

种子站配置迁移（01:3131-3164、3752）是存量兼容层：按 id 改 checkinPath/webLogin、清示例假数。站型包落地后，这类"已知站默认配置"正是 manifest+match 应接管的部分，迁移层可随包版本退役。

### 2.3 签到类型全景

`autoCheckinInner`（04:4906）决策顺序：封禁/关闭/已签短路 → **重登型**（最高优先）→ 无凭据时先静默恢复登录 → 刷新取新鲜基线 → **自定义页面/ckApi**（`customPageFirst`，页面优先、明确未提交才降级接口，`ckApiFirst` 可反转）→ **首访型** visitCk → **generic**（chatgpt2api 直调或页面）→ **VoAPI 直调** → **Sub2/NewAPI 直调**（含 Veloera、fork 变体、页面兜底）。expired 后静默重登成功再按同序重试一次。模式冲突有显式警告口径（04:570 ckModeConflictText）：重登 > 页面/接口 > 首访；安全验证（ckNeedVisible）只作用于页面路径，不阻断家族直调。

五类签到与证据：

1. **直调**：Sub2 A 式 GET/POST `/api/v1/user/checkin`、B 式 GET `/api/checkin/status` + POST `/api/checkin`（04:2848-2955，checkinStyle 记住通的那式）；NewAPI GET/POST `/api/user/checkin`（enabled + stats.checked_in_today 优先于 data 层，04:3596、2769）；Veloera GET `/api/user/check_in_status` + POST `/api/user/check_in`（can_check_in=false 不等同已签，须流水核实，04:3525）；VoAPI GET `/api/check_in/stats`（02 定义）+ POST `/api/check_in`（code 0 成功/1 须复核/2 过期，04:3691）；chatgpt2api GET/POST `/api/user/check-in`（checked_in/can_claim/reward_points，带 Origin/Referer，03:24/304）；NewAPI fork 变体 POST `/api/user/check-in`、`/api/checkin`（04:3454）；录制/手填 ckApi 模板（URL/method/body/headers 模板变量 + okMatch 规则，04:3850-4060）。
   状态字段语义集中在 `parseCkStatusData`（04:2714）：today 类字段 > 日期不符 > 裸字段/status 枚举；can_check_in=false 只说明不可签；`strongUnchecked`（今日明确未签）才许解除防重守卫。已签文本 `ckClaimedText`（01:2234）否定词优先、裸 already 不算。
   防双提交是全引擎骨架：提交前落守卫（01:2144，26h、当日键），ambiguous（WAF/5xx/429/裸 2xx/POST 404）一律只查状态不重提，变体链换下一式前必须状态明确未签（04:112 ckGuardDecision、335 ckGuardGate、284 ckResolveGuardEvidence：流水→家族状态→页面 dry 按钮态）。
2. **页面**：`ckPageAct`（04:4492）经原生离屏 WebView 执行，hint 含 sel/text/steps（≤4 步菜单，03:4219）/anchor（kw/ctx/pos）/region（圈选）/framePath（iframe 层级 ≤4）/delayMs/needVisible/resume（03:4305 buildCkHint）。结果证据面很宽：clicked、netReq（学成 ckApi）、netOk/netAmt/netQuota、strongAlready（整句强文案+无可点钮，04:171）、alreadyHint（弱提示须流水）、challenge、needRegion、cardOnly。dry 探针（04:354）只定位不实点，判定分级 ckDryVerdict。学到的按钮/锚点失效且明确未提交时自动重学一次（04:4433），手填/点选配置受保护不被覆盖（03:4479 saveTaughtCkPage）。
3. **安全验证**：ckNeedVisible 型——离屏先行，明确未提交的 verify/manual 才前台 relay 打开可见页等验证信号（Turnstile token/挑战 DOM/按钮启用）后自动点击（04:4073、4659、4667）；已点击撞验证 = unconfirmed 不重提。过验证成功后自动移除学到的 ckApi 改走页面（04:585）。检测时 challenge 不报绿，只报"安全验证型未实测"（04:850）。
4. **首访/首登**：`ckVisitGrant`（04:3751）阶段 1 带会话访问 ckPage/checkinPath/`/keys` 触发发额，delta（紧窗口+确认刷新）或流水核实才落戳；未进账且流水无今日行，阶段 2 真退出重登（密码/OAuth）再访问核实。普通刷新余额上涨绝不认签到（01:807、03:4186 锚点只记账不落戳）。
5. **重登**：`runReloginCheckinOnce`（04:4824）全局串行、锁内已签预检（witness/流水）、会话备份、清净重登（GitHub/Linux.do OAuth 或账号密码，01:773-800）、失败回滚+退避、证据三源（delta→流水→OAuth 回调 checked_in 绑账号键，04:4714）。流水核验 `verifyReloginCheckinLog`（04:4741）：`/api/log/self` 分页、type=4 且含签到词、排除失败/撤销、站时钟折算今日、币种对不上只认已签不记金额、同行去重。重登型站方 checked_in 标志不可信、禁单源落戳（01:3741、3817）。

发现链 `discoverCheckin`（04:3088）：已教页 > 公开配置菜单（/api/status 或 /api/v1/settings/public）> sitemap/robots/openapi 候选 > 家族状态端点电池（只 GET、双信号确认）> 登录页链接挖掘（破坏性词黑名单）> 路径字典。学到的接口过状态查询分类器才许回放（03:4337-4478：路径/query/body 词元判别，GET 只认 claim 型）。

### 2.4 余额 / 模型字段链

余额入口分四路（03:2887 refreshStation）：系统令牌（NewAPI/Veloera）→ Web 会话 `fetchSessionAuto` → 模型列表 → 钥通道补位。钱包与钥额度两口径分开存（live.balance vs live.keyQuota），旧余额回填带 stale 标记不冒充新鲜（03:2866）。

- **generic/chatgpt2api**：profile 的 `balance_points→points→balance`、check-in 的 `balance_points/reward_points`，积分制 dispType=POINTS（03:45-100）。通用深挖 `extractDeepGenericBalance`（03:101）：积分键 11 个（balance_points/remaining_credits/…/remain_quota）、法币键 5 个（available_balance/…/balance）、子对象键 10 个递归 ≤4 层、currency 字段、非零优先、零值兜底不短路、无身份字段的余额须已有会话才认（防公开统计冒充）。资料端点 18 条候选（03:176）。DOM 兜底：离屏渲染读 value/unit/label/checkedIn（03:129）；`/profile` 页正则"账户余额…$数"（03:365，注释明说咬死文案、失效静默）。
- **货币/换算**：`/api/status` 的 quota_per_unit（当日缓存、缺省 500000）、quota_display_type（USD/CNY/TOKENS/CUSTOM/POINTS/REQUESTS）、usd_exchange_rate、custom symbol/rate（01:3310 dispCur、3397 applyStatusData；03:1741 quotaUnitFor）。Sub2 恒 USD，VoAPI 按 UserInfo currency。内部 USD 基准、展示换算，TOKENS 显示原始 quota。
- **钥通道**（凭钥直查，03:1590 起）：NewAPI `/api/usage/token/`（total_granted/used/available÷QPU，user_quota.total_available 为钱包）；账单对 `/dashboard/billing/subscription+usage`（hard_limit_usd、total_usage÷100、1e8=无限、CNY 折回、CUSTOM 只验活不记金额）；Sub2 `/v1/usage`（isValid、quota{remaining/used/limit} 或 remaining+planName 含钱包/wallet 认钱包、-1 无限、usage.today/total 的 actual_cost 链）+ `/v1/sub2api/billing` 只作有效性；OpenRouter `/api/v1/credits`（total_credits−total_usage）→`/api/v1/key`（limit_remaining）；DeepSeek `/user/balance` 的 balance_infos 数组挑 CNY（total/granted/topped_up）；SiliconFlow `/v1/user/info`（totalBalance 或 balance+chargeBalance 求和，域名定币种）；Moonshot `/v1/users/me/balance`（available/voucher/cash，域名定币种）。被拒判定只认带无效语义的 401/403（03:435 keyRejectSemantics），封禁语义单列（03:408）。
- **模型**：钥路 `/v1/models`（多钥顺延、UA 池重试学 UA、x-api-key 兜底、无钥站 `/api/tags`，03:440）；字段链 `extractModelIdsFromJson`（03:589）：数组/data/items/models/list/map 形、available_model、id/model_name/model/name、usable_group 与 enable_groups 分组过滤、元数据键黑名单、available/enabled=false 排除。智能拉取 `fetchModelsSmart`（03:738）：按家族排会话候选（Sub2 /api/v1/models+/api/pricing+/api/models；VoAPI /api/user/models+…；NewAPI /api/user/models→available_model→pricing→models）+ 公开候选，密钥目录源保护（临时失败不回退公开表覆盖）。
- **取钥**（schema 未覆盖，见缺口）：列表分页 ≤10 页、三信封形、掩码判定、NewAPI batch/keys→逐把 /key、VoAPI 逐把 reveal、复制流令牌页候选 8 条+DOM/剪贴板捕获、跨站钥防串站（03:1116-1613）。红线：只取已建好的钥、绝不创建、掩码不入库。

### 2.5 Auth / 请求头

- 凭据形态：API Key（多把+keyMeta 三态/分级）、系统访问令牌（原样 Authorization + New-Api-User）、Web 会话（webToken Bearer / webAccessToken 刷新换取 / 纯 Cookie / LS 快照）。`acctAuthMode`（01:2657）key>token>login。
- 家族头：New-Api-User（+Veloera-User）、chatgpt2api 签到 Origin/Referer、visit 带 Bearer+uid（04:557）。
- 自定义头：敏感头（authorization/cookie/*token*/*key* 等）分流进原生安全区、绝不明文落盘（03:1614-1740）；自定义 UA 优先于 UA 池。
- 客户端身份头 + UA 池：/models 撞 client_not_allowed 类拦截时换 UA 重试并持久化学到的 UA（03:440/2065，buildClientIdentityHeaders 在他模块）。
- 登录回传消费（03:3475）：探针 hits 里新鲜用户对象路径 7 条（/api/user/self、/api/v1/auth/me、/auth/status、/api/user/profile、/api/auth/session、/api/auth/me、/api/me）优先于 LS 快照；身份字段 id/uid/user_id/email/username/display_name；LS 快照只留鉴权相关键（03:1504 filterLsSnap）。
- 录制 ckApi 模板变量现行实现把 access_token/api_key 等渲染进 URL/body/headers 的 JS 字符串（04:3870）——**站型包绝不能照抄**，必须原生代注（定稿铁律 2）。

## 三、79 单元映射表（纸面映射到 schema）

判定列：D 声明式 / P 页面原语 / S 脚本 / K 留内核。"字面版"列 = 定稿 schema 要点字面是否够表达（✓ 够 / △ 需补缺口语义 / — 不适用）。

### 3.1 判定与匹配（F，10）

| ID | 单元（位置） | schema 落点 | 判定 | 字面版 |
|---|---|---|---|---|
| F1 | stationFamily 默认偏向（03:2048） | match/detect 仲裁 | K | — |
| F2 | fetchSessionAuto 试组顺序/落戳/错误优先级（03:2809） | detect 引擎 | K | — |
| F3 | Veloera 子型判定（04:3514） | match.detect（可表达，家族留内核） | K | — |
| F4 | chatgpt2api detect /auth/status（03:52） | match.detect + auth 身份提取 | D | ✓ |
| F5 | generic profile 18 候选端点+身份守卫（03:176） | metrics 候选请求列表 | D | △ 无候选/fallback 语义 |
| F6 | webdom 渲染 DOM 余额（03:129） | fallbackPageSteps.readDomBalance | P | △ 原语未列 |
| F7 | webonly 首页跳登录判定（03:282） | page goto+waitSelector/URL 判定 | P | ✓ |
| F8 | providerKind 域名判定（01:2580） | match.domains | D | ✓ |
| F9 | cookie-only transportResolved（03:3599） | 原生传输 | K | — |
| F10 | loginPath 版本/域名条件（01:3417/3397） | auth.loginPath + detect 提取 | D | △ 条件提取未明示 |

### 3.2 Auth 与取钥（A，13）

| ID | 单元 | schema 落点 | 判定 | 字面版 |
|---|---|---|---|---|
| A1 | Bearer/Cookie 占位代注 | auth.vars + defaultHeaders | D | ✓ |
| A2 | New-Api-User/Veloera-User 头 | auth.defaultHeaders `${auth.uid}` | D | ✓ |
| A3 | 系统令牌原样 Authorization | auth 模式声明 | D | ✓ |
| A4 | NewAPI 会话刷新换 access_token | 会话生命周期（02） | K | — |
| A5 | Sub2 refresh token 保活 | 会话生命周期（06） | K | — |
| A6 | 自定义头/敏感头分流 | permissions + 原生 vault | D | ✓ |
| A7 | UA 池重试+学 UA+身份头 | 通用抗拦截引擎 | K | — |
| A8 | x-api-key+anthropic-version 兜底 | auth 备选 profile | D | ✓ |
| A9 | 钥列表分页+三信封形（03:1147） | keys 段（schema 无） | S | △ 无分页/迭代 |
| A10 | 掩码 unmask/reveal 逐把（03:1258/1302） | keys 段 | S | △ 无 foreach |
| A11 | 复制流令牌页候选+捕获（03:1543） | page.extractKeys | P | △ 原语未列 |
| A12 | LS 快照过滤/身份提取（03:1504/3475） | auth.vars 原生受限读 | K | — |
| A13 | 无钥/本地引擎模式（01:2562） | auth.mode=none | D | ✓ |

### 3.3 余额与模型（M，17）

| ID | 单元 | schema 落点 | 判定 | 字面版 |
|---|---|---|---|---|
| M1 | chatgpt2api 积分余额链（03:66） | metrics.balance paths+unit | D | ✓ |
| M2 | generic 深挖字段链（03:101） | metrics 同义 paths | D | △ 递归/非零优先/身份守卫未明示 |
| M3 | /profile 正则余额（03:365） | page.readText+regex | P | △ 原语未列 |
| M4 | DOM 余额 unit/label（03:129） | page.readDomBalance | P | △ 同 F6 |
| M5 | status 货币/换算率配置（01:3397） | metrics.config 提取 scale/currency | D | △ 配置派生 scale 未明示 |
| M6 | 单位/币种声明（POINTS/TOKENS/CUSTOM/法币） | metrics.currency/unit | D | ✓ |
| M7 | 钥通道 NewAPI usage/token（03:1758） | metrics 钱包/钥额度双口径 | D | ✓ |
| M8 | 账单对派生剩余/哨兵无限（03:1802） | metrics 派生式 | D | △ 算术/哨兵未明示 |
| M9 | Sub2 usage 钱包识别（03:1850） | metrics + 字符串包含判定 | D | △ contains/-1 哨兵未明示 |
| M10 | OpenRouter credits/key（03:1918） | metrics paths | D | ✓ |
| M11 | DeepSeek 数组按币种挑（03:1945） | metrics 数组选择 | D | △ selectBy 未明示 |
| M12 | SiliconFlow 求和兜底（03:1963） | metrics 派生式 | D | △ sum 未明示 |
| M13 | Moonshot 余额链（03:1981） | metrics paths | D | ✓ |
| M14 | 模型钥路 /models+/api/tags（03:440） | metrics.models 请求 | D | ✓ |
| M15 | 模型字段链+分组过滤（03:589） | metrics.models | S | △ map 遍历/分组逻辑 |
| M16 | 模型会话/公开候选端点（03:738） | metrics.models 候选列表 | D | △ 候选语义未明示 |
| M17 | stale 回填/双口径/锚点守卫（03:2866） | 内核记账纪律 | K | — |

### 3.4 签到直调与证据（C，15）

| ID | 单元 | schema 落点 | 判定 | 字面版 |
|---|---|---|---|---|
| C1 | Sub2 A 式（04:2848） | checkin pipeline（家族留内核） | K | — |
| C2 | Sub2 B 式（04:2896） | 同上 | K | — |
| C3 | 状态字段语义 parseCkStatusData（04:2714） | checkin.status 表达式 | D | △ 日期/优先级/strongUnchecked 未明示 |
| C4 | NewAPI 签到（04:3596） | 家族留内核 | K | — |
| C5 | Veloera 签到（04:3525） | 家族留内核 | K | — |
| C6 | NewAPI fork 变体路径（04:3454） | checkin pipeline 变体链 | D | ✓ |
| C7 | VoAPI 签到（04:3691） | 家族留内核 | K | — |
| C8 | chatgpt2api 签到（03:304） | checkin pipeline | D | ✓ |
| C9 | 录制/手填 ckApi 模板+okMatch（04:3913） | checkin pipeline 原型 | D | ✓ |
| C10 | 学到接口状态查询分类器（03:4337） | 安全分类 | K | — |
| C11 | 已签文本严格判定（01:2234） | evidence 内核裁定 | K | — |
| C12 | Rust 回包解析 | 内核 | K | — |
| C13 | WAF 网页通道重试/POST 不重发（04:3418） | 传输层 | K | — |
| C14 | 签到入口发现链（04:3088） | 通用发现引擎 | K | — |
| C15 | 触发检测 dry/live 分级（04:741） | 检测编排 | K | — |

### 3.5 页面签到（P，9）

| ID | 单元 | schema 落点 | 判定 | 字面版 |
|---|---|---|---|---|
| P1 | 页面 hint sel/text 点击（03:4305） | fallbackPageSteps goto/click | P | ✓ |
| P2 | 菜单步骤 ≤4（03:4219） | page steps 序列 | P | ✓ |
| P3 | anchor/region/framePath（03:4122-4180） | click 定位增强 | P | △ 原语参数未列 |
| P4 | dry 探针判定分级（04:195/354） | page dry 模式 | P | △ 未列 |
| P5 | 安全验证可见 relay（04:4073） | page waitChallenge+click | P | △ 未列 |
| P6 | 离屏优先策略（04:4667） | 执行策略 | K | — |
| P7 | 路径失效自动重学（04:4433） | 学习引擎 | K | — |
| P8 | teach 落盘/手填保护（03:4479） | 学习引擎 | K | — |
| P9 | 页面 net 证据面（04:4492） | evidence 内核裁定 | K | — |

### 3.6 首访/重登/编排（V+X，15）

| ID | 单元 | schema 落点 | 判定 | 字面版 |
|---|---|---|---|---|
| V1 | 首访 GET 序列（04:3751 阶段1） | checkin.mode=visit + pipeline | D | △ visit 模式未列 |
| V2 | 首访阶段2 退出重登 | 重登内核 | K | — |
| V3 | 重登模式 OAuth/密码（01:773） | checkin.mode=relogin 声明+内核执行 | K | — |
| V4 | 重登证据三源（04:4714） | evidence 内核裁定 | K | — |
| V5 | 流水证据扫描（04:4741） | evidence.log 声明+内核扫描 | K | — |
| V6 | 冷却/退避/回滚（04:69/4824） | 会话生命周期 | K | — |
| V7 | 种子域名迁移默认（01:3752） | match+默认配置 | D | ✓ |
| V8 | 种子站配置形状（01:2869） | manifest 默认值 | D | ✓ |
| V9 | expired 静默恢复重试（04:5060） | 编排 | K | — |
| V10 | 防重守卫/ckGuardDecision（04:112） | evidence 内核 | K | — |
| V11 | 模式顺序/冲突优先级（04:429/570） | 编排（包可声明偏好） | K | — |
| V12 | 前后台执行策略 | bgCapable 声明+内核策略 | K | — |
| X1 | 签到延迟/关闭声明（03:4298） | checkin.delay/disabled | D | △ 未列 |
| X2 | 多账号同源锁/会话切换（01:2113） | 内核 | K | — |
| X3 | WAF/封禁/被拒语义分类（03:408/435/1614） | 内核分类 | K | — |

## 四、覆盖率数字（实证口径）

| 口径 | D 声明式 | P 页面原语 | S 脚本 | K 内核 | D+P |
|---|---|---|---|---|---|
| 全量 79 | 31（39.2%） | 10（12.7%） | 3（3.8%） | 35（44.3%） | **41/79 = 51.9%** |
| 非内核候选 44 | 31（70.5%） | 10（22.7%） | 3（6.8%） | 0（按定义剔除） | **41/44 = 93.2%** |
| 字面 schema 版（候选 44 内） | 19（43.2%） | 3（6.8%） | 其余 22 需补语义或脚本 | — | **22/44 = 50.0%** |

字面版降级明细（△ 共 19 个 D/P 单元）：D 降 12 个（F5、F10、M2、M5、M8、M9、M11、M12、M16、C3、V1、X1），P 降 7 个（F6、M3、M4、A11、P3、P4、P5）。这些不是做不到，而是定稿 schema 要点还没写明语义；补齐后回到 41/44。S 的 3 个（A9 分页、A10 foreach、M15 map 遍历）若 Phase 1 愿意加受限分页/迭代原语也可转 D，但那已接近脚本表达能力，须单独过安全评审，不建议为凑覆盖率硬加。

**不能得出的结论**：野生新站里多少能被包覆盖——无站点普查分母；新魔改站的未知变体（新字段名、新验证形态、新登录流）不在 79 单元内。93.2% 是"已知机制纸面可表达率（补齐缺口后）"，不是接入成功率，更不是真机验证率。Phase 1 至少真实接入 1–2 个标杆并真机验证后，才有资格谈任何对外数字（与定稿一致）。

## 五、具名样本与种子站映射

14 例具名特判/魔改（providers 四家合并计 1 例，避免灌水）：

| 样本 | 包能声明的部分 | 仍压在 | 归类 |
|---|---|---|---|
| chatgpt2api（image.a-j.app 类） | detect/余额/签到/模型全链 | 通用证据守卫 | D |
| YeeMagine/NextAuth 类 | 资料候选端点+身份/余额链 | — | D |
| murk 类 CNY 站 | status 货币配置 | — | D |
| 官方 providers（OpenRouter 等） | 钥通道余额（无签到） | — | D |
| omniai | ckPage 默认页 | Sub2 家族内核+页面 | D+P |
| casa | /redeem 页 | NewAPI 家族+WAF 页面兜底 | D+P |
| 星驰 | 分域 match+签到页 | Sub2 家族内核 | D+P |
| AIcodex 类 | needVisible 声明 | 离屏优先策略+可见 relay | D+P |
| LiZi 类 | 自定义词/区域/frame 声明 | 原生点击判定体系 | D+P |
| OneHub/DoneHub | 信封变体 | 分页迭代（S） | D+S |
| freegg | visitCk+loginPath 声明 | 首访阶段2 重登内核 | D+K |
| AgentRouter | reloginCk+uid 头声明 | OAuth 重登+流水证据内核 | D+K |
| ps.air-outer.com | relogin 默认声明 | 同上 | D+K |
| TokenFuture | 状态字段变体 | WAF 传输通道内核 | D+K |
| wududu.edu.kg | loginPath | 签到类型无证据，未核实 | 不计入分子 |

注：上表实际 15 行，wududu 证据不足剔出分母后为 14 例：D 4 例、D+P 5 例、D+S 1 例、D+K 4 例。D+P = 9/14 = 64.3%。

种子 5 站：星驰（Sub2+P）、casa（NewAPI+P）、freegg（visit+K）、AgentRouter（relogin+K）、omniai（Sub2+P）——配置可声明 5/5，纯包单独搞定 0/5。种子站本就是家族+特殊模式的组合，包对它们的增量价值是把默认配置从迁移代码搬进 manifest，不是替换执行。

## 六、Schema 缺口（按 Phase 1 阻塞程度）

### P0：不补则标杆站都写不全

- **G1 多源 match**：site 与 api 分域（星驰 apiHost、Sub2 钥列表走 apiHost、ckApi 允许 apiHost 同源）是现行常态。match 须区分 `origins: {site, api, auth?}` 角色，白名单按角色校验；只写 domains 一组会把 api 域请求误拦或放宽。
- **G2 detect 语义**：现行判型是带凭据试组（fetchSessionAuto），定稿要求匿名 detect。匿名探针区分不了"端点在但要登录"的家族变体（如 Sub2 A/B、fork 路径）。须定义：域名命中后允许带占位凭据的 detect 请求（仍原生代注、只读 GET、限次），以及 detect 结果与 adapterResolved/genStyle/checkinStyle 存量落戳的迁移/共存规则。
- **G3 checkin 模式枚举**：schema 只有 pipeline+fallbackPageSteps，缺 `mode: api|page|visit|relogin|visible` 及模式间顺序/降级条件（页面明确未提交才降级、visit 不压页面/接口、relogin 最高优先、needVisible 只作用页面）。freegg/AgentRouter 标杆包无处声明自己是首访/重登型。delay/disabled 声明（X1）一并补。
- **G4 pipeline 变体链语义**：状态先行、POST 404/405 ambiguous 须复核状态明确未签才许试下一变体、409/已签文本、enabled/can_check_in=false 不落戳不提交、GET 领取型同样上守卫。现行 ckApi 模板与家族流都靠这套纪律防双提交，pipeline 若只写"多步 extract/okWhen"会把纪律丢掉。须把变体链做成内核执行的声明式结构（variants[] + 每变体 status/claim/okWhen/alreadyWhen），而不是让包自由编排 POST 顺序。
- **G5 evidence 扩展**：定稿只有 requireBalanceDelta/confirmByStatusRecheck/rewardHintPath。缺：流水证据声明（log 端点+type+关键词，扫描裁定留内核，V5）、OAuth 回调 checked_in（V4）、canClaim=false≠已签、strongUnchecked 解锁守卫、奖励金额币种/quota 折算口径、页面强文案证据等级。包只能声明证据来源，认定权仍归内核（铁律 3）。
- **G6 页面原语补全**：现行 hint 的 anchor(kw/ctx/pos)/region/framePath/steps/delay/dry/needVisible/resume 均不在定稿原语表（goto/dismissModal/input/click/waitSelector/waitNetwork）。须补：click 的定位参数（text exact 优先/selector/anchor/region/framePath，复用现有判定体系）、waitChallenge（等验证信号）、dry 探针、readDomBalance/readText、extractKeys（复制流）。反之 dismissModal/input 在现行三文件内无对应使用（密码输入走原生 vault 桥），保留须注明是为未来站预留且 input 必须原生直操 DOM（定稿已要求）。
- **G7 bgCapable 二值不够**：现行是分模式策略——直调可后台、页面首次手动后离屏后台、重登后台静默、可见验证通知打开。须改 per-mode 枚举（如 `bg: {api:true, page:'offscreen-after-manual', relogin:true, visible:'notify'}`），且包声明只能收紧不能放宽内核策略。

### P1：不补则一批 D 单元落不了地（字面版降级的 19 个）

- **G8 候选端点列表**：metrics/checkin/detect 都需要"候选请求按序试、404/absent 换下一、needLogin 短路"的 fallback 语义（F5、M16、模型候选）。须定义 absent/needLogin/error 三态如何影响候选推进，防把 401 当 absent 乱试。
- **G9 字段提取表达力**：递归子对象搜索（M2）、数组按字段挑选（M11 balance_infos 挑 CNY）、求和/派生（M8 hard−used、M12）、字符串包含判定（M9 planName 钱包）、哨兵值（1e8 无限、-1 无限）、零与 null 区分、身份字段前置守卫、配置派生 scale（M5 quota_per_unit 从 status 读）。表达式 DSL 须明确支持到哪一档，超出即 S，不许包作者用 okWhen 表达式偷渡算术。
- **G10 status 表达式语义**：today 字段优先于裸字段、日期字段与站今日比对、status 枚举集、can_check_in 三态（C3）。DSL 须有日期比较与字段优先级，或把 parseCkStatusData 做成内核提供的命名状态解析器供包引用（推荐后者，少造表达式语言）。
- **G11 双口径 metrics**：钱包 vs 钥额度、today/total/requests、granted/toppedUp、nativeCurrency vs display 换算、unlimited/expiresAt。定稿 metrics 只提 balance/models，钥通道四家+providers 的落账形状无处放。
- **G12 models 完整性**：候选源优先级（key>session>public）、源保护（key 目录不被公开表覆盖）、truncated 完整性、分组过滤（M15 的 S 部分可先只支持标准 data[].id，map 形留 Phase 2 并明示）。
- **G13 auth 补全**：loginPath 声明与版本条件（F10）、备选 auth profile（A8 x-api-key）、auth.mode=none（A13）、uid 来源声明（user 对象字段链）。会话刷新（A4/A5）明确划为内核，包只声明 refresh 形态枚举供内核选策略，不许包编排刷新请求。
- **G14 取钥段去留**：keys 列表/掩码/复制流（A9-A11）schema 完全没有。须拍板：Phase 1 明确不含取钥（家族内核+复制流继续），或新增 keys 段并接受分页/foreach 表达力与安全评审。不能默认"以后再说"——新魔改站接不进取钥，用户感知就是半残适配。
- **G15 用户配置与包的优先级**：现行手填/点选 ckPage/ckBtnText/ckApi 受保护、学到值可被覆盖、teach 覆盖有明示。包接管后须定义：用户手填 > 包 > 通用发现？包更新是否覆盖用户改动？StationConfig 单一生效源（定稿已提）须落到字段级清单（ckPage/ckApi/ckBtnText/visitCk/reloginCk/ckNeedVisible/checkinStyle/adapterResolved/genStyle 如何迁移到 pluginId/pluginVars、回落时如何还原）。

### P2：完整性

- **G16 失效与回落**：adapterResolved/genStyle/checkinStyle 是现行"学到的状态"，包失效（连续 404/字段全空，定稿已提被动遥测）回落到通用判定/家族时，这些落戳如何清/留，须与 ckFound/ckTriedAt 的发现缓存一并定义，防旧缓存遮蔽新包（现行 F1 教训）。
- **G17 跨源模板**：现行手填 ckApi 允许跨站发送（不带 Cookie/凭据变量）。站型包应禁止跨白名单源，或要求双域都在 match 内；不能把手填模板的宽容带进分发包。
- **G18 检测口径**：dry/未实测/真跑三级（C15）须映射到包的干跑与用户可见检测，visit/relogin 无 dry 形态、显式检测即真跑，包的"检测"按钮语义须逐 mode 定义，防假绿。

## 七、标杆站建议

按定稿"直调/首访页面/重登各至少 1"扩成可验收矩阵（真机验证、替换前后行为一致回归）：

| 类型 | 标杆 | 验证点 |
|---|---|---|
| 直调（声明式） | chatgpt2api 类站（image.a-j.app 型） | 匿名/带凭据 detect、积分余额、can_claim 三态、POST 一次守卫、expired、bg 执行、回落 generic |
| 直调变体 | NewAPI fork 路径站或 Sub2 B 式站（单元级，不做官方包） | 变体链 ambiguous 复核、checkinStyle 落戳迁移 |
| metrics-only | DeepSeek 或 OpenRouter | 数组挑选/派生剩余、币种、无签到声明、models 源保护 |
| 首访 | freegg | visit 声明、阶段1 delta/流水、阶段2 重登触发、loginPath、检测真访口径 |
| 页面 | omniai（/checkin/）+ LiZi 类自定义词站 | 页面优先降级、anchor/region/frame、dry 判定、离屏后台、重学 |
| 安全验证 | AIcodex 类 needVisible 站 | 离屏优先、waitChallenge、可见 relay、已点击不重提 |
| 重登 | AgentRouter | relogin 声明、OAuth 内核执行、流水证据、checked_in 标志不可信、冷却/回滚 |
| 魔改信封 | OneHub/DoneHub 类 | 信封变体、分页取钥去留（G14） |

wududu 只能作 loginPath 样本，其签到类型未核实前不作首访标杆第二例。密码重登、Linux.do 重登在三文件内只有模式代码、无具名站，标杆须从用户实际站单里选。

## 八、对 Phase 1 的建议（仅建议，未拍板）

1. 先补 P0 缺口（G1-G7）再写标杆包；否则 freegg/AgentRouter 包写出来也只是把模式标记换个存放处，执行仍全靠内核硬编码，验证不了 schema。
2. 覆盖率对外口径只许用"已知适配单元纸面可表达率"并带分母；85%–90% 继续不采纳为结论。
3. S 三个单元（分页/foreach/map 遍历）不为凑数进 Phase 1；取钥段去留（G14）单独拍板。
4. 标杆验收按类型矩阵真机跑，含回落与用户手填优先级（G15/G16），不只测种子站。
