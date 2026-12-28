'use strict';
// Local smoke tests: in-memory DB + stubbed outbound fetch. No network, no
// CloudBase. Run: npm test
process.env.COMMUNITY_DB = 'memory';
process.env.COMMUNITY_ADMIN_TOKEN = 'test-admin-token';
process.env.COMMUNITY_HUMAN_TOKEN = 'test-human-token';
process.env.COMMUNITY_IP_SALT = 'test-salt';
process.env.COMMUNITY_AUTO_APPROVE = 'false'; // manual-review flow; auto path in auto-approve.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { makeMemoryDb } = require('../lib/db');
const handlers = require('../lib/handlers');
const { validateSubmission, validateActivitySubmission } = require('../lib/validate');
const { sameSiteDomain } = require('../lib/util');
const { isPrivateIp } = require('../lib/safeFetch');

// Stub station: New API fingerprints + notice + models(401)
function stubFetch(url) {
  const u = String(url);
  const json = (status, obj) => Promise.resolve({
    status, headers: new Map(), text: async () => JSON.stringify(obj),
  });
  if (u.endsWith('/api/status')) return json(200, { success: true, data: { system_name: 'Demo站', register_enabled: true, email_verification: true, github_oauth: true, turnstile_check: false, version: 'v0.9.0', quota_per_unit: 500000, display_in_currency: true } });
  if (u.endsWith('/api/notice')) return json(200, { success: true, data: '今晚维护一小时' });
  if (u.endsWith('/v1/models')) return json(401, { error: { message: 'unauthorized' } });
  if (u.endsWith('/api/v1/settings/public')) return json(404, { code: 404, message: 'not found' });
  return Promise.resolve({ status: 200, headers: new Map(), text: async () => '<html><title>Demo</title>欢迎使用</html>' });
}
const deps = (db) => ({ db, fetchImpl: stubFetch, skipDnsCheck: true });
// Manual announcement sweep now requires the admin token; force skips cooldown.
const fetchForce = (db) => handlers.fetchAnnouncements({ adminToken: 'test-admin-token', force: true }, deps(db));

test('validate: secret fields rejected, inviteUrl rules', () => {
  assert.strictEqual(validateSubmission({ name: 'x站', url: 'https://a.example.com', apiKey: 'sk-1' }).ok, false);
  assert.strictEqual(validateSubmission({ name: 'x站', url: 'http://a.example.com' }).ok, false);
  assert.strictEqual(validateSubmission({ name: 'x站', url: 'https://a.example.com', inviteUrl: 'https://a.example.com/register?aff=abc' }).ok, true);
  assert.strictEqual(validateSubmission({ name: 'x站', url: 'https://a.example.com', inviteUrl: 'https://a.example.com/?token=zzz' }).ok, false);
  assert.strictEqual(sameSiteDomain('https://invite.example.com/r?aff=1', 'https://example.com'), true);
  assert.strictEqual(sameSiteDomain('https://example.com.evil.com/r', 'https://example.com'), false);
  assert.strictEqual(sameSiteDomain('https://foo.com.cn/r', 'https://bar.com.cn'), false);
  assert.strictEqual(isPrivateIp('169.254.169.254'), true);
  assert.strictEqual(isPrivateIp('8.8.8.8'), false);
});

test('submit -> review approve -> list (with inviteUrl) -> announcements', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: 'Demo站', url: 'https://demo.example.com', type: 'newapi', stationKind: 'paid', inviteUrl: 'https://demo.example.com/register?aff=u1', deviceId: 'dev1', _ip: '1.2.3.4' },
    deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  assert.strictEqual(sub.data.status, 'pending');
  // duplicate submission blocked
  const dup = await handlers.submitStation(
    { name: 'Demo站2', url: 'https://www.demo.example.com/', type: 'newapi', deviceId: 'dev2', _ip: '5.6.7.8' }, deps(db));
  assert.strictEqual(dup.ok, false);
  assert.strictEqual(dup.error.code, 'duplicate_station');
  // review list + approve as Muse
  const list = await handlers.reviewQueue({ action: 'list', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(list.data.total, 1);
  assert.strictEqual(list.data.items[0].inviteDomainMatch, true);
  const noAuth = await handlers.reviewQueue({ action: 'list', adminToken: 'wrong' }, { db });
  assert.strictEqual(noAuth.ok, false);
  const appr = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: '验站全过' }, { db });
  assert.strictEqual(appr.ok, true, JSON.stringify(appr));
  const stations = await handlers.listStations({ page: 1, pageSize: 10 }, { db });
  assert.strictEqual(stations.data.total, 1);
  assert.strictEqual(stations.data.items[0].inviteUrl, 'https://demo.example.com/register?aff=u1');
  assert.strictEqual(stations.data.items[0].type, 'newapi');
  assert.strictEqual(stations.data.items[0].stationKind, 'paid');
  // since filter excludes old
  const inc = await handlers.listStations({ query: { since: new Date(Date.now() + 60000).toISOString() } }, { db });
  assert.strictEqual(inc.data.total, 0);
  // announcements fetch + dedupe on second run
  const f1 = await fetchForce(db);
  assert.strictEqual(f1.data.inserted, 1, JSON.stringify(f1));
  const f2 = await fetchForce(db);
  assert.strictEqual(f2.data.inserted, 0);
  // fetched notice is pending_review, not public until patrol approves
  assert.strictEqual((await handlers.listAnnouncements({ query: {} }, { db })).data.total, 0);
  const pend = await handlers.reviewQueue({ action: 'ann_list', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(pend.data.total, 1);
  await handlers.reviewQueue({ action: 'ann_approve', announcementId: pend.data.items[0].id, rationale: '短公告', adminToken: 'test-admin-token' }, { db });
  const anns = await handlers.listAnnouncements({ query: {} }, { db });
  assert.strictEqual(anns.data.total, 1);
  assert.match(anns.data.items[0].content, /维护/);
  assert.strictEqual(anns.data.items[0].kind, 'station');
  // audit trail exists
  assert.strictEqual(await db.count('reviews', {}), 2);
});

test('invite domain mismatch -> needs_human, Muse cannot approve, human can', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: 'Other站', url: 'https://other.example.com', type: 'newapi', inviteUrl: 'https://phish.example.net/register?aff=x', deviceId: 'dev9', _ip: '9.9.9.9' },
    deps(db));
  assert.strictEqual(sub.data.status, 'needs_human', JSON.stringify(sub));
  const byMuse = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: '看起来没问题' }, { db });
  assert.strictEqual(byMuse.ok, false);
  assert.strictEqual(byMuse.error.code, 'invite_domain_mismatch_human_only');
  const byHuman = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'human', humanToken: 'test-human-token', rationale: '哥哥人工确认该站邀请走姐妹域' }, { db });
  assert.strictEqual(byHuman.ok, true, JSON.stringify(byHuman));
});

test('rate limit: 4th submission in an hour from same IP blocked', async () => {
  const db = makeMemoryDb();
  for (let i = 0; i < 3; i++) {
    const r = await handlers.submitStation(
      { name: 'S' + i + '站', url: 'https://s' + i + '.example.com', type: 'unknown', deviceId: 'd' + i, _ip: '3.3.3.3' }, deps(db));
    assert.strictEqual(r.ok, true, JSON.stringify(r));
  }
  const r4 = await handlers.submitStation(
    { name: 'S4站', url: 'https://s4.example.com', type: 'unknown', deviceId: 'd4', _ip: '3.3.3.3' }, deps(db));
  assert.strictEqual(r4.ok, false);
  assert.strictEqual(r4.error.code, 'rate_limited');
});

