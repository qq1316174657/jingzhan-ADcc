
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
  } catch (eRnd) {}
  while (hex.length < 24) {
    hex += Math.floor(Math.random() * 16).toString(16);
  }
  return 'sk-jz-' + hex.slice(0, 24);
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
      apiKey: '',
      strategy: 'smart',
      onlyVerified: true,
      affinity: true,
      failover: true,
      crossProtocol: true,
      autoContinue: false,
      connectTimeoutSec: 0,
      firstByteTimeoutSec: 0,
      idleTimeoutSec: 0,
      bodyTimeoutSec: 0
    };
  }
  if (!gwRuntime || typeof gwRuntime !== 'object') {
    gwRuntime = {
      running: false,
      port: 18080,
      allowLan: false,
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
        if (typeof o.apiKey === 'string' && o.apiKey.trim().length >= 16) gwCfg.apiKey = o.apiKey.trim(); /* P1 下限 16 位，旧短密钥自动重新生成 */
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
      }
    }
  } catch (eLg) {}
  if (!gwCfg.apiKey) {
    gwCfg.apiKey = genLocalGwKey();
    saveGwCfg();
  }
}

ensureGwInit();

function saveGwCfg() {
  ensureGwInit();
  try { localStorage.setItem(GW_CFG_LS, JSON.stringify(gwCfg)); } catch (eSg) {}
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
    } catch (eIp) {}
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
  return ip ? ('http://' + ip + ':' + p + '/v1') : '';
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
  for (var i = 0; i < ks.length; i++) {
    var k = String(ks[i] || '').trim();
    if (!k || isNoKeySentinel(k) || seen[k]) continue;
    seen[k] = true;
    var m = meta[i];
    if (m && m.state === 'ok' && m.grade === 'callable') buckets[0].push(k);
    else if (m && m.state === 'ok') buckets[1].push(k);
    else if (!m || m.state !== 'rejected') buckets[2].push(k);
    else buckets[3].push(k);
  }
  return buckets[0].concat(buckets[1], buckets[2], buckets[3]).slice(0, 8);
}

function pickBestGatewayKey(cred, ks) {
  var ordered = orderGatewayKeys(cred, ks);
  return ordered.length ? ordered[0] : '';
}

