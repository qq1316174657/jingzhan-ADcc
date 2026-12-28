import fs from 'node:fs';
import assert from 'node:assert';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m04 = read('../src/modules/04-checkin-engine.js');
const m20 = read('../src/modules/20-checkin-plugins.js');

let pass = 0, fail = 0;
const pending = [];
const t = (name, fn) => {
  pending.push((async () => {
    try { await fn(); pass++; console.log('PASS', name); }
    catch (e) { fail++; console.log('FAIL', name, e && e.message ? e.message : e); }
  })());
};
function extract(src, name) {
  const sig = src.indexOf('async function ' + name + '(');
  const idx = sig >= 0 ? sig : src.indexOf('function ' + name + '(');
  assert(idx >= 0, name + ' missing');
  let d = 0;
  const start = src.indexOf('{', idx);
  for (let k = start; k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}') { d--; if (d === 0) return src.slice(idx, k + 1); }
  }
  throw new Error('unterminated ' + name);
}

// P0-1 ckPageAct 真形状：queue_timeout / origin_lock / 发出后抛错
function makePageAct(stubs) {
  const code = [extract(m04, 'ckGuardActionForOutcome'), extract(m04, 'ckPageAct')].join('\n');
  return new Function('stubs', `
    const { hasWebAct, ckIsAbortedNow, sameOriginUrlResolve, ckGuardGate, buildCkHint,
      ckMarkSubmitted, ckClearSubmitGuardIf, withWebActSlot, withOriginWebLock,
      prepareAccountWebRequest, switchNativeAcctSession, syncAcctWebStorage, getCred, siteOrigin, webActNative,
      diagSwallow, ckCancelledAmbiguous, ckRelearnGenericOnce } = stubs;
    ${code}
    return ckPageAct;
  `)(stubs);
}
function pageActStubs(over) {
  const calls = { mark: 0, clearIf: [] };
  const base = {
    hasWebAct: () => true,
    ckIsAbortedNow: () => false,
    sameOriginUrlResolve: (st, u) => u,
    ckGuardGate: async () => null,
    buildCkHint: () => ({}),
    ckMarkSubmitted: () => { calls.mark++; return 111; },
    ckClearSubmitGuardIf: (st, ts) => { calls.clearIf.push(ts); return true; },
    withWebActSlot: fn => fn(),
    withOriginWebLock: (o, fn) => fn(),
    prepareAccountWebRequest: async () => true,
    switchNativeAcctSession: () => {},
    syncAcctWebStorage: async () => {},
    getCred: () => ({}),
    siteOrigin: () => 'https://x.example',
    webActNative: async () => ({ clicked: true }),
    diagSwallow: () => {},
    ckCancelledAmbiguous: () => false,
    ckRelearnGenericOnce: async () => null,
  };
  return { stubs: Object.assign(base, over || {}), calls };
}
t('P0-1a queue_timeout 未落守卫、fail/preClick/notSubmitted 可降级', async () => {
  const { stubs, calls } = pageActStubs({
    withWebActSlot: async () => ({ timeout: true, queued: true, notSubmitted: true, preClick: true, error: 'queue_timeout' }),
  });
  const r = await makePageAct(stubs)({ id: 's' }, 'https://x.example/checkin', 0, {});
  assert.equal(r.kind, 'fail'); assert.equal(r.preClick, true); assert.equal(r.notSubmitted, true);
  assert.equal(calls.mark, 0, '排队超时不应落守卫');
});
t('P0-1b origin_lock_timeout 清标降级、不毒化守卫', async () => {
  const { stubs, calls } = pageActStubs({
    withOriginWebLock: () => { throw new Error('origin_lock_timeout'); },
  });
  const r = await makePageAct(stubs)({ id: 's' }, 'https://x.example/checkin', 0, {});
  assert.equal(r.kind, 'fail'); assert.equal(r.preClick, true); assert.equal(r.notSubmitted, true);
  assert.equal(calls.mark, 0, '等锁超时未点击不应落守卫');
});
t('P0-1c 原生发出后抛错保留守卫 unconfirmed 不降级', async () => {
  const { stubs, calls } = pageActStubs({
    webActNative: async () => { throw new Error('bridge died'); },
  });
  const r = await makePageAct(stubs)({ id: 's' }, 'https://x.example/checkin', 0, {});
  assert.equal(r.kind, 'unconfirmed'); assert.equal(r.submitted, true);
  assert(calls.mark >= 1, '发出前应已落守卫');
  assert.equal(calls.clearIf.length, 0, '发出后抛错不得清守卫');
});