test('activity share: submit -> Muse approve -> list -> expired auto-delist', async () => {
  const db = makeMemoryDb();
  const exp = new Date(Date.now() + 7 * 86400e3).toISOString();
  const sub = await handlers.submitStation(
    { kind: 'activity', title: '支付宝API活动', description: '邀请注册得额度，演示', url: 'https://promo.example.com/invite?aff=u1', category: 'welfare', expiresAt: exp, deviceId: 'devA', _ip: '2.2.2.2' },
    deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  assert.strictEqual(sub.data.status, 'pending');
  assert.strictEqual(sub.data.kind, 'activity');
  // same activity may be shared by another user with their own link
  const dup = await handlers.submitStation(
    { kind: 'activity', title: '同活动', description: '另一位用户分享同一活动', url: 'https://promo.example.com/invite?aff=u2', category: 'activity', expiresAt: exp, deviceId: 'devB', _ip: '2.2.2.3' },
    deps(db));
  assert.strictEqual(dup.ok, true, JSON.stringify(dup));
  // identical link from another user is also allowed (users pick a link)
  const dup2 = await handlers.submitStation(
    { kind: 'activity', title: '同活动同链接', description: '相同活动相同链接也可发', url: 'https://promo.example.com/invite?aff=u1', category: 'activity', expiresAt: exp, deviceId: 'devB2', _ip: '2.2.2.4' },
    deps(db));
  assert.strictEqual(dup2.ok, true, JSON.stringify(dup2));
  // review list carries activity fields, Muse approves
  const list = await handlers.reviewQueue({ action: 'list', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(list.data.items[0].kind, 'activity');
  assert.strictEqual(list.data.items[0].category, 'welfare');
  const appr = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: '链接存活域名正常' }, { db });
  assert.strictEqual(appr.ok, true, JSON.stringify(appr));
  const acts = await handlers.listActivities({ query: {} }, { db });
  assert.strictEqual(acts.data.total, 1);
  // approved activity also appears in announcement feed as kind=activity
  const actAnns = await handlers.listAnnouncements({ query: { kind: 'activity' } }, { db });
  assert.strictEqual(actAnns.data.total, 1);
  assert.strictEqual(actAnns.data.items[0].kind, 'activity');
  assert.strictEqual(acts.data.items[0].title, '支付宝API活动');
  const byCat = await handlers.listActivities({ query: { category: 'activity' } }, { db });
  assert.strictEqual(byCat.data.total, 0);
  // expired activity auto-delists (filter), no cron
  await db.insert('activities', { title: '过期活动', description: '已过期', url: 'https://old.example.com/', category: 'activity', expiresAt: new Date(Date.now() - 1000).toISOString(), status: 'listed', listedAt: exp, updatedAt: exp });
  const after = await handlers.listActivities({ query: {} }, { db });
  assert.strictEqual(after.data.total, 1);
  // delist by activityId
  const del = await handlers.reviewQueue(
    { action: 'delist', adminToken: 'test-admin-token', activityId: acts.data.items[0].id, rationale: '活动结束' }, { db });
  assert.strictEqual(del.ok, true);
  assert.strictEqual((await handlers.listActivities({ query: {} }, { db })).data.total, 0);
});

test('activity validate/verify: past expiry, secret param, phishing keyword, shortener', async () => {
  const { validateActivitySubmission } = require('../lib/validate');
  const base = { title: '某活动', description: '邀请注册得额度', url: 'https://promo.example.com/i?aff=1', category: 'activity', expiresAt: new Date(Date.now() + 86400e3).toISOString() };
  assert.strictEqual(validateActivitySubmission(base).ok, true);
  assert.strictEqual(validateActivitySubmission({ ...base, expiresAt: new Date(Date.now() - 1000).toISOString() }).ok, false);
  assert.strictEqual(validateActivitySubmission({ ...base, url: 'https://promo.example.com/i?token=zzz' }).ok, false);
  assert.strictEqual(validateActivitySubmission({ ...base, category: 'ad' }).value.category, 'activity'); // category UI removed, defaults
  const db = makeMemoryDb();
  const phish = await handlers.submitStation(
    { kind: 'activity', title: '刷单返利活动', description: '稳赚不赔快来', url: 'https://scam.example.com/', category: 'welfare', expiresAt: base.expiresAt, deviceId: 'devP', _ip: '4.4.4.4' },
    deps(db));
  assert.strictEqual(phish.data.status, 'needs_human', JSON.stringify(phish)); // ad/phishing -> human, never auto-list/reject
  const short = await handlers.submitStation(
    { kind: 'activity', title: '短链活动', description: '邀请注册得额度', url: 'https://bit.ly/abc123', category: 'activity', expiresAt: base.expiresAt, deviceId: 'devS', _ip: '4.4.4.5' },
    deps(db));
  assert.strictEqual(short.data.status, 'needs_human', JSON.stringify(short));
});

test('activity inviteCode: code-only needs human, neither rejected, same code allowed', async () => {
  const { validateActivitySubmission } = require('../lib/validate');
  const exp = new Date(Date.now() + 7 * 86400e3).toISOString();
  const base = { title: '支付宝API活动', description: '邀请注册得额度', category: 'welfare', expiresAt: exp };
  assert.strictEqual(validateActivitySubmission({ ...base, inviteCode: 'ALIPAY2026' }).ok, true);
  assert.strictEqual(validateActivitySubmission({ ...base }).ok, false);
  assert.strictEqual(validateActivitySubmission({ ...base, inviteCode: 'x!' }).ok, false);
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { kind: 'activity', ...base, inviteCode: 'ALIPAY2026', deviceId: 'devC', _ip: '5.5.5.5' }, deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  assert.strictEqual(sub.data.status, 'needs_human');
  const dup = await handlers.submitStation(
    { kind: 'activity', ...base, title: '同码活动', inviteCode: 'ALIPAY2026', deviceId: 'devD', _ip: '5.5.5.6' }, deps(db));
  assert.strictEqual(dup.ok, true, JSON.stringify(dup)); // same activity/code, another user: allowed
  const list = await handlers.reviewQueue({ action: 'list', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(list.data.items[0].inviteCode, 'ALIPAY2026');
  const appr = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'human', humanToken: 'test-human-token', rationale: '码活动人工确认' }, { db });
  assert.strictEqual(appr.ok, true, JSON.stringify(appr));
  const acts = await handlers.listActivities({ query: {} }, { db });
  assert.strictEqual(acts.data.items[0].inviteCode, 'ALIPAY2026');
  assert.strictEqual(acts.data.items[0].url, '');
});

test('aff suffix verbatim + long invite code never truncated', async () => {
  // Five real-world shapes (domains/values synthetic, same lengths):
  const links = [
    'https://a.example.top/register?aff=7WBBV5Q3HQNX',
    'https://b.example.com/register?aff=LRRR4B5RV57C',
    'https://c.example.one/register?aff=6TR749ZJF4WW',
    'https://d.example.com/register?aff=C3SECUX3C2GM',
    'https://e.example.org/register?aff=6NPn',
  ];
  for (const inviteUrl of links) {
    const v = validateSubmission({ name: '某站', url: inviteUrl.split('/register')[0], inviteUrl });
    assert.strictEqual(v.ok, true, JSON.stringify(v));
    assert.strictEqual(v.value.inviteUrl, inviteUrl); // byte-for-byte
  }
  const exp = new Date(Date.now() + 86400e3).toISOString();
  for (const url of links) {
    const v = validateActivitySubmission({ title: '活动标题', description: '邀请注册得额度', url, expiresAt: exp });
    assert.strictEqual(v.ok, true, JSON.stringify(v));
    assert.strictEqual(v.value.url, url);
  }
  // Very long invite code (604 chars) kept whole; overlong rejected, not clamped
  const longCode = 'Ab3-' + 'xY9._~'.repeat(100);
  const v = validateActivitySubmission({ title: '活动标题', description: '邀请注册得额度', inviteCode: longCode, expiresAt: exp });
  assert.strictEqual(v.ok, true, JSON.stringify(v));
  assert.strictEqual(v.value.inviteCode, longCode);
  assert.strictEqual(validateActivitySubmission({ title: '活动标题', description: '邀请注册得额度', inviteCode: 'A'.repeat(1100), expiresAt: exp }).ok, false);
  // Full chain: submit station with aff link -> approve -> list verbatim
  const db = makeMemoryDb();
  const inviteUrl = links[0];
  const sub = await handlers.submitStation(
    { name: 'Aff站', url: 'https://a.example.top', type: 'newapi', inviteUrl, deviceId: 'devAff', _ip: '3.3.3.3' }, deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  const stations = await handlers.listStations({ page: 1, pageSize: 10 }, { db });
  assert.strictEqual(stations.data.items[0].inviteUrl, inviteUrl);
});

test('remark long registration code passthrough verbatim', async () => {
  const remark = '注册码：' + 'Rg7-'.repeat(150) + 'END'; // 603+ chars, separate from invite code
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: 'Remark站', url: 'https://r.example.com', type: 'newapi', inviteUrl: 'https://r.example.com/register?aff=ABC123', remark, deviceId: 'devR', _ip: '4.4.4.4' }, deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  const list = await handlers.reviewQueue({ action: 'list', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(list.data.items[0].remark, remark);
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  const stations = await handlers.listStations({ page: 1, pageSize: 10 }, { db });
  assert.strictEqual(stations.data.items[0].remark, remark);
  const exp = new Date(Date.now() + 86400e3).toISOString();
  const v = validateActivitySubmission({ title: '活动标题', description: '邀请注册得额度', url: 'https://p.example.com/register?aff=XYZ9', remark, expiresAt: exp });
  assert.strictEqual(v.ok, true); assert.strictEqual(v.value.remark, remark);
  assert.strictEqual(validateActivitySubmission({ title: '活动标题', description: '邀请注册得额度', url: 'https://p.example.com/', remark: 'x'.repeat(2100), expiresAt: exp }).ok, false);
});

test('P0/P1: CORS preflight + remark secret scan + auth/access_token params', async () => {
  const { parseEvent, ok, preflight } = require('../lib/httpEvent');
  const req = parseEvent({ httpMethod: 'OPTIONS', headers: { origin: 'https://x' }, queryStringParameters: {}, body: '' });
  const pf = preflight(req);
  assert.strictEqual(pf.statusCode, 204);
  assert.strictEqual(pf.headers['access-control-allow-origin'], '*');
  const r = ok(parseEvent({ httpMethod: 'GET', headers: {}, queryStringParameters: {}, body: '' }), {});
  assert.strictEqual(r.headers['access-control-allow-origin'], '*');
  assert.strictEqual(validateSubmission({ name: 'x站', url: 'https://a.example.com', remark: 'sk-' + 'A'.repeat(24) }).ok, false);
  assert.strictEqual(validateSubmission({ name: 'x站', url: 'https://a.example.com', inviteUrl: 'https://a.example.com/r?auth=s3cret' }).ok, false);
  assert.strictEqual(validateSubmission({ name: 'x站', url: 'https://a.example.com', inviteUrl: 'https://a.example.com/r#access_token=s3cret' }).ok, false);
  const exp = new Date(Date.now() + 86400e3).toISOString();
  assert.strictEqual(validateActivitySubmission({ title: '活动标题', description: '邀请注册得额度', url: 'https://p.example.com/?aff=1', remark: 'Bearer ' + 'B'.repeat(24), expiresAt: exp }).ok, false);
  // long registration code in remark still passes whole
  assert.strictEqual(validateSubmission({ name: 'x站', url: 'https://a.example.com', remark: '注册码：' + 'Rg7-'.repeat(100) }).ok, true);
  // undeclared kind stays unknown, never charity
  assert.strictEqual(validateSubmission({ name: 'x站', url: 'https://a.example.com' }).value.stationKind, 'unknown');
});

test('P1: review state machine, delist revive blocked, submissionStatus', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: 'Demo站', url: 'https://demo.example.com/sub', type: 'newapi', deviceId: 'devSM', _ip: '1.1.1.1' }, deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  const appr = () => handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  assert.strictEqual((await appr()).ok, true);
  assert.strictEqual((await appr()).ok, false); // no double approve / double listing
  assert.strictEqual((await handlers.listStations({ query: {} }, { db })).data.total, 1);
  const rej = await handlers.reviewQueue({ action: 'reject', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'no' }, { db });
  assert.strictEqual(rej.ok, false); // reject after approve must delist instead
  let st = await handlers.submissionStatus({ deviceId: 'devSM', ids: [sub.data.submissionId] }, { db });
  assert.strictEqual(st.data.items[0].status, 'listed');
  st = await handlers.submissionStatus({ deviceId: 'someone-else', ids: [sub.data.submissionId] }, { db });
  assert.strictEqual(st.data.items.length, 0); // foreign device sees nothing
  const listed = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  assert.ok(listed.url.includes('/sub'));
  assert.strictEqual((await handlers.reviewQueue({ action: 'delist', adminToken: 'test-admin-token', stationId: listed.id, rationale: '下架' }, { db })).ok, true);
  assert.strictEqual((await handlers.reviewQueue({ action: 'delist', adminToken: 'test-admin-token', stationId: listed.id, rationale: '再下' }, { db })).ok, false);
  st = await handlers.submissionStatus({ deviceId: 'devSM', ids: [sub.data.submissionId] }, { db });
  assert.strictEqual(st.data.items[0].status, 'delisted');
  const revive = await handlers.submitStation(
    { name: 'Demo站', url: 'https://demo.example.com/sub', type: 'newapi', deviceId: 'devSM2', _ip: '1.1.1.2' }, deps(db));
  assert.strictEqual(revive.ok, false);
  assert.strictEqual(revive.error.code, 'duplicate_station_delisted');
});

test('P1: parallel submissions cannot bypass hourly rate limit', async () => {
  const db = makeMemoryDb();
  const rs = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => handlers.submitStation(
    { name: 'P' + i + '站', url: 'https://p' + i + '.example.com', type: 'unknown', deviceId: 'pd' + i, _ip: '3.3.3.3' }, deps(db))));
  assert.strictEqual(rs.filter((r) => r.ok).length, 3, JSON.stringify(rs));
  assert.strictEqual(await db.count('submissions', {}), 3); // over-limit rows removed themselves
});

test('P1: announcement rotation covers >batch, stale/expired cleanup', async () => {
  const db = makeMemoryDb();
  for (let i = 0; i < 60; i++) {
    await db.insert('stations', { name: '站' + i, url: 'https://a' + i + '.example.com', type: 'newapi', status: 'listed', updatedAt: new Date(Date.now() + i * 1000).toISOString() });
  }
  await fetchForce(db);
  await fetchForce(db);
  const rows = (await db.query('stations', { where: { status: 'listed' }, limit: 100 })).rows;
  assert.strictEqual(rows.filter((r) => r.lastAnnounceFetchAt).length, 60);
  // stale announcement from a previous version is removed on next fetch
  const st0 = rows[0];
  await db.insert('announcements', { kind: 'station', stationId: st0._id, stationName: st0.name, title: '旧公告', content: '已撤下', dedupeKey: 'stale-key', fetchedAt: new Date().toISOString(), status: 'listed' });
  await db.update('stations', st0._id, { lastAnnounceFetchAt: '2000-01-01T00:00:00.000Z' });
  const f = await fetchForce(db);
  assert.ok(f.data.removedStale >= 1, JSON.stringify(f.data));
  assert.strictEqual((await db.query('announcements', { where: { dedupeKey: 'stale-key' }, limit: 1 })).rows.length, 0);
  // expired activity announcement cleaned + never listed
  await db.insert('announcements', { kind: 'activity', stationId: null, activityId: 'gone', stationName: '活动分享', title: '过期活动', content: 'x', dedupeKey: 'activity:gone', expiresAt: new Date(Date.now() - 1000).toISOString(), fetchedAt: new Date().toISOString(), status: 'listed' });
  const anns = await handlers.listAnnouncements({ query: { kind: 'activity' } }, { db });
  assert.strictEqual(anns.data.items.filter((a) => a.title === '过期活动').length, 0);
  const f2 = await fetchForce(db);
  assert.ok(f2.data.removedExpired >= 1);
});

test('profanity: swearing + homophone/pinyin/split variants blocked, clean passes', async () => {
  const exp = new Date(Date.now() + 86400e3).toISOString();
  const act = (title, description, remark) => validateActivitySubmission(
    { title, description: description || '邀请注册得额度', url: 'https://p.example.com/register?aff=1', remark: remark || '', expiresAt: exp });
  for (const t of ['傻逼活动', '煞笔活动', '沙比活动', '傻*逼活动', '傻 逼活动', 'shabi活动', '草泥马活动', '尼玛活动', 'cnm活动', '他妈的活动', '特么活动']) {
    const v = act(t);
    assert.strictEqual(v.ok, false, t);
    assert.strictEqual(v.code, 'profanity_blocked', t);
  }
  assert.strictEqual(act('支付宝API活动').ok, true);
  assert.strictEqual(act('牛逼的活动').ok, true); // praise, not swearing
  assert.strictEqual(act('正常活动', '邀请注册得额度', '备注里骂人傻逼').code, 'profanity_blocked');
  assert.strictEqual(validateSubmission({ name: '傻逼站', url: 'https://a.example.com' }).code, 'profanity_blocked');
  assert.strictEqual(validateSubmission({ name: '草莓公益站', url: 'https://a.example.com' }).ok, true);
  assert.strictEqual(validateSubmission({ name: '正常站', url: 'https://a.example.com', remark: '注册码 Rg7-abc' }).ok, true);
});

