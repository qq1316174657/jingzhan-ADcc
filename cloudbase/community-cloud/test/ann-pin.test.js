'use strict';
// 公告置顶专项：已上架公告可置顶/取消，置顶排最前（多条按 pinnedAt
// 新置顶在前），旧数据无 pinned 字段默认不置顶，仅管理员可置顶。
process.env.COMMUNITY_DB = 'memory';
process.env.COMMUNITY_ADMIN_TOKEN = 'test-admin-token';
process.env.COMMUNITY_HUMAN_TOKEN = 'test-human-token';
process.env.COMMUNITY_IP_SALT = 'test-salt';
const { test } = require('node:test');
const assert = require('node:assert');
const { makeMemoryDb } = require('../lib/db');
const handlers = require('../lib/handlers');

async function seed(db) {
  await db.insert('stations', { _id: 'st1', status: 'listed', name: 'Demo站', updatedAt: '2026-12-20T00:00:00.000Z' });
  const ann = (id, title, fetchedAt, extra) => db.insert('announcements', Object.assign({
    _id: id, kind: 'station', stationId: 'st1', stationName: 'Demo站',
    title, content: title + '内容', status: 'listed',
    publishedAt: fetchedAt, fetchedAt, expiresAt: null,
  }, extra || {}));
  await ann('ann_old', '旧公告', '2026-12-20T08:00:00.000Z'); // 旧数据:无 pinned 字段
  await ann('ann_mid', '中公告', '2026-12-22T08:00:00.000Z');
  await ann('ann_new', '新公告', '2026-12-24T08:00:00.000Z');
  await ann('ann_pend', '待审公告', '2026-12-24T09:00:00.000Z', { status: 'pending_review' });
}
const listIds = async (db) =>
  (await handlers.listAnnouncements({ query: {} }, { db })).data.items;

test('旧数据默认不置顶，按 fetchedAt 倒序', async () => {
  const db = makeMemoryDb(); await seed(db);
  const items = await listIds(db);
  assert.deepStrictEqual(items.map((x) => x.id), ['ann_new', 'ann_mid', 'ann_old']);
  assert.ok(items.every((x) => x.pinned === false && x.pinnedAt === null),
    '旧数据 pinned=false pinnedAt=null');
});

