  /* ================= v2.3.8 自动重登 + 每日自动签到 =================
     自动重登：每次刷新（启动/手动/5 分钟自动）后自检各站登录态，
     掉线的站由 App 自行走静默重登——离屏 WebView 打开登录页，GitHub
     按钮自动点、授权自动跟、跳回后借既有 refresh 链读数确认。GitHub
     登录态在 App 的 WebView 存储里长存，已授权应用通常自动跳回，
     不用重输账号。撞上人工环节（GitHub 密码/两步验证、Turnstile、
     认不出页面、超时）立即停：该站落 reloginBlock 标记，详情页显示
     「需本人重新登录」并留可见登录窗入口（点开停在卡住页）。自动
     重登逐站串行、每轮刷新最多顺带处理掉线站，一家卡住不堵其他站。
     成功口径：重登后真实读到数据才算复活，读不到不报成功。
     每日自动签到：每天第一次打开 App 时，在首开流程末尾静默跑一次
     全部签到（含 AgentRouter 的自动重登签到），不弹浮层、不挡操作；
     跑完总览留一行小结，异常站才点名。防重跑用 localStorage 日期戳
     relayDailyCk，与逐站 checkinDay 共用 todayStr() 口径——当天已
     手动点过「全部签到」或自动跑过的，不重复执行。
     边界：App 被完全关闭时不执行任何动作，靠每日首开触发——这是
     本机 WebView 应用的既定形态，没有系统级后台服务，不假装有。 */

  /* 清本站登录态（doLogout 与 AgentRouter 静默重登共用）：凭据区的
     令牌/刷新令牌/访问令牌/会话标记/用户 ID 全清，三处 origin 的
     Cookie 过期，传输与判型记忆、换算率缓存、探针暂存一并清；
     不渲染、不弹提示，呈现由调用方负责 */
  function clearStationSession(st, keepSessionAt) {
    var cred = getCred(st) || {};
    delete cred.webToken;
    delete cred.webRefresh;
    delete cred.webAccessToken;
    delete cred.webAccessExp;
    delete cred.webSid;
    delete cred.webNoRefresh;
    delete cred.sessionOk;
    if (!keepSessionAt) delete cred.sessionAt;
    clearNewApiRefreshCooldown(st);
    delete cred.webUserId; delete cred.webUserEmail; delete cred.webUserName; delete cred.webUserRaw;
    setCred(st, cred);
    if (window.MuseBridge && typeof MuseBridge.acctLsClear === 'function') {
      try { MuseBridge.acctLsClear(siteOrigin(st), acctKeyOf(st)); } catch (eLsC) {}
    }
    delete autoKeyTried[acctKeyOf(st)];
    delete lastAutoKeyFail[acctKeyOf(st)];
    if (!keepSessionAt && !st._isRunner && ensureAccounts(st).length <= 1) {
      st.quotaPerUnit = null;
      st.quotaDay = null;
      st.transportResolved = null;
      st.adapterResolved = null;
    }
    st.lastOkTransport = null;
    delete probeHitsByStation[acctKeyOf(st)];
    var akClr = acctKeyOf(st);
    if (hasSameOriginPeer(st) && window.MuseBridge && typeof MuseBridge.acctSessionClear === 'function') {
      try {
        MuseBridge.acctSessionClear(siteOrigin(st), akClr);
        if (st.apiHost) MuseBridge.acctSessionClear(originOf(st.apiHost), akClr);
        if (st.apiBase) MuseBridge.acctSessionClear(originOf(upHttps(st.apiBase)), akClr);
      } catch (e) {}
    } else if (window.MuseBridge && typeof MuseBridge.clearSessionFor === 'function') {
      try {
        MuseBridge.clearSessionFor(siteOrigin(st));
        if (st.apiHost) MuseBridge.clearSessionFor(originOf(st.apiHost));
        /* apiBase 的 origin 一并清：接口子域上可能也留了会话 Cookie（v2.2.1） */
        if (st.apiBase) MuseBridge.clearSessionFor(originOf(upHttps(st.apiBase)));
      } catch (e) {}
    }
    st.live = null;
    syncAcctLoginState(st, 'clear', { skipCred: true });
    st.hasCred = computeHasCred(st);
    saveStations();
  }

  var RELOGIN_REASON_TEXT = {
    'challenge': '页面触发人机验证 · 请点「重新登录」手动过盾恢复',
    'github-password': 'GitHub 需要输入密码 · 请点「重新登录」完成验证',
    'github-2fa': 'GitHub 需要两步验证 · 请点「重新登录」完成验证',
    'github-device': 'GitHub 需要设备验证或通行密钥 · 请点「重新登录」完成验证',
    'linuxdo-password': 'Linux.do 需要输入密码 · 请点「重新登录」完成验证',
    'oauth-fail': '第三方 OAuth（GitHub/L站）回调未完成 · 请点「重新登录」完成一次',
    'banned': '账号已被站点封禁',
    'bad_credentials': '账号或密码错误 · 请核对并重新保存密码',
    'password': '站点需要输入密码 · 请点「去重存密码」或「重新登录」',
    'timeout': '自动重登超时 · 请检查代理线路或点「重试」/「手动登录」',
    'net-error': '登录页加载超时（网络/代理波动）· 请检查代理节点，或点「重新登录」恢复',
    'blocked': '登录地址被网络策略拦截 · 请检查站点代理或域名配置',
    'queue_full': '重登队列繁忙，稍后自动重试',
    'queue_timeout': '重登排队超时，稍后自动重试',
    'session_switched': '会话切换中断，稍后自动重试',
    'redirect': '登录页发生异常跨站跳转 · 请点「重新登录」核对站点地址',
    'vault_missing': '本地加密库未找到该站密码（旧系统密钥异常时可能丢失）· 请重新保存一次密码，新版已永久加固',
    'origin_unbound': '旧版密码未绑定站点源 · 请进「自动重登方式」重新保存一次密码即可恢复',
    'origin_mismatch': '已存密码与当前站点不匹配 · 请进「自动重登方式」重新保存密码',
    'unknown': '未识别到登录页结构 · 请点「手动登录」完成一次登录，或核对站点地址',
    'stuck': '自动重登流程卡住 · 请点「手动登录」完成一次登录恢复',
    'verify': '登录后仍未读到账号数据 · 请点「手动登录」确认进入控制台，或检查代理/站内权限',
    'cross-account': '自动登录命中同站其他账号，已拦截防串号 · 请点「登录本账号」用当前账号重新登录',
    'skipped': '已手动跳过'
  };
  function clearReloginBlock(st) {
    if (!st) return;
    delete st.reloginBlock;
    delete st.reloginBlockText;
    delete st.reloginBlockDay;
    delete st.reloginBlockAt;
    delete st.reloginBlockNetSig;
    delete st.reloginBackoffUntil;
  }
  async function prepareCleanRelogin(st, opts) {
    var soft = !!(opts && opts.soft);
    var org = siteOrigin(st);
    var akRl = acctKeyOf(st);
    var isPeerRl = hasSameOriginPeer(st);
    var hasVaultRl = !!(window.MuseBridge && typeof MuseBridge.acctSessionPrepareBlank === 'function');
    var c0 = getCred(st) || {};
    /* soft（签到重登且原会话健康）：不清站点 Cookie/LS、不登出、
       不 prepareBlank（原生 blank 会删本账号快照＝毁备份）。
       只切回本账号会话供登录页触发首登，失败可原样回滚。 */
    if (soft) {
      switchNativeAcctSession(st);
      if (typeof syncAcctWebStorage === 'function') {
        try { await syncAcctWebStorage(st, c0, { skipLock: true, forceSync: true }); } catch (eSoftLs) {}
      }
      delete mergeUserByStation[akRl];
      delete probeHitsByStation[akRl];
      return;
    }
    if (!isPeerRl && (c0.sessionOk || c0.webToken || c0.webAccessToken)) {
      var lf = hasWebFetch() ? webFetch : sessionFetch;
      var lh = { 'Origin': org, 'Referer': org + '/' };
      if (c0.webAccessToken) lh['Authorization'] = 'Bearer ' + c0.webAccessToken;
      else if (c0.webToken) lh['Authorization'] = 'Bearer ' + c0.webToken;
      var luid = c0.userId || c0.webUserId;
      if (luid) attachNewApiUser(lh, st, luid);
      try {
        await Promise.race([
          Promise.all([
            lf(org + '/api/user/logout', { headers: lh, timeoutMs: 1800 }).catch(function () {}),
            lf(org + '/api/user/logout', { method: 'POST', headers: lh, timeoutMs: 1800 }).catch(function () {}),
            lf(org + '/api/user/auth/logout', { method: 'POST', headers: lh, timeoutMs: 1800 }).catch(function () {}),
            lf(org + '/api/v1/auth/logout', { method: 'POST', headers: lh, timeoutMs: 1800 }).catch(function () {})
          ]),
          sleepMs(2200)
        ]);
      } catch (e) {}
    }
    if (!soft) {
      clearStationSession(st, true);
      if (typeof clearNativeAcctSessionAllOrigins === 'function') {
        try { clearNativeAcctSessionAllOrigins(st); } catch (eClrNat) {}
      }
    }
    if (isPeerRl && hasVaultRl) {
      prepareBlankNativeAcctSession(st);
    } else {
      clearOriginCookies(st);
    }
    if (hasWebLs()) {
      var clrUrl = (typeof stationLoginUrl === 'function') ? stationLoginUrl(st) : (org + '/login');
      try {
        if (isPeerRl) {
          await clearSharedWebStorageOnly(st);
        } else {
          await Promise.race([
            webWriteLsNative(clrUrl, { __clearAll: '1' }),
            sleepMs(2400)
          ]);
        }
      } catch (e) {}
    }
    if (isPeerRl && hasVaultRl) {
      prepareBlankNativeAcctSession(st);
    } else {
      clearOriginCookies(st);
    }
    delete mergeUserByStation[akRl];
    delete probeHitsByStation[akRl];
  }
  async function autoReloginStation(st, opts) {
    var isPeer = hasSameOriginPeer(st);
    var cleanRelogin = !!(opts && opts.cleanRelogin);
    /* preserveSession：签到 soft 重登，原健康会话不清 Cookie/LS；
       preserveBackup：done 阶段不落原生/LS/OAuth 快照覆盖事前备份，
       真实回读 verify 通过后才落，失败回滚仍有原备份可用 */
    var preserveSession = !!(opts && opts.preserveSession);
    var preserveBackup = !!(opts && opts.preserveBackup);
    var lockRes = await withOriginWebLock(siteOrigin(st), async function () {
      if (preserveSession) {
        switchNativeAcctSession(st);
        if (typeof syncAcctWebStorage === 'function') {
          try { await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true, forceSync: true }); } catch (ePresLs) {}
        }
      } else if (isPeer) {
        prepareBlankNativeAcctSession(st);
        await clearSharedWebStorageOnly(st);
      } else if (cleanRelogin) {
        /* 退出重登模式：严禁 switchNativeAcctSession 回填旧站 Cookie，仅清站点 Cookie 并保留 OAuth 快照 */
        clearOriginCookies(st);
      } else {
        /* 仅当确认失效/卡死或本地已无会话凭据时清本站点旧 Cookie；若上次只是网络/超时/人机盾/verify 回读波动且仍有会话则先保留恢复，绝不预清刚建会话 */
        var transientBlk = st.reloginBlock === 'timeout' || st.reloginBlock === 'net-error' || st.reloginBlock === 'challenge' || st.reloginBlock === 'verify';
        var hasSessNow = hasSessionCred(getCred(st) || {});
        if (!hasSessNow || (!transientBlk && (st.state === 'needlogin' || !!st.reloginBlock))) clearOriginCookies(st);
        else switchNativeAcctSession(st);
      }
      restoreOAuthCookieSnapshot(st);
      var oauthPref = (st.reloginMode === 'linuxdo') ? 'linuxdo' : ((st.reloginMode === 'github') ? 'github' : 'auto');
      var res = await webLoginNative(stationLoginUrl(st), oauthPref, acctKeyOf(st));
      if (res && res.stage === 'human' && res.reason === 'session_switched') {
        await sleepMs(200);
        restoreOAuthCookieSnapshot(st);
        res = await webLoginNative(stationLoginUrl(st), oauthPref, acctKeyOf(st));
      }
      if (res && res.stage === 'done') {
        var cred = Object.assign({}, getCred(st) || {});
        var hitsArr = Array.isArray(res.hits) ? res.hits : [];
        var viaVal = res.via || (res.bearer ? 'bearer' : 'cookie');
        var arPayload = {
          ok: true,
          token: res.token, refresh: res.refresh, user: res.user,
          userId: res.userId,
          probe: { bearer: res.bearer, refreshed: res.refreshed || null, userId: res.userId, user: res.user, via: viaVal, hits: hitsArr }
        };
        applyWebLoginResult(st, cred, arPayload, { deferState: true });
        var dupAr = isPeer ? findDuplicateAccountMatch(st, st._acctId || activeAcctOf(st).id, cred, cred.webUserRaw || res.user) : null;
        if (dupAr) {
          delete probeHitsByStation[acctKeyOf(st)];
          clearNativeAcctSessionAllOrigins(st);
          await clearSharedWebStorageOnly(st);
          return { stage: 'dup', dupName: dupAr };
        }
        applyWebLoginResult(st, cred, arPayload);
        if (res && (res.oauthProvider === 'linuxdo' || res.oauthProvider === 'github') && !st.reloginMode) {
          st.reloginMode = res.oauthProvider;
        }
        setCred(st, cred);
        if (!preserveBackup) {
          saveNativeAcctSession(st);
          saveOAuthCookieSnapshot(st);
          saveNativeAcctLsSnapshot(st, cred, (res && res.lsSnap) ? res.lsSnap : null);
        }
        st.note = null;
        return { stage: 'done', res: res, hitsArr: hitsArr };
      }
      return { stage: 'fail', res: res };
    });
    if (lockRes && lockRes.stage === 'dup') {
      st.reloginBlock = 'cross-account';
      st.reloginBlockText = '自动登录命中「' + lockRes.dupName + '」，已拦截 · 请手动登录本账号';
      st.reloginBlockDay = todayStr();
      st.reloginBlockAt = Date.now();
      st.lastFail = st.reloginBlockText;
      syncAcctLoginState(st, 'expired', { skipCred: true, lastFail: st.lastFail, text: st.reloginBlockText });
      saveStations();
      return { ok: false, human: true, reason: 'cross-account' };
    }
    if (lockRes && lockRes.stage === 'done') {
      var res = lockRes.res;
      var hitsArr = lockRes.hitsArr || [];
      if (!hitsArr.length) await sleepMs(80);
      var r = await refreshStation(st, { fast: true });
      var credChk = getCred(st) || {};
      var sessAlive = hasSessionCred(credChk);
      if (!(r === 'ok' && sessAlive)) {
        st.transportResolved = 'webview';
        saveStations();
        await sleepMs(120);
        r = await refreshStation(st, { fast: true });
        credChk = getCred(st) || {};
        sessAlive = hasSessionCred(credChk);
      }
      if (r === 'ok' && sessAlive) {
        if (preserveBackup) {
          /* verify 真通过才落快照，此前事前备份一直完整可回滚 */
          saveNativeAcctSession(st);
          saveOAuthCookieSnapshot(st);
          saveNativeAcctLsSnapshot(st, getCred(st) || {}, (res && res.lsSnap) ? res.lsSnap : null);
        }
        runPostLoginChain(st); /* v2.5.2：静默重登成功后整链自动跑 */
        clearReloginBlock(st);
        saveStations('now');
        if (typeof autoFetchNewApiSystemToken === 'function') { try { await autoFetchNewApiSystemToken(st); } catch (eSysA) {} }
        return { ok: true, oauth: !!res.oauth };
      }
      mergeProbeDiag(st);
      /* verify 失败只落短冷却退避（reloginCooldownRemainingMs 对
         verify 按 RELOGIN_COOLDOWN_MS 计），不是永久 block；刚建
         会话仍在时不判 expired，下轮先验后清、不预清会话 */
      st.reloginBlock = 'verify';
      st.reloginBlockText = RELOGIN_REASON_TEXT.verify;
      st.reloginBlockDay = todayStr();
      st.reloginBlockAt = Date.now();
      st.reloginBackoffUntil = Date.now() + RELOGIN_COOLDOWN_MS;
      if (sessAlive) {
        st.lastFail = st.lastFail || st.reloginBlockText;
        if (st.loginCheck && st.loginCheck.state === 'expired') st.loginCheck = null;
        if (st.state === 'needlogin') st.state = 'idle';
      } else {
        syncAcctLoginState(st, 'expired', { skipCred: true, lastFail: st.lastFail || st.reloginBlockText, text: st.reloginBlockText });
      }
      saveStations();
      return { ok: false, reason: 'verify' };
    }
    var failRes = lockRes ? lockRes.res : null;
    var reason = (failRes && failRes.reason) || 'unknown';
    var detail = (failRes && failRes.detail) ? String(failRes.detail).trim() : '';
    if (reason === 'skipped') return { ok: false, skipped: true, reason: 'skipped' };
    if (reason === 'banned') {
      var banTxt = detail ? ('账号已被封禁：' + detail) : RELOGIN_REASON_TEXT.banned;
      syncAcctLoginState(st, 'banned', { skipCred: true, reason: detail || '站点提示账号已被封禁' });
      pushLocalDiag('relogin', st.name, 403, banTxt, 'WARN');
      saveStations();
      return { ok: false, human: true, banned: true, reason: 'banned', detail: detail };
    }
    st.reloginBlock = reason;
    st.reloginBlockText = (reason === 'timeout' && detail)
      ? ('自动重登超时（' + detail + '）· 请检查代理后点「重试」')
      : (detail && reason === 'bad_credentials' ? ('账号或密码错误：' + detail) : (RELOGIN_REASON_TEXT[reason] || RELOGIN_REASON_TEXT.unknown));
    st.reloginBlockDay = todayStr();
    st.reloginBlockAt = Date.now();
    st.reloginBlockNetSig = reloginNetSig(st);
    st.lastFail = '自动重登：' + st.reloginBlockText;
    syncAcctLoginState(st, (reason === 'net-error' || reason === 'timeout') ? 'net' : (reason === 'challenge' ? 'waf' : 'expired'), {
      skipCred: true, lastFail: st.lastFail, text: st.reloginBlockText
    });
    pushLocalDiag('relogin', st.name, 0, '自动重登受阻 (' + reason + '): ' + st.reloginBlockText, 'WARN');
    saveStations();
    return { ok: false, human: true, reason: reason, detail: detail };
  }
  /* v2.5.4 Sub2 令牌恢复（恢复链第①级·API 直刷）：防重放纪律
     是这条路的命门——Sub2API 的 refresh 是 token family 管理
     ＋重放检测，呈递陈旧令牌可能触发整族撤销、连累用户其他
     设备的会话。故：①必须经 webLs 现读站点 localStorage 里
     此刻的 refresh_token，cred 旧副本只作「有没有材料」的判
     断、绝不呈递；②只试一次，任何结果都不重试；③成功后新
     对同时写 cred 与站点 localStorage，两边永不脱节；④失败
     只降级，绝不删 cred.webRefresh。端点 404 或 2xx 形状不认
     → 落能力旗 st.sub2NoRefresh（该站无标准 refresh，永不
     再试；TokenFuture 形站点靠这一次小样定性）。恢复请求走
     stationFetcher 普通通道，不占探针 16 枪预算（预算只管
     探针本体）。返回 'ok' | 'dead' | 'skip' */
  /* F-02 修复：刷新统一漏斗——按站点 origin 串行化（同源
     多账号共享站点 LS 令牌，共用一把锁），所有入口（含
     fetchSub2 普通取数路径）都必须经此，杜绝同 token 双呈递 */
  function parseJwtExpMs(tok) {
    try {
      var s = String(tok || '').trim();
      var parts = s.split('.');
      if (parts.length !== 3 || !parts[1]) return null;
      var b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      var raw = atob(b64);
      var obj = JSON.parse(raw);
      if (obj && typeof obj.exp === 'number' && isFinite(obj.exp) && obj.exp > 1e9) {
        return obj.exp * 1000;
      }
    } catch (e) {}
    return null;
  }
  async function ensureSub2FreshToken(st, cred, leadSec) {
    if (!st || st.sub2NoRefresh || stationFamily(st) !== 'sub2') return false;
    var c = cred || getCred(st) || {};
    if (!c.webToken || !c.webRefresh) return false;
    var expMs = parseJwtExpMs(c.webToken);
    if (!expMs) return false;
    var lead = (typeof leadSec === 'number' && leadSec > 0) ? leadSec : 180;
    if (expMs - Date.now() > lead * 1000) return false;
    var stRes = 'skip';
    try { stRes = await trySub2TokenRefreshLocked(st); } catch (e) {}
    if (stRes === 'ok') {
      var fresh = getCred(st) || {};
      if (cred) {
        if (fresh.webToken) cred.webToken = fresh.webToken;
        if (fresh.webRefresh) cred.webRefresh = fresh.webRefresh;
      }
      return true;
    }
    return false;
  }
  var sub2RefreshInFlight = {};
  var sub2RefreshOriginTail = {}; /* P1: 同源多账号按 origin 串行，各跑各的，不共用他人 Promise */
  function trySub2TokenRefreshLocked(st) {
    var ak = acctKeyOf(st);
    var flying = sub2RefreshInFlight[ak];
    if (flying) return flying;
    // Serial key = actual refresh endpoint origin (apiHost), matching
    // the native background lock key apiOrigin|acctKey.
    var apiOriginKey = originOf(st.apiHost || st.siteUrl || '') || siteOrigin(st) || ak;
    var originKey = apiOriginKey;
    var prevTail = sub2RefreshOriginTail[originKey] || Promise.resolve();
    var runLocked = async function () {
      var lockKey = apiOriginKey + '|' + ak;
      var acquired = false;
      try {
        if (window.MuseBridge && typeof MuseBridge.refreshLockAcquire === 'function') {
          var deadline = Date.now() + 8000;
          while (Date.now() < deadline) {
            if (MuseBridge.refreshLockAcquire(lockKey)) { acquired = true; break; }
            await sleepMs(200);
          }
        }
      } catch (eL) {}
      if (window.MuseBridge && typeof MuseBridge.refreshLockAcquire === 'function' && !acquired) return 'skip';
      try {
        return await trySub2TokenRefresh(st);
      } finally {
        if (acquired) {
          try { MuseBridge.refreshLockRelease(lockKey); } catch (eR) {}
        }
      }
    };
    var p = prevTail.then(runLocked, runLocked);
    var tail = p.then(function () {}, function () {});
    sub2RefreshOriginTail[originKey] = tail;
    tail.then(function () { if (sub2RefreshOriginTail[originKey] === tail) delete sub2RefreshOriginTail[originKey]; });
    sub2RefreshInFlight[ak] = p;
    var clear = function () { if (sub2RefreshInFlight[ak] === p) delete sub2RefreshInFlight[ak]; };
    p.then(clear, clear);
    return p;
  }
  async function trySub2TokenRefresh(st) {
    if (st.sub2NoRefresh) return 'skip';
    var isPeer = hasSameOriginPeer(st);
    var webOrigin = siteOrigin(st);
    var apiOrigin = originOf(st.apiHost || st.siteUrl || '');
    /* F-01 修复：只呈递现读到的 refresh_token，绝不回退 cred
       旧副本（并发轮换后副本即陈旧令牌，重放会整族吊销）。
       同源多账号时站点 LS 里是当前活跃账号的令牌，非活跃
       账号现读到的不是自己的材料，直接放弃本轮直刷。 */
    var isActiveAcct = !st._isRunner || (st._parentSt && st._parentSt.activeAcctId === st._acctId);
    if (isPeer && !isActiveAcct) return 'skip';
    if (!hasWebLs()) return 'skip';
    var cap = null;
    try { cap = await webCaptureNative(webOrigin + '/'); } catch (e) {}
    var rt = (cap && !cap.error && cap.refresh) ? cap.refresh : '';
    if (rt && isPeer) {
      /* 同源时 LS 里可能是别的账号的令牌：与本账号存档不一致就不呈递 */
      var cOwnRt = getCred(st) || {};
      if (cOwnRt.webRefresh && cOwnRt.webRefresh !== rt) return 'skip';
    }
    if (!rt && !isPeer && (!cap || cap.error)) {
      /* P1: 仅捕获通道不可用时才回退存档；捕获成功但无令牌说明已轮换/清除，
         回退旧副本呈递会触发 refresh 重放防护整族吊销 */
      var cSavedRt = getCred(st) || {};
      if (cSavedRt.webRefresh) rt = cSavedRt.webRefresh;
    }
    if (!rt) return 'skip';
    var res = null;
    try {
      var singleTransport = (!isPeer && st.transportResolved === 'webview' && hasWebFetch()) ? 'webFetch' : 'sessionFetch';
      res = await bridgeCall(singleTransport, apiOrigin + '/api/v1/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: rt }),
        acctKey: acctKeyOf(st)
      });
    } catch (e) { return 'skip'; }
    var j = parseJsonSafe(res && res.text);
    var d = (j && (j.data || j)) || {};
    var at = d.access_token || d.accessToken || d.token || '';
    var nrt = d.refresh_token || d.refreshToken || '';
    if (res && res.status >= 200 && res.status < 300 && at) {
      // Identity check: positive contradiction blocks storing. Expected
      // identity from stored cred; evidence from refresh payload user
      // object or /api/v1/auth/me with the new token.
      var cred0 = getCred(st) || {};
      var expId = cred0.webUserId || cred0.userId || null;
      var expEmail = cred0.webUserEmail || cred0.email || '';
      if (!expId && !expEmail && cred0.webUserRaw) {
        try {
          var rawU = JSON.parse(cred0.webUserRaw);
          expId = rawU && (rawU.id != null ? rawU.id : rawU.user_id);
          expEmail = (rawU && rawU.email) || '';
        } catch (eU) {}
      }
      var idUser = (d && d.user && typeof d.user === 'object') ? d.user : null;
      if (!idUser && (expId || expEmail)) {
        try {
          var meRes = await bridgeCall('httpFetch', apiOrigin + '/api/v1/auth/me', {
            method: 'GET', headers: { 'Authorization': 'Bearer ' + at }, timeoutMs: 8000
          });
          var meJ = parseJsonSafe(meRes && meRes.text);
          var meD = (meJ && (meJ.data || meJ)) || {};
          idUser = (meD.user && typeof meD.user === 'object') ? meD.user : meD;
        } catch (eMe) {}
      }
      if (idUser && (expId || expEmail)) {
        var gotId = idUser.id != null ? idUser.id : (idUser.user_id != null ? idUser.user_id : idUser.uid);
        var gotEmail = idUser.email || '';
        if ((expId && gotId != null && String(gotId) !== String(expId)) ||
            (expEmail && gotEmail && String(gotEmail).toLowerCase() !== String(expEmail).toLowerCase())) {
          pushLocalDiag('sub2-refresh', st.name, res.status, '刷新回包身份与本账号不一致，已拒绝落存', 'WARN');
          return 'skip';
        }
      }
      var cred = getCred(st) || {};
      cred.webToken = at;
      if (nrt) cred.webRefresh = nrt;
      cred.sessionAt = Date.now();
      setCred(st, cred);
      saveNativeAcctLsSnapshot(st, cred);
      var isCurrentlyActive = !st._isRunner || (st._parentSt && st._parentSt.activeAcctId === st._acctId);
      if (hasWebLs() && (!isPeer || isCurrentlyActive)) {
        var lsOut = { auth_token: at };
        if (nrt) lsOut.refresh_token = nrt;
        try {
          await withOriginWebLock(webOrigin, function () {
            return Promise.race([webWriteLsNative(webOrigin + '/', lsOut), sleepMs(4000)]);
          });
        } catch (e) {}
      }
      return 'ok';
    }
    if (res && res.status === 404) {
      st.sub2NoRefresh = true;
      pushLocalDiag('sub2-refresh', st.name, 404, '站点无 /api/v1/auth/refresh 端点，已暂停直刷续期', 'WARN');
      saveStations();
      return 'skip';
    }
    if (res && res.status >= 200 && res.status < 300) {
      st.sub2NoRefresh = true;
      pushLocalDiag('sub2-refresh', st.name, res.status, '刷新接口返回 2xx 但缺少 access_token，已暂停直刷续期', 'WARN');
      saveStations();
      return 'skip';
    }
    if (wafShielded(res)) return 'skip';
    if (res && (res.status === 401 || res.status === 403)) {
      /* F-03 修复：裸 401/403 可能是 WAF/网络抖动，失败绝不删
         webRefresh；只有回包明确含令牌失效语义才删除。 */
      var errText = String((j && (j.error || j.code || j.message)) || '') + ' ' + String((res && res.text) || '').slice(0, 400);
      if (/invalid_grant|refresh[_ ]?token[^a-z]*(invalid|revoked|expired)|token[^a-z]*(revoked|family)/i.test(errText)) {
        var cDead = getCred(st) || {};
        if (cDead.webRefresh && cDead.webRefresh === rt) {
          delete cDead.webRefresh;
          setCred(st, cDead);
        }
        return 'dead';
      }
      pushLocalDiag('sub2-refresh', st.name, res.status, '刷新被拒但无令牌失效语义，保留 webRefresh 下轮再试', 'WARN');
      return 'skip';
    }
    return 'skip';
  }
  /* v2.5.4 存密码重登（恢复链末级）：仅本站存了密码（st.hasPw，
     用户本人在详情页录入、只进原生 Keystore 加密库）时启用；
     成功口径与 autoReloginStation 完全一致——落凭据→真实回
     读→ok 才算恢复 */
  async function pwReloginStation(st, opts) {
    var isPeer = hasSameOriginPeer(st);
    var preserveSession = !!(opts && opts.preserveSession);
    var preserveBackup = !!(opts && opts.preserveBackup);
    var lockRes = await withOriginWebLock(siteOrigin(st), async function () {
      if (preserveSession) {
        /* soft 签到重登：不清站点 Cookie/LS、不 prepareBlank 毁备份 */
        switchNativeAcctSession(st);
        if (typeof syncAcctWebStorage === 'function') {
          try { await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true, forceSync: true }); } catch (ePresPwLs) {}
        }
      } else if (isPeer) {
        prepareBlankNativeAcctSession(st);
        await clearSharedWebStorageOnly(st);
      } else {
        clearOriginCookies(st);
        if (hasWebLs()) {
          try { await Promise.race([webWriteLsNative(stationLoginUrl(st), { __clearAll: '1' }), sleepMs(1800)]); } catch (eClPw) {}
        }
      }
      var res = await webLoginPwNative(stationLoginUrl(st), pwVaultKey(st));
      if (res && res.stage === 'done') {
        var cred = Object.assign({}, getCred(st) || {});
        var hitsArr = Array.isArray(res.hits) ? res.hits : [];
        var viaVal = res.via || (res.bearer ? 'bearer' : 'cookie');
        var pwPayload = {
          ok: true,
          token: res.token, refresh: res.refresh, user: res.user,
          userId: res.userId,
          probe: { bearer: res.bearer, refreshed: res.refreshed || null, userId: res.userId, user: res.user, via: viaVal, hits: hitsArr }
        };
        applyWebLoginResult(st, cred, pwPayload, { deferState: true });
        var dupPw = isPeer ? findDuplicateAccountMatch(st, st._acctId || activeAcctOf(st).id, cred, cred.webUserRaw || res.user) : null;
        if (dupPw) {
          delete probeHitsByStation[acctKeyOf(st)];
          clearNativeAcctSessionAllOrigins(st);
          await clearSharedWebStorageOnly(st);
          return { stage: 'dup', dupName: dupPw };
        }
        applyWebLoginResult(st, cred, pwPayload);
        setCred(st, cred);
        if (!preserveBackup) {
          saveNativeAcctSession(st);
          saveNativeAcctLsSnapshot(st, cred, (res && res.lsSnap) ? res.lsSnap : null);
        }
        st.note = null;
        return { stage: 'done', res: res, hitsArr: hitsArr };
      }
      return { stage: 'fail', res: res };
    });
    if (lockRes && lockRes.stage === 'dup') {
      st.reloginBlock = 'cross-account';
      st.reloginBlockText = '密码重登命中「' + lockRes.dupName + '」，已拦截 · 请检查所存账号密码';
      st.reloginBlockDay = todayStr();
      st.reloginBlockAt = Date.now();
      st.lastFail = st.reloginBlockText;
      syncAcctLoginState(st, 'expired', { skipCred: true, lastFail: st.lastFail, text: st.reloginBlockText });
      saveStations();
      return { ok: false, human: true, reason: 'cross-account' };
    }
    if (lockRes && lockRes.stage === 'done') {
      var hitsArr = lockRes.hitsArr || [];
      if (!hitsArr.length) await sleepMs(80);
      var r = await refreshStation(st, { fast: true });
      var credChk = getCred(st) || {};
      var sessAlive = hasSessionCred(credChk);
      if (!(r === 'ok' && sessAlive)) {
        st.transportResolved = 'webview';
        saveStations();
        await sleepMs(120);
        r = await refreshStation(st, { fast: true });
        credChk = getCred(st) || {};
        sessAlive = hasSessionCred(credChk);
      }
      if (r === 'ok' && sessAlive) {
        if (preserveBackup) {
          saveNativeAcctSession(st);
          saveNativeAcctLsSnapshot(st, getCred(st) || {}, (lockRes.res && lockRes.res.lsSnap) ? lockRes.res.lsSnap : null);
        }
        runPostLoginChain(st);
        clearReloginBlock(st);
        saveStations('now');
        return { ok: true };
      }
      mergeProbeDiag(st);
      /* 同 autoReloginStation：verify 只短冷却退避，会话仍在不判
         expired，下轮先验后清、不预清刚建会话 */
      st.reloginBlock = 'verify';
      st.reloginBlockText = RELOGIN_REASON_TEXT.verify;
      st.reloginBlockDay = todayStr();
      st.reloginBlockAt = Date.now();
      st.reloginBackoffUntil = Date.now() + RELOGIN_COOLDOWN_MS;
      if (sessAlive) {
        st.lastFail = st.lastFail || st.reloginBlockText;
        if (st.loginCheck && st.loginCheck.state === 'expired') st.loginCheck = null;
        if (st.state === 'needlogin') st.state = 'idle';
      } else {
        syncAcctLoginState(st, 'expired', { skipCred: true, lastFail: st.lastFail || st.reloginBlockText, text: st.reloginBlockText });
      }
      saveStations();
      return { ok: false, reason: 'verify' };
    }
    var failRes = lockRes ? lockRes.res : null;
    var reason = (failRes && failRes.reason) || 'password';
    var detail = (failRes && failRes.detail) ? String(failRes.detail).trim() : '';
    if (reason === 'skipped') return { ok: false, skipped: true, reason: 'skipped' };
    if (reason === 'banned') {
      syncAcctLoginState(st, 'banned', { skipCred: true, reason: detail || '站点提示账号已被封禁' });
      pushLocalDiag('relogin', st.name, 403, '密码自动重登检测到账号已被封禁：' + (detail || ''), 'WARN');
      saveStations();
      return { ok: false, human: true, banned: true, reason: 'banned', detail: detail };
    }
    return { ok: false, human: true, reason: reason, detail: detail };
  }
  /* v2.5.4 统一恢复例程本体（入口 recoverStationLogin 在下方，
     经站级互斥漏斗）：刷新链（kickAutoRelogin）与签到链
     （autoCheckin 前置）共用。顺序固定四级：①Sub2 令牌直刷
     （仅 sub2 家族）→②页面级（开站页自恢复＋LOGIN_JS 静默
     重登，即既有 autoReloginStation）→③存密码重登（仅第②
     级明确报「需要密码」且本站存了密码时）→④落戳转人工
     （第②级内部已落戳）。恢复成功只认真实回读；恢复本身
     永远不作为签到证据（签到落戳仍走原证据链） */
  async function recoverStationLoginRun(st, opts) {
    opts = opts || {};
    if (!opts.force && typeof isAcctBanned === 'function' && isAcctBanned(st)) {
      return { ok: false, human: true, banned: true, reason: 'banned' };
    }
    var fam = stationFamily(st);
    if (!opts.skipFastRefresh && fam === 'newapi' && (opts.force || !st.reloginBlock)) {
      var credNa = getCred(st) || {};
      if (!credNa.webNoRefresh && typeof refreshNewApiSession === 'function') {
        clearNewApiRefreshCooldown(st);
        var naRef = false;
        try { naRef = await refreshNewApiSession(st, credNa, siteOrigin(st), stationFetcher(st)); } catch (eNaR) {}
        if (naRef === true) {
          var rvNa = await refreshStation(st, { fast: true });
          if (rvNa === 'ok') {
            if (st.reloginBlock) {
              clearReloginBlock(st);
              saveStations('now');
            }
            runPostLoginChain(st);
            return { ok: true, via: 'refresh' };
          }
        }
      }
    }
    if (!opts.skipFastRefresh && fam === 'sub2') {
      var tr = 'skip';
      try { tr = await trySub2TokenRefreshLocked(st); } catch (e) {}
      if (tr === 'ok') {
        var rv = await refreshStation(st);
        if (rv === 'ok') {
          if (st.reloginBlock) {
            clearReloginBlock(st);
            saveStations('now');
          }
          runPostLoginChain(st);
          return { ok: true, via: 'token' };
        }
        /* 直刷给了新对却回读不过：不拿任何材料重试，落 verify
           短冷却退避（非永久 block）；新令牌对保留，下轮先验后清 */
        st.reloginBlock = 'verify';
        st.reloginBlockText = RELOGIN_REASON_TEXT.verify;
        st.reloginBlockDay = todayStr();
        st.reloginBlockAt = Date.now();
        st.reloginBackoffUntil = Date.now() + RELOGIN_COOLDOWN_MS;
        st.lastFail = '自动重登：' + RELOGIN_REASON_TEXT.verify;
        if (hasSessionCred(getCred(st) || {})) {
          if (st.loginCheck && st.loginCheck.state === 'expired') st.loginCheck = null;
          if (st.state === 'needlogin') st.state = 'idle';
        } else {
          syncAcctLoginState(st, 'expired', { skipCred: true, lastFail: st.lastFail, text: st.reloginBlockText });
        }
        saveStations();
        return { ok: false, reason: 'verify' };
      }
    }
    /* verify 先验后清：上轮刚建会话可能只是回读波动，先真实回读
       一次，通过即清戳收工；不通过才进下面重登链（其内部按
       transient 口径保留会话）。verify 绝不进预清名单——旧逻辑
       verify 落戳→下轮预清刚建会话→再 verify 的循环就此断开 */
    if (st.reloginBlock === 'verify' && hasSessionCred(getCred(st) || {})) {
      var rvVerify = null;
      try { rvVerify = await refreshStation(st, { fast: true }); } catch (eRvV) {}
      if (rvVerify === 'ok' && hasSessionCred(getCred(st) || {})) {
        clearReloginBlock(st);
        saveStations('now');
        runPostLoginChain(st);
        return { ok: true, via: 'verify' };
      }
    }
    if (st.reloginBlock === 'stuck' || st.reloginBlock === 'oauth-fail') {
      var isPeerR = hasSameOriginPeer(st);
      var hasVaultR = !!(window.MuseBridge && typeof MuseBridge.acctSessionPrepareBlank === 'function');
      var orgR = siteOrigin(st);
      await withOriginWebLock(orgR, async function () {
        if (isPeerR && hasVaultR) {
          prepareBlankNativeAcctSession(st);
          if (hasWebLs()) { try { await clearSharedWebStorageOnly(st); } catch (e) {} }
          prepareBlankNativeAcctSession(st);
        } else {
          clearOriginCookies(st);
          if (hasWebLs()) {
            try { await Promise.race([webWriteLsNative(stationLoginUrl(st) || (orgR + '/login'), { __clearAll: '1' }), sleepMs(2000)]); } catch (e) {}
          }
          clearOriginCookies(st);
        }
      });
    }
    if (isReloginAcctSkipped(st)) return { ok: false, skipped: true, reason: 'skipped' };
    /* v4.1.15：严格遵循用户选择的自动重登方式（github / linuxdo 模式直接走对应 OAuth，不强跑旧密码） */
    var preferPwRelogin = st.reloginMode !== 'github' && st.reloginMode !== 'linuxdo' && !!st.hasPw && hasWebLoginPw();
    if (preferPwRelogin) {
      if (reloginBatch && reloginBatch.running && reloginBatch.currentKey) { reloginBatch.itemSub = Math.max(reloginBatch.itemSub || 0, 0.42); reloginBatch.itemStage = '自动填表登录'; renderReloginList(); }
      var pr0 = await pwReloginStation(st);
      if (pr0 && pr0.ok) return { ok: true, via: 'password' };
      if ((pr0 && pr0.skipped) || isReloginAcctSkipped(st)) return { ok: false, skipped: true, reason: 'skipped' };
      var prReason = (pr0 && pr0.reason) || 'password';
      var prDetail = (pr0 && pr0.detail) ? String(pr0.detail).trim() : '';
      if (prReason === 'banned' || prReason === 'cross-account' || prReason === 'verify') return pr0;
      if (prReason === 'bad_credentials') {
        st.reloginBlock = 'bad_credentials';
        st.reloginBlockText = prDetail ? ('账密校验失败：' + prDetail) : RELOGIN_REASON_TEXT.bad_credentials;
        st.reloginBlockDay = todayStr();
        st.reloginBlockAt = Date.now();
        st.lastFail = '自动重登：' + st.reloginBlockText;
        syncAcctLoginState(st, 'expired', { skipCred: true, lastFail: st.lastFail, text: st.reloginBlockText });
        pushLocalDiag('relogin', st.name, 401, st.reloginBlockText, 'WARN');
        saveStations();
        return { ok: false, human: true, reason: 'bad_credentials', detail: prDetail };
      }
      /* 若密码自动重登失败（如登录页改版/未找到输入框/加密库缺项），先尝试一次页面/OAuth 静默恢复，仅两者均失败才落阻断 */
      if (prReason === 'challenge' || prReason === 'net-error' || prReason === 'timeout' || prReason === 'blocked') {
        st.reloginBlock = prReason;
        st.reloginBlockText = (prReason === 'timeout' && prDetail)
          ? ('自动重登超时（' + prDetail + '）· 请检查代理后点「重试」')
          : (RELOGIN_REASON_TEXT[prReason] || '自动密码登录未通过');
        st.reloginBlockDay = todayStr();
        st.reloginBlockAt = Date.now();
        st.lastFail = '自动重登：' + st.reloginBlockText;
        syncAcctLoginState(st, (prReason === 'net-error' || prReason === 'timeout') ? 'net' : (prReason === 'challenge' ? 'waf' : 'expired'), {
          skipCred: true, lastFail: st.lastFail, text: st.reloginBlockText
        });
        pushLocalDiag('relogin', st.name, 0, '密码自动重登受阻 (' + prReason + '): ' + st.reloginBlockText, 'WARN');
        saveStations();
        return { ok: false, human: true, reason: prReason };
      }
      var rFallback = await autoReloginStation(st);
      if (rFallback && rFallback.ok) return { ok: true, via: 'page' };
      if (rFallback && rFallback.reason === 'banned') return rFallback;
      if ((rFallback && rFallback.skipped) || isReloginAcctSkipped(st)) return { ok: false, skipped: true, reason: 'skipped' };
      st.reloginBlock = prReason;
      st.reloginBlockText = (prReason === 'password')
        ? '自动填表未登录成功（可能密码变更或页内含验证码）'
        : (RELOGIN_REASON_TEXT[prReason] || '自动密码登录未通过');
      st.reloginBlockDay = todayStr();
      st.reloginBlockAt = Date.now();
      st.lastFail = '自动重登：' + st.reloginBlockText;
      syncAcctLoginState(st, 'expired', { skipCred: true, lastFail: st.lastFail, text: st.reloginBlockText });
      pushLocalDiag('relogin', st.name, 0, '密码自动重登受阻 (' + prReason + '): ' + st.reloginBlockText, 'WARN');
      saveStations();
      return { ok: false, human: true, reason: prReason };
    }
    var r = await autoReloginStation(st);
    if (r && r.ok) return { ok: true, via: 'page' };
    if ((r && r.skipped) || isReloginAcctSkipped(st)) return { ok: false, skipped: true, reason: 'skipped' };
    return r || { ok: false, reason: 'verify' };
  }
  /* v2.5.4（裁定 P1-1）站级恢复互斥：recoverStationLogin 的
     三个生产调用点（kick 排干、签到前置恢复、签到判过期恢复）
     可同站并发进入，而 Sub2 令牌路是「现读→呈递」跨两个原生
     通道的秒级窗口——两路同读到同一 refresh 各打一枪，后到
     者呈递的已是陈旧令牌，正中上游防重放的整族撤销。故入口
     加站级在途表：同站已有在途恢复时，后来者直接返回同一
     Promise、等先行方的结论（等而非跳过——签到链要靠恢复结
     论决定是否重进家族链，跳过会把刚复活的站误报未登录）；
     先行方落定后在 then 里按引用比对清表。trySub2TokenRefresh
     不另加锁（唯一调用方已被此漏斗覆盖）；页面级/密码级同
     受此互斥保护，顺带消除两条 LOGIN_JS 同站竞速 */
  var recoverInFlight = {};
  function recoverStationLogin(st, opts) {
    var flying = recoverInFlight[acctKeyOf(st)];
    if (flying) return flying;
    var p = recoverStationLoginRun(st, opts);
    recoverInFlight[acctKeyOf(st)] = p;
    var clear = function () {
      if (recoverInFlight[acctKeyOf(st)] === p) delete recoverInFlight[acctKeyOf(st)];
    };
    p.then(clear, clear);
    return p;
  }
  /* 可自动重登的站：Web 登录站、本轮刷新判为掉线、以前真登录成功过
     （sessionAt 在——用户主动退出会清掉它，退出后不自动拉回，合规矩）、
     今天没撞过人工环节（一撞当日不再重试，留给用户本人）。
     v2.5.4 家族分流：带 webToken 的站旧版一律排除——Sub2 站的
     webToken 恰恰是恢复材料（refresh 对），排除等于把星驰这类
     站的自动恢复整条掐死（用户真机实报）。新口径：sub2 家族带
     令牌仍可恢复（先走令牌级）；其余家族维持旧口径 */
  var AUTO_RELOGIN_LS = 'relayAutoReloginCfg';
  var autoReloginCfg = { enabled: true, lastAt: 0, lastText: '' };
  try {
    var _ar = JSON.parse(localStorage.getItem(AUTO_RELOGIN_LS) || 'null');
    if (_ar) {
      autoReloginCfg.enabled = _ar.enabled !== false;
      autoReloginCfg.lastAt = +_ar.lastAt || 0;
      autoReloginCfg.lastText = String(_ar.lastText || '');
    }
  } catch (e) {}
  function saveAutoReloginCfg() {
    try { localStorage.setItem(AUTO_RELOGIN_LS, JSON.stringify(autoReloginCfg)); } catch (e) {}
  }
  function toggleAutoRelogin(on) {
    autoReloginCfg.enabled = !!on;
    saveAutoReloginCfg();
    var el = document.getElementById('autoReloginState');
    if (el) {
      var pwN = 0;
      stations.forEach(function (st) { ensureAccounts(st).forEach(function (a) { if (a.hasPw) pwN++; }); });
      el.textContent = !autoReloginCfg.enabled ? '已关闭'
        : (autoReloginCfg.lastText || (pwN ? ('已存密码 ' + pwN + ' 组') : '掉线自动恢复'));
    }
    tipMsg(autoReloginCfg.enabled ? '已开启掉线自动登录' : '已关闭掉线自动登录');
  }
  var reloginManualBusy = false;
  var lastReloginReport = { revived: [], failed: [], manualOnly: [], skipped: [] };
  var reloginBatch = {
    running: false, stop: false, currentKey: null,
    skipWaiter: null, skippedKeys: {}, order: [], per: {}, phaseLabel: ''
  };
  function isReloginAcctSkipped(st) {
    return !!(reloginBatch.running && (reloginBatch.stop || (st && reloginBatch.skippedKeys[acctKeyOf(st)])));
  }
  function syncReloginRowInline(text, busy) {
    var stEl = document.getElementById('autoReloginState');
    var btn = document.getElementById('reloginCheckBtn');
    if (stEl && text != null) stEl.textContent = text;
    if (btn && busy != null) {
      btn.disabled = !!busy;
      btn.textContent = busy ? '检测中…' : '检测';
    }
  }
  function renderReloginList() {
    var el = document.getElementById('rlList');
    if (!el) return;
    var items = reloginBatch.order || [];
    var sig = items.map(function (it) { return it.key + ':' + it.name; }).join('|');
    if (!items.length) {
      el.innerHTML = '<div class="mo-empty">' + esc(reloginBatch.running ? (reloginBatch.phaseLabel || '正在检测各站登录态…') : (reloginBatch.stop ? '已手动停止检测' : '全部账号登录正常，无需重新登录')) + '</div>';
      el.setAttribute('data-ids', '');
    } else if (el.getAttribute('data-ids') !== sig) {
      el.innerHTML = items.map(function (it) {
        return '<div class="ck-row" data-rkey="' + esc(it.key) + '">' + ckRowShell(it.name) + '</div>';
      }).join('');
      el.setAttribute('data-ids', sig);
    }
    var doneN = 0, okN = 0, skipN = 0, workDoneN = 0, workTotalN = 0;
    var curName = '';
    items.forEach(function (it) {
      var row = el.querySelector('.ck-row[data-rkey="' + it.key + '"]');
      var e = reloginBatch.per[it.key];
      var isPreManual = !!(it.preManual);
      if (!isPreManual) workTotalN++;
      var right;
      if (!e) {
        right = '<span class="ck-st">等待中</span>';
      } else if (e.phase === 'doing') {
        curName = it.name;
        right = '<span class="ck-st warn"><i class="mini-spin"></i>登录中…</span>' +
          '<button type="button" class="ck-act" onclick="skipCurrentRelogin()">跳过</button>';
      } else {
        doneN++;
        if (!isPreManual) workDoneN++;
        if (e.kind === 'ok') {
          okN++;
          right = '<span class="ck-st ok">' + esc(e.text) + '</span>';
        } else if (e.kind === 'banned') {
          right = '<span class="ck-st err" title="' + esc(e.text) + '">⛔ ' + esc(e.text) + '</span>' +
            (reloginBatch.running ? '' : ('<button type="button" class="ck-act" onclick="rlRowRetryOne(\'' + escJs(it.stId) + '\',\'' + escJs(it.acctId) + '\')">复检</button><button type="button" class="ck-act" onclick="rlRowManualLogin(\'' + escJs(it.stId) + '\',\'' + escJs(it.acctId) + '\')">查看</button>'));
        } else if (e.kind === 'skipped') {
          skipN++;
          right = '<span class="ck-st">' + esc(e.text) + '</span>' +
            (reloginBatch.running ? '' : ('<button type="button" class="ck-act" onclick="rlRowRetryOne(\'' + escJs(it.stId) + '\',\'' + escJs(it.acctId) + '\')">重试</button><button type="button" class="ck-act" onclick="rlRowManualLogin(\'' + escJs(it.stId) + '\',\'' + escJs(it.acctId) + '\')">手动登录</button>'));
        } else {
          right = '<span class="ck-st warn" title="' + esc(e.text) + '">' + esc(e.text) + '</span>' +
            (reloginBatch.running ? '' : ('<button type="button" class="ck-act" onclick="rlRowRetryOne(\'' + escJs(it.stId) + '\',\'' + escJs(it.acctId) + '\')">重试</button><button type="button" class="ck-act" onclick="rlRowManualLogin(\'' + escJs(it.stId) + '\',\'' + escJs(it.acctId) + '\')">手动登录</button>'));
        }
      }
      if (row) ckSetRight(row, right);
    });
    var totalN = items.length;
    var sub = document.getElementById('rlSub');
    if (sub) {
      sub.textContent = reloginBatch.running
        ? (workTotalN ? ('已恢复/处理 ' + workDoneN + ' / ' + workTotalN + ' · 卡住可点跳过') : (reloginBatch.phaseLabel || '正在检测各站登录态…'))
        : (reloginBatch.stop
          ? ('已停止 · 已恢复 ' + okN + ' · 共 ' + totalN + ' 项')
          : (totalN ? ('已恢复 ' + okN + ' · 跳过 ' + skipN + ' · 共 ' + totalN + ' 项') : '全部登录正常'));
    }
    var ratio;
    var pTot = Number(reloginBatch.probeTotal) || 0;
    var pDone = Number(reloginBatch.probeDone) || 0;
    if (!reloginBatch.running) {
      ratio = reloginBatch.stop ? Math.max(0.05, Math.min(0.99, Number(reloginBatch.maxRatio) || 0.05)) : 1;
    } else if (reloginBatch.phase === 'probe' || !workTotalN) {
      var probeShare = 0.40;
      ratio = pTot > 0 ? Math.min(probeShare, Math.max(0.04, (pDone / pTot) * probeShare)) : 0.06;
    } else {
      var probeBase = pTot > 0 ? 0.40 : 0;
      var itemSub = reloginBatch.currentKey ? Math.max(0, Math.min(0.92, Number(reloginBatch.itemSub) || 0)) : 0;
      var acctProg = Math.min(1, (workDoneN + itemSub) / workTotalN);
      ratio = Math.min(0.99, probeBase + acctProg * (1 - probeBase));
    }
    if (reloginBatch.running) {
      var prevMax = Number(reloginBatch.maxRatio) || 0;
      if (ratio < prevMax) ratio = prevMax;
      reloginBatch.maxRatio = ratio;
    }
    var pp = document.getElementById('rlProgPct');
    var pl = document.getElementById('rlProgLabel');
    var pf = document.getElementById('rlProgFill');
    if (pp) pp.textContent = Math.round(ratio * 100) + '%';
    if (pl) {
      var stageHint = (curName && reloginBatch.itemStage) ? (' · ' + reloginBatch.itemStage) : '';
      pl.textContent = reloginBatch.running
        ? (curName ? ('正在登录：' + curName + '（' + workDoneN + '/' + workTotalN + '）' + stageHint) : (reloginBatch.phaseLabel || '正在检测各站登录态…'))
        : (reloginBatch.stop
          ? ('已手动停止 · 已恢复 ' + okN + '/' + totalN + ' 项')
          : (totalN ? ('检测完成 · 恢复 ' + okN + '/' + totalN + ' 项') : '全部账号登录正常'));
    }
    if (pf) {
      var _rlTf = 'scaleX(' + (reloginBatch.running ? Math.max(0.03, ratio) : ratio) + ')';
      var _rlChg = pf.style.transform !== _rlTf;
      if (_rlChg) pf.style.transform = _rlTf;
      pf.classList.toggle('active', !!reloginBatch.running);
      pf.classList.toggle('done', !reloginBatch.running && !reloginBatch.stop && ratio >= 1);
      if (_rlChg) pulseBarTrack(pf);
    }
    var foot = document.getElementById('rlFoot');
    if (foot) foot.classList.add('show');
    var skipBtn = document.getElementById('rlSkipBtn');
    var stopBtn = document.getElementById('rlStopBtn');
    var retryFailBtn = document.getElementById('rlRetryFailBtn');
    var reAllBtn = document.getElementById('rlReAllBtn');
    var retryableFailN = items.filter(function (it) {
      var pe = reloginBatch.per[it.key];
      return !pe || (pe.phase === 'done' && pe.kind !== 'ok' && pe.kind !== 'banned');
    }).length;
    if (skipBtn) { skipBtn.style.display = reloginBatch.running ? '' : 'none'; skipBtn.disabled = !reloginBatch.currentKey; }
    if (stopBtn) { stopBtn.style.display = reloginBatch.running ? '' : 'none'; }
    if (retryFailBtn) {
      retryFailBtn.style.display = (!reloginBatch.running && retryableFailN > 0) ? '' : 'none';
      retryFailBtn.textContent = '重试失败项 (' + retryableFailN + ')';
    }
    if (reAllBtn) { reAllBtn.style.display = reloginBatch.running ? 'none' : ''; }
  }
  function openReloginOverlay() {
    layerPush('relogin');
    renderReloginList();
    var ov = document.getElementById('reloginOverlay');
    ov.classList.add('open');
    staggerModalRows(ov, '.ck-row');
  }
  function closeReloginOverlay() {
    document.getElementById('reloginOverlay').classList.remove('open');
    layerPop('relogin');
  }
  function skipCurrentRelogin() {
    if (!reloginBatch.running || !reloginBatch.currentKey) return;
    var ck = reloginBatch.currentKey;
    reloginBatch.skippedKeys[ck] = true;
    cancelNativeWebLogin(activeWebLoginCb);
    if (typeof reloginBatch.skipWaiter === 'function') {
      var fn = reloginBatch.skipWaiter;
      reloginBatch.skipWaiter = null;
      try { fn({ ok: false, skipped: true, reason: 'skipped' }); } catch (e) {}
    }
    tipMsg('已跳过当前账号 · 继续登录下一个');
  }
  function stopAutoReloginBatch() {
    if (!reloginBatch.running) return;
    reloginBatch.stop = true;
    if (reloginBatch.abort) reloginBatch.abort.stop();
    cancelNativeActiveOps({ webAct: false, http: true });
    if (reloginBatch.currentKey) reloginBatch.skippedKeys[reloginBatch.currentKey] = true;
    cancelNativeWebLogin(activeWebLoginCb);
    if (typeof reloginBatch.skipWaiter === 'function') {
      var fn = reloginBatch.skipWaiter;
      reloginBatch.skipWaiter = null;
      try { fn({ ok: false, skipped: true, reason: 'skipped' }); } catch (e) {}
    }
    tipMsg('正在停止自动登录…');
  }
  function rlRowManualLogin(stId, acctId) {
    if (reloginBatch.running) { tipMsg('请先等完成或点停止'); return; }
    var st = byId(stId);
    if (!st) return;
    closeReloginOverlay();
    if (acctId && acctId !== st.activeAcctId) switchStationAccount(st.id, acctId);
    doLogin(st.id);
  }
  async function rlRowRetryOne(stId, acctId) {
    if (reloginBatch.running || reloginManualBusy) { tipMsg('正在执行自动登录，请稍候'); return; }
    var st = byId(stId);
    if (!st) return;
    var acct = (acctId && acctByIdExact(st, acctId)) || activeAcctOf(st);
    var ak = acctKeyOf(st, acct);
    reloginManualBusy = true;
    reloginBatch.running = true;
    reloginBatch.stop = false;
    if (!reloginBatch.skippedKeys) reloginBatch.skippedKeys = {};
    delete reloginBatch.skippedKeys[ak];
    reloginBatch.phase = 'relogin';
    reloginBatch.maxRatio = 0.08;
    reloginBatch.probeTotal = 0;
    reloginBatch.probeDone = 0;
    reloginBatch.currentKey = ak;
    reloginBatch.itemSub = 0.12;
    reloginBatch.itemStage = '重新连接登录页';
    (reloginBatch.order || []).forEach(function (it0) { if (it0 && it0.key === ak) it0.preManual = false; });
    reloginBatch.per[ak] = { phase: 'doing' };
    renderReloginList();
    try {
      var vst = makeAcctRunner(st, acct);
      var skipP = new Promise(function (resolve) { reloginBatch.skipWaiter = resolve; });
      var r = await Promise.race([recoverStationLogin(vst, { force: true }), skipP]);
      reloginBatch.skipWaiter = null;
      if (!(r && r.skipped)) commitAcctRunner(vst);
      if (r && r.ok) {
        reloginBatch.per[ak] = { phase: 'done', kind: 'ok', text: '登录已恢复' };
        tipMsg('✓ ' + acctDisplayName(st, acct) + ' 登录已恢复');
      } else if (r && r.reason === 'banned') {
        var bt = vst.reloginBlockText || '账号已被封禁';
        reloginBatch.per[ak] = { phase: 'done', kind: 'banned', text: bt };
        tipMsg('⛔ ' + acctDisplayName(st, acct) + ' · ' + bt, 4200);
      } else if (r && r.skipped) {
        reloginBatch.per[ak] = { phase: 'done', kind: 'skipped', text: '已跳过' };
      } else {
        var rsn = (vst.reloginBlockText && vst.reloginBlockText.trim()) || (r && r.reason && RELOGIN_REASON_TEXT[r.reason]) || '自动重登未通过';
        reloginBatch.per[ak] = { phase: 'done', kind: 'fail', text: rsn };
        tipMsg(acctDisplayName(st, acct) + ' · ' + rsn, 3600);
      }
    } catch (eOne) {
      reloginBatch.per[ak] = { phase: 'done', kind: 'fail', text: '重试异常，请点手动登录' };
    } finally {
      reloginBatch.running = false;
      reloginBatch.currentKey = null;
      reloginBatch.skipWaiter = null;
      reloginBatch.itemSub = 0;
      reloginBatch.itemStage = '';
      reloginManualBusy = false;
      renderReloginList();
      syncOverviewInPlace(true);
      syncToolsBodyInPlace();
      if (current > 0 && stations[current - 1]) syncDetailInPlace(stations[current - 1].id);
    }
  }
  async function retryFailedReloginBatch() {
    if (reloginBatch.running || reloginManualBusy) return;
    var targets = (reloginBatch.order || []).filter(function (it) {
      var pe = reloginBatch.per[it.key];
      return !pe || (pe.phase === 'done' && pe.kind !== 'ok' && pe.kind !== 'banned');
    });
    if (!targets.length) {
      runAutoReloginManual();
      return;
    }
    reloginManualBusy = true;
    reloginBatch.running = true;
    reloginBatch.stop = false;
    reloginBatch.skippedKeys = {};
    reloginBatch.phase = 'relogin';
    reloginBatch.maxRatio = 0.08;
    reloginBatch.probeTotal = 0;
    reloginBatch.probeDone = 0;
    targets.forEach(function (it) { delete reloginBatch.per[it.key]; it.preManual = false; });
    renderReloginList();
    var okCnt = 0;
    try {
      for (var i = 0; i < targets.length; i++) {
        var it = targets[i];
        if (reloginBatch.stop) {
          reloginBatch.per[it.key] = { phase: 'done', kind: 'skipped', text: '已停止' };
          renderReloginList();
          continue;
        }
        var st = byId(it.stId);
        if (!st) continue;
        var acct = (it.acctId && acctByIdExact(st, it.acctId)) || activeAcctOf(st);
        var vst = makeAcctRunner(st, acct);
        reloginBatch.currentKey = it.key;
        reloginBatch.itemSub = 0.12;
        reloginBatch.itemStage = '连接登录页';
        reloginBatch.per[it.key] = { phase: 'doing' };
        renderReloginList();
        var skipP = new Promise(function (resolve) { reloginBatch.skipWaiter = resolve; });
        var r = await Promise.race([recoverStationLogin(vst, { force: true }), skipP]);
        reloginBatch.skipWaiter = null;
        if (!(r && r.skipped)) commitAcctRunner(vst);
        if (r && r.ok) {
          okCnt++;
          reloginBatch.per[it.key] = { phase: 'done', kind: 'ok', text: '登录已恢复' };
        } else if (r && r.reason === 'banned') {
          reloginBatch.per[it.key] = { phase: 'done', kind: 'banned', text: vst.reloginBlockText || '账号已被封禁' };
        } else if (r && r.skipped) {
          reloginBatch.per[it.key] = { phase: 'done', kind: 'skipped', text: '已跳过' };
        } else {
          var rsn = (vst.reloginBlockText && vst.reloginBlockText.trim()) || (r && r.reason && RELOGIN_REASON_TEXT[r.reason]) || '自动重登未通过';
          reloginBatch.per[it.key] = { phase: 'done', kind: 'fail', text: rsn };
        }
        reloginBatch.currentKey = null;
        reloginBatch.itemSub = 0;
        renderReloginList();
      }
      tipMsg(okCnt ? ('重试完成 · 已恢复 ' + okCnt + '/' + targets.length + ' 项') : '重试完成 · 未恢复项可检查代理或点手动登录');
    } finally {
      reloginBatch.running = false;
      reloginBatch.currentKey = null;
      reloginBatch.skipWaiter = null;
      reloginManualBusy = false;
      renderReloginList();
      syncOverviewInPlace(true);
      syncToolsBodyInPlace();
      if (current > 0 && stations[current - 1]) syncDetailInPlace(stations[current - 1].id);
    }
  }
  function isAccountDropped(st, cred) {
    if (!st || !st.webLogin) return false;
    if (typeof isAcctBanned === 'function' && isAcctBanned(st)) return false;
    cred = cred || getCred(st) || {};
    var directOnly = !!(typeof callKeysOf === 'function' && callKeysOf(cred).length && !cred.sessionOk && !cred.webToken && !cred.sessionAt);
    if (directOnly) return false;
    if (st.state === 'needlogin' || !!st.reloginBlock) return true;
    var lchk = st.loginCheck;
    if (lchk && lchk.state === 'expired' && !(cred.sessionOk && st.state === 'ok')) return true;
    if (cred.sessionOk) return false;
    if (!hasSessionCred(cred)) return true;
    return false;
  }
  async function runAutoReloginManual() {
    if (!hasWebLogin()) { tipMsg('预览模式无原生环境 · 真机可自动恢复'); return; }
    if (reloginManualBusy || reloginBatch.running) {
      openReloginOverlay();
      return;
    }
    if (ckBatch.running) { tipMsg('正在签到中 · 稍等再检测登录'); return; }
    if (modelsBatch.running) { tipMsg('正在拉取模型 · 稍等再检测登录'); return; }
    if (Object.keys(webCallbacks).length && !reloginDraining) {
      tipMsg('当前已有登录窗口在进行 · 请稍后再试');
      return;
    }
    reloginManualBusy = true;
    lastReloginReport = null;
    var rlCtl = makeBatchAbort();
    reloginBatch = {
      running: true, stop: false, abort: rlCtl, currentKey: null,
      skipWaiter: null, skippedKeys: {}, order: [], per: {},
      phase: 'probe', maxRatio: 0.04, probeTotal: 0, probeDone: 0,
      phaseLabel: reloginDraining ? '正在等待后台重登完成…' : '正在并发快检各站登录态…'
    };
    openReloginOverlay();
    syncReloginRowInline(reloginBatch.phaseLabel, true);
    try {
      if (reloginDraining && reloginPromise) {
        try { await reloginPromise; } catch (eWaitBg) {}
        if (reloginBatch.stop || rlCtl.stopped) {
          reloginBatch.phaseLabel = '已手动停止';
          tipMsg('已停止自动登录');
          return;
        }
        reloginBatch.phaseLabel = '正在并发快检各站登录态…';
        syncReloginRowInline(reloginBatch.phaseLabel, true);
        renderReloginList();
      }
      stations.forEach(function (st) { syncActiveToAccount(st); });
      if (!refreshing && !reloginBatch.stop) {
        var probeTargets = stations.filter(function (s) {
          return !!s.webLogin && ensureAccounts(s).some(function (a) { return acctRefreshable(s, a); });
        });
        if (probeTargets.length) {
          try {
            var probeAcctTot = 0;
            probeTargets.forEach(function (ps) {
              probeAcctTot += ensureAccounts(ps).filter(function (a) { return acctRefreshable(ps, a); }).length;
            });
            reloginBatch.probeTotal = probeAcctTot;
            reloginBatch.probeDone = 0;
            renderReloginList();
            await refreshPool(probeTargets, 12, function (doneN, totN, stD) {
              if (rlCtl.stopped) return;
              reloginBatch.probeDone = doneN;
              reloginBatch.probeTotal = totN;
              reloginBatch.phaseLabel = '正在快检登录态（' + doneN + '/' + totN + ' · ' + stD.name + '）';
              syncReloginRowInline(reloginBatch.phaseLabel, true);
              renderReloginList();
            }, { fast: true, abortCtl: rlCtl, skipDroppedSession: true });
          } catch (e) {}
        }
      }
      if (reloginBatch.stop || rlCtl.stopped) {
        reloginBatch.phaseLabel = '已手动停止';
        tipMsg('已停止自动登录');
        return;
      }
      reloginBatch.phase = 'relogin';
      reloginBatch.phaseLabel = '正在逐个恢复掉线账号…';
      syncReloginRowInline('正在自动恢复掉线站点…', true);
      var rev = await kickAutoRelogin(true, function (label) {
        syncReloginRowInline('正在恢复 ' + label + '…', true);
      }, true);
      var rep = lastReloginReport || { revived: rev, failed: [], manualOnly: [], skipped: [] };
      autoReloginCfg.lastAt = Date.now();
      var failN = rep.failed.length;
      var manN = rep.manualOnly.length;
      var skipN = (rep.skipped || []).length;
      if (rev.length && !failN && !manN && !skipN) {
        autoReloginCfg.lastText = '已恢复 ' + rev.length + ' 家 · ' + fmtTime(Date.now());
        saveAutoReloginCfg();
        tipMsg('已自动恢复 ' + rev.length + ' 家登录态');
      } else if (rev.length) {
        var remainN = failN + manN + skipN;
        autoReloginCfg.lastText = '已恢复 ' + rev.length + ' 家 · ' + remainN + ' 项待处理 · ' + fmtTime(Date.now());
        saveAutoReloginCfg();
        tipMsg('已恢复 ' + rev.length + ' 家 · ' + remainN + ' 项可点手动登录');
      } else if (skipN && !failN && !manN) {
        autoReloginCfg.lastText = '已跳过 ' + skipN + ' 项 · ' + fmtTime(Date.now());
        saveAutoReloginCfg();
        tipMsg('已跳过 ' + skipN + ' 个账号');
      } else if (failN) {
        var f0 = rep.failed[0];
        autoReloginCfg.lastText = '重登失败 ' + failN + ' 项（' + f0.name + '）· ' + fmtTime(Date.now());
        saveAutoReloginCfg();
        tipMsg(f0.name + ' 自动重登失败（' + f0.reason + '）· 可点手动登录');
      } else if (manN) {
        var mNames = rep.manualOnly.map(function (x) { return x.name; }).slice(0, 2).join('、');
        autoReloginCfg.lastText = manN + ' 项未登录（' + mNames + '）· ' + fmtTime(Date.now());
        saveAutoReloginCfg();
        tipMsg(mNames + (manN > 2 ? ' 等 ' + manN + ' 项' : '') + ' 未登录 · 可点手动登录');
      } else {
        autoReloginCfg.lastText = '全部登录正常 · ' + fmtTime(Date.now());
        saveAutoReloginCfg();
        tipMsg('全部账号登录正常 · 无需重新登录');
      }
    } finally {
      reloginBatch.running = false;
      reloginBatch.currentKey = null;
      reloginBatch.skipWaiter = null;
      reloginManualBusy = false;
      renderReloginList();
      syncOverviewInPlace(true);
      syncToolsBodyInPlace();
      if (current > 0 && stations[current - 1]) syncDetailInPlace(stations[current - 1].id);
      flushQueuedShortcut();
    }
  }

  var AUTO_CK_CFG_LS = 'relayAutoCheckinCfg';
  var autoCkCfg = { enabled: true, mode: 'open', time: '08:30' };
  try {
    var _ac = JSON.parse(localStorage.getItem(AUTO_CK_CFG_LS) || 'null');
    if (_ac) {
      autoCkCfg.enabled = _ac.enabled !== false;
      if (_ac.mode === 'open' || _ac.mode === 'schedule') autoCkCfg.mode = _ac.mode;
      if (typeof _ac.time === 'string' && /^\d{2}:\d{2}$/.test(_ac.time)) autoCkCfg.time = _ac.time;
    }
  } catch (e) {}
  function saveAutoCkCfg() {
    try { localStorage.setItem(AUTO_CK_CFG_LS, JSON.stringify(autoCkCfg)); } catch (e) {}
  }
  function syncAutoCkInPlace(animThumb) {
    var st = document.getElementById('autoCkState');
    if (st) {
      st.textContent = !autoCkCfg.enabled ? '已关闭'
        : (autoCkCfg.mode === 'schedule' ? ('每日 ' + autoCkCfg.time + ' 自动签到') : '每日首开自动签到');
    }
    var acc = document.getElementById('autoCkAcc');
    if (acc) {
      if (window.MirrorSpringFold && typeof MirrorSpringFold.setAccOpen === 'function') MirrorSpringFold.setAccOpen(acc, !!autoCkCfg.enabled);
      else acc.classList.toggle('open', !!autoCkCfg.enabled);
    }
    var tAcc = document.getElementById('autoCkTimeAcc');
    if (tAcc) {
      var tOpen = !!autoCkCfg.enabled && autoCkCfg.mode === 'schedule';
      if (window.MirrorSpringFold && typeof MirrorSpringFold.setAccOpen === 'function') MirrorSpringFold.setAccOpen(tAcc, tOpen);
      else tAcc.classList.toggle('open', tOpen);
    }
    var bar = document.getElementById('autoCkModeBar');
    if (bar) {
      Array.prototype.forEach.call(bar.querySelectorAll('.auto-mode-btn'), function (b) {
        b.classList.toggle('on', b.getAttribute('data-val') === autoCkCfg.mode);
      });
      syncPillThumb(bar, !!animThumb);
    }
  }
  function toggleAutoCheckin(on) {
    autoCkCfg.enabled = !!on;
    saveAutoCkCfg();
    syncAutoCkInPlace(false);
    if (autoCkCfg.enabled) autoCkTick();
  }
  function setAutoCkMode(mode) {
    if (mode !== 'open' && mode !== 'schedule') return;
    autoCkCfg.mode = mode;
    saveAutoCkCfg();
    syncAutoCkInPlace(true);
    if (autoCkCfg.enabled) autoCkTick();
  }
  function setAutoCkTime(val) {
    if (!/^\d{2}:\d{2}$/.test(val || '')) return;
    autoCkCfg.time = val;
    saveAutoCkCfg();
    syncAutoCkInPlace(false);
    autoCkTick();
  }

  /* v3.4.0 审计修复（Bug 1）：冷启动时昨天掉线的站 state 为 idle 且
     sessionOk=false、sessionAt 在——旧版要求 state==='needlogin' 导致
     maybeAutoRefresh 跳过它、reloginEligible 也跳过它，冷启动彻底漏恢复！ */
  /* v3.9.2 分级重登冷却：瞬时失败（超时/人机盾/校验波动）仅冷却 8 分钟，
     不锁死一整天；手动触发（force=true）直接绕过冷却立即重试。
     v4.0.87 再分级：GitHub 密码/两步/设备验证多是代理出口变化触发的
     瞬时风控，改 2 小时冷却，网络环境签名变化（VPN/传输类型/本站代理
     配置变了）立即解冷却重试一次（重试再撞会以新签名重新落戳，故每个
     环境只自动重试一次）；站点密码错/串号是真凭据问题，保持当日硬锁 */
  var RELOGIN_COOLDOWN_MS = 8 * 60 * 1000;
  var RELOGIN_GITHUB_COOLDOWN_MS = 2 * 60 * 60 * 1000;
  function reloginNetSig(st) {
    var sig = '';
    try {
      if (window.MuseBridge && typeof MuseBridge.netEnvSig === 'function') {
        sig = String(MuseBridge.netEnvSig() || '');
      }
    } catch (e) {}
    var px = (st && st.proxy) || {};
    return sig + '|px:' + (px.mode || 'system') + ':' + (px.host || '') + ':' + (px.port || '');
  }
  function isGithubReloginBlock(r) {
    return r === 'github-password' || r === 'github-2fa' || r === 'github-device' || r === 'linuxdo-password';
  }
  function reloginCooldownRemainingMs(st) {
    if (!st) return 0;
    /* 回滚/verify 退避戳：无 block 也生效，防健康站被反复打 */
    var backoffMs = Math.max(0, (Number(st.reloginBackoffUntil) || 0) - Date.now());
    if (!st.reloginBlock) return backoffMs;
    var r = st.reloginBlock;
    var at = Number(st.reloginBlockAt) || 0;
    if (r === 'password' || r === 'cross-account') {
      if (st.reloginBlockDay !== todayStr()) return backoffMs;
      var mid = new Date(); mid.setHours(24, 0, 0, 0);
      return Math.max(backoffMs, mid.getTime() - Date.now());
    }
    if (isGithubReloginBlock(r)) {
      if (st.reloginBlockNetSig && st.reloginBlockNetSig !== reloginNetSig(st)) return 0;
      return Math.max(backoffMs, at ? at + RELOGIN_GITHUB_COOLDOWN_MS - Date.now() : 0);
    }
    if (r === 'net-error' || r === 'timeout' || r === 'queue_full' || r === 'queue_timeout' || r === 'session_switched') {
      return Math.max(backoffMs, at ? at + 90 * 1000 - Date.now() : 0);
    }
    /* verify 及其余瞬时类：8 分钟短冷却，非永久 block */
    return Math.max(backoffMs, at ? at + RELOGIN_COOLDOWN_MS - Date.now() : 0);
  }
  function reloginBlockedNow(st, force) {
    if (force || !st) return false;
    return reloginCooldownRemainingMs(st) > 0;
  }
  function fmtCooldownRemaining(ms) {
    if (!(ms > 0)) return '';
    var mins = Math.ceil(ms / 60000);
    if (mins >= 60) return Math.floor(mins / 60) + ' 小时' + (mins % 60 ? ' ' + (mins % 60) + ' 分钟' : '');
    return mins + ' 分钟';
  }
  /* v4.0.87 详情页「立即重试」：force 通道绕过冷却立即自动重登一次 */
  var reloginRetryRunning = {};
  async function retryReloginNow(id) {
    var st = byId(id);
    if (!st || reloginRetryRunning[id]) return;
    reloginRetryRunning[id] = true;
    try {
      tipMsg('正在自动重登…');
      var actA = activeAcctOf(st);
      var ak = acctKeyOf(st, actA);
      var revived = await kickAutoRelogin(true, { stId: st.id, acctId: actA.id });
      if (revived.indexOf(ak) >= 0) {
        var vst = makeAcctRunner(st, actA);
        await refreshStation(vst);
        commitAcctRunner(vst);
        tipMsg(st.name + ' · 登录已恢复');
      } else {
        var vst2 = makeAcctRunner(st, actA);
        tipMsg(st.name + ' · ' + (vst2.reloginBlockText || '自动重登未通过 · 可点「重新登录」手动完成'), 3800);
      }
    } catch (e) {
      tipMsg('自动重登未通过 · 可点「重新登录」手动完成', 3800);
    } finally {
      delete reloginRetryRunning[id];
      if (byId(id)) syncStationBgUi(id);
    }
  }
  function reloginEligible(st, force) {
    if (!force && !autoReloginCfg.enabled) return false;
    if (!st || !st.webLogin || !hasWebLogin()) return false;
    if (typeof isAcctBanned === 'function' && isAcctBanned(st)) return false;
    var cred = getCred(st) || {};
    var lchkExp = !!(st.loginCheck && st.loginCheck.state === 'expired');
    if (cred.sessionOk && st.state !== 'needlogin' && !st.reloginBlock && !lchkExp) return false;
    if (!cred.sessionAt && !st.hasPw && !(force && (st.reloginBlock || st.state === 'needlogin' || lchkExp))) return false;
    var sub2ColdDropped = !cred.sessionOk && stationFamily(st) === 'sub2' && !st.sub2NoRefresh && st.state !== 'ok';
    if (!isAccountDropped(st, cred) && !sub2ColdDropped) return false;
    if (reloginBlockedNow(st, force)) return false;
    if (st.state === 'needlogin' || st.reloginBlock || lchkExp) return true;
    if (!cred.webToken) return true;
    return stationFamily(st) === 'sub2' && !st.sub2NoRefresh;
  }
  var reloginDraining = false;
  var reloginPromise = null;
  function kickAutoRelogin(force, onStepOrTarget, interactive) {
    var onStep = typeof onStepOrTarget === 'function' ? onStepOrTarget : null;
    var targetScope = (onStepOrTarget && typeof onStepOrTarget === 'object' && onStepOrTarget.stId) ? onStepOrTarget : null;
    if (!force && !autoReloginCfg.enabled) return Promise.resolve([]);
    if (reloginPromise && !targetScope) return reloginPromise;
    if (Object.keys(webCallbacks).length && !interactive) return Promise.resolve([]);
    if (!targetScope) reloginDraining = true;
    var p = (async function () {
      var revived = [];
      var failed = [];
      var manualOnly = [];
      var skipped = [];
      try {
        var queue = [];
        for (var i = 0; i < stations.length; i++) {
          var st = stations[i];
          if (targetScope && st.id !== targetScope.stId) continue;
          var accts = ensureAccounts(st);
          for (var ai = 0; ai < accts.length; ai++) {
            var acct = accts[ai];
            if (targetScope && targetScope.acctId && acct.id !== targetScope.acctId) continue;
            var vst0 = makeAcctRunner(st, acct);
            var credA = getCred(vst0) || {};
            var disp = acctDisplayName(st, acct);
            var ak = acctKeyOf(st, acct);
            if (typeof isAcctBanned === 'function' && isAcctBanned(vst0)) {
              continue;
            }
            if (!reloginEligible(vst0, force)) {
              var lv0 = (typeof resolveAcctLoginView === 'function') ? resolveAcctLoginView(st, acct, credA) : null;
              var viewNeed = !!(lv0 && (lv0.expired || (vst0.webLogin && lv0.state === 'none')));
              if ((vst0.webLogin && isAccountDropped(vst0, credA)) || viewNeed) {
                var manReason = vst0.reloginBlockText || (lv0 && lv0.expired ? '登录已失效' : '尚未登录');
                manualOnly.push({ id: st.id, name: disp, reason: manReason });
                if (interactive) {
                  reloginBatch.order.push({ key: ak, stId: st.id, acctId: acct.id, name: disp, preManual: true });
                  reloginBatch.per[ak] = { phase: 'done', kind: 'manual', text: manReason + ' · 需手动登录' };
                }
              }
              continue;
            }
            queue.push({ st: st, acct: acct, disp: disp, key: ak, isMulti: accts.length > 1 });
            if (interactive) {
              reloginBatch.order.push({ key: ak, stId: st.id, acctId: acct.id, name: disp });
            }
          }
        }
        if (interactive) renderReloginList();
        /* Phase 2a 极速并发静默续期：Sub2/NewAPI 令牌刷新不走单实例 WebView，最多 8 路并发 1~2 秒内先救活 */
        if (queue.length >= 1) {
          var fastCands = queue.filter(function (it) {
            var f0 = stationFamily(it.st);
            var aSubNoRef = (it.acct && it.acct.sub2NoRefresh !== undefined) ? it.acct.sub2NoRefresh : it.st.sub2NoRefresh;
            var aRelBlk = (it.acct && it.acct.reloginBlock !== undefined) ? it.acct.reloginBlock : it.st.reloginBlock;
            return (f0 === 'sub2' && !aSubNoRef && !it.isMulti) || (f0 === 'newapi' && (force || !aRelBlk));
          });
          if (fastCands.length) {
            if (interactive) {
              reloginBatch.phaseLabel = '正在并发静默续期（' + fastCands.length + ' 项）…';
              renderReloginList();
            }
            var fCursor = 0;
            async function fastSilentWorker() {
              while (fCursor < fastCands.length && !(interactive && reloginBatch.stop)) {
                var fItem = fastCands[fCursor++];
                fItem._fastTried = true;
                var fVst = makeAcctRunner(fItem.st, fItem.acct);
                var fFam = stationFamily(fVst);
                var fOk = false;
                try {
                  if (fFam === 'sub2') {
                    var trF = await trySub2TokenRefreshLocked(fVst);
                    if (trF === 'ok' && (await refreshStation(fVst, { fast: true })) === 'ok') fOk = true;
                  } else if (fFam === 'newapi' && typeof refreshNewApiSession === 'function') {
                    var cF = getCred(fVst) || {};
                    if (!cF.webNoRefresh) {
                      clearNewApiRefreshCooldown(fVst);
                      var nrF = await refreshNewApiSession(fVst, cF, siteOrigin(fVst), stationFetcher(fVst));
                      if (nrF === true && (await refreshStation(fVst, { fast: true })) === 'ok') fOk = true;
                    }
                  }
                } catch (eFastW) {}
                if (fOk) {
                  fItem._fastDone = true;
                  clearReloginBlock(fVst);
                  commitAcctRunner(fVst, { saveNow: true });
                  runPostLoginChain(fVst);
                  if (revived.indexOf(fItem.key) < 0) revived.push(fItem.key);
                  if (interactive) {
                    reloginBatch.per[fItem.key] = { phase: 'done', kind: 'ok', text: '令牌已续期' };
                    renderReloginList();
                  }
                  syncStationBgUi(fItem.st.id);
                }
              }
            }
            var fWs = [];
            for (var fwi = 0; fwi < Math.min(8, fastCands.length); fwi++) fWs.push(fastSilentWorker());
            await Promise.all(fWs);
            queue = queue.filter(function (it) { return !it._fastDone; });
          }
        }
        for (var qi = 0; qi < queue.length; qi++) {
          var item = queue[qi];
          if (interactive && reloginBatch.stop) {
            reloginBatch.per[item.key] = { phase: 'done', kind: 'skipped', text: '已停止' };
            skipped.push({ id: item.st.id, name: item.disp });
            renderReloginList();
            continue;
          }
          var vst = makeAcctRunner(item.st, item.acct);
          if (onStep) { try { onStep(item.disp); } catch (e0) {} }
          var rlSubTick = null;
          if (interactive) {
            reloginBatch.currentKey = item.key;
            reloginBatch.itemSub = 0.10;
            reloginBatch.itemStage = '连接登录页';
            reloginBatch.itemStageLive = false;
            reloginBatch.per[item.key] = { phase: 'doing' };
            renderReloginList();
            var rlItemStart = Date.now();
            rlSubTick = setInterval(function () {
              if (!reloginBatch.running || reloginBatch.currentKey !== item.key) {
                if (rlSubTick) { clearInterval(rlSubTick); rlSubTick = null; }
                return;
              }
              var elap = Date.now() - rlItemStart;
              var autoSub = 0.10 + 0.80 * (elap / (elap + 4200));
              if (autoSub > (reloginBatch.itemSub || 0)) {
                reloginBatch.itemSub = Math.min(0.90, autoSub);
                if (!reloginBatch.itemStageLive && elap > 2200) reloginBatch.itemStage = '等待站点响应';
                renderReloginList();
              }
            }, 260);
          }
          /* v4.0.0: per-account blanking handled inside autoReloginStation/pwReloginStation */
          var r;
          var recOpts = { skipFastRefresh: !!item._fastTried, force: !!force };
          if (interactive) {
            var skipP = new Promise(function (resolve) { reloginBatch.skipWaiter = resolve; });
            try {
              r = await Promise.race([recoverStationLogin(vst, recOpts), skipP]);
            } finally {
              if (rlSubTick) { clearInterval(rlSubTick); rlSubTick = null; }
            }
            reloginBatch.skipWaiter = null;
          } else {
            r = await recoverStationLogin(vst, recOpts);
          }
          if (!(r && r.skipped)) commitAcctRunner(vst, { saveNow: !!(r && r.ok) });
          if (item.st && item.st.activeAcctId !== item.acct.id) {
            try {
              await withOriginWebLock(siteOrigin(item.st), async function () {
                switchNativeAcctSession(item.st);
                await syncAcctWebStorage(item.st, getCred(item.st) || {}, { skipLock: true });
              });
            } catch (eRest) {}
          }
          if (r && r.ok) {
            if (revived.indexOf(item.key) < 0) revived.push(item.key);
            if (interactive) reloginBatch.per[item.key] = { phase: 'done', kind: 'ok', text: '登录已恢复' };
          } else if (r && r.skipped) {
            skipped.push({ id: item.st.id, name: item.disp });
            if (interactive) reloginBatch.per[item.key] = { phase: 'done', kind: 'skipped', text: '已跳过' };
          } else if (r && r.reason === 'banned') {
            var rsnBan = (vst.reloginBlockText && vst.reloginBlockText.trim()) || RELOGIN_REASON_TEXT.banned;
            failed.push({ id: item.st.id, name: item.disp, reason: rsnBan });
            if (interactive) reloginBatch.per[item.key] = { phase: 'done', kind: 'banned', text: rsnBan };
          } else {
            var rsn = (vst.reloginBlockText && vst.reloginBlockText.trim()) || (r && r.reason && RELOGIN_REASON_TEXT[r.reason]) || '自动重登未通过';
            failed.push({ id: item.st.id, name: item.disp, reason: rsn });
            if (interactive) reloginBatch.per[item.key] = { phase: 'done', kind: 'fail', text: rsn };
          }
          if (interactive) {
            reloginBatch.itemSub = 0;
            reloginBatch.itemStage = '';
            reloginBatch.currentKey = null;
            renderReloginList();
          }
          syncStationBgUi(item.st.id);
        }
        if (!targetScope) {
          lastReloginReport = { revived: revived.slice(), failed: failed, manualOnly: manualOnly, skipped: skipped };
          if (revived.length) {
            autoReloginCfg.lastAt = Date.now();
            autoReloginCfg.lastText = '自动恢复 ' + revived.length + ' 家 · ' + fmtTime(Date.now());
            saveAutoReloginCfg();
            if (typeof touchAutoRefOk === 'function') touchAutoRefOk();
          }
        }
      } catch (e) {}
      return revived;
    })();
    if (!targetScope) {
      reloginPromise = p;
      p.then(function () {
        if (reloginPromise === p) { reloginPromise = null; reloginDraining = false; }
      });
    }
    return p;
  }

  /* ---------- 每日自动签到：日期戳 + 小结（SQLite 优先） ---------- */
  var DAILY_CK_LS = 'relayDailyCk';
  var dailyCk = null;
  function readSqliteKvFirst(key) {
    var dbVal = null;
    if (window.MirrorDb && typeof window.MirrorDb.getKvSync === 'function') {
      try { dbVal = window.MirrorDb.getKvSync(key); } catch (eDbR) {}
    }
    if (dbVal != null && dbVal !== '') return dbVal;
    var legacy = null;
    try { legacy = localStorage.getItem(key); } catch (eLsR) {}
    if (legacy != null && legacy !== '' && window.MirrorDb && typeof window.MirrorDb.putKvAsync === 'function') {
      try { window.MirrorDb.putKvAsync(key, legacy); } catch (eBf) {}
    }
    return legacy;
  }
  function writeSqliteKvFirst(key, rawStr) {
    var wroteDb = false;
    if (window.MirrorDb && typeof window.MirrorDb.putKvAsync === 'function') {
      try { window.MirrorDb.putKvAsync(key, rawStr); wroteDb = true; } catch (eDbW) {}
    }
    var sqliteOnly = !!(wroteDb && window.MirrorDb && typeof window.MirrorDb.isSqliteOnly === 'function' && window.MirrorDb.isSqliteOnly());
    if (!sqliteOnly) {
      try { localStorage.setItem(key, rawStr); } catch (eLsW) {}
    }
  }
  function reloadDailyCkFromDb() {
    dailyCk = null;
    try {
      var raw = readSqliteKvFirst(DAILY_CK_LS);
      if (raw) { var o = JSON.parse(raw); if (o && o.day) dailyCk = o; }
    } catch (e) {}
    return dailyCk;
  }
  reloadDailyCkFromDb();
  function saveDailyCk() {
    if (!dailyCk) return;
    try { writeSqliteKvFirst(DAILY_CK_LS, JSON.stringify(dailyCk)); } catch (e) {}
  }
  function dailyCkDoneToday() { return !!(dailyCk && dailyCk.day === todayStr()); }
  function dailyCkComplete() {
    if (!dailyCkDoneToday()) return false;
    if (dailyCk.complete === true) return true;
    if (dailyCk.complete === false) return false;
    return true; /* 旧戳无 complete 字段，按完整处理 */
  }
  function writeDailyCk(source, summary, opts) {
    opts = opts || {};
    var per = {};
    buildBatchAcctRows().forEach(function (r) {
      if (r.head) return;
      var e = ckBatch.per[r.key];
      if (e && e.phase === 'done') per[r.key] = e.kind;
    });
    /* 戳日以批次起始日为准：跨午夜完成的批次不许冒充新一天已签 */
    var day = (opts.day && /^\d{4}-\d{2}-\d{2}$/.test(opts.day)) ? opts.day : todayStr();
    var complete = opts.complete;
    if (complete === undefined) {
      var rows0 = buildBatchAcctRows().filter(function (r) { return !r.head; });
      complete = rows0.length > 0 && rows0.every(function (r) {
        return per[r.key] === 'done' || per[r.key] === 'already' || per[r.key] === 'skip';
      });
    }
    dailyCk = { day: day, source: source, at: Date.now(), summary: summary || '', per: per, complete: !!complete };
    saveDailyCk();
  }
  function dailySummaryText() {
    var doneN = 0, badNames = [];
    var rows = buildBatchAcctRows().filter(function (r) { return !r.head; });
    rows.forEach(function (r) {
      var e = ckBatch.per[r.key];
      if (!e || e.phase !== 'done') return;
      if (e.kind === 'done' || e.kind === 'already') doneN++;
      else if (e.kind === 'manual' || e.kind === 'expired' || e.kind === 'nologin') badNames.push(r.fullName);
    });
    if (badNames.length) {
      return '今日自动签到 · ' + doneN + '/' + rows.length + ' · ' + badNames.join('、') + ' 需本人';
    }
    return '今日自动签到完成 · ' + doneN + '/' + rows.length;
  }
  function recomputeDailySummary() {
    if (!dailyCk || dailyCk.day !== todayStr() || dailyCk.source !== 'auto' || !dailyCk.per) return;
    var changed = false;
    var rows = buildBatchAcctRows().filter(function (r) { return !r.head; });
    rows.forEach(function (r) {
      var kind = dailyCk.per[r.key];
      if (kind === 'manual' || kind === 'expired' || kind === 'nologin') {
        if (acctCheckinToday(r.st, r.acct)) { dailyCk.per[r.key] = 'done'; changed = true; }
      }
    });
    if (!changed) return;
    var doneN = 0, badNames = [];
    rows.forEach(function (r) {
      var kind = dailyCk.per[r.key];
      if (kind === 'done' || kind === 'already') doneN++;
      else if (kind === 'manual' || kind === 'expired' || kind === 'nologin') badNames.push(r.fullName);
    });
    dailyCk.summary = badNames.length
      ? ('今日自动签到 · ' + doneN + '/' + rows.length + ' · ' + badNames.join('、') + ' 需本人')
      : ('今日自动签到完成 · ' + doneN + '/' + rows.length);
    if (!badNames.length && rows.length && rows.every(function (r) {
      var k2 = dailyCk.per[r.key];
      return k2 === 'done' || k2 === 'already' || k2 === 'skip';
    })) dailyCk.complete = true;
    saveDailyCk();
  }
  function dailyCkRowHtml() {
    if (!dailyCk || dailyCk.day !== todayStr() || dailyCk.source !== 'auto' || !dailyCk.summary) return '';
    return '<div id="dailyCkRow"><div class="ar-main">' +
      '<div class="ar-state">' + esc(dailyCk.summary) + '</div></div></div>';
  }
  /* 每日首开自动签到：戳不在今天、且至少一家真接入过才跑（全新种子
     不空跑）；静默模式不弹浮层不弹提示，结果只落总览小结一行 */
  function autoCkTimeReached() {
    var parts = String(autoCkCfg.time || '08:30').split(':');
    var th = parseInt(parts[0], 10) || 0, tm = parseInt(parts[1], 10) || 0;
    var now = new Date();
    return (now.getHours() * 60 + now.getMinutes()) >= (th * 60 + tm);
  }
  var AUTO_CK_CATCHUP_LS = 'relayAutoCkCatchup';
  function readAutoCkCatchup() {
    try {
      var raw = readSqliteKvFirst(AUTO_CK_CATCHUP_LS);
      var o = raw ? JSON.parse(raw) : null;
      if (o && o.day === todayStr()) return o;
    } catch (e) {}
    return { day: todayStr(), count: 0, lastAt: 0 };
  }
  function saveAutoCkCatchup(o) {
    try { writeSqliteKvFirst(AUTO_CK_CATCHUP_LS, JSON.stringify(o)); } catch (e) {}
  }
  function autoCkNeedsCatchup() {
    if (!dailyCkDoneToday() || !dailyCk || !dailyCk.per) return false;
    var cu = readAutoCkCatchup();
    if ((cu.count || 0) >= 2) return false;
    var baseTs = Math.max(Number(dailyCk.at) || 0, Number(cu.lastAt) || 0);
    if (Date.now() - baseTs < 30 * 60 * 1000) return false;
    var rows = buildBatchAcctRows().filter(function (r) { return !r.head; });
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var kind = dailyCk.per[row.key];
      /* 未完成类与戳后新增账号都补跑，不只 fail */
      if (kind === 'done' || kind === 'already' || kind === 'skip') continue;
      if (acctCheckinToday(row.st, row.acct)) continue;
      var c = getCredFor(row.st, row.acct) || {};
      if (c.sessionOk || c.webToken || (c.token && c.userId)) return true;
    }
    return false;
  }
  function autoCkShouldRun() {
    if (!autoCkCfg.enabled) return false;
    if (dailyCkDoneToday()) {
      if (dailyCkComplete()) return autoCkNeedsCatchup();
      /* 手动批次未签完不压制当日自动签到（戳过早）；自动批次未完走补跑节流 */
      if (dailyCk.source === 'manual') {
        if (autoCkCfg.mode === 'schedule' && !autoCkTimeReached()) return false;
        return true;
      }
      return autoCkNeedsCatchup();
    }
    if (autoCkCfg.mode === 'schedule' && !autoCkTimeReached()) return false;
    return true;
  }
  async function dailyAutoCheckin() {
    if (!autoCkShouldRun()) return false;
    if (!hasNativeBridge()) return false;
    if (ckBatch.running || refreshing || connBatch.running || anyConnSingleRunning() || anyRefreshOneRunning() || anyCkSingleRunning() || keyBatch.running || ckStatBatch.running || ckTriggerBusy || ckHubTestingAll) return false;
    var anyCred = stations.some(function (st) {
      return ensureAccounts(st).some(function (a) {
        var c = getCredFor(st, a) || {};
        return !!(c.sessionOk || c.webToken || (c.token && c.userId) || keysOf(c).length);
      });
    });
    if (!anyCred) return false;
    var isCatchup = dailyCkDoneToday() && dailyCk && dailyCk.source === 'auto';
    if (isCatchup) {
      var cu = readAutoCkCatchup();
      cu.count = (cu.count || 0) + 1;
      cu.lastAt = Date.now();
      saveAutoCkCatchup(cu);
    }
    await checkinAll(true);
    return dailyCkDoneToday();
  }
  /* 独立定时/跨日自动签到巡查（与 5 分钟自动刷新彻底解耦：自动刷新绝不触发签到） */
  var _lastUiDay = todayStr();
  function autoCkTick() {
    var dNow = todayStr();
    if (dNow !== _lastUiDay) {
      _lastUiDay = dNow;
      syncOverviewInPlace(true);
      syncToolsBodyInPlace();
      if (current > 0 && stations[current - 1]) syncDetailInPlace(stations[current - 1].id);
    }
    if (document.hidden) return false;
    if (!autoCkShouldRun()) return false;
    if (autoRefBusy()) return false;
    dailyAutoCheckin();
    return true;
  }
  /* 已并入 unifiedPatrol 统一可见性巡检调度器 */
  window.__dailyCk = { stamp: function () { return dailyCk; }, doneToday: dailyCkDoneToday, run: dailyAutoCheckin, summary: dailySummaryText, recompute: recomputeDailySummary, reload: reloadDailyCkFromDb }; /* 测试钩子 */
  window.__relogin = { kick: kickAutoRelogin, eligible: reloginEligible, one: autoReloginStation, recover: recoverStationLogin }; /* 测试钩子 */

