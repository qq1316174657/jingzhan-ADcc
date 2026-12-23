  /* ================= v4.0.20 通用网页 / chatgpt2api 适配器 =================
     解决非 NewAPI/Sub2/VoAPI 站点（如 image.a-j.app 等 chatgpt2api 站、
     NextAuth/自定义门户/纯 Cookie 网页站）登录后无法识别登录态的问题：
     ① /auth/status + /api/user/profile + /api/user/check-in（chatgpt2api 家族）；
     ② 通用 JSON 鉴权/资料端点（/api/user/profile、/api/auth/session、/api/auth/me、/api/me）；
     ③ 纯 Cookie/会话网页站兜底（已持同源 Cookie/Bearer 且首页未跳登录页）。 */
  function hasNativeOriginCookies(st) {
    try {
      if (window.MuseBridge && typeof MuseBridge.hasOriginCookies === 'function') {
        return !!MuseBridge.hasOriginCookies(siteOrigin(st), acctKeyOf(st));
      }
    } catch (e) {}
    return false;
  }
  async function genericCkStats(st, cred) {
    var fetcher = stationFetcher(st, { skipCheckinMark: true });
    var headers = {};
    if (cred && cred.webToken) headers['Authorization'] = 'Bearer ' + cred.webToken;
    var res = await fetcher(siteOrigin(st) + '/api/user/check-in', { headers: headers, timeoutMs: 6500 });
    if (!res || res.status === 404 || res.status === 405) return { absent: true };
    if (wafShielded(res)) return { error: true };
    if (res.status === 401 || res.status === 403) return { needLogin: true };
    var j = parseJsonSafe(res.text);
    if (!j || typeof j !== 'object') return { absent: true };
    var d = (j.data && typeof j.data === 'object') ? j.data : j;
    if (typeof d.checked_in !== 'boolean' && typeof d.can_claim !== 'boolean') return { absent: true };
    return {
      claimed: d.checked_in === true,
      canClaim: d.can_claim === true,
      rewardPoints: numOrNull(d.reward_points),
      balancePoints: numOrNull(d.balance_points)
    };
  }
  async function fetchGenericWeb(st, cred, opts) {
    var skipCkMark = !!(opts && opts.skipCheckinMark);
    var base = siteOrigin(st);
    var fetcher = stationFetcher(st, { skipCheckinMark: skipCkMark });
    var headers = {};
    if (cred && cred.webToken) headers['Authorization'] = 'Bearer ' + cred.webToken;
    var strongNeedLogin = null;
    /* 1) chatgpt2api 协议：GET /auth/status -> { schema_version:1, authenticated, subject } */
    var rAuth = await fetcher(base + '/auth/status', { headers: headers, timeoutMs: 7000 });
    var jAuth = (rAuth && rAuth.ok) ? parseJsonSafe(rAuth.text) : null;
    if (jAuth && typeof jAuth === 'object' && typeof jAuth.authenticated === 'boolean') {
      if (!jAuth.authenticated) {
        throw loginFail('/auth/status', { status: 401 });
      }
      st.genStyle = 'chatgpt2api';
      var subj = (jAuth.subject && typeof jAuth.subject === 'object') ? jAuth.subject : null;
      if (subj) {
        if (subj.id && !cred.webUserId) cred.webUserId = String(subj.id);
        if (subj.name && !cred.webUserName) cred.webUserName = String(subj.name);
        try { cred.webUserRaw = JSON.stringify(subj); } catch (eS) {}
      }
      var pReq = fetcher(base + '/api/user/profile', { headers: headers, timeoutMs: 7000 }).catch(function () { return null; });
      var cReq = fetcher(base + '/api/user/check-in', { headers: headers, timeoutMs: 7000 }).catch(function () { return null; });
      var both = await Promise.all([pReq, cReq]);
      var pRes = both[0], cRes = both[1];
      var pj = (pRes && pRes.ok) ? parseJsonSafe(pRes.text) : null;
      var cj = (cRes && cRes.ok) ? parseJsonSafe(cRes.text) : null;
      var pts = null;
      if (pj && typeof pj === 'object') {
        var pd = (pj.data && typeof pj.data === 'object') ? pj.data : pj;
        if (pd.id) cred.webUserId = String(pd.id);
        if (pd.username || pd.display_name) cred.webUserName = String(pd.username || pd.display_name);
        if (pd.email) cred.webUserEmail = String(pd.email);
        try { cred.webUserRaw = JSON.stringify(pd); } catch (eP) {}
        pts = numOrNull(pd.balance_points != null ? pd.balance_points : (pd.points != null ? pd.points : pd.balance));
      }
      if (cj && typeof cj === 'object') {
        var cd = (cj.data && typeof cj.data === 'object') ? cj.data : cj;
        if (pts == null) pts = numOrNull(cd.balance_points);
        if (!skipCkMark) {
          if (cd.checked_in === true) markCheckinDone(st);
          else if (cd.can_claim === true || typeof cd.checked_in === 'boolean') markCheckinWired(st);
        }
      }
      if (pts != null && (!st.dispType || st.dispType === 'USD' || st.dispType === 'POINTS')) {
        st.dispType = 'POINTS';
      }
      setCred(st, cred);
      return {
        balance: pts, totalCost: null, requests: null, todayCost: null,
        sess: null, cumMissing: true
      };
    }
    if (rAuth && !wafShielded(rAuth) && (rAuth.status === 401 || rAuth.status === 403)) {
      strongNeedLogin = loginFail('/auth/status', rAuth);
    }
    function extractDeepGenericBalance(rootObj) {
      /* P1 余额误报：只认剩余/可用口径，total/free/paid/gift 前缀是总量或分项、score/coin 是积分游戏字段，拿来当余额必误报 */
      var ptsKeys = ['balance_points', 'remaining_credits', 'remaining_credit', 'credit_balance', 'available_credit', 'available_credits', 'compute_points', 'points', 'credits', 'remain_quota', 'left_quota'];
      var usdKeys = ['available_balance', 'remain_balance', 'wallet_balance', 'user_balance', 'balance'];
      var subKeys = ['wallet', 'account', 'quota_info', 'balance_info', 'credit_info', 'credits_info', 'user', 'data', 'stats', 'summary'];
      var foundPts = null, foundUsd = null, foundCur = '';
      function walk(o, depth) {
        if (!o || typeof o !== 'object' || depth > 4) return;
        if (!foundCur && typeof o.currency === 'string' && o.currency.trim()) foundCur = o.currency.trim().toUpperCase();
        for (var i = 0; i < usdKeys.length; i++) {
          var v = numOrNull(o[usdKeys[i]]);
          if (v != null && v > -1e8 && v < 1e8) {
            if (foundUsd == null || (foundUsd === 0 && v > 0)) foundUsd = v;
          }
        }
        for (var j = 0; j < ptsKeys.length; j++) {
          var v2 = numOrNull(o[ptsKeys[j]]);
          if (v2 != null && v2 > -1e8 && v2 < 1e8) {
            if (foundPts == null || (foundPts === 0 && v2 > 0)) foundPts = v2;
          }
        }
        for (var s = 0; s < subKeys.length; s++) {
          if (o[subKeys[s]] && typeof o[subKeys[s]] === 'object') walk(o[subKeys[s]], depth + 1);
        }
      }
      walk(rootObj, 0);
      return { usd: foundUsd, pts: foundPts, cur: foundCur };
    }
    async function tryReadRenderedDomBalance(targetUrl) {
      if (typeof hasWebAct !== 'function' || !hasWebAct() || typeof webActNative !== 'function') return null;
      try {
        var runAct = function () {
          return Promise.race([
            webActNative(targetUrl, { readBalance: true }),
            new Promise(function (res) { setTimeout(function () { res({ timeout: true }); }, 15000); })
          ]);
        };
        var rAct = (typeof hasSameOriginPeer === 'function' && hasSameOriginPeer(st) && typeof withOriginWebLock === 'function')
          ? await withOriginWebLock(base, async function () {
              if (typeof switchNativeAcctSession === 'function') switchNativeAcctSession(st);
              if (typeof syncAcctWebStorage === 'function') await syncAcctWebStorage(st, cred, { skipLock: true });
              return await runAct();
            })
          : await (async function () {
              if (typeof syncAcctWebStorage === 'function') await syncAcctWebStorage(st, cred, { skipLock: true });
              return await runAct();
            })();
        if (rAct && rAct.needLogin) return { needLogin: true };
        if (rAct && rAct.ok && rAct.value != null && isFinite(Number(rAct.value))) {
          return {
            ok: true,
            value: Number(rAct.value),
            unit: String(rAct.unit || 'POINTS').toUpperCase(),
            label: String(rAct.label || ''),
            checkedIn: !!rAct.checkedIn
          };
        }
      } catch (eDomB) {}
      return null;
    }
    function applyDetectedUnit(unitStr) {
      if (unitStr === 'POINTS') {
        if (!st.dispType || st.dispType === 'USD' || st.dispType === 'POINTS') st.dispType = 'POINTS';
      } else if (unitStr === 'CNY') {
        st.voCurrency = 'CNY';
      } else if (unitStr === 'TOKENS') {
        if (!st.dispType || st.dispType === 'USD' || st.dispType === 'TOKENS') st.dispType = 'TOKENS';
      }
    }
    var probeU = (st.webUrl && /^https?:\/\//i.test(st.webUrl) && originOf(st.webUrl) === base)
      ? st.webUrl
      : (base + (st.ckPage && st.ckPage.charAt(0) === '/' ? st.ckPage : '/'));
    /* 2) 通用 JSON 鉴权/资料端点（NextAuth / YeeMagine / 自定义站） */
    var genPaths = ['/api/user/profile', '/api/user/info', '/api/credit/balance', '/api/user/credit', '/api/user/credits', '/api/credit', '/api/credits', '/api/admin/user-info', '/api/admin/credit', '/api/user/balance', '/api/wallet', '/api/user/me', '/api/v1/user/info', '/api/account/info', '/api/user/dashboard', '/api/auth/session', '/api/auth/me', '/api/me'];
    var partialUserObj = null;
    var zeroFallback = null;
    for (var gi = 0; gi < genPaths.length; gi++) {
      var gp = genPaths[gi];
      var gr = await fetcher(base + gp, { headers: headers, timeoutMs: 6500 });
      if (!gr || gr.status === 404 || gr.status === 405) continue;
      if (wafShielded(gr)) continue;
      if (gr.status === 401 || gr.status === 403) {
        if (!strongNeedLogin) strongNeedLogin = loginFail(gp, gr);
        continue;
      }
      var gj = gr.ok ? parseJsonSafe(gr.text) : null;
      if (!gj || typeof gj !== 'object' || gj.success === false) continue;
      if (typeof gj.code === 'number' && gj.code !== 0 && gj.code !== 200) continue;
      var uObj = (gp === '/api/auth/session')
        ? ((gj.user && typeof gj.user === 'object') ? gj.user : null)
        : ((gj.data && typeof gj.data === 'object') ? gj.data : ((gj.user && typeof gj.user === 'object') ? gj.user : gj));
      if (!uObj || typeof uObj !== 'object') continue;
      var hasId = !!(uObj.id || uObj.uid || uObj.user_id || uObj.username || uObj.email || uObj.name || uObj.display_name || uObj.authenticated === true);
      var deepB = extractDeepGenericBalance(uObj);
      var balPts = deepB.pts;
      var balUsd = deepB.usd;
      if (!hasId && balPts == null && balUsd == null) continue;
      /* P1 余额误报：无身份字段的余额只有在已有会话凭据时才认，公开统计接口的聚合余额不许冒充本人余额 */
      if (!hasId && !(cred && (cred.webToken || cred.webAccessToken || cred.sessionOk || cred.webHasCookie))) continue;
      if (uObj.id || uObj.uid || uObj.user_id) cred.webUserId = String(uObj.id || uObj.uid || uObj.user_id);
      if (uObj.email) cred.webUserEmail = String(uObj.email);
      if (uObj.username || uObj.name || uObj.display_name) cred.webUserName = String(uObj.username || uObj.name || uObj.display_name);
      try { cred.webUserRaw = JSON.stringify(uObj); } catch (eU) {}
      if (!skipCkMark) noteCheckinFromUser(st, uObj);
      var pickedVal = (balUsd != null && balUsd !== 0) ? balUsd
        : ((balPts != null && balPts !== 0) ? balPts
          : (balUsd != null ? balUsd : balPts));
      var pickedIsPts = (balPts != null && balPts !== 0 && !(balUsd != null && balUsd !== 0)) || (balPts != null && balUsd == null);
      if (pickedVal != null && pickedVal !== 0) {
        st.genStyle = 'profile';
        if (deepB.cur === 'CNY') st.voCurrency = 'CNY';
        else if (pickedIsPts) applyDetectedUnit('POINTS');
        setCred(st, cred);
        return {
          balance: pickedVal,
          totalCost: null, requests: null, todayCost: null,
          sess: null, cumMissing: true
        };
      }
      if (pickedVal === 0 && !zeroFallback) {
        zeroFallback = { cur: deepB.cur, isPts: pickedIsPts };
      }
      if (!partialUserObj) partialUserObj = uObj;
    }
    /* 若资料接口只拿到身份或余额为 0，继续用离屏渲染页读取真实 SPA 截获接口与 DOM 余额（防 0 短路） */
    if (partialUserObj || zeroFallback) {
      setCred(st, cred);
      var domR0 = await tryReadRenderedDomBalance(probeU);
      if (domR0 && domR0.ok && (domR0.value > 0 || !zeroFallback)) {
        st.genStyle = 'webdom';
        cred.sessionOk = true;
        cred.webHasCookie = true;
        if (!cred.sessionAt) cred.sessionAt = Date.now();
        setCred(st, cred);
        applyDetectedUnit(domR0.unit);
        if (domR0.checkedIn && !skipCkMark) markCheckinDone(st);
        return {
          balance: domR0.value, totalCost: null, requests: null, todayCost: null,
          sess: null, cumMissing: true
        };
      }
      st.genStyle = 'profile';
      if (zeroFallback) {
        if (zeroFallback.cur === 'CNY') st.voCurrency = 'CNY';
        else if (zeroFallback.isPts) applyDetectedUnit('POINTS');
      }
      return {
        balance: zeroFallback ? 0 : null, totalCost: null, requests: null, todayCost: null,
        sess: null, cumMissing: true
      };
    }
    /* v4.1.16：自研站/通用 SPA 猜接口撞 401 不再直接短路误杀，先走离屏渲染页验活读积分；
       只有渲染页本身明确跳回登录页（domR.needLogin）或离屏页也无有效读数时才回抛 401 */
    var allowWebOnly = !(opts && opts.noWebOnlyFallback)
      && st.adapterResolved !== 'newapi' && st.adapterResolved !== 'sub2' && st.adapterResolved !== 'voapi'
      && (st.genStyle === 'webdom' || st.genStyle === 'webonly' || !(st.live && st.live.balance != null) || !!strongNeedLogin);
    var hasLsSnap = (typeof hasNativeAcctLsSnapshot === 'function') ? hasNativeAcctLsSnapshot(st) : false;
    var hasProof = allowWebOnly && !!(cred && (cred.webToken || cred.webHasCookie || cred.webUserId || cred.webUserRaw || cred.sessionAt || hasNativeOriginCookies(st) || hasLsSnap));
    if (hasProof) {
      /* 优先在原生离屏 WebView 渲染 SPA 页面并提取真实余额（无需 API 密钥） */
      var domR = await tryReadRenderedDomBalance(probeU);
      if (domR && domR.needLogin) throw (strongNeedLogin || loginFail(probeU, { status: 401 }));
      if (domR && domR.ok) {
        st.genStyle = 'webdom';
        cred.sessionOk = true;
        cred.webHasCookie = true;
        if (!cred.sessionAt) cred.sessionAt = Date.now();
        setCred(st, cred);
        applyDetectedUnit(domR.unit);
        if (domR.checkedIn && !skipCkMark) markCheckinDone(st);
        return {
          balance: domR.value, totalCost: null, requests: null, todayCost: null,
          sess: null, cumMissing: true
        };
      }
      /* P1 登录失效降级：鉴权端点已明确 401/403 时，首页能打开不算登录有效，不许降级成 webonly 假在线 */
      if (strongNeedLogin) throw strongNeedLogin;
      var pr = await fetcher(probeU, { headers: headers, timeoutMs: 8000 });
      if (pr && !wafShielded(pr) && (pr.status === 401 || pr.status === 403)) {
        throw loginFail('/', pr);
      }
      if (pr && pr.ok) {
        var finU = String(pr.url || '');
        var bouncedLogin = /\/(?:login|sign-in|signin)(?:[/?#]|$)/i.test(finU);
        var htmlTxt = String(pr.text || '');
        var looksLikeLoginHtml = /type=["']password["']|sign[- ]?in|请登录|账号登录/i.test(htmlTxt) && !/余额|balance|quota|dashboard|console|积分|算力|credits/i.test(htmlTxt);
        if (bouncedLogin || looksLikeLoginHtml) throw loginFail('/', { status: 401 });
        st.genStyle = 'webonly';
        return {
          balance: null, totalCost: null, requests: null, todayCost: null,
          sess: null, cumMissing: true, webOnly: true
        };
      }
    }
    if (strongNeedLogin) throw strongNeedLogin;
    throw loginFail('/auth/status', { status: 404 });
  }
  async function ckGenericWeb(st, cred, before, opts) {
    var force = !!(opts && opts.force);
    var base = siteOrigin(st);
    if (st.genStyle === 'chatgpt2api') {
      var gs = await genericCkStats(st, cred);
      if (gs.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
      if (gs.error) {
        return { kind: 'unconfirmed', text: '签到状态查询失败，未提交，待补跑' };
      }
      if (!gs.absent && !gs.error) {
        if (gs.claimed) {
          markCheckinDone(st); saveStations();
          return { kind: 'already', text: '今日已领（无新进账）' };
        }
        if (typeof ckSubmittedUnconfirmed === 'function' && ckSubmittedUnconfirmed(st)) {
          return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
        }
        var headers = { 'Content-Type': 'application/json', 'Origin': base, 'Referer': base + '/checkin' };
        if (cred && cred.webToken) headers['Authorization'] = 'Bearer ' + cred.webToken;
        if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
        var p = await ckApiFetch(st, stationFetcher(st, { skipCheckinMark: true }), base + '/api/user/check-in', {
          method: 'POST', headers: headers, body: '{}'
        });
        if (p && !wafShielded(p) && p.status === 401) {
          return { kind: 'expired', text: '登录已失效', action: 'login' };
        }
        var pj = (p && p.ok) ? parseJsonSafe(p.text) : null;
        var pd = (pj && pj.data && typeof pj.data === 'object') ? pj.data : pj;
        if (p && p.ok && pd && pd.checked_in === true) {
          var v = await verifyBalanceCredited(st, before, { wait1: 350, wait2: 1400, wait3: 2200 });
          if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
          if (v.credited) {
            recordCkIncome(st, v.delta, 'chatgpt2api');
            markCheckinDone(st); saveStations();
            return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, v.delta) };
          }
          var rw = numOrNull(pd.reward_points);
          if (rw != null && rw > 0) {
            recordCkIncome(st, rw, 'chatgpt2api');
            markCheckinDone(st); saveStations();
            return { kind: 'done', amtSrc: 'api', text: '签到成功 ' + fmtMoneyDelta(st, rw) };
          }
          // checked_in=true is explicit status evidence even without delta.
          markCheckinDone(st); saveStations();
          return { kind: 'done', amtSrc: 'confirmed', text: '签到已确认（状态已核）' };
        }
        if (p && (p.status >= 500 || p.status === 429 || p.status === 408 || p.ok)) {
          return { kind: 'unconfirmed', text: '提交结果不明确，已只查状态未重提' };
        }
        if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      }
      var prAj = await ckPageAct(st, st.ckPage ? sub2CkPageUrl(st) : (base + '/checkin'), before, opts);
      if (prAj) return prAj;
      return { kind: 'manual', text: '需本人打开签到页完成', action: 'openpage' };
    }
    var prG = await ckPageAct(st, await ckPageUrlResolved(st), before, opts);
    if (prG) return prG;
    return { kind: 'manual', text: '需本人打开页面签到', action: 'openpage' };
  }

  /* 个人页兜底：登录后读 /profile 渲染文本，只提取明确标注的账户余额 */
  async function fetchProfileBalance(st, headers, fetcher) {
    var url = siteOrigin(st) + '/profile';
    var res = await (fetcher || sessionFetch)(url, { headers: headers || {} });
    if (!res.ok || !res.text) return null;
    /* 维护成本提示（v2.2.1 注）：下面这条正则咬死个人页的「账户余额」文案与 $ 位置，
       站点改版/改文案即失效——它只是最后兜底，失效时静默返回 null，不许为它加复杂解析 */
    var m = res.text.match(/账户余额[\s\S]{0,200}?\$\s*([0-9][0-9,]*(?:\.[0-9]+)?)/);
    if (!m) return null;
    var v = parseFloat(m[1].replace(/,/g, ''));
    if (isNaN(v)) return null;
    /* 合理性过滤（v2.3.2，Q11）：正则兜底咬到的可能是页面里别的大数字
       （累计额度、活动文案），金额须 >0 且 <10000000 才采信 */
    return (v > 0 && v < 10000000) ? v : null;
  }

  /* 模型列表：存了 API Key 才拉；拉不到返回 null（整行不显示）。
     v2.4.0 多密钥口径：从第一把起用；只有鉴权失败（401/403）才顺延
     下一把，网络/接口异常不换钥硬试。顺路记 10-B 钥状态：命中的记
     ok、被拒的记 rejected（被顺延跳过的那把如实记被拒），零新增请求 */
  /* v2.5.2：验证回音——HTTP 状态＋站方原话（connErrMsg 口径截断），
     供「验证未通过」的结果行拼出站方实话，用户截图就能看出原因；
     无状态＝网络不通 */
  function modelsEchoOf(res) {
    if (!res || !res.status) return '网络不通';
    var m = connErrMsg(res.text);
    return 'HTTP ' + res.status + (m ? ' · ' + m : '');
  }
  /* v2.5.2 被拒硬信号（主 Agent 裁定）：keyMeta 判「被拒」只认带
     无效钥语义的 401/403——回包 error 的 code/type/message（或顶层
     message）命中 invalid key/token、key/token disabled/revoked
     类语义（含中文令牌禁用/无效）。404/路径错/网络失败/形状不合/
     无语义的裸 401 一律不是钥死证据，只记未验证、不落被拒 */
  function _extractRejectText(res) {
    var t = '';
    var j = parseJsonSafe((res && res.text) || '');
    if (j) {
      var e = (j.error && typeof j.error === 'object') ? j.error : null;
      t = [e && e.code, e && e.type, e && e.message,
           j.code, j.message, j.msg].filter(Boolean).join(' ');
    }
    if (!t) t = String((res && res.text) || '').slice(0, 300);
    return t.toLowerCase();
  }
  function accountBannedSemantics(res) {
    if (!res) return false;
    var stC = Number(res.status || 0);
    if (stC && stC !== 200 && stC !== 400 && stC !== 401 && stC !== 403) return false;
    var t = _extractRejectText(res);
    /* Exclude combined login error phrases like "Username or password is incorrect, or user has been banned" */
    if (/username or password|password is incorrect|invalid credentials|wrong password|用户名或密码|账号或密码|密码错误|密码不正确/.test(t)) return false;
    return /用户.{0,4}(已|被)?(封禁|禁用|拉黑|冻结|注销|停用)|账号.{0,4}(已|被)?(封禁|禁用|冻结|注销|停用)|账户.{0,4}(已|被)?(封禁|禁用|冻结|停用)|封禁理由|user[_ ]?(is[_ ]?|has[_ ]?been[_ ]?)?(banned|disabled|suspended|blocked)|account[_ ]?(is[_ ]?|has[_ ]?been[_ ]?)?(banned|disabled|suspended|blocked)/.test(t);
  }
  function extractBanReason(resOrText) {
    var raw = '';
    if (typeof resOrText === 'string') {
      raw = resOrText;
    } else if (resOrText && typeof resOrText === 'object') {
      var j = parseJsonSafe(resOrText.text || '');
      if (j) {
        var e = (j.error && typeof j.error === 'object') ? j.error : null;
        raw = String((e && e.message) || j.ban_reason || j.banReason || j.message || j.msg || '');
      }
      if (!raw) raw = String(resOrText.text || '').slice(0, 240);
    }
    raw = String(raw || '').replace(/\s+/g, ' ').trim();
    var m = raw.match(/(?:封禁理由|封禁原因|禁用原因|原因|reason)\s*[:：]\s*([^\n。!！；;]{2,80})/i);
    if (m && m[1]) return m[1].trim();
    raw = raw.replace(/^不通\s*·\s*账号已被封禁\s*[:：·]?\s*/, '').trim();
    return raw.slice(0, 90);
  }
  function keyRejectSemantics(res) {
    if (!res || (res.status !== 401 && res.status !== 403)) return false;
    var t = _extractRejectText(res);
    return /invalid[_ ]?(api[_ ]?)?key|invalid[_ ]?token|incorrect[_ ]?api[_ ]?key|unauthorized[_ ]?token|api[_ ]?key[_ ]?(is[_ ]?)?(disabled|revoked|invalid|expired)|token[_ ]?(is[_ ]?)?(disabled|revoked|invalid|expired|not[_ ]?found)|api_key_(disabled|revoked|invalid)|无效的?(api)?(令牌|密钥|token|key)|非法的?(令牌|密钥)|令牌.{0,8}(被?禁用|无效|已?失效|已?过期|不存在|已?撤销|已?删除)|密钥.{0,6}(无效|被?禁用|已?失效|已?过期|不存在)/.test(t);
  }
  async function fetchModels(st, cred, probe) {
    var base = effApiBase(st);
    var keys = callKeysOf(cred, st);
    if (!keys.length) return null;
    var meta = keyMetaOf(cred);
    var metaDirty = false;
    function flushMeta() {
      if (metaDirty) {
        var fresh = getCred(st) || {};
        var freshKeys = keysOf(fresh);
        var freshMeta = keyMetaOf(fresh);
        for (var mi = 0; mi < keys.length; mi++) {
          if (!meta[mi]) continue;
          var fi = freshKeys.indexOf(keys[mi]);
          if (fi >= 0) freshMeta[fi] = meta[mi];
        }
        fresh.keyMeta = freshMeta;
        setCred(st, fresh);
        metaDirty = false;
      }
    }
    var uaCands = [];
    if (st.probeUa) uaCands.push(st.probeUa);
    if (typeof UA_POOL !== 'undefined' && Array.isArray(UA_POOL)) {
      for (var ui = 0; ui < UA_POOL.length; ui++) {
        if (uaCands.indexOf(UA_POOL[ui]) < 0) uaCands.push(UA_POOL[ui]);
      }
    }
    var mergedIds = [], mergedSeen = {};
    var maxKeyTries = Math.min(keys.length, 4);
    for (var ki = 0; ki < maxKeyTries; ki++) {
      var mUid = (stationFamily(st) === 'newapi') ? (cred.userId || cred.webUserId || '') : '';
      var customUaM = stationCustomUserAgent(st);
      var initUa = customUaM || st.probeUa || 'OpenAI/JS 4.77.0';
      var _noKeyM = isNoKeySentinel(keys[ki]);
      var mHeaders = Object.assign(
        _noKeyM ? { 'Accept': 'application/json' } : { 'Authorization': 'Bearer ' + keys[ki], 'Accept': 'application/json' },
        buildClientIdentityHeaders(initUa, initUa.indexOf('claude-cli') === 0 ? 'messages' : 'chat', { uid: mUid, veloera: !!st.veloera, stId: st && st.id })
      );
      var res = await keyFetch(st, base + '/models', { headers: mHeaders, timeoutMs: 10000 });
      if (_noKeyM && (!res || !res.ok)) {
        var rTags = await keyFetch(st, siteOrigin(st) + '/api/tags', { headers: { 'Accept': 'application/json' }, timeoutMs: 8000 });
        if (rTags && rTags.ok && rTags.text) res = rTags;
      }
      if (isDnsError(res)) {
        if (probe) probe.echo = '域名无法解析';
        flushMeta();
        return null;
      }
      if (!customUaM && res && (connClientBlocked(res.text) || connIdentityBlocked(res.status, res.text) || ((res.status === 401 || res.status === 403) && !keyRejectSemantics(res)))) {
        for (var uai = 0; uai < uaCands.length; uai++) {
          var candUa = uaCands[uai];
          if (candUa === mHeaders['User-Agent']) continue;
          var uh = Object.assign(
            { 'Authorization': 'Bearer ' + keys[ki], 'Accept': 'application/json' },
            buildClientIdentityHeaders(candUa, candUa.indexOf('claude-cli') === 0 ? 'messages' : 'chat', { uid: mUid, veloera: !!st.veloera })
          );
          var rUa = await keyFetch(st, base + '/models', { headers: uh, timeoutMs: 10000 });
          if (isDnsError(rUa)) break;
          if (rUa && rUa.status) res = rUa;
          if (res.ok) {
            persistLearnedHeader(st, '', '', candUa, {});
            break;
          }
          if (!connClientBlocked(res.text) && !connIdentityBlocked(res.status, res.text) && res.status !== 403) break;
        }
      }
      if (res && (res.status === 401 || res.status === 403) && !keyRejectSemantics(res)) {
        var xh = Object.assign({}, mHeaders, { 'x-api-key': keys[ki], 'anthropic-version': '2023-06-01' });
        var rXk = await keyFetch(st, base + '/models', { headers: xh, timeoutMs: 10000 });
        if (rXk && rXk.ok) res = rXk;
      }
      if (res && res.ok) {
        var rCat = null;
        if (window.MuseBridge && typeof MuseBridge.rustParseModelsCatalog === 'function') {
          try { rCat = parseJsonSafe(MuseBridge.rustParseModelsCatalog(res.text || '')); } catch (eRCat) {}
        }
        var j = (rCat && rCat.hasStruct) ? { success: true } : parseJsonSafe(res.text);
        if (j && j.success !== false) {
          var ids = (rCat && Array.isArray(rCat.models) && rCat.hasStruct) ? rCat.models : extractModelIdsFromJson(j);
          var hasModelStruct = (rCat && rCat.hasStruct) || Array.isArray(j) || Array.isArray(j.data) || Array.isArray(j.models) || ids.length > 0;
          if (hasModelStruct) {
            if (probe && res.truncated) probe.truncated = true;
            var nm = { state: 'ok', at: Date.now(),
                       grade: (meta[ki] && meta[ki].grade === 'callable') ? 'callable' : 'existent' };
            if (meta[ki] && meta[ki].app) nm.app = meta[ki].app;
            if (res.viaWeb) nm.via = 'models+web';
            meta[ki] = nm;
            metaDirty = true;
            if (ids.length) {
              for (var idi = 0; idi < ids.length; idi++) {
                var mid = String(ids[idi] || '').trim().replace(/^models\//i, '');
                if (mid && !mergedSeen[mid]) { mergedSeen[mid] = true; mergedIds.push(mid); }
              }
              if (maxKeyTries === 1) { flushMeta(); return mergedIds; }
              continue;
            }
            if (probe && !probe.echo) probe.echo = '密钥模型列表为空';
            continue;
          }
        }
        if (probe) probe.echo = '非标准模型格式';
        continue;
      }
      if (res && (res.status === 401 || res.status === 403)) {
        if (keyRejectSemantics(res) && !(meta[ki] && meta[ki].state === 'ok')) {
          var rejMeta = { state: 'rejected', at: Date.now() };
          if (meta[ki] && meta[ki].app) rejMeta.app = meta[ki].app;
          meta[ki] = rejMeta;
          metaDirty = true;
        }
        if (probe) probe.echo = modelsEchoOf(res);
        continue;
      }
      if (probe) probe.echo = modelsEchoOf(res);
      if (mergedIds.length) { flushMeta(); return mergedIds; }
      flushMeta();
      return null;
    }
    flushMeta();
    return mergedIds.length ? mergedIds : null;
  }


  /* ================= v3.9.31 全站模型拉取引擎 ================= */
  var modelsPulling = {};
  var modelsBatch = { running: false, per: {} };
  var MODEL_MAP_META_KEYS = {
    items: 1, models: 1, data: 1, list: 1, total: 1, count: 1, page: 1, page_size: 1, limit: 1, offset: 1,
    cursor: 1, next_cursor: 1, prev_cursor: 1, has_more: 1,
    success: 1, ok: 1, code: 1, message: 1, msg: 1, error: 1, error_code: 1, err_code: 1, errno: 1, ret: 1,
    group_ratio: 1, usable_group: 1, auto_groups: 1, auto_group: 1, default_group: 1, user_group: 1, group_name: 1,
    vendors: 1, supported_endpoint: 1, quota_per_unit: 1, usd_exchange_rate: 1, status: 1, timestamp: 1,
    pool_id: 1, pool_name: 1, pool: 1, pools: 1, channel_id: 1, channel: 1, channels: 1, provider: 1, providers: 1,
    owner: 1, object: 1, created: 1, created_at: 1, updated_at: 1, expires_at: 1, permission: 1, group: 1, groups: 1,
    enabled: 1, disabled: 1, available: 1, ratio: 1, model_ratio: 1, completion_ratio: 1, pricing: 1, price: 1,
    type: 1, currency: 1, version: 1, meta: 1, metadata: 1, config: 1, settings: 1, info: 1, stats: 1, summary: 1,
    result: 1, results: 1, response: 1, flag: 1, flags: 1, debug: 1, trace_id: 1, request_id: 1, req_id: 1,
    id: 1, uid: 1, user_id: 1, token: 1, tokens: 1, key: 1, keys: 1, quota: 1, balance: 1, used: 1, remaining: 1
  };
  function extractUserGroupFromCred(cred) {
    if (!cred || !cred.webUserRaw) return '';
    try {
      var u = typeof cred.webUserRaw === 'string' ? JSON.parse(cred.webUserRaw) : cred.webUserRaw;
      if (u && typeof u.group === 'string' && u.group.trim()) return u.group.trim();
      if (u && u.data && typeof u.data.group === 'string' && u.data.group.trim()) return u.data.group.trim();
    } catch (eUg) {}
    return '';
  }
  function extractModelIdsFromJson(j, opts) {
    if (!j) return [];
    opts = opts || {};
    var seen = {}, out = [];
    var allowedGroups = {};
    var hasGroupConstraint = false;
    function collectUG(ug) {
      if (!ug) return;
      if (Array.isArray(ug)) {
        for (var i = 0; i < ug.length; i++) {
          var s = String(ug[i] || '').trim();
          if (s) { allowedGroups[s] = true; hasGroupConstraint = true; }
        }
      } else if (typeof ug === 'object') {
        Object.keys(ug).forEach(function (k) {
          var kt = String(k || '').trim();
          if (kt) { allowedGroups[kt] = true; hasGroupConstraint = true; }
        });
      }
    }
    if (j && typeof j === 'object') {
      collectUG(j.usable_group);
      if (j.data && typeof j.data === 'object' && !Array.isArray(j.data)) collectUG(j.data.usable_group);
    }
    if (opts.userGroup && String(opts.userGroup).trim()) {
      allowedGroups = {};
      allowedGroups[String(opts.userGroup).trim()] = true;
      hasGroupConstraint = true;
    } else if (opts.publicDefaultOnly && hasGroupConstraint && allowedGroups['default'] && Object.keys(allowedGroups).length > 1) {
      allowedGroups = { 'default': true };
    }
    function isAllowedByGroups(obj) {
      if (!obj || typeof obj !== 'object') return true;
      if (obj.available === false || obj.enabled === false) return false;
      var eg = Array.isArray(obj.enable_groups) ? obj.enable_groups : (Array.isArray(obj.groups) ? obj.groups : null);
      if (eg) {
        if (!eg.length) return false;
        if (hasGroupConstraint) {
          var matched = false;
          for (var gi = 0; gi < eg.length; gi++) {
            var gn = String(eg[gi] || '').trim();
            if (gn && allowedGroups[gn]) { matched = true; break; }
          }
          if (!matched) return false;
        }
      }
      return true;
    }
    function addOne(v) {
      if (typeof v !== 'string') return;
      var s = v.trim().replace(/^models\//i, '');
      if (!s || s.length > 140 || /\s{2,}|<html/i.test(s)) return;
      var low = s.toLowerCase();
      if (/^(true|false|null|undefined|ok|success|error|\d+)$/i.test(s)) return;
      if (MODEL_MAP_META_KEYS[low]) return;
      if (!seen[s]) { seen[s] = true; out.push(s); }
    }
    function walkArr(arr) {
      if (!Array.isArray(arr)) return;
      for (var i = 0; i < arr.length; i++) {
        var it = arr[i];
        if (typeof it === 'string') addOne(it);
        else if (it && typeof it === 'object') {
          if (!isAllowedByGroups(it)) continue;
          addOne(it.id || it.model_name || it.model || it.name);
        }
      }
    }
    function walkMapObj(obj) {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
      var ks = Object.keys(obj);
      for (var i = 0; i < ks.length; i++) {
        var k = ks[i];
        if (MODEL_MAP_META_KEYS[k.toLowerCase()]) continue;
        var v = obj[k];
        if (Array.isArray(v)) {
          walkArr(v);
        } else if (v && typeof v === 'object') {
          if (!isAllowedByGroups(v)) continue;
          if (Array.isArray(v.models)) walkArr(v.models);
          else if (typeof v.model_name === 'string') addOne(v.model_name);
          else if (typeof v.id === 'string' && v.id.length <= 120) addOne(v.id);
          else if (k.length >= 2 && k.length <= 120 && /[a-zA-Z]/.test(k) && !/\s/.test(k)) {
            addOne(k);
          }
        } else if ((typeof v === 'number' || typeof v === 'boolean') && k.length >= 2 && k.length <= 120 && /[a-zA-Z]/.test(k) && !/\s/.test(k) && /[-/.0-9]/.test(k)) {
          addOne(k);
        }
      }
    }
    if (Array.isArray(j)) {
      walkArr(j);
    } else if (typeof j === 'object') {
      if (Array.isArray(j.data)) walkArr(j.data);
      else if (j.data && typeof j.data === 'object') {
        if (Array.isArray(j.data.items)) walkArr(j.data.items);
        if (Array.isArray(j.data.models)) walkArr(j.data.models);
        if (Array.isArray(j.data.data)) walkArr(j.data.data);
        if (Array.isArray(j.data.list)) walkArr(j.data.list);
        if (j.data.models && typeof j.data.models === 'object' && !Array.isArray(j.data.models)) walkMapObj(j.data.models);
        if (!out.length) walkMapObj(j.data);
      }
      if (Array.isArray(j.models)) walkArr(j.models);
      else if (j.models && typeof j.models === 'object') walkMapObj(j.models);
      if (j.available_model && typeof j.available_model === 'object') walkMapObj(j.available_model);
    }
    return out;
  }
  function modelDisplayRank(m, st, vMap) {
    var s = String(m || '');
    var low = s.toLowerCase();
    var isSel = !!(st && st.testModel === s);
    if (isSel) return { tier: 0, ms: 0 };
    var vr = vMap ? vMap[s] : null;
    if (vr && vr.ok === true) return { tier: 1, ms: Number(vr.ms) || 99999 };
    if (vr && vr.ok === false && !vr.skipped) return { tier: 5, ms: 99999 };
    if (/^(?:gpt-3\.5|text-davinci|text-curie|text-babbage|text-ada|davinci|babbage|curie|ada|whisper|tts-|dall-e-2|text-embedding|text-moderation|omni-moderation)/i.test(low) || /embedding|rerank|moderation|transcribe/i.test(low)) {
      return { tier: 4, ms: 99999 };
    }
    if (/(?:claude-(?:opus|sonnet|haiku)?-?(?:4|3[.\-_][57])|claude-(?:4|3\.7|3\.5)|gpt-(?:5|4\.1|4o)|^o[134](?:-|$)|codex|gemini-(?:3|2\.5|2\.0)|deepseek-(?:r1|v3|chat|reasoner)|qwen[-_]?3|qwen2\.5|qwq|grok[-_]?(?:3|4)|kimi|glm[-_]?4|doubao|minimax|sora|veo|flux)/i.test(low)) {
      return { tier: 2, ms: 99999 };
    }
    return { tier: 3, ms: 99999 };
  }
  function sortModelsForDisplayAndProbe(models, st, acct) {
    if (!Array.isArray(models) || models.length <= 1) return Array.isArray(models) ? models.slice() : [];
    var ak = st ? acctKeyOf(st, acct || activeAcctOf(st)) : '';
    var vMap = (st && st._modelVerifyMap && ak && st._modelVerifyMap[ak]) || null;
    var wrapped = models.map(function (m, idx) {
      var rk = modelDisplayRank(m, st, vMap);
      return { m: m, idx: idx, tier: rk.tier, ms: rk.ms };
    });
    wrapped.sort(function (a, b) {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.tier === 1 && a.ms !== b.ms) return a.ms - b.ms;
      return a.idx - b.idx;
    });
    return wrapped.map(function (w) { return w.m; });
  }
  function fmtModelFailEcho(echo, hasKey, hasSess) {
    var e = String(echo || '').trim();
    if (!e) return (hasKey || hasSess) ? '目录为空或接口不兼容' : '需填密钥或登录';
    if (/timeout|超时/i.test(e)) return '请求超时 · 点重试';
    if (/网络不通|network/i.test(e)) return '网络不通 · 点重试';
    if (/403|503/.test(e)) return '受盾拦截(' + (e.match(/403|503/)[0]) + ') · 点重试';
    if (/401/.test(e)) return hasSess ? '登录态已过期 · 需重登' : '需填密钥或登录';
    if (/404/.test(e)) return (hasKey || hasSess) ? '未开放模型接口' : '需填密钥或登录';
    return e.length > 22 ? (e.slice(0, 22) + '…') : e;
  }
  async function fetchModelsSmart(st, cred) {
    cred = cred || getCred(st) || {};
    var probe = {};
    var hasKey = callKeysOf(cred, st).length > 0;
    if (hasKey) {
      var byKey = await fetchModels(st, cred, probe);
      if (byKey && byKey.length) return { ok: true, models: byKey, source: 'key', complete: !probe.truncated, echo: '' };
      /* 源保护：已有密钥授权目录时，/v1/models 临时失败绝不回退全站公开表覆盖原目录 */
      if (st && st.modelsSource === 'key' && Array.isArray(st.models) && st.models.length) {
        return { ok: false, keptKeyCatalog: true, models: null, source: 'key', echo: '密钥接口暂不可达 · 已保留原授权目录' };
      }
    }
    var org = siteOrigin(st);
    var apiOrg = originOf(st.apiHost || st.siteUrl || '');
    var base = effApiBase(st);
    var baseOrg = originOf(base);
    var fam = stationFamily(st);
    var hasSess = !!(cred.sessionOk || cred.webToken || cred.webAccessToken || (cred.token && cred.userId));
    var userGroup = extractUserGroupFromCred(cred);
    var candList = [];
    var sessDeadEarly = false;
    if (hasSess) {
      var sFetcher = stationFetcher(st);
      if (fam !== 'sub2' && fam !== 'voapi' && (cred.sessionOk || cred.webAccessToken) && !cred.webNoRefresh) {
        try {
          if ((await refreshNewApiSession(st, cred, org, sFetcher)) === 'unauthorized') sessDeadEarly = true;
        } catch (eR) {}
        cred = getCred(st) || cred;
        if (!userGroup) userGroup = extractUserGroupFromCred(cred);
      }
      var sh = {};
      if (cred.webToken) sh['Authorization'] = 'Bearer ' + cred.webToken;
      else if (cred.webAccessToken) sh['Authorization'] = 'Bearer ' + cred.webAccessToken;
      else if (cred.token) sh['Authorization'] = cred.token;
      var uid = cred.userId || cred.webUserId;
      if (uid && fam === 'newapi') attachNewApiUser(sh, st, uid);
      if (fam === 'sub2') {
        if (apiOrg) candList.push({ url: apiOrg + '/api/v1/models', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
        if (baseOrg && baseOrg !== apiOrg) candList.push({ url: baseOrg + '/api/v1/models', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
        if (org) candList.push({ url: org + '/api/v1/models', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
        if (org) candList.push({ url: org + '/api/pricing', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
        if (org) candList.push({ url: org + '/api/models', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
      } else if (fam === 'voapi') {
        if (org) candList.push({ url: org + '/api/user/models', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
        if (org) candList.push({ url: org + '/api/pricing', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
        if (org) candList.push({ url: org + '/api/models', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
      } else {
        /* 优先级：用户可用模型 -> 可用模型表 -> 分组过滤价格表 -> 系统模板 /api/models（最后兜底） */
        if (org) candList.push({ url: org + '/api/user/models', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
        if (org) candList.push({ url: org + '/api/available_model', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
        if (org) candList.push({ url: org + '/api/pricing', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
        if (org) candList.push({ url: org + '/api/models', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
        if (apiOrg && apiOrg !== org) candList.push({ url: apiOrg + '/api/models', fetcher: sFetcher, headers: sh, src: 'session', timeoutMs: 14000 });
      }
    }
    var pubFetcher = function (u, o) { return keyFetch(st, u, o); };
    if (org) {
      candList.push({ url: org + '/api/available_model', fetcher: pubFetcher, headers: {}, src: 'public', timeoutMs: 11000 });
      candList.push({ url: org + '/api/pricing', fetcher: pubFetcher, headers: {}, src: 'public', timeoutMs: 11000 });
      candList.push({ url: org + '/api/v1/models', fetcher: pubFetcher, headers: {}, src: 'public', timeoutMs: 11000 });
      candList.push({ url: org + '/api/models', fetcher: pubFetcher, headers: {}, src: 'public', timeoutMs: 11000 });
    }
    if (apiOrg && apiOrg !== org) {
      candList.push({ url: apiOrg + '/api/v1/models', fetcher: pubFetcher, headers: {}, src: 'public', timeoutMs: 11000 });
      candList.push({ url: apiOrg + '/api/models', fetcher: pubFetcher, headers: {}, src: 'public', timeoutMs: 11000 });
    }
    if (baseOrg && baseOrg !== org && baseOrg !== apiOrg) {
      candList.push({ url: baseOrg + '/api/v1/models', fetcher: pubFetcher, headers: {}, src: 'public', timeoutMs: 11000 });
      candList.push({ url: baseOrg + '/api/pricing', fetcher: pubFetcher, headers: {}, src: 'public', timeoutMs: 11000 });
    }
    if (base) {
      candList.push({ url: base + '/models', fetcher: pubFetcher, headers: {}, src: 'public', timeoutMs: 11000 });
    }
    var seenUrl = {};
    var lastEcho = probe.echo || '';
    var sessUnauth = sessDeadEarly;
    for (var i = 0; i < candList.length; i++) {
      var item = candList[i];
      if (item.src === 'session' && sessUnauth) continue;
      var uk = item.src + '|' + item.url;
      if (!item.url || seenUrl[uk]) continue;
      seenUrl[uk] = true;
      try {
        var r = await item.fetcher(item.url, { headers: item.headers, timeoutMs: item.timeoutMs || 11000 });
        if (r && r.ok && r.text) {
          var j = parseJsonSafe(r.text);
          if (j && j.success === false) continue;
          var ids = extractModelIdsFromJson(j, { userGroup: userGroup, publicDefaultOnly: item.src === 'public' && !userGroup });
          if (!ids.length && item.src === 'public' && !userGroup) {
            ids = extractModelIdsFromJson(j, {});
          }
          if (ids.length) return { ok: true, models: ids, source: item.src, complete: !r.truncated, echo: '' };
        } else if (r && r.error && /timeout/i.test(r.error)) {
          lastEcho = 'timeout';
        } else if (r && r.status) {
          if (item.src === 'session' && (r.status === 401 || r.status === 403) && !wafShielded(r)) {
            sessUnauth = true;
          }
          if (!lastEcho || r.status === 401 || r.status === 403 || r.status === 503) {
            lastEcho = 'HTTP ' + r.status;
          }
        }
      } catch (e) {}
    }
    return { ok: false, models: null, source: '', echo: fmtModelFailEcho(lastEcho, hasKey, hasSess) };
  }
  function applyStationModelsCatalog(st, newModels, opts) {
    opts = opts || {}; var out = { updated: false, removedTestModel: null, pendingVerify: false }; if (!st) return out;
    if (!Array.isArray(newModels) || !newModels.length) { if (st.testModel && opts.failed) { st.testModelPendingVerify = true; out.pendingVerify = true; } return out; }
    /* v4.0.73：手动删除的模型进账号黑名单，拉取目录不再加回来 */
    if (Array.isArray(st.deletedModels) && st.deletedModels.length) {
      var delSet = {};
      st.deletedModels.forEach(function (x) { delSet[x] = true; });
      newModels = newModels.filter(function (m) { return !delSet[m]; });
    }
    st.models = newModels;
    if (opts.source) st.modelsSource = opts.source;
    out.updated = true;
    /* v4.0.83 目录更新即清已不存在/非参与类型的旧测通记录（runner 的父站一并清） */
    try { pruneStaleModelRecords({ stId: (st._parentSt || st).id, persist: false, catalogOverride: { stId: (st._parentSt || st).id, acctId: st._acctId || st.activeAcctId || 'default', models: newModels } }); } catch (ePr3) {}
    if (opts.complete !== false) {
      st.testModelPendingVerify = false;
      if (st.testModel && newModels.indexOf(st.testModel) < 0) { out.removedTestModel = st.testModel; st.testModelStale = st.testModel; st.testModel = null; } else if (st.testModel) st.testModelStale = null;
      if (st.lastOkModel && newModels.indexOf(st.lastOkModel) < 0) st.lastOkModel = null;
    } else {
      if (st.testModel && newModels.indexOf(st.testModel) < 0) { st.testModelPendingVerify = true; out.pendingVerify = true; } else if (st.testModel) { st.testModelPendingVerify = false; st.testModelStale = null; }
    }
    if (!st._isRunner) syncActiveToAccount(st); return out;
  }
  async function pullModelsOne(id, opts) {
    opts = opts || {}; var st = byId(id); if (!st || modelsPulling[id]) return null;
    if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, activeAcctOf(st))) {
      if (!opts.silent) tipMsg(st.name + ' 当前账号已停用，不拉取模型');
      return { ok: false, models: null, echo: '账号已停用' };
    }
    modelsPulling[id] = true;
    if (!opts.silent) { syncDetailInPlace(id); tipMsg('正在拉取 ' + st.name + ' 模型列表…'); }
    var res = { ok: false, models: null, source: '', echo: '' }, catRes = { removedTestModel: null, pendingVerify: false };
    try {
      res = await fetchModelsSmart(st, getCred(st) || {});
      if (byId(id)) {
        if (res.ok && res.models && res.models.length) { catRes = applyStationModelsCatalog(st, res.models, { complete: res.complete !== false, source: res.source }); saveStations(); }
        else { catRes = applyStationModelsCatalog(st, null, { failed: true }); if (catRes.pendingVerify) saveStations(); }
      }
    } finally { delete modelsPulling[id]; }
    if (!byId(id)) return res; syncStationBgUi(id);
    if (document.getElementById('modelOverlay') && document.getElementById('modelOverlay').classList.contains('open') && modelsId === id) renderModelItems();
    if (res.ok && res.models && res.models.length) tipMsg(st.name + ' · 已拉取 ' + res.models.length + ' 个模型（' + (res.source === 'key' ? '密钥' : (res.source === 'session' ? '登录态' : '公开目录')) + '）' + (catRes.removedTestModel ? (' · 已移除下线自选模型 ' + catRes.removedTestModel) : ''));
    else if (!opts.silent) tipMsg(st.name + ' · ' + (res.echo || '暂未拉取到模型'));
    return res;
  }
  async function refreshCurrentModels() {
    if (!modelsId) return;
    var btn = document.getElementById('moRefreshBtn');
    if (btn) { btn.disabled = true; btn.textContent = '拉取中…'; }
    try { await pullModelsOne(modelsId, { silent: false }); }
    finally {
      if (btn) { btn.disabled = false; btn.textContent = '重拉'; }
    }
  }
  async function retryModelsBatchOne(id) {
    if (modelsBatch.running) return;
    var st = byId(id);
    if (!st) return;
    var actM = activeAcctOf(st);
    if (typeof isAcctBanned === 'function' && isAcctBanned(st, actM)) {
      modelsBatch.per[st.id] = { phase: 'done', ok: false, count: 0, text: '已封禁 · 跳过' };
      renderModelsBatchList();
      tipMsg(acctDisplayName(st, actM) + ' · 该账号已被封禁，不拉取模型');
      return;
    }
    if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, actM)) {
      modelsBatch.per[st.id] = { phase: 'done', ok: false, count: 0, text: '已停用 · 跳过' };
      renderModelsBatchList();
      tipMsg(acctDisplayName(st, actM) + ' · 该账号已停用，请先启用后再拉取模型');
      return;
    }
    modelsBatch.per[st.id] = { phase: 'doing' };
    renderModelsBatchList();
    var r;
    try { r = await fetchModelsSmart(st, getCred(st) || {}); }
    catch (e) { r = { ok: false, models: null, source: '', echo: '网络异常' }; }
    if (r.ok && r.models && r.models.length && byId(st.id)) {
      var catR = applyStationModelsCatalog(st, r.models, { complete: r.complete !== false, source: r.source }); saveStations();
      var srcTx = r.source === 'key' ? '密钥' : (r.source === 'session' ? '登录态' : '公开');
      modelsBatch.per[st.id] = { phase: 'done', ok: true, count: r.models.length, text: r.models.length + ' 个（' + srcTx + '）' + (catR.removedTestModel ? ' · 已清失效自选' : '') };
      tipMsg(st.name + ' · 拉取成功（' + r.models.length + ' 个）' + (catR.removedTestModel ? (' · 已移除下线自选模型 ' + catR.removedTestModel) : ''));
    } else {
      if (byId(st.id)) { var catF = applyStationModelsCatalog(st, null, { failed: true }); if (catF.pendingVerify) saveStations(); }
      modelsBatch.per[st.id] = { phase: 'done', ok: false, count: 0, text: '未拉到 · ' + (r.echo || '需填密钥或登录') };
      tipMsg(st.name + ' · ' + (r.echo || '仍未拉到'));
    }
    syncStationBgUi(st.id);
    renderModelsBatchList();
  }
  function renderModelsBatchList() {
    var el = document.getElementById('mbList');
    if (!el) return;
    var sig = stations.map(function (st) { return st.id + ':' + st.name; }).join('|');
    if (el.getAttribute('data-ids') !== sig) {
      el.innerHTML = stations.map(function (st) {
        return '<div class="ck-row" data-stid="' + esc(st.id) + '">' + ckRowShell(st.name) + '</div>';
      }).join('');
      el.setAttribute('data-ids', sig);
    }
    var doneN = 0, okStN = 0, totalM = 0;
    var doingName = '';
    stations.forEach(function (st) {
      var row = el.querySelector('.ck-row[data-stid="' + String(st.id).replace(/[^A-Za-z0-9_-]/g, '') + '"]');
      if (!row) return;
      var e = modelsBatch.per[st.id];
      var right;
      if (!e) {
        right = '<span class="ck-st">等待中</span>';
      } else if (e.phase === 'doing') {
        if (!doingName) doingName = st.name;
        right = '<span class="ck-st warn"><i class="mini-spin"></i>拉取中…</span>';
      } else {
        doneN++;
        if (e.ok) {
          okStN++;
          totalM += e.count || 0;
          right = '<span class="ck-st ok">' + esc(e.text) + '</span>' +
            '<button type="button" class="ck-act" onclick="openModels(\'' + escJs(st.id) + '\')">查看</button>';
        } else {
          right = '<span class="ck-st warn" title="' + esc(e.text) + '">' + esc(e.text) + '</span>' +
            (modelsBatch.running ? '' : ('<button type="button" class="ck-act" onclick="retryModelsBatchOne(\'' + escJs(st.id) + '\')">重试</button>'));
        }
      }
      ckSetRight(row, right);
    });
    var totalN = stations.length;
    var sub = document.getElementById('mbSub');
    if (sub) sub.textContent = modelsBatch.running ? ('已拉取 ' + doneN + ' / ' + totalN) : ('成功 ' + okStN + '/' + totalN + ' 家 · 共 ' + totalM + ' 个模型');
    var ratio = totalN ? (doneN / totalN) : 0;
    var pp = document.getElementById('mbProgPct');
    var pl = document.getElementById('mbProgLabel');
    var pf = document.getElementById('mbProgFill');
    if (pp) pp.textContent = Math.round(ratio * 100) + '%';
    if (pl) pl.textContent = modelsBatch.running
      ? (doingName ? ('正在拉取：' + doingName + '（' + doneN + '/' + totalN + '）') : ('已处理 ' + doneN + ' / ' + totalN))
      : ('全部完成 · 成功 ' + okStN + '/' + totalN + ' 家 · 共 ' + totalM + ' 个模型');
    if (pf) {
      var _mbTf = 'scaleX(' + (modelsBatch.running ? Math.max(0.06, ratio) : ratio) + ')';
      var _mbChg = pf.style.transform !== _mbTf;
      if (_mbChg) pf.style.transform = _mbTf;
      pf.classList.toggle('active', !!modelsBatch.running);
      pf.classList.toggle('done', !modelsBatch.running && ratio >= 1);
      if (_mbChg) pulseBarTrack(pf);
    }
    var msb = document.getElementById('mbFootStopBtn');
    var mrb = document.getElementById('mbFootReBtn');
    if (msb) msb.style.display = modelsBatch.running ? '' : 'none';
    if (mrb) mrb.style.display = modelsBatch.running ? 'none' : '';
  }
  function openModelsBatchOverlay() {
    layerPush('modelsBatch');
    renderModelsBatchList();
    var ov = document.getElementById('modelsBatchOverlay');
    ov.classList.add('open');
    staggerModalRows(ov, '.ck-row');
  }
  function closeModelsBatchOverlay() {
    document.getElementById('modelsBatchOverlay').classList.remove('open');
    layerPop('modelsBatch');
  }
  function stopModelsBatch() {
    if (!modelsBatch.running) return;
    modelsBatch.stop = true;
    if (modelsBatch.abort) modelsBatch.abort.stop();
    cancelNativeActiveOps({ webAct: false, http: true, exclude: 'models' });
    stations.forEach(function (st) {
      var e = modelsBatch.per[st.id];
      if (!e || e.phase === 'doing') {
        modelsBatch.per[st.id] = { phase: 'done', ok: false, count: 0, text: '已停止' };
      }
    });
    renderModelsBatchList();
    tipMsg('已停止拉取模型');
  }
  async function fetchAllModels() {
    if (modelsBatch.running) { openModelsBatchOverlay(); return; }
    if (isAnyModalOpen()) return;
    if (refreshing) { tipMsg('正在刷新中 · 稍等再拉取模型'); return; }
    if (ckBatch.running) { tipMsg('正在签到中 · 稍等再拉取模型'); return; }
    if (connBatch.running) { tipMsg('正在批量检测连通 · 稍等再拉取模型'); return; }
    if (keyBatch.running) { tipMsg('正在获取密钥 · 稍等再拉取模型'); return; }
    if (reloginBatch.running) { tipMsg('正在重登恢复中 · 稍等再拉取模型'); return; }
    if (anyCkSingleRunning() || anyRefreshOneRunning()) { tipMsg('单站任务进行中 · 稍等再拉取模型'); return; }
    if (!stations.length) { tipMsg('暂无站点'); return; }
    var ctl = makeBatchAbort();
    modelsBatch = { running: true, stop: false, abort: ctl, per: {} };
    openModelsBatchOverlay();
    var okStN = 0, totalM = 0;
    var list = stations.slice();
    var idx = 0;
    async function mbWorker() {
      while (idx < list.length && !ctl.stopped) {
        var st = list[idx++];
        if (!byId(st.id)) continue;
        if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, activeAcctOf(st))) {
          modelsBatch.per[st.id] = { phase: 'done', ok: false, count: 0, text: '已停用 · 跳过' };
          renderModelsBatchList();
          continue;
        }
        modelsBatch.per[st.id] = { phase: 'doing' };
        renderModelsBatchList();
        var r;
        try { r = await ctl.race(fetchModelsSmart(st, getCred(st) || {})); }
        catch (e) { r = { ok: false, models: null, source: '', echo: '网络异常' }; }
        if (r === BATCH_ABORTED || ctl.stopped) {
          modelsBatch.per[st.id] = { phase: 'done', ok: false, count: 0, text: '已停止' };
          renderModelsBatchList();
          break;
        }
        if (r.ok && r.models && r.models.length && byId(st.id)) {
          var catB = applyStationModelsCatalog(st, r.models, { complete: r.complete !== false, source: r.source }); okStN++; totalM += r.models.length;
          var srcTx = r.source === 'key' ? '密钥' : (r.source === 'session' ? '登录态' : '公开');
          modelsBatch.per[st.id] = { phase: 'done', ok: true, count: r.models.length, text: r.models.length + ' 个（' + srcTx + '）' + (catB.removedTestModel ? ' · 已清失效自选' : '') };
        } else {
          if (byId(st.id)) applyStationModelsCatalog(st, null, { failed: true });
          modelsBatch.per[st.id] = { phase: 'done', ok: false, count: 0, text: (r && r.keptKeyCatalog) ? r.echo : ('未拉到 · ' + (r.echo || '需填密钥或登录')) };
        }
        /* 多账号站顺带更新非停用子号的模型目录 */
        var subAccts = ensureAccounts(st).filter(function (sa) {
          return sa && sa.id !== st.activeAcctId && !(typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, sa));
        });
        for (var sai = 0; sai < subAccts.length && !ctl.stopped && byId(st.id); sai++) {
          var vstSub = makeAcctRunner(st, subAccts[sai]);
          try {
            var rSub = await ctl.race(fetchModelsSmart(vstSub, getCred(vstSub) || {}));
            if (rSub && rSub !== BATCH_ABORTED && rSub.ok && rSub.models && rSub.models.length) {
              applyStationModelsCatalog(vstSub, rSub.models, { complete: rSub.complete !== false, source: rSub.source });
              commitAcctRunner(vstSub, { onlyFields: ['models', 'modelsSource', 'testModel', 'testModelStale', 'testModelPendingVerify'], noSave: true });
            }
          } catch (eSubM) {}
        }
        renderModelsBatchList();
      }
    }
    try {
      var ws = [];
      for (var i = 0; i < Math.min(4, list.length); i++) ws.push(mbWorker());
      await Promise.all(ws);
      saveStations();
    } finally {
      modelsBatch.running = false;
      modelsBatch.abort = null;
      renderAll(null);
      renderModelsBatchList();
    }
    if (ctl.stopped) return;
    tipMsg(okStN
      ? ('拉取模型完成 · ' + okStN + '/' + list.length + ' 家共 ' + totalM + ' 个模型')
      : '未拉取到模型 · 可点单行「重试」或先填密钥/登录');
  }

  /* ---------- v2.5.0 凭登录态自动获取密钥 ----------
     查证（2026-12-06，GitHub 源码原文，详见 autofetch-keys-research.md）：
     · New API（QuantumNous/new-api @6e40d9a）：GET /api/token/ 列表回包
       里的 key 是掩码（controller/token.go 的 buildMaskedTokenResponse
       把 Key 换成 GetMaskedKey()；model/token.go 的 MaskTokenKey：
       前 4 + ********** + 后 4，必含 *）；完整值走
       POST /api/token/batch/keys {ids:[…]} → data.keys{"<id>":全钥}
       （老版本没有批量接口时逐把 POST /api/token/:id/key → data.key），
       且全钥是库里裸值、不带 sk- 前缀（GenerateKey 生成裸串，中继鉴权
       GetTokenByKey 会 TrimPrefix 掉 sk-，前端展示恒带 sk-）；
       POST /api/token/ 创建只回 {success:true}——无钥无 id，须回列表
       按名找刚建的那把再取全钥。
     · Sub2API（Wei-Shaw/sub2api @1e69e6b）：GET /api/v1/keys 列表与
       POST /api/v1/keys 创建的回包都带完整 key（handler/dto 的
       APIKey.Key 由 mappers 原样透传 service 值，全程无掩码），
       生成钥自带 sk- 前缀（service GenerateKey）。
     两边统一按回包实测分流：key 含 * = 掩码，绝不入库；New API 的
     掩码再走全钥接口拿真值，都拿不到就如实报「只有掩码」。
     通道与读数同路：stationFetcher（探针/原生会话/网页内兜底），
     不新增任何网络面；拿到的钥只进凭据区（setCred → 原生私有存储），
     绝不进站单 JSON、不进日志。 */
  function isFullKey(k) {
    return typeof k === 'string' && k.length >= 10 && k.indexOf('*') < 0;
  }
  function normalizeFetchedKey(k, fam) {
    k = String(k || '').trim();
    if (!k) return '';
    if (/^(?:sk|pk|ak|rk|vk|api|key|cr|gr|tr|xr)[-_]/i.test(k)) return k;
    if (fam === 'newapi') return 'sk-' + k;
    return k;
  }
  /* 家族顺序与 fetchSessionAuto 同口径：已判型的直达，未判型的按
     类型提示先试一家，列表端点 404（家族不存在）才换另一家；
     v2.5.1：VoAPI 排在两组之后（判型/取钥都靠登录后探形状） */
  function keyFamilyOrder(st) {
    var hint = st.adapterResolved || (st.type === 'webview' ? 'sub2' : 'newapi');
    if (hint === 'voapi') return ['voapi', 'newapi', 'sub2'];
    return hint === 'sub2' ? ['sub2', 'newapi', 'voapi'] : ['newapi', 'sub2', 'voapi'];
  }
  /* New API 会话头：与 fetchNewApi 会话模式同构——先用刷新 Cookie 换
     Bearer（新一代前端站必需），再带用户 ID 头（AgentRouter 的
     New-API-User 规矩对 /api/* 全组一视同仁，同适用） */
  async function newApiKeyHeaders(st, cred, base, fetcher) {
    var headers = {};
    var uid = cred.userId || cred.webUserId;
    if (uid) { headers['New-Api-User'] = String(uid); if (st.veloera) headers['Veloera-User'] = String(uid); }
    await refreshNewApiSession(st, cred, base, fetcher);
    if (cred.webAccessToken) headers['Authorization'] = 'Bearer ' + cred.webAccessToken;
    return headers;
  }
  /* 单家族拉列表：{kind:'list', items:[{id,key,name}]} /
     {kind:'absent'}（404＝该家族端点不存在）/ {kind:'fail', why} */
  async function listKeysViaSession(st, cred, fam) {
    var fetcher = stationFetcher(st);
    if (fam === 'sub2') {
      var origin = originOf(st.apiHost || st.siteUrl || '');
      var sh = {};
      if (cred.webToken) sh['Authorization'] = 'Bearer ' + cred.webToken;
      /* P1 密钥分页：逐页拉完（上限 10 页/1000 把防死循环），只拉第一页会漏钥、清理自建钥也漏删 */
      var sItems = null;
      for (var spg = 1; spg <= 10; spg++) {
        var sr = await fetcher(origin + '/api/v1/keys?page=' + spg + '&page_size=100', { headers: sh });
        if (sr.status === 404) return { kind: 'absent' };
        if (!sr.ok) return { kind: 'fail', why: 'HTTP ' + (sr.status || '网络错误'), status: sr.status || 0 };
        var sj = null;
        try { sj = JSON.parse(sr.text); } catch (e) {}
        var sd = sj && sj.data;
        var pageItems = Array.isArray(sd) ? sd : (sd && Array.isArray(sd.items) ? sd.items : null);
        if (!pageItems) return { kind: 'fail', why: '接口返回异常' };
        if (!sItems) sItems = [];
        var seenS = {};
        sItems.forEach(function (x) { if (x && x.id != null) seenS[String(x.id)] = true; });
        var addedS = 0;
        pageItems.forEach(function (x) {
          var kS = x && x.id != null ? String(x.id) : '';
          if (kS && seenS[kS]) return;
          if (kS) seenS[kS] = true;
          sItems.push(x); addedS++;
        });
        var totalS = sd && !Array.isArray(sd) ? Number(sd.total != null ? sd.total : sd.count) : NaN;
        if (pageItems.length < 100 || !addedS || (isFinite(totalS) && sItems.length >= totalS)) break;
      }
      if (!sItems) return { kind: 'fail', why: '接口返回异常' };
      return { kind: 'list', items: sItems.map(function (it) {
        return { id: it && it.id, key: (it && typeof it.key === 'string') ? it.key : '',
                 name: (it && typeof it.name === 'string') ? it.name : '' };
      }) };
    }
    if (fam === 'voapi') {
      /* VoAPI v2（家族调研 2026-12-06，AAH 适配源码二手证据）：
         GET /api/keys 只回 tokenMasked 掩码，完整钥靠逐把揭示
         （revealVoapiKeys）。信封 {code,data,msg}：code=2 是 JWT
         过期，按登录失效口径回上层（status 401 触发人话提示） */
      var vo = siteOrigin(st);
      if (!cred.webToken) return { kind: 'absent' };
      var vh = { 'Authorization': 'Bearer ' + cred.webToken };
      var vr = await fetcher(vo + '/api/keys', { headers: vh });
      if (vr.status === 404) return { kind: 'absent' };
      var vj = parseJsonSafe(vr.text);
      if (vr.status === 401 || vr.status === 403 || (vj && vj.code === 2)) {
        return { kind: 'fail', why: 'HTTP 401', status: 401 };
      }
      if (!vr.ok || !vj || vj.code !== 0) return { kind: 'fail', why: '接口返回异常' };
      var vd = vj.data;
      var vItems = Array.isArray(vd) ? vd
        : (vd && Array.isArray(vd.items) ? vd.items
        : (vd && Array.isArray(vd.data) ? vd.data : null));
      if (!vItems) return { kind: 'fail', why: '接口返回异常' };
      return { kind: 'list', items: vItems.map(function (it) {
        var fromMasked = !!(it && typeof it.tokenMasked === 'string');
        var k = '';
        if (it) {
          if (fromMasked) k = it.tokenMasked;
          else if (typeof it.key === 'string') k = it.key;
          else if (typeof it.token === 'string') k = it.token;
        }
        return { id: it && it.id, key: k, masked: fromMasked,
                 name: (it && typeof it.name === 'string') ? it.name : '' };
      }) };
    }
    var base = siteOrigin(st);
    var nh = await newApiKeyHeaders(st, cred, base, fetcher);
    /* P1 密钥分页：New API 同样逐页拉完（上限 10 页） */
    var nItemsAll = null;
    for (var npg = 1; npg <= 10; npg++) {
    var nr = await fetcher(base + '/api/token/?p=' + npg + '&page_size=100', { headers: nh });
    if (nr.status === 404) return { kind: 'absent' };
    if (!nr.ok) return { kind: 'fail', why: 'HTTP ' + (nr.status || '网络错误'), status: nr.status || 0 };
    var nj = null;
    try { nj = JSON.parse(nr.text); } catch (e) {}
    if (!nj || nj.success === false) return { kind: 'fail', why: '接口返回异常' };
    var nd = nj.data;
    /* v2.5.1 令牌列表信封容错（家族调研 2026-12-06）：同血统三形——
       New API 标准 data:{items:[…]}、One API 裸数组 data:[…]、
       OneHub/DoneHub 的 data:{data:[…]}（DataResult）。三家本体
       端点与家族同形，不另建适配器，解析层认全三形即可 */
    var nPageItems = Array.isArray(nd) ? nd
      : (nd && Array.isArray(nd.items) ? nd.items
      : (nd && Array.isArray(nd.data) ? nd.data : null));
    if (!nPageItems) return { kind: 'fail', why: '接口返回异常' };
    if (!nItemsAll) nItemsAll = [];
    var seenN = {};
    nItemsAll.forEach(function (x) { if (x && x.id != null) seenN[String(x.id)] = true; });
    var addedN = 0;
    nPageItems.forEach(function (x) {
      var kN = x && x.id != null ? String(x.id) : '';
      if (kN && seenN[kN]) return;
      if (kN) seenN[kN] = true;
      nItemsAll.push(x); addedN++;
    });
    var totalN = nd && !Array.isArray(nd) ? Number(nd.total != null ? nd.total : nd.count) : NaN;
    if (nPageItems.length < 100 || !addedN || (isFinite(totalN) && nItemsAll.length >= totalN)) break;
    }
    var nItems = nItemsAll;
    if (!nItems) return { kind: 'fail', why: '接口返回异常' };
    return { kind: 'list', items: nItems.map(function (it) {
      return { id: it && it.id, key: (it && typeof it.key === 'string') ? it.key : '',
               name: (it && typeof it.name === 'string') ? it.name : '' };
    }) };
  }
  /* New API 掩码 → 全钥：先批量接口；批量没给到的逐把走单钥接口
     （老版本只有单钥接口）。返回与 items 同序的数组，拿不到的位置
     为 null——掩码原文永远不出现在返回值里 */
  async function unmaskNewApiKeys(st, cred, items) {
    var fetcher = stationFetcher(st);
    var base = siteOrigin(st);
    var headers = await newApiKeyHeaders(st, cred, base, fetcher);
    var byId = {};
    var ids = items.map(function (it) { return it.id; })
      .filter(function (x) { return (typeof x === 'number' && isFinite(x)) || (typeof x === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x)); });
    if (ids.length) {
      var br = await fetcher(base + '/api/token/batch/keys', {
        method: 'POST',
        headers: Object.assign({}, headers, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ids: ids })
      });
      if (br.ok) {
        try {
          var bj = JSON.parse(br.text);
          var bkeys = bj && bj.data && bj.data.keys;
          if (bkeys && typeof bkeys === 'object') {
            Object.keys(bkeys).forEach(function (id) { byId[id] = bkeys[id]; });
          }
        } catch (e) {}
      }
    }
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.id == null || isFullKey(byId[String(it.id)])) continue;
      var r1 = await fetcher(base + '/api/token/' + encodeURIComponent(it.id) + '/key', {
        method: 'POST', headers: headers
      });
      if (r1.ok) {
        try {
          var j1 = JSON.parse(r1.text);
          if (j1 && j1.data && typeof j1.data.key === 'string') byId[String(it.id)] = j1.data.key;
        } catch (e) {}
      }
    }
    return items.map(function (it2) {
      var v = (it2.id != null) ? byId[String(it2.id)] : null;
      return isFullKey(v) ? v : null;
    });
  }
  /* VoAPI 掩码 → 全钥：逐把调揭示接口 POST /api/keys/{id}/token
     （该家族没有批量取钥端点）。回包按信封容错：data 直接是字符串、
     或 data.token / data.key。拿不到的位置为 null（掩码原文不回） */
  async function revealVoapiKeys(st, cred, items) {
    var fetcher = stationFetcher(st);
    var origin = siteOrigin(st);
    var headers = {};
    if (cred.webToken) headers['Authorization'] = 'Bearer ' + cred.webToken;
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var v = null;
      if (it && it.id != null) {
        var r = await fetcher(origin + '/api/keys/' + encodeURIComponent(it.id) + '/token', {
          method: 'POST', headers: headers
        });
        if (r && r.ok) {
          var j = parseJsonSafe(r.text);
          if (j && j.code === 0) {
            var d = j.data;
            if (typeof d === 'string') v = d;
            else if (d && typeof d.token === 'string') v = d.token;
            else if (d && typeof d.key === 'string') v = d.key;
          }
        }
      }
      out.push(isFullKey(v) ? v : null);
    }
    return out;
  }
  /* 拉列表并分流：{kind:'ok', keys:[全钥…], family}（按回包序）/
     {kind:'empty', family} / {kind:'masked', family} /
     {kind:'fail', why}。只读列表，绝不创建 */
  async function fetchKeysViaSession(st, cred) {
    var order = keyFamilyOrder(st);
    var failWhy = null;
    var failStatus = 0;
    for (var fi = 0; fi < order.length; fi++) {
      var fam = order[fi];
      var lr;
      try { lr = await listKeysViaSession(st, cred, fam); }
      catch (e) { lr = { kind: 'fail', why: '网络错误' }; }
      if (lr.kind === 'absent') continue;
      if (lr.kind === 'fail') {
        failWhy = lr.why; failStatus = lr.status || 0;
        if (lr.status === 401 || lr.status === 403 || st.adapterResolved === fam) break;
        continue;
      }
      if (!lr.items.length) return { kind: 'empty', family: fam };
      /* it.masked 是列表侧明示的掩码标记（VoAPI 的 tokenMasked 字段：
         掩码未必带 * 号，不许凭 isFullKey 误判成完整钥）——带标记的
         一律走揭示/取全钥路径 */
      var resolved = lr.items.map(function (it) { return (it && !it.masked && isFullKey(it.key)) ? it.key : null; });
      var maskedIdx = [];
      lr.items.forEach(function (it, ix) { if (!resolved[ix] && it.key) maskedIdx.push(ix); });
      if (maskedIdx.length && fam === 'newapi' && !st.veloera) {
        var un = await unmaskNewApiKeys(st, cred,
          maskedIdx.map(function (ix) { return lr.items[ix]; }));
        maskedIdx.forEach(function (ix, j) { if (un[j]) resolved[ix] = un[j]; });
      }
      if (maskedIdx.length && fam === 'voapi') {
        var un2 = await revealVoapiKeys(st, cred,
          maskedIdx.map(function (ix) { return lr.items[ix]; }));
        maskedIdx.forEach(function (ix, j) { if (un2[j]) resolved[ix] = un2[j]; });
      }
      var fulls = [];
      var appKeys = [];
      resolved.forEach(function (k, ix) {
        if (!k) return;
        var nk = normalizeFetchedKey(k, fam);
        fulls.push(nk);
        /* v2.5.3：站端列表里名叫『公益中转』的钥＝App 创建时的
           固定命名——随结果带回疑似自建名单（只作疑似标记） */
        if (lr.items[ix] && lr.items[ix].name === '公益中转') appKeys.push(nk);
      });
      if (fulls.length) return { kind: 'ok', keys: fulls, family: fam, appKeys: appKeys };
      if (maskedIdx.length) return { kind: 'masked', family: fam };
      return { kind: 'fail', why: '接口返回异常' };
    }
    /* status 随 fail 一起带出：401/403 是「登录态已失效」这一类，
       调用方要据此给可操作提示并给静默路径留痕，不许只剩裸 HTTP 码 */
    return { kind: 'fail', why: failWhy || '没找到密钥接口', status: failStatus };
  }
  /* 获取到的钥并入凭据区：按完整值去重、keyMeta 同步补位（新钥未
     验证 = null），走既有 setCred 落原生私有存储 */
  function storeFetchedKeys(st, newKeys, appKeys) {
    var cred = getCred(st) || {};
    var keys = keysOf(cred).slice();
    var meta = keyMetaOf(cred);
    var added = 0;
    newKeys.forEach(function (k) {
      if (k && keys.indexOf(k) < 0) {
        keys.push(k);
        /* v2.5.3 自建钥追踪：appKeys 里的钥（站端列表里名叫
           『公益中转』的那把——App 创建时的固定命名）落
           app:'suspect' 疑似标记；确定标记 app:true 只由创建
           路径落戳（存量标记），启发式不许冒充确定 */
        meta.push(appKeys && appKeys.indexOf(k) >= 0 ? { state: null, app: 'suspect' } : null);
        added++;
      }
    });
    if (added) {
      cred.keys = keys;
      cred.keyMeta = meta;
      delete cred.apiKey;
      setCred(st, cred);
    }
    st.hasCred = computeHasCred(st);
    return added;
  }
  /* 入库后顺路验证：拉一次模型列表（fetchModels 内部逐把记 keyMeta
     三态），拉到就点亮模型行；拉不到不回滚已存的钥——可用与否由
     三态如实说清，不拿验证失败冒充获取失败。
     v2.5.2：/v1/models 全灭时多走一步探针式验证兜底（见函数内注），
     并把最后一次验证的回音带回 { echo } 给结果行露原话 */
  async function validateFetchedKeys(st) {
    var cred = getCred(st) || {};
    if (!keysOf(cred).length) return { echo: '' };
    var probe = {};
    var models = await fetchModels(st, cred, probe);
    if (models) {
      st.models = models;
      promoteCallableKeys(st);
      saveStations();
      return { echo: '' };
    }
    /* v2.5.2 钥通道验钥（排在探针兜底之前）：任一钥被钥通道判
       有效即记 ok（applyKeyChannels 内部落 meta 并注明 via）——
       通道一/二是各家最准的验钥口径，能捞回 /models 认不了的钥 */
    var kcA = await applyKeyChannels(st, getCred(st) || {});
    if (kcA && kcA.verdict === 'ok') {
      promoteCallableKeys(st);
      saveStations();
      return { echo: '' };
    }
    /* v2.5.2 验证兜底（AgentRouter 定点，与替换路径同口径）：
       /v1/models 全灭但站里有现成模型名（st.models 缓存）时，改走
       连通探针口径逐钥验真应答——通过的在 keyMeta 记 ok（合并路径
       的「验证通过」即三态 ok）；探针分类沿用探针口径：只有明说
       密钥被拒才算钥死，网络/接口异常不判死、回音留给结果行 */
    var echo = probe.echo || '';
    if (st.models && st.models.length) {
      var fresh = getCred(st) || {};
      var keys = keysOf(fresh);
      var meta = keyMetaOf(fresh);
      var dirty = false;
      for (var i = 0; i < keys.length; i++) {
        if (meta[i] && meta[i].state === 'ok') continue;
        var pr = await probeStation(st, probeCredFor(st, keys[i]));
        if (pr.ok) {
          /* v2.5.3 分级：探针真应答＝一级 callable */
          meta[i] = { state: 'ok', at: Date.now(), grade: 'callable', app: (meta[i] && meta[i].app) || undefined };
          dirty = true;
          echo = '';
        } else if (pr.permDenied) {
          /* v2.5.3：权限拒绝＝站方认出了这把钥（VIP 形）——落
             二级 existent，不判死、不冒充可调用 */
          meta[i] = { state: 'ok', at: Date.now(), grade: 'existent', app: (meta[i] && meta[i].app) || undefined };
          dirty = true;
          echo = '';
        } else if (pr.text) {
          echo = pr.text.replace(/^不通 · /, '');
        }
      }
      if (dirty) {
        var f2 = getCred(st) || {};
        f2.keyMeta = meta;
        setCred(st, f2);
      }
    }
    /* v2.5.3：验证落定后把 callable 钥提到队首（合并路径的排序
       纪律，与替换路径同口径） */
    promoteCallableKeys(st);
    saveStations();
    return { echo: echo };
  }
  /* ---------- v2.5.1 网页复制流（New API 系取钥兜底） ----------
     触发口径（与 API 路径的关系）：API 路径拿到的钥全部被模型验证
     拒掉、或 API 只能给掩码时才走——站里网页上用户能亲手复制到的
     钥才是准的（AgentRouter 真机实证：同一站 aicode 里钥能用，
     App 经 batch/keys 拿到的却被拒）。令牌页路径不写死一个赌：
     候选按各代前端实达顺序逐个试（经典 /console/token、freegg 式
     /keys、二开常见的 /console/tokens、/tokens），原生回执说清是
     「没这页（norows）」还是「页在但没捕获到（nocapture）」——
     前者换下一个候选，后者是该站页面形状对不上、如实失败不再
     乱试。登录页回执（login）说明 WebView 里的登录态也死了，
     直接按登录失效收尾。捕获通道（原生侧）：揭示后的 DOM 文本
     优先，其次页面内拦截剪贴板写入，再次原生读系统剪贴板 */
  function resolveCustomKeyPageUrl(st, origin) {
    if (!st || !st.keyPage) return '';
    var kp = String(st.keyPage).trim();
    if (!kp || kp.indexOf('//') === 0 || kp.indexOf('/\\') === 0) return '';
    var org = originOf(origin) || (st.webUrl && originOf(st.webUrl)) || siteOrigin(st);
    if (!org) return '';
    /* P1 自定义密钥页跨源捕获：存量/导入的绝对地址若与本站不同源一律不用，
       否则登录态 WebView 会去异源页捕获密钥（串站/钓鱼页都能塞钥） */
    if (/^https?:\/\//i.test(kp)) {
      var abs = upHttps(kp);
      return originOf(abs) === org ? abs : '';
    }
    if (kp.charAt(0) !== '/') kp = '/' + kp;
    return org + kp;
  }
  /* P1 LS 快照过采：只留鉴权相关键（或值本身像 JWT / 带身份字段的 JSON），
     其余站点 localStorage（聊天记录、偏好、第三方数据）不落盘、不回放 */
  function filterLsSnap(snap) {
    if (!snap || typeof snap !== 'object') return null;
    var out = {}, total = 0, cnt = 0;
    Object.keys(snap).forEach(function (k) {
      if (cnt >= 32 || !k || k.length > 128 || k.indexOf('__') === 0) return;
      var v = snap[k];
      if (typeof v !== 'string' || !v || v.length > 16384) return;
      var keep = /(?:^|[._-])(auth|token|session|user|account|profile|login|refresh|access|bearer|jwt|sid|uid|email|username)(?:$|[._-])|auth_token|refresh_token|access_token|auth_user|chatgpt2api/i.test(k)
        || /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/.test(v.trim());
      if (!keep && v.charAt(0) === '{') {
        try {
          var o = JSON.parse(v);
          keep = !!(o && typeof o === 'object' && (o.token || o.access_token || o.refresh_token || o.session ||
            ((o.id != null || o.uid != null || o.user_id != null) && (o.email || o.username || o.name))));
        } catch (eJ) {}
      }
      if (!keep || total + k.length + v.length > 32768) return;
      out[k] = v; total += k.length + v.length; cnt++;
    });
    return cnt ? out : null;
  }
  /* P1 剪贴板旧钥：捕获到的钥若已属于其他站/账号，多半是剪贴板里的旧钥，不许串站入库 */
  function keyOwnedByOtherStation(st, key) {
    var k = String(key || '').trim();
    if (!k || typeof stations === 'undefined' || !Array.isArray(stations)) return false;
    var selfId = st && (st._parentSt ? st._parentSt.id : st.id);
    for (var i = 0; i < stations.length; i++) {
      var s2 = stations[i];
      if (!s2 || s2.id === selfId) continue;
      var accts2 = [];
      try { accts2 = ensureAccounts(s2); } catch (eA) { accts2 = [null]; }
      for (var j = 0; j < accts2.length; j++) {
        var c2 = null;
        try { c2 = accts2[j] ? getCredFor(s2, accts2[j]) : getCred(s2); } catch (eC) {}
        if (c2 && keysOf(c2).indexOf(k) >= 0) return true;
      }
    }
    return false;
  }
  function tokenPageCandidates(st) {
    var origin = (st && st.webUrl && originOf(st.webUrl)) || siteOrigin(st);
    var out = [];
    function pushU(u) { if (u && out.indexOf(u) < 0) out.push(u); }
    var customU = resolveCustomKeyPageUrl(st, origin);
    if (customU) pushU(customU);
    var paths = ['/console/token', '/keys', '/console/tokens', '/tokens', '/api-keys', '/console/api-keys', '/dashboard/keys', '/account'];
    paths.forEach(function (p) { pushU(origin + p); });
    return out;
  }
  async function fetchKeysViaCopyFlow(st) {
    if (!hasWebCopy()) return { kind: 'unavailable' };
    var urls = tokenPageCandidates(st);
    var famHint = stationFamily(st) || 'custom';
    return await withOriginWebLock(siteOrigin(st), async function () {
      switchNativeAcctSession(st);
      await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true });
      try {
        for (var i = 0; i < urls.length; i++) {
          var r = await webCopyKeyNative(urls[i]);
          if (!r) return { kind: 'unavailable' };
          if (r.login) return { kind: 'fail', why: '网页登录状态已失效', status: 401 };
          if (r.ok && r.keys && r.keys.length) {
            var fulls = [];
            r.keys.forEach(function (k) {
              if (isFullKey(k)) {
                var nk = normalizeFetchedKey(k, famHint === 'newapi' ? 'newapi' : 'custom');
                if (nk && fulls.indexOf(nk) < 0 && !keyOwnedByOtherStation(st, nk)) fulls.push(nk);
              }
            });
            if (fulls.length) return { kind: 'ok', keys: fulls, family: famHint, via: r.via || 'dom' };
            return { kind: 'fail', why: '网页里捕获到的不是完整密钥' };
          }
        }
        return { kind: 'fail', why: '找不到可提取的密钥页 · 可点「去站内密钥页」手动设为密钥页并提取' };
      } finally {
        if (st._isRunner && st._parentSt && st._parentSt.activeAcctId !== st._acctId) {
          switchNativeAcctSession(st._parentSt);
          try { await syncAcctWebStorage(st._parentSt, getCred(st._parentSt) || {}, { skipLock: true }); } catch (eR) {}
        }
      }
    });
  }
  /* ---------- v2.5.2 凭钥直查通路（四条钥通道） ----------
     现行「验钥＝拉模型＋探针、余额＝必须登录读 self/auth-me」
     之外补四条凭钥直查的路（主 Agent 裁定，源码一手证据）：
     通道一 New API 家 GET /api/usage/token/（尾斜杠 canonical）
       ——TokenAuthReadOnly 语义：过期/耗尽仍放行、仅禁用拒，是
       该家最准的验钥；data 为钥自身额度、data.user_quota 在时
       其 total_available 即钱包余额（原始 quota 走通道四换算）。
     通道二 Sub2 家 GET /v1/usage——isValid 验钥＋三形态余额
       （USD 直读）；/v1/sub2api/billing 仅作有效性信号。
     通道三 账单对 GET /v1/dashboard/billing/subscription＋usage
       ——老部署/one-api 系兜底，只填钥额度口径。
     通道四 换算权威源：quota_per_unit 从该站 /api/status 读、
       随站缓存（与 fetchNewApi 的当日缓存同字段同口径），读
       不到回落 500000；一切原始 quota 换算走它，不写死。
     落账纪律（红线）：钱包余额与钥额度两口径分开存（live.
     balance vs live.keyQuota）、互不覆盖不混加；钱包只在 live
     缺钱包时由通道补位。验钥合并：任一通道有效即记可用
     （keyMeta 带 via 注明通道），全通道被拒才记被拒，且通道
     的「被拒」不许盖掉其他路已记的「可用」。 */
  /* ---------- v2.5.3 通道兜底：403＋非 JSON → 网页通道重试 ----------
     TokenFuture 真机定性：钥通道与探针在原生通道（bridgeFetch）
     撞 403 且回包是 HTML/挑战页（站前 WAF 挡原生通道的指纹），
     同请求改走 WebView 会话通道（stationFetcher，与登录窗同环
     境）就通。触发口径收紧：只认「403 且回包不是 API JSON」——
     普通 401/403 JSON（站方正经的鉴权答复）不触发，防无谓双打。
     重试拿到有效状态码才换用它并在结果上打 viaWeb 标记（落账/
     留痕据此注明走了网页通道）；网页通道也无有效回执时维持原
     生结果，不许把 403 误改成网络不通 */
  function wafShielded(res) {
    if (!res || (res.status !== 403 && res.status !== 503)) return false;
    var t = String(res.text || '').trim();
    if (!t) return true;
    if (t.charAt(0) !== '{' && t.charAt(0) !== '[') return true;
    try { JSON.parse(t); return false; } catch (e) { return true; }
  }
  function isSensitiveHeaderKey(k) {
    var low = String(k || '').trim().toLowerCase();
    return low === 'authorization' || low === 'proxy-authorization' || low === 'cookie'
      || low === 'x-api-key' || low === 'x-goog-api-key' || low === 'api-key'
      || low === 'private-token' || low === 'x-csrf-token' || low === 'x-auth-session'
      || low === 'x-auth-token' || /token|secret|key/.test(low);
  }
  function sanitizeCustomHeaders(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var out = Object.create(null), count = 0;
    Object.keys(raw).forEach(function (k) {
      var ck = String(k || '').trim();
      var ckl = ck.toLowerCase();
      if (!ck || ckl === '__proto__' || ckl === 'constructor' || ckl === 'prototype' || !/^[A-Za-z0-9\-_]+$/.test(ck)) return;
      var val = raw[k];
      if (val == null || String(val).trim() === '') return;
      out[ck] = String(val).replace(/[\r\n]+/g, ' ').trim();
      count++;
    });
    return count > 0 ? out : null;
  }
  function splitAndStoreStationCustomHeaders(st, raw) {
    var clean = sanitizeCustomHeaders(raw);
    if (!clean) {
      if (st && st.id && window.MuseBridge && typeof MuseBridge.deleteStationSensitiveHeaders === 'function') {
        try { MuseBridge.deleteStationSensitiveHeaders(st.id); } catch (e) {}
      }
      if (st) { st.customHeaders = null; st.hasSensitiveHeaders = false; }
      return null;
    }
    var pubH = {}, sensH = {}, pubCnt = 0, sensCnt = 0;
    Object.keys(clean).forEach(function (k) {
      if (isSensitiveHeaderKey(k)) { sensH[k] = clean[k]; sensCnt++; }
      else { pubH[k] = clean[k]; pubCnt++; }
    });
    if (st && st.id && window.MuseBridge && typeof MuseBridge.saveStationSensitiveHeaders === 'function') {
      var saveSensOk = true;
      try {
        if (sensCnt > 0) saveSensOk = MuseBridge.saveStationSensitiveHeaders(st.id, JSON.stringify(sensH)) !== false;
        else MuseBridge.deleteStationSensitiveHeaders(st.id);
      } catch (e) { saveSensOk = false; }
      if (!saveSensOk && sensCnt > 0) {
        /* F-05 修复：敏感头存不进原生安全区就丢弃，绝不回退
           明文落 localStorage */
        st.customHeaders = pubCnt > 0 ? pubH : null;
        st.hasSensitiveHeaders = false;
        try { tipMsg('敏感请求头未能存入安全区，已丢弃未保存 · 请重试'); } catch (eTip) {}
        return st.customHeaders;
      }
      st.customHeaders = pubCnt > 0 ? pubH : null;
      st.hasSensitiveHeaders = sensCnt > 0;
      return st.customHeaders;
    }
    /* F-05 修复：无原生桥时同样不落明文，只保留公开头 */
    if (st) { st.customHeaders = pubCnt > 0 ? pubH : null; st.hasSensitiveHeaders = false; }
    if (sensCnt > 0) { try { tipMsg('当前环境无安全区，敏感请求头已丢弃未保存'); } catch (eTip2) {} }
    return st ? st.customHeaders : null;
  }
  function getMergedStationCustomHeaders(st) {
    if (!st) return null;
    var pub = sanitizeCustomHeaders(st.customHeaders) || {};
    var sens = {};
    if (st.id && window.MuseBridge && typeof MuseBridge.getStationSensitiveHeaders === 'function') {
      try {
        var sr = MuseBridge.getStationSensitiveHeaders(st.id);
        if (sr && sr.length > 2) sens = sanitizeCustomHeaders(JSON.parse(sr)) || {};
      } catch (e) {}
    }
    var merged = Object.assign({}, pub, sens);
    return Object.keys(merged).length > 0 ? merged : null;
  }
  function stationCustomUserAgent(st) {
    var ch = getMergedStationCustomHeaders(st);
    if (!ch) return '';
    var keys = Object.keys(ch);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === 'user-agent') {
        var v = String(ch[keys[i]] || '').trim();
        if (v) return v;
      }
    }
    return '';
  }
  function stationEffectiveUa(st, fallbackUa) {
    return stationCustomUserAgent(st) || String(fallbackUa || '').trim();
  }
  function applyStationCustomHeaders(st, headers) {
    var dst = headers ? Object.assign({}, headers) : {};
    var ch = getMergedStationCustomHeaders(st);
    if (!ch) return dst;
    Object.keys(ch).forEach(function (k) {
      var kl = k.toLowerCase();
      Object.keys(dst).forEach(function (ek) {
        if (ek.toLowerCase() === kl && ek !== k) delete dst[ek];
      });
      dst[k] = ch[k];
    });
    return dst;
  }
  async function keyFetch(st, url, opts) {
    var effOpts = opts ? Object.assign({}, opts) : {};
    if (effOpts.headers && typeof effOpts.headers === 'object') {
      var cleanH = Object.assign({}, effOpts.headers);
      ['Authorization', 'authorization', 'x-api-key', 'x-goog-api-key'].forEach(function (hk) {
        if (cleanH[hk] && String(cleanH[hk]).indexOf(NO_KEY_SENTINEL) >= 0) delete cleanH[hk];
      });
      effOpts.headers = cleanH;
    }
    if (st && (st.customHeaders || st.hasSensitiveHeaders)) {
      effOpts.headers = applyStationCustomHeaders(st, effOpts.headers || {});
    }
    var res = await bridgeFetch(url, effOpts);
    if (wafShielded(res)) {
      try {
        var wres = await stationFetcher(st)(url, effOpts);
        if (wres && wres.status) { wres.viaWeb = true; return wres; }
      } catch (e) {}
    }
    return res;
  }
  async function quotaUnitFor(st) {
    if (st.quotaPerUnit && st.quotaDay === todayStr()) return st.quotaPerUnit;
    try {
      var res = await bridgeFetch(siteOrigin(st) + '/api/status', { timeoutMs: 10000 });
      if (res && res.ok) {
        var sj = parseJsonSafe(res.text);
        /* v2.5.2：与 fetchNewApi 同一份 status 读取——货币配置
           顺手一并落缓存，不另发请求 */
        applyStatusData(st, sj && sj.data);
        if (st.quotaPerUnit) {
          saveStations();
          return st.quotaPerUnit;
        }
      }
    } catch (e) {}
    return st.quotaPerUnit || 500000;
  }
  async function keyChannelNewApi(st, key) {
    var res;
    try {
      res = await keyFetch(st, siteOrigin(st) + '/api/usage/token/', {
        headers: { 'Authorization': 'Bearer ' + key }, timeoutMs: 6500
      });
      if (res && (res.status === 404 || res.status === 405)) {
        var rAlt = await keyFetch(st, siteOrigin(st) + '/api/usage/token', {
          headers: { 'Authorization': 'Bearer ' + key }, timeoutMs: 6500
        });
        if (rAlt && rAlt.status) res = rAlt;
      }
    } catch (e) { return { verdict: 'none' }; }
    if (!res || !res.status) return { verdict: 'none' };
    if (res.status === 401 || res.status === 403) {
      /* v2.5.2 被拒收紧：usage/token 的 401/403 只在带禁用/无效
         语义时才算硬被拒（TokenAuthReadOnly 的禁用拒绝）；无语义
         的裸 401/403 可能是路径/部署差异 → 无结论，不落被拒 */
      return keyRejectSemantics(res)
        ? { verdict: 'rejected', echo: modelsEchoOf(res) } : { verdict: 'none' };
    }
    if (!res.ok) return { verdict: 'none', echo: modelsEchoOf(res) };
    var j = parseJsonSafe(res.text);
    var d = j && j.data;
    if (!d || typeof d !== 'object') return { verdict: 'none' };
    var unit = await quotaUnitFor(st);
    var out = { verdict: 'ok', via: 'usage-token' };
    if (res.viaWeb) out.web = true; /* v2.5.3：网页通道命中的留痕 */
    var granted = pickNum(d, ['total_granted']);
    var used = pickNum(d, ['total_used']);
    var avail = pickNum(d, ['total_available']);
    out.keyQuota = {
      remaining: avail == null ? null : avail / unit,
      used: used == null ? null : used / unit,
      granted: granted == null ? null : granted / unit,
      unlimited: d.unlimited_quota === true,
      expiresAt: pickNum(d, ['expires_at'])
    };
    if (d.user_quota && typeof d.user_quota === 'object') {
      var wa = pickNum(d.user_quota, ['total_available']);
      if (wa != null) out.wallet = wa / unit;
    }
    return out;
  }
  async function keyChannelBilling(st, key) {
    /* 先确保 status 配置在手（quotaUnitFor 顺带把展示货币配置
       一并落缓存、当日缓存命中不发请求）——账单对的数值跟随
       站点展示口径出数（new-api billing 按 quota_display_type
       换算，PR #1957），CNY 站回的是元，必须先折回 USD 基准
       再落账，免得展示层二次乘汇率；TOKENS 老部署无此展示型，
       按 USD 基准原样。CUSTOM 展示型：其订阅值是否乘汇率无源码
       证据（v2.5.2 Q 审 F1 裁定）——本通道只作验钥存活信号，
       不写 keyQuota 金额，不许猜数落账 */
    await quotaUnitFor(st);
    var base = effApiBase(st);
    var headers = { 'Authorization': 'Bearer ' + key };
    var sres;
    try {
      sres = await keyFetch(st, base + '/dashboard/billing/subscription', { headers: headers, timeoutMs: 6500 });
    } catch (e) { return { verdict: 'none' }; }
    if (!sres || !sres.status) return { verdict: 'none' };
    if (sres.status === 401 || sres.status === 403) {
      return keyRejectSemantics(sres)
        ? { verdict: 'rejected', echo: modelsEchoOf(sres) } : { verdict: 'none' };
    }
    if (!sres.ok) return { verdict: 'none' };
    var sj = parseJsonSafe(sres.text);
    var hard = sj ? pickNum(sj, ['hard_limit_usd']) : null;
    if (hard == null) return { verdict: 'none' };
    var used = null;
    try {
      var ures = await keyFetch(st, base + '/dashboard/billing/usage', { headers: headers, timeoutMs: 6500 });
      if (ures && ures.ok) {
        var uj = parseJsonSafe(ures.text);
        var tu = uj ? pickNum(uj, ['total_usage']) : null;
        if (tu != null) used = tu / 100;
      }
    } catch (e) {}
    var unlimited = hard === 100000000;
    if (!unlimited && st.dispType === 'CNY' && st.usdRate > 0) {
      hard = hard / st.usdRate;
      if (used != null) used = used / st.usdRate;
    }
    /* F1（Q10）：CUSTOM 守卫——金额口径无证据，只回存活结论 */
    if (st.dispType === 'CUSTOM') return { verdict: 'ok', via: 'billing', web: sres.viaWeb ? true : undefined };
    return { verdict: 'ok', via: 'billing', web: sres.viaWeb ? true : undefined, keyQuota: {
      remaining: unlimited ? null : (used == null ? null : hard - used),
      used: used,
      granted: unlimited ? null : hard,
      unlimited: unlimited, expiresAt: null
    } };
  }
  async function keyChannelSub2(st, key) {
    var base = effApiBase(st);
    var headers = { 'Authorization': 'Bearer ' + key };
    var res;
    try { res = await keyFetch(st, base + '/usage', { headers: headers, timeoutMs: 6500 }); }
    catch (e) { return { verdict: 'none' }; }
    if (!res || !res.status) return { verdict: 'none' };
    if (res.status === 401 || res.status === 403) {
      /* v2.5.2 被拒收紧：Sub2 验钥以 200 的 isValid 为权威；401/
         403 只在带无效钥语义时算硬被拒（如无钥时的
         API_KEY_REQUIRED 是「没带钥」不是「这把钥死了」） */
      return keyRejectSemantics(res)
        ? { verdict: 'rejected', echo: modelsEchoOf(res) } : { verdict: 'none' };
    }
    if (!res.ok) {
      /* /v1/usage 不在 → billing 只作有效性信号（回倍率无金额） */
      try {
        var bres = await keyFetch(st, base + '/sub2api/billing', { headers: headers, timeoutMs: 6500 });
        if (bres && bres.ok) return { verdict: 'ok', via: 'sub2-billing', web: bres.viaWeb ? true : undefined };
        if (bres && (bres.status === 401 || bres.status === 403) && keyRejectSemantics(bres)) {
          return { verdict: 'rejected', echo: modelsEchoOf(bres) };
        }
      } catch (e) {}
      return { verdict: 'none' };
    }
    var j = parseJsonSafe(res.text);
    var d = j ? (unwrapData(j) || j) : null;
    if (!d || typeof d !== 'object') return { verdict: 'none' };
    if (d.isValid === false) return { verdict: 'rejected', echo: 'HTTP 200 · isValid=false' };
    if (d.isValid !== true && !('quota' in d) && !('remaining' in d)) {
      return { verdict: 'none' };
    }
    var out = { verdict: 'ok', via: 'sub2-usage' };
    if (res.viaWeb) out.web = true; /* v2.5.3：网页通道命中的留痕 */
    if (d.quota && typeof d.quota === 'object') {
      out.keyQuota = {
        remaining: pickNum(d.quota, ['remaining']),
        used: pickNum(d.quota, ['used']),
        granted: pickNum(d.quota, ['limit']),
        unlimited: false, expiresAt: null
      };
    } else {
      var rem = pickNum(d, ['remaining']);
      /* F5（Q⑥）：钱包识别放宽——planName 含「钱包」或 wallet
         （不分大小写）即认钱包口径，不再要求与『钱包余额』全等
         （站方改名/换语言即失效的精确匹配太脆） */
      var planNameStr = String(d.planName || d.plan_name || '');
      if (planNameStr.indexOf('钱包') >= 0 || /wallet/i.test(planNameStr)) {
        if (rem != null && rem >= 0) out.wallet = rem;
      } else {
        out.keyQuota = {
          remaining: (rem != null && rem >= 0) ? rem : null,
          used: null, granted: null,
          unlimited: rem === -1, expiresAt: null
        };
      }
    }
    var u = (d.usage && typeof d.usage === 'object') ? d.usage : null;
    if (u) {
      var td = (u.today && typeof u.today === 'object') ? u.today : null;
      var tt = (u.total && typeof u.total === 'object') ? u.total : null;
      if (td) out.todayCost = pickNum(td, ['actual_cost', 'cost', 'total_cost', 'amount']);
      if (tt) out.totalCost = pickNum(tt, ['actual_cost', 'cost', 'total_cost', 'amount']);
    }
    return out;
  }
  /* 单钥通道验钥（家族序）：New API 家先通道一、落空再通道三；
     Sub2 家走通道二；VoAPI 家无钥通道（维持模型/探针口径） */
  async function keyChannelOpenRouter(st, key) {
    var org = siteOrigin(st) || 'https://openrouter.ai';
    var hd = { 'Authorization': 'Bearer ' + key, 'Accept': 'application/json' };
    var r = await keyFetch(st, org + '/api/v1/credits', { headers: hd, timeoutMs: 7000 });
    if (r && r.status === 401) return { verdict: 'rejected', via: 'openrouter-credits' };
    if (r && r.ok && r.text) {
      var j = parseJsonSafe(r.text);
      var d = (j && j.data && typeof j.data === 'object') ? j.data : j;
      if (d && isFinite(Number(d.total_credits))) {
        var tot = Number(d.total_credits) || 0;
        var used = isFinite(Number(d.total_usage)) ? Number(d.total_usage) : 0;
        return { verdict: 'ok', via: 'openrouter-credits', nativeCurrency: 'USD', wallet: Math.max(0, tot - used), totalCost: used };
      }
    }
    var r2 = await keyFetch(st, org + '/api/v1/key', { headers: hd, timeoutMs: 7000 });
    if (r2 && r2.status === 401) return { verdict: 'rejected', via: 'openrouter-key' };
    if (r2 && r2.ok && r2.text) {
      var j2 = parseJsonSafe(r2.text);
      var d2 = (j2 && j2.data && typeof j2.data === 'object') ? j2.data : j2;
      if (d2 && typeof d2 === 'object') {
        var rem = isFinite(Number(d2.limit_remaining)) ? Number(d2.limit_remaining) : null;
        var usg = isFinite(Number(d2.usage)) ? Number(d2.usage) : null;
        return { verdict: 'ok', via: 'openrouter-key', nativeCurrency: 'USD', wallet: rem, totalCost: usg };
      }
    }
    return { verdict: 'none' };
  }
  async function keyChannelDeepSeek(st, key) {
    var org = siteOrigin(st) || 'https://api.deepseek.com';
    var r = await keyFetch(st, org + '/user/balance', { headers: { 'Authorization': 'Bearer ' + key, 'Accept': 'application/json' }, timeoutMs: 7000 });
    if (r && r.status === 401) return { verdict: 'rejected', via: 'deepseek-balance' };
    if (r && r.ok && r.text) {
      var j = parseJsonSafe(r.text);
      var infos = (j && Array.isArray(j.balance_infos)) ? j.balance_infos : [];
      if (infos.length) {
        var pick = infos.filter(function (x) { return x && String(x.currency || '').toUpperCase() === 'CNY'; })[0] || infos[0];
        var cur = String(pick.currency || 'CNY').toUpperCase();
        var tot = parseFloat(pick.total_balance);
        var granted = parseFloat(pick.granted_balance);
        var topped = parseFloat(pick.topped_up_balance);
        return { verdict: 'ok', via: 'deepseek-balance', nativeCurrency: cur, wallet: isFinite(tot) ? tot : null, grantedBal: isFinite(granted) ? granted : null, toppedUpBal: isFinite(topped) ? topped : null };
      }
    }
    return { verdict: 'none' };
  }
  async function keyChannelSiliconFlow(st, key) {
    var org = siteOrigin(st) || 'https://api.siliconflow.cn';
    var r = await keyFetch(st, org + '/v1/user/info', { headers: { 'Authorization': 'Bearer ' + key, 'Accept': 'application/json' }, timeoutMs: 7000 });
    if (r && r.status === 401) return { verdict: 'rejected', via: 'siliconflow-info' };
    if (r && r.ok && r.text) {
      var j = parseJsonSafe(r.text);
      var d = (j && j.data && typeof j.data === 'object') ? j.data : j;
      if (d && (d.totalBalance != null || d.balance != null || d.chargeBalance != null)) {
        var tot = parseFloat(d.totalBalance);
        var gift = parseFloat(d.balance);
        var chg = parseFloat(d.chargeBalance);
        if (!isFinite(tot) && (isFinite(gift) || isFinite(chg))) tot = (isFinite(gift) ? gift : 0) + (isFinite(chg) ? chg : 0);
        var cur = org.indexOf('.com') >= 0 ? 'USD' : 'CNY';
        return { verdict: 'ok', via: 'siliconflow-info', nativeCurrency: cur, wallet: isFinite(tot) ? tot : null, grantedBal: isFinite(gift) ? gift : null, toppedUpBal: isFinite(chg) ? chg : null };
      }
    }
    return { verdict: 'none' };
  }
  async function keyChannelMoonshot(st, key) {
    var org = siteOrigin(st) || 'https://api.moonshot.cn';
    var r = await keyFetch(st, org + '/v1/users/me/balance', { headers: { 'Authorization': 'Bearer ' + key, 'Accept': 'application/json' }, timeoutMs: 7000 });
    if (r && r.status === 401) return { verdict: 'rejected', via: 'moonshot-balance' };
    if (r && r.ok && r.text) {
      var j = parseJsonSafe(r.text);
      var d = (j && j.data && typeof j.data === 'object') ? j.data : j;
      if (d && d.available_balance != null) {
        var avail = parseFloat(d.available_balance);
        var vouch = parseFloat(d.voucher_balance);
        var cash = parseFloat(d.cash_balance);
        var cur = org.indexOf('.ai') >= 0 ? 'USD' : 'CNY';
        return { verdict: 'ok', via: 'moonshot-balance', nativeCurrency: cur, wallet: isFinite(avail) ? avail : null, grantedBal: isFinite(vouch) ? vouch : null, toppedUpBal: isFinite(cash) ? cash : null };
      }
    }
    return { verdict: 'none' };
  }
  async function keyChannelVerify(st, key) {
    if (isNoKeySentinel(key) || stationNoKeyAllowed(st)) return { verdict: 'none' };
    var pk = detectProviderKind(st);
    if (pk === 'openrouter') return await keyChannelOpenRouter(st, key);
    if (pk === 'deepseek') return await keyChannelDeepSeek(st, key);
    if (pk === 'siliconflow') return await keyChannelSiliconFlow(st, key);
    if (pk === 'moonshot') return await keyChannelMoonshot(st, key);
    if (pk === 'direct_api') return { verdict: 'none' };
    var fam = stationFamily(st);
    if (fam === 'sub2') return await keyChannelSub2(st, key);
    if (fam === 'voapi') return { verdict: 'none' };
    var pair = await Promise.all([
      keyChannelNewApi(st, key).catch(function () { return { verdict: 'none' }; }),
      keyChannelBilling(st, key).catch(function () { return { verdict: 'none' }; })
    ]);
    if (pair[0] && pair[0].verdict === 'ok') return pair[0];
    if (pair[1] && pair[1].verdict === 'ok') return pair[1];
    if (pair[0] && pair[0].verdict !== 'none') return pair[0];
    return pair[1] || { verdict: 'none' };
  }
  /* 逐钥试通道（定案即停）：验钥结论并进 keyMeta——有效记 ok
     并注明 via；被拒只在该钥没被其他路记过 ok 时才落 rejected
     （任一通过即钥活，别让通道的拒盖掉模型列表的通）。返回首
     个定案结果（ok 优先带回余额两口径数据供刷新落账） */
  async function applyKeyChannels(st, cred) {
    var keys = keysOf(cred);
    if (!keys.length) return null;
    if (stationFamily(st) === 'voapi') return null;
    var agg = null;
    for (var i = 0; i < keys.length; i++) {
      var r = await keyChannelVerify(st, keys[i]);
      if (r.verdict === 'ok') {
        /* v2.5.3：通道验活＝二级「已验存在」；走了网页通道的在
           via 后缀 +web 留痕（与探针实测的一级「可调用」分开记） */
        noteKeyResult(st, i, 'ok', r.web && r.via ? r.via + '+web' : r.via, 'existent');
        r.keyIndex = i;
        return r;
      }
      if (r.verdict === 'rejected') {
        var meta = keyMetaOf(getCred(st) || {});
        if (!(meta[i] && meta[i].state === 'ok')) noteKeyResult(st, i, 'rejected');
        if (!agg) agg = r;
      }
    }
    return agg;
  }
  /* v2.5.2：站家族判定（与 keyFamilyOrder 的 hint 同口径）＋探针式
     验证专用 cred：只带待验的这一把钥；New API 家族另附
     probeUserId 标记，probeOnceAttempt 据此给探针请求补
     New-API-User 头（有该站 user id 时） */
  function stationFamily(st) {
    return st.adapterResolved || (st.type === 'webview' ? 'sub2' : 'newapi');
  }
  function probeCredFor(st, key) {
    var pc = { apiKey: key };
    if (stationFamily(st) === 'newapi') {
      var cred = getCred(st) || {};
      var uid = cred.userId || cred.webUserId;
      if (uid) pc.probeUserId = uid;
    }
    return pc;
  }
  /* 候选钥逐把验证（不先入库）：拉一次 /models，200 = 通过并带回
     模型名单；401/403 = 明确被拒；其余 = 没结论（网络/接口异常，
     不判钥死）。替换落账靠它先验后存，坏钥不许先进表。
     v2.5.2：失败带回 echo（HTTP 状态＋站方原话）供结果行露原因；
     New API 家族的 /models 验证带 New-API-User 头（口径见函数内） */
  async function probeKeyModels(st, key) {
    /* v2.5.2 钥通道优先：先打钥通道（家族序，见 keyChannelVerify）
       ——通道判有效即验证通过（AgentRouter 那种「/models 拒、真钥
       可用」的站能被通道一捞回来）；通道判被拒仍回落 /models 复
       核一次（两边口径冲突以能通的为准，任一通过即钥活）；通道
       不可用（none）直接走 /models 旧口径 */
    if (!key) return { ok: false };
    var kc = await keyChannelVerify(st, key);
    if (kc.verdict === 'ok') return { ok: true, models: null, via: kc.web && kc.via ? kc.via + '+web' : kc.via };
    var base = effApiBase(st);
    if (!base) {
      return kc.verdict === 'rejected'
        ? { ok: false, rejected: true, echo: kc.echo } : { ok: false };
    }
    var headers = { 'Authorization': 'Bearer ' + key };
    /* New API 家族带 New-API-User：AgentRouter 二开可能连中继侧
       /v1/models 也认这个头（真机实证：五站里唯 AgentRouter 钥拿到
       了却全部没过验证）；其他站忽略未知头无害。只给 New API
       家族带，Sub2/VoAPI 不带 */
    if (stationFamily(st) === 'newapi') {
      var cred0 = getCred(st) || {};
      var uid0 = cred0.userId || cred0.webUserId;
      if (uid0) { headers['New-API-User'] = String(uid0); if (st.veloera) headers['Veloera-User'] = String(uid0); }
    }
    var customUaPk = stationCustomUserAgent(st);
    var pkUa0 = customUaPk || st.probeUa || 'OpenAI/JS 4.77.0';
    headers = Object.assign(headers, buildClientIdentityHeaders(pkUa0, pkUa0.indexOf('claude-cli') === 0 ? 'messages' : 'chat', { stId: st && st.id }));
    var res;
    try {
      res = await keyFetch(st, base + '/models', { headers: headers });
      if (!customUaPk && res && (connClientBlocked(res.text) || connIdentityBlocked(res.status, res.text) || ((res.status === 401 || res.status === 403) && !keyRejectSemantics(res))) && typeof UA_POOL !== 'undefined') {
        for (var pui = 0; pui < UA_POOL.length; pui++) {
          var pUa = UA_POOL[pui];
          if (pUa === headers['User-Agent']) continue;
          var hPu = Object.assign({ 'Authorization': headers['Authorization'], 'Accept': 'application/json' },
            headers['New-API-User'] ? { 'New-API-User': headers['New-API-User'] } : {},
            headers['Veloera-User'] ? { 'Veloera-User': headers['Veloera-User'] } : {},
            buildClientIdentityHeaders(pUa, pUa.indexOf('claude-cli') === 0 ? 'messages' : 'chat', {}));
          var rPu = await keyFetch(st, base + '/models', { headers: hPu });
          if (rPu && rPu.status) res = rPu;
          if (res.ok) {
            persistLearnedHeader(st, '', '', pUa, {});
            break;
          }
          if (!connClientBlocked(res.text) && !connIdentityBlocked(res.status, res.text) && res.status !== 403) break;
        }
      }
    } catch (e) { return { ok: false, echo: '网络不通' }; }
    if (res && res.ok && kc.verdict !== 'rejected') {
      var ids = null;
      try {
        var j = JSON.parse(res.text);
        var arr = (j && (j.data || j.models)) || [];
        if (Array.isArray(arr)) {
          ids = arr.map(function (m) {
            return typeof m === 'string' ? m : (m && (m.id || m.name));
          }).filter(function (x) { return !!x; });
        }
      } catch (e) {}
      if (!ids || !ids.length) return { ok: false, echo: '模型列表为空，未验真' };
      try { var _ctl = await keyFetch(st, base + '/models', { headers: Object.assign({}, headers, {Authorization:'Bearer sk-invalid-control-probe'}) });
        if (_ctl && _ctl.ok) return { ok: false, echo: '公开模型接口不能验真密钥' }; } catch(eCtl) {}
      return { ok: true, models: ids };
    }
    /* v2.5.2 被拒收紧：/models 的 401/403 同样只认无效钥语义，
       裸 401/403 不判钥死（回落下方通道结论/无结论口径） */
    if (res && (res.status === 401 || res.status === 403) && keyRejectSemantics(res)) {
      return { ok: false, rejected: true, echo: modelsEchoOf(res) };
    }
    if (kc.verdict === 'rejected') {
      /* /models 没结论但钥通道明说被拒 → 以通道为准记被拒 */
      return { ok: false, rejected: true, echo: kc.echo || modelsEchoOf(res) };
    }
    return { ok: false, echo: modelsEchoOf(res) };
  }
  async function validateKeyCandidates(st, keys) {
    /* v2.5.3：返回值带 grades（逐钥分级）——通道/模型列表验活＝
       existent、探针真应答＝callable，替换落账据此排序与保护 */
    var okKeys = [], models = null, lastEcho = '', vias = {}, grades = {};
    for (var i = 0; i < (keys || []).length; i++) {
      var pr = await probeKeyModels(st, keys[i]);
      if (pr.ok) {
        okKeys.push(keys[i]);
        grades[keys[i]] = 'existent';
        if (pr.via) vias[keys[i]] = pr.via;
        if (!models && pr.models) models = pr.models;
      } else if (pr.echo) {
        lastEcho = pr.echo;
      }
    }
    /* v2.5.2 验证兜底（AgentRouter 定点）：全部钥的 /v1/models
       验证都失败时，若站里有可用模型名（st.models 缓存——该站历史
       上真拉到过），改用一次最小真实模型请求（连通探针同口径：
       UA 池、New API 走 chat 形、带 probeUserId 头）逐钥验，任一
       钥真应答即算该钥验证通过；无模型名可用则维持未通过。分类
       沿用探针口径：只有探针明说「密钥被拒」才算钥死，网络/接口
       异常不判钥死——整站维持未通过待重试，回音取最后一次的 */
    if (!okKeys.length && keys && keys.length &&
        st.models && st.models.length) {
      for (var j = 0; j < keys.length; j++) {
        var prb = await probeStation(st, probeCredFor(st, keys[j]));
        if (prb.ok) {
          okKeys.push(keys[j]);
          grades[keys[j]] = 'callable'; /* 探针真应答＝一级 */
          if (!models) models = st.models.slice();
        } else if (prb.permDenied) {
          /* v2.5.3：站方回权限拒绝＝钥已被认出（VIP 形）——存在
             性有据，落二级 existent 收下这把钥，等级封顶于此，
             不许冒充可调用 */
          okKeys.push(keys[j]);
          grades[keys[j]] = 'existent';
        } else if (prb.text) {
          lastEcho = prb.text.replace(/^不通 · /, '');
        }
      }
    }
    return { okKeys: okKeys, models: models, lastEcho: lastEcho, vias: vias, grades: grades };
  }
  /* 合并路径的兜底触发判定：刚获取的钥在验证后逐把都是明确被拒
     （keyMeta rejected），且没有一把通过——网络类没结论不触发，
     不拿站方抖动去惊动网页流 */
  function fetchedAllRejected(st, fetchedKeys) {
    if (!fetchedKeys || !fetchedKeys.length) return false;
    var cred = getCred(st) || {};
    var keys = keysOf(cred);
    var meta = keyMetaOf(cred);
    var sawRejected = false;
    for (var i = 0; i < fetchedKeys.length; i++) {
      var ix = keys.indexOf(fetchedKeys[i]);
      if (ix < 0) continue;
      var m = meta[ix];
      if (m && m.state === 'ok') return false;
      if (m && m.state === 'rejected') sawRejected = true;
    }
    return sawRejected;
  }
  /* 替换落账（一键获取专用，用户 2026-12-06 定）：全链跑完把验证
     通过的钥收集成新集合，≥1 把通过就整表替换——旧钥无论对错
     全清、模型/探针缓存按 C1 口径作废、模型名单用新钥重拉；
     一把都没通过则原钥表纹丝不动（防站方临时故障误删用户的好
     钥），结果如实报 badkeys。keySheet 手动与登录后静默仍走合并
     去重（只补不替），不走这里 */
  async function finishReplaceChain(st, r) {
    var isAuthErr = !!(r && (r.status === 401 || r.status === 403 || r.kind === 'auth'));
    if (isAuthErr) return r;
    var allowCopyFallback = !!(r && (r.kind === 'ok' || r.kind === 'masked' || r.kind === 'fail' || r.kind === 'absent' || r.kind === 'empty'));
    if (!allowCopyFallback) return r;
    var candidates = (r.kind === 'ok') ? (r.keys || []) : [];
    var family = r.family || stationFamily(st) || 'custom';
    var v = candidates.length ? await validateKeyCandidates(st, candidates) : { okKeys: [], models: null, vias: {}, grades: {}, lastEcho: '' };
    var okKeys = v.okKeys, models = v.models, viaCopy = false;
    var vias = v.vias || {};
    var grades = v.grades || {};
    var lastEcho = v.lastEcho || '';
    if (!okKeys.length) {
      var cr = await fetchKeysViaCopyFlow(st);
      if (cr.kind === 'ok') {
        var cv = await validateKeyCandidates(st, cr.keys);
        if (cv.okKeys.length) {
          okKeys = cv.okKeys;
          models = cv.models;
          vias = cv.vias || {};
          grades = cv.grades || {};
          viaCopy = true;
        } else if (cv.lastEcho) {
          lastEcho = cv.lastEcho;
        }
      } else if (cr.status === 401 || cr.status === 403) {
        return cr;
      }
    }
    if (!okKeys.length) {
      if (r.kind === 'masked') return r;
      if (candidates.length) return { kind: 'badkeys', family: family, got: candidates.length, echo: lastEcho };
      return r;
    }
    /* v2.5.3 排序＋替换保护（用户立的根治口径：AG 的钥本来可用、
       被误判逼换钥这类事必须根除）：
       ① 排序：新集合里 callable 居首、existent 次之（稳定序）；
       ② 保护：已存钥里有 callable 的，新集合若全是 existent，
          已存的 callable 钥必须并回保留并排在最前——实测能打的
          钥绝不许被「只验了存在」的新钥顶掉；已存只有 existent
          时才按既有口径整表替换；
       ③ 已存 callable 钥即便在新集合里只验到 existent，其 meta
          分级仍记 callable（实测结论不因复验降级） */
    var oldCred = getCred(st) || {};
    var oldKeys = keysOf(oldCred);
    var oldMeta = keyMetaOf(oldCred);
    var oldCallable = oldKeys.filter(function (k, i) {
      return keyGradeOf(oldMeta[i]) === 'callable';
    });
    okKeys = okKeys.filter(function (k) { return grades[k] === 'callable'; })
      .concat(okKeys.filter(function (k) { return grades[k] !== 'callable'; }));
    var newHasCallable = okKeys.some(function (k) { return grades[k] === 'callable'; });
    if (oldKeys.length && !newHasCallable) {
      var kept = oldKeys.filter(function (k) { return okKeys.indexOf(k) < 0; });
      kept.forEach(function (k) { grades[k] = 'callable'; });
      okKeys = kept.concat(okKeys);
    }
    function buildMeta() {
      return okKeys.map(function (k) {
        var m = { state: 'ok', at: Date.now() };
        if (vias[k]) m.via = vias[k];
        var g = grades[k];
        var oi = oldKeys.indexOf(k);
        if (oi >= 0 && keyGradeOf(oldMeta[oi]) === 'callable') g = 'callable';
        if (g) m.grade = g;
        if (oi >= 0 && oldMeta[oi] && oldMeta[oi].app) m.app = oldMeta[oi].app;
        return m;
      });
    }
    /* v2.5.3 自建钥清理待办：被整表替换顶掉的自建钥（确定/疑
       似）记一笔待清理标记——站端那把钥还活着，钥页据此露出
       「清理自建钥」动作（用户点按才删，见 cleanupAppKeys）；
       没顶掉任何自建钥时清掉旧标记 */
    var displacedApp = oldKeys.filter(function (k, i) {
      return oldMeta[i] && oldMeta[i].app && okKeys.indexOf(k) < 0;
    });
    st.appCleanupPending = displacedApp.length ? true : undefined;
    var cred = getCred(st) || {};
    cred.keys = okKeys.slice();
    /* v2.5.2：ok 戳带上验证命中的通道（vias），与钥通道落账同口径；
       v2.5.3：分级一并落戳（buildMeta） */
    cred.keyMeta = buildMeta();
    delete cred.apiKey;
    setCred(st, cred);
    st.hasCred = computeHasCred(st);
    /* C1 口径：旧钥学到的命中缓存全部作废，模型名单用新钥重拉 */
    st.probeShape = null;
    st.probeDialect = null;
    st.probePath = null;
    st.probeStream = false;
    st.probeCompat = null;
    st.probeUa = null;
    var ms = await fetchModels(st, getCred(st) || {});
    if (!ms) {
      /* v2.5.2：/v1/models 对探针验过的钥仍回拒（AgentRouter 形）时，
         fetchModels 顺路会把 keyMeta 写成 rejected——验证结论以验证
         链为准，把刚落的 ok 戳恢复，别让详情页把验过的钥标成被拒 */
      var c2 = getCred(st) || {};
      c2.keyMeta = buildMeta();
      setCred(st, c2);
    }
    st.models = ms || models || null;
    saveStations();
    return { kind: 'ok', replaced: true, added: okKeys.length,
             verified: okKeys.length, total: okKeys.length,
             family: family, viaCopy: viaCopy };
  }
  /* 自动获取主入口（三条入口同一条链：API 取钥 → 模型验证 →
     New API 系复制流兜底；差别只在落账：默认合并去重，
     opts.replace 时整表替换——见 finishReplaceChain） */
  async function autoFetchKeys(st, opts) {
    opts = opts || {};
    var cred = getCred(st) || {};
    var r = await fetchKeysViaSession(st, cred);
    if (opts.replace) return finishReplaceChain(st, r);
    if (r.kind === 'ok') {
      var added = storeFetchedKeys(st, r.keys, r.appKeys);
      var vf = await validateFetchedKeys(st);
      /* D 兜底：拿到的钥全部被明确拒掉 → 试网页复制流，复制来的
         钥验证通过才算数（以复制流为准入账） */
      if (added > 0 && r.family === 'newapi' && fetchedAllRejected(st, r.keys)) {
        var cr = await fetchKeysViaCopyFlow(st);
        if (cr.kind === 'ok') {
          var added2 = storeFetchedKeys(st, cr.keys);
          if (added2 > 0) {
            var vf2 = await validateFetchedKeys(st);
            return { kind: 'ok', added: added + added2,
                     total: r.keys.length + added2, family: r.family, viaCopy: true,
                     verifyEcho: vf2.echo };
          }
        }
      }
      return { kind: 'ok', added: added, total: r.keys.length, family: r.family,
               verifyEcho: vf.echo };
    }
    if (r.kind === 'masked' || ((r.kind === 'fail' || r.kind === 'absent' || r.kind === 'empty') && r.status !== 401 && r.status !== 403)) {
      var crm = await fetchKeysViaCopyFlow(st);
      if (crm.kind === 'ok') {
        var addedM = storeFetchedKeys(st, crm.keys);
        var vfM = await validateFetchedKeys(st);
        return { kind: 'ok', added: addedM, total: crm.keys.length,
                 family: crm.family || 'custom', viaCopy: true, verifyEcho: vfM.echo };
      }
      if (crm.status === 401 || crm.status === 403) return crm;
      return r;
    }
    return r;
  }
  /* v2.5.3（用户点名撤回）：本版不做任何 App 内建钥入口——
     取钥三路（批量/静默/keySheet 自动获取）一律纯获取：只取
     账号里已建好的钥，没建好的站跳过。原 App 内创建链整段
     删除，取钥链里不许再出现创建调用点；用户在站里建好钥
     再回来获取。自建钥的存量清理走 cleanupAppKeys（按站端
     命名『公益中转』识别，只删不建） */
  /* 登录态刚确立（refreshStation 第 2 步把 sessionOk 置真）且一把钥
     都没有时，静默试一次自动获取：只读列表、绝不自动创建；成功后
     模型行自然点亮，失败无声——不弹错、不改站点状态（鉴权失败的
     留痕口径见紧随其后的 Q-⑦ 段）。
     同一登录会话只试一次：内存标记，退出登录时随 clearStationSession
     一并复位（下次登录算新会话，可再试一次） */
  /* v2.5.0 互补（Q-⑦）：自动获取失败分两类处置——
     · 鉴权失败（列表接口回 401/403）：这是「凭登录态」最常见的失败
       （会话过期），手动路径给一句可操作的话，不裸露 HTTP 码；静默
       路径不许和网络抖动一样无声吞掉：留痕 lastAutoKeyFail（内存态，
       含原因类与时间），下次打开密钥弹层时在自动获取区展示，且这次
       不算「试过」——撤销 autoKeyTried，重新登录后还要再试一次。
     · 其余失败（网络/接口异常/掩码/空）：维持原口径——手动如实报
       原因，静默无声且本会话不再重试（防反复打扰）。 */
  var lastAutoKeyFail = {};
  var AUTO_KEY_AUTH_TEXT = '登录状态已失效，请重新登录后再试';
  function isAuthFailResult(r) {
    return !!r && r.kind === 'fail' && (r.status === 401 || r.status === 403);
  }
  function noteAutoKeyResult(st, r) {
    if (!st || !r) return;
    if (r.kind === 'ok') { delete lastAutoKeyFail[acctKeyOf(st)]; return; }
    if (isAuthFailResult(r)) {
      lastAutoKeyFail[acctKeyOf(st)] = { cls: 'auth', at: Date.now() };
    }
  }
  var autoKeyTried = {};
  function maybeAutoFetchKeys(st) {
    if (!st || !st.webLogin || autoKeyTried[acctKeyOf(st)]) return;
    if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, st._acctRef || activeAcctOf(st))) return;
    var cred = getCred(st) || {};
    if (keysOf(cred).length) return;
    /* 先占坑再发起：防刷新风暴/并发调用重复打列表接口；鉴权失败在
       收尾时撤销（见 then），不算试过 */
    var ak = acctKeyOf(st), stId = st.id;
    var acctId = (st._acctRef && st._acctRef.id) || (activeAcctOf(st) && activeAcctOf(st).id) || 'default';
    autoKeyTried[ak] = true;
    var root0 = byId(stId);
    var ac0 = root0 ? ensureAccounts(root0).find(function (a) { return a.id === acctId; }) : null;
    var targetSt = (root0 && ac0) ? makeAcctRunner(root0, ac0) : st;
    autoFetchKeys(targetSt).then(function (r) {
      noteAutoKeyResult(targetSt, r);
      var curSt = byId(stId);
      if (curSt) {
        var curAc = ensureAccounts(curSt).find(function (a) { return a.id === acctId; });
        if (curAc) {
          if (targetSt.appCleanupPending) curAc.appCleanupPending = targetSt.appCleanupPending;
          curAc.hasCred = computeHasCredFor(curSt, curAc);
          if (curSt.activeAcctId === curAc.id) {
            if (targetSt.appCleanupPending) curSt.appCleanupPending = targetSt.appCleanupPending;
            curSt.hasCred = curAc.hasCred;
          }
          saveStations();
        }
      }
      if (r && r.kind === 'ok' && r.added) syncStationBgUi(stId);
      if (isAuthFailResult(r)) delete autoKeyTried[ak];
    }).catch(function () {
      delete autoKeyTried[ak];
    });
  }
  window.__autoKeyState = { tried: autoKeyTried, lastFail: lastAutoKeyFail }; /* 测试钩子 */
  /* ---------- v2.5.2 新站全自动获取（用户立的规矩） ----------
     站点新增并首次登录成功后（以及地址变更后重新登录时），不等
     用户手点，整条链自动跑一遍：判型（刷新内建）→ 钥自动获取
     （静默链）→ 全通道验钥 → 全通道余额 → 签到状态探针 → 模型
     列表，全部落账后总览/详情直接是成品状态。后四步本就在
     refreshStation 里（验钥走 fetchModels＋钥通道、余额两口径、
     Sub2 签到探针、模型名单），本链只负责「先补钥、再刷新」与
     触发时机：
     · 触发点＝三处登录成功落账后（doLogin / AgentRouter 重登 /
       静默自动重登），凭据已 setCred 落盘才跑；
     · 完成标记＝钥在表＋任一钥验活＋live 在＋模型在，且地址变更
       没置 chainStale——全齐时重复登录直接跳过，不重复跑；
     · 与手动批量互斥：检测/取钥/签到/全部刷新任一在跑就等它收
       尾（上限约 60 秒），不抢同一批互斥量；
     · 失败如实留痕：取钥失败走 lastAutoKeyFail 既有口径、刷新
       失败留 st.state/lastFail，不假装完成（chainStale 不清、
       下次登录再跑）。 */
  var chainRunning = {};
  window.__chainState = { running: chainRunning };
  /* v4.1.15：New API / Veloera 登录后自动申请并保存「系统访问令牌」(GET /api/user/token)，
     参照 all-api-hub 思路实现免 Cookie 长效保活；已有令牌绝不重复生成（避免轮换顶掉），
     不支持或已退役旧令牌的站点自动记 sysTokenUnsupported 静默跳过 */
  async function autoFetchNewApiSystemToken(st) {
    if (!st || !st.webLogin) return false;
    var fam = stationFamily(st);
    if (fam !== 'newapi' && st.type !== 'newapi') return false;
    var cred = getCred(st) || {};
    if (cred.token || cred.sysTokenUnsupported) return false;
    var uid = cred.userId || cred.webUserId;
    if (!uid) return false;
    var lastTry = Number(cred.sysTokenTriedAt) || 0;
    if (lastTry && Date.now() - lastTry < 6 * 3600 * 1000) return false;
    cred.sysTokenTriedAt = Date.now();
    setCred(st, cred);
    try {
      var base = siteOrigin(st);
      var fetcher = stationFetcher(st);
      var headers = {};
      attachNewApiUser(headers, st, uid);
      if (cred.webAccessToken) headers['Authorization'] = 'Bearer ' + cred.webAccessToken;
      var res = await fetcher(base + '/api/user/token', { method: 'GET', headers: headers, timeoutMs: 7000 });
      if (!res) return false;
      var rawT = String(res.text || '');
      if (res.status === 404 || res.status === 405 || /ACCESS_TOKEN_LEGACY_RETIRED|disabled|not supported|不支持/i.test(rawT)) {
        var cUns = getCred(st) || {};
        cUns.sysTokenUnsupported = true;
        setCred(st, cUns);
        return false;
      }
      if (!res.ok) return false;
      var j = parseJsonSafe(rawT);
      var tok = (j && j.success !== false && typeof j.data === 'string') ? j.data.trim() : '';
      if (tok.length >= 16 && tok.length <= 256 && !/\s/.test(tok)) {
        var cOk = getCred(st) || {};
        if (!cOk.token) {
          cOk.token = tok;
          cOk.tokenAuto = true;
          if (!cOk.userId) cOk.userId = String(uid);
          delete cOk.sysTokenUnsupported;
          setCred(st, cOk);
          pushLocalDiag('token', st.name, 200, '已自动绑定系统访问令牌，后续免 Cookie 长效保活', 'INFO');
          return true;
        }
      }
    } catch (eSysTok) {}
    return false;
  }

  async function runPostLoginChain(st) {
    if (!st || chainRunning[acctKeyOf(st)]) return;
    var ak = acctKeyOf(st);
    var stId = st.id;
    var acctId = (st._acctRef && st._acctRef.id) || (activeAcctOf(st) && activeAcctOf(st).id) || 'default';
    var cred0 = getCred(st) || {};
    if (!hasSessionCred(cred0)) return;
    var meta0 = keyMetaOf(cred0);
    var complete = keysOf(cred0).length > 0 &&
      meta0.some(function (m) { return m && m.state === 'ok'; }) &&
      !!st.live && !!(st.models && st.models.length);
    if (complete && !st.chainStale) return;
    chainRunning[ak] = true;
    try {
      var wait = 0;
      while ((refreshing || connBatch.running || keyBatch.running || ckBatch.running) && wait < 120) {
        await sleepMs(500);
        wait++;
      }
      var curSt = byId(stId);
      if (!curSt) return;
      var curAc = ensureAccounts(curSt).find(function (a) { return a.id === acctId; });
      if (!curAc) return;
      var runner = makeAcctRunner(curSt, curAc);
      if (!keysOf(getCred(runner) || {}).length) {
        /* 静默链可能正在取钥（autoKeyTried 已占坑）：先等它落表，
           等到了就不再打第二次列表接口；等不到（失败会撤占坑）
           才自己取 */
        var kw = 0;
        while (autoKeyTried[ak] && !keysOf(getCred(runner) || {}).length && kw < 20) {
          await sleepMs(500);
          kw++;
        }
      }
      if (!byId(stId)) return;
      if (!keysOf(getCred(runner) || {}).length) {
        /* 与静默链共用占坑：这边跑过，那边不再重复打列表接口 */
        autoKeyTried[ak] = true;
        var r = await autoFetchKeys(runner);
        noteAutoKeyResult(runner, r);
        if (isAuthFailResult(r)) delete autoKeyTried[ak];
      }
      if (!byId(stId)) return;
      curSt = byId(stId);
      curAc = curSt ? ensureAccounts(curSt).find(function (a) { return a.id === acctId; }) : null;
      if (!curSt || !curAc) return;
      var hadAppCleanup = runner.appCleanupPending;
      runner = makeAcctRunner(curSt, curAc);
      if (hadAppCleanup) runner.appCleanupPending = hadAppCleanup;
      await refreshStation(runner);
      try { await autoFetchNewApiSystemToken(runner); } catch (eAtP) {}
      var cred1 = getCred(runner) || {};
      var meta1 = keyMetaOf(cred1);
      var doneNow = keysOf(cred1).length > 0 &&
        meta1.some(function (m) { return m && m.state === 'ok'; }) &&
        !!runner.live && !!(runner.models && runner.models.length);
      if (doneNow) { runner.chainStale = false; }
      if (byId(stId)) {
        commitAcctRunner(runner);
        saveStations();
        syncStationBgUi(stId);
      }
    } catch (e) {
      /* 链内失败不冒泡：各步自己的留痕已在（见段头注）。
         F2（Q7）：autoFetchKeys 真抛错时它占的 autoKeyTried 坑
         必须在这里清掉——不清的话后续每次登录/入链都要在等钥
         循环里白等满 10 秒才放弃，是可复现的性能退化 */
      delete autoKeyTried[ak];
    } finally {
      delete chainRunning[ak];
    }
  }
  /* 密钥弹层「自动获取」钮：结果就地写在 kAutoMsg，四分支文案与
     fetchKeysViaSession 的分流一一对应，不编造 */
  var autoKeyBusy = false;
  async function autoFetchKeysManual() {
    var st = keyEditingId ? byId(keyEditingId) : null;
    if (!st || autoKeyBusy) return;
    var stId = st.id;
    var actA = activeAcctOf(st);
    if (typeof isAcctBanned === 'function' && isAcctBanned(st, actA)) {
      var msgB = document.getElementById('kAutoMsg');
      if (msgB) msgB.textContent = '该账号已被封禁，不执行自动获取密钥';
      tipMsg(acctDisplayName(st, actA) + ' · 该账号已被封禁');
      return;
    }
    if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, actA)) {
      var msgD = document.getElementById('kAutoMsg');
      if (msgD) msgD.textContent = '该账号已停用，请先启用后再自动获取密钥';
      tipMsg(acctDisplayName(st, actA) + ' · 该账号已停用，请先启用后再自动获取密钥');
      return;
    }
    var runner = makeAcctRunner(st, actA);
    autoKeyBusy = true;
    var btn = document.getElementById('kAutoBtn');
    var msg = document.getElementById('kAutoMsg');
    if (btn) btn.disabled = true;
    if (msg) msg.textContent = '正在用登录态读取密钥列表…';
    try {
      var r = await autoFetchKeys(runner);
      noteAutoKeyResult(runner, r);
      if (byId(stId)) commitAcctRunner(runner);
      if (r.kind === 'ok') {
        if (r.added) {
          /* v2.5.0 互补（Q-②）：保存成功≠钥可用——入库后模型验证一把
             都没通过时必须追加如实提示，别让「已保存」先行误导（拿到的
             可能是二开/老版本站的非标准掩码，被误判成完整钥） */
          var metaNow = keyMetaOf(getCred(runner) || {});
          var anyOk = metaNow.some(function (m) { return m && m.state === 'ok'; });
          if (msg) msg.textContent = anyOk
            ? '已获取 ' + r.added + ' 把密钥并保存，模型列表已按新密钥刷新'
            : '已获取 ' + r.added + ' 把密钥并保存，但一把都没能确认可用，可能不是有效密钥，请核对' +
              /* v2.5.2：拼上最后一次验证的站方回音（HTTP 状态＋原话） */
              (r.verifyEcho ? ' · ' + r.verifyEcho : '');
        } else {
          if (msg) msg.textContent = '站里的密钥都已在列表里，没有新增';
        }
        tipMsg(r.added ? ('已自动获取 ' + r.added + ' 把密钥') : '密钥已齐全');
      } else if (isAuthFailResult(r)) {
        /* v2.5.0 互补（Q-⑦a）：401/403 单给可操作的话，不裸露 HTTP 码 */
        if (msg) msg.textContent = AUTO_KEY_AUTH_TEXT;
      } else if (r.kind === 'masked') {
        if (msg) msg.textContent = '该站只返回掩码，拿不到完整密钥，请手动粘贴';
      } else if (r.kind === 'empty') {
        /* v2.5.3（用户点名）：纯获取口径——账号里没建好钥就跳
           过，文案与批量同词；本版无 App 内建钥入口 */
        if (msg) msg.textContent = '未检测到密钥 · 已跳过';
      } else {
        if (msg) msg.textContent = '没读到密钥列表 · ' + (r.why || '接口异常');
      }
    } catch (e) {
      if (msg) msg.textContent = '没读到密钥列表 · 网络错误';
    }
    autoKeyBusy = false;
    if (btn) btn.disabled = false;
    renderKeyList();
    syncStationBgUi(stId);
  }
  /* ================= v2.5.1 一键获取密钥（总览手动按钮） =================
     把密钥弹层里的单站「自动获取」升成总览一键批量：逐站串行——
     没登录态（凭据区无 sessionOk/webToken）的站不发请求、直接标
     「未登录」、钥表纹丝不动；已登录的走统一链（API 取钥→逐把
     模型验证→New API 系网页复制流兜底），落账按替换口径：验证
     通过的钥整表替换旧表（详见 finishReplaceChain），一把都没
     通过则不动原表、结果行如实报「获取到但未能确认可用」。结果逐
     站落进统一弹窗（进度条按站推进，401/403 用既有「登录状态已
     失效」文案）。不自动创建——创建仍留在密钥弹层里逐站点（替
     用户在站里新建密钥须逐次明示）。手动唯一：fetchAllKeys 只许
     被总览「一键获取密钥」按钮的 onclick 调用，不挂自动刷新/
     首开链/签到链任何一处。 */
  var keyBatch = { running: false, per: {} };
function renderKeysList() {
  var el = document.getElementById('keysList');
  if (!el) return;
  var rows = buildBatchAcctRows();
  var taskRows = rows.filter(function (r) { return !r.head; });
  var sig = rows.map(function (r) { return r.key + ':' + r.label + (r.head ? '/h' : ''); }).join('|');
  if (el.getAttribute('data-ids') !== sig) {
    el.innerHTML = rows.map(function (r) {
      if (r.head) return '<div class="ck-row head">' + ckRowShell(r.label) + '</div>';
      return '<div class="ck-row' + (r.sub ? ' sub' : '') + '" data-rkey="' + esc(r.key) + '">' + ckRowShell(r.label) + '</div>';
    }).join('');
    el.setAttribute('data-ids', sig);
  }
  taskRows.forEach(function (r) {
    var row = el.querySelector('.ck-row[data-rkey="' + r.key + '"]');
    if (!row) return;
    var e = keyBatch.per[r.key];
    var right;
    if (!e) {
      right = '<span class="ck-st">等待中</span>';
    } else if (e.phase === 'doing') {
      right = '<span class="ck-st warn"><i class="mini-spin"></i>获取中…</span>';
    } else {
      right = '<span class="ck-st ' + (e.ok ? 'ok' : 'warn') + '" title="' + esc(e.text) + '">' + esc(e.text) + '</span>';
    }
    ckSetRight(row, right);
  });
  var sub = document.getElementById('keysSub');
  var totalN = taskRows.length;
  var doneN = taskRows.filter(function (r) { var e = keyBatch.per[r.key]; return e && e.phase === 'done'; }).length;
  if (sub) {
    sub.textContent = keyBatch.running
      ? ('已处理 ' + doneN + ' / ' + totalN)
      : '密钥获取结果';
  }
  var doingK = taskRows.filter(function (r) { return keyBatch.per[r.key] && keyBatch.per[r.key].phase === 'doing'; })[0];
  var ratio = totalN ? (doneN / totalN) : 0;
  var pf = document.getElementById('keysProgFill');
  var pp = document.getElementById('keysProgPct');
  var pl = document.getElementById('keysProgLabel');
  if (pp) pp.textContent = Math.round(ratio * 100) + '%';
  if (pl) pl.textContent = keyBatch.running
    ? (doingK ? ('正在获取：' + doingK.fullName + '（' + doneN + '/' + totalN + '）') : ('已处理 ' + doneN + ' / ' + totalN))
    : ('获取完成 · 共 ' + totalN + ' 项');
  if (pf) {
    var _kbTf = 'scaleX(' + (keyBatch.running ? Math.max(0.06, ratio) : ratio) + ')';
    var _kbChg = pf.style.transform !== _kbTf;
    if (_kbChg) pf.style.transform = _kbTf;
    pf.classList.toggle('active', !!keyBatch.running);
    pf.classList.toggle('done', !keyBatch.running && ratio >= 1);
    if (_kbChg) pulseBarTrack(pf);
  }
  var ksb = document.getElementById('keysFootStopBtn');
  var krb = document.getElementById('keysFootReBtn');
  if (ksb) ksb.style.display = keyBatch.running ? '' : 'none';
  if (krb) krb.style.display = keyBatch.running ? 'none' : '';
}

  function openKeysOverlay() {
    layerPush('keys');
    renderKeysList();
    var ov = document.getElementById('keysOverlay');
    ov.classList.add('open');
    staggerModalRows(ov, '.ck-row');
  }
  function closeKeysOverlay() {
    document.getElementById('keysOverlay').classList.remove('open');
    layerPop('keys');
  }
  function stopKeysBatch() {
    if (!keyBatch.running) return;
    keyBatch.stop = true;
    if (keyBatch.abort) keyBatch.abort.stop();
    cancelNativeActiveOps({ webAct: false, http: true, exclude: 'keys' });
    buildBatchAcctRows().forEach(function (r) {
      if (r.head) return;
      var e = keyBatch.per[r.key];
      if (!e || e.phase === 'doing') keyBatch.per[r.key] = { phase: 'done', ok: false, text: '已停止' };
    });
    renderKeysList();
    tipMsg('已停止获取密钥');
  }
  async function fetchAllKeys() {
    if (keyBatch.running) { openKeysOverlay(); return; }
    if (isAnyModalOpen()) return;
    if (refreshing) { tipMsg('正在刷新中 · 稍等再获取'); return; }
    if (ckBatch.running) { tipMsg('正在签到中 · 稍等再获取'); return; }
    if (connBatch.running) { tipMsg('正在批量检测中 · 稍等再获取'); return; }
    if (modelsBatch.running) { tipMsg('正在拉取模型 · 稍等再获取'); return; }
    if (reloginBatch.running) { tipMsg('正在重登恢复 · 稍等再获取'); return; }
    if (anyCkSingleRunning() || anyRefreshOneRunning()) { tipMsg('单站任务进行中 · 稍等再获取'); return; }
    var ctl = makeBatchAbort();
    keyBatch = { running: true, stop: false, abort: ctl, per: {} };
    openKeysOverlay();
    var addedTotal = 0;
    var taskRows = buildBatchAcctRows().filter(function (r) { return !r.head; });
    try {
      await runAcctTasksByStationPool(taskRows, 5, async function (tr) {
        var st = tr.st, acct = tr.acct, rk = tr.key;
        if (ctl.stopped) {
          keyBatch.per[rk] = { phase: 'done', ok: false, text: '已停止' };
          renderKeysList();
          return;
        }
        if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, acct)) {
          keyBatch.per[rk] = { phase: 'done', ok: false, text: '已停用 · 跳过' };
          renderKeysList();
          return;
        }
        var vst = makeAcctRunner(st, acct);
        var cred = getCred(vst) || {};
        if (!cred.sessionOk && !cred.webToken) {
          keyBatch.per[rk] = { phase: 'done', ok: false, text: '未登录 · 先去详情页登录' };
          renderKeysList();
          return;
        }
        keyBatch.per[rk] = { phase: 'doing' };
        renderKeysList();
        var r;
        try { r = await ctl.race(autoFetchKeys(vst, { replace: true })); }
        catch (e) { r = { kind: 'fail', why: '网络错误' }; }
        if (r === BATCH_ABORTED || ctl.stopped) {
          keyBatch.per[rk] = { phase: 'done', ok: false, text: '已停止' };
          renderKeysList();
          return;
        }
        noteAutoKeyResult(vst, r);
        commitAcctRunner(vst);
        if (r.kind === 'ok' && r.replaced) {
          addedTotal += r.verified || 0;
          keyBatch.per[rk] = { phase: 'done', ok: true, text: '密钥获取成功 · 已替换 ' + r.verified + ' 把' };
        } else if (r.kind === 'badkeys') {
          keyBatch.per[rk] = { phase: 'done', ok: false,
            text: '获取到但未能确认可用 · 原密钥已保留' + (r.echo ? ' · ' + r.echo : '') };
        } else if (r.kind === 'ok') {
          keyBatch.per[rk] = { phase: 'done', ok: true, text: '密钥已有 · 未新增' };
        } else if (isAuthFailResult(r)) {
          keyBatch.per[rk] = { phase: 'done', ok: false, text: AUTO_KEY_AUTH_TEXT };
        } else if (r.kind === 'masked') {
          keyBatch.per[rk] = { phase: 'done', ok: false, text: '只返回掩码 · 拿不到完整密钥' };
        } else if (r.kind === 'empty') {
          keyBatch.per[rk] = { phase: 'done', ok: false, text: '未检测到密钥 · 已跳过' };
        } else {
          keyBatch.per[rk] = { phase: 'done', ok: false, text: '获取失败 · ' + (r.why || '接口异常') };
        }
        renderKeysList();
      });
    } finally {
      keyBatch.running = false;
      keyBatch.abort = null;
      renderAll(null);
      renderKeysList();
    }
    if (ctl.stopped) return;
    tipMsg(addedTotal
      ? ('一键获取完成 · 共 ' + addedTotal + ' 把密钥获取成功')
      : '一键获取完成 · 结果看清单');
  }

  /* ---------- 会话读数自动判型（v2.2.2） ----------
     系统归属未确认的站（典型：casa 前端被 Cloudflare 挡住扒不到），会话模式下
     两组接口都试：New API 组与 Sub2API 组。顺序：已记住的 adapterResolved 优先，
     其次类型提示（webview 型 → Sub2 先；其余 → New API 先）。哪组先通就把
     adapterResolved 记进站点数据（随清单持久化），下次直连通的那组；
     详情页的类型标注仍是用户选的，不动。两组都失败才算失败：任一组给出
     「端点存在但拒绝登录（401/403）」时以它为准；全是 404（端点家族不存在）
     时报第一组的错误，详情页带具体路径＋状态（见 lastFail）。 */
  async function fetchSessionAuto(st, cred, opts) {
    var knownApiFam = (st.adapterResolved === 'newapi' || st.adapterResolved === 'sub2' || st.adapterResolved === 'voapi') ? st.adapterResolved : null;
    var hint = st.adapterResolved || (st.type === 'webview' ? 'sub2' : 'newapi');
    var order = hint === 'sub2' ? ['sub2', 'newapi', 'voapi', 'generic']
      : hint === 'voapi' ? ['voapi', 'newapi', 'sub2', 'generic']
      : hint === 'generic' ? ['generic', 'newapi', 'sub2', 'voapi']
      : ['newapi', 'sub2', 'voapi', 'generic'];
    var firstErr = null, loginErr = null;
    for (var i = 0; i < order.length; i++) {
      var g = order[i];
      if (g === 'generic' && knownApiFam && firstErr && !firstErr.familyAbsent) {
        break;
      }
      try {
        var effOpts = (g === 'generic' && knownApiFam) ? Object.assign({}, opts || {}, { noWebOnlyFallback: true }) : opts;
        var live = (g === 'newapi')
          ? await fetchNewApi(st, cred, true, effOpts)
          : (g === 'sub2') ? await fetchSub2(st, cred, effOpts)
          : (g === 'voapi') ? await fetchVoapi(st, cred, effOpts)
          : await fetchGenericWeb(st, cred, effOpts);
        if (g === 'generic' && live && live.webOnly && (knownApiFam || loginErr)) {
          throw loginErr || firstErr || new Error('接口短暂不可达');
        }
        if (!(g === 'generic' && live && live.webOnly) && st.adapterResolved !== g) {
          st.adapterResolved = g;
        }
        return live;
      } catch (e) {
        if (e && e.accountBanned) throw e;
        if (isDnsError(e)) throw e;
        /* v4.0.87：已知家族撞 WAF 盾且离屏页读已试过一次，不再逐家族
           重复烧盾，直接报接口异常 */
        if (e && e.waf && knownApiFam === g) throw e;
        if (e && e.needLogin && !e.familyAbsent && st.adapterResolved === g) throw e;
        if (e && e.needLogin) {
          if (!loginErr || (loginErr.familyAbsent && !e.familyAbsent)) loginErr = e;
        }
        else if (!firstErr) firstErr = e;
      }
    }
    if (loginErr && !loginErr.familyAbsent) throw loginErr;
    throw firstErr || loginErr || new Error('接口异常');
  }

  /* 单站刷新：返回 'ok' / 'error' / 'needlogin' / 'skip'（无可拉方式）。
     取数优先级：New API 令牌（填了才走）→ Web 登录会话 → 模型列表（有 Key 才拉）。 */
  /* P1 旧余额假更新：回填旧余额必须带 balanceAt 且不刷新 updatedAt 冒充刚更新 */
  function carryStaleLive(live, prev) {
    if (!live || !prev) return live;
    if (live.balance == null && prev.balance != null) {
      live.balance = prev.balance;
      live.balanceStale = true;
      live.balanceAt = prev.balanceAt || prev.updatedAt || 0;
    } else if (live.balance != null) {
      live.balanceStale = false;
      live.balanceAt = Date.now();
    }
    if (!live.keyQuota && prev.keyQuota) {
      live.keyQuota = prev.keyQuota;
      live.keyQuotaStale = true;
    }
    return live;
  }
  function stampLiveUpdated(live, prev) {
    if (!live) return;
    var onlyStale = live.balanceStale && live.todayCost == null && live.totalCost == null;
    live.updatedAt = (onlyStale && prev && prev.updatedAt) ? prev.updatedAt : Date.now();
  }
  async function refreshStation(st, opts) {
    var fastMode = !!(opts && opts.fast);
    var startSessionAt = Number((getCred(st) || {}).sessionAt) || 0;
    var isAborted = function () { return !!(opts && ((opts.abortCtl && opts.abortCtl.stopped) || (typeof opts.isStopped === 'function' && opts.isStopped()))); };
    if (isAborted()) return 'skip';
    var cred = getCred(st) || {};
    var attempted = false;
    var okData = false;
    /* v2.5.3 货币 status 枪改为与主链并行（v238 性能守卫）：在
       刷新开头就把公开 status 读数发出去（条件与收尾兜底一致），
       收尾只 await 这支已在途的 promise——每刷必读的口径不变，
       但不再串行叠加一轮往返时长 */
    var statusP = null;
    if (stationFamily(st) !== 'sub2' && stationFamily(st) !== 'voapi' &&
        !(st._statusAt && Date.now() - st._statusAt < 60000)) {
      statusP = (async function () {
        try {
          var cres = await bridgeFetch(siteOrigin(st) + '/api/status', { timeoutMs: 5000 });
          noteServerDate(st, cres); /* v2.5.4：公开 status 枪同样留服务器日期 */
          if (cres && cres.ok) {
            var cj = parseJsonSafe(cres.text);
            if (cj) applyStatusData(st, cj.data || cj);
          }
        } catch (e) {}
      })();
    }
    var _acctUsageOff = typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, st._acctRef || activeAcctOf(st));
    /* v3.9.19 并行提速：有 API Key、未停用且非快刷时，/v1/models 走纯 Key 通道，提前并行发车省去一整轮 RTT */
    var earlyModelsP = (!fastMode && !_acctUsageOff && callKeysOf(cred, st).length)
      ? fetchModels(st, cred).catch(function () { return null; })
      : null;
    /* v2.2.1：双路错误分开记，详情页分开显示，不许后一路覆盖前一路的原因 */
    st.tokenError = null;
    st.sessionError = null;
    var sessionNeedLogin = false;
    var dnsAborted = false;
    /* 1) New API / Veloera 系统访问令牌（手动填写或登录后自动绑定，免 Cookie 长期保活） */
    var tokUid0 = cred.userId || cred.webUserId;
    var canUseSysTok = !!(cred.token && tokUid0 && (st.type === 'newapi' || stationFamily(st) === 'newapi'));
    if (canUseSysTok) {
      attempted = true;
      try {
        st.live = await fetchNewApi(st, cred, false, opts);
        st.live.updatedAt = Date.now();
        if (st.live.balance != null) { st.live.balanceStale = false; st.live.balanceAt = st.live.updatedAt; }
        if (st.live && st.live.todayCost != null && isFinite(Number(st.live.todayCost)) && Number(st.live.todayCost) > 0.0001 && typeof syncServerTodayCostToSpendLedger === 'function') {
          try { syncServerTodayCostToSpendLedger(st, Number(st.live.todayCost)); } catch (eSp1) {}
        }
        if (st.live && st.live.balance != null && !st.live.balanceStale) {
          applyBalanceDeltaCheckinRecognition(st, st.live.balance, opts);
        }
        st.state = 'ok';
        okData = true;
        st.lastFail = null;
        st.lastOkTransport = 'token';
        syncAcctLoginState(st, 'valid', { skipCred: true, via: '访问令牌', text: cred.tokenAuto ? '系统访问令牌长效保活' : '访问令牌有效' });
      } catch (e) {
        if (e && e.accountBanned) {
          syncAcctLoginState(st, 'banned', { skipCred: true, reason: e.banReason || '账号已被封禁' });
        } else {
          var eTokSt = Number((e && (e.httpStatus || e.status)) || 0);
          var eTokTxt = String((e && (e.rawText || e.info || e.message)) || '');
          var isTokRetired = !!(e && e.legacyRetired) || /ACCESS_TOKEN_LEGACY_RETIRED/i.test(eTokTxt);
          if (cred.tokenAuto && (isTokRetired || eTokSt === 401 || eTokSt === 403)) {
            delete cred.token;
            delete cred.tokenAuto;
            if (isTokRetired) cred.sysTokenUnsupported = true;
            setCred(st, cred);
            pushLocalDiag('token', st.name, eTokSt || 401, isTokRetired ? '站点已退役旧版访问令牌，自动回退会话刷新' : '自动访问令牌失效，自动回退会话刷新', 'INFO');
          }
          st.tokenError = (e && e.message) || '读取失败';
          if (!st.webLogin) {
            st.lastFail = (e && e.info) || (e && e.message) || null;
            st.state = 'error';
          }
        }
      }
    }
    /* 2) Web 登录会话（全站通用；归属未定的站自动判型，见 fetchSessionAuto） */
    /* v4.0.90：密钥/令牌直连账号（从未登录过）不走会话路，
       不许把状态打成 needlogin 挡模型调用；登录过的站照旧 */
    var directOnly = callKeysOf(cred).length && !cred.sessionAt && !hasSessionCred(cred);
    if (!okData && st.webLogin && !directOnly) {
      var hasSub2Ref = stationFamily(st) === 'sub2' && !st.sub2NoRefresh && !!cred.webRefresh;
      var hasSavedCookieMat = !!(cred.webHasCookie || cred.sessionAt);
      var lastDropProbeAt = Number(st._lastDroppedCookieProbeAt) || 0;
      var allowPeriodicCookieProbe = hasSavedCookieMat && (Date.now() - lastDropProbeAt > 10 * 60 * 1000);
      var skipDropped = !!(opts && opts.skipDroppedSession && !cred.sessionOk && !cred.webToken && !cred.webAccessToken && !hasSub2Ref && !probeHitsByStation[acctKeyOf(st)] && !allowPeriodicCookieProbe);
      if (!skipDropped && allowPeriodicCookieProbe) {
        st._lastDroppedCookieProbeAt = Date.now();
        if (!hasSameOriginPeer(st) && typeof switchNativeAcctSession === 'function') switchNativeAcctSession(st);
      }
      if (skipDropped) {
        if (cred.sessionAt || st.reloginBlock || !keysOf(cred).length) {
          attempted = true;
          sessionNeedLogin = true;
          syncAcctLoginState(st, 'expired', { skipCred: true, text: '登录已失效' });
        }
      } else {
        attempted = true;
        st._sessionVia = null;
        try {
          var prevLive = st.live;
          var live2 = await fetchSessionAuto(st, cred, opts);
          carryStaleLive(live2, prevLive);
          st.live = live2;
          stampLiveUpdated(st.live, prevLive);
          if (live2 && live2.todayCost != null && isFinite(Number(live2.todayCost)) && Number(live2.todayCost) > 0.0001 && typeof syncServerTodayCostToSpendLedger === 'function') {
            try { syncServerTodayCostToSpendLedger(st, Number(live2.todayCost)); } catch (eSp2) {}
          }
          if (live2 && live2.balance != null && !live2.balanceStale) {
            applyBalanceDeltaCheckinRecognition(st, live2.balance, opts);
          }
          okData = true;
          st.lastOkTransport = (st._sessionVia === 'webview' || st._sessionVia === 'probe')
            ? 'webview' : 'session';
          syncAcctLoginState(st, 'valid', {
            skipCred: true,
            via: st.lastOkTransport === 'webview' ? '网页会话' : '会话直连',
            text: '登录态有效'
          });
          var c2 = getCred(st) || {};
          if (!c2.sessionOk) {
            c2.sessionOk = true; setCred(st, c2);
            maybeAutoFetchKeys(st);
          }
        } catch (e) {
          if (e && e.accountBanned) {
            syncAcctLoginState(st, 'banned', { skipCred: true, reason: e.banReason || '账号已被封禁' });
            pushLocalDiag('refresh', st.name, 403, '检测到账号已被封禁：' + (e.banReason || ''), 'WARN');
          } else if (e && e.needLogin) {
            var c3 = getCred(st) || {};
            var curSessionAt = Number(c3.sessionAt) || 0;
            if (curSessionAt > startSessionAt && hasSessionCred(c3)) {
              /* 并发保护：本次旧刷新请求发出后该账号已重新登录成功，直接丢弃过期 needlogin 且不污染 lastFail */
              return 'skip';
            }
            var _rawNeedFail = (e && e.info) || (e && e.message) || '';
            st.lastFail = _rawNeedFail
              ? (_rawNeedFail + ' · 请检查网络/代理后点击「重新登录」恢复')
              : '登录态已过期（401）· 请点击「重新登录」恢复';
            sessionNeedLogin = true;
            syncAcctLoginState(st, 'expired', { skipCred: true, lastFail: st.lastFail, text: '登录已失效' });
            if (c3.sessionOk) {
              c3.sessionOk = false; setCred(st, c3);
              delete autoKeyTried[acctKeyOf(st)];
            }
          } else {
            var _rawNetFail = (e && e.info) || (e && e.message) || '';
            if (/超时|timeout|webfetch|failed to fetch|网络错误|err_connection|人机盾|502|503/i.test(String(_rawNetFail))) {
              st.lastFail = _rawNetFail + ' · 可能代理线路较慢或命中人机盾，请切换代理节点或点「重新登录」过盾后重试';
            } else {
              st.lastFail = _rawNetFail || null;
            }
            if (isDnsError(e)) dnsAborted = true;
            st.sessionError = (e && e.message) || '读取失败';
            if (st.state !== 'error') st.state = 'error';
            var _isWafRef = !!(e && e.waf) || /人机盾|cloudflare/i.test(String(_rawNetFail));
            syncAcctLoginState(st, _isWafRef ? 'waf' : 'net', { skipCred: true });
            if (!dnsAborted) {
              pushLocalDiag('refresh', st.name, 0, '会话读取异常: ' + (st.lastFail || st.sessionError), 'WARN');
            }
          }
        }
      }
    }
    /* 3) 模型列表（该站自己的 Key）——重读凭据：第 2 步可能刚清掉坏令牌，
       不能拿开头捕获的旧对象去拉（旧对象写回会复活坏令牌，见 fetchModels 注） */
    var cred3 = getCred(st) || {};
    var forceBal = !!(opts && opts.forceBalance);
    if (!dnsAborted && !_acctUsageOff && callKeysOf(cred3, st).length && (!(fastMode && okData) || (forceBal && !(st.live && st.live.balance != null)))) {
      if (!forceBal) {
        var models = earlyModelsP ? await earlyModelsP : await fetchModels(st, cred3);
        if (isAborted()) return 'skip';
        if (models && models.length) applyStationModelsCatalog(st, models, { complete: true, source: 'key' });
        if (!attempted) { attempted = true; okData = !!(models && models.length); st.state = okData ? 'ok' : 'error'; }
        else if (models && models.length && !sessionNeedLogin) { okData = true; st.state = 'ok'; }
        var _bmRef = billingModeOf(st);
        if (okData && (_bmRef === 'payg' || _bmRef === 'unmetered')) {
          if (!st.live) st.live = { balance: null, totalCost: null, requests: null, todayCost: null, sess: null, cumMissing: true };
          st.live.unmetered = true;
          st.live.updatedAt = Date.now();
        }
      }
      /* v2.5.2 钥通道落账：验钥结论已并进 keyMeta（applyKeyChannels
         内部处理）；余额两口径在这里落 live——钱包只在 live 缺钱
         包时补位（会话/JWT 已读到的钱包纹丝不动），钥额度独立存
         live.keyQuota，今日/累计同理只填空缺（JWT 通道为准、
         钥通道兜底）。通道全灭/无结论则什么都不落、维持旧口径。
         节流（与 v2.3.8 暖缓存提速口径和解）：钥通道只在「还没验
         过任何钥」或「本次刷新没读到会话/JWT 钱包」时才打——已
         有结论且会话能喂数的站，后续刷新不再每刷必打（白白给
         全刷时长加请求）；纯钥通道喂数的站（无会话读数）仍每刷
         必打、数据不过夜。地址变更作废会清 keyMeta，届时自动
         恢复每刷必打直到重新落定 */
      var metaNow = keyMetaOf(getCred(st) || {});
      var hasVerdict = metaNow.some(function (m) { return m && m.state; });
      var sessionFed = !!(st.live && st.live.balance != null);
      var kcStale = !st.kcStamp || (Date.now() - st.kcStamp > 30 * 60 * 1000);
      if (forceBal || !hasVerdict || !sessionFed || kcStale) try {
        var kc = await applyKeyChannels(st, getCred(st) || {});
        if (kc) st.kcStamp = Date.now();
        if (kc && kc.verdict === 'ok') {
          if (!st.live) {
            st.live = { balance: null, totalCost: null, requests: null,
                        todayCost: null, sess: null, cumMissing: true };
          }
          if (kc.nativeCurrency) {
            st.nativeCurrency = kc.nativeCurrency;
            if (st._parentSt && st._parentSt !== st) st._parentSt.nativeCurrency = kc.nativeCurrency;
          }
          if (kc.wallet != null && (st.live.balance == null || st.live.balanceStale || kc.nativeCurrency)) {
            st.live.balance = kc.wallet;
            st.live.balanceStale = false;
            st.live.balanceAt = Date.now();
            applyBalanceDeltaCheckinRecognition(st, kc.wallet, opts);
          }
          if (kc.grantedBal != null) st.live.grantedBal = kc.grantedBal;
          if (kc.toppedUpBal != null) st.live.toppedUpBal = kc.toppedUpBal;
          if (st.live.todayCost == null && st.live.totalCost == null) {
            if (kc.todayCost != null) st.live.todayCost = kc.todayCost;
            if (kc.totalCost != null) st.live.totalCost = kc.totalCost;
          }
          if (kc.keyQuota) st.live.keyQuota = kc.keyQuota;
          if (st.live.balance != null || st.live.keyQuota) {
            st.live.updatedAt = Date.now();
            /* v3.9.5 根因修复：Web 登录会话明确 401/403 掉线时，钥额度
               绝不许把 st.state 覆盖成 ok（否则重登校验误判已登录、详情页
               假报实时数据并隐藏掉线原因） */
            if (!okData && !sessionNeedLogin) { okData = true; st.state = 'ok'; }
          }
        }
      } catch (e) {}
    }
    /* v2.5.3 货币每刷必读（真机定点）：币种字段（quota_display_
       type/usd_exchange_rate/custom_*）此前只搭在两条顺风车上——
       fetchNewApi 的 status 路被「换算率当日缓存」跳过、钥通道的
       quotaUnitFor 被 kcStamp 30 分钟节流挡住——存量站在升级当日
       两条都跳过时，dispType 永远落不了地（murk 真机：status 明明
       回 CNY＋7.3，App 仍按 $ 显示）。改规矩：每次 refreshStation
       收尾都保证 status 被真读过一次——本轮已读（_statusAt 在
       60 秒内，fetchNewApi/quotaUnitFor 任一读过都算）就不重复
       发；没读过就补一枪公开 status（失败静默、币种维持旧缓存）。
       Sub2/VoAPI 不走 status 口径（Sub2 恒 USD、VoAPI 读其
       currency 字段），不发这枪 */
    if (statusP) { try { await Promise.race([statusP, sleepMs(2500)]); } catch (e) {} }
    if (isAborted()) return 'skip';
    if (okData && st.live && st.live.todayCost != null && isFinite(Number(st.live.todayCost)) && Number(st.live.todayCost) > 0.0001) {
      if (typeof syncServerTodayCostToSpendLedger === 'function') {
        try { syncServerTodayCostToSpendLedger(st, Number(st.live.todayCost)); } catch (eSp) {}
      }
    }
    if (okData && st.live && st.live.balance != null && !st.live.balanceStale) {
      var cW = getCred(st) || {};
      noteDailyBalanceWitness(st, st.live.balance, { fromAuthenticatedRefresh: !!(st.webLogin && (cW.sessionOk || cW.webToken || cW.webAccessToken)), skipCheckinMark: !!(opts && opts.skipCheckinMark) });
    }
    st.hasCred = computeHasCred(st);
    if (!st._isRunner) saveStations();
    recomputeDailySummary();
    if (!attempted) return 'skip';
    if (sessionNeedLogin && !okData) return 'needlogin';
    if (okData) return 'ok';
    return st.state === 'needlogin' ? 'needlogin' : 'error';
  }
  function acctRefreshable(st, a) {
    if (typeof isAcctBanned === 'function' && isAcctBanned(st, a)) return false;
    var c = getCredFor(st, a);
    return !!((((st.type === 'newapi' || stationFamily(st) === 'newapi') && c && c.token && (c.userId || c.webUserId))) ||
               (c && callKeysOf(c, st).length) ||
               (st.webLogin && c && (c.sessionOk || c.webToken || c.webAccessToken || c.webRefresh || c.webHasCookie || c.sessionAt)));
  }
  function refreshTargets() {
    return stations.filter(function (st) {
      syncActiveToAccount(st);
      return ensureAccounts(st).some(function (a) { return acctRefreshable(st, a); });
    });
  }
  async function refreshStationAllAccounts(st, onAcctDone, opts) {
    var shouldStop = function () { return !!(opts && ((opts.abortCtl && opts.abortCtl.stopped) || (typeof opts.isStopped === 'function' && opts.isStopped()))); };
    if (shouldStop() || !st || !byId(st.id)) return 'skip';
    syncActiveToAccount(st); var accts = ensureAccounts(st);
    if (accts.length <= 1) {
      var a0 = accts[0]; if (!a0 || !acctRefreshable(st, a0)) { if (onAcctDone && a0) onAcctDone(st, a0, 'skip'); return 'skip'; }
      if (isAcctCheckinBusy(st, a0)) { if (onAcctDone) onAcctDone(st, a0, 'skip'); return 'skip'; }
      var gen0 = (Number(a0._refGen) || 0) + 1; a0._refGen = gen0;
      var vst0 = makeAcctRunner(st, a0), r0 = 'error';
      try { r0 = await refreshStation(vst0, opts); } catch (e0) { r0 = 'error'; }
      if (shouldStop() || r0 === 'skip' || !byId(st.id) || a0._refGen !== gen0 || isAcctCheckinBusy(st, a0)) return 'skip';
      commitAcctRunner(vst0); if (onAcctDone) onAcctDone(st, a0, r0); return r0;
    }
    var anyOk = false, anyNeed = false, lastR = 'skip';
    for (var ai = 0; ai < accts.length; ai++) {
      if (shouldStop() || !byId(st.id)) return 'skip';
      var a = accts[ai]; if (!acctRefreshable(st, a)) continue;
      if (isAcctCheckinBusy(st, a)) { if (onAcctDone) onAcctDone(st, a, 'skip'); continue; }
      var genA = (Number(a._refGen) || 0) + 1; a._refGen = genA;
      var vst = makeAcctRunner(st, a), r = 'error';
      try { r = await refreshStation(vst, opts); } catch (e) { r = 'error'; }
      if (shouldStop() || r === 'skip' || !byId(st.id) || a._refGen !== genA || isAcctCheckinBusy(st, a)) return 'skip';
      commitAcctRunner(vst);
      if (r === 'ok') anyOk = true; else if (r === 'needlogin') anyNeed = true;
      lastR = r; if (onAcctDone) onAcctDone(st, a, r);
    }
    return anyOk ? 'ok' : (anyNeed ? 'needlogin' : lastR);
  }

  async function refreshOne(id) {
    var st = byId(id);
    if (!st) return;
    clearNewApiRefreshCooldown(st);
    var actA = activeAcctOf(st);
    var ak = acctKeyOf(st, actA);
    if (refreshOnes[ak]) return;
    if (isAcctCheckinBusy(st, actA)) { tipMsg('当前账号正在签到中 · 稍等再刷新'); return; }
    var vst = makeAcctRunner(st, actA);
    var cred = getCred(vst) || {};
    var canToken = (vst.type === 'newapi' || stationFamily(vst) === 'newapi') && cred.token && (cred.userId || cred.webUserId);
    if (!canToken && !callKeysOf(cred, vst).length && !vst.webLogin) {
      tipMsg('尚未接入 · 请在「编辑站点」填凭据或开启网页登录');
      return;
    }
    if (window.MuseBridge && typeof MuseBridge.clearDnsCache === 'function') {
      try { MuseBridge.clearDnsCache(); } catch (eDns1) {}
    }
    refreshOnes[ak] = true;
    var r = 'error';
    try {
      if (vst.webLogin && !canToken && !keysOf(cred).length && !hasSessionCred(cred)) {
        var rv0 = await kickAutoRelogin(true, { stId: st.id, acctId: actA.id });
        if (rv0.indexOf(ak) < 0) {
          vst.state = 'needlogin';
          commitAcctRunner(vst);
          if (byId(id)) {
            syncDetailInPlace(id);
            syncOverviewInPlace(true);
          }
          tipMsg(vst.reloginBlock ? (st.name + ' · 需本人重新登录')
            : (st.name + ' · 先点「登录」即可自动读取'));
          return;
        }
        vst = makeAcctRunner(st, actA);
      }
      var myRefGen = (Number(actA._refGen) || 0) + 1; actA._refGen = myRefGen;
      vst.state = 'loading'; commitAcctRunner(vst, { onlyFields: ['state'], skipShared: true });
      syncDetailInPlace(id); syncOverviewInPlace(true);
      r = await refreshStation(vst);
      if (byId(id) && actA._refGen === myRefGen && !isAcctCheckinBusy(st, actA)) commitAcctRunner(vst);
      if (r === 'needlogin') {
        var rv1 = await kickAutoRelogin(false, { stId: st.id, acctId: actA.id });
        if (rv1.indexOf(ak) >= 0) {
          vst = makeAcctRunner(st, actA);
          r = await refreshStation(vst);
          commitAcctRunner(vst);
        }
      }
    } finally {
      delete refreshOnes[ak];
      var stFin = byId(id);
      if (stFin) {
        var aFin = acctByIdExact(stFin, actA.id);
        if (aFin && aFin.state === 'loading') {
          aFin.state = aFin.live ? 'ok' : 'idle';
          if (stFin.activeAcctId === aFin.id) stFin.state = aFin.state;
          saveStations();
        } else if (stFin.state === 'loading') {
          stFin.state = stFin.live ? 'ok' : 'idle';
          saveStations();
        }
      }
    }
    if (!byId(id)) return;
    if (r === 'ok' && typeof touchAutoRefOk === 'function') touchAutoRefOk();
    clearStaleCkBatchEntry(st);
    syncStationBgUi(id);
    var pfx = acctDisplayName(st, actA) + ' · ';
    tipMsg(r === 'ok' ? (pfx + '已更新 · ' + fmtTime(Date.now()))
      : r === 'needlogin' ? (pfx + (vst.reloginBlock ? '需本人重新登录' : '登录已失效'))
      : (pfx + '接口异常 · 请稍后再试'));
  }


  var loginCheckingMap = {};
  async function checkStationLoginStatus(id) {
    var st = byId(id);
    if (!st) return;
    var actA = activeAcctOf(st);
    var ak = acctKeyOf(st, actA);
    if (loginCheckingMap[ak]) return;
    if (window.MuseBridge && typeof MuseBridge.clearDnsCache === 'function') {
      try { MuseBridge.clearDnsCache(); } catch (eD) {}
    }
    clearNewApiRefreshCooldown(st);
    loginCheckingMap[ak] = true;
    syncDetailInPlace(id);
    var vst = makeAcctRunner(st, actA);
    var cred = getCred(vst) || {};
    var disp = acctDisplayName(st, actA);
    var tip = '';
    var tipType = 'warn';
    try {
      if (vst.adapterResolved === 'generic' && vst.genStyle !== 'chatgpt2api' && vst.genStyle !== 'profile' && vst.genStyle !== 'webdom') {
        vst.adapterResolved = null;
        if (vst.genStyle === 'webonly') vst.genStyle = null;
      }
      var hasTokAuth = ((vst.type === 'newapi' || stationFamily(vst) === 'newapi') && cred.token && (cred.userId || cred.webUserId));
      var hasWebAuth = !!(vst.webLogin && (cred.sessionOk || cred.webToken || cred.webRefresh || cred.webAccessToken || hasNativeOriginCookies(vst)));
      if (!hasTokAuth && !hasWebAuth) {
        vst.state = vst.webLogin ? 'needlogin' : vst.state;
        vst.loginCheck = { state: 'expired', at: Date.now(), text: '本地无登录态，请先登录' };
        commitAcctRunner(vst);
        tip = disp + ' · 本地无登录态，请点下方「登录」';
        tipType = 'warn';
      } else {
        try {
          var liveNow = hasTokAuth
            ? await fetchNewApi(vst, cred, false, { skipCheckinMark: true })
            : await fetchSessionAuto(vst, cred, { noWebOnlyFallback: (vst.adapterResolved !== 'generic' && vst.genStyle !== 'webdom'), skipCheckinMark: true });
          var prevL = vst.live;
          carryStaleLive(liveNow, prevL);
          vst.live = liveNow;
          stampLiveUpdated(vst.live, prevL);
          if (liveNow && liveNow.balance != null && !liveNow.balanceStale) {
            applyBalanceDeltaCheckinRecognition(vst, liveNow.balance, { skipCheckinMark: true });
          }
          var viaLbl = hasTokAuth ? '访问令牌' : ((vst._sessionVia === 'webview' || vst._sessionVia === 'probe') ? '网页会话' : '会话直连');
          vst.lastOkTransport = hasTokAuth ? 'token' : (viaLbl === '网页会话' ? 'webview' : 'session');
          var cOk = getCred(vst) || {};
          if (!cOk.sessionOk && vst.webLogin) { cOk.sessionOk = true; cOk.sessionAt = Date.now(); setCred(vst, cOk); }
          var balHint = (vst.live && vst.live.balance != null) ? (' · ' + (vst.live.balanceStale ? '上次余额 ' : '余额 ') + fmtMoney(vst, vst.live.balance)) : '';
          syncAcctLoginState(vst, 'valid', { skipCred: true, via: viaLbl, text: '登录态有效' + balHint });
          commitAcctRunner(vst, { saveNow: true });
          tip = '✓ ' + disp + ' · 登录态有效（' + viaLbl + '）' + balHint;
          tipType = 'ok';
        } catch (e) {
          var errMsg = String((e && (e.info || e.message)) || e || '');
          var stCode = (e && e.status) || 0;
          var isWafErr = /cloudflare|人机|盾|html|403.*<!|503.*<!/i.test(errMsg) || (e && e.waf);
          if (e && e.accountBanned) {
            var bRsnChk = e.banReason || errMsg || '账号已被封禁';
            syncAcctLoginState(vst, 'banned', { skipCred: true, reason: bRsnChk });
            commitAcctRunner(vst, { saveNow: true });
            tip = '⛔ ' + disp + ' · 账号已被封禁：' + bRsnChk;
            tipType = 'err';
          } else if (e && e.needLogin) {
            vst.state = 'needlogin';
            vst.sessionError = '登录已失效，请重新登录';
            vst.lastFail = errMsg || '401/403 登录已失效';
            var cExp = getCred(vst) || {};
            if (cExp.sessionOk) { cExp.sessionOk = false; setCred(vst, cExp); }
            vst.loginCheck = { state: 'expired', at: Date.now(), text: '登录已失效' + (stCode ? (' (' + stCode + ')') : '') };
            commitAcctRunner(vst);
            tip = '⚠ ' + disp + ' · 登录态已失效，请点下方「重新登录」';
            tipType = 'err';
          } else if (isWafErr) {
            vst.loginCheck = { state: 'waf', at: Date.now(), text: '人机盾拦截（登录态保留）' };
            commitAcctRunner(vst);
            tip = disp + ' · 命中人机盾拦截，建议点「去登录」过盾验证';
            tipType = 'warn';
          } else {
            vst.loginCheck = { state: 'net', at: Date.now(), text: '网络/代理异常（未判失效）' };
            commitAcctRunner(vst);
            tip = disp + ' · 网络或代理超时，暂无法确认登录态（已保留当前登录态）';
            tipType = 'warn';
          }
        }
      }
    } finally {
      delete loginCheckingMap[ak];
    }
    if (byId(id)) {
      syncStationBgUi(id);
      syncDetailInPlace(id);
      syncOverviewInPlace(true);
    }
    if (tip) tipMsg(tip, 3600, tipType);
  }

  /* ---------- Web 登录 / 签到 / 退出（全站通用） ---------- */
  /* v2.5.2：http 地址一律升 https——Android 对高 targetSdk 应用默认
     禁止 WebView 明文加载（ERR_CLEARTEXT_NOT_PERMITTED），http 站连
     第一跳跳 https 的重定向都走不到（真机实证：浏览器能开、App 内
     加站打不开）；原生取数通道跨协议重定向同样不可靠。不开全局
     明文放行（Manifest 不加 usesCleartextTraffic），靠保存时与各
     解析出口都过这道升级解决：只换协议头，路径/端口一字不动。
     唯一豁免＝回环字面量（见 upHttps 内注） */
  function isLoopbackHost(h) {
    var host = String(h || '').toLowerCase();
    if (host === 'localhost' || host === 'localhost.' || host === '::1' || host === '[::1]') return true;
    if (/\.localhost\.?$/.test(host) && !/[@\\/\s]/.test(host)) return true;
    var m4 = host.match(/^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (m4 && Number(m4[1]) <= 255 && Number(m4[2]) <= 255 && Number(m4[3]) <= 255) return true;
    return false;
  }
  function upHttps(u) {
    var s = String(u || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) return s;
    try {
      var p = new URL(s);
      if (p.protocol === 'http:') {
        if (!p.username && !p.password && isLoopbackHost(p.hostname)) return s;
        return 'https://' + s.slice(7);
      }
      return s;
    } catch (e) {
      return s.replace(/^http:\/\//i, 'https://');
    }
  }
  function siteOrigin(st) { return originOf(st.siteUrl); }
  function originOf(u) {
    var s = upHttps(String(u || '').trim());
    if (!s || !/^https?:\/\//i.test(s)) return '';
    try {
      var p = new URL(s);
      if (p.protocol !== 'http:' && p.protocol !== 'https:') return '';
      if (!p.hostname) return '';
      return p.origin;
    } catch (e) {
      return '';
    }
  }
  /* 接口地址归一：源＋仅保留裸版本段（/v1、/api/v1）——深链粘进
     接口地址字段时深 path 同样丢弃；App 自管的 /v1 后缀是接口
     基地址的一部分，不受影响 */
  function apiBaseNorm(u) {
    var s = upHttps(String(u || '').trim());
    var org = originOf(s);
    if (!org) return '';
    try {
      var p = new URL(s).pathname.replace(/\/+$/, '');
      if (!p || p === '/') return org;
      p = p.replace(/\/(?:chat\/completions|responses|messages|completions|models)(?:\/.*)?$/i, '');
      p = p.replace(/\/+$/, '');
      if (!p || p === '/') return org;
      if (/^\/(?:console|dashboard|login|register|panel|profile|token|tokens|keys|checkin|redeem)(?:\/|$)/i.test(p)) return org;
      return org + p;
    } catch (e) {
      return org;
    }
  }
  function stationWebUrl(st) { return st.webUrl || siteOrigin(st); }
  function normalizeCkPageInput(raw, origin) {
    var s = String(raw || '').trim();
    if (!s) return '';
    if (s.indexOf('//') === 0 || s.indexOf('/\\') === 0) return '';
    if (/^https?:\/\//i.test(s)) {
      s = upHttps(s);
    } else if (s.charAt(0) === '/') {
      return s;
    } else if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:\/|$)/i.test(s)) {
      s = upHttps('https://' + s);
    } else {
      return '/' + s;
    }
    // Parsed-origin compare only: https://example.com.evil.com must not
    // pass as https://example.com by string prefix.
    var org = originOf(origin);
    if (!org || originOf(s) !== org) return '';
    try {
      var u = new URL(s);
      return (u.pathname || '/') + u.search + u.hash;
    } catch (e) {
      return '';
    }
  }
  /* 登录回传消费（doLogin 与 AgentRouter 重登签到共用，v2.2.4 抽出）：
     把登录窗口带回的令牌/探针结果落进凭据区与站点状态。
     · 回传令牌做基本校验：非空字符串且长度 ≥10 才存，坏值不进凭据区（v2.2.1）；
     · 探针在其他 localStorage 键里找到的令牌（auth_token 之外）→ 凭据区；
     · v2.2.4：探针从站点存的用户对象里读到的用户 ID → cred.webUserId
       （New-Api-User 头的来源；令牌模式的 userId 优先，两者互不覆盖）；
     · 纯 Cookie 在窗口里读通的站 → 记 transportResolved='webview'，
       后续直走网页内读数，不再先撞原生 401；
     · 探针读到的响应体按接口路径暂存，首次刷新直接消费，
       登录成功立刻见真数据，不再多发一轮请求；
     · 探针全灭时把粒度诊断暂存 st._probeDiag（带没带用户 ID、什么状态），
       刷新也失败时并进 lastFail，用户截图即可判读（v2.2.4）。 */
  function applyWebLoginResult(st, cred, res, opts) {
    var deferState = !!(opts && opts.deferState);
    ['webToken','webRefresh','webAccessToken','webAccessExp','webSid','webUserId','webUserEmail','webUserName','webUserRaw','sessionOk','webHasCookie'].forEach(function(k){delete cred[k];});
    if (!deferState && typeof clearNewApiRefreshCooldown === 'function') clearNewApiRefreshCooldown(st);
    if (typeof res.token === 'string' && res.token.length >= 10) cred.webToken = res.token;
    /* v2.3.1：回传的用户对象原文此前从没被解析过——AgentRouter 的 OAuth
       用户对象带 checked_in 字段（v2.2.4 bundle 取证），解析回写今日已签
       是「别处签的到、App 也能捕捉」的主路径；解析失败静默跳过。
       v2.3.2（Q2）采信顺序：① 优先探针 hits 里本次登录流程当场发请求
       拿到的 /api/user/self、/api/v1/auth/me 新鲜响应体——那是登录刚
       完成这一刻的真实状态；② 仅当 hits 里没有这两条新鲜响应时，才退
       用 localStorage 快照（res.user / probe.user）的签到字段，快照其余
       用途（userId/bearer）不受此限。取舍说明：页面侧 res 不带本次登录
       的导航路径信息（原生只回传 token/user/userId/probe），无法判断
       快照是否途经 /login、/oauth、/auth 等登录路径，故以「有无新鲜
       响应」作代理判据——快照可能是逛站时留下的旧值，有新鲜响应时
       不许让旧值盖过现行状态。 */
    var probe = res.probe || null;
    if (probe && probe.refreshed && typeof probe.refreshed === 'object') {
      var rb = probe.refreshed;
      if (typeof rb.access_token === 'string' && rb.access_token.length >= 10) {
        cred.webAccessToken = rb.access_token;
        var expR = Number(rb.access_expires_at) || 0;
        cred.webAccessExp = expR > 1e12 ? expR : (expR > 0 ? expR * 1000 : Date.now() + 10 * 60 * 1000);
        if (rb.sid) cred.webSid = String(rb.sid);
        if (rb.user && typeof rb.user === 'object') {
          mergeUserByStation[acctKeyOf(st)] = rb.user;
          var idnRb = extractUserIdentity(rb.user, null);
          if (idnRb.uid) cred.webUserId = idnRb.uid;
          if (idnRb.email) cred.webUserEmail = idnRb.email;
          if (idnRb.username) cred.webUserName = idnRb.username;
          if (idnRb.raw) cred.webUserRaw = idnRb.raw;
        }
      }
    }
    if (probe && probe.hasCookie) cred.webHasCookie = true;
    var freshUser = null;
    if (probe && Array.isArray(probe.hits)) {
      probe.hits.forEach(function (h) {
        if (!h || typeof h.body !== 'string' || !h.body) return;
        if (!(h.status >= 200 && h.status < 300)) return;
        if (h.path === '/api/user/check-in') {
          if (!deferState) {
            try {
              var ckJ = JSON.parse(h.body);
              var ckD = (ckJ && ckJ.data && typeof ckJ.data === 'object') ? ckJ.data : ckJ;
              if (ckD && ckD.checked_in === true) markCheckinDone(st);
              else if (ckD && ckD.can_claim === true) markCheckinWired(st);
            } catch (eC) {}
          }
          return;
        }
        if (freshUser) return;
        if (h.path !== '/api/user/self' && h.path !== '/api/v1/auth/me' && h.path !== '/auth/status' && h.path !== '/api/user/profile' && h.path !== '/api/auth/session' && h.path !== '/api/auth/me' && h.path !== '/api/me') return;
        try {
          var bj = JSON.parse(h.body);
          if (h.path === '/auth/status') {
            if (bj && bj.authenticated === true && bj.subject && typeof bj.subject === 'object') freshUser = bj.subject;
            return;
          }
          if (h.path === '/api/auth/session') {
            if (bj && bj.user && typeof bj.user === 'object') freshUser = bj.user;
            return;
          }
          var bu = (bj && bj.data && typeof bj.data === 'object') ? bj.data : bj;
          if (bu && typeof bu === 'object' && bu.success !== false) freshUser = bu;
        } catch (e) {}
      });
    }
    if (!deferState) {
      if (freshUser) {
      try {
        var _fuUrl = freshUser.invite_url || freshUser.aff_url || freshUser.referral_url || freshUser.share_url || '';
        if (typeof _fuUrl === 'string' && /^https:\/\//i.test(_fuUrl.trim())) {
          st.affUrl = _fuUrl.trim();
        } else {
          var _fuAff = freshUser.aff_code || freshUser.affCode || '';
          if (typeof _fuAff === 'string' && /^[A-Za-z0-9_-]{2,64}$/.test(_fuAff.trim()) && (stationFamily(st) === 'newapi' || st.type === 'newapi')) {
            var _fuBase = String(st.siteUrl || '').trim().replace(/\/+$/, '');
            if (/^https:\/\//i.test(_fuBase)) st.affUrl = _fuBase + '/register?aff=' + encodeURIComponent(_fuAff.trim());
          }
        }
      } catch (eAffCap) {}
        noteCheckinFromUser(st, freshUser);
      } else {
        noteCheckinFromUserJson(st, res.user);
        if (probe) noteCheckinFromUserJson(st, probe.user);
      }
    }
    if (res.refresh) {
      cred.webRefresh = res.refresh;
      if (!deferState && st.sub2NoRefresh) delete st.sub2NoRefresh;
    }
    if (res.userId !== undefined && res.userId !== null &&
        String(res.userId) !== '' && String(res.userId) !== '-1') {
      cred.webUserId = String(res.userId);
    }
    if (freshUser) {
      var idnF = extractUserIdentity(freshUser, null);
      if (idnF.uid) cred.webUserId = idnF.uid;
      if (idnF.email) cred.webUserEmail = idnF.email;
      if (idnF.username) cred.webUserName = idnF.username;
      if (idnF.raw) cred.webUserRaw = idnF.raw;
    } else {
      var rawU0 = (typeof res.user === 'string' && res.user.trim()) ? res.user
        : ((probe && typeof probe.user === 'string' && probe.user.trim()) ? probe.user : '');
      if (rawU0) {
        var idnR = extractUserIdentity(null, rawU0);
        if (idnR.uid && !cred.webUserId) cred.webUserId = idnR.uid;
        if (idnR.email) cred.webUserEmail = idnR.email;
        if (idnR.username) cred.webUserName = idnR.username;
        if (idnR.raw) cred.webUserRaw = idnR.raw;
      }
    }
    if (probe) {
      if (typeof probe.bearer === 'string' && probe.bearer.length >= 10 && !cred.webToken) {
        cred.webToken = probe.bearer;
      }
      if (probe.userId !== undefined && probe.userId !== null &&
          String(probe.userId) !== '' && String(probe.userId) !== '-1') {
        cred.webUserId = String(probe.userId);
      }
      if (!deferState && probe.via === 'cookie' && !(hasSameOriginPeer(st) && cred.webToken)) {
        st.transportResolved = 'webview';
      }
      if (Array.isArray(probe.hits)) {
        var pmap = {};
        var diagHit = null;
        probe.hits.forEach(function (h) {
          if (!h || typeof h.path !== 'string') return;
          if (h.status >= 200 && h.status < 300 &&
              typeof h.body === 'string' && h.body) {
            pmap[h.path] = h.body;
          }
          if (!diagHit && (h.path === '/api/user/self' || h.path === '/api/v1/auth/me') &&
              !(h.status >= 200 && h.status < 300)) {
            diagHit = h;
          }
        });
        if (Object.keys(pmap).length) probeHitsByStation[acctKeyOf(st)] = pmap;
        if (diagHit) {
          st._probeDiag = '窗口内 · ' + (diagHit.uid ? '已带用户ID' : '未带用户ID') +
            ' · ' + (diagHit.status ? 'HTTP ' + diagHit.status : '网络错误');
        }
      }
    }
    if (Array.isArray(res.capturedKeys) && res.capturedKeys.length) {
      var curKs = keysOf(cred).slice();
      var curKm = keyMetaOf(cred).slice();
      res.capturedKeys.forEach(function (rk) {
        var ks = String(rk || '').trim();
        if (ks.length >= 10 && curKs.indexOf(ks) < 0 && !keyOwnedByOtherStation(st, ks)) {
          curKs.push(ks);
          curKm.push({ name: '浏览器导入', at: Date.now() });
        }
      });
      if (curKs.length) {
        cred.keys = curKs;
        cred.keyMeta = curKm;
        delete cred.apiKey;
      }
    }
    var _verified = !!(freshUser || (probe && probe.refreshed) || (probe && Array.isArray(probe.hits) && probe.hits.some(function(h){return h&&h.status>=200&&h.status<300&&h.body;})));
    cred._loginVerified = _verified;
    if (_verified) cred.sessionAt = Date.now();
    if (!deferState) {
      if (_verified) syncAcctLoginState(st, 'valid', { keepState: true, skipCred: true, via: '网页登录', text: '刚刚登录成功' });
      else syncAcctLoginState(st, 'needlogin', { keepState: true, skipCred: true, via: '网页登录', text: '登录未验证' });
    }
    clearNewApiRefreshCooldown(st);
  }
  /* 刷新失败时把探针粒度诊断并进 lastFail（探针那行在前，原生那行在后） */
  function mergeProbeDiag(st) {
    if (st._probeDiag) {
      st.lastFail = st._probeDiag + (st.lastFail ? '｜刷新：' + st.lastFail : '');
      delete st._probeDiag;
    }
  }
  /* 登录：返回 'ok'（已读到数据）/ 'done'（登录完成）/ 'fail' */
  var _doLoginBusy = {};
  async function doLogin(id, opts) {
    opts = opts || {};
    var st = byId(id);
    if (!st) return 'fail';
    /* P1 doLogin 防连点：按站互斥（原生登录窗只有一个），切账号连点也不能并发开窗 */
    var _loginKey = String(id);
    if (_doLoginBusy[_loginKey]) { tipMsg('该账号正在登录中，请稍候'); return 'busy'; }
    _doLoginBusy[_loginKey] = true;
    try { return await doLoginInner(id, opts, st); }
    finally { delete _doLoginBusy[_loginKey]; }
  }
  async function doLoginInner(id, opts, st) {
    var actA = activeAcctOf(st);
    var credPre = getCredFor(st, actA) || {};
    var hasPeer = hasSameOriginPeer(st);
    var wantClearOAuth = !!(opts.clearOAuth || (actA && actA._pendingClearOAuth));
    if (actA && actA._pendingClearOAuth) { delete actA._pendingClearOAuth; saveStations(); }
    /* 待清授权必须真清：wantClearOAuth 时强制 needClean，否则
       标记被摘、清理没跑，下次登录 restore 又把已清态复活 */
    var needClean = !!(opts.clean || hasPeer || wantClearOAuth || !hasSessionCred(credPre));
    var loginOutcome = await withOriginWebLock(siteOrigin(st), async function () {
      if (needClean) {
        tipMsg(wantClearOAuth ? '正在清除站点与第三方登录态…' : '正在清除旧登录态…');
        await prepareCleanWebLogin(st, { clearOAuth: wantClearOAuth });
        if (!byId(id)) return { status: 'gone' };
      }
      if (!wantClearOAuth) {
        try { restoreOAuthCookieSnapshot(st); } catch (eOAuthPre) {}
      }
      tipMsg('正在打开登录页…');
      var _loginUrl = stationLoginUrl(st);
      var _loginHost = hostOf(_loginUrl) || originOf(_loginUrl) || '';
      /* P1 登录窗域名显示：标题带真实域名，用户输密码前能核对是不是本站 */
      var res = await openWebNative(_loginUrl, 'login', acctDisplayName(st, actA) + ' · 登录' + (_loginHost ? (' · ' + _loginHost) : ''), opts.hint || null, acctKeyOf(st, actA));
      if (res && res.browser) return { status: 'browser' };
      if (!byId(id)) return { status: 'gone' };
      if (res && res.accountBanned) {
        var vstB = makeAcctRunner(st, actA);
        syncAcctLoginState(vstB, 'banned', { skipCred: true, reason: res.banReason || '账号已被封禁' });
        commitAcctRunner(vstB);
        return { status: 'banned', banReason: res.banReason || '账号已被封禁' };
      }
      if (!(res && res.ok)) return { status: 'cancel' };
      var vstL = makeAcctRunner(st, actA);
      var oldCredSnap = getCred(vstL) || {};
      var cred = Object.assign({}, oldCredSnap);
      applyWebLoginResult(vstL, cred, res, { deferState: true });
      var dupWho = hasPeer ? findDuplicateAccountMatch(st, actA.id, cred, cred.webUserRaw || res.user || (res.probe && res.probe.user)) : null;
      if (dupWho) {
        delete probeHitsByStation[acctKeyOf(vstL)];
        delete mergeUserByStation[acctKeyOf(vstL)];
        clearNativeAcctSessionAllOrigins(vstL);
        if (window.MuseBridge && typeof MuseBridge.acctLsClear === 'function') {
          try { MuseBridge.acctLsClear(siteOrigin(st), acctKeyOf(vstL)); } catch (eClrLs) {}
        }
        await clearSharedWebStorageOnly(vstL);
        vstL.state = 'needlogin';
        vstL.lastFail = '已拦截串号：本次登录属于「' + dupWho + '」，请切换另一账号或勾选清除第三方登录态后重试';
        commitAcctRunner(vstL);
        return { status: 'dup', dupWho: dupWho, lastFail: vstL.lastFail };
      }
      applyWebLoginResult(vstL, cred, res);
      if (res && (res.oauthProvider === 'linuxdo' || res.oauthProvider === 'github')) {
        if (vstL.reloginMode !== 'password' || !vstL.hasPw) vstL.reloginMode = res.oauthProvider;
      }
      setCred(vstL, cred);
      saveNativeAcctSession(vstL);
      saveOAuthCookieSnapshot(vstL);
      saveNativeAcctLsSnapshot(vstL, cred, (res && res.probe && res.probe.lsSnap) ? filterLsSnap(res.probe.lsSnap) : null);
      vstL.note = null;
      clearStaleCkBatchEntry(vstL);
      vstL.state = 'loading';
      commitAcctRunner(vstL);
      return { status: 'ok', vstL: vstL };
    });
    if (loginOutcome && loginOutcome.status === 'banned') {
      syncStationBgUi(id);
      doHaptic('warn');
      tipMsg('⛔ ' + st.name + ' 账号已被封禁：' + (loginOutcome.banReason || '请联系站点管理员'), 4500);
      return 'fail';
    }
    if (!loginOutcome || loginOutcome.status === 'gone' || loginOutcome.status === 'cancel') return 'fail';
    if (loginOutcome.status === 'browser') {
      tipMsg('预览模式：在打开的页面登录后，回来点「刷新」');
      return 'fail';
    }
    if (loginOutcome.status === 'dup') {
      syncStationBgUi(id);
      doHaptic('warn');
      pushLocalDiag('login', st.name, 409, loginOutcome.lastFail);
      tipMsg('拦截串号：登录结果属于「' + loginOutcome.dupWho + '」，请换另一账号登录', 3800);
      return 'fail';
    }
    if (loginOutcome.status === 'ok') {
      var vstL = loginOutcome.vstL;
      syncStationBgUi(id);
      tipMsg('登录完成 · 正在读取');
      var r = await refreshStation(vstL);
      if (r === 'ok') {
        if (typeof touchAutoRefOk === 'function') touchAutoRefOk();
        try { await autoFetchNewApiSystemToken(vstL); } catch (eSysL) {}
      }
      if (r === 'ok') {
        syncAcctLoginState(vstL, 'valid', { skipCred: true });
      }
      if (r !== 'ok') mergeProbeDiag(vstL);
      if (!byId(id)) return 'fail';
      commitAcctRunner(vstL, { saveNow: true });
      runPostLoginChain(vstL);
      syncStationBgUi(id);
      doHaptic(r === 'ok' ? 'success' : 'warn');
      var autoDeltaL = vstL._lastAutoBalDelta || 0;
      delete vstL._lastAutoBalDelta;
      tipMsg(r === 'ok' ? (autoDeltaL > 0.0001 ? ('登录并识别签到成功 ' + fmtMoneyDelta(vstL, autoDeltaL)) : '已读取你的最新数据')
        : r === 'needlogin' ? (vstL.lastFail && vstL.lastFail.indexOf('串号') >= 0 ? vstL.lastFail : '没读到登录状态 · 可能登录没完成，再试一次')
        : '登录好了，但暂时没读到数据 · 点刷新再试');
      return r === 'ok' ? 'ok' : 'done';
    }
    tipMsg('登录没完成 · 可以再试一次');
    return 'fail';
  }
  /* 批一真机形状: 登录窗期间进程被杀/页面重建, 登录结果由原生加密
     暂存; 启动/解锁后认领: 按 acctKey+同源匹配站点账号, 走与正常
     登录相同的串号拦截与落盘, 认领成功才 ack。回调仍在途时不抢。 */
  var _recoverWebLoginBusy = false;
  async function recoverPendingWebLogin() {
    if (_recoverWebLoginBusy) return false;
    if (!window.MuseBridge || typeof MuseBridge.peekPendingWebLogin !== 'function') return false;
    if (typeof isAppLockedNow === 'function' && isAppLockedNow()) return false;
    var stash = null;
    try { stash = parseJsonSafe(MuseBridge.peekPendingWebLogin() || ''); } catch (ePk) {}
    if (!stash || !stash.result) return false;
    if (stash.cb && webCallbacks[stash.cb]) return false; // 正常投递在途
    _recoverWebLoginBusy = true;
    try {
      var ack = function () { try { MuseBridge.ackPendingWebLogin(stash.cb || ''); } catch (eAck) {} };
      /* browse 等非登录模式的结果不按登录恢复应用, 直接清暂存。 */
      if (stash.mode && stash.mode !== 'login') { ack(); return false; }
      var res = stash.result;
      var target = null, targetAcct = null;
      stations.forEach(function (st) {
        if (target) return;
        ensureAccounts(st).forEach(function (a) {
          if (!target && acctKeyOf(st, a) === stash.acctKey) { target = st; targetAcct = a; }
        });
      });
      var org = originOf(stash.url || '');
      var sameOrg = !!(target && org && stationSessionOrigins(target).indexOf(org) >= 0);
      if (!target || !sameOrg) {
        ack();
        tipMsg('上次登录结果已过期或站点已变更，未应用，请重新登录', 3600);
        return false;
      }
      if (!(res && res.ok)) { ack(); tipMsg('上次登录未完成，请重新登录'); return false; }
      if (res.accountBanned) {
        var vstB2 = makeAcctRunner(target, targetAcct);
        syncAcctLoginState(vstB2, 'banned', { skipCred: true, reason: res.banReason || '账号已被封禁' });
        commitAcctRunner(vstB2, { saveNow: true });
        ack();
        tipMsg('⛔ ' + target.name + ' 账号已被封禁：' + (res.banReason || '请联系站点管理员'), 4500);
        return false;
      }
      var outcome = await withOriginWebLock(siteOrigin(target), async function () {
        var vstL = makeAcctRunner(target, targetAcct);
        var cred = Object.assign({}, getCred(vstL) || {});
        applyWebLoginResult(vstL, cred, res, { deferState: true });
        var dupWho = hasSameOriginPeer(target)
          ? findDuplicateAccountMatch(target, targetAcct.id, cred, cred.webUserRaw || res.user || (res.probe && res.probe.user)) : null;
        if (dupWho) {
          delete probeHitsByStation[acctKeyOf(vstL)];
          delete mergeUserByStation[acctKeyOf(vstL)];
          clearNativeAcctSessionAllOrigins(vstL);
          await clearSharedWebStorageOnly(vstL);
          vstL.state = 'needlogin';
          vstL.lastFail = '已拦截串号：恢复的登录结果属于「' + dupWho + '」';
          commitAcctRunner(vstL, { saveNow: true });
          return { status: 'dup', dupWho: dupWho };
        }
        applyWebLoginResult(vstL, cred, res);
        if (res.oauthProvider === 'linuxdo' || res.oauthProvider === 'github') {
          if (vstL.reloginMode !== 'password' || !vstL.hasPw) vstL.reloginMode = res.oauthProvider;
        }
        setCred(vstL, cred);
        saveNativeAcctSession(vstL);
        saveOAuthCookieSnapshot(vstL);
        saveNativeAcctLsSnapshot(vstL, cred, res.probe && res.probe.lsSnap ? filterLsSnap(res.probe.lsSnap) : null);
        vstL.note = null;
        clearStaleCkBatchEntry(vstL);
        vstL.state = 'loading';
        commitAcctRunner(vstL, { saveNow: true });
        return { status: 'ok', vstL: vstL };
      });
      ack();
      if (!outcome || outcome.status === 'dup') {
        tipMsg('拦截串号：恢复的登录结果属于「' + ((outcome && outcome.dupWho) || '其他账号') + '」，未应用', 3800);
        syncStationBgUi(target.id);
        return false;
      }
      tipMsg('已恢复上次登录结果 · 正在读取');
      var r2 = await refreshStation(outcome.vstL);
      if (r2 === 'ok') syncAcctLoginState(outcome.vstL, 'valid', { skipCred: true });
      else mergeProbeDiag(outcome.vstL);
      commitAcctRunner(outcome.vstL, { saveNow: true });
      syncStationBgUi(target.id);
      tipMsg(r2 === 'ok' ? '登录已恢复并读取最新数据' : '登录已恢复，暂时没读到数据 · 点刷新再试');
      return true;
    } catch (eRec) {
      pushLocalDiag('login', 'recover', 0, '登录结果恢复失败: ' + String(eRec && eRec.message || eRec), 'ERR');
      return false;
    } finally { _recoverWebLoginBusy = false; }
  }
  /* v3.2 裁定修复（P0-④）：Dock 复合动作「登录并签到」一拍收口。
     ckIntent 是模块级内存表（不落盘、不进 stations 数据）：只记
     「这一次点击的承诺」在途，作连点/重入守卫与测试可观测点；
     渲染不读它（渲染只读 buildDetail 的 pendingCk 谓词）。
     意图三出口全清：①登录失败/取消（lr==='fail'）清标记、不续跑；
     ②登录返回非 fail 但回读后会话仍缺失，不续跑；③续跑前先清
     （防 doCheckin 内重登路径回环）——三条出口都先删标记再决定。
     另有 10 分钟 TTL 兜底：残记超时视为不存在，防极端情况下
     Promise 永不 resolve 留下死标记误拦后续手动点击。
     doLogin/doCheckin 函数体零改动：doLogin 的 Promise 在原生
     登录页回跳、回读完成之后才 resolve，续跑点挂在它的返回上；
     doCheckin 头部会再验一次会话（sessionOk/webToken），双保险。
     并发口径与旧一拍路径一致（doLogin 内部 runPostLoginChain
     本就是 fire-and-forget），不引入新竞态类别。 */
  var ckIntent = {};
  window.__ckIntent = ckIntent; /* 测试钩子 */

  var _browserStateStId = null;
  function closeBrowserLoginStateChooser() {
    closeSheet2('browserState');
  }
  function openBrowserLoginStateChooser(id) {
    var st = byId(id);
    if (!st) return;
    _browserStateStId = st.id;
    var actA = activeAcctOf(st);
    var disp = acctDisplayName(st, actA);
    var isGhMode = (typeof isGithubReloginMode === 'function') && isGithubReloginMode(st);
    var isLdMode = (typeof isLinuxDoReloginMode === 'function') && isLinuxDoReloginMode(st);
    var pwAcctName = (typeof savedPwAccountOf === 'function') ? savedPwAccountOf(st, actA) : '';
    var cred = getCred(st) || {};
    var hasSiteSess = (typeof hasSessionCred === 'function') ? hasSessionCred(cred) : !!(cred.cookie || cred.accessToken);
    var oauthSt = (isGhMode || isLdMode) && (typeof getOAuthCookieStatus === 'function') ? getOAuthCookieStatus(st) : null;
    var ghTag = (oauthSt && oauthSt.github) ? ('已保活' + (oauthSt.githubUser ? (' @' + oauthSt.githubUser) : '')) : '未保活';
    var ldTag = (oauthSt && oauthSt.linuxdo) ? '已保活' : '未保活';
    var tEl = document.getElementById('browserStateTitle');
    if (tEl) tEl.textContent = disp + ' · 登录态与浏览器';
    var subEl = document.getElementById('browserStateSub');
    if (subEl) {
      if (isGhMode) subEl.textContent = '当前登录方式：GitHub OAuth · ' + ghTag;
      else if (isLdMode) subEl.textContent = '当前登录方式：Linux.do (L站) · ' + ldTag;
      else if (st.hasPw) subEl.textContent = '当前登录方式：账号密码' + (pwAcctName ? (' · ' + pwAcctName) : ' · 已保存');
      else subEl.textContent = '当前站点会话：' + (hasSiteSess ? '已保存登录态' : '未保存登录态');
    }
    var sBtn = document.getElementById('bsBtnSite');
    if (sBtn) sBtn.textContent = '内置浏览器 · 查看站点登录态（' + (hasSiteSess ? '已登录' : '未登录') + '）';
    var gBtn = document.getElementById('bsBtnGithub');
    if (gBtn) {
      gBtn.style.display = isGhMode ? '' : 'none';
      if (isGhMode) gBtn.textContent = '内置浏览器 · 查看 GitHub 登录态（' + ghTag + '）';
    }
    var lBtn = document.getElementById('bsBtnLinuxdo');
    if (lBtn) {
      lBtn.style.display = isLdMode ? '' : 'none';
      if (isLdMode) lBtn.textContent = '内置浏览器 · 查看 Linux.do 登录态（' + ldTag + '）';
    }
    openSheet2('browserState');
  }
  async function launchBrowserLoginStateAction(kind) {
    var id = _browserStateStId;
    closeBrowserLoginStateChooser();
    if (!id) return;
    var st = byId(id);
    if (!st) return;
    var actA = activeAcctOf(st);
    var ak = acctKeyOf(st, actA);
    if (kind === 'external_import') {
      await doLogin(id, { hint: { openExternal: true } });
      return;
    }
    if (!hasWebBridge()) {
      tipMsg('仅 Android 镜站客户端支持内置浏览器查看');
      return;
    }
    try { restoreOAuthCookieSnapshot(st); } catch (e1) {}
    if (kind === 'builtin_site') {
      try { switchNativeAcctSession(st); } catch (e2) {}
      try { await syncAcctWebStorage(st, getCred(st) || {}); } catch (e3) {}
      var uSite = siteOrigin(st) + '/';
      await openWebNative(uSite, 'browse', acctDisplayName(st, actA) + ' · 登录态查看', null, ak);
      try { saveNativeAcctSession(st); saveOAuthCookieSnapshot(st); } catch (e4) {}
    } else if (kind === 'builtin_github') {
      await openWebNative('https://github.com/', 'browse', 'GitHub 登录态查看', null, ak);
      try { saveOAuthCookieSnapshot(st); } catch (e5) {}
    } else if (kind === 'builtin_linuxdo') {
      await openWebNative('https://linux.do/', 'browse', 'Linux.do 登录态查看', null, ak);
      try { saveOAuthCookieSnapshot(st); } catch (e6) {}
    }
    if (typeof renderAll === 'function') renderAll(st.id);
  }

  async function doLoginThenCheckin(id) {
    var st = byId(id);
    if (!st) return;
    var ckLockKey = acctKeyOf(st);
    if (ckIntent[ckLockKey] && Date.now() - ckIntent[ckLockKey] < 10 * 60 * 1000) return;
    ckIntent[ckLockKey] = Date.now();
    var beforeB = readBalWithBaseline(st);
    var lr = await doLogin(id);
    var cred = getCred(st) || {};
    var got = (lr === 'ok' || lr === 'done') && hasSessionCred(cred);
    delete ckIntent[ckLockKey];
    if (!got) return;
    var curActL = activeAcctOf(st);
    if (isReloginCk(st)) {
      var vstRl = makeAcctRunner(st, curActL), afterB = readLiveBal(vstRl), deltaB = (beforeB != null && afterB != null) ? afterB - beforeB : null;
      if (!(deltaB != null && deltaB > 0.0001)) { var vb = await verifyBalanceCredited(vstRl, beforeB, { wait1: 400, wait2: 1500, wait3: 2400 }); deltaB = vb.delta; if (vb.after != null) afterB = vb.after; }
      if (deltaB != null && deltaB > 0.0001) { recordCkIncome(vstRl, deltaB, 'relogin'); vstRl.ckWitnessDay = stationTodayStr(vstRl); markCheckinDone(vstRl); commitAcctRunner(vstRl, { saveNow: true }); renderAll(id); tipMsg('签到成功 ' + fmtMoneyDelta(st, deltaB)); }
      else {
        /* P1: 无进账证据不落戳；先查今日流水，查不到报未确认可重试 */
        var logEvL = (typeof verifyReloginCheckinLog === 'function') ? await verifyReloginCheckinLog(vstRl) : null;
        if (logEvL && logEvL.found) {
          if (logEvL.amount != null && logEvL.amount > 0) recordCkIncome(vstRl, logEvL.amount, 'relogin_log');
          vstRl.ckWitnessDay = stationTodayStr(vstRl); markCheckinDone(vstRl);
          commitAcctRunner(vstRl, { saveNow: true }); renderAll(id);
          tipMsg('流水已核实今日签到' + (logEvL.amount ? (' ' + fmtMoneyDelta(st, logEvL.amount)) : ''), 0, 'ok');
        } else {
          commitAcctRunner(vstRl, { saveNow: true }); renderAll(id);
          tipMsg('已重登但未核实到进账/流水 · 签到未确认，可稍后重试', 0, 'warn');
        }
      }
      return;
    }
    await doCheckin(id);
  }
  /* 签到结果汇报：能读到余额变化就报涨了多少，读不到只报动作本身，绝不编金额。
     noChangeText：页面型签到读不到余额变化时传弱化措辞，不暗示流程已完结（v2.2.1） */
  function reportCheckinResult(st, before, r, doneText, noChangeText) {
    if (r === 'ok') {
      var after = readLiveBal(st);
      if (before != null && after != null && (after - before) > 0.0001) {
        var d = after - before;
        recordCkIncome(st, d, 'manual');
        markCheckinDone(st); saveStations();
        tipMsg('签到成功 · 余额 ' + fmtMoneyDelta(st, d));
      } else if (noChangeText) {
        tipMsg(noChangeText, 0, 'warn');
      } else {
        tipMsg('未检测到余额进账 · 签到未确认');
      }
    } else if (r === 'needlogin') {
      tipMsg('登录已失效 · 请重新登录');
    } else {
      pushLocalDiag('checkin', st ? st.name : '', 0, doneText + ' 后余额核验刷新失败: ' + ((st && st.lastFail) || r), 'WARN');
      tipMsg(doneText + ' · 刷新没成功，点刷新再试');
    }
  }
  /* 去签到：按站型分流（定型 2026-12-05）
     freegg 访问型 → 会话里后台加载一次 /keys 即完成，不打扰用户；
     星驰 / omniai / casa 页面型 → 在登录窗口里打开签到页，用户在页面里完成
       （casa 无已确认的免验证接口证据，第一段其前端被墙未扒到，走页面型）；
     AgentRouter 重登型 → 打开登录页，明示需用户本人退出后重新用 GitHub 登录。
     未登录的站先引导登录；所有动作后都自动回读一次数据。 */
  /* v2.5.4 F3：开页回传 teach 落盘共用函数——详情页「去签到」
     与批量行「打开签到页」同口径消费 res.ckUrl（同源存路径、
     跨源存全址，写 st.ckPage 与编辑表单共用一个字段）；同时
     按 F2 清该站发现缓存（ckFound/ckTriedAt）——用户亲手教
     的页永远压过发现缓存，旧缓存不得再遮蔽。返回是否落盘 */
  var HTML_TAG_RE = /^(?:a|aside|button|div|footer|form|header|i|img|input|label|li|main|menu|nav|ol|p|section|span|summary|svg|table|tbody|td|th|tr|ul)$/i;
  function isCssSelectorToken(val) {
    var s = String(val || '').trim();
    if (!s) return false;
    if (/^[#.\[]|>|:(?:nth-child|nth-of-type|first-child|last-child|not|has|is|where|focus|hover|active)\b/.test(s)) return true;
    if (/^[a-z][a-z0-9_-]*[#.\[]/i.test(s)) return true;
    var sp = s.split(/\s+/);
    if (sp.length >= 2 && HTML_TAG_RE.test(sp[0]) && (/^[#.\[]/.test(sp[1]) || HTML_TAG_RE.test(sp[1].replace(/[#.\[:].*$/, '')))) return true;
    return false;
  }
  function normalizeCkPos(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var rx = Number(raw.rx), ry = Number(raw.ry);
    if (!isFinite(rx) || !isFinite(ry)) return null;
    if (rx < -0.1 || rx > 1.1 || ry < -0.1 || ry > 1.1) return null;
    var out = {
      rx: Math.round(Math.max(0, Math.min(1, rx)) * 1000) / 1000,
      ry: Math.round(Math.max(0, Math.min(1, ry)) * 1000) / 1000
    };
    var rw = Number(raw.rw), rh = Number(raw.rh);
    if (isFinite(rw) && rw > 0 && rw <= 1.2) out.rw = Math.round(rw * 1000) / 1000;
    if (isFinite(rh) && rh > 0 && rh <= 1.2) out.rh = Math.round(rh * 1000) / 1000;
    var py = Number(raw.py);
    if (isFinite(py) && py >= 0 && py <= 50000) out.py = Math.round(py);
    if (raw.fix) out.fix = 1;
    return out;
  }
  function normalizeCkAnchor(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var kw = typeof raw.kw === 'string' ? raw.kw.replace(/\s+/g, ' ').trim().slice(0, 48) : '';
    var ctx = typeof raw.ctx === 'string' ? raw.ctx.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    var pos = normalizeCkPos(raw.pos);
    if (!kw && !ctx && !pos) return null;
    var out = {};
    if (kw) out.kw = kw;
    if (ctx) out.ctx = ctx;
    if (pos) out.pos = pos;
    return out;
  }
  function isVisitCk(st) {
    if (!st) return false;
    if (st.visitCk === false) return false;
    if (st.visitCk === true) return true;
    if (st.id === 'freegg') return true;
    var h = hostOf(st.siteUrl || st.webUrl || '').toLowerCase();
    return h === 'freegg.app' || h.endsWith('.freegg.app');
  }
  function noteDailyBalanceWitness(st, newBal, opts) {
    if (!st || newBal == null || !isFinite(Number(newBal))) return null;
    var val = Number(newBal);
    var day = stationTodayStr(st);
    var a = (st.balAnchor && typeof st.balAnchor === 'object') ? st.balAnchor : null;
    if (!a || a.day !== day) {
      var prevClose = (a && a.lastBal != null && isFinite(Number(a.lastBal))) ? Number(a.lastBal) : null;
      var prevDay = (a && a.day) ? a.day : null;
      var delta0 = (prevClose != null && val > prevClose + 0.0001) ? Number((val - prevClose).toFixed(6)) : 0;
      a = {
        day: day,
        openBal: val,
        lastBal: val,
        prevDay: prevDay,
        prevCloseBal: prevClose,
        creditedDelta: 0,
        creditedAt: 0
      };
      st.balAnchor = a;
    } else {
      a.lastBal = val;
    }
    /* F-04 修复：普通/自动刷新只更新余额锚点，绝不落签到戳、
       绝不把任意余额涨幅（充值/退款/跨日差额）记成签到收益。
       签到落戳与记账只走签到动作本身的证据链（ckVisitGrant
       紧窗口 delta / 接口字段 / 页面文本）。 */
    return a;
  }
  function hasCustomCheckinPage(st) {
    if (!st) return false;
    var customPage = !!(st.ckPage && !(st.id === 'omniai' && st.ckPage === '/checkin/'));
    return !!(customPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st) || normalizeCkAnchor(st.ckBtnAnchor));
  }
  function normalizeCkSteps(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    for (var i = 0; i < raw.length && out.length < 4; i++) {
      var it = raw[i];
      if (!it || typeof it !== 'object') continue;
      var s = typeof it.sel === 'string' ? it.sel.trim().slice(0, 200) : '';
      var t = typeof it.text === 'string' ? it.text.trim().slice(0, 40) : '';
      var kw = typeof it.kw === 'string' ? it.kw.replace(/\s+/g, ' ').trim().slice(0, 48) : '';
      var ctx = typeof it.ctx === 'string' ? it.ctx.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      var pos = normalizeCkPos(it.pos);
      if (!s && !t && !kw && !ctx && !pos) continue;
      var stepObj = { sel: s, text: t };
      if (kw) stepObj.kw = kw;
      if (ctx) stepObj.ctx = ctx;
      if (pos) stepObj.pos = pos;
      out.push(stepObj);
    }
    return out;
  }
  function hasCkSteps(st) {
    return !!(st && Array.isArray(st.ckSteps) && st.ckSteps.length > 0);
  }
  function formatCkStepsInput(steps) {
    var arr = normalizeCkSteps(steps);
    if (!arr.length) return '';
    return arr.map(function (s) { return s.text || s.sel; }).join(' → ');
  }
  function parseCkStepsInput(rawStr) {
    var str = String(rawStr || '').trim();
    if (!str) return [];
    var parts = str.split(/\s*(?:→|->|=>|[|｜\r\n])\s*/);
    if (parts.length === 1 && /\s+>\s+/.test(str)) {
      var firstGt = str.split(/\s+>\s+/)[0].trim();
      if (!isCssSelectorToken(firstGt) && !HTML_TAG_RE.test(firstGt)) {
        parts = str.split(/\s+>\s+/);
      }
    }
    var out = [];
    for (var i = 0; i < parts.length && out.length < 4; i++) {
      var tok = String(parts[i] || '').trim();
      if (!tok) continue;
      if (isCssSelectorToken(tok)) out.push({ sel: tok.slice(0, 200), text: '' });
      else out.push({ sel: '', text: tok.slice(0, 40) });
    }
    return out;
  }
  function resolveCkDelayMs(st, extra) {
    var sec = (extra && extra.delaySec !== undefined) ? Number(extra.delaySec) : Number(st && st.ckDelaySec);
    if (isFinite(sec) && sec > 0) return Math.min(30000, Math.round(sec * 1000));
    var h = (st && typeof hostOf === 'function') ? String(hostOf(st.siteUrl || st.webUrl || '') || '').toLowerCase() : '';
    if (h === 'tokenrouter.cv' || h.endsWith('.tokenrouter.cv')) return 5000;
    return 0;
  }
  function buildCkHint(st, extra) {
    var sel = (extra && extra.sel !== undefined) ? extra.sel : ((st && st.ckBtnSelector) || '');
    var text = (extra && extra.text !== undefined) ? extra.text : ((st && st.ckBtnText) || '');
    var steps = (extra && extra.steps !== undefined) ? normalizeCkSteps(extra.steps) : normalizeCkSteps(st && st.ckSteps);
    var anchor = (extra && extra.anchor !== undefined) ? normalizeCkAnchor(extra.anchor) : normalizeCkAnchor(st && st.ckBtnAnchor);
    var dry = extra && extra.dry ? 1 : 0;
    var delayMs = resolveCkDelayMs(st, extra);
    if (!sel && !text && !steps.length && !anchor && !dry && !delayMs) return null;
    var h = {};
    if (sel) h.sel = sel;
    if (text) h.text = text;
    if (steps.length) h.steps = steps;
    if (anchor) h.anchor = anchor;
    if (dry) h.dry = 1;
    if (delayMs > 0) h.delayMs = delayMs;
    return h;
  }
  function saveTaughtCkPage(st, res) {
    var cleanAnchor = res ? normalizeCkAnchor(res.ckAnchor) : null;
    /* P1 学到签到 API 方法白名单：页面观察学到的接口只许 GET/POST 回放，
       PUT/PATCH/DELETE 可能是删钥/改设置等破坏性操作，绝不学、绝不重放；
       Content-Type 同样白名单，GET 不带 body */
    var _learnedMethod = String((res && res.ckApi && res.ckApi.method) || 'POST').toUpperCase();
    var _learnedCt = String((res && res.ckApi && res.ckApi.ct) || '').toLowerCase().split(';')[0].trim();
    var learnedApi = (res && res.ckApi && typeof res.ckApi === 'object' && res.ckApi.url && /^https?:\/\//i.test(String(res.ckApi.url))
        && (_learnedMethod === 'GET' || _learnedMethod === 'POST'))
      ? {
          url: String(res.ckApi.url).slice(0, 320),
          method: _learnedMethod,
          body: (_learnedMethod === 'POST' && typeof res.ckApi.body === 'string') ? res.ckApi.body.slice(0, 500) : '',
          ct: (_learnedCt === 'application/json' || _learnedCt === 'application/x-www-form-urlencoded' || _learnedCt === 'text/plain') ? _learnedCt : ''
        }
      : null;
    if (!res || (!res.ckUrl && !res.ckBtnSelector && !res.ckBtnText && !cleanAnchor && !learnedApi && !(Array.isArray(res.ckSteps) && res.ckSteps.length))) return false;
    var prevPage = st.ckPage || '';
    var pickedBtn = !!(res.ckBtnSelector || res.ckBtnText || cleanAnchor);
    var orgT = siteOrigin(st);
    if (res.ckUrl) {
      var ckU = String(res.ckUrl);
      if (orgT && originOf(ckU) === orgT) {
        try { var _ckU=new URL(ckU); st.ckPage=(_ckU.pathname||'/')+_ckU.search+_ckU.hash; } catch(eCkU) { st.ckPage='/'; }
        st.ckFound = null;
        st.ckTriedAt = null;
      }
    }
    if (learnedApi && orgT && originOf(learnedApi.url) === orgT && !(st.ckApi && st.ckApi.custom)) st.ckApi = learnedApi;
    else if (!(st.ckApi && st.ckApi.custom)) delete st.ckApi;
    delete st.ckTriggerDiag;
    if (pickedBtn) {
      if (res.ckBtnSelector) st.ckBtnSelector = String(res.ckBtnSelector);
      else delete st.ckBtnSelector;
      if (res.ckBtnText) st.ckBtnText = String(res.ckBtnText);
      else delete st.ckBtnText;
      if (cleanAnchor) st.ckBtnAnchor = cleanAnchor;
      else delete st.ckBtnAnchor;
      if (res.ckAnchor && res.ckAnchor.needVisible) {
        st.ckNeedVisible = true;
        if (!(st.ckApi && st.ckApi.custom)) delete st.ckApi;
      }
      var cleanSteps = normalizeCkSteps(res.ckSteps);
      if (cleanSteps.length) st.ckSteps = cleanSteps;
      else delete st.ckSteps;
    } else if (res.ckUrl) {
      if (st.ckPage !== prevPage) {
        delete st.ckBtnSelector;
        delete st.ckBtnText;
        delete st.ckBtnAnchor;
      }
      var cleanStepsUrl = normalizeCkSteps(res.ckSteps);
      if (cleanStepsUrl.length) st.ckSteps = cleanStepsUrl;
      else if (st.ckPage !== prevPage) delete st.ckSteps;
    } else if (Array.isArray(res.ckSteps)) {
      var cleanStepsOnly = normalizeCkSteps(res.ckSteps);
      if (cleanStepsOnly.length) st.ckSteps = cleanStepsOnly;
      else delete st.ckSteps;
    }
    saveStations('now');
    return true;
  }
  function describeTaughtCk(st, res) {
    if (!res) return '';
    var stN = Array.isArray(res.ckSteps) ? res.ckSteps.length : 0;
    var stTag = stN > 0 ? ('（含 ' + stN + ' 步菜单）') : '';
    var anc = normalizeCkAnchor(res.ckAnchor);
    var ancTag = (!stTag && anc && anc.pos) ? '（含位置锚点）' : '';
    if (res.ckApi && res.ckApi.url) {
      return '已自动学会本站签到' + (res.ckBtnText ? ('「' + String(res.ckBtnText).slice(0, 12) + '」') : '') + ' · 下次直连快签';
    }
    var visTag = (res.ckAnchor && res.ckAnchor.needVisible) ? ' · 已自动开启安全验证签到' : '';
    if (res.ckBtnText) return '已绑定签到按钮「' + String(res.ckBtnText).slice(0, 16) + '」' + stTag + ancTag + visTag;
    if (res.ckBtnSelector) return '已选中签到按钮（' + String(res.ckBtnSelector).slice(0, 22) + '）' + stTag + ancTag;
    if (anc && anc.kw) return '已绑定模糊关键词「' + anc.kw.slice(0, 16) + '」' + stTag + ancTag;
    if (res.ckUrl) return '已记住签到页 ' + (st && st.ckPage ? st.ckPage : '');
    return '已保存签到设置';
  }
