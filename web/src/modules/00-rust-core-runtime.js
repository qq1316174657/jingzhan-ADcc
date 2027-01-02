/* ================= v4.1.10 Phase 8 · MirrorRustCore + MirrorDb SQLite 全生命周期运行时 ================= */
(function (global) {
  function parseSafe(raw) {
    if (!raw || typeof raw !== 'string') return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }
  /* W31：空 catch 统一 diag 通道。同 tag+消息 60s 内只记一次防刷屏；
     pushLocalDiag 未就绪（09 未跑）时只做节流计数不抛。绝不回抛。 */
  function diagSwallow(tag, err) {
    var _diagSwallowSeen = diagSwallow._seen || (diagSwallow._seen = {});
    try {
      var msg = String((err && err.message) || err || '').slice(0, 160);
      var sig = String(tag || '?') + '|' + msg;
      var now = Date.now();
      if (now - (_diagSwallowSeen[sig] || 0) < 60000) return;
      _diagSwallowSeen[sig] = now;
      var keys = Object.keys(_diagSwallowSeen);
      if (keys.length > 300) keys.slice(0, keys.length - 300).forEach(function (k) { delete _diagSwallowSeen[k]; });
      if (typeof pushLocalDiag === 'function') pushLocalDiag('swallow', String(tag || '?'), 0, msg || '已忽略异常', 'WARN');
    } catch (eDiag) { /* diag 本身失败只能静默，避免递归 */ }
  }
  global.diagSwallow = diagSwallow;
  function invokeRust(cmd, payload) {
    if (typeof window === 'undefined' || !window.MuseBridge || typeof MuseBridge.invokeRust !== 'function') return null;
    try {
      return parseSafe(MuseBridge.invokeRust(String(cmd || ''), JSON.stringify(payload || {})));
    } catch (e) {
      return null;
    }
  }
  function queryRustEngineInfo() {
    var viaRpc = invokeRust('engine_info', {});
    if (viaRpc && typeof viaRpc === 'object' && viaRpc.engine) return viaRpc;
    if (typeof window !== 'undefined' && window.MuseBridge && typeof MuseBridge.getEngineInfo === 'function') {
      var direct = parseSafe(MuseBridge.getEngineInfo());
      if (direct && typeof direct === 'object') return direct;
    }
    return { engine: 'java-fallback', phase: 8, version: '4.2.2' };
  }
  function parseCheckinResponse(family, httpStatus, rawBody) {
    if (typeof window !== 'undefined' && window.MuseBridge && typeof MuseBridge.rustParseCheckinResponse === 'function') {
      try {
        var r = parseSafe(MuseBridge.rustParseCheckinResponse(String(family || 'newapi'), Number(httpStatus) || 0, String(rawBody || '')));
        if (r && typeof r === 'object' && r.kind) return r;
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('00:45', e); }
    }
    return invokeRust('parse_checkin_response', {
      family: String(family || 'newapi'),
      status: Number(httpStatus) || 0,
      rawBody: String(rawBody || '')
    });
  }
  function buildClientHeaders(ua, shape, sessionId, stripBeta, uid, veloera) {
    if (typeof window !== 'undefined' && window.MuseBridge && typeof MuseBridge.rustBuildClientHeadersEx === 'function') {
      try {
        var r = parseSafe(MuseBridge.rustBuildClientHeadersEx(
          String(ua || ''), String(shape || ''), String(sessionId || ''),
          !!stripBeta, String(uid || ''), !!veloera
        ));
        if (r && r.ok && r.headers && typeof r.headers === 'object') return r.headers;
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('00:61', e); }
    }
    return null;
  }
  function parseModelsCatalog(rawBody) {
    if (typeof window !== 'undefined' && window.MuseBridge && typeof MuseBridge.rustParseModelsCatalog === 'function') {
      try {
        return parseSafe(MuseBridge.rustParseModelsCatalog(String(rawBody || '')));
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('00:69', e); }
    }
    return invokeRust('parse_models_catalog', { rawBody: String(rawBody || '') });
  }
  function parseStationSnapshot(family, rawBody, quotaPerUnit) {
    if (typeof window !== 'undefined' && window.MuseBridge && typeof MuseBridge.rustParseStationSnapshot === 'function') {
      try {
        return parseSafe(MuseBridge.rustParseStationSnapshot(String(family || 'newapi'), String(rawBody || ''), Number(quotaPerUnit) || 500000));
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('00:77', e); }
    }
    return invokeRust('parse_station_snapshot', {
      family: String(family || 'newapi'),
      rawBody: String(rawBody || ''),
      quotaPerUnit: Number(quotaPerUnit) || 500000
    });
  }

  /* ---------------- SQLite v2 Full Lifecycle Runtime (Step 1 / 2 / 3 / 4) ---------------- */
  var _dbCbSeq = 0;
  var _dbCbs = (global.__museDbCallbacks && typeof global.__museDbCallbacks === 'object') ? global.__museDbCallbacks : (global.__museDbCallbacks = {});
  var _dbBootCache = null;
  var _dbKvCache = {};
  var _dbReady = false;
  var _dbReadOnly = false;
  var _dbStorageMode = 'sqlite_only'; // Pure SQLite mode locked in by default
  var _dbMigErr = '';
  var _dbHydratingKv = false;
  var _dbChatSyncTimer = null;
  var _dbTelSyncTimer = null;
  var _dbTelPending = null;
  var _dbChatPending = null;
  var _dbStSyncTimer = null, _dbStPending = null, _dbLedSyncTimer = null, _dbLedPending = null;

  var KV_KEYS = [
    'relayTheme', 'relay_filter', 'relayHaptics', 'relayDisplayScale', 'relayLockMode',
    'relayAutoCheckinCfg', 'relayAutoReloginCfg', 'relayAutoRefresh', 'relayBgSched',
    'relayUpdateCfg', 'relayFxMode', 'relayNames', 'relayToolsLeftCard', 'relay_palette_v3',
    'relayDailyCk', 'relayAutoCkCatchup', 'relayNodeLatency', 'relayCkLedgerAggV1',
    'relaySpendLedgerV1', 'relayLocalGwCfgV1', 'relayOvViewModeV1', 'relayOvCustomGrpV1', 'relayOvGrpCollapsedV1',
    'relayChatCfg_v3', 'relayChatConnectors_v2', 'relayChatWsMeta_v1',
    'relayChatPersistCompat_v1', 'relayChatPrompts_v1', 'relayModelSpeed_v1', 'relayRemarkTagsV1',
    'jz_ui_custom_v1', 'jz_low_bal_cfg_v1', 'jz_ignored_alerts_v1', 'relaySpManifest_v1', 'relaySpState_v1'
  ];
  var KV_SET = {};
  for (var _ki = 0; _ki < KV_KEYS.length; _ki++) KV_SET[KV_KEYS[_ki]] = true;

  var SHADOW_PURGE_KEYS = [
    'relayStations', 'relayStations.bak', 'relayCkLedger', 'relayChatSessions_v1',
    'relayChatRouteCache_v1', 'relayChatModelHealth_v1', 'relayModelPricing_v1',
    'relayChatWsMem_v1'
  ];

  var _prevDbRes = typeof global.__museDbResult === 'function' ? global.__museDbResult : null;
  global.__museDbResult = function (cbId, payload) {
    var fn = _dbCbs[cbId];
    if (fn) { delete _dbCbs[cbId]; try { fn(payload); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('00:122', e); } return; }
    if (_prevDbRes) { try { _prevDbRes(cbId, payload); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('00:123', e2); } }
  };

  function hasDbBridge() {
    return typeof window !== 'undefined' && window.MuseBridge
      && typeof MuseBridge.dbInvokeSync === 'function'
      && typeof MuseBridge.dbInvokeAsync === 'function';
  }

  function dbSync(cmd, payload) {
    if (!hasDbBridge()) return null;
    payload = payload || {};
    var sendPayload = payload;
    var isW = !!DB_WRITE_CMDS[cmd];
    var wKeyS = '';
    var prevSeqS = 0;
    var wSeqS = 0;
    if (isW) {
      wKeyS = dbWriteKey(cmd, payload);
      prevSeqS = _dbWriteSeqByKey[wKeyS] || 0;
      wSeqS = (_dbWriteSeqByKey[wKeyS] = prevSeqS + 1);
      if (cmd === 'db.syncChatSessions' || cmd === 'db.syncStations' || cmd === 'db.syncLedger' || cmd === 'db.clearLedger') {
        sendPayload = Object.assign({}, payload, { pageEpoch: currentDbPageEpoch(), writeSeq: wSeqS });
      }
    }
    var outRes = null;
    try {
      var started = window.mirrorPerf ? mirrorPerf.begin() : null;
      try { outRes = parseSafe(MuseBridge.dbInvokeSync(String(cmd), JSON.stringify(sendPayload))); }
      finally { if (started !== null) mirrorPerf.part('数据库同步调用', started); }
    } catch (e) {
      outRes = null;
    }
    /* B5 修复：同步写失败（如应用锁定/桥异常）且无更新写入推进时回退序号，避免误杀在途异步写与应急日志 */
    if (isW && !(outRes && outRes.ok && !outRes.skipped)) {
      if (_dbWriteSeqByKey[wKeyS] === wSeqS) _dbWriteSeqByKey[wKeyS] = prevSeqS;
    }
    return outRes;
  }

  /* 批一真机形状: SQLite 保存此前 fire-and-forget, 写失败(磁盘满/只读/
     桥异常)无人感知, 界面报已保存、重启读旧数据。现所有写命令都带
     回调确认: 失败自动重试(被更新的同类写取代则不重试旧快照),
     仍失败写入应急日志(localStorage)并提示用户, 下次启动在读库前
     同步回放日志再重新 bootstrap, 不让失败静默丢数据。 */
  var DB_WRITE_CMDS = {
    'db.syncStations': 1, 'db.syncLedger': 1, 'db.clearLedger': 1, 'db.syncChatSessions': 1,
    'db.putKv': 1, 'db.putKvBatch': 1, 'db.syncTelemetry': 1,
    'db.putDraft': 1, 'db.setStorageMode': 1, 'db.syncAfterRestore': 1
  };
  var _dbWriteSeqByKey = {};
  var _dbPageEpoch = 0;
  var _dbChatSessionsTruncated = false;
  function currentDbPageEpoch() {
    if (!_dbPageEpoch) _dbPageEpoch = Date.now();
    return _dbPageEpoch;
  }
  var _dbPendingWrites = 0;
  var _dbLastWriteError = '';
  var _dbWriteFailTipAt = 0;
  function dbWriteKey(cmd, payload) {
    if (cmd === 'db.syncLedger' || cmd === 'db.clearLedger') return 'db.ledger|';
    var sub = '';
    if (payload && payload.key) sub = String(payload.key);
    else if (payload && payload.sessionId) sub = String(payload.sessionId);
    return cmd + '|' + sub;
  }
  var _dbJournalKnownEmpty = null; /* null=未查 true=确认为空 false=可能有条目 */
  function dbJournalLoad() {
    try {
      var raw = localStorage.getItem('__jzDbJournal');
      var o = raw ? JSON.parse(raw) : null;
      var j = (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
      _dbJournalKnownEmpty = !Object.keys(j).length;
      return j;
    } catch (e) { _dbJournalKnownEmpty = false; return {}; }
  }
  function scrubJournalSecrets(j) {
    /* 网关密钥等秘密不进 journal/KV 明文:relayLocalGwCfgV1 值剥 apiKey */
    try {
      Object.keys(j || {}).forEach(function (k) {
        var ent = j[k];
        var scrubVal = function (v) {
          if (typeof v !== 'string' || v.indexOf('apiKey') < 0) return v;
          try {
            var o = JSON.parse(v);
            if (o && typeof o === 'object' && 'apiKey' in o) { delete o.apiKey; return JSON.stringify(o); }
          } catch (e) { typeof diagSwallow === 'function' && diagSwallow('00:empty', e); }
          return v;
        };
        if (ent && ent.payload) {
          if (ent.payload.key === 'relayLocalGwCfgV1') ent.payload.value = scrubVal(ent.payload.value);
          if (ent.payload.kv && ent.payload.kv.relayLocalGwCfgV1) {
            ent.payload.kv.relayLocalGwCfgV1 = scrubVal(ent.payload.kv.relayLocalGwCfgV1);
          }
          if (ent.payload.map && ent.payload.map.relayLocalGwCfgV1) {
            ent.payload.map.relayLocalGwCfgV1 = scrubVal(ent.payload.map.relayLocalGwCfgV1);
          }
        }
      });
    } catch (eSc) { typeof diagSwallow === 'function' && diagSwallow('00:empty', eSc); }
    return j;
  }
  function dbJournalSave(j) {
    scrubJournalSecrets(j);
    try {
      if (!Object.keys(j).length) localStorage.removeItem('__jzDbJournal');
      else localStorage.setItem('__jzDbJournal', JSON.stringify(j));
      _dbJournalKnownEmpty = !Object.keys(j).length;
      return true;
    } catch (e) { return false; }
  }
  function dbWriteFailedFinal(cmd, payload, err) {
    _dbLastWriteError = String(err || 'db write failed');
    var j = dbJournalLoad();
    j[dbWriteKey(cmd, payload)] = { cmd: cmd, payload: payload, at: Date.now(), error: _dbLastWriteError };
    var journaled = dbJournalSave(j);
    var now = Date.now();
    if (now - _dbWriteFailTipAt > 60000) {
      _dbWriteFailTipAt = now;
      setTimeout(function () {
        try {
          if (typeof tipMsg === 'function') {
            tipMsg(journaled
              ? '本地数据库保存失败，已记入应急日志，下次打开自动恢复 · 请尽快导出备份'
              : '本地数据库保存失败且应急日志写不下（存储空间不足？）· 请尽快导出备份', 4200);
          }
        } catch (eTip) { typeof diagSwallow === 'function' && diagSwallow('00:190', eTip); }
      }, 300);
    }
  }
  function dbAsync(cmd, payload, cb, attempt, origSeq) {
    payload = payload || {};
    var isWrite = !!DB_WRITE_CMDS[cmd];
    attempt = attempt || 0;
    if (!hasDbBridge() || _dbReadOnly) {
      var noBridgeRes = { ok: false, error: _dbReadOnly ? 'db_readonly' : 'no_bridge' };
      if (isWrite && hasDbBridge()) dbWriteFailedFinal(cmd, payload, noBridgeRes.error);
      if (typeof cb === 'function') cb(noBridgeRes);
      return;
    }
    var wKey = isWrite ? dbWriteKey(cmd, payload) : '';
    var wSeq = 0;
    if (isWrite && attempt === 0) {
      wSeq = (_dbWriteSeqByKey[wKey] = (_dbWriteSeqByKey[wKey] || 0) + 1);
    } else if (isWrite) {
      wSeq = Number(origSeq) || 0;
      if (!wSeq || (_dbWriteSeqByKey[wKey] || 0) !== wSeq) {
        if (typeof cb === 'function') cb({ ok: false, superseded: true, error: 'superseded_before_retry' });
        return;
      }
    }
    var sendPayload = (isWrite && (cmd === 'db.syncChatSessions' || cmd === 'db.syncStations' || cmd === 'db.syncLedger' || cmd === 'db.clearLedger'))
      ? Object.assign({}, payload, { pageEpoch: currentDbPageEpoch(), writeSeq: wSeq })
      : payload;
    var cbId = 'db_' + (++_dbCbSeq);
    if (isWrite) _dbPendingWrites++;
    var _dbTimeoutT = setTimeout(function () {
      var fnTo = _dbCbs[cbId];
      if (!fnTo) return;
      delete _dbCbs[cbId];
      fnTo({ ok: false, error: 'db_bridge_timeout' });
    }, 20000);
    _dbCbs[cbId] = function (res) {
      clearTimeout(_dbTimeoutT);
      if (isWrite) _dbPendingWrites = Math.max(0, _dbPendingWrites - 1);
      var skippedStale = !!(res && (res.superseded || res.skipped === 'stale_write_seq' || res.skipped === 'stale_page_epoch'));
      var okRes = !!(res && res.ok && !skippedStale);
      if (isWrite && !okRes) {
        var superseded = skippedStale || ((_dbWriteSeqByKey[wKey] || 0) !== wSeq);
        if (!superseded && attempt < 2) {
          setTimeout(function () {
            if ((_dbWriteSeqByKey[wKey] || 0) !== wSeq) {
              if (typeof cb === 'function') cb({ ok: false, superseded: true, error: 'superseded_in_backoff' });
              return;
            }
            dbAsync(cmd, payload, cb, attempt + 1, wSeq);
          }, attempt === 0 ? 800 : 2500);
          return;
        }
        if (!superseded) dbWriteFailedFinal(cmd, payload, (res && res.error) || 'db write failed');
      }
      if (isWrite && okRes) {
        _dbLastWriteError = '';
        if (_dbJournalKnownEmpty !== true) {
          var j2 = dbJournalLoad();
          if (j2[wKey]) { delete j2[wKey]; dbJournalSave(j2); }
        }
      }
      if (typeof cb === 'function') cb(res || { ok: false, error: 'empty' });
    };
    try {
      MuseBridge.dbInvokeAsync(String(cmd), JSON.stringify(sendPayload), cbId);
    } catch (e) {
      var fn = _dbCbs[cbId];
      delete _dbCbs[cbId];
      if (fn) fn({ ok: false, error: String(e) });
    }
  }
  function dbReplayJournal() {
    var j = dbJournalLoad();
    var keys = Object.keys(j);
    if (!keys.length || !hasDbBridge() || _dbReadOnly) return 0;
    var done = 0;
    keys.forEach(function (k) {
      var ent = j[k];
      if (!ent || !ent.cmd) { delete j[k]; return; }
      var replayPayload = Object.assign({}, ent.payload || {});
      delete replayPayload.pageEpoch;
      delete replayPayload.writeSeq;
      var res = dbSync(ent.cmd, replayPayload);
      if (res && res.ok && !res.skipped) { delete j[k]; done++; }
    });
    dbJournalSave(j);
    return done;
  }

  function collectKvMapFromLocalStorage() {
    var kv = {};
    for (var i = 0; i < KV_KEYS.length; i++) {
      var k = KV_KEYS[i];
      try {
        var v = localStorage.getItem(k);
        if (v !== null) {
          if (k === 'relayLocalGwCfgV1' && v.indexOf('apiKey') >= 0) {
            try { var _o = JSON.parse(v); if (_o && typeof _o === 'object') { delete _o.apiKey; v = JSON.stringify(_o); } } catch (eSc2) { typeof diagSwallow === 'function' && diagSwallow('00:empty', eSc2); }
          }
          kv[k] = v;
        }
      } catch (eKv) { typeof diagSwallow === 'function' && diagSwallow('00:261', eKv); }
    }
    return kv;
  }

  function collectLocalStorageSnapshot() {
    var snap = { appVersion: 'v4.2.2', kv: collectKvMapFromLocalStorage(), telemetry: {}, drafts: {} };
    try {
      var stRaw = localStorage.getItem('relayStations');
      if (stRaw) {
        var stArr = parseSafe(stRaw);
        if (Array.isArray(stArr)) snap.stations = stArr;
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('00:274', e); }
    try {
      var lgRaw = localStorage.getItem('relayCkLedger');
      if (lgRaw) {
        var lgArr = parseSafe(lgRaw);
        if (Array.isArray(lgArr)) snap.ckLedger = lgArr;
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('00:281', e); }
    try {
      var csRaw = localStorage.getItem('relayChatSessions_v1');
      if (csRaw) {
        var csArr = parseSafe(csRaw);
        if (Array.isArray(csArr)) snap.chatSessions = csArr;
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('00:288', e); }
    try {
      var wmRaw = localStorage.getItem('relayChatWsMem_v1');
      if (wmRaw) {
        var wmObj = parseSafe(wmRaw);
        if (wmObj && typeof wmObj === 'object') snap.wsMemories = wmObj;
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('00:295', e); }
    try {
      var rcObj = parseSafe(localStorage.getItem('relayChatRouteCache_v1') || '');
      if (rcObj && typeof rcObj === 'object') snap.telemetry.routeCache = rcObj;
      var mhObj = parseSafe(localStorage.getItem('relayChatModelHealth_v1') || '');
      if (mhObj && typeof mhObj === 'object') snap.telemetry.modelHealth = mhObj;
      var mpObj = parseSafe(localStorage.getItem('relayModelPricing_v1') || '');
      if (mpObj && typeof mpObj === 'object') snap.telemetry.modelPricing = mpObj;
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('00:303', e); }
    try {
      for (var di = 0; di < localStorage.length; di++) {
        var dk = localStorage.key(di);
        if (dk && dk.indexOf('relayChatDraft_') === 0) {
          var sid = dk.slice(15);
          var dv = localStorage.getItem(dk);
          if (sid && dv) snap.drafts[sid] = dv;
        }
      }
    } catch (eDr) { typeof diagSwallow === 'function' && diagSwallow('00:313', eDr); }
    return snap;
  }

  var _kvBatchPending = {};
  var _kvBatchTimer = null;
  function flushKvBatch() {
    if (_kvBatchTimer) { clearTimeout(_kvBatchTimer); _kvBatchTimer = null; }
    var keys = Object.keys(_kvBatchPending);
    if (!keys.length) return;
    var kv = {};
    keys.forEach(function (k) { kv[k] = _kvBatchPending[k]; });
    _kvBatchPending = {};
    dbAsync('db.putKvBatch', { kv: kv });
  }
  function queueKvWrite(k, v) {
    _kvBatchPending[k] = v;
    if (!_kvBatchTimer) _kvBatchTimer = setTimeout(flushKvBatch, 350);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', function () { if (document.hidden) flushKvBatch(); });
    window.addEventListener('pagehide', flushKvBatch);
  }
  function installKvAutoWriteThrough() {
    if (typeof window === 'undefined' || !window.Storage || !Storage.prototype || window.__jzKvHooked) return;
    window.__jzKvHooked = true;
    var origSet = Storage.prototype.setItem;
    var origRemove = Storage.prototype.removeItem;
    Storage.prototype.setItem = function (k, v) {
      origSet.call(this, k, v);
      try {
        if (this === window.localStorage && !_dbHydratingKv && _dbReady && KV_SET[String(k)]) {
          var ks = String(k);
          if (v == null) delete _dbKvCache[ks];
          else _dbKvCache[ks] = String(v);
          queueKvWrite(ks, v == null ? null : String(v));
        }
      } catch (eHook) { typeof diagSwallow === 'function' && diagSwallow('00:331', eHook); }
    };
    Storage.prototype.removeItem = function (k) {
      origRemove.call(this, k);
      try {
        if (this === window.localStorage && !_dbHydratingKv && _dbReady && KV_SET[String(k)]) {
          var ks2 = String(k);
          delete _dbKvCache[ks2];
          queueKvWrite(ks2, null);
        }
      } catch (eHook2) { typeof diagSwallow === 'function' && diagSwallow('00:341', eHook2); }
    };
  }

  function purgeShadowKeysNow(counter) {
    var removed = 0;
    for (var i = 0; i < SHADOW_PURGE_KEYS.length; i++) {
      var k = SHADOW_PURGE_KEYS[i];
      if (localStorage.getItem(k) !== null) {
        localStorage.removeItem(k);
        removed++;
        if (counter) counter.removed = removed;
      }
    }
    var extraKeys = [];
    for (var j = 0; j < localStorage.length; j++) {
      var lk = localStorage.key(j);
      if (lk && (lk.indexOf('relayChatDraft_') === 0 || lk.indexOf('relayStations.corrupt.') === 0)) {
        extraKeys.push(lk);
      }
    }
    for (var e = 0; e < extraKeys.length; e++) {
      localStorage.removeItem(extraKeys[e]);
      removed++;
      if (counter) counter.removed = removed;
    }
    return removed;
  }

  function autoPurgeLegacyShadowsIfSafe(bootObj) {
    if (_dbReadOnly || !bootObj || !bootObj.ok || !bootObj.migrated) return;
    try {
      // Safety guard: if old localStorage has stations, only purge once SQLite bootstrap confirms stations exist
      var hadOldStations = false;
      try {
        var oldSt = localStorage.getItem('relayStations');
        if (oldSt && oldSt.length > 4) hadOldStations = true;
      } catch (eOld) { typeof diagSwallow === 'function' && diagSwallow('00:378', eOld); }
      if (hadOldStations && (!Array.isArray(bootObj.stations) || !bootObj.stations.length)) return;
      purgeShadowKeysNow();
    } catch (ePurge) { typeof diagSwallow === 'function' && diagSwallow('00:381', ePurge); }
  }

  function ensureInitialized() {
    if (_dbBootCache !== null) return _dbBootCache;
    if (!hasDbBridge()) {
      _dbBootCache = { ok: false, migrated: false };
      return _dbBootCache;
    }
    var boot = dbSync('db.bootstrap', {});
    if (boot && boot.readOnly) _dbReadOnly = true;
    if (boot && boot.storageMode) _dbStorageMode = String(boot.storageMode);
    if (boot && Number(boot.pageEpoch) > 0) _dbPageEpoch = Number(boot.pageEpoch);
    if (boot && boot.chatSessionsTruncated) _dbChatSessionsTruncated = true;
    if (boot && boot.ok && boot.migrated) {
      _dbReady = true;
      _dbBootCache = boot;
      if (boot.kv && typeof boot.kv === 'object') {
        _dbHydratingKv = true;
        try {
          Object.keys(boot.kv).forEach(function (k) {
            try {
              if (boot.kv[k] != null) {
                var sval = String(boot.kv[k]);
                var forceFromDb = k === 'relayDailyCk' || k === 'relayAutoCkCatchup';
                var localVal = localStorage.getItem(k);
                if (!forceFromDb && localVal !== null && localVal !== sval) {
                  /* KV 批量写穿窗口内杀进程:localStorage 同步写为最新,
                     DB 镜像可能旧一拍。本地优先并回写 DB 自愈,
                     不让旧镜像覆盖新值(Q P0)。 */
                  _dbKvCache[k] = localVal;
                  queueKvWrite(k, localVal);
                } else {
                  _dbKvCache[k] = sval;
                  if (forceFromDb || localVal === null) localStorage.setItem(k, sval);
                }
              }
            } catch (eR) { typeof diagSwallow === 'function' && diagSwallow('00:410', eR); }
          });
        } finally {
          _dbHydratingKv = false;
        }
      }
      _dbStorageMode = 'sqlite_only';
      installKvAutoWriteThrough();
      if (dbReplayJournal() > 0) {
        var boot2 = dbSync('db.bootstrap', {});
        if (boot2 && boot2.ok && boot2.migrated) {
          if (Number(boot2.pageEpoch) > 0) _dbPageEpoch = Number(boot2.pageEpoch);
          _dbChatSessionsTruncated = !!boot2.chatSessionsTruncated;
          _dbBootCache = boot2; boot = boot2;
        }
      }
      autoPurgeLegacyShadowsIfSafe(boot);
      return _dbBootCache;
    }
    if (!_dbReadOnly) {
      var snap = collectLocalStorageSnapshot();
      var mig = dbSync('db.migrateFromLocalStorage', snap);
      if (mig && mig.ok) {
        _dbReady = true;
        _dbStorageMode = 'sqlite_only';
        _dbBootCache = dbSync('db.bootstrap', {}) || { ok: true, migrated: true };
        if (_dbBootCache && Number(_dbBootCache.pageEpoch) > 0) _dbPageEpoch = Number(_dbBootCache.pageEpoch);
        _dbChatSessionsTruncated = !!(_dbBootCache && _dbBootCache.chatSessionsTruncated);
        installKvAutoWriteThrough();
        autoPurgeLegacyShadowsIfSafe(_dbBootCache);
        return _dbBootCache;
      } else {
        _dbMigErr = (mig && mig.error) ? String(mig.error) : 'migration_failed';
      }
    }
    _dbBootCache = { ok: false, migrated: false, error: _dbMigErr };
    return _dbBootCache;
  }

  ensureInitialized();

  function dispatchPendingChatSync() {
    if (_dbChatSyncTimer) { clearTimeout(_dbChatSyncTimer); _dbChatSyncTimer = null; }
    var pending = _dbChatPending;
    _dbChatPending = null;
    if (!pending) return false;
    var cbs = Array.isArray(pending._cbs) ? pending._cbs : [];
    var sendObj = {
      sessions: pending.sessions,
      prune: pending.prune,
      deletedIds: pending.deletedIds,
      deletedWsIds: pending.deletedWsIds
    };
    dbAsync('db.syncChatSessions', sendObj, function (res) {
      var ok = !!(res && res.ok && !res.skipped);
      cbs.forEach(function (fn) { try { fn(ok, res, sendObj); } catch (eCb) { typeof diagSwallow === 'function' && diagSwallow('00:chatCb', eCb); } });
    });
    return true;
  }

  var MirrorDb = {
    isReady: function () { return _dbReady; },
    isReadOnly: function () { return _dbReadOnly; },
    getStorageMode: function () { return _dbStorageMode; },
    isSqliteOnly: function () { return _dbReady && !_dbReadOnly && _dbStorageMode === 'sqlite_only'; },
    isChatSessionsTruncated: function () { return _dbChatSessionsTruncated; },
    getPageEpoch: function () { return currentDbPageEpoch(); },
    getMigrationError: function () { return _dbMigErr; },
    getStatus: function () { return dbSync('db.status', {}); },
    getBootstrap: function () { return ensureInitialized(); },
    hydrateStations: function () {
      var b = ensureInitialized();
      if (b && b.ok && b.migrated && Array.isArray(b.stations)) return b.stations;
      return null;
    },
    hydrateLedger: function () {
      var b = ensureInitialized();
      if (b && b.ok && b.migrated && Array.isArray(b.ckLedger) && b.ckLedger.length) return b.ckLedger;
      return null;
    },
    exportChatSessionsSync: function () {
      var r = dbSync('db.exportChatSessions', {});
      return (r && r.ok && Array.isArray(r.chatSessions)) ? r : null;
    },
    hydrateChatSessions: function () {
      var b = ensureInitialized();
      if (b && b.ok && b.migrated && Array.isArray(b.chatSessions) && b.chatSessions.length) return b.chatSessions;
      return null;
    },
    hydrateWsMemories: function () {
      var b = ensureInitialized();
      if (b && b.ok && b.migrated && b.wsMemories && typeof b.wsMemories === 'object' && Object.keys(b.wsMemories).length) return b.wsMemories;
      return null;
    },
    hydrateRouteCache: function () {
      var b = ensureInitialized();
      if (b && b.ok && b.migrated && b.routeCache && typeof b.routeCache === 'object' && Object.keys(b.routeCache).length) return b.routeCache;
      return null;
    },
    hydrateModelPricing: function () {
      var b = ensureInitialized();
      if (b && b.ok && b.migrated && b.modelPricing && typeof b.modelPricing === 'object' && Object.keys(b.modelPricing).length) return b.modelPricing;
      return null;
    },
    hydrateModelHealth: function () {
      var b = ensureInitialized();
      if (b && b.ok && b.migrated && b.modelHealth && typeof b.modelHealth === 'object' && Object.keys(b.modelHealth).length) return b.modelHealth;
      return null;
    },
    setStorageModeAsync: function (mode, cb) {
      var m = (mode === 'sqlite_only') ? 'sqlite_only' : 'dual';
      dbAsync('db.setStorageMode', { mode: m }, function (res) {
        if (res && res.ok) _dbStorageMode = m;
        if (typeof cb === 'function') cb(res);
      });
    },
    purgeLegacyShadowKeys: function () {
      if (!_dbReady || _dbReadOnly) return { ok: false, removed: 0, error: 'SQLite 未就绪' };
      var counter = { removed: 0 };
      try {
        counter.removed = purgeShadowKeysNow(counter);
        return { ok: true, removed: counter.removed };
      } catch (err) {
        return { ok: false, removed: counter.removed, error: String(err) };
      }
    },
    exportEncryptedDbAsync: function (password, cb) {
      dbAsync('db.exportEncryptedDb', { password: String(password || '') }, cb);
    },
    restoreEncryptedDbAsync: function (envelope, password, cb) {
      dbAsync('db.restoreEncryptedDb', {
        envelope: String(envelope || ''),
        password: String(password || '')
      }, cb);
    },
    syncStationsAsync: function (stationsArr) {
      if (!_dbReady || !Array.isArray(stationsArr)) return;
      /* 全局流畅 P0:全量 SQLite upsert 1.2s latest-wins 合并,
         旧快照不排队;pagehide flushPending 立即刷 */
      _dbStPending = stationsArr;
      if (_dbStSyncTimer) clearTimeout(_dbStSyncTimer);
      _dbStSyncTimer = setTimeout(function () {
        _dbStSyncTimer = null;
        var pending = _dbStPending; _dbStPending = null;
        if (pending) dbAsync('db.syncStations', { stations: pending, prune: true });
      }, 1200);
    },
    syncStationsNow: function (stationsArr) {
      if (!_dbReady || _dbReadOnly || !Array.isArray(stationsArr)) return false;
      if (_dbStSyncTimer) { clearTimeout(_dbStSyncTimer); _dbStSyncTimer = null; }
      _dbStPending = null;
      var res = dbSync('db.syncStations', { stations: stationsArr, prune: true });
      return !!(res && res.ok && !res.skipped);
    },
    syncLedgerAsync: function (ledgerArr, aggObj) {
      if (!_dbReady || !Array.isArray(ledgerArr)) return;
      _dbLedPending = { ledger: ledgerArr, aggJson: aggObj ? JSON.stringify(aggObj) : null };
      if (_dbLedSyncTimer) clearTimeout(_dbLedSyncTimer);
      _dbLedSyncTimer = setTimeout(function () {
        _dbLedSyncTimer = null;
        var pending = _dbLedPending; _dbLedPending = null;
        if (pending) dbAsync('db.syncLedger', pending);
      }, 800);
    },
    clearLedgerNow: function (emptyAggObj) {
      if (!_dbReady) return false;
      var prevPending = _dbLedPending;
      var hadTimer = !!_dbLedSyncTimer;
      if (_dbLedSyncTimer) { clearTimeout(_dbLedSyncTimer); _dbLedSyncTimer = null; }
      var res = dbSync('db.clearLedger', { aggJson: JSON.stringify(emptyAggObj || { days: {}, seen: {} }) });
      if (res && res.ok && !res.skipped) {
        _dbLedPending = null;
        /* P1-02：清空成功后立刻清掉应急日志里残留的旧 syncLedger 条目，防止下次重启复活账本 */
        try {
          var jClr = dbJournalLoad();
          var jDirty = false;
          if (jClr['db.ledger|']) { delete jClr['db.ledger|']; jDirty = true; }
          if (jClr['db.syncLedger|']) { delete jClr['db.syncLedger|']; jDirty = true; }
          if (jDirty) dbJournalSave(jClr);
        } catch (eClrJ) { typeof diagSwallow === 'function' && diagSwallow('00:clearLedJournal', eClrJ); }
        return true;
      }
      /* B 修复：清空失败时保留此前尚未落库的缓冲明细并重排同步，防止丢数据 */
      if (prevPending) {
        _dbLedPending = prevPending;
        if (hadTimer && !_dbLedSyncTimer) {
          _dbLedSyncTimer = setTimeout(function () {
            _dbLedSyncTimer = null;
            var pRest = _dbLedPending; _dbLedPending = null;
            if (pRest) dbAsync('db.syncLedger', pRest);
          }, 800);
        }
      }
      return false;
    },
    syncChatSessionsAsync: function (sessionsArr, prune, deletedIds, extraOpts) {
      if (!_dbReady || !Array.isArray(sessionsArr)) return;
      extraOpts = extraOpts || {};
      if (_dbChatSyncTimer) clearTimeout(_dbChatSyncTimer);
      var prevDel = (_dbChatPending && Array.isArray(_dbChatPending.deletedIds)) ? _dbChatPending.deletedIds : [];
      var prevDelWs = (_dbChatPending && Array.isArray(_dbChatPending.deletedWsIds)) ? _dbChatPending.deletedWsIds : [];
      var prevCbs = (_dbChatPending && Array.isArray(_dbChatPending._cbs)) ? _dbChatPending._cbs : [];
      var mergedDel = [], delSeen = {};
      prevDel.concat(Array.isArray(deletedIds) ? deletedIds : []).forEach(function (did) {
        var s = String(did || '').trim();
        if (s && !delSeen[s]) { delSeen[s] = true; mergedDel.push(s); }
      });
      var mergedDelWs = [], delWsSeen = {};
      prevDelWs.concat(Array.isArray(extraOpts.deletedWsIds) ? extraOpts.deletedWsIds : []).forEach(function (wid) {
        var sw = String(wid || '').trim();
        if (sw && !delWsSeen[sw]) { delWsSeen[sw] = true; mergedDelWs.push(sw); }
      });
      var nextCbs = prevCbs.slice();
      if (typeof extraOpts.onDone === 'function') nextCbs.push(extraOpts.onDone);
      var effPrune = !!prune && !_dbChatSessionsTruncated;
      _dbChatPending = { sessions: sessionsArr, prune: effPrune, deletedIds: mergedDel, deletedWsIds: mergedDelWs, _cbs: nextCbs };
      _dbChatSyncTimer = setTimeout(dispatchPendingChatSync, 180);
    },
    syncChatSessionsNow: function (sessionsArr, prune, deletedIds, extraOpts) {
      if (!_dbReady || !Array.isArray(sessionsArr)) return false;
      extraOpts = extraOpts || {};
      var prevDel = (_dbChatPending && Array.isArray(_dbChatPending.deletedIds)) ? _dbChatPending.deletedIds : [];
      var prevDelWs = (_dbChatPending && Array.isArray(_dbChatPending.deletedWsIds)) ? _dbChatPending.deletedWsIds : [];
      var prevCbs = (_dbChatPending && Array.isArray(_dbChatPending._cbs)) ? _dbChatPending._cbs : [];
      if (_dbChatSyncTimer) { clearTimeout(_dbChatSyncTimer); _dbChatSyncTimer = null; }
      _dbChatPending = null;
      var mergedDel = [], delSeen = {};
      prevDel.concat(Array.isArray(deletedIds) ? deletedIds : []).forEach(function (did) {
        var s = String(did || '').trim();
        if (s && !delSeen[s]) { delSeen[s] = true; mergedDel.push(s); }
      });
      var mergedDelWs = [], delWsSeen = {};
      prevDelWs.concat(Array.isArray(extraOpts.deletedWsIds) ? extraOpts.deletedWsIds : []).forEach(function (wid) {
        var sw = String(wid || '').trim();
        if (sw && !delWsSeen[sw]) { delWsSeen[sw] = true; mergedDelWs.push(sw); }
      });
      var effPrune = !!prune && !_dbChatSessionsTruncated;
      var sendObj = { sessions: sessionsArr, prune: effPrune, deletedIds: mergedDel, deletedWsIds: mergedDelWs };
      var res = dbSync('db.syncChatSessions', sendObj);
      var ok = !!(res && res.ok && !res.skipped);
      if (!ok) {
        dbWriteFailedFinal('db.syncChatSessions', sendObj, (res && res.error) || 'sync_chat_failed');
      }
      prevCbs.forEach(function (fn) { try { fn(ok, res, sendObj); } catch (eCb) { typeof diagSwallow === 'function' && diagSwallow('00:chatNowCb', eCb); } });
      if (typeof extraOpts.onDone === 'function') {
        try { extraOpts.onDone(ok, res, sendObj); } catch (eCb2) { typeof diagSwallow === 'function' && diagSwallow('00:chatNowCb2', eCb2); }
      }
      return ok;
    },
    syncTelemetryNow: function (partial) {
      if (!_dbReady || !partial || typeof partial !== 'object') return false;
      if (_dbTelSyncTimer) { clearTimeout(_dbTelSyncTimer); _dbTelSyncTimer = null; }
      var payload = Object.assign(_dbTelPending || {}, partial);
      _dbTelPending = null;
      var res = dbSync('db.syncTelemetry', payload);
      return !!(res && res.ok);
    },
    syncTelemetryAsync: function (partial) {
      if (!_dbReady || !partial || typeof partial !== 'object') return;
      _dbTelPending = Object.assign(_dbTelPending || {}, partial);
      if (_dbTelSyncTimer) clearTimeout(_dbTelSyncTimer);
      _dbTelSyncTimer = setTimeout(function () {
        _dbTelSyncTimer = null;
        var payload = _dbTelPending;
        _dbTelPending = null;
        if (payload) dbAsync('db.syncTelemetry', payload);
      }, 300);
    },
    putDraftAsync: function (sessionId, draftStr) {
      if (!_dbReady || !sessionId) return;
      dbAsync('db.putDraft', {
        sessionId: String(sessionId),
        draft: draftStr == null ? null : String(draftStr)
      });
    },
    getKvSync: function (key) {
      if (!key) return null;
      var k = String(key);
      if (Object.prototype.hasOwnProperty.call(_dbKvCache, k)) return _dbKvCache[k];
      if (!hasDbBridge()) return null;
      if (typeof MuseBridge.dbGetKv === 'function') {
        try {
          var direct = MuseBridge.dbGetKv(k);
          if (typeof direct === 'string' && direct.length > 0) {
            _dbKvCache[k] = direct;
            return direct;
          }
        } catch (eDirect) { typeof diagSwallow === 'function' && diagSwallow('00:564', eDirect); }
      }
      var res = dbSync('db.getKv', { key: k });
      if (res && res.ok && res.found && res.value != null) {
        var sv = String(res.value);
        _dbKvCache[k] = sv;
        return sv;
      }
      return null;
    },
    putKvAsync: function (key, value) {
      if (!key) return;
      var k = String(key);
      if (value == null) delete _dbKvCache[k];
      else _dbKvCache[k] = String(value);
      if (!_dbReady) return;
      dbAsync('db.putKv', { key: k, value: value == null ? null : String(value) });
    },
    deleteKvAsync: function (key) {
      if (!key) return;
      var k = String(key);
      delete _dbKvCache[k];
      if (!_dbReady) return;
      dbAsync('db.putKv', { key: k, value: null });
    },
    putKvBatchAsync: function (kvObj) {
      if (!kvObj || typeof kvObj !== 'object') return;
      Object.keys(kvObj).forEach(function (k) {
        if (kvObj[k] == null) delete _dbKvCache[k];
        else _dbKvCache[k] = String(kvObj[k]);
      });
      if (!_dbReady) return;
      dbAsync('db.putKvBatch', { kv: kvObj });
    },
    listMessagesAsync: function (sessionId, beforeSeq, limit, cb) {
      dbAsync('db.listMessages', {
        sessionId: String(sessionId || ''),
        beforeSeq: beforeSeq == null ? 2147483647 : Number(beforeSeq),
        limit: limit || 50
      }, cb);
    },
    checkpointAsync: function (cb) {
      dbAsync('db.checkpoint', {}, cb);
    },
    getPendingWrites: function () { return _dbPendingWrites; },
    getLastWriteError: function () { return _dbLastWriteError; },
    flushPending: function () {
      flushKvBatch();
      if (_dbStSyncTimer) {
        clearTimeout(_dbStSyncTimer); _dbStSyncTimer = null;
        var stPending = _dbStPending; _dbStPending = null;
        if (stPending) dbAsync('db.syncStations', { stations: stPending, prune: true });
      }
      if (_dbLedSyncTimer) {
        clearTimeout(_dbLedSyncTimer); _dbLedSyncTimer = null;
        var ledPending = _dbLedPending; _dbLedPending = null;
        if (ledPending) dbAsync('db.syncLedger', ledPending);
      }
      if (_dbChatSyncTimer || _dbChatPending) {
        dispatchPendingChatSync();
      }
      if (_dbTelSyncTimer) {
        clearTimeout(_dbTelSyncTimer); _dbTelSyncTimer = null;
        var payload = _dbTelPending; _dbTelPending = null;
        if (payload) dbAsync('db.syncTelemetry', payload);
      }
      dbAsync('db.checkpoint', {});
    },
    syncAfterRestore: function (stationsArr, ledgerArr, aggObj) {
      if (!_dbReady) return;
      if (Array.isArray(stationsArr)) {
        dbAsync('db.syncStations', { stations: stationsArr, prune: true });
      }
      if (Array.isArray(ledgerArr)) {
        dbAsync('db.syncLedger', {
          ledger: ledgerArr,
          aggJson: aggObj ? JSON.stringify(aggObj) : null
        });
      }
      var mergedKv = Object.assign({}, collectKvMapFromLocalStorage(), _dbKvCache);
      dbAsync('db.putKvBatch', { kv: mergedKv });
      dbAsync('db.checkpoint', {});
      if (global.__dailyCk && typeof global.__dailyCk.reload === 'function') {
        try { global.__dailyCk.reload(); } catch (eRel) { typeof diagSwallow === 'function' && diagSwallow('00:638', eRel); }
      }
    }
  };

  try {
    global.addEventListener('pagehide', function () { try { MirrorDb.flushPending(); } catch (eF) { typeof diagSwallow === 'function' && diagSwallow('00:644', eF); } });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) { try { MirrorDb.flushPending(); } catch (eF2) { typeof diagSwallow === 'function' && diagSwallow('00:647', eF2); } }
      });
    }
  } catch (eFlushHook) { typeof diagSwallow === 'function' && diagSwallow('00:650', eFlushHook); }
  global.MirrorDb = MirrorDb;
  global.MirrorRustCore = {
    invokeRust: invokeRust,
    queryRustEngineInfo: queryRustEngineInfo,
    isRustCoreActive: function () { return queryRustEngineInfo().engine === 'rust+web'; },
    buildClientHeaders: buildClientHeaders,
    parseModelsCatalog: parseModelsCatalog,
    parseStationSnapshot: parseStationSnapshot,
    parseCheckinResponse: parseCheckinResponse
  };
})(typeof window !== 'undefined' ? window : this);
