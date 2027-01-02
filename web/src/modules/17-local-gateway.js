
/* ================= v4.1.10 · 本地与局域网聚合网关（Rust 原生转发 · auto/ 智能路由） ================= */
var GW_CFG_LS;
var GW_SVG;
var gwCfg;
var gwRuntime;
var gwKeyRevealed;
var gwModelViewMode;
var gwExpandedAutoGroup;
var _gwRouteSyncT;
var _gwPollTimer;
var _gwInited;

function genLocalGwKey() {
  var hex = '';
  var _cry = (typeof window !== 'undefined' && window.crypto) || (typeof globalThis !== 'undefined' && globalThis.crypto) || null;
  if (_cry && typeof _cry.getRandomValues === 'function') {
    var arr = new Uint8Array(24);
    _cry.getRandomValues(arr);
    for (var i = 0; i < arr.length; i++) {
      hex += ('0' + arr[i].toString(16)).slice(-2);
    }
    return 'sk-jz-' + hex;
  }
  throw new Error('crypto.getRandomValues unavailable: refused weak gateway key generation');
}
function genLocalGwAckKey() {
  return 'sk-jz-ck-' + genLocalGwKey().slice(6);
}

/* Lazy, idempotent initializer so hoisted calls during 10-chat-core-sandbox init NEVER see undefined gwCfg/gwRuntime/GW_SVG */
function ensureGwInit() {
  if (_gwInited && gwCfg && gwRuntime) return;
  _gwInited = true;
  GW_CFG_LS = 'relayLocalGwCfgV1';
  GW_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M12 7.5V12m0 0-5.2 4.2M12 12l5.2 4.2"/></svg>';
  if (!gwCfg || typeof gwCfg !== 'object') {
    gwCfg = {
      enabled: false,
      port: 18080,
      allowLan: false,
      lanTls: false,
      tlsFingerprint: '',
      apiKey: '',
      checkinAckKey: '',
      strategy: 'smart',
      onlyVerified: true,
      affinity: true,
      failover: true,
      crossProtocol: true,
      autoContinue: false,
      clientHeaderProfile: 'auto',
      turnLimitGuard: true,
      turnFoldThreshold: 80,
      connectTimeoutSec: 0,
      firstByteTimeoutSec: 0,
      idleTimeoutSec: 0,
      bodyTimeoutSec: 0,
      modelPolicies: [],
      modelAliases: [],
      clients: []
    };
  }
  if (!gwRuntime || typeof gwRuntime !== 'object') {
    gwRuntime = {
      running: false,
      port: 18080,
      allowLan: false,
      lanTls: false,
      lanIps: [],
      autoModels: 0,
      providerModels: 0,
      routeCount: 0,
      totalRequests: 0,
      okRequests: 0,
      failoverCount: 0,
      affinityHits: 0,
      translatedCount: 0,
      breakerOpenCount: 0,
      learnedCount: 0,
      stationStats: {},
      clientUsage: {},
      logs: []
    };
  }
  if (typeof gwKeyRevealed !== 'boolean') gwKeyRevealed = false;
  if (typeof gwModelViewMode !== 'string') gwModelViewMode = 'auto';
  if (typeof gwExpandedAutoGroup !== 'string') gwExpandedAutoGroup = '';
  try {
    var raw = localStorage.getItem(GW_CFG_LS);
    if (raw) {
      var o = JSON.parse(raw);
      if (o && typeof o === 'object') {
        gwCfg.enabled = !!o.enabled;
        var p = parseInt(o.port, 10);
        if (p >= 1024 && p <= 65535) gwCfg.port = p;
        gwCfg.allowLan = !!o.allowLan;
        gwCfg.lanTls = !!o.lanTls;
        if (typeof o.tlsFingerprint === 'string') gwCfg.tlsFingerprint = o.tlsFingerprint;
        if (typeof o.apiKey === 'string' && o.apiKey.trim().length >= 16) {
          gwCfg.apiKey = o.apiKey.trim(); /* 旧版明文迁移:读入后 saveGwCfg 擦除 */
          gwCfg._legacyKeyInLs = true;
        }
        if (o.strategy === 'smart' || o.strategy === 'cost' || o.strategy === 'order' || o.strategy === 'rotate') gwCfg.strategy = o.strategy;
        gwCfg.onlyVerified = o.onlyVerified !== false;
        gwCfg.affinity = o.affinity !== false;
        gwCfg.failover = o.failover !== false;
        gwCfg.crossProtocol = o.crossProtocol !== false;
        var _gwAllowProf = { auto: 1, claude: 1, opencode: 1, codex: 1, cherry: 1, cursor: 1, cline: 1, roo: 1, kilo: 1, copilot: 1, 'grok-cli': 1, trae: 1, qoder: 1, minimal: 1 };
        if (_gwAllowProf[o.clientHeaderProfile]) {
          gwCfg.clientHeaderProfile = o.clientHeaderProfile;
        }
        gwCfg.turnLimitGuard = o.turnLimitGuard !== false;
        if (o.turnFoldThreshold != null && isFinite(Number(o.turnFoldThreshold))) {
          var _tf = Math.round(Number(o.turnFoldThreshold));
          gwCfg.turnFoldThreshold = _tf === 0 ? 0 : Math.max(20, Math.min(200, _tf));
        }
        gwCfg.autoContinue = !!o.autoContinue;
        var _clampTo = function (v) { var n = parseInt(v, 10); return (!isNaN(n) && n > 0 && n <= 3600) ? n : 0; };
        gwCfg.connectTimeoutSec = _clampTo(o.connectTimeoutSec);
        gwCfg.firstByteTimeoutSec = _clampTo(o.firstByteTimeoutSec);
        gwCfg.idleTimeoutSec = _clampTo(o.idleTimeoutSec);
        gwCfg.bodyTimeoutSec = _clampTo(o.bodyTimeoutSec);
        if (Array.isArray(o.modelPolicies)) {
          gwCfg.modelPolicies = o.modelPolicies.filter(function (p) { return p && typeof p.modelPattern === 'string' && p.modelPattern.trim(); }).slice(0, 64).map(function (p) {
            return {
              modelPattern: String(p.modelPattern).trim().slice(0, 128),
              strategy: ['smart','cost','order','rotate','priority','latency','stability','expiry'].indexOf(p.strategy) >= 0 ? p.strategy : 'smart',
              preferredRoutes: Array.isArray(p.preferredRoutes) ? p.preferredRoutes.map(function (x) { return String(x || '').trim(); }).filter(Boolean).slice(0, 16) : []
            };
          });
        }
        if (Array.isArray(o.modelAliases)) {
          gwCfg.modelAliases = o.modelAliases.filter(function (a) { return a && typeof a.alias === 'string' && a.alias.trim() && typeof a.targetModel === 'string' && a.targetModel.trim(); }).slice(0, 64).map(function (a) {
            return {
              alias: String(a.alias).trim().slice(0, 64),
              targetModel: String(a.targetModel).trim().slice(0, 128),
              strategy: ['smart','cost','order','rotate','priority','latency','stability','expiry'].indexOf(a.strategy) >= 0 ? a.strategy : '',
              preferredRoutes: Array.isArray(a.preferredRoutes) ? a.preferredRoutes.map(function (x) { return String(x || '').trim(); }).filter(Boolean).slice(0, 16) : [],
              preferSameProtocol: a.preferSameProtocol !== false
            };
          });
        }
        if (Array.isArray(o.clients)) {
          gwCfg.clients = o.clients.filter(function (c) { return c && typeof c.id === 'string' && c.id.trim(); }).slice(0, 64).map(function (c) {
            return {
              id: String(c.id).trim().slice(0, 64),
              name: String(c.name || c.id).trim().slice(0, 64),
              apiKey: '',
              revoked: !!c.revoked,
              allowedModels: Array.isArray(c.allowedModels) ? c.allowedModels.map(function (x) { return String(x || '').trim(); }).filter(Boolean).slice(0, 64) : [],
              budgetRequests: Math.max(0, parseInt(c.budgetRequests, 10) || 0),
              budgetTokens: Math.max(0, parseInt(c.budgetTokens, 10) || 0),
              reserveTokensPerReq: Math.max(100, parseInt(c.reserveTokensPerReq, 10) || 1000)
            };
          });
        }
      }
    }
  } catch (eLg) { typeof diagSwallow === 'function' && diagSwallow('17:101', eLg); }
  if (!gwCfg.apiKey && typeof Store !== 'undefined' && Store && typeof Store.get === 'function') {
    var _gwLockedBoot = (typeof isAppLockedNow === 'function' && isAppLockedNow());
    if (!_gwLockedBoot) {
      try {
        var storedKey = Store.get('cred_gateway_key');
        if (typeof storedKey === 'string' && storedKey.trim().length >= 16) gwCfg.apiKey = storedKey.trim();
        var storedAckKey = Store.get('cred_gateway_ack_key');
        if (typeof storedAckKey === 'string' && storedAckKey.trim().length >= 16) gwCfg.checkinAckKey = storedAckKey.trim();
        loadGwClientKeysFromStore();
      } catch (eGk) { typeof diagSwallow === 'function' && diagSwallow('17:gwkey', eGk); }
    } else {
      gwCfg._keyPendingUnlock = true;
    }
  }
  if (!gwCfg.apiKey && !gwCfg._keyPendingUnlock) gwCfg.apiKey = genLocalGwKey();
  if (!gwCfg.checkinAckKey && !gwCfg._keyPendingUnlock) gwCfg.checkinAckKey = genLocalGwAckKey();
  if (gwCfg._legacyKeyInLs && !gwCfg._keyPendingUnlock) { delete gwCfg._legacyKeyInLs; saveGwCfg(); }
}

function loadGwClientKeysFromStore() {
  if (typeof Store === 'undefined' || !Store || typeof Store.get !== 'function') return;
  if (typeof isAppLockedNow === 'function' && isAppLockedNow()) return;
  try {
    var raw = Store.get('cred_gateway_clients');
    var map = raw ? JSON.parse(raw) : null;
    if (map && typeof map === 'object' && Array.isArray(gwCfg.clients)) {
      gwCfg.clients.forEach(function (c) {
        if (c && c.id && typeof map[c.id] === 'string' && map[c.id].trim().length >= 16) {
          c.apiKey = map[c.id].trim();
        }
      });
    }
  } catch (eCk) { typeof diagSwallow === 'function' && diagSwallow('17:gwClientKeysLoad', eCk); }
}

function clearGwKeysInMemoryOnLock() {
  if (!gwCfg || typeof gwCfg !== 'object') return;
  gwCfg.apiKey = '';
  gwCfg.checkinAckKey = '';
  gwCfg._keyPendingUnlock = true;
  gwKeyRevealed = false;
  if (Array.isArray(gwCfg.clients)) {
    gwCfg.clients.forEach(function (c) { if (c && typeof c === 'object') c.apiKey = ''; });
  }
}

function reloadGwKeyAfterUnlock() {
  ensureGwInit();
  if (typeof isAppLockedNow === 'function' && isAppLockedNow()) return false;
  var found = '';
  if (typeof Store !== 'undefined' && Store && typeof Store.get === 'function') {
    try {
      var sk = Store.get('cred_gateway_key');
      if (typeof sk === 'string' && sk.trim().length >= 16) found = sk.trim();
      var sak = Store.get('cred_gateway_ack_key');
      if (typeof sak === 'string' && sak.trim().length >= 16) gwCfg.checkinAckKey = sak.trim();
      loadGwClientKeysFromStore();
    } catch (eGkU) { typeof diagSwallow === 'function' && diagSwallow('17:gwkeyUnlock', eGkU); }
  }
  var needSave = !!gwCfg._legacyKeyInLs;
  delete gwCfg._keyPendingUnlock;
  if (found) {
    gwCfg.apiKey = found;
  } else if (!gwCfg.apiKey) {
    gwCfg.apiKey = genLocalGwKey();
    needSave = true;
  }
  if (!gwCfg.checkinAckKey) {
    gwCfg.checkinAckKey = genLocalGwAckKey();
    needSave = true;
  }
  if (needSave) { delete gwCfg._legacyKeyInLs; saveGwCfg(); }
  return true;
}

ensureGwInit();

function saveGwCfg() {
  ensureGwInit();
  var okSave = true;
  /* 网关密钥只进加密凭据库 cred_gateway_key,localStorage/SQLite
     KV/journal 只存无密钥配置。无原生桥(浏览器预览)时密钥仅内存,
     不落明文。 */
  try {
    if (gwCfg.apiKey && typeof Store !== 'undefined' && Store) {
      if (typeof Store.putSync === 'function') okSave = Store.putSync('cred_gateway_key', gwCfg.apiKey) !== false;
      else if (typeof Store.put === 'function') okSave = Store.put('cred_gateway_key', gwCfg.apiKey) !== false;
    }
    if (gwCfg.checkinAckKey && typeof Store !== 'undefined' && Store && !(typeof isAppLockedNow === 'function' && isAppLockedNow())) {
      if (typeof Store.putSync === 'function') { if (Store.putSync('cred_gateway_ack_key', gwCfg.checkinAckKey) === false) okSave = false; }
      else if (typeof Store.put === 'function') { if (Store.put('cred_gateway_ack_key', gwCfg.checkinAckKey) === false) okSave = false; }
    }
    if (Array.isArray(gwCfg.clients) && typeof Store !== 'undefined' && Store && !(typeof isAppLockedNow === 'function' && isAppLockedNow())) {
      var cKeyMap = {};
      gwCfg.clients.forEach(function (c) {
        if (c && c.id && typeof c.apiKey === 'string' && c.apiKey.trim().length >= 16) cKeyMap[c.id] = c.apiKey.trim();
      });
      var cJson = JSON.stringify(cKeyMap);
      if (typeof Store.putSync === 'function') { if (Store.putSync('cred_gateway_clients', cJson) === false) okSave = false; }
      else if (typeof Store.put === 'function') { if (Store.put('cred_gateway_clients', cJson) === false) okSave = false; }
    }
  } catch (eGk2) { okSave = false; typeof diagSwallow === 'function' && diagSwallow('17:gwkeySave', eGk2); }
  try {
    var pub = Object.assign({}, gwCfg);
    delete pub.apiKey;
    delete pub.checkinAckKey;
    delete pub._legacyKeyInLs;
    delete pub._keyPendingUnlock;
    if (Array.isArray(pub.clients)) {
      pub.clients = pub.clients.map(function (c) {
        var copy = Object.assign({}, c);
        delete copy.apiKey;
        return copy;
      });
    }
    localStorage.setItem(GW_CFG_LS, JSON.stringify(pub));
  } catch (eSg) { okSave = false; typeof diagSwallow === 'function' && diagSwallow('17:112', eSg); }
  return okSave;
}

function hasNativeGateway() {
  return !!(window.MuseBridge && typeof MuseBridge.gatewayInvoke === 'function');
}

