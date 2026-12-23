  /* ================= v3.9.3 签到触发能力判断引擎（只读不点击，支持自定义页/按钮实测） ================= */
  var ckTriggerBusy = false;
  function renderCkCfgTestBox(diag, runningText) {
    var box = document.getElementById('ckCfgTestMsg');
    var btn = document.getElementById('ckCfgTestBtn');
    if (btn) {
      btn.disabled = !!runningText;
      btn.textContent = runningText ? '正在真页检测触发能力…' : '检测能否正常触发签到';
    }
    if (!box) return;
    if (runningText) {
      box.className = 'ck-trig-box show';
      box.innerHTML = '<i class="mini-spin"></i>' + esc(runningText);
      return;
    }
    if (!diag) { box.className = 'ck-trig-box'; box.textContent = ''; box.removeAttribute('data-stamp-sig'); return; }
    box.className = 'ck-trig-box show ' + (diag.ok ? 'ok' : (diag.kind === 'expired' || diag.kind === 'nologin' ? 'err' : 'warn'));
    box.textContent = diag.text + (diag.at ? (' · ' + fmtTime(diag.at)) : '');
    stampEl(box, (diag.ok ? 'ok' : diag.kind) + ':' + (diag.at || '') + ':' + diag.text);
  }
  async function syncAcctWebStorage(st, cred, opts) {
    if (!st) return;
    opts = opts || {};
    cred = cred || getCred(st) || {};
    var org = siteOrigin(st);
    var isPeer = hasSameOriginPeer(st);
    var fam = stationFamily(st);
    var doWork = async function () {
      if (isPeer) switchNativeAcctSession(st);
      if (!hasWebLs()) return;
      var nativeSnap = null;
      if (window.MuseBridge && typeof MuseBridge.acctLsGet === 'function') {
        try { nativeSnap = parseJsonSafe(MuseBridge.acctLsGet(org, acctKeyOf(st))); } catch (eLs) {}
      }
      var hasCustomSnap = !!(nativeSnap && Object.keys(nativeSnap).length > 0);
      var hasAnyAuth = !!(cred.webToken || cred.webRefresh || cred.webAccessToken || cred.webUserRaw || hasCustomSnap);
      var needSync = !!opts.forceSync || isPeer || (hasAnyAuth && (fam === 'sub2' || fam === 'voapi' || hasCustomSnap));
      if (!needSync) return;
      var basePairs = (isPeer || opts.forceSync) ? {
        auth_token: cred.webToken || '',
        refresh_token: cred.webRefresh || '',
        access_token: cred.webAccessToken || cred.webToken || '',
        token: cred.webToken || '',
        auth_user: cred.webUserRaw || '',
        user: cred.webUserRaw || '',
        __clearSess: '1'
      } : { __clearSess: '1' };
      var pairs = Object.assign(basePairs, nativeSnap || {});
      if (cred.webToken) { pairs.auth_token = cred.webToken; pairs.token = cred.webToken; }
      if (cred.webAccessToken) pairs.access_token = cred.webAccessToken;
      else if (cred.webToken) pairs.access_token = cred.webToken;
      if (cred.webRefresh) pairs.refresh_token = cred.webRefresh;
      else if (isPeer || opts.forceSync) pairs.refresh_token = '';
      if (cred.webUserRaw) { pairs.auth_user = cred.webUserRaw; pairs.user = cred.webUserRaw; }
      else if (fam === 'newapi' && !pairs.user && (cred.webUserId || cred.userId)) {
        var synthUid = cred.webUserId || cred.userId;
        pairs.user = JSON.stringify({ id: Number(synthUid) || synthUid });
      }
      if (hasNativeLsOnlyClear()) pairs.__clearLsOnly = '1';
      try { await Promise.race([webWriteLsNative(org + '/', pairs), sleepMs(4000)]); } catch (e) {}
    };
    if (isPeer && !opts.skipLock) await withOriginWebLock(org, doWork);
    else await doWork();
  }
  /* 签到重登失败回滚：恢复事前 cred 副本＋原生会话快照＋LS，
   清掉本次失败落的 reloginBlock（健康站不被打成需重登），
   同时落 30 分钟退避戳——自动签到冷却期内不再重试，手动
   签到（非 silent）仍可绕过。banned/cross-account 不回滚。 */
