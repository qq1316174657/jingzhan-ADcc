'use strict';
/* 投稿编辑重审专项（用户拍板 2026-12-24）：旧内容不先下架，新内容隔离
   待审；通过瞬间原子替换，拒绝旧版原样保留；注册次数全程保留接续，
   待审期间新增注册继续累计到同一投稿。 */
process.env.COMMUNITY_DB = 'memory';
process.env.COMMUNITY_ADMIN_TOKEN = 'test-admin-token';
process.env.COMMUNITY_HUMAN_TOKEN = 'test-human-token';
process.env.COMMUNITY_IP_SALT = 'test-salt';
delete process.env.COMMUNITY_AUTO_APPROVE;
const { test } = require('node:test');
const assert = require('node:assert');
const { makeMemoryDb } = require('../lib/db');
const handlers = require('../lib/handlers');

const OFFICIAL = {
  'demo.example.com': 'Demo站',
  'new.other-example.com': '新官方站',
  'other.example.com': 'Other站',
};
function stubFetch(url) {
  const u = String(url);
  const host = new URL(u).hostname;
  const json = (status, obj) => Promise.resolve({
    status, headers: new Map(), text: async () => JSON.stringify(obj),
  });
  if (u.endsWith('/api/status')) {
    return json(200, { success: true, data: { system_name: OFFICIAL[host] || 'Demo站', register_enabled: true, email_verification: true, github_oauth: true, version: 'v0.9.0', quota_per_unit: 500000 } });
  }
  if (u.endsWith('/api/notice')) return json(200, { success: true, data: '维护通知' });
  if (u.endsWith('/v1/models')) return json(401, { error: { message: 'unauthorized' } });
  if (u.endsWith('/api/v1/settings/public')) return json(404, { code: 404, message: 'not found' });
  return Promise.resolve({
    status: 200, headers: new Map(),
    text: async () => '<html><title>' + (OFFICIAL[host] || 'Demo') + '</title>欢迎注册使用</html>',
  });
}
const deps = (db) => ({ db, fetchImpl: stubFetch, skipDnsCheck: true });
const exp = (d) => new Date(Date.now() + (d || 7) * 86400e3).toISOString();
const ADMIN = { adminToken: 'test-admin-token' };

async function submitStationListed(db, over) {
  const r = await handlers.submitStation(Object.assign({
    name: 'Demo站', url: 'https://demo.example.com', type: 'newapi',
    stationKind: 'charity', inviteUrl: 'https://demo.example.com/register?aff=u1',
    remark: '旧备注', note: '签到方式：网页签到', deviceId: 'dev-owner', _ip: '1.2.3.4',
  }, over || {}), deps(db));
  assert.strictEqual(r.data && r.data.status, 'listed', JSON.stringify(r));
  return r.data.submissionId;
}
async function submitActivityListed(db, over) {
  const r = await handlers.submitStation(Object.assign({
    kind: 'activity', title: '旧活动标题', description: '邀请注册得额度，旧说明',
    url: 'https://promo.example.com/invite?aff=u1', remark: '旧活动备注',
    expiresAt: exp(7), deviceId: 'dev-owner', _ip: '2.2.2.2',
  }, over || {}), deps(db));
  assert.strictEqual(r.data && r.data.status, 'listed', JSON.stringify(r));
  return r.data.submissionId;
}
function editStation(db, id, over) {
  return handlers.submitStation(Object.assign({
    editSubmissionId: id, name: 'Demo站改名', url: 'https://demo.example.com',
    type: 'newapi', stationKind: 'paid',
    inviteUrl: 'https://demo.example.com/register?aff=u2', remark: '新备注', note: '签到方式：接口签到',
    deviceId: 'dev-owner', _ip: '1.2.3.4',
  }, over || {}), deps(db));
}
async function mineItem(db, deviceId) {
  const r = await handlers.submissionStatus(
    { deviceId: deviceId || 'dev-owner', mode: 'mine' }, { db });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  return r.data.items[0];
}
async function click(db, kind, id, deviceId, ip) {
  const r = await handlers.registerClick(
    { kind, id, deviceId, _ip: ip || '9.9.9.1' }, { db });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  return r.data;
}

