  /* ================= v4.0.0 全原生能力控制层（震动 / 代理 / 应用锁 / 后台定时与小组件 / WebDAV / 诊断日志 / 加密备份） ================= */
  var hapticEnabled = true;
  var lockMode = 'off';
  var _bioUnlockedUntil = 0;
  var _bgPausedAt = 0;
  var _suppressLockUntil = 0;
  var _bioPrompting = false;
  var _pendingLockedShortcut = '';
  var _deferredBootAfterUnlock = false;
  var bgSchedCfg = { bgCheckin: false, bgRefresh: false, notify: true, time: '08:30', lowBalanceThreshold: 0 };
  var webDavInfo = { url: '', user: '', remoteFile: 'jingzhan-backup.json', autoDaily: false, hasPass: false, hasEncPass: false, lastSyncDay: '' };
  var backupCallbacks = {};
  var backupCbSeq = 0;
  function genSecCbId(prefix) {
    var rnd = '';
    try {
      if (window.crypto && typeof crypto.getRandomValues === 'function') {
        var b = new Uint8Array(12);
        crypto.getRandomValues(b);
        for (var i = 0; i < b.length; i++) rnd += b[i].toString(16).padStart(2, '0');
      }
    } catch (e) {}
    if (!rnd) rnd = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    return String(prefix || 'cb') + '_' + (++backupCbSeq) + '_' + rnd;
  }
  window.__museBackupSaved = function (id, res) { var cb = backupCallbacks[id]; if (cb) { delete backupCallbacks[id]; cb(res || { ok: false }); } };
  window.__museBackupPicked = function (id, res) { var cb = backupCallbacks[id]; if (cb) { delete backupCallbacks[id]; cb(res || { ok: false }); } };
  window.__museBackupDecrypted = function (id, res) { var cb = backupCallbacks[id]; if (cb) { delete backupCallbacks[id]; cb(res || { ok: false }); } };
  window.__museWebDavResult = function (id, res) { var cb = backupCallbacks[id]; if (cb) { delete backupCallbacks[id]; cb(res || { ok: false }); } };
  window.__museBiometricResult = function (id, res) { var cb = backupCallbacks[id]; if (cb) { delete backupCallbacks[id]; cb(res || { ok: false }); } };

  function hasV4Native() {
    return !!(window.MuseBridge && typeof MuseBridge.getNativeApiLevel === 'function' && MuseBridge.getNativeApiLevel() >= 4000);
  }
  function doHaptic(kind) {
    if (!hapticEnabled) return;
    if (window.MuseBridge && typeof MuseBridge.haptic === 'function') {
      try { MuseBridge.haptic(kind || 'tap'); return; } catch (e) {}
    }
    try { if (navigator && typeof navigator.vibrate === 'function') navigator.vibrate(kind === 'success' ? [12, 32, 18] : 10); } catch (e2) {}
  }
  function loadV4NativePrefs() {
    try {
      var hRaw = localStorage.getItem('relayHaptics');
      if (hRaw === '0') hapticEnabled = false;
      if (window.MuseBridge && typeof MuseBridge.isHapticsEnabled === 'function') hapticEnabled = !!MuseBridge.isHapticsEnabled();
    } catch (e) {}
    try {
      var lm = localStorage.getItem('relayLockMode');
      if (lm === 'sensitive' || lm === 'launch') lockMode = lm;
      if (window.MuseBridge && typeof MuseBridge.getLockMode === 'function') {
        var nlm = MuseBridge.getLockMode();
        if (nlm === 'off' || nlm === 'sensitive' || nlm === 'launch') lockMode = nlm;
      }
    } catch (e2) {}
    try {
      var rawBg = (window.MuseBridge && typeof MuseBridge.getBgSchedule === 'function')
        ? MuseBridge.getBgSchedule() : localStorage.getItem('relayBgSched');
      var pBg = parseJsonSafe(rawBg);
      if (pBg && typeof pBg === 'object') {
        bgSchedCfg.bgCheckin = !!pBg.bgCheckin;
        bgSchedCfg.bgRefresh = !!pBg.bgRefresh;
        bgSchedCfg.notify = pBg.notify !== false;
        if (typeof pBg.time === 'string' && /^\d{2}:\d{2}$/.test(pBg.time)) bgSchedCfg.time = pBg.time;
        bgSchedCfg.lowBalanceThreshold = Number(pBg.lowBalanceThreshold) || 0;
      }
    } catch (e3) {}
    try {
      if (window.MuseBridge && typeof MuseBridge.getWebDavConfig === 'function') {
        var wd = parseJsonSafe(MuseBridge.getWebDavConfig());
        if (wd && typeof wd === 'object') Object.assign(webDavInfo, wd);
      }
    } catch (e4) {}
  }
  loadV4NativePrefs();

  function toggleHaptics(on) {
    hapticEnabled = !!on;
    try { localStorage.setItem('relayHaptics', hapticEnabled ? '1' : '0'); } catch (e) {}
    if (window.MuseBridge && typeof MuseBridge.setHapticsEnabled === 'function') {
      try { MuseBridge.setHapticsEnabled(hapticEnabled); } catch (e2) {}
    }
    if (hapticEnabled) doHaptic('medium');
    var el = document.querySelector('#hapticRow .ar-state');
    if (el) el.textContent = hapticEnabled ? '已开启 · 按压/切换/到账细微震动' : '已关闭';
    tipMsg(hapticEnabled ? '已开启触感震动反馈' : '已关闭触感震动反馈');
  }

  function requestNativeBiometric(title, subtitle) {
    return new Promise(function (resolve) {
      if (!window.MuseBridge || typeof MuseBridge.requestBiometricAuth !== 'function') {
        resolve({ ok: true, unsupported: true });
        return;
      }
      var cbId = genSecCbId('bio');
      var timer = setTimeout(function () {
        if (backupCallbacks[cbId]) {
          delete backupCallbacks[cbId];
          resolve({ ok: false, error: '验证超时' });
        }
      }, 45000);
      backupCallbacks[cbId] = function (res) {
        clearTimeout(timer);
        resolve(res || { ok: false });
      };
      try { MuseBridge.requestBiometricAuth(title || '身份验证', subtitle || '请验证指纹或锁屏密码', cbId); }
      catch (e) { clearTimeout(timer); delete backupCallbacks[cbId]; resolve({ ok: false, error: '调用验证失败' }); }
    });
  }
  async function guardSensitiveAction(reason) {
    if (lockMode === 'off') return true;
    if (Date.now() < _bioUnlockedUntil) return true;
    var r = await requestNativeBiometric('敏感操作验证', reason || '请验证身份以继续');
    if (r && r.ok) {
      _bioUnlockedUntil = Date.now() + 15000;
      return true;
    }
    tipMsg('身份验证未通过 · 已取消操作');
    return false;
  }
  async function setAppLockMode(mode) {
    if (mode !== 'off' && mode !== 'sensitive' && mode !== 'launch') return;
    if (mode !== 'off') {
      if (!window.MuseBridge || typeof MuseBridge.requestBiometricAuth !== 'function') {
        tipMsg('需安装云编译完整原生 APK 启用指纹/面容锁');
        return;
      }
      if (typeof MuseBridge.isBiometricReady === 'function' && !MuseBridge.isBiometricReady()) {
        tipMsg('请先在手机系统设置中开启锁屏密码或指纹');
        return;
      }
      var vr = await requestNativeBiometric('启用应用锁', '验证通过后将开启保护');
      if (!vr || !vr.ok) { tipMsg('未通过验证 · 保持原设置'); return; }
      _bioUnlockedUntil = Date.now() + 60000;
    } else if (lockMode !== 'off') {
      var vr2 = await requestNativeBiometric('关闭应用锁', '请验证身份以关闭保护');
      if (!vr2 || !vr2.ok) { tipMsg('未通过验证 · 保持开启'); return; }
    }
    lockMode = mode;
    try { localStorage.setItem('relayLockMode', mode); } catch (e) {}
    if (window.MuseBridge && typeof MuseBridge.setLockMode === 'function') {
      try { MuseBridge.setLockMode(mode); } catch (e2) {}
    }
    var seg = document.getElementById('lockSeg');
    if (seg) {
      Array.prototype.forEach.call(seg.querySelectorAll('.theme-btn'), function (b) {
        b.classList.toggle('on', b.getAttribute('data-val') === lockMode);
      });
      syncPillThumb(seg, true);
    }
    var stEl = document.getElementById('lockRowState');
    if (stEl) stEl.textContent = lockMode === 'launch' ? '启动时验证身份' : (lockMode === 'sensitive' ? '复制密钥与导出备份时验证' : '未开启');
    doHaptic('success');
    tipMsg(lockMode === 'off' ? '已关闭应用锁' : (lockMode === 'launch' ? '已开启启动应用锁' : '已开启敏感操作保护'));
  }
  async function unlockAppLaunchMask() {
    if (_bioPrompting) return;
    _bioPrompting = true;
    try {
      var r = await requestNativeBiometric('解锁镜站', '请验证指纹、面容或锁屏密码');
      if (r && r.ok) {
        _bioUnlockedUntil = Date.now() + 90000;
        _bgPausedAt = 0;
        var mask = document.getElementById('appLockMask');
        if (mask) mask.classList.remove('show');
        if (window.MuseBridge && typeof MuseBridge.setAppLockedRuntime === 'function') { try { MuseBridge.setAppLockedRuntime(false); } catch (eL) {} }
        /* N-02: while locked, native storeGet returns null and that null may
           have been cached; drop the cache so credentials/config re-read
           fresh now that the lock is open. */
        if (typeof Store !== 'undefined' && typeof Store.clearCache === 'function') Store.clearCache();
        if (typeof consumeNativeBgUpdates === 'function') { try { consumeNativeBgUpdates(); } catch (eBg) {} }
        ['tabViewport', 'detailHost'].forEach(function (id0) { var el0 = document.getElementById(id0); if (el0) el0.removeAttribute('inert'); });
        var _wasDeferredBoot = !!_deferredBootAfterUnlock;
        if (_deferredBootAfterUnlock) {
          _deferredBootAfterUnlock = false;
          maybeRunAutoDailyWebDav();
          maybeAutoCheckAppUpdate();
        }
        setTimeout(flushPendingUpdatePrompt, 180);
        if (_pendingLockedShortcut) {
          var act = _pendingLockedShortcut;
          _pendingLockedShortcut = '';
          if (_wasDeferredBoot && (act === 'conn' || act === 'checkin')) {
            _startupRunning = true;
            _queuedShortcutAction = act;
            if (act === 'conn') switchTab('tools');
          } else {
            window.__mirrorShortcutAction(act);
          }
        }
        if (_wasDeferredBoot) {
          setTimeout(startupFlow, 120);
        }
      }
    } finally {
      _bioPrompting = false;
    }
  }
  function maybeShowLaunchLock() {
    if (lockMode !== 'launch' || !hasV4Native()) return;
    if (Date.now() < _bioUnlockedUntil) return;
    if (window.MuseBridge && typeof MuseBridge.setAppLockedRuntime === 'function') { try { MuseBridge.setAppLockedRuntime(true); } catch (eL) {} }
    if (typeof Store !== 'undefined' && typeof Store.clearCache === 'function') Store.clearCache();
    ['chatPreviewOverlay', 'chatSketchOverlay', 'chatImgViewer', 'updateSheet'].forEach(function (oid) {
      var oel = document.getElementById(oid); if (oel) oel.classList.remove('open');
    });
    if (typeof closeChatUpBar === 'function') closeChatUpBar();
    ['tabViewport', 'detailHost'].forEach(function (id0) { var el0 = document.getElementById(id0); if (el0) el0.setAttribute('inert', ''); });
    var mask = document.getElementById('appLockMask');
    if (mask) mask.classList.add('show');
    setTimeout(unlockAppLaunchMask, 160);
  }

  /* 按站点代理分流 */
  function readProxyFromForm() {
    if (formProxyMode === 'system') return null;
    if (formProxyMode === 'direct') return { mode: 'direct', host: '', port: 0 };
    var raw = (document.getElementById('fProxyAddr') && document.getElementById('fProxyAddr').value.trim()) || '';
    var cleaned = raw.replace(/^(https?|socks5?):\/\//i, '').split('/')[0].trim();
    var colon = cleaned.lastIndexOf(':');
    if (colon <= 0) return null;
    var host = cleaned.slice(0, colon).trim();
    if (host.charAt(0) === '[' && host.charAt(host.length - 1) === ']') host = host.slice(1, -1).trim();
    var portStr = cleaned.slice(colon + 1).trim();
    if (!/^\d{1,5}$/.test(portStr)) return null;
    var port = parseInt(portStr, 10);
    if (!host || /\s/.test(host) || port <= 0 || port > 65535) return null;
    return { mode: formProxyMode, host: host, port: port };
  }
  function syncNativeProxyMap() {
    if (!window.MuseBridge || typeof MuseBridge.setProxyMap !== 'function') return;
    var map = {};
    stations.forEach(function (st) {
      if (!st || !st.proxy || !st.proxy.mode || st.proxy.mode === 'system') return;
      var o1 = siteOrigin(st);
      if (o1) map[o1] = st.proxy;
      if (st.apiHost) { var o2 = originOf(st.apiHost); if (o2) map[o2] = st.proxy; }
      if (st.apiBase) { var o3 = originOf(upHttps(st.apiBase)); if (o3) map[o3] = st.proxy; }
    });
    var _pmJson = JSON.stringify(map);
    if (window.__lastProxyMapJson === _pmJson) return; /* v4.0.67 脏检查：没变不调桥，省每次保存的 Keystore 加密 */
    window.__lastProxyMapJson = _pmJson;
    try { MuseBridge.setProxyMap(_pmJson); } catch (e) { window.__lastProxyMapJson = null; }
  }

  /* 后台调度 + 桌面小组件元数据同步 */
  var _metaSyncT = null;
  function syncNativeMetaToAndroid(immediate) {
    if (!window.MuseBridge || typeof MuseBridge.syncNativeMeta !== 'function') return;
    var run = function () {
      _metaSyncT = null;
      if (typeof isMotionBusy === 'function' && isMotionBusy()) {
        _metaSyncT = setTimeout(run, 280);
        return;
      }
      try {
        var bgMeta = [];
        var wRowsAll = [];
        var totalUsd = 0, todayCostUsd = 0, connN = 0, eligN = 0, doneN = 0, warnN = 0, okN = 0;
        stations.forEach(function (st, stIdx) {
          syncActiveToAccount(st);
          var dc = dispCur(st);
          var accts = ensureAccounts(st);
          var stHasWarn = false;
          var stWarnTag = '';
          var stWarnLvl = 'err';
          var stEligCk = false;
          var stHasTodoCk = false;
          var isVoCny = !!(st.voCurrency && String(st.voCurrency).toUpperCase() === 'CNY') || (dc.key === 'CNY');
          var isUsdCountable = (dc.key === 'USD' && !dc.points && !dc.tokens && !dc.requests && !dc.custom && billingModeOf(st) !== 'payg' && billingModeOf(st) !== 'unmetered');
          var _subDlW = billingModeOf(st) === 'subscription' ? subscriptionDaysLeft(st) : null;
          var stMeta = {
            id: st.id, name: st.name, siteUrl: st.siteUrl, apiHost: st.apiHost || st.siteUrl || '',
            apiBase: effApiBase(st), probeUa: st.probeUa || '', customHeaders: sanitizeCustomHeaders(st.customHeaders) || null,
            activeAcctId: st.activeAcctId || 'default',
            type: st.type || 'newapi', adapterResolved: st.adapterResolved || '',
            veloera: !!st.veloera, quotaPerUnit: st.quotaPerUnit || 500000,
            reloginCk: isReloginCk(st), checkinDisabled: isCheckinDisabled(st), ckApi: st.ckApi || null,
            sub2NoRefresh: !!st.sub2NoRefresh,
            srvClockOffsetMs: stationClockOffsetMs(st),
            voCny: isVoCny,
            nativeCurrency: st.nativeCurrency || st.voCurrency || '',
            billingMode: billingModeOf(st),
            providerKind: detectProviderKind(st) || '',
            lowBalThreshold: (st.lowBalThreshold != null && Number(st.lowBalThreshold) > 0) ? Number(st.lowBalThreshold) : 0,
            subExpireAt: st.subExpireAt || '',
            subDaysLeft: _subDlW,
            points: !!dc.points,
            dispType: st.dispType || '',
            tokens: !!dc.tokens,
            requestsUnit: !!dc.requests,
            sym: dc.sym || '$', rate: dc.rate || 1,
            accounts: accts.map(function (a) {
              var bal = (a.live && a.live.balance != null) ? a.live.balance : null;
              if (bal != null && isUsdCountable) totalUsd += bal;
              if (a.live && a.live.todayCost != null && !dc.points && !dc.tokens) {
                var stDayW = typeof stationTodayStr === 'function' ? stationTodayStr(st) : todayStr();
                var tcDayW = a.live.todayCostDay || (a.live.updatedAt ? fmtLocalDate(new Date(Number(a.live.updatedAt))) : '');
                if (!tcDayW || tcDayW === stDayW) {
                  var tc = Number(a.live.todayCost) || 0;
                  if (!isVoCny) todayCostUsd += tc;
                }
              }
              var aBannedBg = typeof isAcctBanned === 'function' && isAcctBanned(st, a);
              if (!aBannedBg && acctCheckinEligible(st, a)) {
                eligN++;
                stEligCk = true;
                if (acctCheckinToday(st, a)) doneN++;
                else stHasTodoCk = true;
              }
              var acs = aBannedBg ? null : connSummaryFor(st, a);
              var cState = (acs && !acs.staleModel) ? (acs.ok ? 'ok' : (acs.skipped ? 'selftest' : (acs.noKey ? 'nokey' : (acs.existent ? 'existent' : 'fail')))) : '';
              var aTag = '', aLvl = 'err';
              if (aBannedBg) { aTag = '封禁'; aLvl = 'err'; }
              else if (a.state === 'needlogin') { aTag = '掉线'; aLvl = 'warn'; }
              else if (!a.usageDisabled && acs && !acs.ok && !acs.staleModel && !acs.skipped) {
                if (acs.noKey) { aTag = '无钥'; aLvl = 'warn'; }
                else if (acs.existent) { aTag = '探针'; aLvl = 'warn'; }
                else { aTag = '不通'; aLvl = 'err'; }
              } else if (a.state === 'error') { aTag = '异常'; aLvl = 'err'; }
              if (aTag) {
                if (!stHasWarn || (stWarnLvl === 'warn' && aLvl === 'err')) {
                  stHasWarn = true;
                  stWarnTag = aTag;
                  stWarnLvl = aLvl;
                }
              }
              return {
                id: a.id, label: a.label || '主号', usageDisabled: !!a.usageDisabled,
                banned: aBannedBg,
                dispName: acctDisplayName(st, a),
                credKey: credKeyOf(st, a),
                acctKey: acctKeyOf(st, a),
                state: a.state || 'idle',
                connState: cState,
                checkin: (aBannedBg || isCheckinDisabled(st, a)) ? 'none' : (a.checkin || 'pending'),
                checkinDay: a.checkinDay || '',
                srvClockOffsetMs: stationClockOffsetMs(a && a._srvMs ? a : st),
                balance: bal
              };
            })
          };
          bgMeta.push(stMeta);
          var stConn = stationConnected(st);
          if (stConn) connN++;
          if (stHasWarn) warnN++;
          else if (stConn) okN++;
          var actA = activeAcctOf(st);
          var totWBal = (typeof stationTotalBalanceOf === 'function')
            ? stationTotalBalanceOf(st).balance
            : ((actA && actA.live && actA.live.balance != null) ? actA.live.balance : null);
          var ckFlag = stEligCk ? (stHasTodoCk ? 'todo' : 'done') : '';
          var wRow = {
            name: st.name,
            val: totWBal != null ? fmtMoney(st, totWBal) : '—',
            ok: !stHasWarn,
            ck: ckFlag
          };
          if (stHasWarn) {
            wRow.tag = stWarnTag;
            wRow.lvl = stWarnLvl;
          }
          var prio = stHasWarn ? (stWarnLvl === 'err' ? 0 : 1) : (ckFlag === 'todo' ? 2 : (stConn ? 3 : 4));
          wRowsAll.push({ prio: prio, idx: stIdx, row: wRow });
        });
        wRowsAll.sort(function (a, b) { return (a.prio - b.prio) || (a.idx - b.idx); });
        var wItems = wRowsAll.slice(0, 6).map(function (x) { return x.row; });
        var incSnap = aggregateCkIncome();
        var ckDen = Math.max(eligN, doneN);
        var todoRem = Math.max(0, ckDen - doneN);
        var rightVStr;
        if (incSnap.todayUsd > 0.0001) {
          rightVStr = '今日进账 ' + fmtUsdCompact(incSnap.todayUsd);
        } else if (warnN > 0) {
          rightVStr = '正常 ' + okN + ' · 异常 ' + warnN;
        } else if (todoRem > 0) {
          rightVStr = '待签 ' + todoRem + ' 项';
        } else if (todayCostUsd > 0.0001) {
          rightVStr = '今日用 $' + todayCostUsd.toFixed(2);
        } else {
          rightVStr = '正常 ' + okN + ' 家 · 全畅通';
        }
        var wSnap = {
          time: '更新 ' + fmtTime(Date.now()),
          leftK: '总余额 · 已接 ' + connN + '/' + stations.length + ' 家',
          balOnly: '$' + totalUsd.toFixed(2),
          totalBal: '$' + totalUsd.toFixed(2) + ' · ' + connN + '家',
          ckText: '今日已签 ' + doneN + '/' + ckDen,
          allCkDone: ckDen > 0 && todoRem === 0,
          rightV: rightVStr,
          todayIncomeUsd: incSnap.todayUsd,
          todayIncomeDay: todayStr(),
          connCount: connN,
          okCount: okN,
          warnCount: warnN,
          totalCount: stations.length,
          items: wItems
        };
        MuseBridge.syncNativeMeta(JSON.stringify(bgMeta), JSON.stringify(wSnap));
      } catch (e) {}
    };
    if (immediate) {
      if (_metaSyncT) clearTimeout(_metaSyncT);
      run();
    } else if (!_metaSyncT) {
      _metaSyncT = setTimeout(run, 450);
    }
  }
  function resolveBgRecordBizDay(vst, up, rawDay, eventTs) {
    var hasRaw = (typeof rawDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawDay));
    var ts = Number(eventTs || (up && (up.checkinAt || up.at))) || 0, stOff = stationClockOffsetMs(vst);
    var upOff = (up && up.srvClockOffsetMs != null && isFinite(Number(up.srvClockOffsetMs))) ? Number(up.srvClockOffsetMs) : null;
    var hasStClock = !!(vst && vst._srvMs && vst._srvRecvMs), effOff = hasStClock ? stOff : (upOff != null ? upOff : 0);
    if (ts > 0 && (hasStClock || upOff != null)) return stationDayAt(vst, ts, effOff);
    if (hasRaw) return rawDay; if (ts > 0) return fmtLocalDate(new Date(ts));
    return typeof stationTodayStr === 'function' ? stationTodayStr(vst) : todayStr();
  }
  function consumeNativeBgUpdates() {
    if (!window.MuseBridge) return;
    if (typeof Store !== 'undefined' && typeof Store.clearCache === 'function') Store.clearCache();
    var hasBatchPeek = (typeof MuseBridge.peekBgUpdatesBatch === 'function' && typeof MuseBridge.ackBgUpdatesSelective === 'function');
    var usePeekAck = hasBatchPeek || (typeof MuseBridge.peekBgUpdates === 'function' && (typeof MuseBridge.ackBgUpdatesSelective === 'function' || typeof MuseBridge.ackBgUpdates === 'function'));
    if (!usePeekAck && typeof MuseBridge.consumeBgUpdates !== 'function') return;
    var anyUiChanged = false, pendingRemain = 0;
    try {
      var maxRounds = hasBatchPeek ? 25 : 1;
      for (var round = 0; round < maxRounds; round++) {
        var arr = null, hasMore = false;
        if (hasBatchPeek) { var bObj = parseJsonSafe(MuseBridge.peekBgUpdatesBatch(200)); arr = (bObj && Array.isArray(bObj.items)) ? bObj.items : []; pendingRemain = Number(bObj && bObj.remaining) || 0; hasMore = !!(bObj && bObj.hasMore); }
        else { arr = parseJsonSafe(usePeekAck ? MuseBridge.peekBgUpdates() : MuseBridge.consumeBgUpdates()); }
        if (!Array.isArray(arr) || !arr.length) break;
        var preStationsSnap = null; try { preStationsSnap = JSON.stringify(stations); } catch (eSnap) {}
        var stationChanged = false, recordStates = [], unmatchedCount = 0, anyFailedRecord = false;
        arr.forEach(function (up) {
          if (!up || !up.stId) return;
          var upAt = Number(up.at) || 0, st = byId(up.stId); if (!st) { unmatchedCount++; return; }
          var acct = acctByIdExact(st, up.acctId || 'default');
          if (!acct) { recordStates.push({ stId: up.stId, acctId: up.acctId || 'default', at: upAt, needsStation: false, ledgerOk: true, credOk: true }); return; }
          var vst = makeAcctRunner(st, acct), curLiveAt = (vst.live && Number(vst.live.updatedAt)) || 0, upBalAt = Number(up.balAt || (up.balFresh === true ? up.at : 0)) || 0;
          var isFreshBg = !upAt || upAt >= curLiveAt, recNeedsStation = false, recLedgerOk = true, recCredOk = true;
          if (up.balance != null && isFinite(up.balance) && up.balFresh === true && (!upBalAt || upBalAt >= curLiveAt)) {
            if (!vst.live) vst.live = { balance: up.balance, totalCost: null, requests: null, todayCost: null, sess: null };
            else { var prevLiveDay = vst.live.updatedAt ? fmtLocalDate(new Date(Number(vst.live.updatedAt))) : '', newLiveDay = fmtLocalDate(new Date(upBalAt || Date.now())); if (prevLiveDay && prevLiveDay !== newLiveDay) { vst.live.todayCost = null; vst.live.todayCostDay = null; } vst.live.balance = up.balance; }
            applyBalanceDeltaCheckinRecognition(vst, up.balance, { skipCheckinMark: true });
            vst.live.updatedAt = upBalAt || Date.now(); if (!up.expired && !up.netError) syncAcctLoginState(vst, 'valid', { at: upBalAt || Date.now(), via: '后台同步', text: '后台同步有效' }); recNeedsStation = true;
          }
          var resolvedCkDay = null;
          if (up.checkinDone && !isCheckinDisabled(st, acct)) {
            var rawCkDay = (typeof up.checkinDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(up.checkinDay)) ? up.checkinDay : '';
            resolvedCkDay = resolveBgRecordBizDay(vst, up, rawCkDay, Number(up.checkinAt || up.at) || 0);
            if (!vst.checkinDay || resolvedCkDay >= vst.checkinDay) { vst.checkin = 'done'; vst.checkinDay = resolvedCkDay; recNeedsStation = true; }
          }
          if (Array.isArray(up.deltaLedger) && up.deltaLedger.length) {
            up.deltaLedger.forEach(function (dl) {
              if (!dl) return;
              var dlAmt = (dl.usd > 0.0001) ? dl.usd : ((dl.points > 0.0001) ? dl.points : ((dl.cny > 0.0001) ? dl.cny : 0));
              if (dlAmt > 0.0001) {
                var dlDay = dl.day || up.checkinDay || '';
                if (dl.at) dlDay = resolveBgRecordBizDay(vst, up, dlDay, dl.at);
                else if (resolvedCkDay && (!dl.day || dl.day === up.checkinDay)) dlDay = resolvedCkDay;
                if (!recordCkIncome(vst, dlAmt, 'bg', dlDay)) recLedgerOk = false; else anyUiChanged = true;
              }
            });
          } else {
            var bgAmt = (up.deltaUsd > 0.0001) ? up.deltaUsd : ((up.deltaPoints > 0.0001) ? up.deltaPoints : ((up.deltaCny > 0.0001) ? up.deltaCny : 0));
            if (bgAmt > 0.0001) {
              var dDay = resolvedCkDay || resolveBgRecordBizDay(vst, up, up.deltaDay || up.checkinDay || '', up.checkinAt || up.at);
              if (!recordCkIncome(vst, bgAmt, 'bg', dDay)) recLedgerOk = false; else anyUiChanged = true;
            }
          }
          if (isFreshBg) {
            if (up.expired && !up.wafBlocked) { syncAcctLoginState(vst, 'expired', { at: upAt || Date.now(), text: '后台同步发现登录失效' }); recNeedsStation = true; }
            else if (up.wafBlocked) { syncAcctLoginState(vst, 'waf', { at: upAt || Date.now(), skipCred: true }); recNeedsStation = true; }
            else if (up.netError) { vst.state = 'error'; syncAcctLoginState(vst, 'net', { at: upAt || Date.now(), skipCred: true }); recNeedsStation = true; }
          }
          var curCs = connSummaryOf(vst), curCsAt = (curCs && Number(curCs.at)) || 0;
          if (up.apiProbe === 'fail' || up.apiProbe === 'net_err') { if ((!curCs || curCs.ok) && (!upAt || upAt >= curCsAt)) { var bgRsn = up.apiProbe === 'fail' ? '密钥被拒' : '接口不可达', cWr = getCred(vst) || {}; cWr.connSummary = { ok: false, cat: bgRsn, reason: bgRsn, text: '不通 · ' + bgRsn, at: upAt || Date.now(), bg: true }; if (!setCred(vst, cWr)) recCredOk = false; else anyUiChanged = true; } }
          else if ((up.apiProbe === 'ok' || (up.balance != null && up.balFresh === true && !up.expired && !up.netError)) && curCs && curCs.bg && !curCs.ok && (!upAt || upAt >= curCsAt)) { var cClr = getCred(vst) || {}; delete cClr.connSummary; if (!setCred(vst, cClr)) recCredOk = false; else anyUiChanged = true; }
          if (recNeedsStation) { commitAcctRunner(vst, { noSave: true }); stationChanged = true; }
          if (!recLedgerOk || !recCredOk) anyFailedRecord = true;
          recordStates.push({ stId: up.stId, acctId: up.acctId || 'default', at: upAt, needsStation: recNeedsStation, ledgerOk: recLedgerOk, credOk: recCredOk });
        });
        var stationPersistedOk = true;
        if (stationChanged) { stationPersistedOk = saveStations('now'); if (!stationPersistedOk && preStationsSnap) { try { var restored = JSON.parse(preStationsSnap); if (Array.isArray(restored)) stations = restored; } catch (eRest) {} } else if (stationPersistedOk) anyUiChanged = true; }
        var ackKeys = [], ackMaxAt = 0;
        recordStates.forEach(function (rs) { if ((!rs.needsStation || stationPersistedOk) && rs.ledgerOk && rs.credOk) { ackKeys.push({ stId: rs.stId, acctId: rs.acctId, at: rs.at }); if (rs.at > ackMaxAt) ackMaxAt = rs.at; } else anyFailedRecord = true; });
        if (usePeekAck && ackKeys.length) { try { if (typeof MuseBridge.ackBgUpdatesSelective === 'function') MuseBridge.ackBgUpdatesSelective(JSON.stringify(ackKeys)); else if (!anyFailedRecord && unmatchedCount === 0 && ackMaxAt > 0) MuseBridge.ackBgUpdates(ackMaxAt); } catch (eAck) {} }
        if (!hasMore || !ackKeys.length || anyFailedRecord || !stationPersistedOk) break;
      }
      if (anyUiChanged) refreshUiSync();
      if (pendingRemain > 0 && typeof tipMsg === 'function') tipMsg('仍有 ' + pendingRemain + ' 条后台记录待落盘同步');
    } catch (e) {}
  }
  function bgScheduleSummaryText() {
    var parts = [];
    if (bgSchedCfg.bgCheckin) parts.push('每日 ' + bgSchedCfg.time + ' 后台签到');
    if (bgSchedCfg.bgRefresh) parts.push('30分钟同步小组件');
    if (bgSchedCfg.lowBalanceThreshold > 0) parts.push('低于 $' + bgSchedCfg.lowBalanceThreshold + ' 预警');
    return parts.length ? parts.join(' · ') : '关掉 App 也能定时签到、刷小组件与推送提醒';
  }
  function openBgSyncSheet() {
    document.getElementById('bgOptCheckin').checked = !!bgSchedCfg.bgCheckin;
    document.getElementById('bgOptRefresh').checked = !!bgSchedCfg.bgRefresh;
    document.getElementById('bgOptNotify').checked = bgSchedCfg.notify !== false;
    document.getElementById('bgOptTime').value = bgSchedCfg.time || '08:30';
    document.getElementById('bgOptLowBal').value = bgSchedCfg.lowBalanceThreshold > 0 ? String(bgSchedCfg.lowBalanceThreshold) : '';
    openSheet2('bgSync');
  }
  function closeBgSyncSheet() { closeSheet2('bgSync'); }
  window.__museNotifPermResult = function (granted) {
    tipMsg(granted ? '✓ 系统通知权限已开启' : '未授予通知权限 · 可在系统设置中手动开启');
    syncToolsBodyInPlace();
  };
  function requestNativeNotifPerm() {
    if (!window.MuseBridge || typeof MuseBridge.requestNotificationPermission !== 'function') {
      tipMsg('需安装云编译完整原生 APK 启用通知权限');
      return;
    }
    try {
      if (typeof MuseBridge.hasNotificationPermission === 'function' && MuseBridge.hasNotificationPermission()) {
        tipMsg('✓ 通知权限已开启');
      } else {
        MuseBridge.requestNotificationPermission();
        tipMsg('已发起系统通知授权请求');
      }
    } catch (e) {}
  }
  function triggerNativeBgTestNow() {
    if (!window.MuseBridge || typeof MuseBridge.runBgCheckinNow !== 'function') {
      tipMsg('需安装云编译完整原生 APK 执行原生后台任务');
      return;
    }
    syncNativeMetaToAndroid(true);
    try { MuseBridge.runBgCheckinNow(); } catch (e) {}
    doHaptic('medium');
    tipMsg('已派发后台同步与签到 · 稍后见通知与小组件');
  }
  function saveBgSyncForm() {
    bgSchedCfg.bgCheckin = !!document.getElementById('bgOptCheckin').checked;
    bgSchedCfg.bgRefresh = !!document.getElementById('bgOptRefresh').checked;
    bgSchedCfg.notify = !!document.getElementById('bgOptNotify').checked;
    var tm = document.getElementById('bgOptTime').value || '08:30';
    if (/^\d{2}:\d{2}$/.test(tm)) bgSchedCfg.time = tm;
    var lb = parseFloat(document.getElementById('bgOptLowBal').value || '0');
    bgSchedCfg.lowBalanceThreshold = (isFinite(lb) && lb > 0) ? lb : 0;
    try { localStorage.setItem('relayBgSched', JSON.stringify(bgSchedCfg)); } catch (e) {}
    syncNativeMetaToAndroid(true);
    if (window.MuseBridge && typeof MuseBridge.setBgSchedule === 'function') {
      try { MuseBridge.setBgSchedule(JSON.stringify(bgSchedCfg)); } catch (e2) {}
      if (bgSchedCfg.notify && typeof MuseBridge.hasNotificationPermission === 'function' && !MuseBridge.hasNotificationPermission()) {
        try { MuseBridge.requestNotificationPermission(); } catch (e3) {}
      }
    }
    closeBgSyncSheet();
    syncToolsBodyInPlace();
    doHaptic('success');
    tipMsg('已保存后台定时与小组件设置');
  }

  /* ================= v4.0.16 应用内更新检查 + 流式下载 + 签名校验 + 拉起系统安装 ================= */
  var DEFAULT_UPDATE_REPO = 'qq1316174657/jingzhan-ADcc';
  var DEFAULT_UPDATE_MIRROR = 'https://ghfast.top/';
  var FALLBACK_UPDATE_MIRRORS = ['https://ghfast.top/', 'https://gh-proxy.com/', 'https://ghproxy.net/'];
  var UPDATE_CFG_LS = 'relayUpdateCfg';
  var appUpdateCfg = {
    repo: DEFAULT_UPDATE_REPO,
    mirror: DEFAULT_UPDATE_MIRROR,
    mirrorCustom: false,
    autoCheck: true,
    lastCheckDay: '',
    lastCheckAt: 0,
    skippedTag: ''
  };
  try {
    var _uc = JSON.parse(localStorage.getItem(UPDATE_CFG_LS) || 'null');
    if (_uc && typeof _uc === 'object') {
      if (typeof _uc.mirrorCustom === 'boolean') appUpdateCfg.mirrorCustom = _uc.mirrorCustom;
      if (typeof _uc.mirror === 'string') {
        var _mTrim = _uc.mirror.trim();
        appUpdateCfg.mirror = (_mTrim || appUpdateCfg.mirrorCustom) ? _mTrim : DEFAULT_UPDATE_MIRROR;
      }
      if (typeof _uc.autoCheck === 'boolean') appUpdateCfg.autoCheck = _uc.autoCheck;
      if (typeof _uc.lastCheckDay === 'string') appUpdateCfg.lastCheckDay = _uc.lastCheckDay;
      if (isFinite(Number(_uc.lastCheckAt)) && Number(_uc.lastCheckAt) > 0) appUpdateCfg.lastCheckAt = Number(_uc.lastCheckAt);
      if (typeof _uc.skippedTag === 'string') appUpdateCfg.skippedTag = _uc.skippedTag.trim();
    }
  } catch (eUpdCfg) {}
  appUpdateCfg.repo = DEFAULT_UPDATE_REPO;
  var appUpdateState = {
    checking: false,
    downloading: false,
    dlCbId: '',
    hasNew: false,
    latestTag: '',
    releaseName: '',
    releaseNotes: '',
    releaseHtmlUrl: '',
    apkUrl: '',
    apkName: '',
    apkSize: 0,
    expectedSha256: '',
    cachedApk: null
  };
  function saveAppUpdateCfg() {
    try { localStorage.setItem(UPDATE_CFG_LS, JSON.stringify(appUpdateCfg)); } catch (e) {}
  }
  function parseSemverParts(v) {
    var s = String(v || '').trim().replace(/^v/i, '').split('-')[0];
    if (!/^\d+(\.\d+)*$/.test(s)) return null;
    return s.split('.').map(function (x) { return parseInt(x, 10) || 0; });
  }
  function compareSemver(a, b) {
    var pa = parseSemverParts(a), pb = parseSemverParts(b);
    if (!pa || !pb) return 0;
    var len = Math.max(pa.length, pb.length);
    for (var i = 0; i < len; i++) {
      var da = pa[i] || 0, db = pb[i] || 0;
      if (da > db) return 1;
      if (da < db) return -1;
    }
    return 0;
  }
  function fmtBytesCompact(b) {
    var n = Number(b) || 0;
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return Math.round(n) + ' B';
  }
  function normalizeRepoSlug(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    s = s.replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
    var parts = s.split('/');
    if (parts.length >= 2 && /^[A-Za-z0-9_.-]+$/.test(parts[0]) && /^[A-Za-z0-9_.-]+$/.test(parts[1])) {
      return parts[0] + '/' + parts[1];
    }
    return '';
  }
  function applyUpdateMirror(url, overrideMirror) {
    var u = String(url || '').trim();
    var m = String(overrideMirror !== undefined ? overrideMirror : (appUpdateCfg.mirror || '')).trim();
    if (!u || !m) return u;
    if (!/^https:\/\//i.test(m)) return u;
    if (m.charAt(m.length - 1) !== '/') m += '/';
    if (u.indexOf(m) === 0) return u;
    return m + u;
  }
  function refreshCachedApkInfo() {
    appUpdateState.cachedApk = null;
    if (window.MuseBridge && typeof MuseBridge.getDownloadedApkInfo === 'function') {
      try {
        var info = parseJsonSafe(MuseBridge.getDownloadedApkInfo());
        if (info && info.exists && info.valid && Number(info.versionCode) > APP_VERSION_CODE) {
          appUpdateState.cachedApk = info;
        }
      } catch (e) {}
    }
    return appUpdateState.cachedApk;
  }
  function appUpdateSummaryText() {
    if (appUpdateState.downloading) return '正在下载更新包…';
    if (appUpdateState.cachedApk) {
      return '已下载 v' + (appUpdateState.cachedApk.versionName || '新版') + ' · 点此立即覆盖安装';
    }
    if (appUpdateState.hasNew && appUpdateState.latestTag) {
      return '发现新版本 ' + appUpdateState.latestTag + ' · 点此一键下载安装';
    }
    if (appUpdateState.latestTag) return '当前 ' + APP_VERSION + ' · 已是最新';
    return '当前 ' + APP_VERSION + ' · 点此检查并一键下载更新';
  }
  function setUpdStatusNote(msg, cls) {
    var el = document.getElementById('updStatusNote');
    if (!el) return;
    if (!msg) { el.className = 'bk-file-note'; el.textContent = ''; return; }
    el.className = 'bk-file-note show' + (cls ? (' ' + cls) : '');
    el.textContent = msg;
  }
  function renderUpdateSheetState() {
    var cv = document.getElementById('updCurVer');
    if (cv) cv.textContent = '当前 ' + APP_VERSION;
    var badge = document.getElementById('updStatusBadge');
    var meta = document.getElementById('updMetaLine');
    var notes = document.getElementById('updNotesBox');
    var pBtn = document.getElementById('updPrimaryBtn');
    var cBtn = document.getElementById('updCheckBtn');
    var progW = document.getElementById('updProgWrap');

    if (progW && !appUpdateState.downloading) progW.classList.remove('show');
    if (badge) {
      if (appUpdateState.downloading) {
        badge.className = 'upd-badge';
        badge.textContent = '下载中';
      } else if (appUpdateState.checking) {
        badge.className = 'upd-badge';
        badge.textContent = '检查中…';
      } else if (appUpdateState.cachedApk) {
        badge.className = 'upd-badge ok';
        badge.textContent = '已就绪 v' + (appUpdateState.cachedApk.versionName || '');
      } else if (appUpdateState.hasNew && appUpdateState.latestTag) {
        badge.className = 'upd-badge ok';
        badge.textContent = '有新版 ' + appUpdateState.latestTag;
      } else if (appUpdateState.latestTag) {
        badge.className = 'upd-badge ok';
        badge.textContent = '已是最新';
      } else {
        badge.className = 'upd-badge';
        badge.textContent = appUpdateCfg.repo ? '待检查' : '未设仓库';
      }
    }
    if (meta) {
      if (appUpdateState.cachedApk) {
        meta.textContent = '本地已校验安装包 v' + (appUpdateState.cachedApk.versionName || '') +
          '（' + fmtBytesCompact(appUpdateState.cachedApk.size) + '），点下方按钮直接拉起系统安装器';
      } else if (appUpdateState.hasNew && appUpdateState.apkUrl) {
        meta.textContent = '最新 ' + appUpdateState.latestTag +
          (appUpdateState.apkName ? (' · ' + appUpdateState.apkName) : '') +
          (appUpdateState.apkSize > 0 ? ('（' + fmtBytesCompact(appUpdateState.apkSize) + '）') : '');
      } else if (appUpdateState.latestTag) {
        meta.textContent = '远端最新为 ' + appUpdateState.latestTag + '，当前已是最新版本';
      } else {
        meta.textContent = '点下方按钮即可自动检测新版本并一键下载覆盖安装';
      }
    }
    if (notes) {
      if (appUpdateState.releaseNotes) {
        notes.style.display = '';
        notes.textContent = appUpdateState.releaseNotes;
      } else {
        notes.style.display = 'none';
      }
    }
    if (pBtn) {
      pBtn.disabled = !!appUpdateState.checking;
      if (appUpdateState.downloading) {
        pBtn.className = 'btn btn-danger-soft';
        pBtn.textContent = '取消下载';
      } else if (appUpdateState.cachedApk) {
        pBtn.className = 'btn btn-primary';
        pBtn.textContent = '立即安装 v' + (appUpdateState.cachedApk.versionName || '');
      } else if (appUpdateState.hasNew && appUpdateState.apkUrl) {
        pBtn.className = 'btn btn-primary';
        pBtn.textContent = '下载并安装 ' + appUpdateState.latestTag;
      } else {
        pBtn.className = 'btn btn-primary';
        pBtn.textContent = '检查更新';
      }
    }
    if (cBtn) {
      var showRecheck = !appUpdateState.downloading && !!(appUpdateState.hasNew || appUpdateState.cachedApk);
      cBtn.style.display = showRecheck ? '' : 'none';
      cBtn.disabled = !!(appUpdateState.checking || appUpdateState.downloading);
      cBtn.textContent = appUpdateState.checking ? '检查中…' : '重新检查';
    }
    var skBtn = document.getElementById('updSkipVerBtn');
    if (skBtn) {
      var showSkip = !appUpdateState.downloading && !!(appUpdateState.hasNew && appUpdateState.latestTag);
      skBtn.style.display = showSkip ? '' : 'none';
    }
    var clBtn = document.getElementById('updCloseBtn');
    if (clBtn) {
      clBtn.textContent = (updatePromptMode && appUpdateState.hasNew && !appUpdateState.downloading) ? '稍后' : '关闭';
    }
    var ttl = document.getElementById('updSheetTitle');
    if (ttl) {
      ttl.textContent = (updatePromptMode && appUpdateState.hasNew && appUpdateState.latestTag)
        ? ('发现新版本 ' + appUpdateState.latestTag)
        : '检查更新';
    }
    var sh = document.getElementById('updateSheet');
    if (sh) sh.classList.toggle('priority-alert', !!(updatePromptMode && appUpdateState.hasNew));
  }
  var updatePromptMode = false;
  var pendingUpdatePromptTag = '';
  function openUpdateSheet(isPriorityPrompt) {
    updatePromptMode = !!isPriorityPrompt;
    refreshCachedApkInfo();
    var mEl = document.getElementById('updMirrorInput'); if (mEl) mEl.value = appUpdateCfg.mirror || '';
    var aEl = document.getElementById('updAutoCheck'); if (aEl) aEl.checked = appUpdateCfg.autoCheck !== false;
    if (!isPriorityPrompt) setUpdStatusNote('', '');
    renderUpdateSheetState();
    openSheet2('update');
    if (!isPriorityPrompt && appUpdateCfg.repo && !appUpdateState.latestTag && !appUpdateState.checking && !appUpdateState.downloading) {
      checkAppUpdateNow(true);
    }
  }
  function onUpdateBackdropTap() {
    if (updatePromptMode && appUpdateState.hasNew) return;
    closeUpdateSheet();
  }
  function closeUpdateSheet() {
    updatePromptMode = false;
    var sh = document.getElementById('updateSheet');
    if (sh) sh.classList.remove('priority-alert');
    closeSheet2('update');
  }
  function skipCurrentUpdateVersion() {
    var tag = appUpdateState.latestTag || '';
    if (tag) {
      appUpdateCfg.skippedTag = tag;
      saveAppUpdateCfg();
    }
    pendingUpdatePromptTag = '';
    closeUpdateSheet();
    syncToolsBodyInPlace();
    if (tag) tipMsg('已跳过 ' + tag + ' · 可随时在工具页检查更新', 2600);
  }
  function triggerPriorityUpdatePrompt() {
    if (!appUpdateState.hasNew || !appUpdateState.latestTag) return;
    if (appUpdateCfg.skippedTag && appUpdateCfg.skippedTag === appUpdateState.latestTag) return;
    if (isAppLockedNow()) {
      pendingUpdatePromptTag = appUpdateState.latestTag;
      return;
    }
    pendingUpdatePromptTag = '';
    doHaptic('tap');
    setUpdStatusNote(appUpdateState.apkUrl
      ? ('检测到新版本 ' + appUpdateState.latestTag + '，推荐立即更新或选择跳过此版本')
      : ('检测到新版本 ' + appUpdateState.latestTag + '（暂未附带安装包）'), appUpdateState.apkUrl ? 'ok' : 'warn');
    openUpdateSheet(true);
  }
  function flushPendingUpdatePrompt() {
    if (pendingUpdatePromptTag && !isAppLockedNow() && appUpdateState.hasNew && appUpdateState.latestTag === pendingUpdatePromptTag) {
      triggerPriorityUpdatePrompt();
    }
  }
  function saveUpdateSettingsAndCheck(toggleOnly) {
    var rawMirror = (document.getElementById('updMirrorInput') && document.getElementById('updMirrorInput').value.trim()) || '';
    if (rawMirror && !/^https:\/\//i.test(rawMirror)) {
      setUpdStatusNote('下载加速镜像前缀仅支持 https:// 链接', 'warn');
      return;
    }
    appUpdateCfg.repo = DEFAULT_UPDATE_REPO;
    appUpdateCfg.mirror = rawMirror;
    appUpdateCfg.mirrorCustom = true;
    var aEl = document.getElementById('updAutoCheck');
    appUpdateCfg.autoCheck = aEl ? !!aEl.checked : true;
    saveAppUpdateCfg();
    syncToolsBodyInPlace();
    if (toggleOnly) return;
    doHaptic('success');
    setUpdStatusNote(rawMirror ? '已保存加速镜像设置' : '已切换为默认直连下载', 'ok');
    renderUpdateSheetState();
  }
  function extractSha256FromRelease(body, apkName) {
    var text = String(body || '');
    if (apkName) {
      var lines = text.split(/\r?\n/);
      var lowApk = String(apkName).toLowerCase();
      for (var i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().indexOf(lowApk) >= 0) {
          var lm = lines[i].match(/\b([a-f0-9]{64})\b/i);
          if (lm) return lm[1].toLowerCase();
        }
      }
    }
    var m = text.match(/\b([a-f0-9]{64})\b/i);
    return m ? m[1].toLowerCase() : '';
  }
  async function checkAppUpdateNow(silent) {
    if (appUpdateState.checking || appUpdateState.downloading) return;
    var repo = appUpdateCfg.repo || DEFAULT_UPDATE_REPO;
    if (!repo) {
      if (!silent) setUpdStatusNote('未配置更新仓库', 'warn');
      renderUpdateSheetState();
      return;
    }
    appUpdateState.checking = true;
    renderUpdateSheetState();
    try {
      var mirrorPool = [];
      if (appUpdateCfg.mirror && /^https:\/\//i.test(appUpdateCfg.mirror)) mirrorPool.push(appUpdateCfg.mirror);
      for (var mpi = 0; mpi < FALLBACK_UPDATE_MIRRORS.length; mpi++) {
        if (mirrorPool.indexOf(FALLBACK_UPDATE_MIRRORS[mpi]) < 0) mirrorPool.push(FALLBACK_UPDATE_MIRRORS[mpi]);
      }
      mirrorPool.push('');
      var updUa = 'MirrorStation/' + String(APP_VERSION || '4.1.10').replace(/^v/i, '');
      var apiUrl = 'https://api.github.com/repos/' + repo + '/releases/latest';
      var res = await bridgeFetch(apiUrl, {
        method: 'GET',
        headers: {
          'User-Agent': updUa,
          'Accept': 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28'
        },
        timeoutMs: 7000
      });
      var j = (res && res.ok) ? parseJsonSafe(res.text) : null;
      if (!j || !j.tag_name) {
        var fbTag = '';
        /* 通道 2（国内免代理高可用）：jsDelivr 官方 GitHub Tags API（无 60 次/小时限流） */
        try {
          var jsdRes = await bridgeFetch('https://data.jsdelivr.com/v1/packages/gh/' + repo, {
            method: 'GET',
            headers: { 'Accept': 'application/json', 'User-Agent': updUa },
            timeoutMs: 7000
          });
          var jsdJ = (jsdRes && jsdRes.ok) ? parseJsonSafe(jsdRes.text) : null;
          if (jsdJ && Array.isArray(jsdJ.versions) && jsdJ.versions.length) {
            var bestV = '';
            for (var ji = 0; ji < jsdJ.versions.length; ji++) {
              var candV = String(jsdJ.versions[ji] || '').trim();
              if (!parseSemverParts(candV)) continue;
              if (!bestV || compareSemver(candV, bestV) > 0) bestV = candV;
            }
            if (bestV) fbTag = (/^v/i.test(bestV) ? bestV : ('v' + bestV));
          }
        } catch (eJsd) {}

        /* 通道 3（gh-proxy 白名单 100% 放行的 raw.githubusercontent.com）：拉取仓库 web/package.json */
        if (!fbTag) {
          var rawPkgUrls = [
            'https://raw.githubusercontent.com/' + repo + '/main/web/package.json',
            'https://raw.githubusercontent.com/' + repo + '/master/web/package.json'
          ];
          for (var rpi = 0; rpi < rawPkgUrls.length && !fbTag; rpi++) {
            for (var rmi = 0; rmi < mirrorPool.length && !fbTag; rmi++) {
              try {
                var rpRes = await bridgeFetch(applyUpdateMirror(rawPkgUrls[rpi], mirrorPool[rmi]), {
                  method: 'GET',
                  headers: { 'Accept': 'application/json', 'User-Agent': updUa },
                  timeoutMs: 6500
                });
                var rpJ = (rpRes && rpRes.ok) ? parseJsonSafe(rpRes.text) : null;
                if (rpJ && typeof rpJ.version === 'string' && parseSemverParts(rpJ.version)) {
                  fbTag = /^v/i.test(rpJ.version.trim()) ? rpJ.version.trim() : ('v' + rpJ.version.trim());
                  break;
                }
              } catch (eRp) {}
            }
          }
        }

        /* 通道 4：直连 github.com/releases/latest（依赖 bridgeCall 透传的最终重定向 res.url） */
        if (!fbTag) {
          try {
            var webRes = await bridgeFetch('https://github.com/' + repo + '/releases/latest', {
              method: 'GET',
              headers: { 'Accept': 'text/html', 'User-Agent': updUa },
              timeoutMs: 8000
            });
            var finalU = (webRes && webRes.url) ? String(webRes.url) : '';
            var tm = finalU.match(/\/releases\/tag\/([^/?#]+)/i);
            if (!tm && webRes && webRes.text) {
              tm = String(webRes.text).match(/\/releases\/tag\/(v?\d+\.\d+\.\d+[^"'<\s]*)/i);
            }
            if (tm && tm[1]) fbTag = decodeURIComponent(tm[1]).trim();
          } catch (eWebRel) {}
        }

        if (fbTag) {
          var fbCands = ['jingzhan-' + fbTag + '-rust-web-mobile.apk', 'jingzhan-' + fbTag + '-full-native.apk'];
          var fbApkName = fbCands[0];
          var fbApkUrl = 'https://github.com/' + repo + '/releases/download/' + encodeURIComponent(fbTag) + '/' + fbApkName;
          var fbSha = '';
          /* /releases/download/*.sha256 100% 在 ghfast.top / gh-proxy.com 白名单内，全镜像池轮询 */
          for (var fbi = 0; fbi < fbCands.length && !fbSha; fbi++) {
            var candName = fbCands[fbi];
            var candUrl = 'https://github.com/' + repo + '/releases/download/' + encodeURIComponent(fbTag) + '/' + candName;
            for (var smi = 0; smi < mirrorPool.length && !fbSha; smi++) {
              try {
                var shaRes = await bridgeFetch(applyUpdateMirror(candUrl + '.sha256', mirrorPool[smi]), {
                  method: 'GET',
                  headers: { 'User-Agent': updUa },
                  timeoutMs: 6500
                });
                if (shaRes && shaRes.ok && shaRes.text) {
                  var sm = String(shaRes.text).match(/\b([a-f0-9]{64})\b/i);
                  if (sm) {
                    fbSha = sm[1].toLowerCase();
                    fbApkName = candName;
                    fbApkUrl = candUrl;
                    break;
                  }
                }
              } catch (eSha) {}
            }
          }
          j = {
            tag_name: fbTag,
            name: fbTag,
            body: fbSha ? ('SHA-256: ' + fbSha) : '',
            html_url: 'https://github.com/' + repo + '/releases/tag/' + encodeURIComponent(fbTag),
            assets: [{ name: fbApkName, browser_download_url: fbApkUrl, size: 0 }]
          };
        }
      }
      if (!j || !j.tag_name) {
        var msg = (res && res.status === 404)
          ? '未找到公开 Release（请确认仓库为 Public 且已发布 Release）'
          : ('检查更新失败' + (res && res.status ? (' · HTTP ' + res.status) : ' · 请检查网络或代理'));
        if (!silent) setUpdStatusNote(msg, 'warn');
        return;
      }
      appUpdateCfg.lastCheckDay = todayStr();
      appUpdateCfg.lastCheckAt = Date.now();
      saveAppUpdateCfg();
      var tag = String(j.tag_name).trim();
      var assets = Array.isArray(j.assets) ? j.assets : [];
      var apkAsset = null;
      var shaAsset = null;
      for (var i = 0; i < assets.length; i++) {
        var a = assets[i];
        if (!a || typeof a.name !== 'string' || !a.browser_download_url) continue;
        if (/\.apk$/i.test(a.name)) {
          if (!apkAsset || /rust-web/i.test(a.name)) apkAsset = a;
        } else if (/\.sha256$/i.test(a.name)) {
          if (!shaAsset || /rust-web/i.test(a.name)) shaAsset = a;
        }
      }
      if (apkAsset) {
        var exactShaName = (apkAsset.name + '.sha256').toLowerCase();
        for (var si = 0; si < assets.length; si++) {
          var sa = assets[si];
          if (sa && typeof sa.name === 'string' && sa.name.toLowerCase() === exactShaName && sa.browser_download_url) {
            shaAsset = sa;
            break;
          }
        }
      }
      var sha256 = extractSha256FromRelease(j.body, apkAsset ? apkAsset.name : '');
      if (!sha256 && shaAsset && shaAsset.browser_download_url) {
        try {
          var shaAssetRes = await bridgeFetch(applyUpdateMirror(String(shaAsset.browser_download_url)), { method: 'GET', timeoutMs: 8000 });
          if (shaAssetRes && shaAssetRes.ok && shaAssetRes.text) {
            sha256 = extractSha256FromRelease(shaAssetRes.text, apkAsset ? apkAsset.name : '');
          }
        } catch (eShaA) {}
      }
      appUpdateState.latestTag = tag;
      appUpdateState.releaseName = String(j.name || tag);
      appUpdateState.releaseNotes = String(j.body || '').trim().slice(0, 2000);
      appUpdateState.releaseHtmlUrl = String(j.html_url || '');
      appUpdateState.apkUrl = apkAsset ? String(apkAsset.browser_download_url) : '';
      appUpdateState.apkName = apkAsset ? String(apkAsset.name) : '';
      appUpdateState.apkSize = apkAsset ? (Number(apkAsset.size) || 0) : 0;
      appUpdateState.expectedSha256 = sha256;
      appUpdateState.hasNew = compareSemver(tag, APP_VERSION) > 0;
      refreshCachedApkInfo();
      syncToolsBodyInPlace();
      if (appUpdateState.hasNew) {
        if (!silent) {
          if (!document.getElementById('updateSheet').classList.contains('open')) {
            openUpdateSheet(true);
          }
          setUpdStatusNote(appUpdateState.apkUrl
            ? ('✓ 发现新版本 ' + tag + '，可选择立即更新或跳过此版本')
            : ('发现新版本 ' + tag + '，但该 Release 未附带 .apk 安装包'), appUpdateState.apkUrl ? 'ok' : 'warn');
        } else {
          triggerPriorityUpdatePrompt();
        }
      } else if (!silent) {
        setUpdStatusNote('✓ 当前 ' + APP_VERSION + ' 已是最新版本', 'ok');
      }
    } catch (e) {
      if (!silent) setUpdStatusNote('检查更新异常：' + String((e && e.message) || e), 'err');
    } finally {
      appUpdateState.checking = false;
      renderUpdateSheetState();
    }
  }
  function maybeAutoCheckAppUpdate() {
    if (!appUpdateCfg.autoCheck || !appUpdateCfg.repo) return;
    var staleCheck = (appUpdateCfg.lastCheckDay !== todayStr()) || (Date.now() - (Number(appUpdateCfg.lastCheckAt) || 0) > 6 * 3600 * 1000);
    if (!staleCheck) return;
    setTimeout(function () {
      if (appUpdateCfg.repo && appUpdateCfg.autoCheck !== false) {
        checkAppUpdateNow(true);
      }
    }, 3500);
  }
  function startApkDownloadFlow(rawUrl, expectedSha256, mirrorTryIdx) {
    if (!window.MuseBridge || typeof MuseBridge.downloadAndInstallApk !== 'function') {
      setUpdStatusNote('当前为预览环境，需在安卓原生 APK 内执行直装', 'warn');
      return;
    }
    /* F-09 修复：无期望 SHA-256 时拒绝自动下载安装，只提示手动核对 */
    if (!/^[0-9a-fA-F]{64}$/.test(String(expectedSha256 || ''))) {
      setUpdStatusNote('未取得安装包 SHA-256 校验值，已拒绝自动安装 · 请到发布页手动下载核对', 'warn');
      tipMsg('缺少 SHA-256 校验值 · 已拒绝自动安装');
      return;
    }
    var dlMirrors = [];
    if (appUpdateCfg.mirror && /^https:\/\//i.test(appUpdateCfg.mirror)) dlMirrors.push(appUpdateCfg.mirror);
    for (var dmi = 0; dmi < FALLBACK_UPDATE_MIRRORS.length; dmi++) {
      if (dlMirrors.indexOf(FALLBACK_UPDATE_MIRRORS[dmi]) < 0) dlMirrors.push(FALLBACK_UPDATE_MIRRORS[dmi]);
    }
    dlMirrors.push('');
    var tryIdx = Number(mirrorTryIdx) || 0;
    if (tryIdx >= dlMirrors.length) tryIdx = dlMirrors.length - 1;
    appUpdateState._dlRawUrl = rawUrl;
    appUpdateState._dlSha = expectedSha256;
    appUpdateState._dlMirrors = dlMirrors;
    appUpdateState._dlMirrorIdx = tryIdx;
    var finalUrl = applyUpdateMirror(rawUrl, dlMirrors[tryIdx]);
    if (!/^https:\/\//i.test(finalUrl) && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])([:/]|$)/i.test(finalUrl)) {
      setUpdStatusNote('出于安全限制，仅允许通过 HTTPS 链接下载安装包', 'warn');
      return;
    }
    var cbId = 'upd_' + (++backupCbSeq);
    appUpdateState.downloading = true;
    appUpdateState.dlCbId = cbId;
    armApkDownloadWatchdog();
    var progW = document.getElementById('updProgWrap');
    var progT = document.getElementById('updProgText');
    var progP = document.getElementById('updProgPct');
    var progF = document.getElementById('updProgFill');
    if (progW) progW.classList.add('show');
    if (progT) progT.textContent = '正在连接下载服务器…';
    if (progP) progP.textContent = '0%';
    if (progF) progF.style.transform = 'scaleX(0.03)';
    setUpdStatusNote('', '');
    renderUpdateSheetState();
    syncToolsBodyInPlace();
    try {
      MuseBridge.downloadAndInstallApk(finalUrl, expectedSha256 || '', cbId);
    } catch (e) {
      appUpdateState.downloading = false;
      appUpdateState.dlCbId = '';
      setUpdStatusNote('调用原生下载失败：' + String(e), 'err');
      renderUpdateSheetState();
    }
  }
  function onUpdatePrimaryTap() {
    if (appUpdateState.downloading) {
      if (window.MuseBridge && typeof MuseBridge.cancelApkDownload === 'function') {
        try { MuseBridge.cancelApkDownload(); } catch (e) {}
      }
      appUpdateState.downloading = false;
      appUpdateState.dlCbId = '';
      setUpdStatusNote('已取消下载', 'warn');
      renderUpdateSheetState();
      syncToolsBodyInPlace();
      return;
    }
    if (refreshCachedApkInfo()) {
      if (window.MuseBridge && typeof MuseBridge.installDownloadedApk === 'function') {
        _suppressLockUntil = Date.now() + 30000;
        var cbId = 'inst_' + (++backupCbSeq);
        appUpdateState.dlCbId = cbId;
        try { MuseBridge.installDownloadedApk(cbId); } catch (e) {}
      }
      return;
    }
    if (appUpdateState.hasNew && appUpdateState.apkUrl) {
      startApkDownloadFlow(appUpdateState.apkUrl, appUpdateState.expectedSha256);
      return;
    }
    checkAppUpdateNow(false);
  }
  var _apkDlWatchdog = null;
  function armApkDownloadWatchdog() {
    /* R-47 修复：120 秒无任何进度事件判失败，防 downloading 永久卡住 */
    if (_apkDlWatchdog) clearTimeout(_apkDlWatchdog);
    _apkDlWatchdog = setTimeout(function () {
      if (!appUpdateState.downloading) return;
      appUpdateState.downloading = false;
      appUpdateState.dlCbId = '';
      setUpdStatusNote('下载长时间无响应，已判定失败 · 请重试', 'err');
      renderUpdateSheetState();
      syncToolsBodyInPlace();
    }, 120000);
  }
  window.__museUpdateProgress = function (id, info) {
    if (!info || (appUpdateState.dlCbId && id && id !== appUpdateState.dlCbId)) return;
    if (appUpdateState.downloading) armApkDownloadWatchdog();
    var ph = info.phase || '';
    var progW = document.getElementById('updProgWrap');
    var progT = document.getElementById('updProgText');
    var progP = document.getElementById('updProgPct');
    var progF = document.getElementById('updProgFill');
    if (ph === 'connecting') {
      if (progW) progW.classList.add('show');
      if (progT) progT.textContent = '正在建立安全连接…';
      if (progP) progP.textContent = '0%';
      if (progF) progF.style.transform = 'scaleX(0.05)';
      return;
    }
    if (ph === 'downloading') {
      var pct = Math.max(0, Math.min(100, Number(info.pct) || 0));
      var loadedTxt = fmtBytesCompact(info.loaded || 0);
      var totalTxt = info.total > 0 ? (' / ' + fmtBytesCompact(info.total)) : '';
      var spdTxt = info.speedBps > 0 ? (' · ' + fmtBytesCompact(info.speedBps) + '/s') : '';
      if (progW) progW.classList.add('show');
      if (progT) progT.textContent = '下载中 ' + loadedTxt + totalTxt + spdTxt;
      if (progP) progP.textContent = info.total > 0 ? (pct + '%') : '…';
      if (progF) progF.style.transform = 'scaleX(' + (info.total > 0 ? Math.max(0.05, pct / 100) : 0.45).toFixed(3) + ')';
      return;
    }
    if (ph === 'verified') {
      appUpdateState.downloading = false;
      refreshCachedApkInfo();
      if (progT) progT.textContent = '签名与完整性校验通过 · 准备安装';
      if (progP) progP.textContent = '100%';
      if (progF) progF.style.transform = 'scaleX(1)';
      _suppressLockUntil = Date.now() + 30000;
      renderUpdateSheetState();
      syncToolsBodyInPlace();
      return;
    }
    if (ph === 'need_perm') {
      appUpdateState.downloading = false;
      _suppressLockUntil = Date.now() + 45000;
      refreshCachedApkInfo();
      setUpdStatusNote('请在系统设置中允许「镜站」安装未知应用，授权返回后将自动拉起安装', 'warn');
      renderUpdateSheetState();
      syncToolsBodyInPlace();
      return;
    }
    if (ph === 'installing') {
      appUpdateState.downloading = false;
      _suppressLockUntil = Date.now() + 30000;
      doHaptic('success');
      setUpdStatusNote('✓ 已拉起系统安装器（v' + (info.versionName || '') + '），请确认覆盖安装', 'ok');
      renderUpdateSheetState();
      syncToolsBodyInPlace();
      return;
    }
    if (ph === 'perm_denied') {
      appUpdateState.downloading = false;
      refreshCachedApkInfo();
      setUpdStatusNote(info.error || '未开启安装未知应用权限，开启后点击上方按钮即可安装', 'warn');
      doHaptic('warn');
      renderUpdateSheetState();
      syncToolsBodyInPlace();
      return;
    }
    if (ph === 'cancelled') {
      appUpdateState.downloading = false;
      setUpdStatusNote('已取消下载', 'warn');
      renderUpdateSheetState();
      syncToolsBodyInPlace();
      return;
    }
    if (ph === 'error') {
      var errTxt = String(info.error || '');
      var isIntegrityErr = /SHA-256|签名|降级|覆盖|篡改|版本/i.test(errTxt);
      var mList = appUpdateState._dlMirrors;
      var nextIdx = (Number(appUpdateState._dlMirrorIdx) || 0) + 1;
      if (!isIntegrityErr && Array.isArray(mList) && nextIdx < mList.length && appUpdateState._dlRawUrl && appUpdateState._dlSha) {
        var nextLabel = mList[nextIdx] ? ('备用镜像 ' + mList[nextIdx].replace(/^https?:\/\/|\/+$/g, '')) : 'GitHub 直连';
        setUpdStatusNote('当前线路下载失败，正在自动切换至 ' + nextLabel + '…', 'warn');
        startApkDownloadFlow(appUpdateState._dlRawUrl, appUpdateState._dlSha, nextIdx);
        return;
      }
      appUpdateState.downloading = false;
      appUpdateState.dlCbId = '';
      if (_apkDlWatchdog) { clearTimeout(_apkDlWatchdog); _apkDlWatchdog = null; }
      setUpdStatusNote('✕ ' + (errTxt || '下载或安装失败'), 'err');
      doHaptic('warn');
      renderUpdateSheetState();
      syncToolsBodyInPlace();
    }
  };

  /* WebDAV 云同步 */
  function webDavSummaryText() {
    if (!webDavInfo.url) return '定时加密同步到坚果云 / NAS / Alist';
    return '已配置 · ' + (webDavInfo.lastSyncDay ? ('上次同步 ' + webDavInfo.lastSyncDay) : '待同步');
  }
  function setWdStatusNote(msg, cls) {
    var el = document.getElementById('wdStatusNote');
    if (!el) return;
    if (!msg) { el.className = 'bk-file-note'; el.textContent = ''; return; }
    el.className = 'bk-file-note show' + (cls ? (' ' + cls) : '');
    el.textContent = msg;
  }
  async function openWebDavSheet() {
    if (!(await guardSensitiveAction('管理 WebDAV 云同步配置'))) return;
    loadV4NativePrefs();
    document.getElementById('wdUrl').value = webDavInfo.url || '';
    document.getElementById('wdUser').value = webDavInfo.user || '';
    document.getElementById('wdPass').value = '';
    document.getElementById('wdPass').placeholder = webDavInfo.hasPass ? '已加密保存，留空表示不修改' : 'WebDAV 应用密码';
    document.getElementById('wdFile').value = webDavInfo.remoteFile || 'jingzhan-backup.json';
    document.getElementById('wdEncPass').value = '';
    document.getElementById('wdEncPass').placeholder = webDavInfo.hasEncPass ? '已设加密口令，留空表示不修改' : '可选：AES-256 加密口令';
    var clrRow = document.getElementById('wdClearEncRow');
    var clrCb = document.getElementById('wdClearEnc');
    if (clrRow) clrRow.style.display = webDavInfo.hasEncPass ? '' : 'none';
    if (clrCb) clrCb.checked = false;
    document.getElementById('wdAutoDaily').checked = !!webDavInfo.autoDaily;
    setWdStatusNote('', '');
    openSheet2('webdav');
  }
  function closeWebDavSheet() {
    var p1 = document.getElementById('wdPass'); if (p1) p1.value = '';
    var p2 = document.getElementById('wdEncPass'); if (p2) p2.value = '';
    closeSheet2('webdav');
  }
  function isValidWebDavUrl(u) {
    if (!u) return false;
    try {
      var p = new URL(u);
      if (p.protocol === 'https:') return !!p.hostname;
      if (p.protocol === 'http:') return !p.username && !p.password && isLoopbackHost(p.hostname);
      return false;
    } catch (e) { return false; }
  }
  function saveWebDavForm(silent) {
    var url = document.getElementById('wdUrl').value.trim();
    var user = document.getElementById('wdUser').value.trim();
    var pass = document.getElementById('wdPass').value;
    var rfile = document.getElementById('wdFile').value.trim() || 'jingzhan-backup.json';
    var encP = document.getElementById('wdEncPass').value;
    var clrCb = document.getElementById('wdClearEnc');
    var clearEnc = !!(clrCb && clrCb.checked && !encP);
    var autoD = !!document.getElementById('wdAutoDaily').checked;
    if (url && !isValidWebDavUrl(url)) {
      setWdStatusNote('出于凭据安全考虑，WebDAV 远程地址仅支持 HTTPS（本机回环地址除外）', 'warn');
      if (!silent) tipMsg('WebDAV 地址必须使用 https://');
      return false;
    }
    webDavInfo.url = url; webDavInfo.user = user; webDavInfo.remoteFile = rfile; webDavInfo.autoDaily = autoD;
    if (pass) webDavInfo.hasPass = true;
    if (clearEnc) webDavInfo.hasEncPass = false;
    else if (encP) webDavInfo.hasEncPass = true;
    if (window.MuseBridge) {
      try {
        if (typeof MuseBridge.saveWebDavConfigEx === 'function') {
          MuseBridge.saveWebDavConfigEx(url, user, pass, rfile, autoD, encP, clearEnc);
        } else if (typeof MuseBridge.saveWebDavConfig === 'function') {
          MuseBridge.saveWebDavConfig(url, user, pass, rfile, autoD, encP);
        }
      } catch (e) {}
    }
    if (!silent) {
      closeWebDavSheet();
      syncToolsBodyInPlace();
      doHaptic('success');
      tipMsg('已保存 WebDAV 云同步配置');
    }
    return true;
  }
  function maybeRunAutoDailyWebDav() {
    if (isAppLockedNow() || lockMode !== 'off') return;
    if (!webDavInfo.autoDaily || !webDavInfo.url || !isValidWebDavUrl(webDavInfo.url) || !webDavInfo.hasEncPass || webDavInfo.lastSyncDay === todayStr()) return;
    if (connectedCount() === 0) return;
    setTimeout(function () {
      if (!isAppLockedNow() && connectedCount() > 0 && webDavInfo.hasEncPass && webDavInfo.lastSyncDay !== todayStr()) {
        runWebDavUpload(true);
      }
    }, 6000);
  }
  function runWebDavTest() {
    if (!window.MuseBridge || typeof MuseBridge.webdavTest !== 'function') {
      setWdStatusNote('需安装云编译完整原生 APK 使用 WebDAV 同步', 'warn'); return;
    }
    var url = document.getElementById('wdUrl').value.trim();
    if (!isValidWebDavUrl(url)) {
      setWdStatusNote('WebDAV 地址必须使用 https://（本机回环除外）', 'warn'); return;
    }
    var user = document.getElementById('wdUser').value.trim();
    var pass = document.getElementById('wdPass').value;
    setWdStatusNote('正在测试连接…', '');
    var cbId = 'wd_t_' + (++backupCbSeq);
    var tmr = setTimeout(function () {
      if (backupCallbacks[cbId]) {
        delete backupCallbacks[cbId];
        setWdStatusNote('✕ 测试连接超时', 'err');
      }
    }, 35000);
    backupCallbacks[cbId] = function (res) {
      clearTimeout(tmr);
      setWdStatusNote((res && res.ok ? '✓ ' : '✕ ') + ((res && res.message) || '连接失败'), res && res.ok ? 'ok' : 'err');
      doHaptic(res && res.ok ? 'success' : 'warn');
    };
    try { MuseBridge.webdavTest(url, user, pass, cbId); }
    catch (e) { clearTimeout(tmr); delete backupCallbacks[cbId]; setWdStatusNote('✕ 调用异常', 'err'); }
  }
  function runWebDavUpload(silent) {
    if (!window.MuseBridge || typeof MuseBridge.webdavUpload !== 'function') {
      if (!silent) setWdStatusNote('需安装云编译完整原生 APK 使用 WebDAV 上传', 'warn');
      return;
    }
    if (!silent) {
      if (!saveWebDavForm(true)) return;
      if (!webDavInfo.hasEncPass) {
        setWdStatusNote('云同步含密钥/密码/Cookie，请先在上方设置 AES-256 加密口令', 'warn');
        tipMsg('请先设置 WebDAV 加密口令');
        return;
      }
      setWdStatusNote('正在打包并加密上传至 WebDAV…', '');
    } else {
      if (!isValidWebDavUrl(webDavInfo.url) || !webDavInfo.hasEncPass) return;
    }
    var built = buildBackupPayload({ includeLedger: true, includeCreds: true, includeSecrets: true });
    var cbId = 'wd_u_' + (++backupCbSeq);
    var tmr = setTimeout(function () {
      if (backupCallbacks[cbId]) {
        delete backupCallbacks[cbId];
        if (!silent) setWdStatusNote('✕ 上传超时，请检查网络或代理', 'err');
      }
    }, 45000);
    backupCallbacks[cbId] = function (res) {
      clearTimeout(tmr);
      if (res && res.ok) {
        webDavInfo.lastSyncDay = todayStr();
        syncToolsBodyInPlace();
      }
      if (!silent) {
        var encTag = (res && res.encrypted) ? '（AES-256 已加密）' : '';
        setWdStatusNote((res && res.ok ? '✓ ' : '✕ ') + ((res && res.message) || '上传失败') + encTag, res && res.ok ? 'ok' : 'err');
        doHaptic(res && res.ok ? 'success' : 'warn');
      }
    };
    try { MuseBridge.webdavUpload(JSON.stringify(built.payload), true, JSON.stringify(built.vaultKeys || []), true, cbId); }
    catch (e) { clearTimeout(tmr); delete backupCallbacks[cbId]; if (!silent) setWdStatusNote('✕ 上传调用异常', 'err'); }
  }
  function runWebDavDownload() {
    if (!window.MuseBridge || typeof MuseBridge.webdavDownload !== 'function') {
      setWdStatusNote('需安装云编译完整原生 APK 使用 WebDAV 恢复', 'warn'); return;
    }
    var curUrl = document.getElementById('wdUrl').value.trim();
    if (!isValidWebDavUrl(curUrl)) {
      setWdStatusNote('WebDAV 地址必须使用 https://（本机回环除外）', 'warn'); return;
    }
    if (!saveWebDavForm(true)) return;
    var encP = document.getElementById('wdEncPass').value;
    setWdStatusNote('正在从 WebDAV 拉取备份…', '');
    var cbId = 'wd_d_' + (++backupCbSeq);
    var tmr = setTimeout(function () {
      if (backupCallbacks[cbId]) {
        delete backupCallbacks[cbId];
        setWdStatusNote('✕ 拉取超时，请检查网络或代理', 'err');
      }
    }, 45000);
    backupCallbacks[cbId] = function (res) {
      clearTimeout(tmr);
      if (!res || !res.ok) {
        setWdStatusNote('✕ ' + ((res && res.message) || '拉取失败'), 'err');
        doHaptic('warn');
        return;
      }
      var parsed = parseJsonSafe(res.content || '');
      if (!parsed || !Array.isArray(parsed.stations) || !parsed.stations.length) {
        setWdStatusNote('云端文件格式不正确', 'err'); return;
      }
      if (res.vaultStageId) parsed.vaultStageId = res.vaultStageId;
      closeWebDavSheet();
      importBackupData(parsed, 'WebDAV/' + (res.name || 'backup.json'));
      doHaptic('success');
    };
    try { MuseBridge.webdavDownload(encP || '', cbId); }
    catch (e) { clearTimeout(tmr); delete backupCallbacks[cbId]; setWdStatusNote('✕ 拉取调用异常', 'err'); }
  }

  /* v4.0.3+ 全链路真实脱敏诊断日志（软件崩溃/JS故障/原生异常/网络与站点错误全量留痕） */
  var _memDiagLogs = [];
  var _diagFilter = 'all';
  var _diagLastSig = '';
  var _diagLastTs = 0;
  var APP_FAULT_CATS = {
    'app-crash': 1, 'webview-crash': 1, 'login-crash': 1, 'boot-crash': 1,
    'js-err': 1, 'js-console': 1, 'promise-err': 1, 'bridge-err': 1,
    'webview-err': 1, 'vault': 1, 'storage-err': 1, 'backup': 1,
    'biometric': 1, 'bg-job': 1, 'widget': 1, 'http-trunc': 1
  };
  function isAppFaultEntry(it) {
    if (!it) return false;
    var lvl = String(it.lvl || '').toUpperCase();
    var cat = String(it.cat || '').toLowerCase();
    return lvl === 'CRASH' || !!APP_FAULT_CATS[cat];
  }
  function inferLocalDiagLvl(cat, status) {
    var c = String(cat || '').toLowerCase();
    if (c.indexOf('crash') >= 0) return 'CRASH';
    if (APP_FAULT_CATS[c] || c === 'http-err' || status >= 500) return 'ERR';
    if (status >= 400 || c.indexOf('err') >= 0 || c.indexOf('timeout') >= 0 || c === 'relogin' || c === 'checkin' || c === 'refresh' || c === 'cross-acct' || c === 'sub2-refresh') return 'WARN';
    return 'INFO';
  }
  function redactDiagText(s) {
    var out = String(s || '');
    /* F-18 修复：先按已知凭据值精确替换（裸密钥无前缀也能打码） */
    try {
      if (Array.isArray(stations)) stations.forEach(function (st) {
        ensureAccounts(st).forEach(function (a) {
          keysOf(getCredFor(st, a) || {}).forEach(function (k) {
            if (k && k.length >= 8) out = out.split(k).join('***');
          });
        });
      });
    } catch (eRed) {}
    return out
      .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 ***')
      .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, 'jwt.***')
      .replace(/(https?:\/\/[^\s"'<>?]+)\?[^\s"'<>]+/gi, '$1?***')
      .replace(/\b(token|api[_-]?key|secret|password|passwd|pwd|cookie|authorization|session|code)\s*([:=])\s*[^\s&;,\]}"']+/gi, '$1$2***')
      .replace(/\b(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g, '***');
  }
  function pushLocalDiag(cat, target, status, msg, lvl) {
    var c = String(cat || 'app');
    var t = redactDiagText(target);
    var st = Number(status) || 0;
    var m = redactDiagText(msg);
    var lv = lvl ? String(lvl).toUpperCase() : inferLocalDiagLvl(c, st);
    var sig = lv + '|' + c + '|' + t + '|' + st + '|' + m.slice(0, 80);
    var now = Date.now();
    if (lv !== 'CRASH' && sig === _diagLastSig && now - _diagLastTs < 4000) return;
    _diagLastSig = sig;
    _diagLastTs = now;
    _memDiagLogs.push({ ts: now, lvl: lv, cat: c, target: t, status: st, msg: m.slice(0, 420) });
    if (_memDiagLogs.length > 200) _memDiagLogs = _memDiagLogs.slice(-200);
    if (window.MuseBridge && typeof MuseBridge.logDiagEx === 'function') {
      try { MuseBridge.logDiagEx(lv, c, t, st, m); return; } catch (e) {}
    }
    if (window.MuseBridge && typeof MuseBridge.logDiag === 'function') {
      try { MuseBridge.logDiag(c, t, st, m); } catch (e2) {}
    }
  }
  function readAllDiagLogs() {
    if (window.MuseBridge && typeof MuseBridge.getDiagLogs === 'function') {
      try {
        var nativeArr = parseJsonSafe(MuseBridge.getDiagLogs());
        if (Array.isArray(nativeArr)) return nativeArr;
      } catch (e) {}
    }
    return _memDiagLogs.slice();
  }
  function setDiagFilter(f) {
    _diagFilter = (f === 'app' || f === 'net') ? f : 'all';
    var bar = document.getElementById('diagFilterBar');
    if (bar) {
      Array.prototype.forEach.call(bar.querySelectorAll('.mini-act'), function (b) {
        b.classList.toggle('on', b.getAttribute('data-df') === _diagFilter);
      });
    }
    renderDiagList();
  }
  function renderDiagList() {
    var listEl = document.getElementById('diagList');
    var subEl = document.getElementById('diagSub');
    if (!listEl) return;
    var allLogs = readAllDiagLogs();
    var appCount = 0;
    allLogs.forEach(function (it) { if (isAppFaultEntry(it)) appCount++; });
    var logs = allLogs.filter(function (it) {
      if (_diagFilter === 'app') return isAppFaultEntry(it);
      if (_diagFilter === 'net') return !isAppFaultEntry(it);
      return true;
    });
    if (subEl) {
      subEl.textContent = allLogs.length
        ? ('共 ' + allLogs.length + ' 条（软件故障 ' + appCount + ' · 网络/站点 ' + (allLogs.length - appCount) + '）')
        : '记录软件故障与站点异常 · 自动打码凭据';
    }
    if (!logs.length) {
      var emptyMsg = _diagFilter === 'app'
        ? '暂无软件自身故障或崩溃记录'
        : (_diagFilter === 'net' ? '暂无网络或站点异常记录' : '暂无异常日志<br>出现软件崩溃、JS 报错、401 掉线或签到失败时自动记录');
      listEl.innerHTML = '<div class="mo-empty">' + emptyMsg + '</div>';
      return;
    }
    function diagRecoveryHintFor(it) {
      var cat = String((it && it.cat) || '').toLowerCase();
      var stCode = Number(it && it.status) || 0;
      var msg = String((it && it.msg) || '');
      if (/vault_missing|origin_unbound|origin_mismatch|未读到该站密码|未找到该站密码|未绑定站点源|未绑定站点|与当前站点不匹配/i.test(msg)) {
        return '恢复建议：进入该站「详情 → 更多 → 自动重登方式」重新保存一次密码，即可恢复自动重登';
      }
      if (/cross-account|串号/i.test(msg)) {
        return '恢复建议：同站多账号串号已被拦截，请进入该站点击「登录本账号」用对应小号独立登录';
      }
      if (/github-2fa|github-password|github-device|linuxdo-password|oauth-fail|两步验证|通行密钥/i.test(msg)) {
        return '恢复建议：第三方 OAuth/2FA 需人工确认，请进入该站点点击「重新登录」手动完成一次验证';
      }
      if (cat === 'dns-err' || /UnknownHostException|DNS_FAIL|域名无法解析|Unable to resolve host/i.test(msg)) {
        return '恢复建议：域名解析失败，请检查网络连接、切换代理节点，或在「站点与代理配置」核对站点是否更换了新域名';
      }
      if (stCode === 402 || /余额不足|欠费|insufficient_quota/i.test(msg)) {
        return '恢复建议：账号额度已耗尽（402），请先尝试「去签到」领取额度或前往官网充值';
      }
      if (stCode === 429 || /rate.?limit|限流|过于频繁/i.test(msg)) {
        return '恢复建议：请求触发站点限流（429），请稍等片刻后重试，或切换代理出口 IP';
      }
      if (stCode === 401 || /登录失效|登录已失效|401\/403|ERR_CONNECTION_TIMED_OUT|net-error/i.test(msg)) {
        if (cat === 'weblogin' || cat === 'relogin' || cat === 'bg-ref' || cat === 'webfetch' || cat === 'http-rust') {
          return '恢复建议：登录态已过期或登录页连接超时，请先检查代理/网络，再点该站「重新登录」恢复';
        }
      }
      if (stCode === 403 || /密钥被拒|invalid_api_key/i.test(msg)) {
        return '恢复建议：API 密钥被拒或无权限（403），请进该站「密钥与地址」更换有效密钥，或去站内检查分组/模型权限';
      }
      if (stCode === 500 || stCode === 502 || stCode === 503 || stCode === 504) {
        return '恢复建议：站点服务端临时异常或维护（HTTP ' + stCode + '），请稍后刷新重试';
      }
      if (/离屏源页面加载超时|webFetch 请求超时|webfetch page error|Failed to fetch|会话读取异常|人机盾|challenge/i.test(msg)) {
        return '恢复建议：当前网络/代理线路较慢或触发站点人机盾，请切换代理节点或在站内点击「过盾登录」手动通过验证';
      }
      if (cat === 'sqlite' || cat === 'storage-err' || /只读模式|空间不足/i.test(msg)) {
        return '恢复建议：本地存储或数据库异常，请进「工具 → 数据与高级」执行「WAL 落盘」或先导出加密备份留底';
      }
      return '';
    }
    listEl.innerHTML = logs.slice().reverse().map(function (it) {
      var lv = String(it.lvl || inferLocalDiagLvl(it.cat, it.status)).toUpperCase();
      var badgeCls = lv === 'CRASH' ? ' crash' : (lv === 'WARN' ? ' warn' : (lv === 'INFO' ? ' info' : ''));
      var tStr = it.ts ? (fmtLocalDate(new Date(it.ts)) + ' ' + fmtTime(it.ts)) : '';
      var tagTxt = lv + ' · ' + (it.cat || 'net') + (it.status ? (' ' + it.status) : '');
      var hint = diagRecoveryHintFor(it);
      var hintHtml = hint ? ('<div class="diag-hint" style="margin-top:4px;font-size:11.5px;color:var(--accent,#0071E3);line-height:1.4">💡 ' + esc(hint) + '</div>') : '';
      return '<div class="diag-item">' +
        '<div class="diag-top"><span class="diag-cat' + badgeCls + '">' + esc(tagTxt) + '</span><span class="diag-ts">' + esc(tStr) + '</span></div>' +
        '<div class="diag-msg">' + esc((it.target ? (it.target + ' · ') : '') + (it.msg || '')) + '</div>' +
        hintHtml +
      '</div>';
    }).join('');
  }
  function openDiagOverlay() {
    layerPush('diag');
    renderDiagList();
    var ov = document.getElementById('diagOverlay');
    ov.classList.add('open');
    staggerModalRows(ov, '.diag-item');
  }
  function closeDiagOverlay() {
    document.getElementById('diagOverlay').classList.remove('open');
    layerPop('diag');
  }
  function clearDiagLogsUi() {
    _memDiagLogs = [];
    if (window.MuseBridge && typeof MuseBridge.clearDiagLogs === 'function') {
      try { MuseBridge.clearDiagLogs(); } catch (e) {}
    }
    renderDiagList();
    tipMsg('已清空诊断日志');
  }
  function copyDiagLogsUi() {
    var logs = readAllDiagLogs();
    var appFaults = 0;
    logs.forEach(function (it) { if (isAppFaultEntry(it)) appFaults++; });
    var devInfo = null;
    if (window.MuseBridge && typeof MuseBridge.getDeviceDiagInfo === 'function') {
      try { devInfo = parseJsonSafe(MuseBridge.getDeviceDiagInfo()); } catch (e) {}
    }
    var totalAccts = 0;
    stations.forEach(function (s) { totalAccts += ensureAccounts(s).length; });
    var engInfo = (typeof window.getRustEngineInfo === 'function') ? window.getRustEngineInfo() : null;
    var engStr = (engInfo && engInfo.engine === 'rust+web')
      ? ('Rust+Web P' + (engInfo.phase || 3) + ' (' + (engInfo.arch || 'arm64') + '/' + (engInfo.tls || 'rustls') + '/' + (Array.isArray(engInfo.modules) ? engInfo.modules.length : 0) + ' mods)')
      : 'Java-Fallback';
    var envLine = devInfo
      ? ('环境: Android ' + (devInfo.release || '?') + ' (SDK ' + (devInfo.sdkInt || '?') + ') · ' + (devInfo.manufacturer || '') + ' ' + (devInfo.model || '') + ' | NativeAPI: ' + (devInfo.apiLevel || '?') + ' | 引擎: ' + engStr)
      : ('环境: WebView/Browser | NativeAPI: ' + (window.MuseBridge && typeof MuseBridge.getNativeApiLevel === 'function' ? MuseBridge.getNativeApiLevel() : 'none') + ' | 引擎: ' + engStr);
    var dbInfoLine = '';
    try {
      if (window.MirrorDb && typeof window.MirrorDb.getStatus === 'function') {
        var dbs = window.MirrorDb.getStatus();
        if (dbs && dbs.ok) {
          var dc = dbs.counts || {};
          dbInfoLine = ' | SQLite v' + dbs.schemaVersion + (dbs.readOnly ? '(只读)' : '(WAL)')
            + ' ' + (dbs.migrated ? ('已迁移 st=' + (dc.stations || 0) + '/acct=' + (dc.accounts || 0) + '/msg=' + (dc.chat_messages || 0)) : '未迁移');
        }
      }
    } catch (eDbRep) {}
    var header = '镜站 ' + APP_VERSION + ' (' + APP_VERSION_CODE + ') 真实脱敏诊断报告 (' + new Date().toISOString() + ')\n' +
      envLine + dbInfoLine + ' | 站点: ' + stations.length + ' 家 (' + totalAccts + ' 账号) | 共 ' + logs.length + ' 条 (软件故障 ' + appFaults + ' 条)\n';
    var body = logs.length
      ? logs.map(function (it) {
          var lv = String(it.lvl || inferLocalDiagLvl(it.cat, it.status)).toUpperCase();
          return '[' + (it.ts ? new Date(it.ts).toISOString() : '') + '] [' + lv + '] [' + (it.cat || 'net') + ':' + (it.status || 0) + '] ' + (it.target || '') + ' | ' + (it.msg || '');
        }).join('\n')
      : '(当前无任何异常记录)';
    doHaptic('tap');
    copyModelName(header + body, '已复制真实脱敏诊断报告');
  }

  /* 桌面快捷方式 & 原生恢复钩子（v4.0.11 防冷启动自动刷新抢占排队） */
  var _queuedShortcutAction = '';
  var _startupRunning = false;
  function isShortcutBusyFor(act) {
    if (act === 'add') return false;
    return !!(refreshing || _startupRunning || ckBatch.running || keyBatch.running
      || connBatch.running || ckStatBatch.running || modelsBatch.running || reloginBatch.running || anyConnSingleRunning());
  }
  function flushQueuedShortcut() {
    if (!_queuedShortcutAction || isAppLockedNow()) return;
    var act = _queuedShortcutAction;
    if (isShortcutBusyFor(act)) return;
    _queuedShortcutAction = '';
    setTimeout(function () {
      if (isAppLockedNow()) { _pendingLockedShortcut = act; return; }
      if (isShortcutBusyFor(act)) { _queuedShortcutAction = act; return; }
      if (act === 'checkin') openCkModeSheet();
      else if (act === 'conn') { switchTab('tools'); tipMsg('已打开运维工具页 · 点「检测连通」开始'); }
      else if (act === 'add') openAdd();
    }, 120);
  }
  window.__mirrorShortcutAction = function (act) {
    if (!act) return;
    if (isAppLockedNow()) {
      _pendingLockedShortcut = act;
      return;
    }
    if (act === 'conn') switchTab('tools');
    if (isShortcutBusyFor(act)) {
      _queuedShortcutAction = act;
      if (act === 'conn') tipMsg('正在同步数据 · 完成后自动检测连通');
      else if (act === 'checkin') tipMsg('正在同步数据 · 完成后自动打开签到');
      return;
    }
    setTimeout(function () {
      if (isAppLockedNow()) { _pendingLockedShortcut = act; return; }
      if (isShortcutBusyFor(act)) {
        _queuedShortcutAction = act;
        if (act === 'conn') tipMsg('正在同步数据 · 完成后自动检测连通');
        return;
      }
      if (act === 'checkin') openCkModeSheet();
      else if (act === 'conn') { switchTab('tools'); tipMsg('已打开运维工具页 · 点「检测连通」开始'); }
      else if (act === 'add') openAdd();
    }, 220);
  };
  window.__mirrorOnNativeResume = function () {
    consumeNativeBgUpdates();
    var pausedMs = _bgPausedAt ? (Date.now() - _bgPausedAt) : 0;
    _bgPausedAt = 0;
    if (_suppressLockUntil > Date.now()) {
      _suppressLockUntil = 0;
      return;
    }
    _suppressLockUntil = 0;
    if (pausedMs > 30000 && !(typeof getRunningSessionsCount === 'function' && getRunningSessionsCount() > 0)) {
      maybeShowLaunchLock();
    }
  };
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) _bgPausedAt = Date.now();
  });

  /* ================= v4.0.0 全量加密备份与恢复（支持 AES-256 口令加密 + 直存下载目录 + 选文件导入） ================= */
  function hasNativeBackupExport() { return !!(window.MuseBridge && typeof MuseBridge.exportBackupFile === 'function'); }
  function hasNativeBackupPick() { return !!(window.MuseBridge && typeof MuseBridge.pickBackupFile === 'function'); }
  function getBackupOptions() {
    var elL = document.getElementById('bkOptLedger');
    var elC = document.getElementById('bkOptCreds');
    var elS = document.getElementById('bkOptSecrets');
    return {
      includeLedger: elL ? !!elL.checked : true,
      includeCreds: elC ? !!elC.checked : true,
      includeSecrets: elS ? !!elS.checked : true
    };
  }
  function fmtBackupFilename() {
    var d = new Date();
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    return '镜站备份-' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes()) + '.json';
  }
  function setBackupFileNote(msg, cls) {
    var el = document.getElementById('backupFileNote');
    if (!el) return;
    if (!msg) { el.className = 'bk-file-note'; el.textContent = ''; return; }
    el.className = 'bk-file-note show' + (cls ? (' ' + cls) : '');
    el.textContent = msg;
  }
  function buildBackupPayload(opts) {
    opts = opts || getBackupOptions();
    stations.forEach(function (st) { syncActiveToAccount(st); });
    if (window.MirrorDb && typeof window.MirrorDb.checkpointAsync === 'function') {
      try { window.MirrorDb.checkpointAsync(); } catch (eDbCkpt) {}
    }
    var vaultKeys = [];
    var credCount = 0;
    var payload = {
      schema: 'jingzhan-backup-v2',
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      includes: { ledger: !!opts.includeLedger, creds: !!opts.includeCreds, secrets: !!opts.includeSecrets },
      prefs: {
        themeMode: themeMode, fxMode: fxMode, toolsLeftCard: toolsLeftCard,
      displayScale: Object.assign({}, displayScaleCfg),
        hapticEnabled: !!hapticEnabled, bgSchedCfg: bgSchedCfg,
        autoRef: !!autoRef.enabled, autoRelogin: !!autoReloginCfg.enabled, autoCk: autoCkCfg
      },
      stations: stations.map(function (st) {
        return {
          origId: st.id, name: st.name, defName: st.defName || st.name,
          siteUrl: st.siteUrl, webUrl: st.webUrl || null, type: st.type || 'newapi',
          apiBase: st.apiBase || null, apiHost: st.apiHost || null, webLogin: !!st.webLogin,
          checkinPath: st.checkinPath || '/', ckPage: st.ckPage || null, keyPage: st.keyPage || null,
          ckBtnText: st.ckBtnText || null, ckBtnSelector: st.ckBtnSelector || null,
          ckSteps: hasCkSteps(st) ? normalizeCkSteps(st.ckSteps) : null,
          ckBtnAnchor: normalizeCkAnchor(st.ckBtnAnchor) || null,
          ckApi: st.ckApi || null, reloginCk: !!st.reloginCk, reloginMode: (st.reloginMode === 'github' || st.reloginMode === 'password') ? st.reloginMode : null, visitCk: st.visitCk === true ? true : (st.visitCk === false ? false : null), ckNeedVisible: !!st.ckNeedVisible,
          checkinDisabled: isCheckinDisabled(st),
          remark: normalizeRemark(st.remark || '') || null,
          customGroup: (typeof normalizeCustomGroup === 'function' ? normalizeCustomGroup(st.customGroup || '') : '') || null,
          providerKind: st.providerKind || null,
          billingMode: st.billingMode || null,
          costTier: (st.costTier === 0 || st.costTier === 1 || st.costTier === 2) ? st.costTier : null,
          lowBalThreshold: (st.lowBalThreshold != null && Number(st.lowBalThreshold) > 0) ? Number(st.lowBalThreshold) : null,
          nativeCurrency: st.nativeCurrency || null,
          subExpireAt: st.subExpireAt || null,
          noKeyRequired: !!st.noKeyRequired,
          customHeaders: (opts.includeCreds ? getMergedStationCustomHeaders(st) : sanitizeCustomHeaders(st.customHeaders)) || null,
          proxy: st.proxy || null, addedAt: st.addedAt || Date.now(),
          activeAcctId: st.activeAcctId || (activeAcctOf(st) && activeAcctOf(st).id) || 'default',
          activeAcctLabel: (activeAcctOf(st) && activeAcctOf(st).label) || '主号',
          accounts: ensureAccounts(st).map(function (a) {
            var vk = vaultKeyOf(st, a);
            var ak = acctKeyOf(st, a);
            var cObj = opts.includeCreds ? getCredFor(st, a) : null;
            if (cObj && (cObj.token || keysOf(cObj).length || cObj.webToken || cObj.sessionOk)) credCount++;
            if (opts.includeSecrets) vaultKeys.push(vk);
            return {
              origId: a.id, label: a.label || '主号', addedAt: a.addedAt || Date.now(),
              acctKey: ak, vaultKey: vk, hasPw: !!a.hasPw, pwUser: (opts.includeSecrets && a.hasPw && a.pwUser) ? String(a.pwUser) : null,
              lastKnownBal: (a.lastKnownBal != null && isFinite(Number(a.lastKnownBal))) ? Number(a.lastKnownBal) : null,
              lastKnownBalAt: (Number(a.lastKnownBalAt) || 0) || null,
              deletedModels: (Array.isArray(a.deletedModels) && a.deletedModels.length) ? a.deletedModels.slice(0, 500) : null, cred: cObj || null
            };
          })
        };
      })
    };
    if (opts.includeLedger) {
      if (Array.isArray(ckLedger) && ckLedger.length) payload.ledger = ckLedger.slice(-200);
      if (ckLedgerAgg && ckLedgerAgg.days && Object.keys(ckLedgerAgg.days).length) payload.ledgerAgg = ckLedgerAgg;
    }
    return { payload: payload, vaultKeys: vaultKeys, credCount: credCount };
  }
  function refreshBackupPreview() {
    var opts = getBackupOptions();
    var built = buildBackupPayload(opts);
    var ta = document.getElementById('backupJsonInput');
    var hint = document.getElementById('backupStatusHint');
    if (ta) {
      if (opts.includeCreds || opts.includeSecrets) {
        var safePreview = buildBackupPayload({ includeLedger: opts.includeLedger, includeCreds: false, includeSecrets: false }).payload;
        safePreview.previewNotice = '凭据与密钥已在预览框脱敏，请使用「备份到下载目录（AES-256 加密）」或经身份验证后复制';
        ta.value = JSON.stringify(safePreview, null, 2);
      } else {
        ta.value = JSON.stringify(built.payload, null, 2);
      }
    }
    if (hint) {
      var parts = [stations.length + ' 家站点'];
      if (opts.includeLedger && ckLedger.length) parts.push(ckLedger.length + ' 笔账本');
      if (opts.includeCreds) parts.push(built.credCount + ' 组密钥/令牌');
      if (opts.includeSecrets) parts.push(hasNativeBackupExport() ? '导出时含加密密码与 Cookie（需加密口令）' : '已含密钥/令牌');
      hint.textContent = '已就绪：' + parts.join(' · ');
    }
  }
  function openBackupSheet() {
    setBackupFileNote('', '');
    refreshBackupPreview();
    openSheet2('backup');
  }
  function closeBackupSheet() {
    var ep = document.getElementById('bkEncPass'); if (ep) ep.value = '';
    var ta = document.getElementById('backupJsonInput'); if (ta) ta.value = '';
    closeSheet2('backup');
  }
  async function copyBackupConfig() {
    var opts = getBackupOptions();
    /* F-08 修复：含密钥明文进剪贴板，无论应用锁开闭都二次确认 */
    if ((opts.includeCreds || opts.includeSecrets) && !window.confirm('备份文本包含 API 密钥/令牌/密码等敏感凭据，将以明文复制到剪贴板。\n剪贴板内容可能被其他应用读取或误粘贴外泄。确认继续？')) return;
    if ((opts.includeCreds || opts.includeSecrets) && !(await guardSensitiveAction('复制含敏感凭据的备份文本'))) return;
    var text = JSON.stringify(buildBackupPayload(opts).payload, null, 2);
    doHaptic('tap');
    copyModelName(text, '已复制备份内容到剪贴板');
  }
  async function exportBackupToFile() {
    var opts = getBackupOptions();
    var encPass = (document.getElementById('bkEncPass') && document.getElementById('bkEncPass').value) || '';
    if ((opts.includeCreds || opts.includeSecrets) && !encPass.trim()) {
      setBackupFileNote('包含密钥/令牌/密码或 Cookie 时，必须填写 AES-256 加密口令才可导出文件', 'warn');
      tipMsg('请先设置 AES-256 加密口令');
      return;
    }
    if ((opts.includeCreds || opts.includeSecrets) && !(await guardSensitiveAction('导出含敏感密钥/密码的备份文件'))) return;
    var built = buildBackupPayload(opts);
    var filename = fmtBackupFilename();
    var baseStr = JSON.stringify(built.payload, null, 2);
    if (hasNativeBackupExport()) {
      var btn = document.getElementById('bkExportFileBtn');
      if (btn) { btn.disabled = true; btn.textContent = '导出中…'; }
      var cbId = 'bk_s_' + (++backupCbSeq);
      var timer = setTimeout(function () {
        if (backupCallbacks[cbId]) {
          delete backupCallbacks[cbId];
          if (btn) { btn.disabled = false; btn.textContent = '备份到下载目录'; }
          setBackupFileNote('导出超时，请重试或点击「复制文本」手动保存', 'err');
        }
      }, 20000);
      backupCallbacks[cbId] = function (res) {
        clearTimeout(timer);
        if (btn) { btn.disabled = false; btn.textContent = '备份到下载目录'; }
        if (res && res.ok) {
          var extra = [];
          if (res.encrypted) extra.push('AES-256 已加密');
          if (res.vaultCount > 0) extra.push(res.vaultCount + ' 组密码');
          if (res.cookieCount > 0) extra.push(res.cookieCount + ' 组 Cookie');
          var pathTxt = res.path || ('Download/' + (res.filename || filename));
          setBackupFileNote('✓ 已保存到下载目录：' + pathTxt + (extra.length ? ('（' + extra.join('、') + '）') : ''), 'ok');
          doHaptic('success');
          tipMsg('已导出至下载目录：' + (res.filename || filename));
        } else {
          var errMsg = (res && res.error) ? res.error : '保存失败或已取消';
          setBackupFileNote('未保存文件：' + errMsg, 'err');
          doHaptic('warn');
          tipMsg('导出未完成 · ' + errMsg);
        }
      };
      try {
        if (typeof MuseBridge.exportBackupFileEx === 'function') {
          MuseBridge.exportBackupFileEx(filename, baseStr, !!opts.includeSecrets, JSON.stringify(built.vaultKeys || []), !!opts.includeSecrets, encPass, cbId);
        } else {
          MuseBridge.exportBackupFile(filename, baseStr, !!opts.includeSecrets, JSON.stringify(built.vaultKeys || []), !!opts.includeSecrets, cbId);
        }
      } catch (e) {
        clearTimeout(timer);
        delete backupCallbacks[cbId];
        if (btn) { btn.disabled = false; btn.textContent = '备份到下载目录'; }
        setBackupFileNote('调用原生导出失败：' + String(e), 'err');
      }
      return;
    }
    /* F-08 修复：无原生桥时禁止回退明文剪贴板，明确报错 */
    setBackupFileNote('当前环境不支持文件导出（需完整原生 APK），已取消，未复制任何内容', 'warn');
    tipMsg('导出未完成 · 当前环境不支持文件导出');
  }
  async function handleRawBackupImport(raw, fileName) {
    if (!(await guardSensitiveAction('导入站点备份配置'))) return;
    var parsed = null;
    try { parsed = safeJsonParseNoProto(raw); } catch (eParse) { parsed = null; }
    if (parsed && parsed.schema === 'jingzhan-encrypted-v1') {
      var encPass = (document.getElementById('bkEncPass') && document.getElementById('bkEncPass').value) || '';
      if (!encPass) {
        setBackupFileNote('检测到 AES-256 加密备份，请在上方填入「加密 / 解密口令」后再点导入', 'warn');
        tipMsg('请先填入解密口令');
        return;
      }
      if (!window.MuseBridge || typeof MuseBridge.decryptBackupText !== 'function') {
        setBackupFileNote('当前版本不支持解密，请安装云编译完整原生 APK', 'err');
        return;
      }
      var cbId = genSecCbId('bk_dec');
      var decTmr = setTimeout(function () {
        if (backupCallbacks[cbId]) {
          delete backupCallbacks[cbId];
          setBackupFileNote('解密超时，请重试', 'err');
        }
      }, 30000);
      backupCallbacks[cbId] = function (res) {
        clearTimeout(decTmr);
        if (!res || !res.ok) {
          setBackupFileNote('解密失败：' + ((res && res.error) || '口令错误'), 'err');
          doHaptic('warn');
          tipMsg('解密口令错误');
          return;
        }
        var decObj = null;
        try { decObj = safeJsonParseNoProto(res.content || ''); } catch (eDecParse) { decObj = null; }
        if (!decObj || !Array.isArray(decObj.stations) || !decObj.stations.length) {
          setBackupFileNote('解密后的内容不是有效备份', 'err');
          return;
        }
        if (res.vaultStageId) decObj.vaultStageId = res.vaultStageId;
        importBackupData(decObj, fileName);
      };
      try { MuseBridge.decryptBackupText(raw, encPass, cbId); }
      catch (eDec) { clearTimeout(decTmr); delete backupCallbacks[cbId]; setBackupFileNote('调用解密异常', 'err'); }
      return;
    }
    if (!parsed || !Array.isArray(parsed.stations) || !parsed.stations.length) {
      setBackupFileNote('所选内容不是有效的镜站备份（' + (fileName || '文本') + '）', 'err');
      tipMsg('备份格式不正确');
      return;
    }
    var previewNames = parsed.stations.slice(0, 6).map(function (x) { return (x && x.name) || '未命名'; }).join('、');
    if (!window.confirm('确认导入来自「' + (fileName || '粘贴文本') + '」的 ' + parsed.stations.length + ' 家站点备份？\n站点预览：' + previewNames + (parsed.stations.length > 6 ? '…' : '') + '\n（注：明文备份不会覆盖已有密码、Cookie 或代理配置）')) return;
    importBackupData(parsed, fileName);
  }
  function pickBackupFileToImport() {
    _suppressLockUntil = Date.now() + 30000;
    if (hasNativeBackupPick()) {
      var btn = document.getElementById('bkImportFileBtn');
      if (btn) { btn.disabled = true; btn.textContent = '等待选择…'; }
      var cbId = genSecCbId('bk_p');
      var pickTmr = setTimeout(function () {
        if (backupCallbacks[cbId]) {
          delete backupCallbacks[cbId];
          _suppressLockUntil = 0;
          if (btn) { btn.disabled = false; btn.textContent = '选择文件导入'; }
        }
      }, 180000);
      backupCallbacks[cbId] = function (res) {
        clearTimeout(pickTmr);
        _suppressLockUntil = 0;
        if (btn) { btn.disabled = false; btn.textContent = '选择文件导入'; }
        if (!res || !res.ok) {
          if (res && res.cancelled) return;
          setBackupFileNote('导入失败：' + ((res && res.error) || '读取失败'), 'err');
          return;
        }
        var raw = String(res.content || '').trim();
        var ta = document.getElementById('backupJsonInput');
        if (ta) ta.value = raw;
        handleRawBackupImport(raw, res.name || '');
      };
      try { MuseBridge.pickBackupFile(cbId); }
      catch (e) { clearTimeout(pickTmr); _suppressLockUntil = 0; delete backupCallbacks[cbId]; if (btn) { btn.disabled = false; btn.textContent = '选择文件导入'; } }
      return;
    }
    var inp = document.getElementById('backupFileInput');
    if (inp) { inp.value = ''; inp.click(); }
  }
  function onBackupFileSelected(inp) {
    var f = inp && inp.files && inp.files[0];
    if (!f) return;
    var reader = new FileReader();
    reader.onload = function () {
      var raw = String(reader.result || '').trim();
      var ta = document.getElementById('backupJsonInput');
      if (ta) ta.value = raw;
      handleRawBackupImport(raw, f.name);
    };
    reader.readAsText(f, 'UTF-8');
  }
  function importBackupConfig() {
    var ta = document.getElementById('backupJsonInput');
    var raw = ta ? ta.value.trim() : '';
    if (!raw) { tipMsg('请先选择备份文件或粘贴备份文本'); return; }
    handleRawBackupImport(raw, '');
  }
  function sanitizeImportCkPage(raw, org) {
    if (!raw || typeof raw !== 'string') return null;
    var s = raw.trim();
    if (!s || /^(javascript|data|file|vbscript):/i.test(s) || s.indexOf('//') === 0) return null;
    if (s.charAt(0) === '/') return s;
    var up = upHttps(s);
    if (/^https?:\/\//i.test(up) && originOf(up) === org) return up;
    return null;
  }
  function sanitizeImportCkApi(rawApi, org, apiHostOrg) {
    if (!rawApi || typeof rawApi !== 'object' || typeof rawApi.url !== 'string') return null;
    var u = upHttps(rawApi.url.trim());
    var uo = originOf(u);
    if (!uo) return null;
    var isCustom = !!rawApi.custom;
    var sameOrg = (uo === org || (apiHostOrg && uo === apiHostOrg));
    if (!sameOrg) {
      if (!isCustom) return null;
      var uHost = hostOf(u);
      if (!uHost || (typeof isPrivateOrLoopbackHost === 'function' && isPrivateOrLoopbackHost(uHost))) return null;
    }
    var out = {
      url: u,
      method: /^(GET|POST|PUT|PATCH)$/i.test(String(rawApi.method || 'POST')) ? String(rawApi.method || 'POST').toUpperCase() : 'POST',
      body: typeof rawApi.body === 'string' ? rawApi.body.slice(0, 2000) : '',
      ct: typeof rawApi.ct === 'string' ? rawApi.ct.slice(0, 100) : ''
    };
    if (isCustom) out.custom = true;
    if (typeof rawApi.okMatch === 'string' && rawApi.okMatch.trim()) out.okMatch = rawApi.okMatch.trim().slice(0, 160);
    if (rawApi.headers && typeof rawApi.headers === 'object' && !Array.isArray(rawApi.headers)) {
      var hOut = {};
      Object.keys(rawApi.headers).slice(0, 16).forEach(function (hk) {
        var kc = String(hk || '').replace(/[\r\n:]/g, '').trim();
        if (!kc || /^host$|^content-length$|^transfer-encoding$|^connection$/i.test(kc)) return;
        hOut[kc] = String(rawApi.headers[hk] == null ? '' : rawApi.headers[hk]).replace(/[\r\n]/g, ' ').slice(0, 512);
      });
      if (Object.keys(hOut).length) out.headers = hOut;
    }
    return out;
  }
  /* v4.0.92 (P3-4): use unified comprehensive isPrivateOrLoopbackHost defined below */
  function sanitizeImportProxy(p) {
    if (!p || typeof p !== 'object') return null;
    var m = String(p.mode || '');
    if (m === 'direct') return { mode: 'direct', host: '', port: 0 };
    if (m !== 'http' && m !== 'socks') return null;
    var h = String(p.host || '').trim();
    var pt = parseInt(p.port, 10) || 0;
    if (!h || /\s/.test(h) || !/^[A-Za-z0-9.\-:\[\]]+$/.test(h) || isPrivateOrLoopbackHost(h) || pt <= 0 || pt > 65535) return null;
    return { mode: m, host: h, port: pt };
  }
  function makeImportedSubAccount(st, label) {
    var accts = ensureAccounts(st);
    var aid = genUniqueId('a');
    var lbl = String(label || '').trim().slice(0, 20) || ('小号 ' + accts.length);
    var newA = {
      id: aid, label: lbl, addedAt: Date.now(),
      live: null, state: 'idle', models: null,
      checkin: isCheckinDisabled(st) ? 'none' : ((st.checkin === 'todo' || st.checkin === 'done') ? 'todo' : 'pending'),
      checkinDay: null, ckWitnessDay: null, note: null, seed: null,
      hasCred: false, hasPw: false
    };
    accts.push(newA);
    return newA;
  }
  function importBackupData(data, fileName) {
    var addedSt = 0, updatedSt = 0, restoredCreds = 0, restoredPw = 0, restoredLedger = 0;
    var acctKeyRemap = Object.create(null);
    var stIdRemap = Object.create(null);
    var vaultKeyRemap = Object.create(null);
    var vaultTargetAccts = Object.create(null);
    var vaultMap = (data.vault && typeof data.vault === 'object') ? data.vault : null;
    var vaultStageId = (typeof data.vaultStageId === 'string' && data.vaultStageId) ? data.vaultStageId : '';
    function applyAcctSensitive(dstSt, dstAcct, srcA) {
      if (!dstSt || !dstAcct || !srcA) return;
      var dstAk = acctKeyOf(dstSt, dstAcct);
      if (srcA.acctKey && typeof srcA.acctKey === 'string') acctKeyRemap[srcA.acctKey] = dstAk;
      if (srcA.cred && typeof srcA.cred === 'object') {
        var curC = getCredFor(dstSt, dstAcct) || {};
        var curKeys = keysOf(curC).slice();
        var curMeta = keyMetaOf(curC).slice();
        var mergedC;
        if (vaultStageId) {
          // Encrypted backup: whitelist safe credential fields
          mergedC = Object.assign({}, curC);
          ['token', 'userId', 'webUserId', 'webToken', 'webRefresh', 'webAccessToken', 'sessionOk', 'sessionAt'].forEach(function (fk) {
            if (srcA.cred[fk] !== undefined && !mergedC[fk]) mergedC[fk] = srcA.cred[fk];
          });
        } else {
          // H-05: Plaintext backup never overwrites existing session tokens/flags, only appends new keys
          mergedC = Object.assign({}, curC);
        }
        if (Array.isArray(srcA.cred.keys) && srcA.cred.keys.length) {
          var srcMeta = Array.isArray(srcA.cred.keyMeta) ? srcA.cred.keyMeta : [];
          srcA.cred.keys.forEach(function (k, ki) {
            if (typeof k === 'string' && k && curKeys.indexOf(k) < 0) {
              curKeys.push(k);
              curMeta.push(srcMeta[ki] || null);
            }
          });
          mergedC.keys = curKeys; mergedC.keyMeta = curMeta; delete mergedC.apiKey;
        } else if (curKeys.length) {
          mergedC.keys = curKeys; mergedC.keyMeta = curMeta; delete mergedC.apiKey;
        }
        Store.put(credKeyOf(dstSt, dstAcct), JSON.stringify(mergedC));
        dstAcct.hasCred = !!(mergedC.token || keysOf(mergedC).length);
        restoredCreds++;
      }
      var dstVk = vaultKeyOf(dstSt, dstAcct);
      if (Array.isArray(srcA.deletedModels) && srcA.deletedModels.length) {
        var curDelM = Array.isArray(dstAcct.deletedModels) ? dstAcct.deletedModels.slice() : [];
        srcA.deletedModels.forEach(function (dm) {
          var sdm = String(dm || '').trim();
          if (sdm && curDelM.indexOf(sdm) < 0 && curDelM.length < 500) curDelM.push(sdm);
        });
        dstAcct.deletedModels = curDelM;
      }
      if (srcA.lastKnownBal != null && isFinite(Number(srcA.lastKnownBal)) && dstAcct.lastKnownBal == null) {
        dstAcct.lastKnownBal = Number(srcA.lastKnownBal);
        if (Number(srcA.lastKnownBalAt) > 0) dstAcct.lastKnownBalAt = Number(srcA.lastKnownBalAt);
      }
      if (vaultStageId && srcA.pwUser && typeof srcA.pwUser === 'string' && srcA.pwUser.trim()) {
        dstAcct.pwUser = srcA.pwUser.trim().slice(0, 200);
      }
      if (srcA.vaultKey && typeof srcA.vaultKey === 'string') {
        if (vaultStageId) {
          vaultKeyRemap[srcA.vaultKey] = dstVk;
          vaultTargetAccts[dstVk] = dstAcct;
        }
        // H-05 & M-09: Plaintext backups are forbidden from writing auto-relogin passwords into Keystore vault
      }
    }
    /* v4.0.27 D2：仅与导入前既有站点做一对一匹配，绝不把本轮刚创建的同地址独立站误合并 */
    var preExistingSts = stations.slice();
    var matchedPreIds = Object.create(null);
    data.stations.forEach(function (item) {
      if (!item || !item.siteUrl || !item.name) return;
      var org = originOf(item.siteUrl);
      if (!org) return;
      // H-03: enforce same-origin for apiHost, apiBase, webUrl, ckApi during import
      var rawApiHost = item.apiHost ? originOf(item.apiHost) : null;
      var cleanApiHost = (rawApiHost && rawApiHost === org) ? rawApiHost : null;
      var rawApiBase = item.apiBase ? (apiBaseNorm(item.apiBase) || null) : null;
      var cleanApiBase = (rawApiBase && originOf(rawApiBase) === org) ? rawApiBase : null;
      var rawWebUrl = (item.webUrl && originOf(item.webUrl) === org) ? upHttps(item.webUrl) : null;
      var cleanWebUrl = rawWebUrl || null;
      var cleanCkPage = sanitizeImportCkPage(item.ckPage, org);
      var cleanKeyPage = sanitizeImportCkPage(item.keyPage, org);
      var cleanCkApi = sanitizeImportCkApi(item.ckApi, org, null);
      var cleanProxy = vaultStageId ? sanitizeImportProxy(item.proxy) : null;
      var exist = null;
      if (item.origId && typeof item.origId === 'string') {
        for (var k0 = 0; k0 < preExistingSts.length; k0++) {
          if (!matchedPreIds[preExistingSts[k0].id] && preExistingSts[k0].id === item.origId) { exist = preExistingSts[k0]; break; }
        }
      }
      if (!exist) {
        for (var i = 0; i < preExistingSts.length; i++) {
          if (!matchedPreIds[preExistingSts[i].id] && originOf(preExistingSts[i].siteUrl) === org && preExistingSts[i].name === item.name) { exist = preExistingSts[i]; break; }
        }
      }
      if (!exist) {
        for (var j = 0; j < preExistingSts.length; j++) {
          if (!matchedPreIds[preExistingSts[j].id] && originOf(preExistingSts[j].siteUrl) === org) { exist = preExistingSts[j]; break; }
        }
      }
      if (exist) matchedPreIds[exist.id] = true;
      if (exist) {
        if (item.origId && typeof item.origId === 'string') stIdRemap[item.origId] = exist.id;
        if (cleanCkPage && !exist.ckPage) exist.ckPage = cleanCkPage;
        if (cleanKeyPage && !exist.keyPage) exist.keyPage = cleanKeyPage;
        if (item.ckBtnText && !exist.ckBtnText) exist.ckBtnText = String(item.ckBtnText).slice(0, 60);
        if (item.ckBtnSelector && !exist.ckBtnSelector) exist.ckBtnSelector = String(item.ckBtnSelector).slice(0, 200);
        var cleanImpSteps = normalizeCkSteps(item.ckSteps);
        if (cleanImpSteps.length && !hasCkSteps(exist)) exist.ckSteps = cleanImpSteps;
        var cleanImpAnc = normalizeCkAnchor(item.ckBtnAnchor);
        if (cleanImpAnc && !normalizeCkAnchor(exist.ckBtnAnchor)) exist.ckBtnAnchor = cleanImpAnc;
        if (cleanCkApi && !exist.ckApi) exist.ckApi = cleanCkApi;
        if (item.reloginCk) exist.reloginCk = true;
        if ((item.reloginMode === 'github' || item.reloginMode === 'password') && !exist.reloginMode) exist.reloginMode = item.reloginMode;
        if (typeof item.visitCk === 'boolean' && exist.visitCk === undefined) exist.visitCk = item.visitCk;
        if (item.ckNeedVisible) exist.ckNeedVisible = true;
        if (item.checkinDisabled === true) {
          exist.checkinDisabled = true; exist.checkin = 'none'; delete exist.ckTriggerDiag;
          ensureAccounts(exist).forEach(function (a) { a.checkin = 'none'; delete a.ckTriggerDiag; });
        }
        var impRmExist = normalizeRemark(item.remark || '');
        if (impRmExist && !normalizeRemark(exist.remark || '')) exist.remark = impRmExist;
        var impCgExist = typeof normalizeCustomGroup === 'function' ? normalizeCustomGroup(item.customGroup || '') : '';
        if (impCgExist && !normalizeCustomGroup(exist.customGroup || '')) exist.customGroup = impCgExist;
        if (item.providerKind && !exist.providerKind) exist.providerKind = item.providerKind;
        if (item.billingMode && !exist.billingMode) exist.billingMode = item.billingMode;
        if ((item.costTier === 0 || item.costTier === 1 || item.costTier === 2) && exist.costTier == null) exist.costTier = item.costTier;
        if (Number(item.lowBalThreshold) > 0 && !exist.lowBalThreshold) exist.lowBalThreshold = Number(item.lowBalThreshold);
        if (item.nativeCurrency && !exist.nativeCurrency) exist.nativeCurrency = item.nativeCurrency;
        if (item.subExpireAt && !exist.subExpireAt) exist.subExpireAt = item.subExpireAt;
        if (item.noKeyRequired) exist.noKeyRequired = true;
        // H-03: never overwrite existing station's proxy or customHeaders from backup import
        if (Array.isArray(item.accounts) && item.accounts.length) {
          var exAccts = ensureAccounts(exist);
          var prevActiveId = exist.activeAcctId;
          var findByLabel = function (lbl) {
            for (var fi = 0; fi < exAccts.length; fi++) {
              if (String(exAccts[fi].label || '主号').trim() === lbl) return exAccts[fi];
            }
            return null;
          };
          for (var eai = 0; eai < item.accounts.length; eai++) {
            var srcA = item.accounts[eai] || {};
            var eLbl = String(srcA.label || '主号').trim().slice(0, 20) || '主号';
            var targetA = (eai === 0) ? (findByLabel(eLbl) || exAccts[0]) : findByLabel(eLbl);
            if (!targetA) targetA = makeImportedSubAccount(exist, eLbl);
            applyAcctSensitive(exist, targetA, srcA);
          }
          if (prevActiveId) { exist.activeAcctId = prevActiveId; hydrateAccountToStation(exist, acctById(exist, prevActiveId)); }
        }
        updatedSt++;
      } else {
        var ns = {
          id: genUniqueId('s'), defName: String(item.defName || item.name).slice(0, 30),
          name: String(item.name).slice(0, 30), siteUrl: org,
          webUrl: cleanWebUrl,
          type: (item.type === 'apikey' || item.type === 'webview') ? item.type : 'newapi',
          apiBase: cleanApiBase,
          apiHost: cleanApiHost,
          webLogin: item.webLogin !== false,
          checkinPath: (typeof item.checkinPath === 'string' && item.checkinPath.charAt(0) === '/') ? item.checkinPath : '/',
          ckPage: cleanCkPage, keyPage: cleanKeyPage,
          ckBtnText: item.ckBtnText ? String(item.ckBtnText).slice(0, 60) : null,
          ckBtnSelector: item.ckBtnSelector ? String(item.ckBtnSelector).slice(0, 200) : null,
          ckSteps: (function () { var s = normalizeCkSteps(item.ckSteps); return s.length ? s : null; })(),
          ckBtnAnchor: normalizeCkAnchor(item.ckBtnAnchor) || null,
          ckApi: cleanCkApi,
          reloginCk: !!item.reloginCk, reloginMode: (item.reloginMode === 'github' || item.reloginMode === 'password') ? item.reloginMode : undefined, visitCk: typeof item.visitCk === 'boolean' ? item.visitCk : undefined, ckNeedVisible: !!item.ckNeedVisible,
          checkinDisabled: !!item.checkinDisabled,
          remark: normalizeRemark(item.remark || '') || null,
          customGroup: (typeof normalizeCustomGroup === 'function' ? normalizeCustomGroup(item.customGroup || '') : '') || null,
          providerKind: item.providerKind || null,
          billingMode: item.billingMode || null,
          costTier: (item.costTier === 0 || item.costTier === 1 || item.costTier === 2) ? item.costTier : null,
          lowBalThreshold: (Number(item.lowBalThreshold) > 0) ? Number(item.lowBalThreshold) : null,
          nativeCurrency: item.nativeCurrency || null,
          subExpireAt: item.subExpireAt || null,
          noKeyRequired: !!item.noKeyRequired,
          customHeaders: null, hasSensitiveHeaders: false,
          proxy: cleanProxy, dataKind: 'none', checkin: item.checkinDisabled ? 'none' : 'pending', note: null,
          seed: null, extraRows: null, addedAt: Number(item.addedAt) || Date.now(),
          state: 'idle', live: null, models: null, quotaPerUnit: null
        };
        if (item.origId && typeof item.origId === 'string') stIdRemap[item.origId] = ns.id;
        ensureAccounts(ns);
        if (Array.isArray(item.accounts) && item.accounts.length) {
          var acctIdMap = Object.create(null);
          var mainA = item.accounts[0] || {};
          var mainLbl = String(mainA.label || '').trim();
          if (mainLbl) ns.accounts[0].label = mainLbl.slice(0, 20);
          if (mainA.origId) acctIdMap[mainA.origId] = ns.accounts[0].id;
          applyAcctSensitive(ns, ns.accounts[0], mainA);
          for (var ai = 1; ai < item.accounts.length; ai++) {
            var subSrc = item.accounts[ai] || {};
            var subA = makeImportedSubAccount(ns, subSrc.label);
            if (subSrc.origId) acctIdMap[subSrc.origId] = subA.id;
            applyAcctSensitive(ns, subA, subSrc);
          }
          /* v4.0.27 D3：按原活动账号 ID 映射还原选中账号，旧备份按唯一标签匹配 */
          var pickAcct = null;
          if (item.activeAcctId && acctIdMap[item.activeAcctId]) {
            pickAcct = acctByIdExact(ns, acctIdMap[item.activeAcctId]);
          }
          if (!pickAcct && item.activeAcctLabel) {
            var wantLbl = String(item.activeAcctLabel).trim();
            var lblHits = ns.accounts.filter(function (a) { return String(a.label || '主号').trim() === wantLbl; });
            if (lblHits.length === 1) pickAcct = lblHits[0];
          }
          var finalAcct = pickAcct || ns.accounts[0];
          ns.activeAcctId = finalAcct.id;
          hydrateAccountToStation(ns, finalAcct);
        }
        if (vaultStageId && item.customHeaders) splitAndStoreStationCustomHeaders(ns, item.customHeaders);
        stations.push(ns);
        addedSt++;
      }
    });
    if (vaultStageId && window.MuseBridge && typeof MuseBridge.applyStagedVault === 'function') {
      try {
        var appliedCnt = Number(MuseBridge.applyStagedVault(vaultStageId, JSON.stringify(vaultKeyRemap))) || 0;
        if (appliedCnt > 0) {
          var stagedKeys = Array.isArray(data.vaultKeys) ? data.vaultKeys : Object.keys(vaultKeyRemap);
          stagedKeys.forEach(function (srcVk) {
            var dstVk = vaultKeyRemap[srcVk];
            if (dstVk && vaultTargetAccts[dstVk]) vaultTargetAccts[dstVk].hasPw = true;
          });
          restoredPw = appliedCnt;
          stations.forEach(function (st) { hydrateAccountToStation(st, activeAcctOf(st)); });
        }
      } catch (eSv) {}
    }
    if (vaultStageId && data.cookies && typeof data.cookies === 'object' && window.MuseBridge && typeof MuseBridge.importSensitiveCookies === 'function') {
      try {
        var allowedOrgSet = Object.create(null);
        data.stations.forEach(function (itSt) {
          var o0 = itSt && itSt.siteUrl ? originOf(itSt.siteUrl) : '';
          if (o0) allowedOrgSet[o0] = true;
        });
        var allowedOrgs = Object.keys(allowedOrgSet);
        var remappedCookies = { allowedOrigins: allowedOrgs, live: {}, acct: {} };
        var srcLiveCk = data.cookies.live || {};
        Object.keys(srcLiveCk).forEach(function (lo) {
          var no = originOf(lo);
          if (no && allowedOrgSet[no]) remappedCookies.live[no] = srcLiveCk[lo];
        });
        var srcAcctCk = data.cookies.acct || {};
        Object.keys(srcAcctCk).forEach(function (k) {
          if (k.indexOf('ck|') === 0) {
            var rest = k.slice(3), bar = rest.indexOf('|');
            if (bar > 0) {
              var ckOrg = originOf(rest.slice(0, bar));
              if (!ckOrg || !allowedOrgSet[ckOrg]) return;
              var oldAk = rest.slice(bar + 1);
              var newAk = acctKeyRemap[oldAk] || oldAk;
              remappedCookies.acct['ck|' + ckOrg + '|' + newAk] = srcAcctCk[k];
            }
          }
        });
        if (allowedOrgs.length) MuseBridge.importSensitiveCookies(JSON.stringify(remappedCookies));
      } catch (eCk) {}
    }
    (function mergeImportedLedgerTransactionally() {
      var hasLgArr = Array.isArray(data.ledger) && data.ledger.length > 0;
      var hasAggSeen = !!(data.ledgerAgg && data.ledgerAgg.seen && typeof data.ledgerAgg.seen === 'object' && Object.keys(data.ledgerAgg.seen).length > 0);
      if (!hasLgArr && !hasAggSeen) return;
      function remapLedgerAcctKey(rawKey, fallbackStId) {
        var k = String(rawKey || '').trim();
        if (k && acctKeyRemap[k]) return acctKeyRemap[k];
        if (k && stIdRemap[k]) return stIdRemap[k];
        var sep = k.indexOf('__');
        if (sep > 0) {
          var pSt = k.slice(0, sep), pAid = k.slice(sep + 2);
          if (stIdRemap[pSt]) return stIdRemap[pSt] + '__' + pAid;
        }
        if (!k && fallbackStId) return stIdRemap[fallbackStId] || fallbackStId;
        return k;
      }
      var nextSeen = Object.create(null);
      if (ckLedgerAgg && ckLedgerAgg.seen && typeof ckLedgerAgg.seen === 'object') {
        Object.keys(ckLedgerAgg.seen).forEach(function (ek) {
          var ev = ckLedgerAgg.seen[ek];
          if (!ev || typeof ev.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ev.day)) return;
          var nonUsd = !!ev.nonUsd;
          var usdV = nonUsd ? 0 : (isFinite(Number(ev.usd)) && Number(ev.usd) > 0 ? Number(ev.usd) : 0);
          nextSeen[ek] = { day: ev.day, usd: usdV, nonUsd: nonUsd };
        });
      }
      var seenLg = Object.create(null);
      ckLedger.forEach(function (x) {
        if (!x || !x.day || !(x.usd > 0)) return;
        var xDk = (x.acctKey || x.stId || x.stName || 'u') + '|' + x.day;
        if (x.acctKey) seenLg[x.acctKey + '|' + x.day] = true;
        if (!nextSeen[xDk]) {
          var xNonUsd = !!(x.tokens || x.points);
          nextSeen[xDk] = { day: x.day, usd: xNonUsd ? 0 : Number(x.usd), nonUsd: xNonUsd };
        }
      });
      var aggChanged = false;
      if (hasLgArr) {
        data.ledger.forEach(function (it) {
          if (!it || typeof it.usd !== 'number' || !isFinite(it.usd) || it.usd <= 0 || typeof it.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(it.day)) return;
          var newAk = remapLedgerAcctKey(it.acctKey, it.stId);
          var newStId = (it.stId && stIdRemap[it.stId]) ? stIdRemap[it.stId] : (it.stId || '');
          var dk = (newAk || newStId || it.stName || 'u') + '|' + it.day;
          var lgKey = newAk ? (newAk + '|' + it.day) : '';
          var isNonUsd = !!(it.tokens || it.points || it.currency === 'CNY');
          var usdNum = isNonUsd ? 0 : Number(it.usd);
          if (!(lgKey && seenLg[lgKey])) {
            if (lgKey) seenLg[lgKey] = true;
            var clonedLg = Object.assign({}, it, { id: genUniqueId('lg'), acctKey: newAk, stId: newStId });
            ckLedger.push(clonedLg);
            restoredLedger++;
          }
          if (!nextSeen[dk]) {
            nextSeen[dk] = { day: it.day, usd: usdNum, nonUsd: isNonUsd };
            aggChanged = true;
          }
        });
      }
      if (hasAggSeen) {
        Object.keys(data.ledgerAgg.seen).forEach(function (rawDk) {
          var sv = data.ledgerAgg.seen[rawDk];
          if (!sv || typeof sv.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(sv.day)) return;
          var pipeIdx = rawDk.lastIndexOf('|');
          var rawAcctPart = pipeIdx > 0 ? rawDk.slice(0, pipeIdx) : '';
          var mappedAcct = remapLedgerAcctKey(rawAcctPart, '');
          var normDk = (mappedAcct || rawAcctPart || 'u') + '|' + sv.day;
          if (nextSeen[normDk]) return;
          var isNonUsd = !!sv.nonUsd;
          var usdNum = isNonUsd ? 0 : (isFinite(Number(sv.usd)) && Number(sv.usd) > 0 ? Number(sv.usd) : 0);
          nextSeen[normDk] = { day: sv.day, usd: usdNum, nonUsd: isNonUsd };
          aggChanged = true;
        });
      }
      if (restoredLedger || aggChanged) {
        var nextDays = {};
        Object.keys(nextSeen).forEach(function (k) {
          var e = nextSeen[k];
          if (!e || !e.day) return;
          var b = nextDays[e.day];
          if (!b) { b = { usd: 0, cnt: 0, allCnt: 0 }; nextDays[e.day] = b; }
          b.allCnt += 1;
          if (!e.nonUsd && e.usd > 0) {
            b.usd = Number((b.usd + Number(e.usd)).toFixed(6));
            b.cnt += 1;
          }
        });
        ckLedgerAgg = { days: nextDays, seen: nextSeen };
        if (restoredLedger) {
          ckLedger.sort(function (a, b) { return (a.at || 0) - (b.at || 0); });
          if (ckLedger.length > 200) ckLedger = ckLedger.slice(-200);
          saveCkLedger();
        } else {
          saveCkLedgerAgg();
        }
      }
    })();
    if (data.prefs && typeof data.prefs === 'object') {
      if (data.prefs.themeMode) setThemeMode(data.prefs.themeMode);
      if (data.prefs.fxMode) setFxMode(data.prefs.fxMode);
      if (data.prefs.displayScale && typeof data.prefs.displayScale === 'object') {
        var dsP = data.prefs.displayScale;
        if (dsP.dpiMode === 'auto' || dsP.dpiMode === 'custom') displayScaleCfg.dpiMode = dsP.dpiMode;
        if (isFinite(Number(dsP.dpiPct))) displayScaleCfg.dpiPct = Math.max(80, Math.min(120, Math.round(Number(dsP.dpiPct))));
        if (dsP.fontMode === 'system' || dsP.fontMode === 'custom') displayScaleCfg.fontMode = dsP.fontMode;
        if (isFinite(Number(dsP.fontPct))) displayScaleCfg.fontPct = Math.max(85, Math.min(160, Math.round(Number(dsP.fontPct))));
        saveDisplayScale();
        applyDisplayScale();
      }
      if (data.prefs.toolsLeftCard && TOOLS_CARD_MODES.indexOf(data.prefs.toolsLeftCard) >= 0) {
        toolsLeftCard = data.prefs.toolsLeftCard;
        try { localStorage.setItem(TOOLS_CARD_LS, toolsLeftCard); } catch (eLc) {}
      }
      if (typeof data.prefs.hapticEnabled === 'boolean') {
        hapticEnabled = data.prefs.hapticEnabled;
        try { localStorage.setItem('relayHaptics', hapticEnabled ? '1' : '0'); } catch (eH) {}
        if (window.MuseBridge && typeof MuseBridge.setHapticsEnabled === 'function') {
          try { MuseBridge.setHapticsEnabled(hapticEnabled); } catch (eH2) {}
        }
      }
      if (data.prefs.bgSchedCfg && typeof data.prefs.bgSchedCfg === 'object') {
        var bs = data.prefs.bgSchedCfg;
        bgSchedCfg.bgCheckin = !!bs.bgCheckin;
        bgSchedCfg.bgRefresh = !!bs.bgRefresh;
        bgSchedCfg.notify = bs.notify !== false;
        if (typeof bs.time === 'string' && /^\d{2}:\d{2}$/.test(bs.time)) bgSchedCfg.time = bs.time;
        bgSchedCfg.lowBalanceThreshold = Number(bs.lowBalanceThreshold) || 0;
        try { localStorage.setItem('relayBgSched', JSON.stringify(bgSchedCfg)); } catch (eB1) {}
        if (window.MuseBridge && typeof MuseBridge.setBgSchedule === 'function') {
          try { MuseBridge.setBgSchedule(JSON.stringify(bgSchedCfg)); } catch (eB2) {}
        }
      }
      if (typeof data.prefs.autoRef === 'boolean') { autoRef.enabled = data.prefs.autoRef; saveAutoRef(); syncAutoRefRow(); }
      if (typeof data.prefs.autoRelogin === 'boolean') { autoReloginCfg.enabled = data.prefs.autoRelogin; saveAutoReloginCfg(); }
      if (data.prefs.autoCk && typeof data.prefs.autoCk === 'object') {
        autoCkCfg.enabled = data.prefs.autoCk.enabled !== false;
        if (data.prefs.autoCk.mode === 'open' || data.prefs.autoCk.mode === 'schedule') autoCkCfg.mode = data.prefs.autoCk.mode;
        if (typeof data.prefs.autoCk.time === 'string' && /^\d{2}:\d{2}$/.test(data.prefs.autoCk.time)) autoCkCfg.time = data.prefs.autoCk.time;
        saveAutoCkCfg();
      }
    }
    saveStations();
    if (window.MirrorDb && typeof window.MirrorDb.syncAfterRestore === 'function') {
      try { window.MirrorDb.syncAfterRestore(stations, ckLedger, ckLedgerAgg); } catch (eDbRes) {}
    }
    syncNativeProxyMap();
    syncNativeMetaToAndroid(true);
    closeBackupSheet();
    renderAll(null);
    doHaptic('success');
    var summary = ['新增 ' + addedSt + ' 家', '更新 ' + updatedSt + ' 家'];
    if (restoredCreds) summary.push('凭据 ' + restoredCreds + ' 组');
    if (restoredPw) summary.push('密码 ' + restoredPw + ' 组');
    if (restoredLedger) summary.push('账本 ' + restoredLedger + ' 笔');
    tipMsg((fileName ? '文件导入完成 · ' : '导入完成 · ') + summary.join('，'));
  }