function callNativeGateway(cmd, payloadObj) {
  if (!hasNativeGateway()) return { ok: false, preview: true, error: '当前为浏览器预览环境，请在真机使用本地聚合网关' };
  try {
    var raw = MuseBridge.gatewayInvoke(cmd, JSON.stringify(payloadObj || {}));
    return parseJsonSafe(raw) || { ok: false, error: '返回解析失败' };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

function refreshGwLanIps(showToast) {
  if (window.MuseBridge && typeof MuseBridge.gatewayGetLanIps === 'function') {
    try {
      var raw = MuseBridge.gatewayGetLanIps();
      var arr = parseJsonSafe(raw);
      if (Array.isArray(arr)) {
        gwRuntime.lanIps = arr.filter(function (x) { return typeof x === 'string' && x.length >= 7; });
      }
    } catch (eIp) { typeof diagSwallow === 'function' && diagSwallow('17:137', eIp); }
  }
  syncGwUiAll();
  if (showToast) {
    tipMsg(gwRuntime.lanIps.length ? ('已获取局域网地址：' + gwRuntime.lanIps[0]) : '未检测到 Wi-Fi 局域网 IP，请检查网络连接');
  }
}

function gwLocalBaseUrl() {
  ensureGwInit();
  var p = (gwRuntime.running && gwRuntime.port) ? gwRuntime.port : gwCfg.port;
  return 'http://127.0.0.1:' + p + '/v1';
}

function gwLanBaseUrl() {
  ensureGwInit();
  var p = (gwRuntime.running && gwRuntime.port) ? gwRuntime.port : gwCfg.port;
  var ip = (gwRuntime.lanIps && gwRuntime.lanIps.length) ? gwRuntime.lanIps[0] : '';
  var tlsNow = gwRuntime.running ? !!gwRuntime.lanTls : !!gwCfg.lanTls;
  return ip ? ((tlsNow ? 'https://' : 'http://') + ip + ':' + p + '/v1') : '';
}

function maskGwKey(k) {
  var s = String(k || '');
  if (s.length <= 12) return s;
  return s.slice(0, 10) + '••••••' + s.slice(-4);
}

function gwSlugOf(st) {
  var raw = String((st && (st.name || st.id)) || '').trim();
  var out = raw.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-').replace(/^-+|-+$/g, '');
  return out || String((st && st.id) || 'site').toLowerCase();
}

function orderGatewayKeys(cred, ks) {
  if (!Array.isArray(ks) || !ks.length) return [];
  var meta = (typeof keyMetaOf === 'function') ? keyMetaOf(cred) : [];
  var buckets = [[], [], [], []];
  var seen = Object.create(null);
  /* Q P0-D 自愈：rejected 超过 1 小时自动重入队尾待复验（分组恢复/误判
     不永久排除）；新鲜死钥仍不进网关，全死新鲜则整站不进路由 */
  var REJECTED_SELF_HEAL_MS = 3600 * 1000;
  for (var i = 0; i < ks.length; i++) {
    var k = String(ks[i] || '').trim();
    if (!k || isNoKeySentinel(k) || seen[k]) continue;
    seen[k] = true;
    var m = meta[i];
    if (m && m.state === 'ok' && m.grade === 'callable') buckets[0].push(k);
    else if (m && m.state === 'ok') buckets[1].push(k);
    else if (!m || m.state !== 'rejected') buckets[2].push(k);
    else if (m.at && (Date.now() - m.at) > REJECTED_SELF_HEAL_MS) buckets[3].push(k);
  }
  /* GW403：新鲜 rejected 不进网关（降权仍会被选首）；过期自愈钥只排队尾 */
  return buckets[0].concat(buckets[1], buckets[2], buckets[3]).slice(0, 8);
}

function pickBestGatewayKey(cred, ks) {
  var ordered = orderGatewayKeys(cred, ks);
  return ordered.length ? ordered[0] : '';
}

var _gwVerifySaveTimer = null;
function _gwIsTransientFailRec(rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (rec.transient === true) return true;
  if (rec.code !== undefined && rec.code !== null && rec.code !== '') {
    var code = Number(rec.code);
    if (isFinite(code) && (code === 0 || code === 429 || code >= 500)) return true;
  }
  var txt = String(rec.reason || rec.text || '');
  return /50[0234]|429|超时|限流|timeout|连接失败|upstream_error|net/i.test(txt);
}
function _gwScheduleVerifySave() {
  if (typeof saveStations !== 'function') return;
  if (_gwVerifySaveTimer) return;
  _gwVerifySaveTimer = setTimeout(function () {
    _gwVerifySaveTimer = null;
    try { saveStations(); } catch (eVs) { typeof diagSwallow === 'function' && diagSwallow('17:vs', eVs); }
  }, 3000);
}
function _gwRenewVerifyMapFromLive(st, actId, model, ms, ts) {
  if (!st || !model || typeof acctKeyOf !== 'function') return { changed: false, promoted: false };
  var accts = (typeof ensureAccounts === 'function') ? ensureAccounts(st) : (Array.isArray(st.accounts) ? st.accounts : []);
  var acct = null;
  for (var i = 0; i < accts.length; i++) {
    if (accts[i] && (accts[i].id || 'default') === (actId || 'default')) { acct = accts[i]; break; }
  }
  if (!acct) acct = { id: actId || st.activeAcctId || 'default' };
  var ak = acctKeyOf(st, acct);
  if (!st._modelVerifyMap) st._modelVerifyMap = {};
  if (!st._modelVerifyMap[ak]) st._modelVerifyMap[ak] = {};
  var prev = st._modelVerifyMap[ak][model];
  var prevAt = (prev && Number(prev.at)) || 0;
  var effTs = Number(ts) || Date.now();
  if (prev && prev.ok === true && prevAt >= effTs - 60 * 1000) {
    return { changed: false, promoted: false };
  }
  var promoted = !(prev && prev.ok === true);
  var effMs = (Number(ms) > 0 && isFinite(Number(ms))) ? Math.round(Number(ms)) : ((prev && Number(prev.ms) > 0) ? Math.round(Number(prev.ms)) : 1);
  st._modelVerifyMap[ak][model] = {
    ok: true,
    ms: effMs,
    stream: true,
    respModel: model,
    text: (prev && prev.ok && prev.text) ? prev.text : '网关实况可用',
    at: effTs
  };
  return { changed: true, promoted: promoted };
}
function _gwRecordLiveModelOk(st, actId, model, ms, ts, state) {
  if (!st || !model) return;
  if (typeof autoClearIgnoredAlertForStation === 'function') {
    autoClearIgnoredAlertForStation(st.id, actId || '');
  }
  var effTs = Number(ts) || Date.now();
  var effMs = (Number(ms) > 0 && isFinite(Number(ms))) ? Math.round(Number(ms)) : 0;
  var isImg = (typeof modelKindOf === 'function' && modelKindOf(model).kind === 'image')
    || (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(model));
  if (isImg && typeof drawModelHealth === 'object' && drawModelHealth) {
    var dKey = st.id + '::' + actId + '::' + model;
    var prevD = drawModelHealth[dKey];
    var prevDAt = (prevD && Number(prevD.at)) || 0;
    if (!prevD || (effTs > prevDAt)) {
      if (!prevD || !prevD.ok) state.promoted = true;
      drawModelHealth[dKey] = { ok: true, at: effTs, respOnly: !!(prevD && prevD.respOnly), viaGateway: true };
      state.healthDirty = true;
    }
  } else if (!isImg && typeof chatModelHealth === 'object' && chatModelHealth) {
    var hKey = st.id + '::' + actId + '::' + model;
    var prevH = chatModelHealth[hKey];
    var prevHAt = (prevH && Number(prevH.at)) || 0;
    if (!prevH || (effTs > prevHAt)) {
      if (!prevH || !prevH.ok) state.promoted = true;
      chatModelHealth[hKey] = { ok: true, ms: effMs, at: effTs, failCount: 0, transient: false, reason: '' };
      state.healthDirty = true;
    }
  }
  var vrRes = _gwRenewVerifyMapFromLive(st, actId, model, effMs, effTs);
  if (vrRes.changed) state.verifyDirty = true;
  if (vrRes.promoted) state.promoted = true;
}

function applyGwStationStatsWriteback(stStatsMap, liveVerifiedList, recentLogs) {
  if ((!stStatsMap || typeof stStatsMap !== 'object') && !Array.isArray(liveVerifiedList) && !Array.isArray(recentLogs)) return;
  if (stStatsMap && typeof stStatsMap === 'object') gwRuntime.stationStats = stStatsMap;
  if (!Array.isArray(stations)) return;
  var stById = {};
  var dispNameMap = {};
  stations.forEach(function (st) {
    if (!st || !st.id) return;
    stById[st.id] = st;
    var accts = (typeof ensureAccounts === 'function') ? ensureAccounts(st) : (Array.isArray(st.accounts) ? st.accounts : []);
    accts.forEach(function (a, aIdx) {
      if (!a) return;
      var dn = accts.length > 1 ? (st.name + '·' + (a.label || (aIdx === 0 ? '主号' : ('小号' + aIdx)))) : st.name;
      if (dn) {
        if (!dispNameMap[dn]) dispNameMap[dn] = { st: st, acctId: a.id || 'default', count: 1 };
        else dispNameMap[dn].count++;
      }
    });
  });
  /* Rust 键为 stId::acctId、值含 stId/acctId/selfTest；兼容旧键 stId（无 acctId 时记活跃账号） */
  var bySt = {};
  Object.keys(stStatsMap || {}).forEach(function (k) {
    var gs = stStatsMap[k];
    if (!gs || typeof gs !== 'object') return;
    var sid = gs.stId || (k.indexOf('::') >= 0 ? k.split('::')[0] : k);
    if (!sid) return;
    if (!bySt[sid]) bySt[sid] = [];
    bySt[sid].push(gs);
  });
  var wbState = { healthDirty: false, verifyDirty: false, promoted: false };
  stations.forEach(function (st) {
    if (!st || !st.id) return;
    var list = bySt[st.id] || [];
    var activeId = st.activeAcctId || 'default';
    var dispGs = null;
    list.forEach(function (gs) {
      var gid = gs.acctId || activeId;
      if (!dispGs) { dispGs = gs; return; }
      var dispIsActive = (dispGs.acctId || activeId) === activeId;
      var gsIsActive = gid === activeId;
      if ((gsIsActive && !dispIsActive)
        || (gsIsActive === dispIsActive && (Number(gs.lastAt) || 0) > (Number(dispGs.lastAt) || 0))) dispGs = gs;
    });
    if (dispGs && dispGs.totalReq > 0) {
      st._gwStat = {
        acctId: dispGs.acctId || activeId,
        totalReq: Number(dispGs.totalReq) || 0, okReq: Number(dispGs.okReq) || 0, failReq: Number(dispGs.failReq) || 0,
        translatedReq: Number(dispGs.translatedReq) || 0, promptTokens: Number(dispGs.promptTokens) || 0,
        completionTokens: Number(dispGs.completionTokens) || 0, ewmaMs: Number(dispGs.ewmaMs) || 0,
        lastAt: Number(dispGs.lastAt) || 0, lastStatus: Number(dispGs.lastStatus) || 0, lastModel: dispGs.lastModel || '',
        lastError: dispGs.lastError ? String(dispGs.lastError).slice(0, 120) : ''
      };
    } else if (st._gwStat) { delete st._gwStat; }
    list.forEach(function (gs) {
      if (!(gs.totalReq > 0)) return;
      var actId = gs.acctId || activeId;
      /* 自检失败不摘模型：selfTest 标记的失败不写 fail 健康（成功照记） */
      var selfTestOnly = !!(gs.selfTest || gs.selfTestOnly || gs.lastSelfTest);
      /* 最终包C：网关真实上游失败回写健康（降权），仅对明确上游/鉴权/模型不可用失败（401/402/404/502/503/504）降权，
         客户端取消（499）、输入过长/风控（400/422）或瞬时限流（429）绝不驱逐健康模型；
         502/503/504 标 transient:true，短降权 10 分钟并留在救援池自愈，绝不锁死 7 天。 */
      var _gwPenalizeStatus = gs.lastStatus >= 400 && (gs.lastStatus === 401 || gs.lastStatus === 402 || gs.lastStatus === 404
        || gs.lastStatus === 500 || gs.lastStatus === 502 || gs.lastStatus === 503 || gs.lastStatus === 504);
      if (!selfTestOnly && _gwPenalizeStatus && gs.lastModel && typeof chatModelHealth === 'object' && chatModelHealth) {
        var _gwFailImg = (typeof modelKindOf === 'function' && modelKindOf(gs.lastModel).kind === 'image')
          || (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(gs.lastModel));
        if (!_gwFailImg) {
          var fKey = st.id + '::' + actId + '::' + gs.lastModel;
          var prevF = chatModelHealth[fKey];
          if (!prevF || (Number(gs.lastAt) || 0) > (Number(prevF.at) || 0)) {
            var isTransGw = (gs.lastStatus === 500 || gs.lastStatus === 502 || gs.lastStatus === 503 || gs.lastStatus === 504);
            chatModelHealth[fKey] = {
              ok: false, ms: 0, at: Number(gs.lastAt) || Date.now(),
              failCount: ((prevF && prevF.failCount) || 0) + 1,
              code: Number(gs.lastStatus) || 0,
              transient: isTransGw,
              reason: '网关真实请求失败 HTTP ' + gs.lastStatus + (gs.lastError ? (' · ' + String(gs.lastError).slice(0, 80)) : '')
            };
            wbState.healthDirty = true;
          }
        }
      }
      /* P1 健康误记：最近一次请求失败时不许拿历史成功把模型标健康；
         2xx 真成功同时续期 chatModelHealth/drawModelHealth 与 _modelVerifyMap，防止 7 天硬过期。 */
      if (gs.okReq > 0 && gs.lastStatus >= 200 && gs.lastStatus < 300 && gs.lastModel) {
        _gwRecordLiveModelOk(st, actId, gs.lastModel, Number(gs.ewmaMs) || 0, Number(gs.lastAt) || Date.now(), wbState);
      }
    });
  });
  /* 全量多模型实况续期：Rust 侧 LIVE_VERIFIED_MAP 精确按 stId+acctId+model 上报所有 2xx 实测模型，
     确保同一站多模型轮换使用时全部续期，不局限于 STATION_STATS 仅存的单个 lastModel。 */
  if (Array.isArray(liveVerifiedList)) {
    liveVerifiedList.forEach(function (lv) {
      if (!lv || !lv.stId || !lv.model) return;
      var st = stById[lv.stId];
      if (!st) return;
      _gwRecordLiveModelOk(st, lv.acctId || st.activeAcctId || 'default', lv.model, Number(lv.ms) || 0, Number(lv.at) || Date.now(), wbState);
    });
  }
  /* 兜底：若调用方仅传 recentLogs（或单测无 liveVerified），扫描最近 2xx 日志同样为唯一匹配的站点+模型续期 */
  var logsArr = Array.isArray(recentLogs) ? recentLogs : null;
  if (logsArr && logsArr.length) {
    logsArr.forEach(function (lg) {
      if (!lg || !(lg.status >= 200 && lg.status < 300)) return;
      var mod = lg.actualModel || lg.model || '';
      if (!mod) return;
      var st = lg.stId ? stById[lg.stId] : null;
      var actId = lg.acctId || '';
      if (!st && lg.stationName && dispNameMap[lg.stationName] && dispNameMap[lg.stationName].count === 1) {
        st = dispNameMap[lg.stationName].st;
        actId = dispNameMap[lg.stationName].acctId;
      }
      if (!st) return;
      _gwRecordLiveModelOk(st, actId || st.activeAcctId || 'default', mod, Number(lg.ttftMs) || Number(lg.ms) || 0, Number(lg.at) || Date.now(), wbState);
    });
  }
  if (wbState.healthDirty && typeof saveChatHealthStore === 'function') saveChatHealthStore();
  if (wbState.verifyDirty) _gwScheduleVerifySave();
  if (wbState.promoted && gwRuntime && gwRuntime.running && typeof scheduleGatewayRouteSync === 'function') {
    scheduleGatewayRouteSync();
  }
}

/* W05 SSRF：allowPrivate 唯一口径 = 站点 allowPrivateHost 显式 opt-in */
function gatewayAllowPrivate(st) { return !!(st && st.allowPrivateHost === true); }
function buildGatewayRoutesPayload() {
  ensureGwInit();
  var routes = [];
  stations.forEach(function (st) {
    if (!st || !st.id) return;
    syncActiveToAccount(st);
    var accts = ensureAccounts(st);
    var base = effApiBase(st);
    if (!base) return;
    /* P1 JS 载荷：自定义头用合并版（含安全区敏感头），只送公开头会让需特殊头的站在网关里必失败 */
    var custH = (typeof getMergedStationCustomHeaders === 'function' ? getMergedStationCustomHeaders(st) : null)
      || ((typeof sanitizeCustomHeaders === 'function' ? sanitizeCustomHeaders(st.customHeaders) : null) || {});
    /* P1 JS 载荷 proxySpec/allowPrivate：按站代理配置拼规格，本地/内网地址标 allowPrivate，
       不再只靠原生注入兜底（原生按 apiBase 查代理表，表没同步时网关会直连错路） */
    var _px = st.proxy || {};
    var _proxySpec = '';
    var _proxyErr = '';
    if (_px.mode === 'direct') _proxySpec = 'direct';
    else if (_px.mode === 'http' || _px.mode === 'socks') {
      var _pxHost = String(_px.host || '').trim();
      var _pxPort = Number(_px.port);
      if (!_pxHost || /[\s\/@]/.test(_pxHost)) {
        _proxyErr = '代理配置无效：' + _px.mode + ' 代理主机为空或非法，该站已暂停网关路由（不会静默直连）';
      } else if (!isFinite(_pxPort) || _pxPort !== Math.floor(_pxPort) || _pxPort < 1 || _pxPort > 65535) {
        _proxyErr = '代理配置无效：' + _px.mode + ' 代理端口非法，该站已暂停网关路由（不会静默直连）';
      } else {
        if (_pxHost.indexOf(':') >= 0 && _pxHost.charAt(0) !== '[') _pxHost = '[' + _pxHost + ']';
        _proxySpec = (_px.mode === 'socks' ? 'socks5h://' : 'http://') + _pxHost + ':' + _pxPort;
      }
    }
    if (_proxyErr) { st._gwProxyError = _proxyErr; return; }
    if (st._gwProxyError) delete st._gwProxyError;
    /* W05：内网放行只认用户在站点设置显式开启，host 本身是内网地址绝不自授权 */
    var _allowPrivate = gatewayAllowPrivate(st);
    accts.forEach(function (a, aIdx) {
      if (!a) return;
      if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, a)) return;
      if (typeof isAcctBanned === 'function' && isAcctBanned(st, a)) return;
      var cred = getCredReadOnly(st, a) || {};
      var noKeyOk = typeof stationNoKeyAllowed === 'function' && stationNoKeyAllowed(st);
      var ks = callKeysOf(cred, st);
      if (!ks.length && !noKeyOk) return;
      if (ks.length && !noKeyOk && !orderGatewayKeys(cred, ks).length) return; /* 全钥已记死不进路由 */
      var ak = acctKeyOf(st, a);
      var deletedList = [];
      var deletedLowSet = {};
      var addDel = function (arr) {
        if (!Array.isArray(arr)) return;
        arr.forEach(function (dm) {
          var d = String(dm || '').trim();
          if (!d) return;
          var dl = d.toLowerCase();
          if (!deletedLowSet[dl]) { deletedLowSet[dl] = true; deletedList.push(d); }
        });
      };
      /* 删除口径取站级 ∪ 账号级，不再只认活跃账号（非活跃账号路由同样不得暴露已删模型） */
      addDel(st.deletedModels);
      addDel(a.deletedModels);
      var isDeletedM = function (m) {
        var dl = String(m || '').trim().toLowerCase();
        return !dl || !!deletedLowSet[dl];
      };
      // 站级镜像只能用于当前账号，空目录的其他账号不继承。
      var rawCatalog = Array.isArray(a.models) && a.models.length ? a.models.slice()
        : ((accts.length === 1 || a.id === st.activeAcctId) && Array.isArray(st.models) ? st.models.slice() : []);
      var catalog = rawCatalog.filter(function (m) { return !isDeletedM(m); });
      var catLowSet = {};
      catalog.forEach(function (m) { catLowSet[String(m).toLowerCase()] = true; });
      var hasCatalog = catalog.length > 0;
      var vmap = (st._modelVerifyMap && st._modelVerifyMap[ak]) ? st._modelVerifyMap[ak] : null;
      var cs = connSummaryFor(st, a);
      var okModels = [];
      var okSet = {};
      var failSet = {};
      var hardBlockSet = {};
      var latSum = 0, latCnt = 0;

      var _gwNowMs = Date.now();
      var _gwVerifyTtlMs = 7 * 24 * 3600 * 1000;
      var _gwTransientFailTtlMs = 10 * 60 * 1000;
      var _gwHardFailTtlMs = 2 * 3600 * 1000;
      var expiredLowSet = {};
      if (vmap && typeof vmap === 'object') {
        Object.keys(vmap).forEach(function (mName) {
          if (isDeletedM(mName)) return;
          if (hasCatalog && !catLowSet[String(mName).toLowerCase()]) return;
          var rec = vmap[mName];
          if (!rec) return;
          var mLow = String(mName).toLowerCase();
          var recAt = Number(rec.at) || 0;
          if (rec.ok) {
            /* ok 查 at 7 天 TTL；无 at 的旧记录保留兼容，过期 ok 不进主 verified，但仍在救援池可实况自愈 */
            if (recAt && (_gwNowMs - recAt) > _gwVerifyTtlMs) { expiredLowSet[mLow] = true; return; }
            if (!okSet[mLow]) { okSet[mLow] = true; okModels.push(mName); }
            if (rec.ms > 0) { latSum += Number(rec.ms); latCnt++; }
          } else if (!rec.skipped) {
            var isTransV = _gwIsTransientFailRec(rec);
            var failAgeV = recAt ? Math.max(0, _gwNowMs - recAt) : 0;
            var failTtlV = isTransV ? _gwTransientFailTtlMs : _gwHardFailTtlMs;
            if (!recAt || failAgeV < failTtlV) {
              failSet[mLow] = true;
              /* 瞬时故障（<3次）仅从主 okModels 短降权 10 分钟，绝不摘出救援池 fallbackModels；
                 硬性失败也仅屏蔽 2 小时，到期自动回归救援池尝试自愈，不再锁死 7 天。 */
              if (!isTransV || (Number(rec.failCount) || 0) >= 3) {
                hardBlockSet[mLow] = true;
              }
            }
          }
          /* skipped 不进 failSet、不覆盖旧 ok（cs/lastOk/健康记录照常保留） */
        });
      }
      if (cs && cs.ok && cs.model && !isDeletedM(cs.model) && (!hasCatalog || catLowSet[String(cs.model).toLowerCase()])) {
        /* cs.ok 同守 7 天 TTL，且不得覆盖更新的 vmap fail；cs 更新时才翻案并清 fail */
        var csAt = Number(cs.at) || 0;
        var csExpired = !!(csAt && (_gwNowMs - csAt) > _gwVerifyTtlMs);
        var csLow = String(cs.model).toLowerCase();
        var csVRec = vmap ? vmap[cs.model] : null;
        var csFailNewer = !!(csVRec && !csVRec.ok && !csVRec.skipped
          && !(csAt > (Number(csVRec.at) || 0)));
        if (!csExpired && !csFailNewer) {
          if (!okSet[csLow]) { okSet[csLow] = true; okModels.push(cs.model); }
          delete failSet[csLow];
          delete hardBlockSet[csLow];
          if (cs.ms > 0) { latSum += Number(cs.ms); latCnt++; }
        }
      }
      if (a.lastOkModel && !isDeletedM(a.lastOkModel) && (!hasCatalog || catLowSet[String(a.lastOkModel).toLowerCase()])) {
        var lastLow = String(a.lastOkModel).toLowerCase();
        if (!okSet[lastLow] && !failSet[lastLow] && !expiredLowSet[lastLow]) {
          okSet[lastLow] = true;
          okModels.push(a.lastOkModel);
        }
      }
      /* 最终包C：选模健康实时——聊天真成功/真失败（chatModelHealth）与网关
         最近失败按时间新旧覆盖旧验证记录；瞬时失败限时 10 分钟降权不摘救援池，硬失败 2 小时自动自愈 */
      if (typeof chatModelHealth === 'object' && chatModelHealth) {
        catalog.forEach(function (m) {
          var hRec = chatModelHealth[st.id + '::' + (a.id || 'default') + '::' + m];
          if (!hRec || !hRec.at) return;
          var hAge = Math.max(0, _gwNowMs - Number(hRec.at));
          if (hAge > _gwVerifyTtlMs) return;
          var vRec = vmap ? vmap[m] : null;
          if (vRec && !vRec.skipped && vRec.at && Number(vRec.at) > Number(hRec.at)) return;
          var mLowH = String(m).toLowerCase();
          if (hRec.ok) {
            if (!okSet[mLowH]) { okSet[mLowH] = true; okModels.push(m); }
            delete failSet[mLowH];
            delete hardBlockSet[mLowH];
          } else {
            var isTransH = _gwIsTransientFailRec(hRec);
            var failTtlH = isTransH ? _gwTransientFailTtlMs : _gwHardFailTtlMs;
            if (hAge < failTtlH) {
              failSet[mLowH] = true;
              if (!isTransH || (Number(hRec.failCount) || 0) >= 3) {
                hardBlockSet[mLowH] = true;
              }
              if (okSet[mLowH]) {
                delete okSet[mLowH];
                okModels = okModels.filter(function (x) { return String(x).toLowerCase() !== mLowH; });
              }
            }
          }
        });
      }
      var isGwImgM = function (m) {
        if (typeof modelKindOf === 'function' && modelKindOf(m).kind === 'image') return true;
        if (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(m)) return true;
        return false;
      };
      var imageCatalog = catalog.filter(function (m) {
        return !isDeletedM(m) && !hardBlockSet[String(m).toLowerCase()] && isGwImgM(m);
      });
      /* 画图已验证来源：助手生图成功记录 drawModelHealth.ok（7 天内）与
         网关生图成功记录（_gwStat 最近一次 2xx 且模型为画图模型，仅当前
         账号）——探针 skipped 自测不算，此前 onlyVerified 默认开时画图
         模型永远无候选、文案还让人去测通（死路）。 */
      imageCatalog.forEach(function (im) {
        var imLow = String(im).toLowerCase();
        if (okSet[imLow] || failSet[imLow]) return;
        var dh = (typeof drawModelHealth === 'object' && drawModelHealth)
          ? drawModelHealth[st.id + '::' + (a.id || 'default') + '::' + im] : null;
        var drawOk = !!(dh && dh.ok === true && (!dh.at || (_gwNowMs - Number(dh.at)) < _gwVerifyTtlMs));
        var gwOk = !!(st._gwStat && st._gwStat.okReq > 0
          && st._gwStat.lastStatus >= 200 && st._gwStat.lastStatus < 300
          && String(st._gwStat.lastModel || '').toLowerCase() === imLow
          && (a.id || 'default') === (st._gwStat.acctId || st.activeAcctId || 'default'));
        if (drawOk || gwOk) { okSet[imLow] = true; okModels.push(im); }
      });
      var chatCatalog = catalog.filter(function (m) {
        if (isDeletedM(m) || isGwImgM(m)) return false;
        var k = (typeof modelKindOf === 'function') ? modelKindOf(m).kind : 'chat';
        if (k === 'embedding') return true;
        if (typeof isNonChatUtilityModel === 'function' && isNonChatUtilityModel(m)) return false;
        return k === 'chat';
      });
      var nonFailedCatalog = chatCatalog.filter(function (m) { return !hardBlockSet[String(m).toLowerCase()]; });
      /* failSet 优先：任何来源的 ok 与 fail 并存时以 fail 为准 */
      okModels = okModels.filter(function (m) { return !failSet[String(m).toLowerCase()]; });
      okSet = {};
      okModels.forEach(function (m) { okSet[String(m).toLowerCase()] = true; });
      var gwKindOf = function (m) {
        if (isGwImgM(m)) return 'image';
        return (typeof modelKindOf === 'function') ? modelKindOf(m).kind : 'chat';
      };
      var gwRoutableKind = function (m) {
        var k = gwKindOf(m);
        return k === 'chat' || k === 'embedding' || k === 'image';
      };
      var activeModels = [];
      if (gwCfg.onlyVerified) {
        /* P1 onlyVerified 无已验证不得暴露全部：此前站点连通（cs.ok）就把
           整个未失败目录全导出，且全局无验证时 fallbackRoutes 全量兜底，
           等于开关开着反而全暴露。现只导出真验证过的模型（okModels），
           没有就该账号不进路由，宁可 /v1/models 为空也不假装已验证。 */
        /* 类型过滤：chat/embedding 进聊天、image 走生图验证路，rerank/whisper/video 等非聊天不进 */
        activeModels = okModels.filter(gwRoutableKind);
      } else {
        activeModels = nonFailedCatalog.length ? nonFailedCatalog.slice() : chatCatalog.slice();
        okModels.forEach(function (m) { if (!isDeletedM(m) && gwRoutableKind(m) && activeModels.indexOf(m) < 0) activeModels.unshift(m); });
      }
      /* P1 画图模型不得一律导出：onlyVerified 时画图模型同样须有真验证
         记录（okSet，探针 skipped 自测不算）才导出；关闭 onlyVerified 时
         才导出未失败/未删除的画图模型供生图接口调用。 */
      var actLowSet = {};
      activeModels.forEach(function (m) { actLowSet[String(m).toLowerCase()] = true; });
      imageCatalog.forEach(function (im) {
        var il = String(im).toLowerCase();
        if (gwCfg.onlyVerified && !okSet[il]) return;
        if (!actLowSet[il]) { actLowSet[il] = true; activeModels.push(im); }
      });
      activeModels = activeModels.filter(function (m) { return !isDeletedM(m); });
      var latMs = latCnt > 0 ? Math.round(latSum / latCnt) : ((cs && cs.ms > 0) ? Math.round(cs.ms) : 0);
      var dispName = accts.length > 1 ? (st.name + '·' + (a.label || (aIdx === 0 ? '主号' : ('小号' + aIdx)))) : st.name;
      /* slug 稳定：多账号用 acctId 清洗后缀而非序号，账号增删/排序不串 slug（客户端 slug/model 配置随之变更一次） */
      var slugAcctSuffix = String(a.id || 'default').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'default';
      var slug = accts.length > 1 ? (gwSlugOf(st) + '-' + slugAcctSuffix) : gwSlugOf(st);
      /* probe 组合隔离：优先账号 a.probeCombo；多账号无组合发空、不继承站级；单账号可沿用站级 */
      var _combo = (a.probeCombo && typeof a.probeCombo === 'object') ? a.probeCombo : null;
      var _comboKeys = _combo ? Object.keys(_combo).filter(function (k) { return _combo[k] && typeof _combo[k] === 'object'; }) : [];
      var _probeShape = '', _probePath = '', _probeCompat = '', _probeUa = '', _probeCache = {};
      if (_comboKeys.length) {
        _comboKeys.forEach(function (k) { _probeCache[k] = Object.assign({}, _combo[k]); });
        var _prefSlot = _combo.openai || _combo.codex || _combo.claude || _combo.gemini || _combo[_comboKeys[0]];
        _probeShape = _prefSlot.shape || '';
        _probePath = _prefSlot.path || '';
        _probeCompat = _prefSlot.compat || '';
        _probeUa = _prefSlot.ua || '';
      } else if (accts.length <= 1) {
        _probeShape = st.probeShape || '';
        _probePath = st.probePath || '';
        _probeCompat = st.probeCompat || '';
        _probeUa = st.probeUa || '';
        _probeCache = (st.probeCache && typeof st.probeCache === 'object') ? st.probeCache : {};
      }
      var entryBase = {
        stId: st.id,
        stName: dispName,
        acctId: a.id || 'default',
        providerSlug: slug,
        apiBase: base,
        proxySpec: _proxySpec,
        proxyMode: (_px && _px.mode) || 'system',
        allowPrivate: _allowPrivate,
        allowNoKey: !!noKeyOk,
        costTier: typeof stationCostTierOf === 'function' ? stationCostTierOf(st) : 1,
        apiKey: (function () { var bestK = pickBestGatewayKey(cred, ks); return isNoKeySentinel(bestK) ? '' : bestK; })(),
        apiKeys: orderGatewayKeys(cred, ks),
        okModels: okModels,
        deletedModels: deletedList,
        latencyMs: latMs,
        defaultUa: (typeof normalizeKnownClientUa === 'function' ? normalizeKnownClientUa(_probeUa || '') : (_probeUa || '')),
        probeShape: _probeShape,
        probePath: _probePath,
        probeCompat: _probeCompat,
        veloera: !!st.veloera,
        uid: String(cred.userId || cred.webUserId || ''),
        customHeaders: custH,
        probeCache: _probeCache,
        modelProbes: (function () {
          var mp = {};
          if (vmap && typeof vmap === 'object') {
            Object.keys(vmap).forEach(function (mn) {
              if (isDeletedM(mn)) return;
              var vr = vmap[mn];
              if (!vr || !vr.ok) return;
              var ps = vr.probe && typeof vr.probe === 'object' ? vr.probe : null;
              if (ps && (ps.shape || ps.path || ps.compat || ps.ua || ps.streamOnly)) {
                mp[mn] = {
                  shape: ps.shape || '',
                  path: ps.path || '',
                  compat: ps.compat || '',
                  ua: ps.ua || '',
                  streamOnly: !!ps.streamOnly
                };
              } else if (vr.protocol) {
                mp[mn] = { shape: String(vr.protocol), path: '', compat: '', ua: '', streamOnly: false };
              }
            });
          }
          return mp;
        })(),
        knownPricePer1k: (st.knownPricePer1k != null && st.knownPricePer1k !== '' && isFinite(Number(st.knownPricePer1k)) && Number(st.knownPricePer1k) >= 0) ? Number(st.knownPricePer1k) : null,
        expireAtMs: (function () {
          var rawExp = (a && a.subExpireAt) || st.subExpireAt || '';
          if (!rawExp) return 0;
          var ts = typeof rawExp === 'number' ? rawExp : Date.parse(String(rawExp));
          return isFinite(ts) && ts > 0 ? Math.round(ts) : 0;
        })(),
        priorityWeight: Number((a && a.gwPriorityWeight != null ? a.gwPriorityWeight : st.gwPriorityWeight) || 0) || 0
      };
      /* 救援池：onlyVerified 时未验证聊天模型不进暴露清单，但随路由
         下发 fallbackModels，Rust 在已验证候选全挂时自动转移试用，
         不再「明明有模型能用网关却选不到」。失败/删除/非聊天不进池。 */
      var fallbackModels = gwCfg.onlyVerified
        ? nonFailedCatalog.filter(function (m) {
            if (okSet[String(m).toLowerCase()] || isDeletedM(m)) return false;
            var fk = (typeof modelKindOf === 'function') ? modelKindOf(m).kind : 'chat';
            return fk === 'chat' || fk === 'embedding';
          })
        : [];
      if (activeModels.length || fallbackModels.length) {
        routes.push(Object.assign({}, entryBase, { models: activeModels, fallbackModels: fallbackModels }));
      }
    });
  });
  /* P1 slug 绕过/撞名：同名站 slug 撞车会让 slug/model 路由串站，逐条去重加后缀 */
  var _slugSeen = {};
  routes.forEach(function (r) {
    var baseSlug = r.providerSlug || 'site';
    var candSlug = baseSlug, nSlug = 2;
    while (_slugSeen[candSlug.toLowerCase()]) { candSlug = baseSlug + '-' + nSlug; nSlug++; }
    _slugSeen[candSlug.toLowerCase()] = true;
    r.providerSlug = candSlug;
  });
  /* P1 删除全量 fallback：onlyVerified 且无已验证模型时返回空路由，
     UI 明示「暂无已验证模型」，绝不把全部模型冒充已验证暴露。 */
  return routes;
}

function summarizeGwRouteGroups(routes) {
  var groups = Object.create(null);
  var groupOrder = [];
  var providers = [];
  routes.forEach(function (r) {
    (r.models || []).forEach(function (m) {
      if (!groups[m]) { groups[m] = []; groupOrder.push(m); }
      groups[m].push({
        stName: r.stName,
        slug: r.providerSlug,
        costTier: r.costTier != null ? r.costTier : 1,
        latencyMs: r.latencyMs || 0,
        verified: (r.okModels || []).indexOf(m) >= 0
      });
      providers.push({
        id: r.providerSlug + '/' + m,
        stName: r.stName,
        model: m,
        latencyMs: r.latencyMs || 0,
        verified: (r.okModels || []).indexOf(m) >= 0
      });
    });
  });
  /* 仅保留 >= 2 条上游通道共有的同名模型进入 auto/ 聚合组；单站独占模型不进 auto */
  groupOrder = groupOrder.filter(function (m) { return groups[m] && groups[m].length >= 2; });
  groupOrder.sort(function (a, b) {
    var da = groups[b].length - groups[a].length;
    if (da !== 0) return da;
    return a.localeCompare(b);
  });
  return { groups: groups, groupOrder: groupOrder, providers: providers };
}

function getGwRecentAlertSummary() {
  ensureGwInit();
  var now = Date.now();
  var windowMs = 30 * 60 * 1000;
  var logs = Array.isArray(gwRuntime.logs) ? gwRuntime.logs : [];
  var recentFails = [];
  var bySt = Object.create(null);
  for (var i = 0; i < logs.length; i++) {
    var lg = logs[i];
    if (!lg || (lg.status >= 200 && lg.status < 300)) continue;
    if (lg.at && (now - Number(lg.at)) > windowMs) continue;
    recentFails.push(lg);
    var sn = lg.stationName || '上游';
    if (!bySt[sn]) bySt[sn] = { stName: sn, status: lg.status || 0, count: 0, model: lg.requestedModel || lg.actualModel || '', err: lg.errorSummary || '', at: lg.at || 0 };
    bySt[sn].count++;
    if (!bySt[sn].err && lg.errorSummary) bySt[sn].err = lg.errorSummary;
  }
  var items = Object.keys(bySt).map(function (k) { return bySt[k]; }).sort(function (a, b) { return (b.count - a.count) || (b.at - a.at); });
  var brkCnt = Number(gwRuntime.breakerOpenCount) || 0;
  if (!items.length && brkCnt <= 0) return null;
  var top = items[0] || null;
  return {
    totalFails: recentFails.length,
    breakerCount: brkCnt,
    top: top,
    items: items
  };
}

function buildLocalGatewayCard() {
  ensureGwInit();
  var preview = !hasNativeGateway();
  var on = !!gwRuntime.running && !preview;
  var cfgPending = on && (Number(gwCfg.port) !== Number(gwRuntime.port)
    || !!gwCfg.allowLan !== !!gwRuntime.allowLan
    || !!gwCfg.lanTls !== !!gwRuntime.lanTls || gwRuntime._syncOk === false);
  var statusTxt = preview
    ? (gwCfg.enabled ? '预览模拟 · 未真运行' : '已关闭')
    : on ? (gwRuntime.allowLan ? '运行中 · 局域网已开' : '运行中 · 仅本机')
      : (gwCfg.enabled ? '已启用 · 未运行' : '已关闭');
  if (cfgPending) statusTxt += ' · 配置待同步';
  var badgeCls = on ? 'ok' : '';
  var switchOn = preview ? !!gwCfg.enabled : on;
  return '<div id="gwToolsCard" class="gw-tools-card' + (on ? ' running' : '') + '">' +
    '<div class="gw-card-head" role="button" tabindex="0" onclick="openGatewaySheet()">' +
      '<span class="tool-ico' + (on ? ' ok' : '') + '">' + GW_SVG + '</span>' +
      '<div class="gw-card-title-wrap">' +
        '<div class="gw-card-title-row">' +
          '<span class="gw-card-title">本地聚合网关</span>' +
          '<span class="mini-pill ' + badgeCls + '">' + esc(statusTxt) + '</span>' +
        '</div>' +
        '<div class="gw-card-sub">' + (on ? ((gwRuntime.allowLan ? '局域网' : '仅本机') + ' · ' + (gwRuntime.port || gwCfg.port) + ' · ' + (Number(gwRuntime.routeCount) || 0) + ' 通道 · 点击查看详情') : (gwRuntime._startFailed ? ('启动失败：' + esc(String(gwRuntime._startFailed).slice(0, 48))) : '点击进入二级菜单查看配置与通道')) + '</div>' +
      '</div>' +
      '<div class="gw-entry-right">' +
        '<label class="ar-sw" onclick="event.stopPropagation()"><input type="checkbox" id="gwCardToggle" aria-label="启用本地聚合网关" onchange="onGwToggleEnabled(this.checked)"' + (switchOn ? ' checked' : '') + '></label>' +
        '<span class="gw-entry-chev" aria-hidden="true">›</span>' +
      '</div>' +
    '</div>' +
    (function () {
      var al = on ? getGwRecentAlertSummary() : null;
      if (!al) return '';
      var top = al.top;
      var msg = top
        ? (top.stName + ' 近期 ' + top.count + ' 次 HTTP ' + (top.status || '异常') + (top.err ? (' · ' + top.err) : ' · 点开查看原因或一键清冷却'))
        : (al.breakerCount + ' 条路由熔断冷却中 · 点击排查或重置');
      return '<div class="gw-card-alert" role="button" tabindex="0" onclick="openGatewaySheet()">' +
        '<span class="gw-card-alert-badge">异常提醒</span>' +
        '<span class="gw-card-alert-txt">' + esc(msg) + '</span>' +
        '<span class="gw-card-alert-cta">处理 ›</span>' +
      '</div>';
    })() +
  '</div>';
}

var _gwCardExpanded = false;
function toggleGwCardFold(ev) {
  if (ev && ev.stopPropagation) ev.stopPropagation();
  _gwCardExpanded = !_gwCardExpanded;
  var arrow = document.getElementById('gwFoldArrow');
  if (arrow) arrow.setAttribute('aria-expanded', _gwCardExpanded ? 'true' : 'false');
  openGatewaySheet();
}

function syncGwUiAll() {
  ensureGwInit();
  var card = document.getElementById('gwToolsCard');
  /* 全局流畅：工具页不可见时不重建网关卡，标脏切页补齐；配置弹窗开着照常刷 */
  if (card && typeof activeTab !== 'undefined' && activeTab !== 'tools') {
    _toolsDirty = true;
    card = null;
  }
  if (card) {
    var tmp = document.createElement('div');
    tmp.innerHTML = buildLocalGatewayCard();
    var nw = tmp.firstElementChild;
    if (nw) {
      card.className = nw.className;
      var cO = card.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '');
      var cN = nw.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '');
      if (cO !== cN) card.innerHTML = nw.innerHTML;
    }
  }
  if (typeof ViewSync !== 'undefined' && ViewSync && typeof ViewSync.markDirty === 'function') ViewSync.markDirty('gwPulse');
  else if (typeof syncOverviewGwPulseInPlace === 'function') syncOverviewGwPulseInPlace();
  if (isGatewayViewActive()) renderGatewaySheetBody();
}

