'use strict';
const crypto = require('crypto');
const net = require('net');
const config = require('./config');
const { getDb } = require('./db');
const { parseEvent, ok, fail, preflight } = require('./httpEvent');
const { validateSubmission, validateActivitySubmission, hasSecretText, hasSecretUrl } = require('./validate');
const { checkUrlShape, isPrivateIp } = require('./safeFetch');
const { verifyStation, verifyActivity, cleanSystemName } = require('./verify');
const { findProfanity } = require('./profanity');
const keywords = require('./keywords');
const { fetchStationAnnouncements, cleanAnnouncementText, announcementTitle, announcementSummary } = require('./announcements');
const { nowIso, sha256, hmac, timingSafeEqualStr, stationKey, normalizeStationUrl, parseSince, pageParams, clampStr, sameSiteDomain, registrableDomain, activityKey, titleKey } = require('./util');

// Deterministic document id = insert-if-absent claim primitive. Used for
// the station claim row, listed activity/announcement/review/click rows so
// parallel calls cannot mint duplicates or overwrite each other's invite.
function detId(prefix, seed) { return prefix + sha256(seed).slice(0, 40); }
// registerCount 公开口径：缺字段/脏值兜底 0，字符串强转，永不负数小数。
function registerCountOf(ent) {
  const n = ent ? Number(ent.registerCount) : 0;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
async function insertIfAbsent(db, coll, doc) {
  try { await db.insert(coll, doc); return true; }
  catch (e) {
    const exist = doc._id ? await db.getById(coll, doc._id).catch(() => null) : null;
    if (exist) return false;
    throw e;
  }
}
// CAS: patch only if the row still matches `where`; true iff exactly one
// row transitioned. This is what makes approve/reject/delete/delist races
// resolve to a single winner instead of last-write-wins.
async function casWhere(db, coll, where, patch) {
  return (await db.updateWhere(coll, where, patch)) === 1;
}
function casStatus(db, coll, id, fromStatuses, patch) {
  return casWhere(db, coll, { _id: id, status: { $in: fromStatuses } }, patch);
}
// C09: the claim timestamp field name is defined ONCE here and referenced
// everywhere. The old code wrote claimCreatedAt but read claimedAt, so
// stale-claim takeover was dead code. Legacy rows may carry the old name;
// claimTs is the single read path that still understands them.
const CLAIM_FIELD = 'claimedAt';
function claimTs(row) {
  if (!row) return 0;
  return new Date(row[CLAIM_FIELD] || row.claimCreatedAt || row.createdAt || 0).getTime() || 0;
}
function claimStaleMs() { return (config.claimStaleMinutes || 15) * 60e3; }
// C07: 'dev-anon' is the app's shared fallback device id. It is not an
// identity: every endpoint that keys on deviceId refuses it outright.
function isDevAnon(v) { return typeof v === 'string' && v.trim() === 'dev-anon'; }
// C40: parameter type guards. Objects/arrays where a string/array-of-
// strings belongs (e.g. ids:[{$ne:null}]) are refused before any query.
function badStringField(body, name) {
  return body && body[name] != null && typeof body[name] !== 'string';
}
function stringArrayField(body, name) {
  const v = body ? body[name] : undefined;
  if (v == null) return { ok: true, value: [] };
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return { ok: false, value: [] };
  return { ok: true, value: v };
}
// C27/C31: cursor-style full scan in batches — no silent 500/1000 caps.
// Order must be total (primary + _id tiebreak in db.query, C33).
async function queryAllEx(db, coll, opts) {
  const o = opts || {};
  const batch = Math.min(o.batch || 500, 1000);
  const maxSkip = 20000;
  const rows = [];
  let truncated = false;
  for (let skip = 0; skip <= maxSkip; skip += batch) {
    const q = await db.query(coll, { where: o.where, orderBy: o.orderBy || ['createdAt', 'asc'], skip, limit: batch, skipCount: true });
    rows.push(...q.rows);
    if (q.rows.length < batch) break;
    if (skip + batch > maxSkip) { truncated = true; break; }
  }
  return { rows, truncated };
}
async function queryAll(db, coll, opts) {
  return (await queryAllEx(db, coll, opts)).rows;
}
// B11: batched prefix fetch respecting db.query's 1000-row per-call ceiling
// while preserving total count from the first batch.
async function queryPrefix(db, coll, opts) {
  const o = opts || {};
  const target = Math.max(0, Number(o.need) || 0);
  const orderBy = o.orderBy || ['createdAt', 'asc'];
  const batch = 1000;
  const firstLimit = Math.min(Math.max(target, 1), batch);
  const first = await db.query(coll, { where: o.where, orderBy, skip: 0, limit: firstLimit });
  const total = first.total;
  if (target === 0) return { rows: [], total };
  const rows = first.rows.slice();
  let lastLen = first.rows.length;
  let lastLim = firstLimit;
  while (rows.length < target && lastLen === lastLim && rows.length < total) {
    const take = Math.min(batch, target - rows.length);
    const next = await db.query(coll, { where: o.where, orderBy, skip: rows.length, limit: take, skipCount: true });
    if (!next.rows.length) break;
    rows.push(...next.rows);
    lastLen = next.rows.length;
    lastLim = take;
  }
  return { rows: rows.slice(0, target), total };
}
// C24: audit intent first. The review row is written (reviewStatus:
// 'intent') BEFORE the state change and finalised after it. If the
// finalise (or the process) dies, a retry of the same action finds the
// intent, finalises it, and succeeds — the old order (state first, audit
// after) made a failed audit permanently unrecoverable because the
// state machine rejected the retry. Latest-review joins ignore intents.
async function auditIntent(db, doc) {
  const inserted = await insertIfAbsent(db, 'reviews',
    Object.assign({}, doc, { reviewStatus: 'intent' }));
  if (inserted) return { state: 'intent', id: doc._id };
  const exist = await db.getById('reviews', doc._id).catch(() => null);
  if (exist && exist.reviewStatus === 'intent') return { state: 'intent', id: doc._id };
  // auditIntentVariant: same deterministic id but a different
  // action/rationale/target is a NEW audit event — the old recorded
  // row must not swallow the new reason. Same action+rationale retry
  // stays idempotent.
  const sameEvent = exist && exist.action === doc.action
    && String(exist.rationale || '') === String(doc.rationale || '')
    && String(exist.submissionId || '') === String(doc.submissionId || '')
    && String(exist.stationId || '') === String(doc.stationId || '')
    && String(exist.activityId || '') === String(doc.activityId || '')
    && String(exist.announcementId || '') === String(doc.announcementId || '');
  if (sameEvent) return { state: 'recorded', id: doc._id };
  const variantId = detId('rev_', 'auditIntentVariant:' + doc._id + ':' + doc.action
    + ':' + String(doc.rationale || '') + ':' + String(doc.submissionId || '')
    + ':' + String(doc.stationId || '') + ':' + String(doc.activityId || '')
    + ':' + String(doc.announcementId || ''));
  const vInserted = await insertIfAbsent(db, 'reviews',
    Object.assign({}, doc, { _id: variantId, reviewStatus: 'intent' }));
  if (vInserted) return { state: 'intent', id: variantId };
  const vExist = await db.getById('reviews', variantId).catch(() => null);
  return { state: vExist && vExist.reviewStatus === 'intent' ? 'intent' : 'recorded', id: variantId };
}
async function auditFinalize(db, id) {
  await db.updateWhere('reviews', { _id: id, reviewStatus: 'intent' },
    { reviewStatus: 'recorded', recordedAt: nowIso() });
}
function generationOf(sub) { return (sub && sub.generation) || 0; }
// Read-time secret redaction for public lists: submit-time scanning is the
// first line, but legacy rows / station-controlled fields must never leak
// a secret-shaped value through a public endpoint.
function cleanPublicText(v) {
  const s = v || '';
  // Read-time second line for legacy/station-controlled rows: secrets,
  // profanity and phishing block-words never surface publicly.
  return (hasSecretText(s) || findProfanity(s) || keywords.scan(s).blockHits.length) ? '' : s;
}
function cleanPublicUrl(v) { if (!v) return ''; return hasSecretUrl(v) ? '' : v; }

// Public reject/delist reasons state the reason only (user 2026-12-23):
// never who decided it. Strip decision-maker attributions deterministically
// at write time and again at read time for legacy rows, e.g.
// "邮箱注册已关闭（…，哥哥 2026-12-23 拍板下架）" -> "邮箱注册已关闭".
function cleanPublicReviewReason(v) {
  let s = String(v || '').trim();
  if (!s) return '';
  // Drop parentheticals that carry an attribution (the factual reason
  // outside the parentheses is what the submitter needs).
  s = s.replace(/[（(][^（）()]*[）)]/g, (m) =>
    /(拍板|哥哥|妹妹|用户.{0,6}(决定|要求|确认|同意)|管理员.{0,6}(决定|要求|确认)|人工(确认|决定|要求))/.test(m) ? '' : m);
  // Drop trailing attribution clauses: "…，哥哥 2026-12-23 拍板下架".
  s = s.replace(/[，,；;]\s*[^，,；;]*拍板[^，,；;]*$/g, '');
  s = s.replace(/[，,；;]\s*(哥哥|妹妹|用户|管理员|人工)[^，,；;]*(决定|要求|确认|同意)[^，,；;]*$/g, '');
  // Drop leading attribution: "经哥哥确认，…" / "按用户要求…".
  s = s.replace(/^(经|按|根据|由)?\s*(哥哥|妹妹|用户|管理员|人工)[^，,；;：:]*(拍板|决定|要求|确认|同意|指示)[，,；;：:]?\s*/g, '');
  s = s.replace(/\s+/g, ' ').replace(/[，,；;：:\s]+$/g, '').trim();
  // A reason that was only an attribution is no reason at all. A bare
  // "下架" stays: it is the long-standing generic delist reason.
  if (s !== '下架' && /^(哥哥|妹妹|用户|管理员|人工)?\s*(拍板|决定|要求|确认)?\s*(下架|拒绝|删除)?$/.test(s)) return '';
  return s;
}

function officialNameOf(s) {
  return cleanSystemName(s && (s.officialName || s.systemName)) || '';
}
// 去注册落点：有邀请链接走邀请链接原文（aff 保留）；无邀请链接的站
// （如 mengmaai 邮箱注册需邀请码、Linux.do 登录）打开站点 /register，
// 不伪造邀请链接、不把站点首页冒充注册页。只拼 https 同源 origin。
function registerUrlOf(s) {
  const invite = cleanPublicUrl(s && s.inviteUrl);
  if (invite) return invite;
  try {
    const u = new URL(String((s && s.url) || ''));
    if (u.protocol !== 'https:') return '';
    return u.origin + '/register';
  } catch (e) { return ''; }
}
function publicStation(s) {
  const officialName = officialNameOf(s);
  const submittedName = cleanPublicText(s.submittedName || s.name) || '';
  return {
    id: s._id, name: officialName || submittedName || '已隐藏名称',
    officialName, submittedName, url: cleanPublicUrl(s.url), type: s.type,
    stationKind: s.stationKind === 'paid' ? 'paid' : s.stationKind === 'charity' ? 'charity' : 'unknown',
    inviteUrl: cleanPublicUrl(s.inviteUrl), registerUrl: registerUrlOf(s),
    hasInvite: !!cleanPublicUrl(s.inviteUrl), remark: cleanPublicText(s.remark), note: cleanPublicText(s.note),
    systemName: cleanSystemName(s.systemName), modelCount: s.modelCount != null ? s.modelCount : null,
    // C06: registration state as verified (null/unknown for legacy rows).
    registerEnabled: s.registerEnabled != null ? !!s.registerEnabled : null,
    registerState: s.registerState || 'unknown',
    registerMethods: Array.isArray(s.registerMethods) ? s.registerMethods : [],
    listedAt: s.listedAt, updatedAt: s.updatedAt, lastClickAt: s.lastClickAt || null,
    registerCount: registerCountOf(s),
  };
}

// ---- listStations: GET ?page=&pageSize=&since=<ISO>&type= ----
async function listStations(event, deps) {
  const req = parseEvent(event);
  const pf = preflight(req); if (pf) return pf;
  const db = (deps && deps.db) || getDb();
  const q = Object.assign({}, req.query, req.body && req.body.page ? req.body : {});
  if (badStringField(q, 'type') || badStringField(q, 'since')) {
    return fail(req, 400, 'invalid_param_type', '参数类型无效');
  }
  const { page, pageSize, skip, tooDeep } = pageParams(q);
  if (tooDeep) return fail(req, 400, 'page_too_deep', '分页过深，请用 since 增量拉取');
  const where = { status: 'listed' };
  const since = parseSince(q.since);
  if (q.since && !since) return fail(req, 400, 'invalid_since', 'since 须为 ISO 时间');
  if (since) where.updatedAt = { $gt: since };
  if (q.type) where.type = q.type;
  const { rows, total } = await db.query('stations', { where, orderBy: ['updatedAt', 'desc'], skip, limit: pageSize });
  return ok(req, { items: rows.map(publicStation), page, pageSize, total, serverTime: nowIso() });
}

function publicActivity(a) {
  return {
    id: a._id, kind: 'activity', title: cleanPublicText(a.title) || '已隐藏标题',
    description: cleanPublicText(a.description),
    url: cleanPublicUrl(a.url), inviteCode: cleanPublicText(a.inviteCode),
    remark: cleanPublicText(a.remark), category: a.category, expiresAt: a.expiresAt,
    listedAt: a.listedAt, updatedAt: a.updatedAt,
    registerCount: registerCountOf(a),
  };
}

// ---- listActivities: GET ?page=&pageSize=&category= ----
// Expired activities are auto-delisted by the expiresAt filter (no cron
// needed); the client also filters as a second line of defence.
async function listActivities(event, deps) {
  const req = parseEvent(event);
  const pf = preflight(req); if (pf) return pf;
  const db = (deps && deps.db) || getDb();
  const q = req.query;
  if (badStringField(q, 'category')) return fail(req, 400, 'invalid_param_type', '参数类型无效');
  const { page, pageSize, skip, tooDeep } = pageParams(q);
  if (tooDeep) return fail(req, 400, 'page_too_deep', '分页过深');
  const where = { status: 'listed', $or: [{ expiresAt: null }, { expiresAt: { $exists: false } }, { expiresAt: { $gt: nowIso() } }] }; // 空有效期=长期有效
  if (q.category) where.category = q.category;
  const { rows, total } = await db.query('activities', { where, orderBy: ['expiresAt', 'asc'], skip, limit: pageSize });
  return ok(req, { items: rows.map(publicActivity), page, pageSize, total, serverTime: nowIso() });
}

// ---- 公告公开列表短 TTL 进程缓存（仅生产默认 DB 生效；同进程写/审核路径在 finally 立即失效，跨独立部署云函数实例由 30s TTL 兜底最终一致） ----
const ANN_CACHE_TTL_MS = Math.max(0, Number(config.announceCacheTtlMs != null ? config.announceCacheTtlMs : 30000));
const _annListCache = new Map();
function invalidateAnnCache() { _annListCache.clear(); }
function _annCacheGet(key) {
  if (ANN_CACHE_TTL_MS <= 0) return null;
  const hit = _annListCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ANN_CACHE_TTL_MS) { _annListCache.delete(key); return null; }
  return hit;
}
function _annCacheSet(key, val) {
  if (ANN_CACHE_TTL_MS <= 0) return;
  if (_annListCache.size >= 40) {
    const oldest = _annListCache.keys().next().value;
    if (oldest !== undefined) _annListCache.delete(oldest);
  }
  _annListCache.set(key, Object.assign({ at: Date.now() }, val));
}

// ---- listAnnouncements: GET ?stationId=&since=&page=&pageSize= ----
async function listAnnouncements(event, deps) {
  const req = parseEvent(event);
  const pf = preflight(req); if (pf) return pf;
  const db = (deps && deps.db) || getDb();
  const q = req.query;
  if (badStringField(q, 'id') || badStringField(q, 'stationId') ||
      badStringField(q, 'kind') || badStringField(q, 'since')) {
    return fail(req, 400, 'invalid_param_type', '参数类型无效');
  }
  const { page, pageSize, skip, tooDeep } = pageParams(q);
  if (tooDeep) return fail(req, 400, 'page_too_deep', '分页过深，请用 since 增量拉取');
  const detailId = q.id ? String(q.id).slice(0, 128) : '';
  const since = parseSince(q.since);
  if (q.since && !since) return fail(req, 400, 'invalid_since', 'since 须为 ISO 时间');
  const normKind = (q.kind === 'station' || q.kind === 'activity') ? q.kind : '';
  const useCache = !(deps && deps.db) && !detailId && !since;
  const cacheKey = useCache ? JSON.stringify([q.stationId || '', normKind]) : '';
  const cachedHit = useCache ? _annCacheGet(cacheKey) : null;
  let detailRows;
  let scanTruncated = false;
  if (cachedHit) {
    detailRows = cachedHit.rows;
    scanTruncated = !!cachedHit.partial;
  } else {
    // C22: every filter that can be expressed in `where` goes in `where`
    // (status/kind/station/since/expiry/listed-station), never filter-after-
    // paginate — the old code paginated first, then dropped expired/
    // delisted-station rows, so pages came back short and total was wrong.
    const nowT = nowIso();
    const ands = [
      { status: 'listed' },
      { $or: [{ expiresAt: null }, { expiresAt: { $exists: false } }, { expiresAt: { $gt: nowT } }] },
    ];
    if (detailId) ands.push({ _id: detailId });
    if (q.stationId) ands.push({ stationId: q.stationId });
    if (normKind) ands.push({ kind: normKind });
    // Additional-1: delta cursor includes visibility/review timestamps so late-approved
    // announcements (fetchedAt < since < reviewedAt/updatedAt) are never dropped.
    if (since) {
      ands.push({
        $or: [
          { fetchedAt: { $gt: since } },
          { reviewedAt: { $gt: since } },
          { updatedAt: { $gt: since } },
          { publishedAt: { $gt: since } },
        ],
      });
    }
    if (!detailId) {
      // v10-B10: filter unexpired activities at DB layer and scan newest first;
      // propagate scanTruncated if either relation scan hits the cap.
      const liveActWhere = {
        $and: [
          { status: 'listed' },
          { $or: [{ expiresAt: null }, { expiresAt: { $exists: false } }, { expiresAt: { $gt: nowT } }] },
        ],
      };
      const [stRes, actRes] = await Promise.all([
        normKind === 'activity'
          ? Promise.resolve({ rows: [], truncated: false })
          : queryAllEx(db, 'stations', { where: { status: 'listed' }, orderBy: ['updatedAt', 'desc'] }),
        normKind === 'station'
          ? Promise.resolve({ rows: [], truncated: false })
          : queryAllEx(db, 'activities', { where: liveActWhere, orderBy: ['updatedAt', 'desc'] }),
      ]);
      if (stRes.truncated || actRes.truncated) scanTruncated = true;
      const listedSt = stRes.rows;
      const liveActIds = actRes.rows
        .filter((r) => !r.expiresAt || new Date(r.expiresAt).getTime() > Date.now())
        .map((r) => r._id);
      if (normKind === 'activity') ands.push({ activityId: { $in: liveActIds } });
      else if (normKind === 'station') ands.push({ stationId: { $in: listedSt.map((r) => r._id) } });
      else ands.push({ $or: [
        { kind: 'activity', activityId: { $in: liveActIds } },
        { stationId: { $in: listedSt.map((r) => r._id) } },
      ] });
    }
    const where = { $and: ands };
    // Read-time secret/profanity screen cannot be a where clause; scan the
    // where-filtered set in batches so total counts only visible rows and
    // no page is short-changed by a hidden row (legacy rows only — ingest
    // and approve already screen).
    const visible = [];
    const batch = 500;
    const maxScanOff = 20000;
    for (let off = 0; off <= maxScanOff; off += batch) {
      const { rows } = await db.query('announcements',
        { where, orderBy: ['fetchedAt', 'desc'], skip: off, limit: batch, skipCount: true });
      for (const a of rows) {
        if (a.deletedAt || a.deletedByType || a.deletedBy) continue; // legacy deleted
        if (hasSecretText(a.title, a.content, a.stationName) ||
            findProfanity(a.title) || findProfanity(a.content) ||
            keywords.scan((a.title || '') + ' ' + (a.content || '')).blockHits.length) continue;
        visible.push(a);
      }
      if (rows.length < batch) break;
      if (off === maxScanOff) scanTruncated = true;
    }
    // Detail fetch still verifies the station is listed (where skipped it).
    detailRows = visible;
    if (detailId && visible.length && visible[0].kind !== 'activity' && visible[0].stationId) {
      const st = await db.getById('stations', visible[0].stationId).catch(() => null);
      if (!st || st.status !== 'listed') detailRows = [];
    }
    if (detailId && detailRows.length && detailRows[0].kind === 'activity') {
      const act = detailRows[0].activityId
        ? await db.getById('activities', detailRows[0].activityId).catch(() => null) : null;
      if (!act || act.status !== 'listed'
          || (act.expiresAt && new Date(act.expiresAt).getTime() <= Date.now())) detailRows = [];
    }
    // 置顶公告排最前:多条置顶按 pinnedAt 倒序(新置顶在前),其余按
    // fetchedAt 倒序。旧数据无 pinned/pinnedAt 字段默认不置顶。
    detailRows.sort((a, b) => {
      const ap = a.pinned === true, bp = b.pinned === true;
      if (ap !== bp) return ap ? -1 : 1;
      if (ap && bp) {
        const c = String(b.pinnedAt || '').localeCompare(String(a.pinnedAt || ''));
        if (c) return c;
      }
      return String(b.fetchedAt || '').localeCompare(String(a.fetchedAt || ''));
    });
    if (useCache) _annCacheSet(cacheKey, { rows: detailRows, partial: scanTruncated });
  }
  const total = detailRows.length;
  const pageRows = detailRows.slice(skip, skip + pageSize);
  const listHasMore = (skip + pageRows.length < total) || (scanTruncated && pageRows.length > 0);
  // 公告带关联实体注册次数：活动公告按 activityId、站点公告按
  // stationId 批量 join，公告流/详情与活动列表同口径显示。
  const annActIds = [...new Set(pageRows.map((a) => a.activityId).filter(Boolean))];
  const annStIds = [...new Set(pageRows.map((a) => a.stationId).filter(Boolean))];
  const [annActQ, annStQ] = await Promise.all([
    annActIds.length ? db.query('activities', { where: { _id: { $in: annActIds } }, limit: annActIds.length, skipCount: true }) : Promise.resolve({ rows: [] }),
    annStIds.length ? db.query('stations', { where: { _id: { $in: annStIds } }, limit: annStIds.length, skipCount: true }) : Promise.resolve({ rows: [] }),
  ]);
  const annCountById = {};
  for (const r of annActQ.rows.concat(annStQ.rows)) {
    if (r.status === 'listed') annCountById[r._id] = registerCountOf(r);
  }
  const shortMax = config.announceShortMaxChars || 600;
  return ok(req, {
    items: pageRows.map((a) => {
      const cleanOpts = a.kind === 'activity' ? { plainText: true } : undefined;
      const title = announcementTitle(a.title, a.content, cleanOpts);
      const full = cleanAnnouncementText(a.content, cleanOpts);
      const summary = announcementSummary(title, full, cleanOpts);
      // Long product intros (incl. legacy rows stored whole) never serve
      // full text, not even in detail: summary only. Short notices:
      // list carries summary, detail (?id=) carries the full text.
      const isLong = full.length > shortMax;
      const content = (detailId && !isLong) ? full : summary;
      return {
        id: a._id, kind: a.kind === 'activity' ? 'activity' : 'station',
        stationId: a.stationId, activityId: a.activityId || null,
        registerCount: annCountById[a.activityId || a.stationId] != null
          ? annCountById[a.activityId || a.stationId] : null,
        stationName: cleanPublicText(a.stationName),
        title, summary, content,
        hasMore: !isLong && full.length > summary.length,
        truncated: isLong,
        publishedAt: a.publishedAt,
        pinned: a.pinned === true,
        pinnedAt: a.pinned === true ? (a.pinnedAt || null) : null,
        fetchedAt: a.fetchedAt, sourceUrl: cleanPublicUrl(a.sourceUrl),
      };
    }),
    page, pageSize, total, hasMore: listHasMore, partial: scanTruncated, serverTime: nowIso(),
  });
}

async function findDuplicate(db, key, excludeSubmissionId, candidateUrl, candidateInviteUrl, opts) {
  const ownDeviceHash = (opts && opts.sameStationKey && opts.deviceHash) ? opts.deviceHash : null;
  const ownEntityId = opts && opts.ownEntityId;
  const [sts, delistedRows, subQ, tombQ, delTombQ] = await Promise.all([
    db.query('stations', { where: { stationKey: key }, limit: 20 }),
    // C27: full scan — delisted beyond row 500 used to revive.
    candidateUrl ? queryAll(db, 'stations', { where: { status: 'delisted' }, orderBy: ['updatedAt', 'asc'] })
      : Promise.resolve([]),
    db.query('submissions', { where: { stationKey: key, status: { $in: ['pending', 'needs_human', 'received'] } }, limit: 5 }),
    // C30: rejected submissions are tombstones; resubmitting the same
    // station must not revive it back into the review queue — including
    // rejected rows subsequently soft-deleted via deleteSubmission.
    db.query('submissions', { where: { stationKey: key, status: { $in: ['rejected', 'auto_rejected'] } }, limit: 5 }),
    db.query('submissions', { where: { stationKey: key, status: 'deleted', deletedFromStatus: { $in: ['rejected', 'auto_rejected'] } }, limit: 5, skipCount: true }),
  ]);
  const delistedQ = { rows: delistedRows };
  for (const row of sts.rows) {
    if (row.status === 'listed' && row.sourceSubmissionId !== excludeSubmissionId &&
        row._id !== ownEntityId) {
      // Self-edit: legacy listed entity may point at another submission
      // owned by the same device (or have no source but be sub.listedId).
      if (ownDeviceHash && row.sourceSubmissionId) {
        const owner = await db.getById('submissions', row.sourceSubmissionId).catch(() => null);
        if (owner && owner.deviceHash === ownDeviceHash) continue;
      }
      return 'station:' + row._id;
    }
  }
  // A delisted station must not revive by simply resubmitting it; only an
  // admin relist decision can bring it back.
  for (const row of sts.rows) {
    if (row.status === 'delisted') return 'delisted:' + row._id;
  }
  // Another submission's non-stale claim row (see claimStation) blocks.
  // Stale claims (>= 15m) are skipped here so claimStation's CAS takeover can reclaim them.
  const staleClaimMs = claimStaleMs();
  const nowMsDup = Date.now();
  for (const row of sts.rows) {
    if (row.status === 'claim' && row.sourceSubmissionId !== excludeSubmissionId && row._id !== ownEntityId) {
      if (ownDeviceHash && row.sourceSubmissionId) {
        const owner = await db.getById('submissions', row.sourceSubmissionId).catch(() => null);
        if (owner && owner.deviceHash === ownDeviceHash) continue;
      }
      const ts = claimTs(row);
      if (!ts || (nowMsDup - ts) < staleClaimMs) {
        return 'submission:' + (row.sourceSubmissionId || row._id);
      }
    }
  }
  // Delisted revival via respelling: exact stationKey misses subdomain /
  // www / trailing-slash / port variants and legacy keys. Any delisted
  // station on the same registrable domain blocks resubmission (admin
  // delist is a violation removal; a sibling subdomain is the same
  // operator until a human says otherwise). Same invite link (aff
  // identity) on a delisted row blocks too, even on a fresh domain.
  if (candidateUrl) {
    let candDomain = '';
    try { candDomain = registrableDomain(new URL(candidateUrl).hostname); } catch (e) { /* ignore */ }
    const delisted = delistedQ;
    for (const row of delisted.rows) {
      if (row.stationKey && stationKey('https://' + row.stationKey) === key) {
        return 'delisted:' + row._id;
      }
      if (candDomain && row.url) {
        try {
          if (registrableDomain(new URL(row.url).hostname) === candDomain) {
            return 'delisted:' + row._id;
          }
        } catch (e) { /* ignore */ }
      }
      if (candidateInviteUrl && row.inviteUrl &&
          activityKey(row.inviteUrl) === activityKey(candidateInviteUrl) &&
          activityKey(candidateInviteUrl)) {
        // activityKey strips aff, so compare the full invite too: same
        // host+path with a different aff is a different sharer, not revive.
        if (row.inviteUrl === candidateInviteUrl) return 'delisted:' + row._id;
      }
    }
  }
  const sub = subQ;
  // C09: a stale 'received' owner (function died mid-verify) does not
  // block — claimStation's CAS takeover reclaims it. The old code let
  // subQ block unconditionally, so even a released/stale claim could
  // never be resubmitted.
  const other = sub.rows.find((r) => {
    if (r._id === excludeSubmissionId) return false;
    if (ownDeviceHash && r.deviceHash === ownDeviceHash) return false;
    if (r.status === 'received' &&
        Date.now() - new Date(r.createdAt || 0).getTime() > staleClaimMs) return false;
    return true;
  });
  if (other) return 'submission:' + other._id;
  const tomb = tombQ.rows.concat(delTombQ.rows || []).find((r) => r._id !== excludeSubmissionId && !(ownDeviceHash && r.deviceHash === ownDeviceHash));
  if (tomb) return 'rejected:' + tomb._id;
  return null;
}