function applyGwStationStatsWriteback(stStatsMap) {
  if (!stStatsMap || typeof stStatsMap !== 'object') return;
  gwRuntime.stationStats = stStatsMap;
  stations.forEach(function (st) {
    if (!st || !st.id) return;
    var gs = stStatsMap[st.id];
    if (gs && gs.totalReq > 0) {
      st._gwStat = {
        totalReq: Number(gs.totalReq) || 0, okReq: Number(gs.okReq) || 0, failReq: Number(gs.failReq) || 0,
        translatedReq: Number(gs.translatedReq) || 0, promptTokens: Number(gs.promptTokens) || 0,
        completionTokens: Number(gs.completionTokens) || 0, ewmaMs: Number(gs.ewmaMs) || 0,
        lastAt: Number(gs.lastAt) || 0, lastStatus: Number(gs.lastStatus) || 0, lastModel: gs.lastModel || ''
      };
      /* P1 健康误记：最近一次请求失败时不许拿历史成功把模型标健康 */
      if (gs.okReq > 0 && gs.lastStatus >= 200 && gs.lastStatus < 300 && gs.lastModel && typeof chatModelHealth === 'object' && chatModelHealth) {
        var actId = st.activeAcctId || 'default';
        var hKey = st.id + '::' + actId + '::' + gs.lastModel;
        var prevH = chatModelHealth[hKey];
        if (!prevH || (Number(gs.lastAt) || 0) > (Number(prevH.at) || 0)) {
          chatModelHealth[hKey] = { ok: true, ms: Number(gs.ewmaMs) || 0, at: Number(gs.lastAt) || Date.now(), failCount: 0, reason: '' };
        }
      }
    } else if (st._gwStat) { delete st._gwStat; }
  });
}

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
    if (_px.mode === 'direct') _proxySpec = 'direct';
    else if ((_px.mode === 'http' || _px.mode === 'socks') && _px.host && Number(_px.port) > 0 && Number(_px.port) <= 65535) {
      var _pxHost = String(_px.host).trim();
      if (_pxHost.indexOf(':') >= 0 && _pxHost.charAt(0) !== '[') _pxHost = '[' + _pxHost + ']';
      _proxySpec = (_px.mode === 'socks' ? 'socks5h://' : 'http://') + _pxHost + ':' + Number(_px.port);
    }
    var _baseHost = '';
    try { _baseHost = new URL(base).hostname.toLowerCase(); } catch (eBh) {}
    var _allowPrivate = _baseHost === 'localhost' || /\.localhost$/.test(_baseHost) || _baseHost === '::1'
      || /^127\./.test(_baseHost) || /^10\./.test(_baseHost) || /^192\.168\./.test(_baseHost)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(_baseHost) || /^169\.254\./.test(_baseHost);
    accts.forEach(function (a, aIdx) {
      if (!a) return;
      if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, a)) return;
      if (typeof isAcctBanned === 'function' && isAcctBanned(st, a)) return;
      var cred = getCredReadOnly(st, a) || {};
      var noKeyOk = typeof stationNoKeyAllowed === 'function' && stationNoKeyAllowed(st);
      var ks = callKeysOf(cred, st);
      if (!ks.length && !noKeyOk) return;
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
      addDel(a.deletedModels);
      if (a.id === st.activeAcctId || a.deletedModels === undefined) addDel(st.deletedModels);
      var isDeletedM = function (m) {
        var dl = String(m || '').trim().toLowerCase();
        return !dl || !!deletedLowSet[dl];
      };
      var rawCatalog = (Array.isArray(a.models) && a.models.length) ? a.models.slice()
        : ((Array.isArray(st.models) && st.models.length) ? st.models.slice() : []);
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

      if (vmap && typeof vmap === 'object') {
        Object.keys(vmap).forEach(function (mName) {
          if (isDeletedM(mName)) return;
          if (hasCatalog && !catLowSet[String(mName).toLowerCase()]) return;
          var rec = vmap[mName];
          if (!rec) return;
          if (rec.ok) {
            if (!okSet[mName]) { okSet[mName] = true; okModels.push(mName); }
            if (rec.ms > 0) { latSum += Number(rec.ms); latCnt++; }
          } else if (!rec.skipped) {
            failSet[mName] = true;
          }
        });
      }
      if (cs && cs.ok && cs.model && !isDeletedM(cs.model) && (!hasCatalog || catLowSet[String(cs.model).toLowerCase()])) {
        if (!okSet[cs.model]) { okSet[cs.model] = true; okModels.push(cs.model); }
        if (cs.ms > 0) { latSum += Number(cs.ms); latCnt++; }
      }
      if (a.lastOkModel && !isDeletedM(a.lastOkModel) && (!hasCatalog || catLowSet[String(a.lastOkModel).toLowerCase()]) && !okSet[a.lastOkModel] && !failSet[a.lastOkModel]) {
        okSet[a.lastOkModel] = true;
        okModels.push(a.lastOkModel);
      }
      var isGwImgM = function (m) {
        if (typeof modelKindOf === 'function' && modelKindOf(m).kind === 'image') return true;
        if (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(m)) return true;
        return false;
      };
      var imageCatalog = catalog.filter(function (m) {
        return !isDeletedM(m) && !failSet[m] && isGwImgM(m);
      });
      var chatCatalog = catalog.filter(function (m) {
        if (isDeletedM(m) || isGwImgM(m)) return false;
        var k = (typeof modelKindOf === 'function') ? modelKindOf(m).kind : 'chat';
        return k === 'chat' || k === 'embedding';
      });
      var nonFailedCatalog = chatCatalog.filter(function (m) { return !failSet[m]; });
      var activeModels = [];
      if (gwCfg.onlyVerified) {
        /* P1 onlyVerified 无已验证不得暴露全部：此前站点连通（cs.ok）就把
           整个未失败目录全导出，且全局无验证时 fallbackRoutes 全量兜底，
           等于开关开着反而全暴露。现只导出真验证过的模型（okModels），
           没有就该账号不进路由，宁可 /v1/models 为空也不假装已验证。 */
        activeModels = okModels.slice();
      } else {
        activeModels = nonFailedCatalog.length ? nonFailedCatalog.slice() : chatCatalog.slice();
        okModels.forEach(function (m) { if (!isDeletedM(m) && activeModels.indexOf(m) < 0) activeModels.unshift(m); });
      }
      /* P1 画图模型不得一律导出：onlyVerified 时画图模型同样须有真验证
         记录（okSet，探针 skipped 自测不算）才导出；关闭 onlyVerified 时
         才导出未失败/未删除的画图模型供生图接口调用。 */
      var actLowSet = {};
      activeModels.forEach(function (m) { actLowSet[String(m).toLowerCase()] = true; });
      imageCatalog.forEach(function (im) {
        if (gwCfg.onlyVerified && !okSet[im]) return;
        var il = String(im).toLowerCase();
        if (!actLowSet[il]) { actLowSet[il] = true; activeModels.push(im); }
      });
      activeModels = activeModels.filter(function (m) { return !isDeletedM(m); });
      var latMs = latCnt > 0 ? Math.round(latSum / latCnt) : ((cs && cs.ms > 0) ? Math.round(cs.ms) : 0);
      var dispName = accts.length > 1 ? (st.name + '·' + (a.label || (aIdx === 0 ? '主号' : ('小号' + aIdx)))) : st.name;
      var slug = accts.length > 1 ? (gwSlugOf(st) + '-' + (aIdx + 1)) : gwSlugOf(st);
      var entryBase = {
        stId: st.id,
        stName: dispName,
        acctId: a.id || 'default',
        providerSlug: slug,
        apiBase: base,
        proxySpec: _proxySpec,
        allowPrivate: _allowPrivate,
        allowNoKey: !!noKeyOk,
        costTier: typeof stationCostTierOf === 'function' ? stationCostTierOf(st) : 1,
        apiKey: (function () { var bestK = pickBestGatewayKey(cred, ks); return isNoKeySentinel(bestK) ? '' : bestK; })(),
        apiKeys: orderGatewayKeys(cred, ks),
        okModels: okModels,
        deletedModels: deletedList,
        latencyMs: latMs,
        defaultUa: (typeof normalizeKnownClientUa === 'function' ? normalizeKnownClientUa(st.probeUa || '') : (st.probeUa || '')),
        probeShape: st.probeShape || '',
        probePath: st.probePath || '',
        probeCompat: st.probeCompat || '',
        veloera: !!st.veloera,
        uid: String(cred.userId || cred.webUserId || ''),
        customHeaders: custH,
        probeCache: (st.probeCache && typeof st.probeCache === 'object') ? st.probeCache : {}
      };
      if (activeModels.length) {
        routes.push(Object.assign({}, entryBase, { models: activeModels }));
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
  var groups = {};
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
  var routes = buildGatewayRoutesPayload();
  var sum = summarizeGwRouteGroups(routes);
  var autoCnt = sum.groupOrder.length;
  var on = !!gwRuntime.running || (!hasNativeGateway() && !!gwCfg.enabled);
  var statusTxt = on ? (gwCfg.allowLan ? '运行中 · 局域网已开' : '运行中 · 仅本机') : '已关闭';
  var badgeCls = on ? 'ok' : '';
  var localUrl = gwLocalBaseUrl();
  var lanUrl = gwLanBaseUrl();
  var bodyHtml = '';
  if (on) {
    bodyHtml =
      '<div class="gw-card-body">' +
        '<div class="gw-ep-row">' +
          '<span class="gw-ep-k">本机地址</span>' +
          '<code class="gw-ep-v">' + esc(localUrl) + '</code>' +
          '<button type="button" class="gw-mini-btn" onclick="event.stopPropagation();copyGwLocalUrl()">复制</button>' +
        '</div>' +
        (gwCfg.allowLan
          ? ('<div class="gw-ep-row">' +
              '<span class="gw-ep-k">局域网</span>' +
              '<code class="gw-ep-v">' + esc(lanUrl || '未检测到 Wi-Fi IP') + '</code>' +
              '<button type="button" class="gw-mini-btn" onclick="event.stopPropagation();copyGwLanUrl()">复制</button>' +
            '</div>')
          : '') +
        '<div class="gw-ep-row">' +
          '<span class="gw-ep-k">网关密钥</span>' +
          '<code class="gw-ep-v">' + esc(maskGwKey(gwCfg.apiKey)) + '</code>' +
          '<button type="button" class="gw-mini-btn" onclick="event.stopPropagation();copyGwApiKey()">复制</button>' +
        '</div>' +
        '<div class="gw-card-foot" role="button" tabindex="0" onclick="openGatewaySheet()">' +
          '<span class="gw-card-meta">auto/ ' + esc(gwCfg.strategy) + ' · ' + autoCnt + ' 聚合模型' + (gwRuntime.totalRequests ? (' · ' + gwRuntime.okRequests + ' 次转发') : '') + '</span>' +
          '<span class="gw-card-link">配置与路由 ›</span>' +
        '</div>' +
      '</div>';
  } else {
    bodyHtml =
      '<div class="gw-card-off-desc" role="button" tabindex="0" onclick="openGatewaySheet()">聚合全站可用模型为本地 URL 与密钥，支持 auto/ 智能路由、跨协议互译与局域网直连</div>';
  }
  return '<div id="gwToolsCard" class="gw-tools-card' + (on ? ' running' : '') + '">' +
    '<div class="gw-card-head" role="button" tabindex="0" onclick="openGatewaySheet()">' +
      '<span class="tool-ico' + (on ? ' ok' : '') + '">' + GW_SVG + '</span>' +
      '<div class="gw-card-title-wrap">' +
        '<div class="gw-card-title-row">' +
          '<span class="gw-card-title">本地聚合网关</span>' +
          '<span class="mini-pill ' + badgeCls + '">' + esc(statusTxt) + '</span>' +
        '</div>' +
        '<div class="gw-card-sub">' + (on ? ('端口 ' + gwCfg.port + ' · ' + routes.length + ' 条上游通道') : '点击查看配置、路由与日志') + '</div>' +
      '</div>' +
      '<label class="ar-sw" onclick="event.stopPropagation()"><input type="checkbox" id="gwCardToggle" onchange="onGwToggleEnabled(this.checked)"' + (on ? ' checked' : '') + '></label>' +
    '</div>' +
    bodyHtml +
  '</div>';
}

