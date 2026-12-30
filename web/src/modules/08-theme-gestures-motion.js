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
      if (typeof syncPillThumb === 'function') syncPillThumb(dpWrap, !!(document.getElementById('prefSheet') && document.getElementById('prefSheet').classList.contains('open')));
    }
    var fpWrap = document.getElementById('fontPresets');
    if (fpWrap) {
      Array.prototype.forEach.call(fpWrap.querySelectorAll('.disp-preset-btn'), function (b) {
        var v = b.getAttribute('data-font');
        var on = (v === 'system') ? (displayScaleCfg.fontMode === 'system')
          : (displayScaleCfg.fontMode === 'custom' && Number(v) === displayScaleCfg.fontPct);
        b.classList.toggle('on', on);
      });
      if (typeof syncPillThumb === 'function') syncPillThumb(fpWrap, !!(document.getElementById('prefSheet') && document.getElementById('prefSheet').classList.contains('open')));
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
  var prevPage = current;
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
  /* 统一单一合成层动效：
     - 从总览进详情（0→i）或退出详情（i→0）：由 #detailHost CSS transform 独自滑入/滑出，不叠 WAAPI 抢轨、不造全屏 opacity FBO；
     - 详情页内左右切换站点（prev>0 && i>0）：仅让内层 #detailWrap 沿真实滑动方向轻滑入，顶栏/底栏玻璃静止不抖动。 */
  if (window.MirrorSpringFold) {
    if (prevPage > 0 && i > 0) {
      var dwEnter = document.getElementById('detailWrap');
      if (dwEnter) MirrorSpringFold.enterPage(dwEnter, i > prevPage ? 1 : -1);
    } else {
      MirrorSpringFold.cancelPage();
    }
  }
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
  var dockScrubActive = false;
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
      if (window.MirrorJelly) MirrorJelly.cancel(t);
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
  document.addEventListener('pointerup', function (e) {
    if (!e.isPrimary) return;
    var hit = pressEl;
    pressRelease();
    if (hit && window.MirrorJelly && !dockScrubActive && !dragSortActive &&
        Math.abs(e.clientX - pressX) <= 8 && Math.abs(e.clientY - pressY) <= 8) MirrorJelly.button(hit);
  }, { capture: true, passive: true });
  document.addEventListener('pointercancel', function () { pressRelease(true); }, { capture: true, passive: true });

  /* v4.2.1 GPU 合成层自动回收：一次性入场/弹出动画结束后立即卸类，杜绝 Android WebView 滚动瓦片丢失 */
  (function bindTransientAnimCleanup() {
    var TRANSIENT_BY_ANIM = {
      jzRowPop05x: 'st-just-done',
      morphIn: 'morph-enter',
      cmMineIn: 'cm-mine-enter',
      chatMsgPop: 'msg-enter',
      stampPop: 'stamp-pop'
    };
    function handleTransientDone(ev) {
      var cls = ev && ev.animationName ? TRANSIENT_BY_ANIM[ev.animationName] : '';
      if (!cls) return;
      var t = ev.target;
      if (!t || !t.classList) return;
      /* III-4 修复：仅在父元素自身 chatMsgPop 结束/取消时卸 msg-enter，不被子元素 ymInkIn (0.22s) 提前打断 */
      if (t.classList.contains(cls)) {
        t.classList.remove(cls);
      }
    }
    document.addEventListener('animationend', handleTransientDone, true);
    document.addEventListener('animationcancel', handleTransientDone, true);
  })();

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

  function glasmioScrollCompactNext(prevCompact, scrollTop, lastTop, accumDelta) {
    var st = Math.max(0, Number(scrollTop) || 0);
    var delta = st - (Number(lastTop) || 0);
    if (st <= 40) return { compact: false, lastTop: st, accum: 0 };
    var sameDir = (delta > 0 && accumDelta >= 0) || (delta < 0 && accumDelta <= 0);
    var nextAccum = sameDir ? (accumDelta + delta) : delta;
    var nextCompact = !!prevCompact;
    if (!nextCompact && st > 76 && nextAccum > 38) { nextCompact = true; nextAccum = 0; }
    else if (nextCompact && nextAccum < -14) { nextCompact = false; nextAccum = 0; }
    return { compact: nextCompact, lastTop: st, accum: nextAccum };
  }
  window.glasmioScrollCompactNext = glasmioScrollCompactNext;

  (function bindScrollMotionGate() {
    var scrollEndT = null, _lastScrollAt = 0;
    var _dockTrackEl = null, _dockLastTop = 0, _dockAccum = 0;
    document.addEventListener('scroll', function (ev) {
      if (drag && drag.locked) return;
      _lastScrollAt = Date.now();
      if (!document.body.classList.contains('scrolling')) {
        document.body.classList.add('scrolling');
      }
      var tgt = ev && ev.target;
      if (tgt && (tgt.id === 'overviewWrap' || tgt.id === 'toolsView') && !dockScrubActive && fxMode !== 'simple' && !reduceMotion.matches) {
        if (_dockTrackEl !== tgt) { _dockTrackEl = tgt; _dockLastTop = tgt.scrollTop || 0; _dockAccum = 0; }
        var nxt = glasmioScrollCompactNext(document.body.classList.contains('dock-compact'), tgt.scrollTop || 0, _dockLastTop, _dockAccum);
        _dockLastTop = nxt.lastTop;
        _dockAccum = nxt.accum;
        document.body.classList.toggle('dock-compact', nxt.compact);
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

  function edgeDragAbort(keepSliding) {
    if (_detailDragRaf) { cancelAnimationFrame(_detailDragRaf); _detailDragRaf = null; }
    if (!drag) return;
    var d = drag; drag = null;
    hideSwipeHint();
    if (!keepSliding) document.body.classList.remove('detail-sliding');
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
      edgeDragAbort(commit && !isMg);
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
      /* 命中切站时保持 body.detail-sliding 连续不断开，避免 backdrop-filter 与全页样式反复重建抖动 */
      edgeDragAbort(commitSw);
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
      var cmH0 = document.getElementById('communityHost'), vp0 = document.getElementById('tabViewport');
      if (tr) { tr.classList.remove('dragging', 'cm-snap'); tr.style.transform = ''; }
      if (cmH0) { cmH0.classList.remove('dragging'); cmH0.style.transform = ''; }
      if (vp0) { vp0.classList.remove('dragging'); vp0.style.transform = ''; }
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
        /* 分享与底层视口 1:1 跟手同步平移，与 #tabTrack 手感完全一致 */
        var _vp = document.getElementById('tabViewport');
        _cmH.classList.add('dragging');
        _cmH.style.transform = 'translate3d(' + dx.toFixed(1) + 'px, 0, 0)';
        if (ts.tr) {
          ts.tr.classList.add('cm-snap');
          ts.tr.classList.toggle('at-tools', dx < 0);
          ts.tr.classList.toggle('at-chat', dx >= 0);
          ts.tr.style.transform = '';
        }
        if (_vp) {
          _vp.classList.add('dragging');
          var vpDx = (dx < 0 ? w : -w) + dx;
          _vp.style.transform = 'translate3d(' + vpDx.toFixed(1) + 'px, 0, 0)';
        }
        if (ts.pill) { var _tgt2 = dx < 0 ? 3 : 1; var _f2 = Math.max(0, Math.min(1, Math.abs(dx) / w)); ts.pill.style.transform = 'translate3d(' + ((2 + (_tgt2 - 2) * _f2) * 100).toFixed(2) + '%, 0, 0)'; }
        return;
      }
      if ((idx === 0 && dx > 0) || (idx === 2 && dx < 0)) effDx = dx * 0.22;
      if (ts.tr) ts.tr.style.transform = 'translate3d(' + (-idx * w + effDx).toFixed(1) + 'px, 0, 0)';
      if (ts.pill) { var _slot = idx === 2 ? 3 : idx; var _tgt = dx < 0 ? (idx === 0 ? 1 : 3) : (idx === 2 ? 1 : 0); var _f = Math.max(0, Math.min(1, Math.abs(dx) / w)); ts.pill.style.transform = 'translate3d(' + ((_slot + (_tgt - _slot) * _f) * 100).toFixed(2) + '%, 0, 0)'; }
    }
    function cleanupTabSwipeVisual(d) {
      document.body.classList.remove('tab-sliding');
      var cmHC = document.getElementById('communityHost'), vpC = document.getElementById('tabViewport');
      if (cmHC) { cmHC.classList.remove('dragging'); cmHC.style.transform = ''; }
      if (vpC) { vpC.classList.remove('dragging'); vpC.style.transform = ''; }
      if (d.tr) { d.tr.classList.remove('dragging', 'cm-snap'); d.tr.style.transform = ''; }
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
      if (dockScrubActive || (e.target && e.target.closest && e.target.closest('#liquidTabbar, .seg-wrap, .ov-mode-seg, .theme-seg, .gw-seg, .gw-tab-mini, .ledger-chart-sw, .disp-presets, .auto-mode-bar, .acct-strip, .chat-preset-row, .det-remark-tags, .sketch-row, .chat-code-body, .chat-diff-body, .chat-shell-out, .chat-chips-row, .chat-comp-left, .conn-tabs, .md-tbl-wrap, .md-table-wrap, textarea, input'))) return;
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
        if (ts.bar && window.MirrorJelly) MirrorJelly.cancel(ts.bar.querySelector('.tab-liquid-pill'));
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

  /* ---------- Glasmio 液态玻璃底栏按住拖选（Navigation Selection Drag） ---------- */
  function glasmioDockMetrics(localX, innerW, velPxPerMs) {
    var w = Math.max(4, Number(innerW) || 320);
    var slotW = w / 4;
    var maxX = slotW * 3;
    var rawX = (Number(localX) || 0) - slotW * 0.5;
    var clampedX = rawX;
    if (rawX < 0) clampedX = rawX * 0.22;
    else if (rawX > maxX) clampedX = maxX + (rawX - maxX) * 0.22;
    var slot = Math.max(0, Math.min(3, Math.round(Math.max(0, Math.min(maxX, rawX)) / slotW)));
    var vAbs = Math.min(2.2, Math.abs(Number(velPxPerMs) || 0));
    var stretch = Math.min(0.14, vAbs * 0.085);
    var sx = +(1.07 + stretch).toFixed(3);
    var sy = +(Math.max(1.05, 1.15 - stretch * 0.45)).toFixed(3);
    var slotCenter = (slot + 0.5) * slotW;
    var sheenX = Math.max(-slotW * 0.35, Math.min(slotW * 0.35, (Number(localX) || slotCenter) - slotCenter));
    return { x: +clampedX.toFixed(2), slot: slot, sx: sx, sy: sy, sheenX: +sheenX.toFixed(1) };
  }
  window.glasmioDockMetrics = glasmioDockMetrics;

  (function bindGlasmioDockScrub() {
    var bar = document.getElementById('liquidTabbar');
    if (!bar) return;
    var navIds = ['navStations', 'navChat', 'navCommunity', 'navTools'];
    var sc = null, scRaf = null, liftTimer = null;

    function currentDockSlot() {
      var cmH = document.getElementById('communityHost');
      if (cmH && cmH.classList.contains('open')) return 2;
      if (activeTab === 'tools') return 3;
      if (activeTab === 'chat') return 1;
      return 0;
    }

    function setHoverSlot(slot) {
      for (var i = 0; i < navIds.length; i++) {
        var b = document.getElementById(navIds[i]);
        if (b) b.classList.toggle('scrub-hover', i === slot);
      }
    }

    function clearHoverSlots() {
      for (var i = 0; i < navIds.length; i++) {
        var b = document.getElementById(navIds[i]);
        if (b) b.classList.remove('scrub-hover');
      }
    }

    function applyScrubFrame() {
      scRaf = null;
      if (!sc || !sc.engaged || !sc.pill) return;
      var m = glasmioDockMetrics(sc.curX - sc.innerLeft, sc.innerW, sc.vel);
      sc.hoverSlot = m.slot;
      if (m.slot !== sc.lastHapticSlot) {
        sc.lastHapticSlot = m.slot;
        setHoverSlot(m.slot);
        if (typeof doHaptic === 'function') doHaptic('tick');
      }
      if (!reduceMotion.matches && fxMode !== 'simple') {
        sc.pill.style.transform = 'translate3d(' + m.x + 'px, 0, 0) scale3d(' + m.sx + ', ' + m.sy + ', 1)';
        sc.pill.style.setProperty('--gl-sheen-x', m.sheenX + 'px');
      } else {
        sc.pill.style.transform = 'translate3d(' + (m.slot * 100) + '%, 0, 0)';
      }
    }

    function engageScrub() {
      if (!sc || sc.engaged) return;
      sc.engaged = true;
      dockScrubActive = true;
      document.body.classList.remove('dock-compact');
      pressRelease();
      bar.classList.remove('bar-pressing', 'bar-jelly');
      bar.classList.add('dragging', 'dock-scrubbing');
      setHoverSlot(sc.hoverSlot);
      if (typeof doHaptic === 'function') doHaptic('tick');
      if (!scRaf) scRaf = requestAnimationFrame(applyScrubFrame);
    }

    function finishScrub(commit, finalX) {
      if (liftTimer) { clearTimeout(liftTimer); liftTimer = null; }
      if (scRaf) { cancelAnimationFrame(scRaf); scRaf = null; }
      if (!sc) return;
      var d = sc;
      sc = null;
      var wasEngaged = d.engaged;
      dockScrubActive = false;
      clearHoverSlots();
      bar.classList.remove('dragging', 'dock-scrubbing', 'bar-pressing');
      if (d.pill) {
        d.pill.style.transform = '';
        d.pill.style.removeProperty('--gl-sheen-x');
      }
      if (!wasEngaged) return;
      suppressClick = true;
      setTimeout(function () { suppressClick = false; }, 320);
      if (!commit) return;
      var endX = (typeof finalX === 'number' && isFinite(finalX)) ? finalX : d.curX;
      var tgtSlot = glasmioDockMetrics(endX - d.innerLeft, d.innerW, d.vel).slot;
      if (tgtSlot === 2) {
        if (typeof openCommunity === 'function') openCommunity();
      } else {
        var tabName = tgtSlot === 3 ? 'tools' : (tgtSlot === 1 ? 'chat' : 'stations');
        if (typeof switchTab === 'function') switchTab(tabName);
      }
      if (window.MirrorJelly && currentDockSlot() === tgtSlot) {
        var v = Date.now() - d.lastT < 90 ? d.vel : 0;
        MirrorJelly.dock(d.pill, tgtSlot, glasmioDockMetrics(endX - d.innerLeft, d.innerW, v), v);
      }
    }

    bar.addEventListener('pointerdown', function (e) {
      if (!e.isPrimary || e.button !== 0) return;
      if (current !== 0 || manageMode || dragSortActive || renameOpen) return;
      var cmH = document.getElementById('communityHost');
      var cmOpen = !!(cmH && cmH.classList.contains('open'));
      if (layerStack.length && (!cmOpen || layerStack.length > 1 || layerStack[0] !== 'community')) return;
      document.body.classList.remove('dock-compact');
      var rect = bar.getBoundingClientRect();
      if (!rect || rect.width < 40) return;
      var pad = 5;
      var innerW = Math.max(40, rect.width - pad * 2);
      var startSlot = currentDockSlot();
      if (window.MirrorJelly) MirrorJelly.cancel(bar.querySelector('.tab-liquid-pill'));
      sc = {
        pid: e.pointerId,
        sx: e.clientX,
        sy: e.clientY,
        curX: e.clientX,
        lastX: e.clientX,
        lastT: Date.now(),
        vel: 0,
        innerLeft: rect.left + pad,
        innerW: innerW,
        engaged: false,
        hoverSlot: startSlot,
        lastHapticSlot: startSlot,
        pill: bar.querySelector('.tab-liquid-pill')
      };
      if (!reduceMotion.matches && fxMode !== 'simple') {
        liftTimer = setTimeout(function () {
          liftTimer = null;
          if (sc && !sc.engaged) engageScrub();
        }, 160);
      }
    }, { passive: true });

    bar.addEventListener('pointermove', function (e) {
      if (!sc || e.pointerId !== sc.pid) return;
      var now = Date.now();
      var dx = e.clientX - sc.sx;
      var dy = e.clientY - sc.sy;
      if (!sc.engaged) {
        if (Math.abs(dy) > 22 && Math.abs(dy) > Math.abs(dx) * 1.3) {
          finishScrub(false);
          return;
        }
        if (Math.abs(dx) >= 7) {
          try { bar.setPointerCapture(e.pointerId); } catch (eCap) { typeof diagSwallow === 'function' && diagSwallow('08:dockCap', eCap); }
          engageScrub();
        } else {
          return;
        }
      }
      var dt = Math.max(8, now - sc.lastT);
      var instV = (e.clientX - sc.lastX) / dt;
      sc.vel = sc.vel * 0.55 + instV * 0.45;
      sc.lastX = e.clientX;
      sc.lastT = now;
      sc.curX = e.clientX;
      if (!scRaf) scRaf = requestAnimationFrame(applyScrubFrame);
    }, { passive: true });

    bar.addEventListener('pointerup', function (e) {
      if (!sc || e.pointerId !== sc.pid) return;
      finishScrub(true, e.clientX);
    }, { passive: true });

    bar.addEventListener('pointercancel', function (e) {
      if (!sc || e.pointerId !== sc.pid) return;
      finishScrub(false);
    }, { passive: true });

    window.addEventListener('blur', function () {
      if (sc) finishScrub(false);
    }, { passive: true });
  })();

  /* ---------- Glasmio 全局可调节分段胶囊拖选引擎（复用底栏水滴折射与橡皮筋手感） ---------- */
  function glasmioSegMetrics(clientX, clientY, btnRects, baseLeft, baseTop, velPxPerMs) {
    if (!Array.isArray(btnRects) || !btnRects.length) {
      return { idx: 0, tx: 0, ty: 0, w: 0, h: 0, sx: 1.06, sy: 1.12, sheenX: 0 };
    }
    var n = btnRects.length;
    var bestIdx = 0, bestDist = Infinity;
    var multiRow = false;
    var row0Top = btnRects[0].top;
    for (var k = 1; k < n; k++) {
      if (Math.abs(btnRects[k].top - row0Top) > Math.max(8, btnRects[k].height * 0.45)) {
        multiRow = true;
        break;
      }
    }
    for (var i = 0; i < n; i++) {
      var r = btnRects[i];
      var cx = r.left + r.width * 0.5;
      var cy = r.top + r.height * 0.5;
      var d = multiRow ? Math.hypot(clientX - cx, clientY - cy) : Math.abs(clientX - cx);
      if (d < bestDist) { bestDist = d; bestIdx = i; }
    }
    var targetR = btnRects[bestIdx];
    var tx, ty;
    if (multiRow) {
      tx = targetR.left - baseLeft;
      ty = targetR.top - baseTop;
    } else {
      var minTx = btnRects[0].left - baseLeft;
      var maxTx = btnRects[n - 1].left - baseLeft;
      var rawTx = (clientX - targetR.width * 0.5) - baseLeft;
      if (rawTx < minTx) tx = minTx + (rawTx - minTx) * 0.22;
      else if (rawTx > maxTx) tx = maxTx + (rawTx - maxTx) * 0.22;
      else tx = rawTx;
      ty = 0;
    }
    var vAbs = Math.min(2.2, Math.abs(Number(velPxPerMs) || 0));
    var stretch = Math.min(0.13, vAbs * 0.08);
    var sx = +(1.06 + stretch).toFixed(3);
    var sy = +(Math.max(1.04, 1.13 - stretch * 0.42)).toFixed(3);
    var centerX = targetR.left + targetR.width * 0.5;
    var sheenX = Math.max(-targetR.width * 0.35, Math.min(targetR.width * 0.35, clientX - centerX));
    return {
      idx: bestIdx,
      tx: +tx.toFixed(2),
      ty: +ty.toFixed(2),
      w: +targetR.width.toFixed(2),
      h: +targetR.height.toFixed(2),
      sx: sx,
      sy: sy,
      sheenX: +sheenX.toFixed(1)
    };
  }
  window.glasmioSegMetrics = glasmioSegMetrics;

  (function bindGlasmioSegScrub() {
    var SEG_WRAP_SEL = '.seg-wrap, .ov-mode-seg, .theme-seg, .gw-seg, .gw-tab-mini, .gw-an-seg, .pw-mode-seg, .ck-quick-pills, .ledger-chart-sw, .disp-presets, .auto-mode-bar';
    var SEG_BTN_SEL = '.seg-btn, .ov-mode-btn, .theme-btn, .gw-seg-btn, .gw-tab-btn, .gw-an-btn, .pw-mode-btn, .ck-qpill, .ledger-chart-btn, .disp-preset-btn, .auto-mode-btn';
    var sg = null, sgRaf = null, sgLiftT = null;

    function getSegThumb(wrap) {
      return wrap ? wrap.querySelector('.seg-thumb, .pill-seg-thumb') : null;
    }
    function ensureSegSheen(thumb) {
      if (!thumb) return;
      if (!thumb.querySelector('.gl-seg-sheen')) {
        var sp = document.createElement('span');
        sp.className = 'gl-seg-sheen';
        sp.setAttribute('aria-hidden', 'true');
        thumb.appendChild(sp);
      }
    }
    function setSegHover(btns, idx) {
      for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('scrub-hover', i === idx);
    }
    function clearSegHover(btns) {
      for (var i = 0; i < btns.length; i++) btns[i].classList.remove('scrub-hover');
    }

    function applySegFrame() {
      sgRaf = null;
      if (!sg || !sg.engaged || !sg.thumb) return;
      var m = glasmioSegMetrics(sg.curX, sg.curY, sg.rects, sg.baseLeft, sg.baseTop, sg.vel);
      sg.hoverIdx = m.idx;
      if (m.idx !== sg.lastHapticIdx) {
        sg.lastHapticIdx = m.idx;
        setSegHover(sg.btns, m.idx);
        if (typeof doHaptic === 'function') doHaptic('tick');
      }
      if (!reduceMotion.matches && fxMode !== 'simple') {
        if (!sg.isGridSeg) sg.thumb.style.width = m.w + 'px';
        sg.thumb.style.transform = 'translate3d(' + m.tx + 'px, ' + m.ty + 'px, 0) scale3d(' + m.sx + ', ' + m.sy + ', 1)';
        sg.thumb.style.setProperty('--gl-sheen-x', m.sheenX + 'px');
      } else {
        if (!sg.isGridSeg) sg.thumb.style.width = m.w + 'px';
        sg.thumb.style.transform = 'translate3d(' + (sg.rects[m.idx].left - sg.baseLeft).toFixed(1) + 'px, ' + (sg.rects[m.idx].top - sg.baseTop).toFixed(1) + 'px, 0)';
      }
    }

    function engageSeg() {
      if (!sg || sg.engaged) return;
      sg.engaged = true;
      dockScrubActive = true;
      pressRelease();
      ensureSegSheen(sg.thumb);
      sg.wrap.classList.add('seg-scrubbing');
      sg.thumb.classList.remove('anim');
      setSegHover(sg.btns, sg.hoverIdx);
      if (typeof doHaptic === 'function') doHaptic('tick');
      if (!sgRaf) sgRaf = requestAnimationFrame(applySegFrame);
    }

    function finishSeg(commit, finalX, finalY) {
      if (sgLiftT) { clearTimeout(sgLiftT); sgLiftT = null; }
      if (sgRaf) { cancelAnimationFrame(sgRaf); sgRaf = null; }
      if (!sg) return;
      var d = sg;
      sg = null;
      var wasEngaged = d.engaged;
      dockScrubActive = false;
      clearSegHover(d.btns);
      d.wrap.classList.remove('seg-scrubbing');
      if (d.thumb) {
        d.thumb.style.removeProperty('--gl-sheen-x');
        if (d.isGridSeg) {
          d.thumb.style.transform = '';
          d.thumb.style.width = '';
        }
      }
      if (!wasEngaged) return;
      suppressClick = true;
      setTimeout(function () { suppressClick = false; }, 320);
      var endIdx = d.hoverIdx;
      if (commit) {
        var endX = (typeof finalX === 'number' && isFinite(finalX)) ? finalX : d.curX;
        var endY = (typeof finalY === 'number' && isFinite(finalY)) ? finalY : d.curY;
        endIdx = glasmioSegMetrics(endX, endY, d.rects, d.baseLeft, d.baseTop, d.vel).idx;
      }
      var targetBtn = commit ? d.btns[endIdx] : null;
      if (targetBtn && !targetBtn.classList.contains('on')) {
        suppressClick = false;
        targetBtn.click();
        return;
      }
      if (d.wrap.id === 'segWrap' && typeof syncSegThumb === 'function') syncSegThumb(true);
      else if (d.wrap.id === 'cmSegWrap' && typeof communitySyncSegThumb === 'function') communitySyncSegThumb(false);
      else if (typeof syncPillThumb === 'function') syncPillThumb(d.wrap, true);
    }

    document.addEventListener('pointerdown', function (e) {
      if (!e.isPrimary || e.button !== 0 || dragSortActive || dockScrubActive) return;
      var wrap = e.target && e.target.closest ? e.target.closest(SEG_WRAP_SEL) : null;
      if (!wrap) return;
      var thumb = getSegThumb(wrap);
      if (!thumb) return;
      var btns = Array.prototype.slice.call(wrap.querySelectorAll(SEG_BTN_SEL)).filter(function (b) { return b.offsetWidth > 0; });
      if (btns.length < 2) return;
      var rects = btns.map(function (b) { return b.getBoundingClientRect(); });
      var activeIdx = 0;
      for (var i = 0; i < btns.length; i++) {
        if (btns[i].classList.contains('on')) { activeIdx = i; break; }
      }
      var isGridSeg = wrap.id === 'segWrap';
      var wrapRect = wrap.getBoundingClientRect();
      var baseLeft = isGridSeg ? rects[0].left : (wrap.id === 'cmSegWrap' ? (wrapRect.left + 3) : wrapRect.left);
      var baseTop = isGridSeg ? rects[0].top : wrapRect.top;
      sg = {
        pid: e.pointerId,
        wrap: wrap,
        thumb: thumb,
        btns: btns,
        rects: rects,
        isGridSeg: isGridSeg,
        baseLeft: baseLeft,
        baseTop: baseTop,
        sx: e.clientX,
        sy: e.clientY,
        curX: e.clientX,
        curY: e.clientY,
        lastX: e.clientX,
        lastT: Date.now(),
        vel: 0,
        engaged: false,
        hoverIdx: activeIdx,
        lastHapticIdx: activeIdx
      };
      if (!reduceMotion.matches && fxMode !== 'simple') {
        sgLiftT = setTimeout(function () {
          sgLiftT = null;
          if (sg && !sg.engaged) engageSeg();
        }, 160);
      }
    }, { capture: true, passive: true });

    document.addEventListener('pointermove', function (e) {
      if (!sg || e.pointerId !== sg.pid) return;
      var now = Date.now();
      var dx = e.clientX - sg.sx;
      var dy = e.clientY - sg.sy;
      if (!sg.engaged) {
        if (Math.abs(dy) > 20 && Math.abs(dy) > Math.abs(dx) * 1.4) {
          finishSeg(false);
          return;
        }
        if (Math.abs(dx) >= 6) {
          try { sg.wrap.setPointerCapture(e.pointerId); } catch (eScap) { typeof diagSwallow === 'function' && diagSwallow('08:segCap', eScap); }
          engageSeg();
        } else {
          return;
        }
      }
      var dt = Math.max(8, now - sg.lastT);
      var instV = (e.clientX - sg.lastX) / dt;
      sg.vel = sg.vel * 0.55 + instV * 0.45;
      sg.lastX = e.clientX;
      sg.lastT = now;
      sg.curX = e.clientX;
      sg.curY = e.clientY;
      if (!sgRaf) sgRaf = requestAnimationFrame(applySegFrame);
    }, { capture: true, passive: true });

    document.addEventListener('pointerup', function (e) {
      if (!sg || e.pointerId !== sg.pid) return;
      finishSeg(true, e.clientX, e.clientY);
    }, { capture: true, passive: true });

    document.addEventListener('pointercancel', function (e) {
      if (!sg || e.pointerId !== sg.pid) return;
      finishSeg(false);
    }, { capture: true, passive: true });

    window.addEventListener('blur', function () {
      if (sg) finishSeg(false);
    }, { passive: true });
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
      var dirty = !!ptrMoveRaf || pulling || engaged || dist > 0 || ptrActiveFlag
        || (document.body && document.body.classList.contains('ptr-pulling'));
      if (ptrMoveRaf) { cancelAnimationFrame(ptrMoveRaf); ptrMoveRaf = null; }
      if (!dirty) return;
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
/* ===== v4.2.1 全站日常交互打磨：密码明暗文切换 / 搜索一键清空 / IME 安全回车提交 ===== */
  (function initEverydayUxPolish() {
    var EYE_OPEN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
    var EYE_OFF_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a21.8 21.8 0 0 1 5.06-5.94"/><path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c6.5 0 10 7 10 7a21.8 21.8 0 0 1-2.16 3.19"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';

    var PWD_IDS = ['fApiKey', 'fToken', 'kKey', 'acctNewToken', 'pwPass', 'pwSysToken', 'bkEncPass', 'wdPass', 'wdEncPass', 'connTokInput', 'customConnTok', 'chatSearchKeyInput'];
    var pwdInputs = [];
    PWD_IDS.forEach(function (id) {
      var inp = document.getElementById(id);
      if (!inp || !inp.parentNode || inp.dataset.pwdEnhanced) return;
      inp.dataset.pwdEnhanced = '1';
      var wrap = document.createElement('div');
      wrap.className = 'ux-inp-wrap';
      if (inp.style.flex) { wrap.style.flex = inp.style.flex; inp.style.flex = ''; }
      inp.parentNode.insertBefore(wrap, inp);
      wrap.appendChild(inp);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ux-inp-act pwd-eye-btn';
      btn.setAttribute('aria-label', '显示密码');
      btn.setAttribute('aria-pressed', 'false');
      btn.innerHTML = EYE_OPEN_SVG;
      btn.addEventListener('click', function () {
        var reveal = inp.type === 'password';
        inp.type = reveal ? 'text' : 'password';
        btn.setAttribute('aria-label', reveal ? '隐藏密码' : '显示密码');
        btn.setAttribute('aria-pressed', reveal ? 'true' : 'false');
        btn.classList.toggle('on', reveal);
        btn.innerHTML = reveal ? EYE_OFF_SVG : EYE_OPEN_SVG;
        if (typeof doHaptic === 'function') doHaptic('tick');
      });
      wrap.appendChild(btn);
      pwdInputs.push({ inp: inp, btn: btn });
    });

    function remaskAllPasswords() {
      for (var i = 0; i < pwdInputs.length; i++) {
        var pair = pwdInputs[i];
        if (pair.inp.type === 'password') continue;
        pair.inp.type = 'password';
        pair.btn.setAttribute('aria-label', '显示密码');
        pair.btn.setAttribute('aria-pressed', 'false');
        pair.btn.classList.remove('on');
        pair.btn.innerHTML = EYE_OPEN_SVG;
      }
    }
    function remaskClosedModalPasswords() {
      for (var i = 0; i < pwdInputs.length; i++) {
        var pair = pwdInputs[i];
        if (pair.inp.type === 'password') continue;
        var host = pair.inp.closest('.sheet2, .pop-root');
        if (!host || !host.classList.contains('open')) {
          pair.inp.type = 'password';
          pair.btn.setAttribute('aria-label', '显示密码');
          pair.btn.setAttribute('aria-pressed', 'false');
          pair.btn.classList.remove('on');
          pair.btn.innerHTML = EYE_OPEN_SVG;
        }
      }
    }
    if (pwdInputs.length) {
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) remaskAllPasswords();
      });
    }
    if (typeof MutationObserver === 'function' && pwdInputs.length) {
      var seenHosts = [];
      pwdInputs.forEach(function (pair) {
        var host = pair.inp.closest('.sheet2, .pop-root');
        if (host && seenHosts.indexOf(host) < 0) seenHosts.push(host);
      });
      var pwdObs = new MutationObserver(remaskClosedModalPasswords);
      seenHosts.forEach(function (h) {
        pwdObs.observe(h, { attributes: true, attributeFilter: ['class'] });
      });
    }

    var SEARCH_IDS = ['modelSearch', 'chatModelSearch', 'chatSessSearch', 'deskSearch', 'connRepoFilter', 'chatFilesSearch', 'gwModelSearch'];
    SEARCH_IDS.forEach(function (id) {
      var inp = document.getElementById(id);
      if (!inp || !inp.parentNode || inp.dataset.clrEnhanced) return;
      inp.dataset.clrEnhanced = '1';
      var wrap = document.createElement('div');
      wrap.className = 'ux-inp-wrap ux-search-wrap';
      if (inp.style.flex) { wrap.style.flex = inp.style.flex; inp.style.flex = ''; }
      if (inp.style.minWidth) { wrap.style.minWidth = inp.style.minWidth; inp.style.minWidth = ''; }
      inp.parentNode.insertBefore(wrap, inp);
      wrap.appendChild(inp);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ux-inp-act inp-clr-btn';
      btn.setAttribute('aria-label', '清空搜索');
      btn.textContent = '✕';
      btn.hidden = !inp.value;
      var syncClr = function () { btn.hidden = !inp.value; };
      inp.addEventListener('input', syncClr);
      inp.addEventListener('change', syncClr);
      btn.addEventListener('click', function () {
        inp.value = '';
        btn.hidden = true;
        try { inp.dispatchEvent(new Event('input', { bubbles: true })); } catch (eEv) { typeof diagSwallow === 'function' && diagSwallow('08:clrEvt', eEv); }
        try { inp.focus(); } catch (eFc) { typeof diagSwallow === 'function' && diagSwallow('08:clrFoc', eFc); }
      });
      wrap.appendChild(btn);
    });

    var ENTER_ACTIONS = {
      renameInput: function () { if (typeof saveRename === 'function') saveRename(); },
      appConfirmInput: function () { if (typeof appConfirmResolve === 'function') appConfirmResolve(true); },
      routeName: function () { if (window.mirrorDesk && typeof mirrorDesk.inspectRoute === 'function') mirrorDesk.inspectRoute(); },
      gwPolPattern: function () { if (typeof addGwModelPolicy === 'function') addGwModelPolicy(); },
      gwPolPreferred: function () { if (typeof addGwModelPolicy === 'function') addGwModelPolicy(); },
      gwCliName: function () { if (typeof addGwClient === 'function') addGwClient(); },
      gwCliModels: function () { if (typeof addGwClient === 'function') addGwClient(); },
      kKey: function () { if (typeof addKeyEdit === 'function') addKeyEdit(); },
      pwPass: function () { if (typeof savePwEdit === 'function') savePwEdit(); },
      chatMemAddInput: function () { if (typeof addManualWorkspaceMemory === 'function') addManualWorkspaceMemory(); },
      chatNewWsNameInput: function () { if (typeof chatCreateEmptyWorkspace === 'function') chatCreateEmptyWorkspace(); },
      acctNewLabel: function () { if (typeof addAccountFromSheet === 'function') addAccountFromSheet(false); }
    };
    document.addEventListener('keydown', function (e) {
      if (!e || e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      var t = e.target;
      if (!t || !t.id || !ENTER_ACTIONS[t.id]) return;
      e.preventDefault();
      try { ENTER_ACTIONS[t.id](); } catch (eEnt) { typeof diagSwallow === 'function' && diagSwallow('08:enterAct', eEnt); }
    });
  })();
