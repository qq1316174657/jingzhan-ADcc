'use strict';
// v4.1.16 137项全修 · 云函数册 C 项回归测试（36 项）。真实行为：内存 DB +
// 桩出站 fetch，不 mock 被测逻辑本身。
process.env.COMMUNITY_DB = 'memory';
process.env.COMMUNITY_ADMIN_TOKEN = 'test-admin-token';
process.env.COMMUNITY_HUMAN_TOKEN = 'test-human-token';
process.env.COMMUNITY_IP_SALT = 'test-salt';
process.env.COMMUNITY_AUTO_APPROVE = 'false';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { makeMemoryDb } = require('../lib/db');
const handlers = require('../lib/handlers');
const { validateSubmission } = require('../lib/validate');
const { sameSiteDomain, registrableDomain } = require('../lib/util');
const { safeGet } = require('../lib/safeFetch');
const { verifyStation } = require('../lib/verify');
const { hmac } = require('../lib/util');

const json = (status, obj) => Promise.resolve({ status, headers: new Map(), text: async () => JSON.stringify(obj) });
const html = (status, body) => Promise.resolve({ status, headers: new Map(), text: async () => body });
// 可配置桩站：默认 NewAPI 强指纹 + 明确开放注册 + 官方名
function makeFetch(over) {
  const o = over || {};
  return function stub(url) {
    const u = String(url);
    if (o.onUrl) { const r = o.onUrl(u); if (r) return r; }
    if (u.endsWith('/api/status')) return json(200, { success: true, data: Object.assign({ system_name: 'Demo站', register_enabled: true, email_verification: true, github_oauth: true, version: 'v0.9.0', quota_per_unit: 500000 }, o.statusData || {}) });
    if (u.endsWith('/api/notice')) return json(200, { success: true, data: '维护通知' });
    if (u.endsWith('/v1/models')) return json(401, { error: { message: 'unauthorized' } });
    if (u.endsWith('/api/v1/settings/public')) return json(404, { code: 404, message: 'not found' });
    if (u.endsWith('/api/public/site')) return json(404, { code: 404 });
    if (/\/register(\?|$)/.test(u)) return html(o.inviteStatus || 200, o.inviteBody || '<html><title>注册</title>注册账号 邮箱 密码</html>');
    if (/\/login(\?|$)/.test(u)) return html(200, '<html><title>登录</title>登录账号</html>');
    return html(200, o.homeBody || '<html><title>Demo站</title>欢迎使用</html>');
  };
}
const deps = (db, over) => ({ db, fetchImpl: makeFetch(over), skipDnsCheck: true });
const admin = (extra) => Object.assign({ adminToken: 'test-admin-token' }, extra);
const now = () => new Date().toISOString();
const ago = (ms) => new Date(Date.now() - ms).toISOString();

test('C07 dev-anon 全面拒绝 submit/ids/lookups/delete/click/mine', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation({ name: '匿名站', url: 'https://anon2.example.com', type: 'newapi', deviceId: 'dev-anon', _ip: '6.6.7.2' }, deps(db));
  assert.strictEqual(sub.ok, false); assert.strictEqual(sub.error.code, 'device_id_unavailable');
  const act = await handlers.submitStation({ kind: 'activity', title: '匿名活动', description: '邀请注册得额度', url: 'https://promo-anon.example.com/i?aff=1', deviceId: 'dev-anon', _ip: '6.6.7.3' }, deps(db));
  assert.strictEqual(act.ok, false);
  for (const body of [{ deviceId: 'dev-anon', ids: ['x'] }, { deviceId: 'dev-anon', lookups: [{ kind: 'station', url: 'https://a.example.com' }] },
    { deviceId: 'dev-anon', clientIds: ['cs-12345678'] }, { deviceId: 'dev-anon', mode: 'mine' }]) {
    const r = await handlers.submissionStatus(body, { db });
    assert.strictEqual(r.ok, false, JSON.stringify(body)); assert.strictEqual(r.error.code, 'device_id_unavailable');
  }
  assert.strictEqual((await handlers.deleteSubmission({ deviceId: 'dev-anon', id: 'x' }, { db })).ok, false);
  await db.insert('stations', { _id: 'st_c7', name: '站', url: 'https://c7.example.com/', status: 'listed' });
  assert.strictEqual((await handlers.registerClick({ kind: 'station', id: 'st_c7', deviceId: 'dev-anon' }, { db })).ok, false);
  assert.strictEqual(await db.count('submissions', {}), 0);
});