test('已上架站点编辑自动全过→原子替换，注册次数不变', async () => {
  const db = makeMemoryDb();
  const id = await submitStationListed(db);
  const before = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  await click(db, 'station', before.id, 'dev-a', '9.9.9.1');
  await click(db, 'station', before.id, 'dev-b', '9.9.9.2');
  const ed = await editStation(db, id, { remark: '开放注册了' });
  assert.strictEqual(ed.ok, true, JSON.stringify(ed));
  assert.strictEqual(ed.data.status, 'listed', JSON.stringify(ed));
  assert.strictEqual(ed.data.edited, true);
  const after = (await handlers.listStations({ query: {} }, { db })).data;
  assert.strictEqual(after.total, 1);
  assert.strictEqual(after.items[0].submittedName, 'Demo站改名');
  assert.strictEqual(after.items[0].officialName, 'Demo站');
  assert.strictEqual(after.items[0].stationKind, 'paid');
  assert.strictEqual(after.items[0].inviteUrl, 'https://demo.example.com/register?aff=u2');
  assert.strictEqual(after.items[0].remark, '开放注册了', '编辑备注落到上架实体');
  assert.strictEqual(after.items[0].note, '签到方式：接口签到', '编辑说明落到上架实体且与备注分开');
  assert.strictEqual(after.items[0].registerCount, 2, '替换前后注册次数不变');
  const mine = await mineItem(db);
  assert.strictEqual(mine.status, 'listed');
  assert.strictEqual(mine.registerCount, 2);
  assert.ok(!mine.editStatus, '替换后无待审编辑残留');
});

test('编辑待审（异域邀请转人工）旧版仍展示，待审注册累计，通过后替换接续', async () => {
  const db = makeMemoryDb();
  const id = await submitStationListed(db);
  const before = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  await click(db, 'station', before.id, 'dev-a', '9.9.9.1');
  // 换网址 + 异域邀请：转人工，旧版照常展示
  const ed = await editStation(db, id, {
    name: '新站投稿名', url: 'https://new.other-example.com',
    inviteUrl: 'https://phish.example.net/register?aff=x', remark: '待审新备注',
  });
  assert.strictEqual(ed.ok, true, JSON.stringify(ed));
  assert.strictEqual(ed.data.status, 'listed', '旧版仍上架：' + JSON.stringify(ed));
  assert.strictEqual(ed.data.editStatus, 'needs_human');
  const during = (await handlers.listStations({ query: {} }, { db })).data;
  assert.strictEqual(during.total, 1);
  assert.strictEqual(during.items[0].url, 'https://demo.example.com', '待审期间展示旧版');
  assert.strictEqual(during.items[0].remark, '旧备注');
  assert.strictEqual(during.items[0].registerCount, 1);
  // 审核队列可见新旧对比要点
  const queue = await handlers.reviewQueue(
    Object.assign({ action: 'list' }, ADMIN), { db });
  assert.strictEqual(queue.data.total, 1, JSON.stringify(queue.data));
  const q = queue.data.items[0];
  assert.strictEqual(q.isEdit, true);
  assert.strictEqual(q.edit.old.url, 'https://demo.example.com');
  assert.strictEqual(q.edit.new.url, 'https://new.other-example.com');
  assert.ok(q.edit.changedFields.includes('url'));
  // 我的投稿：已上架 + 编辑待人工，预填底为待审版
  const mine = await mineItem(db);
  assert.strictEqual(mine.status, 'listed');
  assert.strictEqual(mine.editStatus, 'needs_human');
  assert.strictEqual(mine.pendingEdit.url, 'https://new.other-example.com');
  assert.strictEqual(mine.registerCount, 1);
  // 待审期间新增注册继续累计到同一投稿
  const c2 = await click(db, 'station', before.id, 'dev-b', '9.9.9.2');
  assert.strictEqual(c2.registerCount, 2);
  // Muse 不能放行异域邀请，人工可以
  const museTry = await handlers.reviewQueue(Object.assign({
    action: 'approve', submissionId: id, reviewer: 'muse', rationale: '核查通过',
  }, ADMIN), { db });
  assert.strictEqual(museTry.ok, false, JSON.stringify(museTry));
  const humanOk = await handlers.reviewQueue(Object.assign({
    action: 'approve', submissionId: id, reviewer: 'human',
    humanToken: 'test-human-token', rationale: '已核实邀请链接属实',
  }, ADMIN), { db });
  assert.strictEqual(humanOk.ok, true, JSON.stringify(humanOk));
  const after = (await handlers.listStations({ query: {} }, { db })).data;
  assert.strictEqual(after.total, 1, '替换后只剩新版一家');
  assert.strictEqual(after.items[0].url, 'https://new.other-example.com');
  assert.strictEqual(after.items[0].officialName, '新官方站', '官方名随新内容更新');
  assert.strictEqual(after.items[0].remark, '待审新备注');
  assert.strictEqual(after.items[0].registerCount, 2, '待审期间新增注册不丢');
  // 替换后新注册接续累计
  const c3 = await click(db, 'station', after.items[0].id, 'dev-c', '9.9.9.3');
  assert.strictEqual(c3.registerCount, 3);
  const listed2 = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  assert.strictEqual(listed2.registerCount, 3);
  assert.strictEqual((await mineItem(db)).registerCount, 3);
});