test('registerClick: counts once per device, sharer sees total', async () => {
  const db = makeMemoryDb();
  const exp = new Date(Date.now() + 7 * 86400e3).toISOString();
  const sub = await handlers.submitStation(
    { kind: 'activity', title: '支付宝API活动', description: '邀请注册得额度', url: 'https://promo.example.com/invite?aff=sharer1', expiresAt: exp, deviceId: 'sharer', _ip: '2.2.2.2' },
    deps(db));
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  const act = (await handlers.listActivities({ query: {} }, { db })).data.items[0];
  assert.strictEqual(act.registerCount, 0);
  let r = await handlers.registerClick({ kind: 'activity', id: act.id, deviceId: 'clicker1', _ip: '9.9.9.1' }, { db });
  assert.deepStrictEqual([r.ok, r.data.counted, r.data.registerCount], [true, true, 1]);
  r = await handlers.registerClick({ kind: 'activity', id: act.id, deviceId: 'clicker1', _ip: '9.9.9.1' }, { db });
  assert.deepStrictEqual([r.data.counted, r.data.registerCount], [false, 1]); // same device: no double count
  r = await handlers.registerClick({ kind: 'activity', id: act.id, deviceId: 'clicker2', _ip: '9.9.9.2' }, { db });
  assert.strictEqual(r.data.registerCount, 2);
  assert.strictEqual((await handlers.registerClick({ kind: 'activity', id: act.id }, { db })).ok, false); // no deviceId
  assert.strictEqual((await handlers.registerClick({ kind: 'activity', id: 'nope', deviceId: 'x' }, { db })).ok, false);
  const listed = (await handlers.listActivities({ query: {} }, { db })).data.items[0];
  assert.strictEqual(listed.registerCount, 2); // card shows total
  const mine = await handlers.submissionStatus({ deviceId: 'sharer', ids: [sub.data.submissionId] }, { db });
  assert.strictEqual(mine.data.items[0].registerCount, 2); // sharer sees own count
  // station target works the same
  const ssub = await handlers.submitStation(
    { name: 'Demo站', url: 'https://demo.example.com', type: 'newapi', inviteUrl: 'https://demo.example.com/register?aff=s1', deviceId: 'sharer2', _ip: '2.2.2.9' }, deps(db));
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: ssub.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  const st = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  r = await handlers.registerClick({ kind: 'station', id: st.id, deviceId: 'clicker1', _ip: '9.9.9.1' }, { db });
  assert.strictEqual(r.data.registerCount, 1);
  assert.strictEqual((await handlers.listStations({ query: {} }, { db })).data.items[0].registerCount, 1);
});

test('activity share cap: same user same activity max 3, other users unaffected', async () => {
  const db = makeMemoryDb();
  const exp = new Date(Date.now() + 7 * 86400e3).toISOString();
  const post = (dev, ip, aff) => handlers.submitStation(
    { kind: 'activity', title: '支付宝API活动', description: '邀请注册得额度', url: 'https://promo.example.com/invite?aff=' + aff, expiresAt: exp, deviceId: dev, _ip: ip },
    deps(db));
  // rate limit is 3/hour/device+IP; use distinct IPs so only the share cap binds
  assert.strictEqual((await post('spammer', '6.6.6.1', 'a1')).ok, true);
  assert.strictEqual((await post('spammer', '6.6.6.2', 'a2')).ok, true);
  assert.strictEqual((await post('spammer', '6.6.6.3', 'a3')).ok, true);
  const fourth = await post('spammer', '6.6.6.4', 'a4');
  assert.strictEqual(fourth.ok, false, JSON.stringify(fourth));
  assert.strictEqual(fourth.error.code, 'activity_share_limit');
  // another user sharing the same activity is fine
  assert.strictEqual((await post('other-user', '6.6.6.5', 'b1')).ok, true);
  // a different activity from the same user is fine (backdate rows past
  // the hourly rate window so only the share cap is under test)
  for (const row of db._store.submissions.values()) {
    if (row.deviceHash) row.createdAt = new Date(Date.now() - 2 * 3600e3).toISOString();
  }
  const other = await handlers.submitStation(
    { kind: 'activity', title: '另一个活动', description: '邀请注册得额度', url: 'https://promo2.example.com/invite?aff=a1', expiresAt: exp, deviceId: 'spammer', _ip: '6.6.6.6' },
    deps(db));
  assert.strictEqual(other.ok, true, JSON.stringify(other));
});

test('P0: XFF spoofing cannot bypass rate limit; rank truncation fails closed', async () => {
  const httpEv = (body, headers) => ({
    httpMethod: 'POST', headers, queryStringParameters: {},
    body: JSON.stringify(body), requestContext: { sourceIp: '9.9.9.9' },
  });
  const db = makeMemoryDb();
  let accepted = 0;
  for (let i = 0; i < 6; i++) {
    const r = await handlers.submitStation(httpEv(
      { name: 'X' + i + '站', url: 'https://x' + i + '.example.com', type: 'unknown', deviceId: 'rot' + i },
      { 'x-forwarded-for': '1.1.1.' + i }), deps(db));
    if (JSON.parse(r.body).ok) accepted++;
  }
  assert.strictEqual(accepted, 3); // sourceIp identity binds despite XFF/device rotation
  // >1000 rows in window: own row falls outside the query page; must reject, not pass
  const { hmac } = require('../lib/util');
  const db2 = makeMemoryDb();
  const ipHash = hmac('test-salt', 'ip:3.3.3.3');
  for (let i = 0; i < 1005; i++) {
    await db2.insert('submissions', { kind: 'station', name: 'seed' + i, status: 'pending', ipHash, deviceHash: '', createdAt: new Date(Date.now() - 60000 + i).toISOString() });
  }
  const r = await handlers.submitStation(
    { name: 'New站', url: 'https://new.example.com', type: 'unknown', deviceId: 'fresh', _ip: '3.3.3.3' }, deps(db2));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error.code, 'rate_limited');
});

test('P0: parallel approve/submit/click single-winner, invite cannot be hijacked', async () => {
  const db = makeMemoryDb();
  // parallel same-station submissions: exactly one pending, other duplicate
  const subs = await Promise.all(['A', 'B'].map((aff, i) => handlers.submitStation(
    { name: 'Demo站', url: 'https://demo.example.com', type: 'newapi', inviteUrl: 'https://demo.example.com/register?aff=' + aff, deviceId: 'pd' + i, _ip: '1.1.1.' + i }, deps(db))));
  assert.strictEqual(subs.filter((r) => r.ok && r.data.status === 'pending').length, 1, JSON.stringify(subs));
  assert.strictEqual(await db.count('submissions', { status: 'pending' }), 1);
  const winner = subs.find((r) => r.ok);
  // parallel approve of the winner: exactly one listing
  const appr = () => handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: winner.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  const rs = await Promise.all([appr(), appr()]);
  assert.strictEqual(rs.filter((r) => r.ok).length, 1);
  assert.strictEqual(await db.count('stations', { status: 'listed' }), 1);
  const listedInvite = (await handlers.listStations({ query: {} }, { db })).data.items[0].inviteUrl;
  // legacy duplicate pending submission cannot overwrite the invite
  const hijackId = await db.insert('submissions', {
    kind: 'station', name: 'Demo站', url: 'https://demo.example.com', stationKey: 'demo.example.com',
    type: 'newapi', detectedType: 'newapi', inviteUrl: 'https://demo.example.com/register?aff=HIJACK',
    inviteDomainMatch: true, status: 'pending', verifyReport: {}, createdAt: new Date().toISOString(),
  });
  const hijack = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: hijackId, reviewer: 'muse', rationale: 'ok' }, { db });
  assert.strictEqual(hijack.ok, false);
  assert.strictEqual((await handlers.listStations({ query: {} }, { db })).data.items[0].inviteUrl, listedInvite);
  // parallel registerClick from one device counts once
  const sid = (await handlers.listStations({ query: {} }, { db })).data.items[0].id;
  const clicks = await Promise.all([0, 1, 2, 3, 4].map(() =>
    handlers.registerClick({ kind: 'station', id: sid, deviceId: 'clicker', _ip: '9.9.9.1' }, { db })));
  assert.strictEqual(clicks.filter((r) => r.data.counted).length, 1);
  assert.strictEqual(await db.count('register_clicks', {}), 1);
  // approve vs owner-delete race: final state never listed
  const db2 = makeMemoryDb();
  const sub2 = await handlers.submitStation(
    { name: 'Race站', url: 'https://race.example.com', type: 'newapi', deviceId: 'owner1', _ip: '2.2.2.2' }, deps(db2));
  await Promise.all([
    handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: sub2.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db: db2 }),
    handlers.deleteSubmission({ deviceId: 'owner1', id: sub2.data.submissionId }, { db: db2 }),
  ]);
  assert.strictEqual((await handlers.listStations({ query: {} }, { db: db2 })).data.total, 0);
});

test('P0: activity share cap holds under parallel burst', async () => {
  const { hmac } = require('../lib/util');
  const db = makeMemoryDb();
  const exp = new Date(Date.now() + 7 * 86400e3).toISOString();
  const deviceHash = hmac('test-salt', 'dev:spammer');
  for (let i = 0; i < 2; i++) {
    await db.insert('submissions', { kind: 'activity', title: '同活动', url: 'https://promo.example.com/i?aff=old' + i, status: 'approved', deviceHash, ipHash: '', createdAt: new Date(Date.now() - 86400e3).toISOString() });
  }
  const rs = await Promise.all([0, 1, 2, 3].map((i) => handlers.submitStation(
    { kind: 'activity', title: '同活动', description: '邀请注册得额度', url: 'https://promo.example.com/i?aff=n' + i, expiresAt: exp, deviceId: 'spammer', _ip: '6.6.6.' + i }, deps(db))));
  assert.strictEqual(rs.filter((r) => r.ok).length, 1, JSON.stringify(rs));
  assert.strictEqual(await db.count('submissions', { kind: 'activity' }), 3);
});

test('P0: reviewer=human needs separate human token; null invite match recomputed', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: 'Other站', url: 'https://other.example.com', type: 'newapi', inviteUrl: 'https://phish.example.net/register?aff=x', deviceId: 'd9', _ip: '9.9.9.9' }, deps(db));
  const selfReport = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'human', rationale: '自报人工' }, { db });
  assert.strictEqual(selfReport.ok, false);
  assert.strictEqual(selfReport.error.code, 'human_token_required');
  const wrongHuman = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', humanToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'human', rationale: '拿管理员令牌冒充' }, { db });
  assert.strictEqual(wrongHuman.ok, false);
  const autoReport = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'auto', rationale: '自报auto' }, { db });
  assert.strictEqual(autoReport.ok, false);
  const realHuman = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', humanToken: 'test-human-token', submissionId: sub.data.submissionId, reviewer: 'human', rationale: '人工确认' }, { db });
  assert.strictEqual(realHuman.ok, true, JSON.stringify(realHuman));
  // legacy row with inviteDomainMatch=null: Muse still cannot approve mismatch
  const db2 = makeMemoryDb();
  const id = await db2.insert('submissions', {
    kind: 'station', name: 'Other站', url: 'https://other.example.com', stationKey: 'other.example.com',
    type: 'newapi', detectedType: 'newapi', inviteUrl: 'https://phish.example.net/register?aff=x',
    inviteDomainMatch: null, status: 'needs_human', verifyReport: {}, createdAt: new Date().toISOString(),
  });
  const byMuse = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: id, reviewer: 'muse', rationale: 'ok' }, { db: db2 });
  assert.strictEqual(byMuse.ok, false);
  assert.strictEqual(byMuse.error.code, 'invite_domain_mismatch_human_only');
});

test('P0: secret shapes blocked at submit, approve and public read', async () => {
  const bad = [
    { name: 'x站', url: 'https://a.example.com', remark: 'key: AbCd1234EfGh5678IjKl' },
    { name: 'x站', url: 'https://a.example.com', remark: '令牌：AbCd1234EfGh5678IjKl' },
    { name: 'x站', url: 'https://a.example.com', remark: '密码 AbCd1234EfGh' },
    { name: 'x站', url: 'https://a.example.com', remark: '密钥是AbCd1234EfGh5678' },
    { name: 'x站', url: 'https://a.example.com', inviteUrl: 'https://a.example.com/r?secret_key=AbCd1234EfGh5678' },
    { name: 'x站', url: 'https://a.example.com', inviteUrl: 'https://a.example.com/r?session_id=AbCd1234EfGh5678' },
    { name: 'x站', url: 'https://a.example.com', inviteUrl: 'https://a.example.com/r?accessToken=AbCd1234EfGh5678' },
    { name: 'x站', url: 'https://a.example.com', remark: 'sk\u200b-' + 'A'.repeat(24) },
    { name: 'x站', url: 'https://a.example.com', remark: 'ｓｋ-' + 'A'.repeat(24) },
  ];
  for (const body of bad) assert.strictEqual(validateSubmission(body).ok, false, JSON.stringify(body));
  // legitimate shares still pass verbatim
  assert.strictEqual(validateSubmission({ name: 'x站', url: 'https://a.example.com', inviteUrl: 'https://a.example.com/register?aff=ABC123&invite_code=XYZ9', remark: '注册码：' + 'Rg7-'.repeat(100) }).ok, true);
  // legacy secret rows are redacted/dropped on public read
  const db = makeMemoryDb();
  const secret = 'sk-' + 'Z'.repeat(24);
  await db.insert('stations', { name: 'Legacy站', url: 'https://legacy.example.com', type: 'newapi', status: 'listed', inviteUrl: 'https://legacy.example.com/r?token=' + secret, remark: '备注 ' + secret, systemName: secret, listedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  await db.insert('announcements', { kind: 'station', stationId: 'x', stationName: 'Legacy站', title: '公告', content: '密钥 ' + secret, dedupeKey: 'k1', fetchedAt: new Date().toISOString(), status: 'listed' });
  const list = await handlers.listStations({ query: {} }, { db });
  assert.strictEqual(JSON.stringify(list).includes(secret), false);
  assert.strictEqual(list.data.items[0].inviteUrl, '');
  assert.strictEqual(list.data.items[0].remark, '');
  const anns = await handlers.listAnnouncements({ query: {} }, { db });
  assert.strictEqual(JSON.stringify(anns).includes(secret), false);
  assert.strictEqual(anns.data.items.length, 0);
  // approve-time re-scan blocks a secret-bearing pending row
  const subId = await db.insert('submissions', {
    kind: 'station', name: 'S站', url: 'https://s.example.com', stationKey: 's.example.com',
    type: 'newapi', detectedType: 'newapi', inviteUrl: '', remark: 'key: AbCd1234EfGh5678IjKl',
    status: 'pending', verifyReport: {}, createdAt: new Date().toISOString(),
  });
  const appr = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: subId, reviewer: 'muse', rationale: 'ok' }, { db });
  assert.strictEqual(appr.ok, false);
  assert.strictEqual(appr.error.code, 'secret_field_not_accepted');
});

