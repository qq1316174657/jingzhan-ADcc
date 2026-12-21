/* ================= v4.1.10 Phase 8 · MirrorRustCore + MirrorDb SQLite 全生命周期运行时 ================= */
(function (global) {
  function parseSafe(raw) {
    if (!raw || typeof raw !== 'string') return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }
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
    return { engine: 'java-fallback', phase: 8, version: '4.1.13' };
  }
  function parseCheckinResponse(family, httpStatus, rawBody) {
    if (typeof window !== 'undefined' && window.MuseBridge && typeof MuseBridge.rustParseCheckinResponse === 'function') {
      try {
        var r = parseSafe(MuseBridge.rustParseCheckinResponse(String(family || 'newapi'), Number(httpStatus) || 0, String(rawBody || '')));
        if (r && typeof r === 'object' && r.kind) return r;
      } catch (e) {}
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
      } catch (e) {}
    }
    return null;
  }
  function parseModelsCatalog(rawBody) {
    if (typeof window !== 'undefined' && window.MuseBridge && typeof MuseBridge.rustParseModelsCatalog === 'function') {
      try {
        return parseSafe(MuseBridge.rustParseModelsCatalog(String(rawBody || '')));
      } catch (e) {}
    }
    return invokeRust('parse_models_catalog', { rawBody: String(rawBody || '') });
  }
  function parseStationSnapshot(family, rawBody, quotaPerUnit) {
    if (typeof window !== 'undefined' && window.MuseBridge && typeof MuseBridge.rustParseStationSnapshot === 'function') {
      try {
        return parseSafe(MuseBridge.rustParseStationSnapshot(String(family || 'newapi'), String(rawBody || ''), Number(quotaPerUnit) || 500000));
      } catch (e) {}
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

  var KV_KEYS = [
    'relayTheme', 'relay_filter', 'relayHaptics', 'relayDisplayScale', 'relayLockMode',
    'relayAutoCheckinCfg', 'relayAutoReloginCfg', 'relayAutoRefresh', 'relayBgSched',
    'relayUpdateCfg', 'relayFxMode', 'relayNames', 'relayToolsLeftCard', 'relay_palette_v3',
    'relayDailyCk', 'relayAutoCkCatchup', 'relayNodeLatency', 'relayCkLedgerAggV1',
    'relaySpendLedgerV1', 'relayLocalGwCfgV1', 'relayOvViewModeV1', 'relayOvCustomGrpV1', 'relayOvGrpCollapsedV1',
    'relayChatCfg_v3', 'relayChatConnectors_v2', 'relayChatWsMeta_v1',
    'relayChatPersistCompat_v1', 'relayChatPrompts_v1', 'relayModelSpeed_v1', 'relayRemarkTagsV1'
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
    if (fn) { delete _dbCbs[cbId]; try { fn(payload); } catch (e) {} return; }
    if (_prevDbRes) { try { _prevDbRes(cbId, payload); } catch (e2) {} }
  };

  function hasDbBridge() {
    return typeof window !== 'undefined' && window.MuseBridge
      && typeof MuseBridge.dbInvokeSync === 'function'
      && typeof MuseBridge.dbInvokeAsync === 'function';
  }

  function dbSync(cmd, payload) {
    if (!hasDbBridge()) return null;
    try {
      return parseSafe(MuseBridge.dbInvokeSync(String(cmd), JSON.stringify(payload || {})));
    } catch (e) {
      return null;
    }
  }

  function dbAsync(cmd, payload, cb) {
    if (!hasDbBridge() || _dbReadOnly) {
      if (typeof cb === 'function') cb({ ok: false, error: _dbReadOnly ? 'db_readonly' : 'no_bridge' });
      return;
    }
    var cbId = '';
    if (typeof cb === 'function') {
      cbId = 'db_' + (++_dbCbSeq);
      _dbCbs[cbId] = cb;
    }
    try {
      MuseBridge.dbInvokeAsync(String(cmd), JSON.stringify(payload || {}), cbId);
    } catch (e) {
      if (cbId && _dbCbs[cbId]) {
        delete _dbCbs[cbId];
        try { cb({ ok: false, error: String(e) }); } catch (e2) {}
      }
    }
  }

  function collectKvMapFromLocalStorage() {
    var kv = {};
    for (var i = 0; i < KV_KEYS.length; i++) {
      var k = KV_KEYS[i];
      try {
        var v = localStorage.getItem(k);
        if (v !== null) kv[k] = v;
      } catch (eKv) {}
    }
    return kv;
  }

  function collectLocalStorageSnapshot() {
    var snap = { appVersion: 'v4.1.13', kv: collectKvMapFromLocalStorage(), telemetry: {}, drafts: {} };
    try {
      var stRaw = localStorage.getItem('relayStations');
      if (stRaw) {
        var stArr = parseSafe(stRaw);
        if (Array.isArray(stArr)) snap.stations = stArr;
      }
    } catch (e) {}
    try {
      var lgRaw = localStorage.getItem('relayCkLedger');
      if (lgRaw) {
        var lgArr = parseSafe(lgRaw);
        if (Array.isArray(lgArr)) snap.ckLedger = lgArr;
      }
    } catch (e) {}
    try {
      var csRaw = localStorage.getItem('relayChatSessions_v1');
      if (csRaw) {
        var csArr = parseSafe(csRaw);
        if (Array.isArray(csArr)) snap.chatSessions = csArr;
      }
    } catch (e) {}
    try {
      var wmRaw = localStorage.getItem('relayChatWsMem_v1');
      if (wmRaw) {
        var wmObj = parseSafe(wmRaw);
        if (wmObj && typeof wmObj === 'object') snap.wsMemories = wmObj;
      }
    } catch (e) {}
    try {
      var rcObj = parseSafe(localStorage.getItem('relayChatRouteCache_v1') || '');
      if (rcObj && typeof rcObj === 'object') snap.telemetry.routeCache = rcObj;
      var mhObj = parseSafe(localStorage.getItem('relayChatModelHealth_v1') || '');
      if (mhObj && typeof mhObj === 'object') snap.telemetry.modelHealth = mhObj;
      var mpObj = parseSafe(localStorage.getItem('relayModelPricing_v1') || '');
      if (mpObj && typeof mpObj === 'object') snap.telemetry.modelPricing = mpObj;
    } catch (e) {}
    try {
      for (var di = 0; di < localStorage.length; di++) {
        var dk = localStorage.key(di);
        if (dk && dk.indexOf('relayChatDraft_') === 0) {
          var sid = dk.slice(15);
          var dv = localStorage.getItem(dk);
          if (sid && dv) snap.drafts[sid] = dv;
        }
      }
    } catch (eDr) {}
    return snap;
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
          dbAsync('db.putKv', { key: ks, value: v == null ? null : String(v) });
        }
      } catch (eHook) {}
    };
    Storage.prototype.removeItem = function (k) {
      origRemove.call(this, k);
      try {
        if (this === window.localStorage && !_dbHydratingKv && _dbReady && KV_SET[String(k)]) {
          var ks2 = String(k);
          delete _dbKvCache[ks2];
          dbAsync('db.putKv', { key: ks2, value: null });
        }
      } catch (eHook2) {}
    };
  }

  function autoPurgeLegacyShadowsIfSafe(bootObj) {
    if (_dbReadOnly || !bootObj || !bootObj.ok || !bootObj.migrated) return;
    try {
      // Safety guard: if old localStorage has stations, only purge once SQLite bootstrap confirms stations exist
      var hadOldStations = false;
      try {
        var oldSt = localStorage.getItem('relayStations');
        if (oldSt && oldSt.length > 4) hadOldStations = true;
      } catch (eOld) {}
      if (hadOldStations && (!Array.isArray(bootObj.stations) || !bootObj.stations.length)) return;
      for (var i = 0; i < SHADOW_PURGE_KEYS.length; i++) {
        var k = SHADOW_PURGE_KEYS[i];
        if (localStorage.getItem(k) !== null) localStorage.removeItem(k);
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
      }
    } catch (ePurge) {}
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
    if (boot && boot.ok && boot.migrated) {
      _dbReady = true;
      _dbBootCache = boot;
      if (boot.kv && typeof boot.kv === 'object') {
        _dbHydratingKv = true;
        try {
          var sqliteAuthoritative = (_dbStorageMode === 'sqlite_only');
          Object.keys(boot.kv).forEach(function (k) {
            try {
              if (boot.kv[k] != null) {
                var sval = String(boot.kv[k]);
                _dbKvCache[k] = sval;
                var forceFromDb = sqliteAuthoritative || k === 'relayDailyCk' || k === 'relayAutoCkCatchup';
                if (forceFromDb || localStorage.getItem(k) === null) {
                  localStorage.setItem(k, sval);
                }
              }
            } catch (eR) {}
          });
        } finally {
          _dbHydratingKv = false;
        }
      }
      _dbStorageMode = 'sqlite_only';
      installKvAutoWriteThrough();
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

  var MirrorDb = {
    isReady: function () { return _dbReady; },
    isReadOnly: function () { return _dbReadOnly; },
    getStorageMode: function () { return _dbStorageMode; },
    isSqliteOnly: function () { return _dbReady && !_dbReadOnly && _dbStorageMode === 'sqlite_only'; },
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
    setStorageModeAsync: function (mode, cb) {
      var m = (mode === 'sqlite_only') ? 'sqlite_only' : 'dual';
      dbAsync('db.setStorageMode', { mode: m }, function (res) {
        if (res && res.ok) _dbStorageMode = m;
        if (typeof cb === 'function') cb(res);
      });
    },
    purgeLegacyShadowKeys: function () {
      if (!_dbReady || _dbReadOnly) return { ok: false, removed: 0, error: 'SQLite 未就绪' };
      var removed = 0;
      try {
        for (var i = 0; i < SHADOW_PURGE_KEYS.length; i++) {
          var k = SHADOW_PURGE_KEYS[i];
          if (localStorage.getItem(k) !== null) {
            localStorage.removeItem(k);
            removed++;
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
        }
        return { ok: true, removed: removed };
      } catch (err) {
        return { ok: false, removed: removed, error: String(err) };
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
      dbAsync('db.syncStations', { stations: stationsArr, prune: true });
    },
    syncLedgerAsync: function (ledgerArr, aggObj) {
      if (!_dbReady || !Array.isArray(ledgerArr)) return;
      dbAsync('db.syncLedger', {
        ledger: ledgerArr,
        aggJson: aggObj ? JSON.stringify(aggObj) : null
      });
    },
    syncChatSessionsAsync: function (sessionsArr, prune) {
      if (!_dbReady || !Array.isArray(sessionsArr)) return;
      if (_dbChatSyncTimer) clearTimeout(_dbChatSyncTimer);
      var snapshot = sessionsArr;
      _dbChatSyncTimer = setTimeout(function () {
        _dbChatSyncTimer = null;
        dbAsync('db.syncChatSessions', { sessions: snapshot, prune: !!prune });
      }, 180);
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
        } catch (eDirect) {}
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
        try { global.__dailyCk.reload(); } catch (eRel) {}
      }
    }
  };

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