test('C09 claim stale: claimedAt 统一字段, stale 真放行, subQ 不无条件拦', async () => {
  const db = makeMemoryDb();
  // 旧死代码形状：claim 行写 claimCreatedAt、owner 卡 received 超 15 分钟
  await db.insert('submissions', { _id: 'sub_old', kind: 'station', name: '旧站', url: 'https://stale-claim.example.com', stationKey: 'stale-claim.example.com', status: 'received', createdAt: ago(3600e3), updatedAt: ago(3600e3) });
  const claimId = handlers._internals.stationClaimId('stale-claim.example.com');
  await db.insert('stations', { _id: claimId, name: '旧站', url: 'https://stale-claim.example.com', stationKey: 'stale-claim.example.com', status: 'claim', sourceSubmissionId: 'sub_old', claimCreatedAt: ago(3600e3), createdAt: ago(3600e3), updatedAt: ago(3600e3) });
  const dup = await handlers.findDuplicate(db, 'stale-claim.example.com', null, 'https://stale-claim.example.com', '');
  assert.strictEqual(dup, null, 'stale claim + stale received owner must not block, got ' + dup);
  const sub = await handlers.submitStation({ name: '新投稿站', url: 'https://stale-claim.example.com', type: 'newapi', deviceId: 'devC9', _ip: '7.7.7.1' }, deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  const claim = await db.getById('stations', claimId);
  assert.strictEqual(claim.sourceSubmissionId, sub.data.submissionId);
  assert.ok(claim.claimedAt, 'claim row must carry claimedAt');
  assert.ok(!claim.claimCreatedAt, 'legacy field name cleared on takeover');
});

test('C02 官方名硬闭环: 取不到转 needs_human, approve 无官方名拒绝, 带官方名可上架', async () => {
  const noName = makeFetch({ statusData: { system_name: '' }, homeBody: '<html><body>welcome</body></html>' });
  const rep = await verifyStation({ name: '无名站', url: 'https://noname.example.com', type: 'newapi' }, { fetchImpl: noName, skipDnsCheck: true, budgetMs: 2000 });
  assert.strictEqual(rep.verdict, 'needs_human', JSON.stringify(rep.reasons));
  assert.ok(rep.reasons.some((r) => r.includes('官方名')));
  const db = makeMemoryDb();
  const sub = await handlers.submitStation({ name: '无名站', url: 'https://noname.example.com', type: 'newapi', deviceId: 'devC2', _ip: '7.7.7.2' }, { db, fetchImpl: noName, skipDnsCheck: true });
  assert.strictEqual(sub.data.status, 'needs_human');
  const appr = await handlers.reviewQueue(admin({ action: 'approve', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }), { db });
  assert.strictEqual(appr.ok, false); assert.strictEqual(appr.error.code, 'official_name_required');
  const appr2 = await handlers.reviewQueue(admin({ action: 'approve', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: '巡查核实官方名', officialName: '核实官方名' }), { db });
  assert.strictEqual(appr2.ok, true, JSON.stringify(appr2));
  const listed = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  assert.strictEqual(listed.officialName, '核实官方名');
  assert.strictEqual(listed.registerUrl, 'https://noname.example.com/register');
  assert.strictEqual(listed.hasInvite, false);
});

test('C06/C37 注册开放进判定: OAuth-only/关闭/邀请落登录页/邀请403/500 不自动 pass', async () => {
  const base = { name: 'Demo站', url: 'https://reg.example.com', type: 'newapi', inviteUrl: 'https://reg.example.com/register?aff=1' };
  const oauth = await verifyStation(base, { fetchImpl: makeFetch({ statusData: { register_enabled: false, github_oauth: true } }), skipDnsCheck: true, budgetMs: 2000 });
  assert.strictEqual(oauth.verdict, 'needs_human', JSON.stringify(oauth.reasons));
  assert.strictEqual(oauth.registerState, 'oauth_only');
  assert.ok(oauth.reasons.some((r) => /OAuth/i.test(r)));
  const closed = await verifyStation(base, { fetchImpl: makeFetch({ statusData: { register_enabled: false, github_oauth: false } }), skipDnsCheck: true, budgetMs: 2000 });
  assert.strictEqual(closed.verdict, 'needs_human'); assert.strictEqual(closed.registerState, 'closed');
  assert.strictEqual(closed.registerEnabled, false);
  // 邀请落登录页：finalUrl /login
  const loginFetch = makeFetch({ onUrl: (u) => /\/register\?aff=1$/.test(u)
    ? Promise.resolve({ status: 200, headers: new Map(), text: async () => '<html><title>登录</title>登录</html>', url: 'https://reg.example.com/login' }) : null });
  // safeGet 以重定向终点为准；用 302 到 /login 模拟
  const redirFetch = (url) => {
    const u = String(url);
    if (/\/register\?aff=1$/.test(u)) return Promise.resolve({ status: 302, headers: new Map([['location', 'https://reg.example.com/login']]), text: async () => '' });
    return makeFetch()(u);
  };
  const loginLanding = await verifyStation(base, { fetchImpl: redirFetch, skipDnsCheck: true, budgetMs: 2000 });
  assert.strictEqual(loginLanding.verdict, 'needs_human', JSON.stringify(loginLanding.reasons));
  assert.ok(loginLanding.reasons.some((r) => r.includes('登录页')));
  for (const st of [403, 500]) {
    const rep = await verifyStation(base, { fetchImpl: makeFetch({ inviteStatus: st }), skipDnsCheck: true, budgetMs: 2000 });
    assert.strictEqual(rep.verdict, 'needs_human', 'invite HTTP ' + st + ' ' + JSON.stringify(rep.reasons));
  }
  // registerEnabled 落 stationDoc + 公开字段
  const db = makeMemoryDb();
  const sub = await handlers.submitStation({ name: 'Demo站', url: 'https://reg2.example.com', type: 'newapi', deviceId: 'devC6', _ip: '7.7.7.3' }, deps(db));
  await handlers.reviewQueue(admin({ action: 'approve', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }), { db });
  const listed = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  assert.strictEqual(listed.registerEnabled, true);
  assert.strictEqual(listed.registerState, 'open');
});

test('C18 指纹收紧: 弱指纹(notice+models)不自动 pass, 强信号全齐才 pass', async () => {
  const weak = (url) => {
    const u = String(url);
    if (u.endsWith('/api/status')) return json(404, { success: false });
    if (u.endsWith('/api/v1/settings/public')) return json(404, { code: 404 });
    if (u.endsWith('/api/notice')) return json(200, { success: true, data: '公告' });
    if (u.endsWith('/v1/models')) return json(401, { error: { message: 'unauthorized' } });
    if (u.endsWith('/api/public/site')) return json(404, {});
    return html(200, '<html><title>某站</title>欢迎</html>');
  };
  const rep = await verifyStation({ name: '某站', url: 'https://weak.example.com', type: 'newapi' }, { fetchImpl: weak, skipDnsCheck: true, budgetMs: 2000 });
  assert.strictEqual(rep.verdict, 'needs_human', JSON.stringify(rep));
  const strong = await verifyStation({ name: 'Demo站', url: 'https://strong.example.com', type: 'newapi', inviteUrl: 'https://strong.example.com/register?aff=1' },
    { fetchImpl: makeFetch(), skipDnsCheck: true, budgetMs: 2000 });
  assert.strictEqual(strong.verdict, 'pass', JSON.stringify(strong.reasons));
});

test('C08 set_official_name 按 id + CAS/status + 回写 verifyReport, url-only 拒绝', async () => {
  const db = makeMemoryDb();
  await db.insert('stations', { _id: 'st_claim8', name: 'x', url: 'https://c8.example.com/', status: 'claim', sourceSubmissionId: 'sub8' });
  await db.insert('stations', { _id: 'st_del8', name: 'x', url: 'https://c8d.example.com/', status: 'delisted' });
  await db.insert('stations', { _id: 'st_ok8', name: '投稿名', submittedName: '投稿名', url: 'https://c8ok.example.com/', status: 'listed', sourceSubmissionId: 'sub8ok' });
  await db.insert('submissions', { _id: 'sub8ok', kind: 'station', name: '投稿名', status: 'approved', listedId: 'st_ok8', verifyReport: { systemName: '' }, createdAt: now() });
  for (const id of ['st_claim8', 'st_del8']) {
    const r = await handlers.reviewQueue(admin({ action: 'set_official_name', stationId: id, officialName: '官方名', rationale: '回填' }), { db });
    assert.strictEqual(r.ok, false, id);
  }
  const urlOnly = await handlers.reviewQueue(admin({ action: 'set_official_name', url: 'https://c8ok.example.com/', officialName: '官方名', rationale: '回填' }), { db });
  assert.strictEqual(urlOnly.ok, false);
  const okR = await handlers.reviewQueue(admin({ action: 'set_official_name', submissionId: 'sub8ok', officialName: '真官方名', rationale: '回填' }), { db });
  assert.strictEqual(okR.ok, true, JSON.stringify(okR));
  assert.strictEqual((await db.getById('stations', 'st_ok8')).officialName, '真官方名');
  assert.strictEqual((await db.getById('submissions', 'sub8ok')).verifyReport.systemName, '真官方名');
});

test('C13/C14/C10 safeFetch deadline/端口白名单/skipDnsCheck 生产守卫', async () => {
  // fetchImpl 路径 DNS lookup 挂死也须 deadline
  const hangLookup = () => new Promise(() => {});
  const race = (p, ms) => Promise.race([p.then(() => 'resolved', (e) => 'rejected:' + e.message),
    new Promise((r) => setTimeout(() => r('hung'), ms))]);
  const r1 = await race(safeGet('https://hang.example.com/', { fetchImpl: makeFetch(), lookupImpl: hangLookup, timeoutMs: 200 }), 1500);
  assert.match(r1, /rejected:.*timeout/, r1);
  const r2 = await race(safeGet('https://hang2.example.com/', { skipDnsCheck: true, lookupImpl: hangLookup, timeoutMs: 200 }), 1500);
  assert.ok(r2 !== 'hung', 'skip path must have deadline: ' + r2);
  // 非 80/443 不真连接
  let called = false;
  await assert.rejects(() => safeGet('https://port.example.com:8443/', { fetchImpl: async () => { called = true; return html(200, 'x'); }, skipDnsCheck: true }),
    /port_not_allowed/);
  assert.strictEqual(called, false);
  // 生产环境 skipDnsCheck 被忽略：私网 IP 仍拒绝、fetchImpl 不被调用
  const saved = process.env.COMMUNITY_DB;
  delete process.env.COMMUNITY_DB;
  try {
    let called2 = false;
    await assert.rejects(() => safeGet('https://127.0.0.1/', { fetchImpl: async () => { called2 = true; return html(200, 'x'); }, skipDnsCheck: true }),
      /private/);
    assert.strictEqual(called2, false);
  } finally { process.env.COMMUNITY_DB = saved; }
});

test('C15 截断标记: safeGet truncated + verify 截断不自动 pass', async () => {
  const big = 'x'.repeat(5000);
  const r = await safeGet('https://big.example.com/', { fetchImpl: async () => html(200, big), skipDnsCheck: true, maxBytes: 1000 });
  assert.strictEqual(r.truncated, true);
  const rep = await verifyStation({ name: 'Demo站', url: 'https://big2.example.com', type: 'newapi' },
    { fetchImpl: makeFetch({ homeBody: '<html><title>Demo站</title>' + 'y'.repeat(400000) + '</html>' }), skipDnsCheck: true, budgetMs: 3000 });
  assert.strictEqual(rep.verdict, 'needs_human', JSON.stringify(rep.reasons));
  assert.strictEqual(rep.truncated, true);
});

test('C23 s3 后缀变体不算同域', () => {
  assert.strictEqual(sameSiteDomain('https://a.s3-us-east-1.amazonaws.com/r', 'https://b.s3-us-east-1.amazonaws.com'), false);
  assert.strictEqual(sameSiteDomain('https://a.s3.us-east-1.amazonaws.com/r', 'https://b.s3.us-east-1.amazonaws.com'), false);
  assert.strictEqual(sameSiteDomain('https://a.s3.amazonaws.com/r', 'https://b.s3.amazonaws.com'), false);
  assert.strictEqual(sameSiteDomain('https://a.s3-us-east-1.amazonaws.com/r', 'https://s3-us-east-1.amazonaws.com'), false);
  assert.strictEqual(sameSiteDomain('https://a.s3-website-us-east-1.amazonaws.com/r', 'https://b.s3-website-us-east-1.amazonaws.com'), false);
  assert.strictEqual(registrableDomain('a.s3.us-east-1.amazonaws.com'), 'a.s3.us-east-1.amazonaws.com');
  assert.strictEqual(sameSiteDomain('https://invite.example.com/r', 'https://example.com'), true);
});

test('C36 validate 控制字符/URL tab 拒绝', () => {
  assert.strictEqual(validateSubmission({ name: '好站\u0007名', url: 'https://a.example.com' }).ok, false);
  assert.strictEqual(validateSubmission({ name: '好站', url: 'https://a.example.com', remark: '备注\u0000x' }).ok, false);
  assert.strictEqual(validateSubmission({ name: '好站', url: 'https://a.exam\tple.com' }).ok, false);
  assert.strictEqual(validateSubmission({ name: '好站', url: 'https://a.example.com', inviteUrl: 'https://a.example.com/reg\nister?aff=1' }).ok, false);
  assert.strictEqual(validateSubmission({ name: '好站', url: 'https://a.example.com', remark: '长注册码 ABC123' }).ok, true);
});

test('C34 db $in 与其他条件合并 + 未知操作符拒绝', async () => {
  const { makeToWhere } = require('../lib/db');
  const fakeCmd = {
    gt: (v) => ({ op: 'gt', v, and(o) { return { op: 'and', parts: [this, o] }; } }),
    gte: (v) => ({ op: 'gte', v, and(o) { return { op: 'and', parts: [this, o] }; } }),
    lt: (v) => ({ op: 'lt', v, and(o) { return { op: 'and', parts: [this, o] }; } }),
    lte: (v) => ({ op: 'lte', v, and(o) { return { op: 'and', parts: [this, o] }; } }),
    exists: (v) => ({ op: 'exists', v, and(o) { return { op: 'and', parts: [this, o] }; } }),
    in: (v) => ({ op: 'in', v, and(o) { return { op: 'and', parts: [this, o] }; } }),
    neq: (v) => ({ op: 'neq', v, and(o) { return { op: 'and', parts: [this, o] }; } }),
    and: (arr) => ({ op: 'and', parts: arr }),
    or: (arr) => ({ op: 'or', parts: arr }),
  };
  const toWhere = makeToWhere(fakeCmd);
  const w = toWhere({ status: { $in: ['a', 'b'], $gt: 'a' } });
  assert.strictEqual(w.status.op, 'and', JSON.stringify(w));
  assert.throws(() => toWhere({ status: { $where: 'x' } }), /invalid_where/);
  const db = makeMemoryDb();
  await db.insert('stations', { _id: 's1', status: 'listed', n: 5 });
  await db.insert('stations', { _id: 's2', status: 'listed', n: 1 });
  const q = await db.query('stations', { where: { status: { $in: ['listed'] }, n: { $gt: 2 } }, limit: 10 });
  assert.deepStrictEqual(q.rows.map((r) => r._id), ['s1']);
});

test('C33 分页 tiebreak _id 二级排序 (desc 同向)', async () => {
  const db = makeMemoryDb();
  for (const id of ['a1', 'a3', 'a2']) await db.insert('stations', { _id: id, status: 'listed', updatedAt: '2026-01-01T00:00:00.000Z' });
  const q = await db.query('stations', { where: { status: 'listed' }, orderBy: ['updatedAt', 'desc'], limit: 10 });
  assert.deepStrictEqual(q.rows.map((r) => r._id), ['a3', 'a2', 'a1']);
});

test('C22 公告列表过滤进 where, total 准确不漏页', async () => {
  const db = makeMemoryDb();
  await db.insert('stations', { _id: 'st_live', name: '活站', url: 'https://live.example.com/', status: 'listed' });
  await db.insert('stations', { _id: 'st_dead', name: '死站', url: 'https://dead.example.com/', status: 'delisted' });
  for (let i = 0; i < 15; i++) {
    await db.insert('announcements', { _id: 'ann_live' + i, kind: 'station', stationId: 'st_live', stationName: '活站', title: '公告' + i, content: '内容' + i, status: 'listed', fetchedAt: ago(i * 1000) });
    await db.insert('announcements', { _id: 'ann_dead' + i, kind: 'station', stationId: 'st_dead', stationName: '死站', title: '死公告' + i, content: '内容', status: 'listed', fetchedAt: ago(i * 500) });
    await db.insert('announcements', { _id: 'ann_exp' + i, kind: 'activity', stationId: null, stationName: '活动', title: '过期活动' + i, content: '内容', status: 'listed', expiresAt: ago(1000), fetchedAt: ago(i * 400) });
  }
  const p1 = await handlers.listAnnouncements({ query: { page: '1', pageSize: '10' } }, { db });
  assert.strictEqual(p1.data.total, 15, JSON.stringify(p1.data));
  assert.strictEqual(p1.data.items.length, 10);
  const p2 = await handlers.listAnnouncements({ query: { page: '2', pageSize: '10' } }, { db });
  assert.strictEqual(p2.data.items.length, 5);
  const ids = new Set([...p1.data.items, ...p2.data.items].map((i) => i.id));
  assert.strictEqual(ids.size, 15);
});

test('C27/C31 分页不漏: delisted>500 防复活 + ann_list 分页/游标', async () => {
  const db = makeMemoryDb();
  for (let i = 0; i < 600; i++) {
    await db.insert('stations', { _id: 'del' + i, name: '下架站' + i, url: 'https://del' + i + '.example.com/', stationKey: 'del' + i + '.example.com', status: 'delisted' });
  }
  await db.insert('stations', { _id: 'del_target', name: '目标', url: 'https://target-delisted.org/', stationKey: 'target-delisted.org', status: 'delisted' });
  const dup = await handlers.findDuplicate(db, 'sub.target-delisted.org', null, 'https://sub.target-delisted.org', '');
  assert.ok(dup && dup.startsWith('delisted:'), 'delisted beyond 500 must block, got ' + dup);
  const db2 = makeMemoryDb();
  for (let i = 0; i < 150; i++) {
    await db2.insert('announcements', { _id: 'pend' + String(i).padStart(3, '0'), kind: 'station', stationId: 's', stationName: '站', title: '待审' + i, content: '内容' + i, status: 'pending_review', fetchedAt: ago((150 - i) * 1000) });
  }
  const p1 = await handlers.reviewQueue(admin({ action: 'ann_list', page: 1, pageSize: 100 }), { db: db2 });
  assert.strictEqual(p1.data.total, 150); assert.strictEqual(p1.data.items.length, 100);
  assert.ok(p1.data.nextCursor, 'cursor returned');
  const p2 = await handlers.reviewQueue(admin({ action: 'ann_list', cursor: p1.data.nextCursor, pageSize: 100 }), { db: db2 });
  assert.strictEqual(p2.data.items.length, 50);
  const ids = new Set([...p1.data.items, ...p2.data.items].map((i) => i.id));
  assert.strictEqual(ids.size, 150);
});

test('C28 mine 先过滤再分页, 旧投稿查得回, truncated 真实', async () => {
  const db = makeMemoryDb();
  const deviceHash = hmac('test-salt', 'dev:devMine137');
  await db.insert('submissions', { _id: 'mine_old', kind: 'station', name: '旧投稿', url: 'https://mine-old.example.com', status: 'pending', deviceHash, createdAt: ago(86400e3), updatedAt: ago(86400e3) });
  for (let i = 0; i < 105; i++) {
    await db.insert('submissions', { _id: 'mine_del' + i, kind: 'station', name: '已删' + i, status: 'deleted', deviceHash, createdAt: ago(i * 1000), updatedAt: ago(i * 1000) });
  }
  const mine = await handlers.submissionStatus({ deviceId: 'devMine137', mode: 'mine' }, { db });
  assert.strictEqual(mine.data.items.length, 1, JSON.stringify(mine.data));
  assert.strictEqual(mine.data.items[0].submissionId, 'mine_old');
  assert.strictEqual(mine.data.truncated, false);
  const db2 = makeMemoryDb();
  for (let i = 0; i < 105; i++) {
    await db2.insert('submissions', { _id: 'mp' + i, kind: 'station', name: '投稿' + i, status: 'pending', deviceHash, createdAt: ago(i * 1000), updatedAt: ago(i * 1000) });
  }
  const m1 = await handlers.submissionStatus({ deviceId: 'devMine137', mode: 'mine' }, { db: db2 });
  assert.strictEqual(m1.data.items.length, 100); assert.strictEqual(m1.data.truncated, true);
  const m2 = await handlers.submissionStatus({ deviceId: 'devMine137', mode: 'mine', page: 2, pageSize: 100 }, { db: db2 });
  assert.strictEqual(m2.data.items.length, 5);
});

test('C29 下架同步清理 pending 公告', async () => {
  const db = makeMemoryDb();
  await db.insert('stations', { _id: 'st_c29', name: '站', url: 'https://c29.example.com/', status: 'listed' });
  await db.insert('announcements', { _id: 'ann_p29', kind: 'station', stationId: 'st_c29', title: '待审公告', content: '内容', status: 'pending_review', fetchedAt: now() });
  await db.insert('announcements', { _id: 'ann_l29', kind: 'station', stationId: 'st_c29', title: '已上公告', content: '内容', status: 'listed', fetchedAt: now() });
  const r = await handlers.reviewQueue(admin({ action: 'delist', stationId: 'st_c29', reviewer: 'muse', rationale: '违规下架' }), { db });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.notStrictEqual((await db.getById('announcements', 'ann_p29')).status, 'pending_review');
  const pend = await handlers.reviewQueue(admin({ action: 'ann_list' }), { db });
  assert.strictEqual(pend.data.total, 0);
});

test('C30 rejected 墓碑不复活回队列', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation({ name: '被拒站', url: 'https://rej.example.com', type: 'newapi', deviceId: 'devRej', _ip: '7.7.7.4' }, deps(db));
  await handlers.reviewQueue(admin({ action: 'reject', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: '站点不合规' }), { db });
  const again = await handlers.submitStation({ name: '被拒站', url: 'https://rej.example.com', type: 'newapi', deviceId: 'devRej2', _ip: '7.7.7.5' }, deps(db));
  assert.strictEqual(again.ok, false, JSON.stringify(again));
  assert.match(again.error.code, /rejected|delisted/);
  const queue = await handlers.reviewQueue(admin({ action: 'list' }), { db });
  assert.strictEqual(queue.data.total, 0);
});

