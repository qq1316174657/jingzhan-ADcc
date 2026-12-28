// 镜站 v4.1.16 工作区存档保存复发修复测试（脏夹具：冷启动突发 + 慢 IO +
// 大工作区 + 杀进程 pending 标记 + 并发多工作区 + 真失败分因）。
// 原生 mock 按真实语义建模：旧桥单线程 FIFO 队列、每份全量加密写盘
// writeMs、桥等 5s 超时回 unconfirmed、回读只见已落盘代次；新桥
// wsSaveArchiveAsync 入队即回（同工作区 pending 最新覆盖）+
// wsArchiveStatus 轻量状态（landed/pending/writing/lastError）。
// 虚拟时钟驱动全部定时器，断言真实行为而非文案形状。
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
const M01 = '01-core-bridge-state.js', M10 = '10-chat-core-sandbox.js';
const bridge01 = () => ['parseBridgeReceipt', 'bridgeReceiptState', 'bridgeCallReceipt', 'bridgeCallReceiptEx', 'bridgeReceiptReasonCode', 'bridgeReasonText']
  .map((n) => extract(M01, n)).join('\n');

// 虚拟时钟：setTimeout/clearTimeout/Date.now 同源，advance 按时刻推进。
function vclock() {
  let now = 1000000, seq = 0;
  const q = [];
  return {
    now: () => now,
    setTimeout(fn, delay) { const id = ++seq; q.push({ id, fn, at: now + Math.max(0, Number(delay) || 0) }); return id; },
    clearTimeout(id) { const i = q.findIndex((t) => t.id === id); if (i >= 0) q.splice(i, 1); },
    advance(ms) {
      const until = now + ms; let steps = 0;
      for (;;) {
        q.sort((x, y) => (x.at - y.at) || (x.id - y.id));
        if (!q.length || q[0].at > until || steps++ > 5000) break;
        const t = q.shift(); now = t.at; t.fn();
      }
      now = until;
    },
    pending: () => q.length,
  };
}

