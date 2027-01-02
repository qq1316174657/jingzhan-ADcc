'use strict';
process.env.COMMUNITY_DB = 'memory';
process.env.NODE_ENV = 'test';
process.env.COMMUNITY_AUTO_APPROVE = 'false';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.COMMUNITY_IP_SALT = process.env.COMMUNITY_IP_SALT || crypto.randomBytes(32).toString('hex');
process.env.COMMUNITY_ADMIN_TOKEN = process.env.COMMUNITY_ADMIN_TOKEN || crypto.randomBytes(32).toString('hex');
process.env.COMMUNITY_HUMAN_TOKEN = process.env.COMMUNITY_HUMAN_TOKEN || crypto.randomBytes(32).toString('hex');

const config = require('../lib/config');
const H = require('../lib/handlers');
const { makeMemoryDb } = require('../lib/db');
const { hmac, activityKey, titleKey } = require('../lib/util');

const ownerId = 'v6-audit-owner-device';
const ownerHash = hmac(config.ipSalt, 'dev:' + ownerId);
const now = () => new Date().toISOString();
const review = (body, db) => H.reviewQueue(Object.assign({ adminToken: config.adminToken, reviewer: 'muse' }, body), { db });
const noNetwork = async () => { throw new Error('network disabled in unit tests'); };

function barrier(parties) {
  let hits = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  return async () => {
    if (++hits === parties) release();
    await gate;
  };
}

function activityBody(overrides) {
  return Object.assign({
    kind: 'activity',
    title: '回归测试活动',
    description: '通过应用输入邀请码参加回归测试活动',
    inviteCode: 'REGRESS2027',
    deviceId: ownerId,
    clientSubmissionId: 'v6-parallel-cid-0001',
  }, overrides);
}

test('B02: parallel same-cid activity retries keep deterministic single winner and never double-delete', { timeout: 5000 }, async () => {
  const db = makeMemoryDb();
  const origQuery = db.query.bind(db);
  const precheckBarrier = barrier(2);
  const twinEntryBarrier = barrier(2);
  const twinSnapshotBarrier = barrier(2);
  const snapshots = [];

  db.query = async (coll, opts) => {
    const isCid = coll === 'submissions' && opts && opts.where && opts.where.clientSubmissionId === 'v6-parallel-cid-0001';
    if (isCid && opts.limit === 10) {
      await twinEntryBarrier();
    }
    const result = await origQuery(coll, opts);
    if (isCid) {
      if (opts.limit === 2) await precheckBarrier();
      if (opts.limit === 10) {
        snapshots.push(result.rows.map((r) => r._id));
        await twinSnapshotBarrier();
      }
    }
    return result;
  };

  const responses = await Promise.all([
    H.submitStation(activityBody(), { db, fetchImpl: noNetwork, skipDnsCheck: true }),
    H.submitStation(activityBody(), { db, fetchImpl: noNetwork, skipDnsCheck: true }),
  ]);

  assert.equal(snapshots.length, 2, 'both concurrent requests reached twin resolution');
  assert.deepEqual(snapshots.map((s) => s.length), [2, 2], 'both snapshots observed two rows before deletion');
  assert.ok(responses.every((r) => r.statusCode === 200 && r.data.accepted === true), 'both requests succeed');
  const ids = new Set(responses.map((r) => r.data.submissionId));
  assert.equal(ids.size, 1, 'both requests resolve to the exact same winning submissionId');
  const winnerId = [...ids][0];
  assert.equal(await db.count('submissions', {}), 1, 'exactly one submission survives in DB');
  const stored = await db.getById('submissions', winnerId);
  assert.ok(stored, 'winning submission exists in DB');
  const status = await H.submissionStatus({ deviceId: ownerId, ids: [winnerId] }, { db });
  assert.equal(status.data.items.length, 1, 'owner submissionStatus sees the surviving winner');
});

test('B02 control: sequential same-cid retry retains one row and replays winner id', async () => {
  const db = makeMemoryDb();
  const a = await H.submitStation(activityBody({ clientSubmissionId: 'v6-seq-cid-0001' }), { db, fetchImpl: noNetwork, skipDnsCheck: true });
  const b = await H.submitStation(activityBody({ clientSubmissionId: 'v6-seq-cid-0001' }), { db, fetchImpl: noNetwork, skipDnsCheck: true });
  assert.equal(a.statusCode, 200);
  assert.equal(b.statusCode, 200);
  assert.equal(b.data.submissionId, a.data.submissionId);
  assert.equal(b.data.idempotent, true);
  assert.equal(await db.count('submissions', {}), 1);
});

