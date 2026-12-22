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
  function maybeAutoRefresh() {
    var targets = refreshTargets();
    if (!targets.length || refreshing) return Promise.resolve([]);
    refreshing = true;
    var rCtl = makeBatchAbort();
    _refreshAbort = rCtl;
    targets.forEach(function (st) { st.state = 'loading'; });
    refreshUiSync();
    return refreshPool(targets, 9, null, { abortCtl: rCtl, skipDroppedSession: true })
      .then(function (results) {
        refreshing = false;
        if (_refreshAbort === rCtl) _refreshAbort = null;
        refreshUiSync();
        if (results && results.indexOf('ok') >= 0) {
          autoRef.lastOkAt = Date.now();
          saveAutoRef();
          syncAutoRefRow();
        }
        return results;
      }).catch(function () {
        refreshing = false;
        if (_refreshAbort === rCtl) _refreshAbort = null;
        return [];
      });
  }
  /* v2.3.8 首开流程：先刷新 → 掉线站自动重登 → 复活站再刷新确认 →
     每日自动签到（后台静默）。边界：App 被完全关闭时什么都不跑，
     每日自动签到靠当天第一次打开触发——本机 WebView 应用的既定
     形态，没有系统级后台服务（见 v2.3.8 段头注）。 */
  async function startupFlow() {
    _startupRunning = true;
    try {
      try { if (typeof recoverPendingWebLogin === 'function') await recoverPendingWebLogin(); } catch (eRec) {}
      try { await maybeAutoRefresh(); } catch (e) {}
      try {
        var revivedIds = await kickAutoRelogin();
        if (revivedIds && revivedIds.length) refreshUiSync();
      } catch (e2) {}
      if (!_queuedShortcutAction) {
        try { await dailyAutoCheckin(); } catch (e3) {}
      }
      refreshUiSync();
    } finally {
      _startupRunning = false;
      flushQueuedShortcut();
    }
  }
  window.addEventListener('error', function (e) {
    try {
      var src = (e && e.filename ? String(e.filename).split('/').pop() : 'script') + ':' + ((e && e.lineno) || 0) + ':' + ((e && e.colno) || 0);
      var errObj = e && e.error;
      var detail = (errObj && errObj.stack) ? String(errObj.stack).replace(/\s+/g, ' ').slice(0, 380) : String((e && e.message) || 'Script error');
      pushLocalDiag('js-err', src, 0, detail, 'ERR');
    } catch (ex) {}
  });
  window.addEventListener('unhandledrejection', function (e) {
    try {
      var r = e && e.reason;
      var detail = (r && r.stack) ? String(r.stack).replace(/\s+/g, ' ').slice(0, 380) : String((r && r.message) || r || 'Unhandled promise rejection');
      pushLocalDiag('promise-err', 'unhandled', 0, detail, 'ERR');
    } catch (ex) {}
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
    playIntro();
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
      } catch (eSc) {}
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
      setTimeout(startupFlow, 120);
    }
  } catch (bootErr) {
    try {
      var bMsg = (bootErr && bootErr.stack) ? String(bootErr.stack).replace(/\s+/g, ' ').slice(0, 380) : String(bootErr);
      pushLocalDiag('boot-crash', 'init', 0, bMsg, 'CRASH');
    } catch (exB) {}
    var rootErr = document.getElementById('pagesRoot');
    if (rootErr && !rootErr.innerHTML) {
      rootErr.innerHTML = '<div style="padding:48px 20px;font-family:sans-serif;color:#d70015">' +
        '<h3>初始化异常</h3><p style="margin-top:8px;font-size:13px">' +
        esc(String(bootErr && (bootErr.message || bootErr))) + '</p></div>';
    }
  }



  /* ============================================================================
     v4.0.35 镜站全能工作台
     · OpenAI 官方原生持续推理通道（gpt-6.3-astra Responses API persistent deadline 24h + clock + background 异步轮询 + /cancel 远端止损 + 不兼容中转站自动回退本地持续模式）
     · 对话四级自愈 + 按 stationId::modelId 路由缓存 + 已吐字防重扣护栏
     · 自动故障转移 + 备用模型链 + 跨站上下文清洗 + 402/429 熔断器 + 本地断网快停
     · 原生文件 400ms 节流草稿 + 锚点断点续写 + 后台 Response ID 跨重启续轮询恢复
     · 三态模式：「对话」·「任务」·「持续」（前台服务保活 + 外置验收板 + 15步软阀 + 乒乓看门狗 + 插话队列）
     · 思考深度单轨映射 + 多模态识图（图文分离存储） + 消息工具栏 + 会话检索与 .md 导出
     ============================================================================ */
  function copyTextSilent(text) {
    var s = String(text || ''); if (!s) return Promise.resolve(false);
    function fallbackCopy() {
      try {
        var ta = document.createElement('textarea'); ta.value = s; ta.style.cssText = 'position:fixed;opacity:0;left:-9999px;top:0';
        document.body.appendChild(ta); ta.select(); var ok = document.execCommand('copy'); ta.remove(); return !!ok;
      } catch (e2) { return false; }
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try { return navigator.clipboard.writeText(s).then(function () { return true; }, function () { return fallbackCopy(); }); } catch (e) {}
    }
    return Promise.resolve(fallbackCopy());
  }
  function copyTextWithTip(text, okMsg) {
    return copyTextSilent(text).then(function (ok) { tipMsg(ok ? okMsg : '复制失败，请长按手动复制'); return ok; });
  }

  var CHAT_SESS_LS = 'relayChatSessions_v1';
  var CHAT_CFG_LS = 'relayChatCfg_v3';
  var CHAT_CONN_LS = 'relayChatConnectors_v2';
  var CHAT_WS_META_LS = 'relayChatWsMeta_v1';
  var CHAT_WS_MEM_LS = 'relayChatWsMem_v1';
  var CHAT_ROUTE_CACHE_LS = 'relayChatRouteCache_v1';
  var CHAT_PERSIST_COMPAT_LS = 'relayChatPersistCompat_v1';
  var CHAT_HEALTH_LS = 'relayChatModelHealth_v1';
  var CHAT_MODES = ['chat', 'task', 'continuous']; /* P1批二: 持续恢复第三态,此前被折叠成task致软阀/验收闭环全成死代码 */
  var CHAT_THINK_LEVELS = ['auto', 'off', 'low', 'medium', 'high', 'xhigh'];
  var CHAT_THINK_LABELS = { auto: '自动', off: '关闭', low: '低', medium: '中', high: '高', xhigh: '超高' };

  var chatCfg = {
    sysPrompt: '',
    temp: 0.2,
    maxSteps: 0,
    contConfirmSteps: 15,
    nativePersistent: true, // v4.0.35: 优先尝试 OpenAI 官方原生持续推理（gpt-6.3-astra）
    webSearch: false,
    autoCompact: true,
    toolAutoApprove: null, // P0: null=默认策略(高权限需确认/低风险自动); true=用户显式全免确认; false=全部需确认
    autoApply: false,
    shellEnable: false,
    shellRoot: false,
    shellAuto: false,
    thinkingLevel: 'auto',
    autoSelectModel: true,
    autoModelName: '',
    autoStrategy: 'balanced',
    drawModel: null,
    customTools: ['draw', 'img'],
    autoSwitch: true,
    allowPaidFailover: false,
    backupModels: [],
    activeWsId: 'ws_workstation',
    crossSessMemoryDefault: false,
    shareFullStationsCtx: false,
    phoneControlEnable: false,
    phoneControlAuto: false,
    cfgVer: 4068
  };
  try {
    var _cRaw = localStorage.getItem(CHAT_CFG_LS) || localStorage.getItem('relayChatCfg_v2') || localStorage.getItem('relayChatCfg_v1');
    if (_cRaw) {
      var _cp = safeJsonParseNoProto(_cRaw) || {};
      var oldVer = Number(_cp.cfgVer || 0);
      Object.assign(chatCfg, _cp);
      if (oldVer < 4034) {
        chatCfg.webSearch = false;
        if (chatCfg.autoSwitch == null) chatCfg.autoSwitch = true;
        if (chatCfg.contConfirmSteps == null) chatCfg.contConfirmSteps = 15;
        if (!chatCfg.thinkingLevel) chatCfg.thinkingLevel = 'auto';
        if (!Array.isArray(chatCfg.backupModels)) chatCfg.backupModels = [];
      }
      if (oldVer < 4035) {
        if (chatCfg.nativePersistent == null) chatCfg.nativePersistent = true;
      }
      if (oldVer < 4037) {
        if (chatCfg.autoSelectModel == null) chatCfg.autoSelectModel = true;
      }
      if (oldVer < 4039) {
        if (!chatCfg.autoStrategy) chatCfg.autoStrategy = 'balanced';
        if (chatCfg.drawModel === undefined) chatCfg.drawModel = null;
      }
      if (oldVer < 4042) {
        if (!Array.isArray(chatCfg.customTools)) chatCfg.customTools = ['draw', 'img'];
      }
      if (oldVer < 4048) {
        if (!chatCfg.activeWsId) chatCfg.activeWsId = 'ws_workstation';
        if (chatCfg.crossSessMemoryDefault == null) chatCfg.crossSessMemoryDefault = false;
        if (chatCfg.phoneControlEnable == null) chatCfg.phoneControlEnable = false;
        if (chatCfg.phoneControlAuto == null) chatCfg.phoneControlAuto = false;
      }
      if (oldVer < 4063) {
        if (chatCfg.shareFullStationsCtx == null) chatCfg.shareFullStationsCtx = false;
        if (oldVer < 4062) chatCfg.phoneControlEnable = false;
        chatCfg.cfgVer = 4063;
        try { localStorage.setItem(CHAT_CFG_LS, JSON.stringify(chatCfg)); } catch (eMig63) {}
        try { localStorage.setItem(CHAT_CFG_LS, JSON.stringify(chatCfg)); } catch (eMig) {}
      }
      if (oldVer < 4065) {
        /* 安全修复(P1-3)：跨会话记忆旧默认全开且无开关，原文随故障转移发往各站。
           一次性改安全默认关，用户可在工作台设置里重新开启。 */
        chatCfg.crossSessMemoryDefault = false;
        chatCfg.cfgVer = 4065;
        try { localStorage.setItem(CHAT_CFG_LS, JSON.stringify(chatCfg)); } catch (eMig65) {}
      }
      if (oldVer < 4067) {
        if (chatCfg.autoModelName == null) chatCfg.autoModelName = '';
        chatCfg.nativePersistent = false;
        chatCfg.cfgVer = 4067;
        try { localStorage.setItem(CHAT_CFG_LS, JSON.stringify(chatCfg)); } catch (eMig67) {}
      }
      if (oldVer < 4068) {
        /* P0 安全修复：旧版 toolAutoApprove 默认 true 并被持久化，无法区分
           用户显式开启与默认值注入。一次性重置为默认策略(null)：高权限
           工具需确认，用户可在设置里重新显式开启全免确认。 */
        chatCfg.toolAutoApprove = null;
        chatCfg.cfgVer = 4068;
        try { localStorage.setItem(CHAT_CFG_LS, JSON.stringify(chatCfg)); } catch (eMig68) {}
      }
    }
  } catch (e) {}
  if (chatCfg.toolAutoApprove !== true && chatCfg.toolAutoApprove !== false) chatCfg.toolAutoApprove = null;
  if (CHAT_THINK_LEVELS.indexOf(chatCfg.thinkingLevel) < 0) chatCfg.thinkingLevel = 'auto';
  if (!Array.isArray(chatCfg.backupModels)) chatCfg.backupModels = [];
  function saveChatCfgOnly() { try { localStorage.setItem(CHAT_CFG_LS, JSON.stringify(chatCfg)); } catch (e) {} }
  function syncNativeShellPolicy(enable, allowRoot) {
    if (window.MuseBridge && typeof MuseBridge.setShellPolicy === 'function') {
      try { MuseBridge.setShellPolicy(!!enable, !!(enable && allowRoot)); } catch (e) {}
    }
  }
  function syncNativePhoneControlSwitch(enabled) {
    if (window.MuseBridge && typeof MuseBridge.setPhoneControlEnabled === 'function') {
      try { MuseBridge.setPhoneControlEnabled(!!enabled); } catch (e) {}
    }
  }
  /* N-01: native side gates Shell/root + phone-control enable behind
     biometric auth and reports the outcome here. On denial roll the
     frontend config + switches back so UI never claims a capability
     that native refused to enable. */
  window.__museNativePolicyResult = function (res) {
    try {
      if (!res || typeof res !== 'object') return;
      var kind = String(res.kind || '');
      if (res.ok) {
        if (kind === 'shell') {
          var se = document.getElementById('chatOptShellEnable'); if (se) se.checked = !!chatCfg.shellEnable;
          var sr = document.getElementById('chatOptShellRoot'); if (sr) sr.checked = !!chatCfg.shellRoot;
        } else if (kind === 'phone') {
          var pe = document.getElementById('chatOptPhoneEnable'); if (pe) pe.checked = !!chatCfg.phoneControlEnable;
        }
        return;
      }
      var why = res.error ? String(res.error) : '身份验证未通过，未开启';
      if (kind === 'shell') {
        chatCfg.shellEnable = false;
        chatCfg.shellRoot = false;
        saveChatCfgOnly();
        var se2 = document.getElementById('chatOptShellEnable'); if (se2) se2.checked = false;
        var sr2 = document.getElementById('chatOptShellRoot'); if (sr2) sr2.checked = false;
        tipMsg(why);
      } else if (kind === 'phone') {
        chatCfg.phoneControlEnable = false;
        saveChatCfgOnly();
        var pe2 = document.getElementById('chatOptPhoneEnable'); if (pe2) pe2.checked = false;
        if (typeof abortAllPhoneControlTasks === 'function') abortAllPhoneControlTasks('原生拒绝开启 Root 控屏');
        tipMsg(why);
      }
      if (typeof syncChatTopbar === 'function') syncChatTopbar();
    } catch (ePol) {}
  };
  if (!chatCfg.shellEnable) syncNativeShellPolicy(false, false);
  if (!chatCfg.phoneControlEnable) syncNativePhoneControlSwitch(false);
  function abortAllPhoneControlTasks(reason) {
    syncNativePhoneControlSwitch(false);
    if (window.MuseBridge && typeof MuseBridge.phoneCancelAll === 'function') {
      try { MuseBridge.phoneCancelAll(); } catch (e) {}
    }
    var killed = 0;
    try {
      Object.keys(_chatRunsBySessId || {}).forEach(function (sid) {
        var rc = _chatRunsBySessId[sid];
        if (!rc) return;
        var isPhoneTask = !!(rc._phoneFgStarted || rc.phoneControlApproved || rc._usedPhoneControl || rc._pendingPhoneScreen);
        if (!isPhoneTask) return;
        rc.phoneControlApproved = false;
        rc._phoneFgStarted = false;
        rc._pendingPhoneScreen = null;
        rc._phoneAbortedByDisable = true;
        rc.canContinue = false;
        rc.contApiMessages = null;
        if (rc.running) {
          killed++;
          stopChatRun(sid);
        }
      });
    } catch (eAb) {}
    if (typeof syncContinuousNativeService === 'function') syncContinuousNativeService(false);
    if (typeof renderChatCustomToolsBar === 'function') renderChatCustomToolsBar();
    if (killed > 0) tipMsg('🛑 已关闭 Root 控屏并立即强制中止 ' + killed + ' 个控屏任务');
  }
  function onPhoneControlToggleImmediate(checked) {
    chatCfg.phoneControlEnable = !!checked;
    saveChatCfgOnly();
    syncNativePhoneControlSwitch(chatCfg.phoneControlEnable);
    if (!chatCfg.phoneControlEnable) {
      abortAllPhoneControlTasks('用户立即关闭 Root 控屏');
    } else if (window.MuseBridge && typeof MuseBridge.setPhoneControlEnabled === 'function') {
      tipMsg('请完成身份验证以开启 Root 视觉控屏');
    } else {
      tipMsg('已开启 Root 视觉控屏');
    }
    if (typeof syncChatTopbar === 'function') syncChatTopbar();
  }

  var chatConnCfg = {
    activeTab: 'local',
    github: { baseUrl: 'https://api.github.com', repo: '', branch: 'main' },
    gitee: { baseUrl: 'https://gitee.com/api/v5', repo: '', branch: 'master' },
    gitlab: { baseUrl: 'https://gitlab.com', repo: '', branch: 'main' },
    gitea: { baseUrl: '', repo: '', branch: 'main' },
    custom: { name: '自定义平台', baseUrl: '' }
  };
  try {
    var _ccRaw = localStorage.getItem(CHAT_CONN_LS);
    if (_ccRaw) {
      var _ccP = JSON.parse(_ccRaw);
      if (_ccP && typeof _ccP === 'object') {
        ['github', 'gitee', 'gitlab', 'gitea', 'custom'].forEach(function (k) { if (_ccP[k]) Object.assign(chatConnCfg[k], _ccP[k]); });
        if (_ccP.activeTab) chatConnCfg.activeTab = _ccP.activeTab;
      }
    }
  } catch (e) {}
  function saveChatConnCfg() { try { localStorage.setItem(CHAT_CONN_LS, JSON.stringify(chatConnCfg)); } catch (e) {} }

  var chatSessions = [], activeChatId = null, chatWorkspaces = [], chatActiveWs = null;
  var chatWsFilesCache = [], chatPinnedFiles = [], chatAttachedFiles = [], chatAttachedImages = [];
  /* P1-20: 附件按会话分桶。全局量只是当前会话视图，切会话/工作区时先 stash
     旧会话、再 restore 新会话，各自保留不串台、不静默丢失成孤儿。 */
  var _attachBySessId = {};
  function stashCurrentAttachments(sessId) {
    var sid = sessId || activeChatId;
    if (!sid) return;
    _attachBySessId[sid] = { pinned: chatPinnedFiles.slice(), files: chatAttachedFiles.slice(), images: chatAttachedImages.slice() };
  }
  /* P1批二 附件串台: 异步选文件完成时按发起会话落桶,不落当前视图;
     发送后只清发起会话桶里已发送的快照项,不清切走后新会话的附件。 */
  function addAttachmentsToSession(sessId, kind, items) {
    var caps = { pinned: 8, files: 8, images: 6 };
    var cap = caps[kind] || 8, added = 0;
    if (!sessId || sessId === activeChatId) {
      var arr = kind === 'pinned' ? chatPinnedFiles : (kind === 'files' ? chatAttachedFiles : chatAttachedImages);
      (items || []).forEach(function (it) { if (arr.length < cap && arr.indexOf(it) < 0) { arr.push(it); added++; } });
      if (added && typeof syncChatPinnedChips === 'function') syncChatPinnedChips();
      return added;
    }
    if (!_attachBySessId[sessId]) _attachBySessId[sessId] = { pinned: [], files: [], images: [] };
    var bArr = _attachBySessId[sessId][kind] || (_attachBySessId[sessId][kind] = []);
    (items || []).forEach(function (it) { if (bArr.length < cap && bArr.indexOf(it) < 0) { bArr.push(it); added++; } });
    return added;
  }
  function clearSentAttachments(sessId, pinnedSnap, attachSnap, imgSnap) {
    function drop(arr, snap) { return (arr || []).filter(function (x) { return (snap || []).indexOf(x) < 0; }); }
    if (!sessId || sessId === activeChatId) {
      chatPinnedFiles = drop(chatPinnedFiles, pinnedSnap);
      chatAttachedFiles = drop(chatAttachedFiles, attachSnap);
      chatAttachedImages = drop(chatAttachedImages, imgSnap);
      if (typeof syncChatPinnedChips === 'function') syncChatPinnedChips();
      return;
    }
    var b = _attachBySessId[sessId];
    if (b) { b.pinned = drop(b.pinned, pinnedSnap); b.files = drop(b.files, attachSnap); b.images = drop(b.images, imgSnap); }
  }
  function restoreAttachmentsFor(sessId) {
    var b = (sessId && _attachBySessId[sessId]) || null;
    chatPinnedFiles = b ? b.pinned.slice() : [];
    chatAttachedFiles = b ? b.files.slice() : [];
    chatAttachedImages = b ? b.images.slice() : [];
    if (typeof syncChatPinnedChips === 'function') { try { syncChatPinnedChips(); } catch (e) {} }
  }
  /* P1-20: Git 暂存/文件树按工作区分桶，后台 Git 会话工具写入自己的桶，
     不污染当前视图工作区。全局量是当前 git 工作区的别名（同引用）。 */
  var _gitStateByWsId = {};
  function gitStateFor(ws) {
    var wid = (ws && ws.id) || '';
    if (!wid) return { staged: chatGitStaged, tree: chatGitTreeCache };
    if (!_gitStateByWsId[wid]) _gitStateByWsId[wid] = { staged: Object.create(null), tree: [] };
    return _gitStateByWsId[wid];
  }
  function stashCurrentGitState(wsId) {
    var wid = wsId || getCurrentWsId();
    if (!wid) return;
    var cur = chatActiveWs;
    if (cur && cur.kind === 'git' && cur.id === wid) {
      _gitStateByWsId[wid] = { staged: chatGitStaged, tree: chatGitTreeCache };
    }
  }
  function restoreGitStateFor(ws) {
    if (ws && ws.kind === 'git') {
      var st = gitStateFor(ws);
      chatGitStaged = st.staged; chatGitTreeCache = st.tree;
    }
  }
  /* v4.0.78：所有会话级模式只存会话对象，不再全局跟随（用户定：当前会话开什么模式就只能当前会话）。
     字段：mode/agentMode（运行模式）、pkMode/pkTargetB、drawRatio、webSearch、thinkingLevel，另 drawMode 见 v4.0.77 */
  function sessChatMode(s) { s = s || activeChatSess(); var m = s && s.mode; return CHAT_MODES.indexOf(m) >= 0 ? m : ((s && s.agentMode === false) ? 'chat' : 'task'); }
  function sessPkMode(s) { s = s || activeChatSess(); return !!(s && s.pkMode); }
  function setSessPkMode(v) { var s = activeChatSess(); if (s) { s.pkMode = !!v; saveChatSessions(); } }
  function sessPkTargetB(s) { s = s || activeChatSess(); return (s && s.pkTargetB && s.pkTargetB.model) ? s.pkTargetB : null; }
  function sessDrawRatio(s) { s = s || activeChatSess(); return (s && CHAT_DRAW_RATIOS.indexOf(s.drawRatio) >= 0) ? s.drawRatio : 'auto'; }
  function setSessDrawRatio(v) { var s = activeChatSess(); if (s) { s.drawRatio = v; if (v && v !== 'auto') s.lastDrawRatio = v; saveChatSessions(); } }
  /* v4.0.81：记住本会话上一张实际出图比例；auto 重画时沿用，不回 1:1 */
  function sessLastDrawRatio(s) {
    s = s || activeChatSess(); if (!s) return null;
    if (s.lastDrawRatio && s.lastDrawRatio !== 'auto' && CHAT_DRAW_RATIOS.indexOf(s.lastDrawRatio) >= 0) return s.lastDrawRatio;
    if (Array.isArray(s.messages)) {
      for (var i = s.messages.length - 1; i >= 0; i--) {
        var r = s.messages[i] && s.messages[i].drawRatioUsed;
        if (r && r !== 'auto' && CHAT_DRAW_RATIOS.indexOf(r) >= 0) return r;
      }
    }
    return null;
  }
  function rememberSessDrawRatio(s, ratio) {
    if (s && ratio && ratio !== 'auto' && CHAT_DRAW_RATIOS.indexOf(ratio) >= 0) { s.lastDrawRatio = ratio; saveChatSessions(s.wsId); }
  }
  function sessWebSearch(s) { s = s || activeChatSess(); return !!(s && s.webSearch); }
  function sessThinkLevel(s) { s = s || activeChatSess(); return (s && CHAT_THINK_LEVELS.indexOf(s.thinkingLevel) >= 0) ? s.thinkingLevel : 'auto'; }
  var chatGitTreeCache = [], chatGitStaged = {}, chatGitHeadSha = '', chatConnReposCache = {}, chatCurrentPlan = [];
  var chatMemWsFiles = {};
  var chatStreamCbs = {}, chatShellCbs = {}, chatWsCbs = {}, chatGhCbs = {};
  var chatSeq = 0;
  var chatPendingDraftBanner = null;
  var chatCircuitBreaker = {};
  var chatModelBreaker = {};
  var chatModelHealth = {};
  var drawModelHealth = {}; /* v4.0.70 画图专属健康（与聊天/探活结论分开存，互不覆盖） */
  var chatStationFailStreak = {};
  var chatRouteCache = {};
  var chatPersistCompatCache = {};
  try {
    var _hlRaw = localStorage.getItem(CHAT_HEALTH_LS);
    if (_hlRaw) {
      var _hlP = JSON.parse(_hlRaw);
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
    }
  } catch (eHl) {}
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
        try { window.MirrorDb.syncTelemetryAsync({ modelHealth: mhPayload }); } catch (eDbMh) {}
      }
      if (!(window.MirrorDb && typeof window.MirrorDb.isSqliteOnly === 'function' && window.MirrorDb.isSqliteOnly())) {
        localStorage.setItem(CHAT_HEALTH_LS, JSON.stringify(mhPayload));
      }
    } catch (e) {}
  }
  try {
    var _rcDb = (window.MirrorDb && typeof window.MirrorDb.hydrateRouteCache === 'function') ? window.MirrorDb.hydrateRouteCache() : null;
    if (_rcDb) { chatRouteCache = _rcDb; }
    else {
      var _rcRaw = localStorage.getItem(CHAT_ROUTE_CACHE_LS);
      if (_rcRaw) { var _rcP = JSON.parse(_rcRaw); if (_rcP && typeof _rcP === 'object') chatRouteCache = _rcP; }
    }
  } catch (eRc) {}
  try {
    var _pcRaw = localStorage.getItem(CHAT_PERSIST_COMPAT_LS);
    if (_pcRaw) { var _pcP = JSON.parse(_pcRaw); if (_pcP && typeof _pcP === 'object') chatPersistCompatCache = _pcP; }
  } catch (ePc) {}
  function saveChatRouteCache() {
    if (window.MirrorDb) window.MirrorDb.syncTelemetryAsync({ routeCache: chatRouteCache });
    if (!(window.MirrorDb && typeof window.MirrorDb.isSqliteOnly === 'function' && window.MirrorDb.isSqliteOnly())) {
      try { localStorage.setItem(CHAT_ROUTE_CACHE_LS, JSON.stringify(chatRouteCache)); } catch (e) {}
    }
  }
  function saveChatPersistCompatCache() { try { localStorage.setItem(CHAT_PERSIST_COMPAT_LS, JSON.stringify(chatPersistCompatCache)); } catch (e) {} }
  /* v4.0.83 健康/画图/路由缓存全部加载后清指向已删站点/账号/模型的条目并落盘 */
  try { pruneStaleModelRecords(); } catch (ePr2) {}

  function createBlankSessionRunState(sessId) {
    return {
      sessId: sessId || '',
      running: false, paused: false, aborted: false, runGen: 0, _abortWaiters: [],
      streamId: null, shellId: null, browserAbort: null,
      activeBgRespId: '', activeBgUrl: '', activeBgHeaders: null, activeBgDeadline: '',
      step: 0, maxSteps: 0, editedFiles: {}, statusText: '',
      pauseResolver: null, approvalResolver: null, approvalCardId: null,
      canContinue: false, contApiMessages: null, contAssistantMsg: null, contBaseSys: '', contSt: null, contCred: null, contModel: '', contMode: 'task', contAcct: null,
      pendingInterjections: [],
      autoRankedFallbacks: [],
      editingMsgIdx: -1
    };
  }
  var _chatRunsBySessId = {};
  var _continuousOwnerSessId = '';
  var chatWsMeta = {};
  var chatWsMemories = {};
  var _wsArchiveTimers = {};
  try {
    var _wmRaw = localStorage.getItem(CHAT_WS_META_LS);
    if (_wmRaw) { var _wmP = JSON.parse(_wmRaw); if (_wmP && typeof _wmP === 'object') chatWsMeta = _wmP; }
  } catch (eWm) {}
  try {
    var _mmDb = (window.MirrorDb && typeof window.MirrorDb.hydrateWsMemories === 'function') ? window.MirrorDb.hydrateWsMemories() : null;
    if (_mmDb) { chatWsMemories = _mmDb; }
    else {
      var _mmRaw = localStorage.getItem(CHAT_WS_MEM_LS);
      if (_mmRaw) { var _mmP = JSON.parse(_mmRaw); if (_mmP && typeof _mmP === 'object') chatWsMemories = _mmP; }
    }
  } catch (eMm) {}
  function saveChatWsMeta() { try { localStorage.setItem(CHAT_WS_META_LS, JSON.stringify(chatWsMeta)); } catch (e) {} }
  function saveChatWsMemories() {
    if (window.MirrorDb) window.MirrorDb.syncTelemetryAsync({ wsMemories: chatWsMemories });
    if (!(window.MirrorDb && typeof window.MirrorDb.isSqliteOnly === 'function' && window.MirrorDb.isSqliteOnly())) {
      try { localStorage.setItem(CHAT_WS_MEM_LS, JSON.stringify(chatWsMemories)); } catch (e) {}
    }
  }
  function getCurrentWsId() {
    if (chatActiveWs && chatActiveWs.id) return String(chatActiveWs.id);
    if (chatCfg && chatCfg.activeWsId) return String(chatCfg.activeWsId);
    return 'ws_workstation';
  }
  function getWorkspaceNameById(wsId) {
    var wid = String(wsId || 'ws_workstation');
    if (chatActiveWs && chatActiveWs.id === wid && chatActiveWs.name) return chatActiveWs.name;
    if (Array.isArray(chatWorkspaces)) {
      for (var i = 0; i < chatWorkspaces.length; i++) {
        if (chatWorkspaces[i] && chatWorkspaces[i].id === wid) return chatWorkspaces[i].name || '工作区';
      }
    }
    return wid === 'ws_workstation' ? '默认工作区' : wid;
  }
  function ensureWsMemoryBucket(wsId) {
    var wid = String(wsId || 'ws_workstation');
    if (!chatWsMemories[wid] || typeof chatWsMemories[wid] !== 'object') {
      chatWsMemories[wid] = { enabled: true, items: [] };
    }
    if (!Array.isArray(chatWsMemories[wid].items)) chatWsMemories[wid].items = [];
    if (typeof chatWsMemories[wid].enabled !== 'boolean') chatWsMemories[wid].enabled = true;
    return chatWsMemories[wid];
  }
  /* 安全修复(P1-3)：crossSessMemoryDefault 为总开关，默认关；关时任何工作区
     都不注入记忆/peer 原文。总开关开时再看各工作区自己的 enabled。 */
  function isWorkspaceMemoryEnabled(wsId) {
    if (!chatCfg || chatCfg.crossSessMemoryDefault !== true) return false;
    return !!ensureWsMemoryBucket(wsId).enabled;
  }
  /* 安全修复(P1-2)：记忆入库敏感过滤——密钥/令牌/密码类一律拒绝，
     长期记忆会随请求发往各站，绝不能存凭据。 */
  function isSensitiveMemoryText(text) {
    var t = String(text || '');
    if (!t) return false;
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(t)) return true;
    if (/\b(?:sk|pk|ak|rk|vk)-[A-Za-z0-9_\-]{10,}\b/.test(t)) return true;
    if (/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b|\bgithub_pat_[A-Za-z0-9_]{16,}\b/.test(t)) return true;
    if (/\bAKIA[0-9A-Z]{16}\b/.test(t)) return true;
    if (/\bBearer\s+[A-Za-z0-9._\-]{12,}/i.test(t)) return true;
    if (/(?:api[_\- ]?key|access[_\- ]?token|auth[_\- ]?token|secret|password|passwd|pwd|密钥|令牌|密码|口令|私钥)\s*(?:[:：=]|是|为)\s*\S{4,}/i.test(t)) return true;
    if (/\b[A-Za-z0-9_\-]{40,}\b/.test(t) && /[A-Za-z]/.test(t) && /[0-9]/.test(t)) return true;
    return false;
  }
  function addWorkspaceMemoryItem(wsId, text, sourceSessId, category) {
    var wid = String(wsId || 'ws_workstation');
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    var minLen = (category === 'manual') ? 1 : 3;
    if (!clean || clean.length < minLen) return false;
    if (isSensitiveMemoryText(clean)) return false;
    if (clean.length > 180) clean = clean.slice(0, 180);
    var bucket = ensureWsMemoryBucket(wid);
    var normNew = clean.toLowerCase().replace(/[\s，。、,.!！?？:：;；]+/g, '');
    if (!normNew) return false;
    for (var i = 0; i < bucket.items.length; i++) {
      var ex = bucket.items[i];
      if (!ex || !ex.text) continue;
      var normEx = String(ex.text).toLowerCase().replace(/[\s，。、,.!！?？:：;；]+/g, '');
      if (normEx === normNew || (normNew.length >= 8 && normEx.indexOf(normNew) >= 0)) {
        ex.at = Date.now();
        saveChatWsMemories();
        scheduleSaveWorkspaceArchive(wid);
        return false;
      }
    }
    bucket.items.unshift({
      id: genUniqueId('mem'),
      text: clean,
      category: category || 'fact',
      source: category || 'fact',
      sourceSessId: sourceSessId || '',
      at: Date.now()
    });
    if (bucket.items.length > 200) bucket.items = bucket.items.slice(0, 200);
    saveChatWsMemories();
    scheduleSaveWorkspaceArchive(wid);
    if (wid === getCurrentWsId()) syncChatMemBtnUi();
    return true;
  }
  function extractAndSaveWorkspaceMemories(wsId, sessId, userText, assistantText, opts) {
    var wid = String(wsId || 'ws_workstation');
    if (!isWorkspaceMemoryEnabled(wid)) return 0;
    var added = 0;
    var u = String(userText || '').trim();
    if (u) {
      // 1) Explicit "记住..." / "请记住..." / "以后..." / "偏好..." / "本项目..." statements
      var explicitRe = /(?:^|[。！？\n；;])\s*((?:请?记住|别忘了|以后(?:都|请)?|默认(?:使用|用|采用)|我(?:是|叫|做|在用|偏好|习惯|喜欢|需要|正在做|的项目)|本(?:项目|工作区|工程|应用|软件)(?:是|叫|用|采用|基于))[^。！？\n；;]{3,110})/g;
      var m;
      while ((m = explicitRe.exec(u)) !== null) {
        var fact = String(m[1] || '').replace(/^请?记住[：:，,\s]*/, '').trim();
        if (fact.length >= 4 && !isSensitiveMemoryText(fact)) {
          if (addWorkspaceMemoryItem(wid, fact, sessId, 'auto')) added++;
        }
      }
    }
    var a = String(assistantText || '');
    /* 安全修复(P1-2)：本轮读过联网/附件等不可信外部数据时，模型输出的
       <jz_memory> 可能源于注入指令，不自动入库；用户自己说的「记住」不受影响。 */
    if (a && !(opts && opts.untrustedSeen)) {
      var tagRe = /<jz_memory>([\s\S]*?)<\/jz_memory>/gi;
      var tm;
      while ((tm = tagRe.exec(a)) !== null) {
        var mf = String(tm[1] || '').trim();
        if (mf.length >= 4 && !isSensitiveMemoryText(mf)) {
          if (addWorkspaceMemoryItem(wid, mf, sessId, 'ai')) added++;
        }
      }
    }
    return added;
  }
  function buildWorkspaceMemoryPrompt(wsId, curSessId) {
    var wid = String(wsId || 'ws_workstation');
    if (!isWorkspaceMemoryEnabled(wid)) return '';
    var bucket = ensureWsMemoryBucket(wid);
    var wsName = getWorkspaceNameById(wid);
    var lines = [];
    var usedChars = 0;
    if (bucket.items.length) {
      lines.push('【当前工作区长期记忆（严格限定于「' + wsName + '」，禁止混入其他工作区）】');
      for (var i = 0; i < bucket.items.length && usedChars < 900; i++) {
        var it = bucket.items[i];
        if (!it || !it.text) continue;
        var srcMark = (it.source === 'ai' || it.category === 'ai') ? '[AI沉淀] ' : ((it.source === 'import' || it.category === 'import') ? '[导入] ' : '');
        var row = '- ' + srcMark + it.text;
        lines.push(row);
        usedChars += row.length;
      }
    }
    // Same-workspace peer session recent context (strictly filtered by s.wsId === wid, sorted by latest activity!)
    var peerClearedAt = Number(bucket.peerClearedAt) || 0;
    var peers = chatSessions
      .map(function (s, idx) { return { s: s, idx: idx }; })
      .filter(function (row) {
        var s = row.s;
        if (!(s && (s.wsId || 'ws_workstation') === wid && s.id !== curSessId && Array.isArray(s.messages) && s.messages.length > 0)) return false;
        /* 安全修复(P1-3)：清空记忆后，清空前已存在的 peer 会话脉络不再注入；
           仅清空之后产生的新消息才重新计入。 */
        if (peerClearedAt > 0) {
          var lastAt = 0;
          s.messages.forEach(function (pm) { if (pm && Number(pm.at) > lastAt) lastAt = Number(pm.at); });
          if (!(lastAt > peerClearedAt)) return false;
        }
        return true;
      })
      .sort(function (a, b) {
        var ta = Number(a.s.updatedAt || a.s.createdAt) || 0;
        var tb = Number(b.s.updatedAt || b.s.createdAt) || 0;
        return tb !== ta ? (tb - ta) : (a.idx - b.idx);
      })
      .slice(0, 3)
      .map(function (row) { return row.s; });
    if (peers.length) {
      var peerLines = [];
      var pChars = 0;
      peers.forEach(function (ps) {
        var lastU = '', lastA = '';
        for (var j = ps.messages.length - 1; j >= 0; j--) {
          var pm = ps.messages[j];
          if (!pm) continue;
          if (!lastA && pm.role === 'assistant' && pm.content) lastA = stripMarkdownToPlain(pm.content).replace(/\s+/g, ' ').slice(0, 120);
          if (!lastU && pm.role === 'user' && pm.content) lastU = String(pm.content).replace(/\s+/g, ' ').slice(0, 80);
          if (lastU && lastA) break;
        }
        if (lastU || lastA) {
          var pLine = '- 会话「' + String(ps.title || '对话').slice(0, 18) + '」：' + (lastU ? ('问=' + lastU) : '') + (lastA ? ('；结=' + lastA) : '');
          if (pChars + pLine.length <= 560) { peerLines.push(pLine); pChars += pLine.length; }
        }
      });
      if (peerLines.length) {
        lines.push('【本工作区近期其他会话脉络（跨会话记忆 · 仅限本工作区）】');
        lines = lines.concat(peerLines);
      }
    }
    if (!lines.length) return '';
    return '\n\n' + lines.join('\n') + '\n（以上记忆仅属于当前工作区，如用户新提出长期偏好或项目设定，可自然沿用或调用 save_memory 记录。）';
  }
  function syncChatMemBtnUi() {
    var wid = getCurrentWsId();
    var on = isWorkspaceMemoryEnabled(wid);
    var cnt = ensureWsMemoryBucket(wid).items.length;
    var btn = document.getElementById('chatMemBtn');
    var lbl = document.getElementById('chatMemBtnLabel');
    if (btn) btn.classList.toggle('mem-on', on);
    if (lbl) lbl.textContent = on ? ('🧠 记忆' + (cnt > 0 ? (' ' + cnt) : '')) : '🧠 记忆关';
  }
  function openChatMemOverlay() {
    renderChatMemOverlay();
    var ov = document.getElementById('chatMemOverlay');
    ov.classList.add('open');
    layerPush('chatMem');
    staggerModalRows(ov, '.mem-item');
  }
  function closeChatMemOverlay() {
    document.getElementById('chatMemOverlay').classList.remove('open');
    layerPop('chatMem');
  }
  function renderChatMemOverlay() {
    var wid = getCurrentWsId();
    var wsName = getWorkspaceNameById(wid);
    var bucket = ensureWsMemoryBucket(wid);
    var peerN = getSessionsInWorkspace(wid).length;
    var tEl = document.getElementById('chatMemTitle');
    var sEl = document.getElementById('chatMemSub');
    var bEl = document.getElementById('chatMemScopeBanner');
    var cEl = document.getElementById('chatMemEnabledChk');
    var lEl = document.getElementById('chatMemList');
    if (tEl) tEl.textContent = '跨会话记忆 · ' + wsName;
    if (sEl) sEl.textContent = '本工作区 ' + peerN + ' 条会话共享 · 绝不跨工作区';
    if (bEl) bEl.textContent = '🔒 严格隔离范围：「' + wsName + '」（共 ' + bucket.items.length + ' 条长期记忆）' + (chatCfg.crossSessMemoryDefault === true ? '' : ' · 总开关已关闭（工作台设置里开启），当前不注入');
    if (cEl) cEl.checked = !!bucket.enabled;
    if (lEl) {
      if (!bucket.items.length) {
        lEl.innerHTML = '<div class="mo-empty" style="padding:1.25rem 0">本工作区暂无长期记忆<br><span style="font-size:12px">对话中说「记住…」会自动沉淀，也可在上方手动添加</span></div>';
      } else {
        lEl.innerHTML = bucket.items.map(function (it, idx) {
          var srcTag = it.category === 'manual' ? '手动' : (it.category === 'ai' ? 'AI沉淀' : (it.category === 'import' ? '存档导入' : '自动提取'));
          return '<div class="mem-item"><div class="mem-txt">' + esc(it.text) + '<div class="mem-meta">' + esc(srcTag) + ' · ' + esc(fmtTime(it.at || Date.now())) + '</div></div><button type="button" class="mini-act" onclick="deleteWorkspaceMemoryByIdx(' + idx + ')">删</button></div>';
        }).join('');
      }
    }
  }
  function toggleCurrentWorkspaceMemory(on) {
    var wid = getCurrentWsId();
    var bucket = ensureWsMemoryBucket(wid);
    bucket.enabled = !!on;
    saveChatWsMemories();
    scheduleSaveWorkspaceArchive(wid);
    syncChatMemBtnUi();
    if (typeof renderChatTaskFilesBar === 'function') renderChatTaskFilesBar();
    renderChatMemOverlay();
    tipMsg(bucket.enabled ? (chatCfg.crossSessMemoryDefault === true ? ('✓ 已开启「' + getWorkspaceNameById(wid) + '」跨会话记忆（不跨工作区）') : '本工作区已开启，但总开关关闭中：请在工作台设置开启「跨会话记忆（总开关）」后才注入') : '已关闭本工作区跨会话记忆');
  }
  function addManualWorkspaceMemory() {
    var inp = document.getElementById('chatMemAddInput');
    var val = inp ? inp.value.trim() : '';
    if (!val) { tipMsg('请输入要记住的内容'); return; }
    if (isSensitiveMemoryText(val)) { tipMsg('安全拦截：疑似密钥/令牌/密码，长期记忆不存凭据'); return; }
    var wid = getCurrentWsId();
    var saved = addWorkspaceMemoryItem(wid, val, activeChatId || '', 'manual');
    renderChatMemOverlay();
    syncChatMemBtnUi();
    if (!saved) {
      tipMsg('该记忆已存在或无效，未重复写入');
      return;
    }
    if (inp) inp.value = '';
    tipMsg('✓ 已存入本工作区记忆');
  }
  async function deleteWorkspaceMemoryByIdx(idx) {
    var wid = getCurrentWsId();
    var bucket = ensureWsMemoryBucket(wid);
    if (idx < 0 || idx >= bucket.items.length) return;
    if (!(await appConfirm('删除后不可恢复。', { title: '删除这条工作区记忆？', okText: '删除', danger: true }))) return;
    bucket.items.splice(idx, 1);
    saveChatWsMemories();
    scheduleSaveWorkspaceArchive(wid);
    renderChatMemOverlay();
    syncChatMemBtnUi();
    tipMsg('已删除该条记忆');
  }
  async function clearCurrentWorkspaceMemory() {
    var wid = getCurrentWsId();
    var bucket = ensureWsMemoryBucket(wid);
    if (!(await appConfirm('清空当前工作区的全部 ' + bucket.items.length + ' 条记忆及近期其他会话脉络？此操作不可撤销。', { title: '清空工作区记忆？', okText: '清空', danger: true }))) return;
    bucket.items = [];
    bucket.peerClearedAt = Date.now();
    saveChatWsMemories();
    scheduleSaveWorkspaceArchive(wid);
    renderChatMemOverlay();
    syncChatMemBtnUi();
    tipMsg('已清空本工作区全部记忆及会话脉络');
  }
  function getSessionsInWorkspace(wsId) {
    var wid = String(wsId || getCurrentWsId());
    return chatSessions.filter(function (s) { return s && (s.wsId || 'ws_workstation') === wid; });
  }
  function sortSessionsByRecentStable(list) {
    return (Array.isArray(list) ? list : [])
      .map(function (s, idx) { return { s: s, idx: idx }; })
      .filter(function (r) { return !!r.s; })
      .sort(function (a, b) {
        var ta = Number(a.s.updatedAt || a.s.createdAt) || 0;
        var tb = Number(b.s.updatedAt || b.s.createdAt) || 0;
        return tb !== ta ? (tb - ta) : (a.idx - b.idx);
      })
      .map(function (r) { return r.s; });
  }
  function buildWorkspaceArchivePayload(wsId) {
    var wid = String(wsId || getCurrentWsId());
    var wsObj = null;
    if (chatActiveWs && chatActiveWs.id === wid) wsObj = chatActiveWs;
    else if (Array.isArray(chatWorkspaces)) {
      for (var i = 0; i < chatWorkspaces.length; i++) if (chatWorkspaces[i] && chatWorkspaces[i].id === wid) { wsObj = chatWorkspaces[i]; break; }
    }
    var sessions = sortSessionsByRecentStable(getSessionsInWorkspace(wid)).map(stripHeavyForStorage);
    var mem = ensureWsMemoryBucket(wid);
    return {
      schema: 'jingzhan-workspace-archive-v1',
      exportedAt: Date.now(),
      workspace: {
        id: wid,
        name: (wsObj && wsObj.name) || getWorkspaceNameById(wid),
        kind: (wsObj && wsObj.kind) || 'local'
      },
      memory: { enabled: !!mem.enabled, items: mem.items.slice(), peerClearedAt: Number(mem.peerClearedAt) || 0 },
      sessions: sessions
    };
  }
  var _deletedWsIds = Object.create(null);
  function scheduleSaveWorkspaceArchive(wsId, immediate) {
    var wid = String(wsId || getCurrentWsId());
    if (!wid || _deletedWsIds[wid] || !window.MuseBridge || typeof MuseBridge.wsSaveArchive !== 'function') return;
    function doSave() {
      delete _wsArchiveTimers[wid];
      if (_deletedWsIds[wid]) return;
      try {
        var payload = buildWorkspaceArchivePayload(wid);
        MuseBridge.wsSaveArchive(wid, JSON.stringify(payload));
      } catch (e) {}
    }
    if (immediate) {
      if (_wsArchiveTimers[wid]) { clearTimeout(_wsArchiveTimers[wid]); delete _wsArchiveTimers[wid]; }
      doSave();
      return;
    }
    if (_wsArchiveTimers[wid]) clearTimeout(_wsArchiveTimers[wid]);
    _wsArchiveTimers[wid] = setTimeout(doSave, 500);
  }
  function hydrateWorkspaceFromNativeArchive(wsId) {
    var wid = String(wsId || '');
    if (!wid || !window.MuseBridge || typeof MuseBridge.wsLoadArchive !== 'function') return;
    try {
      var raw = MuseBridge.wsLoadArchive(wid);
      if (!raw || raw.length < 2) return;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      if (parsed.memory && typeof parsed.memory === 'object') {
        var b = ensureWsMemoryBucket(wid);
        if (!b.items.length && Array.isArray(parsed.memory.items) && parsed.memory.items.length) {
          b.items = parsed.memory.items.slice(0, 200).map(_impMemItem).filter(Boolean);
          if (Number(parsed.memory.peerClearedAt) > 0) b.peerClearedAt = Number(parsed.memory.peerClearedAt);
          if (typeof parsed.memory.enabled === 'boolean') b.enabled = parsed.memory.enabled;
          saveChatWsMemories();
        }
      }
      if (Array.isArray(parsed.sessions) && parsed.sessions.length) {
        var existingIds = {};
        chatSessions.forEach(function (s) { if (s && s.id) existingIds[s.id] = true; });
        var delMap = (typeof _deletedSessIdsByWs !== 'undefined' && _deletedSessIdsByWs[wid]) ? _deletedSessIdsByWs[wid] : null;
        var addedAny = false;
        parsed.sessions.forEach(function (ps) {
          if (!ps || !ps.id || existingIds[ps.id] || (delMap && delMap[ps.id])) return;
          ps.wsId = wid;
          if (!ps.mode) ps.mode = (ps.agentMode === false) ? 'chat' : 'task';
          if (Array.isArray(ps.messages)) {
            ps.messages.forEach(function (m) {
              if (m && m.streaming) { m.streaming = false; m.interrupted = true; }
            });
          }
          chatSessions.push(ps);
          existingIds[ps.id] = true;
          addedAny = true;
        });
        if (addedAny) {
          chatSessions.sort(function (a, b) { return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0); });
        }
      }
    } catch (e) {}
  }

  function getSessionRunState(sessId) {
    var id = String(sessId || activeChatId || 'default');
    if (!_chatRunsBySessId[id]) _chatRunsBySessId[id] = createBlankSessionRunState(id);
    return _chatRunsBySessId[id];
  }
  /* v4.0.84 停止即时化：abort 竞速——点停止立刻解开挂起的 await，
     不等底层请求取消回执；迟到结果靠 runGen 代际丢弃 */
  function fireRunAbort(rc) {
    if (!rc) return;
    var w = Array.isArray(rc._abortWaiters) ? rc._abortWaiters : [];
    rc._abortWaiters = [];
    w.forEach(function (f) { try { f(); } catch (e) {} });
  }
  function _removeAbortWaiter(rc, fn) {
    if (!rc || !Array.isArray(rc._abortWaiters) || !fn) return;
    var ix = rc._abortWaiters.indexOf(fn);
    if (ix >= 0) rc._abortWaiters.splice(ix, 1);
  }
  function raceWithRunAbort(rc, promise) {
    if (!rc) return promise;
    if (rc.aborted) return Promise.resolve({ __runAborted: true });
    var waiterFn = null;
    var abortP = new Promise(function (resolve) {
      if (!Array.isArray(rc._abortWaiters)) rc._abortWaiters = [];
      waiterFn = function () { resolve({ __runAborted: true }); };
      rc._abortWaiters.push(waiterFn);
    });
    return Promise.race([promise, abortP]).then(
      function (val) { _removeAbortWaiter(rc, waiterFn); return val; },
      function (err) { _removeAbortWaiter(rc, waiterFn); throw err; }
    );
  }
  /* P1-12~15：runGen 代际 + 宽松硬帽（公益站不卡成本，只防死循环）：
     任务默认 200 步（用户自设上限最高 999）、持续总帽 1000 步/24h、
     任务总时长 6h、单步工具 20 个、单轮画图 20 张。触帽明示停、
     保留已完成部分，用户点「继续执行」即重置计数续跑。 */
  var CHAT_LOOP_CAPS = { taskSteps: 500, contTotalSteps: 2000, perStepTools: 200, perRunImages: 40, taskMaxMs: 6 * 3600 * 1000, contMaxMs: 24 * 3600 * 1000, chatMaxMs: 2 * 3600 * 1000 };
  function beginChatRunGen(rc) { if (!rc) return 0; rc.runGen = (rc.runGen || 0) + 1; return rc.runGen; }
  function isRunGenCurrent(rc, gen) { return !!rc && (rc.runGen || 0) === gen; }
  function runStaleOrAborted(rc, gen) { return !rc || !!rc.aborted || (gen != null && (rc.runGen || 0) !== gen); }
  /* 跨轮历史工具事实摘要（仅注入发给模型的 apiMessages，不改动界面展示原文，彻底避免下一轮「工具失忆」误判造假） */
  function summarizeHistoryCardsForModel(cards) {
    if (!Array.isArray(cards) || !cards.length) return '';
    var total = 0, okN = 0, errN = 0, rejN = 0, stopN = 0;
    var byTool = {}, toolOrder = [], files = [], fileSet = {}, errNotes = [];
    for (var i = 0; i < cards.length; i++) {
      var cd = cards[i];
      if (!cd || cd.status === 'pending' || cd.status === 'running') continue;
      total++;
      if (cd.status === 'ok') okN++;
      else if (cd.status === 'rejected') rejN++;
      else if (cd.status === 'stopped') stopN++;
      else errN++;
      var tag = String(cd.badge || cd.tool || 'TOOL').trim().toUpperCase();
      if (!byTool[tag]) { byTool[tag] = 0; toolOrder.push(tag); }
      byTool[tag]++;
      if (cd.path && !fileSet[cd.path] && files.length < 8) {
        fileSet[cd.path] = true;
        files.push(String(cd.path) + (cd.rolledBack ? '(已撤回)' : ''));
      }
      if (cd.status !== 'ok' && errNotes.length < 2) {
        var eTit = String(cd.title || cd.path || tag).slice(0, 32);
        var eDetail = cd.status === 'rejected' ? '用户拒绝' : (cd.status === 'stopped' ? '已停止' : '失败');
        errNotes.push(tag + ':' + eTit + '(' + eDetail + ')');
      }
    }
    if (!total) return '';
    var statParts = ['成功' + okN];
    if (errN > 0) statParts.push('失败' + errN);
    if (rejN > 0) statParts.push('拒绝' + rejN);
    if (stopN > 0) statParts.push('停止' + stopN);
    var detailStr = toolOrder.slice(0, 6).map(function (k) { return k + '×' + byTool[k]; }).join(', ');
    var segs = ['共' + total + '次(' + statParts.join('/') + ')', '工具：' + detailStr];
    if (files.length) segs.push('涉及文件：' + files.join(', '));
    if (errNotes.length) segs.push('异常：' + errNotes.join('; '));
    return '[历史工具执行事实：' + segs.join('；').slice(0, 420) + ']';
  }
  /* PK 未采用侧不进后续历史：只有采用后（picked）才喂采用侧原文 */
  function chatHistoryContentOf(hm) {
    if (!hm) return '';
    if (hm.pk && hm.pk.left && hm.pk.right) {
      var pkSide = (hm.pk.picked === 'left' || hm.pk.picked === 'right') ? hm.pk[hm.pk.picked] : null;
      return pkSide ? String(pkSide.content || '') : '';
    }
    var baseTxt = String(hm.content || '');
    if (hm.role === 'assistant' && Array.isArray(hm.cards) && hm.cards.length) {
      var toolFact = summarizeHistoryCardsForModel(hm.cards);
      if (toolFact) return baseTxt ? (toolFact + '\n' + baseTxt) : toolFact;
    }
    return baseTxt;
  }
  /* 按会话取消在途请求：流/Shell/浏览器 fetch/PK 子运行/已登记的
     http 回调与 ws 回调只动本会话；原生桥只有 httpCancelAll 整池
     接口时不在此调用（多会话不误伤），改为注销本会话回调使迟到
     结果被丢弃，并特征探测单请求取消接口（httpCancel 等）。 */
  function cancelRunInflight(rc) {
    if (!rc) return;
    if (Array.isArray(rc.childRuns) && rc.childRuns.length) {
      var kids = rc.childRuns.slice(); rc.childRuns = [];
      kids.forEach(function (cr) {
        if (!cr) return;
        cr.aborted = true; cr.runGen = (cr.runGen || 0) + 1; fireRunAbort(cr);
        cancelRunInflight(cr);
      });
    }
    if (Array.isArray(rc._toolCancelFns) && rc._toolCancelFns.length) {
      var fns = rc._toolCancelFns.slice(); rc._toolCancelFns = [];
      fns.forEach(function (f) { try { f(); } catch (e) {} });
    }
    if (rc.streamId && window.MuseBridge && typeof MuseBridge.httpStreamCancel === 'function') { try { MuseBridge.httpStreamCancel(rc.streamId); } catch (e) {} }
    if (rc.shellId && window.MuseBridge && typeof MuseBridge.shellCancel === 'function') { try { MuseBridge.shellCancel(rc.shellId); } catch (e) {} }
    if (rc.browserAbort) { try { rc.browserAbort.abort(); } catch (e) {} rc.browserAbort = null; }
    if (Array.isArray(rc._httpAbortCtls) && rc._httpAbortCtls.length) {
      rc._httpAbortCtls.slice().forEach(function (c) { try { c.abort(); } catch (e) {} });
      rc._httpAbortCtls = [];
    }
    if (Array.isArray(rc._httpCbIds) && rc._httpCbIds.length) {
      rc._httpCbIds.slice().forEach(function (cid) {
        if (typeof httpCallbacks !== 'undefined') delete httpCallbacks[cid];
        if (window.MuseBridge) {
          ['httpCancel', 'httpFetchCancel', 'cancelHttpRequest', 'httpRequestCancel'].forEach(function (fn) {
            if (typeof MuseBridge[fn] === 'function') { try { MuseBridge[fn](cid); } catch (e) {} }
          });
        }
      });
      rc._httpCbIds = [];
    }
    if (rc._wsCbMap && typeof rc._wsCbMap === 'object') {
      Object.keys(rc._wsCbMap).forEach(function (cid) {
        var ent = rc._wsCbMap[cid]; delete rc._wsCbMap[cid];
        if (typeof chatWsCbs !== 'undefined') delete chatWsCbs[cid];
        if (typeof chatGhCbs !== 'undefined') delete chatGhCbs[cid];
        if (window.MuseBridge && typeof MuseBridge.httpRequestFullCancel === 'function') {
          try { MuseBridge.httpRequestFullCancel(cid); } catch (e) {}
        }
        if (ent && ent.timer) { if (ent.timer.cancel) ent.timer.cancel(); else clearTimeout(ent.timer); }
        if (ent && ent.resolve) { try { ent.resolve({ ok: false, cancelled: true, error: '已停止' }); } catch (e) {} }
      });
    }
    if ((rc._phoneFgStarted || rc._usedPhoneControl) && window.MuseBridge && typeof MuseBridge.phoneCancelAll === 'function') {
      var otherPhone = false;
      Object.keys(_chatRunsBySessId).forEach(function (k) {
        var o = _chatRunsBySessId[k];
        if (o && o !== rc && o.running && (o._phoneFgStarted || o._usedPhoneControl)) otherPhone = true;
      });
      if (!otherPhone) { try { MuseBridge.phoneCancelAll(); } catch (e) {} }
    }
  }
  function getRunningSessionsCount(excludeSessId) {
    var cnt = 0;
    Object.keys(_chatRunsBySessId).forEach(function (k) {
      if (excludeSessId && k === excludeSessId) return;
      if (_chatRunsBySessId[k] && _chatRunsBySessId[k].running) cnt++;
    });
    return cnt;
  }
  function resolveWorkspaceForSession(sess) {
    if (sess && sess.wsId) {
      if (chatActiveWs && chatActiveWs.id === sess.wsId) return chatActiveWs;
      if (Array.isArray(chatWorkspaces)) {
        for (var i = 0; i < chatWorkspaces.length; i++) {
          if (chatWorkspaces[i] && chatWorkspaces[i].id === sess.wsId) return chatWorkspaces[i];
        }
      }
      /* P1-20: 发起会话的工作区不在当前列表（Git 仓/后台会话）时按 wsId 还原，
         绝不回落当前视图工作区（工具/记忆会写错地方）。Git id 形如 prov:repo@branch */
      var wid = String(sess.wsId);
      var gm = wid.match(/^(github|gitee|gitlab|gitea|custom):(.+)@([^@]+)$/);
      if (gm) {
        return { id: wid, kind: 'git', provider: gm[1], repo: gm[2], branch: gm[3], name: gm[2],
          projectId: gm[2], baseUrl: (chatConnCfg[gm[1]] && chatConnCfg[gm[1]].baseUrl) || '' };
      }
      return { id: wid, kind: 'local', name: getWorkspaceNameById(wid) };
    }
    return chatActiveWs || ensureDefaultWorkstationActive(false);
  }
  var _fallbackRunState = createBlankSessionRunState('default');
  var chatRunState = new Proxy(_fallbackRunState, {
    get: function (_, prop) { return getSessionRunState(activeChatId)[prop]; },
    set: function (_, prop, val) { getSessionRunState(activeChatId)[prop] = val; return true; }
  });

  window.__museStreamEvent = function (sid, ev) { var cb = chatStreamCbs[sid]; if (cb) { try { cb(ev || {}); } catch (e) {} } };
  window.__museShellEvent = function (sid, ev) { var cb = chatShellCbs[sid]; if (cb) { try { cb(ev || {}); } catch (e) {} } };
  window.__museWsResult = function (cbId, res) { var cb = chatWsCbs[cbId]; if (cb) { delete chatWsCbs[cbId]; cb(res || { ok: false, error: 'empty' }); } };
  window.__museGhResult = function (cbId, res) { var cb = chatGhCbs[cbId]; if (cb) { delete chatGhCbs[cbId]; cb(res || { ok: false, error: 'empty' }); } };
  window.__museContinuousAction = function (action) {
    var ownerId = _continuousOwnerSessId || activeChatId;
    var ownerRun = ownerId ? getSessionRunState(ownerId) : chatRunState;
    var hasChatCont = !!(ownerRun && ownerRun.running);
    if (action === 'stop') {
      if (!hasChatCont && typeof gwRuntime !== 'undefined' && gwRuntime && gwRuntime.running && typeof onGwToggleEnabled === 'function') {
        onGwToggleEnabled(false);
        tipMsg('已从通知栏停止本地聚合网关');
        return;
      }
      stopChatRun(ownerId);
      tipMsg('已从通知栏停止持续任务');
    }
    else if (action === 'toggle_pause') { if (hasChatCont) toggleChatAgentPause(ownerId); }
  };
  window.__museTtsDone = function () {
    if (typeof _chatSpeakingMsgIdx !== 'undefined' && _chatSpeakingMsgIdx >= 0) {
      _chatSpeakingMsgIdx = -1;
      _chatSpeakingSessId = '';
      renderChatMessages(false);
    }
  };

  /* ---------- 安全跳转手机自带浏览器 & 链接/图片索引表 ---------- */
  var _chatLinkBuf = [];
  var _chatImgBuf = [];
  var _activeImgView = null;
  function openExternalUrlDirect(url) {
    var u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u)) return;
    if (window.MuseBridge && typeof MuseBridge.openExternalBrowser === 'function') {
      try { MuseBridge.openExternalBrowser(u); return; } catch (e) {}
    }
    try { window.open(u, '_blank', 'noopener,noreferrer'); } catch (e2) {}
  }
  function openChatLinkByIdx(ev, idx) {
    if (ev) { try { ev.preventDefault(); ev.stopPropagation(); } catch (e) {} }
    var u = _chatLinkBuf[idx];
    if (u) openExternalUrlDirect(u);
    return false;
  }
  function openChatImageByIdx(idx) {
    var it = _chatImgBuf[idx]; if (!it) return;
    _activeImgView = it;
    var el = document.getElementById('chatImgVEl'), tt = document.getElementById('chatImgVTitle'), ob = document.getElementById('chatImgVOpenBtn');
    if (tt) tt.textContent = it.title || '图片预览';
    if (el) {
      el.onerror = function () { if (it.thumbUrl && el.src !== it.thumbUrl) el.src = it.thumbUrl; };
      var fullSrc = it.imageUrl || it.thumbUrl || '';
      if (it.attachId && (!fullSrc || fullSrc === it.thumbUrl) && window.MuseBridge && typeof MuseBridge.chatReadAttachBase64 === 'function') {
        try {
          var b64Full = MuseBridge.chatReadAttachBase64(it.attachId);
          if (b64Full) fullSrc = 'data:image/jpeg;base64,' + b64Full;
        } catch (eRead) {}
      }
      el.src = fullSrc;
    }
    if (ob) ob.style.display = it.sourceUrl ? '' : 'none';
    document.getElementById('chatImgViewer').classList.add('open');
    layerPush('chatImgV');
  }
  function closeChatImageViewer() {
    document.getElementById('chatImgViewer').classList.remove('open');
    layerPop('chatImgV');
  }
  function openChatImageSource() {
    if (_activeImgView && (_activeImgView.sourceUrl || _activeImgView.imageUrl)) {
      openExternalUrlDirect(_activeImgView.sourceUrl || _activeImgView.imageUrl);
    }
  }
  function copyChatImageUrl() {
    if (_activeImgView && (_activeImgView.imageUrl || _activeImgView.thumbUrl)) {
      copyTextWithTip(_activeImgView.imageUrl || _activeImgView.thumbUrl, '已复制图片链接');
    }
  }


  /* P0 路径规范化：工作区相对路径统一入口。返回规范化相对路径，
     非法/越界返回 null。拒绝绝对路径、盘符、~/、URL、控制字符、
     编码穿越(%2e%2e/%2f/%5c 解码后为 ../ 或含分隔符的段)、
     __proto__ 等原型污染段；a/../b 这类界内 .. 折叠为 b。 */
  function normalizeWsRelPath(rawPath, allowEmpty) {
    if (typeof rawPath !== 'string') return null;
    var p = rawPath.trim();
    if (!p) return allowEmpty ? '' : null;
    if (p.length > 1024 || /[\u0000-\u001f\u007f]/.test(p)) return null;
    p = p.replace(/\\/g, '/');
    if (p.charAt(0) === '/' || /^[a-zA-Z]:/.test(p) || p === '~' || p.indexOf('~/') === 0) return null;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(p)) return null;
    var segs = p.split('/'), out = [];
    for (var i = 0; i < segs.length; i++) {
      var seg = segs[i];
      if (seg === '' || seg === '.') continue;
      var dec = seg;
      try { dec = decodeURIComponent(seg); } catch (eDec) { return null; }
      if (dec !== seg && (dec === '..' || dec === '.' || dec.indexOf('/') >= 0 || dec.indexOf('\\') >= 0)) return null;
      if (seg === '..') { if (!out.length) return null; out.pop(); continue; }
      if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') return null;
      out.push(seg);
    }
    if (!out.length) return allowEmpty ? '' : null;
    return out.join('/');
  }
  function normalizeWsGlobPattern(rawPat) {
    if (typeof rawPat !== 'string') return null;
    var p = rawPat.trim().replace(/\\/g, '/');
    if (!p || p.length > 512 || /[\u0000-\u001f\u007f]/.test(p)) return null;
    if (p.charAt(0) === '/' || /^[a-zA-Z]:/.test(p) || p.indexOf('~/') === 0) return null;
    var segs = p.split('/');
    for (var i = 0; i < segs.length; i++) {
      if (segs[i] === '..') return null;
      var dec = segs[i];
      try { dec = decodeURIComponent(segs[i]); } catch (eDec2) { return null; }
      if (dec === '..' || (dec !== segs[i] && (dec.indexOf('/') >= 0 || dec.indexOf('\\') >= 0))) return null;
    }
    return p.replace(/^\.\//, '');
  }
  /* P0 connector_request 校验：目标/方法/参数白名单。
     opts.strict=true 为模型工具入口（方法仅 GET/POST/PATCH/PUT、
     body 须为 JSON 字符串且限长、gitea/custom 必须已配置 baseUrl）；
     内部 callConnApi 走非 strict（额外允许 DELETE 与对象 body，
     供既有 Git 推送删除文件等内部流程），其余规则一致。
     返回 {ok:true,provider,path,method,baseUrl} 或 {ok:false,error}。 */
  var CONNECTOR_PROVIDERS = { github: 1, gitee: 1, gitlab: 1, gitea: 1, custom: 1 };
  function validateConnectorRequest(provider, baseUrl, pathOrUrl, method, body, opts) {
    opts = opts || {};
    var prov = String(provider || '').toLowerCase();
    if (!CONNECTOR_PROVIDERS[prov]) return { ok: false, error: '安全拦截：未知连接器平台 ' + (prov || '(空)') };
    var m = String(method || 'GET').toUpperCase();
    var allowed = opts.strict ? { GET: 1, POST: 1, PATCH: 1, PUT: 1 } : { GET: 1, POST: 1, PATCH: 1, PUT: 1, DELETE: 1 };
    if (!allowed[m]) return { ok: false, error: '安全拦截：连接器不支持方法 ' + m };
    if (typeof pathOrUrl !== 'string' || !pathOrUrl.trim()) return { ok: false, error: '安全拦截：连接器 path 不能为空' };
    var path = pathOrUrl.trim();
    if (path.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(path)) return { ok: false, error: '安全拦截：连接器 path 含非法字符或过长' };
    if (path.charAt(0) !== '/' || path.charAt(1) === '/' || path.indexOf('://') >= 0 || path.indexOf('#') >= 0) {
      return { ok: false, error: '安全拦截：连接器 path 必须是站内相对路径（以单个 / 开头），禁止绝对 URL' };
    }
    var pathOnly = path.split('?')[0];
    var psegs = pathOnly.split('/');
    for (var i = 0; i < psegs.length; i++) {
      var dec = psegs[i];
      try { dec = decodeURIComponent(psegs[i]); } catch (eDec3) { return { ok: false, error: '安全拦截：连接器 path 编码非法' }; }
      if (dec === '..' || dec === '.') return { ok: false, error: '安全拦截：连接器 path 含路径穿越段' };
    }
    var base = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (base) {
      var u = null;
      try { u = new URL(base); } catch (eUrl) { return { ok: false, error: '安全拦截：连接器 baseUrl 非法' }; }
      if (u.username || u.password || u.hash) return { ok: false, error: '安全拦截：连接器 baseUrl 不得含凭据或片段' };
      var host = u.hostname.toLowerCase();
      /* P1批二: 明文 http 只许 loopback;局域网 http 会把 Token 明文发到
         局域网可嗅探链路,一律要求 https。 */
      var isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) {
        return { ok: false, error: '安全拦截：连接器 baseUrl 必须为 https（仅本机 loopback 自建实例可用 http，局域网明文会泄漏 Token）' };
      }
      if (prov === 'github' && !(host === 'api.github.com' || host === 'github.com' || /\.github\.com$/.test(host))) {
        return { ok: false, error: '安全拦截：GitHub 连接器目标域名不匹配 ' + host };
      }
      if (prov === 'gitee' && !(host === 'gitee.com' || /\.gitee\.com$/.test(host))) {
        return { ok: false, error: '安全拦截：Gitee 连接器目标域名不匹配 ' + host };
      }
    } else if (opts.strict && (prov === 'gitea' || prov === 'custom')) {
      return { ok: false, error: '安全拦截：' + prov + ' 连接器未配置 baseUrl' };
    }
    if (opts.strict) {
      if (body != null && typeof body !== 'string') return { ok: false, error: '安全拦截：连接器 body 必须是 JSON 字符串' };
      var bStr = String(body || '');
      if (bStr.length > 524288) return { ok: false, error: '安全拦截：连接器 body 过长（上限 512KB）' };
      if (m === 'GET' && bStr.trim()) return { ok: false, error: '安全拦截：GET 请求不得携带 body' };
      if (bStr.trim()) {
        try { JSON.parse(bStr); } catch (eBody) { return { ok: false, error: '安全拦截：连接器 body 不是合法 JSON' }; }
      }
    }
    return { ok: true, provider: prov, path: path, method: m, baseUrl: base };
  }
  function hasWsNative() { return !!(window.MuseBridge && typeof MuseBridge.wsList === 'function'); }
  function callWsNative(fnName, args, ownerRunCtx) {
    /* P0 中央路径规范化：所有工作区文件桥调用先过 normalizeWsRelPath，
       越界路径不下发原生桥、也不进内存回退。 */
    args = Array.isArray(args) ? args.slice() : [];
    var _wsPathFns = { wsReadFile: 1, wsReadRawFile: 1, wsWriteFile: 1, wsPatchFile: 1, wsDeleteFile: 1, wsSaveFileToDownloads: 1 };
    if (_wsPathFns[fnName] || fnName === 'wsListFiles') {
      var _normP = normalizeWsRelPath(typeof args[1] === 'string' ? args[1] : '', fnName === 'wsListFiles');
      if (_normP === null) return Promise.resolve({ ok: false, error: '安全拦截：非法或越界的文件路径 ' + String(args[1] || '') });
      args[1] = _normP;
    } else if (fnName === 'wsGlobFiles') {
      var _normG = normalizeWsGlobPattern(typeof args[1] === 'string' ? args[1] : '');
      if (_normG === null) return Promise.resolve({ ok: false, error: '安全拦截：非法或越界的 glob 模式 ' + String(args[1] || '') });
      args[1] = _normG;
    } else if (fnName === 'wsExportZip' || fnName === 'wsExportArchive') {
      var _fnIdx = fnName === 'wsExportZip' ? 1 : 0;
      args[_fnIdx] = String(args[_fnIdx] || 'export.zip').replace(/\\/g, '/').split('/').pop() || 'export.zip';
    }
    return new Promise(function (resolve) {
      if (ownerRunCtx && ownerRunCtx.aborted) { resolve({ ok: false, cancelled: true, error: '已停止，未执行' }); return; }
      if (!window.MuseBridge || typeof MuseBridge[fnName] !== 'function') {
        resolve(callMemWsFallback(fnName, args)); return;
      }
      var cbId = 'ws' + (++chatSeq);
      /* P1-18: 桥超时须 >= 请求超时（画图请求 150s 此前被 125s 桥先判超时，
         误以为失败再换协议重复生成）；httpRequestFull 按其 timeoutMs+20s */
      var _bridgeMs = (fnName === 'httpRequestFull' && Number(args[4]) > 0) ? (Number(args[4]) + 20000) : 125000;
      var timer = freezeAwareTimeout(function () { if (chatWsCbs[cbId]) { delete chatWsCbs[cbId]; if (ownerRunCtx && ownerRunCtx._wsCbMap) delete ownerRunCtx._wsCbMap[cbId]; resolve({ ok: false, error: '操作超时' }); } }, _bridgeMs);
      if (ownerRunCtx) { if (!ownerRunCtx._wsCbMap) ownerRunCtx._wsCbMap = {}; ownerRunCtx._wsCbMap[cbId] = { resolve: resolve, timer: timer }; }
      chatWsCbs[cbId] = function (r) { timer.cancel(); if (ownerRunCtx && ownerRunCtx._wsCbMap) delete ownerRunCtx._wsCbMap[cbId]; resolve(r); };
      try { MuseBridge[fnName].apply(MuseBridge, args.concat([cbId])); }
      catch (e) { timer.cancel(); delete chatWsCbs[cbId]; if (ownerRunCtx && ownerRunCtx._wsCbMap) delete ownerRunCtx._wsCbMap[cbId]; resolve({ ok: false, error: String(e) }); }
    });
  }
  function callMemWsFallback(fnName, args) {
    if (fnName === 'wsListFiles') { var fs = Object.keys(chatMemWsFiles).map(function (p) { return { path: p, size: chatMemWsFiles[p].length, binary: false }; }); return { ok: true, files: fs, count: fs.length }; }
    if (fnName === 'wsReadBundle') { return { ok: true, files: Object.assign({}, chatMemWsFiles), count: Object.keys(chatMemWsFiles).length }; }
    if (fnName === 'wsReadRawFile') { var p0 = String(args[1] || ''); return Object.prototype.hasOwnProperty.call(chatMemWsFiles, p0) ? { ok: true, path: p0, content: chatMemWsFiles[p0] } : { ok: false, error: '文件不存在: ' + p0 }; }
    if (fnName === 'wsReadFile') { var p1 = String(args[1] || ''), raw = chatMemWsFiles[p1]; if (raw == null) return { ok: false, error: '文件不存在: ' + p1 }; var ls = raw.split(/\r?\n/), s = Math.max(1, args[2] || 1), e = Math.min(ls.length, args[3] || (s + 299)); return { ok: true, path: p1, totalLines: ls.length, startLine: s, endLine: e, content: ls.slice(s - 1, e).map(function (l, i) { return (s + i) + ': ' + l; }).join('\n') }; }
    if (fnName === 'wsWriteFile') { chatMemWsFiles[String(args[1])] = String(args[2] || ''); return { ok: true, path: String(args[1]) }; }
    if (fnName === 'wsPatchFile') { var pp = String(args[1]), cur = chatMemWsFiles[pp]; if (cur == null) return { ok: false, error: '文件不存在' }; var sr = String(args[2] || ''), rp = String(args[3] || ''); if (cur.indexOf(sr) < 0) return { ok: false, error: '未匹配到 SEARCH 片段' }; chatMemWsFiles[pp] = args[4] ? cur.split(sr).join(rp) : cur.replace(sr, rp); return { ok: true, path: pp }; }
    if (fnName === 'wsDeleteFile') { delete chatMemWsFiles[String(args[1])]; return { ok: true, path: String(args[1]) }; }
    return { ok: false, error: '请在镜站 App 内使用此原生联网/工作区功能' };
  }
  function callConnApi(provider, baseUrl, pathOrUrl, method, bodyObj, ownerRunCtx) {
    return new Promise(function (resolve) {
      var _cv = validateConnectorRequest(provider, baseUrl, pathOrUrl, method, bodyObj, { strict: false });
      if (!_cv.ok) { resolve({ ok: false, status: 0, error: _cv.error }); return; }
      provider = _cv.provider; baseUrl = _cv.baseUrl; pathOrUrl = _cv.path; method = _cv.method;
      var bodyStr = bodyObj ? (typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj)) : '';
      if (ownerRunCtx && ownerRunCtx.aborted) { resolve({ ok: false, status: 0, cancelled: true, error: '已停止，未执行' }); return; }
      if (window.MuseBridge && typeof MuseBridge.connApiFetch === 'function') {
        var cbId = 'cn' + (++chatSeq);
        /* 批二·连接器下载超时：contents/blob/raw 等下载类路径给 90s
           (原生 28s 固定必挂慢网大文件), 普通 API 维持 28s; JS guard
           = 原生预算 + 10s 排队余量, 冻结感知计时 */
        var _isDl = method === 'GET' && /(?:\/contents\/|\/blobs\/|\/raw\b|raw\.githubusercontent|\/archive\/|\.zip\b)/i.test(pathOrUrl || '');
        var _connTimeoutMs = _isDl ? 90000 : 28000;
        var timer = freezeAwareTimeout(function () { if (chatGhCbs[cbId]) { delete chatGhCbs[cbId]; if (ownerRunCtx && ownerRunCtx._wsCbMap) delete ownerRunCtx._wsCbMap[cbId]; resolve({ ok: false, status: 0, error: '连接器请求超时' }); } }, _connTimeoutMs + 10000);
        if (ownerRunCtx) { if (!ownerRunCtx._wsCbMap) ownerRunCtx._wsCbMap = {}; ownerRunCtx._wsCbMap[cbId] = { resolve: function (v) { resolve({ ok: false, status: 0, cancelled: true, error: '已停止' }); }, timer: timer }; }
        chatGhCbs[cbId] = function (r) { timer.cancel(); if (ownerRunCtx && ownerRunCtx._wsCbMap) delete ownerRunCtx._wsCbMap[cbId]; resolve(r); };
        try {
          if (typeof MuseBridge.connApiFetchEx === 'function') MuseBridge.connApiFetchEx(provider || 'github', baseUrl || '', pathOrUrl || '', method || 'GET', bodyStr, _connTimeoutMs, cbId);
          else MuseBridge.connApiFetch(provider || 'github', baseUrl || '', pathOrUrl || '', method || 'GET', bodyStr, cbId);
        }
        catch (e) { timer.cancel(); delete chatGhCbs[cbId]; resolve({ ok: false, status: 0, error: String(e) }); }
        return;
      }
      resolve({ ok: false, status: 0, error: '请在镜站 App 内使用连接器' });
    });
  }
  function hasConnTokenNative(provider) { return !!(window.MuseBridge && typeof MuseBridge.connHasToken === 'function' && MuseBridge.connHasToken(provider)); }
  function saveConnTokenNative(provider, tok) { if (window.MuseBridge && typeof MuseBridge.connSaveToken === 'function') { try { MuseBridge.connSaveToken(provider, tok); } catch (e) {} } }

  function ensureDefaultWorkstationActive(notifyAndClose) {
    var defWs = null;
    if (hasWsNative() && typeof MuseBridge.wsEnsureDefault === 'function') {
      try {
        var r = JSON.parse(MuseBridge.wsEnsureDefault() || '{}');
        if (r && r.ok && r.workspace) {
          refreshLocalWorkspacesList();
          defWs = r.workspace;
        }
      } catch (e) {}
    }
    if (!defWs) {
      defWs = { id: 'ws_workstation', kind: 'local', name: '默认工作区', isDefault: true };
      if (!chatWorkspaces.some(function (w) { return w && w.id === 'ws_workstation'; })) {
        chatWorkspaces.unshift(defWs);
      }
    }
    if (notifyAndClose) {
      selectChatWorkspace(defWs);
      tipMsg('已切回默认工作区');
    } else {
      chatActiveWs = defWs;
    }
    return chatActiveWs;
  }

  var _draftSaveTimers = {};
  var _latestDraftBySessId = {};
  function saveChatDraftNative(sessId, draftObj, immediate) {
    if (!sessId) return;
    _latestDraftBySessId[sessId] = draftObj;
    function doWrite() {
      delete _draftSaveTimers[sessId];
      var latest = _latestDraftBySessId[sessId];
      delete _latestDraftBySessId[sessId];
      if (!latest) return;
      try {
        var safeObj = Object.assign({}, latest);
        var draftJsonStr = JSON.stringify(safeObj);
        if (window.MirrorDb && typeof window.MirrorDb.putDraftAsync === 'function') {
          try { window.MirrorDb.putDraftAsync(sessId, draftJsonStr); } catch (eDbDr) {}
        }
        if (window.MuseBridge && typeof MuseBridge.chatDraftSave === 'function') {
          MuseBridge.chatDraftSave(sessId, draftJsonStr);
        } else {
          var maxLocalChars = 110000;
          var payload = JSON.stringify(safeObj);
          if (payload.length > maxLocalChars) {
            var pt = String(safeObj.partialText || '');
            var pr = String(safeObj.partialReasoning || '');
            var budget = Math.max(4000, Math.floor(maxLocalChars * 0.42));
            if (pr.length > Math.floor(budget * 0.4)) safeObj.partialReasoning = pr.slice(-Math.floor(budget * 0.4));
            if (pt.length > budget) safeObj.partialText = pt.slice(-budget);
            safeObj._truncatedForLocal = true;
            payload = JSON.stringify(safeObj);
            if (payload.length > maxLocalChars) {
              safeObj.partialReasoning = '';
              safeObj.partialText = String(safeObj.partialText || '').slice(-Math.max(2000, Math.floor(maxLocalChars * 0.35)));
              payload = JSON.stringify(safeObj);
            }
          }
          if (payload.length <= 120000) {
            localStorage.setItem('relayChatDraft_' + sessId, payload);
          }
        }
      } catch (e) {}
    }
    if (immediate) {
      if (_draftSaveTimers[sessId]) { clearTimeout(_draftSaveTimers[sessId]); delete _draftSaveTimers[sessId]; }
      doWrite();
      return;
    }
    if (_draftSaveTimers[sessId]) return;
    _draftSaveTimers[sessId] = setTimeout(doWrite, 1200);
  }
  function clearChatDraftNative(sessId) {
    if (!sessId) return;
    delete _latestDraftBySessId[sessId];
    if (_draftSaveTimers[sessId]) { clearTimeout(_draftSaveTimers[sessId]); delete _draftSaveTimers[sessId]; }
    try {
      if (window.MirrorDb && typeof window.MirrorDb.putDraftAsync === 'function') {
        try { window.MirrorDb.putDraftAsync(sessId, null); } catch (eDbDrC) {}
      }
      if (window.MuseBridge && typeof MuseBridge.chatDraftClear === 'function') MuseBridge.chatDraftClear(sessId);
      else localStorage.removeItem('relayChatDraft_' + sessId);
    } catch (e) {}
  }
  function checkUnfinishedChatDrafts() {
    var drafts = [];
    try {
      if (window.MuseBridge && typeof MuseBridge.chatDraftList === 'function') {
        var arr = JSON.parse(MuseBridge.chatDraftList() || '[]');
        if (Array.isArray(arr)) drafts = arr;
      } else {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (k && k.indexOf('relayChatDraft_') === 0) {
            try { var d = JSON.parse(localStorage.getItem(k) || ''); if (d && d.sessId) drafts.push(d); } catch (e2) {}
          }
        }
      }
    } catch (e) {}
    var valid = drafts.filter(function (d) { return d && d.sessId && (d.bgResponseId || d.partialText || d.partialReasoning || d.continuous || (d.pk && ((d.pk.left && d.pk.left.content) || (d.pk.right && d.pk.right.content)))); });
    chatPendingDraftBanner = valid.length ? valid[0] : null;
    syncChatResumeBanner();
  }
  function syncChatResumeBanner() {
    var bar = document.getElementById('chatResumeBanner'), tx = document.getElementById('chatResumeText');
    if (!bar) return;
    if (!chatPendingDraftBanner || chatRunState.running) { bar.classList.remove('show'); return; }
    bar.classList.add('show');
    if (tx) {
      var lbl = chatPendingDraftBanner.bgResponseId ? '云端官方持续推理任务' : (chatPendingDraftBanner.pk ? '未完成 PK 对比草稿' : (chatPendingDraftBanner.continuous ? '未完成持续任务' : '未完成对话草稿'));
      var t = chatPendingDraftBanner.title ? ('「' + chatPendingDraftBanner.title.slice(0, 14) + '」') : '';
      tx.textContent = '发现上次' + lbl + t + (chatPendingDraftBanner.bgResponseId ? ' · 可续轮询取结果' : (chatPendingDraftBanner.step ? (' · 第 ' + chatPendingDraftBanner.step + ' 步') : ''));
    }
  }
  function dismissUnfinishedChatDraft() {
    if (chatPendingDraftBanner && chatPendingDraftBanner.sessId) clearChatDraftNative(chatPendingDraftBanner.sessId);
    chatPendingDraftBanner = null; syncChatResumeBanner();
  }
  function restoreUnfinishedChatDraft() {
    var d = chatPendingDraftBanner; if (!d || !d.sessId) return;
    var targetWsId = d.wsId || '';
    if (!targetWsId) {
      for (var fi = 0; fi < chatSessions.length; fi++) {
        if (chatSessions[fi] && chatSessions[fi].id === d.sessId) { targetWsId = chatSessions[fi].wsId || 'ws_workstation'; break; }
      }
    }
    targetWsId = targetWsId || 'ws_workstation';
    if (targetWsId !== getCurrentWsId()) {
      refreshLocalWorkspacesList();
      var targetWs = null;
      if (targetWsId === 'ws_workstation') {
        targetWs = ensureDefaultWorkstationActive(false);
      } else {
        for (var wi = 0; wi < chatWorkspaces.length; wi++) {
          if (chatWorkspaces[wi] && chatWorkspaces[wi].id === targetWsId) { targetWs = chatWorkspaces[wi]; break; }
        }
      }
      if (!targetWs) {
        tipMsg('草稿所属工作区已不存在，无法跨工作区恢复');
        return;
      }
      var oldWsId = getCurrentWsId();
      if (oldWsId && activeChatId) {
        if (!chatWsMeta[oldWsId]) chatWsMeta[oldWsId] = {};
        chatWsMeta[oldWsId].lastSessId = activeChatId;
        scheduleSaveWorkspaceArchive(oldWsId, true);
      }
      chatActiveWs = targetWs;
      chatCfg.activeWsId = targetWsId;
      saveChatCfgOnly();
      hydrateWorkspaceFromNativeArchive(targetWsId);
    }
    chatPendingDraftBanner = null; syncChatResumeBanner();
    var idx = -1;
    for (var i = 0; i < chatSessions.length; i++) if (chatSessions[i] && chatSessions[i].id === d.sessId) { idx = i; break; }
    var s = idx >= 0 ? chatSessions[idx] : null;
    if (!s) {
      s = { id: d.sessId, title: d.title || '恢复的会话', stId: d.stId || '', acctId: d.acctId || 'default', model: d.model || '', wsId: targetWsId, mode: d.mode || 'continuous', plan: Array.isArray(d.plan) ? d.plan : [], createdAt: d.at || Date.now(), updatedAt: Date.now(), messages: [] };
      if (d.lastUserText) s.messages.push({ role: 'user', content: d.lastUserText, at: d.at || Date.now() });
      s.messages.push({ role: 'assistant', content: d.partialText || '', reasoning: d.partialReasoning || '', cards: [], stId: d.stId || '', stName: d.stName || '', model: d.model || '', streaming: false, interrupted: !d.bgResponseId, error: d.bgResponseId ? '' : '上次会话意外中断，已恢复半截草稿', at: Date.now() });
      chatSessions.unshift(s);
    } else {
      s.wsId = targetWsId;
      var lastM = s.messages && s.messages.length ? s.messages[s.messages.length - 1] : null;
      if (lastM && lastM.role === 'assistant') {
        if ((d.partialText || '').length > (lastM.content || '').length) lastM.content = d.partialText;
        if ((d.partialReasoning || '').length > (lastM.reasoning || '').length) lastM.reasoning = d.partialReasoning;
        lastM.streaming = false;
        if (!d.bgResponseId) { lastM.interrupted = true; if (!lastM.error) lastM.error = '已从上次中断处恢复草稿'; }
      }
      if (Array.isArray(d.plan) && d.plan.length) s.plan = d.plan;
    }
    stashCurrentAttachments(activeChatId);
    activeChatId = s.id;
    restoreAttachmentsFor(s.id);
    if (!chatWsMeta[targetWsId]) chatWsMeta[targetWsId] = {};
    chatWsMeta[targetWsId].lastSessId = s.id;
    saveChatWsMeta();
    setChatModeInternal(s.mode || (s.agentMode === false ? 'chat' : 'task'), false);
    chatCurrentPlan = Array.isArray(s.plan) ? s.plan : [];
    if (d.pk && d.pk.left && d.pk.right) {
      /* PK 草稿恢复：双侧半截都回来，可采用半截/单侧重试，未采用不进历史 */
      var pkTarget = null;
      for (var pki = s.messages.length - 1; pki >= 0; pki--) {
        if (s.messages[pki] && s.messages[pki].role === 'assistant' && s.messages[pki].pk) { pkTarget = s.messages[pki]; break; }
        if (s.messages[pki] && s.messages[pki].role === 'user') break;
      }
      var mkSide = function (sd) {
        sd = sd || {};
        return { stId: sd.stId || '', acctId: sd.acctId || 'default', stName: sd.stName || '', model: sd.model || '', content: sd.content || '', reasoning: sd.reasoning || '', ttftMs: sd.ttftMs || 0, totalMs: sd.totalMs || 0, tokPerSec: 0, streaming: false, interrupted: true, error: sd.error || '上次 PK 中断，已恢复半截草稿' };
      };
      if (!pkTarget) {
        if (d.lastUserText && !(s.messages.length && s.messages[s.messages.length - 1].role === 'user')) s.messages.push({ role: 'user', content: d.lastUserText, at: d.at || Date.now() });
        pkTarget = { role: 'assistant', content: '', pk: { left: mkSide(d.pk.left), right: mkSide(d.pk.right), picked: '' }, streaming: false, interrupted: true, at: Date.now() };
        s.messages.push(pkTarget);
      } else {
        ['left', 'right'].forEach(function (k) {
          var cur = pkTarget.pk[k] || {}, dr = d.pk[k] || {};
          if ((dr.content || '').length > (cur.content || '').length) cur.content = dr.content;
          if ((dr.reasoning || '').length > (cur.reasoning || '').length) cur.reasoning = dr.reasoning;
          cur.streaming = false; cur.interrupted = true;
          if (!cur.error) cur.error = dr.error || '上次 PK 中断，已恢复半截草稿';
          pkTarget.pk[k] = cur;
        });
        pkTarget.streaming = false; pkTarget.interrupted = true;
        if (!pkTarget.pk.picked) pkTarget.content = '';
      }
      clearChatDraftNative(s.id);
    }
    saveChatSessions(targetWsId); syncChatTopbar(); renderChatPlanBox(); renderChatMessages(true); refreshChatFilesList(true);
    if (d.bgResponseId && typeof resumeOfficialBackgroundDraft === 'function') {
      resumeOfficialBackgroundDraft(d, s);
      return;
    }
    tipMsg(d.pk ? '✓ 已恢复 PK 半截草稿，可采用半截或单侧重试/续写' : '✓ 已恢复草稿，可点气泡下方「从断点继续」续写');
  }

  function stripHeavyForStorage(sess) {
    var msgs = Array.isArray(sess.messages) ? sess.messages.map(function (m) {
      if (!m) return m;
      var c = Object.assign({}, m);
      if (Array.isArray(c.images)) {
        c.images = c.images.map(function (im) {
          return { id: im.id || '', name: im.name || 'image.jpg', mime: im.mime || 'image/jpeg', width: im.width || 0, height: im.height || 0, thumb: im.thumb || '' };
        });
      }
      if (Array.isArray(c.cards)) {
        c.cards = c.cards.map(function (cd) {
          if (!cd) return cd;
          var cc = Object.assign({}, cd);
          if (typeof cc.output === 'string' && cc.output.length > 2400) cc.output = cc.output.slice(-2400);
          if (typeof cc.summary === 'string' && cc.summary.length > 1600) cc.summary = cc.summary.slice(0, 1600) + '…';
          if (Array.isArray(cc.diffLines) && cc.diffLines.length > 40) cc.diffLines = cc.diffLines.slice(0, 40);
          if (cc.kind === 'cred' && Array.isArray(cc.items)) {
            cc.items = cc.items.map(function (it) {
              if (!it) return it;
              return {
                id: it.id || '', name: it.name || '', accountLabel: it.accountLabel || '',
                siteUrl: it.siteUrl || '', apiBase: it.apiBase || '',
                apiKeysMasked: Array.isArray(it.apiKeysMasked) ? it.apiKeysMasked : (Array.isArray(it.apiKeys) ? it.apiKeys.map(maskKey) : []),
                keyCount: it.keyCount != null ? it.keyCount : (Array.isArray(it.apiKeys) ? it.apiKeys.length : 0)
              };
            });
          }
          if (Array.isArray(cc.images)) {
            cc.images = cc.images.map(function (im) {
              if (!im) return im;
              var cIm = Object.assign({}, im);
              if (typeof cIm.imageUrl === 'string' && cIm.imageUrl.indexOf('data:') === 0 && cIm.imageUrl.length > 65536) {
                cIm.imageUrl = cIm.attachId ? ('attach://' + cIm.attachId) : '';
              }
              if (typeof cIm.thumbUrl === 'string' && cIm.thumbUrl.indexOf('data:') === 0 && cIm.thumbUrl.length > 65536) {
                cIm.thumbUrl = '';
              }
              return cIm;
            });
          }
          return cc;
        });
      }
      return c;
    }) : [];
    var _copy = Object.assign({}, sess, { messages: msgs });
    delete _copy._draft; /* 草稿仅内存隔离，不进存储/备份 */
    (msgs || []).forEach(function (mm) { if (mm) delete mm._attachSnap; }); /* P1批二: 附件快照仅内存,防大文件进存储 */
    return _copy;
  }
  function loadChatSessions() {
    try {
      var arr = null;
      if (window.MirrorDb && typeof window.MirrorDb.hydrateChatSessions === 'function') {
        try { arr = window.MirrorDb.hydrateChatSessions(); } catch (eDbCs) {}
      }
      if (!Array.isArray(arr) || !arr.length) {
        var raw = localStorage.getItem(CHAT_SESS_LS);
        if (raw) arr = JSON.parse(raw);
      }
      if (arr) {
        if (Array.isArray(arr)) {
          chatSessions = arr.filter(Boolean).map(function (s) {
            if (!s.wsId) s.wsId = 'ws_workstation';
            if (!s.mode) s.mode = (s.agentMode === false) ? 'chat' : 'task';
            s.agentMode = s.mode !== 'chat'; /* continuous 与 task 同为 agent */
            s.drawMode = !!s.drawMode;
            s.pkMode = !!s.pkMode;
            if (!s.pkTargetB || typeof s.pkTargetB !== 'object' || !s.pkTargetB.model) s.pkTargetB = null;
            if (CHAT_DRAW_RATIOS.indexOf(s.drawRatio) < 0) s.drawRatio = 'auto';
            if (!s.lastDrawRatio || s.lastDrawRatio === 'auto' || CHAT_DRAW_RATIOS.indexOf(s.lastDrawRatio) < 0) s.lastDrawRatio = sessLastDrawRatio(s);
            s.webSearch = !!s.webSearch;
            if (CHAT_THINK_LEVELS.indexOf(s.thinkingLevel) < 0) s.thinkingLevel = 'auto';
            if (Array.isArray(s.messages)) {
              s.messages.forEach(function (m) {
                if (m && m.streaming) { m.streaming = false; m.interrupted = true; if (!m.error) m.error = '上次生成未完成，可从断点继续'; }
              });
            }
            return s;
          });
        }
      }
    } catch (e) {}
    var wid = getCurrentWsId();
    hydrateWorkspaceFromNativeArchive(wid);
    var inWs = getSessionsInWorkspace(wid);
    if (!inWs.length) {
      createNewChatSession(false, null, wid);
    } else {
      var lastId = (chatWsMeta[wid] && chatWsMeta[wid].lastSessId) || activeChatId;
      var matched = inWs.filter(function (s) { return s.id === lastId; })[0];
      activeChatId = matched ? matched.id : inWs[0].id;
    }
    var cur = activeChatSess();
    if (cur) setChatModeInternal(cur.mode || (cur.agentMode === false ? 'chat' : 'task'), false);
  }
  function saveChatSessions(targetWsId) {
    var archWsId = String(targetWsId || getCurrentWsId());
    var ordered = sortSessionsByRecentStable(chatSessions);
    scheduleSaveWorkspaceArchive(archWsId);
    var payload = ordered.map(stripHeavyForStorage);
    if (window.MirrorDb && typeof window.MirrorDb.syncChatSessionsAsync === 'function') {
      try { window.MirrorDb.syncChatSessionsAsync(payload, true); } catch (eDbCsW) {}
      if (typeof window.MirrorDb.isSqliteOnly === 'function' && window.MirrorDb.isSqliteOnly()) return true;
    }
    try {
      localStorage.setItem(CHAT_SESS_LS, JSON.stringify(payload));
      return true;
    } catch (e) {
      try {
        var curOrdered = sortSessionsByRecentStable(getSessionsInWorkspace(archWsId));
        var actIdx = -1;
        for (var ai = 0; ai < curOrdered.length; ai++) { if (curOrdered[ai] && curOrdered[ai].id === activeChatId) { actIdx = ai; break; } }
        if (actIdx > 0) { var actS = curOrdered.splice(actIdx, 1)[0]; curOrdered.unshift(actS); }
        localStorage.setItem(CHAT_SESS_LS, JSON.stringify(curOrdered.slice(0, 40).map(stripHeavyForStorage)));
        if (!window._lsQuotaWarnedAt || Date.now() - window._lsQuotaWarnedAt > 60000) {
          window._lsQuotaWarnedAt = Date.now();
          tipMsg('本地缓存空间不足，旧会话已自动归档至原生加密存储，仅在网页缓存保留最近 40 条');
        }
      } catch (e2) {
        if (!window._lsQuotaWarnedAt || Date.now() - window._lsQuotaWarnedAt > 60000) {
          window._lsQuotaWarnedAt = Date.now();
          tipMsg('本地会话缓存写入失败（空间已满），请清理旧会话或导出归档');
        }
      }
      return false;
    }
  }
  function activeChatSess() {
    var wid = getCurrentWsId();
    for (var i = 0; i < chatSessions.length; i++) {
      if (chatSessions[i] && chatSessions[i].id === activeChatId && (chatSessions[i].wsId || 'ws_workstation') === wid) {
        return chatSessions[i];
      }
    }
    var inWs = getSessionsInWorkspace(wid);
    if (!inWs.length) {
      return createNewChatSession(false, null, wid);
    }
    activeChatId = inWs[0].id;
    return inWs[0];
  }
  function pickDefaultChatTarget() {
    for (var i = 0; i < stations.length; i++) {
      var st = stations[i], accts = ensureAccounts(st);
      for (var j = 0; j < accts.length; j++) {
        var a = accts[j];
        if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, a)) continue;
        var cred = getCredFor(st, a) || {}; if (!callKeysOf(cred, st).length) continue;
        var m = a.testModel || st.lastOkModel || (Array.isArray(a.models) && a.models[0]) || (Array.isArray(st.models) && st.models[0]) || '';
        if (m) return { stId: st.id, acctId: a.id, model: m };
      }
    }
    for (var k = 0; k < stations.length; k++) {
      var st2 = stations[k], a2 = activeAcctOf(st2);
      if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st2, a2)) continue;
      if (callKeysOf(getCredFor(st2, a2) || {}, st2).length) return { stId: st2.id, acctId: a2.id, model: st2.testModel || st2.lastOkModel || 'gpt-4o-mini' };
    }
    return { stId: '', acctId: 'default', model: '' };
  }
  function createNewChatSession(render, initMode, wsIdOverride) {
    // NEVER call activeChatSess() here — prevents infinite recursion when deleting the last session!
    var wid = String(wsIdOverride || getCurrentWsId());
    var prevActive = null;
    for (var pi = 0; pi < chatSessions.length; pi++) {
      if (chatSessions[pi] && chatSessions[pi].id === activeChatId) { prevActive = chatSessions[pi]; break; }
    }
    var hadBgRunning = !!(prevActive && getSessionRunState(prevActive.id).running);
    var inWs = getSessionsInWorkspace(wid);
    var prev = inWs[0] || prevActive || chatSessions[0] || null;
    var tgt = (prev && prev.stId && prev.model) ? { stId: prev.stId, acctId: prev.acctId || 'default', model: prev.model } : pickDefaultChatTarget();
    var effMode = initMode && CHAT_MODES.indexOf(initMode) >= 0 ? initMode : 'task';
    var s = {
      id: genUniqueId('ch'),
      title: effMode === 'continuous' ? '新持续任务' : (effMode === 'task' ? '新任务' : '新对话'),
      stId: tgt.stId, acctId: tgt.acctId, model: tgt.model,
      wsId: wid,
      mode: effMode, agentMode: effMode !== 'chat', plan: [], drawMode: false, pkMode: false, pkTargetB: null, drawRatio: 'auto', lastDrawRatio: null, webSearch: false, thinkingLevel: 'auto',
      createdAt: Date.now(), updatedAt: Date.now(), messages: []
    };
    stashCurrentAttachments(prevActive ? prevActive.id : activeChatId);
    var _ciNew = document.getElementById('chatInput');
    if (_ciNew && prevActive) prevActive._draft = _ciNew.value;
    chatSessions.unshift(s);
    activeChatId = s.id;
    if (_ciNew) _ciNew.value = '';
    if (!chatWsMeta[wid]) chatWsMeta[wid] = {};
    chatWsMeta[wid].lastSessId = s.id;
    saveChatWsMeta();
    var newRun = getSessionRunState(s.id);
    newRun.canContinue = false; newRun.editingMsgIdx = -1; newRun.running = false; newRun.aborted = false; newRun.paused = false;
    chatPinnedFiles = []; chatAttachedFiles = []; chatAttachedImages = []; chatCurrentPlan = [];
    if (typeof resetChatAutoFollow === 'function') resetChatAutoFollow(true);
    saveChatSessions(wid);
    if (render) {
      syncChatTopbar(); renderChatPlanBox(); renderChatMessages(true); syncChatPinnedChips();
      if (hadBgRunning) tipMsg('已新建对话 · 原对话仍在后台继续运行');
    }
    return s;
  }

  var _chatStudioInited = false;
  function ensureChatStudioReady() {
    if (!_chatStudioInited) {
      _chatStudioInited = true;
      refreshLocalWorkspacesList();
      if (!chatActiveWs) {
        var savedWsId = chatCfg.activeWsId || 'ws_workstation';
        var foundWs = null;
        for (var wi = 0; wi < chatWorkspaces.length; wi++) {
          if (chatWorkspaces[wi] && chatWorkspaces[wi].id === savedWsId) { foundWs = chatWorkspaces[wi]; break; }
        }
        if (foundWs) chatActiveWs = foundWs;
        else ensureDefaultWorkstationActive(false);
      }
      loadChatSessions();
      checkUnfinishedChatDrafts();
    }
    if (!chatActiveWs) ensureDefaultWorkstationActive(false);
    var s = activeChatSess();
    if (!s.stId || !s.model) { var def = pickDefaultChatTarget(); if (def.stId) { s.stId = def.stId; s.acctId = def.acctId; s.model = def.model; } }
    setChatModeInternal(s.mode || (s.agentMode === false ? 'chat' : 'task'), false);
    if (Array.isArray(s.plan)) chatCurrentPlan = s.plan;
    syncChatTopbar(); syncChatResumeBanner(); renderChatPlanBox(); renderChatMessages(false); syncChatPinnedChips();
  }
  function onChatInputResize(el) { if (!el) return; el.style.height = 'auto'; el.style.height = Math.min(120, Math.max(36, el.scrollHeight)) + 'px'; if (chatRunState.running) syncChatTopbar(); }
  function onChatInputFocus(focused) {
    if (activeTab !== 'chat') { document.body.classList.remove('chat-typing'); return; }
    document.body.classList.toggle('chat-typing', !!focused);
  }
  (function bindChatViewportKeyboardSync() {
    if (typeof window === 'undefined' || !window.visualViewport || window.__jzVpKbBound) return;
    window.__jzVpKbBound = true;
    var baseH = window.innerHeight || 0;
    window.visualViewport.addEventListener('resize', function () {
      var curH = window.visualViewport.height || window.innerHeight || 0;
      if (curH > baseH) baseH = curH;
      if (document.body.classList.contains('chat-typing') && baseH > 0 && (baseH - curH) < 90) {
        document.body.classList.remove('chat-typing');
        var ci = document.getElementById('chatInput');
        if (ci && document.activeElement === ci) { try { ci.blur(); } catch (eB) {} }
      }
    });
  })();

  function providerDisplayName(p) {
    return p === 'github' ? 'GitHub' : (p === 'gitee' ? 'Gitee' : (p === 'gitlab' ? 'GitLab' : (p === 'gitea' ? 'Gitea' : (p === 'custom' ? (chatConnCfg.custom.name || '自定义') : '工作台'))));
  }
  function modeLabelOf(m) {
    return m === 'continuous' ? '持续模式' : (m === 'task' ? '任务模式' : '对话模式');
  }
  function isNativePersistentModel() { return false; }
  function setChatModeInternal(m, persist) {
    if (CHAT_MODES.indexOf(m) < 0) m = 'task';
    var s = activeChatSess();
    if (s) { s.mode = m; s.agentMode = (m !== 'chat'); if (persist) saveChatSessions(); }
  }
  function cycleChatMode() {
    var next = CHAT_MODES[(CHAT_MODES.indexOf(sessChatMode()) + 1) % CHAT_MODES.length];
    var s = activeChatSess();
    if (next === 'continuous') {
      if (s && isNativePersistentModel(s.model) && chatCfg.nativePersistent !== false) {
        tipMsg('已切换「持续模式」：检测到 gpt-6.3-astra，优先走 OpenAI 官方 24h 原生持续推理（不兼容自动回退本地）', 0, 'ok');
      } else if (s && Array.isArray(s.messages) && s.messages.length >= 6 && s.mode === 'chat') {
        tipMsg('已切换「持续模式」（长对话建议点右上角 + 新建工作台会话避免上下文干扰）');
      } else {
        tipMsg('已切换「持续模式」：验收闭环 · 前台保活 · 15步软确认 · 防空转看门狗');
      }
    } else if (next === 'task') {
      tipMsg('已切换「任务模式」：自主读写工作区 · 内置运行 Python/JS/HTML');
    } else {
      tipMsg('已切换「对话模式」：极速纯文本对话 · 零多余工具干扰');
    }
    setChatModeInternal(next, true);
    syncChatTopbar();
  }


  function syncChatTopbar() {
    var s = activeChatSess(), st = s && s.stId ? byId(s.stId) : null;
    var runCtx = getSessionRunState(s ? s.id : activeChatId);
    var lbl = document.getElementById('chatModelLabel');
    if (lbl) {
      var autoNameNow = (s && s.autoModelName) || chatCfg.autoModelName || '';
      if (chatCfg.autoSelectModel) {
        var dispAutoM = autoNameNow || (s && s.model) || '';
        lbl.textContent = dispAutoM ? ('⚡ auto/' + dispAutoM) : '⚡ auto · 选择同名模型';
      } else {
        lbl.textContent = (st && s.model) ? (st.name + ' · ' + s.model) : (s && s.model ? s.model : '选择中转站模型');
      }
    }
    var bgPill = document.getElementById('chatBgRunPill');
    if (bgPill) {
      var bgOthers = getRunningSessionsCount(s ? s.id : '');
      bgPill.classList.toggle('show', bgOthers > 0);
      if (bgOthers > 0) bgPill.textContent = '● 后台' + bgOthers;
    }
    var wsRow = document.getElementById('chatWsRow');
    var wsBtn = document.getElementById('chatWsBtn'), wsLbl = document.getElementById('chatWsLabel'), wsSub = document.getElementById('chatWsSub');
    var stagedN = (chatActiveWs && chatActiveWs.kind === 'git') ? Object.keys(chatGitStaged).length : 0;
    var isExternalWs = !!(chatActiveWs && !chatActiveWs.isDefault && chatActiveWs.id !== 'ws_workstation');
    var curWsId = getCurrentWsId();
    var wsSessCnt = getSessionsInWorkspace(curWsId).length;
    if (wsRow) wsRow.classList.toggle('show', isExternalWs || stagedN > 0);
    if (chatActiveWs) {
      var kindIco = chatActiveWs.kind === 'git' ? '🔗 ' : (chatActiveWs.kind === 'saf' ? '📁 ' : '🗂 ');
      if (wsLbl) wsLbl.textContent = kindIco + chatActiveWs.name;
      if (wsSub) wsSub.textContent = chatActiveWs.kind === 'git' ? (chatActiveWs.branch || 'main') : (wsSessCnt + '会话 ▾');
      if (wsBtn) wsBtn.classList.toggle('ok', isExternalWs);
    } else {
      if (wsLbl) wsLbl.textContent = '🗂 默认工作区';
      if (wsSub) wsSub.textContent = wsSessCnt + '会话 ▾';
      if (wsBtn) wsBtn.classList.remove('ok');
    }
    syncChatMemBtnUi();
    var gitBar = document.getElementById('chatGitPushBar'), gitInfo = document.getElementById('chatGitPushInfo');
    if (gitBar) gitBar.classList.toggle('show', !!(chatActiveWs && chatActiveWs.kind === 'git' && stagedN > 0));
    if (gitInfo) gitInfo.textContent = providerDisplayName(chatActiveWs && chatActiveWs.provider) + ' 待推送 ' + stagedN + ' 个文件改动';

    var _cm = sessChatMode(s);
    var modeBtn = document.getElementById('chatModeBtn');
    if (modeBtn) {
      modeBtn.classList.toggle('on', _cm === 'task');
      modeBtn.classList.toggle('cont-on', _cm === 'continuous');
      var mTxt = _cm === 'continuous' ? '持续' : (_cm === 'task' ? '任务' : '对话');
      modeBtn.innerHTML = esc(mTxt) + '<span class="pill-caret">▴</span>';
    }
    var thinkBtn = document.getElementById('chatThinkBtn');
    if (thinkBtn) {
      var tl = sessThinkLevel(s);
      thinkBtn.classList.toggle('think-on', tl !== 'auto');
      var tTxt = '思考:' + (CHAT_THINK_LABELS[tl] || '自动');
      thinkBtn.innerHTML = esc(tTxt) + '<span class="pill-caret">▴</span>';
    }
    var webBtn = document.getElementById('chatWebBtn');
    if (webBtn) {
      webBtn.classList.toggle('net-on', sessWebSearch(s));
      webBtn.textContent = '🌐 联网';
    }
    if (typeof syncChatV4038Controls === 'function') syncChatV4038Controls();
    var inp = document.getElementById('chatInput');
    if (inp) {
      inp.placeholder = runCtx.running
        ? (runCtx.isDrawRun ? '画图生成中，点右侧「停止」可取消…' : '输入纠偏指令，当前回合结束后自动插话…')
        : (sessDrawMode()
          ? '描述想画的画面（自动识别比例）…'
          : (sessPkMode(s)
            ? '输入问题，双模型同时 PK 对比…'
            : (_cm === 'continuous'
              ? '描述目标，自动拆解并验收…'
              : (_cm === 'task' ? '描述要执行或运行的任务…' : '发消息给镜站…'))));
    }
    var sendBtn = document.getElementById('chatSendBtn');
    if (sendBtn) {
      var hasInpTxt = !!(inp && inp.value && inp.value.trim());
      if (runCtx.running && !runCtx.isDrawRun && hasInpTxt) {
        sendBtn.classList.remove('stop'); sendBtn.textContent = '插话';
      } else {
        sendBtn.classList.toggle('stop', !!runCtx.running);
        sendBtn.textContent = runCtx.running ? '停止' : (runCtx.editingMsgIdx >= 0 ? '重发' : '发送');
      }
    }
    var strip = document.getElementById('chatAgentStrip'), meta = document.getElementById('chatAgentMeta');
    var pBtn = document.getElementById('chatAgentPauseBtn'), cBtn = document.getElementById('chatAgentContBtn'), sBtn = document.getElementById('chatAgentStopBtn'), sp = document.getElementById('chatAgentSpin');
    var ijBadge = document.getElementById('chatInterjectBadge');
    var ijCnt = Array.isArray(runCtx.pendingInterjections) ? runCtx.pendingInterjections.length : 0;
    if (ijBadge) { ijBadge.style.display = (!runCtx.isDrawRun && ijCnt > 0) ? '' : 'none'; ijBadge.textContent = '插话 ' + ijCnt; }
    var showStrip = !!(runCtx.running || runCtx.canContinue);
    if (strip) strip.classList.toggle('show', showStrip);
    if (sp) sp.style.display = runCtx.running && !runCtx.paused ? '' : 'none';
    var editN = Object.keys(runCtx.editedFiles || {}).length;
    if (meta) meta.textContent = runCtx.running
      ? ((runCtx.paused ? '[已暂停] ' : '') + (runCtx.statusText || ('执行中 · 第 ' + runCtx.step + ' 步')) + (editN ? (' · 已改 ' + editN + ' 文件') : ''))
      : ('已执行 ' + runCtx.step + ' 步（检查点已存）· 点右侧继续');
    if (cBtn) cBtn.style.display = (!runCtx.running && runCtx.canContinue) ? '' : 'none';
    if (pBtn) { pBtn.style.display = (runCtx.running && !runCtx.isDrawRun) ? '' : 'none'; pBtn.textContent = runCtx.paused ? '继续' : '暂停'; }
    if (sBtn) sBtn.style.display = runCtx.running ? '' : 'none';
  }
  function toggleChatWebSearch() {
    var s = activeChatSess(); if (!s) return;
    s.webSearch = !s.webSearch;
    saveChatSessions();
    syncChatTopbar();
    tipMsg(s.webSearch ? '✓ 已开启联网搜索与搜图（不兼容渠道将自动降级剥离）' : '已关闭联网搜索（对话默认零 tools，最高兼容性）', 0, 'ok');
  }
  function renderChatPlanBox() {
    var box = document.getElementById('chatPlanBox'), ttl = document.getElementById('chatPlanTitle'), pct = document.getElementById('chatPlanPct'), lst = document.getElementById('chatPlanList');
    if (!box || !lst) return;
    if (!Array.isArray(chatCurrentPlan) || !chatCurrentPlan.length) { box.classList.remove('show'); return; }
    box.classList.add('show');
    var doneC = chatCurrentPlan.filter(function (x) { return x && x.status === 'completed'; }).length;
    var doing = chatCurrentPlan.filter(function (x) { return x && x.status === 'in_progress'; })[0];
    if (ttl) ttl.textContent = doing ? ('进行中：' + doing.title) : (doneC === chatCurrentPlan.length ? '✓ 验收清单全部通过' : '工作台验收清单');
    if (pct) pct.textContent = doneC + '/' + chatCurrentPlan.length + ' ▾';
    lst.innerHTML = chatCurrentPlan.map(function (it) {
      var cls = it.status === 'completed' ? 'done' : (it.status === 'in_progress' ? 'doing' : '');
      var mark = it.status === 'completed' ? '✓ ' : (it.status === 'in_progress' ? '▸ ' : '');
      return '<div class="chat-plan-item ' + cls + '"><span class="chat-plan-dot"></span><span>' + esc(mark + (it.title || '')) + '</span></div>';
    }).join('');
  }

  /* ---------- 1. 内置 Python (Pyodide WASM) & Node/JS (V8) 运行沙盒（零外部软件！） ---------- */
  var _builtinRunResolvers = {};
  var _pyIframeEl = null, _pyIframeReady = false, _pyInitQueue = [];
  var _lastBuiltinRun = null;

  function detectRunnableLang(pathOrLang, codeSample) {
    var s = String(pathOrLang || '').toLowerCase().trim();
    if (s === 'py' || s === 'python' || s === 'python3' || /\.py$/i.test(s)) return 'python';
    if (s === 'js' || s === 'javascript' || s === 'node' || s === 'nodejs' || /\.(?:m?js|cjs)$/i.test(s)) return 'javascript';
    if (s === 'html' || s === 'htm' || s === 'svg' || /\.(?:html?|svg)$/i.test(s)) return 'html';
    if (codeSample && /^\s*<!doctype\s+html|^\s*<html/i.test(codeSample)) return 'html';
    return '';
  }

  window.addEventListener('message', function (ev) {
    if (!ev || (ev.origin !== 'null' && ev.origin !== location.origin)) return;
    var d = ev.data; if (!d) return;
    if (d.__jzPyBoot === 1) {
      if (!_pyIframeEl || !ev.source || ev.source !== _pyIframeEl.contentWindow) return;
      _pyIframeReady = true;
      var q = _pyInitQueue.slice(); _pyInitQueue = [];
      q.forEach(function (fn) { try { fn(); } catch (e) {} });
      return;
    }
    if (d.__jzRun === 1 && d.runId && _builtinRunResolvers[d.runId]) {
      var h = _builtinRunResolvers[d.runId];
      if (!h.iframe || !ev.source || ev.source !== h.iframe.contentWindow) return;
      if (d.type === 'log') {
        if (h.onLog) h.onLog(d.stream || 'stdout', String(d.text || ''));
      } else if (d.type === 'done') {
        delete _builtinRunResolvers[d.runId];
        if (h.timer) clearTimeout(h.timer);
        if (h.cleanup) h.cleanup();
        h.resolve({
          ok: !!d.ok,
          exitCode: d.exitCode != null ? d.exitCode : (d.ok ? 0 : 1),
          stdout: String(d.stdout || ''),
          stderr: String(d.stderr || ''),
          changedFiles: d.changedFiles || {},
          deletedFiles: Array.isArray(d.deletedFiles) ? d.deletedFiles : []
        });
      }
    }
  });

  async function collectWorkspaceFilesForSandbox(targetWs) {
    var ws = targetWs || chatActiveWs || ensureDefaultWorkstationActive(false);
    if (ws.kind === 'git') {
      var out = {};
      var _stgC = gitStateFor(ws).staged;
      Object.keys(_stgC).forEach(function (k) { var nk = normalizeWsRelPath(k); if (nk !== null && !_stgC[k].deleted) out[nk] = _stgC[k].content; });
      return out;
    }
    var r = await callWsNative('wsReadBundle', [ws.id, 15, 150000]);
    return (r && r.ok && r.files && typeof r.files === 'object') ? r.files : {};
  }
  window.__museSandboxEvent = function (runId, ev) {
    if (!runId || !ev || !_builtinRunResolvers[runId]) return;
    var h = _builtinRunResolvers[runId];
    if (ev.type === 'log') {
      if (h.onLog) h.onLog(ev.stream || 'stdout', String(ev.text || ''));
    } else if (ev.type === 'done') {
      delete _builtinRunResolvers[runId];
      if (h.timer) clearTimeout(h.timer);
      if (h.cleanup) { try { h.cleanup(); } catch (e) {} }
      h.resolve({
        ok: !!ev.ok,
        exitCode: ev.exitCode != null ? ev.exitCode : (ev.ok ? 0 : 1),
        stdout: String(ev.stdout || ''),
        stderr: String(ev.stderr || ''),
        changedFiles: (ev.changedFiles && typeof ev.changedFiles === 'object') ? ev.changedFiles : {},
        deletedFiles: Array.isArray(ev.deletedFiles) ? ev.deletedFiles : []
      });
    }
  };

  async function syncSandboxChangesBack(changedFiles, deletedFiles, targetWs) {
    /* P1批二 沙盒写回路径穿越/盲签: 先全量校验(规范化/重复/冲突/上限/
       敏感路径)再弹确认;确认框带每文件字数与内容头,不再只列路径盲签。
       任一非法整批拒绝,不部分写回。 */
    var rawCh = (changedFiles && typeof changedFiles === 'object') ? Object.keys(changedFiles) : [];
    var rawDl = Array.isArray(deletedFiles) ? deletedFiles : [];
    if (!rawCh.length && !rawDl.length) return { ok: true, synced: [], deleted: [], failed: [], snapshotId: '' };
    var MAX_FILES = 50, MAX_PER = 512 * 1024, MAX_TOTAL = 2 * 1024 * 1024;
    var writes = [], deletes = [], seen = {}, problems = [], totalChars = 0;
    rawCh.forEach(function (rp) {
      var p = normalizeWsRelPath(typeof rp === 'string' ? rp : '');
      if (p === null) { problems.push(rp + '(非法或越界路径)'); return; }
      if (seen[p]) { problems.push(p + '(重复路径)'); return; }
      seen[p] = 'write';
      var val = String(changedFiles[rp] == null ? '' : changedFiles[rp]);
      if (val.length > MAX_PER) { problems.push(p + '(单文件超 512KB)'); return; }
      totalChars += val.length;
      writes.push({ path: p, content: val });
    });
    rawDl.forEach(function (rp) {
      var p = normalizeWsRelPath(typeof rp === 'string' ? rp : '');
      if (p === null) { problems.push(String(rp) + '(删除路径非法或越界)'); return; }
      if (seen[p]) { problems.push(p + '(写/删冲突或重复)'); return; }
      seen[p] = 'delete';
      deletes.push(p);
    });
    if (writes.length + deletes.length > MAX_FILES) problems.push('文件数超上限 ' + MAX_FILES);
    if (totalChars > MAX_TOTAL) problems.push('总内容超 2MB 上限');
    if (problems.length) {
      return { ok: false, synced: [], deleted: [], snapshotId: '', failed: problems.map(function (x) { return { path: x, op: 'validate', error: '写回校验未通过，整批未写回' }; }) };
    }
    var sensitive = writes.concat(deletes.map(function (p) { return { path: p }; })).filter(function (w) {
      return /(^|\/)(\.env[^/]*|signing|[^/]*\.(key|pem|p12|keystore)|credentials[^/]*|[^/]*secret[^/]*)$/i.test(w.path);
    }).map(function (w) { return w.path; });
    var previewLines = [];
    writes.slice(0, 12).forEach(function (w) {
      var head = w.content.replace(/\s+/g, ' ').slice(0, 60);
      previewLines.push('写 ' + w.path + '（' + w.content.length + ' 字）' + (head ? ('：' + head + '…') : '（空）'));
    });
    if (writes.length > 12) previewLines.push('…另有 ' + (writes.length - 12) + ' 个写入文件');
    deletes.slice(0, 12).forEach(function (p) { previewLines.push('删 ' + p); });
    if (deletes.length > 12) previewLines.push('…另有 ' + (deletes.length - 12) + ' 个删除文件');
    if (sensitive.length) previewLines.push('⚠ 含敏感路径：' + sensitive.join(', '));
    if (!(await appConfirm(previewLines.join('\n') + '\n（写回前会自动创建可撤回快照）', { title: '确认写回文件变更？', okText: '写回' }))) {
      return { ok: true, synced: [], deleted: [], failed: [], snapshotId: '', skippedByUser: true };
    }
    var ws = targetWs || chatActiveWs || ensureDefaultWorkstationActive(false);
    var snapId = 'sb_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 10000).toString(36);
    var synced = [], deleted = [], failed = [];
    for (var i = 0; i < writes.length; i++) {
      var w = writes[i];
      if (ws.kind === 'git') {
        gitStateFor(ws).staged[w.path] = { deleted: false, content: w.content };
        synced.push(w.path);
      } else {
        var wr = await callWsNative('wsWriteFile', [ws.id, w.path, w.content, snapId]);
        if (wr && wr.ok) synced.push(w.path);
        else failed.push({ path: w.path, op: 'write', error: (wr && wr.error) || '原生写入失败' });
      }
    }
    for (var j = 0; j < deletes.length; j++) {
      var dp = deletes[j];
      if (ws.kind === 'git') {
        gitStateFor(ws).staged[dp] = { deleted: true, content: '' };
        deleted.push(dp);
      } else {
        var dr = await callWsNative('wsDeleteFile', [ws.id, dp, snapId]);
        if (dr && dr.ok) deleted.push(dp);
        else failed.push({ path: dp, op: 'delete', error: (dr && dr.error) || '原生删除失败' });
      }
    }
    if ((synced.length || deleted.length) && chatActiveWs && ws.id === chatActiveWs.id) refreshChatFilesList(true);
    return { ok: failed.length === 0, synced: synced, deleted: deleted, failed: failed, snapshotId: snapId };
  }

  function runBuiltInJsSandbox(code, entryPath, wsFiles, args, onLog, ownerSessId) {
    return new Promise(function (resolve) {
      if (!window.MuseBridge || typeof MuseBridge.sandboxRunJs !== 'function') {
        resolve({ ok: false, exitCode: 1, stdout: '', stderr: '内置 JS 沙盒需要原生隔离运行环境（请使用镜站原生 APK）', changedFiles: {}, deletedFiles: [] });
        return;
      }
      var runId = 'js_' + (++chatSeq);
      var cleanup = function () {
        if (window.MuseBridge && typeof MuseBridge.sandboxCancelRun === 'function') {
          try { MuseBridge.sandboxCancelRun(runId); } catch (e) {}
        }
      };
      var timer = setTimeout(function () {
        if (_builtinRunResolvers[runId]) {
          delete _builtinRunResolvers[runId]; cleanup();
          resolve({ ok: false, exitCode: 124, stdout: '', stderr: 'JS 执行超时（30秒）', changedFiles: {}, deletedFiles: [] });
        }
      }, 30000);
      _builtinRunResolvers[runId] = { resolve: resolve, onLog: onLog, timer: timer, cleanup: cleanup, sessId: ownerSessId || '', kind: 'js' };
      try {
        MuseBridge.sandboxRunJs(runId, String(code || ''), String(entryPath || 'main.js'), JSON.stringify(wsFiles || {}), JSON.stringify(args || []));
      } catch (e) {
        delete _builtinRunResolvers[runId]; clearTimeout(timer);
        resolve({ ok: false, exitCode: 1, stdout: '', stderr: String(e), changedFiles: {}, deletedFiles: [] });
      }
    });
  }

  async function runBuiltInPythonSandbox(code, entryPath, wsFiles, args, onLog, ownerSessId) {
    return await new Promise(function (resolve) {
      if (!window.MuseBridge || typeof MuseBridge.sandboxRunPy !== 'function') {
        resolve({ ok: false, exitCode: 1, stdout: '', stderr: '内置 Python 沙盒需要原生隔离运行环境（请使用镜站原生 APK）', changedFiles: {}, deletedFiles: [] });
        return;
      }
      var runId = 'py_' + (++chatSeq);
      var cleanup = function () {
        if (window.MuseBridge && typeof MuseBridge.sandboxCancelRun === 'function') {
          try { MuseBridge.sandboxCancelRun(runId); } catch (e) {}
        }
      };
      var timer = setTimeout(function () {
        if (_builtinRunResolvers[runId]) {
          delete _builtinRunResolvers[runId]; cleanup();
          resolve({ ok: false, exitCode: 124, stdout: '', stderr: 'Python 执行超时（90秒），已重置物理隔离引擎', changedFiles: {}, deletedFiles: [] });
        }
      }, 90000);
      _builtinRunResolvers[runId] = { resolve: resolve, onLog: onLog, timer: timer, cleanup: cleanup, sessId: ownerSessId || '', kind: 'py' };
      try {
        MuseBridge.sandboxRunPy(runId, String(code || ''), String(entryPath || 'main.py'), JSON.stringify(wsFiles || {}), JSON.stringify(args || []));
      } catch (e) {
        delete _builtinRunResolvers[runId]; clearTimeout(timer);
        resolve({ ok: false, exitCode: 1, stdout: '', stderr: String(e), changedFiles: {}, deletedFiles: [] });
      }
    });
  }

  async function runBuiltInCodeUnified(lang, entryPath, codeStr, args, onLog, targetWs, ownerSessId) {
    if (entryPath) {
      var _normEntry = normalizeWsRelPath(String(entryPath));
      if (_normEntry === null) return { ok: false, exitCode: 1, stdout: '', stderr: '安全拦截：非法或越界的入口文件路径 ' + entryPath, syncedFiles: [], syncOk: false, syncFailed: [] };
      entryPath = _normEntry;
    }
    var ws = targetWs || chatActiveWs || ensureDefaultWorkstationActive(false);
    var wsFiles = await collectWorkspaceFilesForSandbox(ws);
    var effCode = codeStr;
    if ((!effCode || !effCode.length) && entryPath) {
      if (wsFiles[entryPath] != null) effCode = wsFiles[entryPath];
      else if (ws.kind === 'git') effCode = await gitReadRawFile(entryPath, ws);
      else { var rf = await callWsNative('wsReadRawFile', [ws.id, entryPath]); effCode = (rf && rf.ok) ? rf.content : null; }
      if (effCode == null) return { ok: false, exitCode: 1, stdout: '', stderr: '未找到目标文件: ' + entryPath, syncedFiles: [], syncOk: true, syncFailed: [] };
    }
    var res = (lang === 'python')
      ? await runBuiltInPythonSandbox(effCode, entryPath || 'main.py', wsFiles, args || [], onLog, ownerSessId)
      : await runBuiltInJsSandbox(effCode, entryPath || 'main.js', wsFiles, args || [], onLog, ownerSessId);
    var syncRes = await syncSandboxChangesBack(res.changedFiles, res.deletedFiles, ws);
    res.syncedFiles = syncRes.synced;
    res.snapshotId = syncRes.snapshotId || '';
    res.deletedSyncedFiles = syncRes.deleted;
    res.syncOk = syncRes.ok;
    res.syncFailed = syncRes.failed;
    if (!syncRes.ok) {
      var failTxt = syncRes.failed.map(function (f) { return f.path + ' (' + f.op + ': ' + f.error + ')'; }).join('; ');
      res.stderr = (res.stderr ? (res.stderr + '\n') : '') + '[工作区写回失败] 以下变更未能持久化：' + failTxt;
      res.ok = false;
    }
    return res;
  }

  /* 用户点击代码块 / WRITE卡片 / 文件列表的「▶ 运行」弹窗 */
  function openBuiltInRunModal(lang, title, entryPath, codeStr) {
    _lastBuiltinRun = { lang: lang, title: title, entryPath: entryPath, codeStr: codeStr, stderr: '' };
    document.getElementById('chatRunTitle').textContent = (lang === 'python' ? '🐍 ' : '⚡ ') + (title || entryPath || '运行程序');
    document.getElementById('chatRunSub').textContent = lang === 'python' ? '内置 CPython 3.12 (WASM) · 免外部软件' : '内置 V8 / Node 兼容沙盒 · 免外部软件';
    var outEl = document.getElementById('chatRunOut'), fixBtn = document.getElementById('chatRunFixBtn');
    if (outEl) outEl.textContent = '正在启动内置运行引擎…\n';
    if (fixBtn) fixBtn.style.display = 'none';
    document.getElementById('chatRunModal').classList.add('open');
    layerPush('chatRun');
    executeBuiltInModalRun();
  }
  var _builtinRunning = false;
  async function executeBuiltInModalRun() {
    if (!_lastBuiltinRun) return;
    if (_builtinRunning) { tipMsg('代码运行中，请稍候'); return; }
    _builtinRunning = true;
    try { return await _executeBuiltInModalRunInner(); } finally { _builtinRunning = false; }
  }
  async function _executeBuiltInModalRunInner() {
    var outEl = document.getElementById('chatRunOut'), fixBtn = document.getElementById('chatRunFixBtn');
    var liveBuf = '';
    if (outEl) outEl.textContent = '运行中…\n';
    if (fixBtn) fixBtn.style.display = 'none';
    var r = await runBuiltInCodeUnified(_lastBuiltinRun.lang, _lastBuiltinRun.entryPath, _lastBuiltinRun.codeStr, [], function (stream, chunk) {
      liveBuf += chunk;
      if (outEl) { outEl.textContent = liveBuf.slice(-16000); outEl.scrollTop = outEl.scrollHeight; }
    });
    var finalTxt = (r.stdout || '') + (r.stderr ? ((r.stdout ? '\n' : '') + '[stderr]\n' + r.stderr) : '');
    if (!finalTxt.trim()) finalTxt = '(程序运行完成，无控制台输出)';
    var syncBadge = '';
    if (r.syncedFiles && r.syncedFiles.length) syncBadge += ' · 已写回 ' + r.syncedFiles.join(', ');
    if (r.syncFailed && r.syncFailed.length) syncBadge += ' · 写回失败 ' + r.syncFailed.map(function (x) { return x.path; }).join(', ');
    finalTxt += '\n\n[exit ' + r.exitCode + syncBadge + ']';
    _lastBuiltinRun.snapshotId = r.snapshotId || '';
    _lastBuiltinRun.stderr = r.ok ? '' : (r.stderr || r.stdout || ('exit ' + r.exitCode));
    if (outEl) { outEl.textContent = finalTxt; outEl.scrollTop = outEl.scrollHeight; }
    if (fixBtn) fixBtn.style.display = r.ok ? 'none' : '';
  }
  function rerunLastBuiltInCode() { executeBuiltInModalRun(); }
  function closeChatRunModal() { document.getElementById('chatRunModal').classList.remove('open'); layerPop('chatRun'); }
  function sendRunErrorsToCodex() {
    if (!_lastBuiltinRun) return;
    var target = _lastBuiltinRun.entryPath || _lastBuiltinRun.title || '程序';
    var err = _lastBuiltinRun.stderr || '';
    closeChatRunModal();
    sendChatPrompt('内置引擎运行 ' + target + ' 时报以下错误，请定位原因、修复代码并用 run_code 验证通过：\n```\n' + err.slice(0, 3000) + '\n```');
  }
  function runWorkspaceFileSmart(relPath) {
    var lang = detectRunnableLang(relPath, '');
    if (lang === 'html') { previewWorkspaceFile(relPath); return; }
    if (lang === 'python' || lang === 'javascript') { openBuiltInRunModal(lang, relPath, relPath, ''); return; }
    tipMsg('该文件类型暂不支持直接运行');
  }
  function runChatCodeByIdx(idx, langHint) {
    var txt = _chatCodeCopyBuf[idx]; if (!txt) return;
    var lang = detectRunnableLang(langHint, txt);
    if (lang === 'html') { openChatPreview('代码实时预览.html', txt); return; }
    if (lang === 'python' || lang === 'javascript') { openBuiltInRunModal(lang, lang === 'python' ? 'snippet.py' : 'snippet.js', '', txt); return; }
  }

  /* ---------- 2. 跨站聚合模型选择 + 智能自动选模 + 备用模型链 + 故障转移护栏 ---------- */
  var _chatModelPickPurpose = 'main';
  function openChatModelOverlay(purpose) {
    _chatModelPickPurpose = (purpose === 'pkB' || purpose === 'draw') ? purpose : 'main';
    var si = document.getElementById('chatModelSearch'); if (si) si.value = '';
    var tEl = document.getElementById('chatModelTitle');
    if (tEl) tEl.textContent = _chatModelPickPurpose === 'draw' ? '选择 AI 画图模型' : (_chatModelPickPurpose === 'pkB' ? '选择 PK 对比模型 B' : '全站模型与备用链');
    var c0 = document.getElementById('chatAutoSelectChk'); if (c0) c0.checked = !!chatCfg.autoSelectModel;
    var c1 = document.getElementById('chatAutoSwitchChk'); if (c1) c1.checked = chatCfg.autoSwitch !== false;
    var c2 = document.getElementById('chatAllowPaidFailoverChk'); if (c2) c2.checked = !!chatCfg.allowPaidFailover;
    var okBtn = document.getElementById('chatModelOnlyOkBtn'); if (okBtn) okBtn.classList.toggle('on', !!_chatModelOnlyOk);
    if (typeof syncChatStrategyButtons === 'function') syncChatStrategyButtons();
    if (_chatModelProbeCtl && _chatModelProbeCtl.running) updateChatModelProbeBtn(true, _chatModelProbeCtl.done, _chatModelProbeCtl.total);
    else updateChatModelProbeBtn(false, 0, 0);
    renderChatBackupChainChips();
    renderChatModelPicker();
    var ovM = document.getElementById('chatModelOverlay');
    ovM.classList.add('open'); layerPush('chatModel');
    staggerModalRows(ovM, '.chat-auto-card, .mo-item');
  }
  function closeChatModelOverlay() { document.getElementById('chatModelOverlay').classList.remove('open'); layerPop('chatModel'); }
  function toggleChatAutoSelectModel(on, closeAfter) {
    chatCfg.autoSelectModel = !!on; saveChatCfgOnly();
    var c0 = document.getElementById('chatAutoSelectChk'); if (c0) c0.checked = !!chatCfg.autoSelectModel;
    syncChatTopbar();
    if (document.getElementById('chatModelOverlay').classList.contains('open')) renderChatModelPicker();
    if (closeAfter && chatCfg.autoSelectModel) closeChatModelOverlay();
    tipMsg(chatCfg.autoSelectModel
      ? '✓ 已开启智能自动选模：提问时按题型与延迟自动挑选最佳模型'
      : '已关闭自动选模，将固定使用当前所选模型');
  }
  function toggleChatAutoSwitch(on) {
    chatCfg.autoSwitch = !!on; saveChatCfgOnly();
    tipMsg(chatCfg.autoSwitch ? '已开启自动故障转移' : '已关闭自动故障转移：失败如实报错不换模（自动选模只决定首选）', 0, 'ok');
  }
  function toggleChatPaidFailover(on) {
    chatCfg.allowPaidFailover = !!on; saveChatCfgOnly();
    tipMsg(chatCfg.allowPaidFailover ? '允许故障转移时切至其他/高价站点' : '已开启禁高价护栏：转移候选过滤已知高价/旗舰异档（自动选模不绕过）');
  }
  function renderChatBackupChainChips() {
    var wrap = document.getElementById('chatBackupChainWrap'); if (!wrap) return;
    var arr = Array.isArray(chatCfg.backupModels) ? chatCfg.backupModels : [];
    if (!arr.length) {
      wrap.innerHTML = '<span style="font-size:11px;color:var(--dim)">备用模型链：未设置（点下方模型右侧「+备用」按顺序添加）</span>';
      return;
    }
    wrap.innerHTML = '<span style="font-size:11px;color:var(--sub);margin-right:2px">备用链:</span>' + arr.map(function (b, bi) {
      var st = byId(b.stId);
      return '<button type="button" class="chat-backup-chip" onclick="removeChatBackupIdx(' + bi + ')" title="点击移除">' + (bi + 1) + '. ' + esc((st ? st.name + '·' : '') + b.model) + ' ✕</button>';
    }).join('');
  }
  function removeChatBackupIdx(bi) {
    if (!Array.isArray(chatCfg.backupModels)) return;
    chatCfg.backupModels.splice(bi, 1); saveChatCfgOnly(); renderChatBackupChainChips(); renderChatModelPicker();
  }
  function toggleChatBackupByRowIdx(idx) {
    var item = _chatModelRowsRef[idx]; if (!item || !item.model) return;
    if (!Array.isArray(chatCfg.backupModels)) chatCfg.backupModels = [];
    var exIdx = -1;
    for (var i = 0; i < chatCfg.backupModels.length; i++) {
      var b = chatCfg.backupModels[i];
      if (b.stId === item.stId && (b.acctId || 'default') === (item.acctId || 'default') && b.model === item.model) { exIdx = i; break; }
    }
    if (exIdx >= 0) { chatCfg.backupModels.splice(exIdx, 1); tipMsg('已移出备用链：' + item.model); }
    else {
      if (chatCfg.backupModels.length >= 6) { tipMsg('备用模型链最多设置 6 个'); return; }
      chatCfg.backupModels.push({ stId: item.stId, acctId: item.acctId || 'default', model: item.model });
      tipMsg('已加入备用链 #' + chatCfg.backupModels.length + '：' + item.model);
    }
    saveChatCfgOnly(); renderChatBackupChainChips(); renderChatModelPicker();
  }
  var _chatModelRowsRef = [];
  var _chatModelOnlyOk = false;
  var _chatModelProbeCtl = null;
  function toggleChatModelOnlyOk() {
    _chatModelOnlyOk = !_chatModelOnlyOk;
    var btn = document.getElementById('chatModelOnlyOkBtn');
    if (btn) btn.classList.toggle('on', _chatModelOnlyOk);
    renderChatModelPicker();
  }
  function updateChatModelProbeBtn(running, done, total) {
    var btn = document.getElementById('chatModelProbeAllBtn');
    if (!btn) return;
    btn.textContent = running ? ('停止(' + done + '/' + total + ')') : '全部测连通';
  }
  async function runChatAllModelsProbe() {
    if (_chatModelProbeCtl && _chatModelProbeCtl.running) {
      var oldCtl = _chatModelProbeCtl;
      _chatModelProbeCtl = null;
      oldCtl.stopped = true;
      oldCtl.running = false;
      if (oldCtl.abort) oldCtl.abort.stop();
      updateChatModelProbeBtn(false, 0, 0);
      tipMsg('已停止模型连通探测');
      return;
    }
    var abortCtl = makeBatchAbort();
    var ctl = { running: true, stopped: false, abort: abortCtl, done: 0, total: 0 };
    _chatModelProbeCtl = ctl;
    updateChatModelProbeBtn(true, 0, 0);
    try {
      var tasks = [], dedupMap = {};
      for (var si = 0; si < stations.length && !ctl.stopped; si++) {
        var st = stations[si]; if (!byId(st.id)) continue; syncActiveToAccount(st);
        var accts = ensureAccounts(st);
        for (var ai = 0; ai < accts.length && !ctl.stopped; ai++) {
          var a = accts[ai];
          if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, a)) continue;
          var cred = getCredFor(st, a) || {}, ks = callKeysOf(cred, st);
          if (!ks.length) continue;
          var models = (Array.isArray(a.models) && a.models.length) ? a.models.slice() : ((Array.isArray(st.models) && st.models.length) ? st.models.slice() : []);
          if (!models.length) {
            var vstPre = makeAcctRunner(st, a);
            try {
              var fetched = await abortCtl.race(fetchModelsSmart(vstPre, cred));
              if (fetched === BATCH_ABORTED || ctl.stopped) break;
              if (fetched && fetched.ok && fetched.models && fetched.models.length) {
                applyStationModelsCatalog(vstPre, fetched.models, { complete: fetched.complete !== false, source: fetched.source });
                commitAcctRunner(vstPre, { onlyFields: ['models', 'modelsSource', 'testModel', 'testModelStale', 'testModelPendingVerify'] });
                models = fetched.models.slice();
              }
            } catch (eCat) {}
          }
          if (!models.length && (a.testModel || st.lastOkModel)) models = [a.testModel || st.lastOkModel];
          if (!models.length) continue;
          if (!st._modelVerifyMap) st._modelVerifyMap = {};
          var ak = acctKeyOf(st, a);
          if (!st._modelVerifyMap[ak]) st._modelVerifyMap[ak] = {};
          var baseKey = String(st.apiBase || st.siteUrl || '');
          var chatModels = models.filter(function (m) { var k = (typeof modelKindOf === 'function') ? modelKindOf(m).kind : 'chat'; return k === 'chat' || k === 'embedding'; });
          if (typeof sortModelsForDisplayAndProbe === 'function') chatModels = sortModelsForDisplayAndProbe(chatModels, st, a);
          chatModels.slice(0, 60).forEach(function (m) {
            var sig = baseKey + '||' + ks[0] + '||' + m;
            if (dedupMap[sig]) {
              dedupMap[sig].targets.push({ st: st, acct: a, ak: ak, model: m });
            } else {
              var entry = { st: st, acct: a, cred: cred, key: ks[0], keys: ks.slice(0, 3), model: m, targets: [{ st: st, acct: a, ak: ak, model: m }] };
              dedupMap[sig] = entry;
              tasks.push(entry);
            }
          });
        }
      }
      if (ctl.stopped) return;
      ctl.total = tasks.length;
      if (_chatModelProbeCtl === ctl) updateChatModelProbeBtn(true, 0, ctl.total);
      if (!tasks.length) {
        tipMsg('未找到可探测的模型目录，请先在站点页配置密钥');
        return;
      }
      if (window.MuseBridge && typeof MuseBridge.clearDnsCache === 'function') { try { MuseBridge.clearDnsCache(); } catch (eD) {} }
      var cursor = 0, lastRenderAt = 0, stInFlight = Object.create(null), stStat = Object.create(null);
      async function acquireStSlot(sid) {
        while ((stInFlight[sid] || 0) >= 2 && !ctl.stopped) {
          await new Promise(function (res) { setTimeout(res, 120); });
        }
        stInFlight[sid] = (stInFlight[sid] || 0) + 1;
      }
      function releaseStSlot(sid) {
        stInFlight[sid] = Math.max(0, (stInFlight[sid] || 1) - 1);
      }
      async function worker() {
        while (cursor < tasks.length && !ctl.stopped) {
          var item = tasks[cursor++];
          var sidLock = item.st ? item.st.id : '';
          var stInfo = stStat[sidLock] || (stStat[sidLock] = { okN: 0, consecFail: 0, consecTerm: 0, termRsn: '', wrapped: '', fams: Object.create(null) });
          var itemFk = (typeof probeFamilySlotKey === 'function') ? probeFamilySlotKey(item.model) : 'openai';
          var famInfo = stInfo.fams[itemFk] || (stInfo.fams[itemFk] = { okN: 0, idN: 0, failN: 0, wrapped: '' });
          if (stInfo.wrapped || famInfo.wrapped) {
            ctl.done++;
            if (_chatModelProbeCtl === ctl) updateChatModelProbeBtn(true, ctl.done, ctl.total);
            continue;
          }
          await acquireStSlot(sidLock);
          var vst = makeAcctRunner(item.st, item.acct), t0 = Date.now(), r = null;
          var tryKeys = (Array.isArray(item.keys) && item.keys.length) ? item.keys : [item.key];
          try {
            for (var ki = 0; ki < tryKeys.length && !ctl.stopped; ki++) {
              r = await abortCtl.race(probeExplicitModelWithKey(vst, Object.assign({}, item.cred, { apiKey: tryKeys[ki], keys: [tryKeys[ki]], _abort: abortCtl }), item.model));
              if (r === BATCH_ABORTED || (r && r.aborted) || ctl.stopped) break;
              if (r && (r.ok || r.skipped)) break;
              if (!(r && (r.keyRejected || r.permDenied || r.modelMissing))) break;
            }
          } catch (eP) {
            r = { ok: false, model: item.model, text: '不通 · 接口异常' };
          } finally {
            releaseStSlot(sidLock);
          }
          if (r === BATCH_ABORTED || (r && r.aborted) || ctl.stopped) break;
          if (!r) r = { ok: false, model: item.model, text: '不通 · 接口异常' };
          var ms = Math.max(1, Date.now() - t0);
          var ok = !!(r && r.ok);
          if (ok) {
            stInfo.okN++; stInfo.consecFail = 0; stInfo.consecTerm = 0; stInfo.termRsn = '';
            famInfo.okN++; famInfo.idN = 0; famInfo.failN = 0;
          } else if (!(r && r.skipped)) {
            stInfo.consecFail++;
            famInfo.failN++;
            var tr0 = r.accountBanned ? '账号已被封禁' : (r.keyRejected ? '密钥被拒' : (r.upstreamUnavailable ? '站方暂时不可用' : ''));
            if (tr0) {
              if (tr0 === stInfo.termRsn) stInfo.consecTerm++; else { stInfo.termRsn = tr0; stInfo.consecTerm = 1; }
              if (stInfo.consecTerm >= 3 && stInfo.okN === 0) stInfo.wrapped = tr0;
            } else { stInfo.consecTerm = 0; stInfo.termRsn = ''; }
            if (r.blocked || r.identity) {
              famInfo.idN++;
              if (famInfo.idN >= 3 && famInfo.okN === 0) famInfo.wrapped = '客户端身份被拒';
            } else { famInfo.idN = 0; }
            if (!famInfo.wrapped && famInfo.failN >= 8 && famInfo.okN === 0) famInfo.wrapped = '连续失败';
            if (stInfo.consecFail >= 16 && stInfo.okN === 0) stInfo.wrapped = '连续失败';
          }
          var txt = formatConnRowText({ ok: ok, ms: ms, model: item.model, respModel: r && r.respModel, text: r && r.text });
          item.targets.forEach(function (tg) {
            if (!tg.st._modelVerifyMap) tg.st._modelVerifyMap = {};
            if (!tg.st._modelVerifyMap[tg.ak]) tg.st._modelVerifyMap[tg.ak] = {};
            tg.st._modelVerifyMap[tg.ak][tg.model] = { ok: ok, skipped: !!(r && r.skipped), ms: ms, stream: !!(r && r.stream), respModel: r && r.respModel, text: ok ? '' : String(txt || '').slice(0, 72), at: Date.now() };
            if (ok) {
              recordModelLiveSuccess(tg.st, tg.acct, tg.model, ms);
              if (typeof syncConnFromModelProbe === 'function') {
                syncConnFromModelProbe(tg.st, tg.acct, tg.model, { ok: true, ms: ms, stream: !!(r && r.stream), respModel: r && r.respModel, ua: r && r.ua, tier: r && r.tier, web: !!(r && r.web), at: Date.now() }, { noUi: true });
              }
            }
            else if (r && r.skipped) { /* 不参与测通不记失败/不熔断 */ }
            else {
              var pKey = tg.st.id + '::' + (tg.acct && tg.acct.id || 'default') + '::' + tg.model;
              chatModelHealth[pKey] = { ok: false, ms: 0, at: Date.now(), failCount: 1, reason: txt };
              chatModelBreaker[pKey] = { until: Date.now() + 3 * 60 * 1000, code: 0, reason: txt, failCount: 1 };
            }
          });
          if (ok) noteKeyResult(vst, 0, 'ok', r && r.web ? 'probe+web' : undefined, 'callable');
          commitAcctRunner(vst, { onlyFields: [], skipFields: ['testModel', 'testModelStale', 'testModelPendingVerify'] });
          ctl.done++;
          if (_chatModelProbeCtl === ctl) updateChatModelProbeBtn(true, ctl.done, ctl.total);
          var now = Date.now();
          if (now - lastRenderAt > 260) {
            lastRenderAt = now;
            if (document.getElementById('chatModelOverlay').classList.contains('open')) renderChatModelPicker();
          }
        }
      }
      var workers = [];
      for (var w = 0; w < Math.min(5, tasks.length); w++) workers.push(worker());
      await Promise.all(workers);
      saveChatHealthStore();
      saveStations(true);
      if (document.getElementById('chatModelOverlay').classList.contains('open')) renderChatModelPicker();
      if (!ctl.stopped) tipMsg('✓ 已完成 ' + ctl.done + ' 个模型的连通探测');
    } finally {
      ctl.running = false;
      if (_chatModelProbeCtl === ctl) {
        _chatModelProbeCtl = null;
        updateChatModelProbeBtn(false, 0, 0);
      }
    }
  }

  /* ---------- 2.5 v4.0.37 智能自动选模路由引擎（意图识别 + 能力匹配 + 线路健康与延迟打分） ---------- */
  function isNonChatUtilityModel(model) {
    /* v4.0.69：与 modelKindOf 同口径——默认挑探针模型/聊天选模时
       非 chat 类型一律靠后（站里有聊天模型就不默认拿生图模型探活，
       只有非 chat 模型时才用非 chat 探活）；realtime/audio-preview
       是聊天选模的额外排除（类型上仍算 chat），保留原口径 */
    if (typeof modelKindOf === 'function' && modelKindOf(model).kind !== 'chat') return true;
    var m = String(model || '').toLowerCase();
    return /realtime|audio-preview|^mj_|sdxl/.test(m);
  }
  function classifyChatPromptIntent(userText, opts) {
    opts = opts || {};
    var txt = String(userText || '').trim();
    var mode = opts.mode || sessChatMode() || 'task';
    var hasImages = !!opts.hasImages;
    var hasFiles = !!opts.hasFiles;
    var totalChars = Number(opts.totalChars || txt.length);
    var thinkLvl = opts.thinkingLevel || sessThinkLevel();

    if (hasImages) return { key: 'vision', label: '多模态识图' };
    if (mode === 'continuous') return { key: 'persistent', label: '持续自主任务' };

    var codeRe = /```|\b(function|class|def|import|SELECT|FROM|const|let|var|async|await|public|private|package|return|Exception|Error|Traceback|SyntaxError|TypeError|NullPointer|docker|kubectl|gradle|npm|pip|git|bash|sql|json|html|css|regex|api)\b|代码|编程|程序|脚本|报错|排错|调试|修复|漏洞|重构|算法|审查|接口|正则|编译|安卓|前端|后端|数据库|网页|组件|函数|类库|小游戏|贪吃蛇/i;
    var reasonRe = /证明|推导|数学|微积分|概率|方程|几何|逻辑|深度推理|奥数|架构设计|权衡|方案对比|深度分析|系统性分析|论文|研报|财报|商业模式|策略|复盘|根因|博弈|推导过程|为什么会|原理是什么/i;
    var writeRe = /改写|润色|翻译|文案|写一篇|文章|故事|小说|邮件|演讲|标题|周报|日报|简历|报告|总结|大纲|润饰|作文|诗歌|检讨|通知|公文/i;

    var hasCodeCue = codeRe.test(txt);
    var hasReasonCue = reasonRe.test(txt);
    var hasLongCue = totalChars >= 6000 || /总结全文|通读|整份|长文|翻译全文|提取要点/i.test(txt);
    var hasWriteCue = writeRe.test(txt);

    // 若当前句较短且无明确新意图（如“继续”、“改一下第2步”、“详细说说”），结合最近 2 轮对话语境判断
    if (!hasCodeCue && !hasReasonCue && !hasLongCue && !hasWriteCue && txt.length <= 42 && Array.isArray(opts.recentMsgs) && opts.recentMsgs.length) {
      var prevUserTexts = [];
      for (var ri = opts.recentMsgs.length - 1; ri >= 0 && prevUserTexts.length < 2; ri--) {
        var rm = opts.recentMsgs[ri];
        if (rm && rm.role === 'user' && rm.content) prevUserTexts.push(String(rm.content));
      }
      var ctxStr = prevUserTexts.join('\n');
      if (ctxStr) {
        if (codeRe.test(ctxStr)) hasCodeCue = true;
        else if (reasonRe.test(ctxStr)) hasReasonCue = true;
        else if (writeRe.test(ctxStr)) hasWriteCue = true;
      }
    }

    if (hasFiles || hasCodeCue) return { key: 'coding', label: '代码与工程' };
    if (thinkLvl === 'high' || thinkLvl === 'xhigh' || hasReasonCue || (txt.length >= 220 && (txt.match(/[？?]/g) || []).length >= 2)) {
      return { key: 'reasoning', label: '深度推理' };
    }
    if (hasLongCue) return { key: 'long_context', label: '长文本处理' };
    if (hasWriteCue) return { key: 'creative', label: '写作与语言' };
    if (txt.length <= 68 && !opts.webSearch) return { key: 'quick', label: '日常快问' };
    return { key: 'general', label: '综合对话' };
  }
  function scoreModelForIntent(modelName, intentKey, opts) {
    var m = String(modelName || '').toLowerCase();
    var sc = 20;
    var isClaudeOpus = /claude.*opus/.test(m);
    var isClaudeSonnet = /claude.*sonnet|claude-4|claude-3\.7|claude-3-7|claude-3\.5|claude-3-5/.test(m) && !/haiku/.test(m);
    var isClaudeHaiku = /claude.*haiku/.test(m);
    var isGpt6 = /gpt-6/.test(m);
    var isGpt5 = /gpt-5/.test(m) && !/mini|nano/.test(m);
    var isGpt5Mini = /gpt-5.*(mini|nano)|gpt-4\.1-mini|gpt-4\.1-nano|gpt-4o-mini/.test(m);
    var isGpt4Flag = /gpt-4\.5|gpt-4\.1(?!-mini|-nano)|gpt-4o(?!-mini)/.test(m);
    var isCodex = /codex/.test(m);
    var isOSeries = /(^|[\/:_])(o3|o4|o1)(?!-mini)/.test(m);
    var isOMini = /(^|[\/:_])(o4-mini|o3-mini|o1-mini)/.test(m);
    var isGemPro = /gemini.*(3|2\.5|2\.0).*pro|gemini-pro/.test(m);
    var isGemFlash = /gemini.*flash/.test(m);
    var isDsR1 = /deepseek.*(r1|reasoner)/.test(m);
    var isDsV3 = /deepseek.*(v3|chat|coder)/.test(m);
    var isQwenCoder = /qwen.*coder/.test(m);
    var isQwenReason = /qwq|qwen3-235|qwen.*max/.test(m);
    var isQwenFast = /qwen.*(turbo|flash|plus|7b|14b|32b)/.test(m);
    var isGrokFlag = /grok-(4|3)(?!-mini|-fast)/.test(m);
    var isGrokFast = /grok-.*(mini|fast)/.test(m);
    var isKimiOrGlm = /kimi|moonshot|glm-4|doubao/.test(m);
    var isFastTier = isGemFlash || isGpt5Mini || isClaudeHaiku || isGrokFast || /flash|mini|nano|lite|haiku|turbo/.test(m);
    var isVision = isVisionCapableModel(m);

    if (intentKey === 'vision') {
      if (!isVision) return -220;
      sc += 95;
      if (isGpt6 || isGpt5 || isGpt4Flag) sc += 34;
      else if (isClaudeSonnet || isClaudeOpus) sc += 32;
      else if (isGemPro) sc += 30;
      else if (isGemFlash) sc += 24;
      else if (/qwen.*vl|qvq|glm-4v/.test(m)) sc += 22;
      else sc += 14;
      return sc;
    }
    if (intentKey === 'persistent') {
      /* gpt-6.3-astra experimental native persistent bias removed */
      if (isClaudeOpus || isClaudeSonnet) sc += 48;
      else if (isGpt6 || isGpt5 || isCodex) sc += 46;
      else if (isOSeries || isGemPro) sc += 38;
      else if (isDsR1 || isDsV3) sc += 26;
      else if (isFastTier) sc -= 10;
      return sc;
    }
    if (intentKey === 'coding') {
      if (isClaudeSonnet || isClaudeOpus) sc += 62;
      else if (isCodex || isGpt6 || isGpt5) sc += 60;
      else if (isGpt4Flag || isOSeries || isGrokFlag) sc += 48;
      else if (isGemPro) sc += 45;
      else if (isDsV3 || isDsR1 || isQwenCoder) sc += 40;
      else if (isOMini) sc += 30;
      else if (isFastTier) sc += 10;
      if (opts && opts.needTools && (isClaudeSonnet || isClaudeOpus || isGpt6 || isGpt5 || isGpt4Flag || isGemPro || isDsV3)) sc += 8;
      return sc;
    }
    if (intentKey === 'reasoning') {
      if (isOSeries || isGpt6) sc += 64;
      else if (isDsR1 || isClaudeOpus || isGrokFlag) sc += 60;
      else if (isGpt5 || isGemPro || isClaudeSonnet) sc += 50;
      else if (isOMini || isQwenReason) sc += 40;
      else if (isFastTier) sc += 6;
      return sc;
    }
    if (intentKey === 'long_context') {
      if (isGemPro) sc += 64;
      else if (isGemFlash) sc += 54;
      else if (isClaudeSonnet || isClaudeOpus || isGpt4Flag || isGpt5 || isGpt6) sc += 44;
      else if (/kimi|moonshot|qwen-long|deepseek/.test(m)) sc += 40;
      return sc;
    }
    if (intentKey === 'creative') {
      if (isClaudeSonnet || isClaudeOpus) sc += 60;
      else if (isGpt6 || isGpt5 || isGpt4Flag) sc += 54;
      else if (isDsV3 || isGemPro || isKimiOrGlm) sc += 44;
      else if (/qwen.*max|qwen3/.test(m)) sc += 38;
      return sc;
    }
    if (intentKey === 'quick') {
      if (isGemFlash) sc += 60;
      else if (isGpt5Mini || isClaudeHaiku || isGrokFast) sc += 58;
      else if (isDsV3 || isQwenFast) sc += 48;
      else if (isGpt4Flag || isClaudeSonnet) sc += 20;
      else if (isDsR1 || isOSeries || isClaudeOpus) sc += 4;
      return sc;
    }
    if (isGpt6 || isGpt5 || isClaudeSonnet) sc += 50;
    else if (isGemPro || isGpt4Flag || isClaudeOpus || isGrokFlag) sc += 46;
    else if (isDsV3 || isGemFlash || isKimiOrGlm) sc += 38;
    else if (isFastTier) sc += 26;
    return sc;
  }
  var _autoCatalogPullAt = {};
  function getModelHealthState(st, acct, model) {
    var stId = st ? st.id : '';
    var aId = (acct && acct.id) || 'default';
    var ak = st ? acctKeyOf(st, acct) : '';
    var mKey = stId + '::' + aId + '::' + model;
    var vMap = (st && st._modelVerifyMap && st._modelVerifyMap[ak]) || null;
    var vr = vMap ? vMap[model] : null;
    var hr = chatModelHealth[mKey] || null;
    var inStCool = isStationInCooldown(stId, aId);
    var inMCool = isModelInCooldown(stId, aId, model);
    var vrAt = (vr && vr.at) ? Number(vr.at) : 0;
    var hrAt = (hr && hr.at) ? Number(hr.at) : 0;
    var latest = (hr && (!vr || hrAt >= vrAt)) ? hr : vr;
    var provenOk = !inStCool && !inMCool && !!(latest && latest.ok === true);
    var knownBad = inStCool || inMCool || !!(latest && latest.ok === false && (Date.now() - (latest.at || 0) < 30 * 60 * 1000));
    var ms = (latest && latest.ms > 0) ? latest.ms : ((vr && vr.ms > 0) ? vr.ms : 0);
    return { provenOk: provenOk, knownBad: knownBad, inStCool: inStCool, inMCool: inMCool, vr: vr, hr: hr, ms: ms, failCount: (hr && hr.failCount) || 0 };
  }

  function buildDiversifiedAutoFallbacks(sortedCands, excludeSig, maxCount) {
    var cap = maxCount || 18;
    var out = [], usedSig = {};
    if (excludeSig) usedSig[excludeSig] = true;
    var seenStAcct = {};
    for (var i = 0; i < sortedCands.length && out.length < cap; i++) {
      var c = sortedCands[i];
      if (!c || usedSig[c.sig]) continue;
      var saKey = c.stId + '::' + c.acctId;
      if (seenStAcct[saKey]) continue;
      seenStAcct[saKey] = 1;
      usedSig[c.sig] = true;
      out.push(c);
    }
    var seenStFam = {};
    for (var j = 0; j < sortedCands.length && out.length < cap; j++) {
      var c2 = sortedCands[j];
      if (!c2 || usedSig[c2.sig]) continue;
      var famKey = c2.stId + '::' + c2.acctId + '::' + detectModelFamily(c2.model);
      if (seenStFam[famKey]) continue;
      seenStFam[famKey] = 1;
      usedSig[c2.sig] = true;
      out.push(c2);
    }
    for (var k = 0; k < sortedCands.length && out.length < cap; k++) {
      var c3 = sortedCands[k];
      if (!c3 || usedSig[c3.sig]) continue;
      usedSig[c3.sig] = true;
      out.push(c3);
    }
    return out;
  }

  function collectAutoModelCandidates(intentKey, opts) {
    opts = opts || {};
    var sess = opts.sess || activeChatSess();
    var bkList = Array.isArray(chatCfg.backupModels) ? chatCfg.backupModels : [];
    var requireVision = (intentKey === 'vision' || !!opts.requireVision);
    var preferFastVision = !!opts.preferFastVision;
    var cands = [];
    var seen = {};
    stations.forEach(function (st) {
      if (!st) return;
      syncActiveToAccount(st);
      ensureAccounts(st).forEach(function (a) {
        if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, a)) return;
        if (typeof isAcctBanned === 'function' && isAcctBanned(st, a)) return;
        var cred = getCredFor(st, a) || {};
        if (!callKeysOf(cred, st).length) return;
        var cs = connSummaryFor(st, a);
        var delSetC = {};
        (Array.isArray(a.deletedModels) ? a.deletedModels : []).forEach(function (d) { if (d) delSetC[String(d).toLowerCase()] = true; });
        (Array.isArray(st.deletedModels) ? st.deletedModels : []).forEach(function (d) { if (d) delSetC[String(d).toLowerCase()] = true; });
        var models = (Array.isArray(a.models) && a.models.length) ? a.models.slice() : ((Array.isArray(st.models) && st.models.length) ? st.models.slice() : []);
        if (!models.length && (a.testModel || st.lastOkModel)) models = [a.testModel || st.lastOkModel];
        models.forEach(function (m) {
          if (!m || delSetC[String(m).toLowerCase()] || isNonChatUtilityModel(m)) return;
          var sig = st.id + '::' + a.id + '::' + m;
          if (seen[sig]) return;
          seen[sig] = true;
          var hs = getModelHealthState(st, a, m);
          var score = scoreModelForIntent(m, intentKey, opts);
          var tags = [];
          var tier = 2;
          if (hs.knownBad) {
            tier = 0;
            score -= 520;
            if (hs.failCount > 1) score -= Math.min(200, hs.failCount * 40);
          } else if (requireVision && !isVisionCapableModel(m)) {
            tier = 0;
            score -= 400;
          } else if (hs.provenOk) {
            tier = 3;
            score += 240;
            if (hs.ms > 0 && hs.ms < 1000) score += 10;
            else if (hs.ms > 0 && hs.ms < 2500) score += 5;
            tags.push('实测可用' + (hs.ms ? (' ' + hs.ms + 'ms') : ''));
          } else if (cs && cs.ok) {
            tier = 2;
            score += 100;
            tags.push('站通');
          } else if (a.state === 'error' || (cs && !cs.ok && !cs.staleModel && !cs.noKey && !cs.skipped)) {
            tier = 1;
            score -= 40;
          } else {
            tier = 2;
            score += 60;
          }
          if (preferFastVision && tier >= 2) {
            var mlFast = String(m || '').toLowerCase();
            if (/gemini.*flash|gpt-4\.1|gpt-4o|claude.*sonnet|claude.*haiku/.test(mlFast)) score += 26;
            else if (/gpt-6|o1|o3|opus/.test(mlFast)) score -= 18;
          }
          if (a.live && a.live.balance != null) {
            if (a.live.balance <= 0) {
              if (tier === 2) tier = 1;
              score -= 70;
            } else {
              score += 8;
            }
          }
          if (a.state === 'error') score -= 24;
          for (var bi = 0; bi < bkList.length; bi++) {
            if (bkList[bi].stId === st.id && (bkList[bi].acctId || 'default') === a.id && bkList[bi].model === m) {
              score += 10; break;
            }
          }
          if (!hs.knownBad && sess && sess.stId === st.id && (sess.acctId || 'default') === a.id && sess.model === m && (!requireVision || isVisionCapableModel(m))) {
            score += (tier === 3 ? 14 : 4);
          }
          if (typeof applyPricingAndSpeedScore === 'function') {
            score = applyPricingAndSpeedScore(score, st, a, m, tags);
          }
          cands.push({
            sig: sig, st: st, stId: st.id, acct: a, acctId: a.id, cred: cred, model: m,
            score: score, tier: tier, vr: hs.vr, provenOk: hs.provenOk, knownBad: hs.knownBad,
            inCool: hs.inStCool || hs.inMCool, tags: tags
          });
        });
      });
    });
    cands.sort(function (x, y) {
      if (y.tier !== x.tier) return y.tier - x.tier;
      return y.score - x.score;
    });
    return cands;
  }
  async function selectAutoChatTarget(userText, opts) {
    opts = opts || {};
    var intent = classifyChatPromptIntent(userText, opts);
    var toPull = [];
    var nowMs = Date.now();
    stations.forEach(function (st) {
      if (!st || toPull.length >= 5) return;
      ensureAccounts(st).forEach(function (a) {
        if (toPull.length >= 5) return;
        var c = getCredFor(st, a) || {};
        if (!callKeysOf(c, st).length) return;
        var hasCatalog = (Array.isArray(a.models) && a.models.length > 0) || (Array.isArray(st.models) && st.models.length > 0);
        var pullKey = st.id + '::' + a.id;
        var lastTry = _autoCatalogPullAt[pullKey] || 0;
        if (!hasCatalog && (nowMs - lastTry > 15 * 60 * 1000)) {
          _autoCatalogPullAt[pullKey] = nowMs;
          toPull.push({ st: st, acct: a, cred: c });
        }
      });
    });
    if (toPull.length) {
      tipMsg('✨ 正在同步全站模型目录以智能选模…');
      await Promise.all(toPull.map(async function (it) {
        var vst = makeAcctRunner(it.st, it.acct);
        try {
          var fetched = await fetchModelsSmart(vst, it.cred);
          if (fetched && fetched.ok && fetched.models && fetched.models.length) {
            applyStationModelsCatalog(vst, fetched.models, { complete: fetched.complete !== false });
            commitAcctRunner(vst, { onlyFields: ['models', 'testModel', 'testModelStale', 'testModelPendingVerify'] });
          }
        } catch (e) {}
      }));
    }
    var cands = collectAutoModelCandidates(intent.key, opts);
    if (!cands.length) return null;
    var sessRef = opts.sess || activeChatSess();
    var targetAutoModel = String(opts.autoModelName || (sessRef && sessRef.autoModelName) || chatCfg.autoModelName || '').trim();
    if (targetAutoModel) {
      var sameAll = cands.filter(function (c) {
        return c.model === targetAutoModel || c.model.toLowerCase() === targetAutoModel.toLowerCase() || isSameTierModelMatch(targetAutoModel, c.model);
      });
      if (sameAll.length) {
        sameAll.sort(function (a, b) {
          var aExact = a.model.toLowerCase() === targetAutoModel.toLowerCase() ? 1 : 0;
          var bExact = b.model.toLowerCase() === targetAutoModel.toLowerCase() ? 1 : 0;
          if (b.tier !== a.tier) return b.tier - a.tier;
          if (bExact !== aExact) return bExact - aExact;
          return b.score - a.score;
        });
        var sameViable = sameAll.filter(function (c) { return c.tier >= 1 && !c.knownBad; });
        var samePool = sameViable.length ? sameViable : sameAll;
        var bestSame = samePool[0];
        var sameFallbacks = samePool.slice(1, 12);
        var reasonSame = ['auto/' + targetAutoModel, '同名择优'];
        if (bestSame.tags && bestSame.tags.length) reasonSame.push(bestSame.tags[0]);
        else if (bestSame.tier === 0) reasonSame.push('冷却兜底');
        return { best: bestSame, ranked: sameFallbacks, intent: intent, autoModelName: targetAutoModel, reason: reasonSame.join(' · ') };
      }
    }
    var viable = cands.filter(function (c) { return c.tier >= 1 && !c.knownBad; });
    var pool = viable.length ? viable : cands;
    var best = pool[0];
    var diversified = buildDiversifiedAutoFallbacks(pool, best.sig, 18);
    var reasonParts = [intent.label];
    if (best.tags && best.tags.length) reasonParts.push(best.tags[0]);
    else if (best.tier === 0) reasonParts.push('全站冷却兜底');
    return { best: best, ranked: diversified, intent: intent, autoModelName: best.model, reason: reasonParts.join(' · ') };
  }

  function renderChatModelPicker() {
    var listEl = document.getElementById('chatModelList'), subEl = document.getElementById('chatModelSub'); if (!listEl) return;
    var q = (document.getElementById('chatModelSearch') ? document.getElementById('chatModelSearch').value : '').trim().toLowerCase();
    var sess = activeChatSess(); _chatModelRowsRef = []; var html = [], stCount = 0, mCount = 0, anyVerified = false;
    var bkList = Array.isArray(chatCfg.backupModels) ? chatCfg.backupModels : [];
    if (!q && _chatModelPickPurpose === 'draw' && chatCfg.drawModel && chatCfg.drawModel.model) {
      html.push('<div class="chat-auto-card on">' +
        '<div class="chat-auto-card-main">' +
          '<div class="chat-auto-card-t">🎨 当前画图模型：' + esc(chatCfg.drawModel.model) + '</div>' +
          '<div class="chat-auto-card-s">画图只用下面手动指定的模型，不自动切换</div>' +
        '</div>' +
        '<button type="button" class="mini-act" onclick="event.stopPropagation();clearManualDrawModel()">清除指定</button>' +
      '</div>');
    } else if (_chatModelPickPurpose === 'main') {
      var curAutoM = (sess && sess.autoModelName) || chatCfg.autoModelName || '';
      var groupMap = {};
      stations.forEach(function (stG) {
        if (!stG) return;
        syncActiveToAccount(stG);
        ensureAccounts(stG).forEach(function (aG) {
          if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(stG, aG)) return;
          if (typeof isAcctBanned === 'function' && isAcctBanned(stG, aG)) return;
          var crG = getCredFor(stG, aG) || {};
          if (!callKeysOf(crG, stG).length) return;
          var msG = (Array.isArray(aG.models) && aG.models.length) ? aG.models : ((Array.isArray(stG.models) && stG.models.length) ? stG.models : []);
          if (!msG.length && (aG.testModel || stG.lastOkModel)) msG = [aG.testModel || stG.lastOkModel];
          msG.forEach(function (mG) {
            if (!mG || isNonChatUtilityModel(mG)) return;
            var lowG = mG.toLowerCase();
            if (q && lowG.indexOf(q) < 0 && ('auto/' + lowG).indexOf(q) < 0) return;
            var hsG = getModelHealthState(stG, aG, mG);
            if (_chatModelOnlyOk && !hsG.provenOk) return;
            if (!groupMap[lowG]) groupMap[lowG] = { name: mG, total: 0, okN: 0, bestMs: 0, stNames: [] };
            var gObj = groupMap[lowG];
            gObj.total++;
            if (hsG.provenOk) {
              gObj.okN++;
              if (hsG.ms > 0 && (!gObj.bestMs || hsG.ms < gObj.bestMs)) gObj.bestMs = hsG.ms;
            }
            if (gObj.stNames.indexOf(stG.name) < 0 && gObj.stNames.length < 3) gObj.stNames.push(stG.name);
          });
        });
      });
      var autoGroups = Object.keys(groupMap).map(function (k) { return groupMap[k]; }).filter(function (g) { return g && g.total >= 2; });
      autoGroups.sort(function (a, b) {
        if ((b.okN > 0 ? 1 : 0) !== (a.okN > 0 ? 1 : 0)) return (b.okN > 0 ? 1 : 0) - (a.okN > 0 ? 1 : 0);
        if (b.total !== a.total) return b.total - a.total;
        return a.name.localeCompare(b.name);
      });
      if (autoGroups.length) {
        html.push('<div class="ck-row head"><div class="ck-name">⚡ 同名模型自动路由（auto/ · 智能选最快可用站 · ' + autoGroups.length + ' 组）</div></div>');
        autoGroups.slice(0, q ? 80 : 30).forEach(function (g) {
          var isAutoSel = !!(chatCfg.autoSelectModel && curAutoM && curAutoM.toLowerCase() === g.name.toLowerCase());
          var gIdx = _chatModelRowsRef.length;
          _chatModelRowsRef.push({ autoGroup: true, model: g.name });
          var metaTags = '<span class="mo-tag">' + g.total + '站</span>' +
            (g.okN > 0 ? ('<span class="mo-tag ok"> · ' + g.okN + '通' + (g.bestMs ? (' ' + g.bestMs + 'ms') : '') + '</span>') : '') +
            (g.stNames.length ? ('<span class="mo-tag" style="color:var(--dim);font-weight:500"> · ' + esc(g.stNames.join('/')) + '</span>') : '');
          html.push('<div class="mo-item' + (isAutoSel ? ' mo-sel' : '') + '"><span class="mo-name" onclick="pickChatModelByIdx(' + gIdx + ')">⚡ auto/' + esc(g.name) + (isAutoSel ? '<span class="mo-tag ok"> · 当前</span>' : '') + metaTags + '</span><span class="mo-ops"><button class="mini-act' + (isAutoSel ? ' on' : '') + '" onclick="pickChatModelByIdx(' + gIdx + ')">' + (isAutoSel ? '已选' : '自动路由') + '</button></span></div>');
        });
      }
    }
    stations.forEach(function (st) {
      syncActiveToAccount(st);
      ensureAccounts(st).forEach(function (a) {
        if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, a)) return;
        if (typeof isAcctBanned === 'function' && isAcctBanned(st, a)) return;
        var cred = getCredFor(st, a) || {}; if (!callKeysOf(cred, st).length) return;
        stCount++;
        var dispSt = acctDisplayName(st, a), ak = acctKeyOf(st, a), vMap = (st._modelVerifyMap && st._modelVerifyMap[ak]) || null;
        if (vMap && Object.keys(vMap).length) anyVerified = true;
        var cbInfo = chatCircuitBreaker[st.id + '::' + a.id];
        var coolTxt = (cbInfo && cbInfo.until > Date.now()) ? (' · 冷却中(' + Math.ceil((cbInfo.until - Date.now()) / 60000) + 'm)') : '';
        var models = (Array.isArray(a.models) && a.models.length) ? a.models : ((Array.isArray(st.models) && st.models.length) ? st.models : []);
        if (!models.length && (a.testModel || st.lastOkModel)) models = [a.testModel || st.lastOkModel];
        var isDrawPick = _chatModelPickPurpose === 'draw';
        var filtered = models.filter(function (m) {
          if (isDrawPick && !((typeof modelKindOf === 'function' && modelKindOf(m).kind === 'image') || (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(m)))) return false;
          var matchQ = !q || m.toLowerCase().indexOf(q) >= 0 || dispSt.toLowerCase().indexOf(q) >= 0;
          if (!matchQ) return false;
          if (_chatModelOnlyOk && !isDrawPick) {
            var vr0 = vMap ? vMap[m] : null;
            return !!(vr0 && vr0.ok);
          }
          return true;
        });
        if (!filtered.length && (q || _chatModelOnlyOk || isDrawPick)) return;
        html.push('<div class="ck-row head"><div class="ck-name">' + esc(dispSt) + ' · ' + (isDrawPick ? (filtered.length + ' 画图模型') : (models.length ? (models.length + ' 模型') : '未拉目录')) + esc(coolTxt) + '</div></div>');
        if (!filtered.length) {
          var ci = _chatModelRowsRef.length; _chatModelRowsRef.push({ stId: st.id, acctId: a.id, model: null, pullOnly: true });
          html.push('<div class="mo-item"><span class="mo-name" style="color:var(--sub)">暂未拉取目录 · 点右侧拉取</span><span class="mo-ops"><button class="mini-act on" onclick="pickChatModelByIdx(' + ci + ')">拉取模型</button></span></div>');
          return;
        }
        if (typeof sortModelsForDisplayAndProbe === 'function') filtered = sortModelsForDisplayAndProbe(filtered, st, a);
        filtered.slice(0, 120).forEach(function (m) {
          mCount++;
          var isSel = _chatModelPickPurpose === 'main' && !chatCfg.autoSelectModel && sess && sess.stId === st.id && (sess.acctId || 'default') === a.id && sess.model === m;
          var isDrawSel = chatCfg.drawModel && chatCfg.drawModel.stId === st.id && (chatCfg.drawModel.acctId || 'default') === a.id && chatCfg.drawModel.model === m;
          var _pkB = sessPkTargetB(sess);
          var isPkB = _chatModelPickPurpose === 'pkB' && _pkB && _pkB.stId === st.id && (_pkB.acctId || 'default') === a.id && _pkB.model === m;
          var bkPos = -1;
          for (var bi = 0; bi < bkList.length; bi++) {
            if (bkList[bi].stId === st.id && (bkList[bi].acctId || 'default') === a.id && bkList[bi].model === m) { bkPos = bi + 1; break; }
          }
          var vr = vMap ? vMap[m] : null, selfTag = modelKindSelfTestTag(m);
          var vTag = selfTag ? '' : (vr ? (vr.skipped ? '<span class="mo-tag"> · ' + esc(vr.text || '画图模型自测') + '</span>' : (vr.ok ? '<span class="mo-tag ok"> · 畅通' + (vr.ms ? '(' + vr.ms + 'ms)' : '') + '</span>' : '<span class="mo-tag err"> · 不通</span>')) : '');
          var pTag = isNativePersistentModel(m) ? '<span class="mo-tag ok"> · 24h持续</span>' : '';
          var dTag = selfTag || ((typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(m)) ? '<span class="mo-tag draw"> · 🎨画图</span>' : '');
          var prTag = (typeof formatModelPriceTagHtml === 'function') ? formatModelPriceTagHtml(st.id, m) : '';
          var spTag = (typeof formatModelSpeedTagHtml === 'function') ? formatModelSpeedTagHtml(st.id, a.id, m) : '';
          var rowOn = isSel || isPkB || (_chatModelPickPurpose === 'draw' && isDrawSel);
          var btnTxt = _chatModelPickPurpose === 'draw' ? (isDrawSel ? '当前画图' : '设为画图') : (_chatModelPickPurpose === 'pkB' ? (isPkB ? '已选B' : '设为B') : (isSel ? '已选' : '使用'));
          var rIdx = _chatModelRowsRef.length; _chatModelRowsRef.push({ stId: st.id, acctId: a.id, model: m });
          html.push('<div class="mo-item' + (rowOn ? ' mo-sel' : '') + '"><span class="mo-name" onclick="pickChatModelByIdx(' + rIdx + ')">' + esc(m) + (isSel ? '<span class="mo-tag"> · 当前</span>' : '') + (isDrawSel ? '<span class="mo-tag draw"> · 已设画图</span>' : '') + (isPkB ? '<span class="mo-tag ok"> · PK模型B</span>' : '') + dTag + pTag + prTag + spTag + vTag + '</span><span class="mo-ops">' + (_chatModelPickPurpose === 'draw' ? '' : '<button class="mini-act' + (bkPos > 0 ? ' on' : '') + '" onclick="toggleChatBackupByRowIdx(' + rIdx + ')">' + (bkPos > 0 ? ('备#' + bkPos) : '+备用') + '</button>') + '<button class="mini-act' + (rowOn ? ' on' : '') + '" onclick="pickChatModelByIdx(' + rIdx + ')">' + btnTxt + '</button></span></div>');
        });
      });
    });
    if (subEl) subEl.textContent = _chatModelPickPurpose === 'draw' ? (mCount ? ('只显示画图模型 · ' + mCount + ' 个') : '暂无画图模型') : (stCount ? ((chatCfg.autoSelectModel ? '自动选模已开 · ' : '') + stCount + ' 个可用渠道 · ' + mCount + ' 个' + (_chatModelOnlyOk ? '畅通' : '匹配') + '模型') : '请先在站点页配置或获取 API 密钥');
    var emptyHtml = _chatModelPickPurpose === 'draw'
      ? '<div class="mo-empty">暂无画图模型<br>请先在站点页拉取包含画图模型的目录</div>'
      : _chatModelOnlyOk
      ? ('<div class="mo-empty">' + (anyVerified ? '当前筛选下暂无畅通模型' : '尚未执行连通探测') + '<br>请先点击右上角「全部测连通」验证可用模型</div>')
      : '<div class="mo-empty">暂无可用中转站模型<br>请先在站点页配置密钥并拉取模型列表</div>';
    listEl.innerHTML = html.length ? html.join('') : emptyHtml;
  }
  async function pickChatModelByIdx(idx) {
    var item = _chatModelRowsRef[idx]; if (!item) return;
    if (item.pullOnly) { await pullModelsOne(item.stId, { silent: false }); renderChatModelPicker(); return; }
    if (item.autoGroup && item.model) {
      chatCfg.autoSelectModel = true;
      chatCfg.autoModelName = item.model;
      saveChatCfgOnly();
      var sAg = activeChatSess();
      if (sAg) {
        sAg.autoModelName = item.model;
        sAg.model = item.model;
        saveChatSessions();
      }
      syncChatTopbar(); closeChatModelOverlay();
      tipMsg('✓ 已启用同名自动路由：auto/' + item.model + '（故障自动切同名畅通站）');
      return;
    }
    if (_chatModelPickPurpose === 'draw') {
      chatCfg.drawModel = { stId: item.stId, acctId: item.acctId, model: item.model };
      saveChatCfgOnly();
      setSessDrawMode(true);
      _chatModelPickPurpose = 'main';
      syncChatTopbar(); closeChatModelOverlay();
      tipMsg('✓ 已指定 AI 画图模型：' + item.model);
      return;
    }
    if (_chatModelPickPurpose === 'pkB') {
      var sPk = activeChatSess();
      if (sPk) { sPk.pkTargetB = { stId: item.stId, acctId: item.acctId, model: item.model }; sPk.pkMode = true; if (sPk.drawMode) sPk.drawMode = false; saveChatSessions(); }
      _chatModelPickPurpose = 'main';
      syncChatTopbar(); closeChatModelOverlay();
      tipMsg('✓ 已指定 PK 对比模型 B：' + item.model);
      return;
    }
    var wasAuto = !!chatCfg.autoSelectModel;
    if (wasAuto) { chatCfg.autoSelectModel = false; saveChatCfgOnly(); }
    var s = activeChatSess(); s.stId = item.stId; s.acctId = item.acctId; s.model = item.model; s.autoModelName = '';
    delete chatCircuitBreaker[item.stId + '::' + (item.acctId || 'default')];
    saveChatSessions(); syncChatTopbar(); closeChatModelOverlay();
    tipMsg('已手动指定模型：' + item.model + (isNativePersistentModel(item.model) ? '（支持官方 24h 原生持续推理）' : (wasAuto ? '（自动选模已暂停）' : '')));
  }

