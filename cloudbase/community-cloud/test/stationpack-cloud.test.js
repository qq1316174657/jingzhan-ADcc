'use strict';
// Phase2 社区站型包：未审不可见、永不自动通过、高风险人工令牌、
// id 归属、版本递增、下架 tombstone、哈希一致。内存 DB，不联网。
process.env.COMMUNITY_DB = 'memory';
process.env.COMMUNITY_ADMIN_TOKEN = 'test-admin-token';
process.env.COMMUNITY_HUMAN_TOKEN = 'test-human-token';
process.env.COMMUNITY_IP_SALT = 'test-salt';
const { test } = require('node:test');
const assert = require('node:assert');
const { makeMemoryDb } = require('../lib/db');
const handlers = require('../lib/handlers');

function demoPack(version, extra) {
  return Object.assign({
    id: 'demo-pack', name: 'Demo 包', version, bgCapable: false,
    match: { domains: ['demo.example.com'] },
    auth: { vars: { userId: { source: 'userId' } } },
    checkin: { mode: 'api', pipeline: [] },
  }, extra || {});
}
const admin = (body) => Object.assign({ adminToken: 'test-admin-token' }, body);

test('stationpack: 未审不可见 + 永不自动通过 + 传 status 不放宽', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStationPack(
    { pack: demoPack(1), deviceId: 'dev-a', _ip: '1.2.3.4' }, { db });
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  assert.strictEqual(sub.data.visible, false);
  assert.strictEqual(sub.data.status, 'pending');
  const list = await handlers.listStationPacks({}, { db });
  assert.strictEqual(list.data.items.length, 0);
  const listPending = await handlers.listStationPacks(
    { query: { status: 'pending' } }, { db });
  assert.strictEqual(listPending.data.items.length, 0);
});

test('stationpack: 审核通过上架 + 哈希一致 + 新版替换旧版 tombstone', async () => {
  const db = makeMemoryDb();
  const sub = await handlers.submitStationPack(
    { pack: demoPack(1), deviceId: 'dev-a' }, { db });
  const queue = await handlers.reviewQueue(
    admin({ action: 'pack_list', status: 'pending' }), { db });
  assert.strictEqual(queue.data.items.length, 1);
  const rowId = queue.data.items[0].id;
  assert.strictEqual(queue.data.items[0].hash, sub.data.hash);
  assert.strictEqual(
    handlers._internals.spPackHash(demoPack(1)), sub.data.hash);
  const approved = await handlers.reviewQueue(
    admin({ action: 'pack_approve', packRowId: rowId, reviewer: 'muse' }), { db });
  assert.strictEqual(approved.ok, true, JSON.stringify(approved));
  let list = await handlers.listStationPacks({}, { db });
  assert.strictEqual(list.data.items.length, 1);
  assert.strictEqual(list.data.items[0].hash, sub.data.hash);

  // 新版递增提交并通过，旧版变 tombstone
  const sub2 = await handlers.submitStationPack(
    { pack: demoPack(2), deviceId: 'dev-a' }, { db });
  assert.strictEqual(sub2.ok, true, JSON.stringify(sub2));
  const q2 = await handlers.reviewQueue(
    admin({ action: 'pack_list', status: 'pending' }), { db });
  const row2 = q2.data.items.find((i) => i.version === 2);
  await handlers.reviewQueue(
    admin({ action: 'pack_approve', packRowId: row2.id, reviewer: 'muse' }), { db });
  list = await handlers.listStationPacks({}, { db });
  assert.strictEqual(list.data.items.length, 1);
  assert.strictEqual(list.data.items[0].version, 2);
  assert.strictEqual(list.data.tombstones.length, 1);
  assert.strictEqual(list.data.tombstones[0].version, 1);
});