var _gwDeferredUntilUnlock = false;
function noteGwProxyInvalid(res) {
  if (!res || !Array.isArray(res.proxyInvalidRoutes) || !res.proxyInvalidRoutes.length) return;
  var names = [];
  res.proxyInvalidRoutes.forEach(function (bad) {
    if (!bad) return;
    names.push(bad.stName || bad.stId || '未知站');
    stations.forEach(function (st) {
      if (st && st.id === bad.stId) st._gwProxyError = '代理配置无效，该站未进网关路由（未直连）';
    });
  });
  if (names.length && typeof tipMsg === 'function') {
    tipMsg('⚠ 代理配置无效，' + names.join('、') + ' 未进网关路由（未直连），请检查代理设置', 4200, 'warn');
  }
}
function buildGatewayStartPayload(routes) {
  return {
  port: gwCfg.port,
  allowLan: !!gwCfg.allowLan,
  lanTls: !!gwCfg.lanTls,
  lanIps: Array.isArray(gwRuntime && gwRuntime.lanIps) ? gwRuntime.lanIps.slice(0, 8) : [],
  apiKey: gwCfg.apiKey,
  checkinAckKey: gwCfg.checkinAckKey || '',
  strategy: gwCfg.strategy,
  affinity: !!gwCfg.affinity,
  failover: !!gwCfg.failover,
  onlyVerified: !!gwCfg.onlyVerified,
  crossProtocol: !!gwCfg.crossProtocol,
  autoContinue: !!gwCfg.autoContinue,
  clientHeaderProfile: gwCfg.clientHeaderProfile || 'auto',
  turnLimitGuard: gwCfg.turnLimitGuard !== false,
  turnFoldThreshold: gwCfg.turnFoldThreshold == null ? 80 : Number(gwCfg.turnFoldThreshold),
  connectTimeoutSec: Number(gwCfg.connectTimeoutSec) || 0,
  firstByteTimeoutSec: Number(gwCfg.firstByteTimeoutSec) || 0,
  idleTimeoutSec: Number(gwCfg.idleTimeoutSec) || 0,
  bodyTimeoutSec: Number(gwCfg.bodyTimeoutSec) || 0,
  routes: routes,
  modelPolicies: Array.isArray(gwCfg.modelPolicies) ? gwCfg.modelPolicies : [],
  modelAliases: Array.isArray(gwCfg.modelAliases) ? gwCfg.modelAliases : [],
  clients: Array.isArray(gwCfg.clients) ? gwCfg.clients.filter(function (c) { return c && c.id && c.apiKey && c.apiKey.length >= 16; }) : []
};
}

function startOrRestartGateway(silent) {
  ensureGwInit();
  /* 批一: 应用锁未解锁绝不自启网关(routes 含各站密钥)。
     延后到解锁成功后由 restoreGatewayAfterBoot 补启动。 */
  if (typeof isAppLockedNow === 'function' && isAppLockedNow()) {
    _gwDeferredUntilUnlock = true;
    return false;
  }
  var routes = buildGatewayRoutesPayload();
  if (!hasNativeGateway()) {
    gwRuntime.running = true;
    gwRuntime.port = gwCfg.port;
    gwRuntime.allowLan = gwCfg.allowLan;
    gwRuntime.routeCount = routes.length;
    var s0 = summarizeGwRouteGroups(routes);
    gwRuntime.autoModels = s0.groupOrder.length;
    gwRuntime.providerModels = s0.providers.length;
    syncGwUiAll();
    if (!silent) tipMsg('预览模式：本地聚合网关已模拟开启');
    return true;
  }
  refreshGwLanIps(false);
  var res = callNativeGateway('gateway_start', buildGatewayStartPayload(routes));
  var stAfter = (res && res.ok) ? null : callNativeGateway('gateway_status', {});
  return applyGatewayStartResult(res, routes, silent, stAfter);
}

/* 启动结果落 UI：同步/异步启动共用。stAfter 为启动失败时回读的
   gateway_status（成功时传 null），由调用方按同步/异步方式取得。 */
function applyGatewayStartResult(res, routes, silent, stAfter) {
  if (res && res.ok) {
    noteGwProxyInvalid(res);
    gwRuntime._startFailed = '';
    /* 批二·通知权限：网关保活前台服务通知在 Android13+ 无
       POST_NOTIFICATIONS 时不可见, 用户无从知晓保活状态。
       手动启动时顺带请求(静默自启不弹)。 */
    if (!silent && window.MuseBridge && typeof MuseBridge.requestNotificationPermission === 'function'
        && typeof MuseBridge.hasNotificationPermission === 'function' && !MuseBridge.hasNotificationPermission()) {
      try { MuseBridge.requestNotificationPermission(); } catch (eNp) { typeof diagSwallow === 'function' && diagSwallow('17:542', eNp); }
    }
    gwRuntime.running = true;
    gwRuntime.port = Number(res.port) || gwCfg.port;
    gwRuntime.portFallback = !!res.portFallback;
    gwRuntime.requestedPort = Number(res.requestedPort) || gwCfg.port;
    gwRuntime.allowLan = !!res.allowLan;
    gwRuntime.lanTls = !!res.lanTls;
    var _portCfgChanged = false;
    if (res.portFallback && gwRuntime.port && Number(gwCfg.port) !== gwRuntime.port) {
      gwCfg.port = gwRuntime.port;
      _portCfgChanged = true;
    }
    if (typeof res.tlsFingerprint === 'string' && res.tlsFingerprint) { gwCfg.tlsFingerprint = res.tlsFingerprint; _portCfgChanged = true; }
    if (_portCfgChanged) saveGwCfg();
    gwRuntime.autoModels = Number(res.autoModels) || 0;
    gwRuntime.providerModels = Number(res.providerModels) || 0;
    gwRuntime.routeCount = res.routeCount == null ? routes.length : Number(res.routeCount) || 0;
    gwRuntime._syncOk = true;
    syncGwUiAll();
    if (!silent) {
      if (res.portFallback && gwRuntime.requestedPort && gwRuntime.requestedPort !== gwRuntime.port) {
        tipMsg('本地聚合网关已启动（原端口 ' + gwRuntime.requestedPort + ' 被占用，已自动顺延至 ' + gwRuntime.port + (gwCfg.allowLan ? ' · 局域网可用' : '') + '）', 4200);
      } else {
        tipMsg('本地聚合网关已启动（端口 ' + gwRuntime.port + (gwCfg.allowLan ? ' · 局域网可用' : '') + '）');
      }
    }
    return true;
  }
  /* P1-1: 启动失败不许无条件报已停——先回读 gateway_status 如实
   显示。证书失败 Rust 已停旧网关（stoppedPrevious）；其它失败
   旧监听可能保留，仍在跑就明示（含仍明文未启用 TLS），
   enabled 也按真实运行态走，绝不 UI 说停、明文还在跑。 */
  var statusKnown = !!(stAfter && stAfter.ok);
  var stillRunning = !!(statusKnown && stAfter.running);
  if (stillRunning) {
  gwRuntime.running = true;
  if (stAfter.port) gwRuntime.port = Number(stAfter.port);
  gwRuntime.allowLan = !!stAfter.allowLan;
  gwRuntime.lanTls = !!stAfter.lanTls;
  gwCfg.enabled = true;
  saveGwCfg();
  } else {
  if (statusKnown || (res && res.running === false)) gwRuntime.running = false;
  gwRuntime.lanTls = false;
  /* 静默/手动启动失败不永久关 enabled:保持启用待重试,UI 明示未运行 */
  var _gwStartFailed = (res && res.error) || '启动失败';
  gwRuntime._startFailed = _gwStartFailed;
  if (res && res.error === 'app_locked') _gwDeferredUntilUnlock = true;
  }
  syncGwUiAll();
  if (!silent) {
  var failMsg = (res && res.error) || '本地聚合网关启动失败';
  if (stillRunning) {
    failMsg += '；旧网关仍在运行' + ((gwCfg.lanTls && !gwRuntime.lanTls) ? '（明文，未启用 TLS）' : '');
  } else if (res && res.stoppedPrevious) {
    failMsg += '；旧网关已停止，未回落明文';
  } else if (!statusKnown && !(res && res.running === false)) {
    failMsg += '；网关状态回读失败，运行状态未确认';
  }
  tipMsg(failMsg, 3600);
  }
  return false;
  }

/* 异步启动：自检等 UI 路径用，gateway_start（含 TLS 证书准备/bind）
   不堵 JS 线程。预览/锁逻辑与同步版一致。 */
/* 原生池不保证顺序。启动、停止、路由更新串行，旧状态查询不可覆盖新操作。 */
var _gwMutationTail = Promise.resolve();
var _gwLifecycleGen = 0;
function queueGatewayMutation(work) {
  var run = _gwMutationTail.then(async function () {
    ++_gwStatusGen;
    try { return await work(); }
    finally { ++_gwStatusGen; }
  });
  _gwMutationTail = run.catch(function (err) {
    if (typeof diagSwallow === 'function') diagSwallow('gateway:mutation',err);
  });
  return run;
}
function startOrRestartGatewayAsync(silent, opts) {
  ++_gwLifecycleGen;
  return queueGatewayMutation(function () { return runGatewayStart(silent, opts); });
}
async function runGatewayStart(silent, opts) {
  ensureGwInit();
  if (typeof isAppLockedNow === 'function' && isAppLockedNow()) {
    _gwDeferredUntilUnlock = true;
    return false;
  }
  if (!hasNativeGateway()) return startOrRestartGateway(silent);
  var routes = buildGatewayRoutesPayload();
  refreshGwLanIps(false);
  var payload = buildGatewayStartPayload(routes);
  if (opts && opts.resetTlsCert) payload.resetTlsCert = true;
  var res = await callNativeGatewayAsync('gateway_start', payload);
  var stAfter = (res && res.ok) ? null : await callNativeGatewayAsync('gateway_status', {});
  return applyGatewayStartResult(res, routes, silent, stAfter);
}
async function resetGwTlsCert() {
  if (typeof appConfirm === 'function') {
    var okR = await appConfirm('重新签发局域网自签证书并写入当前私网 IP SAN？原有 pinning 客户端需要更新证书指纹。', { title: '重置局域网 TLS 证书', okText: '确认重置', danger: true });
    if (!okR) return;
  }
  doHaptic('warn');
  gwCfg.lanTls = true;
  saveGwCfg();
  var ok = await startOrRestartGatewayAsync(false, { resetTlsCert: true });
  if (ok) tipMsg('局域网 TLS 证书已重置并生效', 2600, 'ok');
  renderGatewaySheetBody();
}

function stopGatewayAsync(silent) {
  ++_gwLifecycleGen;
  return queueGatewayMutation(function () { return runGatewayStop(silent); });
}
async function runGatewayStop(silent) {
  ensureGwInit();
  var okStop = true;
  if (hasNativeGateway()) {
    var rStop = await callNativeGatewayAsync('gateway_stop', {});
    okStop = !!(rStop && rStop.ok);
  }
  if (okStop) { gwRuntime.running = false; gwRuntime.lanTls = false; }
  syncGwUiAll();
  if (!silent) tipMsg(okStop ? '本地聚合网关已关闭' : '网关关闭失败，仍在运行');
  return okStop;
}

function stopGateway(silent) {
  if (hasNativeGateway() && window.MuseBridge && typeof MuseBridge.gatewayInvokeAsync === 'function' && typeof callWsNative === 'function') {
    return stopGatewayAsync(silent);
  }
  ensureGwInit();
  var okStop = true;
  if (hasNativeGateway()) {
    var rStop = callNativeGateway('gateway_stop', {});
    okStop = !!(rStop && rStop.ok);
  }
  if (okStop) { gwRuntime.running = false; gwRuntime.lanTls = false; }
  syncGwUiAll();
  if (!silent) tipMsg(okStop ? '本地聚合网关已关闭' : '网关关闭失败，仍在运行');
  return okStop;
}

var _gwQueuedSync = null;
var _gwRouteDirtyAt = 0;
function syncGatewayRoutesNow() {
  ensureGwInit();
  if (_gwRouteSyncT) clearTimeout(_gwRouteSyncT);
  _gwRouteSyncT = null;
  _gwRouteDirtyAt = 0;
  var gen = _gwLifecycleGen;
  if (_gwQueuedSync && _gwQueuedSync.gen === gen) return _gwQueuedSync.promise;
  var task = { gen: gen };
  _gwQueuedSync = task;
  task.promise = queueGatewayMutation(async function () {
    if (_gwQueuedSync === task) _gwQueuedSync = null;
    for (var attempt = 0; attempt < 3; attempt++) {
      if (gen !== _gwLifecycleGen || !gwRuntime.running) return { ok: false, error: 'not_running' };
      if (typeof isAppLockedNow === 'function' && isAppLockedNow()) {
        _gwDeferredUntilUnlock = true;
        return { ok: false, error: 'app_locked' };
      }
      var res = await sendGatewayRoutes();
      if (res.ok || res.error === 'preview' || res.error === 'app_locked' ||
          res.error === 'async_bridge_unavailable' || attempt === 2 || _gwQueuedSync) return res;
      await new Promise(function (resolve) { setTimeout(resolve, 800 * (attempt + 1)); });
    }
  }).catch(function () {
    gwRuntime._syncOk = false;
    return { ok: false, error: 'sync_failed' };
  });
  return task.promise;
}
async function sendGatewayRoutes() {
  var routes = buildGatewayRoutesPayload();
  if (!hasNativeGateway()) {
    gwRuntime.routeCount = routes.length;
    syncGwUiAll();
    return { ok: false, error: 'preview' };
  }
  var payload = {
    apiKey: gwCfg.apiKey,
    checkinAckKey: gwCfg.checkinAckKey || '',
    strategy: gwCfg.strategy,
    affinity: !!gwCfg.affinity,
    failover: !!gwCfg.failover,
    onlyVerified: !!gwCfg.onlyVerified,
    crossProtocol: !!gwCfg.crossProtocol,
    autoContinue: !!gwCfg.autoContinue,
    clientHeaderProfile: gwCfg.clientHeaderProfile || 'auto',
    turnLimitGuard: gwCfg.turnLimitGuard !== false,
    turnFoldThreshold: gwCfg.turnFoldThreshold == null ? 80 : Number(gwCfg.turnFoldThreshold),
    connectTimeoutSec: Number(gwCfg.connectTimeoutSec) || 0,
    firstByteTimeoutSec: Number(gwCfg.firstByteTimeoutSec) || 0,
    idleTimeoutSec: Number(gwCfg.idleTimeoutSec) || 0,
    bodyTimeoutSec: Number(gwCfg.bodyTimeoutSec) || 0,
    routes: routes,
    modelPolicies: Array.isArray(gwCfg.modelPolicies) ? gwCfg.modelPolicies : [],
    modelAliases: Array.isArray(gwCfg.modelAliases) ? gwCfg.modelAliases : [],
    clients: Array.isArray(gwCfg.clients) ? gwCfg.clients.filter(function (c) { return c && c.id && c.apiKey && c.apiKey.length >= 16; }) : []
  };
  var res = await callNativeGatewayAsync('gateway_sync_routes', payload);
  gwRuntime._syncOk = !!res.ok;
  if (res.ok) {
    noteGwProxyInvalid(res);
    gwRuntime.routeCount = res.routeCount == null ? routes.length : Number(res.routeCount) || 0;
    gwRuntime.autoModels = Number(res.autoModels) || 0;
    gwRuntime.providerModels = Number(res.providerModels) || 0;
  } else if (res.error === 'app_locked') {
    _gwDeferredUntilUnlock = true;
    return res;
  }
  syncGwUiAll();
  return res;
}

function scheduleGatewayRouteSync() {
  ensureGwInit();
  if (!gwRuntime.running && !gwCfg.enabled) return;
  /* 连续保存合并，但长批次也要及时撤掉已删除的模型。 */
  if (!_gwRouteDirtyAt) _gwRouteDirtyAt = Date.now();
  if (_gwRouteSyncT) return;
  _gwRouteSyncT = setTimeout(function () {
    _gwRouteSyncT = null;
    if (Date.now() - _gwRouteDirtyAt < 4800 &&
        typeof isAnyBatchActiveForSave === 'function' && isAnyBatchActiveForSave()) {
      scheduleGatewayRouteSync();
      return;
    }
    syncGatewayRoutesNow();
  }, 800);
}

var _gwLastLogSig = '';
var _gwStatusGen = 0;
function refreshGwRuntimeStatus(showTip, opts) {
  ensureGwInit();
  opts = opts || {};
  if (!hasNativeGateway()) {
    if (!opts.logsOnly) syncGwUiAll();
    if (showTip) tipMsg('当前环境无原生网关，状态未刷新');
    return;
  }
  var myGen = ++_gwStatusGen;
  var st = callNativeGateway('gateway_status', {});
  if (myGen !== _gwStatusGen) return;
  applyGwStatusResult(st, showTip, opts);
}

/* 状态轮询异步版：2.5s 轮询与自检后刷新走 pool 线程，不周期性
   堵 JS 线程；gen 守卫防迟到结果覆盖新状态。 */
async function refreshGwRuntimeStatusAsync(showTip, opts) {
  ensureGwInit();
  opts = opts || {};
  if (!hasNativeGateway()) { refreshGwRuntimeStatus(showTip, opts); return; }
  var myGen = ++_gwStatusGen;
  var st = await callNativeGatewayAsync('gateway_status', {});
  if (myGen !== _gwStatusGen) return;
  applyGwStatusResult(st, showTip, opts);
}

function applyGwStatusResult(st, showTip, opts) {
  if (st && st.ok) {
    gwRuntime._statusOkAt = Date.now();
    gwRuntime._statusStaleAt = 0;
    gwRuntime.running = !!st.running;
    if (st.port) gwRuntime.port = Number(st.port);
    gwRuntime.allowLan = !!st.allowLan;
    gwRuntime.lanTls = !!st.lanTls;
    if (typeof st.tlsFingerprint === 'string' && st.tlsFingerprint && st.tlsFingerprint !== gwCfg.tlsFingerprint) { gwCfg.tlsFingerprint = st.tlsFingerprint; saveGwCfg(); }
    gwRuntime.autoModels = Number(st.autoModels) || 0;
    gwRuntime.providerModels = Number(st.providerModels) || 0;
    gwRuntime.routeCount = Number(st.routeCount) || 0;
    gwRuntime.totalRequests = Number(st.totalRequests) || 0;
    gwRuntime.okRequests = Number(st.okRequests) || 0;
    gwRuntime.failoverCount = Number(st.failoverCount) || 0;
    gwRuntime.affinityHits = Number(st.affinityHits) || 0;
    gwRuntime.translatedCount = Number(st.translatedCount) || 0;
    gwRuntime.breakerOpenCount = Number(st.breakerOpenCount) || 0;
    gwRuntime.breakers = Array.isArray(st.breakers) ? st.breakers : [];
    gwRuntime.activeRequests = Array.isArray(st.activeRequests) ? st.activeRequests : [];
    gwRuntime.inFlightTotal = Number(st.inFlightTotal) || gwRuntime.activeRequests.length;
    gwRuntime.recentRpm = Number(st.recentRpm) || 0;
    gwRuntime.learnedCount = Number(st.learnedCount) || 0;
    gwRuntime.logs = Array.isArray(st.logs) ? st.logs : [];
    gwRuntime.clientUsage = (st.clientUsage && typeof st.clientUsage === 'object') ? st.clientUsage : {};
    if ((st.stationStats && typeof st.stationStats === 'object') || Array.isArray(st.liveVerified) || gwRuntime.logs.length) {
      applyGwStationStatsWriteback(st.stationStats || {}, st.liveVerified, gwRuntime.logs);
    }
    if (Array.isArray(st.externalCheckinAcks) && st.externalCheckinAcks.length) {
      applyGwExternalCheckinAcks(st.externalCheckinAcks);
    }
  }
  if (!(st && st.ok)) {
  var gwStatusStaleAt = gwRuntime._statusOkAt || Date.now();
  gwRuntime._statusStaleAt = gwStatusStaleAt;
  }
  if (typeof ingestGwTelemetry === 'function') ingestGwTelemetry(gwRuntime.logs, st && st.stationStats);
  if (opts.silentBg) {
    if (typeof syncGwHeadAndDockBadges === 'function') syncGwHeadAndDockBadges();
    return;
  }
  if (opts.logsOnly) {
    var _onObservePage = (typeof gwActivePage === 'undefined' || gwActivePage === 0);
    var _obsSub = (typeof gwObserveSubTab === 'string') ? gwObserveSubTab : 'analytics';
    if (_onObservePage) {
      if (_obsSub === 'logs') renderGatewayLogs();
      else if (typeof renderGatewayAnalytics === 'function') renderGatewayAnalytics();
    } else if (gwActivePage === 2) {
      renderGwClients();
      if (typeof renderGatewayHealthBanner === 'function') renderGatewayHealthBanner();
    }
    if (typeof syncGwHeadAndDockBadges === 'function') syncGwHeadAndDockBadges();
    if (typeof syncOverviewAlertBellInPlace === 'function') syncOverviewAlertBellInPlace();
  } else syncGwUiAll();
  if (showTip) tipMsg(st && st.ok ? '网关状态与日志已刷新'
  : ('网关状态刷新失败，显示的是' + (gwRuntime._statusOkAt ? new Date(gwRuntime._statusOkAt).toLocaleTimeString() : '上次') + '的状态'));
  }

function onGwToggleEnabled(on) {
  gwCfg.enabled = !!on;
  saveGwCfg();
  doHaptic('tick');
  if (gwCfg.enabled) startOrRestartGatewayAsync(false);
  else stopGatewayAsync(false);
}

async function onGwToggleLan(on) {
  /* P1 LAN 明文提示：局域网走 HTTP 明文，网关密钥与对话内容同网段可见，开前明说 */
  if (on && typeof appConfirm === 'function') {
    var okLan = await appConfirm(gwCfg.lanTls ? '局域网共享已开启 TLS：只接受 https、明文拒绝。客户端须按证书指纹 pinning/信任自签证书。' : '局域网共享走 HTTP 明文传输：同一 Wi-Fi 下的其他设备可能看到网关密钥和对话内容。只在可信网络开启，公共 Wi-Fi 不要开；也可在下方开启局域网 TLS 加密。', { title: '开启局域网共享', okText: '仍要开启', danger: true });
    if (!okLan) { syncGwUiAll(); renderGatewaySheetBody(); return; }
  }
  gwCfg.allowLan = !!on;
  saveGwCfg();
  doHaptic('tick');
  refreshGwLanIps(false);
  if (gwCfg.enabled || gwRuntime.running) {
    /* Rust gateway_start 在 127.0.0.1:P 与 0.0.0.0:P 同端口切换时会先 bind 再停旧监听，
       导致 EADDRINUSE；此处先优雅停旧监听释放端口，再按新绑定地址启动。 */
    if (gwRuntime.running && Number(gwCfg.port) === Number(gwRuntime.port) && !!gwCfg.allowLan !== !!gwRuntime.allowLan) {
      await stopGatewayAsync(true);
    }
    await startOrRestartGatewayAsync(false);
  } else {
    syncGwUiAll();
  }
}

async function onGwToggleLanTls(on) {
  /* B7 LAN TLS：默认关不破坏现有连接；开启后 Rust 只接受局域网
     https（明文 lan_plaintext_forbidden 拒绝），自签证书指纹
     pinning，本机回环 http 不受影响。证书生成失败网关拒绝启动，
     绝不静默回落明文。 */
  if (on && typeof appConfirm === 'function') {
    var okTls = await appConfirm('开启后局域网客户端必须改用 https 地址，并按证书指纹 pinning/手动信任自签证书；新建证书 SAN 包含当前局域网 IP，已有证书不静默换证以保护已 pinning 客户端。旧的 http 局域网连接会被拒绝。本机回环地址不变。', { title: '开启局域网 TLS', okText: '开启 TLS', danger: true });
    if (!okTls) { syncGwUiAll(); renderGatewaySheetBody(); return; }
  }
  gwCfg.lanTls = !!on;
  saveGwCfg();
  doHaptic('tick');
  if (gwCfg.enabled || gwRuntime.running) {
    /* Rust gateway_start 在 127.0.0.1:P 与 0.0.0.0:P 同端口切换时会先 bind 再停旧监听，
       导致 EADDRINUSE；此处先优雅停旧监听释放端口，再按新绑定地址启动。 */
    if (gwRuntime.running && Number(gwCfg.port) === Number(gwRuntime.port) && !!gwCfg.allowLan !== !!gwRuntime.allowLan) {
      await stopGatewayAsync(true);
    }
    await startOrRestartGatewayAsync(false);
  } else {
    syncGwUiAll();
  }
  renderGatewaySheetBody();
}

async function onGwPortChange(val) {
  var p = parseInt(val, 10);
  if (isNaN(p) || p < 1024 || p > 65535) {
    tipMsg('端口号需在 1024 ~ 65535 之间');
    var inp = document.getElementById('gwOptPort');
    if (inp) inp.value = String(gwCfg.port);
    return;
  }
  if (p === gwCfg.port) return;
  gwCfg.port = p;
  saveGwCfg();
  if (gwCfg.enabled || gwRuntime.running) {
    /* Rust gateway_start 在 127.0.0.1:P 与 0.0.0.0:P 同端口切换时会先 bind 再停旧监听，
       导致 EADDRINUSE；此处先优雅停旧监听释放端口，再按新绑定地址启动。 */
    if (gwRuntime.running && Number(gwCfg.port) === Number(gwRuntime.port) && !!gwCfg.allowLan !== !!gwRuntime.allowLan) {
      await stopGatewayAsync(true);
    }
    await startOrRestartGatewayAsync(false);
  } else {
    syncGwUiAll();
  }
}

async function toggleGwKeyReveal() {
  if (!gwKeyRevealed && typeof guardSensitiveAction === 'function') {
    if (!(await guardSensitiveAction('查看本地网关主密钥'))) return;
  }
  gwKeyRevealed = !gwKeyRevealed;
  renderGatewaySheetBody();
}

async function resetGwApiKey() {
  if (typeof guardSensitiveAction === 'function') {
    if (!(await guardSensitiveAction('重置本地网关主密钥'))) return;
  }
  /* P1 密钥重置文案：先确认影响，重置后按同步结果如实报，不许没生效就说旧钥已失效 */
  if (typeof appConfirm === 'function') {
    var okReset = await appConfirm('重置后旧主密钥与 Chrome 签到同步专用密钥将同时失效，所有已配置的客户端及油猴脚本都要换新密钥。', { title: '重置网关密钥', okText: '重置', danger: true });
    if (!okReset) return;
  }
  gwCfg.apiKey = genLocalGwKey();
  gwCfg.checkinAckKey = genLocalGwAckKey();
  gwKeyRevealed = true;
  saveGwCfg();
  doHaptic('tick');
  gwRuntime._syncOk = null;
  var syncRes = gwRuntime.running ? await syncGatewayRoutesNow() : null;
  syncGwUiAll();
  if (!gwRuntime.running) tipMsg('新主密钥与同步密钥已保存，网关下次启动时生效（旧密钥届时失效）');
  else if (!syncRes || !syncRes.ok) tipMsg('新密钥已保存到本地，但同步运行中网关失败，旧密钥可能仍有效，请重启网关', 3600);
  else tipMsg('已重置主密钥与签到同步密钥，旧密钥已失效，请更新客户端与 Chrome 脚本');
}

function gwCopyString(str, okMsg) {
  if (!str) { tipMsg('暂无可复制内容'); return; }
  return copyTextUnified(String(str)).then(function (ok) {
    tipMsg(ok ? okMsg : '复制失败，请长按手动复制');
    return ok;
  });
}

