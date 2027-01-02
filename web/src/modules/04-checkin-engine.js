  /* ================= v3.9.3 签到触发能力判断引擎（只读不点击，支持自定义页/按钮实测） ================= */
  var ckTriggerBusy = false;
  function renderCkCfgTestBox(diag, runningText) {
    var box = document.getElementById('ckCfgTestMsg');
    var btn = document.getElementById('ckCfgTestBtn');
    if (btn) {
      btn.disabled = !!runningText;
      btn.textContent = runningText ? (/重登/.test(runningText) ? '正在实测重登…' : '正在真页检测触发能力…') : '检测能否正常触发签到';
    }
    if (!box) return;
    if (runningText) {
      box.className = 'ck-trig-box show';
      box.innerHTML = '<i class="mini-spin"></i>' + esc(runningText);
      return;
    }
    if (!diag) { box.className = 'ck-trig-box'; box.textContent = ''; box.removeAttribute('data-stamp-sig'); return; }
    box.className = 'ck-trig-box show ' + ((diag.ok && !diag.unverifiedLive) ? 'ok' : (diag.unverifiedLive ? 'warn' : (diag.kind === 'expired' || diag.kind === 'nologin' ? 'err' : 'warn')));
    box.textContent = diag.text + (diag.at ? (' · ' + fmtTime(diag.at)) : '');
    stampEl(box, (diag.ok ? 'ok' : diag.kind) + ':' + (diag.at || '') + ':' + diag.text);
  }
  var _acctLsSyncedSig = Object.create(null);
  function invalidateAcctLsSyncCache(org, ak) {
    if (!org && !ak) { _acctLsSyncedSig = Object.create(null); return; }
    if (ak && _acctLsSyncedSig[ak]) delete _acctLsSyncedSig[ak];
    if (org) {
      var pref = String(org) + '|';
      Object.keys(_acctLsSyncedSig).forEach(function (k) {
        var ent = _acctLsSyncedSig[k];
        if (ent && String(ent.sig || '').indexOf(pref) === 0) delete _acctLsSyncedSig[k];
      });
    }
  }
  async function syncAcctWebStorage(st, cred, opts) {
    if (!st) return;
    opts = opts || {};
    cred = cred || getCred(st) || {};
    var org = siteOrigin(st);
    var akLs = acctKeyOf(st);
    var isPeer = hasSameOriginPeer(st);
    var fam = stationFamily(st);
    var doWork = async function () {
      if (isPeer && !opts.alreadySwitched && switchNativeAcctSession(st) === false) return false;
      if (!hasWebLs()) return true;
      var nativeSnap = null;
      if (window.MuseBridge && typeof MuseBridge.acctLsGet === 'function') {
        try { nativeSnap = parseJsonSafe(MuseBridge.acctLsGet(org, akLs)); } catch (eLs) { typeof diagSwallow === 'function' && diagSwallow('04:33', eLs); }
      }
      var hasCustomSnap = !!(nativeSnap && Object.keys(nativeSnap).length > 0);
      var hasAnyAuth = !!(cred.webToken || cred.webRefresh || cred.webAccessToken || cred.webUserRaw || hasCustomSnap);
      var needSync = !!opts.forceSync || isPeer || (hasAnyAuth && (fam === 'sub2' || fam === 'voapi' || hasCustomSnap));
      if (!needSync) return true;
      var lsSig = '';
      if (!isPeer && !opts.forceSync && akLs) {
        lsSig = org + '|' + akLs + '|' + (Number(cred.credGen) || 0) + '|' + String(cred.webToken || '')
          + '|' + String(cred.webRefresh || '') + '|' + String(cred.webAccessToken || '')
          + '|' + String(cred.webUserRaw || '') + '|' + (hasCustomSnap ? JSON.stringify(nativeSnap) : '');
        var _prevLs = _acctLsSyncedSig[akLs];
        if (_prevLs && _prevLs.sig === lsSig && (Date.now() - _prevLs.at) < 300000) return true;
      }
      // Wave 9.2 A1: 仅同源多账号切换（isPeer）才清前账号 LS/SS 残留；
      // 单账号（!isPeer）严禁清 localStorage/sessionStorage，防止抹掉站点自定义登录键导致页面签到假过期
      var basePairs = isPeer ? {
        auth_token: cred.webToken || '',
        refresh_token: cred.webRefresh || '',
        access_token: cred.webAccessToken || cred.webToken || '',
        token: cred.webToken || '',
        auth_user: cred.webUserRaw || '',
        user: cred.webUserRaw || '',
        __clearSess: '1'
      } : {};
      var pairs = Object.assign(basePairs, nativeSnap || {});
      if (cred.webToken) { pairs.auth_token = cred.webToken; pairs.token = cred.webToken; }
      if (cred.webAccessToken) pairs.access_token = cred.webAccessToken;
      else if (cred.webToken) pairs.access_token = cred.webToken;
      if (cred.webRefresh) pairs.refresh_token = cred.webRefresh;
      else if (isPeer) pairs.refresh_token = '';
      if (cred.webUserRaw) { pairs.auth_user = cred.webUserRaw; pairs.user = cred.webUserRaw; }
      else if (fam === 'newapi' && !pairs.user && (cred.webUserId || cred.userId)) {
        var synthUid = cred.webUserId || cred.userId;
        pairs.user = JSON.stringify({ id: Number(synthUid) || synthUid });
      }
      if (isPeer && hasNativeLsOnlyClear()) pairs.__clearLsOnly = '1';
      try {
        var wroteOk = (await Promise.race([webWriteLsNative(org + '/', pairs), sleepMs(4000)])) === true;
        if (wroteOk && !isPeer && akLs && lsSig) _acctLsSyncedSig[akLs] = { sig: lsSig, at: Date.now() };
        return wroteOk;
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:60', e); return false; }
    };
    if (isPeer && !opts.skipLock) return withOriginWebLock(org, doWork);
    return doWork();
  }
  /* 调用方持有同源锁。只切一次，收到失败回执时禁止使用前一账号的页面。 */
  async function prepareAccountWebRequest(st) {
    if (await switchRefreshSession(st) === false) throw new Error('账号会话切换失败');
    if (await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true, alreadySwitched: true }) === false)
      throw new Error('网页登录态同步失败，请重试');
  }
  /* 签到重登失败回滚：恢复事前 cred 副本＋原生会话快照＋LS，
   清掉本次失败落的 reloginBlock（健康站不被打成需重登），
   同时落 30 分钟退避戳——自动签到冷却期内不再重试，手动
   签到（非 silent）仍可绕过。banned/cross-account 不回滚。 */
async function ckRollbackReloginSession(st, credBackup, lr, originLockHeld) {
  if (!st || !credBackup) return false;
  if (lr && (lr.reason === 'banned' || lr.reason === 'cross-account' || lr.banned)) return false;
  try {
    /* 切回快照（含 blank 标记放行的 refresh cookie 回填）须在
       origin 锁内，防与同源其他账号切槽竞速串号 */
    var doSwitchBack = async function () {
      if (setCred(st, Object.assign({}, credBackup), { sync: true, rollbackBackup: true }) === false) return false;
      if (switchNativeAcctSession(st) === false) return false;
      if (typeof syncAcctWebStorage === 'function') {
        return syncAcctWebStorage(st, credBackup, { forceSync: true, skipLock: true, alreadySwitched: true });
      }
      return true;
    };
    if (!originLockHeld && typeof withOriginWebLock === 'function' && typeof siteOrigin === 'function') {
      if (await withOriginWebLock(siteOrigin(st), doSwitchBack) === false) return false;
    } else {
      if (await doSwitchBack() === false) return false;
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
  return (st.reloginBlockText || '自动重登冷却中') + cdTxt + '（冷却为防风控取舍保留，可点「立即重试」手动绕过冷却）';
}
/* ---- LiZi 修复：守卫/回落/dry 纯决策（可单测真跑） ---- */
  function ckDiagLog(st, msg) {
    try {
      if (typeof pushLocalDiag === 'function') {
        pushLocalDiag('checkin', (st && st.name) || '', 0, String(msg || '').slice(0, 400), 'INFO');
      }
    } catch (eDiagCk) { typeof diagSwallow === 'function' && diagSwallow('04:ckDiagLog', eDiagCk); }
  }
  /* 守卫命中决策：证实已签→already 落戳；证实未签→清守卫续跑；
     状态不明→hold 不重提（ambiguous）；force 是用户核验后明确重签。 */
  function ckGuardDecision(input) {
    input = input || {};
    if (!input.guardTs) return { action: 'proceed', clearGuard: false };
    var state = (input.evidence && input.evidence.state) || 'unknown';
    if (state === 'claimed') return { action: 'already', clearGuard: true };
    if (state === 'unchecked') return { action: 'clear-proceed', clearGuard: true };
    if (input.force) return { action: 'clear-proceed', clearGuard: true, forced: true };
    /* visit/relogin 型短 TTL（P0-4）：首访/首登发额由服务端按日
       幂等发放，重复访问/重登不会双发（重登另有冷却退避）；这类站
       没有能证未签的接口，证据不明全天 hold 等于全天无法签到
       （freegg 实证）。守卫满 30 分钟且证据仍不明，清守卫冷却重试。 */
    if (input.idempotentDaily && input.guardAgeMs != null
        && Number(input.guardAgeMs) >= 30 * 60 * 1000) {
      return { action: 'clear-proceed', clearGuard: true, ttlExpired: true };
    }
    return { action: 'hold', clearGuard: false };
  }
  /* unconfirmed 范围口径（全引擎统一）：
     submitted=已提交/结果未知，绝不重提，只查状态；
     not-submitted=明确未提交，可前台 relay/续跑一次；
     relogin-unverified=已重登但进账未核实，只查状态不重复登录；
     relayed 结果已前台过一轮，任何外层都不再 relay。 */
  function ckUnconfirmedScope(res) {
    if (!res || res.kind !== 'unconfirmed') return 'none';
    if (res.submitted || res.ambiguous) return 'submitted';
    if (res.reloginOk) return 'relogin-unverified';
    if (res.notSubmitted) return 'not-submitted';
    return 'submitted';
  }
  /* 回落决策：unconfirmed 未提交→autock resume 续跑执行器；
     已提交 ambiguous→不再开页重提；manual→最终交还手动（明说手动点）。 */
  function ckFallbackDecision(input) {
    input = input || {};
    if (input.needCfgPick) return { mode: 'browse', manualPick: true, resume: false };
    var gck = input.gck || null;
    if (!gck) return { mode: 'browse', manual: true, resume: false };
    if (gck.kind === 'unconfirmed') {
      if (gck.relayed) return { mode: 'none', resume: false, reason: 'already-relayed' };
      if (gck.submitted || gck.ambiguous || (!gck.notSubmitted && !gck.reloginOk)) return { mode: 'none', resume: false, reason: 'ambiguous' };
      if ((gck.resumeOk || gck.notSubmitted) && !input.resumeTried) {
        return { mode: 'autock', resume: true };
      }
      return { mode: 'none', resume: false, reason: 'unconfirmed-check' };
    }
    if (gck.kind === 'manual') return { mode: 'browse', manual: true, resume: false };
    if (gck.kind === 'fail' && gck.sessionStillValid && gck.action === 'openpage') {
      return { mode: 'browse', manual: true, resume: false, authAssist: true };
    }
    return { mode: 'none', resume: false, reason: gck.kind || 'none' };
  }
  /* 出口守卫动作：已点击（无论 netHits，请求可能未被钩子观测到）或
     结果未知都落标保留，靠守卫门核状态决定下次续跑；只有明确未点击
     的出口（verify/manual/fail 等）才清守卫。 */
  function ckGuardActionForOutcome(o) {
    o = o || {};
    if (o.submitted || o.unknown || o.clicked) return 'mark';
    return 'clear';
  }
  /* 显示用路径脱敏：列表/日志/横幅只显示路径，查询参数（含 token）绝不明文 */
  function ckDisplayPath(u) {
    var t = String(u || '').trim();
    if (!t) return '';
    try { var x = new URL(t, 'https://x.invalid'); return x.pathname || '/'; }
    catch (e) { return t.split(/[?#]/)[0]; }
  }
  /* dry 判定：命中卡片无内层按钮不报绿；定位到按钮也注明未实点。 */
  /* 手动已签强证据分级（全类型通用）：精确「今日已签到/今日已领/
     已完成今日签到/already checked in today」才算强，可自动同步已签；
     裸「已签到/已领取」、disabled、说明文字都是弱证据，不假标。
     ACT_JS strongAlready 与后台 mapResult 同口径；重登型不吃此证据。 */
  function ckStrongAlreadyText(t) {
    /* 结构判定第一层（文本）：整句锚定+长度上限，子串不算强。
       「今日已领取额度明细」「公告：今日已签到…」「claimed today
       yesterday」都是说明/历史/公告语境，绝不假标。页面层还须
       控件/状态区上下文+无任何可点签到钮（ACT strongAlreadyStruct）。 */
    var s = String(t || '').replace(/\s+/g, ' ').trim();
    /* 英文强文案本身 24 字（already checked in today），带标点/短后缀
       超 24；长度上限按语言分：中文整句 ≤24，英文锚定整句 ≤40。 */
    if (!s || s.length > 40) return false;
    if (/尚未|未签到|未领取|未打卡|还没有|没签到|昨日|昨天|明细|记录|历史|公告|说明|规则|详情|列表|累计/.test(s)) return false;
    if (/not (already|checked|claimed|signed)|unclaimed|not yet|yesterday/i.test(s)) return false;
    if (s.length > 24 && /[\u4e00-\u9fff]/.test(s)) return false;
    var mCn = s.match(/^(今日已签到|今日已领取|今日已领|已完成今日签到|今日签到完成)/);
    if (mCn) {
      var restCn = s.slice(mCn[1].length);
      return restCn.length <= 10 && (restCn === '' || /^[\s，。,.!！:：+＋]/.test(restCn));
    }
    var mEn = s.match(/^(already checked in today|already claimed today|checked in today|claimed today.s reward)/i);
    if (mEn) {
      var restEn = s.slice(mEn[1].length);
      return restEn.length <= 10 && (restEn === '' || /^[\s,.!]/.test(restEn));
    }
    return false;
  }
  function ckDryVerdict(r) {
    if (!r) return null;
    var chTag = '';
    if (r.chPassed) {
      var ms = Number(r.chMs) || 0;
      chTag = ms >= 100 ? ('（已过验证 ' + (ms / 1000).toFixed(1) + 's）') : '（已过验证）';
    }
    var pathN = (Number(r.stepsUsed) || 0) + (Number(r.navUsed) || 0);
    var menuTag = pathN > 0 ? ('经 ' + pathN + ' 步菜单') : ((Number(r.expanded) || 0) > 0 ? '经自动展开菜单' : '');
    /* R1：dry 只认结构判定 strongAlready（控件/状态区整句强文案+无
       可点签到钮，ACT strongAlreadyStruct）。文本层整句/禁用按钮文案
       不得覆盖显式 strongAlready=false，否则公告/历史/多活动残留
       文案假标已签。强文案与可点签到钮并存时可点钮赢。 */
    if (r.btnEnabled !== true && r.strongAlready === true) {
      return { ok: true, already: true, strongAlready: true, kind: 'ok', mode: 'page',
        btnEnabled: false, btnDisabled: !!r.btnDisabled,
        text: '今日已签到（检测未实点）' + chTag };
    }
    if (r.needRegion) {
      var wm = String(r.text || '').match(/『([^』]+)』/);
      return { ok: false, kind: 'needregion', mode: 'page', needRegion: true,
        btnEnabled: false, btnDisabled: false,
        text: '没找到' + (wm ? ('『' + wm[1] + '』') : '签到按钮') + '，可点选页确认签到页，或打开页面圈选区域（检测未实点）' + chTag };
    }
    if (r.cardOnly) {
      return { ok: false, kind: 'cardonly', mode: 'page', cardOnly: true,
        btnEnabled: false, btnDisabled: !!r.btnDisabled,
        text: '找到签到卡片但没定位到按钮（检测未实点）·可点选页重新定位' + chTag };
    }
    if (r.btnDisabled || r.waitEnable) {
      /* 禁用按钮不能证实未签：不报绿。文案带实际命中的按钮文字，
         原因不只归安全验证——已签/未到时间/额度状态都可能不可点。 */
      var _disTxt = String(r.text || '').trim();
      return { ok: false, kind: 'waitenable', mode: 'page', waitEnable: true,
        btnEnabled: false, btnDisabled: true,
        text: (_disTxt ? ('找到「' + _disTxt.slice(0, 16) + '」但当前不可点（检测未实点）') : '签到按钮待启用（检测未实点）')
          + '·可能今日已签/待安全验证/未到领取时间' + chTag };
    }
    if (r.triggerable && r.already && r.strongAlready === true && r.btnEnabled !== true) {
      return { ok: true, already: true, strongAlready: true, kind: 'ok', mode: 'page',
        btnEnabled: false, btnDisabled: !!r.btnDisabled,
        text: '今日已签到（检测未实点）' + chTag };
    }
    if (r.triggerable && r.found && r.btnEnabled === true) {
      var byLabel = r.matchedBy === 'custom-variant' ? '自定义词变体'
        : (r.matchedBy === 'sel' ? '自定义选择器'
        : (r.matchedBy === 'text' ? '自定义按钮文字'
        : (r.matchedBy === 'anchor' ? '位置与上下文锚点'
        : (r.matchedBy === 'kw' ? '模糊关键词'
        : (r.matchedBy === 'pos' ? '屏幕位置锚点' : '签到按钮')))));
      var ifTag = r.viaIframe ? '（内嵌页穿透）' : '';
      return { ok: true, kind: 'ok', mode: 'page', btnEnabled: true, btnDisabled: false,
        text: '可定位签到按钮（检测未实点）· ' + (menuTag ? (menuTag + '命中') : '命中') + byLabel + '「' + (r.text || '签到') + '」' + ifTag + chTag };
    }
    return null;
  }
  /* 签到失败原因一句话（用户追问恢复）：失败横幅/结果带具体原因，
     成功/已签返回空串不带多余信息；诊断细节仍进 ckDiagLog。
     站点返回原因（netErr/站点提示）优先透传，不再被通用文案吞掉。 */
  function ckFailReasonText(res, opts) {
    if (!res || res.kind === 'done' || res.kind === 'already') return '';
    /* 横幅一句话截 40 字；结果页/提示传 {full:true} 显示站点原因全文，
       不再让用户只看到前 40 字猜后半句。 */
    var full = !!(opts && opts.full);
    function short(t) { t = String(t || '').trim(); return (!full && t.length > 40) ? (t.slice(0, 40) + '…') : t; }
    if (res.netErr) return '签到失败：' + short(res.netErr);
    var text = String(res.text || '');
    var siteMsg = text.match(/站点提示：([^·]+)/);
    if (siteMsg) return '签到失败：' + short(siteMsg[1]);
    if (res.kind === 'expired' || res.kind === 'nologin' || res.needLogin) {
      return (full && res.info) ? ('签到失败：登录过期（' + short(res.info) + '）') : '签到失败：登录过期';
    }
    if (res.kind === 'verify' || res.verify || res.challenge) return '签到失败：验证未通过';
    if (res.needRegion || res.kind === 'manual' || res.kind === 'needregion') {
      var word = text.match(/『([^』]+)』/);
      if (/区域内/.test(text)) return '签到失败：区域内未找到' + (word ? ('『' + word[1] + '』') : '签到按钮');
      return '签到失败：未找到' + (word ? ('『' + word[1] + '』') : '签到按钮');
    }
    if (/^签到失败/.test(text)) return short(text);
    if (text) return '签到失败：' + short(text.replace(/·.*$/, '').trim() || text);
    return '签到失败：未确认成功';
  }
  /* dry 证据证实未签的唯一口径：显式启用按钮。禁用/无 btnEnabled 的
     旧结果一律不证实，守卫不清（防误判未签双提）。 */
  function ckDryProvesUnchecked(pr) {
    return !!(pr && pr.ok && pr.btnEnabled === true && !pr.btnDisabled
      && !pr.already && !pr.alreadyHint && !pr.cardOnly && !pr.waitEnable);
  }
  /* 守卫命中先核状态：流水→家族状态强证据→页面 dry 按钮态。
     只认强证据：claimed 落戳、strongUnchecked/checked_in_today=false/
     启用中的签到按钮证实未签；弱信号一律 unknown（hold 不重提）。 */
  async function ckResolveGuardEvidence(st) {
    try {
      var logEv = await verifyReloginCheckinLog(st);
      if (logEv && logEv.found) return { state: 'claimed', source: 'log', amount: logEv.amount };
    } catch (eLog) { typeof diagSwallow === 'function' && diagSwallow('04:guardEvidence:log', eLog); }
    try {
      var cred = getCred(st) || {};
      var fam = stationFamily(st);
      if (fam === 'sub2') {
        if (typeof ensureSub2FreshToken === 'function') {
          try { await ensureSub2FreshToken(st, cred, 180); } catch (eSubF) { typeof diagSwallow === 'function' && diagSwallow('04:4598', eSubF); }
        }
        var styles = st.checkinStyle ? [st.checkinStyle, st.checkinStyle === 'a' ? 'b' : 'a'] : ['a', 'b'];
        for (var i = 0; i < styles.length; i++) {
          var sres = styles[i] === 'a' ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred);
          if (!sres || sres.absent || sres.error || sres.unknown) continue;
          if (sres.claimed) return { state: 'claimed', source: 'sub2-status' };
          if (sres.strongUnchecked) return { state: 'unchecked', source: 'sub2-status' };
        }
      } else if (fam === 'voapi' || (st.adapterResolved === 'generic' && st.genStyle === 'chatgpt2api')) {
        var vs = fam === 'voapi' ? await voapiCkStats(st, cred) : await genericCkStats(st, cred);
        if (vs && !vs.absent && !vs.error && !vs.unknown) {
          if (vs.claimed) return { state: 'claimed', source: fam + '-status' };
          if (vs.strongUnchecked) return { state: 'unchecked', source: fam + '-status' };
        }
      } else if (fam !== 'generic' && st.veloera) {
        var useSessionV = !(cred.token && cred.userId);
        var authV = await newApiCkAuth(st, cred, useSessionV);
        if (!(useSessionV && authV.expired)) {
          var gv = await authV.fetcher(siteOrigin(st) + '/api/user/check_in_status',
            { headers: authV.headers, timeoutMs: 6500 });
          var gvj = parseJsonSafe(gv && gv.text);
          if (gv && gv.ok && gvj && gvj.success !== false && gvj.data && gvj.data.enabled !== false) {
            var claimedV = ckTodayClaimedFromData(gvj.data, st);
            if (claimedV === true) return { state: 'claimed', source: 'veloera-status' };
            if (claimedV === false) return { state: 'unchecked', source: 'veloera-status' };
          }
        }
      } else if (fam !== 'generic' && !st.veloera) {
        var useSession = !(cred.token && cred.userId);
        var auth = await newApiCkAuth(st, cred, useSession);
        if (!(useSession && auth.expired)) {
          var g = await auth.fetcher(siteOrigin(st) + '/api/user/checkin',
            { headers: auth.headers, timeoutMs: 6500 });
          var gj = parseJsonSafe(g && g.text);
          if (g && g.ok && gj && gj.success !== false && gj.data && gj.data.enabled !== false) {
            var claimed = ckTodayClaimedFromData(gj.data, st);
            if (claimed === true) return { state: 'claimed', source: 'newapi-status' };
            if (claimed === false) return { state: 'unchecked', source: 'newapi-status' };
          }
        }
      }
    } catch (eSt) { typeof diagSwallow === 'function' && diagSwallow('04:guardEvidence:status', eSt); }
    try {
      if (hasWebAct() && (hasCustomCheckinPage(st) || st.ckNeedVisible)) {
        var pUrl = st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st);
        var pr = await dryProbeCheckinPage(st, pUrl, st.ckBtnSelector || '', st.ckBtnText || '',
          st.ckSteps, st.ckBtnAnchor);
        if (ckDryProvesUnchecked(pr)) {
          return { state: 'unchecked', source: 'page-dry' };
        }
      }
    } catch (eDry) { typeof diagSwallow === 'function' && diagSwallow('04:guardEvidence:dry', eDry); }
    return { state: 'unknown', source: 'none' };
  }
  /* 守卫门：无守卫放行；命中先核状态再决定续跑/落戳/hold。
     返回 null=放行；否则为签到结果对象。 */
  async function ckGuardGate(st, opts) {
    var guardTs = (typeof ckSubmitGuardTs === 'function') ? ckSubmitGuardTs(st) : 0;
    if (!guardTs) return null;
    var evidence = (await ckResolveGuardEvidence(st)) || { state: 'unknown', source: 'none' };
    var d = ckGuardDecision({ guardTs: guardTs, evidence: evidence, force: !!(opts && opts.force),
      idempotentDaily: !!((typeof isVisitCk === 'function' && isVisitCk(st))
        || (typeof isReloginCk === 'function' && isReloginCk(st))),
      guardAgeMs: Date.now() - guardTs });
    ckDiagLog(st, 'guard-gate guardTs=' + guardTs + ' evidence=' + evidence.state + '/' + evidence.source
      + ' action=' + d.action);
    if (d.action === 'already') {
      if (evidence.amount != null && evidence.amount > 0) recordCkIncome(st, evidence.amount, 'guard_log');
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '流水/状态已核实今日已签到' };
    }
    if (d.action === 'clear-proceed') {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return null;
    }
    return { kind: 'unconfirmed', submitted: true, ambiguous: true,
      text: '已提交待确认·先核验状态，未证实未签不重提' };
  }
  /* 已签显示同步（2026-12-26）：守卫 hold / 未确认的账号，刷新成功后
     主动回读状态/流水证实已签并清守卫落戳——此前只在再次点签到时才
     核，实际已签的站一直显示未签/待确认。只读核验，绝不重提。 */
  var _ckAlreadySyncBusy = false;
  async function syncAlreadyCheckinAfterRefresh(targets) {
    if (_ckAlreadySyncBusy || !targets || !targets.length) return;
    _ckAlreadySyncBusy = true;
    try {
      var changed = false;
      _loadCkGuardStore();
      for (var ti = 0; ti < targets.length; ti++) {
        if (ti && ti % 6 === 0) await sleepMs(8);
        var st = targets[ti]; if (!st || !byId(st.id)) continue;
        var accts = ensureAccounts(st);
        for (var ai = 0; ai < accts.length; ai++) {
          var a = accts[ai]; if (!a) continue;
          if (a.checkin === 'done' && a.checkinDay === stationTodayStr(st)) continue;
          var guardKey = acctKeyOf(st, a) + '|' + stationTodayStr(st);
          if (!_ckSubmitGuard[guardKey] && !ckReloginUnconfirmedAtOf(a) &&
              !(getCredReadOnly(st, a) || {}).ckSubmittedAt) continue;
          var runner = makeAcctRunner(st, a);
          var guardTs = (typeof ckSubmitGuardTs === 'function') ? ckSubmitGuardTs(runner) : 0;
          var uncAt = (typeof ckReloginUnconfirmedAtOf === 'function') ? ckReloginUnconfirmedAtOf(runner) : 0;
          if (!guardTs && !uncAt) continue;
          if (runner.state === 'needlogin') continue;
          var gate = await ckGuardGate(runner, {});
          commitAcctRunner(runner);
          if (gate && gate.kind === 'already') changed = true;
        }
      }
      if (changed) { saveStations(); refreshUiSync(); }
    } catch (eSync) { typeof diagSwallow === 'function' && diagSwallow('04:syncAlready', eSync); }
    finally { _ckAlreadySyncBusy = false; }
  }
async function dryProbeCheckinPage(st, url, sel, text, steps, anchor) {
    if (!hasWebAct()) {
      return { ok: false, kind: 'noact', mode: 'page', text: '当前为预览环境 · 真机可实测页面触发', at: Date.now() };
    }
    var hint = buildCkHint(st, { sel: sel || '', text: text || '', steps: steps !== undefined ? steps : (st && st.ckSteps), anchor: anchor !== undefined ? anchor : (st && st.ckBtnAnchor), dry: 1 });
    var runProbeBody = function (hasSlot) {
      return withOriginWebLock(siteOrigin(st), async function () {
        await prepareAccountWebRequest(st);
        return await webActNative(url, hint, hasSlot ? { _hasSlot: true } : undefined);
      });
    };
    var probeRaw = function () {
      return (typeof withWebActSlot === 'function')
        ? withWebActSlot(function () { return runProbeBody(true); })
        : runProbeBody(false);
    };
    var r = await probeRaw();
    /* dry 重试：首探没找到（needRegion/未定位）可能是 SPA 迟到渲染或
       菜单/滚动展开未完成，隔 1.2s 真页再探一次；已签/验证/登录/取消类
       终局不重试。执行链同 ACT_JS，检测重试口径与执行一致。 */
    if (r && !r.cancelled && !r.error && !r.timeout && !r.needLogin && !r.challenge && !r.already && !r.alreadyHint
        && (r.needRegion || (!r.triggerable && !r.cardOnly))) {
      await sleepMs(1200);
      var r2 = await probeRaw();
      if (r2 && !r2.cancelled && !r2.error && !r2.timeout) r = r2;
      else if (r2 && r2.cancelled) r = r2;
    }
    if (r && r.cancelled) {
      return { ok: false, kind: 'cancelled', mode: 'page', text: '已停止检测', at: Date.now() };
    }
    if (!r || r.error || r.timeout) {
      return { ok: false, kind: 'timeout', mode: 'page', text: '无法触发 · 签到页加载超时或异常', at: Date.now() };
    }
    if (r.needLogin) {
      return { ok: false, kind: 'expired', mode: 'page', text: '无法触发 · 签到页跳转到了登录页（需重登）', at: Date.now() };
    }
    if (r.challenge) {
      return { ok: false, kind: 'challenge', mode: 'page', text: '受阻 · 人机验证未自动通过，需本人处理', at: Date.now() };
    }
    if (r.alreadyHint && r.strongAlready && r.btnEnabled !== true) {
      /* 强证据：页面精确今日已签文案且无可点签到钮，官网/App 手动签后
         检测即同步已签，不要求手点选已签。 */
      return { ok: true, already: true, strongAlready: true, kind: 'ok', mode: 'page',
        btnEnabled: false, btnDisabled: !!r.btnDisabled, chPassed: !!r.chPassed, chMs: r.chMs || 0,
        text: '今日已签到（页面强证据已同步）', at: Date.now() };
    }
    if (r.alreadyHint) {
      /* P1: 弱提示（禁用按钮等）不落戳，须状态接口/流水复核 */
      return { ok: false, alreadyHint: true, kind: 'hint', mode: 'page', btnEnabled: r.btnEnabled === true, btnDisabled: !!r.btnDisabled, chPassed: !!r.chPassed, chMs: r.chMs || 0,
        text: '页面文案提示今日已签（未核实）· 需状态接口或流水确认', at: Date.now() };
    }
    var dryV = ckDryVerdict(r);
    if (dryV) {
      return Object.assign({}, dryV, { chPassed: !!r.chPassed, chMs: r.chMs || 0, at: Date.now() });
    }
    return { ok: false, kind: 'notfound', mode: 'page',
      text: '无法触发 · 未找到可点签到按钮（当前落页 ' + ckDisplayPath(r.url || url) + '）', at: Date.now() };
  }
  /* W35：模式顺序单一口径。配置了页面按钮/步骤的站页面优先、ckApi 降级；
     纯 ckApi 站不变。 */
  /* 标准家族接口判定（与后台 Rust is_std_api_fam / Java stdFam 同口径）：
     家族站即使没手填 ckApi 也有真接口路径，ckApiFirst 必须对它生效。 */
  function ckStdApiFam(st) {
    if (!st) return false;
    return st.adapterResolved === 'newapi' || st.adapterResolved === 'sub2' || st.adapterResolved === 'voapi'
      || st.type === 'newapi' || st.type === 'webview'
      || (st.adapterResolved === 'generic' && st.genStyle === 'chatgpt2api');
  }
  function ckHasApiPath(st) {
    return !!((st && st.ckApi && st.ckApi.url) || ckStdApiFam(st));
  }
  function ckModeHintText(order, flags) {
    order = order || [];
    /* 重登型优先级最高：执行顺序只报重登，不再与橙框自相矛盾报直调接口 */
    if (flags && flags.relogin) {
      return '本站执行顺序：重登型签到（前台静默重登 ' + (flags.provider || '第三方账号') + ' 即签到，后台静默重登签到，人机/两步验证过不了才通知打开 App）';
    }
    if (order.length > 1 && order[0] === 'api') return '本站执行顺序：接口优先（已勾选），先直调接口，明确未受理才回页面（防双提交）';
    if (order.length > 1) return '本站执行顺序：页面按钮优先，页面明确未触发时才降级直调接口（防双提交）';
    if (order[0] === 'page') return '本站执行顺序：页面按钮签到（前台点击；首次手动后后台离屏静默签到，设置明确关闭则不执行，验证不过通知打开）';
    if (order[0] === 'api') return '本站执行顺序：直调接口签到（后台可执行）';
    return '本站执行顺序：家族默认接口/页面自动发现';
  }
  function ckModeOrder(flags) {
    flags = flags || {};
    /* 前后台统一：默认页面优先（明确未提交才降级接口）；仅用户在
       签到设置显式勾「接口优先」(ckApiFirst) 时才接口优先，两端同口径。 */
    if (flags.hasPage && flags.hasApi && flags.apiFirst) return ['api', 'page'];
    if (flags.hasPage && flags.hasApi) return ['page', 'api'];
    if (flags.hasPage) return ['page'];
    if (flags.hasApi) return ['api'];
    return [];
  }
  /* 区分用户手动页面配置 vs 站型包/自动学习页面标记：
     手动页面或 ckNeedVisible 保持页面优先；标准 API 家族(newapi/sub2/voapi)
     无手动页面且非 ckNeedVisible 时自动接口优先，避免离屏 WebView 池被打爆。 */
  function ckHasManualPageCfg(st) {
    if (!st) return false;
    var manualPage = !!(st.ckPage && !st.ckPageDefault && st.ckPage !== st.pluginCkPage);
    var manualBtn = !!(st.ckBtnText && st.ckBtnTextSrc !== 'learned');
    var manualSel = !!(st.ckBtnSelector && st.ckBtnTextSrc !== 'learned');
    var manualAnchor = !!(normalizeCkAnchor(st.ckBtnAnchor) && st.ckAnchorKwSrc !== 'learned');
    return !!(manualPage || manualBtn || manualSel || hasCkSteps(st) || manualAnchor || st.ckBtnRegion);
  }
  /* ckNeedVisible 语义拆分（P0-2）：只有真「必须前台」才算有效——
     站型包 fallback 含 visible 只是兜底可前台，旧版同步误写成
     ckNeedVisible=true 把星驰/chat 接口优先关掉。来源标记：
     manual/learned/pack-visible=真需前台；pack-fallback=仅兜底。
     存量无来源标记但绑定站型包且模式非 visible 的 true，按旧误写
     残留处理（不算真需前台）；无包/模式 visible 的存量照旧认。 */
  function ckEffectiveNeedVisible(st) {
    if (!st || !st.ckNeedVisible) return false;
    if (st.ckNeedVisibleSrc === 'pack-fallback') return false;
    if (!st.ckNeedVisibleSrc && st.pluginId && st.pluginCheckinMode
        && st.pluginCheckinMode !== 'visible') return false;
    return true;
  }
  function ckShouldAutoApiFirst(st) {
    if (!st) return false;
    if (st.ckApiFirst) return true;
    var fam = (typeof stationFamily === 'function') ? stationFamily(st) : (st.adapterResolved || st.type || '');
    var isCoreStdApi = (fam === 'newapi' || fam === 'sub2' || fam === 'voapi'
      || st.adapterResolved === 'newapi' || st.adapterResolved === 'sub2' || st.adapterResolved === 'voapi');
    /* generic（chat 类）同样接口先行：tryFamilyApiCheckinOnly 状态
       接口明确无接口/未启用才返 null 回页面，不会盲 POST。 */
    var isGeneric = (fam === 'generic' || st.adapterResolved === 'generic');
    if (!isCoreStdApi && !isGeneric) return false;
    if (ckEffectiveNeedVisible(st)) return false;
    if (ckHasManualPageCfg(st)) return false;
    return true;
  }
  function ckIsBatchPageHeavy(st) {
    if (!st) return false;
    if (isReloginCk(st) || isVisitCk(st)) return true;
    var hasCustomPage = hasCustomCheckinPage(st);
    var hasCustomApi = !!(st.ckApi && st.ckApi.url);
    var isStdFam = ckStdApiFam(st);
    if (ckEffectiveNeedVisible(st) && (!isStdFam || hasCustomPage) && !st.ckApiFirst) return true;
    if (hasCustomPage && !ckShouldAutoApiFirst(st) && !hasCustomApi) return true;
    if (!isStdFam && !hasCustomApi && st.adapterResolved === 'generic' && st.genStyle !== 'chatgpt2api'
        && !ckShouldAutoApiFirst(st)) return true;
    return false;
  }
  /* R2：检测假绿口径——unverifiedLive（配置就绪/格式校验/仅测连通）不计可触发 */
  function ckDiagVerified(diag) {
    return !!(diag && diag.ok && !diag.unverifiedLive);
  }
  /* 未核实防重复守卫独立落字段 ckReloginUnconfirmedAt（账号级，
     ACCT_FIELDS 同步/落盘）：此前只寄存在 ckTriggerDiag 里，批量/
     保存后自动验的 config-ready diag、冷却 blocked diag 一冲写，
     30 分钟内再点检测就重复 OAuth。diag 只是展示，守卫不随它走；
     旧版 diag 里的 reloginOk 未核实戳仍认（升级迁移）。 */
  function ckReloginUnconfirmedAtOf(st) {
    if (!st) return 0;
    var at = Number(st.ckReloginUnconfirmedAt) || 0;
    var dg = st.ckTriggerDiag;
    if (dg && dg.mode === 'relogin' && dg.reloginOk && dg.unverifiedLive && Number(dg.at) > at) at = Number(dg.at);
    return at;
  }
  function ckMarkReloginUnconfirmed(st, at) {
    if (st) st.ckReloginUnconfirmedAt = at || Date.now();
  }
  /* 守卫是否在 30 分钟窗口内（检测与正式签到共用同一口径）：未来戳
     只认 30 分钟内的小幅时钟偏差，远未来戳（时钟回拨/坏数据）失效——
     只比 (now-at)<30m 时负差恒成立，正式签到会被无限期只查流水挡住。 */
  function ckReloginUnconfirmedRecent(st, now) {
    var at = ckReloginUnconfirmedAtOf(st);
    var t = Number(now) || Date.now();
    return !!(at && (t - at) < 30 * 60 * 1000 && (at - t) < 30 * 60 * 1000);
  }
  /* diag 统一写口（preserve-verified 全表）：未实测 diag（config-ready/
     格式校验/仅测连通）与冷却/无材料/无桥这类「没测成」diag 不许
     降级已实测绿灯；显式实测的鲜失败（fail/expired 等）是新证据，
     照常覆盖。守卫字段不在此列，任何 diag 写都不碰它。 */
  function ckWriteTriggerDiag(st, diag) {
    if (!st || !diag) return diag;
    var prev = st.ckTriggerDiag;
    /* preserve 旧绿口径（第二轮 P2）：只保留今日同 mode 的已实测绿；
       陈旧绿（跨站日）或异 mode 绿（配置已换类型）不许盖住新鲜
       未实测结果冒充今日可触发。 */
    var prevFresh = prev && !(typeof ckDiagStale === 'function' && ckDiagStale(prev, st));
    if (prev && prev !== diag && prevFresh && ckDiagVerified(prev)
      && (!diag.mode || !prev.mode || diag.mode === prev.mode)
      && (diag.unverifiedLive || diag.kind === 'blocked' || diag.kind === 'noweb'
        || diag.kind === 'nologin' || diag.kind === 'error')) {
      return prev;
    }
    st.ckTriggerDiag = diag;
    return diag;
  }
  /* 真跑检测防重入：直调/首访显式检测同账号并发只许一枪在飞，
     第二枪不重复发送、报未实测等第一枪结果落 diag。 */
  var _ckLiveDetectInFlight = {};
  function ckLiveDetectEnter(st) {
    var k = (typeof acctKeyOf === 'function' ? acctKeyOf(st) : '') || (st && st.id) || '';
    if (!k || _ckLiveDetectInFlight[k]) return false;
    _ckLiveDetectInFlight[k] = true;
    return true;
  }
  function ckLiveDetectExit(st) {
    var k = (typeof acctKeyOf === 'function' ? acctKeyOf(st) : '') || (st && st.id) || '';
    if (k) delete _ckLiveDetectInFlight[k];
  }
  /* 新鲜基线（第二轮 P1-3）：真跑直调/首访前余额基线必须新鲜
     （2 分钟内真拉取、非 stale 回填），否则先真刷新一次；刷新后
     仍不新鲜则 bal=null——进账只认流水/回执，绝不拿陈旧基线
     的 delta 把此前已发生的上涨误记成本次签到。 */
  function ckBalFresh(st, nowMs) {
    if (!st || !st.live || st.live.balance == null || st.live.balanceStale) return false;
    var at = Number(st.live.balanceAt || st.live.updatedAt) || 0;
    var now = (nowMs != null && isFinite(Number(nowMs))) ? Number(nowMs) : Date.now();
    return !!(at && Math.abs(now - at) <= 60000 && typeof readLiveBal === 'function' && readLiveBal(st) != null);
  }
  async function ckFreshBaseline(st) {
    if (ckBalFresh(st)) return { bal: readLiveBal(st), fresh: true };
    if (typeof refreshStation === 'function') {
      try { await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true }); } catch (eFb) { typeof diagSwallow === 'function' && diagSwallow('04:ckFreshBaseline', eFb); }
    }
    return ckBalFresh(st) ? { bal: readLiveBal(st), fresh: true } : { bal: null, fresh: false };
  }
  /* 重登型检测决策：显式点检测才真跑静默重登（重登即签到，无 dry 形态）；
     保存后自动验/批量检测不偷跑 OAuth，只报配置就绪且不覆盖已实测绿灯；
     已签证据（亲历/流水）优先于一切，不重复 OAuth、不重复发额度；
     冷却中不绕行防撞限流；刚重登未核实进账时只查流水不重复登录。 */
  function ckReloginDetectDecision(input) {
    input = input || {};
    if (input.witnessToday) return { action: 'already-witness' };
    if (input.logFound) return { action: 'already-log' };
    if (!input.live) {
      return input.verifiedDiag ? { action: 'preserve-verified' } : { action: 'config-ready' };
    }
    if (!input.hasWeb) return { action: 'noweb' };
    if (input.blocked) return { action: 'blocked' };
    if (input.recentUnconfirmed) return { action: 'recent-unconfirmed' };
    if (!input.hasMaterial) return { action: 'nomaterial' };
    return { action: 'live' };
  }
  function ckReloginDiagFromResult(res, provider) {
    res = res || {};
    var prov = provider || '第三方账号';
    if (res.kind === 'done') {
      return { ok: true, kind: 'ok', mode: 'relogin', bgSupport: false,
        text: '实测通过 · 已静默重登 ' + prov + ' 并核实签到' + (res.text ? ('（' + res.text + '）') : '') + ' · 后台静默重登签到，人机/两步验证过不了才通知打开 App', at: Date.now() };
    }
    if (res.kind === 'already') {
      return { ok: true, kind: 'ok', mode: 'relogin', bgSupport: false, already: true,
        text: res.noRelogin
          ? ('实测通过 · ' + (res.text || '今日已签到') + ' · 后台静默重登签到，人机/两步验证过不了才通知打开 App')
          : ('实测通过 · 重登 ' + prov + ' 后核实今日已签到，未重复发放 · 后台静默重登签到，人机/两步验证过不了才通知打开 App'),
        at: Date.now() };
    }
    if (res.kind === 'unconfirmed' && res.reloginOk) {
      return { ok: true, kind: 'unconfirmed', mode: 'relogin', bgSupport: false, unverifiedLive: true, reloginOk: true,
        text: '已真跑重登 ' + prov + '，进账未核实 · ' + (res.text || '签到未确认') + ' · 核实前不重复重登，只查流水', at: Date.now() };
    }
    return { ok: false, kind: res.kind === 'manual' ? 'blocked' : 'fail', mode: 'relogin', bgSupport: false,
      text: '实测未通过 · ' + (res.text || '重登签到未确认'), at: Date.now() };
  }
  var _ckReloginDetectInFlight = {};
  /* R3：visit GET 带 Authorization（与 Rust auth_headers 同口径：webToken 优先，
     其次 webAccessToken；newapi 家族带 New-Api-User），纯 token 站也能触发首访 */
  function visitAuthHeaders(st, cred) {
    var hd = {};
    cred = cred || {};
    if (cred.webToken) hd['Authorization'] = 'Bearer ' + cred.webToken;
    else if (cred.webAccessToken) hd['Authorization'] = 'Bearer ' + cred.webAccessToken;
    var uid = cred.userId || cred.webUserId;
    if (uid && typeof stationFamily === 'function' && stationFamily(st) === 'newapi') {
      hd['New-Api-User'] = String(uid);
      if (st && st.veloera) hd['Veloera-User'] = String(uid);
    }
    return hd;
  }
  /* R5/P2：模式冲突组合动态警告（已有组合打开设置/保存时也提示，不只切换时） */
  function ckModeConflictText(flags) {
    flags = flags || {};
    if (flags.relogin && (flags.visit || flags.visible)) {
      return '当前同时开启了重登型与' + (flags.visit ? '首登即领' : '安全验证型') +
        '：重登型优先级最高，将优先于' + (flags.visit ? '首登即领' : '安全验证模式') + '执行，若只需后者请关闭重登型';
    }
    if (flags.visit && (flags.hasPage || flags.hasApi)) {
      return '当前同时配置了首登即领与页面按钮/接口：页面按钮/接口优先于首登即领执行，首登即领仅在无页面/接口配置时生效';
    }
    if (flags.visible && flags.visit) {
      return '当前同时开启了安全验证型与首登即领：安全验证仅在页面按钮签到时生效';
    }
    return '';
  }
  /* R5：过验证后移除自动记录的 ckApi 必须明示，不静默删 */
  function dropLearnedCkApiAfterChallenge(st) {
    if (st && st.ckApi && !st.ckApi.custom) {
      delete st.ckApi;
      if (st._parentSt) delete st._parentSt.ckApi;
      return ' · 已移除自动记录的接口（过验证后改走页面签到，手填接口不受影响）';
    }
    return '';
  }
  /* W38：ckApi Content-Type 推断。headers 优先；body 像 JSON 判 json、
     像 form 判 form-urlencoded（不回落 json）；body 未变/为空保留旧 ct。 */
  function inferCkApiCt(body, headers, prevCt, prevBody) {
    if (headers && typeof headers === 'object') {
      var hk = Object.keys(headers).filter(function (k) { return k.toLowerCase() === 'content-type'; })[0];
      if (hk && headers[hk]) return String(headers[hk]);
    }
    var b = String(body || '').trim();
    if (!b) return prevCt || 'application/json';
    if (prevCt && b === String(prevBody || '').trim()) return prevCt;
    if (/^[\[{]/.test(b)) {
      try { JSON.parse(b); return 'application/json'; } catch (eJ) { typeof diagSwallow === 'function' && diagSwallow('04:inferCkApiCt:json', eJ); }
    }
    if (/^[A-Za-z0-9_.\-\[\]]+=[^&]*(?:&[A-Za-z0-9_.\-\[\]]+=[^&]*)*$/.test(b)) return 'application/x-www-form-urlencoded';
    return prevCt || 'application/json';
  }
  /* W41：等待设置对家族直签/ckApi/visit 同样生效，单独设等待能触发 */
  function shouldWaitCkDelay(st, opts) {
    if (opts && (opts.manual || opts.skipDelay)) return false;
    return Number(st && st.ckDelaySec) > 0;
  }
  async function ckDelayWait(st, opts) {
    var sec = Number(st && st.ckDelaySec) || 0;
    if (sec <= 0) return;
    if (sec > 30) typeof diagSwallow === 'function' && diagSwallow('04:ckDelayWait:cap', new Error('ckDelaySec=' + sec + ' 截断为 30'));
    var until = Date.now() + Math.min(30, sec) * 1000;
    while (Date.now() < until) {
      if (ckIsAbortedNow(opts)) return;
      await sleepMs(Math.min(250, until - Date.now()));
    }
  }
  /* 重登型检测：显式点检测（opts.liveRelogin）真跑与正式签到同一条
     静默重登链（runReloginCheckinOnce：串行门/预算/回滚/证据链全复用，
     checked_in 绑账号）；保存后自动验与批量检测不偷跑 OAuth。
     会话已失效但有 OAuth 快照/密码材料时照样可实测，不再假报未登录。 */
  /* 弹窗检测回填已存配置时 override 恒非空；与已存一致视为未改配置，
     今日已签短路绿灯才在弹窗里也生效。任一字段真改了则照常真探。 */
  function ckOverrideMatchesSaved(st, ov, savedPageUrl, savedRelogin, savedVisit) {
    if (!ov) return true;
    if (!st) return false;
    /* 逐字段全等：清空（空对非空）就是已改配置，绝不许拿今日已签
       短路绿灯盖住新配置；步骤/锚点按规范投影比对，全等才算未改
       （此前非空步骤/锚点一律判已改、清空反判未改，两头都错）。 */
    if ((ov.url || '') !== (savedPageUrl || '')) return false;
    if ((ov.sel || '') !== (st.ckBtnSelector || '')) return false;
    if ((ov.text || '') !== (st.ckBtnText || '')) return false;
    function posProj(pos) {
      if (!pos || typeof pos !== 'object') return null;
      var rx = Number(pos.rx), ry = Number(pos.ry);
      return (isFinite(rx) && isFinite(ry)) ? [rx, ry] : null;
    }
    function stepsProj(steps) {
      if (!Array.isArray(steps)) return [];
      return steps.map(function (it) {
        it = it || {};
        return [String(it.sel || '').trim(), String(it.text || '').trim(),
          String(it.kw || '').replace(/\s+/g, ' ').trim(),
          String(it.ctx || '').replace(/\s+/g, ' ').trim(), posProj(it.pos)];
      }).filter(function (r) { return r[0] || r[1] || r[2] || r[3] || r[4]; });
    }
    function anchorProj(anc) {
      if (!anc || typeof anc !== 'object') return null;
      var kw = String(anc.kw || '').replace(/\s+/g, ' ').trim();
      var ctx = String(anc.ctx || '').replace(/\s+/g, ' ').trim();
      var pos = posProj(anc.pos);
      return (kw || ctx || pos) ? [kw, ctx, pos] : null;
    }
    if (JSON.stringify(stepsProj(ov.steps)) !== JSON.stringify(stepsProj(st.ckSteps))) return false;
    if (JSON.stringify(anchorProj(ov.anchor)) !== JSON.stringify(anchorProj(st.ckBtnAnchor))) return false;
    if ((ov.api || '') !== ((st.ckApi && st.ckApi.url) || '')) return false;
    var savedApi = st.ckApi || {};
    if (ov.apiMethod !== undefined && String(ov.apiMethod || 'POST').toUpperCase() !== String(savedApi.method || 'POST').toUpperCase()) return false;
    if (ov.apiBody !== undefined && String(ov.apiBody || '') !== String(savedApi.body || '')) return false;
    if (ov.okMatch !== undefined && String(ov.okMatch || '') !== String(savedApi.okMatch || '')) return false;
    if (ov.apiHeaders !== undefined && JSON.stringify(ov.apiHeaders || null) !== JSON.stringify(savedApi.headers || null)) return false;
    if (ov.apiFirst !== undefined && !!ov.apiFirst !== !!st.ckApiFirst) return false;
    function regionProj(r) {
      if (!r || typeof r !== 'object') return null;
      var vals = [r.x, r.y, r.w, r.h, r.rx, r.ry, r.rw, r.rh].map(function (v) { return v == null ? null : Number(v); });
      return vals.some(function (v) { return v != null && isFinite(v); }) ? vals : null;
    }
    if (ov.region !== undefined && JSON.stringify(regionProj(ov.region)) !== JSON.stringify(regionProj(st.ckBtnRegion))) return false;
    if (ov.relogin !== undefined && !!ov.relogin !== !!savedRelogin) return false;
    if (ov.visitCk !== undefined && !!ov.visitCk !== !!savedVisit) return false;
    if (ov.visible !== undefined && !!ov.visible !== !!st.ckNeedVisible) return false;
    if (ov.delaySec !== undefined && (Number(ov.delaySec) || 0) !== (Number(st.ckDelaySec) || 0)) return false;
    if (ov.disabled !== undefined && !!ov.disabled !== !!(st.checkinDisabled === true || st.checkin === 'none')) return false;
    return true;
  }
  async function testReloginTrigger(st, opts, auth) {
    var provider = ckReloginProviderLabel(st);
    var live = !!(opts && opts.liveRelogin);
    var diag0 = st.ckTriggerDiag || null;
    var witnessToday = !!(checkinToday(st) && st.ckWitnessDay === stationTodayStr(st));
    var verifiedDiag = !!(diag0 && diag0.mode === 'relogin' && ckDiagVerified(diag0) && !(typeof ckDiagStale === 'function' && ckDiagStale(diag0, st)));
    var guardAt = ckReloginUnconfirmedAtOf(st);
    var recentUnconfirmed = ckReloginUnconfirmedRecent(st);
    var oauthSt = (typeof getOAuthCookieStatus === 'function') ? (getOAuthCookieStatus(st) || {}) : {};
    var hasMaterial = !!(auth.hasSession || auth.hasToken || st.hasPw
      || oauthSt.github || oauthSt.githubLive || oauthSt.githubSaved
      || oauthSt.linuxdo || oauthSt.linuxdoLive || oauthSt.linuxdoSaved || oauthSt.linuxdoConnect);
    var logEv = null;
    if (live && !witnessToday && (auth.hasSession || auth.hasToken)) {
      try { logEv = await verifyReloginCheckinLog(st); } catch (eLogT) { logEv = null; }
    }
    var decision = ckReloginDetectDecision({
      live: live, hasWeb: !!(st.webLogin && hasWebLogin()),
      blocked: reloginBlockedNow(st, false), hasMaterial: hasMaterial,
      witnessToday: witnessToday, logFound: !!(logEv && logEv.found),
      recentUnconfirmed: recentUnconfirmed, verifiedDiag: verifiedDiag
    });
    ckDiagLog(st, 'relogin-detect live=' + (live ? 1 : 0) + ' action=' + decision.action);
    if (decision.action === 'preserve-verified') return diag0;
    if (decision.action === 'already-witness') {
      return { ok: true, kind: 'ok', mode: 'relogin', bgSupport: false, already: true,
        text: '今日已签到（本机今日已核实）· 未重复重登 · 后台静默重登签到，人机/两步验证过不了才通知打开 App', at: Date.now() };
    }
    if (decision.action === 'already-log') {
      if (logEv && logEv.amount != null && logEv.amount > 0) recordCkIncome(st, logEv.amount, 'relogin_log');
      st.ckWitnessDay = stationTodayStr(st);
      markCheckinDone(st); saveStations();
      return { ok: true, kind: 'ok', mode: 'relogin', bgSupport: false, already: true,
        text: '今日已签到（流水已核实）· 未重复重登 · 后台静默重登签到，人机/两步验证过不了才通知打开 App', at: Date.now() };
    }
    if (decision.action === 'config-ready') {
      return { ok: true, kind: 'ok', mode: 'relogin', bgSupport: false, unverifiedLive: true,
        text: '配置就绪，尚未实测重登 · 点「检测能否正常触发签到」会真跑一次静默重登 ' + provider + '（今日已签只核流水不重登）；后台静默重登签到，人机/两步验证过不了才通知打开 App', at: Date.now() };
    }
    if (decision.action === 'noweb') {
      return { ok: false, kind: 'noweb', mode: 'relogin', bgSupport: false,
        text: st.webLogin
          ? '无法实测 · 当前为预览环境无网页登录桥，真机点检测会真跑静默重登 ' + provider
          : '无法实测 · 未开启网页登录：开启后点检测会真跑静默重登 ' + provider + '；也可手动登录一次核对今日额度', at: Date.now() };
    }
    if (decision.action === 'blocked') {
      return { ok: false, kind: 'blocked', mode: 'relogin', bgSupport: false,
        text: '受阻 · ' + ckReloginCooldownText(st) + '（检测不绕冷却，防重复 OAuth 撞限流）', at: Date.now() };
    }
    if (decision.action === 'recent-unconfirmed') {
      /* at 钉守卫起点不刷新：反复点检测不许把 30 分钟窗口无限续期；
         diag 即便已被批量/冷却冲掉，这里按守卫字段重建未核实 diag。 */
      return { ok: true, kind: 'unconfirmed', mode: 'relogin', bgSupport: false, unverifiedLive: true, reloginOk: true,
        text: '已真跑重登 ' + provider + '，进账未核实 · 本次只查流水未重复重登，稍后再点检测核状态', at: guardAt };
    }
    if (decision.action === 'nomaterial') {
      return { ok: false, kind: 'nologin', mode: 'relogin', bgSupport: false,
        text: '无法实测 · 无可用登录态/第三方授权快照，请先手动登录一次，再点检测实测重登 ' + provider, at: Date.now() };
    }
    var flightKey = acctKeyOf(st) || st.id;
    if (_ckReloginDetectInFlight[flightKey]) return _ckReloginDetectInFlight[flightKey];
    var flight = (async function () {
      var res = await runReloginCheckinOnce(st);
      if (res && res.kind === 'unconfirmed' && res.reloginOk) ckMarkReloginUnconfirmed(st);
      else if (res && (res.kind === 'done' || res.kind === 'already')) delete st.ckReloginUnconfirmedAt;
      saveStations();
      return ckReloginDiagFromResult(res, provider);
    })();
    _ckReloginDetectInFlight[flightKey] = flight;
    try { return await flight; } finally { delete _ckReloginDetectInFlight[flightKey]; }
  }
  async function testCheckinTriggerOne(st, overrideCfg, triggerOnly, opts) {
    /* 假检测全查：显式单站检测（Hub 测触发/设置弹窗检测）对无 dry
       形态的类型真跑一次并核实——重登型静默重登、直调接口型真发
       接口、首访型真访后核进账/流水；批量检测与保存后自动验不
       live，只报未实测不偷跑。未保存的 override 配置不真跑（真跑
       用的是已存模板），明示先保存。 */
    var liveExplicit = !!(opts && (opts.liveRelogin || opts.liveExplicit));
    var wantDisabled = (overrideCfg && overrideCfg.disabled !== undefined) ? !!overrideCfg.disabled : isCheckinDisabled(st);
    if (wantDisabled) {
      return { ok: true, kind: 'disabled', mode: 'none', text: '已关闭签到 · 自动跳过', at: Date.now() };
    }
    var cred = getCred(st) || {};
    var hasToken = st.type === 'newapi' && cred.token && cred.userId;
    var hasSession = hasAnyAuth(st, cred);
    var wantRelogin = (overrideCfg && overrideCfg.relogin !== undefined) ? !!overrideCfg.relogin : isReloginCk(st);
    if (wantRelogin) {
      return await testReloginTrigger(st, opts, { hasSession: hasSession, hasToken: hasToken });
    }
    if (!hasToken && !hasSession) {
      return { ok: false, kind: 'nologin', mode: 'none', text: '无法触发 · 当前未登录', at: Date.now() };
    }
    var wantVisitCk = (overrideCfg && overrideCfg.visitCk !== undefined) ? !!overrideCfg.visitCk : isVisitCk(st);
    /* R3：visit 不压页面类——配了页面按钮/接口时检测顺序与执行一致（页面/接口优先），
       visit 仅在无页面/接口配置时作为首访模式检测 */
    var _ovApiForVisit = (overrideCfg && overrideCfg.api !== undefined) ? overrideCfg.api : ((st.ckApi && st.ckApi.url) || '');
    var _hasPageForVisit = !!(overrideCfg && (overrideCfg.url || overrideCfg.sel || overrideCfg.text || (overrideCfg.steps && overrideCfg.steps.length) || normalizeCkAnchor(overrideCfg.anchor)))
      || hasCustomCheckinPage(st);
    if (wantVisitCk && !_hasPageForVisit && !_ovApiForVisit) {
      /* 第二轮 P1-2：批量/保存后自动验/未保存配置一律不发 GET——
         首访 GET 本身就可能触发发额，「仅测连通」是假话；只报
         未实测，显式单站检测才真访。 */
      if (!liveExplicit || overrideCfg) {
        return { ok: true, kind: 'ok', mode: 'visit', unverifiedLive: true,
          text: overrideCfg
            ? '未实测 · 配置未保存不真访首访页（访问即可能发额），保存后点单站「测触发」会真访并核进账/流水'
            : '未实测 · 批量/保存检测不访问首访页（访问即可能发额），点单站「测触发」会真访并核进账/流水',
          at: Date.now() };
      }
      if (checkinToday(st)) {
        return { ok: true, kind: 'ok', mode: 'visit', already: true, text: '今日已签到 · 检测未重复访问首访页', at: Date.now() };
      }
      if (typeof ckLiveDetectEnter === 'function' && !ckLiveDetectEnter(st)) {
        return { ok: true, kind: 'unconfirmed', mode: 'visit', unverifiedLive: true, text: '检测进行中 · 未重复访问首访页，等本次结果', at: Date.now() };
      }
      try {
        var vTarget = st.ckPage ? sub2CkPageUrl(st) : (siteOrigin(st) + (st.checkinPath || '/dashboard/overview'));
        /* 发送前：新鲜基线（不新鲜只认流水）+ 防重状态检查 */
        var vBase = (typeof ckFreshBaseline === 'function') ? await ckFreshBaseline(st) : { bal: null, fresh: false };
        var vGate = (typeof ckGuardGate === 'function') ? await ckGuardGate(st, {}) : null;
        if (vGate) {
          if (vGate.kind === 'already') {
            return { ok: true, kind: 'ok', mode: 'visit', already: true, text: '今日已签到（流水/状态已核实）· 未重复访问首访页', at: Date.now() };
          }
          return { ok: true, kind: 'unconfirmed', mode: 'visit', unverifiedLive: true, text: '未重复访问首访页 · ' + (vGate.text || '已有未确认提交，先核状态不重提'), at: Date.now() };
        }
        var fr = await sessionFetch(vTarget, { timeoutMs: 6500, acctKey: acctKeyOf(st), headers: visitAuthHeaders(st, cred) });
        if (wafShielded(fr)) {
          return { ok: false, kind: 'challenge', mode: 'visit', text: '受阻 · 人机盾拦截访问页', at: Date.now() };
        }
        if (ckIsAuthDead(fr)) {
          return { ok: false, kind: 'expired', mode: 'visit', text: '无法触发 · 登录已失效', at: Date.now() };
        }
        if (ckIsNonAuth403(fr)) {
          return { ok: false, kind: 'fail', mode: 'visit', text: '受限 · 访问页返回非鉴权 403（已保留登录态）', at: Date.now() };
        }
        if (!fr || !fr.status || fr.status < 200 || fr.status >= 300) {
          var stCode = (fr && fr.status) ? ('HTTP ' + fr.status) : '网络不通';
          return { ok: false, kind: 'fail', mode: 'visit', text: '无法触发 · 访问页返回异常（' + stCode + '）', at: Date.now() };
        }
        /* 已真访触发：新鲜基线才认 delta，不新鲜只认流水；核实即
           回写已签，不让检测触发的额度无人认领。 */
        if (vBase.fresh && vBase.bal != null && typeof verifyBalanceCredited === 'function') {
          var vCred = await verifyBalanceCredited(st, vBase.bal, { wait1: 260, wait2: 850, confirm: true });
          if (vCred && vCred.credited) {
            if (typeof recordCkIncome === 'function') recordCkIncome(st, vCred.delta, 'visit_detect');
            markCheckinDone(st); saveStations();
            return { ok: true, kind: 'ok', mode: 'visit', already: true, text: '实测通过 · 已真访访问页并核实进账，今日已签到', at: Date.now() };
          }
        }
        var vLog = await ckConfirmAlreadyByLog(st, 'visit_detect_log');
        if (vLog) {
          return { ok: true, kind: 'ok', mode: 'visit', already: true, text: '实测通过 · 已真访访问页，流水已核实今日已签到', at: Date.now() };
        }
        if (checkinToday(st)) {
          return { ok: true, kind: 'ok', mode: 'visit', already: true, text: '实测通过 · 已真访访问页，今日已签到', at: Date.now() };
        }
        return { ok: true, kind: 'unconfirmed', mode: 'visit', unverifiedLive: true,
          text: '已真访访问页，未核实进账' + (vBase.fresh ? '' : '（余额基线不新鲜，只核了流水）') + ' · 正式签到会再核余额/流水，仍无进账将重登领额', at: Date.now() };
      } catch (e) {
        return { ok: false, kind: 'fail', mode: 'visit', text: '无法触发 · 访问页网络异常', at: Date.now() };
      } finally {
        if (typeof ckLiveDetectExit === 'function') ckLiveDetectExit(st);
      }
    }
    var hasCustomPage = !!(overrideCfg && (overrideCfg.url || overrideCfg.sel || overrideCfg.text || (overrideCfg.steps && overrideCfg.steps.length) || normalizeCkAnchor(overrideCfg.anchor)))
      || hasCustomCheckinPage(st);
    var wantVisible = (overrideCfg && overrideCfg.visible !== undefined) ? !!overrideCfg.visible : !!st.ckNeedVisible;
    var ovApiUrl = (overrideCfg && overrideCfg.api !== undefined) ? overrideCfg.api : ((st.ckApi && st.ckApi.url) || '');
    if (ckOverrideMatchesSaved(st, overrideCfg, st.ckPage ? sub2CkPageUrl(st) : '', isReloginCk(st), isVisitCk(st)) && checkinToday(st) && (hasCustomPage || wantVisible || ovApiUrl)) {
      return { ok: true, kind: 'ok', mode: hasCustomPage || wantVisible ? 'page' : 'api', already: true,
        text: '今日已签到' + (st.ckWitnessDay === stationTodayStr(st) ? '（本机今日已核实）' : '（本机今日已标记）') + ' · 检测未重复执行', at: Date.now() };
    }
    if (hasCustomPage || wantVisible) {
      var tUrl = (overrideCfg && overrideCfg.url) ? overrideCfg.url : (st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st));
      var tSel = overrideCfg ? (overrideCfg.sel || '') : (st.ckBtnSelector || '');
      var tTxt = overrideCfg ? (overrideCfg.text || '') : (st.ckBtnText || '');
      var tSteps = (overrideCfg && overrideCfg.steps !== undefined) ? overrideCfg.steps : (st.ckSteps || []);
      var tAnchor = (overrideCfg && overrideCfg.anchor !== undefined) ? overrideCfg.anchor : (st.ckBtnAnchor || null);
      var pr = await dryProbeCheckinPage(st, tUrl, tSel, tTxt, tSteps, tAnchor);
      if (wantVisible && pr && pr.kind === 'challenge') {
        pr = { ok: true, kind: 'ok', mode: 'visible', bgSupport: true, unverifiedLive: true, text: '安全验证型（检测未实点、验证未通过）· 前台打开可见页等验证信号后自动点击；首次手动后后台离屏静默签到，设置明确关闭则不执行、验证不过通知打开', at: Date.now() };
      }
      if (pr && pr.ok && !ovApiUrl && String(pr.text || '').indexOf('后台离屏') < 0) {
        pr = Object.assign({}, pr, { bgSupport: true, text: String(pr.text || '') + '（页面按钮 · 前台点击；首次手动后后台离屏静默签到，设置明确关闭则不执行）' });
      }
      if (pr && pr.ok && ovApiUrl && !wantVisible) {
        pr = Object.assign({}, pr, { text: String(pr.text || '') + '（页面优先，明确未触发时降级直调接口）' });
      }
      if (!overrideCfg && pr.already && pr.strongAlready === true) {
        /* 强证据已签（结构判定 strongAlready）自动同步落戳，官网手动
           签后检测/刷新即变已签；pr.already 单独不落戳，流水优先。 */
        var logTrig = await ckConfirmAlreadyByLog(st, 'page_log');
        if (!logTrig) { markCheckinDone(st); saveStations(); }
      } else if (!triggerOnly && !overrideCfg && pr.ok) markCheckinWired(st);
      return pr;
    }
    if (ovApiUrl) {
      var resolvedOvApi = (/^\//.test(ovApiUrl) && siteOrigin(st)) ? (siteOrigin(st) + ovApiUrl) : ovApiUrl;
      if (!/^https?:\/\//i.test(resolvedOvApi)) {
        return { ok: false, kind: 'fail', mode: 'api', text: '配置异常 · 直调签到接口地址格式无效', at: Date.now() };
      }
      var sameOrgApi = originOf(resolvedOvApi) === siteOrigin(st) || (st.apiHost && originOf(resolvedOvApi) === originOf(st.apiHost));
      if (!sameOrgApi && !(st.ckApi && st.ckApi.custom) && !(overrideCfg && overrideCfg.api !== undefined && overrideCfg.api !== ((st.ckApi && st.ckApi.url) || ''))) {
        /* R5：legacy 非 custom 跨站接口执行时会被拦截（tryRecordedCkApi 直接返回），
           检测必须同口径报无法触发，不许假绿；表单里刚改的地址保存后即 custom，不在此列 */
        return { ok: false, kind: 'fail', mode: 'api', text: '无法触发 · 跨站接口非手填模板，执行时会拦截（请改同源地址，或在设置里重新保存为手填模板）', at: Date.now() };
      }
      if (liveExplicit && !overrideCfg && st.ckApi && st.ckApi.url) {
        /* 显式单测真发已存直调模板（守卫/防重/进账核验全复用正式
           执行链 tryRecordedCkApi），今日已签已在上方短路不重复发。
           发送前（第二轮）：新鲜基线（不新鲜传 null 只认回执/流水）
           + 防重状态检查 + 同账号并发只许一枪。 */
        if (typeof ckLiveDetectEnter === 'function' && !ckLiveDetectEnter(st)) {
          return { ok: true, kind: 'unconfirmed', mode: 'api', unverifiedLive: true, text: '检测进行中 · 未重复发送直调接口，等本次结果', at: Date.now() };
        }
        try {
        var ckBase = (typeof ckFreshBaseline === 'function') ? await ckFreshBaseline(st) : { bal: null, fresh: false };
        var ckGate = (typeof ckGuardGate === 'function') ? await ckGuardGate(st, {}) : null;
        if (ckGate) {
          if (ckGate.kind === 'already') {
            return { ok: true, kind: 'ok', mode: 'api', already: true, text: '今日已签到（流水/状态已核实）· 未重复发送直调接口', at: Date.now() };
          }
          return { ok: true, kind: 'unconfirmed', mode: 'api', unverifiedLive: true, text: '未重复发送直调接口 · ' + (ckGate.text || '已有未确认提交，先核状态不重提'), at: Date.now() };
        }
        var ckRes = await tryRecordedCkApi(st, cred, ckBase.fresh ? ckBase.bal : null, {});
        if (ckRes && ckRes.kind === 'done') {
          return { ok: true, kind: 'ok', mode: 'api', already: true, text: '实测通过 · 已真发直调签到接口并核实' + (ckRes.text ? ('（' + ckRes.text + '）') : ''), at: Date.now() };
        }
        if (ckRes && ckRes.kind === 'already') {
          return { ok: true, kind: 'ok', mode: 'api', already: true, text: '实测通过 · 已真发直调签到接口，今日已签到（未重复发放）', at: Date.now() };
        }
        if (ckRes && ckRes.kind === 'unconfirmed') {
          return { ok: true, kind: 'unconfirmed', mode: 'api', unverifiedLive: true, text: '已真发直调签到接口，结果未核实 · ' + (ckRes.text || '先核状态不重提'), at: Date.now() };
        }
        if (ckRes && ckRes.kind === 'expired') {
          return { ok: false, kind: 'expired', mode: 'api', text: '实测未通过 · 已真发直调签到接口，登录已失效', at: Date.now() };
        }
        if (ckRes) {
          return { ok: false, kind: 'fail', mode: 'api', text: '实测未通过 · 已真发直调签到接口 · ' + (ckRes.text || ckRes.kind || '未确认'), at: Date.now() };
        }
        /* ckRes=null：模板被执行链拦截（如跨站非手填），落下方格式明示 */
        } finally {
          if (typeof ckLiveDetectExit === 'function') ckLiveDetectExit(st);
        }
      }
      if (!sameOrgApi) {
        var hasCustomHdrs = !!(st.ckApi && st.ckApi.headers && Object.keys(st.ckApi.headers).length);
        return {
          ok: true, kind: 'ok', mode: 'api', unverifiedLive: true,
          text: hasCustomHdrs
            ? '格式已校验（未发实签请求）· 跨站自定义 HTTP 模板（仅发显式请求头，不带站内 Cookie）'
            : '格式已校验（未发实签请求）· 跨站模板未配请求头，执行时不带站内会话，请确认无需鉴权',
          at: Date.now()
        };
      }
      return { ok: true, kind: 'ok', mode: 'api', unverifiedLive: true, text: '格式已校验（未发实签请求）· 同源直调签到接口；保存后点单站「测触发」会真发一次核实', at: Date.now() };
    }
    /* 标准 API 家族只读探测，API 不可用时自动干跑页面兜底 */
    try {
      if (st.adapterResolved === 'generic' && st.genStyle === 'chatgpt2api') {
        var gs0 = await genericCkStats(st, cred);
        if (gs0.needLogin) return { ok: false, kind: 'expired', mode: 'api', text: '无法触发 · 登录已失效', at: Date.now() };
        if (!gs0.absent && !gs0.error) {
          if (gs0.canClaimKnown && !gs0.canClaim && !gs0.claimed) {
            return { ok: true, kind: 'ok', mode: 'api', unverifiedLive: true, text: '当前不可签（站方 can_claim=false，未确认已签）· 接口直连', at: Date.now() };
          }
          if (!triggerOnly) { if (gs0.claimed) markCheckinDone(st); else markCheckinWired(st); }
          return { ok: true, kind: 'ok', mode: 'api', text: gs0.claimed ? '今日已签到 · 接口直连' : '可正常签到 · 接口直连', at: Date.now() };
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
          if (sres.canCheckIn === false && !sres.claimed) {
            if (st.checkinStyle !== styles[si]) st.checkinStyle = styles[si];
            return { ok: true, kind: 'ok', mode: 'api', unverifiedLive: true, text: '当前不可签（站方 can_check_in=false，未确认已签）· 接口直连', at: Date.now() };
          }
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
              return vr.canCheckIn ? { ok: true, kind: 'ok', mode: 'api', text: '可正常签到 · 接口直连', at: Date.now() } : { ok: true, kind: 'ok', mode: 'api', unverifiedLive: true, text: '当前不可签（未确认已签）· 接口直连', at: Date.now() };
            }
          }
        } else {
          var g = await auth.fetcher(siteOrigin(st) + '/api/user/checkin', { headers: auth.headers, timeoutMs: 6500 });
          if (ckIsAuthDead(g)) {
            return { ok: false, kind: 'expired', mode: 'api', text: '无法触发 · 登录已失效', at: Date.now() };
          }
          if (useSession && ckIsNonAuth403(g)) {
            return { ok: false, kind: 'fail', mode: 'api', text: '受限 · 签到接口非鉴权 403（保留登录态）', at: Date.now() };
          }
          var gj = parseJsonSafe(g && g.text);
          if (g && g.ok && gj && gj.success !== false && gj.data && gj.data.enabled !== false) {
            var cl = ckTodayClaimedFromData(gj.data, st) === true;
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
    ckWriteTriggerDiag(st, diag);
    saveStations();
    syncStationBgUi(st.id);
    if (document.getElementById('ckHubOverlay').classList.contains('open')) renderCkHub();
    if (!silentTip) tipMsg((leadText ? (leadText + ' · ') : (st.name + ' · ')) + diag.text, 3400, (diag && diag.ok && !diag.unverifiedLive) ? 'ok' : ((diag && (diag.kind === 'expired' || diag.kind === 'fail')) ? 'err' : 'warn'));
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
      var hasCustom = !!(st && (st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st) || normalizeCkAnchor(st.ckBtnAnchor) || normalizeCkRegion(st.ckBtnRegion) || (st.ckApi && st.ckApi.url) || st.reloginCk || st.visitCk === true || st.ckNeedVisible || Number(st.ckDelaySec) > 0));
      rstRow.style.display = hasCustom ? '' : 'none';
    }
  }
  function ckDetectPresetMode(cfg) {
    if (!cfg) return 'auto';
    if (cfg.disabled) return 'off';
    if (cfg.relogin || cfg.visit) return 'relogin';
    if (cfg.hasPage) return 'page';
    return 'auto';
  }
  window.ckDetectPresetMode = ckDetectPresetMode;

  var _ckCfgActivePreset = 'auto';
  var _ckCfgHiddenPageDraft = null;
  var _ckCfgRestoredAnchor = null;
  function syncCkCfgPresetUi(mode) {
    var m = (mode === 'off' || mode === 'page' || mode === 'relogin') ? mode : 'auto';
    _ckCfgActivePreset = m;
    var wrap = document.getElementById('ckModePresets');
    if (wrap) {
      Array.prototype.forEach.call(wrap.querySelectorAll('.ck-preset-card'), function (b) {
        var isOn = b.getAttribute('data-mode') === m;
        b.classList.toggle('on', isOn);
        b.setAttribute('aria-pressed', isOn ? 'true' : 'false');
      });
    }
    var pageBox = document.getElementById('ckCfgPageBox');
    var rlBox = document.getElementById('ckCfgReloginQuickBox');
    var testWrap = document.getElementById('ckCfgTestWrap');
    var advBox = document.getElementById('ckCfgAdvDetails');
    if (pageBox) pageBox.style.display = (m === 'page') ? '' : 'none';
    if (rlBox) rlBox.style.display = (m === 'relogin') ? '' : 'none';
    if (testWrap) testWrap.style.display = (m === 'off') ? 'none' : '';
    if (advBox) advBox.style.display = (m === 'off') ? 'none' : '';
    var rlCb = document.getElementById('ckCfgRelogin');
    var vsCb = document.getElementById('ckCfgVisit');
    var qRl = document.getElementById('ckQuickReloginBtn');
    var qVs = document.getElementById('ckQuickVisitBtn');
    var isVs = !!(vsCb && vsCb.checked) && !(rlCb && rlCb.checked);
    if (qRl) { qRl.classList.toggle('on', !isVs); qRl.setAttribute('aria-pressed', !isVs ? 'true' : 'false'); }
    if (qVs) { qVs.classList.toggle('on', isVs); qVs.setAttribute('aria-pressed', isVs ? 'true' : 'false'); }
    if (m === 'relogin' && typeof syncPillThumb === 'function') {
      requestAnimationFrame(function () {
        syncPillThumb(document.getElementById('ckReloginQuickSeg'), !!(document.getElementById('ckCfgSheet') && document.getElementById('ckCfgSheet').classList.contains('open')));
      });
    }
  }

  function selectCkCfgPreset(mode) {
    var enCb = document.getElementById('ckCfgEnabled');
    var rlCb = document.getElementById('ckCfgRelogin');
    var vsCb = document.getElementById('ckCfgVisit');
    var visCb = document.getElementById('ckCfgVisible');
    var urlEl = document.getElementById('ckCfgUrl');
    var btnEl = document.getElementById('ckCfgBtn');
    var stepsEl = document.getElementById('ckCfgSteps');
    var kwEl = document.getElementById('ckCfgKw');
    if (mode === 'off') {
      if (enCb) enCb.checked = false;
    } else {
      if (enCb) enCb.checked = true;
      if (mode === 'auto') {
        if (rlCb) rlCb.checked = false;
        if (vsCb) vsCb.checked = false;
        if (visCb) visCb.checked = false;
        /* III-2 修复：切回「自动识别」时将旧页面/按钮字段暂存草稿并清空活动输入框，确保保存后真正落为 auto */
        var stCurP = ckCfgId ? byId(ckCfgId) : null;
        var curDraft = {
          url: urlEl ? urlEl.value : '',
          btn: btnEl ? btnEl.value : '',
          steps: stepsEl ? stepsEl.value : '',
          kw: kwEl ? kwEl.value : '',
          anchor: (stCurP && stCurP.ckBtnAnchor) ? JSON.parse(JSON.stringify(stCurP.ckBtnAnchor)) : null
        };
        if (curDraft.url || curDraft.btn || curDraft.steps || curDraft.kw || curDraft.anchor) _ckCfgHiddenPageDraft = curDraft;
        if (urlEl) urlEl.value = '';
        if (btnEl) btnEl.value = '';
        if (stepsEl) stepsEl.value = '';
        if (kwEl) kwEl.value = '';
      } else if (mode === 'page') {
        if (rlCb) rlCb.checked = false;
        if (vsCb) vsCb.checked = false;
        if (_ckCfgHiddenPageDraft) {
          if (urlEl && !urlEl.value && _ckCfgHiddenPageDraft.url) urlEl.value = _ckCfgHiddenPageDraft.url;
          if (btnEl && !btnEl.value && _ckCfgHiddenPageDraft.btn) btnEl.value = _ckCfgHiddenPageDraft.btn;
          if (stepsEl && !stepsEl.value && _ckCfgHiddenPageDraft.steps) stepsEl.value = _ckCfgHiddenPageDraft.steps;
          if (kwEl && !kwEl.value && _ckCfgHiddenPageDraft.kw) kwEl.value = _ckCfgHiddenPageDraft.kw;
          if (_ckCfgHiddenPageDraft.anchor) {
            _ckCfgRestoredAnchor = normalizeCkAnchor(_ckCfgHiddenPageDraft.anchor);
            var ancHintR = document.getElementById('ckCfgAnchorHint');
            if (ancHintR && _ckCfgRestoredAnchor) {
              ancHintR.textContent = formatCkAnchorHint(_ckCfgRestoredAnchor);
              ancHintR.style.color = 'var(--green)';
            }
          }
        }
      } else if (mode === 'relogin') {
        if (rlCb && vsCb && !rlCb.checked && !vsCb.checked) rlCb.checked = true;
      }
    }
    doHaptic('tick');
    syncCkCfgPresetUi(mode);
  }

  function selectCkReloginSubMode(sub) {
    var rlCb = document.getElementById('ckCfgRelogin');
    var vsCb = document.getElementById('ckCfgVisit');
    if (rlCb) rlCb.checked = (sub !== 'visit');
    if (vsCb) vsCb.checked = (sub === 'visit');
    doHaptic('tick');
    syncCkCfgPresetUi('relogin');
  }

  function openCkCfg(id) {
    var st = byId(id);
    if (!st) return;
    ckCfgId = id;
    _ckCfgHiddenPageDraft = (st._ckPageDraft && typeof st._ckPageDraft === 'object') ? Object.assign({}, st._ckPageDraft) : null;
    _ckCfgRestoredAnchor = null;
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
    var apiFirstCb = document.getElementById('ckCfgApiFirst');
    if (apiFirstCb) apiFirstCb.checked = !!st.ckApiFirst;
    var delayEl = document.getElementById('ckCfgDelaySec');
    if (delayEl) {
      var curD = Number(st.ckDelaySec) || 0;
      delayEl.value = curD > 0 ? String(curD) : '';
    }
    var tzEl = document.getElementById('ckCfgTzOffset');
    if (tzEl) {
      var curTz = (typeof stationExplicitTzOffsetMin === 'function') ? stationExplicitTzOffsetMin(st) : null;
      tzEl.value = curTz !== null ? String(curTz) : '';
    }
    var winS = document.getElementById('ckCfgWinStart');
    if (winS) winS.value = st.ckWindowStart || '';
    var winE = document.getElementById('ckCfgWinEnd');
    if (winE) winE.value = st.ckWindowEnd || '';
    var enCb = document.getElementById('ckCfgEnabled');
    if (enCb) enCb.checked = !isCheckinDisabled(st);
    syncCkCfgPresetUi(ckDetectPresetMode({
      disabled: isCheckinDisabled(st),
      relogin: isReloginCk(st),
      visit: isVisitCk(st),
      hasPage: (typeof isUserManualCheckinPage === 'function' ? isUserManualCheckinPage(st) : hasCustomCheckinPage(st))
    }));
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
      if (normalizeCkRegion(st.ckBtnRegion)) {
        hint.textContent += ' · 已圈选区域';
        hint.style.color = 'var(--green)';
      }
    }
    if (rlCb && !rlCb._jzMutexBound) {
      rlCb._jzMutexBound = true;
      rlCb.addEventListener('change', function () {
        if (rlCb.checked && ((vsCb && vsCb.checked) || (visCb && visCb.checked))) {
          tipMsg('重登型优先级最高，开启后将优先于访问即领与安全验证模式执行', 3200, 'warn');
        }
      });
    }
    if (vsCb && !vsCb._jzMutexBound) {
      vsCb._jzMutexBound = true;
      vsCb.addEventListener('change', function () {
        if (vsCb.checked && rlCb && rlCb.checked) {
          tipMsg('当前已开启重登型签到（优先级高于首登即领），若只需访问即领请关闭重登型', 3200, 'warn');
        }
      });
    }
    if (visCb && !visCb._jzMutexBound) {
      visCb._jzMutexBound = true;
      visCb.addEventListener('change', function () {
        if (visCb.checked && ((rlCb && rlCb.checked) || (vsCb && vsCb.checked))) {
          tipMsg('当前同时开启了更高优先级模式，安全验证模式仅在页面按钮签到时生效', 3200, 'warn');
        }
      });
    }
    if (apiFirstCb && !apiFirstCb._jzHintBound) {
      apiFirstCb._jzHintBound = true;
      apiFirstCb.addEventListener('change', function () {
        var curSt = ckCfgId ? byId(ckCfgId) : null;
        var mh = document.getElementById('ckCfgModeHint');
        if (!curSt || !mh) return;
        var ord = ckModeOrder({ hasPage: hasCustomCheckinPage(curSt), hasApi: ckHasApiPath(curSt), apiFirst: !!apiFirstCb.checked });
        mh.textContent = ckModeHintText(ord, { relogin: rlCb ? !!rlCb.checked : isReloginCk(curSt), provider: ckReloginProviderLabel(curSt) });
        var cf = ckModeConflictText({ relogin: isReloginCk(curSt), visit: isVisitCk(curSt), visible: !!curSt.ckNeedVisible, hasPage: hasCustomCheckinPage(curSt), hasApi: ckHasApiPath(curSt) });
        if (cf) mh.textContent += '。⚠ ' + cf;
      });
    }
    var modeHintEl = document.getElementById('ckCfgModeHint');
    if (modeHintEl) {
      var _order = ckModeOrder({ hasPage: hasCustomCheckinPage(st), hasApi: ckHasApiPath(st), apiFirst: !!st.ckApiFirst });
      modeHintEl.textContent = ckModeHintText(_order, { relogin: isReloginCk(st), provider: ckReloginProviderLabel(st) });
      var _conflict0 = ckModeConflictText({ relogin: isReloginCk(st), visit: isVisitCk(st), visible: !!st.ckNeedVisible, hasPage: hasCustomCheckinPage(st), hasApi: ckHasApiPath(st) });
      if (_conflict0) modeHintEl.textContent += '。⚠ ' + _conflict0;
    }
    var packInfoEl = document.getElementById('ckCfgPackInfo');
    if (packInfoEl) {
      var packTxt = '';
      try {
        /* Q 复审 P0-2：横幅与实际执行同读 spEffectiveCheckinState，
           不再直读包模式拼文案（已学/手动改动/不兼容都如实显示） */
        if (typeof spEffectiveCheckinState === 'function' && (st.pluginId || st.ckLearnedStaleAt)) {
          packTxt = spEffectiveCheckinState(st).bannerText || '';
        }
      } catch (ePack) { packTxt = ''; }
      packInfoEl.textContent = packTxt;
      packInfoEl.style.color = !packTxt ? '' : (/^⚠|已失效/.test(packTxt) ? 'var(--amber, var(--green))' : 'var(--green)');
      packInfoEl.style.display = packTxt ? '' : 'none';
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
    var ovSteps = mergeCkStepsEdit(st.ckSteps, rawStepsT, ckCfgStepsOrigStr);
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
      var _btnChangedT = (ovSel !== (st.ckBtnSelector || '')) || (ovTxt !== (st.ckBtnText || ''));
      ovAnchor = normalizeCkAnchor({
        kw: rawKwT,
        ctx: (!_btnChangedT && baseAncT && baseAncT.ctx) || '',
        pos: (!_btnChangedT && baseAncT && baseAncT.pos) || null
      });
    }
    var savedKw = (baseAncT && baseAncT.kw) || '';
    var apiElT = document.getElementById('ckCfgApi');
    var rawApiT = apiElT ? apiElT.value.trim() : '';
    var ovApi = '';
    if (rawApiT) {
      if (/^\$\{origin\}/i.test(rawApiT)) {
        ovApi = rawApiT;
      } else {
        if (!/^https?:\/\//i.test(rawApiT) && rawApiT.charAt(0) !== '/') rawApiT = '/' + rawApiT;
        ovApi = /^https?:\/\//i.test(rawApiT) ? upHttps(rawApiT) : (siteOrigin(st) + rawApiT);
      }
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
    var ovApiMethod = (document.getElementById('ckCfgApiMethod') || {}).value || ((st.ckApi && st.ckApi.method) || 'POST');
    var ovApiBody = ((document.getElementById('ckCfgApiBody') || {}).value || '').trim();
    var ovOkMatch = ((document.getElementById('ckCfgApiOk') || {}).value || '').trim();
    var ovApiHeaders = null;
    try { var _hdrRawT = ((document.getElementById('ckCfgApiHeaders') || {}).value || '').trim(); ovApiHeaders = _hdrRawT ? JSON.parse(_hdrRawT) : null; } catch (eHdrT) { ovApiHeaders = { __invalid: true }; }
    var ovApiFirst = !!((document.getElementById('ckCfgApiFirst') || {}).checked);
    var ovRegion = st.ckBtnRegion || null;
    /* 构造条件逐字段比已存值，不看新值非空：清空唯一配置字段（URL/
       按钮词/选择器）也是已改，必须构造 override 交 ckOverrideMatchesSaved
       判已改照常真探；只看非空时清空得 overrideCfg=null，检测拿已存
       配置判未改，今日已签短路假绿盖住清空。未改回填仍 null，保留
       已签短路/同步语义。 */
    var savedPageU = st.ckPage ? sub2CkPageUrl(st) : '';
    var _apiFieldsChanged = String(ovApiMethod || 'POST').toUpperCase() !== String((st.ckApi && st.ckApi.method) || 'POST').toUpperCase()
      || ovApiBody !== String((st.ckApi && st.ckApi.body) || '') || ovOkMatch !== String((st.ckApi && st.ckApi.okMatch) || '')
      || JSON.stringify(ovApiHeaders || null) !== JSON.stringify((st.ckApi && st.ckApi.headers) || null)
      || ovApiFirst !== !!st.ckApiFirst;
    var _candOvT = { url: ovUrl || '', sel: ovSel, text: ovTxt, steps: ovSteps, anchor: ovAnchor, api: ovApi, apiMethod: ovApiMethod, apiBody: ovApiBody, okMatch: ovOkMatch, apiHeaders: ovApiHeaders, apiFirst: ovApiFirst, region: ovRegion, relogin: ovRelogin, visitCk: ovVisitCk, visible: ovVisible, delaySec: ovDelaySec, disabled: ovDisabled };
    var _sameSavedT = (typeof ckOverrideMatchesSaved === 'function')
      ? ckOverrideMatchesSaved(st, _candOvT, savedPageU, isReloginCk(st), isVisitCk(st))
      : ((ovUrl || '') === savedPageU
        && ovSel === (st.ckBtnSelector || '')
        && ovTxt === (st.ckBtnText || '')
        && JSON.stringify(ovSteps || []) === JSON.stringify(st.ckSteps || [])
        && JSON.stringify(ovAnchor || null) === JSON.stringify(baseAncT || null)
        && ovApi === savedApiU
        && ovRelogin === isReloginCk(st)
        && ovVisitCk === isVisitCk(st)
        && ovVisible === !!st.ckNeedVisible
        && ovDelaySec === (Number(st.ckDelaySec) || 0));
    var overrideCfg = (!_sameSavedT || _apiFieldsChanged || ovDisabled !== isCheckinDisabled(st)) ? _candOvT : null;
    renderCkCfgTestBox(null, ovDisabled ? '当前已勾选关闭签到…' : (ovRelogin ? '正在真跑静默重登检测（今日已签只核流水不重登；排队/拥堵时较久，关弹窗不中断，结果会保存）…' : (!overrideCfg && (ovApi || ovVisitCk) ? '正在真跑检测（直调接口/首访型会真执行一次签到并核实进账/流水，今日已签不重复；关弹窗不中断，结果会保存）…' : '正在只读检测页面与签到按钮（不执行实际签到；改了配置未保存时直调/首访只验格式，保存后检测才真跑）…')));
    try {
      var diag = await testCheckinTriggerOne(st, overrideCfg, false, { liveRelogin: true });
      if (diag && ovDelaySec > 0) diag = Object.assign({}, diag, { text: String(diag.text || '') + '（已配置签到前等待 ' + ovDelaySec + ' 秒；检测不实际等待，正式签到时先等满再执行，重登型同样等待）' });
      if (!ovDisabled) ckWriteTriggerDiag(st, diag); else delete st.ckTriggerDiag; /* 关签删 diag，守卫字段保留防重开重复 OAuth */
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
  function ckCfgPrevalidate() {
    var hdrEl = document.getElementById('ckCfgApiHeaders');
    var raw = hdrEl ? hdrEl.value.trim() : '';
    if (!raw) return true;
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        tipMsg('自定义签到请求头必须是 JSON 对象，例如 {"Authorization":"Bearer ${access_token}"}', 3600, 'warn');
        return false;
      }
      return true;
    } catch (e) {
      tipMsg('自定义签到请求头 JSON 格式有误，请检查引号与逗号', 3600, 'warn');
      return false;
    }
  }
  function saveCkCfg() {
    var st = ckCfgId ? byId(ckCfgId) : null;
    if (!st) { closeCkCfg(); return; }
    if (!ckCfgPrevalidate()) return; /* 校验失败零内存改动 */
    if (_ckCfgActivePreset === 'auto' && _ckCfgHiddenPageDraft) {
      st._ckPageDraft = Object.assign({}, _ckCfgHiddenPageDraft);
    } else if (_ckCfgActivePreset === 'page') {
      delete st._ckPageDraft;
    }
    var rawU = document.getElementById('ckCfgUrl').value.trim();
    var ckPagePrevSave = st.ckPage || null;
    if (rawU) {
      st.ckPage = normalizeCkPageInput(rawU, siteOrigin(st));
      /* 仅 URL 真变才摘默认标（第二轮 P1-1）：未改保存不许把种子
         默认页误判成自定义页；真变显式 false，迁移不回标。 */
      if ((st.ckPage || null) !== ckPagePrevSave) {
        st.ckPageDefault = false;
        st.ckFound = null; st.ckTriedAt = null;
      }
    } else {
      delete st.ckPage;
      delete st.ckPageDefault;
      if (ckPagePrevSave) { st.ckFound = null; st.ckTriedAt = null; }
    }
    var stepsEl2 = document.getElementById('ckCfgSteps');
    if (stepsEl2) {
      var rawSteps2 = stepsEl2.value.trim();
      if (!rawSteps2) {
        delete st.ckSteps;
      } else if (rawSteps2 !== ckCfgStepsOrigStr) {
        var parsedSt = mergeCkStepsEdit(st.ckSteps, rawSteps2, ckCfgStepsOrigStr);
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
      st.ckBtnTextSrc = 'manual';
      if (((st.ckBtnSelector || '') !== prevSel2) || ((st.ckBtnText || '') !== prevTxt2)) delete st.ckBtnRegion;
    } else {
      delete st.ckBtnText; delete st.ckBtnSelector; delete st.ckBtnTextSrc;
      /* 仅当用户主动清空已有按钮词/选择器或切回自动模式时才清圈选区域；纯圈选站保存其他项保留 ckBtnRegion */
      if (prevSel2 || prevTxt2 || _ckCfgActivePreset === 'auto') delete st.ckBtnRegion;
    }
    var anchorClearedNote = '';
    var kwEl2 = document.getElementById('ckCfgKw');
    if (kwEl2) {
      var rawKw2 = kwEl2.value.replace(/\s+/g, ' ').trim().slice(0, 48);
      var btnChanged2 = ((st.ckBtnSelector || '') !== prevSel2) || ((st.ckBtnText || '') !== prevTxt2);
      var oldAnc2 = normalizeCkAnchor(st.ckBtnAnchor || _ckCfgRestoredAnchor);
      var keepRestoredPos = !!(_ckCfgRestoredAnchor && !st.ckBtnAnchor && _ckCfgActivePreset === 'page');
      var nextAnc2 = normalizeCkAnchor({
        kw: rawKw2,
        ctx: ((keepRestoredPos || !btnChanged2) && oldAnc2 && oldAnc2.ctx) || '',
        pos: ((keepRestoredPos || !btnChanged2) && oldAnc2 && oldAnc2.pos) || null
      });
      if (btnChanged2 && !keepRestoredPos && oldAnc2 && (oldAnc2.ctx || oldAnc2.pos)) {
        anchorClearedNote = '按钮文字/选择器已改，旧位置锚点已清除（只保留模糊关键词，防误点；可重新可视化定位采集）';
      }
      if (_ckCfgActivePreset === 'auto') {
        delete st.ckBtnAnchor; delete st.ckAnchorKwSrc; delete st.ckBtnRegion;
      } else if (nextAnc2) { st.ckBtnAnchor = nextAnc2; if (rawKw2) st.ckAnchorKwSrc = 'manual'; }
      else { delete st.ckBtnAnchor; delete st.ckAnchorKwSrc; }
      _ckCfgRestoredAnchor = null;
    }
    var apiEl2 = document.getElementById('ckCfgApi');
    var rawApi = apiEl2 ? apiEl2.value.trim() : '';
    if (rawApi) {
      var fullApi = '';
      if (/^\$\{origin\}/i.test(rawApi)) {
        fullApi = rawApi;
      } else {
        if (!/^https?:\/\//i.test(rawApi) && rawApi.charAt(0) !== '/') rawApi = '/' + rawApi;
        fullApi = /^https?:\/\//i.test(rawApi) ? upHttps(rawApi) : (siteOrigin(st) + rawApi);
      }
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
        ct: inferCkApiCt(bodyVal2, parsedHdr2, (st.ckApi && st.ckApi.ct) || null, (st.ckApi && st.ckApi.body) || ''),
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
    if (visCb2) { st.ckNeedVisible = !!visCb2.checked; st.ckNeedVisibleSrc = 'manual'; }
    var apiFirstCb2 = document.getElementById('ckCfgApiFirst');
    if (apiFirstCb2) { if (apiFirstCb2.checked) st.ckApiFirst = true; else delete st.ckApiFirst; }
    var delayEl2 = document.getElementById('ckCfgDelaySec');
    if (delayEl2) {
      var dSec = parseInt(delayEl2.value, 10);
      if (isFinite(dSec) && dSec > 0) st.ckDelaySec = Math.min(30, dSec);
      else delete st.ckDelaySec;
    }
    var tzEl2 = document.getElementById('ckCfgTzOffset');
    if (tzEl2) {
      var tzRaw = String(tzEl2.value || '').trim();
      var tzNum = tzRaw === '' ? NaN : parseInt(tzRaw, 10);
      if (isFinite(tzNum) && tzNum >= -720 && tzNum <= 840) st.tzOffsetMin = tzNum;
      else delete st.tzOffsetMin;
    }
    var winS2 = document.getElementById('ckCfgWinStart');
    var winE2 = document.getElementById('ckCfgWinEnd');
    if (winS2 && winE2) {
      var ws = String(winS2.value || '').trim(), we = String(winE2.value || '').trim();
      var pS = typeof parseCheckinWindowMin === 'function' ? parseCheckinWindowMin(ws) : null;
      var pE = typeof parseCheckinWindowMin === 'function' ? parseCheckinWindowMin(we) : null;
      if (pS !== null && pE !== null && pS !== pE) {
        st.ckWindowStart = ws; st.ckWindowEnd = we;
      } else {
        delete st.ckWindowStart; delete st.ckWindowEnd;
      }
    }
    var enCb2 = document.getElementById('ckCfgEnabled');
    var wantDis2 = enCb2 ? !enCb2.checked : isCheckinDisabled(st);
    setStationCheckinDisabled(st.id, wantDis2, true);
    var _prevDiagSave = st.ckTriggerDiag;
    /* 保存删/留 diag 都不碰未核实守卫字段：保存后自动验的
       config-ready diag 冲不掉它，30 分钟内不重复 OAuth。 */
    if (!(_prevDiagSave && _prevDiagSave.mode === 'relogin' && ckDiagVerified(_prevDiagSave) && isReloginCk(st))) {
      delete st.ckTriggerDiag;
    }
    saveStations('now');
    closeCkCfg();
    if (!syncDetailInPlace(st.id)) renderAll(st.id);
    syncToolsBodyInPlace();
    var _conflictSave = ckModeConflictText({ relogin: isReloginCk(st), visit: isVisitCk(st), visible: !!st.ckNeedVisible, hasPage: hasCustomCheckinPage(st), hasApi: ckHasApiPath(st) });
    var _saveNotes = [anchorClearedNote, _conflictSave].filter(Boolean).join('；');
    if (wantDis2) {
      tipMsg(st.name + ' · 已关闭签到' + (_saveNotes ? (' · ' + _saveNotes) : ''), _saveNotes ? 4200 : 0, _saveNotes ? 'warn' : 'info');
    } else if (st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st) || normalizeCkAnchor(st.ckBtnAnchor) || normalizeCkRegion(st.ckBtnRegion) || (st.ckApi && st.ckApi.url) || st.reloginCk || st.visitCk || st.ckNeedVisible || Number(st.ckDelaySec) > 0) {
      autoVerifyCkTrigger(st, false, _saveNotes ? ('已保存 · ' + _saveNotes) : '');
    } else {
      tipMsg('已保存签到页设置' + (_saveNotes ? (' · ' + _saveNotes) : ''), _saveNotes ? 4200 : 0, _saveNotes ? 'warn' : undefined);
    }
  }
  function resetCkCfg() {
    var st = ckCfgId ? byId(ckCfgId) : null;
    if (!st) return;
    delete st.ckPage; delete st.ckBtnText; delete st.ckBtnSelector; delete st.ckBtnTextSrc; delete st.ckSteps; delete st.ckBtnAnchor; delete st.ckAnchorKwSrc; delete st.ckBtnRegion; delete st.ckFramePath; delete st.ckApi; delete st.ckTriggerDiag; delete st.ckNeedVisible; delete st.ckNeedVisibleSrc; delete st.ckVisibleFallback; delete st.ckApiFirst; delete st.checkinPath; delete st.ckDelaySec; delete st.checkinStyle; delete st.bgCkSkipReason; delete st.bgCkSkipText; delete st.bgCkSkipAt; delete st.lastCkMethod; delete st.ckAbsentDay; delete st.veloera; delete st.veloeraCk; delete st.genStyle; delete st.reloginCk; delete st.visitCk; delete st.ckPageDefault;
    /* 纯配置判定后清除自定义须恢复种子默认类型（重登/首访），
       与旧域名兜底「内置默认保留」同语义，一次性迁移补标。 */
    if (typeof migrateCkTypeDefaults === 'function') migrateCkTypeDefaults(st);
    ckCfgStepsOrigStr = '';
    var stepsEl3 = document.getElementById('ckCfgSteps'); if (stepsEl3) stepsEl3.value = '';
    var stepsHint3 = document.getElementById('ckCfgStepsHint');
    if (stepsHint3) { stepsHint3.textContent = '最多 4 步，多步用 → 或 | 分隔，支持菜单文字或 CSS 选择器；未填时也会自动展开折叠侧边栏与二级菜单'; stepsHint3.style.color = ''; }
    var kwEl3 = document.getElementById('ckCfgKw'); if (kwEl3) kwEl3.value = '';
    var ancHint3 = document.getElementById('ckCfgAnchorHint');
    if (ancHint3) { ancHint3.textContent = '可视化定位时自动采集屏幕位置与周围文字锚点'; ancHint3.style.color = ''; }
    var apiEl3 = document.getElementById('ckCfgApi'); if (apiEl3) apiEl3.value = '';
    var apiMeth3 = document.getElementById('ckCfgApiMethod'); if (apiMeth3) apiMeth3.value = 'POST';
    var apiHdr3 = document.getElementById('ckCfgApiHeaders'); if (apiHdr3) apiHdr3.value = '';
    var apiBody3 = document.getElementById('ckCfgApiBody'); if (apiBody3) apiBody3.value = '';
    var apiOk3 = document.getElementById('ckCfgApiOk'); if (apiOk3) apiOk3.value = '';
    var rlCb3 = document.getElementById('ckCfgRelogin'); if (rlCb3) rlCb3.checked = isReloginCk(st);
    var vsCb3 = document.getElementById('ckCfgVisit'); if (vsCb3) vsCb3.checked = isVisitCk(st);
    var visCb3 = document.getElementById('ckCfgVisible'); if (visCb3) visCb3.checked = false;
    var apiFirstCb3 = document.getElementById('ckCfgApiFirst'); if (apiFirstCb3) apiFirstCb3.checked = false;
    delete st.tzOffsetMin; delete st.ckWindowStart; delete st.ckWindowEnd;
    var delayEl3 = document.getElementById('ckCfgDelaySec'); if (delayEl3) delayEl3.value = '';
    var tzEl3 = document.getElementById('ckCfgTzOffset'); if (tzEl3) tzEl3.value = '';
    var winS3 = document.getElementById('ckCfgWinStart'); if (winS3) winS3.value = '';
    var winE3 = document.getElementById('ckCfgWinEnd'); if (winE3) winE3.value = '';
    var enCb3 = document.getElementById('ckCfgEnabled'); if (enCb3) enCb3.checked = !isCheckinDisabled(st);
    _ckCfgHiddenPageDraft = null;
    _ckCfgRestoredAnchor = null;
    delete st._ckPageDraft;
    st.ckFound = null; st.ckTriedAt = null;
    saveStations();
    document.getElementById('ckCfgUrl').value = '';
    document.getElementById('ckCfgBtn').value = '';
    var btnHint3 = document.getElementById('ckCfgBtnHint');
    if (btnHint3) { btnHint3.textContent = '支持按钮文字或网页选择器'; btnHint3.style.color = ''; }
    syncCkCfgPresetUi(ckDetectPresetMode({ disabled: isCheckinDisabled(st), relogin: isReloginCk(st), visit: isVisitCk(st), hasPage: false }));
    syncCkCfgAdvUi(st);
    renderCkCfgTestBox(null, '');
    if (!syncDetailInPlace(st.id)) renderAll(st.id);
    syncToolsBodyInPlace();
    tipMsg('已清除自定义签到配置 · 恢复自动发现（签到开关保持不变' + (isReloginCk(st) ? '，本站重登型为内置默认已保留' : '') + (isVisitCk(st) ? '，本站访问即领为内置默认已保留' : '') + '）');
  }
  var _pickPageOpening = false;
  async function openPickPageFast(st, startUrl) {
    if (_pickPageOpening) return null;
    _pickPageOpening = true;
    try {
      tipMsg('正在打开「' + st.name + '」定位签到页…', 1600);
      switchNativeAcctSession(st);
      if (hasSameOriginPeer(st)) {
        try { await Promise.race([syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true }), sleepMs(1200)]); } catch (eS) { typeof diagSwallow === 'function' && diagSwallow('04:726', eS); }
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
      if (!(st.ckTriggerDiag && st.ckTriggerDiag.mode === 'relogin' && ckDiagVerified(st.ckTriggerDiag))) delete st.ckTriggerDiag;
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
  function renderCkHub(force) {
    var _ov = document.getElementById('ckHubOverlay');
    if (!force && _ov && !_ov.classList.contains('open')) return;
    var el = document.getElementById('ckHubList');
    if (!el) return;
    var customN = 0, okTrigN = 0, unverifiedTrigN = 0;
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
      var hasCustom = !!(st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st) || (typeof normalizeCkAnchor === 'function' && normalizeCkAnchor(st.ckBtnAnchor)) || (typeof normalizeCkRegion === 'function' && normalizeCkRegion(st.ckBtnRegion)) || (st.ckApi && st.ckApi.url) || st.reloginCk || st.visitCk);
      if (hasCustom) customN++;
      var diag = st.ckTriggerDiag;
      var diagStale = !!(diag && typeof ckDiagStale === 'function' && ckDiagStale(diag, st));
      if (!diagStale && ckDiagVerified(diag)) okTrigN++;
      else if (diag && (diagStale || (diag.ok && diag.unverifiedLive))) unverifiedTrigN++;
      var desc = isReloginCk(st) ? ('重登 ' + ckReloginProviderLabel(st) + ' 签到')
        : (isVisitCk(st) ? '首访 / 首登即领'
          : ((st.ckApi && st.ckApi.url) ? '已录接口 · 直调' : (st.ckPage ? ('页：' + ckDisplayPath(st.ckPage)) : '自动发现')));
      if (st.ckPage && (st.ckApi && st.ckApi.url)) desc += ' · 页：' + ckDisplayPath(st.ckPage);
      if (hasCkSteps(st)) desc += ' · 路径：' + st.ckSteps.length + '步';
      if (st.ckBtnText || st.ckBtnSelector) desc += ' · 钮：' + (st.ckBtnText || st.ckBtnSelector);
      var trigHtml = '';
      if (ckHubTestingId === st.id || ckHubTestingIds[st.id]) {
        trigHtml = '<div class="m-status ck-sub-line warn"><i class="mini-spin"></i>正在检测能否触发…</div>';
      } else if (typeof isSiteCheckinDisabledToday === 'function' && isSiteCheckinDisabledToday(st)) {
        trigHtml = '<div class="m-status ck-sub-line">站方今日未开启签到（已自动跳过，跨日或站方重开后自动恢复；点「测触发」可重新探测，点「关签」可彻底关闭）</div>';
      } else if (diag && diag.text) {
        var tc = (!diagStale && ckDiagVerified(diag)) ? 'ok' : (diag.kind === 'expired' || diag.kind === 'nologin' ? 'err' : 'warn');
        trigHtml = '<div class="m-status ck-sub-line"><span class="' + tc + '">' + esc(diag.text) + (diagStale ? '（旧检测，点「测触发」重测）' : '') + '</span></div>';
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
    if (sub) sub.textContent = '可触发 ' + okTrigN + '/' + activeN + (unverifiedTrigN ? (' · 未实测 ' + unverifiedTrigN + ' 家不计可触发') : '') + (offN ? (' · 已排除 ' + offN + ' 家关签') : (' · 自定义 ' + customN + ' 家'));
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
    renderCkHub(true);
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
    /* 提示与执行一致（第二轮 P2）：今日已签不真跑；首访仅无页面/
       接口时真访；页+接口页面 dry 优先不真发接口。 */
    if (isReloginCk(st)) tipMsg(st.name + ' · 正在真跑静默重登检测（今日已签只核流水不重登）…', 3200);
    else if (checkinToday(st) && ((st.ckApi && st.ckApi.url) || isVisitCk(st) || hasCustomCheckinPage(st))) tipMsg(st.name + ' · 今日已签到，检测不重复执行…', 3200);
    else if (isVisitCk(st) && !hasCustomCheckinPage(st) && !(st.ckApi && st.ckApi.url)) tipMsg(st.name + ' · 正在真访首访页检测（真访问一次并核进账/流水）…', 3200);
    else if ((st.ckApi && st.ckApi.url) && !hasCustomCheckinPage(st)) tipMsg(st.name + ' · 正在真跑检测（真发一次直调接口并核实）…', 3200);
    else if ((st.ckApi && st.ckApi.url) && hasCustomCheckinPage(st)) tipMsg(st.name + ' · 正在只读检测页面按钮（页面优先，检测不实点、不真发接口）…', 3200);
    try {
      var diag = await testCheckinTriggerOne(st, null, true, { liveRelogin: true });
      ckWriteTriggerDiag(st, diag);
      saveStations();
      tipMsg(st.name + ' · ' + diag.text, 0, ckDiagVerified(diag) ? 'ok' : ((diag && (diag.kind === 'expired' || diag.kind === 'fail')) ? 'err' : 'warn'));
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
    var okCnt = 0, unverifiedCnt = 0;
    var taskRows = buildBatchAcctRows().filter(function (r) { return !r.head && ckBatchEligible(r.st, r.acct); }) /* R1 同一 eligible 口径 */;
    if (!taskRows.length) {
      ckHubTestingAll = false; ckHubAbort = null; renderCkHub();
      tipMsg('暂无可签账号（待接入/关签/封禁已排除），无需检测');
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
          ckWriteTriggerDiag(vst, diag);
          if (ckDiagVerified(diag)) okCnt++;
          else if (diag && diag.ok && diag.unverifiedLive) unverifiedCnt++;
          commitAcctRunner(vst);
        } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:902', e); } finally {
          if (ckHubTestingIds[tr.st.id] > 1) ckHubTestingIds[tr.st.id]--;
          else delete ckHubTestingIds[tr.st.id];
        }
        scheduleHubRender();
      }, { kind: 'ckHub', baseLimit: 4, abortCtl: ctl });
      flushSaveStations();
    } finally {
      ckHubTestingId = null;
      ckHubTestingIds = {};
      ckHubTestingAll = false;
      ckHubAbort = null;
      syncCkTriggerViews(null);
    }
    if (!ctl.stopped) tipMsg('触发检测完成 · ' + okCnt + ' / ' + taskRows.length + ' 项可正常签到' + (unverifiedCnt ? (' · ' + unverifiedCnt + ' 项未实测不计可触发') : ''));
  }
  async function ckHubPickPage(id) {
    var st = byId(id);
    if (!st) return;
    closeCkHub();
    var startUrl = st.ckPage ? sub2CkPageUrl(st) : stationWebUrl(st);
    var res = await openPickPageFast(st, startUrl);
    if (saveTaughtCkPage(st, res)) {
      var descH = describeTaughtCk(st, res);
      if (!(st.ckTriggerDiag && st.ckTriggerDiag.mode === 'relogin' && ckDiagVerified(st.ckTriggerDiag))) delete st.ckTriggerDiag;
      renderAll(null);
      autoVerifyCkTrigger(st, false, descH);
    }
  }
  function ckHubOpenCfg(id) {
    closeCkHub();
    openCkCfg(id);
  }

  async function doCheckinAcct(id, acctId, opts) {
    doHaptic('tick');
    return await doCheckin(id, Object.assign({}, opts || {}, { acctId: acctId }));
  }
  async function doCheckin(id, opts) {
    opts = opts || {}; var force = !!opts.force;
    var st = byId(id); if (!st) return;
    if (isCheckinDisabled(st)) { tipMsg(st.name + ' · 已关闭签到，可在「签到状态」行重新开启'); return; }
    var actA = (opts.acctId && typeof acctById === 'function' ? acctById(st, opts.acctId) : null) || activeAcctOf(st);
    var ak = acctKeyOf(st, actA);
    var _ckWasTodayAtStart = !!acctCheckinToday(st, actA);
    if (ckSingles[ak] || ckActiveAccts[ak]) { tipMsg('当前账号正在签到中 · 稍等'); return; }
    if (!force && acctCheckinToday(st, actA)) { tipMsg('今日已签到 · 点按钮可强制重签核验'); return; }
    if (force && acctCheckinToday(st, actA)) tipMsg('正在强制核验并重签「' + (actA.label || '主号') + '」…');
    if (!st.webLogin) {
      tipMsg('在「编辑站点」里开启网页登录后即可直接签到');
      return;
    }
    /* R-36 修复：in-flight 标志在 await 登录前立即置位，防双击双入；
       早退路径逐一清标志 */
    ckSingles[ak] = true;
    try {
    if (actA) actA._refGen = (Number(actA._refGen) || 0) + 1;
    var cred = getCredFor(st, actA) || {};
    if (!hasAnyAuth(st, cred)) {
      var _autoCk = (typeof tryAutoReloginFirst === 'function')
        ? await tryAutoReloginFirst(st, actA) : { ok: false };
      var lr = _autoCk.ok ? 'ok' : null;
      if (!_autoCk.ok) {
        if (actA && actA.id !== st.activeAcctId && typeof switchStationAccount === 'function') switchStationAccount(id, actA.id);
        tipMsg('自动登录未通过，先登录一次再继续签到');
        lr = await doLogin(id, { noCatchupCheckin: true });
      }
      if (lr === 'fail' || !byId(id)) { delete ckSingles[ak]; return; }
      cred = getCredFor(st, actA) || {};
      if (!hasAnyAuth(st, cred)) { delete ckSingles[ak]; return; }
      if (!force && acctCheckinToday(st, actA)) { delete ckSingles[ak]; tipMsg('今日已签到'); return; }
    }
    var vstC = makeAcctRunner(st, actA);
    syncStationBgUi(id);
    try {
      try { await refreshStation(vstC, { fast: true, skipCheckinMark: true, forceBalance: true }); } catch (e0) { typeof diagSwallow === 'function' && diagSwallow('04:965', e0); }
      var before = readLiveBal(vstC);
      /* R3：单签顺序与自动签一致——重登型 > 页面按钮/接口 > 首登即领；
         配了重登/页面/接口时走 autoCheckin，不让首登压过它们 */
      if (isVisitCk(vstC) && !isReloginCk(vstC) && !hasCustomCheckinPage(vstC) && !(vstC.ckApi && vstC.ckApi.url)) {
        tipMsg('正在完成首登/首访签到并核验余额…');
        var fRes = await withNativeCheckinLock(vstC, function () { return ckVisitGrant(vstC, before, { force: force }); });
        if (byId(id)) commitAcctRunner(vstC);
        syncStationBgUi(id);
        tipMsg((fRes && fRes.text ? fRes.text : '首访签到完成') + ' · ' + acctDisplayName(st, actA));
        return;
      }
      if (opts.catchup && isReloginCk(vstC)) {
        /* W56：刚手动登录完的补签只核流水/进账落戳，绝不再退出重登回环 */
        var logEvC = (typeof verifyReloginCheckinLog === 'function') ? await verifyReloginCheckinLog(vstC) : null;
        if (logEvC && logEvC.found) {
          if (logEvC.amount != null && logEvC.amount > 0) recordCkIncome(vstC, logEvC.amount, 'relogin_log');
          vstC.ckWitnessDay = stationTodayStr(vstC);
          markCheckinDone(vstC);
          if (byId(id)) commitAcctRunner(vstC, { saveNow: true });
          syncStationBgUi(id);
          tipMsg('流水已核实今日签到' + (logEvC.amount ? (' ' + fmtMoneyDelta(vstC, logEvC.amount)) : ''), 0, 'ok');
        } else {
          if (byId(id)) commitAcctRunner(vstC);
          syncStationBgUi(id);
          tipMsg('已登录 · 今日签到未核实到进账，可点签到重试', 0, 'warn');
        }
        return;
      }
      if (isReloginCk(vstC)) {
        if (hasWebLogin()) {
          tipMsg('正在自动退出并重登 ' + ckReloginProviderLabel(vstC) + ' 签到…');
          var ar = await autoCheckin(vstC, { force: force });
          if (byId(id)) commitAcctRunner(vstC);
          syncStationBgUi(id);
          if (ar && (ar.kind === 'done' || ar.kind === 'already' || ar.reloginOk)) {
            var arTone = (ar.kind === 'fail' || ar.kind === 'unconfirmed') ? 'warn' : 'ok';
            tipMsg((ar.text || '已重登签到') + ' · ' + acctDisplayName(st, actA), 0, arTone);
            return;
          }
          tipMsg((ar && ar.text ? ar.text + ' · ' : '') + '转打开页面手动重登');
          await sleepMs(700);
        } else {
          tipMsg('签到方式：先退出，再用 ' + ckReloginProviderLabel(vstC) + ' 重新登录 · 需你本人完成');
        }
        await new Promise(function (res) { setTimeout(res, 900); });
        clearStaleCkBatchEntry(vstC);
        var hadSessMan = hasSessionCred(getCred(vstC) || {});
        var credBackupMan = hadSessMan ? Object.assign({}, getCred(vstC) || {}) : null;
        if (hadSessMan) {
          try { saveNativeAcctSession(vstC); } catch (eBkM) { typeof diagSwallow === 'function' && diagSwallow('04:1902a', eBkM); }
          try { if (typeof saveNativeAcctLsSnapshot === 'function') saveNativeAcctLsSnapshot(vstC, credBackupMan); } catch (eBkML) { typeof diagSwallow === 'function' && diagSwallow('04:1902b', eBkML); }
        }
        clearStationSession(vstC, false, { keepNativeSnapshot: true });
        if (byId(id)) commitAcctRunner(vstC);
        syncStationBgUi(id);
        var lres = await withOriginWebLock(siteOrigin(vstC), async function () {
          if (hasSameOriginPeer(vstC)) {
            prepareBlankNativeAcctSession(vstC);
            await clearWebStorage(vstC, { shared: true, preserveRefresh: true });
          } else {
            clearOriginCookies(vstC);
            if (hasWebLs()) {
              try { await clearWebStorage(vstC, { preserveRefresh: true, timeoutMs: 2200 }); } catch (eCl) { typeof diagSwallow === 'function' && diagSwallow('04:1019', eCl); }
            }
          }
          return await openWebNative(stationLoginUrl(vstC), 'login', acctDisplayName(st, actA) + ' · 重新登录', null, acctKeyOf(st, actA));
        });
        if (!byId(id)) return;
        if (!(lres && lres.ok)) {
          // 手动重登取消/未完成：回滚先前健康会话，不白白把已登录账号清掉
          if (credBackupMan) {
            await ckRollbackReloginSession(vstC, credBackupMan, lres);
            if (byId(id)) commitAcctRunner(vstC, { saveNow: true });
            syncStationBgUi(id);
          }
          return;
        }
        if (lres && lres.ok) {
          var credA = getCred(vstC) || {};
          applyWebLoginResult(vstC, credA, lres);
          if (setCred(vstC, credA, { sync: true }) === false) {
            delete probeHitsByStation[acctKeyOf(vstC)];
            delete mergeUserByStation[acctKeyOf(vstC)];
            return;
          }
          saveNativeAcctSession(vstC);
          saveOAuthCookieSnapshot(vstC);
          saveNativeAcctLsSnapshot(vstC, credA);
          vstC.note = null;
          vstC.state = 'loading';
          commitAcctRunner(vstC);
          syncStationBgUi(id);
          var rA = await refreshStation(vstC, { verifySession: true });
          if (rA === 'ok') clearReloginBlock(vstC);
          if (rA !== 'ok') mergeProbeDiag(vstC);
          if (vstC.state === 'loading') vstC.state = vstC.live ? 'ok' : (rA === 'needlogin' ? 'needlogin' : 'error');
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
                vstC.ckWitnessDay = stationTodayStr(vstC);
                markCheckinDone(vstC);
                if (byId(id)) commitAcctRunner(vstC, { saveNow: true });
                runPostLoginChain(vstC);
                syncStationBgUi(id);
                tipMsg('重新登录成功 · 今日签到已完成（额度以余额为准）', 0, 'ok');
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
      var guardPreset = (typeof ckSubmitGuardTs === 'function') ? ckSubmitGuardTs(vstC) : 0;
      tipMsg(guardPreset ? '已提交待确认 · 先核验状态再决定是否续跑…'
        : (((vstC.ckApi && !hasCustomCheckinPage(vstC)) || (vstC.ckApiFirst && hasCustomCheckinPage(vstC))) ? '正在接口优先签到（明确未受理才回页面）…' : (vstC.ckApi ? '正在页面优先签到（明确未触发才降级接口）…'
        : ((hasCustomCk && vstC.ckNeedVisible) ? '正在自动签到（含自动过验证等待）…' : '正在自动签到…'))));
      var gck = await autoCheckin(vstC, { allowVisibleRelay: true, force: force });
      ckDiagLog(vstC, 'doCheckin-result kind=' + ((gck && gck.kind) || 'none')
        + ' submitted=' + !!(gck && gck.submitted) + ' text=' + String((gck && gck.text) || '').slice(0, 120));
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
        tipMsg(ckFailReasonText(gck, { full: true }) + ' · 未提交，可再次点「去签到」重试', 4200, 'warn');
        return;
      }
      if (gck && gck.kind === 'expired') {
        var expHint = ckFailReasonText(gck, { full: true });
        tipMsg(expHint + '，请重新登录', 4200, 'err');
        return;
      }
      if (gck && gck.kind === 'nologin') { tipMsg('先登录一次，再继续签到'); return; }
      if (gck && gck.kind === 'skip') { tipMsg(gck.text || '已停止'); return; }
      if (gck && gck.kind === 'fail' && !(gck.sessionStillValid && gck.action === 'openpage' && hasWebBridge())) {
        tipMsg((gck.text || '签到未成功') + ' · ' + acctDisplayName(st, actA), 3400);
        return;
      }
      var needCfgPick = !!(gck && gck.kind === 'manual' && !hasCustomCheckinPage(vstC));
      var fb = ckFallbackDecision({ gck: gck, needCfgPick: needCfgPick, resumeTried: false });
      var url = st.ckPage ? sub2CkPageUrl(vstC) : await ckPageUrlResolved(vstC);
      ckDiagLog(vstC, 'fallback-open mode=' + fb.mode + ' resume=' + !!fb.resume
        + ' hint=' + JSON.stringify(buildCkHint(vstC, { resume: !!fb.resume }) || {}).slice(0, 200));
      if (fb.mode === 'none') {
        tipMsg((gck && gck.text ? gck.text : '签到未确认')
          + ' · 请核对余额/流水，不要重复点签到', 4200, 'warn');
        return;
      }
      if (fb.mode === 'autock') {
        tipMsg('自动签到未提交 · 续跑执行器，等安全验证通过后自动点击…');
        var rres = await withNativeCheckinLock(vstC, function () {
          return runVisibleCheckinRelayMarked(vstC, url, before, { resume: true, force: force });
        });
        ckDiagLog(vstC, 'doCheckin-result resume kind=' + ((rres && rres.kind) || 'none')
          + ' text=' + String((rres && rres.text) || '').slice(0, 120));
        if (byId(id)) commitAcctRunner(vstC);
        syncStationBgUi(id);
        if (rres && (rres.kind === 'done' || rres.kind === 'already')) {
          tipMsg(rres.text + ' · ' + acctDisplayName(st, actA), 0, 'ok');
          return;
        }
        if (rres && rres.kind === 'verify') {
          tipMsg(ckFailReasonText(rres, { full: true }) + ' · 未提交，可再次点「去签到」重试', 4200, 'warn');
          return;
        }
        if (!rres || rres.submitted || rres.kind === 'unconfirmed') {
          tipMsg(((rres && rres.text) || '签到未确认') + ' · 请核对余额/流水，不要重复点签到', 4200, 'warn');
          return;
        }
        /* 续跑仍未定位/未提交：最终交还手动，下面开 browse 明说手动点 */
        gck = rres;
        needCfgPick = false;
        fb = { mode: 'browse', manual: true, resume: false };
        ckDiagLog(vstC, 'fallback-open mode=browse manual=1 after-resume kind=' + (rres.kind || 'none'));
      }
      if (needCfgPick) {
        tipMsg('未自动发现签到按钮，请在页面上点选签到按钮', 4200, 'warn');
      } else if (gck && gck.sessionStillValid) {
        tipMsg((gck.text || '签到通道鉴权被拒') + ' · 正在打开内置签到页，请在页面内完成授权或点击签到', 4400, 'warn');
      } else {
        tipMsg(((gck && gck.text) ? gck.text + ' · ' : '') + '已交还手动，请手动点击签到按钮（候选词以你的自定义为准，内置词仅弱参考）', 4200, 'warn');
      }
      var openHint = needCfgPick ? { autoPick: true } : null;
      var openTitle = needCfgPick ? (acctDisplayName(st, actA) + ' · 定位签到页') : (acctDisplayName(st, actA) + ' · 签到');
      var wres = needCfgPick
        ? await openPickPageFast(vstC, url)
        : await withOriginWebLock(siteOrigin(vstC), async function () {
            switchNativeAcctSession(vstC);
            try { await Promise.race([syncAcctWebStorage(vstC, getCred(vstC) || {}, { skipLock: true }), sleepMs(1500)]); } catch (eS2) { typeof diagSwallow === 'function' && diagSwallow('04:1116', eS2); }
            return await openWebNative(url, 'browse', openTitle, openHint, ak);
          });
      if (!byId(id)) return;
      var _taughtManual = saveTaughtCkPage(st, wres, { skipAcctState: true });
      /* 重建新鲜 runner：杜绝前面 autoCheckin 改动的旧 SHARED_FIELDS 覆盖 saveTaughtCkPage 刚学会的新配置；
         账户级状态（pagePoints / ckAlreadyStrong / 余额涨额 / 落戳）严格写入目标账号 vstPost，杜绝多账号串写 */
      var vstPost = makeAcctRunner(st, actA);
      if (gck && gck.sessionStillValid) {
        try { saveNativeAcctSession(vstPost); } catch (eSvAuth) { typeof diagSwallow === 'function' && diagSwallow('04:authAssist:saveSess', eSvAuth); }
        if (typeof invalidateAcctLsSyncCache === 'function') invalidateAcctLsSyncCache(siteOrigin(vstPost), acctKeyOf(vstPost));
      }
      if (wres && wres.pagePoints != null && isFinite(Number(wres.pagePoints)) && Number(wres.pagePoints) >= 0) {
        vstPost.live = Object.assign({ balance: null, updatedAt: Date.now() }, vstPost.live || {}, {
          points: Number(wres.pagePoints), pointsAt: Date.now()
        });
      }
      if (wres && wres.ckAlreadyStrong && !(typeof isReloginCk === 'function' && isReloginCk(vstPost))) {
        markCheckinDone(vstPost);
        if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(vstPost);
      }
      var cred2 = getCred(vstPost) || {};
      if (hasAnyAuth(st, cred2)) {
        vstPost.state = 'loading';
        commitAcctRunner(vstPost, { onlyFields: ['state'], skipShared: true });
        syncStationBgUi(id);
        var r2 = await refreshStation(vstPost, { manualRefresh: true, ignoreBusy: true, allowPagePeek: false });
        if (_taughtManual) {
          var _afterManBal = readLiveBal(vstPost);
          var _manDelta = (r2 === 'ok' && before != null && _afterManBal != null && (_afterManBal - before) > 0.0001) ? (_afterManBal - before) : 0;
          if (!checkinToday(vstPost) && _manDelta > 0 && !(typeof isReloginCk === 'function' && isReloginCk(vstPost))) {
            recordCkIncome(vstPost, _manDelta, 'manual');
            markCheckinDone(vstPost);
          }
          if (byId(id)) commitAcctRunner(vstPost, { saveNow: true, skipShared: true });
          syncStationBgUi(id);
          tipMsg(describeTaughtCk(st, wres) + (checkinToday(vstPost) ? (' · 已同步今日已签到' + (_manDelta > 0 ? (' ' + fmtMoneyDelta(vstPost, _manDelta)) : '')) : ' · 已保存，再次点「去签到」即可生效'), 3400, checkinToday(vstPost) ? 'ok' : undefined);
          return;
        }
        reportCheckinResult(vstPost, before, r2, '已打开签到页（手动）',
          '已打开签到页 · 请手动点击签到按钮（候选词以你的自定义为准，内置词仅弱参考），完成后余额通常会在稍后更新');
        if (byId(id)) commitAcctRunner(vstPost, { saveNow: true, skipShared: false });
        syncStationBgUi(id);
      } else if (_taughtManual) {
        if (byId(id)) commitAcctRunner(vstPost, { saveNow: true, skipShared: true });
        tipMsg(describeTaughtCk(st, wres) + (checkinToday(vstPost) ? ' · 已同步今日已签到' : ' · 已保存，再次点「去签到」即可生效'), 3400, checkinToday(vstPost) ? 'ok' : undefined);
        syncStationBgUi(id);
        return;
      }
    } finally {
      delete ckSingles[ak];
      if (byId(id)) syncStationBgUi(id);
    }
    } finally {
      delete ckSingles[ak];
      /* 首次手动点击签到成功（今日已签）后，后台静默自动开启；
         设置里明确关闭过则尊重，不强开。 */
      try {
        if (byId(id) && !_ckWasTodayAtStart && checkinToday(byId(id)) && typeof enableBgCheckinAfterManual === 'function') {
          enableBgCheckinAfterManual('manual-checkin');
        }
      } catch (eBgAuto) { typeof diagSwallow === 'function' && diagSwallow('04:bg-auto-enable', eBgAuto); }
    }
  }
  /* originOf 已统一到 upHttps 旁的 v2.5.2 定义（先升 https 再取源） */
  async function doLogout(id) {
    var st = byId(id);
    if (!st) return;
    var isPeer = hasSameOriginPeer(st);
    var hasAcctVault = !!(window.MuseBridge && typeof MuseBridge.acctSessionClear === 'function');
    if (typeof bumpAcctSlotGen === 'function') bumpAcctSlotGen(st);
    clearStaleCkBatchEntry(st);
    clearStationSession(st);
    var clearOk = true;
    if (!isPeer || !hasAcctVault) {
      clearOriginCookies(st);
      if (hasWebLs()) {
        try { clearOk = await clearWebStorage(st, { logout: true }); } catch (e) { clearOk = false; }
      }
    } else if (hasWebLs()) {
      try { clearOk = await withOriginWebLock(siteOrigin(st), function () { return clearWebStorage(st, { shared: true }); }); }
      catch (e2) { clearOk = false; }
    }
    renderAll(id);
    if (!clearOk) tipMsg('已退出登录 · 站点网页缓存清理未确认，下次登录将重新清理', 3600, 'warn');
    else tipMsg(isPeer && hasAcctVault ? '已退出当前账号 · 不影响同站其他账号' : '已退出登录 · 本机登录状态与缓存已清除');
  }

  /* 全部刷新：对所有已接入站并行拉取，toast 报真实成功/失败家数。
     refreshAll(true) = 自动刷新静默模式（v2.3.4）：不弹 toast，其余
     口径与手动完全一致；任一模式完成且至少一家 ok，都更新自动刷新
     的计时锚点（上次成功刷新时间），手动刷新因此重置 5 分钟计时。 */
  var refreshing = false;
  /* 4.1.17-04 统一后台调度器：收口刷新、签到、连通检测等批任务的在途登记与交互/慢帧降速，
     仅保留脱敏类别计数，同源串行与取消可恢复语义由各池共同遵守。 */
  var MirrorBgScheduler = (function () {
    var seq = 0, active = Object.create(null);
    function begin(kind) {
      var id = ++seq;
      active[id] = { kind: String(kind || 'task'), at: Date.now() };
      return id;
    }
    function end(id) {
      if (id && active[id]) delete active[id];
    }
    function snapshot() {
      var counts = Object.create(null), total = 0;
      Object.keys(active).forEach(function (k) {
        var kind = active[k].kind;
        counts[kind] = (counts[kind] || 0) + 1;
        total++;
      });
      return { total: total, counts: counts };
    }
    function createThrottle(opts) {
      opts = opts || {};
      var baseLimit = Math.max(1, Number(opts.baseLimit) || 5);
      var navAtStart = typeof tabWorkId === 'number' ? tabWorkId : 0;
      var slow = 0, prevFrame = 0, constrained = false, sampleId = 0, stopped = false;
      function sample(ts) {
        if (stopped || (typeof tabWorkId === 'number' && navAtStart !== tabWorkId) || document.hidden || (opts.isDone && opts.isDone())) {
          sampleId = 0; return;
        }
        slow = prevFrame && ts - prevFrame > 40 ? slow + 1 : 0;
        prevFrame = ts;
        if (slow >= 2) { constrained = true; sampleId = 0; return; }
        sampleId = requestAnimationFrame(sample);
      }
      return {
        start: function (workerCount) {
          if (workerCount > baseLimit && typeof requestAnimationFrame === 'function' && !document.hidden) {
            sampleId = requestAnimationFrame(sample);
          }
        },
        stop: function () {
          stopped = true;
          if (sampleId && typeof cancelAnimationFrame === 'function') { cancelAnimationFrame(sampleId); sampleId = 0; }
        },
        shouldYieldExtra: function (workerIndex) {
          if (workerIndex < baseLimit) return false;
          var navChanged = (typeof tabWorkId === 'number' && navAtStart !== tabWorkId);
          var busy = (typeof isMotionBusy === 'function' && isMotionBusy());
          var otherHeavy = opts.kind === 'refresh' && typeof ckBatch !== 'undefined' && ckBatch && ckBatch.running;
          return !!(constrained || navChanged || busy || otherHeavy || document.hidden);
        },
        interTaskDelayMs: function () {
          var busy = (typeof isMotionBusy === 'function' && isMotionBusy());
          return (busy || constrained) ? 36 : 8;
        }
      };
    }
    return { begin: begin, end: end, snapshot: snapshot, createThrottle: createThrottle };
  })();
  window.MirrorBgScheduler = MirrorBgScheduler;
  /* 每站内部还会并行拉取余额、日志、状态及模型。分散启动，按同源串行。
     计数只用于进度和超时，真正执行前仍检查凭据、封禁和签到占用。 */
  async function refreshPool(targets, limit, onStep, opts) {
    var ctl = (opts && opts.abortCtl) || null;
    var results = new Array(targets.length);
    var totalAccts = 0, counts = [];
    var groups = [], byOrg = Object.create(null);
    targets.forEach(function (st, idx) {
      var count = opts && opts.taskCounts && opts.taskCounts[idx];
      if (!count) count = ensureAccounts(st).filter(function (a) { return acctRefreshable(st, a); }).length;
      counts[idx] = Math.max(1, count);
      totalAccts += counts[idx];
      var gk = siteOrigin(st) || st.id;
      if (!byOrg[gk]) { byOrg[gk] = []; groups.push(byOrg[gk]); }
      byOrg[gk].push(idx);
    });
    var schedTok = MirrorBgScheduler.begin('refresh');
    // 导航可能在两次取任务之间完成，关闭动画也要识别这次交互。
    var next = 0, done = 0;
    // 统一慢帧与交互降速：手动扩容期间连续两个慢帧或切页/互动时多余工作线程安全退出。
    var throttle = MirrorBgScheduler.createThrottle({
      kind: 'refresh', baseLimit: 6,
      isDone: function () { return next >= groups.length || !!(ctl && ctl.stopped); }
    });
    async function worker(workerIndex) {
      if (workerIndex) await sleepMs(workerIndex * 12);
      while (next < groups.length && !(ctl && ctl.stopped)) {
        // 切页、拖动、签到并行或连续慢帧时不再启动额外的来源组；在途任务仍按原顺序提交。
        if (throttle.shouldYieldExtra(workerIndex)) return;
        var grp = groups[next++];
        for (var gi = 0; gi < grp.length && !(ctl && ctl.stopped); gi++) {
          var i = grp[gi];
          // 超时后迟到的回包只看自己的任务标记。
          let stepFired = false, timedOut = false;
          var guardT = null;
          var acctCnt = counts[i];
          var guardMs = Math.min(75000, Math.max(18000, acctCnt * 16000));
          try {
            var stOpts = Object.assign({}, opts || {}, {
              abortCtl: ctl, batchRefresh: true,
              isStopped: function () { return timedOut || !!(ctl && ctl.stopped); }
            });
            var stTask = refreshStationAllAccounts(targets[i], function (stRef, acctRef) {
              if (timedOut || (ctl && ctl.stopped)) return;
              stepFired = true;
              done++;
              if (onStep) { try { onStep(done, totalAccts, stRef, acctRef); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1209', e); } }
            }, stOpts);
            var guardP = new Promise(function (resolve) { guardT = setTimeout(function () { resolve('__timeout__'); }, guardMs); });
            var racers = [stTask, guardP];
            if (ctl) racers.push(ctl.promise);
            var rOne = await Promise.race(racers);
            if (rOne === BATCH_ABORTED || (ctl && ctl.stopped)) {
              results[i] = 'skip';
              break;
            }
            if (rOne === '__timeout__') {
              timedOut = true;
              results[i] = 'error';
              if (!stepFired) {
                done++;
                if (onStep) { try { onStep(done, totalAccts, targets[i], activeAcctOf(targets[i])); } catch (e3) { typeof diagSwallow === 'function' && diagSwallow('04:1230', e3); } }
              }
            } else {
              results[i] = rOne;
            }
          } catch (e) {
            results[i] = 'error';
            if (!stepFired) {
              done++;
              if (onStep) { try { onStep(done, totalAccts, targets[i], activeAcctOf(targets[i])); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('04:1239', e2); } }
            }
          } finally {
            if (guardT) { clearTimeout(guardT); guardT = null; }
          }
          if ((gi + 1 < grp.length || next < groups.length) && !(ctl && ctl.stopped)) {
            await sleepMs(throttle.interTaskDelayMs());
          }
        }
      }
    }
    var ws = [];
    for (var k = 0; k < Math.min(8, limit, groups.length); k++) ws.push(worker(k));
    throttle.start(ws.length);
    try { await Promise.all(ws); }
    finally { throttle.stop(); MirrorBgScheduler.end(schedTok); }
    recomputeDailySummary();
    return results;
  }
  var _ovProgHideT = null;
  var _refreshAbort = null;
  // 每次刷新只保留一个明确的用户意图，重复点击撤销，停止刷新也撤销。
  var afterRefreshAction = null;
  function enqueueAfterRefresh(label, run) {
    var prev = afterRefreshAction;
    if (prev && prev.run === run) {
      afterRefreshAction = null;
      tipMsg('已取消排队 · ' + label);
      return;
    }
    afterRefreshAction = {label:label, run:run};
    tipMsg((prev ? '已替换排队任务 · ' : '') + '刷新后' + label + ' · 再点取消');
  }
  async function runAfterRefresh(ctl) {
    var job = afterRefreshAction;
    afterRefreshAction = null;
    if (!job || (ctl && ctl.stopped)) return;
    if (document.hidden || isAnyModalOpen()) { tipMsg(job.label + '未启动，请返回后重试'); return; }
    try { await job.run(); }
    catch (err) { diagSwallow('refresh:queued',err); tipMsg(job.label + '启动失败，请重试'); }
  }
  function stopRefreshAll() {
    if (!refreshing) return;
    afterRefreshAction = null;
    if (_refreshAbort) _refreshAbort.stop();
    cancelNativeActiveOps({ webAct: false, http: true, exclude: 'refresh' });
    ovRefreshProg.active = false;
    syncOvRefreshProg();
    tipMsg('已停止刷新');
  }
  // 仅对本次已提交的单账号行做局部预览。筛选、汇总、多账号及虚拟占位仍由收尾同步处理。
  function previewRefreshRows(done) {
    // 点击切页不走横滑标志。首帧和进场期间保留队列，留给下一批或收尾更新。
    if (tabWorkFrame || tabWorkTimer || (window.MirrorSpringFold && MirrorSpringFold.pageActive())) return;
    if (!done.size || document.hidden || activeTab !== 'stations' || current || manageMode ||
        isMotionBusy() || stationFilter !== 'all' || ovSearchQuery || isAnyModalOpen()) return;
    var page = document.getElementById('page-0');
    if (!page || document.body.classList.contains('cm-open')) return;
    var visible = [];
    page.querySelectorAll('.mini[data-stid]:not([data-virt="off"])').forEach(function (row) {
      var id = row.dataset.stid, entry = done.get(id);
      if (!entry || visible.length >= 4 || row.matches('.pressing,.mini-multi') ||
          row.closest('.ov-cat-card:not(.open)')) return;
      var st = entry.st, acct = entry.acct;
      if (byId(id) !== st || st.accounts.length !== 1 || st.accounts[0] !== acct ||
          acct._refGen !== entry.generation || st.state !== 'ok') return;
      var r = row.getBoundingClientRect();
      if (r.height && r.bottom > 0 && r.top < innerHeight) visible.push({row:row, st:st});
    });
    done.clear();
    if (!visible.length) return;
    var tmp = document.createElement('div'), numbers = [];
    _lastOvHtml = null;
    visible.forEach(function (v) {
      tmp.innerHTML = buildMini(v.st, stationIndexById(v.st.id) + 1);
      morphNodeInPlace(v.row, tmp.firstElementChild, {});
      v.row.querySelectorAll('[data-count]').forEach(function (el) { numbers.push(el); });
    });
    if (window.MirrorUpdates) MirrorUpdates.syncNumbers(page, false, numbers);
  }

  async function refreshAll(auto) {
    if (refreshing) return;
    if (modelsBatch.running) { if (!auto) tipMsg('正在拉取模型 · 稍等再刷新'); return; }
    if (reloginBatch.running) { if (!auto) tipMsg('正在重登恢复 · 稍等再刷新'); return; }
    /* v4.1.6: 允许刷新与签到并行，refreshStationAllAccounts 自动按账号粒度避让正在签到的账号 */
    if (keyBatch.running) { if (!auto) tipMsg('正在获取密钥 · 稍等再刷新'); return; }
    if (connBatch.running) { if (!auto) tipMsg('正在批量检测连通 · 稍等再刷新'); return; }
    refreshing = true;
    var navAtRequest = tabWorkId;
    taskKeepAliveAcquire('镜站 · 批量刷新运行中');
    var rCtl = makeBatchAbort();
    _refreshAbort = rCtl;
    clearTimeout(_ovProgHideT); _ovProgHideT = null;
    if (!ckBatch.running) ckBatch.per = {};
    var taskCounts = [];
    var targets = refreshTargets(taskCounts);
    if (!targets.length) {
      try {
        await sleepMs(320);
      } finally {
        refreshing = false;
        _refreshAbort = null;
        taskKeepAliveRelease();
        resetPtrIndicator();
      }
      await runAfterRefresh(rCtl);
      if (!auto) tipMsg('还没接上任何站 · 在详情页登录或填凭据即可');
      setTimeout(function () { try { kickAutoRelogin(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1287', e); } }, 0);
      return;
    }
    var pg0 = pageEls[0];
    if (pg0) pg0.classList.add('refreshing');
    var totAcctTasks = taskCounts.reduce(function (sum, count) { return sum + count; }, 0);
    ovRefreshProg = { active: !auto && activeTab === 'stations', done: 0, total: totAcctTasks,
      label: '正在同步 ' + totAcctTasks + ' 个账号…' };
    if (ovRefreshProg.active) {
      resetPtrIndicator();
      syncOvRefreshProg();
      if (window.YouthMotion && typeof window.YouthMotion.startDominoWave === 'function') {
        window.YouthMotion.startDominoWave();
      }
      await sleepMs(20);
    }
    // 保留上次已确认的状态，避免未启动的任务也出现 loading 或被停止操作误清。
    if (!auto && !rCtl.stopped && window.MuseBridge && typeof MuseBridge.clearDnsCache === 'function') {
      try { MuseBridge.clearDnsCache(); } catch (eDns2) { typeof diagSwallow === 'function' && diagSwallow('04:1312', eDns2); }
    }
    var _stepUiT = null, preview = new Map();
    var enteringTab = navAtRequest !== tabWorkId || tabWorkFrame || tabWorkTimer ||
      (window.MirrorSpringFold && MirrorSpringFold.pageActive());
    var width = auto || ckBatch.running || isMotionBusy() || enteringTab || document.hidden ? 5 : 8;
    try {
      var results = await refreshPool(targets, width, function (doneN, totN, stDone, acctDone) {
        if (!ovRefreshProg.active || rCtl.stopped) return;
        ovRefreshProg.done = doneN;
        ovRefreshProg.total = totN;
        ovRefreshProg.label = '已完成 ' + acctDisplayName(stDone, acctDone) + '（' + doneN + '/' + totN + '）';
        if (stDone && acctDone && activeTab === 'stations' && !current) {
          preview.set(stDone.id, {st:stDone, acct:acctDone, generation:acctDone._refGen});
          if (!auto && stDone.id && window.YouthMotion && typeof window.YouthMotion.pulseStationReturn === 'function') {
            window.YouthMotion.pulseStationReturn(stDone.id);
          }
        }
        if (!_stepUiT) _stepUiT = setTimeout(function () {
          _stepUiT = null;
          if (!rCtl.stopped && activeTab === 'stations' && current === 0) {
            try { previewRefreshRows(preview); }
            catch (err) { diagSwallow('04:previewRefreshRows', err); }
            syncOvRefreshProg();
          }
        }, 100);
      }, { abortCtl: rCtl, skipDroppedSession: true, taskCounts: taskCounts });
      if (_stepUiT) { clearTimeout(_stepUiT); _stepUiT = null; }
      if (ovRefreshProg.active && !rCtl.stopped) {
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
      finishSpendLedgerSave();
      finishRefreshSave();
      if (pg0) pg0.classList.remove('refreshing');
      resetPtrIndicator();
      refreshUiSync({ batchRefresh: true });
      flushQueuedShortcut();
    }
    if (rCtl.stopped) return;
    await runAfterRefresh(rCtl);
    setTimeout(function () { try { kickAutoRelogin(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1377', e); } }, 150);
    setTimeout(function () { syncAlreadyCheckinAfterRefresh(targets); }, 300);
    results = results || [];
    var ok = results.filter(function (r) { return r === 'ok'; }).length;
    var nl = results.filter(function (r) { return r === 'needlogin'; }).length;
    var skipped = results.filter(function (r) { return r === 'skip'; }).length;
    var fail = targets.length - ok - nl - skipped;
    if (auto) autoRef.lastAutoAt = Date.now();
    if (ok > 0) autoRef.lastOkAt = Date.now();
    if (auto || ok > 0) { saveAutoRef(); syncAutoRefRow(); }
    if (auto) return;
    var parts = ['已刷新 ' + ok + ' 家'];
    if (nl) parts.push(nl + ' 家待登录');
    if (fail) parts.push(fail + ' 家接口异常');
    if (skipped) parts.push('跳过 ' + skipped + ' 家');
    if (!nl && !fail && !skipped) parts.push('数据最新');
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
  var autoRef = { enabled: true, lastOkAt: 0, lastAutoAt: 0, anchorAt: 0 };
  (function loadAutoRef() {
    try {
      var raw = localStorage.getItem(AUTO_REF_LS);
      if (raw) {
        var o = JSON.parse(raw);
        if (o) {
          autoRef.enabled = o.enabled !== false;
          autoRef.lastOkAt = +o.lastOkAt || 0;
          autoRef.lastAutoAt = +o.lastAutoAt || 0;
          autoRef.anchorAt = +o.anchorAt || 0;
        }
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1435', e); }
  })();
  function saveAutoRef() {
    try { localStorage.setItem(AUTO_REF_LS, JSON.stringify(autoRef)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1438', e); }
  }
  function autoRefStateText() {
    if (!autoRef.enabled) return '已关闭';
    if (autoRef.lastAutoAt) return '上次 ' + fmtTime(autoRef.lastAutoAt);
    if (autoRef.lastOkAt) return '下次约 ' + fmtTime(autoRef.lastOkAt + AUTO_REF_MS);
    if (autoRef.anchorAt) return '下次约 ' + fmtTime(autoRef.anchorAt + AUTO_REF_MS);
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
    if (!autoRef.lastOkAt && !autoRef.anchorAt) {
      autoRef.anchorAt = Date.now();
      saveAutoRef();
      return false;
    }
    var lastT = Math.max(autoRef.lastOkAt || 0, autoRef.lastAutoAt || 0, autoRef.anchorAt || 0);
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
    if (autoRef.enabled && !autoRef.lastOkAt) autoRef.anchorAt = Date.now();
    saveAutoRef();
    syncAutoRefRow();
    if (autoRef.enabled) autoRefTick(); /* 重新打开且已超期，立刻补刷 */
  }
  /* ---------- 1 小时自动只读签到状态同步（静默后台化，替代手动点 Chrome 同步脚本） ---------- */
  var HOURLY_CK_SYNC_MS = 60 * 60 * 1000;
  var HOURLY_CK_SYNC_LS = 'relayHourlyCkSyncAt';
  var _hourlyCkSyncRunning = false;
  var _hourlyCkSyncLastAt = 0;
  try {
    var _hSyncRaw = Number(localStorage.getItem(HOURLY_CK_SYNC_LS));
    if (isFinite(_hSyncRaw) && _hSyncRaw > 0) _hourlyCkSyncLastAt = _hSyncRaw;
  } catch (eHsLoad) { typeof diagSwallow === 'function' && diagSwallow('04:hourlyCkLoad', eHsLoad); }

  function hourlyCkSyncDue(nowMs, lastAtMs, intervalMs) {
    var now = Number(nowMs) || 0;
    var last = Number(lastAtMs) || 0;
    var iv = Number(intervalMs) > 0 ? Number(intervalMs) : HOURLY_CK_SYNC_MS;
    if (!last) return true;
    return (now - last) >= iv;
  }

  function saveHourlyCkSyncAt(ts) {
    _hourlyCkSyncLastAt = Number(ts) || Date.now();
    try { localStorage.setItem(HOURLY_CK_SYNC_LS, String(_hourlyCkSyncLastAt)); } catch (eHsSave) { typeof diagSwallow === 'function' && diagSwallow('04:hourlyCkSave', eHsSave); }
  }

  async function runHourlyCheckinStatusSync(opts) {
    if (_hourlyCkSyncRunning) return { ok: false, skipped: 'running' };
    if (!(opts && opts.force) && document.hidden) return { ok: false, skipped: 'hidden' };
    if (typeof isAppLockedNow === 'function' && isAppLockedNow()) return { ok: false, skipped: 'locked' };
    if (typeof hasNativeBridge === 'function' && !hasNativeBridge()) return { ok: false, skipped: 'preview' };
    if (!(opts && opts.force) && autoRefBusy()) return { ok: false, skipped: 'busy' };
    _hourlyCkSyncRunning = true;
    saveHourlyCkSyncAt(Date.now());
    var syncedCount = 0;
    try {
      /* 1) 若本地网关运行中，顺手静默拉取并消费外部签到回执（如 Chrome / 外部脚本） */
      if (typeof gwRuntime !== 'undefined' && gwRuntime && gwRuntime.running && typeof refreshGwRuntimeStatusAsync === 'function') {
        try { await refreshGwRuntimeStatusAsync(false); } catch (eGwAck) { typeof diagSwallow === 'function' && diagSwallow('04:hourlyGwAck', eGwAck); }
      }
      if (document.hidden || (typeof isAppLockedNow === 'function' && isAppLockedNow())) {
        return { ok: true, synced: syncedCount, aborted: true };
      }
      /* 2) 对所有可签且今日尚未标绿的账号，执行严格只读的服务端签到状态同步（绝不发 POST、绝不重登） */
      var taskRows = (typeof buildBatchAcctRows === 'function' ? buildBatchAcctRows() : []).filter(function (r) {
        return r && !r.head && ckBatchEligible(r.st, r.acct) && !acctCheckinToday(r.st, r.acct);
      });
      if (taskRows.length && typeof runAcctTasksByStationPool === 'function') {
        var isAborted = function () {
          return document.hidden || !!(typeof isAppLockedNow === 'function' && isAppLockedNow()) || !!(typeof ckBatch !== 'undefined' && ckBatch && ckBatch.running);
        };
        await runAcctTasksByStationPool(taskRows, 4, async function (tr) {
          if (isAborted()) return;
          var stCur = byId(tr.st && tr.st.id);
          if (!stCur) return;
          var acctCur = (typeof acctById === 'function' ? acctById(stCur, tr.acct && tr.acct.id) : null) || tr.acct;
          if (!acctCur || acctCheckinToday(stCur, acctCur)) return;
          var vst = makeAcctRunner(stCur, acctCur);
          var hit = false;
          try {
            hit = await syncCheckinStatusReadOnlyOnRefresh(vst, { allowPagePeek: false, isAborted: isAborted });
          } catch (eHsOne) { typeof diagSwallow === 'function' && diagSwallow('04:hourlyCkOne', eHsOne); }
          var siteOffChanged = (vst.siteCkOffDay || '') !== (stCur.siteCkOffDay || '');
          if ((hit || siteOffChanged) && byId(stCur.id)) {
            commitAcctRunner(vst, { saveNow: true });
            if (hit) syncedCount++;
          }
        }, { kind: 'hourlyCkSync', baseLimit: 3 });
      }
      if (syncedCount > 0) {
        if (typeof saveStations === 'function') saveStations();
        if (typeof syncOverviewInPlace === 'function') syncOverviewInPlace(true);
        if (typeof syncToolsBodyInPlace === 'function') syncToolsBodyInPlace();
        if (current > 0 && stations[current - 1] && typeof syncDetailInPlace === 'function') syncDetailInPlace(stations[current - 1].id);
        if (typeof syncNativeMetaToAndroid === 'function') syncNativeMetaToAndroid(true);
      }
      return { ok: true, synced: syncedCount };
    } finally {
      _hourlyCkSyncRunning = false;
    }
  }

  function hourlyCkSyncTick() {
    if (document.hidden || _hourlyCkSyncRunning) return false;
    if (typeof isAppLockedNow === 'function' && isAppLockedNow()) return false;
    if (!hourlyCkSyncDue(Date.now(), _hourlyCkSyncLastAt, HOURLY_CK_SYNC_MS)) return false;
    if (autoRefBusy()) return false;
    runHourlyCheckinStatusSync();
    return true;
  }

  var unifiedPatrolId = null;
  var _patrolDeferT = null;
  function runUnifiedPatrol() {
    var bc = document.body && document.body.classList;
    if (bc && (bc.contains('scrolling') || bc.contains('tab-sliding') || bc.contains('detail-sliding'))) {
      if (!_patrolDeferT) _patrolDeferT = setTimeout(function () { _patrolDeferT = null; runUnifiedPatrol(); }, 1000);
      return;
    }
    autoRefTick();
    if (typeof autoCkTick === 'function') autoCkTick();
    hourlyCkSyncTick();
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
  window.__hourlyCkSync = { tick: hourlyCkSyncTick, run: runHourlyCheckinStatusSync, due: hourlyCkSyncDue, MS: HOURLY_CK_SYNC_MS }; /* 1小时自动签到状态同步钩子 */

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
  /* v4.1.16 离屏签到并发门控（与原生 WEB_ACT_POOL_SIZE=4 对齐）：
     纯 API 站继续走 8 路并发，需离屏 WebView 的页面任务在 JS 侧按 4 槽有序排队，
     避免 8+ 任务同时灌入原生队列在排队期撞 TTL 集体超时，也避免 syncAcctWebStorage 挤爆 webLs。 */
  var WEB_ACT_JS_MAX = 4;
  var WEB_ACT_QUEUE_WAIT_MAX_MS = 180000;
  var _webActActive = 0;
  var _webActWaiters = [];
  function _pumpWebActSlots() {
    while (_webActActive < WEB_ACT_JS_MAX && _webActWaiters.length) {
      var w = _webActWaiters.shift();
      if (!w || w.done) continue;
      if (w.clearWait) w.clearWait();
      if (w.isAborted && w.isAborted()) {
        w.done = true;
        w.resolve({ cancelled: true, preClick: true, notSubmitted: true, error: 'cancelled' });
        continue;
      }
      w.done = true;
      _webActActive++;
      w.run();
    }
  }
  function cancelQueuedWebActSlots() {
    var list = _webActWaiters.splice(0, _webActWaiters.length);
    for (var i = 0; i < list.length; i++) {
      var w = list[i];
      if (!w || w.done) continue;
      if (w.clearWait) w.clearWait();
      w.done = true;
      try { w.resolve({ cancelled: true, preClick: true, notSubmitted: true, error: 'cancelled' }); } catch (eCw) { typeof diagSwallow === 'function' && diagSwallow('04:cancelQueued', eCw); }
    }
  }
  function withWebActSlot(fn, slotOpts) {
    slotOpts = slotOpts || {};
    var isAborted = typeof slotOpts.isAborted === 'function' ? slotOpts.isAborted : null;
    var waitMs = (Number(slotOpts.waitTimeoutMs) > 0) ? Number(slotOpts.waitTimeoutMs) : WEB_ACT_QUEUE_WAIT_MAX_MS;
    if (isAborted && isAborted()) {
      return Promise.resolve({ cancelled: true, preClick: true, notSubmitted: true, error: 'cancelled' });
    }
    return new Promise(function (resolve, reject) {
      var entry = {
        done: false,
        waitTimer: null,
        isAborted: isAborted,
        resolve: resolve,
        clearWait: function () {
          if (entry.waitTimer) { clearTimeout(entry.waitTimer); entry.waitTimer = null; }
        },
        run: function () {
          /* 出队即清 180s 排队计时，内层 70s freezeAwareTimeout 出队后才启，绝不嵌套；
             统一 _rel 幂等释放，成功/失败/同步抛错均严格释放一次不死锁。 */
          entry.clearWait();
          var released = false;
          var _rel = function () {
            if (released) return;
            released = true;
            _webActActive = Math.max(0, _webActActive - 1);
            _pumpWebActSlots();
          };
          var p;
          try { p = Promise.resolve().then(fn); }
          catch (eSync) { _rel(); reject(eSync); return; }
          p.then(
            function (val) { _rel(); resolve(val); },
            function (err) { _rel(); reject(err); }
          );
        }
      };
      _webActWaiters.push(entry);
      _pumpWebActSlots();
      if (!entry.done) {
        entry.waitTimer = setTimeout(function () {
          entry.waitTimer = null;
          if (entry.done) return;
          entry.done = true;
          var idx = _webActWaiters.indexOf(entry);
          if (idx >= 0) _webActWaiters.splice(idx, 1);
          resolve({ timeout: true, queued: true, notSubmitted: true, preClick: true, error: 'queue_timeout' });
        }, waitMs);
      }
    });
  }
  function webActNativeRaw(url, btnHint, actOpts) {
    actOpts = actOpts || {};
    var timeoutMs = (Number(actOpts.timeoutMs) > 0) ? Number(actOpts.timeoutMs) : 70000;
    return new Promise(function (resolve) {
      if (!hasWebAct()) { resolve(null); return; }
      if (typeof actOpts.isAborted === 'function' && actOpts.isAborted()) {
        resolve({ cancelled: true, preClick: true, error: 'cancelled' });
        return;
      }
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
        if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') { try { MuseBridge.offscreenCancel(id); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1559', e); } }
        finish({ timeout: true });
      }, timeoutMs);
      try {
        if (btnHint && hasEx) {
          MuseBridge.webActEx(url, JSON.stringify(btnHint), id);
        } else {
          MuseBridge.webAct(url, id);
        }
      } catch (e) { finish({ error: String(e), preClick: true }); }
    });
  }
  function webActNative(url, btnHint, actOpts) {
    if (!hasWebAct()) return Promise.resolve(null);
    if (actOpts && actOpts._hasSlot) return webActNativeRaw(url, btnHint, actOpts);
    return withWebActSlot(function () {
      return webActNativeRaw(url, btnHint, actOpts);
    }, actOpts);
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
        if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') { try { MuseBridge.offscreenCancel(id); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1603', e); } }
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
    /* 进度续期：GitHub OAuth 链（登录页→授权→回调→落站核验）在拥堵
       网络下常超旧 40s 总预算，原生还在推进就被 JS 掐断报超时。
       任一阶段推进都续 75s 不活动预算，验证页弹出续 135s；
       armTimer 内有总上限防死等。 */
    if (typeof activeWebLoginExtendFn === 'function') {
      try { activeWebLoginExtendFn(String(stageText).indexOf('已弹出验证页') >= 0 ? 135000 : 75000); } catch (eExt) { typeof diagSwallow === 'function' && diagSwallow('04:1624', eExt); }
    }
    if (typeof reloginBatch !== 'undefined' && reloginBatch && reloginBatch.running && reloginBatch.currentKey) {
      if (reloginBatch.itemStage !== stageText) {
        reloginBatch.itemStage = String(stageText);
        reloginBatch.itemStageLive = true;
        if (typeof renderReloginList === 'function' && Date.now() - (reloginBatch._stageRenderAt || 0) > 800) { reloginBatch._stageRenderAt = Date.now(); renderReloginList(); }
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
      try { MuseBridge.webLoginSkip(target); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1641', e); }
    }
    if (target && loginCallbacks[target]) {
      var fn = loginCallbacks[target];
      delete loginCallbacks[target];
      try { fn({ stage: 'human', reason: 'skipped' }); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1646', e); }
    }
  }
  /* JS 串行门：原生 webLogin 只有一个离屏视图本就串行，旧版各调用
     方在入队时就起 40s 计时，排在后面的站还没轮到就超时（拥堵误判）。
     门内才起计时；排队等待不耗预算。webLoginPw 共用同一把门，
     避免密码重登与 OAuth 重登抢同一离屏视图/OAuth 活 Cookie。 */
  /* 熔断：自动入口排队总量上限 cap、排队等待总上限 waitMs，超限
     直接回 queue_full/queue_timeout 不无限堆积；排队项可按 tag
     取消（停止批量时摘除未轮到的，运行中项走 cancelNativeWebLogin）。
     manual（用户在场可见登录）绕上限但仍串行。 */
  function createWebLoginGate(opts) {
    opts = opts || {};
    var cap = opts.cap != null ? opts.cap : 16;
    var waitMs = opts.waitMs != null ? opts.waitMs : 360000;
    var queue = [];
    var running = false;
    function pump() {
      if (running) return;
      var item = queue.shift();
      if (!item) return;
      if (item.cancelled) { pump(); return; }
      running = true;
      if (item.waitTimer) { clearTimeout(item.waitTimer); item.waitTimer = null; }
      var done = function (v) { running = false; item.resolve(v); pump(); };
      var fail = function (e) { running = false; item.reject(e); pump(); };
      try {
        var r = item.fn();
        if (r && typeof r.then === 'function') r.then(done, fail);
        else done(r);
      } catch (e) { fail(e); }
    }
    return {
      run: function (fn, runOpts) {
        runOpts = runOpts || {};
        var waitingAuto = queue.filter(function (q) { return !q.manual && !q.cancelled; }).length;
        if (!runOpts.manual && waitingAuto >= cap) {
          return Promise.resolve(runOpts.onFull ? runOpts.onFull() : { stage: 'human', reason: 'queue_full' });
        }
        return new Promise(function (resolve, reject) {
          var item = { fn: fn, resolve: resolve, reject: reject, manual: !!runOpts.manual,
            tag: runOpts.tag || '', cancelled: false, waitTimer: null, runOpts: runOpts };
          if (!item.manual && waitMs > 0) {
            item.waitTimer = setTimeout(function () {
              var idx = queue.indexOf(item);
              if (idx < 0) return;
              queue.splice(idx, 1);
              item.cancelled = true;
              resolve(runOpts.onWaitTimeout ? runOpts.onWaitTimeout()
                : { stage: 'human', reason: 'queue_timeout' });
            }, waitMs);
          }
          if (item.manual) queue.unshift(item); else queue.push(item); /* 手动优先：不排后台重登后面 */
          pump();
        });
      },
      cancelQueued: function (tag) {
        var n = 0;
        for (var i = queue.length - 1; i >= 0; i--) {
          var q = queue[i];
          if (tag && q.tag !== tag) continue;
          queue.splice(i, 1);
          q.cancelled = true;
          if (q.waitTimer) clearTimeout(q.waitTimer);
          q.resolve(q.runOpts.onCancel ? q.runOpts.onCancel()
            : { stage: 'human', reason: 'skipped' });
          n++;
        }
        return n;
      },
      waitingCount: function () { return queue.length; }
    };
  }
  var _webLoginGate = createWebLoginGate({ cap: 16, waitMs: 360000 });
  var activeWebLoginManual = false;
  function withWebLoginGate(fn, opts) { return _webLoginGate.run(fn, opts); }
  function cancelQueuedWebLogins(tag) { return _webLoginGate.cancelQueued(tag || ''); }
  function preemptAutoWebLogin() {
    var cbId = activeWebLoginCb;
    if (!cbId || activeWebLoginManual) return false;
    try {
      if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') {
        MuseBridge.offscreenCancel(cbId);
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:preemptAutoWebLogin', e); }
    var cb = loginCallbacks[cbId];
    if (typeof cb === 'function') {
      cb({ stage: 'human', reason: 'preempted_by_manual' });
      return true;
    }
    return false;
  }
  function webLoginNative(url, oauthPref, acctKey, opts) {
    opts = opts || {};
    return withWebLoginGate(function () { return webLoginNativeInner(url, oauthPref, acctKey, opts); },
      { tag: acctKey || '', manual: !!opts.manual });
  }
  function webLoginNativeInner(url, oauthPref, acctKey, opts) {
    var capMs = (opts && opts.budgetMs > 0) ? opts.budgetMs : 240000; /* 后台重登限时，手动才给长预算 */
    return new Promise(function (resolve) {
      if (!hasWebLogin()) { resolve(null); return; }
      var id = 'wl' + (++loginSeq);
      activeWebLoginCb = id;
      activeWebLoginManual = !!(opts && opts.manual);
      var done = false;
      var wlT = null;
      var wlStartAt = Date.now();
      var armTimer = function (ms) {
        if (wlT) { wlT.cancel(); wlT = null; }
        /* 总上限 240s 硬顶：进度续期也不得越过，到顶立即超时收口 */
        var remainCap = capMs - (Date.now() - wlStartAt);
        if (remainCap <= 0) {
          if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') { try { MuseBridge.offscreenCancel(id); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1659', e); } }
          finish({ stage: 'human', reason: 'timeout', detail: '页面响应慢/拥堵' });
          return;
        }
        wlT = freezeAwareTimeout(function () {
          if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') { try { MuseBridge.offscreenCancel(id); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1659', e); } }
          finish({ stage: 'human', reason: 'timeout', detail: '页面响应慢/拥堵' });
        }, Math.min(ms, remainCap));
      };
      var finish = function (r) {
        if (done) return;
        done = true;
        if (wlT) { wlT.cancel(); wlT = null; }
        if (activeWebLoginCb === id) { activeWebLoginCb = null; activeWebLoginManual = false; activeWebLoginExtendFn = null; }
        delete loginCallbacks[id];
        resolve(r || {});
      };
      activeWebLoginExtendFn = armTimer;
      loginCallbacks[id] = finish;
      armTimer(Math.min(90000, capMs));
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
        if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') { try { MuseBridge.offscreenCancel(id); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1713', e); } }
        finish(null);
      }, 30000);
      try { MuseBridge.webLs(url, op, pairs ? JSON.stringify(pairs) : '', id); }
      catch (e) { finish(null); }
    });
  }
  function webCaptureNative(url) { return webLsNative(url, 'capture', null); }
  var _lsWriteTailByOrigin = {};
  async function webWriteLsNative(url, pairs) {
    var orgKey = originOf(url) || String(url || '');
    var prevTail = _lsWriteTailByOrigin[orgKey] || Promise.resolve();
    var runWrite = async function () {
      var r = await webLsNative(url, 'write', pairs);
      return !!(r && r.ok);
    };
    /* 调用方 Promise.race 超时后旧写仍在队列中，后写排队其后，
       迟到旧写绝不覆盖新账号状态。 */
    var pWrite = prevTail.then(runWrite, runWrite);
    var tailWrite = pWrite.then(function () {}, function () {});
    _lsWriteTailByOrigin[orgKey] = tailWrite;
    tailWrite.then(function () { if (_lsWriteTailByOrigin[orgKey] === tailWrite) delete _lsWriteTailByOrigin[orgKey]; });
    return pWrite;
  }
  /* v2.5.4：存密码重登桥（webLoginPw）——与 webLogin 共用结果
     通道；页面侧只传 vault 键名，密码由原生侧自己从 Keystore
     加密库读出填表，永不回页面 JS */
  function hasWebLoginPw() {
    return !!(window.MuseBridge && typeof MuseBridge.webLoginPw === 'function');
  }
  function webLoginPwNative(url, vaultKey, acctKey, opts) {
    opts = opts || {};
    return withWebLoginGate(function () { return webLoginPwNativeInner(url, vaultKey, opts); },
      { tag: acctKey || '', manual: !!opts.manual });
  }
  function webLoginPwNativeInner(url, vaultKey, opts) {
    var capMsPw = (opts && opts.budgetMs > 0) ? opts.budgetMs : 240000;
    return new Promise(function (resolve) {
      if (!hasWebLoginPw()) { resolve(null); return; }
      var id = 'wl' + (++loginSeq);
      activeWebLoginCb = id;
      activeWebLoginManual = !!(opts && opts.manual);
      var done = false;
      var pwT = null;
      var finish = function (r) {
        if (done) return;
        done = true;
        if (pwT) { pwT.cancel(); pwT = null; }
        if (activeWebLoginCb === id) { activeWebLoginCb = null; activeWebLoginManual = false; activeWebLoginExtendFn = null; }
        delete loginCallbacks[id];
        resolve(r || {});
      };
      loginCallbacks[id] = finish;
      var pwStartAt = Date.now();
      var armPwTimer = function (ms) {
        if (pwT) { pwT.cancel(); pwT = null; }
        var remainCapPw = capMsPw - (Date.now() - pwStartAt);
        if (remainCapPw <= 0) {
          if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') { try { MuseBridge.offscreenCancel(id); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1748', e); } }
          finish({ stage: 'human', reason: 'timeout', detail: '页面响应慢/拥堵' });
          return;
        }
        pwT = freezeAwareTimeout(function () {
          if (window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') { try { MuseBridge.offscreenCancel(id); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:1748', e); } }
          finish({ stage: 'human', reason: 'timeout', detail: '页面响应慢/拥堵' });
        }, Math.min(ms, remainCapPw));
      };
      activeWebLoginExtendFn = armPwTimer;
      armPwTimer(Math.min(90000, capMsPw));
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
  async function probeSub2Checkin(st, cred, opts) {
    if (checkinToday(st)) return;
    if (st.ckAbsentDay === todayStr()) return;
    var styles = st.checkinStyle === 'b' ? ['b','a'] : ['a','b'];
    var sawUnknown = false;
    for (var i = 0; i < styles.length; i++) {
      if (ckIsAbortedNow(opts)) return;
      var sres = styles[i] === 'a'
        ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred);
      if (ckIsAbortedNow(opts)) return;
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
  function sub2CkOriginOf(st) {
    return originOf((st && (st.apiHost || st.siteUrl)) || '') || siteOrigin(st) || '';
  }
  function sub2CkHeaders(cred, stOrOrigin) {
    var h = {};
    if (cred && cred.webToken) h['Authorization'] = 'Bearer ' + cred.webToken;
    var org = typeof stOrOrigin === 'string' ? stOrOrigin : (stOrOrigin ? sub2CkOriginOf(stOrOrigin) : '');
    if (org) {
      h['Origin'] = org;
      h['Referer'] = org + '/';
    }
    return h;
  }
  function getFreshCredForCk(st) {
    try {
      if (typeof Store !== 'undefined' && Store && typeof Store.getFresh === 'function' && typeof credKeyOf === 'function') {
        var rawF = Store.getFresh(credKeyOf(st));
        if (rawF) return JSON.parse(rawF);
      }
    } catch (eFc) { typeof diagSwallow === 'function' && diagSwallow('04:getFreshCredForCk', eFc); }
    return (typeof getCred === 'function' ? getCred(st) : null) || {};
  }
  async function sub2RefreshCredForCk(st, cred, on401) {
    if (!st || (typeof sub2NoRefreshSkip === 'function' && sub2NoRefreshSkip(st))) return false;
    var cur = getFreshCredForCk(st);
    if (cred && cur && cur.webToken && cur.webToken !== cred.webToken) {
      cred.webToken = cur.webToken;
      if (cur.webRefresh) cred.webRefresh = cur.webRefresh;
      if (!on401) return true;
    }
    if (!cur.webRefresh && !cur.webRefreshPending) {
      if (cred && cur.webToken && cur.webToken !== cred.webToken) { cred.webToken = cur.webToken; return true; }
      return false;
    }
    if (typeof trySub2TokenRefreshLocked !== 'function') return false;
    var rStat = 'skip';
    try { rStat = await trySub2TokenRefreshLocked(st); } catch (eSR) { typeof diagSwallow === 'function' && diagSwallow('04:sub2RefreshCredForCk', eSR); }
    if (rStat === 'ok') {
      var fresh = getFreshCredForCk(st);
      if (cred && fresh) {
        if (fresh.webToken) cred.webToken = fresh.webToken;
        if (fresh.webRefresh) cred.webRefresh = fresh.webRefresh;
      }
      return !!(fresh && fresh.webToken);
    }
    return false;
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
    // P1-6: 解除 ambiguous 守卫只认强今日未签证据（todayFalse 或 跨日+bareFalse），弱字段/不可达不解锁
    var strongUnchecked = !!(evidenced && !claimed && canCheckIn !== false &&
      (todayFalse || (dateMismatch && bareFalse)));
    return { evidenced: evidenced, claimed: claimed, unchecked: unchecked, strongUnchecked: strongUnchecked,
             canCheckIn: canCheckIn, enabled: enabled === null ? true : enabled };
  }
  /* NewAPI 今日已签：stats.checked_in_today 布尔优先，data 层同名字段
     只在 stats 缺位时作数——两层 OR 会让历史/陈旧字段覆盖今日 false */
  function ckTodayClaimedFromData(data, st) {
    if (!data || typeof data !== 'object') return null;
    /* 已签字段组放宽（2026-12-26）：变体形状认不出会守卫 hold 全天 */
    // 先跨层查今日证据。历史布尔值不能压过今天，冷却也不代表已领。
    var scopes = [data.stats, data, data.checkin, data.result];
    var keys = ['checked_in_today', 'claimed_today', 'checkedInToday', 'signed_today', 'today_signed', 'today_checked', 'checkin_today'];
    for (var i = 0; i < scopes.length; i++) {
      var o = scopes[i];
      if (!o || typeof o !== 'object') continue;
      for (var j = 0; j < keys.length; j++) {
        if (typeof o[keys[j]] === 'boolean') return o[keys[j]];
      }
    }
    var refDay = (st && typeof stationTodayStr === 'function')
      ? stationTodayStr(st, st._acctRef)
      : todayStr();
    var evidence = parseCkStatusData({stats:data, checkin:data.result}, refDay);
    return evidence.claimed ? true : (evidence.unchecked ? false : null);
  }
  function ckHasExplicitNotChecked(j) {
    if (!j || typeof j !== 'object') return false;
    var keys = ['checked_in', 'claimed_today', 'checked_in_today', 'signed_today', 'today_signed', 'has_checked_in', 'claimed'];
    var scopes = [j, j.data, j.stats, j.data && j.data.stats, j.data && j.data.checkin];
    for (var si = 0; si < scopes.length; si++) {
      var o = scopes[si];
      if (!o || typeof o !== 'object') continue;
      for (var ki = 0; ki < keys.length; ki++) {
        if (o[keys[ki]] === false) return true;
      }
    }
    return false;
  }
  window.ckHasExplicitNotChecked = ckHasExplicitNotChecked;

  function ckConflictUnknown(res) {
    if (!res || res.status !== 409) return false;
    var j = parseJsonSafe(res.text || '');
    if (ckHasExplicitNotChecked(j)) return true;
    var msg = j ? [j.message, j.msg, j.detail, j.error && (typeof j.error === 'string' ? j.error : j.error.message), j.code].filter(Boolean).join(' ') : res.text;
    return !ckClaimedText(msg);
  }
  /* 提交守卫：force 是用户明确要求重查重签——状态复核在各家族流里
     先于守卫执行，走到守卫处仍未签时放行并清旧守卫；非 force 照旧拦 */
  // P1-2: 签到各家族统一 403 鉴权语义判定（仅 401 或明确鉴权失效语义判 expired，非鉴权 403 保留令牌）
  function ckIsAuthDead(res) {
    if (!res || wafShielded(res)) return false;
    if (res.status === 401) return true;
    return res.status === 403 && typeof isAuthDead403 === 'function' && isAuthDead403(res);
  }
  function ckIsNonAuth403(res) {
    if (!res || wafShielded(res)) return false;
    return res.status === 403 && !(typeof isAuthDead403 === 'function' && isAuthDead403(res));
  }
  // P1-7: 仅连接未建立或非 sub2 结构化 JSON 路由不存在 404 信封才判明确未受理（绝不靠正文关键词误判）
  function ckIsExplicitlyUnaccepted(st, res) {
    if (!res) return false;
    if (res.status === 0) {
      var eStr = String(res.error || res.text || '');
      return /ENOTFOUND|ECONNREFUSED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|failed to lookup|dns/i.test(eStr)
        && !/timeout|timed out|abort|reset|eof/i.test(eStr);
    }
    if (res.status === 404 && stationFamily(st) !== 'sub2') {
      if (wafShielded(res)) return false;
      var j = parseJsonSafe(res.text || '');
      if (!j || typeof j !== 'object' || Array.isArray(j)) return false;
      if (j.success === true || j.code === 0) return false;
      if (j.data != null && typeof j.data === 'object' && Object.keys(j.data).length > 0) return false;
      var errObj = (j.error && typeof j.error === 'object') ? j.error : null;
      var detailObj = (j.detail && typeof j.detail === 'object') ? j.detail : null;
      var errStr = typeof j.error === 'string' ? j.error.toLowerCase() : '';
      var errCode = String((errObj && (errObj.code || errObj.type))
        || (detailObj && (detailObj.code || detailObj.type))
        || j.code || j.statusCode || j.status_code || j.status || '').toLowerCase();
      var structuredNotFound = errCode === '404' || errCode === 'not_found' || errCode === 'route_not_found'
        || errCode === 'endpoint_not_found' || errStr === 'not_found' || errStr === 'route_not_found'
        || (j.success === false && Number(j.status || j.status_code || j.statusCode || j.code) === 404);
      return structuredNotFound;
    }
    return false;
  }
  // P1-8: 统一截止/取消检查，覆盖 sub2 / 页面 / 重登 / verifyQueue 全部路径，放弃后绝不发迟到 POST
  function ckIsAbortedNow(opts) {
    if (!opts) return false;
    if ((opts.abortCtl && opts.abortCtl.stopped) || (typeof opts.isStopped === 'function' && opts.isStopped())) return true;
    if (typeof opts.isAborted === 'function' && opts.isAborted()) return true;
    if (opts.deadlineAt && Date.now() >= Number(opts.deadlineAt)) return true;
    return false;
  }
  function ckGuardBlocks(st, opts) {
    if (typeof ckSubmittedUnconfirmed !== 'function' || !ckSubmittedUnconfirmed(st)) return false;
    if (opts && opts.force) { if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st); return false; }
    return true;
  }
  /* 批量自动重试只许瞬时网络类失败：访问/重登/页面型重复执行会
     重复访问与重登，未确认/已提交更不许自动重提 */
  function ckBatchRetryable(r, st) {
    if (!r || r.kind === 'site_disabled' || r.kind !== 'fail') return false;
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
    var baseA = sub2CkOriginOf(st);
    var res = await stationFetcher(st)(baseA + path,
      { headers: sub2CkHeaders(cred, baseA), timeoutMs: 6500 });
    if (res.status === 404) return { absent: true };
    if (wafShielded(res)) return { error: 'GET ' + path + ' · 人机盾拦截' };
    if (ckIsAuthDead(res)) return { needLogin: true, info: ckHttpInfo('GET ' + path, res) };
    if (ckIsNonAuth403(res)) return { error: ckHttpInfo('GET ' + path, res) + '（非鉴权403）' };
    if (!res.ok) return { error: ckHttpInfo('GET ' + path, res) };
    var jA = parseJsonSafe(res.text);
    if (!jA || jA.success === false || (typeof jA.code === 'number' && jA.code !== 0)) return { error: 'GET ' + path + ' · 返回异常' };
    var d = unwrapData(jA);
    if (!d || typeof d !== 'object') return { error: 'GET ' + path + ' · 返回异常' };
    var p = parseCkStatusData(d, stationTodayStr(st));
    if (!p.evidenced) return { unknown: true };
    return { enabled: p.enabled, claimed: p.claimed, unchecked: p.unchecked, strongUnchecked: p.strongUnchecked, canCheckIn: p.canCheckIn, amount: numOrNull(d.amount) };
  }
  async function sub2CkClaimA(st, cred, opts) {
    var path = '/api/v1/user/checkin';
    if (ckIsAbortedNow(opts)) return { aborted: true };
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    var baseAC = sub2CkOriginOf(st);
    var res = await stationFetcher(st)(baseAC + path,
      { method: 'POST', headers: sub2CkHeaders(cred, baseAC) });
    if (ckConflictUnknown(res)) return {ambiguous:true, status:409, text:res.text, error:'签到提交冲突，等待状态核验'};
    var rCkS1 = (window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
      ? window.MirrorRustCore.parseCheckinResponse('sub2', res.status || 0, res.text || '') : null;
    if (rCkS1 && rCkS1.kind === 'waf') return { error: 'POST ' + path + ' · 人机盾拦截' };
    if (rCkS1 && rCkS1.kind === 'expired') {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { needLogin: true, info: ckHttpInfo('POST ' + path, res) };
    }
    if (rCkS1 && rCkS1.kind === 'site_disabled') {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, rCkS1.message || '站方已关闭签到');
      return { siteDisabled: true, msg: rCkS1.message || '' };
    }
    var jA = parseJsonSafe(res.text);
    var msgA = (jA && (jA.message || jA.msg || jA.detail || (jA.error && (typeof jA.error === 'string' ? jA.error : jA.error.message)))) || '';
    if (ckHasExplicitNotChecked(jA) || (rCkS1 && rCkS1.kind === 'unconfirmed')) {
      return { ambiguous: true, status: res.status, text: res.text, rawJson: jA, error: (rCkS1 && rCkS1.message) || msgA || '签到状态待核验' };
    }
    if (rCkS1 && rCkS1.kind === 'already') return { already: true };
    if (rCkS1 && rCkS1.kind === 'done') {
      return { ok: true, amount: rCkS1.amount != null ? Number(rCkS1.amount) : null };
    }
    if (ckClaimedText(msgA || (!jA ? res.text : ''))) return { already: true };
    if (res.status === 409) {
      return { ambiguous: true, status: 409, text: res.text, rawJson: jA, error: msgA || '签到提交冲突，等待状态核验' };
    }
    if (ckIsAuthDead(res)) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { needLogin: true, info: ckHttpInfo('POST ' + path, res) };
    }
    if (ckIsNonAuth403(res)) {
      return { ambiguous: true, status: res.status, text: res.text, rawJson: jA, error: ckHttpInfo('POST ' + path, res) + '（非鉴权403）' };
    }
    if (msgA && typeof isExplicitSiteDisabledMsg === 'function' && isExplicitSiteDisabledMsg(msgA)) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, msgA);
      return { siteDisabled: true, msg: msgA };
    }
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
    var baseB = sub2CkOriginOf(st);
    var res = await stationFetcher(st)(baseB + path, { headers: sub2CkHeaders(cred, baseB), timeoutMs: 6500 });
    if (res.status === 404) return { absent: true };
    if (wafShielded(res)) return { error: 'GET ' + path + ' · 人机盾拦截' };
    if (ckIsAuthDead(res)) return { needLogin: true, info: ckHttpInfo('GET ' + path, res) };
    if (ckIsNonAuth403(res)) return { error: ckHttpInfo('GET ' + path, res) + '（非鉴权403）' };
    if (!res.ok) return { error: ckHttpInfo('GET ' + path, res) };
    var j = parseJsonSafe(res.text);
    if (!j || j.success === false || (typeof j.code === 'number' && j.code !== 0)) return { error: 'GET ' + path + ' · 返回异常' };
    var d = (j && j.data && typeof j.data === 'object') ? j.data : null;
    if (!d) return { error: 'GET ' + path + ' · 返回异常' };
    var p = parseCkStatusData(d, stationTodayStr(st));
    if (!p.evidenced) return { unknown: true };
    return { enabled: p.enabled, claimed: p.claimed, unchecked: p.unchecked, strongUnchecked: p.strongUnchecked, canCheckIn: p.canCheckIn, amount: numOrNull(d.amount) };
  }
  /* F3（Q6）：「已签」正文识别——B 式领取对齐 A 式：A 式除 409
     外还认正文 CLAIMED；B 式此前只认 409，站方用 200 业务码＋
     文案（already/已签到类）表达已领时会误报失败。命中已签语义
     的正文一律判 already（误报方向是失败提示、非重复入账，但
     识别强度应与 A 式一致） */
  /* ckClaimedText: strict shared version in 01 (negation-safe) */
  async function sub2CkClaimB(st, cred, opts) {
    var path = '/api/checkin';
    if (ckIsAbortedNow(opts)) return { aborted: true };
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    var baseBC = sub2CkOriginOf(st);
    var res = await stationFetcher(st)(baseBC + path,
      { method: 'POST', headers: sub2CkHeaders(cred, baseBC) });
    if (ckConflictUnknown(res)) return {ambiguous:true, status:409, text:res.text, error:'签到提交冲突，等待状态核验'};
    var rCkS2 = (window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
      ? window.MirrorRustCore.parseCheckinResponse('sub2', res.status || 0, res.text || '') : null;
    if (rCkS2 && rCkS2.kind === 'waf') return { error: 'POST ' + path + ' · 人机盾拦截' };
    if (rCkS2 && rCkS2.kind === 'expired') {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { needLogin: true, info: ckHttpInfo('POST ' + path, res) };
    }
    if (rCkS2 && rCkS2.kind === 'site_disabled') {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, rCkS2.message || '站方已关闭签到');
      return { siteDisabled: true, msg: rCkS2.message || '' };
    }
    var j = parseJsonSafe(res.text);
    var msgB = (j && (j.message || j.msg || j.detail || (j.error && (typeof j.error === 'string' ? j.error : j.error.message)))) || '';
    if (ckHasExplicitNotChecked(j) || (rCkS2 && rCkS2.kind === 'unconfirmed')) {
      return { ambiguous: true, status: res.status, text: res.text, rawJson: j, error: (rCkS2 && rCkS2.message) || msgB || '签到状态待核验' };
    }
    if (rCkS2 && rCkS2.kind === 'already') return { already: true };
    if (rCkS2 && rCkS2.kind === 'done') {
      return { ok: true, amount: rCkS2.amount != null ? Number(rCkS2.amount) : null };
    }
    if (msgB && typeof isExplicitSiteDisabledMsg === 'function' && isExplicitSiteDisabledMsg(msgB)) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, msgB);
      return { siteDisabled: true, msg: msgB };
    }
    if (res.ok && j && j.code === 0) {
      var d = (j.data && typeof j.data === 'object') ? j.data : {};
      return { ok: true, amount: numOrNull(d.amount != null ? d.amount
        : (d.bonus != null ? d.bonus : d.reward)) };
    }
    if (ckClaimedText(msgB || (!j ? res.text : ''))) return { already: true };
    if (res.status === 409) {
      return { ambiguous: true, status: 409, text: res.text, rawJson: j, error: msgB || '签到提交冲突，等待状态核验' };
    }
    if (ckIsAuthDead(res)) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { needLogin: true, info: ckHttpInfo('POST ' + path, res) };
    }
    if (ckIsNonAuth403(res)) {
      return { ambiguous: true, status: res.status, text: res.text, rawJson: j, error: ckHttpInfo('POST ' + path, res) + '（非鉴权403）' };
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
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:2131', e); }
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
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:2174', e); }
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
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:2201', e); }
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
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:2233', e); }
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
    if (hasAnyAuth(st, cred)) {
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
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:2265', e); }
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
    /* 核验终局截止（P0-3）：整段核验封顶（默认 20s，opts.maxMs/
       deadlineAt 可收紧），单次全量刷新竞速 8s——刷新挂住不再让
       「签到核验中」无限等满；竞速落败的刷新在后台自行收尾（只读）。
       before 为空时 delta 恒不可判，只刷一轮取余额/登录态。 */
    var verifyDeadline = Date.now() + ((Number(opts.maxMs) > 0) ? Number(opts.maxMs) : 20000);
    if (Number(opts.deadlineAt) > 0) verifyDeadline = Math.min(verifyDeadline, Number(opts.deadlineAt));
    if (before == null && waits.length > 1) waits = waits.slice(0, 1);
    var refreshBounded = async function () {
      var remain = verifyDeadline - Date.now();
      if (remain <= 0) return 'timeout';
      var timer = null;
      try {
        return await Promise.race([
          refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true }),
          new Promise(function (res) { timer = setTimeout(function () { res('timeout'); }, Math.min(8000, remain)); })
        ]);
      } finally { if (timer) clearTimeout(timer); }
    };
    for (var i = 0; i < waits.length; i++) {
      if (Date.now() >= verifyDeadline) { lastRr = 'timeout'; break; }
      await sleepMs(Math.min(waits[i], Math.max(0, verifyDeadline - Date.now())));
      if (Date.now() >= verifyDeadline) { lastRr = 'timeout'; break; }
      lastRr = await refreshBounded();
      lastAfter = readLiveBal(st);
      lastDelta = (before != null && lastAfter != null) ? (lastAfter - before) : null;
      if (deltaOk(lastDelta)) {
        if (opts.confirm && !confirmedOnce) {
          confirmedOnce = true;
          await sleepMs(Math.min(350, Math.max(0, verifyDeadline - Date.now())));
          var rr2 = await refreshBounded();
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
    /* 接口明确回执直接记账落戳，跳过余额复核轮询（P0-3）：有金额
       按金额记账，无金额按已确认落戳——旧版无金额也要跑满 3 次
       全量刷新才判 done，正是 casa/chat/星驰卡「核验中」主因。 */
    if (opts.explicit === true) {
      if (amt0 && amt0 > 0) {
        recordCkIncome(st, amt0, src);
        markCheckinDone(st); saveStations();
        return { kind: 'done', btnText: opts.btnText || '', amtSrc: 'api', text: '签到成功 ' + fmtMoneyDelta(st, amt0) + '（余额稍后同步）' };
      }
      markCheckinDone(st); saveStations();
      return { kind: 'done', btnText: opts.btnText || '', amtSrc: 'confirmed', text: '签到已确认（回执已核，余额稍后更新）' };
    }
    var v = await verifyBalanceCredited(st, before, { wait1: 150, wait2: 650, wait3: 1200, deadlineAt: opts.deadlineAt, expectedAmt: (amt0 && amt0 > 0) ? amt0 : null });
    if (opts.needLoginCheck !== false && v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
    if (v.credited) {
      recordCkIncome(st, v.delta, src);
      markCheckinDone(st); saveStations();
      return { kind: 'done', btnText: opts.btnText || '', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, v.delta) };
    }
    if (typeof ckBatch !== 'undefined' && ckBatch.stop) return { kind: 'skip', text: '已停止' };
    var amt = amt0;
    if (amt && amt > 0) {
      recordCkIncome(st, amt, src);
      markCheckinDone(st); saveStations();
      return { kind: 'done', btnText: opts.btnText || '', amtSrc: 'api', text: '签到成功 ' + fmtMoneyDelta(st, amt) + '（余额稍后同步）' };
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
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:2388', e); }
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
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:2408', e); }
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
  async function peekCheckinPageStatus(st, opts) {
    try {
      if (!st || !hasWebAct() || ckIsAbortedNow(opts)) return '';
      var pUrl = st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st);
      pUrl = sameOriginUrlResolve(st, pUrl);
      if (!pUrl) return '';
      var hint = Object.assign({}, (typeof spHintForStation === 'function' && st.pluginId
        ? spHintForStation(st) : buildCkHint(st)) || {}, { dry: true });
      var pres = await withWebActSlot(function () {
        return withOriginWebLock(siteOrigin(st), async function () {
          await prepareAccountWebRequest(st);
          return await webActNative(pUrl, hint, {
            _hasSlot: true,
            timeoutMs: 12000,
            isAborted: function () { return ckIsAbortedNow(opts); }
          });
        });
      }, { isAborted: function () { return ckIsAbortedNow(opts); } });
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
    cred = Object.assign({}, cred || {}, typeof getFreshCredForCk === 'function' ? getFreshCredForCk(st) : {});
    if (cred && !cred.webToken && typeof sub2RefreshCredForCk === 'function') {
      try { await sub2RefreshCredForCk(st, cred, false); } catch (eSubNoTok) { typeof diagSwallow === 'function' && diagSwallow('04:ckSub2:pre', eSubNoTok); }
    } else if (cred && cred.webToken && typeof ensureSub2FreshToken === 'function') {
      try { await ensureSub2FreshToken(st, cred, 180); } catch (eSubCkPre) { typeof diagSwallow === 'function' && diagSwallow('04:2456', eSubCkPre); }
    }
    var styles = st.checkinStyle
      ? [st.checkinStyle, st.checkinStyle === 'a' ? 'b' : 'a'] : ['a', 'b'];
    var lastInfo = null, lastExpInfo = '', variantRetried = false, preStatus = {}, sub2RefTried = false;
    for (var i = 0; i < styles.length; i++) {
      var style = styles[i];
      var sres = preStatus[style] || (style === 'a' ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred));
      if (sres && sres.needLogin && !sub2RefTried && typeof sub2RefreshCredForCk === 'function') {
        sub2RefTried = true;
        if (await sub2RefreshCredForCk(st, cred, true)) {
          sres = style === 'a' ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred);
        }
      }
      if (sres.absent) continue;
      if (sres.needLogin) {
        if (!lastExpInfo) lastExpInfo = sres.info || ('GET sub2-' + style + ' 401');
        continue;
      }
      if (sres.error) { lastInfo = sres.error; continue; }
      if (st.checkinStyle !== style) { st.checkinStyle = style; saveStations(); }
      if (!sres.unknown && sres.enabled === false) {
        if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, '签到状态接口返回 enabled=false');
        saveStations();
        if (typeof isUserManualCheckinPage === 'function' && isUserManualCheckinPage(st)) break;
        return ckSiteDisabledResult('签到状态接口返回未开启');
      }
      if (!sres.unknown && sres.enabled === true && typeof clearSiteCheckinDisabledBySite === 'function') {
        clearSiteCheckinDisabledBySite(st);
      }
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
      if (sres && sres.strongUnchecked && typeof ckClearSubmitGuard === 'function') {
        ckClearSubmitGuard(st);
      }
      if (ckGuardBlocks(st, opts)) {
        return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '已提交待确认·先核验状态，未证实未签不重提' };
      }
      if (ckIsAbortedNow(opts)) {
        return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
      }
      var cres = style === 'a' ? await sub2CkClaimA(st, cred, opts) : await sub2CkClaimB(st, cred, opts);
      if (cres && cres.needLogin && !sub2RefTried && !ckIsAbortedNow(opts) && typeof sub2RefreshCredForCk === 'function') {
        sub2RefTried = true;
        if (await sub2RefreshCredForCk(st, cred, true)) {
          cres = style === 'a' ? await sub2CkClaimA(st, cred, opts) : await sub2CkClaimB(st, cred, opts);
        }
      }
      if (cres && cres.aborted) return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
      if (cres.needLogin) return { kind: 'expired', text: '登录已失效', info: cres.info || '', action: 'login' };
      if (cres.siteDisabled) {
        saveStations();
        return ckSiteDisabledResult(cres.msg || '');
      }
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
        if (!variantRetried && i + 1 < styles.length && thisRes && thisRes.strongUnchecked && otherRes && otherRes.strongUnchecked) {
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
    if (lastExpInfo && !lastInfo) {
      var prExp = await ckPageAct(st, await ckPageUrlResolved(st), before, opts);
      if (prExp && (prExp.kind === 'done' || prExp.kind === 'already' || prExp.kind === 'unconfirmed' || prExp.kind === 'verify')) return prExp;
      return { kind: 'expired', text: '登录已失效', info: lastExpInfo, action: 'login' };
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
    var _preM = String(effCkOpts.method || 'GET').toUpperCase();
    if ((_preM !== 'GET' && _preM !== 'HEAD') || effCkOpts.noResend) {
      if (effCkOpts.isAborted && typeof effCkOpts.isAborted === 'function' && effCkOpts.isAborted()) {
        return { ok: false, status: 0, text: '', error: 'aborted_before_post', aborted: true };
      }
      if (effCkOpts.deadlineAt && Date.now() >= effCkOpts.deadlineAt) {
        return { ok: false, status: 0, text: '', error: 'deadline_exceeded', aborted: true };
      }
    }
    var r = await baseFetcher(url, effCkOpts);
    var wafOr503 = r && (wafShielded(r) || (r.status === 503 && !parseJsonSafe(r.text || '')));
    var _m = String(effCkOpts.method || 'GET').toUpperCase();
    if (effCkOpts.noResend) return r; /* 领取型 GET 同样不许重发 */
    if (_m !== 'GET' && _m !== 'HEAD' && !effCkOpts.allowResend) return r;
    if (wafOr503 && hasWebFetch()) {
      var reqOpts = Object.assign({}, effCkOpts || {}, { acctKey: acctKeyOf(st) });
      var orgW = siteOrigin(st) || originOf(url);
      var wres;
      if (hasSameOriginPeer(st)) {
        wres = await withOriginWebLock(orgW, async function () {
          await prepareAccountWebRequest(st);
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
    var gateFork = await ckGuardGate(st, opts);
    if (gateFork) return gateFork;
    for (var fi = 0; fi < forkPaths.length; fi++) {
      if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
      var fp = forkPaths[fi];
      if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
      var pf = await ckApiFetch(st, auth.fetcher, base + fp, { method: 'POST', headers: auth.headers, timeoutMs: 9000, noResend: true });
      if (pf && (pf.status === 404 || pf.status === 405)) {
        /* 404/405 不证明未落账：状态明确未签才许试下一变体 */
        var reF = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { headers: auth.headers, timeoutMs: 6500 });
        var reFj = parseJsonSafe(reF && reF.text);
        var reClaimed = (reF && reF.ok && reFj && reFj.success !== false) ? ckTodayClaimedFromData(reFj.data, st) : null;
        if (reClaimed === true) {
          markCheckinDone(st); saveStations();
          return { kind: 'already', text: '今日已领（无新进账）' };
        }
        if (reClaimed === false && fi + 1 < forkPaths.length) {
          if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
          continue;
        }
        if ((pf.status === 405 && !(typeof wafShielded === 'function' && wafShielded(pf))) || (typeof ckIsExplicitlyUnaccepted === 'function' && ckIsExplicitlyUnaccepted(st, pf))) {
          if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
          if (fi + 1 < forkPaths.length) continue;
          return null;
        }
        return { kind: 'unconfirmed', text: ckAmbigText(pf, null), action: 'openpage' };
      }
      if (ckIsAuthDead(pf)) {
        if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
        return { kind: 'expired', text: '登录已失效', action: 'login' };
      }
      if (ckIsNonAuth403(pf)) {
        return { kind: 'unconfirmed', text: '签到接口返回非鉴权 403（已保留登录态）', action: 'openpage' };
      }
      var pjf = parseJsonSafe(pf && pf.text || '');
      var msgF = (pjf && (pjf.message || pjf.msg)) || '';
      if (ckHasExplicitNotChecked(pjf) || ckConflictUnknown(pf)) return {kind:'unconfirmed', text:'签到提交冲突，等待状态核验', action:'openpage'};
      if (pf && ckClaimedText(msgF)) {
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
    if (ckIsAuthDead(r)) return { needLogin: true };
    if (ckIsNonAuth403(r)) return { error: true };
    var j = parseJsonSafe(r.text);
    if (!r.ok || !j || j.success === false || !j.data || typeof j.data !== 'object' ||
        !('can_check_in' in j.data)) return { error: true };
    return { canCheckIn: j.data.can_check_in === true };
  }
  var _CK_CAPTCHA_PRECHECK_RE = /turnstile|captcha|cf-turnstile|人机验证|安全验证/i;
  var _PAR_STATUS_RACE_MS = 1800;
  function ckIsCaptchaPrecheck(res, msg) {
    if (!res || (res.status !== 400 && res.status !== 422)) return false;
    return _CK_CAPTCHA_PRECHECK_RE.test(String(msg || '') + ' ' + String(res.text || ''));
  }
  async function ckEvalStdPostRes(st, family, p, before, opts) {
    opts = opts || {};
    var useSession = opts.useSession !== false;
    var markSub = opts.markSubmitted === true;
    var tailOpts = { quotaAmt: true, explicit: true };
    if (opts.needLoginCheck === false) tailOpts.needLoginCheck = false;
    if (p && p.aborted) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
    }
    if (opts.checkConflict && typeof ckConflictUnknown === 'function' && ckConflictUnknown(p)) {
      return { kind: 'unconfirmed', text: '签到提交冲突，等待状态核验', action: 'openpage' };
    }
    var rCk = (typeof window !== 'undefined' && window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
      ? (family === 'veloera'
          ? window.MirrorRustCore.parseCheckinResponse('veloera', (p && p.status) || 0, (p && p.text) || '')
          : window.MirrorRustCore.parseCheckinResponse('newapi', (p && p.status) || 0, (p && p.text) || ''))
      : null;
    if (rCk && rCk.kind === 'waf' && useSession) {
      return markSub
        ? { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '提交结果不明确（人机盾），已只查状态未重提', action: 'openpage' }
        : { kind: 'unconfirmed', text: '提交结果不明确（人机盾），已只查状态未重提', action: 'openpage' };
    }
    if ((rCk && rCk.kind === 'expired' && useSession) || (typeof ckIsAuthDead === 'function' && ckIsAuthDead(p))) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    if (rCk && rCk.kind === 'site_disabled') {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, rCk.message || '站方已关闭签到');
      saveStations();
      return ckSiteDisabledResult(rCk.message || '');
    }
    var pj = parseJsonSafe(p && p.text);
    if ((typeof ckHasExplicitNotChecked === 'function' && ckHasExplicitNotChecked(pj)) || (rCk && rCk.kind === 'unconfirmed')) {
      return markSub
        ? { kind: 'unconfirmed', submitted: true, ambiguous: true, text: (rCk && rCk.message) || '签到状态待核验', action: 'openpage' }
        : { kind: 'unconfirmed', text: (rCk && rCk.message) || '签到状态待核验', action: 'openpage' };
    }
    if (rCk && rCk.kind === 'already') {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if ((rCk && rCk.kind === 'done') || (p && p.ok && pj && pj.success === true)) {
      var qaR = (rCk && rCk.quota != null) ? Number(rCk.quota) : null;
      var qa = qaR != null ? qaR : numOrNull(pj && pj.data && (pj.data.quota_awarded != null ? pj.data.quota_awarded : pj.data.quota));
      return await ckCreditedTail(st, before, family, qa, tailOpts);
    }
    var msg = (rCk && rCk.message) || (pj && (pj.message || pj.msg || pj.detail || (pj.error && (typeof pj.error === 'string' ? pj.error : pj.error.message)))) || '';
    if (ckClaimedText(msg)) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if (msg && typeof isExplicitSiteDisabledMsg === 'function' && isExplicitSiteDisabledMsg(msg)) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, msg);
      saveStations();
      return ckSiteDisabledResult(msg);
    }
    if (useSession && typeof ckIsNonAuth403 === 'function' && ckIsNonAuth403(p)) {
      return markSub
        ? { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '签到返回非鉴权 403（已保留登录态，未重提）', action: 'openpage' }
        : { kind: 'unconfirmed', text: '签到返回非鉴权 403（已保留登录态，未重提）', action: 'openpage' };
    }
    if (ckIsCaptchaPrecheck(p, msg)) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { _captchaFallback: true, pj: pj };
    }
    return { _unmatched: true, pj: pj };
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
        } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:2660', e); }
      }
      if (st.veloeraCk === false) {
        if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, 'Veloera 站点配置标记签到未开启');
        saveStations();
        if (typeof isUserManualCheckinPage === 'function' && isUserManualCheckinPage(st)) return ckNewApiPageFallback(st, null, before, opts);
        return ckSiteDisabledResult('Veloera 站点未开启签到');
      }
      /* can_check_in=false 不等同已签：流水核实到才落戳 */
      var logVel = await ckConfirmAlreadyByLog(st, 'veloera_log');
      if (logVel) return logVel;
      return { kind: 'unconfirmed', text: '当前不可签（未确认已签）· 请打开页面核对', action: 'openpage' };
    }
    /* can_check_in=true 是弱证据，不解除 ambiguous 守卫 */
    if (ckGuardBlocks(st, opts)) {
      return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '已提交待确认·先核验状态，未证实未签不重提' };
    }
    if (ckIsAbortedNow(opts)) {
      return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
    }
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    var p = await ckApiFetch(st, auth.fetcher, base + '/api/user/check_in', { method: 'POST', headers: auth.headers, noResend: true });
    var evV = await ckEvalStdPostRes(st, 'veloera', p, before, { useSession: true, checkConflict: true });
    if (evV && evV._captchaFallback) return await ckNewApiPageFallback(st, 'POST /api/user/check_in · 需安全验证', before, opts);
    if (evV && !evV._unmatched) return evV;
    var reV = await veloeraCkStatus(st, auth);
    if (reV && !reV.canCheckIn && !reV.absent && !reV.error && !reV.needLogin) {
      var logVel2 = await ckConfirmAlreadyByLog(st, 'veloera_log');
      if (logVel2) return logVel2;
    }
    return { kind: 'unconfirmed', text: ckAmbigText(p, evV && evV.pj), action: 'openpage' };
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
    if (ckIsAuthDead(g)) {
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    if (useSession && ckIsNonAuth403(g)) {
      return { kind: 'fail', text: '签到状态接口返回非鉴权 403（已保留登录态）', action: 'openpage' };
    }
    var gj = parseJsonSafe(g.text);
    if (!g.ok || !gj || gj.success === false || !gj.data) {
      return ckNewApiPageFallback(st, ckHttpInfo('GET /api/user/checkin', g), before, opts);
    }
    if (gj.data.enabled === false) {
      if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, 'GET /api/user/checkin 返回 enabled=false');
      saveStations();
      if (typeof isUserManualCheckinPage === 'function' && isUserManualCheckinPage(st)) return ckNewApiPageFallback(st, null, before, opts);
      return ckSiteDisabledResult('签到状态接口返回未开启');
    }
    if (gj.data.enabled === true && typeof clearSiteCheckinDisabledBySite === 'function') clearSiteCheckinDisabledBySite(st);
    var naClaimed = ckTodayClaimedFromData(gj.data, st);
    if (naClaimed === true) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if (naClaimed === false && typeof ckClearSubmitGuard === 'function') {
      ckClearSubmitGuard(st);
    }
    if (ckGuardBlocks(st, opts)) {
      return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '已提交待确认·先核验状态，未证实未签不重提' };
    }
    if (ckIsAbortedNow(opts)) {
      return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
    }
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    var p = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { method: 'POST', headers: auth.headers, noResend: true });
    var evN = await ckEvalStdPostRes(st, 'newapi', p, before, { useSession: useSession, checkConflict: true });
    if (evN && evN._captchaFallback) return await ckNewApiPageFallback(st, 'POST /api/user/checkin · 需安全验证', before, opts);
    if (evN && !evN._unmatched) return evN;
    var reG = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { headers: auth.headers });
    var reGj = parseJsonSafe(reG && reG.text);
    if (reG && reG.ok && reGj && reGj.success !== false && ckTodayClaimedFromData(reGj.data, st) === true) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    return { kind: 'unconfirmed', text: ckAmbigText(p, evN && evN.pj), action: 'openpage' };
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
    if (s && s.strongUnchecked && typeof ckClearSubmitGuard === 'function') {
      ckClearSubmitGuard(st);
    }
    if (ckGuardBlocks(st, opts)) {
      return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '已提交待确认·先核验状态，未证实未签不重提' };
    }
    if (ckIsAbortedNow(opts)) {
      return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
    }
    var fetcher = stationFetcher(st, { skipCheckinMark: true });
    var headers = { 'Authorization': 'Bearer ' + cred.webToken };
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    var p = await ckApiFetch(st, fetcher, siteOrigin(st) + '/api/check_in', { method: 'POST', headers: headers });
    if (ckConflictUnknown(p)) return {kind:'unconfirmed', text:'签到提交冲突，等待状态核验', action:'openpage'};
    var rCkVo = (window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
      ? window.MirrorRustCore.parseCheckinResponse('voapi', p.status || 0, p.text || '') : null;
    if (rCkVo && rCkVo.kind === 'waf') return { kind: 'unconfirmed', text: '提交结果不明确（人机盾），已只查状态未重提', action: 'openpage' };
    if (rCkVo && rCkVo.kind === 'expired') {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    if (rCkVo && rCkVo.kind === 'already') {
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已领（无新进账）' };
    }
    if (ckIsAuthDead(p)) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
    if (ckIsNonAuth403(p)) {
      return { kind: 'unconfirmed', text: '签到返回非鉴权 403（已保留登录态，未重提）', action: 'openpage' };
    }
    var pj = parseJsonSafe(p.text);
    if (pj && pj.code === 2) {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'expired', text: '登录已失效', action: 'login' };
    }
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
    if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，未执行访问签到', skipReason: 'deadline_or_aborted' };
    var org = siteOrigin(st);
    var ak = acctKeyOf(st);
    var visitUrls = [];
    if (st.ckPage) visitUrls.push(sub2CkPageUrl(st));
    var defP = (st.checkinPath && st.checkinPath.charAt(0) === '/') ? st.checkinPath : '/dashboard/overview';
    if (visitUrls.indexOf(org + defP) < 0) visitUrls.push(org + defP);
    if (visitUrls.indexOf(org + '/keys') < 0) visitUrls.push(org + '/keys');
    var gateV = await ckGuardGate(st, opts);
    if (gateV) return gateV;
    var freshBaseV = await ckFreshBaseline(st);
    var baseBefore = freshBaseV.fresh ? freshBaseV.bal
      : ((before != null && isFinite(Number(before)) && ckBalFresh(st)) ? Number(before) : null);
    if (opts && opts.force && checkinToday(st)) {
      var logForceV = await ckConfirmAlreadyByLog(st, 'visit_log');
      if (logForceV) return logForceV;
    }
    /* 阶段 1：优先用当前会话走真实浏览器/会话访问触发首访发额（避免仅拿 SPA 静态壳） */
    var vf = hasWebFetch() ? webFetch : sessionFetch;
    if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st); /* write-ahead: 杀进程不双提 */
    await Promise.all(visitUrls.map(function (vu) {
      return Promise.resolve().then(function () {
        return vf(vu, { acctKey: ak, timeoutMs: 7000, headers: visitAuthHeaders(st, getCred(st) || {}) });
      }).catch(function (e) { typeof diagSwallow === 'function' && diagSwallow('04:2890', e); });
    }));
    var v = await verifyBalanceCredited(st, baseBefore, { wait1: 260, wait2: 850, wait3: 1400, confirm: true });
    if (v.credited) {
      recordCkIncome(st, v.delta, 'visit');
      markCheckinDone(st); saveStations();
      return { kind: 'done', btnText: '', amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, v.delta) };
    }
    /* 先查今日流水：若今日已由首访/首登发放过额度，直接确认已签，避免误踢登录态 */
    var logEvV0 = await verifyReloginCheckinLog(st);
    if (logEvV0 && logEvV0.found) {
      if (logEvV0.amount != null && logEvV0.amount > 0) recordCkIncome(st, logEvV0.amount, 'visit_log');
      st.ckWitnessDay = stationTodayStr(st);
      markCheckinDone(st); saveStations();
      return { kind: 'already', amtSrc: 'api', text: '流水已核实今日已签到' };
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
          try { saveNativeAcctSession(st); } catch (eBkV) { typeof diagSwallow === 'function' && diagSwallow('04:2918', eBkV); }
          try { if (typeof saveNativeAcctLsSnapshot === 'function') saveNativeAcctLsSnapshot(st, credBackupV); } catch (eBkVL) { typeof diagSwallow === 'function' && diagSwallow('04:2919', eBkVL); }
        }
        /* freegg 等登录算签到：必须真退出重登才发额，soft 只切会话不登出不触发首登（2026-12-26） */
        var prepared = await withOriginWebLock(org, async function () {
          if (ckIsAbortedNow(opts)) return false;
          await prepareCleanRelogin(st, { soft: false });
          return true;
        });
        if (!prepared) return { kind: 'skip', text: '已取消，未重登', skipReason: 'deadline_or_aborted' };
        var lrV = null;
        if (st.reloginMode === 'password' && st.hasPw && hasWebLoginPw()) {
          lrV = await pwReloginStation(st, { cleanRelogin: true, alreadyPrepared: true, preserveSession: false, preserveBackup: hadSessV });
        } else {
          lrV = await autoReloginStation(st, { cleanRelogin: true, alreadyPrepared: true, preserveSession: false, preserveBackup: hadSessV });
        }
        /* 失败退避：不再 800ms 立即重试第二枪；回滚清 block 并落
           30 分钟退避戳，下轮自动签到冷却过后才再试 */
        var blockTextV = st.reloginBlockText || '';
        if (!lrV || !lrV.ok) await ckRollbackReloginSession(st, credBackupV, lrV);
        if (lrV && lrV.ok) {
          for (var vj = 0; vj < visitUrls.length; vj++) {
            try { await vf(visitUrls[vj], { acctKey: ak, timeoutMs: 6500, headers: visitAuthHeaders(st, getCred(st) || {}) }); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('04:2934', e2); }
          }
          var evV = await ckVerifyReloginEvidence(st, beforeRl, { waits: { wait1: 350, wait2: 1200, wait3: 2200 } });
          if (evV.credited) {
            recordCkIncome(st, evV.delta, 'visit');
            st.ckWitnessDay = stationTodayStr(st);
            markCheckinDone(st); saveStations();
            return { kind: 'done', reloginOk: true, amtSrc: 'delta', text: '首登领额成功 ' + fmtMoneyDelta(st, evV.delta) };
          }
          if (evV.log && evV.log.found) {
            if (evV.log.amount != null && evV.log.amount > 0) recordCkIncome(st, evV.log.amount, 'visit_log');
            st.ckWitnessDay = stationTodayStr(st);
            markCheckinDone(st); saveStations();
            return { kind: 'already', reloginOk: true, amtSrc: 'api', text: '流水已核实今日已签到' };
          }
          if (evV.oauthCheckedIn) {
            st.ckWitnessDay = stationTodayStr(st);
            markCheckinDone(st); saveStations();
            return { kind: 'already', reloginOk: true, amtSrc: 'confirmed', text: '首登回调已确认今日已签到（余额稍后同步）' };
          }
          /* 登录算签到（freegg/GitHub/L站/密码全覆盖）：真退出重登身份核实
             成功即算今日签到成功，金额以余额同步为准不编数（2026-12-26 哥哥定） */
          st.ckWitnessDay = stationTodayStr(st);
          markCheckinDone(st); saveStations();
          return { kind: 'done', reloginOk: true, amtSrc: 'relogin', text: '重新登录成功 · 今日签到已完成（额度以余额为准）' };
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
    /* R4 残余：ACT netReq 学习与 saveTaughtCkPage 同口径判别——
       状态查询变体（query action=status、POST body action=status
       等）绝不学成签到接口，否则后台天天调查询假签。 */
    if (typeof ckLearnedApiAllowed === 'function'
        && !ckLearnedApiAllowed({ url: req.url, method: req.method, body: req.body })) return;
    var learnedTemplateTooLong = String(req.url).length > 320
      || (typeof req.body === 'string' && req.body.length > 500);
    if (learnedTemplateTooLong) return; /* 不截断成残缺模板 */
    var cleanRecUrl = (typeof stripSensitiveLearnedUrl === 'function') ? stripSensitiveLearnedUrl(String(req.url)) : String(req.url);
    if (!cleanRecUrl) return;
    if (typeof req.body === 'string' && /(?:token|secret|password|passwd|session|otp|api[_-]?key)\s*["']?\s*[:=]/i.test(req.body)) return;
    var rec = {
      url: cleanRecUrl,
      method: String(req.method || 'POST').toUpperCase(),
      body: typeof req.body === 'string' ? req.body : '',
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
    /* R4：存量误学状态查询接口（checkinStatus/eligibility/claimable
       等）绝不重放——其 success 信封会假标 done 长期漏签。非手填
       模板判别不过直接返回 null，调用方回家族接口/页面真签到；
       手填 custom 模板是用户明确配置，不在此拦。 */
    if (!st.ckApi.custom && typeof ckLearnedApiAllowed === 'function'
        && !ckLearnedApiAllowed(st.ckApi)) {
      ckDiagLog(st, 'recorded-api-blocked status-query-like learned api, fallback page/family');
      return null;
    }
    try {
      var isCustomTpl = !!st.ckApi.custom;
      var canFallbackPage = !!(opts && opts.canFallbackPage);
      function fallbackOr(resObj) {
        if (canFallbackPage) {
          if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
          return null;
        }
        return resObj;
      }
      if (typeof getFreshCredForCk === 'function') {
        cred = Object.assign({}, cred || {}, getFreshCredForCk(st));
      }
      if (stationFamily(st) === 'sub2') {
        if (cred && !cred.webToken && typeof sub2RefreshCredForCk === 'function') {
          try { await sub2RefreshCredForCk(st, cred, false); } catch (eSubTpl0) { typeof diagSwallow === 'function' && diagSwallow('04:3038', eSubTpl0); }
        } else if (cred && cred.webToken && typeof ensureSub2FreshToken === 'function') {
          try { await ensureSub2FreshToken(st, cred, 180); } catch (eSubTpl) { typeof diagSwallow === 'function' && diagSwallow('04:3039', eSubTpl); }
        }
      }
      var rawU = String(st.ckApi.url || '').trim();
      var expandedOriginU = rawU.replace(/\$\{origin\}/gi, siteOrigin(st) || '');
      var prelimU = (/^\//.test(expandedOriginU) && siteOrigin(st)) ? (siteOrigin(st) + expandedOriginU) : expandedOriginU;
      var prelimSameOrg = /^https?:\/\//i.test(prelimU) && (originOf(prelimU) === siteOrigin(st) || (st.apiHost && originOf(prelimU) === originOf(st.apiHost)));
      var tplVars = prelimSameOrg
        ? buildCkTplVars(st, cred)
        : { access_token: '', token: '', user_id: '', uid: '', api_key: '', origin: siteOrigin(st) || '' };
      var u = renderCkTpl(prelimU, tplVars).trim();
      if (!/^https?:\/\//i.test(u)) return null;
      var sameOrg = originOf(u) === siteOrigin(st) || (st.apiHost && originOf(u) === originOf(st.apiHost));
      /* 自动录制的跨站接口直接拦截；手填跨站模板允许发送，但绝不带站内 Cookie/会话头/凭据变量 */
      if (!sameOrg && !isCustomTpl) return null;
      if (!sameOrg) {
        tplVars = { access_token: '', token: '', user_id: '', uid: '', api_key: '', origin: siteOrigin(st) || '' };
      }
      var fetcher = sameOrg
        ? stationFetcher(st, { skipCheckinMark: true })
        : (typeof hasNativeBridge === 'function' && hasNativeBridge() && typeof bridgeCall === 'function'
            ? function (urlX, optX) { return bridgeCall('httpFetch', urlX, Object.assign({}, optX, { credentials: 'omit' })); }
            : function (urlX, optX) { return fetch(urlX, Object.assign({}, optX, { credentials: 'omit' })); });
      if (sameOrg && stationFamily(st) === 'newapi' && !cred.webToken) {
        try { await refreshNewApiSession(st, cred, siteOrigin(st), fetcher); tplVars = buildCkTplVars(st, cred); } catch (e0) { typeof diagSwallow === 'function' && diagSwallow('04:3059', e0); }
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
      if (sameOrg && !hd['Origin']) {
        var recOrg = originOf(u) || siteOrigin(st) || '';
        if (recOrg) { hd['Origin'] = recOrg; hd['Referer'] = recOrg + '/'; }
      }
      if (st.ckApi.headers && typeof st.ckApi.headers === 'object') {
        Object.keys(st.ckApi.headers).forEach(function (hk) {
          var kClean = String(hk || '').replace(/[\r\n:]/g, '').trim();
          if (!kClean || /^host$|^content-length$|^transfer-encoding$|^connection$/i.test(kClean)) return;
          if (!isCustomTpl && sameOrg && /^authorization$/i.test(kClean) && hd['Authorization'] && !/\$\{/.test(String(st.ckApi.headers[hk] || ''))) return;
          hd[kClean] = renderCkTpl(st.ckApi.headers[hk], tplVars);
        });
      }
      var effMethod = /^(GET|POST|PUT|PATCH)$/i.test(String(st.ckApi.method || 'POST')) ? String(st.ckApi.method || 'POST').toUpperCase() : 'POST';
      var effBody = (effMethod === 'GET') ? '' : renderCkTpl(st.ckApi.body || '', tplVars);
      var hasCt = Object.keys(hd).some(function (k) { return k.toLowerCase() === 'content-type'; });
      if (!hasCt && effMethod !== 'GET') {
        if (st.ckApi.ct) hd['Content-Type'] = st.ckApi.ct;
        else if (effBody) hd['Content-Type'] = inferCkApiCt(effBody, null, null, '');
      }
      var reqOpts = { method: effMethod, headers: hd, timeoutMs: 12000, noResend: true };
      if (!sameOrg) reqOpts.noCookie = true;
      if (effMethod !== 'GET') reqOpts.body = effBody;
      /* 自定义/录制领取不分方法：GET 领取同样上守卫，防重复领；
         守卫命中先核状态，证实未签才放行 */
      var gateRec = await ckGuardGate(st, opts);
      if (gateRec) return gateRec;
      if (ckIsAbortedNow(opts)) {
        return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
      }
      if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
      var r = sameOrg
        ? await ckApiFetch(st, fetcher, u, reqOpts)
        : await fetcher(u, reqOpts);
      if (!sameOrg && r && typeof r.text === 'function') {
        r = {ok:r.ok, status:r.status, text:await r.text()};
      }
      if (ckConflictUnknown(r)) return {kind:'unconfirmed', text:'签到提交冲突，等待状态核验', action:'openpage'};
      // P1-7: 只有明确未受理（连接未建立 / 非 sub2 明确路由不存在 404 且无受理迹象）才允许清守卫降级；
      // 其余 404/405、WAF（含空 body 503）、400/422 一律不降级、不清守卫、标 unconfirmed 等状态核验。
      if (r && ckIsExplicitlyUnaccepted(st, r)) {
        return fallbackOr({ kind: 'unconfirmed', text: ckAmbigText(r, null), action: 'openpage' });
      }
      if (r && (r.status === 404 || r.status === 405)) {
        return { kind: 'unconfirmed', text: ckAmbigText(r, null), action: 'openpage' };
      }
      if (r && (r.status === 401 || r.status === 403) && !wafShielded(r)) {
        if (r.status === 403 && !(typeof isAuthDead403 === 'function' && isAuthDead403(r))) {
          return { kind: 'unconfirmed', text: ckAmbigText(r, null), action: 'openpage' };
        }
        if (sameOrg && r.status === 401 && stationFamily(st) === 'sub2' && !(opts && opts._recSub2Retried) && typeof sub2RefreshCredForCk === 'function') {
          if (await sub2RefreshCredForCk(st, cred, true)) {
            if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
            return await tryRecordedCkApi(st, cred, before, Object.assign({}, opts || {}, { _recSub2Retried: true }));
          }
        }
        if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
        if (!sameOrg && canFallbackPage) return null;
        var recPath = String(u).replace(/^https?:\/\/[^/]+/i, '').split('?')[0] || u;
        return { kind: 'expired', text: '登录已失效', info: ckHttpInfo(effMethod + ' ' + recPath, r), action: 'login' };
      }
      if (wafShielded(r) || (r && r.status === 503 && !String(r.text || '').trim())) {
        /* P1-7: 提交后的 WAF/空 body 503 无法排除上游已受理：绝不清守卫、不降级点页面按钮 */
        return { kind: 'unconfirmed', text: '提交结果不明确（人机盾/503），未降级重提', action: 'openpage' };
      }
      if (!r || !r.status || r.status >= 500 || r.status === 429 || r.status === 408) {
        return { kind: 'unconfirmed', text: ckAmbigText(r, null), action: 'openpage' };
      }
      var j = parseJsonSafe(r.text || '');
      var customOk = st.ckApi.okMatch ? matchCustomCkOkRule(st.ckApi.okMatch, j, r.text || '') : null;
      if (!j && r.status !== 409 && customOk !== true) {
        return { kind: 'unconfirmed', text: ckAmbigText(r, null), action: 'openpage' };
      }
      var msg = (j && (j.message || j.msg || j.detail || (j.error && (typeof j.error === 'string' ? j.error : j.error.message)))) || '';
      var bStr = String(msg || (!j ? r.text : '') || '').slice(0, 300);
      if ((typeof ckHasExplicitNotChecked === 'function' && ckHasExplicitNotChecked(j)) || ckConflictUnknown(r)) {
        return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: ckAmbigText(r, j), action: 'openpage' };
      }
      if (ckClaimedText(bStr)) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '今日已领（无新进账）' };
      }
      if (r.status === 409) {
        return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: ckAmbigText(r, j), action: 'openpage' };
      }
      if (!r.ok) {
        /* P1-7: 400/422 及其他 4xx 不清守卫、不降级点按钮，防服务端已受理双提交 */
        return { kind: 'unconfirmed', text: ckAmbigText(r, j), action: 'openpage' };
      }
      if (customOk === false) return { kind: 'unconfirmed', text: ckAmbigText(r, j), action: 'openpage' };
      /* 子串 okMatch 命中不许覆盖失败信封：success:false/code!=0 或
         失败文案一律未确认，不清守卫、不降级重提 */
      var envelopeFailed = !!(j && (j.success === false || (typeof j.code === 'number' && j.code !== 0)));
      var failureText = /失败|未成功|success\s*[:=]\s*false|"success"\s*:\s*false/i.test(String(r.text || ''));
      if ((envelopeFailed || failureText) && !ckCustomOkExplicitPath(st.ckApi.okMatch)) {
        return { kind: 'unconfirmed', text: ckAmbigText(r, j), action: 'openpage' };
      }
      if (customOk !== true && envelopeFailed) {
        return { kind: 'unconfirmed', text: ckAmbigText(r, j), action: 'openpage' };
      }
      /* 非手填模板回包带状态字段且显示未签/可领 = 查询型回包，
         success 信封不假标 done，标未确认保留守卫。R4 残余变体1：
         字段名归一化（去下划线小写）递归扫描，canClaim/
         checkedInToday/hasCheckedIn 驼峰与嵌套 data.status/
         result.can_claim 同口径拦（ckRespShowsUnclaimed 单源）。 */
      if (!isCustomTpl && j && typeof j === 'object'
          && typeof ckRespShowsUnclaimed === 'function' && ckRespShowsUnclaimed(j)) {
        return { kind: 'unconfirmed', submitted: true, ambiguous: true,
          text: '签到接口回包为状态查询（未证实已签），未假标完成', action: 'openpage' };
      }
      return await ckCreditedTail(st, before, 'recorded', null,
        { confirmedAllowed: customOk === true || !!(j && (j.success === true || j.code === 0)) });
    } catch (e) {
      /* 请求中途异常可能已达服务端：不清防重锁、不降级重提，防双提交 */
      return { kind: 'unconfirmed', text: '签到接口请求异常，状态未确认', action: 'openpage' };
    }
  }
  function fmtChTag(r) {
    if (!r || !r.chPassed) return '';
    var ms = Number(r.chMs) || 0;
    return ms >= 100 ? ('（已过验证 ' + (ms / 1000).toFixed(1) + 's）') : '（已过验证）';
  }
  /* 前台 relay 只跑一轮：结果统一标 relayed，外层（ckPageOffscreenFirst/
     doCheckin 回落/批量 verify 队列）见标记不再二次 relay。 */
  function schedulePostCheckinBalanceSync(st) {
    try {
      if (!st) return;
      var root = st._parentSt || byId(st.id) || st;
      var rootId = root && root.id;
      var aid = (st._acctId) || (st._acctRef && st._acctRef.id) || (root && root.activeAcctId) || 'default';
      if (!rootId) return;
      setTimeout(function () {
        try {
          if (typeof isAppLockedNow === 'function' && isAppLockedNow()) return;
          var liveSt = byId(rootId);
          if (!liveSt) return;
          var liveAcct = (typeof acctById === 'function' ? acctById(liveSt, aid) : null) || activeAcctOf(liveSt);
          if (!liveAcct || (typeof isAcctCheckinBusy === 'function' && isAcctCheckinBusy(liveSt, liveAcct))) return;
          var snapRefGen = Number(liveAcct._refGen) || 0;
          var rRunner = makeAcctRunner(liveSt, liveAcct);
          refreshStation(rRunner, { fast: true, skipCheckinMark: true, forceBalance: true }).then(function (rr) {
            if (rr === 'ok' && byId(rootId) && (Number(liveAcct._refGen) || 0) === snapRefGen && !(typeof isAcctCheckinBusy === 'function' && isAcctCheckinBusy(liveSt, liveAcct))) {
              commitAcctRunner(rRunner, { onlyFields: ['live', 'state'], saveNow: true });
              if (typeof syncStationBgUi === 'function') syncStationBgUi(rootId);
            }
          }).catch(function (ePostBalAsync) { typeof diagSwallow === 'function' && diagSwallow('04:postBalSyncAsync', ePostBalAsync); });
        } catch (ePostBal) { typeof diagSwallow === 'function' && diagSwallow('04:postBalSync', ePostBal); }
      }, 320);
    } catch (eSchedBal) { typeof diagSwallow === 'function' && diagSwallow('04:schedBal', eSchedBal); }
  }

  async function runVisibleCheckinRelayMarked(st, url, before, opts) {
    var relayOut = await runVisibleCheckinRelay(st, url, before, opts);
    if (relayOut && typeof relayOut === 'object') relayOut.relayed = true;
    return relayOut;
  }
  async function runVisibleCheckinRelay(st, url, before, opts) {
    url = sameOriginUrlResolve(st, url) || url;
    opts = opts || {};
    var guardTs0 = (typeof ckSubmitGuardTs === 'function') ? ckSubmitGuardTs(st) : 0;
    ckDiagLog(st, 'relay-entry guardTs=' + guardTs0
      + ' ckNeedVisible=' + !!st.ckNeedVisible
      + ' hasUserCustomPage=' + (typeof hasCustomCheckinPage === 'function' ? !!hasCustomCheckinPage(st) : '?')
      + ' hasCustomCkApi=' + !!(st.ckApi && st.ckApi.url)
      + ' resume=' + !!opts.resume + ' fromPageAct=' + !!opts.fromPageAct);
    /* 守卫命中先核状态：证实未签清守卫续跑、证实已签落戳、状态不明 hold。
       fromPageAct 是同一轮未提交延续（ckPageAct 未点击才转入），不重复核。 */
    if (!opts.fromPageAct) {
      var gate = await ckGuardGate(st, opts);
      if (gate) return gate;
    }
    var root = st._parentSt || st;
    var acct = st._acctRef || activeAcctOf(root);
    var ak = acctKeyOf(root, acct);
    var btnHint = Object.assign({}, (typeof spHintForStation === 'function' && st.pluginId
      ? spHintForStation(st) : buildCkHint(st)) || {}, { resume: opts.resume ? 1 : 0, needVisible: 1 });
    ckDiagLog(st, 'autock-hint text=' + String((btnHint && btnHint.text) || '') + ' textSrc=' + String((btnHint && btnHint.textSrc) || '')
      + ' textFrom=' + String((btnHint && btnHint.textFrom) || '') + ' sel=' + String((btnHint && btnHint.sel) || '')
      + ' selFrom=' + String((btnHint && btnHint.selFrom) || '')
      + ' anchorKw=' + String((btnHint && btnHint.anchor && btnHint.anchor.kw) || '')
      + ' kwFrom=' + String((btnHint && btnHint.kwFrom) || ''));
    if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，未打开签到页', skipReason: 'deadline_or_aborted' };
    tipMsg('正在打开 ' + acctDisplayName(root, acct) + ' 签到页等待安全验证自动通过…', 3200);
    var wres = await withOriginWebLock(siteOrigin(st), async function () {
      if (ckIsAbortedNow(opts)) return { aborted: true };
      await prepareAccountWebRequest(st);
      if (ckIsAbortedNow(opts)) return { aborted: true };
      return await openWebNative(url, 'autock', acctDisplayName(root, acct) + ' · 安全验证签到', btnHint, ak);
    }, { isAborted: function () { return ckIsAbortedNow(opts); } });
    if ((wres && wres.aborted) || ckIsAbortedNow(opts)) {
      return { kind: 'skip', text: '已超时/取消，未执行签到', skipReason: 'deadline_or_aborted' };
    }
    var ckr = (wres && wres.ckResult) || null;
    ckDiagLog(st, 'autock-result clicked=' + !!(ckr && ckr.clicked)
      + ' chPassed=' + !!(ckr && ckr.chPassed)
      + ' netHits=' + ((ckr && ckr.netHits != null) ? ckr.netHits : '?')
      + ' rawHits=' + ((ckr && ckr.rawHits != null) ? ckr.rawHits : '?')
      + ' clickedText=' + String((ckr && ckr.clickedText) || '')
      + ' clickedKind=' + String((ckr && ckr.clickedKind) || '')
      + ' clickedBy=' + String((ckr && ckr.clickedBy) || '')
      + ' clickedDesc=' + String((ckr && ckr.clickedDesc) || '')
      + ' customTag=' + String((ckr && ckr.customTag) || '')
      + ' attempts=' + ((ckr && ckr.attempts != null) ? ckr.attempts : '?')
      + ' text=' + String((ckr && ckr.text) || '').slice(0, 80));
    /* 守卫口径：已点击无论 netHits 都落标；ckr=null（非 browser 预览）
       结果未知按 ambiguous 落标；只有明确未点击才清。 */
    var relayUnknown = !ckr && !(wres && wres.browser);
    var guardAction = ckGuardActionForOutcome({
      clicked: !!(ckr && ckr.clicked),
      netHits: ckr ? ckr.netHits : null,
      unknown: relayUnknown
    });
    if (guardAction === 'mark') {
      if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    } else if (typeof ckClearSubmitGuard === 'function') {
      ckClearSubmitGuard(st);
    }
    if (wres && wres.browser && !ckr) {
      return { kind: 'verify', notSubmitted: true, text: '需完成安全验证', action: 'verify', verifyUrl: url };
    }
    if (relayUnknown) {
      return { kind: 'unconfirmed', submitted: true, ambiguous: true,
        text: '签到页结果未知·先核验状态，未证实未签不重提', action: 'openpage', verifyUrl: url };
    }
    if (wres && wres.cancelled) {
      /* 可见页被关：ckr 明确 clicked=false 才是未提交证据；无结果
         可能已点击，按 ambiguous 保留守卫不降级 API/manual 双提。 */
      if (ckr && ckr.clicked === false && !ckr.submitted) {
        return { kind: 'skip', cancelled: true, preClick: true, notSubmitted: true, text: '已停止' };
      }
      return { kind: 'unconfirmed', cancelled: true, submitted: true, ambiguous: true,
        text: '签到页被关闭·结果未知，先核验状态未重提', action: 'openpage', verifyUrl: url };
    }
    if (ckr && ckr.pagePoints != null && isFinite(Number(ckr.pagePoints)) && Number(ckr.pagePoints) >= 0) {
      st.live = Object.assign({ balance: null, updatedAt: Date.now() }, st.live || {}, {
        points: Number(ckr.pagePoints), pointsAt: Date.now()
      });
      if (root && root !== st && (!st._acctId || root.activeAcctId === st._acctId)) {
        root.live = Object.assign({ balance: null, updatedAt: Date.now() }, root.live || {}, {
          points: Number(ckr.pagePoints), pointsAt: Date.now()
        });
      }
      saveStations();
    }
    if (ckr && (ckr.region || ckr.regionCleared)) {
      saveTaughtCkPage(root, { ckPicked: true, ckBtnRegion: ckr.region || null, ckRegionCleared: !!ckr.regionCleared }, { skipAcctState: true });
    }
    if (saveTaughtCkPage(root, wres, { skipAcctState: true })) {
      if (wres && wres.ckAlreadyStrong && !(typeof isReloginCk === 'function' && isReloginCk(st))) {
        markCheckinDone(st);
        if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      }
      tipMsg(describeTaughtCk(root, wres) + (checkinToday(st) ? ' · 已同步今日已签到' : ' · 已保存'), 2800);
    }
    if (ckr && ckr.needRegion && !ckr.clicked) {
      return { kind: 'manual', notSubmitted: true, needRegion: true,
        text: String(ckr.text || '没找到签到按钮，请圈出点击区域'), action: 'openpage', verifyUrl: url };
    }
    if (ckr && ckr.needLogin) {
      var relInfo = String(ckr.text || (ckr.url ? ('可见页 ' + ckr.url) : '') || '').trim();
      return { kind: 'expired', submitted: !!ckr.clicked,
        text: '登录已失效', info: relInfo ? relInfo.slice(0, 80) : '', action: 'login' };
    }
    if (ckr && (ckr.verify || ckr.challenge) && !ckr.clicked) {
      return { kind: 'verify', notSubmitted: true, resumeOk: true,
        text: String(ckr.text || '安全验证等待超时'), action: 'verify', verifyUrl: url };
    }
    if (ckr && ckr.cardOnly && !ckr.clicked) {
      return { kind: 'manual', notSubmitted: true,
        text: '命中卡片·未定位按钮，请手动点击签到按钮（候选词以你的自定义为准，内置词仅弱参考）', action: 'openpage', verifyUrl: url };
    }
    var chTag = fmtChTag(ckr);
    var rPtsFast = (ckr && ckr.clicked && ckr.netOk === true && !ckr.netErr && !ckr.chErr && ckr.netPts != null && Number(ckr.netPts) > 0)
      ? Number(ckr.netPts) : null;
    if (rPtsFast && rPtsFast > 0) {
      var _dropNoteRPts = '';
      if (ckr.chPassed) {
        st.ckNeedVisible = true; st.ckNeedVisibleSrc = 'learned';
        if (st._parentSt) { st._parentSt.ckNeedVisible = true; st._parentSt.ckNeedVisibleSrc = 'learned'; }
        _dropNoteRPts = dropLearnedCkApiAfterChallenge(st);
      } else if (ckr.netReq) {
        saveRecordedCkApi(st, ckr.netReq);
      }
      recordCkIncome(st, rPtsFast, 'relay', null, { forcePoints: true });
      markCheckinDone(st); saveStations();
      schedulePostCheckinBalanceSync(st);
      return { kind: 'done', btnText: ckr.text || '', amtSrc: 'api', chPassed: !!ckr.chPassed, chMs: ckr.chMs || 0,
        text: ('签到成功 +' + fmtNum(rPtsFast, Math.abs(rPtsFast - Math.round(rPtsFast)) < 0.005 ? 0 : 2, '', ' 积分')) + chTag + _dropNoteRPts };
    }
    var rAmtFast = (ckr && ckr.clicked && ckr.netOk === true && ckr.netAmtExplicit === true && !ckr.netErr && !ckr.chErr)
      ? ((ckr.netQuota != null && ckr.netQuota > 0) ? (ckr.netQuota / (st.quotaPerUnit || 500000))
        : ((ckr.netAmt != null && ckr.netAmt > 0) ? ckr.netAmt : null))
      : null;
    if (rAmtFast && rAmtFast > 0) {
      var _dropNoteRFast = '';
      if (ckr.chPassed) {
        st.ckNeedVisible = true; st.ckNeedVisibleSrc = 'learned';
        if (st._parentSt) { st._parentSt.ckNeedVisible = true; st._parentSt.ckNeedVisibleSrc = 'learned'; }
        _dropNoteRFast = dropLearnedCkApiAfterChallenge(st);
      } else if (ckr.netReq) {
        saveRecordedCkApi(st, ckr.netReq);
      }
      recordCkIncome(st, rAmtFast, 'relay');
      markCheckinDone(st); saveStations();
      schedulePostCheckinBalanceSync(st);
      return { kind: 'done', btnText: ckr.text || '', amtSrc: 'api', chPassed: !!ckr.chPassed, chMs: ckr.chMs || 0,
        text: ('签到成功 ' + fmtMoneyDelta(st, rAmtFast) + '（余额稍后同步）') + chTag + _dropNoteRFast };
    }
    var v = await verifyBalanceCredited(st, before, { wait1: 160, wait2: 650, wait3: 1200 });
    if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
    if (v.credited) {
      if (ckr && ckr.chPassed) {
        st.ckNeedVisible = true; st.ckNeedVisibleSrc = 'learned';
        if (st._parentSt) { st._parentSt.ckNeedVisible = true; st._parentSt.ckNeedVisibleSrc = 'learned'; }
      }
      recordCkIncome(st, v.delta, 'relay');
      markCheckinDone(st); saveStations();
      return { kind: 'done', btnText: (ckr && ckr.text) || '', amtSrc: 'delta', chPassed: !!(ckr && ckr.chPassed), chMs: (ckr && ckr.chMs) || 0,
        text: '签到成功 ' + fmtMoneyDelta(st, v.delta) + chTag };
    }
    if (ckr && ckr.strongAlready && !ckr.clicked && ckr.btnEnabled !== true && !isReloginCk(st)) {
      markCheckinDone(st); saveStations();
      return { kind: 'already', chPassed: !!ckr.chPassed, text: '今日已签到（已同步）' + chTag };
    }
    if (ckr && ckr.alreadyHint && !ckr.clicked) {
      var logEvR = await verifyReloginCheckinLog(st);
      if (logEvR && logEvR.found) {
        if (logEvR.amount != null && logEvR.amount > 0) recordCkIncome(st, logEvR.amount, 'relay_log');
        markCheckinDone(st); saveStations();
        return { kind: 'already', chPassed: !!ckr.chPassed, text: '流水已核实今日已签到' + chTag };
      }
      return { kind: 'unconfirmed', notSubmitted: true, chPassed: !!ckr.chPassed,
        text: '页面文案提示已签但未核实到流水 · 签到未确认', action: 'openpage' };
    }
    if (ckr && ckr.already) {
      if (ckr.netAlready && ckClaimedText(ckr.text)) {
        markCheckinDone(st); saveStations();
        return { kind: 'already', chPassed: !!ckr.chPassed, text: '今日已领（无新进账）' + chTag };
      }
      var logVis = await ckConfirmAlreadyByLog(st, 'relay_log');
      if (logVis) { logVis.chPassed = !!ckr.chPassed; logVis.text += chTag; return logVis; }
      return { kind: 'unconfirmed', submitted: !!ckr.clicked,
        notSubmitted: !ckr.clicked, chPassed: !!ckr.chPassed,
        text: '页面文案提示已签但未核实到流水 · 签到未确认', action: 'openpage' };
    }
    if (ckr && ckr.clicked && (ckr.netOk || ckr.successHint)) {
      var _dropNoteR = '';
      if (ckr.chPassed) {
        st.ckNeedVisible = true; st.ckNeedVisibleSrc = 'learned';
        if (st._parentSt) { st._parentSt.ckNeedVisible = true; st._parentSt.ckNeedVisibleSrc = 'learned'; }
        _dropNoteR = dropLearnedCkApiAfterChallenge(st);
      }
      var rAmt = (ckr.netQuota != null && ckr.netQuota > 0) ? (ckr.netQuota / (st.quotaPerUnit || 500000))
        : ((ckr.netAmt != null && ckr.netAmt > 0) ? ckr.netAmt : null);
      if (!rAmt) {
        if (!isReloginCk(st) && (checkinToday(st) || (typeof syncCheckinStatusReadOnlyOnRefresh === 'function' && await syncCheckinStatusReadOnlyOnRefresh(st, { manualRefresh: true, ignoreBusy: true, allowPagePeek: false })))) {
          markCheckinDone(st); saveStations();
          return { kind: 'done', btnText: ckr.text || '', amtSrc: 'status', chPassed: !!ckr.chPassed, chMs: ckr.chMs || 0,
            text: '签到成功（状态已核实）' + chTag + _dropNoteR };
        }
        return { kind: 'unconfirmed', submitted: true, ambiguous: true, chPassed: !!ckr.chPassed,
          text: '已点击但未见进账或金额回执 · 签到未确认' + _dropNoteR, action: 'openpage' };
      }
      recordCkIncome(st, rAmt, 'relay');
      markCheckinDone(st); saveStations();
      return { kind: 'done', btnText: ckr.text || '', amtSrc: 'api', chPassed: !!ckr.chPassed, chMs: ckr.chMs || 0,
        text: ('签到成功 ' + fmtMoneyDelta(st, rAmt) + '（余额稍后同步）') + chTag + _dropNoteR };
    }
    if (ckr && ckr.clicked && ckr.netErr) {
      /* 站点明确拒绝：原因透传到结果一句话（此前 net.err 被通用
         「已点击但未见进账」吞掉，用户看不到页面显示的失败原因）。
         仍按 ambiguous 守卫不重提，防站点已记账的双提。 */
      return { kind: 'unconfirmed', submitted: true, ambiguous: true, chPassed: !!ckr.chPassed,
        netErr: String(ckr.netErr), text: ckFailReasonText({ netErr: ckr.netErr }, { full: true }), action: 'openpage' };
    }
    if (ckr && ckr.clicked) {
      /* netHits=0 也不 resume：请求可能未被观测，守卫门核状态再续跑。
         原生已换候选仍无请求时透传具体原因（点中谁/什么类型/无请求）。 */
      return { kind: 'unconfirmed', submitted: true, ambiguous: true, chPassed: !!ckr.chPassed,
        text: (ckr.noReq && ckr.text) ? String(ckr.text) : '已点击但未见进账或金额回执 · 签到未确认',
        action: 'openpage' };
    }
    if (wres && !wres.ok) {
      return { kind: 'verify', notSubmitted: true, resumeOk: true,
        text: '需打开签到页完成安全验证', action: 'verify', verifyUrl: url };
    }
    return { kind: 'fail', notSubmitted: true,
      text: '已返回但未确认签到成功 · 请手动点击签到按钮（候选词以你的自定义为准，内置词仅弱参考）或点详情页核对', action: 'openpage', verifyUrl: url };
  }
  async function tryFamilyApiCheckinOnly(st, cred, before, opts) {
    if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
    var force = !!(opts && opts.force);
    var fam = stationFamily(st);
    /* P0 防双提交守卫水位：入口记守卫戳；任意 POST 路径都在 fetch 前先落
       ckMarkSubmitted，若 catch 或尾部发现守卫新落，一律返 unconfirmed 绝不返 null 回页面。 */
    var guardTsBefore = (typeof ckSubmitGuardTs === 'function') ? ckSubmitGuardTs(st) : 0;
    try {
      if (fam === 'generic') {
        /* 证据核查只读：generic 无只读状态接口时返回 null，绝不调用会真提交的 ckGenericWeb */
        return null;
      } else if (fam === 'sub2') {
        if (typeof getFreshCredForCk === 'function') {
          cred = Object.assign({}, cred || {}, getFreshCredForCk(st));
        }
        if (cred && !cred.webToken && typeof sub2RefreshCredForCk === 'function') {
          try { await sub2RefreshCredForCk(st, cred, false); } catch (eSubF0) { typeof diagSwallow === 'function' && diagSwallow('04:tryFam:pre', eSubF0); }
        } else if (typeof ensureSub2FreshToken === 'function') {
          try { await ensureSub2FreshToken(st, cred, 180); } catch (eSubF) { typeof diagSwallow === 'function' && diagSwallow('04:4598', eSubF); }
        }
        var styles = st.checkinStyle ? [st.checkinStyle, st.checkinStyle === 'a' ? 'b' : 'a'] : ['a', 'b'];
        var famSub2RefTried = false;
        for (var i = 0; i < styles.length; i++) {
          var style = styles[i];
          var sres = style === 'a' ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred);
          if (sres && sres.needLogin && !famSub2RefTried && typeof sub2RefreshCredForCk === 'function') {
            famSub2RefTried = true;
            if (await sub2RefreshCredForCk(st, cred, true)) {
              sres = style === 'a' ? await sub2CkStatusA(st, cred) : await sub2CkStatusB(st, cred);
            }
          }
          if (!sres || sres.absent || sres.error) continue;
          if (sres.needLogin) return { kind: 'expired', text: '登录已失效', info: sres.info || '', action: 'login' };
          if (st.checkinStyle !== style) { st.checkinStyle = style; saveStations(); }
          if (!sres.unknown && !sres.enabled) {
            if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, '站方未开启签到');
            return (typeof ckSiteDisabledResult === 'function') ? ckSiteDisabledResult('站方未开启签到') : null;
          }
          if (!sres.unknown && sres.claimed) {
            markCheckinDone(st); saveStations();
            return { kind: 'already', text: '今日已领（无新进账）' };
          }
          if (sres.unknown) continue;
          if (sres.canCheckIn === false) return { kind: 'unconfirmed', notSubmitted: true, text: '当前不可签（未确认已签）· 请打开页面核对', action: 'openpage' };
          if (sres.strongUnchecked && typeof ckClearSubmitGuard === 'function') { ckClearSubmitGuard(st); guardTsBefore = 0; }
          if (ckGuardBlocks(st, opts)) {
            return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '已提交待确认·先核验状态，未证实未签不重提' };
          }
          if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
          var cres = style === 'a' ? await sub2CkClaimA(st, cred, opts) : await sub2CkClaimB(st, cred, opts);
          if (cres && cres.needLogin && !famSub2RefTried && !ckIsAbortedNow(opts) && typeof sub2RefreshCredForCk === 'function') {
            famSub2RefTried = true;
            if (await sub2RefreshCredForCk(st, cred, true)) {
              cres = style === 'a' ? await sub2CkClaimA(st, cred, opts) : await sub2CkClaimB(st, cred, opts);
            }
          }
          if (cres && cres.aborted) {
            if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
            return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
          }
          if (cres && cres.siteDisabled) {
            if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
            if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, cres.msg || '站方未开启签到');
            return (typeof ckSiteDisabledResult === 'function') ? ckSiteDisabledResult(cres.msg || '站方未开启签到') : { kind: 'site_disabled', notSubmitted: true, text: '站方已关闭签到' };
          }
          if (cres && cres.needLogin) return { kind: 'expired', text: '登录已失效', info: cres.info || '', action: 'login' };
          if (cres && cres.already) { markCheckinDone(st); saveStations(); return { kind: 'already', text: '今日已领（无新进账）' }; }
          if (cres && cres.ok) {
            return await ckCreditedTail(st, before, 'sub2', (cres.amount != null && cres.amount > 0) ? cres.amount : null, { explicit: true });
          }
          if (!cres || cres.absent || cres.ambiguous || cres.error) {
            return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: ckAmbigText(cres, cres && cres.rawJson), action: 'openpage' };
          }
          return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: ckAmbigText(cres, cres && cres.rawJson), action: 'openpage' };
        }
      } else if (fam === 'voapi' && cred.webToken) {
        var vs = await voapiCkStats(st, cred);
        if (vs && !vs.absent && !vs.error) {
          if (vs.needLogin) return { kind: 'expired', text: '登录已失效', action: 'login' };
          if (vs.claimed) { markCheckinDone(st); saveStations(); return { kind: 'already', text: '今日已领（无新进账）' }; }
          if (vs.strongUnchecked && typeof ckClearSubmitGuard === 'function') { ckClearSubmitGuard(st); guardTsBefore = 0; }
          if (ckGuardBlocks(st, opts)) {
            return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '已提交待确认·先核验状态，未证实未签不重提' };
          }
          if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
          if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
          var pV = await ckApiFetch(st, stationFetcher(st, { skipCheckinMark: true }), siteOrigin(st) + '/api/check_in', { method: 'POST', headers: { 'Authorization': 'Bearer ' + cred.webToken }, deadlineAt: opts && opts.deadlineAt, isAborted: opts && opts.isAborted });
          if (pV && pV.aborted) {
            if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
            return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
          }
          if (ckIsAuthDead(pV)) {
            if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
            return { kind: 'expired', text: '登录已失效', action: 'login' };
          }
          if (ckIsNonAuth403(pV)) {
            return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '签到返回非鉴权 403（已保留登录态，未重提）', action: 'openpage' };
          }
          var pjV = parseJsonSafe(pV && pV.text);
          if (pjV && pjV.code === 2) {
            if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
            return { kind: 'expired', text: '登录已失效', action: 'login' };
          }
          if ((typeof ckHasExplicitNotChecked === 'function' && ckHasExplicitNotChecked(pjV)) || ckConflictUnknown(pV)) {
            return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: ckAmbigText(pV, pjV), action: 'openpage' };
          }
          var rCkVo2 = (window.MirrorRustCore && typeof window.MirrorRustCore.parseCheckinResponse === 'function')
            ? window.MirrorRustCore.parseCheckinResponse('voapi', (pV && pV.status) || 0, (pV && pV.text) || '', st.quotaPerUnit || 500000) : null;
          if (pjV && pjV.code === 1) {
            var reSV = await voapiCkStats(st, cred);
            if (reSV && reSV.claimed) {
              markCheckinDone(st); saveStations();
              return { kind: 'already', text: '今日已领（无新进账）' };
            }
            return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: ckAmbigText(pV, pjV), action: 'openpage' };
          }
          if (rCkVo2 && rCkVo2.kind === 'already') {
            markCheckinDone(st); saveStations();
            return { kind: 'already', text: '今日已领（无新进账）' };
          }
          if ((rCkVo2 && rCkVo2.kind === 'done') || (pV && pV.status >= 200 && pV.status < 300 && pjV && pjV.code === 0)) {
            var voAmt2 = (rCkVo2 && rCkVo2.amount != null && Number(rCkVo2.amount) > 0) ? Number(rCkVo2.amount) : null;
            return await ckCreditedTail(st, before, 'voapi', voAmt2, { explicit: true });
          }
          return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: ckAmbigText(pV, pjV), action: 'openpage' };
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
                return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '已提交待确认·先核验状态，未证实未签不重提' };
              }
              if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
              if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
              var pVl = await ckApiFetch(st, auth.fetcher, base + '/api/user/check_in', { method: 'POST', headers: auth.headers, noResend: true, deadlineAt: opts && opts.deadlineAt, isAborted: opts && opts.isAborted });
              var evVl = await ckEvalStdPostRes(st, 'veloera', pVl, before, { useSession: true, markSubmitted: true, needLoginCheck: false });
              if (evVl && evVl._captchaFallback) {
                guardTsBefore = 0;
                if (opts && opts.noPageFallback) return { kind: 'verify', notSubmitted: true, text: '需打开签到页完成安全验证', action: 'verify' };
                return null;
              }
              if (evVl && !evVl._unmatched) return evVl;
              return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: ckAmbigText(pVl, evVl && evVl.pj), action: 'openpage' };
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
                return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '已提交待确认·先核验状态，未证实未签不重提' };
              }
              if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
              if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
              var pVf = await ckApiFetch(st, auth.fetcher, base + '/api/user/check_in', { method: 'POST', headers: auth.headers, noResend: true, deadlineAt: opts && opts.deadlineAt, isAborted: opts && opts.isAborted });
              var evVf = await ckEvalStdPostRes(st, 'veloera', pVf, before, { useSession: true, markSubmitted: true, needLoginCheck: false });
              if (evVf && evVf._captchaFallback) {
                guardTsBefore = 0;
                if (opts && opts.noPageFallback) return { kind: 'verify', notSubmitted: true, text: '需打开签到页完成安全验证', action: 'verify' };
                return null;
              }
              if (evVf && !evVf._unmatched) return evVf;
              return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: ckAmbigText(pVf, evVf && evVf.pj), action: 'openpage' };
            } else {
              var fkO = await tryNewApiForkCheckin(st, auth, base, before, opts);
              if (fkO) return fkO;
            }
          }
          if (useS && typeof wafShielded === 'function' && wafShielded(g)) {
            return null; /* GET 阶段命中人机盾未提交 POST，安全回落页面签到 */
          }
          if (useS && ckIsAuthDead(g)) {
            return { kind: 'expired', text: '登录已失效', action: 'login' };
          }
          if (useS && ckIsNonAuth403(g)) {
            return null; /* GET 状态接口非鉴权 403 且未提交 POST，安全回落页面签到 */
          }
          var gj = parseJsonSafe(g && g.text);
          if (g && g.ok && gj && gj.success !== false && gj.data && gj.data.enabled === false) {
            if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, 'GET /api/user/checkin 返回 enabled=false');
            saveStations();
            if (typeof isUserManualCheckinPage === 'function' && isUserManualCheckinPage(st)) return null;
            return ckSiteDisabledResult('签到状态接口返回未开启');
          }
          if (g && g.ok && gj && gj.success !== false && gj.data && gj.data.enabled !== false) {
            if (gj.data.enabled === true && typeof clearSiteCheckinDisabledBySite === 'function') clearSiteCheckinDisabledBySite(st);
            if (ckTodayClaimedFromData(gj.data, st) === true) {
              markCheckinDone(st); saveStations();
              return { kind: 'already', text: '今日已领（无新进账）' };
            }
            if (ckTodayClaimedFromData(gj.data, st) === false && typeof ckClearSubmitGuard === 'function') {
              ckClearSubmitGuard(st);
              guardTsBefore = 0;
            }
            if (ckGuardBlocks(st, opts)) {
              return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '已提交待确认·先核验状态，未证实未签不重提' };
            }
            if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，未发送签到请求', skipReason: 'deadline_or_aborted' };
            if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
            var pN = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { method: 'POST', headers: auth.headers, noResend: true, deadlineAt: opts && opts.deadlineAt, isAborted: opts && opts.isAborted });
            var evN2 = await ckEvalStdPostRes(st, 'newapi', pN, before, { useSession: useS, markSubmitted: true, needLoginCheck: false });
            if (evN2 && evN2._captchaFallback) {
              guardTsBefore = 0;
              if (opts && opts.noPageFallback) return { kind: 'verify', notSubmitted: true, text: '需打开签到页完成安全验证', action: 'verify' };
              return null;
            }
            if (evN2 && !evN2._unmatched) return evN2;
            var reGN = await ckApiFetch(st, auth.fetcher, base + '/api/user/checkin', { headers: auth.headers, timeoutMs: 5000 });
            var reGjN = parseJsonSafe(reGN && reGN.text);
            if (reGN && reGN.ok && reGjN && reGjN.success !== false && ckTodayClaimedFromData(reGjN.data, st) === true) {
              markCheckinDone(st); saveStations();
              return { kind: 'already', text: '今日已领（无新进账）' };
            }
            return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: ckAmbigText(pN, evN2 && evN2.pj), action: 'openpage' };
          }
        }
      }
    } catch (e) {
      typeof diagSwallow === 'function' && diagSwallow('04:3404', e);
      var guardTsCatch = (typeof ckSubmitGuardTs === 'function') ? ckSubmitGuardTs(st) : 0;
      if (guardTsCatch > guardTsBefore) {
        return { kind: 'unconfirmed', submitted: true, ambiguous: true,
          text: '接口签到异常·可能已提交，已只查状态未回落页面防双提', action: 'openpage' };
      }
    }
    var guardTsAfter = (typeof ckSubmitGuardTs === 'function') ? ckSubmitGuardTs(st) : 0;
    if (guardTsAfter > guardTsBefore) {
      return { kind: 'unconfirmed', submitted: true, ambiguous: true,
        text: '接口签到结果不明确·可能已提交，已只查状态未回落页面防双提', action: 'openpage' };
    }
    return null;
  }
  /* 路径失效自动重学：学到的按钮/锚点/步骤/frame 失效且明确未提交时，
     清 learned 配置同轮走通用发现重试一次；通用成功则把新按钮字眼
     重新学回。手填/点选配置不自动删（只明示失效）。通用结果非终局
     （人机/验证）时恢复旧 learned，防瞬时故障误删。 */
  /* 重学重试采纳判定：重试只要已点击/已提交/ambiguous，结果原样
     采纳并保留守卫，绝不回落 manual/API/relay 双提；只有明确未
     提交的非终局（人机 verify/失败）才恢复旧 learned 配置。 */
  /* cancelled/session-switched 无 preClick 证据 = 可能已点击提交，
     按 ambiguous 采纳不清守卫，绝不降级 manual/API/relay 双提；
     只有原生明确 preClick（排队未执行）才算明确未提交。 */
  function ckCancelledAmbiguous(r) {
    return !!(r && (r.cancelled || r.sessionSwitched) && !r.preClick);
  }
  function ckRelearnAdoptDecision(retry) {
    if (!retry) return 'restore';
    if (ckCancelledAmbiguous(retry)) return 'adopt';
    if (retry.clicked || retry.submitted || retry.ambiguous) return 'adopt';
    if (retry.kind === 'done' || retry.kind === 'already') return 'adopt';
    if (retry.kind === 'manual' && retry.notSubmitted) return 'adopt';
    return 'restore';
  }
  async function ckRelearnGenericOnce(st, url, before, opts) {
    if (!st || (opts && opts._relearned)) return null;
    var learnedBtn = st.ckBtnTextSrc === 'learned';
    var learnedAnchor = st.ckAnchorKwSrc === 'learned';
    if (!learnedBtn && !learnedAnchor) return null;
    var backup = {
      ckBtnSelector: st.ckBtnSelector, ckBtnText: st.ckBtnText, ckBtnTextSrc: st.ckBtnTextSrc,
      ckBtnAnchor: st.ckBtnAnchor, ckAnchorKwSrc: st.ckAnchorKwSrc,
      ckSteps: st.ckSteps, ckFramePath: st.ckFramePath
    };
    if (learnedBtn) { delete st.ckBtnSelector; delete st.ckBtnText; delete st.ckBtnTextSrc; }
    if (learnedAnchor) { delete st.ckBtnAnchor; delete st.ckAnchorKwSrc; }
    delete st.ckSteps; delete st.ckFramePath;
    saveStations();
    var retry = await ckPageAct(st, url, before, Object.assign({}, opts || {}, { _relearned: 1, allowVisibleRelay: false }));
    if (ckRelearnAdoptDecision(retry) === 'adopt'
        && retry.kind !== 'done' && retry.kind !== 'already'
        && !(retry.kind === 'manual' && retry.notSubmitted)) {
      /* 已点击/已提交/ambiguous：原样采纳判定，强制 submitted+ambiguous
         保留守卫；kind=manual 的已点击结果改 unconfirmed，调用方绝不
         回落 manual/API/前台 relay 双提。旧 learned 已失效不恢复，
         通用按钮字眼学回（有则），下次守卫门先核状态。 */
      retry.submitted = true;
      retry.ambiguous = true;
      delete retry.notSubmitted;
      if (retry.kind === 'manual' || retry.kind === 'fail' || retry.kind === 'skip') retry.kind = 'unconfirmed';
      if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
      var adoptBtnTxt = String(retry.btnText || '').trim().slice(0, 40);
      if (adoptBtnTxt && !/^(page-text|disabled-btn|quota-zero)$/.test(adoptBtnTxt)) {
        st.ckBtnText = adoptBtnTxt;
        st.ckBtnTextSrc = 'learned';
      }
      saveStations();
      retry.text = String(retry.text || '已点击但未确认签到成功 · 请核对余额/流水')
        + ' · 签到路径已自动重学（已提交待确认，不重复提交）';
      return retry;
    }
    if (retry && (retry.kind === 'done' || retry.kind === 'already')) {
      /* 通用发现成功：把新按钮字眼学回 learned，下次直接复用 */
      var newBtnTxt = String(retry.btnText || '').trim().slice(0, 40);
      if (newBtnTxt && !/^(page-text|disabled-btn|quota-zero)$/.test(newBtnTxt)) {
        st.ckBtnText = newBtnTxt;
        st.ckBtnTextSrc = 'learned';
        saveStations();
      }
      delete st.ckLearnedStaleAt; saveStations();
      retry.text = String(retry.text || '') + ' · 签到路径已自动重学';
      return retry;
    }
    if (retry && retry.kind === 'manual' && retry.notSubmitted) {
      /* P1 已学失效提示机制：落失效戳，设置页横幅持续提示重学，
         重新学回（saveTaught/重学成功）时清除；无学到时间戳的存量
         不做年龄过期，避免误废仍可用的已学路径 */
      st.ckLearnedStaleAt = Date.now();
      saveStations();
      retry.text = '原签到路径已失效且通用发现未找到按钮 · 请打开签到页手动点一次，App 会重新记住路径';
      return retry;
    }
    /* 非终局：恢复旧 learned 配置，不误删 */
    Object.keys(backup).forEach(function (k) {
      if (backup[k] === undefined) delete st[k]; else st[k] = backup[k];
    });
    saveStations();
    return null;
  }
  async function ckPageAct(st, url, before, opts) {
    if (!hasWebAct()) return null;
    if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，未执行页面签到', skipReason: 'deadline_or_aborted' };
    url = sameOriginUrlResolve(st, url);
    if (!url) return { kind: 'manual', text: '签到页不在本站域名，已拦截', action: 'openpage' };
    var gateP = await ckGuardGate(st, opts);
    if (gateP) return gateP;
    /* Phase2 页面原语真驱动：站型包 hint 与用户 buildCkHint 合并（用户优先） */
    var btnHint = (typeof spHintForStation === 'function' && st.pluginId)
      ? spHintForStation(st) : buildCkHint(st);
    /* spUnsupported 下沉直达路径：含未支持原语显式 manual 未提交，
       不落守卫、不进 ACT（ACT_JS 内另有同口径拦截兜底）。 */
    if (btnHint && Array.isArray(btnHint.spUnsupported) && btnHint.spUnsupported.length) {
      return { kind: 'manual', notSubmitted: true, unsupported: btnHint.spUnsupported.slice(),
               text: '站型包页面原语 ' + btnHint.spUnsupported.join('/') + ' 未支持，未提交，请手动签到',
               action: 'openpage' };
    }
    /* 守卫落标后移（P0-1）：排队期（JS 门最长 180s + origin lock
       45s）根本没点击，旧版进门前落标，排队中杀进程/等锁超时都
       残留守卫全天 hold。改为拿到槽+同源锁、webActNative 发出前
       一行落标（仍 write-ahead 防杀进程双提）；发出前抛错
       （origin_lock_timeout/会话同步失败）明确未提交，清自己那标
       返 fail/preClick/notSubmitted 允许降级接口；发出后抛错结果
       未知，保留守卫 unconfirmed 不降级。 */
    var guardTsMine = 0;
    var nativeSent = false;
    var res;
    try {
      res = await withWebActSlot(function () {
        return withOriginWebLock(siteOrigin(st), async function () {
          await prepareAccountWebRequest(st);
          if (typeof ckMarkSubmitted === 'function') guardTsMine = ckMarkSubmitted(st) || 0;
          nativeSent = true;
          return await webActNative(url, btnHint, {
            _hasSlot: true,
            isAborted: function () { return ckIsAbortedNow(opts); }
          });
        });
      }, { isAborted: function () { return ckIsAbortedNow(opts); } });
    } catch (eAct) {
      typeof diagSwallow === 'function' && diagSwallow('04:ckPageAct', eAct);
      if (!nativeSent) {
        if (guardTsMine && typeof ckClearSubmitGuardIf === 'function') ckClearSubmitGuardIf(st, guardTsMine);
        var actErr = String((eAct && eAct.message) || eAct || '');
        return { kind: 'fail', preClick: true, notSubmitted: true,
          text: /origin_lock_timeout/.test(actErr) ? '同站任务繁忙超时（未提交）'
            : '自动签到未启动 · ' + actErr.slice(0, 28), action: 'openpage' };
      }
      if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
      return { kind: 'unconfirmed', submitted: true, ambiguous: true,
        text: '自动签到异常·结果未知，先核验状态未重提', action: 'openpage' };
    }
    /* 守卫只在已实际提交或注入后结果未知时落；原生明确 preClick（排队过期/
       队列满/后台占用/加载失败或未注入超时）= 明确未点击，清守卫并透出真实原因 */
    var preClickNotSubmitted = !!(res && res.preClick && !res.clicked);
    var unknownRes = !res || (!preClickNotSubmitted && (!!(res.error || res.timeout) || ckCancelledAmbiguous(res)));
    var authRejectedOnPage = !!(res && res.needLogin);
    if (!authRejectedOnPage && ckGuardActionForOutcome({ clicked: !!(res && res.clicked),
        netHits: res ? res.netHits : null, unknown: unknownRes }) === 'mark') {
      if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
    } else if (guardTsMine && typeof ckClearSubmitGuardIf === 'function') {
      /* 鉴权被拒(401/跳登录页)说明服务端明确未受理，清自己落的守卫允许重试 */
      ckClearSubmitGuardIf(st, guardTsMine);
    }
    if (!res) {
      /* 结果未知（非取消）：守卫已按 unknown 落标，不 resume 重提。 */
      return { kind: 'unconfirmed', submitted: true, ambiguous: true,
        text: '自动签到结果未知·先核验状态，未证实未签不重提', action: 'openpage' };
    }
    if (res.cancelled) {
      /* preClick=排队未执行明确未提交；无此证据（活跃槽被取消/会话
         切换）可能已点击，按 ambiguous 保留守卫不降级双提。 */
      if (res.preClick && !res.clicked) {
        return { kind: 'skip', cancelled: true, preClick: true, notSubmitted: true, text: '已停止' };
      }
      return { kind: 'unconfirmed', cancelled: true,
        sessionSwitched: /session switched/i.test(String(res.error || '')),
        submitted: true, ambiguous: true,
        text: '签到执行被取消/会话切换·结果未知，先核验状态未重提', action: 'openpage' };
    }
    if (res.error || res.timeout) {
      if (preClickNotSubmitted) {
        var preErr = String(res.error || (res.timeout ? 'load timeout' : ''));
        var preTxt = /queue[_ ]timeout|queue[_ ]full/i.test(preErr) ? '签到队列繁忙超时（未提交）'
          : (/bg page exec busy/i.test(preErr) ? '后台任务正占用该站（未提交）'
          : (/load timeout/i.test(preErr) ? '签到页加载超时（未提交）'
          : (/load failed|act load failed|render process gone|act eval failed/i.test(preErr) ? '签到页加载失败（未提交）'
          : (/app_locked/i.test(preErr) ? '应用已锁定，未执行签到'
          : ('自动签到未启动 · ' + preErr.slice(0, 28))))));
        return { kind: 'fail', preClick: true, notSubmitted: true,
          text: preTxt, action: 'openpage' };
      }
      return { kind: 'unconfirmed', submitted: true, ambiguous: true,
        text: '自动签到超时或异常·结果未知，先核验状态未重提', action: 'openpage' };
    }
    if (res.needLogin) {
      if (!(opts && opts._lsForceRetried) && !ckIsAbortedNow(opts)) {
        var freshLsC = typeof getFreshCredForCk === 'function' ? getFreshCredForCk(st) : (getCred(st) || {});
        if (stationFamily(st) === 'sub2' && typeof sub2RefreshCredForCk === 'function') {
          try {
            if (await sub2RefreshCredForCk(st, freshLsC, true)) {
              freshLsC = typeof getFreshCredForCk === 'function' ? getFreshCredForCk(st) : (getCred(st) || {});
            }
          } catch (eSubPgR) { typeof diagSwallow === 'function' && diagSwallow('04:ckPageAct:sub2Ref', eSubPgR); }
        }
        if (hasSessionCred(freshLsC) && typeof syncAcctWebStorage === 'function') {
          try {
            if (typeof invalidateAcctLsSyncCache === 'function') invalidateAcctLsSyncCache(siteOrigin(st), acctKeyOf(st));
            var syncedRetry = await syncAcctWebStorage(st, freshLsC, { forceSync: true });
            if (syncedRetry !== false) {
              ckDiagLog(st, 'page-needLogin-force-ls-resync-retry clicked=' + !!res.clicked + ' url=' + String(res.url || url || ''));
              return await ckPageAct(st, url, before, Object.assign({}, opts || {}, { _lsForceRetried: true }));
            }
          } catch (eLsR) { typeof diagSwallow === 'function' && diagSwallow('04:ckPageAct:lsRetry', eLsR); }
        }
      }
      var pageExpInfo = String(res.text || (res.url ? ('页面跳转 ' + res.url) : '') || '').trim();
      return { kind: 'expired', submitted: false,
        text: '登录已失效', info: pageExpInfo ? pageExpInfo.slice(0, 80) : '', action: 'login' };
    }
    if (res.needRegion && !res.clicked) {
      var relearnR = await ckRelearnGenericOnce(st, url, before, opts);
      if (relearnR) return relearnR;
      if (opts && opts.allowVisibleRelay && hasWebBridge()) {
        return await runVisibleCheckinRelayMarked(st, url, before, { fromPageAct: true });
      }
      return { kind: 'manual', notSubmitted: true, needRegion: true,
        text: String(res.text || '没找到签到按钮，请圈出点击区域'), action: 'openpage' };
    }
    if (res.cardOnly && !res.clicked) {
      return { kind: 'manual', notSubmitted: true,
        text: '命中卡片·未定位按钮，请手动点击签到按钮（候选词以你的自定义为准，内置词仅弱参考）', action: 'openpage' };
    }
    var relayUrl = (res.href && /^https?:\/\//i.test(res.href)) ? res.href : url;
    if (res.challenge) {
      if (res.clicked) {
        return { kind: 'unconfirmed', submitted: true, ambiguous: true,
          text: '已点击但撞安全验证 · 签到未确认，先核验状态不重提', action: 'openpage' };
      }
      if (opts && opts.allowVisibleRelay && hasWebBridge()) {
        return await runVisibleCheckinRelayMarked(st, relayUrl, before, { fromPageAct: true });
      }
      return { kind: 'verify', notSubmitted: true, resumeOk: true, text: '需打开签到页自动过验证', action: 'verify', verifyUrl: relayUrl };
    }
    var chTag = fmtChTag(res);
    if (res.netErr && !res.netOk && !res.already && !res.netAlready) {
      if (/turnstile|captcha|安全验证|人机/i.test(String(res.netErr))) {
        if (!res.clicked && opts && opts.allowVisibleRelay && hasWebBridge()) {
          return await runVisibleCheckinRelayMarked(st, relayUrl, before, { fromPageAct: true });
        }
        if (res.clicked) {
          return { kind: 'unconfirmed', submitted: true, ambiguous: true,
            text: '已点击但撞安全验证 · 签到未确认，先核验状态不重提', action: 'openpage' };
        }
        return { kind: 'verify', notSubmitted: true, resumeOk: true, text: '需打开签到页自动过验证', action: 'verify', verifyUrl: relayUrl };
      }
      return { kind: res.clicked ? 'unconfirmed' : 'fail', submitted: !!res.clicked,
        notSubmitted: !res.clicked,
        text: '签到失败 · ' + String(res.netErr).slice(0, 28), action: 'openpage' };
    }
    if (res && res.pagePoints != null && isFinite(Number(res.pagePoints)) && Number(res.pagePoints) >= 0) {
      st.live = Object.assign({ balance: null, updatedAt: Date.now() }, st.live || {}, {
        points: Number(res.pagePoints), pointsAt: Date.now()
      });
      if (st._parentSt && st._parentSt !== st && (!st._acctId || st._parentSt.activeAcctId === st._acctId)) {
        st._parentSt.live = Object.assign({ balance: null, updatedAt: Date.now() }, st._parentSt.live || {}, {
          points: Number(res.pagePoints), pointsAt: Date.now()
        });
      }
      saveStations();
    }
    var realPageTxt = fmtPageRealStatus(res);
    if (res.strongAlready && !res.clicked && res.btnEnabled !== true && !isReloginCk(st)) {
      /* 手动已签强证据同步：官网/App 手动签后自动变已签。流水能读到
         就记金额，读不到也不挡落戳（强文案+无可点钮已是强证据）；
         重登型除外，仍只认 delta/流水/OAuth 回调。 */
      var logStrong = await verifyReloginCheckinLog(st, { maxPages: 1, pageSize: 20, timeoutMs: 2500, skipRefresh: true });
      if (logStrong && logStrong.found && logStrong.amount != null && logStrong.amount > 0) {
        recordCkIncome(st, logStrong.amount, 'page_log');
      }
      markCheckinDone(st); saveStations();
      return { kind: 'already', text: '今日已签到（已同步）' + chTag };
    }
    if (res.alreadyHint && !res.clicked) {
      var logEvP = await verifyReloginCheckinLog(st);
      if (logEvP && logEvP.found) {
        if (logEvP.amount != null && logEvP.amount > 0) recordCkIncome(st, logEvP.amount, 'page_log');
        markCheckinDone(st); saveStations();
        return { kind: 'already', text: '流水已核实今日已签到' + chTag };
      }
      return { kind: 'unconfirmed', notSubmitted: true, text: realPageTxt ? ('页面提示：' + realPageTxt) : '页面文案提示已签但未核实到流水 · 签到未确认，请打开页面确认', action: 'openpage' };
    }
    if ((res.already || res.netAlready) && !res.clicked) {
      if (res.text === 'page-text') {
        return { kind: 'manual', notSubmitted: true, text: realPageTxt ? ('页面提示：' + realPageTxt) : '未找到可点按钮 · 请手动点击签到按钮（候选词以你的自定义为准，内置词仅弱参考）', action: 'openpage' };
      }
      /* 按钮文案/额度为零等页面信号不落戳：流水核实才算已签 */
      var logPage = await ckConfirmAlreadyByLog(st, 'page_log');
      if (logPage) { logPage.text += chTag; return logPage; }
      return { kind: 'unconfirmed', notSubmitted: true, text: realPageTxt ? ('页面提示：' + realPageTxt) : '页面文案提示已签但未核实到流水 · 签到未确认，请打开页面确认', action: 'openpage' };
    }
    if (res.clicked) {
      var pPtsFast = (res.netOk === true && !res.netErr && !res.chErr && res.netPts != null && Number(res.netPts) > 0)
        ? Number(res.netPts) : null;
      if (pPtsFast && pPtsFast > 0) {
        var _dropNotePPts = res.chPassed ? dropLearnedCkApiAfterChallenge(st) : '';
        if (!res.chPassed && res.netReq) saveRecordedCkApi(st, res.netReq);
        recordCkIncome(st, pPtsFast, 'page', null, { forcePoints: true });
        markCheckinDone(st); saveStations();
        schedulePostCheckinBalanceSync(st);
        return { kind: 'done', btnText: res.text || '', amtSrc: 'api', chPassed: !!res.chPassed, chMs: res.chMs || 0,
          text: ('签到成功 +' + fmtNum(pPtsFast, Math.abs(pPtsFast - Math.round(pPtsFast)) < 0.005 ? 0 : 2, '', ' 积分')) + chTag + _dropNotePPts };
      }
      var pAmtFast = (res.netOk === true && res.netAmtExplicit === true && !res.netErr && !res.chErr)
        ? ((res.netQuota != null && res.netQuota > 0) ? (res.netQuota / (st.quotaPerUnit || 500000))
          : ((res.netAmt != null && res.netAmt > 0) ? res.netAmt : null))
        : null;
      if (pAmtFast && pAmtFast > 0) {
        var _dropNotePFast = res.chPassed ? dropLearnedCkApiAfterChallenge(st) : '';
        if (!res.chPassed && res.netReq) saveRecordedCkApi(st, res.netReq);
        recordCkIncome(st, pAmtFast, 'page');
        markCheckinDone(st); saveStations();
        schedulePostCheckinBalanceSync(st);
        return { kind: 'done', btnText: res.text || '', amtSrc: 'api', chPassed: !!res.chPassed, chMs: res.chMs || 0,
          text: ('签到成功 ' + fmtMoneyDelta(st, pAmtFast) + '（余额稍后同步）') + chTag + _dropNotePFast };
      }
      var v = await verifyBalanceCredited(st, before, { wait1: 160, wait2: 650, wait3: 1200 });
      if (v.rr === 'needlogin') return { kind: 'expired', text: '登录已失效', action: 'login' };
      if (v.credited) {
        var _dropNoteP = res.chPassed ? dropLearnedCkApiAfterChallenge(st) : '';
        if (!res.chPassed && res.netReq) saveRecordedCkApi(st, res.netReq);
        recordCkIncome(st, v.delta, 'page');
        markCheckinDone(st); saveStations();
        return { kind: 'done', btnText: res.text || '', amtSrc: 'delta', chPassed: !!res.chPassed, chMs: res.chMs || 0,
          text: '签到成功 ' + fmtMoneyDelta(st, v.delta) + chTag + _dropNoteP };
      }
      if ((res.netAlready || res.already) && !res.netOk && !res.successHint) {
        if (res.netAlready && ckClaimedText(res.text)) {
          markCheckinDone(st); saveStations();
          return { kind: 'already', text: '今日已领（无新进账）' + chTag };
        }
        var logPage2 = await ckConfirmAlreadyByLog(st, 'page_log');
        if (logPage2) { logPage2.text += chTag; return logPage2; }
        return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '页面文案提示已签但未核实到流水 · 签到未确认', action: 'openpage' };
      }
      if (res.netOk || res.successHint) {
        var _dropNoteP2 = res.chPassed ? dropLearnedCkApiAfterChallenge(st) : '';
        if (!res.chPassed && res.netReq) saveRecordedCkApi(st, res.netReq);
        var pAmt = (res.netQuota != null && res.netQuota > 0) ? (res.netQuota / (st.quotaPerUnit || 500000))
          : ((res.netAmt != null && res.netAmt > 0) ? res.netAmt : null);
        if (!pAmt) {
          if (!isReloginCk(st) && (checkinToday(st) || (typeof syncCheckinStatusReadOnlyOnRefresh === 'function' && await syncCheckinStatusReadOnlyOnRefresh(st, { manualRefresh: true, ignoreBusy: true, allowPagePeek: false })))) {
            markCheckinDone(st); saveStations();
            return { kind: 'done', btnText: res.text || '', amtSrc: 'status', chPassed: !!res.chPassed, chMs: res.chMs || 0,
              text: '签到成功（状态已核实）' + chTag + _dropNoteP2 };
          }
          return { kind: 'unconfirmed', submitted: true, ambiguous: true, chPassed: !!res.chPassed, text: '已点击但未见进账或金额回执 · 签到未确认' + _dropNoteP2, action: 'openpage' };
        }
        recordCkIncome(st, pAmt, 'page');
        markCheckinDone(st); saveStations();
        return { kind: 'done', btnText: res.text || '', amtSrc: 'api', chPassed: !!res.chPassed, chMs: res.chMs || 0,
          text: ('签到成功 ' + fmtMoneyDelta(st, pAmt) + '（余额稍后同步）') + chTag + _dropNoteP2 };
      }
      /* 已点击无论 netHits/人机信号都不 resume 重提：守卫已落，
         下次由守卫门核状态（证实未签才续跑）。 */
      return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: '已点击但未确认签到成功 · 请核对余额/流水', action: 'openpage' };
    }
    if (st.ckFound && st.ckFound.kind === 'page' && st.ckFound.url === url) {
      st.ckFound = null;
      saveStations();
    }
    var relearnM = await ckRelearnGenericOnce(st, url, before, opts);
    if (relearnM) return relearnM;
    return { kind: 'manual', notSubmitted: true, text: realPageTxt ? ('页面提示：' + realPageTxt) : '未找到签到入口 · 请手动点击签到按钮（候选词以你的自定义为准，内置词仅弱参考）或在详情页设置签到页', action: 'openpage' };
  }


  /* 离屏优先判定（AIcodex 回归修复）：ckNeedVisible 只是历史提示
     （某次前台过盾成功学到的），不是硬性前台要求——旧版批量签到
     见它就跳过离屏直接排前台，以前能后台静默的站被永久打回前台。
     现在永远先离屏 ckPageAct；只有明确未提交的 verify/manual
     才允许前台兜底；已提交 unconfirmed 绝不前台重提。 */
  function ckPageNextStep(res, allowVisibleRelay) {
    if (!res || res.relayed) return 'return';
    if ((res.kind === 'verify' || res.kind === 'manual') && res.notSubmitted && !res.submitted) {
      if (allowVisibleRelay) return 'relay';
      return res.kind === 'verify' ? 'verify' : 'return';
    }
    return 'return';
  }
  async function ckPageOffscreenFirst(st, pageUrl, before, opts) {
    var pageRes = await ckPageAct(st, pageUrl, before, opts);
    if (pageRes && (pageRes.kind === 'done' || pageRes.kind === 'already')) {
      /* 离屏已能签：清掉历史前台标记，恢复后台静默 */
      if (st.ckNeedVisible) { delete st.ckNeedVisible; delete st.ckNeedVisibleSrc; if (st._parentSt) { delete st._parentSt.ckNeedVisible; delete st._parentSt.ckNeedVisibleSrc; } saveStations(); }
      pageRes.method = pageRes.method || 'page';
      return pageRes;
    }
    var step = ckPageNextStep(pageRes, !!(opts && opts.allowVisibleRelay) && hasWebBridge());
    if (step === 'relay') {
      var relayRes = await runVisibleCheckinRelayMarked(st, (pageRes && pageRes.verifyUrl) || pageUrl, before);
      if (relayRes) relayRes.method = relayRes.method || 'visible';
      return relayRes || pageRes;
    }
    if (pageRes) pageRes.method = pageRes.method || 'page';
    return pageRes;
  }
  /* 拥堵证据重试判定：余额/流水读数拥堵（net/429/5xx/WAF）时只
     重试读数，绝不重复 OAuth 重登（GitHub 有限流、重复登录还可能
     触发再授权）；最多 2 次退避重试，失效不重试。 */
  function ckEvidenceRetryDecision(o) {
    o = o || {};
    if ((o.attempt || 0) >= 2) return false;
    if (o.rr === 'needlogin' || o.rr === 'skip') return false;
    /* rr 真实取值只有 ok/needlogin/error/skip（refreshStation 口径）：
       error=读数失败（拥堵/网络/WAF 混在内）只重试读数；旧 net/waf/
       timeout 是死判定已清。 */
    return !!(o.logCongested || o.rr === 'error');
  }
  /* OAuth checked_in 戳必须绑定账号键：同站多账号共享 station 对象，
     无绑定戳会被副号 runner 继承假报已签。旧无绑定戳一律不可信。 */
  function oauthCheckedInFor(st, acctKey, dayStr) {
    return !!(st && acctKey && st._oauthCheckedInDay === dayStr
      && st._oauthCheckedInAcct && st._oauthCheckedInAcct === acctKey);
  }
  /* 进账未核实文案按具体原因拆：读数拥堵 / 已读通未见进账 / 会话未稳，
     不再一句「未核实」让用户猜（freegg/AgentRouter 共用）。 */
  function ckReloginEvidenceText(ev, prefix) {
    ev = ev || {};
    var head = prefix || '已重登';
    if (ev.rr === 'needlogin') return head + '但会话未稳、余额读不到 · 签到未确认，稍后只查状态不重复登录';
    if (ev.congested || ev.rr === 'error') return head + '，余额/流水读数拥堵未核实到进账 · 签到未确认，稍后只查状态不重复登录';
    return head + '，余额已读通但未见进账/流水（可能今日已领或延迟到账）· 签到未确认，稍后只查状态';
  }
  /* 重登/首登后进账证据统一核实：delta → 流水 → OAuth 回调
     checked_in（本次登录回执，AgentRouter 重登即签到的 quota
     证据）；拥堵时有界重试读数。无证据不假报。 */
  function ckReloginFastEvidence(beforeBal, curBal, oauthHit) {
    if (beforeBal != null && curBal != null && isFinite(Number(beforeBal)) && isFinite(Number(curBal))) {
      var d0 = Number(curBal) - Number(beforeBal);
      if (d0 > 0.0001) return { hit: true, via: 'delta', delta: d0 };
    }
    if (oauthHit) return { hit: true, via: 'oauth_callback' };
    return { hit: false, via: 'none' };
  }
  window.ckReloginFastEvidence = ckReloginFastEvidence;

  async function ckVerifyReloginEvidence(st, before, opts) {
    opts = opts || {};
    /* 0ms 快路径：autoReloginStation 刚刷新过最新余额，已涨额或 OAuth 回调确认则免空等直接落账 */
    var oauthHit0 = oauthCheckedInFor(st, acctKeyOf(st), stationTodayStr(st));
    var fastEv = ckReloginFastEvidence(before, readLiveBal(st), oauthHit0);
    if (fastEv.hit && fastEv.via === 'delta') {
      return { credited: true, delta: fastEv.delta, rr: 'ok', via: 'delta' };
    }
    if (fastEv.hit && fastEv.via === 'oauth_callback') {
      delete st._oauthCheckedInDay; delete st._oauthCheckedInAcct;
      return { credited: false, oauthCheckedIn: true, rr: 'ok', via: 'oauth_callback' };
    }
    /* 未立即见涨额时：1 轮轻量余额复查与第 1 页流水只读查询并发，省去 4-8s 串行等待 */
    var parRes = await Promise.all([
      verifyBalanceCredited(st, before, opts.waits || { wait1: 280, wait2: 900 }),
      verifyReloginCheckinLog(st, { maxPages: 1, pageSize: 30, timeoutMs: 4000, skipRefresh: true }).catch(function () { return null; })
    ]);
    var v = parRes[0] || { credited: false, rr: 'ok' };
    var logEv0 = parRes[1];
    if (v.credited) return { credited: true, delta: v.delta, rr: v.rr, via: 'delta' };
    if (logEv0 && logEv0.found) return { credited: false, log: logEv0, rr: v.rr, via: 'log' };
    if (oauthCheckedInFor(st, acctKeyOf(st), stationTodayStr(st))) {
      delete st._oauthCheckedInDay; delete st._oauthCheckedInAcct;
      return { credited: false, oauthCheckedIn: true, rr: v.rr, via: 'oauth_callback' };
    }
    var congested = !!(logEv0 && logEv0.congested);
    if (!ckEvidenceRetryDecision({ rr: v.rr, logCongested: congested, attempt: 0 })) {
      return { credited: false, rr: v.rr, congested: congested, via: 'none' };
    }
    for (var attempt = 1; attempt < 3; attempt++) {
      await sleepMs(attempt === 1 ? 1200 : 2400);
      var rPair = await Promise.all([
        verifyBalanceCredited(st, before, { wait1: 200, wait2: 700 }),
        verifyReloginCheckinLog(st, { maxPages: 2, pageSize: 30, timeoutMs: 5000, skipRefresh: true }).catch(function () { return null; })
      ]);
      v = rPair[0] || { credited: false, rr: 'ok' };
      var logEv = rPair[1];
      if (v.credited) return { credited: true, delta: v.delta, rr: v.rr, via: 'delta' };
      if (logEv && logEv.found) return { credited: false, log: logEv, rr: v.rr, via: 'log' };
      congested = !!(logEv && logEv.congested);
      if (!ckEvidenceRetryDecision({ rr: v.rr, logCongested: congested, attempt: attempt })) {
        return { credited: false, rr: v.rr, congested: congested, via: 'none' };
      }
    }
    return { credited: false, rr: v.rr, congested: true, via: 'none' };
  }

  /* 核验 AgentRouter / NewAPI 今日真实签到流水（type=4 且含 签到/check-in）
     P1 修复：先刷新会话并带 webAccessToken；分页查（消费多时签到行不在
     第一页）；查询窗口按站时钟偏移折算、逐行校验行时间属本站今日；
     币种与站显示币种不一致时只认已签不记金额（¥ 不按美元记）；
     同一行流水同日只记一次（防重复记账累加）。 */
  async function verifyReloginCheckinLog(st, opts) {
    opts = opts || {};
    var maxPages = Math.max(1, Math.min(5, Number(opts.maxPages) || 5));
    var pageSize = Math.max(10, Math.min(50, Number(opts.pageSize) || 50));
    var reqTo = Math.max(2000, Math.min(12000, Number(opts.timeoutMs) || 8000));
    try {
      var org = siteOrigin(st);
      if (!org) return null;
      var fetcher = stationFetcher(st, { skipCheckinMark: true });
      if (!opts.skipRefresh && typeof refreshNewApiSession === 'function') {
        try { await refreshNewApiSession(st, getCred(st) || {}, org, fetcher); } catch (eRef) { typeof diagSwallow === 'function' && diagSwallow('04:3534', eRef); }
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
      for (var page = 1; page <= maxPages; page++) {
        var url = org + '/api/log/self?p=' + page + '&page_size=' + pageSize + '&type=0&start_timestamp=' + queryFrom + '&end_timestamp=' + toSec;
        var r = await fetcher(url, { headers: hd, timeoutMs: reqTo });
        if (r && (r.status === 404 || r.status === 405)) return { found: false, absent: true };
        if (!r || !r.ok || wafShielded(r)) return page === 1 ? { found: false, congested: true } : { found: false };
        var j = parseJsonSafe(r.text || '');
        if (!j || j.success === false) return page === 1 ? { found: false, congested: true } : { found: false };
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
        if (items.length < pageSize) return { found: false };
        if (oldestSec != null && oldestSec < queryFrom) return { found: false };
      }
      return { found: false };
    } catch (e) {
      return { found: false, congested: true };
    }
  }

  /* 重登签到单枪（正式签到与显式检测共用同一条链）：全局串行门、
     事前备份/失败回滚、静默重登、证据核实（delta/流水/checked_in
     绑账号）全在此，检测不再另写一条假链。调用方负责冷却/等待门。 */
  async function runReloginCheckinOnce(st, opts) {
  return await runWithReloginCkLock(async function () {
    if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已取消，未重登', skipReason: 'deadline_or_aborted' };
    /* 锁内中途已签预检（防重复发额度）：排队等锁期间前一枪/官网
       手动签可能已落 witness，或流水已有今日签到行——进锁后先核
       证据，已签直接 already 返回，绝不再走 prepareCleanRelogin+
       OAuth 重复登录。调用方事前核过不算数，锁内状态才是准的。 */
    if (checkinToday(st) && st.ckWitnessDay === stationTodayStr(st)) {
      delete st.ckReloginUnconfirmedAt;
      return { kind: 'already', reloginOk: true, noRelogin: true, amtSrc: 'confirmed', text: '今日已签到（本机今日已核实），未重复重登' };
    }
    var credPre = getCred(st) || {};
    if (hasSessionCred(credPre)) {
      /* 事前预检并行化：刷余额与查第 1 页今日流水同时发起，省 1-3s */
      var preRes = await Promise.all([
        refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true }).catch(function (e) { typeof diagSwallow === 'function' && diagSwallow('04:3636', e); return null; }),
        verifyReloginCheckinLog(st, { maxPages: 1, pageSize: 30, timeoutMs: 3500, skipRefresh: true }).catch(function () { return null; })
      ]);
      var logPre = preRes[1];
      if (logPre && logPre.found) {
        if (logPre.amount != null && logPre.amount > 0) recordCkIncome(st, logPre.amount, 'relogin_log');
        st.ckWitnessDay = stationTodayStr(st);
        markCheckinDone(st); saveStations();
        return { kind: 'already', reloginOk: true, noRelogin: true, amtSrc: 'confirmed',
          text: '流水已核实今日已签到' + (logPre.amount != null && logPre.amount > 0 ? (' ' + fmtMoneyDelta(st, logPre.amount)) : '') + '，未重复重登' };
      }
    }
    var beforeA = readLiveBal(st);
    var hadSessA = hasSessionCred(getCred(st) || {});
    var credBackupA = hadSessA ? Object.assign({}, getCred(st) || {}) : null;
    if (hadSessA) {
      try { saveNativeAcctSession(st); } catch (eBkA) { typeof diagSwallow === 'function' && diagSwallow('04:3642', eBkA); }
      try { if (typeof saveNativeAcctLsSnapshot === 'function') saveNativeAcctLsSnapshot(st, credBackupA); } catch (eBkAL) { typeof diagSwallow === 'function' && diagSwallow('04:3643', eBkAL); }
    }
    var lrA = null;
    /* 重登型签到必须真退出重登（soft 不登出，freegg 不发首登额） */
    var prepared = await withOriginWebLock(siteOrigin(st), async function () {
      if (ckIsAbortedNow(opts)) return false;
      await prepareCleanRelogin(st, { soft: false });
      return true;
    });
    if (!prepared) return { kind: 'skip', text: '已取消，未重登', skipReason: 'deadline_or_aborted' };
    if (st.reloginMode === 'password' && st.hasPw && hasWebLoginPw()) {
      lrA = await pwReloginStation(st, { cleanRelogin: true, preserveSession: false, preserveBackup: hadSessA, alreadyPrepared: true });
    } else {
      lrA = await autoReloginStation(st, { cleanRelogin: true, preserveSession: false, preserveBackup: hadSessA, alreadyPrepared: true });
    }
    /* 失败退避：不再 900ms 立即重试第二枪；回滚清 block 并落
       30 分钟退避戳，下轮自动签到冷却过后才再试 */
    var blockTextA = st.reloginBlockText || '';
    if (!lrA || !lrA.ok) await ckRollbackReloginSession(st, credBackupA, lrA);
    if (lrA && lrA.ok) {
      /* 证据核实：delta/流水/OAuth 回调 checked_in，拥堵只
         重试读数不重复 GitHub 登录（ckVerifyReloginEvidence） */
      var evA = await ckVerifyReloginEvidence(st, beforeA);
      if (evA.credited) {
        recordCkIncome(st, evA.delta, 'relogin');
        st.ckWitnessDay = stationTodayStr(st);
        markCheckinDone(st); saveStations();
        return { kind: 'done', reloginOk: true, amtSrc: 'delta', text: '签到成功 ' + fmtMoneyDelta(st, evA.delta) };
      }
      if (evA.log && evA.log.found) {
        if (evA.log.amount != null && evA.log.amount > 0) recordCkIncome(st, evA.log.amount, 'relogin_log');
        st.ckWitnessDay = stationTodayStr(st);
        markCheckinDone(st); saveStations();
        return {
          kind: evA.log.amount != null ? 'done' : 'already',
          reloginOk: true,
          amtSrc: evA.log.amount != null ? 'api' : 'confirmed',
          text: evA.log.amount != null
            ? ('流水已核实今日签到 ' + fmtMoneyDelta(st, evA.log.amount))
            : '流水已核实今日已签到'
        };
      }
      if (evA.oauthCheckedIn) {
        st.ckWitnessDay = stationTodayStr(st);
        markCheckinDone(st); saveStations();
        return { kind: 'already', reloginOk: true, amtSrc: 'confirmed', text: '重登回调已确认今日已签到（余额稍后同步）' };
      }
      /* 登录算签到全覆盖（AgentRouter GitHub +25/freegg 首登等）：
         真重登身份核实成功即算成功，不再因进账/流水未读到标未确认 */
      delete st.ckReloginUnconfirmedAt;
      st.ckWitnessDay = stationTodayStr(st);
      markCheckinDone(st); saveStations();
      return { kind: 'done', reloginOk: true, amtSrc: 'relogin', text: '重新登录成功 · 今日签到已完成（额度以余额为准）' };
    }
    if (lrA && lrA.human) {
      var why = blockTextA ? ('需重登 · ' + blockTextA) : '需重新登录签到';
      return { kind: 'manual', text: why, action: 'relogin' };
    }
    return { kind: 'fail', text: '重登校验未通过 · 请稍后重试', action: 'relogin' };
  });
  }
  /* ---------- 单站自动签到调度 ---------- */
  async function autoCheckinInner(st, opts) {
    if (typeof isAcctBanned === 'function' && isAcctBanned(st)) {
      var brCk = typeof acctBanReasonOf === 'function' ? acctBanReasonOf(st) : '';
      return { kind: 'err', text: brCk ? ('账号已封禁 · ' + brCk) : '账号已被封禁' };
    }
    var force = !!(opts && opts.force);
    if (isCheckinDisabled(st)) {
      return { kind: 'skip', skipped: true, skipTerminal: true, text: '已关签到 · 已跳过' };
    }
    if (!force && typeof isSiteCheckinDisabledToday === 'function' && isSiteCheckinDisabledToday(st)) {
      return ckSiteDisabledResult(st.siteCkOffReason || '');
    }
    if (checkinToday(st) && !force) {
      return { kind: 'already', skipped: true, text: '今日已签 · 已跳过' };
    }
    /* 4.1.18-04 分站签到时间窗：非强制签到且位于窗外时安全跳过 */
    if (!force && typeof isWithinStationCheckinWindow === 'function') {
      var winChk = isWithinStationCheckinWindow(st);
      if (winChk && winChk.configured && !winChk.ok) {
        return { kind: 'skip', skipped: true, skipDeferred: true, skipReason: 'outside_window', text: '未到签到时间窗（' + winChk.start + '–' + winChk.end + ' ' + winChk.tzLabel + '）' };
      }
    }
    /* 4.1.18-03 签到核实与恢复：已有当日已提交待核实守卫时先只读查账，绝不重复提交签到 */
    if (!force && typeof ckSubmittedUnconfirmed === 'function' && ckSubmittedUnconfirmed(st)) {
      var vRes = await verifyUnconfirmedCheckin(st, { isAborted: opts && opts.isAborted });
      if (vRes && (vRes.kind === 'already' || vRes.kind === 'done')) return vRes;
      if (vRes && vRes.kind === 'unconfirmed') return vRes;
    }
    /* force 重签必须真重查：重登型先核流水，流水证实才算已签；
       其余家族走状态接口复核（claimed 落戳、未签才提交） */
    if (force && checkinToday(st) && isReloginCk(st)) {
      var logForceR = await ckConfirmAlreadyByLog(st, 'relogin_log');
      if (logForceR) return logForceR;
    }
    /* 站型包优先（Phase 1）：api 型包先行，失效/未受理回落通用；
       visit/relogin/page/visible 型由 bind 同步的既有标志走原引擎。
       expired 回落通用走静默恢复；unconfirmed/done/already 不回落防双提交。 */
    if (st.pluginId && typeof spRunCheckinForStation === 'function') {
      var spRes = await spRunCheckinForStation(st, opts);
      if (spRes && spRes.kind !== 'sp-fallback' && spRes.kind !== 'expired') return spRes;
      if (spRes && spRes.kind === 'sp-fallback') ckDiagLog(st, 'stationpack-fallback ' + String(spRes.text || ''));
    }
    if (isReloginCk(st)) {
      if (shouldWaitCkDelay(st, opts)) await ckDelayWait(st, opts);
      if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，未执行签到', skipReason: 'deadline_or_aborted' };
      if (hasWebLogin() && st.webLogin) {
        /* 冷却/退避检查：自动签到（silent）冷却期内不重登、不打健康站 */
        if (typeof reloginBlockedNow === 'function' && reloginBlockedNow(st, !ckBatch.silent)) {
          return { kind: 'manual', text: '需重登 · ' + ckReloginCooldownText(st), action: 'relogin' };
        }
        /* 未核实守卫同样管正式签到（非 force）：30 分钟内刚重登进账
           未核实，只核流水不重复 OAuth；force 是哥哥显式重签核验，
           放行但锁内已签预检仍防重复发额度。 */
        if (!force && ckReloginUnconfirmedRecent(st)) {
          var logGuard = null;
          try { logGuard = await verifyReloginCheckinLog(st); } catch (eGuard) { logGuard = null; }
          if (logGuard && logGuard.found) {
            if (logGuard.amount != null && logGuard.amount > 0) recordCkIncome(st, logGuard.amount, 'relogin_log');
            st.ckWitnessDay = stationTodayStr(st);
            markCheckinDone(st); saveStations();
            return { kind: 'already', reloginOk: true, noRelogin: true, text: '流水已核实今日已签到，未重复重登' };
          }
          return { kind: 'unconfirmed', reloginOk: true, noRelogin: true,
            text: '近期已尝试重登，尚无今日签到凭证，未重复登录', action: 'openpage' };
        }
        return await runReloginCheckinOnce(st, opts);
      }
      return { kind: 'manual', text: '需重新登录签到', action: 'relogin' };
    }
    var cred = typeof getFreshCredForCk === 'function' ? getFreshCredForCk(st) : (getCred(st) || {});
    var hasToken = !!((st.type === 'newapi' || stationFamily(st) === 'newapi') && cred.token && (cred.userId || cred.webUserId));
    var hasSession = hasSessionCred(cred);
    if (!hasToken && !hasSession && (cred.sessionAt || st.hasPw || (typeof hasAutoLoginMaterial === 'function' && hasAutoLoginMaterial(st))) && st.webLogin && hasWebLogin() &&
        !reloginBlockedNow(st, !ckBatch.silent)) {
      var rc0 = null;
      try { rc0 = await recoverStationLogin(st); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:3700', e); }
      if (rc0 && rc0.ok) {
        cred = getCred(st) || {};
        hasToken = !!((st.type === 'newapi' || stationFamily(st) === 'newapi') && cred.token && (cred.userId || cred.webUserId));
        hasSession = hasSessionCred(cred);
      }
    }
    if (!hasToken && !hasSession) {
      return { kind: 'nologin', text: '未登录', action: st.webLogin ? 'login' : null };
    }
    var liveFresh = ckBalFresh(st); /* 基线只认 balanceAt 60s 内，updatedAt 更新不等于余额新鲜 */
    if (!liveFresh) {
      var _parStatusAborted = false;
      var _canParStatus = !force && ckStdApiFam(st) && !hasCustomCheckinPage(st) && !isVisitCk(st) && typeof syncCheckinStatusReadOnlyOnRefresh === 'function';
      var _parStatusP = _canParStatus
        ? syncCheckinStatusReadOnlyOnRefresh(st, {
            manualRefresh: true, ignoreBusy: true, allowPagePeek: false,
            isAborted: function () { return _parStatusAborted || ckIsAbortedNow(opts); }
          }).catch(function () { return false; })
        : null;
      var preR = await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true });
      if (_parStatusP) {
        if (preR !== 'needlogin') {
          var _parClaimed = false;
          try { _parClaimed = !!(await Promise.race([_parStatusP, sleepMs(_PAR_STATUS_RACE_MS).then(function () { return false; })])); } catch (ePs) { void ePs; }
          _parStatusAborted = true;
          if (_parClaimed && checkinToday(st)) {
            saveStations();
            return { kind: 'already', text: '今日已领（无新进账）' };
          }
        } else {
          _parStatusAborted = true;
        }
      }
      if (preR === 'needlogin') {
        if ((cred.sessionAt || st.hasPw || (typeof hasAutoLoginMaterial === 'function' && hasAutoLoginMaterial(st))) && st.webLogin && hasWebLogin() && !reloginBlockedNow(st, !ckBatch.silent)) {
          var rcPre = null;
          try { rcPre = await recoverStationLogin(st); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:3716', e); }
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
    if (ckIsAbortedNow(opts)) {
      return { kind: 'skip', text: '已超时/取消，未执行签到', skipReason: 'deadline_or_aborted' };
    }
    var hasUserCustomPage = hasCustomCheckinPage(st);
    var hasCustomCkApi = !!(st.ckApi && st.ckApi.url);
    var isStdApiFamFg = ckStdApiFam(st);
    // P1-8: needVisible 仅拦截页面按钮路径，不阻断标准 API 家族直接走接口签到
    var customPageFirst = !!(hasCustomCkApi || (hasWebAct() && (hasUserCustomPage || (ckEffectiveNeedVisible(st) && !isStdApiFamFg)))); /* R3 visit 不压页面/接口 */
    /* W35 + v4.1.16 接口优先提速：标准 API 家族(newapi/sub2/voapi，非 ckNeedVisible 且非手动页面)
       自动接口优先，明确未受理才回页面；手动页面/需可见仍页面优先。 */
    var effectiveApiFirst = ckShouldAutoApiFirst(st);
    var ckOrder = ckModeOrder({ hasPage: hasUserCustomPage && hasWebAct(), hasApi: hasCustomCkApi || isStdApiFamFg, apiFirst: effectiveApiFirst });
    var pageExplicitlyNotSubmitted = function (r) {
      return !!(r && (r.kind === 'manual' || (r.kind === 'fail' && ((r.preClick && r.notSubmitted) || /未触发签到请求/.test(String(r.text || ''))))));
    };
    try {
      var ckRes;
      /* W41：非页面路径（家族直签/ckApi/visit/generic）执行前统一等待；
         页面路径靠 hint delayMs 在原生侧等，不重复等 */
      if (shouldWaitCkDelay(st, opts) && !(customPageFirst && ckOrder[0] === 'page' && hasUserCustomPage && hasWebAct())) {
        await ckDelayWait(st, opts);
        if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，未执行签到', skipReason: 'deadline_or_aborted' };
      }
      if (customPageFirst) {
        var triedFamilyApi = false;
        var canFallbackPage = !!(hasWebAct() && (hasUserCustomPage || ckEffectiveNeedVisible(st)));
        var skipRecForVisible = !!(ckEffectiveNeedVisible(st) && !(st.ckApi && st.ckApi.custom) && !st.ckApiFirst);
        var runPagePath = async function () {
          var customCkUrl = st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st);
          /* 离屏优先：ckNeedVisible 不再跳过后台执行，前台只兜底
             明确未提交的 verify/manual（见 ckPageOffscreenFirst） */
          return await ckPageOffscreenFirst(st, customCkUrl, before, opts);
        };
        if (ckOrder[0] === 'page' && (hasCustomCkApi || isStdApiFamFg) && !skipRecForVisible) {
          /* 页面优先：只有页面明确未提交（manual/未触发）才清守卫降级接口
             （手填 ckApi 优先，无手填降级家族接口），
             已点击/unconfirmed/verify/abort 绝不降级防双提交 */
          ckRes = await runPagePath();
          if (pageExplicitlyNotSubmitted(ckRes) && !ckRes.ambiguous && !ckRes.submitted && !ckIsAbortedNow(opts)) {
            if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
            if (!hasCustomCkApi) triedFamilyApi = true;
            var apiDegrade = hasCustomCkApi
              ? await tryRecordedCkApi(st, cred, before, Object.assign({}, opts || {}, { canFallbackPage: false }))
              : await tryFamilyApiCheckinOnly(st, cred, before, Object.assign({}, opts || {}, { noPageFallback: true }));
            if (apiDegrade && (apiDegrade.kind === 'done' || apiDegrade.kind === 'already' || apiDegrade.kind === 'expired' || apiDegrade.kind === 'verify' || apiDegrade.kind === 'unconfirmed' || apiDegrade.kind === 'site_disabled' || apiDegrade.submitted || apiDegrade.ambiguous)) ckRes = apiDegrade;
          }
        } else {
          ckRes = (st.ckApi && !skipRecForVisible)
            ? await tryRecordedCkApi(st, cred, before, Object.assign({}, opts || {}, { canFallbackPage: canFallbackPage }))
            : null;
          if (!ckRes && (!hasUserCustomPage || ckOrder[0] === 'api') && (!ckEffectiveNeedVisible(st) || isStdApiFamFg || st.ckApiFirst)) {
            /* 接口优先（含家族站无手填 ckApi）：真接口先行；家族返回
               null=明确无接口/未受理才回页面，unconfirmed/ambiguous
               对象直接收尾绝不回页面双提。 */
            triedFamilyApi = true;
            ckRes = await tryFamilyApiCheckinOnly(st, cred, before, opts);
          }
          if (!ckRes) ckRes = await runPagePath();
        }
        if (ckRes && (ckRes.kind === 'manual' || ckRes.kind === 'fail') && !ckRes.submitted && !ckRes.relayed
            && ckEffectiveNeedVisible(st) && hasWebBridge()
            && !/命中卡片/.test(String(ckRes.text || ''))) {
          var vUrl2 = st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st);
          ckRes = { kind: 'verify', method: 'visible', notSubmitted: true, resumeOk: true,
            text: '需打开签到页完成安全验证', action: 'verify', verifyUrl: vUrl2 };
        } else if (pageExplicitlyNotSubmitted(ckRes) && !ckEffectiveNeedVisible(st) && !triedFamilyApi) {
          var apiFb = await tryFamilyApiCheckinOnly(st, cred, before, opts);
          if (apiFb && (apiFb.kind === 'done' || apiFb.kind === 'already' || apiFb.kind === 'expired' || apiFb.kind === 'verify' || apiFb.kind === 'unconfirmed' || apiFb.kind === 'site_disabled' || apiFb.submitted || apiFb.ambiguous)) ckRes = apiFb;
        }
        if (!ckRes) ckRes = { kind: 'manual', text: '需本人打开页面签到', action: 'openpage' };
      }
      else if (isVisitCk(st)) ckRes = await ckVisitGrant(st, before, opts);
      else if (st.adapterResolved === 'generic') {
        /* generic 接口先行（P0-2）：状态接口明确无接口/未启用返 null
           才回页面；unconfirmed 对象直接收尾不回页面双提。 */
        ckRes = ckShouldAutoApiFirst(st) ? await tryFamilyApiCheckinOnly(st, cred, before, opts) : null;
        if (!ckRes) ckRes = await ckGenericWeb(st, cred, before, opts);
      }
      else if (st.adapterResolved === 'voapi') ckRes = await ckVoapi(st, cred, before, opts);
      else {
        var isSub2 = st.type === 'webview' || st.adapterResolved === 'sub2';
        ckRes = isSub2 ? await ckSub2(st, cred, before, opts) : await ckNewApi(st, cred, before, opts);
      }
      if (ckRes && ckRes.kind === 'expired' && !ckIsAbortedNow(opts) && (cred.sessionAt || st.hasPw || (typeof hasAutoLoginMaterial === 'function' && hasAutoLoginMaterial(st))) && st.webLogin &&
          hasWebLogin() && !reloginBlockedNow(st, !ckBatch.silent)) {
        var rc1 = null;
        try { rc1 = await recoverStationLogin(st); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('04:3816', e); }
        if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已超时/取消，重登后未补发签到', skipReason: 'deadline_or_aborted' };
        if (rc1 && rc1.ok) {
          if (checkinToday(st)) return { kind: 'already', text: '今日已签 · 已跳过' };
          try { await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true }); } catch (eB) { typeof diagSwallow === 'function' && diagSwallow('04:3820', eB); }
          if (checkinToday(st)) return { kind: 'already', text: '今日已签 · 已跳过' };
          var cred2 = typeof getFreshCredForCk === 'function' ? getFreshCredForCk(st) : (getCred(st) || {});
          var before2 = readLiveBal(st);
          if (before2 == null) before2 = before;
          if (customPageFirst) {
            var canFbRetry = !!(hasWebAct() && (hasUserCustomPage || ckEffectiveNeedVisible(st)));
            var skipRecRetry = !!(ckEffectiveNeedVisible(st) && !(st.ckApi && st.ckApi.custom) && !st.ckApiFirst);
            var retryUrl = st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st);
            if (ckOrder[0] === 'page' && (hasCustomCkApi || isStdApiFamFg) && !skipRecRetry) {
              var retryPage = await ckPageOffscreenFirst(st, retryUrl, before2, opts);
              if (pageExplicitlyNotSubmitted(retryPage) && !retryPage.ambiguous && !retryPage.submitted && !ckIsAbortedNow(opts)) {
                if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
                var retryDegrade = hasCustomCkApi
                  ? await tryRecordedCkApi(st, cred2, before2, Object.assign({}, opts || {}, { canFallbackPage: false }))
                  : await tryFamilyApiCheckinOnly(st, cred2, before2, Object.assign({}, opts || {}, { noPageFallback: true }));
                if (retryDegrade && (retryDegrade.kind === 'done' || retryDegrade.kind === 'already' || retryDegrade.kind === 'expired' || retryDegrade.kind === 'verify' || retryDegrade.kind === 'unconfirmed' || retryDegrade.kind === 'site_disabled' || retryDegrade.submitted || retryDegrade.ambiguous)) {
                  ckRes = retryDegrade;
                } else {
                  ckRes = retryPage || ckRes;
                }
              } else {
                ckRes = retryPage || ckRes;
              }
            } else {
              var retryApi = (st.ckApi && !skipRecRetry)
                ? await tryRecordedCkApi(st, cred2, before2, Object.assign({}, opts || {}, { canFallbackPage: canFbRetry }))
                : null;
              if (retryApi) {
                ckRes = retryApi;
              } else if (ckOrder[0] === 'api' && isStdApiFamFg && !ckIsAbortedNow(opts)) {
                var retryFam = await tryFamilyApiCheckinOnly(st, cred2, before2, opts);
                ckRes = retryFam || (await ckPageOffscreenFirst(st, retryUrl, before2, opts)) || ckRes;
              } else {
                ckRes = (await ckPageOffscreenFirst(st, retryUrl, before2, opts)) || ckRes;
              }
            }
          } else if (isVisitCk(st)) {
            ckRes = await ckVisitGrant(st, before2, opts);
          } else if (st.adapterResolved === 'generic') {
            var genFam = ckShouldAutoApiFirst(st) ? await tryFamilyApiCheckinOnly(st, cred2, before2, opts) : null;
            ckRes = genFam || await ckGenericWeb(st, cred2, before2, opts);
          } else if (st.adapterResolved === 'voapi') {
            ckRes = await ckVoapi(st, cred2, before2, opts);
          } else {
            var isSub2b = st.type === 'webview' || st.adapterResolved === 'sub2';
            ckRes = isSub2b ? await ckSub2(st, cred2, before2, opts) : await ckNewApi(st, cred2, before2, opts);
          }
        }
      }
      if (ckRes && ckRes.kind === 'expired' && !ckIsAbortedNow(opts) && typeof refreshStation === 'function') {
        var xVerify = null;
        try { xVerify = await refreshStation(st, { fast: true, verifySession: true, skipCheckinMark: true }); } catch (eXv) { xVerify = null; }
        if (xVerify === 'ok') {
          var diagDetail = ckRes.info ? ('（' + ckRes.info + '）') : '';
          ckDiagLog(st, 'expired-contradiction-downgraded sessionValid=true detail=' + (ckRes.info || 'none'));
          return {
            kind: 'fail',
            sessionStillValid: true,
            text: '登录态仍有效，但签到通道鉴权被拒' + diagDetail + ' · 请打开页面核对',
            info: ckRes.info || '',
            action: 'openpage'
          };
        } else if (xVerify === 'needlogin' && typeof syncAcctLoginState === 'function') {
          syncAcctLoginState(st, 'expired', { skipCred: true, text: '登录已失效' + (ckRes.info ? (' · ' + ckRes.info) : '') });
        }
      }
      return ckRes;
    } catch (e) {
      return { kind: 'fail', text: '签到失败 · ' + ((e && e.message) || '接口异常') };
    }
  }


  /* 跨午夜护栏：动作跨日完成时落的新日戳不可信（奖励可能属昨日），
     戳退回起始日、结果报未确认，今日由状态复核定案，绝不假已签 */
  async function withNativeCheckinLock(st, fn) {
    var ak = (typeof acctKeyOf === 'function') ? acctKeyOf(st) : String((st && (st.activeAcctId || st.id)) || '');
    var orig = (typeof siteOrigin === 'function' ? siteOrigin(st) : '') || '';
    var ckLockKey = (orig && ak) ? (orig + '|' + ak) : '';
    var hasTokApi = !!(ckLockKey && window.MuseBridge && typeof MuseBridge.acquireCheckinLockToken === 'function' && typeof MuseBridge.releaseCheckinLockToken === 'function');
    var hasLegacyApi = !!(ckLockKey && window.MuseBridge && typeof MuseBridge.acquireCheckinLock === 'function');
    var ckLockTok = '';
    var ckLockHeld = false;
    // P1-4: 签到锁 TTL 覆盖最长执行窗口(180s)并叠加 25s 心跳续租，避免可见验证页挂起定时器期间锁过期并发双提交
    var ckLockTtl = 180000;
    if (hasTokApi || hasLegacyApi) {
      try {
        var waitUntil = Date.now() + 4000;
        while (Date.now() < waitUntil) {
          if (hasTokApi) {
            var tok = String(MuseBridge.acquireCheckinLockToken(ckLockKey, ckLockTtl) || '');
            if (tok) { ckLockTok = tok; ckLockHeld = true; break; }
          } else if (MuseBridge.acquireCheckinLock(ckLockKey, ckLockTtl)) {
            ckLockHeld = true; break;
          }
          await sleepMs(200);
        }
      } catch (eCkL) { typeof diagSwallow === 'function' && diagSwallow('04:3896', eCkL); }
      if (!ckLockHeld) {
        return { kind: 'fail', text: '后台正在执行该账号签到，请稍后再试' };
      }
    }
    var ckLockState = { lost: false }; /* 续租失败置 lost，落戳/提交前查它中止 */
    if (st) st._ckLockState = ckLockState;
    var ckRenewTimer = null;
    if (ckLockHeld && hasTokApi && ckLockTok && typeof MuseBridge.renewCheckinLockToken === 'function') {
      ckRenewTimer = setInterval(function () {
        try {
          if (MuseBridge.renewCheckinLockToken(ckLockKey, ckLockTok, 180000) === false) ckLockState.lost = true;
        } catch (eCkRn) { ckLockState.lost = true; typeof diagSwallow === 'function' && diagSwallow('04:3904', eCkRn); }
      }, 25000);
    }
    try {
      var _ckRes = await fn(ckLockState);
      if (ckLockState.lost && _ckRes && (_ckRes.kind === 'done' || _ckRes.kind === 'already')) {
        /* 锁已丢：结果降未确认，绝不凭丢锁期间的执行落已签/报成功 */
        return { kind: 'unconfirmed', submitted: true, text: '签到锁续租失败，结果待核对 · 请核对余额/流水，不要重复签到' };
      }
      return _ckRes;
    } finally {
      if (st && st._ckLockState === ckLockState) delete st._ckLockState;
      if (ckRenewTimer) { clearInterval(ckRenewTimer); ckRenewTimer = null; }
      if (ckLockHeld) {
        try {
          if (hasTokApi && ckLockTok) MuseBridge.releaseCheckinLockToken(ckLockKey, ckLockTok);
          else if (typeof MuseBridge.releaseCheckinLock === 'function') MuseBridge.releaseCheckinLock(ckLockKey);
        } catch (eCkR) { typeof diagSwallow === 'function' && diagSwallow('04:3915', eCkR); }
      }
    }
  }
  /* 4.1.18-03 只读核实已提交待确认签到：只查状态接口/流水/刷新余额，绝不重提签到 */
  /* 双向签到状态联动：普通刷新后只读核验官网今日是否已签（已签立即同步，绝不提交签到、绝不触发重登、404 按日负缓存） */
  var _ckRoSyncAt = {};
  var _ckRoStatusAbsentDay = {};
  var _ckRoSub2CrAbsentDay = {};
  var _ckRoLogAbsentDay = {};
  var _ckRoPagePeekAt = {};
  async function syncCheckinStatusReadOnlyOnRefresh(st, opts) {
    if (!st || isCheckinDisabled(st) || checkinToday(st)) return false;
    if (opts && (opts.skipCheckinMark || opts.verifySession || opts.fast)) return false;
    if (st.checkin === 'off' || st.checkin === 'none') return false;
    if (typeof isAcctBanned === 'function' && isAcctBanned(st)) return false;
    var roAborted = (opts && typeof opts.isAborted === 'function') ? opts.isAborted : null;
    var isRoAborted = function () {
      return !!(roAborted && roAborted()) || !!(typeof isAppLockedNow === 'function' && isAppLockedNow());
    };
    if (isRoAborted()) return false;
    var actRef = st._acctRef || (typeof activeAcctOf === 'function' ? activeAcctOf(st) : null);
    if (!(opts && opts.ignoreBusy) && typeof isAcctCheckinBusy === 'function' && isAcctCheckinBusy(st, actRef)) return false;
    var cred = getCred(st) || {};
    var hasSysTok = !!(cred.token && (cred.userId || cred.webUserId));
    if (!hasSysTok && !(st.webLogin && hasAnyAuth(st, cred))) return false;
    var ak = acctKeyOf(st);
    var todayD = stationTodayStr(st);
    var now = Date.now();
    if (!(opts && opts.manualRefresh) && _ckRoSyncAt[ak] && (now - _ckRoSyncAt[ak]) < 20000) return false;
    _ckRoSyncAt[ak] = now;
    var isRelogin = typeof isReloginCk === 'function' && isReloginCk(st);
    var isVisit = typeof isVisitCk === 'function' && isVisitCk(st);
    try {
      /* 1) 已绑定 API 站型包：优先走站型包只读 status 接口 */
      if (!isRelogin && st.pluginId && typeof spVerifyStatusForStation === 'function') {
        var spSt = await Promise.race([
          spVerifyStatusForStation(st),
          sleepMs(4000).then(function () { return null; })
        ]);
        if (isRoAborted()) return false;
        if (spSt && spSt.claimed) {
          st.ckWitnessDay = todayD;
          markCheckinDone(st);
          return true;
        }
        if (spSt && spSt.unchecked) return false;
      }
      if (isRoAborted()) return false;
      var fam = stationFamily(st);
      /* 2) New API / Veloera 家族：单次只读 GET 查今日签到状态 */
      if (fam === 'newapi' && !isRelogin && _ckRoStatusAbsentDay[ak] !== todayD) {
        var org = siteOrigin(st);
        if (org) {
          var hd = {};
          var bearer = (hasSysTok ? cred.token : '') || cred.webAccessToken || cred.webToken || '';
          if (bearer) hd['Authorization'] = 'Bearer ' + bearer;
          var uid = cred.userId || cred.webUserId;
          if (uid) {
            hd['New-Api-User'] = String(uid);
            if (st.veloera) hd['Veloera-User'] = String(uid);
          }
          var fetcher = stationFetcher(st, { skipCheckinMark: true });
          var statusPath = st.veloera ? '/api/user/check_in_status' : '/api/user/checkin';
          var rSt = await fetcher(org + statusPath, { headers: hd, timeoutMs: 4000 });
          if (isRoAborted()) return false;
          if (rSt && (rSt.status === 404 || rSt.status === 405)) {
            _ckRoStatusAbsentDay[ak] = todayD;
          } else if (rSt && rSt.ok && !wafShielded(rSt)) {
            var jSt = parseJsonSafe(rSt.text || '');
            if (jSt && jSt.success !== false && jSt.data && jSt.data.enabled === false) {
              if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, '只读刷新返回 enabled=false');
              return false;
            }
            if (jSt && jSt.success !== false && jSt.data && jSt.data.enabled !== false) {
              if (jSt.data.enabled === true && typeof clearSiteCheckinDisabledBySite === 'function') clearSiteCheckinDisabledBySite(st);
              var claimed = ckTodayClaimedFromData(jSt.data, st);
              if (claimed === true) {
                st.ckWitnessDay = todayD;
                markCheckinDone(st);
                return true;
              }
              if (claimed === false) return false;
            }
          }
        }
      }
      if (isRoAborted()) return false;
      /* 3a) Sub2API 家族：单次只读 GET /api/v1/user/checkin */
      if (fam === 'sub2' && !isRelogin && _ckRoStatusAbsentDay[ak] !== todayD && typeof sub2CkStatusA === 'function') {
        var s2 = await Promise.race([
          sub2CkStatusA(st, cred),
          sleepMs(4000).then(function () { return null; })
        ]);
        if (isRoAborted()) return false;
        if (s2 && s2.absent) {
          _ckRoStatusAbsentDay[ak] = todayD;
        } else if (s2 && s2.enabled === false) {
          if (typeof markSiteCheckinDisabledBySite === 'function') markSiteCheckinDisabledBySite(st, 'Sub2 只读刷新返回 enabled=false');
          return false;
        } else if (s2 && s2.claimed) {
          st.ckWitnessDay = todayD;
          markCheckinDone(st);
          return true;
        } else if (s2 && s2.claimed === false) {
          if (s2.enabled === true && typeof clearSiteCheckinDisabledBySite === 'function') clearSiteCheckinDisabledBySite(st);
          return false;
        }
      }
      if (isRoAborted()) return false;
      /* 3b) Sub2API 无独立签到状态接口（404）时，独立只读查 /api/v1/credits 今日已签字段 */
      if (fam === 'sub2' && !isRelogin && _ckRoStatusAbsentDay[ak] === todayD && _ckRoSub2CrAbsentDay[ak] !== todayD) {
        try {
          var s2Org = originOf(st.apiHost || st.siteUrl || '');
          if (s2Org && typeof sub2CkHeaders === 'function') {
            var rCr = await stationFetcher(st, { skipCheckinMark: true })(s2Org + '/api/v1/credits', { headers: sub2CkHeaders(cred), timeoutMs: 3500 });
            if (isRoAborted()) return false;
            if (rCr && (rCr.status === 404 || rCr.status === 405)) {
              _ckRoSub2CrAbsentDay[ak] = todayD;
            } else if (rCr && rCr.ok && !wafShielded(rCr)) {
              var jCr = parseJsonSafe(rCr.text || '');
              var dCr = jCr ? unwrapData(jCr) : null;
              if (dCr && typeof dCr === 'object') {
                var pCr = parseCkStatusData(dCr, todayD);
                if (pCr && pCr.claimed) {
                  st.ckWitnessDay = todayD;
                  markCheckinDone(st);
                  return true;
                }
              }
            }
          }
        } catch (eS2Cr) { typeof diagSwallow === 'function' && diagSwallow('04:s2CrSync', eS2Cr); }
      }
      if (isRoAborted()) return false;
      /* 4) 重登型 / 首访即领型 / 无独立状态接口的 New API 变种站：只读查 1 页今日 type=4 签到流水 */
      if (fam === 'newapi' && (isRelogin || isVisit || _ckRoStatusAbsentDay[ak] === todayD) && _ckRoLogAbsentDay[ak] !== todayD) {
        var lg = await verifyReloginCheckinLog(st, { maxPages: 1, pageSize: 20, timeoutMs: 4000, skipRefresh: true });
        if (isRoAborted()) return false;
        if (lg && lg.absent) _ckRoLogAbsentDay[ak] = todayD;
        else if (lg && lg.found) {
          st.ckWitnessDay = todayD;
          markCheckinDone(st);
          return true;
        }
      }
      if (isRoAborted()) return false;
      /* 5) 纯页面按钮站离屏只读巡检（方案 2）：仅限用户主动单站刷新或外部浏览器分享触发，
         绝不在自动/批量刷新时弹离屏 WebView；严格 dry:true 只读不点击、绝不写防重守卫 */
      var allowPagePeek = !!(opts && opts.allowPagePeek !== false && (opts.manualRefresh || opts.allowPagePeek));
      var hasPageHint = !!(st.ckPage || st.ckBtnText || st.ckBtnSelector || (typeof hasCkSteps === 'function' && hasCkSteps(st)));
      var batchBusyNow = !!(typeof ckBatch !== 'undefined' && ckBatch && ckBatch.running);
      if (allowPagePeek && hasPageHint && !isRelogin && !batchBusyNow && hasWebAct() &&
          (!_ckRoPagePeekAt[ak] || (now - _ckRoPagePeekAt[ak]) >= 60000)) {
        _ckRoPagePeekAt[ak] = now;
        var pUrl = st.ckPage ? sub2CkPageUrl(st) : await ckPageUrlResolved(st);
        if (isRoAborted()) return false;
        pUrl = sameOriginUrlResolve(st, pUrl);
        if (pUrl) {
          var hintDry = Object.assign({}, (typeof spHintForStation === 'function' && st.pluginId
            ? spHintForStation(st) : buildCkHint(st)) || {}, { dry: true });
          var pres = await withWebActSlot(function () {
            return withOriginWebLock(siteOrigin(st), async function () {
              if (isRoAborted()) return { cancelled: true };
              await prepareAccountWebRequest(st);
              return await webActNative(pUrl, hintDry, { _hasSlot: true, timeoutMs: 10000, isAborted: isRoAborted });
            });
          }, { isAborted: isRoAborted });
          if (isRoAborted()) return false;
          if (pres && !pres.cancelled && !pres.error && !pres.timeout && !pres.needLogin && !pres.challenge &&
              ((pres.already === true && pres.strongAlready === true) || (pres.alreadyHint === true && pres.strongStruct === true))) {
            st.ckWitnessDay = todayD;
            markCheckinDone(st);
            return true;
          }
        }
      }
    } catch (eCkRo) {
      typeof diagSwallow === 'function' && diagSwallow('04:ckRoSync', eCkRo);
    }
    return false;
  }

  async function verifyUnconfirmedCheckin(st, opts) {
    if (!st) return { kind: 'unconfirmed', text: '缺少站点信息' };
    if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已停止查账' };
    var origBal = readLiveBal(st);
    try {
      if (st.pluginId && typeof spVerifyStatusForStation === 'function') {
        var spSt = await spVerifyStatusForStation(st);
        if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已停止查账' };
        if (spSt && spSt.claimed) {
          st.ckWitnessDay = stationTodayStr(st);
          markCheckinDone(st);
          if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
          saveStations();
          return { kind: 'already', text: '站型包只读状态核实今日已签（' + spSt.packName + '）' };
        }
        if (spSt && spSt.unchecked) {
          if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
          return { kind: 'unchecked', text: '站型包状态明确今日未签（' + spSt.packName + '），已解除待核实守卫' };
        }
      }
      var evUni = (await ckResolveGuardEvidence(st)) || { state: 'unknown', source: 'none' };
      if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已停止查账' };
      if (evUni.state === 'claimed') {
        if (evUni.amount != null && evUni.amount > 0) recordCkIncome(st, evUni.amount, 'verify_' + (evUni.source || 'readonly'));
        st.ckWitnessDay = stationTodayStr(st);
        markCheckinDone(st);
        if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
        saveStations();
        return { kind: 'already', text: '只读查账已证实今日已签（' + (evUni.source || 'status') + '）' };
      }
      if (evUni.state === 'unchecked') {
        if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
        return { kind: 'unchecked', text: '状态核验明确今日未签，已解除待核实守卫' };
      }
      var rRef = await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true });
      if (ckIsAbortedNow(opts)) return { kind: 'skip', text: '已停止查账' };
      if (rRef === 'ok') {
        var newBal = readLiveBal(st);
        if (origBal != null && newBal != null && newBal - origBal > 0.0001) {
          recordCkIncome(st, newBal - origBal, 'verify_balance');
          st.ckWitnessDay = stationTodayStr(st);
          markCheckinDone(st);
          if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
          saveStations();
          return { kind: 'already', text: '只读查账检测到余额增加，已确认今日已签' };
        }
        if (checkinToday(st)) {
          if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
          return { kind: 'already', text: '只读查账已证实今日已签' };
        }
      }
      /* 幂等首访/重登型超过 30 分钟守卫窗口允许放行重试（与 ckGuardGate 同口径） */
      var guardTsVer = (typeof ckSubmitGuardTs === 'function') ? ckSubmitGuardTs(st) : 0;
      if (guardTsVer && typeof ckGuardDecision === 'function') {
        var decVer = ckGuardDecision({
          guardTs: guardTsVer,
          evidence: evUni,
          force: !!(opts && opts.force),
          idempotentDaily: !!((typeof isVisitCk === 'function' && isVisitCk(st)) || (typeof isReloginCk === 'function' && isReloginCk(st))),
          guardAgeMs: Date.now() - guardTsVer
        });
        if (decVer && decVer.action === 'clear-proceed') {
          if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
          return { kind: 'unchecked', text: '守卫窗口已过且未查到已签凭证，放行重签' };
        }
      }
    } catch (eVer) { typeof diagSwallow === 'function' && diagSwallow('04:verifyUnconfirmed', eVer); }
    return { kind: 'unconfirmed', text: '已提交待核实（已先只读查账，未重复提交）', action: 'openpage' };
  }
  function ckManualConfirmDone(stId, acctId) {
    var st = byId(stId);
    if (!st || isCheckinDisabled(st)) return false;
    var acct = acctId ? acctById(st, acctId) : activeAcctOf(st);
    if (!acct) return false;
    var vst = makeAcctRunner(st, acct);
    vst.ckWitnessDay = stationTodayStr(vst);
    markCheckinDone(vst);
    if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(vst);
    commitAcctRunner(vst, { saveNow: true });
    syncStationBgUi(st.id);
    tipMsg('✓ ' + acctDisplayName(st, acct) + ' · 已人工确认今日已签', 0, 'ok');
    return true;
  }
  function ckManualConfirmNotDone(stId, acctId) {
    var st = byId(stId);
    if (!st) return false;
    var acct = acctId ? acctById(st, acctId) : activeAcctOf(st);
    if (!acct) return false;
    var vst = makeAcctRunner(st, acct);
    if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(vst);
    commitAcctRunner(vst, { saveNow: true });
    syncStationBgUi(st.id);
    tipMsg(acctDisplayName(st, acct) + ' · 已解除待核实标记，可重新签到');
    return true;
  }
  async function autoCheckin(st, opts) {
    var startDay = stationTodayStr(st);
    var r = await withNativeCheckinLock(st, function () { return autoCheckinInner(st, opts); });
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
  function syncCkStatInline(force) {
    if (typeof activeTab !== 'undefined' && activeTab !== 'tools' && !force) { _toolsDirty = true; return; }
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
      var _valHtml = run
        ? ('<div class="doc-meta-v-row"><div class="doc-meta-v blue">' + Math.round(ratio * 100) + '%</div><span class="meta-den">' + ckStatBatch.done + '/' + ckStatBatch.total + '</span></div>')
        : (trig.total === 0
          ? ('<div class="doc-meta-v-row"><div class="doc-meta-v muted sm">无可签</div><span class="meta-den">0 可签</span></div>')
          : (trig.tested
            ? ('<div class="doc-meta-v-row"><div class="doc-meta-v ' + (trig.bad ? 'warn' : 'ok') + '">' + trig.ok + '</div><span class="meta-den">/ ' + trig.total + ' 可签</span></div>')
            : ('<div class="doc-meta-v-row"><div class="doc-meta-v muted sm">待检测</div><span class="meta-den">' + trig.total + ' 项</span></div>')));
      if (valW.innerHTML !== _valHtml) valW.innerHTML = _valHtml;
    }
    if (fill) {
      fill.style.transform = 'scaleX(' + ratio.toFixed(3) + ')';
      fill.classList.toggle('active', run);
      fill.classList.toggle('done', !run && trig.total > 0 && trig.tested && !trig.bad && !trig.unverified && trig.ok > 0);
      pulseBarTrack(fill);
    }
    if (subR) {
      var infoS = run
        ? ('<span class="meta-chip">' + esc(ckStatBatch.curLabel || '检测能否签到…') + '</span>')
        : (trig.total === 0
          ? ('<span class="meta-chip">点右下角可重开</span>')
          : (trig.tested
            ? ('<span class="meta-chip"><i class="meta-dot ' + (trig.bad || trig.unverified ? 'warn' : 'ok') + '"></i>' + (trig.bad ? ('异常 ' + trig.bad + ' 项') : (trig.unverified ? ('未实测 ' + trig.unverified + ' 项不计可触发') : '全部可签')) + '</span>' +
               (ckStatBatch.lastAt ? ('<span class="meta-chip">' + fmtTime(ckStatBatch.lastAt) + '</span>') : ''))
            : ('<span class="meta-chip">点卡片检测触发</span>')));
      var _subHtml = metaSubRowHtml(infoS, 'openCkHub()', '查看各站签到触发明细');
      if (subR.innerHTML !== _subHtml) subR.innerHTML = _subHtml;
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
    var taskRows = buildBatchAcctRows().filter(function (r) { return !r.head && ckBatchEligible(r.st, r.acct); }) /* R1 同一 eligible 口径 */;
    if (!taskRows.length) { tipMsg('暂无可签账号（待接入/关签/封禁已排除）'); return; }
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
          ckWriteTriggerDiag(vst, diag);
        } catch (e) {
          /* 检测异常不是新证据：kind=error 走写口保留已实测绿 */
          ckWriteTriggerDiag(vst, { ok: false, kind: 'error', mode: 'api', text: '无法触发 · 检测异常', at: Date.now() });
        }
        commitAcctRunner(vst);
        ckStatBatch.done++;
        scheduleCkStatInline();
      }, { kind: 'ckStat', baseLimit: 4, abortCtl: ctl });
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
    if (!trig.bad && trig.unverified) {
      tipMsg('检测完成 · ' + trig.ok + '/' + trig.total + ' 可签 · ' + trig.unverified + ' 项未实测不计可触发');
    } else if (!trig.bad) {
      tipMsg('检测完成 · 全部 ' + trig.ok + ' 项可正常签到');
    } else {
      var names = trig.badNames.slice(0, 2).join('、');
      tipMsg('检测完成 · ' + trig.ok + '/' + trig.total + ' 可签 · ' + names + (trig.bad > 2 ? ' 等异常' : ' 异常') + (trig.unverified ? (' · ' + trig.unverified + ' 项未实测不计可触发') : ''));
    }
  }

  /* ---------- 批量编排 + 结果清单 ---------- */
  function ckActionLabel(action) {
    return action === 'verify' ? '去点一下' : action === 'login' ? '去登录' : action === 'relogin' ? '去重登' : action === 'pick_btn' ? '指一下按钮' : action === 'disable_site_ck' ? '彻底关签' : '去核对';
  }
/* ================= v3.2 批量列表：一次性建行 + 原地更新（核查表第 5 条） =================
   三个批量浮层（签到/连通/取钥）的行 DOM 只在集合签名变化时重建，
   推进过程只改既有行的状态槽（.ck-right）与行类名——零整表重写、
   零行挂载动画，推进再快也不闪。行为口径（文案/计数/进度条）与旧
   整表重渲版逐字一致。 */
function ckRowShell(nameText) {
  return '<div class="ck-name">' + esc(nameText) + '</div><span class="ck-right"></span>';
}
function ckRowIsInViewport(rowRect, containerRect) {
  if (!rowRect || rowRect.width <= 0 || rowRect.height <= 0) return false;
  if (containerRect && containerRect.height > 0) {
    return rowRect.bottom > containerRect.top && rowRect.top < containerRect.bottom;
  }
  var vh = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 900;
  return rowRect.bottom > 0 && rowRect.top < vh;
}
window.ckRowIsInViewport = ckRowIsInViewport;

function ckSetRight(row, html) {
  var slot = row.querySelector('.ck-right');
  if (!slot) return;
  if (slot._ckHtml === html) return;
  var hadPrev = slot._ckHtml !== undefined ? !!slot._ckHtml : !!slot.innerHTML;
  var wasOk = row.classList.contains('st-ok');
  slot._ckHtml = html;
  slot.innerHTML = html;
  var isDoing = html.indexOf('mini-spin') >= 0;
  var isOk = !isDoing && html.indexOf('ck-st ok') >= 0;
  var isErr = !isDoing && html.indexOf('ck-st err') >= 0;
  row.classList.toggle('st-doing', isDoing);
  row.classList.toggle('st-ok', isOk);
  row.classList.toggle('st-err', isErr);
  if (hadPrev && !isDoing) {
    clearTimeout(row._ckPopT);
    row.classList.remove('st-just-done');
    if (!reduceMotion.matches && fxMode !== 'simple') {
      var rr = null, inView = false;
      try {
        rr = row.getBoundingClientRect();
        var listBox = row.closest ? row.closest('.mo-list') : null;
        var lr = listBox ? listBox.getBoundingClientRect() : null;
        inView = ckRowIsInViewport(rr, lr);
      } catch (eVis) { inView = false; }
      if (inView) {
        requestAnimationFrame(function () {
          if (!row || !row.isConnected) return;
          row.classList.add('st-just-done');
          row._ckPopT = setTimeout(function () {
            row._ckPopT = null;
            if (row && row.isConnected) row.classList.remove('st-just-done');
          }, 820);
        });
        if (isOk && !wasOk && row.closest && row.closest('#ckList')) {
          try {
            var cx = Math.max(24, rr.right - 46);
            var cy = rr.top + rr.height * 0.5;
            if (typeof window.JZSpringBurst === 'function') {
              window.JZSpringBurst(cx, cy, 22);
            } else if (window.YouthMotion && typeof window.YouthMotion.burstConfetti === 'function') {
              window.YouthMotion.burstConfetti(22);
            }
          } catch (eB) { typeof diagSwallow === 'function' && diagSwallow('04:burst', eB); }
        }
      }
    }
  }
}


  /* v3.9.17 + 4.1.17-04 跨站安全并发池：同源严格串行防 Cookie 互踩，接入统一调度器交互/慢帧降速与可取消保护 */
  async function runAcctTasksByStationPool(taskRows, limit, fn, poolOpts) {
    poolOpts = poolOpts || {};
    var schedTok = MirrorBgScheduler.begin(poolOpts.kind || 'batch');
    var groups = [], bySt = Object.create(null);
    taskRows.forEach(function (tr) {
      var sid = siteOrigin(tr.st) || tr.st.id;
      if (!bySt[sid]) { bySt[sid] = []; groups.push(bySt[sid]); }
      bySt[sid].push(tr);
    });
    var next = 0;
    var ctl = poolOpts.abortCtl || null;
    var baseLimit = Math.min(limit, Math.max(1, Number(poolOpts.baseLimit) || 4));
    var throttle = MirrorBgScheduler.createThrottle({
      kind: poolOpts.kind || 'batch',
      baseLimit: baseLimit,
      isDone: function () { return next >= groups.length || !!(ctl && ctl.stopped); }
    });
    async function worker(workerIndex) {
      if (workerIndex) await sleepMs(workerIndex * 10);
      while (next < groups.length && !(ctl && ctl.stopped)) {
        if (throttle.shouldYieldExtra(workerIndex)) return;
        var grp = groups[next++];
        for (var j = 0; j < grp.length && !(ctl && ctl.stopped); j++) {
          try { await fn(grp[j]); } catch (ePool) { /* 单站异常不拖死整批 */ }
          if ((j + 1 < grp.length || next < groups.length) && !(ctl && ctl.stopped)) {
            await sleepMs(throttle.interTaskDelayMs());
          }
        }
      }
    }
    var ws = [];
    for (var k = 0; k < Math.min(limit, groups.length); k++) ws.push(worker(k));
    throttle.start(ws.length);
    try { await Promise.all(ws); }
    finally { throttle.stop(); MirrorBgScheduler.end(schedTok); }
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
function ckFriendlyRowView(e) {
  if (!e) return { text: '等待中', cls: '', action: null, canMarkDone: false };
  var raw = String(e.text || '');
  var kind = e.kind || '';
  var act = e.action || null;
  if (kind === 'done') return { text: raw || '今日已签', cls: 'ok', action: null, canMarkDone: false };
  if (kind === 'already') return { text: raw || '今日已签', cls: '', action: null, canMarkDone: false };
  if (kind === 'skip') return { text: raw || '已跳过', cls: '', action: null, canMarkDone: false };
  if (kind === 'skip_deferred') return { text: raw || '已暂缓，稍后自动补签', cls: 'warn', action: null, canMarkDone: false };
  if (kind === 'site_disabled') return { text: raw || '站方未开签 · 已跳过', cls: '', action: act || 'disable_site_ck', canMarkDone: false };
  if (kind === 'verify' || /人机验证|安全验证|人机盾|turnstile|captcha/i.test(raw)) {
    return { text: '需要过一下人机验证', cls: 'warn', action: act || 'verify', canMarkDone: true };
  }
  if (kind === 'expired' || /登录已失效|需重登|未登录/.test(raw)) {
    return { text: raw.indexOf('未登录') >= 0 ? '尚未登录，登录后可签' : '登录已过期，需要重登', cls: 'err', action: act || 'login', canMarkDone: true };
  }
  if (kind === 'err' || /封禁/.test(raw)) {
    return { text: raw || '账号异常', cls: 'err', action: act, canMarkDone: false };
  }
  if (kind === 'manual' || /未找到.*按钮|未触发签到请求|需本人打开页面/.test(raw)) {
    return { text: '未定位到签到按钮，点右侧指一下', cls: 'warn', action: 'pick_btn', canMarkDone: true };
  }
  if (kind === 'unconfirmed' || /已点击但未见进账|当前不可签|已提交待确认/.test(raw)) {
    return { text: /当前不可签/.test(raw) ? '暂不可签（可能已签，可核对）' : '已点签到，余额暂未刷新', cls: 'warn', action: act || 'openpage', canMarkDone: true };
  }
  return { text: raw || '签到未成功，可重试', cls: (kind === 'fail' ? 'err' : 'warn'), action: act || 'openpage', canMarkDone: true };
}
window.ckFriendlyRowView = ckFriendlyRowView;

function ckPartitionResultRows(taskRows, perMap, opts) {
  var onlyFailed = !!(opts && opts.onlyFailed);
  var runKeySet = (opts && Array.isArray(opts.runKeys) && opts.runKeys.length) ? opts.runKeys : null;
  var needAction = [], settled = [], unrun = [];
  (taskRows || []).forEach(function (r) {
    if (!r || r.head) return;
    if (runKeySet && runKeySet.indexOf(r.key) < 0) {
      unrun.push(r);
      return;
    }
    var e = perMap && perMap[r.key];
    if (!e || e.phase !== 'done') {
      unrun.push(r);
      if (!onlyFailed) needAction.push(r);
      return;
    }
    var k = e.kind || '';
    if (k === 'done' || k === 'already' || k === 'skip' || k === 'site_disabled') settled.push(r);
    else if (onlyFailed && k === 'err') settled.push(r);
    else needAction.push(r);
  });
  return { needAction: needAction, settled: settled, unrun: unrun };
}
window.ckPartitionResultRows = ckPartitionResultRows;

function classifyWarnAccounts(rows) {
  var congested = [], reloginable = [], refreshable = [], manualLogin = [], banned = [];
  (rows || []).forEach(function (item) {
    if (!item) return;
    if (item.banned) { banned.push(item); return; }
    if (item.congested) { congested.push(item); return; }
    if (item.expired) {
      if (item.canAutoRelogin) reloginable.push(item);
      else manualLogin.push(item);
      return;
    }
    refreshable.push(item);
  });
  return { congested: congested, reloginable: reloginable, refreshable: refreshable, manualLogin: manualLogin, banned: banned };
}
window.classifyWarnAccounts = classifyWarnAccounts;

async function quickFixWarnStations() {
  doHaptic('tick');
  if (refreshing || (typeof reloginBatch !== 'undefined' && reloginBatch && reloginBatch.running)) {
    tipMsg('已有修复或刷新任务运行中 · 稍等');
    return;
  }
  var items = [];
  stations.forEach(function (st) {
    if (!st) return;
    ensureAccounts(st).forEach(function (a) {
      if (!acctIsWarn(st, a)) return;
      var aOff = isAcctUsageDisabled(st, a);
      var cs = aOff ? null : connSummaryFor(st, a);
      var lv = resolveAcctLoginView(st, a);
      var reasonTxt = String((cs && (cs.reason || cs.text)) || (st.lastFail || '') || '');
      var isCong = !!(lv && lv.state === 'congested') || !!(cs && (cs.tempWarn || cs.rateLimited || cs.upstreamUnavailable)) || /\b50[234]\b|\b429\b|拥堵|维护中|限流/i.test(reasonTxt);
      var isExp = !!(a.state === 'needlogin' || (lv && lv.expired));
      var canAuto = !!(st.webLogin && ((typeof hasAutoLoginMaterial === 'function' && hasAutoLoginMaterial(st)) || st.hasPw));
      items.push({
        st: st, acct: a, stId: st.id, acctId: a.id,
        banned: isAcctBanned(st, a),
        congested: isCong && !isExp,
        expired: isExp,
        canAutoRelogin: canAuto
      });
    });
  });
  if (!items.length) { tipMsg('当前没有需要修复的异常站'); return; }
  var bk = classifyWarnAccounts(items);
  var notes = [];
  if (bk.congested.length) notes.push(bk.congested.length + ' 项为站方维护/拥堵已跳过');
  if (bk.banned.length) notes.push(bk.banned.length + ' 项账号已封禁');
  if (bk.reloginable.length && typeof runAutoReloginManual === 'function') {
    tipMsg('正在自动重登恢复 ' + bk.reloginable.length + ' 项' + (notes.length ? ('（' + notes.join('，') + '）') : ''));
    runAutoReloginManual();
    return;
  }
  if (bk.refreshable.length && typeof refreshOneAcct === 'function') {
    var totalRef = bk.refreshable.length;
    tipMsg('正在重刷 ' + totalRef + ' 个网络/探针异常账号' + (notes.length ? ('（' + notes.join('，') + '）') : ''));
    var qIdx = 0, okRef = 0, failRef = 0, needLoginRef = 0, skipRef = 0;
    var concurrency = Math.min(8, totalRef);
    var workers = [];
    for (var wi = 0; wi < concurrency; wi++) {
      workers.push((async function () {
        while (qIdx < totalRef) {
          var it = bk.refreshable[qIdx++];
          try {
            var rr = await refreshOneAcct(it.stId, it.acctId, { silentTip: true });
            if (rr === 'ok') okRef++;
            else if (rr === 'needlogin') needLoginRef++;
            else if (rr === 'busy' || rr === 'skip') skipRef++;
            else failRef++;
          } catch (eQf) {
            failRef++;
            typeof diagSwallow === 'function' && diagSwallow('04:quickFixWarn', eQf);
          }
        }
      })());
    }
    await Promise.all(workers);
    var partsF = [];
    if (okRef) partsF.push('恢复 ' + okRef + ' 项');
    if (failRef) partsF.push('仍异常 ' + failRef + ' 项');
    if (needLoginRef + bk.manualLogin.length) partsF.push('需手动登录 ' + (needLoginRef + bk.manualLogin.length) + ' 项');
    if (skipRef) partsF.push('跳过 ' + skipRef + ' 项');
    if (notes.length) partsF.push(notes.join('，'));
    var sevF = (okRef > 0 && failRef === 0 && needLoginRef === 0 && !bk.manualLogin.length) ? 'ok'
      : (okRef === 0 && failRef > 0 ? 'err' : 'warn');
    tipMsg('异常修复完成：' + (partsF.join(' · ') || '无可修复项'), 3800, sevF);
    return;
  }
  if (bk.manualLogin.length === 1 && typeof doLogin === 'function') {
    var one = bk.manualLogin[0];
    if (one.acct && one.acct.id !== one.st.activeAcctId) switchStationAccount(one.stId, one.acctId);
    tipMsg(one.st.name + ' 需要手动重新登录，正在打开…');
    doLogin(one.stId);
    return;
  }
  if (bk.manualLogin.length > 1) {
    tipMsg('有 ' + bk.manualLogin.length + ' 项需手动登录' + (notes.length ? ('；' + notes.join('，')) : '') + '，点列表对应站点即可登录', 4200, 'warn');
    return;
  }
  tipMsg(notes.length ? (notes.join(' · ') + ' · 无需手动操作') : '暂无可自动修复的异常项', 3400, 'info');
}
window.quickFixWarnStations = quickFixWarnStations;

function renderCkList(force) {
  var _ov = document.getElementById('ckOverlay');
  if (!force && _ov && !_ov.classList.contains('open')) return;
  var el = document.getElementById('ckList');
  if (!el) return;
  /* R1：结果页与批量任务同一 eligible 口径；无 eligible 子账号的站头行一并去掉 */
  var _allRows = buildBatchAcctRows();
  var taskRows = _allRows.filter(function (r) { return !r.head && ckBatchEligible(r.st, r.acct); });
  var _eligStIds = {};
  taskRows.forEach(function (r) { _eligStIds[r.st.id] = true; });
  var rows = _allRows.filter(function (r) { return r.head ? !!_eligStIds[r.st.id] : ckBatchEligible(r.st, r.acct); });
  var hasBatchEntries = taskRows.some(function (r) { return !!(ckBatch.per && ckBatch.per[r.key] && ckBatch.per[r.key].phase === 'done'); });
  var activeRunKeys = (Array.isArray(ckBatch.allRunKeys) && ckBatch.allRunKeys.length) ? ckBatch.allRunKeys : ckBatch.runKeys;
  var part = (!ckBatch.running && hasBatchEntries) ? ckPartitionResultRows(taskRows, ckBatch.per, { onlyFailed: true, runKeys: activeRunKeys }) : null;
  var useGroupedFinish = !!(part && part.needAction.length > 0 && part.settled.length > 0);
  var sig = useGroupedFinish
    ? ('grp:' + part.needAction.map(function (r) { return r.key; }).join(',') + '|' + part.settled.map(function (r) { return r.key; }).join(','))
    : rows.map(function (r) { return r.key + ':' + r.label + (r.head ? '/h' : ''); }).join('|');
  if (el.getAttribute('data-ids') !== sig) {
    if (useGroupedFinish) {
      var failHtml = '<div class="ck-row head"><div class="ck-name">需处理（' + part.needAction.length + ' 项 · 已置顶）</div><span class="ck-right"></span></div>' +
        part.needAction.map(function (r) {
          return '<div class="ck-row" data-rkey="' + esc(r.key) + '">' + ckRowShell(r.fullName || r.label) + '</div>';
        }).join('');
      var settledRowsHtml = part.settled.map(function (r) {
        return '<div class="ck-row" data-rkey="' + esc(r.key) + '">' + ckRowShell(r.fullName || r.label) + '</div>';
      }).join('');
      var settledBlock = part.settled.length > 3
        ? ('<details class="ck-settled-fold"><summary><span>已完成 / 已跳过（' + part.settled.length + ' 项）</span><span class="ck-fold-chev">›</span></summary><div class="ck-settled-body">' + settledRowsHtml + '</div></details>')
        : ('<div class="ck-row head"><div class="ck-name">已完成 / 已跳过（' + part.settled.length + ' 项）</div><span class="ck-right"></span></div>' + settledRowsHtml);
      el.innerHTML = failHtml + settledBlock;
    } else {
      el.innerHTML = rows.map(function (r) {
        if (r.head) return '<div class="ck-row head">' + ckRowShell(r.label) + '</div>';
        return '<div class="ck-row' + (r.sub ? ' sub' : '') + '" data-rkey="' + esc(r.key) + '">' + ckRowShell(r.label) + '</div>';
      }).join('');
    }
    el.setAttribute('data-ids', sig);
  }
  taskRows.forEach(function (r) {
    var row = el.querySelector('.ck-row[data-rkey="' + r.key + '"]');
    if (!row) return;
    var e = ckBatch.per[r.key];
    var right;
    if (!e && typeof acctCheckinToday === 'function' && acctCheckinToday(r.st, r.acct)) {
      right = '<span class="ck-st ok">今日已签到</span>';
    } else if (!e) {
      right = '<span class="ck-st">等待中</span>';
    } else if (e.phase === 'doing') {
      right = '<span class="ck-st warn"><i class="mini-spin"></i>签到核验中…</span>';
    } else {
      var fv = ckFriendlyRowView(e);
      var effAct = fv.action;
      right = '<span class="ck-st' + (fv.cls ? ' ' + fv.cls : '') + '" title="' + esc(e.text || fv.text) + '">' + esc(fv.text) + '</span>';
      var canMarkDone = !ckBatch.running && fv.canMarkDone;
      if (effAct || canMarkDone) {
        right += '<span class="ck-acts">';
        if (effAct) {
          right += '<button type="button" class="ck-act" onclick="ckRowAction(\'' + escJs(r.st.id) + '\',\'' + escJs(r.acct.id) + '\',\'' + escJs(effAct) + '\')">' +
            ckActionLabel(effAct) + '</button>';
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
  var progRows = (Array.isArray(activeRunKeys) && activeRunKeys.length)
    ? taskRows.filter(function (r) { return activeRunKeys.indexOf(r.key) >= 0; })
    : taskRows;
  if (!progRows.length) progRows = taskRows;
  var totalN = progRows.length;
  var doneN = progRows.filter(function (r) { var e = ckBatch.per[r.key]; return e && e.phase === 'done'; }).length;
  var modeLabel = ckBatch.mode === 'all' ? '全部重新签到' : '跳过已签到';
  /* 币种分组：¥/$/积分/token 绝不跨币种相加冒充美元 */
  var earnedByUnit = {}, earnedUnitOrder = [];
  taskRows.forEach(function (r) {
    var e = ckBatch.per[r.key];
    if (e && e.phase === 'done' && e.kind === 'done' && e.text) {
      var mAmt = String(e.text).match(/\+\s*([\$¥￥])?\s*([0-9]+(?:\.[0-9]+)?)\s*(积分|次|tok(?:en)?s?)?/i);
      if (!mAmt) return;
      var unit = mAmt[3] ? (' ' + mAmt[3]) : (mAmt[1] || '');
      if (!unit) return; /* 无币种标记不猜 */
      if (!(unit in earnedByUnit)) { earnedByUnit[unit] = 0; earnedUnitOrder.push(unit); }
      earnedByUnit[unit] += parseFloat(mAmt[2]) || 0;
    }
  });
  var earnedParts = earnedUnitOrder.filter(function (u) { return earnedByUnit[u] > 0.0001; })
    .map(function (u) { return '+' + (u.charAt(0) === ' ' ? (earnedByUnit[u].toFixed(2).replace(/\.00$/, '') + u) : (u + earnedByUnit[u].toFixed(2))); });
  var earnedTxt = earnedParts.length ? (' · 本次已领 ' + earnedParts.join(' ')) : '';
  if (sub) {
    sub.textContent = ckBatch.running
      ? (modeLabel + ' · 已完成 ' + doneN + ' / ' + totalN + earnedTxt)
      : (modeLabel + (earnedTxt || ' · 余额进账与回执双核验'));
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
  var retryB = document.getElementById('ckFootRetryBtn');
  var reB = document.getElementById('ckFootReBtn');
  var failCntFoot = (!ckBatch.running && part) ? part.needAction.length : 0;
  if (stopB) stopB.style.display = ckBatch.running ? '' : 'none';
  if (retryB) {
    retryB.style.display = (!ckBatch.running && failCntFoot > 0) ? '' : 'none';
    if (failCntFoot > 0) retryB.textContent = '重试失败项 (' + failCntFoot + ')';
  }
  if (reB) {
    reB.style.display = ckBatch.running ? 'none' : '';
    reB.classList.toggle('btn-soft', failCntFoot > 0);
    reB.classList.toggle('btn-primary', failCntFoot === 0);
  }
  if (foot) foot.classList.add('show');
}
var _ckUiRaf = null;
var _ckUiTimer = null;
var _ckUiLastAt = 0;
var _ckUiDirty = false;
var _CK_UI_THROTTLE_MS = 500; /* 全局流畅:签到列表全量渲染降频,尾随补齐 */
function _flushCkUiNow(syncOverview) {
  if (_ckUiTimer) { clearTimeout(_ckUiTimer); _ckUiTimer = null; }
  if (_ckUiRaf) {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(_ckUiRaf);
    _ckUiRaf = null;
  }
  _ckUiDirty = false;
  _ckUiLastAt = Date.now();
  var ov = (typeof document !== 'undefined') ? document.getElementById('ckOverlay') : null;
  var ovOpen = !!(ov && ov.classList && ov.classList.contains('open'));
  if (ovOpen) {
    /* 签到弹窗打开期间总览只标脏不 morph，避免 8 路错峰持续多帧掉帧 */
    if (typeof _ovDirty !== 'undefined') _ovDirty = true;
    if (typeof _toolsDirty !== 'undefined') _toolsDirty = true;
    renderCkList();
  } else {
    if (syncOverview !== false && typeof refreshUiSync === 'function') refreshUiSync();
    renderCkList();
  }
}
function syncCkUi(forceNow) {
  if (forceNow) {
    _flushCkUiNow(true);
    return;
  }
  _ckUiDirty = true;
  var now = Date.now();
  var elapsed = now - _ckUiLastAt;
  if (elapsed >= _CK_UI_THROTTLE_MS && !_ckUiRaf) {
    if (_ckUiTimer) { clearTimeout(_ckUiTimer); _ckUiTimer = null; }
    _ckUiRaf = requestAnimationFrame(function () {
      _ckUiRaf = null;
      if (_ckUiDirty) _flushCkUiNow(true);
    });
    return;
  }
  if (!_ckUiTimer) {
    var wait = Math.max(16, _CK_UI_THROTTLE_MS - elapsed);
    _ckUiTimer = setTimeout(function () {
      _ckUiTimer = null;
      if (!_ckUiDirty || _ckUiRaf) return;
      _ckUiRaf = requestAnimationFrame(function () {
        _ckUiRaf = null;
        if (_ckUiDirty) _flushCkUiNow(true);
      });
    }, wait);
  }
}

  function openCkOverlay() {
    layerPush('ck');
    if (_ckUiTimer) { clearTimeout(_ckUiTimer); _ckUiTimer = null; }
    if (_ckUiRaf) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(_ckUiRaf);
      _ckUiRaf = null;
    }
    _ckUiDirty = false;
    _ckUiLastAt = Date.now();
    renderCkList(true);
    var ov = document.getElementById('ckOverlay');
    ov.classList.add('open');
    staggerModalRows(ov, '.ck-row');
  }
  function closeCkOverlay() {
    if (_ckUiTimer) { clearTimeout(_ckUiTimer); _ckUiTimer = null; }
    if (_ckUiRaf) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(_ckUiRaf);
      _ckUiRaf = null;
    }
    _ckUiDirty = false;
    var ov = document.getElementById('ckOverlay');
    if (ov) ov.classList.remove('open');
    layerPop('ck');
    renderCkList(true);
    if (typeof refreshUiSync === 'function') refreshUiSync();
  }
  function openCkModeSheet(forceChoose) {
    if (ckBatch.running) { openCkOverlay(); return; }
    /* v4.1.6: 允许刷新与一键签到并发执行 */
    if (connBatch.running) { tipMsg('正在批量检测连通 · 稍等再签到'); return; }
    if (keyBatch.running) { tipMsg('正在获取密钥 · 稍等再签到'); return; }
    if (ckStatBatch.running) { tipMsg('正在核验签到状态 · 稍等再签到'); return; }
    if (modelsBatch.running) { tipMsg('正在拉取模型 · 稍等再签到'); return; }
    if (reloginBatch.running) { tipMsg('正在重登恢复 · 稍等再签到'); return; }
    var taskRows = buildBatchAcctRows().filter(function (r) { return !r.head && ckBatchEligible(r.st, r.acct); }) /* R1 同一 eligible 口径 */;
    if (!taskRows.length) { tipMsg('暂无可签账号（待接入/关签/封禁已排除）'); return; }
    var doneCnt = 0, siteOffCnt = 0;
    taskRows.forEach(function (r) {
      if (acctCheckinToday(r.st, r.acct)) doneCnt++;
      else if (typeof isSiteCheckinDisabledToday === 'function' && isSiteCheckinDisabledToday(r.st)) siteOffCnt++;
    });
    var todoCnt = Math.max(0, taskRows.length - doneCnt - siteOffCnt);
    /* 真正的一键签到：有未签账号时跳过多余二选一弹窗直接开跑；仅全签完或主动点「重新签到」时弹范围选择 */
    if (!forceChoose && todoCnt > 0) {
      checkinAll(false, 'skip');
      return;
    }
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
  function retryFailedCheckinBatch() {
    if (ckBatch.running) return;
    var taskRows = buildBatchAcctRows().filter(function (r) { return !r.head && ckBatchEligible(r.st, r.acct); });
    var baseRunKeys = (Array.isArray(ckBatch.allRunKeys) && ckBatch.allRunKeys.length) ? ckBatch.allRunKeys : ckBatch.runKeys;
    var part = ckPartitionResultRows(taskRows, ckBatch.per || {}, { onlyFailed: true, runKeys: baseRunKeys });
    var onlyKeys = part.needAction.map(function (r) { return r.key; });
    if (!onlyKeys.length) { tipMsg('当前没有需要重试的失败项'); return; }
    var preservePer = {};
    Object.keys(ckBatch.per || {}).forEach(function (k) {
      if (onlyKeys.indexOf(k) < 0 && ckBatch.per[k] && ckBatch.per[k].phase === 'done') {
        preservePer[k] = ckBatch.per[k];
      }
    });
    checkinAll(false, 'skip', { onlyKeys: onlyKeys, preservePer: preservePer, allRunKeys: baseRunKeys });
  }
  function stopCheckinAll() {
    if (!ckBatch.running) return;
    ckBatch.stop = true;
    if (typeof bumpCkAbort === 'function') bumpCkAbort();
    if (ckBatch.abort) ckBatch.abort.stop();
    cancelNativeActiveOps({ webAct: true, http: true, closeWeb: true, force: true });
    cancelNativeWebLogin(activeWebLoginCb);
    if (typeof cancelQueuedWebLogins === 'function') cancelQueuedWebLogins();
    buildBatchAcctRows().forEach(function (r) {
      if (r.head) return;
      var e = ckBatch.per[r.key];
      if (!e || e.phase === 'doing') {
        ckBatch.per[r.key] = { phase: 'done', kind: 'skip_deferred', deferred: true, skipReason: 'stopped', text: '已停止' };
      }
    });
    syncCkUi(true);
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
  async function ckRowAction(id, acctId, overrideAct) {
    if (ckBatch.running) { tipMsg('请等当前批量签到完成或先点停止'); return; }
    var st = byId(id);
    if (!st) return;
    var acct = acctId ? acctById(st, acctId) : activeAcctOf(st);
    var rk = acctKeyOf(st, acct);
    var e = ckBatch.per[rk] || ckBatch.per[id] || {};
    var actName = overrideAct || e.action;
    if (!actName) { closeCkOverlay(); return; }
    if (actName === 'pick_btn') {
      closeCkOverlay();
      if (acct && acct.id !== st.activeAcctId) switchStationAccount(st.id, acct.id);
      if (typeof ckHubPickPage === 'function') { ckHubPickPage(id); return; }
    }
    if (actName === 'verify') {
      var vstV = makeAcctRunner(st, acct);
      var vUrl = e.verifyUrl || ((!st.ckPage && st.ckFound && st.ckFound.kind === 'page' && st.ckFound.url) ? st.ckFound.url : sub2CkPageUrl(st));
      var beforeV = readLiveBal(vstV);
      if (beforeV == null) {
        try { await refreshStation(vstV, { fast: true, skipCheckinMark: true, forceBalance: true }); } catch (e0) { typeof diagSwallow === 'function' && diagSwallow('04:4290', e0); }
        beforeV = readLiveBal(vstV);
      }
      if (ckSingles[rk] || ckActiveAccts[rk]) { tipMsg('当前账号正在签到中 · 稍等'); return; }
      ckActiveAccts[rk] = true;
      ckBatch.per[rk] = { phase: 'doing' };
      renderCkList();
      var vr;
      try { vr = await withNativeCheckinLock(vstV, function () { return runVisibleCheckinRelayMarked(vstV, vUrl, beforeV); }); }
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
    if (actName === 'disable_site_ck') { setStationCheckinDisabled(id, true); renderCkList(true); return; }
    if (actName === 'login') { doLogin(id); return; }
    if (actName === 'relogin') { doCheckin(id); return; }
    var vstM = makeAcctRunner(st, acct), beforeManual = readLiveBal(vstM);
    var url = (!st.ckPage && st.ckFound && st.ckFound.kind === 'page' && st.ckFound.url) ? st.ckFound.url : sub2CkPageUrl(st);
    withOriginWebLock(siteOrigin(vstM), async function () {
      await prepareAccountWebRequest(vstM);
      return await openWebNative(url, 'browse', acctDisplayName(st, acct) + ' · 签到', null, rk);
    }).then(async function (res) {
      if (!byId(id)) return;
      var _taughtM2 = saveTaughtCkPage(st, res);
      vstM = makeAcctRunner(st, acct);
      if (_taughtM2 && checkinToday(st)) {
        if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(vstM);
      }
      var r2 = await refreshStation(vstM, { manualRefresh: true, ignoreBusy: true, allowPagePeek: false });
      if (_taughtM2) {
        var _afterM2 = readLiveBal(vstM);
        var _deltaM2 = (r2 === 'ok' && beforeManual != null && _afterM2 != null && (_afterM2 - beforeManual) > 0.0001) ? (_afterM2 - beforeManual) : 0;
        if (!checkinToday(vstM) && _deltaM2 > 0 && !(typeof isReloginCk === 'function' && isReloginCk(vstM))) {
          recordCkIncome(vstM, _deltaM2, 'manual');
          markCheckinDone(vstM);
        }
        commitAcctRunner(vstM, { saveNow: true, skipShared: true });
        syncStationBgUi(id);
        tipMsg(describeTaughtCk(st, res) + (checkinToday(st) ? (' · 已同步今日已签到' + (_deltaM2 > 0 ? (' ' + fmtMoneyDelta(st, _deltaM2)) : '')) : ' · 已保存'), 3200, checkinToday(st) ? 'ok' : undefined);
        return;
      }
      reportCheckinResult(vstM, beforeManual, r2, '已打开签到页', '未检测到余额进账 · 如刚签到请稍后刷新核验');
      commitAcctRunner(vstM, { saveNow: true }); syncStationBgUi(id);
    }).catch(function () { tipMsg('未能确认账号会话或签到结果，请刷新后重试'); });
  }
  async function checkinAll(silent, mode, runOpts) {
    mode = (mode === 'all') ? 'all' : 'skip';
    runOpts = runOpts || {};
    var onlyKeyMap = null;
    if (Array.isArray(runOpts.onlyKeys) && runOpts.onlyKeys.length) {
      onlyKeyMap = Object.create(null);
      runOpts.onlyKeys.forEach(function (k) { onlyKeyMap[k] = true; });
    }
    if (ckBatch.running) { if (!silent) stopCheckinAll(); return; }
    if (connBatch.running) { if (!silent) tipMsg('正在批量检测连通 · 稍等再签到'); return; }
    if (keyBatch.running) { if (!silent) tipMsg('正在获取密钥 · 稍等再签到'); return; }
    if (ckStatBatch.running) { if (!silent) tipMsg('正在核验签到状态 · 稍等再签到'); return; }
    if (modelsBatch.running) { if (!silent) tipMsg('正在拉取模型 · 稍等再签到'); return; }
    if (reloginBatch.running) { if (!silent) tipMsg('正在重登恢复 · 稍等再签到'); return; }
    var ctl = makeBatchAbort();
    var batchDay = todayStr();
    var batchDeadlineAt = Date.now() + 5 * 60 * 1000;
    var isBatchAborted = function () { return ckBatch.stop || ctl.stopped || Date.now() >= batchDeadlineAt; };
    ckBatch = { running: true, stop: false, abort: ctl, silent: !!silent, mode: mode, per: Object.assign({}, runOpts.preservePer || {}), deadlineAt: batchDeadlineAt };
    /* 5 分钟截止真生效：到点取消原生在途/排队登录，race 立即收口，
       不再被重登链拖到 12 分钟+。 */
    if (typeof ctl.armDeadline === 'function') ctl.armDeadline(5 * 60 * 1000, function () {
      /* P1-6：仅归属当前在途批次的 deadline 才允许触发取消，严禁旧定时器误杀新批次与登录窗 */
      if (ctl.stopped || !ckBatch || ckBatch.abort !== ctl) return;
      ckBatch.stop = true;
      if (typeof bumpCkAbort === 'function') bumpCkAbort();
      cancelNativeActiveOps({ webAct: true, http: true, closeWeb: true, force: true });
      cancelNativeWebLogin(activeWebLoginCb);
      if (typeof cancelQueuedWebLogins === 'function') cancelQueuedWebLogins();
    });
    taskKeepAliveAcquire('镜站 · 批量签到运行中');
    if (!silent) openCkOverlay();
    syncCkUi();
    var okN = 0, alreadyN = 0, skipN = 0, deferSkipN = 0, siteOffN = 0, failN = 0;
    var siteDisabledMap = Object.create(null);
    var verifyQueue = [];
    var taskRows = buildBatchAcctRows().filter(function (r) {
      if (r.head || !ckBatchEligible(r.st, r.acct)) return false;
      if (onlyKeyMap && !onlyKeyMap[r.key]) return false;
      return true;
    }) /* R1 同一 eligible 口径 */;
    ckBatch.runKeys = taskRows.map(function (r) { return r.key; });
    ckBatch.allRunKeys = (Array.isArray(runOpts.allRunKeys) && runOpts.allRunKeys.length) ? runOpts.allRunKeys.slice() : ckBatch.runKeys.slice();
    if (!taskRows.length) {
      if (typeof ctl.clearDeadline === 'function') ctl.clearDeadline();
      ctl.stop();
      ckBatch.running = false; ckBatch.abort = null; syncCkUi();
      taskKeepAliveRelease();
      if (!silent) { closeCkOverlay(); tipMsg('暂无可签账号（待接入/关签/封禁已排除）'); }
      return;
    }
    /* 双轨并发预热（同源严格互斥）：按站点 origin 拆为「纯 API 轨（最高 8 路）」与
       「离屏页面/重登/首访轨（4 路）」，点下「一键签到」第 1 秒双轨同时起跑，
       API 站秒级跑完的同时 4 个离屏 WebView 槽全程满载不闲置。 */
    var _origHasHeavy = Object.create(null);
    taskRows.forEach(function (r) {
      var okSite = siteOrigin(r.st) || r.st.id;
      var okApi = r.st && r.st.apiHost ? originOf(upHttps(r.st.apiHost)) : '';
      if (ckIsBatchPageHeavy(r.st)) {
        _origHasHeavy[okSite] = true;
        if (okApi) _origHasHeavy[okApi] = true;
      }
    });
    for (var _hpPass = 0; _hpPass < 4; _hpPass++) {
      var _hpChanged = false;
      taskRows.forEach(function (r) {
        var okSite = siteOrigin(r.st) || r.st.id;
        var okApi = r.st && r.st.apiHost ? originOf(upHttps(r.st.apiHost)) : '';
        if (okApi && (_origHasHeavy[okSite] || _origHasHeavy[okApi])) {
          if (!_origHasHeavy[okSite]) { _origHasHeavy[okSite] = true; _hpChanged = true; }
          if (!_origHasHeavy[okApi]) { _origHasHeavy[okApi] = true; _hpChanged = true; }
        }
      });
      if (!_hpChanged) break;
    }
    var _rowIsHeavyTrack = function (r) {
      var okSite = siteOrigin(r.st) || r.st.id;
      var okApi = r.st && r.st.apiHost ? originOf(upHttps(r.st.apiHost)) : '';
      return !!(_origHasHeavy[okSite] || (okApi && _origHasHeavy[okApi]));
    };
    var apiTaskRows = taskRows.filter(function (r) { return !_rowIsHeavyTrack(r); });
    var pageTaskRows = taskRows.filter(function (r) { return _rowIsHeavyTrack(r); });
    var orderedTaskRows = apiTaskRows.concat(pageTaskRows);
    var runBatchCheckinRow = async function (tr) {
        var st = tr.st, acct = tr.acct, rk = tr.key;
        if (ckBatch.stop || ctl.stopped) {
          ckBatch.per[rk] = { phase: 'done', kind: 'skip_deferred', deferred: true, skipReason: 'stopped', text: '已停止' };
          syncCkUi();
          return;
        }
        if (mode === 'skip' && acctCheckinToday(st, acct)) {
          ckBatch.per[rk] = { phase: 'done', kind: 'already', skipped: true, text: '今日已签 · 已跳过' };
              alreadyN++; skipN++;
          syncCkUi();
          return;
        }
        if (ckSingles[rk]) {
          ckBatch.per[rk] = { phase: 'done', kind: 'skip_deferred', deferred: true, skipReason: 'single_busy', text: '单站签到进行中 · 已避让' };
          deferSkipN++;
          syncCkUi();
          return;
        }
        var origKeyCk = siteOrigin(st) || st.id;
        if (mode === 'skip' && ((typeof isSiteCheckinDisabledToday === 'function' && isSiteCheckinDisabledToday(st)) || siteDisabledMap[origKeyCk])) {
          ckBatch.per[rk] = { phase: 'done', kind: 'site_disabled', skipped: true, followSkip: true, action: 'disable_site_ck', text: '同站已关闭签到 · 自动跳过' };
          siteOffN++;
          syncCkUi();
          return;
        }
        ckActiveAccts[rk] = true;
        if (acct) acct._refGen = (Number(acct._refGen) || 0) + 1;
        ckBatch.per[rk] = { phase: 'doing' };
        syncCkUi();
        var vst = makeAcctRunner(st, acct);
        var r;
        try {
          try { r = await ctl.race(autoCheckin(vst, { force: mode === 'all', isAborted: isBatchAborted, deadlineAt: batchDeadlineAt })); }
          catch (e) { r = { kind: 'fail', text: '签到异常' }; }
          if (ckBatchRetryable(r, vst) && !isBatchAborted()) {
            var waited = await ctl.race(sleepMs(900));
            if (waited !== BATCH_ABORTED && !isBatchAborted()) {
              try { r = await ctl.race(autoCheckin(vst, { force: mode === 'all', isAborted: isBatchAborted, deadlineAt: batchDeadlineAt })); }
              catch (e2) { r = { kind: 'fail', text: '签到异常' }; }
            }
          }
        } finally {
          delete ckActiveAccts[rk];
        }
        if (r === BATCH_ABORTED || ckBatch.stop || ctl.stopped) {
          ckBatch.per[rk] = { phase: 'done', kind: 'skip_deferred', deferred: true, skipReason: 'stopped', text: '已停止' };
          syncCkUi();
          return;
        }
        commitAcctRunner(vst);
        if (r.kind === 'site_disabled') {
          siteDisabledMap[origKeyCk] = r.detail || r.text || '站方已关闭签到';
          ckBatch.per[rk] = { phase: 'done', kind: 'site_disabled', skipped: true, action: 'disable_site_ck', text: r.text || '站方已关闭签到（今日自动跳过）' };
          siteOffN++;
          syncCkUi();
          return;
        }
        var _storedKind = (r.kind === 'skip' && !r.skipTerminal) ? 'skip_deferred' : r.kind;
        ckBatch.per[rk] = { phase: 'done', kind: _storedKind, deferred: _storedKind === 'skip_deferred', skipReason: r.skipReason || '', text: r.text, action: r.action || null, verifyUrl: r.verifyUrl || null, amtSrc: r.amtSrc || null };
        if (r.kind === 'done') okN++;
        else if (r.kind === 'already') alreadyN++;
        else if (r.kind === 'skip') { deferSkipN++; }
        else {
          failN++;
          // P1-8: 每日首开静默轮在前台可见时同样排队执行安全验证；不可见时写明原因提示打开 App
          if (r.kind === 'verify' && hasWebBridge()) {
            var appVisibleNow = (typeof document === 'undefined') || document.visibilityState !== 'hidden';
            if (!silent || appVisibleNow) {
              verifyQueue.push({ st: st, acct: acct, rk: rk, url: r.verifyUrl || sub2CkPageUrl(st), before: readLiveBal(vst) });
            } else {
              try { pushLocalDiag('daily-ck', acctDisplayName(st, acct), 0, '[silent_need_visible] 安全验证型签到需打开镜站前台完成', 'INFO'); } catch (eSv) { typeof diagSwallow === 'function' && diagSwallow('04:4406', eSv); }
            }
          }
        }
        syncCkUi();
    };
    try {
      var _ckPoolPromises = [];
      if (apiTaskRows.length) {
        _ckPoolPromises.push(runAcctTasksByStationPool(apiTaskRows, 6, runBatchCheckinRow, { kind: 'checkin', baseLimit: 4, abortCtl: ctl }));
      }
      if (pageTaskRows.length) {
        _ckPoolPromises.push(runAcctTasksByStationPool(pageTaskRows, 3, runBatchCheckinRow, { kind: 'checkin', baseLimit: 3, abortCtl: ctl }));
      }
      await Promise.all(_ckPoolPromises);
      for (var vi = 0; vi < verifyQueue.length; vi++) {
        if (isBatchAborted()) break;
        var vq = verifyQueue[vi];
        if (!byId(vq.st.id)) continue;
        ckBatch.per[vq.rk] = { phase: 'doing' };
        renderCkList();
        var vstV = makeAcctRunner(vq.st, vq.acct);
        ckActiveAccts[vq.rk] = true;
        var vr;
        try { vr = await ctl.race(withNativeCheckinLock(vstV, function () { return runVisibleCheckinRelayMarked(vstV, vq.url, vq.before, { isAborted: isBatchAborted, deadlineAt: batchDeadlineAt }); })); }
        catch (eVq) { vr = { kind: 'fail', text: '签到异常' }; }
        finally { delete ckActiveAccts[vq.rk]; }
        if (vr === BATCH_ABORTED || ckBatch.stop || ctl.stopped) {
          ckBatch.per[vq.rk] = { phase: 'done', kind: 'skip_deferred', deferred: true, skipReason: 'stopped', text: '已停止' };
          renderCkList();
          break;
        }
        commitAcctRunner(vstV);
        var _vrKind = (vr.kind === 'skip' && !vr.skipTerminal) ? 'skip_deferred' : vr.kind;
        ckBatch.per[vq.rk] = { phase: 'done', kind: _vrKind, deferred: _vrKind === 'skip_deferred', skipReason: vr.skipReason || '', text: vr.text, action: vr.action || null, verifyUrl: vr.verifyUrl || vq.url, amtSrc: vr.amtSrc || null };
        if (vr.kind === 'done') { okN++; failN = Math.max(0, failN - 1); }
        else if (vr.kind === 'already') { alreadyN++; failN = Math.max(0, failN - 1); }
        else if (vr.kind === 'skip') { deferSkipN++; failN = Math.max(0, failN - 1); }
        syncCkUi();
      }
    } finally {
      if (typeof ctl.clearDeadline === 'function') ctl.clearDeadline();
      ckBatch.running = false;
      ckBatch.abort = null;
      syncCkUi(true);
      taskKeepAliveRelease();
      flushQueuedShortcut();
    }
    if (ckBatch.stop || ctl.stopped) return;
    if (!ckBatch.stop) {
      var allSettled = taskRows.every(function (tr2) {
        var e2 = ckBatch.per[tr2.key];
        return e2 && e2.phase === 'done' && !e2.deferred && (e2.kind === 'done' || e2.kind === 'already' || e2.kind === 'skip' || e2.kind === 'site_disabled');
      });
      writeDailyCk(silent ? 'auto' : 'manual', silent ? dailySummaryText() : '', { day: batchDay, complete: allSettled });
    }
    /* R5：用户手动批量签到有成功（到账/新确认已签）同样触发后台
       静默自动开启；静默每日轮不触发（不弹确认打扰），明确关闭尊重
       由 enableBgCheckinAfterManual 决策。 */
    if (!silent && (okN > 0 || Math.max(0, alreadyN - skipN) > 0)
        && typeof enableBgCheckinAfterManual === 'function') {
      try { enableBgCheckinAfterManual('batch-checkin'); } catch (eBgBatch) { typeof diagSwallow === 'function' && diagSwallow('04:bg-batch-enable', eBgBatch); }
    }
    if (silent) return;
    var parts = [];
    var freshAlready = Math.max(0, alreadyN - skipN);
    if (okN) parts.push('到账成功 ' + okN + ' 个');
    if (skipN) parts.push('跳过已签 ' + skipN + ' 个');
    if (deferSkipN) parts.push('避让/跳过 ' + deferSkipN + ' 个');
    if (freshAlready) parts.push('无新进账 ' + freshAlready + ' 个');
    if (siteOffN) parts.push('站方未开签 ' + siteOffN + ' 个');
    if (failN) parts.push('未进账 ' + failN + ' 个');
    if (okN > 0 && window.YouthMotion && typeof window.YouthMotion.burstConfetti === 'function') {
      window.YouthMotion.burstConfetti(34);
    }
    tipMsg(parts.length
      ? ('签到完成 · ' + parts.join(' · '))
      : '签到完成 · 结果看清单', 0, failN ? 'warn' : 'ok');
  }

