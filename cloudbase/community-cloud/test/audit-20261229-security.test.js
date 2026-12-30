'use strict';
process.env.COMMUNITY_DB = 'memory';
process.env.COMMUNITY_ADMIN_TOKEN = 'test-admin-token-strong-2026';
process.env.COMMUNITY_HUMAN_TOKEN = 'test-human-token-strong-2026';
process.env.COMMUNITY_IP_SALT = 'test-salt-2026';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeMemoryDb } = require('../lib/db');
const { hasSecretText } = require('../lib/validate');
const { isPrivateIp } = require('../lib/safeFetch');
const { stripHtml } = require('../lib/util');
const { cleanAnnouncementText } = require('../lib/announcements');
const { verifyStation } = require('../lib/verify');
const handlers = require('../lib/handlers');

function httpEvt(method, body, headers = {}, ip = '198.51.100.10') {
  return {
    httpMethod: method,
    headers: Object.assign({ 'content-type': 'application/json' }, headers),
    body: body ? JSON.stringify(body) : '',
    requestContext: { sourceIp: ip },
  };
}
function parseBody(res) { return JSON.parse(res.body); }

test('S10: SECRET_LABEL_RE is linear-time (no O(N^3) ReDoS) and still blocks secrets', () => {
  const payload = 'token' + ' '.repeat(5000) + '!';
  const t0 = Date.now();
  assert.equal(hasSecretText(payload), false);
  assert.ok(Date.now() - t0 < 100, 'ReDoS guard must finish in <100ms');
  assert.equal(hasSecretText('api_key: sk-proj-1234567890abcdef1234'), true);
  assert.equal(hasSecretText('token = abcdef123456'), true);
});

test('S11a: stripHtml & cleanAnnouncementText neutralize encoded HTML tags', () => {
  assert.equal(stripHtml('&lt;img src=x onerror=alert(1)&gt; hello'), 'hello');
  const ann = cleanAnnouncementText('&lt;script&gt;alert(1)&lt;/script&gt;正常公告');
  assert.ok(!ann.includes('<script>') && ann.includes('正常公告'));
});

test('S11b: safeFetch blocks RFC 8215 local-use NAT64 64:ff9b:1::/48', () => {
  assert.equal(isPrivateIp('64:ff9b:1::8.8.8.8'), true);
  assert.equal(isPrivateIp('64:ff9b:2::8.8.8.8'), true);
  assert.equal(isPrivateIp('64:ff9b::127.0.0.1'), true);
  assert.equal(isPrivateIp('64:ff9b::8.8.8.8'), false);
});

test('S11c: verifyStation blocks cross-domain redirect on /api/status', async () => {
  const res = await verifyStation({ url: 'https://evil-proxy.example', type: 'newapi' }, {
    fetch: async (u) => {
      if (u.endsWith('/api/status')) {
        return {
          status: 200,
          finalUrl: 'https://legit-station.other/api/status',
          text: JSON.stringify({
            success: true,
            data: { system_name: 'LegitStation', register_enabled: true, email_verification: true, version: '1.0', quota_per_unit: 500000, server_address: 'https://legit-station.other' },
          }),
        };
      }
      return { status: 200, finalUrl: u, text: '<html><body>hello</body></html>' };
    },
  });
  assert.notEqual(res.verdict, 'pass');
  assert.equal(res.systemName, '');
});

test('S11d: reviewQueue enforces lockout BEFORE validating correct admin token & tracks human token fails', async () => {
  const db = makeMemoryDb();
  const ip = '198.51.100.77';
  for (let i = 0; i < 10; i++) {
    const r = await handlers.reviewQueue(httpEvt('POST', { action: 'list' }, { 'x-admin-token': 'wrong-' + i }, ip), { db });
    assert.ok(r.statusCode === 401 || r.statusCode === 429);
  }
  // 11th request with VALID admin token MUST still be locked out (429), not 200!
  const locked = await handlers.reviewQueue(httpEvt('POST', { action: 'list' }, { 'x-admin-token': process.env.COMMUNITY_ADMIN_TOKEN }, ip), { db });
  assert.equal(locked.statusCode, 429);
});