test('C32 reviews join 取最新 rationale 不缺失', async () => {
  const db = makeMemoryDb();
  await db.insert('submissions', { _id: 'sub_a32', kind: 'station', name: '甲站', status: 'rejected', createdAt: ago(9000e3) });
  await db.insert('submissions', { _id: 'sub_b32', kind: 'station', name: '乙站', status: 'rejected', createdAt: ago(8000e3) });
  for (let i = 0; i < 20; i++) {
    await db.insert('reviews', { _id: 'rev_a' + i, submissionId: 'sub_a32', action: 'reject', reviewer: 'muse', rationale: '甲原因' + i, createdAt: ago(i * 1000) });
  }
  await db.insert('reviews', { _id: 'rev_b_old', submissionId: 'sub_b32', action: 'escalate', reviewer: 'muse', rationale: '乙旧原因', createdAt: ago(7000e3) });
  await db.insert('reviews', { _id: 'rev_b_new', submissionId: 'sub_b32', action: 'reject', reviewer: 'muse', rationale: '乙最新原因', createdAt: ago(6000e3) });
  const list = await handlers.reviewQueue(admin({ action: 'list', status: 'rejected', pageSize: 2 }), { db });
  const b = list.data.items.find((i) => i.id === 'sub_b32');
  assert.strictEqual(b.rationale, '乙最新原因', JSON.stringify(list.data.items));
});

