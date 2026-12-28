'use strict';
// 活动注册次数修复：旧客户端幂等键（带冒号 94 字符）不再被 400 拒，
// 活动点击真计数回写，listActivities/公告带计数，缺字段兜底 0。
process.env.COMMUNITY_DB = 'memory';
process.env.COMMUNITY_IP_SALT = 'test-salt';
process.env.COMMUNITY_AUTO_APPROVE = 'false';
const { test } = require('node:test');
const assert = require('node:assert');
const { makeMemoryDb } = require('../lib/db');
const handlers = require('../lib/handlers');

const ACT_ID = 'act_00f985dd1cb50014a280a21a84213f87fa50ad56';
const DEV = 'dev-123e4567-e89b-12d3-a456-426614174000';
const now = () => new Date().toISOString();

async function seedActivity(db, over) {
  await db.insert('activities', Object.assign({
    _id: ACT_ID, kind: 'activity', title: '测试活动', description: '邀请注册得额度',
    url: 'https://promo.example.com/invite?code=x', status: 'listed',
    expiresAt: null, listedAt: now(), updatedAt: now(),
  }, over || {}));
}

test('旧客户端幂等键活动点击真计数并回写', async () => {
  const db = makeMemoryDb();
  await seedActivity(db, { registerCount: 0 });
  const legacyKey = DEV + ':activity:' + ACT_ID;
  assert.strictEqual(legacyKey.length, 94);
  const r1 = await handlers.registerClick(
    { kind: 'activity', id: ACT_ID, deviceId: DEV, idempotencyKey: legacyKey, _ip: '8.8.8.9' }, { db });
  assert.strictEqual(r1.ok, true, JSON.stringify(r1));
  assert.strictEqual(r1.data.counted, true);
  assert.strictEqual(r1.data.registerCount, 1);
  const ent = await db.getById('activities', ACT_ID);
  assert.strictEqual(ent.registerCount, 1, '镜像回写 activities');
  const r2 = await handlers.registerClick(
    { kind: 'activity', id: ACT_ID, deviceId: DEV, idempotencyKey: legacyKey, _ip: '8.8.8.9' }, { db });
  assert.strictEqual(r2.data.counted, false, '同键重试不重复计数');
  assert.strictEqual(r2.data.registerCount, 1);
  const list = await handlers.listActivities({}, { db });
  assert.strictEqual(list.data.items[0].registerCount, 1, 'listActivities 带真实计数');
});

test('新客户端哈希幂等键活动点击计数', async () => {
  const db = makeMemoryDb();
  await seedActivity(db, {});
  const r = await handlers.registerClick(
    { kind: 'activity', id: ACT_ID, deviceId: DEV, idempotencyKey: 'clk_0123456789abcdef0123456789abcdef', _ip: '8.8.8.10' }, { db });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.registerCount, 1);
});

test('活动缺 registerCount 字段列表兜底 0，字符串强转', async () => {
  const db = makeMemoryDb();
  await seedActivity(db, {});
  await db.insert('activities', {
    _id: 'act_str', kind: 'activity', title: '字符串计数活动', description: '说明说明',
    url: 'https://promo2.example.com/i', status: 'listed', expiresAt: null,
    listedAt: now(), updatedAt: now(), registerCount: '7',
  });
  const list = await handlers.listActivities({}, { db });
  const byId = {};
  for (const it of list.data.items) byId[it.id] = it.registerCount;
  assert.strictEqual(byId[ACT_ID], 0);
  assert.strictEqual(byId.act_str, 7);
});

test('公告带 activityId 与注册次数', async () => {
  const db = makeMemoryDb();
  await seedActivity(db, { registerCount: 5 });
  await db.insert('announcements', {
    _id: 'ann_act1', kind: 'activity', stationId: null, activityId: ACT_ID,
    stationName: '活动分享', title: '测试活动', content: '邀请注册得额度',
    publishedAt: now(), fetchedAt: now(), sourceUrl: 'https://promo.example.com/invite?code=x',
    expiresAt: null, status: 'listed',
  });
  const r = await handlers.listAnnouncements({}, { db });
  const item = r.data.items.find((i) => i.id === 'ann_act1');
  assert.ok(item, JSON.stringify(r.data.items));
  assert.strictEqual(item.activityId, ACT_ID);
  assert.strictEqual(item.registerCount, 5);
});