// ---- station claim: one deterministic stations row per stationKey ----
// The claim row (status 'claim', no invite/remark) is inserted when a
// station submission is accepted into the pipeline and becomes the listed
// row on approve. Insert-if-absent on the deterministic _id is what makes
// parallel submissions of the same station resolve to exactly one winner
// (the old check-then-insert let duplicates through, and approve then
// overwrote the first sharer's inviteUrl — invite hijack). Released on
// rate-limit / auto-reject / review-reject / owner-withdraw; a claim whose
// owner submission is terminal or stuck in 'received' >15min (function
// died mid-verify) can be taken over via CAS.
function stationClaimId(key) { return detId('st_', 'station:' + key); }
async function releaseStationClaim(db, key, submissionId) {
  await db.removeWhere('stations', {
    _id: stationClaimId(key), stationKey: key, status: 'claim', sourceSubmissionId: submissionId,
  });
}
async function claimStation(db, key, submissionId, base, opts) {
  const cid = stationClaimId(key);
  for (let attempt = 0; attempt < 2; attempt++) {
    const inserted = await insertIfAbsent(db, 'stations', {
      _id: cid, name: base.name, url: base.url, stationKey: key,
      type: base.type, stationKind: base.stationKind,
      inviteUrl: '', remark: '', systemName: '', modelCount: null,
      status: 'claim', sourceSubmissionId: submissionId, registerCount: 0,
      listedAt: null, [CLAIM_FIELD]: nowIso(), updatedAt: nowIso(),
    });
    if (inserted) return { ok: true, id: cid };
    const exist = await db.getById('stations', cid);
    if (!exist) continue; // released between insert and read: retry once
    const allowOwnClaim = !!(opts && opts.sameStationKey && opts.deviceHash);
    if (exist.status === 'listed') {
      if (exist.sourceSubmissionId === submissionId) return { ok: true, id: cid };
      if (allowOwnClaim && exist.sourceSubmissionId) {
        const owner = await db.getById('submissions', exist.sourceSubmissionId).catch(() => null);
        if (owner && owner.deviceHash === opts.deviceHash) return { ok: true, id: cid };
      }
      return { ok: false, code: 'duplicate_station' };
    }
    if (exist.status === 'delisted') return { ok: false, code: 'duplicate_station_delisted' };
    if (exist.status === 'claim') {
      if (exist.sourceSubmissionId === submissionId) return { ok: true, id: cid };
      const owner = exist.sourceSubmissionId
        ? await db.getById('submissions', exist.sourceSubmissionId) : null;
      const terminal = !owner || ['auto_rejected', 'rejected', 'deleted'].includes(owner.status) || (allowOwnClaim && owner.deviceHash === opts.deviceHash);
      // C09 stale = claim itself older than the window AND owner stuck in
      // 'received' (never reached the queue). A pending/needs_human owner
      // legitimately holds the claim however old it is.
      const stale = owner && owner.status === 'received' &&
        (Date.now() - claimTs(exist) > claimStaleMs() ||
         Date.now() - new Date(owner.createdAt || 0).getTime() > claimStaleMs());
      if (terminal || stale) {
        const taken = await casWhere(db, 'stations',
          { _id: cid, status: 'claim', sourceSubmissionId: exist.sourceSubmissionId },
          {
            sourceSubmissionId: submissionId, name: base.name, url: base.url,
            type: base.type, stationKind: base.stationKind,
            [CLAIM_FIELD]: nowIso(), claimCreatedAt: null, updatedAt: nowIso(),
          });
        if (taken) return { ok: true, id: cid };
      }
      return { ok: false, code: 'duplicate_station' };
    }
    return { ok: false, code: 'duplicate_station' };
  }
  return { ok: false, code: 'duplicate_station' };
}

// Atomic-enough rate limiting without transactions: the submission row is
// inserted FIRST (status 'received'), then its rank inside each window is
// computed over a total order (createdAt, _id). Parallel bursts therefore
// get distinct ranks and exactly the first N pass; over-limit rows remove
// themselves. The old count-then-insert let a parallel burst all read the
// same count and sail through.
// Batch2 rate precheck BEFORE any insert: over-limit attempts used to
// insert submission+claim rows then remove them one by one (batch share
// hit this per remaining item). Precheck counts current windows and
// rejects with zero writes; claimRateSlot insert-first ranking stays
// the authoritative concurrency guard (precheck alone would race).
// C17 three-tier buckets, all DB-counted (no process memory): per-IP,
// per-device, global. The global tier has a reserve slice only verified
// traffic (device with an already-approved submission) may use, so
// flooding the global bucket with fresh anonymous submissions cannot
// 429 known contributors out of the channel.
async function isVerifiedDevice(db, deviceHash) {
  if (!deviceHash) return false;
  return (await db.count('submissions', { deviceHash, status: 'approved' })) > 0;
}
async function ratePrecheck(req, db, ipHash, deviceHash, verified) {
  const now = Date.now();
  const windows = [
    { since: new Date(now - 3600e3).toISOString(), limit: config.ratePerHour, message: '投稿太频繁，请稍后再试' },
    { since: new Date(now - 86400e3).toISOString(), limit: config.ratePerDay, message: '今日投稿已达上限' },
  ];
  const scopes = [];
  if (ipHash) scopes.push(['ipHash', ipHash]);
  if (deviceHash) scopes.push(['deviceHash', deviceHash]);
  // Parallel counts: serial DB round-trips were eating the 3s budget
  // before verify even started.
  const jobs = [];
  for (const [field, val] of scopes) {
    for (const w of windows) {
      jobs.push(db.count('submissions', { [field]: val, createdAt: { $gt: w.since } })
        .then((total) => (total >= w.limit ? w.message : null)));
    }
  }
  const globalCap = config.rateGlobalPerHour +
    (verified ? (config.rateGlobalVerifiedReservePerHour || 0) : 0);
  jobs.push(db.count('submissions', { createdAt: { $gt: windows[0].since } })
    .then((total) => (total >= globalCap ? 'global' : null)));
  const hits = await Promise.all(jobs);
  const hit = hits.find(Boolean);
  if (hit === 'global') return fail(req, 429, 'rate_limited_global', '投稿通道繁忙，请稍后再试');
  if (hit) return fail(req, 429, 'rate_limited', hit);
  return null;
}
async function claimRateSlot(req, db, submissionId, ipHash, deviceHash, verified) {
  const now = Date.now();
  const windows = [
    { since: new Date(now - 3600e3).toISOString(), limit: config.ratePerHour, code: 'rate_limited', message: '投稿太频繁，请稍后再试' },
    { since: new Date(now - 86400e3).toISOString(), limit: config.ratePerDay, code: 'rate_limited', message: '今日投稿已达上限' },
  ];
  const scopes = [];
  if (ipHash) scopes.push(['ipHash', ipHash]);
  if (deviceHash) scopes.push(['deviceHash', deviceHash]);
  async function rankOf(where) {
    const { rows, total } = await db.query('submissions', { where, orderBy: ['createdAt', 'asc'], limit: 1000 });
    if (total > 1000) return Infinity;
    rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1
      : String(a._id) < String(b._id) ? -1 : 1));
    const idx = rows.findIndex((r) => r._id === submissionId);
    return idx === -1 ? Infinity : idx;
  }
  const jobs = [];
  for (const [field, val] of scopes) {
    for (const w of windows) {
      jobs.push(rankOf({ [field]: val, createdAt: { $gt: w.since } })
        .then((rank) => (rank >= w.limit ? w : null)));
    }
  }
  const globalCap = config.rateGlobalPerHour +
    (verified ? (config.rateGlobalVerifiedReservePerHour || 0) : 0);
  jobs.push(rankOf({ createdAt: { $gt: windows[0].since } })
    .then((rank) => (rank >= globalCap
      ? { code: 'rate_limited_global', message: '投稿通道繁忙，请稍后再试' } : null)));
  const hit = (await Promise.all(jobs)).find(Boolean);
  if (hit) {
    await db.remove('submissions', submissionId);
    return fail(req, 429, hit.code, hit.message);
  }
  return null;
}

// Same-user same-activity cap (max 3 per device, config.activitySharePerIp
// per IP for NAT headroom). Identity is BOTH device and IP: rotating
// deviceId on one IP used to mint fresh quota because only one scope was
// checked. Same-activity identity is the normalised activityKey (aff /
// trailing slash / www / utm respellings collapse) OR titleKey
// (punctuation/space-insensitive), not the exact URL/title strings.
//
// Concurrency: the submission row itself claims a deterministic slot id
// (owner device + activityKey + slot 0..2) via insert-if-absent, so a
// parallel burst resolves to at most 3 winners in the DB, not by counting
// rows other writers may not have made visible yet. Slots held by
// terminal submissions (rejected/auto_rejected/deleted/expired) are taken
// over by CAS. The IP scope and titleKey scope are then rank-checked over
// the inserted rows (insert-first ranking, like claimRateSlot).
const ACTIVITY_ACTIVE = ['received', 'pending', 'needs_human', 'approved'];
function activitySlotId(ownerVal, aKey, slot) {
  return detId('sub_', 'activity-slot:' + ownerVal + ':' + aKey + ':' + slot);
}
async function insertActivitySubmission(db, doc, deviceHash, ipHash, aKey, tKey, preloadedExisting) {
  const ownerVal = deviceHash || ipHash;
  const ownerField = deviceHash ? 'deviceHash' : 'ipHash';
  // Existing active shares of this activity by this owner (legacy random-id
  // rows included) bound which slots may be taken: new inserts only claim
  // slots from `mine.length` upward, so with 2 legacy shares a parallel
  // burst competes for slot 2 alone instead of minting 3 fresh slots.
  const existing = preloadedExisting || await db.query('submissions', {
    where: { kind: 'activity', [ownerField]: ownerVal, status: { $in: ACTIVITY_ACTIVE } },
    limit: 1000,
  });
  if (existing.total > 1000) return null; // fail closed on truncation
  const mine = existing.rows.filter((r) =>
    (r.activityKey && r.activityKey === aKey) ||
    (!r.activityKey && activityKey(r.url, r.inviteCode) === aKey) ||
    (tKey && (r.titleKey === tKey || (!r.titleKey && titleKey(r.title) === tKey))));
  if (mine.length >= 3) return null;
  const patch = Object.assign({}, doc);
  delete patch._id;
  // C25: slot takeover must not inherit the previous occupant's residue
  // (reviewReason/deletedAt/listedId/...). The CAS patch merges, so every
  // field the new doc does not set has to be cleared explicitly.
  Object.assign(patch, {
    reviewReason: '', deletedAt: null, deletedByType: '', deletedFromStatus: '',
    ownerDeleteAuditPending: false, listedId: null, verifyReport: null,
    stuckRecoveredAt: null,
  });
  // Pass 1: take over a terminal/expired slot (does not grow active count
  // beyond mine+1; CAS makes parallel takeovers single-winner).
  const occupants = await Promise.all([0, 1, 2].map((slot) =>
    db.getById('submissions', activitySlotId(ownerVal, aKey, slot))));
  for (let slot = 0; slot < 3; slot++) {
    const sid = activitySlotId(ownerVal, aKey, slot);
    const occupant = occupants[slot];
    if (!occupant) continue;
    const live = ACTIVITY_ACTIVE.includes(occupant.status) &&
      !(occupant.expiresAt && new Date(occupant.expiresAt).getTime() <= Date.now());
    if (live) continue;
    // C30: a rejected occupant is a tombstone; never overwrite it.
    if (occupant.status === 'rejected' || occupant.status === 'auto_rejected') continue;
    // C25: generation bump so audit/activity detIds of the new occupant
    // cannot collide with the previous occupant's rows.
    const genPatch = Object.assign({}, patch, { generation: generationOf(occupant) + 1 });
    const moved = await casWhere(db, 'submissions',
      { _id: sid, status: occupant.status }, genPatch);
    if (moved) return sid;
  }
  // Pass 2: fresh slot inserts from mine.length upward.
  for (let slot = mine.length; slot < 3; slot++) {
    const sid = activitySlotId(ownerVal, aKey, slot);
    const inserted = await insertIfAbsent(db, 'submissions',
      Object.assign({}, doc, { _id: sid, generation: 0 }));
    if (inserted) return sid;
  }
  return null;
}
// Post-insert rank check for the scopes slot ids cannot cover: same IP
// with rotated devices, and same title on a different domain/path.
async function claimActivityShareSlot(req, db, submissionId, ipHash, aKey, tKey) {
  const scopes = [];
  if (ipHash) scopes.push(['ipHash', ipHash, config.activitySharePerIp]);
  for (const [field, val, limit] of scopes) {
    const { rows, total } = await db.query('submissions', {
      where: { kind: 'activity', [field]: val, status: { $in: ACTIVITY_ACTIVE } },
      limit: 1000,
    });
    const mine = rows.filter((r) =>
      (r.activityKey && r.activityKey === aKey) ||
      (!r.activityKey && activityKey(r.url, r.inviteCode) === aKey) ||
      (tKey && (r.titleKey === tKey || (!r.titleKey && titleKey(r.title) === tKey))));
    mine.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1
      : String(a._id) < String(b._id) ? -1 : 1));
    const rank = mine.findIndex((r) => r._id === submissionId);
    if (total > 1000 || rank === -1 || rank >= limit) {
      await db.remove('submissions', submissionId);
      return fail(req, 409, 'activity_share_limit', '同一活动你最多分享 3 条，已达上限');
    }
  }
  return null;
}


// 批一: 客户端幂等投稿 id。真机慢网络超时后客户端不知道服务端收没
// 收到, 旧版重试 = 新投稿(重复/占额度/撞 duplicate 误报失败)。
// 同 device + clientSubmissionId 重发直接回原投稿, 不重复建行、
// 不重复限频、不重复验站。
function clientSubmissionIdOf(body) {
  const v = body && body.clientSubmissionId;
  if (v == null || v === '') return '';
  const s = String(v);
  return /^[A-Za-z0-9_-]{8,80}$/.test(s) ? s : null; // null = malformed
}
async function findByClientSubmissionId(db, deviceHash, cid) {
  if (!cid || !deviceHash) return null;
  const q = await db.query('submissions', { where: { deviceHash, clientSubmissionId: cid }, limit: 2, skipCount: true });
  return q.rows[0] || null;
}
function clientSubmissionIdConflict(req, prior, kind, keyA, keyB) {
  if (!prior) return null;
  const priorKind = prior.kind === 'activity' ? 'activity' : 'station';
  const mismatch = priorKind !== kind
    || (kind === 'station' && keyA && prior.stationKey && prior.stationKey !== keyA)
    || (kind === 'activity' && keyA && prior.activityKey && prior.activityKey !== keyA
        && keyB && prior.titleKey && prior.titleKey !== keyB);
  if (!mismatch) return null;
  return fail(req, 409, 'client_submission_id_conflict',
    'clientSubmissionId 已用于另一条投稿，请换一个新的投稿标识');
}
function idempotentReplay(req, sub) {
  const status = sub.status === 'received' ? 'pending' : (sub.status === 'approved' ? 'listed' : sub.status);
  return ok(req, {
    accepted: !['auto_rejected', 'rejected', 'deleted'].includes(status),
    submissionId: sub._id, clientSubmissionId: sub.clientSubmissionId || '',
    status, kind: sub.kind || 'station', idempotent: true,
    message: '这条投稿此前已收到（网络重试已去重），当前状态以「我的投稿」为准',
  });
}

// Bounded verify: even if a probe/DB lookup hangs past its own deadline,
// submit returns inside the 3s function limit with the row already stored
// as needs_human (投稿已收到), never as a failure. The late verify result
// is discarded; review sees the timeout report and can recheck manually.
async function boundedVerify(kind, run) {
  const budget = config.submitVerifyBudgetMs;
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(run),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({
          checks: [{ name: 'verify_budget', ok: false, detail: '自动核验超时' }],
          verdict: 'needs_human', verifyTimedOut: true,
          reasons: ['自动核验超时（响应慢），已转人工复核，投稿已收到'],
          detectedType: 'unknown', typeConfidence: 0, systemName: '',
          modelCount: null, inviteDomainMatch: null, score: 0,
          checkedAt: new Date().toISOString(),
        }), budget + 400);
      }),
    ]);
  } catch (e) {
    return {
      checks: [{ name: 'verify_error', ok: false, detail: '自动核验异常' }],
      verdict: 'needs_human', verifyTimedOut: false,
      reasons: ['自动核验异常，已转人工复核，投稿已收到'],
      detectedType: 'unknown', typeConfidence: 0, systemName: '',
      modelCount: null, inviteDomainMatch: null, score: 0,
      checkedAt: new Date().toISOString(),
    };
  } finally { clearTimeout(timer); }
}


// ---- edit-resubmit (user decision 2026-12-24) ----
// Editing NEVER delists the old version first. For a listed submission the
// new content is stored isolated in pendingEdit (+editStatus) while the
// listed entity keeps showing the old content; approval atomically
// replaces the entity content (official name included), rejection keeps
// the old version untouched and returns the factual reason. Register
// counts live on the entity throughout, so clicks during the pending
// window keep accumulating on the same submission and carry over the
// replacement (registerCountBase bridges a station URL change, where the
// entity id changes). Non-listed submissions (pending/needs_human/
// rejected) have no public old version, so the edit replaces the
// submission fields in place and re-runs the whole pipeline.
const EDIT_REVIEWABLE = ['received', 'pending', 'needs_human'];
function editSeqOf(sub) { return (sub && sub.editSeq) || 0; }
// Legacy rows have no editSeq field; CAS where {editSeq:0} would never
// match a missing field, so backfill once before any edit/delete CAS.
async function ensureEditSeq(db, sub) {
  if (sub && sub.editSeq == null) {
    await db.updateWhere('submissions',
      { _id: sub._id, editSeq: { $exists: false } }, { editSeq: 0 });
    sub.editSeq = 0;
  }
  return sub;
}
function editSnapshot(kind, src) {
  const s = src || {};
  if (kind === 'activity') {
    return {
      kind: 'activity', title: s.title || s.name || '',
      description: s.description || '', url: s.url || '',
      inviteCode: s.inviteCode || '', remark: s.remark || '',
      category: s.category || 'activity', expiresAt: s.expiresAt || null,
    };
  }
  return {
    kind: 'station', name: s.name || '', url: s.url || '',
    type: s.type || 'unknown',
    stationKind: s.stationKind === 'paid' ? 'paid'
      : s.stationKind === 'charity' ? 'charity' : 'unknown',
    note: s.note || '', remark: s.remark || '', inviteUrl: s.inviteUrl || '',
  };
}
function changedEditFields(oldS, newS) {
  const keys = [...new Set([...Object.keys(oldS || {}), ...Object.keys(newS || {})])];
  return keys.filter((k) => k !== 'kind' &&
    String((oldS || {})[k] == null ? '' : (oldS || {})[k]) !==
    String((newS || {})[k] == null ? '' : (newS || {})[k]));
}
function editSecretHit(kind, f, systemName) {
  if (kind === 'activity') {
    return hasSecretText(f.title, f.description, f.remark, f.inviteCode) ||
      hasSecretUrl(f.url);
  }
  return hasSecretText(f.name, f.note, f.remark, systemName) ||
    hasSecretUrl(f.url) || hasSecretUrl(f.inviteUrl);
}
function editProfanityHit(kind, f, systemName) {
  const fields = kind === 'activity'
    ? [f.title, f.description, f.remark]
    : [f.name, f.note, f.remark, systemName];
  return fields.some((x) => x && (findProfanity(x) || keywords.scan(x).blockHits.length));
}
function inviteMismatchFor(inviteUrl, url) {
  if (!inviteUrl) return false;
  let port = '';
  try { port = new URL(inviteUrl).port; } catch (e) { return true; }
  return !sameSiteDomain(inviteUrl, url) || !!(port && port !== '443');
}
async function ownEntity(db, sub) {
  const coll = sub.kind === 'activity' ? 'activities' : 'stations';
  let ent = sub.listedId ? await db.getById(coll, sub.listedId).catch(() => null) : null;
  if (ent && ent.sourceSubmissionId && ent.sourceSubmissionId !== sub._id) {
    const owner = await db.getById('submissions', ent.sourceSubmissionId).catch(() => null);
    if (!owner || owner.deviceHash !== sub.deviceHash) ent = null;
  }
  if (!ent) {
    const q = await db.query(coll,
      { where: { sourceSubmissionId: sub._id }, limit: 5, skipCount: true });
    ent = q.rows.find((r) => r.status === 'listed') || q.rows[0] || null;
  }
  return ent;
}

// POST /submitStation {editSubmissionId, deviceId, ...newFields, baseEditSeq?}
// Reuses the submit endpoint + full validate/verify/auto-review pipeline;
// old apps never send editSubmissionId and are unaffected.
async function editSubmission(req, deps, body) {
  const d = deps || {};
  const db = d.db || getDb();
  if (!config.ipSalt) return fail(req, 500, 'server_misconfigured', '投稿服务未配置好，请稍后再试');
  if (badStringField(body, 'deviceId') || badStringField(body, 'editSubmissionId') ||
      badStringField(body, 'kind')) {
    return fail(req, 400, 'invalid_param_type', '参数类型无效');
  }
  if (!body.deviceId) return fail(req, 400, 'missing_device_id', '编辑投稿缺少 deviceId');
  if (isDevAnon(body.deviceId)) {
    return fail(req, 400, 'device_id_unavailable', '设备标识不可用，无法编辑投稿');
  }
  if (String(body.deviceId).length > 128) {
    return fail(req, 400, 'invalid_device_id', 'deviceId 过长');
  }
  const deviceHash = hmac(config.ipSalt, 'dev:' + String(body.deviceId));
  const ipHash = req.ip ? hmac(config.ipSalt, 'ip:' + req.ip) : '';
  // editAttemptRateLimit: enforce both device+IP and independent per-IP
  // bucket so rotating deviceId from a single IP cannot bypass the cap.
  const editAttemptKey = 'editAttempt:' + sha256(deviceHash + ':' + ipHash).slice(0, 32);
  const editIpOk = ipHash ? await dbRateHit(db, 'editAttemptIp:' + sha256(ipHash).slice(0, 32), 60) : true;
  if (!editIpOk || !(await dbRateHit(db, editAttemptKey, 30))) {
    return fail(req, 429, 'edit_rate_limited', '编辑尝试太频繁，请稍后再试（旧内容保持不变）');
  }
  let sub = await db.getById('submissions', String(body.editSubmissionId));
  // Ownership: deviceId must match the stored hash; foreign/unknown ids
  // are indistinguishable (no enumeration oracle), same as delete.
  if (!sub || !sub.deviceHash || sub.deviceHash !== deviceHash ||
      sub.status === 'deleted') {
    return fail(req, 404, 'not_found', '投稿不存在或不属于你');
  }
  sub = await ensureEditSeq(db, sub);
  const kind = sub.kind === 'activity' ? 'activity' : 'station';
  if (body.kind && body.kind !== kind) {
    return fail(req, 400, 'edit_kind_mismatch', '不能把站点投稿改成活动投稿（或反过来）');
  }
  if (sub.editStatus === 'approving') {
    sub = await recoverStuckApprovingEdit(db, sub);
    if (sub.editStatus === 'approving') {
      return fail(req, 409, 'edit_approving', '编辑正在替换上架，请稍后再编辑');
    }
  }
  if (body.baseEditSeq != null &&
      (!Number.isInteger(body.baseEditSeq) || body.baseEditSeq !== editSeqOf(sub))) {
    return fail(req, 409, 'edit_conflict', '投稿已被更新，请刷新「我的投稿」后以最新版本为底再编辑');
  }
  // Full re-validation BEFORE any twin normalization so invalid edits never mutate/delete rows.
  const v = kind === 'activity' ? validateActivitySubmission(body) : validateSubmission(body);
  if (!v.ok) return fail(req, 400, v.code, v.message);
  // Twin normalization: App may point at a pending twin while the same
  // device already has the listed submission for this station. Validate
  // target twin state & rate limit before superseding the pending twin.
  let pendingTwinToDelete = null;
  if (kind === 'station' && sub.status !== 'approved' && sub.stationKey) {
    const twins = await db.query('submissions', {
      where: { kind: 'station', deviceHash, stationKey: sub.stationKey, status: 'approved' },
      limit: 5, skipCount: true,
    });
    let listedTwin = twins.rows.find((r) => r._id !== sub._id);
    if (listedTwin) {
      if (listedTwin.editStatus === 'approving') {
        listedTwin = await recoverStuckApprovingEdit(db, listedTwin);
        if (listedTwin.editStatus === 'approving') {
          return fail(req, 409, 'edit_approving', '编辑正在替换上架，请稍后再编辑');
        }
      }
      if (listedTwin.editStatus === 'needs_human' || listedTwin.editStatus === 'received') {
        return fail(req, 409, 'edit_conflict', '该站点已有待审编辑，请刷新「我的投稿」后以最新版本为底再编辑');
      }
      pendingTwinToDelete = { _id: sub._id, status: sub.status };
      sub = await ensureEditSeq(db, listedTwin);
    }
  }
  // Edit rate limit (per submission, accepted edits only).
  const nowMs = Date.now();
  const editTs = (Array.isArray(sub.editTimestamps) ? sub.editTimestamps : [])
    .filter((t) => typeof t === 'number' && t > nowMs - 86400e3);
  if (editTs.filter((t) => t > nowMs - 3600e3).length >= config.editPerHour ||
      editTs.length >= config.editPerDay) {
    return fail(req, 429, 'edit_rate_limited', '编辑太频繁，请稍后再试（旧内容保持不变）');
  }
  // State: listed old version -> isolated pendingEdit; otherwise in-place.
  let listedEdit = false;
  let entity = null;
  if (sub.status === 'approved') {
    sub = await recoverStuckApproved(db, sub);
    entity = await ownEntity(db, sub);
    if (entity && entity.status === 'delisted') {
      return fail(req, 409, 'edit_delisted', '这条投稿已被下架，不能通过编辑复活');
    }
    listedEdit = !!(entity && entity.status === 'listed');
    if (!listedEdit && sub.status !== 'approved' &&
        !['pending', 'needs_human', 'rejected', 'auto_rejected'].includes(sub.status)) {
      return fail(req, 409, 'invalid_state', '投稿状态已变化，请刷新后重试');
    }
  } else if (['pending', 'needs_human', 'rejected', 'auto_rejected'].includes(sub.status)) {
    entity = await ownEntity(db, sub);
  } else if (sub.status === 'received' && editSeqOf(sub) > 0) {
    // A previous in-place edit is still verifying; this edit supersedes
    // it (editSeq CAS discards the stale verify completion).
    entity = await ownEntity(db, sub);
  } else if (sub.status === 'received') {
    return fail(req, 409, 'edit_in_progress', '投稿正在处理中，请稍后再编辑');
  } else {
    return fail(req, 409, 'invalid_state', '投稿状态已变化，请刷新后重试');
  }
  if (kind === 'station' && entity && entity.status === 'listed' &&
      entity.sourceSubmissionId !== sub._id) {
    const repaired = await casWhere(db, 'stations',
      { _id: entity._id, status: 'listed', sourceSubmissionId: entity.sourceSubmissionId },
      { sourceSubmissionId: sub._id, updatedAt: nowIso() }).catch(() => 0);
    if (repaired) entity = Object.assign({}, entity, { sourceSubmissionId: sub._id });
  }
  const fields = kind === 'activity'
    ? Object.assign(editSnapshot(kind, v.value), {
        name: v.value.title,
        activityKey: activityKey(v.value.url, v.value.inviteCode),
        titleKey: titleKey(v.value.title),
      })
    : Object.assign(editSnapshot(kind, Object.assign({}, v.value, {
        url: normalizeStationUrl(v.value.url),
      })), { stationKey: stationKey(v.value.url) });
  // Duplicate / revive / share-cap checks against everyone else.
  const sameStationKey = !!(kind === 'station' && sub.stationKey && fields.stationKey === sub.stationKey);
  if (kind === 'station') {
    const dup = await findDuplicate(db, fields.stationKey, sub._id, fields.url, fields.inviteUrl, { deviceHash, ownEntityId: entity && entity._id, sameStationKey });
    if (dup && dup.indexOf('delisted:') === 0) {
      return fail(req, 409, 'duplicate_station_delisted', '这个站点此前已被下架，不能通过编辑复活');
    }
    if (dup && dup.indexOf('rejected:') === 0) {
      return fail(req, 409, 'duplicate_station_rejected', '这个站点此前已被拒绝，不能通过编辑复活');
    }
    if (dup) return fail(req, 409, 'duplicate_station', '这个站点已收录或已在审核队列中');
  } else {
    const delistedRows = await queryAll(db, 'activities',
      { where: { status: 'delisted' }, orderBy: ['updatedAt', 'asc'] });
    const revived = delistedRows.some((r) => {
      if (entity && r._id === entity._id) return false;
      if ((r.activityKey && r.activityKey === fields.activityKey) ||
          (!r.activityKey && activityKey(r.url, r.inviteCode) === fields.activityKey &&
           fields.activityKey)) return true;
      if (r.url && fields.url) {
        try {
          const a = new URL(r.url); const b = new URL(fields.url);
          return registrableDomain(a.hostname.replace(/^\[/, '').replace(/\]$/, '')) ===
            registrableDomain(b.hostname.replace(/^\[/, '').replace(/\]$/, '')) &&
            a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '');
        } catch (e) { return false; }
      }
      return false;
    });
    if (revived) {
      return fail(req, 409, 'duplicate_activity_delisted', '这个活动此前已被下架，不能通过编辑复活');
    }
    // Same-activity cap counts OTHER own shares (this row is being edited).
    const ownActs = await db.query('submissions', {
      where: { kind: 'activity', deviceHash, status: { $in: ACTIVITY_ACTIVE } },
      limit: 1000, skipCount: true,
    });
    const others = ownActs.rows.filter((r) => r._id !== sub._id &&
      ((r.activityKey && r.activityKey === fields.activityKey) ||
       (!r.activityKey && activityKey(r.url, r.inviteCode) === fields.activityKey) ||
       (fields.titleKey && (r.titleKey === fields.titleKey ||
         (!r.titleKey && titleKey(r.title) === fields.titleKey)))));
    if (others.length >= 3) {
      return fail(req, 409, 'activity_share_limit', '同一活动你最多分享 3 条，已达上限');
    }
  }
  // Station claim for the (possibly new) stationKey before the CAS, so a
  // parallel submission of the new station cannot slip in during review.
  // The old listed entity (same or old key) is never touched here.
  let claimCreated = false;
  let needClaim = false;
  if (kind === 'station') {
    const sameListedEntity = entity && entity.status === 'listed' &&
      entity.stationKey === fields.stationKey;
    needClaim = !sameListedEntity;
    if (needClaim) {
      const cid = stationClaimId(fields.stationKey);
      const priorClaim = await db.getById('stations', cid).catch(() => null);
      const claim = await claimStation(db, fields.stationKey, sub._id, {
        name: fields.name, url: fields.url, type: fields.type,
        stationKind: fields.stationKind,
      }, { deviceHash, sameStationKey });
      if (!claim.ok) {
        return fail(req, 409, claim.code,
          claim.code === 'duplicate_station_delisted'
            ? '这个站点此前已被下架，不能通过编辑复活'
            : '这个站点已收录或已在审核队列中');
      }
      claimCreated = !(priorClaim && priorClaim.sourceSubmissionId === sub._id);
    }
  }
  const seq = editSeqOf(sub) + 1;
  const tsPatch = {
    editSeq: seq, editCount: (sub.editCount || 0) + 1,
    editTimestamps: editTs.concat([nowMs]).slice(-50),
    updatedAt: nowIso(),
  };
  const patch = listedEdit
    ? Object.assign({}, tsPatch, {
        pendingEdit: Object.assign({}, fields, {
          verifyReport: null, submittedAt: nowIso(), editSeq: seq,
        }),
        editStatus: 'received', editReviewReason: '',
      })
    : Object.assign({}, tsPatch, fields, {
        status: 'received', verifyReport: null, reviewReason: '',
        pendingEdit: null, editStatus: '', editReviewReason: '',
        detectedType: 'unknown', inviteDomainMatch: null,
        listedId: entity ? entity._id : (sub.listedId || null),
      });
  const moved = await casWhere(db, 'submissions',
    { _id: sub._id, status: sub.status, editSeq: editSeqOf(sub) }, patch);
  if (!moved) {
    if (claimCreated) await releaseStationClaim(db, fields.stationKey, sub._id);
    return fail(req, 409, 'edit_conflict', '投稿已被更新或删除，请刷新后重试');
  }
  if (pendingTwinToDelete) {
    await casWhere(db, 'submissions',
      { _id: pendingTwinToDelete._id, status: pendingTwinToDelete.status },
      { status: 'deleted', deletedAt: nowIso(), updatedAt: nowIso() }).catch(() => 0);
  }
  // Release superseded claims: previous pending version's new key, or the
  // in-place edit's old key. Never the old listed entity.
  if (kind === 'station') {
    const prevKey = listedEdit && sub.pendingEdit ? sub.pendingEdit.stationKey : '';
    if (prevKey && prevKey !== fields.stationKey && prevKey !== sub.stationKey) {
      await releaseStationClaim(db, prevKey, sub._id);
    }
    if (!listedEdit && sub.stationKey && sub.stationKey !== fields.stationKey) {
      await releaseStationClaim(db, sub.stationKey, sub._id);
    }
  }
  const report = await boundedVerify(kind, () => (kind === 'activity'
    ? verifyActivity(v.value, {
        fetchImpl: d.fetchImpl, skipDnsCheck: d.skipDnsCheck,
        budgetMs: config.submitVerifyBudgetMs,
      })
    : verifyStation(Object.assign({}, v.value, { url: fields.url }), {
        fetchImpl: d.fetchImpl, skipDnsCheck: d.skipDnsCheck,
        budgetMs: config.submitVerifyBudgetMs,
        findDuplicate: (k) => findDuplicate(db, k, sub._id, fields.url, fields.inviteUrl, { deviceHash, ownEntityId: entity && entity._id, sameStationKey: !!(sub.stationKey && k === sub.stationKey) }),
      })));
  const status2 = (report.verdict === 'pass' && !(sub.humanRejectedAt || sub.editHumanRejectedAt || sub.status === 'rejected' || sub.editStatus === 'rejected')) ? 'pending' : 'needs_human';
  const settled = listedEdit
    ? await casWhere(db, 'submissions',
        { _id: sub._id, status: 'approved', editSeq: seq, editStatus: 'received' },
        {
          editStatus: status2,
          pendingEdit: Object.assign({}, fields, {
            verifyReport: report, submittedAt: nowIso(), editSeq: seq,
          }),
          updatedAt: nowIso(),
        })
    : await casWhere(db, 'submissions',
        { _id: sub._id, status: 'received', editSeq: seq },
        {
          status: status2, verifyReport: report,
          detectedType: report.detectedType || 'unknown',
          inviteDomainMatch: report.inviteDomainMatch != null
            ? report.inviteDomainMatch : null,
          updatedAt: nowIso(),
        });
  if (!settled) {
    return ok(req, {
      accepted: false, submissionId: sub._id, edited: true, editSeq: seq,
      status: listedEdit ? 'listed' : 'pending',
      message: '编辑已被更新或删除，以「我的投稿」最新状态为准',
    });
  }
  const warnings = v.value.warnings || [];
  // humanRejectedAt: a human/muse rejection is durable — a later edit
  // never auto-publishes, even when automated checks pass.
  const humanRejectedBefore = !!(sub.humanRejectedAt || sub.editHumanRejectedAt
    || sub.status === 'rejected' || sub.editStatus === 'rejected');
  if (config.autoApprove && report.verdict === 'pass' && !humanRejectedBefore) {
    try {
      const listedId = listedEdit
        ? await approveEditSubmission(db, sub._id, {
            reviewer: 'auto', rationale: '编辑内容自动检查全过，自动替换上架',
          })
        : await approveSubmission(db, sub._id, {
            reviewer: 'auto', rationale: '编辑后自动检查全过，云审核自动通过上架',
          });
      return ok(req, {
        accepted: true, submissionId: sub._id, edited: true, editSeq: seq,
        status: 'listed', editStatus: '', listedId, warnings,
        message: listedEdit ? '编辑已通过并替换上架' : '编辑已通过并上架',
      });
    } catch (e) {
      // Approve-time re-scan / official-name gate: escalate to human, the
      // old version (if any) keeps showing meanwhile.
      try {
        if (listedEdit) {
          await casWhere(db, 'submissions',
            { _id: sub._id, editSeq: seq, editStatus: 'pending' },
            { editStatus: 'needs_human', updatedAt: nowIso() });
        } else {
          await casStatus(db, 'submissions', sub._id, ['pending'],
            { status: 'needs_human', updatedAt: nowIso() });
        }
      } catch (e2) { /* status refresh will tell the truth */ }
      return ok(req, {
        accepted: true, submissionId: sub._id, edited: true, editSeq: seq,
        status: listedEdit ? 'listed' : 'needs_human',
        editStatus: listedEdit ? 'needs_human' : '', warnings,
        message: listedEdit
          ? '编辑已转人工审核，旧内容保持上架'
          : '编辑已转人工审核，状态在「我的投稿」',
      });
    }
  }
  return ok(req, {
    accepted: true, submissionId: sub._id, edited: true, editSeq: seq,
    status: listedEdit ? 'listed' : status2,
    editStatus: listedEdit ? status2 : '', warnings,
    message: listedEdit
      ? (status2 === 'needs_human'
          ? '编辑已转人工审核，旧内容保持上架'
          : '编辑审核中，旧内容保持上架')
      : (status2 === 'needs_human'
          ? '编辑已转人工审核，状态在「我的投稿」'
          : '编辑审核中，通过后会自动上架'),
  });
}

