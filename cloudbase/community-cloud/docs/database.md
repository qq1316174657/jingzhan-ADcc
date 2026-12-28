# 数据库集合设计（CloudBase 文档数据库）

共 8 个集合（v4.1.16 云册新增 ops_state；Phase2 新增 stationpacks，部署前须先建）。权限一律设为「仅管理员/云函数可读写」（控制台 → 数据库 → 集合 → 权限设置），
App 不直连数据库，只走云函数 HTTP 接口。所有时间字段为 ISO 字符串（UTC），便于 `since` 增量比较。

## stations（已上架站点）
| 字段 | 类型 | 说明 |
|---|---|---|
| _id | string | 系统生成 |
| name | string | 站名（投稿名，审核可改） |
| url | string | 站点地址（https，规范化后） |
| stationKey | string | 去重键：host(去 www)+非默认端口+path，方案无关；同域不同端口/子路径是不同站 |
| type | string | newapi / sub2api / unknown（以探测为准） |
| stationKind | string | charity 公益站 / paid 付费站 / unknown 未标注（分享者填写，添加者继承；未填不默认公益） |
| inviteUrl | string | 投稿人邀请链接（可选，可为空串） |
| inviteDomainMatch | boolean/null | 邀请链接与站点是否同主域；null=无邀请链接 |
| systemName | string | 探测到的站内系统名 |
| modelCount | number/null | /v1/models 公开可见时的模型数 |
| status | string | claim（投稿占位，确定性 _id=st_+sha256(stationKey)，不下发）/ listed / delisted |
| sourceSubmissionId | string | 来源投稿 id（claim 行即占位投稿） |
| listedAt / updatedAt | string(ISO) | 上架时间（claim 时为 null）/ 最近变更（增量拉取依据） |
| delistedAt / delistActorType / delistReason | string | 下架时间 / owner（本人删除同步下架）或 admin（管理员 delist）/ owner_delete 或 admin_delist；仅下架时写入，公开清单不下发 |
| lastAnnounceFetchAt / lastAnnounceError | string | 公告抓取状态 |
| registerCount | number | 被点击打开注册次数（同设备只计一次，registerClick 维护） |
| officialName / submittedName | string | 官方名（system_name/site_name/标题，无官方名不自动上架 C02）/ 投稿名（保留） |
| registerEnabled / registerState / registerMethods | boolean-null/string/array | 注册开放状态（C06）：open/oauth_only/closed/unknown + 方式列表；null=未明示（旧行） |
| claimedAt | string(ISO) | claim 行占位时间（C09 统一字段；旧行 claimCreatedAt 读时兼容、接管时清除） |
| lastClickAt | string(ISO) | 最近注册点击（C35：点击只写此字段，不刷 updatedAt） |

索引：`stationKey`（唯一语义由确定性 claim 行 _id 保证，approve 永不覆盖已上架行）、`status+updatedAt`（清单分页/增量）。

## activities（已上架活动分享，自定义分享通道）
| 字段 | 类型 | 说明 |
|---|---|---|
| title / description | string | 活动标题 / 说明（如支付宝 API 活动邀请注册得额度） |
| url | string | 活动/邀请链接（https，可为空串——只有邀请码时） |
| inviteCode | string | 邀请码（可为空串——只有链接时）；url 与 inviteCode 至少其一 |
| category | string | 兼容字段，恒为 activity（分类 UI 已删，与新站分享重复） |
| activityKey / titleKey | string | 同活动判定键：注册域路径（aff/尾斜杠/www 折叠）/标题去标点；下架复活与 3 条上限据此判 |
| expiresAt | string(ISO) | 有效期；listActivities 按 expiresAt>now 过滤，过期自动下架（免定时任务） |
| status | string | listed / delisted |
| sourceSubmissionId | string | 来源投稿 id |
| listedAt / updatedAt | string(ISO) | 上架时间 / 最近变更 |
| delistedAt / delistActorType / delistReason | string | 同 stations：下架时间 / owner 或 admin / owner_delete 或 admin_delist，公开清单不下发 |
| registerCount | number | 被点击打开注册次数（同设备只计一次；相同活动可多用户重复分享，各计各的） |

