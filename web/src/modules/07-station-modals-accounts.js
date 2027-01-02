/* ---------- 模型浮层 ---------- */
/* v2.5.3 测试模型自选（用户点名）：点选任一模型即设为该站的
   测试模型（st.testModel 按站持久化），行内以「· 测试用」标
   记；再点一次已选行取消自选、回自动模式。探针（批次与详情
   单站共用 probeStation）自选后只打这一个模型、不顺延——
   用户选它就是要验它，不可用就如实落「该模型不可用」 */
/* v3.0：浮层加搜索过滤与逐行操作（设为测试模型/复制模型名）；
   列表渲染抽 renderModelItems，搜索与点选都只重渲列表不整层重开 */
var modelsId = null;
function setTestModel(id, m) {
  var st = byId(id); if (!st) return; var actA = activeAcctOf(st);
  if (typeof isAcctBanned === 'function' && isAcctBanned(st, actA)) {
    tipMsg(acctDisplayName(st, actA) + ' · 该账号已被封禁，无法参与连通测试');
    return;
  }
  if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, actA)) {
    tipMsg(acctDisplayName(st, actA) + ' · 该账号已停用，请先启用后再设置测试模型');
    return;
  }
  st.testModel = (st.testModel === m) ? null : m;
  if (st.testModel) { st.testModelStale = null; st.testModelPendingVerify = false; }
  if (actA) { actA.testModel = st.testModel; actA.testModelStale = st.testModelStale; actA.testModelPendingVerify = st.testModelPendingVerify; actA._selVer = (Number(actA._selVer) || 0) + 1; }
  if (st.testModel && typeof syncConnFromModelProbe === 'function') {
    var _vmSet = (st._modelVerifyMap && st._modelVerifyMap[acctKeyOf(st, actA)]) || null;
    var _vrSet = _vmSet ? _vmSet[st.testModel] : null;
    if (_vrSet && _vrSet.ok === true) {
      syncConnFromModelProbe(st, actA, st.testModel, _vrSet, { forceStation: true, noUi: true });
    }
  }
  saveStations(); renderModelItems(); renderAll(null);
}
function clearTestModel(id) {
  var st = byId(id); if (!st) return; var actA = activeAcctOf(st);
  st.testModel = null; st.testModelStale = null; st.testModelPendingVerify = false;
  if (actA) { actA.testModel = null; actA.testModelStale = null; actA.testModelPendingVerify = false; actA._selVer = (Number(actA._selVer) || 0) + 1; }
  saveStations(); renderModelItems(); renderAll(null); tipMsg('已恢复自动选模');
}
var _moFilter = 'all';
var _moShownCap = 80;
var _moSearchTimer = null;
function onModelSearchInput() {
  _moShownCap = 80;
  if (_moSearchTimer) clearTimeout(_moSearchTimer);
  _moSearchTimer = setTimeout(function () {
    _moSearchTimer = null;
    renderModelItems();
  }, 120);
}
function setModelFilter(f) {
  _moFilter = (f === 'ok' || f === 'untested' || f === 'bad') ? f : 'all';
  _moShownCap = 80;
  renderModelItems();
}
function loadMoreModelItems() {
  _moShownCap += 80;
  renderModelItems();
}
async function purgeFailedModels() {
  var st = byId(modelsId);
  if (!st || !Array.isArray(st.models) || !st.models.length) return;
  var vMap = (st._modelVerifyMap && st._modelVerifyMap[acctKeyOf(st)]) || null;
  if (!vMap) { tipMsg('当前没有已标不通的模型'); return; }
  var toDel = st.models.filter(function (m) {
    var vr = vMap[m];
    return !!(vr && vr.ok === false && !vr.skipped);
  });
  if (!toDel.length) { tipMsg('当前没有已标不通的模型'); return; }
  /* P1 删模型确认：批量清理先确认，防误触整批进黑名单 */
  if (typeof appConfirm === 'function' && !(await appConfirm('将把 ' + toDel.length + ' 个不通模型移入黑名单（拉取不再加回，抽屉底部可恢复）。', { title: '清理不通模型', okText: '清理', danger: true }))) return;
  var delMap = {};
  if (!Array.isArray(st.deletedModels)) st.deletedModels = [];
  st.deletedModels.forEach(function (x) { delMap[x] = true; });
  toDel.forEach(function (m) {
    if (!delMap[m]) { delMap[m] = true; st.deletedModels.push(m); }
    if (st.testModel === m) { st.testModel = null; st.testModelStale = null; st.testModelPendingVerify = false; }
    if (st.lastOkModel === m) st.lastOkModel = null;
  });
  st.models = st.models.filter(function (m) { return !delMap[m]; });
  var actP = activeAcctOf(st);
  if (actP && toDel.indexOf(actP.lastOkModel) >= 0) actP.lastOkModel = null;
  syncActiveToAccount(st);
  try { pruneStaleModelRecords({ stId: st.id, persist: false }); } catch (ePrP) { typeof diagSwallow === 'function' && diagSwallow('07:82', ePrP); }
  saveStations();
  if (typeof syncGatewayRoutesNow === 'function') syncGatewayRoutesNow();
  if (typeof syncGwUiAll === 'function') syncGwUiAll();
  _moFilter = 'all';
  _moShownCap = 80;
  renderModelItems();
  syncDetailInPlace(st.id);
  if (typeof modelsBatch !== 'undefined' && modelsBatch && modelsBatch.per && modelsBatch.per[st.id] && modelsBatch.per[st.id].ok) {
    modelsBatch.per[st.id].count = st.models.length;
    modelsBatch.per[st.id].text = String(modelsBatch.per[st.id].text || '').replace(/^\d+/, String(st.models.length));
    if (typeof renderModelsBatchList === 'function') renderModelsBatchList();
  }
  tipMsg('✓ 已批量清理 ' + toDel.length + ' 个不通模型（底部可一键恢复）', 0, 'ok');
}
function openModels(id) {
  var st = byId(id);
  /* 最终包A：账号目录与站级镜像不一致时以有效目录为准回填镜像，抽屉不空 */
  if (st && typeof stationModelsOf === 'function') { var _effOm = stationModelsOf(st); if (_effOm.length && !(Array.isArray(st.models) && st.models.length)) st.models = _effOm.slice(); }
  var hasModels = !!(st && Array.isArray(st.models) && st.models.length);
  var hasDeleted = !!(st && Array.isArray(st.deletedModels) && st.deletedModels.length);
  if (!st || (!hasModels && !hasDeleted)) return;
  if (!Array.isArray(st.models)) st.models = [];
  modelsId = id;
  _moFilter = 'all';
  _moShownCap = 80;
  var si = document.getElementById('modelSearch');
  if (si) si.value = '';
  renderModelItems(true);
  var mo = document.getElementById('modelOverlay');
  var mbOv = document.getElementById('modelsBatchOverlay');
  mo.classList.toggle('stacked-over', !!(mbOv && mbOv.classList.contains('open')));
  mo.classList.add('open');
  layerPush('models');
  staggerModalRows(mo, '.mo-item');
}
function renderModelItems(force) {
  var _mo = document.getElementById('modelOverlay');
  if (!force && _mo && !_mo.classList.contains('open')) return;
  var st = byId(modelsId);
  if (!st) return;
  if (!Array.isArray(st.models)) st.models = [];
  document.getElementById('moTitle').textContent = st.name + ' · 模型列表';
  var si = document.getElementById('modelSearch');
  var q = si ? si.value.trim().toLowerCase() : '';
  var vMap = (st._modelVerifyMap && st._modelVerifyMap[acctKeyOf(st)]) || null;
  var idxByName = {};
  var okCnt = 0, badCnt = 0, untCnt = 0;
  for (var ii = 0; ii < st.models.length; ii++) {
    var mn0 = st.models[ii];
    if (idxByName[mn0] === undefined) idxByName[mn0] = ii;
    var vr0 = vMap ? vMap[mn0] : null;
    if (vr0 && vr0.ok === true) okCnt++;
    else if (vr0 && vr0.ok === false && !vr0.skipped) badCnt++;
    else untCnt++;
  }
  var ordered = (typeof sortModelsForDisplayAndProbe === 'function')
    ? sortModelsForDisplayAndProbe(st.models, st, activeAcctOf(st))
    : st.models.slice();
  var filtered = ordered.filter(function (m) {
    if (q && String(m).toLowerCase().indexOf(q) < 0) return false;
    if (_moFilter === 'all') return true;
    var vrF = vMap ? vMap[m] : null;
    if (_moFilter === 'ok') return !!(vrF && vrF.ok === true);
    if (_moFilter === 'bad') return !!(vrF && vrF.ok === false && !vrF.skipped);
    return !(vrF && (vrF.ok === true || (vrF.ok === false && !vrF.skipped)));
  });
  var srcLabel = st.modelsSource === 'key' ? '密钥授权'
    : (st.modelsSource === 'session' ? '登录态'
      : (st.modelsSource === 'public' ? '公开目录' : ''));
  document.getElementById('moSub').textContent = (q || _moFilter !== 'all')
    ? ('匹配 ' + filtered.length + ' / ' + st.models.length + ' 个模型' + (srcLabel ? (' · ' + srcLabel) : ''))
    : ('共 ' + st.models.length + ' 个模型' + (srcLabel ? (' · ' + srcLabel) : '') + ' · 点选设为测试模型');
  var fbEl = document.getElementById('moFilterBar');
  if (fbEl) {
    morphHtmlInPlace(fbEl, '<div class="mo-filter-chips">' +
      '<button type="button" class="mo-chip' + (_moFilter === 'all' ? ' on' : '') + '" onclick="setModelFilter(\'all\')">全部 ' + st.models.length + '</button>' +
      (okCnt ? ('<button type="button" class="mo-chip' + (_moFilter === 'ok' ? ' on' : '') + '" onclick="setModelFilter(\'ok\')">畅通 ' + okCnt + '</button>') : '') +
      (untCnt ? ('<button type="button" class="mo-chip' + (_moFilter === 'untested' ? ' on' : '') + '" onclick="setModelFilter(\'untested\')">未测 ' + untCnt + '</button>') : '') +
      (badCnt ? ('<button type="button" class="mo-chip' + (_moFilter === 'bad' ? ' on' : '') + '" onclick="setModelFilter(\'bad\')">不通 ' + badCnt + '</button>') : '') +
    '</div>' +
    (badCnt ? ('<button type="button" class="mo-chip danger" onclick="purgeFailedModels()">清理不通 (' + badCnt + ')</button>') : ''));
  }
  /* v3.9.8 安全加固：绝不把远端接口返回的模型名拼入内联 JS 字符串（阻断恶意中转站 XSS），
     统一传递整数索引并在函数内回查 st.models[idx] */
  var items = [];
  if (st.testModel && st.models.indexOf(st.testModel) < 0) {
    items.push('<div class="mo-item mo-sel"><span class="mo-name">' + esc(st.testModel) + '<span class="mo-tag warn">' + (st.testModelPendingVerify ? ' · 目录待核实' : ' · 已失效') + '</span></span><span class="mo-ops"><button class="mini-act on" onclick="clearTestModel(\'' + escJs(st.id) + '\')">清除测试</button></span></div>');
  } else if (st.testModelStale && !st.testModel) {
    items.push('<div class="mo-item"><span class="mo-name">' + esc(st.testModelStale) + '<span class="mo-tag warn"> · 已从新目录移除</span></span><span class="mo-ops"><button class="mini-act" onclick="clearTestModel(\'' + escJs(st.id) + '\')">知道了</button></span></div>');
  }
  var showN = Math.min(filtered.length, _moShownCap);
  for (var fi = 0; fi < showN; fi++) {
    var m = filtered[fi];
    var mi = idxByName[m];
    if (mi === undefined) continue;
    var sel = st.testModel === m, vr = vMap ? vMap[m] : null;
    var testing = !!_moTestingMap[acctKeyOf(st) + '|' + m];
    var vTag = testing
      ? '<span class="mo-tag"> · 测试中…</span>'
      : (modelKindSelfTestTag(m) || (vr ? (vr.skipped ? '<span class="mo-tag"> · ' + esc(vr.text || '模型自测') + '</span>' : (vr.ok ? ('<span class="mo-tag ok"> · 畅通 ' + (vr.ms ? ((vr.ms / 1000).toFixed(1) + 's') : '') + '</span>') : ('<span class="mo-tag err"' + (vr.text ? (' style="cursor:pointer;text-decoration:underline dotted" onclick="event.stopPropagation();showModelFailReasonByIdx(' + mi + ')"') : '') + '> · 不通</span>'))) : ''));
    items.push('<div class="mo-item' + (sel ? ' mo-sel' : '') + '" data-morph-key="model:' + esc(m) + '"><span class="mo-name" onclick="setTestModelByIdx(' + mi + ')">' + esc(m) + (sel ? '<span class="mo-tag"> · 测试用</span>' : '') + vTag + '</span><span class="mo-ops"><button type="button" class="mini-act' + (testing ? ' on' : '') + '" onclick="testSingleModelByIdx(' + mi + ')"' + (testing ? ' disabled' : '') + '>' + (testing ? '测中…' : '测试') + '</button><button type="button" class="mini-act' + (sel ? ' on' : '') + '" onclick="setTestModelByIdx(' + mi + ')">' + (sel ? '取消测试' : '设为测试') + '</button><button type="button" class="mini-act" onclick="copyModelNameByIdx(' + mi + ')">复制</button><button type="button" class="mini-act mo-del" aria-label="删除模型" onclick="deleteModelByIdx(' + mi + ')">删除</button></span></div>');
  }
  if (filtered.length > showN) {
    items.push('<button type="button" class="mo-more-btn" onclick="loadMoreModelItems()">显示更多（剩余 ' + (filtered.length - showN) + ' 个）</button>');
  }
  if (Array.isArray(st.deletedModels) && st.deletedModels.length && !q) {
    items.push('<div class="mo-item"><span class="mo-name">已手动删除 ' + st.deletedModels.length + ' 个模型<span class="mo-tag"> · 拉取不再加回</span></span><span class="mo-ops"><button class="mini-act" onclick="restoreDeletedModels()">恢复</button></span></div>');
  }
  morphHtmlInPlace(document.getElementById('moList'), items.length ? items.join('') : '<div class="mo-empty">没有匹配的模型</div>', { listSelector: '.mo-item', animateRemove: false });
}
var _moTestingMap = {};
async function testSingleModelByIdx(idx) {
  var st = byId(modelsId);
  if (!st || !st.models || idx < 0 || idx >= st.models.length) return;
  var m = st.models[idx];
  var ak = acctKeyOf(st);
  var tk = ak + '|' + m;
  if (_moTestingMap[tk]) return;
  var cred = getCred(st) || {};
  var ks = typeof callKeysOf === 'function' ? callKeysOf(cred, st) : keysOf(cred);
  if (!ks.length) {
    tipMsg('当前账号暂无可用密钥，请先获取或配置密钥');
    return;
  }
  if (typeof probeExplicitModelWithKey !== 'function') {
    tipMsg('检测引擎尚未就绪');
    return;
  }
  if (window.MuseBridge && typeof MuseBridge.clearDnsCache === 'function') {
    try { MuseBridge.clearDnsCache(); } catch (eDnsM) { typeof diagSwallow === 'function' && diagSwallow('07:clearDnsSingleModel', eDnsM); }
  }
  _moTestingMap[tk] = true;
  doHaptic('tick');
  renderModelItems();
  var actA = activeAcctOf(st);
  var vst = (typeof makeAcctRunner === 'function' && actA) ? makeAcctRunner(st, actA) : st;
  var realKs = typeof keysOf === 'function' ? keysOf(cred) : [];
  var prefK = (typeof pickPrimaryKey === 'function') ? pickPrimaryKey(cred) : '';
  var orderedKs = ks.slice();
  if (prefK && orderedKs.indexOf(prefK) > 0) {
    orderedKs = [prefK].concat(orderedKs.filter(function (x) { return x !== prefK; }));
  }
  var t0 = Date.now();
  try {
    var r = null, bestR = null, bestRank = -1, winKey = '', winRealIdx = -1;
    for (var _tkI = 0; _tkI < orderedKs.length; _tkI++) {
      var curK = orderedKs[_tkI];
      var curR = await probeExplicitModelWithKey(vst, Object.assign({}, cred, { apiKey: curK, keys: [curK] }), m);
      if (curR && (curR.ok || curR.skipped)) {
        r = curR;
        winKey = curK;
        winRealIdx = realKs.indexOf(curK);
        break;
      }
      var curRk = (typeof probeVerdictRank === 'function') ? probeVerdictRank(curR, (curR && curR.protocol) || 'chat') : 0;
      if (!bestR || curRk > bestRank) { bestR = curR; bestRank = curRk; }
      if (curR && (curR.aborted || curR.accountBanned || curR.netFail)) break;
    }
    if (!r) r = bestR || { ok: false, text: '不通 · 接口异常' };
    var ms = (r && Number(r.ms) > 0) ? Number(r.ms) : Math.max(1, Date.now() - t0);
    if (r.ok && winRealIdx >= 0 && typeof noteKeyResult === 'function') {
      noteKeyResult(vst, winRealIdx, 'ok', r.web ? 'probe+web' : undefined, 'callable');
    }
    if (!st._modelVerifyMap || typeof st._modelVerifyMap !== 'object') st._modelVerifyMap = {};
    if (!st._modelVerifyMap[ak] || typeof st._modelVerifyMap[ak] !== 'object') st._modelVerifyMap[ak] = {};
    var vmInfo = {
      ok: !!(r && r.ok),
      skipped: !!(r && r.skipped),
      ms: ms,
      stream: !!(r && r.stream),
      web: !!(r && r.web),
      protocol: (r && r.protocol) || null,
      keyTail: (r && r.ok && winKey && typeof keyTail === 'function') ? keyTail(winKey) : null,
      respModel: (r && r.respModel) || null,
      text: (r && r.ok) ? '' : String((r && r.text) || '不通').slice(0, 120),
      at: Date.now()
    };
    st._modelVerifyMap[ak][m] = vmInfo;
    if (vst !== st && typeof commitAcctRunner === 'function') {
      commitAcctRunner(vst, { skipFields: ['testModel', 'testModelStale', 'testModelPendingVerify'] });
    }
    if (typeof syncConnFromModelProbe === 'function' && actA) {
      syncConnFromModelProbe(st, actA, m, vmInfo, { noUi: true });
    }
    saveStations();
    if (r && r.ok) {
      doHaptic('ok');
      tipMsg(m + ' · 畅通 ' + (ms / 1000).toFixed(1) + 's');
    } else if (r && r.skipped) {
      tipMsg(m + ' · ' + (r.text || '模型自测') + '（不参与测通，未发请求）');
    } else {
      doHaptic('err');
      tipMsg(m + ' · ' + ((r && r.text) ? r.text : '不通'));
    }
  } catch (e) {
    doHaptic('err');
    tipMsg(m + ' · 测试异常: ' + (e && e.message ? e.message : String(e || '未知错误')));
  } finally {
    delete _moTestingMap[tk];
    if (modelsId === st.id) renderModelItems();
    if (typeof syncDetailInPlace === 'function') syncDetailInPlace(st.id);
  }
}
async function showModelFailReasonByIdx(idx) {
  var st = byId(modelsId);
  if (!st || !st.models || idx < 0 || idx >= st.models.length) return;
  var m = st.models[idx];
  var vMap = (st._modelVerifyMap && st._modelVerifyMap[acctKeyOf(st)]) || null;
  var vr = vMap ? vMap[m] : null;
  var msg = (vr && vr.text) ? vr.text : '暂无详细报错记录，可点右侧「测试」重新探测';
  doHaptic('tick');
  if (typeof appConfirm === 'function') {
    var wantCopy = await appConfirm(msg, { title: m + ' · 异常详情', okText: '复制报错', cancelText: '关闭' });
    if (wantCopy && typeof copyText === 'function') copyText(m + ': ' + msg, '已复制报错详情');
  } else {
    tipMsg(m + ' · ' + msg);
  }
}
function setTestModelByIdx(idx) {
  var st = byId(modelsId);
  if (!st || !st.models || idx < 0 || idx >= st.models.length) return;
  setTestModel(st.id, st.models[idx]);
}
function copyModelNameByIdx(idx) {
  var st = byId(modelsId);
  if (!st || !st.models || idx < 0 || idx >= st.models.length) return;
  copyModelName(st.models[idx]);
}
/* v4.0.73 手动删除站点模型：从账号列表移除并进黑名单（拉取不加回），
   删的是 testModel/lastOkModel 时同步清引用；恢复入口在抽屉底部 */
