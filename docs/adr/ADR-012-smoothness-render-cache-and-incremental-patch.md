# ADR-012：流畅度深度优化（SurfaceRenderPolicy / CredSnapshotCache / PersistPipeline / IncrementalListPatcher）
- **状态**：已采纳（Wave 7 落地）
- **决策**：1A 移除滚动区 7 处卡片与按钮实时 `backdrop-filter` 并启用列表 `content-visibility: auto`；2A `CRED_CACHE_TTL_MS=60000` + 写穿/锁屏/后台回执精准失效 + 空闲帧持久化合批；3A 网关实时日志增量头插 + 批量刷新总览 180ms 尾随合帧。