test('stationpack: 高风险必须人工令牌，muse 不能通过', async () => {
  const db = makeMemoryDb();
  const risky = demoPack(1, {
    auth: { vars: { k: { source: 'apiKey' } } },
    bgCapable: true,
  });
  const sub = await handlers.submitStationPack(
    { pack: risky, deviceId: 'dev-a' }, { db });
  assert.strictEqual(sub.ok, true, JSON.stringify(sub));
  assert.strictEqual(sub.data.status, 'needs_human');
  assert.strictEqual(sub.data.requiresHuman, true);
  const queue = await handlers.reviewQueue(
    admin({ action: 'pack_list', status: 'needs_human' }), { db });
  const rowId = queue.data.items[0].id;
  const byMuse = await handlers.reviewQueue(
    admin({ action: 'pack_approve', packRowId: rowId, reviewer: 'muse' }), { db });
  assert.strictEqual(byMuse.ok, false);
  const humanNoToken = await handlers.reviewQueue(
    admin({ action: 'pack_approve', packRowId: rowId, reviewer: 'human' }), { db });
  assert.strictEqual(humanNoToken.ok, false);
  const byHuman = await handlers.reviewQueue(
    admin({ action: 'pack_approve', packRowId: rowId, reviewer: 'human',
      humanToken: 'test-human-token' }), { db });
  assert.strictEqual(byHuman.ok, true, JSON.stringify(byHuman));
});

test('stationpack: id 归属 + 版本不递增拒绝 + dev-anon 拒绝', async () => {
  const db = makeMemoryDb();
  await handlers.submitStationPack({ pack: demoPack(2), deviceId: 'dev-a' }, { db });
  const other = await handlers.submitStationPack(
    { pack: demoPack(3), deviceId: 'dev-b' }, { db });
  assert.strictEqual(other.ok, false);
  const sameVersion = await handlers.submitStationPack(
    { pack: demoPack(2), deviceId: 'dev-a' }, { db });
  assert.strictEqual(sameVersion.ok, false);
  const anon = await handlers.submitStationPack(
    { pack: demoPack(1, { id: 'other-pack' }), deviceId: 'dev-anon' }, { db });
  assert.strictEqual(anon.ok, false);
});

test('stationpack: 下架 tombstone + 拒绝后不可见', async () => {
  const db = makeMemoryDb();
  await handlers.submitStationPack({ pack: demoPack(1), deviceId: 'dev-a' }, { db });
  const queue = await handlers.reviewQueue(
    admin({ action: 'pack_list', status: 'pending' }), { db });
  const rowId = queue.data.items[0].id;
  await handlers.reviewQueue(
    admin({ action: 'pack_approve', packRowId: rowId, reviewer: 'muse' }), { db });
  const delisted = await handlers.reviewQueue(
    admin({ action: 'pack_delist', packRowId: rowId, reviewer: 'muse',
      rationale: '接口已失效' }), { db });
  assert.strictEqual(delisted.ok, true, JSON.stringify(delisted));
  const list = await handlers.listStationPacks({}, { db });
  assert.strictEqual(list.data.items.length, 0);
  assert.strictEqual(list.data.tombstones.length, 1);
  assert.strictEqual(list.data.tombstones[0].reason, '接口已失效');
});