function copyGwLocalUrl() { gwCopyString(gwLocalBaseUrl(), '已复制本机网关地址'); }
function copyGwLanUrl() {
  var u = gwLanBaseUrl();
  if (!u) { refreshGwLanIps(true); return; }
  gwCopyString(u, '已复制局域网网关地址');
}
async function copyGwApiKey() {
  if (typeof guardSensitiveAction === 'function') {
    if (!(await guardSensitiveAction('复制本地网关主密钥'))) return;
  }
  gwCopyString(gwCfg.apiKey, '已复制本地网关密钥');
}
var _gwLastExtAckId = 0;
var GW_EXT_ACK_DAY_LS = 'jz_gw_ext_acks_day_v1';
function _loadGwExtAckSeen() {
  try {
    var raw = localStorage.getItem(GW_EXT_ACK_DAY_LS);
    var obj = raw ? JSON.parse(raw) : null;
    if (obj && typeof obj === 'object') return obj;
  } catch (e) { void e; }
  return {};
}
function _saveGwExtAckSeen(map) {
  try {
    var now = Date.now();
    var ttlMs = 36 * 3600 * 1000;
    var clean = {};
    Object.keys(map || {}).forEach(function (k) {
      var v = map[k];
      if (v && typeof v === 'object' && typeof v.day === 'string' && Number(v.at) > 0 && (now - Number(v.at)) < ttlMs) {
        clean[k] = { day: v.day, at: Number(v.at) };
      } else if (typeof v === 'string' && v === todayStr()) {
        clean[k] = { day: v, at: now };
      }
    });
    localStorage.setItem(GW_EXT_ACK_DAY_LS, JSON.stringify(clean));
  } catch (e) { void e; }
}
function applyGwExternalCheckinAcks(acks) {
  if (!Array.isArray(acks) || !acks.length) return;
  if (typeof isAppLockedNow === 'function' && isAppLockedNow()) return;
  var syncedNames = [];
  var seenMap = _loadGwExtAckSeen();
  var seenDirty = false;
  var nextWatermark = _gwLastExtAckId;
  var hitBusyDeferred = false;
  acks.forEach(function (ack) {
    if (!ack || !ack.origin) return;
    var aidNum = Number(ack.id) || 0;
    if (aidNum > 0 && aidNum <= _gwLastExtAckId) return;
    var ackAt = Number(ack.at) || 0;
    if (ackAt <= 0) { if (!hitBusyDeferred && aidNum > nextWatermark) nextWatermark = aidNum; return; }
    var tgtOrigin = originOf(upHttps(String(ack.origin).trim()));
    if (!tgtOrigin) { if (!hitBusyDeferred && aidNum > nextWatermark) nextWatermark = aidNum; return; }
    var anyBusy = false;
    stations.forEach(function (st) {
      if (!st) return;
      var s1 = siteOrigin(st);
      var s2 = st.apiHost ? originOf(upHttps(st.apiHost)) : '';
      var s3 = st.webUrl ? originOf(upHttps(st.webUrl)) : '';
      if (s1 !== tgtOrigin && s2 !== tgtOrigin && s3 !== tgtOrigin) return;
      var actA = activeAcctOf(st);
      if (!actA || isCheckinDisabled(st, actA) || acctCheckinToday(st, actA)) return;
      if (typeof isAcctCheckinBusy === 'function' && isAcctCheckinBusy(st, actA)) { anyBusy = true; return; }
      var vst = makeAcctRunner(st, actA);
      var stToday = stationTodayStr(vst);
      /* P0-4 防跨午夜假签：回执时间戳按本站时区换算必须为「今日」，昨日残留 ack 绝不盖今日戳 */
      if (typeof stationDayAt === 'function' && stationDayAt(vst, ackAt) !== stToday) return;
      var dedupKey = st.id + '|' + (actA.id || 'default') + '|' + tgtOrigin;
      var prevSeen = seenMap[dedupKey];
      var prevSeenDay = (prevSeen && typeof prevSeen === 'object') ? prevSeen.day : prevSeen;
      if (prevSeenDay === stToday) return;
      seenMap[dedupKey] = { day: stToday, at: Date.now() };
      seenDirty = true;
      vst.ckWitnessDay = stToday;
      markCheckinDone(vst);
      commitAcctRunner(vst, { saveNow: true });
      if (syncedNames.indexOf(st.name) < 0) syncedNames.push(st.name);
      if (typeof pushLocalDiag === 'function') {
        pushLocalDiag('checkin', st.name, 200, '外部浏览器经本地网关同步今日已签 (' + (ack.source || 'browser') + ')', 'INFO');
      }
    });
    if (anyBusy) hitBusyDeferred = true;
    else if (!hitBusyDeferred && aidNum > nextWatermark) nextWatermark = aidNum;
  });
  _gwLastExtAckId = nextWatermark;
  if (seenDirty) _saveGwExtAckSeen(seenMap);
  if (syncedNames.length) {
    if (typeof syncOverviewInPlace === 'function') syncOverviewInPlace(true);
    if (typeof syncToolsBodyInPlace === 'function') syncToolsBodyInPlace();
    if (typeof syncNativeMetaToAndroid === 'function') syncNativeMetaToAndroid(true);
    tipMsg('✓ 已同步外部浏览器签到：' + syncedNames.join('、'), 3200);
  }
}

function copyGwBrowserSyncScript() {
  ensureGwInit();
  if (typeof isAppLockedNow === 'function' && isAppLockedNow()) {
    tipMsg('请先解锁后再复制同步脚本');
    return;
  }
  var base = (gwCfg.allowLan && gwLanBaseUrl()) ? gwLanBaseUrl() : gwLocalBaseUrl();
  var endpoint = base.replace(/\/v1\/?$/, '') + '/v1/mirror/checkin-ack';
  var origins = [];
  stations.forEach(function (st) {
    if (!st || isCheckinDisabled(st)) return;
    var o = siteOrigin(st);
    if (o && origins.indexOf(o) < 0) origins.push(o);
  });
  var matchLines = origins.length
    ? origins.map(function (o) { return '// @match        ' + o + '/*'; }).join('\n')
    : '// @match        https://*/*';
  if (!gwCfg.checkinAckKey) {
    gwCfg.checkinAckKey = genLocalGwAckKey();
    saveGwCfg();
    if (gwRuntime && gwRuntime.running && typeof scheduleGatewayRouteSync === 'function') scheduleGatewayRouteSync();
  }
  var syncKey = gwCfg.checkinAckKey;
  var gwConnectHost = '127.0.0.1';
  try { gwConnectHost = new URL(endpoint).hostname || '127.0.0.1'; } catch (eCh) { void eCh; }
  var script = [
    '// ==UserScript==',
    '// @name         镜站 · 官网手动签到自动同步',
    '// @namespace    mirrorstation',
    '// @version      1.2',
    '// @description  在 Chrome 官网手动签到后自动通知镜站本地聚合网关标绿（最小权限签到同步专用密钥，不可调用模型）',
    matchLines,
    '// @grant        GM_xmlhttpRequest',
    '// @connect      ' + gwConnectHost,
    '// ==/UserScript==',
    '(function () {',
    '  const ENDPOINT = ' + JSON.stringify(endpoint) + ';',
    '  const SYNC_KEY = ' + JSON.stringify(syncKey) + ';',
    '  function curDayKey() {',
    '    const d0 = new Date();',
    '    return "jz_ck_synced_" + d0.getFullYear() + "-" + String(d0.getMonth() + 1).padStart(2, "0") + "-" + String(d0.getDate()).padStart(2, "0");',
    '  }',
    '  const DONE_RE = /^(?:今日已签到|今天已签到|今日已领取|今日已领|已完成今日签到|已签到|已领取|签到成功|领取成功|already\\s*(?:checked\\s*in|claimed))/i;',
    '  const NEG_RE = /未签到|未领取|尚未|还没有|昨日|昨天|历史|记录|明细|公告|规则|说明|未到账|失败|not\\s+(?:checked|claimed)/i;',
    '  let inFlight = false, lastTry = 0, scanTimer = null;',
    '  function notifyMirror() {',
    '    const dk = curDayKey();',
    '    if (sessionStorage.getItem(dk) || inFlight) return;',
    '    if (Date.now() - lastTry < 15000) return;',
    '    inFlight = true; lastTry = Date.now();',
    '    GM_xmlhttpRequest({',
    '      method: "POST", url: ENDPOINT, timeout: 5000,',
    '      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + SYNC_KEY },',
    '      data: JSON.stringify({ origin: location.origin, source: "chrome-tm" }),',
    '      onload: (res) => { inFlight = false; if (res && res.status >= 200 && res.status < 300) sessionStorage.setItem(dk, "1"); },',
    '      onerror: () => { inFlight = false; },',
    '      ontimeout: () => { inFlight = false; }',
    '    });',
    '  }',
    '  function scan() {',
    '    if (sessionStorage.getItem(curDayKey())) return;',
    '    const btns = document.querySelectorAll("button,[role=button],.el-button,.ant-btn,.n-button");',
    '    for (const b of btns) {',
    '      const t = (b.innerText || b.textContent || "").replace(/\\s+/g, " ").trim();',
    '      if (t.length > 0 && t.length <= 24 && !NEG_RE.test(t) && DONE_RE.test(t) && (b.disabled || b.getAttribute("aria-disabled") === "true" || /^(?:今日|今天)?已(?:签到|领取|领)/.test(t))) { notifyMirror(); return; }',
    '    }',
    '  }',
    '  function schedScan() {',
    '    if (sessionStorage.getItem(curDayKey())) return;',
    '    if (scanTimer) clearTimeout(scanTimer);',
    '    scanTimer = setTimeout(() => { scanTimer = null; scan(); }, 600);',
    '  }',
    '  setTimeout(scan, 1500);',
    '  new MutationObserver(schedScan).observe(document.documentElement, { childList: true, subtree: true });',
    '})();'
  ].join('\n');
  gwCopyString(script, '已复制 Chrome 油猴同步脚本（含网关主密钥，请妥善保管）');
}

async function copyGwClientConfig() {
  if (typeof guardSensitiveAction === 'function') {
    if (!(await guardSensitiveAction('复制本地网关地址与主密钥配置'))) return;
  }
  var lines = [
    'Base URL (本机): ' + gwLocalBaseUrl(),
    gwCfg.allowLan && gwLanBaseUrl() ? ('Base URL (局域网): ' + gwLanBaseUrl()) : '',
    'API Key: ' + gwCfg.apiKey,
    (gwCfg.allowLan && gwCfg.lanTls && gwCfg.tlsFingerprint && (!gwRuntime.running || gwRuntime.lanTls) ? ('TLS 证书指纹 (SHA-256 pinning): ' + gwCfg.tlsFingerprint + '（自签，SAN 已含当前局域网 IP，须 pinning/手动信任）') : ''),
    '推荐模型: auto（或 auto/<模型名>）'
  ].filter(Boolean).join('\n');
  gwCopyString(lines, '已复制地址与密钥配置');
}

function setGwStrategy(st) {
  if (st !== 'smart' && st !== 'cost' && st !== 'order' && st !== 'rotate') return;
  gwCfg.strategy = st;
  saveGwCfg();
  doHaptic('tick');
  if (gwRuntime.running) syncGatewayRoutesNow();
  syncGwUiAll();
}

function onGwToggleCrossProto(on) {
  gwCfg.crossProtocol = !!on;
  saveGwCfg();
  doHaptic('tick');
  if (gwRuntime.running) syncGatewayRoutesNow();
  syncGwUiAll();
}

function onGwToggleOnlyOk(on) {
  gwCfg.onlyVerified = !!on;
  saveGwCfg();
  doHaptic('tick');
  if (gwRuntime.running) syncGatewayRoutesNow();
  syncGwUiAll();
}

function onGwToggleAffinity(on) {
  gwCfg.affinity = !!on;
  gwCfg.failover = !!on;
  saveGwCfg();
  doHaptic('tick');
  if (gwRuntime.running) syncGatewayRoutesNow();
  syncGwUiAll();
}

function onGwToggleAutoContinue(on) {
  gwCfg.autoContinue = !!on;
  saveGwCfg();
  doHaptic('tick');
  if (gwRuntime.running) syncGatewayRoutesNow();
  syncGwUiAll();
}

function onGwHeaderProfileChange(val) {
  var allow = { auto: 1, claude: 1, opencode: 1, codex: 1, cherry: 1, cursor: 1, cline: 1, roo: 1, kilo: 1, copilot: 1, 'grok-cli': 1, trae: 1, qoder: 1, minimal: 1 };
  gwCfg.clientHeaderProfile = allow[val] ? val : 'auto';
  saveGwCfg();
  doHaptic('tick');
  if (gwRuntime.running) syncGatewayRoutesNow();
  syncGwUiAll();
  var labels = {
    auto: '智能自动（被拒自学习）', claude: 'Claude CLI', opencode: 'OpenCode', codex: 'Codex CLI',
    cherry: 'Cherry Studio', cursor: 'Cursor', cline: 'Cline (VSCode)', roo: 'Roo Code',
    kilo: 'Kilo Code', copilot: 'GitHub Copilot', 'grok-cli': 'Grok CLI', trae: 'Trae', qoder: 'Qoder',
    minimal: '仅标准 OpenAI'
  };
  tipMsg('网关请求头兼容：' + (labels[gwCfg.clientHeaderProfile] || '智能自动'));
}

function onGwTurnGuardChange(val) {
  if (val === 'off') {
    gwCfg.turnLimitGuard = false;
  } else {
    gwCfg.turnLimitGuard = true;
    var n = parseInt(val, 10);
    gwCfg.turnFoldThreshold = (n === 0) ? 0 : (isFinite(n) && n >= 20 ? Math.min(200, n) : 80);
  }
  saveGwCfg();
  doHaptic('tick');
  if (gwRuntime.running) syncGatewayRoutesNow();
  syncGwUiAll();
  tipMsg(!gwCfg.turnLimitGuard ? '已关闭无限续聊破轮数限制' : (gwCfg.turnFoldThreshold > 0 ? ('无限续聊：每满 ' + gwCfg.turnFoldThreshold + ' 轮自动分块折卷并换新会话 ID') : '无限续聊：仅遇轮数限制报错时自动换会话自愈'));
}

async function onGwTimeoutsChange() {
  var rd = function (id) {
    var el = document.getElementById(id);
    if (!el) return 0;
    var n = parseInt(el.value, 10);
    if (isNaN(n) || n <= 0) { el.value = '0'; return 0; }
    if (n > 3600) { el.value = '3600'; return 3600; }
    return n;
  };
  gwCfg.connectTimeoutSec = rd('gwOptToConnect');
  gwCfg.firstByteTimeoutSec = rd('gwOptToFirst');
  gwCfg.idleTimeoutSec = rd('gwOptToIdle');
  gwCfg.bodyTimeoutSec = rd('gwOptToBody');
  saveGwCfg();
  var toSync = gwRuntime.running ? await syncGatewayRoutesNow() : null;
  syncGwUiAll();
  tipMsg(gwRuntime.running && (!toSync || !toSync.ok) ? '超时策略已保存到本地，同步网关失败未生效'
    : (gwRuntime.running ? '超时策略已保存并生效' : '超时策略已保存，网关下次启动时生效'));
}

var _gwModelSearchTimer = null;
var _gwCachedPreviewRoutes = null;
var _gwCachedPreviewAt = 0;
function onGwModelSearchInput() {
  var el = document.getElementById('gwModelSearch');
  gwModelSearchQ = el ? String(el.value || '').trim().toLowerCase() : '';
  if (_gwModelSearchTimer) clearTimeout(_gwModelSearchTimer);
  _gwModelSearchTimer = setTimeout(function () {
    _gwModelSearchTimer = null;
    renderGatewayModelsPreview({ reuseRoutes: true });
  }, 110);
}
function clearGwModelSearch() {
  var el = document.getElementById('gwModelSearch');
  if (el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); }
  else { gwModelSearchQ = ''; renderGatewayModelsPreview(); }
}

function setGwModelView(mode) {
  gwModelViewMode = (mode === 'provider') ? 'provider' : 'auto';
  renderGatewayModelsPreview();
  var mvSeg = document.getElementById('gwModelViewSeg');
  Array.prototype.forEach.call(document.querySelectorAll('#gwModelViewSeg .gw-tab-btn'), function (b) {
    b.classList.toggle('on', b.getAttribute('data-mv') === gwModelViewMode);
  });
  if (mvSeg && typeof syncPillThumb === 'function') syncPillThumb(mvSeg, true);
}

function toggleGwAutoGroup(modelName) {
  var prev = gwExpandedAutoGroup;
  var next = (prev === modelName) ? '' : modelName;
  gwExpandedAutoGroup = next;
  var box = document.getElementById('gwModelsPreviewList');
  if (!box) { renderGatewayModelsPreview(); return; }
  var wraps = box.querySelectorAll('.gw-mdl-wrap[data-gm]');
  if (!wraps.length) { renderGatewayModelsPreview(); return; }
  doHaptic('tick');
  Array.prototype.forEach.call(wraps, function (w) {
    var gm = w.getAttribute('data-gm');
    var shouldOpen = (gm === next);
    if (w.classList.contains('open') === shouldOpen) return;
    if (window.MirrorSpringFold && typeof MirrorSpringFold.toggleCard === 'function') {
      MirrorSpringFold.toggleCard(w, shouldOpen, { openClass: 'open', drawerSel: ':scope > .msf-drawer', innerSel: ':scope > .msf-drawer-inner', chevSel: '.gw-mdl-chev svg', headSel: '.gw-mdl-row' });
    } else {
      w.classList.toggle('open', shouldOpen);
    }
  });
}

async function clearGwRuntimeLogs() {
  if (!hasNativeGateway()) { tipMsg('预览模式未实测 · 无原生网关，日志未清空', 3200, 'warn'); return; }
  var rClr = await callNativeGatewayAsync('gateway_clear_logs', {});
  if (rClr && !rClr.ok) { tipMsg('清空日志失败'); return; }
  gwRuntime.logs = [];
  _gwLastLogSig = _gwLastActiveSig = _gwLastBreakerSig = _gwLastAnalyticsSig = '';
  _gwTelemCache = { seen: {}, hours: {}, days: {}, models: {}, stations: {} };
  try { localStorage.removeItem(GW_TELEM_LS); } catch (eClrT) { typeof diagSwallow === 'function' && diagSwallow('17:telemClear', eClrT); }
  applyGwStationStatsWriteback({});
  renderGatewayLogs();
  if (typeof renderGatewayHealthBanner === 'function') renderGatewayHealthBanner();
  if (typeof syncGwHeadAndDockBadges === 'function') syncGwHeadAndDockBadges();
  if (typeof renderGatewayAnalytics === 'function') renderGatewayAnalytics();
  if (typeof syncOverviewAlertBellInPlace === 'function') syncOverviewAlertBellInPlace();
  tipMsg('已清空转发日志、消耗统计并重置站点冷却');
}

/* GW_SELF_TEST_BEGIN */
/* 异步原生网关调用：走 gatewayInvokeAsync pool 线程 + __museWsResult
   回调，JS 线程不等待。凡耗时不可控的命令（自检/启动/状态轮询）
   必须走这里；同步 callNativeGateway 只留给瞬时本地命令。
   无异步桥时明确报错，绝不回退同步调用冻屏。 */
function callNativeGatewayAsync(cmd, payloadObj) {
  if (!hasNativeGateway()) {
    return Promise.resolve({ ok: false, preview: true, error: '当前为浏览器预览环境，请在真机使用本地聚合网关' });
  }
  if (!(window.MuseBridge && typeof MuseBridge.gatewayInvokeAsync === 'function'
      && typeof callWsNative === 'function')) {
    return Promise.resolve({ ok: false, error: 'async_bridge_unavailable', message: '原生异步桥不可用，已取消执行以免卡住界面，请更新 App 后重试' });
  }
  return callWsNative('gatewayInvokeAsync', [cmd, JSON.stringify(payloadObj || {})], null)
    .then(function (res) {
      if (res && typeof res === 'object') return res;
      return parseJsonSafe(res) || { ok: false, error: '返回解析失败' };
    }, function (e) {
      return { ok: false, error: String(e && e.message || e) };
    });
}

/* 网关自检（卡死修复）：全程异步，JS 线程不等待原生。
   旧版同步桥调用 gateway_self_test 堵死 JS 线程等
   Rust block_on 串行自检（最长约144s），整页无渲染无响应。
   现：异步桥下发 + 进度轮询 + 按钮变取消（真取消下发 Rust）+
   总超时兜底（Rust 90s 总截止，JS 95s，桥超时125s）。 */
var GW_SELF_TEST_TIMEOUT_MS = 95000;
var _gwSelfTestGen = 0;
var _gwSelfTestRunning = false;

function _gwSelfTestEls() {
  return {
    echo: document.getElementById('gwSelfTestEcho'),
    btn: document.getElementById('gwSelfTestBtn')
  };
}
function _gwSelfTestSetBtn(running) {
  var btn = _gwSelfTestEls().btn;
  if (btn) btn.textContent = running ? '取消测试' : '发起连通测试';
}
function _gwSelfTestPhaseText(p) {
  if (!p || !p.phase) return '';
  if (p.phase === 'auth') return '鉴权拦截检查';
  if (p.phase === 'models') return '模型列表检查';
  if (p.phase === 'chat') {
    return '流式聊天真测' + (p.total ? (' 第 ' + Math.max(1, p.tried || 1) + '/' + p.total + ' 个模型') : '')
      + (p.model ? (' · ' + p.model) : '');
  }
  return '';
}

async function runGwSelfTest() {
  /* 运行中再点 = 取消：gen 作废迟到结果 + 真取消下发 Rust
     （取消标志在读循环/探针间隙被检查，不再继续打上游）。 */
  if (_gwSelfTestRunning) {
    _gwSelfTestGen++;
    _gwSelfTestRunning = false;
    _gwSelfTestSetBtn(false);
    var elsC = _gwSelfTestEls();
    if (elsC.echo) {
      elsC.echo.style.display = '';
      elsC.echo.className = 'gw-test-echo warn';
      elsC.echo.textContent = '已取消连通测试';
    }
    callNativeGatewayAsync('gateway_self_test_cancel', {});
    return;
  }
  var gen = ++_gwSelfTestGen;
  _gwSelfTestRunning = true;
  _gwSelfTestSetBtn(true);
  var t0 = Date.now();
  var phaseText = '准备中';
  var progressTimer = null;
  var pollTimer = null;
  var pollInFlight = false;
  var renderProgress = function () {
    if (gen !== _gwSelfTestGen) return;
    var echo = _gwSelfTestEls().echo;
    if (!echo) return;
    var waited = Math.max(0, Math.round((Date.now() - t0) / 1000));
    echo.style.display = '';
    echo.className = 'gw-test-echo';
    echo.textContent = '正在测试连通… ' + phaseText + ' · 已等待 ' + waited + ' 秒（最长 '
      + Math.round(GW_SELF_TEST_TIMEOUT_MS / 1000) + ' 秒，点「取消测试」可停）';
  };
  var finish = function () {
    if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (gen === _gwSelfTestGen) {
      _gwSelfTestRunning = false;
      _gwSelfTestSetBtn(false);
    }
  };
  try {
    renderProgress();
    progressTimer = setInterval(renderProgress, 500);
    /* 让进度文案先上屏，再做同步的路由构建，避免点击无反馈 */
    await new Promise(function (r) { setTimeout(r, 30); });
    if (gen !== _gwSelfTestGen) return;
    if (!gwRuntime.running) {
      var prevEnabled = !!gwCfg.enabled;
      phaseText = '启动网关';
      renderProgress();
      var started = hasNativeGateway()
        ? await (typeof startOrRestartGatewayAsync === 'function' ? startOrRestartGatewayAsync(true) : startOrRestartGateway(true))
        : startOrRestartGateway(true);
      if (gen !== _gwSelfTestGen) return;
      if (!started) {
        var echo0 = _gwSelfTestEls().echo;
        var errDetail = (gwRuntime && gwRuntime._startFailed) ? ('网关未能启动：' + gwRuntime._startFailed) : '网关未能启动，请检查端口占用后重试';
        if (echo0) { echo0.style.display = ''; echo0.className = 'gw-test-echo err'; echo0.textContent = errDetail; }
        return;
      }
      if (!prevEnabled) { gwCfg.enabled = true; saveGwCfg(); }
    }
    if (!hasNativeGateway()) {
      var echoP = _gwSelfTestEls().echo;
      if (echoP) { echoP.style.display = ''; echoP.className = 'gw-test-echo warn'; echoP.textContent = '预览模式未实测 · 无原生网关，未真发 /v1/models 自检请求'; }
      return;
    }
    /* 自检前先同步最新路由：代理开关/模型验证/密钥变更后旧路由
       定格在启动时刻是全 502 真因之一，同步失败如实报不假测。 */
    phaseText = '同步最新路由（代理/模型/密钥）';
    renderProgress();
    var syncRes2 = await syncGatewayRoutesNow();
    if (gen !== _gwSelfTestGen) return;
    if (!syncRes2 || !syncRes2.ok) {
      var echoS = _gwSelfTestEls().echo;
      if (echoS) { echoS.className = 'gw-test-echo err'; echoS.textContent = '✕ 路由同步失败（' + ((syncRes2 && syncRes2.error) || '未知') + '），未自检，请重启网关重试'; }
      return;
    }
    phaseText = '鉴权拦截检查';
    renderProgress();
    pollTimer = setInterval(function () {
      if (pollInFlight || gen !== _gwSelfTestGen) return;
      pollInFlight = true;
      callNativeGatewayAsync('gateway_self_test_progress', {}).then(function (p) {
        pollInFlight = false;
        if (gen !== _gwSelfTestGen || !p || !p.ok) return;
        var txt = _gwSelfTestPhaseText(p);
        if (txt) { phaseText = txt; renderProgress(); }
      }, function () { pollInFlight = false; });
    }, 1000);
    var timedOut = false;
    var selfTestToTimer = null;
    var res = await Promise.race([
      callNativeGatewayAsync('gateway_self_test', {}),
      new Promise(function (resolve) {
        selfTestToTimer = setTimeout(function () { timedOut = true; resolve(null); }, GW_SELF_TEST_TIMEOUT_MS);
      })
    ]);
    if (selfTestToTimer) { clearTimeout(selfTestToTimer); selfTestToTimer = null; }
    if (gen !== _gwSelfTestGen) return;
    if (timedOut) {
      /* JS 先判超时也要真停 Rust，不让它继续打上游 */
      callNativeGatewayAsync('gateway_self_test_cancel', {});
      var echoT = _gwSelfTestEls().echo;
      if (echoT) {
        echoT.style.display = '';
        echoT.className = 'gw-test-echo err';
        echoT.textContent = '✕ 自检超时（已等待 ' + Math.round(GW_SELF_TEST_TIMEOUT_MS / 1000)
          + ' 秒未完成，已停止自检；上游站点可能无响应，可稍后重试）';
      }
      doHaptic('warn');
      return;
    }
    if (res && res.cancelled) {
      var echoX = _gwSelfTestEls().echo;
      if (echoX) { echoX.style.display = ''; echoX.className = 'gw-test-echo warn'; echoX.textContent = '已取消连通测试'; }
      return;
    }
    var echo = _gwSelfTestEls().echo;
    if (echo) {
      echo.style.display = '';
      if (res && res.ok) {
        echo.className = 'gw-test-echo ok';
        echo.textContent = (res.chatOk && res.authGuardOk ? '✓ 自检通过' : '⚠ 自检部分通过') + ' · 流式聊天真测 ' + (res.chatOk ? ('通 ' + ((res.chatMs > 0) ? (res.chatMs + 'ms') : '耗时未测') + (res.chatRoute ? (' · 经 ' + res.chatRoute + (res.chatModel ? (' (' + res.chatModel + ')') : '')) : (res.chatModel ? (' · 模型 ' + res.chatModel) : ''))) : ('未通' + (res.chatError ? ('：' + res.chatError) : ''))) + ' · ' + (res.authGuardOk ? '鉴权拦截正常(401)' : '鉴权未拦截（无钥请求未被 401 拒绝，请检查网关密钥）') + ' · 已暴露 ' + (res.exposedCount || 0) + ' 个模型 ID' + ((res.exposedCount || 0) ? '' : '（暂无可暴露模型）');
        if (!res.authGuardOk || !res.chatOk) { echo.className = 'gw-test-echo warn'; doHaptic('warn'); }
        else { doHaptic('success'); }
      } else {
        echo.className = 'gw-test-echo err';
        echo.textContent = '✕ 自检失败 · ' + ((res && (res.chatError || res.message || res.error)) || '本地端口无响应') + ((res && res.exposedCount) ? (' · 已暴露 ' + res.exposedCount + ' 个模型 ID') : '');
        doHaptic('warn');
      }
    }
  } finally {
    finish();
    if (gen === _gwSelfTestGen && hasNativeGateway()) {
      if (typeof refreshGwRuntimeStatusAsync === 'function') refreshGwRuntimeStatusAsync(false);
    }
  }
}
/* GW_SELF_TEST_END */

