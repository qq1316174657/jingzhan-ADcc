// 镜站 v4.1.16 偶发提醒误报修复测试（归档未确认落盘 / 后台签到可能用旧配置）
// 桥 mock 用 Java 真实回执形状；假定时器驱动回读/重试时序，断言真实行为：
// 超时后写入实际成功不弹、真失败重试一次后才弹、应用锁文案区分、
// 冷启动（划掉重开=全新 JS 上下文）首次保存放宽回读等待。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', 'src', 'modules');
const pkg = path.resolve(here, '..', '..');
const cache = {};
function src(file) {
  if (!cache[file]) cache[file] = fs.readFileSync(path.join(root, file), 'utf8');
  return cache[file];
}
function pkgSrc(rel) { return fs.readFileSync(path.join(pkg, rel), 'utf8'); }
function extract(file, name) {
  const text = src(file);
  const re = new RegExp('function\\s+' + name + '\\s*\\(');
  const m = re.exec(text);
  if (!m) throw new Error('未找到函数 ' + name + ' @ ' + file);
  let i = text.indexOf('{', m.index);
  let depth = 0; const start = m.index;
  let inStr = null, inLine = false, inBlock = false, escNext = false;
  for (; i < text.length; i++) {
    const c = text[i], n = text[i + 1] || '';
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
    if (inStr) {
      if (escNext) { escNext = false; continue; }
      if (c === '\\') { escNext = true; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return text.slice(start, i + 1); }
  }
  throw new Error('函数提取不完整 ' + name);
}
function slice(file, begin, end) {
  const text = src(file);
  const a = text.indexOf(begin), b = text.indexOf(end);
  if (a < 0 || b < 0 || b <= a) throw new Error('未找到标记段 ' + begin + ' @ ' + file);
  return text.slice(a, b + end.length);
}
let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) pass++;
  else { fail++; console.log('FAIL', label); }
}
function eq(a, b, label) {
  ok(JSON.stringify(a) === JSON.stringify(b), label + ' got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b));
}
const M01 = '01-core-bridge-state.js', M09 = '09-native-ops-backup.js', M10 = '10-chat-core-sandbox.js';
const R_OK = '{"ok":true,"state":"confirmed"}';
const R_LOCK = '{"ok":false,"state":"failed","error":"app_locked"}';
const R_TIMEOUT = '{"ok":false,"state":"unconfirmed","error":"archive_write_timeout"}';
const R_WRITE_FAIL = '{"ok":false,"state":"failed","error":"archive_write_failed"}';

function fakeTimers() {
  let seq = 0; const q = [];
  return {
    setTimeout(fn, delay) { const id = ++seq; q.push({ id, fn, delay: Number(delay) || 0 }); return id; },
    clearTimeout(id) { const i = q.findIndex((t) => t.id === id); if (i >= 0) q.splice(i, 1); },
    flush(max) {
      let steps = 0;
      while (q.length && steps < (max || 50)) {
        q.sort((x, y) => (x.delay - y.delay) || (x.id - y.id));
        const t = q.shift(); steps++; t.fn();
      }
      return steps;
    },
    pending() { return q.length; },
  };
}
function loadCode(code, globals, names) {
  const ctx = vm.createContext(Object.assign(
    { console, Promise, Date, Math, JSON, diagSwallow: () => {} }, globals || {}));
  vm.runInContext(code, ctx);
  const out = {};
  for (const n of names) out[n] = ctx[n];
  out._ctx = ctx;
  return out;
}
const bridge01 = () => ['parseBridgeReceipt', 'bridgeReceiptState', 'bridgeCallReceipt', 'bridgeCallReceiptEx', 'bridgeReceiptReasonCode']
  .map((n) => extract(M01, n)).join('\n');

// ---- 1) bridgeCallReceiptEx 保留 error/版本 + 原因码三分
{
  const env = loadCode(bridge01(), {
    MuseBridge: {
      wsSaveArchive: () => R_TIMEOUT,
      syncNativeMeta: () => '{"ok":false,"state":"unconfirmed","error":"timeout","versionBefore":7}',
      locked: () => R_LOCK,
      writeFail: () => R_WRITE_FAIL,
      okCall: () => R_OK,
    },
    window: {},
  }, ['bridgeCallReceiptEx', 'bridgeReceiptReasonCode', 'bridgeCallReceipt']);
  const r1 = env.bridgeCallReceiptEx('wsSaveArchive', ['w', '{}']);
  ok(r1.state === 'unconfirmed' && r1.error === 'archive_write_timeout', 'FP1 Ex 保留 unconfirmed+error');
  const r2 = env.bridgeCallReceiptEx('syncNativeMeta', ['[]', '{}']);
  ok(r2.state === 'unconfirmed' && r2.versionBefore === 7, 'FP1 Ex 保留 versionBefore');
  eq(env.bridgeReceiptReasonCode(env.bridgeCallReceiptEx('locked', [])), 'app_locked', 'FP1 原因码 app_locked');
  eq(env.bridgeReceiptReasonCode(r1), 'timeout', 'FP1 原因码 timeout');
  eq(env.bridgeReceiptReasonCode(env.bridgeCallReceiptEx('writeFail', [])), 'write_failed', 'FP1 原因码 write_failed');
  eq(env.bridgeCallReceipt('okCall', []), 'ok', 'FP1 旧 bridgeCallReceipt 兼容');
  eq(env.bridgeCallReceiptEx('missing', []).state, 'fail', 'FP1 桥缺失=fail');
}

// ---- 归档环境工厂：全新上下文 = 冷启动划掉重开形状
function archiveEnv(bridgeImpl) {
  const timers = fakeTimers();
  const tips = [];
  let exportedSeq = 1000;
  const state = { saveCalls: [], loadCalls: 0, lastPayload: null };
  const bridge = Object.assign({}, bridgeImpl(state));
  const code = bridge01() + '\n' + slice(M10, '/* TOAST-FP-ARCHIVE-BEGIN */', '/* TOAST-FP-ARCHIVE-END */');
  const env = loadCode(code, {
    MuseBridge: bridge,
    window: { MuseBridge: bridge },
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    _wsArchiveTimers: {},
    getCurrentWsId: () => 'ws_workstation',
    buildWorkspaceArchivePayload: (wid) => ({
      schema: 'jingzhan-workspace-archive-v1', exportedAt: ++exportedSeq,
      workspace: { id: wid, name: '工作站', kind: 'local' },
      memory: { enabled: true, items: [], peerClearedAt: 0 }, sessions: [],
    }),
    tipMsg: (msg) => tips.push(String(msg)),
  }, ['scheduleSaveWorkspaceArchive', 'wsArchiveLandedExportedAt', 'wsArchiveFailTipText']);
  return { env, timers, tips, state };
}

// ---- 2) 超时后写入实际成功：回读 exportedAt 命中，不弹、不重试
{
  const { env, timers, tips, state } = archiveEnv((st) => ({
    wsSaveArchive: (wid, json) => { st.saveCalls.push(json); st.lastPayload = JSON.parse(json); return R_TIMEOUT; },
    wsLoadArchive: () => { st.loadCalls++; return JSON.stringify(st.lastPayload); },
  }));
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  timers.flush();
  eq(state.saveCalls.length, 1, 'FP2 超时落盘只写一次不重试');
  ok(state.loadCalls >= 1, 'FP2 超时后有回读核对');
  eq(tips, [], 'FP2 超时后写入成功不弹');
}

// ---- 3) 冷启动首次保存放宽等待：第一次回读未落、第二次回读落盘，仍不重试不弹
{
  const { env, timers, tips, state } = archiveEnv((st) => ({
    wsSaveArchive: (wid, json) => { st.saveCalls.push(json); st.lastPayload = JSON.parse(json); return R_TIMEOUT; },
    wsLoadArchive: () => {
      st.loadCalls++;
      if (st.loadCalls === 1) return JSON.stringify({ exportedAt: 1, workspace: { id: 'ws_workstation' }, sessions: [] });
      return JSON.stringify(st.lastPayload);
    },
  }));
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  timers.flush();
  eq(state.saveCalls.length, 1, 'FP3 冷启动放宽等待期内不抢重试');
  ok(state.loadCalls >= 2, 'FP3 冷启动多次回读');
  eq(tips, [], 'FP3 冷启动划掉重开形状不弹');
}

// ---- 4) 真失败：回读未落 -> 自动重试一次 -> 仍失败才弹（一句话）
{
  const { env, timers, tips, state } = archiveEnv((st) => ({
    wsSaveArchive: (wid, json) => { st.saveCalls.push(json); st.lastPayload = JSON.parse(json); return R_WRITE_FAIL; },
    wsLoadArchive: () => { st.loadCalls++; return JSON.stringify({ exportedAt: 1, workspace: { id: 'ws_workstation' }, sessions: [] }); },
  }));
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  timers.flush();
  eq(state.saveCalls.length, 2, 'FP4 真失败自动重试一次');
  eq(tips.length, 1, 'FP4 确认失败才弹且只弹一次');
  ok(/保存失败/.test(tips[0]) && !/未确认/.test(tips[0]), 'FP4 文案说确认失败不说未确认: ' + tips[0]);
}

// ---- 5) 应用锁（第二轮 P1 语义）：app_locked=等待解锁，不烧重试、
// 不弹失败；久锁也不误报，解锁后以原预算落盘。旧语义「持续锁定
// 弹应用锁文案」正是中途锁定误报根源，已废弃。
{
  let lockedA = true;
  const a = archiveEnv((st) => ({
    wsSaveArchive: (wid, json) => { st.saveCalls.push(json); return lockedA ? R_LOCK : R_OK; },
    wsLoadArchive: () => lockedA ? '{"ok":false,"error":"app_locked","locked":true}' : '',
  }));
  a.env.scheduleSaveWorkspaceArchive('ws_workstation');
  a.timers.flush(3);
  eq(a.tips, [], 'FP5 锁定等待期不弹');
  lockedA = false;
  a.timers.flush();
  eq(a.state.saveCalls.length, 2, 'FP5 解锁后重新保存一次');
  eq(a.tips, [], 'FP5 解锁后重试成功不弹');

  let lockedB = true;
  const b = archiveEnv((st) => ({
    wsSaveArchive: (wid, json) => { st.saveCalls.push(json); return lockedB ? R_LOCK : R_OK; },
    wsLoadArchive: () => lockedB ? '{"ok":false,"error":"app_locked","locked":true}' : '',
  }));
  b.env.scheduleSaveWorkspaceArchive('ws_workstation');
  b.timers.flush(20);
  eq(b.tips, [], 'FP5 持续锁定等待解锁不误报');
  eq(b.state.saveCalls.length, 1, 'FP5 久锁不烧重试 saveCalls=' + b.state.saveCalls.length);
  ok(b.env.wsArchiveFailTipText('app_locked') !== b.env.wsArchiveFailTipText('write_failed'), 'FP5 两类文案不同');
  lockedB = false;
  b.timers.flush();
  eq(b.tips, [], 'FP5 久锁解锁后落盘不弹');
  eq(b.state.saveCalls.length, 2, 'FP5 解锁后保存成功');
}

// ---- 6) 新保存覆盖旧未确认：旧流程不弹
{
  let n = 0;
  const { env, timers, tips, state } = archiveEnv((st) => ({
    wsSaveArchive: (wid, json) => { st.saveCalls.push(json); st.lastPayload = JSON.parse(json); n++; return n === 1 ? R_TIMEOUT : R_OK; },
    wsLoadArchive: () => JSON.stringify({ exportedAt: 1, workspace: { id: 'ws_workstation' }, sessions: [] }),
  }));
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  timers.flush(1); // 500ms 防抖到期，首次保存超时未确认
  eq(env.scheduleSaveWorkspaceArchive('ws_workstation', true), true, 'FP6 新保存确认成功');
  timers.flush();
  eq(tips, [], 'FP6 被新保存覆盖的旧未确认不弹');
}

// ---- 7) wsArchiveLandedExportedAt 判定：>= 命中、旧代次/锁回执不命中
{
  const { env } = archiveEnv(() => ({}));
  ok(env.wsArchiveLandedExportedAt('{"exportedAt":1005,"workspace":{"id":"w"}}', 'w', 1005) === true, 'FP7 exportedAt 相等=落盘');
  ok(env.wsArchiveLandedExportedAt('{"exportedAt":1006,"workspace":{"id":"w"}}', 'w', 1005) === true, 'FP7 更新代次=落盘(覆盖)');
  ok(env.wsArchiveLandedExportedAt('{"exportedAt":1004,"workspace":{"id":"w"}}', 'w', 1005) === false, 'FP7 旧代次≠落盘');
  ok(env.wsArchiveLandedExportedAt('{"ok":false,"error":"app_locked"}', 'w', 1005) === false, 'FP7 锁回执≠落盘');
  ok(env.wsArchiveLandedExportedAt('', 'w', 1005) === false, 'FP7 空回读≠落盘');
}

// ---- 设置桥（后台元数据/代理）环境
function settingsEnv(seedPending) {
  const timers = fakeTimers();
  const tips = []; const diags = [];
  const store = {};
  if (seedPending) store.toastFpPending = JSON.stringify(seedPending);
  const code = bridge01() + '\n' + slice(M09, '/* TOAST-FP-SETTINGS-BEGIN */', '/* TOAST-FP-SETTINGS-END */');
  const env = loadCode(code, {
    MuseBridge: {}, window: {},
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    tipMsg: (msg) => tips.push(String(msg)),
    pushLocalDiag: (cat, target, status, msg, lvl) => diags.push({ cat, target, msg, lvl }),
  }, ['metaSyncReceiptOk', 'metaSyncReceiptState', 'notifySettingsBridgeFail',
      'settingsWriteWithConfirm', 'proxyMapLanded', 'metaVersionLanded',
      'settingsPendingGet', 'settingsPendingMark']);
  const pendingOf = (what) => {
    try { return (JSON.parse(store.toastFpPending || '{}') || {})['settings:' + what]; }
    catch (e) { return undefined; }
  };
  return { env, timers, tips, diags, store, pendingOf };
}

// ---- 8) 旧配置提醒：syncNativeMeta 超时但版本已推进（写入实际完成）不弹
{
  const { env, timers, tips } = settingsEnv();
  let writes = 0, finalFail = null, landed = 0;
  const receipt = env.settingsWriteWithConfirm({
    what: '后台元数据',
    write: () => { writes++; return env.metaSyncReceiptState('{"ok":false,"state":"unconfirmed","error":"timeout","versionBefore":7}'); },
    readLanded: (r) => env.metaVersionLanded(r.versionBefore, 8),
    onLanded: () => { landed++; },
    onFinalFail: (reason) => { finalFail = reason; notifyFail(env, '后台元数据', reason); },
  });
  function notifyFail(e, what, reason) { e.notifySettingsBridgeFail(what, reason); }
  eq(receipt.state, 'unconfirmed', 'FP8 超时回执=unconfirmed 不是失败');
  timers.flush();
  eq(writes, 1, 'FP8 版本推进证明落盘不重试');
  eq(finalFail, null, 'FP8 超时后写入成功不走失败');
  eq(tips, [], 'FP8 不弹旧配置提醒');
  ok(landed >= 1, 'FP8 onLanded 回调');
}

// ---- 9) 旧配置真失败：回读未推进 -> 重试一次 -> 仍失败才弹，原因码入诊断
{
  const { env, timers, tips, diags } = settingsEnv();
  let writes = 0;
  env.settingsWriteWithConfirm({
    what: '后台元数据',
    write: () => { writes++; return env.metaSyncReceiptState('{"ok":false,"state":"failed","error":"meta_write_failed","versionBefore":7}'); },
    readLanded: (r) => env.metaVersionLanded(r.versionBefore, 7),
    onLanded: () => {},
    onFinalFail: (reason) => env.notifySettingsBridgeFail('后台元数据', reason),
  });
  timers.flush();
  eq(writes, 2, 'FP9 真失败重试一次');
  eq(tips.length, 1, 'FP9 确认失败才弹一次');
  ok(/旧配置/.test(tips[0]), 'FP9 文案保留旧配置后果: ' + tips[0]);
  ok(diags.some((d) => /write_failed/.test(d.msg)), 'FP9 诊断带原因码 write_failed');
}

// ---- 10) 应用锁文案区分 + 锁后重试成功不弹；metaSyncReceiptOk 三态
{
  const { env, timers, tips } = settingsEnv();
  env.notifySettingsBridgeFail('代理设置', 'app_locked');
  ok(tips.length === 1 && /应用锁/.test(tips[0]), 'FP10 应用锁文案区分: ' + tips[0]);

  const s2 = settingsEnv();
  let writes = 0;
  s2.env.settingsWriteWithConfirm({
    what: '代理设置',
    write: () => { writes++; return s2.env.metaSyncReceiptState(writes === 1 ? R_LOCK : R_OK); },
    readLanded: () => false,
    onLanded: () => {},
    onFinalFail: (reason) => s2.env.notifySettingsBridgeFail('代理设置', reason),
  });
  s2.timers.flush();
  eq(writes, 2, 'FP10 应用锁退避重试一次');
  eq(s2.tips, [], 'FP10 解锁重试成功不弹');

  ok(env.metaSyncReceiptOk(R_OK) === true, 'FP10 confirmed=ok');
  ok(env.metaSyncReceiptOk('{"ok":false,"state":"unconfirmed","error":"timeout"}') === false, 'FP10 unconfirmed 不是 ok');
  ok(env.metaSyncReceiptOk(false) === false, 'FP10 bool false 兼容');
  ok(env.metaSyncReceiptOk(undefined) === true, 'FP10 旧桥 void 兼容');
  ok(env.metaVersionLanded(7, 8) === true && env.metaVersionLanded(7, 7) === false
    && env.metaVersionLanded(null, 8) === false, 'FP10 版本推进判定');
  ok(env.proxyMapLanded('{"b":1,"a":{"y":2,"x":3}}', '{"a":{"x":3,"y":2},"b":1}') === true, 'FP10 代理回读规范化相等');
  ok(env.proxyMapLanded('{}', '{"a":1}') === false, 'FP10 代理回读不一致');
  ok(env.proxyMapLanded('{"ok":false,"error":"app_locked"}', '{"a":1}') === false, 'FP10 代理锁回执不一致');
}

// ---- 11) 原生侧静态证据：syncNativeMeta 三态回执+版本、回读桥登记、归档超时仍 unconfirmed
{
  const main = pkgSrc('native-patch/src/com/adcc/relaypreview/MainActivity.java');
  const kit = pkgSrc('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
  const reg = pkgSrc('native-patch/src/com/adcc/relaypreview/BridgeRegistry.java');
  ok(/public String syncNativeMeta\(/.test(main), 'FP11 syncNativeMeta 回 JSON 三态串');
  ok(/versionBefore/.test(kit) && /"timeout"/.test(kit), 'FP11 原生超时回 unconfirmed+versionBefore');
  ok(/public String getNativeMetaSyncState\(/.test(main), 'FP11 新增版本回读桥');
  ok(reg.includes('put("MainActivity.getNativeMetaSyncState", SENSITIVE)'), 'FP11 回读桥登记 SENSITIVE');
  ok(/archive_write_timeout/.test(main) && /state\\":\\"unconfirmed/.test(main), 'FP11 归档超时仍 unconfirmed(非失败)');
  const src09 = src(M09), src10 = src(M10);
  ok(!src10.includes('工作区归档未确认落盘，建议导出备份'), 'FP11 旧归档误报文案已移除');
  ok(src09.includes('getNativeMetaSyncState') && src09.includes('settingsWriteWithConfirm'), 'FP11 设置桥走回读确认');
  ok(src10.includes('wsLoadArchive') && src10.includes('exportedAt'), 'FP11 归档走 exportedAt 回读');
}


// ---- 12) Q P0：回读读磁盘（代理绕缓存/元数据读 prefs 文件）、划掉补检标记
{
  const main = pkgSrc('native-patch/src/com/adcc/relaypreview/MainActivity.java');
  const kit = pkgSrc('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
  const reg = pkgSrc('native-patch/src/com/adcc/relaypreview/BridgeRegistry.java');
  ok(/getProxyMapJsonFromDisk/.test(kit), 'P0 代理回读绕内存缓存读磁盘');
  ok(/public String getProxyMapDisk\(/.test(main), 'P0 代理磁盘回读桥');
  ok(reg.includes('put("MainActivity.getProxyMapDisk", SENSITIVE)'), 'P0 代理磁盘桥登记');
  ok(/relay_native_v4\.xml|shared_prefs/.test(kit), 'P0 元数据版本读磁盘 prefs 文件');
  const src09 = src(M09), src10 = src(M10);
  ok(src09.includes('getProxyMapDisk'), 'P0 JS 代理回读走磁盘桥');
  ok(src10.includes('toastFpPending') && src09.includes('toastFpPending'), 'P0 划掉补检标记(归档+设置)');
  // 原写入超时后继续执行证据：超时不 cancel + 单线程池串行
  ok(!/fut\.cancel/.test(main) && !/fut\.cancel/.test(kit), 'P0 超时不 cancel 原写入继续');
  const wskit = pkgSrc('native-patch/src/com/adcc/relaypreview/WorkspaceKit.java');
  ok(/archiveWriterLoop/.test(wskit) && /ARCHIVE_PENDING/.test(wskit), 'P0 归档单写线程串行+pending 合并（替代旧单线程 FIFO 池）');
  ok(/PERSIST_EXEC = new ThreadPoolExecutor\(\s*1, 1/.test(kit), 'P0 元数据单线程 FIFO 互斥');
}

// ---- 13) 签到失败原因显示：各失败类型一句话带具体原因，成功不带多余信息
{
  const M04 = '04-checkin-engine.js';
  const env = loadCode(extract(M04, 'ckFailReasonText'), {}, ['ckFailReasonText']);
  eq(env.ckFailReasonText({ kind: 'manual', needRegion: true, text: "没找到『立即签到』，请手动签到" }),
    '签到失败：未找到『立即签到』', 'CK 未找到按钮带词');
  eq(env.ckFailReasonText({ kind: 'verify', text: '安全验证等待超时' }),
    '签到失败：验证未通过', 'CK 验证未通过');
  eq(env.ckFailReasonText({ kind: 'expired', text: '登录已失效' }),
    '签到失败：登录过期', 'CK 登录过期');
  eq(env.ckFailReasonText({ kind: 'unconfirmed', netErr: '今日签到次数已达上限' }),
    '签到失败：今日签到次数已达上限', 'CK 站点返回原因透传');
  eq(env.ckFailReasonText({ kind: 'fail', text: '接口返回 500' }),
    '签到失败：接口返回 500', 'CK 接口失败原因');
  eq(env.ckFailReasonText({ kind: 'done', text: '签到成功 +$1.00' }), '', 'CK 成功不带失败信息');
  eq(env.ckFailReasonText({ kind: 'already', text: '今日已领' }), '', 'CK 已签不带失败信息');
  const login = pkgSrc('native-patch/src/com/adcc/relaypreview/LoginActivity.java');
  ok(login.includes("ban('签到失败：'+String(net.err)"), 'CK 横幅显示站点失败原因');
  ok(/netErr:net\.err/.test(login), 'CK 回传 netErr 不丢原因');
  ok(login.includes("ban('签到失败：未找到『'+waitWord()+'』"), 'CK 横幅未找到带词');
  const src04 = src(M04);
  ok(src04.includes('ckr.netErr'), 'CK JS 消费 netErr');
  const kit = pkgSrc('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
  ok(/pageModeReason/.test(kit), 'CK 后台通知带失败原因');
}

// ---- 14) 终审残留1：设置类冷启动补检必须真回读磁盘（版本/代理），
// 已落盘清标记不弹（代理精确相等跳过重写），未落盘重试同步、确认失败才弹。
// 旧实现命中标记只打诊断+覆盖重写，无磁盘回读，本节即红测试。
{
  // 14a 代理：标记命中 + 磁盘代理表与当前 want 精确相等 = 已落盘，
  // 先回读、清标记、跳过重写、不弹
  const a = settingsEnv({ 'settings:代理设置': { at: 1, versionBefore: null, error: 'proxy_map_commit_failed' } });
  const orderA = []; let writesA = 0, landedA = 0;
  const receiptA = a.env.settingsWriteWithConfirm({
    what: '代理设置',
    skipWriteIfPendingLanded: true,
    write: () => { writesA++; orderA.push('write'); return a.env.metaSyncReceiptState(R_OK); },
    readLanded: () => { orderA.push('read'); return a.env.proxyMapLanded('{}', '{}'); },
    onLanded: () => { landedA++; },
    onFinalFail: (reason) => a.env.notifySettingsBridgeFail('代理设置', reason),
  });
  a.timers.flush();
  eq(orderA, ['read'], 'FP14a 代理补检先磁盘回读且已落盘跳过重写');
  eq(writesA, 0, 'FP14a 代理已落盘不重写');
  eq(receiptA.state, 'ok', 'FP14a 代理补检已落盘回 ok');
  eq(a.pendingOf('代理设置'), undefined, 'FP14a 代理已落盘清标记');
  eq(a.tips, [], 'FP14a 代理已落盘不弹');
  ok(landedA >= 1, 'FP14a 代理补检走 onLanded');
  ok(a.diags.some((d) => /补检/.test(d.msg) && /已落盘/.test(d.msg)), 'FP14a 诊断记补检已落盘');

  // 14b 元数据：标记命中 + 磁盘版本已推进（>存的 versionBefore）= 旧写已落盘，
  // 清标记不弹；当前 payload 可能更新，仍同步当前数据一次
  const b = settingsEnv({ 'settings:后台元数据': { at: 1, versionBefore: 7, error: 'timeout' } });
  const orderB = []; let writesB = 0;
  b.env.settingsWriteWithConfirm({
    what: '后台元数据',
    write: () => { writesB++; orderB.push('write'); return b.env.metaSyncReceiptState('{"ok":true,"state":"confirmed","version":9,"versionBefore":8}'); },
    readLanded: (r) => { orderB.push('read:' + r.versionBefore); return b.env.metaVersionLanded(r.versionBefore, 8); },
    onLanded: () => {},
    onFinalFail: (reason) => b.env.notifySettingsBridgeFail('后台元数据', reason),
  });
  b.timers.flush();
  eq(orderB, ['read:7', 'write'], 'FP14b 元数据补检先按存的 versionBefore 回读版本再同步当前数据');
  eq(writesB, 1, 'FP14b 元数据旧写已落盘仍同步当前 payload 一次');
  eq(b.pendingOf('后台元数据'), undefined, 'FP14b 元数据已落盘清标记');
  eq(b.tips, [], 'FP14b 元数据已落盘不弹');
  ok(b.diags.some((d) => /补检/.test(d.msg) && /已落盘/.test(d.msg)), 'FP14b 诊断记补检已落盘');

  // 14c 元数据：标记命中但版本未推进 = 未落盘 -> 重试同步（写+重试一次），
  // 回读仍未推进、确认失败才弹一次
  const c = settingsEnv({ 'settings:后台元数据': { at: 1, versionBefore: 7, error: 'timeout' } });
  const orderC = []; let writesC = 0;
  c.env.settingsWriteWithConfirm({
    what: '后台元数据',
    write: () => { writesC++; orderC.push('write'); return c.env.metaSyncReceiptState('{"ok":false,"state":"unconfirmed","error":"timeout","versionBefore":7}'); },
    readLanded: (r) => { orderC.push('read:' + r.versionBefore); return c.env.metaVersionLanded(r.versionBefore, 7); },
    onLanded: () => {},
    onFinalFail: (reason) => c.env.notifySettingsBridgeFail('后台元数据', reason),
  });
  c.timers.flush();
  eq(orderC[0], 'read:7', 'FP14c 未落盘也是先回读再重试同步');
  eq(writesC, 2, 'FP14c 未落盘重试同步一次（共两次写）');
  eq(c.tips.length, 1, 'FP14c 确认失败才弹且只弹一次');
  ok(c.diags.some((d) => /补检/.test(d.msg) && /未确认/.test(d.msg)), 'FP14c 诊断记补检未确认落盘');
  ok(c.pendingOf('后台元数据') && c.pendingOf('后台元数据').versionBefore === 7,
    'FP14c 确认失败后标记保留且存 versionBefore 供下次补检');

  // 14d 旧格式标记（只有时间戳数字，无 versionBefore）：默认未确认，
  // 不凭空判落盘，走重试同步；同步成功后清标记不弹
  const d = settingsEnv({ 'settings:后台元数据': 12345 });
  const seenD = []; let writesD = 0;
  d.env.settingsWriteWithConfirm({
    what: '后台元数据',
    write: () => { writesD++; return d.env.metaSyncReceiptState(R_OK); },
    readLanded: (r) => { seenD.push(r.versionBefore); return d.env.metaVersionLanded(r.versionBefore, 99); },
    onLanded: () => {},
    onFinalFail: (reason) => d.env.notifySettingsBridgeFail('后台元数据', reason),
  });
  d.timers.flush();
  eq(seenD, [null], 'FP14d 旧格式标记回读 versionBefore=null 不假判落盘');
  eq(writesD, 1, 'FP14d 旧格式标记重试同步一次');
  eq(d.pendingOf('后台元数据'), undefined, 'FP14d 同步成功清旧标记');
  eq(d.tips, [], 'FP14d 不弹');

  // 14e 无标记：不做补检回读，正常写一次
  const e = settingsEnv();
  let readsE = 0, writesE = 0;
  e.env.settingsWriteWithConfirm({
    what: '后台元数据',
    write: () => { writesE++; return e.env.metaSyncReceiptState(R_OK); },
    readLanded: () => { readsE++; return true; },
    onLanded: () => {},
    onFinalFail: () => {},
  });
  e.timers.flush();
  eq([readsE, writesE], [0, 1], 'FP14e 无标记不补检回读');
  eq(e.tips, [], 'FP14e 不弹');

  // 14f 未确认落标记必须存 versionBefore（下次冷启动补检的回读依据）
  const f = settingsEnv();
  f.env.settingsWriteWithConfirm({
    what: '后台元数据',
    write: () => f.env.metaSyncReceiptState('{"ok":false,"state":"unconfirmed","error":"timeout","versionBefore":7}'),
    readLanded: () => false,
    onLanded: () => {},
    onFinalFail: () => {},
  });
  const markF = f.pendingOf('后台元数据');
  ok(markF && typeof markF === 'object' && markF.versionBefore === 7 && markF.at > 0,
    'FP14f 标记存 {at,versionBefore} 而非只有时间戳: ' + JSON.stringify(markF));
  f.timers.flush();

  // 14g 代理标记命中但磁盘未落盘（不一致）：不跳过，重试同步成功清标记不弹
  const g = settingsEnv({ 'settings:代理设置': { at: 1, versionBefore: null, error: '' } });
  let writesG = 0;
  g.env.settingsWriteWithConfirm({
    what: '代理设置',
    skipWriteIfPendingLanded: true,
    write: () => { writesG++; return g.env.metaSyncReceiptState(R_OK); },
    readLanded: () => g.env.proxyMapLanded('{"old":1}', '{}'),
    onLanded: () => {},
    onFinalFail: (reason) => g.env.notifySettingsBridgeFail('代理设置', reason),
  });
  g.timers.flush();
  eq(writesG, 1, 'FP14g 代理未落盘重试同步');
  eq(g.pendingOf('代理设置'), undefined, 'FP14g 重试成功清标记');
  eq(g.tips, [], 'FP14g 不弹');

  // 14h 真实调用点接线：代理 cfg 带 skipWriteIfPendingLanded，元数据 cfg 不带
  const src09 = src(M09);
  ok(/skipWriteIfPendingLanded:\s*true/.test(src09), 'FP14h 代理同步启用已落盘跳过重写');
}

// ---- 15) 终审残留2：代理空表与解密失败可区分，解密失败默认未确认。
// 旧实现 getProxyMapJsonFromDisk 解密失败回 ""，JS 把 "" 当 {} 空表，
// want 为空表时误判已落盘，本节即红测试。
{
  const { env } = settingsEnv();
  ok(env.proxyMapLanded('', '{}') === false, 'FP15 空串回读≠空表落盘(解密失败默认未确认)');
  ok(env.proxyMapLanded('  ', '{}') === false, 'FP15 空白回读≠空表落盘');
  ok(env.proxyMapLanded(null, '{}') === false, 'FP15 null 回读≠空表落盘');
  ok(env.proxyMapLanded('{"ok":false,"state":"failed","error":"proxy_disk_decrypt_failed"}', '{}') === false,
    'FP15 解密失败标记≠空表落盘');
  ok(env.proxyMapLanded('{"ok":false,"state":"failed","error":"proxy_disk_read_failed"}', '{}') === false,
    'FP15 读盘失败标记≠空表落盘');
  ok(env.proxyMapLanded('{}', '{}') === true, 'FP15 真空表 {}=空表落盘');
  const kit = pkgSrc('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
  const a = kit.indexOf('public static String getProxyMapJsonFromDisk');
  const b = kit.indexOf('\n    /**', a);
  ok(a >= 0 && b > a, 'FP15 找到 getProxyMapJsonFromDisk 方法体');
  const body = a >= 0 && b > a ? kit.slice(a, b) : '';
  ok(body.includes('proxy_disk_decrypt_failed'), 'FP15 原生解密失败回可区分失败标记');
  ok(body.includes('proxy_disk_read_failed'), 'FP15 原生读盘失败回可区分失败标记');
  ok(!/return "";/.test(body), 'FP15 原生磁盘回读不再回空串冒充空表');
}

console.log(`toast-falsepositive: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
