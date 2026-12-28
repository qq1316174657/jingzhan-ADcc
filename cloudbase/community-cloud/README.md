# 镜站分享 CloudBase 云函数包

站点清单 / 公告 / 活动分享 / 投稿（可带邀请链接）/ 自动验站 / 审核队列 / 投稿状态回查。Node.js 云函数，
密钥全走环境变量，代码里没有任何写死的密钥。方案说明见
`~/workspace/your_files/镜站-社区功能方案.md`，集合设计见 `docs/database.md`。

## 目录
```
lib/            共享逻辑（源头）：config/util/db/safeFetch/validate/keywords/profanity（违禁词）/verify/announcements/handlers/httpEvent
functions/      11 个云函数（Phase2 新增 submitStationPack/listStationPacks，只进包未部署）（各自带 _lib 副本，改 lib 后跑 sync-lib）
  fetchAnnouncements/  定时抓公告（config.json 带每 2 小时 timer 触发器；只认 timer/管理员令牌，带冷却）
  listStations/        GET 站点清单（分页/since 增量，含 inviteUrl）
  listAnnouncements/   GET 公告列表（stationId/since/分页；过期活动公告不下发）
  listActivities/      GET 活动分享清单（过期自动下架）
  submitStation/       POST 投稿站点/活动（不收密钥；限频/防刷/URL 与邀请链接校验/自动验站）
  submissionStatus/    POST 我的投稿状态回查（deviceId 证明归属，只回自己的，含 registerCount）
  registerClick/       POST 注册计数（同设备同目标只计一次防刷）
  deleteSubmission/    POST 删除自己的投稿（已上架同步下架）
  reviewQueue/         POST 审核（管理员令牌，human 另需人工令牌；list/approve/reject/escalate/delist + pack_list/pack_approve/pack_reject/pack_delist）
  submitStationPack/   POST 社区站型包投稿（永不自动通过，未审不可见，id 归属+版本递增）
  listStationPacks/    GET 已上架站型包（where 写死 listed）+ 下架 tombstone
scripts/        sync-lib.js（lib 同步到各函数）、check.js（全量 node --check）
test/           本地冒烟测试（内存 DB + 桩 fetch，不联网）
cloudbaserc.json  部署配置（envId 占位，部署前替换）
.env.example    环境变量清单（在控制台配置，不进仓库）
```

## 本地校验
```bash
node scripts/sync-lib.js   # 改过 lib/ 后先同步
npm run check              # node --check 全部 .js
npm test                   # 冒烟：投稿->审核->清单->公告去重/限频/邀请域名
```

## 部署（需先在控制台登录，当前登录已过期，待哥哥扫码后妹妹执行）
```bash
npm i -g @cloudbase/cli          # 若未装
tcb login                        # 扫码登录（选对账号）
# 1) 把 cloudbaserc.json 的 envId 改成目标环境 ID
#    建议新建独立环境，不要和 aiProxy 的小程序成长计划环境混用
# 2) 控制台建集合：announcements / stations / activities / submissions / reviews / register_clicks / ops_state / stationpacks（Phase2 新增独立集合，部署前先建）
#    权限设「仅管理员可读写」，按 docs/database.md 建索引
# 3) 部署函数（逐个或全部）
tcb functions:deploy fetchAnnouncements
tcb functions:deploy listStations
tcb functions:deploy listAnnouncements
tcb functions:deploy listActivities
tcb functions:deploy submitStation
tcb functions:deploy submissionStatus
tcb functions:deploy registerClick
tcb functions:deploy deleteSubmission
tcb functions:deploy reviewQueue
tcb functions:deploy submitStationPack
tcb functions:deploy listStationPacks
# 部署后逐个核对 11 个函数执行超时均为 60 秒（上传 zip 不改超时，默认 3 秒会强杀投稿）
# 4) 控制台给每个函数配环境变量（见 .env.example），至少：
#    COMMUNITY_ADMIN_TOKEN / COMMUNITY_IP_SALT / COMMUNITY_HUMAN_TOKEN（长随机串，只存控制台；
#    HUMAN_TOKEN 与 ADMIN_TOKEN 必须不同、只给人工保管，不给自动化审核流程）
# 5) 控制台 -> 云函数 -> HTTP 访问服务：给下面 7 个函数开 HTTP 路径，
#    路径后缀必须与函数名一致（App 按 基础地址+/函数名 调用）：
#      /community/listStations      -> listStations
#      /community/listAnnouncements -> listAnnouncements
#      /community/listActivities    -> listActivities
#      /community/submitStation     -> submitStation
#      /community/submissionStatus  -> submissionStatus
#      /community/registerClick     -> registerClick
#      /community/deleteSubmission  -> deleteSubmission
#      /community/submitStationPack -> submitStationPack
#      /community/listStationPacks  -> listStationPacks
#    云函数已自带 CORS 头与 OPTIONS 预检处理，控制台无需再配跨域。
#    reviewQueue / fetchAnnouncements 不开公网 HTTP：reviewQueue 只用 SDK 调用；
#    fetchAnnouncements 只认定时器事件或管理员令牌（手动触发带 {adminToken, force:true}），
#    即使误开 HTTP 路径，匿名请求也会被 401 拒绝。
# 5b) App 里填接口地址：镜站 -> 分享（接口地址预置，普通用户无需填）
#     https://<环境域名>/community -> 保存并拉取（演示数据消失即通）
# 6) 确认 fetchAnnouncements 的 timer 触发器已生效（config.json 随包部署，
#    控制台核对一次触发器列表；没生效就在控制台手动建每 2 小时定时触发）
# 7) 冒烟：curl -i 清单接口（应带 access-control-allow-origin）-> OPTIONS 预检 204 ->
#    投稿一个测试站 -> reviewQueue list/approve -> 清单可见 -> submissionStatus 回查为 listed
```

