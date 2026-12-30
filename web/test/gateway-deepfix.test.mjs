// 网关 JS 审计修复：代理非法不进路由/okModels TTL 与 fail 优先/类型过滤/
// 删除并集/slug 稳定/probe 账号隔离/stationStats 新键与 selfTest。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..', '..');
const src = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) pass++; else { fail++; console.log('FAIL', l); } };

function loadGw() {
  const store = {};
  const sb = {
    console, Date, JSON, Math, Promise, setTimeout, clearTimeout,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    document: { getElementById: () => null, querySelectorAll: () => [] },
    stations: [],
    chatModelHealth: {}, drawModelHealth: {},
    esc: (s) => String(s == null ? '' : s),
    tipMsg: () => {}, diagSwallow: () => {}, saveChatHealthStore: () => {},
    parseJsonSafe: (s) => { try { return JSON.parse(s); } catch { return null; } },
    syncActiveToAccount: () => {},
    ensureAccounts: (st) => st.accounts,
    effApiBase: (st) => st.apiBase || 'https://x.example/v1',
    getCredReadOnly: (st, a) => a._cred || {},
    callKeysOf: (cred) => cred.keys || [],
    acctKeyOf: (st, a) => st.id + '::' + a.id,
    connSummaryFor: (st, a) => (a._cred && a._cred._cs) || null,
    isNoKeySentinel: (k) => !k || k === '__NO_KEY__',
    keyMetaOf: () => [],
    stationCostTierOf: () => 1,
    normalizeKnownClientUa: (u) => u || '',
    isDrawingCapableModel: (m) => /gpt-image/.test(String(m)),
    modelKindOf: (m) => {
      const s = String(m).toLowerCase();
      if (/rerank/.test(s)) return { kind: 'rerank' };
      if (/whisper/.test(s)) return { kind: 'stt' };
      if (/sora/.test(s)) return { kind: 'video' };
      if (/gpt-image/.test(s)) return { kind: 'image' };
      if (/embed/.test(s)) return { kind: 'embedding' };
      return { kind: 'chat' };
    },
  };
  sb.crypto = globalThis.crypto;
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(src('web/src/modules/17-local-gateway.js'), sb);
  return sb;
}
const NOW = Date.now();
const DAY = 24 * 3600 * 1000;
function acct(id, over) {
  return Object.assign({ id, label: id, models: ['gpt-a', 'gpt-b', 'rerank-x', 'whisper-1', 'sora-1', 'gpt-image-1', 'text-embed-1'],
    _cred: { keys: ['sk-testkey123'] } }, over || {});
}
function station(over) {
  const a = acct('default');
  return Object.assign({ id: 'st1', name: 'TestSite', activeAcctId: 'default', accounts: [a],
    models: a.models, _modelVerifyMap: {} }, over || {});
}

// 代理非法：不进路由 + 明示；合法清错误
{
  const sb = loadGw();
  const st = station({ proxy: { mode: 'http', host: '', port: 8080 } });
  st._modelVerifyMap['st1::default'] = { 'gpt-a': { ok: true, at: NOW } };
  sb.stations = [st];
  ok(sb.buildGatewayRoutesPayload().length === 0, 'proxy host empty: no route');
  ok(!!st._gwProxyError, 'proxy host empty: _gwProxyError set');
  st.proxy = { mode: 'socks', host: '127.0.0.1', port: 99999 };
  ok(sb.buildGatewayRoutesPayload().length === 0 && !!st._gwProxyError, 'proxy port invalid: no route + error');
  st.proxy = { mode: 'http', host: '127.0.0.1', port: 8080 };
  const r = sb.buildGatewayRoutesPayload();
  ok(r.length === 1 && r[0].proxySpec === 'http://127.0.0.1:8080', 'proxy valid: route with spec');
  ok(!st._gwProxyError, 'proxy valid: error cleared');
}

