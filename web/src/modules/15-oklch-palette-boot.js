  /* ================= v4.2.0 OKLCH 色彩方案切换与持久化 ================= */
  var PALETTE_LS = 'relay_palette_v3';
  var paletteMode = 'cobalt';
  try {
    var savedPal = localStorage.getItem(PALETTE_LS);
    if (savedPal === 'viridian' || savedPal === 'crimson' || savedPal === 'cobalt') paletteMode = savedPal;
  } catch (ePal) { typeof diagSwallow === 'function' && diagSwallow('15:7', ePal); }
  function setPaletteMode(p, silent) {
    paletteMode = (p === 'viridian' || p === 'crimson') ? p : 'cobalt';
    document.documentElement.setAttribute('data-palette', paletteMode);
    try { localStorage.setItem(PALETTE_LS, paletteMode); } catch (ePal2) { typeof diagSwallow === 'function' && diagSwallow('15:11', ePal2); }
    var row = document.getElementById('paletteRow');
    if (row) {
      var st = row.querySelector('.ar-state');
      if (st) {
        st.textContent = paletteMode === 'viridian' ? '松石宣白 · OKLCH'
          : (paletteMode === 'crimson' ? '赤曜墨石 · OKLCH' : '钴蓝星曜 · OKLCH');
      }
      var seg = document.getElementById('paletteSeg');
      if (seg) {
        Array.prototype.forEach.call(seg.querySelectorAll('.theme-btn'), function (b) {
          b.classList.toggle('on', b.getAttribute('data-val') === paletteMode);
        });
        if (typeof syncPillThumb === 'function') syncPillThumb(seg, !silent);
      }
    }
  }
  window.setPaletteMode = setPaletteMode;
  setPaletteMode(paletteMode, true);

