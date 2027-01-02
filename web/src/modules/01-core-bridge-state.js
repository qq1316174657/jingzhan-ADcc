  /* ================================================================
     v2.2 数据版主脚本
     分层：原生桥（MuseBridge，缺失时回退浏览器 fetch＋内存存储）
          → 站点清单（localStorage relayStations，凭据只走原生存储）
          → 数据驱动渲染（总览/详情/圆点全由清单生成）
          → 适配器：New API 令牌 / New API 会话 / Sub2API 会话 + 模型列表
          → Web 登录：全站通用，详情页登录按钮打开站点自己的页面，
             登录一次后借登录态读数（登录凭证只存在本机 App 的私有存储里，不会上传）
          → 导航机制（沿用 v2.0）
     ================================================================ */

  /* ---------- 原生桥：页面侧封装 ---------- */
  var APP_VERSION = 'v4.2.2';
  var APP_VERSION_CODE = 4202;
  /* W13：web 会话存活单一判定。token/cookie/refresh 任一有效即真，
     纯 cookie 站认 webHasCookie 标志或原生 cookie 存在。
     不含 cred.token/api keys（那是直连语义，不是 web 会话）。 */
  function hasAnyAuth(st, cred) {
    var _nativeCkCache = hasAnyAuth._ckCache || (hasAnyAuth._ckCache = {});
    cred = cred || {};
    if (cred.sessionOk || cred.webToken || cred.webAccessToken || cred.webRefresh ||
        cred.webRefreshPending || cred.webHasCookie || cred.webSid || cred.cookie || cred.accessToken) return true;
    if (!st || typeof hasNativeOriginCookies !== 'function') return false;
    var key = '';
    try { key = (typeof siteOrigin === 'function' ? siteOrigin(st) : '') + '|' + (typeof acctKeyOf === 'function' ? acctKeyOf(st) : ''); } catch (eK) { typeof diagSwallow === 'function' && diagSwallow('01:hasAnyAuth:key', eK); }
    var now = Date.now();
    var hit = key ? _nativeCkCache[key] : null;
    if (hit && now - hit.at < 800) return hit.val;
    var val = false;
    try { val = !!hasNativeOriginCookies(st); } catch (eC) { typeof diagSwallow === 'function' && diagSwallow('01:hasAnyAuth:cookie', eC); }
    if (key) _nativeCkCache[key] = { at: now, val: val };
    return val;
  }
  function hasSessionCred(cred) { return hasAnyAuth(null, cred); }
  /* CR-1/J-35：桥回执真实形状。Java 三态桥回 JSON 串
     {"ok":bool,"state":"confirmed/failed/unconfirmed","error":..}，
     部分桥只回 {"ok":bool,"error":..}；旧桥回 bool/void。统一解析：
     confirmed 或 ok=true 无 state -> ok；failed 或 ok=false -> fail
     （unconfirmed state 例外）；void/非 JSON -> unconfirmed，绝不假成功。 */
  function parseBridgeReceipt(r) {
    if (r === true) return { ok: true, state: 'confirmed' };
    if (r === false) return { ok: false, state: 'failed' };
    if (r && typeof r === 'object') return (typeof r.ok === 'boolean' || r.state) ? r : null;
    if (typeof r !== 'string' || !r) return null;
    try {
      var o = JSON.parse(r);
      return (o && typeof o === 'object' && (typeof o.ok === 'boolean' || o.state)) ? o : null;
    } catch (eP) { typeof diagSwallow === 'function' && diagSwallow('01:parseBridgeReceipt', eP); return null; }
  }
  function bridgeReceiptState(r) {
    var o = parseBridgeReceipt(r);
    if (!o) return 'unconfirmed';
    if (o.state === 'confirmed') return 'ok';
    if (o.state === 'unconfirmed') return 'unconfirmed';
    if (o.state === 'failed') return 'fail';
    return o.ok === true ? 'ok' : 'fail';
  }
  /* W18：桥回执判定。ok=已确认；fail=明确失败/抛错/桥缺失；
     unconfirmed=旧桥 void 或原生待确认（生物识别/落盘中）。
     误报修复：unconfirmed 只是「等待窗口内没等到回执」，写入可能随后
     完成，绝不能直接当失败弹提醒；调用方须回读核对+重试一次，
     确认失败才弹。Ex 版保留 error/version/versionBefore 供回读与分因。 */
  function bridgeCallReceiptEx(name, args) {
    try {
      var bridge = (typeof MuseBridge !== 'undefined' && MuseBridge) ||
        (typeof window !== 'undefined' && window.MuseBridge) || null;
      if (!bridge || typeof bridge[name] !== 'function') return { state: 'fail', error: 'bridge_missing' };
      var raw = bridge[name].apply(bridge, args || []);
      var o = parseBridgeReceipt(raw) || {};
      return {
        state: bridgeReceiptState(raw),
        error: o.error ? String(o.error) : '',
        version: (o.version != null && isFinite(Number(o.version))) ? Number(o.version) : null,
        versionBefore: (o.versionBefore != null && isFinite(Number(o.versionBefore))) ? Number(o.versionBefore) : null
      };
    } catch (eB) {
      typeof diagSwallow === 'function' && diagSwallow('01:bridgeCallReceipt:' + name, eB);
      return { state: 'fail', error: 'bridge_throw' };
    }
  }
  function bridgeCallReceipt(name, args) { return bridgeCallReceiptEx(name, args).state; }
  /* 原因码细化（日志/文案共用）：原生有独立事件源才区分——
     app_locked（锁检查）/ timeout（等回执超时）/ bridge_missing（桥无此方法）/
     bridge_throw（桥调用抛错）/ commit_failed（commit 返回 false）/
     encrypt_failed（加密失败）/ write_failed（原生明确写失败）/
     unknown（无原因信息，不冒充具体根因）。 */
  function bridgeReceiptReasonCode(receipt) {
    var err = receipt && receipt.error ? String(receipt.error) : '';
    if (err.indexOf('app_locked') >= 0 || err === 'locked') return 'app_locked';
    if (err.indexOf('workspace_gone') >= 0 || err.indexOf('archive_token_invalid') >= 0) return 'workspace_gone';
    if (err.indexOf('disk_full') >= 0 || err.indexOf('no_space') >= 0) return 'disk_full';
    if (err.indexOf('archive_queued') >= 0) return 'queued';
    if (err === 'bridge_missing') return 'bridge_missing';
    if (err === 'bridge_throw') return 'bridge_throw';
    if ((receipt && receipt.state === 'unconfirmed') || err.indexOf('timeout') >= 0) return 'timeout';
    if (err.indexOf('commit_failed') >= 0) return 'commit_failed';
    if (err.indexOf('encrypt') >= 0 || err.indexOf('enc_failed') >= 0) return 'encrypt_failed';
    if (err.indexOf('write_failed') >= 0 || err.indexOf('save_failed') >= 0) return 'write_failed';
    return 'unknown';
  }
  function bridgeReasonText(code) {
    if (code === 'app_locked') return '应用锁锁定，请解锁后重试';
    if (code === 'workspace_gone') return '工作区已删除或已失效';
    if (code === 'disk_full') return '手机存储空间不足，请清理后重试';
    if (code === 'queued') return '保存已排队，等待落盘';
    if (code === 'timeout') return '等待保存回执超时';
    if (code === 'bridge_missing' || code === 'bridge_throw') return '原生桥不可用';
    if (code === 'commit_failed') return '落盘提交失败';
    if (code === 'encrypt_failed') return '加密失败';
    if (code === 'write_failed') return '保存失败';
    return '同步失败';
  }
  /* J-05：凭据加密降级状态。每次进设置页（tools 页/外观与安全）实查原生，
     降级（软件 AES）明示，查不到/锁定不假报正常。 */
  var vaultSecurityState = null;
  function vaultSecurityText(vs) {
    if (!vs || typeof vs !== 'object') return '凭据加密状态未确认（应用锁定或桥不可用）';
    var swN = Number(vs.swRemaining) || 0;
    if (vs.softwareFallback || swN > 0) {
      var since = (Number(vs.sinceMs) > 0 && typeof fmtLocalDate === 'function') ? ' · 自 ' + fmtLocalDate(new Date(Number(vs.sinceMs))) : '';
      return '已降级为应用私有软件 AES-GCM 加密' + (swN > 0 ? '（软件加密残余 ' + swN + ' 条，Keystore 恢复后自动升硬件）' : '') + since;
    }
    if (vs.storageLevel === 'hardware') return '系统 Keystore 硬件加密正常（硬件级）';
    if (vs.storageLevel === 'keystore') return '系统 Keystore 加密正常（软件级 Keystore，非硬件级）';
    /* P1-2: unknown/缺等级绝不假报硬件——KeyInfo 查不到就明示未确认 */
    return '凭据加密等级未确认（系统 Keystore 等级查不到，不假报硬件级）';
  }
  var vaultPending = false;
  function refreshVaultSecurityState() {
    if (vaultPending) return;
    var bridge = window.MuseBridge;
    if (!bridge || typeof bridge.getVaultSecurityStateAsync !== 'function') {
      // 兼容仅提供同步桥的旧宿主。
      try { return applyVaultState(bridge && bridge.getVaultSecurityState ? bridge.getVaultSecurityState() : null); }
      catch (err) { return applyVaultState(null); }
    }
    var id = genUniqueId('vault');
    vaultPending = true;
    var timeout = setTimeout(function () { finish(null); }, 8000);
    function finish(raw) {
      clearTimeout(timeout);
      delete httpCallbacks[id];
      vaultPending = false;
      applyVaultState(raw);
    }
    httpCallbacks[id] = finish;
    try { bridge.getVaultSecurityStateAsync(id); } catch (err) { finish(null); }
  }
  function applyVaultState(raw) {
    var vs = null;
    try {
      var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (parsed && typeof parsed.softwareFallback === 'boolean') vs = parsed;
    } catch (eV) { typeof diagSwallow === 'function' && diagSwallow('01:refreshVaultSecurityState', eV); }
    vaultSecurityState = vs;
    try {
      var el = (typeof document !== 'undefined' && document) ? document.getElementById('vaultSecState') : null;
      if (el) el.textContent = vaultSecurityText(vs);
      var sumEl = (typeof document !== 'undefined' && document) ? document.getElementById('toolsPrefSummary') : null;
      if (sumEl && typeof toolsPrefSummaryText === 'function') sumEl.textContent = toolsPrefSummaryText();
    } catch (eD) { typeof diagSwallow === 'function' && diagSwallow('01:vaultState:dom', eD); }
    return vs;
  }
  /* W01：统一复制链。原生桥 copyToClipboard 优先（JSON 回执 confirmed 才算成功），
     其次 clipboard 带 800ms 超时，最后 execCommand。全失败返回 false。 */
  function copyTextUnified(text) {
    var s = String(text == null ? '' : text);
    function execFallback() {
      try {
        if (typeof document === 'undefined' || !document || !document.createElement || !document.body) return false;
        var ta = document.createElement('textarea');
        ta.value = s;
        ta.style.position = 'fixed'; ta.style.opacity = '0';
        if (ta.setAttribute) ta.setAttribute('readonly', '');
        document.body.appendChild(ta);
        if (ta.select) ta.select();
        var okExec = !!(document.execCommand && document.execCommand('copy'));
        document.body.removeChild(ta);
        return okExec;
      } catch (eX) { typeof diagSwallow === 'function' && diagSwallow('01:copyTextUnified:exec', eX); return false; }
    }
    try {
      var bridge = (typeof MuseBridge !== 'undefined' && MuseBridge) ||
        (typeof window !== 'undefined' && window.MuseBridge) || null;
      if (bridge && typeof bridge.copyToClipboard === 'function') {
        if (bridgeReceiptState(bridge.copyToClipboard(s)) === 'ok') return Promise.resolve(true);
      }
    } catch (eBr) { typeof diagSwallow === 'function' && diagSwallow('01:copyTextUnified:bridge', eBr); }
    var nav = (typeof navigator !== 'undefined' && navigator) || null;
    if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
      return Promise.race([
        nav.clipboard.writeText(s).then(function () { return true; }, function () { return false; }),
        new Promise(function (resolve) { setTimeout(function () { resolve(false); }, 800); })
      ]).then(function (okClip) { return okClip ? true : execFallback(); });
    }
    return Promise.resolve(execFallback());
  }
  /* W47：墓碑判定。fresh 带墓碑且 incoming 代次更旧又带 auth 字段 → 拒绝回填。 */
  function credTombstoneReject(fresh, incoming) {
    if (!fresh || !incoming) return false;
    var tomb = Number(fresh.__authTombstoneGen) || 0;
    if (!tomb) return false;
    if ((Number(incoming.credGen) || 0) >= tomb) return false;
    /* 清除之后新建立的会话（sessionAt 晚于清除时刻）是合法重登，不拒 */
    if (Number(fresh.__authClearedAt) > 0 && Number(incoming.sessionAt) > Number(fresh.__authClearedAt)) return false;
    return !!(incoming.sessionOk || incoming.webToken || incoming.webAccessToken || incoming.webRefresh ||
      incoming.webHasCookie || incoming.webSid || incoming.cookie || incoming.accessToken || incoming.token);
  }
  window.getRustEngineInfo = function () {
    try {
      if (window.MirrorRustCore && typeof window.MirrorRustCore.queryRustEngineInfo === 'function') {
        return window.MirrorRustCore.queryRustEngineInfo();
      }
      if (window.MuseBridge && typeof MuseBridge.getEngineInfo === 'function') {
        var j = JSON.parse(MuseBridge.getEngineInfo());
        if (j && typeof j === 'object') return j;
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:101', e); }
    return { engine: 'java-fallback', phase: 6, version: APP_VERSION };
  };

  var _uidSeq = 0;
  function genUniqueId(prefix) {
    _uidSeq = (_uidSeq + 1) % 1000000;
    return (prefix || 'id') + Date.now().toString(36) + _uidSeq.toString(36) + Math.floor(Math.random() * 1679616).toString(36);
  }
  /* ================= MirrorMotion（120Hz 离线 RK4 WAAPI 物理弹簧） ================= */
  var MirrorMotion = (function () {
    var activeMap = typeof WeakMap === 'function' ? new WeakMap() : null;
    var PRESETS = {
      page: { jelly: [260, 32.5, 1.0], soft: [340, 37.5, 1.0] },
      snap: { jelly: [240, 31.2, 1.0], soft: [320, 36.2, 1.0] },
      flip: { jelly: [210, 29.2, 1.0], soft: [280, 33.8, 1.0] },
      row:  { jelly: [220, 29.8, 1.0], soft: [300, 35.0, 1.0] }
    };
    function isReduced() {
      return !!(typeof reduceMotion !== 'undefined' && reduceMotion && reduceMotion.matches) ||
        (typeof fxMode !== 'undefined' && fxMode === 'simple');
    }
    function stop(el) {
      if (!el || !activeMap) return;
      var prev = activeMap.get(el);
      if (prev) {
        try {
          if (typeof prev.stop === 'function') prev.stop();
          else if (typeof prev.cancel === 'function') prev.cancel();
        } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:mmStop', e); }
        activeMap.delete(el);
      }
    }
    function rk4Step(val, target, vel, k, c, m, dt) {
      var a1 = (-k * (val - target) - c * vel) / m, v1 = vel;
      var a2 = (-k * (val + 0.5 * dt * v1 - target) - c * (vel + 0.5 * dt * a1)) / m, v2 = vel + 0.5 * dt * a1;
      var a3 = (-k * (val + 0.5 * dt * v2 - target) - c * (vel + 0.5 * dt * a2)) / m, v3 = vel + 0.5 * dt * a2;
      var a4 = (-k * (val + dt * v3 - target) - c * (vel + dt * a3)) / m, v4 = vel + dt * a3;
      return [val + (dt / 6) * (v1 + 2 * v2 + 2 * v3 + v4), vel + (dt / 6) * (a1 + 2 * a2 + 2 * a3 + a4)];
    }
    function sampleSpringFrames(fromX, toX, fromY, toY, fromS, toS, vx, vy, stiffness, damping, mass) {
      var dt = 1 / 120, maxSteps = 120, x = fromX, y = fromY, s = fromS;
      var cvx = Math.max(-2400, Math.min(2400, vx || 0));
      var cvy = Math.max(-2400, Math.min(2400, vy || 0));
      var cvs = 0, frames = [], stepCount = 0;
      for (var i = 0; i <= maxSteps; i++) {
        stepCount = i;
        if (i % 2 === 0 || i === maxSteps) {
          var tf = 'translate3d(' + x.toFixed(2) + 'px, ' + y.toFixed(2) + 'px, 0)';
          if (fromS !== toS) tf += ' scale3d(' + s.toFixed(4) + ', ' + s.toFixed(4) + ', 1)';
          frames.push({ transform: tf });
        }
        var nx = rk4Step(x, toX, cvx, stiffness, damping, mass, dt);
        var ny = rk4Step(y, toY, cvy, stiffness, damping, mass, dt);
        var ns = rk4Step(s, toS, cvs, stiffness, damping, mass, dt);
        x = nx[0]; cvx = nx[1]; y = ny[0]; cvy = ny[1]; s = ns[0]; cvs = ns[1];
        if (i > 16 && Math.abs(x - toX) < 0.15 && Math.abs(y - toY) < 0.15 &&
            Math.abs(cvx) < 1.2 && Math.abs(cvy) < 1.2 && Math.abs(s - toS) < 0.0015) break;
      }
      var endTf = 'translate3d(' + toX + 'px, ' + toY + 'px, 0)' + (fromS !== toS ? (' scale3d(' + toS + ', ' + toS + ', 1)') : '');
      frames.push({ transform: endTf });
      return { frames: frames, duration: Math.max(180, Math.round(stepCount * (1000 / 120))) };
    }
    function springSettle(el, opts) {
      if (!el) return null;
      opts = opts || {};
      var fx = opts.fromX || 0, tx = opts.toX || 0, fy = opts.fromY || 0, ty = opts.toY || 0;
      var fs = opts.fromScale != null ? opts.fromScale : 1, ts = opts.toScale != null ? opts.toScale : 1;
      var vx = opts.vx || 0, vy = opts.vy || 0;
      var done = function () {
        if (opts.clearTransform !== false && el.isConnected) {
          el.style.transition = '';
          el.style.transform = '';
        }
        if (typeof opts.onDone === 'function') opts.onDone();
      };
      stop(el);
      if (isReduced()) { done(); return null; }
      var p = PRESETS[opts.preset || 'snap'] || PRESETS.snap;
      var arr = (typeof fxMode !== 'undefined' && fxMode === 'soft') ? p.soft : p.jelly;
      if (typeof el.animate === 'function') {
        var sampled = sampleSpringFrames(fx, tx, fy, ty, fs, ts, vx, vy, arr[0], arr[1], arr[2]);
        try {
          el.style.transition = 'none';
          var wa = el.animate(sampled.frames, { duration: sampled.duration, easing: 'linear', fill: 'none' });
          el.style.transform = '';
          if (activeMap) activeMap.set(el, wa);
          wa.onfinish = function () { if (activeMap && activeMap.get(el) === wa) activeMap.delete(el); done(); };
          wa.oncancel = function () { if (activeMap && activeMap.get(el) === wa) activeMap.delete(el); };
          return wa;
        } catch (eW) { typeof diagSwallow === 'function' && diagSwallow('01:mmWa', eW); }
      }
      done();
      return null;
    }
    function flipY(el, dy, vy) {
      if (!el || Math.abs(dy) < 0.8 || isReduced()) return null;
      return springSettle(el, { fromY: dy, toY: 0, vy: vy || 0, preset: 'flip' });
    }
    function staggerIn(nodes, opts) {
      if (!nodes || !nodes.length || isReduced()) return;
      opts = opts || {};
      var cap = Math.min(nodes.length, opts.cap || 10);
      var step = opts.step || 28, dy = opts.dy || 10, dur = opts.duration || 320;
      for (var i = 0; i < cap; i++) {
        var el = nodes[i];
        if (!el || typeof el.animate !== 'function') continue;
        try {
          el.animate(
            [{ opacity: 0, transform: 'translate3d(0,' + dy + 'px,0) scale(.985)' }, { opacity: 1, transform: 'none' }],
            { duration: dur, delay: i * step, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'backwards' }
          );
        } catch (eS) { typeof diagSwallow === 'function' && diagSwallow('01:mmStagger', eS); }
      }
    }
    return { springSettle: springSettle, flipY: flipY, staggerIn: staggerIn, stop: stop };
  })();
  window.MirrorMotion = MirrorMotion;
  var httpCallbacks = {};
  var cbSeq = 0;
  window.__museHttpResult = function (id, res) {
    var cb = httpCallbacks[id];
    if (cb) { delete httpCallbacks[id]; cb(res || { status: 0, error: 'empty' }); }
  };
  function hasNativeBridge() {
    return !!(window.MuseBridge && typeof MuseBridge.httpFetch === 'function');
  }
  /* 批二·后台冻结竞态：WebView onPause 后 JS 定时器被冻结，原生请求却
     继续跑；回前台时过期的 guard 定时器与排队的 evaluateJavascript
     结果回调赛跑，guard 赢了就把已完成请求误判超时、迟到结果被丢弃，
     批量任务假失败/重复副作用。freezeAwareTimeout 只按「可见时间」
     计时：隐藏期间暂停、回前台按剩余可见预算续跑。原生 onPause/
     onResume 经 __jzSetNativeHidden 通知（document.hidden 在 WebView
     冻结时不一定及时翻转，两路都接）。 */
  /*B2-FREEZE-BEGIN*/
  var _jzNativeHidden = false;
  var _jzFreezeTimers = {};
  var _jzFreezeSeq = 0;
  function _jzIsHidden() {
    return _jzNativeHidden || (typeof document !== 'undefined' && !!document.hidden);
  }
  function freezeAwareTimeout(cb, ms) {
    var id = ++_jzFreezeSeq;
    var st = { remain: Math.max(0, Number(ms) || 0), last: Date.now(), timer: null, done: false };
    function arm() {
      if (st.done || st.timer || _jzIsHidden()) return;
      st.last = Date.now();
      st.timer = setTimeout(function () {
        st.timer = null;
        if (st.done) return;
        if (_jzIsHidden()) return; /* 冻结中误触发：等回前台按剩余续跑 */
        st.done = true;
        delete _jzFreezeTimers[id];
        cb();
      }, st.remain);
    }
    st._pause = function () {
      if (st.timer) {
        clearTimeout(st.timer); st.timer = null;
        st.remain = Math.max(0, st.remain - (Date.now() - st.last));
      }
    };
    st._resume = arm;
    st.cancel = function () {
      st.done = true;
      if (st.timer) { clearTimeout(st.timer); st.timer = null; }
      delete _jzFreezeTimers[id];
    };
    _jzFreezeTimers[id] = st;
    arm();
    return st;
  }
  function _jzFreezeSync() {
    var hidden = _jzIsHidden();
    Object.keys(_jzFreezeTimers).forEach(function (k) {
      var st = _jzFreezeTimers[k];
      if (!st) return;
      if (hidden) st._pause(); else st._resume();
    });
  }
  if (typeof window !== 'undefined') {
    window.__jzSetNativeHidden = function (h) {
      _jzNativeHidden = !!h;
      if (h && window.mirrorPerf) mirrorPerf.stop();
      _jzFreezeSync();
    };
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', _jzFreezeSync);
  }
  /*B2-FREEZE-END*/
  /* 批二·测通/刷新并发超池：原生桥池 20/36 线程，旧形状 14 站×4 钥
     =56 并发探针 + 刷新并行请求全挤进池队列，JS guard 从提交时计时，
     排队时间被算成站点超时→假「不通」。JS 侧信号量把在途原生请求
     压到 28（池上限 36 留余量给聊天/网关），guard 在拿到槽位后才
     起表；排队中被停止的等待者永不下发（防迟到付费/副作用）。 */
  /*B2-SEM-BEGIN*/
  var BRIDGE_MAX_INFLIGHT = 28;
  var _bridgeInflight = 0;
  var _bridgeWaiters = [];
  function _bridgeAbortOf(ctl) {
    return !!(ctl && (ctl.stopped || ctl.aborted));
  }
  function bridgeAcquire(abortCtl) {
    return new Promise(function (resolve) {
      if (_bridgeAbortOf(abortCtl)) { resolve(false); return; }
      if (_bridgeInflight < BRIDGE_MAX_INFLIGHT) { _bridgeInflight++; resolve(true); return; }
      _bridgeWaiters.push({ resolve: resolve, ctl: abortCtl || null });
    });
  }
  function bridgeRelease() {
    while (_bridgeWaiters.length) {
      var w = _bridgeWaiters.shift();
      if (_bridgeAbortOf(w.ctl)) { w.resolve(false); continue; }
      w.resolve(true); /* 槽位直接转交，在途数不变 */
      return;
    }
    if (_bridgeInflight > 0) _bridgeInflight--;
  }
  /*B2-SEM-END*/
  /* 批二·工具/批量后台保活：引用计数式前台服务保活。聊天工具循环
     原有自己的启停（continuousServiceStart/Stop），画图/PK/批量
     刷新签到测通此前切后台即冻结。此处 acquire/release 配对，
     首个 acquire 启动服务、最后一个 release 且无聊天运行才停；
     与聊天循环共用同一服务，停的时候查 getRunningSessionsCount
     （13 模块，运行时 typeof 守卫）防误停聊天保活。 */
  var _taskKeepAliveRefs = 0;
  function taskKeepAliveAcquire(title) {
    _taskKeepAliveRefs++;
    if (_taskKeepAliveRefs === 1 && window.MuseBridge && typeof MuseBridge.continuousServiceStart === 'function') {
      try { MuseBridge.continuousServiceStart(title || '镜站 · 任务运行中', '切到后台也会继续执行', 0); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:370', e); }
    }
  }
  function taskKeepAliveRelease() {
    if (_taskKeepAliveRefs > 0) _taskKeepAliveRefs--;
    if (_taskKeepAliveRefs === 0 && window.MuseBridge && typeof MuseBridge.continuousServiceStop === 'function') {
      var chatRunning = false;
      try { chatRunning = (typeof getRunningSessionsCount === 'function') && getRunningSessionsCount() > 0; } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:377', e); }
      if (!chatRunning) { try { MuseBridge.continuousServiceStop(); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('01:378', e2); } }
    }
  }
  /* 统一 fetch：有原生桥走桥（绕 CORS），没有就用浏览器 fetch（预览/测试用）。
     永远 resolve，失败返回 { ok:false, status:0, text:'', error }。
     bridgeCall('sessionFetch', …) 走原生带登录态请求：原生侧自动附上
     该站登录窗口里保存的登录信息；浏览器回退为 fetch credentials:'include'。 */
  function bridgeCall(fnName, url, opts) {
    opts = opts || {};
    var method = opts.method || 'GET';
    var headers = opts.headers || {};
    var body = opts.body || '';
    /* 超时可参数化：/api/status 这类非关键请求传 timeoutMs: 8000 短超时，
       其余维持 22 秒（v2.2.1） */
    var timeoutMs = opts.timeoutMs || 22000;
    if (hasNativeBridge() && typeof MuseBridge[fnName] === 'function') {
      return bridgeAcquire(opts.abortCtx || opts.runCtx || null).then(function (acquired) {
        if (!acquired) return { ok: false, status: 0, text: '', error: '已停止，未下发', cancelled: true };
        return new Promise(function (resolve) {
        var id = 'cb' + (++cbSeq);
        var _ownerRc = opts.runCtx || null;
        var _settled = false;
        var _finish = function (v) {
          if (_settled) return;
          _settled = true;
          if (requestGroup) {
            requestGroup.done++;
            if (v.status===401 || v.status===403) requestGroup.denied++;
            else if (!v.ok) requestGroup.failed++;
          }
          bridgeRelease();
          resolve(v);
        };
        if (_ownerRc) { if (!Array.isArray(_ownerRc._httpCbIds)) _ownerRc._httpCbIds = []; _ownerRc._httpCbIds.push(id); }
        var useNativeTimeout = (fnName === 'httpFetch' && typeof MuseBridge.httpFetchEx === 'function')
          || (fnName === 'sessionFetch' && typeof MuseBridge.sessionFetchEx2 === 'function')
          || fnName === 'spSessionFetch' || fnName === 'spUserInputPrompt';
        var jsGuardMs = useNativeTimeout ? (timeoutMs + 2500) : timeoutMs;
        /* 批二：guard 只计可见时间（冻结不误判超时），且在信号量
           拿到槽位后才起表（排队不算站点超时） */
        var guardTimer = freezeAwareTimeout(function () {
          if (httpCallbacks[id]) {
            delete httpCallbacks[id];
            if (_ownerRc && Array.isArray(_ownerRc._httpCbIds)) _ownerRc._httpCbIds = _ownerRc._httpCbIds.filter(function (x) { return x !== id; });
            pushLocalDiag('http-timeout', url, 0, fnName + ' 请求超时 (' + timeoutMs + 'ms)', 'WARN');
            /* 批二: webFetch 排队项超时即摘除, 防迟到副作用(签到/注销 POST) */
            if (fnName === 'webFetch' && window.MuseBridge && typeof MuseBridge.offscreenCancel === 'function') {
              try { MuseBridge.offscreenCancel(id); } catch (eCx) { typeof diagSwallow === 'function' && diagSwallow('01:419', eCx); }
            }
            _finish({ ok: false, status: 0, text: '', error: 'timeout' });
          }
        }, jsGuardMs);
        httpCallbacks[id] = function (res) {
          guardTimer.cancel();
          if (_ownerRc && Array.isArray(_ownerRc._httpCbIds)) _ownerRc._httpCbIds = _ownerRc._httpCbIds.filter(function (x) { return x !== id; });
          if (!res || res.status === 0) {
            var errStr = (res && res.error) || 'network error';
            var dnsF = !!(res && res.dnsFail) || /UnknownHostException|Unable to resolve host|DNS_FAIL/i.test(errStr);
            _finish({ ok: false, status: 0, text: '', error: errStr, dnsFail: dnsF });
          } else {
            /* v2.3.3：webFetch 的原生结果附带站点源 localStorage 里用户
               对象原文（userRaw，见 MainActivity 的 webFetch 扫描）——
               透传给 stationFetcher 消费；其他传输不带此字段，恒为空串 */
            /* v2.5.4：回包 HTTP Date 头一并透传（原生 fetchInternal 与
               webFetch 页内文均已附带），供 noteServerDate 按站留存
               服务器时钟信号；旧桥/无头时为空串、无信号 */
            _finish({ ok: res.status >= 200 && res.status < 300, status: res.status, url: res.url || '', text: res.body || '', userRaw: res.userRaw || '', date: res.date || '', truncated: !!res.truncated, sseIncomplete: res.sseIncomplete || '' });
          }
        };
        var requestGroup = window.mirrorPerf ? mirrorPerf.request(url,fnName) : null;
        var submitAt = window.mirrorPerf ? mirrorPerf.begin() : null;
        try {
          if (fnName === 'httpFetch' && typeof MuseBridge.httpFetchEx === 'function') {
            MuseBridge.httpFetchEx(url, method, JSON.stringify(headers), body, timeoutMs, id);
          } else if (fnName === 'sessionFetch' && typeof MuseBridge.sessionFetchEx2 === 'function') {
            MuseBridge.sessionFetchEx2(url, method, JSON.stringify(headers), body, opts.acctKey ? String(opts.acctKey) : '', timeoutMs, id);
          } else if (fnName === 'spSessionFetch') {
            /* Phase2 站型包新桥：占位符+规格交原生，JS 不代注 */
            MuseBridge.spSessionFetch(url, method, JSON.stringify(headers), body,
              opts.acctKey ? String(opts.acctKey) : '',
              JSON.stringify(opts.stationpack || {}), timeoutMs, id);
          } else if (fnName === 'spUserInputPrompt') {
            /* Phase2 userInput 原生 sheet：值只进 vault，回调只报 ok */
            MuseBridge.spUserInputPrompt(String(url || ''),
              String(opts.packId || ''), String(opts.varKey || ''),
              String(opts.label || ''), id);
          } else if (fnName === 'sessionFetch' && opts.acctKey && typeof MuseBridge.sessionFetchEx === 'function') {
            MuseBridge.sessionFetchEx(url, method, JSON.stringify(headers), body, String(opts.acctKey), id);
          } else if (fnName === 'webFetch' && opts.acctKey && typeof MuseBridge.webFetchEx === 'function') {
            MuseBridge.webFetchEx(url, method, JSON.stringify(headers), body, String(opts.acctKey), id);
          } else {
            MuseBridge[fnName](url, method, JSON.stringify(headers), body, id);
          }
        }
        catch (e) {
          guardTimer.cancel();
          delete httpCallbacks[id];
          pushLocalDiag('bridge-err', fnName, 0, '原生桥调用异常: ' + String(e), 'ERR');
          _finish({ ok: false, status: 0, text: '', error: String(e) });
        } finally { if (submitAt !== null) { mirrorPerf.end('bridge',submitAt); mirrorPerf.part('网络提交',submitAt); } }
        });
      });
    }
    if (fnName === 'spSessionFetch') {
      /* 无新桥 fail-closed，绝不回落浏览器 fetch/JS 代注 */
      return Promise.resolve({ ok: false, status: 0, text: '',
        error: 'SP_NO_NATIVE_BRIDGE: 无 spSessionFetch 新桥' });
    }
    var fo = { method: method, headers: headers, body: body ? body : undefined };
    if (fnName === 'sessionFetch' || fnName === 'webFetch') fo.credentials = 'include';
    var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
    var abortTimer = null;
    if (ctl) {
      fo.signal = ctl.signal;
      abortTimer = setTimeout(function () { try { ctl.abort(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:467', e); } }, timeoutMs);
    }
    return fetch(url, fo).then(function (r) {
      var dh = '';
      try { dh = r.headers.get('date') || ''; } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:471', e); }
      return r.text().then(function (t) {
        if (abortTimer) clearTimeout(abortTimer);
        return { ok: r.ok, status: r.status, url: r.url || url, text: t, date: dh };
      });
    }).catch(function (e) {
      if (abortTimer) clearTimeout(abortTimer);
      return { ok: false, status: 0, text: '', error: String(e) };
    });
  }
  function bridgeFetch(url, opts) { return bridgeCall('httpFetch', url, opts); }
  function sessionFetch(url, opts) { return bridgeCall('sessionFetch', url, opts); }
  function spSessionFetch(url, opts) { return bridgeCall('spSessionFetch', url, opts); }
  function spUserInputPrompt(acctKey, packId, varKey, label) {
    return bridgeCall('spUserInputPrompt', acctKey,
      { packId: packId, varKey: varKey, label: label, timeoutMs: 120000 });
  }
  /* 网页内读数（v2.2.3）：原生在一个与登录窗共享登录态的离屏 WebView 里、
     以站点页面自己的身份发请求——登录窗里能读到的，它就能读到。
     无原生桥（浏览器预览）时回退为带凭据 fetch，与 sessionFetch 回退等价。 */
  function webFetch(url, opts) { return bridgeCall('webFetch', url, opts); }
  function hasWebFetch() {
    if (window.MuseBridge && typeof MuseBridge.webFetch === 'function') return true;
    return !hasNativeBridge();
  }
  /* 探针数据：登录完成时登录窗口在站点页内直接读到的接口响应，按站暂存、
     一次性消费；只活在内存里，不进清单持久化 */
  var probeHitsByStation = {};
  /* v2.3.7：累计字段合并补齐用的用户形对象暂存（按站）——来源是
     auth/refresh 回包的 data.user 与 webFetch 顺带回读的 localStorage
     用户对象。只活在内存里：self 缺 used_quota/request_count 时才按序
     咨询（见 fetchNewApi），不进清单持久化、不用它覆盖 self 的任何字段 */
  var mergeUserByStation = {};

  /* ---------- Web 登录窗口（原生全屏打开站点自己的页面） ----------
     登录/签到都在站点页面里由用户本人完成；窗口关回来时原生把
     页面里存着的登录令牌（站点自己存的）回传，页面存进凭据区。 */
  var webCallbacks = {};
  var webSeq = 0;
  window.__webCallbacks = webCallbacks; /* 测试钩子 */
  window.__museWebDone = function (id, res) {
    var cb = webCallbacks[id];
    if (cb) {
      delete webCallbacks[id];
      /* 批一: 原生先暂存后投递, 页面真消费了才 ack 清暂存;
         回调不存在(进程被杀/页面重建)时不 ack, 留给启动认领恢复。 */
      try { if (window.MuseBridge && MuseBridge.ackPendingWebLogin) MuseBridge.ackPendingWebLogin(id); } catch (eAck) { typeof diagSwallow === 'function' && diagSwallow('01:512', eAck); }
      cb(res || { ok: false });
    }
  };
  function hasWebBridge() {
    return !!(window.MuseBridge && typeof MuseBridge.openWeb === 'function');
  }
  /* 打开站点页面：mode='login' 登录（离开登录页自动返回）/ 'browse' 浏览（签到等）。
     无原生桥（浏览器预览）时开新窗口，并等 __museWebDone 回传或窗口关闭。 */
  /* v3.9.36 全站通用批量任务毫秒级中断控制器（解决全部 8 处「停止」按了没反应的问题） */
  var BATCH_ABORTED = '__BATCH_ABORTED__';
  function makeBatchAbort() {
    var ctl = { stopped: false, _fire: null, promise: null, _deadlineTimer: null };
    ctl.promise = new Promise(function (resolve) { ctl._fire = resolve; });
    ctl.clearDeadline = function () {
      if (ctl._deadlineTimer) {
        clearTimeout(ctl._deadlineTimer);
        ctl._deadlineTimer = null;
      }
    };
    ctl.stop = function () {
      ctl.clearDeadline();
      if (ctl.stopped) return;
      ctl.stopped = true;
      if (typeof ctl._fire === 'function') {
        var fn = ctl._fire; ctl._fire = null;
        try { fn(BATCH_ABORTED); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:531', e); }
      }
    };
    ctl.armDeadline = function (ms, onFire) {
      ctl.clearDeadline();
      if (ctl.stopped) return ctl;
      ctl._deadlineTimer = setTimeout(function () {
        ctl._deadlineTimer = null;
        if (ctl.stopped) return;
        if (typeof onFire === 'function') { try { onFire(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:deadline', e); } }
        ctl.stop();
      }, Math.max(0, Number(ms) || 0));
      return ctl;
    };
    ctl.race = function (p) {
      if (ctl.stopped) return Promise.resolve(BATCH_ABORTED);
      return Promise.race([p, ctl.promise]);
    };
    return ctl;
  }
  function cancelAllPendingWebActs() {
    if (typeof cancelQueuedWebActSlots === 'function') {
      try { cancelQueuedWebActSlots(); } catch (eQwa) { typeof diagSwallow === 'function' && diagSwallow('01:543', eQwa); }
    }
    var ks = Object.keys(actCallbacks);
    ks.forEach(function (k) {
      var cb = actCallbacks[k];
      delete actCallbacks[k];
      if (typeof cb === 'function') { try { cb({ cancelled: true }); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:545', e); } }
    });
    if (window.MuseBridge && typeof MuseBridge.webActCancelAll === 'function') {
      try { MuseBridge.webActCancelAll(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:548', e); }
    }
  }
  function otherHttpTasksRunning(exclude) {
    if (exclude !== 'refresh' && (refreshing || anyRefreshOneRunning())) return true;
    if (exclude !== 'checkin' && (ckBatch.running || anyCkSingleRunning() || ckStatBatch.running)) return true;
    if (exclude !== 'conn' && (connBatch.running || anyConnSingleRunning())) return true;
    if (exclude !== 'keys' && keyBatch.running) return true;
    if (exclude !== 'models' && modelsBatch.running) return true;
    if (exclude !== 'relogin' && (reloginBatch.running || reloginDraining)) return true;
    if (exclude !== 'lat' && typeof latBatch !== 'undefined' && latBatch.running) return true;
    return false;
  }
  function cancelNativeActiveOps(opts) {
    opts = opts || {};
    if (opts.webAct !== false) cancelAllPendingWebActs();
    if (opts.http && (opts.force || !otherHttpTasksRunning(opts.exclude)) && window.MuseBridge && typeof MuseBridge.httpCancelAll === 'function') {
      try { MuseBridge.httpCancelAll(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:565', e); }
    }
    if (opts.closeWeb) {
      if (window.MuseBridge && typeof MuseBridge.webCloseActive === 'function') {
        try { MuseBridge.webCloseActive(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:569', e); }
      }
      var wks = Object.keys(webCallbacks);
      wks.forEach(function (k) {
        var fn = webCallbacks[k];
        delete webCallbacks[k];
        if (typeof fn === 'function') { try { fn({ ok: false, cancelled: true }); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:575', e); } }
      });
    }
  }
  function stationSessionOrigins(st) {
    var out = [];
    if (!st) return out;
    function addO(u) {
      var o = originOf(u);
      if (o && out.indexOf(o) < 0) out.push(o);
    }
    addO(st.siteUrl);
    if (st.apiHost) addO(st.apiHost);
    if (st.apiBase) addO(upHttps(st.apiBase));
    if (st.webUrl) addO(st.webUrl);
    return out;
  }
  // 解析复用原生 Rust 实现。回执超时后由现有 JS 解析器兜底，迟到结果自动丢弃。
  function parseRefreshBody(kind, body) {
    return new Promise(function (resolve) {
      var id = genUniqueId('refreshParse');
      var guard = freezeAwareTimeout(function () {
        delete httpCallbacks[id];
        resolve(null);
      }, 3500);
      httpCallbacks[id] = function (data) { guard.cancel(); resolve(data); };
      var mark = window.mirrorPerf ? mirrorPerf.begin() : null;
      try { MuseBridge.parseRefreshAsync(kind, body, id); }
      catch (_) { window.__museHttpResult(id, {}); }
      finally { if (mark !== null) mirrorPerf.part(kind === 'models' ? '目录解析提交' : '余额解析提交', mark); }
    });
  }
  // 批量刷新异步切换 Cookie，使用独立回调 ID，旧宿主继续走原桥。
  async function switchRefreshSession(st, stopped, save) {
    stopped = stopped || function () { return false; };
    if (stopped()) return false;
    if (!window.MuseBridge || typeof MuseBridge[save ? 'acctSessionSaveAsync' : 'acctSessionSwitchAsync'] !== 'function') {
      return save ? saveNativeAcctSession(st) : switchNativeAcctSession(st);
    }
    var ak = acctKeyOf(st), origins = stationSessionOrigins(st);
    for (var i = 0; i < origins.length; i++) {
      if (stopped() || acctKeyOf(st) !== ak) return false;
      var ok = await new Promise(function (resolve) {
        var id = genUniqueId('refreshSession');
        var sessionAt = window.mirrorPerf ? mirrorPerf.begin() : null;
        var guard = freezeAwareTimeout(function () {
          delete httpCallbacks[id];
          resolve(false);
        }, 5500);
        httpCallbacks[id] = function (res) {
          guard.cancel();
          resolve(!!(res && res.ok));
        };
        try {
          if (save) MuseBridge.acctSessionSaveAsync(origins[i], ak, id);
          else MuseBridge.acctSessionSwitchAsync(origins[i], ak, id);
        }
        catch (err) { window.__museHttpResult(id, {ok: false}); }
        finally { if (sessionAt !== null) mirrorPerf.part('会话桥提交',sessionAt); }
      });
      if (!ok) return false;
    }
    return !stopped() && acctKeyOf(st) === ak;
  }
  function switchNativeAcctSession(st) {
    if (!st || !window.MuseBridge || typeof MuseBridge.acctSessionSwitch !== 'function') return true; /* 无桥=无需切换，与 save 回执口径统一 */
    var ak = acctKeyOf(st);
    var okSwitch = true;
    stationSessionOrigins(st).forEach(function (org) {
      try {
        var r = MuseBridge.acctSessionSwitch(org, ak);
        if (r === false) okSwitch = false;
      } catch (e) { okSwitch = false; }
    });
    if (acctKeyOf(st) !== ak) return false;
    if (!okSwitch && typeof pushLocalDiag === 'function') {
      pushLocalDiag('session', st.name || ak, 0, '账号会话切换未确认，已明示降级', 'WARN');
    }
    return okSwitch;
  }
  function saveNativeAcctSession(st) {
    if (!st || !window.MuseBridge || typeof MuseBridge.acctSessionSave !== 'function') return true;
    var ak = acctKeyOf(st);
    var okSave = true;
    stationSessionOrigins(st).forEach(function (org) {
      try {
        if (MuseBridge.acctSessionSave(org, ak) === false) {
          okSave = false;
          diagSwallow('01:acctSessionSave-false', new Error('snapshot save failed'));
        }
      } catch (e) {
        okSave = false;
        typeof diagSwallow === 'function' && diagSwallow('01:612', e);
      }
    });
    return okSave;
  }
  /* v4.0.87：OAuth 登录域（github/linux.do/google）cookie 快照——
     按站账号隔离存原生加密快照（relay_acct_cookies 同口径），
     WebView 存储被清后重登前先恢复，不再直接撞密码页 */
  var _oauthStatusCache = {};
  function invalidateOAuthStatusCache(ak) {
    if (ak) delete _oauthStatusCache[ak];
    else _oauthStatusCache = {};
  }
  function saveOAuthCookieSnapshot(st) {
    if (!st || !window.MuseBridge || typeof MuseBridge.oauthCookieSave !== 'function') return true;
    var ak = acctKeyOf(st);
    invalidateOAuthStatusCache(ak);
    try {
      var r = MuseBridge.oauthCookieSave(ak);
      if (r === false) {
        diagSwallow('01:oauthCookieSave-false', new Error('oauth snapshot save failed'));
        return false;
      }
      return true;
    } catch (e) {
      typeof diagSwallow === 'function' && diagSwallow('01:627', e);
      return false;
    }
  }
  /* W09 回执语义：无桥/无快照=无需恢复返回 true；桥在且恢复失败才 false，
     调用方必须消费 false 并中止原流程明示，不能假装已恢复。 */
  function restoreOAuthCookieSnapshot(st) {
    if (!st || !window.MuseBridge || typeof MuseBridge.oauthCookieRestore !== 'function') return true;
    var ak = acctKeyOf(st);
    invalidateOAuthStatusCache(ak);
    try {
      var r = MuseBridge.oauthCookieRestore(ak);
      if (acctKeyOf(st) !== ak) return false;
      if (r === false && typeof pushLocalDiag === 'function') {
        pushLocalDiag('session', st.name || ak, 0, 'OAuth 快照恢复未确认，登录可能需手动完成', 'WARN');
      }
      return r !== false;
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:restoreOAuthCookieSnapshot', e); return false; }
  }
  /* W09：回执同时记 lastOk，供形状钉住的调用点消费 */
  var _restoreOAuthImpl = restoreOAuthCookieSnapshot;
  restoreOAuthCookieSnapshot = function (st) {
    var r = _restoreOAuthImpl(st);
    restoreOAuthCookieSnapshot.lastOk = r;
    return r;
  };
  function getOAuthCookieStatus(st, opts) {
    var emptySt = { github: false, githubLive: false, githubSaved: false, githubUser: '', linuxdo: false, linuxdoLive: false, linuxdoSaved: false, linuxdoConnect: false };
    if (!window.MuseBridge || typeof MuseBridge.oauthCookieStatus !== 'function') {
      return emptySt;
    }
    var ak = st ? acctKeyOf(st) : '';
    var now = Date.now();
    var hit = _oauthStatusCache[ak];
    if (hit && !(opts && opts.fresh) && (now - hit.at) < 30000) return hit.val;
    if (opts && opts.cachedOnly) return (hit && hit.val) ? hit.val : emptySt;
    try {
      var raw = MuseBridge.oauthCookieStatus(ak);
      var j = parseJsonSafe(raw);
      if (j && typeof j === 'object') {
        _oauthStatusCache[ak] = { at: now, val: j };
        return j;
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:662', e); }
    return emptySt;
  }
  function isLinuxDoReloginMode(st) {
    return !!(st && st.reloginMode === 'linuxdo');
  }
  function isGithubReloginMode(st) {
    if (!st) return false;
    if (st.reloginMode === 'password' || st.reloginMode === 'linuxdo') return false;
    if (st.reloginMode === 'github') return true;
    return !st.hasPw && !!(st.webLogin && (st.reloginCk || isReloginCk(st)));
  }
  function oauthReloginModeOf(st) {
    if (isLinuxDoReloginMode(st)) return 'linuxdo';
    if (isGithubReloginMode(st)) return 'github';
    return 'password';
  }
  /* 重登 provider 显示名单一口径：LinuxDo/密码站不再写死 GitHub；
     未知（auto 待首登识别）如实说第三方账号，不猜。 */
  function ckReloginProviderLabel(st) {
    if (!st) return '第三方账号';
    if (st.reloginMode === 'linuxdo') return 'Linux.do';
    if (st.reloginMode === 'github') return 'GitHub';
    if (st.reloginMode === 'password') return '账号密码';
    /* reloginMode 未落戳时与执行口径一致推断：AgentRouter 内置重登/
       无密码 OAuth 站实际走 GitHub（isGithubReloginMode），有密码材料
       走账号密码；都不沾才如实说第三方账号，不猜。 */
    if (typeof isGithubReloginMode === 'function' && isGithubReloginMode(st)) return 'GitHub';
    if (st.hasPw) return '账号密码';
    return '第三方账号';
  }
  function readBalWithBaseline(st) {
    var b = readLiveBal(st);
    if (b != null) return b;
    if (st && st.lastKnownBal != null && isFinite(Number(st.lastKnownBal))) return Number(st.lastKnownBal);
    return null;
  }
  function applyBalanceDeltaCheckinRecognition(st, newBal, opts) {
    if (!st || newBal == null || !isFinite(Number(newBal))) return 0;
    var nb = Number(newBal);
    if (nb < 0) return 0;
    var prev = (st.lastKnownBal != null && isFinite(Number(st.lastKnownBal))) ? Number(st.lastKnownBal) : null;
    var todayD = typeof stationTodayStr === 'function' ? stationTodayStr(st) : todayStr();
    var recognizedDelta = 0;
    /* P1: 普通刷新余额上涨（充值/退款/补额）绝不认作签到收益；
       只有签到动作本身带 checkinEvidence 的紧窗口调用才可认账落戳。 */
    if (prev != null && opts && opts.checkinEvidence && !opts.skipCheckinMark && !isCheckinDisabled(st) && !checkinToday(st)) {
      var delta = nb - prev;
      if (delta > 0.0001 && (isReloginCk(st) || isVisitCk(st) || isGithubReloginMode(st))) {
        recordCkIncome(st, delta, isReloginCk(st) ? 'relogin' : 'visit');
        st.ckWitnessDay = todayD;
        markCheckinDone(st);
        recognizedDelta = delta;
        st._lastAutoBalDelta = delta;
      }
    }
    /* 本地余额差值消耗追踪：当站点无服务端用量接口时，余额净减少自动累计为今日扣费、累计扣费与扣费次数 */
    var ls = (st.localSpend && typeof st.localSpend === 'object')
      ? Object.assign({}, st.localSpend)
      : { day: todayD, today: 0, total: 0, drops: 0, updatedAt: Date.now() };
    if (ls.day !== todayD) {
      ls.day = todayD;
      ls.today = 0;
    }
    if (prev != null && nb < prev - 0.0001) {
      var spent = Number((prev - nb).toFixed(6));
      if (spent > 0.0001) {
        ls.today = Number(((Number(ls.today) || 0) + spent).toFixed(6));
        ls.total = Number(((Number(ls.total) || 0) + spent).toFixed(6));
        ls.drops = (Number(ls.drops) || 0) + 1;
        ls.updatedAt = Date.now();
        /* 金额严格以站点官网实际消耗为准：本地余额差仅留作 st.localSpend 参考，绝不写入 spendLedger 冒充实扣 */
      }
    }
    st.localSpend = ls;
    st.lastKnownBal = nb;
    st.lastKnownBalAt = Date.now();
    return recognizedDelta;
  }
  function prepareBlankNativeAcctSession(st) {
    if (!st || !window.MuseBridge || typeof MuseBridge.acctSessionPrepareBlank !== 'function') return false;
    var ak = acctKeyOf(st);
    var okBlank = true;
    stationSessionOrigins(st).forEach(function (org) {
      try { if (MuseBridge.acctSessionPrepareBlank(org, ak) === false) okBlank = false; }
      catch (e) { okBlank = false; typeof diagSwallow === 'function' && diagSwallow('01:733', e); }
    });
    if (!okBlank && typeof pushLocalDiag === 'function') pushLocalDiag('session', st.name || ak, 0, 'prepareBlank 未确认，调用方须回退清 live Cookie', 'WARN');
    return okBlank;
  }
  function clearNativeAcctSessionAllOrigins(st, akOverride) {
    if (!st || !window.MuseBridge || typeof MuseBridge.acctSessionClear !== 'function') return;
    var ak = akOverride || acctKeyOf(st);
    stationSessionOrigins(st).forEach(function (org) {
      try { MuseBridge.acctSessionClear(org, ak); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:740', e); }
    });
  }
  /* 所有登录入口纳入同一串行门（04 createWebLoginGate）：可见
     login/autock 与离屏 webLogin/webLoginPw 共用 CookieManager 与
     账号槽，并发会串号/抢 OAuth 活 Cookie。可见入口是用户在场
     操作，manual 绕排队上限但仍串行；browse/keys 不进门。 */
  function openWebNative(url, mode, title, hint, acctKey) {
    if ((mode === 'login' || mode === 'autock') && typeof withWebLoginGate === 'function') {
      /* P4: 用户手动打开内置浏览器时，若后台自动离屏重登正在占门，立即抢占取消后台项让路 */
      if (typeof preemptAutoWebLogin === 'function') {
        try { preemptAutoWebLogin(); } catch (ePre) { typeof diagSwallow === 'function' && diagSwallow('01:preemptWebLogin', ePre); }
      }
      return withWebLoginGate(function () {
        return openWebNativeInner(url, mode, title, hint, acctKey);
      }, { manual: true, tag: acctKey || '',
           onCancel: function () { return { ok: false, cancelled: true }; } });
    }
    return openWebNativeInner(url, mode, title, hint, acctKey);
  }
  function openWebNativeInner(url, mode, title, hint, acctKey) {
    var id = 'wb' + (++webSeq);
    return new Promise(function (resolve) {
      var done = false;
      var webTimer = null;
      var finish = function (res) {
        if (done) return;
        done = true;
        if (webTimer) { clearTimeout(webTimer); webTimer = null; }
        delete webCallbacks[id];
        resolve(res);
      };
      webCallbacks[id] = finish;
      webTimer = setTimeout(function () { finish({ ok: false, timeout: true }); }, 10 * 60 * 1000);
      if (!hasWebBridge()) {
        var w = null;
        try { w = window.open(url, '_blank'); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:759', e); }
        var iv = setInterval(function () {
          if (done) { clearInterval(iv); return; }
          if (w && w.closed) { clearInterval(iv); finish({ ok: false, browser: true }); }
        }, 500);
        return;
      }
      _suppressLockUntil = Date.now() + 8000;
      try {
        var hintStr = hint ? JSON.stringify(hint) : '';
        if (typeof MuseBridge.openWebAcct === 'function') {
          MuseBridge.openWebAcct(url, mode, title || '', hintStr, acctKey || '', id);
        } else if (hint && typeof MuseBridge.openWebEx === 'function') {
          MuseBridge.openWebEx(url, mode, title || '', hintStr, id);
        } else {
          MuseBridge.openWeb(url, mode, title || '', id);
        }
      } catch (e) { _suppressLockUntil = 0; finish({ ok: false }); }
    });
  }

  /* 凭据存储：原生 SharedPreferences 优先 + 进程内写穿透缓存（消除每次渲染重复 JNI+Keystore 解密）；
     浏览器预览回退内存对象（刷新即失，不落 localStorage）。 */
  var memStore = {};
  var _storeRawCache = Object.create(null);
  var _credObjCache = Object.create(null);
  var _storeCacheAt = Object.create(null);
  var _credObjCacheAt = Object.create(null);
  /* ADR-012 CredSnapshotCache */
  var CRED_CACHE_TTL_MS = 60000;
  function storeCacheFresh(k) {
    if (!Object.prototype.hasOwnProperty.call(_storeRawCache, k)) return false;
    if (String(k).indexOf('cred_') !== 0) return true;
    return (Date.now() - (_storeCacheAt[k] || 0)) < CRED_CACHE_TTL_MS;
  }
  var _STORE_MISS = {};
  var Store = {
    get: function (k) {
      if (storeCacheFresh(k)) {
        return _storeRawCache[k];
      }
      if (window.MuseBridge && typeof MuseBridge.storeGet === 'function') {
        try {
          var readAt = window.mirrorPerf ? mirrorPerf.begin() : null;
          try { var v = MuseBridge.storeGet(k); }
          finally { if (readAt !== null) mirrorPerf.part('凭据读取',readAt); }
          var out = (v === undefined ? null : v);
          _storeRawCache[k] = out;
          _storeCacheAt[k] = Date.now();
          delete _credObjCache[k];
          return out;
        } catch (e) {
          try { pushLocalDiag('storage-err', 'storeGet', 0, String(e), 'ERR'); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('01:808', e2); }
          return null;
        }
      }
      return Object.prototype.hasOwnProperty.call(memStore, k) ? memStore[k] : null;
    },
    put: function (k, v) {
      if (typeof clearDiagRedactions === 'function') clearDiagRedactions();
      if (window.MuseBridge && typeof MuseBridge.storePut === 'function') {
        try {
          var readAt = window.mirrorPerf ? mirrorPerf.begin() : null;
          try { var putOk = MuseBridge.storePut(k, v); }
          finally { if (readAt !== null) mirrorPerf.part('普通写入',readAt); }
          if (putOk === false) {
            throw new Error('Keystore 加密存储写入失败（请重试或重启应用）');
          }
          _storeRawCache[k] = String(v);
          _storeCacheAt[k] = Date.now();
          delete _credObjCache[k];
          return;
        } catch (e) {
          try { pushLocalDiag('storage-err', 'storePut', 0, String(e), 'ERR'); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('01:826', e2); }
          throw e;
        }
      }
      memStore[k] = v;
      _storeRawCache[k] = String(v);
      _storeCacheAt[k] = Date.now();
      delete _credObjCache[k];
    },
    putSync: function (k, v) {
      if (typeof clearDiagRedactions === 'function') clearDiagRedactions();
      if (window.MuseBridge && typeof MuseBridge.storePutSync === 'function') {
        try {
          var readAt = window.mirrorPerf ? mirrorPerf.begin() : null;
          try { var putOkS = MuseBridge.storePutSync(k, v); }
          finally { if (readAt !== null) mirrorPerf.part('同步落盘',readAt); }
          if (putOkS === false) {
            throw new Error('Keystore 同步加密存储写入失败（请重试或重启应用）');
          }
          _storeRawCache[k] = String(v);
          _storeCacheAt[k] = Date.now();
          delete _credObjCache[k];
          return;
        } catch (eS) {
          try { pushLocalDiag('storage-err', 'storePutSync', 0, String(eS), 'ERR'); } catch (eS2) { typeof diagSwallow === 'function' && diagSwallow('01:847', eS2); }
          throw eS;
        }
      }
      return Store.put(k, v);
    },
    del: function (k) {
      if (typeof clearDiagRedactions === 'function') clearDiagRedactions();
      if (window.MuseBridge && typeof MuseBridge.storeDel === 'function') {
        try {
          MuseBridge.storeDel(k);
          _storeRawCache[k] = null;
          _storeCacheAt[k] = Date.now();
          delete _credObjCache[k];
          return;
        } catch (e) {
          try { pushLocalDiag('storage-err', 'storeDel', 0, String(e), 'ERR'); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('01:862', e2); }
          throw e;
        }
      }
      delete memStore[k];
      _storeRawCache[k] = null;
      _storeCacheAt[k] = Date.now();
      delete _credObjCache[k];
    },
    /* 流畅度：批量穿桥——冷渲染/刷新时几十个 cred 键一次取回，
       代替逐站 storeGet（每次 JNI+解密）。旧原生无此接口时逐个回退。 */
    getBatch: function (keys) {
      var want = (keys || []).filter(function (k) {
        return k && !storeCacheFresh(k);
      });
      if (!want.length) return;
      if (window.MuseBridge && typeof MuseBridge.storeGetBatch === 'function') {
        try {
          var readAt = window.mirrorPerf ? mirrorPerf.begin() : null;
          var raw = MuseBridge.storeGetBatch(JSON.stringify(want));
          if (readAt !== null) mirrorPerf.end('store',readAt);
          var obj = raw ? JSON.parse(raw) : null;
          if (obj && typeof obj === 'object' && Object.keys(obj).length > 0) {
            var missing = [];
            want.forEach(function (k) {
              if (Object.prototype.hasOwnProperty.call(obj, k)) {
                _storeRawCache[k] = obj[k];
                _storeCacheAt[k] = Date.now();
                delete _credObjCache[k];
              } else missing.push(k);
            });
            // Missing keys are a batch failure, never cached as null.
            missing.forEach(function (k) { Store.get(k); });
            return;
          }
        } catch (e) {
          try { pushLocalDiag('storage-err', 'storeGetBatch', 0, String(e), 'ERR'); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('01:896', e2); }
        }
      }
      want.forEach(function (k) { Store.get(k); });
    },
    getFresh: function (k) {
      delete _storeRawCache[k];
      delete _storeCacheAt[k];
      delete _credObjCache[k];
      return Store.get(k);
    },
    putBatch: function (map) {
      if (typeof clearDiagRedactions === 'function') clearDiagRedactions();
      var keys = Object.keys(map || {});
      if (!keys.length) return true;
      if (window.MuseBridge && typeof MuseBridge.storePutBatch === 'function') {
        try {
          var okB = MuseBridge.storePutBatch(JSON.stringify(map));
          if (okB === false) throw new Error('Keystore 加密存储批量写入失败（请重试或重启应用）');
          keys.forEach(function (k) { _storeRawCache[k] = String(map[k]); _storeCacheAt[k] = Date.now(); delete _credObjCache[k]; });
          return true;
        } catch (e) {
          try { pushLocalDiag('storage-err', 'storePutBatch', 0, String(e), 'ERR'); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('01:917', e2); }
          throw e;
        }
      }
      keys.forEach(function (k) { Store.put(k, map[k]); });
      return true;
    },
    clearCache: function (k) {
      if (typeof clearDiagRedactions === 'function') clearDiagRedactions();
      if (k) {
        delete _storeRawCache[k];
        delete _storeCacheAt[k];
        delete _credObjCache[k];
        delete _credObjCacheAt[k];
      } else {
        _storeRawCache = Object.create(null);
        _storeCacheAt = Object.create(null);
        _credObjCache = Object.create(null);
        _credObjCacheAt = Object.create(null);
      }
    }
  };
  /* 流畅度：渲染前把缺失的 cred 键批量预取（≥4 个才穿桥，少了逐个不亏）。
     锁屏清缓存/后台更新清缓存后，下一次总览/详情渲染只穿一次桥。 */
  function ensureCredCacheWarm(onlyStation) {
    try {
      if (!window.MuseBridge || typeof MuseBridge.storeGet !== 'function') return;
      var missing = [];
      (onlyStation ? [onlyStation] : stations).forEach(function (st) {
        ensureAccounts(st).forEach(function (a) {
          var k = credKeyOf(st, a);
          if (!storeCacheFresh(k)) missing.push(k);
        });
      });
      if (missing.length >= 4) Store.getBatch(missing);
    } catch (eWarm) { typeof diagSwallow === 'function' && diagSwallow('01:951', eWarm); }
  }
  /* ================= v3.7.0 每站多账号核心数据层 =================
     · 主号（id='default'）沿用旧键名 cred_<st.id> 与 pw:<st.id>，100% 零迁移无损；
     · 副号使用 cred_<st.id>__<acct.id> 与 pw:<st.id>__<acct.id>，彻底隔离凭据与加密密码；
     · makeAcctRunner / commitAcctRunner 允许所有批量引擎（刷新/签到/连通/取钥/自动重登）
       对任意非当前账号静默执行并安全落盘，绝不打断用户正在详情页查看的主账号。 */
  var ACCT_FIELDS = [
    'live', 'state', 'models', 'modelsSource', 'modelsPulledAt', 'modelsFilteredDeleted', 'checkin', 'checkinDay', 'ckWitnessDay', 'ckTriggerDiag', 'ckReloginUnconfirmedAt', '_ckLogSeenKey', '_oauthCheckedInDay', '_oauthCheckedInAcct',
    'note', 'seed', 'hasCred', 'hasPw', 'pwUser', 'reloginMode', 'reloginBlock', 'reloginBlockText',
    'reloginBlockDay', 'reloginBlockAt', 'reloginBlockNetSig', 'reloginMultiFallback', 'reloginBackoffUntil', 'reloginBlockCount', 'reloginRiskDay', 'sub2NoRefresh', 'kcStamp', 'appCleanupPending',
    'testModel', 'testModelStale', 'testModelPendingVerify', 'deletedModels', 'chainStale', 'tokenError', 'sessionError', 'lastFail',
    'bgCkSkipReason', 'bgCkSkipText', 'bgCkSkipAt', 'bgReasonCode', 'bgReasonText', 'bgReasonAt', 'bgReasonDay',
    'manualReloginRequired', 'manualReloginRequiredAt', 'expiredAt', 'bgGenApplied', 'sub2NoRefreshAt',
    'pageModePending', 'pageModePendingAt', 'checkinConfirmPending', 'checkinConfirmPendingAt', 'serverDateUntrusted',
    '_lastDroppedCookieProbeAt', 'identityQuarantineSummary', 'quarantineAction', 'credGen', 'lastCkMethod', 'lastOkTransport', '_srvMs', '_srvRecvMs', '_srvFbDay', '_statusAt', 'balAnchor', 'loginCheck', 'lastKnownBal', 'lastKnownBalAt', 'usageDisabled', 'localSpend', 'acctStatus', 'banned', 'banReason', 'banAt'
  ];
  /* 4.2.1-03 首页与工具自定义配置（密度 / 首页模块 / 工具快捷入口置顶与隐藏 / 恢复默认） */
  var UI_CUSTOM_LS = 'jz_ui_custom_v1';
  var DEFAULT_UI_CUSTOM = { density: 'standard', showLiveHero: true, showSearchBar: true, hiddenTools: [], pinnedTools: [] };
  var mirrorUiCustom = Object.assign({}, DEFAULT_UI_CUSTOM);
  (function loadMirrorUiCustom() {
    try {
      var raw = localStorage.getItem(UI_CUSTOM_LS);
      var o = raw ? JSON.parse(raw) : null;
      if (o && typeof o === 'object') {
        if (o.density === 'compact' || o.density === 'standard' || o.density === 'detailed') mirrorUiCustom.density = o.density;
        mirrorUiCustom.showLiveHero = o.showLiveHero !== false;
        mirrorUiCustom.showSearchBar = o.showSearchBar !== false;
        if (Array.isArray(o.hiddenTools)) mirrorUiCustom.hiddenTools = o.hiddenTools.filter(function (x) { return typeof x === 'string'; }).slice(0, 8);
        if (Array.isArray(o.pinnedTools)) mirrorUiCustom.pinnedTools = o.pinnedTools.filter(function (x) { return typeof x === 'string'; }).slice(0, 8);
      }
    } catch (_) { void _; }
  })();
  function applyMirrorUiCustomDom() {
    if (typeof document === 'undefined' || !document.documentElement) return;
    document.documentElement.setAttribute('data-density', mirrorUiCustom.density || 'standard');
    document.documentElement.classList.toggle('hide-live-hero', !mirrorUiCustom.showLiveHero);
    document.documentElement.classList.toggle('hide-ov-search', !mirrorUiCustom.showSearchBar);
  }
  applyMirrorUiCustomDom();
  function saveMirrorUiCustom() {
    try { localStorage.setItem(UI_CUSTOM_LS, JSON.stringify(mirrorUiCustom)); } catch (_) { void _; }
    applyMirrorUiCustomDom();
    if (typeof syncOverviewInPlace === 'function') syncOverviewInPlace(true, { force: true });
    if (typeof syncToolsBodyInPlace === 'function') syncToolsBodyInPlace(false, true);
    if (typeof syncUiCustomPanel === 'function') syncUiCustomPanel();
  }
  function setUiDensity(mode) {
    if (mode !== 'compact' && mode !== 'standard' && mode !== 'detailed') return;
    mirrorUiCustom.density = mode;
    saveMirrorUiCustom();
    if (typeof tipMsg === 'function') tipMsg('已切换列表密度：' + (mode === 'compact' ? '紧凑' : (mode === 'detailed' ? '详细' : '标准')));
  }
  function toggleUiModule(key, on) {
    if (key === 'liveHero') mirrorUiCustom.showLiveHero = !!on;
    else if (key === 'searchBar') mirrorUiCustom.showSearchBar = !!on;
    saveMirrorUiCustom();
  }
  function toggleToolTileHidden(tid) {
    var arr = Array.isArray(mirrorUiCustom.hiddenTools) ? mirrorUiCustom.hiddenTools.slice() : [];
    var idx = arr.indexOf(tid);
    if (idx >= 0) arr.splice(idx, 1);
    else arr.push(tid);
    mirrorUiCustom.hiddenTools = arr;
    saveMirrorUiCustom();
  }
  function toggleToolTilePinned(tid) {
    var arr = Array.isArray(mirrorUiCustom.pinnedTools) ? mirrorUiCustom.pinnedTools.slice() : [];
    var idx = arr.indexOf(tid);
    if (idx >= 0) arr.splice(idx, 1);
    else arr.unshift(tid);
    mirrorUiCustom.pinnedTools = arr;
    saveMirrorUiCustom();
  }
  function resetMirrorUiCustom() {
    mirrorUiCustom = { density: 'standard', showLiveHero: true, showSearchBar: true, hiddenTools: [], pinnedTools: [] };
    saveMirrorUiCustom();
    if (typeof tipMsg === 'function') tipMsg('已恢复首页与工具默认布局');
  }
  function toggleStationStar(stId) {
    var st = typeof byId === 'function' ? byId(stId) : null;
    if (!st) return false;
    st.starred = !st.starred;
    saveStations();
    if (typeof syncOverviewInPlace === 'function') syncOverviewInPlace(true, { force: true });
    if (typeof tipMsg === 'function') tipMsg(st.starred ? ('★ 已收藏 ' + (st.name || st.id)) : ('已取消收藏 ' + (st.name || st.id)));
    return st.starred;
  }
  function syncUiCustomPanel() {
    var dSel = document.getElementById('uiDensitySel');
    if (dSel) dSel.value = mirrorUiCustom.density || 'standard';
    var cbH = document.getElementById('uiShowHeroCb');
    if (cbH) cbH.checked = !!mirrorUiCustom.showLiveHero;
    var cbS = document.getElementById('uiShowSearchCb');
    if (cbS) cbS.checked = !!mirrorUiCustom.showSearchBar;
    if (typeof mirrorDesk !== 'undefined' && mirrorDesk && typeof mirrorDesk.loadAlertPrefs === 'function') {
      var ap = mirrorDesk.loadAlertPrefs();
      var cbSp = document.getElementById('uiAlertSpikeCb');
      if (cbSp) cbSp.checked = !!ap.spikeWarn;
      var cbEx = document.getElementById('uiAlertExpireCb');
      if (cbEx) cbEx.checked = !!ap.expireWarn;
    }
    var tBox = document.getElementById('uiToolsCustomList');
    if (tBox) {
      var defs = [
        { id: 'spFetch', name: '拉取站型包' },
        { id: 'conn', name: '检测连通' },
        { id: 'models', name: '拉取模型' },
        { id: 'keys', name: '获取密钥' }
      ];
      tBox.innerHTML = defs.map(function (d) {
        var hid = mirrorUiCustom.hiddenTools.indexOf(d.id) >= 0;
        var pin = mirrorUiCustom.pinnedTools.indexOf(d.id) >= 0;
        return '<div class="gw-rule-row"><div class="gw-rule-head"><span class="gw-rule-title">' + d.name +
          (pin ? ' · 已置顶' : '') + (hid ? ' · 已隐藏' : '') + '</span></div>' +
          '<div class="perf-ops">' +
            '<button type="button" class="btn btn-ghost" onclick="toggleToolTilePinned(\'' + d.id + '\')">' + (pin ? '取消置顶' : '置顶') + '</button>' +
            '<button type="button" class="btn btn-ghost" onclick="toggleToolTileHidden(\'' + d.id + '\')">' + (hid ? '恢复显示' : '隐藏') + '</button>' +
          '</div></div>';
      }).join('');
    }
  }
  var SHARED_FIELDS = [
    'adapterResolved', 'transportResolved', 'checkinStyle', 'veloera', 'veloeraCk',
    'quotaPerUnit', 'quotaDay', 'dispType', 'usdRate', 'customSymbol', 'customRate',
    'voCurrency', 'probeProtoManual', 'probeShape', 'probeShapeSrc', 'probeDialect', 'probePath', 'probeStream', 'probeCompat', 'probeUa', 'probeCache', 'customHeaders', 'lastOkModel',
    'ckFound', 'ckTriedAt', 'ckAbsentDay', 'ckLearnedStaleAt', 'ckPage', 'ckPageDefault', 'ckSteps', 'ckBtnSelector', 'ckBtnText', 'ckBtnTextSrc', 'ckApi', 'ckNeedVisible', 'ckApiFirst', 'ckDelaySec', 'ckBtnAnchor', 'ckAnchorKwSrc', 'ckBtnRegion', 'ckFramePath', 'ckNeedVisibleSrc', 'ckVisibleFallback',
    'visitCk', 'reloginCk', 'genStyle', 'loginPath', 'checkinDisabled', 'siteCkOffDay', 'siteCkOffReason', 'siteCkOffAt', 'remark',
    'tzOffsetMin', 'ckWindowStart', 'ckWindowEnd',
    'checkinPath', 'pluginCheckinMode', 'pluginCkPage', 'pluginCkApi', 'pluginCheckinPath', 'pluginLoginPath'
  ];
  function credKeyOf(st, acct) {
    if (!st) return 'cred_unknown';
    if (!acct && st._credKey) return st._credKey;
    var aid = (acct && acct.id) ? acct.id : (st.activeAcctId || 'default');
    return aid === 'default' ? ('cred_' + st.id) : ('cred_' + st.id + '__' + aid);
  }
  function vaultKeyOf(st, acct) {
    if (!st) return 'pw:unknown';
    if (!acct && st._vaultKey) return st._vaultKey;
    var aid = (acct && acct.id) ? acct.id : (st.activeAcctId || 'default');
    return aid === 'default' ? ('pw:' + st.id) : ('pw:' + st.id + '__' + aid);
  }
  function acctKeyOf(st, acct) {
    if (!st) return '';
    if (!acct && st._acctKey) return st._acctKey;
    var aid = (acct && acct.id) ? acct.id : (st.activeAcctId || 'default');
    return aid === 'default' ? st.id : (st.id + '__' + aid);
  }
  /* INT-4/R02/R24：前台令牌刷新与后台 Rust 同一把 per-account 锁。
     键 = apiOrigin|acctKey，与 Java bgSyncAccountViaRust 的
     refreshLockKey（apiHost→apiBase→siteUrl origin）逐字一致；
     前台 JS 自刷（Sub2/NewAPI）都走 withNativeRefreshLock，
     不直调 invokeRust('bg_sync_account')——那条路无 write-ahead
     回调，轮换落盘会失败中止，且同步桥会堵 WebView 线程。 */
  function nativeRefreshLockKey(st) {
    if (!st) return '';
    var ak = acctKeyOf(st);
    if (!ak) return '';
    var orig = '';
    try { orig = (st.apiHost && originOf(st.apiHost)) || (st.apiBase && originOf(st.apiBase)) || siteOrigin(st) || ''; }
    catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:nativeRefreshLockKey', e); }
    return orig ? (orig + '|' + ak) : ak;
  }
  /* 返回 {acquired, result}；无原生锁桥（预览环境）acquired=true 直跑，
     有桥但 8s 拿不到锁 acquired=false，调用方按 skip 处理不盲刷。 */
  async function withNativeRefreshLock(st, fn) {
    var lockState = { lost: false }; /* 续租失败置 lost，提交前查它中止 */
    var lockKey = nativeRefreshLockKey(st);
    var hasTokApi = !!(lockKey && window.MuseBridge && typeof MuseBridge.refreshLockAcquireToken === 'function' && typeof MuseBridge.refreshLockReleaseToken === 'function');
    var hasLegacyApi = !!(lockKey && window.MuseBridge && typeof MuseBridge.refreshLockAcquire === 'function');
    if (!hasTokApi && !hasLegacyApi) return { acquired: true, lost: false, result: await fn(lockState) };
    var lockTok = '', acquired = false, lockErr = false;
    try {
      var deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (hasTokApi) {
          var t = String(MuseBridge.refreshLockAcquireToken(lockKey) || '');
          if (t) { lockTok = t; acquired = true; break; }
        } else if (MuseBridge.refreshLockAcquire(lockKey)) { acquired = true; break; }
        await sleepMs(200);
      }
    } catch (eL) { lockErr = true; typeof diagSwallow === 'function' && diagSwallow('01:withNativeRefreshLock:acquire', eL); }
    if (lockErr || !acquired) return { acquired: false, lost: true, result: null };
    var renewTimer = null;
    if (hasTokApi && lockTok && typeof MuseBridge.refreshLockRenewToken === 'function') {
      renewTimer = setInterval(function () {
        try {
          if (MuseBridge.refreshLockRenewToken(lockKey, lockTok, 30000) === false) lockState.lost = true;
        } catch (eRn) { lockState.lost = true; typeof diagSwallow === 'function' && diagSwallow('01:withNativeRefreshLock:renew', eRn); }
      }, 10000);
    }
    try {
      var _lockResult = await fn(lockState);
      return { acquired: true, lost: lockState.lost, lockState: lockState, result: _lockResult };
    } finally {
      if (renewTimer) clearInterval(renewTimer);
      try {
        if (hasTokApi && lockTok) MuseBridge.refreshLockReleaseToken(lockKey, lockTok);
        else if (typeof MuseBridge.refreshLockRelease === 'function') MuseBridge.refreshLockRelease(lockKey);
      } catch (eR) { typeof diagSwallow === 'function' && diagSwallow('01:withNativeRefreshLock:release', eR); }
    }
  }
  var SAFE_ENTITY_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  // 只在单次同步生成总览或工具 HTML 时复用已校验的账号数组，不跨帧、请求或登录切换。
  var overviewAccountPass = null;
  function ensureAccounts(st) {
    if (!st) return [];
    var prior = overviewAccountPass && overviewAccountPass.get(st);
    if (prior && prior.accounts === st.accounts && prior.size === st.accounts.length &&
        prior.active === st.activeAcctId) return prior.accounts;
    if (!SAFE_ENTITY_ID_RE.test(String(st.id || ''))) {
      st.id = genUniqueId('st');
    }
    if (!Array.isArray(st.accounts) || !st.accounts.length) {
      var a0 = { id: 'default', label: '主号', addedAt: st.addedAt || Date.now() };
      ACCT_FIELDS.forEach(function (f) { if (st[f] !== undefined) a0[f] = st[f]; });
      st.accounts = [a0];
      st.activeAcctId = 'default';
    } else {
      var seenAids = Object.create(null);
      for (var ai = 0; ai < st.accounts.length; ai++) {
        var ac = st.accounts[ai];
        if (!ac || typeof ac !== 'object') {
          st.accounts[ai] = { id: genUniqueId('ac'), label: '账号' + (ai + 1), addedAt: Date.now() };
          ac = st.accounts[ai];
        }
        var oldAid = ac.id;
        if (!SAFE_ENTITY_ID_RE.test(String(oldAid || '')) || seenAids[oldAid]) {
          ac.id = genUniqueId('ac');
          if (st.activeAcctId === oldAid) st.activeAcctId = ac.id;
        }
        seenAids[ac.id] = true;
      }
    }
    if (!st.activeAcctId || !st.accounts.some(function (a) { return a.id === st.activeAcctId; })) {
      st.activeAcctId = st.accounts[0].id;
    }
    /* 2026-12-26 reloginMode 账号级迁移：仅首次迁移旧站级模式，不把主号模式污染给后续新建子号。 */
    if (!st._reloginModeMigrated) {
      if (st.reloginMode === 'github' || st.reloginMode === 'linuxdo' || st.reloginMode === 'password') {
        st.accounts.forEach(function (a) { if (!a.reloginMode) a.reloginMode = st.reloginMode; });
      }
      st._reloginModeMigrated = true;
    }
    if (overviewAccountPass) overviewAccountPass.set(st, {
      accounts: st.accounts, size: st.accounts.length, active: st.activeAcctId, synced: false
    });
    return st.accounts;
  }
  function activeAcctOf(st) {
    var list = ensureAccounts(st);
    for (var i = 0; i < list.length; i++) if (list[i].id === st.activeAcctId) return list[i];
    return list[0];
  }
  /* 最终包A：有效模型目录——账号目录优先、站级镜像兜底。拉取写账号、
     详情读站级镜像时两边不一致曾致「拉了不显示」，全站显示统一走此口径 */
  function stationModelsOf(st, acct) {
    if (!st) return [];
    var a = acct || activeAcctOf(st);
    if (a && Array.isArray(a.models) && a.models.length) return a.models;
    // st.models 是活跃账号的镜像。其他账号不得借用其授权目录。
    if (a && !st._isRunner && a.id !== activeAcctOf(st).id) return [];
    if (Array.isArray(st.models) && st.models.length) return st.models;
    if (a && Array.isArray(a.models)) return a.models;
    return Array.isArray(st.models) ? st.models : [];
  }
  function accountTestModel(st, a) {
    return a.testModel || a.lastOkModel ||
      ((st._isRunner || a.id === activeAcctOf(st).id) ? st.lastOkModel : '') || '';
  }
  function acctById(st, aid) {
    var list = ensureAccounts(st);
    for (var i = 0; i < list.length; i++) if (list[i].id === aid) return list[i];
    return list[0];
  }
  function acctByIdExact(st, aid) {
    var list = ensureAccounts(st);
    for (var i = 0; i < list.length; i++) if (list[i].id === aid) return list[i];
    return null;
  }
  function syncActiveToAccount(st) {
    if (!st || st._isRunner) return;
    var a = activeAcctOf(st);
    if (!a) return;
    var pass = overviewAccountPass && overviewAccountPass.get(st);
    if (pass && pass.synced) return;
    ACCT_FIELDS.forEach(function (f) { a[f] = st[f]; });
    if (pass) pass.synced = true;
  }
  function hydrateAccountToStation(st, acct) {
    if (!st || !acct) return;
    ACCT_FIELDS.forEach(function (f) { st[f] = acct[f] !== undefined ? acct[f] : null; });
    if (!st.state) st.state = 'idle';
    if (!st.checkin) st.checkin = 'pending';
    st.hasCred = computeHasCred(st);
  }
  function makeAcctRunner(st, acct) {
    syncActiveToAccount(st);
    var vst = Object.assign({}, st); delete vst.accounts; hydrateAccountToStation(vst, acct);
    if (st.probeCache && typeof st.probeCache === 'object') {
      vst.probeCache = Object.assign({}, st.probeCache);
    }
    var initShared = {}, initAcct = {};
    SHARED_FIELDS.forEach(function (f) { initShared[f] = vst[f]; });
    ACCT_FIELDS.forEach(function (f) { initAcct[f] = vst[f]; });
    vst._initShared = initShared; vst._initAcct = initAcct; vst._initSelVer = Number(acct._selVer) || 0; vst._initSlotGen = Number(acct._slotGen) || 0; vst._initOrigin = siteOrigin(st);
    vst._isRunner = true; vst._parentSt = st; vst._acctRef = acct; vst._acctId = acct.id; vst._acctLabel = acct.label || '主号';
    vst._credKey = credKeyOf(st, acct); vst._vaultKey = vaultKeyOf(st, acct); vst._acctKey = acctKeyOf(st, acct);
    vst.hasCred = computeHasCred(vst); return vst;
  }
  function bumpAcctSlotGen(st, acct) {
    if (!st) return 0;
    var root = st._parentSt || st;
    var target = acct || st._acctRef || (typeof activeAcctOf === 'function' ? activeAcctOf(root) : null);
    if (!target) return 0;
    target._slotGen = (Number(target._slotGen) || 0) + 1;
    return target._slotGen;
  }
  /* 4.1.19-03 站点健康档案：近 30 天脱敏登录故障留痕（仅记时间戳与原因码，不含账号/网址/凭据） */
  var _HEALTH_FAULTS_LS = 'jz_health_login_faults_v1';
  var _healthFaultsCache = null;
  function _loadHealthFaults() {
    if (_healthFaultsCache) return _healthFaultsCache;
    _healthFaultsCache = Object.create(null);
    try {
      var raw = localStorage.getItem(_HEALTH_FAULTS_LS);
      var obj = raw ? JSON.parse(raw) : null;
      var cut = Date.now() - 30 * 86400000;
      if (obj && typeof obj === 'object') {
        Object.keys(obj).forEach(function (k) {
          var arr = Array.isArray(obj[k]) ? obj[k].filter(function (e) { return e && Number(e.at) > cut; }).slice(-40) : [];
          if (arr.length) _healthFaultsCache[k] = arr;
        });
      }
    } catch (eHf) { typeof diagSwallow === 'function' && diagSwallow('01:healthFaultLoad', eHf); }
    return _healthFaultsCache;
  }
  function recordAcctLoginFault(st, reason) {
    if (!st) return;
    var ak = acctKeyOf(st);
    if (!ak) return;
    var store = _loadHealthFaults();
    var arr = store[ak] || (store[ak] = []);
    var now = Date.now(), cut = now - 30 * 86400000;
    var rCode = String(reason || 'unknown').slice(0, 32);
    /* 10 分钟内同账号同原因合并去重，防重试刷爆计数 */
    var last = arr.length ? arr[arr.length - 1] : null;
    if (last && last.reason === rCode && now - Number(last.at) < 10 * 60 * 1000) {
      last.at = now;
      last.n = (Number(last.n) || 1) + 1;
    } else {
      arr.push({ at: now, reason: rCode, n: 1 });
    }
    store[ak] = arr.filter(function (e) { return e && Number(e.at) > cut; }).slice(-40);
    try { localStorage.setItem(_HEALTH_FAULTS_LS, JSON.stringify(store)); } catch (eHfS) { void eHfS; }
  }
  function getAcctLoginFaults30d(st, acct) {
    if (!st) return [];
    var ak = acctKeyOf(st, acct);
    if (!ak) return [];
    var store = _loadHealthFaults();
    var cut = Date.now() - 30 * 86400000;
    return (store[ak] || []).filter(function (e) { return e && Number(e.at) > cut; });
  }
  function clearAcctLoginFaults(st, acct) {
    if (!st) return;
    var ak = acctKeyOf(st, acct);
    if (!ak) return;
    var store = _loadHealthFaults();
    if (store[ak]) {
      delete store[ak];
      try { localStorage.setItem(_HEALTH_FAULTS_LS, JSON.stringify(store)); } catch (_) { void _; }
    }
  }
  /* 4.1.19-03 补强：脱敏近 30 天签到日期留痕（仅存日期串，补齐 0 金额增量的首访/重登签到天数） */
  var _CK_DAYS30_LS = 'jz_ck_days30_v1';
  var _ckDays30Cache = null;
  function _loadCkDays30() {
    if (_ckDays30Cache) return _ckDays30Cache;
    _ckDays30Cache = Object.create(null);
    try {
      var raw = localStorage.getItem(_CK_DAYS30_LS);
      var obj = raw ? JSON.parse(raw) : null;
      if (obj && typeof obj === 'object') {
        Object.keys(obj).forEach(function (k) {
          var arr = Array.isArray(obj[k]) ? obj[k].filter(function (d) { return typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d); }).slice(-45) : [];
          if (arr.length) _ckDays30Cache[k] = arr;
        });
      }
    } catch (_) { void _; }
    return _ckDays30Cache;
  }
  function recordAcctCheckinDay(st, dayStr) {
    if (!st || !dayStr || !/^\d{4}-\d{2}-\d{2}$/.test(String(dayStr))) return;
    var ak = acctKeyOf(st);
    if (!ak) return;
    var store = _loadCkDays30();
    var arr = store[ak] || (store[ak] = []);
    if (arr.indexOf(dayStr) < 0) {
      arr.push(dayStr);
      arr.sort();
      if (arr.length > 45) store[ak] = arr.slice(-45);
      try { localStorage.setItem(_CK_DAYS30_LS, JSON.stringify(store)); } catch (_) { void _; }
    }
  }
  function getAcctCheckinDays30d(st, acct) {
    if (!st) return [];
    var ak = acctKeyOf(st, acct);
    if (!ak) return [];
    var store = _loadCkDays30();
    return Array.isArray(store[ak]) ? store[ak].slice() : [];
  }
  function clearAcctCheckinDays(st, acct) {
    if (!st) return;
    var ak = acctKeyOf(st, acct);
    if (!ak) return;
    var store = _loadCkDays30();
    if (store[ak]) {
      delete store[ak];
      try { localStorage.setItem(_CK_DAYS30_LS, JSON.stringify(store)); } catch (_) { void _; }
    }
  }
  function isRunnerSlotStale(vst) {
    if (!vst || !vst._isRunner || !vst._parentSt || !vst._acctRef) return false;
    var st = vst._parentSt, acct = vst._acctRef;
    if (!byId(st.id) || !acctByIdExact(st, acct.id)) return true;
    if (vst._initOrigin && siteOrigin(st) !== vst._initOrigin) return true;
    if (typeof AccountSessionBoundary !== 'undefined' && AccountSessionBoundary && typeof AccountSessionBoundary.isStale === 'function') {
      return AccountSessionBoundary.isStale(acct, vst._initSlotGen);
    }
    return (Number(acct._slotGen) || 0) !== (Number(vst._initSlotGen) || 0);
  }
  function commitAcctRunner(vst, commitOpts) {
    if (!vst || !vst._isRunner || !vst._parentSt || !vst._acctRef) return false;
    var st = vst._parentSt, acct = vst._acctRef;
    if (!byId(st.id) || !acctByIdExact(st, acct.id)) return false;
    commitOpts = commitOpts || {};
    if (vst._initOrigin && siteOrigin(st) !== vst._initOrigin && !commitOpts.allowOriginChange) return false;
    var _slotChanged = (typeof AccountSessionBoundary !== 'undefined' && AccountSessionBoundary && typeof AccountSessionBoundary.isStale === 'function')
      ? AccountSessionBoundary.isStale(acct, vst._initSlotGen)
      : ((Number(acct._slotGen) || 0) !== (Number(vst._initSlotGen) || 0));
    if (!commitOpts.allowSlotChange && _slotChanged) return false;
    var selChanged = (Number(acct._selVer) || 0) !== (Number(vst._initSelVer) || 0);
    var initS = vst._initShared || null;
    if (!commitOpts.skipShared) {
      SHARED_FIELDS.forEach(function (f) {
        if (vst[f] === undefined) {
          /* R5：runner 内 delete 的共享字段传播删除到父站；父站已被并发改成
             新值（与初始值不同）时不误删 */
          if (initS && initS[f] !== undefined && st[f] === initS[f]) delete st[f];
          return;
        }
        if (f === 'probeCache' && vst.probeCache && typeof vst.probeCache === 'object') {
          st.probeCache = Object.assign({}, (st.probeCache && typeof st.probeCache === 'object') ? st.probeCache : {}, vst.probeCache);
          return;
        }
        if (initS && vst[f] === initS[f]) return;
        st[f] = vst[f];
      });
    }
    var initA = vst._initAcct || null, allowSet = Array.isArray(commitOpts.onlyFields) ? commitOpts.onlyFields : null, denySet = Array.isArray(commitOpts.skipFields) ? commitOpts.skipFields : null;
    ACCT_FIELDS.forEach(function (f) {
      if (allowSet && allowSet.indexOf(f) < 0) return;
      if (denySet && denySet.indexOf(f) >= 0) return;
      if ((f === 'testModel' || f === 'testModelStale' || f === 'testModelPendingVerify') && selChanged && !commitOpts.forceTestModel) return;
      if (!commitOpts.forceAll && initA && vst[f] === initA[f]) return;
      acct[f] = vst[f]; if (st.activeAcctId === acct.id) st[f] = vst[f];
    });
    if (commitOpts.noSave) return true;
    return saveStations(commitOpts.saveNow ? 'now' : true);
  }
  function getCredReadOnly(st, acct) {
    var k = acct !== undefined ? credKeyOf(st, acct) : credKeyOf(st);
    if (Object.prototype.hasOwnProperty.call(_credObjCache, k)
        && (Date.now() - (_credObjCacheAt[k] || 0)) < CRED_CACHE_TTL_MS) return _credObjCache[k];
    try {
      var raw = Store.get(k);
      var obj = raw ? JSON.parse(raw) : null;
      _credObjCache[k] = obj;
      _credObjCacheAt[k] = Date.now();
      return obj;
    } catch (e) { return null; }
  }
  function getCredFor(st, acct) {
    try {
      var raw = Store.get(credKeyOf(st, acct));
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function getCred(st) {
    try {
      var raw = Store.get(credKeyOf(st));
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function getCredFresh(st) {
    try {
      var k = credKeyOf(st);
      var raw = (typeof Store !== 'undefined' && Store && typeof Store.getFresh === 'function')
        ? Store.getFresh(k) : Store.get(k);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  var _AUTH_CRED_FIELDS = [
    'webToken', 'webTokenExp', 'webRefresh', 'webRefreshPending', 'webRefreshPendingAt',
    'webRefreshPendingReason', 'webRefreshQuarantined', 'webRefreshManualRequired',
    'identityMismatchCount', 'identityMismatchSince', 'sub2RefreshFailCount', 'sub2RefreshFailAt',
    'webAccessToken', 'webAccessExp', 'webSid', 'webNoRefresh', 'webNoRefreshAt', 'webNoRefreshOrigin',
    'sessionAt', 'sessionOk', 'webHasCookie', '_loginVerified', 'webUserId', 'webUserEmail', 'webUserName', 'webUserRaw', 'ckSubmittedAt', 'ckSubmittedDay', 'bgExpiredAlertUntil',
    'identityQuarantine', 'sub2NoRefresh', 'sub2NoRefreshAt', 'ckPrecheckUnknownBlockedAt'
  ];
  /* W47：删除路径先立独立墓碑键再删凭据键，旧异步写凭代次被拒 */
  function writeCredTombstone(st, acct) {
    try {
      var key = credKeyOf(st, acct);
      var gen = 0;
      try { var raw = Store.getFresh(key); if (raw) gen = Number(JSON.parse(raw).credGen) || 0; } catch (eG) { typeof diagSwallow === 'function' && diagSwallow('01:writeCredTombstone:gen', eG); }
      var tomb = JSON.stringify({ __authTombstoneGen: gen + 1, __authClearedAt: Date.now(), credGen: gen + 1 });
      if (typeof Store.putSync === 'function') Store.putSync(key + '__tomb', tomb);
      else Store.put(key + '__tomb', tomb);
    } catch (eT) { typeof diagSwallow === 'function' && diagSwallow('01:writeCredTombstone', eT); }
  }
  function setCred(st, cred, opts) {
    return setCredFor(st, cred, null, opts);
  }
  function setCredFor(st, cred, acct, opts) {
    var _ckey = credKeyOf(st, acct);
    try {
      // P1-4 / P0: 仅当鉴权/令牌字段相对最新落盘值发生实质变更时才走同步 commit；
      // opts.clearAuth=true 用于主动退出登录/切站型真清凭据，跳过 fresh 回填防复活旧令牌，并同步推进 credGen 阻断在途后台回写。
      var clearAuth = !!(opts && opts.clearAuth);
      var forceAuth = !!(opts && opts.forceAuth);
      var rollbackBackup = !!(opts && opts.rollbackBackup);
      var useSyncCommit = !!(opts && (opts.sync || opts.clearAuth || opts.rollbackBackup));
      if (cred && typeof cred === 'object') {
        var curGenIn = Number(cred.credGen || 0) || 0;
        var freshGen = 0;
        var fresh = null;
        try {
          var freshRaw = Store.getFresh(_ckey);
          fresh = freshRaw ? JSON.parse(freshRaw) : null;
          /* W47：删账号/删站后凭据键已删，独立墓碑键仍在，旧异步写不得重建 */
          if (!fresh && !clearAuth) {
            var tombRaw = Store.getFresh(_ckey + '__tomb');
            if (tombRaw) fresh = JSON.parse(tombRaw);
          }
        } catch (eFresh) { typeof diagSwallow === 'function' && diagSwallow('01:setCred:fresh', eFresh); }
        if (opts && opts.requireGen != null && ((fresh ? (Number(fresh.credGen) || 0) : 0) !== opts.requireGen)) return false;
        if (fresh && typeof fresh === 'object') {
          freshGen = Number(fresh.credGen || 0) || 0;
          if (!clearAuth && !rollbackBackup) {
            var newerBySession = Number(fresh.sessionAt || 0) > Number(cred.sessionAt || 0);
            var newerByGen = freshGen > curGenIn;
            var expectGen = opts && opts.expectGen != null ? Number(opts.expectGen) : null;
            var forceStale = forceAuth && (newerBySession
              || (expectGen != null && freshGen > expectGen));
            if ((!forceAuth || forceStale) && (newerBySession || newerByGen)) {
              _AUTH_CRED_FIELDS.forEach(function (f) {
                if (Object.prototype.hasOwnProperty.call(fresh, f)) cred[f] = fresh[f];
                else delete cred[f];
              });
            } else {
              // 仅在实际改写了至少一个鉴权/守卫字段时才触发同步 commit，避免无关字段写盘过度同步
              for (var ai = 0; ai < _AUTH_CRED_FIELDS.length; ai++) {
                var af = _AUTH_CRED_FIELDS[ai];
                var hasN = Object.prototype.hasOwnProperty.call(cred, af);
                var hasO = Object.prototype.hasOwnProperty.call(fresh, af);
                if (hasN !== hasO || (hasN && String(cred[af]) !== String(fresh[af]))) {
                  useSyncCommit = true;
                  break;
                }
              }
            }
          }
        } else if (cred.webRefresh || cred.webRefreshPending || cred.webToken || cred.webAccessToken || cred.ckSubmittedAt) {
          useSyncCommit = true;
        }
        cred.credGen = useSyncCommit ? (Math.max(freshGen, curGenIn) + 1) : Math.max(freshGen, curGenIn);
        /* W47 墓碑：清除路径立墓碑；旧异步写（代次更旧且带 auth）auth 字段被剥离，
           只保留非 auth 字段与墓碑本身，防退出/改 origin/删账号后旧令牌复活。
           forceAuth 且 expectGen 不旧于墓碑（刷新轮换）放行。 */
        if (clearAuth || (opts && opts.tombstone)) {
          _AUTH_CRED_FIELDS.forEach(function (f) { if (f !== 'ckSubmittedAt' && f !== 'ckSubmittedDay') delete cred[f]; });
          delete cred.webHasCookie;
          cred.__authTombstoneGen = cred.credGen;
          cred.__authClearedAt = Date.now();
        } else if (rollbackBackup && fresh && Number(fresh.sessionAt || 0) > Number(cred.sessionAt || 0)
            && (fresh.sessionOk || fresh.webHasCookie || fresh.webToken || fresh.webAccessToken || fresh.webRefresh)) {
          /* 回滚窗口内已有更新的成功登录：放弃回滚，保留新会话不被事前备份覆盖 */
          if (typeof pushLocalDiag === 'function') pushLocalDiag('session', (st && st.name) || '', 0, '回滚放弃：已有更新登录会话', 'WARN');
          return false;
        } else if (rollbackBackup) {
          /* 受控重登失败回滚：恢复事前备份凭据并推进代次，摘除本次临时清理立下的墓碑 */
          delete cred.__authTombstoneGen;
          delete cred.__authClearedAt;
        } else if (fresh && credTombstoneReject(fresh, cred) &&
            !(forceAuth && opts && opts.expectGen != null && Number(opts.expectGen) >= (Number(fresh.__authTombstoneGen) || 0))) {
          _AUTH_CRED_FIELDS.forEach(function (f) { if (f !== 'ckSubmittedAt' && f !== 'ckSubmittedDay') delete cred[f]; });
          delete cred.webHasCookie;
          cred.__authTombstoneGen = fresh.__authTombstoneGen;
          cred.__authClearedAt = fresh.__authClearedAt;
          if (typeof pushLocalDiag === 'function') pushLocalDiag('session', (st && st.name) || '', 0, '旧代次凭据写被墓碑拒绝，auth 字段已剥离', 'WARN');
        } else if (fresh && fresh.__authTombstoneGen && !cred.__authTombstoneGen) {
          cred.__authTombstoneGen = fresh.__authTombstoneGen;
          cred.__authClearedAt = fresh.__authClearedAt;
        }
      }
      if (cred && cred.apiKey && !Array.isArray(cred.keys)) {
        cred.keys = [cred.apiKey];
        delete cred.apiKey;
      }
      var _putRes = (useSyncCommit && typeof Store.putSync === 'function')
        ? Store.putSync(_ckey, JSON.stringify(cred))
        : Store.put(_ckey, JSON.stringify(cred));
      if (_putRes === false) throw new Error('凭据同步落盘回执 false');
      return true;
    } catch (e) {
      pushLocalDiag('storage-err', 'setCred:' + (st && st.id ? st.id : ''), 0, '凭据写入失败: ' + String(e), 'ERR');
      if (typeof tipMsg === 'function') tipMsg('凭据加密存储写入失败，请重试', 3200, 'err');
      return false;
    }
  }
  function resolveConnSummary(st, acct, cred) {
    cred = cred || {}; var sum = null;
    if (cred.connSummary && typeof cred.connSummary === 'object') sum = Object.assign({}, cred.connSummary);
    else {
      var lc = lastConnOf(cred); if (!lc) return null;
      if (lc.ok) sum = { ok: true, cat: '连通', reason: '', text: '正常', ms: lc.ms || 0, ua: lc.ua || null, tier: lc.tier, web: !!lc.web, stream: !!lc.stream, model: lc.model || null, respModel: lc.respModel || null, at: lc.at };
      else if (lc.cat === '未检测到密钥') sum = { ok: false, noKey: true, cat: '未检测到密钥', reason: '未检测到密钥', text: '未检测到密钥', at: lc.at };
      else if (lc.cat === '已验存在') sum = { ok: false, existent: true, cat: '已验存在', reason: '探针未通', text: '已验存在 · 探针未通', model: lc.model || null, at: lc.at };
      else if (lc.skipped || lc.cat === '模型自测' || /自测/.test(String(lc.cat || ''))) { var skRs = String(lc.cat || '模型自测').replace(/^不通\s*·\s*/, ''); sum = { ok: false, skipped: true, cat: skRs, reason: skRs, text: skRs, model: lc.model || null, at: lc.at }; }
      else { var rs = String(lc.cat || '接口异常').replace(/^不通 · /, ''); sum = { ok: false, cat: rs, reason: rs, text: '不通 · ' + rs, model: lc.model || null, at: lc.at }; }
    }
    if (sum && sum.ok) {
      var _uLbl = sum.countUnit === 'model' ? '模型' : 'key';
      if (sum.totalKeys > 1 && sum.okCount != null && sum.okCount < sum.totalKeys) {
        sum.text = sum.okCount + '/' + sum.totalKeys + _uLbl;
      } else if (typeof sum.text === 'string' && /^正常\s+(\d+\/\d+)$/.test(sum.text.trim())) {
        sum.text = sum.text.trim().replace(/^正常\s+/, '') + _uLbl;
      }
    }
    if (sum && !sum.ok && !sum.noKey && !sum.staleModel) {
      var _skRaw = String(sum.cat || sum.reason || sum.text || '');
      if (sum.skipped || /模型自测|画图自测|自测/.test(_skRaw)) {
        sum.skipped = true;
        var _skClean = String(sum.text || sum.cat || '模型自测').replace(/^不通\s*·\s*/, '').trim();
        if (!_skClean || _skClean === '模型自测') {
          var _skKi = (sum.model && typeof modelKindOf === 'function') ? modelKindOf(sum.model) : null;
          _skClean = (_skKi && _skKi.kind === 'image') ? '画图模型自测' : ((_skKi && _skKi.label) ? (_skKi.label + '模型自测') : '模型自测');
        }
        sum.cat = _skClean; sum.reason = _skClean; sum.text = _skClean;
      }
    }
    var targetModel = null;
    if (acct && typeof acct === 'object') targetModel = (st && !st._isRunner && st.activeAcctId === acct.id && st.testModel !== undefined) ? (st.testModel || null) : (acct.testModel || null);
    else if (st && st.testModel) targetModel = st.testModel;
    if (targetModel && sum && !sum.noKey && sum.model !== targetModel) {
      sum.staleModel = true; sum.prevOk = !!sum.ok; sum.prevSkipped = !!sum.skipped; sum.ok = false;
      sum.text = sum.model ? ('目标未测（上次 ' + sum.model + ' ' + (sum.prevOk ? '正常' : (sum.prevSkipped ? '自测' : '不通')) + '）') : ('目标 ' + targetModel + ' 未测');
    }
    return sum;
  }
  function connSummaryFor(st, acct) { return resolveConnSummary(st, acct, getCredReadOnly(st, acct) || {}); }
  /* 全站唯一签到状态口径（总览待签栏 / 迷你行 / 详情页 / 工具页今日签到 & 签到状态完全共用） */
  function isAcctUsageDisabled(st, acct) {
    if (!st) return false;
    var a = acct || (typeof activeAcctOf === 'function' ? activeAcctOf(st) : null);
    if (a && typeof a.usageDisabled === 'boolean') return a.usageDisabled;
    return !!st.usageDisabled;
  }
  function toggleAcctUsageDisabled(stId, acctId) {
    var st = byId(stId);
    if (!st) return;
    syncActiveToAccount(st);
    var accts = ensureAccounts(st);
    var target = null;
    for (var i = 0; i < accts.length; i++) {
      if (accts[i] && accts[i].id === (acctId || st.activeAcctId)) { target = accts[i]; break; }
    }
    if (!target) target = activeAcctOf(st);
    if (!target) return;
    target.usageDisabled = !target.usageDisabled;
    if (target.id === st.activeAcctId) st.usageDisabled = !!target.usageDisabled;
    if (target.usageDisabled && typeof connSingles !== 'undefined' && connSingles) {
      var _disAk = acctKeyOf(st, target);
      if (connSingles[_disAk]) {
        try { if (connSingles[_disAk].abort) connSingles[_disAk].abort.stop(); } catch (eDisAb) { typeof diagSwallow === 'function' && diagSwallow('01:1287', eDisAb); }
        if (typeof detailConnProgs !== 'undefined' && detailConnProgs) delete detailConnProgs[_disAk];
        delete connSingles[_disAk];
      }
    }
    saveStations('now');
    if (typeof syncGatewayRoutesNow === 'function') syncGatewayRoutesNow();
    if (typeof syncNativeMetaToAndroid === 'function') syncNativeMetaToAndroid(true);
    if (typeof syncDetailInPlace === 'function') syncDetailInPlace(st.id);
    if (typeof renderAcctSheetList === 'function' && document.getElementById('acctSheet') && document.getElementById('acctSheet').classList.contains('open')) {
      renderAcctSheetList();
    }
    if (typeof renderAll === 'function') renderAll(null);
    doHaptic('tap');
    tipMsg(target.usageDisabled
      ? ('已停用「' + (target.label || '主号') + '」的模型调用与测连通（不影响签到）')
      : ('已恢复启用「' + (target.label || '主号') + '」的模型调用与测连通'));
  }
  function isAcctBanned(st, acct) {
    var a = acct || (st && !st._isRunner && typeof activeAcctOf === 'function' ? activeAcctOf(st) : st);
    if (a && (a.acctStatus === 'banned' || a.reloginBlock === 'banned')) return true;
    if (st && (st.acctStatus === 'banned' || st.reloginBlock === 'banned') && (!acct || acct === st || (st.activeAcctId && acct.id === st.activeAcctId))) return true;
    return false;
  }
  function acctBanReasonOf(st, acct) {
    var a = acct || (st && !st._isRunner && typeof activeAcctOf === 'function' ? activeAcctOf(st) : st);
    var r = (a && a.banReason) || (st && st.banReason) || '';
    return String(r || '').trim();
  }
  function clearBanFields(obj) {
    delete obj.acctStatus;
    delete obj.banReason;
    delete obj.banAt;
    delete obj.reloginBlock;
    delete obj.reloginBlockText;
    delete obj.reloginBlockDay;
    delete obj.reloginBlockAt;
    delete obj.reloginBlockNetSig;
    delete obj.reloginBlockCount;
    delete obj.reloginRiskDay;
  }
  function syncAcctLoginState(st, kind, opts) {
    if (!st) return;
    opts = opts || {};
    var now = Number(opts.at) || Date.now();
    var targetAcct = (!st._isRunner && typeof activeAcctOf === 'function') ? activeAcctOf(st) : null;
    function applyTo(obj) {
      if (!obj) return false;
      /* R6/P2：旧 expired/waf/net 回写不盖更新的 loginCheck 状态 */
      if ((kind === 'expired' || kind === 'waf' || kind === 'net') &&
          obj.loginCheck && Number(obj.loginCheck.at) > now) return false;
      if (kind === 'valid') {
        if (!opts.keepState) obj.state = 'ok';
        obj.sessionError = null;
        if (!opts.keepLastFail) obj.lastFail = null;
        clearBanFields(obj);
        /* CR-4c：登录态实证有效（手动重登成功）清需人工重登标志，不永真 */
        delete obj.manualReloginRequired;
        delete obj.manualReloginRequiredAt;
        var via = opts.via || (obj.lastOkTransport === 'webview' ? '网页会话' : (obj.lastOkTransport === 'token' ? '访问令牌' : '会话直连'));
        obj.loginCheck = { state: 'valid', at: now, via: via, text: opts.text || '登录态有效' };
      } else if (kind === 'banned') {
        var bReason = String(opts.reason || opts.banReason || '').trim();
        var bMsg = bReason ? ('账号已被封禁：' + bReason) : '账号已被封禁';
        obj.acctStatus = 'banned';
        obj.banReason = bReason || '站点提示账号已被封禁';
        obj.banAt = now;
        obj.state = 'error';
        obj.reloginBlock = 'banned';
        obj.reloginBlockText = bMsg;
        obj.reloginBlockDay = todayStr();
        obj.reloginBlockAt = now;
        obj.sessionError = bMsg;
        obj.lastFail = bMsg;
        obj.loginCheck = { state: 'banned', at: now, text: bMsg };
      } else if (kind === 'expired') {
        if (obj.acctStatus !== 'banned') {
          obj.state = 'needlogin';
          obj.sessionError = opts.sessionError || '登录已失效 · 请点击「重新登录」恢复';
          if (opts.lastFail) obj.lastFail = opts.lastFail;
          obj.loginCheck = { state: 'expired', at: now, text: opts.text || '登录已失效' };
        }
      } else if (kind === 'waf') {
        obj.loginCheck = { state: 'waf', at: now, text: opts.text || '人机盾拦截（登录态保留）' };
      } else if (kind === 'congested') {
        obj.loginCheck = { state: 'congested', at: now, text: opts.text || '渠道拥堵/超时，登录态保留（未判失效）' };
      } else if (kind === 'net') {
        obj.loginCheck = { state: 'net', at: now, text: opts.text || '网络/代理异常（未判失效）' };
      } else if (kind === 'clear') {
        obj.loginCheck = null;
        obj.state = 'needlogin';
        obj.sessionError = null;
        obj.lastFail = null;
        clearBanFields(obj);
        delete obj.manualReloginRequired;
        delete obj.manualReloginRequiredAt;
      }
      return true;
    }
    var _appliedMain = applyTo(st);
    if (targetAcct && targetAcct !== st) applyTo(targetAcct);
    if (!opts.skipCred && typeof getCred === 'function' && typeof setCred === 'function') {
      try {
        if (!_appliedMain && kind === 'expired') return;
        var c = getCred(st) || {};
        if (kind === 'valid' && st.webLogin) {
          if (!c.sessionOk) { c.sessionOk = true; if (!c.sessionAt) c.sessionAt = now; setCred(st, c); }
        } else if (kind === 'expired') {
          if (c.sessionOk) { c.sessionOk = false; setCred(st, c); }
        }
      } catch (eSyncC) { typeof diagSwallow === 'function' && diagSwallow('01:1383', eSyncC); }
    }
  }
  function resolveAcctLoginView(st, acct, credOpt) {
    if (!st) return { state: 'none', cls: 'pending', text: '未登录', expired: false };
    var a = acct || (typeof activeAcctOf === 'function' ? activeAcctOf(st) : st);
    var cred = credOpt !== undefined ? credOpt : (typeof getCredReadOnly === 'function' ? (getCredReadOnly(st, a) || {}) : (typeof getCred === 'function' ? (getCred(st) || {}) : {}));
    var ak = typeof acctKeyOf === 'function' ? acctKeyOf(st, a) : (st.id || '');
    var busy = !!(typeof loginCheckingMap !== 'undefined' && loginCheckingMap[ak]);
    // 封禁优先于缓存的密钥或令牌。持有凭据不能证明该账号仍可用。
    if (isAcctBanned(st, a)) {
      var br = acctBanReasonOf(st, a);
      return { state: 'banned', cls: 'err', text: br ? ('已封禁 · ' + br) : '账号已被封禁', expired: false, banned: true };
    }
    var directOnly = !!(cred && callKeysOf(cred).length && !cred.sessionOk && !cred.webToken && !cred.sessionAt);
    if (directOnly) {
      return { state: 'direct', cls: 'ok', text: keysOf(cred).length ? '密钥直连 · 可调用模型' : '令牌直连 · 可调用模型', expired: false };
    }
    if (!st.webLogin) {
      var hasTok = !!(cred && cred.token);
      var hasK = !!(cred && keysOf(cred).length);
      return { state: (hasTok || hasK) ? 'valid' : 'none', cls: (hasTok || hasK) ? 'ok' : 'pending', text: hasTok ? '访问令牌接入' : (hasK ? '仅密钥接入' : '未配置凭据'), expired: false };
    }
    if (busy) return { state: 'checking', cls: 'pending', text: '正在核验登录态…', expired: false };
    var lchk = (a && a.loginCheck) || (a === st ? st.loginCheck : null);
    var stState = (a && a !== st) ? (a.state || 'idle') : ((a && a.state) || st.state || 'idle');
    var blkReason = String((a && a.reloginBlock) || (a === st ? st.reloginBlock : '') || '');
    var isTransientBlk = /^(waf|challenge|timeout|net-error|verify|queue_full|queue_timeout|session_switched)$/.test(blkReason);
    var hasHardBlk = !!(blkReason && !isTransientBlk);
    if (lchk && lchk.at && !hasHardBlk && stState !== 'needlogin') {
      var ltPre = fmtTime(lchk.at);
      if (lchk.state === 'waf') return { state: 'waf', cls: 'warn', text: '人机盾拦截 · ' + ltPre, expired: false };
      if (lchk.state === 'congested') return { state: 'congested', cls: 'warn', text: '渠道拥堵/超时，登录态保留 · ' + ltPre, expired: false };
      if (lchk.state === 'net') return { state: 'net', cls: 'warn', text: '网络/代理超时 · ' + ltPre, expired: false };
    }
    /* 硬规则：若当前账号状态为 needlogin 或存在实质性重登阻断（排除瞬时风控/网络类），一律优先呈现已失效 */
    if ((stState === 'needlogin' || hasHardBlk)
        && !(cred && cred.sessionOk && cred.sessionAt && lchk && lchk.at && Number(cred.sessionAt) > Number(lchk.at) && !hasHardBlk)) {
      var expAt = (lchk && lchk.state === 'expired' && lchk.at) ? (' · ' + fmtTime(lchk.at)) : '';
      return { state: 'expired', cls: 'warn', text: '已失效' + expAt + '（需重登）', expired: true };
    }
    if (blkReason && isTransientBlk) {
      var blkState = (blkReason === 'waf' || blkReason === 'challenge' || blkReason === 'verify') ? 'waf' : 'net';
      var blkTxt = blkState === 'waf' ? '需完成安全/人机验证（登录态保留）' : '重登遇到网络/排队超时（登录态保留）';
      return { state: blkState, cls: 'warn', text: blkTxt, expired: false };
    }
    if (lchk && lchk.at) {
      var lt = fmtTime(lchk.at);
      if (lchk.state === 'waf') return { state: 'waf', cls: 'warn', text: '人机盾拦截 · ' + lt, expired: false };
      if (lchk.state === 'congested') return { state: 'congested', cls: 'warn', text: '渠道拥堵/超时，登录态保留 · ' + lt, expired: false };
      if (lchk.state === 'net') return { state: 'net', cls: 'warn', text: '网络/代理超时 · ' + lt, expired: false };
      if (lchk.state === 'expired') {
        if (!(hasAnyAuth(null, cred) && stState === 'ok')) {
          return { state: 'expired', cls: 'warn', text: '已失效 · ' + lt + '（需重登）', expired: true };
        }
      }
      if (lchk.state === 'valid' && (stState === 'ok' || hasAnyAuth(null, cred))) {
        return { state: 'valid', cls: 'ok', text: '有效 · ' + lt + (lchk.via ? (' · ' + lchk.via) : ''), expired: false };
      }
    }
    if (hasAnyAuth(null, cred)) {
      return { state: 'valid', cls: 'ok', text: '已保存登录态' + (cred.sessionAt ? (' · ' + fmtTime(cred.sessionAt)) : ''), expired: false };
    }
    if (cred && cred.token && cred.userId) {
      return { state: 'valid', cls: 'ok', text: '访问令牌接入', expired: false };
    }
    return { state: 'none', cls: 'pending', text: '未登录', expired: false };
  }
  function isCheckinDisabled(st, acct) {
    if (st && (st.checkinDisabled === true || st.checkin === 'none')) return true;
    var a = acct || (st ? activeAcctOf(st) : null);
    if (a && a.checkin === 'none') return true;
    return false;
  }
  function isSiteCheckinDisabledToday(st) {
    if (!st || isCheckinDisabled(st)) return false;
    var offDay = st.siteCkOffDay;
    if (!offDay || typeof offDay !== 'string') return false;
    var today = (typeof stationTodayStr === 'function') ? stationTodayStr(st, st && st._acctRef) : todayStr();
    return offDay === today;
  }
  function isExplicitSiteDisabledMsg(raw) {
    var s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
    if (!s) return false;
    /* 严禁将账号级不可签/封禁/已签/权限限制误判为站方全局关闭签到 */
    if (/封禁|封号|禁用此账号|禁用该账号|(?:账号|账户)(?:已被?|已)?禁用|用户组|等级不足|权限不足|积分不足|额度不足|余额不足|今日已签|已经签过|已领取|已签到|already\s+(?:checked|claimed|signed)|account\s+(?:is\s+|has\s+been\s+)?(?:banned|disabled|suspended)|user\s+(?:is\s+|has\s+been\s+)?(?:banned|disabled|suspended)|group|permission|level/i.test(s)) {
      return false;
    }
    if (/签到功能(?:已?(?:关闭|禁用|停用)|暂?未(?:开启|开放|启用))|(?:管理员|站方|系统)已?(?:关闭|停用|禁用)签到|签到(?:已(?:关闭|禁用|停用)|暂?未(?:开启|开放|启用))|暂?未(?:开启|启用|开放)签到|不支持签到|暂无签到功能/.test(s)) {
      return true;
    }
    return /\bcheck[-_\s]?in\s+(?:feature\s+)?(?:is\s+|has\s+been\s+)?(?:disabled|not\s+enabled|unavailable|closed|turned\s+off)\b|\bdaily\s+check[-_\s]?in\s+(?:is\s+)?(?:disabled|off|unavailable)\b/i.test(s);
  }
  function markSiteCheckinDisabledBySite(st, reason, dayOverride) {
    if (!st || isCheckinDisabled(st)) return false;
    var day = (dayOverride && /^\d{4}-\d{2}-\d{2}$/.test(String(dayOverride)))
      ? String(dayOverride)
      : ((typeof stationTodayStr === 'function') ? stationTodayStr(st, st && st._acctRef) : todayStr());
    var cleanReason = String(reason || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
    var changed = (st.siteCkOffDay !== day) || (cleanReason && st.siteCkOffReason !== cleanReason);
    st.siteCkOffDay = day;
    st.siteCkOffReason = cleanReason || '站方未开启签到';
    st.siteCkOffAt = Date.now();
    if (typeof ckClearSubmitGuard === 'function') {
      try { ckClearSubmitGuard(st); } catch (eCgOff) { typeof diagSwallow === 'function' && diagSwallow('01:siteOffClearGuard', eCgOff); }
    }
    return changed;
  }
  function clearSiteCheckinDisabledBySite(st) {
    if (!st) return false;
    var had = !!(st.siteCkOffDay || st.siteCkOffReason || st.siteCkOffAt);
    delete st.siteCkOffDay;
    delete st.siteCkOffReason;
    delete st.siteCkOffAt;
    return had;
  }
  function ckSiteDisabledResult(reason) {
    var clean = String(reason || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
    return {
      kind: 'site_disabled',
      notSubmitted: true,
      siteLevel: true,
      reason: 'checkin_disabled_by_site',
      detail: clean || '站方未开启签到',
      text: clean ? ('站方已关闭签到 · ' + clean) : '站方已关闭签到（今日自动跳过）'
    };
  }
  function isUserManualCheckinPage(st) {
    if (!st) return false;
    var customPage = !!(st.ckPage && !st.ckPageDefault);
    var manualBtn = !!(st.ckBtnText && st.ckBtnTextSrc !== 'learned');
    var manualSel = !!(st.ckBtnSelector && st.ckBtnTextSrc !== 'learned');
    var hasSteps = (typeof hasCkSteps === 'function') && hasCkSteps(st);
    var hasAnchor = (typeof normalizeCkAnchor === 'function') && !!normalizeCkAnchor(st.ckBtnAnchor);
    var hasRegion = (typeof normalizeCkRegion === 'function') && !!normalizeCkRegion(st.ckBtnRegion);
    return !!(customPage || manualBtn || manualSel || hasSteps || hasAnchor || hasRegion);
  }
  window.isSiteCheckinDisabledToday = isSiteCheckinDisabledToday;
  window.isExplicitSiteDisabledMsg = isExplicitSiteDisabledMsg;
  window.markSiteCheckinDisabledBySite = markSiteCheckinDisabledBySite;
  window.clearSiteCheckinDisabledBySite = clearSiteCheckinDisabledBySite;
  window.ckSiteDisabledResult = ckSiteDisabledResult;
  window.isUserManualCheckinPage = isUserManualCheckinPage;
  function normalizeRemark(val) {
    return String(val == null ? '' : val).replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 120);
  }
  function setStationCheckinDisabled(id, disabled, silent) {
    var st = byId(id);
    if (!st) return false;
    syncActiveToAccount(st);
    var dis = !!disabled;
    st.checkinDisabled = dis;
    if (dis) {
      st.checkin = 'none';
      delete st.ckTriggerDiag;
      clearStaleCkBatchEntry(st);
      ensureAccounts(st).forEach(function (a) {
        a.checkin = 'none';
        delete a.ckTriggerDiag;
        if (typeof ckBatch !== 'undefined' && ckBatch && ckBatch.per) {
          delete ckBatch.per[acctKeyOf(st, a)];
        }
      });
    } else {
      clearSiteCheckinDisabledBySite(st);
      var nextState = stationConnected(st) ? 'todo' : 'pending';
      if (st.checkin === 'none' || !st.checkin) st.checkin = nextState;
      ensureAccounts(st).forEach(function (a) {
        if (a.checkin === 'none' || !a.checkin) a.checkin = acctConnected(st, a) ? 'todo' : 'pending';
      });
    }
    hydrateAccountToStation(st, activeAcctOf(st));
    saveStations('now');
    if (typeof recomputeDailySummary === 'function') {
      try { recomputeDailySummary(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:1471', e); }
    }
    if (typeof syncCkTriggerViews === 'function') syncCkTriggerViews(st.id);
    if (!silent) tipMsg(dis ? (st.name + ' · 已关闭签到，不再参与签到与检测') : (st.name + ' · 已重新开启签到'), 0, dis ? 'info' : 'ok');
    return true;
  }
  var _detHdrPresetOpen = false;
  var DET_HEADER_PRESETS = [
    { name: 'Claude CLI', desc: '模拟 Claude Code 官方客户端', headers: { 'User-Agent': 'claude-cli/2.1.358 (external, cli)', 'anthropic-version': '2023-06-01' } },
    { name: 'Codex CLI', desc: '模拟 Codex CLI 客户端', headers: { 'User-Agent': 'codex_cli_rs/0.180.0 (Linux 6.6.0; aarch64) xterm-256color', 'originator': 'codex_cli_rs' } },
    { name: 'OpenCode', desc: '模拟 OpenCode 客户端', headers: { 'User-Agent': 'opencode/2.6.7', 'HTTP-Referer': 'https://opencode.ai', 'X-Title': 'opencode' } },
    { name: 'Roo Code', desc: '模拟 Roo Code 客户端', headers: { 'User-Agent': 'RooCode/3.0', 'HTTP-Referer': 'https://roocode.com', 'X-Title': 'Roo Code' } },
    { name: 'Cline', desc: '模拟 Cline 客户端', headers: { 'User-Agent': 'Cline/3.0', 'HTTP-Referer': 'https://cline.bot', 'X-Title': 'Cline' } },
    { name: 'Cherry Studio', desc: '模拟 Cherry Studio 桌面端', headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) CherryStudio/2.2.12 Chrome/134.0.6998.179 Electron/35.1.5 Safari/537.36', 'HTTP-Referer': 'https://cherry-ai.com', 'X-Title': 'Cherry Studio' } },
    { name: 'Chrome 桌面 UA', desc: '常规浏览器 User-Agent', headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' } }
  ];
  function formatDetailHeadersJson(st) {
    var h = (st && st.customHeaders && typeof sanitizeCustomHeaders === 'function') ? sanitizeCustomHeaders(st.customHeaders) : (st && st.customHeaders);
    if (!h || typeof h !== 'object' || !Object.keys(h).length) return '';
    try { return JSON.stringify(h, null, 2); } catch (e) { return ''; }
  }
  function buildDetailHeaderPresetsHtml(stId) {
    var html = '';
    DET_HEADER_PRESETS.forEach(function (p, idx) {
      var kvPreview = Object.keys(p.headers).map(function (k) { return k + ': ' + p.headers[k]; }).join(' · ');
      html += '<button type="button" class="det-hdr-preset-item" onclick="applyDetailHeaderPreset(\'' + escJs(stId) + '\',' + idx + ')">' +
        '<span class="det-hdr-preset-top"><span class="det-hdr-preset-name">' + esc(p.name) + '</span><span class="det-hdr-preset-desc">' + esc(p.desc) + '</span></span>' +
        '<span class="det-hdr-preset-kv mono">' + esc(kvPreview) + '</span>' +
      '</button>';
    });
    return html;
  }
  function toggleDetailHeaderPresets(stId, forceState) {
    _detHdrPresetOpen = (typeof forceState === 'boolean') ? forceState : !_detHdrPresetOpen;
    doHaptic('tick');
    var panel = document.getElementById('detHdrPresetPanel');
    var btn = document.getElementById('detHdrPresetBtn');
    if (panel) panel.classList.toggle('show', _detHdrPresetOpen);
    if (btn) {
      btn.classList.toggle('on', _detHdrPresetOpen);
      btn.textContent = _detHdrPresetOpen ? '预设 ▴' : '预设 ▾';
    }
  }
  function applyDetailHeaderPreset(stId, idx) {
    var st = byId(stId);
    var preset = DET_HEADER_PRESETS[idx];
    if (!st || !preset) return;
    var inp = document.getElementById('detCustomHeadersInp');
    var merged = {};
    var curRaw = inp ? inp.value.trim() : formatDetailHeadersJson(st);
    if (curRaw) {
      try {
        var parsed = JSON.parse(curRaw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) merged = parsed;
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:1525', e); }
    }
    Object.keys(preset.headers).forEach(function (k) { merged[k] = preset.headers[k]; });
    var clean = (typeof sanitizeCustomHeaders === 'function') ? sanitizeCustomHeaders(merged) : merged;
    var txt = clean && Object.keys(clean).length ? JSON.stringify(clean, null, 2) : '';
    if (inp) inp.value = txt;
    st.customHeaders = (clean && Object.keys(clean).length) ? clean : null;
    if (!st.customHeaders) delete st.customHeaders;
    saveStations('now');
    if (typeof scheduleGatewayRouteSync === 'function') scheduleGatewayRouteSync();
    _detHdrPresetOpen = false;
    toggleDetailHeaderPresets(stId, false);
    doHaptic('tick');
    tipMsg('已填入「' + preset.name + '」请求头 · 可直接点底部「检测连通」测试');
  }
  function saveDetailCustomHeaders(stId, silent) {
    var st = byId(stId);
    var inp = document.getElementById('detCustomHeadersInp');
    if (!st || !inp) return false;
    var raw = String(inp.value || '').trim();
    if (!raw) {
      return clearDetailCustomHeaders(stId, silent);
    }
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        if (!silent) tipMsg('自定义请求头必须是 JSON 对象，例如 {"User-Agent":"..."}', 3200, 'warn');
        return false;
      }
      var clean = (typeof sanitizeCustomHeaders === 'function') ? sanitizeCustomHeaders(parsed) : parsed;
      if (clean && Object.keys(clean).length) {
        if (typeof splitAndStoreStationCustomHeaders === 'function') {
          splitAndStoreStationCustomHeaders(st, clean);
          if (st._hdrVaultClearFailed) {
            delete st._hdrVaultClearFailed;
            if (!silent) tipMsg('更新安全区请求头失败，请解锁后重试', 3200, 'err');
            return false;
          }
          if (!st.customHeaders) delete st.customHeaders;
        } else {
          st.customHeaders = clean;
        }
        var mergedDisp = (typeof getMergedStationCustomHeaders === 'function') ? getMergedStationCustomHeaders(st) : st.customHeaders;
        inp.value = mergedDisp ? JSON.stringify(mergedDisp, null, 2) : '';
      } else {
        return clearDetailCustomHeaders(stId, silent);
      }
      saveStations('now');
      if (typeof scheduleGatewayRouteSync === 'function') scheduleGatewayRouteSync();
      doHaptic('tick');
      if (!silent) tipMsg('已保存自定义请求头');
      return true;
    } catch (e) {
      if (!silent) tipMsg('JSON 格式有误，请检查引号和逗号', 3200, 'warn');
      return false;
    }
  }
  function clearDetailCustomHeaders(stId, silent) {
    var st = byId(stId);
    if (!st) return false;
    var inp = document.getElementById('detCustomHeadersInp');
    if (typeof splitAndStoreStationCustomHeaders === 'function') {
      splitAndStoreStationCustomHeaders(st, null);
      if (st._hdrVaultClearFailed) {
        delete st._hdrVaultClearFailed;
        if (!silent) { doHaptic('warn'); tipMsg('清空原生安全区敏感请求头失败，请先解锁后重试', 3400, 'err'); }
        return false;
      }
    } else if (st.id && window.MuseBridge && typeof MuseBridge.deleteStationSensitiveHeaders === 'function') {
      var delRes = false;
      try { delRes = MuseBridge.deleteStationSensitiveHeaders(st.id) !== false; } catch (eClrH) { delRes = false; diagSwallow('01:clearHdr', eClrH); }
      if (!delRes) {
        if (!silent) { doHaptic('warn'); tipMsg('清空原生安全区敏感请求头失败，请先解锁后重试', 3400, 'err'); }
        return false;
      }
    }
    if (typeof invalidateStationSensHeadersCache === 'function') invalidateStationSensHeadersCache(st.id);
    if (inp) inp.value = '';
    delete st.customHeaders;
    st.hasSensitiveHeaders = false;
    saveStations('now');
    if (typeof scheduleGatewayRouteSync === 'function') scheduleGatewayRouteSync();
    doHaptic('tick');
    if (!silent) tipMsg('已清空自定义请求头');
    return true;
  }
  var REMARK_TAGS_LS = 'relayRemarkTagsV1';
  var DEFAULT_REMARK_TAGS = ['赠送：', '充值：', '活动：', '公益', '限速'];
  var _remarkTagEditMode = false;
  var _remarkTagAddOpen = false;
  var _remarkTagsCache = null;
  function getRemarkQuickTags() {
    if (_remarkTagsCache) return _remarkTagsCache.slice();
    try {
      var raw = localStorage.getItem(REMARK_TAGS_LS);
      if (raw !== null) {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          _remarkTagsCache = arr.map(function (x) { return String(x || '').trim().slice(0, 16); }).filter(Boolean).slice(0, 20);
          return _remarkTagsCache.slice();
        }
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:1602', e); }
    _remarkTagsCache = DEFAULT_REMARK_TAGS.slice();
    return _remarkTagsCache.slice();
  }
  function saveRemarkQuickTags(list) {
    var clean = [];
    var seen = {};
    (Array.isArray(list) ? list : []).forEach(function (x) {
      var s = String(x || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 16);
      if (!s) return;
      var k = s.replace(/[：:]+$/, '').toLowerCase();
      if (!k || seen[k]) return;
      seen[k] = true;
      clean.push(s);
    });
    clean = clean.slice(0, 20);
    _remarkTagsCache = clean.slice();
    try { localStorage.setItem(REMARK_TAGS_LS, JSON.stringify(clean)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:1617', e); }
    return clean;
  }
  function remarkTagDisplayLabel(tagText) {
    var s = String(tagText || '').trim().replace(/[：:]+$/, '');
    return s || String(tagText || '').trim();
  }
  function buildRemarkTagsInnerHtml(stId) {
    var tags = getRemarkQuickTags();
    var html = '';
    if (!tags.length) {
      html += '<span class="det-remark-empty">暂无快捷标签，点右上角「＋添加」自定义</span>';
    } else {
      tags.forEach(function (tg, idx) {
        var lbl = remarkTagDisplayLabel(tg);
        if (_remarkTagEditMode) {
          html += '<span class="det-remark-chip-wrap">' +
            '<button type="button" class="det-remark-chip editing" onclick="appendStationRemarkTag(\'' + escJs(stId) + '\',\'' + escJs(tg) + '\')">' + esc('+' + lbl) + '</button>' +
            '<button type="button" class="det-remark-del" aria-label="删除标签 ' + esc(lbl) + '" onclick="event.stopPropagation();removeRemarkQuickTag(\'' + escJs(stId) + '\',' + idx + ')">×</button>' +
          '</span>';
        } else {
          html += '<button type="button" class="det-remark-chip" onclick="appendStationRemarkTag(\'' + escJs(stId) + '\',\'' + escJs(tg) + '\')">' + esc('+' + lbl) + '</button>';
        }
      });
    }
    return html;
  }
  function syncDetailRemarkUiInPlace(stId) {
    var st = byId(stId);
    if (!st) return;
    var host = document.getElementById('detailHost');
    if (!host || !host.classList.contains('active') || host.getAttribute('data-stid') !== st.id) return;
    var tagsBox = document.getElementById('detRemarkTags');
    if (tagsBox) tagsBox.innerHTML = buildRemarkTagsInnerHtml(st.id);
    var editBtn = document.getElementById('detRemarkEditBtn');
    if (editBtn) {
      editBtn.textContent = _remarkTagEditMode ? '完成' : '管理';
      editBtn.classList.toggle('on', _remarkTagEditMode);
    }
    var resetBtn = document.getElementById('detRemarkResetBtn');
    if (resetBtn) resetBtn.style.display = _remarkTagEditMode ? '' : 'none';
    var addRow = document.getElementById('detRemarkAddRow');
    if (addRow) addRow.classList.toggle('show', _remarkTagAddOpen);
    var addToggleBtn = document.getElementById('detRemarkAddToggleBtn');
    if (addToggleBtn) addToggleBtn.classList.toggle('on', _remarkTagAddOpen);
    syncDetailHeroPillsInPlace(st);
  }
  function syncDetailHeroPillsInPlace(st) {
    if (!st) return;
    var hp = document.getElementById('detailHeroPills');
    if (!hp) return;
    var host = document.getElementById('detailHost');
    if (!host || host.getAttribute('data-stid') !== st.id) return;
    var out = '';
    var rc = normalizeRemark(st.remark || '');
    if (rc) {
      var segs = rc.split(/[·•,，\/]+/).map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 3);
      segs.forEach(function (sg, si) {
        out += '<button type="button" class="det-hero-tag ' + (si % 2 === 0 ? 'blue' : 'green') + '" onclick="openDetailRemarkQuick(\'' + escJs(st.id) + '\')">' + esc(sg.slice(0, 14)) + '</button>';
      });
    } else {
      var qTags = getRemarkQuickTags().slice(0, 2);
      if (qTags.length) {
        qTags.forEach(function (tg, ti) {
          out += '<button type="button" class="det-hero-tag ' + (ti % 2 === 0 ? 'blue' : 'green') + '" onclick="openDetailRemarkQuick(\'' + escJs(st.id) + '\',\'' + escJs(tg) + '\')">' + esc('+' + remarkTagDisplayLabel(tg).slice(0, 10)) + '</button>';
        });
      } else {
        out += '<button type="button" class="det-hero-tag blue" onclick="openDetailRemarkQuick(\'' + escJs(st.id) + '\')">+添加备注</button>';
      }
    }
    if (rc) {
      out += '<button type="button" class="det-hero-tag add" onclick="openDetailRemarkQuick(\'' + escJs(st.id) + '\')">＋添加备注</button>';
    }
    if (hp.innerHTML !== out) hp.innerHTML = out;
  }
  function toggleRemarkTagEditMode(stId) {
    _remarkTagEditMode = !_remarkTagEditMode;
    doHaptic('tick');
    syncDetailRemarkUiInPlace(stId);
  }
  function toggleRemarkTagAddBox(stId, forceState) {
    _remarkTagAddOpen = (typeof forceState === 'boolean') ? forceState : !_remarkTagAddOpen;
    doHaptic('tick');
    syncDetailRemarkUiInPlace(stId);
    if (_remarkTagAddOpen) {
      setTimeout(function () {
        var el = document.getElementById('detRemarkNewTagInp');
        if (el) { try { el.focus(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:1704', e); } }
      }, 40);
    }
  }
  function addRemarkQuickTag(stId) {
    var inp = document.getElementById('detRemarkNewTagInp');
    var val = String(inp ? inp.value : '').replace(/[\r\n]+/g, ' ').trim().slice(0, 16);
    if (!val) { tipMsg('请输入标签名称'); return; }
    var cur = getRemarkQuickTags();
    var normKey = val.replace(/[：:]+$/, '').toLowerCase();
    var dup = cur.some(function (x) { return x.replace(/[：:]+$/, '').toLowerCase() === normKey; });
    if (dup) { tipMsg('已存在相同标签'); return; }
    if (cur.length >= 20) { tipMsg('最多保留 20 个自定义标签'); return; }
    cur.push(val);
    saveRemarkQuickTags(cur);
    if (inp) inp.value = '';
    _remarkTagAddOpen = false;
    doHaptic('tick');
    syncDetailRemarkUiInPlace(stId);
    tipMsg('已添加快捷标签「' + remarkTagDisplayLabel(val) + '」');
  }
  function removeRemarkQuickTag(stId, idx) {
    var cur = getRemarkQuickTags();
    if (idx < 0 || idx >= cur.length) return;
    var removed = cur.splice(idx, 1)[0];
    saveRemarkQuickTags(cur);
    doHaptic('tick');
    syncDetailRemarkUiInPlace(stId);
    tipMsg('已删除标签「' + remarkTagDisplayLabel(removed) + '」');
  }
  function resetRemarkQuickTags(stId) {
    saveRemarkQuickTags(DEFAULT_REMARK_TAGS.slice());
    doHaptic('tick');
    syncDetailRemarkUiInPlace(stId);
    tipMsg('已恢复默认备注标签');
  }
  function saveStationRemark(id, rawVal, silent) {
    var st = byId(id);
    if (!st) return false;
    var clean = normalizeRemark(rawVal);
    var prev = normalizeRemark(st.remark || '');
    if (clean === prev) return false;
    if (clean) st.remark = clean;
    else delete st.remark;
    saveStations('now');
    syncDetailHeroPillsInPlace(st);
    if (activeTab === 'stations') syncOverviewInPlace(true); else _ovDirty = true;
    if (!silent) tipMsg(clean ? '已保存站点备注' : '已清空站点备注');
    return true;
  }
  function appendStationRemarkTag(id, tagText) {
    var st = byId(id);
    if (!st) return;
    var inp = document.getElementById('detRemarkInp');
    var cur = normalizeRemark(inp ? inp.value : (st.remark || ''));
    var t = String(tagText || '').trim();
    if (!t) return;
    var next = cur ? (cur.indexOf(t) >= 0 ? cur : (cur + ' · ' + t)) : t;
    next = next.slice(0, 120);
    doHaptic('tick');
    if (inp) {
      inp.value = next;
      try { inp.focus(); inp.setSelectionRange(next.length, next.length); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:1767', e); }
    }
    saveStationRemark(id, next, true);
  }
  function acctCheckinToday(st, acct) {
    var a = acct || activeAcctOf(st);
    if (!a || isCheckinDisabled(st, a)) return false;
    var day = stationTodayStr(st, a);
    return !!(a && a.checkin === 'done' && a.checkinDay === day);
  }
  function acctCheckinEligible(st, acct) {
    var a = acct || activeAcctOf(st);
    if (!a || isCheckinDisabled(st, a) || a.checkin === 'off') return false;
    return a.checkin === 'todo' || a.checkin === 'done';
  }
  /* 留存修复轮 R1：批量/触发指标/签到指标/结果页同一 eligible 口径。
     不可签账号（pending 待接入 / 关签 / 封禁）不进任何分母，也不进批量任务。 */
  function ckBatchEligible(st, acct) {
    if (!acctCheckinEligible(st, acct)) return false;
    if (typeof isAcctBanned === 'function' && isAcctBanned(st, acct)) return false;
    return true;
  }
  function acctCheckinTodo(st, acct) {
    var a = acct || activeAcctOf(st);
    if (!a || isCheckinDisabled(st, a) || a.checkin === 'off') return false;
    if (isSiteCheckinDisabledToday(st)) return false;
    if (acctCheckinToday(st, a)) return false;
    return a.checkin === 'todo' || a.checkin === 'done';
  }
  function aggregateCheckinMetrics() {
    var elig = 0, done = 0, todo = 0, todoSt = 0, siteOff = 0, siteOffSt = 0, warn = 0, warnSt = 0, acctTotal = 0, enabledAcctTotal = 0, enabledStN = 0, disabledStN = 0;
    stations.forEach(function (st) {
      syncActiveToAccount(st);
      var stCkOff = isCheckinDisabled(st);
      var stSiteOff = !stCkOff && isSiteCheckinDisabledToday(st);
      if (stCkOff) disabledStN++; else enabledStN++;
      if (stSiteOff) siteOffSt++;
      var stTodo = false, stWarn = false;
      ensureAccounts(st).forEach(function (a) {
        acctTotal++;
        if (!isCheckinDisabled(st, a)) enabledAcctTotal++;
        if (ckBatchEligible(st, a)) {
          if (acctCheckinToday(st, a)) { elig++; done++; }
          else if (stSiteOff) { siteOff++; }
          else { elig++; todo++; stTodo = true; }
        }
        if (acctIsWarn(st, a)) {
          warn++; stWarn = true;
        }
      });
      if (stTodo) todoSt++;
      if (stWarn) warnSt++;
    });
    return { elig: elig, done: done, todo: todo, todoSt: todoSt, siteOff: siteOff, siteOffSt: siteOffSt, warn: warn, warnSt: warnSt, acctTotal: acctTotal, enabledAcctTotal: enabledAcctTotal, enabledStN: enabledStN, disabledStN: disabledStN };
  }
  function aggregateCheckinTriggerMetrics() {
    var total = 0, tested = 0, ok = 0, bad = 0, badNames = [], unverified = 0;
    stations.forEach(function (st) {
      syncActiveToAccount(st);
      if (isCheckinDisabled(st)) return;
      ensureAccounts(st).forEach(function (a) {
        if (!ckBatchEligible(st, a)) return;
        total++;
        var dg = a.ckTriggerDiag;
        if (dg && dg.at) {
          if (typeof ckDiagStale === 'function' && ckDiagStale(dg, st)) { unverified++; }
          else {
            tested++;
            if (dg.ok && !dg.unverifiedLive) ok++;
            else if (dg.ok && dg.unverifiedLive) unverified++;
            else { bad++; badNames.push(acctDisplayName(st, a)); }
          }
        }
      });
    });
    return { total: total, tested: tested, ok: ok, bad: bad, badNames: badNames, unverified: unverified };
  }
  function acctConnected(st, acct) {
    var c = getCredReadOnly(st, acct);
    return !!((c && (c.token || keysOf(c).length || c.sessionOk)) || (acct && acct.live));
  }
  function acctDisplayName(st, acct) {
    var list = ensureAccounts(st);
    return list.length > 1 ? (st.name + ' · ' + (acct.label || '主号')) : st.name;
  }
  function hasSameOriginPeer(st) {
    if (!st) return false;
    var root = st._parentSt || st;
    if (ensureAccounts(root).length > 1) return true;
    var org = siteOrigin(root);
    return stations.some(function (o) { return o && o.id !== root.id && siteOrigin(o) === org; });
  }
  function clearOriginCookies(st) {
    if (!st || !window.MuseBridge || typeof MuseBridge.clearSessionFor !== 'function') return;
    var origins = stationSessionOrigins(st);
    var subPaths = ['', '/api', '/api/user', '/api/v1', '/api/admin', '/v2', '/auth', '/oauth', '/oauth2', '/console', '/panel', '/user', '/admin', '/admin/user-info', '/keys', '/tokens', '/checkin', '/login', '/sub2'];
    origins.forEach(function (org) {
      subPaths.forEach(function (sp) {
        try { MuseBridge.clearSessionFor(org + sp); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:1852', e); }
      });
    });
  }
  function clearOAuthCookies(st) {
    var akClr = st ? acctKeyOf(st) : '';
    /* 手动清授权必须连原生快照一起删，否则下次手动登录入口
       restoreOAuthCookieSnapshot 会把已清登录态复活。原生
       oauthCookieClear(ak) 只删本账号槽、不删全局槽，故先比对
       身份：本账号槽 GitHub 身份与全局槽一致（或两边都无身份、
       纯 Linux.do/Google 场景）时，经 acctSessionClear 删各
       OAuth 域的 __oauth_global__ 全局槽；身份不一致说明全局
       槽是他人身份，保留不连带。无 st（全清）时原生空键本就
       删全部快照，全局槽一并删。 */
    var ownUser = '', globalUser = '';
    try { ownUser = String((getOAuthCookieStatus(st, { fresh: true }) || {}).githubUser || '').trim().toLowerCase(); } catch (eOwnU) { typeof diagSwallow === 'function' && diagSwallow('01:1867', eOwnU); }
    try { globalUser = String((getOAuthCookieStatus(null, { fresh: true }) || {}).githubUser || '').trim().toLowerCase(); } catch (eGlobU) { typeof diagSwallow === 'function' && diagSwallow('01:1868', eGlobU); }
    if (window.MuseBridge && typeof MuseBridge.oauthCookieClear === 'function') {
      try { MuseBridge.oauthCookieClear(akClr); } catch (e0) { typeof diagSwallow === 'function' && diagSwallow('01:1870', e0); }
    }
    var globalSameIdentity = !akClr
      || (ownUser && globalUser && ownUser === globalUser)
      || (!ownUser && !globalUser);
    if (globalSameIdentity && window.MuseBridge && typeof MuseBridge.acctSessionClear === 'function') {
      ['https://github.com', 'https://connect.linux.do', 'https://linux.do', 'https://accounts.google.com']
        .forEach(function (org) {
          try { MuseBridge.acctSessionClear(org, '__oauth_global__'); } catch (eGlob) { typeof diagSwallow === 'function' && diagSwallow('01:1878', eGlob); }
        });
    }
    invalidateOAuthStatusCache(akClr);
    invalidateOAuthStatusCache('');
    if (!window.MuseBridge || typeof MuseBridge.clearSessionFor !== 'function') return;
    var providers = [
      'https://github.com', 'https://api.github.com',
      'https://connect.linux.do', 'https://linux.do',
      'https://accounts.google.com', 'https://discord.com'
    ];
    providers.forEach(function (u) {
      try { MuseBridge.clearSessionFor(u); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:1890', e); }
    });
  }
  var _originWebLockMap = {};
  function withOriginWebLock(origin, fn, opts) {
    if (typeof AccountSessionBoundary !== 'undefined'
        && AccountSessionBoundary && typeof AccountSessionBoundary.withOriginLock === 'function') {
      return AccountSessionBoundary.withOriginLock(origin || '_global_', opts || {}, function () { return fn(); });
    }
    var key = origin || '_global_';
    var prev = _originWebLockMap[key] || Promise.resolve();
    var timeoutMs = (opts && opts.timeoutMs > 0) ? opts.timeoutMs : 45000;
    // Bounded wait: a hung holder (or accidental same-origin nesting)
    // must not deadlock the queue forever; after the timeout the waiter
    // fails closed (origin_lock_timeout) and never runs fn concurrently.
    var timedOut = false;
    var timer = null;
    var waitP = Promise.race([
      prev.then(function () {}, function () {}),
      new Promise(function (resolve) { timer = setTimeout(function () { timedOut = true; resolve(); }, timeoutMs); })
    ]);
    var resP = waitP.then(function () {
      if (timer) { clearTimeout(timer); timer = null; }
      if (timedOut) throw new Error('origin_lock_timeout');
      if (opts && typeof opts.isAborted === 'function' && opts.isAborted()) return { aborted: true };
      return fn();
    });
    /* 批一真机形状: 排队者超时后它的 tail 若只等自己, 会抢占队列尾,
       后来者便绕过仍在持锁的原持锁者并发执行 -> 同源多账号串号。
       tail 必须同时等 prev 与自己: 超时者不执行 fn, 但队列位置保留到
       原持锁者真正结束, 后来者永远排在原持锁者之后。 */
    var tail = prev.then(function () {}, function () {})
      .then(function () { return resP.then(function () {}, function () {}); });
    _originWebLockMap[key] = tail;
    tail.then(function () { if (_originWebLockMap[key] === tail) delete _originWebLockMap[key]; });
    return resP;
  }
  /* ---- check-in duplicate-submit guard + stop generation ---- */
  var _ckAbortGen = 0;
  var _ckSubmitGuard = {};
  function ckAbortGen() { return _ckAbortGen; }
  function bumpCkAbort() { _ckAbortGen++; }
  function ckGuardKey(st) {
    try { return acctKeyOf(st) + '|' + stationTodayStr(st); } catch (e) { return ''; }
  }
  // P1-6: ambiguous 守卫覆盖整个当日签到周期（键已含 stationTodayStr，26h 安全上限），
  // 仅当状态端点明确未签时才解除；守卫命中/预检 unknown 绝不刷新守卫时间戳。
  var _CK_GUARD_LS = 'jz_ck_submit_guard_v1';
  var _CK_GUARD_MAX_MS = 26 * 60 * 60 * 1000;
  var _ckGuardLoaded = false;
  function _ckGuardEntryNormalize(rawVal, keyStr) {
    if (rawVal && typeof rawVal === 'object') {
      var tsO = Number(rawVal.ts) || 0;
      var dayO = typeof rawVal.day === 'string' ? rawVal.day : '';
      return tsO > 0 ? { ts: tsO, day: dayO } : null;
    }
    var tsN = Number(rawVal) || 0;
    if (tsN <= 0) return null;
    var sep = typeof keyStr === 'string' ? keyStr.lastIndexOf('|') : -1;
    var dayK = (sep >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(keyStr.slice(sep + 1))) ? keyStr.slice(sep + 1) : '';
    return { ts: tsN, day: dayK };
  }
  function _loadCkGuardStore() {
    if (_ckGuardLoaded) return;
    _ckGuardLoaded = true;
    try {
      var raw = localStorage.getItem(_CK_GUARD_LS);
      if (!raw) return;
      var obj = JSON.parse(raw);
      var now = Date.now();
      if (obj && typeof obj === 'object') {
        Object.keys(obj).forEach(function (gk) {
          var ent = _ckGuardEntryNormalize(obj[gk], gk);
          if (ent && now - ent.ts <= _CK_GUARD_MAX_MS) _ckSubmitGuard[gk] = ent;
        });
      }
    } catch (eG) { typeof diagSwallow === 'function' && diagSwallow('01:1949', eG); }
  }
  function _saveCkGuardStore() {
    try {
      var now = Date.now();
      var out = {};
      Object.keys(_ckSubmitGuard).forEach(function (gk) {
        var ent = _ckGuardEntryNormalize(_ckSubmitGuard[gk], gk);
        if (ent && now - ent.ts <= _CK_GUARD_MAX_MS) out[gk] = ent;
      });
      localStorage.setItem(_CK_GUARD_LS, JSON.stringify(out));
    } catch (eGs) { typeof diagSwallow === 'function' && diagSwallow('01:1960', eGs); }
  }
  function ckSubmitGuardTs(st) {
    _loadCkGuardStore();
    var k = ckGuardKey(st);
    if (!k) return 0;
    var todayD = '';
    try { todayD = stationTodayStr(st); } catch (eTd) { todayD = ''; }
    if (_ckSubmitGuard[k]) {
      var ent = _ckGuardEntryNormalize(_ckSubmitGuard[k], k);
      if (!ent || Date.now() - ent.ts > _CK_GUARD_MAX_MS || (todayD && ent.day && ent.day !== todayD)) {
        delete _ckSubmitGuard[k];
        _saveCkGuardStore();
        return 0;
      }
      return ent.ts;
    }
    try {
      var cr = getCred(st);
      if (cr && cr.ckSubmittedAt) {
        var crTs = Number(cr.ckSubmittedAt) || 0;
        var crDay = typeof cr.ckSubmittedDay === 'string' ? cr.ckSubmittedDay : '';
        var sameDay = !crDay || !todayD || crDay === todayD;
        if (crTs > 0 && sameDay && (Date.now() - crTs <= _CK_GUARD_MAX_MS)) {
          return crTs;
        }
      }
    } catch (eCrG) { typeof diagSwallow === 'function' && diagSwallow('01:1976', eCrG); }
    return 0;
  }
  function ckMarkSubmitted(st) {
    _loadCkGuardStore();
    var k = ckGuardKey(st);
    var now = Date.now();
    var dayStr = '';
    try { dayStr = stationTodayStr(st); } catch (eD) { typeof diagSwallow === 'function' && diagSwallow('01:1984', eD); }
    /* 保留最早落标时间：重复落标刷新时间戳会让 visit/relogin 短 TTL
       与 26h 上限被无限续命，证据不明时全天 hold。返回实际守卫戳，
       供 preClick 清标时按戳比对、只清自己这一标。 */
    var existingEnt = k ? _ckGuardEntryNormalize(_ckSubmitGuard[k], k) : null;
    var existing = (existingEnt && (!dayStr || !existingEnt.day || existingEnt.day === dayStr)) ? existingEnt.ts : 0;
    if (!existing) {
      try {
        var cr0 = getCred(st);
        if (cr0 && cr0.ckSubmittedAt && (!cr0.ckSubmittedDay || cr0.ckSubmittedDay === dayStr)) {
          existing = Number(cr0.ckSubmittedAt) || 0;
        }
      } catch (eEx) { typeof diagSwallow === 'function' && diagSwallow('01:ckMarkExisting', eEx); }
    }
    var ts = existing > 0 ? existing : now;
    if (k) { _ckSubmitGuard[k] = { ts: ts, day: dayStr }; _saveCkGuardStore(); }
    try { var cr = getCred(st); if (cr) { cr.ckSubmittedAt = ts; if (dayStr) cr.ckSubmittedDay = dayStr; setCred(st, cr); } } catch (eCm) { typeof diagSwallow === 'function' && diagSwallow('01:1986', eCm); }
    return ts;
  }
  /* 只清指定时间戳的守卫：排队超时/未点击清标时，若期间已有更新的
     真提交守卫（并发路径），绝不误删。ts 不匹配返回 false。 */
  function ckClearSubmitGuardIf(st, ts) {
    if (!ts) return false;
    var cur = ckSubmitGuardTs(st);
    if (cur !== Number(ts)) return false;
    ckClearSubmitGuard(st);
    return true;
  }
  function ckSubmittedUnconfirmed(st) {
    return ckSubmitGuardTs(st) > 0;
  }
  function ckClearSubmitGuard(st) {
    _loadCkGuardStore();
    var k = ckGuardKey(st);
    if (k) { delete _ckSubmitGuard[k]; _saveCkGuardStore(); }
    /* I3: 同步清原生 pref ck_guard|acct|day，否则后台
       ambiguous_guard_pending 残留盲拦（前台已证实未签/已签）。 */
    try {
      var akG = acctKeyOf(st);
      var dayG = stationTodayStr(st);
      if (akG && dayG && window.MuseBridge && typeof MuseBridge.ckClearNativeGuard === 'function') {
        MuseBridge.ckClearNativeGuard(String(akG), String(dayG));
      }
    } catch (eNg) { typeof diagSwallow === 'function' && diagSwallow('01:ckClearNativeGuard', eNg); }
    try {
      var cr = getCred(st);
      if (cr && (cr.ckSubmittedAt || cr.ckSubmittedDay || cr.ckPrecheckUnknownBlockedAt)) {
        delete cr.ckSubmittedAt;
        delete cr.ckSubmittedDay;
        delete cr.ckPrecheckUnknownBlockedAt;
        setCred(st, cr);
      }
    } catch (eCc) { typeof diagSwallow === 'function' && diagSwallow('01:2002', eCc); }
  }
  /* Strict already-checked text: negation never counts, bare "already"
     is not enough. Shared by every check-in family. */
  function ckClaimedText(t) {
    var s = String(t || '');
    if (!s) return false;
    var low = s.toLowerCase();
    if (/not already|not checked|not claimed|not signed|unclaimed|not yet|haven't|has not|have not/.test(low)) return false;
    if (/尚未|未签|未领取|未领|还没有|没签到|未打卡/.test(s)) return false;
    if (/already (checked|claimed|signed|received)|checked in already|claimed today|already_check|already_claimed/.test(low)) return true;
    if (/(^|[^a-z])claimed([^a-z]|$)/.test(low)) return true;
    return /已签到|今日已签|已领取|已打卡|重复签到|明天再来|明日再来/.test(s);
  }
  /* Same-origin URL resolution for ckPage/visit: parsed origin compare,
     never string prefix; protocol-relative/backslash forms rejected. */
  function sameOriginUrlResolve(st, raw) {
    var s = String(raw || '').trim();
    if (!s || s.indexOf('//') === 0 || s.indexOf('/\\') === 0) return '';
    var org = '';
    try { org = siteOrigin(st); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:2022', e); }
    var apiOrg = '';
    try { apiOrg = st && st.apiHost ? originOf(st.apiHost) : ''; } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('01:2024', e2); }
    if (/^https?:\/\//i.test(s)) {
      var o = '';
      try { o = originOf(s); } catch (e3) { typeof diagSwallow === 'function' && diagSwallow('01:2027', e3); }
      return (o && (o === org || (apiOrg && o === apiOrg))) ? s : '';
    }
    if (s.charAt(0) === '/') return org ? (org + s) : '';
    return org ? (org + '/' + s) : '';
  }
  function hasNativeLsOnlyClear() {
    return !!(window.MuseBridge && typeof MuseBridge.exportBackupFile === 'function');
  }
  /* W11：整清单一入口。shared=同源多账号只清会话键；否则 __clearAll 整清。
     LS+SS 同等处理：__clearSessionStorage 通知原生同清 sessionStorage，
     preserve 时 __preserveSessionStorageTokens 与 LS preserve 同口径保留 token 键。
     原生侧据此信号实现 SS 清理（契约 J-42）。 */
  /* INT-9/W11：token 键单一表。preserve 时原生 _KEEP 保留这批键，
     shared 非 preserve 时逐键置空同一批键——两表必须一致（与 Java
     MainActivity 三处 _KEEP 同表，测试断言）。 */
  var _WEB_TOKEN_KEYS = [
    'refresh_token', 'access_token', 'auth_token', 'token', 'bearer', 'bearer_token',
    'jwt', 'auth_user', 'user', 'session_id', 'sid', 'session', 'user_session',
    'refreshToken', 'accessToken', 'authToken', 'id_token'
  ];
  function clearWebStoragePayload(opts) {
    opts = opts || {};
    var preserve = !!(opts.preserveRefresh || opts.preserveTokens);
    var pairs = [];
    if (opts.shared) {
      pairs.push(['__clearSess', '1']);
      if (preserve) { pairs.push(['__preserveRefresh', '1']); pairs.push(['__preserveSessionTokens', '1']); }
      else _WEB_TOKEN_KEYS.forEach(function (k) { pairs.push([k, '']); });
    } else {
      pairs.push(['__clearAll', '1']);
      if (preserve) { pairs.push(['__preserveRefresh', '1']); pairs.push(['__preserveSessionTokens', '1']); }
    }
    pairs.push(['__clearSessionStorage', '1']);
    if (preserve) pairs.push(['__preserveSessionStorageTokens', '1']);
    try { if (typeof hasNativeLsOnlyClear === 'function' && hasNativeLsOnlyClear()) pairs.push(['__clearLsOnly', '1']); } catch (eLs) { typeof diagSwallow === 'function' && diagSwallow('01:clearWebStoragePayload', eLs); }
    return pairs;
  }
  async function clearWebStorage(st, opts) {
    if (st && typeof invalidateAcctLsSyncCache === 'function') invalidateAcctLsSyncCache(siteOrigin(st), acctKeyOf(st));
    opts = opts || {};
    if (!st || !hasWebLs()) return false;
    var payload = {};
    clearWebStoragePayload(opts).forEach(function (kv) { payload[kv[0]] = kv[1]; });
    if (opts.shared) {
      var org = siteOrigin(st);
      var okClear = true;
      try {
        var r1 = await Promise.race([webWriteLsNative(org + '/login', payload), sleepMs(opts.timeoutMs || 4200).then(function () { return '__timeout'; })]);
        if (r1 !== true) okClear = false;
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:clearWebStorage:shared', e); okClear = false; }
      if (st.apiHost && originOf(st.apiHost) && originOf(st.apiHost) !== org) {
        try {
          var r2 = await Promise.race([webWriteLsNative(originOf(st.apiHost) + '/', payload), sleepMs(2800).then(function () { return '__timeout'; })]);
          if (r2 !== true) okClear = false;
        } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('01:clearWebStorage:apiHost', e2); okClear = false; }
      }
      return okClear;
    }
    try {
      var r = await Promise.race([
        webWriteLsNative(opts.url || stationLoginUrl(st), payload),
        sleepMs(opts.timeoutMs || 2200).then(function () { return '__timeout'; })
      ]);
      var okMain = r === true;
      var extras = Array.isArray(opts.extraUrls) ? opts.extraUrls : [];
      for (var xi = 0; xi < extras.length; xi++) {
        try {
          var rx = await Promise.race([webWriteLsNative(extras[xi], payload), sleepMs(3000).then(function () { return '__timeout'; })]);
          if (rx !== true) okMain = false;
        } catch (eX) { typeof diagSwallow === 'function' && diagSwallow('01:clearWebStorage:extra', eX); okMain = false; }
      }
      return okMain;
    } catch (e3) { typeof diagSwallow === 'function' && diagSwallow('01:clearWebStorage', e3); return false; }
  }
  function saveNativeAcctLsSnapshot(st, cred, extraSnap) {
    var mark = window.mirrorPerf ? mirrorPerf.begin() : null;
    try { return saveNativeAcctLsSnapshotImpl(st, cred, extraSnap); }
    finally { if (mark !== null) mirrorPerf.part('网页快照',mark); }
  }
  function saveNativeAcctLsSnapshotImpl(st, cred, extraSnap) {
    if (!st || !cred || !window.MuseBridge || typeof MuseBridge.acctLsSave !== 'function') return;
    var org = siteOrigin(st), ak = acctKeyOf(st);
    if (!org || !ak) return;
    var snap = {};
    if (typeof MuseBridge.acctLsGet === 'function') {
      try {
        var prev = parseJsonSafe(MuseBridge.acctLsGet(org, ak));
        if (prev && typeof prev === 'object') snap = Object.assign({}, prev);
      } catch (ePrev) { typeof diagSwallow === 'function' && diagSwallow('01:2102', ePrev); }
    }
    var mergeObj = (extraSnap && typeof extraSnap === 'object') ? extraSnap : null;
    if (mergeObj) {
      var totalLen = 0;
      try { totalLen = JSON.stringify(snap).length; } catch (eLen) { typeof diagSwallow === 'function' && diagSwallow('01:2107', eLen); }
      Object.keys(mergeObj).forEach(function (k) {
        if (!k || k.length > 128 || k.indexOf('__wl_') === 0 || k.indexOf('__jz') === 0 || k.indexOf('__pw') === 0) return;
        var v = mergeObj[k];
        if (typeof v !== 'string' || !v || v.length > 16384) return;
        if (totalLen + k.length + v.length > 65536) return;
        snap[k] = v;
        totalLen += k.length + v.length;
      });
    }
    if (cred.webToken) { snap.auth_token = cred.webToken; snap.token = cred.webToken; }
    else if (!mergeObj || !mergeObj.auth_token) { delete snap.auth_token; if (!mergeObj || !mergeObj.token) delete snap.token; }
    if (cred.webRefresh) snap.refresh_token = cred.webRefresh;
    else if (!mergeObj || !mergeObj.refresh_token) delete snap.refresh_token;
    if (cred.webAccessToken || cred.webToken) snap.access_token = cred.webAccessToken || cred.webToken;
    else if (!mergeObj || !mergeObj.access_token) delete snap.access_token;
    if (cred.webUserRaw) { snap.auth_user = cred.webUserRaw; snap.user = cred.webUserRaw; }
    else if (!mergeObj || !mergeObj.auth_user) { delete snap.auth_user; if (!mergeObj || !mergeObj.user) delete snap.user; }
    try { MuseBridge.acctLsSave(org, ak, JSON.stringify(snap)); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:2125', e); }
  }
  function hasNativeAcctLsSnapshot(st) {
    if (!st || !window.MuseBridge || typeof MuseBridge.acctLsGet !== 'function') return false;
    try {
      var raw = MuseBridge.acctLsGet(siteOrigin(st), acctKeyOf(st));
      var obj = parseJsonSafe(raw);
      return !!(obj && typeof obj === 'object' && Object.keys(obj).length > 0);
    } catch (e) { return false; }
  }
  function extractUserIdentity(userObj, rawStr) {
    var out = { uid: '', email: '', username: '', raw: '' };
    var uo = (userObj && typeof userObj === 'object') ? userObj : null;
    if (!uo && typeof rawStr === 'string' && rawStr.trim()) {
      try { var p = JSON.parse(rawStr); if (p && typeof p === 'object') uo = p; } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:2139', e); }
    }
    if (uo) {
      if (uo.id != null && String(uo.id) !== '' && String(uo.id) !== '-1') out.uid = String(uo.id);
      else if (uo.user_id != null && String(uo.user_id) !== '' && String(uo.user_id) !== '-1') out.uid = String(uo.user_id);
      if (typeof uo.email === 'string' && uo.email.trim()) out.email = uo.email.trim().toLowerCase();
      if (typeof uo.username === 'string' && uo.username.trim()) out.username = uo.username.trim();
      else if (typeof uo.name === 'string' && uo.name.trim()) out.username = uo.name.trim();
      try { out.raw = typeof rawStr === 'string' && rawStr.trim() ? rawStr.trim().slice(0, 6000) : JSON.stringify(uo).slice(0, 6000); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('01:2147', e2); }
    }
    return out;
  }
  function saveUserIdentityToCred(st, cred, userObj, rawStr) {
    if (!cred || typeof cred !== 'object') return false;
    var idn = extractUserIdentity(userObj, rawStr);
    var changed = false;
    if (idn.uid && !cred.webUserId) { cred.webUserId = idn.uid; changed = true; }
    if (idn.email && cred.webUserEmail !== idn.email) { cred.webUserEmail = idn.email; changed = true; }
    if (idn.username && cred.webUserName !== idn.username) { cred.webUserName = idn.username; changed = true; }
    // 身份、授权分组改变才轮换登录快照。余额、统计、时间戳留在 live。
    var prev = cred.webUserRaw && parseJsonSafe(cred.webUserRaw);
    var groupChanged = userObj && typeof userObj.group === 'string' &&
      (!prev || userObj.group !== prev.group);
    if (idn.raw && (changed || groupChanged || !prev) && cred.webUserRaw !== idn.raw) {
      cred.webUserRaw = idn.raw; changed = true;
    }
    if (changed && st) {
      var reqGen = Number(cred.credGen) || 0;
      try {
        var freshIdRaw = (typeof Store !== 'undefined' && Store && typeof Store.getFresh === 'function')
          ? Store.getFresh(credKeyOf(st)) : null;
        var freshId = freshIdRaw ? JSON.parse(freshIdRaw) : null;
        if (freshId && typeof freshId === 'object') {
          var fGen = Number(freshId.credGen) || 0;
          var sameUser = (!freshId.webUserId || !cred.webUserId || String(freshId.webUserId) === String(cred.webUserId))
            && (!freshId.webUserEmail || !cred.webUserEmail || String(freshId.webUserEmail).toLowerCase() === String(cred.webUserEmail).toLowerCase());
          if (fGen > reqGen && sameUser && Number(freshId.sessionAt || 0) <= Number(cred.sessionAt || 0)) {
            reqGen = fGen;
            cred.credGen = fGen;
          }
        }
      } catch (eFreshId) { typeof diagSwallow === 'function' && diagSwallow('01:saveUserIdentity:fresh', eFreshId); }
      if (!setCred(st, cred, {requireGen: reqGen})) {
        throw Object.assign(new Error('登录资料未能保存，保留原快照'), {identityWriteFailed:true});
      }
      saveNativeAcctLsSnapshot(st, cred);
    }
    return changed;
  }
  function formatAcctIdentityTag(cred) {
    if (!cred) return '';
    if (cred.webUserEmail) return cred.webUserEmail;
    if (cred.webUserName) return cred.webUserName;
    if (cred.webUserId) return 'ID #' + cred.webUserId;
    if (cred.userId) return 'ID #' + cred.userId;
    return '';
  }
  /* v4.0.88：自动重登密码显示上次保存的账号——新保存时账号名随
     hasPw 一并落每账号字段 pwUser（只是账号名，密码仍只进原生
     Keystore vault，绝不落站点清单）；老数据没记 pwUser 时，用当前
     账号的登录邮箱/用户名兜底，再不行用自定义账号备注名。只在
     hasPw 时显示，没保存过不拿登录账号冒充已存账号。 */
  function savedPwAccountOf(st, acct) {
    if (!st) return '';
    var a = acct || activeAcctOf(st);
    var isActive = !!(a && st.activeAcctId === a.id);
    var has = acct ? (!!a.hasPw || (isActive && !!st.hasPw)) : !!st.hasPw;
    if (!has) return '';
    var saved = String((a && a.pwUser) || ((isActive || !acct) ? (st.pwUser || '') : '') || '').trim();
    if (saved) return saved;
    var cred = getCredFor(st, a) || {};
    var idn = extractUserIdentity(null, cred.webUserRaw || '');
    var fallback = String(cred.webUserEmail || idn.email || cred.webUserName || idn.username || '').trim();
    if (fallback) return fallback;
    var label = String((a && a.label) || '').trim();
    return (label && label !== '主号') ? label : '';
  }
  function findDuplicateAccountMatch(st, acctId, newCred, rawUserStr) {
    var newUid = (newCred && newCred.webUserId) ? String(newCred.webUserId) : '';
    var newTok = (newCred && newCred.webToken) ? String(newCred.webToken) : '';
    var newRef = (newCred && newCred.webRefresh) ? String(newCred.webRefresh) : '';
    var newEmail = (newCred && newCred.webUserEmail) ? String(newCred.webUserEmail).trim().toLowerCase() : '';
    var idn = extractUserIdentity(null, rawUserStr);
    if (!newUid && idn.uid) newUid = idn.uid;
    if (!newEmail && idn.email) newEmail = idn.email;
    if (!newUid && !newTok && !newRef && !newEmail) return null;
    var root = st._parentSt || st;
    var curAid = acctId || st._acctId || root.activeAcctId || 'default';
    var org = siteOrigin(root);
    for (var si = 0; si < stations.length; si++) {
      var s2 = stations[si];
      if (!s2 || siteOrigin(s2) !== org) continue;
      var accts = ensureAccounts(s2);
      for (var ai = 0; ai < accts.length; ai++) {
        var a2 = accts[ai];
        if (s2.id === root.id && a2.id === curAid) continue;
        var c2 = getCredFor(s2, a2);
        if (!c2) continue;
        var c2Email = c2.webUserEmail ? String(c2.webUserEmail).trim().toLowerCase() : '';
        if (!c2Email && c2.webUserRaw) c2Email = extractUserIdentity(null, c2.webUserRaw).email;
        var sameTok = !!(newTok && c2.webToken && c2.webToken === newTok);
        var sameRef = !!(newRef && c2.webRefresh && c2.webRefresh === newRef);
        var sameUid = !!(newUid && (String(c2.webUserId || '') === newUid || String(c2.userId || '') === newUid));
        var sameEmail = !!(newEmail && c2Email && newEmail === c2Email);
        if (sameTok || sameRef || sameUid || sameEmail) {
          return s2.id === root.id ? (a2.label || '主号') : (s2.name + ' · ' + (a2.label || '主号'));
        }
      }
    }
    return null;
  }
  function assertNoCrossAccount(st, cred, userObj) {
    if (!st || !userObj || typeof userObj !== 'object') return;
    var idn = extractUserIdentity(userObj, null);
    if (!idn.uid && !idn.email) return;
    if (cred && cred.webUserId && idn.uid && String(cred.webUserId) !== idn.uid) {
      var e1 = needLoginError(); e1.crossAccount = true;
      e1.info = '账号串号保护：接口返回用户 #' + idn.uid + '，与当前账号 #' + cred.webUserId + ' 不符';
      pushLocalDiag('cross-acct', st.name, 409, e1.info);
      throw e1;
    }
    if (cred && cred.webUserEmail && idn.email && String(cred.webUserEmail).toLowerCase() !== idn.email) {
      var e2 = needLoginError(); e2.crossAccount = true;
      e2.info = '账号串号保护：接口返回邮箱 ' + idn.email + '，与当前账号不符';
      pushLocalDiag('cross-acct', st.name, 409, e2.info);
      throw e2;
    }
    if (hasSameOriginPeer(st)) {
      var root = st._parentSt || st;
      var curAid = st._acctId || root.activeAcctId || 'default';
      var peerOwner = findDuplicateAccountMatch(root, curAid, {
        webUserId: idn.uid, webUserEmail: idn.email, webToken: (cred && cred.webToken) || ''
      }, null);
      if (peerOwner) {
        var e3 = needLoginError(); e3.crossAccount = true;
        e3.info = '账号串号保护：接口返回数据属于「' + peerOwner + '」，请重新登录本账号';
        pushLocalDiag('cross-acct', st.name, 409, e3.info);
        throw e3;
      }
    }
  }
  async function prepareCleanWebLogin(st, opts) {
    opts = opts || {};
    var ak = acctKeyOf(st);
    delete probeHitsByStation[ak]; delete mergeUserByStation[ak];
    if (st.id && ak === st.id) { delete probeHitsByStation[st.id]; delete mergeUserByStation[st.id]; }
    var org = siteOrigin(st), fam = stationFamily(st), isPeer = hasSameOriginPeer(st);
    var hasAcctVault = !!(window.MuseBridge && typeof MuseBridge.acctSessionPrepareBlank === 'function');
    if ((isPeer || (!opts.isLogout && !opts.clearOAuth)) && hasAcctVault) {
      if (prepareBlankNativeAcctSession(st) === false) clearOriginCookies(st);
    } else if ((opts.isLogout || opts.clearOAuth) && fam !== 'sub2' && fam !== 'voapi') {
      try {
        var lf = hasWebFetch() ? webFetch : sessionFetch;
        await Promise.race([
          Promise.all([
            lf(org + '/api/user/logout', { timeoutMs: 2800, acctKey: ak }).catch(function (eSw) { typeof diagSwallow === 'function' && diagSwallow('01:2268', eSw); }),
            lf(org + '/api/user/auth/logout', { method: 'POST', timeoutMs: 2800, acctKey: ak }).catch(function (eSw) { typeof diagSwallow === 'function' && diagSwallow('01:2269', eSw); })
          ]), sleepMs(3000)
        ]);
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:2272', e); }
      clearOriginCookies(st);
    } else {
      clearOriginCookies(st);
    }
    var apiOrg = st.apiHost ? originOf(st.apiHost) : '';
    // P1-3 + L-P0-1: 同源多账号/主动退出/清授权/显式清登录绝不保留旧 token 键防串号；
    // 单账号非退出刷新场景默认保留 refresh 凭据键防止重试丢 refresh_token
    var keepRefreshOnClean = !isPeer && !opts.isLogout && !opts.clearOAuth && !opts.cleanLogin && opts.preserveRefresh !== false;
    if (hasWebLs()) {
      if (isPeer) { await clearWebStorage(st, { shared: true, preserveRefresh: keepRefreshOnClean }); }
      else {
        await clearWebStorage(st, {
          preserveRefresh: keepRefreshOnClean, timeoutMs: 3500,
          url: stationLoginUrl(st) || (org + '/login'),
          extraUrls: (apiOrg && apiOrg !== org) ? [apiOrg + '/'] : []
        });
      }
    }
    if ((isPeer || (!opts.isLogout && !opts.clearOAuth)) && hasAcctVault) {
      if (prepareBlankNativeAcctSession(st) === false) clearOriginCookies(st);
    }
    else { clearOriginCookies(st); }
    if (opts.clearOAuth) {
      clearOAuthCookies(st);
      if (hasWebLs()) {
        await clearWebStorage(st, { url: 'https://github.com/login', timeoutMs: 2200 });
      }
      clearOAuthCookies(st);
      /* _pendingClearOAuth 残留清理：本次已真清，同站各账号的
         待清标记一并摘除落盘，防日后无关登录再触发一次清授权 */
      var pendDirty = false;
      ensureAccounts(st._parentSt || st).forEach(function (a) {
        if (a && a._pendingClearOAuth) { delete a._pendingClearOAuth; pendDirty = true; }
      });
      if (st._pendingClearOAuth) { delete st._pendingClearOAuth; pendDirty = true; }
      if (pendDirty) saveStations();
    }
  }
  /* v2.4.0 多密钥统一读口径：cred.keys 优先；只有老单值 apiKey 时
     它就是列表的第一项。所有读密钥的地方都走这里，不再直读 apiKey */
  function keysOf(cred) {
    if (!cred) return [];
    if (Array.isArray(cred.keys)) {
      var ks = cred.keys.filter(function (k) { return typeof k === 'string' && !!k; });
      if (ks.length) return ks;
    }
    return cred.apiKey ? [cred.apiKey] : [];
  }
  /* v4.0.90 三种添加方式：密钥+地址 / 访问令牌 / 登录。
     密钥与令牌都是可直连调用模型的凭据（令牌作 Bearer 打
     /v1/models 与 chat/responses），不要求 Web 登录态；
     callKeysOf 是模型调用链的统一取钥口径，keysOf 仍只认
     真密钥（密钥列表/验钥分级/复制密钥不混入令牌） */
  var NO_KEY_SENTINEL = '__jz_local_nokey__';
  function stationNoKeyAllowed(st) {
    if (!st) return false;
    if (st.noKeyRequired) return true;
    var pk = detectProviderKind(st);
    return pk === 'local_engine';
  }
  function callKeysOf(cred, st) {
    var ks = keysOf(cred);
    if (ks.length) return ks;
    if (cred && cred.token) return [cred.token];
    if (st && stationNoKeyAllowed(st)) return [NO_KEY_SENTINEL];
    return [];
  }
  function isNoKeySentinel(k) { return k === NO_KEY_SENTINEL; }
  var SITE_PRESETS = [
    { id: 'paid_relay', label: '付费中转', type: 'apikey', webLogin: false, checkinDisabled: true, billingMode: 'prepaid', costTier: 2, providerKind: 'paid_relay', hint: '默认免签 · 粘贴网址自动识别主流付费 API、订阅套餐与本地引擎' },
    { id: 'charity_relay', label: '公益中转', type: 'webview', webLogin: true, checkinDisabled: false, billingMode: 'prepaid', costTier: 0, providerKind: '', hint: '默认开启签到 · 支持网页登录、每日签到记账与网关优先消耗' }
  ];
  function detectProviderKind(st) {
    if (!st) return '';
    if (st.providerKind && st.providerKind !== 'paid_relay') return String(st.providerKind);
    var h = '';
    try {
      var u = String(st.apiBase || st.siteUrl || st.webUrl || '').trim();
      if (u) {
        var pu = new URL(/^https?:\/\//i.test(u) ? u : ('https://' + u));
        h = (pu.hostname || '').toLowerCase();
        var port = pu.port || '';
        if (st.noKeyRequired || port === '11434' || port === '1234') return 'local_engine';
      }
    } catch (ePk) { typeof diagSwallow === 'function' && diagSwallow('01:2356', ePk); }
    if (h === 'openrouter.ai' || h.endsWith('.openrouter.ai')) return 'openrouter';
    if (h === 'api.deepseek.com' || h.endsWith('.deepseek.com')) return 'deepseek';
    if (h.indexOf('siliconflow.') >= 0) return 'siliconflow';
    if (h.indexOf('moonshot.cn') >= 0 || h.indexOf('moonshot.ai') >= 0) return 'moonshot';
    if (/^(?:api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.x\.ai|api\.groq\.com|api\.mistral\.ai|open\.bigmodel\.cn|dashscope\.aliyuncs\.com|ark\.cn-beijing\.volces\.com|api\.together\.xyz|api\.fireworks\.ai)$/.test(h)) {
      return 'direct_api';
    }
    return st.providerKind ? String(st.providerKind) : '';
  }
  function billingModeOf(st) {
    if (!st) return 'prepaid';
    if (st.billingMode === 'subscription' || st.billingMode === 'payg' || st.billingMode === 'unmetered' || st.billingMode === 'prepaid') return st.billingMode;
    var pk = detectProviderKind(st);
    if (pk === 'local_engine') return 'unmetered';
    if (pk === 'direct_api') return 'payg';
    return 'prepaid';
  }
  function parseSubscriptionExpireMs(raw) {
    if (raw == null || raw === '') return 0;
    if (typeof raw === 'number') return isFinite(raw) ? raw : 0;
    var s = String(raw).trim();
    if (!s) return 0;
    /* v10-B08: 纯日期 YYYY-MM-DD 按设备本地零点解析，与 Android SimpleDateFormat("yyyy-MM-dd") 完全一致，消除 UTC+8 8小时偏差 */
    var dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (dm) {
      var y = Number(dm[1]), mo = Number(dm[2]), d = Number(dm[3]);
      var dt = new Date(y, mo - 1, d, 0, 0, 0, 0);
      if (dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d) return dt.getTime();
      return 0;
    }
    var parsed = Date.parse(s);
    return isNaN(parsed) ? 0 : parsed;
  }
  function subscriptionDaysLeft(st) {
    if (!st || !st.subExpireAt) return null;
    var ts = parseSubscriptionExpireMs(st.subExpireAt);
    if (!ts) return null;
    var days = Math.ceil((ts - Date.now()) / 86400000);
    return days === 0 ? 0 : days;
  }
  function stationCostTierOf(st) {
    if (!st) return 1;
    if (st.costTier === 0 || st.costTier === 1 || st.costTier === 2) return st.costTier;
    var bm = billingModeOf(st);
    if (bm === 'unmetered' || detectProviderKind(st) === 'local_engine') return 0;
    if (bm === 'subscription') return 1;
    var hintTxt = String((st.customGroup || '') + ' ' + (st.remark || '') + ' ' + (st.name || ''));
    if (/公益|免费|赠|白嫖|free/i.test(hintTxt)) return 0;
    if (/主力|付费|充值|商用|paid/i.test(hintTxt)) return 2;
    if (typeof isCheckinDisabled === 'function' && !isCheckinDisabled(st)) return 0;
    var pk = detectProviderKind(st);
    if (pk === 'paid_relay' || pk === 'openrouter' || pk === 'deepseek' || pk === 'siliconflow' || pk === 'moonshot' || pk === 'direct_api' || bm === 'payg') return 2;
    return 1;
  }
  function costTierBadgeText(tier) { return tier === 0 ? '公益' : (tier === 1 ? '套餐' : '付费'); }
  function globalLowBalThresh() {
    if (typeof bgSchedCfg === 'object' && bgSchedCfg !== null) {
      return Number(bgSchedCfg.lowBalanceThreshold) > 0 ? Number(bgSchedCfg.lowBalanceThreshold) : 0;
    }
    try {
      var raw = localStorage.getItem('relayBgSched');
      if (raw) { var o = JSON.parse(raw); if (o && Number(o.lowBalanceThreshold) > 0) return Number(o.lowBalanceThreshold); }
    } catch (eGb) { typeof diagSwallow === 'function' && diagSwallow('01:2401', eGb); }
    return 0;
  }
  function effectiveLowBalThresh(st) {
    if (st && isFinite(Number(st.lowBalThreshold)) && Number(st.lowBalThreshold) > 0) return Number(st.lowBalThreshold);
    return globalLowBalThresh();
  }
  function isStationLowBalance(st) {
    if (!st) return false;
    var bm = billingModeOf(st);
    if (bm === 'payg' || bm === 'unmetered') return false;
    var th = effectiveLowBalThresh(st);
    if (!(th > 0)) return false;
    var c = dispCur(st);
    if (c.tokens || c.points || c.requests) return false;
    var tb = (typeof stationTotalBalanceOf === 'function') ? stationTotalBalanceOf(st).balance : effData(st).balance;
    if (tb == null || !isFinite(Number(tb))) return false;
    var dv = dispVal(st, Number(tb));
    return dv != null && dv >= 0 && dv < th;
  }
  function acctAuthMode(st, cred) {
    cred = cred || {};
    if (keysOf(cred).length) return 'key';
    if (cred.token) return 'token';
    if (hasAnyAuth(null, cred)) return 'login';
    return st && st.type === 'apikey' ? 'key' : (st && st.type === 'newapi' ? 'token' : 'login');
  }
  function keyTail(k) { return String(k || '').slice(-4); }
  function maskKey(k) {
    k = String(k || '');
    if (!k) return '••••';
    /* ≤8 位全打码，不露首尾（短钥露 7 位等于明文） */
    return k.length > 8 ? k.slice(0, 3) + '••••' + k.slice(-4) : '••••••••';
  }
  /* v2.4.0（10-B）：逐把密钥的最近一次真实可用性，与 keys 同序存
     cred.keyMeta（{state:'ok'|'rejected', at}）；来源只有模型列表
     拉取与检测连通的真实结果，零新增请求；无记录 = 未验证 */
  function keyMetaOf(cred) {
    var ks = keysOf(cred);
    var m = (cred && Array.isArray(cred.keyMeta)) ? cred.keyMeta : [];
    var out = [];
    for (var i = 0; i < ks.length; i++) {
      out.push((m[i] && (m[i].state === 'ok' || m[i].state === 'rejected')) ? m[i] : null);
    }
    return out;
  }
  function noteKeyResult(st, idx, state, via, grade, draft) {
    var cred = draft || getCred(st) || {};
    var meta = keyMetaOf(cred);
    if (idx < 0 || idx >= meta.length) return;
    /* v2.5.2 不翻案：已记「可用」的钥，任何单独一路的失败都不许
       改写成被拒（任一通道验活即可用；真要翻案只能靠地址变更后
       的作废重验，见 invalidateKeyState） */
    /* GW403 例外：明示钥死（分组已删除等 authDead）可翻案旧 ok，通用失败仍不翻 */
    if (state === 'rejected' && meta[idx] && meta[idx].state === 'ok' && via !== 'authDead') return;
    var prevGrade = meta[idx] && meta[idx].grade;
    var prevApp = meta[idx] && meta[idx].app;
    meta[idx] = { state: state, at: Date.now() };
    if (prevApp) meta[idx].app = prevApp; /* v2.5.3：自建标记不许被结论落账冲掉 */
    /* v2.5.2：验钥命中的通道一并注明（钥通道 via），供排查是哪
       条路认的这把钥；既有调用不传 via、行为不变 */
    if (via) meta[idx].via = via;
    /* v2.5.3 钥分级（用户立的根治口径）：一级 callable＝生成探针
       真应答、二级 existent＝钥通道/模型列表验活但探针未通；
       分级随结论留痕，且一级不许被二级降级（通道验活盖不掉
       实测可调用）。无 grade 的旧记录按 existent 看待 */
    if (state === 'ok') {
      var g = grade || prevGrade;
      if (prevGrade === 'callable') g = 'callable';
      if (g) meta[idx].grade = g;
    }
    cred.keyMeta = meta;
    if (!draft) setCred(st, cred);
  }
  /* 分级读取：ok 且 grade=callable 才是一级；ok 无 grade 的旧
     记录与 grade=existent 同为二级 */
  function keyGradeOf(m) {
    if (!m || m.state !== 'ok') return null;
    return m.grade === 'callable' ? 'callable' : 'existent';
  }
  /* v2.5.3：callable 钥稳定提到队首（meta 同步换位）——「第一把
     优先用」的用钥顺序据此与分级一致；无 callable 或已居首
     时原样不动，不扰动其余相对顺序 */
  function promoteCallableKeys(st) {
    var cred = getCred(st) || {};
    var keys = keysOf(cred);
    if (keys.length < 2) return;
    var meta = keyMetaOf(cred);
    var head = [], tail = [];
    keys.forEach(function (k, i) {
      (keyGradeOf(meta[i]) === 'callable' ? head : tail).push(i);
    });
    if (!head.length) return;
    if (head.every(function (v, j) { return v === j; })) return; /* 已全居首 */
    var nk = [], nm = [];
    head.concat(tail).forEach(function (i) { nk.push(keys[i]); nm.push(meta[i]); });
    cred.keys = nk;
    cred.keyMeta = nm;
    delete cred.apiKey;
    setCred(st, cred);
  }
  /* v2.5.2 地址变更作废（主 Agent 裁定）：站点地址（含归一后的
     源）一经变更，该站的验钥结论（keyMeta）、检测留痕（connLog、
     即详情页「上次检测」行的数据源）全部作废——旧地址学到的
     「被拒」不许赖在新地址上；作废后由保存路径自动重走一遍验证
     （saveKeyEdit/saveStation 保存后刷新），登录成功时整链也会
     因 chainStale 标记重跑（见 runPostLoginChain） */
  function invalidateKeyState(st) {
    var cred = getCred(st) || {};
    if (Array.isArray(cred.keyMeta)) {
      cred.keyMeta = cred.keyMeta.map(function () { return null; });
    }
    cred.connLog = [];
    delete cred.connSummary;
    setCred(st, cred);
    st.chainStale = true;
    st.kcStamp = null;
    /* v2.5.4 F2：地址变了，旧地址学到的签到页发现缓存一并作废
       （旧版 ckFound 全仓无清除点，错页缓存终身遮蔽 teach） */
    st.ckFound = null;
    st.ckTriedAt = null;
    if (typeof clearNodeLatencyFor === 'function') clearNodeLatencyFor(st.id);
  }
  /* 详情页密钥行右侧的三态口径（10-B）：任一把可用 → 可用；
     没可用但有被拒 → 被拒；有钥但没记录 → 未验证。
     v2.5.3：「可用」再分一档小字——有实测可调用的钥写
     「可用（实测可调用）」，只有通道验活的写「可用（已验存在）」，
     两者都不许含糊成同一句（AG 误判逼换钥的根治口径之一） */
  function keyStateText(cred) {
    if (!keysOf(cred).length) return '未设置';
    var meta = keyMetaOf(cred);
    var anyOk = meta.some(function (m) { return m && m.state === 'ok'; });
    var anyRej = meta.some(function (m) { return m && m.state === 'rejected'; });
    if (anyOk) {
      var anyCallable = meta.some(function (m) { return keyGradeOf(m) === 'callable'; });
      return anyCallable ? '已设置 · 可用（实测可调用）' : '已设置 · 可用（已验存在）';
    }
    if (anyRej) return '已设置 · 被拒';
    return '已设置 · 未验证';
  }
  /* v2.4.0（10-C）：检测留痕只存凭据区 connLog（最近 20 条），
     纯展示用，不触发任何自动检测 */
  function pushConnLog(st, entry) {
    var cred = getCred(st) || {};
    var log = Array.isArray(cred.connLog) ? cred.connLog : [];
    log.push(entry);
    cred.connLog = log.slice(-20);
    setCred(st, cred);
  }
  function lastConnOf(cred) {
    var log = (cred && Array.isArray(cred.connLog)) ? cred.connLog : [];
    for (var i = log.length - 1; i >= 0; i--) {
      var e = log[i];
      if (e && !(e.cat && String(e.cat).indexOf('srvDate:') === 0)) return e;
    }
    return null;
  }
  /* v3.4.0 统一连通状态摘要（站点页 / 详情页 / 工具页批量清单四处共用唯一数据源） */
  function setConnSummary(st, summary) {
    var cred = getCred(st) || {};
    cred.connSummary = summary;
    setCred(st, cred);
    if (st && summary && summary.ok === true && typeof autoClearIgnoredAlertForStation === 'function') {
      var _igAid = (st._isRunner && st._acctRef) ? st._acctRef.id : (typeof activeAcctOf === 'function' && activeAcctOf(st) ? activeAcctOf(st).id : '');
      autoClearIgnoredAlertForStation(st.id, _igAid);
    }
  }
  function connSummaryOf(st) {
    var acct = (st && st._isRunner) ? st._acctRef : (st ? activeAcctOf(st) : null);
    return resolveConnSummary(st, (st && st._isRunner) ? st : acct, getCredReadOnly(st) || {}); /* 全局流畅:对象缓存免每帧 JSON.parse */
  }
  function connSummaryFromKeyResults(results, opts) {
    opts = opts || {};
    var countUnit = (opts.unit === 'model') ? 'model' : 'key';
    var unitTxt = countUnit === 'model' ? '模型' : 'key';
    /* v4.0.73：不参与测通（生图等）不计入连通统计——全是不参与时
       落中性结论，混合时只按参与项算 */
    if (results && results.length) {
      var partResults = results.filter(function (x) { return x && !x.skipped; });
      if (!partResults.length) {
        var sk0 = results[0] || {};
        return { ok: false, skipped: true, cat: '模型自测', reason: '模型自测',
          text: sk0.text || '模型自测', model: sk0.model || null,
          at: Date.now(), okCount: 0, totalKeys: 0, countUnit: countUnit };
      }
      results = partResults;
    }
    if (!results || !results.length) {
      return { ok: false, noKey: true, cat: '未检测到密钥', reason: '未检测到密钥', text: '未检测到密钥', at: Date.now(), okCount: 0, totalKeys: 0, countUnit: countUnit };
    }
    var okList = results.filter(function (x) { return x && x.ok; });
    if (okList.length) {
      var firstOk = okList[0];
      return {
        ok: true, cat: '连通', reason: '',
        text: okList.length < results.length ? (okList.length + '/' + results.length + unitTxt) : '正常',
        ms: firstOk.ms || 0, ua: firstOk.ua || null, tier: firstOk.tier, web: !!firstOk.web,
        stream: !!firstOk.stream, model: firstOk.model || null, respModel: firstOk.respModel || null,
        at: Date.now(), okCount: okList.length, totalKeys: results.length, countUnit: countUnit
      };
    }
    function _isTempConnReason(x) {
      if (!x) return false;
      if (x.upstreamUnavailable || x.rateLimited) return true;
      var s = String(x.reason || x.text || x.cat || '');
      return /站方暂时不可用|限流\s*429|\b50[234]\b|\b429\b|temporarily unavailable|no available (?:channel|account|provider)|too many.*request/i.test(s);
    }
    var ex = results.filter(function (x) { return x && x.existent; })[0];
    if (ex) {
      var exRsn = String(ex.reason || '探针未通').replace(/^不通 · /, '');
      var exTemp = _isTempConnReason(ex);
      return {
        ok: false, existent: true, tempWarn: exTemp, cat: '已验存在', reason: exRsn,
        text: ex.text || ('已验存在 · 探针未通（' + exRsn + '）'), web: !!ex.web, model: ex.model || null,
        at: Date.now(), okCount: 0, totalKeys: results.length
      };
    }
    var firstFail = results[0];
    var rsn = String((firstFail && firstFail.reason) || (firstFail && firstFail.text) || '接口异常').replace(/^不通 · /, '');
    var isTemp = _isTempConnReason(firstFail);
    return {
      ok: false, tempWarn: isTemp, cat: rsn, reason: rsn, text: (isTemp ? '暂时不可用 · ' : '不通 · ') + rsn,
      model: (firstFail && firstFail.model) || null,
      at: Date.now(), okCount: 0, totalKeys: results.length
    };
  }
  function computeHasCred(st) {
    var c = getCred(st);
    return !!(c && (c.token || callKeysOf(c, st).length));
  }
  function computeHasCredFor(st, acct) {
    var c = getCredFor(st, acct);
    return !!(c && (c.token || callKeysOf(c, st).length));
  }

  /* ---------- 站点清单 ---------- */
  var LS_KEY = 'relayStations';
  var stations = [];

  function seedStations() {
    return [
      {
        id: 'xingchi', defName: '星驰公益', name: '星驰公益',
        siteUrl: 'https://xingchiapi.com', type: 'webview',
        apiBase: 'https://api.xingchiapi.com/v1', apiHost: 'https://api.xingchiapi.com',
        webLogin: true, checkinPath: '/dashboard',
        /* 这组数字来自他人截图，只能作示例（2026-12-05 用户澄清） */
        dataKind: 'demo', checkin: 'todo', note: null,
        seed: {
          balance: 5158.06, today: 9.80, total: 41.94, requests: 682,
          avg: 0.06, avgDec: 2, prop: 23.4, propLabel: '23%',
          /* 会话量原种子是 0/0/0 占位假数（用户实报一直挂着不变），v2.3.1 清掉：
             示例站没真数就显示待接入，接上后由适配器真读 */
          sess: null
        },
        extraRows: null, state: 'idle', live: null, models: null, quotaPerUnit: null
      },
      {
        id: 'casa', defName: 'casa', name: 'casa',
        siteUrl: 'https://apikey.casa', type: 'newapi', apiBase: null,
        webLogin: true, checkinPath: '/redeem',
        dataKind: 'demo', checkin: 'done', note: null,
        seed: {
          balance: 1284.30, today: 3.20, total: 58.76, requests: 215,
          avg: 0.015, avgDec: 3, prop: 5.4, propLabel: '5%',
          sess: { i: { v: 12.4, dec: 1, suffix: 'K' }, o: { v: 8.1, dec: 1, suffix: 'K' }, a: { v: 20.5, dec: 1, suffix: 'K' } }
        },
        extraRows: null, state: 'idle', live: null, models: null, quotaPerUnit: null
      },
      {
        id: 'freegg', defName: 'freegg', name: 'freegg',
        siteUrl: 'https://freegg.app', type: 'newapi', apiBase: null,
        webLogin: true, checkinPath: '/dashboard/overview', visitCk: true,
        dataKind: 'demo', checkin: 'done', note: null,
        seed: {
          balance: 762.18, today: 5.45, total: 102.37, requests: 431,
          avg: 0.013, avgDec: 3, prop: 5.3, propLabel: '5%',
          sess: { i: { v: 6.8, dec: 1, suffix: 'K' }, o: { v: 4.2, dec: 1, suffix: 'K' }, a: { v: 11.0, dec: 1, suffix: 'K' } }
        },
        extraRows: null, state: 'idle', live: null, models: null, quotaPerUnit: null
      },
      {
        id: 'agentrouter', defName: 'AgentRouter', name: 'AgentRouter',
        siteUrl: 'https://agentrouter.org', type: 'newapi', apiBase: null,
        webLogin: true, checkinPath: '/login', reloginCk: true,
        dataKind: 'demo', checkin: 'todo', note: null,
        seed: {
          balance: 3045.92, today: 12.67, total: 215.08, requests: 958,
          avg: 0.013, avgDec: 3, prop: 5.9, propLabel: '6%',
          sess: { i: { v: 24.1, dec: 1, suffix: 'K' }, o: { v: 15.9, dec: 1, suffix: 'K' }, a: { v: 40.0, dec: 1, suffix: 'K' } }
        },
        extraRows: null, state: 'idle', live: null, models: null, quotaPerUnit: null
      },
      {
        id: 'omniai', defName: 'omniai', name: 'omniai',
        siteUrl: 'https://sub.omniai.cc', type: 'webview', apiBase: 'https://sub.omniai.cc/v1',
        webLogin: true, checkinPath: '/dashboard', ckPage: '/checkin/', ckPageDefault: true,
        dataKind: 'partial', checkin: 'pending', note: '余额来自你的个人页 · 登录后自动更新',
        seed: { balance: 1743.17, today: null, total: null, requests: null, avg: null, avgDec: 2, prop: null, propLabel: null, sess: null },
        /* 模型数不许硬编码：有 Key 拉到才由 models 行显示真实个数，没 Key 不显示（v2.2.1） */
        /* 并发限制不许再写死：原种子静态行「并发限制 5」是 2026-12-04
           截图数字冒充实时——v2.4.0 起改活读（me 回包 concurrency
           字段），种子行摘除，旧存档由 loadStations 迁移一并清 */
        extraRows: null,
        state: 'idle', live: null, models: null, quotaPerUnit: null
      }
    ];
  }

  var _saveStationsT = null;
  function isAnyBatchActiveForSave() {
    return !!(
      (typeof refreshing !== 'undefined' && refreshing) ||
      (typeof ckBatch !== 'undefined' && ckBatch.running) ||
      (typeof connBatch !== 'undefined' && connBatch.running) ||
      (typeof keyBatch !== 'undefined' && keyBatch.running) ||
      (typeof modelsBatch !== 'undefined' && modelsBatch.running) ||
      (typeof ckStatBatch !== 'undefined' && ckStatBatch.running) ||
      (typeof reloginBatch !== 'undefined' && reloginBatch.running) ||
      (typeof connSingles !== 'undefined' && connSingles && Object.keys(connSingles).length > 0) ||
      (typeof ckSingles !== 'undefined' && ckSingles && Object.keys(ckSingles).length > 0) ||
      (typeof refreshOnes !== 'undefined' && refreshOnes && Object.keys(refreshOnes).length > 0)
    );
  }
  function compactStationVerifyMap(st) {
    if (!st || !st._modelVerifyMap || typeof st._modelVerifyMap !== 'object') return;
    var nowMs = Date.now(), maxAge = 7 * 24 * 3600 * 1000;
    var accts = ensureAccounts(st);
    var validAks = {};
    accts.forEach(function (a) {
      var ak = acctKeyOf(st, a);
      var mSet = {};
      var arr = (Array.isArray(a.models) && a.models.length) ? a.models : (Array.isArray(st.models) ? st.models : []);
      for (var i = 0; i < arr.length; i++) mSet[arr[i]] = 1;
      validAks[ak] = mSet;
    });
    Object.keys(st._modelVerifyMap).forEach(function (ak) {
      var mSet = validAks[ak];
      var vMap = st._modelVerifyMap[ak];
      if (!mSet || !vMap || typeof vMap !== 'object') { delete st._modelVerifyMap[ak]; return; }
      var entries = [];
      Object.keys(vMap).forEach(function (mn) {
        var vr = vMap[mn];
        if (!vr || typeof vr !== 'object') return;
        if (Object.keys(mSet).length && !mSet[mn]) return;
        var at = Number(vr.at) || 0;
        if (at && nowMs - at > maxAge) return;
        var slim = { ok: !!vr.ok, at: at || nowMs };
        if (vr.skipped) slim.skipped = true;
        if (vr.ms > 0) slim.ms = Math.round(vr.ms);
        if (vr.stream) slim.stream = true;
        if (vr.respModel && vr.respModel !== mn) slim.respModel = String(vr.respModel).slice(0, 80);
        if (!vr.ok && vr.text) slim.text = String(vr.text).slice(0, 72);
        else if (vr.skipped && vr.text) slim.text = String(vr.text).slice(0, 40);
        entries.push({ k: mn, v: slim });
      });
      if (entries.length > 240) {
        entries.sort(function (a, b) {
          if (a.v.ok !== b.v.ok) return a.v.ok ? -1 : 1;
          return (b.v.at || 0) - (a.v.at || 0);
        });
        entries = entries.slice(0, 240);
      }
      if (!entries.length) { delete st._modelVerifyMap[ak]; return; }
      var nextMap = {};
      for (var ei = 0; ei < entries.length; ei++) nextMap[entries[ei].k] = entries[ei].v;
      st._modelVerifyMap[ak] = nextMap;
    });
    if (!Object.keys(st._modelVerifyMap).length) delete st._modelVerifyMap;
  }
  var _lastSavedStationsJson = null;
  function flushSaveStations(fromMeta) {
    var mark = window.mirrorPerf ? mirrorPerf.begin() : null;
    /* v15: 保留 'durable' 同步落盘模式，避免 saveStations('now') 退化为异步写盘在崩溃/重建时丢新加站点 */
    var mode = fromMeta === 'durable' ? 'durable' : (fromMeta === true);
    try { return flushSaveStationsImpl(mode); }
    finally { if (mark !== null) mirrorPerf.part('站点保存',mark); }
  }
  function flushSaveStationsImpl(fromMeta) {
    if (_saveStationsT) { clearTimeout(_saveStationsT); _saveStationsT = null; }
    var _compactDue = !window.__lastVerifyCompactAt || (Date.now() - window.__lastVerifyCompactAt > 30000) || !isAnyBatchActiveForSave();
    if (_compactDue) window.__lastVerifyCompactAt = Date.now();
    stations.forEach(function (st) {
      syncActiveToAccount(st);
      if (_compactDue) compactStationVerifyMap(st); /* 全局流畅:逐模型修剪批量中30s一次 */
      if (st && st.customHeaders && Object.keys(st.customHeaders).some(isSensitiveHeaderKey)) splitAndStoreStationCustomHeaders(st, st.customHeaders);
    });
    var savedOk = false;
    var _sqliteCommittedNow = false;
    if (window.MirrorDb && typeof window.MirrorDb.isSqliteOnly === 'function' && window.MirrorDb.isSqliteOnly()) {
      if (fromMeta === 'durable' && typeof window.MirrorDb.syncStationsNow === 'function') {
        savedOk = !!window.MirrorDb.syncStationsNow(stations);
        _sqliteCommittedNow = savedOk;
      } else {
        savedOk = true;
      }
    } else try {
      /* F-06 修复：覆盖前把上一版轮换到 .bak，写坏了还能捞。
         v4.0.67 降频：全量轮转是同步大 IO，60 秒内只轮一次 */
      var _stationsJson = JSON.stringify(stations);
      if (_stationsJson !== _lastSavedStationsJson) {
        var _nowBak = Date.now();
        if (!window.__lastBakRotateAt || _nowBak - window.__lastBakRotateAt >= 60000) {
          window.__lastBakRotateAt = _nowBak;
          var _prevRaw = localStorage.getItem(LS_KEY);
          if (_prevRaw) { try { localStorage.setItem(LS_KEY + '.bak', _prevRaw); } catch (eBak) { typeof diagSwallow === 'function' && diagSwallow('01:2778', eBak); } }
        }
      }
      if (_stationsJson === _lastSavedStationsJson) {
        savedOk = true; /* 脏检查：内容未变跳过重复全量落盘，不改同步语义 */
      } else {
        localStorage.setItem(LS_KEY, _stationsJson);
        _lastSavedStationsJson = _stationsJson;
        savedOk = true;
      }
    } catch (e) {
      pushLocalDiag('storage-err', LS_KEY, 0, '站点清单写入失败: ' + String(e), 'ERR');
      /* F-06 修复：写入失败（配额溢出等）必须让用户知道，
         否则内存与落盘脱节、下次启动读到旧数据还不自知 */
      var _nowW = Date.now();
      if (!window.__saveFailTipAt || _nowW - window.__saveFailTipAt > 60000) {
        window.__saveFailTipAt = _nowW;
        setTimeout(function () { try { tipMsg('站点数据保存失败（存储空间不足？）· 请尽快导出备份'); } catch (eTip) { typeof diagSwallow === 'function' && diagSwallow('01:2789', eTip); } }, 300);
      }
    }
    if (savedOk) {
      if (!_sqliteCommittedNow && window.MirrorDb && typeof window.MirrorDb.syncStationsAsync === 'function') {
        try { window.MirrorDb.syncStationsAsync(stations); } catch (eDbSt) { typeof diagSwallow === 'function' && diagSwallow('01:2794', eDbSt); }
      }
      if (fromMeta === 'durable') {
        if (typeof syncNativeMetaToAndroid === 'function') syncNativeMetaToAndroid(false);
        if (typeof syncNativeProxyMap === 'function') syncNativeProxyMap();
      } else {
        if (!window._persistIdlePending) {
          window._persistIdlePending = true;
          var _runIdlePersist = function () {
            window._persistIdlePending = false;
            if (!fromMeta && typeof syncNativeMetaToAndroid === 'function') syncNativeMetaToAndroid(false);
            if (typeof syncNativeProxyMap === 'function') syncNativeProxyMap();
          };
          if (typeof requestIdleCallback === 'function') {
            requestIdleCallback(_runIdlePersist, { timeout: 450 });
          } else {
            setTimeout(_runIdlePersist, 120);
          }
        }
      }
    }
    return savedOk;
  }
  function saveStations(defer) {
    if (typeof scheduleGatewayRouteSync === 'function') scheduleGatewayRouteSync();
    if (defer === 'now') return flushSaveStations('durable');
    if (defer || isAnyBatchActiveForSave()) {
      // 长刷新定期保存，结束时提前补齐。切后台、显式同步保存仍然立即执行。
      if (!_saveStationsT) _saveStationsT = setTimeout(flushSaveStations,
        refreshing ? 3000 : (isAnyBatchActiveForSave() ? 900 : 160));
      return true;
    }
    return flushSaveStations();
  }
  function finishRefreshSave() {
    if (!_saveStationsT) return;
    clearTimeout(_saveStationsT);
    _saveStationsT = setTimeout(flushSaveStations, 180);
  }
  window.addEventListener('pagehide', flushSaveStations);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && _saveStationsT) flushSaveStations();
  });
  function safeJsonParseNoProto(raw) {
    return JSON.parse(raw, function (k, v) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') return undefined;
      return v;
    });
  }
  function loadStations() {
    var arr = null;
    var _corruptRaw = null;
    if (window.MirrorDb && typeof window.MirrorDb.hydrateStations === 'function') {
      try {
        var dbArr = window.MirrorDb.hydrateStations();
        if (Array.isArray(dbArr)) arr = dbArr;
      } catch (eDbLd) { typeof diagSwallow === 'function' && diagSwallow('01:2827', eDbLd); }
    }
    if (arr === null) try {
      var raw = localStorage.getItem(LS_KEY);
      if (raw !== null && raw !== '') {
        var p = safeJsonParseNoProto(raw);
        if (Array.isArray(p)) arr = p;
        else _corruptRaw = raw;
      }
    } catch (e) {
      try { _corruptRaw = localStorage.getItem(LS_KEY); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('01:2837', e2); }
    }
    if (arr === null && _corruptRaw) {
      /* F-06 修复：数据损坏先备份原文再恢复，绝不静默覆盖；
         有 .bak 可用时优先从 .bak 恢复 */
      try { localStorage.setItem(LS_KEY + '.corrupt.' + Date.now(), _corruptRaw); } catch (eBk) { typeof diagSwallow === 'function' && diagSwallow('01:2842', eBk); }
      try {
        var _bakP = safeJsonParseNoProto(localStorage.getItem(LS_KEY + '.bak') || '');
        if (Array.isArray(_bakP) && _bakP.length) arr = _bakP;
      } catch (eBk2) { typeof diagSwallow === 'function' && diagSwallow('01:2846', eBk2); }
      setTimeout(function () {
        try { tipMsg(arr ? '站点数据损坏，已从上一版备份恢复 · 原文已留档' : '站点数据损坏且无可用备份，已重置为示例站 · 原文已留档'); } catch (eTip) { typeof diagSwallow === 'function' && diagSwallow('01:2848', eTip); }
      }, 1200);
    }
    if (arr !== null) {
      stations = arr.filter(function (x) { return x && typeof x === 'object' && x.siteUrl; }).map(function (st0) {
        if (st0.customHeaders) st0.customHeaders = sanitizeCustomHeaders(st0.customHeaders);
        return st0;
      });
    } else {
      stations = seedStations();
      /* 兼容旧改名：v2.0 的 relayNames（按页序号）迁进站点 name */
      try {
        var cn = JSON.parse(localStorage.getItem('relayNames') || '{}') || {};
        Object.keys(cn).forEach(function (k) {
          var i = parseInt(k, 10) - 1;
          if (stations[i] && cn[k]) stations[i].name = cn[k];
        });
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:2865', e); }
      saveStations();
    }
    /* v2.2 迁移：老清单就地升级（v3.9.28 仅在字段真有变更时落盘，避免冷启动冗余 I/O） */
    var _migSnapBefore = JSON.stringify(stations);
    var _seedBaseTs = Date.now() - stations.length * 60000;
    stations.forEach(function (st, _si) {
      if (!st.addedAt) st.addedAt = _seedBaseTs + _si * 60000;
      if (st.webLogin == null) st.webLogin = (st.type === 'webview');
      /* v4.0.90 存量识别：仅密钥站是密钥直连方式，旧版默认开着
         网页登录会把状态打成待登录、挡住模型调用——强制关 */
      if (st.type === 'apikey') st.webLogin = false;
      if (st.checkinPath == null) st.checkinPath = '/';
      /* v2.4.0：并发限制改活读——种子时代写死在 extraRows 里的静态
         「并发限制」行（omniai 的 5）一律摘除，存量清单同清；活值由
         适配器每次刷新从 me/self 回包解析，挂在详情页同一位置渲染 */
      /* v2.5.2 存量迁移（只迁一次）：siteUrl 带路径 → 归一为源、
         原串迁作网页地址 webUrl（已有 webUrl 不覆盖——那是用户
         后来粘/改的）；apiBase 同步走 apiBaseNorm 归一 */
      var _full = upHttps(String(st.siteUrl || '').replace(/\/+$/, ''));
      var _org = originOf(st.siteUrl);
      if (_full && _org && _full !== _org) {
        if (!st.webUrl) st.webUrl = _full;
        st.siteUrl = _org;
      }
      if (st.apiBase) st.apiBase = apiBaseNorm(st.apiBase);
      if (st.extraRows) {
        st.extraRows = st.extraRows.filter(function (r) { return r.k !== '并发限制'; });
        if (!st.extraRows.length) st.extraRows = null;
      }
      if (st.id === 'xingchi') {
        /* 星驰种子数来自他人截图：一律降为示例，不许再标真实（2026-12-05 纠正） */
        if (st.dataKind === 'real') st.dataKind = 'demo';
        if (st.type === 'tbd') st.type = 'webview';
        if (!st.apiBase) st.apiBase = 'https://api.xingchiapi.com/v1';
        if (!st.apiHost) st.apiHost = 'https://api.xingchiapi.com';
        st.checkinPath = '/dashboard';
        st.webLogin = true;
        /* v2.3.1：旧存档里星驰种子会话量 0/0/0 一并清掉（占位假数） */
        if (st.seed && st.seed.sess && !st.seed.sess.i.v && !st.seed.sess.o.v && !st.seed.sess.a.v) {
          st.seed.sess = null;
        }
      }
      if (st.id === 'omniai') {
        if (st.note && st.note.indexOf('将走') >= 0) st.note = '余额来自你的个人页 · 登录后自动更新';
        st.webLogin = true;
        st.checkinPath = '/dashboard';
        /* 签到页是独立页 /checkin/（站点公开设置 custom_menu_items 实证）：
           页面自动签到与「打开签到页」走它 */
        if (!st.ckPage) st.ckPage = '/checkin/';
        /* v2.2.1：清掉 v2.2 种子里硬编码的「旗下模型 2 个」行，改真实拉取口径 */
        if (st.extraRows) {
          st.extraRows = st.extraRows.filter(function (r) { return r.k !== '旗下模型'; });
          if (!st.extraRows.length) st.extraRows = null;
        }
      }
      /* 三家 New API 预置站：签到与会话读数都依赖登录态，webLogin 必须为 true，
         否则 doCheckin 入口即拦截、签到成死锁（v2.2.1 修复，种子同口径） */
      if (st.id === 'casa') { st.checkinPath = '/redeem'; st.webLogin = true; }
      if (st.id === 'freegg') { st.checkinPath = '/dashboard/overview'; st.webLogin = true; }
      if (st.id === 'agentrouter') { st.checkinPath = '/login'; st.webLogin = true; }
      if (st.adapterResolved === 'generic' && st.genStyle !== 'chatgpt2api' && st.genStyle !== 'profile' && st.genStyle !== 'webdom') {
        st.adapterResolved = null;
        if (st.genStyle === 'webonly') st.genStyle = null;
      }
      migrateCkTypeDefaults(st);
    });
    if (JSON.stringify(stations) !== _migSnapBefore) saveStations();
    ensureCredCacheWarm();
    stations.forEach(function (st) {
      if (!st.id || !/^[A-Za-z0-9_-]{1,64}$/.test(String(st.id))) st.id = genUniqueId('st');
      var list = ensureAccounts(st);
      var idDirty = false;
      list.forEach(function (a) {
        if (!a.id || !/^[A-Za-z0-9_-]{1,64}$/.test(String(a.id))) {
          var oldAId = a.id;
          a.id = genUniqueId('ac');
          if (st.activeAcctId === oldAId) st.activeAcctId = a.id;
          idDirty = true;
        }
        var c = getCredFor(st, a);
        a.hasCred = !!(c && (c.token || keysOf(c).length));
        var wasExpiredOnDisk = !!(st.webLogin && (
          a.state === 'needlogin' ||
          !!a.reloginBlock ||
          (a.loginCheck && a.loginCheck.state === 'expired' && !hasAnyAuth(null, c))
        ));
        a.state = wasExpiredOnDisk ? 'needlogin' : 'idle';
        a.tokenError = null;
        a.sessionError = null;
        if (!wasExpiredOnDisk) a.lastFail = null;
        a._probeDiag = null;
      });
      if (idDirty) saveStations();
      hydrateAccountToStation(st, activeAcctOf(st));
    });
    repairCrossedAccountsOnLoad();
    /* v4.0.83 加载即动态清理旧测通记录（健康缓存此时未初始化，稍后另清） */
    try { var _pr = pruneStaleModelRecords({ persist: false }); if (_pr.stDirty) saveStations(); } catch (ePr) { typeof diagSwallow === 'function' && diagSwallow('01:2962', ePr); }
  }
  var _bootCrossedRepaired = [];
  function repairCrossedAccountsOnLoad() {
    var byOrigin = {};
    var changed = false;
    stations.forEach(function (st) {
      var org = siteOrigin(st);
      if (!org) return;
      if (!byOrigin[org]) byOrigin[org] = { uids: {}, emails: {}, toks: {}, refs: {}, lives: {} };
      var seen = byOrigin[org];
      var accts = ensureAccounts(st);
      accts.forEach(function (a) {
        var c = getCredFor(st, a) || {};
        var idn = extractUserIdentity(null, c.webUserRaw || '');
        var uid = String(c.webUserId || c.userId || idn.uid || '').trim();
        var email = String(c.webUserEmail || idn.email || '').trim().toLowerCase();
        var tok = String(c.webToken || '').trim();
        var ref = String(c.webRefresh || '').trim();
        var liveSig = (a.live && a.live.balance != null && a.live.totalCost != null && a.live.requests != null && a.live.requests > 0)
          ? (Number(a.live.balance).toFixed(4) + '|' + Number(a.live.totalCost).toFixed(4) + '|' + a.live.requests)
          : '';
        var owner = (uid && seen.uids[uid]) || (email && seen.emails[email]) || (tok && seen.toks[tok]) || (ref && seen.refs[ref]) || '';
        if (!owner && !uid && !email && liveSig && seen.lives[liveSig] && !c.token) owner = seen.lives[liveSig];
        var myLabel = acctDisplayName(st, a);
        if (owner) {
          delete c.webToken; delete c.webTokenExp; delete c.webRefresh; delete c.webRefreshPending;
          delete c.webRefreshPendingAt; delete c.webRefreshPendingReason; delete c.webRefreshQuarantined;
          delete c.webRefreshManualRequired; delete c.identityMismatchCount; delete c.identityMismatchSince;
          delete c.sub2RefreshFailCount; delete c.sub2RefreshFailAt; delete c.webAccessToken; delete c.webAccessExp;
          delete c.webSid; delete c.webNoRefresh; delete c.webNoRefreshAt; delete c.webNoRefreshOrigin; delete c.sessionOk; delete c.sessionAt;
          delete c.webUserId; delete c.webUserEmail; delete c.webUserName; delete c.webUserRaw;
          c.credGen = (Number(c.credGen || 0) || 0) + 1;
          if (typeof Store.putSync === 'function') Store.putSync(credKeyOf(st, a), JSON.stringify(c));
          else Store.put(credKeyOf(st, a), JSON.stringify(c));
          a.live = null; a.state = 'needlogin'; a.reloginBlock = 'cross-account';
          a.reloginBlockText = '此前与「' + owner + '」串号，已自动隔离 · 请重新登录本账号';
          a.reloginBlockDay = todayStr(); a.reloginBlockAt = Date.now();
          a.lastFail = a.reloginBlockText; a.hasCred = !!(c.token || keysOf(c).length);
          _bootCrossedRepaired.push(myLabel); changed = true;
        } else {
          if (uid) seen.uids[uid] = myLabel;
          if (email) seen.emails[email] = myLabel;
          if (tok) seen.toks[tok] = myLabel;
          if (ref) seen.refs[ref] = myLabel;
          if (liveSig) seen.lives[liveSig] = myLabel;
        }
      });
      hydrateAccountToStation(st, activeAcctOf(st));
    });
    if (changed) saveStations();
  }
  /* 已接入 = 有凭据（令牌/Key）或 Web 登录已成功读到过登录态 */
  function stationConnected(st) {
    return ensureAccounts(st).some(function (a) { return acctConnected(st, a); });
  }
  function byId(id) {
    for (var i = 0; i < stations.length; i++) if (stations[i].id === id) return stations[i];
    return null;
  }
  function stationIndexById(id) {
    for (var i = 0; i < stations.length; i++) if (stations[i].id === id) return i;
    return -1;
  }

  /* ---------- 格式化小工具 ---------- */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  /* 安全修复(P1-1)：esc() 只防 HTML 层，塞进 onclick="fn('...')" 时浏览器先把
     &#39; 解码回单引号再解析 JS，可突破字符串。凡拼进单引号 JS 字符串的参数
     一律走 escJs：先按 JS 字符串规则转义反斜杠/引号/换行，再做 HTML 转义；
     工具卡等存档数据另走索引注册表，根本不拼字符串。 */
  function escJs(s) {
    return esc(String(s == null ? '' : s)
      .replace(/\\/g, '\\\\').replace(/'/g, "\\'")
      .replace(/\r/g, '\\r').replace(/\n/g, '\\n')
      .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029'));
  }
  /* 同一精度复用格式器，避免数字滚动每一帧反复初始化 ICU。 */
  var numberFormatters = Object.create(null);
  function fmtNum(v, dec, prefix, suffix) {
    var n = Number(v);
    if (isNaN(n)) return '—';
    var format = numberFormatters[dec];
    if (!format) format = numberFormatters[dec] = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: dec, maximumFractionDigits: dec
    });
    return (prefix || '') + format.format(n) + (suffix || '');
  }
  /* v2.5.2 站点货币（主 Agent 裁定：金额按站实际货币显示）：内部
     金额一律 USD 基准（quota÷QPU），展示按该站货币换算——
     New API 系读 /api/status 的 quota_display_type（new-api PR
     #1957 源码口径：USD＝quota÷QPU；CNY＝USD×usd_exchange_rate；
     TOKENS＝原始 quota 点数；CUSTOM＝USD×custom_currency_
     exchange_rate＋custom_currency_symbol），读不到回落 USD；
     Sub2 系源码即 USD；VoAPI 按其 UserInfo 的 currency 字段定
     符号（金额本身即该币种、rate 恒 1） */
  var FIAT_META = {
    USD: { key: 'USD', label: '美元', sym: '$', dec: 2, order: 1 },
    CNY: { key: 'CNY', label: '人民币', sym: '¥', dec: 2, order: 2 },
    EUR: { key: 'EUR', label: '欧元', sym: '€', dec: 2, order: 3 },
    HKD: { key: 'HKD', label: '港币', sym: 'HK$', dec: 2, order: 4 },
    GBP: { key: 'GBP', label: '英镑', sym: '£', dec: 2, order: 5 },
    JPY: { key: 'JPY', label: '日元', sym: '¥', dec: 0, order: 6 }
  };
  function fmtCompactTokensStr(v) {
    var n = Number(v) || 0, abs = Math.abs(n);
    if (abs >= 1e9) return (n / 1e9).toFixed(1) + 'B tok';
    if (abs >= 1e6) return (n / 1e6).toFixed(1) + 'M tok';
    if (abs >= 1e4) return (n / 1e3).toFixed(1) + 'K tok';
    return Math.round(n) + ' tok';
  }
  function dispCur(st) {
    var nat = st && (st.nativeCurrency || st.voCurrency) ? String(st.nativeCurrency || st.voCurrency).toUpperCase() : '';
    var t = st && st.dispType ? String(st.dispType).toUpperCase() : '';
    if (t === 'TOKENS') return { key: 'TOKENS', label: 'Tokens', sym: '', suffix: ' tok', rate: 1, tokens: true, native: true };
    if (t === 'POINTS') return { key: 'POINTS', label: '积分', sym: '', suffix: ' 积分', rate: 1, tokens: false, points: true, native: true };
    if (t === 'REQUESTS') return { key: 'REQUESTS', label: '次数', sym: '', suffix: ' 次', rate: 1, tokens: false, requests: true, native: true };
    if (t === 'CUSTOM' && st.customSymbol) {
      var safeSym = String(st.customSymbol).replace(/[<>"'&`\\]/g, '').trim().slice(0, 6);
      if (safeSym) return { key: 'CUSTOM:' + safeSym, label: safeSym, sym: safeSym, suffix: '', rate: st.customRate > 0 ? st.customRate : 1, tokens: false, custom: true, native: true };
    }
    if (nat && FIAT_META[nat]) {
      var fm = FIAT_META[nat];
      return { key: fm.key, label: fm.label, sym: fm.sym, suffix: '', rate: 1, dec: fm.dec, tokens: false, native: true };
    }
    if (t === 'CNY' && st && st.usdRate > 0) return { key: 'USD', displayKey: 'CNY', label: '人民币', sym: '¥', suffix: '', rate: st.usdRate, dec: 2, tokens: false, native: false };
    if (t && FIAT_META[t] && t !== 'USD') {
      var fm2 = FIAT_META[t];
      return { key: fm2.key, label: fm2.label, sym: fm2.sym, suffix: '', rate: 1, dec: fm2.dec, tokens: false, native: true };
    }
    return { key: 'USD', label: '美元', sym: '$', suffix: '', rate: 1, dec: 2, tokens: false, native: true };
  }
  function assetBucketOf(st) {
    var c = dispCur(st);
    if (c.tokens) return { key: 'TOKENS', label: 'Tokens 额度', sym: '', suffix: ' tok', dec: 0, order: 20, compactTokens: true };
    if (c.points) return { key: 'POINTS', label: '积分资产', sym: '', suffix: ' 积分', dec: 0, order: 15 };
    if (c.requests) return { key: 'REQUESTS', label: '次卡/请求数', sym: '', suffix: ' 次', dec: 0, order: 18 };
    if (c.custom) return { key: c.key, label: c.sym + ' 资产', sym: c.sym, suffix: '', dec: 2, order: 30 };
    var fk = c.key || 'USD';
    var fm = FIAT_META[fk] || FIAT_META.USD;
    return { key: fm.key, label: fm.label, sym: fm.sym, suffix: '', dec: fm.dec, order: fm.order };
  }
  function formatAssetBucketVal(bucket, amt) {
    if (!bucket || amt == null || !isFinite(Number(amt))) return '—';
    var n = Number(amt);
    if (bucket.compactTokens) return fmtCompactTokensStr(n);
    if (bucket.key === 'POINTS' || bucket.key === 'REQUESTS') {
      var decP = Math.abs(n - Math.round(n)) < 0.005 ? 0 : 2;
      return fmtNum(n, decP, '', bucket.suffix || '');
    }
    return fmtNum(n, bucket.dec != null ? bucket.dec : 2, bucket.sym || '', bucket.suffix || '');
  }
  function dispVal(st, usdVal) {
    if (usdVal == null) return null;
    var c = dispCur(st);
    if (c.tokens) return usdVal * ((st && st.quotaPerUnit) || 500000);
    return usdVal * c.rate;
  }
  function fmtNumHtml(v, dec, prefix, suffix) {
    var t = fmtNum(v, dec, '', '');
    if (t === '—') return esc(prefix || '') + t + esc(suffix || '');
    var dot = t.indexOf('.');
    if (dot < 0) return esc(prefix || '') + esc(t) + esc(suffix || '');
    return esc(prefix || '') + esc(t.slice(0, dot)) + '<span class="money-dec">' + esc(t.slice(dot)) + '</span>' + esc(suffix || '');
  }
  function fmtMoneyHtml(st, usdVal) {
    if (usdVal == null) return '—';
    var c = dispCur(st), dv = dispVal(st, usdVal);
    if (c.tokens) return esc(fmtCompactTokensStr(dv));
    if (c.points) return fmtNumHtml(dv, Math.abs(dv - Math.round(dv)) < 0.005 ? 0 : 2, '', ' 积分');
    if (c.requests) return fmtNumHtml(dv, 0, '', ' 次');
    return fmtNumHtml(dv, c.dec != null ? c.dec : 2, c.sym, '');
  }
  function fmtMoney(st, usdVal, dec) {
    if (usdVal == null) return null;
    var c = dispCur(st), dv = dispVal(st, usdVal);
    if (c.tokens) return fmtCompactTokensStr(dv);
    if (c.points) return fmtNum(dv, Math.abs(dv - Math.round(dv)) < 0.005 ? 0 : 2, '', ' 积分');
    if (c.requests) return fmtNum(dv, 0, '', ' 次');
    return fmtNum(dv, dec == null ? (c.dec != null ? c.dec : 2) : dec, c.sym, '');
  }
  function fmtMoneyDelta(st, delta) {
    var c = dispCur(st), dv = dispVal(st, Math.abs(delta));
    var sign = delta >= 0 ? '+' : '−';
    if (c.tokens) return sign + fmtCompactTokensStr(dv);
    if (c.points) return sign + fmtNum(dv, Math.abs(dv - Math.round(dv)) < 0.005 ? 0 : 2, '', ' 积分');
    if (c.requests) return sign + Math.round(dv) + ' 次';
    return sign + fmtNum(dv, c.dec != null ? c.dec : 2, c.sym, '');
  }
  function balAttrs(st, usdVal) {
    var c = dispCur(st), dv = dispVal(st, usdVal);
    if (c.tokens) return ' data-count="' + dv + '" data-dec="0" data-suffix=" tok"';
    if (c.points) return ' data-count="' + dv + '" data-dec="' + (Math.abs(dv - Math.round(dv)) < 0.005 ? 0 : 2) + '" data-suffix=" 积分"';
    if (c.requests) return ' data-count="' + dv + '" data-dec="0" data-suffix=" 次"';
    return ' data-count="' + dv + '" data-dec="' + (c.dec != null ? c.dec : 2) + '" data-prefix="' + esc(c.sym) + '"';
  }
  /* /api/status 一次读取合并落缓存：换算率（通道四）＋展示货币
     配置同源同读，别为货币再发一次请求 */
  function applyStatusData(st, d) {
    if (!d) return;
    /* v2.5.3：落缓存时刻打戳——refreshStation 的「货币每刷必读」
       据此判断本轮刷新里 status 是否已经真读过（读过就不重复发） */
    st._statusAt = Date.now();
    var q = Number(d.quota_per_unit);
    if (q > 0) { st.quotaPerUnit = q; st.quotaDay = todayStr(); }
    if (d.quota_display_type) st.dispType = String(d.quota_display_type).toUpperCase();
    var r = Number(d.usd_exchange_rate);
    if (r > 0) st.usdRate = r;
    if (d.custom_currency_symbol) {
      var cleanSym = String(d.custom_currency_symbol).replace(/[<>"'&`\\]/g, '').trim().slice(0, 6);
      if (cleanSym) st.customSymbol = cleanSym;
    }
    var cr = Number(d.custom_currency_exchange_rate);
    if (cr > 0) st.customRate = cr;
    if (d.version && /^v?1\./i.test(String(d.version).trim()) && !st.loginPath) {
      st.loginPath = '/sign-in';
    }
    var _ckEnRaw = ('checkin_enabled' in d) ? d.checkin_enabled
      : (('enable_checkin' in d) ? d.enable_checkin
        : (('check_in_enabled' in d) ? d.check_in_enabled
          : (('checkinEnabled' in d) ? d.checkinEnabled : undefined)));
    if (_ckEnRaw === false) {
      markSiteCheckinDisabledBySite(st, '/api/status 返回签到未开启');
    } else if (_ckEnRaw === true) {
      clearSiteCheckinDisabledBySite(st);
    }
  }
  function stationLoginUrl(st) {
    var org = siteOrigin(st);
    if (!org) return '';
    if (st && st.loginPath && st.loginPath.charAt(0) === '/') return org + st.loginPath;
    var h = hostOf(st && (st.siteUrl || st.webUrl) || '').toLowerCase();
    if (h === 'freegg.app' || h === 'wududu.edu.kg') return org + '/sign-in';
    return org + '/login';
  }
  function fmtTime(ts) {
    var d = new Date(ts);
    var h = d.getHours(), m = d.getMinutes();
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }
  /* F-10 修复：跨天更新时间带日期，陈旧缓存一眼可辨 */
  function fmtUpdTime(ts) {
    if (!ts) return '';
    var d = new Date(ts), now = new Date();
    var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    return sameDay ? fmtTime(ts) : ((d.getMonth() + 1) + '-' + d.getDate() + ' ' + fmtTime(ts));
  }
  function hostOf(url) {
    var m = String(url || '').replace(/^https?:\/\//i, '').split('/')[0];
    return m || String(url || '');
  }

  /* 生效数据：live（真拉）覆盖 seed（种子）；会话量自 v2.3.1 起由适配器
     真实读取（New API 日志实算 / Sub2 stats 字段），live 没带才待接入 */
  function effData(st) {
    var s = st.seed || {};
    var d = {
      balance: s.balance != null ? s.balance : null,
      today: s.today != null ? s.today : null,
      total: s.total != null ? s.total : null,
      requests: s.requests != null ? s.requests : null,
      avg: s.avg != null ? s.avg : null,
      avgDec: s.avgDec || 2,
      prop: s.prop != null ? s.prop : null,
      propLabel: s.propLabel || null,
      sess: s.sess || null,
      keyQuota: null,
      balFromKey: false
    };
    if (st.live) {
      d.balance = st.live.balance;
      d.total = st.live.totalCost;
      d.requests = st.live.requests;
      d.today = st.live.todayCost;
      /* v2.5.2 余额两口径：live.balance 是钱包余额、live.keyQuota
         是钥额度，分开存不混加；钱包缺位时详情/总览的头号数字才
         回落到钥额度剩余，并打 balFromKey 标记让详情页把口径说
         清（标签换「钥额度」＋小字注记），不许拿钥额度冒充钱包 */
      d.keyQuota = st.live.keyQuota || null;
      if (d.balance == null && d.keyQuota && d.keyQuota.remaining != null) {
        d.balance = d.keyQuota.remaining;
        d.balFromKey = true;
      }
      var _lsObj = (st.localSpend && typeof st.localSpend === 'object') ? st.localSpend : null;
      var _stDayLs = typeof stationTodayStr === 'function' ? stationTodayStr(st) : todayStr();
      var _hasBalForDelta = d.balance != null && isFinite(Number(d.balance));
      var _skipDeltaOnFail = !!(!_hasBalForDelta && st.sessionError);
      if (d.today == null && !_skipDeltaOnFail && (_lsObj || _hasBalForDelta)) {
        d.today = _lsObj ? (_lsObj.day === _stDayLs ? (Number(_lsObj.today) || 0) : 0) : 0;
        d.costFromDelta = true;
      }
      if (d.total == null && !_skipDeltaOnFail && (_lsObj || _hasBalForDelta)) {
        d.total = _lsObj ? (Number(_lsObj.total) || 0) : 0;
        d.costFromDelta = true;
      }
      if (d.requests == null && d.costFromDelta && (_lsObj || _hasBalForDelta)) {
        d.requests = _lsObj ? (Number(_lsObj.drops) || 0) : 0;
        d.reqFromDelta = true;
      }
      d.avg = (d.requests > 0 && d.total != null)
        ? d.total / d.requests : null;
      d.avgDec = (d.avg != null && Math.abs(d.avg) < 0.1) ? 3 : 2;
      d.sess = st.live.sess || null;
      var cpLive = calcCostProp(d.today, d.total);
      d.prop = cpLive.prop;
      d.propLabel = cpLive.label;
    } else if (d.today != null && d.total != null) {
      var cpSeed = calcCostProp(d.today, d.total);
      d.prop = cpSeed.prop;
      d.propLabel = cpSeed.label;
    }
    return d;
  }
  function calcCostProp(today, total) {
    if (today == null || total == null || !isFinite(today) || !isFinite(total)) {
      return { prop: null, label: null };
    }
    var td = Math.max(0, Number(today));
    var tt = Math.max(0, Number(total));
    if (tt <= 1e-9) {
      return td > 1e-9 ? { prop: 100, label: '100%' } : { prop: 0, label: '0%' };
    }
    var rawP = (td / tt) * 100;
    var p = Math.min(100, Math.max(0, rawP));
    var label;
    if (p <= 0) {
      label = '0%';
    } else if (p < 0.1) {
      label = '<0.1%';
    } else if (p < 10) {
      var p1 = Math.round(p * 10) / 10;
      label = p1 >= 10 ? '10%' : (p1.toFixed(1) + '%');
    } else if (p >= 99.5 && rawP < 100 - 1e-6) {
      label = '99.9%';
    } else if (p >= 100) {
      label = '100%';
    } else {
      label = Math.round(p) + '%';
    }
    return { prop: p, label: label };
  }
  function liveUpdatedToday(st) {
    if (!st || !st.live || !st.live.updatedAt) return false;
    var updDay = fmtLocalDate(new Date(st.live.updatedAt));
    return updDay === todayStr() || updDay === stationTodayStr(st);
  }
  function connectedCount() {
    return stations.filter(function (st) { return stationConnected(st); }).length;
  }
  /* 总览第三格口径（v2.3.1 修正标注）：加总的是每站累计请求数
     （New API 的 request_count / Sub2 的 total_requests，都是累计值），
     此前误标「今日请求」——数字没错、标签错了，现统一标「累计请求」。 */
  /* ---------- 签到状态带日期戳（v2.3.1） ----------
     checkin 字段为 done 必须同时有 checkinDay 戳（本地日期 'YYYY-MM-DD'）
     且等于今天才算「今日已签」；昨天的 done、旧存档无戳的 done 一律
     按未签处理——此前 done 永不过期，隔天还显示已签到（用户实报）。 */
  /* 已知限制（v2.3.2 注，Q5）：日期戳用设备本地时区。站点服务器时区
     可能与设备不同，跨日边界附近（如服务器已过零点、设备未过，或反之）
     「今日已签」判定可能差一天；逻辑暂不改，排查跨日异常时先看这条。
     v2.5.4（裁定 P0-1）部分收口：刷新回包的 HTTP Date 头按站留存
     服务器时钟信号（noteServerDate/stationTodayStr），本站「今日」
     在有信号时以服务器时钟为准、无信号回落本地日期。残余边界：
     Date 头不带服务器时区——服务器与设备时区分属不同日界、但
     两边时钟对「今天是几号」恰好一致的情形仍不可判，这是该信号
     的固有边界；设备时钟跑偏、或服务器时钟与设备对日期不一致
     时，本信号能纠正。 */
  function fmtLocalDate(d) {
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }
  function todayStr() {
    return fmtLocalDate(new Date());
  }
  /* 假检测全查：触发检测 diag 只认今日。昨日的绿灯/异常是旧证据，
     计数与标签一律降为未实测待重测，不冒充今日可触发。 */
  function ckDiagStale(dg, st, nowMs) {
    /* diag 时区机制：按本站「今日」口径判（有服务器时钟信号走站时区
       外推 stationDayAt/stationTodayStr，无信号回落本地），与落戳/
       checkinToday 同框；无 at/远未来戳一律陈旧，不冒充今日绿。 */
    if (!dg || !dg.at) return true;
    var t = Number(dg.at);
    var now = (nowMs != null && isFinite(Number(nowMs))) ? Number(nowMs) : Date.now();
    if (!isFinite(t) || t <= 0 || t - now > 36 * 3600 * 1000) return true;
    if (st && typeof stationDayAt === 'function' && typeof stationTodayStr === 'function') {
      return stationDayAt(st, t) !== stationTodayStr(st);
    }
    return fmtLocalDate(new Date(t)) !== todayStr();
  }
  /* v2.5.4 服务器日期信号：noteServerDate 在刷新传输的收口处被
     调用（stationFetcher 三路、令牌路 fetcher、status 枪），把回
     包 Date 头折算的服务器瞬时时刻（_srvMs）与本机接收时刻
     （_srvRecvMs）按站留存；stationTodayStr 按本机流逝外推服务
     器当前时刻、再按设备本地时区取日期——与 userObjCheckinDate
     折算服务器时间戳同框，两个服务器日期来源不互相打架。
     落戳（markCheckinDone）与判定（checkinToday）同用本站口
     径，不许一写一读两个框。_srvMs/_srvRecvMs 均为绝对毫秒，
     随 stations 持久化、跨重启外推仍成立 */
  function noteServerDate(st, res) {
    if (!st || !res || !res.date) return;
    var ms = Date.parse(res.date);
    if (isNaN(ms)) return;
    st._srvMs = ms;
    st._srvRecvMs = Date.now();
  }
  function stationClockOffsetMs(st) {
    if (!st || !st._srvMs || !st._srvRecvMs) return 0;
    var off = Number(st._srvMs) - Number(st._srvRecvMs);
    return (!isFinite(off) || Math.abs(off) > 36 * 3600 * 1000) ? 0 : off;
  }
  function stationExplicitTzOffsetMin(st) {
    if (!st) return null;
    var root = st._parentSt || st;
    var raw = st.tzOffsetMin != null ? st.tzOffsetMin : root.tzOffsetMin;
    if (raw === '' || raw === null || raw === undefined) return null;
    var n = Number(raw);
    if (!isFinite(n) || n < -720 || n > 840) return null;
    return Math.round(n);
  }
  function fmtUtcDate(d) {
    var m = d.getUTCMonth() + 1, day = d.getUTCDate();
    return d.getUTCFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
  }
  function stationNowDateParts(st, tsMs) {
    var baseTs = (tsMs != null && isFinite(Number(tsMs)) && Number(tsMs) > 0) ? Number(tsMs) : Date.now();
    var tzMin = stationExplicitTzOffsetMin(st);
    if (tzMin !== null) {
      var dUtc = new Date(baseTs + tzMin * 60000);
      return { day: fmtUtcDate(dUtc), hour: dUtc.getUTCHours(), minute: dUtc.getUTCMinutes(), source: 'tz', tzOffsetMin: tzMin };
    }
    var off = stationClockOffsetMs(st);
    var dLoc = new Date(baseTs + off);
    return { day: fmtLocalDate(dLoc), hour: dLoc.getHours(), minute: dLoc.getMinutes(), source: off ? 'server' : 'local', tzOffsetMin: null };
  }
  function formatStationTzLabel(st) {
    var tzMin = stationExplicitTzOffsetMin(st);
    if (tzMin !== null) {
      var sign = tzMin >= 0 ? '+' : '-';
      var abs = Math.abs(tzMin);
      var hh = Math.floor(abs / 60), mm = abs % 60;
      return 'UTC' + sign + hh + (mm ? (':' + (mm < 10 ? '0' : '') + mm) : '');
    }
    return stationClockOffsetMs(st) ? '服务器时钟' : '本机时区';
  }
  function parseCheckinWindowMin(str) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
    if (!m) return null;
    var hh = Number(m[1]), mm = Number(m[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return hh * 60 + mm;
  }
  function isWithinStationCheckinWindow(st, tsMs) {
    if (!st) return { ok: true, configured: false };
    var root = st._parentSt || st;
    var startStr = String(st.ckWindowStart != null ? st.ckWindowStart : (root.ckWindowStart || '')).trim();
    var endStr = String(st.ckWindowEnd != null ? st.ckWindowEnd : (root.ckWindowEnd || '')).trim();
    var sMin = parseCheckinWindowMin(startStr), eMin = parseCheckinWindowMin(endStr);
    if (sMin === null || eMin === null || sMin === eMin) return { ok: true, configured: false };
    var parts = stationNowDateParts(st, tsMs);
    var curMin = parts.hour * 60 + parts.minute;
    var inWin = sMin < eMin ? (curMin >= sMin && curMin <= eMin) : (curMin >= sMin || curMin <= eMin);
    return { ok: inWin, configured: true, start: startStr, end: endStr, tzLabel: formatStationTzLabel(st) };
  }
  function stationDayAt(st, tsMs, explicitOffsetMs) {
    var baseTs = (tsMs != null && isFinite(Number(tsMs)) && Number(tsMs) > 0) ? Number(tsMs) : Date.now();
    var tzMin = (typeof stationExplicitTzOffsetMin === 'function') ? stationExplicitTzOffsetMin(st) : null;
    if (tzMin !== null && explicitOffsetMs == null && typeof fmtUtcDate === 'function') {
      return fmtUtcDate(new Date(baseTs + tzMin * 60000));
    }
    var off = (explicitOffsetMs != null && isFinite(Number(explicitOffsetMs))) ? Number(explicitOffsetMs) : stationClockOffsetMs(st);
    if (Math.abs(off) > 36 * 3600 * 1000) off = 0;
    return fmtLocalDate(new Date(baseTs + off));
  }
  function stationTodayStr(st, acct) {
    var tzMin = (typeof stationExplicitTzOffsetMin === 'function') ? stationExplicitTzOffsetMin(st) : null;
    if (tzMin !== null && typeof fmtUtcDate === 'function') return fmtUtcDate(new Date(Date.now() + tzMin * 60000));
    var clockSrc = (acct && acct._srvMs && acct._srvRecvMs) ? acct : st;
    var _off = stationClockOffsetMs(clockSrc);
    if (_off) return fmtLocalDate(new Date(Date.now() + _off));
    /* v2.5.4（裁定 P3-5）：无服务器日期信号、回落本地日期必须
       留痕——否则事后无从区分本站「今日」用的是哪种口径。经
       connLog 记一笔 srvDate:fallback-local，按站当日去重
       （_srvFbDay 戳，一天至多一笔，不许每次判定都刷日志） */
    /* v3.4.0 审计修复：本地日期回落只记在 st._srvFbDay，不再污染 cred.connLog */
    if (st && st.id) {
      var fbDay = todayStr();
      if (st._srvFbDay !== fbDay) st._srvFbDay = fbDay;
    }
    return todayStr();
  }
  /* v2.3.8 粘性口径（全站统一）：当天已确认的 done 是粘性的——本函数
     是 checkin/checkinDay 的唯一写入口，任何刷新/捕捉路径「没读到签到
     证据」时只能不写，绝不许把已落盘的当天 done 清回 todo；回落只发生
     在 checkinToday 的日期比较上（跨天自然失效）。逐站自查（v2.3.8）：
     casa/星驰/omniai/AgentRouter 均有服务端证据回捕路径（签到状态接口
     /claimed 字段/userRaw），且无任何路径写 todo；freegg 无服务端证据，
     靠访问型签到两处入口（ckFreegg、doCheckin freegg 支）落戳。 */
  function clearStaleCkBatchEntry(st, forceClear) {
    if (!st || typeof ckBatch === 'undefined' || !ckBatch || !ckBatch.per) return;
    var ak = acctKeyOf(st);
    var isActive = !st._isRunner || st._acctId === (st._parentSt && st._parentSt.activeAcctId);
    if (ckBatch.running && !forceClear) {
      var curE = ckBatch.per[ak];
      if (curE && curE.phase === 'done' && curE.kind !== 'done' && curE.kind !== 'already' && checkinToday(st)) {
        ckBatch.per[ak] = { phase: 'done', kind: 'done', text: '今日已签' };
      }
      return;
    }
    delete ckBatch.per[ak];
    if (isActive) {
      delete ckBatch.per[st.id];
    }
  }
  function markCheckinDone(st, opts) {
    if (!st || isCheckinDisabled(st)) return;
    /* 签到锁续租失败（lost）：提交落戳前中止，不清防重守卫、不假已签，
       待状态复核定案；手动标记不受锁影响。 */
    if (st._ckLockState && st._ckLockState.lost && !(opts && opts.manual)) return false;
    ckClearSubmitGuard(st);
    if (typeof clearSiteCheckinDisabledBySite === 'function') clearSiteCheckinDisabledBySite(st);
    /* 今日已签已有证据：未核实防重复守卫、后台待确认/页面待处理及旧跳过原因一并清零 */
    delete st.ckReloginUnconfirmedAt;
    delete st.pageModePending; delete st.pageModePendingAt;
    delete st.checkinConfirmPending; delete st.checkinConfirmPendingAt;
    delete st.bgReasonCode; delete st.bgReasonText; delete st.bgReasonAt; delete st.bgReasonDay;
    delete st.bgCkSkipReason; delete st.bgCkSkipText; delete st.bgCkSkipAt;
    st.checkin = 'done';
    st.checkinDay = stationTodayStr(st, st && st._acctRef);
    if (typeof recordAcctCheckinDay === 'function') recordAcctCheckinDay(st, st.checkinDay);
    /* 执行已证实今日签到：失败/未实测橙 diag 同步绿灯，不再假橙；
       已实测绿 diag 保留原文（信息量更大）。mode 归一：旧 diag 的
       none/缺失不许带进绿灯，按本站实际模式（重登>首登>页面）落；
       手动标记如实写手动，不冒称执行核实。 */
    if (st.ckTriggerDiag && (!st.ckTriggerDiag.ok || st.ckTriggerDiag.unverifiedLive)) {
      var _prevMode = st.ckTriggerDiag.mode;
      var _mode = (_prevMode === 'page' || _prevMode === 'api' || _prevMode === 'relogin' || _prevMode === 'visit' || _prevMode === 'visible')
        ? _prevMode
        : ((typeof isReloginCk === 'function' && isReloginCk(st)) ? 'relogin'
          : ((typeof isVisitCk === 'function' && isVisitCk(st)) ? 'visit' : 'page'));
      st.ckTriggerDiag = { ok: true, kind: 'ok', mode: _mode, text: (opts && opts.manual) ? '今日已签到（手动标记）' : '今日已签到（执行已核实）', at: Date.now() };
    }
    clearStaleCkBatchEntry(st, true);
    if (typeof recomputeDailySummary === 'function') {
      try { recomputeDailySummary(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:3401', e); }
    }
  }
  function toggleManualCheckinDone(id) {
    var st = byId(id);
    if (!st || isCheckinDisabled(st)) return;
    var actA = activeAcctOf(st);
    var already = checkinToday(st);
    var _manDay = stationTodayStr(st, actA);
    if (already) {
      st.checkin = 'todo';
      st.checkinDay = '';
      if (st.ckWitnessDay === _manDay) st.ckWitnessDay = '';
      clearStaleCkBatchEntry(st, true);
      if (actA) {
        actA.checkin = 'todo';
        actA.checkinDay = '';
        if (actA.ckWitnessDay === _manDay) actA.ckWitnessDay = '';
      }
      if (typeof recomputeDailySummary === 'function') {
        try { recomputeDailySummary(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:3420', e); }
      }
      saveStations();
      syncAllViewsDynamic(st.id);
      tipMsg('已取消今日签到标记 · 可重新签到', 0, 'info');
    } else {
      st.ckManualDay = _manDay; /* 手动标记不污染 witness 亲历证据 */
      markCheckinDone(st, { manual: true });
      if (actA) {
        actA.checkin = st.checkin;
        actA.checkinDay = st.checkinDay;
        actA.ckManualDay = st.ckManualDay;
        actA.ckTriggerDiag = st.ckTriggerDiag;
        delete actA.ckReloginUnconfirmedAt;
      }
      saveStations();
      syncAllViewsDynamic(st.id);
      doHaptic('success');
      tipMsg('✓ 已手动标记今日签到成功 · 全站已同步');
    }
  }
  function syncAllViewsDynamic(id) {
    try { if (typeof recomputeDailySummary === 'function') recomputeDailySummary(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:3441', e); }
    if (id) {
      try { syncDetailInPlace(id); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:3443', e); }
    }
    try { syncOverviewInPlace(true); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:3445', e); }
    try {
      if (typeof syncToolsBodyInPlace === 'function') syncToolsBodyInPlace();
      else _toolsDirty = true;
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:3449', e); }
    try { if (typeof syncCkStatInline === 'function') syncCkStatInline(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:3450', e); }
    try {
      if (typeof renderCkList === 'function' && document.getElementById('ckOverlay') && document.getElementById('ckOverlay').classList.contains('open')) {
        renderCkList();
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:3455', e); }
    try {
      if (typeof renderCkHub === 'function' && document.getElementById('ckHubOverlay') && document.getElementById('ckHubOverlay').classList.contains('open')) {
        renderCkHub();
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:3460', e); }
  }
  /* 签到接线标记（v2.5.1 家族通用）：刷新探到该站确有签到模块（状态
     接口应答了签到形状）时，把自建站初始的 'pending'（待接入）升为
     'todo'（待签到）。这是 checkin 字段除 markCheckinDone 外唯一的
     写入口，纪律同 H3 粘性护栏：只许 pending→todo 单向升级——绝不
     写 done（那是 markCheckinDone 的专属、连日期戳原子落）、绝不
     把 done/todo 往回打、绝不碰 checkinDay。 */
  function markCheckinWired(st) {
    if (!st || isCheckinDisabled(st)) return;
    if (st.checkin === 'pending') st.checkin = 'todo';
  }
  function checkinToday(st) {
    if (!st || isCheckinDisabled(st)) return false;
    return st.checkin === 'done' && st.checkinDay === stationTodayStr(st);
  }
  /* v2.5.3 诚信硬规矩（2026-12-07 真机实报）：重登型站
     （AgentRouter 类）的站方 checked_in_today 类标志已被证明
     不可靠——00:19 批次仅凭该标志报「今日已签到」，实际没生效、
     用户仍须手动重登。该类站的已签断言只认 App 亲历证据：
     App 内走完重登流程＋重登前后余额差（或签到回包），落戳时
     记亲历日期 ckWitnessDay；标志单源在任何捕捉路径都不许落戳 */
  /* 一次性迁移（假检测第二轮 Q）：已知种子站的默认类型只在存量数据
     尚无显式配置（undefined）时补标成显式配置，之后判定纯配置驱动，
     不再靠站名/域名兜底——任意新站开 reloginCk/visitCk 走同一条链，
     用户显式关（false）永不被迁移打开。omniai 存量默认签到页
     /checkin/ 同理补 ckPageDefault；用户真改后显式 false 摘标，
     迁移不回标。loadStations 与清除配置恢复默认时调用。 */
  function migrateCkTypeDefaults(st) {
    if (!st) return st;
    var h = (typeof hostOf === 'function') ? String(hostOf(st.siteUrl || st.webUrl || '') || '').toLowerCase() : '';
    if (st.reloginCk === undefined
      && (st.id === 'agentrouter' || h === 'agentrouter.org' || h.endsWith('.agentrouter.org') || h === 'ps.air-outer.com')) {
      st.reloginCk = true;
    }
    if (st.visitCk === undefined
      && (st.id === 'freegg' || h === 'freegg.app' || h.endsWith('.freegg.app'))) {
      st.visitCk = true;
    }
    if (st.id === 'omniai' && st.ckPage === '/checkin/' && st.ckPageDefault === undefined) {
      st.ckPageDefault = true;
    }
    return st;
  }
  function isReloginCk(st) {
    return !!(st && st.reloginCk === true);
  }
  /* 机会性读取用户对象里的布尔签到字段：候选名依次探，命中 true 才回写；
     字段不存在/不是 true 一律不动——宁可漏报，不许误判已签。 */
  var CHECKIN_FIELDS = ['checked_in', 'checked_in_today', 'checkin_today', 'is_checked_in'];
  /* 身份校验（v2.3.2，Q19/Q1 加固）：走签到采信前先确认对象真是用户
     对象——带 id（非空、非 -1）或 email/username 任一，才采信它的签到
     字段；来路不明的响应体（错误页对象、别的接口的数据）不许凭一个
     checked_in 就把站标成已签。不做按站字段白名单（无实证数据）。 */
  function userHasIdentity(obj) {
    if (!obj || typeof obj !== 'object') return false;
    if (obj.id != null && String(obj.id) !== '' && String(obj.id) !== '-1') return true;
    if (typeof obj.email === 'string' && obj.email !== '') return true;
    if (typeof obj.username === 'string' && obj.username !== '') return true;
    return false;
  }
  /* 日期防线（v2.3.3）：localStorage 现存的用户对象可能是站点前端在
     某次登录时写入的旧快照——checked_in 残留 true 不等于今天签过。
     采信规则：对象若自带签到日期类字段（下表候选），先折算成本地
     'YYYY-MM-DD'；折算出的日期不是今天 → 判昨日残留，不采信（记
     一条诊断）；带日期且是今天、或根本没有日期字段，才按今日采信
     （无日期字段时无从证伪，沿用机会性口径）。self/me 等服务器新鲜
     响应同走此校验：字段 true 但日期是昨天的自相矛盾数据一样不采信。
     数值只按「像时间戳」（>1e8）才折算，免得计数字段被误当纪元时间。 */
  var CHECKIN_DATE_FIELDS = ['checked_in_date', 'checkin_date', 'last_checkin_date',
    'last_checkin_at', 'checked_in_at', 'checkin_time', 'last_checkin'];
  function userObjCheckinDate(obj) {
    for (var i = 0; i < CHECKIN_DATE_FIELDS.length; i++) {
      var v = obj[CHECKIN_DATE_FIELDS[i]];
      if (v == null || v === '') continue;
      if (typeof v === 'number' && isFinite(v) && v > 1e8) {
        var d = new Date(v > 1e11 ? v : v * 1000);
        if (!isNaN(d.getTime())) return { str: fmtLocalDate(d), field: CHECKIN_DATE_FIELDS[i] };
        continue;
      }
      if (typeof v === 'string') {
        var m = v.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
        if (m) {
          var mm = Number(m[2]), dd = Number(m[3]);
          return { str: m[1] + '-' + (mm < 10 ? '0' : '') + mm + '-' + (dd < 10 ? '0' : '') + dd,
                   field: CHECKIN_DATE_FIELDS[i] };
        }
        var t = Date.parse(v);
        if (!isNaN(t)) return { str: fmtLocalDate(new Date(t)), field: CHECKIN_DATE_FIELDS[i] };
      }
    }
    return null;
  }
  function noteCheckinFromUser(st, obj) {
    if (isReloginCk(st)) return; /* 重登型：标志不可靠，禁单源落戳 */
    if (!obj || typeof obj !== 'object') return;
    if (!userHasIdentity(obj)) return;
    var todayObj = obj.stats && typeof obj.stats.checked_in_today === 'boolean' ? obj.stats : obj;
    if (todayObj.checked_in_today === false || todayObj.claimed_today === false || todayObj.checkin_today === false) return;
    for (var i = 0; i < CHECKIN_FIELDS.length; i++) {
      var v = obj[CHECKIN_FIELDS[i]];
      if (v === true) {
        var cd = userObjCheckinDate(obj);
        var bareCheckedInNeedsDate = (CHECKIN_FIELDS[i] === 'checked_in' || CHECKIN_FIELDS[i] === 'is_checked_in');
        if (bareCheckedInNeedsDate && !cd) {
          st._checkinProbeDiag = CHECKIN_FIELDS[i] + ':bare-no-date';
          return; /* 裸 checked_in 旧快照无日期不落戳、不清守卫 */
        }
        /* v2.5.4：服务器自带日期字段与本站「今日」口径比对（服
           务器日期判服务器新鲜度，不拿设备日期当尺子） */
        if (cd && cd.str !== stationTodayStr(st)) {
          st._checkinProbeDiag = cd.field + ':stale-date';
          return;
        }
        markCheckinDone(st); return;
      }
      /* 候选字段命中但不是布尔值（如字符串 'true'、数字 1）：把字段名与
         原始值类型记进本机诊断字段（只存本机、不上报），便于日后排查；
         布尔 false 是明确的「未签」，不记，免得诊断字段全是噪声（Q3）。 */
      if (v != null && typeof v !== 'boolean') {
        st._checkinProbeDiag = CHECKIN_FIELDS[i] + ':' + typeof v;
      }
    }
  }
  function noteCheckinFromUserJson(st, raw) {
    if (raw == null) return;
    var o = raw;
    if (typeof raw === 'string') {
      try { o = JSON.parse(raw); } catch (e) { return; }
    }
    noteCheckinFromUser(st, o);
  }
  function checkinHtml(st) {
    if (isCheckinDisabled(st)) return '已关签到';
    if (checkinToday(st)) return '<span class="ok">已签到</span>';
    if (st.checkin === 'todo' || st.checkin === 'done') return '<span class="warn">待签到</span>';
    return '待接入';
  }
  function miniStatus(st) {
    var isMultiM = ensureAccounts(st).length > 1;
    var cke = (typeof ckBatch !== 'undefined' && ckBatch.per)
      ? (isMultiM ? ckBatch.per[acctKeyOf(st)] : (ckBatch.per[acctKeyOf(st)] || ckBatch.per[st.id])) : null;
    if (cke) {
      if (cke.phase === 'doing') return { dot: '', html: '签到中…' };
      if (cke.phase === 'done') {
        if (cke.kind !== 'done' && cke.kind !== 'already' && checkinToday(st)) {
          /* 单一数据源防串味：详情/手动/余额加减已确认今日已签，总览绝不残留旧失败 */
          return { dot: 'live', html: '<span class="ok">今日已签</span>' };
        }
        var cls = (cke.kind === 'done' || cke.kind === 'already') ? 'ok'
          : (cke.kind === 'fail') ? 'err' : 'warn';
        return { dot: (cke.kind === 'done' || cke.kind === 'already') ? 'live' : '',
                 html: '<span class="' + cls + '">' + esc(cke.text) + '</span>' };
      }
    }
    if (st.state === 'loading') return { dot: '', html: '更新中…' };
    /* v2.4.0（10-D）：自动重登今日落戳受阻且处于掉线态 → 总览露脸
       「需重新登录」，优先级压过部分数据/待接入等普通状态；
       详情页有完整原因，总览只给这四个字。
       口径差异（故意不同，勿统一）：此处是总览状态展示，只认当天
       落戳——跨天的旧阻断不长期占用总览显眼位；而详情页 10-F 引导
       让位不分当天/跨天（只要阻断在位就不让通用引导盖掉它）。一处
       管「展示多久」、一处管「别盖住原因」，语义不同（Q 第二轮注） */
    var _msExp = st.state === 'needlogin' || (typeof resolveAcctLoginView === 'function' && resolveAcctLoginView(st).expired);
    if (_msExp && st.reloginBlock &&
        (st.reloginBlockDay === todayStr() || reloginBlockedNow(st, false))) {
      return { dot: '', html: '<span class="warn">需重新登录</span>' };
    }
    if (_msExp) return { dot: '', html: '<span class="warn">待登录</span>' };
    if (st.state === 'error') return { dot: '', html: '<span class="err">接口未通</span>' };
    /* v2.3.7：累计字段没读齐的站不许标满格实时——只报部分数据 */
    if (st.live && st.live.cumMissing) return { dot: 'live', html: '部分同步 · ' + fmtTime(st.live.updatedAt) };
    if (st.live) return { dot: 'live', html: '更新于 ' + fmtUpdTime(st.live.updatedAt) };
    if (st.models) return { dot: 'live', html: '已接入 · ' + st.models.length + ' 模型' };
    if (st.dataKind === 'demo') return { dot: '', html: checkinHtml(st) };
    if (st.dataKind === 'partial') return { dot: '', html: '待接入 · 登录后更新' };
    if (st.dataKind === 'real') return { dot: '', html: '待接入 · ' + checkinHtml(st) };
    return { dot: '', html: '待接入' };
  }
  function tagFor(st) {
    if (st.state === 'loading') return { cls: 'site-tag load', text: '更新中' };
    var _lvTag = (typeof resolveAcctLoginView === 'function') ? resolveAcctLoginView(st) : null;
    if (st.state === 'needlogin' || (_lvTag && _lvTag.expired)) return { cls: 'site-tag', text: '待登录' };
    if (st.state === 'error') return { cls: 'site-tag err', text: '接口异常' };
    /* L4: 登录态读取遇网络超时/人机盾/拥堵时，禁止亮绿灯虚报「实时数据」 */
    if (st.webLogin && _lvTag && (_lvTag.state === 'net' || _lvTag.state === 'waf' || _lvTag.state === 'congested')) {
      return { cls: 'site-tag warn', text: _lvTag.state === 'waf' ? '人机盾拦截' : (_lvTag.state === 'congested' ? '渠道拥堵' : '读取超时') };
    }
    if (st.live) {
      var _ageMs = Date.now() - (Number(st.live.updatedAt) || 0);
      if (!st.live.updatedAt || _ageMs > 30 * 60 * 1000 || st.live.balanceStale) return { cls: 'site-tag', text: '缓存数据' };
      var _hasPrimaryBal = st.live.balance != null || st.live.unmetered ||
        (st.live.keyQuota && st.live.keyQuota.remaining != null) ||
        (st.live.points != null && Number(st.live.points) > 0);
      if (!_hasPrimaryBal) return { cls: 'site-tag warn', text: '余额暂缺' };
      return { cls: 'site-tag live', text: '实时数据' };
    }
    if (st.models) return { cls: 'site-tag live', text: '模型已接入' };
    if (st.dataKind === 'demo') return { cls: 'site-tag', text: '待接入' };
    return { cls: 'site-tag', text: '待接入' };
  }
  function noteFor(st) {
    if (st.state === 'error') return st.live ? '接口异常 · 显示上次数据' : '接口异常';
    if (st.state === 'needlogin' || (typeof resolveAcctLoginView === 'function' && resolveAcctLoginView(st).expired)) {
      if (st.reloginBlock) {
        return '需重新登录' + (st.reloginBlockText ? ' · ' + st.reloginBlockText : '');
      }
      return '登录已失效';
    }
    if (st.live) return '更新于 ' + fmtUpdTime(st.live.updatedAt);
    if (st.dataKind === 'demo') return '';
    var _nc = (typeof getCred === 'function') ? (getCred(st) || {}) : {};
    if (callKeysOf(_nc).length && !_nc.sessionOk && !_nc.webToken) return '直连可调用模型 · 余额/签到需登录';
    if (st.webLogin) return '登录后自动读取';
    return st.note || '';
  }

  /* ---------- 模板：总览 / 迷你行 / 详情（全部由清单生成） ---------- */
  var RF_SVG = '<svg class="rf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>';
  var CK_SVG = '<svg class="rf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line><polyline points="9 16 11 18 15 14"></polyline></svg>';
  var CN_SVG = '<svg class="rf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg>';
  var MDL_SVG = '<svg class="rf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>';
  var FK_SVG = '<svg class="rf-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"></path></svg>';

/* ================= v3.3.0：双 Tab 横滑导航（站点 ↔ 工具） ================= */
var activeTab = 'stations';
var isTabSliding = false;
var _tabSlideEndT = null;
var _ovDirty = false;
var _toolsDirty = false, _toolsWarmDay = '';
var _detailDirtyIds = {};

// 按住折叠按钮时优先保留点击目标，不让同步回包替换指尖下的 DOM。
var foldInputTimer = null;
function protectFoldInput(ms) {
  clearTimeout(foldInputTimer);
  foldInputTimer = setTimeout(function () {
    foldInputTimer = null;
    flushDeferredUiSyncs();
  }, ms);
}
function isMotionBusy() {
  return !!(foldInputTimer || tabSwiping || isTabSliding || drag || (typeof ptrActiveFlag !== 'undefined' && ptrActiveFlag) || (document.body && (document.body.classList.contains('detail-sliding') || document.body.classList.contains('msf-folding') || document.body.classList.contains('scrolling'))));
}
function flushDeferredUiSyncs() {
  if (isMotionBusy() || document.querySelector('#communityHost.open')) return;
  var dirtyKeys = Object.keys(_detailDirtyIds);
  if (dirtyKeys.length) {
    _detailDirtyIds = {};
    var curSt = current > 0 ? stations[current - 1] : null;
    if (curSt && dirtyKeys.indexOf(curSt.id) >= 0) syncDetailInPlace(curSt.id);
  }
  if (activeTab === 'stations' && _ovDirty && !current) {
    syncOverviewInPlace(true, { force: true });
  } else if (activeTab === 'tools' && _toolsDirty) {
    syncToolsBodyInPlace(false, true);
  }
  if (typeof ViewSync !== 'undefined' && ViewSync && typeof ViewSync.flush === 'function') {
    ViewSync.flush({ force: true });
  }
}
function markTabSliding(ms) {
  isTabSliding = true;
  document.body.classList.add('tab-sliding');
  clearTimeout(_tabSlideEndT);
  _tabSlideEndT = setTimeout(function slideEndCheck() {
    if (tabSwiping) { _tabSlideEndT = setTimeout(slideEndCheck, 120); return; }
    isTabSliding = false;
    document.body.classList.remove('tab-sliding');
    if (activeTab === 'tools') syncAllToolThumbs(false);
    flushDeferredUiSyncs();
  }, ms || 410);
}

var TAB_ORDER = ['stations', 'gateway', 'tools'];
function tabIndexOf(tab) { if (tab === 'chat') tab = 'gateway'; var idx = TAB_ORDER.indexOf(tab); return idx >= 0 ? idx : 0; }
function applyTabTrackClasses(track, bar, tab) {
  if (tab === 'chat') tab = 'gateway';
  if (track) { track.classList.toggle('at-gateway', tab === 'gateway'); track.classList.toggle('at-tools', tab === 'tools'); }
  if (bar) { bar.classList.toggle('at-gateway', tab === 'gateway'); bar.classList.toggle('at-tools', tab === 'tools'); bar.classList.remove('at-community'); }
}
/* DevTools深测修复：隐藏页 inert+aria-hidden 同步，设 inert 前先把焦点
   迁出（到目标导航钮或 blur 降级），防焦点落屏外/读屏遍历不可见页。
   时序：先迁焦点→aria-hidden→inert；打开反之先摘 inert 再 aria-hidden=false。 */
function jzSetHostInert(el, hidden, focusTarget) {
  if (!el) return;
  if (el.hasAttribute('inert') === hidden && el.getAttribute('aria-hidden') === String(hidden)) return;
  if (hidden) {
    var ae = document.activeElement;
    if (ae && ae !== document.body && el.contains(ae)) {
      var ft = (focusTarget && document.contains(focusTarget) && !el.contains(focusTarget)) ? focusTarget : null;
      if (ft) { try { ft.focus({ preventScroll: true }); } catch (eF) { try { ft.focus(); } catch (eF2) { typeof diagSwallow === 'function' && diagSwallow('a11y-focus', eF2); } } }
      else { try { ae.blur(); } catch (eB) { typeof diagSwallow === 'function' && diagSwallow('a11y-blur', eB); } }
    }
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('inert', '');
  } else {
    el.removeAttribute('inert');
    el.setAttribute('aria-hidden', 'false');
  }
}
// 导航时同步更新命中区域、焦点和选中态。绘制机会之后只补最后选中的可见页。
var tabWorkId = 0, tabWorkFrame = 0, tabWorkTimer = 0;
function afterTabFrame(tab, run) {
  var id = ++tabWorkId;
  if (tabWorkFrame) cancelAnimationFrame(tabWorkFrame);
  clearTimeout(tabWorkTimer);
  tabWorkFrame = requestAnimationFrame(function () {
    tabWorkFrame = 0;
    tabWorkTimer = setTimeout(function () {
      tabWorkTimer = 0;
      var cm = document.getElementById('communityHost');
      var visible = cm && cm.classList.contains('open') ? 'community' : activeTab;
      if (id !== tabWorkId || visible !== tab) return;
      var start = performance.now();
      try { run(); }
      catch (err) {
        if (tab === 'tools') _toolsDirty = true;
        if (tab === 'stations') _ovDirty = true;
        if (typeof diagSwallow === 'function') diagSwallow('tab:' + tab, err);
      } finally { switchTiming.work(tab, start); }
    }, 0);
  });
}
function resumeTabContent(tab) {
  if (tab === 'tools') {
    refreshVaultSecurityState();
    var warmed = _toolsWarmDay;
    _toolsWarmDay = '';
    if (warmed && warmed !== todayStr()) _toolsDirty = true;
    if (_toolsDirty) syncToolsBodyInPlace(false, true);
    else if (warmed) syncAllToolThumbs(false);
  } else if (tab === 'stations' && _ovDirty && !current) {
    syncOverviewInPlace(true, { force: true });
  } else if (tab === 'gateway' && typeof ensureGatewayTabReady === 'function') {
    ensureGatewayTabReady();
  }
}

// 仅保留最近 12 次切换的时长和固定页面代号。帧后回调是估算值，不能代表屏幕实际呈现时间。
var switchTiming = (function () {
  var rows = [];
  var names = {stations:'站点', gateway:'网关', tools:'工具', community:'分享', detail:'详情', filter:'筛选', panel:'栏目'};
  function begin(tab) {
    var t = performance.now(), click = window.event;
    if (click && click.type !== 'click' && click.type !== 'touchend') click = null;
    var row = {tab:tab, t:t, busy:typeof refreshing !== 'undefined' && refreshing,
      queue:click && click.timeStamp > 0 && click.timeStamp <= t ? Math.round(t-click.timeStamp) : null};
    if (window.mirrorPerf) mirrorPerf.tab(row,names[tab]);
    rows.unshift(row);
    if (rows.length > 12) rows.pop();
    requestAnimationFrame(function () {
      setTimeout(function () { row.frame = Math.round(performance.now() - t); }, 0);
    });
    return function () { row.js = Math.round(performance.now() - t); };
  }
  function show() {
    var el = document.getElementById('switchStats');
    if (!el) return;
    function ms(n) { return n == null ? '–' : String(n); }
    el.textContent = rows.map(function (r) {
      return names[r.tab] + (r.busy ? '·同步中' : '') + '  ' + [r.queue,r.js,r.frame,r.work].map(ms).join(' / ');
    }).join('\n') || '切换页面后可在这里查看。';
  }
  return {begin:begin, show:show, work:function (tab, start) {
    var r = rows[0];
    if (r && (r.tab === tab || (tab === 'stations' && r.tab === 'filter'))) r.work = Math.round(performance.now()-start);
  }};
})();

function switchTab(tab) {
  if (tab === 'chat') tab = 'gateway';
  if (TAB_ORDER.indexOf(tab) < 0) tab = 'stations';
  var finishSwitch = switchTiming.begin(tab);
  var cm = document.getElementById('communityHost');
  var fromCommunity = !!(cm && cm.classList.contains('open'));
  if (fromCommunity && typeof closeCommunity === 'function') closeCommunity(false, tab);
  var prevTab = activeTab;
  if (prevTab !== tab && tab !== 'stations' && manageMode) toggleManage();
  if (prevTab === 'gateway' && tab !== 'gateway' && typeof pauseGatewayTabIfNeeded === 'function') pauseGatewayTabIfNeeded();
  /* 防抖切页：离开站点页时待执行的搜索同步取消并标脏，回页 force 补齐，
     不在滑入动画中途整页更新；查询词已存 ovSearchQuery 不丢 */
  if (prevTab === 'stations' && tab !== 'stations' && typeof cancelOvSearchDebounce === 'function') cancelOvSearchDebounce();
  activeTab = tab; var changedTab = prevTab !== tab;
  if (typeof syncNativeBackIntercept === 'function') syncNativeBackIntercept();
  document.body.classList.toggle('tab-gateway', tab === 'gateway');
  document.body.classList.toggle('tab-tools', tab === 'tools');
  if (changedTab && !refreshing) resetPtrIndicator();
  /* 仅真实触摸横滑才挂 body.tab-sliding 门禁；点击切页走 MirrorSpringFold + afterTabFrame，立即清掉残留滑门禁 */
  if (isTabSliding || document.body.classList.contains('tab-sliding')) {
    clearTimeout(_tabSlideEndT);
    isTabSliding = false;
    document.body.classList.remove('tab-sliding');
  }
  var track = document.getElementById('tabTrack');
  if (track) {
    track.classList.remove('dragging');
    track.style.transform = '';
    if (fromCommunity) track.classList.add('cm-snap');
  }
  if (!fromCommunity && cm && !cm.classList.contains('open')) {
    /* 预泊未打开的分享页到对应侧，下次进入时 CSS transition 直接从精确方向滑入 */
    cm.classList.add('no-anim');
    cm.classList.toggle('from-left', tab === 'tools');
  }
  var nS = document.getElementById('navStations'), nG = document.getElementById('navGateway'), nT = document.getElementById('navTools');
  if (nS) { nS.classList.toggle('active', tab === 'stations'); nS.setAttribute('aria-current', tab === 'stations' ? 'page' : 'false'); }
  if (nG) { nG.classList.toggle('active', tab === 'gateway'); nG.setAttribute('aria-current', tab === 'gateway' ? 'page' : 'false'); }
  if (nT) { nT.classList.toggle('active', tab === 'tools'); nT.setAttribute('aria-current', tab === 'tools' ? 'page' : 'false'); }
  var pRoot = document.getElementById('pagesRoot'), pGw = document.getElementById('gatewayView'), pTools = document.getElementById('toolsView');
  var _navFocus = tab === 'tools' ? nT : (tab === 'gateway' ? nG : nS);
  [[pRoot, tab === 'stations'], [pGw, tab === 'gateway'], [pTools, tab === 'tools']].forEach(function (pair) {
    if (!pair[0]) return;
    jzSetHostInert(pair[0], !pair[1], _navFocus);
  });
  var bar = document.getElementById('liquidTabbar');
  applyTabTrackClasses(track, bar, tab);
  if (fromCommunity && track) {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (track && track.isConnected) track.classList.remove('cm-snap');
      });
    });
  }
  if ((changedTab || fromCommunity) && window.YouthMotion) YouthMotion.pulseTabLiquid(bar);
  if ((changedTab || fromCommunity) && window.MirrorSpringFold) {
    MirrorSpringFold.enterPage(tab === 'tools' ? pTools : tab === 'gateway' ? pGw : pRoot);
  }
  afterTabFrame(tab, function () { resumeTabContent(tab); });
  document.body.classList.remove('dock-compact');
  if (bar) {
    bar.classList.remove('dragging', 'dock-scrubbing', 'bar-pressing', 'bar-jelly');
    var pill = bar.querySelector('.tab-liquid-pill');
    if (pill) pill.style.transform = '';
    if ((changedTab || fromCommunity) && !reduceMotion.matches && fxMode !== 'simple') {
      requestAnimationFrame(function () {
        if (!bar.isConnected) return;
        bar.classList.add('bar-jelly');
        clearTimeout(bar._jellyT);
        bar._jellyT = setTimeout(function () { bar.classList.remove('bar-jelly'); }, 420);
        if (_navFocus && _navFocus.isConnected) {
          _navFocus.classList.remove('tab-bounce');
          _navFocus.classList.add('tab-bounce');
          clearTimeout(_navFocus._tbT);
          _navFocus._tbT = setTimeout(function () { _navFocus.classList.remove('tab-bounce'); }, 420);
        }
      });
    }
  }
  finishSwitch();
}

function stampEl(el, newSig) {
  if (!el || reduceMotion.matches || fxMode === 'simple') return;
  if (newSig !== undefined) {
    var s = String(newSig);
    var prev = el.getAttribute('data-stamp-sig');
    el.setAttribute('data-stamp-sig', s);
    if (prev == null || prev === s) return;
  }
  var now = Date.now();
  if (el._stampAt && now - el._stampAt < 350) return;
  el._stampAt = now;
  if (el._stampRaf) { cancelAnimationFrame(el._stampRaf); el._stampRaf = null; }
  clearTimeout(el._stampT);
  el.classList.remove('stamp-pop');
  el._stampRaf = requestAnimationFrame(function () {
    el._stampRaf = null;
    el.classList.add('stamp-pop');
    el._stampT = setTimeout(function () { el.classList.remove('stamp-pop'); }, 340);
  });
}
function popUpdatedNum(el) {
  if (!el || reduceMotion.matches || fxMode === 'simple') return;
  if (typeof el.animate === 'function') {
    safeAnimate(el, [
      { transform: 'scale3d(1, 1, 1)' },
      { transform: 'scale3d(1.07, 1.07, 1)', offset: 0.42 },
      { transform: 'scale3d(1, 1, 1)' }
    ], { duration: 240, easing: 'cubic-bezier(.22, 1, .36, 1)' });
    return;
  }
  el.classList.remove('num-tick-pop');
  requestAnimationFrame(function () {
    if (!el.isConnected) return;
    el.classList.add('num-tick-pop');
    clearTimeout(el._npT);
    el._npT = setTimeout(function () { el.classList.remove('num-tick-pop'); }, 260);
  });
}


function updateBarInPlace(fillEl, newTransform) {
  if (!fillEl || !newTransform) return;
  if (fillEl.style.transform === newTransform) return;
  fillEl.style.transform = newTransform;
}
function animateProgressBarsIn(rootEl) {
  if (!rootEl || reduceMotion.matches || fxMode === 'simple') return;
  var bars = rootEl.querySelectorAll('.ov-lh-bar > i, .prop-fill, .meta-bar > i, .ckstat-bar > i');
  var cap = Math.min(bars.length, 16);
  for (var i = 0; i < cap; i++) {
    var b = bars[i];
    if (!b || typeof b.animate !== 'function') continue;
    var tgt = b.style.transform || '';
    if (!tgt || /scaleX\(\s*0(?:\.0+)?\s*\)/i.test(tgt)) continue;
    safeAnimate(b, [{ transform: 'scaleX(0)' }, { transform: tgt }], {
      duration: 620, delay: i * 36, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'backwards'
    });
  }
}
function measurePillThumb(container, animate) {
  if (!container) return;
  var thumb = container.querySelector('.pill-seg-thumb');
  var active = container.querySelector('.on');
  var width = thumb && active && active.offsetWidth;
  if (!width) return;
  var tw = width + 'px', tt = 'translate3d(' + active.offsetLeft + 'px, 0, 0)';
  if (!animate && thumb.style.width === tw && thumb.style.transform === tt) return;
  return function () {
    thumb.classList.toggle('anim', !!animate && !reduceMotion.matches);
    thumb.style.width = tw;
    thumb.style.transform = tt;
  };
}
function syncPillThumb(container, animate) {
  var apply = measurePillThumb(container, animate);
  if (apply) apply();
}
function syncAllToolThumbs(animate) {
  // 先读完所有胶囊尺寸，再统一写入，避免每个控件触发一次布局。
  var boxes = document.querySelectorAll('#toolsBody .theme-seg, #toolsBody .auto-mode-bar, #prefSheet.open .theme-seg, #prefSheet.open .disp-presets, #gatewaySheet.open .gw-seg, #gatewaySheet.open .gw-tab-mini, .ov-mode-seg, #ckLedgerOverlay.open .ledger-chart-sw, #spendLedgerOverlay.open .ledger-chart-sw');
  var writes = Array.prototype.map.call(boxes, function (box) { return measurePillThumb(box, animate); });
  writes.forEach(function (apply) { if (apply) apply(); });
}

/* ================= 状态筛选（全部 / 正常 / 待签 / 异常） ================= */
var stationFilter = 'all';
try {
  var savedFilter = localStorage.getItem('relay_filter');
  if (savedFilter === 'ok' || savedFilter === 'todo' || savedFilter === 'warn' || savedFilter === 'direct') stationFilter = savedFilter;
} catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:3808', e); }
function acctIsWarn(st, a) {
  if (isAcctBanned(st, a)) return true;
  var aOff = isAcctUsageDisabled(st, a);
  var cs = aOff ? null : connSummaryFor(st, a);
  return a.state === 'error' || a.state === 'needlogin' || resolveAcctLoginView(st, a).expired || (cs && !cs.ok && !cs.staleModel && !cs.skipped);
}
function stationIsOk(st) {
  syncActiveToAccount(st);
  var accts = ensureAccounts(st);
  if (!stationConnected(st)) return false;
  return !accts.some(function (a) { return acctIsWarn(st, a); });
}
function stationIsWarn(st) {
  if (!st) return false;
  syncActiveToAccount(st);
  return ensureAccounts(st).some(function (a) { return acctIsWarn(st, a); });
}
var ovSearchQuery = '';
function stationIsPaidOrDirect(st) {
  if (!st) return false;
  var bm = billingModeOf(st);
  if (bm === 'payg' || bm === 'unmetered' || bm === 'subscription') return true;
  if (detectProviderKind(st)) return true;
  return isCheckinDisabled(st) || st.type === 'apikey';
}
function stationSearchMatch(st) {
  var q = String(ovSearchQuery || '').trim().toLowerCase();
  if (!q) return true;
  if (!st) return false;
  var hay = (String(st.name || '') + ' ' + String(st.siteUrl || '') + ' ' + String(st.apiBase || '') + ' ' +
    String(st.remark || '') + ' ' + String(st.customGroup || '') + ' ' +
    (typeof stationFamilyBadgeText === 'function' ? stationFamilyBadgeText(st) : '')).toLowerCase();
  if (hay.indexOf(q) >= 0) return true;
  if ((q === '收藏' || q === '★' || q === 'star') && st.starred) return true;
  if (Array.isArray(st.tags) && st.tags.some(function (tg) { return String(tg || '').toLowerCase().indexOf(q) >= 0; })) return true;
  if (st.remark && String(st.remark).toLowerCase().indexOf(q) >= 0) return true;
  if (Array.isArray(st.accounts) && st.accounts.some(function (a) {
    return a && String(a.label || '').toLowerCase().indexOf(q) >= 0;
  })) return true;
  if (Array.isArray(st.models)) {
    for (var i = 0; i < st.models.length; i++) {
      if (String(st.models[i] || '').toLowerCase().indexOf(q) >= 0) return true;
    }
  }
  return false;
}
var ovSearchExpanded = false;
function toggleOvSearchBar() {
  ovSearchExpanded = !ovSearchExpanded;
  if (!ovSearchExpanded && String(ovSearchQuery || '').trim()) {
    cancelOvSearch();
    return;
  }
  doHaptic('tick');
  syncOverviewInPlace(true, { fromFilter: true, force: true });
  if (ovSearchExpanded) {
    requestAnimationFrame(function () {
      var inp = document.getElementById('ovSearchInp');
      if (inp) { try { inp.focus(); } catch (eF) { diagSwallow('01:ovFocus', eF); } }
    });
  }
}
function onOvSearchFocus(focused) {
  var bar = document.getElementById('ovSearchBar');
  var wrap = document.getElementById('ovSearchRow');
  if (bar) bar.classList.toggle('focused', !!focused);
  if (wrap) wrap.classList.toggle('focused', !!focused);
  if (focused) {
    document.body.classList.add('ov-searching');
    var _cnc = document.getElementById('ovSearchCancel');
    if (_cnc) _cnc.tabIndex = 0;
  } else {
    if (typeof flushOvSearchDebounce === 'function') flushOvSearchDebounce();
    setTimeout(function () {
      var ae = document.activeElement;
      if (!ae || ae.id !== 'ovSearchInp') {
        document.body.classList.remove('ov-searching');
        var b2 = document.getElementById('ovSearchBar');
        var w2 = document.getElementById('ovSearchRow');
        if (b2) b2.classList.remove('focused');
        if (w2 && !String(ovSearchQuery || '').trim()) {
          w2.classList.remove('focused');
          var _cnc2 = document.getElementById('ovSearchCancel');
          if (_cnc2) _cnc2.tabIndex = -1;
        }
      }
    }, 120);
  }
}
function cancelOvSearch() {
  if (_ovSearchDebT) { clearTimeout(_ovSearchDebT); _ovSearchDebT = null; }
  ovSearchQuery = '';
  ovSearchExpanded = false;
  var inp = document.getElementById('ovSearchInp');
  if (inp) { inp.value = ''; inp.blur(); }
  var clr = document.getElementById('ovSearchClr');
  if (clr) { clr.classList.remove('show'); clr.tabIndex = -1; }
  var bar = document.getElementById('ovSearchBar');
  var wrap = document.getElementById('ovSearchRow');
  if (bar) bar.classList.remove('focused');
  if (wrap) wrap.classList.remove('focused');
  document.body.classList.remove('ov-searching');
  doHaptic('tick');
  syncOverviewInPlace(true, { fromFilter: true });
}
var _ovSearchDebT = null;
function flushOvSearchDebounce() {
  if (!_ovSearchDebT) return;
  clearTimeout(_ovSearchDebT); _ovSearchDebT = null;
  syncOverviewInPlace(true, { fromFilter: true });
}
function cancelOvSearchDebounce() {
  if (!_ovSearchDebT) return;
  clearTimeout(_ovSearchDebT); _ovSearchDebT = null;
  _ovDirty = true;
}
function onOvSearchInput(val) {
  ovSearchQuery = String(val || '');
  var clr = document.getElementById('ovSearchClr');
  if (clr) { clr.classList.toggle('show', !!ovSearchQuery.trim()); clr.tabIndex = ovSearchQuery.trim() ? 0 : -1; }
  if (_ovSearchDebT) clearTimeout(_ovSearchDebT);
  _ovSearchDebT = setTimeout(function () { _ovSearchDebT = null; syncOverviewInPlace(true, { fromFilter: true }); }, 90);
}
function clearOvSearch() {
  if (_ovSearchDebT) { clearTimeout(_ovSearchDebT); _ovSearchDebT = null; }
  ovSearchQuery = '';
  var inp = document.getElementById('ovSearchInp');
  if (inp) { inp.value = ''; inp.focus(); }
  var clr = document.getElementById('ovSearchClr');
  if (clr) { clr.classList.remove('show'); clr.tabIndex = -1; }
  doHaptic('tick');
  syncOverviewInPlace(true, { fromFilter: true });
}
function stationFilterTest(st) {
  syncActiveToAccount(st);
  if (!stationSearchMatch(st)) return false;
  var accts = ensureAccounts(st);
  if (stationFilter === 'ok') return stationIsOk(st);
  if (stationFilter === 'todo') return accts.some(function (a) { return acctCheckinTodo(st, a); });
  if (stationFilter === 'direct') return stationIsPaidOrDirect(st);
  if (stationFilter === 'warn') return accts.some(function (a) { return acctIsWarn(st, a); });
  return true;
}
var _FILTER_ORDER = { all: 0, ok: 1, todo: 2, direct: 2, warn: 3 };
function setFilter(f) {
  if (stationFilter === f) return;
  var finishSwitch = switchTiming.begin('filter');
  stationFilter = f;
  try { localStorage.setItem('relay_filter', f); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:3910', e); }
  var pg = document.getElementById('page-0');
  if (pg && current === 0 && !manageMode) {
    var btns = pg.querySelectorAll('#segWrap .seg-btn');
    Array.prototype.forEach.call(btns, function (b) {
      b.classList.toggle('on', b.getAttribute('data-f') === f);
    });
    syncSegThumb(true);
    _ovDirty = true;
    afterTabFrame('stations', function () {
      if (!current && !manageMode && _ovDirty) syncOverviewInPlace(true, { fromFilter: true, force: true });
    });
  } else {
    renderAll(null);
    syncSegThumb(false);
  }
  finishSwitch();
}
function syncSegThumb(animate) {
  if (!animate && typeof syncPillThumb === 'function') syncPillThumb(document.getElementById('ovModeSeg'), false);
  var wrap = document.getElementById('segWrap');
  var thumb = document.getElementById('segThumb');
  if (!wrap || !thumb) return;
  /* 位置由网格负责，点击时不强制回流。 */
  var slot = '0';
  Array.prototype.forEach.call(wrap.querySelectorAll('.seg-btn'), function (btn, index) {
    var pressed = btn.classList.contains('on');
    if (pressed) slot = String(index);
    if (btn.getAttribute('aria-pressed') !== String(pressed)) btn.setAttribute('aria-pressed', String(pressed));
  });
  if (thumb.dataset.slot === slot) return;
  if (animate && window.YouthMotion) YouthMotion.pulseSegLiquid(thumb, +slot - (+thumb.dataset.slot || 0));
  thumb.classList.toggle('anim', !!animate && !reduceMotion.matches);
  thumb.dataset.slot = slot;
}
function coldStartFilterFallback() {
  if (stationFilter === 'all' || !stations.length) return;
  if (stations.some(stationFilterTest)) return;
  stationFilter = 'all';
  try { localStorage.setItem('relay_filter', 'all'); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:3964', e); }
}

/* ================= 站点页前五折叠（默认显示 5 家，点按展开其余） ================= */
var VISIBLE_CAP = 5;
var ovExpanded = true;
var OV_VIEW_MODE_LS = 'relayOvViewModeV1';
var OV_CUSTOM_GRP_LS = 'relayOvCustomGrpV1';
var OV_GRP_COL_LS = 'relayOvGrpCollapsedV1';
var ovViewMode = 'group';
var ovUseCustomGroup = true;
var ovGrpCollapsedMap = null;
try {
  var _ovm = localStorage.getItem(OV_VIEW_MODE_LS);
  if (_ovm === 'flat' || _ovm === 'group') ovViewMode = _ovm;
  var _ovc = localStorage.getItem(OV_CUSTOM_GRP_LS);
  if (_ovc === '0') ovUseCustomGroup = false;
  var _ovg = localStorage.getItem(OV_GRP_COL_LS);
  if (_ovg) { var _ovgObj = JSON.parse(_ovg); if (_ovgObj && typeof _ovgObj === 'object') ovGrpCollapsedMap = _ovgObj; }
} catch (eOvGrp) { typeof diagSwallow === 'function' && diagSwallow('01:3983', eOvGrp); }
function saveOvGrpCollapsed() { try { localStorage.setItem(OV_GRP_COL_LS, JSON.stringify(ovGrpCollapsedMap || {})); } catch (eSgC) { typeof diagSwallow === 'function' && diagSwallow('01:3984', eSgC); } }
function normalizeCustomGroup(raw) { return String(raw == null ? '' : raw).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 16); }
function stationHasPaidTag(st) {
  if (!st) return false;
  if (String(st.stationKind || '').toLowerCase() === 'paid') return true;
  var cg = normalizeCustomGroup(st.customGroup || '');
  if (cg && (cg.indexOf('付费') >= 0 || cg.indexOf('自费') >= 0)) return true;
  var rm = (typeof normalizeRemark === 'function') ? normalizeRemark(st.remark || '') : String(st.remark || '').trim();
  if (rm) {
    var hasNeg = rm.indexOf('非付费') >= 0 || rm.indexOf('不付费') >= 0 || rm.indexOf('免付费') >= 0;
    if (!hasNeg && (rm.indexOf('付费') >= 0 || rm.indexOf('自费') >= 0)) return true;
  }
  if (Array.isArray(st.tags) && st.tags.some(function (tg) {
    var s = String(tg || '').trim();
    return s.indexOf('付费') >= 0 && s.indexOf('非付费') < 0;
  })) return true;
  return false;
}
function stationGroupInfo(st) {
  if (!st) return { key: 'fam:newapi', label: 'New API', custom: false, order: 20 };
  if (stationHasPaidTag(st)) {
    return { key: 'fam:付费中转', label: '付费中转', custom: false, order: 1 };
  }
  var fam = (typeof stationFamilyBadgeText === 'function') ? stationFamilyBadgeText(st) : 'New API';
  var ordMap = {
    '付费中转': 1, '官方直连': 6, 'OpenRouter': 7, 'DeepSeek': 8, '硅基流动': 8, 'Moonshot': 8,
    '订阅套餐': 9, 'Sub2API': 10, 'New API': 20, 'One Hub': 22, 'Veloera': 25,
    'VoAPI': 30, '自定义': 40, '本地引擎': 45, 'API Key': 50
  };
  return { key: 'fam:' + fam, label: fam, custom: false, order: ordMap[fam] || 60 };
}
function anyStationHasCustomGroup() {
  for (var i = 0; i < stations.length; i++) { if (stations[i] && normalizeCustomGroup(stations[i].customGroup || '')) return true; }
  return false;
}
function isOvGroupOpen(grpKey, grpIdx) {
  if (String(ovSearchQuery || '').trim()) return true;
  if (stationFilter === 'todo' || stationFilter === 'warn' || stationFilter === 'direct') return true;
  if (ovGrpCollapsedMap && typeof ovGrpCollapsedMap === 'object') {
    if (Object.prototype.hasOwnProperty.call(ovGrpCollapsedMap, grpKey)) return !ovGrpCollapsedMap[grpKey];
    return true;
  }
  return grpIdx < 2;
}
function setOvViewMode(mode) {
  var next = (mode === 'flat') ? 'flat' : 'group';
  if (ovViewMode === next) return;
  ovViewMode = next;
  try { localStorage.setItem(OV_VIEW_MODE_LS, next); } catch (eSm) { typeof diagSwallow === 'function' && diagSwallow('01:4015', eSm); }
  doHaptic('tick');
  var ovSeg = document.querySelector('#ovModeBar .ov-mode-seg');
  if (ovSeg) {
    Array.prototype.forEach.call(ovSeg.querySelectorAll('.ov-mode-btn'), function (b, bi) {
      var isOn = (bi === 0) ? (next === 'group') : (next === 'flat');
      b.classList.toggle('on', isOn);
      b.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    });
    if (typeof syncPillThumb === 'function') syncPillThumb(ovSeg, true);
  }
  syncOverviewInPlace(true, { fromFilter: true });
}
function toggleOvUseCustomGroup() {
  ovUseCustomGroup = !ovUseCustomGroup;
  try { localStorage.setItem(OV_CUSTOM_GRP_LS, ovUseCustomGroup ? '1' : '0'); } catch (eSc) { typeof diagSwallow === 'function' && diagSwallow('01:4021', eSc); }
  doHaptic('tick');
  syncOverviewInPlace(true, { fromFilter: true });
}
// 只延后本地偏好写入。连续点按合并保存，退到后台时立即落盘。
var foldSaveTimer = null, groupFoldDirty = false, accountFoldDirty = false;
function flushFoldPreferences() {
  clearTimeout(foldSaveTimer);
  foldSaveTimer = null;
  if (groupFoldDirty) saveOvGrpCollapsed();
  if (accountFoldDirty) saveMultiExpandedMap();
  groupFoldDirty = accountFoldDirty = false;
}
function afterFoldClick(account) {
  if (account) accountFoldDirty = true;
  else groupFoldDirty = true;
  if (!foldSaveTimer) foldSaveTimer = setTimeout(flushFoldPreferences, 90);
  // 只推迟可能替换抽屉的刷新回写，连点仍立即处理。
  protectFoldInput(reduceMotion.matches || fxMode === 'simple' ? 80 : fxMode === 'soft' ? 140 : 300);
  doHaptic('tick');
}
window.addEventListener('pagehide', flushFoldPreferences);
document.addEventListener('visibilitychange', function () {
  if (document.hidden) flushFoldPreferences();
});
function purgeStrayGroupedMinis(rootEl) {
  if (manageMode || ovViewMode !== 'group') return 0;
  var scope = rootEl || document.getElementById('page-0') || document;
  var dlg = scope.querySelector ? scope.querySelector('.doc-list-group') : null;
  if (dlg) {
    if (!dlg.classList.contains('grouped')) dlg.classList.add('grouped');
    var strayFold = dlg.querySelector(':scope > .ov-fold-row');
    if (strayFold) strayFold.remove();
  }
  var box = scope.querySelector ? scope.querySelector('#stationListBox') : document.getElementById('stationListBox');
  if (!box) return 0;
  var removed = 0;
  Array.prototype.slice.call(box.children || []).forEach(function (ch) {
    if (ch && ch.classList && ch.classList.contains('mini')) {
      ch.remove();
      removed++;
    }
  });
  return removed;
}
window.purgeStrayGroupedMinis = purgeStrayGroupedMinis;

function toggleOvGroupCard(grpKey) {
  if (!grpKey || manageMode) return;
  purgeStrayGroupedMinis();
  var cards = document.querySelectorAll('#stationListBox .ov-cat-card[data-gkey]');
  if (!ovGrpCollapsedMap) {
    ovGrpCollapsedMap = {};
    Array.prototype.forEach.call(cards, function (c) { var k0 = c.getAttribute('data-gkey'); if (k0) ovGrpCollapsedMap[k0] = !c.classList.contains('open'); });
  }
  var card = null;
  Array.prototype.forEach.call(cards, function (c) { if (c.getAttribute('data-gkey') === grpKey) card = c; });
  var willOpen = card ? !card.classList.contains('open') : !!ovGrpCollapsedMap[grpKey];
  ovGrpCollapsedMap[grpKey] = !willOpen;
  if (card) {
    if (window.MirrorMotionCore && typeof MirrorMotionCore.fold === 'function') {
      MirrorMotionCore.fold(card, willOpen, {
        openClass: 'open', drawerSel: ':scope > .ov-cat-drawer', innerSel: ':scope > .ov-cat-drawer-inner',
        chevSel: ':scope > .ov-cat-head .ov-cat-chev svg', headSel: ':scope > .ov-cat-head', staggerSel: '.mini'
      });
    } else if (window.MirrorSpringFold && typeof MirrorSpringFold.toggleCard === 'function') {
      MirrorSpringFold.toggleCard(card, willOpen, {
        openClass: 'open', drawerSel: ':scope > .ov-cat-drawer', innerSel: ':scope > .ov-cat-drawer-inner',
        chevSel: ':scope > .ov-cat-head .ov-cat-chev svg', headSel: ':scope > .ov-cat-head', staggerSel: '.mini'
      });
    } else {
      card.classList.toggle('open', willOpen);
      var hd = card.querySelector('.ov-cat-head');
      if (hd) hd.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    }
  }
  syncOvToggleAllBtn();
  if (willOpen && card && window.MirrorUpdates && typeof MirrorUpdates.syncNumbers === 'function') {
    setTimeout(function () {
      if (!card || !card.isConnected || !card.classList.contains('open')) return;
      var nums = card.querySelectorAll('.ov-cat-body .m-bal[data-count]');
      if (nums.length && pageEls && pageEls[0]) {
        if (window.MirrorMotionCore && typeof MirrorMotionCore.syncNumbers === 'function') MirrorMotionCore.syncNumbers(pageEls[0], true, Array.prototype.slice.call(nums, 0, 6));
        else MirrorUpdates.syncNumbers(pageEls[0], true, Array.prototype.slice.call(nums, 0, 6));
      }
    }, 110);
  }
  afterFoldClick(false);
}
function syncOvToggleAllBtn() {
  var btn = document.getElementById('ovGrpAllBtn');
  if (!btn) return;
  var cards = document.querySelectorAll('#stationListBox .ov-cat-card');
  if (!cards.length) return;
  var anyClosed = false;
  Array.prototype.forEach.call(cards, function (c) { if (!c.classList.contains('open')) anyClosed = true; });
  btn.textContent = anyClosed ? '全部展开' : '全部收起';
}
function toggleAllOvGroups() {
  purgeStrayGroupedMinis();
  var cards = document.querySelectorAll('#stationListBox .ov-cat-card[data-gkey]');
  if (!cards.length) return;
  var anyClosed = false;
  Array.prototype.forEach.call(cards, function (c) { if (!c.classList.contains('open')) anyClosed = true; });
  if (!ovGrpCollapsedMap) ovGrpCollapsedMap = {};
  Array.prototype.forEach.call(cards, function (c) {
    var k = c.getAttribute('data-gkey');
    if (!k) return;
    var alreadyTarget = c.classList.contains('open') === anyClosed;
    ovGrpCollapsedMap[k] = !anyClosed;
    var hd0 = c.querySelector('.ov-cat-head');
    if (hd0) hd0.classList.remove('pressing');
    if (alreadyTarget) return;
    if (window.MirrorSpringFold && typeof MirrorSpringFold.toggleCard === 'function') {
      MirrorSpringFold.toggleCard(c, anyClosed, {
        openClass: 'open', drawerSel: ':scope > .ov-cat-drawer', innerSel: ':scope > .ov-cat-drawer-inner',
        chevSel: ':scope > .ov-cat-head .ov-cat-chev svg', headSel: ':scope > .ov-cat-head', staggerSel: '.mini'
      });
    } else {
      c.classList.toggle('open', anyClosed);
      if (hd0) hd0.setAttribute('aria-expanded', anyClosed ? 'true' : 'false');
    }
  });
  syncOvToggleAllBtn();
  afterFoldClick(false);
}
var TOOLS_QUICK_CAP = 4;
var toolsQuickExpanded = false;
var ovRefreshProg = { active: false, done: 0, total: 0, label: '' };
var detailConnProgs = {};
var connSingles = {};
var refreshOnes = {};
var ckSingles = {};
var ckActiveAccts = {};
function isAcctCheckinBusy(st, acct) {
  if (!st) return false;
  var ak = acctKeyOf(st, acct || activeAcctOf(st));
  return !!(ckSingles[ak] || ckActiveAccts[ak]);
}
function anyConnSingleRunning() { return Object.keys(connSingles).length > 0; }
function connSingleRunningFor(st) { return !!(st && connSingles[acctKeyOf(st)]); }
function anyRefreshOneRunning() { return Object.keys(refreshOnes).length > 0; }
function refreshOneRunningFor(st) { return !!(st && refreshOnes[acctKeyOf(st)]); }
function anyCkSingleRunning() { return Object.keys(ckSingles).length > 0; }
function ckSingleRunningFor(st) { return !!(st && ckSingles[acctKeyOf(st)]); }
function attachNewApiUser(headers, st, uid) {
  if (!headers || !uid) return;
  headers['New-Api-User'] = String(uid);
  if (st && st.veloera) headers['Veloera-User'] = String(uid);
}
var _bgSyncRaf = null;
var _bgSyncIds = {};
function syncStationBgUi(id) {
  if (!id || !byId(id)) return;
  _bgSyncIds[id] = true;
  if (isMotionBusy()) {
    _detailDirtyIds[id] = true;
    _ovDirty = true;
    _toolsDirty = true;
    return;
  }
  if (_bgSyncRaf) return;
  _bgSyncRaf = requestAnimationFrame(function () {
    _bgSyncRaf = null;
    var ids = Object.keys(_bgSyncIds);
    _bgSyncIds = {};
    if (isMotionBusy()) {
      ids.forEach(function (k) { _detailDirtyIds[k] = true; });
      _ovDirty = true;
      _toolsDirty = true;
      return;
    }
    var curSt = current > 0 ? stations[current - 1] : null;
    if (curSt && ids.indexOf(curSt.id) >= 0) syncDetailInPlace(curSt.id);
    syncOverviewInPlace(true);
    try { if (typeof syncCkStatInline === 'function') syncCkStatInline(); } catch (eC) { typeof diagSwallow === 'function' && diagSwallow('01:4138', eC); }
    if (activeTab === 'tools') syncToolsBodyInPlace();
    else _toolsDirty = true;
    if (manageMode) renderManageHost();
    if (document.getElementById('ckHubOverlay') && document.getElementById('ckHubOverlay').classList.contains('open')) renderCkHub();
    if (typeof renderCkList === 'function' && document.getElementById('ckOverlay') && document.getElementById('ckOverlay').classList.contains('open')) renderCkList();
  });
}
function syncCkTriggerViews(id) {
  if (id && byId(id)) syncDetailInPlace(id);
  else if (current > 0 && stations[current - 1]) syncDetailInPlace(stations[current - 1].id);
  if (activeTab === 'stations') syncOverviewInPlace(true); else _ovDirty = true;
  if (activeTab === 'tools') syncToolsBodyInPlace(); else _toolsDirty = true;
  if (typeof syncDataAdvSheetUi === 'function') syncDataAdvSheetUi();
  if (document.getElementById('ckHubOverlay').classList.contains('open')) renderCkHub();
  if (document.getElementById('ckOverlay').classList.contains('open')) renderCkList();
  if (typeof syncNativeMetaToAndroid === 'function') syncNativeMetaToAndroid(true);
}
function syncPrefSheetUi() {
  var tSt = document.getElementById('themeRowState');
  if (tSt) tSt.textContent = themeMode === 'light' ? '日间 · 瓷白浅色' : (themeMode === 'dark' ? '夜间 · 极光青粉' : '跟随系统');
  var tSeg = document.getElementById('themeSeg');
  if (tSeg) Array.prototype.forEach.call(tSeg.querySelectorAll('.theme-btn'), function (b) { b.classList.toggle('on', b.getAttribute('data-val') === themeMode); });
  var fSt = document.getElementById('fxRowState');
  if (fSt) fSt.textContent = fxMode === 'simple' ? '已关闭 · 极速省电' : (fxMode === 'soft' ? '轻快 · 短过渡' : '0.5× 弹簧 · 轻回弹');
  var fSeg = document.getElementById('fxSeg');
  if (fSeg) Array.prototype.forEach.call(fSeg.querySelectorAll('.theme-btn'), function (b) { b.classList.toggle('on', b.getAttribute('data-val') === fxMode); });
  var hSt = document.getElementById('hapticRowState');
  if (hSt) hSt.textContent = hapticEnabled ? '已开启 · 按压/切换/到账细微震动' : '已关闭';
  var cbHap = document.getElementById('hapticToggle');
  if (cbHap) cbHap.checked = !!hapticEnabled;
  var lSt = document.getElementById('lockRowState');
  if (lSt) lSt.textContent = lockMode === 'launch' ? '指纹/面容 · 启动时验证' : (lockMode === 'sensitive' ? '指纹/面容 · 敏感操作验证' : '指纹/面容 · 未开启');
  var vSt = document.getElementById('vaultSecState');
  if (vSt) vSt.textContent = vaultSecurityText(vaultSecurityState);
  var lkSeg = document.getElementById('lockSeg');
  if (lkSeg) Array.prototype.forEach.call(lkSeg.querySelectorAll('.theme-btn'), function (b) { b.classList.toggle('on', b.getAttribute('data-val') === lockMode); });
  if (typeof syncDisplayScaleUi === 'function') syncDisplayScaleUi();
}
function openPrefSheet() {
  switchTiming.show();
  refreshVaultSecurityState(); /* J-05 */
  syncPrefSheetUi();
  if (typeof syncUiCustomPanel === 'function') syncUiCustomPanel();
  if (typeof spRenderPackSettings === 'function') spRenderPackSettings();
  openSheet2('pref');
  setTimeout(function () { syncAllToolThumbs(false); }, 40);
}
function closePrefSheet() {
  closeSheet2('pref');
  syncToolsBodyInPlace();
}
function syncDataAdvSheetUi() {
  var customCkN = 0;
  stations.forEach(function (st) {
    if (isCheckinDisabled(st)) return;
    if (st.ckPage || st.ckBtnText || st.ckBtnSelector || hasCkSteps(st) || normalizeCkAnchor(st.ckBtnAnchor) || (st.ckApi && st.ckApi.url) || st.reloginCk || st.visitCk) customCkN++;
  });
  var ckD = document.getElementById('dataAdvCkDesc');
  if (ckD) ckD.textContent = customCkN ? ('已自定义 ' + customCkN + ' 家 · 点此集中管理与触发检测') : '手动指定签到位置与微识字关键词';
  var ckB = document.getElementById('dataAdvCkBadge');
  if (ckB) { ckB.style.display = customCkN ? '' : 'none'; ckB.textContent = String(customCkN); }
  var wd = document.getElementById('webdavRowDesc');
  if (wd) wd.textContent = webDavSummaryText();
}
function openDataAdvSheet() {
  syncDataAdvSheetUi();
  openSheet2('dataAdv');
}
function closeDataAdvSheet() {
  var panel = document.getElementById('accountDesk');
  if (panel) panel.open = false;
  closeSheet2('dataAdv');
}
function toolsPrefSummaryText() {
  /* 组头文案照参考 HTML 格式：主题自动 · 0.5× 弹簧动效 · 后台定时与小组件（主题/动效为真实状态） */
  var t = themeMode === 'light' ? '主题日间' : (themeMode === 'dark' ? '主题夜间' : '主题自动');
  var f = fxMode === 'simple' ? '动效已关闭' : (fxMode === 'soft' ? '0.5× 干脆动效' : '0.5× 弹簧动效');
  var warn = (vaultSecurityState && vaultSecurityState.softwareFallback) ? ' · 凭据降级' : '';
  return t + ' · ' + f + ' · 后台定时与小组件' + warn;
}
function toolsRenderSignature() {
  var gwRun = (typeof gwRuntime !== 'undefined' && gwRuntime && gwRuntime.running) ? 1 : 0;
  var gwPort = (typeof gwCfg !== 'undefined' && gwCfg && gwCfg.port) ? gwCfg.port : 0;
  var gwReq = (typeof gwRuntime !== 'undefined' && gwRuntime && gwRuntime.totalRequests) ? gwRuntime.totalRequests : 0;
  var ckB = (typeof ckBatch !== 'undefined' && ckBatch && ckBatch.running) ? 1 : 0;
  var cnB = (typeof connBatch !== 'undefined' && connBatch && connBatch.running) ? 1 : 0;
  var mdB = (typeof modelsBatch !== 'undefined' && modelsBatch && modelsBatch.running) ? 1 : 0;
  var kyB = (typeof keyBatch !== 'undefined' && keyBatch && keyBatch.running) ? 1 : 0;
  var rlB = (typeof reloginBatch !== 'undefined' && reloginBatch && reloginBatch.running) ? 1 : 0;
  var spN = (typeof spListPacks === 'function') ? spListPacks().length : 0;
  var stSum = stations.map(function (st) {
    if (!st) return '';
    var a = activeAcctOf(st);
    var bal = a && a.live && a.live.balance != null ? a.live.balance : '';
    var tc = a && a.live && a.live.todayCost != null ? a.live.todayCost : '';
    return st.id + ':' + (a ? a.state : '') + ':' + (a ? a.checkinDay : '') + ':' + (st.checkinDisabled ? 1 : 0) + ':' + (st.siteCkOffDay || '') + ':' + bal + ':' + tc + ':' + (st.models ? st.models.length : 0);
  }).join('|');
  return [
    todayStr(),
    stations.length,
    refreshing ? 1 : 0,
    ckB, cnB, mdB, kyB, rlB,
    gwRun, gwPort, gwReq, spN,
    autoRef && autoRef.enabled ? 1 : 0,
    autoCkCfg && autoCkCfg.enabled ? 1 : 0,
    autoReloginCfg && autoReloginCfg.enabled ? 1 : 0,
    typeof bgSchedCfg !== 'undefined' && bgSchedCfg ? (bgSchedCfg.bgCheckin ? 1 : 0) + '' + (bgSchedCfg.bgRefresh ? 1 : 0) : '',
    themeMode, fxMode,
    (typeof mirrorUiCustom !== 'undefined' && mirrorUiCustom) ? JSON.stringify(mirrorUiCustom) : '',
    stSum
  ].join('#');
}
function syncToolsBodyInPlace(animBars, force) {
  /* Q-P0A 标脏完整性：所有调用方(签到/连通/模型/密钥/网关/备份/更新…)
     统一在此自门控——工具页不可见或运动中只标脏不构建，切页 force
     同步补齐。任何一条数据变更路径只要尝试过同步就必然标脏，
     不再靠各调用点自觉写 else _toolsDirty。 */
  if ((activeTab !== 'tools' && !force) || document.querySelector('#communityHost.open')) { _toolsDirty = true; return; }
  if (isMotionBusy() && !force) { _toolsDirty = true; return; }
  /* 全局流畅 P0:批量期间工具页全量 buildTools 最多2次/秒尾随补齐 */
  if (!force && typeof isAnyBatchActiveForSave === 'function' && isAnyBatchActiveForSave()) {
    var _waitTools = 500 - (Date.now() - (window.__toolsSyncLastAt || 0));
    if (_waitTools > 0) {
      _toolsDirty = true;
      if (!window.__toolsSyncTrailT) window.__toolsSyncTrailT = setTimeout(function () {
        window.__toolsSyncTrailT = null;
        if (typeof syncToolsBodyInPlace === 'function') syncToolsBodyInPlace(false, false);
      }, _waitTools);
      return;
    }
  }
  // 强制补齐已经包含合并窗口内的更新，避免旧尾随任务重复解析工具页。
  if (window.__toolsSyncTrailT) {
    clearTimeout(window.__toolsSyncTrailT);
    window.__toolsSyncTrailT = null;
  }
  _toolsWarmDay = '';
  window.__toolsSyncLastAt = Date.now();
  if (document.querySelector('#prefSheet.open')) syncPrefSheetUi();
  if (document.querySelector('#dataAdvSheet.open')) syncDataAdvSheetUi();
  var tb = document.getElementById('toolsBody');
  if (!tb) { _toolsDirty = true; return; }
  _toolsDirty = false;
  if (!tb.querySelector('#toolsLeftFill') || !tb.querySelector('#toolsPrefSummary')) {
    var savedTop0 = tb.scrollTop;
    morphHtmlInPlace(tb, buildTools(), { listSelector: '.tool-group, .tool-pair-row, .gw-tools-card' });
    tb.scrollTop = savedTop0;
    syncAllToolThumbs(false);
    if (animBars) animateProgressBarsIn(tb);
    return;
  }
  var _tSig = toolsRenderSignature();
  if (!force && !animBars && window.__lastToolsSig === _tSig) {
    return;
  }
  window.__lastToolsSig = _tSig;
  var tmp = document.createElement('div');
  tmp.innerHTML = buildTools();
  syncToolsLeftCardInPlace(false, force);
  if (typeof syncCkStatInline === 'function') syncCkStatInline(force);
  var gridO = tb.querySelector('.tool-grid-2x2'), gridN = tmp.querySelector('.tool-grid-2x2');
  if (gridO && gridN && gridO.innerHTML !== gridN.innerHTML) {
    morphHtmlInPlace(gridO, gridN.innerHTML, {});
  }
  ['checkinAllBtn', 'connTestBtn', 'fetchModelsBtn', 'fetchKeysBtn'].forEach(function (bid) {
    var bo = tb.querySelector('#' + bid), bn = tmp.querySelector('#' + bid);
    if (!bo || !bn) return;
    var nmO = bo.querySelector('.tool-name, .tool-hero-title'), nmN = bn.querySelector('.tool-name, .tool-hero-title');
    if (nmO && nmN && nmO.textContent !== nmN.textContent) nmO.textContent = nmN.textContent;
    var dsO = bo.querySelector('.tool-desc, .tool-hero-sub'), dsN = bn.querySelector('.tool-desc, .tool-hero-sub');
    if (dsO && dsN && dsO.textContent !== dsN.textContent) dsO.textContent = dsN.textContent;
    var ctaO = bo.querySelector('.tool-hero-cta'), ctaN = bn.querySelector('.tool-hero-cta');
    if (ctaO && ctaN && ctaO.textContent !== ctaN.textContent) ctaO.textContent = ctaN.textContent;
    var bgO = bo.querySelector('.tool-badge'), bgN = bn.querySelector('.tool-badge');
    if (bgN && bgO) {
      if (bgO.textContent !== bgN.textContent || bgO.className !== bgN.className) {
        bgO.className = bgN.className;
        stampEl(bgO);
        bgO.textContent = bgN.textContent;
      }
    } else if (bgN && !bgO) {
      var chev = bo.querySelector('.tool-chev-btn, .chev');
      var nb = bgN.cloneNode(true);
      if (chev) bo.insertBefore(nb, chev); else bo.appendChild(nb);
    } else if (!bgN && bgO) {
      bgO.remove();
    }
  });
  var autoMap = [
    ['#autoRefState', '#autoRefState'],
    ['#autoReloginState', '#autoReloginState'],
    ['#autoCkState', '#autoCkState'],
    ['#bgSyncRowDesc', '#bgSyncRowDesc'],
    ['#toolsPrefSummary', '#toolsPrefSummary'],
    ['#toolsCustomCkHint', '#toolsCustomCkHint'],
    ['#toolsAutoFoldStatus', '#toolsAutoFoldStatus'],
    ['#toolsAdvFoldStatus', '#toolsAdvFoldStatus'],
    ['#toolsVerPill', '#toolsVerPill']
  ];
  autoMap.forEach(function (pair) {
    var o = tb.querySelector(pair[0]), n = tmp.querySelector(pair[1]);
    if (o && n && o.textContent !== n.textContent) o.textContent = n.textContent;
  });
  var rlBtnO = tb.querySelector('#reloginCheckBtn'), rlBtnN = tmp.querySelector('#reloginCheckBtn');
  if (rlBtnO && rlBtnN) {
    rlBtnO.disabled = rlBtnN.disabled;
    if (rlBtnO.textContent !== rlBtnN.textContent) rlBtnO.textContent = rlBtnN.textContent;
  }
  var cbRef = tb.querySelector('#autoRefToggle'); if (cbRef) cbRef.checked = !!autoRef.enabled;
  var cbRl = tb.querySelector('#autoReloginToggle'); if (cbRl) cbRl.checked = !!autoReloginCfg.enabled;
  var cbCk = tb.querySelector('#autoCkToggle'); if (cbCk) cbCk.checked = !!autoCkCfg.enabled;
  var tInp = tb.querySelector('.auto-time-input'); if (tInp && tInp.value !== autoCkCfg.time) tInp.value = autoCkCfg.time;
  var gwO = tb.querySelector('#gwToolsCard'), gwN = tmp.querySelector('#gwToolsCard');
  if (gwO && gwN) {
    var _gwCleanO = gwO.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '');
    var _gwCleanN = gwN.innerHTML.replace(/\s*\b(?:pressing|stamp-pop)\b/g, '');
    if (_gwCleanO !== _gwCleanN) morphHtmlInPlace(gwO, gwN.innerHTML, {});
    gwO.className = gwN.className;
  }
  var accO = tb.querySelector('#autoCkAcc');
  if (accO && accO.classList.contains('open') !== !!autoCkCfg.enabled) {
    if (window.MirrorSpringFold && typeof MirrorSpringFold.setAccOpen === 'function') MirrorSpringFold.setAccOpen(accO, !!autoCkCfg.enabled);
    else accO.classList.toggle('open', !!autoCkCfg.enabled);
  }
  var tAccO = tb.querySelector('#autoCkTimeAcc');
  var wantTAcc = !!autoCkCfg.enabled && autoCkCfg.mode === 'schedule';
  if (tAccO && tAccO.classList.contains('open') !== wantTAcc) {
    if (window.MirrorSpringFold && typeof MirrorSpringFold.setAccOpen === 'function') MirrorSpringFold.setAccOpen(tAccO, wantTAcc);
    else tAccO.classList.toggle('open', wantTAcc);
  }
  var verPillO = tb.querySelector('#toolsVerPill'), verPillN = tmp.querySelector('#toolsVerPill');
  if (verPillO && verPillN && verPillO.className !== verPillN.className) verPillO.className = verPillN.className;
  var dckO = tb.querySelector('#dailyCkRow'), dckN = tmp.querySelector('#dailyCkRow');
  if (dckN && dckO) {
    if (dckO.innerHTML !== dckN.innerHTML) morphHtmlInPlace(dckO, dckN.innerHTML, {});
  } else if (dckN && !dckO) {
    var autoGrp = tb.querySelector('#autoCkAcc') && tb.querySelector('#autoCkAcc').parentElement;
    if (autoGrp) autoGrp.appendChild(dckN.cloneNode(true));
  } else if (!dckN && dckO) {
    dckO.remove();
  }
  syncAllToolThumbs(false);
}
function isAppLockedNow() {
  var m = document.getElementById('appLockMask');
  return !!(m && m.classList.contains('show'));
}

/* 通用 App 内确认/输入：替代 window.confirm/alert/prompt（原生弹窗带 file:// 网址提示）。
   appConfirm(text, {title, okText, danger}) -> Promise<boolean>
   appPrompt(text, def, {title, okText}) -> Promise<string|null> */
var _appConfirmState = null;
var _appConfirmQueue = [];
function _appConfirmShow() {
  var st = _appConfirmState; if (!st) return;
  document.getElementById('appConfirmTitle').textContent = st.title;
  document.getElementById('appConfirmText').textContent = st.text;
  var inp = document.getElementById('appConfirmInput');
  inp.style.display = st.isPrompt ? '' : 'none';
  inp.value = st.isPrompt ? (st.def || '') : '';
  var ok = document.getElementById('appConfirmOk');
  ok.textContent = st.okText;
  ok.className = 'btn ' + (st.danger ? 'btn-danger' : 'btn-primary');
  document.getElementById('appConfirmCancel').textContent = st.cancelText;
  document.getElementById('appConfirmBackdrop').classList.add('open');
  document.getElementById('appConfirmSheet').classList.add('open');
  if (typeof layerPush === 'function') layerPush('appConfirm');
  if (st.isPrompt) setTimeout(function () { try { inp.focus(); inp.select(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:4345', e); } }, 80);
}
function appConfirmResolve(yes) {
  var st = _appConfirmState; if (!st) return;
  _appConfirmState = null;
  document.getElementById('appConfirmBackdrop').classList.remove('open');
  document.getElementById('appConfirmSheet').classList.remove('open');
  if (typeof layerPop === 'function') layerPop('appConfirm');
  var val = st.isPrompt ? (yes ? document.getElementById('appConfirmInput').value : null) : !!yes;
  st.resolve(val);
  if (_appConfirmQueue.length) { _appConfirmState = _appConfirmQueue.shift(); setTimeout(_appConfirmShow, 60); }
}
function _appConfirmEnqueue(st) {
  return new Promise(function (resolve) {
    st.resolve = resolve;
    if (_appConfirmState) _appConfirmQueue.push(st);
    else { _appConfirmState = st; _appConfirmShow(); }
  });
}
function appConfirm(text, opts) {
  opts = opts || {};
  return _appConfirmEnqueue({ isPrompt: false, text: String(text || ''), title: opts.title || '确认', okText: opts.okText || '确定', cancelText: opts.cancelText || '取消', danger: !!opts.danger });
}
function appPrompt(text, def, opts) {
  opts = opts || {};
  return _appConfirmEnqueue({ isPrompt: true, text: String(text || ''), def: def || '', title: opts.title || '输入', okText: opts.okText || '确定', cancelText: opts.cancelText || '取消', danger: false });
}
document.addEventListener('keydown', function (e) {
  if (!_appConfirmState) return;
  if (e.key === 'Enter' && _appConfirmState.isPrompt) appConfirmResolve(true);
  else if (e.key === 'Escape') appConfirmResolve(false);
});

/* 通用 App 内选择弹层：替代原生 <select> 下拉（安卓原生列表框与 App 风格不一致）。
   事件委托拦截全部 select（含动态渲染的分享 cm-invite）；选项文案/value 与原 select
   一致，选中写回 value 并派发 input/change 触发原 onchange（值未变与原生一致不触发），
   取消/点遮罩/Esc 不改值。aria-label 用作弹层标题。 */
var _appSelectState = null;
function appSelectResolve(idx) {
  var st = _appSelectState; if (!st) return;
  _appSelectState = null;
  document.getElementById('appSelectBackdrop').classList.remove('open');
  document.getElementById('appSelectSheet').classList.remove('open');
  if (typeof layerPop === 'function') layerPop('appSelect');
  if (idx == null || !st.sel || !document.contains(st.sel)) return;
  var opt = st.sel.options[idx]; if (!opt || opt.disabled) return;
  if (st.sel.value === opt.value) return;
  st.sel.value = opt.value;
  st.sel.dispatchEvent(new Event('input', { bubbles: true }));
  st.sel.dispatchEvent(new Event('change', { bubbles: true }));
}
function openAppSelect(sel) {
  if (_appSelectState || !sel || sel.disabled) return;
  _appSelectState = { sel: sel };
  document.getElementById('appSelectTitle').textContent = sel.getAttribute('aria-label') || '请选择';
  var box = document.getElementById('appSelectOptions');
  box.innerHTML = '';
  Array.prototype.forEach.call(sel.options, function (opt, i) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'app-select-opt' + (opt.selected ? ' sel' : '');
    b.disabled = !!opt.disabled;
    var t = document.createElement('span'); t.textContent = opt.text;
    var c = document.createElement('span'); c.className = 'as-check'; c.textContent = '✓';
    b.appendChild(t); b.appendChild(c);
    b.onclick = function () { appSelectResolve(i); };
    box.appendChild(b);
  });
  document.getElementById('appSelectBackdrop').classList.add('open');
  document.getElementById('appSelectSheet').classList.add('open');
  if (typeof layerPush === 'function') layerPush('appSelect');
}
document.addEventListener('mousedown', function (e) {
  var sel = e.target && e.target.closest ? e.target.closest('select') : null;
  if (sel && !sel.disabled) e.preventDefault(); /* 阻止 WebView 原生下拉，click 阶段出 App 内弹层 */
}, true);
document.addEventListener('click', function (e) {
  var sel = e.target && e.target.closest ? e.target.closest('select') : null;
  if (!sel || sel.disabled) return;
  e.preventDefault(); e.stopPropagation();
  openAppSelect(sel);
}, true);
document.addEventListener('keydown', function (e) {
  if (_appSelectState) { if (e.key === 'Escape') appSelectResolve(null); return; }
  var sel = e.target && e.target.closest ? e.target.closest('select') : null;
  if (sel && !sel.disabled && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault(); openAppSelect(sel);
  }
}, true);

/* 通用 App 内日期/时间选择弹层：替代原生 date/time/datetime-local 选择器
   （安卓原生选择器与 App 玻璃风格不一致）。事件委托拦截全部此类 input
   （含动态渲染的活动有效期）；值格式与原生一致：date=YYYY-MM-DD、
   time=HH:MM（原值带秒则保留秒）、datetime-local=YYYY-MM-DDTHH:MM。
   选中写回 value 并派发 input/change 触发原 onchange（值未变不触发）；
   取消/点遮罩/Esc/返回键不改值；清除写空并触发事件；min/max 生效。 */
var _appDateTimeState = null;
function _adtPad(n) { return (n < 10 ? '0' : '') + n; }
function _adtFmtDate(y, m, d) { return y + '-' + _adtPad(m + 1) + '-' + _adtPad(d); }
function _adtParseDate(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  return m ? { y: +m[1], m: +m[2] - 1, d: +m[3] } : null;
}
function _adtParseTime(s) {
  var m = /(\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(s || ''));
  return m ? { h: +m[1], min: +m[2], sec: m[3] || null } : null;
}
function _adtToday() { var t = new Date(); return { y: t.getFullYear(), m: t.getMonth(), d: t.getDate() }; }
function _adtClose() {
  _appDateTimeState = null;
  document.getElementById('appDateTimeBackdrop').classList.remove('open');
  document.getElementById('appDateTimeSheet').classList.remove('open');
  if (typeof layerPop === 'function') layerPop('appDateTime');
}
function _adtCommit(val) {
  var st = _appDateTimeState; if (!st) return;
  var inp = st.inp;
  _adtClose();
  if (!inp || !document.contains(inp) || inp.value === val) return;
  inp.value = val;
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.dispatchEvent(new Event('change', { bubbles: true }));
}
function appDateTimeClear() { _adtCommit(''); }
function appDateTimeResolve(yes) {
  var st = _appDateTimeState; if (!st) return;
  if (!yes) { _adtClose(); return; }
  var val = '';
  if (st.type === 'date') val = _adtFmtDate(st.sel.y, st.sel.m, st.sel.d);
  else if (st.type === 'time') val = _adtPad(st.h) + ':' + _adtPad(st.min) + (st.sec ? ':' + st.sec : '');
  else val = _adtFmtDate(st.sel.y, st.sel.m, st.sel.d) + 'T' + _adtPad(st.h) + ':' + _adtPad(st.min) + (st.sec ? ':' + st.sec : '');
  _adtCommit(val);
}
function _adtRenderCalendar(box) {
  var st = _appDateTimeState;
  var today = _adtToday();
  var first = new Date(st.viewY, st.viewM, 1);
  var startDow = first.getDay();
  var daysInMonth = new Date(st.viewY, st.viewM + 1, 0).getDate();
  var daysPrev = new Date(st.viewY, st.viewM, 0).getDate();
  var h = '<div class="adt-cal-head">' +
    '<button type="button" class="adt-nav" data-adt-nav="-1" aria-label="上个月">‹</button>' +
    '<div class="adt-cal-title">' + st.viewY + '年' + (st.viewM + 1) + '月</div>' +
    '<button type="button" class="adt-nav" data-adt-nav="1" aria-label="下个月">›</button></div>' +
    '<div class="adt-week"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>' +
    '<div class="adt-days">';
  for (var i = 0; i < 42; i++) {
    var y = st.viewY, m = st.viewM, d, other = false;
    if (i < startDow) { d = daysPrev - startDow + 1 + i; m--; other = true; }
    else if (i >= startDow + daysInMonth) { d = i - startDow - daysInMonth + 1; m++; other = true; }
    else d = i - startDow + 1;
    if (m < 0) { m = 11; y--; } else if (m > 11) { m = 0; y++; }
    var ds = _adtFmtDate(y, m, d);
    var cls = 'adt-day' + (other ? ' other' : '') +
      (y === today.y && m === today.m && d === today.d ? ' today' : '') +
      (y === st.sel.y && m === st.sel.m && d === st.sel.d ? ' sel' : '');
    var dis = (st.minAttr && ds < st.minAttr) || (st.maxAttr && ds > st.maxAttr);
    h += '<button type="button" class="' + cls + '" data-adt-date="' + ds + '"' + (dis ? ' disabled' : '') + '>' + d + '</button>';
  }
  h += '</div><div class="adt-quick">' +
    '<button type="button" data-adt-quick="0">今天</button>' +
    '<button type="button" data-adt-quick="7">一周后</button>' +
    '<button type="button" data-adt-quick="30">一月后</button></div>';
  box.innerHTML = h;
  Array.prototype.forEach.call(box.querySelectorAll('[data-adt-nav]'), function (b) {
    b.onclick = function () {
      st.viewM += +b.getAttribute('data-adt-nav');
      if (st.viewM < 0) { st.viewM = 11; st.viewY--; }
      else if (st.viewM > 11) { st.viewM = 0; st.viewY++; }
      _adtRenderCalendar(box);
    };
  });
  Array.prototype.forEach.call(box.querySelectorAll('[data-adt-date]'), function (b) {
    b.onclick = function () {
      var p = _adtParseDate(b.getAttribute('data-adt-date'));
      if (!p) return;
      st.sel = p; st.viewY = p.y; st.viewM = p.m;
      _adtRenderCalendar(box);
    };
  });
  Array.prototype.forEach.call(box.querySelectorAll('[data-adt-quick]'), function (b) {
    b.onclick = function () {
      var t = new Date(); t.setDate(t.getDate() + (+b.getAttribute('data-adt-quick')));
      st.sel = { y: t.getFullYear(), m: t.getMonth(), d: t.getDate() };
      st.viewY = st.sel.y; st.viewM = st.sel.m;
      _adtRenderCalendar(box);
    };
  });
}
function _adtRenderTime(box) {
  var st = _appDateTimeState;
  function col(lab, count, cur, key) {
    var h = '<div class="adt-col"><div class="adt-col-lab">' + lab + '</div><div class="adt-wheel" data-adt-wheel="' + key + '">';
    for (var i = 0; i < count; i++) {
      h += '<button type="button" data-adt-val="' + i + '"' + (i === cur ? ' class="sel"' : '') + '>' + _adtPad(i) + '</button>';
    }
    return h + '</div></div>';
  }
  box.innerHTML = '<div class="adt-time-wrap"><div class="adt-wheel-band"></div>' +
    col('时', 24, st.h, 'h') + col('分', 60, st.min, 'min') + '</div>';
  Array.prototype.forEach.call(box.querySelectorAll('[data-adt-wheel]'), function (wheel) {
    var key = wheel.getAttribute('data-adt-wheel');
    var itemH = 44; /* 2.75rem */
    wheel.scrollTop = st[key] * itemH;
    var ticking = false;
    function sync() {
      var idx = Math.max(0, Math.min(wheel.children.length - 1, Math.round(wheel.scrollTop / itemH)));
      st[key] = idx;
      Array.prototype.forEach.call(wheel.children, function (b, i) { b.classList.toggle('sel', i === idx); });
    }
    wheel.addEventListener('scroll', function () {
      if (ticking) return; ticking = true;
      requestAnimationFrame(function () { ticking = false; sync(); });
    }, { passive: true });
    Array.prototype.forEach.call(wheel.children, function (b) {
      b.onclick = function () {
        wheel.scrollTo({ top: (+b.getAttribute('data-adt-val')) * itemH, behavior: 'smooth' });
      };
    });
  });
}
function _adtRender() {
  var st = _appDateTimeState; if (!st) return;
  var body = document.getElementById('appDateTimeBody');
  if (st.type === 'datetime-local') {
    body.innerHTML = '<div class="adt-dt-seg">' +
      '<button type="button" data-adt-seg="date" class="' + (st.seg === 'date' ? 'on' : '') + '">' +
      _adtFmtDate(st.sel.y, st.sel.m, st.sel.d) + '</button>' +
      '<button type="button" data-adt-seg="time" class="' + (st.seg === 'time' ? 'on' : '') + '">' +
      _adtPad(st.h) + ':' + _adtPad(st.min) + '</button></div><div id="adtSegBody"></div>';
    Array.prototype.forEach.call(body.querySelectorAll('[data-adt-seg]'), function (b) {
      b.onclick = function () { st.seg = b.getAttribute('data-adt-seg'); _adtRender(); };
    });
    var segBox = document.getElementById('adtSegBody');
    if (st.seg === 'date') _adtRenderCalendar(segBox); else _adtRenderTime(segBox);
  } else if (st.type === 'date') _adtRenderCalendar(body);
  else _adtRenderTime(body);
}
function openAppDateTime(inp) {
  if (_appDateTimeState || !inp || inp.disabled || inp.readOnly) return;
  var type = inp.type;
  var val = inp.value || '';
  var today = _adtToday();
  var pd = _adtParseDate(val) || today;
  var pt = _adtParseTime(val) || { h: 8, min: 30, sec: null };
  _appDateTimeState = {
    inp: inp, type: type, seg: 'date',
    sel: pd, viewY: pd.y, viewM: pd.m,
    h: pt.h, min: pt.min, sec: pt.sec,
    minAttr: (inp.min || '').slice(0, 10) || null,
    maxAttr: (inp.max || '').slice(0, 10) || null
  };
  document.getElementById('appDateTimeTitle').textContent =
    inp.getAttribute('aria-label') || (type === 'time' ? '选择时间' : type === 'date' ? '选择日期' : '选择日期时间');
  var _adtClrBtn = document.getElementById('appDateTimeClearBtn') || document.getElementById('appDateTimeClear');
  if (_adtClrBtn) _adtClrBtn.style.display = val ? '' : 'none';
  document.getElementById('appDateTimeBackdrop').classList.add('open');
  document.getElementById('appDateTimeSheet').classList.add('open');
  if (typeof layerPush === 'function') layerPush('appDateTime');
  _adtRender();
}
function _adtTarget(e) {
  var inp = e.target && e.target.closest ? e.target.closest('input') : null;
  if (!inp || inp.disabled || inp.readOnly) return null;
  return (inp.type === 'date' || inp.type === 'time' || inp.type === 'datetime-local') ? inp : null;
}
document.addEventListener('mousedown', function (e) {
  if (_adtTarget(e)) e.preventDefault(); /* 阻止 WebView 原生选择器，click 阶段出 App 内弹层 */
}, true);
document.addEventListener('click', function (e) {
  var inp = _adtTarget(e);
  if (!inp) return;
  e.preventDefault(); e.stopPropagation();
  openAppDateTime(inp);
}, true);
document.addEventListener('keydown', function (e) {
  if (_appDateTimeState) { if (e.key === 'Escape') appDateTimeResolve(false); return; }
  var inp = _adtTarget(e);
  if (inp && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openAppDateTime(inp); }
}, true);

/* 预览网页下载保存确认：Java 隐藏原生预览层后调用本入口，走 App 内 appConfirm，
   结果经 MuseBridge.previewDownloadConfirmResult(token, yes) 回 Java 执行保存/取消。 */
window.__jzPreviewDownloadConfirm = function (token, filename, sizeDesc) {
  appConfirm('预览网页请求保存文件到手机下载目录：\n\n文件名：' + filename + '\n来源/大小：' + sizeDesc + '\n\n仅在你主动点击下载时点「保存」。',
    { title: '确认保存预览文件', okText: '保存' }).then(function (yes) {
      try {
        if (window.MuseBridge && MuseBridge.previewDownloadConfirmResult) {
          MuseBridge.previewDownloadConfirmResult(String(token || ''), !!yes);
        }
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('01:4634', e); }
    });
};

/* 重渲染焦点保护：整表 innerHTML 重建前记下焦点输入框 id/选区，重建后恢复，
   防异步刷新打断打字/拼音组字（renderAll/renderCommunity 共用） */
function captureFocusState(scopeEl) {
  var ae = document.activeElement;
  if (!ae || (ae.tagName !== 'INPUT' && ae.tagName !== 'TEXTAREA')) return null;
  if (scopeEl && !scopeEl.contains(ae)) return null;
  /* 批二·重渲染抢焦点：分享邀请/备注框等无 id 输入框此前不在保护
     范围，异步刷新整表重建直接丢焦点+键盘。无 id 时用
     data-focus-key 定位，并连同当前值一起记（拼音组字中 oninput
     可能还没落 state，重建后回填防丢字）。 */
  var fk = ae.getAttribute ? (ae.getAttribute('data-focus-key') || '') : '';
  if (!ae.id && !fk) return null;
  var st = { id: ae.id || '', focusKey: fk, value: ae.value };
  try { st.s = ae.selectionStart; st.e = ae.selectionEnd; } catch (err) { typeof diagSwallow === 'function' && diagSwallow('01:4651', err); }
  return st;
}
function restoreFocusState(st) {
  if (!st) return;
  var el = st.id ? document.getElementById(st.id) : null;
  if (!el && st.focusKey) {
    el = document.querySelector('[data-focus-key="' + String(st.focusKey).replace(/"/g, '') + '"]');
  }
  if (!el || document.activeElement === el) return;
  try {
    if (st.value != null && el.value !== st.value) el.value = st.value;
    el.focus({ preventScroll: true });
    if (st.s != null && el.setSelectionRange) el.setSelectionRange(st.s, st.e);
  } catch (err) { typeof diagSwallow === 'function' && diagSwallow('01:4665', err); }
}
/* ===== 全界面原地 morph（真机反馈：所有界面刷新流畅不闪烁） =====
   增删改/刷新一律 keyed DOM 比对原地更新：未变节点不换（滚动/焦点/
   输入组字/details 开合/图片/动画不重建），变化只改文本与属性，
   列表增删与重排直接更新，避免同步读写布局。整页 innerHTML 重建只留
   给首次渲染与切会话等真切换。key 优先级见 morphKeyOf。 */
var MORPH_TRANSIENT_CLS = { 'pressing': 1, 'stamp-pop': 1, 'jz-rise': 1, 'jz-drise': 1, 'det-rise': 1, 'stagger-in': 1, 'msg-enter': 1, 'morph-enter': 1, 'ym-domino': 1, 'ym-ret-pop': 1, 'ym-flip-run': 1, 'dragging-row': 1, 'scrolled': 1, 'anim': 1, 'ym-liq-r': 1, 'ym-liq-l': 1, 'filter-swap-r': 1, 'filter-swap-l': 1, 'bar-jelly': 1, 'tab-bounce': 1, 'ym-tab-bounce': 1 };
var MORPH_STATE_CLS = { 'on': 1, 'open': 1, 'active': 1, 'show': 1, 'selected': 1, 'warn': 1, 'ok': 1, 'err': 1, 'info': 1, 'live': 1, 'done': 1, 'todo': 1, 'focused': 1, 'up': 1, 'settled': 1 };
function morphKeyOf(n) {
  if (!n || n.nodeType !== 1 || !n.getAttribute) return '';
  var attrs = ['data-morph-key', 'data-stid', 'data-gkey', 'data-cm-mine-key', 'data-cm-key', 'data-aid', 'data-cid', 'data-sid', 'data-focus-key'];
  for (var i = 0; i < attrs.length; i++) {
    var v = n.getAttribute(attrs[i]);
    if (v) return attrs[i] + ':' + v;
  }
  if (n.id) return 'id:' + n.id;
  var midx = n.getAttribute('data-midx');
  if (midx != null && n.classList && n.classList.contains('chat-msg')) {
    return 'msg:' + (n.classList.contains('user') ? 'u' : 'a') + ':' + midx;
  }
  return '';
}
function morphSigOf(n) {
  if (n.nodeType === 3) return '#text';
  if (n.nodeType !== 1) return '#node' + n.nodeType;
  var cls = (typeof n.className === 'string' ? n.className : '').split(/\s+/).filter(function (c) {
    return c && !MORPH_TRANSIENT_CLS[c] && !MORPH_STATE_CLS[c];
  }).sort().join('.');
  return n.nodeName + '.' + cls;
}
function morphIsLeaving(n) {
  /* 离场节点交给原调用方处理。 */
  return n && n.nodeType === 1 && n.classList &&
    (n.classList.contains('morph-leaving') || n.classList.contains('cm-mine-leaving'));
}
function morphAttrsInPlace(oldN, newN) {
  var isDetails = oldN.nodeName === 'DETAILS';
  var userToggled = isDetails && oldN.getAttribute('data-user-toggle') === '1';
  var isRuntimeThumb = !!(oldN.classList && (oldN.classList.contains('seg-thumb') || oldN.classList.contains('pill-seg-thumb') || oldN.classList.contains('tab-liquid-pill')));
  var focused = document.activeElement === oldN &&
    (oldN.tagName === 'INPUT' || oldN.tagName === 'TEXTAREA' || oldN.tagName === 'SELECT');
  var i, a;
  for (i = oldN.attributes.length - 1; i >= 0; i--) {
    a = oldN.attributes[i];
    if (isDetails && (a.name === 'data-user-toggle' || (a.name === 'open' && userToggled))) continue;
    if (isRuntimeThumb && a.name === 'style' && !newN.hasAttribute('style')) continue;
    if (focused && a.name === 'value') continue;
    if (!newN.hasAttribute(a.name)) oldN.removeAttribute(a.name);
  }
  for (i = 0; i < newN.attributes.length; i++) {
    a = newN.attributes[i];
    if (isDetails && a.name === 'open' && userToggled) continue;
    if (focused && a.name === 'value') continue;
    if (a.name === 'class') {
      var keep = (typeof oldN.className === 'string' ? oldN.className : '').split(/\s+/).filter(function (c) {
        return c && MORPH_TRANSIENT_CLS[c] && a.value.split(/\s+/).indexOf(c) < 0;
      });
      var wantCls = keep.length ? (a.value + ' ' + keep.join(' ')) : a.value;
      if (oldN.className !== wantCls) oldN.className = wantCls;
      continue;
    }
    if (oldN.getAttribute(a.name) !== a.value) oldN.setAttribute(a.name, a.value);
  }
  if (oldN.tagName === 'INPUT' && oldN.type === 'checkbox') {
    var wantChecked = newN.hasAttribute('checked');
    if (!focused && oldN.checked !== wantChecked) oldN.checked = wantChecked;
  }
  if ((oldN.tagName === 'INPUT' || oldN.tagName === 'TEXTAREA' || oldN.tagName === 'SELECT') && !focused) {
    var nv = newN.getAttribute('value');
    if (nv != null && oldN.value !== nv && oldN.type !== 'file') oldN.value = nv;
  }
}
var MORPH_OUTER_HTML_MAX = 24;
function morphMarkUsedSubtree(node, opts) {
  /* 未变子树整棵保留时，里面 keyed 节点必须登记已用；否则收尾清扫
     会把它们当多余份删掉——真机分享刷新卡片/表单输入框整片消失、
     旧卡折叠成重影就是它（outerHTML 相等捷径漏登记）。 */
  if (!node || node.nodeType !== 1 || !opts || !opts._usedPool) return;
  if (!opts._usedSet.has(node)) { opts._usedSet.add(node); opts._usedPool.push(node); }
  Array.prototype.forEach.call(node.querySelectorAll('*'), function (el) {
    if (morphKeyOf(el) && !opts._usedSet.has(el)) { opts._usedSet.add(el); opts._usedPool.push(el); }
  });
}
function morphNodeInPlace(oldN, newN, opts) {
  if (oldN.nodeType !== newN.nodeType || oldN.nodeName !== newN.nodeName) {
    if (oldN.parentNode) oldN.parentNode.replaceChild(newN, oldN);
    return newN;
  }
  if (oldN.nodeType === 3) {
    if (oldN.nodeValue !== newN.nodeValue) oldN.nodeValue = newN.nodeValue;
    return oldN;
  }
  if (oldN.nodeType !== 1) return oldN;
  /* 流畅度：大子树不再逐层 outerHTML 序列化（O(深度×节点)），只小节点走相等捷径，大节点递归原地比对。
     Q-P0B 等价性：outerHTML 相等≠递归等价——表单控件的 checked/value 是
     属性之外的运行时状态(details 的 data-user-toggle 同理)，捷径跳过会
     漏同步。含 input/textarea/select/details 的子树一律走递归。 */
  if (oldN.childElementCount <= 6 && newN.childElementCount <= 6 &&
      oldN.getElementsByTagName('*').length <= MORPH_OUTER_HTML_MAX &&
      !/^(INPUT|TEXTAREA|SELECT|DETAILS)$/.test(oldN.nodeName) &&
      !(oldN.querySelector && oldN.querySelector('input,textarea,select,details,[data-user-toggle]')) &&
      oldN.outerHTML === newN.outerHTML) { morphMarkUsedSubtree(oldN, opts); return oldN; }
  morphAttrsInPlace(oldN, newN);
  /* 焦点中的输入框不 morph 子节点，防组字/选区被打断 */
  if (document.activeElement === oldN &&
      (oldN.tagName === 'INPUT' || oldN.tagName === 'TEXTAREA')) { morphMarkUsedSubtree(oldN, opts); return oldN; }
  morphChildrenInPlace(oldN, newN, opts);
  return oldN;
}
function morphChildrenInPlace(oldP, newP, opts) {
  opts = opts || {};
  var oldKidsAll = Array.prototype.slice.call(oldP.childNodes);
  var oldKids = oldKidsAll.filter(function (n) { return !morphIsLeaving(n); });
  var newKids = Array.prototype.slice.call(newP.childNodes);
  var keyed = {}, used = new Set(), i, j;
  var sigBuckets = {};
  oldKids.forEach(function (n) {
    var k = morphKeyOf(n);
    if (k) { (keyed[k] = keyed[k] || []).push(n); }
    else { var sg = morphSigOf(n); (sigBuckets[sg] = sigBuckets[sg] || []).push(n); }
  });
  var ref = oldP.firstChild;
  while (ref && morphIsLeaving(ref)) ref = ref.nextSibling;
  var advanceRef = function () {
    ref = ref ? ref.nextSibling : null;
    while (ref && morphIsLeaving(ref)) ref = ref.nextSibling;
  };
  newKids.forEach(function (nn, idx) {
    var cand = null, nk = morphKeyOf(nn);
    if (nk && keyed[nk]) {
      for (i = 0; i < keyed[nk].length; i++) {
        if (!used.has(keyed[nk][i]) && keyed[nk][i].nodeName === nn.nodeName) { cand = keyed[nk][i]; break; }
      }
    }
    if (!cand && nk && opts._pool && opts._pool[nk]) {
      /* 跨父节点移动（如站点换分组）：从全局 key 池复用原节点 */
      for (i = 0; i < opts._pool[nk].length; i++) {
        var pc = opts._pool[nk][i];
        if (!used.has(pc) && (!opts._usedSet || !opts._usedSet.has(pc)) &&
            pc.nodeName === nn.nodeName && !morphIsLeaving(pc)) { cand = pc; break; }
      }
    }
    /* sig 回退只配无 key 节点：keyed 新节点绝不偷旧 keyed 节点
       （新增行会把被删行 morph 成自己，删除动画与节点复用全丢） */
    if (!cand && !nk && oldKids[idx] && !used.has(oldKids[idx]) &&
        !morphKeyOf(oldKids[idx]) && morphSigOf(oldKids[idx]) === morphSigOf(nn)) cand = oldKids[idx];
    if (!cand && !nk) {
      var bucket = sigBuckets[morphSigOf(nn)] || [];
      for (j = 0; j < bucket.length; j++) {
        if (!used.has(bucket[j])) { cand = bucket[j]; break; }
      }
    }
    var node;
    if (cand) {
      used.add(cand);
      if (opts._usedSet && !opts._usedSet.has(cand)) { opts._usedSet.add(cand); opts._usedPool.push(cand); }
      node = morphNodeInPlace(cand, nn, opts);
      used.add(node);
    } else {
      node = nn;
      used.add(node);
    }
    if (node === ref) advanceRef();
    else oldP.insertBefore(node, ref);
  });
  var removed = oldKids.filter(function (n) { return !used.has(n); });
  removed.forEach(function (n) {
    if (n.parentNode !== oldP) return;
    var k = morphKeyOf(n);
    if (k && opts._newKeys && opts._newKeys[k]) { if (opts._deferredRemove && opts._deferredRemove.indexOf(n) < 0) opts._deferredRemove.push(n); return; } /* 待跨父复用或收尾清扫 */
    oldP.removeChild(n);
  });
}
/* 按键复用原有节点，不再为每行读取位置。 */
function morphHtmlInPlace(container, html, opts) {
  if (!container) return false;
  opts = opts || {};
  if (!container.firstChild) { container.innerHTML = html; return true; }
  var tmp = document.createElement('div');
  tmp.innerHTML = html;
  var order = typeof MirrorUpdates !== 'undefined' && MirrorUpdates.beforeOrder(container, tmp, opts.flipSelector);
  opts._pool = {};
  opts._usedPool = [];
  opts._usedSet = new Set();
  opts._newKeys = {};
  opts._deferredRemove = [];
  Array.prototype.forEach.call(container.querySelectorAll('*'), function (el) {
    var k = morphKeyOf(el);
    if (k && !morphIsLeaving(el)) (opts._pool[k] = opts._pool[k] || []).push(el);
  });
  Array.prototype.forEach.call(tmp.querySelectorAll('*'), function (el) {
    var k = morphKeyOf(el);
    if (k) opts._newKeys[k] = 1;
  });
  morphChildrenInPlace(container, tmp, opts);
  /* 收尾清扫：只清理被 deferred 且最终未被跨父复用的旧节点，绝不误删未变动子树里的 keyed 卡片 */
  opts._deferredRemove.forEach(function (el) {
    if (opts._usedSet.has(el) || !el.isConnected || morphIsLeaving(el)) return;
    if (!container.contains(el)) return;
    var anc = el.parentElement, inLeaving = false;
    while (anc && anc !== container) {
      if (morphIsLeaving(anc)) { inLeaving = true; break; }
      anc = anc.parentElement;
    }
    if (!inLeaving) el.remove();
  });
  delete opts._pool; delete opts._usedPool; delete opts._usedSet; delete opts._newKeys; delete opts._deferredRemove;
  if (order) MirrorUpdates.afterOrder(container, opts.flipSelector, order);
  return true;
}

function isAnyModalOpen() {
  if (isAppLockedNow()) return true;
  var ids = ['editSheet', 'confirmSheet', 'appConfirmSheet', 'appSelectSheet', 'appDateTimeSheet', 'dupSheet', 'ckOverlay', 'modelOverlay',
    'renameSheet', 'keySheet', 'connOverlay', 'keysOverlay', 'ckCfgSheet',
    'ckHubOverlay', 'acctSheet', 'pwSheet', 'menuSheet', 'backupSheet', 'ckLedgerOverlay',
    'modelsBatchOverlay', 'ckModeSheet', 'browserStateSheet', 'protoSheet', 'reloginOverlay',
    'latOverlay', 'spFetchOverlay', 'webdavSheet', 'bgSyncSheet', 'alertCenterSheet', 'assetBreakdownSheet', 'spendLedgerOverlay', 'diagOverlay', 'updateSheet', 'gwLogDetailModal', 'gwQuickChatOverlay', 'exportCfgOverlay'];
  for (var i = 0; i < ids.length; i++) {
    var el = document.getElementById(ids[i]);
    if (el && el.classList.contains('open')) return true;
  }
  return !!(typeof renameOpen !== 'undefined' && renameOpen);
}

function toggleOvFold() {
  /* 分组与整理模式不执行平铺折叠追加，防止裸 .mini 游离落到分组卡下方 */
  if (manageMode || ovViewMode === 'group') {
    purgeStrayGroupedMinis();
    return;
  }
  ovExpanded = !ovExpanded;
  var box = document.getElementById('stationListBox');
  var foldBtn = document.querySelector('#page-0 .ov-fold-row');
  if (!box || !foldBtn) { renderAll(null); return; }
  var matched = [];
  stations.forEach(function (st, i) {
    if (stationFilterTest(st)) matched.push({ st: st, pageIdx: i + 1 });
  });
  if (ovExpanded) {
    var extra = matched.slice(VISIBLE_CAP);
    var frag = document.createElement('div');
    frag.innerHTML = extra.map(function (it, xi) {
      if (matched.length > OV_VIRT_MIN && (VISIBLE_CAP + xi + 1) > OV_VIRT_KEEP) return ovVirtPlaceholderHtml(it.st, it.pageIdx);
      return buildMini(it.st, it.pageIdx);
    }).join('');
    while (frag.firstChild) box.appendChild(frag.firstChild);
    setFinal(box);
  } else {
    Array.prototype.slice.call(box.querySelectorAll('.mini'), VISIBLE_CAP).forEach(function (el) { el.remove(); });
  }
  var hiddenN = Math.max(0, matched.length - VISIBLE_CAP);
  var lbl = foldBtn.querySelector('span:first-child');
  var ar = foldBtn.querySelector('.ov-fold-ar');
  if (lbl) lbl.textContent = ovExpanded ? '收起列表' : ('展开其余 ' + hiddenN + ' 家');
  if (ar) ar.classList.toggle('up', ovExpanded);
  /* v4.0.92 (P3-6): removed obsolete #listHint lookup */
  minis = Array.prototype.slice.call(box.querySelectorAll('.mini'));
  armOvVirtual();
}

/* ================= 总览列表虚拟化（流畅度，不改动画/模糊） =================
   站点多时只真实渲染可见区+缓冲：buildOverview 首屏真实渲染前 OV_VIRT_KEEP 行，
   其余输出等高占位行（保 DOM 结构/分组/筛选/搜索语义不变）；IntersectionObserver
   提前 700px 恢复真实行，远离视口 1400px 的真实行回收为占位。占位高先估算、
   回收时记实测高，滚动位置不跳。整理模式（拖拽排序）不虚拟化。 */
var OV_VIRT_MIN = 24;
var OV_VIRT_KEEP = 20;
var _ovVirtH = Object.create(null);
var _ovVirtIO = null;
var _ovVirtRecycleIO = null;
var _ovVirtRoot = null;
function ovVirtEstH(st) {
  var cached = st && _ovVirtH[st.id];
  if (cached) return cached;
  var multi = st && ensureAccounts(st).length > 1;
  var remark = st && normalizeRemark(st.remark || '');
  return multi ? 92 : (remark ? 90 : 72);
}
function ovVirtPlaceholderHtml(st, pageIdx) {
  var h = ovVirtEstH(st);
  return '<div class="mini virt-off" data-stid="' + esc(st.id) + '" data-virt="off" data-pageidx="' + pageIdx +
    '" aria-hidden="true" style="height:' + h + 'px;min-height:' + h + 'px" onclick="ovVirtTap(this)"></div>';
}
function ovVirtRestoreEl(el) {
  if (!el || el.getAttribute('data-virt') !== 'off') return el;
  var st = byId(el.getAttribute('data-stid'));
  if (!st) return el;
  var pageIdx = parseInt(el.getAttribute('data-pageidx'), 10) || (stationIndexById(st.id) + 1);
  var tmp = document.createElement('div');
  tmp.innerHTML = buildMini(st, pageIdx);
  var real = tmp.firstChild;
  if (!real) return el;
  el.parentNode.replaceChild(real, el);
  if (_ovVirtIO) _ovVirtIO.observe(real);
  if (_ovVirtRecycleIO) _ovVirtRecycleIO.observe(real);
  return real;
}
function ovVirtRecycleEl(el) {
  if (!el || el.getAttribute('data-virt') === 'off') return;
  /* 站点数没到虚拟化门槛时绝不回收：回收/恢复会换掉 morph 原地复用的
     节点，是闪烁源（真机形状回归实证）。 */
  if (typeof stations !== 'undefined' && stations.length <= OV_VIRT_MIN) return;
  if (el.classList.contains('morph-leaving') || el.classList.contains('morph-enter')) return;
  if (el.classList.contains('expanded')) return; /* 展开子账号不回收，保展开动画 */
  var h = el.offsetHeight;
  var stid = el.getAttribute('data-stid');
  if (h > 0 && stid) _ovVirtH[stid] = h;
  var st = byId(stid);
  if (!st) return;
  var pageIdx = stationIndexById(st.id) + 1;
  var tmp = document.createElement('div');
  tmp.innerHTML = ovVirtPlaceholderHtml(st, pageIdx);
  var ph = tmp.firstChild;
  if (!ph) return;
  el.parentNode.replaceChild(ph, el);
  if (_ovVirtIO) _ovVirtIO.observe(ph);
  if (_ovVirtRecycleIO) _ovVirtRecycleIO.observe(ph);
}
function ovVirtTap(el) {
  var real = ovVirtRestoreEl(el);
  var stid = real && real.getAttribute('data-stid');
  var idx = stid ? stationIndexById(stid) : -1;
  if (idx >= 0 && typeof onMiniRowClick === 'function') onMiniRowClick(idx + 1);
}
function armOvVirtual() {
  var box = document.getElementById('stationListBox');
  var wrap = document.getElementById('overviewWrap');
  if (!box || !wrap || typeof IntersectionObserver !== 'function') return;
  if (manageMode) return;
  if (typeof stations !== 'undefined' && stations.length <= OV_VIRT_MIN) {
    if (_ovVirtIO) { _ovVirtIO.disconnect(); _ovVirtIO = null; }
    if (_ovVirtRecycleIO) { _ovVirtRecycleIO.disconnect(); _ovVirtRecycleIO = null; }
    return;
  }
  /* 重渲染会换掉 #overviewWrap 元素：根变了必须重建观察器，否则永不触发 */
  if (_ovVirtIO && _ovVirtRoot !== wrap) {
    _ovVirtIO.disconnect();
    if (_ovVirtRecycleIO) _ovVirtRecycleIO.disconnect();
    _ovVirtIO = null; _ovVirtRecycleIO = null;
  }
  if (!_ovVirtIO) {
    _ovVirtRoot = wrap;
    /* 恢复观察器：提前 700px 把占位换回真实行；恢复分帧批量，
       快速滑动时每帧最多 10 行，避免一帧内重建几十行掉帧。 */
    var restoreQ = [];
    var restoreRaf = null;
    function drainRestore() {
      restoreRaf = null;
      var n = 0, changed = false;
      while (restoreQ.length && n < 3) {
        var el = restoreQ.shift();
        if (el.isConnected && el.getAttribute('data-virt') === 'off') { ovVirtRestoreEl(el); changed = true; n++; }
      }
      if (changed) {
        var b2 = document.getElementById('stationListBox');
        if (b2) minis = Array.prototype.slice.call(b2.querySelectorAll('.mini'));
      }
      if (restoreQ.length) restoreRaf = requestAnimationFrame(drainRestore);
    }
    _ovVirtIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting && en.target.getAttribute('data-virt') === 'off' &&
            restoreQ.indexOf(en.target) < 0) restoreQ.push(en.target);
      });
      if (restoreQ.length && !restoreRaf) restoreRaf = requestAnimationFrame(drainRestore);
    }, { root: wrap, rootMargin: '1000px 0px' });
    /* 回收观察器：离开视口上下 1500px 才回收（与恢复 700px 形成滞回，不抖动）；
       动画进行中不回收，免打断 stagger/FLIP。 */
    _ovVirtRecycleIO = new IntersectionObserver(function (entries) {
      var changed = false;
      entries.forEach(function (en) {
        var el = en.target;
        if (en.isIntersecting || !el.isConnected) return;
        if (el.getAttribute('data-virt') === 'off') return;
        if (typeof isMotionBusy === 'function' && isMotionBusy()) return;
        if (el.classList.contains('stagger-in')) return;
        ovVirtRecycleEl(el); changed = true;
      });
      if (changed) {
        var b3 = document.getElementById('stationListBox');
        if (b3) minis = Array.prototype.slice.call(b3.querySelectorAll('.mini'));
      }
    }, { root: wrap, rootMargin: '1500px 0px' });
  }
  Array.prototype.forEach.call(box.querySelectorAll('.mini'), function (el) {
    _ovVirtIO.observe(el);
    _ovVirtRecycleIO.observe(el);
  });
}

// 弹窗列表必须在首帧可点，复用节点时清理上次列表更新的入场类。
function staggerModalRows(container) {
  if (!container) return;
  Array.prototype.forEach.call(container.querySelectorAll('.stagger-in,.morph-enter'), function (el) {
    el.classList.remove('stagger-in', 'morph-enter');
  });
}
var GRIP_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="5" y1="8" x2="19" y2="8"/><line x1="5" y1="12" x2="19" y2="12"/><line x1="5" y1="16" x2="19" y2="16"/></svg>';
var PLUS_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
var EDIT_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="15" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="11" y2="18"/></svg>';
var SORT_AMT_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>';
var SORT_TIME_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/></svg>';
var PTR_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>';
var BACKUP_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
var COPY_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
var CLOUD_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg>';
var DIAG_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>';
var BELL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>';
var SWITCH_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>';

function syncOvRefreshProg() {
  var box = document.getElementById('ovRefreshProg');
  if (!box) return;
  box.classList.toggle('show', !!ovRefreshProg.active);
  var lbl = document.getElementById('ovProgLabel');
  var pct = document.getElementById('ovProgPct');
  var fill = document.getElementById('ovProgFill');
  var ratio = ovRefreshProg.total ? Math.min(1, ovRefreshProg.done / ovRefreshProg.total) : 0;
  if (lbl) lbl.textContent = ovRefreshProg.label || ('正在同步 ' + ovRefreshProg.done + ' / ' + ovRefreshProg.total + ' 家');
  if (pct) pct.textContent = Math.round(ratio * 100) + '%';
  if (fill) {
    var _ovTf = 'scaleX(' + (ovRefreshProg.active ? Math.max(0.06, ratio) : ratio) + ')';
    var _ovChg = fill.style.transform !== _ovTf;
    if (_ovChg) fill.style.transform = _ovTf;
    fill.classList.toggle('active', !!ovRefreshProg.active && ratio < 1);
    fill.classList.toggle('done', ratio >= 1);

  }
}

var MULTI_EXP_LS = 'relayMultiExpV1';
var multiExpandedMap = {};
try {
  var _meRaw = localStorage.getItem(MULTI_EXP_LS);
  if (_meRaw) {
    var _meObj = JSON.parse(_meRaw);
    if (_meObj && typeof _meObj === 'object') multiExpandedMap = _meObj;
  }
} catch (eMe) { typeof diagSwallow === 'function' && diagSwallow('01:5301', eMe); }
function saveMultiExpandedMap() {
  try { localStorage.setItem(MULTI_EXP_LS, JSON.stringify(multiExpandedMap)); } catch (eMeS) { typeof diagSwallow === 'function' && diagSwallow('01:5303', eMeS); }
}
function toggleMultiAcctExpand(stId) {
  if (!stId || manageMode) return;
  var next = !multiExpandedMap[stId];
  if (next) multiExpandedMap[stId] = true;
  else delete multiExpandedMap[stId];
  afterFoldClick(true);
  var row = document.querySelector('#stationListBox .mini.mini-multi[data-stid="' + stId + '"]');
  if (row) {
    var btn = row.querySelector('.m-exp-btn');
    if (window.MirrorSpringFold && typeof MirrorSpringFold.toggleCard === 'function') {
      MirrorSpringFold.toggleCard(row, next, {
        openClass: 'expanded', drawerSel: ':scope > .ma-drawer', innerSel: ':scope > .ma-drawer-inner',
        chevSel: '.m-exp-btn svg', headSel: '.m-exp-btn', staggerSel: '.ma-sub-row'
      });
    } else {
      row.classList.toggle('expanded', next);
    }
    if (btn) {
      btn.setAttribute('aria-expanded', next ? 'true' : 'false');
      btn.setAttribute('aria-label', next ? '收起子账号' : '展开子账号');
    }
  }
}
function onMultiSubAcctTap(stId, acctId, pageIdx) {
  if (manageMode) return;
  var st = byId(stId);
  if (st && acctId && st.activeAcctId !== acctId && typeof switchStationAccount === 'function') {
    switchStationAccount(stId, acctId, { silentUi: true });
  }
  goPage(pageIdx);
}
function stationTotalBalanceOf(st) {
  if (!st) return { balance: null, hasLive: false, balFromKey: false };
  var accts = ensureAccounts(st);
  if (accts.length <= 1) {
    var d0 = effData(st);
    return { balance: d0.balance, hasLive: !!st.live, balFromKey: !!d0.balFromKey };
  }
  var sum = 0, anyBal = false, anyLive = false, allKey = true;
  for (var i = 0; i < accts.length; i++) {
    var a = accts[i];
    if (!a) continue;
    var b = null, fromKey = false;
    if (a.live) {
      if (a.live.balance != null && isFinite(Number(a.live.balance))) {
        b = Number(a.live.balance); anyLive = true;
      } else if (a.live.keyQuota && a.live.keyQuota.remaining != null && isFinite(Number(a.live.keyQuota.remaining))) {
        b = Number(a.live.keyQuota.remaining); anyLive = true; fromKey = true;
      }
    } else if (a.id === 'default' && a.seed && a.seed.balance != null && isFinite(Number(a.seed.balance))) {
      b = Number(a.seed.balance);
    }
    if (b != null) {
      sum += b;
      anyBal = true;
      if (!fromKey) allKey = false;
    }
  }
  return { balance: anyBal ? sum : null, hasLive: anyLive, balFromKey: anyBal && allKey };
}
function stationFamilyBadgeText(st) {
  if (!st) return '';
  var pk = detectProviderKind(st);
  if (pk === 'openrouter') return 'OpenRouter';
  if (pk === 'deepseek') return 'DeepSeek';
  if (pk === 'siliconflow') return '硅基流动';
  if (pk === 'moonshot') return 'Moonshot';
  if (pk === 'direct_api') return '官方直连';
  if (pk === 'local_engine') return '本地引擎';
  if (pk === 'onehub') return 'One Hub';
  if (billingModeOf(st) === 'subscription') return '订阅套餐';
  var resolved = st.adapterResolved ? String(st.adapterResolved).toLowerCase() : '';
  if (resolved === 'sub2') return 'Sub2API';
  if (resolved === 'voapi') return 'VoAPI';
  if (resolved === 'generic') return '自定义';
  if (resolved === 'newapi') return st.veloera ? 'Veloera' : 'New API';
  if (st.veloera) return 'Veloera';
  if (pk === 'paid_relay' || (st.type === 'apikey' && isCheckinDisabled(st))) return '付费中转';
  if (st.type === 'apikey') return 'API Key';
  if (st.type === 'webview') return 'Sub2API';
  return 'New API';
}
/* 社区添加的站：继承分享者的付费/公益标记，列表/详情显示 */
function stationKindPillHtml(st) {
  if (!st || (st.stationKind !== 'paid' && st.stationKind !== 'charity')) return '';
  var fam = stationFamilyBadgeText(st);
  return '<span class="mini-pill ' + (st.stationKind === 'paid' ? 'warn' : 'ok') + '">' +
    (st.stationKind === 'paid' ? '付费站' : '公益站') + (fam ? ' · ' + esc(fam) : '') + '</span>';
}
function acctTodayCkIncomeOrig(st, acct) {
  var sum = 0;
  try {
    var ak = acctKeyOf(st, acct);
    var day = stationTodayStr(st);
    for (var i = ckLedger.length - 1; i >= 0; i--) {
      var it = ckLedger[i];
      if (!it) continue;
      if (it.acctKey === ak && it.day === day) {
        var amt = (typeof it.origAmt === 'number' && isFinite(it.origAmt) && it.origAmt > 0.0001)
          ? it.origAmt
          : ((typeof it.usd === 'number' && isFinite(it.usd) && it.usd > 0.0001) ? it.usd : 0);
        if (amt > 0.0001) sum += amt;
      }
    }
  } catch (eCkSum) { typeof diagSwallow === 'function' && diagSwallow('01:5410', eCkSum); }
  return sum;
}
function onMiniRowClick(pageIdx) {
  if (manageMode) return;
  goPage(pageIdx);
}
function buildMini(st, pageIdx) {
  syncActiveToAccount(st);
  var accts = ensureAccounts(st);
  var actA = activeAcctOf(st);
  var isMulti = accts.length > 1;
  var d = effData(st);
  var ms = miniStatus(st);
  var actUsageOff = isAcctUsageDisabled(st, actA);
  var cs = actUsageOff ? null : connSummaryOf(st);
  var actLView = resolveAcctLoginView(st, actA);
  var actBanned = isAcctBanned(st, actA);
  var dotCls = actBanned ? 'err' : (ms.dot ? ms.dot : ((st.state === 'needlogin' || actLView.expired) ? 'warn' : (st.state === 'error' ? 'err' : '')));
  var acctPill = isMulti ? ('<span class="mini-pill acct">' + accts.length + '号</span>') : '';
  var connPill = '';
  var statusHtml = ms.html;
  if (actBanned) {
    var bRsn0 = acctBanReasonOf(st, actA);
    connPill = '<span class="mini-pill err">已封禁</span>';
    statusHtml = '<span class="err">' + esc(bRsn0 ? ('已封禁 · ' + bRsn0) : '账号已被封禁') + '</span>';
  }
  if (cs && !actBanned) {
    if (cs.staleModel) {
      connPill = '<span class="mini-pill">待测</span>';
      if (st.state !== 'loading') statusHtml = esc(cs.text || '目标未测');
    } else if (cs.ok) {
      connPill = '<span class="mini-pill ok">' + esc(cs.text || '正常') + '</span>';
      if (!dotCls) dotCls = 'live';
    } else if (cs.skipped) {
      var _skTxt = String(cs.text || cs.reason || '模型自测').replace(/^不通\s*·\s*/, '');
      var _isDrawSk = /画图/.test(_skTxt) || !!(cs.model && typeof modelKindOf === 'function' && modelKindOf(cs.model) && modelKindOf(cs.model).kind === 'image');
      connPill = '<span class="mini-pill info">' + (_isDrawSk ? '画图自测' : '自测') + '</span>';
      if (!dotCls) dotCls = 'info';
      var _skMdl = (cs.model && _skTxt.indexOf(cs.model) < 0) ? (' · ' + cs.model) : '';
      if (st.state !== 'loading') statusHtml = '<span class="info">' + esc(_skTxt + _skMdl) + '</span>';
    } else if (cs.noKey) {
      connPill = '<span class="mini-pill warn">无密钥</span>';
      dotCls = 'warn';
      if (st.state !== 'loading') statusHtml = '<span class="warn">未检测到密钥</span> · ' + ms.html;
    } else if (cs.existent || cs.tempWarn || /站方暂时不可用|限流\s*429|\b50[234]\b|\b429\b|temporarily unavailable|no available (?:channel|account|provider)|too many.*request/i.test(String(cs.reason || cs.text || ''))) {
      var _isRl = /限流\s*429|\b429\b|too many/i.test(String(cs.reason || cs.text || ''));
      var _is503 = /站方暂时不可用|\b50[234]\b|temporarily unavailable|no available/i.test(String(cs.reason || cs.text || ''));
      connPill = '<span class="mini-pill warn">' + (_isRl ? '限流' : (_is503 ? '渠道拥堵' : '探针未通')) + '</span>';
      dotCls = 'warn';
      var _wRsn = String(cs.reason || '探针未通').replace(/^不通 · |^暂时不可用 · /, '');
      var _wMdl = (cs.model && _wRsn.indexOf(cs.model) < 0) ? (' · ' + cs.model) : '';
      if (st.state !== 'loading') {
        statusHtml = '<span class="warn">' + (cs.existent ? ('已验存在 · ' + (_isRl ? '限流' : (_is503 ? '渠道拥堵' : '探针未通')) + '（' + esc(_wRsn + _wMdl) + '）') : (esc(_wRsn + _wMdl))) + '</span>';
      }
    } else {
      connPill = '<span class="mini-pill err">不通</span>';
      dotCls = 'err';
      var _eRsn = String(cs.reason || '接口未通').replace(/^不通 · /, '');
      var _eMdl = (cs.model && _eRsn.indexOf(cs.model) < 0) ? (' · ' + cs.model) : '';
      if (st.state !== 'loading') statusHtml = '<span class="err">不通 · ' + esc(_eRsn + _eMdl) + '</span>';
    }
  }
  var ckPill = '';
  var ckInline = '';
  var remarkText = normalizeRemark(st.remark || '');
  var remarkHtml = remarkText ? ('<div class="m-remark" title="' + esc(remarkText) + '">📝 ' + esc(remarkText) + '</div>') : '';

  if (isMulti) {
    var doneCkA = 0, eligA = 0, anyBadA = false, anyErrA = false, anyExpA = false, anyBannedA = false, anyLiveA = false, anyPagePendA = false, anyQuarA = false, anyLoadingA = (st.state === 'loading');
    var expOpen = !!multiExpandedMap[st.id];
    var totInfo = stationTotalBalanceOf(st);
    var subRowsHtml = accts.map(function (a, aIdx) {
      var isAct = a.id === st.activeAcctId;
      var aCred = getCredReadOnly(st, a) || {};
      var aOff = isAcctUsageDisabled(st, a);
      var aLView = resolveAcctLoginView(st, a, aCred);
      var aBanned = isAcctBanned(st, a);
      var aExp = !aBanned && aLView.expired;
      var aCs = (aOff || aBanned) ? null : connSummaryFor(st, a);
      var aCkDis = isCheckinDisabled(st, a);
      var aCkElig = !aBanned && acctCheckinEligible(st, a);
      var aCkDone = !aCkDis && acctCheckinToday(st, a);
      if (aCkElig) { eligA++; if (aCkDone) doneCkA++; }
      if (aBanned) anyBannedA = true;
      if (a.pageModePending && !aCkDone) anyPagePendA = true;
      if (a.identityQuarantineSummary) anyQuarA = true;
      if (aExp) anyExpA = true;
      if (a.state === 'loading') anyLoadingA = true;
      if (a.live) anyLiveA = true;
      var aIsErr = aBanned || a.state === 'error' || (aCs && !aCs.ok && !aCs.noKey && !aCs.existent && !aCs.tempWarn && !aCs.staleModel && !aCs.skipped);
      var aIsWarn = aExp || (aCs && !aCs.ok && !aCs.staleModel && !aCs.skipped);
      if (aIsErr) anyErrA = true;
      if (aIsErr || aIsWarn) anyBadA = true;

      var aBal = null, aBalFromKey = false;
      if (a.live) {
        if (a.live.balance != null && isFinite(Number(a.live.balance))) aBal = Number(a.live.balance);
        else if (a.live.keyQuota && a.live.keyQuota.remaining != null && isFinite(Number(a.live.keyQuota.remaining))) { aBal = Number(a.live.keyQuota.remaining); aBalFromKey = true; }
      } else if (a.id === 'default' && a.seed && a.seed.balance != null && isFinite(Number(a.seed.balance))) {
        aBal = Number(a.seed.balance);
      }
      var _aCur0 = dispCur(st);
      var _aDualPts = (!_aCur0.points && a.live && a.live.points != null && isFinite(Number(a.live.points))) ? Number(a.live.points) : null;
      var _aDualPtsTxt = _aDualPts != null ? fmtNum(_aDualPts, Math.abs(_aDualPts - Math.round(_aDualPts)) < 0.005 ? 0 : 2, '', ' 积分') : '';
      var _aShowPtsPrimary = _aDualPts != null && _aDualPts > 0 && (aBal == null || Number(aBal) <= 0.0001);
      var aBalHtml = _aShowPtsPrimary
        ? '<div class="ma-sub-bal green">' + esc(_aDualPtsTxt) + '</div>'
        : (aBal == null
            ? '<div class="ma-sub-bal">—</div>'
            : '<div class="ma-sub-bal' + (a.live ? ' green' : '') + '"' + balAttrs(st, aBal) + '>' + fmtMoneyHtml(st, aBal) + '</div>');
      var aSubTagTxt = aBalFromKey ? '钥额' : (_aShowPtsPrimary && aBal != null ? ('额 ' + fmtMoney(st, aBal)) : (_aDualPts != null && _aDualPts > 0 ? ('+' + _aDualPtsTxt) : ''));

      var aIdTag = formatAcctIdentityTag(aCred);
      var aLabel = a.label || (aIdx === 0 ? '主号' : ('小号 ' + aIdx));
      var aNameExtra = (aIdTag && aIdTag !== aLabel) ? ('<span class="ma-sub-id"> · ' + esc(aIdTag) + '</span>') : '';
      var aPills = '';
      if (isAct) aPills += '<span class="ma-tag-cur">当前</span>';
      if (aBanned) aPills += '<span class="mini-pill err">已封禁</span>';
      if (aOff) aPills += '<span class="ma-tag-off">已停用</span>';

      var aCkInc = aCkDone ? acctTodayCkIncomeOrig(st, a) : 0;
      var ckPillSub = '';
      if (aCkDis) ckPillSub = '<span class="ma-ck-pill muted">已关签到</span>';
      else if (aCkDone) ckPillSub = '<span class="ma-ck-pill ok">✓ 已签' + (aCkInc > 0.0001 ? (' ' + esc(fmtMoneyDelta(st, aCkInc))) : '') + '</span>';
      else if (a.checkin === 'todo' || a.checkin === 'done') ckPillSub = '<span class="ma-ck-pill todo">待签到</span>';
      else ckPillSub = '<span class="ma-ck-pill muted">待接入</span>';

      var aMetaExtra = '';
      if (a.state === 'loading') aMetaExtra = '<span class="ma-sub-time">更新中…</span>';
      else if (aBanned) aMetaExtra = '<span class="ma-sub-err">' + esc(acctBanReasonOf(st, a) ? ('封禁：' + acctBanReasonOf(st, a).slice(0, 26)) : '账号已被封禁') + '</span>';
      else if (aExp) aMetaExtra = '<span class="ma-sub-warn">需重登</span>';
      else if (aIsErr) aMetaExtra = '<span class="ma-sub-err">' + esc((aCs && aCs.reason) ? ('不通 · ' + aCs.reason.slice(0, 14)) : '接口未通') + '</span>';
      else if (aCs && !aCs.ok && !aCs.staleModel && !aCs.skipped) aMetaExtra = '<span class="ma-sub-warn">' + esc(aCs.noKey ? '无密钥' : (aCs.tempWarn ? '拥堵' : '探针未通')) + '</span>';
      else if (a.live && a.live.updatedAt) aMetaExtra = '<span class="ma-sub-time">更新于 ' + esc(fmtUpdTime(a.live.updatedAt)) + '</span>';
      else if (aCs && aCs.ok && aCs.ms > 0) aMetaExtra = '<span class="ma-sub-time">' + esc(fmtLatencyMs(aCs.ms)) + '</span>';

      var idxCls = isAct ? ' active' : (aIsErr ? ' err' : (aIsWarn ? ' warn' : ''));
      return '<div class="ma-sub-row' + (isAct ? ' active' : '') + '" data-aid="' + esc(a.id) + '" role="button" tabindex="0" onclick="event.stopPropagation();onMultiSubAcctTap(\'' + escJs(st.id) + '\',\'' + escJs(a.id) + '\',' + pageIdx + ')">' +
        '<span class="ma-idx' + idxCls + '">' + (aIdx + 1) + '</span>' +
        '<div class="ma-sub-main">' +
          '<div class="ma-sub-top"><span class="ma-sub-label">' + esc(aLabel) + aNameExtra + '</span>' + aPills + '</div>' +
          '<div class="ma-sub-meta">' + ckPillSub + aMetaExtra + '</div>' +
        '</div>' +
        '<div class="ma-sub-right">' +
          '<div>' + aBalHtml + (aSubTagTxt ? '<div class="ma-sub-ktag">' + esc(aSubTagTxt) + '</div>' : '') + '</div>' +
          (!aBanned && !aOff
            ? ((!aCkDis && !(typeof isSiteCheckinDisabledToday === 'function' && isSiteCheckinDisabledToday(st)) && !aCkDone && st.webLogin)
                ? ('<button type="button" class="ma-qact-btn" aria-label="立即签到该账号" onclick="event.stopPropagation();doCheckinAcct(\'' + escJs(st.id) + '\',\'' + escJs(a.id) + '\')">' + (ckSingles[acctKeyOf(st, a)] ? '…' : '签') + '</button>')
                : ('<button type="button" class="ma-qact-btn ghost" aria-label="刷新该账号" onclick="event.stopPropagation();refreshOneAcct(\'' + escJs(st.id) + '\',\'' + escJs(a.id) + '\')">' + (refreshOnes[acctKeyOf(st, a)] ? '…' : '刷') + '</button>'))
            : '') +
          '<span class="ma-sub-chev" aria-hidden="true">›</span>' +
        '</div>' +
      '</div>';
    }).join('');

    var mDot = (anyBannedA || anyErrA) ? 'err' : ((anyBadA || anyExpA) ? 'warn' : (anyLiveA ? 'live' : dotCls));
    var headBadge = '';
    if (anyBannedA) headBadge = '<span class="mini-pill err">有封禁</span>';
    else if (anyExpA || st.state === 'needlogin') headBadge = '<span class="mini-pill warn">需重登</span>';
    else if (anyQuarA) headBadge = '<span class="mini-pill warn">隔离待处置</span>';
    else if (anyPagePendA) headBadge = '<span class="mini-pill warn">页面待签</span>';
    else if (anyBadA) headBadge = '<span class="mini-pill warn">需处理</span>';
    else if (!isCheckinDisabled(st) && isSiteCheckinDisabledToday(st)) headBadge = '<span class="mini-pill">站方未开签</span>';
    else if (eligA && doneCkA === eligA) headBadge = '<span class="mini-pill ok">全签</span>';
    else if (eligA && doneCkA > 0) headBadge = '<span class="mini-pill">' + doneCkA + '/' + eligA + '已签</span>';
    else if (eligA) headBadge = '<span class="mini-pill">待签</span>';

    var famTxt = stationFamilyBadgeText(st);
    var ckSummaryTxt = (!isCheckinDisabled(st) && isSiteCheckinDisabledToday(st))
      ? '站方未开签'
      : (eligA ? ('已签 ' + doneCkA + '/' + eligA + '号') : (isCheckinDisabled(st) ? '已关签到' : '待接入'));
    var headSubHtml = anyLoadingA
      ? ('<span>' + accts.length + '个账号 · 正在同步…</span>')
      : (esc(accts.length + '个账号') + (famTxt ? (' · ' + esc(famTxt)) : '') + ' · ' + esc(ckSummaryTxt));

    var _mCur0 = dispCur(st);
    var _mTotPts = 0, _mHasPts = false;
    if (!_mCur0.points) {
      accts.forEach(function (aP) {
        if (aP && aP.live && aP.live.points != null && isFinite(Number(aP.live.points))) {
          _mTotPts += Number(aP.live.points);
          _mHasPts = true;
        }
      });
    }
    var _mPtsTxt = _mHasPts ? fmtNum(_mTotPts, Math.abs(_mTotPts - Math.round(_mTotPts)) < 0.005 ? 0 : 2, '', ' 积分') : '';
    var _mShowPtsPri = _mHasPts && _mTotPts > 0 && (totInfo.balance == null || Number(totInfo.balance) <= 0.0001);
    var totBalHtml = _mShowPtsPri
      ? '<div class="m-bal green">' + esc(_mPtsTxt) + '</div>'
      : (totInfo.balance == null
          ? '<div class="m-bal">—</div>'
          : '<div class="m-bal' + (totInfo.hasLive ? ' green' : '') + '"' + balAttrs(st, totInfo.balance) + '>' + fmtMoneyHtml(st, totInfo.balance) + '</div>');
    var totSubTag = _mShowPtsPri
      ? (totInfo.balance != null ? ('合计额度 ' + fmtMoney(st, totInfo.balance)) : '合计积分')
      : (_mHasPts && _mTotPts > 0 ? ('+' + _mPtsTxt) : (totInfo.balFromKey ? '合计钥额' : (!totInfo.hasLive && totInfo.balance != null ? '示例合计' : '合计余额')));
    var expSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg>';

    return '<div class="mini mini-multi ov-card-row' + (expOpen ? ' expanded' : '') + '" data-stid="' + esc(st.id) + '">' +
      '<div class="mini-head" onclick="onMiniRowClick(' + pageIdx + ')">' +
        '<div class="m-main">' +
          '<div class="m-name-line"><span class="dot' + (mDot ? ' ' + mDot : '') + '"></span><div class="m-name">' + (st.starred ? '<span class="mini-star" aria-label="已收藏">★</span>' : '') + esc(st.name) + '</div><span class="mini-pill acct">' + accts.length + '号</span></div>' +
          '<div class="m-status">' + headBadge + '<span class="m-mdl-cnt">' + headSubHtml + '</span></div>' +
          remarkHtml +
        '</div>' +
        '<div class="st-right">' +
          '<div>' + totBalHtml + '<div class="st-bal-tag">' + totSubTag + '</div></div>' +
          '<button type="button" class="m-exp-btn" aria-expanded="' + (expOpen ? 'true' : 'false') + '" aria-label="' + (expOpen ? '收起子账号' : '展开子账号') + '" onclick="event.stopPropagation();toggleMultiAcctExpand(\'' + escJs(st.id) + '\')">' + expSvg + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="ma-drawer"><div class="ma-drawer-inner">' +
        '<div class="ma-sub-list">' + subRowsHtml + '</div>' +
        '<div class="ma-foot">' +
          '<button type="button" class="ma-add-btn" onclick="event.stopPropagation();openAcctSheet(\'' + escJs(st.id) + '\')">+ 添加账号</button>' +
        '</div>' +
      '</div></div>' +
    '</div>';
  }

  var isSingleNeedLogin = (st.state === 'needlogin' || actLView.expired);
  if (isSingleNeedLogin) ckPill = '<span class="mini-pill warn">需重登</span>';
  else if (actA && actA.identityQuarantineSummary) ckPill = '<span class="mini-pill warn">隔离待处置</span>';
  else if (actA && actA.pageModePending && !checkinToday(st)) ckPill = '<span class="mini-pill warn">页面待签</span>';
  else if (isCheckinDisabled(st)) ckPill = '';
  else if (isSiteCheckinDisabledToday(st)) ckPill = '<span class="mini-pill">站方未开签</span>';
  else if (checkinToday(st)) ckPill = '<span class="mini-pill ok">已签</span>';
  else if (st.checkin === 'todo' || st.checkin === 'done') ckPill = '<span class="mini-pill">待签</span>';
  if (connPill && ckPill) {
    if (isSingleNeedLogin && cs && cs.ok) { connPill = ''; }
    else if (stationFilter === 'todo' && !checkinToday(st) && !isCheckinDisabled(st) && !isSiteCheckinDisabledToday(st) && (st.checkin === 'todo' || st.checkin === 'done')) {
      /* 待签筛选下同时保留「待签」与异常标签，避免用户疑惑为什么异常站出现在待签里 */
      ckPill = '<span class="mini-pill">待签</span>' + connPill;
      connPill = '';
    } else { ckPill = connPill; connPill = ''; }
  }

  var _bmMini = billingModeOf(st);
  var _subDaysM = _bmMini === 'subscription' ? subscriptionDaysLeft(st) : null;
  var _lowBalM = isStationLowBalance(st);
  if (!ckPill && _lowBalM) ckPill = '<span class="mini-pill warn">低余额</span>';
  var _cMini0 = dispCur(st);
  var _dualPtsMini = (!_cMini0.points && st.live && st.live.points != null && isFinite(Number(st.live.points))) ? Number(st.live.points) : null;
  var _dualPtsTxt = _dualPtsMini != null ? fmtNum(_dualPtsMini, Math.abs(_dualPtsMini - Math.round(_dualPtsMini)) < 0.005 ? 0 : 2, '', ' 积分') : '';
  var _showPtsPrimary = _dualPtsMini != null && _dualPtsMini > 0 && (d.balance == null || Number(d.balance) <= 0.0001);
  var bal;
  if (_showPtsPrimary) {
    bal = '<div class="m-bal green">' + esc(_dualPtsTxt) + '</div>';
  } else if (d.balance != null) {
    bal = '<div class="m-bal' + (_lowBalM ? ' warn' : (st.live ? ' green' : '')) +
      '"' + balAttrs(st, d.balance) + '>' + fmtMoneyHtml(st, d.balance) + '</div>';
  } else if (_bmMini === 'unmetered') {
    bal = '<div class="m-bal m-bal-mode' + (st.models && st.models.length ? ' green' : '') + '">本地直连</div>';
  } else if (_bmMini === 'payg') {
    bal = '<div class="m-bal m-bal-mode' + (st.models && st.models.length ? ' green' : '') + '">按量直连</div>';
  } else if (_bmMini === 'subscription') {
    bal = '<div class="m-bal m-bal-mode' + (_subDaysM != null && _subDaysM <= 3 ? ' warn' : ' green') + '">' +
      (_subDaysM != null ? (_subDaysM > 0 ? ('剩 ' + _subDaysM + ' 天') : '已到期') : '订阅套餐') + '</div>';
  } else {
    bal = '<div class="m-bal">—</div>';
  }
  var balTagText = d.balFromKey ? '钥额度' : ((!st.live && d.balance != null && (st.dataKind === 'demo' || st.dataKind === 'partial')) ? '示例余额' : '');
  var balTagCls = '';
  if (!balTagText && _showPtsPrimary && d.balance != null) {
    balTagText = '额度 ' + fmtMoney(st, d.balance);
    balTagCls = ' cost';
  } else if (!balTagText && _dualPtsMini != null && _dualPtsMini > 0) {
    balTagText = '+' + _dualPtsTxt;
    balTagCls = ' inc';
  }
  if (!balTagText && _bmMini === 'subscription' && d.balance != null && _subDaysM != null) {
    balTagText = _subDaysM > 0 ? ('剩 ' + _subDaysM + ' 天') : '套餐已到期';
    balTagCls = _subDaysM <= 3 ? ' warn' : ' cost';
  }
  if (!balTagText) {
    var todayLed = null;
    try {
      var _akT = acctKeyOf(st, actA), _dayT = stationTodayStr(st);
      todayLed = (typeof ckLedgerTodayEntry === 'function') ? ckLedgerTodayEntry(_akT, _dayT) : null;
    } catch (eLed) { typeof diagSwallow === 'function' && diagSwallow('01:5637', eLed); }
    if (cs && cs.ok && cs.ms > 0) {
      balTagText = fmtLatencyMs(cs.ms);
      balTagCls = ' cost';
    } else if (isSingleNeedLogin) {
      balTagText = '需重登';
      balTagCls = ' warn';
    } else if (todayLed && Number(todayLed.origAmt) > 0.0001) {
      balTagText = '今签 ' + fmtMoneyDelta(st, Number(todayLed.origAmt));
      balTagCls = ' inc';
    } else if (st.live && d.today != null && d.today > 0.0001) {
      var _cMin = dispCur(st);
      balTagText = (_cMin.points || _cMin.tokens || d.today >= 0.005) ? ('今耗 ' + fmtMoney(st, d.today)) : ('今耗 <' + (_cMin.sym || '$') + '0.01');
      balTagCls = ' cost';
    }
  }
  var _mdlCntMini = (typeof stationModelsOf === 'function') ? stationModelsOf(st).length : ((st.models && st.models.length) || 0);
  var _rowBadge = ckPill || connPill || (isCheckinDisabled(st) ? '<span class="mini-pill">免签</span>' : '');
  var _rowSubTxt = _mdlCntMini > 0
    ? ('<span class="m-mdl-cnt">' + _mdlCntMini + ' 模型</span>')
    : ('<span class="m-mdl-cnt">' + statusHtml + '</span>');
  if (actBanned || isSingleNeedLogin || (cs && !cs.ok && !cs.staleModel && !cs.skipped)) {
    _rowSubTxt = '<span class="m-mdl-cnt">' + statusHtml + '</span>';
  }
  return '<div class="mini ov-card-row" data-stid="' + esc(st.id) + '" onclick="onMiniRowClick(' + pageIdx + ')">' +
    '<div class="m-main">' +
      '<div class="m-name-line"><span class="dot' + (dotCls ? ' ' + dotCls : '') + '"></span><div class="m-name">' + (st.starred ? '<span class="mini-star" aria-label="已收藏">★</span>' : '') + esc(st.name) + '</div>' + acctPill + '</div>' +
      '<div class="m-status">' + _rowBadge + _rowSubTxt + '</div>' +
      remarkHtml +
    '</div>' +
    '<div class="st-right">' +
      '<div>' + bal + (balTagText ? '<div class="st-bal-tag' + balTagCls + '">' + esc(balTagText) + '</div>' : '') + '</div>' +
      ((stationFilter === 'todo' && !actBanned && !isCheckinDisabled(st) && !isSiteCheckinDisabledToday(st) && !checkinToday(st) && st.webLogin)
        ? ('<button type="button" class="mini-qck-btn" aria-label="快捷签到" onclick="event.stopPropagation();doCheckin(\'' + escJs(st.id) + '\')">' + (ckSingles[acctKeyOf(st, actA)] ? '签中' : '签到') + '</button>')
        : '') +
    '</div>' +
  '</div>';
}

