'use strict';
process.env.COMMUNITY_DB = 'memory';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.COMMUNITY_IP_SALT = process.env.COMMUNITY_IP_SALT || crypto.randomBytes(32).toString('hex');
process.env.COMMUNITY_ADMIN_TOKEN = process.env.COMMUNITY_ADMIN_TOKEN || crypto.randomBytes(32).toString('hex');
process.env.COMMUNITY_HUMAN_TOKEN = process.env.COMMUNITY_HUMAN_TOKEN || crypto.randomBytes(32).toString('hex');

const config = require('../lib/config');
const H = require('../lib/handlers');
const { makeMemoryDb } = require('../lib/db');
const { sha256, stationKey, nowIso } = require('../lib/util');

function detStationId(key) {
  return 'st_' + sha256('station:' + key).slice(0, 40);
}

function callReview(db, body, opts) {
  const o = opts || {};
  const headers = { 'x-admin-token': config.adminToken };
  if (o.humanToken) headers['x-human-token'] = o.humanToken;
  return H.reviewQueue({ httpMethod: 'POST', headers, body: JSON.stringify(body) }, { db });
}

async function seedListedStation(db, overrides) {
  const o = overrides || {};
  const url = o.url || 'https://xxzl.example.com';
  const key = stationKey(url);
  const stId = o._id || detStationId(key);
  const subId = o.sourceSubmissionId || ('sub_' + stId.slice(3, 15));
  const ts = o.listedAt || '2026-12-20T08:00:00.000Z';
  const inviteUrl = o.inviteUrl !== undefined ? o.inviteUrl : (url + '/register?aff=OLD88');
  await db.insert('submissions', {
    _id: subId,
    kind: 'station',
    name: o.submittedName || '小新中转',
    url,
    stationKey: key,
    type: 'newapi',
    stationKind: 'paid',
    inviteUrl,
    inviteDomainMatch: true,
    note: o.note || '稳定高速节点',
    remark: o.remark || '群内福利码 ABC123',
    status: 'approved',
    listedId: stId,
    createdAt: ts,
    updatedAt: ts,
  });
  await db.insert('stations', {
    _id: stId,
    name: o.officialName || 'XXZL 官方',
    officialName: o.officialName || 'XXZL 官方',
    submittedName: o.submittedName || '小新中转',
    url,
    stationKey: key,
    type: 'newapi',
    stationKind: 'paid',
    systemName: o.officialName || 'XXZL 官方',
    modelCount: 42,
    registerEnabled: true,
    registerState: 'open',
    registerMethods: ['email'],
    inviteUrl,
    inviteDomainMatch: true,
    note: o.note || '稳定高速节点',
    remark: o.remark || '群内福利码 ABC123',
    status: 'listed',
    sourceSubmissionId: subId,
    registerCount: o.registerCount != null ? o.registerCount : 17,
    registerCountBase: o.registerCountBase != null ? o.registerCountBase : 5,
    listedAt: ts,
    lastClickAt: '2027-01-01T10:00:00.000Z',
    updatedAt: ts,
  });
  return { stId, subId, key, url, listedAt: ts };
}

test('set_station_url 1: in-place update when only inviteUrl changes or stationKey stays same', async () => {
  const db = makeMemoryDb();
  const { stId, subId, url } = await seedListedStation(db);
  const newInvite = url + '/register?aff=NEW99';
  const res = await callReview(db, {
    action: 'set_station_url',
    stationId: stId,
    inviteUrl: newInvite,
    rationale: '更新邀请参数',
  });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.equal(body.data.updated, true);
  assert.equal(body.data.migrated, false);
  assert.equal(body.data.stationId, stId);
  assert.equal(body.data.url, url);
  assert.equal(body.data.inviteUrl, newInvite);

  const st = await db.getById('stations', stId);
  assert.equal(st.url, url);
  assert.equal(st.inviteUrl, newInvite);
  assert.equal(st.note, '稳定高速节点');
  assert.equal(st.remark, '群内福利码 ABC123');
  assert.equal(st.registerCount, 17);

  const sub = await db.getById('submissions', subId);
  assert.equal(sub.inviteUrl, newInvite);
  assert.equal(sub.listedId, stId);

  const revs = await db.query('reviews', { where: { action: 'set_station_url', stationId: stId } });
  assert.equal(revs.rows.length, 1);
  assert.equal(revs.rows[0].reviewStatus, 'recorded');
});