test('B10: edit approval recheck failure CAS-rolls back approving so queue/edit/reject stay usable', async () => {
  const makeFixture = async () => {
    const db = makeMemoryDb();
    const subId = 'b10-edit-sub';
    const entityId = 'b10-orig-act';
    const oldFields = {
      kind: 'activity', name: '原版活动', title: '原版活动', description: '原版活动的说明内容',
      url: '', inviteCode: 'ORIG2027', remark: '', category: 'activity', expiresAt: null,
      activityKey: activityKey('', 'ORIG2027'), titleKey: titleKey('原版活动'),
    };
    await db.insert('submissions', Object.assign({}, oldFields, {
      _id: subId, status: 'approved', deviceHash: ownerHash, ipHash: '',
      editSeq: 0, listedId: entityId, createdAt: now(), updatedAt: now(),
    }));
    await db.insert('activities', Object.assign({}, oldFields, {
      _id: entityId, sourceSubmissionId: subId, status: 'listed', registerCount: 0,
      createdAt: now(), listedAt: now(), updatedAt: now(),
    }));
    const edit = await H.submitStation(activityBody({
      editSubmissionId: subId, clientSubmissionId: undefined,
      title: '修订活动', inviteCode: 'REV2027',
    }), { db, fetchImpl: noNetwork, skipDnsCheck: true });
    assert.equal(edit.statusCode, 200);
    assert.equal(edit.data.editStatus, 'needs_human');
    await db.insert('activities', {
      _id: 'b10-delisted-other', status: 'delisted',
      activityKey: activityKey('', 'REV2027'), titleKey: titleKey('另一分享'),
      url: '', inviteCode: 'REV2027', updatedAt: now(),
    });
    return { db, subId, entityId };
  };

  // Path A: after failed approve, queue remains visible and owner can re-edit
  {
    const { db, subId, entityId } = await makeFixture();
    const approve = await review({ action: 'approve', submissionId: subId, rationale: '核对内容' }, db);
    assert.equal(approve.statusCode, 409);
    assert.equal(approve.code, 'duplicate_activity_delisted');
    const row = await db.getById('submissions', subId);
    assert.equal(row.editStatus, 'needs_human', 'editStatus rolled back to needs_human');
    assert.equal(row.editApprovingAt, null, 'editApprovingAt cleared on rollback');
    const queue = await review({ action: 'list' }, db);
    assert.equal(queue.data.total, 1, 'pending edit remains visible in default review queue');
    const nextEdit = await H.submitStation(activityBody({
      editSubmissionId: subId, clientSubmissionId: undefined,
      title: '再次修订', inviteCode: 'FIXED2027',
    }), { db, fetchImpl: noNetwork, skipDnsCheck: true });
    assert.equal(nextEdit.statusCode, 200, 'owner can submit a revised edit after rollback');
    assert.equal((await db.getById('activities', entityId)).title, '原版活动', 'live original activity untouched');
  }

  // Path B: after failed approve, reviewer can reject the edit
  {
    const { db, subId } = await makeFixture();
    const approve = await review({ action: 'approve', submissionId: subId, rationale: '核对内容' }, db);
    assert.equal(approve.statusCode, 409);
    const reject = await review({ action: 'reject', submissionId: subId, rationale: '退回修改活动内容' }, db);
    assert.equal(reject.statusCode, 200, 'reviewer can reject rolled-back edit');
    assert.equal(reject.data.editStatus, 'rejected');
  }
});

