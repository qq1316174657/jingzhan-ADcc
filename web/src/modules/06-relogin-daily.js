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
  function clearStationSession(st, keepSessionAt, opts) {
    var keepNativeSnapshot = !!(opts && opts.keepNativeSnapshot);
    if (!keepSessionAt && typeof bumpAcctSlotGen === 'function') bumpAcctSlotGen(st);
    if (typeof invalidateAcctLsSyncCache === 'function') invalidateAcctLsSyncCache(siteOrigin(st), acctKeyOf(st));
    var cred = getCred(st) || {};
    delete cred.webToken;
    delete cred.webTokenExp;
    delete cred.webRefresh;
    delete cred.webRefreshPending;
    delete cred.webRefreshPendingAt;
    delete cred.webRefreshPendingReason;
    delete cred.webRefreshQuarantined;
    delete cred.webRefreshManualRequired;
    delete cred.identityMismatchCount;
    delete cred.identityMismatchSince;
    delete cred.sub2RefreshFailCount;
    delete cred.sub2RefreshFailAt;
    delete cred.webAccessToken;
    delete cred.webAccessExp;
    delete cred.webSid;
    delete cred.webNoRefresh;
    delete cred.webNoRefreshAt;
    delete cred.webNoRefreshOrigin;
    delete cred.bgExpiredAlertUntil;
    delete cred.sessionOk;
    if (!keepSessionAt) delete cred.sessionAt;
    if (typeof clearRefresh403Cooldown === 'function') clearRefresh403Cooldown(st);
    else clearNewApiRefreshCooldown(st);
    delete cred.webUserId; delete cred.webUserEmail; delete cred.webUserName; delete cred.webUserRaw;
    setCred(st, cred, { clearAuth: true, sync: true });
    if (!keepNativeSnapshot && window.MuseBridge && typeof MuseBridge.acctLsClear === 'function') {
      try { MuseBridge.acctLsClear(siteOrigin(st), acctKeyOf(st)); } catch (eLsC) { typeof diagSwallow === 'function' && diagSwallow('06:50', eLsC); }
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
    if (keepNativeSnapshot) {
      /* 回滚备份保留：原生 cookie/LS 快照不删，live 由 prepareBlank
         清空防串号；重登超时切回快照恢复（含 refresh 回填） */
    } else if (hasSameOriginPeer(st) && window.MuseBridge && typeof MuseBridge.acctSessionClear === 'function') {
      try {
        MuseBridge.acctSessionClear(siteOrigin(st), akClr);
        if (st.apiHost) MuseBridge.acctSessionClear(originOf(st.apiHost), akClr);
        if (st.apiBase) MuseBridge.acctSessionClear(originOf(upHttps(st.apiBase)), akClr);
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:68', e); }
    } else if (window.MuseBridge && typeof MuseBridge.clearSessionFor === 'function') {
      try {
        MuseBridge.clearSessionFor(siteOrigin(st));
        if (st.apiHost) MuseBridge.clearSessionFor(originOf(st.apiHost));
        /* apiBase 的 origin 一并清：接口子域上可能也留了会话 Cookie（v2.2.1） */
        if (st.apiBase) MuseBridge.clearSessionFor(originOf(upHttps(st.apiBase)));
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:75', e); }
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
    'timeout': '自动重登超时（页面响应慢或拥堵）· 可点「重试」/「手动登录」',
    'net-error': '登录页加载超时（网络波动或站点拥堵）· 可点「重新登录」恢复',
    'storage-error': '凭据未能保存，请稍后重试',
    'blocked': '登录地址被网络策略拦截 · 请核对站点域名配置',
    'queue_full': '重登队列繁忙，稍后自动重试',
    'queue_timeout': '重登排队超时，稍后自动重试',
    'session_switched': '会话切换中断，稍后自动重试',
    'redirect': '登录页发生异常跨站跳转 · 请点「重新登录」核对站点地址',
    'oauth_restore_failed': '第三方登录态恢复失败 · 将自动重试',
    'vault_missing': '本地加密库未找到该站密码（旧系统密钥异常时可能丢失）· 请重新保存一次密码，新版已永久加固',
    'origin_unbound': '旧版密码未绑定站点源 · 请进「自动重登方式」重新保存一次密码即可恢复',
    'origin_mismatch': '已存密码与当前站点不匹配 · 请进「自动重登方式」重新保存密码',
    'unknown': '未识别到登录页结构 · 请点「手动登录」完成一次登录，或核对站点地址',
    'stuck': '自动重登流程卡住 · 请点「手动登录」完成一次登录恢复',
    'verify': '登录后仍未读到账号数据 · 请点「手动登录」确认进入控制台',
    'cross-account': '自动登录命中同站其他账号，已拦截防串号 · 请点「登录本账号」用当前账号重新登录',
    'skipped': '已手动跳过'
  };
  /* 重登失败文案分类：超时/拥堵/排队/失效分开说，不默认甩锅代理；
     只有本站配了自定义代理且是网络类失败才提代理。detail 含
     github.com 时明说 GitHub 授权页响应慢。 */
  function reloginReasonText(st, reason, detail) {
    var d = String(detail || '').trim();
    var hasCustomProxy = !!(st && st.proxy && st.proxy.mode && st.proxy.mode !== 'system' && st.proxy.mode !== 'direct');
    if (reason === 'timeout') {
      var where = /github\.com/i.test(d) ? 'GitHub 授权页响应慢/拥堵'
        : (/linux\.do/i.test(d) ? 'Linux.do 授权页响应慢/拥堵' : '登录页响应慢或拥堵');
      return '自动重登超时（' + where + (d && !/响应慢|拥堵/.test(d) ? ' · ' + d : '') + '）· 登录态未被清除，可点「重试」/「手动登录」';
    }
    if (reason === 'queue_timeout' || reason === 'queue_full') {
      return '重登排队拥堵，本轮未轮到执行 · 登录态未被清除，稍后自动重试';
    }
    if (reason === 'net-error') {
      return hasCustomProxy
        ? '登录页加载超时（网络波动）· 可检查本站代理节点，或点「重新登录」恢复'
        : '登录页加载超时（网络波动或站点拥堵）· 可点「重新登录」恢复';
    }
    if (reason === 'blocked') {
      return hasCustomProxy
        ? '登录地址被网络策略拦截 · 请检查站点代理或域名配置'
        : '登录地址被网络策略拦截 · 请核对站点域名配置';
    }
    if (reason === 'bad_credentials' && d) return '账号或密码错误：' + d;
    return RELOGIN_REASON_TEXT[reason] || RELOGIN_REASON_TEXT.unknown;
  }
  function clearReloginBlock(st) {
    if (!st) return;
    delete st.reloginBlock;
    delete st.reloginBlockText;
    delete st.reloginBlockDay;
    delete st.reloginBlockAt;
    delete st.reloginBlockNetSig;
    delete st.reloginBlockCount;
    delete st.reloginRiskDay;
    delete st.reloginBackoffUntil;
    if (typeof autoClearIgnoredAlertForStation === 'function') {
      var _rAid = (typeof activeAcctOf === 'function' && activeAcctOf(st)) ? activeAcctOf(st).id : '';
      autoClearIgnoredAlertForStation(st.id, _rAid);
    }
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
        try { await syncAcctWebStorage(st, c0, { skipLock: true, forceSync: true }); } catch (eSoftLs) { typeof diagSwallow === 'function' && diagSwallow('06:131', eSoftLs); }
      }
      delete mergeUserByStation[akRl];
      delete probeHitsByStation[akRl];
      return;
    }
    /* 严禁在重登成功前向服务端发 /logout 销毁原健康会话：
       清空客户端 live Cookie 与 WebStorage 已可触发完整真实重新登录（含首登发额），
       同时保留服务端会话有效性，确保重登超时/遇人机盾失败时回滚能真正复活原会话。 */
    if (!soft) {
      /* 堵绕过：旧版这里 clearStationSession+clearNativeAcctSessionAllOrigins
         先删目标账号快照，prepareBlank 保留备份就成了空话。现只清
         cred/live，快照留 vault 作回滚备份，成功 save 覆盖。 */
      clearStationSession(st, true, { keepNativeSnapshot: true });
    }
    if (hasVaultRl) {
      if (prepareBlankNativeAcctSession(st) === false) clearOriginCookies(st);
    } else {
      clearOriginCookies(st);
    }
    if (hasWebLs()) {
      var clrUrl = (typeof stationLoginUrl === 'function') ? stationLoginUrl(st) : (org + '/login');
      try {
        if (isPeerRl) {
          await clearWebStorage(st, { shared: true, preserveRefresh: true });
        } else {
          await clearWebStorage(st, { preserveRefresh: true, url: clrUrl, timeoutMs: 2400 });
        }
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:175', e); }
    }
    if (hasVaultRl) {
      if (prepareBlankNativeAcctSession(st) === false) clearOriginCookies(st);
    } else {
      clearOriginCookies(st);
    }
    delete mergeUserByStation[akRl];
    delete probeHitsByStation[akRl];
  }
  /* 重登失败主动切回快照：prepareBlank 后 live 为空、act=本账号，
     不切回则旧会话备份躺在 vault 里、live 空着被判失效（12300 小号）。
     切回走 ensure 补齐，blank 标记放行 refresh cookie 回填。
     banned/cross-account 不切（封禁/串号须保持拦截态）。 */
  async function rollbackBlankSession(st, reason, credBackup) {
    if (!st || reason === 'banned' || reason === 'cross-account') return false;
    try {
      return await withOriginWebLock(siteOrigin(st), async function () {
        if (credBackup && typeof hasSessionCred === 'function' && hasSessionCred(credBackup)) {
          if (setCred(st, Object.assign({}, credBackup), { sync: true, rollbackBackup: true }) === false) return false;
        }
        if (switchNativeAcctSession(st) === false) return false;
        if (credBackup && typeof syncAcctWebStorage === 'function') {
          if (await syncAcctWebStorage(st, credBackup, { forceSync: true, skipLock: true, alreadySwitched: true }) === false) return false;
        }
        return true;
      });
    } catch (eRb) { return false; }
  }
  async function autoReloginStation(st, opts) {
    var isPeer = hasSameOriginPeer(st);
    var cleanRelogin = !!(opts && opts.cleanRelogin);
    /* preserveSession：签到 soft 重登，原健康会话不清 Cookie/LS；
       preserveBackup：done 阶段不落原生/LS/OAuth 快照覆盖事前备份，
       真实回读 verify 通过后才落，失败回滚仍有原备份可用 */
    var preserveSession = !!(opts && opts.preserveSession);
    var preserveBackup = !!(opts && opts.preserveBackup);
    var _cPreAuto = getCred(st) || {};
    var credBeforeAuto = (!cleanRelogin && hasSessionCred(_cPreAuto)) ? Object.assign({}, _cPreAuto) : null;
    var hasVaultAuto = !!(window.MuseBridge && typeof MuseBridge.acctSessionPrepareBlank === 'function');
    delete st._oauthCheckedInDay; delete st._oauthCheckedInAcct;
    var lockRes = await withOriginWebLock(siteOrigin(st), async function () {
      if (cleanRelogin && !(opts && opts.alreadyPrepared)) {
        /* 退出重登模式优先于 preserveSession：严禁回填旧站 Cookie，仅清站点 Cookie 并保留 OAuth 快照 */
        if (isPeer) {
          prepareBlankNativeAcctSession(st);
          await clearWebStorage(st, { shared: true, preserveRefresh: true });
        } else if (hasVaultAuto) {
          if (prepareBlankNativeAcctSession(st) === false) clearOriginCookies(st);
        } else {
          clearOriginCookies(st);
        }
      } else if (preserveSession) {
        switchNativeAcctSession(st);
        if (typeof syncAcctWebStorage === 'function') {
          try { await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true, forceSync: true }); } catch (ePresLs) { typeof diagSwallow === 'function' && diagSwallow('06:197', ePresLs); }
        }
      } else if (isPeer) {
        prepareBlankNativeAcctSession(st);
        await clearWebStorage(st, { shared: true, preserveRefresh: true });
      } else {
        /* 仅当确认失效/卡死或本地已无会话凭据时清本站点旧 Cookie；若上次只是网络/超时/人机盾/verify 回读波动且仍有会话则先保留恢复，绝不预清刚建会话 */
        var transientBlk = st.reloginBlock === 'timeout' || st.reloginBlock === 'net-error' || st.reloginBlock === 'challenge' || st.reloginBlock === 'verify';
        var hasSessNow = hasSessionCred(getCred(st) || {});
        if (!hasSessNow || (!transientBlk && (st.state === 'needlogin' || !!st.reloginBlock))) clearOriginCookies(st);
        else switchNativeAcctSession(st);
      }
      if (restoreOAuthCookieSnapshot(st) === false) return { stage: 'fail', reason: 'oauth_restore_failed', text: '第三方登录态恢复失败' };
      var oauthPref = (opts && (opts.oauthPrefOverride === 'linuxdo' || opts.oauthPrefOverride === 'github'))
        ? opts.oauthPrefOverride
        : ((st.reloginMode === 'linuxdo') ? 'linuxdo' : ((st.reloginMode === 'github') ? 'github' : 'auto'));
      var loginOptsEff = (opts && opts.loginOpts) || null;
      if (loginOptsEff && loginOptsEff.budgetMs && loginOptsEff.budgetMs < 90000) loginOptsEff = Object.assign({}, loginOptsEff, { budgetMs: 90000 }); /* OAuth跳转链长:后台90s,密码路45s */
      var res = await webLoginNative(stationLoginUrl(st), oauthPref, acctKeyOf(st), loginOptsEff);
      if (res && res.stage === 'human' && res.reason === 'session_switched') {
        await sleepMs(200);
        if (restoreOAuthCookieSnapshot(st) === false) return { stage: 'fail', reason: 'oauth_restore_failed', text: '第三方登录态恢复失败' };
        res = await webLoginNative(stationLoginUrl(st), oauthPref, acctKeyOf(st), loginOptsEff);
      }
      /* 超时有界重试一次：进度预算下超时＝长时间无推进，多为拥堵
         卡死；只重试一枪防 GitHub OAuth 限流，人机/密码类不重试。 */
      if (!(opts && opts.background) && res && res.stage === 'human' && (res.reason === 'timeout' || res.reason === 'queue_timeout')) {
        await sleepMs(2500);
        if (restoreOAuthCookieSnapshot(st) !== false) {
          res = await webLoginNative(stationLoginUrl(st), oauthPref, acctKeyOf(st), loginOptsEff);
        }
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
          await clearWebStorage(st, { shared: true });
          return { stage: 'dup', dupName: dupAr };
        }
        applyWebLoginResult(st, cred, arPayload);
        /* OAuth 回调 checked_in＝本次登录回执（重登即签到 quota
           证据），只记当日戳供证据核实消费，不单凭旧标志落签 */
        if (res && res.oauthCb && res.oauthCb.checked_in === true) {
          st._oauthCheckedInDay = stationTodayStr(st);
          st._oauthCheckedInAcct = acctKeyOf(st);
        }
        if (res && (res.oauthProvider === 'linuxdo' || res.oauthProvider === 'github')) {
          if (!st.reloginMode) st.reloginMode = res.oauthProvider;
          if (st._acctRef && !st._acctRef.reloginMode) st._acctRef.reloginMode = res.oauthProvider;
        }
        if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) {
          delete probeHitsByStation[acctKeyOf(st)];
          delete mergeUserByStation[acctKeyOf(st)];
          return { stage: 'fail', res: { reason: 'account_replaced' } };
        }
        if (setCred(st, cred, { sync: true }) === false) {
          if (typeof pushLocalDiag === 'function') pushLocalDiag('relogin', st.name || '', 0, '自动重登凭据同步落盘失败', 'WARN');
          delete probeHitsByStation[acctKeyOf(st)];
          delete mergeUserByStation[acctKeyOf(st)];
          return { stage: 'fail', res: { reason: 'storage-error' } };
        }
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
      var verifyOptsA = { fast: true, verifySession: true, skipSwitchSession: preserveBackup };
      var r = await refreshStation(st, verifyOptsA);
      if (st.acctStatus === 'banned' || st.reloginBlock === 'banned') return { ok: false, human: true, banned: true, reason: 'banned' };
      var credChk = getCred(st) || {};
      var sessAlive = hasSessionCred(credChk);
      if (!(r === 'ok' && sessAlive)) {
        st.transportResolved = 'webview';
        saveStations();
        await sleepMs(120);
        r = await refreshStation(st, verifyOptsA);
        if (st.acctStatus === 'banned' || st.reloginBlock === 'banned') return { ok: false, human: true, banned: true, reason: 'banned' };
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
        /* 后台异步补采系统令牌，不阻塞重登签到主流程返回 */
        if (typeof autoFetchNewApiSystemToken === 'function') {
          setTimeout(function () {
            Promise.resolve().then(function () { return autoFetchNewApiSystemToken(st); }).catch(function (eSysA) { typeof diagSwallow === 'function' && diagSwallow('06:288', eSysA); });
          }, 0);
        }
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
    var reason = (failRes && failRes.reason) || (lockRes && lockRes.reason) || 'unknown';
    var detail = (failRes && failRes.detail) ? String(failRes.detail).trim() : '';
    if (reason === 'account_replaced') return { ok: false, stale: true, reason: 'account_replaced' };
    if (reason === 'skipped') {
      if (!cleanRelogin) await rollbackBlankSession(st, reason, credBeforeAuto);
      return { ok: false, skipped: true, reason: 'skipped' };
    }
    if (reason === 'banned') {
      var banTxt = detail ? ('账号已被封禁：' + detail) : RELOGIN_REASON_TEXT.banned;
      syncAcctLoginState(st, 'banned', { skipCred: true, reason: detail || '站点提示账号已被封禁' });
      pushLocalDiag('relogin', st.name, 403, banTxt, 'WARN');
      saveStations();
      return { ok: false, human: true, banned: true, reason: 'banned', detail: detail };
    }
    if (!cleanRelogin) await rollbackBlankSession(st, reason, credBeforeAuto);
    /* 冷却分级计数只算风控类失败（GitHub/LinuxDo 密码/两步/设备）：
       网络/超时/校验等瞬时失败不计数、不污染首撞 30 分钟档。 */
    var _riskNext = reloginRiskCountNext(st, reason, todayStr());
    if (_riskNext != null) { st.reloginBlockCount = _riskNext; st.reloginRiskDay = todayStr(); }
    st.reloginBlock = reason;
    st.reloginBlockText = reloginReasonText(st, reason, detail);
    st.reloginBlockDay = todayStr();
    st.reloginBlockAt = Date.now();
    st.reloginBlockNetSig = reloginNetSig(st);
    st.lastFail = '自动重登：' + st.reloginBlockText;
    syncAcctLoginState(st, (reason === 'net-error' || reason === 'timeout' || reason === 'storage-error' || reason === 'queue_timeout' || reason === 'queue_full' || reason === 'session_switched') ? 'net' : (reason === 'challenge' ? 'waf' : 'expired'), {
      skipCred: true, lastFail: st.lastFail, text: st.reloginBlockText
    });
    if (typeof recordAcctLoginFault === 'function') recordAcctLoginFault(st, reason);
    pushLocalDiag('relogin', st.name, 0, '自动重登受阻 (' + reason + '): ' + st.reloginBlockText, 'WARN');
    saveStations();
    try { var _cdLeft = reloginCooldownRemainingMs(st); if (_cdLeft > 0) scheduleAutoReloginRetry(_cdLeft + 1000); } catch (eCdSched) { typeof diagSwallow === 'function' && diagSwallow('06:cdSched', eCdSched); }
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
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:363', e); }
    return null;
  }
  /* INT-3/R07：sub2NoRefresh 24h TTL（与 Rust 同口径）。未到期=true 跳过；
     到期或无时间戳旧标记清掉并返回 false 重试，不永久禁用刷新。 */
  function sub2NoRefreshSkip(st, nowMs) {
    if (!st || !st.sub2NoRefresh) return false;
    var at = Number(st.sub2NoRefreshAt) || 0;
    var now = Number(nowMs) || Date.now();
    if (at > 0 && now - at < 86400000) return true;
    delete st.sub2NoRefresh;
    delete st.sub2NoRefreshAt;
    return false;
  }
  async function ensureSub2FreshToken(st, cred, leadSec) {
    if (!st || sub2NoRefreshSkip(st) || stationFamily(st) !== 'sub2') return false;
    var cDisk = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};
    var c = cred ? Object.assign(cred, cDisk) : cDisk;
    if (!c.webRefresh && !c.webRefreshPending) return false;
    if (!c.webToken && !c.webRefreshPending) return false;
    var expMs = parseJwtExpMs(c.webToken) || (Number(c.webTokenExp) > 1e12 ? Number(c.webTokenExp) : 0);
    if (!expMs && !c.webRefreshPending) return false;
    var lead = (typeof leadSec === 'number' && leadSec > 0) ? leadSec : 180;
    if (expMs - Date.now() > lead * 1000) return false;
    var stRes = 'skip';
    try { stRes = await trySub2TokenRefreshLocked(st); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:376', e); }
    if (stRes === 'ok') {
      var fresh = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};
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
    // INT-4: 与后台 Rust 同一把原生刷新锁（apiOrigin|acctKey），
    // 同源多账号仍按 origin 串行，各跑各的，不共用他人 Promise。
    var apiOriginKey = originOf(st.apiHost || st.siteUrl || '') || siteOrigin(st) || ak;
    var prevTail = sub2RefreshOriginTail[apiOriginKey] || Promise.resolve();
    var runLocked = async function () {
      if (!ak) return 'skip';
      var locked = await withNativeRefreshLock(st, function (lockState) { return trySub2TokenRefresh(st, lockState); });
      return locked.acquired ? locked.result : 'skip';
    };
    var p = prevTail.then(runLocked, runLocked);
    var tail = p.then(function () {}, function () {});
    sub2RefreshOriginTail[apiOriginKey] = tail;
    tail.then(function () { if (sub2RefreshOriginTail[apiOriginKey] === tail) delete sub2RefreshOriginTail[apiOriginKey]; });
    sub2RefreshInFlight[ak] = p;
    var clear = function () { if (sub2RefreshInFlight[ak] === p) delete sub2RefreshInFlight[ak]; };
    p.then(clear, clear);
    return p;
  }
  /* 2026-12-26 三模式全自动：有保存的自动登录材料（存密码 / GitHub
     会话 / L站会话）时，任何入口先后台自动登，失败才开可见窗。 */
  function hasAutoLoginMaterial(st) {
    if (!st || !st.webLogin) return false;
    if (st.hasPw || st.reloginMode === 'password' || st.reloginMode === 'github' || st.reloginMode === 'linuxdo') return true;
    try {
      var oa = (typeof getOAuthCookieStatus === 'function') ? (getOAuthCookieStatus(st) || {}) : {};
      return !!(oa.github || oa.githubLive || oa.githubSaved || oa.linuxdo || oa.linuxdoLive || oa.linuxdoSaved || oa.linuxdoConnect);
    } catch (eMat) { typeof diagSwallow === 'function' && diagSwallow('06:hasAutoLoginMaterial', eMat); return false; }
  }
  async function tryAutoReloginFirst(st, acct) {
    if (!st || typeof recoverStationLogin !== 'function' || typeof hasWebLogin !== 'function' || !hasWebLogin()) {
      return { ok: false, reason: 'no-bridge' };
    }
    var a = acct || activeAcctOf(st);
    var vst = makeAcctRunner(st, a);
    if (!hasAutoLoginMaterial(vst)) return { ok: false, reason: 'no-material' };
    tipMsg('正在自动登录「' + acctDisplayName(st, a) + '」…');
    var r = null;
    try { r = await recoverStationLogin(vst, { force: true }); }
    catch (eAutoFirst) { typeof diagSwallow === 'function' && diagSwallow('06:tryAutoReloginFirst', eAutoFirst); }
    commitAcctRunner(vst, { saveNow: !!(r && r.ok) });
    if (r && r.ok) { renderAll(st.id); return { ok: true, via: r.via || '' }; }
    return { ok: false, reason: (r && r.reason) || 'password', human: !!(r && r.human) };
  }
  var _S2_REF403_LS = 'jz_s2_ref403_cool_v1';
  var _sub2Refresh403CoolAt = (function () {
    var m = {};
    try {
      var raw = localStorage.getItem(_S2_REF403_LS);
      var obj = raw ? JSON.parse(raw) : null;
      var now = Date.now();
      if (obj && typeof obj === 'object') {
        Object.keys(obj).forEach(function (k) { if (Number(obj[k]) > now) m[k] = Number(obj[k]); });
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:458', e); }
    return m;
  })();
  function _saveS2Ref403Cool() {
    try {
      var now = Date.now(), out = {};
      Object.keys(_sub2Refresh403CoolAt).forEach(function (k) {
        if (Number(_sub2Refresh403CoolAt[k]) > now) out[k] = Number(_sub2Refresh403CoolAt[k]);
      });
      localStorage.setItem(_S2_REF403_LS, JSON.stringify(out));
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:468', e); }
  }
  async function trySub2TokenRefresh(st, lockState) {
    var _lockLost = function () { return !!(lockState && lockState.lost); };
    if (sub2NoRefreshSkip(st)) return 'skip';
    var akSub = acctKeyOf(st);
    if (_sub2Refresh403CoolAt[akSub] && Date.now() < _sub2Refresh403CoolAt[akSub]) return 'skip';
    var isPeer = hasSameOriginPeer(st);
    var webOrigin = siteOrigin(st);
    var apiOrigin = originOf(st.apiHost || st.siteUrl || '');
    var isActiveAcct = !st._isRunner || (st._parentSt && st._parentSt.activeAcctId === st._acctId);
    // P0-4 + L-P0-2: 优先消费待核轮换令牌（webRefreshPending），其次消费凭据库最新落盘的 webRefresh（避免重放 WebView 残留旧 rt1 导致 Sub2 整家族吊销）；
    // 同源非活跃账号不读 WebView，直接走纯 HTTP 凭据刷新路径。
    var cInitRt = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};
    var refreshExpectGen = Number(cInitRt.credGen || 0) || 0;
    if (cInitRt.webRefreshManualRequired) {
      st.reloginBlock = 'cross-account';
      st.reloginBlockText = '令牌刷新多次身份不符，请手动重新登录';
      return 'dead';
    }
    var usingPending = !!(cInitRt.webRefreshPending);
    var rt = usingPending ? String(cInitRt.webRefreshPending) : (cInitRt.webRefresh ? String(cInitRt.webRefresh) : '');
    var cap = null;
    if (!rt && (!isPeer || isActiveAcct) && hasWebLs()) {
      try { cap = await webCaptureNative(webOrigin + '/'); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:492', e); }
      rt = (cap && !cap.error && cap.refresh) ? cap.refresh : '';
    }
    if (!rt) return 'skip';
    var res = null;
    try {
      var singleTransport = (!isPeer && st.transportResolved === 'webview' && hasWebFetch()) ? 'webFetch' : 'sessionFetch';
      res = await bridgeCall(singleTransport, apiOrigin + '/api/v1/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: rt }),
        acctKey: akSub
      });
    } catch (e) { return 'skip'; }
    var j = parseJsonSafe(res && res.text);
    var d = (j && (j.data || j)) || {};
    var at = d.access_token || d.accessToken || d.token || '';
    var nrt = d.refresh_token || d.refreshToken || '';
    // P0-4: 刷新成功拿到轮换后的新 rt（即使 at 为空或后续 /auth/me 杀进程）立即 write-ahead 同步落盘待核槽
    if (res && res.status >= 200 && res.status < 300 && nrt) {
      var waCred = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};
      if ((Number(waCred.credGen || 0) || 0) !== refreshExpectGen) return 'skip'; /* CAS: 手动登录已推进代次，旧刷新不得覆盖 */
      waCred.webRefreshPending = nrt;
      waCred.webRefreshPendingAt = Date.now();
      waCred.webRefreshPendingReason = 'write_ahead';
      if (waCred.webRefresh === rt) delete waCred.webRefresh;
      if (_lockLost()) return 'skip'; /* 锁丢：提交前中止，pending 保留待核 */
      if (setCred(st, waCred, { sync: true, expectGen: refreshExpectGen }) === false) {
        pushLocalDiag('sub2-refresh', st.name, res.status, 'write-ahead 落盘失败，已中止且保留待核令牌，未继续消费新令牌', 'WARN');
        return 'skip';
      }
      refreshExpectGen = Number(waCred.credGen || refreshExpectGen) || refreshExpectGen;
    }
    if (res && res.status >= 200 && res.status < 300 && at) {
      var cred0 = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};
      var expId = cred0.webUserId || cred0.userId || null;
      var expEmail = cred0.webUserEmail || cred0.email || '';
      if (!expId && !expEmail && cred0.webUserRaw) {
        try {
          var rawU = JSON.parse(cred0.webUserRaw);
          expId = rawU && (rawU.id != null ? rawU.id : rawU.user_id);
          expEmail = (rawU && rawU.email) || '';
        } catch (eU) { typeof diagSwallow === 'function' && diagSwallow('06:535', eU); }
      }
      var idUser = (d && d.user && typeof d.user === 'object') ? d.user : null;
      if (!idUser) { /* 无已绑身份也要取身份绑定，取不到 fail-closed */
        try {
          var meRes = await bridgeCall('httpFetch', apiOrigin + '/api/v1/auth/me', {
            method: 'GET', headers: { 'Authorization': 'Bearer ' + at }, timeoutMs: 8000
          });
          var meJ = parseJsonSafe(meRes && meRes.text);
          var meD = (meJ && (meJ.data || meJ)) || {};
          idUser = (meD.user && typeof meD.user === 'object') ? meD.user : meD;
        } catch (eMe) { typeof diagSwallow === 'function' && diagSwallow('06:546', eMe); }
      }
      var gotId0 = idUser ? (idUser.id != null ? idUser.id : (idUser.user_id != null ? idUser.user_id : idUser.uid)) : null;
      var gotEmail0 = idUser ? (idUser.email || '') : '';
      var identityComparable = !!((expId && gotId0 != null) || (expEmail && gotEmail0));
      var identityBindable = !!(!expId && !expEmail && (gotId0 != null || gotEmail0));
      if (!identityComparable && !identityBindable) {
        var cUnv = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};
        if ((Number(cUnv.credGen || 0) || 0) === refreshExpectGen && nrt) {
          cUnv.webRefreshQuarantined = nrt;
          cUnv.webRefreshPending = nrt;
          cUnv.webRefreshPendingAt = Date.now();
          cUnv.webRefreshPendingReason = 'identity_unverifiable';
          delete cUnv.webRefresh;
          if (_lockLost() || setCred(st, cUnv, { forceAuth: true, sync: true, expectGen: refreshExpectGen }) === false) {
            pushLocalDiag('sub2-refresh', st.name, res.status, '隔离待核令牌落盘失败/锁丢，已中止且保留 pending，未采用新 access_token', 'WARN');
            return 'skip';
          }
        }
        pushLocalDiag('sub2-refresh', st.name, res.status, 'identityUnverifiable: 刷新身份无法核实，已隔离待核令牌、未采用新 access_token，请手动重新登录绑定身份', 'WARN');
        return 'skip';
      }
      if (idUser && (expId || expEmail)) {
        var gotId = gotId0;
        var gotEmail = gotEmail0;
        if ((expId && gotId != null && String(gotId) !== String(expId)) ||
            (expEmail && gotEmail && String(gotEmail).toLowerCase() !== String(expEmail).toLowerCase())) {
          // P0-4: 身份校验不符——保存待核令牌并清除旧 webRefresh，绝不再重放旧 rt
          var cMis = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};
          var nextMc = (Number(cMis.identityMismatchCount) || 0) + 1;
          var sinceMc = Number(cMis.identityMismatchSince) || Date.now();
          cMis.identityMismatchCount = nextMc;
          cMis.identityMismatchSince = sinceMc;
          if (nrt) cMis.webRefreshQuarantined = nrt;
          delete cMis.webRefresh;
          var hitLimit = nextMc >= 2 || (Date.now() - sinceMc) >= 12 * 3600 * 1000;
          if (hitLimit) {
            cMis.webRefreshManualRequired = true;
            delete cMis.webRefreshPending;
            delete cMis.webRefreshPendingAt;
            delete cMis.webRefreshPendingReason;
            if (_lockLost() || setCred(st, cMis, { forceAuth: true, sync: true, expectGen: refreshExpectGen }) === false) {
              if (nrt) { cMis.webRefreshPending = nrt; cMis.webRefreshPendingAt = Date.now(); cMis.webRefreshPendingReason = 'identity_mismatch'; }
              pushLocalDiag('sub2-refresh', st.name, res.status, '身份不符终局落盘失败/锁丢，已中止且保留 pending，未转人工终局', 'WARN');
              return 'skip';
            }
            st.reloginBlock = 'cross-account';
            st.reloginBlockAt = Date.now();
            st.reloginBlockDay = todayStr();
            st.reloginBlockText = '令牌刷新多次身份不符，已停止自动续期，请手动重新登录';
            saveStations();
            pushLocalDiag('sub2-refresh', st.name, res.status, '刷新回包持续身份不符已达上限，已终局转人工重登', 'WARN');
            return 'dead';
          }
          if (nrt) {
            cMis.webRefreshPending = nrt;
            cMis.webRefreshPendingAt = Date.now();
            cMis.webRefreshPendingReason = 'identity_mismatch';
          }
          if (_lockLost() || setCred(st, cMis, { forceAuth: true, sync: true, expectGen: refreshExpectGen }) === false) {
            pushLocalDiag('sub2-refresh', st.name, res.status, '隔离待核令牌落盘失败/锁丢，已中止且保留 pending', 'WARN');
            return 'skip';
          }
          pushLocalDiag('sub2-refresh', st.name, res.status, '刷新回包身份不符，已隔离待核令牌并停止重放旧 refresh_token', 'WARN');
          return 'skip';
        }
      }
      var cred = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};
      if ((Number(cred.credGen || 0) || 0) !== refreshExpectGen) return 'skip'; /* CAS: 手动登录优先 */
      if (identityBindable) {
        if (gotId0 != null) cred.webUserId = gotId0;
        if (gotEmail0) cred.webUserEmail = gotEmail0;
      }
      cred.webToken = at;
      if (nrt) cred.webRefresh = nrt;
      else if (usingPending && rt) cred.webRefresh = rt;
      var expInS = Number(d.expires_in || d.expiresIn || 0);
      var expAtRaw = Number(d.access_expires_at || d.expires_at || 0);
      var tokExpMs = expAtRaw > 1e12 ? expAtRaw : (expAtRaw > 1e9 ? expAtRaw * 1000 : (expInS > 0 ? Date.now() + expInS * 1000 : 0));
      if (tokExpMs > 0) cred.webTokenExp = tokExpMs;
      delete cred.sub2RefreshFailCount;
      delete cred.webRefreshManualRequired;
      delete cred.identityMismatchCount;
      delete cred.identityMismatchSince;
      delete cred.webRefreshPending;
      delete cred.webRefreshPendingAt;
      delete cred.webRefreshPendingReason;
      cred.sessionAt = Date.now();
      if (_lockLost() || setCred(st, cred, { sync: true, expectGen: refreshExpectGen }) === false) {
        /* 提交失败：恢复 pending 待核，不写 LS 快照、不报 ok */
        if (nrt || rt) { cred.webRefreshPending = nrt || rt; cred.webRefreshPendingAt = Date.now(); cred.webRefreshPendingReason = 'commit_failed'; }
        pushLocalDiag('sub2-refresh', st.name, res.status, '刷新凭据提交落盘失败/锁丢，已中止且保留 pending，未报续期成功', 'WARN');
        return 'skip';
      }
      saveNativeAcctLsSnapshot(st, cred);
      if (typeof invalidateAcctLsSyncCache === 'function') invalidateAcctLsSyncCache(webOrigin, akSub);
      var isCurrentlyActive = !st._isRunner || (st._parentSt && st._parentSt.activeAcctId === st._acctId);
      if (hasWebLs() && (!isPeer || isCurrentlyActive)) {
        var lsOut = { auth_token: at, token: at, access_token: at };
        if (nrt) lsOut.refresh_token = nrt;
        try {
          await withOriginWebLock(webOrigin, function () {
            return Promise.race([webWriteLsNative(webOrigin + '/', lsOut), sleepMs(4000)]);
          });
        } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:612', e); }
      }
      return 'ok';
    }
    if (res && res.status === 404) {
      st.sub2NoRefresh = true;
      st.sub2NoRefreshAt = Date.now();
      pushLocalDiag('sub2-refresh', st.name, 404, '站点无 /api/v1/auth/refresh 端点，已暂停直刷续期', 'WARN');
      saveStations();
      return 'skip';
    }
    if (res && res.status >= 200 && res.status < 300) {
      // P0-4: access_token 为空但新 rt 已轮换时，新 rt 已落盘为 webRefresh，不标记 sub2NoRefresh 也不丢新 rt
      if (nrt) {
        var cRtOnly = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};
        if (_lockLost() || (Number(cRtOnly.credGen || 0) || 0) !== refreshExpectGen) return 'skip';
        cRtOnly.webRefresh = nrt;
        delete cRtOnly.webRefreshPending;
        delete cRtOnly.webRefreshPendingAt;
        delete cRtOnly.webRefreshPendingReason;
        cRtOnly.sessionAt = Date.now();
        setCred(st, cRtOnly, { sync: true, expectGen: refreshExpectGen });
        pushLocalDiag('sub2-refresh', st.name, res.status, '刷新返回新 refresh_token（无 access_token），已立即持久化', 'WARN');
        return 'skip';
      }
      st.sub2NoRefresh = true;
      st.sub2NoRefreshAt = Date.now();
      pushLocalDiag('sub2-refresh', st.name, res.status, '刷新接口返回 2xx 但缺少 access_token，已暂停直刷续期', 'WARN');
      saveStations();
      return 'skip';
    }
    if (wafShielded(res)) return 'skip';
    if (res && (res.status === 401 || res.status === 403)) {
      var errText = String((j && (j.error || j.code || j.message)) || '') + ' ' + String((res && res.text) || '').slice(0, 400);
      var isDeadSem = /invalid_grant|refresh[_ ]?token[^a-z]*(invalid|revoked|expired)|token[^a-z]*(revoked|family)/i.test(errText)
        || (res.status === 403 && typeof isAuthDead403 === 'function' && isAuthDead403(res));
      if (isDeadSem) {
        var cDead = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};
        if (_lockLost() || (Number(cDead.credGen || 0) || 0) !== refreshExpectGen) return 'skip';
        if (usingPending && cDead.webRefreshPending === rt) {
          delete cDead.webRefreshPending;
          delete cDead.webRefreshPendingAt;
          delete cDead.webRefreshPendingReason;
          setCred(st, cDead, { sync: true, expectGen: refreshExpectGen });
        } else if (cDead.webRefresh && cDead.webRefresh === rt) {
          delete cDead.webRefresh;
          setCred(st, cDead, { sync: true, expectGen: refreshExpectGen });
        }
        return 'dead';
      }
      if (res.status === 403) {
        // P1-2: 非鉴权 403 保留令牌并加 5 分钟冷却
        _sub2Refresh403CoolAt[akSub] = Date.now() + 5 * 60 * 1000;
        _saveS2Ref403Cool();
      }
      pushLocalDiag('sub2-refresh', st.name, res.status, '刷新被拒但无令牌失效语义，保留 webRefresh 并冷却复核', 'WARN');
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
    var cleanRelogin = !!(opts && opts.cleanRelogin);
    var preserveSession = !cleanRelogin && !!(opts && opts.preserveSession);
    var preserveBackup = !!(opts && opts.preserveBackup);
    var _cPrePw = getCred(st) || {};
    var credBeforePw = (!cleanRelogin && hasSessionCred(_cPrePw)) ? Object.assign({}, _cPrePw) : null;
    var hasVaultPw = !!(window.MuseBridge && typeof MuseBridge.acctSessionPrepareBlank === 'function');
    var lockRes = await withOriginWebLock(siteOrigin(st), async function () {
      if (cleanRelogin && !(opts && opts.alreadyPrepared)) {
        if (isPeer) {
          prepareBlankNativeAcctSession(st);
          await clearWebStorage(st, { shared: true, preserveRefresh: true });
        } else {
          if (hasVaultPw) { if (prepareBlankNativeAcctSession(st) === false) clearOriginCookies(st); }
          else clearOriginCookies(st);
          if (hasWebLs()) {
            try { await clearWebStorage(st, { preserveRefresh: true, timeoutMs: 1800 }); } catch (eClPw0) { typeof diagSwallow === 'function' && diagSwallow('06:680', eClPw0); }
          }
        }
      } else if (preserveSession) {
        /* soft 签到重登：不清站点 Cookie/LS、不 prepareBlank 毁备份 */
        switchNativeAcctSession(st);
        if (typeof syncAcctWebStorage === 'function') {
          try { await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true, forceSync: true }); } catch (ePresPwLs) { typeof diagSwallow === 'function' && diagSwallow('06:681', ePresPwLs); }
        }
      } else if (isPeer) {
        prepareBlankNativeAcctSession(st);
        await clearWebStorage(st, { shared: true, preserveRefresh: true });
      } else {
        clearOriginCookies(st);
        if (hasWebLs()) {
          try { await clearWebStorage(st, { preserveRefresh: true, timeoutMs: 1800 }); } catch (eClPw) { typeof diagSwallow === 'function' && diagSwallow('06:689', eClPw); }
        }
      }
      var res = await webLoginPwNative(stationLoginUrl(st), pwVaultKey(st), acctKeyOf(st), (opts && opts.loginOpts) || null);
      /* 密码重登超时有界重试一枪（与 OAuth 路同口径）：进度预算下
         超时多为拥堵卡死；重试前重新 blank/清 live 防半成品会话
         串号，人机/账密错误不重试。 */
      if (!(opts && opts.background) && res && res.stage === 'human' && (res.reason === 'timeout' || res.reason === 'queue_timeout')) {
        await sleepMs(2500);
        if (isPeer) {
          prepareBlankNativeAcctSession(st);
          await clearWebStorage(st, { shared: true, preserveRefresh: true });
        } else if (!preserveSession) {
          clearOriginCookies(st);
        }
        res = await webLoginPwNative(stationLoginUrl(st), pwVaultKey(st), acctKeyOf(st), (opts && opts.loginOpts) || null);
      }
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
          await clearWebStorage(st, { shared: true });
          return { stage: 'dup', dupName: dupPw };
        }
        applyWebLoginResult(st, cred, pwPayload);
        if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) {
          delete probeHitsByStation[acctKeyOf(st)];
          delete mergeUserByStation[acctKeyOf(st)];
          return { stage: 'fail', res: { reason: 'account_replaced' } };
        }
        if (setCred(st, cred, { sync: true }) === false) {
          if (typeof pushLocalDiag === 'function') pushLocalDiag('relogin', st.name || '', 0, '密码重登凭据同步落盘失败', 'WARN');
          delete probeHitsByStation[acctKeyOf(st)];
          delete mergeUserByStation[acctKeyOf(st)];
          return { stage: 'fail', res: { reason: 'storage-error' } };
        }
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
      var verifyOptsPw = { fast: true, verifySession: true, skipSwitchSession: preserveBackup };
      var r = await refreshStation(st, verifyOptsPw);
      if (st.acctStatus === 'banned' || st.reloginBlock === 'banned') return { ok: false, human: true, banned: true, reason: 'banned' };
      var credChk = getCred(st) || {};
      var sessAlive = hasSessionCred(credChk);
      if (!(r === 'ok' && sessAlive)) {
        st.transportResolved = 'webview';
        saveStations();
        await sleepMs(120);
        r = await refreshStation(st, verifyOptsPw);
        if (st.acctStatus === 'banned' || st.reloginBlock === 'banned') return { ok: false, human: true, banned: true, reason: 'banned' };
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
    if (reason === 'account_replaced') return { ok: false, stale: true, reason: 'account_replaced' };
    if (reason === 'skipped') {
      if (!cleanRelogin) await rollbackBlankSession(st, reason, credBeforePw);
      return { ok: false, skipped: true, reason: 'skipped' };
    }
    if (reason === 'banned') {
      syncAcctLoginState(st, 'banned', { skipCred: true, reason: detail || '站点提示账号已被封禁' });
      pushLocalDiag('relogin', st.name, 403, '密码自动重登检测到账号已被封禁：' + (detail || ''), 'WARN');
      saveStations();
      return { ok: false, human: true, banned: true, reason: 'banned', detail: detail };
    }
    if (!cleanRelogin) await rollbackBlankSession(st, reason, credBeforePw);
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
    if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) {
      return { ok: false, stale: true, reason: 'account_replaced' };
    }
    if (!opts.force && typeof isAcctBanned === 'function' && isAcctBanned(st)) {
      return { ok: false, human: true, banned: true, reason: 'banned' };
    }
    var fam = stationFamily(st);
    if (!opts.skipFastRefresh && fam === 'newapi' && (opts.force || !st.reloginBlock)) {
      var credNa = getCred(st) || {};
      if (!(typeof isWebNoRefreshActive === 'function' ? isWebNoRefreshActive(credNa) : credNa.webNoRefresh) && typeof refreshNewApiSession === 'function') {
        clearNewApiRefreshCooldown(st);
        var naRef = false;
        try { naRef = await refreshNewApiSession(st, credNa, siteOrigin(st), stationFetcher(st)); } catch (eNaR) { typeof diagSwallow === 'function' && diagSwallow('06:805', eNaR); }
        if (naRef === true) {
          if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) return { ok: false, stale: true, reason: 'account_replaced' };
          var rvNa = await refreshStation(st, { fast: true, verifySession: true });
          if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) return { ok: false, stale: true, reason: 'account_replaced' };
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
      try { tr = await trySub2TokenRefreshLocked(st); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:821', e); }
      if (tr === 'ok') {
        if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) return { ok: false, stale: true, reason: 'account_replaced' };
        var rv = await refreshStation(st, { verifySession: true });
        if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) return { ok: false, stale: true, reason: 'account_replaced' };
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
      try { rvVerify = await refreshStation(st, { fast: true, verifySession: true }); } catch (eRvV) { typeof diagSwallow === 'function' && diagSwallow('06:856', eRvV); }
      if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) return { ok: false, stale: true, reason: 'account_replaced' };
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
          if (hasWebLs()) { try { await clearWebStorage(st, { shared: true, preserveRefresh: true }); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:871', e); } }
          prepareBlankNativeAcctSession(st);
        } else {
          clearOriginCookies(st);
          if (hasWebLs()) {
            await clearWebStorage(st, { preserveRefresh: true, url: stationLoginUrl(st) || (orgR + '/login'), timeoutMs: 2000 });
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
      var pr0 = await pwReloginStation(st, opts);
      if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) return { ok: false, stale: true, reason: 'account_replaced' };
      if (pr0 && pr0.ok) return { ok: true, via: 'password' };
      if ((pr0 && pr0.skipped) || isReloginAcctSkipped(st)) return { ok: false, skipped: true, reason: 'skipped' };
      var prReason = (pr0 && pr0.reason) || 'password';
      var prDetail = (pr0 && pr0.detail) ? String(pr0.detail).trim() : '';
      if (prReason === 'banned' || prReason === 'cross-account' || prReason === 'verify') return pr0;
      var _allowMultiFbPw = st.reloginMultiFallback !== false;
      if (prReason === 'bad_credentials' && _allowMultiFbPw && typeof getOAuthCookieStatus === 'function') {
        var _oaFb0 = getOAuthCookieStatus(st) || {};
        var _savedOaFb = (_oaFb0.github || _oaFb0.githubLive || _oaFb0.githubSaved) ? 'github'
          : ((_oaFb0.linuxdo || _oaFb0.linuxdoLive || _oaFb0.linuxdoSaved || _oaFb0.linuxdoConnect) ? 'linuxdo' : '');
        if (_savedOaFb) {
          var _rOaFb = await autoReloginStation(st, Object.assign({}, opts || {}, { oauthPrefOverride: _savedOaFb }));
          if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) return { ok: false, stale: true, reason: 'account_replaced' };
          if (_rOaFb && _rOaFb.ok) return { ok: true, via: 'oauth-fallback' };
          if (_rOaFb && (_rOaFb.skipped || isReloginAcctSkipped(st))) return { ok: false, skipped: true, reason: 'skipped' };
          if (_rOaFb && ['banned', 'cross-account', 'storage-error'].indexOf(_rOaFb.reason) >= 0) return _rOaFb;
        }
      }
      if (prReason === 'bad_credentials') {
        st.reloginBlock = 'bad_credentials';
        st.reloginBlockText = prDetail ? ('账密校验失败：' + prDetail) : RELOGIN_REASON_TEXT.bad_credentials;
        st.reloginBlockDay = todayStr();
        st.reloginBlockAt = Date.now();
        st.lastFail = '自动重登：' + st.reloginBlockText;
        syncAcctLoginState(st, 'expired', { skipCred: true, lastFail: st.lastFail, text: st.reloginBlockText });
        if (typeof recordAcctLoginFault === 'function') recordAcctLoginFault(st, 'bad_credentials');
        pushLocalDiag('relogin', st.name, 401, st.reloginBlockText, 'WARN');
        saveStations();
        return { ok: false, human: true, reason: 'bad_credentials', detail: prDetail };
      }
      /* 若密码自动重登失败（如登录页改版/未找到输入框/加密库缺项），先尝试一次页面/OAuth 静默恢复，仅两者均失败才落阻断 */
      if (prReason === 'challenge' || prReason === 'net-error' || prReason === 'timeout' || prReason === 'blocked' || prReason === 'storage-error' || prReason === 'queue_timeout' || prReason === 'queue_full' || prReason === 'session_switched') {
        st.reloginBlock = prReason;
        st.reloginBlockText = (prReason === 'timeout' && prDetail)
          ? reloginReasonText(st, 'timeout', prDetail)
          : (RELOGIN_REASON_TEXT[prReason] || '自动密码登录未通过');
        st.reloginBlockDay = todayStr();
        st.reloginBlockAt = Date.now();
        st.lastFail = '自动重登：' + st.reloginBlockText;
        syncAcctLoginState(st, (prReason !== 'blocked' && prReason !== 'challenge') ? 'net' : (prReason === 'challenge' ? 'waf' : 'expired'), {
          skipCred: true, lastFail: st.lastFail, text: st.reloginBlockText
        });
        if (typeof recordAcctLoginFault === 'function') recordAcctLoginFault(st, prReason);
        pushLocalDiag('relogin', st.name, 0, '密码自动重登受阻 (' + prReason + '): ' + st.reloginBlockText, 'WARN');
        saveStations();
        return { ok: false, human: true, reason: prReason };
      }
      var rFallback = await autoReloginStation(st, opts);
      if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) return { ok: false, stale: true, reason: 'account_replaced' };
      if (rFallback && rFallback.ok) return { ok: true, via: 'page' };
      if (rFallback && ['banned','cross-account','verify','storage-error'].indexOf(rFallback.reason) >= 0) return rFallback;
      if ((rFallback && rFallback.skipped) || isReloginAcctSkipped(st)) return { ok: false, skipped: true, reason: 'skipped' };
      st.reloginBlock = prReason;
      st.reloginBlockText = (prReason === 'password')
        ? '自动填表未登录成功（可能密码变更或页内含验证码）'
        : (RELOGIN_REASON_TEXT[prReason] || '自动密码登录未通过');
      st.reloginBlockDay = todayStr();
      st.reloginBlockAt = Date.now();
      st.lastFail = '自动重登：' + st.reloginBlockText;
      syncAcctLoginState(st, 'expired', { skipCred: true, lastFail: st.lastFail, text: st.reloginBlockText });
      if (typeof recordAcctLoginFault === 'function') recordAcctLoginFault(st, prReason);
      pushLocalDiag('relogin', st.name, 0, '密码自动重登受阻 (' + prReason + '): ' + st.reloginBlockText, 'WARN');
      saveStations();
      return { ok: false, human: true, reason: prReason };
    }
    var r = await autoReloginStation(st, opts);
    if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) return { ok: false, stale: true, reason: 'account_replaced' };
    if (r && r.ok) return { ok: true, via: 'page' };
    if ((r && r.skipped) || isReloginAcctSkipped(st)) return { ok: false, skipped: true, reason: 'skipped' };
    /* 四层多路互为备份：先尝试另一套已保存的 OAuth 快照（GitHub ⇄ L站），再自动改走账号密码填表，不等人工（封禁/串号除外）。 */
    var _allowMultiFbOa = st.reloginMultiFallback !== false;
    var _canFallbackAfterOa = _allowMultiFbOa && r && ['banned','cross-account','verify','storage-error','queue_timeout','queue_full','session_switched'].indexOf(r.reason) < 0;
    if (_canFallbackAfterOa && (st.reloginMode === 'github' || st.reloginMode === 'linuxdo') && typeof getOAuthCookieStatus === 'function') {
      var _oaAltSt = getOAuthCookieStatus(st) || {};
      var _altOa = (st.reloginMode === 'github' && (_oaAltSt.linuxdo || _oaAltSt.linuxdoLive || _oaAltSt.linuxdoSaved || _oaAltSt.linuxdoConnect)) ? 'linuxdo'
        : ((st.reloginMode === 'linuxdo' && (_oaAltSt.github || _oaAltSt.githubLive || _oaAltSt.githubSaved)) ? 'github' : '');
      if (_altOa) {
        var _rAltOa = await autoReloginStation(st, Object.assign({}, opts || {}, { oauthPrefOverride: _altOa }));
        if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) return { ok: false, stale: true, reason: 'account_replaced' };
        if (_rAltOa && _rAltOa.ok) return { ok: true, via: 'oauth-alt-fallback' };
        if (_rAltOa && (_rAltOa.skipped || isReloginAcctSkipped(st))) return { ok: false, skipped: true, reason: 'skipped' };
        if (_rAltOa && ['banned', 'cross-account', 'storage-error'].indexOf(_rAltOa.reason) >= 0) return _rAltOa;
      }
    }
    if (_canFallbackAfterOa && st.hasPw && hasWebLoginPw()) {
      var prFb = await pwReloginStation(st, opts);
      if (typeof isRunnerSlotStale === 'function' && isRunnerSlotStale(st)) return { ok: false, stale: true, reason: 'account_replaced' };
      if (prFb && prFb.ok) return { ok: true, via: 'password-fallback' };
      if (prFb && (prFb.reason === 'bad_credentials' || prFb.reason === 'banned' || prFb.reason === 'cross-account')) return prFb;
    }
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
    var _slotSuffix = (st && st._isRunner) ? ('@' + (Number(st._initSlotGen) || 0))
      : ('@' + (Number((st && typeof activeAcctOf === 'function' && activeAcctOf(st) ? activeAcctOf(st)._slotGen : 0)) || 0));
    var recoveryKey = acctKeyOf(st) + _slotSuffix;
    var flying = recoverInFlight[recoveryKey];
    if (flying) return flying;
    var p = recoverStationLoginRun(st, opts);
    recoverInFlight[recoveryKey] = p;
    var clear = function () {
      if (recoverInFlight[recoveryKey] === p) delete recoverInFlight[recoveryKey];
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
  } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:980', e); }
  function saveAutoReloginCfg() {
    try { localStorage.setItem(AUTO_RELOGIN_LS, JSON.stringify(autoReloginCfg)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:982', e); }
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
    /* 停止/跳过后批标志会先落，僵尸链仍须认跳过：10分钟窗口内有效，不依赖 running */
    var recent = reloginBatch.stopAt && Date.now() - reloginBatch.stopAt < 600000;
    var sk = st && reloginBatch.skippedKeys[acctKeyOf(st)];
    return !!((reloginBatch.stop && (reloginBatch.running || recent)) || (sk && (sk === true || Date.now() - sk < 600000)));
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
    var rlOv = document.getElementById('reloginOverlay');
    if (rlOv && !rlOv.classList.contains('open')) return;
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
    reloginBatch.skippedKeys[ck] = Date.now();
    if (typeof cancelQueuedWebLogins === 'function') cancelQueuedWebLogins(ck);
    cancelNativeWebLogin(activeWebLoginCb);
    if (typeof reloginBatch.skipWaiter === 'function') {
      var fn = reloginBatch.skipWaiter;
      reloginBatch.skipWaiter = null;
      try { fn({ ok: false, skipped: true, reason: 'skipped' }); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:1147', e); }
    }
    tipMsg('已跳过当前账号 · 继续登录下一个');
  }
  function stopAutoReloginBatch() {
    if (!reloginBatch.running) return;
    reloginBatch.stop = true;
    reloginBatch.stopAt = Date.now();
    if (reloginBatch.abort) reloginBatch.abort.stop();
    cancelNativeActiveOps({ webAct: false, http: true, exclude: 'relogin' });
    if (reloginBatch.currentKey) reloginBatch.skippedKeys[reloginBatch.currentKey] = Date.now();
    cancelNativeWebLogin(activeWebLoginCb);
    if (typeof cancelQueuedWebLogins === 'function') cancelQueuedWebLogins();
    if (typeof reloginBatch.skipWaiter === 'function') {
      var fn = reloginBatch.skipWaiter;
      reloginBatch.skipWaiter = null;
      try { fn({ ok: false, skipped: true, reason: 'skipped' }); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:1161', e); }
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
      tipMsg(okCnt ? ('重试完成 · 已恢复 ' + okCnt + '/' + targets.length + ' 项') : '重试完成 · 未恢复项可稍后重试或点手动登录');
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
    // sessionOk 明确 false（鉴权死路径落的标记）+ 曾登录过：
    // 即使 cookie/token 材料还在也算掉线待恢复，触发自动重登
    // （拥堵/超时路径不再清 sessionOk，不会误触发）。
    if (cred.sessionOk === false && cred.sessionAt) return true;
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
        try { await reloginPromise; } catch (eWaitBg) { typeof diagSwallow === 'function' && diagSwallow('06:1336', eWaitBg); }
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
          } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:1368', e); }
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
  } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:1437', e); }
  function saveAutoCkCfg() {
    try { localStorage.setItem(AUTO_CK_CFG_LS, JSON.stringify(autoCkCfg)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:1439', e); }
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
  /* 首撞多为瞬时风控：先 30 分钟；同日复撞才 2 小时，防风控不锁死恢复。 */
  var RELOGIN_GITHUB_FIRST_COOLDOWN_MS = 30 * 60 * 1000;
  function reloginNetSig(st) {
    var sig = '';
    try {
      if (window.MuseBridge && typeof MuseBridge.netEnvSig === 'function') {
        sig = String(MuseBridge.netEnvSig() || '');
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:1504', e); }
    var px = (st && st.proxy) || {};
    return sig + '|px:' + (px.mode || 'system') + ':' + (px.host || '') + ':' + (px.port || '');
  }
  function reloginRiskCountNext(st, reason, today) {
    if (!isGithubReloginBlock(reason)) return null;
    var day = (st && (st.reloginRiskDay || st.reloginBlockDay)) || '';
    return (day === today ? (Number(st && st.reloginBlockCount) || 0) : 0) + 1;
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
    if (r === 'cross-account' || r === 'bad_credentials') {
      if (st.reloginBlockDay !== todayStr()) return backoffMs;
      var mid = new Date(); mid.setHours(24, 0, 0, 0);
      return Math.max(backoffMs, mid.getTime() - Date.now());
    }
    if (r === 'password') {
      /* 填表未成功多为页面/Turnstile 瞬时问题，30 分钟后自动再试，
         不再锁整天（2026-12-26 哥哥真机：过期后全天登不进去）。 */
      return Math.max(backoffMs, at ? at + 30 * 60 * 1000 - Date.now() : 0);
    }
    if (isGithubReloginBlock(r)) {
      if (st.reloginBlockNetSig && st.reloginBlockNetSig !== reloginNetSig(st)) return 0;
      try {
        var cSelfHeal = getCred(st);
        if (cSelfHeal && Number(cSelfHeal.sessionAt || 0) > at && cSelfHeal.sessionOk) return 0;
        var oStat = (typeof getOAuthCookieStatus === 'function')
          ? getOAuthCookieStatus(st)
          : ((window.MuseBridge && typeof MuseBridge.oauthCookieStatus === 'function') ? parseJsonSafe(MuseBridge.oauthCookieStatus(acctKeyOf(st))) : null);
        var ghTs = Number((oStat && (oStat.githubTs || oStat.ts || (oStat.github && oStat.github.ts))) || 0);
        if (ghTs > at) return 0;
      } catch (eHeal) { typeof diagSwallow === 'function' && diagSwallow('06:1533', eHeal); }
      var ghCdMs = Number(st.reloginBlockCount) === 1
        ? (typeof RELOGIN_GITHUB_FIRST_COOLDOWN_MS === 'number' ? RELOGIN_GITHUB_FIRST_COOLDOWN_MS : 30 * 60 * 1000) : RELOGIN_GITHUB_COOLDOWN_MS;
      return Math.max(backoffMs, at ? at + ghCdMs - Date.now() : 0);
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
  /* 退避到期自动再试：冷却中不卡死，单定时器到点 kick 一次
     （防死循环上限仍由各冷却档本身保证，到期只试一轮）。 */
  var _reloginRetryTimer = null;
  var _reloginRetryAt = 0;
  function scheduleAutoReloginRetry(afterMs) {
    var wait = Math.max(5000, Math.min(Number(afterMs) || 0, 2 * 60 * 60 * 1000 + 60000));
    var at = Date.now() + wait;
    if (_reloginRetryTimer && _reloginRetryAt && _reloginRetryAt <= at) return;
    if (_reloginRetryTimer) clearTimeout(_reloginRetryTimer);
    _reloginRetryAt = at;
    _reloginRetryTimer = setTimeout(function () {
      _reloginRetryTimer = null; _reloginRetryAt = 0;
      try { kickAutoRelogin(false); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:scheduleAutoReloginRetry', e); }
    }, wait);
  }
  function reloginEligible(st, force) {
    if (!force && !autoReloginCfg.enabled) return false;
    if (!st || !st.webLogin || !hasWebLogin()) return false;
    if (typeof isAcctBanned === 'function' && isAcctBanned(st)) return false;
    var cred = getCred(st) || {};
    var lchkExp = !!(st.loginCheck && st.loginCheck.state === 'expired');
    if (cred.sessionOk && st.state !== 'needlogin' && !st.reloginBlock && !lchkExp) return false;
    var _oaMat = false;
    try {
      var _oaSt = (typeof getOAuthCookieStatus === 'function') ? (getOAuthCookieStatus(st) || {}) : {};
      _oaMat = !!(_oaSt.github || _oaSt.githubLive || _oaSt.githubSaved || _oaSt.linuxdo || _oaSt.linuxdoLive || _oaSt.linuxdoSaved || _oaSt.linuxdoConnect);
    } catch (eOaMat) { typeof diagSwallow === 'function' && diagSwallow('06:oaMat', eOaMat); }
    if (!cred.sessionAt && !st.hasPw && !_oaMat && !(force && (st.reloginBlock || st.state === 'needlogin' || lchkExp))) return false;
    var sub2ColdDropped = !cred.sessionOk && stationFamily(st) === 'sub2' && !sub2NoRefreshSkip(st) && st.state !== 'ok';
    if (!isAccountDropped(st, cred) && !sub2ColdDropped) return false;
    if (reloginBlockedNow(st, force)) return false;
    if (st.state === 'needlogin' || st.reloginBlock || lchkExp) return true;
    if (!cred.webToken) return true;
    return stationFamily(st) === 'sub2' && !sub2NoRefreshSkip(st);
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
        if (!targetScope) ensureCredCacheWarm();
        for (var i = 0; i < stations.length; i++) {
          if (!force && !targetScope && i && i % 6 === 0) await sleepMs(8);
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
              if (!force && isAccountDropped(vst0, credA)) {
                var _coolLeft = reloginCooldownRemainingMs(vst0);
                if (_coolLeft > 0) scheduleAutoReloginRetry(_coolLeft + 1000);
              }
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
              while (fCursor < fastCands.length && !(reloginBatch.stop && (interactive || (reloginBatch.stopAt && Date.now() - reloginBatch.stopAt < 600000)))) {
                var fItem = fastCands[fCursor++];
                fItem._fastTried = true;
                var fVst = makeAcctRunner(fItem.st, fItem.acct);
                var fFam = stationFamily(fVst);
                var fOk = false;
                try {
                  if (fFam === 'sub2') {
                    var trF = await trySub2TokenRefreshLocked(fVst);
                    if (trF === 'ok' && (await refreshStation(fVst, { fast: true, verifySession: true })) === 'ok') fOk = true;
                  } else if (fFam === 'newapi' && typeof refreshNewApiSession === 'function') {
                    var cF = getCred(fVst) || {};
                    if (!(typeof isWebNoRefreshActive === 'function' ? isWebNoRefreshActive(cF) : cF.webNoRefresh)) {
                      clearNewApiRefreshCooldown(fVst);
                      var nrF = await refreshNewApiSession(fVst, cF, siteOrigin(fVst), stationFetcher(fVst));
                      if (nrF === true && (await refreshStation(fVst, { fast: true, verifySession: true })) === 'ok') fOk = true;
                    }
                  }
                } catch (eFastW) { typeof diagSwallow === 'function' && diagSwallow('06:1677', eFastW); }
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
          if (reloginBatch.stop && (interactive || (reloginBatch.stopAt && Date.now() - reloginBatch.stopAt < 600000))) {
            reloginBatch.per[item.key] = { phase: 'done', kind: 'skipped', text: '已停止' };
            skipped.push({ id: item.st.id, name: item.disp });
            renderReloginList();
            continue;
          }
          var vst = makeAcctRunner(item.st, item.acct);
          if (onStep) { try { onStep(item.disp); } catch (e0) { typeof diagSwallow === 'function' && diagSwallow('06:1707', e0); } }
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
            }, 600);
          }
          /* v4.0.0: per-account blanking handled inside autoReloginStation/pwReloginStation */
          var r;
          var recOpts = { skipFastRefresh: !!item._fastTried, force: !!force, background: !interactive, loginOpts: interactive ? { manual: true } : { budgetMs: 45000 } }; /* 后台单站登录限45s，不长期占门卡其他操作 */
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
            } catch (eRest) { typeof diagSwallow === 'function' && diagSwallow('06:1752', eRest); }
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
          if (!interactive) await sleepMs(350); /* 后台让出主线程，其他点击先走 */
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
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:1786', e); }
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
      try { dbVal = window.MirrorDb.getKvSync(key); } catch (eDbR) { typeof diagSwallow === 'function' && diagSwallow('06:1804', eDbR); }
    }
    if (dbVal != null && dbVal !== '') return dbVal;
    var legacy = null;
    try { legacy = localStorage.getItem(key); } catch (eLsR) { typeof diagSwallow === 'function' && diagSwallow('06:1808', eLsR); }
    if (legacy != null && legacy !== '' && window.MirrorDb && typeof window.MirrorDb.putKvAsync === 'function') {
      try { window.MirrorDb.putKvAsync(key, legacy); } catch (eBf) { typeof diagSwallow === 'function' && diagSwallow('06:1810', eBf); }
    }
    return legacy;
  }
  function writeSqliteKvFirst(key, rawStr) {
    var wroteDb = false;
    if (window.MirrorDb && typeof window.MirrorDb.putKvAsync === 'function') {
      try { window.MirrorDb.putKvAsync(key, rawStr); wroteDb = true; } catch (eDbW) { typeof diagSwallow === 'function' && diagSwallow('06:1817', eDbW); }
    }
    var sqliteOnly = !!(wroteDb && window.MirrorDb && typeof window.MirrorDb.isSqliteOnly === 'function' && window.MirrorDb.isSqliteOnly());
    if (!sqliteOnly) {
      try { localStorage.setItem(key, rawStr); } catch (eLsW) { typeof diagSwallow === 'function' && diagSwallow('06:1821', eLsW); }
    }
  }
  function reloadDailyCkFromDb() {
    dailyCk = null;
    try {
      var raw = readSqliteKvFirst(DAILY_CK_LS);
      if (raw) { var o = JSON.parse(raw); if (o && o.day) dailyCk = o; }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:1829', e); }
    return dailyCk;
  }
  reloadDailyCkFromDb();
  function saveDailyCk() {
    if (!dailyCk) return;
    try { writeSqliteKvFirst(DAILY_CK_LS, JSON.stringify(dailyCk)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:1835', e); }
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
        return per[r.key] === 'done' || per[r.key] === 'already' || per[r.key] === 'skip' || per[r.key] === 'site_disabled';
      });
    }
    dailyCk = { day: day, source: source, at: Date.now(), summary: summary || '', per: per, complete: !!complete };
    saveDailyCk();
  }
  function dailySummaryText() {
    var doneN = 0, badNames = [], deferNames = [];
    var rows = buildBatchAcctRows().filter(function (r) { return !r.head; });
    rows.forEach(function (r) {
      var e = ckBatch.per[r.key];
      if (!e || e.phase !== 'done') return;
      if (e.kind === 'done' || e.kind === 'already') doneN++;
      else if (e.kind === 'skip_deferred' || e.deferred) deferNames.push(r.fullName);
      else if (e.kind === 'manual' || e.kind === 'expired' || e.kind === 'nologin') badNames.push(r.fullName);
    });
    if (badNames.length) {
      return '今日自动签到 · ' + doneN + '/' + rows.length + ' · ' + badNames.join('、') + ' 需本人';
    }
    if (deferNames.length) {
      return '今日自动签到 · ' + doneN + '/' + rows.length + ' · ' + deferNames.join('、') + ' 待补跑';
    }
    return '今日自动签到完成 · ' + doneN + '/' + rows.length;
  }
  function recomputeDailySummary() {
    if (!dailyCk || dailyCk.day !== todayStr() || dailyCk.source !== 'auto' || !dailyCk.per) return;
    var changed = false;
    var rows = buildBatchAcctRows().filter(function (r) { return !r.head; });
    rows.forEach(function (r) {
      var kind = dailyCk.per[r.key];
      if (kind === 'manual' || kind === 'expired' || kind === 'nologin' || kind === 'skip_deferred') {
        if (acctCheckinToday(r.st, r.acct)) { dailyCk.per[r.key] = 'done'; changed = true; }
      }
    });
    if (!changed) return;
    var doneN = 0, badNames = [], deferNames = [];
    rows.forEach(function (r) {
      var kind = dailyCk.per[r.key];
      if (kind === 'done' || kind === 'already') doneN++;
      else if (kind === 'skip_deferred') deferNames.push(r.fullName);
      else if (kind === 'manual' || kind === 'expired' || kind === 'nologin') badNames.push(r.fullName);
    });
    dailyCk.summary = badNames.length
      ? ('今日自动签到 · ' + doneN + '/' + rows.length + ' · ' + badNames.join('、') + ' 需本人')
      : (deferNames.length
        ? ('今日自动签到 · ' + doneN + '/' + rows.length + ' · ' + deferNames.join('、') + ' 待补跑')
        : ('今日自动签到完成 · ' + doneN + '/' + rows.length));
    if (!badNames.length && !deferNames.length && rows.length && rows.every(function (r) {
      var k2 = dailyCk.per[r.key];
      return k2 === 'done' || k2 === 'already' || k2 === 'skip' || k2 === 'site_disabled';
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
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:1923', e); }
    return { day: todayStr(), count: 0, lastAt: 0 };
  }
  function saveAutoCkCatchup(o) {
    try { writeSqliteKvFirst(AUTO_CK_CATCHUP_LS, JSON.stringify(o)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('06:1927', e); }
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
      /* 未完成类（含 skip_deferred 避让/时间窗外）与戳后新增账号都补跑，不只 fail */
      if (kind === 'done' || kind === 'already' || kind === 'skip' || kind === 'site_disabled') continue;
      if (typeof isCheckinDisabled === 'function' && isCheckinDisabled(row.st, row.acct)) continue;
      if (typeof isSiteCheckinDisabledToday === 'function' && isSiteCheckinDisabledToday(row.st)) continue;
      if (typeof isWithinStationCheckinWindow === 'function') {
        var _wCu = isWithinStationCheckinWindow(row.st);
        if (_wCu && _wCu.configured && !_wCu.ok) continue;
      }
      if (acctCheckinToday(row.st, row.acct)) continue;
      var c = getCredFor(row.st, row.acct) || {};
      if (hasAnyAuth(null, c) || (c.token && c.userId)) return true;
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
        return !!(hasAnyAuth(null, c) || (c.token && c.userId) || keysOf(c).length);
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