// Approve a pending edit: atomically replace the listed entity content,
// then swap the submission fields. Idempotent across a crash mid-replace
// (editStatus 'approving' + entity ops keyed by sourceSubmissionId).
async function approveEditSubmission(db, submissionId, review) {
  const sub = await db.getById('submissions', submissionId);
  if (!sub) throw stateError('submission_not_found');
  const pe = sub.pendingEdit;
  if (!pe || ![...EDIT_REVIEWABLE, 'approving'].includes(sub.editStatus)) {
    throw stateError('invalid_state:no_pending_edit');
  }
  const kind = sub.kind === 'activity' ? 'activity' : 'station';
  const suppliedOfficial = cleanSystemName(review.officialName);
  const officialName = kind === 'activity' ? ''
    : suppliedOfficial || cleanSystemName(pe.verifyReport && pe.verifyReport.systemName);
  if (kind !== 'activity' && !officialName) throw stateError('official_name_required');
  if (editSecretHit(kind, pe, pe.verifyReport && pe.verifyReport.systemName)) {
    throw stateError('secret_field_not_accepted');
  }
  if (editProfanityHit(kind, pe, pe.verifyReport && pe.verifyReport.systemName)) {
    throw stateError('profanity_blocked');
  }
  if (kind === 'activity' && pe.expiresAt &&
      new Date(pe.expiresAt).getTime() <= Date.now()) {
    throw stateError('activity_expired');
  }
  const checkedAt = pe.verifyReport && pe.verifyReport.checkedAt;
  if ((!checkedAt ||
       Date.now() - new Date(checkedAt).getTime() > config.verifyStaleDays * 86400e3) &&
      review.reviewer !== 'human') {
    throw stateError('verify_stale');
  }
  if (kind !== 'activity' && inviteMismatchFor(pe.inviteUrl, pe.url) &&
      review.reviewer !== 'human') {
    throw stateError('invite_domain_mismatch_human_only');
  }
  const seq = editSeqOf(sub);
  const reviewId = detId('rev_', 'approve_edit:' + submissionId + ':' + seq);
  const _auditRes = await auditIntent(db, {
    _id: reviewId, submissionId, action: 'approve_edit',
    reviewer: review.reviewer, rationale: review.rationale,
    createdAt: nowIso(), editSeq: seq,
    stationKey: pe.stationKey || sub.stationKey || '',
    activityKey: pe.activityKey || sub.activityKey || '',
  });
  // B10: remember pre-claim reviewable status so pre-mutation recheck failures
  // and expired crash leases CAS-rollback editStatus out of 'approving' without touching any live replacement.
  const prevEditStatus = EDIT_REVIEWABLE.includes(sub.editStatus)
    ? sub.editStatus
    : (EDIT_REVIEWABLE.includes(sub.editPrevStatus) ? sub.editPrevStatus : 'needs_human');
  const rollbackApproving = async () => {
    await casWhere(db, 'submissions',
      { _id: submissionId, editSeq: seq, editStatus: 'approving' },
      { editStatus: prevEditStatus, editPrevStatus: '', editApprovingAt: null, updatedAt: nowIso() }).catch(() => false);
  };
  // Claim the replace: a concurrent delete/edit resolves against editSeq.
  const claimed = await casWhere(db, 'submissions',
    { _id: submissionId, editSeq: seq, editStatus: { $in: [...EDIT_REVIEWABLE, 'approving'] } },
    { editStatus: 'approving', editPrevStatus: prevEditStatus, editApprovingAt: nowIso(), updatedAt: nowIso() });
  if (!claimed) throw stateError('invalid_state:concurrent');
  const vr = pe.verifyReport || {};
  let entityId = sub.listedId || null;
  if (kind === 'activity') {
    const ent = await ownEntity(db, sub);
    if (!ent || ent.status !== 'listed' || ent.sourceSubmissionId !== submissionId) {
      await rollbackApproving();
      throw stateError('invalid_state:entity_not_listed');
    }
    // editApprovalRecheck: MUST run BEFORE mutating the live public `activities`
    // row so a failed recheck never revives a delisted activity without rollback.
    const delistedNow = await queryAll(db, 'activities',
      { where: { status: 'delisted' }, orderBy: ['updatedAt', 'asc'] });
    const revivedNow = delistedNow.some((r) => r._id !== ent._id
      && ((r.activityKey && pe.activityKey && r.activityKey === pe.activityKey)
        || (r.url && pe.url && (() => { try {
          const a = new URL(r.url); const b = new URL(pe.url);
          return registrableDomain(a.hostname) === registrableDomain(b.hostname)
            && a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '');
        } catch (e) { return false; } })())));
    if (revivedNow) {
      await rollbackApproving();
      throw stateError('duplicate_activity_delisted');
    }
    const ownNow = await db.query('submissions', {
      where: { kind: 'activity', deviceHash: sub.deviceHash, status: { $in: ACTIVITY_ACTIVE } },
      limit: 1000, skipCount: true,
    });
    const othersNow = ownNow.rows.filter((r) => r._id !== sub._id
      && ((r.activityKey && pe.activityKey && r.activityKey === pe.activityKey)
        || (pe.titleKey && (r.titleKey === pe.titleKey || (!r.titleKey && titleKey(r.title) === pe.titleKey)))));
    if (othersNow.length >= 3) {
      await rollbackApproving();
      throw stateError('activity_share_limit');
    }
    entityId = ent._id;
    const movedAct = await casWhere(db, 'activities',
      { _id: ent._id, status: 'listed', sourceSubmissionId: submissionId },
      {
        title: pe.title, description: pe.description, url: pe.url,
        inviteCode: pe.inviteCode || '', remark: pe.remark || '',
        category: pe.category, expiresAt: pe.expiresAt,
        activityKey: pe.activityKey, titleKey: pe.titleKey,
        registerCount: ent.registerCount || 0,
        registerCountBase: ent.registerCountBase || 0,
        listedAt: ent.listedAt || nowIso(), updatedAt: nowIso(),
      });
    if (!movedAct) {
      await rollbackApproving();
      throw stateError('invalid_state:entity_not_listed');
    }
    // Announcement mirrors the activity: update in place, never duplicate.
    const annId = detId('ann_', 'activity:' + ent._id + ':' + generationOf(sub));
    const annPatch = {
      kind: 'activity', stationId: null, activityId: ent._id,
      stationName: '活动分享', title: pe.title, content: pe.description,
      publishedAt: nowIso(), fetchedAt: nowIso(), lastSeenAt: nowIso(),
      sourceUrl: pe.url || '', expiresAt: pe.expiresAt, status: 'listed',
      dedupeKey: 'activity:' + ent._id,
    };
    // announcementNotRevived: a rejected/hidden/deleted announcement
    // is never overwritten back to listed by an edit approval.
    const existingAnn = await db.getById('announcements', annId).catch(() => null);
    const announcementNotRevived = !!(existingAnn
      && ['rejected', 'hidden', 'deleted'].includes(existingAnn.status)
      || (existingAnn && (existingAnn.deletedAt || existingAnn.deletedByType)));
    if (!announcementNotRevived) {
      const annMoved = await db.updateWhere('announcements',
        { _id: annId, status: { $in: ['listed', 'pending_review'] } }, annPatch).catch(() => 0);
      if (!annMoved && !existingAnn) {
        await insertIfAbsent(db, 'announcements',
          Object.assign({ _id: annId }, annPatch));
      }
    }
  } else {
    const oldEnt = await ownEntity(db, sub);
    if (!oldEnt || oldEnt.status !== 'listed' ||
        oldEnt.sourceSubmissionId !== submissionId) {
      await rollbackApproving();
      throw stateError('invalid_state:entity_not_listed');
    }
    const stationDoc = {
      name: officialName, officialName, submittedName: pe.name,
      registerEnabled: vr.registerEnabled != null ? vr.registerEnabled : null,
      registerState: vr.registerState || 'unknown',
      registerMethods: Array.isArray(vr.registerMethods) ? vr.registerMethods : [],
      url: pe.url, stationKey: pe.stationKey,
      type: vr.detectedType && vr.detectedType !== 'unknown' ? vr.detectedType : pe.type,
      stationKind: pe.stationKind === 'paid' ? 'paid'
        : pe.stationKind === 'charity' ? 'charity' : 'unknown',
      systemName: officialName,
      modelCount: vr.modelCount != null ? vr.modelCount : null,
      inviteUrl: pe.inviteUrl || '', remark: pe.remark || '', note: pe.note || '',
      inviteDomainMatch: pe.inviteUrl ? !inviteMismatchFor(pe.inviteUrl, pe.url) : null,
      status: 'listed', sourceSubmissionId: submissionId,
      delistedAt: null, delistActorType: '', delistReason: '', delistReasonText: '',
      updatedAt: nowIso(),
    };
    if (oldEnt.stationKey === pe.stationKey) {
      // Same entity: single-row update = the atomic visible swap. Counts,
      // listedAt and lastClickAt carry over untouched.
      entityId = oldEnt._id;
      const movedSt = await casWhere(db, 'stations',
        { _id: oldEnt._id, status: 'listed', sourceSubmissionId: submissionId },
        Object.assign({}, stationDoc, {
          registerCount: oldEnt.registerCount || 0,
          registerCountBase: oldEnt.registerCountBase || 0,
          listedAt: oldEnt.listedAt || nowIso(),
          lastClickAt: oldEnt.lastClickAt || null,
        }));
      if (!movedSt) { await rollbackApproving(); throw stateError('invalid_state:entity_not_listed'); }
    } else {
      // URL changed: new entity id. Register count bridges via
      // registerCountBase read fresh from the old entity at replace time,
      // so clicks during the pending window are included.
      const newId = stationClaimId(pe.stationKey);
      entityId = newId;
      const base = oldEnt.registerCount || 0;
      const doc = Object.assign({}, stationDoc, {
        registerCount: base, registerCountBase: base,
        listedAt: oldEnt.listedAt || nowIso(),
        lastClickAt: oldEnt.lastClickAt || null,
      });
      const claimEnt = await db.getById('stations', newId).catch(() => null);
      if (claimEnt && claimEnt.status === 'listed' &&
          claimEnt.sourceSubmissionId === submissionId) {
        // Crash-retry: replacement already listed, keep its live counts.
        await casWhere(db, 'stations',
          { _id: newId, status: 'listed', sourceSubmissionId: submissionId },
          Object.assign({}, stationDoc, {
            registerCount: claimEnt.registerCount || 0,
            registerCountBase: claimEnt.registerCountBase || 0,
            listedAt: claimEnt.listedAt || doc.listedAt,
            lastClickAt: claimEnt.lastClickAt || doc.lastClickAt,
          }));
      } else {
        const movedClaim = await casWhere(db, 'stations',
          { _id: newId, status: 'claim', sourceSubmissionId: submissionId }, doc);
        if (!movedClaim) { await rollbackApproving(); throw stateError('invalid_state:station_claim_lost'); }
      }
      // New version listed first, then the old row goes: readers never see
      // a gap, at most a momentary duplicate under two different keys.
      await db.removeWhere('stations',
        { _id: oldEnt._id, status: 'listed', sourceSubmissionId: submissionId });
      await hideAnnouncements(db, { stationId: oldEnt._id });
    }
  }
  // Swap the submission fields to the new version and clear the pending
  // edit. A delete that won meanwhile makes this CAS fail (status moved),
  // and its sweep (by sourceSubmissionId) delists the replaced entity.
  const swapPatch = Object.assign({}, pe, {
    verifyReport: suppliedOfficial
      ? Object.assign({}, vr, { systemName: suppliedOfficial }) : vr,
    detectedType: vr.detectedType || sub.detectedType || 'unknown',
    inviteDomainMatch: kind === 'activity' ? null
      : (pe.inviteUrl ? !inviteMismatchFor(pe.inviteUrl, pe.url) : null),
    listedId: entityId, pendingEdit: null, editStatus: '', editPrevStatus: '', editApprovingAt: null,
    editReviewReason: '', reviewReason: '', updatedAt: nowIso(),
  });
  delete swapPatch.submittedAt;
  delete swapPatch.editSeq;
  const swapped = await casWhere(db, 'submissions',
    { _id: submissionId, status: 'approved', editSeq: seq, editStatus: 'approving' },
    swapPatch);
  if (!swapped) {
    const fresh = await db.getById('submissions', submissionId).catch(() => null);
    if (!fresh || fresh.status !== 'approved' || !fresh.pendingEdit) {
      throw stateError('invalid_state:submission_deleted');
    }
    throw stateError('invalid_state:concurrent');
  }
  await auditFinalize(db, (_auditRes && _auditRes.id) || reviewId);
  return entityId;
}

// ---- custom activity share: POST /submitStation {kind:'activity',...} ----
// Same submission/review pipeline as stations; approval lists into the
// activities collection and expiry auto-delists via listActivities filter.
async function submitActivity(req, deps, body) {
  const d = deps || {};
  const db = d.db || getDb();
  const v = validateActivitySubmission(body);
  if (!v.ok) return fail(req, 400, v.code, v.message);
  if (!config.ipSalt) return fail(req, 500, 'server_misconfigured', '投稿服务未配置好，请稍后再试');
  if (badStringField(body, 'deviceId') || badStringField(body, 'clientSubmissionId')) {
    return fail(req, 400, 'invalid_param_type', '参数类型无效');
  }
  if (isDevAnon(body.deviceId)) {
    return fail(req, 400, 'device_id_unavailable', '设备标识不可用，无法投稿');
  }
  if (body.deviceId && String(body.deviceId).length > 128) {
    return fail(req, 400, 'invalid_device_id', 'deviceId 过长');
  }
  const ipHash = req.ip ? hmac(config.ipSalt, 'ip:' + req.ip) : '';
  const deviceHash = body.deviceId ? hmac(config.ipSalt, 'dev:' + String(body.deviceId)) : '';
  if (!ipHash && !deviceHash) return fail(req, 400, 'missing_device_id', '缺少 deviceId');
  const cid = clientSubmissionIdOf(body);
  if (cid === null) return fail(req, 400, 'invalid_client_submission_id', 'clientSubmissionId 格式无效');
  const aKey = activityKey(v.value.url, v.value.inviteCode);
  const tKey = titleKey(v.value.title);
  const ownerVal = deviceHash || ipHash;
  const ownerField = deviceHash ? 'deviceHash' : 'ipHash';
  // Parallel prechecks (idempotency + delisted + share-cap + rate) to stay
  // well inside CloudBase function timeout while preserving exact error order.
  const verifiedAct = await isVerifiedDevice(db, deviceHash);
  const [priorAct, delistedActRows, existingShares, preLimitedAct, rejectedMine, deletedRejectedMine] = await Promise.all([
    findByClientSubmissionId(db, deviceHash, cid),
    // C27 full scan: delisted beyond 500 must not revive.
    queryAll(db, 'activities', { where: { status: 'delisted' }, orderBy: ['updatedAt', 'asc'] }),
    db.query('submissions', {
      where: { kind: 'activity', [ownerField]: ownerVal, status: { $in: ACTIVITY_ACTIVE } },
      limit: 1000,
    }),
    ratePrecheck(req, db, ipHash, deviceHash, verifiedAct),
    // C30: own rejected share of the same activity is a tombstone (including
    // rejected rows subsequently soft-deleted via deleteSubmission).
    db.query('submissions', {
      where: { kind: 'activity', [ownerField]: ownerVal, activityKey: aKey, status: { $in: ['rejected', 'auto_rejected'] } },
      limit: 5, skipCount: true,
    }),
    db.query('submissions', {
      where: { kind: 'activity', [ownerField]: ownerVal, activityKey: aKey, status: 'deleted', deletedFromStatus: { $in: ['rejected', 'auto_rejected'] } },
      limit: 5, skipCount: true,
    }),
  ]);
  const delistedActs = { rows: delistedActRows };
  if (rejectedMine.rows.length || (deletedRejectedMine && deletedRejectedMine.rows && deletedRejectedMine.rows.length)) {
    return fail(req, 409, 'duplicate_activity_rejected', '这个活动此前已被拒绝，不能重新投稿');
  }
  if (priorAct) { const conflict = clientSubmissionIdConflict(req, priorAct, 'activity', aKey, tKey); if (conflict) return conflict; return idempotentReplay(req, priorAct); }
  // Same activity may be shared by many users (each with their own invite
  // link); users pick whose link to register through. No duplicate block
  // for listed/pending activities. Only a delisted (taken-down) activity
  // stays blocked — judged by normalised activityKey, so a trailing slash,
  // www., a fresh aff, or a subdomain respelling cannot revive it.
  const revived = delistedActs.rows.some((r) => {
    if ((r.activityKey && r.activityKey === aKey) ||
        (!r.activityKey && activityKey(r.url, r.inviteCode) === aKey && aKey)) return true;
    // Subdomain respelling: same registrable domain + same path.
    if (r.url && v.value.url) {
      try {
        const a = new URL(r.url); const b = new URL(v.value.url);
        return registrableDomain(a.hostname.replace(/^\[/, '').replace(/\]$/, '')) ===
          registrableDomain(b.hostname.replace(/^\[/, '').replace(/\]$/, '')) &&
          a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '');
      } catch (e) { return false; }
    }
    return false;
  });
  if (revived) {
    return fail(req, 409, 'duplicate_activity_delisted', '这个活动此前已被下架，不能重新投稿');
  }
  // Share-cap precheck before rate precheck: when both limits are hit the
  // specific 同一活动最多3条 error wins (and neither path writes a row).
  {
    const mineShares = existingShares.rows.filter((r) =>
      (r.activityKey && r.activityKey === aKey) ||
      (!r.activityKey && activityKey(r.url, r.inviteCode) === aKey) ||
      (tKey && (r.titleKey === tKey || (!r.titleKey && titleKey(r.title) === tKey))));
    if (existingShares.total > 1000 || mineShares.length >= 3) {
      return fail(req, 409, 'activity_share_limit', '同一活动你最多分享 3 条，已达上限');
    }
  }
  if (preLimitedAct) return preLimitedAct;
  const doc = {
    kind: 'activity', name: v.value.title, title: v.value.title,
    description: v.value.description, url: v.value.url, inviteCode: v.value.inviteCode || '', remark: v.value.remark || '',
    category: v.value.category, expiresAt: v.value.expiresAt,
    activityKey: aKey, titleKey: tKey, listedId: null,
    type: 'unknown', note: '', inviteUrl: '', inviteDomainMatch: null,
    status: 'received', verifyReport: null, ipHash, deviceHash,
    clientSubmissionId: cid || '',
    createdAt: nowIso(), updatedAt: nowIso(),
  };
  const id = await insertActivitySubmission(db, doc, deviceHash, ipHash, aKey, tKey, existingShares);
  if (id && cid) {
    // B02: 并行同 cid 双发可能各占一槽，按确定性全序 (createdAt, _id) 选唯一赢家；
    // 赢家绝不撤行，仅输家在确认赢家仍存在后撤自己并返回同一赢家 ID。
    const twins = await db.query('submissions', { where: { deviceHash, clientSubmissionId: cid }, orderBy: ['createdAt', 'asc'], limit: 10, skipCount: true });
    const sortedTwins = (twins.rows || []).slice().sort((a, b) => {
      const ca = String(a.createdAt || ''), cb = String(b.createdAt || '');
      if (ca !== cb) return ca < cb ? -1 : 1;
      const ia = String(a._id || ''), ib = String(b._id || '');
      return ia < ib ? -1 : (ia > ib ? 1 : 0);
    });
    const winner = sortedTwins[0];
    if (winner && winner._id !== id) {
      const winnerAlive = await db.getById('submissions', winner._id).catch(() => null);
      if (winnerAlive) {
        await db.remove('submissions', id);
        const conflict = clientSubmissionIdConflict(req, winnerAlive, 'activity', aKey, tKey);
        if (conflict) return conflict;
        return idempotentReplay(req, winnerAlive);
      }
    }
  }
  if (!id) {
    return fail(req, 409, 'activity_share_limit', '同一活动你最多分享 3 条，已达上限');
  }
  const [shareLimited, limited] = await Promise.all([
    claimActivityShareSlot(req, db, id, ipHash, aKey, tKey),
    claimRateSlot(req, db, id, ipHash, deviceHash, verifiedAct),
  ]);
  if (shareLimited) return shareLimited;
  if (limited) return limited;
  const report = await boundedVerify('activity', () => verifyActivity(v.value, { fetchImpl: d.fetchImpl, skipDnsCheck: d.skipDnsCheck, budgetMs: config.submitVerifyBudgetMs }));
  // Auto-review (2026-12-22): pass auto-lists below; fail (ad/phishing
  // keywords, IP link) and needs_human both go to human review, never
  // auto-rejected and never auto-listed.
  const status = report.verdict === 'pass' ? 'pending' : 'needs_human';
  // CAS from 'received': if the owner withdrew mid-verify, do not resurrect.
  const moved = await casStatus(db, 'submissions', id, ['received'],
    { status, verifyReport: report, updatedAt: nowIso() });
  if (!moved) return ok(req, { accepted: false, submissionId: id, status: 'deleted', kind: 'activity', message: '投稿已删除' });
  if (config.autoApprove && report.verdict === 'pass') {
    try {
      await approveSubmission(db, id, { reviewer: 'auto', rationale: '活动链接自动检查全过，云审核自动通过上架' });
      return ok(req, { accepted: true, submissionId: id, status: 'listed', kind: 'activity', warnings: v.value.warnings || [], message: '已通过并上架，可在「活动分享」查看' });
    } catch (e) {
      // Approve-time re-scan (secret/profanity) blocked auto-listing:
      // escalate to human instead of leaving it in the auto-pass pile.
      try { await casStatus(db, 'submissions', id, ['pending'], { status: 'needs_human', updatedAt: nowIso() }); } catch (e2) {}
    }
  }
  const warnings = v.value.warnings || [];
  return ok(req, {
    accepted: true, submissionId: id, status, kind: 'activity', warnings,
    message: (status === 'needs_human' ? '已转人工审核队列: ' + report.reasons.join('；')
      : '已进入审核队列，通过后会出现在活动分享') +
      (warnings.length ? '（' + warnings.join('；') + '）' : ''),
  });
}