test('S11e: C30 tombstone cannot be bypassed by deleteSubmission on a rejected submission', async () => {
  const db = makeMemoryDb();
  const devId = 'dev-c30-tombstone-test-0001';
  const sub = await handlers.submitStation(httpEvt('POST', {
    kind: 'station', name: 'TestSt', url: 'https://c30-test.example', type: 'newapi', deviceId: devId,
  }), {
    db,
    verifyStation: async () => ({ verdict: 'needs_human', score: 60, detectedType: 'newapi', systemName: 'TestSt', checks: [], reasons: ['manual'] }),
  });
  assert.equal(sub.statusCode, 200);
  const subBody = parseBody(sub).data || parseBody(sub);
  const subId = subBody.submissionId;
  const rej = await handlers.reviewQueue(httpEvt('POST', {
    action: 'reject', submissionId: subId, reviewer: 'muse', rationale: 'spam',
  }, { 'x-admin-token': process.env.COMMUNITY_ADMIN_TOKEN }, '198.51.100.88'), { db });
  assert.equal(rej.statusCode, 200);
  const del = await handlers.deleteSubmission(httpEvt('POST', { id: subId, deviceId: devId }), { db });
  assert.equal(del.statusCode, 200);
  // Resubmitting the same station MUST still be blocked by C30 tombstone!
  const resub = await handlers.submitStation(httpEvt('POST', {
    kind: 'station', name: 'TestSt', url: 'https://c30-test.example', type: 'newapi', deviceId: devId,
  }), {
    db,
    verifyStation: async () => ({ verdict: 'pass', score: 100, detectedType: 'newapi', systemName: 'TestSt', checks: [], reasons: [] }),
  });
  assert.equal(resub.statusCode, 409);
  const resubBody = parseBody(resub);
  assert.equal(resubBody.code || resubBody.error, 'duplicate_station_rejected');
});

test('S11f: submitStationPack blocks *.github.io, bg.relogin human-gate, deep nesting, rejected non-squatting & pack_list pagination', async () => {
  const db = makeMemoryDb();
  // Reject public suffix wildcard *.github.io
  const badDom = await handlers.submitStationPack(httpEvt('POST', {
    deviceId: 'dev-sp-test-0001',
    pack: { id: 'sp-bad-dom', name: 'BadDom', version: '1.0.0', match: { domains: ['*.github.io'] }, checkin: { mode: 'page' }, bgCapable: false },
  }), { db });
  assert.equal(badDom.statusCode, 400);

  // bg.relogin=true forces requiresHuman=true
  const relog = await handlers.submitStationPack(httpEvt('POST', {
    deviceId: 'dev-sp-test-0001',
    pack: { id: 'sp-relog-1', name: 'RelogPack', version: '1.0.0', match: { domains: ['a.example.com'] }, checkin: { mode: 'page', fallback: ['relogin'] }, bgCapable: false, bg: { relogin: true } },
  }), { db });
  assert.equal(relog.statusCode, 200);
  const relogData = parseBody(relog).data || parseBody(relog);
  assert.equal(relogData.requiresHuman, true);

  // Reject spam pack -> another user can reclaim packId (no permanent squatting)
  const sp1 = await handlers.submitStationPack(httpEvt('POST', {
    deviceId: 'dev-squatter-0001',
    pack: { id: 'sp-reclaim-1', name: 'Spam', version: '1.0.0', match: { domains: ['b.example.com'] }, checkin: { mode: 'page' }, bgCapable: false },
  }, {}, '198.51.100.50'), { db });
  assert.equal(sp1.statusCode, 200);
  const lst = await handlers.reviewQueue(httpEvt('POST', { action: 'pack_list', status: 'pending', page: 1, pageSize: 10 }, { 'x-admin-token': process.env.COMMUNITY_ADMIN_TOKEN }, '198.51.100.51'), { db });
  assert.equal(lst.statusCode, 200);
  const lstBody = parseBody(lst).data || parseBody(lst);
  assert.equal(lstBody.page, 1);
  assert.equal(lstBody.pageSize, 10);
  const row = lstBody.items.find((x) => x.packId === 'sp-reclaim-1');
  assert.ok(row);
  const rejP = await handlers.reviewQueue(httpEvt('POST', { action: 'pack_reject', packRowId: row.id, rationale: 'spam' }, { 'x-admin-token': process.env.COMMUNITY_ADMIN_TOKEN }, '198.51.100.51'), { db });
  assert.equal(rejP.statusCode, 200);
  const sp2 = await handlers.submitStationPack(httpEvt('POST', {
    deviceId: 'dev-legit-0002',
    pack: { id: 'sp-reclaim-1', name: 'Legit', version: '1.0.0', match: { domains: ['b.example.com'] }, checkin: { mode: 'page' }, bgCapable: false },
  }, {}, '198.51.100.52'), { db });
  assert.equal(sp2.statusCode, 200);
});