// 原生归档 mock。opts: writeMs 每份写盘耗时；failMode: null|'disk_full'|
// 'workspace_gone'|'locked_once'；legacyOnly 只暴露旧桥。
function archiveEnv(opts) {
  opts = opts || {};
  const clock = vclock();
  const tips = [];
  const store = Object.assign({}, opts.seedStore || {});
  const st = {
    legacyCalls: 0, asyncCalls: 0, loadCalls: 0, statusCalls: 0,
    landed: {},        // wid -> exportedAt 已落盘
    landedPayload: {}, // wid -> payload 对象
    pendingExp: {},    // wid -> pending/writing exportedAt
    lastError: {},     // wid -> error code
    queue: [],         // {wid, exp, payload, coalesce}
    writing: null,
    lockedOnceUsed: false,
    maxQueue: 0,
    locked: !!opts.startLocked,
    tipAt: [],
    enqueuedExps: [],
  };
  if (opts.seedLanded) for (const k in opts.seedLanded) st.landed[k] = opts.seedLanded[k];
  function pump() {
    if (st.writing || !st.queue.length) return;
    const job = st.queue.shift();
    st.writing = job;
    st.pendingExp[job.wid] = job.exp;
    clock.setTimeout(() => {
      st.writing = null;
      if (opts.failMode === 'disk_full') {
        st.lastError[job.wid] = 'disk_full';
        if (st.pendingExp[job.wid] === job.exp) delete st.pendingExp[job.wid];
      } else {
        st.landed[job.wid] = Math.max(st.landed[job.wid] || 0, job.exp);
        st.landedPayload[job.wid] = job.payload;
        delete st.lastError[job.wid];
        if (st.pendingExp[job.wid] === job.exp) delete st.pendingExp[job.wid];
      }
      pump();
    }, opts.writeMs || 4000);
  }
  function enqueue(wid, json, exp, coalesce) {
    const payload = JSON.parse(json);
    const e = Number(exp) || Number(payload.exportedAt) || 0;
    if (coalesce) {
      // 同工作区尚未开写的 pending 被最新覆盖（原生合并语义）
      st.queue = st.queue.filter((j) => j.wid !== wid);
    }
    st.queue.push({ wid, exp: e, payload });
    st.enqueuedExps.push(e);
    st.pendingExp[wid] = Math.max(st.pendingExp[wid] || 0, e);
    st.maxQueue = Math.max(st.maxQueue, st.queue.length + (st.writing ? 1 : 0));
    pump();
    return e;
  }
  const bridge = {
    // 旧桥：FIFO 不合并，桥等 5s——队列+写盘超 5s 回 unconfirmed
    wsSaveArchive(wid, json) {
      st.legacyCalls++;
      if (st.locked) return '{"ok":false,"state":"failed","error":"app_locked"}';
      if (opts.failMode === 'workspace_gone') return '{"ok":false,"state":"failed","error":"workspace_gone"}';
      if (opts.failMode === 'locked_once' && !st.lockedOnceUsed) {
        st.lockedOnceUsed = true;
        return '{"ok":false,"state":"failed","error":"app_locked"}';
      }
      const ahead = st.queue.length + (st.writing ? 1 : 0);
      enqueue(wid, json, 0, false);
      if (opts.failMode === 'disk_full') return '{"ok":false,"state":"failed","error":"disk_full"}';
      return (ahead + 1) * (opts.writeMs || 4000) > 5000
        ? '{"ok":false,"state":"unconfirmed","error":"archive_write_timeout"}'
        : '{"ok":true,"state":"confirmed"}';
    },
    wsLoadArchive(wid) {
      st.loadCalls++;
      if (st.locked) return '{"ok":false,"error":"app_locked","locked":true}';
      const p = st.landedPayload[wid];
      return p ? JSON.stringify(p) : '';
    },
  };
  if (!opts.legacyOnly) {
    bridge.wsSaveArchiveAsync = (wid, json, expStr) => {
      st.asyncCalls++;
      if (st.locked) return '{"ok":false,"state":"failed","error":"app_locked"}';
      if (opts.failMode === 'workspace_gone') return '{"ok":false,"state":"failed","error":"workspace_gone"}';
      if (opts.failMode === 'locked_once' && !st.lockedOnceUsed) {
        st.lockedOnceUsed = true;
        return '{"ok":false,"state":"failed","error":"app_locked"}';
      }
      const e = enqueue(wid, json, Number(expStr), true);
      return JSON.stringify({ ok: false, state: 'unconfirmed', error: 'archive_queued', exportedAt: e });
    };
    bridge.wsArchiveStatus = (wid) => {
      st.statusCalls++;
      if (st.locked) return '{"ok":false,"error":"app_locked","locked":true}';
      return JSON.stringify({
        ok: true, wsId: wid,
        landedExportedAt: st.landed[wid] || 0,
        pendingExportedAt: st.pendingExp[wid] || 0,
        writing: !!(st.writing && st.writing.wid === wid),
        lastError: st.lastError[wid] || '',
      });
    };
  }
  let sessN = opts.sessions == null ? 3 : opts.sessions;
  const code = bridge01() + '\n' + slice(M10, '/* TOAST-FP-ARCHIVE-BEGIN */', '/* TOAST-FP-ARCHIVE-END */');
  const FakeDate = function () { return new Date(clock.now()); };
  FakeDate.now = clock.now;
  const env = (() => {
    const ctx = vm.createContext({
      console, Promise, Math, JSON, Date: FakeDate,
      diagSwallow: () => {},
      MuseBridge: bridge,
      window: { MuseBridge: bridge },
      setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
      _wsArchiveTimers: {},
      localStorage: {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
        removeItem: (k) => { delete store[k]; },
      },
      getCurrentWsId: () => 'ws_workstation',
      buildWorkspaceArchivePayload: (wid) => ({
        schema: 'jingzhan-workspace-archive-v1', exportedAt: clock.now(),
        workspace: { id: wid, name: '工作站', kind: 'local' },
        memory: { enabled: true, items: [], peerClearedAt: 0 },
        sessions: Array.from({ length: sessN }, (_, i) => ({
          id: 's' + i, wsId: wid, updatedAt: clock.now(),
          messages: [{ role: 'user', content: 'x'.repeat(2000) }],
        })),
      }),
      tipMsg: (msg) => { tips.push(String(msg)); st.tipAt.push(clock.now()); },
    });
    vm.runInContext(code, ctx);
    return ctx;
  })();
  return { env, clock, tips, st, store };
}