function syncGwUiAll() {
  ensureGwInit();
  var card = document.getElementById('gwToolsCard');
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
  var res = callNativeGateway('gateway_start', {
    port: gwCfg.port,
    allowLan: !!gwCfg.allowLan,
    apiKey: gwCfg.apiKey,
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
    routes: routes
  });
  if (res && res.ok) {
    /* 批二·通知权限：网关保活前台服务通知在 Android13+ 无
       POST_NOTIFICATIONS 时不可见, 用户无从知晓保活状态。
       手动启动时顺带请求(静默自启不弹)。 */
    if (!silent && window.MuseBridge && typeof MuseBridge.requestNotificationPermission === 'function'
        && typeof MuseBridge.hasNotificationPermission === 'function' && !MuseBridge.hasNotificationPermission()) {
      try { MuseBridge.requestNotificationPermission(); } catch (eNp) {}
    }
    gwRuntime.running = true;
    gwRuntime.port = Number(res.port) || gwCfg.port;
    gwRuntime.allowLan = !!res.allowLan;
    gwRuntime.autoModels = Number(res.autoModels) || 0;
    gwRuntime.providerModels = Number(res.providerModels) || 0;
    gwRuntime.routeCount = routes.length;
    syncGwUiAll();
    if (!silent) {
      tipMsg('本地聚合网关已启动（端口 ' + gwRuntime.port + (gwCfg.allowLan ? ' · 局域网可用' : '') + '）');
    }
    return true;
  }
  if (!(res && res.error === 'app_locked')) {
    gwCfg.enabled = false;
    saveGwCfg();
  } else {
    _gwDeferredUntilUnlock = true;
  }
  gwRuntime.running = false;
  syncGwUiAll();
  if (!silent) tipMsg((res && res.error) || '本地聚合网关启动失败', 3200);
  return false;
}

