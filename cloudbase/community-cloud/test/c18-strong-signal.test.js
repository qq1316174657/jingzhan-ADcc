'use strict';
process.env.COMMUNITY_DB = 'memory';
// C18 强信号加固：自动通过模式不变，矛盾/贫瘠/空模型/邀请无注册证据转人工。
const { test } = require('node:test');
const assert = require('node:assert');
const { verifyStation } = require('../lib/verify');
const RICH = { system_name: 'Demo站', register_enabled: true, email_verification: true,
  github_oauth: true, version: 'v0.9.0', quota_per_unit: 500000, display_in_currency: true };
function makeFetch(o) {
  o = o || {};
  return function (url) {
    const u = String(url);
    const json = (status, obj) => Promise.resolve({ status, headers: new Map(), text: async () => JSON.stringify(obj) });
    if (u.endsWith('/api/status')) return json(200, { success: true, data: o.statusData || RICH });
    if (u.endsWith('/api/v1/settings/public')) return o.sub2
      ? json(200, { code: 0, data: { site_name: 'Demo站', registration_enabled: true, version: '1.0', email_verify_enabled: true, github_oauth_enabled: true } })
      : json(404, { code: 404, message: 'not found' });
    if (u.endsWith('/v1/models')) return o.emptyModels ? json(200, { data: [] }) : json(401, { error: { message: 'unauthorized' } });
    if (u.includes('/register')) return Promise.resolve({ status: 200, headers: new Map(),
      text: async () => o.inviteBody || '<html><body>注册账号</body></html>' });
    return Promise.resolve({ status: 200, headers: new Map(), text: async () => '<html><title>Demo</title>欢迎</html>' });
  };
}
const run = (o, input) => verifyStation(Object.assign(
  { name: 'Demo站', url: 'https://demo.example.com', type: 'newapi',
    inviteUrl: 'https://demo.example.com/register?aff=u1' }, input || {}),
  { fetchImpl: makeFetch(o), skipDnsCheck: true });
test('C18 rich consistent station still auto-passes', async () => {
  assert.strictEqual((await run({})).verdict, 'pass');
});
test('C18 minimal fake config -> human', async () => {
  const r = await run({ statusData: { system_name: 'Demo站', register_enabled: true } });
  assert.strictEqual(r.verdict, 'needs_human');
  assert.ok(r.reasons.some((x) => x.includes('字段过少')));
});
test('C18 dual strong fingerprint -> human', async () => {
  const r = await run({ sub2: true });
  assert.strictEqual(r.verdict, 'needs_human');
});
test('C18 type mismatch -> human', async () => {
  const r = await run({}, { type: 'sub2api' });
  assert.strictEqual(r.verdict, 'needs_human');
});
test('C18 empty models array -> human', async () => {
  const r = await run({ emptyModels: true });
  assert.strictEqual(r.verdict, 'needs_human');
});
test('C18 invite without register evidence -> human', async () => {
  const r = await run({ inviteBody: '<html><body>hello</body></html>' },
    { inviteUrl: 'https://demo.example.com/invite?aff=u1' });
  assert.strictEqual(r.verdict, 'needs_human');
});