async function ckRollbackReloginSession(st, credBackup, lr) {
  if (!st || !credBackup) return false;
  if (lr && (lr.reason === 'banned' || lr.reason === 'cross-account' || lr.banned)) return false;
  try {
    setCred(st, Object.assign({}, credBackup));
    switchNativeAcctSession(st);
    if (typeof syncAcctWebStorage === 'function') {
      await syncAcctWebStorage(st, credBackup, { forceSync: true });
    }
    if (typeof clearReloginBlock === 'function') clearReloginBlock(st);
    st.reloginBackoffUntil = Date.now() + 30 * 60 * 1000;
    st.sessionError = null;
    if (st.loginCheck && st.loginCheck.state === 'expired') st.loginCheck = null;
    if (st.state === 'needlogin') st.state = 'idle';
    saveStations();
    return true;
  } catch (eRbCk) { return false; }
}
function ckReloginCooldownText(st) {
  var cdMs = (typeof reloginCooldownRemainingMs === 'function') ? reloginCooldownRemainingMs(st) : 0;
  var cdTxt = (cdMs > 0 && typeof fmtCooldownRemaining === 'function')
    ? (' · ' + fmtCooldownRemaining(cdMs) + '后自动重试') : '';
  return (st.reloginBlockText || '自动重登冷却中') + cdTxt;
}
async function dryProbeCheckinPage(st, url, sel, text, steps, anchor) {
    if (!hasWebAct()) {
      return { ok: false, kind: 'noact', mode: 'page', text: '当前为预览环境 · 真机可实测页面触发', at: Date.now() };
    }
    var hint = buildCkHint(st, { sel: sel || '', text: text || '', steps: steps !== undefined ? steps : (st && st.ckSteps), anchor: anchor !== undefined ? anchor : (st && st.ckBtnAnchor), dry: 1 });
    var r = await withOriginWebLock(siteOrigin(st), async function () {
      switchNativeAcctSession(st);
      await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true });
      return await webActNative(url, hint);
    });
    if (!r || r.error || r.timeout) {
      return { ok: false, kind: 'timeout', mode: 'page', text: '无法触发 · 签到页加载超时或异常', at: Date.now() };
    }
    if (r.needLogin) {
      return { ok: false, kind: 'expired', mode: 'page', text: '无法触发 · 签到页跳转到了登录页（需重登）', at: Date.now() };
    }
    if (r.challenge) {
      return { ok: false, kind: 'challenge', mode: 'page', text: '受阻 · 人机验证未自动通过，需本人处理', at: Date.now() };
    }
    var chTag = fmtChTag(r);
    var pathN = (Number(r.stepsUsed) || 0) + (Number(r.navUsed) || 0);
    var menuTag = pathN > 0 ? ('经 ' + pathN + ' 步菜单') : ((Number(r.expanded) || 0) > 0 ? '经自动展开菜单' : '');
    if (r.alreadyHint) {
      /* P1: 全文/禁用按钮只作提示，不落戳，须状态接口/流水复核 */
      return { ok: false, alreadyHint: true, kind: 'hint', mode: 'page', chPassed: !!r.chPassed, chMs: r.chMs || 0,
        text: '页面文案提示今日已签（未核实）· 需状态接口或流水确认', at: Date.now() };
    }
    if (r.triggerable && r.already) {
      return { ok: true, already: true, kind: 'ok', mode: 'page', chPassed: !!r.chPassed, chMs: r.chMs || 0,
        text: '可正常触发 · ' + (menuTag ? (menuTag + ' · ') : '') + '页面显示今日已签' + chTag, at: Date.now() };
    }
    if (r.triggerable && r.found) {
      var byLabel = r.matchedBy === 'sel' ? '自定义选择器'
        : (r.matchedBy === 'text' ? '自定义按钮文字'
        : (r.matchedBy === 'anchor' ? '位置与上下文锚点'
        : (r.matchedBy === 'kw' ? '模糊关键词'
        : (r.matchedBy === 'pos' ? '屏幕位置锚点' : '签到按钮'))));
      var ifTag = r.viaIframe ? '（内嵌页穿透）' : '';
      return { ok: true, kind: 'ok', mode: 'page', chPassed: !!r.chPassed, chMs: r.chMs || 0,
        text: '可正常触发 · ' + (menuTag ? (menuTag + '命中') : '命中') + byLabel + '「' + (r.text || '签到') + '」' + ifTag + chTag,
        at: Date.now() };
    }
    return { ok: false, kind: 'notfound', mode: 'page',
      text: '无法触发 · 未找到可点签到按钮（当前落页 ' + (r.url || url) + '）', at: Date.now() };
  }
  async function testCheckinTriggerOne(st, overrideCfg, triggerOnly) {
    var wantDisabled = (overrideCfg && overrideCfg.disabled !== undefined) ? !!overrideCfg.disabled : isCheckinDisabled(st);
    if (wantDisabled) {
      return { ok: true, kind: 'disabled', mode: 'none', text: '已关闭签到 · 自动跳过', at: Date.now() };
    }
    var cred = getCred(st) || {};
    var hasToken = st.type === 'newapi' && cred.token && cred.userId;
    var hasSession = !!(cred.sessionOk || cred.webToken);
    if (!hasToken && !hasSession) {
      return { ok: false, kind: 'nologin', mode: 'none', text: '无法触发 · 当前未登录', at: Date.now() };
    }
    var wantRelogin = (overrideCfg && overrideCfg.relogin !== undefined) ? !!overrideCfg.relogin : isReloginCk(st);
    if (wantRelogin) {
      if (!st.webLogin || !hasWebLogin()) {
        return { ok: false, kind: 'noweb', mode: 'relogin', text: '无法触发 · 未开启网页登录', at: Date.now() };
      }
      if (reloginBlockedNow(st, false)) {
        return { ok: false, kind: 'blocked', mode: 'relogin', text: '受阻 · ' + (st.reloginBlockText || '需人工重登'), at: Date.now() };
      }
      return { ok: true, kind: 'ok', mode: 'relogin', text: '可正常触发 · 自动退出重登 GitHub 签到', at: Date.now() };
    }
    var wantVisitCk = (overrideCfg && overrideCfg.visitCk !== undefined) ? !!overrideCfg.visitCk : isVisitCk(st);
    if (wantVisitCk) {
      var vTarget = (overrideCfg && overrideCfg.url) ? overrideCfg.url : (st.ckPage ? sub2CkPageUrl(st) : (siteOrigin(st) + (st.checkinPath || '/dashboard/overview')));
      try {
        var fr = await sessionFetch(vTarget, { timeoutMs: 6500, acctKey: acctKeyOf(st) });
        if (wafShielded(fr)) {
          return { ok: false, kind: 'challenge', mode: 'visit', text: '受阻 · 人机盾拦截访问页', at: Date.now() };
        }
        if (fr && (fr.status === 401 || fr.status === 403)) {
          return { ok: false, kind: 'expired', mode: 'visit', text: '无法触发 · 登录已失效', at: Date.now() };
        }
        if (!fr || !fr.status || fr.status < 200 || fr.status >= 300) {
          var stCode = (fr && fr.status) ? ('HTTP ' + fr.status) : '网络不通';
          return { ok: false, kind: 'fail', mode: 'visit', text: '无法触发 · 访问页返回异常（' + stCode + '）', at: Date.now() };
        }
        return { ok: true, kind: 'ok', mode: 'visit', text: '可正常触发 · 页面可访问（首登/首访自动到账）', at: Date.now() };
      } catch (e) {
        return { ok: false, kind: 'fail', mode: 'visit', text: '无法触发 · 访问页网络异常', at: Date.now() };
      }
    }
    var hasCustomPage = !!(overrideCfg && (overrideCfg.url || overrideCfg.sel || overrideCfg.text || (overrideCfg.steps && overrideCfg.steps.length) || normalizeCkAnchor(overrideCfg.anchor)))
      || hasCustomCheckinPage(st);
    var wantVisible = (overrideCfg && overrideCfg.visible !== undefined) ? !!overrideCfg.visible : !!st.ckNeedVisible;
    var ovApiUrl = (overrideCfg && overrideCfg.api !== undefined) ? overrideCfg.api : ((st.ckApi && st.ckApi.url) || '');
    if (hasCustomPage || wantVisible) {
      var tUrl = (overrideCfg && overrideCfg.url) ? overrideCfg.url : (st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st));
      var tSel = overrideCfg ? (overrideCfg.sel || '') : (st.ckBtnSelector || '');
      var tTxt = overrideCfg ? (overrideCfg.text || '') : (st.ckBtnText || '');
      var tSteps = (overrideCfg && overrideCfg.steps !== undefined) ? overrideCfg.steps : (st.ckSteps || []);
      var tAnchor = (overrideCfg && overrideCfg.anchor !== undefined) ? overrideCfg.anchor : (st.ckBtnAnchor || null);
      var pr = await dryProbeCheckinPage(st, tUrl, tSel, tTxt, tSteps, tAnchor);
      if (wantVisible && pr && pr.kind === 'challenge') {
        pr = { ok: true, kind: 'ok', mode: 'visible', text: '可正常触发 · 签到时将打开可见页自动过验证', at: Date.now() };
      }
      if (!triggerOnly && !overrideCfg) {
        if (pr.already) { var logTrig = await ckConfirmAlreadyByLog(st, 'page_log'); if (!logTrig && pr.ok) markCheckinWired(st); }
        else if (pr.ok) markCheckinWired(st);
      }
      return pr;
    }
    if (ovApiUrl) {
      var sameOrgApi = originOf(ovApiUrl) === siteOrigin(st) || (st.apiHost && originOf(ovApiUrl) === originOf(st.apiHost));
      if (!sameOrgApi) {
        return { ok: true, kind: 'ok', mode: 'api', text: '可正常触发 · 已配跨站自定义 HTTP 签到模板（不发实签请求）', at: Date.now() };
      }
      return { ok: true, kind: 'ok', mode: 'api', text: '可正常触发 · 已配直调签到接口（不发实签请求）', at: Date.now() };
    }
    /* 标准 API 家族只读探测，API 不可用时自动干跑页面兜底 */
    try {
      if (st.adapterResolved === 'generic' && st.genStyle === 'chatgpt2api') {
        var gs0 = await genericCkStats(st, cred);
        if (gs0.needLogin) return { ok: false, kind: 'expired', mode: 'api', text: '无法触发 · 登录已失效', at: Date.now() };
        if (!gs0.absent && !gs0.error) {
          if (!triggerOnly) { if (gs0.claimed) markCheckinDone(st); else markCheckinWired(st); }
          return { ok: true, kind: 'ok', mode: 'api', text: '可正常签到 · 接口直连', at: Date.now() };
        }
      } else if (st.adapterResolved === 'voapi') {
        var vs = await voapiCkStats(st, cred);
        if (vs.needLogin) return { ok: false, kind: 'expired', mode: 'api', text: '无法触发 · 登录已失效', at: Date.now() };
        if (!vs.absent && !vs.error) {
          if (!triggerOnly) { if (vs.claimed) markCheckinDone(st); else markCheckinWired(st); }
          return { ok: true, kind: 'ok', mode: 'api', text: '可正常签到 · 接口直连', at: Date.now() };
        }
      } else if (stationFamily(st) === 'sub2') {
        var styles = st.checkinStyle ? [st.checkinStyle, st.checkinStyle === 'a' ? 'b' : 'a'] : ['a', 'b'];
        var sResults;
        if (!st.checkinStyle) {
          sResults = await Promise.all([sub2CkStatusA(st, cred), sub2CkStatusB(st, cred)]);
        } else {
          var sFirst = styles[0] === 'a' ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred);
          if (sFirst && !sFirst.absent && !sFirst.error && !sFirst.unknown) sResults = [sFirst];
          else sResults = [sFirst, styles[1] === 'a' ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred)];
        }
        for (var si = 0; si < sResults.length; si++) {
          var sres = sResults[si];
          if (!sres || sres.absent) continue;
          if (sres.needLogin) return { ok: false, kind: 'expired', mode: 'api', text: '无法触发 · 登录已失效', at: Date.now() };
          if (sres.error || sres.unknown) continue;
          if (!sres.enabled) break;
          if (st.checkinStyle !== styles[si]) st.checkinStyle = styles[si];
          if (!triggerOnly) { if (sres.claimed) markCheckinDone(st); else markCheckinWired(st); }
          return { ok: true, kind: 'ok', mode: 'api', text: '可正常签到 · 接口直连', at: Date.now() };
        }
      } else {
        var useSession = !(cred.token && cred.userId);
        var auth = await newApiCkAuth(st, cred, useSession);
        if (useSession && auth.expired) {
          return { ok: false, kind: 'expired', mode: 'api', text: '无法触发 · 登录已失效', at: Date.now() };
        }
        if (st.veloera) {
          var vr = await veloeraCkStatus(st, auth);
          if (vr.needLogin) return { ok: false, kind: 'expired', mode: 'api', text: '无法触发 · 登录已失效', at: Date.now() };
          if (!vr.absent && !vr.error) {
            if (!vr.canCheckIn && st.veloeraCk === false) {
              /* 开关关闭，继续探测页面 */
            } else {
              if (!triggerOnly) {
                if (!vr.canCheckIn) { var logTrigV = await ckConfirmAlreadyByLog(st, 'veloera_log'); if (!logTrigV) markCheckinWired(st); }
                else markCheckinWired(st);
              }
              return { ok: true, kind: 'ok', mode: 'api', text: vr.canCheckIn ? '可正常签到 · 接口直连' : '当前不可签（未确认已签）· 接口直连', at: Date.now() };
            }
          }
        } else {
          var g = await auth.fetcher(siteOrigin(st) + '/api/user/checkin', { headers: auth.headers, timeoutMs: 6500 });
          if (useSession && !wafShielded(g) && (g.status === 401 || g.status === 403)) {
            return { ok: false, kind: 'expired', mode: 'api', text: '无法触发 · 登录已失效', at: Date.now() };
          }
          var gj = parseJsonSafe(g && g.text);
          if (g && g.ok && gj && gj.success !== false && gj.data && gj.data.enabled !== false) {
            var cl = ckTodayClaimedFromData(gj.data) === true;
            if (!triggerOnly) { if (cl) markCheckinDone(st); else markCheckinWired(st); }
            return { ok: true, kind: 'ok', mode: 'api', text: '可正常签到 · 接口直连', at: Date.now() };
          }
        }
      }
      var resolvedUrl = await ckPageUrlResolved(st);
      return await dryProbeCheckinPage(st, resolvedUrl, '', '');
    } catch (e) {
      return { ok: false, kind: 'fail', mode: 'api', text: '无法触发 · 检测异常', at: Date.now() };
    }
  }
  async function autoVerifyCkTrigger(st, silentTip, leadText) {
    if (!st) return null;
    if (!silentTip) tipMsg((leadText ? (leadText + ' · ') : '已保存 · ') + '正在检测能否正常触发…', 3200);
    var diag = await testCheckinTriggerOne(st, null);
    st.ckTriggerDiag = diag;
    saveStations();
    syncStationBgUi(st.id);
    if (document.getElementById('ckHubOverlay').classList.contains('open')) renderCkHub();
    if (!silentTip) tipMsg((leadText ? (leadText + ' · ') : (st.name + ' · ')) + diag.text, 3400, (diag && diag.ok) ? 'ok' : ((diag && (diag.kind === 'expired' || diag.kind === 'fail')) ? 'err' : 'warn'));
    return diag;
  }

  var ckCfgId = null;
  var ckCfgStepsOrigStr = '';
  function formatCkAnchorHint(anc) {
    anc = normalizeCkAnchor(anc);
    if (!anc) return '可视化定位时自动采集屏幕位置与周围文字锚点';
    var parts = [];
    if (anc.pos) parts.push('位置(' + Math.round(anc.pos.rx * 100) + '%, ' + Math.round(anc.pos.ry * 100) + '%)');
    if (anc.ctx) parts.push('周围「' + anc.ctx.slice(0, 18) + (anc.ctx.length > 18 ? '…' : '') + '」');
    if (anc.kw) parts.push('关键词「' + anc.kw.slice(0, 16) + '」');
    return '✓ 已采集锚点：' + parts.join(' · ');
  }
  function syncCkCfgAdvUi(st) {
    var advDet = document.getElementById('ckCfgAdvDetails');
    if (advDet) advDet.open = false;
    var advN = 0;
    if (st) {
      if (hasCkSteps(st)) advN++;
      if (st.ckBtnText || st.ckBtnSelector) advN++;
      if (normalizeCkAnchor(st.ckBtnAnchor)) advN++;
      if (st.ckApi && st.ckApi.url) advN++;
      if (isReloginCk(st)) advN++;
      if (isVisitCk(st)) advN++;
      if (st.ckNeedVisible) advN++;
      if (Number(st.ckDelaySec) > 0) advN++;
    }
    var advBadge = document.getElementById('ckCfgAdvBadge');
    if (advBadge) advBadge.textContent = advN ? ('已配置 ' + advN + ' 项') : '路径 · 按钮 · 锚点 · 接口 · 模式';
    var rstRow = document.getElementById('ckCfgResetRow');
    if (rstRow) {
      var hasCustom = !!(st && (st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st) || normalizeCkAnchor(st.ckBtnAnchor) || (st.ckApi && st.ckApi.url) || st.reloginCk || st.visitCk !== undefined || st.ckNeedVisible || Number(st.ckDelaySec) > 0));
      rstRow.style.display = hasCustom ? '' : 'none';
    }
  }
  function openCkCfg(id) {
    var st = byId(id);
    if (!st) return;
    ckCfgId = id;
    document.getElementById('ckCfgTitle').textContent = st.name + ' · 签到页与按钮';
    document.getElementById('ckCfgUrl').value = st.ckPage
      ? (/^https?:\/\//i.test(st.ckPage) ? st.ckPage : siteOrigin(st) + st.ckPage) : '';
    var stepsEl = document.getElementById('ckCfgSteps');
    var stepsHint = document.getElementById('ckCfgStepsHint');
    var cleanSt = normalizeCkSteps(st.ckSteps);
    ckCfgStepsOrigStr = formatCkStepsInput(cleanSt);
    if (stepsEl) stepsEl.value = ckCfgStepsOrigStr;
    if (stepsHint) {
      if (cleanSt.length) {
        stepsHint.textContent = '✓ 已记录 ' + cleanSt.length + ' 步前置菜单路径（未改写本框时保留精确选择器）';
        stepsHint.style.color = 'var(--green)';
      } else {
        stepsHint.textContent = '最多 4 步，多步用 → 或 | 分隔，支持菜单文字或 CSS 选择器；未填时也会自动展开折叠侧边栏与二级菜单';
        stepsHint.style.color = '';
      }
    }
    document.getElementById('ckCfgBtn').value = st.ckBtnSelector || st.ckBtnText || '';
    var kwEl = document.getElementById('ckCfgKw');
    var ancCur = normalizeCkAnchor(st.ckBtnAnchor);
    if (kwEl) kwEl.value = (ancCur && ancCur.kw) || '';
    var ancHint = document.getElementById('ckCfgAnchorHint');
    if (ancHint) {
      ancHint.textContent = formatCkAnchorHint(ancCur);
      ancHint.style.color = ancCur ? 'var(--green)' : '';
    }
    var apiEl = document.getElementById('ckCfgApi');
    if (apiEl) apiEl.value = (st.ckApi && st.ckApi.url) ? st.ckApi.url : '';
    var apiMethodEl = document.getElementById('ckCfgApiMethod');
    if (apiMethodEl) apiMethodEl.value = (st.ckApi && st.ckApi.method && /^(GET|POST|PUT|PATCH)$/i.test(st.ckApi.method)) ? st.ckApi.method.toUpperCase() : 'POST';
    var apiHdrEl = document.getElementById('ckCfgApiHeaders');
    if (apiHdrEl) apiHdrEl.value = (st.ckApi && st.ckApi.headers && typeof st.ckApi.headers === 'object' && Object.keys(st.ckApi.headers).length) ? JSON.stringify(st.ckApi.headers) : '';
    var apiBodyEl = document.getElementById('ckCfgApiBody');
    if (apiBodyEl) apiBodyEl.value = (st.ckApi && typeof st.ckApi.body === 'string') ? st.ckApi.body : '';
    var apiOkEl = document.getElementById('ckCfgApiOk');
    if (apiOkEl) apiOkEl.value = (st.ckApi && typeof st.ckApi.okMatch === 'string') ? st.ckApi.okMatch : '';
    var rlCb = document.getElementById('ckCfgRelogin');
    if (rlCb) rlCb.checked = isReloginCk(st);
    var vsCb = document.getElementById('ckCfgVisit');
    if (vsCb) vsCb.checked = isVisitCk(st);
    var visCb = document.getElementById('ckCfgVisible');
    if (visCb) visCb.checked = !!st.ckNeedVisible;
    var delayEl = document.getElementById('ckCfgDelaySec');
    if (delayEl) {
      var curD = Number(st.ckDelaySec) || 0;
      delayEl.value = curD > 0 ? String(curD) : '';
    }
    var enCb = document.getElementById('ckCfgEnabled');
    if (enCb) enCb.checked = !isCheckinDisabled(st);
    var hint = document.getElementById('ckCfgBtnHint');
    if (hint) {
      if (st.ckBtnText && st.ckBtnSelector) {
        hint.textContent = '✓ 已绑定按钮「' + st.ckBtnText + '」· 选择器：' + st.ckBtnSelector;
        hint.style.color = 'var(--green)';
      } else if (st.ckBtnText) {
        hint.textContent = '✓ 已绑定按钮文字：「' + st.ckBtnText + '」';
        hint.style.color = 'var(--green)';
      } else if (st.ckBtnSelector) {
        hint.textContent = '✓ 已绑定按钮选择器：' + st.ckBtnSelector;
        hint.style.color = 'var(--green)';
      } else {
        hint.textContent = '支持按钮文字或网页选择器';
        hint.style.color = '';
      }
    }
    syncCkCfgAdvUi(st);
    renderCkCfgTestBox(st.ckTriggerDiag || null, '');
    openSheet2('ckCfg');
  }
  function closeCkCfg() { closeSheet2('ckCfg'); }
  async function testCkCfgTrigger() {
    var st = ckCfgId ? byId(ckCfgId) : null;
    if (!st || ckTriggerBusy) return;
    ckTriggerBusy = true;
    try {
    var rawU = document.getElementById('ckCfgUrl').value.trim();
    var btnVal = document.getElementById('ckCfgBtn').value.trim();
    var stepsElT = document.getElementById('ckCfgSteps');
    var rawStepsT = stepsElT ? stepsElT.value.trim() : '';
    var ovSteps = (rawStepsT === ckCfgStepsOrigStr) ? normalizeCkSteps(st.ckSteps) : parseCkStepsInput(rawStepsT);
    var ovUrl = '';
    if (rawU) {
      var normU = normalizeCkPageInput(rawU, siteOrigin(st));
      ovUrl = /^https?:\/\//i.test(normU) ? normU : (siteOrigin(st) + normU);
    }
    var ovSel = '', ovTxt = '';
    if (btnVal) {
      if (isCssSelectorToken(btnVal)) {
        ovSel = btnVal;
        if (btnVal === (st.ckBtnSelector || '') && st.ckBtnText) ovTxt = st.ckBtnText;
      } else ovTxt = btnVal;
    }
    var kwElT = document.getElementById('ckCfgKw');
    var rawKwT = kwElT ? kwElT.value.replace(/\s+/g, ' ').trim().slice(0, 48) : '';
    var baseAncT = normalizeCkAnchor(st.ckBtnAnchor);
    var ovAnchor = null;
    if (rawKwT || baseAncT) {
      ovAnchor = normalizeCkAnchor({
        kw: rawKwT,
        ctx: (baseAncT && baseAncT.ctx) || '',
        pos: (baseAncT && baseAncT.pos) || null
      });
    }
    var savedKw = (baseAncT && baseAncT.kw) || '';
    var apiElT = document.getElementById('ckCfgApi');
    var rawApiT = apiElT ? apiElT.value.trim() : '';
    var ovApi = '';
    if (rawApiT) {
      if (!/^https?:\/\//i.test(rawApiT) && rawApiT.charAt(0) !== '/') rawApiT = '/' + rawApiT;
      ovApi = /^https?:\/\//i.test(rawApiT) ? upHttps(rawApiT) : (siteOrigin(st) + rawApiT);
    }
    var rlCbT = document.getElementById('ckCfgRelogin');
    var ovRelogin = rlCbT ? !!rlCbT.checked : isReloginCk(st);
    var vsCbT = document.getElementById('ckCfgVisit');
    var ovVisitCk = vsCbT ? !!vsCbT.checked : isVisitCk(st);
    var visCbT = document.getElementById('ckCfgVisible');
    var ovVisible = visCbT ? !!visCbT.checked : !!st.ckNeedVisible;
    var delayElT = document.getElementById('ckCfgDelaySec');
    var ovDelaySec = delayElT ? (parseInt(delayElT.value, 10) || 0) : (Number(st.ckDelaySec) || 0);
    if (ovDelaySec < 0) ovDelaySec = 0; else if (ovDelaySec > 30) ovDelaySec = 30;
    var enCbT = document.getElementById('ckCfgEnabled');
    var ovDisabled = enCbT ? !enCbT.checked : isCheckinDisabled(st);
    var savedApiU = (st.ckApi && st.ckApi.url) || '';
    var overrideCfg = (ovUrl || ovSel || ovTxt || ovSteps.length || rawStepsT !== ckCfgStepsOrigStr || rawKwT !== savedKw || ovAnchor || ovApi !== savedApiU || ovRelogin !== isReloginCk(st) || ovVisitCk !== isVisitCk(st) || ovVisible !== !!st.ckNeedVisible || ovDelaySec !== (Number(st.ckDelaySec) || 0) || ovDisabled !== isCheckinDisabled(st))
      ? { url: ovUrl || '', sel: ovSel, text: ovTxt, steps: ovSteps, anchor: ovAnchor, api: ovApi, relogin: ovRelogin, visitCk: ovVisitCk, visible: ovVisible, delaySec: ovDelaySec, disabled: ovDisabled } : null;
    renderCkCfgTestBox(null, ovDisabled ? '当前已勾选关闭签到…' : (ovRelogin ? '正在检测重登型签到配置…' : '正在只读检测页面与签到按钮（不执行实际签到）…'));
    try {
      var diag = await testCheckinTriggerOne(st, overrideCfg);
      if (!ovDisabled) st.ckTriggerDiag = diag; else delete st.ckTriggerDiag;
      saveStations();
      renderCkCfgTestBox(diag, '');
      syncCkTriggerViews(st.id);
    } finally {
      ckTriggerBusy = false;
    }
    } finally {
      ckTriggerBusy = false;
    }
  }
  function saveCkCfg() {
    var st = ckCfgId ? byId(ckCfgId) : null;
    if (!st) { closeCkCfg(); return; }
    var rawU = document.getElementById('ckCfgUrl').value.trim();
    if (rawU) {
      st.ckPage = normalizeCkPageInput(rawU, siteOrigin(st));
      st.ckFound = null; st.ckTriedAt = null;
    } else {
      delete st.ckPage;
    }
    var stepsEl2 = document.getElementById('ckCfgSteps');
    if (stepsEl2) {
      var rawSteps2 = stepsEl2.value.trim();
      if (!rawSteps2) {
        delete st.ckSteps;
      } else if (rawSteps2 !== ckCfgStepsOrigStr) {
        var parsedSt = parseCkStepsInput(rawSteps2);
        if (parsedSt.length) st.ckSteps = parsedSt;
        else delete st.ckSteps;
      }
    }
    var btnVal = document.getElementById('ckCfgBtn').value.trim();
    var prevSel2 = st.ckBtnSelector || '', prevTxt2 = st.ckBtnText || '';
    if (btnVal) {
      if (isCssSelectorToken(btnVal)) {
        if (st.ckBtnSelector !== btnVal) delete st.ckBtnText;
        st.ckBtnSelector = btnVal;
      } else {
        st.ckBtnText = btnVal; delete st.ckBtnSelector;
      }
    } else {
      delete st.ckBtnText; delete st.ckBtnSelector;
    }
    var kwEl2 = document.getElementById('ckCfgKw');
    if (kwEl2) {
      var rawKw2 = kwEl2.value.replace(/\s+/g, ' ').trim().slice(0, 48);
      var btnChanged2 = ((st.ckBtnSelector || '') !== prevSel2) || ((st.ckBtnText || '') !== prevTxt2);
      var oldAnc2 = normalizeCkAnchor(st.ckBtnAnchor);
      var nextAnc2 = normalizeCkAnchor({
        kw: rawKw2,
        ctx: (!btnChanged2 && oldAnc2 && oldAnc2.ctx) || '',
        pos: (!btnChanged2 && oldAnc2 && oldAnc2.pos) || null
      });
      if (nextAnc2) st.ckBtnAnchor = nextAnc2;
      else delete st.ckBtnAnchor;
    }
    var apiEl2 = document.getElementById('ckCfgApi');
    var rawApi = apiEl2 ? apiEl2.value.trim() : '';
    if (rawApi) {
      if (!/^https?:\/\//i.test(rawApi) && rawApi.charAt(0) !== '/') rawApi = '/' + rawApi;
      var fullApi = /^https?:\/\//i.test(rawApi) ? upHttps(rawApi) : (siteOrigin(st) + rawApi);
      var apiMethodEl2 = document.getElementById('ckCfgApiMethod');
      var mVal = (apiMethodEl2 && /^(GET|POST|PUT|PATCH)$/i.test(apiMethodEl2.value)) ? apiMethodEl2.value.toUpperCase() : 'POST';
      var apiHdrEl2 = document.getElementById('ckCfgApiHeaders');
      var rawHdr2 = apiHdrEl2 ? apiHdrEl2.value.trim() : '';
      var parsedHdr2 = null;
      if (rawHdr2) {
        try {
          var tmpH = JSON.parse(rawHdr2);
          if (!tmpH || typeof tmpH !== 'object' || Array.isArray(tmpH)) {
            tipMsg('自定义签到请求头必须是 JSON 对象，例如 {"Authorization":"Bearer ${access_token}"}', 3600, 'warn');
            return;
          }
          parsedHdr2 = {};
          Object.keys(tmpH).slice(0, 16).forEach(function (hk) {
            var kClean = String(hk || '').replace(/[\r\n:]/g, '').trim();
            if (!kClean || /^host$|^content-length$|^transfer-encoding$|^connection$/i.test(kClean)) return;
            parsedHdr2[kClean] = String(tmpH[hk] == null ? '' : tmpH[hk]).replace(/[\r\n]/g, ' ').slice(0, 512);
          });
          if (!Object.keys(parsedHdr2).length) parsedHdr2 = null;
        } catch (eHdr) {
          tipMsg('自定义签到请求头 JSON 格式有误，请检查引号与逗号', 3600, 'warn');
          return;
        }
      }
      var apiBodyEl2 = document.getElementById('ckCfgApiBody');
      var bodyVal2 = apiBodyEl2 ? String(apiBodyEl2.value || '').trim().slice(0, 2000) : '';
      var apiOkEl2 = document.getElementById('ckCfgApiOk');
      var okVal2 = apiOkEl2 ? String(apiOkEl2.value || '').trim().slice(0, 160) : '';
      var nextApiObj = {
        url: fullApi,
        method: mVal,
        body: bodyVal2,
        ct: (st.ckApi && st.ckApi.url === fullApi && st.ckApi.ct) || 'application/json',
        custom: true
      };
      if (parsedHdr2) nextApiObj.headers = parsedHdr2;
      if (okVal2) nextApiObj.okMatch = okVal2;
      st.ckApi = nextApiObj;
    } else {
      delete st.ckApi;
    }
    var rlCb2 = document.getElementById('ckCfgRelogin');
    if (rlCb2) st.reloginCk = !!rlCb2.checked;
    var vsCb2 = document.getElementById('ckCfgVisit');
    if (vsCb2) st.visitCk = !!vsCb2.checked;
    var visCb2 = document.getElementById('ckCfgVisible');
    if (visCb2) st.ckNeedVisible = !!visCb2.checked;
    var delayEl2 = document.getElementById('ckCfgDelaySec');
    if (delayEl2) {
      var dSec = parseInt(delayEl2.value, 10);
      if (isFinite(dSec) && dSec > 0) st.ckDelaySec = Math.min(30, dSec);
      else delete st.ckDelaySec;
    }
    var enCb2 = document.getElementById('ckCfgEnabled');
    var wantDis2 = enCb2 ? !enCb2.checked : isCheckinDisabled(st);
    setStationCheckinDisabled(st.id, wantDis2, true);
    delete st.ckTriggerDiag;
    saveStations('now');
    closeCkCfg();
    if (!syncDetailInPlace(st.id)) renderAll(st.id);
    syncToolsBodyInPlace();
    if (wantDis2) {
      tipMsg(st.name + ' · 已关闭签到', 0, 'info');
    } else if (st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st) || normalizeCkAnchor(st.ckBtnAnchor) || (st.ckApi && st.ckApi.url) || st.reloginCk || st.visitCk || st.ckNeedVisible) {
      autoVerifyCkTrigger(st, false);
    } else {
      tipMsg('已保存签到页设置');
    }
  }
  function resetCkCfg() {
    var st = ckCfgId ? byId(ckCfgId) : null;
    if (!st) return;
    delete st.ckPage; delete st.ckBtnText; delete st.ckBtnSelector; delete st.ckSteps; delete st.ckBtnAnchor; delete st.ckApi; delete st.ckTriggerDiag; delete st.ckNeedVisible; delete st.ckDelaySec; if (st.id !== 'agentrouter') delete st.reloginCk; delete st.visitCk;
    ckCfgStepsOrigStr = '';
    var stepsEl3 = document.getElementById('ckCfgSteps'); if (stepsEl3) stepsEl3.value = '';
    var stepsHint3 = document.getElementById('ckCfgStepsHint');
    if (stepsHint3) { stepsHint3.textContent = '最多 4 步，多步用 → 或 | 分隔，支持菜单文字或 CSS 选择器；未填时也会自动展开折叠侧边栏与二级菜单'; stepsHint3.style.color = ''; }
    var kwEl3 = document.getElementById('ckCfgKw'); if (kwEl3) kwEl3.value = '';
    var ancHint3 = document.getElementById('ckCfgAnchorHint');
    if (ancHint3) { ancHint3.textContent = '可视化定位时自动采集屏幕位置与周围文字锚点'; ancHint3.style.color = ''; }
    var apiEl3 = document.getElementById('ckCfgApi'); if (apiEl3) apiEl3.value = '';
    var rlCb3 = document.getElementById('ckCfgRelogin'); if (rlCb3) rlCb3.checked = isReloginCk(st);
    var vsCb3 = document.getElementById('ckCfgVisit'); if (vsCb3) vsCb3.checked = isVisitCk(st);
    var visCb3 = document.getElementById('ckCfgVisible'); if (visCb3) visCb3.checked = false;
    var delayEl3 = document.getElementById('ckCfgDelaySec'); if (delayEl3) delayEl3.value = '';
    var enCb3 = document.getElementById('ckCfgEnabled'); if (enCb3) enCb3.checked = true;
    setStationCheckinDisabled(st.id, false, true);
    st.ckFound = null; st.ckTriedAt = null;
    saveStations();
    document.getElementById('ckCfgUrl').value = '';
    document.getElementById('ckCfgBtn').value = '';
    var btnHint3 = document.getElementById('ckCfgBtnHint');
    if (btnHint3) { btnHint3.textContent = '支持按钮文字或网页选择器'; btnHint3.style.color = ''; }
    syncCkCfgAdvUi(st);
    renderCkCfgTestBox(null, '');
    if (!syncDetailInPlace(st.id)) renderAll(st.id);
    syncToolsBodyInPlace();
    tipMsg('已恢复自动发现签到页');
  }
  var _pickPageOpening = false;
  async function openPickPageFast(st, startUrl) {
    if (_pickPageOpening) return null;
    _pickPageOpening = true;
    try {
      tipMsg('正在打开「' + st.name + '」定位签到页…', 1600);
      switchNativeAcctSession(st);
      if (hasSameOriginPeer(st)) {
        try { await Promise.race([syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true }), sleepMs(1200)]); } catch (eS) {}
      }
      return await openWebNative(startUrl, 'browse', st.name + ' · 定位签到页', { autoPick: true }, acctKeyOf(st));
    } finally {
      _pickPageOpening = false;
    }
  }
  async function pickCkPageManual() {
    var st = ckCfgId ? byId(ckCfgId) : null;
    if (!st) return;
    var startUrl = st.ckPage ? sub2CkPageUrl(st) : stationWebUrl(st);
    closeCkCfg();
    var res = await openPickPageFast(st, startUrl);
    if (saveTaughtCkPage(st, res)) {
      var descP = describeTaughtCk(st, res);
      delete st.ckTriggerDiag;
      if (!syncDetailInPlace(st.id)) renderAll(st.id);
      syncToolsBodyInPlace();
      autoVerifyCkTrigger(st, false, descP);
    }
  }
  /* v3.6.0 工具栏「自定义签到页与按钮」管理中心（v3.9.3 集成逐站 & 批量触发检测） */
  var ckHubTestingId = null;
  var ckHubTestingIds = {};
  var ckHubTestingAll = false;
  function ckHubToggleDisabled(id) {
    var st = byId(id);
    if (!st) return;
    setStationCheckinDisabled(id, !isCheckinDisabled(st));
  }
  function renderCkHub() {
    var el = document.getElementById('ckHubList');
    if (!el) return;
    var customN = 0, okTrigN = 0;
    var activeRows = [], disabledRows = [];
    stations.forEach(function (st) {
      var dis = isCheckinDisabled(st);
      if (dis) {
        disabledRows.push(
          '<div class="ck-row ck-disabled">' +
            '<div class="ck-main">' +
              '<div class="ck-name">' + esc(st.name) + '</div>' +
              '<div class="m-status ck-sub-line">已关闭签到 · 已从签到状态与批量签到排除</div>' +
            '</div>' +
            '<div class="mo-ops">' +
              '<button type="button" class="mini-act ck-on-btn" onclick="ckHubToggleDisabled(\'' + escJs(st.id) + '\')">重新开启</button>' +
            '</div>' +
          '</div>'
        );
        return;
      }
      var hasCustom = !!(st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st) || (st.ckApi && st.ckApi.url) || st.reloginCk);
      if (hasCustom) customN++;
      var diag = st.ckTriggerDiag;
      if (diag && diag.ok) okTrigN++;
      var desc = isReloginCk(st) ? '重登 GitHub 签到'
        : ((st.ckApi && st.ckApi.url) ? '已录接口 · 直调' : (st.ckPage ? ('页：' + st.ckPage) : '自动发现'));
      if (st.ckPage && (st.ckApi && st.ckApi.url)) desc += ' · 页：' + st.ckPage;
      if (hasCkSteps(st)) desc += ' · 路径：' + st.ckSteps.length + '步';
      if (st.ckBtnText || st.ckBtnSelector) desc += ' · 钮：' + (st.ckBtnText || st.ckBtnSelector);
      var trigHtml = '';
      if (ckHubTestingId === st.id || ckHubTestingIds[st.id]) {
        trigHtml = '<div class="m-status ck-sub-line warn"><i class="mini-spin"></i>正在检测能否触发…</div>';
      } else if (diag && diag.text) {
        var tc = diag.ok ? 'ok' : (diag.kind === 'expired' || diag.kind === 'nologin' ? 'err' : 'warn');
        trigHtml = '<div class="m-status ck-sub-line"><span class="' + tc + '">' + esc(diag.text) + '</span></div>';
      }
      activeRows.push(
        '<div class="ck-row">' +
          '<div class="ck-main">' +
            '<div class="ck-name">' + esc(st.name) + '</div>' +
            '<div class="m-status ck-sub-line">' + esc(desc) + '</div>' +
            trigHtml +
          '</div>' +
          '<div class="mo-ops">' +
            '<button type="button" class="mini-act ck-off-btn" onclick="ckHubToggleDisabled(\'' + escJs(st.id) + '\')">关签</button>' +
            '<button type="button" class="mini-act" onclick="ckHubTestOne(\'' + escJs(st.id) + '\')"' + (ckHubTestingAll ? ' disabled' : '') + '>测触发</button>' +
            '<button type="button" class="mini-act on" onclick="ckHubPickPage(\'' + escJs(st.id) + '\')">选页</button>' +
            '<button type="button" class="mini-act" onclick="ckHubOpenCfg(\'' + escJs(st.id) + '\')">设置</button>' +
          '</div>' +
        '</div>'
      );
    });
    var activeN = activeRows.length, offN = disabledRows.length;
    var mainHtml = activeRows.length
      ? activeRows.join('')
      : '<div class="mo-empty">暂无开启签到的站点<br>可在下方展开「已关闭签到」随时重新开启</div>';
    var foldHtml = disabledRows.length
      ? ('<details class="ck-off-fold"' + (!activeRows.length ? ' open' : '') + '><summary><span>已关闭签到（' + offN + ' 家 · 已从签到状态排除）</span><span>展开管理 ▾</span></summary><div class="ck-off-fold-body">' + disabledRows.join('') + '</div></details>')
      : '';
    el.innerHTML = mainHtml + foldHtml;
    var sub = document.getElementById('ckHubSub');
    if (sub) sub.textContent = '可触发 ' + okTrigN + '/' + activeN + (offN ? (' · 已排除 ' + offN + ' 家关签') : (' · 自定义 ' + customN + ' 家'));
    var ab = document.getElementById('ckHubTestAllBtn');
    if (ab) {
      ab.disabled = false;
      ab.classList.toggle('btn-danger-soft', !!ckHubTestingAll);
      ab.classList.toggle('btn-ghost', !ckHubTestingAll);
      ab.textContent = ckHubTestingAll ? '停止检测' : '一键检测全部触发状态';
    }
  }
  function openCkHub() {
    layerPush('ckHub');
    renderCkHub();
    var ov = document.getElementById('ckHubOverlay');
    ov.classList.add('open');
    staggerModalRows(ov, '.ck-row');
  }
  function closeCkHub() {
    document.getElementById('ckHubOverlay').classList.remove('open');
    layerPop('ckHub');
  }
  async function ckHubTestOne(id) {
    var st = byId(id);
    if (!st || ckHubTestingAll || ckHubTestingId) return;
    if (isCheckinDisabled(st)) { tipMsg(st.name + ' 已关闭签到'); return; }
    ckHubTestingId = id;
    renderCkHub();
    try {
      var diag = await testCheckinTriggerOne(st, null, true);
      st.ckTriggerDiag = diag;
      saveStations();
      tipMsg(st.name + ' · ' + diag.text, 0, (diag && diag.ok) ? 'ok' : ((diag && (diag.kind === 'expired' || diag.kind === 'fail')) ? 'err' : 'warn'));
    } finally {
      ckHubTestingId = null;
      syncCkTriggerViews(id);
    }
  }
  var ckHubAbort = null;
  function stopCkHubTestAll() {
    if (!ckHubTestingAll) return;
    if (ckHubAbort) ckHubAbort.stop();
    cancelAllPendingWebActs();
    tipMsg('已停止触发检测');
  }
  async function ckHubTestAllTriggers() {
    if (ckHubTestingAll) { stopCkHubTestAll(); return; }
    if (ckHubTestingId) return;
    if (refreshing || ckBatch.running || connBatch.running || reloginBatch.running) {
      tipMsg('有其他批量任务进行中，请稍后再检测');
      return;
    }
    var ctl = makeBatchAbort();
    ckHubAbort = ctl;
    ckHubTestingAll = true;
    ckHubTestingIds = {};
    renderCkHub();
    var okCnt = 0;
    var taskRows = buildBatchAcctRows().filter(function (r) { return !r.head && !isCheckinDisabled(r.st, r.acct) && !(typeof isAcctBanned === 'function' && isAcctBanned(r.st, r.acct)); });
    if (!taskRows.length) {
      ckHubTestingAll = false; ckHubAbort = null; renderCkHub();
      tipMsg('所有站点均已关闭签到，无需检测');
      return;
    }
    taskRows.sort(function (a, b) {
      var pa = (a.st.ckPage || a.st.ckBtnText || a.st.ckBtnSelector || hasCkSteps(a.st)) ? 1 : 0;
      var pb = (b.st.ckPage || b.st.ckBtnText || b.st.ckBtnSelector || hasCkSteps(b.st)) ? 1 : 0;
      return pa - pb;
    });
    var _hubRaf = null;
    function scheduleHubRender() {
      if (_hubRaf) return;
      _hubRaf = requestAnimationFrame(function () { _hubRaf = null; renderCkHub(); });
    }
    try {
      await runAcctTasksByStationPool(taskRows, 8, async function (tr) {
        if (ctl.stopped) return;
        ckHubTestingIds[tr.st.id] = (ckHubTestingIds[tr.st.id] || 0) + 1;
        scheduleHubRender();
        var vst = makeAcctRunner(tr.st, tr.acct);
        try {
          var diag = await ctl.race(testCheckinTriggerOne(vst, null, true));
          if (diag === BATCH_ABORTED || ctl.stopped) return;
          vst.ckTriggerDiag = diag;
          if (diag && diag.ok) okCnt++;
          commitAcctRunner(vst);
        } catch (e) {} finally {
          if (ckHubTestingIds[tr.st.id] > 1) ckHubTestingIds[tr.st.id]--;
          else delete ckHubTestingIds[tr.st.id];
        }
        scheduleHubRender();
      });
      flushSaveStations();
    } finally {
      ckHubTestingId = null;
      ckHubTestingIds = {};
      ckHubTestingAll = false;
      ckHubAbort = null;
      syncCkTriggerViews(null);
    }
    if (!ctl.stopped) tipMsg('触发检测完成 · ' + okCnt + ' / ' + taskRows.length + ' 项可正常签到');
  }
  async function ckHubPickPage(id) {
    var st = byId(id);
    if (!st) return;
    closeCkHub();
    var startUrl = st.ckPage ? sub2CkPageUrl(st) : stationWebUrl(st);
    var res = await openPickPageFast(st, startUrl);
    if (saveTaughtCkPage(st, res)) {
      var descH = describeTaughtCk(st, res);
      delete st.ckTriggerDiag;
      renderAll(null);
      autoVerifyCkTrigger(st, false, descH);
    }
  }
  function ckHubOpenCfg(id) {
    closeCkHub();
    openCkCfg(id);
  }

  async function doCheckin(id, opts) {
    opts = opts || {}; var force = !!opts.force;
    var st = byId(id); if (!st) return;
    if (isCheckinDisabled(st)) { tipMsg(st.name + ' · 已关闭签到，可在「签到状态」行重新开启'); return; }
    var actA = activeAcctOf(st), ak = acctKeyOf(st, actA);
    if (ckSingles[ak] || ckActiveAccts[ak]) { tipMsg('当前账号正在签到中 · 稍等'); return; }
    if (!force && checkinToday(st)) { tipMsg('今日已签到 · 点按钮可强制重签核验'); return; }
    if (force && checkinToday(st)) tipMsg('正在强制核验并重签「' + (actA.label || '主号') + '」…');
    if (!st.webLogin) {
      tipMsg('在「编辑站点」里开启网页登录后即可直接签到');
      return;
    }
    /* R-36 修复：in-flight 标志在 await 登录前立即置位，防双击双入；
       早退路径逐一清标志 */
    ckSingles[ak] = true;
    try {
    if (actA) actA._refGen = (Number(actA._refGen) || 0) + 1;
    var cred = getCred(st) || {};
    if (!cred.sessionOk && !cred.webToken) {
      tipMsg('先登录一次，再继续签到');
      var lr = await doLogin(id);
      if (lr === 'fail' || !byId(id)) { delete ckSingles[ak]; return; }
      cred = getCred(st) || {};
      if (!cred.sessionOk && !cred.webToken) { delete ckSingles[ak]; return; }
      if (!force && checkinToday(st)) { delete ckSingles[ak]; tipMsg('今日已签到'); return; }
    }
    var vstC = makeAcctRunner(st, actA);
    syncStationBgUi(id);
    try {
      try { await refreshStation(vstC, { fast: true, skipCheckinMark: true, forceBalance: true }); } catch (e0) {}
      var before = readLiveBal(vstC);
      if (isVisitCk(vstC)) {
        tipMsg('正在完成首登/首访签到并核验余额…');
        var fRes = await ckVisitGrant(vstC, before, { force: force });
        if (byId(id)) commitAcctRunner(vstC);
        syncStationBgUi(id);
        tipMsg((fRes && fRes.text ? fRes.text : '首访签到完成') + ' · ' + acctDisplayName(st, actA));
        return;
      }
      if (isReloginCk(vstC)) {
        if (hasWebLogin()) {
          tipMsg('正在自动退出并重登 GitHub 签到…');
          var ar = await autoCheckin(vstC, { force: force });
          if (byId(id)) commitAcctRunner(vstC);
          syncStationBgUi(id);
          if (ar && (ar.kind === 'done' || ar.kind === 'already' || ar.reloginOk)) {
            tipMsg((ar.text || '已重登签到') + ' · ' + acctDisplayName(st, actA), 0, ar.kind === 'fail' ? 'warn' : 'ok');
            return;
          }
          tipMsg((ar && ar.text ? ar.text + ' · ' : '') + '转打开页面手动重登');
          await sleepMs(700);
        } else {
          tipMsg('签到方式：先退出，再用 GitHub 重新登录 · 需你本人完成');
        }
        await new Promise(function (res) { setTimeout(res, 900); });
        clearStaleCkBatchEntry(vstC);
        clearStationSession(vstC);
        if (byId(id)) commitAcctRunner(vstC);
        syncStationBgUi(id);
        var lres = await withOriginWebLock(siteOrigin(vstC), async function () {
          if (hasSameOriginPeer(vstC)) {
            prepareBlankNativeAcctSession(vstC);
            await clearSharedWebStorageOnly(vstC);
          } else {
            clearOriginCookies(vstC);
            if (hasWebLs()) {
              try { await Promise.race([webWriteLsNative(stationLoginUrl(vstC), { __clearAll: '1' }), sleepMs(2200)]); } catch (eCl) {}
            }
          }
          return await openWebNative(stationLoginUrl(vstC), 'login', acctDisplayName(st, actA) + ' · 重新登录', null, acctKeyOf(st, actA));
        });
        if (!byId(id)) return;
        if (lres && lres.ok) {
          var credA = getCred(vstC) || {};
          applyWebLoginResult(vstC, credA, lres);
          setCred(vstC, credA);
          saveNativeAcctSession(vstC);
          saveOAuthCookieSnapshot(vstC);
          saveNativeAcctLsSnapshot(vstC, credA);
          vstC.note = null;
          vstC.state = 'loading';
          commitAcctRunner(vstC);
          syncStationBgUi(id);
          var rA = await refreshStation(vstC, { fast: true });
          if (rA !== 'ok') mergeProbeDiag(vstC);
          if (rA === 'ok') {
            var afterM = readLiveBal(vstC);
            var deltaM = (before != null && afterM != null) ? (afterM - before) : null;
            if (deltaM != null && deltaM > 0.0001) {
              recordCkIncome(vstC, deltaM, 'relogin');
              vstC.ckWitnessDay = stationTodayStr(vstC);
              markCheckinDone(vstC);
              if (byId(id)) commitAcctRunner(vstC, { saveNow: true });
              runPostLoginChain(vstC);
              syncStationBgUi(id);
              tipMsg('签到成功 · 余额 ' + fmtMoneyDelta(vstC, deltaM));
            } else {
              /* P1: 无进账证据不落今日已签戳，保留可重试 */
              var logEvM = await verifyReloginCheckinLog(vstC);
              if (logEvM && logEvM.found) {
                if (logEvM.amount != null && logEvM.amount > 0) recordCkIncome(vstC, logEvM.amount, 'relogin_log');
                vstC.ckWitnessDay = stationTodayStr(vstC);
                markCheckinDone(vstC);
                if (byId(id)) commitAcctRunner(vstC, { saveNow: true });
                runPostLoginChain(vstC);
                syncStationBgUi(id);
                tipMsg('流水已核实今日签到' + (logEvM.amount ? (' ' + fmtMoneyDelta(vstC, logEvM.amount)) : ''), 0, 'ok');
              } else {
                if (byId(id)) commitAcctRunner(vstC, { saveNow: true });
                runPostLoginChain(vstC);
                syncStationBgUi(id);
                tipMsg('已重登但未核实到进账/流水 · 签到未确认，可稍后重试', 0, 'warn');
              }
            }
          } else {
            if (byId(id)) commitAcctRunner(vstC);
            runPostLoginChain(vstC);
            syncStationBgUi(id);
            reportCheckinResult(vstC, before, rA, '已重新登录');
          }
        }
        return;
      }
      /* v3.9.28 统一单站签到与批量签到口径：不再排除内置站，omniai 默认 /checkin/ 优先走 Sub2 接口直连 */
      var hasCustomCk = !!(vstC.ckApi || hasCustomCheckinPage(vstC));
      tipMsg(vstC.ckApi ? '正在极速接口签到…' : (hasCustomCk ? '正在自动签到（含自动过验证等待）…' : '正在自动签到…'));
      var gck = await autoCheckin(vstC, { allowVisibleRelay: true, force: force });
      if (byId(id)) commitAcctRunner(vstC);
      syncStationBgUi(id);
      if (gck && (gck.kind === 'done' || gck.kind === 'already')) {
        if (window.YouthMotion) {
          if (typeof window.YouthMotion.triggerCheckinStamp === 'function') window.YouthMotion.triggerCheckinStamp(id);
          if (gck.kind === 'done' && typeof window.YouthMotion.burstConfetti === 'function') window.YouthMotion.burstConfetti(26);
        }
        tipMsg(gck.text + ' · ' + acctDisplayName(st, actA), 0, 'ok');
        return;
      }
      if (gck && gck.kind === 'verify') {
        tipMsg('未完成安全验证 · 可再次点「去签到」重试');
        return;
      }
      if (gck && gck.kind === 'expired') { tipMsg('登录已失效 · 请重新登录'); return; }
      if (gck && gck.kind === 'nologin') { tipMsg('先登录一次，再继续签到'); return; }
      if (gck && gck.kind === 'skip') { tipMsg(gck.text || '已停止'); return; }
      if (gck && gck.kind === 'fail') {
        tipMsg((gck.text || '签到未成功') + ' · ' + acctDisplayName(st, actA), 3400);
        return;
      }
      var needCfgPick = !!(gck && gck.kind === 'manual' && !hasCustomCheckinPage(vstC));
      if (gck && gck.kind === 'unconfirmed') {
        tipMsg('自动签到未确认 · 转打开页面确认');
      } else if (needCfgPick) {
        tipMsg('未自动发现签到按钮，请配置签到页或点选签到按钮', 4200, 'warn');
      } else if (gck && gck.text && gck.kind === 'manual') {
        tipMsg(gck.text + ' · 转打开签到页');
      }
      var url = st.ckPage ? sub2CkPageUrl(vstC) : await ckPageUrlResolved(vstC);
      var openHint = needCfgPick ? { autoPick: true } : null;
      var openTitle = needCfgPick ? (acctDisplayName(st, actA) + ' · 定位签到页') : (acctDisplayName(st, actA) + ' · 签到');
      var wres = needCfgPick
        ? await openPickPageFast(vstC, url)
        : await withOriginWebLock(siteOrigin(vstC), async function () {
            switchNativeAcctSession(vstC);
            try { await Promise.race([syncAcctWebStorage(vstC, getCred(vstC) || {}, { skipLock: true }), sleepMs(1500)]); } catch (eS2) {}
            return await openWebNative(url, 'browse', openTitle, openHint, ak);
          });
      if (!byId(id)) return;
      if (saveTaughtCkPage(st, wres)) {
        tipMsg(describeTaughtCk(st, wres) + ' · 已保存，再次点「去签到」即可生效', 3400);
        syncStationBgUi(id);
        return;
      }
      var cred2 = getCred(vstC) || {};
      if (cred2.sessionOk || cred2.webToken) {
        vstC.state = 'loading';
        commitAcctRunner(vstC);
        syncStationBgUi(id);
        var r2 = await refreshStation(vstC, { fast: true });
        if (byId(id)) commitAcctRunner(vstC);
        syncStationBgUi(id);
        reportCheckinResult(vstC, before, r2, '已打开签到页',
          '已打开签到页 · 如果已完成签到，余额通常会在稍后更新');
      }
    } finally {
      delete ckSingles[ak];
      if (byId(id)) syncStationBgUi(id);
    }
    } finally {
      delete ckSingles[ak];
    }
  }
  /* originOf 已统一到 upHttps 旁的 v2.5.2 定义（先升 https 再取源） */
  function doLogout(id) {
    var st = byId(id);
    if (!st) return;
    var isPeer = hasSameOriginPeer(st);
    var hasAcctVault = !!(window.MuseBridge && typeof MuseBridge.acctSessionClear === 'function');
    clearStaleCkBatchEntry(st);
    clearStationSession(st);
    if (!isPeer || !hasAcctVault) {
      clearOriginCookies(st);
      if (hasWebLs()) {
        try { webWriteLsNative(stationLoginUrl(st), { __clearAll: '1' }); } catch (e) {}
      }
    } else if (hasWebLs()) {
      withOriginWebLock(siteOrigin(st), function () { return clearSharedWebStorageOnly(st); });
    }
    renderAll(id);
    tipMsg(isPeer && hasAcctVault ? '已退出当前账号 · 不影响同站其他账号' : '已退出登录 · 本机登录状态与缓存已清除');
  }

  /* 全部刷新：对所有已接入站并行拉取，toast 报真实成功/失败家数。
     refreshAll(true) = 自动刷新静默模式（v2.3.4）：不弹 toast，其余
     口径与手动完全一致；任一模式完成且至少一家 ok，都更新自动刷新
     的计时锚点（上次成功刷新时间），手动刷新因此重置 5 分钟计时。 */
  var refreshing = false;
  /* v2.3.8 提速①：跨站有界并发池——同时最多 limit 站在刷（取 3），
     别五站齐发把离屏 WebView 泵和网络打爆；单站内部的串行深度削减
     在 fetchNewApi 里（status 当日缓存、stat 与日志分页并行、已判型
     直达、已确认签到跳过探针）。池子只调度 refreshStation，数据
     字段/口径/部分成功标记一律不变。 */
  async function refreshPool(targets, limit, onStep, opts) {
    var ctl = (opts && opts.abortCtl) || null;
    var results = new Array(targets.length);
    var totalAccts = 0;
    var groups = [], byOrg = {};
    targets.forEach(function (st, idx) {
      var accts = ensureAccounts(st).filter(function (a) { return acctRefreshable(st, a); });
      totalAccts += Math.max(1, accts.length);
      var gk = siteOrigin(st) || st.id;
      if (!byOrg[gk]) { byOrg[gk] = []; groups.push(byOrg[gk]); }
      byOrg[gk].push(idx);
    });
    var next = 0, done = 0;
    async function worker() {
      while (next < groups.length && !(ctl && ctl.stopped)) {
        var grp = groups[next++];
        for (var gi = 0; gi < grp.length && !(ctl && ctl.stopped); gi++) {
          var i = grp[gi];
          var stepFired = false;
          var timedOut = false;
          var guardT = null;
          var acctCnt = Math.max(1, ensureAccounts(targets[i]).filter(function (a) { return acctRefreshable(targets[i], a); }).length);
          var guardMs = Math.min(75000, Math.max(18000, acctCnt * 16000));
          try {
            var stOpts = Object.assign({}, opts || {}, {
              abortCtl: ctl,
              isStopped: function () { return timedOut || !!(ctl && ctl.stopped); }
            });
            var stTask = refreshStationAllAccounts(targets[i], function (stRef, acctRef) {
              if (timedOut || (ctl && ctl.stopped)) return;
              stepFired = true;
              done++;
              if (onStep) { try { onStep(done, totalAccts, stRef, acctRef); } catch (e) {} }
            }, stOpts);
            var guardP = new Promise(function (resolve) { guardT = setTimeout(function () { resolve('__timeout__'); }, guardMs); });
            var racers = [stTask, guardP];
            if (ctl) racers.push(ctl.promise);
            var rOne = await Promise.race(racers);
            if (rOne === BATCH_ABORTED || (ctl && ctl.stopped)) {
              var _abA = activeAcctOf(targets[i]);
              if (targets[i].state === 'loading') targets[i].state = targets[i].live ? 'ok' : 'idle';
              if (_abA && _abA.state === 'loading') _abA.state = _abA.live ? 'ok' : 'idle';
              results[i] = 'skip';
              break;
            }
            if (rOne === '__timeout__') {
              timedOut = true;
              var _toA = activeAcctOf(targets[i]);
              if (targets[i].state === 'loading') targets[i].state = 'error';
              if (_toA && _toA.state === 'loading') _toA.state = 'error';
              results[i] = 'error';
              if (!stepFired) {
                done++;
                if (onStep) { try { onStep(done, totalAccts, targets[i], activeAcctOf(targets[i])); } catch (e3) {} }
              }
            } else {
              results[i] = rOne;
            }
          } catch (e) {
            results[i] = 'error';
            if (!stepFired) {
              done++;
              if (onStep) { try { onStep(done, totalAccts, targets[i], activeAcctOf(targets[i])); } catch (e2) {} }
            }
          } finally {
            if (guardT) { clearTimeout(guardT); guardT = null; }
          }
        }
      }
    }
    var ws = [];
    for (var k = 0; k < Math.min(limit, groups.length); k++) ws.push(worker());
    await Promise.all(ws);
    return results;
  }
  var _ovProgHideT = null;
  var _refreshAbort = null;
  function stopRefreshAll() {
    if (!refreshing) return;
    if (_refreshAbort) _refreshAbort.stop();
    cancelNativeActiveOps({ webAct: false, http: true, exclude: 'refresh' });
    stations.forEach(function (st) { if (st.state === 'loading') st.state = 'idle'; });
    ovRefreshProg.active = false;
    syncOvRefreshProg();
    tipMsg('已停止刷新');
  }
  async function refreshAll(auto) {
    if (refreshing) return;
    if (modelsBatch.running) { if (!auto) tipMsg('正在拉取模型 · 稍等再刷新'); return; }
    if (reloginBatch.running) { if (!auto) tipMsg('正在重登恢复 · 稍等再刷新'); return; }
    /* v4.1.6: 允许刷新与签到并行，refreshStationAllAccounts 自动按账号粒度避让正在签到的账号 */
    if (keyBatch.running) { if (!auto) tipMsg('正在获取密钥 · 稍等再刷新'); return; }
    if (connBatch.running) { if (!auto) tipMsg('正在批量检测连通 · 稍等再刷新'); return; }
    refreshing = true;
    taskKeepAliveAcquire('镜站 · 批量刷新运行中');
    var rCtl = makeBatchAbort();
    _refreshAbort = rCtl;
    clearTimeout(_ovProgHideT); _ovProgHideT = null;
    if (!ckBatch.running) ckBatch.per = {};
    var targets = refreshTargets();
    if (!targets.length) {
      try {
        await sleepMs(320);
      } finally {
        refreshing = false;
        _refreshAbort = null;
        taskKeepAliveRelease();
        resetPtrIndicator();
      }
      if (!auto) tipMsg('还没接上任何站 · 在详情页登录或填凭据即可');
      setTimeout(function () { try { kickAutoRelogin(); } catch (e) {} }, 0);
      return;
    }
    var pg0 = pageEls[0];
    if (pg0) pg0.classList.add('refreshing');
    var totAcctTasks = 0;
    targets.forEach(function (tSt) {
      totAcctTasks += Math.max(1, ensureAccounts(tSt).filter(function (a) { return acctRefreshable(tSt, a); }).length);
    });
    if (!auto && totAcctTasks > 1 && activeTab === 'stations') {
      ovRefreshProg = { active: true, done: 0, total: totAcctTasks, label: '正在并发同步 ' + totAcctTasks + ' 个账号…' };
      var progEl0 = document.getElementById('ovRefreshProg');
      if (progEl0) progEl0.classList.remove('show');
      resetPtrIndicator();
      await new Promise(function (res) {
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            if (refreshing && !rCtl.stopped) syncOvRefreshProg();
            res();
          });
        });
      });
    }
    targets.forEach(function (st) { if (!isAcctCheckinBusy(st, activeAcctOf(st))) st.state = 'loading'; });
    if (!auto && window.MuseBridge && typeof MuseBridge.clearDnsCache === 'function') {
      try { MuseBridge.clearDnsCache(); } catch (eDns2) {}
    }
    setTimeout(function () {
      if (refreshing && !rCtl.stopped) {
        refreshUiSync();
        if (!auto && activeTab === 'stations' && window.YouthMotion && typeof window.YouthMotion.startDominoWave === 'function') {
          window.YouthMotion.startDominoWave();
        }
      }
    }, 110);
    var _stepUiT = null;
    function scheduleStepUiSync() {
      if (_stepUiT) return;
      _stepUiT = setTimeout(function () {
        _stepUiT = null;
        if (refreshing && !rCtl.stopped) refreshUiSync();
      }, 220);
    }
    try {
      await refreshPool(targets, 14, function (doneN, totN, stDone, acctDone) {
        if (!auto && ovRefreshProg.active && totN > 1 && !rCtl.stopped) {
          ovRefreshProg.done = doneN;
          ovRefreshProg.total = totN;
          ovRefreshProg.label = '已完成 ' + acctDisplayName(stDone, acctDone) + '（' + doneN + '/' + totN + '）';
          syncOvRefreshProg();
        }
        if (!auto && !rCtl.stopped) scheduleStepUiSync();
        if (!auto && stDone && stDone.id && window.YouthMotion && typeof window.YouthMotion.pulseStationReturn === 'function') {
          window.YouthMotion.pulseStationReturn(stDone.id);
        }
      }, { abortCtl: rCtl, skipDroppedSession: true });
      if (_stepUiT) { clearTimeout(_stepUiT); _stepUiT = null; }
      if (ovRefreshProg.active) {
        ovRefreshProg.done = ovRefreshProg.total;
        ovRefreshProg.label = '同步完成';
        syncOvRefreshProg();
        _ovProgHideT = setTimeout(function () {
          _ovProgHideT = null;
          ovRefreshProg.active = false;
          syncOvRefreshProg();
        }, 220);
      }
    } catch (e) {
      ovRefreshProg.active = false;
      syncOvRefreshProg();
    } finally {
      if (_stepUiT) { clearTimeout(_stepUiT); _stepUiT = null; }
      refreshing = false;
      _refreshAbort = null;
      taskKeepAliveRelease();
      var clearedStuck = false;
      targets.forEach(function (tSt) {
        if (!tSt) return;
        ensureAccounts(tSt).forEach(function (ta) {
          if (ta && ta.state === 'loading') { ta.state = ta.live ? 'ok' : 'idle'; clearedStuck = true; }
        });
        if (tSt.state === 'loading') { tSt.state = tSt.live ? 'ok' : 'idle'; clearedStuck = true; }
      });
      if (clearedStuck) saveStations();
      if (pg0) pg0.classList.remove('refreshing');
      resetPtrIndicator();
      refreshUiSync();
      flushQueuedShortcut();
    }
    if (rCtl.stopped) return;
    setTimeout(function () { try { kickAutoRelogin(); } catch (e) {} }, 0);
    var ok = targets.filter(function (st) { return st.state === 'ok'; }).length;
    var nl = targets.filter(function (st) { return st.state === 'needlogin'; }).length;
    var fail = targets.length - ok - nl;
    if (auto) autoRef.lastAutoAt = Date.now();
    if (ok > 0) autoRef.lastOkAt = Date.now();
    if (auto || ok > 0) { saveAutoRef(); syncAutoRefRow(); }
    if (auto) return;
    var parts = ['已刷新 ' + ok + ' 家'];
    if (nl) parts.push(nl + ' 家待登录');
    if (fail) parts.push(fail + ' 家接口异常');
    if (!nl && !fail) parts.push('数据最新');
    tipMsg(parts.join(' · '), 0, fail ? (ok ? 'warn' : 'err') : (nl ? 'warn' : 'ok'));
  }

  /* ================= v2.3.0 一键全部签到 =================
     总览点一次，后台逐站办好：能接口直调的直调，直调不成降级到
     「页面自动签到」（原生离屏 WebView 打开签到页点控件），页面要
     人机验证/找不到控件就如实标需本人。成功判定必须有据：签到后
     回读状态或余额涨幅，无据只报「已执行，未确认到账」，绝不假报。
     各家机制的证据（2026-12-05 扒前端/上游源码定型）：
     · 星驰（原生 Sub2API）：其 AppLayout 签到模块 GET/POST /api/v1/user/checkin，
       状态 {enabled, claimed_today, amount}，POST 回 {status}，重复领取错误码 *_CLAIMED；
     · omniai（同系＋自定义签到页）：其 /checkin/calendar.js 用页面自己的
       localStorage auth_token 调 GET /api/checkin/status、POST /api/checkin
       （同源根路径，非 /api/v1），状态 {checked_in, can_checkin, enabled, amount}，
       POST 回 {amount}，HTTP 409 = 今日已签到；
     · New API 系（casa 等）：上游 controller/checkin.go 的 GET/POST /api/user/checkin，
       状态 data.stats.checked_in_today，POST 回 data.quota_awarded；
       casa 本站前端被墙未直证——先直调、失败降级页面自动点，不预设结论；
     · freegg 访问型：沿用后台加载 /keys；AgentRouter 重登型：不做静默尝试。 */
  var ckBatch = { running: false, stop: false, per: {} };

  /* ================= v2.3.4 数据 5 分钟自动刷新 =================
     计时锚点 = 上次「全站刷新成功完成」的时间戳：手动全部刷新、启动
     刷新、自动刷新任一完成且至少一家 ok 就更新（refreshAll 与
     maybeAutoRefresh 里落戳），存 localStorage 跨重启保留。
     巡查 = 20 秒短周期 setInterval + visibilitychange 回可见即查，
     不用裸 5 分钟定时器（WebView 后台节流会让它漂移）；页面隐藏
     （切后台/锁屏）不发请求，回可见时已超期就立刻补刷。
     交互中（刷新/签到批量/登录窗未回/编辑·确认·签到·模型浮层/
     改名面板）不并发、不打断，顺延到下一个巡查点。
     自动刷新只读数：走 refreshAll(true) 静默模式，不弹 toast，
     绝不触发任何签到动作。 */
  var AUTO_REF_MS = 5 * 60 * 1000;
  var AUTO_REF_LS = 'relayAutoRefresh';
  var autoRef = { enabled: true, lastOkAt: 0, lastAutoAt: 0 };
  (function loadAutoRef() {
    try {
      var raw = localStorage.getItem(AUTO_REF_LS);
      if (raw) {
        var o = JSON.parse(raw);
        if (o) {
          autoRef.enabled = o.enabled !== false;
          autoRef.lastOkAt = +o.lastOkAt || 0;
          autoRef.lastAutoAt = +o.lastAutoAt || 0;
        }
      }
    } catch (e) {}
  })();
  function saveAutoRef() {
    try { localStorage.setItem(AUTO_REF_LS, JSON.stringify(autoRef)); } catch (e) {}
  }
  function autoRefStateText() {
    if (!autoRef.enabled) return '已关闭';
    if (autoRef.lastAutoAt) return '上次 ' + fmtTime(autoRef.lastAutoAt);
    if (autoRef.lastOkAt) return '下次约 ' + fmtTime(autoRef.lastOkAt + AUTO_REF_MS);
    return '待刷新';
  }
  function syncAutoRefRow() {
    var t = document.getElementById('autoRefState');
    if (t) t.textContent = autoRefStateText();
    var cb = document.getElementById('autoRefToggle');
    if (cb) cb.checked = autoRef.enabled;
  }
  function touchAutoRefOk() {
    autoRef.lastOkAt = Date.now();
    saveAutoRef();
    syncAutoRefRow();
  }
  function autoRefBusy() {
    if (typeof getRunningSessionsCount === 'function' && getRunningSessionsCount() > 0) return true;
    if (refreshing || ckBatch.running || keyBatch.running || connBatch.running || anyConnSingleRunning() || anyRefreshOneRunning() || anyCkSingleRunning() || ckStatBatch.running || ckTriggerBusy || ckHubTestingAll || reloginDraining || (typeof latBatch !== 'undefined' && latBatch.running) || (typeof modelsBatch !== 'undefined' && modelsBatch.running)) return true;
    if (Object.keys(webCallbacks).length) return true; /* 登录窗/网页动作还没回 */
    if (Object.keys(loginCallbacks).length) return true; /* 静默重登进行中 */
    return isAnyModalOpen();
  }
  function autoRefDue() {
    if (!autoRef.enabled) return false;
    if (document.hidden) return false;
    if (!autoRef.lastOkAt) return false; /* 还没有成功刷新过，不抢启动刷新的活 */
    var lastT = Math.max(autoRef.lastOkAt || 0, autoRef.lastAutoAt || 0);
    return Date.now() - lastT >= AUTO_REF_MS;
  }
  function autoRefTick() {
    syncAutoRefRow();
    if (!autoRefDue()) return false;
    if (autoRefBusy()) return false; /* 顺延到下一个巡查点 */
    refreshAll(true);
    return true;
  }
  function toggleAutoRefresh(on) {
    autoRef.enabled = !!on;
    saveAutoRef();
    syncAutoRefRow();
    if (autoRef.enabled) autoRefTick(); /* 重新打开且已超期，立刻补刷 */
  }
  var unifiedPatrolId = null;
  function runUnifiedPatrol() {
    autoRefTick();
    if (typeof autoCkTick === 'function') autoCkTick();
  }
  function startUnifiedPatrol() {
    if (unifiedPatrolId || document.hidden) return;
    unifiedPatrolId = setInterval(runUnifiedPatrol, 20000);
  }
  function stopUnifiedPatrol() {
    if (unifiedPatrolId) { clearInterval(unifiedPatrolId); unifiedPatrolId = null; }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      stopUnifiedPatrol();
      if (typeof resetAllActiveMotion === 'function') resetAllActiveMotion();
      if (typeof hideSwipeHint === 'function') hideSwipeHint();
    } else {
      if (typeof resetAllActiveMotion === 'function') resetAllActiveMotion();
      if (typeof toastHideAt === 'number' && toastHideAt && Date.now() >= toastHideAt) hideToast();
      if (!refreshing && typeof resetPtrIndicator === 'function') resetPtrIndicator();
      if (typeof hideSwipeHint === 'function') hideSwipeHint();
      runUnifiedPatrol();
      startUnifiedPatrol();
    }
  });
  window.addEventListener('blur', function () {
    if (typeof resetAllActiveMotion === 'function') resetAllActiveMotion();
  });
  startUnifiedPatrol();
  window.__autoRef = { state: autoRef, tick: autoRefTick, due: autoRefDue, busy: autoRefBusy, MS: AUTO_REF_MS, get patrol() { return unifiedPatrolId; } }; /* 测试钩子 */

  /* ---------- webAct 桥封装：原生离屏 WebView 打开页面并点签到控件 ---------- */
  var actCallbacks = {};
  var actSeq = 0;
  window.__museWebActResult = function (id, res) {
    var cb = actCallbacks[id];
    if (cb) { delete actCallbacks[id]; cb(res || {}); }
  };
  function hasWebAct() {
    return !!(window.MuseBridge && typeof MuseBridge.webAct === 'function');
  }
  function encodeActHintHex(obj) {
    try {
      var s = encodeURIComponent(JSON.stringify(obj));
      var hex = '';
      for (var i = 0; i < s.length; i++) {
        if (s.charAt(i) === '%' && i + 2 < s.length) {
          hex += s.substr(i + 1, 2);
          i += 2;
        } else {
          hex += ('0' + s.charCodeAt(i).toString(16)).slice(-2);
        }
      }
      return hex;
    } catch (e) { return ''; }
  }
  function webActNative(url, btnHint) {
    return new Promise(function (resolve) {
      if (!hasWebAct()) { resolve(null); return; }
      var hasEx = !!(window.MuseBridge && typeof MuseBridge.webActEx === 'function');
      var hHex = (btnHint && !hasEx) ? encodeActHintHex(btnHint) : '';
      var id = 'ac' + (++actSeq) + (hHex ? ('__H__' + hHex) : '');
      var done = false;
      var actT = null;
      var finish = function (r) {
        if (done) return;
        done = true;
        if (actT) { actT.cancel(); actT = null; }
        delete actCallbacks[id];
        resolve(r || {});
      };
      actCallbacks[id] = finish;
      /* 批二: 冻结感知计时 + 超时摘除原生排队项防迟到点击 */
      actT = freezeAwareTimeout(function () {
        if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') { try { MuseBridge.offscreenCancel(id); } catch (e) {} }
        finish({ timeout: true });
      }, 70000);
      try {
        if (btnHint && hasEx) {
          MuseBridge.webActEx(url, JSON.stringify(btnHint), id);
        } else {
          MuseBridge.webAct(url, id);
        }
      } catch (e) { finish({ error: String(e) }); }
    });
  }
  /* ---------- webCopyKey 桥封装（v2.5.1）：原生离屏 WebView 打开令牌
     管理页，按「揭示 DOM 文本 → 页面内剪贴板写入拦截 → 原生读系统
     剪贴板」的顺序捕获完整钥（原生侧 COPY_JS + WebCopySink）。这是
     API 取钥路径的兜底：二开站的 batch/keys 可能回一把形状像样、
     实际被拒的钥（用户真机 AgentRouter 实证），网页里用户亲手能复制
     到的才是真的。回执口径：{ok,keys,via} / {login:true} /
     {rows:true, reason:'nocapture'} / {rows:false, reason:'norows'} /
     {timeout} / {error} */
  var copyCallbacks = {};
  var copySeq = 0;
  window.__museWebCopyResult = function (id, res) {
    var cb = copyCallbacks[id];
    if (cb) { delete copyCallbacks[id]; cb(res || {}); }
  };
  function hasWebCopy() {
    return !!(window.MuseBridge && typeof MuseBridge.webCopyKey === 'function');
  }
  function webCopyKeyNative(url) {
    return new Promise(function (resolve) {
      if (!hasWebCopy()) { resolve(null); return; }
      var id = 'cp' + (++copySeq);
      var done = false;
      var cpT = null;
      var finish = function (r) {
        if (done) return;
        done = true;
        if (cpT) { cpT.cancel(); cpT = null; }
        delete copyCallbacks[id];
        resolve(r || {});
      };
      copyCallbacks[id] = finish;
      cpT = freezeAwareTimeout(function () {
        if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') { try { MuseBridge.offscreenCancel(id); } catch (e) {} }
        finish({ timeout: true });
      }, 60000);
      try { MuseBridge.webCopyKey(url, id); }
      catch (e) { finish({ error: String(e) }); }
    });
  }
  /* ---------- webLogin 桥封装：原生离屏 WebView 静默自动重登 ----------
     与登录窗共享同一套 CookieManager / DOM 存储（原生侧保证），页面侧
     只负责把流程结果接回来。回执 stage：done（带回站点存的令牌/用户
     对象）/ human（撞人工环节，带 reason）/ 其余按未成功处理。 */
  var loginCallbacks = {};
  var loginSeq = 0;
  window.__museWebLoginResult = function (id, res) {
    var cb = loginCallbacks[id];
    if (cb) { delete loginCallbacks[id]; cb(res || {}); }
  };
  var activeWebLoginExtendFn = null;
  window.__museWebLoginStage = function (id, stageText) {
    if (!id || !stageText || id !== activeWebLoginCb) return;
    if (String(stageText).indexOf('已弹出验证页') >= 0 && typeof activeWebLoginExtendFn === 'function') {
      try { activeWebLoginExtendFn(135000); } catch (eExt) {}
    }
    if (typeof reloginBatch !== 'undefined' && reloginBatch && reloginBatch.running && reloginBatch.currentKey) {
      if (reloginBatch.itemStage !== stageText) {
        reloginBatch.itemStage = String(stageText);
        reloginBatch.itemStageLive = true;
        if (typeof renderReloginList === 'function') renderReloginList();
      }
    }
  };
  function hasWebLogin() {
    return !!(window.MuseBridge && typeof MuseBridge.webLogin === 'function');
  }
  var activeWebLoginCb = null;
  function cancelNativeWebLogin(cbId) {
    var target = cbId || activeWebLoginCb || '';
    if (window.MuseBridge && typeof MuseBridge.webLoginSkip === 'function') {
      try { MuseBridge.webLoginSkip(target); } catch (e) {}
    }
    if (target && loginCallbacks[target]) {
      var fn = loginCallbacks[target];
      delete loginCallbacks[target];
      try { fn({ stage: 'human', reason: 'skipped' }); } catch (e) {}
    }
  }
  function webLoginNative(url, oauthPref, acctKey) {
    return new Promise(function (resolve) {
      if (!hasWebLogin()) { resolve(null); return; }
      var id = 'wl' + (++loginSeq);
      activeWebLoginCb = id;
      var done = false;
      var wlT = null;
      var armTimer = function (ms) {
        if (wlT) { wlT.cancel(); wlT = null; }
        wlT = freezeAwareTimeout(function () {
          if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') { try { MuseBridge.offscreenCancel(id); } catch (e) {} }
          finish({ stage: 'human', reason: 'timeout' });
        }, ms);
      };
      var finish = function (r) {
        if (done) return;
        done = true;
        if (wlT) { wlT.cancel(); wlT = null; }
        if (activeWebLoginCb === id) { activeWebLoginCb = null; activeWebLoginExtendFn = null; }
        delete loginCallbacks[id];
        resolve(r || {});
      };
      activeWebLoginExtendFn = armTimer;
      loginCallbacks[id] = finish;
      armTimer(40000);
      try {
        var pref = (oauthPref === 'github' || oauthPref === 'linuxdo') ? oauthPref : 'auto';
        var ak = acctKey ? String(acctKey) : '';
        if (typeof MuseBridge.webLoginEx2 === 'function') MuseBridge.webLoginEx2(url, pref, ak, id);
        else if (typeof MuseBridge.webLoginEx === 'function') MuseBridge.webLoginEx(url, pref, id);
        else MuseBridge.webLogin(url, id);
      }
      catch (e) { finish({ stage: 'human', reason: 'unknown' }); }
    });
  }
  /* v2.5.4：站点 localStorage 直读/直写桥（webLs）——Sub2 令牌
     恢复的「现读现用＋写回新对」全靠它：读站点此刻真正的
     refresh_token（绝不呈递 cred 里的旧副本），刷新成功后把
     新对写回站点 localStorage，让站点自己的前端下次也拿新
     对，两边永不脱节。桥缺失（旧版原生）一律 skip 降级 */
  var lsCallbacks = {};
  var lsSeq = 0;
  window.__museWebLsResult = function (id, res) {
    var cb = lsCallbacks[id];
    if (cb) { delete lsCallbacks[id]; cb(res || {}); }
  };
  function hasWebLs() {
    return !!(window.MuseBridge && typeof MuseBridge.webLs === 'function');
  }
  function webLsNative(url, op, pairs) {
    return new Promise(function (resolve) {
      if (!hasWebLs()) { resolve(null); return; }
      var id = 'ls' + (++lsSeq);
      var done = false;
      var lsT = null;
      var finish = function (r) {
        if (done) return;
        done = true;
        if (lsT) { lsT.cancel(); lsT = null; }
        delete lsCallbacks[id];
        resolve(r || null);
      };
      lsCallbacks[id] = finish;
      lsT = freezeAwareTimeout(function () {
        if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') { try { MuseBridge.offscreenCancel(id); } catch (e) {} }
        finish(null);
      }, 30000);
      try { MuseBridge.webLs(url, op, pairs ? JSON.stringify(pairs) : '', id); }
      catch (e) { finish(null); }
    });
  }
  function webCaptureNative(url) { return webLsNative(url, 'capture', null); }
  async function webWriteLsNative(url, pairs) {
    var r = await webLsNative(url, 'write', pairs);
    return !!(r && r.ok);
  }
  /* v2.5.4：存密码重登桥（webLoginPw）——与 webLogin 共用结果
     通道；页面侧只传 vault 键名，密码由原生侧自己从 Keystore
     加密库读出填表，永不回页面 JS */
  function hasWebLoginPw() {
    return !!(window.MuseBridge && typeof MuseBridge.webLoginPw === 'function');
  }
  function webLoginPwNative(url, vaultKey) {
    return new Promise(function (resolve) {
      if (!hasWebLoginPw()) { resolve(null); return; }
      var id = 'wl' + (++loginSeq);
      activeWebLoginCb = id;
      var done = false;
      var pwT = null;
      var finish = function (r) {
        if (done) return;
        done = true;
        if (pwT) { pwT.cancel(); pwT = null; }
        if (activeWebLoginCb === id) activeWebLoginCb = null;
        delete loginCallbacks[id];
        resolve(r || {});
      };
      loginCallbacks[id] = finish;
      pwT = freezeAwareTimeout(function () {
        if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') { try { MuseBridge.offscreenCancel(id); } catch (e) {} }
        finish({ stage: 'human', reason: 'timeout' });
      }, 40000);
      try { MuseBridge.webLoginPw(url, vaultKey, id); }
      catch (e) { finish({ stage: 'human', reason: 'unknown' }); }
    });
  }
  /* v2.5.4：原生 Keystore 加密凭据库（vault）——只存「自动重
     登密码」一类材料，键名 'pw:'+站 id。密码只在用户于详情
     页亲手录入时经 vaultPut 进原生加密库；不进 localStorage、
     不进 cred、不进任何日志/状态转储 */
  function hasVault() {
    /* v2.5.4 裁定修复：能力探测改查 vaultPut/vaultDel——vaultGet
       已撤出 JS 桥面（明文回读面收口），页面 JS 再无任何路径能
       把存密读回来 */
    return !!(window.MuseBridge && typeof MuseBridge.vaultPut === 'function' &&
      typeof MuseBridge.vaultDel === 'function');
  }
  function pwVaultKey(st) { return vaultKeyOf(st); }
  function sleepMs(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function parseJsonSafe(t) { try { return JSON.parse(t); } catch (e) { return null; } }

  /* ---------- Sub2API 签到：两套端点形态（见上方证据注） ---------- */
  /* v2.5.1 家族通用：Sub2 签到状态探针（只读，刷新期捕捉用）——与
     动作路径 ckSub2 共用同一套状态解析（sub2CkStatusA/B），不另写
     口径。捕捉规则：claimed → markCheckinDone（今日已签，含用户在
     网页端签的）；模块在且未签 → 自建站初始的 checkin='pending'
     升 'todo'（待签到），不再永远挂「待接入」；两式皆 absent（该
     部署无签到模块）→ 落 ckAbsentDay 当日戳，当日不再重复探，显示
     维持「待接入」如实。needLogin/error 时结论不成立：不落任何
     标记，下轮刷新再看。已确认今日已签（checkinToday）直接跳过。 */
  async function probeSub2Checkin(st, cred) {
    if (checkinToday(st)) return;
    if (st.ckAbsentDay === todayStr()) return;
    var styles = st.checkinStyle ? [st.checkinStyle] : ['a', 'b'];
    var sawUnknown = false;
    for (var i = 0; i < styles.length; i++) {
      var sres = styles[i] === 'a'
        ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred);
      if (!sres || sres.absent) continue;
      if (sres.needLogin || sres.error) return;
      /* v2.5.2：路由在但形状全不认＝无证据——不落 todo、不落
         done、也不缓存缺席；保持待接入，下次刷新继续探 */
      if (sres.unknown) { sawUnknown = true; continue; }
      if (st.checkinStyle !== styles[i]) st.checkinStyle = styles[i];
      if (sres.claimed) markCheckinDone(st);
      else if (sres.enabled !== false) markCheckinWired(st); /* can_check_in=false 不落已签戳 */
      saveStations();
      return;
    }
    if (sawUnknown) return;
    st.ckAbsentDay = todayStr();
    saveStations();
  }
  function sub2CkHeaders(cred) {
    var h = {};
    if (cred.webToken) h['Authorization'] = 'Bearer ' + cred.webToken;
    return h;
  }
  function ckHttpInfo(path, res) {
    return path + ' · ' + (res && res.status ? 'HTTP ' + res.status : '网络错误');
  }
  /* v2.5.2 状态解析放宽（主 Agent 实探 tokenfuture 后裁定）：A/B
     两式的已签字段名认一整组变体（claimed_today / checked_in_
     today / checkedInToday / signed_today / today_signed /
     has_checked_in / checked_in / claimed），含 data.checkin.* 嵌套
     与 status 枚举串（signed/done/claimed 等）；有一处对上即算
     证据。evidenced=false＝路由在但形状全不认——不是「未签」证
     据：探针不落 todo/done、动作路径不下「未开启」结论 */
  /* P1 收紧：今日字段优先于历史/裸字段——checked_in_today=false 时
     checked_in/claimed/status=signed 等历史信号一律不覆盖今日；
     can_check_in=false 只说明当前不可签（未开启/冷却/已签皆可能），
     绝不等同已签；裸 claimed/checked_in 带昨日日期时不算今日。 */
  function ckFmtDateVal(v) {
    if (v == null) return '';
    if (typeof v === 'number' && isFinite(v) && v > 0) {
      var ms = v > 1e11 ? v : v * 1000;
      var d = new Date(ms);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    var m = String(v).match(/(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
    return m ? (m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0')) : '';
  }
  function parseCkStatusData(d, todayDay) {
    var todayTrue = false, todayFalse = false, bareTrue = false, bareFalse = false;
    var statusClaimed = false, statusOpen = false, evidenced = false, enabled = null;
    var canCheckIn = null, dateStr = '';
    var todayKeys = ['claimed_today', 'checked_in_today', 'checkedInToday',
      'signed_today', 'today_signed', 'today_checked', 'checkin_today'];
    var bareKeys = ['has_checked_in', 'checked_in', 'claimed'];
    var dateKeys = ['last_checkin_date', 'last_claimed_date', 'checkin_date',
      'claimed_date', 'last_checkin_at', 'claimed_at', 'checkin_at', 'last_signed_date'];
    function scan(o) {
      if (!o || typeof o !== 'object') return;
      for (var i = 0; i < todayKeys.length; i++) {
        if (todayKeys[i] in o) { evidenced = true; if (o[todayKeys[i]] === true) todayTrue = true; else if (o[todayKeys[i]] === false) todayFalse = true; }
      }
      for (var j = 0; j < bareKeys.length; j++) {
        if (bareKeys[j] in o) { evidenced = true; if (o[bareKeys[j]] === true) bareTrue = true; else if (o[bareKeys[j]] === false) bareFalse = true; }
      }
      for (var k = 0; k < dateKeys.length; k++) {
        if (dateKeys[k] in o && o[dateKeys[k]] != null) { var ds = ckFmtDateVal(o[dateKeys[k]]); if (ds && !dateStr) dateStr = ds; }
      }
      if ('enabled' in o) { evidenced = true; enabled = o.enabled !== false; }
      if ('can_check_in' in o) {
        evidenced = true;
        canCheckIn = o.can_check_in === true ? true : (o.can_check_in === false ? false : null);
        if (canCheckIn === true && enabled === null) enabled = true;
      }
      var stt = o.status || o.state;
      if (typeof stt === 'string') {
        var sl = stt.toLowerCase();
        if (['signed', 'done', 'claimed', 'checked_in', 'checked-in', 'already', 'completed'].indexOf(sl) >= 0) {
          evidenced = true; statusClaimed = true;
        } else if (['unsigned', 'pending', 'not_signed', 'todo', 'available', 'open'].indexOf(sl) >= 0) {
          evidenced = true; statusOpen = true;
        }
      }
      if (o.checkin && typeof o.checkin === 'object') scan(o.checkin);
      if (o.stats && typeof o.stats === 'object') scan(o.stats);
    }
    scan(d);
    var dateMismatch = !!(dateStr && todayDay && dateStr !== todayDay);
    var dateToday = !!(dateStr && todayDay && dateStr === todayDay);
    var claimed = todayTrue ? true
      : todayFalse ? false
      : dateMismatch ? false
      : (bareTrue || statusClaimed || (dateToday && (bareTrue || statusClaimed)));
    var unchecked = !!(evidenced && !claimed && canCheckIn !== false &&
      (todayFalse || dateMismatch || bareFalse || statusOpen || canCheckIn === true));
    return { evidenced: evidenced, claimed: claimed, unchecked: unchecked,
             canCheckIn: canCheckIn, enabled: enabled === null ? true : enabled };
  }
  /* NewAPI 今日已签：stats.checked_in_today 布尔优先，data 层同名字段
     只在 stats 缺位时作数——两层 OR 会让历史/陈旧字段覆盖今日 false */
  function ckTodayClaimedFromData(data) {
    if (!data || typeof data !== 'object') return null;
    var stats = (data.stats && typeof data.stats === 'object') ? data.stats : null;
    if (stats && typeof stats.checked_in_today === 'boolean') return stats.checked_in_today;
    if (typeof data.checked_in_today === 'boolean') return data.checked_in_today;
    return null;
  }
  /* 提交守卫：force 是用户明确要求重查重签——状态复核在各家族流里
     先于守卫执行，走到守卫处仍未签时放行并清旧守卫；非 force 照旧拦 */
  function ckGuardBlocks(st, opts) {
    if (typeof ckSubmittedUnconfirmed !== 'function' || !ckSubmittedUnconfirmed(st)) return false;
    if (opts && opts.force) { if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st); return false; }
    return true;
  }
  /* 批量自动重试只许瞬时网络类失败：访问/重登/页面型重复执行会
     重复访问与重登，未确认/已提交更不许自动重提 */
  function ckBatchRetryable(r, st) {
    if (!r || r.kind !== 'fail') return false;
    if (st && (isVisitCk(st) || isReloginCk(st))) return false;
    if (r.reloginOk) return false;
    if (st && typeof ckSubmittedUnconfirmed === 'function' && ckSubmittedUnconfirmed(st)) return false;
    var t = String(r.text || '');
    if (/未检测到余额|已返回但未确认|签到未开启|重登|首登|需重登|未触发签到请求|已点击|未确认|封禁|页面|验证|已签/.test(t)) return false;
    return /网络|超时|连接|接口异常|HTTP 5|暂时|不可用/.test(t);
  }
  /* 页面文案/按钮态「已签」只是提示：流水核实到才落戳 */
  async function ckConfirmAlreadyByLog(st, src) {
    var logEv = await verifyReloginCheckinLog(st);
    if (logEv && logEv.found) {
      if (logEv.amount != null && logEv.amount > 0) recordCkIncome(st, logEv.amount, src || 'page_log');
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '流水已核实今日已签到' };
    }
    return null;
  }
  async function sub2CkStatusA(st, cred) {
    var path = '/api/v1/user/checkin';
    var res = await stationFetcher(st)(originOf(st.apiHost || st.siteUrl || '') + path,
      { headers: sub2CkHeaders(cred), timeoutMs: 6500 });
    if (res.status === 404) return { absent: true };
    if (wafShielded(res)) return { error: 'GET ' + path + ' · 人机盾拦截' };
    if (res.status === 401 || res.status === 403) return { needLogin: true, info: ckHttpInfo('GET ' + path, res) };
    if (!res.ok) return { error: ckHttpInfo('GET ' + path, res) };
    var jA = parseJsonSafe(res.text);
    if (!jA || jA.success === false || (typeof jA.code === 'number' && jA.code !== 0)) return { error: 'GET ' + path + ' · 返回异常' };
    var d = unwrapData(jA);
    if (!d || typeof d !== 'object') return { error: 'GET ' + path + ' · 返回异常' };
    var p = parseCkStatusData(d, stationTodayStr(st));
    if (!p.evidenced) return { unknown: true };
    return { enabled: p.enabled, claimed: p.claimed, unchecked: p.unchecked, canCheckIn: p.canCheckIn, amount: numOrNull(d.amount) };
  }
  async function sub2CkClaimA(st, cred) {
    var path = '/api/v1/user/checkin';
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    var res = await stationFetcher(st)(originOf(st.apiHost || st.siteUrl || '') + path,
      { method: 'POST', headers: sub2CkHeaders(cred) });
    var rCkS1 = (window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
      ? window.MirrorRustCore.parseCheckinResponse('sub2', res.status || 0, res.text || '') : null;
    if (rCkS1 && rCkS1.kind === 'waf') return { error: 'POST ' + path + ' · 人机盾拦截' };
    if (rCkS1 && rCkS1.kind === 'expired') return { needLogin: true, info: ckHttpInfo('POST ' + path, res) };
    if (rCkS1 && rCkS1.kind === 'already') return { already: true };
    if (rCkS1 && rCkS1.kind === 'done') {
      return { ok: true, amount: rCkS1.amount != null ? Number(rCkS1.amount) : null };
    }
    if (res.status === 409 || ckClaimedText(res.text)) return { already: true };
    if (res.status === 401 || res.status === 403) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { needLogin: true, info: ckHttpInfo('POST ' + path, res) };
    }
    var jA = parseJsonSafe(res.text);
    if (res.status === 404 || res.status === 405) {
      /* POST 404/405 不证明未落账：守卫保留，调用方须状态复核后才许换变体 */
      return { absent: true, ambiguous404: true, status: res.status, text: res.text, rawJson: jA, error: ckHttpInfo('POST ' + path, res) };
    }
    // Bare 2xx / WAF / 5xx / 429: submission may have landed. Ambiguous:
    // caller rechecks status only, never re-POSTs or page-clicks.
    return { ambiguous: true, status: res.status, text: res.text, rawJson: jA, error: ckHttpInfo('POST ' + path, res) };
  }
  async function sub2CkStatusB(st, cred) {
    var path = '/api/checkin/status';
    var res = await stationFetcher(st)(siteOrigin(st) + path, { headers: sub2CkHeaders(cred), timeoutMs: 6500 });
    if (res.status === 404) return { absent: true };
    if (wafShielded(res)) return { error: 'GET ' + path + ' · 人机盾拦截' };
    if (res.status === 401 || res.status === 403) return { needLogin: true, info: ckHttpInfo('GET ' + path, res) };
    if (!res.ok) return { error: ckHttpInfo('GET ' + path, res) };
    var j = parseJsonSafe(res.text);
    if (!j || j.success === false || (typeof j.code === 'number' && j.code !== 0)) return { error: 'GET ' + path + ' · 返回异常' };
    var d = (j && j.data && typeof j.data === 'object') ? j.data : null;
    if (!d) return { error: 'GET ' + path + ' · 返回异常' };
    var p = parseCkStatusData(d, stationTodayStr(st));
    if (!p.evidenced) return { unknown: true };
    return { enabled: p.enabled, claimed: p.claimed, unchecked: p.unchecked, canCheckIn: p.canCheckIn, amount: numOrNull(d.amount) };
  }
  /* F3（Q6）：「已签」正文识别——B 式领取对齐 A 式：A 式除 409
     外还认正文 CLAIMED；B 式此前只认 409，站方用 200 业务码＋
     文案（already/已签到类）表达已领时会误报失败。命中已签语义
     的正文一律判 already（误报方向是失败提示、非重复入账，但
     识别强度应与 A 式一致） */
  /* ckClaimedText: strict shared version in 01 (negation-safe) */
  async function sub2CkClaimB(st, cred) {
    var path = '/api/checkin';
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    var res = await stationFetcher(st)(siteOrigin(st) + path,
      { method: 'POST', headers: sub2CkHeaders(cred) });
    var rCkS2 = (window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
      ? window.MirrorRustCore.parseCheckinResponse('sub2', res.status || 0, res.text || '') : null;
    if (rCkS2 && rCkS2.kind === 'waf') return { error: 'POST ' + path + ' · 人机盾拦截' };
    if (rCkS2 && rCkS2.kind === 'expired') return { needLogin: true, info: ckHttpInfo('POST ' + path, res) };
    if (rCkS2 && rCkS2.kind === 'already') return { already: true };
    if (rCkS2 && rCkS2.kind === 'done') {
      return { ok: true, amount: rCkS2.amount != null ? Number(rCkS2.amount) : null };
    }
    var j = parseJsonSafe(res.text);
    if (res.ok && j && j.code === 0) {
      var d = (j.data && typeof j.data === 'object') ? j.data : {};
      return { ok: true, amount: numOrNull(d.amount != null ? d.amount
        : (d.bonus != null ? d.bonus : d.reward)) };
    }
    if (res.status === 409 || ckClaimedText(res.text)) return { already: true };
    if (res.status === 401 || res.status === 403) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { needLogin: true, info: ckHttpInfo('POST ' + path, res) };
    }
    if (res.status === 404 || res.status === 405) {
      /* POST 404/405 不证明未落账：守卫保留，调用方须状态复核后才许换变体 */
      return { absent: true, ambiguous404: true, status: res.status, text: res.text, rawJson: j, error: ckHttpInfo('POST ' + path, res) };
    }
    return { ambiguous: true, status: res.status, text: res.text, rawJson: j, error: ckHttpInfo('POST ' + path, res) };
  }
  /* 签到页地址：站配了签到页路径（ckPage/checkinPath 非缺省）走
     源＋路径；只粘过深链、没配路径的站（webUrl 在、路径是缺省
     '/'）——用户粘进来的那页就是他要去的页（福利页型），直接开
     网页地址。v2.5.2 深链归一配套 */
  function sub2CkPageUrl(st) {
    // Same-origin parsed resolution only; cross-origin ckPage/webUrl
    // (imported or stale) never receives the account session.
    if (st.ckPage) {
      var r1 = sameOriginUrlResolve(st, st.ckPage);
      if (r1) return r1;
    }
    if (st.webUrl && !st.ckPage && (!st.checkinPath || st.checkinPath === '/')) {
      var r2 = sameOriginUrlResolve(st, st.webUrl);
      if (r2) return r2;
    }
    var r3 = sameOriginUrlResolve(st, st.checkinPath || '/');
    return r3 || (siteOrigin(st) + '/');
  }
  /* ================= v2.5.3 签到入口自动发现链（Q 审查裁定形态） =================
     按轮执行、任一轮命中即停，发现结果按站持久化（st.ckFound：
     {kind:'page',url,via} 或 {kind:'api',style,path,via}），下次直达。
     第 0 轮：已存签到页（用户教的 ckPage／此前发现的 ckFound）。
     第 1 轮：公开配置菜单解析（只读）＋sitemap/robots/openapi 候选。
     第 2 轮：家族状态端点电池（GET only）——存在性＝状态码＋回包
       schema 形状双信号（假 200 HTML、包装 404 都不算）；**发现
       阶段绝不发签到 POST**，POST 只在家族签到流确认路由后发。
     第 3 轮：已登录页链接挖掘——跟进前过破坏性词黑名单。
     第 4 轮：常用路径字典 → 仍无果才回落「请用户教一次」文案。
     未采（架构/隐私裁定）：云端众包指纹库（无后端）、浏览器历史
     复用（读不到且敏感）、被动旁路分析（有打断站点页面风险）。 */
  /* 同义词表单一常量：配置菜单 label 与页面按钮/链接文本共用，
     与原生 ACT_JS 的 CLAIM/ALREADY 保持同义（两处引用同一词库，
     防分叉）；danger 为跟进黑名单 */
  var CK_SYN = {
    claim: /签到|领取|打卡|每日福利|福利|check[\s-]?in|claim|daily/i,
    already: /已签到|已领取|已打卡|签到完成|已连续签到|明日再来|今日已签|claimed/i,
    danger: /退出|注销|删除|解绑|绑定|支付|付款|改密|重置密码|logout|sign\s?out|delete|unbind|bind|pay|password/i,
    pathy: /checkin|check-in|daily|welfare|sign/i
  };
  function ckWalkMenu(o, out, depth) {
    if (!o || typeof o !== 'object' || depth > 4) return out;
    var label = o.label || o.name || o.title || o.text;
    var url = o.url || o.path || o.href || o.link || o.route;
    if (typeof label === 'string' && typeof url === 'string' &&
        CK_SYN.claim.test(label) && !CK_SYN.danger.test(label)) {
      out.push({ label: label, url: url });
    }
    for (var k in o) {
      if (o[k] && typeof o[k] === 'object') ckWalkMenu(o[k], out, depth + 1);
    }
    return out;
  }
  async function ckDocCandidates(st) {
    var origin = siteOrigin(st);
    var paths = {};
    var docs = ['/sitemap.xml', '/robots.txt', '/openapi.json'];
    for (var i = 0; i < docs.length; i++) {
      try {
        var res = await bridgeFetch(origin + docs[i], {});
        if (!res || res.status !== 200 || !res.text) continue;
        var ms = res.text.match(/\/[A-Za-z0-9_\-\/]*(?:checkin|check-in|daily|welfare)[A-Za-z0-9_\-\/]*/gi) || [];
        for (var m = 0; m < ms.length; m++) paths[ms[m]] = true;
      } catch (e) {}
    }
    return Object.keys(paths);
  }
  /* 双信号确认：JSON 信封（家族形状）＋状态语义；假 200 HTML 在
     parseJsonSafe 处出局，包装 404 靠 message＋无 data 出局 */
  function ckEndpointConfirmed(res) {
    if (!res) return false;
    var j = parseJsonSafe(res.text);
    if (!j || typeof j !== 'object') return false;
    var msg = String(j.message || j.msg || '');
    if (/not\s*found|不存在|无效的路径/i.test(msg) && !('data' in j)) return false;
    if (res.status === 200) {
      var d = unwrapData(j);
      if (d && typeof d === 'object' && parseCkStatusData(d).evidenced) return true;
      return j.success === true || j.code === 0 || j.code === 1;
    }
    if (res.status === 401 || res.status === 403) return true;
    return false;
  }
  async function ckProbeStatusEndpoints(st, cred) {
    var fam = stationFamily(st);
    var origin = siteOrigin(st);
    var fetcher = stationFetcher(st);
    var list = [];
    if (fam === 'sub2') {
      list = [{ style: 'a', path: '/api/v1/user/checkin' }, { style: 'b', path: '/api/checkin/status' }];
    } else if (fam === 'voapi') {
      list = [{ style: 'voapi', path: '/api/check_in/stats' }];
    } else {
      list = [{ style: 'newapi', path: '/api/user/checkin' }];
      if (st.veloera) list.push({ style: 'veloera', path: '/api/user/check_in_status' });
    }
    for (var i = 0; i < list.length; i++) {
      try {
        var headers = {};
        if (fam === 'sub2') headers = sub2CkHeaders(cred);
        else if (cred.token) { headers['Authorization'] = cred.token; attachNewApiUser(headers, st, cred.userId); }
        else if (cred.webToken) headers['Authorization'] = 'Bearer ' + cred.webToken;
        var res = await fetcher(origin + list[i].path, { headers: headers });
        if (ckEndpointConfirmed(res)) {
          return { kind: 'api', style: list[i].style, path: list[i].path, via: 'probe' };
        }
      } catch (e) {}
    }
    return null;
  }
  async function ckMineLinks(st, candPaths) {
    var origin = siteOrigin(st);
    var fetcher = stationFetcher(st);
    var pages = ['/', '/dashboard', '/console'];
    for (var c = 0; c < candPaths.length && pages.length < 5; c++) pages.push(candPaths[c]);
    for (var i = 0; i < pages.length; i++) {
      try {
        var res = await fetcher(origin + pages[i], {});
        if (!res || res.status !== 200 || !res.text) continue;
        var re = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
        var m;
        while ((m = re.exec(res.text)) !== null) {
          var text = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
          var href = m[1];
          if (!text || text.length > 30) continue;
          if (CK_SYN.danger.test(text) || CK_SYN.danger.test(href)) continue;
          if (CK_SYN.claim.test(text) || CK_SYN.pathy.test(href) && CK_SYN.claim.test(text)) {
            var hTrim = String(href || '').trim();
            if (/^(javascript|data|file|vbscript|mailto|tel):/i.test(hTrim) || hTrim.indexOf('//') === 0) continue;
            var candUrl = /^https?:\/\//i.test(hTrim) ? upHttps(hTrim) : (origin + (hTrim.charAt(0) === '/' ? hTrim : '/' + hTrim));
            if (originOf(candUrl) === origin) return candUrl;
          }
        }
      } catch (e) {}
    }
    return null;
  }
  async function discoverCheckin(st) {
    /* v2.5.4 F1：用户教的 ckPage 优先于发现缓存（与
       ckPageUrlResolved 同口径）——旧版第 0 轮只认 ckFound，
       字典轮的弱命中（200＋含 html）一旦写错页，teach 永远被
       遮蔽（诊断 4a 主断点） */
    if (st.ckPage) return { kind: 'page', url: sub2CkPageUrl(st), via: 'taught' };
    if (st.ckFound && st.ckFound.kind) return st.ckFound;
    var cred = getCred(st) || {};
    var fam = stationFamily(st);
    var origin = siteOrigin(st);
    /* 第 1 轮：公开配置菜单（SPA 路由也只记 URL，打开走 WebView
       渲染，绝不裸 GET 当页面） */
    var cfgPath = fam === 'sub2' ? '/api/v1/settings/public' : '/api/status';
    try {
      var cres = await stationFetcher(st)(origin + cfgPath, {});
      var cj = parseJsonSafe(cres && cres.text);
      var menus = ckWalkMenu(cj, [], 0);
      if (menus.length) {
        for (var mi = 0; mi < menus.length; mi++) {
          var u = String(menus[mi].url || '').trim();
          if (!u || /^(javascript|data|file|vbscript):/i.test(u) || u.indexOf('//') === 0) continue;
          var full = /^https?:\/\//i.test(u) ? upHttps(u) : (origin + (u.charAt(0) === '/' ? u : '/' + u));
          if (originOf(full) !== origin) continue;
          st.ckFound = { kind: 'page', url: full, via: 'config' };
          saveStations();
          return st.ckFound;
        }
      }
    } catch (e) {}
    var candPaths = await ckDocCandidates(st);
    /* 第 2 轮：状态端点电池（全程 GET） */
    var api = await ckProbeStatusEndpoints(st, cred);
    if (api) {
      st.ckFound = api;
      if ((api.style === 'a' || api.style === 'b') && st.checkinStyle !== api.style) {
        st.checkinStyle = api.style;
      }
      saveStations();
      return api;
    }
    /* 第 3 轮：已登录页链接挖掘（黑名单先行） */
    if (cred.sessionOk || cred.webToken) {
      var mined = await ckMineLinks(st, candPaths);
      if (mined) {
        st.ckFound = { kind: 'page', url: mined, via: 'mine' };
        saveStations();
        return st.ckFound;
      }
    }
    /* 第 4 轮：常用路径字典（候选优先） */
    var dict = ['/checkin', '/check-in', '/daily', '/welfare', '/user/checkin'];
    var ordered = candPaths.concat(dict.filter(function (d) { return candPaths.indexOf(d) < 0; }));
    for (var i = 0; i < ordered.length; i++) {
      try {
        var dres = await stationFetcher(st)(origin + ordered[i], {});
        if (dres && dres.status === 200 && /<html|<!doctype/i.test(dres.text || '')) {
          st.ckFound = { kind: 'page', url: origin + ordered[i], via: 'dict' };
          saveStations();
          return st.ckFound;
        }
      } catch (e) {}
    }
    st.ckTriedAt = Date.now();
    saveStations();
    return null;
  }
  /* 页面型签到开页地址：第 0 轮（已存）直达；没有才跑发现链 */
  async function ckPageUrlResolved(st) {
    /* v2.5.4 F1：顺位对调——用户教的 ckPage 第一，发现缓存
       ckFound 第二（旧版反序且 ckFound 无清除点＝死锁） */
    if (st.ckPage || st.webUrl) return sub2CkPageUrl(st);
    if (st.genStyle === 'chatgpt2api') return siteOrigin(st) + '/checkin';
    if (st.ckFound && st.ckFound.kind === 'page' && st.ckFound.url) {
      var rf = sameOriginUrlResolve(st, st.ckFound.url);
      if (rf) return rf;
    }
    if (!st.ckTriedAt || Date.now() - st.ckTriedAt > 24 * 3600 * 1000) {
      var f = await discoverCheckin(st);
      if (f && f.kind === 'page') return f.url;
    }
    return sub2CkPageUrl(st);
  }

  /* ---------- v3.9.33 签到真实进账底线 + 梯度秒核验 + GitHub 重登专属互斥锁 ---------- */
  function readLiveBal(st) {
    /* 只认真实拉取的钱包余额：seed/钥额度冒充基线会把任意上涨误记签到 */
    if (!st || !st.live || st.live.balance == null) return null;
    var b = Number(st.live.balance);
    return isFinite(b) ? b : null;
  }
  async function verifyBalanceCredited(st, before, opts) {
    opts = opts || {};
    var waits = [];
    if (opts.wait1 != null) { if (opts.wait1 > 0) waits.push(opts.wait1); } else waits.push(200);
    if (opts.wait2 != null) { if (opts.wait2 > 0) waits.push(opts.wait2); } else waits.push(900);
    if (opts.wait3 != null && opts.wait3 > 0) waits.push(opts.wait3);
    if (!waits.length) waits.push(200);
    /* 不认瞬时差：动作前已发生的充值/并发刷新造成的上涨不是签到进账，
       必须经动作后刷新确认；有接口金额时差额须与金额同量级，
       差额远超金额（充值混入）不把整笔上涨记成签到收益 */
    var expected = (opts.expectedAmt != null && Number(opts.expectedAmt) > 0) ? Number(opts.expectedAmt) : null;
    function deltaOk(delta) {
      if (delta == null || !(delta > 0.0001)) return false;
      if (expected == null) return true;
      return delta >= expected * 0.5 - 0.0001 && delta <= expected * 2 + 0.01;
    }
    var lastRr = 'ok', lastAfter = readLiveBal(st);
    var lastDelta = (before != null && lastAfter != null) ? (lastAfter - before) : null;
    var confirmedOnce = false;
    for (var i = 0; i < waits.length; i++) {
      await sleepMs(waits[i]);
      lastRr = await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true });
      lastAfter = readLiveBal(st);
      lastDelta = (before != null && lastAfter != null) ? (lastAfter - before) : null;
      if (deltaOk(lastDelta)) {
        if (opts.confirm && !confirmedOnce) {
          confirmedOnce = true;
          await sleepMs(350);
          var rr2 = await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true });
          var after2 = readLiveBal(st);
          var delta2 = (before != null && after2 != null) ? (after2 - before) : null;
          if (deltaOk(delta2)) return { credited: true, delta: delta2, after: after2, rr: rr2 };
          lastRr = rr2; lastAfter = after2; lastDelta = delta2;
          continue;
        }
        return { credited: true, delta: lastDelta, after: lastAfter, rr: lastRr };
      }
      if (lastRr === 'needlogin') break;
    }
    return { credited: false, delta: lastDelta, after: lastAfter, rr: lastRr,
             deltaConflict: !!(expected != null && lastDelta != null && lastDelta > 0.0001 && !deltaOk(lastDelta)) };
  }


  /* 签到「验证到账」尾巴（各家族共用壳，判定语义不变）：
     delta 进账优先记账；未见 delta 时用接口金额（quotaAmt=true 时为 quota
     原始值，verify 后才按 quotaPerUnit 折算，与旧代码顺序一致）；
     confirmedAllowed=false 时未见 delta 返回 null（recorded 模板）；
     needLoginCheck=false 保留 tryFamilyApiCheckinOnly 旧行为（不查 needlogin）。 */
  async function ckCreditedTail(st, before, src, apiAmt, opts) {
    opts = opts || {};
    var amt0 = opts.quotaAmt ? ((apiAmt != null && apiAmt > 0) ? (apiAmt / (st.quotaPerUnit || 500000)) : null) : apiAmt;
    var v = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600, expectedAmt: (amt0 && amt0 > 0) ? amt0 : null });
    if (opts.needLoginCheck !== false && v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
    if (v.credited) {
      recordCkIncome(st, v.delta, src);
      markCheckinDone(st); saveStations();
      return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, v.delta) };
    }
    if (typeof ckBatch !== 'undefined' && ckBatch.stop) return { kind: 'skip', text: '已停止' };
    var amt = amt0;
    if (amt && amt > 0) {
      recordCkIncome(st, amt, src);
      markCheckinDone(st); saveStations();
      return { kind: 'done', amtSrc: 'api', text: '签到成功 ' + fmtMoneyDelta(st, amt) + '（余额稍后同步）' };
    }
    if (opts.explicit === true || opts.confirmedAllowed === true) {
      markCheckinDone(st); saveStations();
      return { kind: 'done', amtSrc: 'confirmed', text: '签到已确认（回执已核，余额稍后更新）' };
    }
    // No delta, no amount, no explicit receipt: unconfirmed, no stamp,
    // no ledger entry. Only status/balance recheck may resolve it.
    return { kind: 'unconfirmed', text: '提交结果不明确，未见进账，已只查状态未重提' };
  }

  function extractCkRawMsg(r, j) {
    try {
      var o = j || (r && r.rawJson) || (r && typeof r.text === 'string' ? parseJsonSafe(r.text) : null);
      if (o && typeof o === 'object') {
        var cands = [
          o.message, o.msg, o.detail, o.reason, o.err, o.tip, o.tips,
          typeof o.error === 'string' ? o.error : (o.error && (o.error.message || o.error.msg || o.error.detail)),
          o.data && typeof o.data === 'object' ? (o.data.message || o.data.msg || o.data.reason || o.data.detail || o.data.tip || o.data.status_text || (typeof o.data.error === 'string' ? o.data.error : '')) : ''
        ];
        for (var i = 0; i < cands.length; i++) {
          var s = String(cands[i] || '').replace(/\s+/g, ' ').trim();
          if (s && !/^ok$|^success$|^true$|^false$/i.test(s)) return s;
        }
      }
      var rt = (r && typeof r.text === 'string') ? r.text.replace(/\s+/g, ' ').trim() : '';
      if (rt && rt.length <= 120 && rt.charAt(0) !== '<' && rt.charAt(0) !== '{' && rt.charAt(0) !== '[') {
        if (!/^ok$|^success$/i.test(rt)) return rt;
      }
    } catch (e) {}
    return '';
  }
  function fmtCkAmbigReason(r, j) {
    try {
      if (r && wafShielded(r)) return '人机盾';
      var msg = extractCkRawMsg(r, j);
      if (msg) return msg.length > 22 ? (msg.slice(0, 22) + '…') : msg;
      var st0 = r && Number(r.status);
      if (st0 >= 500) return 'HTTP ' + st0;
      if (st0 === 429) return '请求频繁 429';
      if (st0 === 408) return '请求超时';
      if (st0 === 404 || st0 === 405) return '接口 ' + st0;
      if (st0 >= 400 && st0 < 500) return 'HTTP ' + st0;
      if (r && r.error) {
        var es = String(r.error).trim();
        if (/timeout|timed out|abort/i.test(es)) return '请求超时';
        return es.length > 18 ? (es.slice(0, 18) + '…') : es;
      }
      if (!r || !st0) return '网络超时';
    } catch (e) {}
    return '';
  }
  function ckAmbigText(r, j) {
    var rawMsg = extractCkRawMsg(r, j);
    if (rawMsg) {
      return '站点提示：' + (rawMsg.length > 34 ? (rawMsg.slice(0, 34) + '…') : rawMsg);
    }
    var why = fmtCkAmbigReason(r, j);
    return why ? ('提交结果不明确（' + why + '），已只查状态未重提') : '提交结果不明确，已只查状态未重提';
  }
  async function peekCheckinPageStatus(st) {
    try {
      if (!st || !hasWebAct()) return '';
      var pUrl = st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st);
      pUrl = sameOriginUrlResolve(st, pUrl);
      if (!pUrl) return '';
      var hint = Object.assign({}, buildCkHint(st) || {}, { dry: true });
      var pres = await withOriginWebLock(siteOrigin(st), async function () {
        switchNativeAcctSession(st);
        await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true });
        return await webActNative(pUrl, hint);
      });
      if (!pres || pres.cancelled || pres.error || pres.timeout || pres.needLogin || pres.challenge) return '';
      return fmtPageRealStatus(pres);
    } catch (e) { return ''; }
  }
  function fmtPageRealStatus(res) {
    if (!res) return '';
    var ps = String(res.pageStatus || '').replace(/\s+/g, ' ').trim();
    if (ps) return ps.length > 36 ? (ps.slice(0, 36) + '…') : ps;
    var tx = String(res.text || '').replace(/\s+/g, ' ').trim();
    if (tx && tx !== 'disabled-btn' && tx !== 'page-text' && tx !== 'quota-zero') {
      return tx.length > 36 ? (tx.slice(0, 36) + '…') : tx;
    }
    return '';
  }

  var _reloginCkTail = Promise.resolve();
  function runWithReloginCkLock(fn) {
    var next = _reloginCkTail.then(fn, fn);
    _reloginCkTail = next.then(function () {}, function () {});
    return next;
  }

  async function ckSub2(st, cred, before, opts) {
    var force = !!(opts && opts.force);
    if (cred && cred.webToken && typeof ensureSub2FreshToken === 'function') {
      try { await ensureSub2FreshToken(st, cred, 180); } catch (eSubCkPre) {}
    }
    var styles = st.checkinStyle
      ? [st.checkinStyle, st.checkinStyle === 'a' ? 'b' : 'a'] : ['a', 'b'];
    var lastInfo = null, variantRetried = false, preStatus = {};
    for (var i = 0; i < styles.length; i++) {
      var style = styles[i];
      var sres = preStatus[style] || (style === 'a' ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred));
      if (sres.absent) continue;
      if (sres.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
      if (sres.error) { lastInfo = sres.error; continue; }
      if (st.checkinStyle !== style) { st.checkinStyle = style; saveStations(); }
      if (!sres.unknown && !sres.enabled) { if (st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st)) break; return { kind: 'fail', text: '该站签到未开启' }; }
      if (!sres.unknown && sres.claimed) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '今日已领（无新进账）' };
      }
      if (sres.unknown) { lastInfo = '签到状态不明'; continue; }
      if (sres.canCheckIn === false) {
        /* can_check_in=false 不是已签证据：不落戳、不提交 */
        if (st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st)) break;
        return { kind: 'unconfirmed', text: '当前不可签（未确认已签）· 请打开页面核对', action: 'openpage' };
      }
      if (ckGuardBlocks(st, opts)) {
        return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
      }
      var cres = style === 'a' ? await sub2CkClaimA(st, cred) : await sub2CkClaimB(st, cred);
      if (cres.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
      if (cres.already) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '今日已领（无新进账）' };
      }
      if (cres.ok) {
        return await ckCreditedTail(st, before, 'sub2', (cres.amount != null && cres.amount > 0) ? cres.amount : null, { explicit: true });
      }
      if (cres.absent) {
        /* 变体链 POST 404/405：先复核两式状态——任一已签落戳；
           两式都明确未签才许换下一变体；状态不明绝不重复 POST */
        var reA = await sub2CkStatusA(st, cred);
        var reB = await sub2CkStatusB(st, cred);
        if ((reA && reA.claimed) || (reB && reB.claimed)) {
          markCheckinDone(st); saveStations();
          return { kind: 'already', text: '今日已领（无新进账）' };
        }
        var otherRes = style === 'a' ? reB : reA;
        var thisRes = style === 'a' ? reA : reB;
        if (!variantRetried && i + 1 < styles.length && thisRes && thisRes.unchecked && otherRes && otherRes.unchecked) {
          variantRetried = true;
          preStatus[styles[i + 1]] = otherRes;
          if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
          continue;
        }
        return { kind: 'unconfirmed', text: ckAmbigText(cres, cres && cres.rawJson), action: 'openpage' };
      }
      if (cres.ambiguous) {
        var reS = style === 'a' ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred);
        if (reS && reS.claimed) {
          markCheckinDone(st); saveStations();
          return { kind: 'already', text: '今日已领（无新进账）' };
        }
        return { kind: 'unconfirmed', text: ckAmbigText(cres, cres && cres.rawJson), action: 'openpage' };
      }
      lastInfo = cres.error || lastInfo;
      break;
    }
    var pr = await ckPageAct(st, await ckPageUrlResolved(st), before, opts);
    if (pr) return pr;
    if (lastInfo) return { kind: 'fail', text: '签到失败 · ' + lastInfo, action: 'openpage' };
    return { kind: 'manual', text: '需本人打开页面签到', action: 'openpage' };
  }

  /* ---------- New API 签到 ---------- */
  async function ckApiFetch(st, baseFetcher, url, opts) {
    var effCkOpts = opts ? Object.assign({}, opts) : {};
    if (st && (st.customHeaders || st.hasSensitiveHeaders)) {
      effCkOpts.headers = applyStationCustomHeaders(st, effCkOpts.headers || {});
    }
    var r = await baseFetcher(url, effCkOpts);
    var wafOr503 = r && (wafShielded(r) || (r.status === 503 && !parseJsonSafe(r.text || '')));
    var _m = String(effCkOpts.method || 'GET').toUpperCase();
    if (effCkOpts.noResend) return r; /* 领取型 GET 同样不许重发 */
    if (_m !== 'GET' && _m !== 'HEAD' && !effCkOpts.allowResend) return r;
    if (wafOr503 && hasWebFetch()) {
      var reqOpts = Object.assign({}, opts || {}, { acctKey: acctKeyOf(st) });
      var orgW = siteOrigin(st) || originOf(url);
      var wres;
      if (hasSameOriginPeer(st)) {
        wres = await withOriginWebLock(orgW, async function () {
          switchNativeAcctSession(st);
          await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true });
          return await webFetch(url, reqOpts);
        });
      } else {
        wres = await webFetch(url, reqOpts);
      }
      if (wres && wres.status && !wafShielded(wres)) return wres;
    }
    return r;
  }
  async function tryNewApiForkCheckin(st, auth, base, before, opts) {
    var forkPaths = ['/api/user/check-in', '/api/checkin'];
    if (ckGuardBlocks(st, opts)) {
      return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
    }
    for (var fi = 0; fi < forkPaths.length; fi++) {
      var fp = forkPaths[fi];
      if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
      var pf = await ckApiFetch(st, auth.fetcher, base + fp, { method: 'POST', headers: auth.headers, timeoutMs: 9000, noResend: true });
      if (pf && (pf.status === 404 || pf.status === 405)) {
        /* 404/405 不证明未落账：状态明确未签才许试下一变体 */
        var reF = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { headers: auth.headers, timeoutMs: 6500 });
        var reFj = parseJsonSafe(reF && reF.text);
        var reClaimed = (reF && reF.ok && reFj && reFj.success !== false) ? ckTodayClaimedFromData(reFj.data) : null;
        if (reClaimed === true) {
          markCheckinDone(st); saveStations();
          return { kind: 'already', text: '今日已领（无新进账）' };
        }
        if (reClaimed === false && fi + 1 < forkPaths.length) {
          if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
          continue;
        }
        return { kind: 'unconfirmed', text: ckAmbigText(pf, null), action: 'openpage' };
      }
      if (pf && (pf.status === 401 || pf.status === 403) && !wafShielded(pf)) {
        if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
        return { kind: 'expired', text: '登录已失效', action: 'login' };
      }
      var pjf = parseJsonSafe(pf && pf.text || '');
      var msgF = (pjf && (pjf.message || pjf.msg)) || '';
      if (pf && (pf.status === 409 || ckClaimedText(msgF))) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '今日已领（无新进账）' };
      }
      if (pf && pf.ok && pjf && (pjf.success === true || pjf.code === 0)) {
        var qaF = pjf.data ? numOrNull(pjf.data.quota_awarded != null ? pjf.data.quota_awarded : pjf.data.quota) : null;
        return await ckCreditedTail(st, before, 'newapi', qaF, { quotaAmt: true, explicit: true });
      }
      // WAF/5xx/ambiguous: stop the variant chain, never try next POST.
      return { kind: 'unconfirmed', text: ckAmbigText(pf, pjf), action: 'openpage' };
    }
    return null;
  }
  async function newApiCkAuth(st, cred, useSession) {
    var headers = {};
    if (!useSession) {
      headers['Authorization'] = cred.token;
      attachNewApiUser(headers, st, cred.userId);
      return { headers: headers, fetcher: bridgeFetch };
    }
    var fetcher = stationFetcher(st, { skipCheckinMark: true });
    var uid = cred.userId || cred.webUserId;
    if (uid) { headers['New-Api-User'] = String(uid); if (st.veloera) headers['Veloera-User'] = String(uid); }
    var ckRef = await refreshNewApiSession(st, cred, siteOrigin(st), fetcher);
    if (cred.webAccessToken) headers['Authorization'] = 'Bearer ' + cred.webAccessToken;
    return { headers: headers, fetcher: fetcher, expired: ckRef === 'unauthorized' };
  }
  async function veloeraCkStatus(st, auth) {
    var r = await auth.fetcher(siteOrigin(st) + '/api/user/check_in_status', { headers: auth.headers, timeoutMs: 6500 });
    if (r.status === 404) return { absent: true };
    if (wafShielded(r)) return { error: true };
    if (r.status === 401 || r.status === 403) return { needLogin: true };
    var j = parseJsonSafe(r.text);
    if (!r.ok || !j || j.success === false || !j.data || typeof j.data !== 'object' ||
        !('can_check_in' in j.data)) return { error: true };
    return { canCheckIn: j.data.can_check_in === true };
  }
  async function ckVeloera(st, cred, before, auth, opts) {
    var force = !!(opts && opts.force);
    var base = siteOrigin(st);
    var s = await veloeraCkStatus(st, auth);
    if (s.absent) return ckNewApiPageFallback(st, null, before, opts);
    if (s.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
    if (s.error) return ckNewApiPageFallback(st, 'GET /api/user/check_in_status · 接口异常', before, opts);
    if (!s.canCheckIn) {
      if (st.veloeraCk == null) {
        try {
          var sr2 = await auth.fetcher(base + '/api/status', { headers: auth.headers, timeoutMs: 8000 });
          var sj2 = parseJsonSafe(sr2 && sr2.text);
          if (sj2 && sj2.data && 'check_in_enabled' in sj2.data) {
            st.veloera = true;
            st.veloeraCk = sj2.data.check_in_enabled === true;
            saveStations();
          }
        } catch (e) {}
      }
      if (st.veloeraCk === false) { if (st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st)) return ckNewApiPageFallback(st, null, before, opts); return { kind: 'fail', text: '该站签到未开启' }; }
      /* can_check_in=false 不等同已签：流水核实到才落戳 */
      var logVel = await ckConfirmAlreadyByLog(st, 'veloera_log');
      if (logVel) return logVel;
      return { kind: 'unconfirmed', text: '当前不可签（未确认已签）· 请打开页面核对', action: 'openpage' };
    }
    if (ckGuardBlocks(st, opts)) {
      return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
    }
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    var p = await ckApiFetch(st, auth.fetcher, base + '/api/user/check_in', { method: 'POST', headers: auth.headers });
    var rCkVel = (window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
      ? window.MirrorRustCore.parseCheckinResponse('veloera', p.status || 0, p.text || '') : null;
    if (rCkVel && rCkVel.kind === 'waf') {
      return { kind: 'unconfirmed', text: '提交结果不明确（人机盾），已只查状态未重提', action: 'openpage' };
    }
    if (rCkVel && rCkVel.kind === 'expired') {
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    if (rCkVel && rCkVel.kind === 'already') {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    var pj = parseJsonSafe(p.text);
    if ((rCkVel && rCkVel.kind === 'done') || (p.ok && pj && pj.success === true)) {
      var qaFromR = (rCkVel && rCkVel.quota != null) ? Number(rCkVel.quota) : null;
      var qaV = qaFromR != null ? qaFromR : numOrNull(pj && pj.data && (pj.data.quota_awarded != null ? pj.data.quota_awarded : pj.data.quota));
      return await ckCreditedTail(st, before, 'veloera', qaV, { quotaAmt: true, explicit: true });
    }
    var msg = (rCkVel && rCkVel.message) || (pj && pj.message) || '';
    if (ckClaimedText(msg)) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if (p.status === 401 || p.status === 403) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    var reV = await veloeraCkStatus(st, auth);
    if (reV && !reV.canCheckIn && !reV.absent && !reV.error && !reV.needLogin) {
      var logVel2 = await ckConfirmAlreadyByLog(st, 'veloera_log');
      if (logVel2) return logVel2;
    }
    return { kind: 'unconfirmed', text: ckAmbigText(p, pj), action: 'openpage' };
  }
  async function ckNewApi(st, cred, before, opts) {
    var force = !!(opts && opts.force);
    var useSession = !(cred.token && cred.userId);
    var auth = await newApiCkAuth(st, cred, useSession);
    if (useSession && auth.expired) return { kind: 'expired', text: '登录已失效', action: 'login' };
    if (st.veloera) return await ckVeloera(st, cred, before, auth, opts);
    var base = siteOrigin(st);
    var g = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { headers: auth.headers });
    if (g.status === 404 || g.status === 405) {
      var vs = await veloeraCkStatus(st, auth);
      if (!vs.absent && !vs.error) {
        st.veloera = true; saveStations();
        return await ckVeloera(st, cred, before, auth, opts);
      }
      var fk = await tryNewApiForkCheckin(st, auth, base, before, opts);
      if (fk) return fk;
      return ckNewApiPageFallback(st, null, before, opts);
    }
    if (useSession && wafShielded(g)) {
      return ckNewApiPageFallback(st, 'GET /api/user/checkin · 人机盾拦截', before, opts);
    }
    if (useSession && (g.status === 401 || g.status === 403)) {
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    var gj = parseJsonSafe(g.text);
    if (!g.ok || !gj || gj.success === false || !gj.data) {
      return ckNewApiPageFallback(st, ckHttpInfo('GET /api/user/checkin', g), before, opts);
    }
    if (gj.data.enabled === false) { if (st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st)) return ckNewApiPageFallback(st, null, before, opts); return { kind: 'fail', text: '该站签到未开启' }; }
    if (ckTodayClaimedFromData(gj.data) === true) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if (ckGuardBlocks(st, opts)) {
      return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
    }
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    var p = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { method: 'POST', headers: auth.headers, noResend: true });
    var rCkNa = (window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
      ? window.MirrorRustCore.parseCheckinResponse('newapi', p.status || 0, p.text || '') : null;
    if (rCkNa && rCkNa.kind === 'waf' && useSession) {
      return { kind: 'unconfirmed', text: '提交结果不明确（人机盾），已只查状态未重提', action: 'openpage' };
    }
    if (rCkNa && rCkNa.kind === 'expired' && useSession) {
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    if (rCkNa && rCkNa.kind === 'already') {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    var pj = parseJsonSafe(p.text);
    if ((rCkNa && rCkNa.kind === 'done') || (p.ok && pj && pj.success === true)) {
      var qaFromRust = (rCkNa && rCkNa.quota != null) ? Number(rCkNa.quota) : null;
      var qaN = qaFromRust != null ? qaFromRust : numOrNull(pj && pj.data && (pj.data.quota_awarded != null ? pj.data.quota_awarded : pj.data.quota));
      return await ckCreditedTail(st, before, 'newapi', qaN, { quotaAmt: true, explicit: true });
    }
    var msg = (rCkNa && rCkNa.message) || (pj && pj.message) || '';
    if (ckClaimedText(msg)) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if (useSession && (p.status === 401 || p.status === 403) && !wafShielded(p)) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    var reG = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { headers: auth.headers });
    var reGj = parseJsonSafe(reG && reG.text);
    if (reG && reG.ok && reGj && reGj.success !== false && ckTodayClaimedFromData(reGj.data) === true) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    return { kind: 'unconfirmed', text: ckAmbigText(p, pj), action: 'openpage' };
  }
  async function ckNewApiPageFallback(st, info, before, opts) {
    var b0 = before != null ? before : readLiveBal(st);
    var pr = await ckPageAct(st, await ckPageUrlResolved(st), b0, opts);
    if (pr) return pr;
    if (info) return { kind: 'fail', text: '签到失败 · ' + info, action: 'openpage' };
    return { kind: 'manual', text: '需本人打开页面签到', action: 'openpage' };
  }

  /* VoAPI 签到 */
  async function ckVoapi(st, cred, before, opts) {
    var force = !!(opts && opts.force);
    if (!cred.webToken) {
      return { kind: 'nologin', text: '未登录', action: st.webLogin ? 'login' : null };
    }
    var s = await voapiCkStats(st, cred);
    if (s.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
    if (s.claimed) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if (s.absent) return ckNewApiPageFallback(st, null, before, opts);
    if (s.error) return ckNewApiPageFallback(st, 'GET /api/check_in/stats · 接口异常', before, opts);
    if (ckGuardBlocks(st, opts)) {
      return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
    }
    var fetcher = stationFetcher(st, { skipCheckinMark: true });
    var headers = { 'Authorization': 'Bearer ' + cred.webToken };
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    var p = await ckApiFetch(st, fetcher, siteOrigin(st) + '/api/check_in', { method: 'POST', headers: headers });
    var rCkVo = (window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
      ? window.MirrorRustCore.parseCheckinResponse('voapi', p.status || 0, p.text || '') : null;
    if (rCkVo && rCkVo.kind === 'waf') return { kind: 'unconfirmed', text: '提交结果不明确（人机盾），已只查状态未重提', action: 'openpage' };
    if (rCkVo && rCkVo.kind === 'expired') return { kind: 'expired', text: '登录已失效', action: 'login' };
    if (rCkVo && rCkVo.kind === 'already') {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if (p.status === 401 || p.status === 403) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    var pj = parseJsonSafe(p.text);
    if (pj && pj.code === 2) return { kind: 'expired', text: '登录已失效', action: 'login' };
    if (pj && pj.code === 1) {
      // code=1 alone is not proof of already; recheck stats only.
      var reS = await voapiCkStats(st, cred);
      if (reS && reS.claimed) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '今日已领（无新进账）' };
      }
      return { kind: 'unconfirmed', text: ckAmbigText(p, pj), action: 'openpage' };
    }
    if ((rCkVo && rCkVo.kind === 'done') || (pj && pj.code === 0)) {
      var voAmt = (rCkVo && rCkVo.amount != null && Number(rCkVo.amount) > 0) ? Number(rCkVo.amount) : null;
      return await ckCreditedTail(st, before, 'voapi', voAmt, { explicit: true });
    }
    return { kind: 'unconfirmed', text: ckAmbigText(p, pj), action: 'openpage' };
  }

  /* ---------- 通用「首登 / 首访即领」型签到（v4.1.24：freegg 等每日首登发额站自动执行真退出重登，杜绝假阳性落戳） ---------- */
  async function ckVisitGrant(st, before, opts) {
    var org = siteOrigin(st);
    var ak = acctKeyOf(st);
    var visitUrls = [];
    if (st.ckPage) visitUrls.push(sub2CkPageUrl(st));
    var defP = (st.checkinPath && st.checkinPath.charAt(0) === '/') ? st.checkinPath : '/dashboard/overview';
    if (visitUrls.indexOf(org + defP) < 0) visitUrls.push(org + defP);
    if (visitUrls.indexOf(org + '/keys') < 0) visitUrls.push(org + '/keys');
    var baseBefore = (before != null && isFinite(Number(before))) ? Number(before) : readLiveBal(st);
    if (baseBefore == null) {
      try { await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true }); } catch (eB0) {}
      baseBefore = readLiveBal(st);
    }
    if (opts && opts.force && checkinToday(st)) {
      var logForceV = await ckConfirmAlreadyByLog(st, 'visit_log');
      if (logForceV) return logForceV;
    }
    /* 阶段 1：优先用当前会话走真实浏览器/会话访问触发首访发额（避免仅拿 SPA 静态壳） */
    var vf = hasWebFetch() ? webFetch : sessionFetch;
    for (var vi = 0; vi < visitUrls.length; vi++) {
      try { await vf(visitUrls[vi], { acctKey: ak, timeoutMs: 7000 }); } catch (e) {}
    }
    var v = await verifyBalanceCredited(st, baseBefore, { wait1: 260, wait2: 850, wait3: 1400, confirm: true });
    if (v.credited) {
      recordCkIncome(st, v.delta, 'visit');
      markCheckinDone(st); saveStations();
      return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, v.delta) };
    }
    /* 阶段 2：如 freegg 每日首登才发额——仅访问未进账时，自动退出并执行一次完整真实重登触发服务器首登发额 */
    if (hasWebLogin() && st.webLogin) {
      /* 冷却/退避检查：自动签到（silent）冷却期内不重登、不打健康站 */
      if (typeof reloginBlockedNow === 'function' && reloginBlockedNow(st, !ckBatch.silent)) {
        return { kind: 'manual', text: '需重登领额 · ' + ckReloginCooldownText(st), action: 'relogin' };
      }
      return await runWithReloginCkLock(async function () {
        var beforeRl = readLiveBal(st);
        if (beforeRl == null) beforeRl = baseBefore;
        var hadSessV = hasSessionCred(getCred(st) || {});
        var credBackupV = hadSessV ? Object.assign({}, getCred(st) || {}) : null;
        if (hadSessV) {
          try { saveNativeAcctSession(st); } catch (eBkV) {}
          try { if (typeof saveNativeAcctLsSnapshot === 'function') saveNativeAcctLsSnapshot(st, credBackupV); } catch (eBkVL) {}
        }
        await withOriginWebLock(org, function () { return prepareCleanRelogin(st, { soft: hadSessV }); });
        var lrV = null;
        if (st.reloginMode === 'password' && st.hasPw && hasWebLoginPw()) {
          lrV = await pwReloginStation(st, { preserveSession: hadSessV, preserveBackup: hadSessV });
        } else {
          lrV = await autoReloginStation(st, { cleanRelogin: true, preserveSession: hadSessV, preserveBackup: hadSessV });
        }
        /* 失败退避：不再 800ms 立即重试第二枪；回滚清 block 并落
           30 分钟退避戳，下轮自动签到冷却过后才再试 */
        var blockTextV = st.reloginBlockText || '';
        if (!lrV || !lrV.ok) await ckRollbackReloginSession(st, credBackupV, lrV);
        if (lrV && lrV.ok) {
          for (var vj = 0; vj < visitUrls.length; vj++) {
            try { await vf(visitUrls[vj], { acctKey: ak, timeoutMs: 6500 }); } catch (e2) {}
          }
          var v2 = await verifyBalanceCredited(st, beforeRl, { wait1: 350, wait2: 1200, wait3: 2200, confirm: true });
          if (v2.credited) {
            recordCkIncome(st, v2.delta, 'visit');
            st.ckWitnessDay = stationTodayStr(st);
            markCheckinDone(st); saveStations();
            return { kind: 'done', reloginOk: true, amtSrc: 'delta', text: '首登领额成功 ' + fmtMoneyDelta(st, v2.delta) };
          }
          /* P1: 无进账/流水证据不落戳（before 为空或刷新 ok 都不算证据） */
          var logEvV = await verifyReloginCheckinLog(st);
          if (logEvV && logEvV.found) {
            if (logEvV.amount != null && logEvV.amount > 0) recordCkIncome(st, logEvV.amount, 'visit_log');
            st.ckWitnessDay = stationTodayStr(st);
            markCheckinDone(st); saveStations();
            return { kind: 'already', reloginOk: true, amtSrc: 'api', text: '流水已核实今日已签到' };
          }
          if (v2.rr === 'ok' || (beforeRl == null && v2.after != null)) {
            return { kind: 'unconfirmed', reloginOk: true, text: '已首登触发但未核实到进账/流水 · 签到未确认，可稍后重试', action: 'relogin' };
          }
          return { kind: 'fail', reloginOk: true, text: '已重登但余额刷新未通 · 请稍后刷新', action: 'relogin' };
        }
        if (lrV && lrV.human) {
          var whyV = blockTextV ? ('需重登领额 · ' + blockTextV) : '需重新登录触发今日首登额度';
          return { kind: 'manual', text: whyV, action: 'relogin' };
        }
        return { kind: 'fail', text: '首登自动重登未通过 · 请点重试或手动登录', action: 'relogin' };
      });
    }
    if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
    return { kind: 'manual', text: '访问未检测到新进账 · 请退出重登触发首登额度', action: 'relogin' };
  }

  var AMT_CONFLICT_RATIO = 2;
  function saveRecordedCkApi(st, req) {
    if (!st || !req || !req.url || !/^https?:\/\//i.test(req.url)) return;
    var _recOrg = originOf(req.url);
    if (!_recOrg || (_recOrg !== siteOrigin(st) && !(st.apiHost && _recOrg === originOf(st.apiHost)))) return;
    if (st.ckApi && st.ckApi.custom) return;
    var rec = {
      url: String(req.url),
      method: String(req.method || 'POST').toUpperCase(),
      body: typeof req.body === 'string' ? req.body.slice(0, 500) : '',
      ct: String(req.ct || '')
    };
    st.ckApi = rec;
    if (st._isRunner && st._parentSt) st._parentSt.ckApi = rec;
    saveStations();
  }
  function buildCkTplVars(st, cred) {
    var c = cred || {};
    var ks = callKeysOf(c, st);
    var tok = String(c.webToken || c.webAccessToken || c.token || '');
    var uid = String(c.userId || c.webUserId || '');
    return {
      access_token: tok,
      token: tok,
      user_id: uid,
      uid: uid,
      api_key: String((ks && ks[0]) || ''),
      origin: siteOrigin(st) || ''
    };
  }
  function renderCkTpl(str, vars) {
    return String(str == null ? '' : str).replace(/\$\{\s*(access_token|token|user_id|uid|api_key|origin)\s*\}/gi, function (_, k) {
      var kl = String(k || '').toLowerCase();
      return (vars && vars[kl] != null) ? String(vars[kl]) : '';
    });
  }
  function matchCustomCkOkRule(rule, jsonObj, rawText) {
    var r = String(rule || '').trim();
    if (!r) return null;
    var eqIdx = r.indexOf('=');
    if (eqIdx > 0 && r.indexOf('|') < 0 && jsonObj && typeof jsonObj === 'object') {
      var pathParts = r.slice(0, eqIdx).trim().split('.');
      var wantVal = r.slice(eqIdx + 1).trim().toLowerCase();
      var cur = jsonObj;
      for (var pi = 0; pi < pathParts.length; pi++) {
        if (cur == null || typeof cur !== 'object') { cur = undefined; break; }
        cur = cur[pathParts[pi]];
      }
      return cur !== undefined && String(cur).trim().toLowerCase() === wantVal;
    }
    var parts = r.split('|').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
    if (!parts.length) return null;
    var hay = String(rawText || '').toLowerCase();
    return parts.some(function (tok) { return hay.indexOf(tok) >= 0; });
  }
  function ckCustomOkExplicitPath(rule) {
    var r = String(rule || '').trim();
    return r.indexOf('=') > 0 && r.indexOf('|') < 0;
  }
  async function tryRecordedCkApi(st, cred, before, opts) {
    if (!st || !st.ckApi || !st.ckApi.url) return null;
    try {
      var isCustomTpl = !!st.ckApi.custom;
      if (stationFamily(st) === 'sub2' && cred && cred.webToken && typeof ensureSub2FreshToken === 'function') {
        try { await ensureSub2FreshToken(st, cred, 180); } catch (eSubTpl) {}
      }
      var tplVars = buildCkTplVars(st, cred);
      var u = renderCkTpl(st.ckApi.url, tplVars).trim();
      if (!/^https?:\/\//i.test(u)) return null;
      var sameOrg = originOf(u) === siteOrigin(st) || (st.apiHost && originOf(u) === originOf(st.apiHost));
      // Cross-origin recorded/custom templates are rejected outright:
      // credential template variables must never leave the station origin.
      if (!sameOrg) return null;
      var fetcher = stationFetcher(st, { skipCheckinMark: true });
      if (sameOrg && stationFamily(st) === 'newapi' && !cred.webToken) {
        try { await refreshNewApiSession(st, cred, siteOrigin(st), fetcher); tplVars = buildCkTplVars(st, cred); } catch (e0) {}
      }
      var hd = {};
      if (sameOrg) {
        if (cred.webToken) hd['Authorization'] = 'Bearer ' + cred.webToken;
        else if (cred.webAccessToken) hd['Authorization'] = 'Bearer ' + cred.webAccessToken;
        var uid = cred.userId || cred.webUserId;
        if (uid && stationFamily(st) === 'newapi') {
          hd['New-Api-User'] = String(uid);
          if (st.veloera) hd['Veloera-User'] = String(uid);
        }
      }
      if (st.ckApi.headers && typeof st.ckApi.headers === 'object') {
        Object.keys(st.ckApi.headers).forEach(function (hk) {
          var kClean = String(hk || '').replace(/[\r\n:]/g, '').trim();
          if (!kClean || /^host$|^content-length$|^transfer-encoding$|^connection$/i.test(kClean)) return;
          hd[kClean] = renderCkTpl(st.ckApi.headers[hk], tplVars);
        });
      }
      var effMethod = /^(GET|POST|PUT|PATCH)$/i.test(String(st.ckApi.method || 'POST')) ? String(st.ckApi.method || 'POST').toUpperCase() : 'POST';
      var effBody = (effMethod === 'GET') ? '' : renderCkTpl(st.ckApi.body || '', tplVars);
      var hasCt = Object.keys(hd).some(function (k) { return k.toLowerCase() === 'content-type'; });
      if (!hasCt && effMethod !== 'GET') {
        if (st.ckApi.ct) hd['Content-Type'] = st.ckApi.ct;
        else if (effBody) hd['Content-Type'] = 'application/json';
      }
      var reqOpts = { method: effMethod, headers: hd, timeoutMs: 12000, noResend: true };
      if (effMethod !== 'GET') reqOpts.body = effBody;
      /* 自定义/录制领取不分方法：GET 领取同样上守卫，防重复领 */
      if (ckGuardBlocks(st, opts)) {
        return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
      }
      if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
      var r = await ckApiFetch(st, fetcher, u, reqOpts);
      if (r && (r.status === 404 || r.status === 405)) {
        /* 404/405 不证明未落账：不回落家族/页面重复提交 */
        return { kind: 'unconfirmed', text: ckAmbigText(r, null), action: 'openpage' };
      }
      if (r && (r.status === 401 || r.status === 403) && !wafShielded(r)) {
        if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
        return { kind: 'expired', text: '登录已失效', action: 'login' };
      }
      if (!r || !r.status || wafShielded(r) || r.status >= 500 || r.status === 429 || r.status === 408) {
        return { kind: 'unconfirmed', text: ckAmbigText(r, null), action: 'openpage' };
      }
      var j = parseJsonSafe(r.text || '');
      var customOk = isCustomTpl && st.ckApi.okMatch ? matchCustomCkOkRule(st.ckApi.okMatch, j, r.text || '') : null;
      if (!j && r.status !== 409 && customOk !== true) return null;
      var msg = (j && (j.message || j.msg || (j.error && j.error.message))) || '';
      var bStr = String(msg || r.text || '').slice(0, 300);
      if (r.status === 409 || ckClaimedText(bStr)) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '今日已领（无新进账）' };
      }
      if (!r.ok) return { kind: 'unconfirmed', text: ckAmbigText(r, j), action: 'openpage' };
      if (customOk === false) return { kind: 'unconfirmed', text: ckAmbigText(r, j), action: 'openpage' };
      /* 子串 okMatch 命中不许覆盖失败信封：success:false/code!=0 或
         失败文案一律未确认；只有用户显式 path=value 规则才可例外 */
      var envelopeFailed = !!(j && (j.success === false || (typeof j.code === 'number' && j.code !== 0)));
      var failureText = /失败|未成功|success\s*[:=]\s*false|"success"\s*:\s*false/i.test(String(r.text || ''));
      if ((envelopeFailed || failureText) && !ckCustomOkExplicitPath(st.ckApi.okMatch)) {
        return { kind: 'unconfirmed', text: ckAmbigText(r, j), action: 'openpage' };
      }
      if (customOk !== true && envelopeFailed) {
        return { kind: 'unconfirmed', text: ckAmbigText(r, j), action: 'openpage' };
      }
      return await ckCreditedTail(st, before, 'recorded', null,
        { confirmedAllowed: customOk === true || !!(j && (j.success === true || j.code === 0)) });
    } catch (e) { return null; }
  }
  function fmtChTag(r) {
    if (!r || !r.chPassed) return '';
    var ms = Number(r.chMs) || 0;
    return ms >= 100 ? ('（已过验证 ' + (ms / 1000).toFixed(1) + 's）') : '（已过验证）';
  }
  async function runVisibleCheckinRelay(st, url, before, opts) {
    url = sameOriginUrlResolve(st, url) || url;
    /* fromPageAct：同一轮 ckPageAct 已标记后转入的延续，不被自己的防重标记拦死 */
    if (!(opts && opts.fromPageAct) && ckGuardBlocks(st, opts)) {
      return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
    }
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    var root = st._parentSt || st;
    var acct = st._acctRef || activeAcctOf(root);
    var ak = acctKeyOf(root, acct);
    var btnHint = buildCkHint(st);
    tipMsg('正在打开 ' + acctDisplayName(root, acct) + ' 签到页等待安全验证自动通过…', 3200);
    var wres = await withOriginWebLock(siteOrigin(st), async function () {
      switchNativeAcctSession(st);
      await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true });
      return await openWebNative(url, 'autock', acctDisplayName(root, acct) + ' · 安全验证签到', btnHint, ak);
    });
    if (wres && wres.cancelled) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'skip', text: '已停止' };
    }
    if (wres && wres.browser) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      if (typeof ckClearSubmitGuard==='function') ckClearSubmitGuard(st); return { kind: 'verify', text: '需完成安全验证', action: 'verify', verifyUrl: url };
    }
    if (saveTaughtCkPage(root, wres)) tipMsg(describeTaughtCk(root, wres) + ' · 已保存', 2800);
    var ckr = (wres && wres.ckResult) || null;
    if (ckr && ckr.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
    var chTag = fmtChTag(ckr);
    var v = await verifyBalanceCredited(st, before, { wait1: 280, wait2: 1000, wait3: 1800 });
    if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
    if (v.credited) {
      if (ckr && ckr.chPassed) {
        st.ckNeedVisible = true;
        if (st._parentSt) st._parentSt.ckNeedVisible = true;
      }
      recordCkIncome(st, v.delta, 'relay');
      markCheckinDone(st); saveStations();
      return { kind: 'done', amtSrc: 'delta', chPassed: !!(ckr && ckr.chPassed), chMs: (ckr && ckr.chMs) || 0,
        text: '签到成功 ' + fmtMoneyDelta(st, v.delta) + chTag };
    }
    if (ckr && ckr.alreadyHint) {
      var logEvR = await verifyReloginCheckinLog(st);
      if (logEvR && logEvR.found) {
        if (logEvR.amount != null && logEvR.amount > 0) recordCkIncome(st, logEvR.amount, 'relay_log');
        markCheckinDone(st); saveStations();
        return { kind: 'already', chPassed: !!ckr.chPassed, text: '流水已核实今日已签到' + chTag };
      }
      return { kind: 'unconfirmed', chPassed: !!ckr.chPassed, text: '页面文案提示已签但未核实到流水 · 签到未确认', action: 'openpage' };
    }
    if (ckr && ckr.already) {
      if (ckr.netAlready && ckClaimedText(ckr.text)) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', chPassed: !!ckr.chPassed, text: '今日已领（无新进账）' + chTag };
      }
      var logVis = await ckConfirmAlreadyByLog(st, 'relay_log');
      if (logVis) { logVis.chPassed = !!ckr.chPassed; logVis.text += chTag; return logVis; }
      return { kind: 'unconfirmed', chPassed: !!ckr.chPassed, text: '页面文案提示已签但未核实到流水 · 签到未确认', action: 'openpage' };
    }
    if (ckr && ckr.clicked && (ckr.netOk || ckr.successHint)) {
      if (ckr.chPassed) {
        st.ckNeedVisible = true;
        if (st._parentSt) st._parentSt.ckNeedVisible = true;
        if (st.ckApi && !st.ckApi.custom) { delete st.ckApi; if (st._parentSt) delete st._parentSt.ckApi; }
      }
      var rAmt = (ckr.netQuota != null && ckr.netQuota > 0) ? (ckr.netQuota / (st.quotaPerUnit || 500000))
        : ((ckr.netAmt != null && ckr.netAmt > 0) ? ckr.netAmt : null);
      if (!rAmt) {
        return { kind: 'unconfirmed', chPassed: !!ckr.chPassed, text: '已点击但未见进账或金额回执 · 签到未确认', action: 'openpage' };
      }
      recordCkIncome(st, rAmt, 'relay');
      markCheckinDone(st); saveStations();
      return { kind: 'done', amtSrc: 'api', chPassed: !!ckr.chPassed, chMs: ckr.chMs || 0,
        text: ('签到成功 ' + fmtMoneyDelta(st, rAmt) + '（余额稍后同步）') + chTag };
    }
    if (wres && !wres.ok) {
      if (typeof ckClearSubmitGuard==='function') ckClearSubmitGuard(st); return { kind: 'verify', text: '需打开签到页完成安全验证', action: 'verify', verifyUrl: url };
    }
    return { kind: 'fail', text: '已返回但未确认签到成功 · 请点详情页核对', action: 'openpage', verifyUrl: url };
  }
  async function tryFamilyApiCheckinOnly(st, cred, before, opts) {
    var force = !!(opts && opts.force);
    var fam = stationFamily(st);
    try {
      if (fam === 'sub2') {
        var styles = st.checkinStyle ? [st.checkinStyle, st.checkinStyle === 'a' ? 'b' : 'a'] : ['a', 'b'];
        for (var i = 0; i < styles.length; i++) {
          var style = styles[i];
          var sres = style === 'a' ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred);
          if (!sres || sres.absent || sres.error) continue;
          if (sres.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
          if (st.checkinStyle !== style) { st.checkinStyle = style; saveStations(); }
          if (!sres.unknown && !sres.enabled) return null;
          if (!sres.unknown && sres.claimed) {
            markCheckinDone(st); saveStations();
            return { kind: 'already', text: '今日已领（无新进账）' };
          }
          if (sres.unknown) continue;
          if (sres.canCheckIn === false) return { kind: 'unconfirmed', text: '当前不可签（未确认已签）· 请打开页面核对', action: 'openpage' };
          if (ckGuardBlocks(st, opts)) {
            return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
          }
          var cres = style === 'a' ? await sub2CkClaimA(st, cred) : await sub2CkClaimB(st, cred);
          if (cres.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
          if (cres.already) { markCheckinDone(st); saveStations(); return { kind: 'already', text: '今日已领（无新进账）' }; }
          if (cres.ok) {
            return await ckCreditedTail(st, before, 'sub2', (cres.amount != null && cres.amount > 0) ? cres.amount : null, { explicit: true });
          }
          if (cres.absent || cres.ambiguous) return { kind: 'unconfirmed', text: ckAmbigText(cres, cres && cres.rawJson), action: 'openpage' };
          break;
        }
      } else if (fam === 'voapi' && cred.webToken) {
        var vs = await voapiCkStats(st, cred);
        if (vs && !vs.absent && !vs.error) {
          if (vs.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
          if (vs.claimed) { markCheckinDone(st); saveStations(); return { kind: 'already', text: '今日已领（无新进账）' }; }
          if (ckGuardBlocks(st, opts)) {
            return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
          }
          if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
          var pV = await ckApiFetch(st, stationFetcher(st, { skipCheckinMark: true }), siteOrigin(st) + '/api/check_in', { method: 'POST', headers: { 'Authorization': 'Bearer ' + cred.webToken } });
          if (pV && !wafShielded(pV) && (pV.status === 401 || pV.status === 403)) {
            if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
            return { kind: 'expired', text: '登录已失效', action: 'login' };
          }
          var pjV = parseJsonSafe(pV && pV.text);
          if (pjV && pjV.code === 2) return { kind: 'expired', text: '登录已失效', action: 'login' };
          if (pjV && pjV.code === 1) return { kind: 'unconfirmed', text: ckAmbigText(pV, pjV), action: 'openpage' };
          if (pjV && pjV.code === 0) {
            return await ckCreditedTail(st, before, 'voapi', null, { explicit: true });
          }
          return { kind: 'unconfirmed', text: ckAmbigText(pV, pjV), action: 'openpage' };
        }
      } else {
        var useS = !(cred.token && cred.userId);
        var auth = await newApiCkAuth(st, cred, useS);
        if (useS && auth.expired) return { kind: 'expired', text: '登录已失效', action: 'login' };
        var base = siteOrigin(st);
        if (st.veloera) {
          var vSt = await veloeraCkStatus(st, auth);
          if (vSt && vSt.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
          if (vSt && !vSt.absent && !vSt.error) {
            if (!vSt.canCheckIn && st.veloeraCk !== false) {
              var logVF = await ckConfirmAlreadyByLog(st, 'veloera_log');
              if (logVF) return logVF;
              return { kind: 'unconfirmed', text: '当前不可签（未确认已签）· 请打开页面核对', action: 'openpage' };
            }
            if (vSt.canCheckIn) {
              if (ckGuardBlocks(st, opts)) {
                return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
              }
              if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
              var pVl = await ckApiFetch(st, auth.fetcher, base + '/api/user/check_in', { method: 'POST', headers: auth.headers });
              var pjVl = parseJsonSafe(pVl && pVl.text);
              if (pVl && pVl.ok && pjVl && pjVl.success === true) {
                var qaVl = numOrNull(pjVl.data && (pjVl.data.quota_awarded != null ? pjVl.data.quota_awarded : pjVl.data.quota));
                return await ckCreditedTail(st, before, 'veloera', qaVl, { quotaAmt: true, explicit: true, needLoginCheck: false });
              }
              if (ckClaimedText((pjVl && pjVl.message) || '')) {
                markCheckinDone(st); saveStations();
                return { kind: 'already', text: '今日已领（无新进账）' };
              }
              return { kind: 'unconfirmed', text: ckAmbigText(pVl, pjVl), action: 'openpage' };
            }
          }
        } else {
          var g = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { headers: auth.headers, timeoutMs: 6500 });
          if (g && (g.status === 404 || g.status === 405)) {
            var vsF = await veloeraCkStatus(st, auth);
            if (vsF && !vsF.absent && !vsF.error) {
              st.veloera = true; saveStations();
              if (!vsF.canCheckIn && st.veloeraCk !== false) { var logVF2 = await ckConfirmAlreadyByLog(st, 'veloera_log'); if (logVF2) return logVF2; return { kind: 'unconfirmed', text: '当前不可签（未确认已签）· 请打开页面核对', action: 'openpage' }; }
              if (ckGuardBlocks(st, opts)) {
                return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
              }
              if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
              var pVf = await ckApiFetch(st, auth.fetcher, base + '/api/user/check_in', { method: 'POST', headers: auth.headers });
              var pjVf = parseJsonSafe(pVf && pVf.text);
              if (pVf && pVf.ok && pjVf && pjVf.success === true) {
                var qaVf = numOrNull(pjVf.data && (pjVf.data.quota_awarded != null ? pjVf.data.quota_awarded : pjVf.data.quota));
                return await ckCreditedTail(st, before, 'veloera', qaVf, { quotaAmt: true, explicit: true, needLoginCheck: false });
              }
              return { kind: 'unconfirmed', text: ckAmbigText(pVf, pjVf), action: 'openpage' };
            } else {
              var fkO = await tryNewApiForkCheckin(st, auth, base, before, opts);
              if (fkO) return fkO;
            }
          }
          if (useS && !wafShielded(g) && g && (g.status === 401 || g.status === 403)) {
            return { kind: 'expired', text: '登录已失效', action: 'login' };
          }
          var gj = parseJsonSafe(g && g.text);
          if (g && g.ok && gj && gj.success !== false && gj.data && gj.data.enabled !== false) {
            if (ckTodayClaimedFromData(gj.data) === true) {
              markCheckinDone(st); saveStations();
              return { kind: 'already', text: '今日已领（无新进账）' };
            }
            if (ckGuardBlocks(st, opts)) {
              return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
            }
            if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
            var pN = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { method: 'POST', headers: auth.headers });
            var pjN = parseJsonSafe(pN && pN.text);
            if (pN && pN.ok && pjN && pjN.success === true) {
              var qaN2 = numOrNull(pjN.data && (pjN.data.quota_awarded != null ? pjN.data.quota_awarded : pjN.data.quota));
              return await ckCreditedTail(st, before, 'newapi', qaN2, { quotaAmt: true, explicit: true, needLoginCheck: false });
            }
            var msgN = (pjN && pjN.message) || '';
            if (ckClaimedText(msgN)) {
              markCheckinDone(st); saveStations();
              return { kind: 'already', text: '今日已领（无新进账）' };
            }
            return { kind: 'unconfirmed', text: ckAmbigText(pN, pjN), action: 'openpage' };
          }
        }
      }
    } catch (e) {}
    return null;
  }
  async function ckPageAct(st, url, before, opts) {
    if (!hasWebAct()) return null;
    url = sameOriginUrlResolve(st, url);
    if (!url) return { kind: 'manual', text: '签到页不在本站域名，已拦截', action: 'openpage' };
    if (ckGuardBlocks(st, opts)) {
      return { kind: 'unconfirmed', text: '已提交待确认，只查状态未重提' };
    }
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    var btnHint = buildCkHint(st);
    var res = await withOriginWebLock(siteOrigin(st), async function () {
      switchNativeAcctSession(st);
      await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true });
      return await webActNative(url, btnHint);
    });
    if (!res || res.cancelled) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'skip', text: '已停止' };
    }
    if (res.error || res.timeout) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'fail', text: '自动签到超时或异常', action: 'openpage' };
    }
    if (res.needLogin) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    var relayUrl = (res.href && /^https?:\/\//i.test(res.href)) ? res.href : url;
    if (res.challenge) {
      if (opts && opts.allowVisibleRelay && hasWebBridge()) {
        return await runVisibleCheckinRelay(st, relayUrl, before, { fromPageAct: true });
      }
      if (typeof ckClearSubmitGuard==='function') ckClearSubmitGuard(st); return { kind: 'verify', text: '需打开签到页自动过验证', action: 'verify', verifyUrl: relayUrl };
    }
    var chTag = fmtChTag(res);
    if (res.netErr && !res.netOk && !res.already && !res.netAlready) {
      if (/turnstile|captcha|安全验证|人机/i.test(String(res.netErr))) {
        if (opts && opts.allowVisibleRelay && hasWebBridge()) {
          return await runVisibleCheckinRelay(st, relayUrl, before, { fromPageAct: true });
        }
        if (typeof ckClearSubmitGuard==='function') ckClearSubmitGuard(st); return { kind: 'verify', text: '需打开签到页自动过验证', action: 'verify', verifyUrl: relayUrl };
      }
      return { kind: 'fail', text: '签到失败 · ' + String(res.netErr).slice(0, 28), action: 'openpage' };
    }
    var realPageTxt = fmtPageRealStatus(res);
    if (res.alreadyHint && !res.clicked) {
      var logEvP = await verifyReloginCheckinLog(st);
      if (logEvP && logEvP.found) {
        if (logEvP.amount != null && logEvP.amount > 0) recordCkIncome(st, logEvP.amount, 'page_log');
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '流水已核实今日已签到' + chTag };
      }
      return { kind: 'unconfirmed', text: realPageTxt ? ('页面提示：' + realPageTxt) : '页面文案提示已签但未核实到流水 · 签到未确认，请打开页面确认', action: 'openpage' };
    }
    if ((res.already || res.netAlready) && !res.clicked) {
      if (res.text === 'page-text') {
        return { kind: 'manual', text: realPageTxt ? ('页面提示：' + realPageTxt) : '未找到可点按钮 · 请打开页面确认', action: 'openpage' };
      }
      /* 按钮文案/额度为零等页面信号不落戳：流水核实才算已签 */
      var logPage = await ckConfirmAlreadyByLog(st, 'page_log');
      if (logPage) { logPage.text += chTag; return logPage; }
      return { kind: 'unconfirmed', text: realPageTxt ? ('页面提示：' + realPageTxt) : '页面文案提示已签但未核实到流水 · 签到未确认，请打开页面确认', action: 'openpage' };
    }
    if (res.clicked) {
      var v = await verifyBalanceCredited(st, before, { wait1: 280, wait2: 1000, wait3: 1800 });
      if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
      if (v.credited) {
        if (res.chPassed && st.ckApi && !st.ckApi.custom) { delete st.ckApi; if (st._parentSt) delete st._parentSt.ckApi; }
        else if (res.netReq && !res.chPassed) saveRecordedCkApi(st, res.netReq);
        recordCkIncome(st, v.delta, 'page');
        markCheckinDone(st); saveStations();
        return { kind: 'done', amtSrc: 'delta', chPassed: !!res.chPassed, chMs: res.chMs || 0,
          text: '签到成功 ' + fmtMoneyDelta(st, v.delta) + chTag };
      }
      if ((res.netAlready || res.already) && !res.netOk && !res.successHint) {
        if (res.netAlready && ckClaimedText(res.text)) {
          markCheckinDone(st); saveStations();
          return { kind: 'already', text: '今日已领（无新进账）' + chTag };
        }
        var logPage2 = await ckConfirmAlreadyByLog(st, 'page_log');
        if (logPage2) { logPage2.text += chTag; return logPage2; }
        return { kind: 'unconfirmed', text: '页面文案提示已签但未核实到流水 · 签到未确认，请打开页面确认', action: 'openpage' };
      }
      if (res.netOk || res.successHint) {
        if (res.chPassed && st.ckApi && !st.ckApi.custom) { delete st.ckApi; if (st._parentSt) delete st._parentSt.ckApi; }
        else if (res.netReq && !res.chPassed) saveRecordedCkApi(st, res.netReq);
        var pAmt = (res.netQuota != null && res.netQuota > 0) ? (res.netQuota / (st.quotaPerUnit || 500000))
          : ((res.netAmt != null && res.netAmt > 0) ? res.netAmt : null);
        if (!pAmt) {
          return { kind: 'unconfirmed', chPassed: !!res.chPassed, text: '已点击但未见进账或金额回执 · 签到未确认', action: 'openpage' };
        }
        recordCkIncome(st, pAmt, 'page');
        markCheckinDone(st); saveStations();
        return { kind: 'done', amtSrc: 'api', chPassed: !!res.chPassed, chMs: res.chMs || 0,
          text: ('签到成功 ' + fmtMoneyDelta(st, pAmt) + '（余额稍后同步）') + chTag };
      }
      var maybeTurnstile = !!(res.challenge || /turnstile|安全验证|captcha|人机验证/i.test(String(res.text || '') + ' ' + String(res.netErr || '')));
      if (hasWebBridge() && (maybeTurnstile || st.ckNeedVisible)) {
        if (opts && opts.allowVisibleRelay) {
          return await runVisibleCheckinRelay(st, relayUrl, before, { fromPageAct: true });
        }
        if (typeof ckClearSubmitGuard==='function') ckClearSubmitGuard(st); return { kind: 'verify', text: '需打开签到页过安全验证', action: 'verify', verifyUrl: relayUrl };
      }
      if (res.netHits === 0) {
        if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
        return { kind: 'fail', text: '未触发签到请求 · 可点详情页重新指定按钮', action: 'openpage' };
      }
      return { kind: 'fail', text: '已点击但未确认签到成功 · 请核对页面', action: 'openpage' };
    }
    if (st.ckFound && st.ckFound.kind === 'page' && st.ckFound.url === url) {
      st.ckFound = null;
      saveStations();
    }
    return { kind: 'manual', text: realPageTxt ? ('页面提示：' + realPageTxt) : '未找到签到入口 · 可在详情页设置签到页', action: 'openpage' };
  }

  /* 核验 AgentRouter / NewAPI 今日真实签到流水（type=4 且含 签到/check-in）
     P1 修复：先刷新会话并带 webAccessToken；分页查（消费多时签到行不在
     第一页）；查询窗口按站时钟偏移折算、逐行校验行时间属本站今日；
     币种与站显示币种不一致时只认已签不记金额（¥ 不按美元记）；
     同一行流水同日只记一次（防重复记账累加）。 */
  async function verifyReloginCheckinLog(st) {
    try {
      var org = siteOrigin(st);
      if (!org) return null;
      var fetcher = stationFetcher(st, { skipCheckinMark: true });
      if (typeof refreshNewApiSession === 'function') {
        try { await refreshNewApiSession(st, getCred(st) || {}, org, fetcher); } catch (eRef) {}
      }
      var cred = getCred(st) || {};
      var hd = {};
      var bearer = cred.webAccessToken || cred.webToken || cred.token || '';
      if (bearer) hd['Authorization'] = 'Bearer ' + bearer;
      var uid = cred.userId || cred.webUserId;
      if (uid) {
        hd['New-Api-User'] = String(uid);
        if (st.veloera) hd['Veloera-User'] = String(uid);
      }
      var offMs = (typeof stationClockOffsetMs === 'function') ? stationClockOffsetMs(st) : 0;
      var srvNow = new Date(Date.now() + offMs);
      var mid = new Date(srvNow.getFullYear(), srvNow.getMonth(), srvNow.getDate());
      var fromSec = Math.floor((mid.getTime() - offMs) / 1000);
      var queryFrom = fromSec - 12 * 3600;
      var toSec = Math.floor(Date.now() / 1000) + 300;
      var todayD = stationTodayStr(st);
      for (var page = 1; page <= 5; page++) {
        var url = org + '/api/log/self?p=' + page + '&page_size=50&type=0&start_timestamp=' + queryFrom + '&end_timestamp=' + toSec;
        var r = await fetcher(url, { headers: hd, timeoutMs: 8000 });
        if (!r || !r.ok || wafShielded(r)) return page === 1 ? null : { found: false };
        var j = parseJsonSafe(r.text || '');
        if (!j || j.success === false) return page === 1 ? null : { found: false };
        var items = (j.data && Array.isArray(j.data.items)) ? j.data.items : (Array.isArray(j.data) ? j.data : []);
        if (!items.length) return { found: false };
        var oldestSec = null;
        for (var i = 0; i < items.length; i++) {
          var row = items[i];
          if (!row) continue;
          var rowSec = Number(row.created_at != null ? row.created_at : (row.createdAt != null ? row.createdAt : (row.timestamp != null ? row.timestamp : row.time)));
          if (isFinite(rowSec) && rowSec > 1e11) rowSec = Math.floor(rowSec / 1000);
          if (isFinite(rowSec) && rowSec > 0 && (oldestSec == null || rowSec < oldestSec)) oldestSec = rowSec;
          if (Number(row.type) !== 4) continue;
          var content = String(row.content || '');
          if (!/签到|check[- ]?in/i.test(content)) continue;
          /* 失败/撤销/扣除类流水不算已签证据 */
          if (/失败|未成功|未发放|撤销|退回|扣除|过期|失效|fail|error|revoked|refund|expired|deduct/i.test(content)) continue;
          if (uid && row.user_id != null && String(row.user_id) !== String(uid)) continue;
          if (uid && row.userId != null && String(row.userId) !== String(uid)) continue;
          if (!isFinite(rowSec) || rowSec <= 0) continue;
          if (stationDayAt(st, rowSec * 1000) !== todayD) continue;
          var m = content.match(/([¥￥＄$])\s*([0-9]+(?:\.[0-9]+)?)/);
          var amt = null;
          if (m && isFinite(parseFloat(m[2]))) {
            var symCur = (m[1] === '¥' || m[1] === '￥') ? 'CNY' : 'USD';
            var dc = (typeof dispCur === 'function') ? dispCur(st) : { key: 'USD', rate: 1 };
            var dispKey = dc.displayKey || dc.key;
            if (symCur === dispKey) amt = parseFloat(m[2]) / (dc.rate > 0 ? dc.rate : 1);
            else if (symCur === 'CNY' && (st.voCurrency === 'CNY' || st.nativeCurrency === 'CNY')) amt = parseFloat(m[2]);
            /* 币种对不上：amt 保持 null，只认已签不记金额 */
          } else if (Number(row.quota) > 0 && (!dispCur || dispCur(st).key === 'USD')) {
            amt = Number(row.quota) / (st.quotaPerUnit || 500000);
          }
          /* 须有正向证据：金额/quota 为正，或成功/奖励类文案 */
          var hasPositive = (amt != null && amt > 0) || Number(row.quota) > 0 ||
            /成功|已签到|奖励|获得|发放|到账|credited|reward|bonus/i.test(content);
          if (!hasPositive) continue;
          var rowKey = todayD + '|' + (row.id != null ? String(row.id) : (rowSec + '|' + content.slice(0, 60)));
          if (st._ckLogSeenKey === rowKey) {
            return { found: true, amount: null, duplicate: true, content: content.slice(0, 120) };
          }
          st._ckLogSeenKey = rowKey;
          return { found: true, amount: amt, content: content.slice(0, 120) };
        }
        if (items.length < 50) return { found: false };
        if (oldestSec != null && oldestSec < queryFrom) return { found: false };
      }
      return { found: false };
    } catch (e) {
      return null;
    }
  }

  /* ---------- 单站自动签到调度 ---------- */
  async function autoCheckinInner(st, opts) {
    if (typeof isAcctBanned === 'function' && isAcctBanned(st)) {
      var brCk = typeof acctBanReasonOf === 'function' ? acctBanReasonOf(st) : '';
      return { kind: 'err', text: brCk ? ('账号已封禁 · ' + brCk) : '账号已被封禁' };
    }
    var force = !!(opts && opts.force);
    if (isCheckinDisabled(st)) {
      return { kind: 'skip', skipped: true, text: '已关签到 · 已跳过' };
    }
    if (checkinToday(st) && !force) {
      return { kind: 'already', skipped: true, text: '今日已签 · 已跳过' };
    }
    /* force 重签必须真重查：重登型先核流水，流水证实才算已签；
       其余家族走状态接口复核（claimed 落戳、未签才提交） */
    if (force && checkinToday(st) && isReloginCk(st)) {
      var logForceR = await ckConfirmAlreadyByLog(st, 'relogin_log');
      if (logForceR) return logForceR;
    }
    if (isReloginCk(st)) {
      if (hasWebLogin() && st.webLogin) {
        /* 冷却/退避检查：自动签到（silent）冷却期内不重登、不打健康站 */
        if (typeof reloginBlockedNow === 'function' && reloginBlockedNow(st, !ckBatch.silent)) {
          return { kind: 'manual', text: '需重登 · ' + ckReloginCooldownText(st), action: 'relogin' };
        }
        return await runWithReloginCkLock(async function () {
          var credPre = getCred(st) || {};
          if (hasSessionCred(credPre)) {
            try { await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true }); } catch (e) {}
          }
          var beforeA = readLiveBal(st);
          var hadSessA = hasSessionCred(getCred(st) || {});
          var credBackupA = hadSessA ? Object.assign({}, getCred(st) || {}) : null;
          if (hadSessA) {
            try { saveNativeAcctSession(st); } catch (eBkA) {}
            try { if (typeof saveNativeAcctLsSnapshot === 'function') saveNativeAcctLsSnapshot(st, credBackupA); } catch (eBkAL) {}
          }
          var lrA = null;
          await withOriginWebLock(siteOrigin(st), function () { return prepareCleanRelogin(st, { soft: hadSessA }); });
          if (st.reloginMode === 'password' && st.hasPw && hasWebLoginPw()) {
            lrA = await pwReloginStation(st, { preserveSession: hadSessA, preserveBackup: hadSessA });
          } else {
            lrA = await autoReloginStation(st, { cleanRelogin: true, preserveSession: hadSessA, preserveBackup: hadSessA });
          }
          /* 失败退避：不再 900ms 立即重试第二枪；回滚清 block 并落
             30 分钟退避戳，下轮自动签到冷却过后才再试 */
          var blockTextA = st.reloginBlockText || '';
          if (!lrA || !lrA.ok) await ckRollbackReloginSession(st, credBackupA, lrA);
          if (lrA && lrA.ok) {
            var vA = await verifyBalanceCredited(st, beforeA, { wait1: 300, wait2: 1100, wait3: 2000 });
            if (vA.credited) {
              recordCkIncome(st, vA.delta, 'relogin');
              st.ckWitnessDay = stationTodayStr(st);
              markCheckinDone(st); saveStations();
              return { kind: 'done', reloginOk: true, amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, vA.delta) };
            }
            // Cross-check today's server log (/api/log/self type=4) for authentic AgentRouter/NewAPI check-in receipt
            var logEv = await verifyReloginCheckinLog(st);
            if (logEv && logEv.found) {
              if (logEv.amount != null && logEv.amount > 0) recordCkIncome(st, logEv.amount, 'relogin_log');
              st.ckWitnessDay = stationTodayStr(st);
              markCheckinDone(st); saveStations();
              return {
                kind: logEv.amount != null ? 'done' : 'already',
                reloginOk: true,
                amtSrc: logEv.amount != null ? 'api' : 'confirmed',
                text: logEv.amount != null
                  ? ('流水已核实今日签到 ' + fmtMoneyDelta(st, logEv.amount))
                  : '流水已核实今日已签到'
              };
            }
            if (vA.rr === 'ok') {
              /* P1: 刷新 ok 但无进账/流水证据 -> unconfirmed，不落戳允许重试 */
              return { kind: 'unconfirmed', reloginOk: true, text: '已重登但未核实到进账/流水 · 签到未确认，可稍后重试', action: 'relogin' };
            }
            return { kind: 'fail', reloginOk: true, text: '已重登但未能核实余额与签到流水（可能被 WAF 拦截，请核对代理或稍后刷新）', action: 'relogin' };
          }
          if (lrA && lrA.human) {
            var why = blockTextA ? ('需重登 · ' + blockTextA) : '需重新登录签到';
            return { kind: 'manual', text: why, action: 'relogin' };
          }
          return { kind: 'fail', text: '重登校验未通过 · 请稍后重试', action: 'relogin' };
        });
      }
      return { kind: 'manual', text: '需重新登录签到', action: 'relogin' };
    }
    var cred = getCred(st) || {};
    var hasToken = !!((st.type === 'newapi' || stationFamily(st) === 'newapi') && cred.token && (cred.userId || cred.webUserId));
    var hasSession = hasSessionCred(cred);
    if (!hasToken && !hasSession && (cred.sessionAt || st.hasPw) && st.webLogin && hasWebLogin() &&
        !reloginBlockedNow(st, !ckBatch.silent)) {
      var rc0 = null;
      try { rc0 = await recoverStationLogin(st); } catch (e) {}
      if (rc0 && rc0.ok) {
        cred = getCred(st) || {};
        hasToken = !!((st.type === 'newapi' || stationFamily(st) === 'newapi') && cred.token && (cred.userId || cred.webUserId));
        hasSession = hasSessionCred(cred);
      }
    }
    if (!hasToken && !hasSession) {
      return { kind: 'nologin', text: '未登录', action: st.webLogin ? 'login' : null };
    }
    var liveFresh = !!(st.live && st.live.balance != null && st.live.updatedAt && (Date.now() - st.live.updatedAt < 20000));
    if (!liveFresh) {
      var preR = await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true });
      if (preR === 'needlogin') {
        if ((cred.sessionAt || st.hasPw) && st.webLogin && hasWebLogin() && !reloginBlockedNow(st, !ckBatch.silent)) {
          var rcPre = null;
          try { rcPre = await recoverStationLogin(st); } catch (e) {}
          if (rcPre && rcPre.ok) {
            preR = await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true });
          }
        }
        if (preR === 'needlogin') {
          return { kind: 'expired', text: '登录已失效', action: 'login' };
        }
      }
    }
    cred = getCred(st) || {};
    var before = readLiveBal(st);
    var hasUserCustomPage = hasCustomCheckinPage(st);
    var hasCustomCkApi = !!(st.ckApi && st.ckApi.url);
    var customPageFirst = !!(!isVisitCk(st) && (hasCustomCkApi || (hasWebAct() && (hasUserCustomPage || st.ckNeedVisible))));
    try {
      var ckRes;
      if (customPageFirst) {
        var triedFamilyApi = false;
        ckRes = st.ckApi ? await tryRecordedCkApi(st, cred, before, opts) : null;
        if (!ckRes && !hasUserCustomPage && !st.ckNeedVisible) {
          triedFamilyApi = true;
          ckRes = await tryFamilyApiCheckinOnly(st, cred, before, opts);
        }
        if (!ckRes) {
          var customCkUrl = st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st);
          if (st.ckNeedVisible && hasWebBridge()) {
            if (opts && opts.allowVisibleRelay) {
              ckRes = await runVisibleCheckinRelay(st, customCkUrl, before);
            } else if (!ckBatch.silent) {
              ckRes = { kind: 'verify', text: '需打开签到页自动过验证', action: 'verify', verifyUrl: customCkUrl };
            } else {
              ckRes = await ckPageAct(st, customCkUrl, before, opts);
            }
          } else {
            ckRes = await ckPageAct(st, customCkUrl, before, opts);
          }
        }
        if (ckRes && (ckRes.kind === 'manual' || ckRes.kind === 'fail') && !st.ckNeedVisible && !triedFamilyApi) {
          var apiFb = await tryFamilyApiCheckinOnly(st, cred, before, opts);
          if (apiFb && (apiFb.kind === 'done' || apiFb.kind === 'already' || apiFb.kind === 'expired')) ckRes = apiFb;
        }
        if (!ckRes) ckRes = { kind: 'manual', text: '需本人打开页面签到', action: 'openpage' };
      }
      else if (isVisitCk(st)) ckRes = await ckVisitGrant(st, before, opts);
      else if (st.adapterResolved === 'generic') ckRes = await ckGenericWeb(st, cred, before, opts);
      else if (st.adapterResolved === 'voapi') ckRes = await ckVoapi(st, cred, before, opts);
      else {
        var isSub2 = st.type === 'webview' || st.adapterResolved === 'sub2';
        ckRes = isSub2 ? await ckSub2(st, cred, before, opts) : await ckNewApi(st, cred, before, opts);
      }
      if (ckRes && ckRes.kind === 'expired' && (cred.sessionAt || st.hasPw) && st.webLogin &&
          hasWebLogin() && !reloginBlockedNow(st, !ckBatch.silent)) {
        var rc1 = null;
        try { rc1 = await recoverStationLogin(st); } catch (e) {}
        if (rc1 && rc1.ok) {
          if (checkinToday(st)) return { kind: 'already', text: '今日已签 · 已跳过' };
          try { await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true }); } catch (eB) {}
          if (checkinToday(st)) return { kind: 'already', text: '今日已签 · 已跳过' };
          var cred2 = getCred(st) || {};
          var before2 = readLiveBal(st);
          if (before2 == null) before2 = before;
          if (customPageFirst) {
            var retryApi = st.ckApi ? await tryRecordedCkApi(st, cred2, before2, opts) : null;
            var retryUrl = st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st);
            return retryApi || (await ckPageAct(st, retryUrl, before2, opts)) || ckRes;
          }
          if (isVisitCk(st)) return await ckVisitGrant(st, before2, opts);
          if (st.adapterResolved === 'generic') return await ckGenericWeb(st, cred2, before2, opts);
          if (st.adapterResolved === 'voapi') return await ckVoapi(st, cred2, before2, opts);
          var isSub2b = st.type === 'webview' || st.adapterResolved === 'sub2';
          if (isSub2b) return await ckSub2(st, cred2, before2, opts);
          return await ckNewApi(st, cred2, before2, opts);
        }
      }
      if (ckRes && ckRes.kind === 'unconfirmed' && hasWebAct() &&
          !/^页面提示：|^站点提示：|HTTP\s*5\d\d|人机盾|网络超时|请求超时/.test(String(ckRes.text || ''))) {
        var _peekTxt = await peekCheckinPageStatus(st);
        if (_peekTxt) {
          ckRes = Object.assign({}, ckRes, { text: '页面提示：' + _peekTxt, action: ckRes.action || 'openpage' });
        }
      }
      return ckRes;
    } catch (e) {
      return { kind: 'fail', text: '签到失败 · ' + ((e && e.message) || '接口异常') };
    }
  }


  /* 跨午夜护栏：动作跨日完成时落的新日戳不可信（奖励可能属昨日），
     戳退回起始日、结果报未确认，今日由状态复核定案，绝不假已签 */
  async function autoCheckin(st, opts) {
    var startDay = stationTodayStr(st);
    var r = await autoCheckinInner(st, opts);
    var nowDay = stationTodayStr(st);
    if (nowDay !== startDay && st && st.checkin === 'done' && st.checkinDay === nowDay) {
      st.checkinDay = startDay;
      if (st.ckWitnessDay === nowDay) st.ckWitnessDay = startDay;
      saveStations();
      if (r && (r.kind === 'done' || r.kind === 'already')) {
        return { kind: 'unconfirmed', text: '跨午夜完成，今日签到需重新核验', action: 'openpage' };
      }
    }
    return r;
  }

  /* ================= v3.9.0 实时签到状态检测（框内原地 Q 弹进度条 + 全站单一数据源联动） ================= */
  var ckStatBatch = { running: false, done: 0, total: 0, curLabel: '', lastAt: 0 };
  function pulseBarTrack(fillEl) {
    if (!fillEl || reduceMotion.matches || fxMode === 'simple') return;
    var track = fillEl.parentElement;
    if (!track) return;
    var now = Date.now();
    if (track._pulseAt && now - track._pulseAt < 380) return;
    track._pulseAt = now;
    if (track._pulseRaf) { cancelAnimationFrame(track._pulseRaf); track._pulseRaf = null; }
    clearTimeout(track._pulseT);
    track.classList.remove('bar-pulse');
    track._pulseRaf = requestAnimationFrame(function () {
      track._pulseRaf = null;
      track.classList.add('bar-pulse');
      track._pulseT = setTimeout(function () { track.classList.remove('bar-pulse'); }, 380);
    });
  }
  var _ckStatRaf = null;
  function scheduleCkStatInline() {
    if (_ckStatRaf) return;
    _ckStatRaf = requestAnimationFrame(function () {
      _ckStatRaf = null;
      syncCkStatInline();
    });
  }
  function syncCkStatInline() {
    var btn = document.getElementById('ckStatBtn');
    var btnTx = document.getElementById('ckStatBtnTx');
    var valW = document.getElementById('ckStatValWrap');
    var fill = document.getElementById('ckStatFill');
    var subR = document.getElementById('ckStatSubRow');
    var run = !!ckStatBatch.running;
    if (btn) btn.classList.toggle('spinning', run);
    if (btnTx) btnTx.textContent = run ? '停止' : '检测';
    var trig = aggregateCheckinTriggerMetrics();
    var ratio = run
      ? (ckStatBatch.total ? Math.max(0.08, Math.min(1, ckStatBatch.done / ckStatBatch.total)) : 0.08)
      : (trig.total === 0 ? 0 : (trig.tested ? Math.min(1, trig.ok / trig.total) : 0));
    if (valW) {
      valW.innerHTML = run
        ? ('<div class="doc-meta-v-row"><div class="doc-meta-v blue">' + Math.round(ratio * 100) + '%</div><span class="meta-den">' + ckStatBatch.done + '/' + ckStatBatch.total + '</span></div>')
        : (trig.total === 0
          ? ('<div class="doc-meta-v-row"><div class="doc-meta-v muted sm">已全关</div><span class="meta-den">0 可签</span></div>')
          : (trig.tested
            ? ('<div class="doc-meta-v-row"><div class="doc-meta-v ' + (trig.bad ? 'warn' : 'ok') + '">' + trig.ok + '</div><span class="meta-den">/ ' + trig.total + ' 可签</span></div>')
            : ('<div class="doc-meta-v-row"><div class="doc-meta-v muted sm">待检测</div><span class="meta-den">' + trig.total + ' 项</span></div>')));
    }
    if (fill) {
      fill.style.transform = 'scaleX(' + ratio.toFixed(3) + ')';
      fill.classList.toggle('active', run);
      fill.classList.toggle('done', !run && trig.total > 0 && trig.tested && !trig.bad && trig.ok > 0);
      pulseBarTrack(fill);
    }
    if (subR) {
      var infoS = run
        ? ('<span class="meta-chip">' + esc(ckStatBatch.curLabel || '检测能否签到…') + '</span>')
        : (trig.total === 0
          ? ('<span class="meta-chip">点右下角可重开</span>')
          : (trig.tested
            ? ('<span class="meta-chip"><i class="meta-dot ' + (trig.bad ? 'warn' : 'ok') + '"></i>' + (trig.bad ? ('异常 ' + trig.bad + ' 项') : '全部可签') + '</span>' +
               (ckStatBatch.lastAt ? ('<span class="meta-chip">' + fmtTime(ckStatBatch.lastAt) + '</span>') : ''))
            : ('<span class="meta-chip">点卡片检测触发</span>')));
      subR.innerHTML = metaSubRowHtml(infoS, 'openCkHub()', '查看各站签到触发明细');
    }
  }
  function stopCheckinStatusBatch() {
    if (!ckStatBatch.running) return;
    if (ckStatBatch.abort) ckStatBatch.abort.stop();
    cancelAllPendingWebActs();
    tipMsg('已停止签到状态检测');
  }
  async function checkAllCheckinStatus() {
    if (ckStatBatch.running) { stopCheckinStatusBatch(); return; }
    if (ckBatch.running || anyCkSingleRunning()) { tipMsg('签到进行中 · 稍等'); return; }
    var taskRows = buildBatchAcctRows().filter(function (r) { return !r.head && !isCheckinDisabled(r.st, r.acct) && !(typeof isAcctBanned === 'function' && isAcctBanned(r.st, r.acct)); });
    if (!taskRows.length) { tipMsg('暂无开启签到的站点'); return; }
    taskRows.sort(function (a, b) {
      var pa = (a.st.ckPage || a.st.ckBtnText || a.st.ckBtnSelector || hasCkSteps(a.st)) ? 1 : 0;
      var pb = (b.st.ckPage || b.st.ckBtnText || b.st.ckBtnSelector || hasCkSteps(b.st)) ? 1 : 0;
      return pa - pb;
    });
    var ctl = makeBatchAbort();
    ckStatBatch = { running: true, abort: ctl, done: 0, total: taskRows.length, curLabel: '极速并发检测能否签到…', lastAt: ckStatBatch.lastAt };
    syncCkStatInline();
    try {
      await runAcctTasksByStationPool(taskRows, 8, async function (tr) {
        if (ctl.stopped) return;
        var st = tr.st, acct = tr.acct;
        ckStatBatch.curLabel = '检测 ' + tr.fullName + '…';
        scheduleCkStatInline();
        var vst = makeAcctRunner(st, acct);
        try {
          var diag = await ctl.race(testCheckinTriggerOne(vst, null, true));
          if (diag === BATCH_ABORTED || ctl.stopped) return;
          vst.ckTriggerDiag = diag;
        } catch (e) {
          vst.ckTriggerDiag = { ok: false, kind: 'fail', mode: 'api', text: '无法触发 · 检测异常', at: Date.now() };
        }
        commitAcctRunner(vst);
        ckStatBatch.done++;
        scheduleCkStatInline();
      });
      if (!ctl.stopped) ckStatBatch.lastAt = Date.now();
      flushSaveStations();
    } finally {
      ckStatBatch.running = false;
      ckStatBatch.abort = null;
      flushQueuedShortcut();
    }
    syncCkTriggerViews(null);
    if (ctl.stopped) return;
    var trig = aggregateCheckinTriggerMetrics();
    if (!trig.bad) {
      tipMsg('检测完成 · 全部 ' + trig.ok + ' 项可正常签到');
    } else {
      var names = trig.badNames.slice(0, 2).join('、');
      tipMsg('检测完成 · ' + trig.ok + '/' + trig.total + ' 可签 · ' + names + (trig.bad > 2 ? ' 等异常' : ' 异常'));
    }
  }

  /* ---------- 批量编排 + 结果清单 ---------- */
  function ckActionLabel(action) {
    return action === 'verify' ? '去验证' : action === 'login' ? '去登录' : action === 'relogin' ? '重新登录' : '打开签到页';
  }