// ---- WA1 冷启动突发 + 慢 IO + 大工作区：12 次保存（间隔 600ms，
// 每份写盘 4s）最终全落盘，零误报、入队合并、不用全量回读。
{
  const { env, clock, tips, st } = archiveEnv({ writeMs: 4000, sessions: 150 });
  let lastExp = 0;
  for (let i = 0; i < 12; i++) {
    env.scheduleSaveWorkspaceArchive('ws_workstation');
    clock.advance(600);
    lastExp = clock.now();
  }
  clock.advance(120000);
  eq(tips, [], 'WA1 冷启动突发慢IO零误报');
  ok(st.asyncCalls > 0 && st.asyncCalls <= 4, 'WA1 入队合并 asyncCalls=' + st.asyncCalls + ' (突发12次)');
  eq(st.legacyCalls, 0, 'WA1 不走旧同步桥');
  eq(st.loadCalls, 0, 'WA1 状态轮询代替全量回读 loadCalls=0');
  ok((st.landed.ws_workstation || 0) >= lastExp - 600, 'WA1 最新代次真落盘 landed=' + st.landed.ws_workstation);
}

// ---- WA2 杀进程恢复：pending 标记残留 + 磁盘未落，冷启动首次保存
// 覆盖落盘后清标记、不弹。
{
  const seed = { toastFpPending: JSON.stringify({ 'ws:ws_workstation': 999000 }) };
  const { env, clock, tips, st, store } = archiveEnv({ writeMs: 3000, seedStore: seed });
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  clock.advance(60000);
  eq(tips, [], 'WA2 杀进程后冷启动补落不弹');
  ok((st.landed.ws_workstation || 0) > 999000, 'WA2 新代次覆盖落盘');
  const mark = JSON.parse(store.toastFpPending || '{}');
  ok(!mark['ws:ws_workstation'], 'WA2 落盘后 pending 标记清除');
}

// ---- WA3 真失败 disk_full：有界重试、只弹一次且说清空间、标记保留可恢复
{
  const { env, clock, tips, st, store } = archiveEnv({ writeMs: 1000, failMode: 'disk_full' });
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  clock.advance(180000);
  eq(tips.length, 1, 'WA3 真失败只弹一次 tips=' + JSON.stringify(tips));
  ok(/空间|磁盘/.test(tips[0] || ''), 'WA3 文案明示空间不足可恢复: ' + tips[0]);
  ok(st.asyncCalls >= 2 && st.asyncCalls <= 3, 'WA3 有界重试 asyncCalls=' + st.asyncCalls);
  const mark = JSON.parse(store.toastFpPending || '{}');
  ok(Number(mark['ws:ws_workstation']) > 0, 'WA3 失败保留 pending 标记供下次补落');
}

// ---- WA4 workspace_gone（已删/代次失效）：不重试、不弹、不复活
{
  const { env, clock, tips, st } = archiveEnv({ writeMs: 1000, failMode: 'workspace_gone' });
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  clock.advance(60000);
  eq(tips, [], 'WA4 工作区已删不弹');
  eq(st.asyncCalls, 1, 'WA4 不重试 asyncCalls=' + st.asyncCalls);
}

// ---- WA5 应用锁后解锁：退避重试成功不弹
{
  const { env, clock, tips, st } = archiveEnv({ writeMs: 1000, failMode: 'locked_once' });
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  clock.advance(60000);
  eq(tips, [], 'WA5 解锁后重试落盘不弹');
  ok((st.landed.ws_workstation || 0) > 0, 'WA5 最终落盘');
}

// ---- WA6 并发两工作区慢 IO：都落盘、零误报
{
  const { env, clock, tips, st } = archiveEnv({ writeMs: 4000, sessions: 80 });
  for (let i = 0; i < 6; i++) {
    env.scheduleSaveWorkspaceArchive('ws_workstation');
    env.scheduleSaveWorkspaceArchive('ws_other');
    clock.advance(700);
  }
  clock.advance(120000);
  eq(tips, [], 'WA6 并发两工作区零误报');
  ok((st.landed.ws_workstation || 0) > 0 && (st.landed.ws_other || 0) > 0, 'WA6 两工作区都落盘');
}