test('置顶排最前，多条按 pinnedAt 新置顶在前', async () => {
  const db = makeMemoryDb(); await seed(db);
  const p1 = await handlers.reviewQueue(
    { action: 'ann_pin', announcementId: 'ann_old', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(p1.ok, true, JSON.stringify(p1));
  assert.strictEqual(p1.data.pinned, true);
  assert.ok(p1.data.pinnedAt);
  let items = await listIds(db);
  assert.deepStrictEqual(items.map((x) => x.id), ['ann_old', 'ann_new', 'ann_mid']);
  assert.strictEqual(items[0].pinned, true);
  assert.ok(items[0].pinnedAt);
  // 再置顶一条更新的，排到置顶组最前
  await new Promise((r) => setTimeout(r, 5));
  const p2 = await handlers.reviewQueue(
    { action: 'ann_pin', announcementId: 'ann_mid', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(p2.ok, true, JSON.stringify(p2));
  items = await listIds(db);
  assert.deepStrictEqual(items.map((x) => x.id), ['ann_mid', 'ann_old', 'ann_new']);
  // ann_list 管理入口能看到 pinned
  const admin = await handlers.reviewQueue(
    { action: 'ann_list', status: 'listed', adminToken: 'test-admin-token' }, { db });
  const byId = Object.fromEntries(admin.data.items.map((x) => [x.id, x]));
  assert.strictEqual(byId.ann_mid.pinned, true);
  assert.strictEqual(byId.ann_new.pinned, false);
});

test('取消置顶回到时间序', async () => {
  const db = makeMemoryDb(); await seed(db);
  await handlers.reviewQueue({ action: 'ann_pin', announcementId: 'ann_old', adminToken: 'test-admin-token' }, { db });
  const un = await handlers.reviewQueue(
    { action: 'ann_unpin', announcementId: 'ann_old', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(un.ok, true, JSON.stringify(un));
  assert.strictEqual(un.data.pinned, false);
  const items = await listIds(db);
  assert.deepStrictEqual(items.map((x) => x.id), ['ann_new', 'ann_mid', 'ann_old']);
  assert.strictEqual(items[2].pinned, false);
  assert.strictEqual(items[2].pinnedAt, null);
});

test('权限：无管理员令牌不能置顶/取消', async () => {
  const db = makeMemoryDb(); await seed(db);
  const no = await handlers.reviewQueue({ action: 'ann_pin', announcementId: 'ann_old' }, { db });
  assert.strictEqual(no.ok, false);
  const wrong = await handlers.reviewQueue(
    { action: 'ann_pin', announcementId: 'ann_old', adminToken: 'wrong' }, { db });
  assert.strictEqual(wrong.ok, false);
  const items = await listIds(db);
  assert.strictEqual(items[0].id, 'ann_new', '未授权置顶未生效');
});

test('仅已上架公告可置顶', async () => {
  const db = makeMemoryDb(); await seed(db);
  const pend = await handlers.reviewQueue(
    { action: 'ann_pin', announcementId: 'ann_pend', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(pend.ok, false);
  const missing = await handlers.reviewQueue(
    { action: 'ann_pin', announcementId: 'ann_nope', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(missing.ok, false);
  const noId = await handlers.reviewQueue(
    { action: 'ann_pin', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(noId.ok, false);
});

test('并发置顶原子：只一胜、pinnedAt 不被覆盖、审计无孤儿', async () => {
  const db = makeMemoryDb(); await seed(db);
  const [a, b] = await Promise.all([
    handlers.reviewQueue({ action: 'ann_pin', announcementId: 'ann_old', adminToken: 'test-admin-token' }, { db }),
    handlers.reviewQueue({ action: 'ann_pin', announcementId: 'ann_old', adminToken: 'test-admin-token' }, { db }),
  ]);
  assert.strictEqual(a.ok, true, JSON.stringify(a));
  assert.strictEqual(b.ok, true, JSON.stringify(b));
  assert.strictEqual([a, b].filter((x) => x.data.alreadyPinned).length, 1, '并发只有一个真正置顶');
  assert.strictEqual(a.data.pinnedAt, b.data.pinnedAt, 'pinnedAt 同一胜者值');
  const row = await db.getById('announcements', 'ann_old');
  assert.strictEqual(row.pinnedAt, a.data.pinnedAt);
  const reviews = [...db._store.reviews.values()].filter((r) => r.action === 'ann_pin');
  assert.strictEqual(reviews.length, 1, '审计只一条: ' + JSON.stringify(reviews));
  assert.strictEqual(reviews[0].reviewStatus, 'recorded', '审计无 intent 孤儿');
});

test('并发取消置顶原子 + 审计缺失重试自愈', async () => {
  const db = makeMemoryDb(); await seed(db);
  await handlers.reviewQueue({ action: 'ann_pin', announcementId: 'ann_old', adminToken: 'test-admin-token' }, { db });
  // 模拟 CAS 后审计丢失：删掉 pin 审计，重试置顶应自愈补审计
  for (const [id, r] of [...db._store.reviews.entries()]) {
    if (r.action === 'ann_pin') db._store.reviews.delete(id);
  }
  const heal = await handlers.reviewQueue(
    { action: 'ann_pin', announcementId: 'ann_old', adminToken: 'test-admin-token' }, { db });
  assert.strictEqual(heal.data.alreadyPinned, true);
  let reviews = [...db._store.reviews.values()].filter((r) => r.action === 'ann_pin');
  assert.strictEqual(reviews.length, 1, '审计自愈补一条');
  assert.strictEqual(reviews[0].reviewStatus, 'recorded');
  const [a, b] = await Promise.all([
    handlers.reviewQueue({ action: 'ann_unpin', announcementId: 'ann_old', adminToken: 'test-admin-token' }, { db }),
    handlers.reviewQueue({ action: 'ann_unpin', announcementId: 'ann_old', adminToken: 'test-admin-token' }, { db }),
  ]);
  assert.strictEqual([a, b].filter((x) => x.data.alreadyUnpinned).length, 1, '并发取消只有一个真正执行');
  reviews = [...db._store.reviews.values()].filter((r) => r.action === 'ann_unpin');
  assert.strictEqual(reviews.length, 1, '取消审计只一条');
  assert.ok(reviews.every((r) => r.reviewStatus === 'recorded'), '无 intent 孤儿');
  const row = await db.getById('announcements', 'ann_old');
  assert.strictEqual(row.pinned, false);
  assert.strictEqual(row.pinnedAt, null);
});