async function deleteModelByIdx(idx) {
  var st = byId(modelsId);
  if (!st || !st.models || idx < 0 || idx >= st.models.length) return;
  var m = st.models[idx];
  /* P1 删模型确认 */
  if (typeof appConfirm === 'function' && !(await appConfirm('删除模型「' + m + '」？删除后拉取不再加回，抽屉底部可恢复。', { title: '删除模型', okText: '删除', danger: true }))) return;
  if (!byId(modelsId) || st.models.indexOf(m) < 0) return;
  st.models = st.models.filter(function (x) { return x !== m; });
  if (!Array.isArray(st.deletedModels)) st.deletedModels = [];
  if (st.deletedModels.indexOf(m) < 0) st.deletedModels.push(m);
  if (st.testModel === m) { st.testModel = null; st.testModelStale = null; st.testModelPendingVerify = false; }
  if (st.lastOkModel === m) st.lastOkModel = null;
  var actD = activeAcctOf(st);
  if (actD && actD.lastOkModel === m) actD.lastOkModel = null;
  var akD = acctKeyOf(st, actD);
  if (st._modelVerifyMap && st._modelVerifyMap[akD]) delete st._modelVerifyMap[akD][m];
  syncActiveToAccount(st);
  /* v4.0.83 删模型即清其测通/健康记录，不死在存档里 */
  try { pruneStaleModelRecords({ stId: st.id, persist: false }); } catch (ePr4) { typeof diagSwallow === 'function' && diagSwallow('07:287', ePr4); }
  saveStations();
  if (typeof syncGatewayRoutesNow === 'function') syncGatewayRoutesNow();
  if (typeof syncGwUiAll === 'function') syncGwUiAll();
  renderModelItems();
  syncDetailInPlace(st.id);
  if (typeof modelsBatch !== 'undefined' && modelsBatch && modelsBatch.per && modelsBatch.per[st.id] && modelsBatch.per[st.id].ok) {
    modelsBatch.per[st.id].count = st.models.length;
    modelsBatch.per[st.id].text = String(modelsBatch.per[st.id].text || '').replace(/^\d+/, String(st.models.length));
    if (typeof renderModelsBatchList === 'function') renderModelsBatchList();
  }
  tipMsg('已删除模型 ' + m + '（抽屉底部可恢复）');
}
function restoreDeletedModels() {
  var st = byId(modelsId);
  if (!st || !Array.isArray(st.deletedModels) || !st.deletedModels.length) return;
  st.deletedModels = [];
  syncActiveToAccount(st);
  saveStations();
  if (typeof syncGatewayRoutesNow === 'function') syncGatewayRoutesNow();
  if (typeof syncGwUiAll === 'function') syncGwUiAll();
  renderModelItems();
  tipMsg('已恢复删除的模型，正在重新拉取…');
  pullModelsOne(st.id, { silent: false });
}
function copyModelName(m, okLabel) {
  var msgOk = okLabel || '已复制模型名';
  return copyTextUnified(String(m || '')).then(function (ok) {
    tipMsg(ok ? msgOk : '复制失败，请长按手动复制');
    return ok;
  });
}
window.copyText = copyModelName;
function closeModels() {
  var mo = document.getElementById('modelOverlay');
  mo.classList.remove('open');
  mo.classList.remove('stacked-over');
  layerPop('models');
}
  /* ---------- v2.4.0 返回键接管（页面侧）：打开层栈 + handleNativeBack ----------
     真机实报：任何二级菜单里按手机返回键直接退到桌面——主 WebView
     是单页文件、没有历史可退，原生旧逻辑只能退出。本版页面侧维护
     一个「打开层栈」：各弹层/浮层的正规打开/关闭函数顺手登记/注销
     （openSheet2/closeSheet2、openRename/closeRename、openModels/
     closeModels、openCkOverlay/closeCkOverlay、openConnOverlay/
     closeConnOverlay、管理模式 toggleManage/enterManage），原生按
     返回时调 handleNativeBack：
       ① 栈顶层还开着 → 走它自己的正规关闭函数关掉，消费本次返回；
          栈里若有已自行关掉的陈旧条目，跳过继续往下找；
       ② 无层可关但不在总览（current !== 0）→ goHome() 回总览，消费；
       ③ 总览且无层 → 返回 false，原生走系统默认退出。
     关闭一律走既有正规函数，不许在这里另写一套隐藏逻辑；全部签到
     浮层正在跑批次时，返回 = 点它自带关闭钮（同一个 closeCkOverlay），
     批次的收尾/停止语义与点钮完全一致。 */
  var LAYER_DEFS = {
    edit: {
      isOpen: function () { return document.getElementById('editSheet').classList.contains('open'); },
      close: function () { closeEdit(); }
    },
    key: {
      isOpen: function () { return document.getElementById('keySheet').classList.contains('open'); },
      close: function () { closeKeyEdit(); }
    },
    pw: {
      isOpen: function () { return document.getElementById('pwSheet').classList.contains('open'); },
      close: function () { closePwEdit(); }
    },
    confirm: {
      isOpen: function () { return document.getElementById('confirmSheet').classList.contains('open'); },
      close: function () { closeConfirm(); }
    },
    dup: {
      isOpen: function () { return document.getElementById('dupSheet').classList.contains('open'); },
      close: function () { closeDupPop(); }
    },
    rename: {
      isOpen: function () { return renameOpen; },
      close: function () { closeRename(); }
    },
    models: {
      isOpen: function () { return document.getElementById('modelOverlay').classList.contains('open'); },
      close: function () { closeModels(); }
    },
    ck: {
      isOpen: function () { return document.getElementById('ckOverlay').classList.contains('open'); },
      close: function () { closeCkOverlay(); }
    },
    conn: {
      isOpen: function () { return document.getElementById('connOverlay').classList.contains('open'); },
      close: function () { closeConnOverlay(); }
    },
    keys: {
      isOpen: function () { return document.getElementById('keysOverlay').classList.contains('open'); },
      close: function () { closeKeysOverlay(); }
    },
    spFetch: {
      isOpen: function () { var e = document.getElementById('spFetchOverlay'); return !!(e && e.classList.contains('open')); },
      close: function () { closeSpFetchOverlay(); }
    },
    /* v3.2 裁定修复（P1-4）：整理仅存在于总览，与详情互斥由此式
       钉死（current===0 合取），不靠调用方隐式前提 */
    manage: {
      isOpen: function () { return manageMode && current === 0; },
      close: function () { toggleManage(); }
    },
    menu: {
      isOpen: function () { return document.getElementById('menuSheet').classList.contains('open'); },
      close: function () { closeDetailMenu(); }
    },
    ckCfg: {
      isOpen: function () { return document.getElementById('ckCfgSheet').classList.contains('open'); },
      close: function () { closeCkCfg(); }
    },
    ckHub: {
      isOpen: function () { return document.getElementById('ckHubOverlay').classList.contains('open'); },
      close: function () { closeCkHub(); }
    },
    acct: {
      isOpen: function () { return document.getElementById('acctSheet').classList.contains('open'); },
      close: function () { closeAcctSheet(); }
    },
    backup: {
      isOpen: function () { return document.getElementById('backupSheet').classList.contains('open'); },
      close: function () { closeBackupSheet(); }
    },
    ckLedger: {
      isOpen: function () { return document.getElementById('ckLedgerOverlay').classList.contains('open'); },
      close: function () { closeCkLedger(); }
    },
    modelsBatch: {
      isOpen: function () { return document.getElementById('modelsBatchOverlay').classList.contains('open'); },
      close: function () { closeModelsBatchOverlay(); }
    },
    ckMode: {
      isOpen: function () { return document.getElementById('ckModeSheet').classList.contains('open'); },
      close: function () { closeCkModeSheet(); }
    },
    browserState: {
      isOpen: function () { var el = document.getElementById('browserStateSheet'); return !!(el && el.classList.contains('open')); },
      close: function () { closeBrowserLoginStateChooser(); }
    },
    proto: {
      isOpen: function () { var el = document.getElementById('protoSheet'); return !!(el && el.classList.contains('open')); },
      close: function () { if (typeof closeProtoSheet === 'function') closeProtoSheet(); }
    },
    relogin: {
      isOpen: function () { return document.getElementById('reloginOverlay').classList.contains('open'); },
      close: function () { closeReloginOverlay(); }
    },
    lat: {
      isOpen: function () { return document.getElementById('latOverlay').classList.contains('open'); },
      close: function () { closeLatOverlay(); }
    },
    webdav: {
      isOpen: function () { return document.getElementById('webdavSheet').classList.contains('open'); },
      close: function () { closeWebDavSheet(); }
    },
    bgSync: {
      isOpen: function () { return document.getElementById('bgSyncSheet').classList.contains('open'); },
      close: function () { closeBgSyncSheet(); }
    },
    gateway: {
      isOpen: function () { var e = document.getElementById('gatewaySheet'); return !!(e && e.classList.contains('open')); },
      close: function () { if (typeof closeGatewaySheet === 'function') closeGatewaySheet(); }
    },
    alertCenter: {
      isOpen: function () { var e = document.getElementById('alertCenterSheet'); return !!(e && e.classList.contains('open')); },
      close: function () { if (typeof closeAlertCenterSheet === 'function') closeAlertCenterSheet(); }
    },
    assetBreakdown: {
      isOpen: function () { var e = document.getElementById('assetBreakdownSheet'); return !!(e && e.classList.contains('open')); },
      close: function () { if (typeof closeAssetBreakdownSheet === 'function') closeAssetBreakdownSheet(); }
    },
    spendLedger: {
      isOpen: function () { var e = document.getElementById('spendLedgerOverlay'); return !!(e && e.classList.contains('open')); },
      close: function () { if (typeof closeSpendLedger === 'function') closeSpendLedger(); }
    },
    update: {
      isOpen: function () { return document.getElementById('updateSheet').classList.contains('open'); },
      close: function () { closeUpdateSheet(); }
    },
    pref: {
      isOpen: function () { return document.getElementById('prefSheet').classList.contains('open'); },
      close: function () { closePrefSheet(); }
    },
    dataAdv: {
      isOpen: function () { return document.getElementById('dataAdvSheet').classList.contains('open'); },
      close: function () { closeDataAdvSheet(); }
    },
    diag: { isOpen: function () { return document.getElementById('diagOverlay').classList.contains('open'); }, close: function () { closeDiagOverlay(); } },
    exportCfg: { isOpen: function () { var el = document.getElementById('exportCfgOverlay'); return !!(el && el.classList.contains('open')); }, close: function () { if (typeof closeExportCfgOverlay === 'function') closeExportCfgOverlay(); } },
    gwLogDetail: { isOpen: function () { var el = document.getElementById('gwLogDetailModal'); return !!(el && el.classList.contains('open')); }, close: function () { if (typeof closeGwLogDetail === 'function') closeGwLogDetail(); } },
    gwQuickChat: { isOpen: function () { var el = document.getElementById('gwQuickChatOverlay'); return !!(el && el.classList.contains('open')); }, close: function () { if (typeof closeGwQuickChat === 'function') closeGwQuickChat(); } },
    appConfirm: {
      isOpen: function () { var e = document.getElementById('appConfirmSheet'); return !!(e && e.classList.contains('open')); },
      close: function () { if (typeof appConfirmResolve === 'function') appConfirmResolve(false); }
    },
    appSelect: {
      isOpen: function () { var e = document.getElementById('appSelectSheet'); return !!(e && e.classList.contains('open')); },
      close: function () { if (typeof appSelectResolve === 'function') appSelectResolve(null); }
    },
    appDateTime: {
      isOpen: function () { var e = document.getElementById('appDateTimeSheet'); return !!(e && e.classList.contains('open')); },
      close: function () { if (typeof appDateTimeResolve === 'function') appDateTimeResolve(false); }
    },
    /* 社区页（19 模块 openCommunity 登记）：返回键关社区；层栈非空时
       08 模块的横滑切 Tab/详情手势自动让行，不再拖底层轨道关社区 */
    community: {
      isOpen: function () { var el = document.getElementById('communityHost'); return !!(el && el.classList.contains('open')); },
      close: function () { if (typeof closeCommunity === 'function') closeCommunity(); }
    },
    /* 社区页内子浮层/抽屉（公告详情、分享站点、上传未适配、分享活动、接口设置）：
       压在 community 之上，按返回先关子层、留在分享页，不再直接踢回总览页 */
    communityAnnDetail: {
      isOpen: function () {
        if (typeof communityState !== 'undefined' && communityState && communityState.annDetail) return true;
        var el = document.getElementById('cmAnnSheet');
        return !!(el && el.classList.contains('open'));
      },
      close: function () { if (typeof communityCloseAnnDetail === 'function') communityCloseAnnDetail(); }
    },
    communityShare: {
      isOpen: function () { return !!(typeof communityState !== 'undefined' && communityState && communityState.shareOpen); },
      close: function () { if (typeof communityToggleSharePanel === 'function' && communityState && communityState.shareOpen) communityToggleSharePanel(); }
    },
    communityCustomSt: {
      isOpen: function () { return !!(typeof communityState !== 'undefined' && communityState && communityState.customStOpen); },
      close: function () { if (typeof communityToggleCustomStationPanel === 'function' && communityState && communityState.customStOpen) communityToggleCustomStationPanel(); }
    },
    communityAct: {
      isOpen: function () { return !!(typeof communityState !== 'undefined' && communityState && communityState.actOpen); },
      close: function () { if (typeof communityToggleActPanel === 'function' && communityState && communityState.actOpen) communityToggleActPanel(); }
    },
    communityApiCfg: {
      isOpen: function () { return !!(typeof communityState !== 'undefined' && communityState && communityState.apiCfgOpen); },
      close: function () { if (typeof communityToggleApiCfg === 'function' && communityState && communityState.apiCfgOpen) communityToggleApiCfg(); }
    },
    communityMineMenu: {
      isOpen: function () {
        var el = document.getElementById('cmMineMenuSheet');
        return !!(el && el.classList.contains('open'));
      },
      close: function () { if (typeof communityMineCloseMenu === 'function') communityMineCloseMenu(true); }
    },
    communityMineEdit: {
      isOpen: function () { return !!(typeof communityState !== 'undefined' && communityState && communityState.mineEdit); },
      close: function () { if (typeof communityMineCloseEdit === 'function') communityMineCloseEdit(); }
    }
  };
  var layerStack = [];
  /* DevTools深测修复：通用弹窗焦点——layerPush 时记录来源焦点并把焦点
     移入弹层容器（tabindex=-1，不自动聚焦输入框免弹键盘），layerPop 时
     焦点仍在弹层内/已丢失才返回来源（来源已删/被 inert 则降级当前页导航钮）。
     manage/community 是整页层不抢焦点。Esc 走 handleNativeBack 同一关闭路径，
     appConfirm/appSelect/appDateTime 自带 Esc 处理，跳过防双关。 */
  var _jzLayerReturnFocus = {};
  var _JZ_ESC_OWNED = { appConfirm: 1, appSelect: 1, appDateTime: 1 };
  var _JZ_NO_FOCUS_LAYER = { manage: 1, community: 1 };
  function jzLayerEl(name) {
    var special = { models: 'modelOverlay', gwQuickChat: 'gwQuickChatOverlay', gwLogDetail: 'gwLogDetailModal', community: 'communityHost' };
    return document.getElementById(special[name] || (name + 'Sheet')) ||
      document.getElementById(name + 'Overlay') || null;
  }
  function jzLayerFocusIn(name) {
    if (_JZ_NO_FOCUS_LAYER[name]) return;
    var ae = document.activeElement;
    var el0 = jzLayerEl(name);
    if (ae && ae !== document.body && !(el0 && el0.contains(ae))) _jzLayerReturnFocus[name] = ae;
    setTimeout(function () {
      if (layerStack.indexOf(name) < 0) return;
      var el = jzLayerEl(name);
      if (!el || !el.classList.contains('open')) return;
      var cur = document.activeElement;
      if (cur && cur !== document.body && el.contains(cur)) return; /* 已有正规聚焦（如 prompt 输入框）不抢 */
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      try { el.focus({ preventScroll: true }); } catch (eF) { try { el.focus(); } catch (eF2) { typeof diagSwallow === 'function' && diagSwallow('a11y-focus', eF2); } }
    }, 30);
  }
  function jzLayerFocusReturn(name) {
    if (_JZ_NO_FOCUS_LAYER[name]) return;
    var el = jzLayerEl(name);
    var cur = document.activeElement;
    var needReturn = !cur || cur === document.body || (el && el.contains(cur));
    var back = _jzLayerReturnFocus[name];
    delete _jzLayerReturnFocus[name];
    if (!needReturn) return;
    var target = null;
    if (back && document.contains(back) && !(el && el.contains(back)) && !back.closest('[inert]')) target = back;
    if (!target) {
      var navId = (typeof activeTab !== 'undefined' && activeTab === 'tools') ? 'navTools'
        : ((typeof activeTab !== 'undefined' && activeTab === 'gateway') ? 'navGateway' : 'navStations');
      target = document.getElementById(navId);
    }
    if (target) { try { target.focus({ preventScroll: true }); } catch (eF) { try { target.focus(); } catch (eF2) { typeof diagSwallow === 'function' && diagSwallow('a11y-focus', eF2); } } }
    else if (cur && cur !== document.body) { try { cur.blur(); } catch (eB) { typeof diagSwallow === 'function' && diagSwallow('a11y-blur', eB); } }
  }
  var _lastNativeBackIntercept = null;
  function hasAnyNativeBackTarget() {
    if (typeof isAppLockedNow === 'function' && isAppLockedNow()) return false;
    for (var i = layerStack.length - 1; i >= 0; i--) {
      var def = LAYER_DEFS[layerStack[i]];
      if (def && def.isOpen()) return true;
    }
    var cmH = document.getElementById('communityHost');
    if (cmH && cmH.classList.contains('open')) return true;
    if (typeof current !== 'undefined' && current !== 0) return true;
    if (typeof activeTab !== 'undefined' && activeTab !== 'stations') return true;
    return false;
  }
  function syncNativeBackIntercept(force) {
    var want = hasAnyNativeBackTarget();
    if (!force && want === _lastNativeBackIntercept) return;
    _lastNativeBackIntercept = want;
    if (window.MuseBridge && typeof MuseBridge.setBackInterceptActive === 'function') {
      try { MuseBridge.setBackInterceptActive(want); } catch (eSyncB) { typeof diagSwallow === 'function' && diagSwallow('07:syncBack', eSyncB); }
    }
  }
  function layerPush(name) {
    var wasInStack = layerStack.indexOf(name) >= 0;
    layerPop(name, true);
    layerStack.push(name);
    if (!wasInStack) jzLayerFocusIn(name);
    syncNativeBackIntercept();
    setTimeout(function () { syncNativeBackIntercept(); }, 0);
  }
  function layerPop(name, silent) {
    var i = layerStack.lastIndexOf(name);
    if (i >= 0) {
      layerStack.splice(i, 1);
      if (!silent) jzLayerFocusReturn(name);
    }
    if (!silent) {
      syncNativeBackIntercept();
      setTimeout(function () { syncNativeBackIntercept(); }, 0);
    }
  }
  document.addEventListener('keydown', function (e) {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      var top = layerStack[layerStack.length - 1];
      if (top && _JZ_ESC_OWNED[top]) return; /* 自带 Esc 处理，避免双关下一层 */
      if (layerStack.length || (typeof current !== 'undefined' && current !== 0) ||
          (typeof activeTab !== 'undefined' && activeTab !== 'stations')) {
        e.preventDefault();
        handleNativeBack();
      }
      return;
    }
    if (e.key !== 'Tab' || !layerStack.length) return;
    var topName = layerStack[layerStack.length - 1];
    if (_JZ_NO_FOCUS_LAYER[topName]) return;
    var sheet = jzLayerEl(topName);
    if (!sheet || !sheet.classList.contains('open')) return;
    var focusables = Array.prototype.filter.call(
      sheet.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
      function (el) {
        return !el.disabled && el.getClientRects().length &&
          getComputedStyle(el).visibility !== 'hidden';
      });
    if (!focusables.length) { e.preventDefault(); return; }
    var first = focusables[0], last = focusables[focusables.length - 1];
    var curEl = document.activeElement;
    if (!sheet.contains(curEl) || curEl === sheet) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus({ preventScroll: true });
    } else if (e.shiftKey && curEl === first) {
      e.preventDefault(); last.focus({ preventScroll: true });
    } else if (!e.shiftKey && curEl === last) {
      e.preventDefault(); first.focus({ preventScroll: true });
    }
  });
