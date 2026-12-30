/* 交互动效与数字、列表共用的更新调度。 */
(function (global) {
  var _gyroBound = false;
  var _gyroRaf = null;
  var _gyroBeta = 0;
  var _gyroGamma = 0;
  var _gyroLastX = 0;
  var _gyroLastY = 0;
  var _gyroLastTs = 0;
  var _mascotBound = false;
  var _confettiCanvas = null;
  var _confettiRaf = null;
  var _deltaPending = [];
  var _deltaRaf = null;
  var _deltaBatchAt = 0;
  function canAnimate(requireJelly) {
    if (typeof reduceMotion !== 'undefined' && reduceMotion && reduceMotion.matches) return false;
    if (typeof fxMode !== 'undefined') {
      if (fxMode === 'simple') return false;
      if (requireJelly && fxMode !== 'jelly') return false;
    }
    return true;
  }

  function isBusyNow() {
    if (document.hidden) return true;
    var bc = document.body && document.body.classList;
    if (bc && (bc.contains('scrolling') || bc.contains('tab-sliding') || bc.contains('detail-sliding'))) return true;
    if (typeof isMotionBusy === 'function' && isMotionBusy()) return true;
    return false;
  }

  function heroAuraHtml(withGyro) {
    return '<div class="ym-mesh-layer" aria-hidden="true"><i class="ym-mesh-blob b1"></i><i class="ym-mesh-blob b2"></i></div>' +
      (withGyro ? '<div class="ym-gyro-sheen" aria-hidden="true"></div>' : '');
  }

  /* 1. Gyro Foil: <=30fps rAF-throttled leaf transform (ZERO parent CSS var / subtree recalc) */
  function flushGyroFrame(now) {
    _gyroRaf = null;
    if (!canAnimate(true) || isBusyNow()) return;
    if (now - _gyroLastTs < 32) return;
    _gyroLastTs = now;
    var tx = Math.max(-26, Math.min(26, _gyroGamma * 0.70));
    var ty = Math.max(-18, Math.min(18, (_gyroBeta - 42) * 0.42));
    if (Math.abs(tx - _gyroLastX) < 0.8 && Math.abs(ty - _gyroLastY) < 0.8) return;
    _gyroLastX = tx;
    _gyroLastY = ty;
    var intensity = Math.min(0.85, Math.max(0.16, (Math.abs(tx) + Math.abs(ty)) / 36));
    var tf = 'translate3d(' + tx.toFixed(1) + 'px,' + ty.toFixed(1) + 'px,0) rotate(-18deg)';
    var op = intensity.toFixed(2);
    var inDetail = document.body && document.body.classList.contains('detail-open');
    // 不可见页签/分享覆盖层/弹层下直接跳过，避免后台 30fps 驱动离屏节点
    if (!inDetail && typeof activeTab !== 'undefined' && activeTab !== 'stations') return;
    if (document.body && (document.body.classList.contains('jz-modal-open') || document.body.classList.contains('cm-open'))) return;
    var cmH = document.getElementById('communityHost');
    if (cmH && cmH.classList.contains('open')) return;
    var activeHero = document.getElementById(inDetail ? 'detailHero' : 'ovLiveHero');
    if (!activeHero || !activeHero.isConnected) return;
    var sheen = activeHero.querySelector(':scope > .ym-gyro-sheen');
    if (sheen) {
      sheen.style.transform = tf;
      sheen.style.opacity = op;
    }
  }

  function initGyroFoil() {
    if (_gyroBound || typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) return;
    _gyroBound = true;
    window.addEventListener('deviceorientation', function (ev) {
      if (!canAnimate(true) || isBusyNow()) return;
      var inDet = document.body && document.body.classList.contains('detail-open');
      if (!inDet && typeof activeTab !== 'undefined' && activeTab !== 'stations') return;
      if (document.body && document.body.classList.contains('jz-modal-open')) return;
      if (typeof ev.gamma !== 'number' || typeof ev.beta !== 'number') return;
      _gyroGamma = ev.gamma;
      _gyroBeta = ev.beta;
      if (!_gyroRaf) _gyroRaf = requestAnimationFrame(flushGyroFrame);
    }, { passive: true });
  }

  /* 2. Liquid Pill Stretch on Filter Seg & Bottom Tabbar (pure GPU ::after) */
  function pulseSegLiquid(thumb, dir) {
    if (!thumb || !canAnimate(false)) return;
    var cls = dir >= 0 ? 'ym-liq-r' : 'ym-liq-l';
    thumb.classList.remove('ym-liq-r', 'ym-liq-l');
    requestAnimationFrame(function () {
      if (thumb && thumb.isConnected) thumb.classList.add(cls);
    });
  }

  function pulseTabLiquid(bar) {
    if (!bar || !canAnimate(false)) return;
    stopAccent(bar.querySelector('.tab-liquid-pill'));
    bar.classList.remove('ym-tab-bounce');
    requestAnimationFrame(function () {
      if (bar && bar.isConnected) bar.classList.add('ym-tab-bounce');
    });
  }

  /* 3. Pull-to-Refresh Bubble Charge & Pop */
  function updatePtrBubble(pill, dist, ready) {
    if (!pill || !canAnimate(false)) return;
    var ratio = Math.max(0, Math.min(1, dist / 64));
    var sx = 0.90 + ratio * 0.15;
    var sy = 0.94 + ratio * 0.08;
    pill.style.transform = 'scale3d(' + sx.toFixed(3) + ',' + sy.toFixed(3) + ',1)';
    pill.classList.toggle('ym-ptr-charged', !!ready);
  }

  function popPtrBubble(pill, fired) {
    if (!pill) return;
    pill.style.transform = '';
    pill.classList.remove('ym-ptr-charged', 'ym-ptr-burst');
    if (fired && canAnimate(false)) {
      requestAnimationFrame(function () {
        if (pill && pill.isConnected) pill.classList.add('ym-ptr-burst');
      });
    }
  }
  function flushBalanceDeltas() {
    _deltaRaf = null;
    var list = _deltaPending.splice(0, 2);
    _deltaPending.length = 0;
    if (!list.length || !canAnimate(false) || document.hidden) return;
    var measured = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!item.el || !item.el.isConnected) continue;
      var rect = item.el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.top <= window.innerHeight) {
        measured.push({ item: item, left: Math.round(rect.left + rect.width * 0.5), top: Math.max(12, Math.round(rect.top - 6)) });
      }
    }
    for (var j = 0; j < measured.length; j++) {
      var m = measured[j], diff = m.item.diff, parts = m.item.parts, absV = Math.abs(diff);
      var dec = (parts && typeof parts.dec === 'number') ? parts.dec : 2;
      var pre = (parts && parts.prefix) ? parts.prefix : '';
      var suf = (parts && parts.suffix) ? parts.suffix : '';
      var txt = (diff > 0 ? '+' : '−') + pre + (dec === 0 ? Math.round(absV) : absV.toFixed(dec)) + suf;
      var badge = document.createElement('span');
      badge.className = 'ym-delta-float ' + (diff > 0 ? 'pos' : 'neg');
      badge.textContent = txt;
      badge.style.left = m.left + 'px';
      badge.style.top = m.top + 'px';
      document.body.appendChild(badge);
      (function (b) {
        setTimeout(function () { if (b && b.parentNode) b.parentNode.removeChild(b); }, 920);
      })(badge);
    }
  }

  function onNumberRoll(el, from, to, parts) {
    if (!el || !canAnimate(false)) return;
    var diff = to - from;
    if (!isFinite(diff) || Math.abs(diff) < 0.0001) return;
    var isHeroBal = el.id === 'ovHeroBal' || el.classList.contains('balance');
    var isRowBal = el.classList.contains('m-bal');
    if (!isHeroBal && !isRowBal) return;
    var odoCls = diff > 0 ? 'ym-odo-up' : 'ym-odo-down';
    el.classList.remove('ym-odo-up', 'ym-odo-down');
    requestAnimationFrame(function () {
      if (el && el.isConnected) el.classList.add(odoCls);
    });
    if (Math.abs(from - to * 0.72) < 0.01 && to > 0) return;
    if (!isHeroBal && _deltaPending.length >= 1) return;
    var now = Date.now();
    if (now - _deltaBatchAt < 650 && !isHeroBal) return;
    _deltaBatchAt = now;
    _deltaPending.push({ el: el, diff: diff, parts: parts });
    if (!_deltaRaf) _deltaRaf = requestAnimationFrame(flushBalanceDeltas);
  }

  function triggerCheckinStamp(stId) {
    if (!canAnimate(false)) return;
    var targets = [];
    if (stId) {
      var row = document.querySelector('.mini[data-stid="' + stId + '"] .mini-pill.ok');
      if (row) targets.push(row);
    }
    var dockDone = document.querySelector('#detailDock .dock-btn.done');
    if (dockDone) targets.push(dockDone);
    targets.forEach(function (el) {
      el.classList.remove('ym-stamp-drop');
      requestAnimationFrame(function () {
        if (el && el.isConnected) el.classList.add('ym-stamp-drop');
      });
    });
  }

  function burstConfetti(count) {
    if (!canAnimate(false) || document.hidden) return;
    if (typeof window.JZSpringBurst === 'function') {
      var vw = window.innerWidth || 390;
      var vh = window.innerHeight || 800;
      window.JZSpringBurst(vw * 0.5, vh * 0.72, Math.max(18, Math.min(32, Number(count) || 26)));
      return;
    }
    var n = Math.max(14, Math.min(30, Number(count) || 24));
    try {
      if (_confettiRaf) { cancelAnimationFrame(_confettiRaf); _confettiRaf = null; }
      if (_confettiCanvas && _confettiCanvas.parentNode) _confettiCanvas.parentNode.removeChild(_confettiCanvas);
      var cv = document.createElement('canvas');
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      var w = window.innerWidth || 390, h = window.innerHeight || 844;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      cv.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:9992;';
      document.body.appendChild(cv);
      _confettiCanvas = cv;
      var ctx = cv.getContext('2d');
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      var palette = ['#38bdf8', '#2dd4bf', '#34d399', '#fbbf24', '#fb7185', '#a78bfa'];
      var parts = [];
      for (var i = 0; i < n; i++) {
        var ang = (-Math.PI * 0.5) + (Math.random() - 0.5) * 1.3;
        var spd = 2.6 + Math.random() * 2.9;
        parts.push({ x: w * (0.35 + Math.random() * 0.30), y: h * 0.78, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd - 1.2, sz: 4 + Math.random() * 4.2, rot: Math.random() * 6.28, vrot: (Math.random() - 0.5) * 0.12, col: palette[i % palette.length], round: i % 3 === 0 });
      }
      var t0 = performance.now(), dur = 1480;
      function step(now) {
        var p = Math.min(1, (now - t0) / dur);
        ctx.clearRect(0, 0, w, h);
        ctx.globalAlpha = p < 0.7 ? 1 : Math.max(0, (1 - p) / 0.3);
        for (var k = 0; k < parts.length; k++) {
          var pt = parts[k];
          pt.x += pt.vx; pt.y += pt.vy; pt.vy += 0.085; pt.vx *= 0.99; pt.rot += pt.vrot;
          ctx.save(); ctx.translate(pt.x, pt.y); ctx.rotate(pt.rot); ctx.fillStyle = pt.col;
          if (pt.round) { ctx.beginPath(); ctx.arc(0, 0, pt.sz * 0.5, 0, 6.283); ctx.fill(); }
          else ctx.fillRect(-pt.sz * 0.5, -pt.sz * 0.3, pt.sz, pt.sz * 0.6);
          ctx.restore();
        }
        if (p < 1 && _confettiCanvas === cv) _confettiRaf = requestAnimationFrame(step);
        else { _confettiRaf = null; if (cv.parentNode) cv.parentNode.removeChild(cv); if (_confettiCanvas === cv) _confettiCanvas = null; }
      }
      _confettiRaf = requestAnimationFrame(step);
    } catch (eConf) { typeof diagSwallow === 'function' && diagSwallow('16:confetti', eConf); }
  }

  function startDominoWave() {
    if (!canAnimate(false)) return;
    var rows = document.querySelectorAll('#stationListBox .mini');
    for (var i = 0; i < rows.length && i < 10; i++) {
      var el = rows[i];
      el.classList.remove('ym-domino');
      el.style.setProperty('--ym-dly', (i * 28) + 'ms');
      (function (node) {
        requestAnimationFrame(function () { if (node && node.isConnected) node.classList.add('ym-domino'); });
        setTimeout(function () { if (node) node.classList.remove('ym-domino'); }, 920);
      })(el);
    }
  }

  function pulseStationReturn(stId) {
    if (!stId || !canAnimate(false)) return;
    var row = document.querySelector('#stationListBox .mini[data-stid="' + stId + '"]');
    if (!row) return;
    row.classList.remove('ym-ret-pop');
    requestAnimationFrame(function () { if (row && row.isConnected) row.classList.add('ym-ret-pop'); });
    setTimeout(function () { if (row) row.classList.remove('ym-ret-pop'); }, 440);
  }
  function mascotSvg() {
    return '<svg class="ym-mascot-svg" viewBox="0 0 36 36" fill="none" aria-hidden="true">' +
      '<rect x="3" y="5" width="30" height="26" rx="11" stroke="currentColor" stroke-width="2.2" fill="rgba(255,255,255,0.12)"/>' +
      '<g class="ym-mascot-eyes">' +
        '<rect class="ym-mascot-eye" x="11" y="13.5" width="4.4" height="7.5" rx="2.2" fill="currentColor"/>' +
        '<rect class="ym-mascot-eye" x="20.6" y="13.5" width="4.4" height="7.5" rx="2.2" fill="currentColor"/>' +
      '</g></svg>';
  }

  function setMascotGaze(dx, dy) {
    var eyes = document.querySelector('.ym-mascot-eyes');
    if (!eyes) return;
    eyes.style.transform = 'translate3d(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px,0)';
  }

  function initMascotEyes() {
    if (_mascotBound) return;
    _mascotBound = true;
    document.addEventListener('focusin', function (ev) {
      if (ev.target && ev.target.id === 'chatInput' && canAnimate(false)) setMascotGaze(0, 2.5);
    }, true);
    document.addEventListener('focusout', function (ev) {
      if (ev.target && ev.target.id === 'chatInput') setMascotGaze(0, 0);
    }, true);
    document.addEventListener('input', function (ev) {
      if (ev.target && ev.target.id === 'chatInput' && canAnimate(false)) {
        var len = String(ev.target.value || '').length;
        var gx = Math.max(-2.2, Math.min(2.2, ((len % 16) - 8) * 0.26));
        setMascotGaze(gx, 2.6);
      }
    }, true);
  }

  /* 8. PK Street Race (VS Flash + Live TPS Bar) */
  function triggerPkVsFlash() {
    if (!canAnimate(false)) return;
    try {
      var prev = document.querySelector('.ym-pk-vs-toast');
      if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
      var el = document.createElement('div');
      el.className = 'ym-pk-vs-toast';
      el.textContent = '⚔️ PK · VS';
      document.body.appendChild(el);
      setTimeout(function () { if (el && el.parentNode) el.parentNode.removeChild(el); }, 600);
    } catch (ePk) { typeof diagSwallow === 'function' && diagSwallow('16:371', ePk); }
  }

  function pkRaceBarHtml(side, key) {
    if (!side) return '';
    var tps = Number(side.tokPerSec) || 0;
    var ratio = side.streaming
      ? Math.max(0.14, Math.min(1, tps > 0 ? (tps / 85) : 0.28))
      : ((side.content || '').trim() ? 1 : 0.08);
    return '<div class="ym-pk-race-track"><div class="ym-pk-race-fill' + (key === 'right' ? ' side-b' : '') + '" style="transform:scaleX(' + ratio.toFixed(3) + ')"></div></div>';
  }

  function bootYouthMotion() {
    initGyroFoil();
    initMascotEyes();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootYouthMotion);
  } else {
    setTimeout(bootYouthMotion, 0);
  }

  // 数字只写文本，避免缩放、浮层和每帧解析 HTML。快照按容器分隔，币种变化时直接换值。
  var values = new WeakMap(), rolling = new Map(), moving = new Map();
  var deferredAt = new WeakMap();
  function deferNumbers(root) {
    if (!deferredAt.has(root)) deferredAt.set(root, performance.now());
  }
  var frameId = 0, lastFrame = 0, slowFrames = 0;
  function numberKey(el, scope) {
    var row = el.closest('.mini[data-stid]'), sub = el.closest('.ma-sub-row[data-aid]');
    var key = el.dataset.ckey || el.id;
    if (!key && row) key = 'row:' + row.dataset.stid + ':' + (sub ? sub.dataset.aid : '');
    if (!key && el.classList.contains('balance')) key = 'balance';
    if (!key) {
      var box = el.closest('.kv, .tok-box');
      var label = box && box.querySelector('.k, .tk');
      if (label) key = 'stat:' + label.textContent;
    }
    return key && scope + '|' + key;
  }
  function paintNumber(t, n) {
    var el = t.el, p = t.parts;
    var txt = fmtNum(n, p.dec, p.prefix, p.suffix);
    if (el.textContent === txt) return;
    var dec = el.firstElementChild;
    if (!dec && !p.dec) { el.textContent = txt; return; }
    if (dec && dec.classList.contains('money-dec') && el.firstChild.nodeType === 3) {
      var dot = txt.lastIndexOf('.', txt.length - p.suffix.length - 1);
      if (dot >= 0) {
        var left = txt.slice(0, dot), right = txt.slice(dot, txt.length - p.suffix.length);
        if (el.firstChild.nodeValue !== left) el.firstChild.nodeValue = left;
        if (dec.textContent !== right) dec.textContent = right;
        return;
      }
    }
    el.innerHTML = fmtNumHtml(n, p.dec, p.prefix, p.suffix);
  }
  function completeUpdates() {
    if (frameId) cancelAnimationFrame(frameId);
    frameId = lastFrame = slowFrames = 0;
    rolling.forEach(function (t, el) {
      if (el.isConnected && Number(el.dataset.count) === t.parts.target) paintNumber(t, t.parts.target);
    });
    rolling.clear();
    moving.forEach(function (a) { a.cancel(); });
    moving.clear();
  }
  function updateFrame(now) {
    frameId = 0;
    slowFrames = lastFrame && now - lastFrame > 40 ? slowFrames + 1 : 0;
    lastFrame = now;
    if (slowFrames >= 2 || document.hidden || !canAnimate(false) || document.body.classList.contains('scrolling')) {
      completeUpdates(); return;
    }
    rolling.forEach(function (t, el) {
      if (!el.isConnected || Number(el.dataset.count) !== t.parts.target) { rolling.delete(el); return; }
      var u = Math.max(0, Math.min(1, (now - t.start) / t.ms));
      t.value = t.parts.target + (t.from - t.parts.target) * Math.pow(1 - u, 3);
      paintNumber(t, t.value);
      if (u >= 1) rolling.delete(el);
    });
    scheduleFrame();
  }
  function scheduleFrame() {
    if (!rolling.size && !moving.size) { lastFrame = slowFrames = 0; return; }
    if (!frameId) frameId = requestAnimationFrame(updateFrame);
  }
  function isVisible(r) {
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.left < innerWidth && r.right > 0;
  }
  function syncNumbers(root, intro, subset) {
    var prev = values.get(root), next = subset && prev ? prev : new Map(), changes = [];
    var animate = (intro || prev) && canAnimate(false) && !document.hidden && !isMotionBusy();
    var scope = root.dataset.stid || '';
    (subset || root.querySelectorAll('[data-count]')).forEach(function (el) {
      var p = numParts(el);
      if (!isFinite(p.target)) return;
      var key = numberKey(el, scope);
      var old = key && prev && prev.get(key);
      if (intro && el.matches('#ovHeroBal, #ovHeroSpend') && p.target > 0) {
        old = {target:0, prefix:p.prefix, suffix:p.suffix};
      }
      if (key) next.set(key, p);
      var running = rolling.get(el);
      if (running && running.parts.target === p.target && running.parts.prefix === p.prefix &&
          running.parts.suffix === p.suffix && running.parts.dec === p.dec && animate) return;
      rolling.delete(el);
      var from = running ? running.value : old && old.target;
      var should = animate && old && old.prefix === p.prefix && old.suffix === p.suffix &&
        p.target !== from && !el.closest('.ov-cat-card:not(.open), .mini-multi:not(.expanded) .ma-drawer');
      changes.push({el:el, parts:p, from:from, value:from, should:should});
    });
    values.set(root, next);
    // 所有可见性读取都在写入前完成。屏外数字和超额的行直接显示最终值。
    var budget = 6 - rolling.size;
    changes.forEach(function (t) {
      t.play = t.should && budget > 0 && isVisible(t.el.getBoundingClientRect());
      if (t.play) budget--;
    });
    // 折叠保护已用掉的时间计入本次滚动。保留轻动效的最短时长，局部预览不消耗整页记录。
    var start = performance.now(), duration = canAnimate(true) ? 300 : 150;
    if (!subset && deferredAt.has(root)) {
      duration = Math.max(150, duration - (start - deferredAt.get(root)));
      deferredAt.delete(root);
    }
    changes.forEach(function (t) {
      if (t.play) {
        t.start = start; t.ms = duration;
        rolling.set(t.el, t);
        if (!intro && t.from != null && t.from !== t.parts.target) {
          onNumberRoll(t.el, t.from, t.parts.target, t.parts);
        }
      }
      paintNumber(t, t.play ? t.from : t.parts.target);
    });
    scheduleFrame();
  }

  // 仅比较前后都存在的行。普通数据刷新和增删不为列表动画读取布局。
  function beforeOrder(container, draft, selector) {
    if (!selector || !canAnimate(false) || document.hidden || typeof Element.prototype.animate !== 'function') return;
    var rows = Array.from(container.querySelectorAll(selector));
    var wanted = Array.from(draft.querySelectorAll(selector), function (el) { return el.dataset.stid; });
    var ids = new Set(rows.map(function (el) { return el.dataset.stid; })), keep = new Set(wanted);
    var common = wanted.filter(function (id) { return ids.has(id); });
    var retained = rows.filter(function (el) { return keep.has(el.dataset.stid); });
    if (!retained.some(function (el, i) { return common[i] !== el.dataset.stid; })) return;
    var before = new Map();
    retained.forEach(function (el) { before.set(el.dataset.stid, el.getBoundingClientRect().top); });
    moving.forEach(function (anim) { anim.cancel(); });
    moving.clear();
    return before;
  }
  function moveRow(el, dy, drop) {
    if (!el || !el.animate || !canAnimate(false) || document.hidden || (!drop && Math.abs(dy) < 1)) return;
    var prior = moving.get(el);
    if (prior) prior.cancel();
    var y = Math.max(-innerHeight, Math.min(innerHeight, dy));
    var frames = [{transform:'translate3d(0,' + y + 'px,0)'},{transform:'none'}];
    var timing = {duration:canAnimate(true) ? 260 : 140,easing:'cubic-bezier(.22,1,.36,1)'};
    if (canAnimate(true) && el.classList.contains('mg-row-wrap')) {
      // One transform track: avoid playing a second scale animation over FLIP.
      var v = drop ? Math.max(-420, Math.min(420, drop.velocity || 0)) : 0;
      var hop = Math.max(-5, Math.min(5, -y * .065 + v * .004));
      frames = jellyFrames('translate3d(0,' + y + 'px,0) scale(' + (drop ? drop.scale : 1) + ')',
        'translate3d(0,' + hop + 'px,0) scale(' + (drop ? .992 : 1) + ')',
        'translate3d(0,' + (-hop * .22) + 'px,0) scale(' + (drop ? 1.003 : 1) + ')');
      timing = {duration:drop ? 320 : 245, easing:'linear'};
    }
    var anim = el.animate(frames, timing);
    moving.set(el, anim);
    anim.onfinish = anim.oncancel = function () { if (moving.get(el) === anim) moving.delete(el); };
    scheduleFrame();
  }
  function afterOrder(container, selector, before) {
    if (!before) return;
    var moves = [];
    container.querySelectorAll(selector).forEach(function (el) {
      if (moves.length >= 12 || !before.has(el.dataset.stid)) return;
      var r = el.getBoundingClientRect();
      if (isVisible(r)) moves.push([el, before.get(el.dataset.stid) - r.top]);
    });
    moves.forEach(function (pair) { moveRow(pair[0], pair[1]); });
  }
  global.MirrorUpdates = { syncNumbers:syncNumbers, deferNumbers:deferNumbers, beforeOrder:beforeOrder, afterOrder:afterOrder,
    moveRow:moveRow, finish:completeUpdates };
  document.addEventListener('visibilitychange', function () { if (document.hidden) completeUpdates(); });
  if (typeof reduceMotion !== 'undefined' && reduceMotion.addEventListener) {
    reduceMotion.addEventListener('change', completeUpdates);
  }

  // Q1 · 跟手 → 越过目标 → 轻收 → 落稳。关键帧只控制视觉，不提交页面或顺序。
  function jellyFrames(start, peak, recoil, end) {
    return [
      {transform:start, easing:'cubic-bezier(.22,.76,.28,1)'},
      {transform:peak, offset:.46, easing:'cubic-bezier(.32,0,.38,1)'},
      {transform:recoil, offset:.74, easing:'cubic-bezier(.32,0,.36,1)'},
      {transform:end || 'none'}
    ];
  }
  // Separate ownership: a button or dock settling must never switch off the fold mask.
  var accents = new Map();
  function stopAccent(el) {
    var prev = accents.get(el);
    if (!prev) return;
    accents.delete(el);
    prev.anim.cancel();
    if (el && el.style) {
      if (prev.transition) el.style.setProperty('transition', prev.transition, prev.priority);
      else el.style.removeProperty('transition');
    }
    el.classList.remove('jz-q-settle');
  }
  function accent(el, frames, duration) {
    if (!el || !el.isConnected || !el.animate || !canAnimate(true) || document.hidden) return;
    stopAccent(el);
    el.classList.add('jz-q-settle');
    var priorTransition = el.style.getPropertyValue('transition');
    var priorPriority = el.style.getPropertyPriority('transition');
    try {
      // Temporarily give WAAPI exclusive ownership of transform/opacity. The
      // original CSS transition is restored on both finish and cancel.
      el.style.setProperty('transition', 'none', 'important');
      var anim = el.animate(frames, {duration:duration, easing:'linear'});
      var rec = {anim:anim, transition:priorTransition, priority:priorPriority};
      accents.set(el, rec);
      anim.onfinish = anim.oncancel = function () {
        if (accents.get(el) !== rec) return;
        accents.delete(el);
        if (priorTransition) el.style.setProperty('transition', priorTransition, priorPriority);
        else el.style.removeProperty('transition');
        el.classList.remove('jz-q-settle');
      };
    } catch (err) {
      if (priorTransition) el.style.setProperty('transition', priorTransition, priorPriority);
      else el.style.removeProperty('transition');
      el.classList.remove('jz-q-settle');
    }
  }
  function reboundButton(el) {
    if (!canAnimate(true) || !el || !el.matches('.btn,.tb-pill,.seg-btn,.ov-mode-btn,.theme-btn,.sort-pill,.mg-chip-btn,.ck-act') ||
        el.disabled || el.getAttribute('aria-disabled') === 'true' || document.body.classList.contains('scrolling')) return;
    accent(el, jellyFrames('scale3d(.96,.926,1)', 'scale3d(1.018,1.047,1)', 'scale3d(.996,.989,1)'), 245);
  }
  function settleDock(el, slot, m, velocity) {
    if (!canAnimate(true) || !el || !m) return;
    // Percentages track the CSS slot width through any viewport size change.
    var final = 'translate3d(' + (slot * 100) + '%,0,0)';
    var bias = Math.max(-3.6, Math.min(3.6, velocity * 2.4));
    accent(el, jellyFrames('translate3d(' + m.x + 'px,0,0) scale3d(' + m.sx + ',' + m.sy + ',1)',
      final + ' translateX(' + bias + 'px) scale3d(.962,1.058,1)',
      final + ' translateX(' + (-bias * .22) + 'px) scale3d(1.015,.987,1)', final), 340);
  }

  // 只在用户切换时播放。目标布局同步就位，动画没有写回状态的回调。
  // 同一张卡最多一个动画。收起时内容立即退出布局，收拢后的卡片在顶边回弹。
  var activeSprings = new Map();
  var _msfFoldSafetyRaf = 0;
  var _msfFoldSafetySince = 0;
  function pruneDisconnectedMotion() {
    accents.forEach(function (rec, el) {
      if (!el || !el.isConnected) {
        accents.delete(el);
        try { rec.anim.cancel(); } catch (eAcc) { void eAcc; }
      }
    });
    activeSprings.forEach(function (anim, k) {
      if (k !== 'page' && k && typeof k === 'object' && k.isConnected === false) {
        activeSprings.delete(k);
        try { anim.cancel(); } catch (eSp) { void eSp; }
      }
    });
  }
  function _msfFoldWatchTick() {
    _msfFoldSafetyRaf = 0;
    pruneDisconnectedMotion();
    var stillFold = false;
    activeSprings.forEach(function (anim, k) {
      if (k === 'page') return;
      if (!anim || anim.playState === 'finished' || anim.playState === 'idle') activeSprings.delete(k);
      else stillFold = true;
    });
    if (!stillFold || (Date.now() - _msfFoldSafetySince) >= 420) {
      if (!stillFold && document.body) document.body.classList.remove('msf-folding');
      else if ((Date.now() - _msfFoldSafetySince) >= 420 && document.body) document.body.classList.remove('msf-folding');
      return;
    }
    if (typeof requestAnimationFrame === 'function') _msfFoldSafetyRaf = requestAnimationFrame(_msfFoldWatchTick);
  }
  function syncMsfFoldingClass() {
    if (!document.body) return;
    pruneDisconnectedMotion();
    var hasFold = false;
    activeSprings.forEach(function (_anim, k) { if (k !== 'page') hasFold = true; });
    document.body.classList.toggle('msf-folding', hasFold);
    if (_msfFoldSafetyRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(_msfFoldSafetyRaf);
      _msfFoldSafetyRaf = 0;
    }
    if (hasFold && typeof requestAnimationFrame === 'function') {
      _msfFoldSafetySince = Date.now();
      _msfFoldSafetyRaf = requestAnimationFrame(_msfFoldWatchTick);
    }
  }
  function playSpring(owner, target, frames, ms) {
    if (!owner) return;
    var old = activeSprings.get(owner);
    if (old) {
      activeSprings.delete(owner);
      old.cancel();
    }
    if (!target || !target.animate || !canAnimate(false) || document.hidden) {
      syncMsfFoldingClass();
      return;
    }
    var soft = !canAnimate(true);
    if (soft) frames = [frames[0], frames[frames.length - 1]];
    var anim = target.animate(frames, {
      duration: soft ? 140 : ms,
      easing: soft ? 'cubic-bezier(.22,1,.36,1)' : 'linear'
    });
    activeSprings.set(owner, anim);
    if (owner !== 'page') syncMsfFoldingClass();
    anim.onfinish = anim.oncancel = function () {
      if (activeSprings.get(owner) === anim) {
        activeSprings.delete(owner);
        if (owner !== 'page') syncMsfFoldingClass();
      }
    };
  }
  function springFrames(start, peak, end, opacity) {
    return [
      {transform: start, opacity: opacity, easing: 'cubic-bezier(.22,1,.36,1)'},
      {transform: peak, opacity: 1, offset: .6, easing: 'ease-in-out'},
      {transform: end, opacity: 1}
    ];
  }
  function playFold(card, drawer, open) {
    // Never stretch a long list by a percentage of its entire height.
    var inner = drawer && drawer.firstElementChild;
    var rows = inner && inner.childElementCount === 1 ? inner.firstElementChild : inner;
    var longList = open && rows && rows.childElementCount > 5;
    var frames = open
      ? (longList ? jellyFrames('translateY(-12px)', 'translateY(3px)', 'translateY(-.8px)')
        : jellyFrames('translateY(-8px) scaleY(.957)', 'translateY(1px) scaleY(1.021)', 'translateY(-.4px) scaleY(.995)'))
      : jellyFrames('scaleY(1.036)', 'scaleY(.982)', 'scaleY(1.005)');
    frames[0].opacity = open ? .72 : .94;
    frames[1].opacity = frames[2].opacity = frames[3].opacity = 1;
    playSpring(card, open ? drawer : card, frames, open ? 300 : 240);
  }
  var MirrorSpringFold = {
    play: playFold,
    pageActive: function () { return activeSprings.has('page'); },
    cancelAll: function () {
      accents.forEach(function (_a, el) { stopAccent(el); });
      activeSprings.forEach(function (anim) { anim.cancel(); });
      activeSprings.clear();
      syncMsfFoldingClass();
    },
    cancelPage: function () {
      var page = activeSprings.get('page');
      if (page) page.cancel();
      activeSprings.delete('page');
    },
    enterPage: function (page, direction) {
      // 横滑轨道只由手势写入。切页只做纯 GPU translate3d 位移，不设 opacity<1 避免全屏离屏 FBO。
      var frames = direction
        ? springFrames('translate3d(' + direction * 18 + 'px,0,0)', 'translate3d(' + (-direction * 2) + 'px,0,0)', 'none', 1)
        : [{transform: 'translate3d(0,0,0)'}, {transform: 'translate3d(0,0,0)'}];
      playSpring('page', page, frames, direction ? 240 : 120);
    },
    toggleCard: function (card, open, opts) {
      if (!card) return;
      opts = opts || {};
      card.classList.remove('jz-rise', 'jz-drise');
      var name = opts.openClass || 'open';
      var changed = card.classList.contains(name) !== !!open;
      card.classList.toggle(name, !!open);
      var head = opts.headSel && card.querySelector(opts.headSel);
      if (head) head.setAttribute('aria-expanded', String(!!open));
      if (changed && opts.drawerSel) playFold(card, card.querySelector(opts.drawerSel), open);
      if (typeof opts.onDone === 'function') opts.onDone(!!open);
    },
    setAccOpen: function (wrap, open) {
      if (!wrap || wrap.classList.contains('open') === !!open) return;
      wrap.classList.toggle('open', !!open);
      playFold(wrap, wrap, open);
    }
  };
  if (typeof reduceMotion !== 'undefined' && reduceMotion.addEventListener) {
    reduceMotion.addEventListener('change', MirrorSpringFold.cancelAll);
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) MirrorSpringFold.cancelAll();
  });
  global.MirrorJelly = { cancel:stopAccent, button:reboundButton, dock:settleDock };
  // 让浏览器原生处理 details，保留用户选择，避免消息流更新重置折叠状态。
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    var summary = t && t.closest && t.closest('details > summary');
    if (!summary || ev.defaultPrevented || (t !== summary && t.closest('button,a,input,label'))) return;
    summary.parentElement.setAttribute('data-user-toggle', '1');
    if (typeof doHaptic === 'function') doHaptic('tick');
  }, true);

  global.MirrorSpringFold = MirrorSpringFold;

  global.YouthMotion = {
    heroAuraHtml: heroAuraHtml,
    pulseSegLiquid: pulseSegLiquid,
    pulseTabLiquid: pulseTabLiquid,
    updatePtrBubble: updatePtrBubble,
    popPtrBubble: popPtrBubble,
    onNumberRoll: onNumberRoll,
    triggerCheckinStamp: triggerCheckinStamp,
    burstConfetti: burstConfetti,
    mascotSvg: mascotSvg,
    triggerPkVsFlash: triggerPkVsFlash,
    pkRaceBarHtml: pkRaceBarHtml,
    startDominoWave: startDominoWave,
    pulseStationReturn: pulseStationReturn
  };
})(window);
