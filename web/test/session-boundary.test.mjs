import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../src/modules/01b-session-boundary.js', import.meta.url), 'utf8');
const ctx = { window: {}, console, Promise, Math, Date, Object, setTimeout, clearTimeout };
ctx.globalThis = ctx.window;
vm.runInNewContext(src, ctx);

const { createAccountSessionBoundary } = ctx.window;
assert.equal(typeof createAccountSessionBoundary, 'function');

let pass = 0;
async function test(name, fn) {
  await fn();
  pass++;
}

await test('reentrant origin lock avoids self-deadlock and passes rollbackBackup:true', async () => {
  let cred = { token: 'old' };
  let lastOpts = null;
  let lastAcct = null;
  const b = createAccountSessionBoundary({
    siteOrigin: () => 'https://a.example',
    getCredFor: () => cred,
    setCredFor: (_st, c, acct, opts) => { cred = c; lastAcct = acct; lastOpts = opts; return true; },
    switchSession: () => true,
    writeWebLs: () => true,
  });
  const st = { id: 's1', siteUrl: 'https://a.example', activeAcctId: 'default' };
  const acct = { id: 'alt2', _slotGen: 1 };
  const res = await b.run(st, acct, {}, async (c) => {
    const rb = await b.rollback(st, acct, { token: 'restored' }, { reentrantToken: c.lockToken });
    return { rb, reentered: c.reentered };
  });
  assert.equal(res.rb.ok, true);
  assert.equal(cred.token, 'restored');
  assert.equal(lastAcct && lastAcct.id, 'alt2');
  assert.equal(lastOpts && lastOpts.rollbackBackup, true);
});

await test('fail-closed when session switch or webStorage sync fails', async () => {
  let ran = false;
  const b1 = createAccountSessionBoundary({
    siteOrigin: () => 'https://b.example',
    switchSession: () => false,
    writeWebLs: () => true,
  });
  const r1 = await b1.run({ id: 's2' }, { id: 'a1', _slotGen: 0 }, {}, () => { ran = true; });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'session_switch_failed');
  assert.equal(ran, false);

  const b2 = createAccountSessionBoundary({
    siteOrigin: () => 'https://b.example',
    switchSession: () => true,
    writeWebLs: () => false,
  });
  const r2 = await b2.run({ id: 's2' }, { id: 'a1', _slotGen: 0 }, {}, () => { ran = true; });
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'web_storage_sync_failed');
  assert.equal(ran, false);
});

await test('_slotGen CAS blocks late callback from overwriting replaced account', async () => {
  let saved = { token: 'v1' };
  const b = createAccountSessionBoundary({
    siteOrigin: () => 'https://c.example',
    getCredFor: () => saved,
    setCredFor: (_st, c) => { saved = c; return true; },
    switchSession: () => true,
    writeWebLs: () => true,
  });
  const acct = { id: 'default', _slotGen: 1 };
  const committed = await b.run({ id: 's3' }, acct, {}, async (c) => {
    acct._slotGen = 2;
    assert.equal(c.isStale(), true);
    return c.commitCred({ token: 'late-stale' });
  });
  assert.equal(committed, false);
  assert.equal(saved.token, 'v1');
});

await test('withOriginLock times out cleanly without bypassing active holder', async () => {
  const b = createAccountSessionBoundary({ siteOrigin: () => 'https://d.example' });
  let releaseHolder;
  const holderDone = new Promise((r) => { releaseHolder = r; });
  const events = [];
  const p1 = b.withOriginLock('https://d.example', { timeoutMs: 200 }, async () => {
    events.push('h1-start');
    await holderDone;
    events.push('h1-end');
  });
  await assert.rejects(
    () => b.withOriginLock('https://d.example', { timeoutMs: 20 }, async () => { events.push('h2-bad'); }),
    /origin_lock_timeout/
  );
  const p3 = b.withOriginLock('https://d.example', { timeoutMs: 200 }, async () => {
    events.push('h3-after-h1');
  });
  releaseHolder();
  await Promise.all([p1, p3]);
  assert.deepEqual(events, ['h1-start', 'h1-end', 'h3-after-h1']);
});

console.log(`session-boundary ${pass}/${pass}`);