test('C35 registerClick idempotencyKey 去重 + 不刷 updatedAt + lastClickAt', async () => {
  const db = makeMemoryDb();
  const upd = ago(86400e3);
  await db.insert('stations', { _id: 'st_c35', name: '站', url: 'https://c35.example.com/', status: 'listed', registerCount: 0, updatedAt: upd, listedAt: upd });
  const r1 = await handlers.registerClick({ kind: 'station', id: 'st_c35', deviceId: 'clicker35', idempotencyKey: 'idem-key-0001', _ip: '8.8.8.1' }, { db });
  assert.strictEqual(r1.data.counted, true, JSON.stringify(r1));
  let ent = await db.getById('stations', 'st_c35');
  assert.strictEqual(ent.updatedAt, upd, 'click must not touch updatedAt');
  assert.ok(ent.lastClickAt, 'lastClickAt set');
  const r2 = await handlers.registerClick({ kind: 'station', id: 'st_c35', deviceId: 'clicker35', idempotencyKey: 'idem-key-0001', _ip: '8.8.8.1' }, { db });
  assert.strictEqual(r2.data.counted, false);
  assert.strictEqual(r2.data.registerCount, 1);
  ent = await db.getById('stations', 'st_c35');
  assert.strictEqual(ent.updatedAt, upd);
  assert.strictEqual(await db.count('register_clicks', {}), 1);
});