function renderGatewayModelsPreview(opts) {
  var box = document.getElementById('gwModelsPreviewList');
  if (!box) return;
  var nowTs = Date.now();
  var routes = (opts && opts.reuseRoutes && _gwCachedPreviewRoutes && (nowTs - _gwCachedPreviewAt) < 4000)
    ? _gwCachedPreviewRoutes
    : buildGatewayRoutesPayload();
  _gwCachedPreviewRoutes = routes;
  _gwCachedPreviewAt = nowTs;
  var sum = summarizeGwRouteGroups(routes);
  var proxyErrHtml = stations.filter(function (st) { return st && st._gwProxyError; })
    .map(function (st) { return '<div class="gw-empty">⚠ ' + esc(st.name || st.id) + '：' + esc(st._gwProxyError) + '</div>'; }).join('');
  if (!sum.providers.length) {
    box.innerHTML = proxyErrHtml + '<div class="gw-empty">' + (gwCfg.onlyVerified
      ? '暂无已验证模型可暴露（「仅已验证」开启时只导出真验证过的模型：聊天模型先测通、画图模型在助手里成功画一次图即记为已验证；也可关闭该开关导出全部）'
      : '暂无可暴露模型，请先在站点拉取模型并配置有效 API 密钥') + '</div>';
    return;
  }
  var q = gwModelSearchQ;
  if (gwModelViewMode === 'auto') {
    var html = (!q && sum.providers.length >= 2) ? ('<div class="gw-mdl-row" onclick="copyModelName(\'auto\', \'已复制全局智能模型 auto\')">' +
      '<div class="gw-mdl-main"><span class="gw-mdl-id">auto</span><span class="mini-pill ok">全站智能</span></div>' +
      '<span class="gw-mdl-meta">' + routes.length + ' 通道</span>' +
    '</div>') : '';
    var filteredGroups = !q ? sum.groupOrder : sum.groupOrder.filter(function (gm) {
      if (('auto/' + gm).toLowerCase().indexOf(q) >= 0) return true;
      return (sum.groups[gm] || []).some(function (c) { return String(c.stName || '').toLowerCase().indexOf(q) >= 0; });
    });
    if (!sum.groupOrder.length) {
      html += '<div class="gw-more-note">暂无 ≥2 站共有的同名模型（单站模型不加入 auto/，请切至「站点级」复制直连模型 ID）</div>';
    } else if (q && !filteredGroups.length) {
      html += '<div class="gw-empty-cta"><div>未找到匹配「' + esc(q) + '」的聚合模型</div><button type="button" class="btn btn-soft" onclick="clearGwModelSearch()">清除搜索</button></div>';
    }
    var cap = q ? Math.min(filteredGroups.length, 120) : Math.min(filteredGroups.length, 40);
    for (var i = 0; i < cap; i++) {
      var m = filteredGroups[i];
      var cands = sum.groups[m];
      var isExp = gwExpandedAutoGroup === m;
      var autoId = 'auto/' + m;
      var sortedCands = cands.slice().sort(function (a, b) {
        if (gwCfg.strategy === 'cost') return (a.costTier - b.costTier) || (a.latencyMs - b.latencyMs);
        return 0;
      });
      var chain = sortedCands.map(function (c) {
        var tLbl = typeof costTierBadgeText === 'function' ? ('[' + costTierBadgeText(c.costTier) + '] ') : '';
        return esc(tLbl + c.stName) + (c.latencyMs > 0 ? (' ' + fmtLatencyMs(c.latencyMs)) : '') + (c.verified ? ' ✓' : '');
      }).join(' → ');
      html += '<div class="gw-mdl-wrap' + (isExp ? ' open' : '') + '" data-gm="' + esc(m) + '">' +
        '<div class="gw-mdl-row" role="button" tabindex="0" aria-expanded="' + (isExp ? 'true' : 'false') + '" onclick="toggleGwAutoGroup(\'' + escJs(m) + '\')">' +
          '<div class="gw-mdl-main"><span class="gw-mdl-id">' + esc(autoId) + '</span>' + (((typeof modelKindOf === 'function' && modelKindOf(m).kind === 'image') || (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(m))) ? '<span class="mini-pill info">🎨画图</span>' : '') + '</div>' +
          '<div class="gw-mdl-right">' +
            '<span class="gw-mdl-meta">' + cands.length + ' 站</span>' +
            '<button type="button" class="gw-mini-btn" onclick="event.stopPropagation();copyModelName(\'' + escJs(autoId) + '\',\'已复制 ' + escJs(autoId) + '\')">复制</button>' +
            '<span class="gw-mdl-chev" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 6 15 12 9 18"/></svg></span>' +
          '</div>' +
        '</div>' +
        '<div class="msf-drawer"><div class="msf-drawer-inner"><div class="gw-mdl-chain">候选链：' + chain + '</div></div></div>' +
      '</div>';
    }
    if (filteredGroups.length > cap) {
      html += '<div class="gw-more-note">其余 ' + (filteredGroups.length - cap) + ' 个 auto/ 模型同样可通过 /v1/models 获取（上方搜索可快速定位）</div>';
    }
    box.innerHTML = proxyErrHtml + html;
  } else {
    var filteredProvs = !q ? sum.providers : sum.providers.filter(function (it) {
      return String(it.id || '').toLowerCase().indexOf(q) >= 0 || String(it.stName || '').toLowerCase().indexOf(q) >= 0;
    });
    var pCap = q ? Math.min(filteredProvs.length, 150) : Math.min(filteredProvs.length, 50);
    var pHtml = '';
    if (q && !filteredProvs.length) {
      pHtml = '<div class="gw-empty-cta"><div>未找到匹配「' + esc(q) + '」的站点模型</div><button type="button" class="btn btn-soft" onclick="clearGwModelSearch()">清除搜索</button></div>';
    }
    for (var pi = 0; pi < pCap; pi++) {
      var it = filteredProvs[pi];
      pHtml += '<div class="gw-mdl-row" onclick="copyModelName(\'' + escJs(it.id) + '\',\'已复制 ' + escJs(it.id) + '\')">' +
        '<div class="gw-mdl-main"><span class="gw-mdl-id">' + esc(it.id) + '</span>' + (((typeof modelKindOf === 'function' && modelKindOf(it.model).kind === 'image') || (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(it.model))) ? '<span class="mini-pill info">🎨画图</span>' : '') + '</div>' +
        '<span class="gw-mdl-meta">' + esc(it.stName) + (it.verified ? ' ✓' : '') + '</span>' +
      '</div>';
    }
    if (filteredProvs.length > pCap) {
      pHtml += '<div class="gw-more-note">共 ' + filteredProvs.length + ' 条站点级模型 ID，均已通过 /v1/models 暴露（上方搜索可快速定位）</div>';
    }
    box.innerHTML = proxyErrHtml + pHtml;
  }
}

var _gwIncLogFilter = '';
var _gwIncHeadKey = '';

function _gwLogItemKey(lg) {
  if (!lg) return '';
  return (lg.at || 0) + '|' + (lg.status || 0) + '|' + (lg.ms || 0) + '|' + (lg.requestedModel || lg.actualModel || '') + '|' + (lg.stationName || '');
}

var _gwLastActiveSig = '';
var _gwLastBreakerSig = '';
var _gwLastAnalyticsSig = '';
/* v8: 真实输出 TPS 与中转站后台口径一致：output_tokens / total_duration（不再扣减 TTFT，
   避免思考/推理模型把已生成 reasoning tokens 的等待期从分母扣掉导致 TPS 虚高 30%~55%）。 */
function calcGwLogGenMs(lg) {
  if (!lg) return 0;
  var cT = Number(lg.completionTokens || 0);
  var totalMs = Number(lg.ms || 0);
  if (cT < 1 || totalMs < 100) return 0;
  return totalMs;
}
function calcGwLogTps(lg) {
  var totalMs = calcGwLogGenMs(lg);
  if (!totalMs) return 0;
  var tps = (Number(lg.completionTokens || 0) * 1000) / totalMs;
  if (!isFinite(tps) || tps <= 0 || tps > 1000) return 0;
  return tps;
}
function calcGwCacheHitPct(promptTokens, cachedTokens) {
  var pT = Number(promptTokens || 0), cacheT = Number(cachedTokens || 0);
  if (pT <= 0 || cacheT <= 0) return 0;
  return Math.min(100, Math.round((cacheT / pT) * 100));
}
function fmtGwTps(tps) {
  if (!(tps > 0 && isFinite(tps))) return '';
  return (tps >= 100 ? Math.round(tps) : tps.toFixed(1)) + ' tok/s';
}
function fmtGwRemainSec(sec) {
  var s = Math.max(0, Math.round(Number(sec) || 0));
  if (s >= 3600) return Math.floor(s / 3600) + '小时' + Math.floor((s % 3600) / 60) + '分';
  if (s >= 60) return Math.floor(s / 60) + '分' + (s % 60) + '秒';
  return s + '秒';
}
async function unblockGwBreakerByKey(key, kind, routeKey, label) {
  if (!key || !hasNativeGateway()) return;
  try {
    var r = await callNativeGatewayAsync('gateway_unblock_route', {
      key: String(key),
      kind: String(kind || ''),
      routeKey: String(routeKey || '')
    });
    if (r && r.ok) {
      _gwLastBreakerSig = '';
      doHaptic('tick');
      tipMsg('已解封 ' + (label || '通道'));
      await refreshGwRuntimeStatusAsync(false, { logsOnly: true });
    } else {
      tipMsg('解封失败：' + String((r && (r.error || r.message)) || '未知错误'), 2800, 'warn');
    }
  } catch (eUb) {
    diagSwallow('17:unblockKey', eUb);
    tipMsg('解封调用异常', 2400, 'warn');
  }
}
async function unblockAllGwBreakers() {
  if (!hasNativeGateway()) return;
  try {
    var r = await callNativeGatewayAsync('gateway_unblock_route', { all: true });
    if (r && r.ok) {
      _gwLastBreakerSig = '';
      doHaptic('tick');
      tipMsg('已一键解封全部熔断与冷却通道（共 ' + (Number(r.cleared) || 0) + ' 项）');
      await refreshGwRuntimeStatusAsync(false, { logsOnly: true });
    } else {
      tipMsg('解封失败：' + String((r && (r.error || r.message)) || '未知错误'), 2800, 'warn');
    }
  } catch (eUbAll) {
    diagSwallow('17:unblockAll', eUbAll);
    tipMsg('全部解封异常', 2400, 'warn');
  }
}
function _gwBindBreakerBoardClick(box) {
  if (!box || box._gwBreakerClickBound) return;
  box._gwBreakerClickBound = true;
  box.addEventListener('click', function (ev) {
    var btn = ev && ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('button.gw-unblock-btn') : null;
    if (!btn) return;
    if (btn.getAttribute('data-unblock-all') === '1') {
      unblockAllGwBreakers();
      return;
    }
    var k = btn.getAttribute('data-unblock-key') || '';
    if (!k) return;
    unblockGwBreakerByKey(
      k,
      btn.getAttribute('data-unblock-kind') || '',
      btn.getAttribute('data-unblock-rk') || '',
      btn.getAttribute('data-unblock-label') || ''
    );
  });
}
function renderGwActiveRequestsBoard() {
  var box = document.getElementById('gwActiveLogsBox');
  if (!box) return;
  var list = Array.isArray(gwRuntime.activeRequests) ? gwRuntime.activeRequests : [];
  if (!list.length) {
    if (_gwLastActiveSig !== 'empty' || !box.hidden) {
      _gwLastActiveSig = 'empty';
      box.hidden = true;
      box.innerHTML = '';
    }
    return;
  }
  var sig = list.slice(0, 12).map(function (it) {
    return (it.id || 0) + '|' + (it.stage || '') + '|' + (it.stationName || '') + '|' + (it.actualModel || '') + '|' + Math.floor((Number(it.elapsedMs) || 0) / 500) + '|' + (it.ttftMs || 0);
  }).join(';');
  if (_gwLastActiveSig === sig && !box.hidden && box.innerHTML) return;
  _gwLastActiveSig = sig;
  box.hidden = false;
  var stageMap = { routing: '路由择优中', connecting: '连接上游中', streaming: '流式吐字中', aggregating: '聚合非流式中' };
  var rows = list.slice(0, 12).map(function (it) {
    var mdl = String(it.requestedModel || it.actualModel || '未知模型');
    var mdlStripped = mdl.replace(/^auto\//i, '').trim();
    var stName = String(it.stationName || '选站中');
    var stageTxt = stageMap[it.stage] || '处理中';
    var elapsedTxt = fmtLatencyMs(Number(it.elapsedMs) || 0);
    var ttftTxt = Number(it.ttftMs) > 0 ? (' · TTFT ' + fmtLatencyMs(it.ttftMs)) : '';
    var cliTxt = (it.clientName && it.clientName !== 'master') ? (' · ' + it.clientName) : '';
    var actDiff = (it.actualModel && it.actualModel !== mdl && it.actualModel !== mdlStripped) ? (' → ' + it.actualModel) : '';
    return '<div class="gw-active-row">' +
      '<div class="gw-active-main">' +
        '<div class="gw-active-mdl">' + esc(mdl + actDiff) + '</div>' +
        '<div class="gw-active-sub">' + esc(stName + ' · 已耗时 ' + elapsedTxt + ttftTxt + cliTxt) + '</div>' +
      '</div>' +
      '<span class="mini-pill info">' + esc(stageTxt) + '</span>' +
    '</div>';
  }).join('');
  box.innerHTML =
    '<div class="gw-board-head">' +
      '<div class="gw-board-title"><span class="gw-live-dot" aria-hidden="true"></span><span>实时进行中 · ' + list.length + ' 条请求</span></div>' +
      '<span class="mini-pill ok">每秒刷新</span>' +
    '</div>' + rows;
}
function renderGwBreakerBoard() {
  var box = document.getElementById('gwBreakerBoard');
  if (!box) return;
  _gwBindBreakerBoardClick(box);
  var list = Array.isArray(gwRuntime.breakers) ? gwRuntime.breakers : [];
  if (!list.length) {
    if (_gwLastBreakerSig !== 'empty' || !box.hidden) {
      _gwLastBreakerSig = 'empty';
      box.hidden = true;
      box.innerHTML = '';
    }
    return;
  }
  var sig = list.slice(0, 20).map(function (it) {
    return (it.kind || '') + '|' + (it.key || '') + '|' + Math.ceil((Number(it.remainSec) || 0) / 5) + '|' + (it.failures || 0);
  }).join(';');
  if (_gwLastBreakerSig === sig && !box.hidden && box.innerHTML) return;
  _gwLastBreakerSig = sig;
  box.hidden = false;
  var reasonMap = {
    circuit_open: '熔断保护', cooldown: '失败冷却', station_cooldown: '整站冷却',
    key_cooldown: '单 Key 冷却', model_gone: '模型不可用', net: '网络异常',
    timeout: '首字超时', 'ttft-timeout': '首字超时', 'empty-sse': '空流异常'
  };
  var rows = list.slice(0, 20).map(function (it) {
    var rLabel = reasonMap[it.reason] || String(it.reason || '冷却中');
    var remTxt = fmtGwRemainSec(it.remainSec);
    var failTxt = Number(it.failures) > 1 ? (' · 连续失败 ' + it.failures + ' 次') : '';
    var itemLabel = (it.stationName || '站点') + (it.model ? (' · ' + it.model) : '');
    return '<div class="gw-breaker-row">' +
      '<div class="gw-breaker-main">' +
        '<div class="gw-breaker-st">' + esc(itemLabel) + '</div>' +
        '<div class="gw-breaker-sub">' + esc(rLabel + ' · 剩余 ' + remTxt + failTxt) + '</div>' +
      '</div>' +
      '<button type="button" class="gw-unblock-btn" data-unblock-key="' + esc(it.key || '') + '" data-unblock-kind="' + esc(it.kind || '') + '" data-unblock-rk="' + esc(it.routeKey || '') + '" data-unblock-label="' + esc(itemLabel) + '" aria-label="立即解封 ' + esc(itemLabel) + '">解封</button>' +
    '</div>';
  }).join('');
  box.innerHTML =
    '<div class="gw-board-head">' +
      '<div class="gw-board-title"><span>熔断与冷却明细（' + list.length + ' 项）</span></div>' +
      '<button type="button" class="gw-unblock-btn" data-unblock-all="1" aria-label="一键解封全部熔断和冷却通道">全部解封</button>' +
    '</div>' + rows;
}
function buildGwLogRowHtml(lg, idx) {
  var ok = lg.status >= 200 && lg.status < 300;
  var tags = '';
  if (lg.translated) tags += '<span class="mini-pill info">跨协议</span>';
  if (lg.failoverUsed) tags += '<span class="mini-pill warn">自动切站</span>';
  if (lg.affinityHit) tags += '<span class="mini-pill ok">缓存亲和</span>';
  if (lg.stream) tags += '<span class="mini-pill">流式</span>';
  if (lg.policyUsed) tags += '<span class="mini-pill">' + esc(lg.policyUsed) + '</span>';
  if (lg.clientName && lg.clientName !== 'master') tags += '<span class="mini-pill info">' + esc(lg.clientName) + '</span>';
  var tpsVal = ok ? calcGwLogTps(lg) : 0;
  var tpsStr = fmtGwTps(tpsVal);
  if (tpsStr) tags += '<span class="mini-pill ok">' + esc(tpsStr) + '</span>';
  var detailParts = [fmtTime(lg.at), lg.attempts || lg.stationName || ''];
  if (Number(lg.ttftMs) > 0) detailParts.push('TTFT ' + fmtLatencyMs(lg.ttftMs));
  detailParts.push('总 ' + fmtLatencyMs(lg.ms || 0));
  var usageHtml = '';
  if (Number(lg.totalTokens) > 0) {
    var pT = Number(lg.promptTokens || 0), cT = Number(lg.completionTokens || 0), cacheT = Number(lg.cachedTokens || 0);
    var pStr = typeof _gwFmtTokensCompact === 'function' ? _gwFmtTokensCompact(pT) : String(pT);
    var cStr = typeof _gwFmtTokensCompact === 'function' ? _gwFmtTokensCompact(cT) : String(cT);
    var cachePct = calcGwCacheHitPct(pT, cacheT);
    var cacheTag = cacheT > 0 ? (' 缓' + (typeof _gwFmtTokensCompact === 'function' ? _gwFmtTokensCompact(cacheT) : String(cacheT)) + (cachePct > 0 ? ('/' + cachePct + '%') : '')) : '';
    usageHtml = ' <span class="gw-log-usage">· ' + esc(pStr + '/' + cStr + ' tok' + cacheTag) + '</span>';
  }
  var errLine = (!ok && lg.errorSummary) ? ('<div class="gw-log-err">原因：' + esc(lg.errorSummary) + '</div>') : '';
  var _foTrim = String(lg.failoverReason || '').trim();
  var _attTrim = String(lg.attempts || '').trim();
  var foLine = (_foTrim && _foTrim !== _attTrim && (_foTrim.indexOf('->') >= 0 || lg.failoverUsed)) ? ('<div class="gw-rule-meta">回退链：' + esc(_foTrim) + '</div>') : '';
  var _logMdlRaw = String(lg.requestedModel || lg.actualModel || '');
  return '<div class="gw-log-row clickable" role="button" tabindex="0" onclick="openGwLogDetail(' + idx + ')" aria-label="查看 ' + esc(_logMdlRaw) + ' 诊断详情">' +
    '<div class="gw-log-top">' +
      '<span class="gw-log-mdl">' + esc(_logMdlRaw) + '</span>' +
      '<span class="gw-log-top-r"><span class="mini-pill ' + (ok ? 'ok' : 'err') + '">' + (lg.status || 'ERR') + '</span><span class="gw-log-chev" aria-hidden="true">›</span></span>' +
    '</div>' +
    '<div class="gw-log-sub">' +
      '<span>' + esc(detailParts.filter(Boolean).join(' · ')) + usageHtml + '</span>' +
      '<span class="gw-log-tags">' + tags + '</span>' +
    '</div>' + errLine + foLine +
  '</div>';
}

function renderGatewayLogs() {
  renderGwActiveRequestsBoard();
  renderGwBreakerBoard();
  var statEl = document.getElementById('gwStatSummary');
  var _allLogsCnt = Array.isArray(gwRuntime.logs) ? gwRuntime.logs.length : 0;
  var _actCnt = Array.isArray(gwRuntime.activeRequests) ? gwRuntime.activeRequests.length : 0;
  var _brkCnt = Array.isArray(gwRuntime.breakers) ? gwRuntime.breakers.length : (gwRuntime.breakerOpenCount || 0);
  if (statEl) {
    var _logPrefix = (_allLogsCnt !== gwRuntime.totalRequests && _allLogsCnt > 0) ? ('日志 ' + _allLogsCnt + ' 条 · ') : '';
    statEl.textContent = _logPrefix + gwRuntime.totalRequests + ' 请求 · ' + gwRuntime.okRequests + ' 成功' +
      (_actCnt ? (' · ' + _actCnt + ' 进行中') : '') +
      (gwRuntime.recentRpm ? (' · ' + gwRuntime.recentRpm + ' RPM') : '') +
      (gwRuntime.failoverCount ? (' · ' + gwRuntime.failoverCount + ' 切站') : '') +
      (gwRuntime.translatedCount ? (' · ' + gwRuntime.translatedCount + ' 互译') : '') +
      (_brkCnt ? (' · ' + _brkCnt + ' 熔断/冷却') : '') +
      (gwRuntime.learnedCount ? (' · ' + gwRuntime.learnedCount + ' 端点缓存') : '');
  }
  var box = document.getElementById('gwLogsList');
  if (!box) return;
  var allLogs = gwRuntime.logs || [];
  var lf = (typeof gwLogFilter === 'string' && gwLogFilter) ? gwLogFilter : 'all';
  var logs = lf === 'all' ? allLogs : allLogs.filter(function (item) {
    var isOk = item.status >= 200 && item.status < 300;
    if (lf === 'ok') return isOk;
    if (lf === 'failover') return !!item.failoverUsed;
    if (lf === 'err') return !isOk;
    return true;
  });
  var sig = lf + '|' + allLogs.length + '|' + logs.length + '|' + (logs.length ? ((logs[0].at || 0) + '|' + (logs[0].status || 0) + '|' + (logs[0].ttftMs || 0) + '|' + (logs[0].totalTokens || 0) + '|' + (logs[0].attempts || '') + '|' + (logs[0].errorSummary || '')) : 'empty');
  if (_gwLastLogSig === sig && box.innerHTML) return;
  _gwLastLogSig = sig;
  if (!logs.length) {
    _gwIncLogFilter = lf;
    _gwIncHeadKey = '';
    window._gwRenderedLogsRef = [];
    box.innerHTML = allLogs.length
      ? '<div class="gw-empty">当前筛选条件下暂无匹配记录</div>'
      : '<div class="gw-empty-cta"><div>暂无转发记录 · 开启网关后即可实时记录</div><button type="button" class="btn btn-soft" onclick="gwJumpAndSelfTest()">发起一次连通测试</button></div>';
    return;
  }
  var cap = Math.min(logs.length, 120);
  var newHeadKey = _gwLogItemKey(logs[0]);
  if (_gwIncLogFilter === lf && _gwIncHeadKey && box.firstElementChild && box.firstElementChild.classList.contains('gw-log-row') && Array.isArray(window._gwRenderedLogsRef) && window._gwRenderedLogsRef.length < 480) {
    var deltaCnt = -1;
    for (var di = 0; di < Math.min(cap, 24); di++) {
      if (_gwLogItemKey(logs[di]) === _gwIncHeadKey) { deltaCnt = di; break; }
    }
    if (deltaCnt > 0) {
      var deltaHtml = '';
      for (var dj = 0; dj < deltaCnt; dj++) {
        var lgD = logs[dj];
        var dIdx = window._gwRenderedLogsRef.length;
        window._gwRenderedLogsRef.push(lgD);
        deltaHtml += buildGwLogRowHtml(lgD, dIdx);
      }
      box.insertAdjacentHTML('afterbegin', deltaHtml);
      while (box.children.length > cap && box.lastElementChild) {
        box.removeChild(box.lastElementChild);
      }
      _gwIncHeadKey = newHeadKey;
      return;
    }
  }
  window._gwRenderedLogsRef = [];
  var html = '';
  for (var i = 0; i < cap; i++) {
    var lg = logs[i];
    var _lgIdx = window._gwRenderedLogsRef.length;
    window._gwRenderedLogsRef.push(lg);
    html += buildGwLogRowHtml(lg, _lgIdx);
  }
  _gwIncLogFilter = lf;
  _gwIncHeadKey = newHeadKey;
  box.innerHTML = html;
}

function renderGatewaySheetBody() {
  var cbEn = document.getElementById('gwOptEnabled');
  if (cbEn) cbEn.checked = !!gwRuntime.running || (!hasNativeGateway() && !!gwCfg.enabled);
  var cbLan = document.getElementById('gwOptLan');
  if (cbLan) cbLan.checked = !!gwCfg.allowLan;
  var cbTls = document.getElementById('gwOptLanTls');
  if (cbTls) cbTls.checked = !!gwCfg.lanTls;
  var tlsRow = document.getElementById('gwLanTlsRow');
  if (tlsRow) tlsRow.style.display = (gwCfg.allowLan || gwCfg.lanTls) ? '' : 'none';
  var fpEl = document.getElementById('gwTlsFingerprint');
  if (fpEl) {
    fpEl.style.display = gwCfg.lanTls ? '' : 'none';
    fpEl.textContent = gwCfg.tlsFingerprint ? ('证书指纹 (SHA-256)：' + gwCfg.tlsFingerprint) : '证书指纹：开启并启动网关后显示';
  }
  var inpPort = document.getElementById('gwOptPort');
  if (inpPort && document.activeElement !== inpPort) inpPort.value = String(gwCfg.port);
  var locEl = document.getElementById('gwLocalUrlPreview');
  if (locEl) locEl.textContent = gwLocalBaseUrl();
  var lanRow = document.getElementById('gwLanUrlRow');
  var lanEl = document.getElementById('gwLanUrlPreview');
  if (lanRow) lanRow.style.display = gwCfg.allowLan ? '' : 'none';
  if (lanEl) lanEl.textContent = gwLanBaseUrl() || '未检测到 Wi-Fi 局域网 IP';
  var keyEl = document.getElementById('gwKeyDisplay');
  if (keyEl) keyEl.textContent = gwKeyRevealed ? gwCfg.apiKey : maskGwKey(gwCfg.apiKey);
  var visBtn = document.getElementById('gwKeyVisBtn');
  if (visBtn) visBtn.textContent = gwKeyRevealed ? '隐藏' : '显示';

  var hints = {
    smart: '按健康度与历史延迟自动择优，优先命中低延迟畅通节点',
    cost: '优先消耗公益/签到/本地免费额度，遇 402 耗尽或 429 限流自动切至套餐与付费主力站',
    order: '严格按站点列表先后顺序依次尝试，适合固定主备顺序',
    rotate: '在健康候选站之间轮询分发，均衡并发与限流压力'
  };
  var hEl = document.getElementById('gwStrategyHint');
  if (hEl) hEl.textContent = hints[gwCfg.strategy] || hints.smart;
  var stSeg = document.getElementById('gwStrategySeg');
  Array.prototype.forEach.call(document.querySelectorAll('#gwStrategySeg .gw-seg-btn'), function (b) {
    b.classList.toggle('on', b.getAttribute('data-st') === gwCfg.strategy); b.setAttribute('aria-pressed', b.getAttribute('data-st') === gwCfg.strategy ? 'true' : 'false');
  });
  if (stSeg && typeof syncPillThumb === 'function') syncPillThumb(stSeg, isGatewayViewActive());
  var cbCp = document.getElementById('gwOptCrossProto');
  if (cbCp) cbCp.checked = !!gwCfg.crossProtocol;
  var cbOk = document.getElementById('gwOptOnlyOk');
  if (cbOk) cbOk.checked = !!gwCfg.onlyVerified;
  var cbAf = document.getElementById('gwOptAffinity');
  if (cbAf) cbAf.checked = !!gwCfg.affinity;
  var cbAc = document.getElementById('gwOptAutoCont');
  if (cbAc) cbAc.checked = !!gwCfg.autoContinue;
  var selHp = document.getElementById('gwOptHeaderProfile');
  if (selHp && document.activeElement !== selHp) selHp.value = gwCfg.clientHeaderProfile || 'auto';
  var selTg = document.getElementById('gwOptTurnGuard');
  if (selTg && document.activeElement !== selTg) {
    selTg.value = (gwCfg.turnLimitGuard === false) ? 'off' : String(gwCfg.turnFoldThreshold === 50 ? 50 : (gwCfg.turnFoldThreshold === 0 ? 0 : 80));
  }
  var setToInp = function (id, val) {
    var el = document.getElementById(id);
    if (el && document.activeElement !== el) el.value = String(Number(val) || 0);
  };
  setToInp('gwOptToConnect', gwCfg.connectTimeoutSec);
  setToInp('gwOptToFirst', gwCfg.firstByteTimeoutSec);
  setToInp('gwOptToIdle', gwCfg.idleTimeoutSec);
  setToInp('gwOptToBody', gwCfg.bodyTimeoutSec);
  var mvSeg2 = document.getElementById('gwModelViewSeg');
  Array.prototype.forEach.call(document.querySelectorAll('#gwModelViewSeg .gw-tab-btn'), function (b) {
    b.classList.toggle('on', b.getAttribute('data-mv') === gwModelViewMode);
  });
  if (mvSeg2 && typeof syncPillThumb === 'function') syncPillThumb(mvSeg2, false);
  try { renderGatewayModelsPreview(); } catch (eGw1) { if (typeof diagSwallow === 'function') diagSwallow('17:renderGatewaySheetBody:models', eGw1); }
  try { renderGwModelPolicies(); } catch (eGw2) { if (typeof diagSwallow === 'function') diagSwallow('17:renderGatewaySheetBody:policies', eGw2); }
  try { renderGwModelAliases(); } catch (eGw2b) { if (typeof diagSwallow === 'function') diagSwallow('17:renderGatewaySheetBody:aliases', eGw2b); }
  try { renderGwClients(); } catch (eGw3) { if (typeof diagSwallow === 'function') diagSwallow('17:renderGatewaySheetBody:clients', eGw3); }
  try { renderGatewayLogs(); } catch (eGw4) { if (typeof diagSwallow === 'function') diagSwallow('17:renderGatewaySheetBody:logs', eGw4); }
  try { if (typeof renderGatewayHealthBanner === 'function') renderGatewayHealthBanner(); } catch (eGw5) { if (typeof diagSwallow === 'function') diagSwallow('17:renderGatewaySheetBody:banner', eGw5); }
  try { if (typeof renderGatewayAnalytics === 'function') renderGatewayAnalytics(); } catch (eGw6) { if (typeof diagSwallow === 'function') diagSwallow('17:renderGatewaySheetBody:analytics', eGw6); }
  try { if (typeof syncGwHeadAndDockBadges === 'function') syncGwHeadAndDockBadges(); } catch (eGw7) { if (typeof diagSwallow === 'function') diagSwallow('17:renderGatewaySheetBody:badges', eGw7); }
  try { if (typeof syncOverviewAlertBellInPlace === 'function') syncOverviewAlertBellInPlace(); } catch (eGw8) { if (typeof diagSwallow === 'function') diagSwallow('17:renderGatewaySheetBody:bell', eGw8); }
}

function goFixWarnStationsFromGateway() {
  closeGatewaySheet();
  if (typeof switchTab === 'function') switchTab('stations');
  setTimeout(function () {
    if (typeof setFilter === 'function') setFilter('warn');
  }, 160);
}

function renderGatewayHealthBanner() {
  var box = document.getElementById('gwHealthAlertBanner');
  if (!box) return;
  var al = getGwRecentAlertSummary();
  var warnStCnt = Array.isArray(stations) ? stations.filter(function (st) {
    return typeof stationIsWarn === 'function' ? stationIsWarn(st) : false;
  }).length : 0;
  var totalSt = Array.isArray(stations) ? stations.length : 0;
  var routes = buildGatewayRoutesPayload();
  var sum = summarizeGwRouteGroups(routes);
  var autoDegraded = totalSt >= 2 && warnStCnt >= 2 && sum.groupOrder.length <= 2;
  if (!al && !autoDegraded) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  var title = al && al.top
    ? ('近期转发异常：' + al.top.stName + ' · HTTP ' + (al.top.status || 'ERR') + '（' + al.top.count + ' 次）')
    : (al ? (al.breakerCount + ' 条路由熔断冷却中') : ('auto/ 可用通道偏少（' + warnStCnt + '/' + totalSt + ' 家站点异常）'));
  var detail = '';
  if (al && al.top) {
    detail = (al.top.model ? ('模型 ' + al.top.model + ' · ') : '') + (al.top.err || '上游返回错误，已自动短时降权并在遇到预生成 500/502/503 时切往健康备站');
    if (warnStCnt > 0) detail += '；全站另有 ' + warnStCnt + ' 家站点异常影响 auto/ 池';
  } else {
    detail = '大量站点处于 401/403/掉线状态会导致 auto/ 聚合模型减少，建议先修复异常站点或重置冷却。';
  }
  var topMdl = (al && al.top && al.top.model) ? al.top.model : '';
  box.style.display = '';
  box.innerHTML =
    '<div class="gw-ha-top">' +
      '<span class="gw-ha-ico" aria-hidden="true">⚠</span>' +
      '<div class="gw-ha-main">' +
        '<div class="gw-ha-title">' + esc(title) + '</div>' +
        '<div class="gw-ha-sub">' + esc(detail) + '</div>' +
      '</div>' +
    '</div>' +
    '<div class="gw-ha-ops">' +
      (topMdl ? ('<button type="button" class="gw-mini-btn on" onclick="jumpGwInspectModel(\'' + escJs(topMdl) + '\')">排查此模型路由</button>') : '') +
      '<button type="button" class="gw-mini-btn" onclick="clearGwRuntimeLogs()">重置冷却与协议缓存</button>' +
      (warnStCnt > 0 ? ('<button type="button" class="gw-mini-btn" onclick="goFixWarnStationsFromGateway()">处理 ' + warnStCnt + ' 家异常站</button>') : '') +
    '</div>';
}

/* ---------- 4.2.0-02 模型独立策略管理 ---------- */
var GW_POLICY_LABELS = {
  smart: '智能择优', priority: '指定优先级', cost: '成本优先（无价不免）',
  latency: '低延迟优先', stability: '稳定性优先', expiry: '近期到期优先',
  order: '固定顺序', rotate: '轮询均衡'
};
function gwMatchModelPolicy(modelName) {
  ensureGwInit();
  var list = Array.isArray(gwCfg.modelPolicies) ? gwCfg.modelPolicies : [];
  var raw = String(modelName || '').trim().replace(/^auto\//i, '');
  var inner = raw.indexOf('/') >= 0 ? raw.slice(raw.indexOf('/') + 1).trim() : raw;
  var low = inner.toLowerCase(), rawLow = raw.toLowerCase();
  var bestExact = null, bestWild = null, bestLen = -1;
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    if (!p || !p.modelPattern) continue;
    var pat = String(p.modelPattern).trim().toLowerCase();
    if (!pat) continue;
    if (pat.endsWith('*')) {
      var pre = pat.slice(0, -1);
      if (low.indexOf(pre) === 0 || rawLow.indexOf(pre) === 0) {
        if (pre.length > bestLen) { bestLen = pre.length; bestWild = p; }
      }
    } else if (pat === low || pat === rawLow) {
      bestExact = p; break;
    }
  }
  return bestExact || bestWild || null;
}
function renderGwModelPolicies() {
  var box = document.getElementById('gwPolicyList');
  if (!box) return;
  var list = Array.isArray(gwCfg.modelPolicies) ? gwCfg.modelPolicies : [];
  if (!list.length) {
    box.innerHTML = '<div class="gw-rule-meta">未配置独立策略，当前全部模型沿用全局策略（' + esc(GW_POLICY_LABELS[gwCfg.strategy] || gwCfg.strategy) + '）。</div>';
    return;
  }
  box.innerHTML = list.map(function (p, idx) {
    var prefTxt = (p.preferredRoutes && p.preferredRoutes.length) ? (' · 优先站点：' + p.preferredRoutes.join(' → ')) : '';
    return '<div class="gw-rule-row">' +
      '<div class="gw-rule-head"><span class="gw-rule-title">' + esc(p.modelPattern) + '</span>' +
      '<button type="button" class="gw-text-btn warn" onclick="removeGwModelPolicy(' + idx + ')">删除</button></div>' +
      '<div class="gw-rule-meta">策略：' + esc(GW_POLICY_LABELS[p.strategy] || p.strategy) + esc(prefTxt) + '</div>' +
    '</div>';
  }).join('');
}
function addGwModelPolicy() {
  ensureGwInit();
  var patEl = document.getElementById('gwPolPattern');
  var stEl = document.getElementById('gwPolStrategy');
  var prefEl = document.getElementById('gwPolPreferred');
  var pat = patEl ? patEl.value.trim() : '';
  if (!pat) { tipMsg('请填写模型名或前缀通配（如 claude-*）'); return; }
  var strat = stEl ? stEl.value : 'smart';
  var prefs = prefEl ? prefEl.value.split(/[,，\s]+/).map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 16) : [];
  gwCfg.modelPolicies = (Array.isArray(gwCfg.modelPolicies) ? gwCfg.modelPolicies : []).filter(function (x) {
    return !x || String(x.modelPattern).toLowerCase() !== pat.toLowerCase();
  });
  gwCfg.modelPolicies.push({ modelPattern: pat.slice(0, 128), strategy: strat, preferredRoutes: prefs });
  if (patEl) patEl.value = '';
  if (prefEl) prefEl.value = '';
  saveGwCfg();
  renderGwModelPolicies();
  if (gwRuntime.running) syncGatewayRoutesNow();
  tipMsg('已保存模型独立策略：' + pat);
}
function removeGwModelPolicy(idx) {
  ensureGwInit();
  if (!Array.isArray(gwCfg.modelPolicies)) return;
  gwCfg.modelPolicies.splice(idx, 1);
  saveGwCfg();
  renderGwModelPolicies();
  if (gwRuntime.running) syncGatewayRoutesNow();
  tipMsg('已删除模型策略');
}

