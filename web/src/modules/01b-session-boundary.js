/* ============================================================================
   01b-session-boundary.js — AccountSessionBoundary（ADR-003 会话与凭据深边界）
   统一收口：
   1. 可重入有界同源锁（Origin Lock + reentrantToken + timeoutMs 队列防死锁/防串号）
   2. Cookie / WebStorage 双回执切换（严格 Fail-Closed）
   3. _slotGen 代次 CAS 守卫（拦截迟到回调覆盖已替换账号凭据）
   4. 多账号隔离凭据读写（setCredFor）与严格 rollbackBackup 回滚
   ============================================================================ */
(function (global) {
  'use strict';

  function createSessionBoundary(deps) {
    var d = deps || {};
    var originQueues = Object.create(null);
    var activeOwnerByOrigin = Object.create(null);

    function getOrigin(st) {
      if (typeof d.siteOrigin === 'function') return d.siteOrigin(st);
      if (typeof siteOrigin === 'function') return siteOrigin(st);
      try { return new URL((st && st.siteUrl) || '').origin; } catch (e) { return ''; }
    }

    function readCred(st, acct) {
      if (typeof d.getCredFor === 'function') return d.getCredFor(st, acct);
      if (typeof getCredFor === 'function') return getCredFor(st, acct);
      return null;
    }

    function writeCred(st, cred, acct, opts) {
      if (typeof d.setCredFor === 'function') return !!d.setCredFor(st, cred, acct, opts);
      if (typeof setCredFor === 'function') return !!setCredFor(st, cred, acct, opts);
      if (acct && st && st.activeAcctId && acct.id && acct.id !== st.activeAcctId) return false;
      if (typeof setCred === 'function') return !!setCred(st, cred, opts);
      return false;
    }

    function switchSlot(origin, acctKey) {
      if (typeof d.switchSession === 'function') return Promise.resolve(d.switchSession(origin, acctKey));
      if (typeof switchNativeAcctSession === 'function') return Promise.resolve(switchNativeAcctSession(origin, acctKey));
      return Promise.resolve(true);
    }

    function syncWebStorage(origin, acctKey, cred) {
      if (typeof d.writeWebLs === 'function') return Promise.resolve(d.writeWebLs(origin, acctKey, cred));
      if (typeof hasWebLs === 'function' && !hasWebLs(cred)) return Promise.resolve(true);
      if (typeof webWriteLsNative === 'function') return Promise.resolve(webWriteLsNative(origin, acctKey, cred));
      return Promise.resolve(true);
    }

    function slotGenOf(acct) {
      return Number(acct && acct._slotGen) || 0;
    }

    function isStale(acct, expectedGen) {
      return slotGenOf(acct) !== Number(expectedGen || 0);
    }

    function withOriginLock(origin, opts, fn) {
      if (!origin) return Promise.resolve().then(function () { return fn({ token: 'no-origin', reentered: false }); });
      var o = opts || {};
      if (o.reentrantToken && activeOwnerByOrigin[origin] === o.reentrantToken) {
        return Promise.resolve().then(function () { return fn({ token: o.reentrantToken, reentered: true }); });
      }
      var timeoutMs = (o.timeoutMs && Number(o.timeoutMs) > 0) ? Number(o.timeoutMs) : 45000;
      var token = 'asb_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
      var prev = originQueues[origin] || Promise.resolve();
      var timedOut = false;
      var timer = null;
      var waitP = Promise.race([
        prev.then(function () {}, function () {}),
        new Promise(function (resolve) {
          timer = setTimeout(function () { timedOut = true; resolve(); }, timeoutMs);
        })
      ]);

      var resP = waitP.then(function () {
        if (timer) { clearTimeout(timer); timer = null; }
        if (timedOut) throw new Error('origin_lock_timeout');
        if (typeof o.isAborted === 'function' && o.isAborted()) return { aborted: true };
        activeOwnerByOrigin[origin] = token;
        return Promise.resolve().then(function () {
          return fn({ token: token, reentered: false });
        }).finally(function () {
          if (activeOwnerByOrigin[origin] === token) delete activeOwnerByOrigin[origin];
        });
      });

      /* 队列尾必须同时等 prev 与 resP：超时退出绝不绕过在途持锁者 */
      var tail = prev.then(function () {}, function () {})
        .then(function () { return resP.then(function () {}, function () {}); });
      originQueues[origin] = tail;
      tail.then(function () { if (originQueues[origin] === tail) delete originQueues[origin]; });
      return resP;
    }

    function run(st, acct, opts, task) {
      var o = opts || {};
      var origin = getOrigin(st);
      var acctKey = o.acctKey || ((st && st.id ? st.id : '') + ':' + (acct && acct.id ? acct.id : 'default'));
      var startGen = slotGenOf(acct);
      var requireSlot = o.requireSlot !== false;

      return withOriginLock(origin, { reentrantToken: o.reentrantToken, timeoutMs: o.timeoutMs, isAborted: o.isAborted }, function (lockCtx) {
        if (isStale(acct, startGen)) {
          return { ok: false, stale: true, reason: 'slot_replaced_before_start' };
        }
        var cred = readCred(st, acct);
        var prep = requireSlot
          ? switchSlot(origin, acctKey).then(function (swOk) {
              if (!swOk) return { ok: false, reason: 'session_switch_failed' };
              return syncWebStorage(origin, acctKey, cred).then(function (lsOk) {
                if (!lsOk) return { ok: false, reason: 'web_storage_sync_failed' };
                return { ok: true };
              });
            })
          : Promise.resolve({ ok: true });

        return prep.then(function (pr) {
          if (!pr.ok) return pr;
          if (isStale(acct, startGen)) {
            return { ok: false, stale: true, reason: 'slot_replaced_after_prep' };
          }
          var ctx = {
            origin: origin,
            acctKey: acctKey,
            lockToken: lockCtx.token,
            reentered: !!lockCtx.reentered,
            cred: cred,
            isStale: function () { return isStale(acct, startGen); },
            commitCred: function (nextCred, credOpts) {
              if (isStale(acct, startGen)) return false;
              return writeCred(st, nextCred, acct, credOpts);
            }
          };
          return Promise.resolve().then(function () { return task(ctx); });
        });
      });
    }

    function rollback(st, acct, prevCred, opts) {
      var o = opts || {};
      var origin = getOrigin(st);
      var acctKey = o.acctKey || ((st && st.id ? st.id : '') + ':' + (acct && acct.id ? acct.id : 'default'));
      return withOriginLock(origin, { reentrantToken: o.reentrantToken, timeoutMs: o.timeoutMs }, function () {
        var rbOpts = Object.assign({ rollbackBackup: true, sync: true }, o.credOpts || {});
        if (!writeCred(st, prevCred, acct, rbOpts)) {
          return { ok: false, reason: 'rollback_cred_write_failed' };
        }
        return switchSlot(origin, acctKey).then(function (swOk) {
          if (!swOk) return { ok: false, reason: 'rollback_session_switch_failed' };
          return { ok: true };
        });
      });
    }

    return Object.freeze({
      run: run,
      rollback: rollback,
      withOriginLock: withOriginLock,
      readCred: readCred,
      writeCred: writeCred,
      isStale: isStale
    });
  }

  global.createAccountSessionBoundary = createSessionBoundary;
  global.AccountSessionBoundary = createSessionBoundary();
})(typeof window !== 'undefined' ? window : globalThis);