// okModels TTL / cs vs fail / skipped / 类型过滤
{
  const sb = loadGw();
  const st = station({});
  st._modelVerifyMap['st1::default'] = {
    'gpt-a': { ok: true, at: NOW - 8 * DAY },          // 过期 ok
    'gpt-b': { ok: true },                              // 无 at 旧记录保留
    'rerank-x': { ok: true, at: NOW },
    'whisper-1': { ok: true, at: NOW },
    'sora-1': { ok: true, at: NOW },
    'gpt-image-1': { ok: true, at: NOW },
    'text-embed-1': { ok: true, at: NOW },
  };
  sb.stations = [st];
  const r = sb.buildGatewayRoutesPayload();
  ok(r.length === 1, 'ttl: route exists');
  ok(!r[0].models.includes('gpt-a'), 'ttl: expired ok excluded');
  ok(r[0].models.includes('gpt-b'), 'ttl: no-at ok retained');
  ok(!r[0].models.includes('rerank-x') && !r[0].models.includes('whisper-1') && !r[0].models.includes('sora-1'),
    'kind: rerank/stt/video excluded from onlyVerified');
  ok(r[0].models.includes('gpt-image-1'), 'kind: verified image included');
  ok(r[0].models.includes('text-embed-1'), 'kind: embedding included');
}
{
  const sb = loadGw();
  const st = station({});
  st.accounts[0]._cred._cs = { ok: true, model: 'gpt-a', at: NOW - DAY, ms: 10 };
  st._modelVerifyMap['st1::default'] = { 'gpt-a': { ok: false, at: NOW }, 'gpt-b': { ok: true, at: NOW } };
  sb.stations = [st];
  let r = sb.buildGatewayRoutesPayload();
  ok(!r[0].okModels.includes('gpt-a'), 'cs ok does not override newer vmap fail');
  st.accounts[0]._cred._cs = { ok: true, model: 'gpt-a', at: NOW + DAY, ms: 10 };
  r = sb.buildGatewayRoutesPayload();
  ok(r[0].okModels.includes('gpt-a'), 'cs ok newer than fail flips');
  // skipped 不覆盖旧 ok
  st.accounts[0]._cred._cs = { ok: true, model: 'gpt-a', at: NOW - DAY, ms: 10 };
  st._modelVerifyMap['st1::default'] = { 'gpt-a': { ok: false, skipped: true, at: NOW }, 'gpt-b': { ok: true, at: NOW } };
  r = sb.buildGatewayRoutesPayload();
  ok(r[0].okModels.includes('gpt-a'), 'skipped keeps old ok');
}

// 删除并集 + slug 稳定 + probe 隔离（多账号）
{
  const sb = loadGw();
  const a1 = acct('acct_main'); const a2 = acct('acct_sub.2', { deletedModels: ['gpt-b'] });
  const st = station({ accounts: [a1, a2], activeAcctId: 'acct_main', deletedModels: ['gpt-a'],
    probeShape: 'messages', probePath: '/v1/messages', probeCompat: 'no_beta', probeUa: 'StationUA',
    probeCache: { claude: { shape: 'messages' } } });
  st._modelVerifyMap['st1::acct_main'] = { 'gpt-a': { ok: true, at: NOW }, 'gpt-b': { ok: true, at: NOW } };
  st._modelVerifyMap['st1::acct_sub.2'] = { 'gpt-a': { ok: true, at: NOW }, 'gpt-b': { ok: true, at: NOW } };
  sb.stations = [st];
  const r = sb.buildGatewayRoutesPayload();
  ok(r.length === 2, 'multi: two routes');
  const r2 = r.find((x) => x.acctId === 'acct_sub.2');
  ok(r2 && !r2.models.includes('gpt-a') && !r2.models.includes('gpt-b'), 'deleted union applies to non-active acct');
  ok(r2 && r2.deletedModels.includes('gpt-a') && r2.deletedModels.includes('gpt-b'), 'deletedModels payload is union');
  ok(r[0].providerSlug === 'testsite-acct_main' && r2.providerSlug === 'testsite-acct_sub-2',
    'slug uses cleaned acctId suffix: ' + r.map((x) => x.providerSlug).join(','));
  ok(r.every((x) => x.probeShape === '' && x.probePath === '' && x.probeCompat === '' && x.defaultUa === ''
    && Object.keys(x.probeCache).length === 0), 'multi acct without combo: probe fields empty, no station inherit');
  a2.probeCombo = { openai: { shape: 'responses', path: '/v1/responses', compat: 'bearer_auth', ua: 'ComboUA' } };
  const rB = sb.buildGatewayRoutesPayload();
  const r2B = rB.find((x) => x.acctId === 'acct_sub.2');
  ok(r2B.probeShape === 'responses' && r2B.probePath === '/v1/responses' && r2B.probeCompat === 'bearer_auth'
    && r2B.defaultUa === 'ComboUA' && r2B.probeCache.openai.shape === 'responses', 'acct probeCombo preferred');
  const r1B = rB.find((x) => x.acctId === 'acct_main');
  ok(r1B.probeShape === '', 'other acct still isolated');
}
// 单账号沿用站级 probe + slug 不变
{
  const sb = loadGw();
  const st = station({ probeShape: 'chat', probeUa: 'StationUA', probeCache: { openai: { shape: 'chat' } } });
  st._modelVerifyMap['st1::default'] = { 'gpt-a': { ok: true, at: NOW } };
  sb.stations = [st];
  const r = sb.buildGatewayRoutesPayload();
  ok(r[0].providerSlug === 'testsite', 'single acct slug unchanged');
  ok(r[0].probeShape === 'chat' && r[0].defaultUa === 'StationUA' && r[0].probeCache.openai.shape === 'chat',
    'single acct inherits station probe');
}