test('C39 auto_rejected message 清洗不漏密钥/违禁', async () => {
  const db = makeMemoryDb();
  const deviceHash = hmac('test-salt', 'dev:devC39');
  await db.insert('submissions', { _id: 'sub_c39', kind: 'station', name: '站', status: 'auto_rejected', deviceHash,
    verifyReport: { reasons: ['命中 key: AbCd1234EfGh5678IjKl'] }, createdAt: now(), updatedAt: now() });
  const r = await handlers.submissionStatus({ deviceId: 'devC39', ids: ['sub_c39'] }, { db });
  assert.ok(!JSON.stringify(r).includes('AbCd1234'), JSON.stringify(r));
});

test('C40 参数对象注入拒绝', async () => {
  const db = makeMemoryDb();
  for (const body of [
    { deviceId: 'devX', ids: [{ $ne: null }] },
    { deviceId: 'devX', ids: 'sub1' },
    { deviceId: 'devX', lookups: [{ kind: 'station', url: { $ne: '' } }] },
    { deviceId: { $ne: '' }, ids: ['x'] },
  ]) {
    const r = await handlers.submissionStatus(body, { db });
    assert.strictEqual(r.ok, false, JSON.stringify(body));
  }
  const rq = await handlers.reviewQueue(admin({ action: 'approve', submissionId: { $ne: null }, reviewer: 'muse', rationale: 'ok' }), { db });
  assert.strictEqual(rq.ok, false);
  const ck = await handlers.registerClick({ kind: 'station', id: { $ne: null }, deviceId: 'd1' }, { db });
  assert.strictEqual(ck.ok, false);
});

