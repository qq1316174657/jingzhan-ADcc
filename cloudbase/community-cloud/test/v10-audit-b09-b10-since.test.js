'use strict';
process.env.COMMUNITY_DB = 'memory';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

const { makeMemoryDb } = require('../lib/db');
const { listActivities, listAnnouncements } = require('../lib/handlers');
const { cleanAnnouncementText } = require('../lib/announcements');
const { validateActivitySubmission } = require('../lib/validate');

const iso = (ms) => new Date(ms).toISOString();
const ids = (data) => data.items.map((item) => item.id);

async function get(handler, db, query = {}) {
  const result = await handler({ httpMethod: 'GET', queryStringParameters: query }, { db });
  assert.equal(result.statusCode, 200);
  const payload = JSON.parse(result.body);
  assert.equal(payload.ok, true);
  return payload.data;
}

async function seedActivity(db, description) {
  const listedAt = iso(Date.now() - 1000);
  const checked = validateActivitySubmission({ kind: 'activity', title: '周末读书会', description, url: 'https://old.example.com/' });
  assert.equal(checked.ok, true);
  const { title, url, category, expiresAt } = checked.value;
  await db.insert('activities', {
    _id: 'live', title, description, url, category, expiresAt, status: 'listed',
    listedAt, updatedAt: listedAt, sourceSubmissionId: 'sub-live', registerCount: 0,
  });
  await db.insert('announcements', {
    _id: 'ann-live', activityId: 'live', kind: 'activity', stationId: null, stationName: '活动分享',
    title, content: description, publishedAt: listedAt, fetchedAt: listedAt, lastSeenAt: listedAt,
    sourceUrl: url, expiresAt, status: 'listed', dedupeKey: 'activity:live',
  });
}

test('v10-B09: activity math comparisons (< 100 ... > 7) preserved while real HTML tags remain stripped', async () => {
  const db = makeMemoryDb();
  const desc = '报名条件：积分 < 100 且签到天数 > 7 天。';
  await seedActivity(db, desc);
  const feed = await get(listAnnouncements, db, { kind: 'activity' });
  const detail = await get(listAnnouncements, db, { id: 'ann-live' });
  assert.equal(feed.items[0].summary, desc);
  assert.equal(detail.items[0].content, desc);
  // HTML station notice still strips real tags & encoded scripts while preserving math
  const mixed = cleanAnnouncementText('<p>条件：积分 &lt; 100 且天数 &gt; 7</p>&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.ok(!mixed.includes('<script>') && !mixed.includes('<p>'), 'real HTML/script stripped');
  assert.ok(mixed.includes('< 100') && mixed.includes('> 7'), 'math comparison preserved in HTML mode too');

  // v17 B09-residual-1: ASCII variable comparison A<B 且 C>D and x<limit 且 y>7 preserved in both summary and detail
  for (const expr of ['报名条件：A<B 且 C>D。', '报名条件：x<limit 且 y>7 天。']) {
    const db2 = makeMemoryDb();
    await seedActivity(db2, expr);
    const f2 = await get(listAnnouncements, db2, { kind: 'activity' });
    const d2 = await get(listAnnouncements, db2, { id: 'ann-live' });
    assert.equal(f2.items[0].summary, expr, 'B09 variable comparison preserved in list summary');
    assert.equal(f2.items[0].content, expr, 'B09 variable comparison preserved in list content');
    assert.equal(d2.items[0].content, expr, 'B09 variable comparison preserved in detail content');
  }

  // v17 B09-residual-2: multiline activity with line-leading `>` preserved in summary (not stripped as Markdown quote)
  {
    const db3 = makeMemoryDb();
    const multi = '报名条件：\n积分 < 100\n> 7 天。';
    await seedActivity(db3, multi);
    const f3 = await get(listAnnouncements, db3, { kind: 'activity' });
    const d3 = await get(listAnnouncements, db3, { id: 'ann-live' });
    assert.equal(f3.items[0].summary, '报名条件： 积分 < 100 > 7 天。', 'B09 line-leading > preserved in summary');
    assert.equal(d3.items[0].content, multi, 'B09 multiline activity preserved in detail');
  }
});

test('v10-B10: 20500+ expired historical activities do not hide active activity announcements', async () => {
  const db = makeMemoryDb();
  await seedActivity(db, '周六下午举行读书交流。');
  const base = Date.now() - 86400000 * 3;
  for (let i = 0; i < 20500; i++) {
    const listedAt = iso(base + i * 1000);
    await db.insert('activities', {
      _id: 'old-' + i, title: '往期活动' + i, description: '往期读书交流。',
      category: 'activity', status: 'listed', expiresAt: iso(base + i * 1000 + 86400000),
      listedAt, updatedAt: listedAt, sourceSubmissionId: 'sub-old-' + i,
    });
  }
  assert.equal(await db.count('activities', {}), 20501);
  const feed = await get(listAnnouncements, db, { kind: 'activity', page: '1', pageSize: '20' });
  const acts = await get(listActivities, db);
  assert.deepEqual(ids(acts), ['live']);
  assert.deepEqual(ids(feed), ['ann-live']);
  assert.equal(feed.total, 1);
  assert.equal(feed.partial, false);
  assert.equal(feed.hasMore, false);
});

test('v10-Additional-1: listAnnouncements since delta includes late-approved announcements', async () => {
  const db = makeMemoryDb();
  const fetchedAt = iso(Date.now() - 60000);
  await db.insert('stations', { _id: 'st1', name: '示例站', status: 'listed', updatedAt: fetchedAt });
  const notice = {
    _id: 'delayed', kind: 'station', stationId: 'st1', stationName: '示例站',
    title: '周末开放时间', content: '周六正常开放。', status: 'pending_review', fetchedAt, lastSeenAt: fetchedAt,
  };
  await db.insert('announcements', notice);
  const before = await get(listAnnouncements, db, { kind: 'station' });
  assert.equal(before.total, 0);
  await delay(15);
  const reviewedAt = iso(Date.now());
  await db.update('announcements', 'delayed', { status: 'listed', reviewedAt, updatedAt: reviewedAt });
  await db.insert('announcements', {
    ...notice, status: 'listed', reviewedAt, updatedAt: reviewedAt,
    _id: 'new', title: '下周开放时间', content: '下周一正常开放。',
    fetchedAt: reviewedAt, lastSeenAt: reviewedAt,
  });
  const delta = await get(listAnnouncements, db, { kind: 'station', since: before.serverTime });
  assert.deepEqual(ids(delta).sort(), ['delayed', 'new']);
});