## 接口速览
- `GET listStations?page=1&pageSize=20&since=<ISO>&type=newapi`
  → `{ok,data:{items:[{id,name,url,type,inviteUrl,systemName,modelCount,listedAt,updatedAt}],page,pageSize,total,serverTime}}`
- `GET listAnnouncements?stationId=&since=&page=&pageSize=`
- `GET listActivities?page=&pageSize=&category=`（过期活动自动下架）
  → `{ok,data:{items:[{id,title,description,url,remark,expiresAt}],page,pageSize,total}}`
- `POST submitStation {name,url,type,stationKind?,note?,remark?,inviteUrl?,deviceId?}`（禁止任何 key/token 字段，
  remark/邀请链接里的密钥形态与 auth/access_token 参数也拒；stationKind 不填为 unknown，不默认公益）
  → `{ok,data:{accepted,submissionId,status}}`；status: listed(自动通过)/pending/needs_human(转人工)
- `POST submitStation {kind:'activity',title,description,url,remark?,expiresAt,deviceId?}` 活动投稿，同上
- `POST submitStation {editSubmissionId,deviceId,baseEditSeq?,...新字段}` 编辑重审（复用投稿端点）：
  deviceId 须与原投稿归属一致。已上架投稿旧内容不先下架，新内容隔离待审
  （pendingEdit/editStatus），自动/人工审核通过后原子替换（官方名随新版更新），
  拒绝旧版原样保留并回 editReviewReason；待审/已拒绝投稿原地重跑全流程。
  注册次数全程保留（换网址时 registerCountBase 接续）。每条投稿编辑限频
  COMMUNITY_EDIT_PER_HOUR/DAY。reviewQueue list 的待审编辑带 isEdit +
  edit.old/new/changedFields，approve/reject 同 id 自动路由到编辑版。
- `POST submissionStatus {deviceId,ids:[submissionId...]}` → `{ok,data:{items:[{submissionId,kind,status,message}]}}`；
  status: pending/needs_human/listed/rejected/auto_rejected/delisted/expired；别人的投稿不返回
- `POST reviewQueue {action,adminToken,submissionId?,stationId?,reviewer,rationale,humanToken?}`
  action: list/approve/reject/escalate/delist；approve/reject/escalate 必须带 rationale。
  reviewer 只能 muse/human（auto 为系统内部）；reviewer=human 必须另带独立人工令牌
  （x-human-token 头或 humanToken 字段），只拿管理员令牌自报 human 会被拒。
  邀请链接域名与站点不一致的投稿（approve 时按链接实时重算，不信存量标记），
  muse 会被拒（403），只能 human+人工令牌通过。
- `fetchAnnouncements`：timer 触发（无入参）或管理员令牌手动触发
  `{adminToken, force?:true}`；匿名/HTTP 伪造 timer 一律 401；10 分钟冷却（force 跳过）。
  返回 `{stations,seen,inserted,removedExpired,removedStale,failures}`。