// ---- WA7 旧桥回退（无 async/status）：慢落盘 9s，回读等待须够长，
// 不抢重试、不误报。
{
  const { env, clock, tips, st } = archiveEnv({ writeMs: 9000, legacyOnly: true });
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  clock.advance(120000);
  eq(tips, [], 'WA7 旧桥慢落盘不误报');
  eq(st.legacyCalls, 1, 'WA7 回读等待内不抢重试 legacyCalls=' + st.legacyCalls);
}

// ---- WA8 原因码：disk_full / workspace_gone / queued 分开
{
  const code = bridge01();
  const ctx = vm.createContext({ console, Promise, Date, Math, JSON, diagSwallow: () => {}, MuseBridge: {}, window: {} });
  vm.runInContext(code, ctx);
  eq(ctx.bridgeReceiptReasonCode({ state: 'failed', error: 'disk_full' }), 'disk_full', 'WA8 原因码 disk_full');
  eq(ctx.bridgeReceiptReasonCode({ state: 'failed', error: 'workspace_gone' }), 'workspace_gone', 'WA8 原因码 workspace_gone');
  eq(ctx.bridgeReceiptReasonCode({ state: 'unconfirmed', error: 'archive_queued' }), 'queued', 'WA8 原因码 queued');
}

// ---- WA9 原生侧结构断言：合并队列/状态桥/信封加密/原子落盘/优雅停机
{
  const wk = pkgSrc('native-patch/src/com/adcc/relaypreview/WorkspaceKit.java');
  const ma = pkgSrc('native-patch/src/com/adcc/relaypreview/MainActivity.java');
  const mnk = pkgSrc('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
  const reg = pkgSrc('native-patch/src/com/adcc/relaypreview/BridgeRegistry.java');
  ok(/enqueueWorkspaceArchive/.test(wk) && /ARCHIVE_PENDING/.test(wk), 'WA9 原生同工作区 pending 合并队列');
  ok(/workspaceArchiveStatusJson/.test(wk), 'WA9 原生轻量状态查询');
  ok(/wsSaveArchiveAsync/.test(ma) && /wsArchiveStatus/.test(ma), 'WA9 桥方法 wsSaveArchiveAsync/wsArchiveStatus');
  ok(/MainActivity\.wsSaveArchiveAsync/.test(reg) && /MainActivity\.wsArchiveStatus/.test(reg), 'WA9 新桥登记 SENSITIVE');
  ok(/enc:v3:/.test(mnk) && /encryptLargePrefValue/.test(mnk), 'WA9 大 payload 信封加密 enc:v3');
  ok(/ATOMIC_MOVE/.test(wk), 'WA9 归档原子 rename');
  ok(/flushWorkspaceArchives/.test(wk) && /flushWorkspaceArchives/.test(ma), 'WA9 停机优雅 flush 归档队列');
  ok(/disk_full/.test(wk) && /workspace_gone/.test(wk), 'WA9 原生错误分因 disk_full/workspace_gone');
  ok(/ENC_LARGE_SW_PREFIX/.test(mnk) && /ws_archives/.test(mnk), 'WA9 v3s 归档计入软件钥残余守卫');
  const saveBody = wk.slice(wk.indexOf('saveWorkspaceArchiveData'), wk.indexOf('loadWorkspaceArchiveData'));
  ok(!/writeFileBytesUtf8\(dst/.test(saveBody), 'WA9 归档保存不再直写覆盖 dst（防杀进程损坏）');
}

// ---- WA10 同毫秒连存：exportedAt 单调递增，不假确认
{
  const { env, clock, tips, st } = archiveEnv({ writeMs: 500 });
  env.scheduleSaveWorkspaceArchive('ws_workstation', true);
  env.scheduleSaveWorkspaceArchive('ws_workstation', true);
  clock.advance(30000);
  eq(tips, [], 'WA10 同毫秒连存不弹');
  eq(st.asyncCalls, 2, 'WA10 两次都入队 asyncCalls=' + st.asyncCalls);
  ok((st.landed.ws_workstation || 0) > 1000000, 'WA10 第二份代次递增落盘 landed=' + st.landed.ws_workstation);
}

// ---- WA11 P1-1 应用锁中途锁定：已入队后锁定，状态 app_locked 须区分
// 等待解锁，不烧重试、不重复入队、不误报；解锁后确认落盘。
{
  const { env, clock, tips, st } = archiveEnv({ writeMs: 3000 });
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  clock.advance(600);
  eq(st.asyncCalls, 1, 'WA11 入队一次');
  st.locked = true; // 中途锁定（原生写线程仍会落盘，JS 看不到状态）
  clock.advance(120000);
  eq(tips, [], 'WA11 中途锁定等待解锁不误报 tips=' + JSON.stringify(tips));
  eq(st.asyncCalls, 1, 'WA11 锁定期间不烧重试/不重复入队 asyncCalls=' + st.asyncCalls);
  st.locked = false;
  clock.advance(30000);
  eq(tips, [], 'WA11 解锁后不弹');
  ok((st.landed.ws_workstation || 0) > 0, 'WA11 解锁后确认落盘');
}
// ---- WA12 P1-1 保存时已锁定且久锁：等待解锁不弹失败，解锁后用满
// 重试预算落盘（锁定等待不烧 retryCount）。
{
  const { env, clock, tips, st } = archiveEnv({ writeMs: 1000, startLocked: true });
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  clock.advance(180000);
  eq(tips, [], 'WA12 久锁不误报保存失败 tips=' + JSON.stringify(tips));
  ok(st.asyncCalls <= 1, 'WA12 锁定期间只探活不反复入队 asyncCalls=' + st.asyncCalls);
  st.locked = false;
  clock.advance(60000);
  eq(tips, [], 'WA12 解锁后不弹');
  ok((st.landed.ws_workstation || 0) > 0, 'WA12 解锁后落盘');
}
// ---- WA13 P1-2 真失败报告闭环：dirty 持续触发不得无界重试永不弹；
// 有界链内必须弹一次（节流），尝试次数有界。
{
  const { env, clock, tips, st } = archiveEnv({ writeMs: 1000, failMode: 'disk_full' });
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  for (let i = 0; i < 40; i++) { clock.advance(1000); env.scheduleSaveWorkspaceArchive('ws_workstation'); }
  ok(tips.length >= 1, 'WA13 dirty 持续真失败必须报告 tips=' + JSON.stringify(tips));
  ok(st.tipAt.length && st.tipAt[0] - 1000000 <= 45000, 'WA13 首次报告有界时刻 tipAt=' + JSON.stringify(st.tipAt));
  ok(/空间|磁盘/.test(tips[0] || ''), 'WA13 报告分因空间不足: ' + tips[0]);
}
// ---- WA14 P1-2 immediate 真失败必须弹（切工作区/配额兜底最需要知道）
{
  const { env, clock, tips, st } = archiveEnv({ writeMs: 1000, failMode: 'disk_full' });
  env.scheduleSaveWorkspaceArchive('ws_workstation', true);
  clock.advance(120000);
  eq(tips.length, 1, 'WA14 immediate 真失败弹一次 tips=' + JSON.stringify(tips));
  ok(st.asyncCalls >= 2 && st.asyncCalls <= 3, 'WA14 immediate 有界重试 asyncCalls=' + st.asyncCalls);
}
// ---- WA15 P1-4 时钟回拨：landed 代次在未来（回拨前落盘），新保存
// 代次必须越过 landed 真写盘，不得被 landed>=exp 假确认清标记。
{
  const future = 1000000 + 86400000;
  const { env, clock, tips, st, store } = archiveEnv({ writeMs: 1000, seedLanded: { ws_workstation: future } });
  env.scheduleSaveWorkspaceArchive('ws_workstation', true);
  ok(st.enqueuedExps.length >= 1 && st.enqueuedExps[0] > future,
    'WA15 回拨后新代次越过 landed enqueued=' + JSON.stringify(st.enqueuedExps) + ' future=' + future);
  clock.advance(60000);
  eq(tips, [], 'WA15 回拨保存不弹');
  ok((st.landed.ws_workstation || 0) > future, 'WA15 新内容真落盘 landed=' + st.landed.ws_workstation);
  const mark = JSON.parse(store.toastFpPending || '{}');
  ok(!mark['ws:ws_workstation'], 'WA15 真落盘后才清标记');
}
// ---- WA16 P1-5 dirty 尾随标记空窗：落盘瞬间 dirty 待尾随，pending
// 标记不得先清（尾随防抖期划掉须留未落标记供冷启动补检）。
{
  const { env, clock, tips, st, store } = archiveEnv({ writeMs: 1000 });
  env.scheduleSaveWorkspaceArchive('ws_workstation', true);
  clock.advance(600);
  env.scheduleSaveWorkspaceArchive('ws_workstation'); // inflight 中 -> dirty
  clock.advance(700); // 首份落盘被轮询确认(1200ms)，尾随防抖 500ms 未到期
  const markMid = JSON.parse(store.toastFpPending || '{}');
  ok(Number(markMid['ws:ws_workstation']) > (st.landed.ws_workstation || 0),
    'WA16 尾随空窗保留未落标记 mark=' + markMid['ws:ws_workstation'] + ' landed=' + st.landed.ws_workstation);
  clock.advance(60000);
  eq(tips, [], 'WA16 尾随落盘不弹');
  const markEnd = JSON.parse(store.toastFpPending || '{}');
  ok(!markEnd['ws:ws_workstation'], 'WA16 尾随真落盘后清标记');
}
// ---- WA17 P2 轮询挂死上限：原生写线程挂死（pending 永在）不得无限
// 轮询占 inflight；上限后报告并释放，后续保存可再尝试。
{
  const { env, clock, tips, st } = archiveEnv({ writeMs: 3600000 });
  env.scheduleSaveWorkspaceArchive('ws_workstation', true);
  clock.advance(400000);
  ok(tips.some((t) => /保存失败/.test(t)), 'WA17 挂死上限后报告失败(非仅慢提示) tips=' + JSON.stringify(tips));
  const before = st.asyncCalls;
  env.scheduleSaveWorkspaceArchive('ws_workstation');
  clock.advance(600);
  ok(st.asyncCalls > before, 'WA17 释放 inflight 后普通保存可再尝试 asyncCalls=' + st.asyncCalls);
}
// ---- WA18 原生第二轮结构断言：v3s 闸门/meta 新鲜原子/flush 锁/
// 删除不重建/tmp 清理/代次不假确认
{
  const wk = pkgSrc('native-patch/src/com/adcc/relaypreview/WorkspaceKit.java');
  const mnk = pkgSrc('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
  ok(/beginArchiveSwWrite/.test(mnk) && /beginArchiveSwWrite/.test(wk) && /endArchiveSwWrite/.test(wk),
    'WA18 v3s 归档写入闸门（升硬件清理不误删在途 v3s 的钥）');
  ok(/\.json\.tmp\./.test(mnk) && /countSoftwareEncryptedValues/.test(mnk),
    'WA18 v3s tmp 在途文件计入软件钥残余');
  const enq = wk.slice(wk.indexOf('enqueueWorkspaceArchive'), wk.indexOf('archiveWriterLoop'));
  ok(!/"confirmed"/.test(enq), 'WA18 入队不再 landed>=exp 假确认（时钟回拨真写盘）');
  ok(/Math\.max\(prevLanded/.test(wk) || /Math\.max\(.*landedExportedAt/.test(wk),
    'WA18 meta landed 代次只进不退');
  ok(/\.meta\.json\.tmp\./.test(wk), 'WA18 meta 侧车原子写（tmp+rename）');
  const loop = wk.slice(wk.indexOf('archiveWriterLoop'), wk.indexOf('flushWorkspaceArchives'));
  ok(/writeArchiveMeta\(job\.ctx, job\.safe, job\.exportedAt/.test(loop),
    'WA18 Q-P0 成功路径写 meta landed 新鲜代次');
  ok(/archiveTokenStillValid/.test(loop), 'WA18 删除后写线程不重建 meta/landed');
  const flush = wk.slice(wk.indexOf('flushWorkspaceArchives'), wk.indexOf('cancelPendingWorkspaceArchive'));
  ok(/synchronized \(ARCHIVE_QUEUE_LOCK\)/.test(flush), 'WA18 flush 排空判定与队列同锁（无快照竞态）');
  ok(/sweepStaleArchiveTmp/.test(wk), 'WA18 tmp 孤儿清理');
  const del = wk.slice(wk.indexOf('deleteWorkspaceArchiveData'), wk.indexOf('exportWorkspaceArchiveToDownloads'));
  ok(/startsWith\(safe \+ "\.json\.tmp\."\)/.test(del), 'WA18 删除工作区清 tmp.* 孤儿');
}

console.log('workspace-archive-save: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