/* ---------- 虚拟模型别名 / 场景预设管理 ---------- */
function renderGwModelAliases() {
  var box = document.getElementById('gwAliasList');
  if (!box) return;
  var list = Array.isArray(gwCfg.modelAliases) ? gwCfg.modelAliases : [];
  if (!list.length) {
    box.innerHTML = '<div class="gw-rule-meta">未配置虚拟模型别名（例如把 dsh-main 映射到 auto/claude-sonnet-4-6，客户端一次配置长期稳定）。</div>';
    return;
  }
  box.innerHTML = list.map(function (a, idx) {
    var stTxt = a.strategy ? (' · ' + (GW_POLICY_LABELS[a.strategy] || a.strategy)) : '';
    var prefTxt = (a.preferredRoutes && a.preferredRoutes.length) ? (' · 优先：' + a.preferredRoutes.join(' → ')) : '';
    var protoTxt = a.preferSameProtocol !== false ? ' · 同协议优先' : '';
    return '<div class="gw-rule-row">' +
      '<div class="gw-rule-head"><span class="gw-rule-title">' + esc(a.alias) + ' → ' + esc(a.targetModel) + '</span>' +
      '<button type="button" class="gw-text-btn warn" onclick="removeGwModelAlias(' + idx + ')">删除</button></div>' +
      '<div class="gw-rule-meta">虚拟模型' + esc(stTxt + prefTxt + protoTxt) + '</div>' +
    '</div>';
  }).join('');
}
function addGwModelAlias() {
  ensureGwInit();
  var aEl = document.getElementById('gwAliasName');
  var tEl = document.getElementById('gwAliasTarget');
  var sEl = document.getElementById('gwAliasStrategy');
  var pEl = document.getElementById('gwAliasPreferred');
  var spEl = document.getElementById('gwAliasSameProto');
  var alias = aEl ? aEl.value.trim() : '';
  var target = tEl ? tEl.value.trim() : '';
  if (!alias || !target) { tipMsg('请填写虚拟模型别名与目标模型'); return; }
  if (alias.toLowerCase() === 'auto') { tipMsg('auto 为系统保留名，请使用其他别名如 dsh-main'); return; }
  var strat = sEl ? sEl.value : '';
  var prefs = pEl ? pEl.value.split(/[,，\s]+/).map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 16) : [];
  var sameProto = spEl ? !!spEl.checked : true;
  gwCfg.modelAliases = (Array.isArray(gwCfg.modelAliases) ? gwCfg.modelAliases : []).filter(function (x) {
    return !x || String(x.alias).toLowerCase() !== alias.toLowerCase();
  });
  gwCfg.modelAliases.push({ alias: alias.slice(0, 64), targetModel: target.slice(0, 128), strategy: strat, preferredRoutes: prefs, preferSameProtocol: sameProto });
  if (aEl) aEl.value = '';
  if (tEl) tEl.value = '';
  if (pEl) pEl.value = '';
  saveGwCfg();
  renderGwModelAliases();
  if (gwRuntime.running) syncGatewayRoutesNow();
  tipMsg('已保存虚拟模型别名：' + alias + ' → ' + target);
}
function removeGwModelAlias(idx) {
  ensureGwInit();
  if (!Array.isArray(gwCfg.modelAliases)) return;
  gwCfg.modelAliases.splice(idx, 1);
  saveGwCfg();
  renderGwModelAliases();
  if (gwRuntime.running) syncGatewayRoutesNow();
  tipMsg('已删除虚拟模型别名');
}

/* ---------- 转发日志诊断详情弹窗 ---------- */
var _gwActiveLogDet = null;
function openGwLogDetail(idx) {
  var list = Array.isArray(window._gwRenderedLogsRef) ? window._gwRenderedLogsRef : [];
  var lg = list[idx];
  if (!lg) return;
  _gwActiveLogDet = lg;
  var titleEl = document.getElementById('gwLogDetTitle');
  var subEl = document.getElementById('gwLogDetSub');
  var bodyEl = document.getElementById('gwLogDetBody');
  var reqMdl = String(lg.requestedModel || lg.actualModel || '未知模型');
  var actMdl = String(lg.actualModel || reqMdl);
  var ok = lg.status >= 200 && lg.status < 300;
  var pT = Number(lg.promptTokens || 0), cT = Number(lg.completionTokens || 0), cacheT = Number(lg.cachedTokens || 0);
  var _hitSt = typeof _gwFindStationForLog === 'function' ? _gwFindStationForLog(lg) : null;
  var _stOfficialTxt = typeof _gwFormatStationOfficialTodayCost === 'function' ? _gwFormatStationOfficialTodayCost(_hitSt) : '以站点官网实际扣费为准';
  var routeMode = lg.routeMode || (lg.translated ? ('跨协议 ' + lg.translated) : '同协议直通');
  var finReason = lg.finishReason || (ok ? 'stop' : 'error');
  if (titleEl) titleEl.textContent = reqMdl + ' · HTTP ' + (lg.status || 'ERR');
  if (subEl) subEl.textContent = fmtTime(lg.at) + ' · ' + (lg.path || '/v1/chat/completions') + (lg.clientName ? (' · ' + lg.clientName) : '');
  if (bodyEl) {
    var cells = [
      ['命中站点', (lg.stationName || '—') + (actMdl !== reqMdl ? (' → ' + actMdl) : '')],
      ['转发路径', routeMode + (lg.stream ? ' · 流式' : ' · 非流式')],
      ['首字 / 总耗时', (Number(lg.ttftMs) > 0 ? fmtLatencyMs(lg.ttftMs) : '—') + ' / ' + fmtLatencyMs(lg.ms || 0)],
      ['生效策略 / 终局', (lg.policyUsed || gwCfg.strategy || 'smart') + ' · ' + finReason],
      ['Token（入 / 缓存 / 出）', pT + ' / ' + cacheT + ' / ' + cT],
      ['输出 TPS / 缓存命中', (fmtGwTps(calcGwLogTps(lg)) || '—') + ' / ' + (cacheT > 0 ? (calcGwCacheHitPct(pT, cacheT) + '%') : '—')],
      ['命中站官网今日实扣', _stOfficialTxt]
    ];
    var h = '<div class="gw-det-grid">' + cells.map(function (kv) {
      return '<div class="gw-det-cell"><div class="gw-det-k">' + esc(kv[0]) + '</div><div class="gw-det-v">' + esc(kv[1]) + '</div></div>';
    }).join('') + '</div>';
    if (lg.attempts) h += '<div class="gw-det-box"><b>尝试链：</b>' + esc(lg.attempts) + '</div>';
    if (lg.failoverReason) h += '<div class="gw-det-box"><b>回退原因：</b>' + esc(lg.failoverReason) + '</div>';
    if (lg.errorSummary) h += '<div class="gw-det-box err"><b>脱敏报错摘要：</b>' + esc(lg.errorSummary) + '</div>';
    bodyEl.innerHTML = h;
  }
  var modal = document.getElementById('gwLogDetailModal');
  if (modal) {
    modal.classList.add('open');
    if (typeof layerPush === 'function') layerPush('gwLogDetail');
  }
}
function closeGwLogDetail() {
  var modal = document.getElementById('gwLogDetailModal');
  if (modal) modal.classList.remove('open');
  if (typeof layerPop === 'function') layerPop('gwLogDetail');
}
function inspectFromGwLogDetail() {
  var mdl = _gwActiveLogDet ? String(_gwActiveLogDet.requestedModel || _gwActiveLogDet.actualModel || '') : '';
  closeGwLogDetail();
  if (mdl) jumpGwInspectModel(mdl);
}
function copyGwLogDetail() {
  if (!_gwActiveLogDet) return;
  var lg = _gwActiveLogDet;
  var _hitStC = typeof _gwFindStationForLog === 'function' ? _gwFindStationForLog(lg) : null;
  var _offTxtC = typeof _gwFormatStationOfficialTodayCost === 'function' ? _gwFormatStationOfficialTodayCost(_hitStC) : '以官网实际扣费为准';
  var lines = [
    '[镜站网关诊断]',
    '时间: ' + fmtTime(lg.at),
    '路径: ' + (lg.path || ''),
    '请求模型: ' + (lg.requestedModel || '') + ' -> 实际模型: ' + (lg.actualModel || ''),
    '站点: ' + (lg.stationName || '') + ' | 状态: ' + (lg.status || 'ERR') + ' | 终局: ' + (lg.finishReason || ''),
    '转发方式: ' + (lg.routeMode || (lg.translated ? ('跨协议 ' + lg.translated) : '同协议直通')) + (lg.stream ? ' (SSE)' : ' (JSON)'),
    '耗时: TTFT ' + (lg.ttftMs || 0) + 'ms / 总 ' + (lg.ms || 0) + 'ms',
    'Token: prompt=' + (lg.promptTokens || 0) + ', cached=' + (lg.cachedTokens || 0) + ', completion=' + (lg.completionTokens || 0) + ', 官网今日实扣=' + _offTxtC,
    lg.attempts ? ('尝试链: ' + lg.attempts) : '',
    lg.failoverReason ? ('回退原因: ' + lg.failoverReason) : '',
    lg.errorSummary ? ('报错摘要: ' + lg.errorSummary) : ''
  ].filter(Boolean).join('\n');
  copyTextWithTip(lines, '已复制脱敏诊断报告');
}

/* ---------- 4.2.0-03 客户端独立密钥、权限与预算管理 ---------- */
function genGwClientKey() {
  var chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  var arr = new Uint8Array(28);
  var _cry = (typeof window !== 'undefined' && window.crypto) || (typeof globalThis !== 'undefined' && globalThis.crypto) || null;
  if (_cry && typeof _cry.getRandomValues === 'function') _cry.getRandomValues(arr);
  else throw new Error('crypto.getRandomValues unavailable: refused weak client key generation');
  var s = 'sk-jzc-';
  for (var j = 0; j < arr.length; j++) s += chars[arr[j] % chars.length];
  return s;
}
function renderGwClients() {
  var box = document.getElementById('gwClientList');
  if (!box) return;
  var list = Array.isArray(gwCfg.clients) ? gwCfg.clients : [];
  var usage = (gwRuntime && gwRuntime.clientUsage) || {};
  if (!list.length) {
    box.innerHTML = '<div class="gw-rule-meta">暂无独立客户端密钥；可签发可撤销、限模型、限预算的子密钥给不同工具使用。</div>';
    return;
  }
  box.innerHTML = list.map(function (c, idx) {
    var u = usage[c.id] || {};
    var usedReq = Number(u.requests) || 0, usedTok = Number(u.tokens) || 0;
    var resReq = Number(u.reservedRequests) || 0;
    var scopeTxt = (c.allowedModels && c.allowedModels.length) ? c.allowedModels.join(', ') : '全部已暴露模型';
    var budgetTxt = '请求 ' + usedReq + (c.budgetRequests ? ('/' + c.budgetRequests) : '（不限）') +
      (resReq ? ('，在途 ' + resReq) : '') +
      ' · Token ' + usedTok + (c.budgetTokens ? ('/' + c.budgetTokens) : '（不限）');
    return '<div class="gw-rule-row">' +
      '<div class="gw-rule-head">' +
        '<span class="gw-rule-title">' + esc(c.name || c.id) + (c.revoked ? ' · 已撤销' : '') + '</span>' +
        '<span class="mini-pill ' + (c.revoked ? 'err' : 'ok') + '">' + (c.revoked ? '已撤销' : '启用中') + '</span>' +
      '</div>' +
      '<div class="gw-rule-meta">密钥：' + esc(maskGwKey(c.apiKey || '')) + '\n模型范围：' + esc(scopeTxt) + '\n用量：' + esc(budgetTxt) + '</div>' +
      '<div class="perf-ops">' +
        '<button type="button" class="btn btn-ghost" onclick="copyGwClientKey(' + idx + ')">复制密钥</button>' +
        '<button type="button" class="btn btn-ghost" onclick="toggleRevokeGwClient(' + idx + ')">' + (c.revoked ? '恢复启用' : '立即撤销') + '</button>' +
        '<button type="button" class="btn btn-ghost" onclick="deleteGwClient(' + idx + ')">删除</button>' +
      '</div>' +
    '</div>';
  }).join('');
}
function addGwClient() {
  ensureGwInit();
  if (typeof isAppLockedNow === 'function' && isAppLockedNow()) { tipMsg('请先解锁后再签发密钥'); return; }
  gwCfg.clients = Array.isArray(gwCfg.clients) ? gwCfg.clients : [];
  if (gwCfg.clients.length >= 64) { tipMsg('最多支持 64 个独立客户端密钥'); return; }
  var nameEl = document.getElementById('gwCliName');
  var modEl = document.getElementById('gwCliModels');
  var reqEl = document.getElementById('gwCliBudgetReq');
  var tokEl = document.getElementById('gwCliBudgetTok');
  var name = nameEl ? nameEl.value.trim() : '';
  if (!name) { tipMsg('请填写客户端名称（如 Cursor / Claude Code）'); return; }
  var allowed = modEl ? modEl.value.split(/[,，\n]+/).map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 64) : [];
  var bReq = reqEl ? Math.max(0, parseInt(reqEl.value, 10) || 0) : 0;
  var bTok = tokEl ? Math.max(0, parseInt(tokEl.value, 10) || 0) : 0;
  var cid = 'cli_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 46656).toString(36);
  gwCfg.clients.push({
    id: cid, name: name.slice(0, 64), apiKey: genGwClientKey(), revoked: false,
    allowedModels: allowed, budgetRequests: bReq, budgetTokens: bTok, reserveTokensPerReq: 1000
  });
  if (nameEl) nameEl.value = '';
  if (modEl) modEl.value = '';
  if (reqEl) reqEl.value = '';
  if (tokEl) tokEl.value = '';
  if (!saveGwCfg()) { tipMsg('密钥加密保存失败，请重试', 3200, 'warn'); return; }
  renderGwClients();
  if (gwRuntime.running) syncGatewayRoutesNow();
  tipMsg('已签发客户端密钥「' + name + '」（密文存放于加密凭据库）');
}
async function copyGwClientKey(idx) {
  ensureGwInit();
  var c = Array.isArray(gwCfg.clients) ? gwCfg.clients[idx] : null;
  if (!c || !c.apiKey) { tipMsg('未读取到客户端密钥，请先解锁'); return; }
  if (typeof guardSensitiveAction === 'function') {
    var ok = await guardSensitiveAction('复制客户端网关密钥');
    if (!ok) return;
  }
  copyTextWithTip(c.apiKey, '已复制「' + (c.name || c.id) + '」密钥');
}
function toggleRevokeGwClient(idx) {
  ensureGwInit();
  var c = Array.isArray(gwCfg.clients) ? gwCfg.clients[idx] : null;
  if (!c) return;
  c.revoked = !c.revoked;
  saveGwCfg();
  renderGwClients();
  if (gwRuntime.running) syncGatewayRoutesNow();
  tipMsg((c.name || c.id) + (c.revoked ? ' · 已立即撤销，后续请求将被拒绝' : ' · 已恢复启用'));
}
function deleteGwClient(idx) {
  ensureGwInit();
  if (!Array.isArray(gwCfg.clients) || !gwCfg.clients[idx]) return;
  var nm = gwCfg.clients[idx].name || gwCfg.clients[idx].id;
  gwCfg.clients.splice(idx, 1);
  saveGwCfg();
  renderGwClients();
  if (gwRuntime.running) syncGatewayRoutesNow();
  tipMsg('已删除客户端密钥「' + nm + '」');
}

function isGatewayViewActive() {
  return (typeof activeTab !== 'undefined' && activeTab === 'gateway')
    && !(typeof current !== 'undefined' && current > 0)
    && !document.body.classList.contains('cm-open');
}

function ensureGatewayTabReady(opts) {
  opts = opts || {};
  ensureGwInit();
  if (opts.resetPage) gwActivePage = 0;
  _gwLastLogSig = _gwLastActiveSig = _gwLastBreakerSig = _gwLastAnalyticsSig = '';
  renderGatewaySheetBody();
  if (typeof bindGwPagerAndGlassDock === 'function') bindGwPagerAndGlassDock();
  if (typeof setGwSheetPage === 'function') setGwSheetPage(gwActivePage, false);
  requestAnimationFrame(function () {
    if (typeof syncPillThumb === 'function') {
      syncPillThumb(document.getElementById('gwStrategySeg'), false);
      syncPillThumb(document.getElementById('gwModelViewSeg'), false);
      syncPillThumb(document.getElementById('gwAnRangeSeg'), false);
      syncPillThumb(document.getElementById('gwAnMetricSeg'), false);
      syncPillThumb(document.getElementById('gwLogFilterSeg'), false);
    }
    if (typeof syncGwGlassPill === 'function') syncGwGlassPill(gwActivePage, false);
  });
  requestAnimationFrame(function () {
    setTimeout(function () {
      if (!isGatewayViewActive()) return;
      refreshGwLanIps(false);
      refreshGwRuntimeStatusAsync(false).then(function () {
        if (gwRuntime.running) syncGatewayRoutesNow();
      });
    }, 0);
  });
  if (_gwPollTimer) clearInterval(_gwPollTimer);
  var _gwPollBusy = false;
  _gwPollTimer = setInterval(function () {
    if (!isGatewayViewActive()) {
      clearInterval(_gwPollTimer); _gwPollTimer = null;
      return;
    }
    if (gwRuntime.running && !_gwPollBusy) {
      _gwPollBusy = true;
      Promise.resolve(refreshGwRuntimeStatusAsync(false, { logsOnly: true })).finally(function () {
        _gwPollBusy = false;
      });
    }
  }, 1000);
}

function pauseGatewayTabIfNeeded() {
  if (_gwPollTimer) { clearInterval(_gwPollTimer); _gwPollTimer = null; }
  if (_gwSelfTestRunning) {
    _gwSelfTestGen++;
    _gwSelfTestRunning = false;
    _gwSelfTestSetBtn(false);
    callNativeGatewayAsync('gateway_self_test_cancel', {});
  }
}

function openGatewaySheet() {
  gwKeyRevealed = false;
  gwModelSearchQ = '';
  var _gwMs = document.getElementById('gwModelSearch'); if (_gwMs) _gwMs.value = '';
  var echo = document.getElementById('gwSelfTestEcho');
  if (echo && !_gwSelfTestRunning) echo.style.display = 'none';
  if (typeof switchTab === 'function') switchTab('gateway');
  ensureGatewayTabReady({ resetPage: true });
}

function closeGatewaySheet() {
  pauseGatewayTabIfNeeded();
  if (typeof activeTab !== 'undefined' && activeTab === 'gateway' && typeof switchTab === 'function') {
    switchTab('stations');
  }
}

/* 启动后恢复本地聚合网关状态。批一: 锁未解只登记延后, 不启动、
   不同步 routes; 解锁成功后补跑一次。全异步避免冷启动 650ms 冻屏。 */
async function restoreGatewayAfterBoot() {
  if (!hasNativeGateway()) return;
  if (typeof isAppLockedNow === 'function' && isAppLockedNow()) {
    _gwDeferredUntilUnlock = true;
    return;
  }
  _gwDeferredUntilUnlock = false;
  reloadGwKeyAfterUnlock();
  var bootGen = _gwLifecycleGen;
  refreshGwLanIps(false);
  var st = await callNativeGatewayAsync('gateway_status', {});
  if (bootGen !== _gwLifecycleGen) return;
  if (st && st.ok && st.running) {
    gwRuntime.running = true;
    gwRuntime.port = Number(st.port) || gwCfg.port;
    gwRuntime.allowLan = !!st.allowLan;
    gwRuntime.lanTls = !!st.lanTls;
    syncGatewayRoutesNow();
    syncGwUiAll();
  } else if (gwCfg.enabled) {
    await startOrRestartGatewayAsync(true);
  }
}
setTimeout(restoreGatewayAfterBoot, 650);

/* 后台实况健康续期保活：即使长期不打开网关弹窗，运行中网关每 60s 静默拉一次
   stationStats + liveVerified + logs，将真实 2xx 流量持续续期到 _modelVerifyMap 与
   chatModelHealth，并同步外部签到回执，彻底消除“不手动测连通就会过期断联”。 */
var _gwBgKeepaliveTimer = null;
function ensureGwBgKeepaliveTimer() {
  if (_gwBgKeepaliveTimer || typeof setInterval !== 'function') return;
  _gwBgKeepaliveTimer = setInterval(function () {
    try {
      if (!gwRuntime || !gwRuntime.running || !hasNativeGateway()) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (typeof isAppLockedNow === 'function' && isAppLockedNow()) return;
      refreshGwRuntimeStatusAsync(false, { logsOnly: true, silentBg: true });
    } catch (eBg) { typeof diagSwallow === 'function' && diagSwallow('17:bg', eBg); }
  }, 60000);
}
ensureGwBgKeepaliveTimer();
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && gwRuntime && gwRuntime.running && hasNativeGateway()) {
      if (typeof isAppLockedNow === 'function' && isAppLockedNow()) return;
      refreshGwRuntimeStatusAsync(false, { logsOnly: true, silentBg: true });
    }
  });
}

var _gwNetChangeT = null;
window.__jzOnNetworkChanged = function (online) {
  if (_gwNetChangeT) clearTimeout(_gwNetChangeT);
  _gwNetChangeT = setTimeout(function () {
    _gwNetChangeT = null;
    try { refreshGwLanIps(false); } catch (eNet) { typeof diagSwallow === 'function' && diagSwallow('17:empty', eNet); }
    if (gwRuntime && gwRuntime.running) {
      try { syncGatewayRoutesNow(); } catch (eNet2) { typeof diagSwallow === 'function' && diagSwallow('17:empty', eNet2); }
    }
  }, 600);
};
/* ================= v4.2.1 手机端三页滑动网关 + Glasmio 液态玻璃底栏 + 真实消耗折线图 ================= */
var GW_TELEM_LS = 'relayGwTelemetryV1';
var gwActivePage = 0;
var gwAnRange = 'today';
var gwAnMetric = 'tokens';
var gwLogFilter = 'all';
var gwModelSearchQ = '';
var _gwPagerBound = false;
var _gwTelemCache = null;
var _gwChartPoints = [];

