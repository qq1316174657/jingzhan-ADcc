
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
  try {
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      var arr = new Uint8Array(12);
      window.crypto.getRandomValues(arr);
      for (var i = 0; i < arr.length; i++) {
        hex += ('0' + arr[i].toString(16)).slice(-2);
      }
    }
  } catch (eRnd) { typeof diagSwallow === 'function' && diagSwallow('17:24', eRnd); }
  while (hex.length < 24) {
    hex += Math.floor(Math.random() * 16).toString(16);
  }
  return 'sk-jz-' + hex.slice(0, 24);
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
      connectTimeoutSec: 0,
      firstByteTimeoutSec: 0,
      idleTimeoutSec: 0,
      bodyTimeoutSec: 0,
      modelPolicies: [],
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

function applyGwStationStatsWriteback(stStatsMap) {
  if (!stStatsMap || typeof stStatsMap !== 'object') return;
  gwRuntime.stationStats = stStatsMap;
  /* Rust 键为 stId::acctId、值含 stId/acctId/selfTest；兼容旧键 stId（无 acctId 时记活跃账号） */
  var bySt = {};
  Object.keys(stStatsMap).forEach(function (k) {
    var gs = stStatsMap[k];
    if (!gs || typeof gs !== 'object') return;
    var sid = gs.stId || (k.indexOf('::') >= 0 ? k.split('::')[0] : k);
    if (!sid) return;
    if (!bySt[sid]) bySt[sid] = [];
    bySt[sid].push(gs);
  });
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
        lastAt: Number(dispGs.lastAt) || 0, lastStatus: Number(dispGs.lastStatus) || 0, lastModel: dispGs.lastModel || ''
      };
    } else if (st._gwStat) { delete st._gwStat; }
    list.forEach(function (gs) {
      if (!(gs.totalReq > 0)) return;
      var actId = gs.acctId || activeId;
      /* 自检失败不摘模型：selfTest 标记的失败不写 fail 健康（成功照记） */
      var selfTestOnly = !!(gs.selfTest || gs.selfTestOnly || gs.lastSelfTest);
      /* 最终包C：网关真实上游失败回写健康（降权），仅对明确上游/鉴权/模型不可用失败（401/402/404/502/503/504）降权，
         客户端取消（499）、输入过长/风控（400/422）或瞬时限流（429）绝不驱逐健康模型 7 天 */
      var _gwPenalizeStatus = gs.lastStatus >= 400 && (gs.lastStatus === 401 || gs.lastStatus === 402 || gs.lastStatus === 404
        || gs.lastStatus === 502 || gs.lastStatus === 503 || gs.lastStatus === 504);
      if (!selfTestOnly && _gwPenalizeStatus && gs.lastModel && typeof chatModelHealth === 'object' && chatModelHealth) {
        var _gwFailImg = (typeof modelKindOf === 'function' && modelKindOf(gs.lastModel).kind === 'image')
          || (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(gs.lastModel));
        if (!_gwFailImg) {
          var fKey = st.id + '::' + actId + '::' + gs.lastModel;
          var prevF = chatModelHealth[fKey];
          if (!prevF || (Number(gs.lastAt) || 0) > (Number(prevF.at) || 0)) {
            chatModelHealth[fKey] = { ok: false, ms: 0, at: Number(gs.lastAt) || Date.now(), failCount: ((prevF && prevF.failCount) || 0) + 1, reason: '网关真实请求失败 HTTP ' + gs.lastStatus };
            if (typeof saveChatHealthStore === 'function') saveChatHealthStore();
          }
        }
      }
      /* P1 健康误记：最近一次请求失败时不许拿历史成功把模型标健康 */
      if (gs.okReq > 0 && gs.lastStatus >= 200 && gs.lastStatus < 300 && gs.lastModel) {
        var _gwIsImg = (typeof modelKindOf === 'function' && modelKindOf(gs.lastModel).kind === 'image')
          || (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(gs.lastModel));
        if (_gwIsImg && typeof drawModelHealth === 'object' && drawModelHealth) {
          /* 网关生图真成功＝画图已验证：记 drawModelHealth，onlyVerified 载荷据此导出 */
          var dKey = st.id + '::' + actId + '::' + gs.lastModel;
          var prevD = drawModelHealth[dKey];
          if (!prevD || (Number(gs.lastAt) || 0) > (Number(prevD.at) || 0)) {
            drawModelHealth[dKey] = { ok: true, at: Number(gs.lastAt) || Date.now(), respOnly: !!(prevD && prevD.respOnly), viaGateway: true };
            if (typeof saveChatHealthStore === 'function') saveChatHealthStore();
          }
        } else if (!_gwIsImg && typeof chatModelHealth === 'object' && chatModelHealth) {
          var hKey = st.id + '::' + actId + '::' + gs.lastModel;
          var prevH = chatModelHealth[hKey];
          if (!prevH || (Number(gs.lastAt) || 0) > (Number(prevH.at) || 0)) {
            chatModelHealth[hKey] = { ok: true, ms: Number(gs.ewmaMs) || 0, at: Number(gs.lastAt) || Date.now(), failCount: 0, reason: '' };
            if (typeof saveChatHealthStore === 'function') saveChatHealthStore();
          }
        }
      }
    });
  });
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
      var latSum = 0, latCnt = 0;

      var _gwVerifyTtlMs = 7 * 24 * 3600 * 1000;
      var expiredLowSet = {};
      if (vmap && typeof vmap === 'object') {
        Object.keys(vmap).forEach(function (mName) {
          if (isDeletedM(mName)) return;
          if (hasCatalog && !catLowSet[String(mName).toLowerCase()]) return;
          var rec = vmap[mName];
          if (!rec) return;
          var mLow = String(mName).toLowerCase();
          if (rec.ok) {
            /* ok 查 at 7 天 TTL；无 at 的旧记录保留兼容，过期 ok 不再算已验证 */
            var recAt = Number(rec.at) || 0;
            if (recAt && (Date.now() - recAt) > _gwVerifyTtlMs) { expiredLowSet[mLow] = true; return; }
            if (!okSet[mLow]) { okSet[mLow] = true; okModels.push(mName); }
            if (rec.ms > 0) { latSum += Number(rec.ms); latCnt++; }
          } else if (!rec.skipped) {
            failSet[mLow] = true;
          }
          /* skipped 不进 failSet、不覆盖旧 ok（cs/lastOk/健康记录照常保留） */
        });
      }
      if (cs && cs.ok && cs.model && !isDeletedM(cs.model) && (!hasCatalog || catLowSet[String(cs.model).toLowerCase()])) {
        /* cs.ok 同守 7 天 TTL，且不得覆盖更新的 vmap fail；cs 更新时才翻案并清 fail */
        var csAt = Number(cs.at) || 0;
        var csExpired = !!(csAt && (Date.now() - csAt) > _gwVerifyTtlMs);
        var csLow = String(cs.model).toLowerCase();
        var csVRec = vmap ? vmap[cs.model] : null;
        var csFailNewer = !!(csVRec && !csVRec.ok && !csVRec.skipped
          && !(csAt > (Number(csVRec.at) || 0)));
        if (!csExpired && !csFailNewer) {
          if (!okSet[csLow]) { okSet[csLow] = true; okModels.push(cs.model); }
          delete failSet[csLow];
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
         最近失败按时间新旧覆盖旧验证记录，进 okModels/failSet 排序降权 */
      if (typeof chatModelHealth === 'object' && chatModelHealth) {
        catalog.forEach(function (m) {
          var hRec = chatModelHealth[st.id + '::' + (a.id || 'default') + '::' + m];
          if (!hRec || !hRec.at || (Date.now() - Number(hRec.at)) > 7 * 24 * 3600 * 1000) return;
          var vRec = vmap ? vmap[m] : null;
          if (vRec && !vRec.skipped && vRec.at && Number(vRec.at) > Number(hRec.at)) return;
          var mLowH = String(m).toLowerCase();
          if (hRec.ok) { if (!okSet[mLowH]) { okSet[mLowH] = true; okModels.push(m); } delete failSet[mLowH]; }
          else { failSet[mLowH] = true; if (okSet[mLowH]) { delete okSet[mLowH]; okModels = okModels.filter(function (x) { return String(x).toLowerCase() !== mLowH; }); } }
        });
      }
      var isGwImgM = function (m) {
        if (typeof modelKindOf === 'function' && modelKindOf(m).kind === 'image') return true;
        if (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(m)) return true;
        return false;
      };
      var imageCatalog = catalog.filter(function (m) {
        return !isDeletedM(m) && !failSet[String(m).toLowerCase()] && isGwImgM(m);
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
        var drawOk = !!(dh && dh.ok === true && (!dh.at || (Date.now() - Number(dh.at)) < 7 * 24 * 3600 * 1000));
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
      var nonFailedCatalog = chatCatalog.filter(function (m) { return !failSet[String(m).toLowerCase()]; });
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
  var sh = document.getElementById('gatewaySheet');
  if (sh && sh.classList.contains('open')) {
    renderGatewaySheetBody();
  }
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
  connectTimeoutSec: Number(gwCfg.connectTimeoutSec) || 0,
  firstByteTimeoutSec: Number(gwCfg.firstByteTimeoutSec) || 0,
  idleTimeoutSec: Number(gwCfg.idleTimeoutSec) || 0,
  bodyTimeoutSec: Number(gwCfg.bodyTimeoutSec) || 0,
  routes: routes,
  modelPolicies: Array.isArray(gwCfg.modelPolicies) ? gwCfg.modelPolicies : [],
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
    gwRuntime.allowLan = !!res.allowLan;
    gwRuntime.lanTls = !!res.lanTls;
    if (typeof res.tlsFingerprint === 'string' && res.tlsFingerprint) { gwCfg.tlsFingerprint = res.tlsFingerprint; saveGwCfg(); }
    gwRuntime.autoModels = Number(res.autoModels) || 0;
    gwRuntime.providerModels = Number(res.providerModels) || 0;
    gwRuntime.routeCount = res.routeCount == null ? routes.length : Number(res.routeCount) || 0;
    gwRuntime._syncOk = true;
    syncGwUiAll();
    if (!silent) {
      tipMsg('本地聚合网关已启动（端口 ' + gwRuntime.port + (gwCfg.allowLan ? ' · 局域网可用' : '') + '）');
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
function startOrRestartGatewayAsync(silent) {
  ++_gwLifecycleGen;
  return queueGatewayMutation(function () { return runGatewayStart(silent); });
}
async function runGatewayStart(silent) {
  ensureGwInit();
  if (typeof isAppLockedNow === 'function' && isAppLockedNow()) {
    _gwDeferredUntilUnlock = true;
    return false;
  }
  if (!hasNativeGateway()) return startOrRestartGateway(silent);
  var routes = buildGatewayRoutesPayload();
  refreshGwLanIps(false);
  var res = await callNativeGatewayAsync('gateway_start', buildGatewayStartPayload(routes));
  var stAfter = (res && res.ok) ? null : await callNativeGatewayAsync('gateway_status', {});
  return applyGatewayStartResult(res, routes, silent, stAfter);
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
    connectTimeoutSec: Number(gwCfg.connectTimeoutSec) || 0,
    firstByteTimeoutSec: Number(gwCfg.firstByteTimeoutSec) || 0,
    idleTimeoutSec: Number(gwCfg.idleTimeoutSec) || 0,
    bodyTimeoutSec: Number(gwCfg.bodyTimeoutSec) || 0,
    routes: routes,
    modelPolicies: Array.isArray(gwCfg.modelPolicies) ? gwCfg.modelPolicies : [],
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
    gwRuntime.learnedCount = Number(st.learnedCount) || 0;
    gwRuntime.logs = Array.isArray(st.logs) ? st.logs : [];
    gwRuntime.clientUsage = (st.clientUsage && typeof st.clientUsage === 'object') ? st.clientUsage : {};
    if (st.stationStats && typeof st.stationStats === 'object') applyGwStationStatsWriteback(st.stationStats);
    if (Array.isArray(st.externalCheckinAcks) && st.externalCheckinAcks.length) {
      applyGwExternalCheckinAcks(st.externalCheckinAcks);
    }
  }
  if (!(st && st.ok)) {
  var gwStatusStaleAt = gwRuntime._statusOkAt || Date.now();
  gwRuntime._statusStaleAt = gwStatusStaleAt;
  }
  if (opts.logsOnly) { renderGatewayLogs(); renderGwClients(); }
  else syncGwUiAll();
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

function toggleGwKeyReveal() {
  gwKeyRevealed = !gwKeyRevealed;
  renderGatewaySheetBody();
}

async function resetGwApiKey() {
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
function copyGwApiKey() { gwCopyString(gwCfg.apiKey, '已复制本地网关密钥'); }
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
  var maxId = _gwLastExtAckId;
  acks.forEach(function (ack) {
    if (!ack || !ack.origin) return;
    var aidNum = Number(ack.id) || 0;
    if (aidNum > maxId) maxId = aidNum;
    if (aidNum > 0 && aidNum <= _gwLastExtAckId) return;
    var ackAt = Number(ack.at) || 0;
    if (ackAt <= 0) return;
    var tgtOrigin = originOf(upHttps(String(ack.origin).trim()));
    if (!tgtOrigin) return;
    stations.forEach(function (st) {
      if (!st) return;
      var s1 = siteOrigin(st);
      var s2 = st.apiHost ? originOf(upHttps(st.apiHost)) : '';
      var s3 = st.webUrl ? originOf(upHttps(st.webUrl)) : '';
      if (s1 !== tgtOrigin && s2 !== tgtOrigin && s3 !== tgtOrigin) return;
      var actA = activeAcctOf(st);
      if (!actA || isCheckinDisabled(st, actA) || acctCheckinToday(st, actA)) return;
      if (typeof isAcctCheckinBusy === 'function' && isAcctCheckinBusy(st, actA)) return;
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
  });
  _gwLastExtAckId = maxId;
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
    '  const d0 = new Date();',
    '  const DAY_KEY = "jz_ck_synced_" + d0.getFullYear() + "-" + String(d0.getMonth() + 1).padStart(2, "0") + "-" + String(d0.getDate()).padStart(2, "0");',
    '  const DONE_RE = /^(?:今日已签到|今天已签到|今日已领取|今日已领|已完成今日签到|已签到|已领取|签到成功|领取成功|already\\s*(?:checked\\s*in|claimed))/i;',
    '  const NEG_RE = /未签到|未领取|尚未|还没有|昨日|昨天|历史|记录|明细|公告|规则|说明|未到账|失败|not\\s+(?:checked|claimed)/i;',
    '  let inFlight = false, lastTry = 0, scanTimer = null;',
    '  function notifyMirror() {',
    '    if (sessionStorage.getItem(DAY_KEY) || inFlight) return;',
    '    if (Date.now() - lastTry < 15000) return;',
    '    inFlight = true; lastTry = Date.now();',
    '    GM_xmlhttpRequest({',
    '      method: "POST", url: ENDPOINT, timeout: 5000,',
    '      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + SYNC_KEY },',
    '      data: JSON.stringify({ origin: location.origin, source: "chrome-tm" }),',
    '      onload: (res) => { inFlight = false; if (res && res.status >= 200 && res.status < 300) sessionStorage.setItem(DAY_KEY, "1"); },',
    '      onerror: () => { inFlight = false; },',
    '      ontimeout: () => { inFlight = false; }',
    '    });',
    '  }',
    '  function scan() {',
    '    if (sessionStorage.getItem(DAY_KEY)) return;',
    '    const btns = document.querySelectorAll("button,[role=button],.el-button,.ant-btn,.n-button");',
    '    for (const b of btns) {',
    '      const t = (b.innerText || b.textContent || "").replace(/\\s+/g, " ").trim();',
    '      if (t.length > 0 && t.length <= 24 && !NEG_RE.test(t) && DONE_RE.test(t) && (b.disabled || b.getAttribute("aria-disabled") === "true" || /^(?:今日|今天)?已(?:签到|领取|领)/.test(t))) { notifyMirror(); return; }',
    '    }',
    '  }',
    '  function schedScan() {',
    '    if (sessionStorage.getItem(DAY_KEY)) return;',
    '    if (scanTimer) clearTimeout(scanTimer);',
    '    scanTimer = setTimeout(() => { scanTimer = null; scan(); }, 600);',
    '  }',
    '  setTimeout(scan, 1500);',
    '  new MutationObserver(schedScan).observe(document.documentElement, { childList: true, subtree: true });',
    '})();'
  ].join('\n');
  gwCopyString(script, '已复制 Chrome 油猴同步脚本（含网关主密钥，请妥善保管）');
}

function copyGwClientConfig() {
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

function setGwModelView(mode) {
  gwModelViewMode = (mode === 'provider') ? 'provider' : 'auto';
  renderGatewayModelsPreview();
  Array.prototype.forEach.call(document.querySelectorAll('#gwModelViewSeg .gw-tab-btn'), function (b) {
    b.classList.toggle('on', b.getAttribute('data-mv') === gwModelViewMode);
  });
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
  _gwLastLogSig = '';
  applyGwStationStatsWriteback({});
  renderGatewayLogs();
  tipMsg('已清空转发日志并重置站点冷却');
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

function renderGatewayModelsPreview() {
  var box = document.getElementById('gwModelsPreviewList');
  if (!box) return;
  var routes = buildGatewayRoutesPayload();
  var sum = summarizeGwRouteGroups(routes);
  var proxyErrHtml = stations.filter(function (st) { return st && st._gwProxyError; })
    .map(function (st) { return '<div class="gw-empty">⚠ ' + esc(st.name || st.id) + '：' + esc(st._gwProxyError) + '</div>'; }).join('');
  if (!sum.providers.length) {
    box.innerHTML = proxyErrHtml + '<div class="gw-empty">' + (gwCfg.onlyVerified
      ? '暂无已验证模型可暴露（「仅已验证」开启时只导出真验证过的模型：聊天模型先测通、画图模型在助手里成功画一次图即记为已验证；也可关闭该开关导出全部）'
      : '暂无可暴露模型，请先在站点拉取模型并配置有效 API 密钥') + '</div>';
    return;
  }
  if (gwModelViewMode === 'auto') {
    var html = sum.providers.length >= 2 ? ('<div class="gw-mdl-row" onclick="copyModelName(\'auto\', \'已复制全局智能模型 auto\')">' +
      '<div class="gw-mdl-main"><span class="gw-mdl-id">auto</span><span class="mini-pill ok">全站智能</span></div>' +
      '<span class="gw-mdl-meta">' + routes.length + ' 通道</span>' +
    '</div>') : '';
    if (!sum.groupOrder.length) {
      html += '<div class="gw-more-note">暂无 ≥2 站共有的同名模型（单站模型不加入 auto/，请切至「站点级」复制直连模型 ID）</div>';
    }
    var cap = Math.min(sum.groupOrder.length, 40);
    for (var i = 0; i < cap; i++) {
      var m = sum.groupOrder[i];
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
    if (sum.groupOrder.length > cap) {
      html += '<div class="gw-more-note">其余 ' + (sum.groupOrder.length - cap) + ' 个 auto/ 模型同样可通过 /v1/models 获取</div>';
    }
    box.innerHTML = proxyErrHtml + html;
  } else {
    var pCap = Math.min(sum.providers.length, 50);
    var pHtml = '';
    for (var pi = 0; pi < pCap; pi++) {
      var it = sum.providers[pi];
      pHtml += '<div class="gw-mdl-row" onclick="copyModelName(\'' + escJs(it.id) + '\',\'已复制 ' + escJs(it.id) + '\')">' +
        '<div class="gw-mdl-main"><span class="gw-mdl-id">' + esc(it.id) + '</span>' + (((typeof modelKindOf === 'function' && modelKindOf(it.model).kind === 'image') || (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(it.model))) ? '<span class="mini-pill info">🎨画图</span>' : '') + '</div>' +
        '<span class="gw-mdl-meta">' + esc(it.stName) + (it.verified ? ' ✓' : '') + '</span>' +
      '</div>';
    }
    if (sum.providers.length > pCap) {
      pHtml += '<div class="gw-more-note">共 ' + sum.providers.length + ' 条站点级模型 ID，均已通过 /v1/models 暴露</div>';
    }
    box.innerHTML = proxyErrHtml + pHtml;
  }
}

function renderGatewayLogs() {
  var statEl = document.getElementById('gwStatSummary');
  if (statEl) {
    statEl.textContent = gwRuntime.totalRequests + ' 请求 · ' + gwRuntime.okRequests + ' 成功' +
      (gwRuntime.failoverCount ? (' · ' + gwRuntime.failoverCount + ' 切站') : '') +
      (gwRuntime.translatedCount ? (' · ' + gwRuntime.translatedCount + ' 互译') : '') +
      (gwRuntime.breakerOpenCount ? (' · ' + gwRuntime.breakerOpenCount + ' 熔断') : '') +
      (gwRuntime.learnedCount ? (' · ' + gwRuntime.learnedCount + ' 端点缓存') : '');
  }
  var box = document.getElementById('gwLogsList');
  if (!box) return;
  var logs = gwRuntime.logs || [];
  var sig = logs.length ? (logs.length + '|' + (logs[0].at || 0) + '|' + (logs[0].status || 0) + '|' + (logs[0].ttftMs || 0) + '|' + (logs[0].totalTokens || 0) + '|' + (logs[0].attempts || '')) : 'empty';
  if (_gwLastLogSig === sig && box.innerHTML) return;
  _gwLastLogSig = sig;
  if (!logs.length) {
    box.innerHTML = '<div class="gw-empty">暂无转发记录 · 开启网关后由外部客户端发起调用即会实时记录</div>';
    return;
  }
  var cap = Math.min(logs.length, 20);
  var html = '';
  for (var i = 0; i < cap; i++) {
    var lg = logs[i];
    var ok = lg.status >= 200 && lg.status < 300;
    var tags = '';
    if (lg.translated) tags += '<span class="mini-pill info">跨协议</span>';
    if (lg.failoverUsed) tags += '<span class="mini-pill warn">自动切站</span>';
    if (lg.affinityHit) tags += '<span class="mini-pill ok">缓存亲和</span>';
    if (lg.stream) tags += '<span class="mini-pill">流式</span>';
    if (lg.policyUsed) tags += '<span class="mini-pill">' + esc(lg.policyUsed) + '</span>';
    if (lg.clientName && lg.clientName !== 'master') tags += '<span class="mini-pill info">' + esc(lg.clientName) + '</span>';
    var detailParts = [fmtTime(lg.at), lg.attempts || lg.stationName || ''];
    if (Number(lg.ttftMs) > 0) detailParts.push('TTFT ' + fmtLatencyMs(lg.ttftMs));
    detailParts.push('总 ' + fmtLatencyMs(lg.ms || 0));
    if (Number(lg.totalTokens) > 0) {
      detailParts.push('用量 ' + Number(lg.promptTokens || 0) + '/' + Number(lg.completionTokens || 0) + ' tok');
    }
    var foLine = lg.failoverReason ? ('<div class="gw-rule-meta">回退链：' + esc(lg.failoverReason) + '</div>') : '';
    html += '<div class="gw-log-row">' +
      '<div class="gw-log-top">' +
        '<span class="gw-log-mdl">' + esc(lg.requestedModel || lg.actualModel || '') + '</span>' +
        '<span class="mini-pill ' + (ok ? 'ok' : 'err') + '">' + (lg.status || 'ERR') + '</span>' +
      '</div>' +
      '<div class="gw-log-sub">' +
        '<span>' + esc(detailParts.filter(Boolean).join(' · ')) + '</span>' +
        '<span class="gw-log-tags">' + tags + '</span>' +
      '</div>' + foLine +
    '</div>';
  }
  box.innerHTML = html;
}

function renderGatewaySheetBody() {
  var cbEn = document.getElementById('gwOptEnabled');
  if (cbEn) cbEn.checked = !!gwRuntime.running || (!hasNativeGateway() && !!gwCfg.enabled);
  var cbLan = document.getElementById('gwOptLan');
  if (cbLan) cbLan.checked = !!gwCfg.allowLan;
  var cbTls = document.getElementById('gwOptLanTls');
  if (cbTls) cbTls.checked = !!gwCfg.lanTls;
  var fpEl = document.getElementById('gwTlsFingerprint');
  if (fpEl) fpEl.textContent = gwCfg.tlsFingerprint ? ('证书指纹 (SHA-256)：' + gwCfg.tlsFingerprint) : '证书指纹：开启并启动网关后显示';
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
  Array.prototype.forEach.call(document.querySelectorAll('#gwStrategySeg .gw-seg-btn'), function (b) {
    b.classList.toggle('on', b.getAttribute('data-st') === gwCfg.strategy); b.setAttribute('aria-pressed', b.getAttribute('data-st') === gwCfg.strategy ? 'true' : 'false');
  });
  var cbCp = document.getElementById('gwOptCrossProto');
  if (cbCp) cbCp.checked = !!gwCfg.crossProtocol;
  var cbOk = document.getElementById('gwOptOnlyOk');
  if (cbOk) cbOk.checked = !!gwCfg.onlyVerified;
  var cbAf = document.getElementById('gwOptAffinity');
  if (cbAf) cbAf.checked = !!gwCfg.affinity;
  var cbAc = document.getElementById('gwOptAutoCont');
  if (cbAc) cbAc.checked = !!gwCfg.autoContinue;
  var setToInp = function (id, val) {
    var el = document.getElementById(id);
    if (el && document.activeElement !== el) el.value = String(Number(val) || 0);
  };
  setToInp('gwOptToConnect', gwCfg.connectTimeoutSec);
  setToInp('gwOptToFirst', gwCfg.firstByteTimeoutSec);
  setToInp('gwOptToIdle', gwCfg.idleTimeoutSec);
  setToInp('gwOptToBody', gwCfg.bodyTimeoutSec);
  Array.prototype.forEach.call(document.querySelectorAll('#gwModelViewSeg .gw-tab-btn'), function (b) {
    b.classList.toggle('on', b.getAttribute('data-mv') === gwModelViewMode);
  });
  renderGatewayModelsPreview();
  renderGwModelPolicies();
  renderGwClients();
  renderGatewayLogs();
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

/* ---------- 4.2.0-03 客户端独立密钥、权限与预算管理 ---------- */
function genGwClientKey() {
  var chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  var arr = new Uint8Array(28);
  if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
  else for (var i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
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

function openGatewaySheet() {
  ensureGwInit();
  gwKeyRevealed = false;
  _gwLastLogSig = '';
  var echo = document.getElementById('gwSelfTestEcho');
  if (echo && !_gwSelfTestRunning) echo.style.display = 'none';
  renderGatewaySheetBody();
  openSheet2('gateway');
  // 弹窗先显示，再通过原生桥获取网卡列表。快速关闭时取消这次读取。
  requestAnimationFrame(function () {
    setTimeout(function () {
      var sh = document.getElementById('gatewaySheet');
      if (!sh || !sh.classList.contains('open')) return;
      refreshGwLanIps(false);
      refreshGwRuntimeStatusAsync(false).then(function () {
        if (gwRuntime.running) syncGatewayRoutesNow();
      });
    }, 0);
  });
  if (_gwPollTimer) clearInterval(_gwPollTimer);
  _gwPollTimer = setInterval(function () {
    var sh = document.getElementById('gatewaySheet');
    if (!sh || !sh.classList.contains('open')) {
      clearInterval(_gwPollTimer); _gwPollTimer = null;
      return;
    }
    if (gwRuntime.running) refreshGwRuntimeStatusAsync(false, { logsOnly: true });
  }, 2500);
}

function closeGatewaySheet() {
  if (_gwPollTimer) { clearInterval(_gwPollTimer); _gwPollTimer = null; }
  if (_gwSelfTestRunning) {
    _gwSelfTestGen++;
    _gwSelfTestRunning = false;
    _gwSelfTestSetBtn(false);
    callNativeGatewayAsync('gateway_self_test_cancel', {});
  }
  closeSheet2('gateway');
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