索引：`status+expiresAt`（清单+过期过滤）、`url+status`、`inviteCode+status`（重复检测）。

## submissions（投稿）
| 字段 | 类型 | 说明 |
|---|---|---|
| kind | string | station 站点投稿 / activity 活动投稿（同一审核流） |
| name / url / stationKey / type / note | string | 站点投稿内容（type 为投稿人自报；活动投稿 name=标题） |
| remark | string | 备注（长注册码等补充信息，上限 2048 字，完整保留不截断；站点/活动投稿均有，卡片显示可复制） |
| title / description / category / expiresAt | string | 活动投稿字段（kind=activity 时） |
| inviteCode | string | 活动邀请码（可选，与 url 至少其一；只有码时自动验转人工） |
| inviteUrl | string | 投稿人邀请链接（可选） |
| inviteDomainMatch | boolean/null | 同主域校验结果，false 时只能人工通过 |
| detectedType | string | 自动验站判型 |
| status | string | received（限频占位，验站中）/ pending / needs_human / approved / rejected / auto_rejected / deleted（本人删除）；只有 pending/needs_human 可审核，迁移走 CAS 条件更新 |
| listedId | string | 审核通过后上架的 station/activity id，状态回查据此判 listed/delisted/expired |
| verifyReport | object | 验站报告：checks[]、score、verdict、reasons、keywordHits、checkedAt |
| ipHash / deviceHash | string | HMAC 哈希（不存明文 IP/设备号），限频用 |
| deletedAt / deletedByType / deletedFromStatus | string | 本人删除时间 / owner / 删除前状态（approved=已上架后删、pending 等=审核中撤回）；仅本人删除时写入 |
| generation | number | 活动槽位接管代次（C25：留痕/活动 detId 带代次防撞旧行；接管清 reviewReason 等残留） |
| pendingEdit / editStatus / editReviewReason | object/string | 编辑待审版（与旧版隔离存储）/ received·pending·needs_human·approving·rejected / 编辑拒绝事实原因；已上架投稿编辑期间 status 保持 approved、旧实体照常展示，通过后原子替换并清 pendingEdit |
| editSeq / editCount / editTimestamps | number/number/array | 编辑代次（并发 CAS + baseEditSeq 冲突判定）/ 累计编辑次数 / 近一天编辑时间戳（限频） |
| registerCountBase（stations/activities） | number | 换网址编辑替换前的累计注册次数基数；展示总数 = base + 本实体 register_clicks 行数，待审期间新增注册继续累计 |
| ownerDeleteAuditPending | boolean | 本人删除留痕（reviews owner_delete）尚未落库时为 true（删除 CAS 时置位、留痕成功清除）；reviewQueue 已删除列表据此+留痕缺失判 auditPending |
| createdAt / updatedAt | string(ISO) | |

索引：`stationKey+status`（重复检测）、`status+createdAt`（审核队列）、
`ipHash+createdAt`、`deviceHash+createdAt`（限频计数）。

## announcements（公告）
| 字段 | 类型 | 说明 |
|---|---|---|
| kind | string | station 中转站公告 / activity 活动公告（活动审核通过时写入） |
| stationId / stationName | string | 所属站（活动公告 stationName=活动分享） |
| title / content | string | 已去 HTML、截断（content ≤4000 字） |
| publishedAt | string(ISO)/null | 站方发布时间（读不到为 null，不编造） |
| fetchedAt / lastSeenAt | string(ISO) | 首次抓到 / 最近仍在站上出现 |
| sourceUrl | string | 抓取来源接口 |
| dedupeKey | string | sha256(stationId+title+content)，去重；活动公告为 activity:<activityId> |
| activityId / expiresAt / status | string | 活动公告专用：关联活动、过期时间、listed/hidden（下架隐藏，定时清理删除） |

索引：`dedupeKey`、`stationId+fetchedAt`、`fetchedAt`（增量拉取）。

