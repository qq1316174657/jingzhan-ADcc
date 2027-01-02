/* Read on demand. The rendered snapshot contains no credential or request objects. */
var mirrorDesk = (function () {
  var rows=[], warnedOnly=true, activeCat='all', limit=16, revision=0, batchBusy=false;
  var INCIDENT_LS='jz_incident_ledger_v1';
  var HISTORY_LS='jz_incident_history_v1';
  var ALERT_PREFS_LS='jz_alert_prefs_v1';
  function loadAlertPrefs() {
    try {
      var o=JSON.parse(localStorage.getItem(ALERT_PREFS_LS)||'null');
      if (o && typeof o==='object') return {spikeWarn:o.spikeWarn!==false, expireWarn:o.expireWarn!==false};
    } catch (_) { void _; }
    return {spikeWarn:true, expireWarn:true};
  }
  function setAlertPref(key, on) {
    var p=loadAlertPrefs();
    if (key==='spikeWarn') p.spikeWarn=!!on;
    else if (key==='expireWarn') p.expireWarn=!!on;
    try { localStorage.setItem(ALERT_PREFS_LS, JSON.stringify(p)); } catch (_) { void _; }
    toggle(true);
  }
  var CAT_LABELS={login:'登录',net:'网络',verify:'验证',lowbal:'低余额',checkin:'签到'};
  function el(id) { return document.getElementById(id); }
  function accounts() {
    stations.forEach(syncActiveToAccount);
    ensureCredCacheWarm();
    return buildBatchAcctRows().filter(function (r) {return !r.head;});
  }
  function indexRoutes(routes) {
    var index=new Map();
    routes.forEach(function (route) {
      var key=JSON.stringify([route.stId,route.acctId || 'default']);
      index.set(key,route);
    });
    return function (r) { return index.get(JSON.stringify([r.st.id,r.acct.id || 'default'])); };
  }
  function reason(st,a,cred) {
    if (isAcctBanned(st,a)) return '账号已封禁';
    if (isAcctUsageDisabled(st,a)) return '未启用调用';
    if (!effApiBase(st)) return '缺少接口地址';
    if (st._gwProxyError) return '代理配置异常';
    if (!stationNoKeyAllowed(st)) {
      var keys=callKeysOf(cred,st);
      if (!keys.length) return '缺少调用凭据';
      if (!orderGatewayKeys(cred,keys).length) return '无可用密钥';
    }
    return '';
  }
  function gwNormModelKey(name) {
    var trimmed = String(name || '').trim().toLowerCase();
    var slash = trimmed.lastIndexOf('/');
    var base = (slash >= 0 ? trimmed.slice(slash + 1) : trimmed).trim();
    var out = '';
    for (var i = 0; i < base.length; i++) {
      var ch = base.charAt(i);
      if (ch === '.' && i > 0 && i + 1 < base.length && base.charAt(i - 1) >= '0' && base.charAt(i - 1) <= '9' && base.charAt(i + 1) >= '0' && base.charAt(i + 1) <= '9') {
        out += '-';
      } else {
        out += ch;
      }
    }
    return out;
  }
  function findModelInList(list, want, deletedLow) {
    if (!Array.isArray(list) || !list.length) return { name: '', viaAlias: false };
    var wRaw = String(want || '').trim();
    var wLow = wRaw.toLowerCase();
    var wNorm = gwNormModelKey(wRaw);
    for (var i = 0; i < list.length; i++) {
      var m = String(list[i] || '').trim();
      if (!m || (deletedLow && deletedLow[m.toLowerCase()])) continue;
      if (m === wRaw) return { name: m, viaAlias: false };
    }
    for (var j = 0; j < list.length; j++) {
      var m2 = String(list[j] || '').trim();
      if (!m2 || (deletedLow && deletedLow[m2.toLowerCase()])) continue;
      if (m2.toLowerCase() === wLow) return { name: m2, viaAlias: false };
    }
    if (wNorm) {
      for (var k = 0; k < list.length; k++) {
        var m3 = String(list[k] || '').trim();
        if (!m3 || (deletedLow && deletedLow[m3.toLowerCase()])) continue;
        if (gwNormModelKey(m3) === wNorm) return { name: m3, viaAlias: true };
      }
    }
    return { name: '', viaAlias: false };
  }
  function acctCatalogOf(st, a) {
    var accts = ensureAccounts(st);
    if (a && Array.isArray(a.models) && a.models.length) return a.models;
    if ((accts.length === 1 || (a && a.id === st.activeAcctId)) && Array.isArray(st.models)) return st.models;
    return [];
  }
  function routeStateInfo(r, route, model, isImage) {
    var st = r.st, a = r.acct;
    var delList = (st.deletedModels || []).concat(a.deletedModels || [], (route && route.deletedModels) || []);
    var delLow = Object.create(null);
    delList.forEach(function (x) {
      var d = String(x || '').trim().toLowerCase();
      if (d) delLow[d] = true;
    });
    var wLow = String(model || '').trim().toLowerCase();
    var wNorm = gwNormModelKey(model);
    if (delLow[wLow] || delList.some(function (x) { return wNorm && gwNormModelKey(x) === wNorm; })) {
      return { text: '已删除', kind: 'excl', matched: '', viaAlias: false };
    }
    var cred = getCredReadOnly(st, a) || {};
    var cat = acctCatalogOf(st, a);
    if (!route) {
      var baseRsn = reason(st, a, cred);
      if (baseRsn) return { text: baseRsn, kind: 'excl', matched: '', viaAlias: false };
      if (!cat.length) return { text: '未拉取模型目录', kind: 'excl', matched: '', viaAlias: false };
      var hitNoRoute = findModelInList(cat, model, delLow);
      if (hitNoRoute.name) {
        if (typeof gwCfg !== 'undefined' && gwCfg && gwCfg.onlyVerified) {
          var akN = (typeof acctKeyOf === 'function') ? acctKeyOf(st, a) : (st.id + '::' + (a.id || 'default'));
          var vmN = (st._modelVerifyMap && st._modelVerifyMap[akN]) || null;
          var vrN = vmN ? vmN[hitNoRoute.name] : null;
          if (vrN && !vrN.ok && !vrN.skipped) return { text: '测活未通，已排除', kind: 'excl', matched: hitNoRoute.name, viaAlias: hitNoRoute.viaAlias };
          if (vrN && vrN.ok && vrN.at && (Date.now() - Number(vrN.at)) > 7 * 86400000) return { text: '7天验证已过期', kind: 'excl', matched: hitNoRoute.name, viaAlias: hitNoRoute.viaAlias };
          if (typeof chatModelHealth === 'object' && chatModelHealth) {
            var chN = chatModelHealth[st.id + '::' + (a.id || 'default') + '::' + hitNoRoute.name];
            if (chN && chN.ok === false && (!chN.at || (Date.now() - Number(chN.at)) <= 7 * 86400000)) {
              return { text: '近期对话失败，已排除', kind: 'excl', matched: hitNoRoute.name, viaAlias: hitNoRoute.viaAlias };
            }
          }
          return { text: '未验证且仅导出已验证', kind: 'excl', matched: hitNoRoute.name, viaAlias: hitNoRoute.viaAlias };
        }
        if (isImage) return { text: '图像模型 · 仅生图接口可用', kind: 'excl', matched: hitNoRoute.name, viaAlias: hitNoRoute.viaAlias };
        return { text: '非聊天工具模型或已排除', kind: 'excl', matched: hitNoRoute.name, viaAlias: hitNoRoute.viaAlias };
      }
      if (typeof gwCfg !== 'undefined' && gwCfg && gwCfg.onlyVerified) {
        return { text: '无已验证模型且目录未收录', kind: 'excl', matched: '', viaAlias: false };
      }
      return { text: '目录未收录', kind: 'excl', matched: '', viaAlias: false };
    }
    var mHit = findModelInList(route.models, model, delLow);
    if (mHit.name) {
      var okHit = findModelInList(route.okModels, mHit.name, delLow);
      return {
        text: okHit.name ? '候选 · 已验证' : '候选 · 未验证',
        kind: 'cand',
        matched: mHit.name,
        viaAlias: mHit.viaAlias,
        verified: !!okHit.name
      };
    }
    var fbHit = findModelInList(route.fallbackModels, model, delLow);
    if (fbHit.name) {
      return { text: '备用池 · 未验证，未公开', kind: 'fallback', matched: fbHit.name, viaAlias: fbHit.viaAlias };
    }
    var catHit = findModelInList(cat, model, delLow);
    if (catHit.name) {
      var akC = (typeof acctKeyOf === 'function') ? acctKeyOf(st, a) : (st.id + '::' + (a.id || 'default'));
      var vmC = (st._modelVerifyMap && st._modelVerifyMap[akC]) || null;
      var vrC = vmC ? vmC[catHit.name] : null;
      if (vrC && !vrC.ok && !vrC.skipped) return { text: '测活未通，已排除', kind: 'excl', matched: catHit.name, viaAlias: catHit.viaAlias };
      if (vrC && vrC.ok && vrC.at && (Date.now() - Number(vrC.at)) > 7 * 86400000) return { text: '7天验证已过期', kind: 'excl', matched: catHit.name, viaAlias: catHit.viaAlias };
      if (typeof chatModelHealth === 'object' && chatModelHealth) {
        var chC = chatModelHealth[st.id + '::' + (a.id || 'default') + '::' + catHit.name];
        if (chC && chC.ok === false && (!chC.at || (Date.now() - Number(chC.at)) <= 7 * 86400000)) {
          return { text: '近期对话失败，已排除', kind: 'excl', matched: catHit.name, viaAlias: catHit.viaAlias };
        }
      }
      if (isImage) return { text: '图像模型 · 未验证/已排除', kind: 'excl', matched: catHit.name, viaAlias: catHit.viaAlias };
      return { text: '未通过当前筛选（非聊天工具模型等）', kind: 'excl', matched: catHit.name, viaAlias: catHit.viaAlias };
    }
    return { text: '目录未收录', kind: 'excl', matched: '', viaAlias: false };
  }
  function routeState(r, route, model) {
    var isImg = (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(model)) ||
      (typeof modelKindOf === 'function' && modelKindOf(model).kind === 'image');
    return routeStateInfo(r, route, model, isImg).text;
  }
  function rtEl(tag, cls, txt) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (txt !== undefined && txt !== null) node.textContent = txt;
    return node;
  }
  function inspectRoute() {
    var dest = el('routeResult'), rawInput = el('routeName').value.trim();
    if (isAppLockedNow()) { dest.textContent = '请先解锁'; return; }
    if (!rawInput) { dest.textContent = '请填写模型名'; return; }
    // G-P1-5: 优先走 Rust 真实 dry-run 路由器（100% 对齐实时熔断/冷却/auto/slug/8策略）
    if (typeof callNativeGateway === 'function' && typeof hasNativeGateway === 'function' && hasNativeGateway()) {
      try {
        var dry = callNativeGateway('gateway_dry_run_route', { model: rawInput });
        if (dry && dry.ok && Array.isArray(dry.candidates)) {
          var dryPol = (typeof GW_POLICY_LABELS !== 'undefined' && GW_POLICY_LABELS[dry.strategy]) || dry.strategy || 'smart';
          dest.textContent = '';
          var dFrag = document.createDocumentFragment();
          dFrag.appendChild(rtEl('div', 'rt-note', 'Rust 实时路由干跑（含运行时熔断、冷却与精确别名解析，不发起上游调用）'));
          var dryRule = dry.policyUsed || dry.policy || '';
          dFrag.appendChild(rtEl('div', 'rt-policy', '生效策略：' + dryPol + (dryRule ? ('（规则 ' + dryRule + '）') : '（全局策略）')));
          dFrag.appendChild(rtEl('div', 'rt-sec-lbl', '命中候选 ' + dry.candidates.length + ' 个'));
          if (dry.candidates.length) {
            dry.candidates.forEach(function (c, idx) {
              var row = rtEl('div', 'rt-row' + (idx === 0 ? ' top' : ''));
              row.appendChild(rtEl('span', 'rt-rank', idx === 0 ? '首选' : ('#' + (idx + 1))));
              var infoBox = rtEl('div', 'rt-info');
              infoBox.appendChild(rtEl('div', 'rt-st', (c.stName || c.stId || '') + (c.actualModel && c.actualModel !== rawInput ? (' → ' + c.actualModel) : '')));
              var tags = [];
              tags.push(c.verified ? '已验证' : '待验证');
              if (c.cooledDown || c.breakerOpen) tags.push('冷却/熔断中');
              var scVal = Number(c.scoreMs) > 0 ? Number(c.scoreMs) : (Number(c.latencyMs) > 0 ? Number(c.latencyMs) : 0);
              if (scVal > 0) tags.push('评分 ' + scVal + 'ms');
              infoBox.appendChild(rtEl('div', 'rt-meta', tags.join(' · ')));
              row.appendChild(infoBox);
              dFrag.appendChild(row);
            });
          } else {
            dFrag.appendChild(rtEl('div', 'rt-empty', '当前没有命中该模型的可用路由候选'));
          }
          dest.appendChild(dFrag);
          return;
        }
      } catch (eDry) { if (typeof diagSwallow === 'function') diagSwallow('22:inspectRoute:dryRun', eDry); }
    }
    var hadAuto = /^auto\//i.test(rawInput);
    var slugPrefix = '';
    var strippedRaw = rawInput.replace(/^auto\//i, '').trim();
    var slashPos = strippedRaw.indexOf('/');
    var model = strippedRaw;
    if (!hadAuto && slashPos > 0) {
      slugPrefix = strippedRaw.slice(0, slashPos).trim().toLowerCase();
      model = strippedRaw.slice(slashPos + 1).trim();
    }
    if (!model) { dest.textContent = '请填写模型名'; return; }
    var items = accounts(), routes = buildGatewayRoutesPayload(), get = indexRoutes(routes);
    var pol = (typeof gwMatchModelPolicy === 'function') ? gwMatchModelPolicy(model) : null;
    var effStrat = (pol && pol.strategy) || (typeof gwCfg !== 'undefined' && gwCfg && gwCfg.strategy) || 'smart';
    var polLbl = (typeof GW_POLICY_LABELS !== 'undefined' && GW_POLICY_LABELS[effStrat]) || effStrat;
    var isImage = (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(model)) ||
      (typeof modelKindOf === 'function' && modelKindOf(model).kind === 'image');
    var acceptedObjs = [], fallbackObjs = [], others = [];
    var now = Date.now();
    items.forEach(function (r, origIdx) {
      var rt = get(r);
      if (slugPrefix && rt && String(rt.providerSlug || '').toLowerCase() !== slugPrefix && String(rt.stId || '').toLowerCase() !== slugPrefix) {
        return;
      }
      var info = routeStateInfo(r, rt, model, isImage);
      var aliasNote = (info.viaAlias && info.matched) ? ('（别名命中 ' + info.matched + '）') : '';
      if (info.kind === 'cand' && rt && !(hadAuto && isImage)) {
        var priceKnown = (rt.knownPricePer1k != null && isFinite(Number(rt.knownPricePer1k)) && Number(rt.knownPricePer1k) >= 0);
        var priceVal = priceKnown ? Number(rt.knownPricePer1k) : Number.POSITIVE_INFINITY;
        var priceTag = priceKnown ? ('单价 ' + priceVal + '/1k') : '未知价格（不默认免费）';
        var expMs = Number(rt.expireAtMs) || 0;
        var expTag = expMs > now ? ('到期 ' + fmtLocalDate(new Date(expMs))) : (expMs > 0 ? '已过期' : '');
        var prefIdx = (pol && Array.isArray(pol.preferredRoutes)) ? pol.preferredRoutes.findIndex(function (p) {
          var pl = String(p || '').toLowerCase();
          return pl === String(rt.stId || '').toLowerCase() || pl === (rt.stId + '::' + (rt.acctId || 'default')).toLowerCase() || pl === String(rt.providerSlug || '').toLowerCase();
        }) : -1;
        var latVal = Number(rt.latencyMs) > 0 ? Number(rt.latencyMs) : 0;
        var latTxt = latVal > 0 ? (typeof fmtLatencyMs === 'function' ? fmtLatencyMs(latVal) : (latVal + 'ms')) : '';
        var acctIdKey = r.acct.id || 'default';
        var rtStats = (typeof gwRuntime !== 'undefined' && gwRuntime && gwRuntime.stationStats) ? gwRuntime.stationStats : null;
        var gsLive = rtStats ? (rtStats[r.st.id + '::' + acctIdKey] || (acctIdKey === 'default' ? rtStats[r.st.id] : null)) : null;
        var gsRaw = (gsLive && gsLive.totalReq >= 3)
          ? gsLive
          : ((r.st && r.st._gwStat && r.st._gwStat.totalReq >= 3 && (r.st._gwStat.acctId || 'default') === acctIdKey) ? r.st._gwStat : null);
        var gs = gsRaw;
        var errRate = gs ? Math.round(((gs.failReq || 0) * 1000) / gs.totalReq) : 0;
        var brkUntil = Number((gsLive && (gsLive.breakerUntil || gsLive.cooldownUntil)) || 0);
        var brkTag = (brkUntil > now) ? (' · 熔断冷却中(' + Math.max(1, Math.ceil((brkUntil - now) / 1000)) + 's)') : '';
        acceptedObjs.push({
          name: r.fullName,
          status: info.text + aliasNote,
          meta: priceTag + (expTag ? (' · ' + expTag) : '') + (gs ? (' · 失败率 ' + (errRate / 10).toFixed(1) + '%') : '') + brkTag,
          latTxt: latTxt,
          prefRank: prefIdx >= 0 ? prefIdx : 9999,
          priority: Number(rt.priorityWeight) || 0,
          priceKnown: priceKnown ? 0 : 1,
          priceVal: priceVal,
          costTier: Number(rt.costTier) || 1,
          expRank: expMs > now ? 0 : (expMs === 0 ? 1 : 2),
          expMs: expMs > now ? expMs : Number.MAX_SAFE_INTEGER,
          lat: latVal > 0 ? latVal : 1800,
          errPermille: errRate,
          ver: info.verified ? 0 : 1,
          origIdx: origIdx
        });
      } else if (info.kind === 'fallback' && !(hadAuto && isImage)) {
        fallbackObjs.push({ name: r.fullName, text: info.text + aliasNote });
      } else if (hadAuto && isImage && (info.kind === 'cand' || info.kind === 'fallback')) {
        others.push({ name: r.fullName, text: '图像模型 · 禁止进入 auto/ 聊天池' + aliasNote });
      } else {
        others.push({ name: r.fullName, text: info.text + aliasNote });
      }
    });
    acceptedObjs.sort(function (a, b) {
      if (a.prefRank !== b.prefRank) return a.prefRank - b.prefRank;
      if (effStrat === 'cost') return (a.priceKnown - b.priceKnown) || (a.priceVal - b.priceVal) || (a.costTier - b.costTier) || (a.ver - b.ver) || (a.lat - b.lat);
      if (effStrat === 'expiry') return (a.expRank - b.expRank) || (a.expMs - b.expMs) || (a.ver - b.ver) || (a.lat - b.lat);
      if (effStrat === 'priority') return (b.priority - a.priority) || (a.ver - b.ver) || (a.lat - b.lat);
      if (effStrat === 'stability') return (a.errPermille - b.errPermille) || (a.ver - b.ver) || (a.lat - b.lat);
      if (effStrat === 'latency') return (a.lat - b.lat) || (a.ver - b.ver) || (a.origIdx - b.origIdx);
      if (effStrat === 'order' || effStrat === 'rotate') return a.origIdx - b.origIdx;
      return (a.ver - b.ver) || (a.errPermille * 3 + a.lat - (b.errPermille * 3 + b.lat)) || (a.origIdx - b.origIdx);
    });
    var note = isImage
      ? (hadAuto ? '图像模型 · 禁止进入 auto/ 聊天池，仅生图接口可用' : '图像模型 · 不参与通用聊天调度')
      : '仅离线预览配置候选，不发起调用；实际命中仍受运行时熔断与实时健康度影响';
    var polLine = '生效策略：' + polLbl + (pol ? ('（命中独立规则 ' + pol.modelPattern + '）') : '（全局策略）');

    dest.textContent = '';
    var frag = document.createDocumentFragment();
    frag.appendChild(rtEl('div', 'rt-note', note));
    frag.appendChild(rtEl('div', 'rt-policy', polLine));
    frag.appendChild(rtEl('div', 'rt-sec-lbl', '候选 ' + acceptedObjs.length + ' / ' + items.length + ' 个账号' + (fallbackObjs.length ? (' · 备用池 ' + fallbackObjs.length) : '')));
    if (acceptedObjs.length) {
      acceptedObjs.forEach(function (x, i) {
        var row = rtEl('div', 'rt-row cand');
        var top = rtEl('div', 'rt-row-top');
        top.appendChild(rtEl('span', 'rt-rank', '#' + (i + 1)));
        top.appendChild(rtEl('span', 'rt-name', x.name));
        if (x.latTxt) top.appendChild(rtEl('span', 'rt-lat', x.latTxt));
        row.appendChild(top);
        row.appendChild(rtEl('div', 'rt-sub', x.status + ' · ' + x.meta));
        frag.appendChild(row);
      });
    } else {
      frag.appendChild(rtEl('div', 'rt-empty', '当前无直接候选账号；可检查下方备用池与未入选原因'));
    }
    if (fallbackObjs.length) {
      frag.appendChild(rtEl('div', 'rt-sec-lbl muted', '备用救援池（' + fallbackObjs.length + '）'));
      fallbackObjs.forEach(function (x) {
        var frow = rtEl('div', 'rt-row fb');
        frow.appendChild(rtEl('span', 'rt-name', x.name));
        frow.appendChild(rtEl('span', 'rt-rsn', x.text));
        frag.appendChild(frow);
      });
    }
    if (others.length) {
      frag.appendChild(rtEl('div', 'rt-sec-lbl muted', '未入选账号（' + others.length + '）'));
      others.forEach(function (x) {
        var erow = rtEl('div', 'rt-row excl');
        erow.appendChild(rtEl('span', 'rt-name', x.name));
        erow.appendChild(rtEl('span', 'rt-rsn', x.text));
        frag.appendChild(erow);
      });
    }
    dest.appendChild(frag);
  }

  /* ---------- 4.1.19-02 重复异常合并台账与处理历史（仅存脱敏摘要） ---------- */
  function loadJsonList(key) {
    try {
      var raw=localStorage.getItem(key);
      var arr=raw?JSON.parse(raw):[];
      return Array.isArray(arr)?arr:[];
    } catch (_) { return []; }
  }
  function saveJsonList(key, arr, cap) {
    try { localStorage.setItem(key, JSON.stringify((arr||[]).slice(-(cap||120)))); } catch (_) { void _; }
  }
  function mergeIncidentsFromRows(list) {
    var now=Date.now();
    var ledger=loadJsonList(INCIDENT_LS);
    var byKey=Object.create(null);
    ledger.forEach(function (it) { if (it && it.key) byKey[it.key]=it; });
    var activeKeys=Object.create(null);
    (list||[]).forEach(function (row) {
      (row.incidents||[]).forEach(function (inc) {
        var k=row.key+'|'+inc.cat+'|'+inc.label;
        activeKeys[k]=true;
        var prev=byKey[k];
        if (prev && prev.status==='open') {
          if (now - Number(prev.lastAt||0) >= 60000) prev.count=(Number(prev.count)||1)+1;
          prev.lastAt=now;
          prev.name=row.name;
        } else {
          var next={key:k, stId:row.id, aid:row.aid, name:row.name, cat:inc.cat, label:inc.label,
            firstAt:now, lastAt:now, count:1, status:'open'};
          ledger.push(next);
          byKey[k]=next;
        }
      });
    });
    ledger.forEach(function (it) {
      if (it && it.status==='open' && !activeKeys[it.key]) {
        it.status='resolved';
        it.resolvedAt=now;
      }
    });
    var cut=now-30*86400000;
    ledger=ledger.filter(function (it) { return it && Number(it.lastAt||it.firstAt||0)>cut; }).slice(-120);
    saveJsonList(INCIDENT_LS, ledger, 120);
    return ledger;
  }
  function appendHistory(action, target, summary) {
    var list=loadJsonList(HISTORY_LS);
    list.push({at:Date.now(), action:String(action||'操作'), target:String(target||''), summary:String(summary||'').slice(0,120)});
    saveJsonList(HISTORY_LS, list, 60);
    renderHistory();
  }
  function renderHistory() {
    var box=el('deskHistory');
    if (!box) return;
    var hist=loadJsonList(HISTORY_LS).slice(-12).reverse();
    var ledger=loadJsonList(INCIDENT_LS);
    var openInc=ledger.filter(function (x) { return x && x.status==='open'; });
    var lines=[];
    if (openInc.length) {
      lines.push('当前合并异常 '+openInc.length+' 条（重复上报已合并计数）：');
      openInc.slice(-6).reverse().forEach(function (it) {
        lines.push('· ['+(CAT_LABELS[it.cat]||it.cat)+'] '+it.name+' · '+it.label+(it.count>1?'（累计 '+it.count+' 次）':''));
      });
    }
    if (hist.length) {
      lines.push('最近处理历史（'+hist.length+' 条）：');
      hist.forEach(function (h) {
        var t=h.at?(fmtLocalDate(new Date(h.at))+' '+fmtTime(h.at)):'';
        lines.push('· '+t+' '+h.action+(h.target?' · '+h.target:'')+(h.summary?'：'+h.summary:''));
      });
    }
    box.textContent=lines.length?lines.join('\n'):'暂无异常合并或处理历史';
  }
  function incidentDigest() {
    var ledger=loadJsonList(INCIDENT_LS).filter(function (x) { return x && x.status==='open'; });
    var byCat={login:0,net:0,verify:0,lowbal:0,checkin:0};
    ledger.forEach(function (it) { if (byCat[it.cat]!=null) byCat[it.cat]++; });
    return {total:ledger.length, byCat:byCat, items:ledger.slice(-20)};
  }

  /* ---------- 4.1.19-03 站点健康档案（全量基于实测样本，样本不足显式标注） ---------- */
  function gwStatFor(st, a) {
    if (typeof gwRuntime !== 'undefined' && gwRuntime && gwRuntime.stationStats) {
      var k1=st.id+'::'+(a.id||'default');
      if (gwRuntime.stationStats[k1]) return gwRuntime.stationStats[k1];
      if (a.id===st.activeAcctId && gwRuntime.stationStats[st.id]) return gwRuntime.stationStats[st.id];
    }
    if (a.id===st.activeAcctId && st._gwStat && st._gwStat.totalReq>0) return st._gwStat;
    return null;
  }
  function health(r, cred, ckStat) {
    var st=r.st, a=r.acct;
    var now=Date.now(), history=(Array.isArray(cred.connLog)?cred.connLog:[]).filter(function (e) {
      return e && typeof e.ok==='boolean' && !e.skipped && !e.noKey && !/^srvDate:|自测|未检测到密钥/.test(String(e.cat||'')) &&
        e.at<=now && e.at>now-7*86400000;
    });
    var connPart;
    if (!history.length) {
      connPart='近 7 天可用率：数据缺失（无检测样本）';
    } else {
      var good=history.filter(function (e) {return e.ok;}), timed=good.filter(function (e) {return Number(e.ms)>0;});
      var rate=Math.round(good.length*100/history.length);
      var avg=timed.length ? '，平均 '+Math.round(timed.reduce(function (s,e) {return s+Number(e.ms);},0)/timed.length)+' ms':'';
      var lowSample=history.length<3?'，样本不足':'';
      connPart='近 7 天留存检测成功 '+good.length+'/'+history.length+'（'+rate+'%'+lowSample+'）'+avg;
    }
    var ckPart;
    if (isCheckinDisabled(st,a)||a.checkin==='off') {
      ckPart='近 30 天签到率：已关闭签到';
    } else if (!st.webLogin) {
      ckPart='近 30 天签到率：未启用网页签到';
    } else {
      var days30=ckStat?Number(ckStat.days30)||0:0;
      var addedAt=Number(a.addedAt||st.addedAt||0);
      var ageDays=addedAt>0?Math.max(1,Math.min(30,Math.ceil((now-addedAt)/86400000))):0;
      if (!ageDays && !days30) ckPart='近 30 天签到率：样本不足';
      else {
        var denom=ageDays?Math.max(ageDays,days30):30;
        var ckPct=Math.min(100,Math.round(days30*100/denom));
        ckPart='近 30 天签到 '+days30+'/'+denom+' 天（'+ckPct+'%'+(denom<7?'，样本不足':'')+'）';
      }
    }
    var faults=(typeof getAcctLoginFaults30d==='function')?getAcctLoginFaults30d(st,a):[];
    var faultCnt=faults.reduce(function (s,e) { return s+(Number(e.n)||1); },0);
    var loginPart='近 30 天登录故障：'+(faultCnt?(faultCnt+' 次（最近 '+faults[faults.length-1].reason+'）'):'0 次');
    var gs=gwStatFor(st,a);
    var gwPart;
    if (gs && Number(gs.totalReq)>0) {
      var okR=Number(gs.okReq)||0, totR=Number(gs.totalReq)||0;
      var gwPct=Math.round(okR*100/totR);
      var ewma=Number(gs.ewmaMs)>0?('，均值 '+Math.round(gs.ewmaMs)+' ms'):'';
      gwPart='网关成功率 '+okR+'/'+totR+'（'+gwPct+'%'+(totR<3?'，样本不足':'')+'）'+ewma;
    } else {
      gwPart='网关成功率：样本缺失';
    }
    return [connPart, ckPart+' · '+loginPart, gwPart].join('\n');
  }

  function spendIndex() {
    var m=new Map();
    var liveAkDay=Object.create(null);
    (spendLedger.entries||[]).forEach(function (e) {
      if (!e || e.source!=='server' || !e.acctKey || !e.currency) return;
      liveAkDay[e.acctKey+'|'+e.day]=true;
      var k=JSON.stringify([e.stId,e.acctKey,e.currency,e.day]);
      m.set(k,(m.get(k)||0)+Number(e.amount));
    });
    if (spendLedger && spendLedger.archiveByKey && typeof spendLedger.archiveByKey==='object') {
      Object.keys(spendLedger.archiveByKey).forEach(function (akDay) {
        if (liveAkDay[akDay]) return;
        var ar=spendLedger.archiveByKey[akDay];
        if (!ar || !ar.acctKey || !ar.currency || !ar.day || !(Number(ar.amount)>0)) return;
        var k=JSON.stringify([ar.stId,ar.acctKey,ar.currency,ar.day]);
        m.set(k,(m.get(k)||0)+Number(ar.amount));
      });
    }
    return m;
  }
  function forecast(r,index) {
    var st=r.st, a=r.acct, c=dispCur(st), live=a.live, bm=billingModeOf(st);
    var alerts=loadAlertPrefs();
    var expWarn='';
    var rawExp=(a && a.subExpireAt) || st.subExpireAt || '';
    if (alerts.expireWarn && rawExp) {
      var expMs=(typeof parseSubscriptionExpireMs==='function')?parseSubscriptionExpireMs(rawExp):(typeof rawExp==='number'?rawExp:Date.parse(String(rawExp)));
      if (isFinite(expMs) && expMs>Date.now() && (expMs-Date.now())<=3*86400000) {
        var remDays=Math.max(0.1,(expMs-Date.now())/86400000).toFixed(1);
        expWarn=' · ⚠ 套餐约 '+remDays+' 天后到期（防额度过期损失）';
      }
    }
    if (bm==='subscription') return '套餐周期额度不按日均扣费估算'+expWarn;
    if (bm!=='prepaid' || c.tokens || c.requests || c.points || c.custom) return '受限或特殊单位额度不估算'+expWarn;
    if (live && live.balFromKey) return '密钥限额为受限额度，暂不估算可用天数'+expWarn;
    if (a.state!=='ok' || !live || live.balance==null || !Number.isFinite(+live.balance) || !Number.isFinite(+live.updatedAt) ||
        !live.updatedAt || Math.abs(Date.now()-live.updatedAt)>86400000) return '缺少近 24 小时有效余额，暂不预测'+expWarn;
    var day=stationTodayStr(st,a), t=Date.parse(day+'T00:00:00Z');
    if (!Number.isFinite(t)) return '日期不可用';
    var dispKey=c.displayKey||c.key||'USD';
    var convRate=(!c.native && dispKey!==c.key && Number(c.rate)>0)?Number(c.rate):0;
    var total=0, n=0;
    for (var i=1;i<=7;i++) {
      var date=new Date(t-86400000*i).toISOString().slice(0,10);
      var v=index.get(JSON.stringify([st.id,r.key,c.key,date]));
      if (!Number.isFinite(v) && convRate>0) {
        var vDisp=index.get(JSON.stringify([st.id,r.key,dispKey,date]));
        if (Number.isFinite(vDisp) && vDisp>=0) v=vDisp/convRate;
      }
      var snap=Number(spendLedger.serverSnap[r.key+'|'+date]);
      if (Number.isFinite(v) && Number.isFinite(snap) && v>=0 && Math.abs(snap-v)<0.001) {total+=snap;n++;}
    }
    /* 4.2.1-02 同口径近 7 天签到收益 vs 支出净变化（按原币种，兼容 PTS/TOK 与 dispCur.key 映射） */
    var normCkCurKey = function (k) {
      var u = String(k || 'USD').trim().toUpperCase();
      if (u === 'PTS') return 'POINTS';
      if (u === 'TOK') return 'TOKENS';
      return u;
    };
    var wantCurKey = normCkCurKey(c.key);
    var ck7=0;
    if (Array.isArray(ckLedger)) {
      for (var ci=0;ci<ckLedger.length;ci++) {
        var ce=ckLedger[ci];
        if (!ce || ce.acctKey!==r.key || !ce.day) continue;
        var ceCur=normCkCurKey(ce.currency||(ce.points?'PTS':(ce.tokens?'TOK':'USD')));
        if (ceCur!==wantCurKey) continue;
        var ceUtc=Date.parse(ce.day+'T00:00:00Z');
        if (isFinite(ceUtc) && ceUtc<t && (t-ceUtc)<=7*86400000) {
          var ca=Number(ce.origAmt!=null?ce.origAmt:ce.usd);
          if (isFinite(ca) && ca>0) ck7+=ca;
        }
      }
    }
    var netPart=(ck7>0 || total>0)
      ? (' · 近7天净变化 '+((ck7-total)>=0?'+':'')+(ck7-total).toFixed(2)+' '+c.key+'（签+'+ck7.toFixed(2)+'/耗-'+total.toFixed(2)+'）')
      : '';
    if (n<7) return '近 7 天有效账单 '+n+'/7，不足以预测'+netPart+expWarn;
    if (!total) return '近 7 天零消耗，暂不估算'+netPart+expWarn;
    var avg=total/7, days=Math.max(0,Number(live.balance))/avg;
    var spikeWarn='';
    var todaySpend=Number(live.todayCost)||0;
    if (alerts.spikeWarn && avg>0 && todaySpend>=Math.max(0.5, avg*2.5)) {
      spikeWarn=' · ⚠ 异常消耗预警（今日 '+todaySpend.toFixed(2)+' ≥ 日均 2.5×）';
    }
    return '近 7 天日均 '+avg.toFixed(avg<0.01?5:2)+' '+c.key+' · 按现有余额约 '+(days>999?'>999':days.toFixed(1))+' 天'+netPart+spikeWarn+expWarn;
  }
  function fmtCkIncomeMap(m) {
    var ks=m?Object.keys(m):[];
    if (!ks.length) return '';
    return ks.map(function (cur) {
      var val=Number(m[cur])||0;
      return (val<0.01?val.toFixed(4):val.toFixed(2))+' '+cur;
    }).join(' + ');
  }
  function snapshot(r,route,spend) {
    var st=r.st, a=r.acct, cr=getCredReadOnly(st,a)||{}, v=resolveAcctLoginView(st,a,cr);
    var problems=[], incidents=[], cats=Object.create(null), conn=resolveConnSummary(st,a,cr);
    function addInc(cat, label) {
      if (problems.indexOf(label)<0) problems.push(label);
      cats[cat]=true;
      incidents.push({cat:cat, label:label});
    }
    var login={banned:'已封禁',expired:'登录失效',net:'网络超时（凭据未失效）',waf:'需人工验证',congested:'渠道拥堵（凭据未失效）',
      direct:'直连凭据',checking:'核验中',valid:'已保存凭据（未核验）',none:'未登录'}[v.state] || '未知';
    if (v.state==='valid' && a.loginCheck && a.loginCheck.state==='valid') login='上次核验有效';
    if (v.state==='banned') addInc('login','已封禁');
    else if (v.state==='expired') addInc('login','登录失效');
    else if (v.state==='net') addInc('net','网络超时（凭据未失效）');
    else if (v.state==='congested') addInc('net','渠道拥堵（凭据未失效）');
    else if (v.state==='waf') addInc('verify','需人工验证');
    if (a.state==='error') addInc('net','同步失败');
    var ck='未知', rec=ckBatch.per[r.key], ckUnconf=false;
    var winInfo=(typeof isWithinStationCheckinWindow==='function')?isWithinStationCheckinWindow(st):{configured:false};
    if (isCheckinDisabled(st,a)||a.checkin==='off') ck='关闭';
    else if (acctCheckinToday(st,a)) ck='今日已签';
    else if (rec && rec.phase==='doing') ck='进行中';
    else if (ckSubmittedUnconfirmed(makeAcctRunner(st,a))) {ck='已提交待核实（先查账不重提）';ckUnconf=true;addInc('checkin','签到待核实');}
    else if (rec && ['fail','expired','verify'].indexOf(rec.kind)>=0) {
      if (rec.kind==='verify') { ck='上次需人工验证'; addInc('verify',ck); addInc('checkin',ck); }
      else if (rec.kind==='expired') { ck='签到登录失效'; addInc('login',ck); addInc('checkin',ck); }
      else { ck='上次签到失败'; addInc('checkin',ck); }
    } else if (winInfo.configured && !winInfo.ok) {
      ck='窗外等待（'+winInfo.start+'–'+winInfo.end+'）';
    } else if (acctCheckinTodo(st,a)) ck='今日待签';
    else if (!st.webLogin) ck='未启用网页签到';
    var ckStat=(typeof computeStationCheckinStats==='function')?computeStationCheckinStats(st,a):null;
    if (ckStat && (ckStat.streak>0 || Object.keys(ckStat.income30).length)) {
      var inc30=fmtCkIncomeMap(ckStat.income30);
      ck+=' · 连签 '+ckStat.streak+' 天'+(inc30?(' · 近30天 '+inc30):'');
    }
    var keysList=callKeysOf(cr,st), usable=keysList.length>0, test=conn && !conn.noKey && !conn.skipped && !conn.staleModel;
    var api=usable?('已配置 '+keysList.length+' 把'):(stationNoKeyAllowed(st)?'免密钥直连':'未配置');
    if (test) api+=conn.ok?' · 上次检测通过':' · 上次检测未通过';
    else if (usable) api+=' · 未实测';
    if (test && !conn.ok && !isAcctUsageDisabled(st,a)) addInc('net','调用异常');
    var bal=a.live && a.live.balance, threshold=effectiveLowBalThresh(st);
    if (a.state==='ok' && bal!=null && Number.isFinite(+bal) && billingModeOf(st)==='prepaid' &&
        !dispCur(st).tokens && !dispCur(st).points && !dispCur(st).requests &&
        threshold>0 && dispVal(st,+bal)<threshold) addInc('lowbal','余额偏低');
    var gw=route?(route.models||[]).length+' 个候选模型':reason(st,a,cr)||'未进入路由';
    var stamp=a.live && a.live.updatedAt;
    var tzLbl=(typeof formatStationTzLabel==='function')?formatStationTzLabel(st):'本机时区';
    var sync=({ok:'正常',error:'失败',loading:'同步中',needlogin:'需登录'})[a.state]||'未知（暂无同步结果）';
    var canSafeRefresh=!!(cats.net && !isAcctBanned(st,a) && v.state!=='expired');
    var needManualLogin=!!((v.state==='expired' || v.state==='waf') && st.webLogin && !isAcctBanned(st,a));
    return {key:r.key, id:st.id, aid:a.id, name:r.fullName, problems:problems, incidents:incidents, cats:cats,
      ckUnconf:ckUnconf, canSafeRefresh:canSafeRefresh, needManualLogin:needManualLogin,
      text:['网站会话　'+login,'调用密钥　'+api,'签到状态　'+ck,'站点同步　'+sync+
        (stamp?' · '+fmtLocalDate(new Date(stamp))+' '+fmtTime(stamp):' · 无时间记录')+' · '+tzLbl,'网关配置　'+gw,health(r,cr,ckStat),forecast(r,spend)].join('\n')};
  }
  function show() {
    var q=el('deskSearch').value.trim().toLowerCase();
    var hits=rows.filter(function (x) {
      if (warnedOnly && !x.problems.length) return false;
      if (activeCat!=='all' && !x.cats[activeCat]) return false;
      if (!q) return true;
      return x.name.toLowerCase().indexOf(q)>=0 || x.problems.join(' ').toLowerCase().indexOf(q)>=0;
    });
    var warnRows=rows.filter(function (x) {return x.problems.length;});
    el('deskCount').textContent='共 '+rows.length+' 个账号，'+warnRows.length+' 个需关注 · 匹配 '+hits.length+' 个';
    el('deskScope').textContent=warnedOnly?'查看全部':'只看异常';
    var dgEl=el('deskDigest');
    if (dgEl) {
      var counts={login:0,net:0,verify:0,lowbal:0,checkin:0};
      warnRows.forEach(function (x) { Object.keys(counts).forEach(function (c) { if (x.cats[c]) counts[c]++; }); });
      var sumParts=Object.keys(counts).filter(function (c) { return counts[c]>0; })
        .map(function (c) { return CAT_LABELS[c]+' '+counts[c]; });
      dgEl.textContent=sumParts.length?('异常分类：'+sumParts.join(' · ')):'当前无待处理异常';
    }
    var batchBtn=el('deskBatchBtn');
    if (batchBtn) {
      var safeN=rows.filter(function (x) { return x.canSafeRefresh || x.ckUnconf; }).length;
      batchBtn.disabled=batchBusy || !safeN;
      batchBtn.textContent=batchBusy?'恢复中…':(safeN?('安全批量恢复 ('+safeN+')'):'安全批量恢复');
    }
    var box=el('deskRows');box.textContent='';
    if (!hits.length) box.textContent=q?'未找到匹配的账号':!rows.length?'暂无站点，请先添加站点':'当前筛选下没有异常，可切换到全部账号查看各项状态。';
    hits.slice(0,limit).forEach(function (x) {
      var section=document.createElement('div'), title=document.createElement('strong'), text=document.createElement('div');
      section.className='mirror-line';title.textContent=x.name+(x.problems.length?' · '+x.problems.join('、'):'');
      text.className='mirror-note';text.textContent=x.text;
      /* 第一颗按钮固定为「查看账号详情」，保证直达与回归脚本一致 */
      var btn=document.createElement('button');btn.type='button';btn.className='btn btn-ghost';btn.textContent='查看账号详情';
      btn.onclick=function () {
        var st=byId(x.id);
        if (!st || !ensureAccounts(st).some(function (a) {return a.id===x.aid;}) || isAppLockedNow()) return tipMsg('账号已变化，请重新读取');
        if (manageMode || current || drag) return tipMsg('请先返回站点列表');
        closeDataAdvSheet();switchTab('stations');onMultiSubAcctTap(x.id,x.aid,stations.indexOf(st)+1);
      };
      var ops=document.createElement('div');ops.className='perf-ops';
      ops.appendChild(btn);
      if (x.canSafeRefresh) {
        var rBtn=document.createElement('button');rBtn.type='button';rBtn.className='btn btn-ghost';rBtn.textContent='刷新核验';
        rBtn.onclick=async function () {
          var st=byId(x.id), acct=st&&acctById(st,x.aid);
          if (!st||!acct||isAppLockedNow()) return tipMsg('账号已变化，请重新读取');
          rBtn.disabled=true;rBtn.textContent='刷新中…';
          try {
            var vst=makeAcctRunner(st,acct);
            var rr=await refreshStation(vst,{fast:true});
            commitAcctRunner(vst,{saveNow:true});
            appendHistory('单号刷新核验', x.name, rr==='ok'?'已恢复正常':('结果：'+rr));
            tipMsg(x.name+' · '+(rr==='ok'?'刷新已恢复':'刷新结果：'+rr));
            toggle(true);
          } finally { rBtn.disabled=false;rBtn.textContent='刷新核验'; }
        };
        ops.appendChild(rBtn);
      }
      if (x.needManualLogin) {
        var lBtn=document.createElement('button');lBtn.type='button';lBtn.className='btn btn-ghost';lBtn.textContent='去登录/验证';
        lBtn.onclick=function () {
          var st=byId(x.id);
          if (!st || !ensureAccounts(st).some(function (a) {return a.id===x.aid;}) || isAppLockedNow()) return tipMsg('账号已变化，请重新读取');
          appendHistory('人工登录/验证', x.name, '用户主动打开登录验证页');
          closeDataAdvSheet();
          if (st.activeAcctId!==x.aid && typeof switchStationAccount==='function') switchStationAccount(st.id,x.aid);
          if (typeof doLogin==='function') doLogin(st.id);
        };
        ops.appendChild(lBtn);
      }
      if (x.ckUnconf) {
        var vBtn=document.createElement('button');vBtn.type='button';vBtn.className='btn btn-ghost';vBtn.textContent='只读查账';
        vBtn.onclick=async function () {
          var st=byId(x.id), acct=st&&acctById(st,x.aid);
          if (!st||!acct||isAppLockedNow()) return tipMsg('账号已变化，请重新读取');
          vBtn.disabled=true;vBtn.textContent='查账中…';
          try {
            var vst=makeAcctRunner(st,acct);
            var vr=await verifyUnconfirmedCheckin(vst);
            commitAcctRunner(vst,{saveNow:true});
            appendHistory('只读查账', x.name, vr&&vr.text||'查账完成');
            tipMsg(x.name+' · '+(vr&&vr.text||'查账完成'));
            toggle(true);
          } finally { vBtn.disabled=false;vBtn.textContent='只读查账'; }
        };
        var cBtn=document.createElement('button');cBtn.type='button';cBtn.className='btn btn-ghost';cBtn.textContent='人工确认已签';
        cBtn.onclick=function () {
          if (typeof ckManualConfirmDone==='function' && ckManualConfirmDone(x.id,x.aid)) {
            appendHistory('人工确认已签', x.name, '用户手动确认今日已签');
            toggle(true);
          }
        };
        var uBtn=document.createElement('button');uBtn.type='button';uBtn.className='btn btn-ghost';uBtn.textContent='解除待核实';
        uBtn.onclick=function () {
          if (typeof ckManualConfirmNotDone==='function' && ckManualConfirmNotDone(x.id,x.aid)) {
            appendHistory('解除待核实', x.name, '用户确认未签并清除待核实守卫');
            toggle(true);
          }
        };
        ops.appendChild(vBtn);ops.appendChild(cBtn);ops.appendChild(uBtn);
      }
      section.appendChild(title);section.appendChild(text);section.appendChild(ops);box.appendChild(section);
    });
    el('deskMore').hidden=hits.length<=limit;
  }

  /* 4.1.19-02 安全批量恢复：仅对明确安全的项执行（网络异常刷新 / 待核实只读查账），
     强确认触发，严禁自动重登、严禁对已提交签到重复提交 */
  async function batchRecover() {
    if (batchBusy || isAppLockedNow()) return;
    if (refreshing || (typeof ckBatch!=='undefined' && ckBatch && ckBatch.running)) {
      tipMsg('当前已有批量任务运行中，请稍候');
      return;
    }
    var netTargets=rows.filter(function (x) { return x.canSafeRefresh; });
    var ckTargets=rows.filter(function (x) { return x.ckUnconf; });
    var manualSkip=rows.filter(function (x) { return x.problems.length && !x.canSafeRefresh && !x.ckUnconf; }).length;
    if (!netTargets.length && !ckTargets.length) {
      tipMsg('当前没有可安全自动恢复的异常项（登录/验证类需人工处理）');
      return;
    }
    var confirmMsg='将仅执行安全只读恢复：\n' +
      (netTargets.length?('· 网络/同步异常刷新：'+netTargets.length+' 项\n'):'') +
      (ckTargets.length?('· 待核实签到只读查账（不重复提交签到）：'+ckTargets.length+' 项\n'):'') +
      (manualSkip?('· 已跳过需人工处理的敏感项（登录/验证/封禁/低余额）：'+manualSkip+' 项'):'');
    if (typeof appConfirm==='function') {
      var ok=await appConfirm(confirmMsg, {title:'确认安全批量恢复', okText:'开始安全恢复'});
      if (!ok) return;
    }
    batchBusy=true;
    var schedTok=(window.MirrorBgScheduler && typeof MirrorBgScheduler.begin==='function')?MirrorBgScheduler.begin('recover'):0;
    show();
    var okNet=0, okCk=0, failN=0, lockedStop=false;
    try {
      for (var i=0;i<netTargets.length;i++) {
        if (isAppLockedNow()) { lockedStop=true; break; }
        var it=netTargets[i], st=byId(it.id), acct=st&&acctById(st,it.aid);
        if (!st||!acct||isAcctBanned(st,acct)) continue;
        try {
          var vst=makeAcctRunner(st,acct);
          var rr=await refreshStation(vst,{fast:true});
          commitAcctRunner(vst,{saveNow:true});
          if (rr==='ok') okNet++; else failN++;
        } catch (_) { failN++; }
      }
      for (var j=0;j<ckTargets.length && !lockedStop;j++) {
        if (isAppLockedNow()) { lockedStop=true; break; }
        var ckIt=ckTargets[j], st2=byId(ckIt.id), acct2=st2&&acctById(st2,ckIt.aid);
        if (!st2||!acct2||isAcctBanned(st2,acct2)) continue;
        try {
          var vst2=makeAcctRunner(st2,acct2);
          var vr=await verifyUnconfirmedCheckin(vst2);
          commitAcctRunner(vst2,{saveNow:true});
          if (vr && (vr.kind==='already'||vr.kind==='done'||vr.kind==='unchecked')) okCk++; else failN++;
        } catch (_) { failN++; }
      }
      var sum='刷新恢复 '+okNet+'/'+netTargets.length+'，查账核实 '+okCk+'/'+ckTargets.length+(manualSkip?'，跳过敏感项 '+manualSkip:'')+(lockedStop?'（应用锁定已中止）':'');
      appendHistory('安全批量恢复', (netTargets.length+ckTargets.length)+' 项', sum);
      tipMsg('安全批量恢复完成：'+sum, 3600);
    } finally {
      if (schedTok && window.MirrorBgScheduler && typeof MirrorBgScheduler.end==='function') MirrorBgScheduler.end(schedTok);
      batchBusy=false;
      if (typeof syncOverviewInPlace==='function') syncOverviewInPlace(true);
      if (typeof syncToolsBodyInPlace==='function') syncToolsBodyInPlace();
      toggle(true);
    }
  }
  function clearHistory() {
    saveJsonList(HISTORY_LS, [], 60);
    saveJsonList(INCIDENT_LS, [], 120);
    renderHistory();
    tipMsg('已清空异常合并与处理历史');
  }
  function toggle(open) {
    var id=++revision;
    rows=[];limit=16;
    el('deskRows').textContent='';el('deskMore').hidden=true;
    if (!open) {
      el('deskSearch').value='';
      if (el('deskCat')) el('deskCat').value='all';
      activeCat='all'; warnedOnly=true;
      return;
    }
    el('deskCount').textContent='正在读取本地记录…';
    requestAnimationFrame(function () {setTimeout(function () {
      if(id!==revision || !el('accountDesk').open || isAppLockedNow()) return;
      try {
        var items=accounts(), get=indexRoutes(buildGatewayRoutesPayload()), spend=spendIndex();
        rows=items.map(function (r) {return snapshot(r,get(r),spend);});
        mergeIncidentsFromRows(rows);
        show();
        renderHistory();
      } catch(e) {el('deskCount').textContent='读取失败，请重新读取';diagSwallow('account-desk',e);}
    },0);});
  }
  return {
    toggle:toggle,
    scope:function () {warnedOnly=!warnedOnly;limit=16;show();},
    setCat:function (cat) {activeCat=CAT_LABELS[cat]?cat:'all';limit=16;show();},
    filter:function () {limit=16;show();},
    more:function () {limit+=16;show();},
    batchRecover:batchRecover,
    clearHistory:clearHistory,
    incidentDigest:incidentDigest,
    loadAlertPrefs:loadAlertPrefs,
    setAlertPref:setAlertPref,
    inspectRoute:inspectRoute
  };
})();
