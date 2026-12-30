// 回归测试：网关与站内模型连通持久性（彻底根治“必须手工测连通否则断联”）
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..', '..');
const src = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');

let pass = 0, fail = 0;
const ok = (c, l) => {
  if (c) pass++;
  else { fail++; console.log('FAIL:', l); }
};

function loadGw() {
  const store = {};
  let saveStationsCalls = 0;
  let routeSyncCalls = 0;
  const sb = {
    console, Date, JSON, Math, Promise, setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
    crypto: globalThis.crypto,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    document: { getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {}, hidden: false },
    stations: [],
    chatModelHealth: {}, drawModelHealth: {},
    esc: (s) => String(s == null ? '' : s),
    tipMsg: () => {}, diagSwallow: () => {}, saveChatHealthStore: () => {},
    saveStations: () => { saveStationsCalls++; },
    scheduleGatewayRouteSync: () => { routeSyncCalls++; },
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
      if (/gpt-image/.test(s)) return { kind: 'image' };
      if (/embed/.test(s)) return { kind: 'embedding' };
      return { kind: 'chat' };
    },
  };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(src('web/src/modules/17-local-gateway.js'), sb);
  sb._counts = () => ({ saveStationsCalls, routeSyncCalls });
  return sb;
}

const NOW = Date.now();
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function makeStation() {
  const a = { id: 'default', label: '主号', models: ['claude-sonnet-4', 'gpt-4o', 'deepseek-v3'], _cred: { keys: ['sk-live-key-123'] } };
  return {
    id: 'st1', name: 'MainSite', activeAcctId: 'default', accounts: [a], models: a.models,
    _modelVerifyMap: {
      'st1::default': {
        'claude-sonnet-4': { ok: true, at: NOW - 2 * DAY, ms: 200 },
        'gpt-4o': { ok: true, at: NOW - 6 * DAY, ms: 180 },
      },
    },
  };
}

// 1. 单次瞬时 502 不将模型踢出 fallbackModels（不会锁死 7 天），10 分钟后自动恢复进主 okModels
{
  const sb = loadGw();
  const st = makeStation();
  sb.stations = [st];
  sb.applyGwStationStatsWriteback({
    'st1::default': {
      stId: 'st1', acctId: 'default', selfTest: false,
      totalReq: 5, okReq: 4, failReq: 1, lastAt: NOW - 2 * MIN, lastStatus: 502, lastModel: 'claude-sonnet-4',
    },
  });
  ok(sb.chatModelHealth['st1::default::claude-sonnet-4'].transient === true, 'gateway 502 marked transient');
  let r = sb.buildGatewayRoutesPayload();
  ok(r.length === 1, 'transient 502: route still exists');
  ok(!r[0].models.includes('claude-sonnet-4'), 'transient 502 (2m ago): demoted from primary verified models');
  ok(r[0].fallbackModels.includes('claude-sonnet-4'), 'transient 502 (single): stays in fallbackModels for auto self-heal');

  // 12 分钟后瞬时失败自动过期，原 _modelVerifyMap 的 ok 自动生效
  sb.chatModelHealth['st1::default::claude-sonnet-4'].at = NOW - 12 * MIN;
  r = sb.buildGatewayRoutesPayload();
  ok(r[0].models.includes('claude-sonnet-4'), 'transient 502 auto-heals back to primary models after 10 min');
}

// 2. 硬性失败（404）在 2 小时内屏蔽，超过 2 小时后自动回归救援池而非锁死 7 天
{
  const sb = loadGw();
  const st = makeStation();
  sb.stations = [st];
  sb.chatModelHealth['st1::default::claude-sonnet-4'] = {
    ok: false, ms: 0, at: NOW - 30 * MIN, failCount: 1, code: 404, transient: false, reason: '模型不可用',
  };
  let r = sb.buildGatewayRoutesPayload();
  ok(!r[0].models.includes('claude-sonnet-4') && !r[0].fallbackModels.includes('claude-sonnet-4'),
    'hard 404 within 2h: blocked from primary & fallback');

  sb.chatModelHealth['st1::default::claude-sonnet-4'].at = NOW - 3 * HOUR;
  r = sb.buildGatewayRoutesPayload();
  ok(r[0].models.includes('claude-sonnet-4') || r[0].fallbackModels.includes('claude-sonnet-4'),
    'hard 404 older than 2h: auto-heals instead of 7-day permanent death');
}

