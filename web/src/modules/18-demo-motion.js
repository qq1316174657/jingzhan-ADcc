/* 背景气泡、进度、光泽与签到反馈。数值统一由 MirrorUpdates 处理。 */
(function () {
  var _ovIntroPlayed = false;
  var _toolsIntroPlayed = false;
  var _detailWasOpen = false;
  var _lastDetailStid = '';
  var _modelWasOpen = false;
  var _lastTabSlot = 0;
  var _patchingDom = false;
  var _cardPressEl = null;
  var _cardPressX = 0;
  var _cardPressY = 0;
  var _reduceMq = null;
  function canRunMotion() {
    var root = document.documentElement;
    if (!root) return false;
    if (root.classList.contains('fx-simple')) return false;
    if (!_reduceMq && window.matchMedia) _reduceMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (_reduceMq && _reduceMq.matches) return false;
    return true;
  }

  function hasAnyModalOpen() {
    return !!document.querySelector('.pop-root.open, .sheet2.open, #renameSheet.open');
  }

  function syncModalGateClass() {
    if (!document.body) return;
    document.body.classList.toggle('jz-modal-open', hasAnyModalOpen());
  }

  /* 气泡 palette 缓存：每帧不再新建数组；键含 palette+明暗，主题切换自动失效 */
  var _bubblePaletteCache = null;
  var _bubblePaletteKey = '';
  function getBubblePalette() {
    var root = document.documentElement;
    var isDark = root && root.classList.contains('dark');
    var pal = (root && root.getAttribute('data-palette')) || 'cobalt';
    var _key = pal + '|' + (isDark ? 'dark' : 'light');
    if (_bubblePaletteCache && _bubblePaletteKey === _key) return _bubblePaletteCache;
    var _cols = _bubblePaletteCompute(pal, isDark);
    _bubblePaletteCache = _cols;
    _bubblePaletteKey = _key;
    return _cols;
  }
  function _bubblePaletteCompute(pal, isDark) {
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
      /* ADR-002: 保留空 #jzBubbles 占位节点兼容回归测试，停止 30fps 粒子绘制空转 */
      var cvs = document.createElement('canvas');
      cvs.id = 'jzBubbles';
      cvs.setAttribute('aria-hidden', 'true');
      vp.insertBefore(cvs, track || vp.firstChild);
    }
  }

  function initBubbles(cvs) {
    var ctx = cvs.getContext && cvs.getContext('2d');
    if (!ctx) return;
    var W = 0, H = 0, ps = [], lastTs = 0, rafId = 0, bubbleWakeTimer = null, wakeDeadline = 0;
    /* Q-P0C：多暂停源 Set 合并 + 相位快照。任一源在位即暂停；首个源
       进入时快照全部粒子相位，最后一个源退出时按快照续跑并固定步长，
       不用 wall-clock 反推，暂停多久都不漂移/跳变。 */
    var pauseSources = new Set();
    var phaseSnap = null, resumeSnapshot = false;
    var pauseDeadlines = {};
    function bubblePauseAdd(src) {
      if (!pauseSources.size) {
        phaseSnap = ps.map(function (p) { return { x: p.x, y: p.y, vx: p.vx, vy: p.vy, r: p.r, len: p.len, w: p.w, idx: p.idx }; });
      }
      pauseSources.add(src);
      lastTs = 0;
    }
    function bubblePauseRemove(src) {
      if (!pauseSources.delete(src)) return;
      if (pauseSources.size) return;
      if (phaseSnap) {
        for (var i = 0; i < ps.length && i < phaseSnap.length; i++) {
          var p = ps[i], q = phaseSnap[i];
          p.x = q.x; p.y = q.y; p.vx = q.vx; p.vy = q.vy; p.r = q.r; p.len = q.len; p.w = q.w; p.idx = q.idx;
        }
        phaseSnap = null;
        resumeSnapshot = true;
      }
      lastTs = 0;
      lastUserInteractAt = Date.now();
      scheduleBubbleWake(0);
    }
    var SCALE = 0.5;
    var FRAME_MS = 33; /* ~30fps 轻量粒子流光，约束在底栏上方且闲置 12s 自动休眠保 120Hz 与续航 */
    var lastUserInteractAt = Date.now();
    function touchBubbleActivity() { lastUserInteractAt = Date.now(); if (!rafId && !document.hidden) scheduleBubbleWake(260); }
    cvs.style.width = '100%';
    cvs.style.height = '100%';
    function resize() {
      W = cvs.width = Math.max(200, Math.round((window.innerWidth || 390) * SCALE));
      H = cvs.height = Math.max(360, Math.round((window.innerHeight || 844) * SCALE));
    }
    resize();
    window.addEventListener('resize', resize, { passive: true });
    var initSafeH = Math.max(120, H - Math.round(96 * SCALE));
    for (var i = 0; i < 18; i++) {
      var spd = (18 + Math.random() * 34) * SCALE;
      var ang = -Math.PI * 0.5 + (Math.random() - 0.5) * 0.55;
      ps.push({
        x: Math.random() * W,
        y: Math.random() * initSafeH,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: (1.5 + Math.random() * 2.6) * SCALE,
        len: (6 + Math.random() * 12) * SCALE,
        w: Math.random() * 6.28,
        idx: i % 5
      });
    }
    function scheduleBubbleWake(ms) {
      /* 最早截止优先：已有更晚的唤醒定时器时改期提前，不让恢复被拖住 */
      var deadline = Date.now() + (ms || 0);
      if (bubbleWakeTimer && wakeDeadline <= deadline) return;
      if (bubbleWakeTimer) clearTimeout(bubbleWakeTimer);
      wakeDeadline = deadline;
      bubbleWakeTimer = setTimeout(function () {
        bubbleWakeTimer = null; wakeDeadline = 0;
        if (!rafId && !document.hidden) rafId = requestAnimationFrame(loop);
      }, Math.max(0, ms || 0));
    }
    function pauseBriefly(src, ms) {
      bubblePauseAdd(src);
      pauseDeadlines[src] = Date.now() + (ms || 240);
      scheduleBubbleWake(ms || 240);
    }
    function expireBriefPauses() {
      var now = Date.now();
      ['scroll', 'touch'].forEach(function (src) {
        if (pauseDeadlines[src] && pauseDeadlines[src] <= now) {
          delete pauseDeadlines[src];
          bubblePauseRemove(src);
        }
      });
    }
    window.addEventListener('scroll', function () { touchBubbleActivity(); pauseBriefly('scroll', 240); }, { passive: true, capture: true });
    window.addEventListener('touchstart', function () { touchBubbleActivity(); pauseBriefly('touch', 300); }, { passive: true, capture: true });
    function loop(now) {
      rafId = 0;
      expireBriefPauses();
      /* 流畅度：暂停门控期真正停 rAF（不再 120Hz 空转），靠定时器低频唤醒复查，气泡轨迹/速度不变。
         各门控登记为独立暂停源，全部退出才按相位快照续跑。 */
      if (document.hidden) { bubblePauseAdd('hidden'); return; }
      bubblePauseRemove('hidden');
      if (!canRunMotion()) { bubblePauseAdd('fx'); scheduleBubbleWake(600); return; }
      bubblePauseRemove('fx');
      if (document.documentElement && document.documentElement.classList.contains('fx-soft')) {
        bubblePauseAdd('fx-soft');
        if (lastTs) { ctx.clearRect(0, 0, W, H); lastTs = 0; }
        scheduleBubbleWake(600); return;
      }
      bubblePauseRemove('fx-soft');
      var bc = document.body && document.body.classList;
      var cmEl = (typeof document.getElementById === 'function') ? document.getElementById('communityHost') : null;
      var cmOpen = !!(cmEl && cmEl.classList && cmEl.classList.contains('open'));
      var onChatOrToolsTab = (typeof activeTab !== 'undefined' && (activeTab === 'chat' || activeTab === 'tools'));
      var idleSleep = (Date.now() - lastUserInteractAt) > 12000;
      var enteringPage = window.MirrorSpringFold && window.MirrorSpringFold.pageActive();
      if (cmOpen || onChatOrToolsTab || idleSleep || enteringPage || (bc && (bc.contains('scrolling') || bc.contains('ptr-pulling') || bc.contains('tab-sliding') || bc.contains('detail-sliding') || bc.contains('detail-open') || bc.contains('cm-open') || bc.contains('msf-folding') || bc.contains('jz-modal-open')))) {
        bubblePauseAdd('gate');
        if ((cmOpen || onChatOrToolsTab) && lastTs) { ctx.clearRect(0, 0, W, H); lastTs = 0; }
        scheduleBubbleWake(idleSleep ? 1800 : (onChatOrToolsTab || cmOpen ? 500 : 240));
        return;
      }
      bubblePauseRemove('gate');
      /* 全局流畅:批量操作期间粒子暂停(相位快照续跑,轨迹速度不变),
         不与测速/签到/刷新抢主线程与 backdrop 合成 */
      if (typeof isAnyBatchActiveForSave === 'function' && isAnyBatchActiveForSave()) {
        bubblePauseAdd('batch'); scheduleBubbleWake(500); return;
      }
      bubblePauseRemove('batch');
      if (pauseSources.size) { scheduleBubbleWake(120); return; }
      if (lastTs && (now - lastTs) < FRAME_MS) { scheduleBubbleWake(Math.max(0, FRAME_MS - (now - lastTs) - 8)); return; }
      var dt = lastTs ? Math.min(0.06, Math.max(0.016, (now - lastTs) / 1000)) : 0.033;
      // 恢复首帧重画暂停时的位置和朝向，下一帧再积分，避免边缘粒子突然绕回。
      if (resumeSnapshot) { dt = 0; resumeSnapshot = false; }
      lastTs = now;
      var cols = getBubblePalette();
      var isDark = document.documentElement && document.documentElement.classList.contains('dark');
      var hiCol = isDark ? 'rgba(255,255,255,.55)' : 'rgba(255,255,255,.88)';
      /* 约束在底栏 96px 上方避免穿透 #liquidTabbar backdrop-filter 重合成 */
      var safeBottomH = Math.max(120, H - Math.round(96 * SCALE));
      ctx.clearRect(0, 0, W, H);
      ctx.lineCap = 'round';
      for (var j = 0; j < ps.length; j++) {
        var p = ps[j];
        p.w += 1.4 * dt;
        var dx = p.vx + Math.sin(p.w) * 10 * SCALE;
        var dy = p.vy;
        p.x += dx * dt;
        p.y += dy * dt;
        if (p.y < -14) { p.y = safeBottomH; p.x = Math.random() * W; }
        if (p.y > safeBottomH) p.y = safeBottomH;
        if (p.x < -14) p.x = W + 14;
        if (p.x > W + 14) p.x = -14;
        var mag = Math.hypot(dx, dy) || 1;
        var tx = p.x - (dx / mag) * p.len;
        var ty = p.y - (dy / mag) * p.len;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(p.x, p.y);
        ctx.strokeStyle = cols[p.idx];
        ctx.lineWidth = p.r * 1.15;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 0.72, 0, 6.29);
        ctx.fillStyle = hiCol;
        ctx.fill();
      }
      /* 定时器低频唤醒，不再 120Hz rAF 空转 */
      scheduleBubbleWake(24);
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && !rafId) { bubblePauseRemove('hidden'); rafId = requestAnimationFrame(loop); }
    });
    rafId = requestAnimationFrame(loop);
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
          duration: 680,
          delay: (baseDelay || 0) + i * 42,
          easing: 'cubic-bezier(.22, 1, .36, 1)',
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

    if (!canRunMotion()) return;
    if (!_ovIntroPlayed) {
      _ovIntroPlayed = true;
      var items = wrap.querySelectorAll(':scope > .ov-head-row, :scope > #ovLiveHero, :scope > .filter-bar, :scope > #ovSearchRow, :scope > #ovModeBar, #stationListBox > .ov-cat-card');
      for (var i = 0; i < items.length && i < 10; i++) {
        (function (el, idx) {
          el.style.setProperty('--i', Math.min(idx, 4));
          el.classList.add('jz-rise');
          el.addEventListener('animationend', function () { el.classList.remove('jz-rise'); }, { once: true });
        })(items[i], i);
      }
      animateProgressBars(wrap, 120, false);
    }
  }

  function runToolsEntranceOnce(replay) {
    if ((!replay && _toolsIntroPlayed) || !canRunMotion()) return;
    var tb = document.getElementById('toolsBody');
    if (!tb || !tb.firstElementChild) return;
    _toolsIntroPlayed = true;
    var items = tb.querySelectorAll(':scope > .tool-hero-checkin, :scope > .tool-grid-2x2, :scope > .gw-tools-card, :scope > .jz-group-card');
    var list = [];
    for (var i = 0; i < items.length && i < 10; i++) {
      items[i].classList.remove('jz-rise');
      items[i].style.setProperty('--i', Math.min(i, 4));
      list.push(items[i]);
    }
    requestAnimationFrame(function () {
      for (var j = 0; j < list.length; j++) {
        (function (el) {
          if (!el || !el.isConnected) return;
          el.classList.add('jz-rise');
          el.addEventListener('animationend', function () { el.classList.remove('jz-rise'); }, { once: true });
        })(list[j]);
      }
      animateProgressBars(tb, 140, true);
    });
  }

  function runDetailEntrance(host, isSwitch) {
    if (!host) return;
    ensureButtonShines(host);
    if (!canRunMotion()) return;
    /* 120Hz 零卡顿：详情打开由 #detailHost CSS 平滑滑入、切站由 #detailWrap 沿手势方向滑入，
       不再在下一帧给 6 张卡片叠 960ms .jz-drise（避免首帧闪烁消失、多 GPU 层互抢及 320ms 后 backdrop-filter 逐帧重模糊）；
       仅对当前已展开的用量进度条播放轻量入场。 */
    if (!isSwitch) {
      var openUsage = host.querySelector('#detailUsageCard.open');
      if (openUsage) animateProgressBars(openUsage, 80, true);
    }
  }

  function animateModelOverlayRows(overlay) {
    if (!canRunMotion() || !overlay) return;
    var items = overlay.querySelectorAll('#moList .mo-item');
    var cap = Math.min(items.length, 10);
    for (var i = 0; i < cap; i++) {
      var el = items[i];
      if (typeof el.animate !== 'function') continue;
      el.animate(
        [
          { opacity: 0.86, transform: 'translate3d(0, 6px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' }
        ],
        {
          duration: 200,
          delay: Math.min(i * 14, 96),
          easing: 'cubic-bezier(.22, 1, .36, 1)',
          fill: 'backwards'
        }
      );
    }
  }

  function getTabSlot(bar) {
    if (!bar) return 0;
    if (bar.classList.contains('at-tools')) return 2;
    if (bar.classList.contains('at-gateway')) return 1;
    return 0;
  }

  function onTabBarClassChange(bar) {
    if (!bar || bar.classList.contains('dragging')) return;
    var nextSlot = getTabSlot(bar);
    if (nextSlot === 2 && nextSlot !== _lastTabSlot) {
      requestAnimationFrame(function () { runToolsEntranceOnce(true); });
    }
    _lastTabSlot = nextSlot;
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
    if (Math.abs(ev.clientX - _cardPressX) > 8 || Math.abs(ev.clientY - _cardPressY) > 8) clearCardPress();
  }, { capture: true, passive: true });
  document.addEventListener('pointerup', clearCardPress, { capture: true, passive: true });
  document.addEventListener('pointercancel', clearCardPress, { capture: true, passive: true });

  var _burstCvs = null, _burstCtx = null, _burstParts = [], _burstRaf = 0, _burstLast = 0;
  function ensureBurstCanvas() {
    if (_burstCvs && _burstCvs.isConnected) return _burstCvs;
    if (!document.body) return null;
    var c = document.getElementById('jzBurstCanvas');
    if (!c) {
      c = document.createElement('canvas');
      c.id = 'jzBurstCanvas';
      c.setAttribute('aria-hidden', 'true');
      document.body.appendChild(c);
    }
    _burstCvs = c;
    _burstCtx = c.getContext && c.getContext('2d');
    return c;
  }
  function stepBurst(now) {
    _burstRaf = 0;
    if (!_burstCvs || !_burstCtx || document.hidden || !canRunMotion()) {
      _burstParts.length = 0;
      if (_burstCtx && _burstCvs) _burstCtx.clearRect(0, 0, _burstCvs.width, _burstCvs.height);
      _burstLast = 0;
      return;
    }
    var dt = _burstLast ? Math.min(0.04, Math.max(0.006, (now - _burstLast) / 1000)) : 0.016;
    _burstLast = now;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var w = window.innerWidth || 390;
    var h = window.innerHeight || 844;
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (_burstCvs.width !== pw || _burstCvs.height !== ph) {
      _burstCvs.width = pw;
      _burstCvs.height = ph;
    }
    var ctx = _burstCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    var alive = [];
    for (var i = 0; i < _burstParts.length; i++) {
      var p = _burstParts[i];
      p.life += dt;
      if (p.life >= p.max) continue;
      var drag = Math.pow(0.18, dt);
      p.vx *= drag;
      p.vy = p.vy * drag + 145 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      var t = p.life / p.max;
      var alpha = t < 0.2 ? 1 : Math.max(0, 1 - (t - 0.2) / 0.8);
      var rad = Math.max(0.6, p.r * (1 - t * 0.65));
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.col;
      ctx.beginPath();
      ctx.arc(p.x, p.y, rad, 0, 6.283);
      ctx.fill();
      alive.push(p);
    }
    ctx.globalAlpha = 1;
    _burstParts = alive;
    if (_burstParts.length) {
      _burstRaf = requestAnimationFrame(stepBurst);
    } else {
      ctx.clearRect(0, 0, w, h);
      _burstLast = 0;
    }
  }
  function spawnBurst(cx, cy, count) {
    if (!canRunMotion() || !document.body || document.hidden) return;
    if (!ensureBurstCanvas() || !_burstCtx) return;
    var cols = getSparkPalette();
    var n = Math.min(34, Math.max(16, count || 28));
    if (_burstParts.length > 72) _burstParts.splice(0, _burstParts.length - 48);
    for (var i = 0; i < n; i++) {
      var ang = Math.random() * 6.28318;
      var spd = 80 + Math.random() * 170;
      _burstParts.push({
        x: cx,
        y: cy,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 70,
        r: 2.4 + Math.random() * 3.4,
        col: cols[i % cols.length],
        life: 0,
        max: 1.05 + Math.random() * 0.55
      });
    }
    if (!_burstRaf) {
      _burstLast = 0;
      _burstRaf = requestAnimationFrame(stepBurst);
    }
  }
  window.JZSpringBurst = spawnBurst;

  document.addEventListener('click', function (ev) {
    if (!canRunMotion() || !ev.target || !ev.target.closest) return;

    var ckBtn = ev.target.closest('#detailDock .dock-btn.primary, #detailDock .dock-btn.btn-primary, #ovLivePulseBtn');
    if (ckBtn) {
      var oc = ckBtn.getAttribute('onclick') || '';
      var isCheckin = ckBtn.id === 'ovLivePulseBtn'
        ? (oc.indexOf("'checkin'") !== -1 || oc.indexOf('"checkin"') !== -1)
        : (oc.indexOf('doCheckin') !== -1 || oc.indexOf('toggleManualCheckinDone') !== -1);
      if (isCheckin) {
        var rect = ckBtn.getBoundingClientRect();
        spawnBurst(rect.left + rect.width * 0.5, rect.top + rect.height * 0.5, 32);
      }
    }
  }, true);

  function bootDemoMotion() {
    ensureBgMotionLayer();
    runOverviewDecorAndEntrance();
    var detailHost = document.getElementById('detailHost');
    if (detailHost && typeof MutationObserver === 'function') {
      var detObs = new MutationObserver(function () {
        var isOpen = detailHost.classList.contains('active');
        var stid = detailHost.getAttribute('data-stid') || '';
        if (isOpen && (!_detailWasOpen || stid !== _lastDetailStid)) {
          var _wasOpenBefore = _detailWasOpen;
          _detailWasOpen = true;
          _lastDetailStid = stid;
          runDetailEntrance(detailHost, _wasOpenBefore);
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
      var tbObs = new MutationObserver(function () { onTabBarClassChange(tabBar); });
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