test('编辑被拒绝旧版原样保留，原因回投稿人，可再编辑', async () => {
  const db = makeMemoryDb();
  const id = await submitStationListed(db);
  const ed = await editStation(db, id, {
    inviteUrl: 'https://phish.example.net/register?aff=x', remark: '可疑新备注',
  });
  assert.strictEqual(ed.data.editStatus, 'needs_human');
  const rej = await handlers.reviewQueue(Object.assign({
    action: 'reject', submissionId: id, reviewer: 'muse',
    rationale: '邀请链接域名与站点不一致，无法核实',
  }, ADMIN), { db });
  assert.strictEqual(rej.ok, true, JSON.stringify(rej));
  const listed = (await handlers.listStations({ query: {} }, { db })).data;
  assert.strictEqual(listed.total, 1);
  assert.strictEqual(listed.items[0].remark, '旧备注', '拒绝后旧版原样保留');
  assert.strictEqual(listed.items[0].inviteUrl, 'https://demo.example.com/register?aff=u1');
  const mine = await mineItem(db);
  assert.strictEqual(mine.status, 'listed');
  assert.strictEqual(mine.editStatus, 'rejected');
  assert.match(mine.editReviewReason, /邀请链接域名与站点不一致/);
  assert.doesNotMatch(mine.editReviewReason, /拍板|哥哥/);
  // 再编辑（改回同域）:人工拒绝过,不自动上架,转人工审核,旧版保留
  const ed2 = await editStation(db, id, { remark: '修正后备注' });
  assert.strictEqual(ed2.data.editStatus, 'needs_human', JSON.stringify(ed2));
  const after = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  assert.strictEqual(after.remark, '旧备注');
});

test('编辑归属校验：他人/deviceId缺失/dev-anon/改kind 全拒，旧版不动', async () => {
  const db = makeMemoryDb();
  const id = await submitStationListed(db);
  const other = await editStation(db, id, { deviceId: 'dev-other' });
  assert.strictEqual(other.ok, false);
  assert.strictEqual(other.statusCode, 404, JSON.stringify(other));
  const anon = await editStation(db, id, { deviceId: 'dev-anon' });
  assert.strictEqual(anon.ok, false);
  const noDev = await handlers.submitStation({
    editSubmissionId: id, name: 'Demo站改名', url: 'https://demo.example.com',
    type: 'newapi', stationKind: 'charity', _ip: '1.2.3.4',
  }, deps(db));
  assert.strictEqual(noDev.ok, false);
  const kindSwap = await handlers.submitStation({
    editSubmissionId: id, kind: 'activity', title: '活动标题啊',
    description: '活动说明内容', url: 'https://promo.example.com/x',
    deviceId: 'dev-owner', _ip: '1.2.3.4',
  }, deps(db));
  assert.strictEqual(kindSwap.ok, false);
  const listed = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  assert.strictEqual(listed.remark, '旧备注');
  assert.ok(!(await mineItem(db)).editStatus);
});

