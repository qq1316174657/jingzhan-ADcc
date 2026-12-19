/* ================= v4.1.10 · YouthMotion 青春灵动动效引擎（120Hz 零掉帧重构版） ================= */
(function (global) {
  var _gyroBound = false;
  var _gyroRaf = null;
  var _gyroBeta = 0;
  var _gyroGamma = 0;
  var _gyroLastX = 0;
  var _gyroLastY = 0;
  var _gyroLastTs = 0;
  var _flipRects = null;
  var _confettiCanvas = null;
  var _confettiRaf = null;
  var _mascotBound = false;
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

  /* 4. Slot Odometer + rAF-Batched Floating Balance Delta (Zero synchronous layout reflow!) */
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
      var m = measured[j];
      var diff = m.item.diff;
      var parts = m.item.parts;
      var absV = Math.abs(diff);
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

  /* 5. Check-in Stamp Drop & Ultra-Lightweight 2D Canvas Micro Confetti */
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
    var n = Math.max(14, Math.min(30, Number(count) || 24));
    try {
      if (_confettiRaf) { cancelAnimationFrame(_confettiRaf); _confettiRaf = null; }
      if (_confettiCanvas && _confettiCanvas.parentNode) _confettiCanvas.parentNode.removeChild(_confettiCanvas);
      var cv = document.createElement('canvas');
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      var w = window.innerWidth || 390;
      var h = window.innerHeight || 800;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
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
        var spd = 5.5 + Math.random() * 6.0;
        parts.push({
          x: w * (0.35 + Math.random() * 0.30),
          y: h * 0.78,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd - 2.4,
          sz: 4 + Math.random() * 4.2,
          rot: Math.random() * 6.28,
          vrot: (Math.random() - 0.5) * 0.24,
          col: palette[i % palette.length],
          round: i % 3 === 0
        });
      }
      var t0 = performance.now();
      var dur = 780;
      function step(now) {
        var p = Math.min(1, (now - t0) / dur);
        ctx.clearRect(0, 0, w, h);
        ctx.globalAlpha = p < 0.7 ? 1 : Math.max(0, (1 - p) / 0.3);
        for (var k = 0; k < parts.length; k++) {
          var pt = parts[k];
          pt.x += pt.vx;
          pt.y += pt.vy;
          pt.vy += 0.28;
          pt.vx *= 0.985;
          pt.rot += pt.vrot;
          ctx.save();
          ctx.translate(pt.x, pt.y);
          ctx.rotate(pt.rot);
          ctx.fillStyle = pt.col;
          if (pt.round) {
            ctx.beginPath();
            ctx.arc(0, 0, pt.sz * 0.5, 0, 6.283);
            ctx.fill();
          } else {
            ctx.fillRect(-pt.sz * 0.5, -pt.sz * 0.3, pt.sz, pt.sz * 0.6);
          }
          ctx.restore();
        }
        if (p < 1 && _confettiCanvas === cv) {
          _confettiRaf = requestAnimationFrame(step);
        } else {
          _confettiRaf = null;
          if (cv.parentNode) cv.parentNode.removeChild(cv);
          if (_confettiCanvas === cv) _confettiCanvas = null;
        }
      }
      _confettiRaf = requestAnimationFrame(step);
    } catch (eConf) {}
  }

  /* 6. FLIP Card Shuffle (Read/Write strictly separated, 0 forced reflow) */
  function captureStationRects() {
    _flipRects = null;
    if (!canAnimate(false)) return;
    var rows = document.querySelectorAll('#stationListBox .mini[data-stid]');
    if (!rows || rows.length < 2 || rows.length > 26) return;
    var map = {};
    for (var i = 0; i < rows.length; i++) {
      var id = rows[i].getAttribute('data-stid');
      if (id) map[id] = rows[i].getBoundingClientRect().top;
    }
    _flipRects = map;
  }

  function playStationFlip() {
    var oldMap = _flipRects;
    _flipRects = null;
    if (!oldMap || !canAnimate(false)) return;
    var rows = document.querySelectorAll('#stationListBox .mini[data-stid]');
    if (!rows || !rows.length) return;
    var deltas = [];
    for (var i = 0; i < rows.length; i++) {
      var el = rows[i];
      var id = el.getAttribute('data-stid');
      if (!id || oldMap[id] == null) continue;
      var dy = oldMap[id] - el.getBoundingClientRect().top;
      if (Math.abs(dy) > 1.5 && Math.abs(dy) < 600) deltas.push({ el: el, dy: dy });
    }
    if (!deltas.length) return;
    for (var w = 0; w < deltas.length; w++) {
      deltas[w].el.classList.remove('ym-flip-run');
      deltas[w].el.style.transform = 'translate3d(0,' + deltas[w].dy.toFixed(1) + 'px,0)';
    }
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        for (var j = 0; j < deltas.length; j++) {
          var mEl = deltas[j].el;
          if (!mEl.isConnected) continue;
          mEl.classList.add('ym-flip-run');
          mEl.style.transform = '';
        }
        setTimeout(function () {
          for (var k = 0; k < deltas.length; k++) {
            if (deltas[k].el) deltas[k].el.classList.remove('ym-flip-run');
          }
        }, 360);
      });
    });
  }

  /* 7. Living Mascot Geometric Eyes (Direct transform on <g>, zero CSS var recalc) */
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
    } catch (ePk) {}
  }

  function pkRaceBarHtml(side, key) {
    if (!side) return '';
    var tps = Number(side.tokPerSec) || 0;
    var ratio = side.streaming
      ? Math.max(0.14, Math.min(1, tps > 0 ? (tps / 85) : 0.28))
      : ((side.content || '').trim() ? 1 : 0.08);
    return '<div class="ym-pk-race-track"><div class="ym-pk-race-fill' + (key === 'right' ? ' side-b' : '') + '" style="transform:scaleX(' + ratio.toFixed(3) + ')"></div></div>';
  }

  /* 9. Concurrent Refresh Domino Wave & Per-Station Return Ripple */
  function startDominoWave() {
    if (!canAnimate(false)) return;
    var rows = document.querySelectorAll('#stationListBox .mini');
    for (var i = 0; i < rows.length && i < 10; i++) {
      var el = rows[i];
      el.classList.remove('ym-domino');
      el.style.setProperty('--ym-dly', (i * 28) + 'ms');
      (function (node) {
        requestAnimationFrame(function () {
          if (node && node.isConnected) node.classList.add('ym-domino');
        });
        setTimeout(function () {
          if (node) node.classList.remove('ym-domino');
        }, 920);
      })(el);
    }
  }

  function pulseStationReturn(stId) {
    if (!stId || !canAnimate(false)) return;
    var row = document.querySelector('#stationListBox .mini[data-stid="' + stId + '"]');
    if (!row) return;
    row.classList.remove('ym-ret-pop');
    requestAnimationFrame(function () {
      if (row && row.isConnected) row.classList.add('ym-ret-pop');
    });
    setTimeout(function () {
      if (row) row.classList.remove('ym-ret-pop');
    }, 440);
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

  global.YouthMotion = {
    heroAuraHtml: heroAuraHtml,
    pulseSegLiquid: pulseSegLiquid,
    pulseTabLiquid: pulseTabLiquid,
    updatePtrBubble: updatePtrBubble,
    popPtrBubble: popPtrBubble,
    onNumberRoll: onNumberRoll,
    triggerCheckinStamp: triggerCheckinStamp,
    burstConfetti: burstConfetti,
    captureStationRects: captureStationRects,
    playStationFlip: playStationFlip,
    mascotSvg: mascotSvg,
    triggerPkVsFlash: triggerPkVsFlash,
    pkRaceBarHtml: pkRaceBarHtml,
    startDominoWave: startDominoWave,
    pulseStationReturn: pulseStationReturn
  };
})(typeof window !== 'undefined' ? window : this);