/* ================= v3.2 批量列表：一次性建行 + 原地更新（核查表第 5 条） =================
   三个批量浮层（签到/连通/取钥）的行 DOM 只在集合签名变化时重建，
   推进过程只改既有行的状态槽（.ck-right）与行类名——零整表重写、
   零行挂载动画，推进再快也不闪。行为口径（文案/计数/进度条）与旧
   整表重渲版逐字一致。 */
function ckRowShell(nameText) {
  return '<div class="ck-name">' + esc(nameText) + '</div><span class="ck-right"></span>';
}
function ckSetRight(row, html) {
  var slot = row.querySelector('.ck-right');
  if (!slot) return;
  if (slot._ckHtml === html) return;
  var hadPrev = slot._ckHtml !== undefined ? !!slot._ckHtml : !!slot.innerHTML;
  slot._ckHtml = html;
  slot.innerHTML = html;
  if (hadPrev && html.indexOf('mini-spin') < 0) {
    var stEl = slot.querySelector('.ck-st');
    if (stEl) stampEl(stEl);
  }
}


  /* v3.9.17 跨站安全并发池：不同站点最多 limit 路并发提速 2~3 倍，同站多账号严格串行防 Cookie 互踩 */
  async function runAcctTasksByStationPool(taskRows, limit, fn) {
    var groups = [], bySt = {};
    taskRows.forEach(function (tr) {
      var sid = siteOrigin(tr.st) || tr.st.id;
      if (!bySt[sid]) { bySt[sid] = []; groups.push(bySt[sid]); }
      bySt[sid].push(tr);
    });
    var next = 0;
    async function worker() {
      while (next < groups.length) {
        var grp = groups[next++];
        for (var j = 0; j < grp.length; j++) {
          try { await fn(grp[j]); } catch (ePool) { /* 单站异常不拖死整批 */ }
        }
      }
    }
    var ws = [];
    for (var k = 0; k < Math.min(limit, groups.length); k++) ws.push(worker());
    await Promise.all(ws);
  }
