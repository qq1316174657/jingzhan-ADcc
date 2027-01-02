/* ================= 苹果官网文档格式：站点页（整理 / 刷新 / + 统一一排） ================= */
function aggregateOverviewLive() {
  var realUsd = 0, demoUsd = 0, realPts = 0, realBalCnt = 0, demoBalCnt = 0;
  var realCny = 0, demoCny = 0;
  var todayCost = 0, todayCostCny = 0, hasTodayCost = false, expiredAccts = 0, lastUpd = null;
  var bucketMap = {};
  var subStations = [], directStations = [], lowBalStations = [], expiringSubs = 0;
  function ensureBucket(st) {
    var b = assetBucketOf(st);
    if (!bucketMap[b.key]) {
      bucketMap[b.key] = {
        key: b.key, label: b.label, sym: b.sym, suffix: b.suffix,
        dec: b.dec, order: b.order, compactTokens: !!b.compactTokens,
        total: 0, count: 0, items: []
      };
    }
    return bucketMap[b.key];
  }
  function liveTodayCostForToday(st, liveObj) {
    if (!liveObj || liveObj.todayCost == null || !isFinite(Number(liveObj.todayCost))) return null;
    var stDay = typeof stationTodayStr === 'function' ? stationTodayStr(st) : todayStr();
    var costDay = liveObj.todayCostDay || (liveObj.updatedAt ? fmtLocalDate(new Date(Number(liveObj.updatedAt))) : '');
    if (costDay && costDay !== stDay) return null;
    return Number(liveObj.todayCost);
  }
  stations.forEach(function (st, stIdx) {
    syncActiveToAccount(st);
    var c = dispCur(st);
    var bm = billingModeOf(st);
    if (bm === 'subscription') {
      var dl = subscriptionDaysLeft(st);
      if (dl != null && dl <= 3) expiringSubs++;
      subStations.push({ st: st, pageIdx: stIdx + 1, daysLeft: dl });
    } else if (bm === 'payg' || bm === 'unmetered') {
      directStations.push({ st: st, pageIdx: stIdx + 1, mode: bm });
    }
    if (isStationLowBalance(st)) lowBalStations.push({ st: st, pageIdx: stIdx + 1 });
    var stBucketVal = 0, stHasBucketVal = false;
    ensureAccounts(st).forEach(function (a) {
      if (resolveAcctLoginView(st, a).expired) expiredAccts++;
      if (a.live && a.live.updatedAt && (!lastUpd || a.live.updatedAt > lastUpd)) lastUpd = a.live.updatedAt;
      if (a.live) {
        var lb = (a.live.balance != null) ? Number(a.live.balance)
          : ((a.live.keyQuota && a.live.keyQuota.remaining != null) ? Number(a.live.keyQuota.remaining) : null);
        if (lb != null && isFinite(lb)) {
          var dispAmt = c.tokens ? (lb * (st.quotaPerUnit || 500000)) : (c.key === 'USD' ? lb : (lb * c.rate));
          stBucketVal += dispAmt;
          stHasBucketVal = true;
          if (c.points) realPts += lb;
          else if (c.key === 'CNY') { realCny += lb; realBalCnt++; }
          else if (c.key === 'USD' && !c.tokens && !c.requests && !c.custom) { realUsd += lb; realBalCnt++; }
          else { realBalCnt++; }
        }
        var tc = liveTodayCostForToday(st, a.live);
        if (tc != null && !c.tokens && !c.points && !c.requests && !c.custom) {
          if (c.key === 'USD') {
            todayCost += tc;
            hasTodayCost = true;
          } else if (c.key === 'CNY') {
            var tcCny = (!c.native && c.rate && isFinite(Number(c.rate)) && Number(c.rate) > 0) ? (tc * Number(c.rate)) : tc;
            todayCostCny += tcCny;
            hasTodayCost = true;
          }
        }
      } else if (a.id === 'default' && a.seed && a.seed.balance != null && !c.tokens && !c.points && !c.requests && !c.custom) {
        if (c.key === 'CNY') demoCny += Number(a.seed.balance) || 0;
        else if (c.key === 'USD') demoUsd += Number(a.seed.balance) || 0;
        demoBalCnt++;
      }
    });
    if (stHasBucketVal) {
      var bk = ensureBucket(st);
      bk.total += stBucketVal;
      bk.count++;
      bk.items.push({ st: st, pageIdx: stIdx + 1, val: stBucketVal });
    }
    /* 双资产积分汇总（如方舟等「额度 + 积分」站）：不重复计入纯积分站，把副资产积分独立并入积分资产桶 */
    if (!c.points) {
      var stDualPts = 0, stHasDualPts = false;
      ensureAccounts(st).forEach(function (aP) {
        if (aP && aP.live && aP.live.points != null && isFinite(Number(aP.live.points)) && Number(aP.live.points) > 0) {
          stDualPts += Number(aP.live.points);
          stHasDualPts = true;
        }
      });
      if (stHasDualPts) {
        realPts += stDualPts;
        if (!bucketMap.POINTS) {
          bucketMap.POINTS = { key: 'POINTS', label: '积分资产', sym: '', suffix: ' 积分', dec: 0, order: 15, compactTokens: false, total: 0, count: 0, items: [] };
        }
        bucketMap.POINTS.total += stDualPts;
        bucketMap.POINTS.count++;
        bucketMap.POINTS.items.push({ st: st, pageIdx: stIdx + 1, val: stDualPts, isDualPoints: true });
      }
    }
  });
  var bucketList = Object.keys(bucketMap).map(function (k) { return bucketMap[k]; }).sort(function (a, b) {
    return (a.order - b.order) || a.label.localeCompare(b.label);
  });
  var inc = aggregateCkIncome();
  var todayCkUsd = 0;
  var today = todayStr();
  for (var i = 0; i < ckLedger.length; i++) {
    var it = ckLedger[i];
    if (it && it.day === today && !it.tokens && !it.points && it.currency !== 'CNY' && it.usd > 0) todayCkUsd += Number(it.usd) || 0;
  }
  return {
    realUsd: realUsd, demoUsd: demoUsd, realPts: realPts, realCny: realCny, demoCny: demoCny,
    realBalCnt: realBalCnt, demoBalCnt: demoBalCnt,
    buckets: bucketList, subStations: subStations, directStations: directStations, lowBalStations: lowBalStations, expiringSubs: expiringSubs,
    todayCost: todayCost, todayCostCny: todayCostCny, hasTodayCost: hasTodayCost,
    todayCkUsd: todayCkUsd, todayCkCnt: inc.todayCnt || 0,
    expiredAccts: expiredAccts, lastUpd: lastUpd
  };
}
var ALERT_IGNORED_LS = 'relayAlertIgnoredV1';
var _alertIgnoredCache = null;

function _loadIgnoredAlertsMap() {
  if (_alertIgnoredCache && typeof _alertIgnoredCache === 'object') return _alertIgnoredCache;
  var map = {};
  try {
    var raw = localStorage.getItem(ALERT_IGNORED_LS);
    if (raw) {
      var parsed = (typeof safeJsonParseNoProto === 'function') ? safeJsonParseNoProto(raw) : JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) map = parsed;
    }
  } catch (eIg) { typeof diagSwallow === 'function' && diagSwallow('02:igLoad', eIg); }
  _alertIgnoredCache = map;
  return map;
}

function _saveIgnoredAlertsMap(map) {
  _alertIgnoredCache = map || {};
  try {
    localStorage.setItem(ALERT_IGNORED_LS, JSON.stringify(_alertIgnoredCache));
  } catch (eIgS) { typeof diagSwallow === 'function' && diagSwallow('02:igSave', eIgS); }
}

function formatAlertReadableText(raw, maxLen) {
  var s = String(raw || '').trim();
  if (!s) return '';
  /* 将形如 账密校验失败：{"code":401,"message":"invalid email or password",...} 里的 JSON 提炼为清晰人话 */
  s = s.replace(/\{[^{}]{8,400}\}/g, function (blk) {
    try {
      var j = (typeof safeJsonParseNoProto === 'function') ? safeJsonParseNoProto(blk) : JSON.parse(blk);
      if (j && typeof j === 'object') {
        var em = (j.error && typeof j.error === 'object')
          ? (j.error.message || j.error.detail || j.error.msg || j.error.code || '')
          : (typeof j.error === 'string' ? j.error : '');
        var msg = em || j.message || j.detail || j.msg || j.reason || '';
        var code = j.code || (j.error && j.error.code) || '';
        if (msg) return String(msg) + (code && String(msg).indexOf(String(code)) < 0 ? (' (' + code + ')') : '');
      }
    } catch (eFmt) { typeof diagSwallow === 'function' && diagSwallow('02:fmtJson', eFmt); }
    return blk;
  });
  s = s.replace(/\s+/g, ' ').trim();
  var lim = maxLen || 96;
  if (s.length > lim) {
    s = s.slice(0, lim).replace(/[\s·,，;；\-]+$/, '') + '…';
  }
  return s;
}

function autoClearIgnoredAlertForStation(stId, acctId) {
  if (!stId) return false;
  var map = _loadIgnoredAlertsMap();
  var keys = Object.keys(map);
  if (!keys.length) return false;
  var aid = acctId ? String(acctId) : '';
  var removed = false;
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var rec = map[k];
    if (!rec) { delete map[k]; removed = true; continue; }
    if (String(rec.stId || '') === String(stId) && (!aid || !rec.acctId || String(rec.acctId) === aid)) {
      delete map[k];
      removed = true;
    }
  }
  if (removed) {
    _saveIgnoredAlertsMap(map);
    syncNavAlertDots();
    var sh = document.getElementById('alertCenterSheet');
    if (sh && sh.classList.contains('open')) renderAlertCenterSheet();
    var bell = document.getElementById('ovAlertBellBtn');
    if (bell && typeof syncOverviewAlertBellInPlace === 'function') {
      try { syncOverviewAlertBellInPlace(); } catch (eSync) { typeof diagSwallow === 'function' && diagSwallow('02:bellSync', eSync); }
    }
  }
  return removed;
}

function collectRawActionableAlerts() {
  var list = [];
  var now = Date.now();
  var stByName = Object.create(null);
  (stations || []).forEach(function (st) {
    if (st && st.id && st.name) stByName[String(st.name).toLowerCase()] = st;
  });

  /* 1. 本地聚合网关近期异常与熔断 */
  if (typeof getGwRecentAlertSummary === 'function' && typeof gwRuntime === 'object' && gwRuntime && gwRuntime.running) {
    var gwAl = getGwRecentAlertSummary();
    if (gwAl && gwAl.items && gwAl.items.length) {
      gwAl.items.slice(0, 6).forEach(function (t) {
        var matchedSt = stByName[String(t.stName || '').toLowerCase()] || null;
        var stId = matchedSt ? matchedSt.id : '';
        var acctId = (matchedSt && typeof activeAcctOf === 'function' && activeAcctOf(matchedSt)) ? (activeAcctOf(matchedSt).id || 'default') : 'default';
        var igKey = stId ? ('gw:' + stId + '::' + acctId) : ('gwName:' + String(t.stName || ''));
        list.push({
          key: igKey,
          stId: stId,
          acctId: acctId,
          stName: t.stName || '上游',
          group: 'gateway',
          sev: 1,
          tag: '网关 ' + (t.status || '异常'),
          cls: 'err',
          title: t.stName + (t.model ? (' · ' + t.model) : ''),
          desc: formatAlertReadableText(t.err || ('近期 ' + t.count + ' 次转发失败，可排查路由或重置冷却'), 96),
          actLabel: '排查路由',
          actJs: t.model
            ? ('closeAlertCenterSheet();openGatewaySheet();setTimeout(function(){if(typeof jumpGwInspectModel===\'function\')jumpGwInspectModel(\'' + escJs(t.model) + '\');},220)')
            : 'closeAlertCenterSheet();openGatewaySheet()'
        });
      });
    } else if (gwAl && gwAl.breakerCount > 0) {
      list.push({
        key: 'gw:breaker',
        stId: '',
        acctId: '',
        stName: '本地网关',
        group: 'gateway',
        sev: 2,
        tag: '网关熔断',
        cls: 'warn',
        title: gwAl.breakerCount + ' 条路由冷却中',
        desc: '部分上游节点因连续失败已暂时隔离，可前往网关查看或重置冷却',
        actLabel: '去网关',
        actJs: 'closeAlertCenterSheet();openGatewaySheet()'
      });
    }
  }

  /* 2. 全站每家站点、每个账号的异常（与 acctIsWarn 完全同口径，包含所有「不通」/超时/限流/读取异常） */
  (stations || []).forEach(function (st) {
    if (!st || !st.id) return;
    if (typeof syncActiveToAccount === 'function') syncActiveToAccount(st);
    var accts = (typeof ensureAccounts === 'function') ? ensureAccounts(st) : [activeAcctOf(st)];
    var isMulti = accts.length > 1;
    var baseName = st.name || st.id;

    accts.forEach(function (a, aIdx) {
      if (!a) return;
      var acctId = a.id ? String(a.id) : 'default';
      var isAct = !st.activeAcctId || st.activeAcctId === acctId || aIdx === 0 && !isMulti;
      var dispTitle = isMulti ? (baseName + ' · ' + (a.label || (aIdx === 0 ? '主号' : ('小号 ' + aIdx)))) : baseName;
      var igKey = 'st:' + st.id + '::' + acctId;
      var detailJs = 'closeAlertCenterSheet();openStationDetailById(\'' + escJs(st.id) + '\',\'' + escJs(acctId) + '\')';

      if (typeof isAcctBanned === 'function' && isAcctBanned(st, a)) {
        var banRsn = (typeof acctBanReasonOf === 'function') ? acctBanReasonOf(st, a) : '';
        list.push({
          key: igKey,
          stId: st.id,
          acctId: acctId,
          stName: dispTitle,
          group: 'auth',
          sev: 1,
          tag: '账号封禁',
          cls: 'err',
          title: dispTitle,
          desc: formatAlertReadableText(banRsn ? ('账号已被封禁：' + banRsn) : '账号已被站点封禁，请联系管理员或更换账号', 96),
          actLabel: '查看',
          actJs: detailJs
        });
        return;
      }

      if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, a)) return;

      var rbt = isAct ? String(st.reloginBlockText || '') : String(a.reloginBlockText || '');
      var rbCode = isAct ? String(st.reloginBlock || '') : String(a.reloginBlock || '');
      if (rbt && (/账密校验失败|INVALID_CREDENTIALS|密码错误|账号或密码/i.test(rbt) || rbCode === 'password' || rbCode === 'origin_mismatch' || rbCode === 'vault_missing')) {
        list.push({
          key: igKey,
          stId: st.id,
          acctId: acctId,
          stName: dispTitle,
          group: 'auth',
          sev: 1,
          tag: '账密错误',
          cls: 'err',
          title: dispTitle,
          desc: formatAlertReadableText(rbt || '自动重登账密校验失败，请更新密码后重新登录', 96),
          actLabel: '改密码',
          actJs: 'closeAlertCenterSheet();openStationAccountAction(\'' + escJs(st.id) + '\',\'' + escJs(acctId) + '\',\'pw\')'
        });
        return;
      }

      var cred = (typeof getCredReadOnly === 'function') ? (getCredReadOnly(st, a) || {}) : {};
      var lview = (typeof resolveAcctLoginView === 'function') ? resolveAcctLoginView(st, a, cred) : { expired: false };
      if (a.state === 'needlogin' || lview.expired || cred.expired || (isAct && st.sessionState === 'expired')) {
        list.push({
          key: igKey,
          stId: st.id,
          acctId: acctId,
          stName: dispTitle,
          group: 'auth',
          sev: 2,
          tag: rbCode ? '重登受阻' : '登录过期',
          cls: 'warn',
          title: dispTitle,
          desc: formatAlertReadableText(rbt || (cred.token ? '网页登录态已失效（访问令牌仍保活余额，重登可恢复签到）' : '网页登录态已失效，需重新登录恢复刷新与签到'), 96),
          actLabel: '去登录',
          actJs: detailJs
        });
        return;
      }

      var cs = (typeof connSummaryFor === 'function') ? connSummaryFor(st, a) : null;
      if (cs && !cs.ok && !cs.staleModel && !cs.skipped) {
        var cTxt = String(cs.text || '').trim();
        if (/401|密钥无效|无效密钥|密钥被拒|unauthorized/i.test(cTxt)) {
          list.push({
            key: igKey,
            stId: st.id,
            acctId: acctId,
            stName: dispTitle,
            group: 'cred',
            sev: 2,
            tag: '密钥 401',
            cls: 'err',
            title: dispTitle,
            desc: formatAlertReadableText(cTxt || 'API 密钥失效（401），请重新获取或更换', 96),
            actLabel: '换密钥',
            actJs: 'closeAlertCenterSheet();openStationAccountAction(\'' + escJs(st.id) + '\',\'' + escJs(acctId) + '\',\'key\')'
          });
          return;
        }
        if (/403|分组|权限|WAF|拦截|客户端身份/i.test(cTxt)) {
          list.push({
            key: igKey,
            stId: st.id,
            acctId: acctId,
            stName: dispTitle,
            group: 'cred',
            sev: 3,
            tag: '权限 403',
            cls: 'warn',
            title: dispTitle,
            desc: formatAlertReadableText(cTxt || '接口返回 403，可能分组无权或触发风控', 96),
            actLabel: '查看',
            actJs: detailJs
          });
          return;
        }
        if (/500|502|503|504|上游|不可用/i.test(cTxt)) {
          list.push({
            key: igKey,
            stId: st.id,
            acctId: acctId,
            stName: dispTitle,
            group: 'upstream',
            sev: 3,
            tag: '上游故障',
            cls: 'warn',
            title: dispTitle,
            desc: formatAlertReadableText(cTxt || '站方上游服务暂时不可用，可暂关调用', 96),
            actLabel: '查看',
            actJs: detailJs
          });
          return;
        }
        var connTag = '探测不通';
        if (/402|余额不足|额度不足|欠费/i.test(cTxt)) connTag = '额度不足';
        else if (/429|限流|过于频繁/i.test(cTxt)) connTag = '限流 429';
        else if (/超时|timeout/i.test(cTxt)) connTag = '连接超时';
        else if (/模型不可用|model_not_found|404/i.test(cTxt)) connTag = '模型不通';
        list.push({
          key: igKey,
          stId: st.id,
          acctId: acctId,
          stName: dispTitle,
          group: 'conn',
          sev: 3,
          tag: connTag,
          cls: 'warn',
          title: dispTitle,
          desc: formatAlertReadableText(cTxt || '模型连通性探测未通，点击查看详情或重测', 96),
          actLabel: '查看',
          actJs: detailJs
        });
        return;
      }

      if (a.state === 'error' || (isAct && st.state === 'error')) {
        var errMsg = a.lastFail || (isAct ? (st.lastFail || st.sessionError || st.tokenError) : '') || '站点接口读取异常，可检查网络或重试';
        list.push({
          key: igKey,
          stId: st.id,
          acctId: acctId,
          stName: dispTitle,
          group: 'conn',
          sev: 3,
          tag: '读取异常',
          cls: 'warn',
          title: dispTitle,
          desc: formatAlertReadableText(errMsg, 96),
          actLabel: '查看',
          actJs: detailJs
        });
        return;
      }

      if (isAct && st._gwStat && st._gwStat.lastStatus >= 500 && st._gwStat.lastAt && (now - Number(st._gwStat.lastAt)) < 30 * 60 * 1000) {
        var alreadyGw = list.some(function (x) { return x.group === 'gateway' && x.stId === st.id; });
        if (!alreadyGw) {
          list.push({
            key: 'gw:' + st.id + '::' + acctId,
            stId: st.id,
            acctId: acctId,
            stName: dispTitle,
            group: 'gateway',
            sev: 2,
            tag: '网关 ' + st._gwStat.lastStatus,
            cls: 'err',
            title: dispTitle + (st._gwStat.lastModel ? (' · ' + st._gwStat.lastModel) : ''),
            desc: formatAlertReadableText(st._gwStat.lastError || ('最近网关调用失败 HTTP ' + st._gwStat.lastStatus), 96),
            actLabel: '查看',
            actJs: detailJs
          });
        }
      }
    });
  });

  list.sort(function (a, b) { return a.sev - b.sev; });
  return list;
}

function collectOverviewAlertBuckets() {
  var raw = collectRawActionableAlerts();
  var igMap = _loadIgnoredAlertsMap();
  var rawKeySet = Object.create(null);
  raw.forEach(function (it) { rawKeySet[it.key] = true; });
  /* 自动退出忽略组：若已忽略账号测通成功（cs.ok）或已不再处于异常状态，自动移出忽略组 */
  var igChanged = false;
  var stById = Object.create(null);
  (stations || []).forEach(function (st) { if (st && st.id) stById[st.id] = st; });
  Object.keys(igMap).forEach(function (k) {
    var rec = igMap[k];
    if (!rec) { delete igMap[k]; igChanged = true; return; }
    if (rec.stId && !stById[rec.stId]) { delete igMap[k]; igChanged = true; return; }
    if (rec.stId && stById[rec.stId]) {
      var st0 = stById[rec.stId];
      var accts0 = (typeof ensureAccounts === 'function') ? ensureAccounts(st0) : [];
      var a0 = null;
      if (rec.acctId && accts0.length) {
        for (var ai = 0; ai < accts0.length; ai++) {
          if (accts0[ai] && String(accts0[ai].id || 'default') === String(rec.acctId)) { a0 = accts0[ai]; break; }
        }
      }
      if (!a0 && typeof activeAcctOf === 'function') a0 = activeAcctOf(st0);
      var cs0 = (typeof connSummaryFor === 'function') ? connSummaryFor(st0, a0) : null;
      if (cs0 && cs0.ok === true && Number(cs0.at || 0) >= Number(rec.ignoredAt || 0)) {
        delete igMap[k];
        igChanged = true;
        return;
      }
    }
    if (!rawKeySet[k]) {
      delete igMap[k];
      igChanged = true;
    }
  });
  if (igChanged) _saveIgnoredAlertsMap(igMap);

  var active = [], ignored = [];
  raw.forEach(function (it) {
    if (igMap[it.key]) {
      ignored.push(Object.assign({}, it, { ignoredAt: Number(igMap[it.key].ignoredAt) || Date.now() }));
    } else {
      active.push(it);
    }
  });
  return { active: active, ignored: ignored };
}

function collectOverviewActionableAlerts() {
  return collectOverviewAlertBuckets().active;
}

function ignoreAlertCenterItem(key, stId, acctId, stName, tag) {
  if (!key) return;
  var map = _loadIgnoredAlertsMap();
  map[key] = {
    key: String(key),
    stId: String(stId || ''),
    acctId: String(acctId || ''),
    stName: String(stName || ''),
    tag: String(tag || ''),
    ignoredAt: Date.now()
  };
  _saveIgnoredAlertsMap(map);
  if (typeof doHaptic === 'function') doHaptic('tick');
  renderAlertCenterSheet();
  syncOverviewAlertBellInPlace();
  if (typeof tipMsg === 'function') tipMsg('已加入忽略组 · 测通成功后将自动移出');
}

function unignoreAlertCenterItem(key) {
  if (!key) return;
  var map = _loadIgnoredAlertsMap();
  if (map[key]) {
    delete map[key];
    _saveIgnoredAlertsMap(map);
  }
  if (typeof doHaptic === 'function') doHaptic('tick');
  renderAlertCenterSheet();
  syncOverviewAlertBellInPlace();
}

function clearAllIgnoredAlerts() {
  _saveIgnoredAlertsMap({});
  if (typeof doHaptic === 'function') doHaptic('tick');
  renderAlertCenterSheet();
  syncOverviewAlertBellInPlace();
  if (typeof tipMsg === 'function') tipMsg('已清空忽略组');
}

function syncNavAlertDots() {
  /* 总览页不显示任何小红点，全部异常集中在顶栏小铃铛 */
}

function buildOverviewGwPulseHtml() {
  if (manageMode) return '';
  var run = !!(typeof gwRuntime !== 'undefined' && gwRuntime && gwRuntime.running);
  var port = (typeof gwRuntime !== 'undefined' && gwRuntime && gwRuntime.port)
    || (typeof gwCfg !== 'undefined' && gwCfg && gwCfg.port) || 18080;
  var rCnt = (typeof gwRuntime !== 'undefined' && gwRuntime && Number(gwRuntime.routeCount)) || 0;
  var reqN = (typeof gwRuntime !== 'undefined' && gwRuntime && Number(gwRuntime.totalRequests)) || 0;
  var statusTxt = run ? ('运行中 :' + port) : '未启动 · 点击前往开启';
  var metaTxt = run
    ? ((rCnt ? (rCnt + ' 通道') : '自动路由') + (reqN ? (' · ' + reqN + ' 次') : ''))
    : '网关总控';
  return '<button type="button" class="ov-gw-pulse' + (run ? ' live' : '') + '" id="ovGwPulseBar" onclick="if(typeof switchTab===\'function\'){doHaptic(\'tick\');switchTab(\'gateway\');}" aria-label="打开本地聚合网关">' +
    '<span class="ov-gw-pulse-l">' +
      '<span class="ov-gw-dot' + (run ? ' live' : '') + '" aria-hidden="true"></span>' +
      '<span class="ov-gw-t">本地聚合网关</span>' +
      '<span class="ov-gw-st">' + esc(statusTxt) + '</span>' +
    '</span>' +
    '<span class="ov-gw-pulse-r">' +
      '<span class="ov-gw-meta">' + esc(metaTxt) + '</span>' +
      '<span class="ov-gw-chev" aria-hidden="true">›</span>' +
    '</span>' +
  '</button>';
}
function syncOverviewGwPulseInPlace() {
  var cur = document.getElementById('ovGwPulseBar');
  var html = buildOverviewGwPulseHtml();
  if (!html) {
    if (cur) cur.remove();
    return;
  }
  var tmp = document.createElement('div');
  tmp.innerHTML = html;
  var nxt = tmp.firstElementChild;
  if (!nxt) return;
  if (cur && cur.parentNode) {
    if (cur.outerHTML !== nxt.outerHTML) cur.replaceWith(nxt);
  } else {
    var hero = document.getElementById('ovLiveHero');
    if (hero && hero.parentNode) hero.parentNode.insertBefore(nxt, hero.nextSibling);
  }
}
function buildOverviewAlertBellHtml(buckets) {
  if (manageMode) return '';
  var b = (buckets && Array.isArray(buckets.active)) ? buckets : collectOverviewAlertBuckets();
  var activeN = b.active.length;
  var ignoredN = b.ignored.length;
  var muted = activeN === 0;
  var cntTxt = activeN > 99 ? '99+' : String(activeN);
  var aria = activeN > 0
    ? ('打开异常提醒中心，共 ' + activeN + ' 项待处理')
    : (ignoredN > 0 ? ('打开异常提醒中心，' + ignoredN + ' 项已忽略') : '打开异常提醒中心，当前无异常');
  return '<button type="button" class="ov-icon-btn ov-alert-bell' + (muted ? ' muted' : '') + '" id="ovAlertBellBtn" onclick="openAlertCenterSheet()" aria-label="' + esc(aria) + '">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>' +
    (activeN > 0 ? ('<span class="ov-bell-cnt">' + esc(cntTxt) + '</span>') : '') +
  '</button>';
}

function syncOverviewAlertBellInPlace() {
  var b = collectOverviewAlertBuckets();
  var btn = document.getElementById('ovAlertBellBtn');
  var rightWrap = document.querySelector('#page-0 .topbar-right-compact');
  var html = buildOverviewAlertBellHtml(b);
  if (!html) {
    if (btn && btn.parentNode) btn.parentNode.removeChild(btn);
    return;
  }
  var tmp = document.createElement('div');
  tmp.innerHTML = html;
  var nextBtn = tmp.firstElementChild;
  if (!nextBtn) return;
  if (btn && btn.parentNode) {
    btn.parentNode.replaceChild(nextBtn, btn);
  } else if (rightWrap) {
    rightWrap.insertBefore(nextBtn, rightWrap.firstChild);
  }
}

function buildOverviewAlertCenterHtml(buckets) {
  /* 首页保持清爽零遮挡、无红点：仅通过顶栏小铃铛（#ovAlertBellBtn）集中展示全部异常 */
  return '';
}

function renderAlertCenterSheet() {
  var bodyEl = document.getElementById('alertCenterBody');
  var subEl = document.getElementById('alertCenterSub');
  if (!bodyEl) return;
  var buckets = collectOverviewAlertBuckets();
  var items = buckets.active;
  var ignored = buckets.ignored;
  if (subEl) {
    if (items.length || ignored.length) {
      subEl.textContent = '待处理 ' + items.length + ' 项' + (ignored.length ? (' · 已忽略 ' + ignored.length + ' 项') : '') + ' · 测通成功自动移出忽略组';
    } else {
      subEl.textContent = '全部站点与网关状态良好，暂无待处理异常';
    }
  }
  if (!items.length && !ignored.length) {
    bodyEl.innerHTML = '<div class="gw-empty">✓ 当前所有站点与本地聚合网关均正常，无需处理</div>';
    return;
  }
  var groups = [
    { key: 'gateway', title: '本地网关转发异常' },
    { key: 'auth', title: '账密与登录失效' },
    { key: 'cred', title: 'API 密钥与权限拦截' },
    { key: 'conn', title: '探测不通与接口异常' },
    { key: 'upstream', title: '站方上游服务异常' }
  ];
  var html = '';
  if (!items.length) {
    html += '<div class="ac-all-clear">✓ 当前无待处理异常 · 以下为已忽略项目</div>';
  }
  groups.forEach(function (g) {
    var gItems = items.filter(function (x) { return x.group === g.key; });
    if (!gItems.length) return;
    html += '<div class="ac-sec-lbl">' + esc(g.title) + '（' + gItems.length + '）</div>' +
      '<div class="ac-sec-card">' +
      gItems.map(function (it) {
        return '<div class="ov-ac-row">' +
          '<div class="ov-ac-top">' +
            '<span class="ov-ac-t">' + esc(it.title) + '</span>' +
            '<span class="mini-pill ' + it.cls + '">' + esc(it.tag) + '</span>' +
          '</div>' +
          '<div class="ov-ac-d">' + esc(it.desc) + '</div>' +
          '<div class="ov-ac-ops">' +
            '<button type="button" class="ov-ac-btn mute" onclick="ignoreAlertCenterItem(\'' + escJs(it.key) + '\',\'' + escJs(it.stId) + '\',\'' + escJs(it.acctId) + '\',\'' + escJs(it.stName) + '\',\'' + escJs(it.tag) + '\')">忽略</button>' +
            '<button type="button" class="ov-ac-btn" onclick="' + it.actJs + '">' + esc(it.actLabel) + '</button>' +
          '</div>' +
        '</div>';
      }).join('') +
      '</div>';
  });
  if (ignored.length) {
    html += '<details class="adv-details ac-ignored-details" id="acIgnoredGroup"' + (!items.length ? ' open' : '') + '>' +
      '<summary class="adv-summary">' +
        '<span>已忽略组（' + ignored.length + '）</span>' +
        '<span class="adv-sum-right"><span>测通自动移出</span><span class="adv-chev">›</span></span>' +
      '</summary>' +
      '<div class="adv-body ac-ignored-body">' +
        '<div class="ac-sec-card">' +
        ignored.map(function (it) {
          return '<div class="ov-ac-row ignored">' +
            '<div class="ov-ac-top">' +
              '<span class="ov-ac-t">' + esc(it.title) + '</span>' +
              '<span class="mini-pill">' + esc(it.tag) + '</span>' +
            '</div>' +
            '<div class="ov-ac-d">' + esc(it.desc) + '</div>' +
            '<div class="ov-ac-ops">' +
              '<button type="button" class="ov-ac-btn mute" onclick="unignoreAlertCenterItem(\'' + escJs(it.key) + '\')">移出忽略</button>' +
              '<button type="button" class="ov-ac-btn" onclick="' + it.actJs + '">' + esc(it.actLabel) + '</button>' +
            '</div>' +
          '</div>';
        }).join('') +
        '</div>' +
        '<div class="ac-ig-foot"><button type="button" class="gw-text-btn" onclick="clearAllIgnoredAlerts()">清空忽略组</button></div>' +
      '</div>' +
    '</details>';
  }
  bodyEl.innerHTML = html;
}

function openAlertCenterSheet() {
  doHaptic('tap');
  renderAlertCenterSheet();
  openSheet2('alertCenter');
}

function closeAlertCenterSheet() {
  closeSheet2('alertCenter');
}

function _ensureAlertTargetAccount(st, acctId) {
  if (!st || !acctId) return;
  if (typeof switchStationAccount === 'function' && typeof activeAcctOf === 'function') {
    var curA = activeAcctOf(st);
    if (curA && String(curA.id || 'default') !== String(acctId) && Array.isArray(st.accounts) && st.accounts.some(function (a) { return a && String(a.id || 'default') === String(acctId); })) {
      switchStationAccount(st.id, acctId);
    }
  }
}

function openStationAccountAction(stId, acctId, kind) {
  var st = (typeof byId === 'function') ? byId(stId) : null;
  if (!st) return;
  _ensureAlertTargetAccount(st, acctId);
  if (kind === 'pw' && typeof openPwEdit === 'function') { openPwEdit(st.id); return; }
  if (kind === 'key' && typeof openKeyEdit === 'function') { openKeyEdit(st.id); return; }
  openStationDetailById(st.id, acctId);
}

function openStationDetailById(stId, acctId) {
  var st = (typeof byId === 'function') ? byId(stId) : null;
  if (!st) return;
  if (typeof manageMode !== 'undefined' && manageMode && typeof toggleManage === 'function') toggleManage();
  _ensureAlertTargetAccount(st, acctId);
  if (typeof activeTab !== 'undefined' && activeTab !== 'stations' && typeof switchTab === 'function') {
    switchTab('stations');
  }
  var idx = (typeof stationIndexById === 'function') ? stationIndexById(st.id) : stations.indexOf(st);
  if (idx >= 0 && typeof goPage === 'function') {
    if (typeof current !== 'undefined' && current === idx + 1) {
      if (typeof renderDetailHost === 'function') renderDetailHost(idx + 1, false);
    } else {
      goPage(idx + 1);
    }
  }
}

function onOvTickerTap(act) {
  doHaptic('tap');
  if (act === 'checkin') openCkModeSheet();
  else if (act === 'relogin') runAutoReloginManual();
  else if (act === 'warn') setFilter('warn');
  else if (act === 'add') openAdd();
  else if (act === 'assets') openAssetBreakdownSheet();
  else if (act === 'spend') openSpendLedger('today');
  else if (act === 'income') openCkLedger('today');
  else if (act === 'refresh') refreshAll();
}
function buildOverview(mountedIds) {
  var started = typeof window !== "undefined" && window.mirrorPerf ? mirrorPerf.begin() : null;
  var previous = overviewAccountPass;
  overviewAccountPass = new WeakMap();
  try { return buildOverviewHtml(mountedIds); }
  finally { overviewAccountPass = previous; if (started !== null) mirrorPerf.end('overview',started); }
}
function buildOverviewHtml(mountedIds) {
  ensureCredCacheWarm();
  var conn = connectedCount();
  var totalN = stations.length;
  var agg = aggregateCheckinMetrics();
  var totalAccts = agg.acctTotal;
  var todoN = agg.todoSt, warnN = agg.warnSt, todoAcctN = agg.todo, doneCkN = agg.done, ckEligibleN = agg.elig;
  var ov = aggregateOverviewLive();
  var cm = aggregateConnMetrics();
  var lastUpd = ov.lastUpd;
  var ovAlerts = collectOverviewAlertBuckets();

  /* 第三项随签到开关变成直连或待签，不让已消失的筛选继续隐藏站点。 */
  var ckAllDisabled = totalN > 0 && !agg.enabledStN;
  if ((ckAllDisabled && stationFilter === 'todo') || (!ckAllDisabled && stationFilter === 'direct')) {
    stationFilter = 'all';
    try { localStorage.setItem('relay_filter', 'all'); } catch (e) { diagSwallow('02:resetFilter', e); }
  }
  var matched = [];
  stations.forEach(function (st, i) {
    if (stationFilterTest(st)) matched.push({ st: st, pageIdx: i + 1, _ord: i });
  });
  matched.sort(function (a, b) {
    var sa = a.st && a.st.starred ? 1 : 0;
    var sb = b.st && b.st.starred ? 1 : 0;
    return (sb - sa) || (a._ord - b._ord);
  });
  var hasSearchQ = !!String(ovSearchQuery || '').trim();
  var isGroupedView = (!manageMode && ovViewMode === 'group');
  /* R7：总览前五折叠恢复为可选（平铺视图、非搜索、>5 家时出折叠按钮）；
     ovExpanded 默认 true 全展开，不改用户现有观感，用户点「收起列表」才折叠 */
  var needFold = !manageMode && !isGroupedView && !hasSearchQ && matched.length > VISIBLE_CAP;
  var shown = needFold && !ovExpanded ? matched.slice(0, VISIBLE_CAP) : matched;
  var hiddenN = matched.length - shown.length;

  var minisHtml = '';
  var foldBtnHtml = '';
  /* 虚拟化序号：跨分组连续计数，首屏真实渲染、其余等高占位（见 armOvVirtual） */
  var _ovSeq = 0;
  var _ovVirtOn = !manageMode && matched.length > OV_VIRT_MIN;
  function ovMiniHtml(it) {
    _ovSeq++;
    if (_ovVirtOn && _ovSeq > OV_VIRT_KEEP && !(mountedIds && mountedIds.has(it.st.id))) return ovVirtPlaceholderHtml(it.st, it.pageIdx);
    return buildMini(it.st, it.pageIdx);
  }
  var ovGroupsAllOpen = true;
  if (manageMode) {
    minisHtml = stations.length
      ? stations.map(function (st, i) { return buildManageRow(st, i); }).join('')
      : '<div class="doc-empty">暂无站点</div>';
  } else if (isGroupedView) {
    if (!matched.length) {
      minisHtml = '<div class="doc-empty">' + (hasSearchQ ? ('未找到包含「' + esc(ovSearchQuery.trim()) + '」的站点或模型') : '当前筛选下没有站点') + '</div>';
    } else {
      var grpMap = {};
      var grpList = [];
      matched.forEach(function (it) {
        var gi = stationGroupInfo(it.st);
        if (!grpMap[gi.key]) {
          grpMap[gi.key] = { key: gi.key, label: gi.label, custom: gi.custom, order: gi.order, items: [], buckets: {}, warnN: 0, todoN: 0, siteOffN: 0, directN: 0 };
          grpList.push(grpMap[gi.key]);
        }
        var gObj = grpMap[gi.key];
        gObj.items.push(it);
        var st0 = it.st;
        var bm0 = billingModeOf(st0);
        var tb0 = (typeof stationTotalBalanceOf === 'function') ? stationTotalBalanceOf(st0).balance : effData(st0).balance;
        if (tb0 != null && isFinite(Number(tb0))) {
          var bk0 = assetBucketOf(st0);
          var c0 = dispCur(st0);
          var amt0 = c0.tokens ? (Number(tb0) * (st0.quotaPerUnit || 500000)) : (c0.key === 'USD' ? Number(tb0) : (Number(tb0) * c0.rate));
          if (!gObj.buckets[bk0.key]) gObj.buckets[bk0.key] = { meta: bk0, total: 0 };
          gObj.buckets[bk0.key].total += amt0;
        } else if (bm0 === 'payg' || bm0 === 'unmetered') {
          gObj.directN++;
        }
        var ac0 = ensureAccounts(st0);
        if (ac0.some(function (a) { return acctIsWarn(st0, a); })) gObj.warnN++;
        if (ac0.some(function (a) { return acctCheckinTodo(st0, a); })) gObj.todoN++;
        if (typeof isSiteCheckinDisabledToday === 'function' && isSiteCheckinDisabledToday(st0)) gObj.siteOffN++;
      });
      grpList.sort(function (a, b) {
        if (a.order !== b.order) return a.order - b.order;
        return a.label.localeCompare(b.label);
      });
      var chevSvgG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg>';
      minisHtml = grpList.map(function (g, gIdx) {
        var openG = isOvGroupOpen(g.key, gIdx);
        if (!openG) ovGroupsAllOpen = false;
        var bKeys = Object.keys(g.buckets).sort(function (ka, kb) { return g.buckets[ka].meta.order - g.buckets[kb].meta.order; });
        var primaryGrpBk = bKeys.length ? g.buckets[bKeys[0]] : null;
        var primaryBalStr = primaryGrpBk
          ? formatAssetBucketVal(primaryGrpBk.meta, primaryGrpBk.total)
          : (g.directN ? (g.directN + ' 路直连') : '—');
        var grpBalHtml;
        if (primaryGrpBk && !primaryGrpBk.meta.compactTokens && isFinite(Number(primaryGrpBk.total))) {
          var gDec = primaryGrpBk.meta.dec != null ? primaryGrpBk.meta.dec : 2;
          var gSym = primaryGrpBk.meta.sym || '';
          var gSuf = primaryGrpBk.meta.suffix || '';
          grpBalHtml = '<span class="ov-cat-bal" data-ckey="grp:' + esc(g.key) + '"' +
            ' data-count="' + Number(primaryGrpBk.total).toFixed(gDec) + '" data-dec="' + gDec + '"' +
            (gSym ? (' data-prefix="' + esc(gSym) + '"') : '') +
            (gSuf ? (' data-suffix="' + esc(gSuf) + '"') : '') + '>' +
            fmtNumHtml(primaryGrpBk.total, gDec, gSym, gSuf) + '</span>';
        } else {
          grpBalHtml = '<span class="ov-cat-bal">' + esc(primaryBalStr) + '</span>';
        }
        var extraAssetSub = bKeys.length > 1
          ? ('<span class="ov-cat-subbal">含 ' + (bKeys.length - 1) + ' 项其他资产</span>')
          : '';
        var pillG = '';
        if (stationFilter === 'todo' && g.todoN > 0) {
          pillG += '<span class="mini-pill">待签 ' + g.todoN + '</span>';
        } else if (g.todoN > 0) {
          pillG += '<span class="mini-pill">待签 ' + g.todoN + '</span>';
        } else if (g.siteOffN > 0 && g.siteOffN === g.items.length) {
          pillG += '<span class="mini-pill">站方未开签</span>';
        }
        var subPartsG = [g.items.length + ' 家站点'];
        if (g.warnN > 0) subPartsG.push(g.warnN + ' 站待处理');
        else if (g.todoN > 0) subPartsG.push(g.todoN + ' 站待签');
        else if (g.siteOffN > 0 && g.siteOffN === g.items.length) subPartsG.push('站方未开签');
        else subPartsG.push('全部正常');
        if (bKeys.length > 1) subPartsG.push('含 ' + (bKeys.length - 1) + ' 项其他资产');
        var rowsG = g.items.map(ovMiniHtml).join('');
        return '<div class="ov-cat-card' + (openG ? ' open' : '') + '" data-gkey="' + esc(g.key) + '">' +
          '<div class="ov-cat-head" role="button" tabindex="0" aria-expanded="' + (openG ? 'true' : 'false') + '" onclick="toggleOvGroupCard(\'' + escJs(g.key) + '\')">' +
            '<div class="ov-cat-left-min">' +
              '<div class="ov-cat-title-line">' +
                '<span class="ov-cat-dot' + (g.warnN > 0 ? ' warn' : ' ok') + '" aria-hidden="true"></span>' +
                '<span class="ov-cat-name">' + esc(g.label) + '</span>' +
                pillG +
              '</div>' +
              '<div class="ov-cat-sub-line">' +
                '<span class="ov-cat-cnt">' + esc(subPartsG.join(' · ')) + '</span>' +
              '</div>' +
            '</div>' +
            '<div class="ov-cat-right-min">' +
              grpBalHtml +
              '<span class="ov-cat-chev">' + chevSvgG + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="ov-cat-drawer"><div class="ov-cat-drawer-inner">' +
            '<div class="ov-cat-body">' + rowsG + '</div>' +
          '</div></div>' +
        '</div>';
      }).join('');
    }
  } else {
    minisHtml = shown.length
      ? shown.map(ovMiniHtml).join('')
      : '<div class="doc-empty">' + (hasSearchQ ? ('未找到包含「' + esc(ovSearchQuery.trim()) + '」的站点或模型') : '当前筛选下没有站点') + '</div>';

    foldBtnHtml = needFold
      ? ('<button type="button" class="ov-fold-row" onclick="toggleOvFold()"><span>' +
          (ovExpanded ? '收起列表' : ('展开其余 ' + hiddenN + ' 家')) +
          '</span><span class="ov-fold-ar' + (ovExpanded ? ' up' : '') + '">›</span></button>')
      : '';
  }

  var leadText = manageMode
    ? '点行原地修改 · 拖 ≡ 排序'
    : (refreshing
      ? '正在同步站点数据…'
      : (totalN
        ? (conn + ' 站在线' + (todoN > 0 ? (' · 今日 ' + todoN + ' 站待签') : (doneCkN > 0 ? ' · 今日已全签' : '')) + '（点按刷新）')
        : '点右上角 + 添加你的第一个中转站'));

  var hasRealBal = ov.realBalCnt > 0 || (ov.buckets && ov.buckets.length > 0);
  var primaryBucket = (ov.buckets && ov.buckets.length) ? ov.buckets[0] : null;
  var balMainHtml = '<div class="ov-lh-bal" id="ovHeroBal">—</div>';
  var assetChipsArr = [];
  if (primaryBucket) {
    var pDec = primaryBucket.dec != null ? primaryBucket.dec : 2;
    if (primaryBucket.compactTokens) {
      balMainHtml = '<div class="ov-lh-bal" id="ovHeroBal">' + esc(formatAssetBucketVal(primaryBucket, primaryBucket.total)) + '</div>';
    } else {
      balMainHtml = '<div class="ov-lh-bal" id="ovHeroBal" data-count="' + primaryBucket.total.toFixed(pDec) + '" data-dec="' + pDec + '"' +
        (primaryBucket.sym ? (' data-prefix="' + esc(primaryBucket.sym) + '"') : '') +
        (primaryBucket.suffix ? (' data-suffix="' + esc(primaryBucket.suffix) + '"') : '') + '>' +
        fmtNumHtml(primaryBucket.total, pDec, primaryBucket.sym || '', primaryBucket.suffix || '') + '</div>';
    }
    var secBuckets = ov.buckets.slice(1).filter(function (b) { return b.total > 0.0001; });
    secBuckets.slice(0, 3).forEach(function (sb) {
      assetChipsArr.push('<span class="ov-asset-chip">' + esc(formatAssetBucketVal(sb, sb.total)) + '</span>');
    });
    if (ov.subStations.length && assetChipsArr.length < 3) {
      assetChipsArr.push('<span class="ov-asset-chip">' + ov.subStations.length + ' 套餐</span>');
    }
    if (ov.directStations.length && assetChipsArr.length < 3) {
      assetChipsArr.push('<span class="ov-asset-chip">' + ov.directStations.length + ' 直连</span>');
    }
  } else if (ov.demoBalCnt > 0) {
    var dVal = ov.demoUsd > 0 ? ov.demoUsd : ov.demoCny;
    var dSym = ov.demoUsd > 0 ? '$' : '¥';
    balMainHtml = '<div class="ov-lh-bal" id="ovHeroBal" data-count="' + dVal.toFixed(2) + '" data-dec="2" data-prefix="' + dSym + '">' + fmtNumHtml(dVal, 2, dSym, '') + '</div>';
  } else if (ov.directStations.length || ov.subStations.length) {
    balMainHtml = '<div class="ov-lh-bal sm" id="ovHeroBal">' + (ov.subStations.length ? (ov.subStations.length + ' 个套餐') : (ov.directStations.length + ' 路直连')) + '</div>';
  }
  if (!assetChipsArr.length) {
    assetChipsArr.push('<span class="ov-asset-chip">' + conn + '/' + totalN + ' 站在线</span>');
    if (ov.todayCkUsd > 0.0001) assetChipsArr.push('<span class="ov-asset-chip">今签 ' + esc(fmtUsdCompact(ov.todayCkUsd)) + '</span>');
  }
  var assetChipsHtml = '<div class="ov-asset-chips">' + assetChipsArr.join('') + '</div>';

  var pulseCls = '', pulseTxt = '', pulseAct = 'refresh';
  if (refreshing) {
    pulseCls = ' sync'; pulseTxt = '同步中'; pulseAct = 'refresh';
  } else if (ov.expiringSubs > 0) {
    pulseCls = ' warn'; pulseTxt = '套餐将到期 ' + ov.expiringSubs; pulseAct = 'assets';
  } else if (ov.lowBalStations && ov.lowBalStations.length > 0) {
    pulseCls = ' warn'; pulseTxt = '低余额 ' + ov.lowBalStations.length; pulseAct = 'assets';
  } else if (ov.todayCkUsd > 0.0001) {
    pulseCls = ''; pulseTxt = '今签 ' + fmtUsdCompact(ov.todayCkUsd); pulseAct = 'income';
  } else if (todoAcctN > 0) {
    pulseCls = ' warn'; pulseTxt = '待签 ' + todoAcctN; pulseAct = 'checkin';
  } else if (conn > 0) {
    pulseCls = ''; pulseTxt = cm.avgMs ? ('均速 ' + fmtLatencyMs(cm.avgMs)) : (conn >= totalN ? '全部在线' : '已接入 ' + conn + '/' + totalN + ' 家'); pulseAct = 'refresh';
  } else {
    pulseCls = ' sync'; pulseTxt = '待接入'; pulseAct = 'add';
  }

  var connRatio = totalN ? Math.min(1, conn / totalN) : 0;
  var ckDen = ckEligibleN; /* R1：分母只认 eligible，不回落 enabled 站数 */
  var ckRatio = (!ckAllDisabled && ckDen) ? Math.min(1, doneCkN / ckDen) : 0;
  var spendAggOv = (typeof aggregateSpendMetrics === 'function') ? aggregateSpendMetrics() : null;
  var todaySpendUsd = Math.max(Number(ov.todayCost) || 0, Number(spendAggOv && spendAggOv.todayUsd) || 0);
  var todaySpendCny = Math.max(Number(ov.todayCostCny) || 0, Number(spendAggOv && spendAggOv.todayCny) || 0);
  var _useCnyPrimary = !(todaySpendUsd > 0.0001) && (todaySpendCny > 0.0001) && !(spendAggOv && spendAggOv.totalUsd > 0.0001);
  var _spPrefix = _useCnyPrimary ? '¥' : '$';
  var _spByDay = _useCnyPrimary ? (spendAggOv && spendAggOv.byDayCny) : (spendAggOv && spendAggOv.byDayUsd);
  var todaySpendVal = _useCnyPrimary ? todaySpendCny : todaySpendUsd;
  var avg7Usd = 0;
  if (_spByDay) {
    var _s7Sum = 0, _s7Cnt = 0, _tdNow = todayStr();
    for (var _d7 = 1; _d7 <= 7; _d7++) {
      var _dt7 = new Date(Date.now() - _d7 * 86400000);
      var _dk7 = fmtLocalDate(_dt7);
      if (_dk7 !== _tdNow && _spByDay[_dk7] > 0) {
        _s7Sum += Number(_spByDay[_dk7]) || 0;
        _s7Cnt++;
      }
    }
    if (_s7Cnt > 0) avg7Usd = _s7Sum / _s7Cnt;
  }
  var spendPct = avg7Usd > 0.0001
    ? Math.min(999, Math.round((todaySpendVal / avg7Usd) * 100))
    : (todaySpendVal > 0.0001 ? 100 : 0);
  var thirdValHtml = '<div class="ov-twin-val" id="ovThirdVal" data-count="' + todaySpendVal.toFixed(2) + '" data-dec="2" data-prefix="' + _spPrefix + '">' + fmtNumHtml(todaySpendVal, 2, _spPrefix, '') + '</div>';
  var avg7SubTxt = avg7Usd > 0.0001
    ? ('官网实扣 · 7日均 ' + _spPrefix + fmtNum(avg7Usd, 2, '', ''))
    : ((!_useCnyPrimary && todaySpendCny > 0.0001)
        ? ('官网实扣 · 另含 ¥' + fmtNum(todaySpendCny, 2, '', ''))
        : (todaySpendVal > 0.0001 ? '官网今日实扣' : (ov.hasTodayCost ? '官网今日 $0.00' : '待同步官网消耗')));
  var _bars7 = [];
  var _max7 = Math.max(todaySpendVal, avg7Usd, 0.01);
  for (var _b7 = 6; _b7 >= 0; _b7--) {
    var _dkB = fmtLocalDate(new Date(Date.now() - _b7 * 86400000));
    var _vB = (_b7 === 0) ? todaySpendVal : (Number(_spByDay && _spByDay[_dkB]) || 0);
    if (_vB > _max7) _max7 = _vB;
    _bars7.push({ v: _vB, isToday: _b7 === 0 });
  }
  var spendBars7Html = '<div class="ov-mini-bars" aria-hidden="true">' + _bars7.map(function (b) {
    var ratioB = b.v > 0.0001 ? Math.max(0.22, Math.min(1, b.v / _max7)) : 0.14;
    return '<span class="ov-mb' + (b.isToday ? ' today' : '') + (b.v > 0.0001 ? ' has' : '') + '"><i style="transform:scaleY(' + ratioB.toFixed(3) + ')"></i></span>';
  }).join('') + '</div>';
  var thirdClick = 'openSpendLedger(\'today\')';
  var gwPulseHtml = (typeof buildOverviewGwPulseHtml === 'function') ? buildOverviewGwPulseHtml() : '';
  var showOvSearchNow = !manageMode && stations.length >= 4 && (hasSearchQ || (typeof ovSearchExpanded !== 'undefined' && ovSearchExpanded));
  var canOvSearchBtn = !manageMode && stations.length >= 4 && !(typeof mirrorUiCustom !== 'undefined' && mirrorUiCustom && mirrorUiCustom.showSearchBar === false);

  var tkBadge = '动态', tkBadgeCls = '', tkText = '', tkActTxt = '', tkAct = 'refresh';
  if (refreshing) {
    tkBadge = '同步'; tkBadgeCls = ''; tkText = ovRefreshProg.label || '正在并发同步各站实时余额与状态…'; tkActTxt = '进行中'; tkAct = 'refresh';
  } else if (ov.expiredAccts > 0) {
    tkBadge = '提醒'; tkBadgeCls = ' err'; tkText = ov.expiredAccts + ' 个账号登录态已失效，自动重登可一键恢复'; tkActTxt = '检测重登 ›'; tkAct = 'relogin';
  } else if (todoAcctN > 0) {
    tkBadge = '签到'; tkBadgeCls = ' warn'; tkText = '今日还有 ' + todoAcctN + ' 项待签到' + (ov.todayCkUsd > 0.0001 ? (' · 已领 ' + fmtUsdCompact(ov.todayCkUsd)) : ''); tkActTxt = '一键签到 ›'; tkAct = 'checkin';
  } else if (warnN > 0) {
    tkBadge = '提醒'; tkBadgeCls = ' warn';
    tkText = warnN + ' 家站点待处理' + (ov.todayCkUsd > 0.0001 ? (' · 今日已签 ' + fmtUsdCompact(ov.todayCkUsd)) : '') + (cm.fastest ? (' · 最快 ' + cm.fastest.name + ' ' + fmtLatencyMs(cm.fastest.ms)) : '');
    tkActTxt = '查看待处理 ›'; tkAct = 'warn';
  } else if (conn > 0) {
    tkBadge = '在线'; tkBadgeCls = ' ok';
    tkText = (conn >= totalN ? '全站就绪' : '已接入 ' + conn + '/' + totalN + ' 家') + (ov.todayCkUsd > 0.0001 ? (' · 今日已签 ' + fmtUsdCompact(ov.todayCkUsd)) : '') + (cm.fastest ? (' · 最快 ' + cm.fastest.name + ' ' + fmtLatencyMs(cm.fastest.ms)) : (lastUpd ? (' · ' + fmtTime(lastUpd) + ' 已同步') : ''));
    tkActTxt = '立即刷新 ›'; tkAct = 'refresh';
  } else {
    tkBadge = '引导'; tkBadgeCls = ''; tkText = '点任一站点登录接入，实时汇总余额、消耗与每日签到'; tkActTxt = '添加站点 ›'; tkAct = 'add';
  }

  return '<section class="page overview-page active" id="page-0" data-name="总览">' +
    '<header class="topbar" id="ovTopbar">' +
      '<div class="topbar-left">' +
        '<div class="topbar-brand">镜站</div>' +
      '</div>' +
    '</header>' +
    '<div id="ptrIndicator"><div class="ptr-pill" id="ptrPill">' + PTR_SVG + '<span id="ptrText">下拉刷新</span></div></div>' +
    '<div class="wrap" id="overviewWrap">' +
      '<div class="ov-head-row">' +
        '<div class="ov-head-left">' +
          '<h1 class="ov-title">镜站</h1>' +
          '<button type="button" class="ov-topbar-sub ov-topbar-sub-btn" id="ovTopSub" aria-label="点击刷新全部站点" onclick="if(!manageMode&&!refreshing&&typeof refreshAll===\'function\'){doHaptic(\'tick\');refreshAll();}">' + esc(leadText) + '</button>' +
        '</div>' +
        '<div class="topbar-right-compact">' +
          '<button type="button" class="ov-cm-btn" id="ovCommunityBtn" onclick="if(typeof openCommunity===\'function\'){doHaptic(\'tick\');openCommunity();}" aria-label="打开分享社区与公告">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>' +
            '<span class="ov-cm-dot" id="ovCommunityDot" aria-hidden="true"></span>' +
          '</button>' +
          buildOverviewAlertBellHtml(ovAlerts) +
          '<button class="tb-pill ov-manage' + (manageMode ? ' on' : '') + '" id="organizeBtn" onclick="toggleManage()">' +
            (manageMode ? '<span>完成</span>' : '<span>整理</span>') +
          '</button>' +
          '<button class="tb-pill accent ov-add" onclick="openAdd()" aria-label="添加中转站"><span>+ 添加</span></button>' +
        '</div>' +
      '</div>' +
      '<div class="live-prog-bar' + (ovRefreshProg.active ? ' show' : '') + '" id="ovRefreshProg">' +
        '<div class="live-prog-clip"><div class="live-prog-inner">' +
          '<div class="prog-meta"><span class="prog-label" id="ovProgLabel">' + esc(ovRefreshProg.label || '正在同步站点数据…') + '</span><span class="prog-right"><b id="ovProgPct">0%</b><button type="button" class="prog-stop-btn" onclick="stopRefreshAll()">停止</button></span></div>' +
          '<div class="prog-track"><div class="prog-fill active" id="ovProgFill"></div></div>' +
        '</div></div>' +
      '</div>' +
      '<div class="ov-live-hero ov-twin-hero" id="ovLiveHero">' +
        '<div class="ov-twin-grid" id="ovLiveHeroBody">' +
          '<button type="button" class="ov-twin-card ov-asset-card" onclick="openAssetBreakdownSheet()" aria-label="查看分币种资产明细">' +
            '<div class="ov-twin-top"><span class="ov-twin-k">分币种资产</span><span class="ov-twin-tag green">原值分账</span></div>' +
            balMainHtml +
            assetChipsHtml +
          '</button>' +
          '<button type="button" class="ov-twin-card ov-spend-card" onclick="' + thirdClick + '" aria-label="查看今日消耗明细">' +
            '<div class="ov-twin-top"><span class="ov-twin-k">今日消耗</span><span class="ov-twin-tag blue">' + spendPct + '%</span></div>' +
            thirdValHtml +
            '<div class="ov-twin-sub">' + esc(avg7SubTxt) + '</div>' +
            spendBars7Html +
          '</button>' +
        '</div>' +
      '</div>' +
      gwPulseHtml +
      buildOverviewAlertCenterHtml(ovAlerts) +
      (manageMode
        ? '<div class="ov-manage-bar" id="ovManageBar">' +
            '<button type="button" class="sort-pill' + (sortState.by === 'amount' ? ' on' : '') + '" onclick="sortStationsBy(\'amount\')">' +
              SORT_AMT_SVG + '<span>按金额' + (sortState.by === 'amount' ? (sortState.dir < 0 ? ' ↓' : ' ↑') : '') + '</span></button>' +
            '<button type="button" class="sort-pill' + (sortState.by === 'time' ? ' on' : '') + '" onclick="sortStationsBy(\'time\')">' +
              SORT_TIME_SVG + '<span>按时间' + (sortState.by === 'time' ? (sortState.dir < 0 ? ' ↓' : ' ↑') : '') + '</span></button>' +
            '<span class="ov-manage-tip">共 ' + stations.length + ' 站</span>' +
          '</div>'
        : '<div class="filter-bar ov-filter-row">' +
            '<div class="seg-wrap" id="segWrap"><div class="seg-thumb" id="segThumb" data-slot="' + (_FILTER_ORDER[stationFilter] || 0) + '"><span class="gl-seg-sheen" aria-hidden="true"></span></div>' +
              '<button class="seg-btn' + (stationFilter === 'all' ? ' on' : '') + '" data-f="all" onclick="setFilter(\'all\')">全部</button>' +
              '<button class="seg-btn' + (stationFilter === 'ok' ? ' on' : '') + '" data-f="ok" onclick="setFilter(\'ok\')">正常</button>' +
              (ckAllDisabled
                ? ('<button class="seg-btn' + (stationFilter === 'direct' ? ' on' : '') + '" data-f="direct" onclick="setFilter(\'direct\')">直连</button>')
                : ('<button class="seg-btn' + (stationFilter === 'todo' ? ' on' : '') + '" data-f="todo" onclick="setFilter(\'todo\')">待签</button>')) +
              '<button class="seg-btn' + (stationFilter === 'warn' ? ' on' : '') + '" data-f="warn" onclick="setFilter(\'warn\')">异常</button>' +
            '</div>' +
            '<button type="button" class="ov-view-toggle" id="ovModeSeg" aria-label="切换分组与平铺" aria-pressed="' + (isGroupedView ? 'true' : 'false') + '" onclick="setOvViewMode(ovViewMode===\'group\'?\'flat\':\'group\')">' + (isGroupedView ? '分组' : '平铺') + '</button>' +
            (canOvSearchBtn
              ? ('<button type="button" class="ov-search-toggle' + (showOvSearchNow ? ' on' : '') + '" id="ovSearchToggleBtn" aria-label="搜索站点或模型" aria-expanded="' + (showOvSearchNow ? 'true' : 'false') + '" onclick="toggleOvSearchBar()">' +
                  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
                '</button>')
              : '') +
          '</div>') +
      (showOvSearchNow
        ? '<div class="ov-search-row focused" id="ovSearchRow">' +
            '<div class="ov-search-bar" id="ovSearchBar">' +
              '<svg class="ov-search-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
              '<input id="ovSearchInp" class="ov-search-inp" type="search" autocomplete="off" value="' + esc(ovSearchQuery || '') + '" placeholder="搜站名、账号或模型…" aria-label="搜索站点、账号、网址或模型" onfocus="onOvSearchFocus(true)" onblur="onOvSearchFocus(false)" oninput="onOvSearchInput(this.value)">' +
              '<button type="button" class="ov-search-clr' + (hasSearchQ ? ' show' : '') + '" id="ovSearchClr" tabindex="' + (hasSearchQ ? '0' : '-1') + '" aria-label="清空搜索" onclick="clearOvSearch()">✕</button>' +
            '</div>' +
            '<button type="button" class="ov-search-cancel" id="ovSearchCancel" tabindex="0" onmousedown="event.preventDefault()" onclick="cancelOvSearch()">取消</button>' +
          '</div>'
        : '') +
      (!manageMode && ((stationFilter === 'todo' && todoN > 0) || (stationFilter === 'warn' && warnN > 0))
        ? '<div class="ov-mode-bar" id="ovModeBar"><div class="ov-mode-ops">' +
            (stationFilter === 'todo' && todoN > 0
              ? ('<button type="button" class="ov-mode-chip accent" id="ovQuickCkAllBtn" onclick="openCkModeSheet()">签这 ' + todoN + ' 家</button>')
              : '') +
            (stationFilter === 'warn' && warnN > 0
              ? ('<button type="button" class="ov-mode-chip warn" id="ovQuickFixWarnBtn" onclick="quickFixWarnStations()">一键修复</button>')
              : '') +
          '</div></div>'
        : '') +
      '<div class="doc-list-group' + (isGroupedView ? ' grouped' : '') + '">' +
        '<div class="mini-list" id="stationListBox">' + minisHtml + '</div>' +
        foldBtnHtml +
      '</div>' +

    '</div></section>';
}


/* ================= v4.1.10 全站多资产构成抽屉 ================= */
function renderAssetBreakdownSheet() {
  var body = document.getElementById('assetBreakdownBody');
  if (!body) return;
  var ov = aggregateOverviewLive();
  var html = '';
  if (ov.lowBalStations && ov.lowBalStations.length) {
    html += '<div class="gw-sec-label" style="margin-top:0.25rem">低余额预警（' + ov.lowBalStations.length + ' 家）</div><div class="gw-sec-card">';
    ov.lowBalStations.forEach(function (it) {
      var tb = (typeof stationTotalBalanceOf === 'function') ? stationTotalBalanceOf(it.st).balance : effData(it.st).balance;
      var th = effectiveLowBalThresh(it.st);
      html += '<div class="gw-mdl-row" onclick="closeAssetBreakdownSheet();goPage(' + it.pageIdx + ')">' +
        '<div class="gw-mdl-main"><span class="gw-mdl-id" style="font-family:inherit">' + esc(it.st.name) + '</span><span class="mini-pill warn">阈值 ' + esc(String(th)) + '</span></div>' +
        '<span class="ov-cat-bal" style="color:var(--amber)">' + esc(tb != null ? fmtMoney(it.st, tb) : '—') + '</span>' +
      '</div>';
    });
    html += '</div>';
  }
  if (ov.buckets && ov.buckets.length) {
    html += '<div class="gw-sec-label">余额与计量资产（按单位独立统计）</div>';
    ov.buckets.forEach(function (bk) {
      var rows = bk.items.slice().sort(function (a, b) { return b.val - a.val; }).map(function (it) {
        return '<div class="gw-mdl-row" onclick="closeAssetBreakdownSheet();goPage(' + it.pageIdx + ')">' +
          '<div class="gw-mdl-main"><span class="gw-mdl-id" style="font-family:inherit">' + esc(it.st.name) + '</span>' +
            '<span class="mini-pill">' + esc(stationFamilyBadgeText(it.st)) + '</span></div>' +
          '<span class="ov-cat-bal">' + esc(formatAssetBucketVal(bk, it.val)) + '</span>' +
        '</div>';
      }).join('');
      html += '<div class="gw-sec-card ab-bucket-card">' +
        '<div class="ab-bucket-head">' +
          '<div><div class="ab-bucket-title">' + esc(bk.label) + '</div><div class="ab-bucket-sub">' + bk.count + ' 家站点</div></div>' +
          '<div class="ab-bucket-total">' + esc(formatAssetBucketVal(bk, bk.total)) + '</div>' +
        '</div>' +
        '<div class="ab-bucket-list">' + rows + '</div>' +
      '</div>';
    });
  }
  if (ov.subStations && ov.subStations.length) {
    html += '<div class="gw-sec-label">订阅 / 周期套餐（' + ov.subStations.length + ' 家）</div><div class="gw-sec-card">';
    ov.subStations.forEach(function (it) {
      var tag = it.daysLeft == null ? '订阅中' : (it.daysLeft > 0 ? ('剩 ' + it.daysLeft + ' 天') : '已到期');
      var cls = (it.daysLeft != null && it.daysLeft <= 3) ? 'warn' : 'ok';
      html += '<div class="gw-mdl-row" onclick="closeAssetBreakdownSheet();goPage(' + it.pageIdx + ')">' +
        '<div class="gw-mdl-main"><span class="gw-mdl-id" style="font-family:inherit">' + esc(it.st.name) + '</span></div>' +
        '<span class="mini-pill ' + cls + '">' + esc(tag) + '</span>' +
      '</div>';
    });
    html += '</div>';
  }
  if (ov.directStations && ov.directStations.length) {
    html += '<div class="gw-sec-label">按量直连 / 本地引擎（' + ov.directStations.length + ' 家）</div><div class="gw-sec-card">';
    ov.directStations.forEach(function (it) {
      var mCnt = (it.st.models && it.st.models.length) ? (it.st.models.length + ' 模型') : '直连就绪';
      html += '<div class="gw-mdl-row" onclick="closeAssetBreakdownSheet();goPage(' + it.pageIdx + ')">' +
        '<div class="gw-mdl-main"><span class="gw-mdl-id" style="font-family:inherit">' + esc(it.st.name) + '</span>' +
          '<span class="mini-pill">' + esc(stationFamilyBadgeText(it.st)) + '</span></div>' +
        '<span class="gw-mdl-meta">' + esc(mCnt) + '</span>' +
      '</div>';
    });
    html += '</div>';
  }
  if (!html) html = '<div class="gw-empty">暂无已同步资产 · 下拉刷新或添加站点后自动汇总</div>';
  body.innerHTML = html;
}
function openAssetBreakdownSheet() { renderAssetBreakdownSheet(); openSheet2('assetBreakdown'); }
function closeAssetBreakdownSheet() { closeSheet2('assetBreakdown'); }

/* ================= v4.1.10 Phase 3 · 消耗账本（按日趋势 + 逐站消费统计） ================= */
var SPEND_LEDGER_LS = 'relaySpendLedgerV1';
var spendLedger = { entries: [], serverSnap: {} };
var spendLedgerBranch = 'today';
var spendLedgerChartDays = 7;
var spendLedgerExpandedKey = null;
function sanitizeSpendLedger() {
  if (!spendLedger || !Array.isArray(spendLedger.entries)) return false;
  var srvKeys = {};
  var snap = (spendLedger.serverSnap && typeof spendLedger.serverSnap === 'object') ? spendLedger.serverSnap : {};
  Object.keys(snap).forEach(function (k) { if (Number(snap[k]) > 0.0001) srvKeys[k] = true; });
  spendLedger.entries.forEach(function (it) {
    if (it && it.source === 'server' && it.acctKey && it.day) srvKeys[it.acctKey + '|' + it.day] = true;
  });
  var beforeLen = spendLedger.entries.length;
  spendLedger.entries = spendLedger.entries.filter(function (it) {
    if (!it || !it.day || !(Number(it.amount) > 0.0001)) return false;
    if (it.source !== 'server' && it.acctKey && srvKeys[it.acctKey + '|' + it.day]) return false;
    return true;
  });
  return spendLedger.entries.length !== beforeLen;
}
(function loadSpendLedger() {
  try {
    var raw = localStorage.getItem(SPEND_LEDGER_LS);
    if (raw) {
      var p = JSON.parse(raw);
      if (p && typeof p === 'object') {
        spendLedger.entries = Array.isArray(p.entries) ? p.entries : [];
        spendLedger.serverSnap = (p.serverSnap && typeof p.serverSnap === 'object') ? p.serverSnap : {};
        spendLedger.archiveDays = (p.archiveDays && typeof p.archiveDays === 'object') ? p.archiveDays : {};
        spendLedger.archiveByKey = (p.archiveByKey && typeof p.archiveByKey === 'object') ? p.archiveByKey : {};
        if (sanitizeSpendLedger()) saveSpendLedger();
      }
    }
  } catch (eSl) { typeof diagSwallow === 'function' && diagSwallow('02:537', eSl); }
})();
var spendLedgerTimer = null;
function flushSpendLedger() {
  clearTimeout(spendLedgerTimer);
  spendLedgerTimer = null;
  try {
    localStorage.setItem(SPEND_LEDGER_LS, JSON.stringify(spendLedger));
  } catch (eSs) { typeof diagSwallow === 'function' && diagSwallow('02:543', eSs); }
}
function saveSpendLedger() {
  if (spendLedger.entries.length > 600) {
    /* v17 B03/B05: 裁剪超过 600 条的旧明细前，按 acctKey|day 归档至 archiveByKey，
       保留账号+日+币种身份，重复刷新不翻倍、退款冲正可精准核销 */
    if (!spendLedger.archiveByKey || typeof spendLedger.archiveByKey !== 'object') spendLedger.archiveByKey = {};
    var evicted = spendLedger.entries.slice(0, spendLedger.entries.length - 600);
    for (var ei = 0; ei < evicted.length; ei++) {
      var ev = evicted[ei];
      if (!ev || ev.source !== 'server' || !ev.day || !(Number(ev.amount) > 0)) continue;
      var akEv = ev.acctKey || ev.stId || ev.stName || 'u';
      var kEv = akEv + '|' + ev.day;
      var prevArch = spendLedger.archiveByKey[kEv];
      var baseAmt = (prevArch && prevArch.currency === ev.currency) ? (Number(prevArch.amount) || 0) : 0;
      spendLedger.archiveByKey[kEv] = {
        day: ev.day,
        stId: ev.stId || '',
        acctKey: akEv,
        currency: ev.currency || 'USD',
        amount: Number((baseAmt + Number(ev.amount)).toFixed(6))
      };
    }
    spendLedger.entries = spendLedger.entries.slice(-600);
  }
  if (!refreshing || document.hidden || !spendLedger.entries.length) return flushSpendLedger();
  if (!spendLedgerTimer) spendLedgerTimer = setTimeout(flushSpendLedger, 300);
}
function finishSpendLedgerSave() {
  if (spendLedgerTimer) flushSpendLedger();
}
window.addEventListener('pagehide', finishSpendLedgerSave);
document.addEventListener('visibilitychange', function () {
  if (document.hidden) finishSpendLedgerSave();
});
function fmtSpendAmt(sym, val) {
  var n = Number(val) || 0;
  var dec = (n > 0 && n < 0.01) ? (n < 0.001 ? 4 : 3) : 2;
  return (sym || '$') + fmtNum(n, dec, '', '');
}
function recordSpendLedgerEntry(st, amount, opts) {
  if (!st || !(amount > 0.0001) || !isFinite(Number(amount))) return;
  opts = opts || {};
  var day = opts.day || (typeof stationTodayStr === 'function' ? stationTodayStr(st) : todayStr());
  var ak = acctKeyOf(st, st._acctRef || activeAcctOf(st));
  var c = dispCur(st);
  var curKey = c.tokens ? 'TOKENS' : (c.points ? 'POINTS' : (c.requests ? 'REQUESTS' : (c.displayKey || c.key || 'USD')));
  var sk = ak + '|' + day;
  /* 严格以站点官网实际消耗为准：非服务端实扣（如本地余额差 delta）拒绝写入消费账本 */
  if (opts.source && opts.source !== 'server') return;
  // O-P1-4 / B09: 美元计价但 CNY 展示的站点需按汇率换算后记 CNY（避免 $1.00 误记成 ¥1.00）
  var ledgerAmt = Number(amount);
  if (!c.native && !c.tokens && !c.points && !c.requests && !c.custom && c.rate && isFinite(Number(c.rate)) && Number(c.rate) > 0 && curKey !== c.key) {
    ledgerAmt = ledgerAmt * Number(c.rate);
  }
  var entrySym = curKey === 'USD' ? '$' : (curKey === 'CNY' ? '¥' : (c.sym || '$'));
  var disp = (curKey === 'USD' || curKey === 'CNY') ? fmtSpendAmt(entrySym, ledgerAmt) : (fmtMoney(st, amount) || ('$' + Number(amount).toFixed(2)));
  spendLedger.entries.push({
    day: day, ts: Date.now(), stId: (st._parentSt || st).id || st.id, acctKey: ak,
    stName: acctDisplayName(st._parentSt || st, st._acctRef || activeAcctOf(st)),
    amount: Number(Number(ledgerAmt).toFixed(6)),
    currency: curKey, sym: entrySym,
    dispText: disp,
    source: opts.source || 'delta'
  });
  saveSpendLedger();
}
function syncServerTodayCostToSpendLedger(st, serverTodayCost) {
  if (!st || serverTodayCost == null || !isFinite(Number(serverTodayCost))) return;
  var cur = Number(serverTodayCost);
  if (cur < 0) return;
  var day = typeof stationTodayStr === 'function' ? stationTodayStr(st) : todayStr();
  var ak = acctKeyOf(st, st._acctRef || activeAcctOf(st));
  var sk = ak + '|' + day;
  if (!Array.isArray(spendLedger.entries)) spendLedger.entries = [];
  if (!spendLedger.serverSnap || typeof spendLedger.serverSnap !== 'object') spendLedger.serverSnap = {};
  var prev = Number(spendLedger.serverSnap[sk]) || 0;
  var c = dispCur(st);
  var curKey = c.tokens ? 'TOKENS' : (c.points ? 'POINTS' : (c.requests ? 'REQUESTS' : (c.displayKey || c.key || 'USD')));
  var ledgerAmt = cur;
  if (!c.native && !c.tokens && !c.points && !c.requests && !c.custom && c.rate && isFinite(Number(c.rate)) && Number(c.rate) > 0 && curKey !== c.key) {
    ledgerAmt = ledgerAmt * Number(c.rate);
  }
  var expectedAmt = Number(Number(ledgerAmt).toFixed(6));
  var purgedDelta = false;
  var srvSum = 0, srvCount = 0, curMismatch = false;
  for (var i = 0; i < spendLedger.entries.length; i++) {
    var it = spendLedger.entries[i];
    if (!it || it.acctKey !== ak || it.day !== day) continue;
    if (it.source !== 'server') {
      purgedDelta = true;
    } else {
      srvCount++;
      srvSum += Number(it.amount) || 0;
      if (it.currency !== curKey) curMismatch = true;
    }
  }
  var archRec = (spendLedger.archiveByKey && typeof spendLedger.archiveByKey === 'object') ? spendLedger.archiveByKey[sk] : null;
  /* v10-B03 + v10-B05 + v17: 服务端当日消费是当日权威总额——原地收敛为单条权威日记录，
     并与 archiveByKey 严格互斥核销：已归档且金额未变直接跳过不重复入账，下调/退款归零同步扣减归档 */
  if (cur <= 0.0001) {
    if (prev > 0.0001 || srvCount > 0 || purgedDelta || archRec) {
      spendLedger.entries = spendLedger.entries.filter(function (it) {
        return !(it && it.acctKey === ak && it.day === day);
      });
      if (archRec && spendLedger.archiveByKey) delete spendLedger.archiveByKey[sk];
      spendLedger.serverSnap[sk] = 0;
      saveSpendLedger();
    }
    return;
  }
  if (archRec && srvCount === 0 && archRec.currency === curKey && Math.abs(Number(archRec.amount) - expectedAmt) <= 0.0005 && Math.abs(cur - prev) <= 0.0005) {
    if (purgedDelta) {
      spendLedger.entries = spendLedger.entries.filter(function (it) {
        return !(it && it.source !== 'server' && it.acctKey === ak && it.day === day);
      });
      saveSpendLedger();
    }
    return;
  }
  var needReplace = Math.abs(cur - prev) > 0.0005 || srvCount !== 1 || curMismatch || Math.abs(srvSum - expectedAmt) > 0.0005 || !!archRec;
  if (needReplace) {
    if (archRec && spendLedger.archiveByKey) delete spendLedger.archiveByKey[sk];
    spendLedger.entries = spendLedger.entries.filter(function (it) {
      return !(it && it.acctKey === ak && it.day === day);
    });
    spendLedger.serverSnap[sk] = Number(cur.toFixed(6));
    recordSpendLedgerEntry(st, cur, { source: 'server', day: day });
  } else if (purgedDelta) {
    spendLedger.entries = spendLedger.entries.filter(function (it) {
      return !(it && it.source !== 'server' && it.acctKey === ak && it.day === day);
    });
    saveSpendLedger();
  }
}
function aggregateSpendMetrics() {
  var today = todayStr(), monthPfx = today.slice(0, 7);
  var todayUsd = 0, monthUsd = 0, totalUsd = 0;
  var todayCny = 0, monthCny = 0, totalCny = 0;
  var todayCnt = 0, monthCnt = 0, totalCnt = 0;
  var byDayUsd = {}, byDayCny = {};
  if (spendLedger && spendLedger.archiveDays && typeof spendLedger.archiveDays === 'object') {
    Object.keys(spendLedger.archiveDays).forEach(function (aDay) {
      var ab = spendLedger.archiveDays[aDay];
      if (!ab || typeof ab !== 'object') return;
      var aUsd = Number(ab.usd) || 0, aCny = Number(ab.cny) || 0, aCnt = Number(ab.cnt) || 0;
      totalCnt += aCnt;
      if (aUsd > 0) { totalUsd += aUsd; byDayUsd[aDay] = (byDayUsd[aDay] || 0) + aUsd; }
      if (aCny > 0) { totalCny += aCny; byDayCny[aDay] = (byDayCny[aDay] || 0) + aCny; }
      if (aDay.indexOf(monthPfx) === 0) {
        monthCnt += aCnt;
        if (aUsd > 0) monthUsd += aUsd;
        if (aCny > 0) monthCny += aCny;
      }
      if (aDay === today) {
        todayCnt += aCnt;
        if (aUsd > 0) todayUsd += aUsd;
        if (aCny > 0) todayCny += aCny;
      }
    });
  }
  var liveKeys = Object.create(null);
  (spendLedger.entries || []).forEach(function (it) {
    if (!it || !it.day || !(it.amount > 0)) return;
    /* 严格仅汇总站点官网真实扣费（source === 'server'），过滤历史残留余额差估算记录 */
    if (it.source !== 'server') return;
    if (it.acctKey) liveKeys[it.acctKey + '|' + it.day] = true;
    var amt = Number(it.amount) || 0;
    var isUsd = it.currency === 'USD';
    var isCny = it.currency === 'CNY';
    totalCnt++;
    if (isUsd) { totalUsd += amt; byDayUsd[it.day] = (byDayUsd[it.day] || 0) + amt; }
    else if (isCny) { totalCny += amt; byDayCny[it.day] = (byDayCny[it.day] || 0) + amt; }
    if (it.day.indexOf(monthPfx) === 0) {
      monthCnt++;
      if (isUsd) monthUsd += amt; else if (isCny) monthCny += amt;
    }
    if (it.day === today) {
      todayCnt++;
      if (isUsd) todayUsd += amt; else if (isCny) todayCny += amt;
    }
  });
  if (spendLedger && spendLedger.archiveByKey && typeof spendLedger.archiveByKey === 'object') {
    Object.keys(spendLedger.archiveByKey).forEach(function (akDay) {
      if (liveKeys[akDay]) return;
      var ar = spendLedger.archiveByKey[akDay];
      if (!ar || !ar.day || !(Number(ar.amount) > 0)) return;
      var amt = Number(ar.amount) || 0;
      var isUsd = ar.currency === 'USD';
      var isCny = ar.currency === 'CNY';
      totalCnt++;
      if (isUsd) { totalUsd += amt; byDayUsd[ar.day] = (byDayUsd[ar.day] || 0) + amt; }
      else if (isCny) { totalCny += amt; byDayCny[ar.day] = (byDayCny[ar.day] || 0) + amt; }
      if (ar.day.indexOf(monthPfx) === 0) {
        monthCnt++;
        if (isUsd) monthUsd += amt; else if (isCny) monthCny += amt;
      }
      if (ar.day === today) {
        todayCnt++;
        if (isUsd) todayUsd += amt; else if (isCny) todayCny += amt;
      }
    });
  }
  return { todayUsd: todayUsd, monthUsd: monthUsd, totalUsd: totalUsd, todayCny: todayCny, monthCny: monthCny, totalCny: totalCny, todayCnt: todayCnt, monthCnt: monthCnt, totalCnt: totalCnt, byDayUsd: byDayUsd, byDayCny: byDayCny };
}
var _spendLedgerChartActiveIdx = -1;
var _spendLedgerChartCache = null;
var spendLedgerChartCur = 'AUTO';
function updateSpendLedgerChartStatsDisplay() {
  var statsEl = document.getElementById('spendLedgerChartStats');
  var c = _spendLedgerChartCache;
  if (!statsEl || !c) return;
  var sym = c.sym || '$';
  if (_spendLedgerChartActiveIdx >= 0 && _spendLedgerChartActiveIdx < c.days.length) {
    var pick = c.days[_spendLedgerChartActiveIdx];
    var valStr = pick.val > 0.0001 ? (sym + fmtNum(pick.val, 2, '', '')) : (sym + '0.00');
    statsEl.innerHTML = '<span>' + esc(pick.day) + ' · 当日消耗 <b>' + esc(valStr) + '</b></span>' +
      '<span style="color:var(--dim);font-weight:500">（再点柱体恢复总览）</span>';
    return;
  }
  statsEl.innerHTML = '<span>区间合计 <b>' + esc(sym + fmtNum(c.sumWin, 2, '', '')) + '</b></span>' +
    (c.maxV > 0.0001 ? ('<span>· 单日峰值 <b>' + esc(sym + fmtNum(c.maxV, 2, '', '')) + '</b></span>') : '');
}
function onSpendLedgerBarTap(idx) {
  var svgWrap = document.getElementById('spendLedgerChartSvg');
  if (!svgWrap || !_spendLedgerChartCache) return;
  _spendLedgerChartActiveIdx = (_spendLedgerChartActiveIdx === idx) ? -1 : idx;
  doHaptic('tick');
  var cols = svgWrap.querySelectorAll('.ledger-bar-col');
  for (var i = 0; i < cols.length; i++) {
    cols[i].classList.toggle('is-active', i === _spendLedgerChartActiveIdx);
  }
  updateSpendLedgerChartStatsDisplay();
}
/* 账本柱状图共享渲染（消耗/签到收益两处共用，颜色/阈值/数值格式由 opts 区分） */
function renderLedgerBarChartSvg(svgWrap, days, maxV, animateBars, opts) {
  if (!svgWrap || !Array.isArray(days) || !days.length) return;
  opts = opts || {};
  var n = days.length;
  var W = 320, H = 124, padL = 8, padR = 8, padT = 20, padB = 22;
  var chartW = W - padL - padR;
  var chartH = H - padT - padB;
  var baseY = padT + chartH;
  var step = chartW / n;
  var barW = n <= 7 ? Math.min(26, Math.max(12, step * 0.54)) : Math.max(4, Math.min(9, step * 0.64));
  var rx = n <= 7 ? 5 : 2.5;
  var safeMax = maxV > 0 ? maxV : 1;
  var valTh = typeof opts.valThreshold === 'number' ? opts.valThreshold : 0;
  var activeIdx = typeof opts.activeIdx === 'number' ? opts.activeIdx : -1;
  var tapFn = opts.tapFn || '';
  var todayFill = opts.todayFill || 'var(--green)';
  var todayCls = opts.todayCls || ' is-today';
  var barFill = opts.barFill || 'var(--blue)';
  var fmtVal = typeof opts.fmtVal === 'function' ? opts.fmtVal : function (v) { return '$' + v.toFixed(1); };
  var peakIdx = -1;
  if (maxV > valTh) {
    for (var pi = 0; pi < n; pi++) {
      if (days[pi].val >= maxV - 1e-9) peakIdx = pi;
    }
  }
  var parts = [];
  parts.push('<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" height="' + H + '" role="img" aria-label="趋势柱状图" style="display:block;overflow:visible">');
  parts.push('<line x1="' + padL + '" y1="' + padT + '" x2="' + (W - padR) + '" y2="' + padT + '" stroke="var(--hair2)" stroke-width="0.8" stroke-dasharray="3 3"/>');
  parts.push('<line x1="' + padL + '" y1="' + (padT + chartH / 2).toFixed(1) + '" x2="' + (W - padR) + '" y2="' + (padT + chartH / 2).toFixed(1) + '" stroke="var(--hair2)" stroke-width="0.8" stroke-dasharray="3 3"/>');
  parts.push('<line x1="' + padL + '" y1="' + baseY + '" x2="' + (W - padR) + '" y2="' + baseY + '" stroke="var(--hair)" stroke-width="1"/>');
  for (var i = 0; i < n; i++) {
    var it = days[i];
    var isToday = i === n - 1;
    var isActive = i === activeIdx;
    var hasVal = it.val > valTh;
    var cx = padL + step * i + step / 2;
    var bx = cx - barW / 2;
    var bh = hasVal ? Math.max(5, (it.val / safeMax) * chartH) : 3;
    var by = baseY - bh;
    var fill = hasVal ? (isToday ? todayFill : barFill) : 'var(--hair)';
    var op = hasVal ? (isToday || isActive ? '1' : '0.82') : '0.55';
    var cls = 'ledger-bar-col' + (animateBars ? ' anim-in' : '') + (isToday ? todayCls : '') + (isActive ? ' is-active' : '');
    var dly = Math.min(i * (n <= 7 ? 38 : 12), 260);
    var tapAttr = tapFn ? (' onclick="' + tapFn + '(' + i + ')"') : '';
    parts.push('<g class="' + cls + '" style="--bar-dly:' + dly + 'ms"' + tapAttr + '>');
    parts.push('<rect x="' + (padL + step * i).toFixed(1) + '" y="0" width="' + step.toFixed(1) + '" height="' + H + '" fill="transparent"/>');
    parts.push('<rect class="ledger-bar-rect" x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="' + rx + '" fill="' + fill + '" opacity="' + op + '"/>');
    var showVal = hasVal && (n <= 7 || isToday || isActive || i === peakIdx);
    if (showVal) {
      parts.push('<text class="ledger-bar-val" x="' + cx.toFixed(1) + '" y="' + Math.max(11, by - 4).toFixed(1) + '" text-anchor="middle" font-size="9.5" font-weight="650" fill="' + (isToday || isActive ? 'var(--ink)' : 'var(--sub)') + '">' + esc(fmtVal(it.val)) + '</text>');
    }
    var showLbl = (n <= 7) || i === 0 || isToday || (i % 5 === 0 && i < n - 2);
    if (showLbl) {
      parts.push('<text class="ledger-bar-lbl" x="' + cx.toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle" font-size="9.5"' + (isToday ? ' font-weight="700" fill="var(--ink)"' : ' fill="var(--dim)"') + '>' + esc(it.short) + '</text>');
    }
    parts.push('</g>');
  }
  parts.push('</svg>');
  svgWrap.innerHTML = parts.join('');
}
function renderSpendLedgerTrendChart(animateBars, spOpt) {
  var box = document.getElementById('spendLedgerChartBox');
  var svgWrap = document.getElementById('spendLedgerChartSvg');
  var titleEl = document.getElementById('spendLedgerChartTitle');
  if (!box || !svgWrap) return;
  var sp = spOpt || aggregateSpendMetrics();
  var byDayUsd = (sp && sp.byDayUsd) ? sp.byDayUsd : {};
  var byDayCny = (sp && sp.byDayCny) ? sp.byDayCny : {};
  var hasUsdDay = Object.keys(byDayUsd).length > 0;
  var hasCnyDay = Object.keys(byDayCny).length > 0;
  /* M05: 支持 CNY 消耗趋势，纯人民币记录或显式选 CNY 时切到 ¥ + byDayCny */
  var effCur = (spendLedgerChartCur === 'CNY' && hasCnyDay) ? 'CNY'
    : (spendLedgerChartCur === 'USD' && hasUsdDay) ? 'USD'
    : ((!hasUsdDay && hasCnyDay) ? 'CNY' : 'USD');
  var chartSym = effCur === 'CNY' ? '¥' : '$';
  var byDay = effCur === 'CNY' ? byDayCny : byDayUsd;
  if ((!Array.isArray(spendLedger.entries) || !spendLedger.entries.length) && !hasUsdDay && !hasCnyDay) {
    box.style.display = 'none';
    return;
  }
  box.style.display = '';
  var b7 = document.getElementById('spendChartBtn7'), b30 = document.getElementById('spendChartBtn30');
  if (b7) b7.classList.toggle('on', spendLedgerChartDays === 7);
  if (b30) b30.classList.toggle('on', spendLedgerChartDays === 30);
  if (b7 && b7.parentElement && typeof syncPillThumb === 'function') syncPillThumb(b7.parentElement, !!animateBars);

  var n = spendLedgerChartDays === 30 ? 30 : 7;
  var days = [];
  var now = new Date();
  var sumWin = 0;
  for (var i = n - 1; i >= 0; i--) {
    var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    var ds = fmtLocalDate(d);
    var v = Number(byDay[ds]) || 0;
    sumWin += v;
    days.push({ day: ds, short: (d.getMonth() + 1) + '/' + d.getDate(), val: v });
  }
  var maxV = 0;
  days.forEach(function (x) { if (x.val > maxV) maxV = x.val; });
  _spendLedgerChartCache = { days: days, sumWin: sumWin, maxV: maxV, cur: effCur, sym: chartSym };
  if (_spendLedgerChartActiveIdx >= days.length) _spendLedgerChartActiveIdx = -1;
  if (titleEl) titleEl.textContent = '近 ' + n + ' 天消耗趋势' + (hasUsdDay && hasCnyDay ? ('（' + effCur + '）') : (effCur === 'CNY' ? '（¥）' : ''));
  updateSpendLedgerChartStatsDisplay();

  renderLedgerBarChartSvg(svgWrap, days, maxV, animateBars, {
    todayFill: 'var(--amber)', todayCls: ' is-today is-spend-today',
    activeIdx: _spendLedgerChartActiveIdx, tapFn: 'onSpendLedgerBarTap', valThreshold: 0.0001,
    fmtVal: function (val) { return val >= 100 ? (chartSym + Math.round(val)) : (chartSym + val.toFixed(val >= 10 ? 0 : 1)); }
  });
}
function setSpendLedgerBranch(b) {
  if (b !== 'today' && b !== 'month' && b !== 'total') return;
  spendLedgerBranch = b;
  spendLedgerExpandedKey = null;
  doHaptic('tick');
  renderSpendLedger({ animateList: true });
}
function setSpendLedgerChartDays(n) {
  spendLedgerChartDays = (n === 30) ? 30 : 7;
  _spendLedgerChartActiveIdx = -1;
  doHaptic('tick');
  renderSpendLedgerTrendChart(true);
}
function toggleSpendLedgerAcct(key) {
  var next = (spendLedgerExpandedKey === key) ? null : key;
  spendLedgerExpandedKey = next;
  doHaptic('tick');
  var listEl = document.getElementById('spendLedgerList');
  if (!listEl) { renderSpendLedger(); return; }
  var wraps = listEl.querySelectorAll('.ledger-acct-wrap[data-sk]');
  if (!wraps.length) { renderSpendLedger(); return; }
  Array.prototype.forEach.call(wraps, function (w) {
    var shouldOpen = w.getAttribute('data-sk') === next;
    if (w.classList.contains('open') === shouldOpen) return;
    if (window.MirrorSpringFold && typeof MirrorSpringFold.toggleCard === 'function') {
      MirrorSpringFold.toggleCard(w, shouldOpen, { openClass: 'open', drawerSel: ':scope > .msf-drawer', innerSel: ':scope > .msf-drawer-inner', chevSel: '.ledger-chev svg', headSel: '.ledger-acct-row' });
    } else {
      w.classList.toggle('open', shouldOpen);
    }
  });
}
function renderSpendLedger(opts) {
  opts = opts || {};
  var sumEl = document.getElementById('spendLedgerSummary');
  var listEl = document.getElementById('spendLedgerList');
  var subEl = document.getElementById('spendLedgerSub');
  var footEl = document.getElementById('spendLedgerFoot');
  if (!sumEl || !listEl) return;
  var sp = aggregateSpendMetrics();
  function fmtSpAmt(usd, cny) {
    var parts = [];
    if (usd > 0.0001) parts.push('$' + fmtNum(usd, 2, '', ''));
    if (cny > 0.0001) parts.push('¥' + fmtNum(cny, 2, '', ''));
    return parts.length ? parts.join(' + ') : '$0.00';
  }
  sumEl.innerHTML =
    '<button type="button" class="ledger-box is-spend-today' + (spendLedgerBranch === 'today' ? ' on' : '') + '" onclick="setSpendLedgerBranch(\'today\')" aria-pressed="' + (spendLedgerBranch === 'today' ? 'true' : 'false') + '">' +
      '<span class="lk"><span>今日消耗</span><span class="lcnt">' + sp.todayCnt + '笔</span></span>' +
      '<span class="lv warn">' + esc(fmtSpAmt(sp.todayUsd, sp.todayCny)) + '</span>' +
    '</button>' +
    '<button type="button" class="ledger-box' + (spendLedgerBranch === 'month' ? ' on' : '') + '" onclick="setSpendLedgerBranch(\'month\')" aria-pressed="' + (spendLedgerBranch === 'month' ? 'true' : 'false') + '">' +
      '<span class="lk"><span>本月消耗</span><span class="lcnt">' + sp.monthCnt + '笔</span></span>' +
      '<span class="lv blue">' + esc(fmtSpAmt(sp.monthUsd, sp.monthCny)) + '</span>' +
    '</button>' +
    '<button type="button" class="ledger-box' + (spendLedgerBranch === 'total' ? ' on' : '') + '" onclick="setSpendLedgerBranch(\'total\')" aria-pressed="' + (spendLedgerBranch === 'total' ? 'true' : 'false') + '">' +
      '<span class="lk"><span>累计消耗</span><span class="lcnt">' + sp.totalCnt + '笔</span></span>' +
      '<span class="lv">' + esc(fmtSpAmt(sp.totalUsd, sp.totalCny)) + '</span>' +
    '</button>';

  var bTitle = spendLedgerBranch === 'today' ? '今日消耗' : (spendLedgerBranch === 'month' ? '本月消耗' : '累计消耗');
  renderSpendLedgerTrendChart(!!opts.animateChart, sp);
  if (footEl) footEl.classList.toggle('show', (spendLedger.entries || []).length > 0);

  var today = todayStr(), monthPfx = today.slice(0, 7);
  var filtered = (spendLedger.entries || []).filter(function (it) {
    if (!it || !it.day || it.source !== 'server') return false;
    if (spendLedgerBranch === 'today') return it.day === today;
    if (spendLedgerBranch === 'month') return it.day.indexOf(monthPfx) === 0;
    return true;
  });
  var grpM = {}, grpArr = [];
  filtered.slice().reverse().forEach(function (it) {
    var k = (it.acctKey || it.stId || it.stName) + '|' + (it.currency || 'USD');
    if (!grpM[k]) { grpM[k] = { key: k, stName: it.stName || '站点', currency: it.currency || 'USD', sym: it.sym || '$', sum: 0, lastDay: it.day || '', lastTs: it.ts || 0, items: [] }; grpArr.push(grpM[k]); }
    grpM[k].sum += Number(it.amount) || 0;
    if ((it.ts || 0) > grpM[k].lastTs) { grpM[k].lastTs = it.ts || 0; grpM[k].lastDay = it.day || grpM[k].lastDay; }
    grpM[k].items.push(it);
  });
  grpArr.sort(function (a, b) { return b.sum - a.sum; });
  if (subEl) {
    subEl.textContent = filtered.length
      ? (bTitle + ' · ' + grpArr.length + ' 个账号合计 · 共 ' + filtered.length + ' 笔')
      : (sp.totalCnt > 0 ? (bTitle + ' · 暂无官网实扣记录') : '仅汇总站点官网真实扣费（无余额差估算）');
  }
  if (!sp.totalCnt) {
    listEl.innerHTML = '<div class="mo-empty">暂无官网实扣记录<br>刷新支持用量统计的站点时自动记入账本，不采用余额差估算</div>';
    return;
  }
  if (!grpArr.length) {
    listEl.innerHTML = '<div class="mo-empty">' + esc(bTitle) + '暂无记录<br>可点上方切换查看本月或累计各账号总和</div>';
    return;
  }
  listEl.innerHTML = grpArr.map(function (g) {
    var isExp = spendLedgerExpandedKey === g.key;
    var _tokScale = (typeof TOKENS_PER_USD === 'number' && TOKENS_PER_USD > 0) ? TOKENS_PER_USD : 500000;
    var safeSym = g.currency === 'USD' ? '$' : (g.currency === 'CNY' ? '¥' : g.sym);
    var totTxt = g.currency === 'POINTS' ? ('−' + Math.round(g.sum) + ' 积分')
      : (g.currency === 'TOKENS' ? ('−' + fmtCompactTokensStr(g.sum * _tokScale))
        : (g.currency === 'REQUESTS' ? ('−' + Math.round(g.sum) + ' 次')
          : ('−' + fmtSpendAmt(safeSym, g.sum))));
    var latestStr = (g.lastDay || '') + (g.lastTs ? (' ' + fmtTime(g.lastTs)) : '');
    var metaStr = (g.items.length > 1 ? (g.items.length + ' 笔合计 · 最近 ' + latestStr) : ('1 笔 · ' + latestStr));
    var subHtml = '<div class="msf-drawer"><div class="msf-drawer-inner"><div class="ledger-sub-list">' + g.items.slice(0, 15).map(function (it) {
      var tStr = (it.day || '') + (it.ts ? (' ' + fmtTime(it.ts)) : '') + ' · 官网实扣';
      var aStr = '−' + ((g.currency === 'USD' || g.currency === 'CNY') ? fmtSpendAmt(safeSym, it.amount) : (it.dispText || fmtSpendAmt(safeSym, it.amount)));
      return '<div class="ledger-sub-item"><span>' + esc(tStr) + '</span><span class="ls-amt warn">' + esc(aStr) + '</span></div>';
    }).join('') + '</div></div></div>';
    return '<div class="ledger-acct-wrap' + (isExp ? ' open' : '') + '" data-sk="' + esc(g.key) + '">' +
      '<button type="button" class="ledger-acct-row" aria-expanded="' + (isExp ? 'true' : 'false') + '" onclick="toggleSpendLedgerAcct(\'' + escJs(g.key) + '\')">' +
        '<div class="ck-main"><div class="ck-name">' + esc(g.stName) + '</div><div class="m-status ck-sub-line">' + esc(metaStr) + '</div></div>' +
        '<div class="ck-right"><span class="ck-st warn mono">' + esc(totTxt) + '</span><span class="ledger-chev" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 6 15 12 9 18"/></svg></span></div>' +
      '</button>' + subHtml + '</div>';
  }).join('');
  if (opts.animateList && listEl && typeof staggerModalRows === 'function') staggerModalRows(listEl, '.ledger-acct-wrap');
}
function openSpendLedger(branch) {
  if (branch === 'today' || branch === 'month' || branch === 'total') spendLedgerBranch = branch;
  else {
    var sp0 = aggregateSpendMetrics();
    spendLedgerBranch = sp0.todayCnt > 0 ? 'today' : (sp0.monthCnt > 0 ? 'month' : 'total');
  }
  spendLedgerExpandedKey = null;
  _spendLedgerChartActiveIdx = -1;
  layerPush('spendLedger');
  renderSpendLedger({ animateChart: true, animateList: true });
  var ov = document.getElementById('spendLedgerOverlay');
  if (ov) {
    ov.classList.add('open');
  }
}
function closeSpendLedger() {
  var ov = document.getElementById('spendLedgerOverlay');
  if (ov) ov.classList.remove('open');
  layerPop('spendLedger');
}
function clearSpendLedger() {
  spendLedger = { entries: [], serverSnap: {} };
  saveSpendLedger();
  renderSpendLedger();
  syncToolsLeftCardInPlace(false);
  tipMsg('已清空消耗账本记录');
}

/* ================= v3.9.28 工具页左格自由切换卡（接口连通 / 节点延迟 / 签到收益 / 每日消耗） ================= */
var TOOLS_CARD_LS = 'relayToolsLeftCard';
var TOOLS_CARD_MODES = ['conn', 'latency', 'income', 'spend'];
var toolsLeftCard = 'conn';
try {
  var _savedCard = localStorage.getItem(TOOLS_CARD_LS);
  if (TOOLS_CARD_MODES.indexOf(_savedCard) >= 0) toolsLeftCard = _savedCard;
} catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:908', e); }

var CK_LEDGER_LS = 'relayCkLedger';
var ckLedger = [];
(function loadCkLedger() {
  if (window.MirrorDb && typeof window.MirrorDb.hydrateLedger === 'function') {
    try {
      var dbLg = window.MirrorDb.hydrateLedger();
      if (Array.isArray(dbLg) && dbLg.length) { ckLedger = dbLg; return; }
    } catch (eDbLg) { typeof diagSwallow === 'function' && diagSwallow('02:917', eDbLg); }
  }
  try {
    var raw = localStorage.getItem(CK_LEDGER_LS);
    if (raw) {
      var arr = JSON.parse(raw);
      if (Array.isArray(arr)) ckLedger = arr;
    }
  } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:925', e); }
})();
/* 全局流畅:今日账本条目索引(acctKey|day),免每行倒扫全表(上限2000) */
var _ckLedIdx = null, _ckLedIdxSig = '';
function ckLedgerTodayEntry(acctKey, day) {
  if (typeof ckLedger === 'undefined' || !Array.isArray(ckLedger)) return null;
  var last = ckLedger.length ? ckLedger[ckLedger.length - 1] : null;
  var sig = ckLedger.length + '|' + (last ? (last.acctKey + '|' + last.day + '|' + (last.at || '')) : '');
  if (!_ckLedIdx || sig !== _ckLedIdxSig) {
    _ckLedIdx = {}; _ckLedIdxSig = sig;
    for (var i = 0; i < ckLedger.length; i++) {
      var it = ckLedger[i];
      if (it && it.acctKey && it.day) _ckLedIdx[it.acctKey + '|' + it.day] = it;
    }
  }
  return _ckLedIdx[acctKey + '|' + day] || null;
}
function computeStationCheckinStats(st, acct) {
  var out = { streak: 0, days30: 0, income30: {}, incomeAll: {} };
  if (!st) return out;
  var root = st._parentSt || st;
  var a = acct || st._acctRef || (typeof activeAcctOf === 'function' ? activeAcctOf(root) : null);
  var ak = acctKeyOf(root, a);
  var today = stationTodayStr(root, a);
  var todayUtc = Date.parse(today + 'T00:00:00Z');
  var daySet = Object.create(null);
  if (a && a.checkin === 'done' && a.checkinDay && /^\d{4}-\d{2}-\d{2}$/.test(a.checkinDay)) {
    daySet[a.checkinDay] = true;
  } else if (!a && root.checkin === 'done' && root.checkinDay && /^\d{4}-\d{2}-\d{2}$/.test(root.checkinDay)) {
    daySet[root.checkinDay] = true;
  }
  if (typeof getAcctCheckinDays30d === 'function') {
    getAcctCheckinDays30d(root, a).forEach(function (d0) { if (d0) daySet[d0] = true; });
  }
  var list = Array.isArray(ckLedger) ? ckLedger : [];
  for (var i = 0; i < list.length; i++) {
    var it = list[i];
    if (!it || it.acctKey !== ak || !it.day) continue;
    daySet[it.day] = true;
    var cur = it.currency || (it.points ? 'PTS' : (it.tokens ? 'TOK' : 'USD'));
    var amt = Number(it.origAmt != null ? it.origAmt : it.usd);
    if (!isFinite(amt) || amt <= 0) continue;
    out.incomeAll[cur] = Number(((out.incomeAll[cur] || 0) + amt).toFixed(6));
    if (isFinite(todayUtc)) {
      var itUtc = Date.parse(it.day + 'T00:00:00Z');
      if (isFinite(itUtc) && itUtc <= todayUtc && (todayUtc - itUtc) < 30 * 86400000) {
        out.income30[cur] = Number(((out.income30[cur] || 0) + amt).toFixed(6));
      }
    }
  }
  if (isFinite(todayUtc)) {
    for (var d = 0; d < 30; d++) {
      var dStr = new Date(todayUtc - d * 86400000).toISOString().slice(0, 10);
      if (daySet[dStr]) out.days30++;
    }
    var anchor = daySet[today] ? 0 : 1;
    for (var s = anchor; s < 365; s++) {
      var sStr = new Date(todayUtc - s * 86400000).toISOString().slice(0, 10);
      if (daySet[sStr]) out.streak++;
      else break;
    }
  }
  return out;
}
var CK_LEDGER_AGG_LS = 'relayCkLedgerAggV1';
/* run52085835580: seen 键曾混用 acct|day 与 acct|day|USD，重启重建账本
   时判重失效，今日收益 352.50→705→1058 翻倍。统一 acct|day 并迁移旧键。 */
function ckLedgerSeenKey(acctKey, day) { return String(acctKey || 'u') + '|' + String(day || ''); }
function ckLedgerNormalizeSeen(agg) {
  var seen = {}, changed = false;
  Object.keys((agg && agg.seen) || {}).forEach(function (k) {
    var e = agg.seen[k]; if (!e || !e.day) { changed = true; return; }
    var parts = k.split('|');
    var acct = (parts.length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(parts[parts.length - 2]))
      ? parts.slice(0, -2).join('|')
      : (parts.length >= 2 ? parts.slice(0, -1).join('|') : (parts[0] || 'u'));
    var nk = ckLedgerSeenKey(acct, e.day);
    if (nk !== k) changed = true;
    if (!seen[nk] || (Number(e.usd) || 0) > (Number(seen[nk].usd) || 0)) seen[nk] = e;
  });
  if (changed) {
    agg.seen = seen; agg.days = {};
    Object.keys(seen).forEach(function (k) {
      var e = seen[k], b = agg.days[e.day] || (agg.days[e.day] = { usd: 0, cnt: 0, allCnt: 0 });
      b.allCnt += 1;
      if (!e.nonUsd && Number(e.usd) > 0) { b.usd = Number((b.usd + Number(e.usd)).toFixed(6)); b.cnt += 1; }
    });
    agg._normalized = true;
  }
  return agg;
}
var ckLedgerAgg = ckLedgerNormalizeSeen({ days: {}, seen: {} });
(function () {
  var _aggMigDirty = false;
  try {
    var rawA = localStorage.getItem(CK_LEDGER_AGG_LS);
    if (rawA) {
      var pa = JSON.parse(rawA);
      if (pa && typeof pa === 'object') {
        ckLedgerAgg = ckLedgerNormalizeSeen({ days: (pa.days && typeof pa.days === 'object') ? pa.days : {}, seen: (pa.seen && typeof pa.seen === 'object') ? pa.seen : {}, archivedSeen: (pa.archivedSeen && typeof pa.archivedSeen === 'object') ? pa.archivedSeen : {} });
        if (ckLedgerAgg._normalized) { delete ckLedgerAgg._normalized; _aggMigDirty = true; }
      }
    }
  } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:938', e); }
  if (Array.isArray(ckLedger) && ckLedger.length) {
    var _bootCut90 = new Date(Date.now() - 90 * 86400000);
    var _bootCut90Str = _bootCut90.getFullYear() + '-' + String(_bootCut90.getMonth() + 1).padStart(2, '0') + '-' + String(_bootCut90.getDate()).padStart(2, '0');
    var _preExistingDays = {};
    Object.keys(ckLedgerAgg.days || {}).forEach(function (dKey) {
      var db = ckLedgerAgg.days[dKey];
      if (db && ((Number(db.usd) || 0) > 0 || (Number(db.allCnt) || 0) > 0)) _preExistingDays[dKey] = true;
    });
    ckLedger.forEach(function (it) {
      if (!it || !it.day) return;
      var curIso0 = String(it.currency || (it.points ? 'PTS' : (it.tokens ? 'TOK' : 'USD'))).trim().toUpperCase();
      var isNonUsd = !!(it.tokens || it.points || curIso0 !== 'USD');
      var hasVal = isNonUsd ? ((Number(it.origAmt) || 0) > 0 || (Number(it.usd) || 0) > 0) : ((Number(it.usd) || 0) > 0);
      if (!hasVal) return;
      var dk = ckLedgerSeenKey(it.acctKey || it.stId || it.stName || 'u', it.day);
      if (ckLedgerAgg.seen[dk]) return;
      /* P2-1：旧版 90 天清理曾删掉 seen 键但保留了 days 汇总；若 >90 天且当日汇总已存在，只回填 seen 防重而不重复累加 */
      if (it.day < _bootCut90Str && _preExistingDays[it.day]) {
        ckLedgerAgg.seen[dk] = { day: it.day, usd: isNonUsd ? 0 : Number(it.usd), nonUsd: isNonUsd };
        _aggMigDirty = true;
        return;
      }
      var b = ckLedgerAgg.days[it.day];
      if (!b) { b = { usd: 0, cnt: 0, allCnt: 0 }; ckLedgerAgg.days[it.day] = b; }
      b.allCnt = (b.allCnt || 0) + 1;
      if (!isNonUsd) { b.usd = Number(((b.usd || 0) + Number(it.usd)).toFixed(6)); b.cnt = (b.cnt || 0) + 1; }
      ckLedgerAgg.seen[dk] = { day: it.day, usd: isNonUsd ? 0 : Number(it.usd), nonUsd: isNonUsd };
      _aggMigDirty = true;
    });
  }
  if (_aggMigDirty) {
    saveCkLedgerAgg();
    if (window.MirrorDb && typeof window.MirrorDb.syncLedgerAsync === 'function') {
      try { window.MirrorDb.syncLedgerAsync(ckLedger, ckLedgerAgg); } catch (eDbMig) { typeof diagSwallow === 'function' && diagSwallow('02:aggMigDb', eDbMig); }
    }
  }
})();
function saveCkLedgerAgg() {
  try { localStorage.setItem(CK_LEDGER_AGG_LS, JSON.stringify(ckLedgerAgg)); return true; }
  catch (e) { return false; }
}
function upsertCkLedgerAggEntry(entry) {
  if (!entry || !entry.day || !((entry.usd > 0) || (entry.origAmt > 0))) return;
  var dk = ckLedgerSeenKey(entry.acctKey || entry.stId || entry.stName || 'u', entry.day);
  var curIsoUp = String(entry.currency || (entry.points ? 'PTS' : (entry.tokens ? 'TOK' : 'USD'))).trim().toUpperCase();
  var isNonUsd = !!(entry.tokens || entry.points || curIsoUp !== 'USD');
  var newUsd = isNonUsd ? 0 : Number(entry.usd);
  var prev = ckLedgerAgg.seen[dk] || (ckLedgerAgg.archivedSeen && ckLedgerAgg.archivedSeen[dk]);
  if (ckLedgerAgg.archivedSeen && ckLedgerAgg.archivedSeen[dk]) delete ckLedgerAgg.archivedSeen[dk];
  var b = ckLedgerAgg.days[entry.day];
  if (!b) { b = { usd: 0, cnt: 0, allCnt: 0 }; ckLedgerAgg.days[entry.day] = b; }
  if (prev) {
    if (!prev.nonUsd) {
      b.usd = Math.max(0, Number(((b.usd || 0) - (Number(prev.usd) || 0)).toFixed(6)));
      b.cnt = Math.max(0, (b.cnt || 0) - 1);
    }
    b.allCnt = Math.max(0, (b.allCnt || 0) - 1);
  }
  b.allCnt = (b.allCnt || 0) + 1;
  if (!isNonUsd) {
    b.usd = Number(((b.usd || 0) + newUsd).toFixed(6));
    b.cnt = (b.cnt || 0) + 1;
  }
  ckLedgerAgg.seen[dk] = { day: entry.day, usd: newUsd, nonUsd: isNonUsd };
  /* P2-1 + v17 B02：seen 按 90 天及存活明细裁剪时，同步将裁剪键留档至 archivedSeen，
     确保历史重叠备份导入仍能按账号+日精确去重而不翻倍 */
  var _cut = new Date(Date.now() - 90 * 86400000);
  var _cutStr = _cut.getFullYear() + '-' + String(_cut.getMonth() + 1).padStart(2, '0') + '-' + String(_cut.getDate()).padStart(2, '0');
  if (Array.isArray(ckLedger) && ckLedger.length) {
    for (var _li = 0; _li < ckLedger.length; _li++) {
      var _ld = ckLedger[_li] && ckLedger[_li].day;
      if (_ld && _ld < _cutStr) _cutStr = _ld;
    }
  }
  Object.keys(ckLedgerAgg.seen).forEach(function (k) {
    var evS = ckLedgerAgg.seen[k];
    if (evS && evS.day && evS.day < _cutStr) {
      if (!ckLedgerAgg.archivedSeen || typeof ckLedgerAgg.archivedSeen !== 'object') ckLedgerAgg.archivedSeen = {};
      var pArch = ckLedgerAgg.archivedSeen[k];
      var evUsd = evS.nonUsd ? 0 : (Number(evS.usd) || 0);
      if (!pArch || (!evS.nonUsd && evUsd > (Number(pArch.usd) || 0))) {
        ckLedgerAgg.archivedSeen[k] = { day: evS.day, usd: evUsd, nonUsd: !!evS.nonUsd };
      }
      delete ckLedgerAgg.seen[k];
    }
  });
}
function saveCkLedger() {
  _ckLedIdx = null; _ckLedIdxSig = '';
  saveCkLedgerAgg();
  if (window.MirrorDb && typeof window.MirrorDb.syncLedgerAsync === 'function') {
    try { window.MirrorDb.syncLedgerAsync(ckLedger, ckLedgerAgg); } catch (eDbLgW) { typeof diagSwallow === 'function' && diagSwallow('02:988', eDbLgW); }
    if (typeof window.MirrorDb.isSqliteOnly === 'function' && window.MirrorDb.isSqliteOnly()) return true;
  }
  try { localStorage.setItem(CK_LEDGER_LS, JSON.stringify(ckLedger.slice(-2000))); return true; }
  catch (e) { pushLocalDiag('storage-err', CK_LEDGER_LS, 0, '签到收益账本写入失败: ' + String(e), 'ERR'); return false; }
}
function recordCkIncome(st, usdAmt, src, overrideDay, opts) {
  if (!st || usdAmt == null || !isFinite(usdAmt) || usdAmt <= 0.0001) return true;
  var day = (overrideDay && /^\d{4}-\d{2}-\d{2}$/.test(String(overrideDay))) ? String(overrideDay) : stationTodayStr(st);
  var month = day.slice(0, 7);
  var ak = acctKeyOf(st);
  var root = st._parentSt || st;
  var acct = st._acctRef || activeAcctOf(root);
  var name = acctDisplayName(root, acct);
  var forcePts = !!(opts && opts.forcePoints);
  var c = forcePts ? { key: 'POINTS', points: true, tokens: false, sym: '', suffix: ' 积分' } : dispCur(st);
  var isVoCny = !forcePts && !!(root && ((root.voCurrency && String(root.voCurrency).toUpperCase() === 'CNY') || (root.nativeCurrency && String(root.nativeCurrency).toUpperCase() === 'CNY')));
  var nativeFiatIso = (!forcePts && !c.points && !c.tokens && !c.requests && !c.custom && c.native && c.key && c.key !== 'USD')
    ? String(c.key).toUpperCase()
    : (isVoCny ? 'CNY' : '');
  var rawAmt = Number(usdAmt);
  /* F-07 + 4.2.1 修复：非 USD 原币（CNY/EUR/HKD/GBP/JPY）与积分/Token 均按原单位记账，不换算美元 */
  var dispAmt = rawAmt;
  var usdVal = (c.tokens || c.points || c.requests || c.custom || nativeFiatIso) ? 0 : rawAmt;
  var curIso = c.points ? 'PTS' : (c.tokens ? 'TOK' : (c.requests ? 'REQ' : (c.custom ? 'CUSTOM' : (nativeFiatIso || 'USD'))));
  var dispTxtVal = forcePts ? ('+' + fmtNum(dispAmt, Math.abs(dispAmt - Math.round(dispAmt)) < 0.005 ? 0 : 2, '', ' 积分')) : fmtMoneyDelta(st, dispAmt);
  var entry = {
    id: 'lg_' + ak + '_' + day + '_' + curIso,
    stId: root.id,
    stName: name,
    acctKey: ak,
    day: day,
    month: month,
    usd: usdVal,
    origAmt: dispAmt,
    currency: curIso,
    fxRate: 1,
    dispText: dispTxtVal,
    tokens: !!(c.tokens || c.points),
    points: !!c.points,
    at: Date.now(),
    src: src || 'checkin'
  };
  var prevLedger = ckLedger.slice(), replaced = false;
  /* F-15 修复：同账号同日多笔累加，不再后笔覆盖前笔 */
  for (var i = ckLedger.length - 1; i >= 0; i--) {
    var _pe = ckLedger[i];
    if (_pe && _pe.acctKey === ak && _pe.day === day && (_pe.currency || 'USD') === curIso) {
      // Idempotency: the same grant re-reported (bg delta consumed again,
      // or foreground + bg both recording it) must not add twice.
      var sameAmt = Math.abs((Number(_pe.lastAmt) || 0) - rawAmt) < 0.0001
        || Math.abs((Number(_pe.origAmt) || 0) - rawAmt) < 0.0001;
      var recentDup = (Date.now() - (Number(_pe.lastAt) || Number(_pe.at) || 0)) < 10 * 60 * 1000;
      if (sameAmt && (src === 'bg' || _pe.src === 'bg' || _pe.lastSrc === src || recentDup)) {
        return true;
      }
      entry.usd = Number(((Number(_pe.usd) || 0) + entry.usd).toFixed(6));
      entry.origAmt = Number(((Number(_pe.origAmt) || 0) + entry.origAmt).toFixed(6));
      entry.dispText = (curIso === 'PTS')
        ? ('+' + fmtNum(entry.origAmt, Math.abs(entry.origAmt - Math.round(entry.origAmt)) < 0.005 ? 0 : 2, '', ' 积分'))
        : fmtMoneyDelta(st, entry.origAmt);
      entry.lastAmt = rawAmt; entry.lastSrc = src || 'checkin'; entry.lastAt = Date.now();
      ckLedger[i] = entry; replaced = true; break;
    }
  }
  if (!replaced) { entry.lastAmt = rawAmt; entry.lastSrc = src || 'checkin'; entry.lastAt = Date.now(); }
  if (!replaced) ckLedger.push(entry); if (ckLedger.length > 2000) ckLedger = ckLedger.slice(-2000);
  upsertCkLedgerAggEntry(entry);
  if (!saveCkLedger()) { ckLedger = prevLedger; return false; }
  if (activeTab === 'tools') syncToolsLeftCardInPlace(false);
  if (document.getElementById('ckLedgerOverlay') && document.getElementById('ckLedgerOverlay').classList.contains('open')) renderCkLedger();
  return true;
}
function fmtUsdCompact(v) {
  var n = Number(v) || 0;
  if (n >= 1000) return '+$' + Math.round(n).toLocaleString('en-US');
  return '+$' + n.toFixed(2);
}
function fmtLatencyMs(ms) {
  var n = Number(ms) || 0;
  if (n < 1000) return Math.round(n) + 'ms';
  return (n / 1000).toFixed(1) + 's';
}
function aggregateConnMetrics() {
  var total = 0, tested = 0, ok = 0, bad = 0, noKey = 0, partial = 0;
  var latSum = 0, latCnt = 0, fastest = null;
  stations.forEach(function (st) {
    syncActiveToAccount(st);
    ensureAccounts(st).forEach(function (a) {
      if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, a)) return;
      total++;
      var cs = connSummaryFor(st, a);
      if (cs && cs.at && Date.now() - Number(cs.at) > 86400000) cs = null;
      if (cs) {
        if (cs.noKey) { noKey++; return; }
        if (cs.staleModel || cs.skipped) return;
        tested++;
        if (cs.ok) {
          ok++;
          if (cs.totalKeys > 1 && cs.okCount < cs.totalKeys) partial++;
          if (cs.ms && cs.ms > 0) {
            latSum += cs.ms;
            latCnt++;
            var nm = acctDisplayName(st, a);
            if (!fastest || cs.ms < fastest.ms) fastest = { name: nm, ms: cs.ms };
          }
        } else {
          bad++;
        }
      }
    });
  });
  return {
    total: total, tested: tested, ok: ok, bad: bad, noKey: noKey, partial: partial,
    untested: Math.max(0, total - tested - noKey),
    avgMs: latCnt ? (latSum / latCnt) : null,
    latCnt: latCnt, fastest: fastest
  };
}
function aggregateCkIncome() {
  var today = todayStr();
  var month = today.slice(0, 7);
  var todayUsd = 0, todayCnt = 0, monthUsd = 0, monthCnt = 0, totalUsd = 0, totalCnt = 0;
  var todayAllCnt = 0, monthAllCnt = 0, totalAllCnt = 0;
  var daysMap = (ckLedgerAgg && ckLedgerAgg.days) ? ckLedgerAgg.days : {};
  var dayKeys = Object.keys(daysMap);
  if (dayKeys.length) {
    for (var dIdx = 0; dIdx < dayKeys.length; dIdx++) {
      var dk = dayKeys[dIdx], b = daysMap[dk];
      if (!b) continue;
      var u = Number(b.usd) || 0, cUsd = Number(b.cnt) || 0, cAll = Number(b.allCnt != null ? b.allCnt : cUsd) || 0;
      totalUsd += u; totalCnt += cUsd; totalAllCnt += cAll;
      if (dk.slice(0, 7) === month) { monthUsd += u; monthCnt += cUsd; monthAllCnt += cAll; }
      if (dk === today) { todayUsd += u; todayCnt += cUsd; todayAllCnt += cAll; }
    }
  } else {
    for (var i = 0; i < ckLedger.length; i++) {
      var it = ckLedger[i];
      if (!it || !(it.usd > 0)) continue;
      totalAllCnt++;
      if (it.month === month) monthAllCnt++;
      if (it.day === today) todayAllCnt++;
      if (it.tokens || it.points) continue;
      totalUsd += it.usd; totalCnt++;
      if (it.month === month) { monthUsd += it.usd; monthCnt++; }
      if (it.day === today) { todayUsd += it.usd; todayCnt++; }
    }
  }
  return {
    todayUsd: todayUsd, todayCnt: todayCnt, todayAllCnt: todayAllCnt,
    monthUsd: monthUsd, monthCnt: monthCnt, monthAllCnt: monthAllCnt,
    totalUsd: totalUsd, totalCnt: totalCnt, totalAllCnt: totalAllCnt
  };
}
/* v3.9.28 节点延迟后台并发测速引擎（纯网络 RTT 口径隔离 + 原地进度动画 + 全局跟随） */
var NODE_LAT_LS = 'relayNodeLatency';
var latBatch = {
  running: false,
  done: 0,
  total: 0,
  curLabel: '',
  startedAt: 0,
  lastAt: 0,
  map: {}
};
(function loadNodeLatCache() {
  try {
    var raw = localStorage.getItem(NODE_LAT_LS);
    if (raw) {
      var obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') latBatch.map = obj;
    }
  } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:1152', e); }
})();
function saveNodeLatCache() {
  try { localStorage.setItem(NODE_LAT_LS, JSON.stringify(latBatch.map)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:1155', e); }
}
function pruneNodeLatCache() {
  var alive = {};
  stations.forEach(function (st) { alive[st.id] = siteOrigin(st); });
  var dirty = false;
  Object.keys(latBatch.map).forEach(function (id) {
    var rec = latBatch.map[id];
    if (!alive[id] || (rec && rec.origin && rec.origin !== alive[id])
        || (rec && rec.at && Date.now() - Number(rec.at) > 24 * 3600 * 1000)) {
      delete latBatch.map[id];
      dirty = true;
    }
  });
  if (dirty) saveNodeLatCache();
}
function clearNodeLatencyFor(id) {
  if (!id) return;
  if (Object.prototype.hasOwnProperty.call(latBatch.map, id)) {
    delete latBatch.map[id];
    saveNodeLatCache();
  }
  if (activeTab === 'tools') scheduleLatInline();
  else _toolsDirty = true;
}
var _latRaf = null, _latLastAt = 0, _latTrailT = null;
function scheduleLatInline() {
  var _waitLat = 250 - (Date.now() - _latLastAt);
  if (_waitLat > 0) {
    if (!_latTrailT) _latTrailT = setTimeout(function () { _latTrailT = null; scheduleLatInline(); }, _waitLat);
    return;
  }
  if (_latRaf) return;
  _latRaf = requestAnimationFrame(function () {
    _latRaf = null; _latLastAt = Date.now();
    if (activeTab === 'tools') syncToolsLeftCardInPlace(false);
    else _toolsDirty = true;
    var lo = document.getElementById('latOverlay');
    if (lo && lo.classList.contains('open')) renderLatList();
  });
}
function aggregateLatencyMetrics() {
  pruneNodeLatCache();
  var latSum = 0, latCnt = 0, testedCnt = 0, badCnt = 0, fastest = null;
  stations.forEach(function (st) {
    var orig = siteOrigin(st);
    var rec = latBatch.map[st.id];
    if (rec && rec.at && (!rec.origin || rec.origin === orig)) {
      testedCnt++;
      if (rec.ok && rec.ms > 0) {
        latSum += rec.ms;
        latCnt++;
        if (!fastest || rec.ms < fastest.ms) fastest = { name: st.name, ms: rec.ms };
      } else {
        badCnt++;
      }
    }
  });
  return {
    total: stations.length,
    testedCnt: testedCnt,
    latCnt: latCnt,
    badCnt: badCnt,
    avgMs: latCnt ? (latSum / latCnt) : null,
    fastest: fastest
  };
}
async function probeNodeLatencyOne(st) {
  var primaryOrigin = originOf(st.apiHost || st.siteUrl || '');
  var siteOrig = siteOrigin(st);
  if (!primaryOrigin) return { ok: false, ms: 0 };
  var nowFn = function () {
    return (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now() : Date.now();
  };
  var t0 = nowFn();
  try {
    var r = await bridgeFetch(primaryOrigin + '/api/status', { method: 'GET', timeoutMs: 3500 });
    var ms = Math.max(1, Math.round(nowFn() - t0));
    if (r && r.status > 0 && r.status < 500) return { ok: true, ms: ms };
    if (siteOrig && siteOrig !== primaryOrigin) {
      var t1 = nowFn();
      var r2 = await bridgeFetch(siteOrig + '/', { method: 'GET', timeoutMs: 3500 });
      var ms2 = Math.max(1, Math.round(nowFn() - t1));
      if (r2 && r2.status > 0 && r2.status < 500) return { ok: true, ms: ms2 };
    }
  } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:1235', e); }
  return { ok: false, ms: 0 };
}
function stopLatBatch() {
  if (!latBatch.running) return;
  latBatch.stop = true;
  if (latBatch.abort) latBatch.abort.stop();
  cancelNativeActiveOps({ webAct: false, http: true, exclude: 'lat' });
  tipMsg('已停止节点测速');
}
async function runLatencyBgTest() {
  if (latBatch.running) {
    stopLatBatch();
    return;
  }
  if (refreshing) {
    tipMsg('正在刷新站点 · 稍后再测速');
    return;
  }
  if (!stations.length) {
    tipMsg('暂无可测速节点');
    return;
  }
  var disabledStN = 0;
  var list = stations.filter(function (st0) {
    if (!st0) return false;
    var acs0 = ensureAccounts(st0);
    var allOff = acs0.length > 0 && acs0.every(function (a0) {
      return (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st0, a0))
        || (typeof isAcctBanned === 'function' && isAcctBanned(st0, a0));
    });
    if (allOff) { disabledStN++; return false; }
    return true;
  });
  if (!list.length) {
    tipMsg('所有站点账号均已停用或封禁，无法执行节点测速');
    return;
  }
  if (disabledStN > 0) {
    tipMsg('已跳过 ' + disabledStN + ' 个已停用站点（开始测速其余 ' + list.length + ' 个）');
  }
  var ctl = makeBatchAbort();
  latBatch.running = true;
  latBatch.stop = false;
  latBatch.abort = ctl;
  latBatch.startedAt = Date.now();
  latBatch.done = 0;
  latBatch.total = list.length;
  latBatch.curLabel = '后台并发测速中…';
  syncToolsLeftCardInPlace(false);
  var lo0 = document.getElementById('latOverlay');
  if (lo0 && lo0.classList.contains('open')) renderLatList();

  var idx = 0;
  async function latWorker() {
    while (idx < list.length && !ctl.stopped) {
      var st = list[idx++];
      if (!byId(st.id)) {
        latBatch.done++;
        scheduleLatInline();
        continue;
      }
      latBatch.curLabel = '测速 ' + st.name + '…';
      scheduleLatInline();
      var res = await ctl.race(probeNodeLatencyOne(st));
      if (res === BATCH_ABORTED || ctl.stopped) break;
      if (byId(st.id)) {
        latBatch.map[st.id] = {
          ok: !!res.ok,
          ms: res.ok ? res.ms : 0,
          at: Date.now(),
          origin: siteOrigin(st)
        };
      }
      latBatch.done++;
      scheduleLatInline();
    }
  }
  try {
    var ws = [];
    for (var i = 0; i < Math.min(10, list.length); i++) ws.push(latWorker());
    await Promise.all(ws);
    if (!ctl.stopped) {
      latBatch.lastAt = Date.now();
      pruneNodeLatCache();
      saveNodeLatCache();
      scheduleLatInline();
      await sleepMs(120);
    } else {
      pruneNodeLatCache();
      saveNodeLatCache();
    }
  } finally {
    latBatch.running = false;
    latBatch.abort = null;
  }
  if (activeTab === 'tools') syncToolsLeftCardInPlace(false);
  else _toolsDirty = true;
  var loEnd = document.getElementById('latOverlay');
  if (loEnd && loEnd.classList.contains('open')) renderLatList();
  if (ctl.stopped) return;
  var lm = aggregateLatencyMetrics();
  if (lm.latCnt > 0 && lm.avgMs != null) {
    tipMsg('节点测速完成 · 均值 ' + fmtLatencyMs(lm.avgMs) + (lm.fastest ? (' · 最快 ' + lm.fastest.name) : ''));
  } else {
    tipMsg('测速完成 · 暂未检测到可用节点');
  }
}
function metaSubRowHtml(infoHtml, chevFn, chevAria) {
  return '<span class="meta-sub-info">' + infoHtml + '</span>' +
    '<button type="button" class="meta-chev-btn" onclick="event.stopPropagation();' + chevFn + '" aria-label="' + esc(chevAria || '查看全部结果') + '">›</button>';
}
function computeToolsLeftCardModel() {
  var mode = TOOLS_CARD_MODES.indexOf(toolsLeftCard) >= 0 ? toolsLeftCard : 'conn';
  var modeIdx = TOOLS_CARD_MODES.indexOf(mode);
  var dotsHtml = '<span class="meta-dots">' +
    TOOLS_CARD_MODES.map(function (_, idx) { return '<i' + (idx === modeIdx ? ' class="on"' : '') + '></i>'; }).join('') +
  '</span>';
  if (mode === 'conn') {
    var cm = aggregateConnMetrics();
    var allClear = cm.total > 0 && cm.tested === cm.total && cm.ok === cm.total && !cm.bad && !cm.noKey && !cm.partial;
    var ratioC = cm.tested ? (cm.total ? Math.min(1, cm.ok / cm.total) : 1) : 0;
    var valHtmlC = cm.tested
      ? ('<div class="doc-meta-v-row"><div class="doc-meta-v ' + ((cm.bad || cm.partial) ? 'warn' : 'ok') + '">' + cm.ok + '</div><span class="meta-den">/ ' + cm.total + ' 正常</span></div>')
      : (cm.noKey
        ? '<div class="doc-meta-v-row"><div class="doc-meta-v muted sm">缺密钥 ' + cm.noKey + '</div></div>'
        : '<div class="doc-meta-v-row"><div class="doc-meta-v muted sm">待检测</div></div>');
    var tailChip = '';
    if (allClear) tailChip = '<span class="meta-chip">全部畅通</span>';
    else if (cm.bad) tailChip = '<span class="meta-chip"><i class="meta-dot warn"></i>异常 ' + cm.bad + '</span>';
    else if (cm.partial) tailChip = '<span class="meta-chip"><i class="meta-dot warn"></i>部分畅通</span>';
    else if (cm.untested > 0) tailChip = '<span class="meta-chip">未测 ' + cm.untested + '</span>';
    else if (cm.noKey > 0) tailChip = '<span class="meta-chip">缺密钥 ' + cm.noKey + '</span>';
    var infoC = cm.tested
      ? ('<span class="meta-chip"><i class="meta-dot ok"></i>正常 ' + cm.ok + '</span>' + tailChip)
      : (cm.noKey ? '<span class="meta-chip">未配密钥 · 点卡片查看</span>' : '<span class="meta-chip">点卡片检测连通</span>');
    return {
      mode: 'conn', title: '接口连通', dotsHtml: dotsHtml,
      valHtml: valHtmlC, ratio: ratioC,
      barCls: allClear ? 'done' : '',
      subHtml: metaSubRowHtml(infoC, 'onToolsLeftCardChevTap()', '查看全部连通结果'),
      aria: '接口连通 · 点中间重测，点右下角看结果'
    };
  }
  if (mode === 'latency') {
    var runL = !!latBatch.running;
    var lm = aggregateLatencyMetrics();
    var hasLat = lm.latCnt > 0 && lm.avgMs != null;
    var allFailL = !runL && !hasLat && lm.testedCnt > 0;
    var ratioL = runL
      ? (latBatch.total ? Math.max(0.12, Math.min(1, latBatch.done / latBatch.total)) : 0.14)
      : (hasLat
        ? Math.max(0.18, Math.min(1, 1 - (lm.avgMs - 200) / 3000))
        : (allFailL ? 0.16 : 0));
    var latCls = runL ? 'blue'
      : (hasLat ? (lm.avgMs <= 800 ? 'ok' : (lm.avgMs <= 1800 ? 'blue' : 'warn')) : (allFailL ? 'err' : 'muted'));
    var valHtmlL = runL
      ? ('<div class="doc-meta-v-row"><div class="doc-meta-v blue">' + Math.round(ratioL * 100) + '%</div><span class="meta-den">' + latBatch.done + '/' + latBatch.total + '</span></div>')
      : (hasLat
        ? ('<div class="doc-meta-v-row"><div class="doc-meta-v ' + latCls + '">' + fmtLatencyMs(lm.avgMs) + '</div><span class="meta-den">均值</span></div>')
        : (allFailL
          ? ('<div class="doc-meta-v-row"><div class="doc-meta-v err sm">均超时</div></div>')
          : ('<div class="doc-meta-v-row"><div class="doc-meta-v muted sm">待测速</div></div>')));
    var infoL = runL
      ? ('<span class="meta-chip">' + esc(latBatch.curLabel || '测速中 · 点停止') + '</span>')
      : ((hasLat && lm.fastest)
        ? ('<span class="meta-chip"><i class="meta-dot ok"></i>最快 ' + esc(lm.fastest.name) + ' ' + fmtLatencyMs(lm.fastest.ms) + '</span>')
        : (allFailL
          ? '<span class="meta-chip"><i class="meta-dot err"></i>点卡片重测</span>'
          : '<span class="meta-chip">点卡片后台测速</span>'));
    var barClsL = runL
      ? 'active lat-active'
      : (hasLat
        ? (lm.avgMs <= 800 ? 'done' : (lm.avgMs > 1800 ? 'warn' : ''))
        : (allFailL ? 'bad' : ''));
    return {
      mode: 'latency', title: '节点延迟', dotsHtml: dotsHtml,
      running: runL,
      valHtml: valHtmlL, ratio: ratioL,
      barCls: barClsL,
      subHtml: metaSubRowHtml(infoL, 'onToolsLeftCardChevTap()', '查看全部节点延迟明细'),
      aria: runL ? '节点延迟 · 测速中点按停止' : '节点延迟 · 点中间重测，点右下角看明细'
    };
  }
  if (mode === 'spend') {
    var spM = aggregateSpendMetrics();
    var hasTdS = spM.todayUsd > 0.0001 || spM.todayCny > 0.0001;
    var hasMoS = spM.monthUsd > 0.0001 || spM.monthCny > 0.0001;
    var valStrS = hasTdS
      ? (spM.todayUsd > 0.0001 ? ('$' + fmtNum(spM.todayUsd, 2, '', '')) : ('¥' + fmtNum(spM.todayCny, 2, '', '')))
      : (hasMoS ? (spM.monthUsd > 0.0001 ? ('$' + fmtNum(spM.monthUsd, 2, '', '')) : ('¥' + fmtNum(spM.monthCny, 2, '', ''))) : '$0.00');
    var denS = hasTdS ? '今日' : (hasMoS ? '本月' : '今日');
    var infoS = hasTdS
      ? ('<span class="meta-chip"><i class="meta-dot warn"></i>本月 ' + esc(spM.monthUsd > 0.0001 ? ('$' + fmtNum(spM.monthUsd, 2, '', '')) : ('¥' + fmtNum(spM.monthCny, 2, '', ''))) + '</span>')
      : (hasMoS ? ('<span class="meta-chip">本月 ' + spM.monthCnt + ' 笔</span>') : '<span class="meta-chip">自动追踪消费</span>');
    return {
      mode: 'spend', title: '每日消耗', dotsHtml: dotsHtml,
      valHtml: '<div class="doc-meta-v-row"><div class="doc-meta-v ' + (hasTdS ? 'warn' : (hasMoS ? 'blue' : 'muted md')) + '">' + esc(valStrS) + '</div><span class="meta-den">' + denS + '</span></div>',
      ratio: hasTdS ? Math.min(1, Math.max(0.2, spM.todayCnt / 10)) : (hasMoS ? 0.35 : 0),
      barCls: hasTdS ? 'warn' : '',
      subHtml: metaSubRowHtml(infoS, 'onToolsLeftCardChevTap()', '查看消耗账本明细'),
      aria: '每日消耗 · 点击查看消耗账本与趋势'
    };
  }
  var inc = aggregateCkIncome();
  var aggCk = aggregateCheckinMetrics();
  var denom = Math.max(1, aggCk.elig || 1); /* R1：同上 */
  var ratioI = inc.todayUsd > 0
    ? Math.max(0.18, Math.min(1, inc.todayCnt / denom))
    : (inc.monthUsd > 0 ? Math.max(0.14, Math.min(1, inc.monthCnt / (denom * 10))) : 0);
  var valHtmlI = inc.todayUsd > 0
    ? ('<div class="doc-meta-v-row"><div class="doc-meta-v ok">' + fmtUsdCompact(inc.todayUsd) + '</div><span class="meta-den">今日</span></div>')
    : (inc.monthUsd > 0
      ? ('<div class="doc-meta-v-row"><div class="doc-meta-v blue">' + fmtUsdCompact(inc.monthUsd) + '</div><span class="meta-den">本月</span></div>')
      : ('<div class="doc-meta-v-row"><div class="doc-meta-v muted md">+$0.00</div><span class="meta-den">今日</span></div>'));
  var infoI = inc.todayUsd > 0
    ? ('<span class="meta-chip"><i class="meta-dot ok"></i>本月 ' + fmtUsdCompact(inc.monthUsd) + '</span>')
    : (inc.monthUsd > 0
      ? ('<span class="meta-chip">本月 ' + inc.monthCnt + ' 笔</span>')
      : '<span class="meta-chip">签到自动记账</span>');
  return {
    mode: 'income', title: '签到收益', dotsHtml: dotsHtml,
    valHtml: valHtmlI, ratio: ratioI,
    barCls: inc.todayUsd > 0 ? 'done' : '',
    subHtml: metaSubRowHtml(infoI, 'onToolsLeftCardChevTap()', '查看全部签到收益账本'),
    aria: '签到收益 · 点击查看签到收益账本与趋势'
  };
}
function syncToolsLeftCardInPlace(animateSwap, force) {
  if (activeTab !== 'tools' && !force) { _toolsDirty = true; return; }
  var cell = document.getElementById('toolsLeftCard');
  if (!cell) return;
  var m = computeToolsLeftCardModel();
  cell.setAttribute('aria-label', m.aria);
  cell.classList.toggle('lat-running', !!m.running);
  var tit = document.getElementById('toolsLeftTitle');
  var titHtml = esc(m.title) + m.dotsHtml;
  if (tit && tit.innerHTML !== titHtml) tit.innerHTML = titHtml;
  var valW = document.getElementById('toolsLeftValWrap');
  if (valW && valW.innerHTML !== m.valHtml) valW.innerHTML = m.valHtml;
  var bar = document.getElementById('toolsLeftBar');
  if (bar) bar.classList.toggle('lat-testing', !!m.running);
  var fill = document.getElementById('toolsLeftFill');
  if (fill) {
    if (fill.className !== m.barCls) fill.className = m.barCls;
    updateBarInPlace(fill, 'scaleX(' + m.ratio.toFixed(3) + ')');
  }
  var subR = document.getElementById('toolsLeftSub');
  if (subR && subR.innerHTML !== m.subHtml) subR.innerHTML = m.subHtml;
  if (animateSwap && !reduceMotion.matches && fxMode !== 'simple') {
    [tit, valW, subR].forEach(function (el) {
      if (!el || typeof el.animate !== 'function') return;
      safeAnimate(el, [
        { opacity: 0.25, transform: 'translate3d(0, 6px, 0) scale(.985)' },
        { opacity: 1, transform: 'none' }
      ], { duration: 240, easing: 'cubic-bezier(.22, 1, .36, 1)' });
    });
  }
}
function cycleToolsLeftCard() {
  var i = TOOLS_CARD_MODES.indexOf(toolsLeftCard);
  toolsLeftCard = TOOLS_CARD_MODES[(i + 1) % TOOLS_CARD_MODES.length];
  try { localStorage.setItem(TOOLS_CARD_LS, toolsLeftCard); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:1506', e); }
  syncToolsLeftCardInPlace(true);
}
function onToolsLeftCardTap() {
  if (toolsLeftCard === 'spend') { openSpendLedger(); return; }
  if (toolsLeftCard === 'income') { openCkLedger(); return; }
  if (toolsLeftCard === 'latency') { runLatencyBgTest(); return; }
  if (connBatch.running) { openConnOverlay(); return; }
  testConnectivity();
}
function onToolsLeftCardChevTap() {
  if (toolsLeftCard === 'spend') { openSpendLedger(); return; }
  if (toolsLeftCard === 'income') { openCkLedger(); return; }
  if (toolsLeftCard === 'latency') { openLatOverlay(); return; }
  openConnResultView();
}
function renderLatList() {
  var el = document.getElementById('latList');
  if (!el) return;
  pruneNodeLatCache();
  var lm = aggregateLatencyMetrics();
  var fastId = null, fastMs = Infinity;
  stations.forEach(function (st) {
    var rec = latBatch.map[st.id];
    if (rec && rec.ok && rec.ms > 0 && rec.ms < fastMs) { fastMs = rec.ms; fastId = st.id; }
  });
  var sorted = stations.slice().sort(function (a, b) {
    var ra = latBatch.map[a.id], rb = latBatch.map[b.id];
    var va = (ra && ra.ok && ra.ms > 0) ? ra.ms : (ra && ra.at ? 999998 : 999999);
    var vb = (rb && rb.ok && rb.ms > 0) ? rb.ms : (rb && rb.at ? 999998 : 999999);
    return va - vb;
  });
  if (!sorted.length) {
    el.innerHTML = '<div class="mo-empty">暂无可测速节点</div>';
  } else {
    el.innerHTML = sorted.map(function (st) {
      var rec = latBatch.map[st.id];
      var isFast = fastId && st.id === fastId && lm.latCnt > 1;
      var subTxt = hostOf(st.apiHost || st.siteUrl || '') + (rec && rec.at ? (' · ' + fmtTime(rec.at)) : '');
      var right;
      if (latBatch.running && (!rec || rec.at < (latBatch.startedAt || 0))) {
        right = '<span class="ck-st warn"><i class="mini-spin"></i>测速中…</span>';
      } else if (!rec || !rec.at) {
        right = '<span class="ck-st">未测速</span>';
      } else if (rec.ok && rec.ms > 0) {
        var cls = rec.ms <= 800 ? 'ok' : (rec.ms <= 1800 ? '' : 'warn');
        right = '<span class="ck-st mono ' + cls + '">' + esc(fmtLatencyMs(rec.ms)) + '</span>';
      } else {
        right = '<span class="ck-st err">超时 / 不可达</span>';
      }
      return '<div class="ck-row">' +
        '<div class="ck-main">' +
          '<div class="ck-name">' + esc(st.name) + (isFast ? '<span class="lat-fast-tag">最快</span>' : '') + '</div>' +
          '<div class="m-status ck-sub-line">' + esc(subTxt) + '</div>' +
        '</div>' +
        '<div class="ck-right">' + right + '</div>' +
      '</div>';
    }).join('');
  }
  var run = !!latBatch.running;
  var totalN = run ? (latBatch.total || stations.length) : stations.length;
  var doneN = run ? latBatch.done : lm.testedCnt;
  var ratio = totalN ? Math.min(1, doneN / totalN) : 0;
  var sub = document.getElementById('latSub');
  if (sub) {
    sub.textContent = run
      ? ('测速中 ' + doneN + ' / ' + totalN)
      : (lm.latCnt ? ('均值 ' + fmtLatencyMs(lm.avgMs) + ' · 可达 ' + lm.latCnt + '/' + stations.length + (lm.badCnt ? (' · 超时 ' + lm.badCnt) : '')) : '点下方「重新测速」测全节点延迟');
  }
  var pp = document.getElementById('latProgPct');
  var pl = document.getElementById('latProgLabel');
  var pf = document.getElementById('latProgFill');
  if (pp) pp.textContent = Math.round(ratio * 100) + '%';
  if (pl) pl.textContent = run ? (latBatch.curLabel || ('正在测速 ' + doneN + '/' + totalN)) : (lm.testedCnt ? ('已测 ' + lm.testedCnt + ' / ' + stations.length + ' 节点') : '尚未测速');
  if (pf) {
    pf.style.transform = 'scaleX(' + (run ? Math.max(0.08, ratio) : ratio) + ')';
    pf.classList.toggle('active', run);
    pf.classList.toggle('done', !run && lm.latCnt > 0 && lm.badCnt === 0);
  }
  var stopB = document.getElementById('latStopBtn');
  var reB = document.getElementById('latReBtn');
  if (stopB) stopB.style.display = run ? '' : 'none';
  if (reB) reB.style.display = run ? 'none' : '';
}
function openLatOverlay() {
  layerPush('lat');
  renderLatList();
  var ov = document.getElementById('latOverlay');
  ov.classList.add('open');
  staggerModalRows(ov, '.ck-row');
}
function closeLatOverlay() {
  document.getElementById('latOverlay').classList.remove('open');
  layerPop('lat');
}
function reRunLatFromOverlay() {
  if (latBatch.running) return;
  runLatencyBgTest();
}
function openCkResultView() {
  if (!ckBatch.running && (!ckBatch.per || !Object.keys(ckBatch.per).length)) {
    var rows = buildBatchAcctRows().filter(function (r) { return !r.head && !isCheckinDisabled(r.st, r.acct); });
    rows.forEach(function (r) {
      var done = acctCheckinToday(r.st, r.acct);
      var elig = acctCheckinEligible(r.st, r.acct);
      var act = done ? null : (r.acct.state === 'needlogin' ? 'login' : 'openpage');
      ckBatch.per[r.key] = {
        phase: 'done',
        kind: done ? 'done' : (elig ? 'manual' : 'skip'),
        text: done ? '今日已签到' : (elig ? '今日待签到' : '暂未接入签到'),
        action: done ? null : act
      };
    });
  }
  openCkOverlay();
}
function reRunCheckinFromOverlay() {
  closeCkOverlay();
  openCkModeSheet(true);
}
function formatConnModelSuffix(model, respModel) { if (!model) return ''; return ' · ' + model + (respModel && respModel !== model ? ('→' + respModel) : ''); }
function formatConnRowText(rec) {
  if (!rec) return '尚未检测'; if (rec.stopped) return '已停止'; if (rec.noKey) return '未检测到密钥'; if (rec.skipped) return rec.text || '模型自测'; if (rec.staleModel) return rec.text || '目标未测';
  var mdl = rec.hideModelSuffix ? '' : formatConnModelSuffix(rec.model, rec.respModel);
  if (rec.ok) { var _u = rec.countUnit === 'model' ? '模型' : 'key'; var prefix = (rec.totalKeys > 1 && rec.okCount != null && rec.okCount < rec.totalKeys) ? (rec.okCount + '/' + rec.totalKeys + _u) : '连通'; return prefix + (rec.ms ? (' · ' + (rec.ms / 1000).toFixed(1) + 's') : '') + mdl; }
  var baseText = rec.existent ? (rec.text || ('已验存在 · 探针未通' + (rec.reason ? ('（' + rec.reason + '）') : ''))) : (rec.text || ('不通 · ' + (rec.reason || rec.cat || '接口异常')));
  return (mdl && rec.model && baseText.indexOf(rec.model) < 0) ? (baseText + mdl) : baseText;
}
function buildPersistedConnEntries() {
  var entries = [];
  stations.forEach(function (s2) {
    var accts = ensureAccounts(s2), isMultiA = accts.length > 1;
    if (isMultiA) entries.push({ label: s2.name + ' · ' + accts.length + ' 账号', phase: 'head', st: s2 });
    accts.forEach(function (a) {
      var cs = connSummaryFor(s2, a), aLbl = isMultiA ? (a.label || '主号') : s2.name;
      if (typeof isAcctBanned === 'function' && isAcctBanned(s2, a)) {
        entries.push({ label: aLbl, phase: 'done', ok: false, skipped: true, disabledSkip: true, text: '该账号已封禁 · 跳过', st: s2, acct: a, sub: isMultiA });
      } else if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(s2, a)) {
        entries.push({ label: aLbl, phase: 'done', ok: false, skipped: true, disabledSkip: true, text: '该账号已停用 · 跳过', st: s2, acct: a, sub: isMultiA });
      } else if (!cs) entries.push({ label: aLbl, phase: '', ok: false, untested: true, text: '尚未检测', st: s2, acct: a, sub: isMultiA });
      else if (cs.staleModel) entries.push({ label: aLbl, phase: '', ok: false, untested: true, staleModel: true, text: cs.text || '目标未测', model: cs.model || null, respModel: cs.respModel || null, st: s2, acct: a, sub: isMultiA });
      else if (cs.noKey) entries.push({ label: aLbl, phase: 'done', ok: false, noKey: true, text: '未检测到密钥', st: s2, acct: a, sub: isMultiA });
      else if (cs.skipped) entries.push({ label: aLbl, phase: 'done', ok: false, skipped: true, text: formatConnRowText(cs), model: cs.model || null, st: s2, acct: a, sub: isMultiA });
      else if (cs.ok) entries.push({ label: aLbl, phase: 'done', ok: true, text: formatConnRowText(cs), ms: cs.ms || 0, model: cs.model || null, respModel: cs.respModel || null, stream: !!cs.stream, ua: cs.ua || null, tier: cs.tier, web: !!cs.web, st: s2, acct: a, sub: isMultiA });
      else entries.push({ label: aLbl, phase: 'done', ok: false, existent: !!cs.existent, text: formatConnRowText(cs), model: cs.model || null, respModel: cs.respModel || null, ua: cs.ua || null, tier: cs.tier, web: !!cs.web, st: s2, acct: a, sub: isMultiA });
    });
  });
  return entries;
}
function openConnResultView() { if (!connBatch.running && (!connBatch.entries || !connBatch.entries.length)) { connBatch.entries = buildPersistedConnEntries(); connBatch.total = connBatch.entries.filter(function (e) { return e.phase !== 'head'; }).length; } openConnOverlay(); }
function reRunConnFromOverlay() { closeConnOverlay(); testConnectivity(); }
function reRunAllModelsFromOverlay() { var scopeId = (connBatch && connBatch.mode === 'allModels' && connBatch.scopeStationId) ? connBatch.scopeStationId : null; closeConnOverlay(); testAllModelsConnectivity(scopeId); }
function openModelsBatchView() {
  if (!modelsBatch.running) {
    stations.forEach(function (st) {
      if (!modelsBatch.per[st.id]) {
        if (st.models && st.models.length) {
          modelsBatch.per[st.id] = { phase: 'done', ok: true, count: st.models.length, text: st.models.length + ' 个（已缓存）' };
        } else {
          modelsBatch.per[st.id] = { phase: 'done', ok: false, count: 0, text: '暂未拉取' };
        }
      }
    });
  }
  openModelsBatchOverlay();
}
function reRunModelsFromOverlay() {
  closeModelsBatchOverlay();
  fetchAllModels();
}
function openKeysResultView() {
  if (!keyBatch.running && (!keyBatch.per || !Object.keys(keyBatch.per).length)) {
    var rows = buildBatchAcctRows().filter(function (r) { return !r.head; });
    rows.forEach(function (r) {
      var cred = getCredFor(r.st, r.acct) || {};
      var ks = keysOf(cred);
      var stTxt = ks.length ? (ks.length + ' 把 · ' + keyStateText(cred).replace(/^已设置 · /, '')) : '未设置密钥';
      keyBatch.per[r.key] = { phase: 'done', ok: ks.length > 0 && keyMetaOf(cred).some(function (m) { return m && m.state === 'ok'; }), text: stTxt };
    });
  }
  openKeysOverlay();
}
function reRunKeysFromOverlay() {
  closeKeysOverlay();
  fetchAllKeys();
}
var ckLedgerBranch = 'today';
var ckLedgerExpandedKey = null;
function setCkLedgerBranch(b) {
  if (b !== 'today' && b !== 'month' && b !== 'total') return;
  ckLedgerBranch = b;
  ckLedgerExpandedKey = null;
  doHaptic('tick');
  renderCkLedger({ animateList: true });
}
function toggleCkLedgerAcct(idx) {
  var listEl = document.getElementById('ckLedgerList');
  if (!listEl) return;
  var wraps = listEl.querySelectorAll('.ledger-acct-wrap');
  var w = wraps[idx];
  if (!w) return;
  var key = w.getAttribute('data-ak') || '';
  var next = (ckLedgerExpandedKey === key) ? null : key;
  ckLedgerExpandedKey = next;
  doHaptic('tick');
  Array.prototype.forEach.call(wraps, function (w2) {
    var shouldOpen = (w2.getAttribute('data-ak') || '') === next;
    if (w2.classList.contains('open') === shouldOpen) return;
    if (window.MirrorSpringFold && typeof MirrorSpringFold.toggleCard === 'function') {
      MirrorSpringFold.toggleCard(w2, shouldOpen, { openClass: 'open', drawerSel: ':scope > .msf-drawer', innerSel: ':scope > .msf-drawer-inner', chevSel: '.ledger-chev svg', headSel: '.ledger-acct-row' });
    } else {
      w2.classList.toggle('open', shouldOpen);
    }
  });
}
function fmtLedgerGroupTotal(g) {
  var st = g.stId ? byId(g.stId) : null;
  if (g.sameCurrency && g.origSum > 0) {
    if (g.currency === 'CNY') return '+¥' + fmtNum(g.origSum, 2, '', '');
    if (g.currency === 'USD') return '+$' + fmtNum(g.origSum, 2, '', '');
    if (g.currency === 'PTS') return '+' + Math.round(g.origSum) + ' 积分';
    if (g.currency === 'TOK') return '+' + Math.round(g.origSum) + ' tokens';
    if (st) return fmtMoneyDelta(st, g.origSum);
  }
  var pfx = null, numSum = 0, okParse = true;
  for (var i = 0; i < g.items.length; i++) {
    var dt = String((g.items[i] && g.items[i].dispText) || '').trim();
    var m = dt.match(/^(\+[^0-9.\-]*?)([0-9][0-9,]*(?:\.[0-9]+)?)(.*)$/);
    if (!m) { okParse = false; break; }
    var tag = m[1] + '|' + m[3];
    if (pfx === null) pfx = { tag: tag, pre: m[1], suf: m[3] };
    else if (pfx.tag !== tag) { okParse = false; break; }
    numSum += parseFloat(m[2].replace(/,/g, '')) || 0;
  }
  if (okParse && pfx) {
    if (pfx.suf && (pfx.suf.indexOf('tokens') >= 0 || pfx.suf.indexOf('积分') >= 0)) return pfx.pre + Math.round(numSum) + pfx.suf;
    return pfx.pre + fmtNum(numSum, 2, '', '') + pfx.suf;
  }
  if (st) {
    var isStCny = !!(st.voCurrency && String(st.voCurrency).toUpperCase() === 'CNY');
    return fmtMoneyDelta(st, isStCny ? (g.origSum || 0) : g.usdSum);
  }
  return fmtUsdCompact(g.usdSum);
}
function liveLedgerAcctName(it) {
  var st = it && it.stId ? byId(it.stId) : null;
  if (st) {
    var ak = it.acctKey || '';
    var accts = ensureAccounts(st);
    for (var i = 0; i < accts.length; i++) {
      if (acctKeyOf(st, accts[i]) === ak) return acctDisplayName(st, accts[i]);
    }
    if (accts.length === 1) return st.name;
  }
  return (it && it.stName) || '站点';
}
function renderCkLedger(opts) {
  opts = opts || {};
  var sumEl = document.getElementById('ckLedgerSummary');
  var listEl = document.getElementById('ckLedgerList');
  var subEl = document.getElementById('ckLedgerSub');
  var footEl = document.getElementById('ckLedgerFoot');
  var inc = aggregateCkIncome();
  var today = todayStr();
  var month = today.slice(0, 7);
  if (sumEl) {
    sumEl.innerHTML =
      '<button type="button" class="ledger-box is-today' + (ckLedgerBranch === 'today' ? ' on' : '') + '" onclick="setCkLedgerBranch(\'today\')" aria-pressed="' + (ckLedgerBranch === 'today' ? 'true' : 'false') + '">' +
        '<span class="lk"><span>今日收益</span><span class="lcnt">' + inc.todayAllCnt + '笔</span></span>' +
        '<span class="lv ok">' + fmtUsdCompact(inc.todayUsd) + '</span>' +
      '</button>' +
      '<button type="button" class="ledger-box' + (ckLedgerBranch === 'month' ? ' on' : '') + '" onclick="setCkLedgerBranch(\'month\')" aria-pressed="' + (ckLedgerBranch === 'month' ? 'true' : 'false') + '">' +
        '<span class="lk"><span>本月收益</span><span class="lcnt">' + inc.monthAllCnt + '笔</span></span>' +
        '<span class="lv blue">' + fmtUsdCompact(inc.monthUsd) + '</span>' +
      '</button>' +
      '<button type="button" class="ledger-box' + (ckLedgerBranch === 'total' ? ' on' : '') + '" onclick="setCkLedgerBranch(\'total\')" aria-pressed="' + (ckLedgerBranch === 'total' ? 'true' : 'false') + '">' +
        '<span class="lk"><span>累计收益</span><span class="lcnt">' + inc.totalAllCnt + '笔</span></span>' +
        '<span class="lv">' + fmtUsdCompact(inc.totalUsd) + '</span>' +
      '</button>';
  }
  var filtered = [];
  for (var i = 0; i < ckLedger.length; i++) {
    var it = ckLedger[i];
    if (!it || (!(Number(it.usd) > 0) && !(Number(it.origAmt) > 0))) continue;
    if (ckLedgerBranch === 'today' && it.day !== today) continue;
    if (ckLedgerBranch === 'month' && it.month !== month) continue;
    filtered.push(it);
  }
  var groupMap = {};
  var groups = [];
  for (var j = filtered.length - 1; j >= 0; j--) {
    var rec = filtered[j];
    var gk = rec.acctKey || rec.stName || rec.stId || ('u' + j);
    var recCur = rec.currency || (rec.points ? 'PTS' : (rec.tokens ? 'TOK' : ((String(rec.dispText || '').indexOf('¥') >= 0) ? 'CNY' : 'USD')));
    var recOrig = (typeof rec.origAmt === 'number' && isFinite(rec.origAmt)) ? rec.origAmt : (Number(rec.usd) || 0);
    var g = groupMap[gk];
    if (!g) {
      g = {
        key: gk,
        stId: rec.stId || '',
        name: liveLedgerAcctName(rec),
        usdSum: 0,
        origSum: 0,
        currency: recCur,
        sameCurrency: true,
        count: 0,
        lastDay: rec.day || '',
        lastAt: rec.at || 0,
        items: []
      };
      groupMap[gk] = g;
      groups.push(g);
    }
    g.usdSum += Number(rec.usd) || 0;
    if (g.currency !== recCur) g.sameCurrency = false;
    g.origSum += recOrig;
    g.count++;
    if ((rec.at || 0) > g.lastAt) {
      g.lastAt = rec.at || 0;
      g.lastDay = rec.day || g.lastDay;
    }
    g.items.push(rec);
  }
  groups.sort(function (a, b) {
    if (Math.abs(b.usdSum - a.usdSum) > 1e-6) return b.usdSum - a.usdSum;
    if (Math.abs(b.origSum - a.origSum) > 1e-6) return b.origSum - a.origSum;
    return (b.lastAt || 0) - (a.lastAt || 0);
  });
  var bTitle = ckLedgerBranch === 'today' ? '今日收益' : (ckLedgerBranch === 'month' ? '本月收益' : '累计收益');
  if (subEl) {
    subEl.textContent = filtered.length
      ? (bTitle + ' · ' + groups.length + ' 个账号总和 · 共 ' + filtered.length + ' 笔')
      : ((inc.totalAllCnt > 0) ? (bTitle + ' · 暂无记录') : '签到领额自动记账');
  }
  if (typeof renderCkLedgerTrendChart === 'function') renderCkLedgerTrendChart(!!opts.animateChart);
  if (footEl) footEl.classList.toggle('show', ckLedger.length > 0 || inc.totalAllCnt > 0);
  if (!listEl) return;
  if (!ckLedger.length) {
    listEl.innerHTML = '<div class="mo-empty">暂无收益记录<br>签到领到额度后会自动记入账本</div>';
    return;
  }
  if (!groups.length) {
    listEl.innerHTML = '<div class="mo-empty">' + esc(bTitle) + '暂无记录<br>可点上方切换查看本月或累计各账号总和</div>';
    return;
  }
  listEl.innerHTML = groups.map(function (g, idx) {
    var exp = ckLedgerExpandedKey === g.key;
    var amtStr = fmtLedgerGroupTotal(g);
    var latestStr = (g.lastDay || '') + (g.lastAt ? (' ' + fmtTime(g.lastAt)) : '');
    var metaStr = (g.count > 1 ? (g.count + ' 笔合计 · 最近 ' + latestStr) : ('1 笔 · ' + latestStr));
    var subHtml = '<div class="msf-drawer"><div class="msf-drawer-inner"><div class="ledger-sub-list">' +
      g.items.map(function (subIt) {
        var tStr = (subIt.day || '') + (subIt.at ? (' ' + fmtTime(subIt.at)) : '');
        var sAmt = subIt.dispText || fmtUsdCompact(subIt.usd);
        return '<div class="ledger-sub-item"><span>' + esc(tStr) + '</span><span class="ls-amt">' + esc(sAmt) + '</span></div>';
      }).join('') +
    '</div></div></div>';
    return '<div class="ledger-acct-wrap' + (exp ? ' open' : '') + '" data-ak="' + esc(g.key) + '">' +
      '<button type="button" class="ledger-acct-row" aria-expanded="' + (exp ? 'true' : 'false') + '" onclick="toggleCkLedgerAcct(' + idx + ')">' +
        '<div class="ck-main">' +
          '<div class="ck-name">' + esc(g.name) + '</div>' +
          '<div class="m-status ck-sub-line">' + esc(metaStr) + '</div>' +
        '</div>' +
        '<div class="ck-right">' +
          '<span class="ck-st ok mono">' + esc(amtStr) + '</span>' +
          '<span class="ledger-chev" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 6 15 12 9 18"/></svg></span>' +
        '</div>' +
      '</button>' +
      subHtml +
    '</div>';
  }).join('');
  if (opts.animateList && listEl) staggerModalRows(listEl, '.ledger-acct-wrap');
}
function openCkLedger(branch) {
  if (branch === 'today' || branch === 'month' || branch === 'total') {
    ckLedgerBranch = branch;
  } else {
    var inc0 = aggregateCkIncome();
    ckLedgerBranch = inc0.todayCnt > 0 ? 'today' : (inc0.monthCnt > 0 ? 'month' : 'total');
  }
  ckLedgerExpandedKey = null;
  _ckLedgerChartActiveIdx = -1;
  layerPush('ckLedger');
  renderCkLedger({ animateChart: true, animateList: true });
  var ov = document.getElementById('ckLedgerOverlay');
  ov.classList.add('open');
}
function closeCkLedger() {
  document.getElementById('ckLedgerOverlay').classList.remove('open');
  layerPop('ckLedger');
}
function clearCkLedger() {
  var emptyAgg = ckLedgerNormalizeSeen({ days: {}, seen: {} });
  if (window.MirrorDb && typeof window.MirrorDb.isReady === 'function' && window.MirrorDb.isReady()
      && typeof window.MirrorDb.clearLedgerNow === 'function') {
    var clearedDb = window.MirrorDb.clearLedgerNow(emptyAgg);
    if (!clearedDb) {
      tipMsg('清空签到收益账本失败（数据库写入未确认），请重试', 3200, 'err');
      return false;
    }
  }
  ckLedger = [];
  ckLedgerAgg = emptyAgg;
  _ckLedIdx = null; _ckLedIdxSig = '';
  saveCkLedgerAgg();
  try { localStorage.removeItem(CK_LEDGER_LS); } catch (eClrL) { typeof diagSwallow === 'function' && diagSwallow('02:clearCkLedger', eClrL); }
  renderCkLedger();
  syncToolsLeftCardInPlace(false);
  tipMsg('已清空签到收益账本');
  return true;
}

var toolsFoldState = { auto: false, look: false, adv: false };
function toggleToolsFold(k) {
  toolsFoldState[k] = !toolsFoldState[k];
  var body = document.getElementById(k === 'auto' ? 'toolsAutoBody' : (k === 'look' ? 'toolsLookBody' : 'toolsAdvBody'));
  var btn = document.getElementById(k === 'auto' ? 'toolsAutoFoldBtn' : (k === 'look' ? 'toolsLookFoldBtn' : 'toolsAdvFoldBtn'));
  var item = btn && btn.closest ? btn.closest('.jz-group-item') : null;
  if (item) item.classList.toggle('open', !!toolsFoldState[k]);
  if (body) body.classList.toggle('closed', !toolsFoldState[k]);
  if (window.MirrorSpringFold) MirrorSpringFold.play(item, body, toolsFoldState[k]);
  if (toolsFoldState[k] && typeof syncAllToolThumbs==='function') requestAnimationFrame(function(){syncAllToolThumbs(false)});
  if (btn) { btn.setAttribute('aria-expanded', toolsFoldState[k] ? 'true' : 'false');
    var tx = btn.querySelector('.tools-fold-act'); if (tx) tx.textContent = toolsFoldState[k] ? '收起' : '展开'; }
}
/* 磁贴/hero 无小箭头（照参考 HTML）：短按主操作，长按 520ms 进原二级菜单（结果清单），功能不取消 */
var _toolTilePressTimer = null, _toolTilePressFired = false, _toolTilePressX = 0, _toolTilePressY = 0;
function toolTilePressStart(ev, fnName) {
  if (ev && ev.target && ev.target.closest && ev.target.closest('button')) return;
  _toolTilePressFired = false;
  _toolTilePressX = ev ? ev.clientX : 0; _toolTilePressY = ev ? ev.clientY : 0;
  clearTimeout(_toolTilePressTimer);
  _toolTilePressTimer = setTimeout(function () {
    _toolTilePressFired = true;
    try { if (navigator && navigator.vibrate) navigator.vibrate(10); } catch (eV) { typeof diagSwallow === 'function' && diagSwallow('02:tilepress', eV); }
    if (typeof window[fnName] === 'function') window[fnName]();
    /* Q P0-F：fired 不按时间自动清零——按住多久松手都只进二级菜单，
       由 toolTileTap 消费清零；旧 900ms 清零会让长按松手误触主操作 */
  }, 520);
}
function toolTilePressMove(ev) {
  if (!_toolTilePressTimer || !ev) return;
  if (Math.abs(ev.clientX - _toolTilePressX) > 10 || Math.abs(ev.clientY - _toolTilePressY) > 10) toolTilePressCancel();
}
function toolTilePressCancel() { clearTimeout(_toolTilePressTimer); _toolTilePressTimer = null; }
/* 指针离开/取消后不会再有 click 消费 fired，延时清零防下一次短按被吞 */
function toolTilePressAbort() {
  toolTilePressCancel();
  setTimeout(function () { _toolTilePressFired = false; }, 400);
}
/* 键盘等价：Enter/空格=短按主操作，Shift+Enter/菜单键=长按二级菜单 */
function toolTileKey(ev, kind, fnName) {
  if (!ev) return;
  if (ev.key === 'ContextMenu' || (ev.shiftKey && ev.key === 'F10') || (ev.shiftKey && ev.key === 'Enter')) {
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof window[fnName] === 'function') window[fnName]();
  } else if (ev.key === 'Enter' || ev.key === ' ') {
    ev.preventDefault();
    ev.stopPropagation();
    toolTileTap(ev, kind);
  }
}
function toolTileTap(ev, kind) {
  toolTilePressCancel();
  if (_toolTilePressFired) { _toolTilePressFired = false; if (ev) { ev.preventDefault(); ev.stopPropagation(); } return; }
  if (kind === 'ck') openCkModeSheet();
  else if (kind === 'conn') { if (connBatch.running) openConnOverlay(); else testConnectivity(); }
  else if (kind === 'models') { if (typeof modelsBatch !== 'undefined' && modelsBatch.running) openModelsBatchOverlay(); else fetchAllModels(); }
  else if (kind === 'keys') { if (keyBatch.running) openKeysOverlay(); else fetchAllKeys(); }
}
/* ================= 工具 Tab（与站点页完全统一的苹果文档格式 + 规格带） ================= */
  var CUBE_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>';
  var SPARK_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/></svg>';
  var DB_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/></svg>';
function buildTools() {
  var started = typeof window !== "undefined" && window.mirrorPerf ? mirrorPerf.begin() : null;
  var previous = overviewAccountPass;
  overviewAccountPass = new WeakMap();
  try {
    ensureCredCacheWarm();
    return buildToolsHtml();
  } finally { overviewAccountPass = previous; if (started !== null) mirrorPerf.end('tools',started); }
}
function buildToolsHtml() {
  var agg = aggregateCheckinMetrics();
  var todoN = agg.todo;
  var testedN = 0, okConnN = 0, badConnN = 0, pwN = 0, customCkN = 0, mdlStN = 0, mdlTotalN = 0;
  stations.forEach(function (st) {
    if (!isCheckinDisabled(st) && (st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st) || normalizeCkAnchor(st.ckBtnAnchor) || (st.ckApi && st.ckApi.url) || st.reloginCk || st.visitCk)) customCkN++;
    var _effMdl = (typeof stationModelsOf === 'function') ? stationModelsOf(st) : (st.models || []); if (_effMdl.length) { mdlStN++; mdlTotalN += _effMdl.length; }
    ensureAccounts(st).forEach(function (a) {
      if (a.hasPw) pwN++;
      var cs = connSummaryFor(st, a);
      if (cs && !cs.staleModel && !cs.noKey && !cs.skipped) { testedN++; if (cs.ok) okConnN++; else badConnN++; }
    });
  });
  var connDesc = testedN
    ? (okConnN + ' 正常' + (badConnN ? (' · ' + badConnN + ' 异常') : ''))
    : '检测各站接口可用性';
  var relogDesc = !autoReloginCfg.enabled
    ? '已关闭'
    : (autoReloginCfg.lastText || (pwN ? ('已存密码 ' + pwN + ' 组') : '掉线自动恢复'));
  var autoCkDesc = !autoCkCfg.enabled
    ? '已关闭'
    : (autoCkCfg.mode === 'schedule' ? ('每日 ' + autoCkCfg.time + ' 自动签到') : '每日首开自动签到');
  var autoCkSubHtml = '<div class="acc-wrap' + (autoCkCfg.enabled ? ' open' : '') + '" id="autoCkAcc"><div class="acc-inner"><div class="auto-sub">' +
        '<div class="auto-mode-bar" id="autoCkModeBar">' +
          '<div class="pill-seg-thumb"></div>' +
          '<button type="button" class="auto-mode-btn' + (autoCkCfg.mode === 'open' ? ' on' : '') + '" data-val="open" onclick="setAutoCkMode(\'open\')">每日登录时</button>' +
          '<button type="button" class="auto-mode-btn' + (autoCkCfg.mode === 'schedule' ? ' on' : '') + '" data-val="schedule" onclick="setAutoCkMode(\'schedule\')">每日定时</button>' +
        '</div>' +
        '<div class="acc-wrap' + (autoCkCfg.enabled && autoCkCfg.mode === 'schedule' ? ' open' : '') + '" id="autoCkTimeAcc"><div class="acc-inner">' +
          '<div class="auto-time-row"><span>签到时间</span><input type="time" class="auto-time-input" value="' + esc(autoCkCfg.time) + '" onchange="setAutoCkTime(this.value)"></div>' +
        '</div></div>' +
      '</div></div></div>';
  var trig = aggregateCheckinTriggerMetrics();
  var statRun = !!ckStatBatch.running;
  var statRatio = statRun
    ? (ckStatBatch.total ? Math.max(0.08, Math.min(1, ckStatBatch.done / ckStatBatch.total)) : 0.08)
    : (trig.total === 0 ? 0 : (trig.tested ? Math.min(1, trig.ok / trig.total) : 0));
  var statValHtml = statRun
    ? ('<div class="doc-meta-v-row"><div class="doc-meta-v blue">' + Math.round(statRatio * 100) + '%</div><span class="meta-den">' + ckStatBatch.done + '/' + ckStatBatch.total + '</span></div>')
    : (trig.total === 0
      ? ('<div class="doc-meta-v-row"><div class="doc-meta-v muted sm">无可签</div><span class="meta-den">0 可签</span></div>')
      : (trig.tested
        ? ('<div class="doc-meta-v-row"><div class="doc-meta-v ' + (trig.bad ? 'warn' : 'ok') + '" data-count="' + trig.ok + '">' + trig.ok + '</div><span class="meta-den">/ ' + trig.total + ' 可签</span></div>')
        : ('<div class="doc-meta-v-row"><div class="doc-meta-v muted sm">待检测</div><span class="meta-den">' + trig.total + ' 项</span></div>')));
  var statInfoHtml = statRun
    ? ('<span class="meta-chip">' + esc(ckStatBatch.curLabel || '检测能否签到…') + '</span>')
    : (trig.total === 0
      ? ('<span class="meta-chip">点右下角可重开</span>')
      : (trig.tested
        ? ('<span class="meta-chip"><i class="meta-dot ' + (trig.bad || trig.unverified ? 'warn' : 'ok') + '"></i>' + (trig.bad ? ('异常 ' + trig.bad + ' 项') : (trig.unverified ? ('未实测 ' + trig.unverified + ' 项不计可触发') : '全部可签')) + '</span>' +
           (ckStatBatch.lastAt ? ('<span class="meta-chip">' + fmtTime(ckStatBatch.lastAt) + '</span>') : ''))
        : ('<span class="meta-chip">点卡片检测触发</span>')));
  var statSubHtml = metaSubRowHtml(statInfoHtml, 'openCkHub()', '查看各站签到触发明细');

  var lmCard = computeToolsLeftCardModel();
  var dataAdvSummary = '自定义签到 ' + customCkN + ' 家 · 备份/日志 · WebDAV';
  var hasNewUpd = !!(appUpdateState.hasNew && appUpdateState.latestTag);
  return '<div class="tools-head-row">' +
      '<h1 class="ov-title">运维工具</h1>' +
      '<button type="button" class="tools-ver-pill' + (hasNewUpd ? ' has-new' : '') + '" id="toolsVerPill" onclick="onToolsVerPillTap()" aria-label="检查更新">' +
        (hasNewUpd ? ('新版 ' + esc(appUpdateState.latestTag)) : APP_VERSION) + '</button>' +
    '</div>' +
    '<div class="doc-meta-strip tools-meta-strip slim jz-kpi-card" id="toolsMetaStrip">' +
      '<div class="jz-mesh-layer" aria-hidden="true"><div class="jz-mesh-blob b1"></div><div class="jz-mesh-blob b2"></div></div>' +
      '<div class="doc-meta-cell clickable' + (lmCard.running ? ' lat-running' : '') + '" id="toolsLeftCard" onclick="onToolsLeftCardTap()" role="button" tabindex="0" aria-label="' + esc(lmCard.aria) + '">' +
        '<div class="meta-k-row">' +
          '<div class="doc-meta-k" id="toolsLeftTitle">' + esc(lmCard.title) + lmCard.dotsHtml + '</div>' +
          '<button type="button" class="ckstat-trigger" id="toolsLeftSwitchBtn" onclick="event.stopPropagation();cycleToolsLeftCard()" aria-label="切换卡片">' +
            SWITCH_SVG + '<span>切换</span></button>' +
        '</div>' +
        '<div id="toolsLeftValWrap">' + lmCard.valHtml + '</div>' +
        '<div class="ckstat-bar' + (lmCard.running ? ' lat-testing' : '') + '" id="toolsLeftBar"><i id="toolsLeftFill" class="' + lmCard.barCls + '" style="transform:scaleX(' + lmCard.ratio.toFixed(3) + ')"></i></div>' +
        '<div class="meta-sub" id="toolsLeftSub">' + lmCard.subHtml + '</div>' +
      '</div>' +
      (trig.total === 0
        ? (function () {
            var ovT = aggregateOverviewLive();
            var kindN = (ovT.buckets ? ovT.buckets.length : 0) + (ovT.subStations.length ? 1 : 0) + (ovT.directStations.length ? 1 : 0);
            var assetSub = metaSubRowHtml('<span class="meta-chip">点击查看各币种与预警</span>', 'openAssetBreakdownSheet()', '查看全站资产构成');
            return '<div class="doc-meta-cell clickable" id="ckStatCell" onclick="openAssetBreakdownSheet()" role="button" tabindex="0" aria-label="查看全站多资产构成">' +
              '<div class="meta-k-row">' +
                '<div class="doc-meta-k">资产分布</div>' +
                '<button type="button" class="ckstat-trigger" id="ckStatBtn" onclick="event.stopPropagation();openAssetBreakdownSheet()"><span>明细</span></button>' +
              '</div>' +
              '<div id="ckStatValWrap"><div class="doc-meta-v-row"><div class="doc-meta-v blue">' + Math.max(1, kindN) + '</div><span class="meta-den">类资产 · 免签</span></div></div>' +
              '<div class="ckstat-bar" id="ckStatBar"><i id="ckStatFill" class="done" style="transform:scaleX(1.000)"></i></div>' +
              '<div class="meta-sub" id="ckStatSubRow">' + assetSub + '</div>' +
            '</div>';
          })()
        : ('<div class="doc-meta-cell clickable" id="ckStatCell" onclick="checkAllCheckinStatus()" role="button" tabindex="0" aria-label="检测各站签到状态 · 点右下角看明细">' +
            '<div class="meta-k-row">' +
              '<div class="doc-meta-k">签到状态</div>' +
              '<button type="button" class="ckstat-trigger' + (statRun ? ' spinning' : '') + '" id="ckStatBtn" onclick="event.stopPropagation();checkAllCheckinStatus()">' +
                RF_SVG + '<span id="ckStatBtnTx">' + (statRun ? '停止' : '检测') + '</span></button>' +
            '</div>' +
            '<div id="ckStatValWrap">' + statValHtml + '</div>' +
            '<div class="ckstat-bar" id="ckStatBar"><i id="ckStatFill" class="' + (statRun ? 'active' : (trig.tested && !trig.bad && !trig.unverified && trig.ok > 0 ? 'done' : '')) + '" style="transform:scaleX(' + statRatio.toFixed(3) + ')"></i></div>' +
            '<div class="meta-sub" id="ckStatSubRow">' + statSubHtml + '</div>' +
          '</div>')) +
    '</div>' +
    '<div class="tool-hero-checkin" role="button" tabindex="0" id="checkinAllBtn" onclick="toolTileTap(event,\'ck\')" onkeydown="toolTileKey(event,\'ck\',\'openCkResultView\')" aria-label="一键签到，长按查看签到状态清单" onpointerdown="toolTilePressStart(event,\'openCkResultView\')" onpointermove="toolTilePressMove(event)" onpointerup="toolTilePressCancel()" onpointerleave="toolTilePressAbort()" onpointercancel="toolTilePressAbort()" oncontextmenu="return false">' +
      '<div class="tool-hero-left">' +
        '<span class="tool-ico">' + CK_SVG + '</span>' +
        '<div class="tool-hero-txt">' +
          '<span class="tool-hero-title rf-tx">' + (ckBatch.running ? '正在逐站签到…' : '一键签到') + '</span>' +
          '<span class="tool-hero-sub rf-hint">' + (ckBatch.running ? '点按查看逐站领额进度' : (todoN ? (todoN + ' 项待签到 · 逐站领额') : (trig.total === 0 ? '全站免签（可选）' : '批量逐站签到并领额'))) + '</span>' +
        '</div>' +
      '</div>' +
      '<div class="tool-hero-right">' +
        '<button type="button" class="tool-hero-cta" onpointerdown="event.stopPropagation()" onclick="event.stopPropagation();openCkModeSheet()">' + (ckBatch.running ? '查看进度' : '立即签到') + '</button>' +
      '</div>' +
    '</div>' +
    (function () {
      var _tiles = {
        spFetch: '<div class="tool-tile tile-sm" role="button" tabindex="0" id="spFetchTile" onclick="spFetchCommunityPacksUi()">' +
          '<span class="tool-ico ok">' + CUBE_SVG + '</span>' +
          '<span class="tool-txt"><span class="tool-name rf-tx" id="spFetchTileName">拉取站型包</span>' +
          '<span class="tool-desc rf-hint" id="spFetchTileDesc">热适配 · 仅前台</span></span></div>',
        conn: '<div class="tool-tile tile-sm" role="button" tabindex="0" id="connTestBtn" onclick="toolTileTap(event,\'conn\')" onkeydown="toolTileKey(event,\'conn\',\'openConnResultView\')" aria-label="检测连通，长按查看连通检测结果" onpointerdown="toolTilePressStart(event,\'openConnResultView\')" onpointermove="toolTilePressMove(event)" onpointerup="toolTilePressCancel()" onpointerleave="toolTilePressAbort()" onpointercancel="toolTilePressAbort()" oncontextmenu="return false">' +
          '<span class="tool-ico">' + CN_SVG + '</span>' +
          '<span class="tool-txt"><span class="tool-name rf-tx">' + (connBatch.running ? '检测中…' : '检测连通') + '</span>' +
          '<span class="tool-desc rf-hint">' + esc(connDesc) + '</span></span></div>',
        models: '<div class="tool-tile tile-sm" role="button" tabindex="0" id="fetchModelsBtn" onclick="toolTileTap(event,\'models\')" onkeydown="toolTileKey(event,\'models\',\'openModelsBatchView\')" aria-label="拉取模型，长按查看已拉取模型清单" onpointerdown="toolTilePressStart(event,\'openModelsBatchView\')" onpointermove="toolTilePressMove(event)" onpointerup="toolTilePressCancel()" onpointerleave="toolTilePressAbort()" onpointercancel="toolTilePressAbort()" oncontextmenu="return false">' +
          '<span class="tool-ico">' + MDL_SVG + '</span>' +
          '<span class="tool-txt"><span class="tool-name rf-tx">' + ((typeof modelsBatch !== 'undefined' && modelsBatch.running) ? '拉取中…' : '拉取模型') + '</span>' +
          '<span class="tool-desc rf-hint">' + (mdlStN ? (mdlStN + ' 家 · ' + mdlTotalN + ' 个') : '批量拉取模型') + '</span></span></div>',
        keys: '<div class="tool-tile tile-sm" role="button" tabindex="0" id="fetchKeysBtn" onclick="toolTileTap(event,\'keys\')" onkeydown="toolTileKey(event,\'keys\',\'openKeysResultView\')" aria-label="获取密钥，长按查看密钥状态汇总" onpointerdown="toolTilePressStart(event,\'openKeysResultView\')" onpointermove="toolTilePressMove(event)" onpointerup="toolTilePressCancel()" onpointerleave="toolTilePressAbort()" onpointercancel="toolTilePressAbort()" oncontextmenu="return false">' +
          '<span class="tool-ico warn">' + FK_SVG + '</span>' +
          '<span class="tool-txt"><span class="tool-name rf-tx">' + (keyBatch.running ? '获取中…' : '获取密钥') + '</span>' +
          '<span class="tool-desc rf-hint">读取站内密钥</span></span></div>'
      };
      var _hid = (typeof mirrorUiCustom !== 'undefined' && Array.isArray(mirrorUiCustom.hiddenTools)) ? mirrorUiCustom.hiddenTools : [];
      var _pin = (typeof mirrorUiCustom !== 'undefined' && Array.isArray(mirrorUiCustom.pinnedTools)) ? mirrorUiCustom.pinnedTools : [];
      var _base = ['spFetch', 'conn', 'models', 'keys'];
      var _ord = _pin.filter(function (k) { return _tiles[k]; }).concat(_base.filter(function (k) { return _pin.indexOf(k) < 0; }))
        .filter(function (k) { return _hid.indexOf(k) < 0; });
      if (!_ord.length) return '';
      return '<div class="tool-grid-2x2" data-morph-key="tools:grid">' + _ord.map(function (k) { return _tiles[k]; }).join('') + '</div>';
    })() +

    '<section class="jz-group-card" data-morph-key="tools:group-card">' +
      '<div class="jz-group-item' + (toolsFoldState.auto ? ' open' : '') + '" data-morph-key="tools:auto-item">' +
        '<button type="button" class="jz-group-head" id="toolsAutoFoldBtn" aria-expanded="' + (toolsFoldState.auto ? 'true' : 'false') + '" onclick="toggleToolsFold(\'auto\')">' +
          '<span class="jz-group-head-left"><span class="jz-mini-ico green" aria-hidden="true">' + SPARK_SVG + '</span>' +
          '<span class="jz-group-titles"><span class="jz-group-name">自动化</span>' +
          '<span class="jz-group-desc" id="toolsAutoFoldStatus">重登' + (autoReloginCfg.enabled ? '开' : '关') + ' · 签到' + (autoCkCfg.enabled ? '开' : '关') + ' · 刷新' + (autoRef.enabled ? '开' : '关') + '</span></span></span>' + '<svg class="jz-chev tools-fold-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>' +
        '<div class="jz-group-body tools-fold-body' + (toolsFoldState.auto ? '' : ' closed') + '" id="toolsAutoBody">' +
      '<div id="autoCkRow" class="auto-row"><div class="ar-main">' +
        '<div class="ar-tx">自动签到</div>' +
        '<div class="ar-state" id="autoCkState">' + esc(autoCkDesc) + '</div></div>' +
        '<label class="ar-sw"><input type="checkbox" id="autoCkToggle" aria-label="自动签到开关" onchange="toggleAutoCheckin(this.checked)"' +
        (autoCkCfg.enabled ? ' checked' : '') + '></label></div>' +
      autoCkSubHtml +
      dailyCkRowHtml() +
      '<div id="autoReloginRow" class="auto-row"><div class="ar-main">' +
        '<div class="ar-tx">掉线自动登录</div>' +
        '<div class="ar-state" id="autoReloginState">' + esc(relogDesc) + '</div></div>' +
        '<button type="button" class="auto-mini-btn" id="reloginCheckBtn" onclick="runAutoReloginManual()"' + (reloginManualBusy ? ' disabled' : '') + '>' + (reloginManualBusy ? '检测中…' : '检测') + '</button>' +
        '<label class="ar-sw"><input type="checkbox" id="autoReloginToggle" aria-label="掉线自动登录开关" onchange="toggleAutoRelogin(this.checked)"' +
        (autoReloginCfg.enabled ? ' checked' : '') + '></label></div>' +
      '<div id="autoRefRow" class="auto-row"><div class="ar-main">' +
        '<div class="ar-tx">自动刷新 · 5 分钟</div>' +
        '<div class="ar-state" id="autoRefState">' + autoRefStateText() + '</div></div>' +
        '<label class="ar-sw"><input type="checkbox" id="autoRefToggle" aria-label="自动刷新开关" onchange="toggleAutoRefresh(this.checked)"' +
        (autoRef.enabled ? ' checked' : '') + '></label></div>' +
      '<div class="jz-sub-row" id="bgSyncRow" role="button" tabindex="0" onclick="openBgSyncSheet()" aria-label="后台定时、小组件与提醒配置">' +
        '<span class="jz-sub-info"><span class="jz-sub-name">后台定时、小组件与提醒</span>' +
        '<span class="jz-sub-hint" id="bgSyncRowDesc">关掉 App 也能定时签到、刷小组件与推送提醒</span></span>' +
        '<button type="button" class="jz-mini-pill" onclick="event.stopPropagation();openBgSyncSheet()">配置</button></div>' +
        '</div></div>' +
      '<div class="jz-group-item' + (toolsFoldState.look ? ' open' : '') + '" data-morph-key="tools:look-item">' +
        /* 组头左侧（图标+标题）进外观与安全，右侧箭头折叠：视觉与参考 HTML 一致，功能不藏 */
        '<div class="jz-group-head">' +
          '<button type="button" class="jz-group-head-left jz-head-main" id="toolsPrefTile" onclick="openPrefSheet()" aria-label="外观与安全设置">' +
          '<span class="jz-mini-ico blue" aria-hidden="true">' + BELL_SVG + '</span>' +
          '<span class="jz-group-titles"><span class="jz-group-name">外观与通知</span>' +
          '<span class="jz-group-desc" id="toolsPrefSummary">' + esc(toolsPrefSummaryText()) + '</span></span></button>' +
          '<button type="button" class="jz-chev-btn" id="toolsLookFoldBtn" aria-expanded="' + (toolsFoldState.look ? 'true' : 'false') + '" aria-label="展开或收起外观与通知" onclick="toggleToolsFold(\'look\')">' + '<svg class="jz-chev tools-fold-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>' + '</button></div>' +
        '<div class="jz-group-body tools-fold-body' + (toolsFoldState.look ? '' : ' closed') + '" id="toolsLookBody">' +
                    '<div class="jz-sub-row" id="lookPrefQuickRow" role="button" tabindex="0" onclick="openPrefSheet()" aria-label="主题、色系、字号与应用锁设置">' +
            '<span class="jz-sub-info"><span class="jz-sub-name">主题色、动效、字号与应用锁</span>' +
            '<span class="jz-sub-hint">统一调整日夜间外观、显示比例、首页模块与安全锁</span></span>' +
            '<button type="button" class="jz-mini-pill" onclick="event.stopPropagation();openPrefSheet()">打开</button></div>' +
        '</div></div>' +
      '<div class="jz-group-item' + (toolsFoldState.adv ? ' open' : '') + '" data-morph-key="tools:adv-item">' +
        '<button type="button" class="jz-group-head" id="toolsAdvFoldBtn" aria-expanded="' + (toolsFoldState.adv ? 'true' : 'false') + '" onclick="toggleToolsFold(\'adv\')">' +
          '<span class="jz-group-head-left"><span class="jz-mini-ico indigo" aria-hidden="true">' + DB_SVG + '</span>' +
          '<span class="jz-group-titles"><span class="jz-group-name">数据与高级</span>' +
          '<span class="jz-group-desc" id="toolsAdvFoldStatus">' + esc(dataAdvSummary) + '</span></span></span>' + '<svg class="jz-chev tools-fold-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>' + '</button>' +
        '<div class="jz-group-body tools-fold-body' + (toolsFoldState.adv ? '' : ' closed') + '" id="toolsAdvBody">' +
          '<div class="jz-sub-row" id="customCkRow" role="button" tabindex="0" onclick="openCkHub()" aria-label="自定义签到规则管理">' +
            '<span class="jz-sub-info"><span class="jz-sub-name">自定义签到规则</span>' +
            '<span class="jz-sub-hint" id="toolsCustomCkHint">已配置 ' + customCkN + ' 家站点 · 支持按钮自动发现</span></span>' +
            '<button type="button" class="jz-mini-pill" onclick="event.stopPropagation();openCkHub()">管理</button></div>' +
          '<div class="jz-sub-row" id="backupRow" role="button" tabindex="0" onclick="openDataAdvSheet()" aria-label="加密备份与 WebDAV 同步">' +
            '<span class="jz-sub-info"><span class="jz-sub-name">加密备份与 WebDAV 同步</span>' +
            '<span class="jz-sub-hint">本地 SQLite 原子备份 · 日志导出</span></span>' +
            '<button type="button" class="jz-mini-pill" onclick="event.stopPropagation();openDataAdvSheet()">打开</button></div>' +
        '</div></div>' +
    '</section>';
}

function kvCell(val, dec, prefix, label, en, suffix, emptyText) {
  var inner = val == null
    ? '<div class="v pending">' + esc(emptyText || '待接入') + '</div>'
    : '<div class="v" data-count="' + val + '" data-dec="' + dec + '"' +
      (prefix ? ' data-prefix="' + esc(prefix) + '"' : '') +
      (suffix ? ' data-suffix="' + esc(suffix) + '"' : '') + '>' + esc(fmtNum(val, dec, prefix, suffix || '')) + '</div>';
  return '<div class="kv">' + inner + '<div class="k lab">' + esc(label) + '</div></div>';
}
function sessRow(k, en, vCls, vAttrs, vText) {
  return '<div class="sess-row"><span class="k">' + esc(k) + '</span>' +
    '<span class="v' + (vCls ? ' ' + vCls : '') + '"' + (vAttrs || '') + '>' + vText + '</span></div>';
}

/* 构建单站详情内部 HTML（含页码指示、单站多钥进度条、防遮挡会话量） */
function buildDetailInner(st) {
  ensureCredCacheWarm(st);
  syncActiveToAccount(st);
  var accts = ensureAccounts(st);
  var actA = activeAcctOf(st);
  var isMulti = accts.length > 1;
  var stIdx = stationIndexById(st.id);
  var pagerText = stIdx >= 0 ? ((stIdx + 1) + '/' + stations.length) : '';
  var d = effData(st);
  var acctStripHtml = '';
  if (isMulti) {
    acctStripHtml = '<div class="acct-strip" id="detailAcctStrip">' +
      accts.map(function (a) {
        var acs = connSummaryFor(st, a);
        var dCls = '';
        var aOffD = isAcctUsageDisabled(st, a);
        var acsEff = aOffD ? null : acs;
        var aExpD = resolveAcctLoginView(st, a).expired;
        if (a.state === 'error' || (acsEff && !acsEff.ok && !acsEff.noKey && !acsEff.existent && !acsEff.skipped && !acsEff.staleModel)) dCls = 'err';
        else if (a.state === 'needlogin' || aExpD || (acsEff && !acsEff.ok && !acsEff.skipped && !acsEff.staleModel)) dCls = 'warn';
        else if (a.live || (acs && acs.ok)) dCls = 'live';
        else if (acs && acs.skipped) dCls = 'info';
        var aCkOk = acctCheckinToday(st, a);
        var aCkTag = isCheckinDisabled(st, a) ? '' : (aCkOk ? ' ✓' : ((a.checkin === 'todo' || a.checkin === 'done') ? ' ·待签' : ''));
        return '<button type="button" class="acct-pill' + (a.id === actA.id ? ' on' : '') +
          '" data-aid="' + esc(a.id) + '" onclick="switchStationAccount(\'' + escJs(st.id) + '\',\'' + escJs(a.id) + '\')">' +
          '<i class="ap-dot' + (dCls ? ' ' + dCls : '') + '"></i>' +
          '<span class="ap-tx">' + esc((a.label || '主号') + aCkTag) + '</span></button>';
      }).join('') +
      '<button type="button" class="acct-pill add-pill" aria-label="管理或添加账号" onclick="openAcctSheet(\'' + escJs(st.id) + '\')">' + PLUS_SVG + '</button>' +
    '</div>';
  }
  var tag = tagFor(st);
  var _bmDet = billingModeOf(st);
  var _subDaysDet = _bmDet === 'subscription' ? subscriptionDaysLeft(st) : null;
  var _detCur0 = dispCur(st);
  var _dualPtsDet = (!_detCur0.points && st.live && st.live.points != null && isFinite(Number(st.live.points))) ? Number(st.live.points) : null;
  var _dualPtsStr = _dualPtsDet != null ? fmtNum(_dualPtsDet, Math.abs(_dualPtsDet - Math.round(_dualPtsDet)) < 0.005 ? 0 : 2, '', ' 积分') : '';
  var balHtml;
  if (_dualPtsDet != null && _dualPtsDet > 0 && (d.balance == null || Number(d.balance) <= 0.0001)) {
    var ptsChars = Array.from(_dualPtsStr).reduce(function (n, c) { return n + (c.charCodeAt(0) > 255 ? 1.7 : 1); }, 0);
    balHtml = '<div class="det-dual-bal-wrap"><div class="balance" style="--amount-chars:' + Math.ceil(ptsChars) + '">' + esc(_dualPtsStr) + '</div>' +
      (d.balance != null ? ('<span class="det-dual-sub-pill">额度 ' + esc(fmtMoney(st, d.balance)) + '</span>') : '') + '</div>';
  } else if (d.balance != null) {
    var amountChars = Array.from(fmtMoney(st, d.balance) || '').reduce(function (n, c) {
      return n + (c.charCodeAt(0) > 255 ? 1.7 : 1);
    }, 0);
    balHtml = '<div class="det-dual-bal-wrap"><div class="balance" style="--amount-chars:' + Math.ceil(amountChars) + '"' + balAttrs(st, d.balance) + '>' + fmtMoneyHtml(st, d.balance) + '</div>' +
      (_dualPtsDet != null ? ('<span class="det-dual-pts-pill">+' + esc(_dualPtsStr) + '</span>') : '') + '</div>';
  } else if (_bmDet === 'unmetered') {
    balHtml = '<div class="balance sm">本地直连引擎</div>';
  } else if (_bmDet === 'payg') {
    balHtml = '<div class="balance sm">按量直连模式</div>';
  } else if (_bmDet === 'subscription') {
    balHtml = '<div class="balance sm">' + (_subDaysDet != null ? (_subDaysDet > 0 ? ('套餐剩余 ' + _subDaysDet + ' 天') : '套餐已到期') : '订阅套餐') + '</div>';
  } else {
    balHtml = '<div class="balance">—</div>';
  }
  var propRatio = d.prop != null ? Math.min(1, Math.max(0, d.prop / 100)) : 0;
  var propScale = propRatio > 0 ? Math.max(0.008, propRatio) : 0;
  var isLiveConn = !!st.live;
  var emptyKv = isLiveConn ? '—' : '待接入';
  var propHtml = d.prop != null
    ? '<div class="prop"><div class="prop-top"><span>今日扣费占累计</span><b id="detailPropVal">' + esc(d.propLabel || '') + '</b></div>' +
      '<div class="prop-track"><div class="prop-fill" id="detailPropFill" style="transform:scaleX(' + propScale.toFixed(4) + ')"></div></div></div>'
    : '<div class="prop"><div class="prop-top"><span>今日扣费占累计</span><b id="detailPropVal">' + emptyKv + '</b></div>' +
      '<div class="prop-track"><div class="prop-fill" id="detailPropFill" style="transform:scaleX(0)"></div></div></div>';
  var dcHere = dispCur(st);
  var unitSuf = dcHere.tokens ? ' tokens' : (dcHere.points ? ' 积分' : '');
  function kvDecFor(dv, defDec) {
    if (dcHere.tokens) return 0;
    if (dcHere.points) return (dv != null && Math.abs(dv - Math.round(dv)) < 0.005) ? 0 : 2;
    return defDec;
  }
  var dvToday = dispVal(st, d.today), dvTotal = dispVal(st, d.total), dvAvg = dispVal(st, d.avg);
  var grid = '<div class="grid2 cross-grid">' +
    kvCell(dvToday, kvDecFor(dvToday, 2), dcHere.sym, '今日扣费', 'TODAY', unitSuf, emptyKv) +
    kvCell(dvTotal, kvDecFor(dvTotal, 2), dcHere.sym, '累计扣费', 'TOTAL', unitSuf, emptyKv) +
    kvCell(d.requests, 0, '', d.reqFromDelta ? '扣费次数' : '累计请求', 'REQUESTS', '', emptyKv) +
    kvCell(dvAvg, kvDecFor(dvAvg, d.avgDec), dcHere.sym, '单次均耗', 'AVG', unitSuf, emptyKv) + '</div>';

  var rowsRO = '', rowsCfg = '';
  if (_dualPtsDet != null) {
    rowsRO += sessRow('积分余额', 'POINTS', _dualPtsDet > 0 ? 'ok' : '', '', esc(_dualPtsStr));
  }
  if (st.live && st.live.concurrency != null) {
    rowsRO += sessRow('并发限制', 'LIMIT', '', '',
      st.live.concurrency > 0 ? String(Math.round(st.live.concurrency)) : '并发不限');
  }
  if (st.live && st.live.keyQuota && !d.balFromKey) {
    var kq = st.live.keyQuota;
    rowsRO += sessRow('钥额度', 'KEY QUOTA', '', '',
      kq.unlimited ? '无限额' : (kq.remaining != null ? esc(fmtMoney(st, kq.remaining)) : '—'));
  }
  if (st.extraRows) {
    st.extraRows.forEach(function (r) { rowsRO += sessRow(r.k, r.en, '', '', esc(r.text)); });
  }
  var sessCal = (d.sess && d.sess.caliber) ? d.sess.caliber : '今日';
  var tokLabs = [['i', '输入'], ['o', '输出'], ['a', '总计']];
  var tokBoxes = '', sessAny = false;
  tokLabs.forEach(function (pair) {
    var o = d.sess ? d.sess[pair[0]] : null;
    if (o) {
      sessAny = true;
      tokBoxes += '<div class="tok-box"><span class="tk">' + pair[1] + '</span>' +
        '<span class="tv" data-count="' + o.v + '" data-dec="' + o.dec + '" data-suffix="' + (o.suffix || '') + '">' +
        fmtNum(o.v, o.dec, '', o.suffix || '') + '</span></div>';
    } else {
      tokBoxes += '<div class="tok-box"><span class="tk">' + pair[1] + '</span><span class="tv">—</span></div>';
    }
  });
  var tokSectionHtml = sessAny
    ? ('<div class="sess-row sess-tokens det-s5-tokens"><div class="sess-tokens-head">' +
       '<span class="k">会话量</span>' +
       '<span class="lab">' + esc(sessCal) + '</span></div>' +
       '<div class="tok-trio">' + tokBoxes + '</div></div>')
    : ('<div class="det-s5-tok-empty">' + sessRow('会话量', 'TOKENS', 'pending', '', isLiveConn ? '站点未提供' : '待接入') + '</div>');
  var cred0 = (typeof getCredReadOnly === 'function') ? getCredReadOnly(st) : getCred(st);
  var rawKeys0 = keysOf(cred0);
  var keyValDisplay = rawKeys0.length
    ? (maskKey(rawKeys0[0]) + (rawKeys0.length > 1 ? (' +' + (rawKeys0.length - 1)) : ''))
    : keyStateText(cred0);
  rowsCfg += '<div class="sess-row link-row key-link" onclick="openKeyEdit(\'' + escJs(st.id) + '\')">' +
    '<span class="k">接口密钥</span>' +
    '<span class="v"><span class="v-text det-key-mono">' + esc(keyValDisplay) + '</span><span class="chev">›</span></span></div>';
  if (rawKeys0.length) {
    var _kLinkSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
    var _kBundleSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M9 12h6"/><path d="M9 16h4"/></svg>';
    var _kExportSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>';
    rowsCfg += '<div class="sess-row key-copy-row">' +
      '<button type="button" class="key-copy-btn primary" onclick="copyStationKey(\'' + escJs(st.id) + '\')">' + COPY_SVG + '<span>复制密钥</span></button>' +
      '<button type="button" class="key-copy-btn" onclick="copyStationApiBase(\'' + escJs(st.id) + '\')">' + _kLinkSvg + '<span>复制地址</span></button>' +
      '<button type="button" class="key-copy-btn" onclick="copyStationKeyAndBase(\'' + escJs(st.id) + '\')">' + _kBundleSvg + '<span>密钥+地址</span></button>' +
      '<button type="button" class="key-copy-btn" onclick="openExportCfgOverlay(\'' + escJs(st.id) + '\')">' + _kExportSvg + '<span>导出配置</span></button>' +
    '</div>';
  }
  var connSumM = connSummaryFor(st, actA);
  var effModelsDet = (typeof stationModelsOf === 'function') ? stationModelsOf(st, actA) : (st.models || []);
  if (effModelsDet.length) {
    var _mAk = acctKeyOf(st, actA);
    var _vMapM = (st._modelVerifyMap && st._modelVerifyMap[_mAk]) || null;
    var _mTot = effModelsDet.length, _mOk = 0, _mBad = 0, _mUnt = 0;
    for (var _mi = 0; _mi < _mTot; _mi++) {
      var _vrM = _vMapM ? _vMapM[effModelsDet[_mi]] : null;
      if (_vrM && _vrM.ok === true) _mOk++;
      else if (_vrM && _vrM.ok === false && !_vrM.skipped) _mBad++;
      else _mUnt++;
    }
    /* 未测默认中性：仅全通/探针通给 ok 绿，部分畅通带未测也不绿 */
    var mdlPillCls = 'det-mdl-pill';
    var mdlPillTxt = _mTot + ' 个模型 · 未测';
    if (_mOk > 0 || _mBad > 0) {
      if (_mOk === _mTot && _mBad === 0 && _mUnt === 0) {
        mdlPillCls = 'det-mdl-pill ok';
        mdlPillTxt = _mTot + ' 个全通';
      } else if (_mBad > 0) {
        mdlPillCls = 'det-mdl-pill warn';
        mdlPillTxt = _mOk > 0 ? (_mOk + '/' + _mTot + ' 畅通 · ' + _mBad + ' 异常') : (_mBad + '/' + _mTot + ' 异常');
      } else {
        mdlPillCls = 'det-mdl-pill';
        mdlPillTxt = _mOk + '/' + _mTot + ' 畅通 · ' + _mUnt + ' 未测';
      }
    } else if (connSumM && !connSumM.ok && !connSumM.skipped && !connSumM.staleModel) {
      mdlPillCls = 'det-mdl-pill warn';
      mdlPillTxt = _mTot + ' 个模型 · 探针异常';
    } else if (connSumM && connSumM.ok) {
      mdlPillCls = 'det-mdl-pill ok';
      mdlPillTxt = _mTot + ' 个模型 · 探针通';
    }
    rowsCfg += '<div class="sess-row model-row" onclick="openModels(\'' + escJs(st.id) + '\')">' +
      '<span class="k">可用模型</span>' +
      '<span class="v"><span class="' + mdlPillCls + '">' + esc(mdlPillTxt) + '</span><span class="chev">›</span></span></div>';
  } else if ((actA && actA.modelsFilteredDeleted > 0) || st.modelsFilteredDeleted > 0) {
    /* 最终包A：拉到但全在已删除名单——明示并进列表恢复，不回点按拉取装没拉 */
    var _filtN = (actA && actA.modelsFilteredDeleted) || st.modelsFilteredDeleted;
    rowsCfg += '<div class="sess-row model-row" onclick="openModels(\'' + escJs(st.id) + '\')">' +
      '<span class="k">可用模型</span>' +
      '<span class="v"><span class="v-text">' + _filtN + ' 个均已删除 · 点按恢复</span><span class="chev">›</span></span></div>';
  } else {
    rowsCfg += '<div class="sess-row model-row" onclick="pullModelsOne(\'' + escJs(st.id) + '\')">' +
      '<span class="k">可用模型</span>' +
      '<span class="v"><span class="v-text">' + ((typeof modelsPulling !== 'undefined' && modelsPulling[st.id]) ? '拉取中…' : '点按拉取') + '</span><span class="chev">›</span></span></div>';
  }
  var lcAk = acctKeyOf(st, actA);
  var loginChkBusy = !!(typeof loginCheckingMap !== 'undefined' && loginCheckingMap[lcAk]);
  var lview = resolveAcctLoginView(st, actA, cred0);
  var direct0 = lview.state === 'direct';
  var sessCls = lview.cls, sessTxt = lview.text;
  var loginChkBtnHtml = (!direct0 && (st.webLogin || (cred0 && cred0.token && cred0.userId)))
    ? ('<button type="button" class="mini-act' + (lview.expired ? ' on' : '') + '" style="margin-left:8px" onclick="checkStationLoginStatus(\'' + escJs(st.id) + '\')"' + (loginChkBusy ? ' disabled' : '') + '>' + (loginChkBusy ? '检测中…' : '检测登录态') + '</button>')
    : '';
  rowsRO += '<div class="sess-row"><span class="k">登录状态</span>' +
    '<span class="v ' + sessCls + '" style="display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;justify-content:flex-end">' +
    '<span class="v-text">' + esc(sessTxt) + '</span>' + loginChkBtnHtml + '</span></div>';

  if (st.live && (st.live.toppedUpBal != null || st.live.grantedBal != null)) {
    var partsB = [];
    if (st.live.toppedUpBal != null) partsB.push('充值 ' + fmtMoney(st, st.live.toppedUpBal));
    if (st.live.grantedBal != null) partsB.push('赠金 ' + fmtMoney(st, st.live.grantedBal));
    if (partsB.length) rowsRO += sessRow('余额构成', 'BREAKDOWN', 'ok', '', esc(partsB.join(' · ')));
  }
  if (_bmDet === 'subscription') {
    var subInfoTxt = st.subExpireAt
      ? (esc(String(st.subExpireAt)) + (_subDaysDet != null ? (_subDaysDet > 0 ? (' · 剩 ' + _subDaysDet + ' 天') : ' · 已到期') : ''))
      : '未设置到期日（点右上角编辑）';
    rowsRO += sessRow('订阅套餐', 'SUBSCRIPTION', (_subDaysDet != null && _subDaysDet <= 3) ? 'warn' : 'ok', '', subInfoTxt);
  }
  if (isStationLowBalance(st)) {
    rowsRO += sessRow('余额预警', 'ALERT', 'warn', '', '低于阈值 ' + esc(String(effectiveLowBalThresh(st))) + ' · 建议及时充值');
  }
  if (st._gwStat && st._gwStat.totalReq > 0) {
    var gs = st._gwStat;
    var gwTokTot = (Number(gs.promptTokens) || 0) + (Number(gs.completionTokens) || 0);
    var gwTxt = gs.okReq + '/' + gs.totalReq + ' 次' +
      (gs.ewmaMs > 0 ? (' · 均延 ' + fmtLatencyMs(gs.ewmaMs)) : '') +
      (gwTokTot > 0 ? (' · ' + fmtCompactTokensStr(gwTokTot)) : '');
    var gwIsRecentErr = gs.lastStatus >= 400 && gs.lastAt && (Date.now() - Number(gs.lastAt)) < 30 * 60 * 1000;
    if (gwIsRecentErr) gwTxt += ' · 最近 HTTP ' + gs.lastStatus;
    rowsRO += sessRow('网关转发', 'GATEWAY', gwIsRecentErr ? 'warn' : (gs.okReq > 0 ? 'ok' : 'warn'), '', esc(gwTxt));
    if (gwIsRecentErr && gs.lastError) {
      rowsRO += '<div class="det-gw-err-note">最近报错（' + esc(gs.lastModel || '模型') + '）：' + esc(gs.lastError) + '</div>';
    }
  }
  var ckDis = isCheckinDisabled(st);
  var ckDoneToday = !ckDis && checkinToday(st);
  var ckCls = ckDis ? 'pending' : (ckDoneToday ? 'ok' : ((st.checkin === 'todo' || st.checkin === 'done') ? 'warn' : 'pending'));
  var ckText = ckDis ? '已关签到' : (ckDoneToday ? '已签到' : (direct0 ? '需登录' : ((st.checkin === 'todo' || st.checkin === 'done') ? '待签到' : '待接入')));
  if (!ckDis && st.id === 'xingchi' && !st.live && st.dataKind === 'demo') ckText += '（示例）';
  var manualCkPill = !ckDis
    ? ('<button type="button" class="auto-mini-btn" style="padding:3px 9px;font-size:calc(0.6875rem * var(--font-scale, 1));min-height:24px;border-radius:999px;' +
       (ckDoneToday ? 'background:rgba(52,199,89,.14);color:var(--green,#34c759);border-color:rgba(52,199,89,.3)' : '') +
       '" onclick="event.stopPropagation();toggleManualCheckinDone(\'' + escJs(st.id) + '\')">' +
       (ckDoneToday ? '✓ 已签 · 撤回' : '标为已签') + '</button>')
    : '';
  rowsRO += '<div class="sess-row"><span class="k">签到状态</span>' +
    '<span class="v ' + ckCls + '" style="display:inline-flex;align-items:center;gap:6px;justify-content:flex-end;flex-wrap:wrap">' +
    '<span class="v-text">' + esc(ckText) + '</span>' +
    manualCkPill +
    '<label class="ar-sw sm" title="' + (ckDis ? '开启本站签到' : '关闭本站签到') + '" onclick="event.stopPropagation()">' +
    '<input type="checkbox"' + (!ckDis ? ' checked' : '') + ' onchange="setStationCheckinDisabled(\'' + escJs(st.id) + '\', !this.checked)">' +
    '</label></span></div>';
  /* INT-5：后台 pending/隔离在详情明示（pending 不标 done） */
  var _bgPendTxt = bgPendingText(actA);
  if (_bgPendTxt && !ckDoneToday) {
    rowsRO += sessRow('后台签到', 'BG PENDING', 'warn', '', esc(_bgPendTxt));
  }
  if (actA && actA.identityQuarantineSummary) {
    rowsRO += '<div class="sess-row"><span class="k">身份隔离</span>' +
      '<span class="v warn" style="display:inline-flex;align-items:center;gap:6px;justify-content:flex-end;flex-wrap:wrap">' +
      '<span class="v-text">' + esc(quarantineSummaryText(actA.identityQuarantineSummary)) + '</span>' +
      (actA.quarantineAction
        ? '<span class="v-text">已记录' + (actA.quarantineAction === 'adopt' ? '采用' : '丢弃') + '，待后台同步生效</span>'
        : '<button type="button" class="auto-mini-btn" style="padding:3px 9px;font-size:calc(0.6875rem * var(--font-scale, 1));min-height:24px;border-radius:999px" onclick="event.stopPropagation();setQuarantineAction(\'' + escJs(st.id) + '\',\'adopt\')">采用隔离凭据</button>' +
          '<button type="button" class="auto-mini-btn" style="padding:3px 9px;font-size:calc(0.6875rem * var(--font-scale, 1));min-height:24px;border-radius:999px" onclick="event.stopPropagation();setQuarantineAction(\'' + escJs(st.id) + '\',\'discard\')">丢弃</button>') +
      '</span></div>';
  }
  var rawWebUrl = stationWebUrl(st);
  var safeWebUrl = /^https?:\/\//i.test(rawWebUrl) ? rawWebUrl : '#';
  var rowsMore = '';
  var ckDiag = ckDis ? null : st.ckTriggerDiag;
  var ckStepN = hasCkSteps(st) ? st.ckSteps.length : 0;
  var ckAnc0 = normalizeCkAnchor(st.ckBtnAnchor);
  var pickedBtnTag = st.ckBtnText ? ('按钮「' + String(st.ckBtnText).slice(0, 10) + '」' + (ckStepN ? ('(' + ckStepN + '步)') : ''))
    : (st.ckBtnSelector ? ('已选按钮' + (ckStepN ? ('(' + ckStepN + '步)') : ''))
      : (ckAnc0 && ckAnc0.kw ? ('词「' + ckAnc0.kw.slice(0, 10) + '」' + (ckStepN ? ('(' + ckStepN + '步)') : ''))
        : (ckStepN ? (ckStepN + '步菜单') : '')));
  var ckCfgLabel = ckDis ? '已关签到'
    : (isReloginCk(st) ? ('重登 ' + ckReloginProviderLabel(st) + ' 签到')
      : (isVisitCk(st) ? '首登/访问即领'
        : (st.ckApi && st.ckApi.url ? '已录接口 · 直调'
          : (pickedBtnTag ? ('已设 · ' + pickedBtnTag)
            : (st.ckPage ? ('已设 · ' + ckDisplayPath(st.ckPage)) : '自动发现')))));
  var ckCfgCls = ckDis ? ' pending' : (pickedBtnTag ? ' ok' : '');
  if (!ckDis && ckDiag && ckDiag.at && typeof ckDiagStale === 'function' && ckDiagStale(ckDiag, st)) {
    ckCfgLabel = '旧检测 · 待重测';
    ckCfgCls = ' warn';
  } else if (!ckDis && ckDiag && ckDiag.at) {
    /* 重登型标签保留 provider：diag 状态不许把「重登 GitHub/Linux.do」
       冲成无主体的可触发/未实测（provider 按当前 reloginMode 实时取，
       旧 diag 文案里的旧 provider 不回放）。 */
    var _rlTag = isReloginCk(st) ? ('重登 ' + ckReloginProviderLabel(st) + ' · ') : '';
    if (ckDiag.ok && !ckDiag.unverifiedLive) {
      ckCfgLabel = _rlTag ? (_rlTag + '可触发') : (pickedBtnTag ? (pickedBtnTag + ' · 可触发') : ((st.ckPage ? '已设 · ' : '') + '可触发'));
      ckCfgCls = ' ok';
    } else if (ckDiag.ok && ckDiag.unverifiedLive) {
      ckCfgLabel = _rlTag ? (_rlTag + '配置就绪未实测') : (pickedBtnTag ? (pickedBtnTag + ' · 配置就绪未实测') : '配置就绪未实测');
      ckCfgCls = ' warn';
    } else {
      ckCfgLabel = _rlTag ? (_rlTag + '触发异常') : (pickedBtnTag ? (pickedBtnTag + ' · 触发异常') : ((st.ckPage ? '已设 · ' : '') + '触发异常'));
      ckCfgCls = ' warn';
    }
  }
  var ckCfgCompact = ckDis ? '已关签到'
    : (st.ckBtnText ? (String(st.ckBtnText).slice(0, 10) + (st.ckNeedVisible ? ' · 安全验证' : ''))
      : (ckCfgLabel + (st.ckNeedVisible && ckCfgLabel.indexOf('验证') < 0 ? ' · 安全验证' : '')));
  var _tzSet = typeof stationExplicitTzOffsetMin === 'function' ? stationExplicitTzOffsetMin(st) : null;
  var _winInfo = typeof isWithinStationCheckinWindow === 'function' ? isWithinStationCheckinWindow(st) : { configured: false };
  var _tzWinParts = [];
  if (_tzSet !== null && typeof formatStationTzLabel === 'function') _tzWinParts.push(formatStationTzLabel(st));
  if (_winInfo && _winInfo.configured) _tzWinParts.push(_winInfo.start + '–' + _winInfo.end);
  var _ckCfgDisp = _tzWinParts.length ? (ckCfgCompact + ' · ' + _tzWinParts.join(' ')) : ckCfgCompact;
  rowsMore += '<div class="sess-row link-row ckcfg-link" onclick="openCkCfg(\'' + escJs(st.id) + '\')">' +
    '<span class="k">签到页与按钮</span>' +
    '<span class="v' + ckCfgCls + '"><span class="v-text">' + esc(_ckCfgDisp) + '</span><span class="chev">›</span></span></div>';
  /* W16：优先新原因码字段，旧 bgCkSkip 字段回落；跨日不展示 */
  var _bgSkipAt = Number((actA && (actA.bgReasonAt || actA.bgCkSkipAt)) || st.bgReasonAt || st.bgCkSkipAt || 0);
  var _bgSkipToday = !!(_bgSkipAt && new Date(_bgSkipAt).toDateString() === new Date().toDateString());
  var _bgSkipRsn = _bgSkipToday ? ((actA && (actA.bgReasonCode || actA.bgCkSkipReason)) || st.bgReasonCode || st.bgCkSkipReason || '') : '';
  var _bgSkipTxt = _bgSkipToday ? ((actA && (actA.bgReasonText || actA.bgCkSkipText)) || st.bgReasonText || st.bgCkSkipText || '') : '';
  if (!_bgSkipTxt && actA && actA.manualReloginRequired) _bgSkipTxt = '需手动重新登录，后台已停止重试';
  if (!ckDis && _bgSkipRsn && !checkinToday(st)) {
    var _bgRsnMap = {
      no_auth: '缺少有效登录凭据/会话',
      relogin_ck_fg_only: '重登型签到仅支持前台',
      fg_need_visible: '安全验证型签到仅支持前台',
      fg_page_only: '页面按钮型签到仅支持前台',
      ambiguous_guard_pending: '当日已有未确认提交（防重跳过）',
      ambiguous_guard_active: '当日已有未确认提交（防重跳过）',
      can_check_in_false: '站点返回当前不可签',
      precheck_unknown: '签前预检状态不明',
      deadline_exceeded: '后台任务超时已取消',
      run_cancelled: '后台任务已取消',
      identity_mismatch_manual: '刷新多次身份不符，请手动重登',
      page_mode_foreground_required: '页面模式签到需在前台打开 App 完成',
      page_exec_done: '后台页面签到已完成',
      page_exec_already: '后台页面签到确认今日已签',
      page_exec_human: '后台页面签到遇人机验证，需打开 App 前台处理',
      page_exec_relogin: '后台页面签到发现登录失效，需重新登录',
      page_exec_timeout: '后台页面签到结果未确认，需打开 App 核对',
      page_exec_unconfirmed: '后台页面签到已提交待确认，需打开 App 核对',
      page_exec_mismatch: '后台页面签到未找到签到入口，需打开 App 前台处理',
      page_exec_failed: '后台页面签到被站点拒绝，将自动重试',
      page_exec_proxy: '本站配了站级代理，后台页面签到需打开 App 前台执行',
      page_exec_session: '账号会话切换未确认，后台页面签到需打开 App 前台执行',
      page_exec_capped: '今日后台页面签到已多次尝试，需打开 App 前台处理',
      voapi_no_refresh_endpoint: '该站无刷新端点，需前台登录续期',
      write_ahead_persist_failed: '凭据落盘失败，请重试'
    };
    var _bgShow = _bgSkipTxt || _bgRsnMap[_bgSkipRsn] || ('原因码：' + _bgSkipRsn);
    rowsMore += '<div class="sess-row"><span class="k">后台签到说明</span>' +
      '<span class="v warn"><span class="v-text">' + esc(_bgShow) + ' [' + esc(_bgSkipRsn) + ']</span></span></div>';
  }
  var usageOpen = (typeof isDetailFoldOpen === 'function') ? isDetailFoldOpen(st.id, 'usage') : !!(typeof detailUsageOpen !== 'undefined' && detailUsageOpen[st.id]);
  var statusOpen = (typeof isDetailFoldOpen === 'function') ? isDetailFoldOpen(st.id, 'status') : false;
  var accessOpen = (typeof isDetailFoldOpen === 'function') ? isDetailFoldOpen(st.id, 'access') : false;
  var moreOpen = (typeof isDetailFoldOpen === 'function') ? isDetailFoldOpen(st.id, 'more') : !!(typeof detailMoreOpen !== 'undefined' && detailMoreOpen[st.id]);
  if (moreOpen && (st.webLogin || st.type === 'newapi' || (cred0 && cred0.token))) {
    var pwAcctName = savedPwAccountOf(st, actA);
    var isLdMode = typeof isLinuxDoReloginMode === 'function' && isLinuxDoReloginMode(st);
    var isGhMode = isGithubReloginMode(st);
    /* 120Hz 详情热路径：#detailMore 折叠时绝不触发同步 JNI/Keystore 解密，仅命中内存缓存；展开后再按需实时读取 */
    var oaSumDet = (typeof getOAuthCookieStatus === 'function')
      ? (getOAuthCookieStatus(st, moreOpen ? undefined : { cachedOnly: true }) || {})
      : {};
    var layerParts = [];
    var relogRowCls = '';
    if (cred0 && cred0.token) {
      layerParts.push(cred0.tokenAuto ? '自动令牌' : '访问令牌');
      relogRowCls = ' ok';
    }
    if (st.webLogin) {
      if (isLdMode) {
        if (oaSumDet.linuxdo) { layerParts.push('L站 · 已保活'); relogRowCls = ' ok'; }
        else { layerParts.push('L站 · 需授权'); if (!relogRowCls) relogRowCls = ' warn'; }
      } else if (isGhMode) {
        if (oaSumDet.github) { layerParts.push('GitHub · 已保活'); relogRowCls = ' ok'; }
        else { layerParts.push('GitHub · 需授权'); if (!relogRowCls) relogRowCls = ' warn'; }
      }
      if (st.hasPw) {
        layerParts.push((isLdMode || isGhMode) ? '账密备用' : ('账密 · ' + (pwAcctName || '已保存')));
        if (!relogRowCls) relogRowCls = ' ok';
      } else if (!isLdMode && !isGhMode && oaSumDet.github) {
        layerParts.push('GitHub 快照');
        if (!relogRowCls) relogRowCls = ' ok';
      } else if (!isLdMode && !isGhMode && oaSumDet.linuxdo) {
        layerParts.push('L站 快照');
        if (!relogRowCls) relogRowCls = ' ok';
      }
    }
    var relogRowVal = layerParts.length ? layerParts.join(' + ') : '未设置（可叠加令牌/重登）';
    rowsMore += '<div class="sess-row link-row pw-link" onclick="openPwEdit(\'' + escJs(st.id) + '\')">' +
      '<span class="k">登录保活与重登</span>' +
      '<span class="v' + relogRowCls + '"><span class="v-text">' + esc(relogRowVal) + '</span><span class="chev">›</span></span></div>';
    if (st.webLogin) {
      rowsMore += '<div class="sess-row link-row" onclick="openBrowserLoginStateChooser(\'' + escJs(st.id) + '\')">' +
        '<span class="k">查看登录态与浏览器</span>' +
        '<span class="v"><span class="v-text">内置查看 / 外部打开</span><span class="chev">›</span></span></div>';
    }
  }
  if (moreOpen) {
    var isUsageOff = isAcctUsageDisabled(st, actA);
    rowsMore += '<div class="sess-row link-row" onclick="toggleAcctUsageDisabled(\'' + escJs(st.id) + '\',\'' + escJs(actA.id) + '\')">' +
      '<span class="k">模型与测活状态</span>' +
      '<span class="v' + (isUsageOff ? ' warn' : '') + '"><span class="v-text">' + (isUsageOff ? '已停用（仅签到）· 点此启用' : '启用中 · 点此停用') + '</span><span class="chev">›</span></span></div>';
    var protoSummaryVal = (typeof probeProtoSummaryText === 'function') ? probeProtoSummaryText(st) : (st.probeProtoManual ? ('手动 · ' + st.probeProtoManual) : (st.probeShape ? ('自动 · ' + st.probeShape) : '自动识别'));
    var protoSummaryCls = (typeof probeProtoManualVerified === 'function' && probeProtoManualVerified(st)) ? ' ok' : '';
    rowsMore += '<div class="sess-row link-row" onclick="openProtoSheet(\'' + escJs(st.id) + '\')">' +
      '<span class="k">探针连通协议</span>' +
      '<span class="v' + protoSummaryCls + '"><span class="v-text">' + esc(protoSummaryVal) + '</span><span class="chev">›</span></span></div>';
    var acctRowText = isMulti ? ((actA.label || '主号') + ' · 共 ' + accts.length + ' 个') : ((actA.label || '主号') + ' · 添加账号');
    rowsMore += '<div class="sess-row link-row acct-link" onclick="openAcctSheet(\'' + escJs(st.id) + '\')">' +
      '<span class="k">多账号管理</span>' +
      '<span class="v"><span class="v-text">' + esc(acctRowText) + '</span><span class="chev">›</span></span></div>';
    rowsMore += '<div class="sess-row link-row edit-link" onclick="openEdit(\'' + escJs(st.id) + '\')">' +
      '<span class="k">站点与代理配置</span>' +
      '<span class="v"><span class="v-text">' + ((st.proxy && st.proxy.mode && st.proxy.mode !== 'system') ? ('代理 ' + st.proxy.mode.toUpperCase()) : '默认') + '</span><span class="chev">›</span></span></div>';
    rowsMore += '<a class="sess-row link-row off-link" href="' + esc(safeWebUrl) + '" target="_blank" rel="noopener">' +
      '<span class="k">官方网站</span>' +
      '<span class="v"><span class="v-text">' + esc(hostOf(st.siteUrl)) + '</span><span class="chev">›</span></span></a>';
  }
  var moreWarn = !!(ckDiag && ckDiag.at && !ckDiag.ok);
  var moreSummary = moreWarn ? '签到触发异常'
    : (st.webLogin ? (st.hasPw ? '代理 · 请求头 · 重登已存' : '代理 · 请求头 · 重登') : '代理 · 请求头 · 账号');

  var note = formatAlertReadableText(noteFor(st), 180);
  var extraNotes = '';
  var _sessLiveValidDet = !!(lview && lview.state === 'valid' && !st.sessionError);
  if (st.tokenError && st.live && _sessLiveValidDet) {
    extraNotes += '<div class="demo-note">访问令牌可能已失效，当前用登录态读取</div>';
  } else if (st.tokenError || st.sessionError) {
    if (st.sessionError) extraNotes += '<div class="demo-note">登录态读取失败 · ' + esc(formatAlertReadableText(st.sessionError, 140)) + '</div>';
    if (st.tokenError && (!st.live || st.sessionError)) extraNotes += '<div class="demo-note">访问令牌读取失败 · ' + esc(formatAlertReadableText(st.tokenError, 140)) + '</div>';
  }
  if (st.live && st.live.todayMissing) extraNotes += '<div class="demo-note">今日数据暂缺</div>';
  var _dupLastFailNote = ((st.state === 'error' || st.state === 'needlogin') && st.lastFail) ? formatAlertReadableText(st.lastFail, 140) : '';
  var _hasOfficialUsageApi = (typeof stationFamily === 'function') && /^(newapi|sub2|voapi)$/.test(stationFamily(st));
  if (d.costFromDelta && !(_hasOfficialUsageApi && (st.sessionError || d.balance == null))) {
    extraNotes += '<div class="demo-note">扣费统计按余额变动自动追踪（该站无官方用量明细接口）</div>';
  } else if (st.live && st.live.cumMissing) {
    extraNotes += '<div class="demo-note">累计用量暂缺</div>';
  }
  if (d.balFromKey) extraNotes += '<div class="demo-note">当前显示为钥额度</div>';

  var sessOk = !!(cred0 && cred0.sessionOk);
  var isBannedDet = isAcctBanned(st, actA);
  var isExpiredDet = !isBannedDet && (st.state === 'needlogin' || !!(lview && lview.expired));
  var hasReloginBlock = !isBannedDet && isExpiredDet && !!st.reloginBlock;
  var guideHtml = '';
  var _errStr0 = String(st.lastFail || st.sessionError || st.tokenError || '');
  if (isBannedDet) {
    var bRsnDet = acctBanReasonOf(st, actA);
    guideHtml = '<div class="alert-banner" style="background:var(--red-bg);color:var(--red);border:1px solid rgba(255,69,58,.28)">' +
      '<span>⛔ ' + esc(bRsnDet ? ('账号已被封禁：' + bRsnDet) : '账号已被站点封禁，请联系站点管理员或更换账号') + '</span>' +
      '<span style="display:flex;gap:6px;flex-shrink:0">' +
      '<button type="button" class="alert-banner-retry" onclick="checkStationLoginStatus(\'' + escJs(st.id) + '\')">复检</button>' +
      (st.webLogin ? ('<button type="button" class="alert-banner-retry" onclick="doLogin(\'' + escJs(st.id) + '\')">打开登录页</button>') : '') +
      '</span></div>';
  } else if (!hasReloginBlock && isExpiredDet && !direct0 && st.webLogin) {
    guideHtml = '<button type="button" class="alert-banner site-link guide-link" onclick="doLogin(\'' + escJs(st.id) + '\')"><span>登录态已失效（401）· 点击重新登录恢复</span><span class="chev">›</span></button>';
  } else if (!hasReloginBlock && st.state === 'error' && /无法解析|unknownhost|dns|nxdomain/i.test(_errStr0)) {
    guideHtml = '<div class="alert-banner"><span>域名无法解析（DNS 失败）· 请检查网络，或核对站点是否更换了新域名</span>' +
      '<button type="button" class="alert-banner-retry" onclick="openEdit(\'' + escJs(st.id) + '\')">配代理/域名</button></div>';
  } else if (!hasReloginBlock && st.state === 'error' && /402|余额不足|欠费|insufficient_quota|quota/i.test(_errStr0)) {
    guideHtml = '<div class="alert-banner"><span>账号额度不足或欠费（402）· 请前往官网充值，或先点击签到领取每日额度</span>' +
      (!ckDis ? ('<button type="button" class="alert-banner-retry" onclick="doCheckin(\'' + escJs(st.id) + '\')">去签到</button>') : '') +
      '</div>';
  } else if (!hasReloginBlock && st.state === 'error' && /429|限流|频繁|rate.?limit/i.test(_errStr0)) {
    guideHtml = '<div class="alert-banner"><span>请求触发站点限流（429）· 请稍等片刻后重试</span>' +
      '<button type="button" class="alert-banner-retry" onclick="openEdit(\'' + escJs(st.id) + '\')">配代理</button></div>';
  } else if (!hasReloginBlock && (
      (st.webLogin && (st.sessionError || (lview && (lview.state === 'net' || lview.state === 'waf' || lview.state === 'congested')))) ||
      (st.state === 'error' && /超时|timeout|webfetch|failed to fetch|网络|err_connection|人机盾|502|503|504/i.test(_errStr0))
    )) {
    guideHtml = '<div class="alert-banner"><span>当前线路响应超时、站点拥堵/维护或触发人机盾 · 可稍后重试或打开登录页过盾</span>' +
      '<span style="display:flex;gap:6px;flex-shrink:0">' +
      '<button type="button" class="alert-banner-retry" onclick="openEdit(\'' + escJs(st.id) + '\')">配代理</button>' +
      (st.webLogin ? ('<button type="button" class="alert-banner-retry" onclick="doLogin(\'' + escJs(st.id) + '\')">过盾登录</button>') : '') +
      '</span></div>';
  } else if (!hasReloginBlock && (
      (st.tokenError && (!st.webLogin || direct0)) ||
      (st.state === 'error' && /密钥被拒|invalid_api_key|api.?key|401|403/i.test(_errStr0) && (direct0 || !st.webLogin))
    )) {
    guideHtml = '<div class="alert-banner"><span>API 密钥或访问令牌已失效（401/403）· 请更换有效密钥或前往站内重新生成</span>' +
      '<button type="button" class="alert-banner-retry" onclick="openKeyEdit(\'' + escJs(st.id) + '\')">换密钥</button></div>';
  } else if (!hasReloginBlock && st.state === 'error') {
    guideHtml = '<div class="alert-banner"><span>站点读取异常 · 请检查网络或核对站点地址，也可尝试手动登录恢复</span>' +
      '<span style="display:flex;gap:6px;flex-shrink:0">' +
      '<button type="button" class="alert-banner-retry" onclick="openEdit(\'' + escJs(st.id) + '\')">站点设置</button>' +
      (st.webLogin ? ('<button type="button" class="alert-banner-retry" onclick="doLogin(\'' + escJs(st.id) + '\')">手动登录</button>') : '') +
      '</span></div>';
  } else if (!hasReloginBlock && !direct0 && st.webLogin && !hasAnyAuth(st, cred0)) {
    guideHtml = '<button type="button" class="alert-banner site-link guide-link" onclick="doLogin(\'' + escJs(st.id) + '\')"><span>先登录才能读数 · 去登录</span><span class="chev">›</span></button>';
  } else if (!hasReloginBlock && !callKeysOf(cred0).length && !isAcctUsageDisabled(st, actA) && st.genStyle !== 'webdom' && st.genStyle !== 'webonly') {
    var canJumpKeyPage = !!(st.webLogin && hasAnyAuth(st, cred0) && hasWebBridge());
    var goKeyFn = canJumpKeyPage ? ('openStationKeyPage(\'' + escJs(st.id) + '\')') : ('openKeyEdit(\'' + escJs(st.id) + '\')');
    var goKeyLabel = canJumpKeyPage ? '填密钥看模型与连通 · 去站内密钥页添加' : '填密钥看模型与连通 · 去填';
    guideHtml = '<button type="button" class="alert-banner blue site-link guide-link" onclick="' + goKeyFn + '"><span>' + goKeyLabel + '</span><span class="chev">›</span></button>';
  }

  var lc0 = lastConnOf(cred0);
  if (lc0) {
    var lcMdl = lc0.model ? (' · ' + lc0.model + (lc0.respModel && lc0.respModel !== lc0.model ? ('→' + lc0.respModel) : '')) : '';
    var lcIsSkipped = !!(lc0.skipped || lc0.cat === '模型自测' || /自测/.test(String(lc0.cat || '')));
    var lcSkLabel = String(lc0.cat || '模型自测').replace(/^不通\s*·\s*/, '');
    if (lcIsSkipped && lcSkLabel === '模型自测' && lc0.model && typeof modelKindOf === 'function') {
      var _lcKi = modelKindOf(lc0.model);
      if (_lcKi && _lcKi.kind === 'image') lcSkLabel = '画图模型自测';
      else if (_lcKi && _lcKi.label) lcSkLabel = _lcKi.label + '模型自测';
    }
    var lcText = (lc0.ok ? '连通'
        : (lcIsSkipped ? lcSkLabel
           : (lc0.cat === '已验存在' ? '已验存在 · 探针未通'
              : (lc0.cat === '未检测到密钥' ? '未检测到密钥'
                 : '不通 · ' + (lc0.cat || '接口异常'))))) +
      (lc0.ok && lc0.ms ? ' · ' + (lc0.ms / 1000).toFixed(1) + 's' : '') +
      lcMdl +
      connMarks(lc0) + ' · ' + fmtTime(lc0.at);
    if (st.testModel && lc0.model && st.testModel !== lc0.model) {
      lcText = '目标 ' + st.testModel + ' 未测 · 上次：' + lcText;
    }
    rowsRO += sessRow('上次检测', 'LAST CHECK', 'muted-sm', '', esc(lcText));
  }

  var bannerHtml = '';
  if (hasReloginBlock && note) {
    var rb = st.reloginBlock;
    if (rb === 'origin_unbound' || rb === 'origin_mismatch' || rb === 'password' || rb === 'vault_missing') {
      bannerHtml = '<div class="alert-banner"><span>' + esc(note) + '</span>' +
        '<span style="display:flex;gap:6px;flex-shrink:0">' +
        '<button type="button" class="alert-banner-retry" onclick="openPwEdit(\'' + escJs(st.id) + '\')">去重存密码</button>' +
        '<button type="button" class="alert-banner-retry" onclick="doLogin(\'' + escJs(st.id) + '\')">手动登录</button>' +
        '</span></div>';
    } else if (rb === 'github-password' || rb === 'github-2fa' || rb === 'github-device' || rb === 'linuxdo-password' || rb === 'oauth-fail') {
      bannerHtml = '<div class="alert-banner"><span>' + esc(note) + '</span>' +
        '<span style="display:flex;gap:6px;flex-shrink:0">' +
        '<button type="button" class="alert-banner-retry" onclick="doLogin(\'' + escJs(st.id) + '\')">去登录验证</button>' +
        '<button type="button" class="alert-banner-retry" onclick="openPwEdit(\'' + escJs(st.id) + '\')">重登方式</button>' +
        '</span></div>';
    } else if (rb === 'cross-account') {
      bannerHtml = '<div class="alert-banner"><span>' + esc(note) + '</span>' +
        '<span style="display:flex;gap:6px;flex-shrink:0">' +
        '<button type="button" class="alert-banner-retry" onclick="doLogin(\'' + escJs(st.id) + '\')">登录本账号</button>' +
        '<button type="button" class="alert-banner-retry" onclick="openAcctSheet(\'' + escJs(st.id) + '\')">账号管理</button>' +
        '</span></div>';
    } else if (rb === 'blocked' || rb === 'redirect') {
      bannerHtml = '<div class="alert-banner"><span>' + esc(note) + '</span>' +
        '<span style="display:flex;gap:6px;flex-shrink:0">' +
        '<button type="button" class="alert-banner-retry" onclick="openEdit(\'' + escJs(st.id) + '\')">改代理/地址</button>' +
        '<button type="button" class="alert-banner-retry" onclick="doLogin(\'' + escJs(st.id) + '\')">手动登录</button>' +
        '</span></div>';
    } else if (rb === 'net-error' || rb === 'timeout' || rb === 'challenge') {
      var cdMsN = reloginCooldownRemainingMs(st);
      var cdTextN = cdMsN > 0 ? (' · ' + fmtCooldownRemaining(cdMsN) + '后自动重试') : '';
      bannerHtml = '<div class="alert-banner"><span>' + esc(note + cdTextN) + '</span>' +
        '<span style="display:flex;gap:6px;flex-shrink:0">' +
        '<button type="button" class="alert-banner-retry" onclick="openEdit(\'' + escJs(st.id) + '\')">配代理</button>' +
        '<button type="button" class="alert-banner-retry" onclick="doLogin(\'' + escJs(st.id) + '\')">手动登录</button>' +
        '<button type="button" class="alert-banner-retry" onclick="retryReloginNow(\'' + escJs(st.id) + '\')">重试</button>' +
        '</span></div>';
    } else if (rb === 'unknown' || rb === 'stuck' || rb === 'verify') {
      bannerHtml = '<div class="alert-banner"><span>' + esc(note) + '</span>' +
        '<span style="display:flex;gap:6px;flex-shrink:0">' +
        '<button type="button" class="alert-banner-retry" onclick="doLogin(\'' + escJs(st.id) + '\')">手动登录</button>' +
        '<button type="button" class="alert-banner-retry" onclick="retryReloginNow(\'' + escJs(st.id) + '\')">重试</button>' +
        '</span></div>';
    } else {
      var cdMs = reloginCooldownRemainingMs(st);
      var cdText = cdMs > 0 ? (' · ' + fmtCooldownRemaining(cdMs) + '后自动重试') : ' · 可立即自动重试';
      bannerHtml = '<div class="alert-banner"><span>' + esc(note + cdText) + '</span>' +
        '<button type="button" class="alert-banner-retry" onclick="retryReloginNow(\'' + escJs(st.id) + '\')">立即重试</button></div>';
    }
    note = '';
  }
  else if (guideHtml) { bannerHtml = guideHtml; note = ''; }
  if (_dupLastFailNote && !bannerHtml) {
    extraNotes += '<div class="demo-note">' + esc(_dupLastFailNote) + '</div>';
  }

  var _dockCheckSvg = '<svg class="dock-ic" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12.5l5 5L20 6.5"/></svg>';
  var _dockSparkSvg = '<svg class="dock-ic" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z"/></svg>';
  var _dockRefreshSvg = '<svg class="dock-ic" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
  var _dockPulseSvg = '<svg class="dock-ic" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h4l2.5-6 4 12L16 12h5"/></svg>';
  var everLogged = !!(cred0 && (cred0.sessionOk || cred0.sessionAt));
  var pendingCk = !direct0 && !ckDis && (st.checkin === 'todo' || st.checkin === 'done') && !ckDoneToday;
  var mainBtn;
  if (ckSingleRunningFor(st)) {
    mainBtn = '<button class="dock-btn det-dock-main btn primary" disabled><i class="mini-spin dock-spin"></i><span>签到中…</span></button>';
  } else if (!direct0 && st.webLogin && (lview.expired || (!sessOk && !(cred0 && cred0.webToken)))) {
    if (pendingCk) mainBtn = '<button class="dock-btn det-dock-main btn warn" onclick="doLoginThenCheckin(\'' + escJs(st.id) + '\')"><span>' + (everLogged ? '重新登录并签到' : '登录并签到') + '</span></button>';
    else mainBtn = '<button class="dock-btn det-dock-main btn warn" onclick="doLogin(\'' + escJs(st.id) + '\')"><span>' + (everLogged ? '重新登录' : '登录') + '</span></button>';
  } else if (ckDis) {
    if (callKeysOf(cred0, st).length) {
      mainBtn = '<button class="dock-btn det-dock-main btn primary" onclick="openExportCfgOverlay(\'' + escJs(st.id) + '\')"><span>导出配置</span></button>';
    } else {
      mainBtn = '<button class="dock-btn det-dock-main btn btn-ghost" onclick="openEdit(\'' + escJs(st.id) + '\')"><span>站点配置</span></button>';
    }
  } else if (pendingCk) {
    mainBtn = '<button class="dock-btn det-dock-main btn primary" onclick="doCheckin(\'' + escJs(st.id) + '\')">' + _dockSparkSvg + '<span>去签到</span></button>';
  } else if (ckDoneToday) {
    mainBtn = '<button class="dock-btn det-dock-main btn done" onclick="doCheckin(\'' + escJs(st.id) + '\',{force:true})">' + _dockCheckSvg + '<span>今日已签 · 重签</span></button>';
  } else {
    mainBtn = '<button class="dock-btn det-dock-main btn btn-ghost" onclick="doCheckin(\'' + escJs(st.id) + '\')">' + _dockSparkSvg + '<span>去签到</span></button>';
  }

  var dProg = detailConnProgs[acctKeyOf(st)];
  var showDProg = !!(dProg && dProg.active);
  var dRatio = (showDProg && dProg.total) ? Math.min(1, dProg.done / dProg.total) : 0;
  var dProgHtml = '<div class="live-prog-bar' + (showDProg ? ' show' : '') + '" id="detailConnProg">' +
    '<div class="live-prog-clip"><div class="live-prog-inner">' +
      '<div class="prog-meta"><span class="prog-label" id="dProgLabel">' + esc((dProg && dProg.label) || '正在检测连通…') + '</span><b id="dProgPct">' + Math.round(dRatio * 100) + '%</b></div>' +
      '<div class="prog-track"><div class="prog-fill active" id="dProgFill" style="transform:scaleX(' + Math.max(0.08, dRatio) + ')"></div></div>' +
    '</div></div></div>';

  var _akLed = acctKeyOf(st, actA), _dayLed = stationTodayStr(st), _todayLed = null;
  _todayLed = ckLedgerTodayEntry(_akLed, _dayLed);
  var heroPillCls = 'det-hero-pill';
  var heroPillTxt = tag.text;
  if (_todayLed && Number(_todayLed.origAmt) > 0) {
    heroPillCls = 'det-hero-pill ok';
    heroPillTxt = '今签 ' + fmtMoneyDelta(st, Number(_todayLed.origAmt));
  } else if (_todayLed && Number(_todayLed.usd) > 0) {
    heroPillCls = 'det-hero-pill ok';
    heroPillTxt = '今签 ' + fmtUsdCompact(Number(_todayLed.usd));
  } else if (isBannedDet || /err|bad/.test(String(tag.cls || ''))) {
    heroPillCls = 'det-hero-pill err';
  } else if (/warn|need/.test(String(tag.cls || ''))) {
    heroPillCls = 'det-hero-pill warn';
  } else if (ckDoneToday || /ok|live/.test(String(tag.cls || ''))) {
    heroPillCls = 'det-hero-pill ok';
  }

  var heroChipsHtml = '';
  if (st.stationKind === 'paid' || st.stationKind === 'charity') {
    heroChipsHtml += '<span class="det-hero-tag ' + (st.stationKind === 'paid' ? 'blue' : 'green') + '">' +
      (st.stationKind === 'paid' ? '付费站' : '公益站') + ' · ' + esc(stationFamilyBadgeText(st)) + '</span>';
  }
  var remarkClean = normalizeRemark(st.remark || '');
  if (remarkClean) {
    var rSegs = remarkClean.split(/[·•,，\/]+/).map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 3);
    rSegs.forEach(function (sg, si) {
      heroChipsHtml += '<button type="button" class="det-hero-tag ' + (si % 2 === 0 ? 'blue' : 'green') + '" onclick="openDetailRemarkQuick(\'' + escJs(st.id) + '\')">' + esc(sg.slice(0, 14)) + '</button>';
    });
    heroChipsHtml += '<button type="button" class="det-hero-tag add" onclick="openDetailRemarkQuick(\'' + escJs(st.id) + '\')">＋添加备注</button>';
  } else {
    var _hqTags = (typeof getRemarkQuickTags === 'function') ? getRemarkQuickTags().slice(0, 2) : ['公益', '活动'];
    if (_hqTags.length) {
      _hqTags.forEach(function (tg, ti) {
        var _hl = (typeof remarkTagDisplayLabel === 'function') ? remarkTagDisplayLabel(tg) : tg;
        heroChipsHtml += '<button type="button" class="det-hero-tag ' + (ti % 2 === 0 ? 'blue' : 'green') + '" onclick="openDetailRemarkQuick(\'' + escJs(st.id) + '\',\'' + escJs(tg) + '\')">' + esc('+' + _hl.slice(0, 10)) + '</button>';
      });
    } else {
      heroChipsHtml += '<button type="button" class="det-hero-tag blue" onclick="openDetailRemarkQuick(\'' + escJs(st.id) + '\')">＋添加备注</button>';
    }
  }
  var displayApiUrl = String(st.apiBase || st.siteUrl || '').replace(/\/+$/, '').replace(/\/v1$/i, '');
  var _detUrlOpenHtml = (safeWebUrl && safeWebUrl !== '#')
    ? ('<a class="det-s5-url-open" href="' + esc(safeWebUrl) + '" target="_blank" rel="noopener" aria-label="打开官网">官网 ↗</a>')
    : '';
  var heroUrlRowHtml = displayApiUrl
    ? ('<div class="det-s5-url-bar">' +
        '<button type="button" class="det-s5-url-row" onclick="copyStationApiBase(\'' + escJs(st.id) + '\')">' +
          '<span class="u">' + esc(displayApiUrl) + '</span><span class="cp">复制</span></button>' +
        _detUrlOpenHtml +
      '</div>')
    : '';
  var heroMetaParts = [];
  if (dvToday != null) heroMetaParts.push('今日扣费 <b class="num">' + esc(dcHere.sym + fmtNum(dvToday, kvDecFor(dvToday, 2), '', unitSuf)) + '</b>');
  if (dvTotal != null) heroMetaParts.push('累计 <b class="num">' + esc(dcHere.sym + fmtNum(dvTotal, kvDecFor(dvTotal, 2), '', unitSuf)) + '</b>');
  var heroMetaHtml = heroMetaParts.length
    ? ('<button type="button" class="det-s5-hero-meta" onclick="toggleDetailFold(\'' + escJs(st.id) + '\',\'usage\')">' + heroMetaParts.join(' · ') + '</button>')
    : '';

  var detFoldChevSvg = '<span class="det-fold-chev" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 6 15 12 9 18"/></svg></span>';

  /* 4-fold summaries (stringers v5: 用量 / 状态 / 接入 / 更多设置) */
  var usageSumParts = [];
  if (dvToday != null) usageSumParts.push('今日 ' + dcHere.sym + fmtNum(dvToday, kvDecFor(dvToday, 2), '', unitSuf));
  if (d.requests != null && d.requests > 0) usageSumParts.push(fmtNum(d.requests, 0, '', '') + ' 次');
  if (dvTotal != null) usageSumParts.push('累计 ' + dcHere.sym + fmtNum(dvTotal, kvDecFor(dvTotal, 2), '', unitSuf));
  var usageChipTxt = usageSumParts.length ? usageSumParts.join(' · ') : (isLiveConn ? '暂无用量记录' : '待接入');
  var usageChipCls = 'det-fold-chip' + (dvToday != null && dvToday > 0 ? ' blue' : '');

  var sessShort = (lview && lview.state === 'valid') ? '已登录'
    : (lview && lview.state === 'direct') ? '密钥直连'
    : (lview && lview.state === 'expired') ? '已失效'
    : (lview && lview.state === 'banned') ? '已封禁'
    : (lview && lview.state === 'waf') ? '人机盾'
    : (lview && lview.state === 'congested') ? '渠道拥堵'
    : (lview && lview.state === 'net') ? '网络超时'
    : (lview && lview.state === 'checking') ? '核验中'
    : '未登录';
  var lcShort = lc0 ? (lc0.ok ? (lc0.ms ? ('连通 ' + (lc0.ms / 1000).toFixed(1) + 's') : '连通') : '测活异常') : '';
  var statusSumParts = [sessShort];
  if (!ckDis) statusSumParts.push(ckText);
  if (lcShort) statusSumParts.push(lcShort);
  var statusChipTxt = statusSumParts.join(' · ');
  var statusChipCls = (isBannedDet || isExpiredDet || (lc0 && !lc0.ok && !lc0.skipped)) ? 'det-fold-chip warn' : 'det-fold-chip';

  var keyShort = rawKeys0.length ? maskKey(rawKeys0[0]) : keyStateText(cred0);
  var _effMdlChip = (typeof stationModelsOf === 'function') ? stationModelsOf(st, actA) : (st.models || []); var mdlCountTxt = _effMdlChip.length ? ('模型 ' + _effMdlChip.length + ' 个') : (((actA && actA.modelsFilteredDeleted) || st.modelsFilteredDeleted) ? '模型均已删除' : '待拉取模型');
  var accessChipTxt = keyShort + ' · ' + mdlCountTxt;
  var accessChipCls = rawKeys0.length ? 'det-fold-chip' : 'det-fold-chip warn';

  var titleDisp = esc(st.name) + (isMulti ? (' · ' + esc(actA.label || '主号')) : '');
  var navBal = (isMulti ? (esc(actA.label || '主号') + ' · ') : '') + (_dualPtsDet != null && _dualPtsDet > 0 && (d.balance == null || Number(d.balance) <= 0.0001) ? _dualPtsStr : (d.balance == null ? '—' : fmtMoney(st, d.balance)));
  var refBusy = !!(st.state === 'loading' || refreshOneRunningFor(st));
  var connBusy = !!connSingleRunningFor(st);
  var _updSubInHero = (note && /^更新于\s/.test(note)) ? (' · ' + note) : '';
  if (_updSubInHero) note = '';

  /* 1-tap 快捷操作条：高频动作一步直达，无需反复展开二级菜单 */
  var _qKeySvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"/><path d="M21 2l-9.6 9.6"/><path d="M15.5 7.5l3 3L22 7l-3-3"/></svg>';
  var _qMdlSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>';
  var _qCkSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><path d="M9 14l2 2 4-4"/></svg>';
  var _qKeepSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
  var _qKeyAct = rawKeys0.length ? ('copyStationKey(\'' + escJs(st.id) + '\')') : ('openKeyEdit(\'' + escJs(st.id) + '\')');
  var _qKeyTxt = rawKeys0.length ? '复制密钥' : '配置密钥';
  var _qMdlAct = (_effMdlChip.length || (actA && actA.modelsFilteredDeleted) || st.modelsFilteredDeleted)
    ? ('openModels(\'' + escJs(st.id) + '\')')
    : ('pullModelsOne(\'' + escJs(st.id) + '\')');
  var _qMdlTxt = _effMdlChip.length ? ('模型 ' + _effMdlChip.length) : '拉取模型';
  var _qKeepAct = (st.webLogin || st.type === 'newapi' || (cred0 && cred0.token))
    ? ('openPwEdit(\'' + escJs(st.id) + '\')')
    : ('openEdit(\'' + escJs(st.id) + '\')');
  var _qKeepTxt = (st.webLogin || st.type === 'newapi' || (cred0 && cred0.token)) ? '保活重登' : '站点配置';
  var quickOpsHtml = '<div class="det-qops" id="detailQuickOps">' +
    '<button type="button" class="det-qop" onclick="' + _qKeyAct + '">' + _qKeySvg + '<span>' + _qKeyTxt + '</span></button>' +
    '<button type="button" class="det-qop" onclick="' + _qMdlAct + '">' + _qMdlSvg + '<span>' + esc(_qMdlTxt) + '</span></button>' +
    '<button type="button" class="det-qop' + (moreWarn ? ' warn' : '') + '" onclick="openCkCfg(\'' + escJs(st.id) + '\')">' + _qCkSvg + '<span>' + (moreWarn ? '签到修复' : '签到设置') + '</span></button>' +
    '<button type="button" class="det-qop" onclick="' + _qKeepAct + '">' + _qKeepSvg + '<span>' + _qKeepTxt + '</span></button>' +
  '</div>';

  return '<header class="detail-topbar det-v23-topbar" id="detailTopbar">' +
      '<button class="nav-btn back" onclick="goHome()" aria-label="返回">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>' +
        '<span>返回</span></button>' +
      '<div class="topbar-mid"><div class="detail-title-line"><span class="site-name" title="' + titleDisp + '">' + titleDisp + '</span>' +
        (pagerText ? '<span class="detail-pager">' + pagerText + '</span>' : '') + '</div>' +
        '<div class="detail-nav-bal">' + navBal + '</div></div>' +
      '<button class="nav-btn det-op-btn" onclick="openDetailMenu(\'' + escJs(st.id) + '\')" aria-label="更多操作">操作</button>' +
    '</header>' +
    '<div class="wrap det-v23-wrap det-s5-wrap" id="detailWrap">' +
      dProgHtml +
      '<section class="card hero-card det-v23-hero det-s5-hero" id="detailHero">' + ((window.YouthMotion && typeof window.YouthMotion.heroAuraHtml === 'function') ? window.YouthMotion.heroAuraHtml(true) : '') +
        '<div class="det-v23-hero-head">' +
          '<div class="balance-label lab" id="detailBalLabel">' + ((_dualPtsDet != null && _dualPtsDet > 0 && (d.balance == null || Number(d.balance) <= 0.0001)) ? '当前可用积分' : (d.balFromKey ? '密钥可用额度' : '账户可用余额')) + esc(_updSubInHero) + '</div>' +
          '<button type="button" class="' + heroPillCls + '" id="detailSiteTag" onclick="toggleDetailFold(\'' + escJs(st.id) + '\',\'status\')"><i class="det-pill-dot"></i><span>' + esc(heroPillTxt) + '</span></button>' +
        '</div>' +
        '<div id="detailBalWrap" class="det-v23-bal">' + balHtml + '</div>' +
        '<div id="detailHeroMeta">' + heroMetaHtml + '</div>' +
        '<div id="detailHeroUrlRow">' + heroUrlRowHtml + '</div>' +
        '<div class="det-hero-pills" id="detailHeroPills">' + heroChipsHtml + '</div>' +
      '</section>' +
      '<div id="detailAcctWrap">' + acctStripHtml + '</div>' +
      quickOpsHtml +
      '<div id="detailBanner">' + bannerHtml + '</div>' +
      '<div class="det-s5-group" id="detailFoldGroup">' +
      '<div class="detail-more-card det-v23-fold det-s5-fold' + (usageOpen ? ' open' : '') + '" id="detailUsageCard" data-fold="usage">' +
        '<button type="button" class="detail-more-head" aria-expanded="' + (usageOpen ? 'true' : 'false') + '" onclick="toggleDetailFold(\'' + escJs(st.id) + '\',\'usage\')">' +
          '<span class="det-fold-left"><span class="k">用量</span><span class="' + usageChipCls + '" id="detailUsageChip">' + esc(usageChipTxt) + '</span></span>' +
          detFoldChevSvg +
        '</button>' +
        '<div class="msf-drawer"><div class="msf-drawer-inner"><div class="detail-more-body det-usage-inner">' +
          '<div id="detailGridWrap">' + grid + '</div>' +
          '<div class="det-usage-prop">' + propHtml + '</div>' +
          '<div id="detailTokWrap">' + tokSectionHtml + '</div>' +
        '</div></div></div>' +
      '</div>' +
      '<div class="detail-more-card det-v23-fold det-s5-fold' + (statusOpen ? ' open' : '') + '" id="detailStatusCard" data-fold="status">' +
        '<button type="button" class="detail-more-head" aria-expanded="' + (statusOpen ? 'true' : 'false') + '" onclick="toggleDetailFold(\'' + escJs(st.id) + '\',\'status\')">' +
          '<span class="det-fold-left"><span class="k">状态</span><span class="' + statusChipCls + '" id="detailStatusChip">' + esc(statusChipTxt) + '</span></span>' +
          detFoldChevSvg +
        '</button>' +
        '<div class="msf-drawer"><div class="msf-drawer-inner"><div class="detail-more-body">' +
          '<div class="det-usage-ro" id="detailRO">' + rowsRO + '</div>' +
        '</div></div></div>' +
      '</div>' +
      '<div class="detail-more-card det-v23-fold det-s5-fold' + (accessOpen ? ' open' : '') + '" id="detailAccessCard" data-fold="access">' +
        '<button type="button" class="detail-more-head" aria-expanded="' + (accessOpen ? 'true' : 'false') + '" onclick="toggleDetailFold(\'' + escJs(st.id) + '\',\'access\')">' +
          '<span class="det-fold-left"><span class="k">接入</span><span class="' + accessChipCls + ' mono" id="detailAccessChip">' + esc(accessChipTxt) + '</span></span>' +
          detFoldChevSvg +
        '</button>' +
        '<div class="msf-drawer"><div class="msf-drawer-inner"><div class="detail-more-body det-v23-cfg det-s5-access-body" id="detailCfg">' +
          rowsCfg +
        '</div></div></div>' +
      '</div>' +
      '<div class="detail-more-card det-v23-fold det-s5-fold' + (moreOpen ? ' open' : '') + '" id="detailMore" data-fold="more"' + (moreOpen ? '' : ' data-lazy="1"') + '>' +
        '<button type="button" class="detail-more-head" aria-expanded="' + (moreOpen ? 'true' : 'false') + '" onclick="toggleDetailFold(\'' + escJs(st.id) + '\',\'more\')">' +
          '<span class="det-fold-left"><span class="k">更多设置</span><span class="det-fold-chip' + (moreWarn ? ' warn' : '') + '" id="detailMoreChip">' + esc(moreSummary) + '</span></span>' +
          detFoldChevSvg +
        '</button>' +
        '<div class="msf-drawer"><div class="msf-drawer-inner"><div class="detail-more-body">' +
          (moreOpen ? (
          '<div id="detailMoreRows">' + rowsMore + '</div>' +
          '<div class="det-remark-card det-remark-inline" id="detailRemarkCard">' +
            '<div class="det-remark-head">' +
              '<span class="det-remark-title">📝 站点备注</span>' +
              '<div class="det-remark-ops">' +
                '<button type="button" id="detRemarkResetBtn" class="det-remark-op" style="' + ((typeof _remarkTagEditMode !== 'undefined' && _remarkTagEditMode) ? '' : 'display:none') + '" onclick="resetRemarkQuickTags(\'' + escJs(st.id) + '\')">恢复默认</button>' +
                '<button type="button" id="detRemarkAddToggleBtn" class="det-remark-op' + ((typeof _remarkTagAddOpen !== 'undefined' && _remarkTagAddOpen) ? ' on' : '') + '" onclick="toggleRemarkTagAddBox(\'' + escJs(st.id) + '\')">＋添加</button>' +
                '<button type="button" id="detRemarkEditBtn" class="det-remark-op' + ((typeof _remarkTagEditMode !== 'undefined' && _remarkTagEditMode) ? ' on' : '') + '" onclick="toggleRemarkTagEditMode(\'' + escJs(st.id) + '\')">' + ((typeof _remarkTagEditMode !== 'undefined' && _remarkTagEditMode) ? '完成' : '管理') + '</button>' +
              '</div>' +
            '</div>' +
            '<div class="det-remark-tags" id="detRemarkTags">' + (typeof buildRemarkTagsInnerHtml === 'function' ? buildRemarkTagsInnerHtml(st.id) : '') + '</div>' +
            '<div class="det-remark-add-row' + ((typeof _remarkTagAddOpen !== 'undefined' && _remarkTagAddOpen) ? ' show' : '') + '" id="detRemarkAddRow">' +
              '<input id="detRemarkNewTagInp" class="det-remark-add-inp" type="text" maxlength="16" placeholder="输入自定义标签，如：主力、低延迟…" aria-label="新增自定义备注标签" onkeydown="if(event.key===\'Enter\'){event.preventDefault();addRemarkQuickTag(\'' + escJs(st.id) + '\');}">' +
              '<button type="button" class="det-remark-add-btn" onclick="addRemarkQuickTag(\'' + escJs(st.id) + '\')">添加</button>' +
              '<button type="button" class="det-remark-add-cancel" onclick="toggleRemarkTagAddBox(\'' + escJs(st.id) + '\',false)">取消</button>' +
            '</div>' +
            '<input id="detRemarkInp" class="det-remark-inp" type="text" maxlength="120" value="' + esc(st.remark || '') + '" placeholder="记录赠送 / 充值 / 活动信息，回车或离开自动保存…" aria-label="站点备注" onblur="saveStationRemark(\'' + escJs(st.id) + '\',this.value)" onkeydown="if(event.key===\'Enter\'){event.preventDefault();this.blur();}">' +
          '</div>' +
          '<div class="det-remark-card det-remark-inline det-hdr-card" id="detailHeadersCard">' +
            '<div class="det-remark-head">' +
              '<span class="det-remark-title">🧩 自定义请求头</span>' +
              '<div class="det-remark-ops">' +
                '<button type="button" id="detHdrPresetBtn" class="det-remark-op' + ((typeof _detHdrPresetOpen !== 'undefined' && _detHdrPresetOpen) ? ' on' : '') + '" onclick="toggleDetailHeaderPresets(\'' + escJs(st.id) + '\')">' + ((typeof _detHdrPresetOpen !== 'undefined' && _detHdrPresetOpen) ? '预设 ▴' : '预设 ▾') + '</button>' +
                '<button type="button" class="det-remark-op" onclick="clearDetailCustomHeaders(\'' + escJs(st.id) + '\')">清空</button>' +
                '<button type="button" class="det-remark-op on" onclick="saveDetailCustomHeaders(\'' + escJs(st.id) + '\')">保存</button>' +
              '</div>' +
            '</div>' +
            '<div class="det-hdr-preset-panel' + ((typeof _detHdrPresetOpen !== 'undefined' && _detHdrPresetOpen) ? ' show' : '') + '" id="detHdrPresetPanel">' + (typeof buildDetailHeaderPresetsHtml === 'function' ? buildDetailHeaderPresetsHtml(st.id) : '') + '</div>' +
            '<textarea id="detCustomHeadersInp" class="det-hdr-inp mono" rows="3" placeholder=\'{"User-Agent":"claude-cli/2.1.358 (external, cli)"}\' aria-label="自定义请求头 JSON" onblur="saveDetailCustomHeaders(\'' + escJs(st.id) + '\',true)">' + esc(typeof formatDetailHeadersJson === 'function' ? formatDetailHeadersJson(st) : '') + '</textarea>' +
          '</div>') : '') +
        '</div></div></div>' +
      '</div>' +
      '</div>' +
      '<div id="detailNotes">' + (note ? '<div class="demo-note">' + esc(note) + '</div>' : '') + extraNotes + '</div>' +
    '</div>' +
    '<div class="detail-dock actions det-dock-c" id="detailDock">' +
      '<button class="dock-btn det-dock-round btn btn-ghost" onclick="refreshOne(\'' + escJs(st.id) + '\')"' +
        (refBusy ? ' disabled' : '') + '>' +
        (refBusy ? '<i class="mini-spin dock-spin"></i><span>刷新中</span>' : (_dockRefreshSvg + '<span>刷新</span>')) + '</button>' +
      '<button class="dock-btn det-dock-round btn ' + (connBusy ? 'warn' : 'btn-ghost') + (isUsageOff ? ' is-disabled' : '') + '" onclick="' + (connBusy ? 'stopOneConn' : 'testOneConn') + '(\'' + escJs(st.id) + '\')">' +
        (isUsageOff ? (_dockPulseSvg + '<span>已停</span>') : (connBusy ? '<i class="mini-spin dock-spin"></i><span>停止</span>' : (_dockPulseSvg + '<span>检测</span>'))) + '</button>' +
      mainBtn +
    '</div>';
}

/* ================= 站点页原地「整理」管理与内联编辑（零二级弹窗） ================= */
var manageMode = false;
var editingManageId = null;
var dragSortActive = false;
var sortState = { by: null, dir: -1 }; /* by: 'amount'|'time'|null, dir: -1 desc | 1 asc */

function buildManageRow(st, idx) {
  var d = effData(st);
  var balTxt = d.balance == null ? '待接入' : fmtMoney(st, d.balance);
  var isEditing = editingManageId === st.id;
  var ckOn = !isCheckinDisabled(st);
  var editHtml = '';
  if (isEditing) {
    var curUrl = st.webUrl || st.siteUrl || '';
    editHtml = '<div class="mg-edit-box" onclick="event.stopPropagation()">' +
      '<div class="mg-edit-grid">' +
        '<div class="mg-edit-field">' +
          '<span class="mg-edit-lbl">站名</span>' +
          '<input type="text" class="mg-edit-inp" id="mgEditName_' + esc(st.id) + '" value="' + esc(st.name || '') + '" placeholder="站点名称" onkeydown="if(event.key===\'Enter\')saveInlineEdit(\'' + escJs(st.id) + '\')">' +
        '</div>' +
        '<div class="mg-edit-field">' +
          '<span class="mg-edit-lbl">网址</span>' +
          '<input type="url" class="mg-edit-inp mono" id="mgEditUrl_' + esc(st.id) + '" value="' + esc(curUrl) + '" placeholder="https://example.com" onkeydown="if(event.key===\'Enter\')saveInlineEdit(\'' + escJs(st.id) + '\')">' +
        '</div>' +
        '<div class="mg-edit-field">' +
          '<span class="mg-edit-lbl">备注</span>' +
          '<input type="text" class="mg-edit-inp" id="mgEditRemark_' + esc(st.id) + '" maxlength="120" value="' + esc(st.remark || '') + '" placeholder="赠送 / 充值 / 活动备注（选填）" onkeydown="if(event.key===\'Enter\')saveInlineEdit(\'' + escJs(st.id) + '\')">' +
        '</div>' +
      '</div>' +
      '<div class="mg-edit-foot">' +
        '<div class="mg-edit-left">' +
          '<button type="button" class="mg-chip-btn' + (ckOn ? ' on' : '') + '" id="mgEditCk_' + esc(st.id) + '" data-ck="' + (ckOn ? '1' : '0') + '" onclick="toggleInlineCkEdit(\'' + escJs(st.id) + '\')">' +
            (ckOn ? '支持签到' : '无需签到') +
          '</button>' +
          (idx > 0 ? '<button type="button" class="mg-chip-btn" onclick="moveStationTop(\'' + escJs(st.id) + '\')">置顶</button>' : '') +
        '</div>' +
        '<div class="mg-edit-acts">' +
          '<button type="button" class="mg-act-cancel" onclick="cancelInlineEdit()">取消</button>' +
          '<button type="button" class="mg-act-save" onclick="saveInlineEdit(\'' + escJs(st.id) + '\')">保存</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }
  return '<div class="mg-row-wrap' + (isEditing ? ' editing' : '') + '" data-stid="' + esc(st.id) + '">' +
    '<div class="mg-row">' +
      '<button type="button" class="mini-del-ico" aria-label="删除站点" onclick="event.stopPropagation();askDelete(\'' + escJs(st.id) + '\')">−</button>' +
      '<div class="m-main" onclick="toggleInlineEdit(\'' + escJs(st.id) + '\')">' +
        '<div class="m-name">' + esc(st.name) + '</div>' +
        '<div class="m-status">' + esc(balTxt) + ' · ' + esc(hostOf(st.siteUrl)) + (ensureAccounts(st).length > 1 ? (' · ' + ensureAccounts(st).length + '号') : '') + '</div>' +
      '</div>' +
      '<button type="button" class="mg-edit-btn' + (isEditing ? ' on' : '') + '" onclick="event.stopPropagation();toggleInlineEdit(\'' + escJs(st.id) + '\')">' + (isEditing ? '收起' : '修改') + '</button>' +
      '<div class="drag-handle" aria-label="拖动排序">' + GRIP_SVG + '</div>' +
    '</div>' +
    editHtml +
  '</div>';
}

function toggleInlineEdit(id) {
  doHaptic('tap');
  editingManageId = (editingManageId === id) ? null : id;
  renderManageHost(true);
  if (editingManageId) {
    setTimeout(function () {
      var inp = document.getElementById('mgEditName_' + editingManageId);
      if (inp) {
        try { inp.focus(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:2869', e); }
        try { inp.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('02:2870', e2); }
      }
    }, 40);
  }
}

function cancelInlineEdit() {
  editingManageId = null;
  renderManageHost(true);
}

function toggleInlineCkEdit(id) {
  var btn = document.getElementById('mgEditCk_' + id);
  if (!btn) return;
  var nextOn = btn.getAttribute('data-ck') !== '1';
  btn.setAttribute('data-ck', nextOn ? '1' : '0');
  btn.classList.toggle('on', nextOn);
  btn.textContent = nextOn ? '支持签到' : '无需签到';
}

function saveInlineEdit(id) {
  var st = byId(id);
  if (!st) return;
  var nameEl = document.getElementById('mgEditName_' + id);
  var urlEl = document.getElementById('mgEditUrl_' + id);
  var remarkEl = document.getElementById('mgEditRemark_' + id);
  var ckEl = document.getElementById('mgEditCk_' + id);
  var name = nameEl ? nameEl.value.trim() : '';
  var url = urlEl ? urlEl.value.trim() : '';
  if (!name) { tipMsg('请填写站名'); if (nameEl) try { nameEl.focus(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:2899', e); } return; }
  if (!url) { tipMsg('请填写站点网址'); if (urlEl) try { urlEl.focus(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:2900', e); } return; }
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  var fullUrl = upHttps(url.replace(/\/+$/, ''));
  var normOrigin = originOf(fullUrl);
  if (!normOrigin || !/^https?:\/\/[^/\s]+/i.test(normOrigin)) {
    tipMsg('网址格式无效');
    if (urlEl) try { urlEl.focus(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:2906', e); }
    return;
  }
  var webUrl = (fullUrl !== normOrigin) ? fullUrl : null;
  var oldOrigin = originOf(st.siteUrl);
  var oldEffBase = effApiBase(st);
  var originChanged = oldOrigin !== normOrigin;
  var prevSnap = {
    name: st.name, siteUrl: st.siteUrl, webUrl: st.webUrl,
    checkin: st.checkin, checkinDisabled: !!st.checkinDisabled, remark: st.remark || null
  };
  st.name = name;
  st.siteUrl = normOrigin;
  st.webUrl = webUrl;
  if (remarkEl) {
    var cleanRm = normalizeRemark(remarkEl.value);
    if (cleanRm) st.remark = cleanRm; else delete st.remark;
  }
  if (ckEl) {
    var wantCk = ckEl.getAttribute('data-ck') === '1';
    st.checkinDisabled = !wantCk;
    if (wantCk && st.checkin === 'none') {
      st.checkin = stationConnected(st) ? 'todo' : 'pending';
      ensureAccounts(st).forEach(function (a) { if (a.checkin === 'none') a.checkin = acctConnected(st, a) ? 'todo' : 'pending'; });
    } else if (!wantCk) {
      st.checkin = 'none';
      delete st.ckTriggerDiag;
      ensureAccounts(st).forEach(function (a) { a.checkin = 'none'; delete a.ckTriggerDiag; });
    }
  }
  if (originChanged || effApiBase(st) !== oldEffBase) {
    resetStationSourceCaches(st, originChanged);
  }
  if (!saveStations('now')) {
    st.name = prevSnap.name;
    st.siteUrl = prevSnap.siteUrl;
    st.webUrl = prevSnap.webUrl;
    st.checkin = prevSnap.checkin;
    st.checkinDisabled = prevSnap.checkinDisabled;
    if (prevSnap.remark) st.remark = prevSnap.remark; else delete st.remark;
    tipMsg('保存失败 · 请检查本地存储空间后重试');
    return;
  }
  editingManageId = null;
  renderManageHost(true);
  tipMsg('已保存修改');
}
function resetStationSourceCaches(st, clearBalance) {
  if (!st) return;
  st.models = null; st.testModel = null; st.testModelStale = null; st.testModelPendingVerify = false;
  st.lastOkModel = null; st.probeShape = null; st.probeDialect = null; st.probePath = null;
  st.probeStream = false; st.probeCompat = null; st.probeUa = null; st.probeCache = null;
  st.probeBase = null; st.probeBaseFor = null; st._modelVerifyMap = null;
  if (clearBalance) { st.live = null; st.state = 'idle'; st.adapterResolved = null; st.transportResolved = null; }
  syncActiveToAccount(st);
  ensureAccounts(st).forEach(function (a) {
    a.models = null; a.testModel = null; a.testModelStale = null; a.testModelPendingVerify = false; a._selVer = (Number(a._selVer) || 0) + 1;
    if (clearBalance) { a.live = null; a.state = 'idle'; }
    var vr = makeAcctRunner(st, a); vr.models = null; vr.testModel = null; vr.testModelStale = null; vr.testModelPendingVerify = false;
    if (clearBalance) { vr.live = null; vr.state = 'idle'; }
    if (typeof invalidateKeyState === 'function') invalidateKeyState(vr);
    commitAcctRunner(vr, { forceTestModel: true, allowOriginChange: true });
  });
  hydrateAccountToStation(st, activeAcctOf(st));
  if (typeof invalidateKeyState === 'function') invalidateKeyState(st);
}

function moveStationTop(id) {
  var idx = stationIndexById(id);
  if (idx <= 0) return;
  var item = stations.splice(idx, 1)[0];
  stations.unshift(item);
  sortState.by = null;
  editingManageId = null;
  saveStations();
  renderManageHost(true);
  tipMsg('已置顶「' + item.name + '」');
}

function renderManageHost(forceDom, skipFlip) {
  if (!manageMode) return;
  if (!forceDom && editingManageId && document.activeElement &&
      document.activeElement.closest && document.activeElement.closest('.mg-edit-box')) {
    return;
  }
  var root = document.getElementById('pagesRoot');
  if (!root) return;
  var ovWrapOld = document.getElementById('overviewWrap');
  var savedScroll = ovWrapOld ? ovWrapOld.scrollTop : 0;
  morphHtmlInPlace(root, buildOverview(), {
    listSelector: '.mg-row-wrap, .mini, .ov-cat-card', animateRemove: true,
    flipSelector: skipFlip ? '' : '.mg-row-wrap[data-stid], .mini[data-stid]'
  });
  var ovWrapNew = document.getElementById('overviewWrap');
  if (ovWrapNew && savedScroll > 0) {
    ovWrapNew.scrollTop = savedScroll;
    var obar = document.getElementById('ovTopbar');
    if (obar) obar.classList.toggle('scrolled', savedScroll > 44);
  }
  var ovEl = document.getElementById('page-0');
  if (ovEl) {
    pageEls[0] = ovEl;
    setFinal(ovEl);
  }
  minis = Array.prototype.slice.call(root.querySelectorAll('.mini'));
  syncOvRefreshProg();
}

function sortStationsBy(by) {
  if (sortState.by === by) sortState.dir = -sortState.dir;
  else { sortState.by = by; sortState.dir = -1; } /* 默认降序：金额大在前 / 最新加入在前 */
  var dir = sortState.dir;
  editingManageId = null;

  stations.sort(function (a, b) {
    if (by === 'amount') {
      var ca = dispCur(a), cb = dispCur(b);
      var ba = (ca.points || ca.tokens) ? null : ((typeof stationTotalBalanceOf === 'function') ? stationTotalBalanceOf(a).balance : effData(a).balance);
      var bb = (cb.points || cb.tokens) ? null : ((typeof stationTotalBalanceOf === 'function') ? stationTotalBalanceOf(b).balance : effData(b).balance);
      if (ba == null && bb == null) return 0;
      if (ba == null) return 1;
      if (bb == null) return -1;
      /* F-07 修复：不跨币种猜汇率排序，人民币站成组排在美元站之后，组内按原币种金额 */
      var aCny = (a.voCurrency && String(a.voCurrency).toUpperCase() === 'CNY') ? 1 : 0;
      var bCny = (b.voCurrency && String(b.voCurrency).toUpperCase() === 'CNY') ? 1 : 0;
      if (aCny !== bCny) return aCny - bCny;
      return (ba - bb) * dir;
    }
    var ta = Number(a.addedAt) || 0, tb = Number(b.addedAt) || 0;
    return (ta - tb) * dir;
  });
  saveStations();
  renderManageHost(true);

  tipMsg(by === 'amount'
    ? (dir < 0 ? '已按余额从大到小排序' : '已按余额从小到大排序')
    : (dir < 0 ? '已按加入时间从新到旧排序' : '已按加入时间从早到晚排序'));
}

function toggleManage() {
  manageMode = !manageMode;
  if (!manageMode) editingManageId = null;
  document.body.classList.toggle('manage-open', manageMode);
  if (typeof setDragSortListeners === 'function') setDragSortListeners(manageMode);
  if (manageMode) {
    layerPush('manage');
    renderManageHost(true);

  } else {
    layerPop('manage');
    var root = document.getElementById('pagesRoot');
    var ovWrapOld = document.getElementById('overviewWrap');
    var savedScroll = ovWrapOld ? ovWrapOld.scrollTop : 0;
    if (root) {
      morphHtmlInPlace(root, buildOverview(), {
        listSelector: '.mg-row-wrap, .mini, .ov-cat-card', animateRemove: false,
        flipSelector: '.mini[data-stid]'
      });
      var ovWrapNew = document.getElementById('overviewWrap');
      if (ovWrapNew && savedScroll > 0) {
        ovWrapNew.scrollTop = savedScroll;
        var obar = document.getElementById('ovTopbar');
        if (obar) obar.classList.toggle('scrolled', savedScroll > 44);
      }
      var ovEl = document.getElementById('page-0');
      if (ovEl) {
        pageEls[0] = ovEl;
        setFinal(ovEl);
      }
      minis = Array.prototype.slice.call(root.querySelectorAll('.mini'));
      _lastOvHtml = null; _lastOvSig = '';
      if (typeof armOvVirtual === 'function') armOvVirtual();
      syncSegThumb(false);
      syncOvRefreshProg();
    }
  }
}
function enterManage() { if (!manageMode) toggleManage(); }

/* 站点页原地拖动排序引擎（支持触摸 + 鼠标，越过中线 60fps FLIP 让位并落盘） */
(function bindDragSort() {
  var ds = null;
  function startSort(e, clientY, touchId) {
    if (!manageMode || ds) return false;
    var row = e.target && e.target.closest ? e.target.closest('#stationListBox .mg-row-wrap') : null;
    if (!row || e.target.closest('.mini-del-ico') || e.target.closest('.mg-edit-btn') || e.target.closest('.mg-edit-box')) return false;
    if (editingManageId) {
      var openBox = document.querySelector('#stationListBox .mg-edit-box');
      if (openBox) openBox.style.display = 'none';
      editingManageId = null;
    }
    var listBox = document.getElementById('stationListBox');
    if (!listBox) return false;
    if (listBox.querySelectorAll('.mg-row-wrap').length < 2) return false;
    if (window.MirrorUpdates) MirrorUpdates.finish();
    dragSortActive = true;
    ds = { row: row, listBox: listBox, touchId: touchId, startY: clientY, lastY: clientY, lastT: Date.now(), vy: 0, offsetY: 0, moved: false,
      originalRows: Array.prototype.slice.call(listBox.children) };
    row.classList.add('dragging-row');
    return true;
  }
  function moveSort(clientY) {
    if (!ds) return;
    var nowMs = Date.now();
    var dt = Math.max(8, nowMs - ds.lastT);
    ds.vy = ((clientY - ds.lastY) / dt) * 1000;
    ds.lastY = clientY;
    ds.lastT = nowMs;
    var dy = clientY - ds.startY;
    if (Math.abs(dy) > 3) ds.moved = true;
    ds.offsetY = dy;
    ds.row.style.transform = 'translate3d(0, ' + dy + 'px, 0) scale(' + dragScale() + ')';

    var rowTop = ds.row.offsetTop;
    var centerY = rowTop + ds.row.offsetHeight / 2 + dy;
    var siblings = Array.prototype.slice.call(ds.listBox.querySelectorAll('.mg-row-wrap'));
    var idx = siblings.indexOf(ds.row);

    function animateSwap(targetRow, insertBefore) {
      if (insertBefore) ds.listBox.insertBefore(ds.row, targetRow);
      else ds.listBox.insertBefore(ds.row, targetRow.nextSibling);
      var shift = rowTop - ds.row.offsetTop;
      ds.startY -= shift; ds.offsetY += shift;
      if (window.MirrorUpdates) MirrorUpdates.moveRow(targetRow, -shift);
      ds.row.style.transform = 'translate3d(0, ' + ds.offsetY + 'px, 0) scale(' + dragScale() + ')';
    }
    if (idx > 0) {
      var prev = siblings[idx - 1];
      if (centerY < prev.offsetTop + prev.offsetHeight * 0.55) { animateSwap(prev, true); return; }
    }
    if (idx < siblings.length - 1) {
      var next = siblings[idx + 1];
      if (centerY > next.offsetTop + next.offsetHeight * 0.45) { animateSwap(next, false); return; }
    }
  }
  function dragScale() {
    return reduceMotion.matches || fxMode === 'simple' ? 1 : (fxMode === 'soft' ? 1.008 : 1.028);
  }
  function endSort(e) {
    if (!ds) return;
    if (e && e.type === 'mouseup' && (e.button !== 0 || ds.touchId != null)) return;
    var cancelled = !e || e.type === 'touchcancel' || e.type === 'blur';
    // Only the initiating finger may finish the sort. Do not replay the same
    // final coordinate: FLIP's visual transform is not a new layout position.
    if (e && (e.type === 'touchend' || e.type === 'touchcancel')) {
      var changed = e.changedTouches || [], ownsTouch = false, finalY = ds.lastY;
      for (var ti = 0; ti < changed.length; ti++) {
        if (changed[ti].identifier === ds.touchId) { ownsTouch = true; finalY = changed[ti].clientY; break; }
      }
      if (!ownsTouch) return;
      if (e.type === 'touchend' && Math.abs(finalY - ds.lastY) > 1) moveSort(finalY);
    }
    var d = ds; ds = null;
    if (cancelled) {
      if (window.MirrorUpdates) MirrorUpdates.finish();
      d.originalRows.forEach(function (row) {
        if (row.parentNode === d.listBox) d.listBox.appendChild(row);
      });
    }
    d.row.classList.remove('dragging-row');
    d.row.style.transition = '';
    d.row.style.transform = '';
    if (!cancelled && d.moved && window.MirrorUpdates) {
      var vy = Date.now() - d.lastT < 90 ? d.vy : 0;
      MirrorUpdates.moveRow(d.row, d.offsetY, {scale:dragScale(), velocity:vy});
    }
    if (!cancelled && d.moved) {
      sortState.by = null;
      var newOrderIds = Array.prototype.map.call(
        d.listBox.querySelectorAll('.mg-row-wrap[data-stid]'),
        function (el) { return el.getAttribute('data-stid'); }
      );
      var map = {};
      stations.forEach(function (s) { map[s.id] = s; });
      var reordered = [];
      newOrderIds.forEach(function (id) { if (map[id]) { reordered.push(map[id]); delete map[id]; } });
      Object.keys(map).forEach(function (id) { reordered.push(map[id]); });
      if (reordered.length === stations.length) {
        stations = reordered;
        saveStations();
      }
      Array.prototype.forEach.call(document.querySelectorAll('.sort-pill.on'), function (b) { b.classList.remove('on'); });
    }
    dragSortActive = false;
  }
  var _dsBound = false;
  function onDsTouchStart(e) {
    if (e.touches.length !== 1) return;
    if (e.target && e.target.closest && e.target.closest('#stationListBox .drag-handle')) {
      if (startSort(e, e.touches[0].clientY, e.touches[0].identifier) && e.cancelable) e.preventDefault();
    }
  }
  function onDsTouchMove(e) {
    if (!ds || e.touches.length !== 1 || e.touches[0].identifier !== ds.touchId) return;
    if (e.cancelable) e.preventDefault();
    moveSort(e.touches[0].clientY);
  }
  function onDsTouchCancel(e) {
    if (!ds || !e.changedTouches) return;
    for (var i = 0; i < e.changedTouches.length; i++) {
      if (e.changedTouches[i].identifier === ds.touchId) { endSort(e); return; }
    }
  }
  function onDsMouseDown(e) {
    if (e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest('#stationListBox .drag-handle')) {
      if (startSort(e, e.clientY)) e.preventDefault();
    }
  }
  function onDsMouseMove(e) { if (ds && ds.touchId == null) moveSort(e.clientY); }
  window.setDragSortListeners = function (on) {
    if (on && !_dsBound) {
      _dsBound = true;
      document.addEventListener('touchstart', onDsTouchStart, { passive: false });
      document.addEventListener('touchmove', onDsTouchMove, { passive: false });
      document.addEventListener('touchend', endSort, { passive: true });
      document.addEventListener('touchcancel', onDsTouchCancel, { passive: true });
      document.addEventListener('mousedown', onDsMouseDown);
      document.addEventListener('mousemove', onDsMouseMove);
      document.addEventListener('mouseup', endSort);
      window.addEventListener('blur', endSort);
    } else if (!on && _dsBound) {
      _dsBound = false;
      endSort();
      document.removeEventListener('touchstart', onDsTouchStart, { passive: false });
      document.removeEventListener('touchmove', onDsTouchMove, { passive: false });
      document.removeEventListener('touchend', endSort, { passive: true });
      document.removeEventListener('touchcancel', onDsTouchCancel, { passive: true });
      document.removeEventListener('mousedown', onDsMouseDown);
      document.removeEventListener('mousemove', onDsMouseMove);
      document.removeEventListener('mouseup', endSort);
      window.removeEventListener('blur', endSort);
    }
  };
})();

/* ================= 渲染与原地同步（单实例详情 + 零闪烁 + 数字滚入动画） ================= */
var pageEls = [];
var minis = [];
var current = 0;

function renderDetailHost(idx, animateNums) {
  var host = document.getElementById('detailHost');
  if (!host) return;
  var st = stations[idx - 1];
  if (!st) return;
  var _prevStid = host.getAttribute('data-stid');
  host.setAttribute('data-stid', st.id);
  var _detHtml = buildDetailInner(st);
  if (_prevStid === st.id && host.firstChild) {
    morphHtmlInPlace(host, _detHtml, {
      listSelector: '.acct-pill, .kv, .tok-box', animateRemove: false
    });
  } else {
    /* 120Hz 切站零闪白：复用常驻 #detailTopbar 与 #detailDock 液态玻璃宿主，
       只原地更新顶栏/底栏按钮与文案、仅替换 #detailWrap 滚动内容，避免 backdrop-filter 重建抖动 */
    var oldTop = host.querySelector('#detailTopbar');
    var oldWrap = host.querySelector('#detailWrap');
    var oldDock = host.querySelector('#detailDock');
    if (oldTop && oldWrap && oldDock) {
      var tmp = document.createElement('div');
      tmp.innerHTML = _detHtml;
      var newTop = tmp.querySelector('#detailTopbar');
      var newWrap = tmp.querySelector('#detailWrap');
      var newDock = tmp.querySelector('#detailDock');
      if (newTop && newWrap && newDock) {
        if (oldTop.innerHTML !== newTop.innerHTML) oldTop.innerHTML = newTop.innerHTML;
        oldWrap.innerHTML = newWrap.innerHTML;
        oldWrap.scrollTop = 0;
        var bO = oldDock.querySelectorAll('button'), bN = newDock.querySelectorAll('button');
        if (bO.length === bN.length && bO.length > 0) {
          for (var bi = 0; bi < bO.length; bi++) {
            if (bO[bi].className !== bN[bi].className) bO[bi].className = bN[bi].className;
            if (bO[bi].disabled !== bN[bi].disabled) bO[bi].disabled = bN[bi].disabled;
            var ocN = bN[bi].getAttribute('onclick');
            if (ocN !== bO[bi].getAttribute('onclick')) {
              if (ocN != null) bO[bi].setAttribute('onclick', ocN); else bO[bi].removeAttribute('onclick');
            }
            if (bO[bi].innerHTML !== bN[bi].innerHTML) bO[bi].innerHTML = bN[bi].innerHTML;
          }
        } else {
          oldDock.innerHTML = newDock.innerHTML;
        }
        setFinal(host);
        return;
      }
    }
    host.innerHTML = _detHtml;
    var _dw = document.getElementById('detailWrap');
    if (_dw) _dw.scrollTop = 0;
  }
  setFinal(host);
}

function syncDetailInPlace(id) {
  var host = document.getElementById('detailHost');
  var st = byId(id);
  if (!host || !st || host.getAttribute('data-stid') !== st.id || !host.classList.contains('active')) return false;
  var wrap = document.getElementById('detailWrap');
  if (!wrap) return false;
  var savedScroll = wrap.scrollTop;
  var tmp = document.createElement('div');
  tmp.innerHTML = buildDetailInner(st);
  var snO = host.querySelector('.detail-topbar .site-name'), snN = tmp.querySelector('.detail-topbar .site-name');
  if (snO && snN && snO.textContent !== snN.textContent) {
    snO.textContent = snN.textContent;
    snO.title = snN.title;
  }
  var nbO = host.querySelector('.detail-nav-bal'), nbN = tmp.querySelector('.detail-nav-bal');
  if (nbO && nbN && nbO.textContent !== nbN.textContent) nbO.textContent = nbN.textContent;
  var stripO = host.querySelector('#detailAcctStrip');
  var stripN = tmp.querySelector('#detailAcctStrip');
  var sigO = stripO ? Array.prototype.map.call(stripO.querySelectorAll('.acct-pill[data-aid]'), function (b) { return b.getAttribute('data-aid'); }).join(',') : '';
  var sigN = stripN ? Array.prototype.map.call(stripN.querySelectorAll('.acct-pill[data-aid]'), function (b) { return b.getAttribute('data-aid'); }).join(',') : '';
  if (stripO && stripN && sigO === sigN && sigO !== '') {
    var pillsN = stripN.querySelectorAll('.acct-pill[data-aid]');
    Array.prototype.forEach.call(stripO.querySelectorAll('.acct-pill[data-aid]'), function (bo, pi) {
      var bn = pillsN[pi];
      if (!bn) return;
      var wasOn = bo.classList.contains('on');
      var nowOn = bn.classList.contains('on');
      bo.classList.toggle('on', nowOn);
      var dO = bo.querySelector('.ap-dot'), dN = bn.querySelector('.ap-dot');
      if (dO && dN && dO.className !== dN.className) dO.className = dN.className;
      var tO = bo.querySelector('.ap-tx'), tN = bn.querySelector('.ap-tx');
      if (tO && tN && tO.textContent !== tN.textContent) tO.textContent = tN.textContent;
      if (!wasOn && nowOn && stripO) {
        try {
          var targetLeft = Math.max(0, bo.offsetLeft - (stripO.clientWidth - bo.offsetWidth) / 2);
          if (typeof stripO.scrollTo === 'function') {
            stripO.scrollTo({ left: targetLeft, behavior: 'auto' });
          } else {
            stripO.scrollLeft = targetLeft;
          }
        } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:3368', e); }
      }
    });
  } else {
    var awO = document.getElementById('detailAcctWrap'), awN = tmp.querySelector('#detailAcctWrap');
    if (awO && awN && awO.innerHTML !== awN.innerHTML) awO.innerHTML = awN.innerHTML;
  }

  var dpO = document.getElementById('detailConnProg'), dpN = tmp.querySelector('#detailConnProg');
  if (dpO && dpN) {
    dpO.className = dpN.className;
    var dlO = dpO.querySelector('#dProgLabel'), dlN = dpN.querySelector('#dProgLabel');
    if (dlO && dlN && dlO.textContent !== dlN.textContent) dlO.textContent = dlN.textContent;
    var dqO = dpO.querySelector('#dProgPct'), dqN = dpN.querySelector('#dProgPct');
    if (dqO && dqN && dqO.textContent !== dqN.textContent) dqO.textContent = dqN.textContent;
    var dfO = dpO.querySelector('#dProgFill'), dfN = dpN.querySelector('#dProgFill');
    if (dfO && dfN) {
      dfO.className = dfN.className;
      updateBarInPlace(dfO, dfN.style.transform);
    }
  }

  var blO = host.querySelector('#detailBalLabel'), blN = tmp.querySelector('#detailBalLabel');
  if (blO && blN && blO.innerHTML !== blN.innerHTML) blO.innerHTML = blN.innerHTML;
  var tgO = host.querySelector('#detailSiteTag'), tgN = tmp.querySelector('#detailSiteTag');
  if (tgO && tgN) {
    var tagChanged = tgO.innerHTML !== tgN.innerHTML || tgO.className !== tgN.className;
    if (tagChanged) {
      tgO.className = tgN.className;
      tgO.innerHTML = tgN.innerHTML;
    }
  }
  ['detailHeroMeta', 'detailHeroUrlRow', 'detailHeroPills', 'detailQuickOps', 'detailTokWrap'].forEach(function (hid) {
    var ho = host.querySelector('#' + hid), hn = tmp.querySelector('#' + hid);
    if (ho && hn && ho.innerHTML !== hn.innerHTML) ho.innerHTML = hn.innerHTML;
  });
  ['detailUsageChip', 'detailStatusChip', 'detailAccessChip', 'detailMoreChip'].forEach(function (chid) {
    var co = host.querySelector('#' + chid), cn = tmp.querySelector('#' + chid);
    if (co && cn) {
      if (co.className !== cn.className) co.className = cn.className;
      if (co.textContent !== cn.textContent) co.textContent = cn.textContent;
    }
  });
  var bwO = host.querySelector('#detailBalWrap'), bwN = tmp.querySelector('#detailBalWrap');
  if (bwO && bwN && bwO.innerHTML !== bwN.innerHTML) bwO.innerHTML = bwN.innerHTML;
  var pvO = host.querySelector('#detailPropVal'), pvN = tmp.querySelector('#detailPropVal');
  if (pvO && pvN && pvO.textContent !== pvN.textContent) pvO.textContent = pvN.textContent;
  var pfO = host.querySelector('#detailPropFill'), pfN = tmp.querySelector('#detailPropFill');
  if (pfO && pfN) updateBarInPlace(pfO, pfN.style.transform);
  var gwO = host.querySelector('#detailGridWrap'), gwN = tmp.querySelector('#detailGridWrap');
  if (gwO && gwN && gwO.innerHTML !== gwN.innerHTML) gwO.innerHTML = gwN.innerHTML;

  ['detailRemarkCard', 'detailHeadersCard', 'detailBanner', 'detailRO', 'detailCfg', 'detailNotes'].forEach(function (cid) {
    if (cid === 'detailHeadersCard' && ((document.activeElement && document.activeElement.closest && document.activeElement.closest('#detailHeadersCard')) || (typeof _detHdrPresetOpen !== 'undefined' && _detHdrPresetOpen))) return;
    if (cid === 'detailRemarkCard' && ((document.activeElement && document.activeElement.closest && document.activeElement.closest('#detailRemarkCard')) || (typeof _remarkTagEditMode !== 'undefined' && _remarkTagEditMode) || (typeof _remarkTagAddOpen !== 'undefined' && _remarkTagAddOpen))) return;
    var o = document.getElementById(cid), n = tmp.querySelector('#' + cid);
    if (o && n && o.innerHTML !== n.innerHTML) {
      o.innerHTML = n.innerHTML;
    }
  });
  var dmO = document.getElementById('detailMore'), dmN = tmp.querySelector('#detailMore');
  if (dmO && dmN) {
    var dmHeadO = dmO.querySelector('.detail-more-head .det-fold-chip'), dmHeadN = dmN.querySelector('.detail-more-head .det-fold-chip');
    if (dmHeadO && dmHeadN) {
      if (dmHeadO.className !== dmHeadN.className) dmHeadO.className = dmHeadN.className;
      if (dmHeadO.textContent !== dmHeadN.textContent) dmHeadO.textContent = dmHeadN.textContent;
    }
    var dmRowsO = dmO.querySelector('#detailMoreRows'), dmRowsN = dmN.querySelector('#detailMoreRows');
    if (dmRowsO && dmRowsN) {
      if (dmRowsO.innerHTML !== dmRowsN.innerHTML) dmRowsO.innerHTML = dmRowsN.innerHTML;
    } else {
      var dmBodyO = dmO.querySelector('.detail-more-body'), dmBodyN = dmN.querySelector('.detail-more-body');
      if (dmBodyO && dmBodyN) {
        if (dmBodyO.innerHTML !== dmBodyN.innerHTML) dmBodyO.innerHTML = dmBodyN.innerHTML;
        if (dmBodyN.hasAttribute('data-lazy')) dmBodyO.setAttribute('data-lazy', dmBodyN.getAttribute('data-lazy'));
        else dmBodyO.removeAttribute('data-lazy');
      }
    }
  }
  /* v4.3.4：原地比对更新 #detailDock 内各按钮，绝不整块重写 innerHTML 避免液态玻璃 backdrop-filter 重建闪白 */
  var dockO = document.getElementById('detailDock'), dockN = tmp.querySelector('#detailDock');
  if (dockO && dockN) {
    var btnsO = dockO.querySelectorAll('button'), btnsN = dockN.querySelectorAll('button');
    if (btnsO.length === btnsN.length && btnsO.length > 0) {
      for (var bi = 0; bi < btnsO.length; bi++) {
        if (btnsO[bi].className !== btnsN[bi].className) btnsO[bi].className = btnsN[bi].className;
        if (btnsO[bi].disabled !== btnsN[bi].disabled) btnsO[bi].disabled = btnsN[bi].disabled;
        var ocN = btnsN[bi].getAttribute('onclick');
        if (ocN !== btnsO[bi].getAttribute('onclick')) {
          if (ocN != null) btnsO[bi].setAttribute('onclick', ocN); else btnsO[bi].removeAttribute('onclick');
        }
        if (btnsO[bi].innerHTML !== btnsN[bi].innerHTML) btnsO[bi].innerHTML = btnsN[bi].innerHTML;
      }
    } else if (dockO.innerHTML !== dockN.innerHTML) {
      dockO.innerHTML = dockN.innerHTML;
    }
  }
  setFinal(host);
  if (wrap.scrollTop !== savedScroll) wrap.scrollTop = savedScroll;
  return true;
}

function renderAll(keepId, forceHome) {
  drag = null;
  if (typeof hideSwipeHint === 'function') hideSwipeHint();
  var ovWrapOld = document.getElementById('overviewWrap');
  var savedOvScroll = ovWrapOld ? ovWrapOld.scrollTop : 0;
  var tbOld = document.getElementById('toolsBody');
  var savedTbScroll = tbOld ? tbOld.scrollTop : 0;
  var _focusSt = (typeof captureFocusState === 'function') ? captureFocusState(null) : null;
  var root = document.getElementById('pagesRoot');
  /* 全局流畅：总览不可见(非站点页/详情盖住)时不构建+morph 整页，
     标脏后切页/关详情 force 补齐；详情宿主与页码逻辑照常。 */
  var _idxPre = current;
  if (forceHome) _idxPre = 0;
  else if (keepId) { var _kPre = stationIndexById(keepId); if (_kPre >= 0) _idxPre = _kPre + 1; }
  var _ovVisible = activeTab === 'stations' && _idxPre === 0;
  if (_ovVisible) {
    _lastOvHtml = null; _lastOvSig = '';
    morphHtmlInPlace(root, buildOverview(), {
      listSelector: '.mini, .mg-row-wrap, .ov-cat-card', animateRemove: true,
      flipSelector: '.mini[data-stid], .mg-row-wrap[data-stid]'
    });
  } else {
    _ovDirty = true;
  }
  var tbNew = document.getElementById('toolsBody');
  if (tbNew && activeTab === 'tools') {
    morphHtmlInPlace(tbNew, buildTools(), {
      listSelector: '.tool-group, .tool-pair-row, .gw-tools-card', animateRemove: false
    });
    if (savedTbScroll > 0) tbNew.scrollTop = savedTbScroll;
    var tbar = document.getElementById('toolsTopbar');
    if (tbar) tbar.classList.toggle('scrolled', savedTbScroll > 38);
  } else if (tbNew) {
    /* 流畅度：工具页不可见时不构建/解析/morph 整页，切页时补同步（动画数值不变） */
    _toolsDirty = true;
  }
  if (_focusSt && typeof restoreFocusState === 'function') restoreFocusState(_focusSt);
  var ovWrapNew = document.getElementById('overviewWrap');
  if (ovWrapNew && savedOvScroll > 0) {
    ovWrapNew.scrollTop = savedOvScroll;
    var obar = document.getElementById('ovTopbar');
    if (obar) obar.classList.toggle('scrolled', savedOvScroll > 44);
  }

  var idx = current;
  if (forceHome) idx = 0;
  else if (keepId) {
    var k = stationIndexById(keepId);
    if (k >= 0) idx = k + 1;
  }
  if (idx > stations.length) idx = stations.length;
  if (idx < 0) idx = 0;
  current = idx;

  var ovEl = document.getElementById('page-0');
  var host = document.getElementById('detailHost');
  pageEls = [ovEl];
  for (var si = 0; si < stations.length; si++) pageEls.push(host);
  minis = Array.prototype.slice.call(root.querySelectorAll('.mini'));

  document.body.classList.toggle('detail-open', idx > 0);
  var track = document.getElementById('tabTrack');
  if (track) track.classList.toggle('receded', idx > 0);
  var scrim = document.getElementById('pageScrim');
  if (scrim) scrim.classList.toggle('active', idx > 0);

  if (idx > 0 && host) {
    var curSt = stations[idx - 1];
    if (curSt && host.classList.contains('active') && host.getAttribute('data-stid') === curSt.id) {
      syncDetailInPlace(curSt.id);
    } else {
      renderDetailHost(idx, false);
      host.classList.add('active', 'settled');
      if (typeof jzSetHostInert === 'function') jzSetHostInert(host, false); else host.setAttribute('aria-hidden', 'false');
    }
  } else if (host) {
    host.classList.remove('active', 'settled');
    if (typeof jzSetHostInert === 'function') jzSetHostInert(host, true, document.getElementById('navStations')); else host.setAttribute('aria-hidden', 'true');
  }

  if (_ovVisible) {
    if (typeof purgeStrayGroupedMinis === 'function') purgeStrayGroupedMinis(ovEl);
    setFinal(ovEl);
    armOvVirtual();
    _ovDirty = false;
    syncSegThumb(false);
  }
  if (activeTab === 'tools') _toolsDirty = false;
  if (activeTab === 'tools') syncAllToolThumbs(false);
  syncOvRefreshProg();

}

function syncOverviewMetaInPlace(pg, newPg) {
  var subO = pg.querySelector('#ovTopSub'), subN = newPg.querySelector('#ovTopSub');
  if (subO && subN && subO.textContent !== subN.textContent) subO.textContent = subN.textContent;
  var bellO = pg.querySelector('#ovAlertBellBtn'), bellN = newPg.querySelector('#ovAlertBellBtn');
  var rwO = pg.querySelector('.topbar-right-compact');
  if (bellN) {
    if (bellO) {
      if (bellO.outerHTML !== bellN.outerHTML) bellO.replaceWith(bellN.cloneNode(true));
    } else if (rwO) {
      var cmB0 = rwO.querySelector('#ovCommunityBtn');
      if (cmB0 && cmB0.nextSibling) rwO.insertBefore(bellN.cloneNode(true), cmB0.nextSibling);
      else rwO.insertBefore(bellN.cloneNode(true), rwO.firstChild);
    }
  } else if (bellO) {
    bellO.remove();
  }
  var gwPO = pg.querySelector('#ovGwPulseBar'), gwPN = newPg.querySelector('#ovGwPulseBar');
  if (gwPO && gwPN) {
    if (gwPO.outerHTML !== gwPN.outerHTML) gwPO.replaceWith(gwPN.cloneNode(true));
  } else if (gwPO && !gwPN) {
    gwPO.remove();
  } else if (!gwPO && gwPN) {
    var _heroAnc = pg.querySelector('#ovLiveHero');
    if (_heroAnc && _heroAnc.parentNode) _heroAnc.parentNode.insertBefore(gwPN.cloneNode(true), _heroAnc.nextSibling);
  }
  var heroO = pg.querySelector('#ovLiveHeroBody') || pg.querySelector('#ovLiveHero');
  var heroN = newPg.querySelector('#ovLiveHeroBody') || newPg.querySelector('#ovLiveHero');
  var _heroCleanO = heroO ? heroO.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '') : '';
  var _heroCleanN = heroN ? heroN.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '') : '';
  if (heroO && heroN && _heroCleanO !== _heroCleanN) {
    var prevBarStyles = {};
    ['ovConnFill', 'ovCkFill'].forEach(function (bid) {
      var b = heroO.querySelector('#' + bid);
      if (b) prevBarStyles[bid] = b.style.transform;
    });
    heroO.innerHTML = heroN.innerHTML;
    ['ovConnFill', 'ovCkFill'].forEach(function (bid) {
      var bn = heroO.querySelector('#' + bid);
      if (bn && prevBarStyles[bid] && prevBarStyles[bid] !== bn.style.transform) {
        var targetT = bn.style.transform;
        bn.style.transform = prevBarStyles[bid];
        updateBarInPlace(bn, targetT);
      }
    });
  }
}
var _lastOvHtml = null;
var _lastOvPg = null;
var _lastOvSig = '';
function overviewRenderSignature(mountedIds) {
  var spendTodayTot = 0;
  if (typeof spendLedger !== 'undefined' && spendLedger && spendLedger.serverSnap) {
    var _td = todayStr();
    Object.keys(spendLedger.serverSnap).forEach(function (k) {
      if (k.slice(-10) === _td) spendTodayTot += Number(spendLedger.serverSnap[k]) || 0;
    });
  }
  var parts = [
    todayStr(),
    String(stationFilter || ''),
    String(ovSearchQuery || ''),
    String(ovViewMode || ''),
    ovExpanded ? '1' : '0',
    (typeof ovUseCustomGroup !== 'undefined' && ovUseCustomGroup) ? '1' : '0',
    manageMode ? '1' : '0',
    refreshing ? '1' : '0',
    (typeof ovRefreshProg !== 'undefined' && ovRefreshProg) ? (ovRefreshProg.done + '/' + ovRefreshProg.total + ':' + (ovRefreshProg.label || '')) : '',
    (typeof ckBatch !== 'undefined' && ckBatch && ckBatch.running) ? '1' : '0',
    (typeof connBatch !== 'undefined' && connBatch && connBatch.running) ? '1' : '0',
    (typeof refreshOnes !== 'undefined' && refreshOnes) ? Object.keys(refreshOnes).sort().join(',') : '',
    (typeof ckSingles !== 'undefined' && ckSingles) ? Object.keys(ckSingles).sort().join(',') : '',
    (typeof connSingles !== 'undefined' && connSingles) ? Object.keys(connSingles).sort().join(',') : '',
    (typeof dailyCk !== 'undefined' && dailyCk) ? (dailyCk.day + ':' + (dailyCk.summary || '')) : '',
    (typeof spendLedger !== 'undefined' && spendLedger && Array.isArray(spendLedger.entries)) ? (spendLedger.entries.length + ':' + spendTodayTot.toFixed(4)) : '0',
    (typeof ckLedger !== 'undefined' && Array.isArray(ckLedger)) ? (ckLedger.length + ':' + (ckLedger.length ? (ckLedger[ckLedger.length - 1].at || '') : '')) : '0',
    (typeof mirrorUiCustom !== 'undefined' && mirrorUiCustom) ? (mirrorUiCustom.density + ':' + (mirrorUiCustom.showLiveHero ? '1' : '0') + ':' + (mirrorUiCustom.showSearchBar ? '1' : '0')) : '',
    (typeof ovGrpCollapsedMap !== 'undefined' && ovGrpCollapsedMap) ? JSON.stringify(ovGrpCollapsedMap) : '',
    (typeof multiExpandedMap !== 'undefined' && multiExpandedMap) ? JSON.stringify(multiExpandedMap) : '',
    (typeof _loadIgnoredAlertsMap === 'function') ? Object.keys(_loadIgnoredAlertsMap()).sort().join(',') : '',
    (typeof gwRuntime === 'object' && gwRuntime && gwRuntime.running && typeof getGwRecentAlertSummary === 'function')
      ? (function () { var _ga = getGwRecentAlertSummary(); return _ga ? ((_ga.items ? _ga.items.length : 0) + ':' + (_ga.breakerCount || 0)) : '0'; })()
      : '0',
    mountedIds ? ('m' + mountedIds.size + ':' + Array.from(mountedIds).sort().join(',')) : 'm0'
  ];
  for (var i = 0; i < stations.length; i++) {
    var st = stations[i];
    if (!st) continue;
    var accts = Array.isArray(st.accounts) ? st.accounts : null;
    var aSum = accts ? accts.map(function (a) {
      if (!a) return '';
      var lv = a.live;
      var kq = lv && lv.keyQuota ? (lv.keyQuota.remaining + '/' + lv.keyQuota.used) : '';
      var crA = typeof getCredReadOnly === 'function' ? (getCredReadOnly(st, a) || {}) : {};
      var csA = crA.connSummary;
      var csStr = csA ? ((csA.ok ? '1' : '0') + ':' + (csA.ms || '') + ':' + (csA.skipped ? 's' : '') + ':' + (csA.okCount || '')) : '';
      return a.id + ':' + (a.label || '') + ':' + (a.state || '') + ':' +
        (a.checkin || '') + ':' + (a.checkinDay || '') + ':' +
        (lv ? (lv.balance + '/' + (lv.points != null ? lv.points : '') + '/' + lv.todayCost + '/' + lv.updatedAt + '/' + kq) : '') + ':' +
        (a.loginCheck ? a.loginCheck.state : '') + ':' + (a.reloginBlock || '') + ':' +
        (a.acctStatus || '') + ':' + (a.usageDisabled ? '1' : '0') + ':' + (a.checkinDisabled ? '1' : '0') + ':' +
        (crA.sessionOk ? '1' : '0') + ':' + (Array.isArray(crA.keys) ? crA.keys.length : (crA.apiKey ? 1 : 0)) + ':' + (crA.token ? '1' : '0') + ':' + csStr;
    }).join(';') : '';
    var lvS = st.live;
    var kqS = lvS && lvS.keyQuota ? (lvS.keyQuota.remaining + '/' + lvS.keyQuota.used) : '';
    var crS = typeof getCredReadOnly === 'function' ? (getCredReadOnly(st) || {}) : {};
    var csS = crS.connSummary;
    var csStrS = csS ? ((csS.ok ? '1' : '0') + ':' + (csS.ms || '') + ':' + (csS.skipped ? 's' : '') + ':' + (csS.okCount || '')) : '';
    parts.push(
      st.id + '|' + (st.name || '') + '|' + (st.state || '') + '|' + (st.activeAcctId || '') + '|' +
      (st.stationKind || '') + '|' + (st.customGroup || '') + '|' + (st.billingMode || '') + '|' + (st.subExpireAt || '') + '|' +
      (st.providerKind || '') + '|' + (st.nativeCurrency || '') + '|' + (st.customSymbol || '') + '|' + (st.quotaPerUnit || '') + '|' +
      (st.starred ? '1' : '0') + '|' + (st.checkin || '') + '|' + (st.checkinDay || '') + '|' + (st.checkinDisabled ? '1' : '0') + '|' + (st.siteCkOffDay || '') + '|' +
      (st.remark || '') + '|' + (st.dispType || '') + '|' + (st.usdRate || '') + '|' + (st.lowBalThreshold || '') + '|' +
      (st.lastFail || '') + '|' + (st.note || '') + '|' + (st.models ? st.models.length : 0) + '|' +
      (lvS ? (lvS.balance + '/' + (lvS.points != null ? lvS.points : '') + '/' + lvS.todayCost + '/' + lvS.updatedAt + '/' + kqS) : '') + '|' +
      (st.loginCheck ? st.loginCheck.state : '') + '|' + (st.reloginBlock || '') + '|' + (st.acctStatus || '') + '|' +
      (crS.sessionOk ? '1' : '0') + '|' + (Array.isArray(crS.keys) ? crS.keys.length : (crS.apiKey ? 1 : 0)) + '|' + (crS.token ? '1' : '0') + '|' + csStrS + '|' + aSum
    );
  }
  return parts.join('\x1f');
}
var _ovBatchSyncLastAt = 0;
var _ovBatchSyncTrailT = null;
function syncOverviewInPlace(allowInBackground, opts) {
    if (opts && opts.batchRefresh && !opts.force && !opts._batchTrailFlush) {
      var nowB = Date.now();
      var waitB = 180 - (nowB - _ovBatchSyncLastAt);
      if (waitB > 0) {
        if (!_ovBatchSyncTrailT) {
          _ovBatchSyncTrailT = setTimeout(function () {
            _ovBatchSyncTrailT = null;
            _ovBatchSyncLastAt = Date.now();
            syncOverviewInPlace(true, Object.assign({}, opts, { _batchTrailFlush: true }));
          }, waitB);
        }
        return;
      }
      _ovBatchSyncLastAt = nowB;
    }
    if (opts && opts.force && _ovBatchSyncTrailT) {
      clearTimeout(_ovBatchSyncTrailT);
      _ovBatchSyncTrailT = null;
    }
    if (allowInBackground && !(opts && (opts.force || opts.fromFilter || opts._fromViewSync || opts.batchRefresh))
        && typeof ViewSync !== 'undefined' && ViewSync && typeof ViewSync.markDirty === 'function'
        && typeof activeTab !== 'undefined' && activeTab === 'stations' && !current && !isMotionBusy()) {
      ViewSync.markDirty('overview', opts || {});
      return;
    }
    var mark = typeof window !== 'undefined' && window.mirrorPerf ? mirrorPerf.begin() : null;
    try { return syncOverviewInPlaceImpl(allowInBackground, opts); }
    finally { if (mark !== null) mirrorPerf.part('总览更新',mark); }
}
function syncOverviewInPlaceImpl(allowInBackground, opts) {
  var pg = document.getElementById('page-0');
  if (!pg || (!allowInBackground && current !== 0)) {
    if (!allowInBackground) renderAll(null);
    return;
  }
  /* 全局流畅+Q-P0A：非站点页/详情盖住时只标脏(总览+工具双标)，
     切页/关详情 force 同步补齐；fromFilter 是站点页内操作照常。 */
  var _forceOv = !!(opts && opts.force);
  if (!_forceOv && !(opts && opts.fromFilter) && (activeTab !== 'stations' || current > 0 || document.querySelector('#communityHost.open'))) {
    _ovDirty = true; _toolsDirty = true; return;
  }
  if (isMotionBusy() && !_forceOv && !(opts && opts.fromFilter)) {
    if (opts && opts.batchRefresh && foldInputTimer && window.MirrorUpdates) MirrorUpdates.deferNumbers(pg);
    _ovDirty = true; _toolsDirty = true; return;
  }
  if (manageMode) {
    var tmpM = document.createElement('div');
    tmpM.innerHTML = buildOverview();
    var newPgM = tmpM.querySelector('#page-0');
    if (newPgM) syncOverviewMetaInPlace(pg, newPgM);
    if (!(editingManageId && document.activeElement && document.activeElement.closest && document.activeElement.closest('.mg-edit-box'))) {
      renderManageHost(false);
    }
    _ovDirty = false;
    syncToolsBodyInPlace();
    return;
  }
  _ovDirty = false;
  // 已经在屏幕附近恢复的行必须参与同步，否则第 21 行起会一直显示旧余额。
  var mountedIds = null;
  if (stations.length > OV_VIRT_MIN) {
    mountedIds = new Set();
    Array.prototype.forEach.call(pg.querySelectorAll('.mini[data-stid]:not([data-virt="off"])'), function (el) {
      mountedIds.add(el.getAttribute('data-stid'));
    });
  }
  /* 4.1.17-03：总览状态指纹未变化时直接跳过整页 HTML 构建与 DOM diff，避免重复解析。 */
  var _ovSig = !(opts && opts.fromFilter) && !(opts && opts.force) ? overviewRenderSignature(mountedIds) : '';
  if (_ovSig && _lastOvSig === _ovSig && _lastOvPg === pg) {
    syncToolsBodyInPlace();
    setFinal(pg);
    armOvVirtual();
    syncOvRefreshProg();
    return;
  }
  var _ovHtml = buildOverview(mountedIds);
  /* DevTools深测修复：总览 HTML 与上次同步完全一致时跳过 DOM 解析/diff
     （不改触发时机与 diff 结果）；pg 节点被整页重建替换后身份不符不跳过。 */
  if (_lastOvHtml === _ovHtml && _lastOvPg === pg && !(opts && opts.fromFilter)) {
    if (_ovSig) _lastOvSig = _ovSig;
    syncToolsBodyInPlace();
    setFinal(pg);
    armOvVirtual();
    syncOvRefreshProg();
    return;
  }
  _lastOvHtml = _ovHtml;
  _lastOvPg = pg;
  _lastOvSig = _ovSig || overviewRenderSignature(mountedIds);
  var tmp = document.createElement('div');
  tmp.innerHTML = _ovHtml;
  var newPg = tmp.querySelector('#page-0');
  if (!newPg) { if (!allowInBackground) renderAll(null); return; }

  var haveG = Array.prototype.map.call(pg.querySelectorAll('.ov-cat-card'), function (c) { return c.getAttribute('data-gkey'); }).join(',');
  var wantG = Array.prototype.map.call(newPg.querySelectorAll('.ov-cat-card'), function (c) { return c.getAttribute('data-gkey'); }).join(',');
  var have = haveG + '|' + Array.prototype.map.call(pg.querySelectorAll('.mini'), function (m) { return m.getAttribute('data-stid'); }).join(',');
  var want = wantG + '|' + Array.prototype.map.call(newPg.querySelectorAll('.mini'), function (m) { return m.getAttribute('data-stid'); }).join(',');
  var mtO = pg.querySelector('#ovModeSeg'), mtN = newPg.querySelector('#ovModeSeg');
  if (mtO && mtN && mtO.textContent !== mtN.textContent) mtO.textContent = mtN.textContent;
  var stBtnO = pg.querySelector('#ovSearchToggleBtn'), stBtnN = newPg.querySelector('#ovSearchToggleBtn');
  if (stBtnO && stBtnN) {
    stBtnO.classList.toggle('on', stBtnN.classList.contains('on'));
    stBtnO.setAttribute('aria-expanded', stBtnN.getAttribute('aria-expanded') || 'false');
  }
  var srO = pg.querySelector('#ovSearchRow'), srN = newPg.querySelector('#ovSearchRow');
  var fbO = pg.querySelector('.filter-bar');
  if (srN && !srO && fbO && fbO.parentNode) {
    fbO.parentNode.insertBefore(srN.cloneNode(true), fbO.nextSibling);
  } else if (!srN && srO) {
    srO.remove();
  }
  var mbO = pg.querySelector('#ovModeBar'), mbN = newPg.querySelector('#ovModeBar');
  if (mbO && mbN) {
    var segO = mbO.querySelector('.ov-mode-seg'), segN = mbN.querySelector('.ov-mode-seg');
    var opsO = mbO.querySelector('.ov-mode-ops'), opsN = mbN.querySelector('.ov-mode-ops');
    if (segO && segN) {
      var nbBtns = segN.querySelectorAll('.ov-mode-btn');
      Array.prototype.forEach.call(segO.querySelectorAll('.ov-mode-btn'), function (ob, bi) {
        var nb = nbBtns[bi]; if (!nb) return;
        var isOn = nb.classList.contains('on');
        if (ob.classList.contains('on') !== isOn) ob.classList.toggle('on', isOn);
        var ap = nb.getAttribute('aria-pressed') || 'false';
        if (ob.getAttribute('aria-pressed') !== ap) ob.setAttribute('aria-pressed', ap);
      });
      if (typeof syncPillThumb === 'function') syncPillThumb(segO, !!(opts && opts.fromFilter));
    } else if (mbO.innerHTML !== mbN.innerHTML) {
      mbO.innerHTML = mbN.innerHTML;
    }
    if (opsO && opsN && opsO.innerHTML !== opsN.innerHTML) opsO.innerHTML = opsN.innerHTML;
  }
  /* 始终同步 .doc-list-group 的 .grouped 类与底部折叠按钮，防止平铺↔分组切换漏类或残留 .ov-fold-row */
  var dlgSyncO = pg.querySelector('.doc-list-group'), dlgSyncN = newPg.querySelector('.doc-list-group');
  if (dlgSyncO && dlgSyncN) {
    var wantGroupedCls = dlgSyncN.classList.contains('grouped');
    if (dlgSyncO.classList.contains('grouped') !== wantGroupedCls) {
      dlgSyncO.classList.toggle('grouped', wantGroupedCls);
    }
    var foldSyncO = dlgSyncO.querySelector(':scope > .ov-fold-row');
    var foldSyncN = dlgSyncN.querySelector(':scope > .ov-fold-row');
    if (foldSyncO && foldSyncN) {
      if (foldSyncO.innerHTML !== foldSyncN.innerHTML) foldSyncO.innerHTML = foldSyncN.innerHTML;
    } else if (foldSyncO && !foldSyncN) {
      foldSyncO.remove();
    } else if (!foldSyncO && foldSyncN) {
      dlgSyncO.appendChild(foldSyncN.cloneNode(true));
    }
  }
  var hasStrayGroupedRow = !!(ovViewMode === 'group' && !manageMode && pg.querySelector('#stationListBox > .mini'));
  if (have !== want || hasStrayGroupedRow) {
    /* 筛选/分组视图切换只原地更新 #stationListBox，绝不触碰顶栏、大卡片与 #segThumb 滑块动效；
       平铺↔分组结构切换（有无 .ov-cat-card 变化）直接原子替换 innerHTML，彻底杜绝跨父搬运残留游离行 */
    var isFromFilter = !!(opts && opts.fromFilter);
    var modeStructChanged = (!!haveG !== !!wantG) || hasStrayGroupedRow;
    var _ovScrollWrap = document.getElementById('overviewWrap');
    var _savedOvScroll = (!isFromFilter && _ovScrollWrap) ? _ovScrollWrap.scrollTop : -1;
    var oldBox = pg.querySelector('#stationListBox');
    var newBox = newPg.querySelector('#stationListBox');
    if (modeStructChanged && oldBox && newBox) {
      oldBox.innerHTML = newBox.innerHTML;
    } else if (isFromFilter && oldBox && newBox) {
      morphHtmlInPlace(oldBox, newBox.innerHTML, {
        listSelector: '.mini, .ov-cat-card', animateRemove: false,
        flipSelector: '.mini[data-stid]'
      });
    } else {
      morphHtmlInPlace(pg, newPg.innerHTML, {
        listSelector: '.mini, .ov-cat-card', animateRemove: true,
        flipSelector: '.mini[data-stid]'
      });
    }
    if (typeof purgeStrayGroupedMinis === 'function') purgeStrayGroupedMinis(pg);
    if (_savedOvScroll >= 0) {
      var _ovScrollWrap2 = document.getElementById('overviewWrap');
      if (_ovScrollWrap2 && Math.abs(_ovScrollWrap2.scrollTop - _savedOvScroll) > 4) {
        _ovScrollWrap2.scrollTop = _savedOvScroll;
      }
    }
    minis = Array.prototype.slice.call(pg.querySelectorAll('.mini'));
    if (!isFromFilter) {
      syncOverviewMetaInPlace(pg, newPg);
      var ofB = pg.querySelector('.filter-bar'), nfB = newPg.querySelector('.filter-bar');
      if (ofB && nfB) {
        var nBtnsB = nfB.querySelectorAll('.seg-btn');
        Array.prototype.forEach.call(ofB.querySelectorAll('.seg-btn'), function (ob, i) {
          if (nBtnsB[i]) ob.textContent = nBtnsB[i].textContent;
        });
      }
      setFinal(pg);
      syncSegThumb(false);
      syncOvRefreshProg();
    }
    armOvVirtual();
    syncToolsBodyInPlace();
    return;
  }


  ['.doc-lead', '.doc-sec-meta'].forEach(function (sel) {
    var o = pg.querySelector(sel), n = newPg.querySelector(sel);
    if (o && n) o.innerHTML = n.innerHTML;
  });
  /* v4.0.27 D10：即使前 5 行站点未变，也要同步底部折叠行的“展开其余 N 家”或显隐状态 */
  var dlgO = pg.querySelector('.doc-list-group'), dlgN = newPg.querySelector('.doc-list-group');
  if (dlgO && dlgN) {
    var foldO = dlgO.querySelector('.ov-fold-row'), foldN = dlgN.querySelector('.ov-fold-row');
    if (foldO && foldN) {
      if (foldO.innerHTML !== foldN.innerHTML) foldO.innerHTML = foldN.innerHTML;
    } else if (foldO && !foldN) {
      foldO.remove();
    } else if (!foldO && foldN) {
      dlgO.appendChild(foldN.cloneNode(true));
    }
  }
  syncOverviewMetaInPlace(pg, newPg);
  if (!refreshing && !ptrActiveFlag) resetPtrIndicator();

  var of = pg.querySelector('.filter-bar'), nf = newPg.querySelector('.filter-bar');
  if (of && nf) {
    var nBtns = nf.querySelectorAll('.seg-btn');
    Array.prototype.forEach.call(of.querySelectorAll('.seg-btn'), function (ob, i) {
      var nb = nBtns[i];
      if (!nb) return;
      if (ob.getAttribute('data-f') !== nb.getAttribute('data-f')) {
        ob.replaceWith(nb.cloneNode(true));
      } else {
        if (ob.textContent !== nb.textContent) ob.textContent = nb.textContent;
        ob.classList.toggle('on', nb.classList.contains('on'));
      }
    });
  }
  if (!(opts && opts.fromFilter)) syncSegThumb(false);
  var newCats = newPg.querySelectorAll('.ov-cat-card');
  Array.prototype.forEach.call(pg.querySelectorAll('.ov-cat-card'), function (c, ci) {
    var nc = newCats[ci];
    if (!nc) return;
    var chO = c.querySelector(':scope > .ov-cat-head'), chN = nc.querySelector(':scope > .ov-cat-head');
    if (chO && chN) {
      var _chCleanO = chO.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '');
      var _chCleanN = chN.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '');
      if (_chCleanO !== _chCleanN) chO.innerHTML = chN.innerHTML;
    }
  });
  var newMinis = newPg.querySelectorAll('.mini');
  Array.prototype.forEach.call(pg.querySelectorAll('.mini'), function (m, i) {
    var nm = newMinis[i];
    if (!nm) return;
    /* 虚拟化占位与真实行不互相同步：占位恢复时按最新数据重建，真实行不被占位覆盖 */
    if (m.getAttribute('data-virt') === 'off' || nm.getAttribute('data-virt') === 'off') return;
    if (m.className !== nm.className && !m.classList.contains('pressing')) m.className = nm.className;
    var _mHeadO = m.classList.contains('mini-multi') ? m.querySelector(':scope > .mini-head') : null;
    var _mHeadN = nm.classList.contains('mini-multi') ? nm.querySelector(':scope > .mini-head') : null;
    var _mSubO = _mHeadO ? m.querySelector('.ma-sub-list') : null;
    var _mSubN = _mHeadN ? nm.querySelector('.ma-sub-list') : null;
    if (_mHeadO && _mHeadN && _mSubO && _mSubN) {
      var _hO = _mHeadO.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '');
      var _hN = _mHeadN.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '');
      if (_hO !== _hN) {
        _mHeadO.innerHTML = _mHeadN.innerHTML;
      }
      var _sO = _mSubO.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '');
      var _sN = _mSubN.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '');
      if (_sO !== _sN) _mSubO.innerHTML = _mSubN.innerHTML;
    } else {
      var _mCleanO = m.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '');
      var _mCleanN = nm.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '');
      if (_mCleanO !== _mCleanN) {
        m.innerHTML = nm.innerHTML;
      }
    }
  });

  syncToolsBodyInPlace();
  setFinal(pg);
  armOvVirtual();
  syncOvRefreshProg();
}
var _uiSyncRaf = null;
var _uiSyncLastAt = 0, _uiSyncTrailT = null;
function refreshUiSync(syncOpts) {
  /* 全局流畅 P0:批量(刷新/签到/测速)期间全量 buildOverview+morph
     最多 2次/秒,尾随补齐;单次操作不节流,动画数值不变。 */
  if (typeof isAnyBatchActiveForSave === 'function' && isAnyBatchActiveForSave()) {
    var _waitUi = 500 - (Date.now() - _uiSyncLastAt);
    if (_waitUi > 0) {
      if (!_uiSyncTrailT) _uiSyncTrailT = setTimeout(function () { _uiSyncTrailT = null; refreshUiSync(); }, _waitUi);
      return;
    }
  }
  var _ckOv = (typeof document !== 'undefined') ? document.getElementById('ckOverlay') : null;
  if (_ckOv && _ckOv.classList && _ckOv.classList.contains('open')) {
    _ovDirty = true;
    _toolsDirty = true;
    return;
  }
  if (_uiSyncRaf) return;
  _uiSyncRaf = requestAnimationFrame(function () {
    _uiSyncRaf = null;
    if (_uiSyncTrailT) { clearTimeout(_uiSyncTrailT); _uiSyncTrailT = null; }
    _uiSyncLastAt = Date.now();
    var _ckOv2 = (typeof document !== 'undefined') ? document.getElementById('ckOverlay') : null;
    if (_ckOv2 && _ckOv2.classList && _ckOv2.classList.contains('open')) {
      _ovDirty = true;
      _toolsDirty = true;
      return;
    }
    if (activeTab !== 'stations') {
      _ovDirty = true;
      if (activeTab === 'tools') syncToolsBodyInPlace(false);
      else _toolsDirty = true;
      return;
    }
    if (current === 0 && !manageMode && document.getElementById('page-0')) syncOverviewInPlace(false, syncOpts);
    else if (syncOpts && syncOpts.batchRefresh && current > 0 && stations[current - 1]) {
      _ovDirty = true;
      _toolsDirty = true;
      syncDetailInPlace(stations[current - 1].id);
    } else renderAll(null);
  });
}


  /* ---------- 适配器共用小工具 ---------- */
  function unwrapData(j) {
    return (j && typeof j === 'object' && j.data && typeof j.data === 'object' && !Array.isArray(j.data))
      ? j.data : j;
  }
  function numOrNull(v) {
    if (v == null || v === '') return null;
    var n = Number(v);
    return isNaN(n) ? null : n;
  }
  function needLoginError() {
    var e = new Error('session expired');
    e.needLogin = true;
    return e;
  }
  /* 失败信息工厂（v2.2.2）：错误带上命中的接口路径＋HTTP 状态/网络类别，
     详情页「接口异常」时原样展示，用户截图就能看出是哪种失败；
     404 另标 familyAbsent（该组端点整体不存在，自动判型时不当真错误）。 */
  function isDnsError(obj) {
    if (!obj) return false;
    if (obj.dnsFail) return true;
    var s = String(obj.error || obj.message || obj.info || '');
    return /UnknownHostException|Unable to resolve host|DNS_FAIL|域名无法解析/i.test(s);
  }
  function apiFail(path, res) {
    var dnsF = isDnsError(res);
    var e = new Error(dnsF ? '域名无法解析 · 请检查网址或网络' : (path + ' · ' + (res && res.status ? 'HTTP ' + res.status : '网络错误')));
    e.info = e.message;
    if (dnsF) e.dnsFail = true;
    if (res && wafShielded(res)) e.waf = true;
    if (res && (res.status === 429 || res.status === 408 || res.status >= 500 || isCongestedText(loginStructuredMsg(res)))) e.congested = true;
    if (res && res.status === 404) e.familyAbsent = true;
    return e;
  }
  function loginFail(path, res) {
    var e = needLoginError();
    e.info = path + ' · ' + (res && res.status ? 'HTTP ' + res.status : '登录已失效');
    if (res && res.status === 404) e.familyAbsent = true;
    return e;
  }
  /* v4.0.87：200 回 HTML 登录页（重定向形态）探测——接口本应回 JSON，
     却回带密码框/GitHub OAuth 入口的登录页 HTML，即会话已失效被站方
     送回登录页。只认强特征（密码输入框，或 github/linux.do OAuth
     授权链接与登录字样同现），SPA 空壳/普通网页不误判。 */
  function isLoginPageHtml(res) {
    if (!res || !res.ok) return false;
    var t = String(res.text || '');
    var head = t.slice(0, 4000).trim();
    if (head.charAt(0) !== '<') return false;
    if (!/<(!doctype|html|head|body)[\s>]/i.test(head)) return false;
    if (/<input[^>]+type\s*=\s*["']?password/i.test(t)) return true;
    var oauth = /(github\.com\/login\/oauth|connect\.linux\.do\/oauth|accounts\.google\.com\/o\/oauth)/i.test(t);
    var loginWord = /(登录|登入|sign\s?in|log\s?in)/i.test(t);
    return oauth && loginWord;
  }

  /* ---------- 会话代际判别（v2.2.2，按真实前端代码修正 v2.2 的误判） ----------
     New API 系前端有两代会话形态，登录检测必须分别对待：
     · 新一代（freegg 现行前端，代码实证）：访问令牌只存内存、接口一律带
       Authorization: Bearer <access_token>；耐久凭据只有刷新 Cookie——
       POST /api/user/auth/refresh（带 Cookie）→ {success, data:{access_token,
       access_expires_at, session:{sid}, user}}。纯 Cookie 调 /api/user/self 会被拒，
       这正是真机「GitHub 登录后未检测到登录态」的一半根因（另一半在原生自动完成竞速）。
     · 经典代（AgentRouter 现行前端，代码实证）：纯会话 Cookie，接口不带任何头。
     下面先试着换令牌：端点 404 = 经典代，记住 webNoRefresh 以后跳过；
     409 AUTH_REFRESH_RACE 等 300ms 重试，AUTH_SESSION_MISMATCH 去掉 sid 再试一次。 */
  /* INT-5：后台 pending/隔离展示。摘要只含时间/原因/有无令牌，
     绝不展示密钥明文（入参就算带 token 字段也不读）。 */
  function bgPendingText(acct) {
    if (!acct) return '';
    var parts = [];
    if (acct.pageModePending) parts.push('后台页面签到未完成，需在前台打开 App 处理（未签到）');
    if (acct.checkinConfirmPending) parts.push('签到结果待确认（余额未核实到进账，未标已签）');
    if (acct.serverDateUntrusted) parts.push('站点服务器时间不可信，已按本机日期判定');
    return parts.join('；');
  }
  function quarantineSummaryText(q) {
    if (!q || q.present === false) return '';
    var when = q.atMs ? new Date(Number(q.atMs)).toLocaleString() : '';
    var reason = q.reason === 'identity_mismatch' ? '身份不符（刷新返回身份与当前账号不一致）' : String(q.reason || '身份不符');
    var has = [];
    if (q.hasAccessToken) has.push('访问令牌');
    if (q.hasRefreshToken) has.push('刷新令牌');
    if (q.hasSid) has.push('会话');
    return '隔离凭据：' + reason + (when ? ' · ' + when : '') + (has.length ? ' · 含' + has.join('/') : '') + '（未采用，7 天后自动丢弃）';
  }
  /* 处置隔离凭据：写 quarantineAction 并立即同步 meta，下一次后台
     同步由 Rust 执行 adopt/discard；处置后清 action 与摘要。 */
  async function setQuarantineAction(stId, action) {
    var st = byId(stId); if (!st) return;
    var actA = activeAcctOf(st);
    if (action !== 'adopt' && action !== 'discard') return;
    var summary = quarantineSummaryText(actA.identityQuarantineSummary);
    var okAsk = await appConfirm(
      (action === 'adopt'
        ? '采用隔离凭据将把这组令牌设为当前账号凭据。若它其实属于另一个账号，会串号。'
        : '丢弃隔离凭据将永久删除这组未采用的令牌，当前凭据不受影响。')
      + (summary ? '\n\n' + summary : ''),
      { title: action === 'adopt' ? '采用隔离凭据？' : '丢弃隔离凭据？', okText: action === 'adopt' ? '采用' : '丢弃', danger: action === 'discard' });
    if (!okAsk) return;
    actA.quarantineAction = action;
    saveStations('now');
    if (typeof syncNativeMetaToAndroid === 'function') syncNativeMetaToAndroid(true);
    tipMsg(action === 'adopt' ? '已记录采用，下一次后台同步时生效' : '已记录丢弃，下一次后台同步时清除', 3600, 'warn');
    if (typeof refreshUiSync === 'function') refreshUiSync();
  }
  var _newApiRefreshDeadAt = {};
  var _newApiRefreshInFlight = {};
  var _newApiRefreshOriginTail = {}; /* P1: 同源多账号 refresh 按 origin 串行 */
  function clearNewApiRefreshCooldown(st) {
    if (!st) return;
    delete _newApiRefreshDeadAt[acctKeyOf(st)];
  }
  function loginStructuredMsg(res) {
    var txt = String((res && res.text) || '').trim();
    if (!txt || txt.charAt(0) !== '{') return '';
    try {
      var j = JSON.parse(txt), parts = [];
      ['message', 'msg', 'detail'].forEach(function (k) { if (typeof j[k] === 'string') parts.push(j[k]); });
      if (j.error && typeof j.error === 'string') parts.push(j.error);
      if (j.error && typeof j.error === 'object') ['message', 'msg', 'code', 'type'].forEach(function (k) { if (typeof j.error[k] === 'string') parts.push(j.error[k]); });
      if (j.detail && typeof j.detail === 'object') ['message', 'msg', 'code', 'type'].forEach(function (k) { if (typeof j.detail[k] === 'string') parts.push(j.detail[k]); });
      return parts.join(' ');
    } catch (e) { return ''; }
  }
  function isCongestedText(txt) {
    return /too many requests|rate.?limit|server busy|service busy|overloaded|please retry|try again later|queue|congest|繁忙|拥堵|拥挤|过于频繁|请求频繁|请稍后|稍后再试|排队|限流|系统忙/.test(String(txt || '').toLowerCase());
  }
  /* 登录探活统一判定（与 Rust is_auth_dead_403 同口径）：拥堵/超时/
     非结构化文本绝不判掉线；只有 401 或结构化鉴权死消息才判 dead。 */
  function loginProbeVerdict(res) {
    if (!res) return 'unknown';
    var status = Number(res.status) || 0;
    var msg = loginStructuredMsg(res);
    var txt = String(res.text || '');
    if (status === 429 || status === 408 || status >= 500) return 'congested';
    if (isCongestedText(msg)) return 'congested';
    if (status === 401) return 'dead';
    if (status === 403) return isAuthDead403(res) ? 'dead' : 'unknown';
    if (status >= 200 && status < 300) {
      var j = null;
      try { j = JSON.parse(txt); } catch (e) { j = null; }
      if (j && j.success === false) {
        if (isCongestedText(msg)) return 'congested';
        return isAuthDead403(res) ? 'dead' : 'unknown';
      }
      if (j && (j.success === true || j.data != null || j.code === 0)) return 'valid';
      return 'unknown';
    }
    return 'unknown';
  }
  function isAuthDead403(res) {
    // 结构化消息才算数（Rust 同口径）：HTML/文档里的 unauthorized/
    // token expired 子串、unauthorized_client 都不证明会话已死；
    // 拥堵文案优先，绝不判掉线。
    var msg = loginStructuredMsg(res);
    if (!msg || isCongestedText(msg)) return false;
    var low = msg.toLowerCase();
    return /unauthenticated|not logged in|login required|invalid token|token expired|session expired|jwt expired|auth_expired|auth_invalid/.test(low)
      || (low.indexOf('unauthorized') >= 0 && low.indexOf('client') < 0)
      || /未登录|登录失效|登录已失效|登录过期|令牌无效|令牌已过期|会话失效|请先登录|请重新登录/.test(msg);
  }
  function isWebNoRefreshActive(cred, origin) {
    if (!(cred && cred.webNoRefresh && cred.webNoRefreshAt && (Date.now() - Number(cred.webNoRefreshAt)) < 86400000)) return false;
    if (origin && cred.webNoRefreshOrigin && String(cred.webNoRefreshOrigin) !== String(origin)) return false;
    return true;
  }
  async function refreshNewApiSession(st, cred, base, fetcher, refOpts) {
    try {
      var freshExp = getCred(st);
      if (freshExp && freshExp.webAccessToken && Number(freshExp.webAccessExp || 0) > Number(cred.webAccessExp || 0)) {
        cred.webAccessToken = freshExp.webAccessToken;
        cred.webAccessExp = freshExp.webAccessExp;
        if (freshExp.webSid) cred.webSid = freshExp.webSid;
      }
    } catch (eFreshExp) { typeof diagSwallow === 'function' && diagSwallow('02:3871', eFreshExp); }
    if (isWebNoRefreshActive(cred)) return false;
    if (cred.webAccessToken && cred.webAccessExp && cred.webAccessExp > Date.now() + 30000) return true;
    var rk = acctKeyOf(st);
    if (_newApiRefreshInFlight[rk]) {
      var sharedRes = await _newApiRefreshInFlight[rk];
      if (sharedRes === true) {
        var latestC = getCred(st) || {};
        if (latestC.webAccessToken) {
          cred.webAccessToken = latestC.webAccessToken;
          cred.webAccessExp = latestC.webAccessExp;
          if (latestC.webSid) cred.webSid = latestC.webSid;
          cred.sessionOk = true;
        }
      }
      return sharedRes;
    }
    var originKey = base || siteOrigin(st) || rk;
    var prevTail = _newApiRefreshOriginTail[originKey] || Promise.resolve();
    /* INT-4：与后台 Rust 同一把原生刷新锁（apiOrigin|acctKey）；
       锁忙（后台正在刷新）返回 false 跳过，绝不并发轮换会话。
       进锁后先复检落盘凭据，后台刚刷完就直接采用不再 POST。 */
    var runInnerLocked = async function () {
      var locked = await withNativeRefreshLock(st, async function () {
        try {
          var fresh2 = getCred(st);
          if (fresh2 && fresh2.webAccessToken && Number(fresh2.webAccessExp || 0) > Date.now() + 30000) {
            cred.webAccessToken = fresh2.webAccessToken;
            cred.webAccessExp = fresh2.webAccessExp;
            if (fresh2.webSid) cred.webSid = fresh2.webSid;
            cred.sessionOk = true;
            return true;
          }
        } catch (eFresh2) { typeof diagSwallow === 'function' && diagSwallow('02:refreshNewApiSession:freshInLock', eFresh2); }
        return _refreshNewApiSessionInner(st, cred, base, fetcher, rk, refOpts);
      });
      return locked.acquired ? locked.result : false;
    };
    var pRef = prevTail.then(runInnerLocked, runInnerLocked);
    var tailRef = pRef.then(function () {}, function () {});
    _newApiRefreshOriginTail[originKey] = tailRef;
    tailRef.then(function () { if (_newApiRefreshOriginTail[originKey] === tailRef) delete _newApiRefreshOriginTail[originKey]; });
    _newApiRefreshInFlight[rk] = pRef;
    try { return await pRef; } finally { if (_newApiRefreshInFlight[rk] === pRef) delete _newApiRefreshInFlight[rk]; }
  }
  var _NA_REF403_LS = 'jz_na_ref403_cool_v1';
  var _newApiRefreshNonAuth403At = (function () {
    var m = {};
    try {
      var raw = localStorage.getItem(_NA_REF403_LS);
      var obj = raw ? JSON.parse(raw) : null;
      var now = Date.now();
      if (obj && typeof obj === 'object') {
        Object.keys(obj).forEach(function (k) { if (Number(obj[k]) > now) m[k] = Number(obj[k]); });
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:3908', e); }
    return m;
  })();
  function clearRefresh403Cooldown(st) {
    if (!st) return;
    var k = acctKeyOf(st);
    delete _newApiRefreshDeadAt[k];
    if (typeof _newApiRefreshNonAuth403At === 'object' && _newApiRefreshNonAuth403At) {
      delete _newApiRefreshNonAuth403At[k];
      if (typeof _saveNaRef403Cool === 'function') _saveNaRef403Cool();
    }
    try {
      if (typeof _sub2Refresh403CoolAt === 'object' && _sub2Refresh403CoolAt) {
        delete _sub2Refresh403CoolAt[k];
        if (typeof _saveS2Ref403Cool === 'function') _saveS2Ref403Cool();
      }
    } catch (eS2) { typeof diagSwallow === 'function' && diagSwallow('02:3924', eS2); }
    try {
      var cr = getCred(st);
      if (cr && cr.bgExpiredAlertUntil) { delete cr.bgExpiredAlertUntil; setCred(st, cr); }
    } catch (eBg) { typeof diagSwallow === 'function' && diagSwallow('02:3928', eBg); }
    try {
      if (window.MuseBridge && typeof MuseBridge.clearBgExpiredCooldown === 'function') {
        MuseBridge.clearBgExpiredCooldown(k);
      }
    } catch (eBr) { typeof diagSwallow === 'function' && diagSwallow('02:3933', eBr); }
  }
  function _saveNaRef403Cool() {
    try {
      var now = Date.now(), out = {};
      Object.keys(_newApiRefreshNonAuth403At).forEach(function (k) {
        if (Number(_newApiRefreshNonAuth403At[k]) > now) out[k] = Number(_newApiRefreshNonAuth403At[k]);
      });
      localStorage.setItem(_NA_REF403_LS, JSON.stringify(out));
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:3942', e); }
  }
  async function _refreshNewApiSessionInner(st, cred, base, fetcher, rk, refOpts) {
    var skipSwRef = !!(refOpts && refOpts.skipSwitchSession);
    var initialAuth = sessionRequestStamp(st);
    var fetch1 = fetcher || sessionFetch;
    var deadUntil = _newApiRefreshDeadAt[rk];
    if (deadUntil && Date.now() < deadUntil) return 'unauthorized';
    var cool403Until = _newApiRefreshNonAuth403At[rk];
    if (cool403Until && Date.now() < cool403Until) return false;
    /* P1: 已按 origin 串行，进门先把 live cookie 切到本账号再呈递 refresh（重登保底核验期 skipSwitchSession 禁止回填旧备份） */
    if (!skipSwRef && typeof switchNativeAcctSession === 'function' && (hasSameOriginPeer(st) || !cred.sessionOk)) {
      if (!await switchRefreshSession(st)) throw new Error('会话切换未确认');
      checkSessionReply(st, null, initialAuth);
    }
    var headers = { 'Origin': base, 'Referer': base + '/' };
    /* v2.2.4：换令牌请求同样带用户 ID 头（要头的那类站中间件对全组接口一视同仁） */
    var uid0 = cred.userId || cred.webUserId;
    if (uid0) { headers['New-Api-User'] = String(uid0); if (st && st.veloera) headers['Veloera-User'] = String(uid0); }
    if (cred.webSid) headers['X-Auth-Session'] = cred.webSid;
    var res = await fetch1(base + '/api/user/auth/refresh', { method: 'POST', headers: headers, timeoutMs: 6000 });
    if (res && res.status === 403 && res.text && res.text.indexOf('AUTH_ORIGIN_FORBIDDEN') >= 0 && hasWebFetch()) {
      var wfReq = { method: 'POST', headers: headers, acctKey: rk };
      if (hasSameOriginPeer(st)) {
        res = await withOriginWebLock(base, async function () {
          if (!skipSwRef) {
            await prepareAccountWebRequest(st);
            checkSessionReply(st, null, initialAuth);
          }
          return await webFetch(base + '/api/user/auth/refresh', wfReq);
        });
      } else {
        res = await webFetch(base + '/api/user/auth/refresh', wfReq);
      }
    }
    checkSessionReply(st, null, initialAuth);
    if (res.status === 409 && res.text && res.text.indexOf('AUTH_REFRESH_RACE') >= 0) {
      await new Promise(function (r) { setTimeout(r, 300); });
      res = await fetch1(base + '/api/user/auth/refresh', { method: 'POST', headers: headers });
    }
    if (res.status === 409 && res.text && res.text.indexOf('AUTH_SESSION_MISMATCH') >= 0 && cred.webSid) {
      delete cred.webSid;
      var headers2 = { 'Origin': base, 'Referer': base + '/' };
      attachNewApiUser(headers2, st, uid0);
      res = await fetch1(base + '/api/user/auth/refresh', { method: 'POST', headers: headers2 });
    }
    checkSessionReply(st, null, initialAuth);
    if (res.status === 404 || res.status === 405) {
      var now404 = Date.now();
      cred.webNoRefresh = true; cred.webNoRefreshAt = now404; try { cred.webNoRefreshOrigin = new URL(base).origin; } catch (eO) { typeof diagSwallow === 'function' && diagSwallow('02:noRefreshOrigin', eO); }
      var fresh404 = getCred(st) || {};
      fresh404.webNoRefresh = true; fresh404.webNoRefreshAt = now404; try { fresh404.webNoRefreshOrigin = new URL(base).origin; } catch (eO2) { typeof diagSwallow === 'function' && diagSwallow('02:noRefreshOrigin2', eO2); }
      setCred(st, fresh404);
      return false;
    }
    if ((res.status === 401 || res.status === 403) && !wafShielded(res) && fetch1 !== webFetch && hasWebFetch()) {
      try {
        var wfRetryReq = { method: 'POST', headers: headers, acctKey: rk };
        var resWf = hasSameOriginPeer(st)
          ? await withOriginWebLock(base, async function () {
              if (!skipSwRef) {
                await prepareAccountWebRequest(st);
                checkSessionReply(st, null, initialAuth);
              }
              return await webFetch(base + '/api/user/auth/refresh', wfRetryReq);
            })
          : await webFetch(base + '/api/user/auth/refresh', wfRetryReq);
        if (resWf && resWf.ok) res = resWf;
      } catch (eWfR) { typeof diagSwallow === 'function' && diagSwallow('02:4001', eWfR); }
    }
    checkSessionReply(st, null, initialAuth);
    if (loginProbeVerdict(res) === 'congested') {
      // 渠道拥堵：保留令牌/sessionOk，短冷却后自动再试，不判掉线。
      _newApiRefreshNonAuth403At[rk] = Date.now() + 60 * 1000;
      _saveNaRef403Cool();
      return false;
    }
    if ((res.status === 401 || res.status === 403) && !wafShielded(res)) {
      if (res.status === 403 && !isAuthDead403(res)) {
        // P1-2: 非鉴权 403 保留令牌并加 5 分钟冷却，避免反复空打 refresh
        _newApiRefreshNonAuth403At[rk] = Date.now() + 5 * 60 * 1000;
        _saveNaRef403Cool();
        return false;
      }
      _newApiRefreshDeadAt[rk] = Date.now() + 60000;
      var dirtyAuth = false;
      if (cred.webAccessToken) { delete cred.webAccessToken; dirtyAuth = true; }
      if (cred.webAccessExp) { delete cred.webAccessExp; dirtyAuth = true; }
      if (cred.sessionOk) { cred.sessionOk = false; dirtyAuth = true; }
      if (dirtyAuth) {
        // Merge into freshest cred; only clear fields still matching the
        // snapshot this refresh started from.
        var freshAuth = getCred(st) || {};
        if (!cred.webAccessToken && freshAuth.webAccessToken
            && freshAuth.sessionAt && cred.sessionAt && freshAuth.sessionAt > cred.sessionAt) {
          // a newer rotation landed meanwhile; keep it
        } else {
          delete freshAuth.webAccessToken;
          delete freshAuth.webAccessExp;
          freshAuth.sessionOk = false;
          setCred(st, freshAuth);
        }
      }
      return 'unauthorized';
    }
    if (isLoginPageHtml(res)) {
      _newApiRefreshDeadAt[rk] = Date.now() + 60000;
      if (cred.sessionOk) {
        cred.sessionOk = false;
        var freshLp = getCred(st) || {};
        freshLp.sessionOk = false;
        setCred(st, freshLp);
      }
      return 'unauthorized';
    }
    if (!res.ok) return false;
    var j = null;
    try { j = JSON.parse(res.text); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:4043', e); }
    var bundle = (j && j.data && typeof j.data === 'object') ? j.data : j;
    if (!bundle || typeof bundle.access_token !== 'string' || !bundle.access_token) return false;
    // Refresh identity check: bundle user must match the expected account.
    var bundleUid = bundle.user && bundle.user.id != null ? String(bundle.user.id) : '';
    if (uid0 && bundleUid && String(uid0) !== bundleUid) return 'unauthorized';
    cred.webAccessToken = bundle.access_token;
    /* v2.3.7：回包附带的用户对象暂存起来——self 若缺累计字段，
       fetchNewApi 会按序咨询它合并补齐（来源纪律见 fetchNewApi 注） */
    if (bundle.user && typeof bundle.user === 'object') mergeUserByStation[acctKeyOf(st)] = bundle.user;
    var exp = Number(bundle.access_expires_at) || 0;
    cred.webAccessExp = exp > 1e12 ? exp : (exp > 0 ? exp * 1000 : Date.now() + 10 * 60 * 1000);
    if (bundle.session && bundle.session.sid) cred.webSid = String(bundle.session.sid);
    cred.sessionOk = true;
    cred.sessionAt = Date.now();
    // Merge only refresh fields into the freshest cred, never whole-object
    // overwrite of a possibly newer rotation.
    var freshOk = getCred(st) || {};
    freshOk.webAccessToken = cred.webAccessToken;
    freshOk.webAccessExp = cred.webAccessExp;
    if (cred.webSid) freshOk.webSid = cred.webSid;
    delete cred.webNoRefresh;
    delete cred.webNoRefreshAt;
    delete cred.webNoRefreshOrigin;
    delete freshOk.webNoRefresh;
    delete freshOk.webNoRefreshAt;
    delete freshOk.webNoRefreshOrigin;
    freshOk.sessionOk = true;
    freshOk.sessionAt = cred.sessionAt;
    if (!setCred(st, freshOk, { requireGen:initialAuth.gen })) {
      throw Object.assign(new Error('登录资料未保存，保留原快照'), {identityWriteFailed:true});
    }
    cred.credGen = freshOk.credGen;
    if (typeof saveNativeAcctSession === 'function' && (!hasSameOriginPeer(st) || !st._isRunner || (st._parentSt && st._parentSt.activeAcctId === st._acctId))) {
      try {
        if (!await switchRefreshSession(st, null, true)) throw new Error('会话快照未确认');
      } catch (eSvRef) { typeof diagSwallow === 'function' && diagSwallow('02:4072', eSvRef); }
    }
    return true;
  }

  /* ---------- 传输兜底（v2.2.3）：借登录窗口本身读数 ----------
     真机实证：有的站（AgentRouter）在新版里重新登录后，原生 sessionFetch
     仍恒 401——登录窗里明明是登录态。窗口环境与原生请求之间的差别逐个
     猜不完，本版换打法，不再猜站点把凭证藏哪：
     会话读数先走原生 sessionFetch；被拒（401/403）时自动降级为网页内
     读数（webFetch：原生在与登录窗共享登录态的离屏 WebView 里、以站点
     页面自己的身份发同样的请求）。哪条通了按站记 transportResolved，
     下次直走通的那条。登录探针已读到的数据优先于一切传输、一次性消费。 */
  function stationFetcher(st, fOpts) {
    var skipCkMark = !!(fOpts && fOpts.skipCheckinMark);
    var ak = acctKeyOf(st);
    var bothUnauth = false;
    var wafPageTried = false; /* v4.0.87：WAF 盾每轮刷新只降级离屏页读一次 */
    function eatUserRaw(res) {
      if (res && res.userRaw) {
        try {
          var uo = JSON.parse(res.userRaw);
          if (uo && typeof uo === 'object') {
            var curC = getCred(st) || {};
            var expUid = curC.webUserId ? String(curC.webUserId) : '';
            var gotUid = (uo.id != null && String(uo.id) !== '' && String(uo.id) !== '-1') ? String(uo.id) : '';
            if (expUid && gotUid && expUid !== gotUid) return res;
            if (hasSameOriginPeer(st) && (!expUid || !gotUid || expUid !== gotUid)) return res;
            if (!skipCkMark) noteCheckinFromUser(st, uo);
            mergeUserByStation[ak] = uo;
          }
        } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:4103', e); }
      }
      return res;
    }
    function eatDate(res) {
      noteServerDate(st, res);
      return res;
    }
    function stopped() { return !!(fOpts && ((fOpts.abortCtl && fOpts.abortCtl.stopped) ||
      (typeof fOpts.isStopped === 'function' && fOpts.isStopped()))); }
    return async function (url, opts) {
      if (stopped()) return {ok:false,status:0,text:'',cancelled:true};
      var hits = probeHitsByStation[ak];
      /* 登录窗只缓存同源只读探针。签到提交、领取型 GET 和令牌轮换必须真正发出。 */
      if (hits && String((opts && opts.method) || 'GET').toUpperCase() === 'GET'
          && !(opts && opts.noResend) && originOf(url) === siteOrigin(st)) {
        var pn = String(url).replace(/^https?:\/\/[^/]+/i, '').split('?')[0];
        if (Object.prototype.hasOwnProperty.call(hits, pn)) {
          var body = hits[pn];
          delete hits[pn];
          st._sessionVia = 'probe';
          return { ok: true, status: 200, text: body };
        }
      }
      var reqOpts = Object.assign({}, opts || {}, { acctKey: ak });
      if (st && (st.customHeaders || st.hasSensitiveHeaders)) {
        reqOpts.headers = applyStationCustomHeaders(st, reqOpts.headers || {});
      }
      var isPeer = hasSameOriginPeer(st);
      var reqAuth = !!(reqOpts.headers && (reqOpts.headers.Authorization || reqOpts.headers.authorization));
      var preferNativeIso = !!(isPeer && (reqAuth || (window.MuseBridge && typeof MuseBridge.sessionFetchEx === 'function')));
      async function runLockedWebFetch() {
        var orgW = siteOrigin(st) || originOf(url);
        if (!isPeer) return eatUserRaw(eatDate(await webFetch(url, reqOpts)));
        return await withOriginWebLock(orgW, async function () {
          if (!(fOpts && fOpts.skipSwitchSession)) await prepareAccountWebRequest(st);
          return eatUserRaw(eatDate(await webFetch(url, reqOpts)));
        });
      }
      if (st.transportResolved === 'webview' && hasWebFetch() && !preferNativeIso) {
        st._sessionVia = 'webview';
        var wSticky = await runLockedWebFetch();
        if (stopped()) return {ok:false,status:0,text:'',cancelled:true};
        /* L6: 离屏 webview 粘滞传输遇到超时/网络错误时自动回退原生 sessionFetch 一次，
           原生读通即切回 native，防止单次偶发成功永久锁死在慢离屏通道 */
        if (wSticky && wSticky.status === 0 && !wSticky.cancelled) {
          var nFb = eatDate(await sessionFetch(url, reqOpts));
          if (stopped()) return {ok:false,status:0,text:'',cancelled:true};
          if (nFb && nFb.ok && !wafShielded(nFb)) {
            st.transportResolved = 'native';
            saveStations();
            st._sessionVia = 'native';
            return nFb;
          }
        }
        return wSticky;
      }
      var res = eatDate(await sessionFetch(url, reqOpts));
      if (stopped()) return {ok:false,status:0,text:'',cancelled:true};
      var wafNow = wafShielded(res);
      var _method = String(reqOpts.method || 'GET').toUpperCase();
      var _nonIdempotent = _method !== 'GET' && _method !== 'HEAD' && !reqOpts.allowResend;
      if (!_nonIdempotent && (res.status === 401 || res.status === 403 || wafNow) && hasWebFetch() && !(wafNow && wafPageTried)) {
        if (wafNow) wafPageTried = true;
        if ((res.status === 401 || res.status === 403) && !wafShielded(res) && bothUnauth && !reqAuth) {
          return res;
        }
        var wres = await runLockedWebFetch();
        if (wres.status && wres.status !== 401 && wres.status !== 403 && !wafShielded(wres)) {
          bothUnauth = false;
          if (!isPeer && wres.ok) { st.transportResolved = 'webview'; saveStations(); }
          st._sessionVia = 'webview';
          return wres;
        }
        if (wres.status === 401 || wres.status === 403) {
          if (!wafShielded(wres) && !reqAuth) bothUnauth = true;
          return wres;
        }
      }
      if (res.ok) st._sessionVia = 'native';
      return res;
    };
  }

  /* ---------- New API 适配器（令牌 / 会话两用） ----------
     接口同组：/api/status、/api/user/self、/api/log/self/stat。
     令牌模式带 Authorization + New-Api-User；会话模式先走上面的换令牌，
     换到就带 Bearer，换不到（经典代）就纯 Cookie。
     v2.2.4：会话模式同样带 New-Api-User——AgentRouter 现行 bundle 实证：
     其全局 API 客户端建实例时就把该头写死（值 = localStorage 'user' 对象的
     id，登录/OAuth 回调写 'user' 后重建实例），网页里每个 /api/* 请求都带；
     它的后端会话鉴权要求 Cookie 与该头双齐，缺头一律 401（真机三版实证）。
     用户 ID 来源优先级：令牌模式 userId > 探针带回的 webUserId。
     头在请求构造层统一附上，原生 sessionFetch / httpFetch 与网页内
     webFetch 三条传输拿到的都是同一份 headers。casa（判型落 Sub2 组）与
     freegg（新一代 Bearer 路、经典代纯 Cookie 路）带了此头均无害。 */
  /* ---------- 会话量（token 输入/输出/总量）共用助手 ----------
     数值多候选读取：依次探候选字段名，第一个有限数值命中才用，
     没实证的字段不写死单名、不猜。 */
  function pickNum(obj, names) {
    if (!obj || typeof obj !== 'object') return null;
    for (var i = 0; i < names.length; i++) {
      var v = obj[names[i]];
      if (v != null && v !== '' && isFinite(Number(v))) return Number(v);
    }
    return null;
  }
  function fmtTokens(n) {
    n = Number(n) || 0;
    if (n >= 1000000) return { v: Math.round(n / 100000) / 10, dec: 1, suffix: 'M' };
    if (n >= 1000) return { v: Math.round(n / 100) / 10, dec: 1, suffix: 'K' };
    return { v: n, dec: 0, suffix: '' };
  }
  function sessFromTokens(ti, to, ta, caliber, partial) {
    if (ti == null || to == null) return null;
    if (ta == null) ta = ti + to;
    return { i: fmtTokens(ti), o: fmtTokens(to), a: fmtTokens(ta), caliber: caliber, partial: !!partial };
  }
  /* New API 会话量（今日口径，与今日扣费对齐）。来源按序：
     1) stat 响应自带输入/输出拆分字段（多候选，命中才用）；
     2) /api/log/self 今日窗口分页实算每条 prompt/completion tokens，
        上限 10 页×100 条防失控；总数超上限只算已拉部分并标 partial，
        渲染层明示「今日部分」，不假装全量；
     3) stat 只有总量字段且分页失败 → 只报总量，输入/输出留空待接入，
        不拿总量拆假数。今日无消费日志（三数皆 0）是真读数，照实显示。 */
  var LOG_PAGE_CAP = 10;
  function sessFromStatSplit(statData) {
    var ti = pickNum(statData, ['prompt_tokens', 'input_tokens']);
    var to = pickNum(statData, ['completion_tokens', 'output_tokens']);
    var ta = pickNum(statData, ['total_tokens', 'token']);
    return sessFromTokens(ti, to, ta, '今日', false);
  }
  async function fetchNewApiSessLog(fetcher, headers, base, dayStart, nowS) {
    try {
      var sumI = 0, sumO = 0, sumQuota = 0, hasQuota = false, seen = 0, total = null, partial = false, got = false;
      /* v2.3.2（Q8/Q7）：只有确认到达真实末页（items 不满页 或 seen>=total）
         才算完整；中途某页 HTTP 失败、网络抛错或 JSON 解析失败，一律 break
         并保留已累加的 sumI/sumO 按 partial 报——不许整单丢弃、更不许把
         半截数据当全量。每页解析单独 try/catch，与外层兜底分开。 */
      var complete = false;
      function fetchLogPage(pNum) {
        return fetcher(base + '/api/log/self?type=2&start_timestamp=' + dayStart +
          '&end_timestamp=' + nowS + '&page=' + pNum + '&page_size=100', { headers: headers, timeoutMs: 5500 })
          .then(function (r) {
            if (!r || !r.ok) return null;
            var j = null;
            try { j = JSON.parse(r.text); } catch (e) { return null; }
            var d = (j && j.data) || null;
            var items = Array.isArray(d) ? d : (d && Array.isArray(d.items) ? d.items : null);
            return items ? { d: d, items: items } : null;
          }).catch(function () { return null; });
      }
      var p1 = await fetchLogPage(1);
      if (p1) {
        got = true;
        if (p1.d && typeof p1.d.total === 'number') total = p1.d.total;
        for (var k1 = 0; k1 < p1.items.length; k1++) {
          sumI += pickNum(p1.items[k1], ['prompt_tokens', 'input_tokens']) || 0;
          sumO += pickNum(p1.items[k1], ['completion_tokens', 'output_tokens']) || 0;
          var q1 = pickNum(p1.items[k1], ['quota']);
          if (q1 != null) { sumQuota += q1; hasQuota = true; }
        }
        seen += p1.items.length;
        if (p1.items.length < 100 || (total != null && seen >= total)) {
          complete = true;
        } else if (total != null && total > seen) {
          /* 已知总条数：剩余页 3 路并发拉取，提速 2.5~3 倍 */
          var maxPage = Math.min(LOG_PAGE_CAP, Math.ceil(total / 100));
          var allOk = true;
          for (var ps = 2; ps <= maxPage; ps += 5) {
            var batchPs = [];
            for (var pb = ps; pb < ps + 5 && pb <= maxPage; pb++) batchPs.push(fetchLogPage(pb));
            var resArr = await Promise.all(batchPs);
            for (var ri = 0; ri < resArr.length; ri++) {
              var pr = resArr[ri];
              if (!pr) { allOk = false; break; }
              for (var kk = 0; kk < pr.items.length; kk++) {
                sumI += pickNum(pr.items[kk], ['prompt_tokens', 'input_tokens']) || 0;
                sumO += pickNum(pr.items[kk], ['completion_tokens', 'output_tokens']) || 0;
                var qk = pickNum(pr.items[kk], ['quota']);
                if (qk != null) { sumQuota += qk; hasQuota = true; }
              }
              seen += pr.items.length;
            }
            if (!allOk) break;
          }
          if (allOk && seen >= total) complete = true;
        } else {
          for (var p = 2; p <= LOG_PAGE_CAP; p++) {
            var pr2 = await fetchLogPage(p);
            if (!pr2) break;
            for (var k2 = 0; k2 < pr2.items.length; k2++) {
              sumI += pickNum(pr2.items[k2], ['prompt_tokens', 'input_tokens']) || 0;
              sumO += pickNum(pr2.items[k2], ['completion_tokens', 'output_tokens']) || 0;
              var q2 = pickNum(pr2.items[k2], ['quota']);
              if (q2 != null) { sumQuota += q2; hasQuota = true; }
            }
            seen += pr2.items.length;
            if (pr2.items.length < 100) { complete = true; break; }
          }
        }
      }
      partial = got && !complete;
      if (got && seen > 0) {
        var rSess = sessFromTokens(sumI, sumO, sumI + sumO, '今日', partial) || { i: null, o: null, a: '0', caliber: '今日', partial: partial };
        if (hasQuota) { rSess._quotaSum = sumQuota; rSess._quotaComplete = complete; }
        return rSess;
      }
      if (got && seen === 0) {
        var zSess = sessFromTokens(0, 0, 0, '今日', false);
        if (zSess) { zSess._quotaSum = 0; zSess._quotaComplete = true; }
        return zSess;
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:4283', e); }
    return null;
  }
  /* Sub2 会话量：dashboard/stats 的今日 token 字段（星驰前端取证实证
     today_input_tokens / today_output_tokens / today_tokens 确实存在） */
  function sub2SessFromStats(stats) {
    if (!stats || typeof stats !== 'object') return null;
    var ti = pickNum(stats, ['today_input_tokens', 'today_prompt_tokens']);
    var to = pickNum(stats, ['today_output_tokens', 'today_completion_tokens']);
    var ta = pickNum(stats, ['today_tokens', 'today_total_tokens']);
    return sessFromTokens(ti, to, ta, '今日', false);
  }

  function extractPointsFromObj(obj) {
    if (!obj || typeof obj !== 'object') return null;
    var ks = ['points_balance', 'point_balance', 'balance_points', 'available_points', 'remaining_points', 'current_points', 'credit_points', 'points', 'point', 'integral', 'score_balance'];
    var pools = [obj];
    if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) pools.push(obj.data);
    if (obj.account && typeof obj.account === 'object') pools.push(obj.account);
    if (obj.data && obj.data.account && typeof obj.data.account === 'object') pools.push(obj.data.account);
    if (obj.wallet && typeof obj.wallet === 'object') pools.push(obj.wallet);
    if (obj.user && typeof obj.user === 'object') pools.push(obj.user);
    for (var pi = 0; pi < pools.length; pi++) {
      var p = pools[pi];
      for (var ki = 0; ki < ks.length; ki++) {
        var v = p[ks[ki]];
        if (v != null && v !== '' && isFinite(Number(v))) {
          var n = Number(v);
          if (n >= 0 && n < 1e9) return n;
        }
      }
      if (p.points_account && typeof p.points_account === 'object') {
        var pa = p.points_account;
        var pv = pa.balance != null ? pa.balance : (pa.points != null ? pa.points : pa.amount);
        if (pv != null && pv !== '' && isFinite(Number(pv)) && Number(pv) >= 0) return Number(pv);
      }
    }
    return null;
  }
  async function probeDualPointsApi(st, headers, fetcher, fam, skipCkMark) {
    if (!st || !fetcher) return null;
    var rootSt = (st && st._parentSt) || st;
    var now = Date.now();
    if (!rootSt._ptsApiPath && rootSt._ptsApiAbsentAt && (now - Number(rootSt._ptsApiAbsentAt)) < 6 * 3600 * 1000) return null;
    var base = siteOrigin(st);
    var paths = rootSt._ptsApiPath
      ? [rootSt._ptsApiPath]
      : (fam === 'sub2'
          ? ['/api/v1/points/account', '/api/v1/points/balance', '/api/v1/points', '/api/v1/user/points']
          : ['/api/points/account', '/api/points/balance', '/api/points', '/api/user/points', '/api/user/points/balance', '/api/points/info']);
    for (var i = 0; i < paths.length; i++) {
      var pth = paths[i];
      try {
        var r = await fetcher(base + pth, { headers: headers, timeoutMs: 4500 });
        if (!r || !r.ok) continue;
        var j = parseJsonSafe(r.text);
        if (!j || j.success === false) continue;
        var pts = extractPointsFromObj(j);
        if (pts == null && j.data && typeof j.data === 'object') {
          var dBal = j.data.balance != null ? j.data.balance : (j.data.amount != null ? j.data.amount : null);
          if (dBal != null && isFinite(Number(dBal)) && Number(dBal) >= 0) pts = Number(dBal);
        }
        if (pts != null) {
          rootSt._ptsApiPath = pth;
          delete rootSt._ptsApiAbsentAt;
          if (!skipCkMark && typeof noteCheckinFromUser === 'function') {
            noteCheckinFromUser(st, (j.data && typeof j.data === 'object') ? j.data : j);
          }
          return pts;
        }
      } catch (ePts) { typeof diagSwallow === 'function' && diagSwallow('02:probeDualPts', ePts); }
    }
    if (rootSt._ptsApiPath) { delete rootSt._ptsApiPath; }
    rootSt._ptsApiAbsentAt = now;
    return null;
  }
  async function fetchNewApi(st, cred, useSession, opts) {
    var fastMode = !!(opts && opts.fast);
    var skipCkMark = !!(opts && opts.skipCheckinMark);
    var base = siteOrigin(st);
    var fetcher = useSession ? stationFetcher(st, opts) : async function (u, o) {
      var r = await bridgeFetch(u, o);
      noteServerDate(st, r);
      return r;
    };
    var tokUid = cred.userId || cred.webUserId;
    var headers = useSession ? {} : { 'Authorization': cred.token };
    if (!useSession) attachNewApiUser(headers, st, tokUid);
    if (useSession) {
      var uid = cred.userId || cred.webUserId;
      if (uid) { headers['New-Api-User'] = String(uid); if (st.veloera) headers['Veloera-User'] = String(uid); }
      var refRes = opts && opts.readOnlyProbe ? false : await refreshNewApiSession(st, cred, base, fetcher, opts);
      if (refRes === 'unauthorized') throw loginFail('POST /api/user/auth/refresh', { status: 401 });
      if (cred.webAccessToken) headers['Authorization'] = 'Bearer ' + cred.webAccessToken;
    }
    var hadCachedUnit = !!st.quotaPerUnit;
    var unit = st.quotaPerUnit || 500000;
    var dt0 = new Date(); dt0.setHours(0, 0, 0, 0);
    var dayStart = Math.floor(dt0.getTime() / 1000);
    var nowS = Math.floor(Date.now() / 1000) + 60;
    /* v2.3.8 提速②：headers 就绪后，self / status / 签到探针 / stat /
       日志分页五路互相独立——同一批同时起跑，不再逐个串行干等；结果
       的消费顺序与口径和旧串行版完全一致（status 只供换算率、探针只
       回写签到态、stat 拆分字段优先于日志分页实算）。各路的跳过条件：
       · status：换算率当日缓存命中就不发（提速⑤，慢变信息按站缓存）；
       · 签到探针：今日已确认签到的站不发（提速④）；
       · 其余三路恒发。单路失败按各自旧口径处理（status 失败不挡主
       数据、探针静默跳过），不许为了快放假数据出来。
       Bearer 被拒的轮换兜底（下方）会整批以新 headers 重发一次。 */
    function fireExtras(hd) {
      return {
        sresP: (st.quotaPerUnit && st.quotaDay === todayStr()) ? null
          : fetcher(base + '/api/status', { headers: hd, timeoutMs: 4500 }),
        kresP: (!fastMode && useSession && !checkinToday(st))
          ? fetcher(base + (st.veloera ? '/api/user/check_in_status' : '/api/user/checkin'), { headers: hd, timeoutMs: 5000 })
          : null,
        tresP: fastMode ? null : fetcher(base + '/api/log/self/stat?type=2&start_timestamp=' + dayStart +
          '&end_timestamp=' + nowS, { headers: hd, timeoutMs: 6000 }),
        logP: fastMode ? null : fetchNewApiSessLog(fetcher, hd, base, dayStart, nowS)
      };
    }
    function fireBatch(hd, probeFirst) {
      var b = { issued: sessionRequestStamp(st), uresP: fetcher(base + '/api/user/self', { headers: hd, timeoutMs: 8500 }), sresP: null, kresP: null, tresP: null, logP: null, deferred: !!probeFirst };
      if (!probeFirst) Object.assign(b, fireExtras(hd));
      return b;
    }
    var wasVeloera = !!st.veloera;
    var probeFirst = !!(useSession && !cred.sessionOk);
    var batch = fireBatch(headers, probeFirst);
    var ures = await batch.uresP;
    checkSessionReply(st, opts, batch.issued);
    if (!useSession && (ures.status === 401 || (ures.status === 403 && isAuthDead403(ures))) && !wafShielded(ures)
        && hasAnyAuth(st, cred)) {
      var sessFetcherFb = stationFetcher(st, opts);
      if ((await refreshNewApiSession(st, cred, base, sessFetcherFb, opts)) === true && cred.webAccessToken) {
        useSession = true;
        fetcher = sessFetcherFb;
        var hdFb = {};
        attachNewApiUser(hdFb, st, cred.userId || cred.webUserId);
        hdFb['Authorization'] = 'Bearer ' + cred.webAccessToken;
        headers = hdFb;
        batch = fireBatch(headers, false);
        ures = await batch.uresP;
        checkSessionReply(st, opts, batch.issued);
      }
    }
    if (useSession && !(opts && opts.readOnlyProbe) && (ures.status === 401 || (ures.status === 403 && isAuthDead403(ures))) && headers.Authorization && !wafShielded(ures)) {
      var currentAuth = getCred(st) || {};
      if (currentAuth.webAccessToken !== cred.webAccessToken) throw Object.assign(new Error('会话已更新'), {staleSession:true});
      delete currentAuth.webAccessToken; delete currentAuth.webAccessExp;
      if (!setCred(st, currentAuth, {requireGen:batch.issued.gen})) throw Object.assign(new Error('会话已更新'), {staleSession:true});
      delete cred.webAccessToken; delete cred.webAccessExp; cred.credGen = currentAuth.credGen;
      fetcher = stationFetcher(st, opts);
      if ((await refreshNewApiSession(st, cred, base, fetcher, opts)) === true) {
        var headers3 = {};
        var uid3 = cred.userId || cred.webUserId;
        attachNewApiUser(headers3, st, uid3);
        headers3['Authorization'] = 'Bearer ' + cred.webAccessToken;
        headers = headers3;
        batch = fireBatch(headers, false);
        ures = await batch.uresP;
        checkSessionReply(st, opts, batch.issued);
      }
    }
    checkSessionReply(st, opts);
    if (useSession && isLoginPageHtml(ures)) throw loginFail('GET /api/user/self', ures);
    if (useSession && wafShielded(ures)) throw apiFail('GET /api/user/self (人机盾拦截)', ures);
    if (typeof accountBannedSemantics === 'function' && accountBannedSemantics(ures)) {
      var eBanNa = new Error('账号已被封禁');
      eBanNa.accountBanned = true;
      eBanNa.banReason = typeof extractBanReason === 'function' ? extractBanReason(ures) : '账号已被封禁';
      throw eBanNa;
    }
    if (useSession && (ures.status === 401 || (ures.status === 403 && isAuthDead403(ures)))) throw loginFail('GET /api/user/self', ures);
    if (batch.deferred && ures && ures.ok) Object.assign(batch, fireExtras(headers));
    if (!ures.ok) {
      var eNa = apiFail('GET /api/user/self', ures);
      eNa.httpStatus = ures.status;
      eNa.rawText = String(ures.text || '').slice(0, 300);
      if (/ACCESS_TOKEN_LEGACY_RETIRED/i.test(eNa.rawText)) eNa.legacyRetired = true;
      if (ures.status === 404 || ures.status === 405) eNa.familyAbsent = true;
      throw eNa;
    }
    var uj = null;
    try { uj = JSON.parse(ures.text); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:4396', e); }
    if (!uj || uj.success === false || !uj.data) {
      if (uj && uj.success === false && typeof accountBannedSemantics === 'function' && accountBannedSemantics({ status: 403, text: ures.text })) {
        var eBanNa2 = new Error('账号已被封禁');
        eBanNa2.accountBanned = true;
        eBanNa2.banReason = typeof extractBanReason === 'function' ? extractBanReason(ures) : (uj.message || '账号已被封禁');
        throw eBanNa2;
      }
      if (useSession) {
        // success:false/非 JSON 不等于掉线：拥堵/未知保留登录态，
        // 只有结构化鉴权死消息才判失效（登录态还在却显示掉线根源）。
        var _verdictNa = loginProbeVerdict(ures);
        if (_verdictNa === 'dead') throw loginFail('GET /api/user/self', ures);
        var eNa2 = apiFail('GET /api/user/self', ures);
        if (_verdictNa === 'congested') eNa2.congested = true;
        if (!uj) eNa2.familyAbsent = true;
        throw eNa2;
      }
      throw new Error('接口返回异常');
    }
    var dd = uj.data;
    checkSessionReply(st, opts);
    if (useSession && (!dd || typeof dd !== 'object' || Array.isArray(dd) || !Object.keys(dd).length))
      throw new Error('身份接口没有返回有效用户资料');
    if (dd && typeof dd === 'object' && (dd.status === 2 || dd.status === 'banned' || dd.status === 'disabled' || dd.status === 'suspended' || dd.banned === true)) {
      var eBanNa3 = new Error('账号已被封禁');
      eBanNa3.accountBanned = true;
      eBanNa3.banReason = String(dd.ban_reason || dd.banReason || dd.disabled_reason || '站点标记账号状态为已禁用/封禁');
      throw eBanNa3;
    }
    if (useSession && dd && typeof dd === 'object') {
      assertNoCrossAccount(st, cred, dd);
      saveUserIdentityToCred(st, getCred(st) || cred, dd, null);
    }
    /* v2.3.1：self 的用户对象若带布尔签到字段（checked_in 等），顺手回写
       今日已签——别处（如别的设备/网页）签的到也能被 App 捕捉到 */
    if (!skipCkMark) noteCheckinFromUser(st, dd);
    /* status 消费：只是换算率来源，非关键，失败不挡主数据（v2.2.1）；
       拉到就落当日缓存（st.quotaDay），下次刷新直接跳过 */
    var statusFailed = false;
    if (batch.sresP) {
      var sres = await batch.sresP;
      statusFailed = !sres.ok;
      if (sres.ok) {
        try {
          var sj = JSON.parse(sres.text);
          /* v2.5.2：status 一次读取合并落缓存——换算率＋展示货币
             配置（quota_display_type/汇率）同源同读 */
          applyStatusData(st, sj && sj.data);
          if (st.quotaPerUnit) unit = st.quotaPerUnit;
          /* v2.5.1 Veloera 变体信号：/api/status 带 check_in_enabled
             字段即是该变体（New API 分叉、签到端点独有——家族调研
             2026-12-06 镜像源码 controller/misc.go:77）。字段在就
             记变体、值记开关；只认这个信号，不按站名猜 */
          if (sj && sj.data && 'check_in_enabled' in sj.data) {
            st.veloera = true;
            st.veloeraCk = sj.data.check_in_enabled === true;
            if (!wasVeloera && !fastMode && useSession && !checkinToday(st)) {
              var vHd = Object.assign({}, headers);
              var vUid = cred.userId || cred.webUserId;
              if (vUid) vHd['Veloera-User'] = String(vUid);
              batch.kresP = fetcher(base + '/api/user/check_in_status', { headers: vHd, timeoutMs: 6500 });
            }
          }
        } catch (e) { statusFailed = true; }
      }
    }
    /* v2.3.3 B 路签到探针消费：self 不带签到字段的站（如 AgentRouter，
       真机实证刷新成功仍显示待签到），补探 New API 家族的签到状态接口
       （data.stats.checked_in_today，与 ckNewApi 的解析口径一致）。
       该接口在这类重登型站上可能不存在或未启用：404、报错、字段缺失
       一律静默跳过——跳过不算失败，不许影响主数据状态与「实时数据」
       标记。令牌模式不加此探；两路都命中不了就维持待签到，不许猜。 */
    if (batch.kresP && !skipCkMark) {
      try {
        var kres = await batch.kresP;
        if (kres && kres.ok) {
          var kj = null;
          try { kj = JSON.parse(kres.text); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:4466', e); }
          var kstats = (kj && kj.data && typeof kj.data === 'object') ? kj.data.stats : null;
          if (st.veloera) {
            /* Veloera 变体探针回包是 data.can_check_in：开关开着
               （veloeraCk===true）却不可签 = 今日已签（controller
               口径 can_check_in = 已开启 && 今日未签）；可签且还
               挂着「待接入」→ 经唯一写入口升「待签到」 */
            var vd = (kj && kj.data && typeof kj.data === 'object') ? kj.data : null;
            if (vd && 'can_check_in' in vd) {
              if (vd.can_check_in === false && st.veloeraCk === true) markCheckinDone(st);
              else if (vd.can_check_in === true) markCheckinWired(st);
            }
          } else if (!isReloginCk(st) && ((kstats && kstats.checked_in_today === true) ||
              (kj && kj.data && kj.data.checked_in_today === true))) {
            markCheckinDone(st);
          } else if (kj && kj.data && typeof kj.data === 'object' &&
                     kj.data.enabled !== false && st.checkin === 'pending' &&
                     (kstats || 'enabled' in kj.data)) {
            /* v2.5.1 家族通用：签到接口应答了签到形状（带 stats 或
               enabled）即证明该站有签到模块——自建站初始
               checkin='pending' 经唯一写入口升 'todo'（待签到），
               别永远挂「待接入」；enabled===false 是模块关着，不升。 */
            markCheckinWired(st);
          }
        }
      } catch (e) { /* 静默跳过：签到状态接口不可用不算刷新失败 */ }
    }
    /* stat 消费 + 会话量：stat 拆分字段优先，否则用同批并行拉的日志
       分页实算，再否则只有总量（口径与 v2.3.1 一致，见 fetchNewApiSess） */
    var tres = batch.tresP ? await batch.tresP : null;
    var fastSameDay = fastMode && liveUpdatedToday(st);
    var today = fastSameDay ? st.live.todayCost : null;
    var statFailed = fastSameDay ? !!(st.live && st.live.todayMissing) : true;
    var statData = null;
    if (tres && tres.ok) {
      try {
        var tj = JSON.parse(tres.text);
        if (tj && tj.data) statData = tj.data;
        if (tj && tj.data && typeof tj.data.quota === 'number') {
          today = tj.data.quota / unit;
          statFailed = false;
        }
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:4508', e); }
    }
    var sess = fastSameDay ? st.live.sess : sessFromStatSplit(statData);
    var _logRes = null;
    if (!fastMode && (!sess || today == null) && batch.logP) {
      _logRes = await batch.logP;
      if (!sess && _logRes) sess = _logRes;
    }
    if (!fastMode && !sess) {
      var taOnly = pickNum(statData, ['total_tokens', 'token']);
      if (taOnly != null) sess = { i: null, o: null, a: fmtTokens(taOnly), caliber: '今日', partial: false };
    }
    /* 当 /api/log/self/stat 不可用时，使用同批已拉取的官网 /api/log/self 今日消费明细真实 quota 汇总兜底（零额外请求、绝非估算） */
    if (!fastMode && today == null && _logRes && _logRes._quotaSum != null && isFinite(Number(_logRes._quotaSum))) {
      today = Number(_logRes._quotaSum) / unit;
      statFailed = !_logRes._quotaComplete;
    }
    /* v2.3.7 累计字段诚实化（freegg 真机实证：当次 self 响应体只有 quota、
       缺 used_quota/request_count，旧写法 Number(undefined)/unit = NaN 被
       渲染成 $0.00、Number(...)||0 把缺失硬吞成 0，于是「余额是真数、
       累计扣费 $0.00、累计请求 0」同屏出现——freegg 累计绝不可能是 0）。
       口径定死：余额与累计专属 /api/user/self 的响应体（dd）；
       dd 确实缺累计字段时，才按序从其他用户形来源合并补齐同名字段：
       ① auth/refresh 回包的 data.user（refreshNewApiSession 暂存）、
       ② webFetch 在站点源回读的 localStorage 用户对象（stationFetcher
       暂存）——合并只填 dd 缺的那一项，绝不用来源对象覆盖 dd 已有字段。
       合并后仍缺 → totalCost/requests 置 null，渲染层显示「— 待接入」，
       并记 cumMissing（详情出部分成功类注记、总览行不标满格实时）。
       字段真实为 0（新号没用过）是合法读数：pickNum 对 0 照实返回 0，
       不与「缺失」混淆。 */
    var rSnapNa = null;
    if (window.MuseBridge && typeof MuseBridge.rustParseStationSnapshot === 'function') {
      try { rSnapNa = parseJsonSafe(MuseBridge.rustParseStationSnapshot('newapi', ures.text || '', unit)); } catch (eRNa) { typeof diagSwallow === 'function' && diagSwallow('02:4533', eRNa); }
    }
    var balQ = (rSnapNa && rSnapNa.ok && rSnapNa.balance != null) ? (rSnapNa.balance * unit) : pickNum(dd, ['quota']);
    var usedQ = (rSnapNa && rSnapNa.ok && rSnapNa.totalCost != null) ? (rSnapNa.totalCost * unit) : pickNum(dd, ['used_quota']);
    var reqC = (rSnapNa && rSnapNa.ok && rSnapNa.requests != null) ? rSnapNa.requests : pickNum(dd, ['request_count']);
    if (usedQ == null || reqC == null) {
      var mergeSrc = mergeUserByStation[acctKeyOf(st)];
      if (mergeSrc && typeof mergeSrc === 'object') {
        if (usedQ == null) usedQ = pickNum(mergeSrc, ['used_quota']);
        if (reqC == null) reqC = pickNum(mergeSrc, ['request_count']);
      }
    }
    /* v2.4.0 并发活读（New API 系，机会性）：上游用户模型本无并发
       字段（freegg 已证实无），二开站（AgentRouter 等）若自加同名键
       才命中——先扫 self 用户对象，再扫暂存的用户形对象（来源含
       webFetch 回读的 localStorage 用户对象 userRaw，AgentRouter
       就靠这条）；扫不到就是没有，不许编数 */
    var concN = pickNum(dd, ['concurrency']);
    if (concN == null) {
      var mergeSrcC = mergeUserByStation[acctKeyOf(st)];
      if (mergeSrcC && typeof mergeSrcC === 'object') concN = pickNum(mergeSrcC, ['concurrency']);
    }
    var dualPtsNa = extractPointsFromObj(dd);
    if (dualPtsNa == null && mergeUserByStation[acctKeyOf(st)]) dualPtsNa = extractPointsFromObj(mergeUserByStation[acctKeyOf(st)]);
    if (dualPtsNa == null && !fastMode && useSession) {
      dualPtsNa = await probeDualPointsApi(st, headers, fetcher, 'newapi', skipCkMark);
    }
    if (dualPtsNa == null && st.live && st.live.points != null && isFinite(Number(st.live.points))) {
      dualPtsNa = Number(st.live.points);
    }
    return {
      balance: balQ == null ? null : balQ / unit,
      points: dualPtsNa,
      pointsAt: dualPtsNa != null ? Date.now() : (st.live && st.live.pointsAt ? st.live.pointsAt : null),
      totalCost: usedQ == null ? null : usedQ / unit,
      requests: reqC == null ? null : Math.round(reqC),
      todayCost: today,
      todayCostDay: today != null ? (typeof stationTodayStr === 'function' ? stationTodayStr(st) : todayStr()) : (fastSameDay && st.live ? st.live.todayCostDay : null),
      sess: sess,
      concurrency: concN,
      /* v2.2.1：stat 失败而主数据成功 → 详情 note 标「今日数据暂未读取到」；
         新站首次接入且 status 失败（无缓存换算率）→ 本次标部分成功，不算全 ok */
      todayMissing: statFailed,
      partial: statusFailed && !hadCachedUnit,
      cumMissing: (usedQ == null || reqC == null)
    };
  }

  /* ---------- Sub2API 适配器（星驰 / omniai，第一段扒前端定型） ----------
     登录后站点把令牌存在它自己页面里，登录窗口回传后存在凭据区；
     接口：GET <接口域名>/api/v1/auth/me（余额）、
           GET <接口域名>/api/v1/usage/dashboard/stats（今日/累计/请求，美元）。 */
  function checkSessionReply(st, opts, issued) {
    var stale = opts && ((opts.abortCtl && opts.abortCtl.stopped) ||
      (typeof opts.isStopped === 'function' && opts.isStopped()));
    if (!stale && issued) {
      var now = getCred(st) || {};
      stale = issued.key !== credKeyOf(st) || issued.origin !== siteOrigin(st) ||
        issued.gen !== (Number(now.credGen) || 0) || issued.at !== (Number(now.sessionAt) || 0) ||
        issued.token !== (now.webToken || '');
    }
    if (stale) throw Object.assign(new Error('会话已更新或刷新已停止'), {staleSession:true});
  }
  function sessionRequestStamp(st) {
    var c = getCred(st) || {};
    return {key:credKeyOf(st), origin:siteOrigin(st), gen:Number(c.credGen)||0,
      at:Number(c.sessionAt)||0, token:c.webToken||''};
  }
  function sub2UserProof(user) {
    return !!(user && typeof user === 'object' && !Array.isArray(user) &&
      ((user.id != null && String(user.id).trim() && String(user.id) !== '-1') ||
       (user.user_id != null && String(user.user_id).trim() && String(user.user_id) !== '-1') ||
       (typeof user.email === 'string' && user.email.trim()) ||
       (typeof user.username === 'string' && user.username.trim()) || numOrNull(user.balance) != null));
  }
  async function fetchSub2(st, cred, opts) {
    var fastMode = !!(opts && opts.fast);
    var skipCkMark = !!(opts && opts.skipCheckinMark);
    var origin = originOf(st.apiHost || st.siteUrl || '');
    var base = origin + '/api/v1';
    var fetcher = stationFetcher(st, opts);
    var headers = {};
    if (typeof getCredFresh === 'function') {
      var diskSubC = getCredFresh(st);
      if (diskSubC && typeof diskSubC === 'object') {
        cred = cred ? Object.assign(cred, diskSubC) : diskSubC;
      }
    }
    if (!cred.webToken) {
      if (!sub2NoRefreshSkip(st) && (cred.webRefresh || cred.webRefreshPending)) {
        var preRef = 'skip';
        try { preRef = await trySub2TokenRefreshLocked(st); } catch (ePreR) { typeof diagSwallow === 'function' && diagSwallow('02:4584', ePreR); }
        if (preRef === 'ok') {
          var fc0 = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};
          if (fc0.webToken) cred.webToken = fc0.webToken;
          if (fc0.webRefresh) cred.webRefresh = fc0.webRefresh;
        }
      }
      if (!cred.webToken && !cred.webHasCookie && !cred.cookie && !probeHitsByStation[acctKeyOf(st)]) {
        if ((cred.webRefresh || cred.webRefreshPending) && preRef === 'skip')
          throw new Error('令牌刷新暂不可用，保留会话');
        throw loginFail('GET /api/v1/auth/me', { status: 401 });
      }
    }
    if (cred.webToken && typeof ensureSub2FreshToken === 'function') {
      try { await ensureSub2FreshToken(st, cred, 180); } catch (eSubPre) { typeof diagSwallow === 'function' && diagSwallow('02:4596', eSubPre); }
    }
    if (cred.webToken) headers['Authorization'] = 'Bearer ' + cred.webToken;
    var subProbeFirst = !cred.sessionOk;
    var issued = sessionRequestStamp(st);
    checkSessionReply(st, opts);
    var meP = fetcher(base + '/auth/me', { headers: headers, timeoutMs: 12000 });
    var stP = (fastMode || subProbeFirst) ? null : fetcher(base + '/usage/dashboard/stats', { headers: headers, timeoutMs: 8500 });
    var meRes = await meP;
    checkSessionReply(st, opts, issued);
    if (isDnsError(meRes)) throw apiFail('GET /api/v1/auth/me', meRes);
    if (isLoginPageHtml(meRes)) throw loginFail('GET /api/v1/auth/me', meRes);
    if (wafShielded(meRes)) throw apiFail('GET /api/v1/auth/me (人机盾拦截)', meRes);
    if (meRes.status === 401 || meRes.status === 403) {
      if (!sub2NoRefreshSkip(st) && (cred.webRefresh || cred.webRefreshPending)) {
        var refStat = 'skip';
        try { refStat = await trySub2TokenRefreshLocked(st); } catch (eSubR) { typeof diagSwallow === 'function' && diagSwallow('02:4609', eSubR); }
        if (refStat === 'ok') {
          var freshC = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};
          if (freshC.webToken) {
            cred.webToken = freshC.webToken;
            if (freshC.webRefresh) cred.webRefresh = freshC.webRefresh;
            headers['Authorization'] = 'Bearer ' + cred.webToken;
            issued = sessionRequestStamp(st);
            checkSessionReply(st, opts);
            meRes = await fetcher(base + '/auth/me', { headers: headers, timeoutMs: 12000 });
            checkSessionReply(st, opts, issued);
            if (!fastMode) stP = fetcher(base + '/usage/dashboard/stats', { headers: headers, timeoutMs: 8500 });
          }
        }
      }
      if (meRes.status === 403 && !isAuthDead403(meRes)) throw apiFail('GET /api/v1/auth/me', meRes);
      if (meRes.status === 401 || meRes.status === 403) {
        if (typeof accountBannedSemantics === 'function' && accountBannedSemantics(meRes)) {
          var eBanSub = new Error('账号已被封禁');
          eBanSub.accountBanned = true;
          eBanSub.banReason = typeof extractBanReason === 'function' ? extractBanReason(meRes) : '账号已被封禁';
          throw eBanSub;
        }
        if (refStat === 'skip' && (cred.webRefresh || cred.webRefreshPending))
          throw new Error('令牌续期未完成，保留会话稍后重试');
        var expiredSub = loginFail('GET /api/v1/auth/me', meRes);
        expiredSub.rejectedSession = issued;
        throw expiredSub;
      }
    }
    if (!meRes.ok && meRes.status !== 404 && meRes.status !== 405)
      throw apiFail('GET /api/v1/auth/me', meRes);
    var envelope = meRes.ok ? parseJsonSafe(meRes.text) : null;
    var user = envelope && unwrapData(envelope);
    if (typeof accountBannedSemantics === 'function' && accountBannedSemantics(meRes)) {
      throw Object.assign(new Error('账号已被封禁'), {accountBanned:true,
        banReason:typeof extractBanReason === 'function' ? extractBanReason(meRes) : '账号已被封禁'});
    }
    if (meRes.ok && (loginProbeVerdict(meRes) === 'dead' ||
        (isAuthDead403(meRes) && !sub2UserProof(user)))) {
      var expiredBody = loginFail('GET /api/v1/auth/me', meRes);
      expiredBody.rejectedSession = issued;
      throw expiredBody;
    }
    if (meRes.ok && envelope && (envelope.success === false || envelope.error ||
        (envelope.code != null && !/^(0|200|success|ok)$/i.test(String(envelope.code)))))
      throw apiFail('GET /api/v1/auth/me 返回失败', meRes);
    if (user && typeof user === 'object' && (user.status === 'disabled' || user.status === 'banned' || user.status === 'suspended' || user.status === 2 || user.is_active === false || user.banned === true)) {
      var eBanSub2 = new Error('账号已被封禁');
      eBanSub2.accountBanned = true;
      eBanSub2.banReason = String(user.ban_reason || user.banReason || '站点标记账号状态为已禁用/封禁');
      throw eBanSub2;
    }
    if (!sub2UserProof(user)) {
      // 兼容仅有个人页余额的旧站。空/失败 JSON 和登录核验不能走此兜底。
      if (!(opts && opts.verifySession) && (meRes.status === 404 || meRes.status === 405 ||
          (meRes.ok && /^\s*</.test(meRes.text)))) {
        var pf = await fetchProfileBalance(st, headers, fetcher);
        checkSessionReply(st, opts, issued);
        if (pf != null) return {balance:pf, totalCost:null, requests:null, todayCost:null, sess:null, cumMissing:true, profileOnly:true};
      }
      if (meRes.status === 404 || meRes.status === 405) {
        var absent = apiFail('GET /api/v1/auth/me', meRes); absent.familyAbsent = true; throw absent;
      }
      throw new Error('身份接口没有返回有效用户资料');
    }
    if (user && typeof user === 'object') {
      assertNoCrossAccount(st, cred, user);
      var cSub = getCred(st) || {};
      if (saveUserIdentityToCred(st, cSub, user, null)) {
        cred.webUserId = cSub.webUserId;
        cred.webUserEmail = cSub.webUserEmail;
        cred.webUserName = cSub.webUserName;
        cred.webUserRaw = cSub.webUserRaw;
      }
    }
    if (user && !skipCkMark) noteCheckinFromUser(st, user);
    var userStamp = sessionRequestStamp(st);
    var conc = user ? pickNum(user, ['concurrency']) : null;
    if (!fastMode && !stP && meRes && meRes.ok) {
      stP = fetcher(base + '/usage/dashboard/stats', { headers: headers, timeoutMs: 8500 });
    }
    var stRes = stP ? await stP : { ok: false, status: 0, text: '' };
    // me 已证明登录态时 stats 的 401/403/拥堵只是统计接口问题，
    // 绝不反判掉线；me 未证明时才按 stats 判定。
    if (!(meRes && meRes.ok && user)) {
      if (wafShielded(stRes)) throw apiFail('GET /api/v1/usage/dashboard/stats (人机盾拦截)', stRes);
      if (stRes.status === 401 || (stRes.status === 403 && isAuthDead403(stRes))) throw loginFail('GET /api/v1/usage/dashboard/stats', stRes);
      if (stRes.status === 403) throw apiFail('GET /api/v1/usage/dashboard/stats', stRes);
    }
    var stats = null;
    if (stRes.ok) { try { var sj = JSON.parse(stRes.text); if (sj && sj.success !== false && !sj.error) stats = unwrapData(sj); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:4665', e); } }
    var rSnapSub = null;
    if (meRes && meRes.ok && window.MuseBridge && typeof MuseBridge.parseRefreshAsync === 'function') {
      rSnapSub = await parseRefreshBody('sub2', meRes.text || '');
      checkSessionReply(st, opts, userStamp);
    } else if (meRes && meRes.ok && window.MuseBridge && typeof MuseBridge.rustParseStationSnapshot === 'function') {
      try { rSnapSub = parseJsonSafe(MuseBridge.rustParseStationSnapshot('sub2', meRes.text || '', 500000)); } catch (eRSub) { typeof diagSwallow === 'function' && diagSwallow('02:4668', eRSub); }
    }
    var balance = (rSnapSub && rSnapSub.ok && rSnapSub.balance != null) ? rSnapSub.balance : (user ? numOrNull(user.balance) : null);
    if (balance == null && stats) balance = numOrNull(stats.balance);
    var subFastSameDay = fastMode && liveUpdatedToday(st);
    var today = stats ? numOrNull(stats.today_actual_cost) : (subFastSameDay ? st.live.todayCost : null);
    var total = stats ? numOrNull(stats.total_actual_cost) : (fastMode && st.live ? st.live.totalCost : null);
    var reqs = stats ? numOrNull(stats.total_requests) : (fastMode && st.live ? st.live.requests : null);
    var sess = sub2SessFromStats(stats) || (subFastSameDay ? st.live.sess : null);
    checkSessionReply(st, opts, userStamp);
    if (!fastMode && !sess && stats) {
      try {
        var uRes = await fetcher(origin + '/api/v1/usage/stats?period=today', { headers: headers, timeoutMs: 7000 });
        if (uRes && uRes.ok) {
          var uStats = unwrapData(JSON.parse(uRes.text));
          sess = sub2SessFromStats(uStats) || sessFromTokens(
            pickNum(uStats, ['input_tokens', 'prompt_tokens']),
            pickNum(uStats, ['output_tokens', 'completion_tokens']),
            pickNum(uStats, ['total_tokens']), '今日', false);
        }
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:4687', e); }
    }
    checkSessionReply(st, opts, userStamp);
    /* v2.3.7：与 New API 同规矩——读到了余额但累计字段缺失（stats 没回
       或不带 total_actual_cost/total_requests）时记 cumMissing，
       累计三格由渲染层显示「— 待接入」，不许摆假 0（numOrNull 本就
       返回 null，此前只是没人给这次刷新记 partial 标记） */
    /* v2.5.1 家族通用签到状态捕捉（Sub2 系）：主读数已确认成立后，
       顺路只读探一次签到状态（probeSub2Checkin）——自建站（如 mind）
       此前无人探它，签到状态永远停在「待接入」。探针失败静默，
       绝不许拖垮主读数。 */
    if (!fastMode && !skipCkMark && !isCheckinDisabled(st)) { try { await probeSub2Checkin(st, cred, opts); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:4710', e); } }
    checkSessionReply(st, opts);
    var dualPtsSub = extractPointsFromObj(user);
    if (dualPtsSub == null && stats) dualPtsSub = extractPointsFromObj(stats);
    if (dualPtsSub == null && !fastMode) {
      dualPtsSub = await probeDualPointsApi(st, headers, fetcher, 'sub2', skipCkMark);
    }
    if (dualPtsSub == null && st.live && st.live.points != null && isFinite(Number(st.live.points))) {
      dualPtsSub = Number(st.live.points);
    }
    return {
      balance: balance,
      points: dualPtsSub,
      pointsAt: dualPtsSub != null ? Date.now() : (st.live && st.live.pointsAt ? st.live.pointsAt : null),
      totalCost: total,
      requests: reqs != null ? Math.round(reqs) : null,
      todayCost: today,
      todayCostDay: today != null ? (typeof stationTodayStr === 'function' ? stationTodayStr(st) : todayStr()) : (subFastSameDay && st.live ? st.live.todayCostDay : null),
      sess: sess,
      concurrency: conc,
      cumMissing: (total == null || reqs == null)
    };
  }
  /* ---------- VoAPI v2 家族（v2.5.1 新增第三家族） ----------
     证据等级：面板闭源，端点据 All API Hub 适配源码（二手证据，
     platform-families-research.md 第一节）。信封 {code,data,msg}
     （0 成功、1 已签、2 鉴权过期）；鉴权 JWT Bearer（登录态令牌，
     与 Sub2 同走 cred.webToken 通道）；余额是金额本位的两桶字段
     basicBalance/bindBalance，不走 quota 换算——余额口径 = 两桶
     现额合计、累计口径 = 两桶已用（usedBasic+usedBind）合计。
     判型无可靠未登录信号：排在 New API/Sub2 两组之后（fetchSession
     Auto 顺序），登录后探 /api/user/info、两桶字段形状对上才确认，
     adapterResolved='voapi' 随清单持久化。 */
  async function fetchVoapi(st, cred, opts) {
    var skipCkMark = !!(opts && opts.skipCheckinMark);
    var origin = siteOrigin(st);
    var fetcher = stationFetcher(st, opts);
    if (!cred.webToken) {
      var e0 = new Error('VoAPI 需登录令牌');
      e0.familyAbsent = true;
      throw e0;
    }
    var headers = { 'Authorization': 'Bearer ' + cred.webToken };
    var issuedVo = sessionRequestStamp(st);
    var res = await fetcher(origin + '/api/user/info', { headers: headers });
    checkSessionReply(st, opts, issuedVo);
    if (isLoginPageHtml(res)) throw loginFail('GET /api/user/info', res);
    if (wafShielded(res)) throw apiFail('GET /api/user/info (人机盾拦截)', res);
    var j = parseJsonSafe(res.text);
    if (typeof accountBannedSemantics === 'function' && accountBannedSemantics(res)) {
      var eBanVo = new Error('账号已被封禁');
      eBanVo.accountBanned = true;
      eBanVo.banReason = typeof extractBanReason === 'function' ? extractBanReason(res) : '账号已被封禁';
      throw eBanVo;
    }
    if (res.status === 403 && !isAuthDead403(res) && !(j && j.code === 2)) {
      throw apiFail('GET /api/user/info', res);
    }
    if (res.status === 401 || res.status === 403 || (j && j.code === 2)) {
      var expiredVo = loginFail('GET /api/user/info', res);
      expiredVo.rejectedSession = issuedVo;
      throw expiredVo;
    }
    var d = (j && j.code === 0) ? j.data : null;
    var bb = d ? numOrNull(d.basicBalance) : null;
    var bd = d ? numOrNull(d.bindBalance) : null;
    if (!res.ok || !d || (bb == null && bd == null)) {
      /* 形状对不上 = 不是这家族（判型未命中，不当真错误） */
      var e2 = new Error('接口返回异常');
      e2.familyAbsent = true;
      throw e2;
    }
    assertNoCrossAccount(st, cred, d);
    saveUserIdentityToCred(st, getCred(st) || cred, d, null);
    var rSnapVo = null;
    if (res && res.ok && window.MuseBridge && typeof MuseBridge.rustParseStationSnapshot === 'function') {
      try { rSnapVo = parseJsonSafe(MuseBridge.rustParseStationSnapshot('voapi', res.text || '', 500000)); } catch (eRVo) { typeof diagSwallow === 'function' && diagSwallow('02:4773', eRVo); }
    }
    var balance = (rSnapVo && rSnapVo.ok && rSnapVo.balance != null) ? rSnapVo.balance : ((bb || 0) + (bd || 0));
    /* v2.5.2：VoAPI 币种随 UserInfo 的 currency 字段定（展示层
       dispCur 读 st.voCurrency），金额本身即该币种不换算 */
    if (rSnapVo && rSnapVo.voCurrency) st.voCurrency = String(rSnapVo.voCurrency);
    else if (d.currency) st.voCurrency = String(d.currency);
    var ub = numOrNull(d.usedBasicBalance), ud = numOrNull(d.usedBindBalance);
    var total = (rSnapVo && rSnapVo.ok && rSnapVo.totalCost != null) ? rSnapVo.totalCost : ((ub == null && ud == null) ? null : (ub || 0) + (ud || 0));
    var reqs = (rSnapVo && rSnapVo.ok && rSnapVo.requests != null) ? rSnapVo.requests : numOrNull(d.totalRequest);
    /* 今日口径：dash/statistics 的当日已用两桶（字段据 AAH 适配
       的 statistics 形状推定，读不到就 null，不编） */
    var today = null;
    try {
      var sres = await fetcher(origin + '/api/dash/statistics', { headers: headers });
      if (sres && sres.ok) {
        var sj = parseJsonSafe(sres.text);
        var sd = (sj && sj.code === 0) ? sj.data : null;
        var dd = sd && (sd.d || sd);
        if (dd) {
          var tu = numOrNull(dd.usedBasicBalance), tu2 = numOrNull(dd.usedBindBalance);
          if (tu != null || tu2 != null) today = (tu || 0) + (tu2 || 0);
        }
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:4797', e); }
    /* 签到状态捕捉（家族通用口径，见 probeVoapiCheckin） */
    if (!skipCkMark) { try { await probeVoapiCheckin(st, cred); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('02:4799', e); } }
    return {
      balance: balance,
      totalCost: total,
      requests: reqs != null ? Math.round(reqs) : null,
      todayCost: today,
      todayCostDay: today != null ? (typeof stationTodayStr === 'function' ? stationTodayStr(st) : todayStr()) : null,
      sess: null,
      concurrency: null,
      cumMissing: (total == null || reqs == null)
    };
  }
  /* VoAPI 签到状态：GET /api/check_in/stats。信封 code 语义分清：
     2 = 鉴权过期；已签判定走双确认（v2.5.1 Q-H）：code===1 与
     VOAPI_CK_FIELDS 字段实证（候选名机会性探、===true 才算，与
     CHECKIN_FIELDS 同纪律）必须同时成立——「1 = 已签」只来自
     二手适配源码注释、未经一手验证，单独一个数值撞错就会把
     未签误落终态 done，故 code=1 但无字段实证时按未签处理 */
  var VOAPI_CK_FIELDS = ['checked_in', 'checked_in_today', 'checkin_today',
    'is_checked_in', 'today_checked', 'claimed_today', 'has_checked_in'];
  async function voapiCkStats(st, cred) {
    var fetcher = stationFetcher(st);
    var headers = {};
    if (cred.webToken) headers['Authorization'] = 'Bearer ' + cred.webToken;
    var res = await fetcher(siteOrigin(st) + '/api/check_in/stats', { headers: headers, timeoutMs: 6500 });
    if (res.status === 404) return { absent: true };
    if (wafShielded(res)) return { error: true };
    if (res.status === 401 || (res.status === 403 && isAuthDead403(res))) return { needLogin: true };
    if (res.status === 403) return { error: true };
    var j = parseJsonSafe(res.text);
    if (!j) return { error: true };
    if (j.code === 2) return { needLogin: true };
    var d = (j.data && typeof j.data === 'object') ? j.data : {};
    var claimed = false, explicitFalse = false;
    for (var i = 0; i < VOAPI_CK_FIELDS.length; i++) {
      if (d[VOAPI_CK_FIELDS[i]] === true) { claimed = true; break; }
      if (d[VOAPI_CK_FIELDS[i]] === false) explicitFalse = true;
    }
    if (j.code === 1) return { claimed: claimed, strongUnchecked: !claimed && explicitFalse };
    if (j.code !== 0 || !res.ok) return { error: true };
    return { claimed: claimed, strongUnchecked: !claimed && explicitFalse };
  }
  /* VoAPI 刷新期签到捕捉（家族通用口径）：stats 应答即证明签到
     模块在——已签落戳、未签经唯一写入口升「待签到」；404 = 无此
     模块，当日不再重复探（ckAbsentDay 与 Sub2 探针共用字段） */
  async function probeVoapiCheckin(st, cred) {
    if (checkinToday(st)) return;
    if (st.ckAbsentDay === todayStr()) return;
    var s = await voapiCkStats(st, cred);
    if (!s || s.absent) { st.ckAbsentDay = todayStr(); saveStations(); return; }
    if (s.needLogin || s.error) return;
    if (s.claimed) markCheckinDone(st);
    else markCheckinWired(st);
    saveStations();
  }
