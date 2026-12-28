  /* ---------- 昼夜独立双色系：支持 跟随系统 / 日间 / 夜间 ---------- */
  var nativeDark = null;
  var THEME_LS = 'relayTheme';
  var themeMode = 'auto';
  try {
    var _ntm = (window.MuseBridge && typeof MuseBridge.getThemeMode === 'function') ? MuseBridge.getThemeMode() : '';
    var _tm = (_ntm === 'light' || _ntm === 'dark' || _ntm === 'auto') ? _ntm : localStorage.getItem(THEME_LS);
    if (_tm === 'light' || _tm === 'dark') themeMode = _tm;
    try { localStorage.setItem(THEME_LS, themeMode); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('08:9', e2); }
  } catch (e) { typeof diagSwallow === 'function' && diagSwallow('08:10', e); }
  if (window.MuseBridge && typeof MuseBridge.setThemeMode === 'function') {
    try { MuseBridge.setThemeMode(themeMode); } catch (eTmSync) { typeof diagSwallow === 'function' && diagSwallow('08:12', eTmSync); }
  }
  var schemeMQ = window.matchMedia('(prefers-color-scheme: dark)');
  function applyDark(on) {
    var isD = !!on;
    document.documentElement.classList.toggle('dark', isD);
    document.documentElement.style.colorScheme = isD ? 'dark' : 'light';
    if (window.MuseBridge && typeof MuseBridge.setChromeDark === 'function') {
      try { MuseBridge.setChromeDark(isD); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('08:20', e); }
    }
    if (typeof activeTab !== 'undefined' && activeTab === 'tools' && typeof syncToolsLeftCardInPlace === 'function') {
      syncToolsLeftCardInPlace(false);
    } else if (typeof _toolsDirty !== 'undefined') {
      _toolsDirty = true;
    }
  }
  function resolveTheme() {
    if (themeMode === 'dark') return true;
    if (themeMode === 'light') return false;
    return nativeDark !== null ? nativeDark : schemeMQ.matches;
  }
  function setThemeMode(m) {
    var prevTheme = themeMode;
    themeMode = (m === 'light' || m === 'dark') ? m : 'auto';
    if (window.MuseBridge && typeof MuseBridge.setThemeMode === 'function') {
      try {
        if (MuseBridge.setThemeMode(themeMode) === false) throw new Error('bridge_rejected');
      } catch (eTm) {
        themeMode = prevTheme;
        if (typeof tipMsg === 'function') tipMsg('主题同步失败，已保持原设置', 2800, 'warn');
        return;
      }
    }
    try { localStorage.setItem(THEME_LS, themeMode); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('08:45', e); }
    applyDark(resolveTheme());
    var row = document.getElementById('themeRow');
    if (row) {
      var st = row.querySelector('.ar-state');
      if (st) st.textContent = themeMode === 'light' ? '日间 · 瓷白浅色'
        : (themeMode === 'dark' ? '夜间 · 深邃暗色' : '跟随系统');
      var seg = document.getElementById('themeSeg');
      Array.prototype.forEach.call(row.querySelectorAll('.theme-btn'), function (b) {
        b.classList.toggle('on', b.getAttribute('data-val') === themeMode);
      });
      syncPillThumb(seg, true);
    }
  }

  var FX_LS = 'relayFxMode';
  var fxMode = 'jelly';
  try {
    var _fx = localStorage.getItem(FX_LS);
    if (_fx === 'soft' || _fx === 'simple') fxMode = _fx;
  } catch (e) { typeof diagSwallow === 'function' && diagSwallow('08:65', e); }
  function applyFxMode() {
    var de = document.documentElement;
    if (window.MirrorUpdates) MirrorUpdates.finish();
    if (window.MirrorSpringFold) MirrorSpringFold.cancelAll();
    de.classList.toggle('fx-soft', fxMode === 'soft');
    de.classList.toggle('fx-simple', fxMode === 'simple');
    var lensOk = false;
    try {
      lensOk = !!(window.CSS && typeof CSS.supports === 'function' &&
        CSS.supports('backdrop-filter', 'url(#liquidGlassLens) saturate(140%)'));
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('08:74', e); }
    de.classList.toggle('lens-ok', lensOk);

  }
  function setFxMode(m) {
    fxMode = (m === 'soft' || m === 'simple') ? m : 'jelly';
    try { localStorage.setItem(FX_LS, fxMode); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('08:79', e); }
    applyFxMode();
    var row = document.getElementById('fxRow');
    if (row) {
      var st = row.querySelector('.ar-state');
      if (st) st.textContent = fxMode === 'simple' ? '已关闭 · 极速省电'
        : (fxMode === 'soft' ? '轻快 · 短过渡' : '0.5× 弹簧 · 轻回弹');
      var seg = document.getElementById('fxSeg');
      Array.prototype.forEach.call(row.querySelectorAll('.theme-btn'), function (b) {
        b.classList.toggle('on', b.getAttribute('data-val') === fxMode);
      });
      syncPillThumb(seg, true);
    }
    if (typeof syncToolsLeftCardInPlace === 'function') {
      if (activeTab === 'tools') syncToolsLeftCardInPlace(false);
      else _toolsDirty = true;
    }
    tipMsg(fxMode === 'jelly' ? '已切换 · 0.5× 弹簧'
      : fxMode === 'soft' ? '已切换 · 极速干脆（零过冲快停）'
      : '已关闭动效与液态玻璃');
  }
  applyFxMode();

  /* ================= v4.0.27：页面 DPI（全量 rem 显示缩放）+ 独立字号控制 + 多屏自适应 ================= */
  var DISP_SCALE_LS = 'relayDisplayScale';
  var displayScaleCfg = { dpiMode: 'auto', dpiPct: 100, fontMode: 'custom', fontPct: 100 };
  (function loadDisplayScale() {
    try {
      var raw = localStorage.getItem(DISP_SCALE_LS);
      if (raw) {
        var o = JSON.parse(raw);
        if (o && typeof o === 'object') {
          if (o.dpiMode === 'custom' || o.dpiMode === 'auto') displayScaleCfg.dpiMode = o.dpiMode;
          if (isFinite(Number(o.dpiPct))) displayScaleCfg.dpiPct = Math.max(80, Math.min(120, Math.round(Number(o.dpiPct))));
          if (o.fontMode === 'system' || o.fontMode === 'custom') displayScaleCfg.fontMode = o.fontMode;
          if (isFinite(Number(o.fontPct))) displayScaleCfg.fontPct = Math.max(85, Math.min(125, Math.round(Number(o.fontPct))));
        }
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('08:117', e); }
  })();
  function saveDisplayScale() {
    try { localStorage.setItem(DISP_SCALE_LS, JSON.stringify(displayScaleCfg)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('08:120', e); }
  }
  function computeAutoDpiPct(vw) {
    var w = vw || window.innerWidth || document.documentElement.clientWidth || 390;
    if (w < 350) return Math.max(84, Math.min(92, Math.round((w / 385) * 100)));
    if (w < 375) return 94;
    if (w < 420) return 100;
    if (w < 480) return 104;
    return 106;
  }
  function readSystemFontPct() {
    var sfs = 1;
    if (window.MuseBridge && typeof MuseBridge.getSystemFontScale === 'function') {
      try { sfs = Number(MuseBridge.getSystemFontScale()); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('08:133', e); }
    }
    if (!isFinite(sfs) || sfs <= 0) sfs = 1;
    return Math.max(85, Math.min(125, Math.round(sfs * 100)));
  }
  function effectiveDisplayMetrics() {
    var vw = window.innerWidth || document.documentElement.clientWidth || 390;
    var effDpi = displayScaleCfg.dpiMode === 'auto' ? computeAutoDpiPct(vw) : Math.max(80, Math.min(120, displayScaleCfg.dpiPct));
    var effFont = displayScaleCfg.fontMode === 'system' ? readSystemFontPct() : Math.max(85, Math.min(125, displayScaleCfg.fontPct));
    var effDp = Math.round(vw / (effDpi / 100));
    return { vw: vw, effDpi: effDpi, effFont: effFont, effDp: effDp };
  }
  var _scaleThumbRaf = null;
  function applyDisplayScale() {
    var m = effectiveDisplayMetrics();
    var de = document.documentElement.style;
    document.documentElement.classList.toggle('compact-controls', m.effDp < 350 || m.effDp * 100 / m.effFont < 306);
    de.setProperty('--ui-scale', (m.effDpi / 100).toFixed(3));
    de.setProperty('--font-scale', (m.effFont / 100).toFixed(3));
    de.setProperty('--chrome-font-scale', (Math.min(m.effFont, 112) / 100).toFixed(3));
    syncDisplayScaleUi();
    if (_scaleThumbRaf) cancelAnimationFrame(_scaleThumbRaf);
    _scaleThumbRaf = requestAnimationFrame(function () {
      _scaleThumbRaf = null;
      if (typeof syncSegThumb === 'function') syncSegThumb(false);
      if (typeof syncAllToolThumbs === 'function') syncAllToolThumbs(false);
    });
  }
  function syncDisplayScaleUi() {
    var m = effectiveDisplayMetrics();
    var dSt = document.getElementById('dpiRowState');
    if (dSt) {
      dSt.textContent = (displayScaleCfg.dpiMode === 'auto' ? '自动 ' : '手动 ') + m.effDpi + '% · ' + m.effDp + 'dp';
    }
    var fSt = document.getElementById('fontRowState');
    if (fSt) {
      var fTag = displayScaleCfg.fontMode === 'system' ? '跟随系统'
        : (m.effFont <= 92 ? '偏小' : (m.effFont <= 102 ? '标准' : (m.effFont <= 112 ? '偏大' : '大号')));
      fSt.textContent = fTag + ' · ' + m.effFont + '%';
    }
    var pm = document.getElementById('dispPreviewMeta');
    if (pm) pm.textContent = Math.round(m.vw) + 'dp · DPI ' + m.effDpi + '% · 字号 ' + m.effFont + '%';
    var dRng = document.getElementById('dpiRange');
    if (dRng && Number(dRng.value) !== m.effDpi) dRng.value = String(m.effDpi);
    var fRng = document.getElementById('fontRange');
    if (fRng && Number(fRng.value) !== m.effFont) fRng.value = String(m.effFont);
    var dpWrap = document.getElementById('dpiPresets');
    if (dpWrap) {
      Array.prototype.forEach.call(dpWrap.querySelectorAll('.disp-preset-btn'), function (b) {
        var v = b.getAttribute('data-dpi');
        var on = (v === 'auto') ? (displayScaleCfg.dpiMode === 'auto')
          : (displayScaleCfg.dpiMode === 'custom' && Number(v) === displayScaleCfg.dpiPct);
        b.classList.toggle('on', on);
      });
    }
    var fpWrap = document.getElementById('fontPresets');
    if (fpWrap) {
      Array.prototype.forEach.call(fpWrap.querySelectorAll('.disp-preset-btn'), function (b) {
        var v = b.getAttribute('data-font');
        var on = (v === 'system') ? (displayScaleCfg.fontMode === 'system')
          : (displayScaleCfg.fontMode === 'custom' && Number(v) === displayScaleCfg.fontPct);
        b.classList.toggle('on', on);
      });
    }
  }
  var _dispSaveT = null;
  var _dispSliderRaf = null;
  function saveDisplayScaleDebounced() {
    clearTimeout(_dispSaveT);
    _dispSaveT = setTimeout(function () { _dispSaveT = null; saveDisplayScale(); }, 200);
  }
  function scheduleDisplaySliderApply() {
    if (_dispSliderRaf) return;
    _dispSliderRaf = requestAnimationFrame(function () {
      _dispSliderRaf = null;
      applyDisplayScale();
    });
  }
  function setDpiPreset(v) {
    doHaptic('tap');
    if (v === 'auto') {
      displayScaleCfg.dpiMode = 'auto';
    } else {
      displayScaleCfg.dpiMode = 'custom';
      displayScaleCfg.dpiPct = Math.max(80, Math.min(120, Math.round(Number(v) || 100)));
    }
    clearTimeout(_dispSaveT);
    saveDisplayScale();
    applyDisplayScale();
  }
  function setDpiSlider(v) {
    displayScaleCfg.dpiMode = 'custom';
    displayScaleCfg.dpiPct = Math.max(80, Math.min(120, Math.round(Number(v) || 100)));
    saveDisplayScaleDebounced();
    scheduleDisplaySliderApply();
  }
  function setFontPreset(v) {
    doHaptic('tap');
    if (v === 'system') {
      displayScaleCfg.fontMode = 'system';
    } else {
      displayScaleCfg.fontMode = 'custom';
      displayScaleCfg.fontPct = Math.max(85, Math.min(125, Math.round(Number(v) || 100)));
    }
    clearTimeout(_dispSaveT);
    saveDisplayScale();
    applyDisplayScale();
  }
  function setFontSlider(v) {
    displayScaleCfg.fontMode = 'custom';
    displayScaleCfg.fontPct = Math.max(85, Math.min(125, Math.round(Number(v) || 100)));
    saveDisplayScaleDebounced();
    scheduleDisplaySliderApply();
  }
  function resetDisplayScale() {
    doHaptic('tap');
    displayScaleCfg = { dpiMode: 'auto', dpiPct: 100, fontMode: 'custom', fontPct: 100 };
    saveDisplayScale();
    applyDisplayScale();
    tipMsg('已恢复默认显示比例与字号');
  }
  applyDisplayScale();
  var _dispResizeT = null;
  window.addEventListener('resize', function () {
    clearTimeout(_dispResizeT);
    _dispResizeT = setTimeout(applyDisplayScale, 120);
  });
  window.__nativeDark = function (on) { nativeDark = !!on; applyDark(resolveTheme()); };
  function followScheme() { applyDark(resolveTheme()); }
  if (schemeMQ.addEventListener) schemeMQ.addEventListener('change', followScheme);
  else if (schemeMQ.addListener) schemeMQ.addListener(followScheme);

  /* ---------- 数字：终态格式化 ---------- */
  function numParts(el) {
    return {
      target: parseFloat(el.getAttribute('data-count')),
      dec: parseInt(el.getAttribute('data-dec') || '0', 10),
      prefix: el.getAttribute('data-prefix') || '',
      suffix: el.getAttribute('data-suffix') || ''
    };
  }
  function setFinal(pg) {
    if (!pg) return;
    if (window.MirrorUpdates) return MirrorUpdates.syncNumbers(pg);
    Array.prototype.forEach.call(pg.querySelectorAll('[data-count]'), function (el) {
      var p = numParts(el);
      if (!isNaN(p.target)) {
        var txt = fmtNum(p.target, p.dec, p.prefix, p.suffix);
        if (el.textContent !== txt) el.innerHTML = fmtNumHtml(p.target, p.dec, p.prefix, p.suffix);
      }
    });
  }

/* 详情页点击即切换，边缘滑动仍由手势处理器按位移控制。 */
  var _detSlideEndT = null;
  function markDetailSliding(ms) {
    clearTimeout(_detSlideEndT);
    document.body.classList.add('detail-sliding');
    _detSlideEndT = setTimeout(function () {
      _detSlideEndT = null;
      document.body.classList.remove('detail-sliding');
    }, ms || 320);
  }
  function goPage(i) {
  if (drag) return;
  if (i < 0 || i > stations.length || i === current) return;
  var finishSwitch = switchTiming.begin(i ? 'detail' : 'stations');
  pressRelease();
  hideSwipeHint();
  if (!refreshing) resetPtrIndicator();

  var host = document.getElementById('detailHost');
  var track = document.getElementById('tabTrack');
  var scrim = document.getElementById('pageScrim');
  current = i;
  document.body.classList.toggle('detail-open', i > 0);
  if (!reduceMotion.matches && fxMode !== 'simple') markDetailSliding(320);
  else document.body.classList.remove('detail-sliding');
  if (host) {
    host.classList.remove('dragging');
    host.style.transition = host.style.transform = host.style.visibility = '';
    if (i > 0) renderDetailHost(i, false);
    host.classList.toggle('active', i > 0);
    host.classList.toggle('settled', i > 0);
    jzSetHostInert(host, !i, i ? null : document.getElementById('navStations'));
  }
  if (track) {
    track.classList.remove('dragging', 'receded');
    track.style.transition = track.style.transform = '';
  }
  if (scrim) {
    scrim.classList.remove('dragging');
    scrim.classList.toggle('active', i > 0);
    scrim.style.opacity = '';
  }
  if (window.MirrorSpringFold) MirrorSpringFold.enterPage(i ? host : document.getElementById('pagesRoot'), i ? 1 : -1);
  if (!i && _ovDirty) afterTabFrame('stations', flushDeferredUiSyncs);
  finishSwitch();
}
function goHome() { if (current !== 0) goPage(0); }

  var drag = null;
  var suppressClick = false;
  document.addEventListener('keydown', function (e) {
    if (e.defaultPrevented || e.repeat || (e.key !== 'Enter' && e.key !== ' ') || !e.target.matches || !e.target.matches('.ov-cat-head')) return;
    e.preventDefault();
    e.target.click();
  });
  window.__dragState = function () {
    return drag ? { dx: drag.dx, target: drag.target != null ? drag.target : null, edge: !!drag.edge } : null;
  };
  document.addEventListener('click', function (e) {
    if (!suppressClick) return;
    /* 滑动后紧接着点页签是真意图(真机: 滑完点公告被抑制窗吃掉像点不进去);
       抑制只挡滑动误触的行/卡片, 页签/底栏点击放行且不消费抑制窗。 */
    if (e.target && e.target.closest && e.target.closest('.seg-btn, .tab-item, .dock-btn, .gw-tab-btn, .exp-tab')) return;
    e.preventDefault(); e.stopPropagation(); suppressClick = false;
  }, true);

  // Android 的 :active 可能在抬手后才生效，按压反馈跟随指针，操作仍由 click 确认。
  var PRESS_SEL = 'button, summary, a[href], [role="button"], [role="tab"], [role="switch"], input[type="button"], input[type="submit"], ' +
    '.tool-chev-btn, .meta-chev-btn, .prog-stop-btn, .btn, .mini:not(.mini-multi), .mini-head, .m-exp-btn, .ma-sub-row, .ma-add-btn, .dock-btn, .tb-pill, .sort-pill, .acct-pill, .tool-row, .chip, .ck-act, ' +
    '.mo-close, .model-row, .link-row, .alert-banner, .action-item, .nav-btn, .mini-act, .kkey-del, .kkey-copy, .key-copy-btn, .ledger-box, .ledger-acct-row, ' +
    '.ov-fold-row, .auto-mini-btn, .ckstat-trigger, .doc-meta-cell.clickable, .theme-btn, .tab-item, .seg-btn, .auto-mode-btn, .acct-item, ' +
    '.mini-del-ico, #restoreBtn, .ov-lh-cell, .ov-lh-pulse, .mg-edit-btn, .mg-chip-btn, .mg-act-cancel, .mg-act-save, ' +
    '.disp-preset-btn, .disp-reset-btn, .tool-tile, .tool-pair-card, .tool-ver-row, .gw-card-foot, .gw-card-off-desc, .gw-mini-btn, .gw-seg-btn, .gw-tab-btn, .gw-act-btn, .gw-mdl-row, .ov-mode-btn, .ov-mode-chip, .ov-grp-preset, .ov-lh-pts, .ov-search-clr';
  var pressEl = null, pressX = 0, pressY = 0;
  var tabSwiping = false;
  var ptrActiveFlag = false;
  function clearPressEl(el) {
    if (!el) return;
    clearTimeout(el._prRelT);
    el._prRelT = null;
    el.classList.remove('pressing');
    if (el.classList && el.classList.contains('tab-item')) {
      var bar = document.getElementById('liquidTabbar');
      if (bar) {
        bar.classList.remove('bar-pressing');
      }
    }
  }
  function pressRelease() {
    if (pressEl) clearPressEl(pressEl);
    pressEl = null;
  }
  document.addEventListener('pointerdown', function (e) {
    if (!e.isPrimary || e.button !== 0) return;
    // 滑动生成的合成 click 仍被拦截，下一次真实按下不沿用上次的抑制窗口。
    suppressClick = false;
    if (dragSortActive) return;
    var target = e.target && e.target.closest && e.target.closest('button,summary,[role="button"],[onclick],input,label');
    if (target && !target.disabled) {
      if (target.matches('.ov-cat-head,.m-exp-btn,#ovGrpAllBtn')) protectFoldInput(450);
    }
    if (reduceMotion.matches || fxMode === 'simple') return;
    pressX = e.clientX; pressY = e.clientY;
    var t = e.target && e.target.closest ? e.target.closest(PRESS_SEL) : null;
    if (t && !t.disabled && t.getAttribute('aria-disabled') !== 'true') {
      pressRelease(true);
      clearTimeout(t._prRelT);
      t._prRelT = null;
      pressEl = t;
      t.classList.remove('tab-bounce');
      t.classList.add('pressing');
      if (t.matches('.btn, .dock-btn, .tb-pill, .acct-pill, .seg-btn, .theme-btn, .auto-mode-btn, .tab-item, .key-copy-btn, .disp-preset-btn, .mg-edit-btn, .mg-chip-btn, .mg-act-save, .sort-pill, .ov-lh-pulse')) {
        doHaptic('tick');
      }
      if (t.classList.contains('tab-item') && fxMode !== 'simple') {
        var bar = document.getElementById('liquidTabbar');
        if (bar) { bar.classList.remove('bar-jelly'); bar.classList.add('bar-pressing'); }
      }
    }
  }, { capture: true, passive: true });
  document.addEventListener('pointermove', function (e) {
    if (!pressEl) return;
    if (Math.abs(e.clientX - pressX) > 8 || Math.abs(e.clientY - pressY) > 8) pressRelease(true);
  }, { capture: true, passive: true });
  document.addEventListener('pointerup', function () { pressRelease(); }, { capture: true, passive: true });
  document.addEventListener('pointercancel', function () { pressRelease(true); }, { capture: true, passive: true });

  /* v4.0.13 列表纵向滚动期临时挂 body.scrolling，自动卸载底栏重型 SVG 折射滤镜保满帧 */
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (!t || fxMode === 'simple' || reduceMotion.matches) return;
    if (t.type === 'checkbox' || t.type === 'radio') {
      t.classList.remove('chk-pop');
      requestAnimationFrame(function () {
        t.classList.add('chk-pop');
        setTimeout(function () { t.classList.remove('chk-pop'); }, 260);
      });
    }
  }, true);

  (function bindScrollMotionGate() {
    var scrollEndT = null, _lastScrollAt = 0;
    document.addEventListener('scroll', function () {
      _lastScrollAt = Date.now();
      if (!document.body.classList.contains('scrolling')) {
        document.body.classList.add('scrolling');
      }
      if (scrollEndT) return;
      scrollEndT = setTimeout(function checkScrollEnd() {
        var remain = 120 - (Date.now() - _lastScrollAt);
        if (remain > 0) { scrollEndT = setTimeout(checkScrollEnd, remain); return; }
        scrollEndT = null;
        document.body.classList.remove('scrolling');
        if (typeof flushDeferredUiSyncs === 'function') flushDeferredUiSyncs();
      }, 120);
    }, { capture: true, passive: true });
  })();

  /* ---------- 手势 1（v4.1.5 满帧加固）：详情页左缘右滑返回 + 正文左右滑切换其他详情页 ---------- */
  var _swipeHintT = null;
  var _detailDragRaf = null;
  function hideSwipeHint() {
    clearTimeout(_swipeHintT); _swipeHintT = null;
    var h = document.getElementById('detailSwipeHint');
    if (h) { h.classList.remove('show', 'ready', 'left', 'right'); }
  }
  function flushDetailDragFrame() {
    _detailDragRaf = null;
    if (!drag) return;
    if (drag.mode === 'edge' || drag.mode === 'edge-manage') {
      var dxE = drag.dx;
      if (drag.host) drag.host.style.transform = 'translate3d(' + dxE.toFixed(1) + 'px, 0, 0)';
      var prog = Math.min(1, dxE / (window.innerWidth || 390));
      /* 保持总览轨道静止，避免 300% 宽容器重合成与右缘露边 */
      if (drag.scrim) {
        drag.scrim.style.opacity = String(Math.max(0, 1 - prog).toFixed(3));
      }
      return;
    }
    if (drag.mode === 'switch' && drag.locked) {
      var dx = drag.dx;
      var nextIdx = dx < 0 ? (current + 1) : (current - 1);
      var hasNeighbor = (nextIdx >= 1 && nextIdx <= stations.length);
      var effDx = hasNeighbor ? (dx * 0.55) : (dx * 0.18);
      drag.target = hasNeighbor ? nextIdx : null;
      if (drag.wrap) {
        drag.wrap.style.transform = 'translate3d(' + effDx.toFixed(1) + 'px, 0, 0)';
        drag.wrap.style.opacity = String(Math.max(0.76, 1 - Math.abs(effDx) / 520).toFixed(3));
      }
      var hint = drag.hint;
      if (hint) {
        var side = dx > 0 ? 'left' : 'right';
        var txt = hasNeighbor
          ? (dx > 0 ? ('‹ ' + stations[nextIdx - 1].name) : (stations[nextIdx - 1].name + ' ›'))
          : (dx > 0 ? '已是第一家' : '已是最后一家');
        var ready = hasNeighbor && Math.abs(dx) > 58;
        if (drag.lastHintText !== txt) { hint.textContent = txt; drag.lastHintText = txt; }
        if (drag.lastHintSide !== side) {
          hint.classList.toggle('left', side === 'left');
          hint.classList.toggle('right', side === 'right');
          drag.lastHintSide = side;
        }
        if (!drag.hintShown) { hint.classList.add('show'); drag.hintShown = true; }
        if (drag.lastHintReady !== ready) { hint.classList.toggle('ready', ready); drag.lastHintReady = ready; }
      }
    }
  }
  document.addEventListener('touchstart', function (e) {
    if (renameOpen || dragSortActive || e.touches.length !== 1) return;
    var t = e.touches[0];
    var track = document.getElementById('tabTrack');
    var scrim = document.getElementById('pageScrim');
    if (current === 0 || manageMode || layerStack.length) return;
    var host = document.getElementById('detailHost');
    var wrap = document.getElementById('detailWrap');
    if (!host) return;
    if (t.clientX <= 30) {
      drag = { mode: 'edge', edge: true, target: 0, dx: 0, sx: t.clientX, sy: t.clientY, st: Date.now(), host: host, track: track, scrim: scrim };
      document.body.classList.add('detail-sliding');
      if (window.MirrorSpringFold) MirrorSpringFold.cancelPage();
      host.classList.add('dragging');
      host.classList.remove('settled');
      if (track) track.classList.add('dragging');
      if (scrim) scrim.classList.add('dragging');
    } else {
      /* 避开横向滚动条与输入框，防止误触切站 */
      if (e.target && e.target.closest && e.target.closest('.acct-strip, .det-remark-tags, input, textarea, select, [contenteditable="true"]')) return;
      /* 主体区域：左右滑切换上一站 / 下一站详情页 */
      drag = {
        mode: 'switch', edge: false, locked: false, target: null, dx: 0,
        sx: t.clientX, sy: t.clientY, st: Date.now(),
        host: host, wrap: wrap, hint: document.getElementById('detailSwipeHint'),
        hintShown: false, lastHintText: '', lastHintSide: '', lastHintReady: false
      };
    }
  }, { passive: true });

  document.addEventListener('touchmove', function (e) {
    if (!drag || e.touches.length !== 1) return;
    var t = e.touches[0];
    if (drag.mode === 'edge' || drag.mode === 'edge-manage') {
      var dxE = Math.max(0, t.clientX - drag.sx);
      if (Math.abs(t.clientY - drag.sy) > 60 && dxE < 20) { edgeDragAbort(); return; }
      drag.dx = dxE;
      if (!_detailDragRaf) _detailDragRaf = requestAnimationFrame(flushDetailDragFrame);
      return;
    }
    if (drag.mode === 'switch') {
      var dx = t.clientX - drag.sx, dy = t.clientY - drag.sy;
      if (!drag.locked) {
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx) * 1.15) { drag = null; return; }
        if (Math.abs(dx) < 8) return;
        /* passive touchmove + touch-action:pan-y: 横向锁定不依赖 cancelable */
        drag.locked = true;
        pressRelease();
        document.body.classList.add('detail-sliding');
        if (drag.wrap) {
          clearTimeout(drag.wrap._swCleanT);
          drag.wrap.classList.add('swiping');
        }
      }
      drag.dx = dx;
      var nextIdx = dx < 0 ? (current + 1) : (current - 1);
      drag.target = (nextIdx >= 1 && nextIdx <= stations.length) ? nextIdx : null;
      if (!_detailDragRaf) _detailDragRaf = requestAnimationFrame(flushDetailDragFrame);
    }
  }, { passive: true });

  function edgeDragAbort() {
    if (_detailDragRaf) { cancelAnimationFrame(_detailDragRaf); _detailDragRaf = null; }
    if (!drag) return;
    var d = drag; drag = null;
    hideSwipeHint();
    document.body.classList.remove('detail-sliding');
    if (d.mode === 'edge' || d.mode === 'edge-manage') {
      if (d.host) { d.host.classList.remove('dragging'); d.host.style.transform = ''; }
      if (d.track) { d.track.classList.remove('dragging'); d.track.style.transition = ''; d.track.style.transform = ''; }
      if (d.scrim) { d.scrim.classList.remove('dragging'); d.scrim.style.opacity = ''; }
    } else if (d.wrap) {
      d.wrap.classList.remove('swiping');
      d.wrap.style.transform = '';
      d.wrap.style.opacity = '';
    }
  }
  function edgeDragEnd() {
    if (!drag) return;
    var d = drag;
    if (d.mode === 'edge' || d.mode === 'edge-manage') {
      var dtE = Math.max(1, Date.now() - d.st);
      var velE = d.dx / dtE;
      var commit = d.dx > 84 || (d.dx > 28 && velE > 0.45);
      var isMg = d.mode === 'edge-manage';
      edgeDragAbort();
      if (d.dx > 10) { suppressClick = true; setTimeout(function () { suppressClick = false; }, 320); }
      if (commit) { if (isMg) { if (manageMode) toggleManage(); } else goHome(); }
      else if (!isMg && d.host) {
        if (current > 0) d.host.classList.add('settled');
      }
      return;
    }
    if (d.mode === 'switch') {
      var dt = Math.max(1, Date.now() - d.st);
      var vel = Math.abs(d.dx) / dt;
      var target = d.target;
      var commitSw = d.locked && target != null && (Math.abs(d.dx) > 58 || vel > 0.36);
      edgeDragAbort();
      if (d.locked) { suppressClick = true; setTimeout(function () { suppressClick = false; }, 280); }
      if (commitSw) goPage(target);
    }
  }
  document.addEventListener('touchend', edgeDragEnd, { passive: true });
  document.addEventListener('touchcancel', edgeDragAbort, { passive: true });

  /* ---------- 手势 2（v3.3.0 新增）：站点 ↔ 工具 1:1 左右滑动切换 ---------- */
  /* ---------- 手势 2（v3.9.28 满帧加固版）：缓存节点 + rAF 合帧 + 切后台防卡死复位 ---------- */
  var abortTabSwipe = function () {};
  (function bindTabSwipe() {
    var ts = null;
    var swipeRaf = null;
    abortTabSwipe = function () {
      if (tabSwiping) document.body.classList.remove('tab-sliding');
      if (swipeRaf) { cancelAnimationFrame(swipeRaf); swipeRaf = null; }
      tabSwiping = false; ts = null;
      var tr = document.getElementById('tabTrack'), bar = document.getElementById('liquidTabbar');
      if (tr) { tr.classList.remove('dragging'); tr.style.transform = ''; }
      if (bar) { bar.classList.remove('dragging', 'bar-pressing', 'bar-jelly'); var pill = bar.querySelector('.tab-liquid-pill'); if (pill) pill.style.transform = ''; }
      var _cmHost = document.getElementById('communityHost');
      if (_cmHost && _cmHost.classList.contains('open')) {
        if (tr) { tr.classList.toggle('at-chat', activeTab === 'chat'); tr.classList.toggle('at-tools', activeTab === 'tools'); }
        if (bar) { bar.classList.remove('at-chat', 'at-tools'); bar.classList.add('at-community'); }
      } else {
        applyTabTrackClasses(tr, bar, activeTab);
      }
    };
    function applySwipeFrame() {
      swipeRaf = null; if (!ts || !ts.locked) return;
      var dx = ts.dx, w = ts.w, idx = tabIndexOf(activeTab), effDx = dx;
      var _cmH = document.getElementById('communityHost');
      var _cmOpen = !!(_cmH && _cmH.classList.contains('open'));
      if (_cmOpen) {
        /* 分享是覆盖层：轨道不动，胶囊以分享格(2)为起点向助手(1)/工具(3)跟手 */
        if (ts.tr) ts.tr.style.transform = '';
        if (ts.pill) { var _tgt2 = dx < 0 ? 3 : 1; var _f2 = Math.max(0, Math.min(1, Math.abs(dx) / w)); ts.pill.style.transform = 'translate3d(' + ((2 + (_tgt2 - 2) * _f2) * 100).toFixed(2) + '%, 0, 0)'; }
        return;
      }
      if ((idx === 0 && dx > 0) || (idx === 2 && dx < 0)) effDx = dx * 0.22;
      if (ts.tr) ts.tr.style.transform = 'translate3d(' + (-idx * w + effDx).toFixed(1) + 'px, 0, 0)';
      if (ts.pill) { var _slot = idx === 2 ? 3 : idx; var _tgt = dx < 0 ? (idx === 0 ? 1 : 3) : (idx === 2 ? 1 : 0); var _f = Math.max(0, Math.min(1, Math.abs(dx) / w)); ts.pill.style.transform = 'translate3d(' + ((_slot + (_tgt - _slot) * _f) * 100).toFixed(2) + '%, 0, 0)'; }
    }
    function cleanupTabSwipeVisual(d) {
      document.body.classList.remove('tab-sliding');
      if (d.tr) { d.tr.classList.remove('dragging'); d.tr.style.transform = ''; }
      if (d.bar) {
        d.bar.classList.remove('dragging', 'bar-pressing');
        var pill = d.bar.querySelector('.tab-liquid-pill'); if (pill) pill.style.transform = '';
      }
    }
    document.addEventListener('touchstart', function (e) {
      var _cmHost = document.getElementById('communityHost');
      var _cmOpen = !!(_cmHost && _cmHost.classList.contains('open'));
      if (current !== 0 || manageMode || dragSortActive || renameOpen || e.touches.length !== 1) return;
      if (layerStack.length && (!_cmOpen || layerStack.length > 1 || layerStack[0] !== 'community')) return;
      /* 分享页内正文滑动切四栏目（19 模块 touch 处理），底栏区域滑动切主页面 */
      if (_cmOpen && e.touches[0].clientY < (window.innerHeight || 844) - 84) return;
      if (e.target && e.target.closest && e.target.closest('.acct-strip, .chat-preset-row, .det-remark-tags, .sketch-row, .chat-code-body, .chat-diff-body, .chat-shell-out, .chat-chips-row, .chat-comp-left, .conn-tabs, .md-tbl-wrap, .md-table-wrap, textarea, input')) return;
      var t = e.touches[0];
      if (t.clientX < 18) return;
      var bar = document.getElementById('liquidTabbar');
      ts = {
        sx: t.clientX, sy: t.clientY, st: Date.now(), locked: false, dx: 0,
        w: window.innerWidth || 390,
        tr: document.getElementById('tabTrack'),
        bar: bar,
        pill: bar ? bar.querySelector('.tab-liquid-pill') : null
      };
    }, { passive: true });

    document.addEventListener('touchmove', function (e) {
      if (!ts || e.touches.length !== 1) return;
      var t = e.touches[0];
      var dx = t.clientX - ts.sx, dy = t.clientY - ts.sy;
      if (!ts.locked) {
        /* passive touchmove + touch-action:pan-y: 横向锁定不依赖 cancelable */
        if (Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) { ts = null; return; }
        if (Math.abs(dx) < 10) return;
        ts.locked = true;
        tabSwiping = true;
        if (window.MirrorSpringFold) MirrorSpringFold.cancelPage();
        if (typeof lpCancel === 'function') lpCancel(); /* 滑动锁定取消长按 */
        document.body.classList.add('tab-sliding');
        pressRelease();
        if (ts.tr) ts.tr.classList.add('dragging');
        if (ts.bar) ts.bar.classList.add('dragging');
      }
      ts.dx = dx;
      if (!swipeRaf) swipeRaf = requestAnimationFrame(applySwipeFrame);
    }, { passive: true });

    function endTabSwipe() {
      if (swipeRaf) { cancelAnimationFrame(swipeRaf); swipeRaf = null; }
      tabSwiping = false;
      if (!ts) return;
      var d = ts; ts = null;
      if (!d.locked) return;
      /* 批二: 慢机 click 可迟于 80ms 到达, 滑动后误触站行进详情;
         抑制窗放宽 400ms(点击抑制只吃掉紧随的一次 click) */
      suppressClick = true;
      setTimeout(function () { suppressClick = false; }, 400);
      var w = d.w || 390;
      var dt = Math.max(1, Date.now() - d.st);
      var vel = Math.abs(d.dx) / dt;
      var pass = Math.abs(d.dx) > w * 0.20 || vel > 0.32;
      var _cmH = document.getElementById('communityHost');
      var _cmOpen2 = !!(_cmH && _cmH.classList.contains('open'));
      var curPos = _cmOpen2 ? 2 : (activeTab === 'tools' ? 3 : tabIndexOf(activeTab));
      var nextPos = curPos;
      if (d.dx < -22 && pass && curPos < 3) nextPos = curPos + 1;
      else if (d.dx > 22 && pass && curPos > 0) nextPos = curPos - 1;
      if (nextPos === curPos) {
        if (d.tr && Math.abs(d.dx) > 4 && !_cmOpen2 && !reduceMotion.matches && fxMode !== 'simple' && window.MirrorMotion) {
          var curIdx0 = tabIndexOf(activeTab);
          var eff0 = ((curIdx0 === 0 && d.dx > 0) || (curIdx0 === 2 && d.dx < 0)) ? (d.dx * 0.22) : d.dx;
          cleanupTabSwipeVisual(d);
          MirrorMotion.springSettle(d.tr, { fromX: -curIdx0 * w + eff0, toX: -curIdx0 * w, preset: 'snap' });
        } else {
          cleanupTabSwipeVisual(d);
        }
        return;
      } /* 取消滑动：弹性回位不切页 */
      if (nextPos === 2 && !_cmOpen2) { cleanupTabSwipeVisual(d); if (typeof openCommunity === 'function') openCommunity(); return; }
      var nextI = nextPos === 3 ? 2 : nextPos;
      switchTab(TAB_ORDER[nextI]);
    }
    document.addEventListener('touchend', endTabSwipe, { passive: true });
    document.addEventListener('touchcancel', abortTabSwipe, { passive: true });
  })();

  var resetRubberBand = function () {};
  (function bindGlobalRubberBand() {
    var rb = null, rbRaf = null;
    var RB_SEL = '#overviewWrap, #toolsBody, #detailWrap, #manageWrap, .pop-body, .sheet-body, .mo-list';
    function applyRbFrame() {
      rbRaf = null;
      if (!rb || !rb.active || !rb.el) return;
      var maxPull = fxMode === 'jelly' ? 36 : 22;
      var damped = maxPull * (1 - Math.exp(-rb.pull / 160));
      rb.curY = damped * rb.edge;
      rb.el.style.transform = 'translate3d(0, ' + rb.curY.toFixed(1) + 'px, 0)';
    }
    function snapBack(el, curY, vy) {
      if (rbRaf) { cancelAnimationFrame(rbRaf); rbRaf = null; }
      if (!el) return;
      clearTimeout(el._rbT);
      if (curY && Math.abs(curY) > 1 && !reduceMotion.matches && fxMode !== 'simple' && window.MirrorMotion) {
        el.classList.remove('rubber-snap');
        MirrorMotion.springSettle(el, {
          fromY: curY, toY: 0, vy: vy || 0, preset: 'snap',
          onDone: function () { if (el) el.style.transformOrigin = ''; }
        });
        return;
      }
      el.classList.add('rubber-snap');
      el.style.transform = '';
      el._rbT = setTimeout(function () {
        if (el) { el.classList.remove('rubber-snap'); el.style.transformOrigin = ''; }
      }, 330);
    }
    resetRubberBand = function () {
      if (rbRaf) { cancelAnimationFrame(rbRaf); rbRaf = null; }
      if (rb && rb.el) {
        clearTimeout(rb.el._rbT);
        if (window.MirrorMotion) MirrorMotion.stop(rb.el);
        rb.el.classList.remove('rubber-snap');
        rb.el.style.transform = '';
        rb.el.style.transformOrigin = '';
      }
      rb = null;
      Array.prototype.forEach.call(document.querySelectorAll('.rubber-snap'), function (el) {
        clearTimeout(el._rbT);
        if (window.MirrorMotion) MirrorMotion.stop(el);
        el.classList.remove('rubber-snap');
        el.style.transform = '';
        el.style.transformOrigin = '';
      });
    };
    document.addEventListener('touchstart', function (e) {
      rb = null;
      if (fxMode === 'simple' || reduceMotion.matches || dragSortActive || tabSwiping || ptrActiveFlag || e.touches.length !== 1) return;
      var el = e.target && e.target.closest ? e.target.closest(RB_SEL) : null;
      if (!el) return;
      rb = { el: el, isOv: (el.id === 'overviewWrap'), sx: e.touches[0].clientX, sy: e.touches[0].clientY, maxScroll: -1, active: false, edge: 0, pull: 0 };
    }, { passive: true });
    document.addEventListener('touchmove', function (e) {
      if (!rb || e.touches.length !== 1) return;
      if (dragSortActive || tabSwiping || ptrActiveFlag || (drag && drag.locked) || (rb.el && rb.el.classList.contains('swiping'))) {
        if (rb.active) snapBack(rb.el, rb.curY || 0, rb.vy || 0);
        rb = null;
        return;
      }
      var dx = e.touches[0].clientX - rb.sx, dy = e.touches[0].clientY - rb.sy, el = rb.el;
      if (!rb.active) {
        if (Math.abs(dx) > 10 && Math.abs(dx) >= Math.abs(dy)) { rb = null; return; }
        if (Math.abs(dy) < 14 || Math.abs(dy) < Math.abs(dx) * 1.5) return;
        if (rb.maxScroll < 0) rb.maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
        var stNow = el.scrollTop;
        if (dy > 0 && stNow <= 1 && !rb.isOv) { rb.active = true; rb.edge = 1; rb.sy = e.touches[0].clientY; }
        else if (dy < 0 && stNow >= rb.maxScroll - 2) { rb.active = true; rb.edge = -1; rb.sy = e.touches[0].clientY; }
        else return;
        el.classList.remove('rubber-snap');
        el.style.transformOrigin = rb.edge > 0 ? '50% 0%' : '50% 100%';
      }
      var pull = (e.touches[0].clientY - rb.sy) * rb.edge;
      if (pull <= 0) {
        if (rbRaf) { cancelAnimationFrame(rbRaf); rbRaf = null; }
        el.style.transform = '';
        rb.active = false;
        return;
      }
      var nowRb = Date.now();
      if (rb.lastAt) {
        var dtRb = Math.max(8, nowRb - rb.lastAt);
        rb.vy = (((pull - rb.pull) * rb.edge) / dtRb) * 350;
      }
      rb.lastAt = nowRb;
      rb.pull = pull;
      if (!rbRaf) rbRaf = requestAnimationFrame(applyRbFrame);
    }, { passive: true });
    function endRb() {
      if (!rb) return;
      var d = rb; rb = null;
      if (d.active) snapBack(d.el, d.curY || 0, d.vy || 0);
    }
    document.addEventListener('touchend', endRb, { passive: true });
    document.addEventListener('touchcancel', endRb, { passive: true });
  })();

  function resetAllActiveMotion() {
    pressRelease();
    resetRubberBand();
    if (drag) edgeDragAbort();
    abortTabSwipe();
    clearTimeout(_tabSlideEndT);
    clearTimeout(_detSlideEndT);
    isTabSliding = false;
    tabSwiping = false;
    document.body.classList.remove('tab-sliding', 'detail-sliding');
    var host = document.getElementById('detailHost');
    if (host && current > 0 && host.classList.contains('active')) host.classList.add('settled');
    if (!refreshing && typeof resetPtrIndicator === 'function') resetPtrIndicator();
    flushDeferredUiSyncs();
  }

  /* ---------- 手势 3（v4.0.8）：仅站点页顶部下拉刷新水滴（运维工具页禁用下拉刷新） ---------- */
  var resetPtrIndicator = function () {};
  (function bindPullToRefresh() {
    var sx = 0, sy = 0, pulling = false, engaged = false, crossed = false, dist = 0, ptrKind = 'ov';
    var ptrMoveRaf = null;
    function getPtrEls(kind) {
      if (kind === 'cm') {
        var cmHost = document.getElementById('communityHost');
        return {
          wrap: cmHost ? cmHost.querySelector('.cm-wrap') : null,
          ind: document.getElementById('cmPtrIndicator'),
          pill: document.getElementById('cmPtrPill'),
          txt: document.getElementById('cmPtrText')
        };
      }
      return {
        wrap: document.getElementById('overviewWrap'),
        ind: document.getElementById('ptrIndicator'),
        pill: document.getElementById('ptrPill'),
        txt: document.getElementById('ptrText')
      };
    }
    function applyPtrFrame() {
      ptrMoveRaf = null;
      if (!engaged) return;
      var els = getPtrEls(ptrKind);
      var nowReady = dist >= 52;
      if (els.wrap) {
        els.wrap.classList.remove('ptr-snap');
        els.wrap.style.transform = 'translate3d(0, ' + dist.toFixed(1) + 'px, 0)';
      }
      if (els.ind) {
        els.ind.style.transition = 'none';
        els.ind.style.transform = 'translate3d(0, ' + (dist * 0.72 - 42).toFixed(1) + 'px, 0)';
      }
      if (els.pill) {
        var prog = Math.max(0, Math.min(1, (dist - 10) / 46));
        els.pill.classList.toggle('vis', dist > 14);
        els.pill.classList.toggle('ready', nowReady);
        els.pill.style.opacity = prog.toFixed(2);
        var sc = 0.88 + prog * 0.14;
        if (window.YouthMotion && fxMode !== 'simple' && !reduceMotion.matches) YouthMotion.updatePtrBubble(els.pill, dist, nowReady);
        else els.pill.style.transform = 'scale3d(' + sc.toFixed(3) + ',' + sc.toFixed(3) + ',1)';
        if (nowReady && !crossed) {
          crossed = true;
          doHaptic('tick');
        } else if (!nowReady) {
          crossed = false;
        }
        var sv = els.pill.querySelector('svg');
        if (sv) sv.style.transform = 'rotate(' + Math.round(dist * 3.8) + 'deg)';
      }
      if (els.txt) els.txt.textContent = nowReady ? '松手立即刷新' : '继续下拉刷新';
    }
    function resetOne(kind) {
      var els = getPtrEls(kind);
      if (els.wrap) {
        var hadTf = !!els.wrap.style.transform;
        if (hadTf && !reduceMotion.matches && fxMode !== 'simple') {
          els.wrap.classList.add('ptr-snap');
          clearTimeout(els.wrap._ptrSnapT);
          els.wrap._ptrSnapT = setTimeout(function () { if (els.wrap) els.wrap.classList.remove('ptr-snap'); }, 360);
        } else {
          els.wrap.classList.remove('ptr-snap');
        }
        els.wrap.style.transform = '';
      }
      if (els.ind) {
        els.ind.style.transition = (!reduceMotion.matches && fxMode !== 'simple') ? 'transform 300ms cubic-bezier(.22, 1, .36, 1)' : '';
        els.ind.style.transform = 'translate3d(0, -48px, 0)';
      }
      if (els.pill) {
        els.pill.style.opacity = '';
        els.pill.style.transform = '';
        els.pill.classList.remove('vis', 'spinning', 'ready', 'ptr-pop', 'ym-ptr-charged', 'ym-ptr-burst');
        var sv = els.pill.querySelector('svg');
        if (sv) sv.style.transform = '';
      }
      if (els.txt) els.txt.textContent = '下拉刷新';
      document.body.classList.remove('ptr-pulling');
    }
    function resetPtrVisual() {
      if (ptrMoveRaf) { cancelAnimationFrame(ptrMoveRaf); ptrMoveRaf = null; }
      resetOne('ov');
      resetOne('cm');
      dist = 0; pulling = false; engaged = false; crossed = false; ptrActiveFlag = false;
    }
    resetPtrIndicator = resetPtrVisual;

    document.addEventListener('touchstart', function (e) {
      pulling = false; engaged = false; crossed = false; dist = 0;
      if (e.touches.length !== 1) return;
      /* 分享页下拉刷新（与站点页 100% 一致的水滴弹簧动效） */
      var cmHost = document.getElementById('communityHost');
      if (cmHost && cmHost.classList.contains('open') && e.target && e.target.closest && e.target.closest('#communityHost .cm-wrap')) {
        var annSheet = document.getElementById('cmAnnSheet');
        if (annSheet && annSheet.classList.contains('open')) return;
        if (typeof communityState !== 'undefined' && communityState && communityState.loading) return;
        var cmEls = getPtrEls('cm');
        if (!cmEls.wrap || cmEls.wrap.scrollTop > 0) return;
        ptrKind = 'cm';
        sx = e.touches[0].clientX; sy = e.touches[0].clientY;
        pulling = true;
        return;
      }
      if (current !== 0 || activeTab !== 'stations' || manageMode || dragSortActive || refreshing || layerStack.length) return;
      var els = getPtrEls('ov');
      if (!els.wrap || els.wrap.scrollTop > 0) return;
      if (!e.target || !e.target.closest || !e.target.closest('#overviewWrap')) return;
      ptrKind = 'ov';
      sx = e.touches[0].clientX; sy = e.touches[0].clientY;
      pulling = true;
    }, { passive: true });

    document.addEventListener('touchmove', function (e) {
      if (!pulling) return;
      if (e.touches.length !== 1) { if (engaged) resetPtrVisual(); else pulling = false; return; }
      var els = getPtrEls(ptrKind);
      var dx = Math.abs(e.touches[0].clientX - sx);
      var dy = e.touches[0].clientY - sy;
      if (!els.wrap || els.wrap.scrollTop > 0 || dy < 0) {
        if (engaged) resetPtrVisual();
        if (dy < -10) pulling = false;
        return;
      }
      if (!engaged) {
        if (dx > 14 && dx * 1.4 >= dy) { pulling = false; return; }
        if (dy < 22 || dy < dx * 1.6) return;
        engaged = true;
        ptrActiveFlag = true;
        document.body.classList.add('ptr-pulling');
      }
      var rawPull = Math.max(0, dy - 22);
      dist = 78 * (1 - Math.exp(-rawPull / 145));
      if (!ptrMoveRaf) ptrMoveRaf = requestAnimationFrame(applyPtrFrame);
    }, { passive: true });

    function endPtr() {
      // 普通轻触不重写刷新胶囊与整个列表的 transform。
      if (!engaged) { pulling = false; return; }
      var k = ptrKind;
      var busyNow = (k === 'cm')
        ? (typeof communityState !== 'undefined' && communityState && communityState.loading)
        : refreshing;
      var fire = engaged && dist >= 52 && !busyNow;
      pulling = false; engaged = false; crossed = false; ptrActiveFlag = false; dist = 0;
      if (ptrMoveRaf) { cancelAnimationFrame(ptrMoveRaf); ptrMoveRaf = null; }
      var els = getPtrEls(k);
      if (!els.ind || !els.pill) { resetPtrVisual(); return; }
      if (fire) {
        if (els.wrap) {
          els.wrap.style.transform = 'translate3d(0, 46px, 0)';
        }
        els.ind.style.transform = 'translate3d(0, 2px, 0)';
        els.pill.style.opacity = '1';
        els.pill.style.transform = 'scale3d(1,1,1)';
        els.pill.classList.add('vis', 'spinning');
        els.pill.classList.remove('ready', 'ptr-pop', 'ym-ptr-charged', 'ym-ptr-burst');
        var sv = els.pill.querySelector('svg');
        if (sv) sv.style.transform = '';
        if (window.YouthMotion) YouthMotion.popPtrBubble(els.pill, true);
        if (els.txt) els.txt.textContent = '正在刷新…';
        requestAnimationFrame(function () {
          var task = (k === 'cm' && typeof communityLoad === 'function')
            ? communityLoad({ manual: true, viaPtr: true })
            : refreshAll();
          Promise.resolve(task).finally(function () {
            resetOne(k);
          });
        });
      } else {
        resetOne(k);
      }
    }
    document.addEventListener('touchend', endPtr, { passive: true });
    document.addEventListener('touchcancel', function () {
      if (engaged) { dist = 0; endPtr(); }
      else pulling = false;
    }, { passive: true });
  })();

  /* ---------- 长按站行进整理模式（520ms） ---------- */
  var lpTimer = null, lpX = 0, lpY = 0;
  function lpCancel() { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } }
  document.addEventListener('touchstart', function (e) {
    lpCancel();
    if (manageMode || renameOpen || current !== 0 || activeTab !== 'stations' || e.touches.length !== 1) return;
    if (typeof layerStack !== 'undefined' && layerStack.length) return; /* 分享等覆盖层打开时不穿透进整理 */
    if (e.target && e.target.closest && e.target.closest('.m-exp-btn, .ma-add-btn')) return;
    var m = e.target && e.target.closest ? e.target.closest('.mini') : null;
    if (!m) return;
    lpX = e.touches[0].clientX; lpY = e.touches[0].clientY;
    lpTimer = setTimeout(function () {
      lpTimer = null;
      if (tabSwiping) return; /* 已进滑动不进整理模式 */
      suppressClick = true;
      setTimeout(function () { suppressClick = false; }, 450);
      enterManage();
    }, 520);
  }, { passive: true });
  document.addEventListener('touchmove', function (e) {
    if (!lpTimer || !e.touches.length) return;
    var dx = e.touches[0].clientX - lpX, dy = e.touches[0].clientY - lpY;
    if (dx * dx + dy * dy > 64) lpCancel();
  }, { passive: true });
  document.addEventListener('touchend', lpCancel, { passive: true });
  document.addEventListener('touchcancel', lpCancel, { passive: true });
  document.addEventListener('contextmenu', function (e) {
    if (e.target && e.target.closest && e.target.closest('.mini')) e.preventDefault();
  });