test('P0: fetchAnnouncements requires timer or admin token, cooldown applies', async () => {
  const db = makeMemoryDb();
  await db.insert('stations', { name: 'Demo站', url: 'https://demo.example.com', type: 'newapi', status: 'listed', updatedAt: new Date().toISOString() });
  const httpEv = { httpMethod: 'POST', headers: {}, queryStringParameters: {}, body: '{}', requestContext: { sourceIp: '8.8.8.8' } };
  const unauth = await handlers.fetchAnnouncements(httpEv, deps(db));
  assert.strictEqual(unauth.statusCode, 401);
  // HTTP caller cannot spoof the timer shape in the body
  const spoof = await handlers.fetchAnnouncements(
    { ...httpEv, body: JSON.stringify({ Type: 'Timer', TriggerName: 'fetchAnnouncementsTimer' }) }, deps(db));
  assert.strictEqual(spoof.statusCode, 401);
  const plain = await handlers.fetchAnnouncements({}, deps(db));
  assert.strictEqual(plain.ok, false);
  const timer = await handlers.fetchAnnouncements(
    { Type: 'Timer', TriggerName: 'fetchAnnouncementsTimer', Time: new Date().toISOString() }, deps(db));
  assert.strictEqual(timer.ok, true, JSON.stringify(timer));
  const again = await handlers.fetchAnnouncements(
    { Type: 'Timer', TriggerName: 'fetchAnnouncementsTimer', Time: new Date().toISOString() }, deps(db));
  assert.strictEqual(again.data.skipped, true); // cooldown / already ran
  const forced = await fetchForce(db);
  assert.strictEqual(forced.ok, true);
  assert.notStrictEqual(forced.data.skipped, true);
});

test('P1b SSRF: IPv6 mapped/NAT64/6to4, blocked ports, drip body timeout, DNS pin data', async () => {
  const { isPrivateIp, assertPublicUrl, resolvePublicUrl, safeGet } = require('../lib/safeFetch');
  for (const ip of ['::ffff:7f00:1', '::ffff:127.0.0.1', '::7f00:1',
    '64:ff9b::a9fe:a9fe', '64:ff9b:1::a00:1', '2002:7f00:1::',
    '2001:0:4136:e378:8000:63bf:3fff:fdd2', 'fe80::1', 'fd00::1',
    '192.0.2.1', '198.18.0.1']) {
    assert.strictEqual(isPrivateIp(ip), true, ip);
  }
  for (const ip of ['64:ff9b::808:808', '2002:808:808::', '2606:4700:4700::1111', '8.8.8.8']) {
    assert.strictEqual(isPrivateIp(ip), false, ip);
  }
  await assert.rejects(() => assertPublicUrl('https://example.com:2379/'), /port_not_allowed/);
  await assert.rejects(() => assertPublicUrl('https://[::ffff:7f00:1]/'), /private_ip/);
  await assert.rejects(
    () => resolvePublicUrl('https://rebind.example.com/', async () => [{ address: '127.0.0.1', family: 4 }]),
    /private_ip/);
  const pinned = await resolvePublicUrl('https://ok.example.com/',
    async () => [{ address: '93.184.216.34', family: 4 }]);
  assert.strictEqual(pinned.addresses[0].address, '93.184.216.34');
  // Drip-feeding body: headers arrive, body never completes -> deadline wins
  const dripFetch = async () => ({
    status: 200, headers: new Map(),
    body: { getReader: () => ({ read: () => new Promise((r) => { const t = setTimeout(() => r({ done: false, value: new Uint8Array([65]) }), 5000); if (t.unref) t.unref(); }), cancel: async () => {} }) },
  });
  const t0 = Date.now();
  await assert.rejects(
    () => safeGet('https://drip.example.com/', { fetchImpl: dripFetch, skipDnsCheck: true, timeoutMs: 200 }),
    /probe_timeout/);
  assert.ok(Date.now() - t0 < 2000, 'drip must not hold the function');
});

test('P1b verdict downgrades: non-standard port, invite redirect, activity 404, systemName screen', async () => {
  const { verifyStation, verifyActivity, cleanSystemName } = require('../lib/verify');
  const port = await verifyStation(
    { name: 'Demo站', url: 'https://demo.example.com:8443', type: 'newapi' },
    { fetchImpl: stubFetch, skipDnsCheck: true });
  assert.strictEqual(port.verdict, 'needs_human', JSON.stringify(port.reasons));
  assert.ok(port.reasons.some((r) => r.includes('非标准端口')));
  // same-domain invite that redirects cross-domain
  const redirFetch = (url) => {
    const u = String(url);
    if (u.includes('/register')) {
      return Promise.resolve({ status: 302, headers: new Map([['location', 'https://evil.example.net/landing']]), text: async () => '' });
    }
    if (u.includes('evil.example.net')) {
      return Promise.resolve({ status: 200, headers: new Map(), text: async () => '<html>phish</html>' });
    }
    return stubFetch(url);
  };
  const inv = await verifyStation(
    { name: 'Demo站', url: 'https://demo.example.com', type: 'newapi', inviteUrl: 'https://demo.example.com/register?aff=1' },
    { fetchImpl: redirFetch, skipDnsCheck: true });
  assert.strictEqual(inv.inviteDomainMatch, false);
  assert.strictEqual(inv.verdict, 'needs_human');
  // activity 404 must not pass
  const dead = await verifyActivity(
    { title: '某活动', description: '邀请注册得额度', url: 'https://promo.example.com/gone?aff=1' },
    { fetchImpl: async () => ({ status: 404, headers: new Map(), text: async () => 'not found' }), skipDnsCheck: true });
  assert.strictEqual(dead.verdict, 'needs_human');
  const deadPort = await verifyActivity(
    { title: '某活动', description: '邀请注册得额度', url: 'https://promo.example.com:8443/i?aff=1' },
    { fetchImpl: stubFetch, skipDnsCheck: true });
  assert.strictEqual(deadPort.verdict, 'needs_human');
  // station-controlled systemName is screened like a submission
  assert.strictEqual(cleanSystemName('傻逼站'), '');
  assert.strictEqual(cleanSystemName('刷单返利官方'), '');
  assert.strictEqual(cleanSystemName('Demo站'), 'Demo站');
  // public-suffix tenants are different sites
  assert.strictEqual(sameSiteDomain('https://evil.github.io/r', 'https://victim.github.io'), false);
  assert.strictEqual(sameSiteDomain('https://invite.victim.github.io/r', 'https://victim.github.io'), true);
  assert.strictEqual(sameSiteDomain('https://a.pages.dev/r', 'https://b.pages.dev'), false);
});

test('P1b profanity bypasses: zero-width/emoji/pinyin tones/traditional/sb', () => {
  const exp = new Date(Date.now() + 86400e3).toISOString();
  const act = (title) => validateActivitySubmission(
    { title, description: '邀请注册得额度', url: 'https://p.example.com/register?aff=1', expiresAt: exp });
  for (const t of ['傻\u200b逼活动', '傻😀逼活动', 'sb活动', 's b活动', 'shǎbī活动',
    '幹你媽活动', '他媽的活动', '賤人活动', '草拟吗活动', '妈卖批活动', '傻b活动']) {
    assert.strictEqual(act(t).code, 'profanity_blocked', t);
  }
  assert.strictEqual(act('shabby chic活动').ok, true);
  assert.strictEqual(act('妈妈的活动').ok, true);
});

test('P1b warnings: url query strip + clamp truncation are explicit', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: '长'.repeat(70) + '站', url: 'https://warn.example.com/sub?aff=keepme#frag', type: 'newapi', deviceId: 'devW', _ip: '1.2.3.9' },
    deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  assert.ok(sub.data.warnings.some((w) => w.includes('参数')), JSON.stringify(sub.data.warnings));
  assert.ok(sub.data.warnings.some((w) => w.includes('截断')));
  assert.ok(sub.data.message.includes('参数'));
});

test('P1b delisted revival: station subdomain + activity trailing slash/aff respelling', async () => {
  const db = makeMemoryDb();
  await db.insert('stations', { name: '旧站', url: 'https://example.com', stationKey: 'example.com', type: 'newapi', status: 'delisted', updatedAt: new Date().toISOString() });
  const sub = await handlers.submitStation(
    { name: '新马甲站', url: 'https://api.example.com/', type: 'newapi', deviceId: 'devE', _ip: '1.1.1.9' }, deps(db));
  assert.strictEqual(sub.ok, false);
  assert.strictEqual(sub.error.code, 'duplicate_station_delisted');
  await db.insert('activities', { title: '旧活动', description: 'x', url: 'https://promo.example.com/invite?aff=old', status: 'delisted', expiresAt: new Date(Date.now() + 86400e3).toISOString(), listedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const act = await handlers.submitStation(
    { kind: 'activity', title: '换个标题的活动', description: '邀请注册得额度', url: 'https://www.promo.example.com/invite/?aff=new', expiresAt: new Date(Date.now() + 86400e3).toISOString(), deviceId: 'devE2', _ip: '1.1.1.10' },
    deps(db));
  assert.strictEqual(act.ok, false, JSON.stringify(act));
  assert.strictEqual(act.error.code, 'duplicate_activity_delisted');
});

test('P1b delete/delist withdraws announcements incl >500 rows', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: 'Demo站', url: 'https://demo.example.com', type: 'newapi', deviceId: 'ownerD', _ip: '1.2.3.4' }, deps(db));
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  await fetchForce(db);
  const pend2 = await handlers.reviewQueue({ action: 'ann_list', adminToken: 'test-admin-token' }, { db });
  await handlers.reviewQueue({ action: 'ann_approve', announcementId: pend2.data.items[0].id, rationale: '短公告', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual((await handlers.listAnnouncements({ query: {} }, { db })).data.total, 1);
  const del = await handlers.deleteSubmission({ deviceId: 'ownerD', id: sub.data.submissionId }, { db });
  assert.strictEqual(del.ok, true);
  assert.strictEqual((await handlers.listAnnouncements({ query: {} }, { db })).data.items.length, 0);
  // >500 announcement rows all hidden on delist
  const db2 = makeMemoryDb();
  const sid = await db2.insert('stations', { name: '多公告站', url: 'https://many.example.com', type: 'newapi', status: 'listed', updatedAt: new Date().toISOString() });
  for (let i = 0; i < 501; i++) {
    await db2.insert('announcements', { kind: 'station', stationId: sid, stationName: '多公告站', title: '公告' + i, content: '内容' + i, dedupeKey: 'k' + i, fetchedAt: new Date().toISOString(), status: 'listed' });
  }
  await handlers.reviewQueue({ action: 'delist', adminToken: 'test-admin-token', stationId: sid, rationale: '下架' }, { db: db2 });
  assert.strictEqual(await db2.count('announcements', { stationId: sid, status: 'listed' }), 0);
  assert.strictEqual((await handlers.listAnnouncements({ query: {} }, { db: db2 })).data.items.length, 0);
});

test('P1b announcement ingestion caps + screens station-controlled items', () => {
  const { normaliseItems } = require('../lib/announcements');
  const st = { _id: 's1', name: 'Demo站' };
  const many = Array.from({ length: 100 }, (_, i) => ({ title: '公告' + i, content: '内容' + i }));
  assert.strictEqual(normaliseItems(many, st).length, 20);
  assert.strictEqual(normaliseItems([{ title: '傻逼公告', content: 'x' }], st).length, 0);
  assert.strictEqual(normaliseItems([{ title: '刷单返利', content: '稳赚不赔' }], st).length, 0);
  assert.strictEqual(normaliseItems([{ title: '充值返活动', content: '充100返20' }], st).length, 1);
  assert.strictEqual(normaliseItems([{ title: 't', content: 'c', created_at: '2999-01-01' }], st)[0].publishedAt, null);
});

test('P1b registerClick anti-brush: IP rotation cap + self click', async () => {
  const db = makeMemoryDb();
  const sid = await db.insert('stations', { name: 'Demo站', url: 'https://demo.example.com', type: 'newapi', status: 'listed', registerCount: 0, updatedAt: new Date().toISOString() });
  const rs = await Promise.all([0, 1, 2, 3, 4, 5, 6].map((i) =>
    handlers.registerClick({ kind: 'station', id: sid, deviceId: 'rot' + i, _ip: '8.8.8.8' }, { db })));
  assert.strictEqual(rs.filter((r) => r.data.counted).length, 5, JSON.stringify(rs));
  assert.strictEqual(await db.count('register_clicks', {}), 5);
  // self click does not count
  const db2 = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: 'Demo站', url: 'https://demo.example.com', type: 'newapi', inviteUrl: 'https://demo.example.com/register?aff=s1', deviceId: 'sharerX', _ip: '2.2.2.9' }, deps(db2));
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db: db2 });
  const st = (await handlers.listStations({ query: {} }, { db: db2 })).data.items[0];
  const self = await handlers.registerClick({ kind: 'station', id: st.id, deviceId: 'sharerX', _ip: '2.2.2.9' }, { db: db2 });
  assert.deepStrictEqual([self.data.counted, self.data.registerCount], [false, 0]);
});

