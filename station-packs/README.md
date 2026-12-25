# 镜站 GitHub 站型包索引

综合 GitHub 成熟签到方式的方法模板索引，App「拉取 GitHub 站型包」从本仓
`station-packs/index.json` 拉取（raw 直连 + 镜像兜底），按用户已添加站点
的域名/家族自动转换为声明式站型包。

## 来源与许可证
- All API Hub（AGPL-3.0）：只借鉴站型分类与接口事实，不复制代码。
- anyrouter-check-in（BSD-2-Clause）：签到方法事实，保留出处。
- newapi-checkin：声明模式划分借鉴。
- New API / Sub2API / VoAPI / One API 上游：端点事实。

## 审核门（未审不可见）
条目进索引前必须人工审核；App 端再验 `reviewed=true`、`status=active`、
`sourceRepo` 白名单、模板 canonical SHA-256 哈希，任一不过整条拒绝，
未审条目在 App 内不可见不可装。下架写 tombstones（packId+version），
不要只删 items。

## 维护
改模板后跑 `node scripts/build-stationpack-index.mjs` 重新生成索引与哈希，
seq 递增。投稿走 PR，合并即审核通过。
