  /* ============================================================================
     v4.0.39 全量引擎（含 v4.0.38 全功能 + AI画图深度修复 + 提示词自动识别比例 + 画板增强）：
     1. AI 画图（自动拉目录 + 广谱画图模型识别 + 手动指定画图模型 + 提示词自动比例识别 +
        三协议自愈 [/images/generations / /chat/completions / Gemini :generateContent] +
        图生图参考图传递 + 原图落盘防 localStorage 爆仓）
     2. 内置 HTML5 Canvas 手绘/截图标注画板（粗细切换 + 原生选底图 + touchcancel 修复 + 一键草图生图）
     3. 双模型同题对比（PK 测速模式 + 一键采用回答继续）
     4. 自定义角色与常用提示词库（持久化 CRUD + 一键恢复默认）
     5. 语音转文字（RecognizerIntent）& 气泡一键朗读（TextToSpeech）
     6. 客户端配置一键导出（Claude Code/Codex CLI、curl、通用 JSON + 敏感鉴权）
     7. 模型费率倍率查询（/api/pricing）+ 自动选模三档策略 + 真实速度 tok/s 监控
     8. 签到收益近 7 天 / 30 天纯 SVG 柱状趋势图
     ============================================================================ */

  var CHAT_PROMPTS_LS = 'relayChatPrompts_v1';
  var MODEL_PRICING_LS = 'relayModelPricing_v1';
  var MODEL_SPEED_LS = 'relayModelSpeed_v1';

  /* v4.0.77：画图模式按会话隔离（sess.drawMode 随会话持久化），不再全局跟随 */
  function sessDrawMode() { var s = activeChatSess(); return !!(s && s.drawMode); }
  function setSessDrawMode(v) { var s = activeChatSess(); if (s) { s.drawMode = !!v; saveChatSessions(); } }
  var CHAT_DRAW_RATIOS = ['auto', '1:1', '16:9', '9:16', '3:4', '4:3', '2:3', '3:2'];
  var _chatSpeakingMsgIdx = -1;
  var _chatSpeakingSessId = '';
  var _ckLedgerChartDays = 7;
  var _exportCfgState = { stId: '', tab: 'cli' };
  var _editingPromptIdx = -1;

  var DEFAULT_CHAT_PROMPTS = [
    { id: 'p_debug', title: '🔧 排错', content: '请帮我排查以下报错，定位根因并给出最小改动修复方案：\n\n', isRole: false },
    { id: 'p_review', title: '🔍 代码审查', content: '请对以下代码做专业代码审查（重点看并发竞态、边界漏洞、安全隐患与性能瓶颈）：\n\n', isRole: false },
    { id: 'p_translate', title: '🌐 翻译', content: '请将以下内容精准翻译为自然流畅的中文（保留技术术语与代码块）：\n\n', isRole: false },
    { id: 'p_rewrite', title: '✍️ 改写润色', content: '请帮我优化改写以下文本，使其更精炼、清晰、有说服力：\n\n', isRole: false }
  ];
  var chatCustomPrompts = [];
  function loadChatPrompts() {
    try {
      var raw = localStorage.getItem(CHAT_PROMPTS_LS);
      if (raw) {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr) && arr.length) { chatCustomPrompts = arr; return; }
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:43', e); }
    chatCustomPrompts = DEFAULT_CHAT_PROMPTS.map(function (x) { return Object.assign({}, x); });
  }
  function saveChatPrompts() {
    try { localStorage.setItem(CHAT_PROMPTS_LS, JSON.stringify(chatCustomPrompts)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:47', e); }
  }
  loadChatPrompts();

  function renderChatPresetRow() {
    var row = document.getElementById('chatPresetRow');
    if (!row) return;
    row.innerHTML = chatCustomPrompts.map(function (p, i) {
      return '<button type="button" class="chat-preset-chip" onclick="useCustomChatPrompt(' + i + ')">' + esc(p.title || '提示词') + '</button>';
    }).join('') + '<button type="button" class="chat-preset-chip manage" onclick="openChatPromptsOverlay()">⚙ 提示词</button>';
  }
  function useCustomChatPrompt(idx) {
    var p = chatCustomPrompts[idx]; if (!p) return;
    if (p.isRole) {
      chatCfg.sysPrompt = p.content || '';
      saveChatCfgOnly();
      tipMsg('✓ 已切换角色：' + (p.title || '自定义角色'));
      return;
    }
    fillChatPrompt(p.content || '');
  }
  function openChatPromptsOverlay() {
    _editingPromptIdx = -1;
    syncPromptFormUi();
    renderChatPromptsList();
    var ov = document.getElementById('chatPromptsOverlay');
    ov.classList.add('open');
    layerPush('chatPrompts');
    staggerModalRows(ov, '.prompt-lib-item');
  }
  function closeChatPromptsOverlay() {
    document.getElementById('chatPromptsOverlay').classList.remove('open');
    layerPop('chatPrompts');
  }
  function syncPromptFormUi() {
    var tEl = document.getElementById('promptFormTitle');
    var ti = document.getElementById('promptTitleInput');
    var ci = document.getElementById('promptContentInput');
    var ri = document.getElementById('promptIsRoleChk');
    var sb = document.getElementById('promptSaveBtn');
    var cb = document.getElementById('promptCancelEditBtn');
    if (_editingPromptIdx >= 0 && chatCustomPrompts[_editingPromptIdx]) {
      var p = chatCustomPrompts[_editingPromptIdx];
      if (tEl) tEl.textContent = '编辑提示词 / 角色';
      if (ti) ti.value = p.title || '';
      if (ci) ci.value = p.content || '';
      if (ri) ri.checked = !!p.isRole;
      if (sb) sb.textContent = '更新保存';
      if (cb) cb.style.display = '';
    } else {
      if (tEl) tEl.textContent = '新增提示词 / 角色';
      if (ti) ti.value = '';
      if (ci) ci.value = '';
      if (ri) ri.checked = false;
      if (sb) sb.textContent = '保存提示词';
      if (cb) cb.style.display = 'none';
    }
  }
  function renderChatPromptsList() {
    var el = document.getElementById('chatPromptsList'); if (!el) return;
    if (!chatCustomPrompts.length) {
      el.innerHTML = '<div class="mo-empty">暂无自定义提示词</div>';
      return;
    }
    el.innerHTML = chatCustomPrompts.map(function (p, i) {
      var roleTag = p.isRole ? '<span class="mo-tag ok"> · 角色</span>' : '';
      return '<div class="prompt-lib-item">' +
        '<div class="prompt-lib-main" onclick="useCustomChatPrompt(' + i + ');closeChatPromptsOverlay()">' +
          '<div class="prompt-lib-t">' + esc(p.title || '未命名') + roleTag + '</div>' +
          '<div class="prompt-lib-s">' + esc(String(p.content || '').replace(/\s+/g, ' ').slice(0, 64)) + '</div>' +
        '</div>' +
        '<div class="mo-ops">' +
          '<button type="button" class="mini-act" onclick="editChatPromptItem(' + i + ')">编辑</button>' +
          '<button type="button" class="mini-act" onclick="deleteChatPromptItem(' + i + ')">删</button>' +
        '</div></div>';
    }).join('');
  }
  function editChatPromptItem(idx) {
    if (!chatCustomPrompts[idx]) return;
    _editingPromptIdx = idx;
    syncPromptFormUi();
  }
  function cancelEditChatPrompt() {
    _editingPromptIdx = -1;
    syncPromptFormUi();
  }
  function saveChatPromptItem() {
    var title = (document.getElementById('promptTitleInput').value || '').trim();
    var content = (document.getElementById('promptContentInput').value || '').trim();
    var isRole = !!document.getElementById('promptIsRoleChk').checked;
    if (!title || !content) { tipMsg('请填写提示词名称和内容'); return; }
    if (_editingPromptIdx >= 0 && chatCustomPrompts[_editingPromptIdx]) {
      chatCustomPrompts[_editingPromptIdx] = Object.assign({}, chatCustomPrompts[_editingPromptIdx], { title: title, content: content, isRole: isRole });
      _editingPromptIdx = -1;
      tipMsg('✓ 已更新提示词');
    } else {
      chatCustomPrompts.push({ id: genUniqueId('pr'), title: title, content: content, isRole: isRole });
      tipMsg('✓ 已添加到提示词库');
    }
    saveChatPrompts(); syncPromptFormUi(); renderChatPromptsList(); renderChatPresetRow();
  }
  async function deleteChatPromptItem(idx) {
    if (idx < 0 || idx >= chatCustomPrompts.length) return;
    var pItem = chatCustomPrompts[idx];
    if (!(await appConfirm('', { title: '删除提示词「' + String((pItem && pItem.title) || '未命名').slice(0, 24) + '」？', okText: '删除', danger: true }))) return;
    chatCustomPrompts.splice(idx, 1);
    if (_editingPromptIdx === idx) _editingPromptIdx = -1;
    saveChatPrompts(); syncPromptFormUi(); renderChatPromptsList(); renderChatPresetRow();
    tipMsg('已删除提示词');
  }
  function resetDefaultChatPrompts() {
    chatCustomPrompts = DEFAULT_CHAT_PROMPTS.map(function (x) { return Object.assign({}, x); });
    _editingPromptIdx = -1;
    saveChatPrompts(); syncPromptFormUi(); renderChatPromptsList(); renderChatPresetRow();
    tipMsg('✓ 已恢复默认提示词库');
  }

  /* ---------- 模型费率倍率缓存 + 真实速度（tok/s）滚动表 + 三档自动选模策略 ---------- */
  var modelPricingCache = {};
  var modelSpeedStats = {};
  try {
    var _mpDb = (window.MirrorDb && typeof window.MirrorDb.hydrateModelPricing === 'function') ? window.MirrorDb.hydrateModelPricing() : null;
    modelPricingCache = _mpDb || JSON.parse(localStorage.getItem(MODEL_PRICING_LS) || '{}') || {};
  } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:170', e); }
  try { modelSpeedStats = JSON.parse(localStorage.getItem(MODEL_SPEED_LS) || '{}') || {}; } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:171', e); }
  function saveModelPricingCache() {
    if (window.MirrorDb) window.MirrorDb.syncTelemetryAsync({ modelPricing: modelPricingCache });
    if (!(window.MirrorDb && typeof window.MirrorDb.isSqliteOnly === 'function' && window.MirrorDb.isSqliteOnly())) {
      try { localStorage.setItem(MODEL_PRICING_LS, JSON.stringify(modelPricingCache)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:175', e); }
    }
  }
  function saveModelSpeedStats() { try { localStorage.setItem(MODEL_SPEED_LS, JSON.stringify(modelSpeedStats)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:178', e); } if (window.MirrorDb) window.MirrorDb.putKvAsync(MODEL_SPEED_LS, JSON.stringify(modelSpeedStats)); }

  /* P1-22: 倍率缓存带时间戳，超 24h 视为过期：标签标「旧」、选模降权、
     并静默自动刷新（10 分钟节流，失败不打扰）。旧格式缓存无时间戳按过期处理。 */
  var PRICING_CACHE_TTL_MS = 24 * 3600 * 1000;
  var _pricingAutoPullAt = 0;
  function pricingCacheEntry(stId) {
    var raw = modelPricingCache[stId];
    if (!raw || typeof raw !== 'object') return null;
    if (raw.__models && typeof raw.__models === 'object') return { models: raw.__models, at: Number(raw.__at) || 0 };
    return { models: raw, at: 0 };
  }
  function pricingCacheStale(stId) {
    var e = pricingCacheEntry(stId);
    if (!e) return true;
    return !e.at || (Date.now() - e.at) > PRICING_CACHE_TTL_MS;
  }
  function maybeAutoRefreshPricing(stId) {
    if (!pricingCacheStale(stId)) return;
    if (_pricingPulling) return;
    if (Date.now() - _pricingAutoPullAt < 10 * 60 * 1000) return;
    _pricingAutoPullAt = Date.now();
    setTimeout(function () { try { pullAllStationsPricing({ silent: true }); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:200', e); } }, 0);
  }
  function getModelPriceInfo(stId, model) {
    var e = pricingCacheEntry(stId);
    if (!e) return null;
    var info = e.models[model] || e.models[String(model || '').toLowerCase()] || null;
    if (!info) return null;
    return Object.assign({}, info, { _cacheAt: e.at, _stale: pricingCacheStale(stId) });
  }
  function formatModelPriceTagHtml(stId, model) {
    var p = getModelPriceInfo(stId, model);
    if (!p) return '';
    maybeAutoRefreshPricing(stId);
    var staleSuffix = p._stale ? '（旧）' : '';
    var cacheNote = p._cacheAt ? ('倍率缓存于 ' + new Date(p._cacheAt).toLocaleString() + (p._stale ? '，已过期正在自动刷新' : '')) : '倍率缓存时间未知，已过期正在自动刷新';
    if (p.free) return '<span class="mo-tag free" title="' + esc('站方标价免费；' + cacheNote) + '"> · 免费' + staleSuffix + '</span>';
    if (p.perCall) {
      /* P1-22: 按次价币种按站展示（fmtMoney 走该站 dispCur），不写死 $ */
      var stObj = byId(stId);
      var priceTxt = (p.price != null && isFinite(p.price) && stObj) ? (fmtMoney(stObj, p.price, 3) + '/次') : (p.label || '按次');
      return '<span class="mo-tag price" title="' + esc('按次价（币种按该站），未含分组倍率，实际费用以站方账单为准；' + cacheNote) + '"> · ' + esc(priceTxt) + staleSuffix + '</span>';
    }
    if (p.ratio != null && isFinite(p.ratio)) {
      var rStr = p.ratio < 0.01 ? '极低' : (Number(p.ratio.toFixed(2)) + 'x');
      var compNote = (p.completionRatio != null && isFinite(p.completionRatio)) ? ('，补全倍率 ' + Number(p.completionRatio.toFixed(2)) + 'x') : '';
      return '<span class="mo-tag ' + (p.ratio <= 0.5 ? 'ok' : 'price') + '" title="' + esc('仅模型倍率' + compNote + '，未含分组倍率，实际费用以站方账单为准；' + cacheNote) + '"> · 倍率' + esc(rStr) + staleSuffix + '</span>';
    }
    return '';
  }
  function getModelSpeedRec(stId, acctId, model) {
    return modelSpeedStats[stId + '::' + (acctId || 'default') + '::' + model] || null;
  }
  function formatModelSpeedTagHtml(stId, acctId, model) {
    var sp = getModelSpeedRec(stId, acctId, model);
    if (!sp || !sp.tps || sp.tps <= 0) return '';
    /* P1-22: 速度只入库真实 usage 实测值；超 30 天标旧 */
    var stale = !sp.at || (Date.now() - sp.at) > 30 * 24 * 3600 * 1000;
    return '<span class="mo-tag spd" title="' + esc('真实用量实测速度' + (sp.at ? ('，记录于 ' + new Date(sp.at).toLocaleString()) : '')) + '"> · 实测' + sp.tps.toFixed(0) + 't/s' + (stale ? '（旧）' : '') + '</span>';
  }
  function recordModelSpeed(stId, acctId, model, tps, ttftMs) {
    if (!stId || !model || !isFinite(tps) || tps <= 0 || tps > 2000) return;
    var k = stId + '::' + (acctId || 'default') + '::' + model;
    var prev = modelSpeedStats[k];
    var emaTps = (prev && prev.tps > 0) ? (prev.tps * 0.6 + tps * 0.4) : tps;
    var emaTtft = (ttftMs > 0) ? ((prev && prev.ttftMs > 0) ? Math.round(prev.ttftMs * 0.6 + ttftMs * 0.4) : Math.round(ttftMs)) : ((prev && prev.ttftMs) || 0);
    modelSpeedStats[k] = { tps: Number(emaTps.toFixed(1)), ttftMs: emaTtft, n: ((prev && prev.n) || 0) + 1, at: Date.now() };
    saveModelSpeedStats();
  }
  function finalizeMsgSpeedStats(msg, target) {
    if (!msg || msg.error) return;
    var outTok = 0, isReal = false;
    if (msg.usage && (msg.usage.output_tokens || msg.usage.completion_tokens)) {
      outTok = Number(msg.usage.output_tokens || msg.usage.completion_tokens || 0);
      isReal = outTok > 0;
    } else {
      var sp = splitThinkTags(msg.content || '', msg.reasoning || '');
      outTok = estimateChatTokens((sp.body || '') + (sp.think || ''), 0);
    }
    var genMs = Math.max(250, (msg.totalMs || 0) - Math.min(msg.ttftMs || 0, Math.max(0, (msg.totalMs || 0) - 250)));
    if (outTok >= 4 && genMs > 0) {
      var tps = outTok / (genMs / 1000);
      if (isFinite(tps) && tps > 0.2 && tps < 1500) {
        msg.tokPerSec = Number(tps.toFixed(1));
        msg.tokPerSecEstimated = !isReal;
        /* P1-22: 估算速度不入库反哺选模；多步含工具耗时也不入库，
           只有单步真实 usage 实测速度才进滚动表。 */
        if (isReal && !(msg.stepsUsed > 1) && target && target.st && target.model) {
          recordModelSpeed(target.st.id, (target.acct && target.acct.id) || 'default', target.model, msg.tokPerSec, msg.ttftMs || 0);
        }
      }
    }
  }

  function syncChatStrategyButtons() {
    var st = chatCfg.autoStrategy || 'balanced';
    var btns = document.querySelectorAll('#chatAutoStratRow .chat-strat-btn');
    Array.prototype.forEach.call(btns, function (b) {
      b.classList.toggle('on', b.getAttribute('data-st') === st);
    });
  }
  function setChatAutoStrategy(strat) {
    if (strat !== 'cheap' && strat !== 'balanced' && strat !== 'flagship') return;
    chatCfg.autoStrategy = strat;
    saveChatCfgOnly();
    syncChatStrategyButtons();
    var lbl = strat === 'cheap' ? '💰 省钱优先' : (strat === 'flagship' ? '👑 旗舰质量' : '⚖️ 均衡推荐');
    tipMsg('自动选模策略已切换：' + lbl);
  }
  function applyPricingAndSpeedScore(score, st, acct, model, tags) {
    var strat = chatCfg.autoStrategy || 'balanced';
    var p = getModelPriceInfo(st.id, model);
    var priceWeight = (p && p._stale) ? 0.5 : 1; /* P1-22 过期倍率降权 */
    var mLow = String(model || '').toLowerCase();
    var isFlagship = /opus|gpt-6|gpt-5(?!.*mini|.*nano)|o3(?!-mini)|gemini.*pro|deepseek-r1|claude.*sonnet/.test(mLow);
    var isCheapName = /free|flash|mini|nano|haiku|lite|turbo|8b|7b|deepseek-v3|deepseek-chat/.test(mLow);
    if (p) {
      if (p.free) {
        score += Math.round((strat === 'cheap' ? 42 : (strat === 'balanced' ? 18 : 4)) * priceWeight);
        if (tags) tags.push(p._stale ? '免费(旧缓存)' : '免费');
      } else if (p.ratio != null && isFinite(p.ratio)) {
        if (strat === 'cheap') {
          if (p.ratio <= 0.3) score += Math.round(32 * priceWeight);
          else if (p.ratio <= 1.0) score += Math.round(16 * priceWeight);
          else if (p.ratio >= 5) score -= Math.round(24 * priceWeight);
          else if (p.ratio >= 2) score -= Math.round(10 * priceWeight);
        } else if (strat === 'balanced') {
          if (p.ratio <= 0.5) score += Math.round(10 * priceWeight);
          else if (p.ratio >= 8) score -= Math.round(10 * priceWeight);
        } else if (strat === 'flagship') {
          if (p.ratio >= 1.5 && isFlagship) score += Math.round(10 * priceWeight);
        }
      }
    } else {
      if (strat === 'cheap' && isCheapName) score += 18;
      if (strat === 'flagship' && isFlagship) score += 22;
    }
    var sp = getModelSpeedRec(st.id, acct.id, model);
    if (sp && sp.at && (Date.now() - sp.at) > 30 * 24 * 3600 * 1000) sp = null; /* P1-22 旧速度不反哺选模 */
    if (sp && sp.tps > 0) {
      if (sp.tps >= 60) { score += 16; if (tags) tags.push(sp.tps.toFixed(0) + 't/s'); }
      else if (sp.tps >= 30) { score += 10; if (tags) tags.push(sp.tps.toFixed(0) + 't/s'); }
      else if (sp.tps >= 15) score += 4;
      else if (sp.tps < 6) score -= 10;
    }
    return score;
  }

  var _pricingPulling = false;
  async function pullAllStationsPricing(opts) {
    var silentPull = !!(opts && opts.silent);
    if (_pricingPulling) return;
    _pricingPulling = true;
    var btn = document.getElementById('chatModelPriceBtn');
    if (btn) { btn.disabled = true; btn.textContent = '拉取中…'; }
    var okSites = 0, totalModels = 0;
    try {
      var targets = stations.filter(function (st) {
        if (!st || !st.siteUrl) return false;
        var a = activeAcctOf(st), c = getCredFor(st, a) || {};
        if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, a)) return false;
        return keysOf(c).length > 0 || !!(c.sessionOk || c.webToken || c.token);
      });
      await Promise.all(targets.map(async function (st) {
        try {
          var org = siteOrigin(st);
          if (!org) return;
          var a = activeAcctOf(st), c = getCredFor(st, a) || {};
          var headers = { Accept: 'application/json' };
          var pk = pickPrimaryKey(c);
          if (c.webToken) headers.Authorization = 'Bearer ' + c.webToken;
          else if (pk) headers.Authorization = 'Bearer ' + pk;
          var uid = c.userId || c.webUserId || '';
          if (uid) attachNewApiUser(headers, st, uid);
          var rawBody = '';
          if (hasAnyAuth(st, c) && typeof stationFetcher === 'function') {
            try {
              var sr = await stationFetcher(st)(org + '/api/pricing', { headers: headers, timeoutMs: 14000 });
              if (sr && sr.ok && sr.text) rawBody = sr.text;
            } catch (eSp) { typeof diagSwallow === 'function' && diagSwallow('14:358', eSp); }
          }
          if (!rawBody) {
            var r = await httpJsonCallFull(org + '/api/pricing', 'GET', headers, '', 14000);
            if (!r || !r.ok || !r.body) return;
            rawBody = r.body;
          }
          var j = JSON.parse(rawBody);
          var list = Array.isArray(j.data) ? j.data : (j.data && Array.isArray(j.data.models) ? j.data.models : []);
          if (!list.length) return;
          var gRatioMap = (j.group_ratio && typeof j.group_ratio === 'object') ? j.group_ratio : ((j.data && j.data.group_ratio && typeof j.data.group_ratio === 'object') ? j.data.group_ratio : null);
          var uGrp = (typeof extractUserGroupFromCred === 'function') ? extractUserGroupFromCred(c) : '';
          var gMul = 1;
          if (gRatioMap) {
            var gCand = (uGrp && gRatioMap[uGrp] != null) ? Number(gRatioMap[uGrp]) : (gRatioMap['default'] != null ? Number(gRatioMap['default']) : 1);
            if (isFinite(gCand) && gCand > 0) gMul = gCand;
          }
          var map = {};
          list.forEach(function (it) {
            if (!it || !it.model_name) return;
            var mn = String(it.model_name).trim().replace(/^models\//i, '');
            if (!mn) return;
            var qt = Number(it.quota_type || 0);
            var mrRaw = Number(it.model_ratio);
            var mpRaw = Number(it.model_price);
            var mr = isFinite(mrRaw) ? (mrRaw * gMul) : NaN;
            var mp = isFinite(mpRaw) ? (mpRaw * gMul) : NaN;
            var free = (qt === 0 && isFinite(mr) && mr <= 0) || (qt === 1 && isFinite(mp) && mp <= 0);
            var cr2 = Number(it.completion_ratio);
            var info = {
              free: free,
              perCall: qt === 1,
              ratio: (qt === 0 && isFinite(mr)) ? mr : null,
              completionRatio: (qt === 0 && isFinite(cr2)) ? cr2 : null,
              price: (qt === 1 && isFinite(mp)) ? mp : null,
              /* P1-22: label 不写死币种，展示时按站币种格式化 */
              label: free ? '免费' : (qt === 1 ? ((isFinite(mp) ? Number(mp.toFixed(3)) : '?') + '/次') : ((isFinite(mr) ? Number(mr.toFixed(2)) : '?') + 'x'))
            };
            map[mn] = info;
            map[mn.toLowerCase()] = info;
            totalModels++;
          });
          if (Object.keys(map).length) {
            modelPricingCache[st.id] = { __at: Date.now(), __models: map }; /* P1-22 带戳过期刷新 */
            okSites++;
          }
        } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:404', e); }
      }));
      saveModelPricingCache();
      renderChatModelPicker();
      if (!silentPull) tipMsg(okSites ? ('✓ 已更新 ' + okSites + ' 家站点费率（共 ' + totalModels + ' 项模型倍率，仅模型倍率/按次价、未含分组倍率）') : '未获取到 /api/pricing 费率表（站点可能未公开该接口）');
    } finally {
      _pricingPulling = false;
      if (btn) { btn.disabled = false; btn.textContent = '拉倍率'; }
    }
  }

  /* ============================================================================
     v4.0.39 AI 画图引擎（提示词自动比例 + 广谱模型池 + 自动拉目录 + 三协议自愈 + 原图落盘）
     ============================================================================ */
  function isDrawingCapableModel(model) {
    var m = String(model || '').toLowerCase();
    if (/text-embedding|embedding|whisper|transcribe|^tts-|[-_/]tts|rerank|moderation/.test(m)) return false;
    return /dall-?e|gpt-image|gpt-4o-image|chatgpt-image|sora[_-]image|gemini-.*image|nano-?banana|imagen|midjourney|^mj[_-]|flux|stable-diffusion|sdxl|sd-?3|ideogram|recraft|kolors|cogview|wanx|seedream|jimeng|doubao-.*image|grok-.*image|grok-imagine|qwen-.*image|hunyuan-.*image|kling.*image|hidream|playground-v|irag|luma-photon|image-gen|text-to-image|\bt2i\b|\bi2i\b/.test(m);
  }
  function isChatWrappedDrawModel(model) {
    var m = String(model || '').toLowerCase();
    return /gemini-.*image|nano-?banana|gpt-4o-image|chatgpt-image|sora[_-]image|midjourney|^mj[_-]/.test(m);
  }
  function isGeminiNativeDrawModel(model) {
    var m = String(model || '').toLowerCase();
    return /gemini-.*image|nano-?banana/.test(m);
  }
  function isAutoDrawIntent(text, hasImgs) {
    var t = String(text || '').trim();
    if (!t || t.length > 360) return false;
    if (/```|代码|函数|报错|调试|python|javascript|html|svg/i.test(t)) return false;
    /* P1 真实性：问答/文案/教程/比较/否定不是画图指令，不劫持普通对话 */
    if (/^(不要|别|不用|无需|禁止|先别)/.test(t)) return false;
    if (/(多少钱|收费多少|价格多少)/.test(t)) return false;
    if (/(文案|口号|slogan)/i.test(t) && !/^(帮我|请你|请|给我|麻烦)?(画|绘制)/.test(t)) return false;
    if (/^(生图|文生图|图生图|ai画图|画图|绘图|生成图片|生成图像)(模型|工具|软件|是什么|怎么|如何|哪个好|区别|原理|教程|技巧)/i.test(t)) return false;
    if (/(是什么|为什么|哪个好|有什么区别|原理是什么)[？?。]?$/.test(t)) return false;
    if (/^(怎么|如何)[^，。]{0,20}(画|生成|绘制|生图)/.test(t)) return false;
    if (/^(帮我|请你|请|给我)?画(重点|圈|线|布|笔|家|展|廊|法|工|质|面|画的)/.test(t)) return false;
    if (hasImgs && /(文字说明|文字描述|描述这|分析这|识别这|提取[^，。]{0,8}文字|翻译这|ocr)/i.test(t)) return false;
    if (/^(帮我|请你|请|给我|麻烦)?(画一?[张幅个只条份]|绘制|生成一?[张幅个份]?(高清|写实|二次元|卡通|风景|头像|海报|壁纸|插画|Logo|图标|图片|图像|照片|美图|人像)|生图|文生图|图生图|ai画图)/i.test(t)) return true;
    /* 直接宾语祈使：画猫/画山水（画重点/画布等已在上方排除） */
    if (/^(帮我|请你|请|给我|麻烦)?画(?![重点圈线布笔家展廊法工质面像的画风作册])[\u4e00-\u9fa5A-Za-z]/.test(t)) return true;
    if (hasImgs && /^(把这[张幅]图|根据这[张幅]图|基于这[张幅]图).*(改|换|重绘|转成|变成|生成|画)/i.test(t)) return true;
    return false;
  }
  function mapNumericRatioToStandard(w, h) {
    if (!w || !h || w <= 0 || h <= 0) return null;
    var r = w / h;
    var table = [
      { key: '9:16', v: 9 / 16 },
      { key: '2:3', v: 2 / 3 },
      { key: '3:4', v: 3 / 4 },
      { key: '1:1', v: 1.0 },
      { key: '4:3', v: 4 / 3 },
      { key: '3:2', v: 3 / 2 },
      { key: '16:9', v: 16 / 9 }
    ];
    var best = table[3], minD = 999;
    for (var i = 0; i < table.length; i++) {
      var d = Math.abs(r - table[i].v);
      if (d < minD) { minD = d; best = table[i]; }
    }
    return best.key;
  }

  function detectDrawRatioFromPrompt(promptText, refImages) {
    var raw = String(promptText || '').trim();
    var t = raw.toLowerCase();
    function closeToStd(rw, rh) {
      var std = mapNumericRatioToStandard(rw, rh);
      if (!std) return null;
      var parts = std.split(':'), sv = Number(parts[0]) / Number(parts[1]);
      return (Math.abs(rw / rh - sv) / sv <= 0.09) ? std : null;
    }
    // 1a) 带前缀的明确比例：--ar 3:4 / 比例3比2 / 尺寸 16/9（宽松映射）
    var mPre = raw.match(/(?:--ar|--aspect|aspect\s*ratio|比例|画幅|宽高比|尺寸)\s*[:：]?\s*(\d{1,2})\s*[:：\/比x×]\s*(\d{1,2})(?!\d)/i);
    if (mPre) {
      var pw0 = parseInt(mPre[1], 10), ph0 = parseInt(mPre[2], 10);
      if (pw0 >= 1 && pw0 <= 32 && ph0 >= 1 && ph0 <= 32) {
        var stdPre = mapNumericRatioToStandard(pw0, ph0);
        if (stdPre) return { ratio: stdPre, reason: '提示词指定 ' + pw0 + ':' + ph0, explicit: true };
      }
    }
    // 1b) 裸冒号比例 9:16：须接近标准比例，9:30 这类时间不判比例
    var mAr = raw.match(/(?:^|[\s，,。;；(（成为到])(\d{1,2})\s*[:：]\s*(\d{1,2})(?!\d)/);
    if (mAr) {
      var rw = parseInt(mAr[1], 10), rh = parseInt(mAr[2], 10);
      if (rw >= 1 && rw <= 32 && rh >= 1 && rh <= 32) {
        var stdBare = closeToStd(rw, rh);
        if (stdBare) return { ratio: stdBare, reason: '提示词指定 ' + rw + ':' + rh, explicit: true };
      }
    }
    // 1c) 裸「9比16」须独立成段，比分 3比2 不判
    var mBi = raw.match(/(?:^|[\s，,])(\d{1,2})\s*比\s*(\d{1,2})(?=$|[\s，,。;；])/);
    if (mBi) {
      var bw = parseInt(mBi[1], 10), bh = parseInt(mBi[2], 10);
      var stdBi = closeToStd(bw, bh);
      if (stdBi) return { ratio: stdBi, reason: '提示词指定 ' + bw + ':' + bh, explicit: true };
    }
    // 2) Explicit pixel dimensions: 1080x1920, 1920*1080, 1024×1536
    var mPx = raw.match(/\b(\d{3,4})\s*[xX×\*]\s*(\d{3,4})\b/);
    if (mPx) {
      var pw = parseInt(mPx[1], 10), ph = parseInt(mPx[2], 10);
      if (pw >= 256 && ph >= 256) {
        var stdPx = mapNumericRatioToStandard(pw, ph);
        if (stdPx) return { ratio: stdPx, reason: '尺寸 ' + pw + '×' + ph, explicit: true };
      }
    }
    // 3) Semantic cues（带否定排除：不要竖屏/别做头像 不命中该组）
    function cue(re) {
      var g = new RegExp(re.source, 'g'), m;
      while ((m = g.exec(t)) !== null) {
        var pre = t.slice(Math.max(0, m.index - 10), m.index);
        var negM = /(不要|别|不用|无需|不是|避免|拒绝)/.exec(pre);
        if (!negM) return true;
        /* 不要竖屏要横屏：否定后出现转折「要/改成」则后面的线索不算被否定 */
        var afterNeg = pre.slice(negM.index + negM[0].length);
        if (/(?:^|[^不])要[^，。]{0,2}$/.test(afterNeg) || /(改成|换成|改为)[^，。]{0,2}$/.test(afterNeg)) return true;
        if (m.index === g.lastIndex) g.lastIndex++;
      }
      return false;
    }
    if (cue(/手机壁纸|锁屏|竖屏|竖版|抖音|快手|短视频封面|视频号|朋友圈长图|全身镜|对镜自拍|对镜拍|phone\s*wallpaper|vertical\s*wallpaper|9\s*by\s*16|reels|tiktok|shorts|stories/)) {
      return { ratio: '9:16', reason: '竖屏场景' };
    }
    if (cue(/电脑壁纸|桌面壁纸|横屏|横版|宽屏|电影感|电影画面|剧照|全景|大广角|b站封面|youtube|banner|横幅|ppt背景|封面图|widescreen|desktop\s*wallpaper|cinematic|landscape\s*banner|16\s*by\s*9/)) {
      return { ratio: '16:9', reason: '宽屏横图' };
    }
    if (cue(/小红书|海报|宣传单|人像|半身照|全身照|写真|自拍|穿搭|杂志封面|书封|竖构图|竖图|立绘|人像摄影|时尚大片|portrait|poster|book\s*cover|magazine\s*cover|vertical\s*shot/)) {
      return { ratio: '3:4', reason: '竖幅人像/海报' };
    }
    if (cue(/ipad壁纸|平板壁纸|传统横图|产品横图|卡片横版|4\s*by\s*3/)) {
      return { ratio: '4:3', reason: '经典横图' };
    }
    if (cue(/头像|logo|图标|徽标|表情包|贴纸|正方形|方图|唱片封面|avatar|icon|square|emblem|sticker/)) {
      return { ratio: '1:1', reason: '方形构图' };
    }
    // 4) Infer from reference image dimensions if img2img
    if (Array.isArray(refImages) && refImages.length && refImages[0] && refImages[0].width > 0 && refImages[0].height > 0) {
      var refStd = mapNumericRatioToStandard(refImages[0].width, refImages[0].height);
      if (refStd) return { ratio: refStd, reason: '沿用参考图比例' };
    }
    return { ratio: '1:1', reason: '' };
  }
  function isDrawRedrawPrompt(promptText) {
    return /再画一张|重新画|重画|换一张|再来一张|再生成一张|重新生成|再画|换个姿势|换一种|redraw|another\s+(one|image|picture)|draw\s+again/i.test(String(promptText || ''));
  }
  function resolveEffectiveDrawRatio(promptText, selectedRatio, refImages, sess) {
    var sel = String(selectedRatio || 'auto');
    if (sel !== 'auto') {
      if (CHAT_DRAW_RATIOS.indexOf(sel) >= 0) return { ratio: sel, autoReason: '' };
      var mSel = sel.match(/^(\d{1,2})\s*[:：]\s*(\d{1,2})$/);
      var stdSel = mSel ? mapNumericRatioToStandard(Number(mSel[1]), Number(mSel[2])) : null;
      if (stdSel) return { ratio: stdSel, autoReason: '指定比例 ' + sel + ' 近似' };
      sel = 'auto'; /* 非法比例不静默回落方形，按自动识别 */
    }
    var det = detectDrawRatioFromPrompt(promptText, refImages);
    if (det.explicit) return { ratio: det.ratio || '1:1', autoReason: det.reason };
    var isRedraw = isDrawRedrawPrompt(promptText), isEdit = isDrawEditPrompt(promptText);
    /* 改图带新参考图且有尺寸：以参考图比例为准，不被上一张/语义线索覆盖 */
    if (isEdit && !isRedraw && Array.isArray(refImages) && refImages[0] && refImages[0].width > 0 && refImages[0].height > 0) {
      var refR = mapNumericRatioToStandard(refImages[0].width, refImages[0].height);
      if (refR) return { ratio: refR, autoReason: '沿用参考图比例' };
    }
    /* 重画/改图未明确指定新比例：沿用上一张实际比例，语义线索（海报/头像等）
       不得覆盖锚点回落 3:4/1:1 */
    if (isRedraw || isEdit) {
      var lastR = sessLastDrawRatio(sess);
      if (lastR) return { ratio: lastR, autoReason: '沿用上一张比例' };
    }
    if (det.reason) return { ratio: det.ratio || '1:1', autoReason: det.reason };
    return { ratio: det.ratio || '1:1', autoReason: '自动匹配' };
  }
  function updateChatDrawRatioLiveHint() {
    var drb = document.getElementById('chatDrawRatioBtn');
    if (!drb || !sessDrawMode()) return;
    if (sessDrawRatio() !== 'auto') {
      drb.textContent = sessDrawRatio();
      return;
    }
    var inp = document.getElementById('chatInput');
    var txt = inp ? inp.value.trim() : '';
    var effH = resolveEffectiveDrawRatio(txt, 'auto', chatAttachedImages, activeChatSess());
    drb.textContent = (effH.autoReason && effH.autoReason !== '自动匹配') ? ('自动·' + effH.ratio) : '比例:自动';
  }

  function actualSizeNote(ratio, modelName) {
    var size = ratioToSizeForModel(ratio, modelName);
    var parts = String(size).split('x').map(Number);
    if (!parts[0] || !parts[1] || !ratio || ratio === 'auto') return '';
    var rp = String(ratio).split(':').map(Number);
    if (!rp[0] || !rp[1]) return '';
    if (Math.abs(parts[0] / parts[1] - rp[0] / rp[1]) < 0.02) return '';
    return '（所选比例 ' + ratio + '，该模型实际请求尺寸 ' + size + '，比例以实际尺寸为准）';
  }
  function ratioToSizeForModel(ratio, modelName) {
    var m = String(modelName || '').toLowerCase();
    var isGptImg = /gpt-image/.test(m);
    var isDalle3 = /dall-?e-?3/.test(m);
    var isWide = ratio === '16:9' || ratio === '3:2' || ratio === '4:3';
    var isTall = ratio === '9:16' || ratio === '2:3' || ratio === '3:4';
    if (isGptImg) {
      if (isWide) return '1536x1024';
      if (isTall) return '1024x1536';
      return '1024x1024';
    }
    if (isDalle3) {
      if (isWide) return '1792x1024';
      if (isTall) return '1024x1792';
      return '1024x1024';
    }
    if (ratio === '16:9') return '1344x768';
    if (ratio === '9:16') return '768x1344';
    if (ratio === '3:4') return '896x1152';
    if (ratio === '4:3') return '1152x896';
    if (ratio === '2:3') return '832x1248';
    if (ratio === '3:2') return '1248x832';
    return '1024x1024';
  }

  function clearManualDrawModel() {
    chatCfg.drawModel = null;
    saveChatCfgOnly();
    syncChatTopbar();
    renderChatModelPicker();
    tipMsg('✓ 已清除指定画图模型');
  }

  function collectDrawModelCandidates(hasRefImages, overrideTarget) {
    var cands = [];
    var seen = {};
    var primaryCfg = (overrideTarget && overrideTarget.model) ? overrideTarget : chatCfg.drawModel;
    var targetModel = (primaryCfg && primaryCfg.model) ? String(primaryCfg.model) : '';
    if (primaryCfg && primaryCfg.stId && targetModel) {
      var mst = byId(primaryCfg.stId);
      if (mst) {
        var mac = acctByIdExact(mst, primaryCfg.acctId || 'default') || activeAcctOf(mst);
        var mcr = getCredFor(mst, mac) || {};
        if (!(typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(mst, mac))
            && !(typeof isAcctBanned === 'function' && isAcctBanned(mst, mac))
            && callKeysOf(mcr, mst).length) {
          var k0 = mst.id + '::' + (mac ? mac.id : 'default');
          seen[k0] = true;
          cands.push({ st: mst, acct: mac, cred: mcr, model: targetModel, score: 999, manual: true });
        }
      }
    }
    if (targetModel && chatCfg.autoSwitch !== false && Array.isArray(stations)) {
      var tLow = targetModel.toLowerCase();
      stations.forEach(function (st) {
        if (!st) return;
        ensureAccounts(st).forEach(function (ac) {
          if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, ac)) return;
          if (typeof isAcctBanned === 'function' && isAcctBanned(st, ac)) return;
          var acModels = stationModelsOf(st, ac);
          var matchedM = null;
          for (var mi = 0; mi < acModels.length; mi++) {
            if (String(acModels[mi] || '').toLowerCase() === tLow) { matchedM = acModels[mi]; break; }
          }
          if (!matchedM) return;
          var kk = st.id + '::' + ac.id;
          if (seen[kk]) return;
          var cr = getCredFor(st, ac) || {};
          if (!callKeysOf(cr, st).length) return;
          seen[kk] = true;
          cands.push({ st: st, acct: ac, cred: cr, model: matchedM, score: 500, manual: false });
        });
      });
    }
    if (targetModel && !cands.some(function (c) { return c.manual; })) cands.manualUnavailable = targetModel;
    return cands;
  }

  /* P1 真实性：base64 须是真图片（长度+字符集+文件头魔数），
     b64_json:"abc" 之类不得判生成成功 */
  function isValidImageB64(b64) {
    var b = String(b64 || '').replace(/\s+/g, '');
    if (b.length < 64 || b.length % 4 === 1) return false;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b)) return false;
    try {
      var head = atob(b.slice(0, 32));
      var c = function (i) { return head.charCodeAt(i) & 0xff; };
      if (c(0) === 0x89 && c(1) === 0x50 && c(2) === 0x4e && c(3) === 0x47) return true; /* PNG */
      if (c(0) === 0xff && c(1) === 0xd8 && c(2) === 0xff) return true; /* JPEG */
      if (head.slice(0, 4) === 'GIF8') return true;
      if (head.slice(0, 4) === 'RIFF' && head.slice(8, 12) === 'WEBP') return true;
      if (head.slice(0, 2) === 'BM') return true;
      if (head.slice(4, 8) === 'ftyp' && /^(avif|avis|heic|heix|mif1)/.test(head.slice(8, 12))) return true;
      return false;
    } catch (e) { return false; }
  }
  function isValidImageB64Tail(b64) {
    var b = String(b64 || '').replace(/\s+/g, '');
    if (!isValidImageB64(b)) return false;
    try {
      var tail = atob(b.slice(-32));
      var head = atob(b.slice(0, 32));
      if (head.charCodeAt(0) === 0x89) return tail.indexOf('IEND') >= 0; /* PNG 截断无 IEND */
      if ((head.charCodeAt(0) & 0xff) === 0xff) return tail.indexOf('\xff\xd9') >= 0; /* JPEG EOI */
      return true;
    } catch (e) { return false; }
  }
  function drawErrorEnvelope(j) {
    if (!j || typeof j !== 'object') return false;
    if (j.error || j.success === false) return true;
    var st = typeof j.status === 'string' ? j.status.toLowerCase() : '';
    return st === 'error' || st === 'failed' || st === 'incomplete';
  }
  function extractImagesFromDrawResponse(bodyStr, promptTitle) {
    var imgs = [];
    var raw = String(bodyStr || '').trim();
    if (!raw) return imgs;
    try { var _ej = JSON.parse(raw); if (drawErrorEnvelope(_ej)) return imgs; } catch (eEj) { typeof diagSwallow === 'function' && diagSwallow('14:empty', eEj); }
    var seenU = {};
    function pushImg(title, url, srcUrl) {
      if (!url || seenU[url]) return;
      var uStr = String(url).trim();
      if (uStr.indexOf('data:') === 0) {
        var dm = uStr.match(/^data:image\/(?:png|jpeg|jpg|webp|gif|bmp|avif);base64,([A-Za-z0-9+/=\s]+)$/i);
        if (!dm || !isValidImageB64Tail(dm[1])) return;
        if (uStr.length > 20 * 1024 * 1024) return;
      } else if (/^https?:\/\//i.test(uStr)) {
        if (/\s/.test(uStr)) return;
        try { var pu = new URL(uStr); if (!pu.hostname || (pu.hostname.indexOf('.') < 0 && pu.hostname !== 'localhost')) return;
          if (/(?:^|\.)(?:example\.(?:com|org|net)|placeholder\.|placehold\.co|via\.placeholder)/i.test(pu.hostname)) return;
          if (/\.(?:html?|php|aspx?)(?:\?|$)/i.test(uStr)) return;
        } catch (eU) { return; }
      } else {
        return;
      }
      seenU[uStr] = true;
      imgs.push({ title: String(title || promptTitle || 'AI画图').slice(0, 36), imageUrl: uStr, thumbUrl: uStr, sourceUrl: srcUrl || '' });
    }
    // Support SSE-wrapped text responses if a relay forced streaming
    var parseText = raw;
    if (/^data:\s*/m.test(raw) && raw.charAt(0) !== '{' && raw.charAt(0) !== '[') {
      var assembled = '';
      raw.split(/\r?\n/).forEach(function (ln) {
        var tr = ln.trim();
        if (tr.indexOf('data:') !== 0) return;
        var pay = tr.slice(5).trim();
        if (!pay || pay === '[DONE]') return;
        try {
          var sj = JSON.parse(pay);
          if (sj.choices && sj.choices[0]) {
            var ch0 = sj.choices[0];
            var d0 = ch0.delta || ch0.message || {};
            if (typeof d0.content === 'string') assembled += d0.content;
            else if (Array.isArray(d0.content)) {
              d0.content.forEach(function (pt) {
                if (pt && pt.type === 'image_url' && pt.image_url && pt.image_url.url) pushImg(promptTitle, pt.image_url.url, /^https?:\/\//i.test(pt.image_url.url) ? pt.image_url.url : '');
                else if (pt && (pt.inlineData || pt.inline_data)) { var id0 = pt.inlineData || pt.inline_data; if (id0.data) pushImg(promptTitle, 'data:' + (id0.mimeType || id0.mime_type || 'image/png') + ';base64,' + id0.data, ''); }
                else if (pt && typeof pt.text === 'string') assembled += pt.text;
              });
            }
            if (Array.isArray(d0.images)) {
              d0.images.forEach(function (im) {
                var u0 = (im && im.image_url && im.image_url.url) || (typeof im === 'string' ? im : '');
                if (u0) pushImg(promptTitle, u0, /^https?:\/\//i.test(u0) ? u0 : '');
              });
            }
          }
          if (sj.data && Array.isArray(sj.data)) {
            sj.data.forEach(function (d) {
              if (d && d.b64_json) {
                var b0 = String(d.b64_json);
                pushImg(d.revised_prompt, b0.indexOf('data:image/') === 0 ? b0 : ('data:image/png;base64,' + b0), '');
              } else if (d && d.url) {
                pushImg(d.revised_prompt, d.url, /^https?:\/\//i.test(d.url) ? d.url : '');
              }
            });
          }
          if (sj.candidates && Array.isArray(sj.candidates)) {
            sj.candidates.forEach(function (sc) {
              var sparts = sc && sc.content && Array.isArray(sc.content.parts) ? sc.content.parts : [];
              sparts.forEach(function (pt) {
                var sid = pt && (pt.inlineData || pt.inline_data);
                if (sid && sid.data) pushImg(promptTitle, 'data:' + (sid.mimeType || sid.mime_type || 'image/png') + ';base64,' + sid.data, '');
                else if (pt && typeof pt.text === 'string') assembled += pt.text;
              });
            });
          }
          if (sj.type === 'response.image_generation_call.partial_image' || sj.type === 'response.completed' || sj.response || sj.item) {
            var respObj = sj.response || sj;
            var outList = Array.isArray(respObj.output) ? respObj.output : (sj.item ? [sj.item] : []);
            outList.forEach(function (it) {
              if (!it) return;
              if (it.type === 'image_generation_call') {
                if (it.result) pushImg(promptTitle, 'data:image/png;base64,' + it.result, '');
                else if (it.image_url) pushImg(promptTitle, it.image_url, it.image_url);
                else if (it.url) pushImg(promptTitle, it.url, it.url);
              }
            });
            if (sj.partial_image_b64 && sj.type === 'response.image_generation_call.completed') {
              pushImg(promptTitle, 'data:image/png;base64,' + sj.partial_image_b64, '');
            }
          }
        } catch (eSse) { typeof diagSwallow === 'function' && diagSwallow('14:772', eSse); }
      });
      if (assembled) parseText = assembled;
    }
    var j = null;
    try { j = JSON.parse(raw); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:777', e); }
    if (j && Array.isArray(j.data)) {
      j.data.forEach(function (d, i) {
        if (!d) return;
        if (d.b64_json) {
          var b1 = String(d.b64_json);
          pushImg(d.revised_prompt || promptTitle, b1.indexOf('data:image/') === 0 ? b1 : ('data:image/png;base64,' + b1), '');
        } else if (d.url && (/^https?:\/\//i.test(d.url) || String(d.url).indexOf('data:image/') === 0)) {
          pushImg(d.revised_prompt || promptTitle || ('生成图 #' + (i + 1)), d.url, /^https?:\/\//i.test(d.url) ? d.url : '');
        } else if (d.image_url) {
          var du = typeof d.image_url === 'string' ? d.image_url : (d.image_url.url || '');
          if (du) pushImg(d.revised_prompt || promptTitle, du, /^https?:\/\//i.test(du) ? du : '');
        }
      });
    } else if (j && j.data && typeof j.data === 'object') {
      if (j.data.b64_json) {
        var b2 = String(j.data.b64_json);
        pushImg(j.data.revised_prompt || promptTitle, b2.indexOf('data:image/') === 0 ? b2 : ('data:image/png;base64,' + b2), '');
      } else if (j.data.url || j.data.image_url) {
        var du2 = j.data.url || j.data.image_url;
        pushImg(j.data.revised_prompt || promptTitle, du2, /^https?:\/\//i.test(du2) ? du2 : '');
      }
    }
    if (!imgs.length && j && (j.b64_json || j.image_url || j.url)) {
      if (j.b64_json) {
        var b3 = String(j.b64_json);
        pushImg(promptTitle, b3.indexOf('data:image/') === 0 ? b3 : ('data:image/png;base64,' + b3), '');
      } else {
        var ju = j.image_url || j.url;
        if (typeof ju === 'string') pushImg(promptTitle, ju, /^https?:\/\//i.test(ju) ? ju : '');
      }
    }
    // Gemini / Imagen predict / generateContent response formats
    if (!imgs.length && j && Array.isArray(j.predictions)) {
      j.predictions.forEach(function (pr) {
        if (pr && pr.bytesBase64Encoded) {
          pushImg(promptTitle, 'data:' + (pr.mimeType || 'image/png') + ';base64,' + pr.bytesBase64Encoded, '');
        }
      });
    }
    if (!imgs.length && j && Array.isArray(j.candidates)) {
      j.candidates.forEach(function (cand) {
        var parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
        parts.forEach(function (pt) {
          var idata = pt && (pt.inlineData || pt.inline_data);
          if (idata && idata.data) {
            pushImg(promptTitle, 'data:' + (idata.mimeType || idata.mime_type || 'image/png') + ';base64,' + idata.data, '');
          }
        });
      });
    }
    if (!imgs.length && j && Array.isArray(j.output)) {
      /* Responses API: output[].type=image_generation_call, result=b64 */
      j.output.forEach(function (it) {
        if (!it) return;
        if (it.type === 'image_generation_call') {
          if (it.result) pushImg(promptTitle, 'data:image/png;base64,' + it.result, '');
          else if (it.image_url) pushImg(promptTitle, it.image_url, it.image_url);
          else if (it.url) pushImg(promptTitle, it.url, it.url);
        }
        if (Array.isArray(it.content)) it.content.forEach(function (pt) {
          if (!pt) return;
          if (pt.type === 'output_image' && pt.image_url) pushImg(promptTitle, pt.image_url, /^https?:\/\//i.test(pt.image_url) ? pt.image_url : '');
          else if (pt.b64_json) pushImg(promptTitle, 'data:image/png;base64,' + pt.b64_json, '');
        });
      });
    }
    if (!imgs.length && j && Array.isArray(j.choices)) {
      j.choices.forEach(function (ch) {
        var msg = ch && (ch.message || ch.delta) || {};
        if (Array.isArray(msg.images)) {
          msg.images.forEach(function (im) {
            var u = (im && im.image_url && im.image_url.url) || (typeof im === 'string' ? im : '');
            if (u) pushImg(promptTitle, u, /^https?:\/\//i.test(u) ? u : '');
          });
        }
        var content = msg.content;
        if (Array.isArray(content)) {
          content.forEach(function (pt) {
            if (pt && pt.type === 'image_url' && pt.image_url && pt.image_url.url) {
              var u = pt.image_url.url;
              pushImg(promptTitle, u, /^https?:\/\//i.test(u) ? u : '');
            } else if (pt && (pt.inlineData || pt.inline_data)) {
              var id2 = pt.inlineData || pt.inline_data;
              if (id2.data) pushImg(promptTitle, 'data:' + (id2.mimeType || id2.mime_type || 'image/png') + ';base64,' + id2.data, '');
            } else if (pt && typeof pt.text === 'string') {
              parseText += '\n' + pt.text;
            }
          });
        } else if (typeof content === 'string') {
          parseText = content;
        }
      });
    }
    if (!imgs.length && parseText) {
      var mdProseBad = /(抱歉|无法|不能生成|拒绝|sorry|cannot|can't|example|示例)/i.test(parseText.replace(/!\[[^\]]*\]\([^)]+\)/g, ''));
      var mdRe = mdProseBad ? /(?!)/g : /!\[([^\]]*)\]\((data:image\/[^)\s]+|https?:\/\/[^)\s]+)\)/gi, m1;
      while ((m1 = mdRe.exec(parseText)) !== null) {
        var u1 = m1[2];
        pushImg(m1[1] || promptTitle, u1, /^https?:\/\//i.test(u1) ? u1 : '');
      }
      if (!imgs.length) {
        var b64Re = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{120,}/gi, m2;
        while ((m2 = b64Re.exec(parseText)) !== null) {
          pushImg(promptTitle, m2[0], '');
        }
      }
      if (!imgs.length) {
        /* P1 真实性：散文里提到的图片 URL（拒绝说明/示例链接）不判生成；
           裸 URL 须独行，或全文仅短前缀+URL 且无拒绝/示例措辞 */
        var bareImgRe = /https?:\/\/[^\s"'<>()]+?\.(?:png|jpe?g|webp|gif)(?:\?[^\s"'<>()]*)?/gi, m3;
        var signedHostRe = /https?:\/\/[^\s"'<>()]*(?:oaidalleapiprod|blob\.core\.windows\.net|filesystem\.site|\/images?\/|\/files\/|\/img\/|googleusercontent\.com)[^\s"'<>()]*/gi, m4;
        var proseBad = /(抱歉|无法|不能生成|参考|示例|例如|sorry|cannot|can't|example)/i.test(parseText.replace(/https?:\/\/[^\s"'<>()]+/gi, ''));
        var lines = parseText.split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
        var acceptBare = function (u) {
          if (lines.indexOf(u) >= 0) return true;
          return !proseBad && parseText.trim().length <= u.length + 40;
        };
        while ((m3 = bareImgRe.exec(parseText)) !== null) {
          if (acceptBare(m3[0])) pushImg(promptTitle, m3[0], m3[0]);
        }
        if (!imgs.length) {
          while ((m4 = signedHostRe.exec(parseText)) !== null) {
            if (acceptBare(m4[0])) pushImg(promptTitle, m4[0], m4[0]);
          }
        }
      }
    }
    return imgs;
  }

  // Persist large Data URI images to native chat_attachments/ so localStorage never overflows!
  /* 批二·外链图落盘：http(s) 外链此前原样存会话, 过期丢图且不能
     作改图参考。现异步走原生 chatSaveUrlAttach 下载落盘; 失败保留
     外链 + persistFailed 明示(不静默)。data: 图仍同步落盘。 */
  async function persistDrawImagesForStorage(imgs, runCtx) {
    if (!Array.isArray(imgs)) { var empty = []; empty.persistFailed = 0; return empty; }
    var failed = 0, failErr = '';
    var out = [];
    for (var idx = 0; idx < imgs.length; idx++) {
      var im = imgs[idx];
      if (!im || !im.imageUrl) { out.push(im); continue; }
      if (im.imageUrl.indexOf('data:image/') === 0) {
        if (window.MuseBridge && typeof MuseBridge.chatSaveDataUriAttach === 'function') {
          try {
            var saved = JSON.parse(MuseBridge.chatSaveDataUriAttach(im.imageUrl, (im.title || ('ai-draw-' + (idx + 1))) + '.jpg') || '{}');
            if (saved && saved.ok && saved.item && saved.item.id) {
              out.push({ title: im.title || 'AI画图', attachId: saved.item.id, thumbUrl: saved.item.thumb || '', imageUrl: saved.item.thumb || '', sourceUrl: '' });
              continue;
            }
            failErr = (saved && saved.error) || '原生落盘未返回附件';
          } catch (e) { failErr = String((e && e.message) || e); }
        } else { failErr = '当前环境无原生落盘桥'; }
        failed++;
        out.push(Object.assign({}, im, { persistFailed: true }));
        continue;
      }
      if (/^https?:\/\//i.test(im.imageUrl) && window.MuseBridge && typeof MuseBridge.chatSaveUrlAttach === 'function'
          && typeof callWsNative === 'function') {
        var rUrl = await callWsNative('chatSaveUrlAttach', [im.imageUrl, (im.title || ('ai-draw-' + (idx + 1))) + '.jpg'], runCtx || null);
        if (rUrl && rUrl.ok && rUrl.item && rUrl.item.id) {
          out.push({ title: im.title || 'AI画图', attachId: rUrl.item.id, thumbUrl: rUrl.item.thumb || '', imageUrl: rUrl.item.thumb || '', sourceUrl: im.imageUrl });
          continue;
        }
        failErr = (rUrl && rUrl.error) || '外链图下载落盘失败';
        failed++;
        out.push(Object.assign({}, im, { persistFailed: true, sourceUrl: im.imageUrl }));
        continue;
      }
      out.push(im);
    }
    out.persistFailed = failed;
    out.persistError = failErr;
    return out;
  }
  function buildRefImagePayloads(refImages) {
    var out = [];
    out.dropped = 0;
    if (!Array.isArray(refImages) || !refImages.length) return out;
    /* 参考图上限 3 张，超限/读不到/数据无效计入 dropped 由调用方明示，不静默丢 */
    if (refImages.length > 3) out.dropped += refImages.length - 3;
    for (var i = 0; i < refImages.length && i < 3; i++) {
      var im = refImages[i];
      if (!im) { out.dropped++; continue; }
      var b64 = im.memBase64 || (im.id && window.MuseBridge && typeof MuseBridge.chatReadAttachBase64 === 'function' ? MuseBridge.chatReadAttachBase64(im.id) : '');
      if (!b64 && im.thumb && im.thumb.indexOf('data:image/') === 0) b64 = im.thumb.split(',')[1] || '';
      if (!b64 && im.imageUrl && im.imageUrl.indexOf('data:image/') === 0) b64 = im.imageUrl.split(',')[1] || '';
      b64 = String(b64 || '').replace(/\s+/g, '');
      if (b64 && isValidImageB64(b64)) out.push({ mime: im.mime || 'image/jpeg', b64: b64, dataUri: 'data:' + (im.mime || 'image/jpeg') + ';base64,' + b64 });
      else out.dropped++;
    }
    return out;
  }
  /* P1-18: 改图/重画时取本会话上一张生成图作参考（此前参考链断裂，只带用户附件）。
     maxIdx 为锚点上界（编辑/重新生成时排除当前条及其之后将被截断的内容）。 */
  function lastGeneratedDrawRef(sess, maxIdx) {
    if (!sess || !Array.isArray(sess.messages)) return null;
    var endI = (typeof maxIdx === 'number') ? Math.min(maxIdx, sess.messages.length - 1) : sess.messages.length - 1;
    for (var i = endI; i >= 0; i--) {
      var m = sess.messages[i];
      if (!m || m.role !== 'assistant' || !Array.isArray(m.cards)) continue;
      for (var j = m.cards.length - 1; j >= 0; j--) {
        var c = m.cards[j];
        /* P1 真实性：搜图卡等非生成图不作改图锚点，避免串图 */
        if (!c || (c.tool !== 'generate_image' && !m.isDrawMsg)) continue;
        if (!Array.isArray(c.images) || !c.images.length) continue;
        var im = c.images[c.images.length - 1];
        if (!im) return null;
        if (im.attachId) return { id: im.attachId, name: im.title || '上一张生成图', mime: 'image/jpeg', thumb: im.thumbUrl || '', width: im.width || 0, height: im.height || 0 };
        var u = im.imageUrl || im.thumbUrl || '';
        if (u.indexOf('data:image/') === 0) return { id: '', name: im.title || '上一张生成图', mime: 'image/jpeg', thumb: u, memBase64: u.split(',')[1] || '', width: im.width || 0, height: im.height || 0 };
        if (im.thumbUrl && im.thumbUrl.indexOf('data:image/') === 0) return { id: '', name: im.title || '上一张生成图', mime: 'image/jpeg', thumb: im.thumbUrl, memBase64: im.thumbUrl.split(',')[1] || '', width: im.width || 0, height: im.height || 0 };
        /* 最新生成图是外链/已剥落不可用：不回退串更旧的图 */
        return null;
      }
    }
    return null;
  }
  function isDrawEditPrompt(t) {
    var s = String(t || '').trim();
    if (!s) return false;
    /* 明确指上一张图：无论长短都是改图 */
    if (/(?:把|将|给|对|在|基于|根据|延续|保留)?(?:上一张|上张|刚才那张|刚画的那张|刚生成的|这张生成图|前面那张)(?:图|图片|画)?|(?:上一张|上张|刚画的|这张图)(?:基础上|里面|中|里)/.test(s)) return true;
    /* 无主语的短修改指令（把头发改成红色/换个背景/改成夜晚/去掉水印…）。
       长篇新图描述里偶含「改成」不算改图，避免劫持新图与工具提示词。 */
    if (s.length > 60) return false;
    if (/^(?:请|帮我|麻烦)?(?:把|将|给|对)/.test(s) && /(?:改|换|变|去掉|去除|加上|添加|删除|移除|调整|修)/.test(s)) return true;
    if (/^(?:改成|换成|变成|改为|换为|去掉|去除|加上|添加|删除|移除|调整|修一下|p一下)/i.test(s)) return true;
    if (/^换个(?!姿势)/.test(s) || /^换一(?!张)/.test(s) || /^换(?:背景|衣服|发型|颜色|风格|画风|表情|场景|光线)/.test(s)) return true;
    if (/^(?:背景|头发|衣服|颜色|姿势|表情|风格|画风|光线|天气|季节|时间|画面|构图)(?:改成|换成|变成|换为|改为|换)/.test(s)) return true;
    if (s.length <= 40 && !/^(?:画|绘制|生成|来一|给我画|帮我画)/.test(s) && /(?:改成|换成|变成)/.test(s)) return true;
    if (/(?:其他|其余|剩下)(?:的)?(?:不变|保持不变)/.test(s)) return true;
    return false;
  }
  /* 上一提示词锚点：最近一条实质画图提示词 + 其后累积的改图指令。
     纯重画/改图指令本身不作锚点（「再画一张」锚到「再画一张」等于没锚）。 */
  function lastDrawPromptAnchor(sess, maxIdx) {
    if (!sess || !Array.isArray(sess.messages)) return '';
    var endI = (typeof maxIdx === 'number') ? Math.min(maxIdx, sess.messages.length - 1) : sess.messages.length - 1;
    var prompts = [];
    for (var i = 0; i <= endI; i++) {
      var m = sess.messages[i];
      if (!m || m.role !== 'user') continue;
      var raw = String(m.rawDrawPrompt || '').trim();
      if (!raw && /^🎨/.test(String(m.content || ''))) raw = String(m.content).replace(/^🎨\s*(?:\[[^\]]+\]\s*)?/, '').trim();
      if (raw) prompts.push(raw);
    }
    var baseIdx = -1;
    for (var j = prompts.length - 1; j >= 0; j--) {
      if (!isDrawRedrawPrompt(prompts[j]) && !isDrawEditPrompt(prompts[j])) { baseIdx = j; break; }
    }
    if (baseIdx < 0) return '';
    var anchor = prompts[baseIdx];
    for (var k = baseIdx + 1; k < prompts.length; k++) {
      if (isDrawEditPrompt(prompts[k])) anchor += '；修改：' + prompts[k];
    }
    return anchor.slice(0, 600);
  }
  function attachGeneratedImageByIdx(iIdx) {
    var im = _chatImgBuf[iIdx];
    if (!im) return;
    if (chatAttachedImages.length >= 4) { tipMsg('单次最多附加 4 张参考图'); return; }
    var refItem = null;
    if (im.attachId) {
      refItem = { id: im.attachId, name: im.title || '参考图', mime: 'image/jpeg', thumb: im.thumbUrl || '' };
    } else {
      var u = im.imageUrl || im.thumbUrl || '';
      if (u.indexOf('data:image/') === 0) {
        refItem = { id: '', name: im.title || '参考图', mime: 'image/jpeg', thumb: u, memBase64: u.split(',')[1] || '' };
      } else if (im.thumbUrl && im.thumbUrl.indexOf('data:image/') === 0) {
        refItem = { id: '', name: im.title || '参考图', mime: 'image/jpeg', thumb: im.thumbUrl, memBase64: im.thumbUrl.split(',')[1] || '' };
      }
    }
    if (!refItem) { tipMsg('该图片为外链图，暂请点开保存后再附加'); return; }
    chatAttachedImages.push(refItem);
    if (!sessDrawMode()) setSessDrawMode(true);
    syncChatPinnedChips();
    syncChatTopbar();
    tipMsg('✓ 已将该图加入参考图 · 输入修改说明即可改图');
  }

  function extractShortHttpErr(r) {
    if (!r) return '无响应';
    if (r.error) return String(r.error).slice(0, 320);
    var b = String(r.body || '').trim();
    try {
      var j = JSON.parse(b);
      var msg = (j && j.error && (j.error.message || j.error)) || j.message || j.msg || '';
      if (msg) return 'HTTP ' + (r.status || 0) + ' ' + String(msg).slice(0, 320);
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:1065', e); }
    return 'HTTP ' + (r.status || 0) + (b ? (' ' + b.slice(0, 320)) : '');
  }

  function buildDrawHeadersForStation(st, cred, shape, extraHeaders, overrideUa) {
    var customUa = stationCustomUserAgent(st);
    var probeUa = (st && st.probeUa) || '';
    var isCliUa = /^(?:claude-cli|codex_cli_rs)/i.test(probeUa);
    var fallbackUa = (shape === 'gemini' || shape === 'images' || isCliUa) ? 'OpenAI/JS 4.77.0' : (probeUa || defaultSdkUaForModel('', shape || 'chat'));
    var ua = customUa || overrideUa || fallbackUa;
    var uid = (st && stationFamily(st) === 'newapi' && cred) ? (cred.userId || cred.webUserId || '') : '';
    var baseH = Object.assign(
      { 'Content-Type': 'application/json' },
      buildClientIdentityHeaders(ua, shape === 'images' ? 'chat' : (shape || 'chat'), { uid: uid, veloera: !!(st && st.veloera), stId: st && st.id }),
      extraHeaders || {}
    );
    return applyStationCustomHeaders(st, baseH);
  }
  function isDrawTransientFailure(r) {
    /* 防双扣：429/403/400 都不能假设未计费（中转站可能已转发
       上游并扣费），自动流程一律不重发；用户手动重试不受影响。 */
    return false;
  }
  /* 明确的协议不支持（400 等在生成前被确定性拒绝，如「已停用 chat 接口须走
     responses」）：未生成、未扣费，必须能兜底其它协议，不能被 ambiguous 掐死。
     respOnly 表示报错明确指向 Responses。泛化 400（内容策略/参数错误）不算。 */
  function drawProtocolUnsupportedInfo(r) {
    var none = { unsupported: false, respOnly: false };
    if (!r || r.ok) return none;
    var st = Number(r.status) || 0;
    if (st !== 400 && st !== 404 && st !== 405 && st !== 422) return none;
    var txt = (String(r.error || '') + ' ' + String(r.body || '')).toLowerCase();
    var unsupported =
      /(?:chat\s*\/?\s*completions|images\s*\/?\s*generations|generatecontent|endpoint|protocol|接口|端点|协议)[^。；;\n]{0,60}?(?:not supported|unsupported|disabled|not available|not allowed|不支持|已停用|停用|不可用|未开放|不开放|禁止)/.test(txt) ||
      /(?:not supported|unsupported|disabled|不支持|已停用|停用)[^。；;\n]{0,60}?(?:chat|images|endpoint|protocol|接口|端点|协议)/.test(txt) ||
      /(?:only|仅|只)(?:\s|支持|supports?|supported)[^。；;\n]{0,30}?responses/.test(txt) ||
      /responses[-\s]?only/.test(txt) ||
      /(?:please use|must use|use|改用|须走|请使用|只能用|仅支持|只支持)[^。；;\n]{0,30}?(?:\/v1\/)?responses/.test(txt);
    if (!unsupported) return none;
    var respHint = /responses/.test(txt) &&
      /(?:only|must|please|use|using|switch|instead|supported|须|请|只能|仅|只支持|改用|使用|走|换)/.test(txt);
    return { unsupported: true, respOnly: !!respHint };
  }
  function drawAmbiguousFailure(r) {
    if (!r) return true;
    if (r.ok) return true; /* 200 无图：可能已生成 */
    if (drawProtocolUnsupportedInfo(r).unsupported) return false; /* 生成前确定性拒绝，未扣费 */
    var st = Number(r.status) || 0;
    return st === 0 || st === 408 || st >= 500 ||
      st === 429 || st === 403 || st === 400 || st === 422 ||
      st === 402 || st === 409; /* 402/409/403 扣费状态不确定，不换候选双扣 */
  }
  /* 批二·截断透传：响应被截断/SSE 未完整时 b64 头可能合法但图已
     损坏, 不提取当成功; 按 ambiguous 处理(可能已扣费, 不自动重试) */
  function drawRespTruncated(r) {
    return !!(r && (r.truncated || (r.sseIncomplete && r.sseIncomplete !== '')));
  }
  /* W28：401/403=auth 终局（停该站同账号全部候选），普通 404=停该候选换下一个，
     protocolUnsupported 的 404 仍换协议不终局。 */
  function drawTerminalKind(status, msg) {
    var st = Number(status) || 0;
    if (st === 401 || st === 403) return 'auth'; /* 403 同时 ambiguous,调用方先判 ambiguous 停全部候选防双扣 */
    if (st === 404) {
      var t = String(msg || '').toLowerCase();
      if (/(not supported|unsupported|disabled|not available|not allowed|不支持|已停用|停用|不可用|未开放|responses[-\s]?only)/.test(t) &&
          /(endpoint|protocol|接口|端点|协议|chat|images|responses)/.test(t)) return null;
      return 'notfound';
    }
    return null;
  }
  function drawFailureFlags(r) {
    var pu = drawProtocolUnsupportedInfo(r);
    var terminal = pu.unsupported ? null : drawTerminalKind(r && r.status, String((r && r.error) || '') + ' ' + String((r && r.body) || ''));
    return { ambiguous: drawAmbiguousFailure(r), protocolUnsupported: pu.unsupported, respOnlyHint: pu.respOnly, terminal: terminal };
  }
  async function drawPostWithHeaderHeal(st, cred, url, shape, authHeaders, bodyStr, timeoutMs, runCtx) {
    var h0 = buildDrawHeadersForStation(st, cred, shape, authHeaders, '');
    var r = await httpJsonCallFull(url, 'POST', h0, bodyStr, timeoutMs, runCtx || null);
    if (r && !r.ok && !r.cancelled && isDrawTransientFailure(r) && !(runCtx && runCtx.aborted)) {
      await raceWithRunAbort(runCtx, sleepMs(Number(r.status) === 429 ? 2500 : 1200));
      if (!(runCtx && runCtx.aborted)) {
        var rRetry = await httpJsonCallFull(url, 'POST', h0, bodyStr, timeoutMs, runCtx || null);
        if (rRetry && (rRetry.ok || Number(rRetry.status) > 0 || !r)) r = rRetry;
      }
    }
    /* 403 不做 UA 换头重发：不能假设未计费 */
    return r;
  }
  async function tryDrawViaImagesEndpoint(cand, promptText, ratio, refPayloads, runCtx) {
    var base = effApiBase(cand.st).replace(/\/+$/, '');
    var key = pickPrimaryKey(cand.cred);
    var authH = { Authorization: 'Bearer ' + key };
    var sizeStr = ratioToSizeForModel(ratio, cand.model);
    var isGptImg = /gpt-image/i.test(cand.model);
    var reqBody = { model: cand.model, prompt: promptText, n: 1, size: sizeStr };
    if (!isGptImg) reqBody.response_format = 'b64_json';
    if (/flux|imagen|seedream|ideogram|recraft|sd/i.test(cand.model)) reqBody.aspect_ratio = ratio;
    /* /images/generations 标准字段不含参考图输入：image/images 为非标字段，
       严格中转会 400、宽松中转会静默丢参考图照样扣费，一律不发。
       带参考图时调用方不走本端点（见 runAiImageGeneration attempts 过滤）。 */
    var r = await drawPostWithHeaderHeal(cand.st, cand.cred, base + '/images/generations', 'images', authH, JSON.stringify(reqBody), 180000, runCtx);
    var imgs = (r && r.ok && !drawRespTruncated(r)) ? extractImagesFromDrawResponse(r.body, promptText) : [];
    if (imgs.length) return { ok: true, images: imgs, via: '/images/generations' };
    /* 400/422 不精简重发：不能假设未计费 */
    return Object.assign({ ok: false, status: r ? r.status : 0, error: drawRespTruncated(r) ? '生成响应被截断/未完整接收，图片可能已生成并扣费，未自动重试' : extractShortHttpErr(r) }, drawFailureFlags(r));
  }

  async function tryDrawViaChatEndpoint(cand, promptText, ratio, refPayloads, runCtx, useStream) {
    var base = effApiBase(cand.st).replace(/\/+$/, '');
    var key = pickPrimaryKey(cand.cred);
    var authH = { Authorization: 'Bearer ' + key, Accept: useStream ? 'text/event-stream, application/json' : 'application/json' };
    var textPart = promptText + ((ratio && promptText.indexOf(ratio) < 0) ? (' (aspect ratio ' + ratio + ')') : '');
    var content = textPart;
    if (refPayloads && refPayloads.length) {
      /* 参考图在前（保序）、指令在后：模型先看图再读修改要求 */
      content = refPayloads.map(function (rp) {
        return { type: 'image_url', image_url: { url: rp.dataUri } };
      });
      content.push({ type: 'text', text: textPart });
    }
    var chatBody = { model: cand.model, messages: [{ role: 'user', content: content }], stream: !!useStream };
    var addedMod = false;
    if (isGeminiNativeDrawModel(cand.model)) { chatBody.modalities = ['image', 'text']; addedMod = true; }
    var r = await drawPostWithHeaderHeal(cand.st, cand.cred, base + '/chat/completions', 'chat', authH, JSON.stringify(chatBody), 180000, runCtx);
    var imgs = (r && r.ok && !drawRespTruncated(r)) ? extractImagesFromDrawResponse(r.body, promptText) : [];
    if (imgs.length) return { ok: true, images: imgs, via: useStream ? '/chat/completions(流式保活)' : '/chat/completions' };
    /* 400/422 不精简重发：不能假设未计费 */
    return Object.assign({ ok: false, status: r ? r.status : 0, error: drawRespTruncated(r) ? '生成响应被截断/未完整接收，图片可能已生成并扣费，未自动重试' : extractShortHttpErr(r) }, drawFailureFlags(r));
  }

  async function tryDrawViaResponses(cand, promptText, ratio, refPayloads, runCtx) {
    var base = effApiBase(cand.st).replace(/\/+$/, '');
    var key = pickPrimaryKey(cand.cred);
    var authH = { Authorization: 'Bearer ' + key };
    var textPart = promptText + ((ratio && promptText.indexOf(ratio) < 0) ? (' (aspect ratio ' + ratio + ')') : '');
    var input = textPart;
    if (refPayloads && refPayloads.length) {
      var content = refPayloads.map(function (rp) {
        return { type: 'input_image', image_url: rp.dataUri };
      });
      content.push({ type: 'input_text', text: textPart });
      input = [{ role: 'user', content: content }];
    }
    var body = { model: cand.model, input: input, tools: [{ type: 'image_generation' }] };
    var r = await drawPostWithHeaderHeal(cand.st, cand.cred, base + '/responses', 'responses', authH, JSON.stringify(body), 180000, runCtx);
    var imgs = (r && r.ok && !drawRespTruncated(r)) ? extractImagesFromDrawResponse(r.body, promptText) : [];
    if (imgs.length) return { ok: true, images: imgs, via: '/responses' };
    return Object.assign({ ok: false, status: r ? r.status : 0, error: drawRespTruncated(r) ? '生成响应被截断/未完整接收，图片可能已生成并扣费，未自动重试' : extractShortHttpErr(r) }, drawFailureFlags(r));
  }

  async function tryDrawViaGeminiNative(cand, promptText, ratio, refPayloads, runCtx) {
    var base = effApiBase(cand.st).replace(/\/+$/, '').replace(/\/v1$/i, '');
    var key = pickPrimaryKey(cand.cred);
    var authH = { 'x-goog-api-key': key, Authorization: 'Bearer ' + key };
    var parts = [];
    if (refPayloads && refPayloads.length) {
      refPayloads.forEach(function (rp) {
        parts.push({ inlineData: { mimeType: rp.mime, data: rp.b64 } });
      });
    }
    parts.push({ text: promptText });
    var body = {
      contents: [{ role: 'user', parts: parts }],
      generationConfig: { responseModalities: ['IMAGE', 'TEXT'], imageConfig: { aspectRatio: ratio || '1:1' } }
    };
    var url = base + '/v1beta/models/' + encodeURIComponent(cand.model) + ':generateContent';
    var r = await drawPostWithHeaderHeal(cand.st, cand.cred, url, 'gemini', authH, JSON.stringify(body), 180000, runCtx);
    var imgs = (r && r.ok && !drawRespTruncated(r)) ? extractImagesFromDrawResponse(r.body, promptText) : [];
    if (imgs.length) return { ok: true, images: imgs, via: 'Gemini原生' };
    /* 400/422 不精简重发：不能假设未计费 */
    return Object.assign({ ok: false, status: r ? r.status : 0, error: drawRespTruncated(r) ? '生成响应被截断/未完整接收，图片可能已生成并扣费，未自动重试' : extractShortHttpErr(r) }, drawFailureFlags(r));
  }

  async function runAiImageGeneration(promptText, ratio, refImages, boundRunCtx, overrideDrawTarget) {
    var rc = boundRunCtx || getSessionRunState(activeChatId);
    var imgGen = rc.runGen || 0;
    var imgDead = function () { return runStaleOrAborted(rc, imgGen); };
    var refPayloads = buildRefImagePayloads(refImages);
    var refNote = '';
    if (Array.isArray(refImages) && refImages.length) {
      refNote = '参考图 ' + refImages.length + ' 张，实际带入 ' + refPayloads.length + ' 张' + (refPayloads.dropped ? ('（' + refPayloads.dropped + ' 张超上限 3 张或读取失败，未带入）') : '');
    }
    /* P1 真实性：参考图全部读不到时停止生成，不拿纯文本图冒充改图（也不扣费） */
    if (Array.isArray(refImages) && refImages.length && !refPayloads.length) {
      return { ok: false, refDroppedAll: true, refNote: refNote, error: '参考图全部读取失败（' + refImages.length + ' 张未带入），已停止生成、未扣费；请重新附加参考图后再试' };
    }
    var cands = collectDrawModelCandidates(refPayloads.length > 0, overrideDrawTarget || null);
    if (!cands.length) {
      return { ok: false, noDrawModel: true, refNote: refNote, error: cands.manualUnavailable ? ('指定画图模型「' + cands.manualUnavailable + '」当前不可用（站点已删除/账号停用/无密钥），请重新点选画图模型') : '请先点选模型指定画图模型' };
    }
    var candCap = 8, candTruncated = Math.max(0, cands.length - candCap), skippedNoKey = 0;

    var errs = [];
    var authDeadAccts = {};
    for (var i = 0; i < cands.length && i < candCap && !imgDead(); i++) {
      var cand = cands[i];
      if (authDeadAccts[cand.st.id + '::' + cand.acct.id]) continue;
      var key = pickPrimaryKey(cand.cred);
      if (!key) { skippedNoKey++; continue; }
      if (imgDead()) return { ok: false, cancelled: true, error: '已取消画图' };
      var stLabel = acctDisplayName(cand.st, cand.acct);
      var drawSig = cand.st.id + '::' + cand.acct.id + '::' + cand.model;
      var attempts = [];
      if (drawModelHealth[drawSig] && drawModelHealth[drawSig].respOnly) {
        /* 已知 responses-only：直走 Responses，不先撞 images/chat */
        attempts = ['responses']; /* respOnly 名实一致 */
      } else if (isGeminiNativeDrawModel(cand.model)) {
        attempts = ['chat-stream', 'chat', 'gemini', 'responses', 'images']; /* chat-stream→chat→responses→images，gemini 原生插在 chat 后、images 垫底 */
      } else if (isChatWrappedDrawModel(cand.model) || refPayloads.length > 0) {
        attempts = ['chat-stream', 'chat', 'responses', 'images'];
      } else {
        attempts = ['images', 'responses', 'chat-stream', 'chat'];
      }
      /* 带参考图不走 /images/generations：标准字段带不了参考图，
         去了只会静默丢图照样扣费；参考图只走 chat/responses/gemini。 */
      if (refPayloads.length > 0) attempts = attempts.filter(function (m) { return m !== 'images'; });

      var candErr = '', candMode = '', candErrs = [];
      for (var ai = 0; ai < attempts.length && !imgDead(); ai++) {
        var mode = attempts[ai];
        var modeLbl = mode === 'chat-stream' ? '流式对话' : (mode === 'chat' ? '对话' : (mode === 'images' ? '生图接口' : (mode === 'responses' ? 'Responses' : 'Gemini')));
        rc.statusText = '🎨 画图 (' + ratio + ') · ' + cand.model + ' @ ' + stLabel + ' · ' + modeLbl;
        if (!rc.sessId || rc.sessId === activeChatId) syncChatTopbar();
        var attemptP = null;
        if (mode === 'images') attemptP = tryDrawViaImagesEndpoint(cand, promptText, ratio, refPayloads, rc);
        else if (mode === 'chat-stream') attemptP = tryDrawViaChatEndpoint(cand, promptText, ratio, refPayloads, rc, true);
        else if (mode === 'chat') attemptP = tryDrawViaChatEndpoint(cand, promptText, ratio, refPayloads, rc, false);
        else if (mode === 'responses') attemptP = tryDrawViaResponses(cand, promptText, ratio, refPayloads, rc);
        else if (mode === 'gemini') attemptP = tryDrawViaGeminiNative(cand, promptText, ratio, refPayloads, rc);
        var res = await raceWithRunAbort(rc, attemptP);
        if (!res || res.__runAborted || imgDead()) return { ok: false, cancelled: true, error: '已取消画图' };
        if (res && res.ok && res.images && res.images.length) {
          drawModelHealth[drawSig] = { ok: true, at: Date.now(), respOnly: !!(drawModelHealth[drawSig] && drawModelHealth[drawSig].respOnly) };
          saveChatHealthStore();
          var persisted = await persistDrawImagesForStorage(res.images, rc);
          var persistNote = persisted.persistFailed ? ('⚠ ' + persisted.persistFailed + ' 张图片落盘失败' + (persisted.persistError ? ('（' + persisted.persistError + '）') : '') + '，当前可查看，重启后可能丢失，请立即保存到下载目录') : '';
          return { ok: true, model: cand.model, stName: stLabel, via: res.via, images: persisted, refNote: refNote, persistNote: persistNote, actualSizeNote: actualSizeNote(ratio, cand.model) };
        }
        if (res && res.error) { candErr = res.error; candMode = mode; candErrs.push(modeLbl + ': ' + res.error); }
        else if (res && !res.ok) { candErr = '未返回图像（无错误信息）'; candErrs.push(modeLbl + ': ' + candErr); }
        if (res && res.protocolUnsupported) {
          /* 明确协议不支持：生成前确定性拒绝、未扣费，兜底其它协议。
             指向 Responses（或 chat 协议被拒）时置 respOnly 并立即落盘、
             跳过剩余 chat、把 Responses 提到下一枪——此分支必须在
             ambiguous 停止之前，否则 respOnly 永远是死代码。 */
          var wantResp = mode !== 'responses' && (!!res.respOnlyHint || mode === 'chat' || mode === 'chat-stream');
          if (wantResp) {
            /* respOnly 只在报错明示 respOnlyHint 时落盘，泛化协议
               不支持只本轮换路，不误落盘 */
            if (res.respOnlyHint) {
              var prevDh = drawModelHealth[drawSig] || {};
              drawModelHealth[drawSig] = { ok: prevDh.ok, at: Date.now(), respOnly: true };
              saveChatHealthStore();
            }
            attempts = attempts.filter(function (m, mi) { return mi <= ai || (m !== 'chat' && m !== 'chat-stream'); });
            var rIdx = attempts.indexOf('responses');
            if (rIdx > ai + 1) { attempts.splice(rIdx, 1); attempts.splice(ai + 1, 0, 'responses'); }
            else if (rIdx < 0) attempts.splice(ai + 1, 0, 'responses');
          }
          continue;
        }
        if (res && res.ambiguous) {
          /* P1 防双扣：结果不确定（200无图/超时/5xx/泛化400/403/429）停止一切协议与候选重试 */
          errs.push(cand.model + '(' + stLabel + ') ' + candErrs.join('；') + '（结果不确定，未自动重试防重复扣费）');
          return { ok: false, refNote: refNote, ambiguous: true, error: errs.join(' | ') + (candTruncated ? ('（候选共 ' + cands.length + ' 个，其余 ' + candTruncated + ' 个未尝试）') : '') };
        }
        if (res && res.terminal === 'auth') {
          /* W28：401/403 停该站同账号全部协议与候选，不同站候选可继续 */
          authDeadAccts[cand.st.id + '::' + cand.acct.id] = true;
          break;
        }
        if (res && res.terminal === 'notfound') {
          /* W28：普通 404 停该候选协议，换下一候选，不空转 */
          break;
        }
      }
      if (!imgDead()) {
        var keepRespOnly = !!(drawModelHealth[drawSig] && drawModelHealth[drawSig].respOnly);
        drawModelHealth[drawSig] = { ok: false, at: Date.now(), respOnly: keepRespOnly, err: String(candErr || '').slice(0, 240) };
        saveChatHealthStore();
      }
      if (candErrs.length) errs.push(cand.model + '(' + stLabel + ') ' + candErrs.join('；'));
    }
    if (imgDead()) return { ok: false, cancelled: true, error: '已取消画图' };
    var tailNotes = [];
    if (skippedNoKey) tailNotes.push(skippedNoKey + ' 个候选因无密钥被跳过');
    if (candTruncated) tailNotes.push('候选共 ' + cands.length + ' 个，仅尝试前 ' + candCap + ' 个，其余 ' + candTruncated + ' 个未尝试');
    var finalErr = errs.length ? errs.join(' | ') : (skippedNoKey ? '所有画图候选均无可用密钥，未发出生成请求' : '所有画图模型均未返回图像');
    if (tailNotes.length) finalErr += '（' + tailNotes.join('；') + '）';
    return { ok: false, refNote: refNote, error: finalErr };
  }

  async function sendChatDrawPrompt(userText, imgSnap, selectedRatio, opts) {
    opts = opts || {};
    var sess = activeChatSess();
    /* 编辑重发时输入框可能带 🎨 [比例] 展示前缀，剥掉不污染提示词/锚点 */
    var prompt = String(userText || '').trim().replace(/^🎨\s*\[[^\]]+\]\s*/, '').trim() || '根据参考图生成一张高清艺术作品';
    var explicitImgs = Array.isArray(imgSnap) ? imgSnap.slice() : [];

    /* 锚点在截断/编辑改写 messages 之前按上界取：编辑/重新生成时当前条
       及其之后不算锚点，普通发送时上一轮全部可锚。 */
    var anchorMaxIdx = (typeof opts.editIdx === 'number') ? opts.editIdx - 1
      : ((typeof opts.truncateAfterIdx === 'number') ? opts.truncateAfterIdx - 1 : sess.messages.length - 1);
    var anchorPrompt = lastDrawPromptAnchor(sess, anchorMaxIdx);
    var anchorRef = lastGeneratedDrawRef(sess, anchorMaxIdx);

    var drawRb = (Array.isArray(opts.origMessagesSnap)) ? {
      messages: cloneChatMessagesSnap(opts.origMessagesSnap),
      title: (typeof opts.origTitle === 'string') ? opts.origTitle : sess.title,
      restored: false,
      committed: false
    } : null;
    if (typeof opts.editIdx === 'number' && sess.messages[opts.editIdx]) {
      /* 比例徽章等截断后按锚点上界统一计算（见下方 eff），此处先占位 */
      sess.messages[opts.editIdx] = Object.assign({}, sess.messages[opts.editIdx], {
        content: '🎨 ' + prompt,
        rawDrawPrompt: prompt,
        images: explicitImgs
      });
      sess.messages.splice(opts.editIdx + 1);
    } else if (typeof opts.truncateAfterIdx === 'number') {
      sess.messages.splice(opts.truncateAfterIdx + 1);
    }

    /* 重画/改图必须有锚点，不得把「再画一张/把头发改成红色」裸发给模型乱画：
       重画按上一提示词锚点（含累积修改）重画、不带参考图；改图带上一张
       生成图作参考，无图时退到提示词锚点；两者皆无则不发请求、如实报错。
       effPrompt 只进请求，用户消息仍存原始 prompt 供后续锚点链使用。 */
    var isRedraw = isDrawRedrawPrompt(prompt);
    var isEdit = isDrawEditPrompt(prompt);
    var effPrompt = prompt;
    var drawNoAnchor = false;
    var refMissingNote = '';
    var reqRefImgs = explicitImgs.slice();
    if (!explicitImgs.length && (isRedraw || isEdit)) {
      if (isEdit && !isRedraw) {
        if (anchorRef) {
          reqRefImgs = [anchorRef];
          effPrompt = '基于参考图（上一张生成图）修改：' + prompt +
            (anchorPrompt ? ('。原图提示词：' + anchorPrompt) : '') + '。未提及的部分保持不变。';
        } else if (anchorPrompt) {
          refMissingNote = '上一张生成图不可用作参考图（外链或已剥落），本次仅按上一提示词修改，未带参考图';
          effPrompt = anchorPrompt + '。修改要求：' + prompt + '。未提及的部分保持不变。';
        } else drawNoAnchor = true;
      } else if (anchorPrompt) {
        effPrompt = anchorPrompt + '。重新生成一张（' + prompt + '），保持同一主题与构图，细节可自然变化。';
      } else if (anchorRef) {
        reqRefImgs = [anchorRef];
        effPrompt = '参考所附的上一张生成图，重新生成一张同主题图片（' + prompt + '），构图与细节可自然变化。';
      } else drawNoAnchor = true;
    } else if (explicitImgs.length && isEdit && !isRedraw) {
      effPrompt = '基于参考图修改：' + prompt + '。未提及的部分保持不变。';
    }
    var eff = resolveEffectiveDrawRatio(prompt, selectedRatio || sessDrawRatio(sess) || 'auto', reqRefImgs, sess);
    var finalRatio = eff.ratio;
    var ratioBadge = eff.autoReason ? (finalRatio + '·' + eff.autoReason) : finalRatio;
    if (typeof opts.editIdx === 'number' && sess.messages[opts.editIdx]) {
      sess.messages[opts.editIdx] = Object.assign({}, sess.messages[opts.editIdx], {
        content: '🎨 [' + ratioBadge + '] ' + prompt, rawDrawPrompt: prompt, images: explicitImgs
      });
    }

    if (!opts.reuseUserMsg) {
      if (!sess.messages.length) sess.title = ('🎨 ' + prompt).slice(0, 22);
      sess.messages.push({ role: 'user', content: '🎨 [' + ratioBadge + '] ' + prompt, rawDrawPrompt: prompt, images: explicitImgs, at: Date.now() });
      chatAttachedImages = []; syncChatPinnedChips();
    }
    var effDrawTarget = (opts && opts.drawTarget && opts.drawTarget.model) ? opts.drawTarget : null;
    var pinnedLabel = (effDrawTarget && effDrawTarget.model) || ((chatCfg.drawModel && chatCfg.drawModel.model) ? chatCfg.drawModel.model : '未选画图模型');
    var aMsg = {
      role: 'assistant', content: '', reasoning: '', cards: [],
      stName: 'AI 画图', model: pinnedLabel,
      isDrawMsg: true, drawRatioReq: selectedRatio || sessDrawRatio(sess) || 'auto', drawRatioUsed: finalRatio,
      streaming: true, ttftMs: 0, totalMs: 0, error: '', at: Date.now()
    };
    var cId = genUniqueId('drw');
    aMsg.cards.push({ id: cId, kind: 'images', tool: 'generate_image', badge: 'DRAW', title: '正在生成 (' + ratioBadge + ')…', status: 'running', images: [] });
    var runCtx = getSessionRunState(sess.id);
    if (drawRb) runCtx._activeRollbackCtx = drawRb;
    var isActiveView = function () { return sess.id === activeChatId; };
    sess.messages.push(aMsg);
    if (!drawRb) saveChatSessions(sess.wsId);
    var drawGen = beginChatRunGen(runCtx);
    runCtx.running = true; runCtx.isDrawRun = true; runCtx.aborted = false; runCtx.paused = false;
    taskKeepAliveAcquire('镜站 · AI 画图运行中');
    runCtx.statusText = 'AI 画图中 (' + ratioBadge + ')…';
    syncChatTopbar(); renderChatMessages(true);
    var t0 = Date.now();
    var drawOk = false;
    try {
      var res = drawNoAnchor
        ? { ok: false, noAnchor: true, error: '没有可锚定的上一张生成图或上一提示词，无法' + (isRedraw ? '重画' : '改图') + '；请先画一张，或写明要画的内容' }
        : await runAiImageGeneration(effPrompt, finalRatio, reqRefImgs, runCtx, effDrawTarget);
      aMsg.totalMs = Date.now() - t0;
      var card = aMsg.cards[0];
      if (runCtx.aborted || (runCtx.runGen || 0) !== drawGen || (res && res.cancelled)) {
        card.status = 'stopped'; if (!card.summary) card.summary = '已停止';
        card.title = '已停止生成 (' + ratioBadge + ')';
        aMsg.error = '';
        if (!aMsg.content) aMsg.content = '已停止画图。';
      } else if (res && res.ok && Array.isArray(res.images) && res.images.length) {
        drawOk = true;
        rememberSessDrawRatio(sess, finalRatio);
        aMsg.stName = res.stName || 'AI 画图';
        aMsg.model = res.model || pinnedLabel;
        card.status = 'ok';
        card.images = res.images;
        card.title = aMsg.model + ' · ' + ratioBadge + (res.via ? (' · ' + res.via) : '');
        aMsg.content = '已生成图片（比例 **' + finalRatio + '**' + (eff.autoReason ? (' · ' + eff.autoReason) : '') + '）' + (res.actualSizeNote || '') + '，点击图片可高清查看或一键保存到手机下载目录。' + (res.refNote ? ('\n' + res.refNote + '。') : '') + (res.persistNote ? ('\n' + res.persistNote + '。') : '') + (refMissingNote ? ('\n' + refMissingNote + '。') : '');
        card.summary = [refMissingNote, res.persistNote || ''].filter(Boolean).join('\n');
      } else {
        card.status = 'err'; card.kind = 'info';
        card.title = '生成失败 (' + ratioBadge + ')';
        card.summary = ((res && res.error) || '画图失败') + ((res && res.refNote) ? (' · ' + res.refNote) : '');
        aMsg.error = (res && res.error) || '画图失败';
        if (res && res.noDrawModel) aMsg.content = '提示：点击上方「选模型」可手动指定你中转站里实际可用的画图模型。';
      }
    } catch (drawErr) {
      if (!runCtx.aborted) {
        var errTxt = '画图执行异常：' + String((drawErr && drawErr.message) || drawErr || '未知错误');
        aMsg.error = errTxt;
        if (aMsg.cards && aMsg.cards[0]) {
          aMsg.cards[0].status = 'err'; aMsg.cards[0].kind = 'info';
          aMsg.cards[0].title = '生成失败 (' + ratioBadge + ')';
          aMsg.cards[0].summary = errTxt;
        }
      }
    } finally {
      taskKeepAliveRelease();
      aMsg.streaming = false;
      var genCurrent = ((runCtx.runGen || 0) === drawGen);
      if (runCtx._activeRollbackCtx === drawRb) runCtx._activeRollbackCtx = null;
      if (genCurrent) { runCtx.running = false; runCtx.isDrawRun = false; runCtx.statusText = ''; }
      var didDrawRb = false;
      if (genCurrent && drawRb && !drawRb.restored && (!drawOk || runCtx.aborted || aMsg.error)) {
        didDrawRb = restoreSessionFromRollback(sess, drawRb, isActiveView() ? (runCtx.aborted ? '已中止并恢复原对话内容' : ('画图失败，已恢复原对话：' + String(aMsg.error || '').slice(0, 44))) : '');
      } else if (drawRb && !drawRb.restored) { drawRb.committed = true; }
      if (!genCurrent) { /* 迟到收尾：不渲染不提示，避免盖掉新一轮 */ }
      else if (!didDrawRb) {
        saveChatSessions(sess.wsId); syncChatTopbar();
        if (isActiveView()) renderChatMessages(true);
        else if (!runCtx.aborted) tipMsg(drawOk ? '✓ 后台画图任务已完成' : ('✕ 后台画图失败' + (aMsg.error ? ('：' + String(aMsg.error).slice(0, 60)) : '')));
      } else { syncChatTopbar(); }
    }
  }

  function toggleChatDrawMode(forceVal) {
    setSessDrawMode((forceVal !== undefined) ? !!forceVal : !sessDrawMode());
    if (sessDrawMode() && sessPkMode()) setSessPkMode(false);
    syncChatTopbar();
    if (sessDrawMode()) {
      var lbl = sessDrawRatio() === 'auto' ? '自动按提示词识别比例' : ('锁定比例 ' + sessDrawRatio());
      tipMsg('🎨 已开启 AI 画图模式（' + lbl + '）');
    } else {
      tipMsg('已退出画图模式');
    }
  }
  function cycleChatDrawRatio() {
    var i = CHAT_DRAW_RATIOS.indexOf(sessDrawRatio());
    setSessDrawRatio(CHAT_DRAW_RATIOS[(i + 1) % CHAT_DRAW_RATIOS.length]);
    syncChatTopbar();
    tipMsg(sessDrawRatio() === 'auto' ? '画图比例：自动根据提示词识别' : ('画图比例已锁定为 ' + sessDrawRatio()));
  }

  /* ---------- 内置 HTML5 Canvas 手绘 / 截图标注画板（含粗细调节、原生选底图、草图生图） ---------- */
  var _sk = { tool: 'pen', color: '#ef4444', sizeIdx: 1, drawing: false, sx: 0, sy: 0, snap: null, history: [], inited: false };
  var SKETCH_SIZES = [{ label: '细', pen: 3, eraser: 16 }, { label: '中', pen: 6, eraser: 28 }, { label: '粗', pen: 12, eraser: 46 }];
  function openChatSketchBoard() {
    var ov = document.getElementById('chatSketchOverlay'); if (!ov) return;
    ov.classList.add('open'); layerPush('chatSketch');
    initSketchCanvasIfNeeded();
  }
  function closeChatSketchBoard() {
    _sk.drawing = false; _sk.snap = null;
    var ov = document.getElementById('chatSketchOverlay');
    if (ov) ov.classList.remove('open');
    layerPop('chatSketch');
  }
  function cycleSketchSize() {
    _sk.sizeIdx = (_sk.sizeIdx + 1) % SKETCH_SIZES.length;
    var btn = document.getElementById('sketchSizeBtn');
    if (btn) btn.textContent = '笔触:' + SKETCH_SIZES[_sk.sizeIdx].label;
  }
  function initSketchCanvasIfNeeded() {
    var cv = document.getElementById('chatSketchCanvas'); if (!cv) return;
    if (_sk.inited) return;
    _sk.inited = true;
    var ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
    _sk.history = [cv.toDataURL('image/png')];
    function getPt(ev) {
      var r = cv.getBoundingClientRect();
      var cx = (ev.touches && ev.touches[0]) ? ev.touches[0].clientX : ev.clientX;
      var cy = (ev.touches && ev.touches[0]) ? ev.touches[0].clientY : ev.clientY;
      return { x: (cx - r.left) * (cv.width / Math.max(1, r.width)), y: (cy - r.top) * (cv.height / Math.max(1, r.height)) };
    }
    function startDraw(ev) {
      if (ev.touches && ev.touches.length > 1) return;
      ev.preventDefault();
      var pt = getPt(ev);
      _sk.drawing = true; _sk.sx = pt.x; _sk.sy = pt.y;
      _sk.snap = ctx.getImageData(0, 0, cv.width, cv.height);
      if (_sk.tool === 'pen' || _sk.tool === 'eraser') {
        ctx.beginPath(); ctx.moveTo(pt.x, pt.y);
      }
    }
    function moveDraw(ev) {
      if (!_sk.drawing) return;
      ev.preventDefault();
      var pt = getPt(ev);
      var sz = SKETCH_SIZES[_sk.sizeIdx] || SKETCH_SIZES[1];
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      if (_sk.tool === 'pen' || _sk.tool === 'eraser') {
        ctx.strokeStyle = _sk.tool === 'eraser' ? '#ffffff' : _sk.color;
        ctx.lineWidth = _sk.tool === 'eraser' ? sz.eraser : sz.pen;
        ctx.lineTo(pt.x, pt.y); ctx.stroke();
      } else {
        if (_sk.snap) ctx.putImageData(_sk.snap, 0, 0);
        ctx.strokeStyle = _sk.color; ctx.lineWidth = sz.pen;
        if (_sk.tool === 'rect') {
          ctx.strokeRect(_sk.sx, _sk.sy, pt.x - _sk.sx, pt.y - _sk.sy);
        } else if (_sk.tool === 'arrow') {
          ctx.beginPath(); ctx.moveTo(_sk.sx, _sk.sy); ctx.lineTo(pt.x, pt.y); ctx.stroke();
          var ang = Math.atan2(pt.y - _sk.sy, pt.x - _sk.sx), hl = 18 + sz.pen * 1.5;
          ctx.beginPath();
          ctx.moveTo(pt.x, pt.y);
          ctx.lineTo(pt.x - hl * Math.cos(ang - Math.PI / 6), pt.y - hl * Math.sin(ang - Math.PI / 6));
          ctx.moveTo(pt.x, pt.y);
          ctx.lineTo(pt.x - hl * Math.cos(ang + Math.PI / 6), pt.y - hl * Math.sin(ang + Math.PI / 6));
          ctx.stroke();
        }
      }
    }
    function endDraw() {
      if (!_sk.drawing) return;
      _sk.drawing = false; _sk.snap = null;
      _sk.history.push(cv.toDataURL('image/png'));
      if (_sk.history.length > 20) _sk.history.shift();
    }
    cv.addEventListener('touchstart', startDraw, { passive: false });
    cv.addEventListener('touchmove', moveDraw, { passive: false });
    cv.addEventListener('touchend', endDraw);
    cv.addEventListener('touchcancel', endDraw);
    cv.addEventListener('mousedown', startDraw);
    window.addEventListener('mousemove', function (e) { if (_sk.drawing) moveDraw(e); });
    window.addEventListener('mouseup', endDraw);
  }
  function setSketchTool(t) {
    _sk.tool = t;
    Array.prototype.forEach.call(document.querySelectorAll('#chatSketchOverlay .sketch-tool-btn[data-tool]'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-tool') === t);
    });
  }
  function setSketchColor(c) {
    _sk.color = c;
    Array.prototype.forEach.call(document.querySelectorAll('#sketchColorRow .sketch-dot'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-c') === c);
    });
  }
  function sketchUndo() {
    var cv = document.getElementById('chatSketchCanvas'); if (!cv || _sk.history.length <= 1) { tipMsg('已是最初画布'); return; }
    _sk.history.pop();
    var img = new Image();
    img.onload = function () { var ctx = cv.getContext('2d'); ctx.clearRect(0, 0, cv.width, cv.height); ctx.drawImage(img, 0, 0, cv.width, cv.height); };
    img.src = _sk.history[_sk.history.length - 1];
  }
  function sketchClear() {
    var cv = document.getElementById('chatSketchCanvas'); if (!cv) return;
    var ctx = cv.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
    _sk.history.push(cv.toDataURL('image/png'));
    tipMsg('画板已清空');
  }
  function drawDataUrlOntoSketch(dataUrl) {
    var img = new Image();
    img.onload = function () {
      var cv = document.getElementById('chatSketchCanvas'); if (!cv) return;
      var ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
      var sc = Math.min(cv.width / Math.max(1, img.width), cv.height / Math.max(1, img.height));
      var dw = img.width * sc, dh = img.height * sc;
      ctx.drawImage(img, (cv.width - dw) / 2, (cv.height - dh) / 2, dw, dh);
      _sk.history.push(cv.toDataURL('image/png'));
      tipMsg('✓ 已导入底图，可直接红框/箭头标注');
    };
    img.src = dataUrl;
  }
  async function triggerSketchBgPick() {
    if (window.MuseBridge && typeof MuseBridge.chatPickImages === 'function') {
      var r = await callWsNative('chatPickImages', []);
      if (r && r.ok && Array.isArray(r.images) && r.images[0]) {
        var im0 = r.images[0];
        var b64 = im0.id && typeof MuseBridge.chatReadAttachBase64 === 'function' ? MuseBridge.chatReadAttachBase64(im0.id) : '';
        if (im0.id && typeof MuseBridge.chatDeleteAttach === 'function') { try { MuseBridge.chatDeleteAttach(im0.id); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:1653', e); } }
        if (b64) { drawDataUrlOntoSketch('data:image/jpeg;base64,' + b64); return; }
        if (im0.thumb) { drawDataUrlOntoSketch(im0.thumb); return; }
      }
      if (r && r.cancelled) return;
    }
    var fi = document.getElementById('chatSketchBgInput');
    if (fi) { fi.value = ''; fi.click(); }
  }
  function onSketchBgFilePicked(inp) {
    if (!inp || !inp.files || !inp.files[0]) return;
    var fr = new FileReader();
    fr.onload = function () { drawDataUrlOntoSketch(String(fr.result || '')); };
    fr.readAsDataURL(inp.files[0]);
  }
  function saveSketchToPhoneDownloads() {
    var cv = document.getElementById('chatSketchCanvas');
    if (!cv) { tipMsg('保存失败：画板未就绪'); return; }
    var dataUrl = '';
    try { dataUrl = cv.toDataURL('image/png'); } catch (eCv) { tipMsg('保存失败：画板导出异常 ' + String((eCv && eCv.message) || eCv)); return; }
    if (!dataUrl || dataUrl.indexOf('data:image/') !== 0) { tipMsg('保存失败：画板导出为空'); return; }
    var fname = 'jingzhan-sketch-' + Date.now() + '.png';
    if (typeof downloadBase64FileToPhone === 'function') {
      var pSave = downloadBase64FileToPhone(fname, 'image/png', dataUrl);
      if (pSave && typeof pSave.catch === 'function') pSave.catch(function (eS) { tipMsg('保存失败：' + String((eS && eS.message) || eS)); });
    } else if (window.MuseBridge && typeof MuseBridge.saveBase64ToDownloads === 'function') {
      callWsNative('saveBase64ToDownloads', [fname, 'image/png', dataUrl]).then(function (r) {
        tipMsg((r && r.ok) ? ('✓ 已保存至下载目录：' + (r.path || fname)) : ('保存失败：' + ((r && r.error) || '未知错误')));
      }, function (eS2) { tipMsg('保存失败：' + String((eS2 && eS2.message) || eS2)); });
    } else {
      tipMsg('保存失败：当前环境不支持保存到下载目录');
    }
  }
  function attachSketchToChat(enableDrawMode) {
    var cv = document.getElementById('chatSketchCanvas');
    if (!cv) { tipMsg('附加失败：画板未就绪'); return; }
    if (chatAttachedImages.length >= 4) { tipMsg('附加失败：单次最多附加 4 张参考图'); return; }
    var dataUrl = cv.toDataURL('image/jpeg', 0.90);
    var fname = (enableDrawMode ? '草图参考-' : '画板标注-') + fmtTime(Date.now()).replace(':', '') + '.jpg';
    var pushed = false;
    if (window.MuseBridge && typeof MuseBridge.chatSaveDataUriAttach === 'function') {
      try {
        var res = JSON.parse(MuseBridge.chatSaveDataUriAttach(dataUrl, fname) || '{}');
        if (res && res.ok && res.item) {
          chatAttachedImages.push(res.item);
          pushed = true;
        }
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:1700', e); }
    }
    if (!pushed) {
      var b64 = dataUrl.split(',')[1] || '';
      chatAttachedImages.push({ id: '', name: fname, mime: 'image/jpeg', width: cv.width, height: cv.height, thumb: dataUrl, memBase64: b64 });
    }
    if (enableDrawMode) { setSessDrawMode(true); setSessPkMode(false); }
    syncChatPinnedChips(); syncChatTopbar(); closeChatSketchBoard();
    tipMsg(enableDrawMode ? '✓ 已附加草图并开启 🎨 画图模式，输入描述即可图生图' : '✓ 画板图像已附加到对话');
  }

  /* ---------- 双模型同题对比（PK 测速模式） ---------- */
  function toggleChatPkMode(forceVal) {
    setSessPkMode((forceVal !== undefined) ? !!forceVal : !sessPkMode());
    if (sessPkMode() && sessDrawMode()) setSessDrawMode(false);
    syncChatTopbar();
    if (sessPkMode()) tipMsg('⚔️ 已开启双模型 PK 对比模式');
  }
  function pkSameTarget(a, b) {
    return !!(a && b && a.st && b.st && a.st.id === b.st.id &&
      ((a.acct && a.acct.id) || 'default') === ((b.acct && b.acct.id) || 'default') &&
      a.model === b.model);
  }
  function pickTwoPkTargets(userText, opts) {
    var sess = activeChatSess();
    var cands = collectAutoModelCandidates(classifyChatPromptIntent(userText, opts).key, opts);
    var healthy = cands.filter(function (c) { return !c.inCool && !(c.vr && c.vr.ok === false); });
    var pool = healthy.length >= 2 ? healthy : cands;
    var tA = null, tB = null;
    if (sess && sess.stId && sess.model && !chatCfg.autoSelectModel) {
      var stA = byId(sess.stId);
      if (stA) {
        var acA = acctByIdExact(stA, sess.acctId || 'default') || activeAcctOf(stA), crA = getCredFor(stA, acA) || {};
        if (!(typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(stA, acA)) && !(typeof isAcctBanned === 'function' && isAcctBanned(stA, acA)) && callKeysOf(crA, stA).length) tA = { st: stA, acct: acA, cred: crA, model: sess.model };
      }
    }
    if (!tA && pool.length) tA = pool[0];
    var _pkTgtB = sessPkTargetB(sess);
    if (_pkTgtB && _pkTgtB.stId && _pkTgtB.model) {
      var stB = byId(_pkTgtB.stId);
      if (stB) {
        var acB = acctByIdExact(stB, _pkTgtB.acctId || 'default') || activeAcctOf(stB), crB = getCredFor(stB, acB) || {};
        if (!(typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(stB, acB)) && !(typeof isAcctBanned === 'function' && isAcctBanned(stB, acB)) && callKeysOf(crB, stB).length) tB = { st: stB, acct: acB, cred: crB, model: _pkTgtB.model };
      }
    }
    if (tB && pkSameTarget(tA, tB)) tB = null; /* 显式B与A同目标:同题双付费无对比意义,改自动选 */
    if (!tB) {
      for (var i = 0; i < pool.length; i++) {
        var c = pool[i];
        if (!pkSameTarget(tA, c) && (!tA || c.model !== tA.model || c.st.id !== tA.st.id)) { tB = c; break; }
      }
    }
    if (pkSameTarget(tA, tB)) tB = null;
    return { tA: tA, tB: tB };
  }
  /* P1-12 PK：半截可采用（明示不完整）、单侧重试/续写、失败记健康、
     同站同 Key 错峰、流式草稿落盘、未采用侧不进历史 */
  function pkSideDraftOf(side) {
    side = side || {};
    return { stId: side.stId || '', acctId: side.acctId || 'default', stName: side.stName || '', model: side.model || '', content: side.content || '', reasoning: side.reasoning || '', ttftMs: side.ttftMs || 0, totalMs: side.totalMs || 0, error: side.error || '' };
  }
  function savePkDraft(sess, pkMsg, userText, immediate) {
    if (!sess || !pkMsg || !pkMsg.pk) return;
    saveChatDraftNative(sess.id, {
      sessId: sess.id, title: sess.title, wsId: sess.wsId || 'ws_workstation', mode: sess.mode,
      lastUserText: userText || '', partialText: pkMsg.pk.left.content || '', partialReasoning: pkMsg.pk.left.reasoning || '',
      pk: { left: pkSideDraftOf(pkMsg.pk.left), right: pkSideDraftOf(pkMsg.pk.right) }, at: Date.now()
    }, !!immediate);
  }
  function pkTargetOfSide(side) {
    if (!side || !side.stId || !side.model) return null;
    var st = byId(side.stId); if (!st) return null;
    var acct = acctByIdExact(st, side.acctId || 'default') || activeAcctOf(st);
    if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, acct)) return null;
    if (typeof isAcctBanned === 'function' && isAcctBanned(st, acct)) return null;
    var cred = getCredFor(st, acct) || {};
    if (!callKeysOf(cred, st).length) return null;
    return { st: st, acct: acct, cred: cred, model: side.model };
  }
  async function runPkSideOnce(sess, pkMsg, userText, apiMessages, target, side, subRc, parentGen, opts) {
    opts = opts || {};
    var runCtx = getSessionRunState(sess.id);
    var isActiveView = function () { return sess.id === activeChatId; };
    var subGen = beginChatRunGen(subRc);
    var dead = function () { return runStaleOrAborted(subRc, subGen) || !isRunGenCurrent(runCtx, parentGen) || runCtx.aborted; };
    var t0 = Date.now();
    var baseContent = opts.continueFrom ? String(side.content || '') : '';
    var baseReasoning = opts.continueFrom ? String(side.reasoning || '') : '';
    try {
      if (opts.delayMs > 0) {
        var waited = await raceWithRunAbort(runCtx, sleepMs(opts.delayMs));
        if ((waited && waited.__runAborted) || dead()) { side.interrupted = true; if (!side.error) side.error = '已停止（半截，可采用或单侧续写）'; return; }
      }
      var msgs = apiMessages;
      if (opts.continueFrom && baseContent) {
        msgs = apiMessages.concat([
          { role: 'assistant', content: baseContent },
          { role: 'user', content: '上一段回答中途中断。请紧接以下末尾内容继续写完剩余部分，不要重复前面已写内容：\n【已输出末尾锚点】\n' + baseContent.slice(-240) }
        ]);
      }
      var baseSys = (chatCfg.sysPrompt || '你是镜站内置 AI 助手。') + buildNowContextPrompt() + buildTruthfulnessPrompt() + buildLiveStationsContextPrompt() + buildWorkspaceMemoryPrompt(sess.wsId || 'ws_workstation', sess.id);
      /* P1-19: PK 不执行联网工具，明示模型本次未联网，不得冒充最新 */
      if (sessWebSearch(sess)) baseSys += '\n\n【重要】本次 PK 对比未联网搜索（PK 模式不支持联网工具）。回答涉及最新/实时信息时必须明确说明本次未联网、信息可能不是最新，禁止声称已联网查询。';
      var san = sanitizeMessagesForTarget(msgs, target.model);
      var turn = await runSelfHealingTurn(target.st, target.cred, target.model, baseSys, san.messages, 'none', function (dTxt, dThink, ttft) {
        if (dead()) return;
        if (!side.ttftMs && ttft > 0) side.ttftMs = ttft;
        side.content = opts.continueFrom ? mergeContinuationOverlap(baseContent, dTxt) : dTxt;
        side.reasoning = baseReasoning ? (baseReasoning + (dThink ? ('\n' + dThink) : '')) : dThink;
        savePkDraft(sess, pkMsg, userText, false);
        if (isActiveView()) scheduleChatRender(true);
      }, { runCtx: subRc, runGen: subGen, stripTools: true });
      side.totalMs = (opts.continueFrom ? (side.totalMs || 0) : 0) + (Date.now() - t0);
      if (dead() || (turn && turn.cancelled)) {
        if (turn && turn.text) side.content = opts.continueFrom ? mergeContinuationOverlap(baseContent, turn.text) : turn.text;
        side.interrupted = true;
        if (!side.error) side.error = '已停止（半截，可采用或单侧续写）';
        return;
      }
      if (turn && turn.ok) {
        if (!turn.truncated) recordModelLiveSuccess(target.st, target.acct, target.model, turn.ttftMs);
        side.content = opts.continueFrom ? mergeContinuationOverlap(baseContent, turn.text || '') : (turn.text || side.content);
        side.reasoning = turn.reasoning ? (baseReasoning ? (baseReasoning + '\n' + turn.reasoning) : turn.reasoning) : side.reasoning;
        if (!side.ttftMs && turn.ttftMs) side.ttftMs = turn.ttftMs;
        accumulateMsgUsage(side, turn.usage); /* P1-22 单侧续写累加 */
        side.truncated = !!turn.truncated;
        side.interrupted = !!turn.truncated;
        side.error = turn.truncated ? '输出被截断（达到长度上限），半截可采用或单侧续写' : '';
        finalizeMsgSpeedStats(side, target);
      } else {
        if (turn && turn.text) side.content = opts.continueFrom ? mergeContinuationOverlap(baseContent, turn.text) : turn.text;
        if (turn && turn.reasoning) side.reasoning = baseReasoning ? (baseReasoning + '\n' + turn.reasoning) : turn.reasoning;
        side.error = (turn && turn.error) || '请求失败';
        side.interrupted = true;
        side.truncated = !!(turn && turn.truncated);
        /* 失败侧记健康/熔断，与普通发送一致 */
        markModelAndStationFailure(target.st, target.acct, target.model, Number((turn && turn.status) || 0), turn && turn.retryAfter, (turn && (turn.error || turn.rawBody)) || '', !!(turn && turn.isNetworkErr));
      }
    } catch (e) {
      side.totalMs = Date.now() - t0;
      if (!dead()) {
        side.error = String((e && e.message) || e);
        side.interrupted = true;
        markModelAndStationFailure(target.st, target.acct, target.model, 0, '', side.error, true);
      }
    } finally {
      side.streaming = false;
      savePkDraft(sess, pkMsg, userText, false);
      if (isActiveView()) scheduleChatRender(true);
    }
  }
  async function sendChatPkPrompt(userText, pinnedSnap, attachSnap, imgSnap, restoreInputText) {
    var sess = activeChatSess();
    var pair = pickTwoPkTargets(userText, { mode: 'chat', hasImages: imgSnap.length > 0 });
    if (!pair.tA || !pair.tB) {
      if (typeof refillChatInputIfEmpty === 'function') refillChatInputIfEmpty(restoreInputText || userText);
      tipMsg('需要至少 2 个可用模型才能开启 PK 对比 · 请先拉取模型目录（输入已保留）');
      openChatModelOverlay('pkB');
      return;
    }
    var _pkEarlyCtx = getSessionRunState(sess.id);
    if (_pkEarlyCtx.running) {
      if (typeof refillChatInputIfEmpty === 'function') refillChatInputIfEmpty(restoreInputText || userText);
      tipMsg('正在运行中，请先停止再发送');
      return;
    }
    _pkEarlyCtx.running = true; _pkEarlyCtx.aborted = false; _pkEarlyCtx.statusText = '⚔️ 准备 PK…';
    if (!sess.messages.length) sess.title = ('⚔️ ' + (userText || '模型对比')).slice(0, 22);
    var dispTags = attachDispTags(attachSnap, pinnedSnap, imgSnap);
    var _pkUMsg = { role: 'user', content: userText, files: dispTags, images: imgSnap, at: Date.now() };
    if (attachSnap.length || pinnedSnap.length) _pkUMsg._attachSnap = { attach: attachSnap.slice(), pinned: pinnedSnap.slice() };
    sess.messages.push(_pkUMsg);
    clearSentAttachments(sess.id, pinnedSnap, attachSnap, imgSnap);

    var left = { stId: pair.tA.st.id, acctId: pair.tA.acct.id, stName: acctDisplayName(pair.tA.st, pair.tA.acct), model: pair.tA.model, content: '', reasoning: '', ttftMs: 0, totalMs: 0, tokPerSec: 0, streaming: true, error: '' };
    var right = { stId: pair.tB.st.id, acctId: pair.tB.acct.id, stName: acctDisplayName(pair.tB.st, pair.tB.acct), model: pair.tB.model, content: '', reasoning: '', ttftMs: 0, totalMs: 0, tokPerSec: 0, streaming: true, error: '' };
    var pkMsg = { role: 'assistant', content: '', pk: { left: left, right: right, picked: '' }, streaming: true, at: Date.now(), webSearchNotice: sessWebSearch(sess) ? '联网开关已开启，但 PK 模式不支持联网工具，本次双侧均未联网，回答可能不是最新信息。' : '' };
    if (pkMsg.webSearchNotice) tipMsg('⚠ PK 模式不支持联网，本次未联网', 3200);
    sess.messages.push(pkMsg); saveChatSessions();
    if (window.YouthMotion && typeof window.YouthMotion.triggerPkVsFlash === 'function') {
      window.YouthMotion.triggerPkVsFlash();
    }

    var apiMessages = [];
    sess.messages.slice(0, -1).slice(-10).forEach(function (hm) {
      var hc = chatHistoryContentOf(hm);
      if (hm && (hm.role === 'user' || hm.role === 'assistant') && hc) apiMessages.push({ role: hm.role, content: hc, images: hm.images });
    });
    if (!apiMessages.length) apiMessages.push({ role: 'user', content: userText, images: imgSnap });
    /* P1-21: PK 此前只显示附件标签却不发内容、模型基于残缺自信作答；
       现在与普通发送共用附件上下文（含截断说明）附到最后一条用户消息。 */
    var pkAttachCtx = await buildAttachmentContext(attachSnap, pinnedSnap, sess, imgSnap);
    if (pkAttachCtx) {
      for (var pai = apiMessages.length - 1; pai >= 0; pai--) {
        if (apiMessages[pai].role === 'user') { apiMessages[pai] = Object.assign({}, apiMessages[pai], { content: String(apiMessages[pai].content || '') + pkAttachCtx }); break; }
      }
    }

    var runCtx = getSessionRunState(sess.id);
    var pkGen = beginChatRunGen(runCtx);
    var subRunA = createBlankSessionRunState(sess.id + '_pkA');
    var subRunB = createBlankSessionRunState(sess.id + '_pkB');
    subRunA._sessWebSearch = subRunB._sessWebSearch = sessWebSearch(sess);
    subRunA._sessThinkLevel = subRunB._sessThinkLevel = sessThinkLevel(sess);
    runCtx.childRuns = [subRunA, subRunB];
    var isActiveView = function () { return sess.id === activeChatId; };
    runCtx.running = true; runCtx.aborted = false; runCtx.statusText = '⚔️ 双模型并发 PK 测速中…';
    syncChatTopbar(); renderChatMessages(true);
    savePkDraft(sess, pkMsg, userText, true);
    /* 同站同 Key 双路错峰 1.5 秒，防同钥并发限流互相打死 */
    var keyA = callKeysOf(pair.tA.cred)[0] || '', keyB = callKeysOf(pair.tB.cred)[0] || '';
    var sameKey = pair.tA.st.id === pair.tB.st.id && keyA && keyA === keyB;
    try {
      await Promise.all([
        runPkSideOnce(sess, pkMsg, userText, apiMessages, pair.tA, left, subRunA, pkGen, {}),
        runPkSideOnce(sess, pkMsg, userText, apiMessages, pair.tB, right, subRunB, pkGen, { delayMs: sameKey ? 1500 : 0 })
      ]);
    } finally {
      pkMsg.streaming = false;
      if (pkMsg.pk && !pkMsg.pk.picked) pkMsg.content = '';
      if (isRunGenCurrent(runCtx, pkGen)) {
        runCtx.running = false;
        runCtx.childRuns = [];
        clearChatDraftNative(sess.id);
        saveChatSessions(); syncChatTopbar();
        if (isActiveView()) renderChatMessages(true);
        else if (!runCtx.aborted) {
          var pkErrN = [pkMsg.pk.left, pkMsg.pk.right].filter(function (sd) { return sd && sd.error && !(sd.content || '').trim(); }).length;
          tipMsg(pkErrN >= 2 ? '✕ 后台双模型 PK 对比失败（两侧均未返回）' : (pkErrN === 1 ? '⚠ 后台 PK 对比完成，但一侧失败' : '✓ 后台双模型 PK 对比已完成'));
        }
      }
    }
  }
  async function retryChatPkSide(msgIdx, sideKey, mode) {
    var sess = activeChatSess();
    var m = sess && sess.messages && sess.messages[msgIdx];
    if (!m || !m.pk || !m.pk[sideKey]) return;
    var runCtx = getSessionRunState(sess.id);
    if (runCtx.running) { tipMsg('当前有任务运行中，先停止再单侧重试'); return; }
    var side = m.pk[sideKey];
    var target = pkTargetOfSide(side);
    if (!target) { tipMsg('该侧站点/密钥已不可用，无法单侧重试'); return; }
    var userText = '', lastUserMsg = null;
    var apiMessages = [];
    sess.messages.slice(0, msgIdx).slice(-10).forEach(function (hm) {
      var hc = chatHistoryContentOf(hm);
      if (hm && hm.role === 'user') { userText = hc; lastUserMsg = hm; }
      if (hm && (hm.role === 'user' || hm.role === 'assistant') && hc) apiMessages.push({ role: hm.role, content: hc, images: hm.images });
    });
    if (lastUserMsg && lastUserMsg._attachSnap && typeof buildAttachmentContext === 'function') {
      var rAtt = Array.isArray(lastUserMsg._attachSnap.attach) ? lastUserMsg._attachSnap.attach : [];
      var rPin = Array.isArray(lastUserMsg._attachSnap.pinned) ? lastUserMsg._attachSnap.pinned : [];
      if (rAtt.length || rPin.length) {
        var retryAttachCtx = await buildAttachmentContext(rAtt, rPin, sess, lastUserMsg.images || []);
        if (retryAttachCtx) {
          for (var rai = apiMessages.length - 1; rai >= 0; rai--) {
            if (apiMessages[rai].role === 'user') {
              apiMessages[rai] = Object.assign({}, apiMessages[rai], { content: String(apiMessages[rai].content || '') + retryAttachCtx });
              break;
            }
          }
        }
      }
    }
    var cont = (mode === 'continue' && !!(side.content || '').trim());
    if (!cont) { side.content = ''; side.reasoning = ''; side.ttftMs = 0; side.totalMs = 0; side.tokPerSec = 0; }
    side.error = ''; side.truncated = false; side.interrupted = false; side.streaming = true;
    m.streaming = true; m.interrupted = false;
    var pkGen = beginChatRunGen(runCtx);
    var subRc = createBlankSessionRunState(sess.id + '_pkRetry');
    subRc._sessWebSearch = sessWebSearch(sess);
    subRc._sessThinkLevel = sessThinkLevel(sess);
    runCtx.childRuns = [subRc];
    runCtx.running = true; runCtx.aborted = false;
    runCtx.statusText = '⚔️ PK 单侧' + (cont ? '续写' : '重试') + '中 · ' + side.model;
    syncChatTopbar(); renderChatMessages(true);
    savePkDraft(sess, m, userText, true);
    try {
      await runPkSideOnce(sess, m, userText, apiMessages, target, side, subRc, pkGen, { continueFrom: cont });
    } finally {
      m.streaming = false;
      if (m.pk && !m.pk.picked) m.content = '';
      if (isRunGenCurrent(runCtx, pkGen)) {
        runCtx.running = false;
        runCtx.childRuns = [];
        clearChatDraftNative(sess.id);
        saveChatSessions(); syncChatTopbar(); renderChatMessages(true);
      }
    }
  }
  function renderChatPkMessageHtml(m, idx) {
    function colHtml(side, key) {
      var isPicked = m.pk.picked === key;
      var met = [];
      if (side.ttftMs) met.push('首字' + (side.ttftMs / 1000).toFixed(1) + 's');
      if (side.tokPerSec) met.push((side.tokPerSecEstimated ? '估算' : '实测') + side.tokPerSec.toFixed(1) + 't/s');
      if (side.totalMs) met.push((side.totalMs / 1000).toFixed(1) + 's');
      var sideUsageTxt = usageStatText(side);
      if (sideUsageTxt) met.push(sideUsageTxt);
      else if (!side.streaming && (side.content || side.reasoning)) met.push('估算输出约' + estimateChatTokens((side.content || '') + (side.reasoning || ''), 0) + 'tok（不含输入）');
      var sp = splitThinkTags(side.content || '', side.reasoning || '');
      var partial = !side.streaming && !!(side.error || side.truncated || side.interrupted);
      var body = sp.body ? ('<div class="md-body">' + renderSafeMarkdown(sp.body) + '</div>' + ((side.error || side.truncated) && !side.streaming ? ('<div style="color:var(--red);font-size:calc(0.75rem * var(--font-scale, 1));margin-top:6px">' + esc(side.error || '输出被截断（达到长度上限）') + '</div>') : ''))
        : (side.streaming ? '<div style="color:var(--sub);font-size:calc(0.75rem * var(--font-scale, 1))"><i class="mini-spin"></i>流式输出中…</div>'
          : (side.error ? ('<div style="color:var(--red);font-size:calc(0.75rem * var(--font-scale, 1))">' + esc(side.error) + '</div>') : '<div style="color:var(--dim);font-size:calc(0.75rem * var(--font-scale, 1))">无内容</div>'));
      var ops = '';
      if (!side.streaming) {
        if (sp.body) ops += '<button type="button" class="mini-act' + (isPicked ? ' on' : '') + '" onclick="adoptChatPkAnswer(' + idx + ',\'' + key + '\')">' + (isPicked ? '✓ 已采用' : (partial ? '采用半截继续' : '采用此回答继续')) + '</button>';
        if (partial && sp.body) ops += '<button type="button" class="mini-act" onclick="retryChatPkSide(' + idx + ',\'' + key + '\',\'continue\')">单侧续写</button>';
        if (partial || !sp.body) ops += '<button type="button" class="mini-act" onclick="retryChatPkSide(' + idx + ',\'' + key + '\',\'retry\')">单侧重试</button>';
      }
      return '<div class="chat-pk-col' + (isPicked ? ' picked' : '') + '">' +
        '<div class="chat-pk-head"><span class="chat-pk-name">' + esc((key === 'left' ? 'A · ' : 'B · ') + (side.model || '')) + (partial && sp.body ? ' · 不完整' : '') + '</span><span class="chat-pk-metrics">' + esc(met.join(' · ') || (side.streaming ? '测速中' : '')) + '</span></div>' +
        ((window.YouthMotion && typeof window.YouthMotion.pkRaceBarHtml === 'function') ? window.YouthMotion.pkRaceBarHtml(side, key) : '') +
        '<div class="chat-pk-body">' + body + '</div>' +
        '<div class="chat-pk-foot"><span style="font-size:calc(0.6875rem * var(--font-scale, 1));color:var(--dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(side.stName || '') + '</span>' +
          '<span style="display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end">' + ops + '</span>' +
        '</div></div>';
    }
    var note = (m.webSearchNotice ? ('<div style="font-size:calc(0.6875rem * var(--font-scale, 1));color:var(--red);margin-top:4px">⚠ ' + esc(m.webSearchNotice) + '</div>') : '') + ((!m.pk.picked && !m.streaming) ? '<div style="font-size:calc(0.6875rem * var(--font-scale, 1));color:var(--dim);margin-top:4px">未采用：双侧都不计入后续对话上下文，采用一侧后只带采用侧继续。</div>' : '');
    return '<div class="chat-msg assistant" data-midx="' + idx + '"><div class="chat-pk-grid">' + colHtml(m.pk.left, 'left') + colHtml(m.pk.right, 'right') + '</div>' + note + '</div>';
  }
  function adoptChatPkAnswer(msgIdx, sideKey) {
    var s = activeChatSess(), m = s && s.messages && s.messages[msgIdx];
    if (!m || !m.pk || !m.pk[sideKey]) return;
    var chosen = m.pk[sideKey];
    if (!(chosen.content || '').trim()) { tipMsg('该侧无正文可采用，可单侧重试'); return; }
    var rcAdopt = getSessionRunState(s.id);
    if (m.streaming || (rcAdopt && rcAdopt.running)) {
      stopChatRun(s.id);
    }
    var partial = !!(chosen.error || chosen.truncated || chosen.interrupted);
    m.content = chosen.content || '';
    m.reasoning = chosen.reasoning || '';
    m.stId = chosen.stId; m.stName = chosen.stName; m.model = chosen.model;
    m.ttftMs = chosen.ttftMs; m.totalMs = chosen.totalMs; m.tokPerSec = chosen.tokPerSec; m.tokPerSecEstimated = !!chosen.tokPerSecEstimated;
    m.usage = chosen.usage || null;
    m.pk.picked = sideKey;
    m.pkMvp = true;
    delete m.pk;
    if (window.YouthMotion && typeof window.YouthMotion.burstConfetti === 'function') {
      window.YouthMotion.burstConfetti(18);
    }
    m.streaming = false;
    m.interrupted = partial;
    m.error = partial ? ('采用的是未完整回答' + (chosen.error ? ('：' + chosen.error) : '') + '，可点「从断点继续」补完') : '';
    s.stId = chosen.stId; s.acctId = chosen.acctId || 'default'; s.model = chosen.model;
    s.pkMode = false;
    saveChatSessions(); syncChatTopbar(); renderChatMessages(false);
    tipMsg(partial ? ('✓ 已采用 ' + chosen.model + ' 的半截回答（不完整）继续对话') : ('✓ 已采用 ' + chosen.model + ' 的回答继续对话'));
  }

  /* ---------- 语音转文字 & 助手气泡一键朗读 ---------- */
  var _voiceInputBusy = false;
  var _voiceSessId = '';
  function deliverVoiceText(text, sessId) {
    if (!text) return;
    if (sessId && sessId !== activeChatId) {
      var target = null;
      for (var i = 0; i < chatSessions.length; i++) if (chatSessions[i] && chatSessions[i].id === sessId) { target = chatSessions[i]; break; }
      if (target) target._draft = (target._draft ? (target._draft + ' ') : '') + text;
      tipMsg('✓ 语音文本已填入原会话草稿');
      return;
    }
    var inp = document.getElementById('chatInput');
    if (inp) { inp.value = (inp.value ? (inp.value + ' ') : '') + text; onChatInputResize(inp); inp.focus(); syncChatTopbar(); }
    tipMsg('✓ 已填入语音识别文本');
  }
  async function startChatVoiceInput() {
    if (_voiceInputBusy) { tipMsg('语音识别中，请稍候'); return; }
    _voiceInputBusy = true;
    try { return await _startChatVoiceInputInner(); } finally { _voiceInputBusy = false; }
  }
  async function _startChatVoiceInputInner() {
    _voiceSessId = activeChatId;
    var btn = document.querySelector('#chatCompCustom [data-tool-key="voice"]') || document.getElementById('chatVoiceBtn');
    if (window.MuseBridge && typeof MuseBridge.startVoiceInput === 'function') {
      if (btn) btn.classList.add('voice-on');
      var r = await callWsNative('startVoiceInput', ['zh-CN']);
      if (btn) btn.classList.remove('voice-on');
      if (!r || r.cancelled) return;
      if (r.ok && r.text) {
        deliverVoiceText(r.text, _voiceSessId);
      } else {
        tipMsg((r && r.error) || '未识别到语音');
      }
      return;
    }
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { tipMsg('当前环境不支持语音输入，请在 Android 手机安装原生 APK 使用'); return; }
    try {
      var rec = new SR(); rec.lang = 'zh-CN'; rec.interimResults = false;
      if (btn) btn.classList.add('voice-on');
      rec.onresult = function (ev) {
        var t = ev && ev.results && ev.results[0] && ev.results[0][0] ? ev.results[0][0].transcript : '';
        if (t) deliverVoiceText(t, _voiceSessId);
      };
      rec.onerror = function () { if (btn) btn.classList.remove('voice-on'); tipMsg('语音识别失败'); };
      rec.onend = function () { if (btn) btn.classList.remove('voice-on'); };
      rec.start();
    } catch (e) { if (btn) btn.classList.remove('voice-on'); tipMsg('启动语音识别失败'); }
  }
  var _ttsResetTimer = null;
  function resetTtsState() {
    if (_ttsResetTimer) { clearTimeout(_ttsResetTimer); _ttsResetTimer = null; }
    _chatSpeakingMsgIdx = -1; _chatSpeakingSessId = '';
  }
  function toggleSpeakChatMsg(idx) {
    if (_chatSpeakingMsgIdx === idx && _chatSpeakingSessId === activeChatId) {
      resetTtsState();
      if (window.MuseBridge && typeof MuseBridge.ttsStop === 'function') { try { MuseBridge.ttsStop(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:2090', e); } }
      else if (window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('14:2091', e); } }
      renderChatMessages(false);
      return;
    }
    var s = activeChatSess(), m = s && s.messages && s.messages[idx];
    if (!m) return;
    var sp = splitThinkTags(m.content || '', m.reasoning || '');
    var plain = stripMarkdownToPlain(sp.body || m.content || '');
    if (!plain) { tipMsg('暂无可朗读的文本'); return; }
    if (_chatSpeakingMsgIdx >= 0) {
      if (window.MuseBridge && typeof MuseBridge.ttsStop === 'function') { try { MuseBridge.ttsStop(); } catch (eStop) { typeof diagSwallow === 'function' && diagSwallow('14:2101', eStop); } }
      else if (window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch (eStop2) { typeof diagSwallow === 'function' && diagSwallow('14:2102', eStop2); } }
    }
    resetTtsState();
    _chatSpeakingMsgIdx = idx;
    _chatSpeakingSessId = s.id;
    renderChatMessages(false);
    /* P1批二 TTS复位: 原生 ttsSpeak 无结束回调,按约 4 字/秒估时复位按钮 */
    _ttsResetTimer = setTimeout(function () { resetTtsState(); renderChatMessages(false); }, Math.min(300000, Math.max(3000, plain.length * 280)));
    if (window.MuseBridge && typeof MuseBridge.ttsSpeak === 'function') {
      try { MuseBridge.ttsSpeak(plain); tipMsg('🔊 正在朗读…（再点可停止）'); } catch (e) { resetTtsState(); renderChatMessages(false); tipMsg('朗读失败'); }
      return;
    }
    if (window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
        var u = new SpeechSynthesisUtterance(plain.slice(0, 2400));
        u.lang = 'zh-CN';
        u.onend = function () { resetTtsState(); renderChatMessages(false); };
        u.onerror = function () { resetTtsState(); renderChatMessages(false); };
        window.speechSynthesis.speak(u);
        tipMsg('🔊 正在朗读…');
      } catch (e) { resetTtsState(); renderChatMessages(false); tipMsg('浏览器朗读不可用'); }
    } else {
      resetTtsState(); renderChatMessages(false);
      tipMsg('当前环境不支持语音朗读');
    }
  }

  /* ---------- 站点客户端配置一键导出（受敏感鉴权保护） ---------- */
  async function openExportCfgOverlay(stId) {
    var st = byId(stId); if (!st) return;
    var cred = getCred(st) || {}, key = pickPrimaryKey(cred);
    if (!key) { tipMsg('该站点尚未获取到 API 密钥'); return; }
    if (!(await guardSensitiveAction('导出站点完整密钥与客户端配置'))) return;
    _exportCfgState = { stId: st.id, tab: 'cli' };
    var tEl = document.getElementById('exportCfgTitle');
    if (tEl) tEl.textContent = st.name + ' · 导出配置';
    renderExportCfgBody();
    document.getElementById('exportCfgOverlay').classList.add('open');
    layerPush('exportCfg');
  }
  function closeExportCfgOverlay() {
    document.getElementById('exportCfgOverlay').classList.remove('open');
    layerPop('exportCfg');
  }
  function setExportCfgTab(tab) {
    _exportCfgState.tab = tab;
    renderExportCfgBody();
  }
  function shSingleQuote(str) {
    return "'" + String(str == null ? '' : str).replace(/'/g, "'\\''") + "'";
  }
  function buildStationExportText(st, tab) {
    var cred = getCred(st) || {}, key = pickPrimaryKey(cred) || 'YOUR_API_KEY';
    var baseV1 = effApiBase(st).replace(/\/+$/, '');
    var baseRoot = baseV1.replace(/\/v1$/i, '');
    var rawModel = st.testModel || st.lastOkModel || (Array.isArray(st.models) && st.models[0]) || 'gpt-4o';
    var model = String(rawModel).replace(/[\r\n'"`$\\]/g, '').trim() || 'gpt-4o';
    if (tab === 'cli') {
      return '# Claude Code 环境变量\n' +
        'export ANTHROPIC_BASE_URL=' + shSingleQuote(baseRoot) + '\n' +
        'export ANTHROPIC_AUTH_TOKEN=' + shSingleQuote(key) + '\n\n' +
        '# Codex CLI / OpenAI 兼容环境变量\n' +
        'export OPENAI_BASE_URL=' + shSingleQuote(baseV1) + '\n' +
        'export OPENAI_API_KEY=' + shSingleQuote(key);
    }
    var extraHdrs = getMergedStationCustomHeaders(st);
    if (tab === 'curl') {
      var hdrLines = [
        '  -H ' + shSingleQuote('Content-Type: application/json'),
        '  -H ' + shSingleQuote('Authorization: Bearer ' + key)
      ];
      var expSlot = getStationProbeSlot(st, model);
      var expUa = stationEffectiveUa(st, (expSlot && expSlot.ua) || st.probeUa || '');
      var expComp = expUa ? buildClientIdentityHeaders(expUa, expSlot && expSlot.shape ? expSlot.shape : 'chat', { stripBeta: true, stId: st && st.id }) : {};
      Object.keys(expComp).forEach(function (ck) {
        var hasUser = extraHdrs && Object.keys(extraHdrs).some(function (uk) { return uk.toLowerCase() === ck.toLowerCase(); });
        if (!hasUser) hdrLines.push('  -H ' + shSingleQuote(ck + ': ' + String(expComp[ck])));
      });
      if (extraHdrs) {
        Object.keys(extraHdrs).forEach(function (hk) {
          hdrLines.push('  -H ' + shSingleQuote(hk + ': ' + String(extraHdrs[hk])));
        });
      }
      var curlBody = JSON.stringify({ model: model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 16 });
      return 'curl -sS ' + shSingleQuote(baseV1 + '/chat/completions') + ' \\\n' +
        hdrLines.join(' \\\n') + ' \\\n' +
        '  -d ' + shSingleQuote(curlBody);
    }
    var jsonOut = {
      name: st.name,
      provider: 'openai-compatible',
      apiHost: baseRoot,
      apiBase: baseV1,
      apiKey: key,
      defaultModel: model,
      models: Array.isArray(st.models) ? st.models.slice(0, 20) : [model]
    };
    if (extraHdrs) jsonOut.customHeaders = extraHdrs;
    return JSON.stringify(jsonOut, null, 2);
  }
  function renderExportCfgBody() {
    var st = byId(_exportCfgState.stId); if (!st) return;
    Array.prototype.forEach.call(document.querySelectorAll('#exportCfgTabs .exp-tab'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-et') === _exportCfgState.tab);
    });
    var pre = document.getElementById('exportCfgCode');
    if (pre) pre.textContent = buildStationExportText(st, _exportCfgState.tab);
  }
  function copyExportCfgCode() {
    var pre = document.getElementById('exportCfgCode');
    if (!pre || !pre.textContent) { tipMsg('复制失败：暂无可复制的配置内容'); return; }
    doHaptic('tap');
    var label = _exportCfgState.tab === 'cli' ? 'CLI 环境变量' : (_exportCfgState.tab === 'curl' ? 'curl 测试命令' : '通用 JSON 配置');
    copyTextWithTip(pre.textContent, '✓ 已复制 ' + label);
  }

  /* ---------- 签到收益近 7 天 / 30 天纯 SVG 柱状趋势图（果冻弹簧生长 + 单柱点按交互） ---------- */
  var _ckLedgerChartActiveIdx = -1;
  var _ckLedgerChartCache = null;
  function updateCkLedgerChartStatsDisplay() {
    var statsEl = document.getElementById('ckLedgerChartStats');
    var c = _ckLedgerChartCache;
    if (!statsEl || !c) return;
    if (_ckLedgerChartActiveIdx >= 0 && _ckLedgerChartActiveIdx < c.days.length) {
      var pick = c.days[_ckLedgerChartActiveIdx];
      var valStr = pick.val > 0 ? fmtUsdCompact(pick.val) : '$0.00';
      statsEl.innerHTML = '<span>' + esc(pick.day) + ' · 当日收益 <b>' + esc(valStr) + '</b></span>' +
        '<span style="color:var(--dim);font-weight:500">（再点柱体恢复总览）</span>';
      popUpdatedNum(statsEl);
      return;
    }
    statsEl.innerHTML = '<span>区间合计 <b>' + esc(fmtUsdCompact(c.sumWin)) + '</b></span>' +
      (c.maxV > 0 ? ('<span>· 单日峰值 <b>' + esc(fmtUsdCompact(c.maxV)) + '</b></span>') : '');
  }
  function onCkLedgerBarTap(idx) {
    var svgWrap = document.getElementById('ckLedgerChartSvg');
    if (!svgWrap || !_ckLedgerChartCache) return;
    _ckLedgerChartActiveIdx = (_ckLedgerChartActiveIdx === idx) ? -1 : idx;
    doHaptic('tick');
    var cols = svgWrap.querySelectorAll('.ledger-bar-col');
    for (var i = 0; i < cols.length; i++) {
      cols[i].classList.toggle('is-active', i === _ckLedgerChartActiveIdx);
    }
    updateCkLedgerChartStatsDisplay();
  }
  function setCkLedgerChartDays(days) {
    _ckLedgerChartDays = days === 30 ? 30 : 7;
    _ckLedgerChartActiveIdx = -1;
    doHaptic('tick');
    renderCkLedgerTrendChart(true);
  }
  function renderCkLedgerTrendChart(animateBars) {
    var box = document.getElementById('ckLedgerChartBox');
    var svgWrap = document.getElementById('ckLedgerChartSvg');
    var titleEl = document.getElementById('ckLedgerChartTitle');
    if (!box || !svgWrap) return;
    var aggDays = (ckLedgerAgg && ckLedgerAgg.days) ? ckLedgerAgg.days : {};
    if ((!Array.isArray(ckLedger) || !ckLedger.length) && !Object.keys(aggDays).length) { box.style.display = 'none'; return; }
    box.style.display = '';
    var b7 = document.getElementById('ckChartBtn7'), b30 = document.getElementById('ckChartBtn30');
    if (b7) b7.classList.toggle('on', _ckLedgerChartDays === 7);
    if (b30) b30.classList.toggle('on', _ckLedgerChartDays === 30);
    if (b7 && b7.parentElement && typeof syncPillThumb === 'function') syncPillThumb(b7.parentElement, !!animateBars);

    var n = _ckLedgerChartDays;
    var days = [], dayMap = {};
    var now = new Date();
    for (var i = n - 1; i >= 0; i--) {
      var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      var ds = fmtLocalDate(d);
      days.push({ day: ds, short: (d.getMonth() + 1) + '/' + d.getDate(), val: 0 });
      dayMap[ds] = days[days.length - 1];
    }
    var sumWin = 0;
    if (Object.keys(aggDays).length) {
      days.forEach(function (item) {
        var b = aggDays[item.day];
        if (b && Number(b.usd) > 0) {
          item.val = Number(b.usd) || 0;
          sumWin += item.val;
        }
      });
    } else {
      for (var j = 0; j < ckLedger.length; j++) {
        var it = ckLedger[j];
        if (!it || !(it.usd > 0) || it.tokens || it.points) continue;
        if (dayMap[it.day]) {
          dayMap[it.day].val += Number(it.usd) || 0;
          sumWin += Number(it.usd) || 0;
        }
      }
    }
    var maxV = 0;
    days.forEach(function (x) { if (x.val > maxV) maxV = x.val; });
    _ckLedgerChartCache = { days: days, sumWin: sumWin, maxV: maxV };
    if (_ckLedgerChartActiveIdx >= days.length) _ckLedgerChartActiveIdx = -1;
    if (titleEl) titleEl.textContent = '近 ' + n + ' 天签到收益趋势';
    updateCkLedgerChartStatsDisplay();
    var statsEl0 = document.getElementById('ckLedgerChartStats');
    if (animateBars && statsEl0) popUpdatedNum(statsEl0);

    renderLedgerBarChartSvg(svgWrap, days, maxV, animateBars, {
      todayFill: 'var(--green)', todayCls: ' is-today',
      activeIdx: _ckLedgerChartActiveIdx, tapFn: 'onCkLedgerBarTap', valThreshold: 0,
      fmtVal: function (val) { return '$' + val.toFixed(val >= 10 ? 0 : 1); }
    });
  }

  /* ---------- 同步 v4.0.42 工具栏状态 ---------- */
  function syncChatV4038Controls() {
    if (typeof renderChatCustomToolsBar === 'function') renderChatCustomToolsBar();
    var db = document.querySelector('#chatCompCustom [data-tool-key="draw"]');
    var drb = document.getElementById('chatDrawRatioBtn');
    var dBar = document.getElementById('chatDrawBar');
    var dMeta = document.getElementById('chatDrawBarMeta');
    var pb = document.querySelector('#chatCompCustom [data-tool-key="pk"]');
    var pkBar = document.getElementById('chatPkBar');
    var pkMeta = document.getElementById('chatPkMeta');
    var _dm = sessDrawMode();
    if (db) db.classList.toggle('draw-on', _dm);
    if (drb) {
      drb.style.display = _dm ? '' : 'none';
      if (_dm) updateChatDrawRatioLiveHint();
    }
    if (dBar) dBar.classList.toggle('show', _dm);
    if (dMeta && _dm) {
      var mLabel = (chatCfg.drawModel && chatCfg.drawModel.model) ? ('指定 ' + chatCfg.drawModel.model) : '未选画图模型 · 点选模型';
      dMeta.textContent = '🎨 ' + mLabel;
    }
    if (pb) pb.classList.toggle('pk-on', sessPkMode());
    if (pkBar) pkBar.classList.toggle('show', sessPkMode());
    if (pkMeta && sessPkMode()) {
      var s = activeChatSess();
      var mA = (chatCfg.autoSelectModel || !(s && s.model)) ? '自动最优A' : s.model;
      var _pkB2 = sessPkTargetB(s);
      var mB = (_pkB2 && _pkB2.model) ? _pkB2.model : '自动对比B';
      pkMeta.textContent = '⚔️ PK：' + mA + ' vs ' + mB;
    }
    var pr = document.getElementById('chatPresetRow');
    if (pr) {
      if (!pr.children.length) renderChatPresetRow();
      var sCur = activeChatSess();
      pr.classList.toggle('hidden', !!(sCur && Array.isArray(sCur.messages) && sCur.messages.length > 0));
    }
    if (_chatUpBarKind && typeof renderChatUpPopover === 'function') renderChatUpPopover();
  }
  renderChatPresetRow();
  /* ============================================================================
     v4.0.42 向上选择长条（模式 / 思考深度）+ 底部工具栏自定义（前三项固定 + 末尾＋工具箱）
     ============================================================================ */
  var CHAT_CUSTOM_TOOL_DEFS = [
    { key: 'draw', id: 'chatDrawBtn', icon: '🎨', label: '画图', pill: '🎨 画图', isActive: function () { return sessDrawMode(); }, onClass: 'draw-on', run: function () { toggleChatDrawMode(); } },
    { key: 'attach', id: 'chatAttachToolBtn', icon: '📎', label: '添加附件', pill: '📎 附件', isActive: function () { return (chatAttachedImages.length + chatAttachedFiles.length + chatPinnedFiles.length) > 0; }, onClass: 'on', run: function () { setTimeout(function () { toggleChatUpBar('attach'); }, 0); } },
    { key: 'sketch', id: 'chatSketchBtn', icon: '✏️', label: '画板', pill: '✏️ 画板', isActive: function () { return false; }, onClass: 'on', run: function () { openChatSketchBoard(); } },
    { key: 'pk', id: 'chatPkBtn', icon: '⚔️', label: '对比', pill: '⚔️ 对比', isActive: function () { return sessPkMode(); }, onClass: 'pk-on', run: function () { toggleChatPkMode(); } },
    { key: 'voice', id: 'chatVoiceBtn', icon: '🎙', label: '语音', pill: '🎙 语音', isActive: function () { return false; }, onClass: 'voice-on', run: function () { startChatVoiceInput(); } },
    { key: 'ws', id: 'chatWsQuickBtn', icon: '🗂', label: '工作区', pill: '🗂 工作区', isActive: function () { return !!(chatActiveWs && !chatActiveWs.isDefault && chatActiveWs.id !== 'ws_workstation'); }, onClass: 'net-on', run: function () { openChatWsOverlay('local'); } },
    { key: 'prompts', id: 'chatPromptsQuickBtn', icon: '⚡', label: '提示词', pill: '⚡ 提示词', isActive: function () { return false; }, onClass: 'on', run: function () { openChatPromptsOverlay(); } },
    { key: 'phone', id: 'chatPhoneQuickBtn', icon: '📱', label: '控屏', pill: '📱 控屏', isActive: function () { return !!(chatRunState && chatRunState._phoneFgStarted); }, onClass: 'on', run: function () { if (chatCfg.phoneControlEnable === false) { openChatCfgSheet(); tipMsg('请先在工作台设置中开启「允许 Root 视觉控屏」'); return; } var inp = document.getElementById('chatInput'); if (inp) { inp.value = '帮我打开 aicode，实时看图把「请填站名」的地址、密钥和请求头准确填进去并核对保存'; onChatInputResize(inp); inp.focus(); } tipMsg('已填入控屏指令模板，修改站名即可发送'); } }
  ];
  var DEFAULT_CUSTOM_TOOLS = [];
  var _chatUpBarKind = '';
  var _chatCustomEditMode = false;

  function getCustomToolDef(key) {
    for (var i = 0; i < CHAT_CUSTOM_TOOL_DEFS.length; i++) {
      if (CHAT_CUSTOM_TOOL_DEFS[i].key === key) return CHAT_CUSTOM_TOOL_DEFS[i];
    }
    return null;
  }

  function getEnabledCustomTools() {
    var raw = Array.isArray(chatCfg.customTools) ? chatCfg.customTools : DEFAULT_CUSTOM_TOOLS;
    var out = [], seen = {};
    for (var i = 0; i < raw.length; i++) {
      var k = String(raw[i] || '');
      if (!seen[k] && getCustomToolDef(k)) { seen[k] = true; out.push(k); }
    }
    return out;
  }

  function renderChatCustomToolsBar() {
    var slot = document.getElementById('chatCompCustom');
    var rowWrap = document.getElementById('chatCompCustomRow');
    if (!slot) return;
    var enabled = getEnabledCustomTools();
    if (rowWrap) rowWrap.classList.toggle('has-items', enabled.length > 0);
    slot.innerHTML = enabled.map(function (k) {
      var d = getCustomToolDef(k);
      if (!d) return '';
      var act = d.isActive();
      var cls = 'chat-mode-pill' + (act && d.onClass ? (' ' + d.onClass) : '');
      return '<button type="button" class="' + cls + '" id="' + esc(d.id) + '" data-tool-key="' + esc(d.key) + '" onclick="runChatCustomTool(\'' + escJs(d.key) + '\')">' + esc(d.pill) + '</button>';
    }).join('');
    var moreBtn = document.getElementById('chatToolMoreBtn');
    if (moreBtn) {
      var hiddenActive = CHAT_CUSTOM_TOOL_DEFS.some(function (d) {
        return enabled.indexOf(d.key) < 0 && d.isActive();
      });
      moreBtn.classList.toggle('has-active', hiddenActive);
    }
  }

  function runChatCustomTool(key) {
    var d = getCustomToolDef(key);
    if (!d) return;
    closeChatUpBar();
    d.run();
  }

  function selectChatMode(next) {
    if (CHAT_MODES.indexOf(next) < 0) return;
    closeChatUpBar();
    if (sessChatMode() === next) return;
    var s = activeChatSess();
    if (next === 'continuous') {
      tipMsg('已切换「持续模式」：验收闭环 · 前台保活');
    } else if (next === 'task') {
      tipMsg('已切换「任务模式」：自主读写工作区 · 内置运行');
    } else {
      tipMsg('已切换「对话模式」：极速纯文本对话');
    }
    setChatModeInternal(next, true);
    syncChatTopbar();
  }

  function selectChatThinking(lvl) {
    if (CHAT_THINK_LEVELS.indexOf(lvl) < 0) return;
    closeChatUpBar();
    var sTh2 = activeChatSess();
    if (sTh2) {
      sTh2.thinkingLevel = lvl;
      saveChatSessions();
      var stTh = sTh2.stId ? byId(sTh2.stId) : null;
      if (stTh && sTh2.model && typeof saveModelRouteCache === 'function') {
        saveModelRouteCache(stTh, sTh2.model, { noThinking: false, noReasoningSummary: false, noIncludeThoughts: false });
      }
    }
    syncChatTopbar();
    var lbl = CHAT_THINK_LABELS[lvl] || '自动';
    tipMsg('思考深度：' + lbl + (lvl === 'auto' ? '（自动适配）' : ''));
  }

  function toggleChatCustomToolVisible(key) {
    if (!getCustomToolDef(key)) return;
    var cur = getEnabledCustomTools();
    var idx = cur.indexOf(key);
    if (idx >= 0) cur.splice(idx, 1);
    else cur.push(key);
    chatCfg.customTools = cur;
    saveChatCfgOnly();
    renderChatCustomToolsBar();
    renderChatUpPopover();
  }

  function moveChatCustomTool(key, dir) {
    var cur = getEnabledCustomTools();
    var idx = cur.indexOf(key);
    if (idx < 0) return;
    var to = idx + dir;
    if (to < 0 || to >= cur.length) return;
    var tmp = cur[idx]; cur[idx] = cur[to]; cur[to] = tmp;
    chatCfg.customTools = cur;
    saveChatCfgOnly();
    renderChatCustomToolsBar();
    renderChatUpPopover();
  }

  function resetChatCustomToolsDefault() {
    chatCfg.customTools = DEFAULT_CUSTOM_TOOLS.slice();
    saveChatCfgOnly();
    renderChatCustomToolsBar();
    renderChatUpPopover();
    tipMsg('✓ 已恢复极简默认底栏（前三项固定不滑动）');
  }

  function toggleChatCustomEditMode() {
    _chatCustomEditMode = !_chatCustomEditMode;
    renderChatUpPopover();
  }

  function renderChatUpPopover() {
    var pop = document.getElementById('chatUpPopover');
    if (!pop) return;
    var modeBtn = document.getElementById('chatModeBtn');
    var thinkBtn = document.getElementById('chatThinkBtn');
    var moreBtn = document.getElementById('chatToolMoreBtn');
    var attachBtn = document.getElementById('chatAttachQuickBtn');
    if (modeBtn) { modeBtn.classList.toggle('pop-open', _chatUpBarKind === 'mode'); modeBtn.setAttribute('aria-expanded', _chatUpBarKind === 'mode' ? 'true' : 'false'); }
    if (thinkBtn) { thinkBtn.classList.toggle('pop-open', _chatUpBarKind === 'think'); thinkBtn.setAttribute('aria-expanded', _chatUpBarKind === 'think' ? 'true' : 'false'); }
    if (moreBtn) { moreBtn.classList.toggle('pop-open', _chatUpBarKind === 'more'); moreBtn.setAttribute('aria-expanded', _chatUpBarKind === 'more' ? 'true' : 'false'); }
    if (attachBtn) { attachBtn.classList.toggle('pop-open', _chatUpBarKind === 'attach'); attachBtn.setAttribute('aria-expanded', _chatUpBarKind === 'attach' ? 'true' : 'false'); }

    if (!_chatUpBarKind) {
      pop.classList.remove('open');
      pop.setAttribute('aria-hidden', 'true');
      pop.setAttribute('inert', '');
      pop.innerHTML = '';
      return;
    }
    pop.setAttribute('aria-hidden', 'false');
    pop.removeAttribute('inert');

    if (_chatUpBarKind === 'mode') {
      var s = activeChatSess();
      var items = [
        { k: 'chat', t: '对话', sub: '轻量纯聊' },
        { k: 'task', t: '任务', sub: '自主工具与运行' },
        { k: 'continuous', t: '持续', sub: '验收闭环·分段确认' }
      ];
      pop.innerHTML =
        '<div class="chat-up-hint"><span>选择运行模式</span><span>点选即刻生效</span></div>' +
        '<div class="chat-up-strip">' +
        items.map(function (it) {
          var cls = 'chat-up-opt' + (it.cont ? ' cont' : '') + (sessChatMode(s) === it.k ? ' on' : '');
          return '<button type="button" class="' + cls + '" onclick="selectChatMode(\'' + it.k + '\')"><b>' + esc(it.t) + '</b><span>' + esc(it.sub) + '</span></button>';
        }).join('') +
        '</div>';
    } else if (_chatUpBarKind === 'think') {
      var curT = sessThinkLevel();
      var nativeNote = '<span>一键直达档位</span>';
      pop.innerHTML =
        '<div class="chat-up-hint"><span>思考深度</span>' + nativeNote + '</div>' +
        '<div class="chat-up-strip">' +
        CHAT_THINK_LEVELS.map(function (lvl) {
          var cls = 'chat-up-opt compact' + (curT === lvl ? ' on' : '');
          return '<button type="button" class="' + cls + '" onclick="selectChatThinking(\'' + lvl + '\')"><b>' + esc(CHAT_THINK_LABELS[lvl] || lvl) + '</b></button>';
        }).join('') +
        '</div>';
    } else if (_chatUpBarKind === 'attach') {
      var imgC = chatAttachedImages.length;
      var fileC = chatAttachedFiles.length + chatPinnedFiles.length;
      pop.innerHTML =
        '<div class="chat-up-hint"><span>添加附件</span><span>选择添加照片或任意文件</span></div>' +
        '<div class="chat-up-strip">' +
          '<button type="button" class="chat-up-opt' + (imgC > 0 ? ' on' : '') + '" onclick="closeChatUpBar();pickChatImages()"><b>🖼 添加照片</b><span>' + (imgC > 0 ? ('已选 ' + imgC + ' 张') : '相册 / 截图识图') + '</span></button>' +
          '<button type="button" class="chat-up-opt' + (fileC > 0 ? ' on' : '') + '" onclick="closeChatUpBar();chatPickPhoneFiles()"><b>📎 添加文件</b><span>' + (fileC > 0 ? ('已选 ' + fileC + ' 个') : '代码 / 文档 / 压缩包') + '</span></button>' +
        '</div>';
    } else if (_chatUpBarKind === 'more') {
      var enabled = getEnabledCustomTools();
      var orderedDefs = [];
      if (_chatCustomEditMode) {
        enabled.forEach(function (k) { var d = getCustomToolDef(k); if (d) orderedDefs.push(d); });
        CHAT_CUSTOM_TOOL_DEFS.forEach(function (d) { if (enabled.indexOf(d.key) < 0) orderedDefs.push(d); });
      } else {
        orderedDefs = CHAT_CUSTOM_TOOL_DEFS;
      }
      var headOps = _chatCustomEditMode
        ? ('<button type="button" class="mini-act" onclick="resetChatCustomToolsDefault()">默认</button><button type="button" class="mini-act on" onclick="toggleChatCustomEditMode()">完成</button>')
        : '<button type="button" class="mini-act" onclick="toggleChatCustomEditMode()">自定义栏位</button>';
      var subHtml = _chatCustomEditMode
        ? '<div class="chat-up-more-sub">前三项（模式 / 思考 / 联网）固定不变；点击下方切换是否常驻底栏，◀ ▶ 调顺序</div>'
        : '';
      var tilesHtml = orderedDefs.map(function (d) {
        var pos = enabled.indexOf(d.key);
        var isPinned = pos >= 0;
        var isAct = d.isActive();
        if (_chatCustomEditMode) {
          var ordHtml = isPinned
            ? ('<div class="chat-tool-ord" onclick="event.stopPropagation()">' +
                '<button type="button" class="chat-tool-ord-btn" onclick="moveChatCustomTool(\'' + d.key + '\',-1)"' + (pos === 0 ? ' disabled style="opacity:.35"' : '') + '>◀</button>' +
                '<button type="button" class="chat-tool-ord-btn" onclick="moveChatCustomTool(\'' + d.key + '\',1)"' + (pos === enabled.length - 1 ? ' disabled style="opacity:.35"' : '') + '>▶</button>' +
              '</div>')
            : '';
          return '<div class="chat-tool-tile' + (isPinned ? ' edit-sel' : '') + '" onclick="toggleChatCustomToolVisible(\'' + d.key + '\')">' +
            '<span class="ct-chk">' + (isPinned ? ('✓' + (pos + 1)) : '+') + '</span>' +
            '<span class="ct-ico">' + esc(d.icon) + '</span>' +
            '<span class="ct-lbl">' + esc(d.label) + '</span>' + ordHtml +
          '</div>';
        }
        return '<button type="button" class="chat-tool-tile' + (isAct ? ' active' : '') + (isPinned ? ' pinned' : '') + '" onclick="runChatCustomTool(\'' + d.key + '\')">' +
          '<span class="ct-ico">' + esc(d.icon) + '</span>' +
          '<span class="ct-lbl">' + esc(d.label) + '</span>' +
        '</button>';
      }).join('');
      var wsQuickRow = _chatCustomEditMode ? '' : (
        '<div class="chat-up-ws-strip">' +
          '<button type="button" class="mini-act" onclick="closeChatUpBar();openChatWsOverlay(\'local\')">🗂 工作区</button>' +
          '<button type="button" class="mini-act" onclick="closeChatUpBar();openChatMemOverlay()">🧠 记忆</button>' +
          '<button type="button" class="mini-act" onclick="closeChatUpBar();openChatFilesOverlay()">📄 文件</button>' +
        '</div>'
      );
      pop.innerHTML =
        '<div class="chat-up-more-head"><span class="chat-up-more-title">' + (_chatCustomEditMode ? '自定义底栏功能' : '全部功能') + '</span><span class="chat-up-more-ops">' + headOps + '</span></div>' +
        subHtml +
        '<div class="chat-tool-grid">' + tilesHtml + '</div>' + wsQuickRow;
    }
    pop.classList.add('open');
  }

  function toggleChatUpBar(kind) {
    if (_chatUpBarKind === kind) {
      closeChatUpBar();
      return;
    }
    var wasOpen = !!_chatUpBarKind;
    _chatUpBarKind = kind;
    if (kind !== 'more') _chatCustomEditMode = false;
    updateChatScrollBottomBtn(false);
    renderChatUpPopover();
    if (!wasOpen) layerPush('chatUpPop');
  }

  function closeChatUpBar() {
    if (!_chatUpBarKind) return;
    _chatUpBarKind = '';
    _chatCustomEditMode = false;
    renderChatUpPopover();
    layerPop('chatUpPop');
  }

  document.addEventListener('click', function (ev) {
    if (!_chatUpBarKind) return;
    var wrap = document.getElementById('chatComposerWrap');
    if (wrap && !wrap.contains(ev.target)) {
      closeChatUpBar();
    }
  }, true);

  renderChatCustomToolsBar();

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && _chatUpBarKind) {
      closeChatUpBar();
      return;
    }
    if (ev.defaultPrevented) return;
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target && ev.target.getAttribute && ev.target.getAttribute('role') === 'button') {
      var tag = (ev.target.tagName || '').toUpperCase();
      if (tag !== 'BUTTON' && tag !== 'A' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
        ev.preventDefault();
        ev.target.click();
      }
    }
  });