function stopGateway(silent) {
  ensureGwInit();
  var okStop = true;
  if (hasNativeGateway()) {
    var rStop = callNativeGateway('gateway_stop', {});
    okStop = !!(rStop && rStop.ok);
  }
  if (okStop) gwRuntime.running = false;
  syncGwUiAll();
  if (!silent) tipMsg(okStop ? '本地聚合网关已关闭' : '网关关闭失败，仍在运行');
  return okStop;
}

var _gwSyncInFlight = false, _gwSyncPending = false;
function syncGatewayRoutesNow() {
  ensureGwInit();
  if (!gwRuntime.running) return;
  if (typeof isAppLockedNow === 'function' && isAppLockedNow()) {
    _gwDeferredUntilUnlock = true;
    return;
  }
  /* 批二·网关同步冻屏：16 处调用方直调同步版, 全量 routes 构建+
     原生同步解析冻 JS 线程。现合并: 在途只记 pending, 完成后按
     最新配置再同步一次; 原生走 gatewayInvokeAsync pool 线程。 */
  if (_gwSyncInFlight) { _gwSyncPending = true; return; }
  var routes = buildGatewayRoutesPayload();
  if (!hasNativeGateway()) {
    gwRuntime.routeCount = routes.length;
    syncGwUiAll();
    return;
  }
  var payload = {
    apiKey: gwCfg.apiKey,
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
    routes: routes
  };
  var applyRes = function (res) {
    _gwSyncInFlight = false;
    if (res && res.ok) {
      gwRuntime._syncOk = true;
      gwRuntime.routeCount = Number(res.routeCount) || routes.length;
      gwRuntime.autoModels = Number(res.autoModels) || 0;
      gwRuntime.providerModels = Number(res.providerModels) || 0;
      syncGwUiAll();
    } else if (res && res.error === 'app_locked') {
      _gwDeferredUntilUnlock = true;
    } else { gwRuntime._syncOk = false; }
    if (_gwSyncPending) { _gwSyncPending = false; syncGatewayRoutesNow(); }
  };
  if (window.MuseBridge && typeof MuseBridge.gatewayInvokeAsync === 'function' && typeof callWsNative === 'function') {
    _gwSyncInFlight = true;
    callWsNative('gatewayInvokeAsync', ['gateway_sync_routes', JSON.stringify(payload)], null)
      .then(applyRes, function () { applyRes(null); });
  } else {
    applyRes(callNativeGateway('gateway_sync_routes', payload));
  }
}