// 3. 网关实况 2xx（liveVerified + logs）对多模型全部续期 _modelVerifyMap，防止 7 天硬过期
{
  const sb = loadGw();
  const st = makeStation();
  st._modelVerifyMap['st1::default']['gpt-4o'] = { ok: true, at: NOW - 8 * DAY, ms: 180 }; // 已超 7 天
  sb.stations = [st];
  // 过期前：gpt-4o 不在主 models，但在 fallbackModels 可被实况拉起
  let r0 = sb.buildGatewayRoutesPayload();
  ok(!r0[0].models.includes('gpt-4o') && r0[0].fallbackModels.includes('gpt-4o'),
    'expired verified model stays routable via fallbackModels');

  // 网关 liveVerified 上报 gpt-4o 与 deepseek-v3 2xx 实况成功（覆盖多模型，不局限于 single lastModel）
  sb.applyGwStationStatsWriteback({}, [
    { stId: 'st1', acctId: 'default', model: 'gpt-4o', at: NOW, ms: 150 },
    { stId: 'st1', acctId: 'default', model: 'deepseek-v3', at: NOW, ms: 210 },
  ]);
  ok(st._modelVerifyMap['st1::default']['gpt-4o'].at >= NOW - 1000, 'liveVerified renews _modelVerifyMap.at for gpt-4o');
  ok(st._modelVerifyMap['st1::default']['deepseek-v3'].ok === true, 'liveVerified promotes fallback model deepseek-v3');
  const r1 = sb.buildGatewayRoutesPayload();
  ok(r1[0].models.includes('gpt-4o') && r1[0].models.includes('deepseek-v3'),
    'renewed & promoted models immediately appear in primary models');
}

// 4. 源码级契约检查：SQLite modelHealth 恢复 + 站内选模器健康一致 + 瞬时不毒化 _modelVerifyMap + Rust LIVE_VERIFIED_MAP
{
  const javaDb = src('native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java');
  ok(javaDb.includes('out.put("modelHealth", mhObj);') && javaDb.includes('"relayChatModelHealth_v1"'),
    'MirrorDbHelper.handleBootstrap hydrates modelHealth');

  const m00 = src('web/src/modules/00-rust-core-runtime.js');
  ok(m00.includes('hydrateModelHealth: function'), 'MirrorDb exposes hydrateModelHealth()');

  const m10 = src('web/src/modules/10-chat-core-sandbox.js');
  ok(m10.includes('window.MirrorDb.hydrateModelHealth()'), '10-chat hydrates chatModelHealth from SQLite first');
  ok(m10.includes('var hs0 = getModelHealthState(st, a, m);') && m10.includes('hs0.provenOk'),
    'renderChatModelPicker uses getModelHealthState for only-ok filter');

  const m13 = src('web/src/modules/13-chat-continuous-loop.js');
  ok(m13.includes('if (!isTransientModelErr || fCnt >= 3)'),
    'markModelAndStationFailure does not overwrite _modelVerifyMap on single transient failure');
  ok(m13.includes('scheduleGatewayRouteSync()'),
    'recordModelLiveSuccess syncs promoted models to local gateway');

  const m17 = src('web/src/modules/17-local-gateway.js');
  ok(m17.includes('ensureGwBgKeepaliveTimer'), '17-local-gateway runs 60s background live-status keepalive sync');

  const gwRs = src('rust-core/src/gateway.rs');
  ok(gwRs.includes('LIVE_VERIFIED_MAP') && gwRs.includes('reset_http_client_pool()') && gwRs.includes('"liveVerified": snapshot_live_verified()'),
    'Rust gateway has LIVE_VERIFIED_MAP promotion, status export, and stale pool reset');
}

console.log(`gateway-connectivity-persistence: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
