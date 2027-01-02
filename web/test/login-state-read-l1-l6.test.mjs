import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const m01 = read('web/src/modules/01-core-bridge-state.js');
const m02 = read('web/src/modules/02-views-render.js');
const m03 = read('web/src/modules/03-adapters-refresh.js');

function section(src, start, end) {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `source section unavailable: ${start}`);
  return src.slice(a, b);
}

let pass = 0;

// L1: bridgeCall passes acctKey to MuseBridge.webFetchEx when available
{
  assert.ok(
    m01.includes("fnName === 'webFetch' && opts.acctKey && typeof MuseBridge.webFetchEx === 'function'"),
    'L1 bridgeCall must route webFetch with acctKey to MuseBridge.webFetchEx'
  );
  pass += 1;
}

// L3: refreshStation does not whitewash failed webLogin session when only Key models succeed
{
  const refSec = section(m03, '  async function refreshStation(', '  function acctRefreshable(');
  assert.ok(refSec.includes('var sessionFailed = false;'), 'L3 tracks sessionFailed');
  assert.ok(refSec.includes('if (st.webLogin && sessionFailed)'), 'L3 guards models-only branch on webLogin && sessionFailed');
  assert.ok(refSec.includes('st._modelsOnlyUpdated = true;'), 'L3 marks _modelsOnlyUpdated');
  assert.ok(
    refSec.includes('!(st.webLogin && sessionFailed && st.live.balance == null)'),
    'L3 keyQuota without wallet cannot whitewash failed webLogin session'
  );
  assert.ok(
    m03.includes("vst._modelsOnlyUpdated ? (pfx + '模型已更新 · 登录态读取超时')"),
    'L3 refreshOne toast honestly reports models-only update with login timeout'
  );
  pass += 5;
}

// L4: tagFor dynamic VM tests (never falsely displays 实时数据 on timeout / missing balance / stale)
{
  const tagCode = section(m01, '  function tagFor(', '  function noteFor(');
  const ctx = {
    Date,
    Number,
    resolveAcctLoginView: (st) => st._mockLview || { state: 'valid', expired: false },
  };
  vm.createContext(ctx);
  vm.runInContext(tagCode, ctx);

  // Timeout with cached live -> 读取超时 (warn), NOT 实时数据
  const tNet = ctx.tagFor({
    state: 'ok', webLogin: true,
    live: { balance: null, updatedAt: Date.now() },
    _mockLview: { state: 'net', expired: false },
  });
  assert.equal(tNet.text, '读取超时', 'L4 net timeout shows 读取超时');
  assert.ok(tNet.cls.includes('warn'), 'L4 net timeout uses warn class');

  // WAF with cached live -> 人机盾拦截 (warn)
  const tWaf = ctx.tagFor({
    state: 'ok', webLogin: true,
    live: { balance: 10, updatedAt: Date.now() },
    _mockLview: { state: 'waf', expired: false },
  });
  assert.equal(tWaf.text, '人机盾拦截', 'L4 waf shows 人机盾拦截');

  // Valid login but balance missing -> 余额暂缺 (warn)
  const tNoBal = ctx.tagFor({
    state: 'ok', webLogin: true,
    live: { balance: null, updatedAt: Date.now() },
    _mockLview: { state: 'valid', expired: false },
  });
  assert.equal(tNoBal.text, '余额暂缺', 'L4 missing balance shows 余额暂缺');

  // Stale balance -> 缓存数据
  const tStale = ctx.tagFor({
    state: 'ok', webLogin: true,
    live: { balance: 12.5, balanceStale: true, updatedAt: Date.now() },
    _mockLview: { state: 'valid', expired: false },
  });
  assert.equal(tStale.text, '缓存数据', 'L4 stale balance shows 缓存数据');

  // Healthy fresh balance -> 实时数据 (live)
  const tOk = ctx.tagFor({
    state: 'ok', webLogin: true,
    live: { balance: 12.5, balanceStale: false, updatedAt: Date.now() },
    _mockLview: { state: 'valid', expired: false },
  });
  assert.equal(tOk.text, '实时数据', 'L4 fresh balance shows 实时数据');
  assert.ok(tOk.cls.includes('live'), 'L4 fresh balance uses live class');
  pass += 7;
}

// L5: detail banner & extraNotes prioritize session timeout/WAF over misleading tokenError/swap-key
{
  const detSec = section(m02, '  var note = formatAlertReadableText(noteFor(st), 180);', '  var lc0 = lastConnOf(cred0);');
  const idxSessBanner = detSec.indexOf('当前线路响应超时、站点拥堵/维护或触发人机盾');
  const idxKeyBanner = detSec.indexOf('API 密钥或访问令牌已失效（401/403）');
  assert.ok(idxSessBanner > 0 && idxKeyBanner > idxSessBanner, 'L5 session timeout/WAF banner takes precedence over swap-key banner');
  assert.ok(
    detSec.includes('if (st.tokenError && st.live && _sessLiveValidDet)'),
    'L5 only says 当前用登录态读取 when session read is genuinely valid without sessionError'
  );
  assert.ok(
    detSec.includes('(st.tokenError && (!st.webLogin || direct0))'),
    'L5 swap-key banner does not trigger from tokenError on webLogin station'
  );
  pass += 3;
}

// L6: stationFetcher sticky webview timeout falls back to native sessionFetch & resets transportResolved
{
  const sfCode = section(m02, '  function stationFetcher(', '  /* ---------- New API 适配器');
  let savedCount = 0;
  let webCalls = 0;
  let nativeCalls = 0;
  const ctx = {
    Object, String, JSON,
    probeHitsByStation: {},
    mergeUserByStation: {},
    acctKeyOf: (st) => st.id,
    siteOrigin: (st) => st.siteUrl,
    originOf: (u) => new URL(u).origin,
    noteServerDate: () => {},
    hasSameOriginPeer: () => false,
    hasWebFetch: () => true,
    saveStations: () => { savedCount++; },
    wafShielded: () => false,
    webFetch: async () => { webCalls++; return { ok: false, status: 0, text: '', error: 'webfetch origin timeout' }; },
    sessionFetch: async () => { nativeCalls++; return { ok: true, status: 200, text: '{"success":true,"data":{"quota":500000}}' }; },
  };
  vm.createContext(ctx);
  vm.runInContext(sfCode, ctx);

  const st = { id: 'ar1', siteUrl: 'https://agentrouter.org', transportResolved: 'webview' };
  const fetcher = ctx.stationFetcher(st, {});
  const res = await fetcher('https://agentrouter.org/api/user/self', { method: 'GET' });
  assert.equal(webCalls, 1, 'L6 tried sticky webview first');
  assert.equal(nativeCalls, 1, 'L6 fell back to native sessionFetch after webview timeout');
  assert.equal(res.ok, true, 'L6 returned successful native fallback response');
  assert.equal(st.transportResolved, 'native', 'L6 cleared sticky webview and reset transportResolved to native');
  assert.equal(st._sessionVia, 'native', 'L6 updated _sessionVia to native');
  assert.equal(savedCount, 1, 'L6 persisted reset transportResolved');

  // L6 dataFor guard
  assert.ok(
    m01.includes('var _skipDeltaOnFail = !!(!_hasBalForDelta && st.sessionError);'),
    'L6 dataFor skips fabricating costFromDelta when balance missing + sessionError'
  );
  pass += 7;
}

console.log(`login-state-read-l1-l6 ${pass}/${pass} passed`);