test('C24 留痕意图先行: 留痕失败可补写, 重试不被状态机拒', async () => {
  const inner = makeMemoryDb();
  let failOnce = true;
  const db = Object.assign({}, inner, {
    updateWhere: async (coll, where, patch) => {
      if (coll === 'reviews' && failOnce) { failOnce = false; throw new Error('audit_write_failed'); }
      return inner.updateWhere(coll, where, patch);
    },
  });
  const sub = await handlers.submitStation({ name: '留痕站', url: 'https://audit.example.com', type: 'newapi', deviceId: 'devC24', _ip: '7.7.7.6' }, deps(db));
  let first;
  try {
    first = await handlers.reviewQueue(admin({ action: 'reject', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: '不合规拒绝' }), { db });
  } catch (e) { first = { ok: false, error: { code: 'threw' } }; }
  assert.strictEqual(first.ok, false, 'audit failure must surface, not fake success');
  const retry = await handlers.reviewQueue(admin({ action: 'reject', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: '不合规拒绝' }), { db });
  assert.strictEqual(retry.ok, true, JSON.stringify(retry));
  assert.strictEqual((await inner.getById('submissions', sub.data.submissionId)).status, 'rejected');
  const revs = await inner.query('reviews', { where: { submissionId: sub.data.submissionId, action: 'reject' }, limit: 10 });
  assert.strictEqual(revs.rows.length, 1);
  assert.strictEqual(revs.rows[0].rationale, '不合规拒绝');
});