function _gwLocalDateKey(ts) {
  var d = new Date(ts || Date.now());
  var m = String(d.getMonth() + 1).padStart(2, '0');
  var day = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + m + '-' + day;
}
function _gwLocalHourKey(ts) {
  var d = new Date(ts || Date.now());
  return _gwLocalDateKey(ts) + 'T' + String(d.getHours()).padStart(2, '0');
}
function _gwLoadTelemetry() {
  if (_gwTelemCache && typeof _gwTelemCache === 'object') return _gwTelemCache;
  var def = { seen: {}, hours: {}, days: {}, models: {}, stations: {} };
  try {
    var raw = localStorage.getItem(GW_TELEM_LS);
    if (raw) {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        def.seen = (parsed.seen && typeof parsed.seen === 'object') ? parsed.seen : {};
        def.hours = (parsed.hours && typeof parsed.hours === 'object') ? parsed.hours : {};
        def.days = (parsed.days && typeof parsed.days === 'object') ? parsed.days : {};
        def.models = (parsed.models && typeof parsed.models === 'object') ? parsed.models : {};
        def.stations = (parsed.stations && typeof parsed.stations === 'object') ? parsed.stations : {};
      }
    }
  } catch (eT) { typeof diagSwallow === 'function' && diagSwallow('17:telemLoad', eT); }
  _gwTelemCache = def;
  return def;
}
function _gwSaveTelemetry() {
  if (!_gwTelemCache) return;
  try {
    var now = Date.now();
    var cutDayMs = now - 35 * 86400000;
    var cutHourMs = now - 48 * 3600000;
    Object.keys(_gwTelemCache.days).forEach(function (k) {
      if ((_gwTelemCache.days[k] && _gwTelemCache.days[k].lastAt || 0) < cutDayMs) delete _gwTelemCache.days[k];
    });
    Object.keys(_gwTelemCache.hours).forEach(function (k) {
      if ((_gwTelemCache.hours[k] && _gwTelemCache.hours[k].lastAt || 0) < cutHourMs) delete _gwTelemCache.hours[k];
    });
    var _pruneMap = function (m, maxN) {
      if (!m || typeof m !== 'object') return;
      var ks = Object.keys(m);
      ks.forEach(function (k) { if ((m[k] && m[k].lastAt || 0) < cutDayMs) delete m[k]; });
      var ks2 = Object.keys(m);
      if (ks2.length > maxN) {
        ks2.sort(function (a, b) { return (Number(m[a] && m[a].lastAt) || 0) - (Number(m[b] && m[b].lastAt) || 0); });
        ks2.slice(0, ks2.length - maxN).forEach(function (k) { delete m[k]; });
      }
    };
    _pruneMap(_gwTelemCache.models, 120);
    _pruneMap(_gwTelemCache.stations, 80);
    var seenKeys = Object.keys(_gwTelemCache.seen);
    if (seenKeys.length > 400) {
      seenKeys.sort(function (a, b) { return (Number(_gwTelemCache.seen[a]) || 0) - (Number(_gwTelemCache.seen[b]) || 0); });
      seenKeys.slice(0, seenKeys.length - 300).forEach(function (k) { delete _gwTelemCache.seen[k]; });
    }
    localStorage.setItem(GW_TELEM_LS, JSON.stringify(_gwTelemCache));
  } catch (eS) { typeof diagSwallow === 'function' && diagSwallow('17:telemSave', eS); }
}
function _gwFindStationForLog(lg) {
  if (!lg || !Array.isArray(stations)) return null;
  var stId = String(lg.stId || lg.stationId || '').trim();
  var stName = String(lg.stationName || '').trim().toLowerCase();
  var matched = null;
  for (var i = 0; i < stations.length; i++) {
    var st = stations[i];
    if (!st) continue;
    if (stId && st.id === stId) return st;
    if (!matched && stName && String(st.name || '').trim().toLowerCase() === stName) matched = st;
  }
  return matched;
}
function _gwStationOfficialTodayCost(st) {
  if (!st) return null;
  var accts = (typeof ensureAccounts === 'function') ? ensureAccounts(st) : [st];
  var stDay = (typeof stationTodayStr === 'function') ? stationTodayStr(st) : _gwLocalDateKey(Date.now());
  var cur = (typeof dispCur === 'function') ? dispCur(st) : { key: 'USD', sym: '$' };
  if (cur.tokens || cur.points || cur.requests || cur.custom) return null;
  var sum = 0, hasAny = false;
  for (var i = 0; i < accts.length; i++) {
    var a = accts[i];
    var lv = a && a.live;
    if (!lv || lv.todayCost == null || !isFinite(Number(lv.todayCost))) continue;
    var cDay = lv.todayCostDay || (lv.updatedAt ? _gwLocalDateKey(Number(lv.updatedAt)) : '');
    if (cDay && cDay !== stDay) continue;
    var curKey = cur.tokens ? 'TOKENS' : (cur.points ? 'POINTS' : (cur.requests ? 'REQUESTS' : (cur.displayKey || cur.key || 'USD')));
    var val = Number(lv.todayCost);
    if (!cur.native && !cur.tokens && !cur.points && !cur.requests && !cur.custom && cur.rate && isFinite(Number(cur.rate)) && Number(cur.rate) > 0 && curKey !== cur.key) {
      val = val * Number(cur.rate);
    }
    sum += val;
    hasAny = true;
  }
  var outCur = cur.tokens ? 'TOKENS' : (cur.points ? 'POINTS' : (cur.requests ? 'REQUESTS' : (cur.displayKey || cur.key || 'USD')));
  var outSym = outCur === 'USD' ? '$' : (outCur === 'CNY' ? '¥' : (cur.sym || '$'));
  return hasAny ? { amount: sum, currency: outCur, sym: outSym } : null;
}
function _gwFormatStationOfficialTodayCost(st) {
  var info = _gwStationOfficialTodayCost(st);
  if (!info) return '官网未提供（以站方账单为准）';
  var v = Math.max(0, Number(info.amount) || 0);
  var numStr = v > 0 && v < 0.01 ? v.toFixed(4) : v.toFixed(2);
  return info.sym + numStr + '（官网今日实扣）';
}
/* 彻底停用单次 Token×单价估算；保留只读兼容桩返回 0，金额统一取站点官网实扣 */
function _gwEstimateLogCost() {
  return 0;
}
var _gwOfficialSyncAtBySt = {};
function _gwScheduleOfficialSpendRefresh(hitStations) {
  if (!Array.isArray(hitStations) || !hitStations.length) return;
  if (typeof refreshStationAllAccounts !== 'function') return;
  if (typeof refreshing !== 'undefined' && refreshing) return;
  if (typeof isAppLockedNow === 'function' && isAppLockedNow()) return;
  var now = Date.now();
  var queued = [];
  for (var i = 0; i < hitStations.length; i++) {
    var st = hitStations[i];
    if (!st || !st.id) continue;
    if (now - (_gwOfficialSyncAtBySt[st.id] || 0) < 60000) continue;
    _gwOfficialSyncAtBySt[st.id] = now;
    queued.push(st);
    if (queued.length >= 2) break;
  }
  if (!queued.length) return;
  setTimeout(function () {
    if ((typeof refreshing !== 'undefined' && refreshing) || (typeof isAppLockedNow === 'function' && isAppLockedNow())) return;
    queued.forEach(function (st) {
      try {
        Promise.resolve(refreshStationAllAccounts(st, null, { fast: false, skipCheckinMark: true })).then(function () {
          if (typeof isGatewayViewActive === 'function' && isGatewayViewActive()) renderGatewayAnalytics();
        }).catch(function (ePr) { diagSwallow('17:gwSpendRefP', ePr); });
      } catch (eRef) { diagSwallow('17:gwSpendRef', eRef); }
    });
  }, 1200);
}
function _gwCollectOfficialSpend(range, routedStationIds) {
  var now = Date.now();
  var todayKey = _gwLocalDateKey(now);
  var span = range === '30d' ? 30 : (range === '7d' ? 7 : 1);
  var dayKeys = [];
  for (var d = span - 1; d >= 0; d--) dayKeys.push(_gwLocalDateKey(now - d * 86400000));
  var daySet = {};
  dayKeys.forEach(function (k) { daySet[k] = true; });
  var hasFilter = routedStationIds && Object.keys(routedStationIds).length > 0;

  function calcWithFilter(useFilter) {
    var byDayUsd = {}, byDayCny = {};
    var sumUsd = 0, sumCny = 0, stCount = 0;
    var seenSt = {};
    var ledgerTodayByStCur = {};
    var gwLiveKeys = Object.create(null);
    if (typeof spendLedger !== 'undefined' && spendLedger && Array.isArray(spendLedger.entries)) {
      spendLedger.entries.forEach(function (it) {
        if (!it || it.source !== 'server' || !it.day || !daySet[it.day] || !(it.amount > 0)) return;
        if (it.acctKey) gwLiveKeys[it.acctKey + '|' + it.day] = true;
        if (useFilter && (!it.stId || !routedStationIds[it.stId])) return;
        var amt = Number(it.amount) || 0;
        if (it.currency === 'USD') {
          byDayUsd[it.day] = (byDayUsd[it.day] || 0) + amt;
          if (it.stId) { seenSt[it.stId] = true; if (it.day === todayKey) ledgerTodayByStCur[it.stId + '|USD'] = (ledgerTodayByStCur[it.stId + '|USD'] || 0) + amt; }
        } else if (it.currency === 'CNY') {
          byDayCny[it.day] = (byDayCny[it.day] || 0) + amt;
          if (it.stId) { seenSt[it.stId] = true; if (it.day === todayKey) ledgerTodayByStCur[it.stId + '|CNY'] = (ledgerTodayByStCur[it.stId + '|CNY'] || 0) + amt; }
        }
      });
    }
    if (typeof spendLedger !== 'undefined' && spendLedger && spendLedger.archiveByKey && typeof spendLedger.archiveByKey === 'object') {
      Object.keys(spendLedger.archiveByKey).forEach(function (akDay) {
        if (gwLiveKeys[akDay]) return;
        var ar = spendLedger.archiveByKey[akDay];
        if (!ar || !ar.day || !daySet[ar.day] || !(Number(ar.amount) > 0)) return;
        if (useFilter && (!ar.stId || !routedStationIds[ar.stId])) return;
        var amt = Number(ar.amount) || 0;
        if (ar.currency === 'USD') {
          byDayUsd[ar.day] = (byDayUsd[ar.day] || 0) + amt;
          if (ar.stId) { seenSt[ar.stId] = true; if (ar.day === todayKey) ledgerTodayByStCur[ar.stId + '|USD'] = (ledgerTodayByStCur[ar.stId + '|USD'] || 0) + amt; }
        } else if (ar.currency === 'CNY') {
          byDayCny[ar.day] = (byDayCny[ar.day] || 0) + amt;
          if (ar.stId) { seenSt[ar.stId] = true; if (ar.day === todayKey) ledgerTodayByStCur[ar.stId + '|CNY'] = (ledgerTodayByStCur[ar.stId + '|CNY'] || 0) + amt; }
        }
      });
    }
    if (Array.isArray(stations)) {
      stations.forEach(function (st) {
        if (!st || !st.id) return;
        if (useFilter && !routedStationIds[st.id]) return;
        var info = _gwStationOfficialTodayCost(st);
        if (!info) return;
        seenSt[st.id] = true;
        var k = st.id + '|' + info.currency;
        var lVal = Number(ledgerTodayByStCur[k]) || 0;
        if (info.amount > lVal + 0.0001) {
          var extra = info.amount - lVal;
          if (info.currency === 'USD') byDayUsd[todayKey] = (byDayUsd[todayKey] || 0) + extra;
          else if (info.currency === 'CNY') byDayCny[todayKey] = (byDayCny[todayKey] || 0) + extra;
        }
      });
    }
    dayKeys.forEach(function (k) {
      sumUsd += Number(byDayUsd[k]) || 0;
      sumCny += Number(byDayCny[k]) || 0;
    });
    stCount = Object.keys(seenSt).length;
    return { sumUsd: sumUsd, sumCny: sumCny, byDayUsd: byDayUsd, byDayCny: byDayCny, stCount: stCount, scoped: useFilter };
  }

  var res = hasFilter ? calcWithFilter(true) : calcWithFilter(false);
  if (hasFilter && res.stCount === 0 && !(res.sumUsd > 0) && !(res.sumCny > 0)) {
    res = calcWithFilter(false);
  }
  var useCny = !(res.sumUsd > 0.0001) && (res.sumCny > 0.0001);
  res.primarySym = useCny ? '¥' : '$';
  res.primaryByDay = useCny ? res.byDayCny : res.byDayUsd;
  res.primarySum = useCny ? res.sumCny : res.sumUsd;
  return res;
}
function _gwAddBucket(map, key, ts, pTok, cTok, ttft, cost, ok, failover, affinity, cacheTok, tpsCompTok, tpsGenMs) {
  var b = map[key] || { req: 0, ok: 0, fo: 0, aff: 0, pTok: 0, cTok: 0, cacheTok: 0, tpsCompTok: 0, tpsGenMs: 0, ttftSum: 0, ttftCnt: 0, cost: 0, lastAt: 0 };
  b.req += 1;
  if (ok) b.ok += 1;
  if (failover) b.fo += 1;
  if (affinity) b.aff += 1;
  b.pTok += pTok;
  b.cTok += cTok;
  if (cacheTok > 0) b.cacheTok = (Number(b.cacheTok) || 0) + cacheTok;
  if (tpsCompTok > 0 && tpsGenMs > 0) {
    b.tpsCompTok = (Number(b.tpsCompTok) || 0) + tpsCompTok;
    b.tpsGenMs = (Number(b.tpsGenMs) || 0) + tpsGenMs;
  }
  if (ttft > 0) { b.ttftSum += ttft; b.ttftCnt += 1; }
  b.cost += cost;
  if (ts > b.lastAt) b.lastAt = ts;
  map[key] = b;
}
function ingestGwTelemetry(logs, stStats) {
  var tel = _gwLoadTelemetry();
  var changed = false;
  var hitStations = [], hitStMap = {};
  if (Array.isArray(logs) && logs.length) {
    for (var i = logs.length - 1; i >= 0; i--) {
      var lg = logs[i];
      if (!lg || !lg.at) continue;
      var sig = String(lg.at) + '|' + String(lg.requestedModel || lg.actualModel || '') + '|' + String(lg.stationName || '') + '|' + String(lg.status || 0) + '|' + String(lg.ms || 0) + '|' + String(lg.promptTokens || 0) + '|' + String(lg.completionTokens || 0);
      if (tel.seen[sig]) continue;
      tel.seen[sig] = lg.at;
      var pTok = Math.max(0, Number(lg.promptTokens) || 0);
      var cTok = Math.max(0, Number(lg.completionTokens) || 0);
      var tot = Math.max(pTok + cTok, Number(lg.totalTokens) || 0);
      if (tot > pTok + cTok) cTok = tot - pTok;
      var ttft = Math.max(0, Number(lg.ttftMs) || 0);
      var ok = lg.status >= 200 && lg.status < 300;
      var cost = 0;
      if (ok) {
        var _hs = _gwFindStationForLog(lg);
        if (_hs && _hs.id && !hitStMap[_hs.id]) { hitStMap[_hs.id] = true; hitStations.push(_hs); }
      }
      var cacheTok = Math.max(0, Number(lg.cachedTokens) || 0);
      var _validTps = ok ? calcGwLogTps(lg) : 0;
      var tpsGenMs = _validTps > 0 ? calcGwLogGenMs(lg) : 0;
      var tpsCompTok = tpsGenMs > 0 ? Math.max(0, Number(lg.completionTokens) || 0) : 0;
      var hKey = _gwLocalHourKey(lg.at);
      var dKey = _gwLocalDateKey(lg.at);
      _gwAddBucket(tel.hours, hKey, lg.at, pTok, cTok, ttft, cost, ok, !!lg.failoverUsed, !!lg.affinityHit, cacheTok, tpsCompTok, tpsGenMs);
      _gwAddBucket(tel.days, dKey, lg.at, pTok, cTok, ttft, cost, ok, !!lg.failoverUsed, !!lg.affinityHit, cacheTok, tpsCompTok, tpsGenMs);
      var mKey = String(lg.actualModel || lg.requestedModel || 'unknown').replace(/^auto\//i, '').trim() || 'unknown';
      var sKey = String(lg.stationName || '本地上游').trim() || '本地上游';
      _gwAddBucket(tel.models, mKey, lg.at, pTok, cTok, ttft, cost, ok, !!lg.failoverUsed, !!lg.affinityHit, cacheTok, tpsCompTok, tpsGenMs);
      _gwAddBucket(tel.stations, sKey, lg.at, pTok, cTok, ttft, cost, ok, !!lg.failoverUsed, !!lg.affinityHit, cacheTok, tpsCompTok, tpsGenMs);
      if (!tel.hours[hKey].models) tel.hours[hKey].models = {};
      if (!tel.hours[hKey].stations) tel.hours[hKey].stations = {};
      if (!tel.days[dKey].models) tel.days[dKey].models = {};
      if (!tel.days[dKey].stations) tel.days[dKey].stations = {};
      _gwAddBucket(tel.hours[hKey].models, mKey, lg.at, pTok, cTok, ttft, cost, ok, !!lg.failoverUsed, !!lg.affinityHit, cacheTok, tpsCompTok, tpsGenMs);
      _gwAddBucket(tel.hours[hKey].stations, sKey, lg.at, pTok, cTok, ttft, cost, ok, !!lg.failoverUsed, !!lg.affinityHit, cacheTok, tpsCompTok, tpsGenMs);
      _gwAddBucket(tel.days[dKey].models, mKey, lg.at, pTok, cTok, ttft, cost, ok, !!lg.failoverUsed, !!lg.affinityHit, cacheTok, tpsCompTok, tpsGenMs);
      _gwAddBucket(tel.days[dKey].stations, sKey, lg.at, pTok, cTok, ttft, cost, ok, !!lg.failoverUsed, !!lg.affinityHit, cacheTok, tpsCompTok, tpsGenMs);
      changed = true;
    }
  }
  if (changed) {
    _gwSaveTelemetry();
    if (hitStations.length) _gwScheduleOfficialSpendRefresh(hitStations);
  }
}

function _gwFmtTokensCompact(n) {
  var v = Math.max(0, Number(n) || 0);
  if (v >= 1000000) return (v / 1000000).toFixed(2) + 'M';
  if (v >= 1000) return (v / 1000).toFixed(1) + 'K';
  return String(Math.round(v));
}
function _gwCostCurrencySymbol(symOverride) {
  if (symOverride) return String(symOverride);
  var syms = {};
  if (Array.isArray(stations)) {
    for (var i = 0; i < stations.length; i++) {
      var st = stations[i];
      if (!st) continue;
      var info = _gwStationOfficialTodayCost(st);
      if (info && info.sym) syms[info.sym] = true;
    }
  }
  var ks = Object.keys(syms);
  return ks.length === 1 ? ks[0] : '$';
}
function _gwFmtCostCompact(c, symOverride) {
  var v = Math.max(0, Number(c) || 0);
  if (v === 0) return '—';
  var sym = _gwCostCurrencySymbol(symOverride);
  if (v < 0.01) return sym + v.toFixed(4);
  return sym + v.toFixed(2);
}
function _gwFmtOfficialSpendPair(usd, cny) {
  var parts = [];
  if (usd > 0.0001) parts.push('$' + (usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)));
  if (cny > 0.0001) parts.push('¥' + (cny < 0.01 ? cny.toFixed(4) : cny.toFixed(2)));
  return parts.length ? parts.join(' + ') : '—';
}