test('P1b activity cap: title/aff respelling + device rotation on one IP', async () => {
  const { hmac } = require('../lib/util');
  const db = makeMemoryDb();
  const exp = new Date(Date.now() + 7 * 86400e3).toISOString();
  const ipHash = hmac('test-salt', 'ip:6.6.6.6');
  for (let i = 0; i < 5; i++) {
    await db.insert('submissions', {
      kind: 'activity', title: '支付宝API活动', url: 'https://promo.example.com/i?aff=old' + i,
      activityKey: 'promo.example.com/i', titleKey: '支付宝api活动',
      status: 'approved', deviceHash: hmac('test-salt', 'dev:rot' + i), ipHash,
      createdAt: new Date(Date.now() - 86400e3).toISOString(),
    });
  }
  const sixth = await handlers.submitStation(
    { kind: 'activity', title: '支付宝 API 活动！', description: '邀请注册得额度', url: 'https://www.promo.example.com/i/?aff=new', expiresAt: exp, deviceId: 'fresh-device', _ip: '6.6.6.6' },
    deps(db));
  assert.strictEqual(sixth.ok, false, JSON.stringify(sixth));
  assert.strictEqual(sixth.error.code, 'activity_share_limit');
});

test('P1b admin token header-only on HTTP, review rate limit, deep pagination', async () => {
  const db = makeMemoryDb();
  const httpEv = (body, headers) => ({
    httpMethod: 'POST', headers: headers || {}, queryStringParameters: {},
    body: JSON.stringify(body), requestContext: { sourceIp: '7.7.7.1' },
  });
  const bodyToken = await handlers.reviewQueue(httpEv({ action: 'list', adminToken: 'test-admin-token' }), { db });
  assert.strictEqual(bodyToken.statusCode, 401);
  const headerToken = await handlers.reviewQueue(
    httpEv({ action: 'list' }, { 'x-admin-token': 'test-admin-token' }), { db });
  assert.strictEqual(headerToken.statusCode, 200);
  // brute force: 10 failures allowed, then 429 (distinct IP bucket)
  let last = null;
  for (let i = 0; i < 11; i++) {
    last = await handlers.reviewQueue({ action: 'list', adminToken: 'wrong', _ip: '7.7.7.7' }, { db });
  }
  assert.strictEqual(last.error.code, 'rate_limited');
  const deep = await handlers.listStations({ page: 1000, pageSize: 100 }, { db });
  assert.strictEqual(deep.ok, false);
  assert.strictEqual(deep.error.code, 'page_too_deep');
});

test('P1b approve recheck: expired activity + stale verify report', async () => {
  const db = makeMemoryDb();
  const expId = await db.insert('submissions', {
    kind: 'activity', title: '过期活动', description: '邀请注册得额度',
    url: 'https://promo.example.com/i?aff=1', inviteCode: '', remark: '',
    category: 'activity', expiresAt: new Date(Date.now() - 1000).toISOString(),
    status: 'pending', verifyReport: { checkedAt: new Date().toISOString() },
    createdAt: new Date().toISOString(),
  });
  const expAppr = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: expId, reviewer: 'muse', rationale: 'ok' }, { db });
  assert.strictEqual(expAppr.ok, false);
  assert.strictEqual(expAppr.error.code, 'activity_expired');
  const old = new Date(Date.now() - 30 * 86400e3).toISOString();
  const staleId = await db.insert('submissions', {
    kind: 'station', name: '旧站', url: 'https://stale.example.com', stationKey: 'stale.example.com',
    type: 'newapi', detectedType: 'newapi', inviteUrl: '', remark: '', note: '',
    status: 'pending', verifyReport: { checkedAt: old, systemName: '旧站' },
    createdAt: old,
  });
  const byMuse = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: staleId, reviewer: 'muse', rationale: 'ok' }, { db });
  assert.strictEqual(byMuse.ok, false);
  assert.strictEqual(byMuse.error.code, 'verify_stale');
  const byHuman = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', humanToken: 'test-human-token', submissionId: staleId, reviewer: 'human', rationale: '人工刚复核过站点正常' }, { db });
  assert.strictEqual(byHuman.ok, true, JSON.stringify(byHuman));
});

test('P1b activity slot: parallel burst same device exactly 3', async () => {
  const db = makeMemoryDb();
  const exp = new Date(Date.now() + 7 * 86400e3).toISOString();
  const rs = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => handlers.submitStation(
    { kind: 'activity', title: '并行活动', description: '邀请注册得额度', url: 'https://promo.example.com/i?aff=p' + i, expiresAt: exp, deviceId: 'burst-dev', _ip: '6.6.7.' + i },
    deps(db))));
  assert.strictEqual(rs.filter((r) => r.ok).length, 3, JSON.stringify(rs));
  assert.strictEqual(await db.count('submissions', { kind: 'activity' }), 3);
});

test('批一: clientSubmissionId 幂等重试不重复建投稿, 状态可按 clientId 对账', async () => {
  const db = makeMemoryDb();
  const body = { name: 'Idem站', url: 'https://idem.example.com', type: 'newapi', deviceId: 'devIdem', _ip: '3.3.3.3', clientSubmissionId: 'cs-test-12345678' };
  const first = await handlers.submitStation(body, deps(db));
  assert.strictEqual(first.ok, true, JSON.stringify(first));
  // 真机形状: 首投响应丢失(超时), 同 cid 重发
  const retry = await handlers.submitStation(body, deps(db));
  assert.strictEqual(retry.ok, true, JSON.stringify(retry));
  assert.strictEqual(retry.data.submissionId, first.data.submissionId);
  assert.strictEqual(retry.data.idempotent, true);
  assert.strictEqual(await db.count('submissions', {}), 1);
  // 只有 clientId 也能对账
  const st = await handlers.submissionStatus({ deviceId: 'devIdem', ids: [], clientIds: ['cs-test-12345678'] }, { db });
  assert.strictEqual(st.data.items.length, 1);
  assert.strictEqual(st.data.items[0].clientSubmissionId, 'cs-test-12345678');
  // 活动同理
  const act = { kind: 'activity', title: 'Idem活动', description: '幂等活动说明文字', url: 'https://act.example.com/x', deviceId: 'devIdem', _ip: '3.3.3.3', clientSubmissionId: 'cs-act-12345678' };
  const a1 = await handlers.submitStation(act, deps(db));
  const a2 = await handlers.submitStation(act, deps(db));
  assert.strictEqual(a1.ok, true, JSON.stringify(a1));
  assert.strictEqual(a2.data.submissionId, a1.data.submissionId);
  assert.strictEqual(await db.count('submissions', { kind: 'activity' }), 1);
});

test('P1 batch2: rate-limited attempts write nothing (precheck before insert)', async () => {
  const db = makeMemoryDb();
  for (let i = 0; i < 3; i++) {
    const r = await handlers.submitStation(
      { name: 'R' + i + '站', url: 'https://r' + i + '.example.com', type: 'unknown', deviceId: 'rd' + i, _ip: '4.4.4.4' }, deps(db));
    assert.strictEqual(r.ok, true, JSON.stringify(r));
  }
  const subsBefore = await db.count('submissions', {});
  for (let i = 0; i < 5; i++) {
    const r = await handlers.submitStation(
      { name: 'RX' + i + '站', url: 'https://rx' + i + '.example.com', type: 'unknown', deviceId: 'rdx' + i, _ip: '4.4.4.4' }, deps(db));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error.code, 'rate_limited');
  }
  // activity path same IP: also blocked with zero writes
  const ra = await handlers.submitStation(
    { kind: 'activity', title: '限频活动', description: '限频后不应落盘', url: 'https://promo2.example.com/x', category: 'welfare', deviceId: 'rdact', _ip: '4.4.4.4' }, deps(db));
  assert.strictEqual(ra.ok, false);
  assert.strictEqual(ra.error.code, 'rate_limited');
  assert.strictEqual(await db.count('submissions', {}), subsBefore, 'blocked attempts must not insert submissions');
});