test('C25 活动槽位接管清残留 + 留痕 detId 不撞旧行', async () => {
  const db = makeMemoryDb();
  const deviceHash = hmac('test-salt', 'dev:devC25');
  const { activityKey, titleKey } = require('../lib/util');
  const url = 'https://promo-c25.example.com/invite?aff=old';
  const aKey = activityKey(url, '');
  const slotId = require('../lib/handlers')._internals.activitySlotId(deviceHash, aKey, 0);
  await db.insert('submissions', { _id: slotId, kind: 'activity', title: '旧活动', description: '旧说明足够长', url,
    activityKey: aKey, titleKey: titleKey('旧活动'), status: 'deleted', deviceHash, ipHash: '',
    reviewReason: '旧拒绝原因残留', deletedAt: ago(1000), deletedByType: 'owner', listedId: 'act_old',
    verifyReport: { verdict: 'pass' }, createdAt: ago(86400e3), updatedAt: ago(1000) });
  await db.insert('reviews', { _id: 'rev_approve:' + slotId, submissionId: slotId, action: 'approve', reviewer: 'muse', rationale: '旧通过留痕', createdAt: ago(86400e3) });
  const sub = await handlers.submitStation({ kind: 'activity', title: '旧活动', description: '新说明足够长邀请注册', url: 'https://promo-c25.example.com/invite?aff=new', deviceId: 'devC25', _ip: '7.7.7.7' }, deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  const row = await db.getById('submissions', sub.data.submissionId);
  assert.ok(!row.reviewReason, 'stale reviewReason cleared: ' + row.reviewReason);
  assert.ok(!row.deletedAt, 'stale deletedAt cleared');
  const appr = await handlers.reviewQueue(admin({ action: 'approve', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: '新通过留痕' }), { db });
  assert.strictEqual(appr.ok, true, JSON.stringify(appr));
  const revs = await db.query('reviews', { where: { submissionId: sub.data.submissionId, action: 'approve' }, limit: 10 });
  assert.ok(revs.rows.some((r) => r.rationale === '新通过留痕'), 'new audit row must exist: ' + JSON.stringify(revs.rows));
});

test('C26 claim approved 崩溃卡死超时回收', async () => {
  const db = makeMemoryDb();
  const deviceHash = hmac('test-salt', 'dev:devC26');
  await db.insert('submissions', { _id: 'sub_c26', kind: 'station', name: '卡死站', url: 'https://stuck.example.com', stationKey: 'stuck.example.com',
    status: 'approved', listedId: 'st_c26', deviceHash, verifyReport: { systemName: '卡死站', checkedAt: now() },
    createdAt: ago(3600e3), updatedAt: ago(3600e3) });
  await db.insert('stations', { _id: 'st_c26', name: '卡死站', url: 'https://stuck.example.com', stationKey: 'stuck.example.com', status: 'claim', sourceSubmissionId: 'sub_c26', claimedAt: ago(3600e3), updatedAt: ago(3600e3) });
  const r = await handlers.submissionStatus({ deviceId: 'devC26', ids: ['sub_c26'] }, { db });
  assert.strictEqual(r.data.items[0].status, 'needs_human', JSON.stringify(r.data));
  assert.strictEqual((await db.getById('submissions', 'sub_c26')).status, 'needs_human');
  const appr = await handlers.reviewQueue(admin({ action: 'approve', submissionId: 'sub_c26', reviewer: 'muse', rationale: '回收后重新通过' }), { db });
  assert.strictEqual(appr.ok, true, JSON.stringify(appr));
  assert.strictEqual((await db.getById('stations', 'st_c26')).status, 'listed');
});

test('C17 全局限频分桶: 全局满不误伤已验证流量', async () => {
  const db = makeMemoryDb();
  for (let i = 0; i < 200; i++) {
    await db.insert('submissions', { _id: 'seed17_' + i, kind: 'station', name: '种子' + i, status: 'pending',
      ipHash: 'ip' + i, deviceHash: 'dev' + i, createdAt: ago(60000 - i * 10), updatedAt: now() });
  }
  const fresh = await handlers.submitStation({ name: '新站甲', url: 'https://fresh17.example.com', type: 'newapi', deviceId: 'devFresh17', _ip: '7.7.8.1' }, deps(db));
  assert.strictEqual(fresh.ok, false); assert.strictEqual(fresh.error.code, 'rate_limited_global');
  // 已验证设备（有已上架投稿）走预留桶
  const vHash = hmac('test-salt', 'dev:devVerified17');
  await db.insert('submissions', { _id: 'seed17_verified', kind: 'station', name: '已上架站', status: 'approved', deviceHash: vHash, ipHash: '', createdAt: ago(86400e3), updatedAt: ago(86400e3) });
  const verified = await handlers.submitStation({ name: '新站乙', url: 'https://verified17.example.com', type: 'newapi', deviceId: 'devVerified17', _ip: '7.7.8.2' }, deps(db));
  assert.strictEqual(verified.ok, true, JSON.stringify(verified));
});

test('C12 reviewQueue 限频落 DB', async () => {
  const db = makeMemoryDb();
  let last;
  for (let i = 0; i < 12; i++) {
    last = await handlers.reviewQueue({ action: 'list', adminToken: 'wrong', _ip: '9.9.9.77' }, { db });
  }
  assert.strictEqual(last.error.code, 'rate_limited', JSON.stringify(last));
  const buckets = await db.query('ops_state', { where: {}, limit: 10 });
  assert.ok(buckets.rows.length >= 1, 'rate bucket persisted in DB');
});

test('C38 submissionStatus 批量查询: 100 ids 查询数合理', async () => {
  const inner = makeMemoryDb();
  const deviceHash = hmac('test-salt', 'dev:devC38');
  const ids = [];
  for (let i = 0; i < 100; i++) {
    const id = 'sub38_' + i; ids.push(id);
    await inner.insert('submissions', { _id: id, kind: 'station', name: '站' + i, url: 'https://s38-' + i + '.example.com',
      status: 'approved', listedId: 'st38_' + i, deviceHash, createdAt: now(), updatedAt: now() });
    await inner.insert('stations', { _id: 'st38_' + i, name: '站' + i, url: 'https://s38-' + i + '.example.com/', status: 'listed', registerCount: i, sourceSubmissionId: id });
  }
  let queries = 0;
  const db = Object.assign({}, inner, {
    query: (...a) => { queries++; return inner.query(...a); },
    getById: (...a) => { queries++; return inner.getById(...a); },
    count: (...a) => { queries++; return inner.count(...a); },
  });
  const r = await handlers.submissionStatus({ deviceId: 'devC38', ids }, { db });
  assert.strictEqual(r.data.items.length, 100);
  assert.ok(queries <= 8, 'queries=' + queries + ' (was ~300 serial)');
});

test('C42 fetch 并发互删: 实例锁 + 只删本轮确认过期行', async () => {
  const db = makeMemoryDb();
  await db.insert('stations', { _id: 'st_c42', name: 'Demo站', officialName: 'Demo站', url: 'https://c42.example.com/', type: 'newapi', status: 'listed' });
  await db.insert('announcements', { _id: 'ann_old42', kind: 'station', stationId: 'st_c42', title: '旧公告', content: '旧内容', status: 'listed', dedupeKey: 'old-key', fetchedAt: ago(86400e3), lastSeenAt: ago(86400e3) });
  let touched = false;
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.endsWith('/api/notice')) {
      if (!touched) { touched = true; await db.update('announcements', 'ann_old42', { lastSeenAt: now() }); }
      await new Promise((r) => setTimeout(r, 30));
      return json(200, { success: true, data: '新公告内容' });
    }
    return makeFetch()(u);
  };
  const d = { db, fetchImpl, skipDnsCheck: true };
  const [a, b] = await Promise.all([
    handlers.fetchAnnouncements(admin({ force: true }), d),
    handlers.fetchAnnouncements(admin({ force: true }), d),
  ]);
  const skipped = [a, b].filter((r) => r.data && r.data.skipped);
  assert.strictEqual(skipped.length, 1, JSON.stringify([a.data, b.data]));
  // 本轮快照后被别的实例刷新过的行不删
  assert.ok(await db.getById('announcements', 'ann_old42'), 'row refreshed mid-sweep must survive');
  const locks = await db.query('ops_state', { where: {}, limit: 10 });
  assert.ok(locks.rows.length >= 1, 'fetch lock persisted in DB');
});