function setGwAnRange(r) {
  gwAnRange = (r === '7d' || r === '30d') ? r : 'today';
  doHaptic('tick');
  var seg = document.getElementById('gwAnRangeSeg');
  if (seg) {
    Array.prototype.forEach.call(seg.querySelectorAll('.gw-an-btn'), function (b) {
      var on = b.getAttribute('data-range') === gwAnRange;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (typeof syncPillThumb === 'function') syncPillThumb(seg, true);
  }
  renderGatewayAnalytics();
}
function setGwAnMetric(m) {
  gwAnMetric = (m === 'ttft' || m === 'cost') ? m : 'tokens';
  doHaptic('tick');
  var seg = document.getElementById('gwAnMetricSeg');
  if (seg) {
    Array.prototype.forEach.call(seg.querySelectorAll('.gw-an-btn'), function (b) {
      var on = b.getAttribute('data-metric') === gwAnMetric;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (typeof syncPillThumb === 'function') syncPillThumb(seg, true);
  }
  renderGatewayAnalytics();
}
function setGwLogFilter(f) {
  gwLogFilter = (f === 'ok' || f === 'failover' || f === 'err') ? f : 'all';
  doHaptic('tick');
  var seg = document.getElementById('gwLogFilterSeg');
  if (seg) {
    Array.prototype.forEach.call(seg.querySelectorAll('.gw-an-btn'), function (b) {
      var on = b.getAttribute('data-lf') === gwLogFilter;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (typeof syncPillThumb === 'function') syncPillThumb(seg, true);
  }
  _gwLastLogSig = _gwLastActiveSig = _gwLastBreakerSig = _gwLastAnalyticsSig = '';
  renderGatewayLogs();
}
function jumpGwInspectModel(modelName) {
  setGwSheetPage(1, true);
  setTimeout(function () {
    var desk = document.getElementById('routeDesk');
    var inp = document.getElementById('routeName');
    if (desk) desk.open = true;
    if (inp) {
      inp.value = 'auto/' + String(modelName || '').replace(/^auto\//i, '');
      if (window.mirrorDesk && typeof mirrorDesk.inspectRoute === 'function') mirrorDesk.inspectRoute();
    }
    if (desk && typeof desk.scrollIntoView === 'function') desk.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 240);
}

function renderGatewayAnalytics() {
  var kpiEl = document.getElementById('gwAnKpiGrid');
  var svgBox = document.getElementById('gwAnChartSvg');
  var mdlBox = document.getElementById('gwAnModelList');
  var stBox = document.getElementById('gwAnStationList');
  if (!kpiEl || !svgBox) return;

  var tel = _gwLoadTelemetry();
  var now = Date.now();
  var todayKey = _gwLocalDateKey(now);
  var buckets = [];
  if (gwAnRange === 'today') {
    var curH = new Date(now).getHours();
    var startH = 0;
    for (var h = startH; h <= curH; h++) {
      var hk = todayKey + 'T' + String(h).padStart(2, '0');
      var hb = tel.hours[hk] || { req: 0, ok: 0, fo: 0, aff: 0, pTok: 0, cTok: 0, ttftSum: 0, ttftCnt: 0, cost: 0 };
      buckets.push({ label: String(h).padStart(2, '0') + ':00', dayKey: todayKey, b: hb });
    }
  } else {
    var span = gwAnRange === '30d' ? 30 : 7;
    for (var d = span - 1; d >= 0; d--) {
      var ts = now - d * 86400000;
      var dk = _gwLocalDateKey(ts);
      var db = tel.days[dk] || { req: 0, ok: 0, fo: 0, aff: 0, pTok: 0, cTok: 0, ttftSum: 0, ttftCnt: 0, cost: 0 };
      buckets.push({ label: dk.slice(5), dayKey: dk, b: db });
    }
  }

  var routedStIds = {};
  buckets.forEach(function (it) {
    var bs0 = it && it.b && it.b.stations;
    if (!bs0 || typeof bs0 !== 'object') return;
    Object.keys(bs0).forEach(function (nm) {
      var stM = _gwFindStationForLog({ stationName: nm });
      if (stM && stM.id) routedStIds[stM.id] = true;
    });
  });
  var offSpend = _gwCollectOfficialSpend(gwAnRange, routedStIds);
  var offSpendDisp = _gwFmtOfficialSpendPair(offSpend.sumUsd, offSpend.sumCny);
  var offSpendSub = (offSpend.sumUsd > 0.0001 || offSpend.sumCny > 0.0001)
    ? ((offSpend.scoped ? '命中站官网实扣' : '全站官网实扣') + (offSpend.stCount > 0 ? (' · ' + offSpend.stCount + ' 站') : ''))
    : (offSpend.stCount > 0 ? '官网今日实扣 $0.00' : '待刷新官网用量');

  var sumReq = 0, sumOk = 0, sumFo = 0, sumAff = 0, sumIn = 0, sumOut = 0, sumCache = 0, sumTpsComp = 0, sumTpsGenMs = 0, sumTtft = 0, cntTtft = 0;
  buckets.forEach(function (it) {
    sumReq += it.b.req; sumOk += it.b.ok; sumFo += it.b.fo; sumAff += it.b.aff;
    sumIn += it.b.pTok; sumOut += it.b.cTok; sumTtft += it.b.ttftSum; cntTtft += it.b.ttftCnt;
    sumCache += Number(it.b.cacheTok) || 0;
    sumTpsComp += Number(it.b.tpsCompTok) || 0;
    sumTpsGenMs += Number(it.b.tpsGenMs) || 0;
  });
  var _anSig = gwAnRange + '|' + gwAnMetric + '|' + buckets.length + '|' + sumReq + '|' + sumOk + '|' + sumIn + '|' + sumOut + '|' + sumCache + '|' + sumTpsComp + '|' + sumTpsGenMs + '|' + sumTtft + '|' + offSpendDisp + '|' + offSpendSub;
  if (_gwLastAnalyticsSig === _anSig && kpiEl.innerHTML && svgBox.innerHTML) return;
  _gwLastAnalyticsSig = _anSig;
  var sumTok = sumIn + sumOut;
  var inPct = sumTok > 0 ? Math.round((sumIn / sumTok) * 100) : 50;
  var avgTtft = cntTtft > 0 ? Math.round(sumTtft / cntTtft) : 0;
  var okRate = sumReq > 0 ? Math.round((sumOk / sumReq) * 100) : 100;
  var _avgTpsRaw = (sumTpsComp > 0 && sumTpsGenMs >= 100) ? ((sumTpsComp * 1000) / sumTpsGenMs) : 0;
  var _avgTpsTxt = (_avgTpsRaw > 0 && _avgTpsRaw <= 1000) ? fmtGwTps(_avgTpsRaw) : '';
  var _cacheHitPct = calcGwCacheHitPct(sumIn, sumCache);

  kpiEl.innerHTML =
    '<div class="gw-an-kpi">' +
      '<div class="gw-an-kpi-lbl"><span>Token 用量</span><span class="mini-pill ' + (_cacheHitPct > 0 ? 'ok' : 'info') + '">' + (_cacheHitPct > 0 ? ('缓存 ' + _cacheHitPct + '%') : ('入 ' + inPct + '%')) + '</span></div>' +
      '<div class="gw-an-kpi-val">' + esc(_gwFmtTokensCompact(sumTok)) + '</div>' +
      '<div class="gw-an-split-bar"><div class="gw-an-split-in" style="width:' + inPct + '%"></div><div class="gw-an-split-out" style="width:' + (100 - inPct) + '%"></div></div>' +
      '<div class="gw-an-kpi-sub">入 ' + esc(_gwFmtTokensCompact(sumIn)) + ' · 出 ' + esc(_gwFmtTokensCompact(sumOut)) + (sumCache > 0 ? (' · 缓 ' + esc(_gwFmtTokensCompact(sumCache))) : '') + '</div>' +
    '</div>' +
    '<div class="gw-an-kpi">' +
      '<div class="gw-an-kpi-lbl"><span>首字 / 输出 TPS</span><span class="mini-pill ' + (avgTtft > 0 && avgTtft <= 1200 ? 'ok' : (avgTtft > 3000 ? 'warn' : '')) + '">TTFT</span></div>' +
      '<div class="gw-an-kpi-val">' + (avgTtft > 0 ? esc(fmtLatencyMs(avgTtft)) : '—') + '</div>' +
      '<div class="gw-an-kpi-sub">' + (_avgTpsTxt ? ('均速 ' + esc(_avgTpsTxt) + (cntTtft > 0 ? (' · ' + cntTtft + '次') : '')) : (cntTtft > 0 ? ('采样 ' + cntTtft + ' 次首包') : '调用后自动记录')) + '</div>' +
    '</div>' +
    '<div class="gw-an-kpi">' +
      '<div class="gw-an-kpi-lbl"><span>官网实扣</span><span class="mini-pill ' + (okRate >= 95 ? 'ok' : 'warn') + '">' + okRate + '%</span></div>' +
      '<div class="gw-an-kpi-val">' + esc(offSpendDisp) + '</div>' +
      '<div class="gw-an-kpi-sub">' + esc(offSpendSub) + '</div>' +
    '</div>' +
    '<div class="gw-an-kpi">' +
      '<div class="gw-an-kpi-lbl"><span>调用频次</span>' + (sumFo > 0 ? ('<span class="mini-pill warn">' + sumFo + ' 切站</span>') : '<span class="mini-pill ok">稳定</span>') + '</div>' +
      '<div class="gw-an-kpi-val">' + sumReq + ' 次</div>' +
      '<div class="gw-an-kpi-sub">成功 ' + sumOk + ' · 亲和 ' + sumAff + '</div>' +
    '</div>';

  // Interactive SVG Trend Line Chart
  var titleEl = document.getElementById('gwAnChartTitle');
  var metaEl = document.getElementById('gwAnChartMeta');
  var metricTitles = { tokens: 'Token 消耗折线趋势', ttft: '首字速度 TTFT 趋势 (ms)', cost: '站点官网实扣消耗趋势' };
  if (titleEl) titleEl.textContent = metricTitles[gwAnMetric] || metricTitles.tokens;

  var vals = buckets.map(function (it, bi) {
    if (gwAnMetric === 'ttft') return it.b.ttftCnt > 0 ? Math.round(it.b.ttftSum / it.b.ttftCnt) : 0;
    if (gwAnMetric === 'cost') {
      var dVal = Number(offSpend.primaryByDay && offSpend.primaryByDay[it.dayKey]) || 0;
      if (gwAnRange === 'today') return bi === buckets.length - 1 ? Number(dVal.toFixed(4)) : 0;
      return Number(dVal.toFixed(4));
    }
    return it.b.pTok + it.b.cTok;
  });
  var maxV = 0;
  for (var vi = 0; vi < vals.length; vi++) if (vals[vi] > maxV) maxV = vals[vi];
  if (metaEl) {
    if (gwAnMetric === 'cost' && gwAnRange === 'today') {
      metaEl.textContent = '官网按自然日统计 · 切 7天/30天 看逐日趋势';
    } else {
      metaEl.innerHTML = (sumReq > 0 || (gwAnMetric === 'cost' && maxV > 0))
        ? '左右滑动折线查看明细'
        : '<button type="button" class="gw-text-btn" onclick="gwJumpAndSelfTest()">发起测试点亮 ›</button>';
    }
  }

  var W = 320, H = 148, pL = 36, pR = 12, pT = 14, pB = 24;
  var pW = W - pL - pR, pH = H - pT - pB;
  var n = buckets.length;
  var effMax = maxV > 0 ? (maxV * 1.18) : (gwAnMetric === 'ttft' ? 1000 : (gwAnMetric === 'cost' ? 1 : 1000));
  var strokeCol = gwAnMetric === 'ttft' ? 'var(--green)' : (gwAnMetric === 'cost' ? 'var(--amber)' : 'var(--blue)');
  var gradId = 'gwAnGrad_' + gwAnMetric;

  var pts = [];
  _gwChartPoints = [];
  for (var pi = 0; pi < n; pi++) {
    var x = pL + (n > 1 ? (pW * pi / (n - 1)) : pW / 2);
    var y = pT + pH - ((vals[pi] / effMax) * pH);
    pts.push(x.toFixed(1) + ',' + y.toFixed(1));
    _gwChartPoints.push({ x: x, y: y, idx: pi, label: buckets[pi].label, val: vals[pi], b: buckets[pi].b, costSym: offSpend.primarySym, officialCost: Number(offSpend.primaryByDay && offSpend.primaryByDay[buckets[pi].dayKey]) || 0 });
  }
  var areaPts = (pL.toFixed(1) + ',' + (pT + pH).toFixed(1)) + ' ' + pts.join(' ') + ' ' + ((pL + pW).toFixed(1) + ',' + (pT + pH).toFixed(1));

  var gridLines = [0, 0.5, 1].map(function (r) {
    var gy = (pT + pH * (1 - r)).toFixed(1);
    var rv = effMax * r;
    var lbl = gwAnMetric === 'ttft' ? (Math.round(rv) + 'ms') : (gwAnMetric === 'cost' ? (_gwCostCurrencySymbol(offSpend.primarySym) + rv.toFixed(rv < 1 ? 2 : 1)) : _gwFmtTokensCompact(rv));
    return '<line x1="' + pL + '" y1="' + gy + '" x2="' + (W - pR) + '" y2="' + gy + '" stroke="var(--hair)" stroke-dasharray="3 3"/>' +
           '<text x="' + (pL - 5) + '" y="' + (Number(gy) + 3.5) + '" text-anchor="end" fill="var(--dim)" font-size="9">' + esc(lbl) + '</text>';
  }).join('');

  var xTickIdxs = n <= 7 ? [0, Math.floor(n / 2), n - 1] : [0, Math.floor(n / 3), Math.floor(2 * n / 3), n - 1];
  var seenTick = {};
  var xLabels = xTickIdxs.map(function (ti) {
    if (seenTick[ti] || !buckets[ti]) return '';
    seenTick[ti] = true;
    var tx = _gwChartPoints[ti].x.toFixed(1);
    return '<text x="' + tx + '" y="' + (H - 6) + '" text-anchor="middle" fill="var(--dim)" font-size="9">' + esc(buckets[ti].label) + '</text>';
  }).join('');

  var dotsSvg = (n <= 14) ? _gwChartPoints.map(function (p) {
    return '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="2.6" fill="var(--card)" stroke="' + strokeCol + '" stroke-width="1.8"/>';
  }).join('') : '';

  svgBox.innerHTML =
    '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
      '<defs><linearGradient id="' + gradId + '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="' + strokeCol + '" stop-opacity="0.24"/>' +
        '<stop offset="100%" stop-color="' + strokeCol + '" stop-opacity="0.01"/>' +
      '</linearGradient></defs>' +
      gridLines +
      '<polygon points="' + areaPts + '" fill="url(#' + gradId + ')"/>' +
      '<polyline fill="none" stroke="' + strokeCol + '" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="' + pts.join(' ') + '"/>' +
      dotsSvg +
      '<line id="gwAnCrosshair" x1="0" y1="' + pT + '" x2="0" y2="' + (pT + pH) + '" stroke="' + strokeCol + '" stroke-width="1.2" stroke-dasharray="3 2" opacity="0"/>' +
      '<circle id="gwAnActiveDot" cx="0" cy="0" r="4.2" fill="' + strokeCol + '" stroke="var(--card)" stroke-width="2" opacity="0"/>' +
      xLabels +
    '</svg>';

  // Model breakdown list (scoped to active gwAnRange buckets when available)
  var scopedModels = {};
  var hasScopedModels = false;
  buckets.forEach(function (it) {
    var bm = it && it.b && it.b.models;
    if (!bm || typeof bm !== 'object') return;
    Object.keys(bm).forEach(function (k) {
      var m = bm[k];
      if (!m || !m.req) return;
      hasScopedModels = true;
      var cur = scopedModels[k] || { req: 0, ok: 0, pTok: 0, cTok: 0, ttftSum: 0, ttftCnt: 0, cost: 0 };
      cur.req += m.req || 0; cur.ok += m.ok || 0;
      cur.pTok += m.pTok || 0; cur.cTok += m.cTok || 0;
      cur.ttftSum += m.ttftSum || 0; cur.ttftCnt += m.ttftCnt || 0;
      cur.cost += m.cost || 0;
      scopedModels[k] = cur;
    });
  });
  var mdlSrc = hasScopedModels ? scopedModels : (sumReq > 0 ? (tel.models || {}) : {});
  var mdlKeys = Object.keys(mdlSrc);
  var mdlRows = mdlKeys.map(function (k) {
    var m = mdlSrc[k];
    var mTok = (m.pTok || 0) + (m.cTok || 0);
    var mTtft = m.ttftCnt > 0 ? Math.round(m.ttftSum / m.ttftCnt) : 0;
    return { name: k, req: m.req || 0, ok: m.ok || 0, tok: mTok, pTok: m.pTok || 0, cTok: m.cTok || 0, ttft: mTtft, cost: m.cost || 0 };
  }).filter(function (x) { return x.req > 0; }).sort(function (a, b) {
    return (b.tok - a.tok) || (b.req - a.req);
  });
  var mcEl = document.getElementById('gwAnModelCount');
  if (mcEl) mcEl.textContent = mdlRows.length + ' 模型';
  if (mdlBox) {
    if (!mdlRows.length) {
      mdlBox.innerHTML = '<div class="gw-empty">暂无模型消耗记录 · 在总控页点「发起连通测试」或用外部客户端调用后即会汇总</div>';
    } else {
      var topTok = Math.max(1, mdlRows[0].tok || mdlRows[0].req);
      mdlBox.innerHTML = mdlRows.slice(0, 8).map(function (r) {
        var pct = Math.max(6, Math.round(((r.tok || r.req) / topTok) * 100));
        return '<div class="gw-an-row clickable" onclick="jumpGwInspectModel(\'' + escJs(r.name) + '\')">' +
          '<div class="gw-an-row-top">' +
            '<span class="gw-an-row-name">' + esc(r.name) + '</span>' +
            '<span class="gw-an-row-val">' + esc(r.tok > 0 ? (_gwFmtTokensCompact(r.tok) + ' tok') : (r.req + ' 次')) + '</span>' +
          '</div>' +
          '<div class="gw-an-bar-track"><div class="gw-an-bar-fill" style="width:' + pct + '%"></div></div>' +
          '<div class="gw-an-row-sub">' +
            '<span>' + r.req + ' 次调用 · ' + (r.ttft > 0 ? ('首字 ' + esc(fmtLatencyMs(r.ttft))) : '首字 —') + '</span>' +
            '<span>入 ' + esc(_gwFmtTokensCompact(r.pTok)) + ' / 出 ' + esc(_gwFmtTokensCompact(r.cTok)) + '</span>' +
          '</div>' +
        '</div>';
      }).join('');
    }
  }

  // Station telemetry breakdown (scoped to active range; aggregate multi-account live stats without mixing TTFT & total latency)
  var stMap = {};
  var hasScopedSt = false;
  buckets.forEach(function (it) {
    var bs = it && it.b && it.b.stations;
    if (!bs || typeof bs !== 'object') return;
    Object.keys(bs).forEach(function (k) {
      var s = bs[k];
      if (!s || !s.req) return;
      hasScopedSt = true;
      var cur = stMap[k] || { name: k, req: 0, ok: 0, tok: 0, ttftSum: 0, ttftCnt: 0, ewmaSum: 0, ewmaWeight: 0 };
      cur.req += s.req || 0; cur.ok += s.ok || 0;
      cur.tok += (s.pTok || 0) + (s.cTok || 0);
      cur.ttftSum += s.ttftSum || 0; cur.ttftCnt += s.ttftCnt || 0;
      stMap[k] = cur;
    });
  });
  if (!hasScopedSt && sumReq > 0) {
    Object.keys(tel.stations || {}).forEach(function (k) {
      var s = tel.stations[k];
      if (!s || !s.req) return;
      stMap[k] = { name: k, req: s.req, ok: s.ok, tok: (s.pTok || 0) + (s.cTok || 0), ttftSum: s.ttftSum || 0, ttftCnt: s.ttftCnt || 0, ewmaSum: 0, ewmaWeight: 0 };
    });
  }
  if (gwAnRange === 'all' || (!hasScopedSt && gwAnRange === 'today')) {
    var liveAgg = {};
    Object.keys(gwRuntime.stationStats || {}).forEach(function (rk) {
      var rs = gwRuntime.stationStats[rk];
      if (!rs || !rs.totalReq) return;
      var nm = rs.stName || rk;
      var la = liveAgg[nm] || { req: 0, ok: 0, tok: 0, ewmaSum: 0, ewmaWeight: 0 };
      la.req += Number(rs.totalReq) || 0;
      la.ok += Number(rs.okReq) || 0;
      la.tok += (Number(rs.promptTokens) || 0) + (Number(rs.completionTokens) || 0);
      if (Number(rs.ewmaMs) > 0) {
        la.ewmaSum += Number(rs.ewmaMs) * (Number(rs.totalReq) || 1);
        la.ewmaWeight += Number(rs.totalReq) || 1;
      }
      liveAgg[nm] = la;
    });
    Object.keys(liveAgg).forEach(function (nm) {
      var la = liveAgg[nm];
      var cur = stMap[nm] || { name: nm, req: 0, ok: 0, tok: 0, ttftSum: 0, ttftCnt: 0, ewmaSum: 0, ewmaWeight: 0 };
      if (la.req > cur.req) { cur.req = la.req; cur.ok = la.ok; }
      if (la.tok > cur.tok) cur.tok = la.tok;
      cur.ewmaSum = la.ewmaSum; cur.ewmaWeight = la.ewmaWeight;
      stMap[nm] = cur;
    });
  }
  var stRows = Object.keys(stMap).map(function (k) {
    var s = stMap[k];
    return {
      name: s.name, req: s.req, ok: s.ok, tok: s.tok,
      ttft: s.ttftCnt > 0 ? Math.round(s.ttftSum / s.ttftCnt) : 0,
      ewma: s.ewmaWeight > 0 ? Math.round(s.ewmaSum / s.ewmaWeight) : 0
    };
  }).sort(function (a, b) { return b.req - a.req; });
  var scEl = document.getElementById('gwAnStationCount');
  if (scEl) scEl.textContent = stRows.length + ' 站点';
  if (stBox) {
    if (!stRows.length) {
      stBox.innerHTML = '<div class="gw-empty">暂无站点转发分摊记录</div>';
    } else {
      stBox.innerHTML = stRows.slice(0, 8).map(function (s) {
        var rate = s.req > 0 ? Math.round((s.ok / s.req) * 100) : 100;
        var latLabel = s.ttft > 0 ? ('首字 ' + esc(fmtLatencyMs(s.ttft))) : (s.ewma > 0 ? ('总延迟 ' + esc(fmtLatencyMs(s.ewma))) : '延迟 —');
        var _stObj = _gwFindStationForLog({ stationName: s.name });
        var _stOff = _gwStationOfficialTodayCost(_stObj);
        var _offTag = _stOff ? (' · 官网今日 ' + _gwFmtCostCompact(_stOff.amount, _stOff.sym)) : '';
        return '<div class="gw-an-row">' +
          '<div class="gw-an-row-top">' +
            '<span class="gw-an-row-name">' + esc(s.name) + '</span>' +
            '<span class="mini-pill ' + (rate >= 95 ? 'ok' : (rate >= 70 ? 'warn' : 'err')) + '">' + rate + '% 成功</span>' +
          '</div>' +
          '<div class="gw-an-row-sub">' +
            '<span>' + s.req + ' 请求 · ' + latLabel + '</span>' +
            '<span>' + esc((s.tok > 0 ? (_gwFmtTokensCompact(s.tok) + ' tok') : '0 tok') + _offTag) + '</span>' +
          '</div>' +
        '</div>';
      }).join('');
    }
  }
}

function syncGwHeadAndDockBadges() {
  var pill = document.getElementById('gwHeadStatusPill');
  if (pill) {
    var running = !!gwRuntime.running;
    pill.textContent = running ? ('运行中 :' + (gwRuntime.port || gwCfg.port)) : '未启动';
    pill.className = 'mini-pill ' + (running ? 'ok' : '');
  }
  syncGwShieldBadge();
}

function syncGwGlassPill(pageFloat, dragging) {
  var pill = document.getElementById('gwGlassPill');
  var nav = document.getElementById('gwGlassNav');
  if (!pill || !nav) return;
  var clamped = Math.max(0, Math.min(2, Number(pageFloat) || 0));
  var slotW = (nav.clientWidth - 8) / 3;
  if (slotW <= 0) return;
  pill.classList.toggle('dragging', !!dragging);
  pill.style.transform = 'translate3d(' + (clamped * slotW).toFixed(2) + 'px, 0, 0)';
}

var gwObserveSubTab = 'analytics';

function syncGwObserveSubInk() {
  var nav = document.getElementById('gwObserveSubNav');
  var ink = document.getElementById('gwObserveSubInk');
  if (!nav || !ink) return;
  var active = nav.querySelector('.gw-subtab.on');
  if (!active) return;
  var nw = nav.clientWidth || 0;
  if (nw <= 0) return;
  var w = Math.max(44, Math.min(72, Math.round(active.offsetWidth * 0.42)));
  var cx = active.offsetLeft + (active.offsetWidth - w) / 2;
  ink.style.width = w + 'px';
  ink.style.transform = 'translate3d(' + cx.toFixed(1) + 'px, 0, 0)';
}

function setGwObserveSubTab(sub, silent) {
  var next = (sub === 'logs') ? 'logs' : 'analytics';
  var changed = next !== gwObserveSubTab;
  gwObserveSubTab = next;
  var nav = document.getElementById('gwObserveSubNav');
  if (nav) {
    Array.prototype.forEach.call(nav.querySelectorAll('.gw-subtab'), function (btn) {
      var on = btn.getAttribute('data-sub') === next;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  var anEl = document.getElementById('gwPaneAnalytics');
  var lgEl = document.getElementById('gwPaneLogs');
  if (anEl) { anEl.classList.toggle('on', next === 'analytics'); anEl.hidden = (next !== 'analytics'); }
  if (lgEl) { lgEl.classList.toggle('on', next === 'logs'); lgEl.hidden = (next !== 'logs'); }
  if (changed && !silent && typeof doHaptic === 'function') doHaptic('tick');
  if (next === 'analytics') {
    renderGatewayAnalytics();
    requestAnimationFrame(function () {
      syncGwObserveSubInk();
      if (typeof syncPillThumb === 'function') {
        syncPillThumb(document.getElementById('gwAnRangeSeg'), false);
        syncPillThumb(document.getElementById('gwAnMetricSeg'), false);
      }
    });
  } else {
    renderGatewayLogs();
    if (changed && gwRuntime.running && isGatewayViewActive()) {
      refreshGwRuntimeStatusAsync(false, { logsOnly: true });
    }
    requestAnimationFrame(function () {
      syncGwObserveSubInk();
      if (typeof syncPillThumb === 'function') syncPillThumb(document.getElementById('gwLogFilterSeg'), false);
    });
  }
}

function syncGwShieldBadge() {
  var b = document.getElementById('gwShieldBadge');
  if (!b) return;
  var parts = [];
  parts.push(gwCfg.clientHeaderProfile && gwCfg.clientHeaderProfile !== 'auto' ? ('头:' + gwCfg.clientHeaderProfile) : '自动请求头');
  parts.push(gwCfg.turnLimitGuard ? (gwCfg.turnFoldThreshold > 0 ? ('满' + gwCfg.turnFoldThreshold + '轮破限') : '遇错破限') : '破限关');
  if (gwCfg.crossProtocol) parts.push('跨协议');
  if (gwCfg.affinity) parts.push('亲和');
  b.textContent = parts.join(' · ');
}

function gwJumpAndSelfTest() {
  setGwSheetPage(2, true);
  setTimeout(function () {
    if (isGatewayViewActive() && typeof runGwSelfTest === 'function') runGwSelfTest();
  }, 260);
}

function setGwSheetPage(idx, smooth) {
  var target = Math.max(0, Math.min(2, parseInt(idx, 10) || 0));
  var changed = target !== gwActivePage;
  gwActivePage = target;
  var track = document.getElementById('gwPagerTrack');
  if (track && track.clientWidth > 0) {
    var destLeft = target * track.clientWidth;
    if (Math.abs(track.scrollLeft - destLeft) > 2) {
      try { track.scrollTo({ left: destLeft, behavior: smooth ? 'smooth' : 'auto' }); }
      catch (eSc) { track.scrollLeft = destLeft; }
    }
  }
  Array.prototype.forEach.call(document.querySelectorAll('#gwGlassNav .gw-glass-tab'), function (btn, bi) {
    var on = bi === target;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (on) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
  });
  syncGwGlassPill(target, false);
  if (changed && smooth && typeof doHaptic === 'function') doHaptic('tick');
  if (target === 0) {
    setGwObserveSubTab(gwObserveSubTab, true);
  } else if (target === 1) {
    renderGatewayModelsPreview({ reuseRoutes: true });
    requestAnimationFrame(function () {
      if (typeof syncPillThumb === 'function') {
        syncPillThumb(document.getElementById('gwStrategySeg'), false);
        syncPillThumb(document.getElementById('gwModelViewSeg'), false);
      }
    });
  } else if (target === 2) {
    syncGwShieldBadge();
  }
}

function bindGwPagerAndGlassDock() {
  if (_gwPagerBound) return;
  var sheet = document.getElementById('gatewaySheet');
  var track = document.getElementById('gwPagerTrack');
  var nav = document.getElementById('gwGlassNav');
  var pill = document.getElementById('gwGlassPill');
  if (!sheet || !track || !nav || !pill) return;
  _gwPagerBound = true;

  // 1. Horizontal scroll-snap -> 1:1 Glasmio glass pill sync + swipe blur offloading
  var swipeEndT = null, swipeRaf = null;
  track.addEventListener('scroll', function () {
    sheet.classList.add('gw-swiping');
    clearTimeout(swipeEndT);
    if (!swipeRaf) {
      swipeRaf = requestAnimationFrame(function () {
        swipeRaf = null;
        if (nav.classList.contains('dock-scrubbing')) return;
        var w = track.clientWidth || 1;
        var prog = track.scrollLeft / w;
        syncGwGlassPill(prog, true);
        var nearest = Math.max(0, Math.min(2, Math.round(prog)));
        if (nearest !== gwActivePage) {
          gwActivePage = nearest;
          Array.prototype.forEach.call(nav.querySelectorAll('.gw-glass-tab'), function (b, bi) {
            var on = bi === nearest;
            b.classList.toggle('on', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
            if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
          });
          if (nearest === 0) {
            setGwObserveSubTab(gwObserveSubTab, true);
          } else if (nearest === 1) {
            renderGatewayModelsPreview({ reuseRoutes: true });
            if (typeof syncPillThumb === 'function') {
              syncPillThumb(document.getElementById('gwStrategySeg'), false);
              syncPillThumb(document.getElementById('gwModelViewSeg'), false);
            }
          } else if (nearest === 2) {
            syncGwShieldBadge();
          }
        }
      });
    }
    swipeEndT = setTimeout(function () {
      sheet.classList.remove('gw-swiping');
      syncGwGlassPill(gwActivePage, false);
    }, 150);
  }, { passive: true });

  // 2. Vertical pane scroll -> temporarily disable SVG lens blur on #gwGlassNav for 120Hz
  var scrollEndT = null;
  Array.prototype.forEach.call(track.querySelectorAll('.gw-pane'), function (pane) {
    pane.addEventListener('scroll', function () {
      if (!sheet.classList.contains('gw-scrolling')) sheet.classList.add('gw-scrolling');
      clearTimeout(scrollEndT);
      scrollEndT = setTimeout(function () { sheet.classList.remove('gw-scrolling'); }, 140);
    }, { passive: true });
  });

  // 3. Glasmio liquid glass scrubbing directly on #gwGlassNav
  var scrub = null, scrubRaf = null, scrubLiftT = null;
  var tabs = Array.prototype.slice.call(nav.querySelectorAll('.gw-glass-tab'));
  function setScrubHover(idx) {
    for (var i = 0; i < tabs.length; i++) tabs[i].classList.toggle('scrub-hover', i === idx);
  }
  function gwDockMetrics3(clientX, rect, velPxPerMs) {
    var pad = 4;
    var innerW = Math.max(40, (rect && rect.width ? rect.width : 280) - pad * 2);
    var slotW = innerW / 3;
    var maxX = slotW * 2;
    var localX = (Number(clientX) || 0) - (rect ? rect.left : 0) - pad;
    var rawX = localX - slotW * 0.5;
    var tx = rawX;
    if (rawX < 0) tx = rawX * 0.22;
    else if (rawX > maxX) tx = maxX + (rawX - maxX) * 0.22;
    var idx = Math.max(0, Math.min(2, Math.round(Math.max(0, Math.min(maxX, rawX)) / slotW)));
    var vAbs = Math.min(2.2, Math.abs(Number(velPxPerMs) || 0));
    var stretch = Math.min(0.14, vAbs * 0.085);
    var sx = +(1.07 + stretch).toFixed(3);
    var sy = +(Math.max(1.05, 1.15 - stretch * 0.45)).toFixed(3);
    var slotCenter = (idx + 0.5) * slotW;
    var sheenX = Math.max(-slotW * 0.35, Math.min(slotW * 0.35, localX - slotCenter));
    return { idx: idx, tx: +tx.toFixed(2), sx: sx, sy: sy, sheenX: +sheenX.toFixed(1) };
  }
  function paintScrubFrame() {
    scrubRaf = null;
    if (!scrub || !scrub.engaged) return;
    var metrics = gwDockMetrics3(scrub.curX, scrub.rect, scrub.vel);
    scrub.hoverIdx = metrics.idx;
    if (metrics.idx !== scrub.lastHapticIdx) {
      scrub.lastHapticIdx = metrics.idx;
      setScrubHover(metrics.idx);
      if (typeof doHaptic === 'function') doHaptic('tick');
    }
    pill.style.transform = 'translate3d(' + metrics.tx + 'px, 0, 0) scale3d(' + metrics.sx + ', ' + metrics.sy + ', 1)';
    pill.style.setProperty('--gl-sheen-x', metrics.sheenX + 'px');
  }
  function engageScrub() {
    if (!scrub || scrub.engaged) return;
    scrub.engaged = true;
    try { nav.setPointerCapture(scrub.pid); } catch (eCap) { typeof diagSwallow === 'function' && diagSwallow('17:gwDockCap', eCap); }
    nav.classList.add('dock-scrubbing');
    pill.classList.add('dragging');
    setScrubHover(scrub.hoverIdx);
    if (typeof doHaptic === 'function') doHaptic('tick');
    if (!scrubRaf) scrubRaf = requestAnimationFrame(paintScrubFrame);
  }
  function finishScrub(commit) {
    if (scrubLiftT) { clearTimeout(scrubLiftT); scrubLiftT = null; }
    if (scrubRaf) { cancelAnimationFrame(scrubRaf); scrubRaf = null; }
    if (!scrub) return;
    var s = scrub;
    scrub = null;
    try { if (nav.hasPointerCapture && nav.hasPointerCapture(s.pid)) nav.releasePointerCapture(s.pid); } catch (eRel) { void eRel; }
    nav.classList.remove('dock-scrubbing');
    pill.classList.remove('dragging');
    pill.style.removeProperty('--gl-sheen-x');
    for (var i = 0; i < tabs.length; i++) tabs[i].classList.remove('scrub-hover');
    if (s.engaged && commit) {
      setGwSheetPage(s.hoverIdx, true);
    } else if (s.engaged) {
      syncGwGlassPill(gwActivePage, false);
    }
  }
  nav.addEventListener('pointerdown', function (e) {
    if (!e.isPrimary || e.button !== 0) return;
    var rect = nav.getBoundingClientRect();
    if (!rect || rect.width < 40) return;
    scrub = { pid: e.pointerId, startX: e.clientX, curX: e.clientX, lastX: e.clientX, lastT: Date.now(), vel: 0, rect: rect, engaged: false, hoverIdx: gwActivePage, lastHapticIdx: gwActivePage };
    scrubLiftT = setTimeout(engageScrub, 130);
  });
  nav.addEventListener('pointermove', function (e) {
    if (!scrub || e.pointerId !== scrub.pid) return;
    var nowT = Date.now();
    var dt = Math.max(4, nowT - (scrub.lastT || nowT));
    scrub.vel = (e.clientX - scrub.lastX) / dt;
    scrub.lastT = nowT;
    scrub.lastX = e.clientX;
    scrub.curX = e.clientX;
    if (!scrub.engaged && Math.abs(e.clientX - scrub.startX) > 7) {
      if (scrubLiftT) { clearTimeout(scrubLiftT); scrubLiftT = null; }
      engageScrub();
    }
    if (scrub.engaged && !scrubRaf) scrubRaf = requestAnimationFrame(paintScrubFrame);
  });
  nav.addEventListener('pointerup', function (e) { if (scrub && e.pointerId === scrub.pid) finishScrub(true); });
  nav.addEventListener('pointercancel', function (e) { if (scrub && e.pointerId === scrub.pid) finishScrub(false); });

  // 4. Interactive SVG chart touch/pointer scrubbing (isolated from horizontal pager!)
  var chartBox = document.getElementById('gwAnChartBox');
  if (chartBox) {
    var showAtClientX = function (clientX) {
      if (!_gwChartPoints.length) return;
      var r = chartBox.getBoundingClientRect();
      if (!r || r.width <= 0) return;
      var svgX = ((clientX - r.left) / r.width) * 320;
      var best = _gwChartPoints[0], bestD = Math.abs(svgX - best.x);
      for (var i = 1; i < _gwChartPoints.length; i++) {
        var d = Math.abs(svgX - _gwChartPoints[i].x);
        if (d < bestD) { bestD = d; best = _gwChartPoints[i]; }
      }
      var cross = document.getElementById('gwAnCrosshair');
      var dot = document.getElementById('gwAnActiveDot');
      var tip = document.getElementById('gwAnChartTip');
      if (cross) { cross.setAttribute('x1', best.x.toFixed(1)); cross.setAttribute('x2', best.x.toFixed(1)); cross.setAttribute('opacity', '1'); }
      if (dot) { dot.setAttribute('cx', best.x.toFixed(1)); dot.setAttribute('cy', best.y.toFixed(1)); dot.setAttribute('opacity', '1'); }
      if (tip) {
        var b = best.b;
        var avgT = b.ttftCnt > 0 ? fmtLatencyMs(Math.round(b.ttftSum / b.ttftCnt)) : '—';
        var _tipCostStr = best.officialCost > 0.0001 ? _gwFmtCostCompact(best.officialCost, best.costSym) : '—';
        tip.innerHTML = '<strong>' + esc(best.label) + '</strong> · ' + b.req + ' 次<br>' +
          'Token：' + esc(_gwFmtTokensCompact(b.pTok + b.cTok)) + '（入 ' + esc(_gwFmtTokensCompact(b.pTok)) + ' / 出 ' + esc(_gwFmtTokensCompact(b.cTok)) + '）<br>' +
          '首字：' + esc(avgT) + ' · 官网实扣：' + esc(_tipCostStr);
        var pxX = (best.x / 320) * r.width;
        var tipLeft = pxX > r.width * 0.52 ? Math.max(4, pxX - 188) : Math.min(r.width - 184, pxX + 10);
        tip.style.left = Math.max(4, tipLeft).toFixed(0) + 'px';
        tip.classList.add('show');
      }
    };
    var hideTip = function () {
      var cross = document.getElementById('gwAnCrosshair');
      var dot = document.getElementById('gwAnActiveDot');
      var tip = document.getElementById('gwAnChartTip');
      if (cross) cross.setAttribute('opacity', '0');
      if (dot) dot.setAttribute('opacity', '0');
      if (tip) tip.classList.remove('show');
    };
    var chartActive = false;
    chartBox.addEventListener('pointerdown', function (e) {
      chartActive = true;
      e.stopPropagation();
      showAtClientX(e.clientX);
    });
    chartBox.addEventListener('pointermove', function (e) {
      if (!chartActive && e.pointerType === 'touch') return;
      e.stopPropagation();
      showAtClientX(e.clientX);
    });
    chartBox.addEventListener('pointerup', function (e) {
      chartActive = false;
      if (e && e.pointerType === 'touch') hideTip();
    });
    chartBox.addEventListener('pointerleave', function () { chartActive = false; hideTip(); });
    chartBox.addEventListener('pointercancel', function () { chartActive = false; hideTip(); });
  }
}