test('编辑复扫拦截：违禁词/密钥直接拒且不进待审，旧版不动', async () => {
  const db = makeMemoryDb();
  const id = await submitStationListed(db);
  const prof = await editStation(db, id, { remark: '傻逼站长' });
  assert.strictEqual(prof.ok, false, JSON.stringify(prof));
  const secret = await editStation(db, id, { remark: 'key: sk-1234567890abcdefghij' });
  assert.strictEqual(secret.ok, false, JSON.stringify(secret));
  const mine = await mineItem(db);
  assert.strictEqual(mine.status, 'listed');
  assert.ok(!mine.editStatus, '复扫拦截不留待审版');
  assert.strictEqual(
    (await handlers.listStations({ query: {} }, { db })).data.items[0].remark, '旧备注');
  const queue = await handlers.reviewQueue(Object.assign({ action: 'list' }, ADMIN), { db });
  assert.strictEqual(queue.data.total, 0);
});

test('活动编辑待审旧版展示（短链转人工），通过替换，次数保留', async () => {
  const db = makeMemoryDb();
  const id = await submitActivityListed(db);
  const before = (await handlers.listActivities({ query: {} }, { db })).data.items[0];
  await click(db, 'activity', before.id, 'dev-a', '9.9.9.1');
  const ed = await handlers.submitStation({
    editSubmissionId: id, kind: 'activity', title: '新活动标题',
    description: '新活动说明内容', url: 'https://bit.ly/abc123',
    inviteCode: 'CODE1234', remark: '新活动备注', expiresAt: exp(14),
    deviceId: 'dev-owner', _ip: '2.2.2.2',
  }, deps(db));
  assert.strictEqual(ed.ok, true, JSON.stringify(ed));
  assert.strictEqual(ed.data.status, 'listed');
  assert.strictEqual(ed.data.editStatus, 'needs_human', '短链转人工');
  const during = (await handlers.listActivities({ query: {} }, { db })).data;
  assert.strictEqual(during.total, 1);
  assert.strictEqual(during.items[0].title, '旧活动标题', '待审期间旧活动照常展示');
  assert.strictEqual(during.items[0].registerCount, 1);
  const ok = await handlers.reviewQueue(Object.assign({
    action: 'approve', submissionId: id, reviewer: 'muse',
    rationale: '已核实短链去向为活动页',
  }, ADMIN), { db });
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  const after = (await handlers.listActivities({ query: {} }, { db })).data;
  assert.strictEqual(after.total, 1);
  assert.strictEqual(after.items[0].title, '新活动标题');
  assert.strictEqual(after.items[0].inviteCode, 'CODE1234');
  assert.strictEqual(after.items[0].registerCount, 1, '活动注册次数保留');
  const anns = await handlers.listAnnouncements({ query: {} }, { db });
  assert.ok(anns.data.items.some((a) => a.title === '新活动标题'), '公告同步新标题');
  assert.ok(!anns.data.items.some((a) => a.title === '旧活动标题'), '旧公告不残留');
});