test('C41 配置上限钳制', () => {
  const config = require('../lib/config');
  assert.strictEqual(typeof config.intClamped, 'function');
  process.env.COMMUNITY_TEST_CLAMP = '999999999';
  try {
    assert.strictEqual(config.intClamped('COMMUNITY_TEST_CLAMP', 5, 100), 100);
  } finally { delete process.env.COMMUNITY_TEST_CLAMP; }
});

test('C19 cloudbaserc 全部函数超时 60s', () => {
  const rc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'cloudbaserc.json'), 'utf8'));
  assert.strictEqual(rc.functions.length, 11); // Phase2 新增 submitStationPack/listStationPacks
  for (const f of rc.functions) assert.strictEqual(f.timeout, 60, f.name);
});

test('C46 .env.example 覆盖 config 全部变量', () => {
  const cfg = fs.readFileSync(path.join(__dirname, '..', 'lib', 'config.js'), 'utf8');
  const env = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8');
  const vars = [...new Set([...cfg.matchAll(/COMMUNITY_[A-Z0-9_]+/g)].map((m) => m[0]))];
  for (const v of vars) assert.ok(env.includes(v + '='), '.env.example missing ' + v);
});

test('C43 deploy-zips 生成脚本存在且 package.json 挂载', () => {
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'scripts', 'make-deploy-zips.js')));
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.ok(pkg.scripts['deploy-zips']);
  assert.ok(pkg.scripts.test.includes('fix137-c'));
});

test('INT10 ops_state 未建时 reviewQueue 限频降级进程内桶不阻断审核', async () => {
  const inner = makeMemoryDb();
  // 模拟集合未建：所有 ops_state 访问抛错，其余集合正常
  const db = new Proxy(inner, {
    get(t, prop) {
      const v = t[prop];
      if (typeof v !== 'function') return v;
      return function (...args) {
        if (args[0] === 'ops_state') throw new Error('collection ops_state not exist');
        return v.apply(t, args);
      };
    },
  });
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  try {
    const good = await handlers.reviewQueue(admin({ action: 'list', _ip: '9.9.9.201' }), { db });
    assert.strictEqual(good.ok, true, 'ops_state缺失不得阻断审核: ' + JSON.stringify(good));
    let last;
    for (let i = 0; i < 12; i++) {
      last = await handlers.reviewQueue({ action: 'list', adminToken: 'wrong', _ip: '9.9.9.202' }, { db });
    }
    assert.strictEqual(last.error.code, 'rate_limited', '降级桶仍限频防爆破: ' + JSON.stringify(last));
  } finally { console.warn = origWarn; }
  assert.ok(warns.some((w) => /ops_state/.test(w)), '降级须 diag 告警');
});
