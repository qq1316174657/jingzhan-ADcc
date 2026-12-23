/* ===== JZ-DEMO-MOTION-JS START ===== */
/* 镜站 · 全站动效增强与 120Hz 性能加固引擎（v4）：
 * 1. 背景 4 光斑 + 14 颗 30fps 节流轻气泡（滚动/下拉/折叠/弹窗打开自动暂停）
 * 2. 首页总余额与今日消耗 1500ms / 详情余额 1300ms 四次方缓出 count-up（不触发 MO 风暴）
 * 3. 首屏 / 工具页 / 详情页错峰弹簧入场 + 分类展开子行弹入 + 模型弹窗逐行弹入
 * 4. 主按钮 2.6s 流光（零强制回流）+ Tab 水滴弹性拉伸 + 签到粒子爆发
 * 5. 整卡按压联动（.jz-card-pressing），全站消除内层矩形框
 */
(function () {
  var _ovIntroPlayed = false;
  var _toolsIntroPlayed = false;
  var _ovCountPlayedVal = null;
  var _ovSpendPlayedVal = null;
  var _detailWasOpen = false;
  var _lastDetailStid = '';
  var _modelWasOpen = false;
  var _lastTabSlot = 0;
  var _tabStretchAnim = null;
  var _patchingDom = false;
  var _ovCountToken = 0;
  var _ovSpendToken = 0;
  var _detCountToken = 0;
  var _cardPressEl = null;
  var _cardPressX = 0;
  var _cardPressY = 0;

  function canRunMotion() {
    var root = document.documentElement;
    if (!root) return false;
    if (root.classList.contains('fx-simple')) return false;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    return true;
  }

  function hasAnyModalOpen() {
    return !!document.querySelector('.pop-root.open, .sheet2.open, #renameSheet.open');
  }

  function syncModalGateClass() {
    if (!document.body) return;
    document.body.classList.toggle('jz-modal-open', hasAnyModalOpen());
  }

  function getBubblePalette() {
    var root = document.documentElement;
    var isDark = root && root.classList.contains('dark');
    var pal = (root && root.getAttribute('data-palette')) || 'cobalt';
    if (pal === 'viridian') {
      return isDark
        ? ['rgba(45,212,191,.28)', 'rgba(52,211,153,.24)', 'rgba(56,189,248,.24)', 'rgba(94,234,212,.22)', 'rgba(16,185,129,.24)']
        : ['rgba(16,185,129,.34)', 'rgba(20,184,166,.32)', 'rgba(56,189,248,.30)', 'rgba(45,212,191,.34)', 'rgba(13,148,136,.28)'];
    }
    if (pal === 'crimson') {
      return isDark
        ? ['rgba(251,113,133,.26)', 'rgba(251,146,60,.24)', 'rgba(192,132,252,.22)', 'rgba(244,63,94,.24)', 'rgba(253,186,116,.22)']
        : ['rgba(244,63,94,.30)', 'rgba(251,146,60,.30)', 'rgba(168,85,247,.26)', 'rgba(251,113,133,.32)', 'rgba(225,29,72,.26)'];
    }
    return isDark
      ? ['rgba(56,182,255,.28)', 'rgba(99,102,241,.24)', 'rgba(34,211,238,.24)', 'rgba(10,132,255,.26)', 'rgba(125,211,252,.22)']
      : ['rgba(56,182,255,.36)', 'rgba(0,113,227,.28)', 'rgba(34,211,238,.34)', 'rgba(99,102,241,.26)', 'rgba(56,189,248,.32)'];
  }

  function getSparkPalette() {
    var pal = (document.documentElement && document.documentElement.getAttribute('data-palette')) || 'cobalt';
    if (pal === 'viridian') return ['#10b981', '#14b8a6', '#38bdf8', '#2dd4bf', '#34d399', '#0ea5e9'];
    if (pal === 'crimson') return ['#f43f5e', '#fb923c', '#f59e0b', '#ec4899', '#a855f7', '#fb7185'];
    return ['#0071e3', '#38b6ff', '#34c759', '#5ac8fa', '#6366f1', '#22d3ee'];
  }

  function ensureBgMotionLayer() {
    var vp = document.getElementById('tabViewport');
    var track = document.getElementById('tabTrack');
    if (!vp) return;
    if (!document.getElementById('jzBgLayer')) {
      var bg = document.createElement('div');
      bg.id = 'jzBgLayer';
      bg.className = 'jz-bg-layer';
      bg.setAttribute('aria-hidden', 'true');
      bg.innerHTML = '<div class="jz-blob b1"></div><div class="jz-blob b2"></div><div class="jz-blob b3"></div><div class="jz-blob b4"></div>';
      vp.insertBefore(bg, track || vp.firstChild);
    }
    if (!document.getElementById('jzBubbles')) {
      var cvs = document.createElement('canvas');
      cvs.id = 'jzBubbles';
      cvs.setAttribute('aria-hidden', 'true');
      vp.insertBefore(cvs, track || vp.firstChild);
      initBubbles(cvs);
    }
  }

  function initBubbles(cvs) {
    var ctx = cvs.getContext && cvs.getContext('2d');
    if (!ctx) return;
    var W = 0, H = 0, ps = [], scrollPaused = false, scrollTimer = null, lastTs = 0, rafId = 0;
    var SCALE = 0.5;
    var FRAME_MS = 42; /* ~24fps 轻气泡背景，避免每帧触发顶/底栏 backdrop-filter 重算，保前景 60-120fps */
    cvs.style.width = '100%';
    cvs.style.height = '100%';
    function resize() {
      W = cvs.width = Math.max(180, Math.round((window.innerWidth || 390) * SCALE));
      H = cvs.height = Math.max(320, Math.round((window.innerHeight || 844) * SCALE));
    }
    resize();
    window.addEventListener('resize', resize, { passive: true });
    for (var i = 0; i < 10; i++) {
      ps.push({
        x: Math.random() * W,
        y: Math.random() * H,
        r: (2 + Math.random() * 4.5) * SCALE,
        vy: (14 + Math.random() * 28) * SCALE,
        w: Math.random() * 6.28,
        idx: i % 5
      });
    }
    function pauseBriefly(ms) {
      scrollPaused = true;
      if (scrollTimer) clearTimeout(scrollTimer);
      scrollTimer = setTimeout(function () { scrollPaused = false; lastTs = 0; }, ms || 240);
    }
    window.addEventListener('scroll', function () { pauseBriefly(240); }, { passive: true, capture: true });
    window.addEventListener('touchstart', function () { pauseBriefly(320); }, { passive: true, capture: true });
    function loop(now) {
      rafId = 0;
      if (document.hidden) { lastTs = 0; return; }
      rafId = requestAnimationFrame(loop);
      if (scrollPaused || !canRunMotion()) { lastTs = 0; return; }
      var bc = document.body && document.body.classList;
      if (bc && (bc.contains('scrolling') || bc.contains('ptr-pulling') || bc.contains('tab-sliding') || bc.contains('detail-sliding') || bc.contains('detail-open') || bc.contains('msf-folding') || bc.contains('jz-modal-open'))) { lastTs = 0; return; }
      if (lastTs && (now - lastTs) < FRAME_MS) return;
      var dt = lastTs ? Math.min(0.08, Math.max(0.016, (now - lastTs) / 1000)) : 0.042;
      lastTs = now;
      var cols = getBubblePalette();
      var isDark = document.documentElement && document.documentElement.classList.contains('dark');
      var hiCol = isDark ? 'rgba(255,255,255,.45)' : 'rgba(255,255,255,.82)';
      ctx.clearRect(0, 0, W, H);
      for (var j = 0; j < ps.length; j++) {
        var p = ps[j];
        p.y -= p.vy * dt;
        p.w += 1.25 * dt;
        p.x += Math.sin(p.w) * 11 * dt;
        if (p.y < -8) { p.y = H + 8; p.x = Math.random() * W; }
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, 6.29);
        ctx.fillStyle = cols[p.idx];
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x - p.r * 0.35, p.y - p.r * 0.35, p.r * 0.32, 0, 6.29);
        ctx.fillStyle = hiCol;
        ctx.fill();
      }
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && !rafId) { lastTs = 0; rafId = requestAnimationFrame(loop); }
    });
    rafId = requestAnimationFrame(loop);
  }

  function cancelNativeRoll(el) {
    try {
      if (typeof rollTasks !== 'undefined' && Array.isArray(rollTasks)) {
        for (var i = rollTasks.length - 1; i >= 0; i--) {
          if (rollTasks[i] && rollTasks[i].el === el) rollTasks.splice(i, 1);
        }
      }
    } catch (eR) {}
  }

  function formatCountHtml(val, dec, prefix, suffix) {
    if (typeof fmtNumHtml === 'function') {
      return fmtNumHtml(val, dec, prefix, suffix);
    }
    var s = Number(val).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    return (prefix || '') + s + (suffix || '');
  }

  function runQuarticCountUp(el, durationMs, checkContinue) {
    if (!el || !canRunMotion()) return;
    var raw = el.getAttribute('data-count');
    if (raw == null) return;
    var target = parseFloat(raw);
    if (!isFinite(target) || target <= 0) return;
    var dec = parseInt(el.getAttribute('data-dec') || '2', 10);
    if (!isFinite(dec) || dec < 0) dec = 2;
    var prefix = el.getAttribute('data-prefix') || '';
    var suffix = el.getAttribute('data-suffix') || '';

    cancelNativeRoll(el);
    var t0 = null;
    function writeVal(v) {
      _patchingDom = true;
      try {
        el.innerHTML = formatCountHtml(v, dec, prefix, suffix);
      } finally {
        _patchingDom = false;
      }
    }
    function step(now) {
      if (!el.isConnected || (checkContinue && !checkContinue())) return;
      if (t0 === null) t0 = now;
      var p = Math.min(1, (now - t0) / durationMs);
      var eased = 1 - Math.pow(1 - p, 4);
      var cur = p < 1 ? (target * eased) : target;
      writeVal(cur);
      if (p < 1) {
        requestAnimationFrame(step);
      }
    }
    writeVal(0);
    requestAnimationFrame(step);
  }

  function triggerOverviewHeroCountUp() {
    var balEl = document.getElementById('ovHeroBal');
    if (balEl && balEl.hasAttribute('data-count')) {
      var target = parseFloat(balEl.getAttribute('data-count'));
      if (isFinite(target) && target > 0 && (_ovCountPlayedVal === null || _ovCountPlayedVal <= 0)) {
        _ovCountPlayedVal = target;
        var myTok = ++_ovCountToken;
        runQuarticCountUp(balEl, 1500, function () { return myTok === _ovCountToken; });
      }
    }
    var spendEl = document.getElementById('ovThirdVal');
    if (spendEl && spendEl.hasAttribute('data-count')) {
      var spendT = parseFloat(spendEl.getAttribute('data-count'));
      if (isFinite(spendT) && spendT > 0 && (_ovSpendPlayedVal === null || _ovSpendPlayedVal <= 0)) {
        _ovSpendPlayedVal = spendT;
        var mySpTok = ++_ovSpendToken;
        runQuarticCountUp(spendEl, 1300, function () { return mySpTok === _ovSpendToken; });
      }
    }
  }

  function triggerDetailHeroCountUp(host) {
    if (!host) return;
    var balEl = host.querySelector('#detailHero .balance[data-count]');
    if (!balEl) return;
    var myTok = ++_detCountToken;
    runQuarticCountUp(balEl, 1300, function () {
      return myTok === _detCountToken && host.classList.contains('active');
    });
  }

  function animateProgressBars(rootEl, baseDelay, forceReplay) {
    if (!canRunMotion() || !rootEl) return;
    var bars = rootEl.querySelectorAll('.ov-lh-bar > i, .prop-fill, .meta-bar > i, .ckstat-bar > i');
    var cap = Math.min(bars.length, 16);
    for (var i = 0; i < cap; i++) {
      var bar = bars[i];
      if (!bar || typeof bar.animate !== 'function') continue;
      var target = bar.style.transform || '';
      if (!target || /scaleX\(\s*0(?:\.0+)?\s*\)/i.test(target)) continue;
      if (!forceReplay && bar.dataset && bar.dataset.jzBarGrown === target) continue;
      if (bar.dataset) bar.dataset.jzBarGrown = target;
      bar.animate(
        [
          { transform: 'scaleX(0)' },
          { transform: target }
        ],
        {
          duration: 1050,
          delay: (baseDelay || 0) + i * 90,
          easing: 'cubic-bezier(.22, 1.24, .36, 1)',
          fill: 'backwards'
        }
      );
    }
  }

  function ensureButtonShines(scope) {
    var root = scope || document;
    var btns = root.querySelectorAll('#detailDock .dock-btn.primary, #detailDock .dock-btn.btn-primary, #page-0 .tb-pill.ov-add');
    if (!btns.length) return;
    _patchingDom = true;
    try {
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (!b || b.querySelector(':scope > .jz-btn-shine')) continue;
        var sh = document.createElement('span');
        sh.className = 'jz-btn-shine';
        sh.setAttribute('aria-hidden', 'true');
        b.insertBefore(sh, b.firstChild);
      }
    } finally {
      _patchingDom = false;
    }
  }

  function runOverviewDecorAndEntrance() {
    var wrap = document.getElementById('overviewWrap');
    if (!wrap) return;
    ensureButtonShines(wrap);
    triggerOverviewHeroCountUp();

    if (!canRunMotion()) return;
    if (!_ovIntroPlayed) {
      _ovIntroPlayed = true;
      var items = wrap.querySelectorAll(':scope > .ov-head-row, :scope > #ovLiveHero, :scope > .filter-bar, :scope > #ovSearchRow, :scope > #ovModeBar, #stationListBox > .ov-cat-card');
      for (var i = 0; i < items.length && i < 10; i++) {
        items[i].style.setProperty('--i', i);
        items[i].classList.add('jz-rise');
      }
      animateProgressBars(wrap, 180, false);
    }
  }

  function runToolsEntranceOnce() {
    if (_toolsIntroPlayed || !canRunMotion()) return;
    var tb = document.getElementById('toolsBody');
    if (!tb) return;
    _toolsIntroPlayed = true;
    var items = tb.querySelectorAll(':scope > .tools-head-row, :scope > #toolsMetaStrip, :scope > .tool-grid-2x2, :scope > .gw-tools-card, :scope > .tool-group, :scope > .tool-pair-row');
    for (var i = 0; i < items.length && i < 8; i++) {
      items[i].style.setProperty('--i', i);
      items[i].classList.add('jz-rise');
    }
    animateProgressBars(tb, 200, true);
  }


  function runDetailEntrance(host) {
    if (!host) return;
    ensureButtonShines(host);
    triggerDetailHeroCountUp(host);
    if (!canRunMotion()) return;
    var parts = host.querySelectorAll('#detailTopbar, #detailHero, #detailAcctWrap, #detailUsageCard, #detailStatusCard, #detailAccessCard, #detailMore');
    for (var i = 0; i < parts.length; i++) {
      parts[i].classList.remove('jz-drise');
      parts[i].style.setProperty('--i', i);
    }
    requestAnimationFrame(function () {
      for (var j = 0; j < parts.length; j++) {
        if (parts[j] && parts[j].isConnected) parts[j].classList.add('jz-drise');
      }
      animateProgressBars(host, 200, true);
    });
  }

  function animateModelOverlayRows(overlay) {
    if (!canRunMotion() || !overlay) return;
    var items = overlay.querySelectorAll('#modelList .mo-item');
    var cap = Math.min(items.length, 10);
    for (var i = 0; i < cap; i++) {
      var el = items[i];
      if (typeof el.animate !== 'function') continue;
      el.animate(
        [
          { opacity: 0, transform: 'translate3d(0, 18px, 0) scale(.94)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' }
        ],
        {
          duration: 620,
          delay: i * 60,
          easing: 'cubic-bezier(.22, 1.4, .36, 1)',
          fill: 'backwards'
        }
      );
    }
  }

  function getTabSlot(bar) {
    if (!bar) return 0;
    if (bar.classList.contains('at-tools')) return 3;
    if (bar.classList.contains('at-community')) return 2;
    if (bar.classList.contains('at-chat')) return 1;
    return 0;
  }

  function onTabBarClassChange(bar) {
    if (!bar) return;
    var pill = bar.querySelector('.tab-liquid-pill');
    if (bar.classList.contains('dragging')) {
      if (_tabStretchAnim) { try { _tabStretchAnim.cancel(); } catch (eC) {} _tabStretchAnim = null; }
      return;
    }
    var nextSlot = getTabSlot(bar);
    if (nextSlot === 3) runToolsEntranceOnce();
    if (nextSlot === _lastTabSlot) return;
    var prevSlot = _lastTabSlot;
    _lastTabSlot = nextSlot;
    if (!canRunMotion() || !pill || typeof pill.animate !== 'function') return;

    var fromPct = prevSlot * 100;
    var toPct = nextSlot * 100;
    var midPct = (fromPct + toPct) * 0.5;
    if (_tabStretchAnim) { try { _tabStretchAnim.cancel(); } catch (eC2) {} }
    _tabStretchAnim = pill.animate(
      [
        { transform: 'translate3d(' + fromPct + '%, 0, 0) scaleX(1) scaleY(1)' },
        { transform: 'translate3d(' + midPct + '%, 0, 0) scaleX(1.14) scaleY(.92)', offset: 0.42 },
        { transform: 'translate3d(' + toPct + '%, 0, 0) scaleX(.97) scaleY(1.03)', offset: 0.78 },
        { transform: 'translate3d(' + toPct + '%, 0, 0) scaleX(1) scaleY(1)' }
      ],
      {
        duration: 400,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'none'
      }
    );
  }

  function clearCardPress() {
    if (_cardPressEl) {
      _cardPressEl.classList.remove('jz-card-pressing');
      _cardPressEl = null;
    }
  }

  document.addEventListener('pointerdown', function (ev) {
    clearCardPress();
    if (!canRunMotion() || !ev.target || !ev.target.closest) return;
    var head = ev.target.closest('.ov-cat-head, .gw-card-head, .detail-more-head');
    if (!head) return;
    var card = head.closest('.ov-cat-card, .gw-tools-card, .detail-more-card');
    if (!card) return;
    _cardPressEl = card;
    _cardPressX = ev.clientX;
    _cardPressY = ev.clientY;
    card.classList.add('jz-card-pressing');
  }, { capture: true, passive: true });

  document.addEventListener('pointermove', function (ev) {
    if (!_cardPressEl) return;
    if (Math.abs(ev.clientX - _cardPressX) > 8 || Math.abs(ev.clientY - _cardPressY) > 8) {
      clearCardPress();
    }
  }, { capture: true, passive: true });
  document.addEventListener('pointerup', clearCardPress, { capture: true, passive: true });
  document.addEventListener('pointercancel', clearCardPress, { capture: true, passive: true });

  function spawnBurst(cx, cy, count) {
    if (!canRunMotion() || !document.body) return;
    var cols = getSparkPalette();
    var n = count || 46;
    for (var i = 0; i < n; i++) {
      var sp = document.createElement('span');
      sp.className = 'jz-spark';
      var sz = 5 + Math.random() * 8;
      sp.style.left = cx + 'px';
      sp.style.top = cy + 'px';
      sp.style.width = sz + 'px';
      sp.style.height = sz + 'px';
      sp.style.background = cols[i % cols.length];
      document.body.appendChild(sp);
      var ang = Math.random() * 6.28318;
      var dist = 70 + Math.random() * 150;
      var dx = Math.cos(ang) * dist;
      var dy = Math.sin(ang) * dist - 130;
      if (typeof sp.animate === 'function') {
        var anim = sp.animate(
          [
            { transform: 'translate3d(-50%,-50%,0) scale(1)', opacity: 1 },
            { transform: 'translate3d(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px,0) scale(.15)', opacity: 0 }
          ],
          { duration: 850 + Math.random() * 550, easing: 'cubic-bezier(.17,.84,.44,1)' }
        );
        anim.onfinish = (function (el) { return function () { if (el.parentNode) el.parentNode.removeChild(el); }; })(sp);
      } else {
        setTimeout((function (el) { return function () { if (el.parentNode) el.parentNode.removeChild(el); }; })(sp), 900);
      }
    }
  }

  document.addEventListener('click', function (ev) {
    if (!canRunMotion() || !ev.target || !ev.target.closest) return;

    var ckBtn = ev.target.closest('#detailDock .dock-btn.primary, #detailDock .dock-btn.btn-primary, #ovLivePulseBtn');
    if (ckBtn) {
      var isCheckin = true;
      if (ckBtn.id === 'ovLivePulseBtn') {
        var oc = ckBtn.getAttribute('onclick') || '';
        isCheckin = oc.indexOf("'checkin'") !== -1 || oc.indexOf('"checkin"') !== -1;
      }
      if (isCheckin) {
        var rect = ckBtn.getBoundingClientRect();
        spawnBurst(rect.left + rect.width * 0.5, rect.top + rect.height * 0.5, 46);
      }
    }
  }, true);

  function bootDemoMotion() {
    ensureBgMotionLayer();
    runOverviewDecorAndEntrance();

    var pagesRoot = document.getElementById('pagesRoot');
    if (pagesRoot && typeof MutationObserver === 'function') {
      var ovTimer = null;
      var ovObs = new MutationObserver(function () {
        if (_patchingDom || ovTimer) return;
        var bc = document.body && document.body.classList;
        if (bc && (bc.contains('scrolling') || bc.contains('ptr-pulling') || bc.contains('tab-sliding') || bc.contains('detail-sliding'))) return;
        ovTimer = setTimeout(function () {
          ovTimer = null;
          ensureBgMotionLayer();
          runOverviewDecorAndEntrance();
        }, 80);
      });
      ovObs.observe(pagesRoot, { childList: true, subtree: true });
    }

    var detailHost = document.getElementById('detailHost');
    if (detailHost && typeof MutationObserver === 'function') {
      var detObs = new MutationObserver(function () {
        var isOpen = detailHost.classList.contains('active');
        var stid = detailHost.getAttribute('data-stid') || '';
        if (isOpen && (!_detailWasOpen || stid !== _lastDetailStid)) {
          _detailWasOpen = true;
          _lastDetailStid = stid;
          runDetailEntrance(detailHost);
        } else if (!isOpen) {
          _detailWasOpen = false;
          _lastDetailStid = '';
        }
      });
      detObs.observe(detailHost, { attributes: true, attributeFilter: ['class', 'data-stid'] });
    }

    var modelOverlay = document.getElementById('modelOverlay');
    if (modelOverlay && typeof MutationObserver === 'function') {
      var moObs = new MutationObserver(function () {
        var isOpen = modelOverlay.classList.contains('open');
        if (isOpen && !_modelWasOpen) {
          _modelWasOpen = true;
          animateModelOverlayRows(modelOverlay);
        } else if (!isOpen) {
          _modelWasOpen = false;
        }
      });
      moObs.observe(modelOverlay, { attributes: true, attributeFilter: ['class'] });
    }

    var tabBar = document.getElementById('liquidTabbar');
    if (tabBar && typeof MutationObserver === 'function') {
      _lastTabSlot = getTabSlot(tabBar);
      var tbObs = new MutationObserver(function () {
        onTabBarClassChange(tabBar);
      });
      tbObs.observe(tabBar, { attributes: true, attributeFilter: ['class'] });
    }

    if (typeof MutationObserver === 'function') {
      var modalNodes = document.querySelectorAll('.pop-root, .sheet2, #renameSheet');
      if (modalNodes.length) {
        var modalGateTimer = null;
        var modalObs = new MutationObserver(function () {
          if (modalGateTimer) return;
          modalGateTimer = requestAnimationFrame(function () {
            modalGateTimer = null;
            syncModalGateClass();
          });
        });
        for (var mi = 0; mi < modalNodes.length; mi++) {
          modalObs.observe(modalNodes[mi], { attributes: true, attributeFilter: ['class'] });
        }
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootDemoMotion, { once: true });
  } else {
    bootDemoMotion();
  }
  window.addEventListener('load', function () {
    ensureBgMotionLayer();
    runOverviewDecorAndEntrance();
  }, { once: true });
})();
/* ===== JZ-DEMO-MOTION-JS END ===== */