test('待审/已拒绝投稿编辑重跑全流程（无旧上架版时原地重审）', async () => {
  const db = makeMemoryDb();
  // 异域邀请 -> needs_human；编辑改回同域 -> 自动上架
  const sub = await handlers.submitStation({
    name: 'Demo站', url: 'https://demo.example.com', type: 'newapi',
    stationKind: 'charity', inviteUrl: 'https://phish.example.net/register?aff=x',
    deviceId: 'dev-owner', _ip: '1.2.3.4',
  }, deps(db));
  assert.strictEqual(sub.data.status, 'needs_human', JSON.stringify(sub));
  const ed = await editStation(db, sub.data.submissionId, { remark: '修正邀请后备注' });
  assert.strictEqual(ed.data.status, 'listed', JSON.stringify(ed));
  assert.strictEqual(
    (await handlers.listStations({ query: {} }, { db })).data.items[0].remark, '修正邀请后备注');
  // 已拒绝活动编辑 -> 重审上架
  const act = await handlers.submitStation({
    kind: 'activity', title: '刷单返利活动', description: '稳赚不赔快来参加',
    url: 'https://scam.example.com/', expiresAt: exp(7),
    deviceId: 'dev-owner', _ip: '2.2.2.2',
  }, deps(db));
  assert.strictEqual(act.data.status, 'needs_human');
  await handlers.reviewQueue(Object.assign({
    action: 'reject', submissionId: act.data.submissionId, reviewer: 'muse',
    rationale: '活动内容命中广告钓鱼规则',
  }, ADMIN), { db });
  const edAct = await handlers.submitStation({
    editSubmissionId: act.data.submissionId, kind: 'activity',
    title: '正规活动标题', description: '邀请注册得额度说明',
    url: 'https://promo.example.com/invite?aff=u9', expiresAt: exp(7),
    deviceId: 'dev-owner', _ip: '2.2.2.2',
  }, deps(db));
  // 人工(muse)拒绝过的投稿编辑后不得自动上架,须再人工审核
  assert.strictEqual(edAct.data.status, 'needs_human', JSON.stringify(edAct));
  assert.strictEqual((await handlers.listActivities({ query: {} }, { db })).data.total, 0);
});

test('编辑待审期间删除：旧版+待审版一起删并留痕，新网址可被他人投稿', async () => {
  const db = makeMemoryDb();
  const id = await submitStationListed(db);
  const ed = await editStation(db, id, {
    url: 'https://new.other-example.com',
    inviteUrl: 'https://phish.example.net/register?aff=x',
  });
  assert.strictEqual(ed.data.editStatus, 'needs_human');
  const del = await handlers.deleteSubmission(
    { deviceId: 'dev-owner', id }, { db });
  assert.strictEqual(del.ok, true, JSON.stringify(del));
  assert.strictEqual(del.data.deleted, true);
  assert.strictEqual(del.data.delisted, true);
  assert.strictEqual((await handlers.listStations({ query: {} }, { db })).data.total, 0);
  const queue = await handlers.reviewQueue(Object.assign({ action: 'list' }, ADMIN), { db });
  assert.strictEqual(queue.data.total, 0, '待审编辑随删除消失');
  const deletes = await handlers.reviewQueue(
    Object.assign({ action: 'recent_deletes' }, ADMIN), { db });
  assert.strictEqual(deletes.data.total, 1);
  // 待审版占的新网址 claim 已释放，他人可正常投稿上架
  const other = await handlers.submitStation({
    name: '新官方站', url: 'https://new.other-example.com', type: 'newapi',
    stationKind: 'charity', inviteUrl: 'https://new.other-example.com/register?aff=z9',
    deviceId: 'dev-other', _ip: '3.3.3.3',
  }, deps(db));
  assert.strictEqual(other.data.status, 'listed', JSON.stringify(other));
});