test('set_station_url 2: domain migration claims new key, preserves metadata/counts/listedAt, hides old announcements & syncs submission', async () => {
  const db = makeMemoryDb();
  const { stId, subId, listedAt } = await seedListedStation(db, {
    url: 'https://xxzl.old.example',
    inviteUrl: 'https://xxzl.old.example/register?aff=XX1',
    registerCount: 28,
    registerCountBase: 10,
  });
  await db.insert('announcements', {
    _id: 'ann_old_xxzl',
    kind: 'station',
    stationId: stId,
    stationName: 'XXZL 官方',
    title: '旧域公告',
    content: '旧域名维护公告',
    status: 'listed',
    fetchedAt: nowIso(),
  });

  const res = await callReview(db, {
    action: 'set_station_url',
    stationId: stId,
    url: 'https://xxzl.org/',
    inviteUrl: 'https://xxzl.org/register?aff=XX1',
    rationale: '官方换域至 xxzl.org',
  });
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.equal(body.data.migrated, true);
  const newId = body.data.stationId;
  assert.notEqual(newId, stId);
  assert.equal(body.data.oldStationId, stId);
  assert.equal(body.data.url, 'https://xxzl.org');
  assert.equal(body.data.inviteUrl, 'https://xxzl.org/register?aff=XX1');
  assert.equal(body.data.stationKey, 'xxzl.org');

  // Old row removed, new row listed with all metadata & bridged registerCountBase
  assert.equal(await db.getById('stations', stId), null);
  const migrated = await db.getById('stations', newId);
  assert.ok(migrated);
  assert.equal(migrated.status, 'listed');
  assert.equal(migrated.note, '稳定高速节点');
  assert.equal(migrated.remark, '群内福利码 ABC123');
  assert.equal(migrated.registerCount, 28);
  assert.equal(migrated.registerCountBase, 28);
  assert.equal(migrated.listedAt, listedAt);
  assert.equal(migrated.sourceSubmissionId, subId);

  // Old announcements hidden
  const oldAnn = await db.getById('announcements', 'ann_old_xxzl');
  assert.equal(oldAnn.status, 'hidden');

  // Source submission synced
  const sub = await db.getById('submissions', subId);
  assert.equal(sub.url, 'https://xxzl.org');
  assert.equal(sub.inviteUrl, 'https://xxzl.org/register?aff=XX1');
  assert.equal(sub.stationKey, 'xxzl.org');
  assert.equal(sub.listedId, newId);

  // Public listStations reflects migrated station with preserved fields
  const pubRes = await H.listStations({ httpMethod: 'GET', queryStringParameters: {} }, { db });
  const pubData = JSON.parse(pubRes.body).data;
  assert.equal(pubData.items.length, 1);
  assert.equal(pubData.items[0].id, newId);
  assert.equal(pubData.items[0].url, 'https://xxzl.org');
  assert.equal(pubData.items[0].inviteUrl, 'https://xxzl.org/register?aff=XX1');
  assert.equal(pubData.items[0].note, '稳定高速节点');
  assert.equal(pubData.items[0].remark, '群内福利码 ABC123');
  assert.equal(pubData.items[0].registerCount, 28);

  // Audit recorded
  const revs = await db.query('reviews', { where: { action: 'set_station_url' } });
  assert.equal(revs.rows.length, 1);
  assert.equal(revs.rows[0].reviewStatus, 'recorded');
});

test('set_station_url 3: validation blocks missing fields, non-https, credentials, secrets, private hosts & non-standard ports', async () => {
  const db = makeMemoryDb();
  const { stId } = await seedListedStation(db);
  const badCases = [
    { payload: { action: 'set_station_url', url: 'https://ok.example.org' }, desc: 'missing stationId' },
    { payload: { action: 'set_station_url', stationId: stId }, desc: 'missing both url and inviteUrl' },
    { payload: { action: 'set_station_url', stationId: stId, url: 'http://plain.example.org' }, desc: 'non-https' },
    { payload: { action: 'set_station_url', stationId: stId, url: 'https://user:pass@cred.example.org' }, desc: 'url credentials' },
    { payload: { action: 'set_station_url', stationId: stId, inviteUrl: 'https://xxzl.example.com/reg?api_key=abc123456' }, desc: 'secret query param' },
    { payload: { action: 'set_station_url', stationId: stId, url: 'https://localhost/admin' }, desc: 'localhost private host' },
    { payload: { action: 'set_station_url', stationId: stId, url: 'https://192.168.1.10/' }, desc: 'private ipv4 host' },
    { payload: { action: 'set_station_url', stationId: stId, url: 'https://port.example.org:8443' }, desc: 'non-standard port' },
  ];
  for (const c of badCases) {
    const r = await callReview(db, c.payload);
    assert.equal(r.statusCode, 400, c.desc + ' should return 400, got ' + r.statusCode + ' ' + r.body);
  }
  // Original station remains completely intact
  const st = await db.getById('stations', stId);
  assert.equal(st.url, 'https://xxzl.example.com');
});