// ---- submitStation: POST {name,url,type,note,deviceId,honeypot} ----
// No secrets accepted. Rate-limited per hashed IP + hashed device id.
async function submitStation(event, deps) {
  const req = parseEvent(event);
  try {
    return await submitStationInner(req, deps);
  } catch (e) {
    // Row may already be stored ('received'); say so truthfully in
    // Chinese instead of crashing the function (client previously saw
    // raw FUNCTIONS_INVOCATION_FAILED and marked the card failed).
    console.error('submitStation error', e && (e.code || e.message || e));
    return fail(req, 500, 'submit_failed',
      '投稿服务异常，投稿可能已收到，请在「我的投稿」刷新状态确认，不要重复投稿');
  } finally {
    invalidateAnnCache();
  }
}
async function submitStationInner(req, deps) {
  const pf = preflight(req); if (pf) return pf;
  const d = deps || {};
  const db = d.db || getDb();
  const body = req.body || {};
  if (body.honeypot) return ok(req, { accepted: true }); // bot trap: pretend success, store nothing
  // Edit-resubmit reuses this endpoint (old apps never send the field).
  if (body.editSubmissionId != null && body.editSubmissionId !== '') {
    return editSubmission(req, deps, body);
  }
  /* 活动分流：kind=activity 为准；旧版/旧卡重试 payload 可能没带 kind
     却带 title/description 且无 name——按字段形状推断为活动，绝不让
     活动投稿落进站名校验报 invalid_name（真机实证）。 */
  if (body.kind === 'activity' ||
      (!body.name && (body.title || body.description))) {
    return submitActivity(req, deps, body);
  }
  const v = validateSubmission(body);
  if (!v.ok) return fail(req, 400, v.code, v.message);
  if (!config.ipSalt) return fail(req, 500, 'server_misconfigured', '投稿服务未配置好，请稍后再试');

  if (badStringField(body, 'deviceId') || badStringField(body, 'clientSubmissionId')) {
    return fail(req, 400, 'invalid_param_type', '参数类型无效');
  }
  if (isDevAnon(body.deviceId)) {
    return fail(req, 400, 'device_id_unavailable', '设备标识不可用，无法投稿');
  }
  if (body.deviceId && String(body.deviceId).length > 128) {
    return fail(req, 400, 'invalid_device_id', 'deviceId 过长');
  }
  const ipHash = req.ip ? hmac(config.ipSalt, 'ip:' + req.ip) : '';
  const deviceHash = body.deviceId ? hmac(config.ipSalt, 'dev:' + String(body.deviceId)) : '';
  if (!ipHash && !deviceHash) return fail(req, 400, 'missing_device_id', '缺少 deviceId');

  const cid = clientSubmissionIdOf(body);
  if (cid === null) return fail(req, 400, 'invalid_client_submission_id', 'clientSubmissionId 格式无效');
  const key = stationKey(v.value.url);
  const verified = await isVerifiedDevice(db, deviceHash);
  const [priorSub, dup, preLimited] = await Promise.all([
    findByClientSubmissionId(db, deviceHash, cid),
    findDuplicate(db, key, null, v.value.url, v.value.inviteUrl),
    ratePrecheck(req, db, ipHash, deviceHash, verified),
  ]);
  if (priorSub) { const conflict = clientSubmissionIdConflict(req, priorSub, 'station', key, ''); if (conflict) return conflict; return idempotentReplay(req, priorSub); }
  if (dup && dup.indexOf('delisted:') === 0) {
    return fail(req, 409, 'duplicate_station_delisted', '这个站点此前已被下架，不能重新投稿复活');
  }
  if (dup && dup.indexOf('rejected:') === 0) {
    return fail(req, 409, 'duplicate_station_rejected', '这个站点此前已被拒绝，不能重新投稿');
  }
  if (dup) return fail(req, 409, 'duplicate_station', '这个站点已收录或已在审核队列中');
  if (preLimited) return preLimited;

  const doc = {
    kind: 'station', name: v.value.name, url: normalizeStationUrl(v.value.url), stationKey: key,
    type: v.value.type, detectedType: 'unknown', stationKind: v.value.stationKind, note: v.value.note, remark: v.value.remark || '',
    inviteUrl: v.value.inviteUrl || '', inviteDomainMatch: null,
    status: 'received', verifyReport: null, ipHash, deviceHash,
    clientSubmissionId: cid || '',
    createdAt: nowIso(), updatedAt: nowIso(),
  };
  let id;
  if (cid) {
    // 确定性 id = 并行同 cid 只建一行; 输家回赢家原投稿。
    doc._id = detId('sub_', 'client:' + deviceHash + ':' + cid);
    const inserted = await insertIfAbsent(db, 'submissions', doc);
    if (!inserted) {
      const winner = await db.getById('submissions', doc._id);
      if (winner) { const conflict = clientSubmissionIdConflict(req, winner, 'station', key, ''); if (conflict) return conflict; return idempotentReplay(req, winner); }
      return fail(req, 409, 'duplicate_station', '这个站点已收录或已在审核队列中');
    }
    id = doc._id;
  } else {
    id = await db.insert('submissions', doc);
  }
  // Claim the stationKey atomically before spending rate/verify budget:
  // exactly one parallel submission of this station proceeds.
  const claim = await claimStation(db, key, id, {
    name: v.value.name, url: doc.url, type: v.value.type, stationKind: v.value.stationKind,
  });
  if (!claim.ok) {
    await db.remove('submissions', id);
    return fail(req, 409, claim.code,
      claim.code === 'duplicate_station_delisted'
        ? '这个站点此前已被下架，不能重新投稿复活'
        : '这个站点已收录或已在审核队列中');
  }
  const limited = await claimRateSlot(req, db, id, ipHash, deviceHash, verified);
  if (limited) { await releaseStationClaim(db, key, id); return limited; }

  const report = await boundedVerify('station', () => verifyStation(
    Object.assign({}, v.value, { url: normalizeStationUrl(v.value.url) }),
    { fetchImpl: d.fetchImpl, skipDnsCheck: d.skipDnsCheck, budgetMs: config.submitVerifyBudgetMs, findDuplicate: (k) => findDuplicate(db, k, id, v.value.url, v.value.inviteUrl) }));

  const status = report.verdict === 'pass' ? 'pending' : 'needs_human';
  const moved = await casStatus(db, 'submissions', id, ['received'], {
    status, verifyReport: report, detectedType: report.detectedType,
    inviteDomainMatch: report.inviteDomainMatch != null ? report.inviteDomainMatch : null,
    updatedAt: nowIso(),
  });
  if (!moved) {
    await releaseStationClaim(db, key, id);
    return ok(req, { accepted: false, submissionId: id, status: 'deleted', message: '投稿已删除' });
  }

  // Auto-review ON by default (2026-12-22): clean pass auto-lists;
  // fail/needs_human stay in the human queue above. Env=false disables.
  if (config.autoApprove && report.verdict === 'pass') {
    try {
      await approveSubmission(db, id, { reviewer: 'auto', rationale: '自动验站全过，云审核自动通过上架' });
      return ok(req, { accepted: true, submissionId: id, status: 'listed', warnings: v.value.warnings || [], message: '已通过并上架，可在「新站分享」查看' });
    } catch (e) {
      try { await casStatus(db, 'submissions', id, ['pending'], { status: 'needs_human', updatedAt: nowIso() }); } catch (e2) {}
    }
  }
  const warnings = v.value.warnings || [];
  return ok(req, {
    accepted: true, submissionId: id, status, warnings,
    message: (status === 'needs_human' ? '已转人工审核队列: ' + report.reasons.join('；')
      : '已进入审核队列，通过后会出现在站点清单') +
      (warnings.length ? '（' + warnings.join('；') + '）' : ''),
  });
}

// Review state machine: pending/needs_human are the only reviewable
// states. approved/rejected/auto_rejected are terminal for approve/reject/
// escalate — a second approve must not mint a second listing/announcement,
// and reject-after-approve must go through delist instead.
// 'received' included so submissions stuck by a mid-submit crash (row
// stored, status never advanced) stay reviewable instead of invisible.
const REVIEWABLE = ['received', 'pending', 'needs_human'];
function stateError(code) { const e = new Error(code); e.code = code; return e; }

// Approve-time re-scan: submit-time validation is not the last word. A
// legacy row, a scan-pattern update, or station-controlled systemName
// must not carry a secret into the public list via approval.
function submissionSecretHit(sub) {
  if (sub.kind === 'activity') {
    return hasSecretText(sub.title, sub.description, sub.remark, sub.inviteCode) ||
      hasSecretUrl(sub.url);
  }
  return hasSecretText(sub.name, sub.note, sub.remark,
    sub.verifyReport && sub.verifyReport.systemName) ||
    hasSecretUrl(sub.url) || hasSecretUrl(sub.inviteUrl);
}
// Recomputed at approve time, never trusting the stored flag: a null
// inviteDomainMatch (station unreachable at verify, legacy row) used to
// let Muse approve a cross-domain invite.
function inviteMismatch(sub) {
  if (!sub.inviteUrl) return false;
  let port = '';
  try { port = new URL(sub.inviteUrl).port; } catch (e) { return true; }
  return !sameSiteDomain(sub.inviteUrl, sub.url) || !!(port && port !== '443');
}
// Approve-time profanity/keyword re-scan (legacy rows, list updates).
function submissionProfanityHit(sub) {
  const fields = sub.kind === 'activity'
    ? [sub.title, sub.description, sub.remark]
    : [sub.name, sub.note, sub.remark,
       sub.verifyReport && sub.verifyReport.systemName];
  return fields.some((f) => f && (findProfanity(f) || keywords.scan(f).blockHits.length));
}
// Verify-report freshness: approving weeks later on a stale probe (site
// may have changed hands / turned phishing) is not a review. Muse/auto
// are blocked; a human with rationale may still approve after rechecking.
function verifyStale(sub) {
  const checkedAt = sub.verifyReport && sub.verifyReport.checkedAt;
  const base = checkedAt || sub.createdAt;
  if (!base) return true;
  return Date.now() - new Date(base).getTime() > config.verifyStaleDays * 86400e3;
}

// C26: an 'approved' submission whose entity never listed (crash after
// the approve CAS) must not stay 审核中 forever. After the stuck window
// it returns to needs_human (claim row kept, so re-approve can list it).
async function recoverStuckApproved(db, sub) {
  if (!sub || sub.status !== 'approved') return sub;
  const coll = sub.kind === 'activity' ? 'activities' : 'stations';
  let ent = sub.listedId ? await db.getById(coll, sub.listedId).catch(() => null) : null;
  if (!ent) {
    const q = await db.query(coll, { where: { sourceSubmissionId: sub._id }, limit: 1, skipCount: true });
    ent = q.rows[0] || null;
  }
  if (ent && ent.status === 'listed') return sub;
  const stuckMs = (config.approvedStuckMinutes || 15) * 60e3;
  if (Date.now() - new Date(sub.updatedAt || sub.createdAt || 0).getTime() <= stuckMs) return sub;
  const moved = await casWhere(db, 'submissions',
    { _id: sub._id, status: 'approved' },
    { status: 'needs_human', listedId: null, stuckRecoveredAt: nowIso(), updatedAt: nowIso() });
  if (!moved) return db.getById('submissions', sub._id);
  return Object.assign({}, sub, { status: 'needs_human', listedId: null });
}

// B10 crash lease recovery: if a process died after claiming editStatus:'approving'
// and BEFORE mutating the live entity, release the expired lease back to a reviewable
// state via CAS. If the live entity replacement already took effect, NEVER roll back
// so a retry of approveEditSubmission can complete the idempotent swap.
async function recoverStuckApprovingEdit(db, sub) {
  if (!sub || sub.status !== 'approved' || sub.editStatus !== 'approving' || !sub.pendingEdit) return sub;
  const leaseAt = sub.editApprovingAt || sub.updatedAt || sub.createdAt || 0;
  const leaseMs = new Date(leaseAt).getTime();
  const stuckMs = (config.approvedStuckMinutes || 15) * 60e3;
  if (!Number.isFinite(leaseMs) || Date.now() - leaseMs <= stuckMs) return sub;
  const pe = sub.pendingEdit;
  const kind = sub.kind === 'activity' ? 'activity' : 'station';
  let alreadyReplaced = false;
  if (kind === 'activity') {
    const ent = await ownEntity(db, sub);
    if (ent && ent.status === 'listed' && ent.sourceSubmissionId === sub._id) {
      const entUpMs = new Date(ent.updatedAt || 0).getTime();
      const fieldsMatch =
        (ent.title || '') === (pe.title || '') &&
        (ent.description || '') === (pe.description || '') &&
        (ent.url || '') === (pe.url || '') &&
        (ent.inviteCode || '') === (pe.inviteCode || '') &&
        (ent.remark || '') === (pe.remark || '') &&
        (ent.category || '') === (pe.category || '') &&
        (ent.activityKey || '') === (pe.activityKey || '') &&
        (ent.expiresAt || null) === (pe.expiresAt || null);
      if (fieldsMatch && Number.isFinite(entUpMs) && entUpMs >= leaseMs) {
        alreadyReplaced = true;
      }
    }
  } else {
    const oldEnt = await ownEntity(db, sub);
    if (pe.stationKey && (!oldEnt || oldEnt.stationKey !== pe.stationKey)) {
      const newEnt = await db.getById('stations', stationClaimId(pe.stationKey)).catch(() => null);
      if (newEnt && newEnt.status === 'listed' && newEnt.sourceSubmissionId === sub._id) {
        alreadyReplaced = true;
      }
    } else if (oldEnt && oldEnt.status === 'listed' && oldEnt.sourceSubmissionId === sub._id) {
      const entUpMs = new Date(oldEnt.updatedAt || 0).getTime();
      const fieldsMatch =
        (oldEnt.url || '') === (pe.url || '') &&
        (oldEnt.stationKey || '') === (pe.stationKey || '') &&
        (oldEnt.submittedName || '') === (pe.name || '') &&
        (oldEnt.inviteUrl || '') === (pe.inviteUrl || '') &&
        (oldEnt.remark || '') === (pe.remark || '') &&
        (oldEnt.note || '') === (pe.note || '');
      if (fieldsMatch && Number.isFinite(entUpMs) && entUpMs >= leaseMs) {
        alreadyReplaced = true;
      }
    }
  }
  if (alreadyReplaced) return sub;
  const seq = editSeqOf(sub);
  const restoreStatus = EDIT_REVIEWABLE.includes(sub.editPrevStatus) ? sub.editPrevStatus : 'needs_human';
  const recoveredAt = nowIso();
  const moved = await casWhere(db, 'submissions',
    { _id: sub._id, status: 'approved', editSeq: seq, editStatus: 'approving' },
    { editStatus: restoreStatus, editPrevStatus: '', editApprovingAt: null, editStuckRecoveredAt: recoveredAt, updatedAt: recoveredAt });
  if (!moved) return (await db.getById('submissions', sub._id).catch(() => null)) || sub;
  return Object.assign({}, sub, { editStatus: restoreStatus, editPrevStatus: '', editApprovingAt: null, editStuckRecoveredAt: recoveredAt, updatedAt: recoveredAt });
}

async function approveSubmission(db, submissionId, review) {
  let sub = await db.getById('submissions', submissionId);
  if (!sub) throw stateError('submission_not_found');
  sub = await recoverStuckApproved(db, sub);
  if (!REVIEWABLE.includes(sub.status)) throw stateError('invalid_state:' + sub.status);
  // C02 hard closure: a station lists only with an official name — from
  // verify (system_name/site_name/title) or supplied by the reviewer who
  // verified it (approve body.officialName). No fallback to submitted name.
  const suppliedOfficial = cleanSystemName(review.officialName);
  const officialName = sub.kind === 'activity' ? ''
    : suppliedOfficial || cleanSystemName(sub.verifyReport && sub.verifyReport.systemName);
  if (sub.kind !== 'activity' && !officialName) throw stateError('official_name_required');
  if (submissionSecretHit(sub)) throw stateError('secret_field_not_accepted');
  if (submissionProfanityHit(sub)) throw stateError('profanity_blocked');
  if (sub.kind === 'activity' && sub.expiresAt &&
      new Date(sub.expiresAt).getTime() <= Date.now()) {
    throw stateError('activity_expired');
  }
  if (verifyStale(sub) && review.reviewer !== 'human') {
    throw stateError('verify_stale');
  }
  if (inviteMismatch(sub) && review.reviewer !== 'human') {
    throw stateError('invite_domain_mismatch_human_only');
  }
  const fromStatus = sub.status;
  // Roll the submission back to reviewable only if it is still in the
  // approved state we put it in (a concurrent owner-delete wins).
  async function rollback(listedId) {
    await casWhere(db, 'submissions',
      { _id: submissionId, status: 'approved', listedId },
      { status: fromStatus, listedId: null, updatedAt: nowIso() });
  }
  // C24/C25: audit intent (generation-scoped id) before listing, finalise
  // after. A crash in between leaves an intent a retry can finalise.
  const approveReviewId = detId('rev_', 'approve:' + submissionId + ':' + generationOf(sub));
  let _approveAuditId = approveReviewId;
  async function recordReviewIntent(fields) {
    const res = await auditIntent(db, Object.assign({
      _id: approveReviewId,
      submissionId, action: 'approve', reviewer: review.reviewer,
      rationale: review.rationale, createdAt: nowIso(),
      stationKey: sub.stationKey || '', activityKey: sub.activityKey || '',
    }, fields));
    if (res && res.id) _approveAuditId = res.id;
  }
  async function recordReview(fields) {
    await recordReviewIntent(fields);
    await auditFinalize(db, _approveAuditId);
  }

  if (sub.kind === 'activity') {
    const activityId = detId('act_', 'activity:' + submissionId + ':' + generationOf(sub));
    const prior = await db.query('activities', { where: { sourceSubmissionId: submissionId }, limit: 5 });
    if (prior.rows.some((r) => r._id !== activityId || r.status === 'delisted')) {
      throw stateError('invalid_state:already_listed');
    }
    await recordReviewIntent({ stationId: null, activityId });
    // Claim the submission first: parallel approve/reject/delete resolve
    // to one winner here, before any listing row exists.
    const claimed = await casStatus(db, 'submissions', submissionId, REVIEWABLE,
      { status: 'approved', listedId: activityId, updatedAt: nowIso() });
    if (!claimed) throw stateError('invalid_state:concurrent');
    let listed = prior.rows.length > 0;
    try {
      if (!listed) {
        const inserted = await insertIfAbsent(db, 'activities', {
          _id: activityId,
          title: sub.title, description: sub.description, url: sub.url,
          inviteCode: sub.inviteCode || '', remark: sub.remark || '',
          category: sub.category, expiresAt: sub.expiresAt,
          activityKey: sub.activityKey || activityKey(sub.url, sub.inviteCode),
          titleKey: sub.titleKey || titleKey(sub.title),
          status: 'listed', sourceSubmissionId: submissionId, registerCount: 0,
          listedAt: nowIso(), updatedAt: nowIso(),
        });
        if (!inserted) {
          const exist = await db.getById('activities', activityId);
          if (!exist || exist.sourceSubmissionId !== submissionId || exist.status === 'delisted') {
            throw stateError('invalid_state:already_listed');
          }
        }
        listed = true;
      }
      // Approved activities also surface in the announcement feed.
      await insertIfAbsent(db, 'announcements', {
        _id: detId('ann_', 'activity:' + activityId + ':' + generationOf(sub)),
        kind: 'activity', stationId: null, activityId, stationName: '活动分享',
        title: sub.title, content: sub.description, publishedAt: nowIso(),
        fetchedAt: nowIso(), lastSeenAt: nowIso(), sourceUrl: sub.url || '',
        expiresAt: sub.expiresAt, status: 'listed',
        dedupeKey: 'activity:' + activityId,
      });
      // Owner may have withdrawn while we listed: their delete CAS ran
      // before the activity existed, so re-check and undo the listing.
      const cur = await db.getById('submissions', submissionId);
      if (!cur || cur.status !== 'approved') {
        await db.updateWhere('activities', { _id: activityId, status: 'listed' },
          { status: 'delisted', delistedAt: nowIso(), delistActorType: 'owner', delistReason: 'owner_delete', updatedAt: nowIso() });
        await hideAnnouncements(db, { activityId });
        throw stateError('invalid_state:submission_deleted');
      }
      await recordReview({ stationId: null, activityId });
    } catch (e) {
      if (!listed) await rollback(activityId);
      throw e;
    }
    return activityId;
  }

  // Station: NEVER overwrite an existing listed row. The old code updated
  // the existing station with the new submission's inviteUrl/remark, so a
  // duplicate submission hijacked the original sharer's invite link.
  const existing = await db.query('stations', { where: { stationKey: sub.stationKey }, limit: 20 });
  for (const row of existing.rows) {
    if (row.status === 'delisted') throw stateError('invalid_state:station_delisted');
    if (row.status === 'listed' && row.sourceSubmissionId !== submissionId) {
      throw stateError('invalid_state:already_listed');
    }
    if (row.status === 'claim' && row.sourceSubmissionId !== submissionId) {
      throw stateError('invalid_state:duplicate_claim');
    }
  }
  const ownRow = existing.rows.find((r) => r.sourceSubmissionId === submissionId) || null;
  const stationId = ownRow ? ownRow._id : stationClaimId(sub.stationKey);
  await recordReviewIntent({ stationId });
  const claimed = await casStatus(db, 'submissions', submissionId, REVIEWABLE,
    { status: 'approved', listedId: stationId, updatedAt: nowIso() });
  if (!claimed) throw stateError('invalid_state:concurrent');
  const vr = sub.verifyReport || {};
  const stationDoc = {
    // 上架展示官方名（/api/status system_name / Sub2 site_name / 首页标题），
    // 投稿名保留 submittedName。C02: 无官方名不进到这里（硬闭环）。
    name: officialName, officialName, submittedName: sub.name,
    // C06: registration state verified at submit time, persisted.
    registerEnabled: vr.registerEnabled != null ? vr.registerEnabled : null,
    registerState: vr.registerState || 'unknown',
    registerMethods: Array.isArray(vr.registerMethods) ? vr.registerMethods : [],
    url: sub.url, stationKey: sub.stationKey,
    type: sub.detectedType && sub.detectedType !== 'unknown' ? sub.detectedType : sub.type,
    stationKind: sub.stationKind === 'paid' ? 'paid' : sub.stationKind === 'charity' ? 'charity' : 'unknown',
    systemName: officialName,
    modelCount: sub.verifyReport ? sub.verifyReport.modelCount : null,
    inviteUrl: sub.inviteUrl || '', remark: sub.remark || '', note: sub.note || '',
    inviteDomainMatch: sub.inviteUrl ? !inviteMismatch(sub) : null,
    status: 'listed', sourceSubmissionId: submissionId,
    registerCount: ownRow ? (ownRow.registerCount || 0) : 0,
    registerCountBase: ownRow ? (ownRow.registerCountBase || 0) : 0,
    lastClickAt: ownRow ? (ownRow.lastClickAt || null) : null,
    listedAt: ownRow && ownRow.listedAt ? ownRow.listedAt : nowIso(),
    updatedAt: nowIso(),
  };
  let listed = !!(ownRow && ownRow.status === 'listed');
  try {
    if (ownRow && ownRow.status === 'claim') {
      const moved = await casWhere(db, 'stations',
        { _id: stationId, status: 'claim', sourceSubmissionId: submissionId }, stationDoc);
      if (!moved) throw stateError('invalid_state:station_claim_lost');
      listed = true;
    } else if (!ownRow) {
      // Legacy submission with no claim row: deterministic id still makes
      // parallel approvals of duplicate submissions single-winner.
      const inserted = await insertIfAbsent(db, 'stations',
        Object.assign({ _id: stationId }, stationDoc));
      if (!inserted) {
        const exist = await db.getById('stations', stationId);
        if (!exist || exist.sourceSubmissionId !== submissionId || exist.status === 'delisted') {
          throw stateError('invalid_state:already_listed');
        }
        if (exist.status === 'claim') {
          const moved = await casWhere(db, 'stations',
            { _id: stationId, status: 'claim', sourceSubmissionId: submissionId }, stationDoc);
          if (!moved) throw stateError('invalid_state:station_claim_lost');
        }
      }
      listed = true;
    }
    if (suppliedOfficial) {
      const vrNow = Object.assign({}, sub.verifyReport || {}, { systemName: suppliedOfficial });
      await db.updateWhere('submissions', { _id: submissionId, status: 'approved' },
        { verifyReport: vrNow, updatedAt: nowIso() });
    }
    const cur = await db.getById('submissions', submissionId);
    if (!cur || cur.status !== 'approved') {
      await db.updateWhere('stations',
        { _id: stationId, status: 'listed', sourceSubmissionId: submissionId },
        { status: 'delisted', delistedAt: nowIso(), delistActorType: 'owner', delistReason: 'owner_delete', updatedAt: nowIso() });
      await hideAnnouncements(db, { stationId });
      throw stateError('invalid_state:submission_deleted');
    }
    await recordReview({ stationId });
  } catch (e) {
    if (!listed) await rollback(stationId);
    throw e;
  }
  return stationId;
}

async function hideAnnouncements(db, where) {
  // C29: pending_review rows are withdrawn too — a delisted station's
  // pending announcements must not linger in the patrol queue.
  // Paginate by re-querying only still-visible rows each round.
  let hidden = 0;
  for (let round = 0; round < 100; round++) {
    const liveWhere = Object.assign({}, where, { status: { $in: ['listed', 'pending_review'] } });
    const { rows } = await db.query('announcements', { where: liveWhere, limit: 500, skipCount: true });
    if (!rows.length) break;
    hidden += await db.updateWhere('announcements',
      Object.assign({}, where, { _id: { $in: rows.map((a) => a._id) }, status: { $in: ['listed', 'pending_review'] } }),
      { status: 'hidden', pinned: false, pinnedAt: null, updatedAt: nowIso() });
    if (rows.length < 500) break;
  }
  return hidden;
}