// P0-2 needVisible 语义拆分 + generic 接口先行
t('P0-2 fallback visible 不关接口优先，manual/learned 仍页面优先', () => {
  const code = [extract(m04, 'ckHasManualPageCfg'), extract(m04, 'ckEffectiveNeedVisible'),
    extract(m04, 'ckShouldAutoApiFirst')].join('\n');
  const fns = new Function(`
    function normalizeCkAnchor(a) { return a || null; }
    function hasCkSteps(st) { return !!(st && Array.isArray(st.ckSteps) && st.ckSteps.length); }
    function stationFamily(st) { return st.adapterResolved || 'newapi'; }
    ${code}
    return { ckEffectiveNeedVisible, ckShouldAutoApiFirst };
  `)();
  // 星驰 Sub2 + 包 fallback 误写存量
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'sub2', ckNeedVisible: true, pluginId: 'p', pluginCheckinMode: 'page', ckPage: '/checkin/', pluginCkPage: '/checkin/' }), true);
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'sub2', ckNeedVisible: true, ckNeedVisibleSrc: 'pack-fallback' }), true);
  // chat generic
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'generic', ckNeedVisible: true, ckNeedVisibleSrc: 'pack-fallback' }), true);
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'generic' }), true);
  // 真需前台
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'sub2', ckNeedVisible: true, ckNeedVisibleSrc: 'manual' }), false);
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'sub2', ckNeedVisible: true, ckNeedVisibleSrc: 'learned' }), false);
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'sub2', ckNeedVisible: true, pluginId: 'p', pluginCheckinMode: 'visible' }), false);
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'sub2', ckNeedVisible: true }), false, '无包存量照旧认');
  // 写入端：fallback 不写 needVisible
  assert(!/wantVisible = mode === 'visible' \|\|/.test(m20), '20 写入端仍把 fallback 写成 needVisible');
  assert(m20.includes("st.ckNeedVisible = mode === 'visible'"), '20 应只认 mode=visible');
});

// P0-3 explicit 无金额直通 + 核验终局截止
t('P0-3a explicit 无金额直接 done 不轮询', async () => {
  let poll = 0;
  const tail = new Function('deps', `
    const { verifyBalanceCredited, recordCkIncome, markCheckinDone, saveStations, fmtMoneyDelta } = deps;
    return (${extract(m04, 'ckCreditedTail')});
  `)({
    verifyBalanceCredited: async () => { poll++; return { credited: false }; },
    recordCkIncome: () => {}, markCheckinDone: () => {}, saveStations: () => {},
    fmtMoneyDelta: (st, a) => '+' + a,
  });
  const r = await tail({}, 10, 'sub2', null, { explicit: true });
  assert.equal(r.kind, 'done'); assert.equal(poll, 0);
});
t('P0-3b 核验终局截止：刷新挂住也按时收口', async () => {
  let refreshN = 0;
  const verify = new Function('deps', `
    const { readLiveBal, refreshStation, sleepMs } = deps;
    return (${extract(m04, 'verifyBalanceCredited')});
  `)({
    readLiveBal: () => 10,
    refreshStation: () => { refreshN++; return new Promise(() => {}); },
    sleepMs: ms => new Promise(r => setTimeout(r, Math.min(ms, 5))),
  });
  const t0 = Date.now();
  const v = await verify({}, 10, { wait1: 1, wait2: 1, wait3: 1, maxMs: 300 });
  assert(Date.now() - t0 < 1500, '核验应终局收口，实际 ' + (Date.now() - t0) + 'ms');
  assert.equal(v.credited, false); assert.equal(v.rr, 'timeout');
  assert(refreshN >= 1);
});
t('P0-3c before 为空只刷一轮', async () => {
  let refreshN = 0;
  const verify = new Function('deps', `
    const { readLiveBal, refreshStation, sleepMs } = deps;
    return (${extract(m04, 'verifyBalanceCredited')});
  `)({
    readLiveBal: () => 10,
    refreshStation: async () => { refreshN++; return 'ok'; },
    sleepMs: () => Promise.resolve(),
  });
  await verify({}, null, { wait1: 1, wait2: 1, wait3: 1 });
  assert.equal(refreshN, 1);
});

