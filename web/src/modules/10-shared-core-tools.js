/* ============================================================================
   10-shared-core-tools.js
   精简公共核心模块（方案 B 彻底移除重型 AI 助手后保留）：
   1. 启动流 / 自动刷新 / 工具页空闲预热 / 全局错误捕获
   2. 剪贴板、外部浏览器跳转、原生桥安全调用 (__museWsResult / __museStreamEvent / __museContinuousAction)
   3. 模型类型识别、健康状态持久化、过期记录剪枝、端点协议解析、离线门控
   4. 签到账本趋势柱状图 & 一键导出客户端配置
   5. 轻量「网关单轮试聊」调试器（零重型 Agent 负担，直连本地网关或单站测试）
   ============================================================================ */
  /* ================= v3.9.21 输入框回车快捷提交 ================= */
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var t = e.target;
    if (!t || t.tagName !== 'INPUT') return;
    if (t.id === 'renameInput') { e.preventDefault(); saveRename(); }
    else if (t.id === 'kKey') { e.preventDefault(); addKeyEdit(); }
    else if (t.id === 'pwPass') { e.preventDefault(); savePwEdit(); }
    else if (t.id === 'acctNewLabel') { e.preventDefault(); addAccountFromSheet(false); }
    else if (t.id === 'acctRenInput' && acctRenamingId) { e.preventDefault(); confirmAcctRename(acctRenamingId); }
  });

  /* ---------- 启动 ---------- */
  async function maybeAutoRefresh() {
    var counts = [], targets = refreshTargets(counts);
    if (!targets.length || refreshing) return [];
    refreshing = true;
    var rCtl = makeBatchAbort();
    _refreshAbort = rCtl;
    try {
      // 首开保留最后一次确认的账号状态，刷新指示器由 refreshing 驱动。
      refreshUiSync();
      var results = await refreshPool(targets, 5, null, {abortCtl:rCtl, skipDroppedSession:true, taskCounts:counts});
      if (!rCtl.stopped && results.indexOf('ok') >= 0) {
        autoRef.lastOkAt = Date.now();
        saveAutoRef();
        syncAutoRefRow();
      }
      return results;
    } finally {
      if (_refreshAbort === rCtl) {
        refreshing = false;
        _refreshAbort = null;
        finishSpendLedgerSave();
        finishRefreshSave();
        refreshUiSync({batchRefresh:true});
        await runAfterRefresh(rCtl);
      }
    }
  }
  /* v2.3.8 首开流程：先刷新 → 掉线站自动重登 → 复活站再刷新确认 →
     每日自动签到（后台静默）。边界：App 被完全关闭时什么都不跑，
     每日自动签到靠当天第一次打开触发——本机 WebView 应用的既定
     形态，没有系统级后台服务（见 v2.3.8 段头注）。 */
  // 只用启动后已缓存的账号数据预建一次工具页。没有空闲窗口就走原本的按需加载。
  function warmToolsOnce() {
    if (typeof window.requestIdleCallback !== 'function') return;
    var attempts = 0;
    window.requestIdleCallback(function prepare(deadline) {
      var box = document.getElementById('toolsBody');
      if (!box || box.firstElementChild || activeTab !== 'stations' || current || manageMode ||
          document.hidden || isMotionBusy() || isAnyBatchActiveForSave() || isAnyModalOpen() ||
          document.body.classList.contains('cm-open')) return;
      if (_uiSyncRaf || deadline.timeRemaining() < 7) {
        if (++attempts < 4) window.requestIdleCallback(prepare);
        return;
      }
      try {
        if (window.MuseBridge && stations.some(function (st) {
          return !st.accounts || st.accounts.some(function (acct) {
            return !storeCacheFresh(credKeyOf(st, acct));
          });
        })) return;
        // 预建已包含这一刻的快照，之后的数据变化仍由原有入口标脏。
        box.innerHTML = buildTools();
        _toolsDirty = false;
        _toolsWarmDay = todayStr();
      } catch (err) { diagSwallow('10:warmToolsOnce', err); }
    });
  }
  async function startupFlow() {
    _startupRunning = true;
    try {
      try { if (typeof recoverPendingWebLogin === 'function') await recoverPendingWebLogin(); } catch (eRec) { typeof diagSwallow === 'function' && diagSwallow('10:46', eRec); }
      try { await maybeAutoRefresh(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('10:47', e); }
      try {
        var revivedIds = await kickAutoRelogin();
        if (revivedIds && revivedIds.length) refreshUiSync();
      } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('10:51', e2); }
      if (!_queuedShortcutAction) {
        try { await dailyAutoCheckin(); } catch (e3) { typeof diagSwallow === 'function' && diagSwallow('10:53', e3); }
      }
      refreshUiSync();
    } finally {
      _startupRunning = false;
      flushQueuedShortcut();
      warmToolsOnce();
    }
  }
  window.addEventListener('error', function (e) {
    try {
      var src = (e && e.filename ? String(e.filename).split('/').pop() : 'script') + ':' + ((e && e.lineno) || 0) + ':' + ((e && e.colno) || 0);
      var errObj = e && e.error;
      var detail = (errObj && errObj.stack) ? String(errObj.stack).replace(/\s+/g, ' ').slice(0, 380) : String((e && e.message) || 'Script error');
      pushLocalDiag('js-err', src, 0, detail, 'ERR');
    } catch (ex) { typeof diagSwallow === 'function' && diagSwallow('10:67', ex); }
  });
  window.addEventListener('unhandledrejection', function (e) {
    try {
      var r = e && e.reason;
      var detail = (r && r.stack) ? String(r.stack).replace(/\s+/g, ' ').slice(0, 380) : String((r && r.message) || r || 'Unhandled promise rejection');
      pushLocalDiag('promise-err', 'unhandled', 0, detail, 'ERR');
    } catch (ex) { typeof diagSwallow === 'function' && diagSwallow('10:74', ex); }
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
  });
  try {
    loadStations();
    coldStartFilterFallback();
    consumeNativeBgUpdates();
    syncNativeProxyMap();
    syncNativeMetaToAndroid(true);
    renderAll(null);
    followScheme();
    if (window.MirrorUpdates && pageEls[0] && activeTab === 'stations') {
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          if (pageEls[0] && activeTab === 'stations' && current === 0) {
            if (window.MirrorMotionCore && typeof MirrorMotionCore.syncNumbers === 'function') MirrorMotionCore.syncNumbers(pageEls[0], true);
            else if (window.MirrorUpdates) MirrorUpdates.syncNumbers(pageEls[0], true);
          }
        });
      });
    }
    maybeShowLaunchLock();
    if (_bootCrossedRepaired.length) {
      setTimeout(function () {
        tipMsg('已自动隔离串号账号：' + _bootCrossedRepaired.join('、') + ' · 请重新登录小号', 4500);
      }, 900);
    }
    var _bootShortcut = '';
    if (window.MuseBridge && typeof MuseBridge.consumePendingShortcut === 'function') {
      try {
        _bootShortcut = MuseBridge.consumePendingShortcut() || '';
      } catch (eSc) { typeof diagSwallow === 'function' && diagSwallow('10:96', eSc); }
    }
    if (isAppLockedNow()) {
      _deferredBootAfterUnlock = true;
      if (_bootShortcut) _pendingLockedShortcut = _bootShortcut;
    } else {
      maybeRunAutoDailyWebDav();
      maybeAutoCheckAppUpdate();
      if (_bootShortcut === 'conn' || _bootShortcut === 'checkin') {
        _startupRunning = true;
        _queuedShortcutAction = _bootShortcut;
        if (_bootShortcut === 'conn') switchTab('tools');
      } else if (_bootShortcut) {
        window.__mirrorShortcutAction(_bootShortcut);
      }
      if (window.MuseBridge && typeof MuseBridge.consumePendingShareUrl === 'function') {
        try {
          var _bootShareUrl = MuseBridge.consumePendingShareUrl() || '';
          if (_bootShareUrl && typeof window.__mirrorExternalShareUrl === 'function') {
            setTimeout(function () { window.__mirrorExternalShareUrl(_bootShareUrl); }, 650);
          }
        } catch (eBsh) { typeof diagSwallow === 'function' && diagSwallow('10:bootShare', eBsh); }
      }
      setTimeout(startupFlow, 120);
    }
  } catch (bootErr) {
    try {
      var bMsg = (bootErr && bootErr.stack) ? String(bootErr.stack).replace(/\s+/g, ' ').slice(0, 380) : String(bootErr);
      pushLocalDiag('boot-crash', 'init', 0, bMsg, 'CRASH');
    } catch (exB) { typeof diagSwallow === 'function' && diagSwallow('10:117', exB); }
    var rootErr = document.getElementById('pagesRoot');
    if (rootErr && !rootErr.innerHTML) {
      rootErr.innerHTML = '<div style="padding:48px 20px;font-family:sans-serif;color:#d70015">' +
        '<h3>初始化异常</h3><p style="margin-top:8px;font-size:calc(0.8125rem * var(--font-scale, 1))">' +
        esc(String(bootErr && (bootErr.message || bootErr))) + '</p></div>';
    }
  }


  function copyTextSilent(text) {
    var s = String(text || ''); if (!s) return Promise.resolve(false);
    return copyTextUnified(s);
  }
  function copyTextWithTip(text, okMsg) {
    return copyTextSilent(text).then(function (ok) { tipMsg(ok ? okMsg : '复制失败，请长按手动复制'); return ok; });
  }
  function openExternalUrlDirect(url) {
    var u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u)) return;
    if (window.MuseBridge && typeof MuseBridge.openExternalBrowser === 'function') {
      try { MuseBridge.openExternalBrowser(u); return; } catch (e) { typeof diagSwallow === 'function' && diagSwallow('10:1195', e); }
    }
    try { window.open(u, '_blank', 'noopener,noreferrer'); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('10:1197', e2); }
  }
  function isPrivateOrLoopbackHost(host) {
    var h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (!h || /[\s/\\@%?#]/.test(h)) return true;
    if (h === 'localhost' || h === 'localhost.localdomain' || h === 'ip6-localhost' || h === 'ip6-loopback' || h === 'metadata' || h === 'metadata.google.internal' || h === 'instance-data' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.localdomain') || h.endsWith('.internal') || h.endsWith('.lan') || h.endsWith('.home.arpa') || h.endsWith('.arpa')) return true;
    if (h === '::1' || h === '::' || /^0+:0+:0+:0+:0+:0+:0+:[01]$/.test(h) || h.indexOf('::ffff:') === 0 || h.indexOf('64:ff9b:') === 0 || h.indexOf('2002:') === 0 || h.indexOf('2001:0:') === 0 || h.indexOf('2001:db8:') === 0) return true;
    if (/^(fc|fd|fe[89abcf]|ff)[0-9a-f]{0,2}:/i.test(h)) return true;
    if (h.indexOf(':') < 0) {
      var parts = h.split('.');
      if (parts.length >= 1 && parts.length <= 4 && parts.every(function (p) { return /^(?:0x[0-9a-f]+|0[0-7]+|[0-9]+)$/i.test(p); })) {
        if (parts.length !== 4) return true;
        if (parts.some(function (p) { return /^0x/i.test(p) || (p.length > 1 && p.charAt(0) === '0'); })) return true;
        var a = parseInt(parts[0], 10), b = parseInt(parts[1], 10), c = parseInt(parts[2], 10), d = parseInt(parts[3], 10);
        if (a > 255 || b > 255 || c > 255 || d > 255) return true;
        if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
        if (a === 169 && b === 254) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) return true;
        if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true;
        if (a === 203 && b === 0 && c === 113) return true;
        if (a === 100 && b >= 64 && b <= 127) return true;
      }
    }
    return false;
  }

  var CHAT_HEALTH_LS = 'relayChatModelHealth_v1';
  var CHAT_ROUTE_CACHE_LS = 'relayChatRouteCache_v1';
  var CHAT_PERSIST_COMPAT_LS = 'relayChatPersistCompat_v1';
  var chatSeq = 0;
  var chatWsCbs = {};
  var chatStreamCbs = {};
  window.__museWsResult = function (cbId, payload) {
    var cb = chatWsCbs[cbId];
    if (!cb) return;
    delete chatWsCbs[cbId];
    try { cb(typeof payload === 'string' ? JSON.parse(payload) : (payload || {})); }
    catch (e) { cb({ ok: false, error: '原生回调解析失败' }); }
  };
  window.__museStreamEvent = function (sid, payload) {
    var cb = chatStreamCbs[sid];
    if (!cb) return;
    try { cb(typeof payload === 'string' ? JSON.parse(payload) : (payload || {})); }
    catch (e) { typeof diagSwallow === 'function' && diagSwallow('10:streamEv', e); }
  };
  window.__museNativePolicyResult = function () {};
  window.__museContinuousAction = function (action) {
    if (action === 'stop' && typeof gwRuntime !== 'undefined' && gwRuntime && gwRuntime.running) {
      if (typeof onGwToggleEnabled === 'function') onGwToggleEnabled(false);
    }
  };
  function hasWsNative() { return false; }
  function callWsNative(fnName, args) {
    args = Array.isArray(args) ? args.slice() : [];
    return new Promise(function (resolve) {
      if (!window.MuseBridge || typeof MuseBridge[fnName] !== 'function') {
        resolve({ ok: false, error: '当前环境无原生桥支持' }); return;
      }
      var cbId = 'ws' + (++chatSeq);
      var timer = setTimeout(function () {
        if (chatWsCbs[cbId]) { delete chatWsCbs[cbId]; resolve({ ok: false, error: '操作超时' }); }
      }, 90000);
      chatWsCbs[cbId] = function (r) { clearTimeout(timer); resolve(r); };
      try { MuseBridge[fnName].apply(MuseBridge, args.concat([cbId])); }
      catch (e) { clearTimeout(timer); delete chatWsCbs[cbId]; resolve({ ok: false, error: String(e) }); }
    });
  }
  function syncNativeShellPolicy(enable, allowRoot) {
    if (window.MuseBridge && typeof MuseBridge.setShellPolicy === 'function') {
      try { MuseBridge.setShellPolicy(!!enable, !!allowRoot); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('10:shellPolicy', e); }
    }
  }
  function isChatOfflineNow() {
    /* [PERMANENT CONTRACT — DO NOT RESTORE navigator.onLine SHORT-CIRCUIT]
     * Inside Android WebView (file:// + Clash/Mihomo VPN + dual-SIM/Wi-Fi handover),
     * navigator.onLine frequently gets permanently stuck at false while native sockets
     * remain fully online. When MuseBridge exists, native ConnectivityManager is the
     * sole authority and navigator.onLine MUST NOT veto an online native state. */
    try {
      var b = (typeof window !== 'undefined') ? window.MuseBridge : null;
      if (b) {
        if (typeof b.isOnline === 'function') {
          return b.isOnline() === false;
        }
        if (typeof b.netEnvSig === 'function') {
          return String(b.netEnvSig() || '').trim().toLowerCase() === 'offline';
        }
        var fns = ['getNetworkState', 'networkState', 'getConnectivity'];
        for (var i = 0; i < fns.length; i++) {
          if (typeof b[fns[i]] !== 'function') continue;
          var v = b[fns[i]]();
          if (v === false) return true;
          if (typeof v === 'string') return /^(offline|none|disconnected)$/i.test(v.trim());
          if (v && typeof v === 'object') {
            return (v.online === false || v.connected === false || /^(offline|none|disconnected)$/i.test(String(v.type || v.state || '')));
          }
          return false;
        }
        return false;
      }
    } catch (e2) {
      return false;
    }
    try { if (typeof navigator !== 'undefined' && navigator && navigator.onLine === false) return true; } catch (e) { typeof diagSwallow === 'function' && diagSwallow('12:1319', e); }
    return false;
  }
  function getRunningSessionsCount() { return 0; }
  function isNativePersistentModel() { return false; }

  var chatCircuitBreaker = {};
  var chatModelBreaker = {};
  var chatModelHealth = {};
  var drawModelHealth = {}; /* v4.0.70 画图专属健康（与聊天/探活结论分开存，互不覆盖） */
  var chatStationFailStreak = {};
  var chatRouteCache = {};
  var chatPersistCompatCache = {};
  try {
    var _hlP = (window.MirrorDb && typeof window.MirrorDb.hydrateModelHealth === 'function') ? window.MirrorDb.hydrateModelHealth() : null;
    if (!_hlP) {
      var _hlRaw = localStorage.getItem(CHAT_HEALTH_LS);
      if (_hlRaw) _hlP = JSON.parse(_hlRaw);
    }
    if (_hlP && typeof _hlP === 'object') {
      var _nowHl = Date.now();
      if (_hlP.stBreaker && typeof _hlP.stBreaker === 'object') {
        Object.keys(_hlP.stBreaker).forEach(function (k) {
          if (_hlP.stBreaker[k] && _hlP.stBreaker[k].until > _nowHl) chatCircuitBreaker[k] = _hlP.stBreaker[k];
        });
      }
      if (_hlP.mBreaker && typeof _hlP.mBreaker === 'object') {
        Object.keys(_hlP.mBreaker).forEach(function (k) {
          if (_hlP.mBreaker[k] && _hlP.mBreaker[k].until > _nowHl) chatModelBreaker[k] = _hlP.mBreaker[k];
        });
      }
      if (_hlP.health && typeof _hlP.health === 'object') {
        Object.keys(_hlP.health).forEach(function (k) {
          var rec = _hlP.health[k];
          if (rec && rec.at && (_nowHl - rec.at < 7 * 24 * 3600 * 1000)) chatModelHealth[k] = rec;
        });
      }
      if (_hlP.draw && typeof _hlP.draw === 'object') {
        Object.keys(_hlP.draw).forEach(function (k) {
          var drec = _hlP.draw[k];
          if (drec && drec.at && (_nowHl - drec.at < 7 * 24 * 3600 * 1000)) drawModelHealth[k] = drec;
        });
      }
    }
  } catch (eHl) { typeof diagSwallow === 'function' && diagSwallow('10:514', eHl); }
  function saveChatHealthStore() {
    try {
      var now = Date.now();
      var stB = {}, mB = {}, hKeep = {};
      Object.keys(chatCircuitBreaker).forEach(function (k) { if (chatCircuitBreaker[k] && chatCircuitBreaker[k].until > now) stB[k] = chatCircuitBreaker[k]; });
      Object.keys(chatModelBreaker).forEach(function (k) { if (chatModelBreaker[k] && chatModelBreaker[k].until > now) mB[k] = chatModelBreaker[k]; });
      var hKeys = Object.keys(chatModelHealth).sort(function (a, b) { return ((chatModelHealth[b] && chatModelHealth[b].at) || 0) - ((chatModelHealth[a] && chatModelHealth[a].at) || 0); }).slice(0, 300);
      hKeys.forEach(function (k) { hKeep[k] = chatModelHealth[k]; });
      var dKeys = Object.keys(drawModelHealth).sort(function (a, b) { return ((drawModelHealth[b] && drawModelHealth[b].at) || 0) - ((drawModelHealth[a] && drawModelHealth[a].at) || 0); }).slice(0, 300);
      var dKeep = {}; dKeys.forEach(function (k) { dKeep[k] = drawModelHealth[k]; });
      var mhPayload = { stBreaker: stB, mBreaker: mB, health: hKeep, draw: dKeep };
      if (window.MirrorDb && typeof window.MirrorDb.syncTelemetryAsync === 'function') {
        try { window.MirrorDb.syncTelemetryAsync({ modelHealth: mhPayload }); } catch (eDbMh) { typeof diagSwallow === 'function' && diagSwallow('10:527', eDbMh); }
      }
      if (!(window.MirrorDb && typeof window.MirrorDb.isSqliteOnly === 'function' && window.MirrorDb.isSqliteOnly())) {
        localStorage.setItem(CHAT_HEALTH_LS, JSON.stringify(mhPayload));
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('10:532', e); }
  }
  try {
    var _rcDb = (window.MirrorDb && typeof window.MirrorDb.hydrateRouteCache === 'function') ? window.MirrorDb.hydrateRouteCache() : null;
    if (_rcDb) { chatRouteCache = _rcDb; }
    else {
      var _rcRaw = localStorage.getItem(CHAT_ROUTE_CACHE_LS);
      if (_rcRaw) { var _rcP = JSON.parse(_rcRaw); if (_rcP && typeof _rcP === 'object') chatRouteCache = _rcP; }
    }
  } catch (eRc) { typeof diagSwallow === 'function' && diagSwallow('10:541', eRc); }
  try {
    var _pcRaw = localStorage.getItem(CHAT_PERSIST_COMPAT_LS);
    if (_pcRaw) { var _pcP = JSON.parse(_pcRaw); if (_pcP && typeof _pcP === 'object') chatPersistCompatCache = _pcP; }
  } catch (ePc) { typeof diagSwallow === 'function' && diagSwallow('10:545', ePc); }
  function saveChatRouteCache() {
    if (window.MirrorDb) window.MirrorDb.syncTelemetryAsync({ routeCache: chatRouteCache });
    if (!(window.MirrorDb && typeof window.MirrorDb.isSqliteOnly === 'function' && window.MirrorDb.isSqliteOnly())) {
      try { localStorage.setItem(CHAT_ROUTE_CACHE_LS, JSON.stringify(chatRouteCache)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('10:549', e); }
    }
  }
  function saveChatPersistCompatCache() { try { localStorage.setItem(CHAT_PERSIST_COMPAT_LS, JSON.stringify(chatPersistCompatCache)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('10:552', e); } }

  function clearStationBreakers(stId, acctId) {
    if (!stId) return;
    var prefix = acctId ? (stId + '::' + acctId) : (stId + '::');
    Object.keys(chatCircuitBreaker).forEach(function (k) { if (k === prefix || k.indexOf(prefix) === 0) delete chatCircuitBreaker[k]; });
    Object.keys(chatModelBreaker).forEach(function (k) { if (k.indexOf(prefix) === 0) delete chatModelBreaker[k]; });
    Object.keys(chatStationFailStreak).forEach(function (k) { if (k.indexOf(prefix) === 0) delete chatStationFailStreak[k]; });
    saveChatHealthStore();
  }
  function detectModelFamily(model) {
    var m = String(model || '').toLowerCase();
    if (/(^|[\/:_])claude/.test(m)) return 'claude';
    if (/(^|[\/:_])gemini/.test(m)) return 'gemini';
    if (/deepseek|qwen|qwq|glm-4\.5|glm-z1/.test(m)) return 'cn_think';
    if (/(^|[\/:_])(o1|o3|o4|gpt-5|gpt-6)/.test(m)) return 'openai_reasoning';
    return 'openai';
  }
  function isReasoningLikeModel(model) {
    var m = String(model || '').toLowerCase();
    return /(^|[\/:_])(o1|o3|o4|gpt-5|gpt-6|deepseek-r1|deepseek-reasoner|qwq)/.test(m) || /thinking|reasoner/.test(m);
  }
  function isDrawingCapableModel(model) {
    var m = String(model || '').toLowerCase();
    if (/text-embedding|embedding|whisper|transcribe|^tts-|[-_/]tts|rerank|moderation/.test(m)) return false;
    return /dall-?e|gpt-image|gpt-4o-image|chatgpt-image|sora[_-]image|gemini-.*image|nano-?banana|imagen|midjourney|^mj[_-]|flux|stable-diffusion|sdxl|sd-?3|ideogram|recraft|kolors|cogview|wanx|seedream|jimeng|doubao-.*image|grok-.*image|grok-imagine|qwen-.*image|hunyuan-.*image|kling.*image|hidream|playground-v|irag|luma-photon|image-gen|text-to-image|\bt2i\b|\bi2i\b/.test(m);
  }
  function modelKindOf(model) {
    var m = String(model || '').toLowerCase();
    if (/rerank|cross-?encoder/.test(m)) return { kind: 'rerank', label: '重排' };
    if (/moderation|llama-?guard|guard-?model|safety-?classifier|toxicity|jailbreak-?detect|pii-?detect/.test(m)) return { kind: 'moderation', label: '审核' };
    if (/ocr|document-?understanding|layout-?parser|table-?recognition/.test(m)) return { kind: 'ocr', label: 'OCR' };
    if (/depth-?anything|segmentation|object-?detection|image-?classification|image-?caption/.test(m)) return { kind: 'vision', label: '视觉' };
    if (/text-?to-?3d|image-?to-?3d|mesh-?gen|point-?cloud/.test(m)) return { kind: '3d', label: '3D' };
    if (/whisper|transcribe|paraformer|(^|[-_\/:])asr($|[-_])/.test(m)) return { kind: 'stt', label: '语音识别' };
    if (/(^|[-_\/:])tts($|[-_0-9])|cosyvoice|elevenlabs|(^|[-_])speech-/.test(m)) return { kind: 'tts', label: '语音合成' };
    if (/suno|(^|[-_\/:])udio($|[-_0-9])|lyria|music/.test(m)) return { kind: 'music', label: '音乐' };
    /* 生图口径与 isDrawingCapableModel 统一（nano-banana/sdxl 等
       不再漏判 chat 真发 ping）；sora-image/kling.*image/luma-photon
       先于泛视频词根 */
    if (/dall-?e|gpt-image|gpt-4o-image|chatgpt-image|sora[_-]image|gemini-.*image|nano-?banana|imagen|midjourney|(^|[-_\/:])mj[_-]|flux|stable-diffusion|sdxl|sd-?3|ideogram|recraft|kolors|cogview|wanx|seedream|jimeng|doubao-.*image|grok-.*image|grok-imagine|qwen-.*image|hunyuan-.*image|kling.*image|hidream|playground-v|irag|luma-photon|image-gen|text-to-image|(^|[-_\/:])t2i($|[-_])|(^|[-_\/:])i2i($|[-_])|(^|[-_\/:])image($|[-_0-9])/.test(m)) return { kind: 'image', label: '生图' };
    if (/sora|(^|[-_\/:])veo($|[-_0-9])|kling|runway|seedance|hailuo|pika|luma|wan[^\s]*video|text-to-video|(^|[-_])video($|[-_0-9])/.test(m)) return { kind: 'video', label: '视频' };
    if (/embed|colbert|splade|retrieval|(^|[-_\/:])bge-|(^|[-_\/:])e5[-_]/.test(m)) return { kind: 'embedding', label: '向量' };
    return { kind: 'chat', label: '聊天' };
  }
  function modelKindSelfTestTag(model) {
    var ki = modelKindOf(model);
    if (ki.kind === 'image' || (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(model))) {
      return '<span class="mo-tag draw"> · 🎨画图 · 画图模型自测</span>';
    }
    /* 最终包B：中性跳过只认画图/视频/音乐/语音/重排/审核；OCR/视觉/3D 真发测 */
    if (['video', 'music', 'stt', 'tts', 'rerank', 'moderation'].indexOf(ki.kind) >= 0) {
      return '<span class="mo-tag"> · ' + ki.label + '模型自测</span>';
    }
    return null;
  }
  function isNonParticipatingModel(model) {
    var ki = modelKindOf(model);
    if (ki.kind === 'image' || (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(model))) return true;
    return ['video', 'music', 'stt', 'tts', 'rerank', 'moderation'].indexOf(ki.kind) >= 0;
  }
  function isNonChatUtilityModel(model) {
    /* v4.0.69：与 modelKindOf 同口径——默认挑探针模型/聊天选模时
       非 chat 类型一律靠后（站里有聊天模型就不默认拿生图模型探活，
       只有非 chat 模型时才用非 chat 探活）；realtime/audio-preview
       是聊天选模的额外排除（类型上仍算 chat），保留原口径 */
    if (typeof modelKindOf === 'function' && modelKindOf(model).kind !== 'chat') return true;
    var m = String(model || '').toLowerCase();
    return /realtime|audio-preview|^mj_|sdxl/.test(m);
  }
  function pruneStaleModelRecords(opts) {
    opts = opts || {};
    var MODEL_VERIFY_TTL_MS = 7 * 24 * 3600 * 1000; /* 函数内常量：启动期调用时外层 var 尚未初始化 */
    var now = Date.now(), removed = 0, stDirty = false, hlDirty = false, rcDirty = false, pcDirty = false;
    var onlyStId = opts.stId || null;
    var stById = {}, acctInfo = {}; /* stId -> {accts:{aid:{ak,catalog:Set|null,deleted:Set}}, union:Set|null, unionDeleted:Set} */
    (typeof stations !== 'undefined' && Array.isArray(stations) ? stations : []).forEach(function (st) {
      if (!st || !st.id || (onlyStId && st.id !== onlyStId)) return;
      stById[st.id] = st;
      var info = { accts: {}, union: null, unionDeleted: {} };
      ensureAccounts(st).forEach(function (a) {
        var models = (opts.catalogOverride && opts.catalogOverride.stId === st.id && opts.catalogOverride.acctId === a.id)
          ? opts.catalogOverride.models
          : (Array.isArray(a.models) && a.models.length ? a.models
          : (st.activeAcctId === a.id && Array.isArray(st.models) && st.models.length ? st.models : null));
        var catalog = null;
        if (models) { catalog = {}; models.forEach(function (m) { catalog[m] = true; }); }
        var delArr = Array.isArray(a.deletedModels) ? a.deletedModels
          : (st.activeAcctId === a.id && Array.isArray(st.deletedModels) ? st.deletedModels : []);
        var deleted = {}; delArr.forEach(function (m) { deleted[m] = true; info.unionDeleted[m] = true; });
        info.accts[a.id] = { ak: acctKeyOf(st, a), catalog: catalog, deleted: deleted };
        if (catalog) { if (!info.union) info.union = {}; Object.keys(catalog).forEach(function (m) { info.union[m] = true; }); }
      });
      acctInfo[st.id] = info;
    });
    function modelGone(info, acct, model) {
      if (acct && acct.deleted[model]) return true;
      if (acct && acct.catalog && !acct.catalog[model]) return true;
      return false;
    }
    Object.keys(stById).forEach(function (stId) {
      if (onlyStId && stId !== onlyStId) return;
      var st = stById[stId], info = acctInfo[stId];
      /* probeCache 只留合法家族槽，指向已删账号/旧格式的键清掉 */
      if (st.probeCache && typeof st.probeCache === 'object') {
        Object.keys(st.probeCache).forEach(function (k) {
          if (['openai', 'codex', 'claude', 'gemini'].indexOf(k) < 0 || !st.probeCache[k] || typeof st.probeCache[k] !== 'object') {
            delete st.probeCache[k]; removed++; stDirty = true;
          }
        });
        if (!Object.keys(st.probeCache).length) { st.probeCache = null; stDirty = true; }
      }
      var vmap = st._modelVerifyMap;
      if (vmap && typeof vmap === 'object') {
        var akToAcct = {};
        Object.keys(info.accts).forEach(function (aid) { akToAcct[info.accts[aid].ak] = info.accts[aid]; });
        Object.keys(vmap).forEach(function (ak) {
          var acct = akToAcct[ak];
          if (!acct || !vmap[ak] || typeof vmap[ak] !== 'object') { delete vmap[ak]; removed++; stDirty = true; return; }
          Object.keys(vmap[ak]).forEach(function (model) {
            var rec = vmap[ak][model];
            var expired = !rec || !rec.at || (now - rec.at > MODEL_VERIFY_TTL_MS);
            if (isNonParticipatingModel(model) || modelGone(info, acct, model) || expired) {
              delete vmap[ak][model]; removed++; stDirty = true;
            }
          });
          if (!Object.keys(vmap[ak]).length) { delete vmap[ak]; stDirty = true; }
        });
        if (!Object.keys(vmap).length) { st._modelVerifyMap = null; stDirty = true; }
      }
    });
    if (!onlyStId) {
      /* 全局健康/熔断/路由缓存：指向已删站点/账号/已删或目录已无模型、过期，一并清 */
      function pruneKeyed(cache, withModel, ttlMs, markDirty) {
        if (!cache || typeof cache !== 'object') return;
        Object.keys(cache).forEach(function (k) {
          var parts = k.split('::');
          var stId = parts[0], info = acctInfo[stId];
          var gone = !info;
          if (!gone && withModel === 'acctModel') {
            var acct = info.accts[parts[1]], model = parts.slice(2).join('::');
            gone = !acct || modelGone(info, acct, model);
          } else if (!gone && withModel === 'acct') {
            gone = !info.accts[parts[1]];
          } else if (!gone && withModel === 'modelLower') {
            var mLower = parts.slice(1).join('::');
            var inUnion = info.union && Object.keys(info.union).some(function (m) { return String(m).toLowerCase() === mLower; });
            var inDeleted = Object.keys(info.unionDeleted).some(function (m) { return String(m).toLowerCase() === mLower; });
            gone = inDeleted || (info.union && !inUnion);
          }
          var rec = cache[k];
          if (!gone && ttlMs && (!rec || !rec.at || now - rec.at > ttlMs)) gone = true;
          if (gone) { delete cache[k]; removed++; markDirty(); }
        });
      }
      if (typeof drawModelHealth !== 'undefined') pruneKeyed(drawModelHealth, 'acctModel', MODEL_VERIFY_TTL_MS, function () { hlDirty = true; });
      if (typeof chatModelHealth !== 'undefined') pruneKeyed(chatModelHealth, 'acctModel', MODEL_VERIFY_TTL_MS, function () { hlDirty = true; });
      if (typeof chatModelBreaker !== 'undefined') pruneKeyed(chatModelBreaker, 'acctModel', 0, function () { hlDirty = true; });
      if (typeof chatCircuitBreaker !== 'undefined') pruneKeyed(chatCircuitBreaker, 'acct', 0, function () { hlDirty = true; });
      if (typeof chatRouteCache !== 'undefined') pruneKeyed(chatRouteCache, 'modelLower', 24 * 3600 * 1000, function () { rcDirty = true; });
      if (typeof chatPersistCompatCache !== 'undefined') pruneKeyed(chatPersistCompatCache, 'modelLower', 24 * 3600 * 1000, function () { pcDirty = true; });
    }
    if (opts.persist !== false) {
      if (stDirty && typeof saveStations === 'function') saveStations();
      if (hlDirty && typeof saveChatHealthStore === 'function') saveChatHealthStore();
      if (rcDirty && typeof saveChatRouteCache === 'function') saveChatRouteCache();
      if (pcDirty && typeof saveChatPersistCompatCache === 'function') saveChatPersistCompatCache();
    }
    return { removed: removed, stDirty: stDirty, hlDirty: hlDirty };
  }
  function getModelRouteCache(st, model) {
    var k = (st ? st.id : '') + '::' + String(model || '').toLowerCase();
    var rec = chatRouteCache[k];
    if (!rec) return null;
    if (Date.now() - (rec.at || 0) > 24 * 3600 * 1000) { delete chatRouteCache[k]; return null; }
    return rec;
  }
  function saveModelRouteCache(st, model, patch) {
    if (!st || !model) return;
    var k = st.id + '::' + String(model).toLowerCase();
    chatRouteCache[k] = Object.assign({}, chatRouteCache[k] || {}, patch, { at: Date.now() });
    saveChatRouteCache();
  }
  function invalidateModelRouteCache(st, model) {
    if (!st || !model) return;
    delete chatRouteCache[st.id + '::' + String(model).toLowerCase()];
    saveChatRouteCache();
  }
  function resolveChatEndpointSpec(st, cred, model, opts) {
    opts = opts || {};
    var base = effApiBase(st), fam = detectModelFamily(model), cached = getModelRouteCache(st, model);
    var pSlot = getStationProbeSlot(st, model);
    var manualShape = (st && st.probeProtoManual && ['chat', 'responses', 'messages', 'gemini'].indexOf(st.probeProtoManual) >= 0) ? st.probeProtoManual : '';
    var shape = opts.forceShape || manualShape || (cached && cached.shape) || '';
    if (!shape) {
      if (pSlot && pSlot.shape) {
        shape = pSlot.shape;
      } else if (st.type === 'webview' || st.adapterResolved === 'sub2' || isNativePersistentModel(model)) {
        shape = (fam === 'claude') ? 'messages' : ((fam === 'gemini') ? 'gemini' : 'responses');
      } else if (fam === 'claude') {
        shape = (st.probeShape === 'messages') ? 'messages' : 'chat';
      } else if (fam === 'gemini') {
        shape = (st.probeShape === 'gemini') ? 'gemini' : 'chat';
      } else if (/codex/i.test(String(model || ''))) {
        shape = 'responses';
      } else {
        shape = 'chat';
      }
    }
    var wantStream = opts.stream !== false;
    var compatInfo = parseProbeCompat((pSlot && pSlot.compat) || st.probeCompat);
    var stripBeta = !!opts.stripBeta || !!(cached && cached.stripBeta) || !!compatInfo.noBeta;
    var allCallKs = (typeof callKeysOf === 'function') ? callKeysOf(cred || {}, st) : keysOf(cred || {});
    var key = opts.overrideKey || '';
    if (!key && st && st._modelVerifyMap && typeof acctKeyOf === 'function' && typeof keyTail === 'function') {
      var _vmAk = st._modelVerifyMap[acctKeyOf(st)];
      var _vmRec = _vmAk && _vmAk[model];
      if (_vmRec && _vmRec.ok && _vmRec.keyTail) {
        var _matchK = allCallKs.filter(function (xk) { return keyTail(xk) === _vmRec.keyTail; })[0];
        if (_matchK) key = _matchK;
      }
    }
    if (!key) key = (typeof pickPrimaryKey === 'function' ? pickPrimaryKey(cred) : '') || allCallKs[0] || '';
    var isNoKey = !key || (typeof isNoKeySentinel === 'function' && isNoKeySentinel(key));
    var slotUa = (pSlot && pSlot.ua) ? pSlot.ua : '';
    var stUa = (st && st.probeUa && isUaCompatibleWithFamily(st.probeUa, model, shape)) ? st.probeUa : '';
    var cachedUa = (cached && cached.ua) ? cached.ua : '';
    var rawEffUa = stationEffectiveUa(st, opts.overrideUa || cachedUa || slotUa || stUa || defaultSdkUaForModel(model, shape));
    var effUa = (!stationCustomUserAgent(st) && typeof normalizeKnownClientUa === 'function') ? normalizeKnownClientUa(rawEffUa) : rawEffUa;
    var uidH = (stationFamily(st) === 'newapi' && cred) ? (cred.userId || cred.webUserId || '') : '';
    var slotIdH = (!stripBeta && pSlot && pSlot.identityHeaders && pSlot.ua === effUa && (!pSlot.shape || pSlot.shape === shape)) ? pSlot.identityHeaders : null;
    var headers = Object.assign(
      { 'Content-Type': 'application/json', 'Accept': (shape === 'messages' || !wantStream) ? 'application/json' : 'text/event-stream, application/json' },
      slotIdH || {},
      buildClientIdentityHeaders(effUa, shape, { uid: uidH, veloera: !!(st && st.veloera), stripBeta: stripBeta, stId: st && st.id })
    );
    if (stripBeta) {
      ['OpenAI-Beta', 'anthropic-beta', 'anthropic-dangerous-direct-browser-access',
       'session_id', 'thread_id', 'x-stainless-lang', 'x-stainless-package-version',
       'x-stainless-os', 'x-stainless-arch', 'x-stainless-runtime',
       'x-stainless-runtime-version', 'x-stainless-retry-count', 'x-stainless-timeout',
       'x-stainless-helper-method'].forEach(function (bk) {
        delete headers[bk];
      });
    }
    var rootBase = (typeof probeRootBase === 'function') ? probeRootBase(st) : base.replace(/\/v1$/i, '');
    var url = base + '/chat/completions';
    var useBearerMsg = false;
    if (shape === 'responses') {
      var rPath = (cached && cached.shape === 'responses' && cached.path) ? cached.path
        : ((pSlot && pSlot.shape === 'responses' && pSlot.path) ? pSlot.path : '');
      url = rPath ? (rootBase + rPath) : (base + '/responses');
      if (!isNoKey) headers['Authorization'] = 'Bearer ' + key;
    } else if (shape === 'messages') {
      var mPath = (cached && cached.shape === 'messages' && cached.path) ? cached.path
        : ((pSlot && pSlot.shape === 'messages' && pSlot.path) ? pSlot.path : '');
      url = mPath ? (rootBase + mPath) : (base + '/messages');
      if (!stripBeta && /claude-cli/i.test(String(effUa || '')) && url.indexOf('?') < 0) url += '?beta=true';
      headers['anthropic-version'] = '2023-06-01';
      useBearerMsg = (opts.forceBearerAuth !== undefined)
        ? !!opts.forceBearerAuth
        : ((cached && cached.bearerAuth !== undefined) ? !!cached.bearerAuth : !!compatInfo.bearerAuth);
      if (useBearerMsg) {
        if (!isNoKey) headers['Authorization'] = 'Bearer ' + key;
        if (!stripBeta && headers['anthropic-beta'] && headers['anthropic-beta'].indexOf('oauth-2025-04-20') < 0) {
          headers['anthropic-beta'] = 'claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14,prompt-caching-2024-07-31';
        }
      } else {
        if (!isNoKey) headers['x-api-key'] = key;
      }
    } else if (shape === 'gemini') {
      var gMethod = wantStream ? ':streamGenerateContent?alt=sse' : ':generateContent';
      var gPath = (cached && cached.shape === 'gemini' && cached.path) ? cached.path
        : ((pSlot && pSlot.shape === 'gemini' && pSlot.path) ? pSlot.path : '');
      if (gPath) {
        url = rootBase + gPath.replace('{model}', encodeURIComponent(model));
        if (wantStream && url.indexOf(':generateContent') >= 0) url = url.replace(':generateContent', ':streamGenerateContent?alt=sse');
        else if (!wantStream && url.indexOf(':streamGenerateContent') >= 0) url = url.replace(/:streamGenerateContent(?:\?alt=sse)?/i, ':generateContent');
      } else {
        url = rootBase + '/v1beta/models/' + encodeURIComponent(model) + gMethod;
      }
      if (!isNoKey) {
        headers['Authorization'] = 'Bearer ' + key;
        headers['x-goog-api-key'] = key;
      }
    } else {
      shape = 'chat';
      var cPath = (cached && cached.shape === 'chat' && cached.path) ? cached.path
        : ((pSlot && pSlot.shape === 'chat' && pSlot.path) ? pSlot.path : '');
      url = cPath ? (rootBase + cPath) : (base + '/chat/completions');
      if (!isNoKey) headers['Authorization'] = 'Bearer ' + key;
    }
    headers = applyStationCustomHeaders(st, headers);
    var ccBilling = (opts.ccBilling !== undefined) ? !!opts.ccBilling : !!compatInfo.ccBilling;
    var requireTools = (opts.requireTools !== undefined) ? !!opts.requireTools : !!compatInfo.requireTools;
    var slotDialect = (pSlot && pSlot.shape === 'responses' && pSlot.dialect) ? Number(pSlot.dialect) : (Number(st && st.probeDialect) || 0);
    return {
      shape: shape, url: url, headers: headers, stream: wantStream, ua: effUa, keyUsed: isNoKey ? '' : key,
      bearerAuth: useBearerMsg, stripBeta: stripBeta, ccBilling: ccBilling, requireTools: requireTools,
      dialect: slotDialect, maxCompletion: !!compatInfo.maxCompletion, noMaxTokens: !!compatInfo.noMaxTokens
    };
  }

  var _exportCfgState = { stId: '', tab: 'cli' };
  var _ckLedgerChartDays = 7;
  var _ckLedgerChartData = [];
  /* ---------- 站点客户端配置一键导出（受敏感鉴权保护） ---------- */
  async function openExportCfgOverlay(stId) {
    var st = byId(stId); if (!st) return;
    var cred = getCred(st) || {}, key = pickPrimaryKey(cred);
    if (!key) { tipMsg('该站点尚未获取到 API 密钥'); return; }
    if (!(await guardSensitiveAction('导出站点完整密钥与客户端配置'))) return;
    _exportCfgState = { stId: st.id, tab: 'cli' };
    var tEl = document.getElementById('exportCfgTitle');
    if (tEl) tEl.textContent = st.name + ' · 导出配置';
    renderExportCfgBody();
    document.getElementById('exportCfgOverlay').classList.add('open');
    layerPush('exportCfg');
  }
  function closeExportCfgOverlay() {
    document.getElementById('exportCfgOverlay').classList.remove('open');
    layerPop('exportCfg');
  }
  function setExportCfgTab(tab) {
    _exportCfgState.tab = tab;
    renderExportCfgBody();
  }
  function shSingleQuote(str) {
    return "'" + String(str == null ? '' : str).replace(/'/g, "'\\''") + "'";
  }
  function buildStationExportText(st, tab) {
    var cred = getCred(st) || {}, key = pickPrimaryKey(cred) || 'YOUR_API_KEY';
    var baseV1 = effApiBase(st).replace(/\/+$/, '');
    var baseRoot = baseV1.replace(/\/v1$/i, '');
    var rawModel = st.testModel || st.lastOkModel || (Array.isArray(st.models) && st.models[0]) || 'gpt-4o';
    var model = String(rawModel).replace(/[\r\n'"`$\\]/g, '').trim() || 'gpt-4o';
    if (tab === 'cli') {
      return '# Claude Code 环境变量\n' +
        'export ANTHROPIC_BASE_URL=' + shSingleQuote(baseRoot) + '\n' +
        'export ANTHROPIC_AUTH_TOKEN=' + shSingleQuote(key) + '\n\n' +
        '# Codex CLI / OpenAI 兼容环境变量\n' +
        'export OPENAI_BASE_URL=' + shSingleQuote(baseV1) + '\n' +
        'export OPENAI_API_KEY=' + shSingleQuote(key);
    }
    var extraHdrs = getMergedStationCustomHeaders(st);
    if (tab === 'curl') {
      var hdrLines = [
        '  -H ' + shSingleQuote('Content-Type: application/json'),
        '  -H ' + shSingleQuote('Authorization: Bearer ' + key)
      ];
      var expSlot = getStationProbeSlot(st, model);
      var expUa = stationEffectiveUa(st, (expSlot && expSlot.ua) || st.probeUa || '');
      var expComp = expUa ? buildClientIdentityHeaders(expUa, expSlot && expSlot.shape ? expSlot.shape : 'chat', { stripBeta: true, stId: st && st.id }) : {};
      Object.keys(expComp).forEach(function (ck) {
        var hasUser = extraHdrs && Object.keys(extraHdrs).some(function (uk) { return uk.toLowerCase() === ck.toLowerCase(); });
        if (!hasUser) hdrLines.push('  -H ' + shSingleQuote(ck + ': ' + String(expComp[ck])));
      });
      if (extraHdrs) {
        Object.keys(extraHdrs).forEach(function (hk) {
          hdrLines.push('  -H ' + shSingleQuote(hk + ': ' + String(extraHdrs[hk])));
        });
      }
      var curlBody = JSON.stringify({ model: model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 16 });
      return 'curl -sS ' + shSingleQuote(baseV1 + '/chat/completions') + ' \\\n' +
        hdrLines.join(' \\\n') + ' \\\n' +
        '  -d ' + shSingleQuote(curlBody);
    }
    var jsonOut = {
      name: st.name,
      provider: 'openai-compatible',
      apiHost: baseRoot,
      apiBase: baseV1,
      apiKey: key,
      defaultModel: model,
      models: Array.isArray(st.models) ? st.models.slice(0, 20) : [model]
    };
    if (extraHdrs) jsonOut.customHeaders = extraHdrs;
    return JSON.stringify(jsonOut, null, 2);
  }
  function renderExportCfgBody() {
    var st = byId(_exportCfgState.stId); if (!st) return;
    Array.prototype.forEach.call(document.querySelectorAll('#exportCfgTabs .exp-tab'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-et') === _exportCfgState.tab);
    });
    var pre = document.getElementById('exportCfgCode');
    if (pre) pre.textContent = buildStationExportText(st, _exportCfgState.tab);
  }
  function copyExportCfgCode() {
    var pre = document.getElementById('exportCfgCode');
    if (!pre || !pre.textContent) { tipMsg('复制失败：暂无可复制的配置内容'); return; }
    doHaptic('tap');
    var label = _exportCfgState.tab === 'cli' ? 'CLI 环境变量' : (_exportCfgState.tab === 'curl' ? 'curl 测试命令' : '通用 JSON 配置');
    copyTextWithTip(pre.textContent, '✓ 已复制 ' + label);
  }

  /* ---------- 签到收益近 7 天 / 30 天纯 SVG 柱状趋势图（果冻弹簧生长 + 单柱点按交互） ---------- */
  var _ckLedgerChartActiveIdx = -1;
  var _ckLedgerChartCache = null;
  function updateCkLedgerChartStatsDisplay() {
    var statsEl = document.getElementById('ckLedgerChartStats');
    var c = _ckLedgerChartCache;
    if (!statsEl || !c) return;
    if (_ckLedgerChartActiveIdx >= 0 && _ckLedgerChartActiveIdx < c.days.length) {
      var pick = c.days[_ckLedgerChartActiveIdx];
      var valStr = pick.val > 0 ? fmtUsdCompact(pick.val) : '$0.00';
      statsEl.innerHTML = '<span>' + esc(pick.day) + ' · 当日收益 <b>' + esc(valStr) + '</b></span>' +
        '<span style="color:var(--dim);font-weight:500">（再点柱体恢复总览）</span>';
      popUpdatedNum(statsEl);
      return;
    }
    statsEl.innerHTML = '<span>区间合计 <b>' + esc(fmtUsdCompact(c.sumWin)) + '</b></span>' +
      (c.maxV > 0 ? ('<span>· 单日峰值 <b>' + esc(fmtUsdCompact(c.maxV)) + '</b></span>') : '');
  }
  function onCkLedgerBarTap(idx) {
    var svgWrap = document.getElementById('ckLedgerChartSvg');
    if (!svgWrap || !_ckLedgerChartCache) return;
    _ckLedgerChartActiveIdx = (_ckLedgerChartActiveIdx === idx) ? -1 : idx;
    doHaptic('tick');
    var cols = svgWrap.querySelectorAll('.ledger-bar-col');
    for (var i = 0; i < cols.length; i++) {
      cols[i].classList.toggle('is-active', i === _ckLedgerChartActiveIdx);
    }
    updateCkLedgerChartStatsDisplay();
  }
  function setCkLedgerChartDays(days) {
    _ckLedgerChartDays = days === 30 ? 30 : 7;
    _ckLedgerChartActiveIdx = -1;
    doHaptic('tick');
    renderCkLedgerTrendChart(true);
  }
  function renderCkLedgerTrendChart(animateBars) {
    var box = document.getElementById('ckLedgerChartBox');
    var svgWrap = document.getElementById('ckLedgerChartSvg');
    var titleEl = document.getElementById('ckLedgerChartTitle');
    if (!box || !svgWrap) return;
    var aggDays = (ckLedgerAgg && ckLedgerAgg.days) ? ckLedgerAgg.days : {};
    if ((!Array.isArray(ckLedger) || !ckLedger.length) && !Object.keys(aggDays).length) { box.style.display = 'none'; return; }
    box.style.display = '';
    var b7 = document.getElementById('ckChartBtn7'), b30 = document.getElementById('ckChartBtn30');
    if (b7) b7.classList.toggle('on', _ckLedgerChartDays === 7);
    if (b30) b30.classList.toggle('on', _ckLedgerChartDays === 30);
    if (b7 && b7.parentElement && typeof syncPillThumb === 'function') syncPillThumb(b7.parentElement, !!animateBars);

    var n = _ckLedgerChartDays;
    var days = [], dayMap = {};
    var now = new Date();
    for (var i = n - 1; i >= 0; i--) {
      var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      var ds = fmtLocalDate(d);
      days.push({ day: ds, short: (d.getMonth() + 1) + '/' + d.getDate(), val: 0 });
      dayMap[ds] = days[days.length - 1];
    }
    var sumWin = 0;
    if (Object.keys(aggDays).length) {
      days.forEach(function (item) {
        var b = aggDays[item.day];
        if (b && Number(b.usd) > 0) {
          item.val = Number(b.usd) || 0;
          sumWin += item.val;
        }
      });
    } else {
      for (var j = 0; j < ckLedger.length; j++) {
        var it = ckLedger[j];
        if (!it || !(it.usd > 0) || it.tokens || it.points) continue;
        if (dayMap[it.day]) {
          dayMap[it.day].val += Number(it.usd) || 0;
          sumWin += Number(it.usd) || 0;
        }
      }
    }
    var maxV = 0;
    days.forEach(function (x) { if (x.val > maxV) maxV = x.val; });
    _ckLedgerChartCache = { days: days, sumWin: sumWin, maxV: maxV };
    if (_ckLedgerChartActiveIdx >= days.length) _ckLedgerChartActiveIdx = -1;
    if (titleEl) titleEl.textContent = '近 ' + n + ' 天签到收益趋势';
    updateCkLedgerChartStatsDisplay();
    var statsEl0 = document.getElementById('ckLedgerChartStats');
    if (animateBars && statsEl0) popUpdatedNum(statsEl0);

    renderLedgerBarChartSvg(svgWrap, days, maxV, animateBars, {
      todayFill: 'var(--green)', todayCls: ' is-today',
      activeIdx: _ckLedgerChartActiveIdx, tapFn: 'onCkLedgerBarTap', valThreshold: 0,
      fmtVal: function (val) { return '$' + val.toFixed(val >= 10 ? 0 : 1); }
    });
  }

  /* ---------- 同步 v4.0.42 工具栏状态 ---------- */

  /* ---------- 轻量「网关单轮试聊」调试器（替代原重型助手，仅用于快速测试模型回复与延迟） ---------- */
  var _gwQcRunning = false;
  var _gwQcAbortGen = 0;
  function _gwQcCollectTargets() {
    var list = [];
    if (typeof gwRuntime !== 'undefined' && gwRuntime && gwRuntime.running) {
      list.push({ value: 'gw::auto', label: '本地网关 · auto（智能择优）', viaGw: true, model: 'auto' });
      if (typeof gwCfg !== 'undefined' && gwCfg && Array.isArray(gwCfg.modelAliases)) {
        gwCfg.modelAliases.forEach(function (al) {
          if (al && al.alias) list.push({ value: 'gw::' + al.alias, label: '本地网关 · 别名 ' + al.alias, viaGw: true, model: al.alias });
        });
      }
    }
    var seen = {};
    (typeof stations !== 'undefined' && Array.isArray(stations) ? stations : []).forEach(function (st) {
      if (!st || !st.id) return;
      var cred = (typeof getCred === 'function' ? getCred(st) : null) || {};
      var ks = (typeof callKeysOf === 'function') ? callKeysOf(cred, st) : [];
      if (!ks.length) return;
      var ak = (typeof acctKeyOf === 'function') ? acctKeyOf(st) : st.id;
      var vMap = (st._modelVerifyMap && st._modelVerifyMap[ak]) || {};
      var cands = [];
      if (st.testModel) cands.push(st.testModel);
      if (st.lastOkModel && cands.indexOf(st.lastOkModel) < 0) cands.push(st.lastOkModel);
      Object.keys(vMap).forEach(function (mk) {
        if (vMap[mk] && vMap[mk].ok && cands.indexOf(mk) < 0 && cands.length < 4) cands.push(mk);
      });
      if (!cands.length && Array.isArray(st.models) && st.models.length) {
        var firstChat = st.models.filter(function (m) { return !isNonChatUtilityModel(m); })[0];
        if (firstChat) cands.push(firstChat);
      }
      cands.slice(0, 4).forEach(function (m) {
        var k = st.id + '::' + m;
        if (seen[k]) return;
        seen[k] = true;
        list.push({ value: 'st::' + st.id + '::' + m, label: (st.name || st.id) + ' · ' + m, viaGw: false, stId: st.id, model: m });
      });
    });
    return list;
  }
  function openGwQuickChat(presetModel) {
    var ov = document.getElementById('gwQuickChatOverlay');
    if (!ov) return;
    var sel = document.getElementById('gwQcTargetSel');
    var list = _gwQcCollectTargets();
    if (sel) {
      var prev = sel.value;
      sel.innerHTML = list.length
        ? list.map(function (it) { return '<option value="' + esc(it.value) + '">' + esc(it.label) + '</option>'; }).join('')
        : '<option value="">暂无可用网关或已配密钥站点</option>';
      if (presetModel) {
        var matchVal = 'gw::' + presetModel;
        if (list.some(function (x) { return x.value === matchVal; })) sel.value = matchVal;
      } else if (prev && list.some(function (x) { return x.value === prev; })) {
        sel.value = prev;
      }
    }
    ov.classList.add('open');
    if (typeof layerPush === 'function') layerPush('gwQuickChat');
    if (typeof doHaptic === 'function') doHaptic('tick');
  }
  function closeGwQuickChat() {
    _gwQcAbortGen++;
    _gwQcRunning = false;
    var ov = document.getElementById('gwQuickChatOverlay');
    if (ov) ov.classList.remove('open');
    if (typeof layerPop === 'function') layerPop('gwQuickChat');
    var btn = document.getElementById('gwQcSendBtn');
    if (btn) { btn.disabled = false; btn.textContent = '发送测试'; }
  }
  async function runGwQuickChat() {
    if (_gwQcRunning) {
      _gwQcAbortGen++;
      _gwQcRunning = false;
      var bStop = document.getElementById('gwQcSendBtn');
      if (bStop) { bStop.disabled = false; bStop.textContent = '发送测试'; }
      return;
    }
    if (isChatOfflineNow()) { tipMsg('当前网络已离线，请检查网络连接', 0, 'warn'); return; }
    var sel = document.getElementById('gwQcTargetSel');
    var inp = document.getElementById('gwQcPromptInp');
    var outBox = document.getElementById('gwQcOutBox');
    var metaEl = document.getElementById('gwQcMeta');
    var btn = document.getElementById('gwQcSendBtn');
    var targetVal = sel ? String(sel.value || '') : '';
    var promptTxt = inp ? String(inp.value || '').trim() : '';
    if (!targetVal) { tipMsg('请先启动本地网关或配置至少一个站点密钥', 0, 'warn'); return; }
    if (!promptTxt) promptTxt = '请用一句话回复：你好，我是谁？';
    var myGen = ++_gwQcAbortGen;
    _gwQcRunning = true;
    if (btn) { btn.textContent = '停止'; }
    if (metaEl) metaEl.textContent = '请求中…';
    if (outBox) outBox.textContent = '正在等待模型回复…';
    var t0 = Date.now();
    try {
      var res = null, url = '', headers = {}, bodyObj = null, usedLabel = '';
      if (targetVal.indexOf('gw::') === 0) {
        var gm = targetVal.slice(4);
        var baseGw = (typeof gwLocalBaseUrl === 'function') ? gwLocalBaseUrl() : 'http://127.0.0.1:18080/v1';
        url = baseGw.replace(/\/+$/, '') + '/chat/completions';
        headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
        if (typeof gwCfg !== 'undefined' && gwCfg && gwCfg.apiKey) headers['Authorization'] = 'Bearer ' + gwCfg.apiKey;
        bodyObj = { model: gm, messages: [{ role: 'user', content: promptTxt }], max_tokens: 256, stream: false };
        usedLabel = '本地网关 · ' + gm;
        res = await bridgeFetch(url, { method: 'POST', headers: headers, body: JSON.stringify(bodyObj), timeoutMs: 35000 });
      } else if (targetVal.indexOf('st::') === 0) {
        var parts = targetVal.slice(4).split('::');
        var stId = parts[0], mdl = parts.slice(1).join('::');
        var st = (typeof byId === 'function') ? byId(stId) : null;
        if (!st) throw new Error('目标站点不存在');
        var cred = (typeof getCred === 'function' ? getCred(st) : null) || {};
        var spec = resolveChatEndpointSpec(st, cred, mdl, { stream: false });
        url = spec.url;
        headers = spec.headers;
        if (spec.shape === 'messages') {
          bodyObj = { model: mdl, max_tokens: 256, stream: false, messages: [{ role: 'user', content: promptTxt }] };
        } else if (spec.shape === 'responses') {
          bodyObj = { model: mdl, input: [{ role: 'user', content: promptTxt }], stream: false, store: false };
        } else if (spec.shape === 'gemini') {
          bodyObj = { contents: [{ role: 'user', parts: [{ text: promptTxt }] }], generationConfig: { maxOutputTokens: 256 } };
        } else {
          bodyObj = { model: mdl, messages: [{ role: 'user', content: promptTxt }], max_tokens: 256, stream: false };
        }
        usedLabel = (st.name || st.id) + ' · ' + mdl;
        res = await keyFetch(st, url, { method: 'POST', headers: headers, body: JSON.stringify(bodyObj), timeoutMs: 35000 });
      }
      if (myGen !== _gwQcAbortGen) return;
      var ms = Date.now() - t0;
      var raw = (res && (res.text || res.body)) || '';
      var reply = '', respMdl = '';
      try {
        var j = JSON.parse(raw);
        respMdl = j.model || (j.response && j.response.model) || '';
        if (j.choices && j.choices[0]) {
          var msg = j.choices[0].message || j.choices[0].delta || {};
          reply = msg.content || msg.reasoning_content || '';
        } else if (Array.isArray(j.content)) {
          reply = j.content.map(function (b) { return (b && (b.text || b.thinking)) || ''; }).filter(Boolean).join('\n');
        } else if (Array.isArray(j.output)) {
          j.output.forEach(function (it) {
            if (it && it.type === 'message' && Array.isArray(it.content)) {
              it.content.forEach(function (c) { if (c && c.text) reply += c.text; });
            }
          });
          if (!reply && typeof j.output_text === 'string') reply = j.output_text;
        } else if (Array.isArray(j.candidates) && j.candidates[0] && j.candidates[0].content && Array.isArray(j.candidates[0].content.parts)) {
          reply = j.candidates[0].content.parts.map(function (p) { return (p && p.text) || ''; }).filter(Boolean).join('');
        }
      } catch (eP) { diagSwallow('10:quickChatParse', eP); }
      if (res && res.ok && reply) {
        if (metaEl) metaEl.textContent = '✓ HTTP ' + res.status + ' · ' + (ms / 1000).toFixed(2) + 's' + (respMdl ? (' · 回包 ' + respMdl) : '');
        if (outBox) outBox.textContent = reply;
        if (typeof doHaptic === 'function') doHaptic('ok');
      } else {
        var errTxt = (typeof connApiErrText === 'function' && res && res.status) ? connApiErrText(res.status, raw) : (raw.slice(0, 260) || '无有效回复');
        if (metaEl) metaEl.textContent = '✕ HTTP ' + ((res && res.status) || 0) + ' · ' + (ms / 1000).toFixed(2) + 's · ' + usedLabel;
        if (outBox) outBox.textContent = errTxt;
        if (typeof doHaptic === 'function') doHaptic('err');
      }
    } catch (err) {
      if (myGen !== _gwQcAbortGen) return;
      if (metaEl) metaEl.textContent = '✕ 请求异常';
      if (outBox) outBox.textContent = String((err && err.message) || err || '未知错误');
    } finally {
      if (myGen === _gwQcAbortGen) {
        _gwQcRunning = false;
        if (btn) { btn.disabled = false; btn.textContent = '发送测试'; }
      }
    }
  }
  function copyGwQuickChatOut() {
    var outBox = document.getElementById('gwQcOutBox');
    var tx = outBox ? String(outBox.textContent || '').trim() : '';
    if (!tx) { tipMsg('暂无可复制内容'); return; }
    copyTextWithTip(tx, '已复制回复内容');
  }