// ---- submissionStatus: POST {deviceId, ids:[submissionId...]} ----
// The contributor's own status lookup ("我的投稿"). Ownership is proven by
// deviceId matching the stored deviceHash; unknown/foreign ids simply do
// not come back (no enumeration oracle). approved resolves against the
// listed entity so delist/expiry shows up truthfully.
// mode:'mine' = 按 deviceId 拉本人全部投稿（本地卡丢失时回填重建）：
// 只回 deviceHash 匹配的记录，无匹配回空列表（不泄露他人投稿存在性）；
// 本人已删除（status=deleted）的不回，绝不把删掉的投稿复活回本地。
// deviceId 只存 localStorage：重装/清数据后 deviceId 已换新，旧投稿
// 查不回来——这是锚点本身的边界，接口不假装能救（见步骤文件）。
async function submissionStatus(event, deps) {
  const req = parseEvent(event);
  const pf = preflight(req); if (pf) return pf;
  const db = (deps && deps.db) || getDb();
  const body = req.body || {};
  if (!config.ipSalt) return fail(req, 500, 'server_misconfigured', '投稿服务未配置好，请稍后再试');
  // C40: strict parameter types before any query ($ne-object injection).
  if (badStringField(body, 'deviceId') || badStringField(body, 'mode')) {
    return fail(req, 400, 'invalid_param_type', '参数类型无效');
  }
  if (!body.deviceId) return fail(req, 400, 'missing_device_id', '缺少 deviceId');
  // C07: dev-anon refused in EVERY mode (ids/clientIds/lookups/mine).
  if (isDevAnon(body.deviceId)) {
    return fail(req, 400, 'device_id_unavailable', '设备标识不可用，无法找回投稿');
  }
  if (String(body.deviceId).length > 128) return fail(req, 400, 'invalid_device_id', 'deviceId 过长');
  const idsField = stringArrayField(body, 'ids');
  const clientIdsField = stringArrayField(body, 'clientIds');
  if (!idsField.ok || !clientIdsField.ok) {
    return fail(req, 400, 'invalid_param_type', 'ids/clientIds 须为字符串数组');
  }
  if (body.lookups != null && (!Array.isArray(body.lookups) ||
      body.lookups.some((lk) => !lk || typeof lk !== 'object' || Array.isArray(lk) ||
        badStringField(lk, 'kind') || badStringField(lk, 'url') || badStringField(lk, 'title')))) {
    return fail(req, 400, 'invalid_param_type', 'lookups 参数类型无效');
  }
  const deviceHash = hmac(config.ipSalt, 'dev:' + String(body.deviceId));
  const allIds = idsField.value;
  const mineMode = body.mode === 'mine';
  let ids = mineMode ? [] : allIds.slice(0, 100);
  let mineTruncated = false;
  let minePage = 1; let minePageSize = 100;
  if (mineMode) {
    // C28: filter (device + not-deleted) in `where` BEFORE pagination —
    // the old code took the newest 101 then filtered, so >100 deleted
    // rows crowded out older live submissions and truncated lied.
    const pp = pageParams({ page: body.page, pageSize: body.pageSize || 100 });
    minePage = pp.page; minePageSize = pp.pageSize;
    if (pp.tooDeep) return fail(req, 400, 'page_too_deep', '分页过深');
    const q = await db.query('submissions', {
      where: { deviceHash, status: { $ne: 'deleted' } },
      orderBy: ['createdAt', 'desc'], skip: pp.skip, limit: pp.pageSize,
    });
    mineTruncated = q.total > pp.skip + q.rows.length;
    ids = q.rows.map((r) => r._id);
    var mineRows = q.rows;
  }
  // C38: batch every lookup. The old shape was ~3 serial queries per id
  // (~300 for 100 ids); now: submissions $in, clientIds $in, entities
  // $in per collection, reviews $in — single-digit query count.
  const subsById = {};
  if (mineMode) {
    for (const r of mineRows) subsById[r._id] = r;
  } else {
    const clientIds = clientIdsField.value.slice(0, 100)
      .filter((cid) => /^[A-Za-z0-9_-]{8,80}$/.test(cid));
    const jobs = [];
    if (ids.length) {
      jobs.push(db.query('submissions', { where: { _id: { $in: ids } }, limit: ids.length, skipCount: true })
        .then((q) => q.rows.forEach((r) => { subsById[r._id] = r; })));
    }
    if (clientIds.length) {
      jobs.push(db.query('submissions', {
        where: { deviceHash, clientSubmissionId: { $in: clientIds } },
        limit: clientIds.length, skipCount: true,
      }).then((q) => q.rows.forEach((r) => {
        subsById[r._id] = r;
        if (!ids.includes(r._id) && ids.length < 100) ids.push(r._id);
      })));
    }
    await Promise.all(jobs);
    // Legacy unconfirmed cards reconciled by kind + normalised URL.
    const lookups = (Array.isArray(body.lookups) ? body.lookups : []).slice(0, 20);
    const kinds = [...new Set(lookups.map((lk) => lk.kind === 'activity' ? 'activity' : 'station'))];
    const ownByKind = {};
    await Promise.all(kinds.map(async (kind) => {
      const q = await db.query('submissions', {
        where: { deviceHash, kind, status: { $in: ['received', 'pending', 'needs_human', 'approved'] } },
        limit: 1000, skipCount: true,
      });
      ownByKind[kind] = q.rows;
    }));
    for (const lk of lookups) {
      const kind = lk.kind === 'activity' ? 'activity' : 'station';
      const url = String(lk.url || '');
      if (!url || url.length > 2048) continue;
      for (const sub of ownByKind[kind] || []) {
        let hit = false;
        if (kind === 'activity') {
          const tKey = titleKey(lk.title || '');
          hit = !!tKey && activityKey(sub.url, sub.inviteCode) === activityKey(url) &&
            activityKey(url) !== '' &&
            (sub.titleKey || titleKey(sub.title)) === tKey;
        } else {
          hit = stationKey(url) !== '' &&
            (sub.stationKey || stationKey(sub.url)) === stationKey(url);
        }
        if (hit && !ids.includes(sub._id) && ids.length < 100) {
          ids.push(sub._id); subsById[sub._id] = sub;
        }
      }
    }
  }
  // Own rows only, in requested order.
  let subs = ids.map((id) => subsById[id])
    .filter((sub) => sub && sub.deviceHash && sub.deviceHash === deviceHash);
  // Batch entity + review lookups for approved/rejected rows.
  const stationIds = [...new Set(subs.filter((x) => x.kind !== 'activity' && x.listedId).map((x) => x.listedId))];
  const activityIds = [...new Set(subs.filter((x) => x.kind === 'activity' && x.listedId).map((x) => x.listedId))];
  const approvedSubIds = subs.filter((x) => x.status === 'approved').map((x) => x._id);
  const [stationQ, activityQ, bySourceStationQ, bySourceActivityQ] = await Promise.all([
    stationIds.length ? db.query('stations', { where: { _id: { $in: stationIds } }, limit: stationIds.length, skipCount: true }) : Promise.resolve({ rows: [] }),
    activityIds.length ? db.query('activities', { where: { _id: { $in: activityIds } }, limit: activityIds.length, skipCount: true }) : Promise.resolve({ rows: [] }),
    approvedSubIds.length ? db.query('stations', { where: { sourceSubmissionId: { $in: approvedSubIds } }, limit: approvedSubIds.length, skipCount: true }) : Promise.resolve({ rows: [] }),
    approvedSubIds.length ? db.query('activities', { where: { sourceSubmissionId: { $in: approvedSubIds } }, limit: approvedSubIds.length, skipCount: true }) : Promise.resolve({ rows: [] }),
  ]);
  const entById = {};
  const entBySource = {};
  for (const r of stationQ.rows.concat(activityQ.rows)) entById[r._id] = r;
  for (const r of bySourceStationQ.rows.concat(bySourceActivityQ.rows)) {
    if (!entBySource[r.sourceSubmissionId]) entBySource[r.sourceSubmissionId] = r;
    entById[r._id] = r;
  }
  // Reviews for delist/reject reasons, one batch query.
  const reviewSubIds = subs.filter((x) => ['approved', 'rejected'].includes(x.status)).map((x) => x._id);
  const delistEntIds = Object.values(entById).filter((e) => e.status === 'delisted').map((e) => e._id);
  let reviewRows = [];
  if (reviewSubIds.length || delistEntIds.length) {
    const ors = [];
    if (reviewSubIds.length) ors.push({ submissionId: { $in: reviewSubIds } });
    if (delistEntIds.length) {
      ors.push({ stationId: { $in: delistEntIds }, action: 'delist' });
      ors.push({ activityId: { $in: delistEntIds }, action: 'delist' });
    }
    const rq = await db.query('reviews', {
      where: { $or: ors }, orderBy: ['createdAt', 'desc'], limit: 1000, skipCount: true,
    });
    reviewRows = rq.rows.filter((r) => r.reviewStatus !== 'intent');
  }
  const latestReviewFor = (pred) => reviewRows.find(pred) || null;
  // C26/C38: recover only approved rows whose batched entity is missing
  // or still a claim (normally zero) — no per-row query for listed rows.
  subs = await Promise.all(subs.map(async (sub) => {
    if (sub.status !== 'approved') return sub;
    const ent = (sub.listedId && entById[sub.listedId]) || entBySource[sub._id] || null;
    if (ent && ent.status === 'listed') return sub;
    return recoverStuckApproved(db, sub);
  }));

  const items = [];
  for (const sub of subs) {
    const id = sub._id;
    let status = sub.status === 'received' ? 'pending' : sub.status;
    let message = '';
    let reviewReason = '';
    let listed = null;
    if (status === 'approved') {
      listed = (sub.listedId && entById[sub.listedId]) || entBySource[id] || null;
      if (listed && listed.status === 'claim') { status = 'pending'; message = '审核中'; }
      else if (!listed && Date.now() - new Date(sub.updatedAt || 0).getTime() < 60e3) {
        status = 'pending'; message = '审核中';
      } else if (!listed || listed.status === 'delisted') {
        status = 'delisted';
        if (listed && listed.delistActorType !== 'owner') {
          reviewReason = listed.delistReasonText || '';
          if (!reviewReason) {
            const r = latestReviewFor((x) => x.action === 'delist' &&
              (x.stationId === listed._id || x.activityId === listed._id));
            if (r) reviewReason = r.rationale || '';
          }
        }
        message = reviewReason ? '已下架：' + reviewReason : '已下架';
      } else if (sub.kind === 'activity' && listed.expiresAt && new Date(listed.expiresAt).getTime() <= Date.now()) {
        status = 'expired'; message = '活动已过期下架';
      } else { status = 'listed'; message = sub.kind === 'activity' ? '已通过并上架，可在「活动分享」查看' : '已通过并上架，可在「新站分享」查看'; }
    } else if (status === 'pending') message = '审核中';
    else if (status === 'needs_human') message = '待人工审核';
    else if (status === 'rejected') {
      reviewReason = sub.reviewReason || '';
      if (!reviewReason) {
        const r = latestReviewFor((x) => x.submissionId === id && x.action === 'reject');
        if (r) reviewReason = r.rationale || '';
      }
      message = reviewReason ? '审核未通过：' + reviewReason : '审核未通过';
    } else if (status === 'auto_rejected') {
      // C39: auto-reject reasons pass the same public-text cleaning as
      // every other public field (secret/profanity/block-word -> generic).
      const raw = ((sub.verifyReport && sub.verifyReport.reasons) || []).join('；');
      reviewReason = cleanPublicText(cleanPublicReviewReason(raw));
      message = reviewReason ? '未通过自动检查：' + reviewReason : '未通过自动检查';
    }
    if (reviewReason && status !== 'auto_rejected') {
      const cleaned = cleanPublicReviewReason(reviewReason);
      if (cleaned !== reviewReason) {
        reviewReason = cleaned;
        message = status === 'delisted'
          ? (reviewReason ? '已下架：' + reviewReason : '已下架')
          : status === 'rejected'
            ? (reviewReason ? '审核未通过：' + reviewReason : '审核未通过')
            : message;
      }
    }
    let registerCount = null;
    if (status === 'listed' && listed) registerCount = registerCountOf(listed);
    items.push({
      submissionId: id, clientSubmissionId: sub.clientSubmissionId || '',
      kind: sub.kind || 'station', name: sub.name || sub.title || '',
      submittedName: sub.name || sub.title || '',
      officialName: sub.kind === 'activity' ? '' :
        cleanSystemName(sub.verifyReport && sub.verifyReport.systemName),
      url: sub.url || '',
      type: sub.type || 'unknown', stationKind: sub.stationKind || 'unknown',
      inviteUrl: clampStr(sub.inviteUrl || '', 2048),
      inviteCode: clampStr(sub.inviteCode || '', 1024),
      remark: clampStr(sub.remark || '', 2048),
      description: clampStr(sub.description || '', 1000),
      expiresAt: sub.expiresAt || null,
      category: sub.category || '', note: clampStr(sub.note || '', 300),
      // Edit-resubmit state: old version stays listed while editStatus is
      // pending/needs_human; pendingEdit is the form-prefill base (latest
      // pending version, kept after rejection so the owner can fix it).
      editStatus: sub.editStatus || '',
      editReviewReason: clampStr(sub.editReviewReason || '', 500),
      editSeq: editSeqOf(sub), editCount: sub.editCount || 0,
      pendingEdit: sub.pendingEdit
        ? editSnapshot(sub.kind === 'activity' ? 'activity' : 'station', sub.pendingEdit)
        : null,
      status, message, reviewReason: clampStr(reviewReason, 500), registerCount,
      createdAt: sub.createdAt || '', updatedAt: sub.updatedAt || sub.createdAt,
    });
  }
  return ok(req, {
    items, truncated: mineTruncated || allIds.length > 100,
    page: mineMode ? minePage : 1, pageSize: mineMode ? minePageSize : items.length,
    serverTime: nowIso(),
  });
}

// ---- deleteSubmission: POST {deviceId, id} own submission only ----
// CAS on the exact submission status first, so a parallel approve cannot
// list a submission the owner just withdrew (and vice versa: if approve
// won, the CAS retry re-reads 'approved' and delete still delists the
// entity; approve re-checks after listing for the window where the entity
// did not exist yet). Exact-status CAS also keeps the audit fromStatus
// truthful under races instead of recording the stale pre-race status.
const DELETABLE = ['received', 'pending', 'needs_human', 'approved', 'auto_rejected', 'rejected'];

// Delist/release the listed entity + withdraw announcements. Idempotent:
// a repeat delete re-runs this sweep, so a first delete that crashed
// after the status CAS (entity still public, audit missing) is healed by
// the owner's retry instead of being reported deleted while still listed.
async function sweepOwnerDelete(db, sub, deletedAt) {
  let delisted = false;
  let alreadyDelistedUnknown = false;
  let stationId = null;
  let activityId = null;
  const delistPatch = { status: 'delisted', delistedAt: deletedAt, delistActorType: 'owner', delistReason: 'owner_delete', updatedAt: deletedAt };
  if (sub.kind === 'activity') {
    const detActivityId = detId('act_', 'activity:' + sub._id);
    let act = await db.getById('activities', sub.listedId || detActivityId);
    if (!act || act.sourceSubmissionId !== sub._id) {
      const bySource = await db.query('activities',
        { where: { sourceSubmissionId: sub._id }, limit: 5, skipCount: true });
      act = bySource.rows.find((r) => r.status === 'listed') || bySource.rows[0] || act;
    }
    // listedId set = approve claimed this id, so it is a real entity id
    // even mid-listing; a pending withdraw has no activity row and must
    // not fabricate one in the audit trail.
    activityId = act ? act._id : (sub.listedId || null);
    if (act && act.sourceSubmissionId === sub._id) {
      if (act.status === 'listed') {
        const n = await db.updateWhere('activities',
          { _id: act._id, status: 'listed', sourceSubmissionId: sub._id }, delistPatch);
        if (n === 1) delisted = true;
      } else if (act.status === 'delisted') {
        if (act.delistActorType === 'owner') delisted = true;
        else alreadyDelistedUnknown = true;
      }
    }
    await hideAnnouncements(db, { activityId: sub.listedId || detActivityId });
  } else if (sub.stationKey || sub.pendingEdit) {
    // Sweep by actual entity state: listed -> delist (blocks revive),
    // claim -> release (station may be submitted again). If approve is
    // still in flight, removing/delisting the claim makes its
    // claim->listed CAS fail; a legacy no-claim insert is undone by
    // approve's post-listing submission re-check. Source-based sweep also
    // catches a pending edit's new-key claim and a just-replaced entity:
    // deleting during an edit removes old + pending versions together.
    const byId = {};
    const srcRows = (await db.query('stations',
      { where: { sourceSubmissionId: sub._id }, limit: 20, skipCount: true })).rows;
    srcRows.forEach((r) => { byId[r._id] = r; });
    if (sub.stationKey) {
      const keyRows = (await db.query('stations',
        { where: { stationKey: sub.stationKey, sourceSubmissionId: sub._id }, limit: 20 })).rows;
      keyRows.forEach((r) => { byId[r._id] = r; });
    }
    if (sub.listedId && !byId[sub.listedId]) {
      const listed = await db.getById('stations', sub.listedId);
      if (listed && listed.sourceSubmissionId === sub._id) byId[listed._id] = listed;
    }
    let rows = Object.values(byId);
    for (const row of rows) {
      stationId = row._id;
      if (row.status === 'listed') {
        const n = await db.updateWhere('stations', { _id: row._id, status: 'listed' }, delistPatch);
        if (n === 1) delisted = true;
      } else if (row.status === 'claim') {
        await db.removeWhere('stations',
          { _id: row._id, status: 'claim', sourceSubmissionId: sub._id });
      } else if (row.status === 'delisted') {
        if (row.delistActorType === 'owner') delisted = true;
        else alreadyDelistedUnknown = true;
      }
      // Withdraw announcements unconditionally: already-delisted rows and
      // claim rows with legacy announcements must not leave a public feed.
      await hideAnnouncements(db, { stationId: row._id });
    }
    if (!stationId) stationId = sub.listedId || null;
    if (sub.listedId) await hideAnnouncements(db, { stationId: sub.listedId });
  }
  return { delisted, alreadyDelistedUnknown, stationId, activityId };
}

// Audit trail: owner deletes must be visible to patrol/review, same as
// admin delist. Deterministic review id = insert-if-absent, so repeats
// and concurrent deletes can never mint a second audit row, while a
// repeat after a crash backfills the missing one. Hashes only (never raw
// deviceId/IP), admin-visible via reviewQueue only.
async function finishOwnerDelete(db, sub, ctx) {
  // Sweep errors propagate: the entity may still be public, so reporting
  // failure is truthful and the owner's retry re-runs the sweep.
  const sweep = await sweepOwnerDelete(db, sub, ctx.deletedAt);
  // A legacy delete (pre-audit code) whose entity is already delisted by
  // an unknown actor: whether that delete synced the delist is unknowable,
  // record null instead of fabricating true/false.
  const auditDelisted = sweep.delisted ? true
    : (ctx.isRepeat && sweep.alreadyDelistedUnknown ? null : false);
  let auditOk = true;
  try {
    await insertIfAbsent(db, 'reviews', {
      _id: detId('rev_', 'owner_delete:' + sub._id + ':' + generationOf(sub)),
      submissionId: sub._id, stationId: sweep.stationId, activityId: sweep.activityId,
      action: 'owner_delete', actorType: 'owner', reviewer: 'owner',
      fromStatus: ctx.fromStatus, delisted: auditDelisted,
      hadPendingEdit: !!sub.pendingEdit, editStatus: sub.editStatus || '',
      deviceHash: ctx.deviceHash, ipHash: ctx.ipHash,
      deletedAt: ctx.deletedAt, createdAt: ctx.deletedAt,
    });
  } catch (e) {
    // The deletion itself already succeeded; an audit-write failure must
    // not be reported to the owner as a failed delete (they would retry
    // a delete that already happened and distrust the result). Flag the
    // row instead: reviewQueue deleted-list shows auditPending, and a
    // repeat delete backfills the audit and clears the flag.
    auditOk = false;
  }
  try {
    await db.updateWhere('submissions', { _id: sub._id, status: 'deleted' },
      { ownerDeleteAuditPending: !auditOk });
  } catch (e) { /* flag is best-effort; auditPending in the response stands */ }
  return { deleted: true, delisted: sweep.delisted, auditPending: !auditOk };
}

async function deleteSubmission(event, deps) {
  try {
  const req = parseEvent(event);
  const pf = preflight(req); if (pf) return pf;
  const db = (deps && deps.db) || getDb();
  const body = req.body || {};
  if (!config.ipSalt) return fail(req, 500, 'server_misconfigured', '投稿服务未配置好，请稍后再试');
  if (badStringField(body, 'deviceId') || badStringField(body, 'id')) {
    return fail(req, 400, 'invalid_param_type', '参数类型无效');
  }
  if (!body.deviceId || !body.id) return fail(req, 400, 'missing_fields', '缺少 deviceId/id');
  if (isDevAnon(body.deviceId)) {
    return fail(req, 400, 'device_id_unavailable', '设备标识不可用，无法删除投稿');
  }
  if (String(body.deviceId).length > 128) return fail(req, 400, 'invalid_device_id', 'deviceId 过长');
  const deviceHash = hmac(config.ipSalt, 'dev:' + String(body.deviceId));
  const ipHash = req.ip ? hmac(config.ipSalt, 'ip:' + req.ip) : '';
  let sub = await db.getById('submissions', String(body.id));
  if (!sub || sub.deviceHash !== deviceHash) return fail(req, 404, 'not_found', '投稿不存在或不属于你');
  sub = await ensureEditSeq(db, sub);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (sub.status === 'deleted') {
      // Idempotent repeat (incl. concurrent-delete loser and legacy rows
      // deleted before audit existed): re-sweep + backfill missing audit.
      return ok(req, await finishOwnerDelete(db, sub, {
        deviceHash, ipHash, isRepeat: true,
        fromStatus: sub.deletedFromStatus || 'unknown',
        deletedAt: sub.deletedAt || sub.updatedAt || nowIso(),
      }));
    }
    if (!DELETABLE.includes(sub.status)) {
      return fail(req, 409, 'invalid_state', '投稿状态已变化，请刷新后重试');
    }
    const fromStatus = sub.status;
    const deletedAt = nowIso();
    const moved = await casWhere(db, 'submissions',
      { _id: sub._id, status: fromStatus, editSeq: editSeqOf(sub) },
      { status: 'deleted', deletedAt, deletedByType: 'owner', deletedFromStatus: fromStatus, ownerDeleteAuditPending: true, pendingEdit: null, editStatus: '', updatedAt: deletedAt });
    if (moved) {
      return ok(req, await finishOwnerDelete(db, sub,
        { deviceHash, ipHash, isRepeat: false, fromStatus, deletedAt }));
    }
    // Lost a race (approve/delete/status change): re-read and resolve
    // against the fresh state instead of failing a delete that can win.
    sub = await db.getById('submissions', String(body.id));
    if (!sub || sub.deviceHash !== deviceHash) return fail(req, 404, 'not_found', '投稿不存在或不属于你');
    sub = await ensureEditSeq(db, sub);
  }
  return fail(req, 409, 'invalid_state', '投稿状态已变化，请刷新后重试');
  } finally {
    invalidateAnnCache();
  }
}