// P0-4 visit/relogin 短 TTL + 守卫不刷新时间戳
t('P0-4a visit 守卫满 30 分钟证据不明清守卫重试，未满 hold', () => {
  const decide = new Function(`return (${extract(m04, 'ckGuardDecision')});`)();
  const base = { guardTs: 1000, evidence: { state: 'unknown' }, idempotentDaily: true };
  assert.equal(decide({ ...base, guardAgeMs: 29 * 60 * 1000 }).action, 'hold');
  assert.equal(decide({ ...base, guardAgeMs: 31 * 60 * 1000 }).action, 'clear-proceed');
  assert.equal(decide({ guardTs: 1000, evidence: { state: 'unknown' }, guardAgeMs: 99999999 }).action, 'hold', '非幂等型不吃 TTL');
});
t('P0-4b ckMarkSubmitted 保留最早戳，clearIf 只清自己那标', () => {
  const store = {};
  let cred = {};
  const code = [
    'var _ckSubmitGuard = {}; var _CK_GUARD_LS = "g"; var _CK_GUARD_MAX_MS = 26*3600*1000; var _ckGuardLoaded = false;',
    extract(m01, '_ckGuardEntryNormalize'), extract(m01, '_loadCkGuardStore'), extract(m01, '_saveCkGuardStore'),
    extract(m01, 'ckSubmitGuardTs'), extract(m01, 'ckMarkSubmitted'),
    extract(m01, 'ckClearSubmitGuard'), extract(m01, 'ckClearSubmitGuardIf'),
  ].join('\n');
  const fns = new Function('deps', `
    const { ckGuardKey, stationTodayStr, getCred, setCred, acctKeyOf, diagSwallow, localStorage, window } = deps;
    ${code}
    return { ckMarkSubmitted, ckSubmitGuardTs, ckClearSubmitGuardIf };
  `)({
    ckGuardKey: () => 'a|2026-12-26', stationTodayStr: () => '2026-12-26',
    getCred: () => cred, setCred: (st, c) => { cred = c; },
    acctKeyOf: () => 'a', diagSwallow: () => {},
    localStorage: { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } },
    window: {},
  });
  const ts1 = fns.ckMarkSubmitted({});
  const ts2 = fns.ckMarkSubmitted({});
  assert.equal(ts2, ts1, '重复落标不得刷新时间戳');
  assert.equal(fns.ckClearSubmitGuardIf({}, ts1 + 999), false, '戳不匹配不得清');
  assert.equal(fns.ckSubmitGuardTs({}), ts1);
  assert.equal(fns.ckClearSubmitGuardIf({}, ts1), true);
  assert.equal(fns.ckSubmitGuardTs({}), 0);
});

// P0-5 180/70 竞态：排队超时后槽位不泄漏、后续任务可跑
t('P0-5 排队超时不泄漏槽位，后续任务正常执行', async () => {
  const seg = m04.slice(m04.indexOf('var WEB_ACT_JS_MAX = 4;'), m04.indexOf('function webActNativeRaw'));
  const gate = new Function('diagSwallow', seg +
    '; return { withWebActSlot, getActive: () => _webActActive, getWaitLen: () => _webActWaiters.length };')(() => {});
  const blockers = [];
  const running = [];
  for (let i = 0; i < 4; i++) running.push(gate.withWebActSlot(() => new Promise(r => blockers.push(r))));
  const q = await gate.withWebActSlot(async () => 'never', { waitTimeoutMs: 20 });
  assert.equal(q.error, 'queue_timeout');
  blockers.forEach(r => r('ok'));
  await Promise.all(running);
  assert.equal(gate.getActive(), 0);
  assert.equal(await gate.withWebActSlot(async () => 'after'), 'after');
  assert.equal(gate.getActive(), 0);
});

// Q 复审前置门槛：20s/8s 嵌套强制收口 + 60s 基线边界
t('Q门槛 核验嵌套计时强制终态与基线边界', async () => {
  let refreshN = 0;
  const verify = new Function('deps', `
    const { readLiveBal, refreshStation, sleepMs } = deps;
    return (${extract(m04, 'verifyBalanceCredited')});
  `)({
    readLiveBal: () => 10,
    refreshStation: () => { refreshN++; return new Promise(() => {}); },
    sleepMs: ms => new Promise(r => setTimeout(r, Math.min(ms, 5))),
  });
  const t0 = Date.now();
  const v = await verify({}, 10, { wait1: 1, wait2: 1, wait3: 1, maxMs: 1000 });
  const elapsed = Date.now() - t0;
  assert(elapsed >= 900 && elapsed < 1600, '应在封顶时刻强制收口，实际 ' + elapsed + 'ms');
  assert.equal(v.rr, 'timeout');
  const balFresh = new Function('deps', `
    const { readLiveBal } = deps;
    return (${extract(m04, 'ckBalFresh')});
  `)({ readLiveBal: st => st.live.balance });
  const now = 1000000000;
  assert.equal(balFresh({ live: { balance: 5, balanceAt: now - 55000 } }, now), true, '55s 基线可用');
  assert.equal(balFresh({ live: { balance: 5, balanceAt: now - 65000 } }, now), false, '65s 基线陈旧不用');
  assert.equal(balFresh({ live: { balance: 5, balanceAt: now - 65000, updatedAt: now } }, now), false, 'updatedAt 新不救陈旧 balanceAt');
});

await Promise.all(pending);
console.log(`checkin-p0-20261226: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
