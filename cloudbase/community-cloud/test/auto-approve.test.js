'use strict';
// Cloud auto-review (user decision 2026-12-22): verify-pass auto-lists,
// ad/phishing/shortener/invite-mismatch go to human queue (never listed,
// never auto-rejected). Default ON: no COMMUNITY_AUTO_APPROVE set here.
process.env.COMMUNITY_DB = 'memory';
process.env.COMMUNITY_ADMIN_TOKEN = 'test-admin-token';
process.env.COMMUNITY_HUMAN_TOKEN = 'test-human-token';
process.env.COMMUNITY_IP_SALT = 'test-salt';
delete process.env.COMMUNITY_AUTO_APPROVE;
const { test } = require('node:test');
const assert = require('node:assert');
const { makeMemoryDb } = require('../lib/db');
const handlers = require('../lib/handlers');
const config = require('../lib/config');

function stubFetch(url) {
  const u = String(url);
  const json = (status, obj) => Promise.resolve({
    status, headers: new Map(), text: async () => JSON.stringify(obj),
  });
  if (u.endsWith('/api/status')) return json(200, { success: true, data: { system_name: 'Demo站', register_enabled: true, email_verification: true, github_oauth: true, turnstile_check: false, version: 'v0.9.0', quota_per_unit: 500000, display_in_currency: true } });
  if (u.endsWith('/api/notice')) return json(200, { success: true, data: '维护通知' });
  if (u.endsWith('/v1/models')) return json(401, { error: { message: 'unauthorized' } });
  if (u.endsWith('/api/v1/settings/public')) return json(404, { code: 404, message: 'not found' });
  return Promise.resolve({ status: 200, headers: new Map(), text: async () => '<html><title>Demo</title>欢迎使用</html>' });
}
const deps = (db) => ({ db, fetchImpl: stubFetch, skipDnsCheck: true });
const exp = () => new Date(Date.now() + 7 * 86400e3).toISOString();

test('auto-approve default ON', () => {
  assert.strictEqual(config.autoApprove, true);
});

test('station verify-pass auto-lists without manual review', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { name: 'Demo站', url: 'https://demo.example.com', type: 'newapi', stationKind: 'charity', inviteUrl: 'https://demo.example.com/register?aff=u1', deviceId: 'dev1', _ip: '1.2.3.4' },
    deps(db));
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  assert.strictEqual(sub.data.status, 'listed', JSON.stringify(sub));
  assert.match(sub.data.message, /已通过并上架/); assert.doesNotMatch(sub.data.message, /审核队列/);
  const stations = await handlers.listStations({ page: 1, pageSize: 10 }, { db });
  assert.strictEqual(stations.data.total, 1);
  assert.strictEqual(stations.data.items[0].inviteUrl, 'https://demo.example.com/register?aff=u1');
  const queue = await handlers.reviewQueue({ action: 'list', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(queue.data.total, 0);
  assert.strictEqual(await db.count('reviews', {}), 1); // auto approve 留痕
});

test('activity verify-pass auto-lists', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStation(
    { kind: 'activity', title: '支付宝API活动', description: '邀请注册得额度，演示', url: 'https://promo.example.com/invite?aff=u1', expiresAt: exp(), deviceId: 'devA', _ip: '2.2.2.2' },
    deps(db));
  assert.strictEqual(sub.data.status, 'listed', JSON.stringify(sub));
  assert.match(sub.data.message, /已通过并上架/); assert.doesNotMatch(sub.data.message, /审核队列/);
  const acts = await handlers.listActivities({ query: {} }, { db });
  assert.strictEqual(acts.data.total, 1);
});

test('phishing/ad keywords -> human queue, not listed, not auto-rejected', async () => {
  const db = makeMemoryDb();
  const phish = await handlers.submitStation(
    { kind: 'activity', title: '刷单返利活动', description: '稳赚不赔快来', url: 'https://scam.example.com/', expiresAt: exp(), deviceId: 'devP', _ip: '4.4.4.4' },
    deps(db));
  assert.strictEqual(phish.data.status, 'needs_human', JSON.stringify(phish));
  assert.strictEqual((await handlers.listActivities({ query: {} }, { db })).data.total, 0);
  const queue = await handlers.reviewQueue({ action: 'list', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(queue.data.total, 1);
  assert.strictEqual(queue.data.items[0].status, 'needs_human');
});

test('shortener + invite-domain mismatch -> human, never auto-list', async () => {
  const db = makeMemoryDb();
  const short = await handlers.submitStation(
    { kind: 'activity', title: '短链活动', description: '邀请注册得额度', url: 'https://bit.ly/abc123', expiresAt: exp(), deviceId: 'devS', _ip: '4.4.4.5' },
    deps(db));
  assert.strictEqual(short.data.status, 'needs_human', JSON.stringify(short));
  const mismatch = await handlers.submitStation(
    { name: 'Other站', url: 'https://other.example.com', type: 'newapi', inviteUrl: 'https://phish.example.net/register?aff=x', deviceId: 'dev9', _ip: '9.9.9.9' },
    deps(db));
  assert.strictEqual(mismatch.data.status, 'needs_human', JSON.stringify(mismatch));
  assert.strictEqual((await handlers.listStations({ page: 1, pageSize: 10 }, { db })).data.total, 0);
  assert.strictEqual((await handlers.listActivities({ query: {} }, { db })).data.total, 0);
});