// ---- reviewQueue: admin only (x-admin-token header or body.adminToken) ----
// actions: list | approve | reject | escalate | delist
// Per-warm-instance review guard: token brute force and queue flooding.
// Keyed by client IP (SDK invokes share one bucket). Failed auth is capped
// much tighter than successful review traffic.
// C12: buckets live in the DB (ops_state), not process memory — with N
// warm instances the old per-instance Map multiplied the brute-force
// allowance by N. CAS increment on the bucket doc keeps parallel
// instances honest; window is fixed 10 minutes.
// INT-10: ops_state collection missing (deploy precondition not yet
// done) must degrade to an in-process bucket + loud diag, never block
// review itself. Same window/limit semantics; multi-instance allowance
// multiplies only until the collection is created (fetch lock C42
// already degrades the same way).
const memRateBuckets = new Map();
function memRateHit(key, limit, windowStart) {
  const id = key + ':' + windowStart;
  const next = (memRateBuckets.get(id) || 0) + 1;
  memRateBuckets.set(id, next);
  if (memRateBuckets.size > 512) {
    for (const k of memRateBuckets.keys()) {
      if (!k.endsWith(':' + windowStart)) memRateBuckets.delete(k);
    }
  }
  return next <= limit;
}
async function dbRateHit(db, key, limit) {
  const windowMs = 600e3;
  const windowStart = Math.floor(Date.now() / windowMs) * windowMs;
  const id = detId('ops_', 'rate:' + key + ':' + windowStart);
  try {
    await insertIfAbsent(db, 'ops_state', {
      _id: id, kind: 'rate_bucket', count: 0,
      windowStart: new Date(windowStart).toISOString(),
      expiresAt: new Date(windowStart + windowMs).toISOString(),
    });
    for (let attempt = 0; attempt < 20; attempt++) {
      const doc = await db.getById('ops_state', id);
      if (!doc) return true;
      const next = (doc.count || 0) + 1;
      const moved = await casWhere(db, 'ops_state', { _id: id, count: doc.count || 0 }, { count: next });
      if (moved) return next <= limit;
    }
    return false; // contention beyond retries: fail closed
  } catch (e) {
    console.warn('[reviewQueue] ops_state rate bucket unavailable, in-process bucket only:', e && e.message);
    return memRateHit(key, limit, windowStart);
  }
}
async function dbRateLocked(db, key, limit) {
  const windowMs = 600e3;
  const windowStart = Math.floor(Date.now() / windowMs) * windowMs;
  const id = detId('ops_', 'rate:' + key + ':' + windowStart);
  try {
    const doc = await db.getById('ops_state', id);
    return !!(doc && (doc.count || 0) >= limit);
  } catch (e) {
    return (memRateBuckets.get(key + ':' + windowStart) || 0) >= limit;
  }
}
async function reviewFailLocked(db, req) {
  const key = sha256('review:' + (req.ip || 'sdk')).slice(0, 32);
  return dbRateLocked(db, key + ':fail', config.reviewFailPer10Min);
}
async function reviewRateCheck(db, req, failed) {
  const key = sha256('review:' + (req.ip || 'sdk')).slice(0, 32);
  const jobs = [dbRateHit(db, key + ':total', config.reviewPer10Min)];
  if (failed) jobs.push(dbRateHit(db, key + ':fail', config.reviewFailPer10Min));
  const results = await Promise.all(jobs);
  return results.every(Boolean);
}
async function auditState(db, id) {
  const doc = await db.getById('reviews', id).catch(() => null);
  if (!doc) return 'none';
  return doc.reviewStatus === 'intent' ? 'intent' : 'recorded';
}
async function reviewQueue(event, deps) {
  try {
    return await reviewQueueInner(event, deps);
  } finally {
    invalidateAnnCache();
  }
}
async function reviewQueueInner(event, deps) {
  const req = parseEvent(event);
  const pf = preflight(req); if (pf) return pf;
  const db = (deps && deps.db) || getDb();
  const body = req.body || {};
  // HTTP callers must use the header: a token in the JSON body lands in
  // gateway/access logs and request dumps. Direct SDK invokes (no HTTP
  // shape, Muse review tooling) may still pass body.adminToken.
  const token = req.headers['x-admin-token'] || (req.isHttp ? '' : body.adminToken) || '';
  if (!config.adminToken) return fail(req, 500, 'server_misconfigured', 'COMMUNITY_ADMIN_TOKEN 未配置');
  // Enforce fail lockout BEFORE evaluating any admin/human token so an attacker
  // cannot probe valid tokens past the 10-failure lockout window.
  if (await reviewFailLocked(db, req)) {
    return fail(req, 429, 'rate_limited', '审核接口失败次数过多，已临时限速，请稍后再试');
  }
  if (!timingSafeEqualStr(token, config.adminToken)) {
    if (!(await reviewRateCheck(db, req, true))) {
      return fail(req, 429, 'rate_limited', '审核接口请求过于频繁，请稍后再试');
    }
    return fail(req, 401, 'unauthorized', '管理员令牌不正确');
  }
  if (!(await reviewRateCheck(db, req, false))) {
    return fail(req, 429, 'rate_limited', '审核接口请求过于频繁，请稍后再试');
  }
  if (badStringField(body, 'action') || badStringField(body, 'reviewer') ||
      badStringField(body, 'submissionId') || badStringField(body, 'stationId') ||
      badStringField(body, 'activityId') || badStringField(body, 'announcementId') ||
      badStringField(body, 'id') || badStringField(body, 'status') ||
      badStringField(body, 'rationale') || badStringField(body, 'officialName') ||
      badStringField(body, 'cursor')) {
    return fail(req, 400, 'invalid_param_type', '参数类型无效');
  }
  const action = body.action || 'list';
  // reviewer is an audit identity, not a self-declared privilege:
  // 'auto' is internal-only, and 'human' must prove it with the separate
  // human token (automation holding only the admin token cannot claim
  // human to bypass the invite-domain gate).
  const reviewer = body.reviewer || 'muse';
  if (!['muse', 'human'].includes(reviewer)) {
    return fail(req, 400, 'invalid_reviewer', 'reviewer 只能是 muse/human');
  }
  if (reviewer === 'human') {
    if (!config.humanToken) {
      return fail(req, 500, 'server_misconfigured', 'COMMUNITY_HUMAN_TOKEN 未配置，人工审核不可用');
    }
    if (config.humanToken === config.adminToken) {
      return fail(req, 500, 'server_misconfigured', 'COMMUNITY_HUMAN_TOKEN 不能与管理员令牌相同');
    }
    const humanToken = req.headers['x-human-token'] || (req.isHttp ? '' : body.humanToken) || '';
    if (!timingSafeEqualStr(humanToken, config.humanToken)) {
      if (!(await reviewRateCheck(db, req, true))) {
        return fail(req, 429, 'rate_limited', '审核接口请求过于频繁，请稍后再试');
      }
      return fail(req, 403, 'human_token_required', 'reviewer=human 必须提供独立人工令牌（x-human-token）');
    }
  }

  // ---- Announcement review (user 2026-12-23): fetched station notices
  // land pending_review and are NOT public until patrol approves.
  // ann_list / ann_approve / ann_reject; reject also works on a listed
  // row (违规/长广告下架). Reasons state the reason only.
  if (action === 'ann_list') {
    const status = body.status || 'pending_review';
    // C31: page/pageSize + cursor pagination; pending >100 is no longer
    // silently capped at the oldest 100. Cursor = fetchedAt|_id with
    // _id tiebreak (C33), stable under equal timestamps.
    const pp = pageParams({ page: body.page, pageSize: body.pageSize || 100 });
    if (pp.tooDeep && !body.cursor) return fail(req, 400, 'page_too_deep', '分页过深，请用 cursor');
    let where = { status };
    if (body.cursor) {
      const [cts, cid] = String(body.cursor).split('|');
      if (!cts || !cid || Number.isNaN(Date.parse(cts))) {
        return fail(req, 400, 'invalid_cursor', 'cursor 无效');
      }
      where = { status, $or: [
        { fetchedAt: { $gt: cts } },
        { $and: [{ fetchedAt: cts }, { _id: { $gt: cid } }] },
      ] };
    }
    const { rows, total } = await db.query('announcements', {
      where, orderBy: ['fetchedAt', 'asc'],
      skip: body.cursor ? 0 : pp.skip, limit: pp.pageSize,
    });
    const shortMax = config.announceShortMaxChars || 600;
    const last = rows[rows.length - 1];
    return ok(req, {
      items: rows.map((a) => {
        const cleanOpts = a.kind === 'activity' ? { plainText: true } : undefined;
        const title = announcementTitle(a.title, a.content, cleanOpts);
        const full = cleanAnnouncementText(a.content, cleanOpts);
        return {
          id: a._id, kind: a.kind || 'station', stationId: a.stationId || null,
          stationName: a.stationName || '', title,
          summary: announcementSummary(title, full, cleanOpts),
          content: full, contentLength: full.length,
          long: full.length > shortMax, status: a.status,
          sourceUrl: a.sourceUrl || '', fetchedAt: a.fetchedAt || '',
          publishedAt: a.publishedAt || '',
          pinned: a.pinned === true,
          pinnedAt: a.pinned === true ? (a.pinnedAt || null) : null,
        };
      }),
      total, page: pp.page, pageSize: pp.pageSize,
      hasMore: rows.length === pp.pageSize,
      nextCursor: rows.length === pp.pageSize && last ? (last.fetchedAt || '') + '|' + last._id : null,
    });
  }
  if (action === 'ann_approve' || action === 'ann_reject') {
    const annId = String(body.announcementId || body.id || '');
    if (!annId) return fail(req, 400, 'missing_announcement_id', '缺少 announcementId');
    const rationale = cleanPublicReviewReason(body.rationale || '');
    if (action === 'ann_approve') {
      const annRow = await db.getById('announcements', annId);
      if (!annRow || annRow.status !== 'pending_review') {
        return fail(req, 409, 'invalid_state', '公告状态已变化或不存在');
      }
      if (hasSecretText(annRow.title, annRow.content, annRow.stationName) ||
          findProfanity(annRow.title) || findProfanity(annRow.content) ||
          keywords.scan((annRow.title || '') + ' ' + (annRow.content || '')).blockHits.length) {
        return fail(req, 400, 'ann_content_blocked', '公告内容命中安全或违禁拦截规则，禁止审核通过');
      }
      if (annRow.kind !== 'activity' && annRow.stationId) {
        const stRow = await db.getById('stations', annRow.stationId).catch(() => null);
        if (!stRow || stRow.status !== 'listed') {
          return fail(req, 409, 'station_not_listed', '关联站点未处于已上架状态，禁止通过公告');
        }
      }
    }
    const from = action === 'ann_approve' ? ['pending_review'] : ['pending_review', 'listed'];
    const to = action === 'ann_approve' ? 'listed' : 'rejected';
    const annReviewId = detId('rev_', action + ':' + annId);
    const _auditRes = await auditIntent(db, {
      _id: annReviewId, submissionId: null, announcementId: annId,
      action, reviewer, rationale: rationale || (action === 'ann_approve' ? '公告审核通过' : '公告审核拒绝'),
      createdAt: nowIso(),
    });
    const moved = await db.updateWhere('announcements',
      { _id: annId, status: { $in: from } },
      Object.assign({ status: to, reviewedAt: nowIso(), reviewReason: rationale, updatedAt: nowIso() },
        action === 'ann_reject' ? { pinned: false, pinnedAt: null } : {}));
    if (moved !== 1) {
      // C24 heal: state already changed + unfinalised intent = retry.
      const cur = await db.getById('announcements', annId).catch(() => null);
      if (cur && cur.status === to && (await auditState(db, annReviewId)) === 'intent') {
        await auditFinalize(db, (_auditRes && _auditRes.id) || annReviewId);
        return ok(req, { [action === 'ann_approve' ? 'approved' : 'rejected']: true, status: to, healed: true });
      }
      return fail(req, 409, 'invalid_state', '公告状态已变化或不存在');
    }
    await auditFinalize(db, (_auditRes && _auditRes.id) || annReviewId);
    return ok(req, { [action === 'ann_approve' ? 'approved' : 'rejected']: true, status: to });
  }

  // ---- Announcement pin (user 2026-12-24): listed announcements can be
  // pinned to the top of the public feed. Admin only (whole reviewQueue
  // is behind the admin token). Multiple pins order by pinnedAt desc
  // (newest pin first) in listAnnouncements. Legacy rows without the
  // fields default to unpinned.
  if (action === 'ann_pin' || action === 'ann_unpin') {
    const annId = String(body.announcementId || body.id || '');
    if (!annId) return fail(req, 400, 'missing_announcement_id', '缺少 announcementId');
    const wantPin = action === 'ann_pin';
    // 并发原子:先 CAS 状态迁移(置顶须 pinned!=true,取消须
    // pinned=true 且 pinnedAt 与读到的一致),只有一个胜者真正迁移,
    // 败者重读回 already*;审计在 CAS 后按 pinSeq 确定性 id 写入,
    // 败者不写审计(无孤儿),CAS 后审计丢失时重试 already* 自愈补写。
    const pinAudit = async (seq, at) => {
      const rid = detId('rev_', action + ':' + annId + ':' + seq + ':' + at);
      const _auditRes = await auditIntent(db, {
        _id: rid, submissionId: null, announcementId: annId,
        action, reviewer, rationale: wantPin ? '公告置顶' : '取消公告置顶',
        createdAt: nowIso(),
      });
      await auditFinalize(db, (_auditRes && _auditRes.id) || rid);
    };
    const annRow = await db.getById('announcements', annId).catch(() => null);
    if (!annRow || annRow.status !== 'listed') {
      return fail(req, 409, 'invalid_state', '仅已上架公告可置顶/取消置顶');
    }
    if (wantPin && annRow.pinned === true) {
      if (annRow.pinSeq && annRow.pinnedAt) await pinAudit(annRow.pinSeq, annRow.pinnedAt);
      return ok(req, { pinned: true, pinnedAt: annRow.pinnedAt || null, alreadyPinned: true });
    }
    if (!wantPin && annRow.pinned !== true) {
      if (annRow.pinSeq && annRow.lastUnpinnedAt) await pinAudit(annRow.pinSeq, annRow.lastUnpinnedAt);
      return ok(req, { pinned: false, pinnedAt: null, alreadyUnpinned: true });
    }
    const seq = (Number(annRow.pinSeq) || 0) + 1;
    const at = nowIso();
    const where = wantPin
      ? { _id: annId, status: 'listed', pinned: { $ne: true } }
      : { _id: annId, status: 'listed', pinned: true, pinnedAt: annRow.pinnedAt || null };
    const patch = wantPin
      ? { pinned: true, pinnedAt: at, pinSeq: seq, updatedAt: at }
      : { pinned: false, pinnedAt: null, pinSeq: seq, lastUnpinnedAt: at, updatedAt: at };
    const moved = await db.updateWhere('announcements', where, patch);
    if (moved !== 1) {
      const cur = await db.getById('announcements', annId).catch(() => null);
      if (cur && cur.status === 'listed' && wantPin && cur.pinned === true) {
        return ok(req, { pinned: true, pinnedAt: cur.pinnedAt || null, alreadyPinned: true });
      }
      if (cur && cur.status === 'listed' && !wantPin && cur.pinned !== true) {
        return ok(req, { pinned: false, pinnedAt: null, alreadyUnpinned: true });
      }
      return fail(req, 409, 'invalid_state', '公告状态已变化或不存在');
    }
    await pinAudit(seq, at);
    return ok(req, { pinned: wantPin, pinnedAt: wantPin ? at : null });
  }

  if (action.startsWith('pack_')) {
    return packReviewAction(req, db, body, action, reviewer);
  }
  if (action === 'recent_deletes') {
    const { page, pageSize, skip, tooDeep } = pageParams(body);
    if (tooDeep) return fail(req, 400, 'page_too_deep', '分页过深');
    const { rows, total } = await db.query('reviews',
      { where: { action: 'owner_delete' }, orderBy: ['createdAt', 'desc'], skip, limit: pageSize });
    // Join the submission so patrol sees what was deleted (kind/name/title)
    // without a second lookup per row. Hashes stay admin-only: this whole
    // action is behind the admin token, public lists never carry them.
    const subIds = [...new Set(rows.map((r) => r.submissionId).filter(Boolean))];
    const subsById = {};
    if (subIds.length) {
      const subs = await db.query('submissions',
        { where: { _id: { $in: subIds } }, limit: subIds.length, skipCount: true });
      for (const s of subs.rows) subsById[s._id] = s;
    }
    return ok(req, {
      items: rows.map((r) => {
        const s = subsById[r.submissionId] || {};
        return {
          id: r._id, submissionId: r.submissionId, stationId: r.stationId || null,
          activityId: r.activityId || null, action: r.action,
          kind: s.kind || '', name: s.name || '', title: s.title || '',
          actorType: r.actorType || 'owner', fromStatus: r.fromStatus || '',
          delisted: r.delisted == null ? null : !!r.delisted,
          deviceHash: r.deviceHash || '', ipHash: r.ipHash || '',
          deletedAt: r.deletedAt || r.createdAt, createdAt: r.createdAt,
          updatedAt: r.updatedAt || s.updatedAt || r.deletedAt || r.createdAt,
        };
      }),
      page, pageSize, total,
    });
  }
  if (action === 'list') {
    // C26: sweep stuck approved rows so the queue never hides them.
    const stuckBefore = new Date(Date.now() - (config.approvedStuckMinutes || 15) * 60e3).toISOString();
    const stuck = await db.query('submissions', {
      where: { status: 'approved', updatedAt: { $lt: stuckBefore } }, limit: 100, skipCount: true,
    }).catch(() => ({ rows: [] }));
    for (const row of stuck.rows) await recoverStuckApproved(db, row);
    // B10 + M06: sweep expired approving edits (including legacy rows missing editApprovingAt).
    const stuckEdits = await db.query('submissions', {
      where: { status: 'approved', editStatus: 'approving', updatedAt: { $lt: stuckBefore } }, limit: 100, skipCount: true,
    }).catch(() => ({ rows: [] }));
    for (const row of stuckEdits.rows) await recoverStuckApprovingEdit(db, row);
    const { page, pageSize, skip, tooDeep } = pageParams(body);
    if (tooDeep) return fail(req, 400, 'page_too_deep', '分页过深');
    const status = body.status || null;
    const where = status ? { status } : { status: { $in: REVIEWABLE } };
    const orderBy = status === 'deleted' ? ['deletedAt', 'desc'] : ['createdAt', 'asc'];
    const mergingEdits = !status || EDIT_REVIEWABLE.includes(status);
    let { rows, total } = mergingEdits
      ? await queryPrefix(db, 'submissions', { where, orderBy, need: skip + pageSize })
      : await db.query('submissions', { where, orderBy, skip, limit: pageSize });
    // Pending edits of listed submissions live on approved rows
    // (editStatus), not in the reviewable status set: merge them into the
    // queue so patrol sees the new version awaiting review while the old
    // version keeps showing publicly.
    if (mergingEdits) {
      const editWhere = status ? { status: 'approved', editStatus: status, pendingEdit: { $exists: true, $ne: null } }
        : { status: 'approved', editStatus: { $in: EDIT_REVIEWABLE }, pendingEdit: { $exists: true, $ne: null } };
      const editQ = await queryPrefix(db, 'submissions',
        { where: editWhere, orderBy: ['createdAt', 'asc'], need: skip + pageSize });
      const seenIds = new Set(rows.map((r) => r._id));
      const editRows = editQ.rows.filter((r) => r.pendingEdit && !seenIds.has(r._id));
      const overlap = editQ.rows.length - editRows.length;
      // reviewQueueMergedPage: fetch both sources to skip+pageSize,
      // dedupe, stable sort, slice the requested page (not page 1).
      const merged = rows.concat(editRows).sort((a, b) =>
        (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1
          : String(a._id) < String(b._id) ? -1 : 1));
      total = total + editQ.total - overlap;
      rows = merged.slice(skip, skip + pageSize);
    }
    // Deleted list doubles as the missing-audit detector: a deleted row
    // with no owner_delete review (legacy delete, crash, audit write
    // failure) shows auditPending so patrol can see the gap even though
    // recent_deletes cannot list a record that does not exist yet.
    let auditedIds = null;
    // Join the latest review row per submission so patrol reports can
    // state what passed/rejected/was delisted and why, without a second
    // lookup (rationale/reviewer live only in reviews, admin-only here).
    const latestReview = {};
    if (rows.length) {
      // C32: full scan for the page's submissions — the old rows*5 cap
      // dropped the latest rationale when one submission had many reviews.
      const revRows = await queryAll(db, 'reviews', {
        where: { submissionId: { $in: rows.map((r) => r._id) } },
        orderBy: ['createdAt', 'desc'],
      });
      for (const r of revRows) {
        if (r.reviewStatus === 'intent') continue; // C24 unfinalised
        if (!latestReview[r.submissionId]) latestReview[r.submissionId] = r;
      }
      if (status === 'deleted') {
        auditedIds = new Set(revRows
          .filter((r) => r.action === 'owner_delete').map((r) => r.submissionId));
      }
    }
    return ok(req, {
      items: rows.map((s) => {
        const kind = s.kind === 'activity' ? 'activity' : 'station';
        const isEdit = !!(s.pendingEdit && EDIT_REVIEWABLE.includes(s.editStatus));
        const pe = isEdit ? s.pendingEdit : null;
        const cur = pe || s;
        const vr = pe ? pe.verifyReport : s.verifyReport;
        const oldSnap = editSnapshot(kind, s);
        const newSnap = pe ? editSnapshot(kind, pe) : null;
        return {
        id: s._id, kind: s.kind || 'station',
        name: cur.name || cur.title || '', title: cur.title || '',
        officialName: cleanSystemName(vr && vr.systemName),
        submittedName: cur.name || cur.title || '',
        description: cur.description || '', category: cur.category || '',
        expiresAt: cur.expiresAt || '',
        url: cur.url, inviteCode: cur.inviteCode || '', type: cur.type,
        detectedType: vr ? vr.detectedType : s.detectedType,
        stationKind: cur.stationKind === 'paid' ? 'paid' : cur.stationKind === 'charity' ? 'charity' : 'unknown',
        note: cur.note || '', remark: cur.remark || '', inviteUrl: cur.inviteUrl || '',
        inviteDomainMatch: cur.inviteUrl ? !inviteMismatchFor(cur.inviteUrl, cur.url) : null,
        // Edit rows report the edit's review status; the old version's
        // listed status rides along so patrol never mistakes it for a
        // fresh submission. approve/reject on this id route to the edit.
        isEdit, editStatus: s.editStatus || '', editSeq: editSeqOf(s),
        listedStatus: s.status,
        edit: isEdit ? {
          old: oldSnap, new: newSnap,
          changedFields: changedEditFields(oldSnap, newSnap),
          submittedAt: pe.submittedAt || '',
        } : null,
        status: isEdit ? s.editStatus : s.status,
        createdAt: s.createdAt, updatedAt: s.updatedAt || '',
        deletedAt: s.deletedAt || '', deletedByType: s.deletedByType || '',
        deletedFromStatus: s.deletedFromStatus || '',
        actorType: s.deletedByType || '', fromStatus: s.deletedFromStatus || '',
        auditPending: s.status === 'deleted'
          ? !!(s.ownerDeleteAuditPending || (auditedIds && !auditedIds.has(s._id))) : false,
        reviewAction: (latestReview[s._id] || {}).action || '',
        reviewer: (latestReview[s._id] || {}).reviewer || (latestReview[s._id] || {}).actorType || '',
        rationale: ['reject', 'delist', 'escalate'].includes((latestReview[s._id] || {}).action)
          ? cleanPublicReviewReason((latestReview[s._id] || {}).rationale || '')
          : (latestReview[s._id] || {}).rationale || '',
        reviewedAt: (latestReview[s._id] || {}).createdAt || '',
        verify: vr ? {
          verdict: vr.verdict, score: vr.score,
          reasons: vr.reasons, checks: vr.checks,
          systemName: vr.systemName || '', modelCount: vr.modelCount,
        } : null,
        };
      }),
      page, pageSize, total,
    });
  }
  if (!body.submissionId && action !== 'delist' && action !== 'amend_reason' && action !== 'set_official_name' && action !== 'set_station_note_remark' && action !== 'set_station_url') return fail(req, 400, 'missing_submission_id', '缺少 submissionId');
  if (body.rationale && String(body.rationale).trim().length > 500) {
    return fail(req, 400, 'rationale_too_long', '审核理由超过 500 字，请精简（不静默截断留痕）');
  }
  let rationale = clampStr(body.rationale, 500);
  // Reject/delist reasons shown to the submitter state the reason only,
  // never who decided it (user 2026-12-23). Strip attributions before
  // anything is stored, so entity, submission and review trace all agree.
  if (['reject', 'escalate', 'delist', 'amend_reason'].includes(action) && rationale) {
    rationale = cleanPublicReviewReason(rationale);
    if (!rationale) {
      return fail(req, 400, 'missing_rationale', '审核理由只写原因，不能只写拍板人');
    }
  }
  if (['approve', 'reject', 'escalate', 'amend_reason'].includes(action) && !rationale) {
    return fail(req, 400, 'missing_rationale', '审核必须留理由（留痕）');
  }
  if (action === 'set_station_note_remark') {
    // Correct a listed station's public 说明(note)/备注(remark) as two
    // separate fields; syncs the source submission so every view agrees.
    if (!body.stationId) return fail(req, 400, 'station_id_required', '须按 stationId 定位');
    if (badStringField(body, 'stationId') || badStringField(body, 'note') || badStringField(body, 'remark')) {
      return fail(req, 400, 'invalid_param_type', '参数类型无效');
    }
    const hasNote = Object.prototype.hasOwnProperty.call(body, 'note');
    const hasRemark = Object.prototype.hasOwnProperty.call(body, 'remark');
    if (!hasNote && !hasRemark) return fail(req, 400, 'missing_fields', 'note/remark 至少给一个');
    const ctrlTextRe = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
    if ((hasNote && body.note != null && ctrlTextRe.test(body.note)) ||
        (hasRemark && body.remark != null && ctrlTextRe.test(body.remark))) {
      return fail(req, 400, 'invalid_text', '说明/备注含非法控制字符');
    }
    const note = hasNote ? clampStr(body.note, 300) : null;
    const remark = hasRemark ? clampStr(body.remark, 2048) : null;
    if ((hasNote && cleanPublicText(note) !== note) ||
        (hasRemark && cleanPublicText(remark) !== remark)) {
      return fail(req, 400, 'invalid_text', '说明/备注含违规内容');
    }
    const station = await db.getById('stations', body.stationId);
    if (!station) return fail(req, 404, 'station_not_found', '站点不存在');
    if (station.status !== 'listed') return fail(req, 409, 'invalid_state', '站点未处于已上架状态');
    // C24: write audit intent BEFORE mutating state; include prior updatedAt so
    // A->B->A reverts record distinct audit rows while same-state retries stay idempotent.
    const auditSeed = 'set_station_note_remark:' + station._id + ':' +
      String(station.updatedAt || '') + ':' +
      (hasNote ? note : '-') + ':' + (hasRemark ? remark : '-');
    const intent = await auditIntent(db, {
      _id: detId('rev_', auditSeed),
      submissionId: station.sourceSubmissionId || null,
      stationId: station._id, action: 'set_station_note_remark', reviewer,
      rationale: rationale || '说明/备注修正', createdAt: nowIso(),
    });
    const patch = { updatedAt: nowIso() };
    if (hasNote) patch.note = note;
    if (hasRemark) patch.remark = remark;
    const moved = await casWhere(db, 'stations',
      { _id: station._id, status: 'listed' }, patch);
    if (!moved) return fail(req, 409, 'invalid_state', '站点未处于已上架状态');
    if (station.sourceSubmissionId) {
      const sp = { updatedAt: nowIso() };
      if (hasNote) sp.note = note;
      if (hasRemark) sp.remark = remark;
      await db.update('submissions', station.sourceSubmissionId, sp).catch(() => 0);
    }
    await auditFinalize(db, intent.id);
    return ok(req, { updated: true, stationId: station._id,
      note: hasNote ? note : (station.note || ''),
      remark: hasRemark ? remark : (station.remark || '') });
  }
  if (action === 'set_station_url') {
    // Admin URL/invite correction for a listed station: validates with
    // validateSubmission + safeFetch checkUrlShape, enforces human-token gate
    // on cross-domain inviteUrl, updates in place when stationKey is unchanged,
    // or migrates atomically (claim new key -> list preserving metadata &
    // registerCountBase -> remove old row & hide old announcements -> sync
    // source submission) with intent/finalize audit trail.
    if (!body.stationId) return fail(req, 400, 'station_id_required', '须按 stationId 定位');
    if (badStringField(body, 'stationId') || badStringField(body, 'url') || badStringField(body, 'inviteUrl')) {
      return fail(req, 400, 'invalid_param_type', '参数类型无效');
    }
    const hasUrl = Object.prototype.hasOwnProperty.call(body, 'url') && body.url !== undefined;
    const hasInviteUrl = Object.prototype.hasOwnProperty.call(body, 'inviteUrl') && body.inviteUrl !== undefined;
    if (!hasUrl && !hasInviteUrl) {
      return fail(req, 400, 'missing_fields', 'url/inviteUrl 至少给一个');
    }
    if (hasUrl && !String(body.url || '').trim()) {
      return fail(req, 400, 'invalid_url', '站点地址不能为空');
    }
    const station = await db.getById('stations', body.stationId);
    if (!station) return fail(req, 404, 'station_not_found', '站点不存在');
    if (station.status !== 'listed') return fail(req, 409, 'invalid_state', '站点未处于已上架状态');

    const rawCandidateUrl = hasUrl ? String(body.url).trim() : String(station.url || '').trim();
    const rawCandidateInvite = hasInviteUrl ? String(body.inviteUrl || '').trim() : String(station.inviteUrl || '').trim();
    const safeCheckName = (() => {
      const n0 = clampStr(station.officialName || station.name || '站点', 60).replace(/[<>"'`]/g, '').trim();
      return n0.length >= 2 ? n0 : '站点';
    })();
    const v = validateSubmission({
      name: safeCheckName,
      url: rawCandidateUrl,
      inviteUrl: rawCandidateInvite,
      type: station.type || 'unknown',
      stationKind: station.stationKind || 'unknown',
    });
    if (!v.ok) return fail(req, 400, v.code, v.message);
    if (findProfanity(rawCandidateUrl) || (rawCandidateInvite && findProfanity(rawCandidateInvite)) ||
        keywords.scan(rawCandidateUrl + ' ' + rawCandidateInvite).blockHits.length) {
      return fail(req, 400, 'profanity_blocked', '链接含违禁词或风险词，已拒绝');
    }
    if (hasSecretUrl(v.value.url) || (v.value.inviteUrl && hasSecretUrl(v.value.inviteUrl))) {
      return fail(req, 400, 'secret_field_not_accepted', '链接疑似含密钥或敏感参数，已拒绝');
    }
    const checkSafeShape = (uStr, label) => {
      let uObj;
      try { uObj = new URL(uStr); }
      catch (e) { return { ok: false, code: 'invalid_url', message: label + '不是合法 URL' }; }
      try {
        const shape = checkUrlShape(uObj);
        if (net.isIP(shape.host) && isPrivateIp(shape.host)) {
          return { ok: false, code: 'private_host_not_allowed', message: label + '不能指向私网或本机地址' };
        }
      } catch (e) {
        const code = (e && e.message) || 'invalid_url';
        const msgMap = {
          only_https_allowed: label + '只允许 https 协议',
          url_credentials_not_allowed: label + '不能携带账号密码',
          private_host_not_allowed: label + '不能指向私网或本机地址',
          port_not_allowed: label + '不允许使用非标准端口',
        };
        return { ok: false, code, message: msgMap[code] || (label + '校验未通过') };
      }
      return { ok: true };
    };
    const urlShapeRes = checkSafeShape(v.value.url, '站点地址');
    if (!urlShapeRes.ok) return fail(req, 400, urlShapeRes.code, urlShapeRes.message);
    if (v.value.inviteUrl) {
      const invShapeRes = checkSafeShape(v.value.inviteUrl, '邀请链接');
      if (!invShapeRes.ok) return fail(req, 400, invShapeRes.code, invShapeRes.message);
    }

    const nextUrl = hasUrl ? normalizeStationUrl(v.value.url) : station.url;
    const nextKey = hasUrl ? stationKey(nextUrl) : (station.stationKey || stationKey(station.url));
    const oldKey = station.stationKey || stationKey(station.url);
    const nextInviteUrl = hasInviteUrl ? (v.value.inviteUrl || '') : (station.inviteUrl || '');
    if (!nextKey) return fail(req, 400, 'invalid_url', '无法解析站点标识');
    if (nextInviteUrl && inviteMismatchFor(nextInviteUrl, nextUrl) && reviewer !== 'human') {
      return fail(req, 403, 'invite_domain_mismatch_human_only',
        '邀请链接域名与站点不一致，只能由人工（reviewer=human + 人工令牌）确认放行');
    }
    const inviteDomainMatch = nextInviteUrl ? !inviteMismatchFor(nextInviteUrl, nextUrl) : null;
    const keyChanged = nextKey !== oldKey;

    if (keyChanged) {
      const dup = await findDuplicate(db, nextKey, station.sourceSubmissionId || null, nextUrl, nextInviteUrl, {
        ownEntityId: station._id,
      });
      if (dup && dup.indexOf('delisted:') === 0) {
        return fail(req, 409, 'duplicate_station_delisted', '目标站点此前已被下架，不能覆盖迁移');
      }
      if (dup && dup.indexOf('rejected:') === 0) {
        return fail(req, 409, 'duplicate_station_rejected', '目标站点此前已被拒绝，不能覆盖迁移');
      }
      if (dup) {
        return fail(req, 409, 'duplicate_station', '目标站点已存在或已在审核队列中，不能覆盖');
      }
    } else if (hasInviteUrl && nextInviteUrl && nextInviteUrl !== (station.inviteUrl || '')) {
      const delistedRows = await queryAll(db, 'stations', { where: { status: 'delisted' }, orderBy: ['updatedAt', 'asc'] });
      const invDelisted = delistedRows.some((r) => r._id !== station._id && r.inviteUrl &&
        activityKey(r.inviteUrl) === activityKey(nextInviteUrl) && activityKey(nextInviteUrl) &&
        r.inviteUrl === nextInviteUrl);
      if (invDelisted) {
        return fail(req, 409, 'duplicate_station_delisted', '该邀请链接命中已下架站点记录，不能使用');
      }
    }

    const now = nowIso();
    const auditSeed = 'set_station_url:' + station._id + ':' + String(station.updatedAt || '') +
      ':' + nextUrl + ':' + nextInviteUrl;
    const intent = await auditIntent(db, {
      _id: detId('rev_', auditSeed),
      submissionId: station.sourceSubmissionId || null,
      stationId: station._id,
      action: 'set_station_url',
      reviewer,
      rationale: rationale || '站点链接修正',
      createdAt: now,
      stationKey: nextKey,
      oldStationKey: oldKey,
      oldUrl: station.url || '',
      newUrl: nextUrl,
      oldInviteUrl: station.inviteUrl || '',
      newInviteUrl: nextInviteUrl,
    });

    if (!keyChanged) {
      const patch = {
        url: nextUrl,
        stationKey: nextKey,
        inviteUrl: nextInviteUrl,
        inviteDomainMatch,
        updatedAt: now,
      };
      const moved = await casWhere(db, 'stations', { _id: station._id, status: 'listed' }, patch);
      if (!moved) return fail(req, 409, 'invalid_state', '站点状态已变化，请重试');
      if (station.sourceSubmissionId) {
        await db.update('submissions', station.sourceSubmissionId, {
          url: nextUrl,
          inviteUrl: nextInviteUrl,
          stationKey: nextKey,
          inviteDomainMatch,
          updatedAt: now,
        }).catch(() => 0);
      }
      await auditFinalize(db, intent.id);
      return ok(req, {
        updated: true,
        migrated: false,
        stationId: station._id,
        oldStationId: station._id,
        url: nextUrl,
        inviteUrl: nextInviteUrl,
        stationKey: nextKey,
      });
    }

    // stationKey changed: claim new key first -> promote claim row to listed
    // preserving note/remark/counts/listedAt (bridging registerCountBase) ->
    // remove old row & hide old announcements -> sync source submission.
    const claimOwnerId = station.sourceSubmissionId || ('set_station_url:' + station._id);
    const claimRes = await claimStation(db, nextKey, claimOwnerId, {
      name: station.officialName || station.name || '',
      url: nextUrl,
      type: station.type || 'unknown',
      stationKind: station.stationKind || 'unknown',
    });
    if (!claimRes.ok) {
      const cCode = claimRes.code || 'duplicate_station';
      return fail(req, 409, cCode,
        cCode === 'duplicate_station_delisted' ? '目标站点此前已被下架，不能覆盖迁移'
          : '目标站点已存在或正在占位中，不能覆盖');
    }
    const newId = claimRes.id;
    const freshOld = await db.getById('stations', station._id).catch(() => null);
    if (!freshOld || freshOld.status !== 'listed') {
      await releaseStationClaim(db, nextKey, claimOwnerId).catch(() => {});
      return fail(req, 409, 'invalid_state', '原站点状态已变化，已取消迁移');
    }
    const baseClicks = registerCountOf(freshOld);
    const newDoc = Object.assign({}, freshOld, {
      url: nextUrl,
      stationKey: nextKey,
      inviteUrl: nextInviteUrl,
      inviteDomainMatch,
      status: 'listed',
      sourceSubmissionId: freshOld.sourceSubmissionId || null,
      registerCount: baseClicks,
      registerCountBase: baseClicks,
      listedAt: freshOld.listedAt || now,
      lastClickAt: freshOld.lastClickAt || null,
      delistedAt: null,
      delistActorType: '',
      delistReason: '',
      delistReasonText: '',
      updatedAt: now,
    });
    delete newDoc._id;
    delete newDoc[CLAIM_FIELD];
    delete newDoc.claimCreatedAt;

    const promoted = await casWhere(db, 'stations',
      { _id: newId, status: 'claim', sourceSubmissionId: claimOwnerId },
      newDoc);
    if (!promoted) {
      await releaseStationClaim(db, nextKey, claimOwnerId).catch(() => {});
      return fail(req, 409, 'invalid_state', '新站点占位已失效（并发冲突），请重试');
    }
    await db.removeWhere('stations', { _id: freshOld._id, status: 'listed' });
    await hideAnnouncements(db, { stationId: freshOld._id });
    if (freshOld.sourceSubmissionId) {
      await db.update('submissions', freshOld.sourceSubmissionId, {
        url: nextUrl,
        inviteUrl: nextInviteUrl,
        stationKey: nextKey,
        inviteDomainMatch,
        listedId: newId,
        updatedAt: now,
      }).catch(() => 0);
    }
    await auditFinalize(db, intent.id);
    return ok(req, {
      updated: true,
      migrated: true,
      stationId: newId,
      oldStationId: freshOld._id,
      url: nextUrl,
      inviteUrl: nextInviteUrl,
      stationKey: nextKey,
    });
  }
  if (action === 'set_official_name') {
    // Backfill official name for a listed station whose verify timed out
    // before system_name/site_name was read. C08: locate by id only (the
    // old url exact-match was a dead/fragile query), CAS on status=listed
    // (claim/delisted rows are not editable), and write the name back
    // into the submission's verifyReport so every view agrees.
    const officialName = cleanSystemName(body.officialName);
    if (!officialName) return fail(req, 400, 'invalid_official_name', '官方名为空或含违规词');
    if (!body.stationId && !body.submissionId) {
      return fail(req, 400, 'station_id_required', 'set_official_name 须按 stationId/submissionId 定位，不接受 url');
    }
    let station = null;
    let sub = null;
    if (body.stationId) station = await db.getById('stations', body.stationId);
    if (body.submissionId) {
      sub = await db.getById('submissions', body.submissionId);
      if (!sub) return fail(req, 404, 'submission_not_found', '投稿不存在');
      if (!station && sub.listedId) station = await db.getById('stations', sub.listedId);
      if (!station) {
        const q = await db.query('stations', { where: { sourceSubmissionId: body.submissionId }, limit: 1, skipCount: true });
        station = q.rows[0] || null;
      }
    }
    if (!station) return fail(req, 404, 'station_not_found', '站点不存在');
    const officialNameMismatch = !!(body.stationId && body.submissionId && sub
      && station.sourceSubmissionId !== body.submissionId
      && sub.listedId !== station._id);
    if (officialNameMismatch) {
      return fail(req, 409, 'official_name_mismatch', 'stationId 与 submissionId 不属于同一站点，未写入');
    }
    if (!sub && station.sourceSubmissionId) {
      sub = await db.getById('submissions', station.sourceSubmissionId).catch(() => null);
    }
    const submittedName = cleanPublicText(station.submittedName || (station.officialName && station.name !== station.officialName ? station.name : '')) || '';
    const moved = await casWhere(db, 'stations',
      { _id: station._id, status: 'listed' },
      { name: officialName, officialName, systemName: officialName, submittedName, updatedAt: nowIso() });
    if (!moved) return fail(req, 409, 'invalid_state', '站点未处于已上架状态，不能回填官方名');
    if (sub) {
      const vr = Object.assign({}, sub.verifyReport || {}, { systemName: officialName });
      await db.update('submissions', sub._id, { verifyReport: vr, updatedAt: nowIso() });
    }
    await insertIfAbsent(db, 'reviews', {
      _id: detId('rev_', 'set_official_name:' + station._id + ':' + officialName),
      submissionId: station.sourceSubmissionId || body.submissionId || null,
      stationId: station._id, action: 'set_official_name', reviewer,
      rationale: rationale || '官方名回填', createdAt: nowIso(), reviewStatus: 'recorded',
    });
    return ok(req, { updated: true, stationId: station._id, officialName, submittedName });
  }
  if (action === 'amend_reason') {
    // Correct the public reason on an already-rejected submission or an
    // already-delisted entity, in the entity/submission and the review
    // trace alike (e.g. removing a decision-maker attribution).
    const amendedAt = nowIso();
    let entityUpdated = 0;
    let reviewsUpdated = 0;
    let submissionUpdated = 0;
    if (body.stationId || body.activityId) {
      const coll = body.activityId ? 'activities' : 'stations';
      const entId = body.activityId || body.stationId;
      const ent = await db.getById(coll, entId);
      if (!ent) return fail(req, 404, 'entity_not_found', '实体不存在');
      if (ent.status !== 'delisted') return fail(req, 409, 'invalid_state', '实体未下架，不能改下架原因');
      entityUpdated = await db.update(coll, entId,
        { delistReasonText: rationale, updatedAt: amendedAt });
      const where = body.activityId
        ? { activityId: entId, action: 'delist' } : { stationId: entId, action: 'delist' };
      reviewsUpdated = await db.updateWhere('reviews', where,
        { rationale, rationaleAmendedAt: amendedAt });
    } else if (body.submissionId) {
      const sub = await db.getById('submissions', body.submissionId);
      if (!sub) return fail(req, 404, 'submission_not_found', '投稿不存在');
      const coll = sub.kind === 'activity' ? 'activities' : 'stations';
      let listed = sub.listedId ? await db.getById(coll, sub.listedId) : null;
      if (!listed) {
        const q = await db.query(coll, { where: { sourceSubmissionId: body.submissionId }, limit: 1 });
        listed = q.rows[0] || null;
      }
      if (listed && listed.status === 'delisted') {
        entityUpdated = await db.update(coll, listed._id,
          { delistReasonText: rationale, updatedAt: amendedAt });
        const where = sub.kind === 'activity'
          ? { activityId: listed._id, action: 'delist' } : { stationId: listed._id, action: 'delist' };
        reviewsUpdated = await db.updateWhere('reviews', where,
          { rationale, rationaleAmendedAt: amendedAt });
      } else if (['rejected', 'needs_human', 'auto_rejected'].includes(sub.status)) {
        reviewsUpdated = await db.updateWhere('reviews',
          { submissionId: body.submissionId, action: { $in: ['reject', 'escalate'] } },
          { rationale, rationaleAmendedAt: amendedAt });
      } else {
        return fail(req, 409, 'invalid_state', '投稿未拒绝且实体未下架，不能改原因');
      }
      submissionUpdated = await db.update('submissions', body.submissionId,
        { reviewReason: rationale, updatedAt: amendedAt });
    } else {
      return fail(req, 400, 'missing_target', '缺少 submissionId/stationId/activityId');
    }
    return ok(req, { amended: true, rationale, entityUpdated, reviewsUpdated, submissionUpdated });
  }
  if (action === 'approve') {
    let sub0 = await db.getById('submissions', body.submissionId);
    // Pending edit of a listed submission: approve replaces the listed
    // content atomically; the old version showed until this moment.
    if (sub0 && sub0.pendingEdit &&
        [...EDIT_REVIEWABLE, 'approving'].includes(sub0.editStatus)) {
      const pe = sub0.pendingEdit;
      const kind0 = sub0.kind === 'activity' ? 'activity' : 'station';
      if (kind0 !== 'activity' && inviteMismatchFor(pe.inviteUrl, pe.url) &&
          reviewer !== 'human') {
        return fail(req, 403, 'invite_domain_mismatch_human_only',
          '编辑版邀请链接域名与站点不一致，只能由人工（reviewer=human + 人工令牌）确认通过，Muse/自动不可放行');
      }
      if (editSecretHit(kind0, pe, pe.verifyReport && pe.verifyReport.systemName)) {
        return fail(req, 422, 'secret_field_not_accepted', '编辑版含疑似密钥，不能上架，请拒绝该编辑');
      }
      if (editProfanityHit(kind0, pe, pe.verifyReport && pe.verifyReport.systemName)) {
        return fail(req, 422, 'profanity_blocked', '编辑版含违禁词/钓鱼词，不能上架，请拒绝该编辑');
      }
      if (kind0 === 'activity' && pe.expiresAt &&
          new Date(pe.expiresAt).getTime() <= Date.now()) {
        return fail(req, 409, 'activity_expired', '编辑版活动已过期，不能上架');
      }
      try {
        const listedId = await approveEditSubmission(db, body.submissionId,
          { reviewer, rationale, officialName: body.officialName });
        return ok(req, { approved: true, edited: true, stationId: listedId, listedId });
      } catch (e) {
        if (e.code === 'official_name_required') {
          return fail(req, 409, 'official_name_required', '编辑版未取到官方名，须核实后带 officialName 通过');
        }
        if (e.code === 'secret_field_not_accepted') {
          return fail(req, 422, 'secret_field_not_accepted', '编辑版含疑似密钥，不能上架，请拒绝该编辑');
        }
        if (e.code === 'profanity_blocked') {
          return fail(req, 422, 'profanity_blocked', '编辑版含违禁词/钓鱼词，不能上架，请拒绝该编辑');
        }
        if (e.code === 'activity_expired') {
          return fail(req, 409, 'activity_expired', '编辑版活动已过期，不能上架');
        }
        if (e.code === 'duplicate_activity_delisted') {
          return fail(req, 409, 'duplicate_activity_delisted', '编辑版命中已下架活动，不能复活上架');
        }
        if (e.code === 'activity_share_limit') {
          return fail(req, 409, 'activity_share_limit', '同一活动分享已达 3 条上限，不能通过');
        }
        if (e.code === 'verify_stale') {
          return fail(req, 409, 'verify_stale', '编辑版验站报告已过期，须重新验站或由人工复核后通过');
        }
        if (e.code === 'invite_domain_mismatch_human_only') {
          return fail(req, 403, 'invite_domain_mismatch_human_only',
            '编辑版邀请链接域名与站点不一致，只能由人工确认通过');
        }
        if (e.code && e.code.indexOf('invalid_state') === 0) {
          return fail(req, 409, 'invalid_state', '编辑状态不允许通过（' + e.code + '）');
        }
        throw e;
      }
    }
    if (sub0) sub0 = await recoverStuckApproved(db, sub0);
    if (sub0 && sub0.status === 'approved' && sub0.listedId) {
      // C24 heal: listing landed but audit finalise died; retry finalises.
      const rid = detId('rev_', 'approve:' + body.submissionId + ':' + generationOf(sub0));
      if ((await auditState(db, rid)) === 'intent') {
        await auditFinalize(db, rid);
        return ok(req, { approved: true, stationId: sub0.listedId, listedId: sub0.listedId, healed: true });
      }
    }
    if (!sub0) return fail(req, 404, 'submission_not_found', '投稿不存在');
    if (!REVIEWABLE.includes(sub0.status)) {
      return fail(req, 409, 'invalid_state', '投稿状态为 ' + sub0.status + '，不能重复审核通过');
    }
    if (inviteMismatch(sub0) && reviewer !== 'human') {
      return fail(req, 403, 'invite_domain_mismatch_human_only',
        '邀请链接域名与站点不一致，只能由人工（reviewer=human + 人工令牌）确认通过，Muse/自动不可放行');
    }
    if (submissionSecretHit(sub0)) {
      return fail(req, 422, 'secret_field_not_accepted', '投稿含疑似密钥，不能上架，请拒绝该投稿');
    }
    if (submissionProfanityHit(sub0)) {
      return fail(req, 422, 'profanity_blocked', '投稿含违禁词/钓鱼词，不能上架，请拒绝该投稿');
    }
    if (sub0.kind === 'activity' && sub0.expiresAt &&
        new Date(sub0.expiresAt).getTime() <= Date.now()) {
      return fail(req, 409, 'activity_expired', '活动已过期，不能上架');
    }
    if (verifyStale(sub0) && reviewer !== 'human') {
      return fail(req, 409, 'verify_stale',
        '验站报告已超过 ' + config.verifyStaleDays + ' 天，须重新验站或由人工复核后通过');
    }
    let listedId;
    try {
      listedId = await approveSubmission(db, body.submissionId, { reviewer, rationale, officialName: body.officialName });
    } catch (e) {
      if (e.code === 'official_name_required') {
        return fail(req, 409, 'official_name_required', '未取到官方名，须核实后带 officialName 通过');
      }
      if (e.code === 'secret_field_not_accepted') {
        return fail(req, 422, 'secret_field_not_accepted', '投稿含疑似密钥，不能上架，请拒绝该投稿');
      }
      if (e.code === 'profanity_blocked') {
        return fail(req, 422, 'profanity_blocked', '投稿含违禁词/钓鱼词，不能上架，请拒绝该投稿');
      }
      if (e.code === 'activity_expired') {
        return fail(req, 409, 'activity_expired', '活动已过期，不能上架');
      }
      if (e.code === 'verify_stale') {
        return fail(req, 409, 'verify_stale', '验站报告已过期，须重新验站或由人工复核后通过');
      }
      if (e.code === 'invite_domain_mismatch_human_only') {
        return fail(req, 403, 'invite_domain_mismatch_human_only',
          '邀请链接域名与站点不一致，只能由人工确认通过');
      }
      if (e.code && e.code.indexOf('invalid_state') === 0) {
        return fail(req, 409, 'invalid_state', '投稿状态不允许通过（' + e.code + '）');
      }
      throw e;
    }
    return ok(req, { approved: true, stationId: listedId, listedId });
  }
  if (action === 'reject' || action === 'escalate') {
    let sub = await db.getById('submissions', body.submissionId);
    if (!sub) return fail(req, 404, 'submission_not_found', '投稿不存在');
    if (sub.pendingEdit && sub.editStatus === 'approving') {
      sub = await recoverStuckApprovingEdit(db, sub);
    }
    // Pending edit: reject/escalate act on the edit version only; the old
    // listed version stays up either way. Rejection keeps pendingEdit so
    // the owner sees the factual reason and can fix + re-edit from it.
    if (sub.pendingEdit && EDIT_REVIEWABLE.includes(sub.editStatus)) {
      const seq = editSeqOf(sub);
      if (action === 'escalate' && sub.editStatus === 'needs_human') {
        return fail(req, 409, 'invalid_state', '编辑已在待人工审核中');
      }
      const editReviewId = detId('rev_',
        (action === 'reject' ? 'reject_edit:' : 'escalate_edit:') +
        body.submissionId + ':' + seq);
      const _auditRes = await auditIntent(db, {
        _id: editReviewId, submissionId: body.submissionId, stationId: null,
        action: action === 'reject' ? 'reject_edit' : 'escalate_edit',
        reviewer, rationale, createdAt: nowIso(), editSeq: seq,
        stationKey: (sub.pendingEdit && sub.pendingEdit.stationKey) || sub.stationKey || '',
        activityKey: (sub.pendingEdit && sub.pendingEdit.activityKey) || sub.activityKey || '',
      });
      const fromEdit = action === 'reject' ? EDIT_REVIEWABLE : ['pending', 'received'];
      const movedEdit = await casWhere(db, 'submissions',
        { _id: body.submissionId, editSeq: seq, editStatus: { $in: fromEdit } },
        action === 'reject'
          ? { editStatus: 'rejected', editReviewReason: rationale, humanRejectedAt: nowIso(), editHumanRejectedAt: nowIso(), updatedAt: nowIso() }
          : { editStatus: 'needs_human', updatedAt: nowIso() });
      if (!movedEdit) {
        return fail(req, 409, 'invalid_state', '编辑状态已变化（并发审核），请刷新队列');
      }
      if (action === 'reject' && sub.kind !== 'activity' &&
          sub.pendingEdit.stationKey &&
          sub.pendingEdit.stationKey !== sub.stationKey) {
        await releaseStationClaim(db, sub.pendingEdit.stationKey, sub._id);
      }
      await auditFinalize(db, (_auditRes && _auditRes.id) || editReviewId);
      return ok(req, action === 'reject'
        ? { rejected: true, edited: true, status: 'listed', editStatus: 'rejected' }
        : { escalated: true, edited: true, status: 'listed', editStatus: 'needs_human' });
    }
    if (sub.pendingEdit && sub.editStatus === 'rejected' && action === 'reject') {
      const rid = detId('rev_', 'reject_edit:' + body.submissionId + ':' + editSeqOf(sub));
      if ((await auditState(db, rid)) === 'intent') {
        await auditFinalize(db, rid);
        return ok(req, { rejected: true, edited: true, status: 'listed', editStatus: 'rejected', healed: true });
      }
    }
    const status = action === 'reject' ? 'rejected' : 'needs_human';
    const reviewId = detId('rev_', action + ':' + body.submissionId + ':' + generationOf(sub));
    if (!REVIEWABLE.includes(sub.status)) {
      // C24 heal: already in target state + unfinalised audit intent.
      if (sub.status === status && (await auditState(db, reviewId)) === 'intent') {
        if (action === 'reject' && sub.kind !== 'activity' && sub.stationKey) {
          await releaseStationClaim(db, sub.stationKey, sub._id);
        }
        await auditFinalize(db, reviewId);
        return ok(req, { [action === 'reject' ? 'rejected' : 'escalated']: true, status, healed: true });
      }
      return fail(req, 409, 'invalid_state',
        '投稿状态为 ' + sub.status + '，不能' + (action === 'reject' ? '拒绝（已上架请用 delist 下架）' : '转人工'));
    }
    if (action === 'escalate' && sub.status === 'needs_human') {
      return fail(req, 409, 'invalid_state', '投稿已在待人工审核中');
    }
    const _auditRes = await auditIntent(db, {
      _id: reviewId, submissionId: body.submissionId, stationId: null, action,
      reviewer, rationale, createdAt: nowIso(),
      stationKey: sub.stationKey || '', activityKey: sub.activityKey || '',
    });
    const from = action === 'reject' ? REVIEWABLE : ['pending'];
    const moved = await casStatus(db, 'submissions', body.submissionId, from,
      Object.assign({ status, reviewReason: rationale, updatedAt: nowIso() },
        action === 'reject' ? { humanRejectedAt: nowIso() } : {}));
    if (!moved) return fail(req, 409, 'invalid_state', '投稿状态已变化（并发审核），请刷新队列');
    if (action === 'reject' && sub.kind !== 'activity' && sub.stationKey) {
      await releaseStationClaim(db, sub.stationKey, sub._id);
    }
    await auditFinalize(db, (_auditRes && _auditRes.id) || reviewId);
    return ok(req, { [action === 'reject' ? 'rejected' : 'escalated']: true, status });
  }
  if (action === 'delist') {
    if (body.activityId) {
      const act = await db.getById('activities', body.activityId);
      if (!act) return fail(req, 404, 'activity_not_found', '活动不存在');
      if (act.status === 'delisted') {
      const rid = detId('rev_', 'delist:activity:' + body.activityId);
      if ((await auditState(db, rid)) === 'intent') {
        await hideAnnouncements(db, { activityId: body.activityId });
        await auditFinalize(db, rid);
        return ok(req, { delisted: true, healed: true });
      }
      return fail(req, 409, 'invalid_state', '活动已下架');
    }
      const actReviewId = detId('rev_', 'delist:activity:' + body.activityId);
      const _auditRes = await auditIntent(db, {
        _id: actReviewId, submissionId: null, stationId: null, activityId: body.activityId,
        action: 'delist', reviewer, rationale: rationale || '下架', createdAt: nowIso(),
      });
      const movedAct = await casStatus(db, 'activities', body.activityId, ['listed'],
        { status: 'delisted', delistedAt: nowIso(), delistActorType: 'admin', delistReason: 'admin_delist', delistReasonText: rationale || '下架', updatedAt: nowIso() });
      if (!movedAct) return fail(req, 409, 'invalid_state', '活动状态已变化（并发下架）');
      await hideAnnouncements(db, { activityId: body.activityId });
      await auditFinalize(db, (_auditRes && _auditRes.id) || actReviewId);
      return ok(req, { delisted: true });
    }
    if (!body.stationId) return fail(req, 400, 'missing_station_id', '缺少 stationId');
    const stn = await db.getById('stations', body.stationId);
    if (!stn) return fail(req, 404, 'station_not_found', '站点不存在');
    if (stn.status === 'delisted') {
      const rid = detId('rev_', 'delist:station:' + body.stationId);
      if ((await auditState(db, rid)) === 'intent') {
        await hideAnnouncements(db, { stationId: body.stationId });
        await auditFinalize(db, rid);
        return ok(req, { delisted: true, healed: true });
      }
      return fail(req, 409, 'invalid_state', '站点已下架');
    }
    const stnReviewId = detId('rev_', 'delist:station:' + body.stationId);
    const _auditRes = await auditIntent(db, {
      _id: stnReviewId, submissionId: null, stationId: body.stationId, action: 'delist',
      reviewer, rationale: rationale || '下架', createdAt: nowIso(),
    });
    const movedStn = await casStatus(db, 'stations', body.stationId, ['listed', 'claim'],
      { status: 'delisted', delistedAt: nowIso(), delistActorType: 'admin', delistReason: 'admin_delist', delistReasonText: rationale || '下架', updatedAt: nowIso() });
    if (!movedStn) return fail(req, 409, 'invalid_state', '站点状态已变化（并发下架）');
    await hideAnnouncements(db, { stationId: body.stationId });
    await auditFinalize(db, (_auditRes && _auditRes.id) || stnReviewId);
    return ok(req, { delisted: true });
  }
  return fail(req, 400, 'unknown_action', '未知 action: ' + action);
}

// ---- fetchAnnouncements: timer trigger or admin token ONLY ----
// This handler used to ignore the event entirely: anyone who could reach
// the function (e.g. an HTTP path opened by mistake) could trigger a full
// announcement sweep + cleanup with zero authentication. Now: a non-HTTP
// timer event, or the admin token (header/body) for manual runs. An HTTP
// request can never claim to be the timer — the gateway shape gives it
// away. Manual console/SDK runs must pass {adminToken} (force:true skips
// the cooldown). Cooldown + in-flight guard are per warm instance; the
// 2-hour timer is unaffected.
let fetchInFlight = false;
let lastFetchStartedAt = 0;
// Rotation: least-recently-fetched stations first (lastAnnounceFetchAt,
// missing = never fetched = first), so station #51+ is not starved by a
// fixed batch ordered on a field that never changes. Every attempt —
// success, empty, or exception — stamps lastAnnounceFetchAt.
// Cleanup: expired/delisted activity announcements are removed, and when
// a station fetch succeeds, its announcements that vanished upstream
// (改版/撤下) are removed too. A failed/empty fetch never wipes old rows.
// C42: delete only rows this sweep confirmed dead AND unchanged since
// the snapshot (status + lastSeenAt CAS). A row another instance just
// refreshed mid-sweep survives instead of being互删.
async function removeConfirmed(db, a) {
  const where = { _id: a._id, status: a.status };
  if (a.lastSeenAt) where.lastSeenAt = a.lastSeenAt;
  return db.removeWhere('announcements', where);
}
async function cleanupActivityAnnouncements(db) {
  let removed = 0;
  const rows = await queryAll(db, 'announcements', { where: { kind: 'activity' }, orderBy: ['fetchedAt', 'asc'] });
  for (const a of rows) {
    let dead = a.status === 'hidden';
    if (!dead && a.expiresAt && new Date(a.expiresAt).getTime() <= Date.now()) dead = true;
    if (!dead) {
      const actId = a.activityId ||
        (String(a.dedupeKey || '').indexOf('activity:') === 0 ? String(a.dedupeKey).slice(9) : '');
      if (actId) {
        const act = await db.getById('activities', actId);
        if (!act || act.status === 'delisted' ||
          (act.expiresAt && new Date(act.expiresAt).getTime() <= Date.now())) dead = true;
      }
    }
    if (dead) removed += await removeConfirmed(db, a);
  }
  return removed;
}

async function cleanupStationAnnouncements(db) {
  let removed = 0;
  const rows = await queryAll(db, 'announcements', { where: { kind: 'station' }, orderBy: ['fetchedAt', 'asc'] });
  const listed = await queryAll(db, 'stations', { where: { status: 'listed' }, orderBy: ['updatedAt', 'asc'] });
  const listedIds = new Set(listed.map((r) => r._id));
  for (const a of rows) {
    if (!a.stationId) continue;
    // C29: pending_review rows of a non-listed station are removed too.
    if (!listedIds.has(a.stationId)) removed += await removeConfirmed(db, a);
  }
  return removed;
}
// C42: cross-instance sweep lock + cooldown in ops_state. The old
// per-warm-instance flags let parallel instances sweep (and互删) at
// once. Lock doc carries owner + expiry; cooldown reads lastStartedAt.
const FETCH_LOCK_ID = 'ops_fetch_announcements_lock';
async function acquireFetchLock(db, force) {
  const owner = sha256('fetch:' + Date.now() + ':' + crypto.randomBytes(12).toString('hex')).slice(0, 24);
  const nowMs = Date.now();
  const expiresAt = new Date(nowMs + 10 * 60e3).toISOString();
  try {
    const inserted = await insertIfAbsent(db, 'ops_state', {
      _id: FETCH_LOCK_ID, kind: 'fetch_lock', owner,
      expiresAt, lastStartedAt: nowIso(),
    });
    if (inserted) return { owner };
    const doc = await db.getById('ops_state', FETCH_LOCK_ID);
    if (!doc) return { owner: null, reason: 'already_running' };
    const lockActive = doc.owner && new Date(doc.expiresAt || 0).getTime() > nowMs;
    if (lockActive) return { owner: null, reason: 'already_running' };
    if (!force && doc.lastStartedAt &&
        nowMs - new Date(doc.lastStartedAt).getTime() < config.fetchCooldownMs) {
      return { owner: null, reason: 'cooldown' };
    }
    const moved = await casWhere(db, 'ops_state',
      { _id: FETCH_LOCK_ID, owner: doc.owner || null },
      { owner, expiresAt, lastStartedAt: nowIso() });
    if (!moved) return { owner: null, reason: 'already_running' };
    return { owner };
  } catch (e) {
    // ops_state collection missing (deploy precondition not yet done):
    // fall back to the in-process guard, loudly, never silently.
    console.warn('[fetchAnnouncements] ops_state lock unavailable, in-process guard only:', e && e.message);
    return { owner: 'memory-fallback', fallback: true };
  }
}
async function releaseFetchLock(db, owner) {
  if (!owner || owner === 'memory-fallback') return;
  try {
    await casWhere(db, 'ops_state', { _id: FETCH_LOCK_ID, owner },
      { owner: null, expiresAt: new Date(0).toISOString() });
  } catch (e) { /* lock expiry is the backstop */ }
}
async function fetchAnnouncements(event, deps) {
  try {
    return await fetchAnnouncementsInner(event, deps);
  } finally {
    invalidateAnnCache();
  }
}
async function fetchAnnouncementsInner(event, deps) {
  const req = parseEvent(event);
  const pf = preflight(req); if (pf) return pf;
  const d = deps || {};
  const db = d.db || getDb();
  const body = req.body || {};
  const isTimer = !req.isHttp && !!event &&
    String(event.Type || event.type || '').toLowerCase() === 'timer';
  if (!isTimer) {
    if (!config.adminToken) {
      return fail(req, 500, 'server_misconfigured', 'COMMUNITY_ADMIN_TOKEN 未配置');
    }
    if (await reviewFailLocked(db, req)) {
      return fail(req, 429, 'rate_limited', '审核接口失败次数过多，已临时限速，请稍后再试');
    }
  }
  const token = req.headers['x-admin-token'] || (req.isHttp ? '' : body.adminToken) || '';
  const isAdmin = !!config.adminToken && timingSafeEqualStr(token, config.adminToken);
  if (!isTimer && !isAdmin) {
    if (!(await reviewRateCheck(db, req, true))) {
      return fail(req, 429, 'rate_limited', '审核接口请求过于频繁，请稍后再试');
    }
    return fail(req, 401, 'unauthorized', 'fetchAnnouncements 只允许定时器或管理员令牌触发');
  }
  const force = isAdmin && body.force === true;
  if (fetchInFlight) {
    return ok(req, { skipped: true, reason: 'already_running', stations: 0, seen: 0, inserted: 0, removedExpired: 0, removedStale: 0, failures: [], at: nowIso() });
  }
  const lock = await acquireFetchLock(db, force);
  if (!lock.owner) {
    return ok(req, { skipped: true, reason: lock.reason, stations: 0, seen: 0, inserted: 0, removedExpired: 0, removedStale: 0, failures: [], at: nowIso() });
  }
  fetchInFlight = true;
  lastFetchStartedAt = Date.now();
  try {
  let removedExpired = await cleanupActivityAnnouncements(db);
  removedExpired += await cleanupStationAnnouncements(db);
  // C27: full listed scan — station #1001+ used to starve forever.
  const all = await queryAll(db, 'stations', { where: { status: 'listed' }, orderBy: ['updatedAt', 'asc'] });
  all.sort((a, b) => {
    const ka = a.lastAnnounceFetchAt || ''; const kb = b.lastAnnounceFetchAt || '';
    return ka < kb ? -1 : ka > kb ? 1 : (String(a._id) < String(b._id) ? -1 : 1);
  });
  const stations = all.slice(0, config.announceBatchSize);
  let inserted = 0; let seen = 0; let removedStale = 0; const failures = [];
  const queue = stations.slice();
  async function worker() {
    while (queue.length) {
      const st = queue.shift();
      try {
        // C42 snapshot BEFORE fetching: removal later only deletes rows
        // unchanged since this snapshot.
        const preSnapshot = await queryAll(db, 'announcements', { where: { stationId: st._id }, orderBy: ['fetchedAt', 'asc'] });
        const { items, errors, okEmpty } = await fetchStationAnnouncements(st, d);
        const fresh = await db.getById('stations', st._id);
        if (!fresh || fresh.status !== 'listed') continue; // delisted mid-sweep
        const liveKeys = new Set();
        for (const it of items) {
          seen++;
          liveKeys.add(it.dedupeKey);
          const exist = await db.query('announcements', { where: { dedupeKey: it.dedupeKey }, limit: 1 });
          if (exist.rows.length) {
            // Preserve review status: approved stays listed, pending stays
            // pending, rejected stays rejected (never resurrect).
            await db.update('announcements', exist.rows[0]._id, { lastSeenAt: nowIso() });
          } else {
            // Deterministic id: parallel sweeps cannot duplicate the row.
            const annId = detId('ann_', 'announcement:' + it.dedupeKey);
            const wasInserted = await insertIfAbsent(db, 'announcements',
              Object.assign({ _id: annId }, it, { fetchedAt: nowIso(), lastSeenAt: nowIso(), status: 'pending_review' }));
            if (wasInserted) inserted++;
            else await db.update('announcements', annId, { lastSeenAt: nowIso() });
          }
        }
        if (items.length || okEmpty) {
          // Upstream replaced/cleared its announcement set (okEmpty =
          // explicit successful empty): drop gone rows, snapshot-CAS only.
          for (const a of preSnapshot) {
            if (a.kind === 'activity') continue;
            if (!liveKeys.has(a.dedupeKey)) removedStale += await removeConfirmed(db, a);
          }
        }
        await db.update('stations', st._id, {
          lastAnnounceFetchAt: nowIso(),
          lastAnnounceError: (items.length || okEmpty) ? '' : errors.join('; ').slice(0, 300),
        });
        if (!items.length && !okEmpty) failures.push({ station: st.name, errors });
      } catch (e) {
        failures.push({ station: st.name, errors: [e.message] });
        try {
          await db.update('stations', st._id, {
            lastAnnounceFetchAt: nowIso(),
            lastAnnounceError: String(e.message || e).slice(0, 300),
          });
        } catch (e2) { /* rotation stamp is best-effort on failure */ }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(config.announceConcurrency, stations.length || 1) }, worker));
  return ok(req, { stations: stations.length, seen, inserted, removedExpired, removedStale, failures, at: nowIso() });
  } finally {
    fetchInFlight = false;
    await releaseFetchLock(db, lock.owner);
  }
}

// ---- registerClick: POST {kind:'station'|'activity', id, deviceId} ----
// Counts "opened the invite link to register" per listed station/activity.
// Anti-brush: one count per device per target, ever (register_clicks row
// keyed by hashed device + target); repeat clicks return counted:false
// with the current total. The sharer sees the total on the card and in
// submissionStatus ("我的投稿"). No deviceId -> refused, never anonymous
// inflation. Count is the click-row count, mirrored onto the entity doc.
async function registerClick(event, deps) {
  const req = parseEvent(event);
  const pf = preflight(req); if (pf) return pf;
  const db = (deps && deps.db) || getDb();
  const body = req.body || {};
  if (!config.ipSalt) return fail(req, 500, 'server_misconfigured', '投稿服务未配置好，请稍后再试');
  if (badStringField(body, 'kind') || badStringField(body, 'id') ||
      badStringField(body, 'deviceId') || badStringField(body, 'idempotencyKey')) {
    return fail(req, 400, 'invalid_param_type', '参数类型无效');
  }
  const kind = body.kind === 'activity' ? 'activity' : body.kind === 'station' ? 'station' : '';
  const id = String(body.id || '');
  if (!kind || !id || id.length > 128) return fail(req, 400, 'invalid_target', '缺少 kind/id');
  if (!body.deviceId) return fail(req, 400, 'missing_device_id', '缺少 deviceId');
  if (String(body.deviceId).trim() === 'dev-anon') {
    return fail(req, 400, 'device_id_unavailable', '设备标识不可用，无法记录点击');
  }
  if (String(body.deviceId).length > 128) return fail(req, 400, 'invalid_device_id', 'deviceId 过长');
  // C35: client idempotency key (response-lost retry must not recount).
  // Legacy clients send deviceId:kind:targetId (colons, up to ~94 chars);
  // the old {8,80} no-colon rule 400-rejected every click, so activity
  // counts stayed 0. Key is HMAC-hashed before storage, never stored raw.
  const idemKey = body.idempotencyKey || '';
  if (idemKey && !/^[A-Za-z0-9_:-]{8,160}$/.test(idemKey)) {
    return fail(req, 400, 'invalid_idempotency_key', 'idempotencyKey 格式无效');
  }
  const coll = kind === 'activity' ? 'activities' : 'stations';
  const ent = await db.getById(coll, id);
  if (!ent || ent.status !== 'listed') return fail(req, 404, 'not_listed', '该分享不存在或已下架');
  if (kind === 'activity' && ent.expiresAt && new Date(ent.expiresAt).getTime() <= Date.now()) {
    return fail(req, 404, 'not_listed', '活动已过期');
  }
  const deviceHash = hmac(config.ipSalt, 'dev:' + String(body.deviceId));
  const ipHash = req.ip ? hmac(config.ipSalt, 'ip:' + req.ip) : '';
  const targetKey = kind + ':' + id;
  const idemHash = idemKey ? hmac(config.ipSalt, 'click-idem:' + deviceHash + ':' + idemKey) : '';
  if (idemHash) {
    const priorIdem = await db.query('register_clicks', { where: { idempotencyKeyHash: idemHash }, limit: 1, skipCount: true });
    if (priorIdem.rows.length) {
      if (priorIdem.rows[0].targetKey !== targetKey) {
        return fail(req, 409, 'idempotency_conflict', 'idempotencyKey 已用于其他目标');
      }
      const totalI = await db.count('register_clicks', { targetKey });
      return ok(req, { counted: false, idempotent: true, registerCount: Math.max((ent.registerCountBase || 0) + totalI, ent.registerCount || 0) });
    }
  }
  // The sharer clicking their own link is not a registration.
  if (ent.sourceSubmissionId) {
    const owner = await db.getById('submissions', ent.sourceSubmissionId).catch(() => null);
    if (owner && owner.deviceHash && owner.deviceHash === deviceHash) {
      const total0 = await db.count('register_clicks', { targetKey });
      return ok(req, { counted: false, registerCount: Math.max((ent.registerCountBase || 0) + total0, ent.registerCount || 0), reason: 'self_click' });
    }
  }
  // Deterministic click row id: parallel clicks from one device insert
  // exactly one row. Legacy random-id rows still count as prior.
  const prior = await db.query('register_clicks', { where: { targetKey, deviceHash }, limit: 1 });
  let counted = false;
  let clickId = null;
  if (!prior.rows.length) {
    clickId = detId('clk_', 'click:' + targetKey + ':' + deviceHash);
    counted = await insertIfAbsent(db, 'register_clicks', {
      _id: clickId,
      targetKey, kind, targetId: id, deviceHash, ipHash,
      idempotencyKeyHash: idemHash || '',
      createdAt: nowIso(),
    });
    if (!counted) clickId = null;
  }
  if (counted) {
    // Anti-brush velocity caps, ranked over inserted rows (insert-first,
    // like claimRateSlot) so parallel device rotation cannot race past:
    //  - per IP + target per day (rotating deviceId on one IP)
    //  - per device across targets per day (scripted click farm)
    // Over-cap clicks remove their own row and report counted:false.
    const since = new Date(Date.now() - 86400e3).toISOString();
    async function rankOf(where) {
      const { rows, total } = await db.query('register_clicks', {
        where, orderBy: ['createdAt', 'asc'], limit: 1000,
      });
      if (total > 1000) return Infinity;
      rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1
        : String(a._id) < String(b._id) ? -1 : 1));
      const idx = rows.findIndex((r) => r._id === clickId);
      return idx === -1 ? Infinity : idx;
    }
    let overCap = false;
    if (ipHash) {
      const rank = await rankOf({ targetKey, ipHash, createdAt: { $gt: since } });
      if (rank >= config.clickPerIpTargetPerDay) overCap = true;
    }
    if (!overCap) {
      const rank = await rankOf({ deviceHash, createdAt: { $gt: since } });
      if (rank >= config.clickPerDevicePerDay) overCap = true;
    }
    if (!overCap) {
      const sinceHour = new Date(Date.now() - 3600e3).toISOString();
      const rank = await rankOf({ targetKey, createdAt: { $gt: sinceHour } });
      if (rank >= config.clickPerTargetPerHour) overCap = true;
    }
    if (overCap) {
      await db.remove('register_clicks', clickId);
      counted = false;
      const total1 = await db.count('register_clicks', { targetKey });
      return ok(req, { counted: false, registerCount: (ent.registerCountBase || 0) + total1, reason: 'rate_limited' });
    }
    // Delisted/expired while we counted: roll the click back.
    const fresh = await db.getById(coll, id);
    if (!fresh || fresh.status !== 'listed' ||
        (kind === 'activity' && fresh.expiresAt &&
         new Date(fresh.expiresAt).getTime() <= Date.now())) {
      await db.remove('register_clicks', clickId);
      return fail(req, 404, 'not_listed', '该分享不存在或已下架');
    }
  }
  const total = await db.count('register_clicks', { targetKey });
  // registerCountBase carries counts from before a URL-changing edit
  // replaced the entity id; displayed total = base + this entity's clicks.
  const displayed = (ent.registerCountBase || 0) + total;
  // C35: clicks stamp lastClickAt only — never updatedAt, which drives
  // since-incremental sync and list ordering (clicks polluted both).
  const mirrorPatch = { registerCount: displayed, lastClickAt: nowIso() };
  if ((ent.registerCount || 0) < displayed) {
    // Only ever raise the mirror, and only while still listed.
    let raised = await db.updateWhere(coll,
      { _id: id, status: 'listed', registerCount: { $lt: displayed } }, mirrorPatch);
    if (!raised) {
      raised = await db.updateWhere(coll,
        { _id: id, status: 'listed', registerCount: { $exists: false } }, mirrorPatch);
    }
    if (!raised) {
      await db.updateWhere(coll,
        { _id: id, status: 'listed', registerCount: null }, mirrorPatch);
    }
  } else if (counted) {
    await db.updateWhere(coll, { _id: id, status: 'listed' }, { lastClickAt: nowIso() });
  }
  const after = await db.getById(coll, id).catch(() => null);
  return ok(req, {
    counted,
    registerCount: Math.max(displayed, (after && after.registerCount) || 0),
  });
}