function scheduleGatewayRouteSync() {
  ensureGwInit();
  if (!gwRuntime.running) return;
  if (_gwRouteSyncT) clearTimeout(_gwRouteSyncT);
  _gwRouteSyncT = setTimeout(function () {
    _gwRouteSyncT = null;
    syncGatewayRoutesNow();
  }, 800);
}

var _gwLastLogSig = '';
function refreshGwRuntimeStatus(showTip, opts) {
  ensureGwInit();
  opts = opts || {};
  if (!hasNativeGateway()) {
    if (!opts.logsOnly) syncGwUiAll();
    if (showTip) tipMsg('当前环境无原生网关，状态未刷新');
    return;
  }
  var st = callNativeGateway('gateway_status', {});
  if (st && st.ok) {
    gwRuntime.running = !!st.running;
    if (st.port) gwRuntime.port = Number(st.port);
    gwRuntime.allowLan = !!st.allowLan;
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
    if (st.stationStats && typeof st.stationStats === 'object') applyGwStationStatsWriteback(st.stationStats);
  }
  if (opts.logsOnly) renderGatewayLogs();
  else syncGwUiAll();
  if (showTip) tipMsg(st && st.ok ? '网关状态与日志已刷新' : '网关状态刷新失败，显示的是上次状态');
}

function onGwToggleEnabled(on) {
  gwCfg.enabled = !!on;
  saveGwCfg();
  doHaptic('tick');
  if (gwCfg.enabled) startOrRestartGateway(false);
  else stopGateway(false);
}

async function onGwToggleLan(on) {
  /* P1 LAN 明文提示：局域网走 HTTP 明文，网关密钥与对话内容同网段可见，开前明说 */
  if (on && typeof appConfirm === 'function') {
    var okLan = await appConfirm('局域网共享走 HTTP 明文传输：同一 Wi-Fi 下的其他设备可能看到网关密钥和对话内容。只在可信网络开启，公共 Wi-Fi 不要开。', { title: '开启局域网共享', okText: '仍要开启', danger: true });
    if (!okLan) { syncGwUiAll(); renderGatewaySheetBody(); return; }
  }
  gwCfg.allowLan = !!on;
  saveGwCfg();
  doHaptic('tick');
  refreshGwLanIps(false);
  if (gwCfg.enabled || gwRuntime.running) {
    startOrRestartGateway(false);
  } else {
    syncGwUiAll();
  }
}