// stationStats 新键 + acctId 健康 + selfTest
{
  const sb = loadGw();
  const st = station({ accounts: [acct('acct_main'), acct('acct_sub')], activeAcctId: 'acct_main' });
  sb.stations = [st];
  sb.applyGwStationStatsWriteback({
    'st1::acct_sub': { stId: 'st1', acctId: 'acct_sub', selfTest: true, totalReq: 1, okReq: 0, failReq: 1,
      lastAt: NOW, lastStatus: 502, lastModel: 'gpt-a' },
  });
  ok(!sb.chatModelHealth['st1::acct_sub::gpt-a'], 'selfTest fail does not write fail health');
  sb.applyGwStationStatsWriteback({
    'st1::acct_sub': { stId: 'st1', acctId: 'acct_sub', selfTest: false, totalReq: 2, okReq: 0, failReq: 2,
      lastAt: NOW + 1000, lastStatus: 502, lastModel: 'gpt-a' },
  });
  ok(sb.chatModelHealth['st1::acct_sub::gpt-a'] && sb.chatModelHealth['st1::acct_sub::gpt-a'].ok === false,
    'real fail recorded to gs.acctId');
  ok(!sb.chatModelHealth['st1::acct_main::gpt-a'], 'fail not recorded to active acct');
  sb.applyGwStationStatsWriteback({
    'st1::acct_sub': { stId: 'st1', acctId: 'acct_sub', selfTest: true, totalReq: 3, okReq: 1, failReq: 2,
      lastAt: NOW + 2000, lastStatus: 200, lastModel: 'gpt-b', ewmaMs: 50 },
  });
  ok(sb.chatModelHealth['st1::acct_sub::gpt-b'] && sb.chatModelHealth['st1::acct_sub::gpt-b'].ok === true,
    'selfTest success may record ok health');
  // 旧键兼容
  sb.applyGwStationStatsWriteback({
    st1: { totalReq: 1, okReq: 1, failReq: 0, lastAt: NOW + 3000, lastStatus: 200, lastModel: 'gpt-a', ewmaMs: 30 },
  });
  ok(sb.chatModelHealth['st1::acct_main::gpt-a'] && sb.chatModelHealth['st1::acct_main::gpt-a'].ok === true,
    'legacy stId key compat: health to active acct');
}

// 源码断言：B 项
{
  const m01 = src('web/src/modules/01-core-bridge-state.js');
  ok(m01.includes("k.length > 8 ?") && m01.includes("'••••••••'"), 'maskKey <=8 fully masked');
  const m09 = src('web/src/modules/09-native-ops-backup.js');
  ok(m09.includes("'token', 'webToken'") && m09.includes("'password', 'passwd'") && m09.includes('isSensitiveHeaderKey'),
    'redactDiagText covers token/password/sensitive headers');
  const m10 = src('web/src/modules/10-chat-core-sandbox.js');
  ok(!/chatCfg\.(webSearch|thinkingLevel|nativePersistent)\s*=[^=]/.test(m10)
    && !m10.includes('chatCfg.nativePersistent !==') && !/^\s+(webSearch|thinkingLevel|nativePersistent):/m.test(m10),
    'chatCfg dead fields removed');
  ok(m10.includes('delete chatCfg.webSearch;'), 'stored dead fields deleted');
  const m14 = src('web/src/modules/14-chat-canvas-pk-voice.js');
  ok(m14.includes("attempts = ['chat-stream', 'chat', 'responses', 'images'];"), 'chat-wrapped order');
  ok(m14.includes("attempts = ['chat-stream', 'chat', 'gemini', 'responses', 'images'];"), 'gemini order images last');
}

// GW403 联动：检测/拉取后同步网关 + 站型包下拉 App 内风格
{
  const m05 = src('web/src/modules/05-connectivity-probe.js');
  ok((m05.match(/syncGatewayRoutesNow/g) || []).length >= 3, 'GW403 conn batch/single/all-models sync gateway');
  const m03 = src('web/src/modules/03-adapters-refresh.js');
  ok((m03.match(/syncGatewayRoutesNow/g) || []).length >= 2, 'GW403 model pull sync gateway');
  const m20 = src('web/src/modules/20-checkin-plugins.js');
  ok(m20.includes('class="f-input sp-bind-select"'), 'GW403 stationpack select app style');
  const css = src('web/src/styles/01-base-layout.css');
  ok(css.includes('.sp-bind-select'), 'GW403 sp-bind-select css');
}
console.log(`gateway-deepfix: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
