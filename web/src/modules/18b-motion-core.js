/* ============================================================================
   18b-motion-core.js — MirrorMotionCore（ADR-002 单一动效深模块）
   统一收口 MirrorSpringFold / YouthMotion / MirrorJelly 为 6 个稳定 GPU 原语，
   同时保留旧全局对象只读兼容，确保所有历史回归脚本零破坏。
   ============================================================================ */
(function (global) {
  'use strict';

  function currentMode() {
    try {
      if (typeof fxMode !== 'undefined' && fxMode) return String(fxMode);
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('18b:mode', e); }
    var root = typeof document !== 'undefined' ? document.documentElement : null;
    if (root && root.classList.contains('fx-simple')) return 'simple';
    if (root && root.classList.contains('fx-soft')) return 'soft';
    return 'jelly';
  }

  function isReduced() {
    try {
      if (typeof reduceMotion !== 'undefined' && reduceMotion && reduceMotion.matches) return true;
      return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { return false; }
  }

  function isEnabled() {
    return currentMode() !== 'simple' && !isReduced();
  }

  function isBusy() {
    try {
      if (typeof isMotionBusy === 'function') return !!isMotionBusy();
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('18b:busy', e); }
    return false;
  }

  function fold(card, willOpen, opts) {
    if (global.MirrorSpringFold && typeof global.MirrorSpringFold.toggleCard === 'function') {
      return global.MirrorSpringFold.toggleCard(card, willOpen, opts);
    }
    if (card) card.classList.toggle((opts && opts.openClass) || 'open', !!willOpen);
  }

  function slidePill(el, delta) {
    if (!isEnabled()) return;
    if (global.YouthMotion && typeof global.YouthMotion.pulseSegLiquid === 'function') {
      global.YouthMotion.pulseSegLiquid(el, delta);
    }
  }

  function countNumber(el, target, opts) {
    if (global.YouthMotion && typeof global.YouthMotion.animateNumber === 'function') {
      return global.YouthMotion.animateNumber(el, target, opts);
    }
  }

  function press(el) {
    if (!isEnabled()) return;
    if (global.MirrorJelly && typeof global.MirrorJelly.button === 'function') {
      global.MirrorJelly.button(el);
    }
  }

  function burst(count) {
    if (!isEnabled()) return;
    if (global.YouthMotion && typeof global.YouthMotion.burstConfetti === 'function') {
      global.YouthMotion.burstConfetti(count || 20);
    }
  }

  function syncNumbers(root, intro, subset) {
    if (global.MirrorUpdates && typeof global.MirrorUpdates.syncNumbers === 'function') return global.MirrorUpdates.syncNumbers(root, intro, subset);
  }
  function deferNumbers(root) {
    if (global.MirrorUpdates && typeof global.MirrorUpdates.deferNumbers === 'function') return global.MirrorUpdates.deferNumbers(root);
  }
  function finishNumbers() {
    if (global.MirrorUpdates && typeof global.MirrorUpdates.finish === 'function') return global.MirrorUpdates.finish();
  }
  function moveRow(el, dy, drop) {
    if (global.MirrorUpdates && typeof global.MirrorUpdates.moveRow === 'function') return global.MirrorUpdates.moveRow(el, dy, drop);
  }
  function beforeOrder(container, draft, selector) {
    if (global.MirrorUpdates && typeof global.MirrorUpdates.beforeOrder === 'function') return global.MirrorUpdates.beforeOrder(container, draft, selector);
  }
  function afterOrder(container, selector, before) {
    if (global.MirrorUpdates && typeof global.MirrorUpdates.afterOrder === 'function') return global.MirrorUpdates.afterOrder(container, selector, before);
  }
  function cancelAll() {
    finishNumbers();
    if (global.MirrorSpringFold && typeof global.MirrorSpringFold.cancelAll === 'function') global.MirrorSpringFold.cancelAll();
    if (global.MirrorJelly && typeof global.MirrorJelly.cancel === 'function') global.MirrorJelly.cancel();
  }

  global.MirrorMotionCore = Object.freeze({
    mode: currentMode,
    isEnabled: isEnabled,
    isBusy: isBusy,
    fold: fold,
    slidePill: slidePill,
    countNumber: countNumber,
    syncNumbers: syncNumbers,
    deferNumbers: deferNumbers,
    finishNumbers: finishNumbers,
    moveRow: moveRow,
    beforeOrder: beforeOrder,
    afterOrder: afterOrder,
    press: press,
    burst: burst,
    cancelAll: cancelAll
  });
})(typeof window !== 'undefined' ? window : globalThis);