function onGwPortChange(val) {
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
    startOrRestartGateway(false);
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
    var okReset = await appConfirm('重置后旧密钥将失效，所有已配置的客户端都要换新密钥。', { title: '重置网关密钥', okText: '重置', danger: true });
    if (!okReset) return;
  }
  gwCfg.apiKey = genLocalGwKey();
  gwKeyRevealed = true;
  saveGwCfg();
  doHaptic('tick');
  gwRuntime._syncOk = null;
  if (gwRuntime.running) syncGatewayRoutesNow();
  syncGwUiAll();
  if (!gwRuntime.running) tipMsg('新密钥已保存，网关下次启动时生效（旧密钥届时失效）');
  else if (gwRuntime._syncOk === false) tipMsg('新密钥已保存到本地，但同步运行中网关失败，旧密钥可能仍有效，请重启网关', 3600);
  else tipMsg('已重置网关密钥，旧密钥已失效，请更新各客户端配置');
}

function gwCopyString(str, okMsg) {
  if (!str) { tipMsg('暂无可复制内容'); return; }
  if (typeof copyModelName === 'function') {
    copyModelName(str, okMsg);
    return;
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(str).then(function () { tipMsg(okMsg); }, function () { tipMsg(okMsg); });
      return;
    }
  } catch (eC) {}
  tipMsg(okMsg);
}