## reviews（审核留痕，只增不改）
| 字段 | 类型 | 说明 |
|---|---|---|
| submissionId / stationId / activityId | string/null | 对象（活动审核填 activityId） |
| action | string | approve / reject / escalate / delist / owner_delete（本人删除投稿） |
| reviewer | string | muse / human（须独立人工令牌）/ auto（系统内部，外部不可自报）/ owner（本人删除） |
| actorType / fromStatus / delisted | string/string/boolean-null | owner_delete 专用：owner / 删除前投稿状态（旧数据补写为 unknown）/ 是否同步下架上架实体（旧数据补写且下架者不明时为 null，不编造） |
| deviceHash / ipHash / deletedAt | string | owner_delete 专用：删除时设备/IP 的 HMAC（不存原文，仅管理员 reviewQueue recent_deletes 可见）/ 删除时间（=createdAt，旧数据补写取投稿 deletedAt/updatedAt） |
| _id | string | 确定性 rev_+sha256(action+对象 id)，防并行重复留痕 |
| rationale | string | 审核理由（必填，代码强制；只写原因不写拍板人，写入与读出双剥离） |
| reviewStatus / recordedAt | string | 留痕意图状态（C24：intent=状态变更前写入、recorded=完成；未终局意图重试可补写，队列 join 忽略 intent） |
| stationKey / activityKey | string | 拒绝墓碑键（C30：同站/同活动拒绝后不复活回队列） |
| createdAt | string(ISO) | |

索引：`submissionId+createdAt`、`createdAt`。

> 建索引：控制台 → 数据库 → 集合 → 索引管理，逐个加上面组合索引；
> 数据量小（站点百级、公告万级）时无索引也能跑，但限频/增量查询建议上线即建。

## register_clicks（注册计数防刷）
| 字段 | 类型 | 说明 |
|---|---|---|
| targetKey | string | `station:<id>` / `activity:<id>` |
| kind / targetId | string | 目标类型与 id |
| deviceHash / ipHash | string | 设备/IP 的 HMAC（不存原文） |
| idempotencyKeyHash | string | 客户端幂等键哈希（C35：响应丢失重试不重复计数；同键异目标冲突拒绝） |
| createdAt | string(ISO) | 点击时间 |

同 deviceHash+targetKey 只计一次（确定性 _id=clk_+sha256(targetKey+deviceHash)，并行点击只落一行）；另有同 IP 同目标/日、同设备跨目标/日、单目标/小时三道落行后排名上限，分享者自点不计；registerCount = 该 targetKey 行数，镜像回 stations/activities（只升不降、仅 listed 时）。活动投稿 _id 为确定性槽位 sub_+sha256(设备+活动键+槽位0..2)，并行 3 条上限由 insert-if-absent 保证。
索引：`targetKey+deviceHash`、`targetKey`。

## ops_state（限频桶 + 抓取锁，v4.1.16 新增，部署前先建集合）
| 字段 | 类型 | 说明 |
|---|---|---|
| _id | string | 确定性：rate 桶 ops_+sha256(key+窗口) / 抓取锁固定 id |
| kind | string | rate_bucket（reviewQueue 限频，C12）/ fetch_lock（公告抓取跨实例锁，C42） |
| count / windowStart / expiresAt | number/string | 桶计数（CAS 自增）/ 10 分钟窗口起止 |
| owner / lastStartedAt | string | 抓取锁持有者（随机串，过期可接管）/ 上次抓取开始（冷却依据） |

权限同上「仅管理员/云函数可读写」。旧桶行可定期清理（expiresAt 已过者），不清理也不影响正确性。


## stationpacks（Phase2 社区站型包，部署前先建集合）

独立集合，未审不可见：`listStationPacks` where 写死 `status:'listed'`。
字段：`packId/version/name/pack/hash/risks/requiresHuman/status(pending|needs_human|listed|rejected|delisted)/ownerHash/createdAt/updatedAt/listedAt/delistedAt/reviewReason`。
索引建议：`packId+status`、`status+updatedAt`。下架保留 tombstone 行供客户端卸载。