// ---- 最终包 P0/P1：云 bg.api 一致性 + visible mode 明示 ----
test('stationpack: bgCapable 缺失/bg.api 与 bgCapable 不一致拒绝', async () => {
  const db = makeMemoryDb();
  const noBg = demoPack(1); delete noBg.bgCapable;
  let r = await handlers.submitStationPack({ pack: noBg, deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, false, 'bgCapable 缺失拒绝');
  r = await handlers.submitStationPack(
    { pack: demoPack(1, { bgCapable: false, bg: { api: true } }), deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, false, 'mode=api 时 bg.api=true 与 bgCapable=false 不一致拒绝');
  r = await handlers.submitStationPack(
    { pack: demoPack(1, { bgCapable: true, bg: { api: false } }), deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, false, 'bg.api=false 与 bgCapable=true 不一致拒绝');
  r = await handlers.submitStationPack(
    { pack: demoPack(1, { bg: { api: 'yes' } }), deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, false, 'bg.api 非布尔拒绝');
  // page 型 bgCapable=true 拒绝（保守声明，与客户端同口径）
  r = await handlers.submitStationPack(
    { pack: demoPack(1, { bgCapable: true, checkin: { mode: 'page', fallbackPageSteps: [] } }),
      deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, false, 'page 型 bgCapable=true 拒绝');
  // fallback 含 api 且 bg.api=true：高风险须人工（不能绕 bgCapable=false 降风险）
  r = await handlers.submitStationPack(
    { pack: demoPack(1, { bg: { api: true, page: false },
        checkin: { mode: 'page', fallback: ['api'], fallbackPageSteps: [] } }),
      deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.requiresHuman, true, 'bg.api=true 高风险人工');
  assert.strictEqual(r.data.status, 'needs_human');
});

test('stationpack: visible mode 明示处理（须配 page、bgCapable=false、bg.visible 只许 notify/false）', async () => {
  const db = makeMemoryDb();
  // visible 单独作主模式且无 page：明示拒绝
  let r = await handlers.submitStationPack(
    { pack: demoPack(1, { checkin: { mode: 'visible', fallbackPageSteps: [] } }),
      deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, false, 'visible 无 page 拒绝');
  assert.match(JSON.stringify(r), /visible/, '拒绝原因明示 visible');
  // visible + bgCapable=true 拒绝
  r = await handlers.submitStationPack(
    { pack: demoPack(1, { bgCapable: true,
        checkin: { mode: 'page', fallback: ['visible'], fallbackPageSteps: [] } }),
      deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, false, 'visible 路径 bgCapable=true 拒绝');
  // bg.visible=true 放宽拒绝
  r = await handlers.submitStationPack(
    { pack: demoPack(1, { bg: { visible: true },
        checkin: { mode: 'page', fallback: ['visible'], fallbackPageSteps: [] } }),
      deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, false, 'bg.visible=true 拒绝');
  // 合法 visible：page 主模式 + visible fallback + bg.visible=notify 通过进待审
  r = await handlers.submitStationPack(
    { pack: demoPack(1, { bg: { page: 'offscreen-after-manual', visible: 'notify' },
        checkin: { mode: 'page', fallback: ['visible'], fallbackPageSteps: [] } }),
      deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.visible, false, '未审不可见明示');
});

test('stationpack: semver 版本与 tombstone 带版本下发', async () => {
  const db = makeMemoryDb();
  let r = await handlers.submitStationPack(
    { pack: demoPack('1.0.0'), deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, true, 'semver 版本接受: ' + JSON.stringify(r));
  const q = await handlers.reviewQueue(admin({ action: 'pack_list', status: 'pending' }), { db });
  await handlers.reviewQueue(
    admin({ action: 'pack_approve', packRowId: q.data.items[0].id, reviewer: 'muse' }), { db });
  r = await handlers.submitStationPack(
    { pack: demoPack('2.0.0'), deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, true, 'semver 递增接受');
  const q2 = await handlers.reviewQueue(admin({ action: 'pack_list', status: 'pending' }), { db });
  const row2 = q2.data.items.find((i) => String(i.version) === '2.0.0');
  await handlers.reviewQueue(
    admin({ action: 'pack_approve', packRowId: row2.id, reviewer: 'muse' }), { db });
  const list = await handlers.listStationPacks({}, { db });
  assert.strictEqual(list.data.items.length, 1);
  assert.strictEqual(String(list.data.items[0].version), '2.0.0');
  assert.strictEqual(list.data.tombstones.length, 1);
  assert.strictEqual(String(list.data.tombstones[0].version), '1.0.0',
    'tombstone 带旧版本号供客户端按版本卸载');
  // 版本不递增（semver 回退）拒绝
  r = await handlers.submitStationPack(
    { pack: demoPack('1.5.0'), deviceId: 'dev-a' }, { db });
  assert.strictEqual(r.ok, false, 'semver 回退拒绝');
});