function copyGwLocalUrl() { gwCopyString(gwLocalBaseUrl(), '已复制本机网关地址'); }
function copyGwLanUrl() {
  var u = gwLanBaseUrl();
  if (!u) { refreshGwLanIps(true); return; }
  gwCopyString(u, '已复制局域网网关地址');
}
function copyGwApiKey() { gwCopyString(gwCfg.apiKey, '已复制本地网关密钥'); }
function copyGwClientConfig() {
  var lines = [
    'Base URL (本机): ' + gwLocalBaseUrl(),
    gwCfg.allowLan && gwLanBaseUrl() ? ('Base URL (局域网): ' + gwLanBaseUrl()) : '',
    'API Key: ' + gwCfg.apiKey,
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

function onGwTimeoutsChange() {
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
  if (gwRuntime.running) syncGatewayRoutesNow();
  syncGwUiAll();
  tipMsg(gwRuntime.running && gwRuntime._syncOk === false ? '超时策略已保存到本地，同步网关失败未生效' : '超时策略已保存并生效');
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

function clearGwRuntimeLogs() {
  var rClr = hasNativeGateway() ? callNativeGateway('gateway_clear_logs', {}) : { ok: true };
  if (rClr && !rClr.ok) { tipMsg('清空日志失败'); return; }
  gwRuntime.logs = [];
  _gwLastLogSig = '';
  applyGwStationStatsWriteback({});
  renderGatewayLogs();
  tipMsg('已清空转发日志并重置站点冷却');
}

function runGwSelfTest() {
  var echo = document.getElementById('gwSelfTestEcho');
  if (!gwRuntime.running) {
    if (!gwCfg.enabled) {
      gwCfg.enabled = true;
      saveGwCfg();
    }
    if (!startOrRestartGateway(true)) {
      if (echo) { echo.style.display = ''; echo.className = 'gw-test-echo err'; echo.textContent = '网关未能启动，请检查端口占用后重试'; }
      return;
    }
  }
  if (!hasNativeGateway()) {
    if (echo) { echo.style.display = ''; echo.className = 'gw-test-echo ok'; echo.textContent = '预览模式模拟通过 · /v1/models 正常返回 auto 聚合列表'; }
    return;
  }
  var res = callNativeGateway('gateway_self_test', {});
  refreshGwRuntimeStatus(false);
  if (echo) {
    echo.style.display = '';
    if (res && res.ok) {
      echo.className = 'gw-test-echo ok';
      echo.textContent = '✓ 自检通过 · HTTP 200 · ' + (res.ms || 1) + 'ms · 鉴权拦截' + (res.authGuardOk ? '正常(401)' : '已启用') + ' · 已暴露 ' + (res.exposedCount || 0) + ' 个模型 ID';
      doHaptic('success');
    } else {
      echo.className = 'gw-test-echo err';
      echo.textContent = '✕ 自检失败 · ' + ((res && res.error) || '本地端口无响应');
      doHaptic('warn');
    }
  }
}

function renderGatewayModelsPreview() {
  var box = document.getElementById('gwModelsPreviewList');
  if (!box) return;
  var routes = buildGatewayRoutesPayload();
  var sum = summarizeGwRouteGroups(routes);
  if (!sum.providers.length) {
    box.innerHTML = '<div class="gw-empty">' + (gwCfg.onlyVerified
      ? '暂无已验证模型可暴露（「仅已验证」开启时未验证/画图模型不导出，请先测通模型或关闭该开关）'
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
    box.innerHTML = html;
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
    box.innerHTML = pHtml;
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
  var sig = logs.length ? (logs.length + '|' + (logs[0].at || 0) + '|' + (logs[0].status || 0) + '|' + (logs[0].attempts || '')) : 'empty';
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
    html += '<div class="gw-log-row">' +
      '<div class="gw-log-top">' +
        '<span class="gw-log-mdl">' + esc(lg.requestedModel || lg.actualModel || '') + '</span>' +
        '<span class="mini-pill ' + (ok ? 'ok' : 'err') + '">' + (lg.status || 'ERR') + '</span>' +
      '</div>' +
      '<div class="gw-log-sub">' +
        '<span>' + esc(fmtTime(lg.at)) + ' · ' + esc(lg.attempts || lg.stationName || '') + ' · ' + esc(fmtLatencyMs(lg.ms || 0)) + '</span>' +
        '<span class="gw-log-tags">' + tags + '</span>' +
      '</div>' +
    '</div>';
  }
  box.innerHTML = html;
}

function renderGatewaySheetBody() {
  var cbEn = document.getElementById('gwOptEnabled');
  if (cbEn) cbEn.checked = !!gwRuntime.running || (!hasNativeGateway() && !!gwCfg.enabled);
  var cbLan = document.getElementById('gwOptLan');
  if (cbLan) cbLan.checked = !!gwCfg.allowLan;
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
    b.classList.toggle('on', b.getAttribute('data-st') === gwCfg.strategy);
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
  renderGatewayLogs();
}

function openGatewaySheet() {
  ensureGwInit();
  gwKeyRevealed = false;
  _gwLastLogSig = '';
  var echo = document.getElementById('gwSelfTestEcho');
  if (echo) echo.style.display = 'none';
  refreshGwLanIps(false);
  refreshGwRuntimeStatus(false);
  renderGatewaySheetBody();
  openSheet2('gateway');
  if (_gwPollTimer) clearInterval(_gwPollTimer);
  _gwPollTimer = setInterval(function () {
    var sh = document.getElementById('gatewaySheet');
    if (!sh || !sh.classList.contains('open')) {
      clearInterval(_gwPollTimer); _gwPollTimer = null;
      return;
    }
    if (gwRuntime.running) refreshGwRuntimeStatus(false, { logsOnly: true });
  }, 2500);
}

function closeGatewaySheet() {
  if (_gwPollTimer) { clearInterval(_gwPollTimer); _gwPollTimer = null; }
  closeSheet2('gateway');
}

/* 启动后恢复本地聚合网关状态。批一: 锁未解只登记延后, 不启动、
   不同步 routes; 解锁成功后补跑一次。 */
function restoreGatewayAfterBoot() {
  if (!hasNativeGateway()) return;
  if (typeof isAppLockedNow === 'function' && isAppLockedNow()) {
    _gwDeferredUntilUnlock = true;
    return;
  }
  _gwDeferredUntilUnlock = false;
  refreshGwLanIps(false);
  var st = callNativeGateway('gateway_status', {});
  if (st && st.ok && st.running) {
    gwRuntime.running = true;
    gwRuntime.port = Number(st.port) || gwCfg.port;
    gwRuntime.allowLan = !!st.allowLan;
    syncGatewayRoutesNow();
    syncGwUiAll();
  } else if (gwCfg.enabled) {
    startOrRestartGateway(true);
  }
}
setTimeout(restoreGatewayAfterBoot, 650);