test('并发再编辑：旧 baseEditSeq 冲突 409，最新待审版为底覆盖', async () => {
  const db = makeMemoryDb();
  const id = await submitStationListed(db);
  const ed1 = await editStation(db, id, {
    inviteUrl: 'https://phish.example.net/register?aff=x', remark: '待审版一',
  });
  assert.strictEqual(ed1.data.editStatus, 'needs_human');
  const seq1 = (await mineItem(db)).editSeq;
  assert.ok(seq1 >= 1);
  const stale = await editStation(db, id, {
    inviteUrl: 'https://phish.example.net/register?aff=y', remark: '过期底版编辑',
    baseEditSeq: seq1 - 1,
  });
  assert.strictEqual(stale.ok, false, JSON.stringify(stale));
  assert.strictEqual(stale.statusCode, 409);
  const ed2 = await editStation(db, id, {
    inviteUrl: 'https://phish.example.net/register?aff=y', remark: '待审版二',
    baseEditSeq: seq1,
  });
  assert.strictEqual(ed2.ok, true, JSON.stringify(ed2));
  assert.strictEqual(ed2.data.editStatus, 'needs_human');
  const mine = await mineItem(db);
  assert.strictEqual(mine.pendingEdit.remark, '待审版二', '以最新待审版覆盖');
  assert.ok(mine.editSeq > seq1);
  const queue = await handlers.reviewQueue(Object.assign({ action: 'list' }, ADMIN), { db });
  assert.strictEqual(queue.data.total, 1, '队列只有一份待审编辑');
  assert.strictEqual(queue.data.items[0].edit.new.remark, '待审版二');
});

test('编辑限流：同一投稿一小时内超过上限 429，旧版不动', async () => {
  const db = makeMemoryDb();
  const id = await submitStationListed(db);
  let last = null;
  for (let i = 0; i < 8; i++) {
    last = await editStation(db, id, {
      inviteUrl: 'https://phish.example.net/register?aff=x' + i,
      remark: '待审版' + i,
    });
    if (!last.ok) break;
  }
  assert.strictEqual(last.ok, false, JSON.stringify(last));
  assert.strictEqual(last.statusCode, 429);
  assert.strictEqual(
    (await handlers.listStations({ query: {} }, { db })).data.items[0].remark, '旧备注');
});

test('编辑撞他人已上架站点被拒（重复拦截），旧版不动', async () => {
  const db = makeMemoryDb();
  const id = await submitStationListed(db);
  await handlers.submitStation({
    name: 'Other站', url: 'https://other.example.com', type: 'newapi',
    stationKind: 'charity', inviteUrl: 'https://other.example.com/register?aff=o1',
    deviceId: 'dev-other', _ip: '3.3.3.3',
  }, deps(db));
  const ed = await editStation(db, id, {
    url: 'https://other.example.com',
    inviteUrl: 'https://other.example.com/register?aff=hijack',
  });
  assert.strictEqual(ed.ok, false, JSON.stringify(ed));
  assert.strictEqual(ed.statusCode, 409);
  const listed = (await handlers.listStations({ query: {} }, { db })).data;
  assert.strictEqual(listed.total, 2);
  assert.ok(listed.items.every((s) => !/hijack/.test(s.inviteUrl)), '他人邀请不被劫持');
});

test('自编辑B: listed实体source为空但listedId指向它→可编辑替换', async () => {
  const db = makeMemoryDb(); const id = await submitStationListed(db);
  const st = [...db._store.stations.values()][0];
  db._store.stations.set(st._id, Object.assign({}, st, { sourceSubmissionId: '' }));
  const ed = await editStation(db, id);
  assert.strictEqual(ed.ok, true, JSON.stringify(ed));
  assert.strictEqual((await handlers.listStations({query:{}},{db})).data.items[0].remark, '新备注');
});
test('自编辑C: 本人pending孪生行不挡已上架编辑', async () => {
  const db = makeMemoryDb(); const id = await submitStationListed(db);
  const sub = db._store.submissions.get(id);
  db._store.submissions.set('twin-pending', Object.assign({}, sub, {_id:'twin-pending', status:'pending', listedId:null}));
  const ed = await editStation(db, id);
  assert.strictEqual(ed.ok, true, JSON.stringify(ed));
});
test('自编辑D: 编辑pending孪生行落到本人已上架行', async () => {
  const db = makeMemoryDb(); const id = await submitStationListed(db);
  const sub = db._store.submissions.get(id);
  db._store.submissions.set('twin-pending', Object.assign({}, sub, {_id:'twin-pending', status:'needs_human', listedId:null}));
  const ed = await editStation(db, 'twin-pending');
  assert.strictEqual(ed.ok, true, JSON.stringify(ed));
  assert.strictEqual(ed.data.submissionId, id);
  assert.strictEqual((await handlers.listStations({query:{}},{db})).data.total, 1);
});