test('set_station_url 4: cross-domain inviteUrl requires reviewer=human + x-human-token', async () => {
  const db = makeMemoryDb();
  const { stId } = await seedListedStation(db);
  const crossInvite = 'https://partner-other.example.net/register?aff=P1';

  // muse reviewer blocked with 403
  const rMuse = await callReview(db, {
    action: 'set_station_url',
    stationId: stId,
    inviteUrl: crossInvite,
    reviewer: 'muse',
  });
  assert.equal(rMuse.statusCode, 403);
  assert.equal(JSON.parse(rMuse.body).error.code, 'invite_domain_mismatch_human_only');

  // human without human token blocked with 403
  const rNoTok = await callReview(db, {
    action: 'set_station_url',
    stationId: stId,
    inviteUrl: crossInvite,
    reviewer: 'human',
  });
  assert.equal(rNoTok.statusCode, 403);
  assert.equal(JSON.parse(rNoTok.body).error.code, 'human_token_required');

  // human WITH valid human token succeeds
  const rHuman = await callReview(db, {
    action: 'set_station_url',
    stationId: stId,
    inviteUrl: crossInvite,
    reviewer: 'human',
    rationale: '人工核验官方合作注册域',
  }, { humanToken: config.humanToken });
  assert.equal(rHuman.statusCode, 200);
  const st = await db.getById('stations', stId);
  assert.equal(st.inviteUrl, crossInvite);
  assert.equal(st.inviteDomainMatch, false);
});

test('set_station_url 5: duplicate checks reject listed, pending submission, delisted, and rejected tombstones with 409', async () => {
  const db = makeMemoryDb();
  const { stId } = await seedListedStation(db, { url: 'https://source.example.com' });

  // 1) Another listed station
  await seedListedStation(db, {
    url: 'https://taken-listed.example.com',
    officialName: '已存在站',
  });
  const r1 = await callReview(db, {
    action: 'set_station_url',
    stationId: stId,
    url: 'https://taken-listed.example.com',
  });
  assert.equal(r1.statusCode, 409);
  assert.equal(JSON.parse(r1.body).error.code, 'duplicate_station');

  // 2) Pending submission
  await db.insert('submissions', {
    _id: 'sub_pending_other',
    kind: 'station',
    name: '待审站',
    url: 'https://taken-pending.example.com',
    stationKey: 'taken-pending.example.com',
    status: 'pending',
    createdAt: nowIso(),
    updatedAt: nowIso(),
  });
  const r2 = await callReview(db, {
    action: 'set_station_url',
    stationId: stId,
    url: 'https://taken-pending.example.com',
  });
  assert.equal(r2.statusCode, 409);
  assert.equal(JSON.parse(r2.body).error.code, 'duplicate_station');

  // 3) Delisted tombstone
  await db.insert('stations', {
    _id: detStationId('taken-delisted.example.com'),
    name: '已下架站',
    url: 'https://taken-delisted.example.com',
    stationKey: 'taken-delisted.example.com',
    status: 'delisted',
    updatedAt: nowIso(),
  });
  const r3 = await callReview(db, {
    action: 'set_station_url',
    stationId: stId,
    url: 'https://taken-delisted.example.com',
  });
  assert.equal(r3.statusCode, 409);
  assert.equal(JSON.parse(r3.body).error.code, 'duplicate_station_delisted');

  // 4) Rejected submission tombstone
  await db.insert('submissions', {
    _id: 'sub_rejected_other',
    kind: 'station',
    name: '已拒绝站',
    url: 'https://taken-rejected.example.org',
    stationKey: 'taken-rejected.example.org',
    status: 'rejected',
    createdAt: nowIso(),
    updatedAt: nowIso(),
  });
  const r4 = await callReview(db, {
    action: 'set_station_url',
    stationId: stId,
    url: 'https://taken-rejected.example.org',
    inviteUrl: 'https://taken-rejected.example.org/register?aff=R1',
  });
  assert.equal(r4.statusCode, 409);
  assert.equal(JSON.parse(r4.body).error.code, 'duplicate_station_rejected');

  // Source station untouched after all 4 conflicts
  const stillOld = await db.getById('stations', stId);
  assert.ok(stillOld);
  assert.equal(stillOld.status, 'listed');
  assert.equal(stillOld.url, 'https://source.example.com');
});
