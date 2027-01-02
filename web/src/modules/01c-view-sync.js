/* ============================================================================
   01c-view-sync.js — ViewSyncDispatcher（ADR-004 单向视图脏标记调度器）
   统一收口跨模块视图同步：微任务合帧去重 + 动效期避让 + 按领域精准派发。
   ============================================================================ */
(function (global) {
  'use strict';

  function createViewSyncDispatcher(deps) {
    var d = deps || {};
    var dirty = Object.create(null);
    var optsByDomain = Object.create(null);
    var scheduled = false;

    function isBusy() {
      if (typeof d.isMotionBusy === 'function') return !!d.isMotionBusy();
      if (typeof isMotionBusy === 'function') return !!isMotionBusy();
      return false;
    }

    function scheduleMicrotask(fn) {
      if (typeof d.schedule === 'function') return d.schedule(fn);
      if (typeof queueMicrotask === 'function') return queueMicrotask(fn);
      return Promise.resolve().then(fn);
    }

    function dispatchDomain(domain, opts) {
      var callOpts = Object.assign({}, opts || {}, { _fromViewSync: true });
      if (d.handlers && typeof d.handlers[domain] === 'function') {
        return d.handlers[domain](callOpts);
      }
      if (domain === 'overview' && typeof syncOverviewInPlace === 'function') {
        return syncOverviewInPlace(true, callOpts);
      }
      if (domain === 'tools' && typeof syncToolsBodyInPlace === 'function') {
        return syncToolsBodyInPlace(!!callOpts.animBars, !!callOpts.force, true);
      }
      if (domain === 'detail' && typeof syncDetailInPlace === 'function') {
        return syncDetailInPlace(callOpts.stId);
      }
      if (domain === 'gwPulse' && typeof syncOverviewGwPulseInPlace === 'function') {
        return syncOverviewGwPulseInPlace();
      }
      if (domain === 'gateway' && typeof syncGwUiAll === 'function') {
        return syncGwUiAll();
      }
    }

    function flush(flushOpts) {
      scheduled = false;
      var force = !!(flushOpts && flushOpts.force);
      var keys = Object.keys(dirty);
      if (!keys.length) return 0;
      if (!force && isBusy()) {
        if (dirty.overview && typeof _ovDirty !== 'undefined') _ovDirty = true;
        if (dirty.tools && typeof _toolsDirty !== 'undefined') _toolsDirty = true;
        return 0;
      }
      var ran = 0;
      keys.forEach(function (k) {
        var o = optsByDomain[k];
        delete dirty[k];
        delete optsByDomain[k];
        dispatchDomain(k, o);
        ran++;
      });
      return ran;
    }

    function markDirty(domains, opts) {
      var list = Array.isArray(domains) ? domains : [domains];
      for (var i = 0; i < list.length; i++) {
        var k = String(list[i] || '').trim();
        if (!k) continue;
        dirty[k] = true;
        optsByDomain[k] = Object.assign({}, optsByDomain[k] || {}, opts || {});
      }
      if (!scheduled) {
        scheduled = true;
        scheduleMicrotask(function () { flush(opts && opts.force ? { force: true } : null); });
      }
    }

    function getDirty() {
      return Object.keys(dirty);
    }

    function reset() {
      dirty = Object.create(null);
      optsByDomain = Object.create(null);
      scheduled = false;
    }

    return Object.freeze({
      markDirty: markDirty,
      flush: flush,
      getDirty: getDirty,
      reset: reset
    });
  }

  global.createViewSyncDispatcher = createViewSyncDispatcher;
  global.ViewSync = createViewSyncDispatcher();
})(typeof window !== 'undefined' ? window : globalThis);
