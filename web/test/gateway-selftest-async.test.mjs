#!/usr/bin/env node
// 网关自检卡死回归：runGwSelfTest 绝不能经同步桥堵 JS 线程。
// 真机症状「点测试连通整个软件卡住不动」真因：同步 gatewayInvoke ->
// Rust block_on 串行自检（鉴权+模型列表+最多6模型各18s读超时，最长约144s）
// 全程占死 JS 线程，WebView 界面无渲染无响应。
// 本测试以真形状模拟：同步桥 mock 忙等（等价原生同步等待），异步桥 mock
// 延迟回调；断言自检期间事件循环活着、进度可见、可取消、有总超时。
import { readFileSync } from 'node:fs';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const gwJs = read('web/src/modules/17-local-gateway.js');
const gwRs = readRustGatewaySource();
const jniRs = read('rust-core/src/jni_bridge.rs');
const ma = read('native-patch/src/com/adcc/relaypreview/MainActivity.java') + '\n' + read('native-patch/src/com/adcc/relaypreview/GatewayDelegate.java');

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 静态：同步自检调用必须消失，异步/取消/进度/超时齐全 ----
ok(!gwJs.includes("callNativeGateway('gateway_self_test'"),
  'JS 不再同步调用 gateway_self_test');
ok(gwJs.includes('gatewayInvokeAsync') && gwJs.includes('callNativeGatewayAsync'),
  'JS 自检走 gatewayInvokeAsync 异步桥');
ok(gwJs.includes('gateway_self_test_cancel'), 'JS 取消下发 gateway_self_test_cancel');
ok(gwJs.includes('gateway_self_test_progress'), 'JS 轮询 gateway_self_test_progress 进度');
ok(/GW_SELF_TEST_TIMEOUT_MS\s*=\s*9[0-9]000|GW_SELF_TEST_TIMEOUT_MS\s*=\s*8[0-9]000/.test(gwJs),
  'JS 自检总超时约90s（<125s桥超时）');
ok(ma.includes('"gateway_self_test_cancel"') && ma.includes('"gateway_self_test_progress"'),
  'Java gatewayInvoke 白名单含 cancel/progress');
ok(jniRs.includes('"gateway_self_test_cancel"') && jniRs.includes('"gateway_self_test_progress"'),
  'JNI dispatch 含 cancel/progress');
ok(gwRs.includes('SELF_TEST_CANCEL') && gwRs.includes('gateway_self_test_cancel_json')
  && gwRs.includes('gateway_self_test_progress_json'),
  'Rust 取消标志+cancel/progress 入口');
ok(/SELF_TEST_TOTAL/.test(gwRs), 'Rust 自检总截止 SELF_TEST_TOTAL');

// ---- 行为：提取自检区段真跑 ----
function extractSelfTest(src) {
  const b = src.indexOf('/* GW_SELF_TEST_BEGIN */');
  const e = src.indexOf('/* GW_SELF_TEST_END */');
  if (b >= 0 && e > b) return src.slice(b, e);
  const f = src.indexOf('async function runGwSelfTest()');
  const g = src.indexOf('\nfunction renderGatewayModelsPreview()', f);
  return src.slice(f, g);
}
const code = extractSelfTest(gwJs);
ok(code.includes('runGwSelfTest'), '提取到 runGwSelfTest 区段');

function makeCtx(opts) {
  const echo = { style: {}, className: '', textContent: '' };
  const btn = { textContent: '发起连通测试', disabled: false };
  const calls = { sync: [], async: [] };
  const ctx = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, Promise, Date, JSON, Math,
    document: { getElementById: (id) => (id === 'gwSelfTestEcho' ? echo : id === 'gwSelfTestBtn' ? btn : null) },
    gwRuntime: { running: true },
    gwCfg: { enabled: true },
    hasNativeGateway: () => true,
    saveGwCfg: () => {},
    startOrRestartGateway: () => true,
    syncGatewayRoutesNow: async () => ({ ok: true }),
    refreshGwRuntimeStatus: () => {},
    doHaptic: () => {},
    tipMsg: () => {},
    parseJsonSafe: (s) => { try { return JSON.parse(s); } catch { return null; } },
    // 同步桥 mock：忙等 = 原生同步等待占死 JS 线程的真形状
    callNativeGateway: (cmd) => {
      calls.sync.push(cmd);
      const t0 = Date.now(); while (Date.now() - t0 < 600) { /* busy */ }
      return { ok: true, chatOk: true, authGuardOk: true, chatMs: 600, exposedCount: 3 };
    },
    callWsNative: (fn, args) => {
      calls.async.push(args[0]);
      if (args[0] === 'gateway_self_test_progress') {
        return Promise.resolve({ ok: true, running: true, phase: 'chat', tried: 2, total: 6, model: 'auto/gpt-x' });
      }
      if (args[0] === 'gateway_self_test_cancel') return Promise.resolve({ ok: true, cancelled: true });
      if (opts.neverResolve) return new Promise(() => {});
      return new Promise((res) => setTimeout(() => res(
        opts.result || { ok: true, chatOk: true, authGuardOk: true, chatMs: 600, chatModel: 'auto/gpt-x', exposedCount: 3 }
      ), opts.delayMs ?? 600));
    },
  };
  ctx.window = ctx;
  ctx.MuseBridge = { gatewayInvoke: () => '{}', gatewayInvokeAsync: () => {} };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return { ctx, echo, btn, calls };
}