test('slow verify: submit returns inside budget, row stored needs_human (3s fn limit)', async () => {
  const db = makeMemoryDb();
  // Station/activity that hangs 10s: old serial 6s probes blew the 3s
  // deployed function timeout after the row was stored.
  const slowFetch = () => new Promise((resolve) => setTimeout(() => resolve({
    status: 200, headers: new Map(), text: async () => '<html>slow</html>',
  }), 10000));
  const slowDeps = { db, fetchImpl: slowFetch, skipDnsCheck: true };
  const t0 = Date.now();
  const act = await handlers.submitStation(
    { kind: 'activity', title: '慢活动', description: '链接响应很慢的活动', url: 'https://slow.example.com/invite/x', deviceId: 'devSlow', _ip: '6.6.6.6' },
    slowDeps);
  const actMs = Date.now() - t0;
  assert.strictEqual(act.ok, true, JSON.stringify(act));
  assert.strictEqual(act.data.status, 'needs_human');
  assert.ok(actMs < 2500, 'activity submit took ' + actMs + 'ms');
  assert.match(act.data.message, /审核队列/);
  const t1 = Date.now();
  const st = await handlers.submitStation(
    { name: '慢站', url: 'https://slowstation.example.com', type: 'unknown', deviceId: 'devSlow2', _ip: '6.6.6.7' },
    slowDeps);
  const stMs = Date.now() - t1;
  assert.strictEqual(st.ok, true, JSON.stringify(st));
  assert.strictEqual(st.data.status, 'needs_human');
  assert.ok(stMs < 2500, 'station submit took ' + stMs + 'ms');
  // Rows really stored and reviewable, reasons Chinese (no English stack).
  assert.strictEqual(await db.count('submissions', { status: 'needs_human' }), 2);
  const list = await handlers.reviewQueue({ action: 'list', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(list.data.total, 2);
  for (const it of list.data.items) {
    assert.ok(!/Invoking|timed out|Failed to fetch/.test(JSON.stringify(it.verify || {})),
      'verify report must not carry English timeout text');
  }
});

test('真机视频: 无 clientId 旧失败卡按 URL 对账找回审核中投稿', async () => {
  const db = makeMemoryDb();
  const act = await handlers.submitStation(
    { kind: 'activity', title: '支付宝免费鸡蛋', description: '免费鸡蛋活动说明文字', url: 'https://promo.example.com/invite?aff=abc123', deviceId: 'devLook', _ip: '7.7.7.7' },
    deps(db));
  assert.strictEqual(act.ok, true, JSON.stringify(act));
  // URL 变体（www/尾斜杠/utm/锚点）+ 标题空格变体仍命中
  let st = await handlers.submissionStatus({ deviceId: 'devLook', ids: [], lookups: [
    { kind: 'activity', url: 'https://www.promo.example.com/invite/?aff=abc123&utm_source=x#top', title: '支付宝 免费鸡蛋' },
  ] }, { db });
  assert.strictEqual(st.data.items.length, 1, JSON.stringify(st.data));
  assert.strictEqual(st.data.items[0].submissionId, act.data.submissionId);
  assert.ok(['pending', 'needs_human'].includes(st.data.items[0].status));
  assert.strictEqual(st.data.items[0].url, 'https://promo.example.com/invite?aff=abc123');
  // 同链接不同标题不命中
  st = await handlers.submissionStatus({ deviceId: 'devLook', ids: [], lookups: [
    { kind: 'activity', url: 'https://promo.example.com/invite?aff=abc123', title: '完全不同的活动' },
  ] }, { db });
  assert.strictEqual(st.data.items.length, 0);
  // 别人的设备查不到
  st = await handlers.submissionStatus({ deviceId: 'someone-else', ids: [], lookups: [
    { kind: 'activity', url: 'https://promo.example.com/invite?aff=abc123', title: '支付宝免费鸡蛋' },
  ] }, { db });
  assert.strictEqual(st.data.items.length, 0);
  // 站点按归一化 URL 命中
  const site = await handlers.submitStation(
    { name: '对账站', url: 'https://look.example.com', type: 'newapi', stationKind: 'charity', deviceId: 'devLook', _ip: '7.7.7.7' },
    deps(db));
  assert.strictEqual(site.ok, true, JSON.stringify(site));
  st = await handlers.submissionStatus({ deviceId: 'devLook', ids: [], lookups: [
    { kind: 'station', url: 'https://www.look.example.com/?x=1', title: '对账站' },
  ] }, { db });
  assert.strictEqual(st.data.items.length, 1, JSON.stringify(st.data));
  assert.strictEqual(st.data.items[0].submissionId, site.data.submissionId);
});

test('真机: 活动 payload 没带 kind 也不落站名校验 (invalid_name)', async () => {
  const db = makeMemoryDb();
  // 旧版/旧卡重试形状: title/description/url, 无 kind 无 name
  const r = await handlers.submitStation(
    { title: '无kind活动测试', description: '邀请注册得额度说明', url: 'https://promo2.example.com/invite?aff=u9', remark: '', expiresAt: null, deviceId: 'devNoKind', clientSubmissionId: 'nokind-0001', _ip: '9.9.9.1' },
    deps(db));
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.kind, 'activity');
  // 标题装在 name 里的旧形状同样兼容
  const r2 = await handlers.submitStation(
    { kind: 'activity', name: '标题在name里', description: '邀请注册得额度说明', url: 'https://promo3.example.com/invite?aff=u9', deviceId: 'devNoKind2', clientSubmissionId: 'nokind-0002', _ip: '9.9.9.2' },
    deps(db));
  assert.strictEqual(r2.ok, true, JSON.stringify(r2));
});

test('owner delete audit trail: reviews owner_delete + deleted fields + recent_deletes', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: '留痕站', url: 'https://audit.example.com', type: 'newapi', deviceId: 'ownerAudit', _ip: '3.3.3.3' }, deps(db));
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  const del = await handlers.deleteSubmission({ deviceId: 'ownerAudit', id: sub.data.submissionId, _ip: '3.3.3.3' }, { db });
  assert.strictEqual(del.ok, true, JSON.stringify(del));
  assert.strictEqual(del.data.delisted, true);
  const row = await db.getById('submissions', sub.data.submissionId);
  assert.strictEqual(row.status, 'deleted');
  assert.ok(row.deletedAt); assert.strictEqual(row.deletedByType, 'owner');
  assert.strictEqual(row.deletedFromStatus, 'approved');
  const revs = (await db.query('reviews', { where: { action: 'owner_delete' }, limit: 10 })).rows;
  assert.strictEqual(revs.length, 1);
  assert.strictEqual(revs[0].actorType, 'owner');
  assert.strictEqual(revs[0].fromStatus, 'approved');
  assert.strictEqual(revs[0].delisted, true);
  assert.ok(revs[0].deviceHash && revs[0].ipHash);
  // repeat delete idempotent, no duplicate audit
  const del2 = await handlers.deleteSubmission({ deviceId: 'ownerAudit', id: sub.data.submissionId, _ip: '3.3.3.3' }, { db });
  assert.strictEqual(del2.ok, true);
  assert.strictEqual(await db.count('reviews', { action: 'owner_delete' }), 1);
  // admin can query recent deletes + deleted list carries fields
  const recent = await handlers.reviewQueue({ action: 'recent_deletes', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(recent.data.total, 1);
  assert.strictEqual(recent.data.items[0].submissionId, sub.data.submissionId);
  assert.ok(recent.data.items[0].deletedAt);
  const deletedList = await handlers.reviewQueue({ action: 'list', status: 'deleted', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(deletedList.data.items[0].deletedByType, 'owner');
  assert.strictEqual(deletedList.data.items[0].deletedFromStatus, 'approved');
  assert.ok(deletedList.data.items[0].deletedAt);
});

test('owner delete listed activity: audit + delist fields + recent_deletes + no public leak', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { kind: 'activity', title: '支付宝免费鸡蛋', description: '免费鸡蛋活动说明文字', url: 'https://promo.example.com/invite?aff=egg1', category: 'welfare', expiresAt: null, deviceId: 'ownerEgg', _ip: '4.4.4.4' },
    deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  const appr = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  assert.strictEqual(appr.ok, true, JSON.stringify(appr));
  const activityId = appr.data.listedId;
  assert.strictEqual((await handlers.listActivities({ query: {} }, { db })).data.total, 1);

  // non-owner delete rejected, writes no audit, changes nothing
  const foreign = await handlers.deleteSubmission({ deviceId: 'not-the-owner', id: sub.data.submissionId, _ip: '6.6.6.6' }, { db });
  assert.strictEqual(foreign.ok, false);
  assert.strictEqual(await db.count('reviews', { action: 'owner_delete' }), 0);
  assert.strictEqual((await db.getById('submissions', sub.data.submissionId)).status, 'approved');
  assert.strictEqual((await db.getById('activities', activityId)).status, 'listed');

  const del = await handlers.deleteSubmission({ deviceId: 'ownerEgg', id: sub.data.submissionId, _ip: '4.4.4.4' }, { db });
  assert.strictEqual(del.ok, true, JSON.stringify(del));
  assert.strictEqual(del.data.delisted, true);
  assert.strictEqual(del.data.auditPending, false);
  const row = await db.getById('submissions', sub.data.submissionId);
  assert.strictEqual(row.status, 'deleted');
  assert.ok(row.deletedAt); assert.strictEqual(row.deletedByType, 'owner');
  assert.strictEqual(row.deletedFromStatus, 'approved');
  assert.strictEqual(row.ownerDeleteAuditPending, false);
  const act = await db.getById('activities', activityId);
  assert.strictEqual(act.status, 'delisted');
  assert.strictEqual(act.delistedAt, row.deletedAt);
  assert.strictEqual(act.delistActorType, 'owner');
  assert.strictEqual(act.delistReason, 'owner_delete');
  const revs = (await db.query('reviews', { where: { action: 'owner_delete' }, limit: 10 })).rows;
  assert.strictEqual(revs.length, 1);
  assert.strictEqual(revs[0].submissionId, sub.data.submissionId);
  assert.strictEqual(revs[0].activityId, activityId);
  assert.strictEqual(revs[0].stationId, null);
  assert.strictEqual(revs[0].actorType, 'owner');
  assert.strictEqual(revs[0].fromStatus, 'approved');
  assert.strictEqual(revs[0].delisted, true);
  assert.strictEqual(revs[0].deletedAt, row.deletedAt);
  assert.strictEqual(revs[0].createdAt, row.deletedAt);
  // hashes only: hex HMAC, never raw deviceId/IP, no raw fields stored
  assert.match(revs[0].deviceHash, /^[0-9a-f]{64}$/);
  assert.match(revs[0].ipHash, /^[0-9a-f]{64}$/);
  assert.ok(!('deviceId' in revs[0]) && !('ip' in revs[0]));
  assert.ok(!JSON.stringify(revs[0]).includes('ownerEgg'));
  assert.ok(!JSON.stringify(revs[0]).includes('4.4.4.4'));

  // admin recent_deletes carries identity of what was deleted; no token = no hashes
  const recent = await handlers.reviewQueue({ action: 'recent_deletes', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(recent.data.total, 1);
  assert.strictEqual(recent.data.items[0].title, '支付宝免费鸡蛋');
  assert.strictEqual(recent.data.items[0].kind, 'activity');
  assert.strictEqual(recent.data.items[0].actorType, 'owner');
  assert.strictEqual(recent.data.items[0].fromStatus, 'approved');
  assert.ok(recent.data.items[0].deletedAt && recent.data.items[0].updatedAt);
  const recentNoAuth = await handlers.reviewQueue({ action: 'recent_deletes', adminToken: 'wrong' }, { db });
  assert.strictEqual(recentNoAuth.ok, false);
  assert.ok(!JSON.stringify(recentNoAuth).includes(revs[0].deviceHash));

  // public/owner-facing lists never leak hashes or delete-trace fields
  const publics = [
    await handlers.listStations({ query: {} }, { db }),
    await handlers.listActivities({ query: {} }, { db }),
    await handlers.listAnnouncements({ query: {} }, { db }),
    await handlers.submissionStatus({ deviceId: 'ownerEgg', ids: [sub.data.submissionId] }, { db }),
  ];
  for (const pub of publics) {
    const json = JSON.stringify(pub);
    for (const leak of ['deviceHash', 'ipHash', 'delistActorType', 'deletedByType', 'ownerEgg', '4.4.4.4', revs[0].deviceHash, revs[0].ipHash]) {
      assert.ok(!json.includes(leak), 'public leak: ' + leak + ' in ' + json);
    }
  }
});

test('owner withdraw pending station/activity: fromStatus + claim release + no fabricated entity id', async () => {
  const db = makeMemoryDb();
  const site = await handlers.submitStation(
    { name: '撤回站', url: 'https://withdraw.example.com', type: 'newapi', deviceId: 'ownerW', _ip: '3.3.3.9' }, deps(db));
  assert.strictEqual(site.data.status, 'pending');
  const claim = (await db.query('stations', { where: { sourceSubmissionId: site.data.submissionId }, limit: 5 })).rows[0];
  assert.ok(claim && claim.status === 'claim');
  const delSite = await handlers.deleteSubmission({ deviceId: 'ownerW', id: site.data.submissionId, _ip: '3.3.3.9' }, { db });
  assert.strictEqual(delSite.ok, true, JSON.stringify(delSite));
  assert.strictEqual(delSite.data.delisted, false);
  assert.strictEqual(await db.getById('stations', claim._id), null, 'claim released');
  let revs = (await db.query('reviews', { where: { action: 'owner_delete' }, limit: 10 })).rows;
  assert.strictEqual(revs.length, 1);
  assert.strictEqual(revs[0].fromStatus, 'pending');
  assert.strictEqual(revs[0].delisted, false);
  assert.strictEqual(revs[0].stationId, claim._id);
  assert.strictEqual(revs[0].activityId, null);

  const actSub = await handlers.submitStation(
    { kind: 'activity', title: '撤回活动', description: '活动说明文字足够长', url: 'https://promo.example.com/w?aff=w1', category: 'welfare', expiresAt: null, deviceId: 'ownerW', _ip: '3.3.3.9' },
    deps(db));
  const delAct = await handlers.deleteSubmission({ deviceId: 'ownerW', id: actSub.data.submissionId, _ip: '3.3.3.9' }, { db });
  assert.strictEqual(delAct.ok, true, JSON.stringify(delAct));
  assert.strictEqual(delAct.data.delisted, false);
  revs = (await db.query('reviews', { where: { action: 'owner_delete' }, limit: 10 })).rows;
  assert.strictEqual(revs.length, 2);
  const actRev = revs.find((r) => r.submissionId === actSub.data.submissionId);
  assert.strictEqual(actRev.fromStatus, 'pending');
  assert.strictEqual(actRev.activityId, null, 'pending activity has no entity row to point at');
  assert.strictEqual(actRev.stationId, null);
});

test('owner delete idempotent: concurrent deletes one audit; legacy delete backfilled on repeat', async () => {
  const db = makeMemoryDb();
  const site = await handlers.submitStation(
    { name: '并发删站', url: 'https://concdel.example.com', type: 'newapi', deviceId: 'ownerC', _ip: '3.3.3.10' }, deps(db));
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: site.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  const both = await Promise.all([
    handlers.deleteSubmission({ deviceId: 'ownerC', id: site.data.submissionId, _ip: '3.3.3.10' }, { db }),
    handlers.deleteSubmission({ deviceId: 'ownerC', id: site.data.submissionId, _ip: '3.3.3.10' }, { db }),
  ]);
  assert.ok(both.every((r) => r.ok), JSON.stringify(both));
  assert.strictEqual(await db.count('reviews', { action: 'owner_delete' }), 1);
  const again = await handlers.deleteSubmission({ deviceId: 'ownerC', id: site.data.submissionId, _ip: '3.3.3.10' }, { db });
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.data.delisted, true, 'repeat truthfully reports entity already owner-delisted');
  assert.strictEqual(await db.count('reviews', { action: 'owner_delete' }), 1);
  const stn = (await db.query('stations', { where: { sourceSubmissionId: site.data.submissionId }, limit: 5 })).rows[0];
  assert.strictEqual(stn.delistActorType, 'owner');

  // legacy row deleted before audit existed (the 支付宝免费鸡蛋 shape):
  // deleted submission + delisted activity, no deleted*/delist* fields, no review
  const db2 = makeMemoryDb();
  const { hmac } = require('../lib/util');
  const legacyAt = '2026-12-23T02:05:00.000Z';
  await db2.insert('submissions', {
    _id: 'sub_legacy', kind: 'activity', title: '支付宝免费鸡蛋', status: 'deleted',
    listedId: 'act_legacy', deviceHash: hmac('test-salt', 'dev:legacyOwner'), ipHash: '',
    createdAt: '2026-12-22T11:43:00.000Z', updatedAt: legacyAt,
  });
  await db2.insert('activities', {
    _id: 'act_legacy', title: '支付宝免费鸡蛋', status: 'delisted',
    sourceSubmissionId: 'sub_legacy', updatedAt: legacyAt,
  });
  // patrol sees the missing audit before any backfill
  let deletedList = await handlers.reviewQueue({ action: 'list', status: 'deleted', adminToken: 'test-admin-token' }, { db: db2 });
  assert.strictEqual(deletedList.data.items.length, 1);
  assert.strictEqual(deletedList.data.items[0].auditPending, true);
  assert.strictEqual(deletedList.data.items[0].actorType, '');
  assert.strictEqual((await handlers.reviewQueue({ action: 'recent_deletes', adminToken: 'test-admin-token' }, { db: db2 })).data.total, 0);
  // owner repeat delete backfills exactly one audit, unknown fields stay unknown
  const backfill = await handlers.deleteSubmission({ deviceId: 'legacyOwner', id: 'sub_legacy', _ip: '4.4.4.9' }, { db: db2 });
  assert.strictEqual(backfill.ok, true, JSON.stringify(backfill));
  const revs = (await db2.query('reviews', { where: { action: 'owner_delete' }, limit: 10 })).rows;
  assert.strictEqual(revs.length, 1);
  assert.strictEqual(revs[0].fromStatus, 'unknown');
  assert.strictEqual(revs[0].delisted, null, 'legacy delist actor unknowable, not fabricated');
  assert.strictEqual(revs[0].deletedAt, legacyAt);
  assert.strictEqual(revs[0].activityId, 'act_legacy');
  deletedList = await handlers.reviewQueue({ action: 'list', status: 'deleted', adminToken: 'test-admin-token' }, { db: db2 });
  assert.strictEqual(deletedList.data.items[0].auditPending, false);
  await handlers.deleteSubmission({ deviceId: 'legacyOwner', id: 'sub_legacy', _ip: '4.4.4.9' }, { db: db2 });
  assert.strictEqual(await db2.count('reviews', { action: 'owner_delete' }), 1);
});

test('owner delete audit write failure: delete still succeeds, auditPending flagged, repeat backfills', async () => {
  const db = makeMemoryDb();
  const site = await handlers.submitStation(
    { name: '审计故障站', url: 'https://auditfail.example.com', type: 'newapi', deviceId: 'ownerF', _ip: '3.3.3.11' }, deps(db));
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: site.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  let failAudit = true;
  const flaky = Object.assign({}, db, {
    insert: async (coll, doc) => {
      if (failAudit && coll === 'reviews' && doc.action === 'owner_delete') throw new Error('reviews insert down');
      return db.insert(coll, doc);
    },
  });
  const del = await handlers.deleteSubmission({ deviceId: 'ownerF', id: site.data.submissionId, _ip: '3.3.3.11' }, { db: flaky });
  assert.strictEqual(del.ok, true, 'audit failure must not report a succeeded delete as failed: ' + JSON.stringify(del));
  assert.strictEqual(del.data.deleted, true);
  assert.strictEqual(del.data.delisted, true);
  assert.strictEqual(del.data.auditPending, true);
  const row = await db.getById('submissions', site.data.submissionId);
  assert.strictEqual(row.status, 'deleted');
  assert.strictEqual(row.ownerDeleteAuditPending, true);
  assert.strictEqual(await db.count('reviews', { action: 'owner_delete' }), 0);
  const deletedList = await handlers.reviewQueue({ action: 'list', status: 'deleted', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(deletedList.data.items[0].auditPending, true);
  assert.strictEqual(deletedList.data.items[0].actorType, 'owner');
  assert.strictEqual(deletedList.data.items[0].fromStatus, 'approved');
  // audit store recovers: repeat delete backfills and clears the flag
  failAudit = false;
  const retry = await handlers.deleteSubmission({ deviceId: 'ownerF', id: site.data.submissionId, _ip: '3.3.3.11' }, { db: flaky });
  assert.strictEqual(retry.ok, true);
  assert.strictEqual(retry.data.auditPending, false);
  assert.strictEqual(await db.count('reviews', { action: 'owner_delete' }), 1);
  assert.strictEqual((await db.getById('submissions', site.data.submissionId)).ownerDeleteAuditPending, false);
});

test('owner delete partial failure heal: repeat re-sweeps still-listed entity + announcements', async () => {
  const db = makeMemoryDb();
  const { hmac } = require('../lib/util');
  const deletedAt = '2026-12-23T02:05:00.000Z';
  // crash shape: status CAS landed, delist/hide/audit never ran
  await db.insert('submissions', {
    _id: 'sub_crash', kind: 'activity', title: '崩溃活动', status: 'deleted',
    listedId: 'act_crash', deviceHash: hmac('test-salt', 'dev:crashOwner'), ipHash: '',
    deletedAt, deletedByType: 'owner', deletedFromStatus: 'approved', ownerDeleteAuditPending: true,
    createdAt: '2026-12-22T11:43:00.000Z', updatedAt: deletedAt,
  });
  await db.insert('activities', {
    _id: 'act_crash', title: '崩溃活动', status: 'listed', sourceSubmissionId: 'sub_crash', updatedAt: deletedAt,
  });
  await db.insert('announcements', {
    _id: 'ann_crash', kind: 'activity', activityId: 'act_crash', stationId: null,
    title: '崩溃活动', content: 'x', status: 'listed', fetchedAt: deletedAt, dedupeKey: 'activity:act_crash',
  });
  const del = await handlers.deleteSubmission({ deviceId: 'crashOwner', id: 'sub_crash', _ip: '4.4.4.10' }, { db });
  assert.strictEqual(del.ok, true, JSON.stringify(del));
  assert.strictEqual(del.data.delisted, true);
  const act = await db.getById('activities', 'act_crash');
  assert.strictEqual(act.status, 'delisted');
  assert.strictEqual(act.delistActorType, 'owner');
  assert.strictEqual((await db.getById('announcements', 'ann_crash')).status, 'hidden');
  const revs = (await db.query('reviews', { where: { action: 'owner_delete' }, limit: 10 })).rows;
  assert.strictEqual(revs.length, 1);
  assert.strictEqual(revs[0].fromStatus, 'approved');
  assert.strictEqual(revs[0].delisted, true);
  assert.strictEqual(revs[0].deletedAt, deletedAt);
});

test('admin delist stamps delistActorType=admin (distinguishable from owner delete)', async () => {
  const db = makeMemoryDb();
  const site = await handlers.submitStation(
    { name: '管理员下架站', url: 'https://admindelist.example.com', type: 'newapi', deviceId: 'ownerA', _ip: '3.3.3.12' }, deps(db));
  const appr = await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: site.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  const delist = await handlers.reviewQueue(
    { action: 'delist', adminToken: 'test-admin-token', stationId: appr.data.listedId, rationale: '违规下架' }, { db });
  assert.strictEqual(delist.ok, true, JSON.stringify(delist));
  const stn = await db.getById('stations', appr.data.listedId);
  assert.strictEqual(stn.status, 'delisted');
  assert.ok(stn.delistedAt);
  assert.strictEqual(stn.delistActorType, 'admin');
  assert.strictEqual(stn.delistReason, 'admin_delist');
  assert.strictEqual(await db.count('reviews', { action: 'owner_delete' }), 0);
});

test('reviewQueue list carries latest review rationale for patrol detail reports', async () => {
  const db = makeMemoryDb();
  const bad = await handlers.submitStation(
    { name: '明细拒绝站', url: 'https://detail-reject.example.com', type: 'newapi', deviceId: 'devDR', _ip: '3.3.3.20' }, deps(db));
  assert.strictEqual(bad.ok, true, JSON.stringify(bad));
  const rej = await handlers.reviewQueue(
    { action: 'reject', adminToken: 'test-admin-token', submissionId: bad.data.submissionId, reviewer: 'muse', rationale: '重复投稿' }, { db });
  assert.strictEqual(rej.ok, true, JSON.stringify(rej));
  const good = await handlers.submitStation(
    { name: '明细通过站', url: 'https://detail-approve.example.com', type: 'newapi', deviceId: 'devDA', _ip: '3.3.3.21' }, deps(db));
  const appr = await handlers.reviewQueue(
    { action: 'approve', adminToken: 'test-admin-token', submissionId: good.data.submissionId, reviewer: 'muse', rationale: '验站全过' }, { db });
  assert.strictEqual(appr.ok, true, JSON.stringify(appr));
  const rejected = await handlers.reviewQueue(
    { action: 'list', status: 'rejected', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(rejected.data.items[0].reviewAction, 'reject');
  assert.strictEqual(rejected.data.items[0].reviewer, 'muse');
  assert.strictEqual(rejected.data.items[0].rationale, '重复投稿');
  assert.ok(rejected.data.items[0].reviewedAt);
  const approved = await handlers.reviewQueue(
    { action: 'list', status: 'approved', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(approved.data.items[0].reviewAction, 'approve');
  assert.strictEqual(approved.data.items[0].rationale, '验站全过');
});

test('下架/拒绝原因回传投稿人 submissionStatus.reviewReason', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: '原因站', url: 'https://reason-site.com', type: 'newapi', deviceId: 'devReason', _ip: '4.4.4.4' }, deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  const listed = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  await handlers.reviewQueue({ action: 'delist', adminToken: 'test-admin-token', stationId: listed.id, rationale: '邮箱注册已关闭，普通用户无法注册' }, { db });
  let st = await handlers.submissionStatus({ deviceId: 'devReason', ids: [sub.data.submissionId] }, { db });
  assert.strictEqual(st.data.items[0].status, 'delisted');
  assert.strictEqual(st.data.items[0].reviewReason, '邮箱注册已关闭，普通用户无法注册');
  assert.ok(st.data.items[0].message.includes('邮箱注册已关闭'));
  // 旧下架（实体无 delistReasonText，如 12300）回查 reviews 留痕
  const ent = await db.getById('stations', listed.id);
  await db.update('stations', listed.id, { delistReasonText: '' });
  st = await handlers.submissionStatus({ deviceId: 'devReason', ids: [sub.data.submissionId] }, { db });
  assert.strictEqual(st.data.items[0].reviewReason, '邮箱注册已关闭，普通用户无法注册');
  // 拒绝原因
  const sub2 = await handlers.submitStation(
    { name: '拒绝站', url: 'https://rej-site.org', type: 'newapi', deviceId: 'devReason2', _ip: '4.4.4.5' }, deps(db));
  assert.strictEqual(sub2.ok, true, JSON.stringify(sub2));
  await handlers.reviewQueue({ action: 'reject', adminToken: 'test-admin-token', submissionId: sub2.data.submissionId, reviewer: 'muse', rationale: '邀请链接异域，疑似钓鱼' }, { db });
  st = await handlers.submissionStatus({ deviceId: 'devReason2', ids: [sub2.data.submissionId] }, { db });
  assert.strictEqual(st.data.items[0].status, 'rejected');
  assert.strictEqual(st.data.items[0].reviewReason, '邀请链接异域，疑似钓鱼');
  assert.ok(st.data.items[0].message.includes('邀请链接异域'));
});

test('下架/拒绝原因只写原因不写拍板人，amend_reason 同步实体与留痕', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: '拍板文案站', url: 'https://decider-site.com', type: 'newapi', deviceId: 'devDecider', _ip: '4.4.4.6' }, deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  const listed = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  // Write-time stripping: attribution never reaches entity or trace.
  await handlers.reviewQueue({ action: 'delist', adminToken: 'test-admin-token', stationId: listed.id,
    rationale: '邮箱注册已关闭，普通用户无法注册（实打开邀请链接核查：仅剩 OIDC 第三方注册，哥哥 2026-12-23 拍板下架）' }, { db });
  let ent = await db.getById('stations', listed.id);
  assert.strictEqual(ent.delistReasonText, '邮箱注册已关闭，普通用户无法注册');
  let revs = await db.query('reviews', { where: { stationId: listed.id, action: 'delist' } });
  assert.strictEqual(revs.rows[0].rationale, '邮箱注册已关闭，普通用户无法注册');
  let st = await handlers.submissionStatus({ deviceId: 'devDecider', ids: [sub.data.submissionId] }, { db });
  assert.strictEqual(st.data.items[0].message, '已下架：邮箱注册已关闭，普通用户无法注册');
  // Legacy row carrying the attribution: read-time stripping for submitter.
  await db.update('stations', listed.id,
    { delistReasonText: '邮箱注册已关闭，普通用户无法注册（哥哥拍板下架）' });
  st = await handlers.submissionStatus({ deviceId: 'devDecider', ids: [sub.data.submissionId] }, { db });
  assert.strictEqual(st.data.items[0].reviewReason, '邮箱注册已关闭，普通用户无法注册');
  // amend_reason rewrites entity + trace + submission to the clean reason.
  const amend = await handlers.reviewQueue({ action: 'amend_reason', adminToken: 'test-admin-token',
    submissionId: sub.data.submissionId, rationale: '邮箱注册已关闭，普通用户无法注册，哥哥拍板下架' }, { db });
  assert.strictEqual(amend.ok, true, JSON.stringify(amend));
  assert.strictEqual(amend.data.rationale, '邮箱注册已关闭，普通用户无法注册');
  assert.strictEqual(amend.data.entityUpdated, 1);
  assert.strictEqual(amend.data.reviewsUpdated, 1);
  ent = await db.getById('stations', listed.id);
  assert.strictEqual(ent.delistReasonText, '邮箱注册已关闭，普通用户无法注册');
  revs = await db.query('reviews', { where: { stationId: listed.id, action: 'delist' } });
  assert.strictEqual(revs.rows[0].rationale, '邮箱注册已关闭，普通用户无法注册');
  assert.ok(revs.rows[0].rationaleAmendedAt);
  // Reject attribution stripped; attribution-only reason refused.
  const sub2 = await handlers.submitStation(
    { name: '拍板拒绝站', url: 'https://decider-rej.com', type: 'newapi', deviceId: 'devDecider2', _ip: '4.4.4.7' }, deps(db));
  await handlers.reviewQueue({ action: 'reject', adminToken: 'test-admin-token', submissionId: sub2.data.submissionId,
    reviewer: 'muse', rationale: '邀请链接异域，疑似钓鱼，哥哥拍板拒绝' }, { db });
  st = await handlers.submissionStatus({ deviceId: 'devDecider2', ids: [sub2.data.submissionId] }, { db });
  assert.strictEqual(st.data.items[0].reviewReason, '邀请链接异域，疑似钓鱼');
  const sub3 = await handlers.submitStation(
    { name: '只有拍板站', url: 'https://decider-only.com', type: 'newapi', deviceId: 'devDecider3', _ip: '4.4.4.8' }, deps(db));
  const bad = await handlers.reviewQueue({ action: 'reject', adminToken: 'test-admin-token', submissionId: sub3.data.submissionId,
    reviewer: 'muse', rationale: '哥哥拍板拒绝' }, { db });
  assert.strictEqual(bad.ok, false);
});

test('mine 找回: 按 deviceId 拉本人全部投稿, 不回他人/已删/内部字段', async () => {
  const db = makeMemoryDb();
  const a = await handlers.submitStation(
    { name: '找回站', url: 'https://recover-site.org', type: 'newapi', stationKind: 'charity', inviteUrl: 'https://recover-site.org/register?aff=me1', remark: '长注册码备注', deviceId: 'devMineRecover1', clientSubmissionId: 'cs-mine-0001', _ip: '6.6.6.1' }, deps(db));
  assert.strictEqual(a.ok, true, JSON.stringify(a));
  const b = await handlers.submitStation(
    { kind: 'activity', title: '找回活动', description: '活动说明足够长', url: 'https://promo-recover.example.com/invite?aff=me2', remark: '活动备注', deviceId: 'devMineRecover1', clientSubmissionId: 'cs-mine-0002', _ip: '6.6.6.2' }, deps(db));
  assert.strictEqual(b.ok, true, JSON.stringify(b));
  const other = await handlers.submitStation(
    { name: '他人站', url: 'https://other-mine.org', type: 'newapi', deviceId: 'devSomeoneElse', _ip: '6.6.6.3' }, deps(db));
  assert.strictEqual(other.ok, true, JSON.stringify(other));
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: a.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });

  const mine = await handlers.submissionStatus({ deviceId: 'devMineRecover1', mode: 'mine' }, { db });
  assert.strictEqual(mine.ok, true, JSON.stringify(mine));
  assert.strictEqual(mine.data.items.length, 2);
  const st = mine.data.items.find((i) => i.submissionId === a.data.submissionId);
  assert.strictEqual(st.status, 'listed');
  assert.strictEqual(st.name, '找回站');
  assert.strictEqual(st.type, 'newapi');
  assert.strictEqual(st.stationKind, 'charity');
  assert.strictEqual(st.inviteUrl, 'https://recover-site.org/register?aff=me1');
  assert.strictEqual(st.remark, '长注册码备注');
  assert.strictEqual(st.clientSubmissionId, 'cs-mine-0001');
  assert.ok(st.createdAt);
  assert.strictEqual(typeof st.registerCount, 'number');
  const act = mine.data.items.find((i) => i.submissionId === b.data.submissionId);
  assert.strictEqual(act.kind, 'activity');
  assert.strictEqual(act.description, '活动说明足够长');
  assert.strictEqual(act.remark, '活动备注');
  for (const it of mine.data.items) {
    assert.strictEqual(it.ipHash, undefined);
    assert.strictEqual(it.deviceHash, undefined);
    assert.strictEqual(it.verifyReport, undefined);
  }
  // 他人 deviceId 只回自己的; 不存在的 deviceId 回空, 不泄露存在性
  const others = await handlers.submissionStatus({ deviceId: 'devSomeoneElse', mode: 'mine' }, { db });
  assert.strictEqual(others.data.items.length, 1);
  assert.strictEqual(others.data.items[0].name, '他人站');
  const nobody = await handlers.submissionStatus({ deviceId: 'devNeverSeen123', mode: 'mine' }, { db });
  assert.strictEqual(nobody.ok, true);
  assert.deepStrictEqual(nobody.data.items, []);
  // 本人删除后 mine 不复活
  const del = await handlers.deleteSubmission({ deviceId: 'devMineRecover1', id: b.data.submissionId }, { db });
  assert.strictEqual(del.ok, true, JSON.stringify(del));
  const after = await handlers.submissionStatus({ deviceId: 'devMineRecover1', mode: 'mine' }, { db });
  assert.strictEqual(after.data.items.length, 1);
  assert.strictEqual(after.data.items[0].submissionId, a.data.submissionId);
});

test('mine 找回: dev-anon 全面拒绝 (C07: submit/mine/ids 都拒)', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: '匿名站', url: 'https://anon-site.org', type: 'newapi', deviceId: 'dev-anon', _ip: '6.6.7.1' }, deps(db));
  assert.strictEqual(sub.ok, false, JSON.stringify(sub));
  assert.strictEqual(sub.error.code, 'device_id_unavailable');
  const mine = await handlers.submissionStatus({ deviceId: 'dev-anon', mode: 'mine' }, { db });
  assert.strictEqual(mine.ok, false);
  assert.strictEqual(mine.error.code, 'device_id_unavailable');
  const byId = await handlers.submissionStatus({ deviceId: 'dev-anon', ids: ['whatever'] }, { db });
  assert.strictEqual(byId.ok, false);
  assert.strictEqual(byId.error.code, 'device_id_unavailable');
});