// ---- Phase2 社区站型包分发 ----
// 独立集合 stationpacks；未审不可见（list where 写死 listed，客户端传
// status 不放宽）；永不自动通过；高风险（apiKey/token/cookie/localStorage/
// userInput/page input/bgCapable/通配域名）必须 reviewer=human+人工令牌
// （reviewQueue 入口已校验 human 令牌）；id 归属首提交 deviceHash 绑定；
// 版本必须递增；下架保留 tombstone 供客户端卸载已装包；hash 服务端算
// canonical sha256，客户端核对后才不降级。
const SP_PUBLIC_OR_PAAS_SUFFIXES = new Set([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
  'com.hk', 'org.hk', 'edu.hk', 'com.tw', 'org.tw', 'edu.tw',
  'co.uk', 'org.uk', 'ac.uk', 'co.jp', 'or.jp', 'com.au', 'com.sg', 'co.kr',
  'edu.kg', 'us.kg', 'eu.org', 'github.io', 'gitlab.io', 'pages.dev', 'workers.dev',
  'vercel.app', 'netlify.app', 'zeabur.app', 'fly.dev', 'railway.app', 'onrender.com',
  'herokuapp.com', 'tcloudbaseapp.com', 'myqcloud.com', 'aliyuncs.com', 'duckdns.org',
]);
function spCheckJsonDepthAndKeys(v, depth) {
  if (depth > 16) return 'pack 嵌套层数超过安全上限(16)';
  if (v === null || typeof v !== 'object') return '';
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const e = spCheckJsonDepthAndKeys(v[i], depth + 1);
      if (e) return e;
    }
    return '';
  }
  for (const k of Object.keys(v)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype' || k.startsWith('$')) {
      return 'pack 包含非法保留键名: ' + k;
    }
    const e = spCheckJsonDepthAndKeys(v[k], depth + 1);
    if (e) return e;
  }
  return '';
}
function spCanonicalJson(value, depth) {
  const d = depth || 0;
  if (d > 24) throw new Error('pack_depth_exceeded');
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return '[' + value.map((x) => spCanonicalJson(x, d + 1)).join(',') + ']';
  if (typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .map((k) => JSON.stringify(k) + ':' + spCanonicalJson(value[k], d + 1)).join(',') + '}';
  }
  return JSON.stringify(value);
}
function spPackHash(pack) { return sha256(spCanonicalJson(pack)); }
// 版本同口径：整数 2 与 semver 2.0.0 等价，tombstone 带原版本号下发，
// 客户端按 packId+version 卸载（旧版 tombstone 不误杀新版）。
function spVersionParts(v) {
  if (Number.isInteger(v) && v >= 1) return [v, 0, 0];
  const m = String(v == null ? '' : v).trim().match(/^(\d+)\.(\d+)\.(\d+)(?:[-+][A-Za-z0-9.-]+)?$/);
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3])];
  return parts.some((n) => n > 0) ? parts : null;
}
function spVersionCompare(a, b) {
  const pa = spVersionParts(a) || [0, 0, 0];
  const pb = spVersionParts(b) || [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}
function spCanonicalVersion(v) {
  const p = spVersionParts(v) || [0, 0, 0];
  return p[0] + '.' + p[1] + '.' + p[2];
}
const _spPackMutex = new Map();
async function withPackLock(packId, fn) {
  const key = String(packId || '');
  const prev = _spPackMutex.get(key) || Promise.resolve();
  let release;
  const next = new Promise((r) => { release = r; });
  _spPackMutex.set(key, next);
  await prev;
  try { return await fn(); }
  finally {
    if (_spPackMutex.get(key) === next) _spPackMutex.delete(key);
    release();
  }
}
function spPackRisk(pack) {
  const risks = [];
  const vars = (pack.auth && pack.auth.vars) || {};
  for (const name of Object.keys(vars)) {
    const src = vars[name] && vars[name].source;
    if (['apiKey', 'token', 'cookie', 'localStorage', 'userInput'].includes(src)) {
      risks.push('auth:' + src);
    }
  }
  const steps = (pack.checkin && pack.checkin.fallbackPageSteps) || [];
  if (Array.isArray(steps) && steps.some((st) => st && st.do === 'input')) risks.push('page:input');
  if (pack.bgCapable === true) risks.push('bgCapable');
  // bg.api / bg.relogin / bg.page=offscreen-after-manual 均为后台执行声明，高风险人工审，
  // 不能靠 bgCapable=false 绕过人工审核门禁。
  if (pack.bg && pack.bg.api === true) risks.push('bg:api');
  if (pack.bg && pack.bg.relogin === true) risks.push('bg:relogin');
  if (pack.bg && pack.bg.page === 'offscreen-after-manual') risks.push('bg:page-offscreen');
  const domains = (pack.match && pack.match.domains) || [];
  if (domains.some((d) => String(d).startsWith('*.'))) risks.push('wildcard-domain');
  return risks;
}
function spValidatePackShape(pack) {
  const errors = [];
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) return ['pack 须为对象'];
  const depthErr = spCheckJsonDepthAndKeys(pack, 0);
  if (depthErr) return [depthErr];
  const text = JSON.stringify(pack);
  if (text.length > 65536) errors.push('pack 超过 64KB');
  if (!/^[a-z0-9][a-z0-9\-_]{1,63}$/.test(String(pack.id || ''))) errors.push('id 形状无效');
  if (!String(pack.name || '').trim() || String(pack.name).length > 60
      || /[<>"'`\u0000-\u001f\u007f]/.test(String(pack.name || ''))) errors.push('name 无效');
  if (!spVersionParts(pack.version)) {
    errors.push('version 须正整数或 semver（如 2 或 2.0.0）');
  }
  const domains = pack.match && pack.match.domains;
  if (!Array.isArray(domains) || domains.length < 1 || domains.length > 8) {
    errors.push('match.domains 须 1-8 个');
  } else {
    for (const d of domains) {
      const ds = String(d || '').toLowerCase();
      const host = ds.replace(/^\*\./, '');
      if (!/^[a-z0-9]([a-z0-9\-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9\-]*[a-z0-9])?)+$/.test(host)
          || SP_PUBLIC_OR_PAAS_SUFFIXES.has(host)) {
        errors.push('域名形状无效: ' + d);
      }
    }
  }
  const mode = pack.checkin && pack.checkin.mode;
  const modes = ['api', 'page', 'visit', 'relogin', 'visible'];
  if (!modes.includes(mode)) {
    errors.push('checkin.mode 无效（api/page/visit/relogin/visible）');
  }
  const fallback = (pack.checkin && pack.checkin.fallback) || [];
  if (!Array.isArray(fallback) || fallback.some((m) => !modes.includes(m))) {
    errors.push('checkin.fallback 模式无效');
  }
  const allModes = [mode].concat(Array.isArray(fallback) ? fallback : []);
  // visible mode 明示处理：只作用页面路径，必须同时声明 page，
  // 且 bgCapable 必须 false、bg.visible 只许 false/notify（不许放宽后台）。
  if (allModes.includes('visible') && !allModes.includes('page')) {
    errors.push('visible 只作用页面路径，必须同时声明 page（visible 单独作主模式无效）');
  }
  // bgCapable/bg 一致性（与客户端 spValidateManifest 同口径）：
  // bgCapable 强制布尔；page/visit/visible 型必须 false；
  // bg.<mode> 布尔时必须与 bgCapable 一致；bg.api 只许布尔且须有 api 模式。
  if (typeof pack.bgCapable !== 'boolean') {
    errors.push('bgCapable 必须强制声明布尔值');
  }
  if (['page', 'visit', 'visible'].includes(mode) && pack.bgCapable === true) {
    errors.push('页面/首访/可见型 bgCapable 必须为 false（保守声明）');
  }
  if (pack.bg != null) {
    if (!pack.bg || typeof pack.bg !== 'object' || Array.isArray(pack.bg)) {
      errors.push('bg 须为对象');
    } else {
      for (const m of Object.keys(pack.bg)) {
        const v = pack.bg[m];
        if (!modes.includes(m)) errors.push('bg 模式非法: ' + m);
        else if (m === 'api' || m === 'relogin') {
          if (typeof v !== 'boolean') errors.push('bg.' + m + ' 必须布尔');
        } else if (m === 'page') {
          if (v !== false && v !== 'offscreen-after-manual' && v !== 'foreground') {
            errors.push('bg.page 只许 false/offscreen-after-manual/foreground（不许放宽）');
          }
        } else if (m === 'visible') {
          if (v !== false && v !== 'notify') {
            errors.push('bg.visible 只许 false/notify（visible 不许后台真执行）');
          }
        } else if (m === 'visit' && v !== false) {
          errors.push('bg.visit 只许 false（不许放宽）');
        }
      }
      if (pack.bg.api === true && !allModes.includes('api')) {
        errors.push('bg.api=true 必须声明 api 模式（mode 或 fallback）');
      }
      if (pack.bg[mode] !== undefined
          && pack.bgCapable !== (pack.bg[mode] === true)) {
        errors.push('bgCapable 与 bg.' + mode + ' 不一致');
      }
    }
  }
  const vars = (pack.auth && pack.auth.vars) || {};
  if (typeof vars !== 'object' || Array.isArray(vars)) errors.push('auth.vars 须对象');
  else {
    for (const name of Object.keys(vars)) {
      const decl = vars[name] || {};
      if (!['session', 'token', 'userId', 'apiKey', 'cookie', 'localStorage', 'userInput'].includes(decl.source)) {
        errors.push('auth 来源无效: ' + name);
      }
      if (['cookie', 'localStorage', 'userInput'].includes(decl.source)
          && !/^[A-Za-z0-9_][A-Za-z0-9_.\-]{0,63}$/.test(String(decl.key || ''))) {
        errors.push('nativeAuth 精确 key 无效: ' + name);
      }
    }
  }
  if (hasSecretText(text)) errors.push('pack 含疑似密钥文本，拒绝');
  if (findProfanity(pack.name) || keywords.scan(String(pack.name || '')).blockHits.length) {
    errors.push('name 命中违禁拦截');
  }
  return errors;
}
async function submitStationPack(event, deps) {
  const req = parseEvent(event);
  const pf = preflight(req); if (pf) return pf;
  const db = (deps && deps.db) || getDb();
  const body = req.body || {};
  if (!config.ipSalt) return fail(req, 500, 'server_misconfigured', '投稿服务未配置好，请稍后再试');
  if (!body.deviceId || typeof body.deviceId !== 'string' || isDevAnon(body.deviceId)) {
    return fail(req, 400, 'device_required', '缺少有效 deviceId');
  }
  const pack = body.pack;
  const errors = spValidatePackShape(pack);
  if (errors.length) return fail(req, 400, 'invalid_pack', errors.join('；'));
  const deviceHash = hmac(config.ipSalt, 'dev:' + String(body.deviceId));
  const ipHash = req.ip ? hmac(config.ipSalt, 'ip:' + req.ip) : '';
  // DB-backed per-device & per-IP rate limiting for submitStationPack (prevents queue/storage DoS).
  const spDevOk = await dbRateHit(db, 'spSubmitDev:' + sha256(deviceHash).slice(0, 32), 20);
  const spIpOk = ipHash ? await dbRateHit(db, 'spSubmitIp:' + sha256(ipHash).slice(0, 32), 30) : true;
  if (!spDevOk || !spIpOk) {
    return fail(req, 429, 'rate_limited', '站型包投稿过于频繁，请稍后再试');
  }
  const packId = pack.id;
  return await withPackLock(packId, async () => {
    const existing = await queryAll(db, 'stationpacks', {
      where: { packId }, orderBy: ['createdAt', 'asc'],
    });
    // Exclude rejected spam rows from permanently squatting packId ownership.
    const activeExisting = existing.filter((r) => r.status !== 'rejected');
    const ownerClaimId = detId('spk_owner_', packId);
    const ownerClaim = await db.getById('ops_state', ownerClaimId).catch(() => null);
    const activeOwner = activeExisting.find((r) => r.ownerHash);
    const effectiveOwnerHash = (activeOwner && activeOwner.ownerHash)
      || (ownerClaim && activeExisting.length > 0 && ownerClaim.ownerHash)
      || '';
    if (effectiveOwnerHash && effectiveOwnerHash !== deviceHash) {
      return fail(req, 403, 'pack_id_owned', '该站型包 id 已被其他投稿人占用');
    }
    if (!ownerClaim) {
      const claimedOwner = await insertIfAbsent(db, 'ops_state', {
        _id: ownerClaimId, kind: 'stationpack_owner', packId, ownerHash: deviceHash, updatedAt: nowIso(),
      });
      if (!claimedOwner) {
        const freshClaim = await db.getById('ops_state', ownerClaimId).catch(() => null);
        if (freshClaim && freshClaim.ownerHash && freshClaim.ownerHash !== deviceHash) {
          return fail(req, 403, 'pack_id_owned', '该站型包 id 已被其他投稿人占用');
        }
      }
    } else if (activeExisting.length === 0 && ownerClaim.ownerHash !== deviceHash) {
      // CLOUD-02: Previous owner only had rejected rows; CAS transfer must succeed or abort with 409.
      const transferred = await casWhere(db, 'ops_state', { _id: ownerClaimId, ownerHash: ownerClaim.ownerHash },
        { ownerHash: deviceHash, updatedAt: nowIso() });
      if (!transferred) {
        return fail(req, 409, 'pack_owner_conflict', '该站型包归属正在并发变更，请刷新后重试');
      }
    }
    const verifiedClaim = await db.getById('ops_state', ownerClaimId).catch(() => null);
    if (verifiedClaim && verifiedClaim.ownerHash && verifiedClaim.ownerHash !== deviceHash) {
      return fail(req, 403, 'pack_id_owned', '该站型包 id 已被其他投稿人占用');
    }
    const maxRow = activeExisting.reduce(
      (m, r) => (!m || spVersionCompare(r.version, m.version) > 0 ? r : m), null);
    if (maxRow && spVersionCompare(pack.version, maxRow.version) <= 0) {
      return fail(req, 409, 'version_not_increasing',
        'version 必须大于已有版本 ' + maxRow.version);
    }
    const risks = spPackRisk(pack);
    const hash = spPackHash(pack);
    const canonVersion = spCanonicalVersion(pack.version);
    const doc = {
      _id: detId('spk_', 'stationpack:' + packId + ':' + canonVersion),
      packId, version: pack.version, canonVersion, name: String(pack.name).slice(0, 60),
      pack, hash, risks, requiresHuman: risks.length > 0,
      // 永不自动通过：提交只进待审，未审不可见
      status: risks.length > 0 ? 'needs_human' : 'pending',
      ownerHash: deviceHash,
      createdAt: nowIso(), updatedAt: nowIso(), listedAt: null,
      reviewReason: '',
    };
    let inserted = await insertIfAbsent(db, 'stationpacks', doc);
    if (!inserted) {
      // Allow replacing a previously rejected row of the same packId+version
      // (prevents rejected spam from permanently squatting packId:1.0.0).
      const prevAtId = await db.getById('stationpacks', doc._id).catch(() => null);
      if (prevAtId && prevAtId.status === 'rejected') {
        const replacePatch = Object.assign({}, doc);
        delete replacePatch._id;
        inserted = await casWhere(db, 'stationpacks', { _id: doc._id, status: 'rejected' }, replacePatch);
      }
    }
    if (!inserted) return fail(req, 409, 'duplicate_pack', '同 id 同版本同内容已提交');
    return ok(req, {
      submitted: true, packId, version: pack.version, hash,
      status: doc.status, requiresHuman: doc.requiresHuman,
      visible: false, text: '已提交审核，未审通过前普通用户不可见',
    });
  });
}
async function listStationPacks(event, deps) {
  const req = parseEvent(event);
  const pf = preflight(req); if (pf) return pf;
  const db = (deps && deps.db) || getDb();
  // P1-08 / P2-10：单次快照查询同时切分 listed 与 delisted，按 packId 确定性去重仅返回唯一胜出版本
  const allRows = await queryAll(db, 'stationpacks', {
    where: { status: { $in: ['listed', 'delisted'] } },
    orderBy: ['updatedAt', 'desc'],
  });
  const bestByPack = new Map();
  const rawTombstones = [];
  for (const r of allRows) {
    if (!r || !r.packId) continue;
    if (r.status === 'listed') {
      const prev = bestByPack.get(r.packId);
      if (!prev) {
        bestByPack.set(r.packId, r);
      } else {
        const cmp = spVersionCompare(r.version, prev.version);
        const rWins = cmp > 0 || (cmp === 0 && (
          String(r.listedAt || '') < String(prev.listedAt || '')
          || (String(r.listedAt || '') === String(prev.listedAt || '') && String(r._id) < String(prev._id))
        ));
        if (rWins) {
          /* B2 修复：仅严格低版本淘汰行可入 tombstones；等值版本冲突败者静默丢弃，绝不反杀客户端合法新版 */
          if (cmp > 0) rawTombstones.push(prev);
          bestByPack.set(r.packId, r);
        } else if (cmp < 0) {
          rawTombstones.push(r);
        }
      }
    } else if (r.status === 'delisted') {
      rawTombstones.push(r);
    }
  }
  const tombstones = rawTombstones.filter((t) => {
    const win = bestByPack.get(t.packId);
    if (!win) return true;
    return spVersionCompare(t.version, win.version) < 0;
  });
  const listed = Array.from(bestByPack.values());
  return ok(req, {
    items: listed.map((r) => ({
      packId: r.packId, version: r.version, name: r.name,
      pack: r.pack, hash: r.hash, listedAt: r.listedAt, updatedAt: r.updatedAt,
    })),
    tombstones: tombstones.map((r) => ({
      packId: r.packId, version: r.version, hash: r.hash,
      delistedAt: r.delistedAt || r.updatedAt,
      reason: cleanPublicReviewReason(r.reviewReason || ''),
    })),
    serverTime: nowIso(),
  });
}
async function packReviewAction(req, db, body, action, reviewer) {
  if (action === 'pack_list') {
    const status = body.status || 'pending';
    if (!['pending', 'needs_human', 'listed', 'rejected', 'delisted'].includes(status)) {
      return fail(req, 400, 'invalid_status', 'status 无效');
    }
    const { page, pageSize, skip } = pageParams(body, 50, 100);
    const { rows, total } = await db.query('stationpacks', {
      where: { status }, orderBy: ['createdAt', 'asc'], skip, limit: pageSize,
    });
    return ok(req, {
      items: rows.map((r) => ({
        id: r._id, packId: r.packId, version: r.version, name: r.name,
        hash: r.hash, risks: r.risks || [], requiresHuman: !!r.requiresHuman,
        status: r.status, pack: r.pack, createdAt: r.createdAt,
      })),
      total, page, pageSize,
    });
  }
  const rowId = String(body.packRowId || body.id || '');
  if (!rowId) return fail(req, 400, 'missing_pack_row_id', '缺少 packRowId');
  const row = await db.getById('stationpacks', rowId).catch(() => null);
  if (!row) return fail(req, 404, 'pack_not_found', '站型包投稿不存在');
  const rationale = cleanPublicReviewReason(body.rationale || '');
  if (action === 'pack_approve') {
    if (!['pending', 'needs_human'].includes(row.status)) {
      return fail(req, 409, 'invalid_state', '站型包状态已变化');
    }
    const freshRisks = spPackRisk(row.pack || {});
    if ((row.requiresHuman || freshRisks.length > 0) && reviewer !== 'human') {
      return fail(req, 403, 'human_required',
        '高风险站型包必须人工审核（reviewer=human + 人工令牌）');
    }
    const errors = spValidatePackShape(row.pack);
    if (errors.length) return fail(req, 400, 'invalid_pack', errors.join('；'));
    if (spPackHash(row.pack) !== row.hash) {
      return fail(req, 409, 'hash_mismatch', '站型包哈希不一致，禁止通过');
    }
    return await withPackLock(row.packId, async () => {
      // D + P1-7：同 packId 串行锁 + 规范化版本比较，杜绝倒序回退及同版本并发双上架
      const listedBefore = await queryAll(db, 'stationpacks', {
        where: { packId: row.packId, status: 'listed' }, orderBy: ['createdAt', 'asc'],
      });
      const higherOrEqListed = listedBefore.find(
        (s) => s._id !== rowId && spVersionCompare(row.version, s.version) <= 0
      );
      if (higherOrEqListed) {
        return fail(req, 409, 'version_superseded',
          '已有更高或相同版本 ' + higherOrEqListed.version + ' 上架，禁止重复或旧版回退');
      }
      const auditId = detId('rev_', 'pack_approve:' + rowId);
      const auditRes = await auditIntent(db, {
        _id: auditId, submissionId: null, stationId: null,
        action, reviewer, rationale: rationale || '站型包审核通过',
        createdAt: nowIso(),
      });
      const myListedAt = nowIso();
      // CLOUD-01: CAS 绑定已校验的 hash / status / ownerHash / requiresHuman，彻底堵死同 _id 内容替换 ABA 绕过
      const approveCond = {
        _id: rowId,
        status: row.status,
        hash: row.hash,
        requiresHuman: !!row.requiresHuman,
      };
      if (row.ownerHash) approveCond.ownerHash = row.ownerHash;
      const moved = await db.updateWhere('stationpacks',
        approveCond,
        { status: 'listed', listedAt: myListedAt, updatedAt: myListedAt, reviewReason: rationale });
      if (moved !== 1) return fail(req, 409, 'invalid_state', '站型包状态已变化');
      // 跨实例并发保护：严格更高版本胜出；等值版本按 (listedAt, _id) 确定性决胜，败者立即回滚
      const siblings = await queryAll(db, 'stationpacks', {
        where: { packId: row.packId, status: 'listed' }, orderBy: ['createdAt', 'asc'],
      });
      const raceWinner = siblings.find((s) => {
        if (s._id === rowId) return false;
        const cmp = spVersionCompare(s.version, row.version);
        if (cmp > 0) return true;
        if (cmp === 0) {
          const sa = String(s.listedAt || '');
          return sa < myListedAt || (sa === myListedAt && String(s._id) < String(rowId));
        }
        return false;
      });
      if (raceWinner) {
        await db.updateWhere('stationpacks',
          { _id: rowId, status: 'listed' },
          { status: 'delisted', delistedAt: nowIso(), updatedAt: nowIso(),
            reviewReason: '并发审核已有版本 ' + raceWinner.version + ' 胜出上架' });
        await auditFinalize(db, (auditRes && auditRes.id) || auditId);
        return fail(req, 409, 'version_superseded',
          '并发审核已有版本 ' + raceWinner.version + ' 胜出上架，已自动回退');
      }
      // 下架所有版本更低或等值落败的同 id 其他 listed 行，确保每个 packId 仅 1 条 listed
      for (const sib of siblings) {
        if (sib._id === rowId) continue;
        if (spVersionCompare(sib.version, row.version) <= 0) {
          await db.updateWhere('stationpacks',
            { _id: sib._id, status: 'listed' },
            { status: 'delisted', delistedAt: nowIso(), updatedAt: nowIso(),
              reviewReason: '已被新版本替代' });
        }
      }
      await auditFinalize(db, (auditRes && auditRes.id) || auditId);
      return ok(req, { approved: true, status: 'listed', packId: row.packId,
        version: row.version, hash: row.hash });
    });
  }
  if (action === 'pack_reject' || action === 'pack_delist') {
    const from = action === 'pack_reject' ? ['pending', 'needs_human'] : ['listed'];
    const to = action === 'pack_reject' ? 'rejected' : 'delisted';
    const auditId = detId('rev_', action + ':' + rowId + ':' + rationale);
    const auditRes = await auditIntent(db, {
      _id: auditId, submissionId: null, stationId: null,
      action, reviewer,
      rationale: rationale || (action === 'pack_reject' ? '站型包审核拒绝' : '站型包下架'),
      createdAt: nowIso(),
    });
    const patch = { status: to, updatedAt: nowIso(), reviewReason: rationale };
    if (to === 'delisted') patch.delistedAt = nowIso();
    const moved = await db.updateWhere('stationpacks',
      { _id: rowId, status: { $in: from } }, patch);
    if (moved !== 1) return fail(req, 409, 'invalid_state', '站型包状态已变化');
    await auditFinalize(db, (auditRes && auditRes.id) || auditId);
    return ok(req, { [action === 'pack_reject' ? 'rejected' : 'delisted']: true, status: to });
  }
  return fail(req, 400, 'invalid_action', '未知 pack 动作: ' + action);
}

module.exports = { deleteSubmission, registerClick, listStations, listActivities, listAnnouncements, submitStation, submitActivity, submissionStatus, reviewQueue, fetchAnnouncements, findDuplicate, submitStationPack, listStationPacks,
  _internals: { spCanonicalJson, spPackHash, spValidatePackShape, spPackRisk, spVersionParts, spVersionCompare, activitySlotId, claimStation, stationClaimId, CLAIM_FIELD, claimTs, queryAll, recoverStuckApproved, cleanPublicReviewReason, cleanPublicText, editSnapshot, changedEditFields, approveEditSubmission, EDIT_REVIEWABLE } };
