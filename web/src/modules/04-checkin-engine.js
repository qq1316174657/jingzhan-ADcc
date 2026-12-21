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
        if (pr.already) markCheckinDone(st);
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
              if (!triggerOnly) { if (!vr.canCheckIn) markCheckinDone(st); else markCheckinWired(st); }
              return { ok: true, kind: 'ok', mode: 'api', text: '可正常签到 · 接口直连', at: Date.now() };
            }
          }
        } else {
          var g = await auth.fetcher(siteOrigin(st) + '/api/user/checkin', { headers: auth.headers, timeoutMs: 6500 });
          if (useSession && !wafShielded(g) && (g.status === 401 || g.status === 403)) {
            return { ok: false, kind: 'expired', mode: 'api', text: '无法触发 · 登录已失效', at: Date.now() };
          }
          var gj = parseJsonSafe(g && g.text);
          if (g && g.ok && gj && gj.success !== false && gj.data && gj.data.enabled !== false) {
            var stO = gj.data.stats || {};
            var cl = (stO.checked_in_today === true || gj.data.checked_in_today === true);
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
    }
    var advBadge = document.getElementById('ckCfgAdvBadge');
    if (advBadge) advBadge.textContent = advN ? ('已配置 ' + advN + ' 项') : '路径 · 按钮 · 锚点 · 接口 · 模式';
    var rstRow = document.getElementById('ckCfgResetRow');
    if (rstRow) {
      var hasCustom = !!(st && (st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st) || normalizeCkAnchor(st.ckBtnAnchor) || (st.ckApi && st.ckApi.url) || st.reloginCk || st.visitCk !== undefined || st.ckNeedVisible));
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
    var enCbT = document.getElementById('ckCfgEnabled');
    var ovDisabled = enCbT ? !enCbT.checked : isCheckinDisabled(st);
    var savedApiU = (st.ckApi && st.ckApi.url) || '';
    var overrideCfg = (ovUrl || ovSel || ovTxt || ovSteps.length || rawStepsT !== ckCfgStepsOrigStr || rawKwT !== savedKw || ovAnchor || ovApi !== savedApiU || ovRelogin !== isReloginCk(st) || ovVisitCk !== isVisitCk(st) || ovVisible !== !!st.ckNeedVisible || ovDisabled !== isCheckinDisabled(st))
      ? { url: ovUrl || '', sel: ovSel, text: ovTxt, steps: ovSteps, anchor: ovAnchor, api: ovApi, relogin: ovRelogin, visitCk: ovVisitCk, visible: ovVisible, disabled: ovDisabled } : null;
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
    delete st.ckPage; delete st.ckBtnText; delete st.ckBtnSelector; delete st.ckSteps; delete st.ckBtnAnchor; delete st.ckApi; delete st.ckTriggerDiag; delete st.ckNeedVisible; if (st.id !== 'agentrouter') delete st.reloginCk; delete st.visitCk;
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
      var before = readBalWithBaseline(vstC);
      if (isVisitCk(vstC)) {
        tipMsg('正在完成首登/首访签到并核验余额…');
        var fRes = await ckVisitGrant(vstC, before);
        if (byId(id)) commitAcctRunner(vstC);
        syncStationBgUi(id);
        tipMsg((fRes && fRes.text ? fRes.text : '首访签到完成') + ' · ' + acctDisplayName(st, actA));
        return;
      }
      if (isReloginCk(vstC)) {
        if (hasWebLogin()) {
          tipMsg('正在自动退出并重登 GitHub 签到…');
          var ar = await autoCheckin(vstC);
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
              vstC.ckWitnessDay = stationTodayStr(vstC);
              markCheckinDone(vstC);
              if (byId(id)) commitAcctRunner(vstC, { saveNow: true });
              runPostLoginChain(vstC);
              syncStationBgUi(id);
              tipMsg(before == null && afterM != null ? ('已重登签到（当前余额 ' + fmtMoney(vstC, afterM) + '）') : '已重登（今日已领或余额稍后同步）', 0, 'ok');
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
        if (actT) { clearTimeout(actT); actT = null; }
        delete actCallbacks[id];
        resolve(r || {});
      };
      actCallbacks[id] = finish;
      actT = setTimeout(function () { finish({ timeout: true }); }, 70000);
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
        if (cpT) { clearTimeout(cpT); cpT = null; }
        delete copyCallbacks[id];
        resolve(r || {});
      };
      copyCallbacks[id] = finish;
      cpT = setTimeout(function () { finish({ timeout: true }); }, 60000);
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
        if (wlT) { clearTimeout(wlT); wlT = null; }
        wlT = setTimeout(function () { finish({ stage: 'human', reason: 'timeout' }); }, ms);
      };
      var finish = function (r) {
        if (done) return;
        done = true;
        if (wlT) { clearTimeout(wlT); wlT = null; }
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
        if (lsT) { clearTimeout(lsT); lsT = null; }
        delete lsCallbacks[id];
        resolve(r || null);
      };
      lsCallbacks[id] = finish;
      lsT = setTimeout(function () { finish(null); }, 30000);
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
        if (pwT) { clearTimeout(pwT); pwT = null; }
        if (activeWebLoginCb === id) activeWebLoginCb = null;
        delete loginCallbacks[id];
        resolve(r || {});
      };
      loginCallbacks[id] = finish;
      pwT = setTimeout(function () { finish({ stage: 'human', reason: 'timeout' }); }, 40000);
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
      else if (sres.enabled !== false) markCheckinWired(st);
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
  function parseCkStatusData(d) {
    var claimed = false, evidenced = false, enabled = null;
    function scan(o) {
      if (!o || typeof o !== 'object') return;
      var keys = ['claimed_today', 'checked_in_today', 'checkedInToday',
        'signed_today', 'today_signed', 'has_checked_in', 'checked_in', 'claimed'];
      for (var i = 0; i < keys.length; i++) {
        if (keys[i] in o) { evidenced = true; if (o[keys[i]] === true) claimed = true; }
      }
      if ('enabled' in o) { evidenced = true; enabled = o.enabled !== false; }
      if ('can_check_in' in o) {
        evidenced = true;
        if (o.can_check_in === true && enabled === null) enabled = true;
      }
      var s = o.status || o.state;
      if (typeof s === 'string') {
        var sl = s.toLowerCase();
        if (['signed', 'done', 'claimed', 'checked_in', 'checked-in', 'already', 'completed'].indexOf(sl) >= 0) {
          evidenced = true; claimed = true;
        } else if (['unsigned', 'pending', 'not_signed', 'todo', 'available', 'open'].indexOf(sl) >= 0) {
          evidenced = true;
        }
      }
      if (o.checkin && typeof o.checkin === 'object') scan(o.checkin);
    }
    scan(d);
    return { evidenced: evidenced, claimed: claimed,
             enabled: enabled === null ? true : enabled };
  }
  async function sub2CkStatusA(st, cred) {
    var path = '/api/v1/user/checkin';
    var res = await stationFetcher(st)(originOf(st.apiHost || st.siteUrl || '') + path,
      { headers: sub2CkHeaders(cred), timeoutMs: 6500 });
    if (res.status === 404) return { absent: true };
    if (wafShielded(res)) return { error: 'GET ' + path + ' · 人机盾拦截' };
    if (res.status === 401 || res.status === 403) return { needLogin: true, info: ckHttpInfo('GET ' + path, res) };
    if (!res.ok) return { error: ckHttpInfo('GET ' + path, res) };
    var d = unwrapData(parseJsonSafe(res.text));
    if (!d || typeof d !== 'object') return { error: 'GET ' + path + ' · 返回异常' };
    var p = parseCkStatusData(d);
    if (!p.evidenced) return { unknown: true };
    return { enabled: p.enabled, claimed: p.claimed, amount: numOrNull(d.amount) };
  }
  async function sub2CkClaimA(st, cred) {
    var path = '/api/v1/user/checkin';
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
    if (res.ok) {
      var j = parseJsonSafe(res.text);
      var d = (j && j.data && typeof j.data === 'object') ? j.data : (j || {});
      var amt = numOrNull(d.amount != null ? d.amount
        : (d.bonus != null ? d.bonus : d.reward));
      return { ok: true, amount: amt };
    }
    if (wafShielded(res)) return { error: 'POST ' + path + ' · 人机盾拦截' };
    if (res.status === 401 || res.status === 403) return { needLogin: true, info: ckHttpInfo('POST ' + path, res) };
    if (res.status === 409 || /CLAIMED/i.test(res.text || '')) return { already: true };
    return { error: ckHttpInfo('POST ' + path, res) };
  }
  async function sub2CkStatusB(st, cred) {
    var path = '/api/checkin/status';
    var res = await stationFetcher(st)(siteOrigin(st) + path, { headers: sub2CkHeaders(cred), timeoutMs: 6500 });
    if (res.status === 404) return { absent: true };
    if (wafShielded(res)) return { error: 'GET ' + path + ' · 人机盾拦截' };
    if (res.status === 401 || res.status === 403) return { needLogin: true, info: ckHttpInfo('GET ' + path, res) };
    if (!res.ok) return { error: ckHttpInfo('GET ' + path, res) };
    var j = parseJsonSafe(res.text);
    var d = (j && j.data && typeof j.data === 'object') ? j.data : null;
    if (!d) return { error: 'GET ' + path + ' · 返回异常' };
    var p = parseCkStatusData(d);
    if (!p.evidenced) return { unknown: true };
    return { enabled: p.enabled, claimed: p.claimed, amount: numOrNull(d.amount) };
  }
  /* F3（Q6）：「已签」正文识别——B 式领取对齐 A 式：A 式除 409
     外还认正文 CLAIMED；B 式此前只认 409，站方用 200 业务码＋
     文案（already/已签到类）表达已领时会误报失败。命中已签语义
     的正文一律判 already（误报方向是失败提示、非重复入账，但
     识别强度应与 A 式一致） */
  function ckClaimedText(t) {
    t = String(t || '');
    return /CLAIMED/i.test(t) || /already/i.test(t) ||
      t.indexOf('已签') >= 0 || t.indexOf('已领取') >= 0 ||
      t.indexOf('重复签到') >= 0;
  }
  async function sub2CkClaimB(st, cred) {
    var path = '/api/checkin';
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
    if (res.ok && j && (j.code === 0 || j.code == null)) {
      var d = (j.data && typeof j.data === 'object') ? j.data : {};
      return { ok: true, amount: numOrNull(d.amount != null ? d.amount
        : (d.bonus != null ? d.bonus : d.reward)) };
    }
    if (wafShielded(res)) return { error: 'POST ' + path + ' · 人机盾拦截' };
    if (res.status === 401 || res.status === 403) return { needLogin: true, info: ckHttpInfo('POST ' + path, res) };
    if (res.status === 409 || ckClaimedText(res.text)) return { already: true };
    return { error: ckHttpInfo('POST ' + path, res) };
  }
  /* 签到页地址：站配了签到页路径（ckPage/checkinPath 非缺省）走
     源＋路径；只粘过深链、没配路径的站（webUrl 在、路径是缺省
     '/'）——用户粘进来的那页就是他要去的页（福利页型），直接开
     网页地址。v2.5.2 深链归一配套 */
  function sub2CkPageUrl(st) {
    /* v2.5.3：用户教过的签到页（ckPage）最优先——存的是完整
       URL 就直用，存的是路径就拼站点源 */
    if (st.ckPage && /^https?:\/\//i.test(st.ckPage)) return st.ckPage;
    if (st.webUrl && !st.ckPage && (!st.checkinPath || st.checkinPath === '/')) {
      return st.webUrl;
    }
    return siteOrigin(st) + (st.ckPage || st.checkinPath || '/');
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
    if (st.ckFound && st.ckFound.kind === 'page' && st.ckFound.url) return st.ckFound.url;
    if (!st.ckTriedAt || Date.now() - st.ckTriedAt > 24 * 3600 * 1000) {
      var f = await discoverCheckin(st);
      if (f && f.kind === 'page') return f.url;
    }
    return sub2CkPageUrl(st);
  }

  /* ---------- v3.9.33 签到真实进账底线 + 梯度秒核验 + GitHub 重登专属互斥锁 ---------- */
  function readLiveBal(st) {
    if (!st || !st.live) return null;
    var b = effData(st).balance;
    return (b != null && isFinite(Number(b))) ? Number(b) : null;
  }
  async function verifyBalanceCredited(st, before, opts) {
    opts = opts || {};
    var waits = [];
    if (opts.wait1 != null) { if (opts.wait1 > 0) waits.push(opts.wait1); } else waits.push(200);
    if (opts.wait2 != null) { if (opts.wait2 > 0) waits.push(opts.wait2); } else waits.push(900);
    if (opts.wait3 != null && opts.wait3 > 0) waits.push(opts.wait3);
    var curBal = readLiveBal(st);
    if (before != null && curBal != null && (curBal - before) > 0.0001) {
      return { credited: true, delta: curBal - before, after: curBal, rr: 'ok' };
    }
    var lastRr = 'ok', lastAfter = curBal, lastDelta = (before != null && curBal != null) ? (curBal - before) : null;
    for (var i = 0; i < waits.length; i++) {
      await sleepMs(waits[i]);
      lastRr = await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true });
      lastAfter = readLiveBal(st);
      lastDelta = (before != null && lastAfter != null) ? (lastAfter - before) : null;
      if (lastDelta != null && lastDelta > 0.0001) {
        return { credited: true, delta: lastDelta, after: lastAfter, rr: lastRr };
      }
      if (lastRr === 'needlogin') break;
    }
    return { credited: false, delta: lastDelta, after: lastAfter, rr: lastRr };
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
    var lastInfo = null;
    for (var i = 0; i < styles.length; i++) {
      var style = styles[i];
      var sres = style === 'a' ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred);
      if (sres.absent) continue;
      if (sres.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
      if (sres.error) { lastInfo = sres.error; continue; }
      if (st.checkinStyle !== style) { st.checkinStyle = style; saveStations(); }
      if (!sres.unknown && !sres.enabled) { if (st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st)) break; return { kind: 'fail', text: '该站签到未开启' }; }
      if (!force && !sres.unknown && sres.claimed) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '今日已领（无新进账）' };
      }
      var cres = style === 'a' ? await sub2CkClaimA(st, cred) : await sub2CkClaimB(st, cred);
      if (cres.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
      if (cres.already) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '今日已领（无新进账）' };
      }
      if (cres.ok) {
        var v = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600 });
        if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
        if (v.credited) {
          recordCkIncome(st, v.delta, 'sub2');
          markCheckinDone(st); saveStations();
          return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, v.delta) };
        }
        var apiAmtS = (cres.amount != null && cres.amount > 0) ? cres.amount : null;
        if (apiAmtS) recordCkIncome(st, apiAmtS, 'sub2');
        markCheckinDone(st); saveStations();
        return { kind: 'done', amtSrc: apiAmtS ? 'api' : 'confirmed',
          text: apiAmtS ? ('签到成功 ' + fmtMoneyDelta(st, apiAmtS) + '（余额稍后同步）') : '签到已确认（余额稍后更新）' };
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
  async function tryNewApiForkCheckin(st, auth, base, before) {
    var forkPaths = ['/api/user/check-in', '/api/checkin'];
    for (var fi = 0; fi < forkPaths.length; fi++) {
      var fp = forkPaths[fi];
      var pf = await ckApiFetch(st, auth.fetcher, base + fp, { method: 'POST', headers: auth.headers, timeoutMs: 9000 });
      if (!pf || pf.status === 404 || pf.status === 405 || wafShielded(pf)) continue;
      if (pf.status === 401 || pf.status === 403) return { kind: 'expired', text: '登录已失效', action: 'login' };
      var pjf = parseJsonSafe(pf.text || '');
      if (!pjf && pf.status !== 409) continue;
      var msgF = (pjf && (pjf.message || pjf.msg)) || '';
      if (pf.status === 409 || /already|claimed|已签|已领|重复签到|明天再来/i.test(String(msgF))) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '今日已领（无新进账）' };
      }
      if (pf.ok && pjf && pjf.success !== false && (pjf.code === undefined || pjf.code === 0)) {
        var vF = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600 });
        if (vF.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
        if (vF.credited) {
          recordCkIncome(st, vF.delta, 'newapi');
          markCheckinDone(st); saveStations();
          return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, vF.delta) };
        }
        var qaF = pjf.data ? numOrNull(pjf.data.quota_awarded != null ? pjf.data.quota_awarded : pjf.data.quota) : null;
        var amtF = (qaF != null && qaF > 0) ? (qaF / (st.quotaPerUnit || 500000)) : null;
        if (amtF) recordCkIncome(st, amtF, 'newapi');
        markCheckinDone(st); saveStations();
        return { kind: 'done', amtSrc: amtF ? 'api' : 'confirmed',
          text: amtF ? ('签到成功 ' + fmtMoneyDelta(st, amtF) + '（余额稍后同步）') : '签到已确认（余额稍后更新）' };
      }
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
      if (!force) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '今日已领（无新进账）' };
      }
    }
    var p = await ckApiFetch(st, auth.fetcher, base + '/api/user/check_in', { method: 'POST', headers: auth.headers });
    var rCkVel = (window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
      ? window.MirrorRustCore.parseCheckinResponse('veloera', p.status || 0, p.text || '') : null;
    if (rCkVel && rCkVel.kind === 'waf') {
      return ckNewApiPageFallback(st, 'POST /api/user/check_in · 人机盾拦截', before, opts);
    }
    if (rCkVel && rCkVel.kind === 'expired') {
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    if (rCkVel && rCkVel.kind === 'already') {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    var pj = parseJsonSafe(p.text);
    if ((rCkVel && rCkVel.kind === 'done') || (p.ok && pj && pj.success !== false && pj.data)) {
      var v = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600 });
      if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
      if (v.credited) {
        recordCkIncome(st, v.delta, 'veloera');
        markCheckinDone(st); saveStations();
        return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, v.delta) };
      }
      var qaFromR = (rCkVel && rCkVel.quota != null) ? Number(rCkVel.quota) : null;
      var qaV = qaFromR != null ? qaFromR : numOrNull(pj && pj.data && (pj.data.quota_awarded != null ? pj.data.quota_awarded : pj.data.quota));
      var amtV = (qaV != null && qaV > 0) ? (qaV / (st.quotaPerUnit || 500000)) : null;
      if (amtV) recordCkIncome(st, amtV, 'veloera');
      markCheckinDone(st); saveStations();
      return { kind: 'done', amtSrc: amtV ? 'api' : 'confirmed',
        text: amtV ? ('签到成功 ' + fmtMoneyDelta(st, amtV) + '（余额稍后同步）') : '签到已确认（余额稍后更新）' };
    }
    var msg = (rCkVel && rCkVel.message) || (pj && pj.message) || '';
    if (/already|已签到|重复/i.test(msg)) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if (wafShielded(p)) {
      return ckNewApiPageFallback(st, 'POST /api/user/check_in · 人机盾拦截', before, opts);
    }
    if (p.status === 401 || p.status === 403) {
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    return ckNewApiPageFallback(st, 'POST /api/user/check_in · ' + (msg || (p.status ? 'HTTP ' + p.status : '网络错误')), before, opts);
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
      var fk = await tryNewApiForkCheckin(st, auth, base, before);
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
    var stats = gj.data.stats || {};
    if (!force && stats.checked_in_today === true) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    var p = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { method: 'POST', headers: auth.headers });
    var rCkNa = (window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
      ? window.MirrorRustCore.parseCheckinResponse('newapi', p.status || 0, p.text || '') : null;
    if (rCkNa && rCkNa.kind === 'waf' && useSession) {
      return ckNewApiPageFallback(st, 'POST /api/user/checkin · 人机盾拦截', before, opts);
    }
    if (rCkNa && rCkNa.kind === 'expired' && useSession) {
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    if (rCkNa && rCkNa.kind === 'already') {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    var pj = parseJsonSafe(p.text);
    if ((rCkNa && rCkNa.kind === 'done') || (p.ok && pj && pj.success !== false && pj.data)) {
      var v = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600 });
      if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
      if (v.credited) {
        recordCkIncome(st, v.delta, 'newapi');
        markCheckinDone(st); saveStations();
        return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, v.delta) };
      }
      var qaFromRust = (rCkNa && rCkNa.quota != null) ? Number(rCkNa.quota) : null;
      var qaN = qaFromRust != null ? qaFromRust : numOrNull(pj && pj.data && (pj.data.quota_awarded != null ? pj.data.quota_awarded : pj.data.quota));
      var amtN = (qaN != null && qaN > 0) ? (qaN / (st.quotaPerUnit || 500000)) : null;
      if (amtN) recordCkIncome(st, amtN, 'newapi');
      markCheckinDone(st); saveStations();
      return { kind: 'done', amtSrc: amtN ? 'api' : 'confirmed',
        text: amtN ? ('签到成功 ' + fmtMoneyDelta(st, amtN) + '（余额稍后同步）') : '签到已确认（余额稍后更新）' };
    }
    var msg = (rCkNa && rCkNa.message) || (pj && pj.message) || '';
    if (/already|已签到|重复/i.test(msg)) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if (useSession && wafShielded(p)) {
      return ckNewApiPageFallback(st, 'POST /api/user/checkin · 人机盾拦截', before, opts);
    }
    if (useSession && (p.status === 401 || p.status === 403)) {
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    return ckNewApiPageFallback(st, 'POST /api/user/checkin · ' + (msg || (p.status ? 'HTTP ' + p.status : '网络错误')), before, opts);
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
    if (!force && s.claimed) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if (s.absent) return ckNewApiPageFallback(st, null, before, opts);
    if (s.error) return ckNewApiPageFallback(st, 'GET /api/check_in/stats · 接口异常', before, opts);
    var fetcher = stationFetcher(st, { skipCheckinMark: true });
    var headers = { 'Authorization': 'Bearer ' + cred.webToken };
    var p = await ckApiFetch(st, fetcher, siteOrigin(st) + '/api/check_in', { method: 'POST', headers: headers });
    var rCkVo = (window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
      ? window.MirrorRustCore.parseCheckinResponse('voapi', p.status || 0, p.text || '') : null;
    if (rCkVo && rCkVo.kind === 'waf') return ckNewApiPageFallback(st, 'POST /api/check_in · 人机盾拦截', before, opts);
    if (rCkVo && rCkVo.kind === 'expired') return { kind: 'expired', text: '登录已失效', action: 'login' };
    if (rCkVo && rCkVo.kind === 'already') {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if (wafShielded(p)) return ckNewApiPageFallback(st, 'POST /api/check_in · 人机盾拦截', before, opts);
    if (p.status === 401 || p.status === 403) {
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    var pj = parseJsonSafe(p.text);
    if (pj && pj.code === 2) return { kind: 'expired', text: '登录已失效', action: 'login' };
    if (pj && pj.code === 1) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if ((rCkVo && rCkVo.kind === 'done') || (pj && pj.code === 0)) {
      var v = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600 });
      if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
      if (v.credited) {
        recordCkIncome(st, v.delta, 'voapi');
        markCheckinDone(st); saveStations();
        return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, v.delta) };
      }
      var voAmt = (rCkVo && rCkVo.amount != null && Number(rCkVo.amount) > 0) ? Number(rCkVo.amount) : null;
      if (voAmt) recordCkIncome(st, voAmt, 'voapi');
      markCheckinDone(st); saveStations();
      return { kind: 'done', amtSrc: voAmt ? 'api' : 'confirmed',
        text: voAmt ? ('签到成功 ' + fmtMoneyDelta(st, voAmt) + '（余额稍后同步）') : '签到已确认（余额稍后更新）' };
    }
    return ckNewApiPageFallback(st, 'POST /api/check_in · ' + ((rCkVo && rCkVo.message) || (pj && pj.msg) || '接口异常'), before, opts);
  }

  /* ---------- 通用「首登 / 首访即领」型签到（v4.1.24：freegg 等每日首登发额站自动执行真退出重登，杜绝假阳性落戳） ---------- */
  async function ckVisitGrant(st, before) {
    var org = siteOrigin(st);
    var ak = acctKeyOf(st);
    var visitUrls = [];
    if (st.ckPage) visitUrls.push(sub2CkPageUrl(st));
    var defP = (st.checkinPath && st.checkinPath.charAt(0) === '/') ? st.checkinPath : '/dashboard/overview';
    if (visitUrls.indexOf(org + defP) < 0) visitUrls.push(org + defP);
    if (visitUrls.indexOf(org + '/keys') < 0) visitUrls.push(org + '/keys');
    var baseBefore = (before != null && isFinite(Number(before))) ? Number(before) : readBalWithBaseline(st);
    /* 阶段 1：优先用当前会话走真实浏览器/会话访问触发首访发额（避免仅拿 SPA 静态壳） */
    var vf = hasWebFetch() ? webFetch : sessionFetch;
    for (var vi = 0; vi < visitUrls.length; vi++) {
      try { await vf(visitUrls[vi], { acctKey: ak, timeoutMs: 7000 }); } catch (e) {}
    }
    var v = await verifyBalanceCredited(st, baseBefore, { wait1: 260, wait2: 850, wait3: 1400 });
    if (v.credited) {
      recordCkIncome(st, v.delta, 'visit');
      markCheckinDone(st); saveStations();
      return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, v.delta) };
    }
    /* 阶段 2：如 freegg 每日首登才发额——仅访问未进账时，自动退出并执行一次完整真实重登触发服务器首登发额 */
    if (hasWebLogin() && st.webLogin) {
      return await runWithReloginCkLock(async function () {
        var beforeRl = readBalWithBaseline(st);
        if (beforeRl == null) beforeRl = baseBefore;
        await withOriginWebLock(org, function () { return prepareCleanRelogin(st); });
        var lrV = null;
        if (st.reloginMode === 'password' && st.hasPw && hasWebLoginPw()) {
          lrV = await pwReloginStation(st);
        } else {
          lrV = await autoReloginStation(st, { cleanRelogin: true });
        }
        if ((!lrV || !lrV.ok) && (!lrV || !lrV.human) && !(st.reloginMode === 'password' && st.hasPw)) {
          await sleepMs(800);
          await withOriginWebLock(org, function () { return prepareCleanRelogin(st); });
          lrV = await autoReloginStation(st, { cleanRelogin: true });
        }
        if (lrV && lrV.ok) {
          for (var vj = 0; vj < visitUrls.length; vj++) {
            try { await vf(visitUrls[vj], { acctKey: ak, timeoutMs: 6500 }); } catch (e2) {}
          }
          var v2 = await verifyBalanceCredited(st, beforeRl, { wait1: 350, wait2: 1200, wait3: 2200 });
          if (v2.credited) {
            recordCkIncome(st, v2.delta, 'visit');
            st.ckWitnessDay = stationTodayStr(st);
            markCheckinDone(st); saveStations();
            return { kind: 'done', reloginOk: true, amtSrc: 'delta', text: '首登领额成功 ' + fmtMoneyDelta(st, v2.delta) };
          }
          if (beforeRl == null && v2.after != null) {
            st.ckWitnessDay = stationTodayStr(st);
            markCheckinDone(st); saveStations();
            return { kind: 'done', reloginOk: true, amtSrc: 'confirmed', text: '已首登触发（当前余额 ' + fmtMoney(st, v2.after) + '）' };
          }
          if (v2.rr === 'ok') {
            st.ckWitnessDay = stationTodayStr(st);
            markCheckinDone(st); saveStations();
            return { kind: 'already', reloginOk: true, text: '已真实重登核验（今日首登额度已到账）' };
          }
          return { kind: 'fail', reloginOk: true, text: '已重登但余额刷新未通 · 请稍后刷新', action: 'relogin' };
        }
        if (lrV && lrV.human) {
          var whyV = st.reloginBlockText ? ('需重登领额 · ' + st.reloginBlockText) : '需重新登录触发今日首登额度';
          return { kind: 'manual', text: whyV, action: 'relogin' };
        }
        return { kind: 'fail', text: '首登自动重登未通过 · 请点重试或手动登录', action: 'relogin' };
      });
    }
    if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
    return { kind: 'manual', text: '访问未检测到新进账 · 请退出重登触发首登额度', action: 'relogin' };
  }

  function ckAmtFromText(text, st) {
    if (!text) return null;
    var m = String(text).match(/(?:\+|获得|奖励|领取|到账|赠送)\s*([$¥€])?\s*([0-9]+(?:\.[0-9]+)?)\s*(额度|美元|元|刀|USD|CNY|人民币)?/i);
    if (!m) return null;
    var n = parseFloat(m[2]);
    if (!(n > 0)) return null;
    var sym = m[1] || '', unit = m[3] || '';
    var c = dispCur(st);
    if (sym === '¥' || unit === '元' || unit === 'CNY' || unit === '人民币') {
      return c.rate > 0 ? n / c.rate : n;
    }
    if (sym === '$' || sym === '€' || unit === '美元' || unit === '刀' || unit === 'USD') return n;
    if (st.dispType === 'CNY' || st.dispType === 'CUSTOM') return c.rate > 0 ? n / c.rate : n;
    return n;
  }
  var AMT_CONFLICT_RATIO = 2;
  function saveRecordedCkApi(st, req) {
    if (!st || !req || !req.url || !/^https?:\/\//i.test(req.url)) return;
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
  async function tryRecordedCkApi(st, cred, before) {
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
      if (!sameOrg && !isCustomTpl) return null;
      var fetcher = sameOrg
        ? stationFetcher(st, { skipCheckinMark: true })
        : function (targetUrl, fOpts) { return bridgeCall('httpFetch', targetUrl, Object.assign({ method: 'GET', timeoutMs: 12000 }, fOpts || {})); };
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
      var reqOpts = { method: effMethod, headers: hd, timeoutMs: 12000 };
      if (effMethod !== 'GET') reqOpts.body = effBody;
      var r = sameOrg ? await ckApiFetch(st, fetcher, u, reqOpts) : await fetcher(u, reqOpts);
      if (!r || !r.status || wafShielded(r) || r.status === 401 || r.status === 403 || r.status === 404 || r.status >= 500) return null;
      var j = parseJsonSafe(r.text || '');
      var customOk = isCustomTpl && st.ckApi.okMatch ? matchCustomCkOkRule(st.ckApi.okMatch, j, r.text || '') : null;
      if (!j && r.status !== 409 && customOk !== true) return null;
      var msg = (j && (j.message || j.msg || (j.error && j.error.message))) || '';
      var bStr = String(msg || r.text || '').slice(0, 300);
      if (r.status === 409 || /already|claimed|已签|已领|已补满|已满|重复签到|明天再来|明日再来/i.test(bStr)) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '今日已领（无新进账）' };
      }
      if (!r.ok) return null;
      if (customOk === false) return null;
      if (customOk !== true && j && (j.success === false || (typeof j.code === 'number' && j.code !== 0))) return null;
      var v = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600 });
      if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
      if (v.credited) {
        recordCkIncome(st, v.delta, 'recorded');
        markCheckinDone(st); saveStations();
        return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, v.delta) };
      }
      if (customOk === true || (j && (j.success === true || j.code === 0))) {
        markCheckinDone(st); saveStations();
        return { kind: 'done', amtSrc: 'confirmed', text: '签到已确认（余额稍后更新）' };
      }
      return null;
    } catch (e) { return null; }
  }
  function fmtChTag(r) {
    if (!r || !r.chPassed) return '';
    var ms = Number(r.chMs) || 0;
    return ms >= 100 ? ('（已过验证 ' + (ms / 1000).toFixed(1) + 's）') : '（已过验证）';
  }
  async function runVisibleCheckinRelay(st, url, before) {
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
      return { kind: 'skip', text: '已停止' };
    }
    if (wres && wres.browser) {
      return { kind: 'verify', text: '需完成安全验证', action: 'verify', verifyUrl: url };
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
    if (ckr && ckr.already) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', chPassed: !!ckr.chPassed, text: '今日已领（无新进账）' + chTag };
    }
    if (ckr && ckr.clicked && (ckr.netOk || ckr.successHint)) {
      if (ckr.chPassed) {
        st.ckNeedVisible = true;
        if (st._parentSt) st._parentSt.ckNeedVisible = true;
        if (st.ckApi && !st.ckApi.custom) { delete st.ckApi; if (st._parentSt) delete st._parentSt.ckApi; }
      }
      var rAmt = (ckr.netQuota != null && ckr.netQuota > 0) ? (ckr.netQuota / (st.quotaPerUnit || 500000))
        : ((ckr.netAmt != null && ckr.netAmt > 0) ? ckr.netAmt : null);
      if (rAmt) recordCkIncome(st, rAmt, 'relay');
      markCheckinDone(st); saveStations();
      return { kind: 'done', amtSrc: rAmt ? 'api' : 'confirmed', chPassed: !!ckr.chPassed, chMs: ckr.chMs || 0,
        text: (rAmt ? ('签到成功 ' + fmtMoneyDelta(st, rAmt) + '（余额稍后同步）') : '签到已确认（余额稍后更新）') + chTag };
    }
    if (wres && !wres.ok) {
      return { kind: 'verify', text: '需打开签到页完成安全验证', action: 'verify', verifyUrl: url };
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
          if (!force && !sres.unknown && sres.claimed) {
            markCheckinDone(st); saveStations();
            return { kind: 'already', text: '今日已领（无新进账）' };
          }
          var cres = style === 'a' ? await sub2CkClaimA(st, cred) : await sub2CkClaimB(st, cred);
          if (cres.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
          if (cres.already) { markCheckinDone(st); saveStations(); return { kind: 'already', text: '今日已领（无新进账）' }; }
          if (cres.ok) {
            var v = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600 });
            if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
            if (v.credited) {
              recordCkIncome(st, v.delta, 'sub2');
              markCheckinDone(st); saveStations();
              return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, v.delta) };
            }
            var sAmtF = (cres.amount != null && cres.amount > 0) ? cres.amount : null;
            if (sAmtF) recordCkIncome(st, sAmtF, 'sub2');
            markCheckinDone(st); saveStations();
            return { kind: 'done', amtSrc: sAmtF ? 'api' : 'confirmed', text: sAmtF ? ('签到成功 ' + fmtMoneyDelta(st, sAmtF) + '（余额稍后同步）') : '签到已确认（余额稍后更新）' };
          }
          break;
        }
      } else if (fam === 'voapi' && cred.webToken) {
        var vs = await voapiCkStats(st, cred);
        if (vs && !vs.absent && !vs.error) {
          if (vs.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
          if (!force && vs.claimed) { markCheckinDone(st); saveStations(); return { kind: 'already', text: '今日已领（无新进账）' }; }
          var pV = await ckApiFetch(st, stationFetcher(st, { skipCheckinMark: true }), siteOrigin(st) + '/api/check_in', { method: 'POST', headers: { 'Authorization': 'Bearer ' + cred.webToken } });
          if (pV && !wafShielded(pV) && (pV.status === 401 || pV.status === 403)) return { kind: 'expired', text: '登录已失效', action: 'login' };
          var pjV = parseJsonSafe(pV && pV.text);
          if (pjV && pjV.code === 2) return { kind: 'expired', text: '登录已失效', action: 'login' };
          if (pjV && pjV.code === 1) { markCheckinDone(st); saveStations(); return { kind: 'already', text: '今日已领（无新进账）' }; }
          if (pjV && pjV.code === 0) {
            var vV = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600 });
            if (vV.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
            if (vV.credited) { recordCkIncome(st, vV.delta, 'voapi'); markCheckinDone(st); saveStations(); return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, vV.delta) }; }
            markCheckinDone(st); saveStations();
            return { kind: 'done', amtSrc: 'confirmed', text: '签到已确认（余额稍后更新）' };
          }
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
            if (!force && !vSt.canCheckIn && st.veloeraCk !== false) {
              markCheckinDone(st); saveStations();
              return { kind: 'already', text: '今日已领（无新进账）' };
            }
            if (vSt.canCheckIn || force) {
              var pVl = await ckApiFetch(st, auth.fetcher, base + '/api/user/check_in', { method: 'POST', headers: auth.headers });
              var pjVl = parseJsonSafe(pVl && pVl.text);
              if (pVl && pVl.ok && pjVl && pjVl.success !== false && pjVl.data) {
                var vVl = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600 });
                if (vVl.credited) { recordCkIncome(st, vVl.delta, 'veloera'); markCheckinDone(st); saveStations(); return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, vVl.delta) }; }
                markCheckinDone(st); saveStations();
                return { kind: 'done', amtSrc: 'confirmed', text: '签到已确认（余额稍后更新）' };
              }
            }
          }
        } else {
          var g = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { headers: auth.headers, timeoutMs: 6500 });
          if (g && (g.status === 404 || g.status === 405)) {
            var vsF = await veloeraCkStatus(st, auth);
            if (vsF && !vsF.absent && !vsF.error) {
              st.veloera = true; saveStations();
              if (!force && !vsF.canCheckIn && st.veloeraCk !== false) { markCheckinDone(st); saveStations(); return { kind: 'already', text: '今日已领（无新进账）' }; }
              var pVf = await ckApiFetch(st, auth.fetcher, base + '/api/user/check_in', { method: 'POST', headers: auth.headers });
              var pjVf = parseJsonSafe(pVf && pVf.text);
              if (pVf && pVf.ok && pjVf && pjVf.success !== false && pjVf.data) {
                var vVf = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600 });
                if (vVf.credited) { recordCkIncome(st, vVf.delta, 'veloera'); markCheckinDone(st); saveStations(); return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, vVf.delta) }; }
                markCheckinDone(st); saveStations();
                return { kind: 'done', amtSrc: 'confirmed', text: '签到已确认（余额稍后更新）' };
              }
            } else {
              var fkO = await tryNewApiForkCheckin(st, auth, base, before);
              if (fkO) return fkO;
            }
          }
          if (useS && !wafShielded(g) && g && (g.status === 401 || g.status === 403)) {
            return { kind: 'expired', text: '登录已失效', action: 'login' };
          }
          var gj = parseJsonSafe(g && g.text);
          if (g && g.ok && gj && gj.success !== false && gj.data && gj.data.enabled !== false) {
            var stO = gj.data.stats || {};
            if (!force && (stO.checked_in_today === true || gj.data.checked_in_today === true)) {
              markCheckinDone(st); saveStations();
              return { kind: 'already', text: '今日已领（无新进账）' };
            }
            var pN = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { method: 'POST', headers: auth.headers });
            var pjN = parseJsonSafe(pN && pN.text);
            if (pN && pN.ok && pjN && pjN.success !== false && pjN.data) {
              var vN = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600 });
              if (vN.credited) { recordCkIncome(st, vN.delta, 'newapi'); markCheckinDone(st); saveStations(); return { kind: 'done', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, vN.delta) }; }
              var qaN2 = numOrNull(pjN.data.quota_awarded != null ? pjN.data.quota_awarded : pjN.data.quota);
              var amtN2 = (qaN2 != null && qaN2 > 0) ? (qaN2 / (st.quotaPerUnit || 500000)) : null;
              if (amtN2) recordCkIncome(st, amtN2, 'newapi');
              markCheckinDone(st); saveStations();
              return { kind: 'done', amtSrc: amtN2 ? 'api' : 'confirmed', text: amtN2 ? ('签到成功 ' + fmtMoneyDelta(st, amtN2) + '（余额稍后同步）') : '签到已确认（余额稍后更新）' };
            }
            var msgN = (pjN && pjN.message) || '';
            if (/already|已签到|重复/i.test(msgN)) {
              markCheckinDone(st); saveStations();
              return { kind: 'already', text: '今日已领（无新进账）' };
            }
          }
        }
      }
    } catch (e) {}
    return null;
  }
  async function ckPageAct(st, url, before, opts) {
    if (!hasWebAct()) return null;
    var btnHint = buildCkHint(st);
    var res = await withOriginWebLock(siteOrigin(st), async function () {
      switchNativeAcctSession(st);
      await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true });
      return await webActNative(url, btnHint);
    });
    if (!res || res.cancelled) {
      return { kind: 'skip', text: '已停止' };
    }
    if (res.error || res.timeout) {
      return { kind: 'fail', text: '自动签到超时或异常', action: 'openpage' };
    }
    if (res.needLogin) {
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    var relayUrl = (res.href && /^https?:\/\//i.test(res.href)) ? res.href : url;
    if (res.challenge) {
      if (opts && opts.allowVisibleRelay && hasWebBridge()) {
        return await runVisibleCheckinRelay(st, relayUrl, before);
      }
      return { kind: 'verify', text: '需打开签到页自动过验证', action: 'verify', verifyUrl: relayUrl };
    }
    var chTag = fmtChTag(res);
    if (res.netErr && !res.netOk && !res.already && !res.netAlready) {
      if (/turnstile|captcha|安全验证|人机/i.test(String(res.netErr))) {
        if (opts && opts.allowVisibleRelay && hasWebBridge()) {
          return await runVisibleCheckinRelay(st, relayUrl, before);
        }
        return { kind: 'verify', text: '需打开签到页自动过验证', action: 'verify', verifyUrl: relayUrl };
      }
      return { kind: 'fail', text: '签到失败 · ' + String(res.netErr).slice(0, 28), action: 'openpage' };
    }
    if ((res.already || res.netAlready) && !res.clicked) {
      if (res.text === 'page-text') {
        return { kind: 'manual', text: '未找到可点按钮 · 请打开页面确认', action: 'openpage' };
      }
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '页面显示已领（无新进账）' + chTag };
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
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '今日已领（无新进账）' + chTag };
      }
      if (res.netOk || res.successHint) {
        if (res.chPassed && st.ckApi && !st.ckApi.custom) { delete st.ckApi; if (st._parentSt) delete st._parentSt.ckApi; }
        else if (res.netReq && !res.chPassed) saveRecordedCkApi(st, res.netReq);
        var pAmt = (res.netQuota != null && res.netQuota > 0) ? (res.netQuota / (st.quotaPerUnit || 500000))
          : ((res.netAmt != null && res.netAmt > 0) ? res.netAmt : null);
        if (pAmt) recordCkIncome(st, pAmt, 'page');
        markCheckinDone(st); saveStations();
        return { kind: 'done', amtSrc: pAmt ? 'api' : 'confirmed', chPassed: !!res.chPassed, chMs: res.chMs || 0,
          text: (pAmt ? ('签到成功 ' + fmtMoneyDelta(st, pAmt) + '（余额稍后同步）') : '签到已确认（余额稍后更新）') + chTag };
      }
      var maybeTurnstile = !!(res.challenge || /turnstile|安全验证|captcha|人机验证/i.test(String(res.text || '') + ' ' + String(res.netErr || '')));
      if (hasWebBridge() && (maybeTurnstile || st.ckNeedVisible)) {
        if (opts && opts.allowVisibleRelay) {
          return await runVisibleCheckinRelay(st, relayUrl, before);
        }
        return { kind: 'verify', text: '需打开签到页过安全验证', action: 'verify', verifyUrl: relayUrl };
      }
      if (res.netHits === 0) {
        return { kind: 'fail', text: '未触发签到请求 · 可点详情页重新指定按钮', action: 'openpage' };
      }
      return { kind: 'fail', text: '已点击但未确认签到成功 · 请核对页面', action: 'openpage' };
    }
    if (st.ckFound && st.ckFound.kind === 'page' && st.ckFound.url === url) {
      st.ckFound = null;
      saveStations();
    }
    return { kind: 'manual', text: '未找到签到入口 · 可在详情页设置签到页', action: 'openpage' };
  }

  /* ---------- 单站自动签到调度 ---------- */
  async function autoCheckin(st, opts) {
    if (typeof isAcctBanned === 'function' && isAcctBanned(st)) {
      var brCk = typeof acctBanReasonOf === 'function' ? acctBanReasonOf(st) : '';
      return { kind: 'err', text: brCk ? ('账号已封禁 · ' + brCk) : '账号已被封禁' };
    }
    var force = !!(opts && opts.force);
    if (isCheckinDisabled(st)) {
      return { kind: 'skip', skipped: true, text: '已关签到 · 已跳过' };
    }
    if (!force && checkinToday(st)) {
      return { kind: 'already', skipped: true, text: '今日已签 · 已跳过' };
    }
    if (isReloginCk(st)) {
      if (hasWebLogin() && st.webLogin) {
        return await runWithReloginCkLock(async function () {
          var credPre = getCred(st) || {};
          if (hasSessionCred(credPre)) {
            try { await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true }); } catch (e) {}
          }
          var beforeA = readBalWithBaseline(st);
          var lrA = null;
          await withOriginWebLock(siteOrigin(st), function () { return prepareCleanRelogin(st); });
          if (st.reloginMode === 'password' && st.hasPw && hasWebLoginPw()) {
            lrA = await pwReloginStation(st);
          } else {
            lrA = await autoReloginStation(st, { cleanRelogin: true });
            if ((!lrA || !lrA.ok) && (!lrA || !lrA.human) && (!lrA || lrA.reason !== 'banned' && lrA.reason !== 'cross-account' && lrA.reason !== 'skipped')) {
              await sleepMs(900);
              await withOriginWebLock(siteOrigin(st), function () { return prepareCleanRelogin(st); });
              lrA = await autoReloginStation(st, { cleanRelogin: true });
            }
          }
          if (lrA && lrA.ok) {
            var vA = await verifyBalanceCredited(st, beforeA, { wait1: 250, wait2: 1000, wait3: 1900 });
            if (vA.credited) {
              recordCkIncome(st, vA.delta, 'relogin');
              st.ckWitnessDay = stationTodayStr(st);
              markCheckinDone(st); saveStations();
              return { kind: 'done', reloginOk: true, amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, vA.delta) };
            }
            if (beforeA == null && vA.after != null) {
              st.ckWitnessDay = stationTodayStr(st);
              markCheckinDone(st); saveStations();
              return { kind: 'done', reloginOk: true, amtSrc: 'confirmed', text: '已重登签到（当前余额 ' + fmtMoney(st, vA.after) + '）' };
            }
            if (vA.rr === 'ok' || (getCred(st) || {}).sessionOk || lrA.ok) {
              st.ckWitnessDay = stationTodayStr(st);
              markCheckinDone(st); saveStations();
              return { kind: 'already', reloginOk: true, text: '已重登（今日已领或余额稍后同步）' };
            }
            return { kind: 'fail', reloginOk: true, text: '已重登但余额刷新失败 · 请稍后刷新', action: 'relogin' };
          }
          if (lrA && lrA.human) {
            var why = st.reloginBlockText ? ('需重登 · ' + st.reloginBlockText) : '需重新登录签到';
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
    var liveFresh = !!(st.live && st.live.balance != null && st.live.updatedAt && (Date.now() - st.live.updatedAt < 120000));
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
        ckRes = st.ckApi ? await tryRecordedCkApi(st, cred, before) : null;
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
      else if (isVisitCk(st)) ckRes = await ckVisitGrant(st, before);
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
          try { await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true }); } catch (eB) {}
          var cred2 = getCred(st) || {};
          var before2 = readLiveBal(st);
          if (before2 == null) before2 = before;
          if (customPageFirst) {
            var retryApi = st.ckApi ? await tryRecordedCkApi(st, cred2, before2) : null;
            var retryUrl = st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st);
            return retryApi || (await ckPageAct(st, retryUrl, before2, opts)) || ckRes;
          }
          if (isVisitCk(st)) return await ckVisitGrant(st, before2);
          if (st.adapterResolved === 'generic') return await ckGenericWeb(st, cred2, before2, opts);
          if (st.adapterResolved === 'voapi') return await ckVoapi(st, cred2, before2, opts);
          var isSub2b = st.type === 'webview' || st.adapterResolved === 'sub2';
          if (isSub2b) return await ckSub2(st, cred2, before2, opts);
          return await ckNewApi(st, cred2, before2, opts);
        }
      }
      return ckRes;
    } catch (e) {
      return { kind: 'fail', text: '签到失败 · ' + ((e && e.message) || '接口异常') };
    }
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
  async function probeCheckinStatusOne(st) {
    if (isCheckinDisabled(st)) return { kind: 'off' };
    var cred = getCred(st) || {};
    var hasToken = st.type === 'newapi' && cred.token && cred.userId;
    var hasSession = !!(cred.sessionOk || cred.webToken);
    if (!hasToken && !hasSession) {
      return { kind: 'nologin' };
    }
    /* 已自定义签到页/按钮且今日未签：走真页只读探针同步核验状态与可触发性 */
    if (!checkinToday(st) && hasWebAct() && !isVisitCk(st) && hasCustomCheckinPage(st)) {
      var prUrl0 = st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st);
      var pr0 = await dryProbeCheckinPage(st, prUrl0, st.ckBtnSelector || '', st.ckBtnText || '', st.ckSteps || [], st.ckBtnAnchor || null);
      if (st.ckNeedVisible && pr0 && pr0.kind === 'challenge') {
        pr0 = { ok: true, kind: 'ok', mode: 'visible', text: '可正常触发 · 签到时将打开可见页自动过验证', at: Date.now() };
      }
      st.ckTriggerDiag = pr0;
      if (pr0.kind === 'expired') { syncAcctLoginState(st, 'expired', { text: '签到核验登录已失效' }); return { kind: 'expired' }; }
      if (pr0.already) { markCheckinDone(st); return { kind: 'done' }; }
      if (pr0.ok) { markCheckinWired(st); return { kind: 'todo' }; }
      return { kind: 'fail' };
    }
    if (isReloginCk(st)) {
      if (checkinToday(st)) return { kind: 'done' };
      markCheckinWired(st);
      return { kind: 'todo' };
    }
    if (isVisitCk(st)) {
      if (checkinToday(st)) return { kind: 'done' };
      markCheckinWired(st);
      return { kind: 'todo' };
    }
    try {
      if (st.adapterResolved === 'generic') {
        if (st.genStyle === 'chatgpt2api') {
          var gsP = await genericCkStats(st, cred);
          if (gsP.needLogin) { syncAcctLoginState(st, 'expired', { text: '签到核验登录已失效' }); return { kind: 'expired' }; }
          if (!gsP.absent && !gsP.error) {
            if (gsP.claimed) { markCheckinDone(st); return { kind: 'done' }; }
            markCheckinWired(st);
            return { kind: 'todo' };
          }
        }
        if (checkinToday(st)) return { kind: 'done' };
        markCheckinWired(st);
        return { kind: 'todo' };
      }
      if (st.adapterResolved === 'voapi') {
        var vs = await voapiCkStats(st, cred);
        if (vs.needLogin) { syncAcctLoginState(st, 'expired', { text: '签到核验登录已失效' }); return { kind: 'expired' }; }
        if (vs.absent) {
          if (checkinToday(st)) return { kind: 'done' };
          markCheckinWired(st);
          return { kind: 'todo' };
        }
        if (vs.error) return { kind: 'fail' };
        if (vs.claimed) { markCheckinDone(st); return { kind: 'done' }; }
        markCheckinWired(st);
        return { kind: 'todo' };
      }
      var isSub2 = st.type === 'webview' || st.adapterResolved === 'sub2';
      if (isSub2) {
        var styles = st.checkinStyle ? [st.checkinStyle, st.checkinStyle === 'a' ? 'b' : 'a'] : ['a', 'b'];
        for (var i = 0; i < styles.length; i++) {
          var sres = styles[i] === 'a' ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred);
          if (!sres || sres.absent) continue;
          if (sres.needLogin) { syncAcctLoginState(st, 'expired', { text: '签到核验登录已失效' }); return { kind: 'expired' }; }
          if (sres.error || sres.unknown) continue;
          if (st.checkinStyle !== styles[i]) st.checkinStyle = styles[i];
          if (!sres.enabled) { if (!checkinToday(st)) st.checkin = 'off'; return { kind: 'off' }; }
          if (sres.claimed) { markCheckinDone(st); return { kind: 'done' }; }
          markCheckinWired(st);
          return { kind: 'todo' };
        }
        if (checkinToday(st)) return { kind: 'done' };
        markCheckinWired(st);
        return { kind: 'todo' };
      }
      var useSession = !(cred.token && cred.userId);
      var auth = await newApiCkAuth(st, cred, useSession);
      if (useSession && auth.expired) { syncAcctLoginState(st, 'expired', { text: '签到核验登录已失效' }); return { kind: 'expired' }; }
      if (st.veloera) {
        var vr = await veloeraCkStatus(st, auth);
        if (vr.needLogin) { syncAcctLoginState(st, 'expired', { text: '签到核验登录已失效' }); return { kind: 'expired' }; }
        if (vr.absent) {
          if (checkinToday(st)) return { kind: 'done' };
          markCheckinWired(st);
          return { kind: 'todo' };
        }
        if (vr.error) return { kind: 'fail' };
        if (!vr.canCheckIn) {
          if (st.veloeraCk === false) { if (!checkinToday(st)) st.checkin = 'off'; return { kind: 'off' }; }
          markCheckinDone(st);
          return { kind: 'done' };
        }
        markCheckinWired(st);
        return { kind: 'todo' };
      }
      var g = await auth.fetcher(siteOrigin(st) + '/api/user/checkin', { headers: auth.headers, timeoutMs: 9000 });
      if (g.status === 404) {
        var vs2 = await veloeraCkStatus(st, auth);
        if (!vs2.absent && !vs2.error && !vs2.needLogin) {
          st.veloera = true;
          if (!vs2.canCheckIn) { markCheckinDone(st); return { kind: 'done' }; }
          markCheckinWired(st);
          return { kind: 'todo' };
        }
        if (checkinToday(st)) return { kind: 'done' };
        markCheckinWired(st);
        return { kind: 'todo' };
      }
      if (useSession && wafShielded(g)) {
        return checkinToday(st) ? { kind: 'done' } : { kind: 'fail' };
      }
      if (useSession && (g.status === 401 || g.status === 403)) {
        syncAcctLoginState(st, 'expired', { text: '签到核验登录已失效 (' + g.status + ')' });
        return { kind: 'expired' };
      }
      var gj = parseJsonSafe(g.text);
      if (!g.ok || !gj || gj.success === false || !gj.data) {
        return checkinToday(st) ? { kind: 'done' } : { kind: 'fail' };
      }
      if (gj.data.enabled === false) { if (!checkinToday(st)) st.checkin = 'off'; return { kind: 'off' }; }
      var stObj = gj.data.stats || {};
      if (stObj.checked_in_today === true || gj.data.checked_in_today === true) {
        markCheckinDone(st);
        return { kind: 'done' };
      }
      markCheckinWired(st);
      return { kind: 'todo' };
    } catch (e) {
      return { kind: 'fail' };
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
          await fn(grp[j]);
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
      if (e.action) {
        right += '<button class="ck-act" onclick="ckRowAction(\'' + escJs(r.st.id) + '\',\'' + escJs(r.acct.id) + '\')">' +
          ckActionLabel(e.action) + '</button>';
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
    if (ckBatch.abort) ckBatch.abort.stop();
    cancelNativeActiveOps({ webAct: true, http: true, closeWeb: true });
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
      ckBatch.per[rk] = { phase: 'doing' };
      renderCkList();
      var vr = await runVisibleCheckinRelay(vstV, vUrl, beforeV);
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
    ckBatch = { running: true, stop: false, abort: ctl, silent: !!silent, mode: mode, per: {} };
    if (!silent) openCkOverlay();
    syncCkUi();
    var okN = 0, alreadyN = 0, skipN = 0, failN = 0;
    var verifyQueue = [];
    var taskRows = buildBatchAcctRows().filter(function (r) { return !r.head && !isCheckinDisabled(r.st, r.acct) && !(typeof isAcctBanned === 'function' && isAcctBanned(r.st, r.acct)); });
    if (!taskRows.length) {
      ckBatch.running = false; ckBatch.abort = null; syncCkUi();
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
          if (r && r.kind === 'fail' && !ckBatch.stop && !ctl.stopped && !/未检测到余额|已返回但未确认|签到未开启|重登校验未通过|重登超时|需重登|未触发签到请求|已点击但未确认|账号已封禁|账号已被封禁/i.test(r.text || '')) {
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
        var vr = await ctl.race(runVisibleCheckinRelay(vstV, vq.url, vq.before));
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
      flushQueuedShortcut();
    }
    if (ckBatch.stop || ctl.stopped) return;
    if (!ckBatch.stop) writeDailyCk(silent ? 'auto' : 'manual', silent ? dailySummaryText() : '');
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