test('B10 crash lease: expired approving without live mutation recovers; fresh or post-mutation stays protected', async () => {
  const db = makeMemoryDb();
  const oldTs = new Date(Date.now() - 30 * 60e3).toISOString();
  const freshTs = new Date(Date.now() - 60e3).toISOString();
  const beforeLeaseTs = new Date(Date.now() - 40 * 60e3).toISOString();
  const afterLeaseTs = new Date(Date.now() - 25 * 60e3).toISOString();

  // 1. Expired pre-mutation crash -> should recover to pending
  await db.insert('activities', {
    _id: 'act-stale-pre', sourceSubmissionId: 'sub-stale-pre', status: 'listed',
    title: '旧标题', description: '旧描述', url: '', inviteCode: 'OLD1', remark: '', category: 'activity',
    activityKey: activityKey('', 'OLD1'), expiresAt: null, updatedAt: beforeLeaseTs,
  });
  await db.insert('submissions', {
    _id: 'sub-stale-pre', kind: 'activity', status: 'approved', deviceHash: ownerHash,
    listedId: 'act-stale-pre', editSeq: 1, editStatus: 'approving', editPrevStatus: 'pending',
    editApprovingAt: oldTs, createdAt: beforeLeaseTs, updatedAt: oldTs,
    pendingEdit: {
      title: '新标题', description: '新描述', url: '', inviteCode: 'NEW1', remark: '',
      category: 'activity', activityKey: activityKey('', 'NEW1'), expiresAt: null,
    },
  });

  // 2. Fresh active approving -> must stay locked
  await db.insert('activities', {
    _id: 'act-fresh', sourceSubmissionId: 'sub-fresh', status: 'listed',
    title: '旧标题2', description: '旧描述2', url: '', inviteCode: 'OLD2', remark: '', category: 'activity',
    activityKey: activityKey('', 'OLD2'), expiresAt: null, updatedAt: beforeLeaseTs,
  });
  await db.insert('submissions', {
    _id: 'sub-fresh', kind: 'activity', status: 'approved', deviceHash: ownerHash,
    listedId: 'act-fresh', editSeq: 1, editStatus: 'approving', editPrevStatus: 'needs_human',
    editApprovingAt: freshTs, createdAt: beforeLeaseTs, updatedAt: freshTs,
    pendingEdit: {
      title: '新标题2', description: '新描述2', url: '', inviteCode: 'NEW2', remark: '',
      category: 'activity', activityKey: activityKey('', 'NEW2'), expiresAt: null,
    },
  });

  // 3. Expired post-mutation crash (live activity already updated after lease) -> must NOT roll back
  await db.insert('activities', {
    _id: 'act-stale-post', sourceSubmissionId: 'sub-stale-post', status: 'listed',
    title: '已生效新标题', description: '已生效新描述', url: '', inviteCode: 'NEW3', remark: '', category: 'activity',
    activityKey: activityKey('', 'NEW3'), expiresAt: null, updatedAt: afterLeaseTs,
  });
  await db.insert('submissions', {
    _id: 'sub-stale-post', kind: 'activity', status: 'approved', deviceHash: ownerHash,
    listedId: 'act-stale-post', editSeq: 1, editStatus: 'approving', editPrevStatus: 'needs_human',
    editApprovingAt: oldTs, createdAt: beforeLeaseTs, updatedAt: oldTs,
    pendingEdit: {
      title: '已生效新标题', description: '已生效新描述', url: '', inviteCode: 'NEW3', remark: '',
      category: 'activity', activityKey: activityKey('', 'NEW3'), expiresAt: null,
    },
  });

  const queue = await review({ action: 'list' }, db);
  assert.equal((await db.getById('submissions', 'sub-stale-pre')).editStatus, 'pending', 'expired pre-mutation recovered');
  assert.equal((await db.getById('submissions', 'sub-fresh')).editStatus, 'approving', 'fresh lease stays locked');
  assert.equal((await db.getById('submissions', 'sub-stale-post')).editStatus, 'approving', 'post-mutation never rolled back');
  assert.equal(queue.data.items.some((it) => it.id === 'sub-stale-pre'), true, 'recovered edit reappears in queue');
});

test('B11: reviewQueue merged pagination works past 1000 rows for single-source and mixed same-timestamp streams', async () => {
  // Single stream: 1101 pending rows
  {
    const db = makeMemoryDb();
    const ts = now();
    for (let i = 0; i < 1101; i++) {
      await db.insert('submissions', {
        _id: 'pending-' + String(i).padStart(5, '0'),
        kind: 'activity', status: 'pending', title: '等待审核活动', createdAt: ts, updatedAt: ts,
      });
    }
    const p10 = await review({ action: 'list', page: 10, pageSize: 100 }, db);
    const p11 = await review({ action: 'list', page: 11, pageSize: 100 }, db);
    const p12 = await review({ action: 'list', page: 12, pageSize: 100 }, db);
    const fp11 = await review({ action: 'list', status: 'pending', page: 11, pageSize: 100 }, db);
    assert.equal(p10.data.items.length, 100);
    assert.equal(p11.data.total, 1101);
    assert.equal(p11.data.items.length, 100, 'page 11 returns 100 items past 1000 ceiling');
    assert.equal(p12.data.items.length, 1, 'page 12 returns final 1 item');
    assert.equal(fp11.data.items.length, 100, 'filtered status=pending page 11 returns 100 items');
    const seen = new Set([...p10.data.items, ...p11.data.items, ...p12.data.items].map((x) => x.id));
    assert.equal(seen.size, 201, 'pages 10-12 have zero overlap');
  }

  // Mixed streams: 600 pending + 600 approved-with-pendingEdit sharing identical timestamp
  {
    const db = makeMemoryDb();
    const ts = now();
    for (let i = 0; i < 600; i++) {
      await db.insert('submissions', {
        _id: 'a-pending-' + String(i).padStart(4, '0'),
        kind: 'activity', status: 'pending', title: '普通待审', createdAt: ts, updatedAt: ts,
      });
      await db.insert('submissions', {
        _id: 'b-edit-' + String(i).padStart(4, '0'),
        kind: 'activity', status: 'approved', editStatus: 'pending',
        pendingEdit: { title: '编辑待审' }, title: '旧版', createdAt: ts, updatedAt: ts,
      });
    }
    const p11 = await review({ action: 'list', page: 11, pageSize: 100 }, db);
    const p12 = await review({ action: 'list', page: 12, pageSize: 100 }, db);
    assert.equal(p11.data.total, 1200);
    assert.equal(p11.data.items.length, 100, 'mixed page 11 returns 100 items');
    assert.equal(p12.data.items.length, 100, 'mixed page 12 returns 100 items');
    const combined = new Set([...p11.data.items, ...p12.data.items].map((x) => x.id));
    assert.equal(combined.size, 200, 'mixed pages 11-12 have zero overlap');
  }
});