// 场景1：自检期间事件循环活着 + 进度可见 + 正常完成
{
  const { ctx, echo, btn, calls } = makeCtx({});
  let tickAt = -1;
  const tStart = Date.now();
  const p = ctx.runGwSelfTest();
  setTimeout(() => { tickAt = Date.now() - tStart; }, 50);
  await sleep(350);
  ok(tickAt >= 0 && tickAt < 300,
    '自检进行中 50ms 定时器准时触发（JS 线程未被堵死）tickAt=' + tickAt + 'ms');
  ok(/正在|已等待|第\s*2|auto\/gpt-x/.test(echo.textContent),
    '自检进行中进度文案可见: ' + echo.textContent);
  ok(btn.textContent.includes('取消'), '自检进行中按钮变为取消: ' + btn.textContent);
  await p;
  ok(echo.textContent.includes('自检通过'), '自检完成文案: ' + echo.textContent);
  ok(btn.textContent.includes('发起'), '完成后按钮恢复: ' + btn.textContent);
  ok(!calls.sync.includes('gateway_self_test'), '全程未走同步桥自检');
  ok(calls.async.includes('gateway_self_test'), '自检经异步桥下发');
}

// 场景2：可取消，迟到结果不覆盖取消文案
{
  const { ctx, echo, btn, calls } = makeCtx({ delayMs: 800 });
  const p = ctx.runGwSelfTest();
  await sleep(150);
  await ctx.runGwSelfTest(); // 运行中再点 = 取消
  ok(echo.textContent.includes('已取消'), '取消文案: ' + echo.textContent);
  ok(calls.async.includes('gateway_self_test_cancel') || calls.sync.includes('gateway_self_test_cancel'),
    '取消已下发原生');
  ok(btn.textContent.includes('发起'), '取消后按钮恢复');
  await p; await sleep(900);
  ok(echo.textContent.includes('已取消'), '迟到结果未覆盖取消文案: ' + echo.textContent);
}

// 场景3：总超时兜底（原生永不回包也不能无限转）
{
  const { ctx, echo, btn } = makeCtx({ neverResolve: true });
  if ('GW_SELF_TEST_TIMEOUT_MS' in ctx) ctx.GW_SELF_TEST_TIMEOUT_MS = 300;
  const t0 = Date.now();
  await ctx.runGwSelfTest();
  ok(Date.now() - t0 < 3000, '超时在有限时间内返回 ' + (Date.now() - t0) + 'ms');
  ok(/超时/.test(echo.textContent), '超时文案: ' + echo.textContent);
  ok(btn.textContent.includes('发起'), '超时后按钮恢复');
}

// 场景4：重复点击≥5 不死锁（开始/取消交替，最后一次跑完）
{
  const { ctx, echo, btn, calls } = makeCtx({ delayMs: 400 });
  const pending = [];
  for (let i = 0; i < 6; i++) {
    pending.push(ctx.runGwSelfTest());
    await sleep(90);
  }
  // 6 次点击 = 3 次开始 + 3 次取消；再点一次完整跑完
  await ctx.runGwSelfTest();
  ok(echo.textContent.includes('自检通过'), '重复点击后仍能完整跑完: ' + echo.textContent);
  ok(btn.textContent.includes('发起'), '重复点击后按钮恢复');
  ok(calls.async.filter((c) => c === 'gateway_self_test_cancel').length >= 3,
    '每次取消都下发原生 cancel x' + calls.async.filter((c) => c === 'gateway_self_test_cancel').length);
  await Promise.all(pending);
}

// 场景5：不可达网络（原生回错误/路由同步失败）不卡死、如实报错
{
  const { ctx, echo, btn } = makeCtx({
    delayMs: 100,
    result: { ok: false, chatOk: false, authGuardOk: true, exposedCount: 5, chatError: '已实测 6 个模型均未通 · 连接超时' },
  });
  const t0 = Date.now();
  await ctx.runGwSelfTest();
  ok(Date.now() - t0 < 2000, '不可达时有限时间返回');
  ok(echo.textContent.includes('自检失败') && echo.textContent.includes('均未通'),
    '不可达如实报错不假成功: ' + echo.textContent);
  ok(btn.textContent.includes('发起'), '不可达后按钮恢复');
}
{
  const { ctx, echo } = makeCtx({});
  ctx.syncGatewayRoutesNow = async () => ({ ok: false, error: 'sync_failed' });
  await ctx.runGwSelfTest();
  ok(echo.textContent.includes('路由同步失败'), '同步路由失败如实报未自检: ' + echo.textContent);
}

console.log(`gateway-selftest-async: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
