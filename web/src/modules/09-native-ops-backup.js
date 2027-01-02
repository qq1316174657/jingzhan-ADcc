  /* ================= v4.0.0 全原生能力控制层（震动 / 代理 / 应用锁 / 后台定时与小组件 / WebDAV / 诊断日志 / 加密备份） ================= */
  var hapticEnabled = true;
  var lockMode = 'off';
  var _bioUnlockedUntil = 0;
  var _bgPausedAt = 0;
  var _suppressLockUntil = 0;
  var _bioPrompting = false;
  var _pendingLockedShortcut = '';
  var _deferredBootAfterUnlock = false;
  var bgSchedCfg = { bgCheckin: false, bgCheckinExplicit: false, bgCheckinLegacy: false, bgRefresh: false, notify: true, time: '08:30', lowBalanceThreshold: 0 };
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
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:22', e); }
    if (!rnd) rnd = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    return String(prefix || 'cb') + '_' + (++backupCbSeq) + '_' + rnd;
  }
  var _lateBackupSavedHandlers = {};
  window.__museBackupSaved = function (id, res) {
    var payload = res || { ok: false };
    var cb = backupCallbacks[id];
    if (cb) {
      if (payload.pending) { cb(payload); return; }
      delete backupCallbacks[id];
      delete _lateBackupSavedHandlers[id];
      cb(payload);
      return;
    }
    var late = _lateBackupSavedHandlers[id];
    if (late && !payload.pending) {
      delete _lateBackupSavedHandlers[id];
      late(payload);
    }
  };
  window.__museBackupPicked = function (id, res) { var cb = backupCallbacks[id]; if (cb) { delete backupCallbacks[id]; cb(res || { ok: false }); } };
  window.__museBackupDecrypted = function (id, res) { var cb = backupCallbacks[id]; if (cb) { delete backupCallbacks[id]; cb(res || { ok: false }); } };
  window.__museWebDavResult = function (id, res) { var cb = backupCallbacks[id]; if (cb) { delete backupCallbacks[id]; cb(res || { ok: false }); } };
  window.__museBiometricResult = function (id, res) { var cb = backupCallbacks[id]; if (cb) { delete backupCallbacks[id]; cb(res || { ok: false }); } };

  function hasV4Native() {
    return !!(window.MuseBridge && typeof MuseBridge.getNativeApiLevel === 'function' && MuseBridge.getNativeApiLevel() >= 4000);
  }
  // WebView 的同步桥不能占用点击处理时间。合并同帧反馈，丢弃已经过时的振动。
  var tapHapticFrame = 0, tapHapticAt = 0, tapHapticKind;
  function queueTapHaptic(kind) {
    if (!hapticEnabled || document.hidden) return;
    tapHapticKind = kind;
    tapHapticAt = Date.now();
    if (tapHapticFrame) return;
    tapHapticFrame = requestAnimationFrame(function () {
      setTimeout(function () {
        tapHapticFrame = 0;
        if (!document.hidden && Date.now() - tapHapticAt < 100) emitHaptic(tapHapticKind);
      }, 0);
    });
  }
  function doHaptic(kind) {
    if (!kind || kind === 'tap' || kind === 'tick') return queueTapHaptic(kind || 'tap');
    emitHaptic(kind);
  }
  function emitHaptic(kind) {
    if (!hapticEnabled) return;
    if (window.MuseBridge && typeof MuseBridge.haptic === 'function') {
      try { MuseBridge.haptic(kind || 'tap'); return; } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:38', e); }
    }
    try { if (navigator && typeof navigator.vibrate === 'function') navigator.vibrate(kind === 'success' ? [12, 32, 18] : 10); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('09:40', e2); }
  }
  function loadV4NativePrefs() {
    try {
      var hRaw = localStorage.getItem('relayHaptics');
      if (hRaw === '0') hapticEnabled = false;
      if (window.MuseBridge && typeof MuseBridge.isHapticsEnabled === 'function') hapticEnabled = !!MuseBridge.isHapticsEnabled();
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:47', e); }
    try {
      var lm = localStorage.getItem('relayLockMode');
      if (lm === 'sensitive' || lm === 'launch') lockMode = lm;
      if (window.MuseBridge && typeof MuseBridge.getLockMode === 'function') {
        var nlm = MuseBridge.getLockMode();
        if (nlm === 'off' || nlm === 'sensitive' || nlm === 'launch') lockMode = nlm;
      }
    } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('09:55', e2); }
    try {
      var rawBg = (window.MuseBridge && typeof MuseBridge.getBgSchedule === 'function')
        ? MuseBridge.getBgSchedule() : localStorage.getItem('relayBgSched');
      var pBg = parseJsonSafe(rawBg);
      if (pBg && typeof pBg === 'object') {
        bgSchedCfg.bgCheckin = !!pBg.bgCheckin;
        bgSchedCfg.bgCheckinExplicit = !!pBg.bgCheckinExplicit;
        /* 存量迁移推断：旧版配置无 bgCheckinExplicit 字段且后台关着，
           无法区分「明确关过」与「从未表态」——按存量处理，首次
           手动签成功时先确认，绝不静默自动开启。 */
        bgSchedCfg.bgCheckinLegacy = !!pBg.bgCheckinLegacy
          || (!('bgCheckinExplicit' in pBg) && !pBg.bgCheckin);
        bgSchedCfg.bgRefresh = !!pBg.bgRefresh;
        bgSchedCfg.notify = pBg.notify !== false;
        if (typeof pBg.time === 'string' && /^\d{2}:\d{2}$/.test(pBg.time)) bgSchedCfg.time = pBg.time;
        bgSchedCfg.lowBalanceThreshold = Number(pBg.lowBalanceThreshold) || 0;
      }
    } catch (e3) { typeof diagSwallow === 'function' && diagSwallow('09:67', e3); }
    try {
      if (window.MuseBridge && typeof MuseBridge.getWebDavConfig === 'function') {
        var wd = parseJsonSafe(MuseBridge.getWebDavConfig());
        if (wd && typeof wd === 'object') Object.assign(webDavInfo, wd);
      }
    } catch (e4) { typeof diagSwallow === 'function' && diagSwallow('09:73', e4); }
  }
  loadV4NativePrefs();
  /* 首次手动签到成功后后台静默开启决策：
     enable=新用户从未表态，自动开启；confirm=存量旧配置（可能明确
     关过）首次确认；respect=明确关闭过，尊重不开启不打扰；
     already=已开启。仅签到成功才调用（调用方保证）。 */
  function bgCheckinAutoEnableDecision(cfg) {
    if (!cfg || typeof cfg !== 'object') return 'enable';
    if (cfg.bgCheckin) return 'already';
    if (cfg.bgCheckinExplicit) return 'respect';
    if (cfg.bgCheckinLegacy) return 'confirm';
    return 'enable';
  }
  var _bgCheckinConfirming = false;
  function _persistBgSchedCfg() {
    try { localStorage.setItem('relayBgSched', JSON.stringify(bgSchedCfg)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:bg-persist', e); }
    if (window.MuseBridge && typeof MuseBridge.setBgSchedule === 'function') {
      try { return MuseBridge.setBgSchedule(JSON.stringify(bgSchedCfg)) !== false; }
      catch (e2) { typeof diagSwallow === 'function' && diagSwallow('09:bg-persist-native', e2); return false; }
    }
    return true;
  }
  function _applyBgCheckinEnabled(explicit) {
    bgSchedCfg.bgCheckin = true;
    bgSchedCfg.bgCheckinLegacy = false;
    if (explicit) bgSchedCfg.bgCheckinExplicit = true;
    if (!_persistBgSchedCfg()) {
      bgSchedCfg.bgCheckin = false;
      _persistBgSchedCfg();
      return false;
    }
    if (typeof syncNativeMetaToAndroid === 'function') syncNativeMetaToAndroid(true);
    if (typeof syncToolsBodyInPlace === 'function') syncToolsBodyInPlace();
    if (typeof tipMsg === 'function') tipMsg('已开启后台静默签到 · 以后不用打开 App 也会签（可在后台设置关闭）', 3600);
    return true;
  }
  function enableBgCheckinAfterManual(reason) {
    var action = bgCheckinAutoEnableDecision(bgSchedCfg);
    if (action === 'already' || action === 'respect') return false;
    if (action === 'enable') return _applyBgCheckinEnabled(false);
    /* confirm：存量用户首次确认，拒绝即记明确关闭、以后不再问。 */
    if (_bgCheckinConfirming) return false;
    if (typeof appConfirm !== 'function') return false;
    _bgCheckinConfirming = true;
    appConfirm('签到成功。以后每天不用打开 App，镜站自动在后台静默签到（含重登型自动重登），可以吗？可在后台设置随时关闭。',
      { title: '开启后台静默签到', okText: '开启', cancelText: '不用' }).then(function (yes) {
      _bgCheckinConfirming = false;
      if (yes) { _applyBgCheckinEnabled(true); return; }
      bgSchedCfg.bgCheckin = false;
      bgSchedCfg.bgCheckinExplicit = true;
      bgSchedCfg.bgCheckinLegacy = false;
      _persistBgSchedCfg();
      if (typeof syncToolsBodyInPlace === 'function') syncToolsBodyInPlace();
    }).catch(function () { _bgCheckinConfirming = false; });
    return false;
  }

  function toggleHaptics(on) {
    var prevHaptic = hapticEnabled;
    hapticEnabled = !!on;
    if (window.MuseBridge && typeof MuseBridge.setHapticsEnabled === 'function') {
      try {
        if (MuseBridge.setHapticsEnabled(hapticEnabled) === false) throw new Error('bridge_rejected');
      } catch (e2) {
        hapticEnabled = prevHaptic;
        tipMsg('触感设置同步失败，已保持原设置', 2800, 'warn');
        return;
      }
    }
    try { localStorage.setItem('relayHaptics', hapticEnabled ? '1' : '0'); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:89', e); }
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
      if (typeof syncNativeShellPolicy === 'function') syncNativeShellPolicy(false, false);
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
    if (window.MuseBridge && typeof MuseBridge.setLockMode === 'function') {
      try {
        if (MuseBridge.setLockMode(mode) === false) throw new Error('bridge_rejected');
      } catch (e2) { tipMsg('应用锁设置同步失败 · 保持原设置', 3200, 'warn'); return; }
    }
    lockMode = mode;
    try { localStorage.setItem('relayLockMode', mode); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:152', e); }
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
        if (window.MuseBridge && typeof MuseBridge.setAppLockedRuntime === 'function') { try { MuseBridge.setAppLockedRuntime(false); } catch (eL) { typeof diagSwallow === 'function' && diagSwallow('09:175', eL); } }
        /* N-02: while locked, native storeGet returns null and that null may
           have been cached; drop the cache so credentials/config re-read
           fresh now that the lock is open. */
        if (typeof Store !== 'undefined' && typeof Store.clearCache === 'function') Store.clearCache();
        if (typeof reloadGwKeyAfterUnlock === 'function') { try { reloadGwKeyAfterUnlock(); } catch (eGwK) { typeof diagSwallow === 'function' && diagSwallow('09:gwKeyUnlock', eGwK); } }
        if (typeof consumeNativeBgUpdates === 'function') { try { consumeNativeBgUpdates(); } catch (eBg) { typeof diagSwallow === 'function' && diagSwallow('09:180', eBg); } }
        if (typeof recoverPendingWebLogin === 'function') { try { recoverPendingWebLogin(); } catch (eRecL) { typeof diagSwallow === 'function' && diagSwallow('09:181', eRecL); } }
        try { claimPendingPickerResult(); } catch (ePk) { typeof diagSwallow === 'function' && diagSwallow('09:182', ePk); }
        if (typeof restoreGatewayAfterBoot === 'function') { try { restoreGatewayAfterBoot(); } catch (eGw) { typeof diagSwallow === 'function' && diagSwallow('09:183', eGw); } }
        if (typeof syncNativeShellPolicy === 'function') syncNativeShellPolicy(false, false);
        var _tv0 = document.getElementById('tabViewport'); if (_tv0) _tv0.removeAttribute('inert');
        var _dh0 = document.getElementById('detailHost');
        if (_dh0) { if (_dh0.getAttribute('aria-hidden') === 'true') _dh0.setAttribute('inert', ''); else _dh0.removeAttribute('inert'); }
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
  var _lockPromptShownThisProcess = false;
  /* INT-8/J-04：sensitive 冷启动原生已自锁（敏感桥全拒），JS 必须弹
     认证提示而不是静默失败；sensitive 只在冷启动首弹，回前台不重复
     锁（与 launch 的回前台重锁区分）。 */
  function lockPromptDecision(mode, unlockedUntil, shownThisProcess, nowMs) {
    if (mode !== 'launch' && mode !== 'sensitive') return 'none';
    if (Number(nowMs) < Number(unlockedUntil || 0)) return 'none';
    if (mode === 'sensitive' && shownThisProcess) return 'none';
    return 'prompt';
  }
  function maybeShowLaunchLock() {
    if (!hasV4Native()) return;
    if (lockPromptDecision(lockMode, _bioUnlockedUntil, _lockPromptShownThisProcess, Date.now()) !== 'prompt') return;
    _lockPromptShownThisProcess = true;
    if (lockMode === 'sensitive') {
      var lead = document.querySelector('#appLockMask .doc-lead');
      if (lead) lead.textContent = '敏感操作保护已开启：验证指纹、面容或锁屏密码后，密钥与备份等功能才可用；验证前相关功能不可用';
      if (typeof tipMsg === 'function') tipMsg('应用锁已锁定敏感功能，请先验证身份', 3600, 'warn');
    }
    if (window.MuseBridge && typeof MuseBridge.setAppLockedRuntime === 'function') { try { MuseBridge.setAppLockedRuntime(true); } catch (eL) { typeof diagSwallow === 'function' && diagSwallow('09:214', eL); } }
    if (typeof Store !== 'undefined' && typeof Store.clearCache === 'function') Store.clearCache();
    if (typeof clearGwKeysInMemoryOnLock === 'function') { try { clearGwKeysInMemoryOnLock(); } catch (eGwLock) { typeof diagSwallow === 'function' && diagSwallow('09:gwKeyLock', eGwLock); } }
    ['gwQuickChatOverlay', 'gwLogDetailModal', 'exportCfgOverlay', 'updateSheet'].forEach(function (oid) {
      var oel = document.getElementById(oid); if (oel) oel.classList.remove('open');
    });
    
    ['tabViewport', 'detailHost'].forEach(function (id0) { var el0 = document.getElementById(id0); if (el0) el0.setAttribute('inert', ''); });
    var mask = document.getElementById('appLockMask');
    if (mask) mask.classList.add('show');
    setTimeout(unlockAppLaunchMask, 160);
  }

  /* 按站点分流 */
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
  /* TOAST-FP-SETTINGS-BEGIN */
  /* P1-19 + 误报修复：设置桥回执三态。syncNativeMeta 原生在单线程
     PERSIST_EXEC 加密落盘、桥只等 3 秒，旧版超时与真失败都回 bool
     false，JS 立刻弹「后台签到可能用旧配置」。超时不 cancel 原写入：
     已开始执行则存续、随后落盘时旧提醒即误报；仍在排队被
     shutdownNow 丢弃的，靠回读不命中走重试/冷启动补检补上。
     现原生回 JSON 三态（超时=unconfirmed+versionBefore），
     JS 延迟回读版本号/代理表核对，未落重试一次，确认失败才弹，
     原因码 app_locked/timeout/write_failed 分开。 */
  function metaSyncReceiptState(res) {
    if (res === undefined || res === null) return { state: 'ok', error: '', version: null, versionBefore: null };
    if (res === true) return { state: 'ok', error: '', version: null, versionBefore: null };
    if (res === false) return { state: 'fail', error: '', version: null, versionBefore: null };
    var o = null;
    if (typeof res === 'string' && res) {
      try { o = JSON.parse(res); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:metaSyncReceiptState', e); }
    } else if (res && typeof res === 'object') o = res;
    if (!o || typeof o !== 'object') return { state: 'unconfirmed', error: '', version: null, versionBefore: null };
    var state = o.state === 'confirmed' ? 'ok'
      : o.state === 'unconfirmed' ? 'unconfirmed'
      : o.state === 'failed' ? 'fail'
      : (o.ok === true ? 'ok' : 'fail');
    return {
      state: state,
      error: o.error ? String(o.error) : '',
      version: (o.version != null && isFinite(Number(o.version))) ? Number(o.version) : null,
      versionBefore: (o.versionBefore != null && isFinite(Number(o.versionBefore))) ? Number(o.versionBefore) : null,
      landedHash: o.payloadHash ? String(o.payloadHash) : ''
    };
  }
  function metaSyncReceiptOk(res) { return metaSyncReceiptState(res).state === 'ok'; }
  /* payload 身份哈希（FNV-1a 64，与原生 metaPayloadHash 同算法）：
     版本推进只证明「有写入落盘」，哈希相等才证明「本 payload 落盘」。 */
  /* ckApiFirst 多存储层默认值统一：缺失=页面优先(false)。
     旧备份无此字段：合并已有站保留现值（缺失≠显式关闭），新建站默认
     false；新备份显式 boolean 照单全收（false 可关、true 可开）。 */
  function ckApiFirstImportValue(item, exist) {
    if (item && typeof item.ckApiFirst === 'boolean') return item.ckApiFirst;
    if (exist) return !!exist.ckApiFirst;
    return false;
  }
  function metaPayloadHash(bgMetaJson, wSnapJson) {
    var mark = typeof window !== 'undefined' && window.mirrorPerf ? mirrorPerf.begin() : null;
    var str = String(bgMetaJson || '') + '\n' + String(wSnapJson || '');
    var bytes;
    if (typeof TextEncoder === 'function') bytes = new TextEncoder().encode(str);
    else {
      var esc = unescape(encodeURIComponent(str));
      bytes = new Uint8Array(esc.length);
      for (var i = 0; i < esc.length; i++) bytes[i] = esc.charCodeAt(i) & 0xff;
    }
    // 与 Java 相同的 FNV-1a 64，用两个无符号字避免每字节分配 BigInt。
    var hi = 0xcbf29ce4, lo = 0x84222325;
    for (var j = 0; j < bytes.length; j++) {
      lo = (lo ^ bytes[j]) >>> 0;
      var p = lo * 435;
      hi = (Math.imul(hi, 435) + (lo << 8) + Math.floor(p / 4294967296)) >>> 0;
      lo = p >>> 0;
    }
    if (mark !== null) mirrorPerf.part('后台快照摘要',mark);
    return hi.toString(16).padStart(8,'0') + lo.toString(16).padStart(8,'0');
  }
  function metaVersionLanded(versionBefore, currentVersion) {
    return versionBefore != null && currentVersion != null &&
      isFinite(Number(versionBefore)) && isFinite(Number(currentVersion)) &&
      Number(currentVersion) > Number(versionBefore);
  }
  function proxyMapLanded(raw, wantJson) {
    try {
      /* 空串/空白不是空表：真空表磁盘回读恒为 "{}"，空串只来自
         解密/读盘失败（原生现回 ok:false 失败标记），默认未确认，
         绝不与 want={} 混淆判落盘。 */
      if (typeof raw === 'string' && !raw.trim()) return false;
      var got = typeof raw === 'string' ? JSON.parse(raw) : raw;
      var want = typeof wantJson === 'string' ? JSON.parse(wantJson || '{}') : wantJson;
      if (!got || typeof got !== 'object' || got.ok === false) return false;
      function canon(v) {
        if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
        if (v && typeof v === 'object') {
          return '{' + Object.keys(v).sort().map(function (k) {
            return JSON.stringify(k) + ':' + canon(v[k]);
          }).join(',') + '}';
        }
        return JSON.stringify(v);
      }
      return canon(got) === canon(want);
    } catch (eP) { typeof diagSwallow === 'function' && diagSwallow('09:proxyMapLanded', eP); return false; }
  }
  var _settingsBridgeFailAt = 0;
  function notifySettingsBridgeFail(what, reason) {
    /* 只在回读+重试确认失败后调用；10 分钟节流 + 诊断带原因码 */
    var code = reason || 'write_failed';
    if (typeof pushLocalDiag === 'function') {
      try { pushLocalDiag('settings-bridge', what, 0, what + '同步确认失败 reason=' + code + '，后台可能用旧配置', 'WARN'); } catch (eD) { typeof diagSwallow === 'function' && diagSwallow('09:notifySettingsBridgeFail:diag', eD); }
    }
    var now = Date.now();
    if (now - _settingsBridgeFailAt < 10 * 60 * 1000) return;
    _settingsBridgeFailAt = now;
    if (typeof tipMsg === 'function') {
      var why = (typeof bridgeReasonText === 'function') ? bridgeReasonText(code)
        : (code === 'app_locked' ? '应用锁锁定，请解锁后重试'
          : code === 'timeout' ? '等待保存回执超时'
          : (code === 'bridge_missing' || code === 'bridge_throw') ? '原生桥不可用'
          : code === 'commit_failed' ? '落盘提交失败'
          : code === 'encrypt_failed' ? '加密失败' : '同步失败');
      tipMsg(what + '未同步：' + why + '，后台签到可能用旧配置', 4200, 'warn');
    }
  }
  var _settingsWriteGen = {};
  /* P0-6 + 终审残留：未确认落标记（含 versionBefore，冷启动补检的
     磁盘回读依据），下次同类同步前先真回读版本/代理核对：已落盘
     清标记不弹，未落盘重试同步，确认失败才弹；分支留诊断。
     旧格式标记只有时间戳数字、无 versionBefore，归一为
     versionBefore=null，元数据回读必不命中（默认未确认，不假判）。 */
  function settingsPendingMark(what, on, receipt) {
    try {
      var all = {};
      try { all = JSON.parse(localStorage.getItem('toastFpPending') || '{}') || {}; } catch (e0) { all = {}; }
      if (on) {
        all['settings:' + what] = {
          at: Date.now(),
          versionBefore: (receipt && receipt.versionBefore != null && isFinite(Number(receipt.versionBefore)))
            ? Number(receipt.versionBefore) : null,
          payloadHash: receipt && receipt.payloadHash ? String(receipt.payloadHash) : '',
          error: receipt && receipt.error ? String(receipt.error) : ''
        };
      } else delete all['settings:' + what];
      localStorage.setItem('toastFpPending', JSON.stringify(all));
    } catch (eM) { typeof diagSwallow === 'function' && diagSwallow('09:settingsPendingMark', eM); }
  }
  function settingsPendingGet(what) {
    try {
      var all = JSON.parse(localStorage.getItem('toastFpPending') || '{}') || {};
      var v = all['settings:' + what];
      if (v && typeof v === 'object') {
        return {
          at: Number(v.at) || 0,
          versionBefore: (v.versionBefore != null && isFinite(Number(v.versionBefore)))
            ? Number(v.versionBefore) : null,
          payloadHash: v.payloadHash ? String(v.payloadHash) : '',
          error: v.error ? String(v.error) : ''
        };
      }
      if (Number(v) > 0) return { at: Number(v), versionBefore: null, error: '' };
      return null;
    } catch (eG) { return null; }
  }
  /* 通用确认流程：命中上次未确认标记先磁盘回读补检（已落清标记不弹；
     cfg.skipWriteIfPendingLanded 时跳过重写——代理磁盘表与当前 want
     精确相等才走此路；元数据版本推进只证明旧写落盘、当前 payload
     可能已更新，故仍同步当前数据）-> 写 -> 未确认/失败延迟回读核对
     -> 未落重试一次 -> 再回读 -> 确认失败才 onFinalFail。
     更新的同类写覆盖旧流程。 */
  function settingsWriteWithConfirm(cfg) {
    var what = cfg.what || '设置';
    var gen = (_settingsWriteGen[what] = (_settingsWriteGen[what] || 0) + 1);
    var pending = settingsPendingGet(what);
    if (pending) {
      var pendingLanded = false;
      try {
        pendingLanded = typeof cfg.readLanded === 'function' && !!cfg.readLanded({
          state: 'unconfirmed', error: pending.error || '',
          version: null, versionBefore: pending.versionBefore,
          payloadHash: pending.payloadHash || ''
        });
      } catch (eR0) { typeof diagSwallow === 'function' && diagSwallow('09:settingsPendingRecheck:readback', eR0); }
      if (typeof pushLocalDiag === 'function') {
        try {
          pushLocalDiag('settings-bridge', what, 0, what + '上次未确认标记补检：磁盘回读'
            + (pendingLanded ? '已落盘，清标记不弹' : '未确认落盘，重试同步'), 'WARN');
        } catch (eP) { typeof diagSwallow === 'function' && diagSwallow('09:settingsPendingRecheck', eP); }
      }
      if (pendingLanded) {
        settingsPendingMark(what, false);
        if (cfg.skipWriteIfPendingLanded) {
          var landedReceipt = { state: 'ok', error: '', version: null, versionBefore: pending.versionBefore };
          if (cfg.onLanded) cfg.onLanded(landedReceipt);
          return landedReceipt;
        }
      }
    }
    function stale() { return _settingsWriteGen[what] !== gen; }
    function attempt(isRetry) {
      var receipt;
      try { receipt = cfg.write(isRetry); }
      catch (eW) {
        typeof diagSwallow === 'function' && diagSwallow('09:settingsWrite:' + what, eW);
        receipt = { state: 'fail', error: 'bridge_throw', version: null, versionBefore: null };
      }
      if (receipt && typeof receipt.then === 'function') {
        return receipt.then(function (r) { return settle(r, isRetry); }, function () {
          return settle({state:'fail',error:'bridge_throw'}, isRetry);
        });
      }
      return settle(receipt, isRetry);
    }
    function settle(receipt, isRetry) {
      if (stale()) return receipt;
      if (receipt.state === 'ok' && cfg.verifyReceipt && !cfg.verifyReceipt(receipt)) {
        receipt = Object.assign({}, receipt, { state: 'unconfirmed', error: receipt.error || 'payload_hash_mismatch' });
      }
      if (receipt.state === 'ok') { settingsPendingMark(what, false); if (cfg.onLanded) cfg.onLanded(receipt); return receipt; }
      var reason = bridgeReceiptReasonCode(receipt);
      settingsPendingMark(what, true, receipt);
      if (typeof pushLocalDiag === 'function') {
        try { pushLocalDiag('settings-bridge', what, 0, what + '回执未确认 state=' + receipt.state + ' reason=' + reason + ' retry=' + (isRetry ? 1 : 0) + '，回读核对中', 'WARN'); } catch (eD2) { typeof diagSwallow === 'function' && diagSwallow('09:settingsWrite:diag', eD2); }
      }
      function retryOrFinal() {
        if (stale()) return;
        if (!isRetry) {
          setTimeout(function () { if (!stale()) attempt(true); }, reason === 'app_locked' ? 8000 : 1200);
        } else if (cfg.onFinalFail) cfg.onFinalFail(reason);
      }
      if (reason === 'app_locked') { retryOrFinal(); return receipt; }
      setTimeout(function () {
        if (stale()) return;
        var landed = false;
        try { landed = !!cfg.readLanded(receipt); }
        catch (eR) { typeof diagSwallow === 'function' && diagSwallow('09:settingsWrite:readback', eR); }
        if (landed) { settingsPendingMark(what, false); if (cfg.onLanded) cfg.onLanded(receipt); return; }
        retryOrFinal();
      }, 1500);
      return receipt;
    }
    return attempt(false);
  }
  function buildProxyMapJson() {
    var map = {};
    stations.forEach(function (st) {
      if (!st || !st.proxy || !st.proxy.mode || st.proxy.mode === 'system') return;
      var o1 = siteOrigin(st);
      if (o1) map[o1] = st.proxy;
      if (st.apiHost) { var o2 = originOf(st.apiHost); if (o2) map[o2] = st.proxy; }
      if (st.apiBase) { var o3 = originOf(upHttps(st.apiBase)); if (o3) map[o3] = st.proxy; }
    });
    return JSON.stringify(map);
  }
  function syncNativeProxyMap() {
    if (!window.MuseBridge || typeof MuseBridge.setProxyMap !== 'function') return;
    var _pmJson = buildProxyMapJson();
    if (window.__lastProxyMapJson === _pmJson) return; /* v4.0.67 脏检查：没变不调桥，省每次保存的 Keystore 加密 */
    window.__lastProxyMapJson = _pmJson;
    settingsWriteWithConfirm({
      what: '代理设置',
      /* 补检磁盘表与当前 want 精确相等=已落盘，跳过重写（重写只会
         再冒一次 commit/锁定失败的风险）；元数据不设此项，见上。 */
      skipWriteIfPendingLanded: true,
      write: function (isRetry) {
        if (isRetry) _pmJson = buildProxyMapJson();
        return bridgeCallReceiptEx('setProxyMap', [_pmJson]);
      },
      readLanded: function () {
        /* P0：读磁盘实际代理表，禁止内存缓存冒充落盘 */
        return typeof MuseBridge.getProxyMapDisk === 'function' &&
          proxyMapLanded(MuseBridge.getProxyMapDisk(), _pmJson);
      },
      onLanded: function () { window.__lastProxyMapJson = _pmJson; },
      onFinalFail: function (reason) {
        if (window.__lastProxyMapJson === _pmJson) window.__lastProxyMapJson = null;
        notifySettingsBridgeFail('代理设置', reason);
      }
    });
  }
  /* TOAST-FP-SETTINGS-END */

  /* 后台调度 + 桌面小组件元数据同步 */
  var _metaSyncT = null, _metaBuildSeq = 0;
  // Active fields are mirrored on the station. Clean both copies before
  // saving, otherwise syncActiveToAccount restores yesterday's flags and
  // queues another metadata build on every single pass.
  function clearExpiredBgFlags(day) {
    var mark = typeof window !== 'undefined' && window.mirrorPerf ? mirrorPerf.begin() : null;
    try { return clearExpiredBgFlagsImpl(day); }
    finally { if (mark !== null) mirrorPerf.part('跨日检查',mark); }
  }
  function clearExpiredBgFlagsImpl(day) {
    var changed = false;
    stations.forEach(function (st) {
      var list = ensureAccounts(st);
      if (bgReasonApply(st, {}, day)) changed = true;
      list.forEach(function (a) { if (bgReasonApply(a, {}, day)) changed = true; });
    });
    if (changed) flushSaveStations(true);
  }
  var _metaLastHash = '', _metaLastAt = 0;
  function asyncMetaReceipt(payload, hash) {
    return new Promise(function (resolve) {
      var id = genUniqueId('saveMeta');
      var guard = freezeAwareTimeout(function () {
        delete httpCallbacks[id];
        resolve({state:'unconfirmed', error:'timeout', payloadHash:hash});
      }, 6000);
      httpCallbacks[id] = function (raw) {
        guard.cancel();
        var receipt = metaSyncReceiptState(raw);
        receipt.payloadHash = hash;
        if (receipt.state === 'ok' && !receipt.landedHash) receipt.state = 'unconfirmed';
        resolve(receipt);
      };
      try { MuseBridge.syncNativeMetaAsync(payload.bgMetaJson, payload.wSnapJson, id); }
      catch (err) { window.__museHttpResult(id, {state:'failed',error:'bridge_throw'}); }
    });
  }
  function syncNativeMetaToAndroid(immediate) {
    if (!window.MuseBridge || typeof MuseBridge.syncNativeMeta !== 'function') return;
    var run = async function () {
      _metaSyncT = null;
      if (typeof isMotionBusy === 'function' && isMotionBusy()) {
        _metaSyncT = setTimeout(run, 280);
        return;
      }
      var seq = ++_metaBuildSeq;
      var revision = typeof _spRevision === 'number' ? _spRevision : 0;
      var packStates = null;
      if (typeof MuseBridge.spBgStatesAsync === 'function' &&
          stations.some(function (st) { return !!st.pluginId; })) {
        try { packStates = await spStatesForMeta(); }
        catch (_) { packStates = new Map(); }
        if (seq !== _metaBuildSeq) return;
        if (revision !== _spRevision) { syncNativeMetaToAndroid(false); return; }
      }
      function buildMetaPayload() {
        var mark = window.mirrorPerf ? mirrorPerf.begin() : null;
        try { return collectMetaPayload(); }
        finally { if (mark !== null) mirrorPerf.part('后台与小组件汇总', mark); }
      }
      function collectMetaPayload() {
        clearExpiredBgFlags(todayStr());
        ensureCredCacheWarm();
        var bgMeta = [];
        var privateHostOptInOrigins = [];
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
            reloginCk: isReloginCk(st), checkinDisabled: isCheckinDisabled(st), webLogin: !!st.webLogin,
            /* R4：存量误学状态查询接口不下发后台重放（success 假标
               done 漏签）；手填 custom 模板照常下发。 */
            ckApi: (st.ckApi && (st.ckApi.custom || typeof ckLearnedApiAllowed !== 'function'
              || ckLearnedApiAllowed(st.ckApi))) ? st.ckApi : null,
            loginUrl: (typeof stationLoginUrl === 'function' ? stationLoginUrl(st) : ''),
            reloginMode: (st.reloginMode === 'github' || st.reloginMode === 'linuxdo' || st.reloginMode === 'password') ? st.reloginMode : '',
            hasPw: !!st.hasPw,
            ckFramePath: (typeof normalizeCkFramePath === 'function' ? normalizeCkFramePath(st.ckFramePath) : (st.ckFramePath || null)),
            ckPage: st.ckPage || '', ckPageDefault: !!st.ckPageDefault, checkinPath: st.checkinPath || '', webUrl: st.webUrl || '',
            ckFound: (st.ckFound && st.ckFound.kind === 'page' && st.ckFound.url) ? { kind: 'page', url: String(st.ckFound.url) } : null,
            visitCk: (typeof isVisitCk === "function" ? isVisitCk(st) : !!st.visitCk),
            ckSteps: (typeof hasCkSteps === 'function' && hasCkSteps(st)) ? st.ckSteps : null,
            ckBtnSelector: st.ckBtnSelector || '', ckBtnText: st.ckBtnText || '',
            ckBtnTextSrc: st.ckBtnTextSrc || '', ckAnchorKwSrc: st.ckAnchorKwSrc || '',
            ckBtnRegion: (typeof normalizeCkRegion === 'function' ? normalizeCkRegion(st.ckBtnRegion) : (st.ckBtnRegion || null)),
            ckBtnAnchor: st.ckBtnAnchor || null,
            /* 后台与前台同口径（P0-2）：fallback visible 不算需前台；
               标准家族/generic 自动接口优先经 ckApiFirst 下发 Rust，
               后台不再页面先行与前台相反。 */
            ckNeedVisible: (typeof ckEffectiveNeedVisible === 'function' ? ckEffectiveNeedVisible(st) : !!st.ckNeedVisible),
            ckApiFirst: !!st.ckApiFirst || (typeof ckShouldAutoApiFirst === 'function' && ckShouldAutoApiFirst(st)),
            genStyle: st.genStyle || '', ckDelaySec: Number(st.ckDelaySec) || 0,
            privateHostOptIn: st.allowPrivateHost === true,
            /* CR-3：origins 必须写进 bgMeta 每站（Java metaOptInContainsOrigin
               读 st.privateHostOptInOrigins），只写 widget 快照永不生效 */
            privateHostOptInOrigins: st.allowPrivateHost === true
              ? [siteOrigin(st), st.apiHost ? originOf(st.apiHost) : '', effApiBase(st) ? originOf(effApiBase(st)) : '']
                  .filter(function (o, i, arr) { return o && arr.indexOf(o) === i; })
              : [],
            sub2NoRefresh: (typeof sub2NoRefreshSkip === 'function' ? sub2NoRefreshSkip(st) : !!st.sub2NoRefresh),
            sub2NoRefreshAt: Number(st.sub2NoRefreshAt) || 0,
            srvClockOffsetMs: stationClockOffsetMs(st),
            tzOffsetMin: (typeof stationExplicitTzOffsetMin === 'function' ? stationExplicitTzOffsetMin(st) : null),
            ckWindowStart: (typeof st.ckWindowStart === 'string' && /^\d{2}:\d{2}$/.test(st.ckWindowStart)) ? st.ckWindowStart : '',
            ckWindowEnd: (typeof st.ckWindowEnd === 'string' && /^\d{2}:\d{2}$/.test(st.ckWindowEnd)) ? st.ckWindowEnd : '',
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
                /* W39：需人工重登的账号后台不空转，原生据此跳过（严格按本账号取，不继承主号） */
                ckReloginUnconfirmedAt: Number(a.ckReloginUnconfirmedAt) || 0,
                reloginBlock: a.reloginBlock || '',
                reloginBlockAt: Number(a.reloginBlockAt) || 0,
                reloginBlockCooling: !!(a.reloginBlock && typeof reloginBlockedNow === 'function'
                  && reloginBlockedNow(Object.assign({}, st, a), false)),
                reloginMode: (a.reloginMode === 'github' || a.reloginMode === 'linuxdo' || a.reloginMode === 'password') ? a.reloginMode : '',
                hasPw: !!a.hasPw,
                /* 有保存的自动登录方式（存密码/GitHub/L站）时，过期账号后台
                   必须能自动重登，不被 manual 标记整段跳过；封禁/串号仍挡。 */
                bgEligible: !((a.reloginBlock === 'banned' || a.reloginBlock === 'cross-account')
                  || (!(a.hasPw || a.reloginMode === 'github' || a.reloginMode === 'linuxdo' || a.reloginMode === 'password')
                    && (a.manualReloginRequired
                      || (a.reloginBlock && (a.reloginBlock === 'manual'
                        || (typeof reloginBlockedNow === 'function' && reloginBlockedNow(Object.assign({}, st, a), false))))))),
                bgSkipReason: a.manualReloginRequired ? 'manual_relogin_required'
                  : (a.reloginBlock ? 'relogin_block' : ''),
                manualReloginRequired: !!a.manualReloginRequired,
                credGen: Number(a.credGen) || 0,
                quarantineAction: a.quarantineAction || '',
                manual: !!(a.manual || st.manual),
                connState: cState,
                checkin: (aBannedBg || isCheckinDisabled(st, a)) ? 'none' : (a.checkin || 'pending'),
                checkinDay: a.checkinDay || '',
                ckSubmittedAt: (typeof ckSubmitGuardTs === 'function' ? ckSubmitGuardTs(Object.assign({}, st, { _acctKey: acctKeyOf(st, a), _credKey: credKeyOf(st, a) })) : 0),
                srvClockOffsetMs: stationClockOffsetMs(a && a._srvMs ? a : st),
                balance: bal
              };
            })
          };
          if (st.allowPrivateHost === true) {
            [siteOrigin(st), st.apiHost ? originOf(st.apiHost) : '', effApiBase(st) ? originOf(effApiBase(st)) : ''].forEach(function (o) {
              if (o && privateHostOptInOrigins.indexOf(o) < 0) privateHostOptInOrigins.push(o);
            });
          }
          /* Phase2 TierA：站型包 plugin 字段进 bgMeta（未签名降级 bg 关） */
          if (st.pluginId && typeof spBgMetaForStation === 'function') {
            try { stMeta.plugin = spBgMetaForStation(st, null, packStates).plugin; } catch (eSpBg) { typeof diagSwallow === 'function' && diagSwallow('09:spBgMeta', eSpBg); }
          }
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
          /* W05：只传用户显式开启「允许内网地址」的 origin，原生据 DB+此标志放行 */
          privateHostOptInOrigins: privateHostOptInOrigins,
          items: wItems
        };
        return { bgMetaJson: JSON.stringify(bgMeta), wSnapJson: JSON.stringify(wSnap) };
      }
      try {
        var _payload = buildMetaPayload();
        /* 全局流畅 P0:payload 未变不穿桥不同步等回执 */
        var _ph = (typeof metaPayloadHash === 'function') ? metaPayloadHash(_payload.bgMetaJson, _payload.wSnapJson) : '';
        if (_ph && _ph === _metaLastHash) return;
        _metaLastAt = Date.now();
        // A 已保存、B 在途时再次切回 A 也必须入队，避免 B 最后覆盖 A。
        _metaLastHash = '';
        settingsWriteWithConfirm({
          what: '后台元数据',
          write: function (isRetry) {
            /* 重试重建快照：退避期间站点状态变化带进重试，不复用旧快照 */
            if (isRetry) {
              if (packStates && revision !== _spRevision) {
                syncNativeMetaToAndroid(false);
                return {state:'unconfirmed',error:'registry_changed'};
              }
              _payload = buildMetaPayload();
              _ph = metaPayloadHash(_payload.bgMetaJson, _payload.wSnapJson);
            }
            if (typeof MuseBridge.syncNativeMetaAsync === 'function') return asyncMetaReceipt(_payload, _ph);
            var receipt = metaSyncReceiptState(MuseBridge.syncNativeMeta(_payload.bgMetaJson, _payload.wSnapJson));
            receipt.payloadHash = _ph;
            return receipt;
          },
          verifyReceipt: function (receipt) {
            return !receipt.landedHash || receipt.landedHash === receipt.payloadHash;
          },
          readLanded: function (receipt) {
            if (typeof MuseBridge.getNativeMetaSyncState !== 'function') return false;
            var st = metaSyncReceiptState(MuseBridge.getNativeMetaSyncState());
            if (st.state !== 'ok') return false;
            /* 哈希相等=本 payload 落盘；旧原生无哈希才回落版本推进 */
            if (receipt.payloadHash && st.landedHash) return st.landedHash === receipt.payloadHash;
            return metaVersionLanded(receipt.versionBefore, st.version);
          },
          onLanded: function () { _metaLastHash = _ph; },
          onFinalFail: function (reason) { notifySettingsBridgeFail('后台元数据', reason); }
        });
      } catch (e) {
        if (typeof pushLocalDiag === 'function') pushLocalDiag('bg-meta', '后台元数据', 0, '后台元数据同步失败: ' + String(e), 'WARN');
      }
    };
    /* 全局流畅:meta 同步最小间隔1.5s合并(尾随重建最新快照),
       immediate 也不再逐完成事件同步等原生回执堵 JS 线程 */
    var _metaWait = 1500 - (Date.now() - _metaLastAt);
    if (immediate && _metaWait <= 0) {
      if (_metaSyncT) clearTimeout(_metaSyncT);
      run();
    } else if (!_metaSyncT) {
      _metaSyncT = setTimeout(run, Math.max(450, _metaWait));
    }
  }
  function resolveBgRecordBizDay(vst, up, rawDay, eventTs) {
    var hasRaw = (typeof rawDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawDay));
    var ts = Number(eventTs || (up && (up.checkinAt || up.at))) || 0, stOff = stationClockOffsetMs(vst);
    if (ts > 0 && typeof stationExplicitTzOffsetMin === 'function' && stationExplicitTzOffsetMin(vst) !== null) {
      return stationDayAt(vst, ts);
    }
    var upOff = (up && up.srvClockOffsetMs != null && isFinite(Number(up.srvClockOffsetMs))) ? Number(up.srvClockOffsetMs) : null;
    var hasStClock = !!(vst && vst._srvMs && vst._srvRecvMs), effOff = hasStClock ? stOff : (upOff != null ? upOff : 0);
    if (ts > 0 && (hasStClock || upOff != null)) return stationDayAt(vst, ts, effOff);
    if (hasRaw) return rawDay; if (ts > 0) return fmtLocalDate(new Date(ts));
    return typeof stationTodayStr === 'function' ? stationTodayStr(vst) : todayStr();
  }
  /* W16/W39/W57：后台回写原因码消费。代次守卫（旧代次不盖新状态）、
     跨日自动清旧原因码、manualReloginRequired 显式 false 清除、
     checkinDone 清原因码含 At。返回是否变更。 */
  function bgReasonApply(acct, up, today) {
    if (!acct) return false;
    up = up || {};
    var changed = false;
    var gen = Number(up.gen != null ? up.gen : (up.generation != null ? up.generation : up.bgGen)) || 0;
    if (gen && Number(acct.bgGenApplied) > gen) return false;
    if (acct.bgReasonDay && today && acct.bgReasonDay !== today && acct.bgReasonCode) {
      delete acct.bgReasonCode; delete acct.bgReasonText; delete acct.bgReasonAt; delete acct.bgReasonDay;
      delete acct.bgCkSkipReason; delete acct.bgCkSkipText; delete acct.bgCkSkipAt;
      delete acct.pageModePending; delete acct.pageModePendingAt;
      delete acct.checkinConfirmPending; delete acct.checkinConfirmPendingAt;
      changed = true;
    }
    // 独立按各自时间戳跨日清理 pageModePending / checkinConfirmPending（避免无 bgReasonCode 时永久残留）
    var _dayOfMs = function (ms) {
      var n = Number(ms);
      if (!n || !isFinite(n)) return '';
      if (typeof fmtLocalDate === 'function') return fmtLocalDate(new Date(n));
      var dt = new Date(n);
      var mm = dt.getMonth() + 1, dd = dt.getDate();
      return dt.getFullYear() + '-' + (mm < 10 ? '0' : '') + mm + '-' + (dd < 10 ? '0' : '') + dd;
    };
    if (today && acct.pageModePending && acct.pageModePendingAt && _dayOfMs(acct.pageModePendingAt) !== today) {
      delete acct.pageModePending; delete acct.pageModePendingAt;
      changed = true;
    }
    if (today && acct.checkinConfirmPending && acct.checkinConfirmPendingAt && _dayOfMs(acct.checkinConfirmPendingAt) !== today) {
      delete acct.checkinConfirmPending; delete acct.checkinConfirmPendingAt;
      changed = true;
    }
    var code = up.reasonCode || up.ckSkipReason || '';
    /* P1-15：ckEligible=false 的原因必须回传前台展示，不被触发条件吞掉；
       无原因码时按 ckEligibleReason/默认合成 */
    if (!code && up.ckEligible === false) {
      code = String(up.ckEligibleReason || 'ck_ineligible');
      if (!up.reasonText && !up.ckSkipText) {
        up = Object.assign({}, up, { reasonText: code === 'no_login' ? '后台未签：未登录，不可签' : '后台未签：该账号不可签（' + code + '）' });
      }
    }
    if (code) {
      acct.bgReasonCode = String(code);
      acct.bgReasonText = String(up.reasonText || up.ckSkipText || '');
      acct.bgReasonAt = Number(up.at) || Date.now();
      acct.bgReasonDay = today || acct.bgReasonDay || '';
      changed = true;
    }
    if (up.manualReloginRequired === true) {
      if (!acct.manualReloginRequired) changed = true;
      acct.manualReloginRequired = true;
      acct.manualReloginRequiredAt = Number(up.at) || Date.now();
    } else if (up.manualReloginRequired === false && acct.manualReloginRequired) {
      delete acct.manualReloginRequired;
      delete acct.manualReloginRequiredAt;
      changed = true;
    }
    if (up.expiredAt) { acct.expiredAt = Number(up.expiredAt) || up.expiredAt; changed = true; }
    if (up.checkinDone && (acct.bgReasonCode || acct.bgCkSkipReason)) {
      delete acct.bgReasonCode; delete acct.bgReasonText; delete acct.bgReasonAt; delete acct.bgReasonDay;
      delete acct.bgCkSkipReason; delete acct.bgCkSkipText; delete acct.bgCkSkipAt;
      changed = true;
    }
    /* CR-4c：签到已完成实证登录可用，清需人工重登标志 */
    if (up.checkinDone && acct.manualReloginRequired) {
      delete acct.manualReloginRequired; delete acct.manualReloginRequiredAt;
      changed = true;
    }
    /* INT-5：pageModePending/checkinConfirmPending/serverDateUntrusted/
       identityQuarantine 摘要/credGen 消费。pending 只标待处理不标 done；
       identityQuarantine 显式 null = 已处置/已清除，摘要与 action 一并清。 */
    if (up.pageModePending === true) { acct.pageModePending = true; acct.pageModePendingAt = Number(up.at) || Date.now(); changed = true; }
    else if (up.pageModePending === false && acct.pageModePending) { delete acct.pageModePending; delete acct.pageModePendingAt; changed = true; }
    if (up.checkinConfirmPending === true) { acct.checkinConfirmPending = true; acct.checkinConfirmPendingAt = Number(up.at) || Date.now(); changed = true; }
    else if (up.checkinConfirmPending === false && acct.checkinConfirmPending) { delete acct.checkinConfirmPending; delete acct.checkinConfirmPendingAt; changed = true; }
    if (up.serverDateUntrusted) { acct.serverDateUntrusted = String(up.serverDateUntrusted); changed = true; }
    if (Object.prototype.hasOwnProperty.call(up, 'identityQuarantine')) {
      if (up.identityQuarantine && typeof up.identityQuarantine === 'object') {
        var q = up.identityQuarantine;
        acct.identityQuarantineSummary = {
          present: q.present !== false, family: q.family || '', atMs: Number(q.atMs) || 0,
          reason: q.reason || 'identity_mismatch',
          hasAccessToken: !!q.hasAccessToken, hasRefreshToken: !!q.hasRefreshToken, hasSid: !!q.hasSid
        };
        changed = true;
      } else if (acct.identityQuarantineSummary || acct.quarantineAction) {
        delete acct.identityQuarantineSummary;
        delete acct.quarantineAction;
        changed = true;
      }
    }
    if (Number(up.credGen) > (Number(acct.credGen) || 0)) { acct.credGen = Number(up.credGen); changed = true; }
    if (up.checkinDone && (acct.pageModePending || acct.checkinConfirmPending)) {
      delete acct.pageModePending; delete acct.pageModePendingAt;
      delete acct.checkinConfirmPending; delete acct.checkinConfirmPendingAt;
      changed = true;
    }
    if (gen && gen > (Number(acct.bgGenApplied) || 0)) { acct.bgGenApplied = gen; changed = true; }
    return changed;
  }
  function consumeNativeBgUpdates() {
    if (!window.MuseBridge) return;
    if (typeof Store !== 'undefined' && typeof Store.clearCache === 'function') Store.clearCache();
    if (typeof invalidateAcctLsSyncCache === 'function') invalidateAcctLsSyncCache();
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
        var preStationsSnap = null; try { preStationsSnap = JSON.stringify(stations); } catch (eSnap) { typeof diagSwallow === 'function' && diagSwallow('09:514', eSnap); }
        var stationChanged = false, recordStates = [], unmatchedCount = 0, anyFailedRecord = false;
        arr.forEach(function (up) {
          if (!up || !up.stId) return;
          var upAt = Number(up.at) || 0, st = byId(up.stId); if (!st) { unmatchedCount++; return; }
          var acct = acctByIdExact(st, up.acctId || 'default');
          if (!acct) { recordStates.push({ stId: up.stId, acctId: up.acctId || 'default', at: upAt, needsStation: false, ledgerOk: true, credOk: true }); return; }
          /* CR-4a：旧代次整条拒绝（余额/签到/进账/原因码都不盖新状态），
             仍 ack 掉避免反复投递 */
          var _upGen0 = Number(up.gen != null ? up.gen : (up.generation != null ? up.generation : up.bgGen)) || 0;
          if (_upGen0 && Number(acct.bgGenApplied) > _upGen0) {
            recordStates.push({ stId: up.stId, acctId: up.acctId || 'default', at: upAt, needsStation: false, ledgerOk: true, credOk: true });
            return;
          }
          /* Phase2 bgVerdict 策略门 + 失效信号回传健康遥测 */
          if (typeof spBgVerdictPolicy === 'function' && (up.plugin || up.spInvalidated)) {
            var _spPol = spBgVerdictPolicy(up);
            if (_spPol.invalidate && typeof spNotePackOutcome === 'function') {
              spNotePackOutcome(st, _spPol.packId || st.pluginId, 'absent', { type: 'bg-invalidated' });
            }
            if (!_spPol.accept && (up.checkinDone || up.outcome === 'done' ||
                up.outcome === 'already' || up.outcome === 'checked-in')) {
              /* 剥 done/already/checked-in：降级/未开后台包自报已签不落戳 */
              up = Object.assign({}, up, { checkinDone: false, outcome: 'manual' });
            }
          }
          var vst = makeAcctRunner(st, acct), curLiveAt = (vst.live && Number(vst.live.updatedAt)) || 0, upBalAt = Number(up.balAt || (up.balFresh === true ? up.at : 0)) || 0;
          var isFreshBg = !upAt || upAt >= curLiveAt, recNeedsStation = false, recLedgerOk = true, recCredOk = true;
          if (up.balance != null && isFinite(up.balance) && up.balFresh === true && (!upBalAt || upBalAt >= curLiveAt)) {
            if (!vst.live) vst.live = { balance: up.balance, totalCost: null, requests: null, todayCost: null, sess: null };
            else { var prevLiveDay = vst.live.updatedAt ? fmtLocalDate(new Date(Number(vst.live.updatedAt))) : '', newLiveDay = fmtLocalDate(new Date(upBalAt || Date.now())); if (prevLiveDay && prevLiveDay !== newLiveDay) { vst.live.todayCost = null; vst.live.todayCostDay = null; } vst.live.balance = up.balance; }
            applyBalanceDeltaCheckinRecognition(vst, up.balance, { skipCheckinMark: true });
            vst.live.updatedAt = upBalAt || Date.now(); if (!up.expired && !up.netError) syncAcctLoginState(vst, 'valid', { at: upBalAt || Date.now(), via: '后台同步', text: '后台同步有效' }); recNeedsStation = true;
          }
          var _upGen = Number(up.gen != null ? up.gen : (up.generation != null ? up.generation : up.bgGen)) || 0;
          var _bgStale = !!(_upGen && Number(vst.bgGenApplied) > _upGen);
          var _stTodayBg = (typeof stationTodayStr === 'function') ? stationTodayStr(vst) : todayStr();
          if (!_bgStale && up.banned) {
            vst.banned = true;
            if (up.banReason) vst.banReason = String(up.banReason);
            vst.state = 'banned';
            recNeedsStation = true;
          }
          if (!_bgStale && bgReasonApply(vst, up, _stTodayBg)) recNeedsStation = true;
          if ((up.ckSkipReason || up.ckEligible === false) && !_bgStale) {
            if (!up.ckSkipReason) {
              up = Object.assign({}, up, {
                ckSkipReason: String(up.ckEligibleReason || up.reasonCode || 'ck_ineligible'),
                ckSkipText: up.ckSkipText || up.reasonText || '后台未签：该账号不可签'
              });
            }
            vst.bgCkSkipReason = String(up.ckSkipReason);
            vst.bgCkSkipText = String(up.ckSkipText || '');
            vst.bgCkSkipAt = upAt || Date.now();
            recNeedsStation = true;
            try { pushLocalDiag('bg-ck-gate', acctDisplayName(st, acct), 0, '[' + up.ckSkipReason + '] ' + (up.ckSkipText || '后台签到已跳过'), 'INFO'); } catch (eBgSk) { typeof diagSwallow === 'function' && diagSwallow('09:537', eBgSk); }
          } else if (up.checkinDone) {
            delete vst.bgCkSkipReason;
            delete vst.bgCkSkipText;
            delete vst.bgCkSkipAt;
          }
          if (up.checkinMethod) {
            vst.lastCkMethod = String(up.checkinMethod);
            recNeedsStation = true;
          }
          var resolvedCkDay = null;
          if (up.siteDisabledToday && !isCheckinDisabled(st, acct) && typeof markSiteCheckinDisabledBySite === 'function') {
            var rawOffDay = (typeof up.siteDisabledDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(up.siteDisabledDay)) ? up.siteDisabledDay : '';
            var resolvedOffDay = resolveBgRecordBizDay(vst, up, rawOffDay, Number(up.at) || 0);
            if (markSiteCheckinDisabledBySite(vst, up.siteDisabledReason || '后台检测到站方关闭签到', resolvedOffDay)) recNeedsStation = true;
          } else if ((up.siteEnabled || up.checkinDone) && typeof clearSiteCheckinDisabledBySite === 'function') {
            if (clearSiteCheckinDisabledBySite(vst)) recNeedsStation = true;
          }
          if (up.checkinDone && !isCheckinDisabled(st, acct)) {
            var rawCkDay = (typeof up.checkinDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(up.checkinDay)) ? up.checkinDay : '';
            resolvedCkDay = resolveBgRecordBizDay(vst, up, rawCkDay, Number(up.checkinAt || up.at) || 0);
            if (!vst.checkinDay || resolvedCkDay >= vst.checkinDay) {
              if (typeof markCheckinDone === 'function' && resolvedCkDay === _stTodayBg) {
                markCheckinDone(vst);
              } else {
                vst.checkin = 'done';
                vst.checkinDay = resolvedCkDay;
                if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(vst);
              }
              recNeedsStation = true;
            }
          }
          if (Array.isArray(up.deltaLedger) && up.deltaLedger.length) {
            up.deltaLedger.forEach(function (dl) {
              if (!dl) return;
              var dlIsPts = !(dl.usd > 0.0001) && (dl.points > 0.0001);
              var dlAmt = (dl.nativeAmt > 0.0001) ? dl.nativeAmt
                : ((dl.usd > 0.0001) ? dl.usd : (dlIsPts ? dl.points : ((dl.cny > 0.0001) ? dl.cny : 0)));
              if (dlAmt > 0.0001) {
                var dlDay = dl.day || up.checkinDay || '';
                if (dl.at) dlDay = resolveBgRecordBizDay(vst, up, dlDay, dl.at);
                else if (resolvedCkDay && (!dl.day || dl.day === up.checkinDay)) dlDay = resolvedCkDay;
                if (!recordCkIncome(vst, dlAmt, 'bg', dlDay, dlIsPts ? { forcePoints: true } : undefined)) recLedgerOk = false; else anyUiChanged = true;
              }
            });
          } else {
            var bgIsPts = !(up.deltaUsd > 0.0001) && (up.deltaPoints > 0.0001);
            var bgAmt = (up.deltaNative > 0.0001) ? up.deltaNative
              : ((up.deltaUsd > 0.0001) ? up.deltaUsd : (bgIsPts ? up.deltaPoints : ((up.deltaCny > 0.0001) ? up.deltaCny : 0)));
            if (bgAmt > 0.0001) {
              var dDay = resolvedCkDay || resolveBgRecordBizDay(vst, up, up.deltaDay || up.checkinDay || '', up.checkinAt || up.at);
              if (!recordCkIncome(vst, bgAmt, 'bg', dDay, bgIsPts ? { forcePoints: true } : undefined)) recLedgerOk = false; else anyUiChanged = true;
            }
          }
          if (isFreshBg && !_bgStale) {
            var _bgExpCurCred = getCred(vst) || {};
            var _fgNewerSession = Number(_bgExpCurCred.sessionAt || 0) > upAt && upAt > 0;
            if (up.manualReloginRequired && !_fgNewerSession) {
              vst.reloginBlock = 'cross-account';
              vst.reloginBlockAt = upAt || Date.now();
              vst.reloginBlockDay = todayStr();
              vst.reloginBlockText = '后台续期多次身份不符，已停止重试，请手动重新登录';
              syncAcctLoginState(vst, 'expired', { at: upAt || Date.now(), text: '后台续期身份不符 · 请手动重登' });
              recNeedsStation = true;
            } else if (up.expired && !up.wafBlocked && !_fgNewerSession) { syncAcctLoginState(vst, 'expired', { at: upAt || Date.now(), text: '后台同步发现登录失效' }); recNeedsStation = true; }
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
        if (stationChanged) { stationPersistedOk = saveStations('now'); if (!stationPersistedOk && preStationsSnap) { try { var restored = JSON.parse(preStationsSnap); if (Array.isArray(restored)) stations = restored; } catch (eRest) { typeof diagSwallow === 'function' && diagSwallow('09:593', eRest); } } else if (stationPersistedOk) anyUiChanged = true; }
        var ackKeys = [], ackMaxAt = 0;
        recordStates.forEach(function (rs) { if ((!rs.needsStation || stationPersistedOk) && rs.ledgerOk && rs.credOk) { ackKeys.push({ stId: rs.stId, acctId: rs.acctId, at: rs.at }); if (rs.at > ackMaxAt) ackMaxAt = rs.at; } else anyFailedRecord = true; });
        if (usePeekAck && ackKeys.length) { try { if (typeof MuseBridge.ackBgUpdatesSelective === 'function') MuseBridge.ackBgUpdatesSelective(JSON.stringify(ackKeys)); else if (!anyFailedRecord && unmatchedCount === 0 && ackMaxAt > 0) MuseBridge.ackBgUpdates(ackMaxAt); } catch (eAck) { typeof diagSwallow === 'function' && diagSwallow('09:596', eAck); } }
        if (!hasMore || !ackKeys.length || anyFailedRecord || !stationPersistedOk) break;
      }
      if (anyUiChanged) refreshUiSync();
      if (pendingRemain > 0 && typeof tipMsg === 'function') tipMsg('仍有 ' + pendingRemain + ' 条后台记录待落盘同步');
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:601', e); }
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
    } catch (e) { tipMsg('通知权限请求失败，请到系统设置开启'); }
  }
  function triggerNativeBgTestNow() {
    if (!window.MuseBridge || typeof MuseBridge.runBgCheckinNow !== 'function') {
      tipMsg('需安装云编译完整原生 APK 执行原生后台任务');
      return;
    }
    syncNativeMetaToAndroid(true);
    try { MuseBridge.runBgCheckinNow(); } catch (e) { tipMsg('后台任务派发失败'); return; }
    doHaptic('medium');
    tipMsg('已派发后台同步与签到 · 稍后见通知与小组件');
  }
  function saveBgSyncForm() {
    var prevCfg = Object.assign({}, bgSchedCfg);
    var nextCfg = Object.assign({}, bgSchedCfg);
    nextCfg.bgCheckin = !!document.getElementById('bgOptCheckin').checked;
    /* 只改时间/通知等不置 explicit：仅后台签到开关本身变化才算
       用户明确表态；未变化保留 explicit/legacy 原状。 */
    if (nextCfg.bgCheckin !== prevCfg.bgCheckin) {
      nextCfg.bgCheckinExplicit = true;
      nextCfg.bgCheckinLegacy = false;
    }
    nextCfg.bgRefresh = !!document.getElementById('bgOptRefresh').checked;
    nextCfg.notify = !!document.getElementById('bgOptNotify').checked;
    var tm = document.getElementById('bgOptTime').value || '08:30';
    if (/^\d{2}:\d{2}$/.test(tm)) nextCfg.time = tm;
    var lb = parseFloat(document.getElementById('bgOptLowBal').value || '0');
    nextCfg.lowBalanceThreshold = (isFinite(lb) && lb > 0) ? lb : 0;
    var hasBridge = !!(window.MuseBridge && typeof MuseBridge.setBgSchedule === 'function');
    var nativeBgSaved = true;
    if (hasBridge) {
      try {
        var bgRes = MuseBridge.setBgSchedule(JSON.stringify(nextCfg));
        if (bgRes === false) nativeBgSaved = false;
      } catch (e2) { nativeBgSaved = false; }
    }
    if (!nativeBgSaved) {
      bgSchedCfg = prevCfg;
      try { localStorage.setItem('relayBgSched', JSON.stringify(prevCfg)); } catch (eRb) { typeof diagSwallow === 'function' && diagSwallow('09:667', eRb); }
      syncToolsBodyInPlace();
      doHaptic('warn');
      tipMsg('原生后台设置落盘被拦截，已回滚（请确认已解锁应用锁后重试）', 3200, 'warn');
      return;
    }
    bgSchedCfg = nextCfg;
    try { localStorage.setItem('relayBgSched', JSON.stringify(bgSchedCfg)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:674', e); }
    syncNativeMetaToAndroid(true);
    if (hasBridge && bgSchedCfg.notify && typeof MuseBridge.hasNotificationPermission === 'function' && !MuseBridge.hasNotificationPermission()) {
      try { MuseBridge.requestNotificationPermission(); } catch (e3) { typeof diagSwallow === 'function' && diagSwallow('09:677', e3); }
    }
    /* 精确闹钟未授权时明示可能延迟，并给系统设置入口 */
    if (hasBridge && bgSchedCfg.bgCheckin && typeof MuseBridge.getExactAlarmStatus === 'function') {
      try {
        var ea = MuseBridge.getExactAlarmStatus();
        if (ea === false || ea === 'denied') {
          tipMsg('后台签到已保存 · 精确闹钟未授权，系统可能延迟执行', 4200, 'warn');
          if (typeof MuseBridge.requestExactAlarmPermission === 'function') {
            try { MuseBridge.requestExactAlarmPermission(); } catch (eEa) { typeof diagSwallow === 'function' && diagSwallow('09:686', eEa); }
          }
          closeBgSyncSheet(); syncToolsBodyInPlace(); return;
        }
      } catch (eEa2) { typeof diagSwallow === 'function' && diagSwallow('09:690', eEa2); }
    }
    closeBgSyncSheet();
    syncToolsBodyInPlace();
    doHaptic('success');
    tipMsg(hasBridge ? '已保存后台定时与小组件设置' : '已保存到本地（无原生桥，后台定时未生效）');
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
    lastFailAt: 0,
    failStreak: 0,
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
      if (isFinite(Number(_uc.lastFailAt)) && Number(_uc.lastFailAt) > 0) appUpdateCfg.lastFailAt = Number(_uc.lastFailAt);
      if (isFinite(Number(_uc.failStreak)) && Number(_uc.failStreak) > 0) appUpdateCfg.failStreak = Math.min(9, Number(_uc.failStreak));
    }
  } catch (eUpdCfg) { typeof diagSwallow === 'function' && diagSwallow('09:725', eUpdCfg); }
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
    try { localStorage.setItem(UPDATE_CFG_LS, JSON.stringify(appUpdateCfg)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:743', e); }
  }
  /* DevTools深测修复：更新检查负缓存——全通道失败后自动检查退避
     30min→2h→6h 封顶（恢复后最迟 6h 内自动重试，online 事件立即清零）；
     手动检查永不抑制。静默检查另减镜像池（见 checkAppUpdateNow）。 */
  var _UPD_FAIL_BACKOFF_CAP_MS = 6 * 3600 * 1000;
  function _updFailBackoffLeft() {
    var at = Number(appUpdateCfg.lastFailAt) || 0;
    if (!at) return 0;
    var streak = Math.max(1, Number(appUpdateCfg.failStreak) || 1);
    var wait = Math.min(_UPD_FAIL_BACKOFF_CAP_MS, 30 * 60 * 1000 * Math.pow(4, streak - 1));
    return Math.max(0, at + wait - Date.now());
  }
  function _updNoteCheckFail() {
    appUpdateCfg.lastFailAt = Date.now();
    appUpdateCfg.failStreak = Math.min(9, (Number(appUpdateCfg.failStreak) || 0) + 1);
    saveAppUpdateCfg();
  }
  function _updNoteCheckOk() {
    if (appUpdateCfg.lastFailAt || appUpdateCfg.failStreak) {
      appUpdateCfg.lastFailAt = 0;
      appUpdateCfg.failStreak = 0;
      saveAppUpdateCfg();
    }
  }
  window.addEventListener('online', function () { _updNoteCheckOk(); });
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
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:784', e); }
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
  function openUpdateSheet(isPriorityPrompt, skipAutoCheck) {
    updatePromptMode = !!isPriorityPrompt;
    refreshCachedApkInfo();
    var mEl = document.getElementById('updMirrorInput'); if (mEl) mEl.value = appUpdateCfg.mirror || '';
    var aEl = document.getElementById('updAutoCheck'); if (aEl) aEl.checked = appUpdateCfg.autoCheck !== false;
    if (!isPriorityPrompt) setUpdStatusNote('', '');
    renderUpdateSheetState();
    openSheet2('update');
    if (!isPriorityPrompt && !skipAutoCheck && appUpdateCfg.repo && !appUpdateState.latestTag && !appUpdateState.checking && !appUpdateState.downloading) {
      checkAppUpdateNow(true);
    }
  }
  /* 右上角版本号胶囊 = 检查更新入口（底部版本卡已取消）：开更新页并真检测，
     已有 latestTag 时也重新检测，不只开页看旧结果；检测中/下载中不重复发。 */
  function onToolsVerPillTap() {
    openUpdateSheet(false, true);
    if (!appUpdateState.checking && !appUpdateState.downloading && (appUpdateCfg.repo || DEFAULT_UPDATE_REPO)) {
      checkAppUpdateNow(false);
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
    if (silent && _updFailBackoffLeft() > 0) return; /* 负缓存退避中，手动检查不受限 */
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
      if (silent && mirrorPool.length > 3) {
        /* 静默检查减镜像：配置镜像+首个兜底+直连，无网时 11 请求降至至多 6 */
        var _updReducedPool = [mirrorPool[0], mirrorPool[1], ''];
        mirrorPool = _updReducedPool.filter(function (m, i) { return _updReducedPool.indexOf(m) === i; });
      }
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
        } catch (eJsd) { typeof diagSwallow === 'function' && diagSwallow('09:1035', eJsd); }

        /* 通道 3（gh-proxy 白名单 100% 放行的 raw.githubusercontent.com）：拉取仓库 web/package.json */
        if (!fbTag) {
          var rawPkgUrls = [
            'https://raw.githubusercontent.com/' + repo + '/main/web/package.json',
            'https://raw.githubusercontent.com/' + repo + '/master/web/package.json'
          ];
          var rawMainDead = false;
          for (var rpi = 0; rpi < rawPkgUrls.length && !fbTag; rpi++) {
            if (rpi > 0 && rawMainDead) break; /* main 全镜像网络层失败=无网，master 同样必死不连打 */
            var _rawAnyHttp = false;
            for (var rmi = 0; rmi < mirrorPool.length && !fbTag; rmi++) {
              try {
                var rpRes = await bridgeFetch(applyUpdateMirror(rawPkgUrls[rpi], mirrorPool[rmi]), {
                  method: 'GET',
                  headers: { 'Accept': 'application/json', 'User-Agent': updUa },
                  timeoutMs: 6500
                });
                if (rpRes && rpRes.status) _rawAnyHttp = true;
                var rpJ = (rpRes && rpRes.ok) ? parseJsonSafe(rpRes.text) : null;
                if (rpJ && typeof rpJ.version === 'string' && parseSemverParts(rpJ.version)) {
                  fbTag = /^v/i.test(rpJ.version.trim()) ? rpJ.version.trim() : ('v' + rpJ.version.trim());
                  break;
                }
              } catch (eRp) { typeof diagSwallow === 'function' && diagSwallow('09:1056', eRp); }
            }
            if (rpi === 0 && !_rawAnyHttp) rawMainDead = true;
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
          } catch (eWebRel) { typeof diagSwallow === 'function' && diagSwallow('09:1075', eWebRel); }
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
              } catch (eSha) { typeof diagSwallow === 'function' && diagSwallow('09:1103', eSha); }
            }
          }
          j = {
            tag_name: fbTag,
            name: fbTag,
            body: fbSha ? ('SHA-256: ' + fbSha) : '',
            html_url: 'https://github.com/' + repo + '/releases/tag/' + encodeURIComponent(fbTag),
            /* P1: 兜底通道只有拿到 .sha256 才合成资产（证明包存在），否则视为空 Release 不弹 */
            assets: fbSha ? [{ name: fbApkName, browser_download_url: fbApkUrl, size: 0 }] : []
          };
        }
      }
      if (!j || !j.tag_name) {
        _updNoteCheckFail();
        var msg = (res && res.status === 404)
          ? '未找到公开 Release（请确认仓库为 Public 且已发布 Release）'
          : ('检查更新失败' + (res && res.status ? (' · HTTP ' + res.status) : ' · 请检查网络'));
        if (!silent) setUpdStatusNote(msg, 'warn');
        return;
      }
      _updNoteCheckOk();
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
        } catch (eShaA) { typeof diagSwallow === 'function' && diagSwallow('09:1156', eShaA); }
      }
      appUpdateState.latestTag = tag;
      appUpdateState.releaseName = String(j.name || tag);
      appUpdateState.releaseNotes = String(j.body || '').trim().slice(0, 2000);
      appUpdateState.releaseHtmlUrl = String(j.html_url || '');
      appUpdateState.apkUrl = apkAsset ? String(apkAsset.browser_download_url) : '';
      appUpdateState.apkName = apkAsset ? String(apkAsset.name) : '';
      appUpdateState.apkSize = apkAsset ? (Number(apkAsset.size) || 0) : 0;
      appUpdateState.expectedSha256 = sha256;
      appUpdateState.hasNew = compareSemver(tag, APP_VERSION) > 0 && !!apkAsset; /* P1: 空 Release（无 apk 资产）不弹更新 */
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
      } else if (compareSemver(tag, APP_VERSION) > 0 && !apkAsset) {
        if (!silent) setUpdStatusNote('发现新版本 ' + tag + '，但该 Release 未附带 .apk 安装包 · 不提示更新', 'warn');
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
        try { MuseBridge.cancelApkDownload(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:1257', e); }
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
        try { MuseBridge.installDownloadedApk(cbId); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:1271', e); }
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
      if (window.MuseBridge && typeof MuseBridge.cancelApkDownload === 'function') {
        try { MuseBridge.cancelApkDownload(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:1288', e); }
      }
      appUpdateState.downloading = false;
      appUpdateState.dlCbId = '';
      setUpdStatusNote('下载长时间无响应，已判定失败 · 请重试', 'err');
      renderUpdateSheetState();
      syncToolsBodyInPlace();
    }, 120000);
  }
  window.__museUpdateProgress = function (id, info) {
    if (!info || !appUpdateState.dlCbId || id !== appUpdateState.dlCbId) return; /* 迟到回调不接受，防已报失败后自动安装 */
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
    if (typeof _wdBusy !== 'undefined' && _wdBusy) {
      setWdStatusNote('WebDAV 正在上传或下载，请等待当前任务完成后再修改配置', 'warn');
      if (!silent) tipMsg('WebDAV 同步进行中，暂不可修改或清除口令');
      return false;
    }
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
    var prevWdSnap = Object.assign({}, webDavInfo);
    var _wdNormOrigin = function (u) {
      try { var s = String(u || '').trim(); if (!s) return ''; if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) s = 'https://' + s; return new URL(s).origin.toLowerCase(); }
      catch (eU) { return String(u || '').trim().toLowerCase(); }
    };
    var _wdTargetChanged = !!(prevWdSnap.url && (_wdNormOrigin(prevWdSnap.url) !== _wdNormOrigin(url) || String(prevWdSnap.user || '').trim() !== user));
    if (prevWdSnap.hasPass && _wdTargetChanged && !pass) {
      setWdStatusNote('修改 WebDAV 地址或用户名时，为防凭据泄漏必须重新输入密码（旧配置已保留）', 'warn');
      if (!silent) tipMsg('更换 WebDAV 目标或用户名时请重新输入密码');
      return false;
    }
    webDavInfo.url = url; webDavInfo.user = user; webDavInfo.remoteFile = rfile; webDavInfo.autoDaily = autoD;
    if (pass) webDavInfo.hasPass = true;
    else if (_wdTargetChanged) webDavInfo.hasPass = false;
    if (clearEnc) webDavInfo.hasEncPass = false;
    else if (encP) webDavInfo.hasEncPass = true;
    if (window.MuseBridge) {
      try {
        var saveOk = true;
        if (typeof MuseBridge.saveWebDavConfigEx === 'function') {
          saveOk = MuseBridge.saveWebDavConfigEx(url, user, pass, rfile, autoD, encP, clearEnc) !== false;
        } else if (typeof MuseBridge.saveWebDavConfig === 'function') {
          saveOk = MuseBridge.saveWebDavConfig(url, user, pass, rfile, autoD, encP) !== false;
        }
        if (!saveOk) {
          throw new Error('原生配置或密码安全区原子保存失败，旧配置已保留');
        }
        if (typeof MuseBridge.getWebDavConfig === 'function') {
          var verifyRaw = MuseBridge.getWebDavConfig();
          var verifyObj = parseJsonSafe(verifyRaw);
          if (verifyObj && verifyObj.locked) {
            throw new Error('应用已锁定，无法保存 WebDAV 配置');
          }
          if (verifyObj && typeof verifyObj === 'object') {
            var wantUrlNorm = url ? (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url) ? url : ('https://' + url)) : '';
            if (String(verifyObj.url || '') !== wantUrlNorm || String(verifyObj.user || '') !== user) {
              throw new Error('WebDAV 目标回读不一致，保存未生效');
            }
            if (pass && !verifyObj.hasPass) {
              throw new Error('WebDAV 密码未能写入安全区，已回滚');
            }
            if (clearEnc && verifyObj.hasEncPass) {
              throw new Error('加密口令清除未生效，请重试');
            }
            if (encP && !verifyObj.hasEncPass) {
              throw new Error('加密口令未能写入安全区，请重试');
            }
          }
        }
      } catch (e) {
        Object.assign(webDavInfo, prevWdSnap);
        typeof diagSwallow === 'function' && diagSwallow('09:1458', e);
        var wdErrMsg = '保存 WebDAV 配置失败：' + String((e && e.message) || e || '原生桥异常');
        if (!silent) {
          setWdStatusNote('✕ ' + wdErrMsg, 'err');
          doHaptic('warn');
          tipMsg(wdErrMsg, 3600, 'err');
        }
        return false;
      }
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
  var _wdBusy = false;
  function runWebDavTest() {
    if (_wdBusy) { setWdStatusNote('WebDAV 操作进行中，请稍候', 'warn'); return; }
    if (!window.MuseBridge || typeof MuseBridge.webdavTest !== 'function') {
      setWdStatusNote('需安装云编译完整原生 APK 使用 WebDAV 同步', 'warn'); return;
    }
    var url = document.getElementById('wdUrl').value.trim();
    if (!isValidWebDavUrl(url)) {
      setWdStatusNote('WebDAV 地址必须使用 https://（本机回环除外）', 'warn'); return;
    }
    var user = document.getElementById('wdUser').value.trim();
    var pass = document.getElementById('wdPass').value;
    _wdBusy = true;
    setWdStatusNote('正在测试连接…', '');
    var cbId = 'wd_t_' + (++backupCbSeq);
    var tmr = setTimeout(function () {
      if (backupCallbacks[cbId]) {
        delete backupCallbacks[cbId];
        _wdBusy = false;
        setWdStatusNote('✕ 测试连接超时（结果未确认）', 'err');
      }
    }, 35000);
    backupCallbacks[cbId] = function (res) {
      clearTimeout(tmr); _wdBusy = false;
      /* P1 WebDAV 假成功：OPTIONS 405 只说明服务器在，未确认 WebDAV
         读写权限，不得报连接成功。 */
      var tCode = res ? Number(res.status) : 0;
      if (res && res.ok && tCode === 405) {
        setWdStatusNote('⚠ 服务器有响应（HTTP 405），但未确认 WebDAV 读写权限，请用「上传/拉取」实测', 'warn');
        doHaptic('warn');
        return;
      }
      var tOk = !!(res && res.ok && (!tCode || (tCode >= 200 && tCode < 300)));
      setWdStatusNote((tOk ? '✓ ' : '✕ ') + ((res && res.message) || '连接失败'), tOk ? 'ok' : 'err');
      doHaptic(tOk ? 'success' : 'warn');
    };
    try { MuseBridge.webdavTest(url, user, pass, cbId); }
    catch (e) { clearTimeout(tmr); _wdBusy = false; delete backupCallbacks[cbId]; setWdStatusNote('✕ 调用异常', 'err'); }
  }
  function runWebDavUpload(silent) {
    if (_wdBusy) { if (!silent) setWdStatusNote('WebDAV 操作进行中，请稍候', 'warn'); return; }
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
    _wdBusy = true;
    var built = buildBackupPayload({ includeLedger: true, includeCreds: true, includeSecrets: true });
    var cbId = 'wd_u_' + (++backupCbSeq);
    var tmr = setTimeout(function () {
      if (backupCallbacks[cbId]) {
        delete backupCallbacks[cbId]; _wdBusy = false;
        if (!silent) setWdStatusNote('✕ 上传超时，结果未确认（可能已上传），请勿立即重复上传', 'err');
        else tipMsg('自动 WebDAV 云备份超时（未更新同步日期），请检查网络或备份体积', 4200, 'warn');
      }
    }, 95000);
    backupCallbacks[cbId] = function (res) {
      clearTimeout(tmr); _wdBusy = false;
      /* P1 WebDAV 假成功：ok 但状态非 2xx、或应加密却回报未加密，
         一律按失败，不更新上次同步日。 */
      var uCode = res ? Number(res.status) : 0;
      var uOk = !!(res && res.ok && (!uCode || (uCode >= 200 && uCode < 300)) && res.encrypted);
      var uMsg = (res && res.message) || '上传失败';
      if (res && res.ok && !uOk) uMsg = '上传回报异常（' + (uCode ? ('HTTP ' + uCode) : '未加密') + '），已按失败处理，请核对云端文件';
      if (uOk) {
        webDavInfo.lastSyncDay = todayStr();
        syncToolsBodyInPlace();
      }
      if (!silent) {
        var encTag = (res && res.encrypted) ? '（AES-256 已加密）' : '';
        setWdStatusNote((uOk ? '✓ ' : '✕ ') + uMsg + encTag, uOk ? 'ok' : 'err');
        doHaptic(uOk ? 'success' : 'warn');
      } else if (!uOk) {
        pushLocalDiag('webdav-auto-fail', webDavInfo.url || 'webdav', uCode || 0, uMsg, 'WARN');
        tipMsg('自动 WebDAV 云备份失败：' + uMsg, 4200, 'warn');
      }
    };
    var wdPayloadStr = JSON.stringify(built.payload);
    if (backupUtf8ByteLen(wdPayloadStr) > BACKUP_MAX_UTF8_BYTES) {
      clearTimeout(tmr); _wdBusy = false; delete backupCallbacks[cbId];
      var wdOverMb = (backupUtf8ByteLen(wdPayloadStr) / (1024 * 1024)).toFixed(2);
      if (!silent) setWdStatusNote('✕ 当前备份体积 ' + wdOverMb + 'MB 超过 12MB 上限（无法被当前版本导入），已取消上传', 'err');
      else tipMsg('自动 WebDAV 云备份超 12MB 上限，已跳过', 4200, 'warn');
      return;
    }
    try { MuseBridge.webdavUpload(wdPayloadStr, true, JSON.stringify(built.vaultKeys || []), true, cbId); }
    catch (e) {
      clearTimeout(tmr); _wdBusy = false; delete backupCallbacks[cbId];
      if (!silent) setWdStatusNote('✕ 上传调用异常', 'err');
      else tipMsg('自动 WebDAV 云备份调用异常，未更新同步日期', 4200, 'warn');
    }
  }
  function runWebDavDownload() {
    if (_wdBusy) { setWdStatusNote('WebDAV 操作进行中，请稍候', 'warn'); return; }
    if (!window.MuseBridge || typeof MuseBridge.webdavDownload !== 'function') {
      setWdStatusNote('需安装云编译完整原生 APK 使用 WebDAV 恢复', 'warn'); return;
    }
    var curUrl = document.getElementById('wdUrl').value.trim();
    if (!isValidWebDavUrl(curUrl)) {
      setWdStatusNote('WebDAV 地址必须使用 https://（本机回环除外）', 'warn'); return;
    }
    if (!saveWebDavForm(true)) return;
    var encP = document.getElementById('wdEncPass').value;
    _wdBusy = true;
    setWdStatusNote('正在从 WebDAV 拉取备份…', '');
    var cbId = 'wd_d_' + (++backupCbSeq);
    var tmr = setTimeout(function () {
      if (backupCallbacks[cbId]) {
        delete backupCallbacks[cbId]; _wdBusy = false;
        setWdStatusNote('✕ 拉取超时，结果未确认', 'err');
      }
    }, 95000);
    backupCallbacks[cbId] = function (res) {
      clearTimeout(tmr); _wdBusy = false;
      /* P1 WebDAV 假成功：ok 但 HTTP 状态非 2xx 一律按失败 */
      var stCode = res ? Number(res.status) : 0;
      if (!res || !res.ok || (stCode && (stCode < 200 || stCode >= 300))) {
        setWdStatusNote('✕ ' + ((res && res.message) || '拉取失败') + (stCode ? ('（HTTP ' + stCode + '）') : ''), 'err');
        doHaptic('warn');
        return;
      }
      var parsed = (typeof safeJsonParseNoProto === 'function') ? safeJsonParseNoProto(res.content || '') : parseJsonSafe(res.content || '');
      if (!parsed || !Array.isArray(parsed.stations) || !parsed.stations.length) {
        setWdStatusNote('云端文件格式不正确', 'err'); return;
      }
      if (res.vaultStageId) parsed.vaultStageId = res.vaultStageId;
      closeWebDavSheet();
      /* P1 WebDAV 导入此前无确认直接落盘：现走敏感守卫+统一确认披露。
         云端文件若为明文（无保险库暂存）按明文规则（自动化偏好不生效）。 */
      guardSensitiveAction('从 WebDAV 导入备份').then(function (okGuard) {
        if (!okGuard) return;
        var wdEncrypted = !!(res.encrypted || parsed.vaultStageId);
        confirmAndImportBackup(parsed, 'WebDAV/' + (res.name || 'backup.json'), {
          encrypted: wdEncrypted,
          sourceLabel: 'WebDAV 云端备份' + (wdEncrypted ? '（加密）' : '（明文）'),
          rawLen: backupUtf8ByteLen(String(res.content || ''))
        });
      });
    };
    try { MuseBridge.webdavDownload(encP || '', cbId); }
    catch (e) { clearTimeout(tmr); _wdBusy = false; delete backupCallbacks[cbId]; setWdStatusNote('✕ 拉取调用异常', 'err'); }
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
  // 单次同步调用栈共享脱敏词表。写凭据、修改请求头或进入下一微任务即失效。
  var diagRedactions = null, diagCollecting = false;
  function clearDiagRedactions() { diagRedactions = null; }
  function diagRedactionValues() {
    var gwKey = typeof gwCfg !== 'undefined' && gwCfg && gwCfg.apiKey;
    var gwAckKey = typeof gwCfg !== 'undefined' && gwCfg && gwCfg.checkinAckKey;
    var gwCliSig = (typeof gwCfg !== 'undefined' && gwCfg && Array.isArray(gwCfg.clients))
      ? gwCfg.clients.map(function (c) { return c && c.apiKey ? String(c.apiKey).slice(0, 6) + ':' + String(c.apiKey).length : ''; }).join('|')
      : '';
    if (diagRedactions && diagRedactions.stations === stations && diagRedactions.gateway === gwKey && diagRedactions.gwAck === gwAckKey && diagRedactions.gwCliSig === gwCliSig)
      return diagRedactions.values;
    if (diagCollecting) return null;
    diagCollecting = true;
    try {
      var values = collectDiagRedactions();
      diagRedactions = {stations:stations, gateway:gwKey, gwAck:gwAckKey, gwCliSig:gwCliSig, values:values};
      Promise.resolve().then(clearDiagRedactions);
      return values;
    } finally { diagCollecting = false; }
  }
  function collectDiagRedactions() {
    var mark = typeof window !== 'undefined' && window.mirrorPerf ? mirrorPerf.begin() : null;
    try { return collectDiagRedactionsImpl(); }
    finally { if (mark !== null) mirrorPerf.part('日志脱敏取值',mark); }
  }
  function collectDiagRedactionsImpl() {
      var _redactVals = [];
      var _pushRedact = function (v, minLen) {
        var sv = String(v || '');
        if (sv.length >= (minLen || 8)) _redactVals.push(sv);
      };
      if (Array.isArray(stations)) stations.forEach(function (st) {
        ensureAccounts(st).forEach(function (a) {
          var cred = getCredFor(st, a) || {};
          keysOf(cred).forEach(function (k) { _pushRedact(k, 8); });
          ['token', 'webToken', 'webAccessToken', 'webRefresh', 'webSid', 'cookie',
           'accessToken', 'refreshToken', 'apiKey', 'secret',
           'password', 'passwd', 'pwd', 'pass'].forEach(function (f) { _pushRedact(cred[f], 4); });
        });
        var hdrSets = [];
        if (st.customHeaders && typeof st.customHeaders === 'object') hdrSets.push(st.customHeaders);
        if (typeof getMergedStationCustomHeaders === 'function') {
          var mergedH = getMergedStationCustomHeaders(st);
          if (mergedH && typeof mergedH === 'object') hdrSets.push(mergedH);
        }
        hdrSets.forEach(function (hs) {
          Object.keys(hs).forEach(function (hk) {
            var isSens = (typeof isSensitiveHeaderKey === 'function')
              ? isSensitiveHeaderKey(hk)
              : /authorization|cookie|token|secret|key/i.test(hk);
            if (isSens) _pushRedact(hs[hk], 4);
          });
        });
      });
      if (typeof gwCfg !== 'undefined' && gwCfg && gwCfg.apiKey) _pushRedact(gwCfg.apiKey, 8);
    if (typeof gwCfg !== 'undefined' && gwCfg && gwCfg.checkinAckKey) _pushRedact(gwCfg.checkinAckKey, 8);
      if (typeof gwCfg !== 'undefined' && gwCfg && Array.isArray(gwCfg.clients)) {
        gwCfg.clients.forEach(function (c) { if (c && c.apiKey) _pushRedact(c.apiKey, 8); });
      }
      /* 长值先替，避免短值先把长值打碎后残留片段 */
      _redactVals.sort(function (x, y) { return y.length - x.length; });
      return Array.from(new Set(_redactVals));
  }
  function redactDiagText(s) {
    var out = String(s || '');
    if (!out) return '';
    try {
      var values = diagRedactionValues();
      if (!values) return '[已隐藏]';
      values.forEach(function (v) { out = out.split(v).join('***'); });
    } catch (eRed) { return '[已隐藏]'; }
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
      try { MuseBridge.logDiagEx(lv, c, t, st, m); return; } catch (e) { /* 故意忽略：diag 通道自身失败不能再走 diag，防递归 */ }
    }
    if (window.MuseBridge && typeof MuseBridge.logDiag === 'function') {
      try { MuseBridge.logDiag(c, t, st, m); } catch (e2) { /* 故意忽略：同上 */ }
    }
  }
  function readAllDiagLogs() {
    if (window.MuseBridge && typeof MuseBridge.getDiagLogs === 'function') {
      try {
        var nativeArr = parseJsonSafe(MuseBridge.getDiagLogs());
        if (Array.isArray(nativeArr)) return nativeArr;
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:1683', e); }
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
        return '恢复建议：域名解析失败，请检查网络连接，或在「站点与代理配置」核对站点是否更换了新域名';
      }
      if (stCode === 402 || /余额不足|欠费|insufficient_quota/i.test(msg)) {
        return '恢复建议：账号额度已耗尽（402），请先尝试「去签到」领取额度或前往官网充值';
      }
      if (stCode === 429 || /rate.?limit|限流|过于频繁/i.test(msg)) {
        return '恢复建议：请求触发站点限流（429），请稍等片刻后重试';
      }
      if (stCode === 401 || /登录失效|登录已失效|401\/403|ERR_CONNECTION_TIMED_OUT|net-error/i.test(msg)) {
        if (cat === 'weblogin' || cat === 'relogin' || cat === 'bg-ref' || cat === 'webfetch' || cat === 'http-rust') {
          return '恢复建议：登录态已过期或登录页连接超时（拥堵），点该站「重新登录」恢复';
        }
      }
      if (stCode === 403 || /密钥被拒|invalid_api_key/i.test(msg)) {
        return '恢复建议：API 密钥被拒或无权限（403），请进该站「密钥与地址」更换有效密钥，或去站内检查分组/模型权限';
      }
      if (stCode === 500 || stCode === 502 || stCode === 503 || stCode === 504) {
        return '恢复建议：站点服务端临时异常或维护（HTTP ' + stCode + '），请稍后刷新重试';
      }
      if (/离屏源页面加载超时|webFetch 请求超时|webfetch page error|Failed to fetch|会话读取异常|人机盾|challenge/i.test(msg)) {
        return '恢复建议：当前线路较慢/拥堵或触发站点人机盾，请稍后重试或在站内点击「过盾登录」手动通过验证';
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
      try { MuseBridge.clearDiagLogs(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:1790', e); }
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
      try { devInfo = parseJsonSafe(MuseBridge.getDeviceDiagInfo()); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:1801', e); }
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
    } catch (eDbRep) { typeof diagSwallow === 'function' && diagSwallow('09:1822', eDbRep); }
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
  var _pendingLockedShareUrl = '';
  function findStationsMatchingExternalOrigin(rawUrl) {
    var tgtOrigin = originOf(upHttps(String(rawUrl || '').trim()));
    if (!tgtOrigin) return [];
    return stations.filter(function (st) {
      if (!st) return false;
      var s1 = siteOrigin(st);
      var s2 = st.apiHost ? originOf(upHttps(st.apiHost)) : '';
      var s3 = st.webUrl ? originOf(upHttps(st.webUrl)) : '';
      return s1 === tgtOrigin || (s2 && s2 === tgtOrigin) || (s3 && s3 === tgtOrigin);
    });
  }
  window.__mirrorExternalShareUrl = async function (rawUrl) {
    var url = String(rawUrl || '').trim();
    if (!url) return;
    if (isAppLockedNow()) {
      _pendingLockedShareUrl = url;
      return;
    }
    var hits = findStationsMatchingExternalOrigin(url);
    if (!hits.length) {
      tipMsg('未在已添加站点中找到该网址：' + url.replace(/^https?:\/\//i, ''), 3200);
      return;
    }
    var st = hits[0];
    var actA = activeAcctOf(st);
    if (isCheckinDisabled(st, actA)) {
      tipMsg('「' + st.name + '」已关闭签到');
      return;
    }
    if (acctCheckinToday(st, actA)) {
      tipMsg('✓ 「' + st.name + '」今日已签到');
      return;
    }
    tipMsg('正在同步「' + st.name + '」今日签到状态…');
    try {
      var vst = makeAcctRunner(st, actA);
      await refreshStation(vst, { manualRefresh: true, allowPagePeek: true });
      if (byId(st.id) && !isAcctCheckinBusy(st, actA)) commitAcctRunner(vst, { saveNow: true });
    } catch (eSh) { typeof diagSwallow === 'function' && diagSwallow('09:extShare', eSh); }
    var stNow = byId(st.id);
    if (!stNow) return;
    var actNow = activeAcctOf(stNow);
    if (acctCheckinToday(stNow, actNow)) {
      syncOverviewInPlace(true);
      syncToolsBodyInPlace();
      if (current > 0 && stations[current - 1] && stations[current - 1].id === stNow.id) syncDetailInPlace(stNow.id);
      if (typeof syncNativeMetaToAndroid === 'function') syncNativeMetaToAndroid(true);
      tipMsg('✓ 已自动核验并同步「' + stNow.name + '」今日已签到');
      return;
    }
    /* 纯网页站有盾或无状态接口时由用户点一下确认，绝不静默信任外部来源 */
    if (typeof appConfirm === 'function') {
      var okMark = await appConfirm(
        '收到外部浏览器分享的「' + stNow.name + '」（' + (actNow.label || '主号') + '）。\n\n未从接口或离屏页面直接读到已签状态（可能该站无状态接口或有人机盾），确认你已在官网完成今日签到并标记为已签？',
        { title: '确认同步今日已签到', okText: '确认已签', cancelText: '暂不标记' }
      );
      if (okMark) {
        var vstM = makeAcctRunner(stNow, actNow);
        vstM.ckWitnessDay = stationTodayStr(vstM);
        markCheckinDone(vstM, { manual: true });
        commitAcctRunner(vstM, { saveNow: true });
        syncOverviewInPlace(true);
        syncToolsBodyInPlace();
        if (current > 0 && stations[current - 1] && stations[current - 1].id === stNow.id) syncDetailInPlace(stNow.id);
        if (typeof syncNativeMetaToAndroid === 'function') syncNativeMetaToAndroid(true);
        tipMsg('✓ 已标记「' + stNow.name + '」今日已签到并同步小组件');
      }
    }
  };

  window.__mirrorOnNativeResume = function () {
    consumeNativeBgUpdates();
    if (!isAppLockedNow()) {
      if (typeof ensureCredCacheWarm === 'function') ensureCredCacheWarm();
      if (_pendingLockedShareUrl) {
        var _su = _pendingLockedShareUrl;
        _pendingLockedShareUrl = '';
        setTimeout(function () { window.__mirrorExternalShareUrl(_su); }, 260);
      } else if (window.MuseBridge && typeof MuseBridge.consumePendingShareUrl === 'function') {
        try {
          var _su2 = MuseBridge.consumePendingShareUrl() || '';
          if (_su2) setTimeout(function () { window.__mirrorExternalShareUrl(_su2); }, 260);
        } catch (eSu) { typeof diagSwallow === 'function' && diagSwallow('09:shareResume', eSu); }
      }
      if (typeof gwRuntime !== 'undefined' && gwRuntime && gwRuntime.running && typeof refreshGwRuntimeStatusAsync === 'function') {
        refreshGwRuntimeStatusAsync(false, { logsOnly: true });
      }
    }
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
  /* 不含凭据导出时自定义头只留公开头：存量 st.customHeaders 可能残留
     Authorization/Cookie 等敏感头，sanitizeCustomHeaders 不剥敏感键。 */
  function publicBackupHeaders(st) {
    var clean = sanitizeCustomHeaders(st && st.customHeaders);
    if (!clean) return null;
    var out = {}, n = 0;
    Object.keys(clean).forEach(function (k) {
      var allowed = (typeof isPublicAllowlistedHeaderKey === 'function')
        ? isPublicAllowlistedHeaderKey(k)
        : /^(?:user-agent|accept|accept-language|accept-encoding|content-type|referer|origin|x-requested-with|http-referer|x-title|cache-control|pragma|anthropic-version|anthropic-beta|openai-beta|openai-organization|openai-project)$/i.test(String(k || '').trim());
      var sens = (typeof isSensitiveHeaderKey === 'function')
        ? isSensitiveHeaderKey(k)
        : /auth|session|password|passwd|pwd|credential|cred|cookie|token|secret|key|jwt|bearer|signature/i.test(String(k || ''));
      if (allowed && !sens) { out[k] = clean[k]; n++; }
    });
    return n ? out : null;
  }
  /* OAuth 快照字段绝不进备份：原生快照键（ck|<域>|__oauth__:<ak>
     与 __oauth_global__）、__jz_oauth_* 元数据、oauthCookie/
     oauthSnapshot 形字段、_pendingClearOAuth 残留标记，一律
     深删。JS 侧 payload 本无这些字段，此为防存量/未来字段
     混入 cred/extras 的硬闸；原生注入 cookies 的排除在原生侧 */
  var BACKUP_OAUTH_FIELD_RE = /(__oauth|__jz_oauth|oauthCookie|oauthSnapshot|_pendingClearOAuth)/i;
  function scrubBackupOAuthFields(obj, depth) {
    if (!obj || typeof obj !== 'object' || (depth || 0) > 12) return obj;
    if (Array.isArray(obj)) {
      obj.forEach(function (v) { scrubBackupOAuthFields(v, (depth || 0) + 1); });
      return obj;
    }
    Object.keys(obj).forEach(function (k) {
      if (BACKUP_OAUTH_FIELD_RE.test(k) || (k.indexOf('ck|') === 0 && k.indexOf('__oauth') >= 0)) {
        delete obj[k];
        return;
      }
      scrubBackupOAuthFields(obj[k], (depth || 0) + 1);
    });
    return obj;
  }
  function buildBackupPayload(opts) {
    opts = opts || getBackupOptions();
    stations.forEach(function (st) { syncActiveToAccount(st); });
    if (window.MirrorDb && typeof window.MirrorDb.checkpointAsync === 'function') {
      try { window.MirrorDb.checkpointAsync(); } catch (eDbCkpt) { typeof diagSwallow === 'function' && diagSwallow('09:1962', eDbCkpt); }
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
        autoRef: !!autoRef.enabled, autoRelogin: !!autoReloginCfg.enabled, autoCk: autoCkCfg,
        uiCustom: (typeof mirrorUiCustom !== 'undefined' && mirrorUiCustom) ? Object.assign({}, mirrorUiCustom) : null,
        alertPrefs: (typeof mirrorDesk !== 'undefined' && mirrorDesk && typeof mirrorDesk.loadAlertPrefs === 'function') ? mirrorDesk.loadAlertPrefs() : null
      },
      stations: stations.map(function (st) {
        return {
          origId: st.id, name: st.name, defName: st.defName || st.name,
          siteUrl: st.siteUrl, webUrl: st.webUrl || null, type: st.type || 'newapi',
          apiBase: st.apiBase || null, apiHost: st.apiHost || null, webLogin: !!st.webLogin,
          checkinPath: st.checkinPath || '/', ckPage: st.ckPage || null, ckPageDefault: st.ckPageDefault === true ? true : (st.ckPageDefault === false ? false : null), keyPage: st.keyPage || null,
          ckBtnText: st.ckBtnText || null, ckBtnSelector: st.ckBtnSelector || null,
          ckSteps: hasCkSteps(st) ? normalizeCkSteps(st.ckSteps) : null,
          ckBtnAnchor: normalizeCkAnchor(st.ckBtnAnchor) || null,
          /* P1 不勾密钥不得仍导出 ckApi/proxy：ckApi 可含请求头/体模板，
             proxy 含自建代理地址，均属凭据面，includeCreds 关时一律不带 */
          ckApi: opts.includeCreds ? (st.ckApi || null) : null, reloginCk: isReloginCk(st), reloginMode: (st.reloginMode === 'github' || st.reloginMode === 'linuxdo' || st.reloginMode === 'password') ? st.reloginMode : null, visitCk: st.visitCk === true ? true : (st.visitCk === false ? false : null), ckNeedVisible: !!st.ckNeedVisible, ckApiFirst: !!st.ckApiFirst, ckDelaySec: (Number(st.ckDelaySec) > 0 ? Math.min(30, Math.round(Number(st.ckDelaySec))) : null),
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
          tzOffsetMin: (st.tzOffsetMin != null && st.tzOffsetMin !== '' && isFinite(Number(st.tzOffsetMin))) ? Math.round(Number(st.tzOffsetMin)) : null,
          ckWindowStart: (typeof st.ckWindowStart === 'string' && /^\d{2}:\d{2}$/.test(st.ckWindowStart)) ? st.ckWindowStart : ((typeof st.ckWinStart === 'string' && /^\d{2}:\d{2}$/.test(st.ckWinStart)) ? st.ckWinStart : null),
          ckWindowEnd: (typeof st.ckWindowEnd === 'string' && /^\d{2}:\d{2}$/.test(st.ckWindowEnd)) ? st.ckWindowEnd : ((typeof st.ckWinEnd === 'string' && /^\d{2}:\d{2}$/.test(st.ckWinEnd)) ? st.ckWinEnd : null),
          knownPricePer1k: (st.knownPricePer1k != null && st.knownPricePer1k !== '' && isFinite(Number(st.knownPricePer1k)) && Number(st.knownPricePer1k) >= 0) ? Number(st.knownPricePer1k) : null,
          gwPriorityWeight: (st.gwPriorityWeight != null && isFinite(Number(st.gwPriorityWeight))) ? Math.round(Number(st.gwPriorityWeight)) : null,
          starred: !!st.starred,
          tags: (Array.isArray(st.tags) && st.tags.length) ? st.tags.map(function (t) { return String(t || '').trim().slice(0, 24); }).filter(Boolean).slice(0, 16) : null,
          customHeaders: (opts.includeCreds ? getMergedStationCustomHeaders(st) : publicBackupHeaders(st)) || null,
          proxy: opts.includeCreds ? (st.proxy || null) : null, addedAt: st.addedAt || Date.now(),
          activeAcctId: st.activeAcctId || (activeAcctOf(st) && activeAcctOf(st).id) || 'default',
          activeAcctLabel: (activeAcctOf(st) && activeAcctOf(st).label) || '主号',
          accounts: ensureAccounts(st).map(function (a) {
            var vk = vaultKeyOf(st, a);
            var ak = acctKeyOf(st, a);
            /* cred 克隆后再 scrub，绝不改动活凭据对象 */
            var cObj = opts.includeCreds ? scrubBackupOAuthFields(Object.assign({}, getCredFor(st, a) || {})) : null;
            if (cObj && !Object.keys(cObj).length) cObj = null;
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
      if (Array.isArray(ckLedger) && ckLedger.length) payload.ledger = ckLedger.slice(-2000);
      if (ckLedgerAgg && ckLedgerAgg.days && Object.keys(ckLedgerAgg.days).length) payload.ledgerAgg = ckLedgerAgg;
    }
    /* 批一: 「全量/完整备份」此前不含网关/聊天/工作区。勾选 secrets
       时补 extras: 网关配置(含网关密钥)、聊天配置/会话(原生全量
       导出, 非 bootstrap 的 120×50)、工作区元数据/记忆。
       工作区文件本身不进 JSON(体积无上限), 须另用工作区 ZIP 导出,
       文案明说。SAF treeUri 等设备相关字段剥除。 */
    var extrasNote = '';
    if (opts.includeSecrets) {
      var extras = {};
      try {
        if (typeof gwCfg !== 'undefined' && gwCfg) {
          extras.gatewayCfg = JSON.parse(JSON.stringify(gwCfg)); /* 深拷贝活配置含主/子密钥,仅 secrets 路径 */
        } else {
          var gwRaw = localStorage.getItem('relayLocalGwCfgV1');
          if (gwRaw) extras.gatewayCfg = JSON.parse(gwRaw);
        }
      } catch (eGwB) { typeof diagSwallow === 'function' && diagSwallow('09:2037', eGwB); }
      try {
        var ccRaw = localStorage.getItem('relayChatCfg_v3');
        if (ccRaw) extras.chatCfg = JSON.parse(ccRaw);
        var wmRaw = localStorage.getItem('relayChatWsMeta_v1');
        if (wmRaw) extras.wsMeta = JSON.parse(wmRaw);
        var liveWsMemoriesForBackup = null;
        if (typeof chatWsMemories !== 'undefined' && chatWsMemories && Object.keys(chatWsMemories).length) {
          liveWsMemoriesForBackup = JSON.parse(JSON.stringify(chatWsMemories));
        } else if (window.MirrorDb && typeof window.MirrorDb.hydrateWsMemories === 'function') {
          liveWsMemoriesForBackup = window.MirrorDb.hydrateWsMemories();
        }
        if (liveWsMemoriesForBackup) extras.wsMemories = liveWsMemoriesForBackup;
        else {
          var memRaw = localStorage.getItem('relayChatWsMem_v1');
          if (memRaw) extras.wsMemories = JSON.parse(memRaw);
        }
      } catch (eCcB) { typeof diagSwallow === 'function' && diagSwallow('09:2045', eCcB); }
      try {
        if (typeof chatWorkspaces !== 'undefined' && Array.isArray(chatWorkspaces)) {
          extras.workspaces = chatWorkspaces.map(function (w) {
            var c = Object.assign({}, w);
            delete c.treeUri; delete c.safUri; delete c.dirUri; delete c.localPath;
            return c;
          });
        }
      } catch (eWsB) { typeof diagSwallow === 'function' && diagSwallow('09:2054', eWsB); }
      var sessExported = false;
      try {
        if (window.MirrorDb && typeof window.MirrorDb.exportChatSessionsSync === 'function') {
          var exp = window.MirrorDb.exportChatSessionsSync();
          if (exp && Array.isArray(exp.chatSessions)) {
            extras.chatSessions = exp.chatSessions;
            extras.chatSessionsTruncated = !!exp.truncated;
            sessExported = true;
            if (exp.truncated) extrasNote = '聊天会话超过 8MB，备份只含最近一部分（已标注截断）';
          }
        }
      } catch (eSessB) { typeof diagSwallow === 'function' && diagSwallow('09:2066', eSessB); }
      if (!sessExported) {
        try {
          if (typeof chatSessions !== 'undefined' && Array.isArray(chatSessions)) {
            extras.chatSessions = JSON.parse(JSON.stringify(chatSessions));
            extras.chatSessionsTruncated = true;
            extrasNote = '聊天会话为内存快照（可能不含更早消息）';
          }
        } catch (eSessB2) { typeof diagSwallow === 'function' && diagSwallow('09:2074', eSessB2); }
      }
      extras.workspaceFilesIncluded = false;
      payload.extras = extras;
      payload.includes.extras = true;
    }
    /* 出口硬闸：stations/extras 深 scrub OAuth 快照字段
       （cred 已克隆、extras 为新解析对象，不伤活数据） */
    scrubBackupOAuthFields(payload.stations);
    if (payload.extras) scrubBackupOAuthFields(payload.extras);
    return { payload: payload, vaultKeys: vaultKeys, credCount: credCount, extrasNote: extrasNote };
  }
  function refreshBackupPreview() {
    var opts = getBackupOptions();
    var built = buildBackupPayload(opts);
    var ta = document.getElementById('backupJsonInput');
    var hint = document.getElementById('backupStatusHint');
    if (ta) {
      if (opts.includeCreds || opts.includeSecrets) {
        var safePreview = buildBackupPayload({ includeLedger: opts.includeLedger, includeCreds: false, includeSecrets: false }).payload;
        safePreview.previewNotice = '凭据/密钥/ckApi/代理/网关/聊天已在预览框脱敏（不勾密钥时导出也不含这些），完整备份请用「备份到下载目录（AES-256 加密）」；工作区文件不在 JSON 备份内，须另用工作区 ZIP 导出';
        ta.value = JSON.stringify(safePreview, null, 2);
      } else {
        ta.value = JSON.stringify(built.payload, null, 2);
      }
    }
    if (hint) {
      var parts = [stations.length + ' 家站点'];
      if (opts.includeLedger && ckLedger.length) parts.push(ckLedger.length + ' 笔账本');
      if (opts.includeCreds) parts.push(built.credCount + ' 组密钥/令牌');
      if (opts.includeCreds) parts.push('含 ckApi/代理/敏感请求头');
      if (opts.includeSecrets) parts.push(hasNativeBackupExport() ? '文件导出含加密密码与 Cookie（需加密口令）；复制文本不含密码/Cookie' : '已含密钥/令牌');
      if (opts.includeSecrets) parts.push('含网关配置/聊天会话/工作区元数据（工作区文件须另用 ZIP 导出）');
      if (built.extrasNote) parts.push(built.extrasNote);
      if (!opts.includeCreds && !opts.includeSecrets) parts.push('不含密钥/ckApi/代理');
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
    /* P1 复制备份不完整必须明示：复制文本只有 payload，不含原生保险库
       里的登录密码与 Cookie（那两样只在加密文件/WebDAV 导出时由原生
       注入），此前确认文案还误称含密码。 */
    var incompleteNote = '注意：复制文本不含登录密码与 Cookie，恢复后需重新登录；工作区文件不在 JSON 备份内，须另用工作区 ZIP 导出；完整备份请用「备份到下载目录（AES-256 加密）」。';
    if ((opts.includeCreds || opts.includeSecrets) && !(await appConfirm('备份文本包含 API 密钥/令牌等敏感凭据，将以明文复制到剪贴板。\n剪贴板内容可能被其他应用读取或误粘贴外泄。\n' + incompleteNote, { title: '确认继续？', okText: '继续复制', danger: true }))) return;
    if ((opts.includeCreds || opts.includeSecrets) && !(await guardSensitiveAction('复制含敏感凭据的备份文本'))) return;
    var text = JSON.stringify(buildBackupPayload(opts).payload, null, 2);
    var copyBytes = backupUtf8ByteLen(text);
    if (copyBytes > BACKUP_MAX_UTF8_BYTES) {
      var copyMb = (copyBytes / (1024 * 1024)).toFixed(2);
      setBackupFileNote('✕ 当前备份体积 ' + copyMb + 'MB 超过 12MB 上限（无法被当前版本导入），已取消复制', 'err');
      tipMsg('备份超 12MB 上限，已取消复制');
      return;
    }
    doHaptic('tap');
    copyModelName(text, '已复制备份文本（不含登录密码/Cookie）');
    setBackupFileNote(incompleteNote, 'warn');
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
    var baseUtf8Bytes = backupUtf8ByteLen(baseStr);
    if (baseUtf8Bytes > BACKUP_MAX_UTF8_BYTES) {
      var mbOver = (baseUtf8Bytes / (1024 * 1024)).toFixed(2);
      setBackupFileNote('✕ 当前备份体积 ' + mbOver + 'MB 超过 12MB 上限（无法被当前版本导入），已取消导出。可清理旧聊天会话或取消勾选密码/聊天后重试', 'err');
      tipMsg('备份超 12MB 上限，已取消导出');
      return;
    }
    if (hasNativeBackupExport()) {
      var btn = document.getElementById('bkExportFileBtn');
      if (btn) { btn.disabled = true; btn.textContent = '导出中…'; }
      var cbId = (typeof genSecCbId === 'function') ? genSecCbId('bk_s') : ('bk_s_' + (++backupCbSeq));
      var exportReqKey = cbId;
      window._activeBackupExportCbId = cbId;
      if (!window._completedBackupExports) window._completedBackupExports = Object.create(null);
      var handleFinalExport = function (res, isLate) {
        var supersededByNewer = isLate && window._activeBackupExportCbId && window._activeBackupExportCbId !== cbId;
        var idemKey = exportReqKey + '|' + String((res && (res.uri || res.path || res.filename)) || '');
        if (res && res.ok && window._completedBackupExports[idemKey]) return;
        if (supersededByNewer && !(res && res.ok)) {
          /* 旧导出被新导出取代：绝不清空当前口令、不提前恢复按钮、不弹假错误覆盖新导出 UI */
          return;
        }
        if (!supersededByNewer) {
          var epDone = document.getElementById('bkEncPass'); if (epDone) epDone.value = '';
          if (btn) { btn.disabled = false; btn.textContent = '备份到下载目录'; }
          if (window._activeBackupExportCbId === cbId) window._activeBackupExportCbId = '';
        }
        if (res && res.ok && encPass.trim() && !res.encrypted) {
          /* P1 假成功：填了口令却回报未加密，不得报已保存成功 */
          setBackupFileNote('✕ 导出回报未加密，与口令设置不符，已按失败处理，请勿使用该文件并重试', 'err');
          doHaptic('warn');
          tipMsg('导出异常 · 回报未加密');
        } else if (res && res.ok) {
          window._completedBackupExports[idemKey] = Date.now();
          var extra = [];
          if (res.encrypted) extra.push('AES-256 已加密');
          if (res.vaultCount > 0) extra.push(res.vaultCount + ' 组密码');
          if (res.cookieCount > 0) extra.push(res.cookieCount + ' 组 Cookie');
          var pathTxt = res.path || ('Download/' + (res.filename || filename));
          setBackupFileNote((isLate ? '✓ 延迟保存已完成：' : '✓ 已保存到下载目录：') + pathTxt + (extra.length ? ('（' + extra.join('、') + '）') : ''), 'ok');
          doHaptic('success');
          tipMsg('已导出至下载目录：' + (res.filename || filename));
        } else {
          var errMsg = (res && res.error) ? res.error : '保存失败或已取消';
          setBackupFileNote('未保存文件：' + errMsg, 'err');
          doHaptic('warn');
          tipMsg('导出未完成 · ' + errMsg);
        }
      };
      var armExportTimer = function (ms) {
        return setTimeout(function () {
          if (backupCallbacks[cbId]) {
            delete backupCallbacks[cbId];
            _suppressLockUntil = 0;
            _lateBackupSavedHandlers[cbId] = function (lateRes) { handleFinalExport(lateRes, true); };
            setTimeout(function () { delete _lateBackupSavedHandlers[cbId]; }, 300000);
            if (window._activeBackupExportCbId === cbId) {
              if (btn) { btn.disabled = false; btn.textContent = '备份到下载目录'; }
              setBackupFileNote('导出等待超时（若刚在系统保存框确认，稍后完成时会自动更新状态）', 'warn');
            }
          }
        }, ms);
      };
      var timer = armExportTimer(20000);
      backupCallbacks[cbId] = function (res) {
        if (res && res.pending) {
          clearTimeout(timer);
          _suppressLockUntil = Date.now() + 300000;
          if (btn) { btn.disabled = true; btn.textContent = '等待选择位置…'; }
          setBackupFileNote('请在系统文件选择器中确认备份保存位置…', 'warn');
          timer = armExportTimer(300000);
          return;
        }
        clearTimeout(timer);
        _suppressLockUntil = 0;
        handleFinalExport(res, false);
      };
      try {
        if (typeof MuseBridge.exportBackupFileEx === 'function') {
          MuseBridge.exportBackupFileEx(filename, baseStr, !!opts.includeSecrets, JSON.stringify(built.vaultKeys || []), !!opts.includeSecrets, encPass, cbId);
        } else if (encPass.trim() || opts.includeCreds || opts.includeSecrets) {
          /* P0：旧桥 exportBackupFile 没有加密口令参数，继续调用会静默
             丢弃口令、把含密钥备份明文落盘。宁可拒绝导出并明示，
             绝不假装已加密。无口令且不含凭据时旧桥才可走。 */
          clearTimeout(timer);
          delete backupCallbacks[cbId];
          if (btn) { btn.disabled = false; btn.textContent = '备份到下载目录'; }
          setBackupFileNote('当前原生版本不支持 AES-256 加密导出（旧桥会丢弃加密口令），已取消导出、未写任何文件。请升级完整原生 APK 后重试，或取消勾选密钥/凭据再导出', 'err');
          tipMsg('导出已取消 · 当前版本不支持加密导出');
          return;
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
  /* P1 备份 schema/规模校验：此前任意带 stations 数组的 JSON 都能导入，
     站点/账号/密钥/账本规模无上限。现统一入口校验，超限整包拒绝，
     不做半截导入。旧备份无 schema 字段放行但在确认框标注。 */
  var BACKUP_MAX_UTF8_BYTES = 12 * 1024 * 1024;
  var BACKUP_MAX_ENC_UTF8_BYTES = 17 * 1024 * 1024;
  var BACKUP_MAX_RAW_CHARS = BACKUP_MAX_UTF8_BYTES;
  function backupUtf8ByteLen(str) {
    if (!str) return 0;
    try {
      if (typeof TextEncoder === 'function') return new TextEncoder().encode(str).length;
    } catch (eEnc) { void eEnc; }
    try {
      if (typeof Blob === 'function') return new Blob([str]).size;
    } catch (eBlob) { void eBlob; }
    var bytes = 0;
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i++; }
      else bytes += 3;
    }
    return bytes;
  }
  function validateBackupData(data, rawLen) {
    function bad(msg) { return { ok: false, error: msg }; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return bad('备份内容不是对象');
    if (rawLen && rawLen > BACKUP_MAX_UTF8_BYTES) return bad('备份文件超过 12MB 上限，已拒绝导入');
    var schema = data.schema;
    if (schema !== undefined && schema !== null && schema !== ''
        && schema !== 'jingzhan-backup-v2' && schema !== 'jingzhan-backup-v1') {
      return bad('备份 schema 不认识（' + String(schema).slice(0, 40) + '），已拒绝导入');
    }
    if (!Array.isArray(data.stations) || !data.stations.length) return bad('备份里没有站点');
    if (data.stations.length > 500) return bad('备份站点数超过 500 上限，已拒绝导入');
    var totalAccts = 0, totalKeys = 0, validSt = 0;
    for (var i = 0; i < data.stations.length; i++) {
      var it = data.stations[i];
      if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
      if (typeof it.name !== 'string' || !it.name.trim() || it.name.length > 120) continue;
      if (typeof it.siteUrl !== 'string' || it.siteUrl.length > 2048 || !originOf(it.siteUrl)) continue;
      validSt++;
      var accts = Array.isArray(it.accounts) ? it.accounts : [];
      if (accts.length > 50) return bad('单站账号数超过 50 上限，已拒绝导入');
      totalAccts += accts.length;
      if (totalAccts > 2000) return bad('备份账号总数超过 2000 上限，已拒绝导入');
      for (var j = 0; j < accts.length; j++) {
        var a = accts[j] || {};
        var keys = (a.cred && Array.isArray(a.cred.keys)) ? a.cred.keys : [];
        if (keys.length > 100) return bad('单账号密钥数超过 100 上限，已拒绝导入');
        totalKeys += keys.length;
        if (totalKeys > 5000) return bad('备份密钥总数超过 5000 上限，已拒绝导入');
      }
    }
    if (!validSt) return bad('备份里没有有效站点（名称/网址不合法）');
    if (Array.isArray(data.ledger) && data.ledger.length > 5000) return bad('备份账本超过 5000 笔上限，已拒绝导入');
    if (data.ledgerAgg && data.ledgerAgg.seen && typeof data.ledgerAgg.seen === 'object'
        && Object.keys(data.ledgerAgg.seen).length > 10000) return bad('备份账本索引超过上限，已拒绝导入');
    if (data.cookies && typeof data.cookies === 'object') {
      var ckN = 0;
      ['live', 'acct'].forEach(function (k) {
        if (data.cookies[k] && typeof data.cookies[k] === 'object') ckN += Object.keys(data.cookies[k]).length;
      });
      if (ckN > 2000) return bad('备份 Cookie 条目超过上限，已拒绝导入');
    }
    if (Array.isArray(data.vaultKeys) && data.vaultKeys.length > 2000) return bad('备份密码条目超过上限，已拒绝导入');
    if (data.extras && typeof data.extras === 'object') {
      var exSess = Array.isArray(data.extras.chatSessions) ? data.extras.chatSessions : [];
      if (exSess.length > 2000) return bad('备份聊天会话超过 2000 上限，已拒绝导入');
      var totalMsgs = 0;
      for (var si = 0; si < exSess.length; si++) {
        totalMsgs += Array.isArray(exSess[si] && exSess[si].messages) ? exSess[si].messages.length : 0;
        if (totalMsgs > 200000) return bad('备份聊天消息超过上限，已拒绝导入');
      }
      if (Array.isArray(data.extras.workspaces) && data.extras.workspaces.length > 200) return bad('备份工作区数量超过上限，已拒绝导入');
    }
    return { ok: true, validStations: validSt, totalStations: data.stations.length,
      totalAccts: totalAccts, legacySchema: !schema };
  }

  /* P1 导入确认披露：站点/凭据/密码/Cookie/账本/偏好（含自动化开关）
     全部明说。明文备份的自动化偏好（后台签到/自动刷新/自动重登/自动
     签到）不生效，只恢复外观类偏好，确认框同步明示。 */
  function backupImportConfirmText(data, opts) {
    opts = opts || {};
    var names = data.stations.slice(0, 6).map(function (x) { return (x && x.name) || '未命名'; }).join('、');
    var credN = 0;
    data.stations.forEach(function (it) {
      (Array.isArray(it && it.accounts) ? it.accounts : []).forEach(function (a) {
        if (a && a.cred && (a.cred.token || (Array.isArray(a.cred.keys) && a.cred.keys.length))) credN++;
      });
    });
    var lines = ['站点预览：' + names + (data.stations.length > 6 ? '…' : '')];
    if (opts.sourceLabel) lines.push('来源：' + opts.sourceLabel);
    if (data.exportedAt) lines.push('备份时间：' + String(data.exportedAt).slice(0, 19).replace('T', ' '));
    if (credN) lines.push('含 ' + credN + ' 组密钥/令牌，将合并进匹配站点（匹配不上则新建站，不会并错站）');
    if (data.vaultStageId || (Array.isArray(data.vaultKeys) && data.vaultKeys.length)) lines.push('含登录密码（加密保险库），将写入本机安全区');
    if (data.cookies) lines.push('含登录 Cookie，将写入本机');
    if (Array.isArray(data.ledger) && data.ledger.length) lines.push('含签到账本 ' + data.ledger.length + ' 笔，将合并去重');
    if (data.prefs && typeof data.prefs === 'object') {
      lines.push(opts.encrypted
        ? '含偏好设置（主题/字号/震动/后台签到/自动刷新/自动重登/自动签到开关），导入后按备份生效'
        : '含偏好设置：明文备份只恢复主题/字号/震动等外观偏好，后台签到/自动刷新/自动重登/自动签到等自动化开关不会被明文备份打开');
    }
    if (data.extras && typeof data.extras === 'object') {
      var exParts = [];
      if (data.extras.gatewayCfg) exParts.push('网关配置' + (opts.encrypted ? '（含启用状态）' : '（明文导入不自动启用网关）'));
      if (Array.isArray(data.extras.chatSessions)) exParts.push('聊天会话 ' + data.extras.chatSessions.length + ' 个' + (data.extras.chatSessionsTruncated ? '（备份时已截断）' : ''));
      if (Array.isArray(data.extras.workspaces)) exParts.push('工作区元数据 ' + data.extras.workspaces.length + ' 个');
      if (exParts.length) lines.push('含' + exParts.join('、') + '；工作区文件不在此备份内，须另用工作区 ZIP 导入');
    }
    if (!opts.encrypted) lines.push('明文备份不会覆盖已有密码、Cookie 或代理配置');
    return lines.join('\n');
  }

  async function confirmAndImportBackup(data, fileName, opts) {
    opts = opts || {};
    var v = validateBackupData(data, opts.rawLen || 0);
    if (!v.ok) {
      setBackupFileNote('✕ ' + v.error, 'err');
      tipMsg('备份导入已拒绝 · ' + v.error);
      return { ok: false, error: v.error };
    }
    var title = '导入 ' + data.stations.length + ' 家站点备份？';
    var text = backupImportConfirmText(data, opts)
      + (v.legacySchema ? '\n（旧版备份无 schema 标记，请确认来源可信）' : '')
      + (v.validStations < v.totalStations ? ('\n其中 ' + (v.totalStations - v.validStations) + ' 家站点字段不合法将被跳过') : '');
    if (!(await appConfirm(text, { title: title, okText: '导入' }))) {
      setBackupFileNote('已取消导入，未改动任何数据', 'warn');
      return { ok: false, cancelled: true };
    }
    return importBackupData(data, fileName, opts);
  }

  async function handleRawBackupImport(raw, fileName) {
    /* P1 预览框明文残留：导入原文（含密钥的明文备份）不得留在预览框里，
       一进入导入流程就清空，取消/失败也不残留。 */
    var taClr = document.getElementById('backupJsonInput'); if (taClr) taClr.value = '';
    var rawBytes = backupUtf8ByteLen(raw);
    var looksEncEnv = !!(raw && raw.indexOf('jingzhan-encrypted-v1') >= 0 && raw.indexOf('"ct"') >= 0);
    var preLimit = looksEncEnv ? BACKUP_MAX_ENC_UTF8_BYTES : BACKUP_MAX_UTF8_BYTES;
    if (rawBytes > preLimit) {
      setBackupFileNote('✕ 备份文件超过 12MB 上限，已拒绝导入', 'err');
      return;
    }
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
        var epClr = document.getElementById('bkEncPass'); if (epClr) epClr.value = '';
        /* P1 加密导入确认披露全量影响（偏好/密码/Cookie/账本） */
        confirmAndImportBackup(decObj, fileName, { encrypted: true, sourceLabel: 'AES-256 加密备份', rawLen: backupUtf8ByteLen(String(res.content || '')) });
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
    await confirmAndImportBackup(parsed, fileName, { encrypted: false, sourceLabel: '明文备份', rawLen: rawBytes });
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
        /* 不把导入原文写进预览框（明文残留），直接走导入流程 */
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
    if (f.size && f.size > BACKUP_MAX_ENC_UTF8_BYTES) {
      setBackupFileNote('✕ 备份文件超过 17MB 加密上限（明文上限 12MB），已拒绝导入', 'err');
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var raw = String(reader.result || '').trim();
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
    if (!s || /^(javascript|data|file|vbscript):/i.test(s) || s.indexOf('//') === 0 || s.indexOf('/\\') === 0) return null;
    if (s.charAt(0) === '/') {
      if (s.charAt(1) === '/' || s.charAt(1) === '\\') return null;
      return s;
    }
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
    // Cross-origin custom ckApi is rejected by default on import:
    // credential templates must never be rendered toward another origin.
    if (!sameOrg) return null;
    var stripTpl = function (v) {
      return String(v == null ? '' : v).replace(/\$\{[^}]*\}/g, '');
    };
    u = stripTpl(u);
    var out = {
      url: u,
      method: /^(GET|POST|PUT|PATCH)$/i.test(String(rawApi.method || 'POST')) ? String(rawApi.method || 'POST').toUpperCase() : 'POST',
      body: typeof rawApi.body === 'string' ? stripTpl(rawApi.body).slice(0, 2000) : '',
      ct: typeof rawApi.ct === 'string' ? rawApi.ct.slice(0, 100) : ''
    };
    if (isCustom) out.custom = true;
    if (typeof rawApi.okMatch === 'string' && rawApi.okMatch.trim()) out.okMatch = rawApi.okMatch.trim().slice(0, 160);
    if (rawApi.headers && typeof rawApi.headers === 'object' && !Array.isArray(rawApi.headers)) {
      var hOut = {};
      Object.keys(rawApi.headers).slice(0, 16).forEach(function (hk) {
        var kc = String(hk || '').replace(/[\r\n:]/g, '').trim();
        if (!kc || /^host$|^content-length$|^transfer-encoding$|^connection$/i.test(kc)) return;
        hOut[kc] = stripTpl(String(rawApi.headers[hk] == null ? '' : rawApi.headers[hk]).replace(/[\r\n]/g, ' ')).slice(0, 512);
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
  function importBackupData(data, fileName, importOpts) {
    importOpts = importOpts || {};
    var addedSt = 0, updatedSt = 0, restoredCreds = 0, restoredPw = 0, restoredLedger = 0;
    var skippedSt = 0;
    var importWarnings = [];
    /* P1 恢复暂存回滚：导入前快照站点/账本/偏好/被触碰的凭据条目，
       半途失败整体回滚并如实报失败，不再半截落盘还恒报「导入完成」。
       B1 修复：带聊天会话导入前先执行纯只读 hydrate 再拍快照，回滚时同步恢复 _chatSessionsHydrated，绝不毒化状态 */
    var _snap = null;
    try {
      _snap = {
        stations: JSON.parse(JSON.stringify(stations)),
        ckLedger: JSON.parse(JSON.stringify(ckLedger)),
        ckLedgerAgg: JSON.parse(JSON.stringify(ckLedgerAgg)),
        themeMode: themeMode, fxMode: fxMode,
        displayScaleCfg: Object.assign({}, displayScaleCfg),
        toolsLeftCard: toolsLeftCard, hapticEnabled: hapticEnabled,
        bgSchedCfg: Object.assign({}, bgSchedCfg),
        autoRef: autoRef.enabled, autoRelogin: autoReloginCfg.enabled,
        autoCkCfg: Object.assign({}, autoCkCfg),
        credEntries: Object.create(null),
        chatSessions: (typeof chatSessions !== 'undefined' && Array.isArray(chatSessions)) ? JSON.parse(JSON.stringify(chatSessions)) : null,
        chatWsMemories: (typeof chatWsMemories !== 'undefined' && chatWsMemories && typeof chatWsMemories === 'object') ? JSON.parse(JSON.stringify(chatWsMemories)) : null,
        chatWsMeta: (typeof chatWsMeta !== 'undefined' && chatWsMeta && typeof chatWsMeta === 'object') ? JSON.parse(JSON.stringify(chatWsMeta)) : null,
        chatWorkspaces: (typeof chatWorkspaces !== 'undefined' && Array.isArray(chatWorkspaces)) ? JSON.parse(JSON.stringify(chatWorkspaces)) : null,
        lsWsMeta: localStorage.getItem('relayChatWsMeta_v1'),
        lsWsMem: localStorage.getItem('relayChatWsMem_v1')
      };
    } catch (eSnap) { _snap = null; }
    function rollbackImport() {
      if (!_snap) return false;
      try {
        stations = _snap.stations;
        ckLedger = _snap.ckLedger;
        ckLedgerAgg = _snap.ckLedgerAgg;
        themeMode = _snap.themeMode; fxMode = _snap.fxMode;
        displayScaleCfg = Object.assign({}, _snap.displayScaleCfg);
        toolsLeftCard = _snap.toolsLeftCard; hapticEnabled = _snap.hapticEnabled;
        bgSchedCfg = Object.assign({}, _snap.bgSchedCfg);
        autoRef.enabled = _snap.autoRef;
        autoReloginCfg.enabled = _snap.autoRelogin;
        autoCkCfg = Object.assign({}, _snap.autoCkCfg);
        Object.keys(_snap.credEntries).forEach(function (k) {
          var prev = _snap.credEntries[k];
          try {
            if (prev === null || prev === undefined) Store.del(k);
            else if (typeof Store.putSync === 'function') Store.putSync(k, prev);
            else Store.put(k, prev);
          } catch (eRbCred) { typeof diagSwallow === 'function' && diagSwallow('09:2544', eRbCred); }
        });
        try { setThemeMode(themeMode); } catch (eRb1) { typeof diagSwallow === 'function' && diagSwallow('09:2546', eRb1); }
        try { setFxMode(fxMode); } catch (eRb2) { typeof diagSwallow === 'function' && diagSwallow('09:2547', eRb2); }
        try { saveDisplayScale(); applyDisplayScale(); } catch (eRb3) { typeof diagSwallow === 'function' && diagSwallow('09:2548', eRb3); }
        try { localStorage.setItem(TOOLS_CARD_LS, toolsLeftCard); } catch (eRb4) { typeof diagSwallow === 'function' && diagSwallow('09:2549', eRb4); }
        try { localStorage.setItem('relayHaptics', hapticEnabled ? '1' : '0'); } catch (eRb5) { typeof diagSwallow === 'function' && diagSwallow('09:2550', eRb5); }
        try { localStorage.setItem('relayBgSched', JSON.stringify(bgSchedCfg)); } catch (eRb6) { typeof diagSwallow === 'function' && diagSwallow('09:2551', eRb6); }
        try { saveAutoRef(); syncAutoRefRow(); } catch (eRb7) { typeof diagSwallow === 'function' && diagSwallow('09:2552', eRb7); }
        try { saveAutoReloginCfg(); } catch (eRb8) { typeof diagSwallow === 'function' && diagSwallow('09:2553', eRb8); }
        try { saveAutoCkCfg(); } catch (eRb9) { typeof diagSwallow === 'function' && diagSwallow('09:2554', eRb9); }
        if (_snap.chatSessions && typeof chatSessions !== 'undefined' && Array.isArray(chatSessions)) {
          chatSessions.length = 0;
          _snap.chatSessions.forEach(function (s0) { chatSessions.push(s0); });
        }
        if (_snap.chatWsMemories && typeof chatWsMemories !== 'undefined' && chatWsMemories && typeof chatWsMemories === 'object') {
          Object.keys(chatWsMemories).forEach(function (k0) { delete chatWsMemories[k0]; });
          Object.assign(chatWsMemories, _snap.chatWsMemories);
        }
        if (_snap.chatWsMeta && typeof chatWsMeta !== 'undefined' && chatWsMeta && typeof chatWsMeta === 'object') {
          Object.keys(chatWsMeta).forEach(function (k0) { delete chatWsMeta[k0]; });
          Object.assign(chatWsMeta, _snap.chatWsMeta);
        }
        if (_snap.chatWorkspaces && typeof chatWorkspaces !== 'undefined' && Array.isArray(chatWorkspaces)) {
          chatWorkspaces.length = 0;
          _snap.chatWorkspaces.forEach(function (w0) { chatWorkspaces.push(w0); });
        }
        try {
          if (_snap.lsWsMeta === null) localStorage.removeItem('relayChatWsMeta_v1');
          else localStorage.setItem('relayChatWsMeta_v1', _snap.lsWsMeta);
          if (_snap.lsWsMem === null) localStorage.removeItem('relayChatWsMem_v1');
          else localStorage.setItem('relayChatWsMem_v1', _snap.lsWsMem);
        } catch (eRbWs) { typeof diagSwallow === 'function' && diagSwallow('09:rbWsLs', eRbWs); }
        saveStations('now');
        try { saveCkLedger(); } catch (eRb10) { typeof diagSwallow === 'function' && diagSwallow('09:2556', eRb10); }
        try { renderAll(null); } catch (eRb11) { typeof diagSwallow === 'function' && diagSwallow('09:2557', eRb11); }
        return true;
      } catch (eRb) { return false; }
    }
    var acctKeyRemap = Object.create(null);
    var stIdRemap = Object.create(null);
    var acctIdRemapBySt = Object.create(null);
    var vaultKeyRemap = Object.create(null);
    var vaultTargetAccts = Object.create(null);
    var vaultMap = (data.vault && typeof data.vault === 'object') ? data.vault : null;
    var vaultStageId = (typeof data.vaultStageId === 'string' && data.vaultStageId) ? data.vaultStageId : '';
    var trustedEncrypted = !!(importOpts.encrypted || vaultStageId);
    try {
    function applyAcctSensitive(dstSt, dstAcct, srcA) {
      if (!dstSt || !dstAcct || !srcA) return;
      var dstAk = acctKeyOf(dstSt, dstAcct);
      if (srcA.acctKey && typeof srcA.acctKey === 'string') acctKeyRemap[srcA.acctKey] = dstAk;
      if (srcA.cred && typeof srcA.cred === 'object') {
        var curC = getCredFor(dstSt, dstAcct) || {};
        var curKeys = keysOf(curC).slice();
        var _origKeyCount = curKeys.length;
        var curMeta = keyMetaOf(curC).slice();
        var mergedC;
        if (trustedEncrypted) {
          // Encrypted backup: whitelist safe credential fields (even when 0 passwords were saved)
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
        var _ck = credKeyOf(dstSt, dstAcct);
        if (_snap && !Object.prototype.hasOwnProperty.call(_snap.credEntries, _ck)) {
          try { _snap.credEntries[_ck] = Store.get(_ck); } catch (eSnapCred) { _snap.credEntries[_ck] = null; }
        }
        var _keysBefore = _origKeyCount;
        var _hadToken = !!(curC.token || curC.webToken);
        /* 推进 credGen 并摘除旧退出墓碑，防止导入后的凭据被后续 setCred 误判旧代次剥离；强制同步落盘 */
        var _freshImpObj = null;
        try {
          var _freshImpRaw = (typeof Store.getFresh === 'function') ? Store.getFresh(_ck) : Store.get(_ck);
          _freshImpObj = _freshImpRaw ? JSON.parse(_freshImpRaw) : null;
        } catch (eFrImp) { _freshImpObj = null; }
        var _baseImpGen = Math.max(
          Number(mergedC.credGen || 0) || 0,
          Number((_freshImpObj && _freshImpObj.credGen) || 0) || 0,
          Number((_freshImpObj && _freshImpObj.__authTombstoneGen) || 0) || 0
        );
        mergedC.credGen = _baseImpGen + 1;
        delete mergedC.__authTombstoneGen;
        delete mergedC.__authClearedAt;
        var _putImpRes = (typeof Store.putSync === 'function')
          ? Store.putSync(_ck, JSON.stringify(mergedC))
          : Store.put(_ck, JSON.stringify(mergedC));
        if (_putImpRes === false) throw new Error('备份导入凭据同步落盘失败');
        dstAcct.hasCred = !!(mergedC.token || keysOf(mergedC).length);
        /* P1 计数不虚报：真新增了密钥或补上令牌才计一组凭据 */
        if (keysOf(mergedC).length > _keysBefore || (!_hadToken && (mergedC.token || mergedC.webToken))) restoredCreds++;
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
      if (!item || !item.siteUrl || !item.name) { skippedSt++; return; }
      var org = originOf(item.siteUrl);
      if (!org) { skippedSt++; return; }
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
      var cleanProxy = trustedEncrypted ? sanitizeImportProxy(item.proxy) : null;
      /* P1 导入匹配不得并错站：origId 命中但域名不同（备份来自别站/
         站点已换域名）绝不合并凭据；仅同域名、名称不同也不合并
         （同域名多站/改名站并错的代价是密钥进错站），一律新建站。 */
      var exist = null;
      if (item.origId && typeof item.origId === 'string') {
        for (var k0 = 0; k0 < preExistingSts.length; k0++) {
          if (!matchedPreIds[preExistingSts[k0].id] && preExistingSts[k0].id === item.origId
              && originOf(preExistingSts[k0].siteUrl) === org) { exist = preExistingSts[k0]; break; }
        }
      }
      if (!exist) {
        var nameHits = [];
        for (var i = 0; i < preExistingSts.length; i++) {
          if (!matchedPreIds[preExistingSts[i].id] && originOf(preExistingSts[i].siteUrl) === org && preExistingSts[i].name === item.name) nameHits.push(preExistingSts[i]);
        }
        if (nameHits.length === 1) exist = nameHits[0];
      }
      if (exist) matchedPreIds[exist.id] = true;
      if (exist) {
        if (item.origId && typeof item.origId === 'string') stIdRemap[item.origId] = exist.id;
        if (cleanCkPage && !exist.ckPage) { exist.ckPage = cleanCkPage; if (typeof item.ckPageDefault === 'boolean') exist.ckPageDefault = item.ckPageDefault; }
        if (cleanKeyPage && !exist.keyPage) exist.keyPage = cleanKeyPage;
        if (item.ckBtnText && !exist.ckBtnText) exist.ckBtnText = String(item.ckBtnText).slice(0, 60);
        if (item.ckBtnSelector && !exist.ckBtnSelector) exist.ckBtnSelector = String(item.ckBtnSelector).slice(0, 200);
        var cleanImpSteps = normalizeCkSteps(item.ckSteps);
        if (cleanImpSteps.length && !hasCkSteps(exist)) exist.ckSteps = cleanImpSteps;
        var cleanImpAnc = normalizeCkAnchor(item.ckBtnAnchor);
        if (cleanImpAnc && !normalizeCkAnchor(exist.ckBtnAnchor)) exist.ckBtnAnchor = cleanImpAnc;
        if (cleanCkApi && !exist.ckApi) exist.ckApi = cleanCkApi;
        var _normCkDelay = function (v) { var n = Number(v); return (isFinite(n) && n > 0) ? Math.min(30, Math.round(n)) : undefined; };
        if (item.reloginCk) exist.reloginCk = true;
        var _impDelayE = _normCkDelay(item.ckDelaySec);
        if (_impDelayE > 0 && !(Number(exist.ckDelaySec) > 0)) exist.ckDelaySec = _impDelayE;
        if ((item.reloginMode === 'github' || item.reloginMode === 'linuxdo' || item.reloginMode === 'password') && !exist.reloginMode) exist.reloginMode = item.reloginMode;
        if (typeof item.visitCk === 'boolean' && exist.visitCk === undefined) exist.visitCk = item.visitCk;
        if (item.ckNeedVisible) exist.ckNeedVisible = true;
        if (ckApiFirstImportValue(item, exist)) exist.ckApiFirst = true; else delete exist.ckApiFirst;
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
        if (item.tzOffsetMin != null && isFinite(Number(item.tzOffsetMin)) && exist.tzOffsetMin == null) {
          var _tzE = Math.round(Number(item.tzOffsetMin));
          if (_tzE >= -720 && _tzE <= 840) exist.tzOffsetMin = _tzE;
        }
        var _impWsE = (typeof item.ckWindowStart === 'string' && /^\d{2}:\d{2}$/.test(item.ckWindowStart)) ? item.ckWindowStart : ((typeof item.ckWinStart === 'string' && /^\d{2}:\d{2}$/.test(item.ckWinStart)) ? item.ckWinStart : null);
        var _impWeE = (typeof item.ckWindowEnd === 'string' && /^\d{2}:\d{2}$/.test(item.ckWindowEnd)) ? item.ckWindowEnd : ((typeof item.ckWinEnd === 'string' && /^\d{2}:\d{2}$/.test(item.ckWinEnd)) ? item.ckWinEnd : null);
        if (_impWsE && !exist.ckWindowStart) exist.ckWindowStart = _impWsE;
        if (_impWeE && !exist.ckWindowEnd) exist.ckWindowEnd = _impWeE;
        if (item.knownPricePer1k != null && isFinite(Number(item.knownPricePer1k)) && Number(item.knownPricePer1k) >= 0 && exist.knownPricePer1k == null) exist.knownPricePer1k = Number(item.knownPricePer1k);
        if (item.gwPriorityWeight != null && isFinite(Number(item.gwPriorityWeight)) && exist.gwPriorityWeight == null) exist.gwPriorityWeight = Math.max(-1000, Math.min(1000, Math.round(Number(item.gwPriorityWeight))));
        if (item.starred === true) exist.starred = true;
        if (Array.isArray(item.tags) && item.tags.length && !(Array.isArray(exist.tags) && exist.tags.length)) {
          exist.tags = item.tags.map(function (t) { return String(t || '').trim().slice(0, 24); }).filter(Boolean).slice(0, 16);
        }
        // H-03: never overwrite existing station's proxy or customHeaders from backup import
        if (Array.isArray(item.accounts) && item.accounts.length) {
          var exAccts = ensureAccounts(exist);
          var prevActiveId = exist.activeAcctId;
          var matchedAcctIds = Object.create(null);
          var findByLabel = function (lbl) {
            var hits = [];
            for (var fi = 0; fi < exAccts.length; fi++) {
              if (!matchedAcctIds[exAccts[fi].id] && String(exAccts[fi].label || '主号').trim() === lbl) hits.push(exAccts[fi]);
            }
            /* P1 同名账号多个时不猜第一个（凭据并错号），新建账号承接 */
            return hits.length === 1 ? hits[0] : null;
          };
          var srcKeyOf = function (sa) {
            var ak0 = sa && sa.acctKey ? String(sa.acctKey).trim() : '';
            if (ak0) return ak0;
            var oi0 = sa && sa.origId ? String(sa.origId).trim() : '';
            return oi0 ? ((item.origId ? String(item.origId).trim() : org) + '|' + oi0) : '';
          };
          var pickImportTarget = function (sa, lbl, idx) {
            var sk = srcKeyOf(sa);
            var oid = sa && sa.origId ? String(sa.origId).trim() : '';
            var t = null;
            /* v10-B07: 优先按源账号强身份（importSrcKey / 同名同 id）一对一匹配，确保重复导入幂等且不破坏 B01 隔离 */
            if (sk) {
              for (var si = 0; si < exAccts.length; si++) {
                if (!matchedAcctIds[exAccts[si].id] && exAccts[si].importSrcKey === sk) { t = exAccts[si]; break; }
              }
            }
            if (!t && oid) {
              for (var oi = 0; oi < exAccts.length; oi++) {
                var candO = exAccts[oi];
                if (matchedAcctIds[candO.id]) continue;
                if ((candO.importSrcId && candO.importSrcId === oid && String(candO.label || '主号').trim() === lbl)
                    || (candO.id === oid && String(candO.label || '主号').trim() === lbl)) {
                  t = candO; break;
                }
              }
            }
            if (!t) t = findByLabel(lbl);
            if (!t && idx === 0 && exAccts.length === 1 && item.accounts.length === 1 && !matchedAcctIds[exAccts[0].id]) t = exAccts[0];
            if (!t) t = makeImportedSubAccount(exist, lbl);
            if (sk && !t.importSrcKey) t.importSrcKey = sk;
            if (oid && !t.importSrcId) t.importSrcId = oid;
            matchedAcctIds[t.id] = true;
            return t;
          };
          var exAcctIdMap = Object.create(null);
          for (var eai = 0; eai < item.accounts.length; eai++) {
            var srcA = item.accounts[eai] || {};
            var eLbl = String(srcA.label || '主号').trim().slice(0, 20) || '主号';
            var targetA = pickImportTarget(srcA, eLbl, eai);
            if (srcA.origId) exAcctIdMap[srcA.origId] = targetA.id;
            applyAcctSensitive(exist, targetA, srcA);
          }
          if (item.origId) acctIdRemapBySt[item.origId] = exAcctIdMap;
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
          ckPage: cleanCkPage, ckPageDefault: typeof item.ckPageDefault === 'boolean' ? item.ckPageDefault : undefined, keyPage: cleanKeyPage,
          ckBtnText: item.ckBtnText ? String(item.ckBtnText).slice(0, 60) : null,
          ckBtnSelector: item.ckBtnSelector ? String(item.ckBtnSelector).slice(0, 200) : null,
          ckSteps: (function () { var s = normalizeCkSteps(item.ckSteps); return s.length ? s : null; })(),
          ckBtnAnchor: normalizeCkAnchor(item.ckBtnAnchor) || null,
          ckApi: cleanCkApi,
          reloginCk: !!item.reloginCk, reloginMode: (item.reloginMode === 'github' || item.reloginMode === 'linuxdo' || item.reloginMode === 'password') ? item.reloginMode : undefined, visitCk: typeof item.visitCk === 'boolean' ? item.visitCk : undefined, ckNeedVisible: !!item.ckNeedVisible, ckApiFirst: ckApiFirstImportValue(item, null) ? true : undefined, ckDelaySec: (isFinite(Number(item.ckDelaySec)) && Number(item.ckDelaySec) > 0) ? Math.min(30, Math.round(Number(item.ckDelaySec))) : undefined,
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
          tzOffsetMin: (item.tzOffsetMin != null && isFinite(Number(item.tzOffsetMin)) && Number(item.tzOffsetMin) >= -720 && Number(item.tzOffsetMin) <= 840) ? Math.round(Number(item.tzOffsetMin)) : null,
          ckWindowStart: (typeof item.ckWindowStart === 'string' && /^\d{2}:\d{2}$/.test(item.ckWindowStart)) ? item.ckWindowStart : ((typeof item.ckWinStart === 'string' && /^\d{2}:\d{2}$/.test(item.ckWinStart)) ? item.ckWinStart : null),
          ckWindowEnd: (typeof item.ckWindowEnd === 'string' && /^\d{2}:\d{2}$/.test(item.ckWindowEnd)) ? item.ckWindowEnd : ((typeof item.ckWinEnd === 'string' && /^\d{2}:\d{2}$/.test(item.ckWinEnd)) ? item.ckWinEnd : null),
          knownPricePer1k: (item.knownPricePer1k != null && isFinite(Number(item.knownPricePer1k)) && Number(item.knownPricePer1k) >= 0) ? Number(item.knownPricePer1k) : null,
          gwPriorityWeight: (item.gwPriorityWeight != null && isFinite(Number(item.gwPriorityWeight))) ? Math.max(-1000, Math.min(1000, Math.round(Number(item.gwPriorityWeight)))) : null,
          starred: !!item.starred,
          tags: Array.isArray(item.tags) ? item.tags.map(function (t) { return String(t || '').trim().slice(0, 24); }).filter(Boolean).slice(0, 16) : null,
          customHeaders: null, hasSensitiveHeaders: false,
          proxy: cleanProxy, dataKind: 'none', checkin: item.checkinDisabled ? 'none' : 'pending', note: null,
          seed: null, extraRows: null, addedAt: Number(item.addedAt) || Date.now(),
          state: 'idle', live: null, models: null, quotaPerUnit: null
        };
        if (item.origId && typeof item.origId === 'string') stIdRemap[item.origId] = ns.id;
        ensureAccounts(ns);
        if (Array.isArray(item.accounts) && item.accounts.length) {
          var acctIdMap = Object.create(null);
          var stampNewSrc = function (dstA, sa) {
            var ak0 = sa && sa.acctKey ? String(sa.acctKey).trim() : '';
            var oi0 = sa && sa.origId ? String(sa.origId).trim() : '';
            var sk0 = ak0 || (oi0 ? ((item.origId ? String(item.origId).trim() : org) + '|' + oi0) : '');
            if (sk0) dstA.importSrcKey = sk0;
            if (oi0) dstA.importSrcId = oi0;
          };
          var mainA = item.accounts[0] || {};
          var mainLbl = String(mainA.label || '').trim();
          if (mainLbl) ns.accounts[0].label = mainLbl.slice(0, 20);
          stampNewSrc(ns.accounts[0], mainA);
          if (mainA.origId) acctIdMap[mainA.origId] = ns.accounts[0].id;
          applyAcctSensitive(ns, ns.accounts[0], mainA);
          for (var ai = 1; ai < item.accounts.length; ai++) {
            var subSrc = item.accounts[ai] || {};
            var subA = makeImportedSubAccount(ns, subSrc.label);
            stampNewSrc(subA, subSrc);
            if (subSrc.origId) acctIdMap[subSrc.origId] = subA.id;
            applyAcctSensitive(ns, subA, subSrc);
          }
          if (item.origId) acctIdRemapBySt[item.origId] = acctIdMap;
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
        if (trustedEncrypted && item.customHeaders) splitAndStoreStationCustomHeaders(ns, item.customHeaders);
        stations.push(ns);
        addedSt++;
      }
    });
    (function mergeImportedLedgerTransactionally() {
      var hasLgArr = Array.isArray(data.ledger) && data.ledger.length > 0;
      var hasAggSeen = !!(data.ledgerAgg && data.ledgerAgg.seen && typeof data.ledgerAgg.seen === 'object' && Object.keys(data.ledgerAgg.seen).length > 0);
      var hasAggDays = !!(data.ledgerAgg && data.ledgerAgg.days && typeof data.ledgerAgg.days === 'object' && Object.keys(data.ledgerAgg.days).length > 0);
      if (!hasLgArr && !hasAggSeen && !hasAggDays) return;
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
      /* v10-B02: 保留已有 ckLedgerAgg.days 归档历史基线，仅对确证新增/替换的 seen 记录做增量合并，
         绝不拿已裁剪的 seen 重建覆盖全部历史 days */
      var nextDays = {};
      var hasBaseDays = false;
      if (ckLedgerAgg && ckLedgerAgg.days && typeof ckLedgerAgg.days === 'object') {
        Object.keys(ckLedgerAgg.days).forEach(function (dkDay) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dkDay)) return;
          var bv = ckLedgerAgg.days[dkDay];
          if (!bv || typeof bv !== 'object') return;
          nextDays[dkDay] = {
            usd: isFinite(Number(bv.usd)) && Number(bv.usd) > 0 ? Number(Number(bv.usd).toFixed(6)) : 0,
            cnt: Math.max(0, Math.round(Number(bv.cnt) || 0)),
            allCnt: Math.max(0, Math.round(Number(bv.allCnt) || 0))
          };
          hasBaseDays = true;
        });
      }
      function applyAggDelta(oldRec, newRec) {
        if (oldRec && oldRec.day) {
          var ob = nextDays[oldRec.day];
          if (ob) {
            if (!oldRec.nonUsd && Number(oldRec.usd) > 0) {
              ob.usd = Math.max(0, Number(((ob.usd || 0) - Number(oldRec.usd)).toFixed(6)));
              ob.cnt = Math.max(0, (ob.cnt || 0) - 1);
            }
            ob.allCnt = Math.max(0, (ob.allCnt || 0) - 1);
          }
        }
        if (newRec && newRec.day) {
          var nb = nextDays[newRec.day];
          if (!nb) { nb = { usd: 0, cnt: 0, allCnt: 0 }; nextDays[newRec.day] = nb; }
          nb.allCnt = (nb.allCnt || 0) + 1;
          if (!newRec.nonUsd && Number(newRec.usd) > 0) {
            nb.usd = Number(((nb.usd || 0) + Number(newRec.usd)).toFixed(6));
            nb.cnt = (nb.cnt || 0) + 1;
          }
        }
      }
      var nextSeen = Object.create(null);
      var nextArchivedSeen = Object.create(null);
      function normAggSeenKey(rawK, dayStr) {
        var ekParts = String(rawK || '').split('|');
        var ekAcct = (ekParts.length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(ekParts[ekParts.length - 2]))
          ? ekParts.slice(0, -2).join('|')
          : (ekParts.length >= 2 ? ekParts.slice(0, -1).join('|') : (ekParts[0] || 'u'));
        return (ekAcct || 'u') + '|' + dayStr;
      }
      if (ckLedgerAgg && ckLedgerAgg.archivedSeen && typeof ckLedgerAgg.archivedSeen === 'object') {
        Object.keys(ckLedgerAgg.archivedSeen).forEach(function (ak0) {
          var av = ckLedgerAgg.archivedSeen[ak0];
          if (!av || typeof av.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(av.day)) return;
          var akNorm = normAggSeenKey(ak0, av.day);
          var aNonUsd = !!av.nonUsd;
          var aUsd = aNonUsd ? 0 : (isFinite(Number(av.usd)) && Number(av.usd) > 0 ? Number(av.usd) : 0);
          if (!nextArchivedSeen[akNorm] || (!aNonUsd && aUsd > (Number(nextArchivedSeen[akNorm].usd) || 0))) {
            nextArchivedSeen[akNorm] = { day: av.day, usd: aUsd, nonUsd: aNonUsd };
          }
        });
      }
      if (ckLedgerAgg && ckLedgerAgg.seen && typeof ckLedgerAgg.seen === 'object') {
        Object.keys(ckLedgerAgg.seen).forEach(function (ek) {
          var ev = ckLedgerAgg.seen[ek];
          if (!ev || typeof ev.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ev.day)) return;
          var ekNorm = normAggSeenKey(ek, ev.day);
          var nonUsd = !!ev.nonUsd;
          var usdV = nonUsd ? 0 : (isFinite(Number(ev.usd)) && Number(ev.usd) > 0 ? Number(ev.usd) : 0);
          var rec = { day: ev.day, usd: usdV, nonUsd: nonUsd };
          if (!nextSeen[ekNorm]) {
            nextSeen[ekNorm] = rec;
            if (!hasBaseDays) applyAggDelta(null, rec);
          } else if (usdV > (Number(nextSeen[ekNorm].usd) || 0)) {
            var prevS = nextSeen[ekNorm];
            nextSeen[ekNorm] = rec;
            if (!hasBaseDays) applyAggDelta(prevS, rec);
          }
        });
      }
      function ledgerEntryMeta(x) {
        if (!x || typeof x !== 'object' || typeof x.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x.day)) return null;
        var curIso = String(x.currency || (x.points ? 'PTS' : (x.tokens ? 'TOK' : 'USD'))).trim().toUpperCase();
        if (!/^[A-Z0-9_]{2,12}$/.test(curIso)) curIso = 'USD';
        var isNonUsd = !!(x.tokens || x.points || curIso !== 'USD');
        var usdOk = typeof x.usd === 'number' && isFinite(x.usd) && x.usd > 0;
        var origOk = typeof x.origAmt === 'number' && isFinite(x.origAmt) && x.origAmt > 0;
        if (isNonUsd) {
          if (!origOk && !usdOk) return null;
          return { isNonUsd: true, curIso: curIso, usdNum: 0, origAmt: origOk ? Number(x.origAmt) : Number(x.usd) };
        }
        if (!usdOk) return null;
        return { isNonUsd: false, curIso: 'USD', usdNum: Number(x.usd), origAmt: origOk ? Number(x.origAmt) : Number(x.usd) };
      }
      var seenLg = Object.create(null);
      ckLedger.forEach(function (x) {
        var xm = ledgerEntryMeta(x);
        if (!xm) return;
        var xDk = (x.acctKey || x.stId || x.stName || 'u') + '|' + x.day;
        if (x.acctKey) seenLg[x.acctKey + '|' + x.day + '|' + xm.curIso] = true;
        if (!nextSeen[xDk] || (!xm.isNonUsd && xm.usdNum > (Number(nextSeen[xDk].usd) || 0))) {
          var prevL = nextSeen[xDk] || null;
          var newL = { day: x.day, usd: xm.isNonUsd ? (prevL ? Number(prevL.usd) || 0 : 0) : xm.usdNum, nonUsd: prevL ? (prevL.nonUsd && xm.isNonUsd) : xm.isNonUsd };
          nextSeen[xDk] = newL;
          if (!hasBaseDays || !nextDays[x.day]) applyAggDelta(prevL, newL);
        }
      });
      var aggChanged = false;
      if (hasLgArr) {
        data.ledger.forEach(function (it) {
          var im = ledgerEntryMeta(it);
          if (!im) return;
          var newAk = remapLedgerAcctKey(it.acctKey, it.stId);
          var newStId = (it.stId && stIdRemap[it.stId]) ? stIdRemap[it.stId] : (it.stId || '');
          var dk = (newAk || newStId || it.stName || 'u') + '|' + it.day;
          var lgKey = newAk ? (newAk + '|' + it.day + '|' + im.curIso) : '';
          if (!(lgKey && seenLg[lgKey])) {
            if (lgKey) seenLg[lgKey] = true;
            var clonedLg = Object.assign({}, it, {
              id: genUniqueId('lg'), acctKey: newAk, stId: newStId,
              usd: im.usdNum, origAmt: im.origAmt, currency: im.curIso
            });
            ckLedger.push(clonedLg);
            restoredLedger++;
          }
          var existRec = nextSeen[dk] || nextArchivedSeen[dk];
          if (!existRec) {
            var addRec = { day: it.day, usd: im.usdNum, nonUsd: im.isNonUsd };
            nextSeen[dk] = addRec;
            applyAggDelta(null, addRec);
            aggChanged = true;
          } else if (!im.isNonUsd && im.usdNum > (Number(existRec.usd) || 0)) {
            var upRec = { day: it.day, usd: im.usdNum, nonUsd: false };
            if (nextSeen[dk]) nextSeen[dk] = upRec;
            else nextArchivedSeen[dk] = upRec;
            applyAggDelta(existRec, upRec);
            aggChanged = true;
          }
        });
      }
      if (hasAggSeen) {
        Object.keys(data.ledgerAgg.seen).forEach(function (rawDk) {
          var sv = data.ledgerAgg.seen[rawDk];
          if (!sv || typeof sv.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(sv.day)) return;
          var rawParts = rawDk.split('|');
          var rawAcctPart = (rawParts.length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(rawParts[rawParts.length - 2]))
            ? rawParts.slice(0, -2).join('|')
            : (rawParts.length >= 2 ? rawParts.slice(0, -1).join('|') : (rawParts[0] || ''));
          var mappedAcct = remapLedgerAcctKey(rawAcctPart, '');
          var normDk = (mappedAcct || rawAcctPart || 'u') + '|' + sv.day;
          var isNonUsd = !!sv.nonUsd;
          var usdNum = isNonUsd ? 0 : (isFinite(Number(sv.usd)) && Number(sv.usd) > 0 ? Number(sv.usd) : 0);
          var existS = nextSeen[normDk] || nextArchivedSeen[normDk];
          if (!existS) {
            var seenRec = { day: sv.day, usd: usdNum, nonUsd: isNonUsd };
            nextSeen[normDk] = seenRec;
            applyAggDelta(null, seenRec);
            aggChanged = true;
          } else if (!isNonUsd && usdNum > (Number(existS.usd) || 0)) {
            var upS = { day: sv.day, usd: usdNum, nonUsd: false };
            if (nextSeen[normDk]) nextSeen[normDk] = upS;
            else nextArchivedSeen[normDk] = upS;
            applyAggDelta(existS, upS);
            aggChanged = true;
          }
        });
      }
      if (data.ledgerAgg && data.ledgerAgg.archivedSeen && typeof data.ledgerAgg.archivedSeen === 'object') {
        Object.keys(data.ledgerAgg.archivedSeen).forEach(function (rawAk) {
          var asv = data.ledgerAgg.archivedSeen[rawAk];
          if (!asv || typeof asv.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(asv.day)) return;
          var rawPartsA = rawAk.split('|');
          var rawAcctA = (rawPartsA.length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(rawPartsA[rawPartsA.length - 2]))
            ? rawPartsA.slice(0, -2).join('|')
            : (rawPartsA.length >= 2 ? rawPartsA.slice(0, -1).join('|') : (rawPartsA[0] || ''));
          var mappedAcctA = remapLedgerAcctKey(rawAcctA, '');
          var normAk = (mappedAcctA || rawAcctA || 'u') + '|' + asv.day;
          var aNon = !!asv.nonUsd;
          var aUsd = aNon ? 0 : (isFinite(Number(asv.usd)) && Number(asv.usd) > 0 ? Number(asv.usd) : 0);
          var existA = nextSeen[normAk] || nextArchivedSeen[normAk];
          if (!existA) {
            var newA = { day: asv.day, usd: aUsd, nonUsd: aNon };
            nextArchivedSeen[normAk] = newA;
            if (!nextDays[asv.day]) applyAggDelta(null, newA);
            aggChanged = true;
          } else if (!aNon && aUsd > (Number(existA.usd) || 0)) {
            var upA = { day: asv.day, usd: aUsd, nonUsd: false };
            if (nextSeen[normAk]) nextSeen[normAk] = upA;
            else nextArchivedSeen[normAk] = upA;
            applyAggDelta(existA, upA);
            aggChanged = true;
          }
        });
      }
      if (hasAggDays) {
        Object.keys(data.ledgerAgg.days).forEach(function (impDay) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(impDay) || nextDays[impDay]) return;
          var idv = data.ledgerAgg.days[impDay];
          if (!idv || typeof idv !== 'object') return;
          var iUsd = isFinite(Number(idv.usd)) && Number(idv.usd) > 0 ? Number(Number(idv.usd).toFixed(6)) : 0;
          var iAll = Math.max(0, Math.round(Number(idv.allCnt) || 0));
          if (iUsd > 0 || iAll > 0) {
            nextDays[impDay] = { usd: iUsd, cnt: Math.max(0, Math.round(Number(idv.cnt) || 0)), allCnt: iAll };
            aggChanged = true;
          }
        });
      }
      if (restoredLedger || aggChanged) {
        ckLedgerAgg = { days: nextDays, seen: nextSeen, archivedSeen: nextArchivedSeen };
        if (restoredLedger) {
          ckLedger.sort(function (a, b) { return (a.at || 0) - (b.at || 0); });
          if (ckLedger.length > 2000) ckLedger = ckLedger.slice(-2000);
          if (!saveCkLedger()) throw new Error('签到账本保存失败');
        } else {
          if (!saveCkLedgerAgg()) throw new Error('签到账本索引保存失败');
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
        try { localStorage.setItem(TOOLS_CARD_LS, toolsLeftCard); } catch (eLc) { typeof diagSwallow === 'function' && diagSwallow('09:2901', eLc); }
      }
      if (data.prefs.uiCustom && typeof data.prefs.uiCustom === 'object' && typeof mirrorUiCustom !== 'undefined' && mirrorUiCustom) {
        var uic = data.prefs.uiCustom;
        if (uic.density === 'compact' || uic.density === 'standard' || uic.density === 'detailed') mirrorUiCustom.density = uic.density;
        if (typeof uic.showLiveHero === 'boolean') mirrorUiCustom.showLiveHero = uic.showLiveHero;
        if (typeof uic.showSearchBar === 'boolean') mirrorUiCustom.showSearchBar = uic.showSearchBar;
        if (Array.isArray(uic.hiddenTools)) mirrorUiCustom.hiddenTools = uic.hiddenTools.filter(function (x) { return ['spFetch','conn','models','keys'].indexOf(x) >= 0; }).slice(0, 4);
        if (Array.isArray(uic.pinnedTools)) mirrorUiCustom.pinnedTools = uic.pinnedTools.filter(function (x) { return ['spFetch','conn','models','keys'].indexOf(x) >= 0; }).slice(0, 4);
        if (typeof saveMirrorUiCustom === 'function') saveMirrorUiCustom();
      }
      if (data.prefs.alertPrefs && typeof data.prefs.alertPrefs === 'object') {
        var alp = data.prefs.alertPrefs;
        try {
          localStorage.setItem('jz_alert_prefs_v1', JSON.stringify({
            spikeWarn: alp.spikeWarn !== false,
            expireWarn: alp.expireWarn !== false
          }));
        } catch (eAlp) { typeof diagSwallow === 'function' && diagSwallow('09:alertPrefsImp', eAlp); }
      }
      if (typeof data.prefs.hapticEnabled === 'boolean') {
        var nextHaptic = data.prefs.hapticEnabled;
        var hapticNativeOk = true;
        if (window.MuseBridge && typeof MuseBridge.setHapticsEnabled === 'function') {
          try {
            if (MuseBridge.setHapticsEnabled(nextHaptic) === false) hapticNativeOk = false;
          } catch (eH2) {
            hapticNativeOk = false;
            typeof diagSwallow === 'function' && diagSwallow('09:2907', eH2);
          }
        }
        if (hapticNativeOk) {
          hapticEnabled = nextHaptic;
          try { localStorage.setItem('relayHaptics', hapticEnabled ? '1' : '0'); } catch (eH) { typeof diagSwallow === 'function' && diagSwallow('09:2905', eH); }
        } else {
          importWarnings.push('触感偏好未能同步到原生，已保持原设置');
        }
      }
      /* P1 明文备份改偏好未披露/越权：自动化开关（后台签到/自动刷新/
         自动重登/自动签到）只认加密备份，明文只恢复外观类偏好。 */
      if (trustedEncrypted && data.prefs.bgSchedCfg && typeof data.prefs.bgSchedCfg === 'object') {
        var bs = data.prefs.bgSchedCfg;
        bgSchedCfg.bgCheckin = !!bs.bgCheckin;
        bgSchedCfg.bgCheckinExplicit = !!bs.bgCheckinExplicit;
        bgSchedCfg.bgCheckinLegacy = !!bs.bgCheckinLegacy
          || (!('bgCheckinExplicit' in bs) && !bs.bgCheckin);
        bgSchedCfg.bgRefresh = !!bs.bgRefresh;
        bgSchedCfg.notify = bs.notify !== false;
        if (typeof bs.time === 'string' && /^\d{2}:\d{2}$/.test(bs.time)) bgSchedCfg.time = bs.time;
        bgSchedCfg.lowBalanceThreshold = Number(bs.lowBalanceThreshold) || 0;
        try { localStorage.setItem('relayBgSched', JSON.stringify(bgSchedCfg)); } catch (eB1) { typeof diagSwallow === 'function' && diagSwallow('09:2919', eB1); }
        if (window.MuseBridge && typeof MuseBridge.setBgSchedule === 'function') {
          try {
            var _impBgRes = MuseBridge.setBgSchedule(JSON.stringify(bgSchedCfg));
            if (_impBgRes === false && typeof pushLocalDiag === 'function') pushLocalDiag('bg-meta', '后台设置导入', 0, '导入的后台定时未落盘到原生层', 'WARN');
          } catch (eB2) {
            if (typeof pushLocalDiag === 'function') pushLocalDiag('bg-meta', '后台设置导入', 0, '导入的后台定时同步失败: ' + String(eB2), 'WARN');
          }
        }
      }
      if (trustedEncrypted && typeof data.prefs.autoRef === 'boolean') { autoRef.enabled = data.prefs.autoRef; saveAutoRef(); syncAutoRefRow(); }
      if (trustedEncrypted && typeof data.prefs.autoRelogin === 'boolean') { autoReloginCfg.enabled = data.prefs.autoRelogin; saveAutoReloginCfg(); }
      if (trustedEncrypted && data.prefs.autoCk && typeof data.prefs.autoCk === 'object') {
        autoCkCfg.enabled = data.prefs.autoCk.enabled !== false;
        if (data.prefs.autoCk.mode === 'open' || data.prefs.autoCk.mode === 'schedule') autoCkCfg.mode = data.prefs.autoCk.mode;
        if (typeof data.prefs.autoCk.time === 'string' && /^\d{2}:\d{2}$/.test(data.prefs.autoCk.time)) autoCkCfg.time = data.prefs.autoCk.time;
        saveAutoCkCfg();
      }
    }
    /* 批一: extras 恢复。失败只报部分完成, 不回滚站点。危险开关
       (shell/手机控制/工具免确认)一律重置, 导入后用户手动再开;
       网关启用只认加密备份, 且不绕应用锁(解锁后才自启)。 */
    var restoredExtras = [];
    var _deferredChatPersist = false;
    var _deferredWsMetaPersist = null;
    var _deferredWsMemPersistCount = 0;
    try {
      var ex = (data.extras && typeof data.extras === 'object') ? data.extras : null;
      if (ex) {
        if (ex.gatewayCfg && typeof ex.gatewayCfg === 'object') {
          var gwAllow = trustedEncrypted
            ? ['enabled','port','allowLan','lanTls','tlsFingerprint','apiKey','checkinAckKey','strategy','onlyVerified','affinity','failover','crossProtocol','autoContinue','connectTimeoutSec','firstByteTimeoutSec','idleTimeoutSec','bodyTimeoutSec','autoStart','logEnabled','bindHost','timeoutSec','maxBodyMb','corsOrigins','rateLimit','modelPolicies','clients']
            : ['port','lanTls','tlsFingerprint','strategy','onlyVerified','affinity','failover','crossProtocol','autoContinue','connectTimeoutSec','firstByteTimeoutSec','idleTimeoutSec','bodyTimeoutSec','logEnabled','timeoutSec','maxBodyMb','rateLimit','modelPolicies'];
          var gwIn = {};
          gwAllow.forEach(function (k) {
            if (!Object.prototype.hasOwnProperty.call(ex.gatewayCfg, k) || ex.gatewayCfg[k] === undefined) return;
            var gv = ex.gatewayCfg[k];
            if (['enabled','allowLan','lanTls','onlyVerified','affinity','failover','crossProtocol','autoContinue','autoStart','logEnabled'].indexOf(k) >= 0) {
              if (typeof gv === 'boolean') gwIn[k] = gv;
            } else if (k === 'port') {
              var gp2 = parseInt(gv, 10); if (gp2 >= 1024 && gp2 <= 65535) gwIn[k] = gp2;
            } else if (k === 'strategy') {
              if (['smart','cost','order','rotate'].indexOf(gv) >= 0) gwIn[k] = gv;
            } else if (/TimeoutSec$/.test(k)) {
              var gt = parseInt(gv, 10); if (isFinite(gt) && gt >= 0 && gt <= 3600) gwIn[k] = gt;
            } else if (k === 'tlsFingerprint' || k === 'apiKey') {
              if (typeof gv === 'string' && gv.length <= 512) gwIn[k] = gv;
            } else if (k === 'modelPolicies') {
              if (Array.isArray(gv)) {
                gwIn.modelPolicies = gv.filter(function (p) { return p && typeof p.modelPattern === 'string' && p.modelPattern.trim(); }).slice(0, 64).map(function (p) {
                  return {
                    modelPattern: String(p.modelPattern).trim().slice(0, 128),
                    strategy: ['smart','cost','order','rotate','priority','latency','stability','expiry'].indexOf(p.strategy) >= 0 ? p.strategy : 'smart',
                    preferredRoutes: Array.isArray(p.preferredRoutes) ? p.preferredRoutes.map(function (x) { return String(x || '').trim(); }).filter(Boolean).slice(0, 16) : []
                  };
                });
              }
            } else if (k === 'clients') {
              if (trustedEncrypted && Array.isArray(gv)) {
                gwIn.clients = gv.filter(function (c) { return c && typeof c.id === 'string' && c.id.trim() && typeof c.apiKey === 'string' && c.apiKey.trim().length >= 16; }).slice(0, 64).map(function (c) {
                  return {
                    id: String(c.id).trim().slice(0, 64),
                    name: String(c.name || c.id).trim().slice(0, 64),
                    apiKey: String(c.apiKey).trim().slice(0, 256),
                    revoked: !!c.revoked,
                    allowedModels: Array.isArray(c.allowedModels) ? c.allowedModels.map(function (x) { return String(x || '').trim(); }).filter(Boolean).slice(0, 64) : [],
                    budgetRequests: Math.max(0, parseInt(c.budgetRequests, 10) || 0),
                    budgetTokens: Math.max(0, parseInt(c.budgetTokens, 10) || 0),
                    reserveTokensPerReq: Math.max(100, parseInt(c.reserveTokensPerReq, 10) || 1000)
                  };
                });
              }
            } else if (k === 'checkinAckKey') {
              if (trustedEncrypted && typeof gv === 'string' && gv.length <= 256) gwIn[k] = gv;
            } else if (k === 'maxBodyMb') {
              var gmb = parseInt(gv, 10); if (isFinite(gmb) && gmb >= 1 && gmb <= 64) gwIn[k] = gmb;
            } else if (k === 'rateLimit') {
              var grl = parseInt(gv, 10); if (isFinite(grl) && grl >= 0 && grl <= 10000) gwIn[k] = grl;
            } else if (k === 'bindHost') {
              if (trustedEncrypted && (gv === '127.0.0.1' || gv === '0.0.0.0')) gwIn[k] = gv;
            } else if (k === 'corsOrigins') {
              if (trustedEncrypted && Array.isArray(gv)) {
                gwIn[k] = gv.filter(function (x) { return typeof x === 'string' && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(x.trim()); }).slice(0, 8);
              }
            }
          });
          if (!trustedEncrypted) {
            /* 明文不自动启用/开 LAN/恢复主密钥或客户端子密钥,但保留 lanTls+指纹,
               日后手动开 LAN 不降明文。 */
            gwIn.enabled = false;
            gwIn.allowLan = false;
            gwIn.autoStart = false;
            delete gwIn.apiKey;
            delete gwIn.checkinAckKey;
            delete gwIn.clients;
            delete gwIn.bindHost;
          }
          try {
            var prevGw = {};
            try { prevGw = JSON.parse(localStorage.getItem('relayLocalGwCfgV1') || '{}') || {}; } catch (eGwP) { typeof diagSwallow === 'function' && diagSwallow('09:2964', eGwP); }
            var mergedGw = Object.assign({}, prevGw, gwIn);
            delete mergedGw.apiKey; /* 主密钥、同步专用密钥与客户端子密钥只进加密库(saveGwCfg) */
            delete mergedGw.checkinAckKey;
            if (Array.isArray(mergedGw.clients)) {
              mergedGw.clients = mergedGw.clients.map(function (c) { var cc = Object.assign({}, c); delete cc.apiKey; return cc; });
            }
            localStorage.setItem('relayLocalGwCfgV1', JSON.stringify(mergedGw));
          } catch (eGwI) { typeof diagSwallow === 'function' && diagSwallow('09:2967', eGwI); }
          try {
            if (typeof gwCfg !== 'undefined') { Object.assign(gwCfg, gwIn); if (typeof saveGwCfg === 'function') saveGwCfg(); }
          } catch (eGwI2) { typeof diagSwallow === 'function' && diagSwallow('09:2970', eGwI2); }
          restoredExtras.push(trustedEncrypted ? '网关配置' : '网关基础配置（明文已清除局域网与密钥字段）');
          if (gwIn.enabled && typeof restoreGatewayAfterBoot === 'function') {
            try { restoreGatewayAfterBoot(); } catch (eGwI3) { typeof diagSwallow === 'function' && diagSwallow('09:2973', eGwI3); }
          }
        }
        if (ex.chatCfg && typeof ex.chatCfg === 'object') {
          var ccAllow = ['sysPrompt','temp','maxSteps','contConfirmSteps','autoCompact','autoSelectModel','autoModelName','autoStrategy','drawModel','customTools','autoSwitch','allowPaidFailover','backupModels','activeWsId','crossSessMemoryDefault','shareFullStationsCtx','cfgVer','systemPrompt','temperature','topP','maxTokens','stream','thinkLevel','defaultMode','autoTitle','webSearchEnable','searchEngine','fontSize','codeWrap','compactMode','sendOnEnter','voiceLang','ttsAuto','ttsRate','fallbackModels'];
          var ccIn = {};
          ccAllow.forEach(function (k) {
            if (!Object.prototype.hasOwnProperty.call(ex.chatCfg, k) || ex.chatCfg[k] === undefined) return;
            var v = ex.chatCfg[k];
            if (typeof v === 'string') ccIn[k] = v.slice(0, 8000);
            else if (typeof v === 'number' && isFinite(v)) ccIn[k] = v;
            else if (typeof v === 'boolean') ccIn[k] = v;
            else if (k === 'drawModel') {
              if (v === null) ccIn[k] = null;
              else if (v && typeof v === 'object' && !Array.isArray(v)) {
                ccIn[k] = {
                  stId: typeof v.stId === 'string' ? v.stId.slice(0, 128) : '',
                  acctId: typeof v.acctId === 'string' ? v.acctId.slice(0, 128) : 'default',
                  model: typeof v.model === 'string' ? v.model.slice(0, 160) : ''
                };
              }
            } else if (k === 'customTools' && Array.isArray(v)) {
              ccIn[k] = v.slice(0, 20).map(function (x) { return typeof x === 'string' ? x.slice(0, 64) : ''; }).filter(Boolean);
            } else if (k === 'backupModels' && Array.isArray(v)) {
              ccIn[k] = v.slice(0, 20).map(function (x) {
                if (typeof x === 'string') return x.slice(0, 160);
                if (x && typeof x === 'object' && typeof x.model === 'string') {
                  return {
                    stId: typeof x.stId === 'string' ? x.stId.slice(0, 128) : '',
                    acctId: typeof x.acctId === 'string' ? x.acctId.slice(0, 128) : 'default',
                    model: x.model.slice(0, 160)
                  };
                }
                return null;
              }).filter(Boolean);
            } else if (k === 'fallbackModels' && Array.isArray(v)) {
              ccIn[k] = v.slice(0, 20).map(function (x) { return typeof x === 'string' ? x.slice(0, 160) : ''; }).filter(Boolean);
            }
          });
          ccIn.shellEnable = false;
          ccIn.shellRoot = false;
          ccIn.shellAuto = false;
          ccIn.autoApply = false;
          ccIn.phoneControlEnable = false;
          ccIn.phoneControlAuto = false;
          ccIn.toolAutoApprove = null;
          try {
            var prevCc = {};
            try { prevCc = JSON.parse(localStorage.getItem('relayChatCfg_v3') || '{}') || {}; } catch (eCcP) { typeof diagSwallow === 'function' && diagSwallow('09:2995', eCcP); }
            var mergedCc = Object.assign({}, prevCc, ccIn);
            localStorage.setItem('relayChatCfg_v3', JSON.stringify(mergedCc));
          } catch (eCcI) { typeof diagSwallow === 'function' && diagSwallow('09:2998', eCcI); }
          try { if (typeof chatCfg !== 'undefined') Object.assign(chatCfg, ccIn); } catch (eCcI2) { typeof diagSwallow === 'function' && diagSwallow('09:2999', eCcI2); }
          /* 导入重置必须同步原生并中止在途危险任务,不留 JS 关/原生开分叉 */
          try {
            if (typeof _chatSessAutoApproveMap !== 'undefined') {
              Object.keys(_chatSessAutoApproveMap).forEach(function (kS) { delete _chatSessAutoApproveMap[kS]; });
            }
            if (typeof syncNativeShellPolicy === 'function') syncNativeShellPolicy(false, false);
            
          } catch (eCcSync) { typeof diagSwallow === 'function' && diagSwallow('09:importPolicySync', eCcSync); }
          restoredExtras.push('聊天配置（危险开关已重置并同步原生、在途 Shell 已中止）');
        }
        if (Array.isArray(ex.chatSessions) && ex.chatSessions.length
            && typeof chatSessions !== 'undefined' && Array.isArray(chatSessions)) {
          /* B1 / P0-01：确保已完成纯只读 hydrate（无副作用，不新建空白会话、不提前落盘），且合并导入绝不触发全局 prune */
          var byId = {};
          chatSessions.forEach(function (s) { if (s && s.id) byId[s.id] = s; });
          var VALID_ROLES = { user: 1, assistant: 1, system: 1, tool: 1 };
          var VALID_MODES = { chat: 1, task: 1, continuous: 1 };
          function remapImportedChatStId(rawSid) {
            var sid0 = String(rawSid || '').trim();
            if (!sid0) return '';
            var mapped = stIdRemap[sid0] || sid0;
            return mapped.slice(0, 128);
          }
          function remapImportedChatAcctId(rawSid, rawAid) {
            var sid0 = String(rawSid || '').trim();
            var aid0 = String(rawAid || '').trim();
            if (!aid0) return '';
            var mapForSt = sid0 ? acctIdRemapBySt[sid0] : null;
            if (mapForSt && mapForSt[aid0]) return String(mapForSt[aid0]).slice(0, 128);
            var akOld = sid0 ? (sid0 + '__' + aid0) : '';
            if (akOld && acctKeyRemap[akOld]) {
              var mappedAk = String(acctKeyRemap[akOld]);
              var sepA = mappedAk.indexOf('__');
              if (sepA > 0) return mappedAk.slice(sepA + 2).slice(0, 128);
            }
            return aid0.slice(0, 128);
          }
          function sanitizeChatMsg(m) {
            if (!m || typeof m !== 'object') return null;
            var role = String(m.role || '').trim();
            if (!VALID_ROLES[role]) return null;
            var outM = {
              role: role,
              content: typeof m.content === 'string' ? m.content.slice(0, 200000) : ''
            };
            if (typeof m.id === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(m.id)) outM.id = m.id;
            if (typeof m.ts === 'number' && isFinite(m.ts)) outM.ts = m.ts;
            if (typeof m.time === 'number' && isFinite(m.time)) outM.time = m.time;
            if (typeof m.at === 'number' && isFinite(m.at)) outM.at = m.at;
            if (typeof m.stId === 'string') outM.stId = remapImportedChatStId(m.stId);
            if (typeof m.stName === 'string') outM.stName = m.stName.slice(0, 160);
            if (typeof m.model === 'string') outM.model = m.model.slice(0, 160);
            if (typeof m.thinking === 'string') outM.thinking = m.thinking.slice(0, 100000);
            if (typeof m.reasoning === 'string') outM.reasoning = m.reasoning.slice(0, 100000);
            if (typeof m.error === 'string') outM.error = m.error.slice(0, 2000);
            if (typeof m.aborted === 'boolean') outM.aborted = m.aborted;
            return outM;
          }
          var mergedSess = 0, truncMsgSess = 0;
          ex.chatSessions.forEach(function (s) {
            if (!s || typeof s !== 'object') return;
            var rawId = String(s.id || '').trim();
            if (!rawId) return;
            var safeId = /^[A-Za-z0-9._:-]{1,128}$/.test(rawId)
              ? rawId
              : ('imp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8));
            var rawStId = typeof s.stId === 'string' ? s.stId : (typeof s.stationId === 'string' ? s.stationId : '');
            var mappedStId = remapImportedChatStId(rawStId);
            var mappedAcctId = remapImportedChatAcctId(rawStId, typeof s.acctId === 'string' ? s.acctId : '');
            var safeMode = (typeof s.mode === 'string' && VALID_MODES[s.mode]) ? s.mode : (s.agentMode === false ? 'chat' : 'task');
            /* P1-03：单会话超过 2000 条时保留最新 2000 条并显式告警，不再静默截丢最新消息 */
            var rawMsgs = Array.isArray(s.messages) ? s.messages : [];
            if (rawMsgs.length > 2000) truncMsgSess++;
            var safeMsgs = rawMsgs.slice(-2000).map(sanitizeChatMsg).filter(Boolean);
            var safeSess = {
              id: safeId,
              title: typeof s.title === 'string' ? s.title.slice(0, 200) : '',
              wsId: typeof s.wsId === 'string' ? s.wsId.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 128) : '',
              stId: mappedStId,
              stationId: mappedStId,
              acctId: mappedAcctId,
              model: typeof s.model === 'string' ? s.model.slice(0, 160) : '',
              mode: safeMode,
              agentMode: safeMode !== 'chat',
              thinkLevel: typeof s.thinkLevel === 'string' ? s.thinkLevel.slice(0, 32) : '',
              thinkingLevel: typeof s.thinkingLevel === 'string' ? s.thinkingLevel.slice(0, 32) : (typeof s.thinkLevel === 'string' ? s.thinkLevel.slice(0, 32) : ''),
              webSearch: !!s.webSearch,
              drawRatio: typeof s.drawRatio === 'string' ? s.drawRatio.slice(0, 32) : '',
              messages: safeMsgs,
              createdAt: Number(s.createdAt) || Date.now(),
              updatedAt: Number(s.updatedAt) || Date.now(),
              pinned: !!s.pinned
            };
            var cur = byId[safeId];
            if (!cur) { chatSessions.push(safeSess); byId[safeId] = safeSess; mergedSess++; }
            else if ((Number(safeSess.updatedAt) || 0) > (Number(cur.updatedAt) || 0)) {
              chatSessions[chatSessions.indexOf(cur)] = safeSess; byId[safeId] = safeSess; mergedSess++;
            }
          });
          if (truncMsgSess > 0) importWarnings.push('有 ' + truncMsgSess + ' 个聊天会话超过 2000 条消息，已保留最新 2000 条');
          if (mergedSess) {
            _deferredChatPersist = true;
            restoredExtras.push('聊天会话 ' + mergedSess + ' 个');
          }
        }
        if (ex.wsMeta && typeof ex.wsMeta === 'object') {
          try {
            var curMeta = {};
            try { curMeta = JSON.parse(localStorage.getItem('relayChatWsMeta_v1') || '{}') || {}; } catch (eM0) { typeof diagSwallow === 'function' && diagSwallow('09:3067', eM0); }
            Object.keys(ex.wsMeta).forEach(function (k) {
              var sk = String(k || '').replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 128);
              if (!sk || curMeta[sk]) return;
              var mv = ex.wsMeta[k];
              if (!mv || typeof mv !== 'object') return;
              var safeM = {};
              if (typeof mv.lastSessId === 'string') safeM.lastSessId = mv.lastSessId.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 128);
              if (typeof mv.name === 'string') safeM.name = mv.name.slice(0, 120);
              if (typeof mv.note === 'string') safeM.note = mv.note.slice(0, 2000);
              if (typeof mv.updatedAt === 'number' && isFinite(mv.updatedAt)) safeM.updatedAt = mv.updatedAt;
              curMeta[sk] = safeM;
            });
            _deferredWsMetaPersist = curMeta;
            if (typeof chatWsMeta !== 'undefined') Object.assign(chatWsMeta, curMeta);
          } catch (eMetaI) { typeof diagSwallow === 'function' && diagSwallow('09:3082', eMetaI); }
        }
        if (trustedEncrypted && ex.wsMemories && typeof ex.wsMemories === 'object') {
          try {
            /* P1-04：兼容实际导出的 {enabled, items, peerClearedAt} 对象结构与旧版字符串，按实际恢复条数汇报 */
            var baseMemObj = (typeof chatWsMemories !== 'undefined' && chatWsMemories && typeof chatWsMemories === 'object') ? chatWsMemories : {};
            Object.keys(ex.wsMemories).forEach(function (k) {
              var sk = String(k || '').replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 128);
              if (!sk) return;
              var val = ex.wsMemories[k];
              if (val && typeof val === 'object' && !Array.isArray(val) && Array.isArray(val.items)) {
                var dstB = (baseMemObj[sk] && typeof baseMemObj[sk] === 'object' && Array.isArray(baseMemObj[sk].items))
                  ? baseMemObj[sk]
                  : { enabled: typeof val.enabled === 'boolean' ? val.enabled : true, items: [], peerClearedAt: Number(val.peerClearedAt) || 0 };
                var seenTx = {};
                dstB.items.forEach(function (it0) { if (it0 && it0.text) seenTx[String(it0.text).trim()] = true; });
                var addedItems = 0;
                val.items.slice(0, 200).forEach(function (it) {
                  if (!it || typeof it !== 'object' || typeof it.text !== 'string') return;
                  var txClean = it.text.replace(/\s+/g, ' ').trim().slice(0, 180);
                  if (!txClean || seenTx[txClean]) return;
                  seenTx[txClean] = true;
                  dstB.items.push({
                    id: (typeof it.id === 'string' && it.id) ? it.id.slice(0, 64) : ('mem_imp_' + Date.now().toString(36) + '_' + addedItems),
                    text: txClean,
                    at: Number(it.at) || Date.now(),
                    source: typeof it.source === 'string' ? it.source.slice(0, 64) : 'backup'
                  });
                  addedItems++;
                });
                if (addedItems > 0 || !baseMemObj[sk]) {
                  baseMemObj[sk] = dstB;
                  _deferredWsMemPersistCount += Math.max(1, addedItems);
                }
              } else if (typeof val === 'string' && val.trim()) {
                var dstS = (baseMemObj[sk] && typeof baseMemObj[sk] === 'object' && Array.isArray(baseMemObj[sk].items))
                  ? baseMemObj[sk]
                  : { enabled: true, items: [] };
                var lineTx = val.trim().slice(0, 180);
                if (!dstS.items.some(function (x) { return x && x.text === lineTx; })) {
                  dstS.items.push({ id: 'mem_imp_str_' + Date.now().toString(36), text: lineTx, at: Date.now(), source: 'backup' });
                  baseMemObj[sk] = dstS;
                  _deferredWsMemPersistCount++;
                }
              }
            });
          } catch (eMemI) { typeof diagSwallow === 'function' && diagSwallow('09:3094', eMemI); }
        }
        if (Array.isArray(ex.workspaces) && ex.workspaces.length
            && typeof chatWorkspaces !== 'undefined' && Array.isArray(chatWorkspaces)) {
          var wsIds = {};
          chatWorkspaces.forEach(function (w) { if (w && w.id) wsIds[w.id] = true; });
          var addedWs = 0;
          ex.workspaces.forEach(function (w) {
            if (!w || typeof w !== 'object') return;
            var wid = String(w.id || '').replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 128);
            if (!wid || wsIds[wid]) return;
            var c = {
              id: wid,
              name: typeof w.name === 'string' ? w.name.slice(0, 120) : wid,
              createdAt: Number(w.createdAt) || Date.now(),
              updatedAt: Number(w.updatedAt) || Date.now()
            };
            if (typeof w.note === 'string') c.note = w.note.slice(0, 2000);
            if (typeof w.icon === 'string') c.icon = w.icon.slice(0, 32);
            if (typeof w.color === 'string') c.color = w.color.slice(0, 32);
            if (typeof w.pinned === 'boolean') c.pinned = w.pinned;
            chatWorkspaces.push(c); wsIds[wid] = true; addedWs++;
          });
          if (addedWs) restoredExtras.push('工作区元数据 ' + addedWs + ' 个（文件须另用 ZIP 导入）');
        }
      }
    } catch (eExtras) { importWarnings.push('网关/聊天/工作区 extras 恢复失败'); }
    if (saveStations('now') === false) throw new Error('站点数据保存失败');
    /* P0-01 & P0-02：站点落盘确认后再持久化聊天会话、工作区元数据与工作区记忆，且导入合并绝不全局 prune */

    if (_deferredWsMetaPersist) {
      try { localStorage.setItem('relayChatWsMeta_v1', JSON.stringify(_deferredWsMetaPersist)); }
      catch (eMetaPost) { importWarnings.push('工作区元数据保存失败'); }
    }
    if (_deferredWsMemPersistCount > 0) {
      var memOk = true;
      try {
        localStorage.setItem('relayChatWsMem_v1', JSON.stringify((typeof chatWsMemories !== 'undefined' && chatWsMemories) || {}));
      } catch (eMemPost) { memOk = false; }
      if (memOk) restoredExtras.push('工作区记忆 ' + _deferredWsMemPersistCount + ' 条');
      else importWarnings.push('工作区记忆落盘失败');
    }
    /* 保险库密码/Cookie 是原生侧不可回滚写入，放在站点落盘成功之后；
       它们失败只报部分完成，不回滚已落盘的站点（也不会假报全完成）。 */
    if (vaultStageId && window.MuseBridge && typeof MuseBridge.applyStagedVault === 'function') {
      try {
        var appliedCnt = Number(MuseBridge.applyStagedVault(vaultStageId, JSON.stringify(vaultKeyRemap))) || 0;
        var stagedKeys = Array.isArray(data.vaultKeys) ? data.vaultKeys : Object.keys(vaultKeyRemap);
        var expectPw = stagedKeys.filter(function (srcVk) { return !!vaultKeyRemap[srcVk]; }).length;
        restoredPw = appliedCnt;
        if (appliedCnt > 0 && appliedCnt >= expectPw) {
          stagedKeys.forEach(function (srcVk) {
            var dstVk = vaultKeyRemap[srcVk];
            if (dstVk && vaultTargetAccts[dstVk]) vaultTargetAccts[dstVk].hasPw = true;
          });
        } else if (expectPw > 0) {
          /* P1 密码只恢复了一部分：不把全部账号标 hasPw，如实报部分完成 */
          importWarnings.push('登录密码仅恢复 ' + appliedCnt + '/' + expectPw + ' 组，其余需重新登录');
        }
        if (appliedCnt > 0) stations.forEach(function (st) { hydrateAccountToStation(st, activeAcctOf(st)); });
      } catch (eSv) { importWarnings.push('登录密码恢复失败，需重新登录'); }
    }
    if (trustedEncrypted && data.cookies && typeof data.cookies === 'object' && window.MuseBridge && typeof MuseBridge.importSensitiveCookies === 'function') {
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
              /* P1 Cookie 账号键映射不到就丢弃，绝不回退旧键并错账号 */
              var newAk = acctKeyRemap[oldAk];
              if (!newAk) return;
              remappedCookies.acct['ck|' + ckOrg + '|' + newAk] = srcAcctCk[k];
            }
          }
        });
        if (allowedOrgs.length) MuseBridge.importSensitiveCookies(JSON.stringify(remappedCookies));
      } catch (eCk) { importWarnings.push('Cookie 恢复失败，需重新登录'); }
    }
    if (window.MirrorDb && typeof window.MirrorDb.syncAfterRestore === 'function') {
      try { window.MirrorDb.syncAfterRestore(stations, ckLedger, ckLedgerAgg); }
      catch (eDbRes) { importWarnings.push('数据库同步失败，重启后请核对站点列表'); }
    }
    syncNativeProxyMap();
    syncNativeMetaToAndroid(true);
    closeBackupSheet();
    renderAll(null);
    var summary = ['新增 ' + addedSt + ' 家', '更新 ' + updatedSt + ' 家'];
    if (skippedSt) summary.push('跳过不合法 ' + skippedSt + ' 家');
    if (restoredCreds) summary.push('凭据 ' + restoredCreds + ' 组');
    if (restoredPw) summary.push('密码 ' + restoredPw + ' 组');
    if (restoredLedger) summary.push('账本 ' + restoredLedger + ' 笔');
    if (typeof restoredExtras !== 'undefined' && restoredExtras.length) summary.push(restoredExtras.join('、'));
    if (importWarnings.length) {
      doHaptic('warn');
      setBackupFileNote('⚠ 导入部分完成：' + summary.join('，') + '；' + importWarnings.join('；'), 'warn');
      tipMsg('导入部分完成 · ' + importWarnings.join('；'), 4200);
    } else {
      doHaptic('success');
      tipMsg((fileName ? '文件导入完成 · ' : '导入完成 · ') + summary.join('，'));
    }
    return { ok: !importWarnings.length, partial: !!importWarnings.length,
      added: addedSt, updated: updatedSt, skipped: skippedSt,
      creds: restoredCreds, passwords: restoredPw, ledger: restoredLedger,
      warnings: importWarnings };
    } catch (eImport) {
      /* P1 半途失败：整体回滚并如实报失败，计数不再虚报完成 */
      var rolled = rollbackImport();
      closeBackupSheet();
      doHaptic('warn');
      var failMsg = '导入失败' + (rolled ? '，已回滚到导入前状态，未改动数据' : '，且回滚未完全成功，请核对站点列表')
        + '：' + String((eImport && eImport.message) || eImport || '未知错误');
      setBackupFileNote('✕ ' + failMsg, 'err');
      tipMsg(failMsg, 4200);
      return { ok: false, error: failMsg, rolledBack: rolled };
    }
  }


  /* 批二·选文件杀进程认领：原生已把所选文件处理完并暂存结果,
     原回调注册表已随页面重建消失, 按 kind 路由如实呈现。 */
  function claimPendingPickerResult() {
    if (!window.MuseBridge || typeof MuseBridge.claimPendingPicker !== 'function') return;
    if (typeof isAppLockedNow === 'function' && isAppLockedNow()) return;
    var stash = null;
    try { stash = parseJsonSafe(MuseBridge.claimPendingPicker() || ''); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('09:3221', e); }
    if (!stash || !stash.kind) return;
    var pl = stash.payload || {};
    if (stash.kind === 'pickBackup' && pl.ok && pl.content) {
      var parsed = (typeof safeJsonParseNoProto === 'function') ? safeJsonParseNoProto(pl.content || '') : parseJsonSafe(pl.content || '');
      if (parsed && Array.isArray(parsed.stations)) {
        if (pl.vaultStageId) parsed.vaultStageId = pl.vaultStageId;
        guardSensitiveAction('导入备份文件').then(function (okGuard) {
          if (okGuard) confirmAndImportBackup(parsed, pl.name || 'backup.json', {
            encrypted: !!parsed.vaultStageId, sourceLabel: '已恢复的选择文件', rawLen: (pl.content || '').length
          });
        });
        return;
      }
      tipMsg('已恢复上次选择的文件，但内容无法解析，未导入', 3600);
      return;
    }
    if (stash.kind === 'chatImages' && pl.ok && Array.isArray(pl.images) && pl.images.length
        && typeof chatAttachedImages !== 'undefined') {
      pl.images.slice(0, Math.max(0, 4 - chatAttachedImages.length)).forEach(function (im) { chatAttachedImages.push(im); });
      
      tipMsg('已恢复上次选择的图片并附加');
      return;
    }
    if (stash.kind === 'fileChooser') {
      tipMsg(pl.ok ? ('上次选择的文件「' + (pl.name || '') + '」因应用重启未能附加，请重新选择') : '上次文件选择已取消', 3600);
      return;
    }
    if (pl.cancelled) { tipMsg('上次文件选择已取消'); return; }
    if (pl.ok) {
      tipMsg('已恢复并完成上次文件操作' + (pl.filename || pl.path || pl.name ? ('：' + (pl.filename || pl.path || pl.name)) : ''));
    } else {
      tipMsg('上次文件操作未完成：' + (pl.error || '未知错误'), 3600);
    }
  }
  setTimeout(function () { try { claimPendingPickerResult(); } catch (ePk2) { typeof diagSwallow === 'function' && diagSwallow('09:3257', ePk2); } }, 2500);
  setTimeout(function () {
    try {
      if (window.MuseBridge && typeof MuseBridge.isVaultSoftwareFallback === 'function' && MuseBridge.isVaultSoftwareFallback()) {
        if (!window.__vaultSwFallbackWarned) {
          window.__vaultSwFallbackWarned = true;
          tipMsg('系统 Keystore 异常，敏感凭据已自动降级为应用私有 AES-GCM 加密保护', 4800);
        }
      }
    } catch (eKsW) { typeof diagSwallow === 'function' && diagSwallow('09:3266', eKsW); }
  }, 2800);