test('自编辑安全E: 同设备编辑改URL不能复活自己被拒站点或覆盖同设备另一已上架站', async () => {
  const db = makeMemoryDb();
  const idA = await submitStationListed(db);
  await handlers.submitStation({
    name: 'Other站', url: 'https://other.example.com', type: 'newapi',
    stationKind: 'charity', inviteUrl: 'https://other.example.com/register?aff=u9',
    deviceId: 'dev-owner', _ip: '1.2.3.4',
  }, deps(db));
  const swapOwn = await editStation(db, idA, { url: 'https://other.example.com', inviteUrl: 'https://other.example.com/register?aff=u8' });
  assert.strictEqual(swapOwn.ok, false, '不能改URL覆盖同设备另一已上架站');
  assert.strictEqual(swapOwn.statusCode, 409);

  // 被拒墓碑：同设备编辑另一站改URL到被拒站必须拦截
  const subRej = await handlers.submitStation({
    name: '新官方站', url: 'https://new.other-example.com', type: 'newapi',
    stationKind: 'charity', inviteUrl: 'https://phish.example.net/register?aff=x',
    deviceId: 'dev-owner', _ip: '1.2.3.4',
  }, deps(db));
  assert.strictEqual(subRej.data.status, 'needs_human');
  await handlers.reviewQueue(Object.assign({
    action: 'reject', submissionId: subRej.data.submissionId, reviewer: 'muse', rationale: '违规站点',
  }, ADMIN), { db });
  const revive = await editStation(db, idA, { url: 'https://new.other-example.com', inviteUrl: 'https://new.other-example.com/register?aff=u7' });
  assert.strictEqual(revive.ok, false, '不能通过改URL复活同设备被拒墓碑');
  assert.strictEqual(revive.statusCode, 409);
});

test('自编辑安全F: set_station_note_remark 遵守C24且A->B->A两次修改均留痕 + 孪生行不静默覆盖待审编辑', async () => {
  const db = makeMemoryDb();
  const id = await submitStationListed(db);
  const st = (await handlers.listStations({ query: {} }, { db })).data.items[0];
  const r1 = await handlers.reviewQueue(Object.assign({
    action: 'set_station_note_remark', stationId: st.id, reviewer: 'muse',
    note: '新说明B', remark: '新备注B', rationale: '第一次修正',
  }, ADMIN), { db });
  assert.strictEqual(r1.ok, true, JSON.stringify(r1));
  await new Promise((r) => setTimeout(r, 5));
  const r2 = await handlers.reviewQueue(Object.assign({
    action: 'set_station_note_remark', stationId: st.id, reviewer: 'muse',
    note: '签到方式：网页签到', remark: '旧备注', rationale: '改回原值',
  }, ADMIN), { db });
  assert.strictEqual(r2.ok, true, JSON.stringify(r2));
  const revs = [...db._store.reviews.values()].filter((x) => x.action === 'set_station_note_remark');
  assert.strictEqual(revs.length, 2, '两次修改（含改回）必须分别留痕');
  assert.ok(revs.every((x) => x.reviewStatus === 'recorded'));

  const edPend = await editStation(db, id, { inviteUrl: 'https://phish.example.net/register?aff=x', remark: '已上架行待审中' });
  assert.strictEqual(edPend.data.editStatus, 'needs_human');
  const sub = db._store.submissions.get(id);
  db._store.submissions.set('twin-pending-2', Object.assign({}, sub, { _id: 'twin-pending-2', status: 'pending', listedId: null, editStatus: '', pendingEdit: null }));
  const twinClash = await editStation(db, 'twin-pending-2', { remark: '试图覆盖' });
  assert.strictEqual(twinClash.ok, false);
  assert.strictEqual(twinClash.statusCode, 409);
});