function buildBatchAcctRows() {
  var rows = [];
  stations.forEach(function (st) {
    var accts = ensureAccounts(st);
    if (accts.length <= 1) {
      var a0 = accts[0];
      rows.push({ key: acctKeyOf(st, a0), st: st, acct: a0, label: st.name, fullName: st.name, sub: false });
    } else {
      rows.push({ head: true, key: 'h_' + st.id, st: st, label: st.name + ' · ' + accts.length + ' 账号' });
      accts.forEach(function (a) {
        rows.push({ key: acctKeyOf(st, a), st: st, acct: a, label: a.label || '主号', fullName: st.name + '·' + (a.label || '主号'), sub: true });
      });
    }
  });
  return rows;
}
function renderCkList() {
  var el = document.getElementById('ckList');
  if (!el) return;
  var rows = buildBatchAcctRows().filter(function (r) { return !isCheckinDisabled(r.st, r.head ? null : r.acct); });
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
    var e = ckBatch.per[r.key];
    var right;
    if (!e) {
      right = '<span class="ck-st">等待中</span>';
    } else if (e.phase === 'doing') {
      right = '<span class="ck-st warn"><i class="mini-spin"></i>签到核验中…</span>';
    } else {
      var cls = e.kind === 'done' ? 'ok' : (e.kind === 'fail' ? 'err' : (e.kind === 'already' || e.kind === 'skip' ? '' : 'warn'));
      right = '<span class="ck-st' + (cls ? ' ' + cls : '') + '" title="' + esc(e.text) + '">' + esc(e.text) + '</span>';
      var canMarkDone = !ckBatch.running && e.kind !== 'done' && e.kind !== 'already' && e.kind !== 'skip';
      if (e.action || canMarkDone) {
        right += '<span class="ck-acts">';
        if (e.action) {
          right += '<button type="button" class="ck-act" onclick="ckRowAction(\'' + escJs(r.st.id) + '\',\'' + escJs(r.acct.id) + '\')">' +
            ckActionLabel(e.action) + '</button>';
        }
        if (canMarkDone) {
          right += '<button type="button" class="ck-act ok" onclick="ckRowMarkDone(\'' + escJs(r.st.id) + '\',\'' + escJs(r.acct.id) + '\')">设为已签</button>';
        }
        right += '</span>';
      }
    }
    ckSetRight(row, right);
  });
  var sub = document.getElementById('ckSub');
  var totalN = taskRows.length;
  var doneN = taskRows.filter(function (r) { var e = ckBatch.per[r.key]; return e && e.phase === 'done'; }).length;
  var modeLabel = ckBatch.mode === 'all' ? '全部重新签到' : '跳过已签到';
  if (sub) {
    sub.textContent = ckBatch.running
      ? (modeLabel + ' · 已完成 ' + doneN + ' / ' + totalN)
      : (modeLabel + ' · 余额进账与回执双核验');
  }
  var doingR = taskRows.filter(function (r) { return ckBatch.per[r.key] && ckBatch.per[r.key].phase === 'doing'; })[0];
  var ratio = totalN ? (doneN / totalN) : 0;
  var pctVal = Math.round(ratio * 100);
  var pf = document.getElementById('ckProgFill');
  var pp = document.getElementById('ckProgPct');
  var pl = document.getElementById('ckProgLabel');
  if (pp) pp.textContent = pctVal + '%';
  if (pl) pl.textContent = ckBatch.running
    ? (doingR ? ('正在签到：' + doingR.fullName + '（' + doneN + '/' + totalN + '）') : ('已完成 ' + doneN + ' / ' + totalN))
    : ('全部完成 · 共 ' + totalN + ' 项');
  if (pf) {
    var _ckTf = 'scaleX(' + (ckBatch.running ? Math.max(0.06, ratio) : ratio) + ')';
    var _ckChg = pf.style.transform !== _ckTf;
    if (_ckChg) pf.style.transform = _ckTf;
    pf.classList.toggle('active', !!ckBatch.running);
    pf.classList.toggle('done', !ckBatch.running && ratio >= 1);
    if (_ckChg) pulseBarTrack(pf);
  }
  var foot = document.getElementById('ckFoot');
  var stopB = document.getElementById('ckFootStopBtn');
  var reB = document.getElementById('ckFootReBtn');
  if (stopB) stopB.style.display = ckBatch.running ? '' : 'none';
  if (reB) reB.style.display = ckBatch.running ? 'none' : '';
  if (foot) foot.classList.add('show');
}
var _ckUiRaf = null;
function syncCkUi() {
  if (_ckUiRaf) return;
  _ckUiRaf = requestAnimationFrame(function () {
    _ckUiRaf = null;
    refreshUiSync();
    renderCkList();
  });
}

  function openCkOverlay() {
    layerPush('ck');
    renderCkList();
    var ov = document.getElementById('ckOverlay');
    ov.classList.add('open');
    staggerModalRows(ov, '.ck-row');
  }
  function closeCkOverlay() {
    document.getElementById('ckOverlay').classList.remove('open');
    layerPop('ck');
  }
  function openCkModeSheet() {
    if (ckBatch.running) { openCkOverlay(); return; }
    /* v4.1.6: 允许刷新与一键签到并发执行 */
    if (connBatch.running) { tipMsg('正在批量检测连通 · 稍等再签到'); return; }
    if (keyBatch.running) { tipMsg('正在获取密钥 · 稍等再签到'); return; }
    if (ckStatBatch.running) { tipMsg('正在核验签到状态 · 稍等再签到'); return; }
    if (modelsBatch.running) { tipMsg('正在拉取模型 · 稍等再签到'); return; }
    if (reloginBatch.running) { tipMsg('正在重登恢复 · 稍等再签到'); return; }
    var taskRows = buildBatchAcctRows().filter(function (r) { return !r.head && !isCheckinDisabled(r.st, r.acct) && !(typeof isAcctBanned === 'function' && isAcctBanned(r.st, r.acct)); });
    if (!taskRows.length) { tipMsg('暂无开启签到的站点'); return; }
    var doneCnt = 0;
    taskRows.forEach(function (r) { if (acctCheckinToday(r.st, r.acct)) doneCnt++; });
    var todoCnt = Math.max(0, taskRows.length - doneCnt);
    var descEl = document.getElementById('ckModeDesc');
    if (descEl) {
      descEl.textContent = '已签 ' + doneCnt + ' / ' + taskRows.length + ' · 余额进账与回执双核验';
    }
    var skipBtn = document.getElementById('ckModeSkipBtn');
    if (skipBtn) {
      skipBtn.textContent = todoCnt ? ('跳过已签到（签其余 ' + todoCnt + ' 项）') : '跳过已签到（今日已全签）';
    }
    var allBtn = document.getElementById('ckModeAllBtn');
    if (allBtn) {
      allBtn.textContent = '全部重新签到（共 ' + taskRows.length + ' 项）';
    }
    openSheet2('ckMode');
  }
  function closeCkModeSheet() { closeSheet2('ckMode'); }
  function startCheckinAll(mode) {
    closeCkModeSheet();
    checkinAll(false, mode === 'all' ? 'all' : 'skip');
  }
  function stopCheckinAll() {
    if (!ckBatch.running) return;
    ckBatch.stop = true;
    if (typeof bumpCkAbort === 'function') bumpCkAbort();
    if (ckBatch.abort) ckBatch.abort.stop();
    cancelNativeActiveOps({ webAct: true, http: true, closeWeb: true, force: true });
    cancelNativeWebLogin(activeWebLoginCb);
    buildBatchAcctRows().forEach(function (r) {
      if (r.head) return;
      var e = ckBatch.per[r.key];
      if (!e || e.phase === 'doing') {
        ckBatch.per[r.key] = { phase: 'done', kind: 'skip', text: '已停止' };
      }
    });
    syncCkUi();
    tipMsg('已停止签到');
  }
  function ckRowMarkDone(id, acctId) {
    if (ckBatch.running) { tipMsg('请等当前批量签到完成或先点停止'); return; }
    var st = byId(id);
    if (!st || isCheckinDisabled(st)) return;
    var acct = acctId ? acctById(st, acctId) : activeAcctOf(st);
    var rk = acctKeyOf(st, acct);
    var vst = makeAcctRunner(st, acct);
    vst.ckWitnessDay = stationTodayStr(vst);
    markCheckinDone(vst);
    commitAcctRunner(vst, { saveNow: true });
    ckBatch.per[rk] = { phase: 'done', kind: 'done', text: '今日已签到' };
    renderCkList();
    if (typeof renderAll === 'function') renderAll(null);
    tipMsg('✓ ' + acctDisplayName(st, acct) + ' · 已设为今日已签', 0, 'ok');
  }
  async function ckRowAction(id, acctId) {
    if (ckBatch.running) { tipMsg('请等当前批量签到完成或先点停止'); return; }
    var st = byId(id);
    if (!st) return;
    var acct = acctId ? acctById(st, acctId) : activeAcctOf(st);
    var rk = acctKeyOf(st, acct);
    var e = ckBatch.per[rk] || ckBatch.per[id];
    if (!e || !e.action) { closeCkOverlay(); return; }
    if (e.action === 'verify') {
      var vstV = makeAcctRunner(st, acct);
      var vUrl = e.verifyUrl || ((!st.ckPage && st.ckFound && st.ckFound.kind === 'page' && st.ckFound.url) ? st.ckFound.url : sub2CkPageUrl(st));
      var beforeV = readLiveBal(vstV);
      if (beforeV == null) {
        try { await refreshStation(vstV, { fast: true, skipCheckinMark: true, forceBalance: true }); } catch (e0) {}
        beforeV = readLiveBal(vstV);
      }
      if (ckSingles[rk] || ckActiveAccts[rk]) { tipMsg('当前账号正在签到中 · 稍等'); return; }
      ckActiveAccts[rk] = true;
      ckBatch.per[rk] = { phase: 'doing' };
      renderCkList();
      var vr;
      try { vr = await runVisibleCheckinRelay(vstV, vUrl, beforeV); }
      catch (eVr) { vr = { kind: 'fail', text: '签到异常' }; }
      finally { delete ckActiveAccts[rk]; }
      commitAcctRunner(vstV);
      ckBatch.per[rk] = { phase: 'done', kind: vr.kind, text: vr.text, action: vr.action || null, verifyUrl: vr.verifyUrl || vUrl };
      syncStationBgUi(id);
      renderCkList();
      tipMsg(acctDisplayName(st, acct) + ' · ' + vr.text, 0, (vr.kind === 'done' || vr.kind === 'already') ? 'ok' : ((vr.kind === 'fail' || vr.kind === 'expired') ? 'err' : 'warn'));
      return;
    }
    closeCkOverlay();
    if (acct && acct.id !== st.activeAcctId) switchStationAccount(st.id, acct.id);
    if (e.action === 'login') { doLogin(id); return; }
    if (e.action === 'relogin') { doCheckin(id); return; }
    var vstM = makeAcctRunner(st, acct), beforeManual = readLiveBal(vstM);
    var url = (!st.ckPage && st.ckFound && st.ckFound.kind === 'page' && st.ckFound.url) ? st.ckFound.url : sub2CkPageUrl(st);
    withOriginWebLock(siteOrigin(vstM), async function () {
      switchNativeAcctSession(vstM); await syncAcctWebStorage(vstM, getCred(vstM) || {}, { skipLock: true });
      return await openWebNative(url, 'browse', acctDisplayName(st, acct) + ' · 签到', null, rk);
    }).then(async function (res) {
      if (!byId(id)) return;
      if (saveTaughtCkPage(st, res)) { tipMsg(describeTaughtCk(st, res) + ' · 已保存', 3200); syncStationBgUi(id); return; }
      var r2 = await refreshStation(vstM, { fast: true, skipCheckinMark: true, forceBalance: true });
      reportCheckinResult(vstM, beforeManual, r2, '已打开签到页', '未检测到余额进账 · 如刚签到请稍后刷新核验');
      commitAcctRunner(vstM, { saveNow: true }); syncStationBgUi(id);
    });
  }
  async function checkinAll(silent, mode) {
    mode = (mode === 'all') ? 'all' : 'skip';
    if (ckBatch.running) { if (!silent) stopCheckinAll(); return; }
    if (connBatch.running) { if (!silent) tipMsg('正在批量检测连通 · 稍等再签到'); return; }
    if (keyBatch.running) { if (!silent) tipMsg('正在获取密钥 · 稍等再签到'); return; }
    if (ckStatBatch.running) { if (!silent) tipMsg('正在核验签到状态 · 稍等再签到'); return; }
    if (modelsBatch.running) { if (!silent) tipMsg('正在拉取模型 · 稍等再签到'); return; }
    if (reloginBatch.running) { if (!silent) tipMsg('正在重登恢复 · 稍等再签到'); return; }
    var ctl = makeBatchAbort();
    var batchDay = todayStr();
    ckBatch = { running: true, stop: false, abort: ctl, silent: !!silent, mode: mode, per: {} };
    taskKeepAliveAcquire('镜站 · 批量签到运行中');
    if (!silent) openCkOverlay();
    syncCkUi();
    var okN = 0, alreadyN = 0, skipN = 0, failN = 0;
    var verifyQueue = [];
    var taskRows = buildBatchAcctRows().filter(function (r) { return !r.head && !isCheckinDisabled(r.st, r.acct) && !(typeof isAcctBanned === 'function' && isAcctBanned(r.st, r.acct)); });
    if (!taskRows.length) {
      ckBatch.running = false; ckBatch.abort = null; syncCkUi();
      taskKeepAliveRelease();
      if (!silent) { closeCkOverlay(); tipMsg('暂无开启签到的站点'); }
      return;
    }
    try {
      await runAcctTasksByStationPool(taskRows, 8, async function (tr) {
        var st = tr.st, acct = tr.acct, rk = tr.key;
        if (ckBatch.stop || ctl.stopped) {
          ckBatch.per[rk] = { phase: 'done', kind: 'skip', text: '已停止' };
          renderCkList();
          return;
        }
        if (mode === 'skip' && acctCheckinToday(st, acct)) {
          ckBatch.per[rk] = { phase: 'done', kind: 'already', skipped: true, text: '今日已签 · 已跳过' };
              alreadyN++; skipN++;
          syncCkUi();
          return;
        }
        if (ckSingles[rk]) {
          ckBatch.per[rk] = { phase: 'done', kind: 'skip', text: '单站签到进行中 · 已避让' };
          skipN++;
          syncCkUi();
          return;
        }
        ckActiveAccts[rk] = true;
        if (acct) acct._refGen = (Number(acct._refGen) || 0) + 1;
        ckBatch.per[rk] = { phase: 'doing' };
          renderCkList();
        var vst = makeAcctRunner(st, acct);
        var r;
        try {
          try { r = await ctl.race(autoCheckin(vst, { force: mode === 'all' })); }
          catch (e) { r = { kind: 'fail', text: '签到异常' }; }
          if (ckBatchRetryable(r, vst) && !ckBatch.stop && !ctl.stopped) {
            var waited = await ctl.race(sleepMs(900));
            if (waited !== BATCH_ABORTED && !ckBatch.stop && !ctl.stopped) {
              try { r = await ctl.race(autoCheckin(vst, { force: mode === 'all' })); }
              catch (e2) { r = { kind: 'fail', text: '签到异常' }; }
            }
          }
        } finally {
          delete ckActiveAccts[rk];
        }
        if (r === BATCH_ABORTED || ckBatch.stop || ctl.stopped) {
          ckBatch.per[rk] = { phase: 'done', kind: 'skip', text: '已停止' };
              renderCkList();
          return;
        }
        commitAcctRunner(vst);
        ckBatch.per[rk] = { phase: 'done', kind: r.kind, text: r.text, action: r.action || null, verifyUrl: r.verifyUrl || null, amtSrc: r.amtSrc || null };
          if (r.kind === 'done') okN++;
        else if (r.kind === 'already') alreadyN++;
        else {
          failN++;
          if (r.kind === 'verify' && !silent && hasWebBridge()) {
            verifyQueue.push({ st: st, acct: acct, rk: rk, url: r.verifyUrl || sub2CkPageUrl(st), before: readLiveBal(vst) });
          }
        }
        syncCkUi();
      });
      for (var vi = 0; vi < verifyQueue.length; vi++) {
        if (ckBatch.stop || ctl.stopped) break;
        var vq = verifyQueue[vi];
        if (!byId(vq.st.id)) continue;
        ckBatch.per[vq.rk] = { phase: 'doing' };
        renderCkList();
        var vstV = makeAcctRunner(vq.st, vq.acct);
        ckActiveAccts[vq.rk] = true;
        var vr;
        try { vr = await ctl.race(runVisibleCheckinRelay(vstV, vq.url, vq.before)); }
        catch (eVq) { vr = { kind: 'fail', text: '签到异常' }; }
        finally { delete ckActiveAccts[vq.rk]; }
        if (vr === BATCH_ABORTED || ckBatch.stop || ctl.stopped) {
          ckBatch.per[vq.rk] = { phase: 'done', kind: 'skip', text: '已停止' };
          renderCkList();
          break;
        }
        commitAcctRunner(vstV);
        ckBatch.per[vq.rk] = { phase: 'done', kind: vr.kind, text: vr.text, action: vr.action || null, verifyUrl: vr.verifyUrl || vq.url, amtSrc: vr.amtSrc || null };
        if (vr.kind === 'done') { okN++; failN = Math.max(0, failN - 1); }
        else if (vr.kind === 'already') { alreadyN++; failN = Math.max(0, failN - 1); }
        syncCkUi();
      }
    } finally {
      ckBatch.running = false;
      ckBatch.abort = null;
      syncCkUi();
      taskKeepAliveRelease();
      flushQueuedShortcut();
    }
    if (ckBatch.stop || ctl.stopped) return;
    if (!ckBatch.stop) {
      var allSettled = taskRows.every(function (tr2) {
        var e2 = ckBatch.per[tr2.key];
        return e2 && e2.phase === 'done' && (e2.kind === 'done' || e2.kind === 'already' || e2.kind === 'skip');
      });
      writeDailyCk(silent ? 'auto' : 'manual', silent ? dailySummaryText() : '', { day: batchDay, complete: allSettled });
    }
    if (silent) return;
    var parts = [];
    var freshAlready = Math.max(0, alreadyN - skipN);
    if (okN) parts.push('到账成功 ' + okN + ' 个');
    if (skipN) parts.push('跳过已签 ' + skipN + ' 个');
    if (freshAlready) parts.push('无新进账 ' + freshAlready + ' 个');
    if (failN) parts.push('未进账 ' + failN + ' 个');
    if (okN > 0 && window.YouthMotion && typeof window.YouthMotion.burstConfetti === 'function') {
      window.YouthMotion.burstConfetti(34);
    }
    tipMsg(parts.length
      ? ('签到完成 · ' + parts.join(' · '))
      : '签到完成 · 结果看清单', 0, failN ? 'warn' : 'ok');
  }