function handleNativeBack() {
  if (isAppLockedNow()) { syncNativeBackIntercept(true); return false; }
  var consumed = false;
  while (layerStack.length) {
    var topName = layerStack[layerStack.length - 1];
    var def = LAYER_DEFS[topName];
    if (def && def.isOpen()) { def.close(); consumed = true; break; }
    layerStack.pop();
  }
  if (!consumed) {
    var cmHost = document.getElementById('communityHost');
    if (cmHost && cmHost.classList.contains('open')) {
      var subOrder = ['communityMineMenu', 'communityMineEdit', 'communityAnnDetail', 'communityApiCfg', 'communityShare', 'communityCustomSt', 'communityAct'];
      for (var si = 0; si < subOrder.length; si++) {
        var sdef = LAYER_DEFS[subOrder[si]];
        if (sdef && sdef.isOpen()) { sdef.close(); consumed = true; break; }
      }
      if (!consumed) {
        if (typeof closeCommunity === 'function') closeCommunity();
        consumed = true;
      }
    } else if (current !== 0) {
      goHome();
      consumed = true;
    } else if (activeTab !== 'stations') {
      /* v3.0：不在站点 Tab → 先回站点 Tab，消费本次返回（交接文档 §2
         返回键优先级：抽屉/确认弹窗 → 详情页 → 整理模式 → 非首 Tab
         → 系统退出；整理模式在层栈里、优先级高于 Tab 切换） */
      switchTab('stations');
      consumed = true;
    }
  }
  syncNativeBackIntercept(true);
  setTimeout(function () { syncNativeBackIntercept(); }, 20);
  return consumed;
}
  window.handleNativeBack = handleNativeBack;
  window.__layerStack = layerStack; /* 测试钩子 */

  /* ---------- v3.0：详情页「···」更多菜单（底部抽屉） ----------
     危险/低频操作从详情页收进菜单：改名 / 编辑配置 / 退出登录 /
     删除站点。每一项都是「关菜单 → 走既有正规函数」，不新造任何
     业务路径；删除仍走 askDelete 的居中强确认。层栈名 'menu'。 */
  var menuStationId = null;
  function openDetailMenu(id) {
    var st = byId(id);
    if (!st) return;
    menuStationId = id;
    var c = getCred(st);
    var starBtn = document.getElementById('menuStarBtn');
    if (starBtn) starBtn.textContent = st.starred ? '★ 取消收藏站点' : '☆ 收藏站点';
    document.getElementById('menuLogoutBtn').style.display =
      (st.webLogin && hasAnyAuth(st, c)) ? '' : 'none';
    openSheet2('menu');
  }
  function closeDetailMenu() { closeSheet2('menu'); }

  /* ================= v3.7.0 站点多账号管理与切换逻辑 ================= */
  var acctSheetStationId = null;
  var acctRenamingId = null;
  function menuToggleStar() { var id = menuStationId; closeDetailMenu(); if (typeof toggleStationStar === 'function') toggleStationStar(id); }
  function menuAccounts() { var id = menuStationId; closeDetailMenu(); openAcctSheet(id); }
  function menuCkCfg() { var id = menuStationId; closeDetailMenu(); if (typeof openCkCfg === 'function') openCkCfg(id); }
  function menuPwEdit() { var id = menuStationId; closeDetailMenu(); openPwEdit(id); }

  function switchStationAccount(id, acctId, opts) {
    var st = byId(id);
    if (!st) return;
    var accts = ensureAccounts(st);
    var target = null, oldIdx = 0, newIdx = 0;
    for (var i = 0; i < accts.length; i++) {
      if (accts[i].id === st.activeAcctId) oldIdx = i;
      if (accts[i].id === acctId) { target = accts[i]; newIdx = i; }
    }
    if (!target) return;
    if (st.activeAcctId === acctId) return;
    syncActiveToAccount(st);
    var oldCredSw = getCred(st) || {};
    var prevAcctSnapshotSt = Object.assign({}, st);
    var mySwGen = (Number(st._acctSwGen) || 0) + 1;
    st._acctSwGen = mySwGen;
    st.activeAcctId = acctId;
    hydrateAccountToStation(st, target);
    doHaptic('tick');
    /* 同步保存旧账号快照并切 Cookie 槽后才更新 UI/返回，杜绝 activeAcct 已切、live Cookie 仍旧号的串号窗口；仅 LS 同步异步 */
    try {
      if (hasAnyAuth(prevAcctSnapshotSt, oldCredSw)) {
        saveNativeAcctSession(prevAcctSnapshotSt);
        saveNativeAcctLsSnapshot(prevAcctSnapshotSt, oldCredSw);
      }
    } catch (eSv) { typeof diagSwallow === 'function' && diagSwallow('07:610', eSv); }
    var swCookieOk = true;
    try { swCookieOk = switchNativeAcctSession(st) !== false; } catch (eSw) { swCookieOk = false; typeof diagSwallow === 'function' && diagSwallow('07:611', eSw); }
    if (!(opts && opts.silentUi)) {
      if (!syncDetailInPlace(id)) renderAll(id);
    }
    var swPromise = withOriginWebLock(siteOrigin(st), async function () {
      if (st._acctSwGen !== mySwGen) return;
      if (!swCookieOk) {
        try { swCookieOk = switchNativeAcctSession(st) !== false; } catch (eSwRetry) { swCookieOk = false; typeof diagSwallow === 'function' && diagSwallow('07:611r', eSwRetry); }
        if (!swCookieOk) {
          if (typeof tipMsg === 'function') tipMsg('当前站点会话正忙，账号 Cookie 切换未完成，请稍后重试', 3200, 'warn');
          return;
        }
      }
      try { await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true }); } catch (eLs) { typeof diagSwallow === 'function' && diagSwallow('07:612', eLs); }
    });
    setTimeout(function () {
      saveStations();
      syncOverviewInPlace(true);
      syncToolsBodyInPlace();
    }, 40);
    if (manageMode) renderManageHost();
    if (acctSheetStationId === id && document.getElementById('acctSheet').classList.contains('open')) {
      renderAcctSheetList();
    }
    return swPromise;
  }

  function renderAcctSheetList() {
    var st = acctSheetStationId ? byId(acctSheetStationId) : null;
    var box = document.getElementById('acctList');
    if (!st || !box) return;
    syncActiveToAccount(st);
    var accts = ensureAccounts(st);
    document.getElementById('acctTitle').textContent = st.name + ' · 账号 (' + accts.length + ')';
    box.innerHTML = accts.map(function (a) {
      var isAct = a.id === st.activeAcctId;
      var balV = (a.live && a.live.balance != null) ? a.live.balance
        : ((a.live && a.live.keyQuota && a.live.keyQuota.remaining != null) ? a.live.keyQuota.remaining
          : (a.seed && a.seed.balance != null ? a.seed.balance : null));
      var balTxt = balV == null ? '—' : fmtMoney(st, balV);
      var acs = connSummaryFor(st, a);
      var stPill = '';
      var aUsageOff = isAcctUsageDisabled(st, a);
      if (aUsageOff) stPill = '<span class="mini-pill warn">已停用</span>';
      else if (acs && acs.ok) {
        var _aOkTxt = (acs.totalKeys > 1 && acs.okCount != null && acs.okCount < acs.totalKeys)
          ? (acs.text || (acs.okCount + '/' + acs.totalKeys + (acs.countUnit === 'model' ? '模型' : 'key')))
          : '正常';
        stPill = '<span class="mini-pill ok">' + esc(_aOkTxt) + '</span>';
      }
      else if (acs && acs.skipped) stPill = '<span class="mini-pill info">自测</span>';
      else if (acs && !acs.ok && !acs.noKey && !acs.staleModel) stPill = '<span class="mini-pill err">不通</span>';
      else if (a.state === 'needlogin') stPill = '<span class="mini-pill warn">待登录</span>';
      var ckTxt = isCheckinDisabled(st, a) ? '已关签到' : (acctCheckinToday(st, a) ? '今日已签' : ((a.checkin === 'todo' || a.checkin === 'done') ? '待签到' : '待接入'));
      var aCred = getCredFor(st, a) || {};
      var kCnt = keysOf(aCred).length;
      var idTag = formatAcctIdentityTag(aCred);
      var metaLine = (idTag ? (idTag + ' · ') : '') + balTxt + ' · ' + ckTxt + (kCnt ? (' · ' + kCnt + '个key') : '');
      var renForm = (acctRenamingId === a.id)
        ? '<div class="acct-rename-row" onclick="event.stopPropagation()">' +
            '<input id="acctRenInput" class="f-input" type="text" maxlength="20" value="' + esc(a.label || '') + '">' +
            '<button type="button" class="mini-act on" onclick="confirmAcctRename(\'' + escJs(a.id) + '\')">定</button>' +
          '</div>'
        : '';
      return '<div class="acct-item' + (isAct ? ' active' : '') + '" onclick="onAcctRowTap(\'' + escJs(a.id) + '\')">' +
        '<span class="acct-radio"></span>' +
        '<div class="acct-info">' +
          '<div class="acct-name-row"><span class="acct-name">' + esc(a.label || '主号') + '</span>' + stPill + '</div>' +
          '<div class="acct-meta">' + esc(metaLine) + '</div>' + renForm +
        '</div>' +
        '<div class="acct-ops" onclick="event.stopPropagation()">' +
          '<button type="button" class="mini-act' + (aUsageOff ? ' on' : '') + '" onclick="toggleAcctUsageDisabled(\'' + escJs(st.id) + '\',\'' + escJs(a.id) + '\')">' + (aUsageOff ? '启用' : '停用') + '</button>' +
          '<button type="button" class="mini-act" onclick="startAcctRename(\'' + escJs(a.id) + '\')">改名</button>' +
          (accts.length > 1 ? '<button type="button" class="kkey-del" onclick="deleteAccount(\'' + escJs(a.id) + '\')">删</button>' : '') +
        '</div>' +
      '</div>';
    }).join('');
  }

  function openAcctSheet(id) {
    var st = byId(id);
    if (!st) return;
    acctSheetStationId = id;
    acctRenamingId = null;
    var accts = ensureAccounts(st);
    document.getElementById('acctNewLabel').value = '';
    document.getElementById('acctNewLabel').placeholder = '账号备注，默认：小号 ' + accts.length;
    document.getElementById('acctNewToken').value = '';
    document.getElementById('acctNewUid').value = '';
    document.getElementById('acctNewTokenWrap').style.display = (st.type === 'newapi') ? '' : 'none';
    document.getElementById('acctAddLoginBtn').style.display = st.webLogin ? '' : 'none';
    var coRow = document.getElementById('acctClearOAuthRow');
    var coCb = document.getElementById('acctClearOAuth');
    if (coRow) coRow.style.display = st.webLogin ? '' : 'none';
    if (coCb) coCb.checked = false;
    var acctAdv = document.getElementById('acctAdvDetails');
    if (acctAdv) {
      acctAdv.open = false;
      acctAdv.style.display = (st.type === 'newapi' || st.webLogin) ? '' : 'none';
    }
    renderAcctSheetList();
    openSheet2('acct');
  }
  function closeAcctSheet() {
    acctRenamingId = null;
    closeSheet2('acct');
  }
  function onAcctRowTap(aid) {
    if (!acctSheetStationId) return;
    switchStationAccount(acctSheetStationId, aid);
    closeAcctSheet();
    var st = byId(acctSheetStationId);
    if (st) tipMsg('已切换到：' + (activeAcctOf(st).label || '主号'));
  }
  function startAcctRename(aid) {
    acctRenamingId = (acctRenamingId === aid) ? null : aid;
    renderAcctSheetList();
    var inp = document.getElementById('acctRenInput');
    if (inp) { inp.focus(); inp.select(); }
  }
  function confirmAcctRename(aid) {
    var st = acctSheetStationId ? byId(acctSheetStationId) : null;
    if (!st) return;
    var inp = document.getElementById('acctRenInput');
    var v = inp ? inp.value.trim() : '';
    if (!v) { tipMsg('备注不能为空'); return; }
    var a = acctById(st, aid);
    if (a) a.label = v;
    acctRenamingId = null;
    saveStations();
    renderAcctSheetList();
    if (!syncDetailInPlace(st.id)) renderAll(st.id);
    syncOverviewInPlace(true);
    tipMsg('已更新账号名称');
  }
  function createAccountOnStation(st, label, tk, uid) {
    syncActiveToAccount(st);
    var curC0 = getCred(st) || {};
    if (hasAnyAuth(st, curC0)) {
      saveNativeAcctSession(st);
      saveNativeAcctLsSnapshot(st, curC0);
    }
    var accts = ensureAccounts(st);
    var aid = genUniqueId('a');
    var lbl = (label || '').trim() || ('小号 ' + accts.length);
    var newA = {
      id: aid, label: lbl, addedAt: Date.now(),
      live: null, state: 'idle', models: null,
      checkin: isCheckinDisabled(st) ? 'none' : ((st.checkin === 'todo' || st.checkin === 'done') ? 'todo' : 'pending'),
      checkinDay: null, ckWitnessDay: null, note: null, seed: null,
      hasCred: false, hasPw: false
    };
    accts.push(newA);
    st.activeAcctId = aid;
    hydrateAccountToStation(st, newA);
    if (tk && uid) {
      var c = { token: tk, userId: uid };
      setCred(st, c);
      st.hasCred = true;
      newA.hasCred = true;
    } else if (st.webLogin) {
      var _newAid=aid; withOriginWebLock(siteOrigin(st), async function () {
        if (st.activeAcctId!==_newAid) return;
        prepareBlankNativeAcctSession(st);
        if (st.activeAcctId!==_newAid) return;
        await clearWebStorage(st, { shared: true });
      }).catch(function (eSw) { typeof diagSwallow === 'function' && diagSwallow('07:770', eSw); });
    }
    saveStations();
    return newA;
  }
  function addAccountFromSheet(goLogin) {
    var st = acctSheetStationId ? byId(acctSheetStationId) : null;
    if (!st) return;
    var lbl = document.getElementById('acctNewLabel').value.trim();
    var tk = document.getElementById('acctNewToken').value.trim();
    var uid = document.getElementById('acctNewUid').value.trim();
    if (st.type === 'newapi' && (!!tk !== !!uid)) {
      tipMsg('访问令牌与用户 ID 需一并填写，或都留空');
      return;
    }
    var coCb2 = document.getElementById('acctClearOAuth');
    var clearOAuth = !!(coCb2 && coCb2.checked);
    var a = createAccountOnStation(st, lbl, tk, uid);
    if (clearOAuth && !(goLogin && st.webLogin)) {
      a._pendingClearOAuth = true;
      saveStations();
    }
    closeAcctSheet();
    syncStationBgUi(st.id);
    if (tk && uid) {
      tipMsg('已添加账号「' + a.label + '」· 正在读取');
      refreshOne(st.id);
    } else if (goLogin && st.webLogin) {
      doLogin(st.id, { clean: true, clearOAuth: clearOAuth });
    } else {
      tipMsg('已添加账号「' + a.label + '」· 点登录将自动清除旧登录态');
    }
  }
  var detailMoreOpen = {};
  var detailUsageOpen = {};
  var detailFoldOpen = {};
  var DETAIL_FOLD_CARD_IDS = {
    usage: 'detailUsageCard',
    status: 'detailStatusCard',
    access: 'detailAccessCard',
    more: 'detailMore'
  };
  function isDetailFoldOpen(id, key) {
    if (!id || !key) return false;
    return detailFoldOpen[id] === key;
  }
  function _applyDetailFoldCard(card, open, key) {
    if (!card) return;
    var stag = key === 'usage' ? '.kv, .prop, .tok-box' : (key === 'access' ? '.sess-row, .key-copy-btn' : '.sess-row');
    if (window.MirrorSpringFold && typeof MirrorSpringFold.toggleCard === 'function') {
      MirrorSpringFold.toggleCard(card, !!open, {
        openClass: 'open', drawerSel: ':scope > .msf-drawer', innerSel: ':scope > .msf-drawer-inner',
        chevSel: ':scope > .detail-more-head .det-fold-chev svg', headSel: ':scope > .detail-more-head', staggerSel: stag
      });
    } else {
      card.classList.toggle('open', !!open);
      var hd = card.querySelector(':scope > .detail-more-head');
      if (hd) hd.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
  }
  function toggleDetailFold(id, key, forceOpen) {
    if (!id || !DETAIL_FOLD_CARD_IDS[key]) return;
    var curKey = detailFoldOpen[id] || '';
    var willOpen = (typeof forceOpen === 'boolean') ? forceOpen : (curKey !== key);
    if (willOpen && curKey && curKey !== key) {
      _applyDetailFoldCard(document.getElementById(DETAIL_FOLD_CARD_IDS[curKey]), false, curKey);
    }
    detailFoldOpen[id] = willOpen ? key : '';
    detailUsageOpen[id] = (detailFoldOpen[id] === 'usage');
    detailMoreOpen[id] = (detailFoldOpen[id] === 'more');
    var targetCard = document.getElementById(DETAIL_FOLD_CARD_IDS[key]);
    if (willOpen && targetCard && targetCard.getAttribute('data-lazy') === '1') {
      targetCard.removeAttribute('data-lazy');
      if (typeof syncDetailInPlace === 'function') syncDetailInPlace(id);
      targetCard = document.getElementById(DETAIL_FOLD_CARD_IDS[key]);
    }
    _applyDetailFoldCard(targetCard, willOpen, key);
    doHaptic('tick');
  }
  function openDetailRemarkQuick(id, presetTag) {
    if (!id) return;
    var needOpen = !isDetailFoldOpen(id, 'more');
    if (needOpen) {
      toggleDetailFold(id, 'more', true);
    }
    var card = document.getElementById('detailRemarkCard');
    var inp = document.getElementById('detRemarkInp');
    if (card) {
      try { card.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('07:853', e); }
    }
    if (presetTag && typeof appendStationRemarkTag === 'function') appendStationRemarkTag(id, presetTag);
    else if (inp) inp.focus();
  }
  var deleteAcctConfirmId = '';
  var deleteAcctConfirmAt = 0;
  function deleteAccount(aid) {
    var st = acctSheetStationId ? byId(acctSheetStationId) : null;
    if (!st) return;
    var accts = ensureAccounts(st);
    if (accts.length <= 1) { tipMsg('至少保留一个账号'); return; }
    var target = acctById(st, aid);
    if (!target) return;
    var now = Date.now();
    if (deleteAcctConfirmId !== (st.id + ':' + aid) || now - deleteAcctConfirmAt > 4000) {
      deleteAcctConfirmId = st.id + ':' + aid;
      deleteAcctConfirmAt = now;
      tipMsg('再点一次「删」确认删除账号「' + (target.label || '该账号') + '」', 3500);
      return;
    }
    deleteAcctConfirmId = '';
    deleteAcctConfirmAt = 0;
    if (typeof bumpAcctSlotGen === 'function') bumpAcctSlotGen(st, target);
    if (typeof clearAcctLoginFaults === 'function') clearAcctLoginFaults(st, target);
    if (typeof clearAcctCheckinDays === 'function') clearAcctCheckinDays(st, target);
    var delAk = acctKeyOf(st, target);
    delete connSingles[delAk]; delete detailConnProgs[delAk]; delete refreshOnes[delAk]; delete ckSingles[delAk];
    delete autoKeyTried[delAk]; delete lastAutoKeyFail[delAk]; delete probeHitsByStation[delAk]; delete mergeUserByStation[delAk];
    if (ckBatch && ckBatch.per && !ckBatch.running) delete ckBatch.per[delAk];
    /* 仅删除单个子账号：不得清除同站其余账号共享的敏感头、熔断器或站级批量记录 */
    if (typeof ckIntent !== 'undefined' && ckIntent) delete ckIntent[delAk];
    if (typeof loginCheckingMap !== 'undefined' && loginCheckingMap) delete loginCheckingMap[delAk];
    if (keyEditingId === st.id && st.activeAcctId === aid) keyEditingId = null;
    if (modelsId === st.id && st.activeAcctId === aid) modelsId = null;
    if (pwEditingId === st.id && pwEditingAcctId === aid) pwEditingId = null;
    if (typeof syncGatewayRoutesNow === 'function') syncGatewayRoutesNow();
    if (typeof syncGwUiAll === 'function') syncGwUiAll();
    if (typeof syncNativeMetaToAndroid === 'function') syncNativeMetaToAndroid(true);
    if (connBatch && !connBatch.running && Array.isArray(connBatch.entries)) {
      connBatch.entries = connBatch.entries.filter(function (e) { return !(e && e.st && e.st.id === st.id && e.acct && e.acct.id === aid); });
    }
    writeCredTombstone(st, target);
    Store.del(credKeyOf(st, target));
    if (hasVault()) { try { MuseBridge.vaultDel(vaultKeyOf(st, target)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('07:905', e); } }
    clearNativeAcctSessionAllOrigins(st, delAk);
    if (window.MuseBridge && typeof MuseBridge.deleteAccountProfile === 'function') {
      try { MuseBridge.deleteAccountProfile(delAk); } catch (eDelProf1) { typeof diagSwallow === 'function' && diagSwallow('07:delProf1', eDelProf1); }
    }
    if (window.MuseBridge && typeof MuseBridge.acctLsClear === 'function') {
      try { MuseBridge.acctLsClear(siteOrigin(st), delAk); } catch (eL1) { typeof diagSwallow === 'function' && diagSwallow('07:908', eL1); }
    }
    st.accounts = accts.filter(function (a) { return a.id !== aid; });
    if (st.activeAcctId === aid) {
      st.activeAcctId = st.accounts[0].id;
      hydrateAccountToStation(st, st.accounts[0]);
      withOriginWebLock(siteOrigin(st), async function () {
        switchNativeAcctSession(st);
        await syncAcctWebStorage(st, getCred(st) || {}, { skipLock: true, forceSync: true });
      });
    }
    saveStations('now');
    if (typeof syncGatewayRoutesNow === 'function') syncGatewayRoutesNow();
    if (typeof syncNativeMetaToAndroid === 'function') syncNativeMetaToAndroid(true);
    renderAcctSheetList();
    if (!syncDetailInPlace(st.id)) renderAll(st.id);
    syncOverviewInPlace(true);
    syncToolsBodyInPlace();
    tipMsg('已删除账号「' + (target.label || '') + '」');
  }
  function addDupAsAccount() {
    var id = dupTargetId;
    var st = id ? byId(id) : null;
    var lbl = document.getElementById('fName').value.trim();
    var tk = document.getElementById('fToken').value.trim();
    var uid = document.getElementById('fUserId').value.trim();
    closeDupPop();
    closeEdit();
    if (!st) return;
    if (lbl === st.name) lbl = '';
    var dupCo = document.getElementById('dupClearOAuth');
    var clearOAuthD = !!(dupCo && dupCo.checked);
    var a = createAccountOnStation(st, lbl, (tk && uid) ? tk : '', (tk && uid) ? uid : '');
    if (clearOAuthD) { a._pendingClearOAuth = true; saveStations(); }
    if (manageMode) toggleManage();
    var idx = stationIndexById(st.id);
    renderAll(st.id);
    if (idx >= 0 && current !== idx + 1) goPage(idx + 1);
    if (tk && uid) {
      tipMsg('已将「' + a.label + '」添加到 ' + st.name);
      refreshOne(st.id);
    } else if (st.webLogin) {
      doLogin(st.id, { clean: true, clearOAuth: clearOAuthD });
    } else {
      tipMsg('已将「' + a.label + '」添加到 ' + st.name);
    }
  }

  function menuRename() { var id = menuStationId; closeDetailMenu(); openRename(id); }
  function menuEdit() { var id = menuStationId; closeDetailMenu(); openEdit(id); }
  function menuLogout() { var id = menuStationId; closeDetailMenu(); doLogout(id); }
  function menuDelete() { var id = menuStationId; closeDetailMenu(); askDelete(id); }

  /* ---------- v3.2 / v4.0.27：rAF 节流 + passive 滚动联动（零主线程阻塞，仅状态翻转时触碰 DOM） ---------- */
  (function bindScrollChromeSync() {
    var pendingTarget = null;
    var scrRaf = null;
    var stFlags = { tb: null, ov: null, dt: null, dtBal: null };
    function flushScrollChrome() {
      scrRaf = null;
      var t = pendingTarget;
      pendingTarget = null;
      if (!t || !t.classList) return;
      if (t.id === 'toolsBody') {
        var tbOn = t.scrollTop > 38;
        if (tbOn !== stFlags.tb) {
          stFlags.tb = tbOn;
          var tb = document.getElementById('toolsTopbar');
          if (tb) tb.classList.toggle('scrolled', tbOn);
        }
        return;
      }
      if (!t.classList.contains('wrap')) return;
      if (t.id === 'overviewWrap') {
        var ovOn = t.scrollTop > 44;
        if (ovOn !== stFlags.ov) {
          stFlags.ov = ovOn;
          var ob = document.getElementById('ovTopbar');
          if (ob) ob.classList.toggle('scrolled', ovOn);
        }
        return;
      }
      if (t.id === 'detailWrap') {
        var dtOn = t.scrollTop > 8;
        var balOn = t.scrollTop > 90;
        if (dtOn !== stFlags.dt || balOn !== stFlags.dtBal) {
          stFlags.dt = dtOn;
          stFlags.dtBal = balOn;
          var db = document.getElementById('detailTopbar');
          if (db) {
            db.classList.toggle('scrolled', dtOn);
            db.classList.toggle('show-bal', balOn);
          }
        }
      }
    }
    document.addEventListener('scroll', function (e) {
      var t = e.target;
      if (!t || !t.id) return;
      if (t.id !== 'overviewWrap' && t.id !== 'toolsBody' && t.id !== 'detailWrap') return;
      pendingTarget = t;
      if (!scrRaf) scrRaf = requestAnimationFrame(flushScrollChrome);
    }, { capture: true, passive: true });
  })();

  /* ---------- 添加 / 编辑站点表单 ---------- */
  var editingId = null;
  var formType = 'newapi';
  function pickType(t) {
    formType = t;
    /* 新建时按所选方式给默认网页登录开关；编辑既有站时绝不强制关掉已有网页登录，支持访问令牌/密钥与登录态无损叠加 */
    var cbT = document.getElementById('fWebLogin');
    if (cbT) {
      if (editingId) {
        if (t === 'webview') cbT.checked = true;
      } else {
        cbT.checked = (t === 'webview');
      }
    }
    syncTypeUI();
  }
  function syncTypeUI() {
    Array.prototype.forEach.call(document.querySelectorAll('#fTypeRow .chip'), function (c) {
      c.classList.toggle('on', c.getAttribute('data-t') === formType);
    });
    document.getElementById('fNewApi').style.display = formType === 'newapi' ? '' : 'none';
    var akBox = document.getElementById('fApiKeyBox');
    if (akBox) akBox.style.display = formType === 'apikey' ? '' : 'none';
    var th = document.getElementById('fTypeHint');
    if (th) {
      if (editingId) {
        th.textContent = formType === 'apikey' ? '补充 API 密钥可与已有网页登录叠加共存，保存不会清空原登录态'
          : (formType === 'newapi' ? '补充系统访问令牌可与网页登录叠加保活，保存不会清空原登录态'
          : '保持网页登录态；也可在详情页「登录保活与重登」叠加系统访问令牌与多路自动重登');
      } else {
        th.textContent = formType === 'apikey' ? '填接口地址与 API 密钥即可调用模型，不用登录'
          : (formType === 'newapi' ? '填接口地址与访问令牌即可调用模型，不用登录'
          : '保存后在详情页点「登录」，登录后自动读数与获取密钥');
      }
    }
    /* v2.4.0 去重：接口地址字段只在新建模式出现（新站还没有详情页可去，
       先在这里落一个地址）；编辑模式整项隐藏——改地址走详情页
       「密钥与地址」唯一入口，不在两处都能改 */
    document.getElementById('fBaseRow').style.display =
      (!editingId && formType !== 'webview') ? '' : 'none';
    document.getElementById('fWebview').style.display = formType === 'webview' ? '' : 'none';
    var webRow = document.getElementById('fWebRow');
    if (webRow) webRow.style.display = formType === 'webview' ? 'none' : '';
    if (formType === 'webview') document.getElementById('fWebLogin').checked = true;
  }
  function syncWebForm(st) {
    var cb = document.getElementById('fWebLogin');
    if (cb) cb.checked = st ? !!st.webLogin : false;
  }
  function openSheet2(which) {
    if (typeof hideSwipeHint === 'function') hideSwipeHint();
    if (!refreshing && typeof resetPtrIndicator === 'function') resetPtrIndicator();
    document.getElementById(which + 'Backdrop').classList.add('open');
    var sh = document.getElementById(which + 'Sheet');
    if (sh) {
      sh.classList.add('open');
      staggerModalRows(sh, '.action-item, .acct-item, .bk-opt-row');
    }
    layerPush(which);
  }
  function closeSheet2(which) {
    document.getElementById(which + 'Backdrop').classList.remove('open');
    document.getElementById(which + 'Sheet').classList.remove('open');
    layerPop(which);
  }
  var credHintDefaults = null;
  function setCredHints(has) {
    var els = Array.prototype.slice.call(document.querySelectorAll('[data-cred-hint]'));
    if (!credHintDefaults) credHintDefaults = els.map(function (el) { return el.textContent; });
    els.forEach(function (el, i) {
      el.textContent = has ? '已保存凭据，留空表示不修改' : credHintDefaults[i];
    });
  }
  var formProxyMode = 'system';
  function pickProxyMode(m) {
    formProxyMode = (m === 'direct' || m === 'http' || m === 'socks') ? m : 'system';
    Array.prototype.forEach.call(document.querySelectorAll('#fProxyChips .chip'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-pm') === formProxyMode);
    });
    var inp = document.getElementById('fProxyAddr');
    if (inp) inp.style.display = (formProxyMode === 'http' || formProxyMode === 'socks') ? '' : 'none';
  }
  function syncEditAdvUi(st) {
    var det = document.getElementById('editAdvDetails');
    if (det) det.open = false;
    var badge = document.getElementById('editAdvBadge');
    if (!badge) return;
    if (!st) { badge.textContent = '代理 · 基址 · 签到页'; return; }
    var parts = [];
    if (st.proxy && st.proxy.mode && st.proxy.mode !== 'system') {
      parts.push('代理: ' + (st.proxy.mode === 'direct' ? '直连' : st.proxy.mode.toUpperCase()));
    }
    if (isCheckinDisabled(st)) parts.push('已关签到');
    if (st.ckPage) parts.push('自定义签到页');
    if (st.keyPage) parts.push('自定义密钥页');
    if (st.apiBase) parts.push('自定义基址');
    if (st.customHeaders && Object.keys(st.customHeaders).length) parts.push('请求头(' + Object.keys(st.customHeaders).length + ')');
    badge.textContent = parts.length ? parts.join(' · ') : '代理 · 基址 · 签到页 · 请求头';
  }
  var formPresetKind = '';
  function syncBillingFormUi() {
    var bmEl = document.getElementById('fBillingMode');
    var auEl = document.getElementById('fAssetUnit');
    var csRow = document.getElementById('fCustomSymRow');
    var seRow = document.getElementById('fSubExpireRow');
    var bm = bmEl ? bmEl.value : 'prepaid';
    var au = auEl ? auEl.value : 'AUTO';
    if (csRow) csRow.style.display = (au === 'CUSTOM') ? '' : 'none';
    if (seRow) seRow.style.display = (bm === 'subscription') ? '' : 'none';
  }
  function applySitePreset(pid) {
    if (!Array.isArray(SITE_PRESETS)) return;
    var pr = null;
    for (var i = 0; i < SITE_PRESETS.length; i++) { if (SITE_PRESETS[i].id === pid) { pr = SITE_PRESETS[i]; break; } }
    if (!pr) return;
    formPresetKind = pr.providerKind || '';
    formType = pr.type || 'apikey';
    syncTypeUI();
    var cbW = document.getElementById('fWebLogin');
    if (cbW) cbW.checked = !!pr.webLogin;
    var cbCk = document.getElementById('fCkDisabled');
    if (cbCk) cbCk.checked = !!pr.checkinDisabled;
    var bmEl = document.getElementById('fBillingMode');
    if (bmEl) bmEl.value = pr.billingMode || 'prepaid';
    var ctEl = document.getElementById('fCostTier');
    if (ctEl) ctEl.value = (pr.costTier === 0 || pr.costTier === 1 || pr.costTier === 2) ? String(pr.costTier) : 'auto';
    syncBillingFormUi();
    Array.prototype.forEach.call(document.querySelectorAll('#fPresetRow .ov-grp-preset'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-preset') === pid);
    });
    var ph = document.getElementById('fPresetHint');
    if (ph && pr.hint) ph.textContent = pr.hint;
    doHaptic('tick');
  }
  function pickEditGroupPreset(val) {
    var el = document.getElementById('fCustomGroup');
    if (el) el.value = val || '';
  }
  function openAdd() {
    editingId = null;
    formPresetKind = 'paid_relay';
    document.getElementById('editTitle').textContent = '添加站点';
    document.getElementById('fName').value = '';
    document.getElementById('fUrl').value = '';
    var rmAdd = document.getElementById('fRemark'); if (rmAdd) rmAdd.value = '';
    var cgAdd = document.getElementById('fCustomGroup'); if (cgAdd) cgAdd.value = '';
    var bmAdd = document.getElementById('fBillingMode'); if (bmAdd) bmAdd.value = 'prepaid';
    var auAdd = document.getElementById('fAssetUnit'); if (auAdd) auAdd.value = 'AUTO';
    var ctAdd = document.getElementById('fCostTier'); if (ctAdd) ctAdd.value = '2';
    var lbAdd = document.getElementById('fLowBalThresh'); if (lbAdd) lbAdd.value = '';
    var csAdd = document.getElementById('fCustomSym'); if (csAdd) csAdd.value = '';
    var seAdd = document.getElementById('fSubExpireAt'); if (seAdd) seAdd.value = '';
    var nkAdd = document.getElementById('fNoKeyReq'); if (nkAdd) nkAdd.checked = false;
    var apAdd = document.getElementById('fAllowPrivateHost'); if (apAdd) apAdd.checked = false;
    var ckDisAdd = document.getElementById('fCkDisabled'); if (ckDisAdd) ckDisAdd.checked = true;
    var cmAddB = document.getElementById('addCommunityBanner'); if (cmAddB) cmAddB.style.display = '';
    var pwAdd = document.getElementById('fPresetWrap'); if (pwAdd) pwAdd.style.display = '';
    Array.prototype.forEach.call(document.querySelectorAll('#fPresetRow .ov-grp-preset'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-preset') === 'paid_relay');
    });
    syncBillingFormUi();
    document.getElementById('fCkPage').value = '';
    var kpAdd = document.getElementById('fKeyPage'); if (kpAdd) kpAdd.value = '';
    document.getElementById('fBase').value = '';
    document.getElementById('fToken').value = '';
    document.getElementById('fUserId').value = '';
    var akAdd = document.getElementById('fApiKey'); if (akAdd) akAdd.value = '';
    var pa = document.getElementById('fProxyAddr');
    if (pa) pa.value = '';
    var chEl = document.getElementById('fCustomHeaders');
    if (chEl) chEl.value = '';
    pickProxyMode('system');
    formType = 'apikey';
    syncTypeUI();
    var cbW = document.getElementById('fWebLogin');
    if (cbW) cbW.checked = false;
    setCredHints(false);
    syncEditAdvUi(null);
    openSheet2('edit');
  }
  function openEdit(id) {
    var st = byId(id);
    if (!st) return;
    editingId = id;
    var _ae = ensureAccounts(st).length > 1 ? (' · ' + (activeAcctOf(st).label || '主号')) : '';
    document.getElementById('editTitle').textContent = '编辑站点' + _ae;
    document.getElementById('fName').value = st.name;
    document.getElementById('fUrl').value = st.webUrl || st.siteUrl;
    formPresetKind = st.providerKind || detectProviderKind(st) || '';
    var cmEdB = document.getElementById('addCommunityBanner'); if (cmEdB) cmEdB.style.display = 'none';
    var pwEd = document.getElementById('fPresetWrap'); if (pwEd) pwEd.style.display = 'none';
    var rmEd = document.getElementById('fRemark'); if (rmEd) rmEd.value = st.remark || '';
    var cgEd = document.getElementById('fCustomGroup'); if (cgEd) cgEd.value = st.customGroup || '';
    var bmEd = document.getElementById('fBillingMode'); if (bmEd) bmEd.value = billingModeOf(st);
    var auEd = document.getElementById('fAssetUnit');
    if (auEd) {
      var curUnit = st.dispType === 'POINTS' || st.dispType === 'TOKENS' || st.dispType === 'REQUESTS' || st.dispType === 'CUSTOM'
        ? st.dispType : (st.nativeCurrency || (st.dispType === 'CNY' || st.dispType === 'EUR' ? st.dispType : 'AUTO'));
      auEd.value = curUnit || 'AUTO';
    }
    var ctEd = document.getElementById('fCostTier');
    if (ctEd) ctEd.value = (st.costTier === 0 || st.costTier === 1 || st.costTier === 2) ? String(st.costTier) : 'auto';
    var lbEd = document.getElementById('fLowBalThresh');
    if (lbEd) lbEd.value = (st.lowBalThreshold != null && Number(st.lowBalThreshold) > 0) ? String(st.lowBalThreshold) : '';
    var kpPriceEd = document.getElementById('fKnownPrice');
    if (kpPriceEd) kpPriceEd.value = (st.knownPricePer1k != null && st.knownPricePer1k !== '' && isFinite(Number(st.knownPricePer1k))) ? String(st.knownPricePer1k) : '';
    var gwPriEd = document.getElementById('fGwPriorityWeight');
    if (gwPriEd) gwPriEd.value = (st.gwPriorityWeight != null && isFinite(Number(st.gwPriorityWeight))) ? String(st.gwPriorityWeight) : '';
    var csEd = document.getElementById('fCustomSym'); if (csEd) csEd.value = st.customSymbol || '';
    var seEd = document.getElementById('fSubExpireAt'); if (seEd) seEd.value = st.subExpireAt || '';
    var nkEd = document.getElementById('fNoKeyReq'); if (nkEd) nkEd.checked = !!st.noKeyRequired;
    var apEd = document.getElementById('fAllowPrivateHost'); if (apEd) apEd.checked = st.allowPrivateHost === true;
    syncBillingFormUi();
    var ckDisEd = document.getElementById('fCkDisabled'); if (ckDisEd) ckDisEd.checked = isCheckinDisabled(st);
    document.getElementById('fCkPage').value = st.ckPage
      ? (/^https?:\/\//i.test(st.ckPage) ? st.ckPage : siteOrigin(st) + st.ckPage) : '';
    var kpEd = document.getElementById('fKeyPage');
    if (kpEd) kpEd.value = st.keyPage
      ? (/^https?:\/\//i.test(st.keyPage) ? st.keyPage : siteOrigin(st) + st.keyPage) : '';
    var _editCred0 = getCred(st) || {};
    var _editUidHint = _editCred0.userId || _editCred0.webUserId || '';
    document.getElementById('fToken').value = '';
    var _fUidEl = document.getElementById('fUserId');
    _fUidEl.value = '';
    _fUidEl.placeholder = _editUidHint ? ('已识别 ID：' + _editUidHint + '（留空沿用）') : '';
    var akEd = document.getElementById('fApiKey'); if (akEd) akEd.value = '';
    var pObj = st.proxy || null;
    var pa = document.getElementById('fProxyAddr');
    if (pa) pa.value = (pObj && pObj.host && pObj.port) ? (pObj.host + ':' + pObj.port) : '';
    var chEl = document.getElementById('fCustomHeaders');
    var mergedChEdit = getMergedStationCustomHeaders(st);
    if (chEl) chEl.value = (mergedChEdit && Object.keys(mergedChEdit).length) ? JSON.stringify(mergedChEdit, null, 2) : '';
    pickProxyMode((pObj && pObj.mode) || 'system');
    formType = (st.type === 'tbd') ? 'newapi' : st.type;
    syncTypeUI();
    syncWebForm(st);
    setCredHints(!!getCred(st));
    syncEditAdvUi(st);
    openSheet2('edit');
  }
  function closeEdit() { closeSheet2('edit'); }
  function saveStation() {
    var name = document.getElementById('fName').value.trim();
    var url = document.getElementById('fUrl').value.trim();
    if (!name) { tipMsg('请填写站名'); return; }
    if (!url) { tipMsg('请填写站点网址'); return; }
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    /* v2.5.2 深链归一：保存的基地址只存源；粘进来的完整链接（含
       path/query）另存网页地址 webUrl，没粘深链时 webUrl=null
       （缺省＝源）。显式保存＝用户当前意图，webUrl 随本次粘贴走 */
    var fullUrl = upHttps(url.replace(/\/+$/, ''));
    url = originOf(fullUrl);
    if (!url || !/^https?:\/\/[^/\s]+/i.test(url)) {
      tipMsg('网址格式无效，请填写完整域名');
      return;
    }
    var webUrl = (fullUrl !== url) ? fullUrl : null;
    /* v2.4.0 去重：接口地址只在新建时读表单（编辑模式字段已隐藏，
       st.apiBase 由详情页「密钥与地址」维护，这里不碰） */
    var base = '';
    if (!editingId) {
      var rawBase = document.getElementById('fBase').value.trim().replace(/\/+$/, '');
      if (rawBase && !/^https?:\/\//i.test(rawBase)) rawBase = 'https://' + rawBase;
      base = rawBase ? apiBaseNorm(rawBase) : '';
    }
    var webLogin = (formType === 'webview') || document.getElementById('fWebLogin').checked;
    if (formProxyMode === 'http' || formProxyMode === 'socks') {
      if (!readProxyFromForm()) {
        tipMsg('代理地址格式应为 主机:端口，例如 127.0.0.1:7890');
        return;
      }
    }
    var formCustomHeaders = null;
    var chInEl = document.getElementById('fCustomHeaders');
    var chRawStr = chInEl ? chInEl.value.trim() : '';
    if (chRawStr) {
      try {
        var chParsed = JSON.parse(chRawStr);
        if (!chParsed || typeof chParsed !== 'object' || Array.isArray(chParsed)) {
          tipMsg('自定义请求头必须是 JSON 对象，例如 {"User-Agent":"..."}');
          return;
        }
        formCustomHeaders = sanitizeCustomHeaders(chParsed);
      } catch (eHdr) {
        tipMsg('自定义请求头 JSON 格式有误，请检查引号和逗号');
        return;
      }
    }
    /* v4.0.90 访问令牌方式：地址+令牌即可，用户 ID 选填（填了
       余额读数更全）；新建时令牌必填，编辑留空＝不修改 */
    if (formType === 'newapi' && !editingId && !document.getElementById('fToken').value.trim()) {
      tipMsg('请填写访问令牌');
      return;
    }
    if (formType === 'apikey' && !editingId &&
        !(document.getElementById('fApiKey') && document.getElementById('fApiKey').value.trim())) {
      tipMsg('请填写 API 密钥');
      return;
    }
    /* v2.5.2 同址软提示（用户核对后裁定）：归一后的源与既有站
       相同 → 先弹提示「已有同地址站（站名）」，但同站双账号是
       合法用法、不硬拦——点「仍要添加」照常建成（dupBypass 一次
       性放行）；点「去看看」跳既有站详情 */
    if (!dupBypass) {
      var dupSt = null;
      for (var di = 0; di < stations.length; di++) {
        if (stations[di].id !== editingId &&
            originOf(stations[di].siteUrl) === url) { dupSt = stations[di]; break; }
      }
      if (dupSt) { showDupStationPop(dupSt); return; }
    }
    /* P1 自定义密钥页跨源：填了跨源密钥页直接拦下明说，不静默丢弃 */
    var _kpCheckEl = document.getElementById('fKeyPage');
    var _kpCheck = _kpCheckEl ? _kpCheckEl.value.trim() : '';
    if (_kpCheck && !normalizeCkPageInput(_kpCheck, url)) {
      tipMsg('自定义密钥页须与站点同源（' + url + '），跨源地址已拒绝保存');
      return;
    }
    dupBypass = false;
    var st;
    var typeChanged = false;
    var editSnap = null;
    if (editingId) {
      st = byId(editingId);
      if (!st) { closeEdit(); return; }
      var _prevCredSnap = {};
      ensureAccounts(st).forEach(function (a0) {
        var ck0 = credKeyOf(st, a0);
        var cr0 = Store.get(ck0);
        _prevCredSnap[ck0] = cr0;
      });
      var _prevStationJson = null;
      try { _prevStationJson = JSON.stringify(st); } catch (eSnap) { typeof diagSwallow === 'function' && diagSwallow('07:empty', eSnap); }
      editSnap = {
        _prevStationJson: _prevStationJson,
        name: st.name, siteUrl: st.siteUrl, webUrl: st.webUrl, type: st.type,
        webLogin: st.webLogin, proxy: st.proxy, ckPage: st.ckPage, keyPage: st.keyPage,
        customHeaders: st.customHeaders, hasSensitiveHeaders: !!st.hasSensitiveHeaders, _mergedHeaders: getMergedStationCustomHeaders(st), _prevCredSnap: _prevCredSnap, _prevAcctsJson: JSON.stringify(ensureAccounts(st)), remark: st.remark || null,
        checkinDisabled: !!st.checkinDisabled, checkin: st.checkin,
        ckFound: st.ckFound, ckTriedAt: st.ckTriedAt
      };
      typeChanged = (st.type !== formType);
      /* v2.5.2：地址（归一后的源）真变了 → 旧地址学到的验钥结论
         与检测留痕全部作废，下方保存后自动拉取即重走验证 */
      var originChanged = originOf(st.siteUrl) !== url;
      var oldEffBaseEdit = effApiBase(st);
      st.name = name;
      st.siteUrl = url;
      st.webUrl = webUrl;
      st.type = formType;
      /* st.apiBase 不在这里改（v2.4.0 去重：唯一入口是详情页「密钥与地址」） */
      st.webLogin = webLogin;
      st.proxy = readProxyFromForm();
      splitAndStoreStationCustomHeaders(st, formCustomHeaders);
      var rmInEl = document.getElementById('fRemark');
      var rmIn = rmInEl ? normalizeRemark(rmInEl.value) : '';
      if (rmIn) st.remark = rmIn; else delete st.remark;
      var cgInEl = document.getElementById('fCustomGroup');
      var cgIn = cgInEl ? normalizeCustomGroup(cgInEl.value) : '';
      if (cgIn) st.customGroup = cgIn; else delete st.customGroup;
      var bmInEl = document.getElementById('fBillingMode');
      st.billingMode = bmInEl ? (bmInEl.value || 'prepaid') : 'prepaid';
      var auInEl = document.getElementById('fAssetUnit');
      var auIn = auInEl ? auInEl.value : 'AUTO';
      if (auIn === 'POINTS' || auIn === 'TOKENS' || auIn === 'REQUESTS' || auIn === 'CUSTOM') {
        st.dispType = auIn;
        delete st.nativeCurrency;
        if (auIn === 'CUSTOM') {
          var csInEl = document.getElementById('fCustomSym');
          st.customSymbol = csInEl ? String(csInEl.value || '').trim().slice(0, 6) : '';
        }
      } else if (auIn && auIn !== 'AUTO') {
        st.nativeCurrency = auIn;
        st.dispType = auIn;
      } else {
        if (st.dispType === 'REQUESTS') delete st.dispType;
        if (!detectProviderKind(st)) delete st.nativeCurrency;
      }
      var ctInEl = document.getElementById('fCostTier');
      var ctInV = ctInEl ? ctInEl.value : 'auto';
      if (ctInV === '0' || ctInV === '1' || ctInV === '2') st.costTier = parseInt(ctInV, 10);
      else delete st.costTier;
      var lbInEl = document.getElementById('fLowBalThresh');
      var lbInV = lbInEl ? parseFloat(lbInEl.value) : 0;
      if (isFinite(lbInV) && lbInV > 0) st.lowBalThreshold = Number(lbInV.toFixed(2));
      else delete st.lowBalThreshold;
      var seInEl = document.getElementById('fSubExpireAt');
      var seIn = (seInEl && st.billingMode === 'subscription') ? String(seInEl.value || '').trim() : '';
      if (seIn) st.subExpireAt = seIn; else delete st.subExpireAt;
      var nkInEl = document.getElementById('fNoKeyReq');
      st.noKeyRequired = !!(nkInEl && nkInEl.checked);
      var kpPriceIn = document.getElementById('fKnownPrice');
      if (kpPriceIn) {
        var kpv = String(kpPriceIn.value || '').trim();
        var kpn = kpv === '' ? NaN : parseFloat(kpv);
        if (isFinite(kpn) && kpn >= 0) st.knownPricePer1k = Number(kpn.toFixed(6));
        else delete st.knownPricePer1k;
      }
      var gwPriIn = document.getElementById('fGwPriorityWeight');
      if (gwPriIn) {
        var gpv = String(gwPriIn.value || '').trim();
        var gpn = gpv === '' ? NaN : parseInt(gpv, 10);
        if (isFinite(gpn)) st.gwPriorityWeight = Math.max(-1000, Math.min(1000, gpn));
        else delete st.gwPriorityWeight;
      }
      var apInEl = document.getElementById('fAllowPrivateHost');
      st.allowPrivateHost = !!(apInEl && apInEl.checked);
      if (formPresetKind) st.providerKind = formPresetKind;
      var ckDisInEl = document.getElementById('fCkDisabled');
      var wantCkDis = !!(ckDisInEl && ckDisInEl.checked);
      st.checkinDisabled = wantCkDis;
      if (wantCkDis) {
        st.checkin = 'none';
        delete st.ckTriggerDiag;
        ensureAccounts(st).forEach(function (a) { a.checkin = 'none'; delete a.ckTriggerDiag; });
      } else if (st.checkin === 'none') {
        st.checkin = stationConnected(st) ? 'todo' : 'pending';
        ensureAccounts(st).forEach(function (a) { if (a.checkin === 'none') a.checkin = acctConnected(st, a) ? 'todo' : 'pending'; });
      }
      /* v2.5.3：签到页地址——同源存路径、跨源存全址、清空即删 */
      var ckIn = document.getElementById('fCkPage').value.trim();
      var ckPrev = st.ckPage || null;
      st.ckPage = ckIn ? normalizeCkPageInput(ckIn, url) : null;
      var kpInEl = document.getElementById('fKeyPage');
      var kpIn = kpInEl ? kpInEl.value.trim() : '';
      st.keyPage = kpIn ? normalizeCkPageInput(kpIn, url) : null;
      /* v2.5.4 F2：签到页地址真变了（表单回填的是现值，未改的
         编辑不许误清）→ 发现缓存同步作废，新教的页即刻生效 */
      if ((st.ckPage || null) !== ckPrev) { st.ckFound = null; st.ckTriedAt = null; st.ckPageDefault = false; }
      if (originChanged || effApiBase(st) !== oldEffBaseEdit) {
        resetStationSourceCaches(st, originChanged);
        if (originChanged) { ensureAccounts(st).forEach(function(a){ var v=makeAcctRunner(st,a); setCred(v, {}, { clearAuth: true, tombstone: true, sync: true }); v.hasCred=false; commitAcctRunner(v); }); st.hasCred=false; st.customHeaders=null; st.hasSensitiveHeaders=false; }
      }
    } else {
      st = {
        id: genUniqueId('s'),
        defName: name, name: name,
        siteUrl: url, webUrl: webUrl, type: formType, apiBase: base || null,
        webLogin: webLogin, checkinPath: '/', ckPage: null,
        dataKind: 'none', checkin: 'pending', note: null,
        seed: null, extraRows: null,
        addedAt: Date.now(),
        state: 'idle', live: null, models: null, quotaPerUnit: null,
        proxy: readProxyFromForm(),
        customHeaders: null,
        hasSensitiveHeaders: false,
        remark: (function () { var el = document.getElementById('fRemark'); return el ? (normalizeRemark(el.value) || null) : null; })(),
        customGroup: (function () { var el = document.getElementById('fCustomGroup'); return el ? (normalizeCustomGroup(el.value) || null) : null; })(),
        providerKind: formPresetKind || null,
        billingMode: (document.getElementById('fBillingMode') && document.getElementById('fBillingMode').value) || 'prepaid',
        costTier: (function () { var el = document.getElementById('fCostTier'); var v = el ? el.value : 'auto'; return (v === '0' || v === '1' || v === '2') ? parseInt(v, 10) : null; })(),
        lowBalThreshold: (function () { var el = document.getElementById('fLowBalThresh'); var v = el ? parseFloat(el.value) : 0; return (isFinite(v) && v > 0) ? Number(v.toFixed(2)) : null; })(),
        knownPricePer1k: (function () { var el = document.getElementById('fKnownPrice'); var s = el ? String(el.value || '').trim() : ''; var v = s === '' ? NaN : parseFloat(s); return (isFinite(v) && v >= 0) ? Number(v.toFixed(6)) : null; })(),
        gwPriorityWeight: (function () { var el = document.getElementById('fGwPriorityWeight'); var s = el ? String(el.value || '').trim() : ''; var v = s === '' ? NaN : parseInt(s, 10); return isFinite(v) ? Math.max(-1000, Math.min(1000, v)) : null; })(),
        subExpireAt: (document.getElementById('fSubExpireAt') && document.getElementById('fSubExpireAt').value) || null,
        noKeyRequired: !!(document.getElementById('fNoKeyReq') && document.getElementById('fNoKeyReq').checked),
        allowPrivateHost: !!(document.getElementById('fAllowPrivateHost') && document.getElementById('fAllowPrivateHost').checked),
        checkinDisabled: !!(document.getElementById('fCkDisabled') && document.getElementById('fCkDisabled').checked)
      };
      var _auNew = (document.getElementById('fAssetUnit') && document.getElementById('fAssetUnit').value) || 'AUTO';
      if (_auNew === 'POINTS' || _auNew === 'TOKENS' || _auNew === 'REQUESTS' || _auNew === 'CUSTOM') {
        st.dispType = _auNew;
        if (_auNew === 'CUSTOM' && document.getElementById('fCustomSym')) {
          st.customSymbol = String(document.getElementById('fCustomSym').value || '').trim().slice(0, 6);
        }
      } else if (_auNew !== 'AUTO') {
        st.nativeCurrency = _auNew;
        st.dispType = _auNew;
      }
      splitAndStoreStationCustomHeaders(st, formCustomHeaders);
      if (st.checkinDisabled) st.checkin = 'none';
      var ckInN = document.getElementById('fCkPage').value.trim();
      if (ckInN) st.ckPage = normalizeCkPageInput(ckInN, url);
      var kpInNEl = document.getElementById('fKeyPage');
      var kpInN = kpInNEl ? kpInNEl.value.trim() : '';
      if (kpInN) st.keyPage = normalizeCkPageInput(kpInN, url);
      ensureAccounts(st);
      if (pendingDupClearOAuth) {
        activeAcctOf(st)._pendingClearOAuth = true;
        pendingDupClearOAuth = false;
      }
      stations.push(st);
    }
    /* 凭据：非空才写（留空 = 不修改）；只进原生存储，不进清单 */
    var cred = getCred(st) || {};
    var changed = false;
    if (formType === 'newapi') {
      var tk = document.getElementById('fToken').value.trim();
      if (tk && /^sk-[a-zA-Z0-9_-]{12,}$/.test(tk)) {
        tipMsg('检测到 sk- 开头模型 API 密钥，请前往详情页「密钥与地址」添加，此处仅填系统访问令牌', 4200, 'warn');
        return;
      }
      if (tk) {
        cred.token = tk;
        delete cred.tokenAuto;
        delete cred.sysTokenUnsupported;
        changed = true;
      }
      var uid = document.getElementById('fUserId').value.trim();
      if (uid) { cred.userId = uid; changed = true; }
      else if (tk && !cred.userId && cred.webUserId) { cred.userId = String(cred.webUserId); changed = true; }
    }
    if (formType === 'apikey') {
      var akIn = document.getElementById('fApiKey') ? document.getElementById('fApiKey').value.trim() : '';
      if (akIn) {
        var existKs = keysOf(cred);
        if (existKs.indexOf(akIn) < 0) { cred.keys = [akIn].concat(existKs); delete cred.apiKey; }
        changed = true;
      }
    }
    if (changed) setCred(st, cred);
    /* v4.2.1 叠加保活：同源切换接入方式/补充访问令牌或密钥时，严禁清空已有网页登录会话与 Cookie！
       仅域名真变更（originChanged，见上方）或用户主动退出登录才清理会话，彻底避免叠加访问令牌导致掉线。 */
    if (typeChanged && !hasAnyAuth(st, cred) && !cred.token && !callKeysOf(cred, st).length) {
      st.state = (formType === 'webview') ? 'needlogin' : 'idle';
    }
    st.hasCred = computeHasCred(st);
    if (!saveStations('now')) {
      if (editingId && editSnap) {
        var prevMergedH = editSnap._mergedHeaders;
        var prevCredsMap = editSnap._prevCredSnap || {};
        var prevAcctsRaw = editSnap._prevAcctsJson;
        var prevFullJson = editSnap._prevStationJson;
        delete editSnap._mergedHeaders;
        delete editSnap._prevCredSnap;
        delete editSnap._prevAcctsJson;
        delete editSnap._prevStationJson;
        if (prevFullJson) {
          try {
            var prevFull = JSON.parse(prevFullJson);
            Object.keys(st).forEach(function (kk) {
              if (!(kk in prevFull)) delete st[kk];
            });
            Object.assign(st, prevFull);
          } catch (eRbFull) { Object.assign(st, editSnap); }
        } else Object.assign(st, editSnap);
        if (prevAcctsRaw) {
          try {
            var restoredAccts = JSON.parse(prevAcctsRaw);
            if (Array.isArray(restoredAccts) && restoredAccts.length) {
              st.accounts = restoredAccts;
              hydrateAccountToStation(st, activeAcctOf(st));
            }
          } catch (eRbA) { typeof diagSwallow === 'function' && diagSwallow('07:1520', eRbA); }
        }
        splitAndStoreStationCustomHeaders(st, prevMergedH);
        Object.keys(prevCredsMap).forEach(function (ckR) {
          try {
            if (prevCredsMap[ckR] == null) Store.del(ckR);
            else Store.put(ckR, prevCredsMap[ckR]);
          } catch (eRb) { typeof diagSwallow === 'function' && diagSwallow('07:1527', eRb); }
        });
      } else {
        if (st && st.id) {
          splitAndStoreStationCustomHeaders(st, null);
          try { Store.del(credKeyOf(st)); } catch (eRbNew) { typeof diagSwallow === 'function' && diagSwallow('07:1532', eRbNew); }
        }
        var addedIdx = stations.indexOf(st);
        if (addedIdx >= 0) stations.splice(addedIdx, 1);
      }
      tipMsg('保存失败 · 请检查本地存储空间后重试');
      return;
    }
    /* v15: 保存后先主动失焦收起软键盘，再关闭抽屉并错峰触发后台刷新，
       避免 Android 17 / iQOO 键盘 adjustResize 与详情页挂载/网络重绘同帧撞车引发闪退或布局错位 */
    try {
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
    } catch (eBlur) { typeof diagSwallow === 'function' && diagSwallow('07:saveBlur', eBlur); }
    var wasNewStation = !editingId;
    closeEdit();
    if (manageMode) toggleManage();
    renderAll(st.id);
    tipMsg('已保存');
    /* 保存后自动拉一次（独立 runner，不强行抢切用户当前浏览页）；v3.9.29 新增站点自动拉取模型列表 */
    var svId = st.id;
    setTimeout(function () {
      var stAfter = byId(svId);
      if (!stAfter) return;
      var c2 = getCred(stAfter);
      var hasRefreshCred = !!(c2 && (callKeysOf(c2, stAfter).length ||
                 (stAfter.webLogin && hasAnyAuth(stAfter, c2))));
      if (hasRefreshCred) {
        var svAcct = activeAcctOf(stAfter);
        var vstS = makeAcctRunner(stAfter, svAcct);
        vstS.state = 'loading';
        commitAcctRunner(vstS);
        syncDetailInPlace(svId);
        syncOverviewInPlace(true);
        refreshStation(vstS).then(function () {
          if (!byId(svId)) return;
          commitAcctRunner(vstS);
          syncDetailInPlace(svId);
          syncOverviewInPlace(true);
          syncToolsBodyInPlace();
          var curAfter = byId(svId);
          if (curAfter && !(curAfter.models && curAfter.models.length)) {
            pullModelsOne(svId, { silent: true }).then(function () {
              autoAdaptStationHeadersSilently(svId);
            }).catch(function () { autoAdaptStationHeadersSilently(svId); });
          } else {
            autoAdaptStationHeadersSilently(svId);
          }
        }).catch(function (eSw) { typeof diagSwallow === 'function' && diagSwallow('07:1570', eSw); });
      } else if (wasNewStation || !(stAfter.models && stAfter.models.length)) {
        pullModelsOne(svId, { silent: true }).then(function () {
          autoAdaptStationHeadersSilently(svId);
        }).catch(function (eSw) { typeof diagSwallow === 'function' && diagSwallow('07:1574', eSw); });
      }
    }, 160);
  }
  var _autoAdaptInFlight = {};
  async function autoAdaptStationHeadersSilently(stId, forceRun) {
    var st = byId(stId);
    if (!st || _autoAdaptInFlight[stId]) return;
    var actA = activeAcctOf(st);
    var cred = getCredFor(st, actA) || {};
    var ks = keysOf(cred);
    if (!ks.length) return;
    var hasLearned = !!(st.probeShape && (st.probeUa || (st.probeCache && Object.keys(st.probeCache).length)));
    if (!forceRun && hasLearned) return;
    _autoAdaptInFlight[stId] = true;
    try {
      var vst = makeAcctRunner(st, actA);
      var r = await probeStation(vst, Object.assign({}, cred, { apiKey: ks[0], keys: [ks[0]] }));
      if (!byId(stId)) return;
      if (r && r.ok) {
        noteKeyResult(vst, 0, 'ok', r.web ? 'probe+web' : undefined, 'callable');
        setConnSummary(vst, connSummaryFromKeyResults([{
          ok: true, existent: false, reason: '', text: r.text, ua: r.ua || null,
          tier: (r.tier === 0 || r.tier === 2) ? r.tier : null, web: !!r.web,
          stream: !!r.stream, model: r.model || null, respModel: r.respModel || null, ms: 0
        }]));
        commitAcctRunner(vst, { skipFields: ['testModel', 'testModelStale', 'testModelPendingVerify'] });
        syncDetailInPlace(stId);
        syncOverviewInPlace(true);
        syncToolsBodyInPlace();
        syncNativeMetaToAndroid(true);
        if (r.ua) tipMsg('✓ ' + st.name + ' 已自动适配请求头（' + uaShortLabel(r.ua) + '）');
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('07:1606', e); } finally {
      delete _autoAdaptInFlight[stId];
    }
  }

  /* ---------- v2.4.0 密钥与地址（详情页入口） ----------
     只管本站两样：接口地址（st.apiBase）与 API 密钥列表（cred.keys，
     多密钥；老单值 apiKey 经 keysOf/setCred 平滑迁移为第一项）。
     与「编辑站点」表单共用同一站点对象、同一字段、同一凭据存储
     （getCred/setCred → 原生桥 storePut），不另开第二套保存路径。
     密钥纪律同全站：只进原生私有存储，绝不写进 localStorage 的
     站点清单 JSON；列表只显示掩码＋尾号，不回显明文；删除逐把点
     钮即时生效，令牌/登录态等其他凭据不碰。 */
  var keyEditingId = null;
  /* 接口地址的现行有效值：填了 apiBase 用 apiBase，没填＝站点网址 + /v1
     （与 fetchModels / fetchNewApi 的回退口径一致） */
  function effApiBase(st) {
    if (st && st._baseTrial) return st._baseTrial;
    var conf = st.apiBase ? apiBaseNorm(st.apiBase) : (originOf(st.siteUrl) + '/v1');
    /* v4.0.81：探针自动修正过的 base（probeBase）优先——配置基址
       没变才生效，用户改了 apiBase 后旧修正自动失效。聊天发送、
       模型拉取与探针共用 effApiBase，一处修正全站生效 */
    if (st && st.probeBase && st.probeBaseFor === conf) return st.probeBase;
    return conf;
  }
  function probeBaseVariant(base) {
    var b = String(base || '').replace(/\/+$/, '');
    if (!b) return '';
    return /\/v1$/i.test(b) ? b.replace(/\/v1$/i, '') : (b + '/v1');
  }
  function pickPrimaryKey(cred, strictKeyOnly) {
    var ks = keysOf(cred);
    /* P1 复制密钥回落令牌：strict 时无真密钥就返回空，绝不把系统访问令牌冒充 API 密钥复制出去 */
    if (!ks.length) return strictKeyOnly ? '' : ((cred && cred.token) || '');
    var meta = keyMetaOf(cred);
    for (var i = 0; i < ks.length; i++) {
      if (keyGradeOf(meta[i]) === 'callable') return ks[i];
    }
    for (var j = 0; j < ks.length; j++) {
      if (meta[j] && meta[j].state === 'ok') return ks[j];
    }
    return ks[0];
  }
  async function copyStationKey(id) {
    var st = byId(id);
    if (!st) return;
    var k = pickPrimaryKey(getCred(st) || {}, true);
    if (!k) { tipMsg('暂未获取到密钥（访问令牌不算 API 密钥）'); return; }
    if (!(await guardSensitiveAction('复制完整 API 密钥'))) return;
    doHaptic('tap');
    copyModelName(k, '已复制密钥（…' + keyTail(k) + '）');
  }
  function copyStationApiBase(id) {
    var st = byId(id);
    if (!st) return;
    var u = effApiBase(st);
    if (!u) { tipMsg('接口地址为空'); return; }
    doHaptic('tap');
    copyModelName(u, '已复制接口地址');
  }
  async function copyStationKeyAndBase(id) {
    var st = byId(id);
    if (!st) return;
    var u = effApiBase(st);
    var k = pickPrimaryKey(getCred(st) || {}, true);
    if (!k) { tipMsg('暂未获取到密钥（访问令牌不算 API 密钥）'); return; }
    if (!(await guardSensitiveAction('复制接口地址与完整密钥'))) return;
    doHaptic('tap');
    copyModelName('接口地址: ' + u + '\nAPI Key: ' + k, '已复制地址与密钥（…' + keyTail(k) + '）');
  }
  function copyKeySheetBase() {
    var st = keyEditingId ? byId(keyEditingId) : null;
    var inp = document.getElementById('kBase');
    var v = (inp && inp.value.trim()) || (st ? effApiBase(st) : '');
    if (!v) { tipMsg('接口地址为空'); return; }
    doHaptic('tap');
    copyModelName(v, '已复制接口地址');
  }
  async function copyKeyEdit(i) {
    var st = keyEditingId ? byId(keyEditingId) : null;
    if (!st) return;
    var ks = keysOf(getCred(st) || {});
    if (i < 0 || i >= ks.length || !ks[i]) return;
    if (!(await guardSensitiveAction('复制完整 API 密钥'))) return;
    doHaptic('tap');
    copyModelName(ks[i], '已复制密钥（…' + keyTail(ks[i]) + '）');
  }
  function resolveKeyPageUrl(st) {
    var origin = (st && st.webUrl && originOf(st.webUrl)) || siteOrigin(st);
    var customU = resolveCustomKeyPageUrl(st, origin);
    if (customU) return customU;
    var fam = stationFamily(st);
    var host = hostOf(st && (st.webUrl || st.siteUrl) || '');
    if (st && st.genStyle === 'chatgpt2api') return origin + '/account';
    if (fam === 'sub2' || fam === 'voapi' || st.id === 'freegg' || host === 'freegg.app') return origin + '/keys';
    return origin + '/console/token';
  }
  var keyPageOpening = false;
  async function openStationKeyPage(id) {
    if (keyPageOpening) return;
    var st = byId(id);
    if (!st) return;
    var cred = getCred(st) || {};
    var logged = !!(st.webLogin && hasAnyAuth(st, cred));
    if (!logged || !hasWebBridge()) {
      openKeyEdit(id);
      return;
    }
    var keySheetEl = document.getElementById('keySheet');
    if (keySheetEl && keySheetEl.classList.contains('open')) {
      closeKeyEdit();
    }
    keyPageOpening = true;
    var actA = activeAcctOf(st);
    var origAcctId = actA.id;
    var runner = makeAcctRunner(st, actA);
    var ak = acctKeyOf(runner);
    var keyUrl = resolveKeyPageUrl(runner);
    var dupBlockedName = '';
    var learnedKeyPage = null;
    var capturedFromPage = [];
    try {
      tipMsg('正在以「' + (actA.label || '当前账号') + '」登录态打开站内密钥页…', 2400);
      await withOriginWebLock(siteOrigin(runner), async function () {
        switchNativeAcctSession(runner);
        /* P3: 单账号站内密钥页开窗不死等 4s 离屏 webLs，最多等 500ms 即刻弹出 */
        var _keyLsP = syncAcctWebStorage(runner, cred, { skipLock: true });
        if (typeof hasSameOriginPeer === 'function' && hasSameOriginPeer(runner)) await _keyLsP;
        else await Promise.race([_keyLsP, sleepMs(500)]);
        var _keyHost = hostOf(keyUrl) || originOf(keyUrl) || '';
        var wres = await openWebNative(keyUrl, 'keys', acctDisplayName(st, actA) + ' · 站内密钥页' + (_keyHost ? (' · ' + _keyHost) : ''), null, ak);
        if (wres && wres.keyPage && /^https?:\/\//i.test(String(wres.keyPage))) {
          learnedKeyPage = normalizeCkPageInput(String(wres.keyPage), siteOrigin(runner));
        }
        /* P1 自定义密钥页跨源捕获：回传的密钥页若与本站不同源，捕获结果整批丢弃；
           已属于其他站的钥（剪贴板旧钥）同样不入库 */
        var _capCrossOrigin = !!(wres && wres.keyPage && /^https?:\/\//i.test(String(wres.keyPage)) && originOf(String(wres.keyPage)) !== siteOrigin(runner));
        if (!_capCrossOrigin && wres && Array.isArray(wres.capturedKeys) && wres.capturedKeys.length) {
          wres.capturedKeys.forEach(function (ck) {
            if (isFullKey(ck)) {
              var nk = normalizeFetchedKey(ck, 'custom');
              if (nk && capturedFromPage.indexOf(nk) < 0 && !(typeof keyOwnedByOtherStation === 'function' && keyOwnedByOtherStation(runner, nk))) capturedFromPage.push(nk);
            }
          });
        }
        if (wres && (wres.token || wres.refresh || wres.user || wres.userId || wres.lsSnap)) {
          var credUpd = Object.assign({}, getCred(runner) || {});
          var authChanged = false;
          if (wres.token && wres.token !== credUpd.webToken) { credUpd.webToken = wres.token; authChanged = true; }
          if (wres.refresh && wres.refresh !== credUpd.webRefresh) { credUpd.webRefresh = wres.refresh; authChanged = true; }
          if (wres.user) {
            var uidInfo = extractUserIdentity(null, wres.user);
            if (uidInfo.raw) credUpd.webUserRaw = uidInfo.raw;
            if (uidInfo.uid) credUpd.webUserId = uidInfo.uid;
            if (uidInfo.email) credUpd.webUserEmail = uidInfo.email;
            if (uidInfo.username) credUpd.webUserName = uidInfo.username;
            authChanged = true;
          }
          if (wres.userId && String(wres.userId) !== '-1') { credUpd.webUserId = String(wres.userId); authChanged = true; }
          if (authChanged) { credUpd.sessionOk = true; credUpd.sessionAt = Date.now(); }
          var dupK = hasSameOriginPeer(runner) ? findDuplicateAccountMatch(runner, origAcctId, credUpd, credUpd.webUserRaw || wres.user) : null;
          if (dupK) {
            dupBlockedName = dupK;
            clearNativeAcctSessionAllOrigins(runner, ak);
            await clearWebStorage(runner, { shared: true });
            return;
          }
          if (authChanged) setCred(runner, credUpd);
          if (wres.lsSnap && typeof wres.lsSnap === 'object' && window.MuseBridge && typeof MuseBridge.acctLsSave === 'function') {
            var lsMerged = Object.assign({}, (typeof filterLsSnap === 'function' ? filterLsSnap(wres.lsSnap) : null) || {});
            if (credUpd.webToken) { lsMerged.auth_token = credUpd.webToken; lsMerged.token = credUpd.webToken; }
            if (credUpd.webRefresh) lsMerged.refresh_token = credUpd.webRefresh;
            if (credUpd.webAccessToken || credUpd.webToken) lsMerged.access_token = credUpd.webAccessToken || credUpd.webToken;
            if (credUpd.webUserRaw) { lsMerged.auth_user = credUpd.webUserRaw; lsMerged.user = credUpd.webUserRaw; }
            try { MuseBridge.acctLsSave(siteOrigin(runner), ak, JSON.stringify(lsMerged)); } catch (eLsS) { typeof diagSwallow === 'function' && diagSwallow('07:1777', eLsS); }
          } else if (authChanged) {
            saveNativeAcctLsSnapshot(runner, credUpd);
          }
          saveNativeAcctSession(runner);
        } else {
          saveNativeAcctSession(runner);
        }
      });
      var rootAfter = byId(id);
      if (!rootAfter) return;
      if (dupBlockedName) {
        tipMsg('检测到站内切换到了「' + dupBlockedName + '」，已拦截防串号', 3400);
        return;
      }
      if (learnedKeyPage) {
        runner.keyPage = learnedKeyPage;
        rootAfter.keyPage = learnedKeyPage;
        saveStations();
      }
      var beforeCnt = keysOf(getCred(runner) || {}).length;
      if (capturedFromPage.length) {
        var addedCap = storeFetchedKeys(runner, capturedFromPage);
        try { await validateFetchedKeys(runner); } catch (eValCap) { typeof diagSwallow === 'function' && diagSwallow('07:1800', eValCap); }
        if (byId(id)) commitAcctRunner(runner);
        if (!syncDetailInPlace(rootAfter.id)) renderAll(rootAfter.id);
        syncToolsBodyInPlace();
        var afterCapCnt = keysOf(getCred(runner) || {}).length;
        var msgCap = addedCap > 0
          ? ('✓ 已直接提取入库 ' + addedCap + ' 把密钥' + (learnedKeyPage ? '并保存密钥页' : ''))
          : ('✓ 页面密钥已在库中（共 ' + afterCapCnt + ' 把）' + (learnedKeyPage ? ' · 已更新密钥页' : ''));
        tipMsg(msgCap, 3200);
        return;
      }
      tipMsg(learnedKeyPage ? '已保存自定义密钥页 · 正在自动同步密钥…' : '正在自动同步站内密钥…', 2200);
      try {
        var r = await autoFetchKeys(runner);
        noteAutoKeyResult(runner, r);
        if (byId(id)) commitAcctRunner(runner);
        var afterCnt = keysOf(getCred(runner) || {}).length;
        if (r && r.kind === 'ok' && afterCnt > beforeCnt) {
          if (!syncDetailInPlace(rootAfter.id)) renderAll(rootAfter.id);
          syncToolsBodyInPlace();
          tipMsg('已自动同步 ' + (afterCnt - beforeCnt) + ' 把密钥 · 可查看模型与测连通', 3200);
          return;
        }
        if (r && r.kind === 'ok' && afterCnt > 0) {
          if (!syncDetailInPlace(rootAfter.id)) renderAll(rootAfter.id);
          tipMsg('已同步站内密钥（共 ' + afterCnt + ' 把）', 2600);
          return;
        }
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('07:1828', e); }
      if (byId(id)) commitAcctRunner(runner);
      if (!syncDetailInPlace(rootAfter.id)) renderAll(rootAfter.id);
      if (rootAfter.activeAcctId === origAcctId) {
        if (!keysOf(getCred(runner) || {}).length) {
          openKeyEdit(rootAfter.id);
          tipMsg('若已在站内复制密钥，可直接粘贴添加', 3000);
        } else {
          tipMsg('未检测到新增密钥 · 若已在站内复制可手动粘贴', 3000);
        }
      }
    } finally {
      keyPageOpening = false;
      var rootEnd = byId(id);
      if (rootEnd && rootEnd.activeAcctId !== origAcctId) {
        try {
          await withOriginWebLock(siteOrigin(rootEnd), async function () {
            switchNativeAcctSession(rootEnd);
            await syncAcctWebStorage(rootEnd, getCred(rootEnd) || {}, { skipLock: true });
          });
        } catch (eEnd) { typeof diagSwallow === 'function' && diagSwallow('07:1848', eEnd); }
      }
    }
  }
  function openKeyEdit(id) {
    var st = byId(id);
    if (!st) return;
    keyEditingId = id;
    _keyShownCap = 30;
    window._keyEditSnap = {id:id, cred: JSON.stringify(getCred(st)||{}), apiBase: st.apiBase||null, apiHost: st.apiHost||null};
    document.getElementById('keyTitle').textContent = acctDisplayName(st, activeAcctOf(st)) + ' · 密钥与地址';
    document.getElementById('kBase').value = effApiBase(st);
    document.getElementById('kKey').value = '';
    /* v2.5.0：自动获取区的瞬时状态（提示文案/创建钮）每次打开复位，
       别把上一站的结论带进这一站；但静默获取的鉴权失败留痕（Q-⑦b）
       要在本区回显——那是给用户看的失效提示，不是上一站的残留 */
    var am0 = document.getElementById('kAutoMsg');
    if (am0) {
      var lf0 = lastAutoKeyFail[acctKeyOf(st)];
      am0.textContent = (lf0 && lf0.cls === 'auth') ? AUTO_KEY_AUTH_TEXT : '';
    }
    renderKeyList();
    openSheet2('key');
  }
  function closeKeyEdit() { var s=window._keyEditSnap; if(s){ var st=byId(s.id); if(st){ try{setCred(st,JSON.parse(s.cred));}catch (e) { typeof diagSwallow === 'function' && diagSwallow('07:1872', e); } st.apiBase=s.apiBase; st.apiHost=s.apiHost; st.hasCred=computeHasCred(st); saveStations(); } window._keyEditSnap=null; } var kk=document.getElementById('kKey'); if(kk)kk.value=''; closeSheet2('key'); }
  /* v2.5.4：自动重登密码的录入/删除——用户本人在详情页亲手输
     入；保存即经 vaultPut 进原生 Keystore 加密库并立即清空输
     入框，站上只留 hasPw 布尔标记与账号名 pwUser（不是秘密）。删除同步清
     vault 与标记。无原生 vault（旧桥）时如实提示不假装保存 */
  var pwEditingId = null;
  var pwEditingAcctId = null;
  var pwEditingMode = 'password';
  function renderPwGhStatus(st) {
    var box = document.getElementById('pwGhStatusBox');
    if (!box) return;
    var gh = getOAuthCookieStatus(st);
    if (gh && gh.github) {
      var who = gh.githubUser ? ('<b>@' + esc(gh.githubUser) + '</b>') : '已登录账号';
      var liveTag = gh.githubLive ? '实时有效 + 加密快照已备份' : '加密快照已备份（重登时自动恢复）';
      box.innerHTML = '<div style="color:var(--green,#34c759);font-weight:600">✓ GitHub 会话已保活 · ' + who + '</div>' +
        '<div style="opacity:.78;margin-top:3px;font-size:calc(0.75rem * var(--font-scale, 1))">' + esc(liveTag) + '</div>';
    } else {
      box.innerHTML = '<div style="color:var(--amber,#f59e0b);font-weight:600">⚠ 尚未保存 GitHub 登录会话</div>' +
        '<div style="opacity:.78;margin-top:3px;font-size:calc(0.75rem * var(--font-scale, 1))">请点击下方「登录 / 刷新 GitHub」完成一次登录，之后所有 GitHub 登录站均可自动静默重登。</div>';
    }
  }
  function renderPwLdStatus(st) {
    var box = document.getElementById('pwLdStatusBox');
    if (!box) return;
    var oa = getOAuthCookieStatus(st);
    if (oa && oa.linuxdo) {
      var liveTag = oa.linuxdoLive ? '实时有效 + 加密快照已备份' : '加密快照已备份（重登时自动恢复）';
      var connTag = oa.linuxdoConnect ? ' · Connect 授权态已缓存' : '';
      box.innerHTML = '<div style="color:var(--green,#34c759);font-weight:600">✓ Linux.do (L站) 会话已保活</div>' +
        '<div style="opacity:.78;margin-top:3px;font-size:calc(0.75rem * var(--font-scale, 1))">' + esc(liveTag + connTag) + '</div>';
    } else {
      box.innerHTML = '<div style="color:var(--amber,#f59e0b);font-weight:600">⚠ 尚未保存 Linux.do (L站) 会话</div>' +
        '<div style="opacity:.78;margin-top:3px;font-size:calc(0.75rem * var(--font-scale, 1))">请点击下方「登录 / 刷新 L站」完成一次登录，之后所有 L站 登录的中转站均可自动静默重登。</div>';
    }
  }
  function _pwTargetAcct(st) {
    if (!st) return null;
    return (pwEditingAcctId && typeof acctByIdExact === 'function' && acctByIdExact(st, pwEditingAcctId))
      || activeAcctOf(st);
  }
  function renderPwLayersBar(st) {
    var bar = document.getElementById('pwLayersBar');
    if (!bar || !st) return;
    var acct = _pwTargetAcct(st);
    var vst = makeAcctRunner(st, acct);
    var cred = getCredReadOnly(st, acct) || {};
    var lview = (typeof resolveAcctLoginView === 'function') ? resolveAcctLoginView(st, acct, cred) : { state: 'none' };
    var oa = (typeof getOAuthCookieStatus === 'function') ? (getOAuthCookieStatus(vst) || {}) : {};
    var pills = [];
    if (st.webLogin) {
      var sessOn = lview.state === 'valid' || (!!cred.sessionOk && !lview.expired);
      pills.push('<span class="pw-layer-pill ' + (sessOn ? 'ok' : 'warn') + '">' + (sessOn ? '✓ 网页会话' : '○ 网页未登') + '</span>');
    }
    var hasTok = !!cred.token;
    pills.push('<span class="pw-layer-pill ' + (hasTok ? 'ok' : '') + '">' + (hasTok ? (cred.tokenAuto ? '✓ 自动令牌' : '✓ 访问令牌') : '○ 访问令牌') + '</span>');
    var hasGh = !!(oa.github || oa.githubLive || oa.githubSaved);
    if (hasGh || (acct && acct.reloginMode === 'github')) {
      pills.push('<span class="pw-layer-pill ' + (hasGh ? 'ok' : 'warn') + '">' + (hasGh ? '✓ GitHub' : '○ GitHub') + '</span>');
    }
    var hasLd = !!(oa.linuxdo || oa.linuxdoLive || oa.linuxdoSaved || oa.linuxdoConnect);
    if (hasLd || (acct && acct.reloginMode === 'linuxdo')) {
      pills.push('<span class="pw-layer-pill ' + (hasLd ? 'ok' : 'warn') + '">' + (hasLd ? '✓ L站' : '○ L站') + '</span>');
    }
    var hasPwNow = !!(acct ? acct.hasPw : st.hasPw);
    pills.push('<span class="pw-layer-pill ' + (hasPwNow ? 'ok' : '') + '">' + (hasPwNow ? '✓ 账号密码' : '○ 账号密码') + '</span>');
    bar.innerHTML = pills.join('');

    var badge = document.getElementById('pwSysTokBadge');
    var stTxt = document.getElementById('pwSysTokStatus');
    var uidInp = document.getElementById('pwSysUid');
    var delBtn = document.getElementById('pwSysTokDelBtn');
    var autoBtn = document.getElementById('pwSysTokAutoBtn');
    var fam = (typeof stationFamily === 'function') ? stationFamily(st) : '';
    if (badge) {
      badge.className = 'mini-pill ' + (hasTok ? 'ok' : '');
      badge.textContent = hasTok ? (cred.tokenAuto ? '已自动绑定' : '已手动绑定') : '未绑定';
    }
    if (stTxt) {
      stTxt.textContent = hasTok
        ? ('已叠加长效访问令牌' + ((cred.userId || cred.webUserId) ? ('（ID ' + (cred.userId || cred.webUserId) + '）') : '') + ' · 刷新余额免 Cookie 掉线，重填可覆盖')
        : '叠加绑定后优先用系统令牌读数，与网页会话共存、绝不顶掉原登录态';
    }
    if (uidInp && !uidInp.value) {
      var curUid = cred.userId || cred.webUserId || '';
      uidInp.placeholder = curUid ? ('已识别 ID：' + curUid + '（留空沿用）') : '用户 ID（选填，留空自动沿用登录态 ID）';
    }
    if (delBtn) delBtn.style.display = hasTok ? '' : 'none';
    if (autoBtn) autoBtn.style.display = (st.webLogin && (fam !== 'sub2' && fam !== 'voapi')) ? '' : 'none';
    var fbCb = document.getElementById('pwMultiFbToggle');
    if (fbCb) fbCb.checked = (acct ? acct.reloginMultiFallback : st.reloginMultiFallback) !== false;
  }
  function savePwSysToken() {
    var st = pwEditingId ? byId(pwEditingId) : null;
    if (!st) return;
    var acct = _pwTargetAcct(st);
    var tkEl = document.getElementById('pwSysToken');
    var uidEl = document.getElementById('pwSysUid');
    var tk = tkEl ? tkEl.value.trim() : '';
    var uid = uidEl ? uidEl.value.trim() : '';
    if (tk && /[\s\r\n\x00-\x1f]/.test(tk)) {
      tipMsg('访问令牌不能包含空格或换行，请只粘贴单行令牌原文', 3800, 'warn');
      return;
    }
    if (tk && /^sk-[a-zA-Z0-9_-]{12,}$/.test(tk)) {
      tipMsg('检测到 sk- 开头模型 API 密钥，请前往详情页「密钥与地址」添加，此处仅填系统访问令牌', 4200, 'warn');
      return;
    }
    var vst = makeAcctRunner(st, acct);
    var cred = getCred(vst) || {};
    if (!tk && !uid) {
      tipMsg('请先粘贴系统访问令牌或填写用户 ID');
      return;
    }
    if (tk) {
      cred.token = tk;
      delete cred.tokenAuto;
      delete cred.sysTokenUnsupported;
    }
    if (uid) cred.userId = uid;
    else if (tk && !cred.userId && cred.webUserId) cred.userId = String(cred.webUserId);
    setCred(vst, cred);
    vst.hasCred = computeHasCred(vst);
    commitAcctRunner(vst, { saveNow: true });
    if (tkEl) tkEl.value = '';
    renderPwLayersBar(st);
    renderAll(st.id);
    tipMsg('✓ 已叠加绑定系统访问令牌 · 原网页登录态已保留', 3200, 'ok');
    refreshOne(st.id);
  }
  async function autoFetchPwSysToken() {
    var st = pwEditingId ? byId(pwEditingId) : null;
    if (!st) return;
    var acct = _pwTargetAcct(st);
    var btn = document.getElementById('pwSysTokAutoBtn');
    if (btn) { btn.disabled = true; btn.textContent = '拉取中…'; }
    try {
      var vst = makeAcctRunner(st, acct);
      var ok = (typeof autoFetchNewApiSystemToken === 'function')
        ? await autoFetchNewApiSystemToken(vst, { force: true })
        : false;
      commitAcctRunner(vst, { saveNow: !!ok });
      renderPwLayersBar(st);
      renderAll(st.id);
      if (ok) {
        tipMsg('✓ 已自动绑定系统访问令牌 · 与网页会话双路保活', 3200, 'ok');
      } else {
        var cAfter = getCredReadOnly(st, acct) || {};
        if (cAfter.sysTokenUnsupported) tipMsg('该站不支持或已停用系统访问令牌接口，请继续使用网页会话 + 自动重登', 3800, 'warn');
        else if (!hasSessionCred(cAfter)) tipMsg('请先完成网页登录，再自动拉取系统访问令牌', 3200, 'warn');
        else tipMsg('未自动拉取到系统访问令牌，可在站内个人设置复制后手动粘贴', 3600, 'warn');
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '自动拉取'; }
    }
  }
  async function clearPwSysToken() {
    var st = pwEditingId ? byId(pwEditingId) : null;
    if (!st) return;
    if (typeof appConfirm === 'function' && !(await appConfirm('解绑本账号叠加的系统访问令牌？不会影响已保存的网页登录态与 API 密钥。', { title: '解绑访问令牌', okText: '解绑', danger: true }))) return;
    var acct = _pwTargetAcct(st);
    var vst = makeAcctRunner(st, acct);
    var cred = getCred(vst) || {};
    delete cred.token;
    delete cred.tokenAuto;
    setCred(vst, cred);
    vst.hasCred = computeHasCred(vst);
    commitAcctRunner(vst, { saveNow: true });
    renderPwLayersBar(st);
    renderAll(st.id);
    tipMsg('已解绑系统访问令牌 · 原网页登录态不受影响');
  }
  function togglePwMultiFallback(on) {
    var st = pwEditingId ? byId(pwEditingId) : null;
    if (!st) return;
    var acct = _pwTargetAcct(st);
    var val = !!on;
    if (acct) acct.reloginMultiFallback = val;
    if (!acct || st.activeAcctId === acct.id) st.reloginMultiFallback = val;
    saveStations();
  }
  function setPwMode(mode) {
    pwEditingMode = (mode === 'github' || mode === 'linuxdo') ? mode : 'password';
    var ghPane = document.getElementById('pwGhPane');
    var ldPane = document.getElementById('pwLdPane');
    var pwPane = document.getElementById('pwPwPane');
    var ghBtn = document.getElementById('pwModeGhBtn');
    var ldBtn = document.getElementById('pwModeLdBtn');
    var pwBtn = document.getElementById('pwModePwBtn');
    var saveBtn = document.getElementById('pwSaveBtn');
    if (ghPane) ghPane.style.display = pwEditingMode === 'github' ? '' : 'none';
    if (ldPane) ldPane.style.display = pwEditingMode === 'linuxdo' ? '' : 'none';
    if (pwPane) pwPane.style.display = pwEditingMode === 'password' ? '' : 'none';
    if (ghBtn) { ghBtn.className = 'pw-mode-btn' + (pwEditingMode === 'github' ? ' on' : ''); ghBtn.setAttribute('aria-pressed', pwEditingMode === 'github' ? 'true' : 'false'); }
    if (ldBtn) { ldBtn.className = 'pw-mode-btn' + (pwEditingMode === 'linuxdo' ? ' on' : ''); ldBtn.setAttribute('aria-pressed', pwEditingMode === 'linuxdo' ? 'true' : 'false'); }
    if (pwBtn) { pwBtn.className = 'pw-mode-btn' + (pwEditingMode === 'password' ? ' on' : ''); pwBtn.setAttribute('aria-pressed', pwEditingMode === 'password' ? 'true' : 'false'); }
    var pwSeg = document.getElementById('pwModeSeg');
    if (pwSeg && typeof syncPillThumb === 'function') {
      syncPillThumb(pwSeg, !!(document.getElementById('pwSheet') && document.getElementById('pwSheet').classList.contains('open')));
    }
    if (saveBtn) saveBtn.textContent = pwEditingMode === 'github' ? '设为 GitHub 重登' : (pwEditingMode === 'linuxdo' ? '设为 L站 重登' : '保存密码');
    var st = pwEditingId ? byId(pwEditingId) : null;
    if (st) {
      if (pwEditingMode === 'github') renderPwGhStatus(st);
      if (pwEditingMode === 'linuxdo') renderPwLdStatus(st);
      renderPwLayersBar(st);
    }
  }
  function openPwEdit(id) {
    var st = byId(id);
    if (!st) return;
    pwEditingId = id;
    pwEditingAcctId = activeAcctOf(st).id;
    document.getElementById('pwTitle').textContent = acctDisplayName(st, activeAcctOf(st)) + ' · 登录保活与多重登';
    var pwAcctName = savedPwAccountOf(st, activeAcctOf(st));
    /* 只回填上次保存的账号名方便核对/改密码，密码与令牌永不回填 */
    document.getElementById('pwUser').value = pwAcctName;
    document.getElementById('pwPass').value = '';
    var pwTk = document.getElementById('pwSysToken'); if (pwTk) pwTk.value = '';
    var pwUid = document.getElementById('pwSysUid'); if (pwUid) pwUid.value = '';
    var pdr = document.getElementById('pwDelRow'); if (pdr) pdr.style.display = st.hasPw ? '' : 'none';
    var pwh = document.getElementById('pwHint');
    if (pwh) pwh.textContent = st.hasPw ? ('已保存' + (pwAcctName ? (' · 账号 ' + pwAcctName) : '') + '，重填保存即覆盖；不影响已存 OAuth 与访问令牌') : '掉线时自动填表重登，可与 GitHub / L站 / 访问令牌共存';
    renderPwLayersBar(st);
    setPwMode(typeof oauthReloginModeOf === 'function' ? oauthReloginModeOf(st) : (isGithubReloginMode(st) ? 'github' : 'password'));
    openSheet2('pw');
    requestAnimationFrame(function () {
      if (typeof syncPillThumb === 'function') syncPillThumb(document.getElementById('pwModeSeg'), false);
    });
  }
  async function refreshLinuxDoOAuthSession() {
    var st = pwEditingId ? byId(pwEditingId) : null;
    if (!st) return;
    var actA = activeAcctOf(st);
    var ak = acctKeyOf(st, actA);
    tipMsg('正在打开 Linux.do 登录页，登录后返回即自动保存会话…');
    try {
      await openWebNative('https://linux.do/login', 'login', 'Linux.do (L站) 会话保活', null, ak);
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('07:1950', e); }
    saveOAuthCookieSnapshot(st);
    var oa = getOAuthCookieStatus(st);
    renderPwLdStatus(st); renderPwLayersBar(st);
    renderAll(st.id);
    if (oa && oa.linuxdo) {
      tipMsg('✓ Linux.do (L站) 会话已保存 · 掉线将自动静默重登');
    } else {
      tipMsg('未检测到 Linux.do 登录态，请在页面完成登录后关闭窗口', 3200, 'warn');
    }
  }
  async function testLinuxDoReloginNow() {
    var st = pwEditingId ? byId(pwEditingId) : null;
    if (!st) return;
    var btn = document.getElementById('pwLdTestBtn');
    if (btn) { btn.disabled = true; btn.textContent = '测试中…'; }
    try {
      st.reloginMode = 'linuxdo';
      delete st.reloginBlock; delete st.reloginBlockText;
      delete st.reloginBlockDay; delete st.reloginBlockAt; delete st.reloginBlockCount; delete st.reloginRiskDay;
      saveStations();
      var vstT = makeAcctRunner(st, activeAcctOf(st));
      var r = await autoReloginStation(vstT);
      commitAcctRunner(vstT, { saveNow: true });
      renderPwLdStatus(st); renderPwLayersBar(st);
      renderAll(st.id);
      if (r && r.ok) {
        tipMsg('✓ Linux.do (L站) 静默重登测试成功 · 登录态已恢复');
      } else {
        var why = (vstT.reloginBlockText && vstT.reloginBlockText.trim()) || (r && r.reason && RELOGIN_REASON_TEXT[r.reason]) || '未通过，请先刷新 L站 会话';
        tipMsg('测试未通过：' + why, 3600, 'warn');
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '测试静默重登'; }
    }
  }
  async function refreshGithubOAuthSession() {
    var st = pwEditingId ? byId(pwEditingId) : null;
    if (!st) return;
    var actA = activeAcctOf(st);
    var ak = acctKeyOf(st, actA);
    tipMsg('正在打开 GitHub 登录页，登录后返回即自动保存会话…');
    try {
      await openWebNative('https://github.com/login', 'login', 'GitHub 会话保活', null, ak);
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('07:1994', e); }
    saveOAuthCookieSnapshot(st);
    var gh = getOAuthCookieStatus(st);
    renderPwGhStatus(st); renderPwLayersBar(st);
    renderAll(st.id);
    if (gh && gh.github) {
      tipMsg('✓ GitHub 会话已保存' + (gh.githubUser ? (' (@' + gh.githubUser + ')') : '') + ' · 掉线将自动静默重登');
    } else {
      tipMsg('未检测到 GitHub 登录态，请在页面完成登录后关闭窗口', 3200, 'warn');
    }
  }
  async function testGithubReloginNow() {
    var st = pwEditingId ? byId(pwEditingId) : null;
    if (!st) return;
    var btn = document.getElementById('pwGhTestBtn');
    if (btn) { btn.disabled = true; btn.textContent = '测试中…'; }
    try {
      st.reloginMode = 'github';
      delete st.reloginBlock; delete st.reloginBlockText;
      delete st.reloginBlockDay; delete st.reloginBlockAt; delete st.reloginBlockCount; delete st.reloginRiskDay;
      saveStations();
      var vstT = makeAcctRunner(st, activeAcctOf(st));
      var r = await autoReloginStation(vstT);
      commitAcctRunner(vstT, { saveNow: true });
      renderPwGhStatus(st); renderPwLayersBar(st);
      renderAll(st.id);
      if (r && r.ok) {
        tipMsg('✓ GitHub 静默重登测试成功 · 登录态已恢复');
      } else {
        var why = (r && r.reason && RELOGIN_REASON_TEXT[r.reason]) || st.reloginBlockText || '未通过，请先刷新 GitHub 会话';
        tipMsg('测试未通过：' + why, 3600, 'warn');
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '测试静默重登'; }
    }
  }
  function closePwEdit() {
    /* 关层即清输入值：密码不许在 DOM 输入框里留过夜 */
    var u = document.getElementById('pwUser');
    var p = document.getElementById('pwPass');
    var tkC = document.getElementById('pwSysToken');
    var uidC = document.getElementById('pwSysUid');
    if (u) u.value = '';
    if (p) p.value = '';
    if (tkC) tkC.value = '';
    if (uidC) uidC.value = '';
    closeSheet2('pw');
  }
  function savePwEdit() {
    var st = pwEditingId ? byId(pwEditingId) : null;
    if (!st) { closePwEdit(); return; }
    var acct = (pwEditingAcctId && typeof acctByIdExact === 'function' && acctByIdExact(st, pwEditingAcctId))
      || activeAcctOf(st);
    var isActiveAcct = st.activeAcctId === acct.id;
    function setModeFields(mode) {
      acct.reloginMode = mode;
      if (isActiveAcct) st.reloginMode = mode;
      ['reloginBlock', 'reloginBlockText', 'reloginBlockDay', 'reloginBlockAt', 'reloginBlockCount', 'reloginRiskDay']
        .forEach(function (f) { delete acct[f]; if (isActiveAcct) delete st[f]; });
    }
    function afterSaveAutoLogin(label) {
      saveStations('now');
      closePwEdit();
      renderAll(st.id);
      var dropped = acct.state === 'needlogin' || acct.reloginBlock || st.state === 'needlogin'
        || (acct.loginCheck && acct.loginCheck.state === 'expired');
      if (dropped && typeof tryAutoReloginFirst === 'function') {
        tipMsg(label + ' · 正在自动登录验证…');
        tryAutoReloginFirst(st, acct).then(function (r) {
          renderAll(st.id);
          tipMsg(r && r.ok ? '✓ 自动登录成功 · 登录态已恢复'
            : (label + ' · 自动登录未通过（' + ((r && r.reason) || '未知') + '），掉线时将自动重试'), 3600, r && r.ok ? 'ok' : 'warn');
        });
      } else {
        tipMsg(label + ' · 掉线时将自动重登');
      }
    }
    if (pwEditingMode === 'github' || pwEditingMode === 'linuxdo') {
      setModeFields(pwEditingMode);
      var vstSaveOa = makeAcctRunner(st, acct);
      saveOAuthCookieSnapshot(vstSaveOa);
      var oaNow = (typeof getOAuthCookieStatus === 'function') ? (getOAuthCookieStatus(vstSaveOa) || {}) : {};
      var hasSnap = pwEditingMode === 'github'
        ? !!(oaNow.github || oaNow.githubLive || oaNow.githubSaved)
        : !!(oaNow.linuxdo || oaNow.linuxdoLive || oaNow.linuxdoSaved || oaNow.linuxdoConnect);
      if (!hasSnap) {
        saveStations('now'); closePwEdit(); renderAll(st.id);
        tipMsg('已设为' + (pwEditingMode === 'linuxdo' ? ' L站' : ' GitHub') + '重登，但尚未保存会话 · 请先点「登录 / 刷新」完成一次登录', 4200, 'warn');
        return;
      }
      afterSaveAutoLogin(pwEditingMode === 'linuxdo' ? '已设为 Linux.do (L站) 自动重登' : '已设为 GitHub 自动重登');
      return;
    }
    var u = document.getElementById('pwUser').value.trim();
    var p = document.getElementById('pwPass').value;
    if (!hasVault()) { tipMsg('当前版本不支持加密保存密码'); return; }
    if (!p && acct.hasPw) {
      /* 已存过密码：空框保存 = 只切到账号密码模式，不重填 */
      setModeFields('password');
      if (u) { acct.pwUser = u; if (isActiveAcct) st.pwUser = u; }
      afterSaveAutoLogin('已切换为账号密码自动重登');
      return;
    }
    if (!u || !p) { tipMsg('账号和密码都要填'); return; }
    try {
      var pwOk = MuseBridge.vaultPut(vaultKeyOf(st, acct), JSON.stringify({ u: u, p: p, origin: siteOrigin(st), host: hostOf(st.siteUrl) }));
      if (pwOk === false) { tipMsg('硬件加密写入失败，请重试'); return; }
    } catch (e) { tipMsg('保存失败'); return; }
    setModeFields('password');
    acct.hasPw = true;
    acct.pwUser = u;
    if (isActiveAcct) { st.hasPw = true; st.pwUser = u; }
    afterSaveAutoLogin('已保存账号密码');
  }
  async function delPwEdit() {
    var st = pwEditingId ? byId(pwEditingId) : null;
    if (!st) { closePwEdit(); return; }
    var acct = (pwEditingAcctId && acctById(st, pwEditingAcctId)) || activeAcctOf(st);
    var isActiveAcct = !!(acct && acct.id === activeAcctOf(st).id);
    if (typeof appConfirm === 'function' && !(await appConfirm('删除本机保存的自动重登密码？之后掉线需手动登录。', { title: '删除保存的密码', okText: '删除', danger: true }))) return;
    if (hasVault()) {
      try { MuseBridge.vaultDel(vaultKeyOf(st, acct)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('07:2079', e); }
    }
    if (acct) {
      acct.hasPw = false;
      delete acct.pwUser;
      if (acct.reloginMode === 'password') acct.reloginMode = '';
    }
    if (isActiveAcct) {
      st.hasPw = false;
      delete st.pwUser;
      if (st.reloginMode === 'password') st.reloginMode = '';
    }
    saveStations();
    closePwEdit();
    renderAll(st.id);
    tipMsg('已删除保存的密码');
  }
  /* v2.4.0 多密钥：弹层里密钥是小列表——每把一行（掩码＋状态＋删除），
     下方输入框＋「添加」再加一把。增删即时落凭据区（与原清除密钥同
     口径：点删除立即生效，不等保存钮）；地址仍走保存钮。
     状态文案（10-B/10-E）：逐把显示最近一次真实可用性＋时间，
     最近一次实际命中的那把尾标「上次生效」；无记录 = 未验证 */
  var _keyShownCap = 30;
  function showMoreKeyList() { _keyShownCap += 30; renderKeyList(); }
  function renderKeyList() {
    var st = keyEditingId ? byId(keyEditingId) : null;
    var box = document.getElementById('kKeyList');
    if (!st || !box) return;
    var cred = getCred(st) || {};
    var keys = keysOf(cred);
    var meta = keyMetaOf(cred);
    var hitIdx = -1, hitAt = -1;
    meta.forEach(function (m, i) {
      if (m && m.state === 'ok' && m.at > hitAt) { hitAt = m.at; hitIdx = i; }
    });
    /* P1 密钥分页：先渲 30 把，点「显示更多」再展开，避免上百把钥一次全渲卡顿 */
    var _shownKeys = keys.slice(0, _keyShownCap);
    box.innerHTML = _shownKeys.map(function (k, i) {
      var m = meta[i];
      /* v2.5.3 分级文案：可用再分「实测可调用 / 已验存在」；
         无 state 的条目（只有自建标记）按未验证呈现 */
      var state = (m && m.state === 'ok')
        ? (keyGradeOf(m) === 'callable' ? '可用 · 实测可调用' : '可用 · 已验存在') + ' · ' + fmtTime(m.at)
        : (m && m.state === 'rejected')
          ? '被拒 · ' + fmtTime(m.at)
          : '未验证';
      if (i === hitIdx) state += ' · 上次生效';
      /* v2.5.3 自建钥标识：确定自建（创建路径落戳）注「App 新
         建」，靠站端命名启发式认出的只注「疑似 App 新建」 */
      if (m && m.app === true) state += ' · App 新建';
      else if (m && m.app === 'suspect') state += ' · 疑似 App 新建';
      return '<div class="kkey-row"><span class="kkey-mask">' + esc(maskKey(k)) +
        '<span class="kkey-state">' + esc(state) + '</span></span>' +
        '<span class="kkey-ops">' +
          '<button type="button" class="kkey-copy" onclick="copyKeyEdit(' + i + ')">复制</button>' +
          '<button type="button" class="kkey-del" onclick="delKeyEdit(' + i + ')">删除</button>' +
        '</span></div>';
    }).join('') + (keys.length > _shownKeys.length
      ? ('<button type="button" class="kkey-more" onclick="showMoreKeyList()">显示更多密钥（剩余 ' + (keys.length - _shownKeys.length) + ' 把）</button>')
      : '');
    var kh = document.getElementById('kKeyHint');
    if (kh) kh.textContent = keys.length ? ('共 ' + keys.length + ' 把 · 第一把优先使用') : '';
    renderAutoKeyRow();
  }
  /* v2.5.0：「自动获取」区只在本站已登录时出现——判据与详情页退出
     按钮同口径（sessionOk 或探针带回的 webToken 任一在位）；未登录
     不显示（详情页引导行已有去登录入口，这里不重复） */
  function renderAutoKeyRow() {
    var row = document.getElementById('kAutoRow');
    if (!row) return;
    var st = keyEditingId ? byId(keyEditingId) : null;
    var cred = st ? (getCred(st) || {}) : {};
    var logged = !!(st && st.webLogin && hasAnyAuth(st, cred));
    row.style.display = logged ? 'flex' : 'none';
    var siteBtn = document.getElementById('kSiteBtn');
    if (siteBtn) siteBtn.style.display = (logged && hasWebBridge()) ? '' : 'none';
    /* v2.5.3：「清理自建钥」只在有待清理标记（替换顶掉了自建
       钥）或本地表里还留着自建钥时露出——删除是写操作，只许
       用户在这里点按触发（cleanupAppKeysManual） */
    var cb = document.getElementById('kCleanupBtn');
    if (cb) {
      var hasApp = keyMetaOf(cred).some(function (m) { return m && m.app; });
      cb.style.display = (logged && st && (st.appCleanupPending || hasApp)) ? '' : 'none';
    }
  }
  /* v2.5.3 自建钥清理（用户点名：App 造的烂摊子自己收）：把站
     端账号里 App 建的钥（固定命名『公益中转』）逐把走家族删除
     API 删掉——New API 系 DELETE /api/token/{id}、Sub2 系
     DELETE /api/v1/keys/{id}（各家令牌 CRUD 的标准删除路
     径）；删成几把、站方回什么原话都如实回报。只删名字对得
     上的，绝不碰用户自己的钥；本地表里若还留着同一把，删成
     功后一并摘除。VoAPI 无删除路径证据，不动、如实报 */
  async function cleanupAppKeys(st) {
    var cred = getCred(st) || {};
    var order = keyFamilyOrder(st);
    var fetcher = stationFetcher(st);
    var deleted = [], failed = [], found = 0;
    for (var fi = 0; fi < order.length; fi++) {
      var fam = order[fi];
      if (fam === 'voapi') continue;
      var lr;
      try { lr = await listKeysViaSession(st, cred, fam); }
      catch (e) { lr = { kind: 'fail' }; }
      if (lr.kind !== 'list') continue;
      var mine = lr.items.filter(function (it) { return it && it.name === '公益中转' && it.id != null; });
      if (!mine.length) continue;
      found += mine.length;
      for (var mi = 0; mi < mine.length; mi++) {
        var it = mine[mi];
        var url, headers;
        if (fam === 'sub2') {
          url = originOf(st.apiHost || st.siteUrl || '') + '/api/v1/keys/' + encodeURIComponent(it.id);
          headers = {};
          if (cred.webToken) headers['Authorization'] = 'Bearer ' + cred.webToken;
        } else {
          url = siteOrigin(st) + '/api/token/' + encodeURIComponent(it.id);
          headers = await newApiKeyHeaders(st, cred, siteOrigin(st), fetcher);
        }
        var dr;
        try { dr = await fetcher(url, { method: 'DELETE', headers: headers }); }
        catch (e) { dr = null; }
        var dj = dr ? parseJsonSafe(dr.text) : null;
        var okDel = !!(dr && dr.ok && !(dj && dj.success === false) && !(dj && dj.code && dj.code !== 0));
        if (okDel) deleted.push(it);
        else failed.push({ it: it, echo: dr ? ('HTTP ' + dr.status + (connErrMsg(dr.text) ? ' · ' + connErrMsg(dr.text) : '')) : '网络错误' });
      }
      break; /* 命中家族即止，与取钥同口径 */
    }
    /* 本地摘除：删成功的钥若还在本地表里，一并去掉（站端已
       没了，留着只会误报可用） */
    if (deleted.length) {
      var c2 = getCred(st) || {};
      var ks = keysOf(c2).slice();
      var ms = keyMetaOf(c2);
      deleted.forEach(function (it) {
        var rk = String((it && it.key) || '').trim();
        var ix = -1;
        if (rk) {
          ix = ks.indexOf(rk);
          if (ix < 0 && rk.indexOf('sk-') !== 0) ix = ks.indexOf('sk-' + rk);
          if (ix < 0 && rk.indexOf('*') >= 0) {
            var tail4 = rk.slice(-4);
            var head4 = rk.slice(0, 4).replace(/^sk-/, '');
            for (var ki = 0; ki < ks.length; ki++) {
              var rawK = ks[ki].replace(/^sk-/, '');
              if (tail4.length === 4 && rawK.slice(-4) === tail4 && (!head4 || rawK.indexOf(head4) === 0)) {
                ix = ki; break;
              }
            }
          }
        }
        if (ix < 0) {
          for (var mi2 = 0; mi2 < ms.length; mi2++) {
            if (ms[mi2] && ms[mi2].app) { ix = mi2; break; }
          }
        }
        if (ix >= 0) { ks.splice(ix, 1); ms.splice(ix, 1); }
      });
      c2.keys = ks;
      c2.keyMeta = ms;
      delete c2.apiKey;
      setCred(st, c2);
      st.hasCred = computeHasCred(st);
    }
    if (!failed.length && found && deleted.length === found) st.appCleanupPending = undefined;
    saveStations();
    return { found: found, deleted: deleted.length, failed: failed };
  }
  async function cleanupAppKeysManual() {
    var st = keyEditingId ? byId(keyEditingId) : null;
    if (!st || autoKeyBusy) return;
    /* P1 删钥确认：站端删除不可恢复，先确认 */
    if (typeof appConfirm === 'function' && !(await appConfirm('将删除站端账号里 App 新建的密钥（名为「公益中转」），站端删除不可恢复。', { title: '清理自建钥', okText: '删除', danger: true }))) return;
    autoKeyBusy = true;
    var msg = document.getElementById('kAutoMsg');
    if (msg) msg.textContent = '正在清理 App 新建的密钥…';
    try {
      var r = await cleanupAppKeys(st);
      if (!r.found) {
        if (msg) msg.textContent = '站里没找到 App 新建的密钥';
      } else if (!r.failed.length) {
        if (msg) msg.textContent = '已清理自建钥 ' + r.deleted + ' 把（站端已删除）';
        tipMsg('自建钥已清理');
      } else {
        if (msg) msg.textContent = '清理了 ' + r.deleted + ' 把，' + r.failed.length +
          ' 把没删掉 · ' + (r.failed[0] ? r.failed[0].echo : '');
      }
    } catch (e) {
      if (msg) msg.textContent = '清理没成功 · 网络错误';
    }
    autoKeyBusy = false;
    renderKeyList();
    syncStationBgUi(st.id);
  }
  function addKeyEdit() {
    var st = keyEditingId ? byId(keyEditingId) : null;
    if (!st) return;
    var nk = document.getElementById('kKey').value.trim();
    if (!nk) { tipMsg('先粘贴密钥'); return; }
    var cred = getCred(st) || {};
    var keys = keysOf(cred).slice();
    if (keys.indexOf(nk) >= 0) {
      document.getElementById('kKey').value = '';
      tipMsg('这把已存了');
      return;
    }
    var meta = keyMetaOf(cred);
    keys.push(nk);
    meta.push(null);
    cred.keys = keys;
    cred.keyMeta = meta;
    delete cred.apiKey;
    setCred(st, cred);
    document.getElementById('kKey').value = '';
    st.hasCred = computeHasCred(st);
    if (typeof clearStationBreakers === 'function') clearStationBreakers(st.id);
    saveStations();
    renderKeyList();
    renderAll(st.id);
    tipMsg('已添加');
  }
  async function delKeyEdit(i) {
    var st = keyEditingId ? byId(keyEditingId) : null;
    if (!st) return;
    var cred = getCred(st) || {};
    var keys = keysOf(cred).slice();
    if (i < 0 || i >= keys.length) return;
    /* P1 删钥确认：删的是本地保存的密钥，误删要重新去站里取 */
    if (typeof appConfirm === 'function' && !(await appConfirm('删除这把密钥（…' + keyTail(keys[i]) + '）？只删本机保存，不影响站端。', { title: '删除密钥', okText: '删除', danger: true }))) return;
    cred = getCred(st) || {};
    keys = keysOf(cred).slice();
    if (i < 0 || i >= keys.length) return;
    var meta = keyMetaOf(cred);
    keys.splice(i, 1);
    meta.splice(i, 1);
    cred.keys = keys;
    cred.keyMeta = meta;
    delete cred.apiKey;
    if (!keys.length) delete cred.connSummary;
    setCred(st, cred);
    if (i === 0) st.models = null;
    st.hasCred = computeHasCred(st);
    if (typeof clearStationBreakers === 'function') clearStationBreakers(st.id);
    saveStations();
    renderKeyList();
    syncStationBgUi(st.id);
    tipMsg(keys.length ? '已删除' : '密钥已清除');
  }
  function saveKeyEdit() {
    var st = keyEditingId ? byId(keyEditingId) : null;
    if (!st) { closeKeyEdit(); return; }
    var oldEffBase = effApiBase(st);
    var base = document.getElementById('kBase').value.trim().replace(/\/+$/, '');
    if (base && !/^https?:\/\//i.test(base)) base = 'https://' + base;
    base = apiBaseNorm(base); /* v2.5.2：http 升 https＋深链归一（源＋裸版本段）；下方 apiHost 同步自 base、随之升级 */
    st.apiBase = base || null;
    /* apiHost 与 apiBase 同源（Sub2 读数走 apiHost）：只在本站原本就
       有 apiHost 时随新地址同步（去掉尾部 /v1），不给没有的站凭空造；
       地址被清空时 apiHost 保持原样，不擅自改指 */
    if (st.apiHost && base) st.apiHost = originOf(base);
    /* v2.4.0 互补（Q-C1）：有效地址真变了，旧地址学到的三样缓存全部
       作废——模型名单（st.models）、命中的端点形状（st.probeShape）、
       命中的客户端身份（st.probeUa）。不清的话换站后会拿旧名单测新
       地址、拿旧形状/旧身份打新站（probeUa 还没有自纠正保险）；
       与 clearStationSession 清「记忆型」字段是同一条纪律 */
    if (effApiBase(st) !== oldEffBase) {
      resetStationSourceCaches(st, false);
    }
    /* 输入框里留了新钥而没点「添加」就直接保存：同样收下（追加到
       列表末尾，重复的不收）；留空 = 不动密钥 */
    var nk = document.getElementById('kKey').value.trim();
    if (nk) {
      var cred = getCred(st) || {};
      var keys = keysOf(cred).slice();
      if (keys.indexOf(nk) < 0) {
        var meta = keyMetaOf(cred);
        keys.push(nk);
        meta.push(null);
        cred.keys = keys;
        cred.keyMeta = meta;
        delete cred.apiKey;
        setCred(st, cred);
      }
    }
    if (originOf(oldEffBase) && base && originOf(base)!==originOf(oldEffBase) && !nk) { var _oc=getCred(st)||{}; _oc.keys=[]; _oc.keyMeta=[]; delete _oc.apiKey; setCred(st,_oc); }
    st.hasCred = computeHasCred(st);
    saveStations();
    window._keyEditSnap=null;
    closeKeyEdit();
    renderAll(st.id);
    /* v2.4.0 去重：保存成功文案与编辑表单统一为「已保存」一句
       （刷新态由站点的「更新中」标签可视，不在 tip 里再说一遍） */
    tipMsg('已保存');
    /* 保存后自动刷新本站（独立 runner，不强行抢切用户当前浏览页面） */
    var savedId = st.id, savedAcct = activeAcctOf(st);
    var vstK = makeAcctRunner(st, savedAcct);
    vstK.state = 'loading';
    commitAcctRunner(vstK);
    syncDetailInPlace(savedId);
    syncOverviewInPlace(true);
    refreshStation(vstK).then(function () {
      if (!byId(savedId)) return;
      commitAcctRunner(vstK);
      syncDetailInPlace(savedId);
      syncOverviewInPlace(true);
      syncToolsBodyInPlace();
      autoAdaptStationHeadersSilently(savedId, !!(nk || effApiBase(byId(savedId)) !== oldEffBase));
    }).catch(function (eSw) { typeof diagSwallow === 'function' && diagSwallow('07:2378', eSw); });
  }

  /* ---------- v2.5.2 同地址站软提示 ---------- */
  var dupBypass = false;
  var dupTargetId = null;
  var pendingDupClearOAuth = false;
  function showDupStationPop(st) {
    dupTargetId = st.id;
    var dupCo0 = document.getElementById('dupClearOAuth');
    if (dupCo0) dupCo0.checked = false;
    var tkDup = (formType === 'newapi' && document.getElementById('fToken')) ? document.getElementById('fToken').value.trim() : '';
    var akDup = (formType === 'apikey' && document.getElementById('fApiKey')) ? document.getElementById('fApiKey').value.trim() : '';
    var canMerge = !!(tkDup || akDup);
    var mergeBtn = document.getElementById('dupMergeCredBtn');
    var addAcctBtn = document.getElementById('dupAddAcctBtn');
    if (mergeBtn) {
      mergeBtn.style.display = canMerge ? '' : 'none';
      mergeBtn.textContent = '合并绑定到「' + st.name + '」（保留原登录态）';
    }
    if (addAcctBtn) addAcctBtn.classList.toggle('primary', !canMerge);
    document.getElementById('dupText').textContent = canMerge
      ? ('「' + st.name + '」已在列表中。可直接将此' + (tkDup ? '访问令牌' : ' API 密钥') + '无损叠加绑定到原站当前账号（保留原网页登录态不掉线），或添加为该站的新账号。')
      : ('「' + st.name + '」已经在列表里了，地址相同。添加新账号登录时会自动清除原账号的站点登录态。');
    openSheet2('dup');
  }
  function mergeDupCredToStation() {
    var id = dupTargetId;
    var st = id ? byId(id) : null;
    if (!st) { closeDupPop(); return; }
    var tk = (formType === 'newapi' && document.getElementById('fToken')) ? document.getElementById('fToken').value.trim() : '';
    var uid = (formType === 'newapi' && document.getElementById('fUserId')) ? document.getElementById('fUserId').value.trim() : '';
    var ak = (formType === 'apikey' && document.getElementById('fApiKey')) ? document.getElementById('fApiKey').value.trim() : '';
    if ((tk && /[\s\r\n\x00-\x1f]/.test(tk)) || (ak && /[\s\r\n\x00-\x1f]/.test(ak))) {
      tipMsg('令牌或 API 密钥不能包含空格或换行，请检查后重试', 3800, 'warn');
      return;
    }
    if (tk && /^sk-[a-zA-Z0-9_-]{12,}$/.test(tk)) {
      tipMsg('检测到 sk- 开头模型 API 密钥，请前往详情页「密钥与地址」添加，此处仅填系统访问令牌', 4200, 'warn');
      return;
    }
    if (!tk && !ak) { closeDupPop(); return; }
    var cred = getCred(st) || {};
    if (tk) {
      cred.token = tk;
      delete cred.tokenAuto;
      delete cred.sysTokenUnsupported;
      if (uid) cred.userId = uid;
      else if (!cred.userId && cred.webUserId) cred.userId = String(cred.webUserId);
    }
    if (ak) {
      var exKs = keysOf(cred);
      if (exKs.indexOf(ak) < 0) { cred.keys = [ak].concat(exKs); delete cred.apiKey; }
    }
    setCred(st, cred);
    st.hasCred = computeHasCred(st);
    saveStations('now');
    closeDupPop();
    closeEdit();
    if (manageMode) toggleManage();
    var idx = stationIndexById(st.id);
    renderAll(st.id);
    if (idx >= 0 && current !== idx + 1) goPage(idx + 1);
    tipMsg('✓ 已无损叠加绑定到「' + st.name + '」· 原登录态已保留', 3200, 'ok');
    refreshOne(st.id);
  }
  function closeDupPop() { closeSheet2('dup'); }
  function addDupAnyway() {
    var dupCo1 = document.getElementById('dupClearOAuth');
    pendingDupClearOAuth = !!(dupCo1 && dupCo1.checked);
    dupBypass = true;
    closeDupPop();
    saveStation();
  }
  function gotoDupStation() {
    var id = dupTargetId;
    closeDupPop();
    closeEdit();
    if (manageMode) toggleManage();
    var idx = stationIndexById(id);
    if (idx >= 0) goPage(idx + 1);
  }

  /* ---------- 删除站点 ---------- */
  var deletingId = null;
  function askDelete(id) {
    var st = byId(id);
    if (!st) return;
    deletingId = id;
    document.getElementById('confirmText').textContent =
      '将删除「' + st.name + '」，它保存在本机的凭据也会一并清除。';
    openSheet2('confirm');
  }
  function closeConfirm() { closeSheet2('confirm'); }
  function doDelete() {
    var id = deletingId; deletingId = null; closeConfirm(); if (!id) return false;
    var delSt = byId(id), prevStations = stations.slice();
    stations = stations.filter(function (st) { return st.id !== id; });
    if (!saveStations('now')) { stations = prevStations; renderAll(null, !manageMode); tipMsg('删除失败 · 本地存储写入失败，请重试'); return false; }
    if (delSt && typeof splitAndStoreStationCustomHeaders === 'function') {
      try { splitAndStoreStationCustomHeaders(delSt, null); } catch (eDelH) { typeof diagSwallow === 'function' && diagSwallow('07:empty', eDelH); }
    }
    if (typeof syncGatewayRoutesNow === 'function') {
      try { syncGatewayRoutesNow(); } catch (eDelGw) { typeof diagSwallow === 'function' && diagSwallow('07:empty', eDelGw); }
    }
    if (delSt) {
      ensureAccounts(delSt).forEach(function (a) {
        if (typeof clearAcctLoginFaults === 'function') clearAcctLoginFaults(delSt, a);
        if (typeof clearAcctCheckinDays === 'function') clearAcctCheckinDays(delSt, a);
        var dak = acctKeyOf(delSt, a);
        delete connSingles[dak]; delete detailConnProgs[dak]; delete refreshOnes[dak]; delete ckSingles[dak];
        delete autoKeyTried[dak]; delete lastAutoKeyFail[dak]; delete probeHitsByStation[dak]; delete mergeUserByStation[dak];
        if (ckBatch && ckBatch.per && !ckBatch.running) delete ckBatch.per[dak];
        writeCredTombstone(delSt, a);
        try { Store.del(credKeyOf(delSt, a)); } catch (eDel) { typeof diagSwallow === 'function' && diagSwallow('07:doDelete:cred', eDel); }
        if (hasVault()) { try { MuseBridge.vaultDel(vaultKeyOf(delSt, a)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('07:2434', e); } }
        if (window.MuseBridge && typeof MuseBridge.deleteAccountProfile === 'function') {
          try { MuseBridge.deleteAccountProfile(dak); } catch (eDelProf2) { typeof diagSwallow === 'function' && diagSwallow('07:delProf2', eDelProf2); }
        }
        if (window.MuseBridge && typeof MuseBridge.acctSessionClear === 'function') {
          try { MuseBridge.acctSessionClear(siteOrigin(delSt), dak); } catch (eD1) { typeof diagSwallow === 'function' && diagSwallow('07:2436', eD1); }
          var apiHostOrgDel = delSt.apiHost ? originOf(delSt.apiHost) : '';
          if (apiHostOrgDel && apiHostOrgDel !== siteOrigin(delSt)) { try { MuseBridge.acctSessionClear(apiHostOrgDel, dak); } catch (eD2) { typeof diagSwallow === 'function' && diagSwallow('07:2438', eD2); } }
          var apiBaseOrgDel = delSt.apiBase ? originOf(upHttps(delSt.apiBase)) : '';
          if (apiBaseOrgDel && apiBaseOrgDel !== siteOrigin(delSt) && apiBaseOrgDel !== apiHostOrgDel) { try { MuseBridge.acctSessionClear(apiBaseOrgDel, dak); } catch (eD2b) { typeof diagSwallow === 'function' && diagSwallow('07:2440', eD2b); } }
        }
        if (window.MuseBridge && typeof MuseBridge.acctLsClear === 'function') {
          try { MuseBridge.acctLsClear(siteOrigin(delSt), dak); } catch (eD3) { typeof diagSwallow === 'function' && diagSwallow('07:2443', eD3); }
          [delSt.apiHost, delSt.apiBase, delSt.webUrl].forEach(function (u) {
            var o = u ? originOf(upHttps(u)) : '';
            if (o && o !== siteOrigin(delSt)) { try { MuseBridge.acctLsClear(o, dak); } catch (eD4) { typeof diagSwallow === 'function' && diagSwallow('07:2446', eD4); } }
          });
        }
        if (typeof clearNativeAcctSessionAllOrigins === 'function') { try { clearNativeAcctSessionAllOrigins(delSt, dak); } catch (eD5) { typeof diagSwallow === 'function' && diagSwallow('07:2449', eD5); } }
      });
    } else { try { Store.del('cred_' + id); } catch (eDel0) { typeof diagSwallow === 'function' && diagSwallow('07:2451', eDel0); } }
    if (connBatch && !connBatch.running && Array.isArray(connBatch.entries)) {
      connBatch.entries = connBatch.entries.filter(function (e) { return !(e && e.st && e.st.id === id); });
      connBatch.total = connBatch.entries.filter(function (e) { return e && e.phase !== 'head'; }).length;
    }
    if (editingManageId === id) editingManageId = null;
    if (typeof clearNodeLatencyFor === 'function') clearNodeLatencyFor(id);
    renderAll(null, !manageMode);
    tipMsg('已删除');
    return true;
  }

  /* ---------- 改名（沿用 v2.0 弹层，落到站点 name 并随清单持久化） ---------- */
  var renameId = null;
  var renameOpen = false;
  function openRename(idOrIdx) {
    var st = typeof idOrIdx === 'string' ? byId(idOrIdx) : stations[idOrIdx - 1];
    if (!st) return;
    renameId = st.id;
    renameOpen = true;
    var inp = document.getElementById('renameInput');
    inp.value = st.name;
    document.getElementById('renameBackdrop').classList.add('open');
    document.getElementById('renameSheet').classList.add('open');
    layerPush('rename');
    try { inp.focus(); inp.select(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('07:2476', e); }
  }
  function closeRename() {
    renameOpen = false;
    renameId = null;
    document.getElementById('renameBackdrop').classList.remove('open');
    document.getElementById('renameSheet').classList.remove('open');
    layerPop('rename');
  }
  function saveRename() {
    if (!renameId) { closeRename(); return; }
    var v = document.getElementById('renameInput').value.trim();
    var st = byId(renameId);
    if (st && v) {
      st.name = v;
      saveStations();
      renderAll(renameId);
    }
    closeRename();
  }
  function restoreName() {
    if (!renameId) { closeRename(); return; }
    var st = byId(renameId);
    if (st) {
      st.name = st.defName;
      saveStations();
      renderAll(renameId);
    }
    closeRename();
  }

  var toastTimer = null;
  var toastRaf = null;
  var toastHideAt = 0;
  function hideToast() {
    if (toastRaf) { cancelAnimationFrame(toastRaf); toastRaf = null; }
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
    toastHideAt = 0;
    var t = document.getElementById('toast');
    if (t) t.classList.remove('show');
  }
  /* v4.0.86 toast 状态与图标/颜色对应：成功 ✓ 绿、失败 ✕ 红、
     警告 ⚠ 黄、信息 i 蓝、进行中 … 蓝。调用点可显式传 type
     （'ok'/'err'/'warn'/'info'）定型，不传则按文案语义判定；
     文案自带的状态字形（✓/✕/⚠ 等）会被剥掉只留一个图标，
     避免「已保存 · 掉线时将自动重登」因含「掉线」误判失败。 */
  function tipMsg(msg, dur, type) {
    var t = document.getElementById('toast');
    if (!t) {
      if (window.AndroidBridge && typeof AndroidBridge.showTip === 'function') {
        try { AndroidBridge.showTip(msg); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('07:2526', e); }
      }
      return;
    }
    if (toastRaf) { cancelAnimationFrame(toastRaf); toastRaf = null; }
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
    var tx = document.getElementById('toastText');
    var dot = document.getElementById('toastDot');
    var msgStr = String(msg == null ? '' : msg);
    var glyphHint = '';
    var glyphM = msgStr.match(/^\s*(✓|✔|✕|✗|✘|⚠︎?|✦|🛑)\s*/);
    if (glyphM) {
      glyphHint = (glyphM[1] === '✓' || glyphM[1] === '✔') ? 'ok'
        : (glyphM[1].indexOf('⚠') === 0 ? 'warn' : (glyphM[1] === '✦' ? '' : 'err'));
      msgStr = msgStr.slice(glyphM[0].length);
    }
    if (tx) tx.textContent = msgStr; else t.textContent = msgStr;
    var kind = (type === 'ok' || type === 'err' || type === 'warn' || type === 'info') ? type : '';
    if (!kind) {
      if (glyphHint === 'ok' && msgStr.indexOf('⚠') < 0) {
        kind = 'ok';
      } else {
        var isProg = /正在|检测中|刷新中|签到中|拉取中|获取中|重登中|同步中|加载中|处理中|准备中|等待/.test(msgStr)
          && !/已完成|完成 ·|成功|失败/.test(msgStr);
        /* 条件/未来语境里的「掉线」不是失败（如掉线时将自动重登、
           已开启掉线自动登录）；真掉线文案是已掉线/掉线了/登录失效 */
        var isErr = !isProg && /不通|失败|报错|被拒|异常|错误|无效|崩溃|超时|已掉线|掉线了|登录已失效|登录失效|数据损坏且无|保存失败/.test(msgStr);
        var isWarn = !isProg && !isErr && (glyphHint === 'warn' || /当前离线|未成功|没成功|未完成|没完成|未确认|未检测到|未进账|未通过|未授予|未登录|未识别|未找到|未重复写入|已停止|已取消|已跳过|跳过|已关闭签到|已关签到|先登录|需手动|需本人|需你本人|拦截|已阻止|安全拦截|暂无|暂未|仍未|仍有|尚未|还没|不能为空|格式不正确|格式有误|格式应为|不支持|不存在|无法|缺少|至少|最多|卡住|稍等|请先|请填|请选|请输|请在|请完成|请等|请手动|请换|请重试|请检查|请粘贴|请设置|请开启|已达.*确认阀|已发起|不兼容|为空|数据损坏/.test(msgStr));
        var isOk = !isProg && !isErr && !isWarn && (glyphHint === 'ok' || /登录态有效|已重登|今日已领|页面显示已领|已到账|签到已确认|可触发|实测可用|已设为|已切回|已锁定|已保活|已就绪|已保存|已复制|已删除|已开启|已关闭|已导入|已导出|已恢复|已新建|已挂载|已指定|已同步|已获取|已退出|已移除|已加入|已移出|已置顶|已派发|已触发|已填入|已存入|已写入|已附加|已启用|已采用|已重命名|已撤回|已取回|已添加|已切换|已清除|已清空|已更新|已完成|已刷新|已签到|已读取|已记住|已选中|已绑定|已拉取|已自动|已重新开启|已打开|已发送|已将|已按|已手动|已存档|已分叉|已隔离|已清理|清理了|成功|完成|正常|可签|连通|已是最新|已齐全/.test(msgStr));
        kind = isProg ? 'info' : (isErr ? 'err' : (isWarn ? 'warn' : (isOk ? 'ok' : (glyphHint || 'info'))));
        if (isProg) kind = 'prog';
      }
    }
    var tCls = kind === 'err' ? 't-err' : (kind === 'warn' ? 't-warn' : (kind === 'ok' ? 't-ok' : 't-info'));
    var wasShow = t.classList.contains('show');
    t.className = tCls + (wasShow ? ' show' : '');
    if (dot) {
      var icoMap = {
        ok: '<svg class="toast-svg is-ok" viewBox="0 0 20 20" fill="none"><path d="M5 10.5L8.4 13.8L15.2 6.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
        err: '<svg class="toast-svg is-err" viewBox="0 0 20 20" fill="none"><path d="M6.2 6.2L13.8 13.8M13.8 6.2L6.2 13.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
        warn: '<svg class="toast-svg is-warn" viewBox="0 0 20 20" fill="none"><path d="M10 6.2V10.6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="10" cy="13.8" r="1.2" fill="currentColor"/></svg>',
        prog: '<svg class="toast-svg is-prog" viewBox="0 0 20 20" fill="none"><circle cx="10" cy="10" r="6.8" stroke="currentColor" stroke-opacity="0.26" stroke-width="2.1"/><path d="M10 3.2A6.8 6.8 0 0 1 16.8 10" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle class="toast-core" cx="10" cy="10" r="2" fill="currentColor"/></svg>',
        info: '<svg class="toast-svg is-info" viewBox="0 0 20 20" fill="none"><path d="M10 4.2L11.4 8.6L15.8 10L11.4 11.4L10 15.8L8.6 11.4L4.2 10L8.6 8.6L10 4.2Z" fill="currentColor"/></svg>'
      };
      dot.className = 'toast-dot td-' + kind;
      dot.innerHTML = icoMap[kind] || icoMap.info;
    }
    var ms = (typeof dur === 'number' && dur > 0) ? dur : 2400;
    toastHideAt = Date.now() + ms;
    toastTimer = setTimeout(hideToast, ms);
    if (!t.classList.contains('show')) {
      toastRaf = requestAnimationFrame(function () {
        toastRaf = null;
        if (!toastHideAt || Date.now() >= toastHideAt) return;
        t.classList.add('show');
      });
    }
  }
  /* ================================================================
     v3.9.28 精简导航与外观引擎（动画稳定性加固）
     ================================================================ */
  function safeAnimate(el, frames, opts) {
    if (!el || typeof el.animate !== 'function') return null;
    try { return el.animate(frames, opts); } catch (e) { return null; }
  }
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