## 安全要点
- 投稿不收密钥：字段名含 key/token/secret/password 直接拒；备注/说明里的 sk-/Bearer/JWT、
  「key:/令牌：/密码 xxx」等带标签密钥（零宽/全角/百分号编码混淆先归一化再扫）也拒；
  邀请/活动链接 query 与 fragment 里任何含 key/token/auth/secret/session 等片段的参数名
  （secret_key、session_id、accessToken…）都拒，aff/invite_code 邀请参数正常放行。
  上架前 approve 时再扫一遍，公开列表/公告读时再脱敏一遍（存量行与站方公告也不漏）。
- 审核状态机 + CAS：只有 pending/needs_human 可 approve/reject/escalate，所有状态迁移走
  条件更新（where+status），并行 approve/reject/删除/下架只有一个赢家；重复 approve、
  approve 后 reject 都 409；下架后重新投稿不能复活。站点投稿先抢确定性 claim 行
  （stations 集合 status=claim），同站并行投稿只有一个进队列，approve 永不覆盖已上架
  行的邀请链接（防邀请劫持）。活动/公告/审核留痕/注册计数行同理用确定性 _id 防重复。
- 限频：先落投稿行再按窗口排名（排名查询截断时 fail-closed 拒绝）；客户端 IP 只认
  网关 sourceIp / XFF 最后一跳，轮换 XFF 首段和 deviceId 不能换新额度；同人同活动
  上限 3 条同样是落行后排名，并行刷不破。
- 验站/抓公告走 SSRF 防护：只 https、DNS 解析后拒私网/回环/元数据地址、重定向逐跳复检、
  超时与响应大小上限；探测不带任何凭据。
- 限频按 IP/设备号的 HMAC 哈希计数，不存明文；另有全局熔断与蜜罐字段。
- reviewer=human 必须带独立人工令牌（与管理员令牌不同、只给人工保管），自动化拿着
  管理员令牌自报 human 绕不过异域邀请的人工门；fetchAnnouncements 只认 timer/管理员令牌。
- 云审核自动通过（2026-12-22 用户定）：验站/验活动全过自动上架并留痕（reviewer=auto）；违禁/广告/钓鱼词、短链、异域邀请、超时等一律转人工队列，绝不自动上架也不自动拒绝；妹妹定时巡查队列与已上架内容，违规下架。COMMUNITY_AUTO_APPROVE=false 可切回全人工。

## P1 批二子批 C 修复（2026-12-22）
- 注册计数防刷：同 IP 同目标每日上限、同设备跨目标每日上限、单目标每小时全局上限
  （均落行后排名，设备轮换并行刷不破）；分享者自点不计；下架竞态回滚点击行。
- 活动 3 条上限：确定性槽位行（设备+活动键+槽位）insert-if-absent 并行单赢家，
  设备 3 条 + IP 5 条双身份（轮换 deviceId 不换额度）；同活动判定规范化
  （aff/尾斜杠/www/utm 折叠、标题去标点空格），下架活动子域改写也不能复活。
- 下架复活：站点按注册域拦截（子域/www/尾斜杠/端口改写均拒），活动按活动键+注册域路径拦截。
- 删站/下架撤公告：全量分页隐藏（>500 条不漏）、公告列表按站点状态过滤、
  定时抓取清理非上架站公告。
- 站方内容未过审筛查：systemName 与公告过密钥/违禁词/钓鱼拦截词筛查，
  公告每站条数上限（默认 20）、未来发布时间钳制、异域重定向公告不收。
- 违禁词绕过：零宽/emoji 分隔、拼音声调、繁体、sb/s b 等均命中；
  拉丁词整词匹配不误伤 shabby/shiitake。
- 邀请同域判定带公共后缀表（github.io/pages.dev 等平台租户互为异域），
  邀请链接重定向终点复检（同域 302 到异域按异域处理）。
- 明示不静默：站点地址剥 query/fragment、站名/标题/说明/备注截断均在投稿
  响应 warnings + message 明说；审核理由超长直接拒不截断留痕。
- 管理员/人工令牌 HTTP 只认 header（body 令牌进日志，SDK 直调仍可 body）；
  reviewQueue 失败/总量限频；公开列表深分页上限（skip>10000 拒）；
  approve 复验：活动已过期拒、验站报告超 7 天 Muse 不可凭旧报告通过（人工可）。