test('announcement markdown cleaned: title from heading, no raw markers', () => {
  const { normaliseItems, cleanAnnouncementText, announcementTitle } = require('../lib/announcements');
  const raw = '# AiCode\n\n**AiCode** 是运行在 Android 上的通用 AI。\n\n- **本地开发**：内置终端\n- 开源：[github.com/jieapi/aicode](https://github.com/jieapi/aicode)';
  const it = normaliseItems(raw, { _id: 's1', name: 'AIcodex' })[0];
  assert.strictEqual(it.title, 'AiCode');
  assert.ok(!/[#*]/.test(it.content) && !it.content.includes(']('));
  assert.ok(it.content.includes('· 本地开发：内置终端'));
  assert.ok(it.content.includes('https://github.com/jieapi/aicode'));
  // legacy stored title (first 40 chars of raw markdown) cleans to heading
  assert.strictEqual(announcementTitle('# AiCode **AiCode** 是运行在 Android 上的通用 AI', raw), 'AiCode');
  // long titles truncated with ellipsis at 60
  assert.ok(announcementTitle('长'.repeat(100), 'x').length <= 60);
  assert.strictEqual(cleanAnnouncementText('## 使用须知\n\n- **禁止批量注册。**'), '使用须知\n\n· 禁止批量注册。');
});

test('announcement summary + long intro summary-only + review gate', async () => {
  const { normaliseItems, announcementSummary } = require('../lib/announcements');
  const longRaw = '# 产品介绍\n\n' + '这是很长的产品介绍段落，介绍功能与卖点。'.repeat(60);
  const longIt = normaliseItems(longRaw, { _id: 's9', name: '长广告站' })[0];
  assert.ok(longIt.content.length <= 90, 'long intro stored summary only: ' + longIt.content.length);
  assert.ok(announcementSummary('标题', '标题\n正文第一句。' + '后续。'.repeat(50)).length <= 90);

  const db = makeMemoryDb();
  await db.insert('stations', { _id: 'st_ann', name: '公告站', url: 'https://ann.example.com', status: 'listed' });
  const short = '维护通知\n今晚 2 点维护一小时，期间暂停注册。' + '请提前保存密钥。'.repeat(10);
  await db.insert('announcements', { _id: 'ann_p', kind: 'station', stationId: 'st_ann', stationName: '公告站',
    title: '维护通知', content: short, status: 'pending_review', fetchedAt: new Date().toISOString() });
  await db.insert('announcements', { _id: 'ann_long', kind: 'station', stationId: 'st_ann', stationName: '公告站',
    title: '产品介绍', content: '长'.repeat(900), status: 'listed', fetchedAt: new Date().toISOString() });
  // pending not public; listed long serves summary only even in detail
  let pub = await handlers.listAnnouncements({ query: {} }, { db });
  assert.ok(!pub.data.items.some((i) => i.id === 'ann_p'), 'pending must not be public');
  const longPub = pub.data.items.find((i) => i.id === 'ann_long');
  assert.ok(longPub.summary.length <= 90 && longPub.content.length <= 90 && longPub.truncated);
  const longDetail = await handlers.listAnnouncements({ query: { id: 'ann_long' } }, { db });
  assert.ok(longDetail.data.items[0].content.length <= 90, 'long detail summary only');
  // patrol list + approve -> public with summary, detail full
  const pend = await handlers.reviewQueue({ action: 'ann_list', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(pend.data.total, 1);
  assert.strictEqual(pend.data.items[0].id, 'ann_p');
  const ap = await handlers.reviewQueue({ action: 'ann_approve', announcementId: 'ann_p', rationale: '短公告属实', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(ap.ok, true, JSON.stringify(ap));
  pub = await handlers.listAnnouncements({ query: {} }, { db });
  const item = pub.data.items.find((i) => i.id === 'ann_p');
  assert.ok(item && item.summary.length <= 90 && item.content === item.summary && item.hasMore);
  const detail = await handlers.listAnnouncements({ query: { id: 'ann_p' } }, { db });
  assert.ok(detail.data.items[0].content.length > 90, 'short detail full text');
  // reject listed long ad -> gone from public
  const rj = await handlers.reviewQueue({ action: 'ann_reject', announcementId: 'ann_long', rationale: '长产品介绍，非公告', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(rj.ok, true, JSON.stringify(rj));
  pub = await handlers.listAnnouncements({ query: {} }, { db });
  assert.ok(!pub.data.items.some((i) => i.id === 'ann_long'));
});

test('官方名上架：system_name 为展示名，投稿名保留', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: '投稿随便名', url: 'https://official.example.com', type: 'newapi', stationKind: 'charity', deviceId: 'devOff', _ip: '6.6.6.6' }, deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  const q = await handlers.reviewQueue({ action: 'list', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(q.data.items[0].officialName, 'Demo站');
  assert.strictEqual(q.data.items[0].submittedName, '投稿随便名');
  await handlers.reviewQueue({ action: 'approve', adminToken: 'test-admin-token', submissionId: sub.data.submissionId, reviewer: 'muse', rationale: 'ok' }, { db });
  const listed = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  assert.strictEqual(listed.name, 'Demo站');
  assert.strictEqual(listed.officialName, 'Demo站');
  assert.strictEqual(listed.submittedName, '投稿随便名');
  const st = await handlers.submissionStatus({ deviceId: 'devOff', mode: 'mine' }, { db });
  assert.strictEqual(st.data.items[0].officialName, 'Demo站');
  assert.strictEqual(st.data.items[0].submittedName, '投稿随便名');
  // 旧已上架行只有 systemName：读时即以官方名展示
  await db.insert('stations', { name: '旧投稿名', systemName: '旧官方名', url: 'https://legacy-off.example.com', type: 'newapi', status: 'listed', listedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const all = (await handlers.listStations({ query: {} }, { db })).data.items;
  const legacy = all.find((x) => x.url.includes('legacy-off'));
  assert.strictEqual(legacy.name, '旧官方名');
  assert.strictEqual(legacy.submittedName, '旧投稿名');
});

test('无邀请去注册 registerUrl=/register + 官方名回填 mengmaai', async () => {
  const db = makeMemoryDb();
  await db.insert('stations', { _id: 'st_meng', name: 'mengmaai', submittedName: 'mengmaai',
    url: 'https://mengmaai.pro/', type: 'unknown', stationKind: 'charity', inviteUrl: '',
    status: 'listed', listedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  await db.insert('stations', { _id: 'st_inv', name: '有邀请站', url: 'https://inv.example.com/',
    type: 'newapi', stationKind: 'charity', inviteUrl: 'https://inv.example.com/register?aff=abc',
    status: 'listed', listedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  let items = (await handlers.listStations({ query: {} }, { db })).data.items;
  const meng = items.find((x) => x.id === 'st_meng');
  assert.strictEqual(meng.registerUrl, 'https://mengmaai.pro/register');
  assert.strictEqual(meng.hasInvite, false);
  const inv = items.find((x) => x.id === 'st_inv');
  assert.strictEqual(inv.registerUrl, 'https://inv.example.com/register?aff=abc');
  assert.strictEqual(inv.hasInvite, true);
  const bf = await handlers.reviewQueue({ action: 'set_official_name', adminToken: 'test-admin-token',
    stationId: 'st_meng', officialName: 'MengMa AI 生图', rationale: '官方名回填' }, { db });
  assert.strictEqual(bf.ok, true, JSON.stringify(bf));
  items = (await handlers.listStations({ query: {} }, { db })).data.items;
  const after = items.find((x) => x.id === 'st_meng');
  assert.strictEqual(after.name, 'MengMa AI 生图');
  assert.strictEqual(after.officialName, 'MengMa AI 生图');
  assert.strictEqual(after.submittedName, 'mengmaai');
  assert.strictEqual(after.registerUrl, 'https://mengmaai.pro/register');
});
