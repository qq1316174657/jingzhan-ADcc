// Q 首审 P0 A-F 回归：拉取翻案/分类顺序/裸403环境类/死钥自愈/自检结构化/长按时序
import fs from 'node:fs';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..', '..');
const src = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) pass++; else { fail++; console.log('FAIL', l); } };

// A: fetchModels 明示钥死必须翻案旧 ok（authDead），验钥通道同口径
{
  const m03 = src('web/src/modules/03-adapters-refresh.js');
  ok(!/keyRejectSemantics\(res\) && !\(meta\[ki\] && meta\[ki\]\.state === 'ok'\)/.test(m03),
    'QA fetchModels 不再以旧ok挡明示钥死翻案');
  ok(/rejMeta = \{ state: 'rejected', at: Date\.now\(\), via: 'authDead' \}/.test(m03),
    'QA fetchModels rejected 带 via=authDead');
  ok(/noteKeyResult\(st, i, 'rejected', r\.authDead \? 'authDead' : undefined\)/.test(m03),
    'QA applyKeyChannels 明示钥死走 authDead 翻案');
}

// B/C: Rust 分类——明示钥死压过 permission_error 与混合文案；裸403=EnvRejected
{
  const rs = readRustGatewaySource();
  ok(/EnvRejected/.test(rs), 'QC 存在 EnvRejected 环境拒绝类');
  ok(/403 => if explicit_auth_reject\(body\) \{ UpstreamErrClass::AuthDead \} else \{ UpstreamErrClass::EnvRejected \}/.test(rs),
    'QC 裸403落 EnvRejected（仍转移、不当钥死）');
  ok(/\(status == 401 \|\| status == 403\) && explicit_auth_reject\(body\)/.test(rs),
    'QB 401/403 明示钥死在 exact 字段前裁定');
  const msgFn = rs.slice(rs.indexOf('fn class_from_error_message'), rs.indexOf('fn classify_upstream_error_ex'));
  ok(msgFn.indexOf('msg_contains_any(AUTH_REJECT_PHRASES)') > -1 &&
     msgFn.indexOf('msg_contains_any(AUTH_REJECT_PHRASES)') < msgFn.indexOf('return Some(UpstreamErrClass::ClientRejected)'),
    'QB 文案层 AUTH_REJECT 先于 ClientRejected');
  ok(/permission_error \+ message|分组已删除.*无权访问|无权访问.*分组已删除/.test(rs),
    'QB 混合文案/permission_error 回归用例在 Rust 测试内');
  ok(/failover_safe_class[\s\S]{0,300}EnvRejected/.test(rs), 'QC EnvRejected 可转移（通的站不被挡）');
}

// D: rejected 钥冷却到期自愈重入（行为级：抽 orderGatewayKeys 真跑）
{
  const m17 = src('web/src/modules/17-local-gateway.js');
  const fn = m17.slice(m17.indexOf('function orderGatewayKeys'), m17.indexOf('function pickBestGatewayKey'));
  const now = Date.now();
  const meta = [
    { state: 'rejected', at: now - 1000 },            // 新鲜死钥：排除
    { state: 'rejected', at: now - 2 * 3600 * 1000 }, // 过期死钥：自愈重入队尾
    { state: 'ok', grade: 'callable', at: now },
    null,
  ];
  const sb = { Date, isNoKeySentinel: (k) => !k, keyMetaOf: () => meta };
  vm.createContext(sb);
  vm.runInContext(fn + '\nthis.__f = orderGatewayKeys;', sb);
  const out = sb.__f({}, ['k-dead-fresh', 'k-dead-stale', 'k-ok', 'k-unknown']);
  ok(!out.includes('k-dead-fresh'), 'QD 新鲜 rejected 不进网关');
  ok(out.includes('k-dead-stale'), 'QD 过期 rejected 自愈重入候选');
  ok(out[0] === 'k-ok' && out[out.length - 1] === 'k-dead-stale',
    'QD 自愈钥只排队尾，不抢 ok/未知钥');
}

// E: 自检首增量结构化解析，错误信封 text 不算通
{
  const rs = readRustGatewaySource();
  ok(!/for key in \["\\"content\\":\\""/.test(rs), 'QE 不再裸子串扫 content/text');
  ok(/fn self_test_sse_visible[\s\S]{0,400}serde_json::from_str/.test(rs),
    'QE self_test_sse_visible 结构化 JSON 解析');
  ok(/error.*text.*rate limited|\\"error\\":\{\\"text\\"/.test(rs),
    'QE 错误信封 text 回归用例在 Rust 测试内');
}

// F: 长按 >1420ms 松手不得误触主操作（行为级：抽磁贴函数真跑，假定时器）
{
  const m02 = src('web/src/modules/02-views-render.js');
  const start = m02.indexOf('var _toolTilePressTimer');
  const end = m02.indexOf('/* ================= 工具 Tab');
  const code = m02.slice(start, end);
  let timers = [], seq = 0;
  const calls = [];
  const sb = {
    console, Date, navigator: { vibrate: () => calls.push('vibrate') },
    setTimeout: (fn, ms) => { const id = ++seq; timers.push({ id, fn, ms }); return id; },
    clearTimeout: (id) => { timers = timers.filter((t) => t.id !== id); },
    diagSwallow: () => {},
    openCkModeSheet: () => calls.push('main-ck'),
    openCkResultView: () => calls.push('secondary'),
    connBatch: { running: false }, keyBatch: { running: false },
    testConnectivity: () => calls.push('main-conn'),
    fetchAllModels: () => calls.push('main-models'), fetchAllKeys: () => calls.push('main-keys'),
  };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(code, sb);
  const ev = { clientX: 10, clientY: 10, target: { closest: () => null },
               preventDefault: () => {}, stopPropagation: () => {} };
  // 长按 520 触发，继续按住越过旧 900ms 清零点，再松手+click
  sb.toolTilePressStart(ev, 'openCkResultView');
  timers.filter((t) => t.ms === 520).forEach((t) => t.fn());
  timers = timers.filter((t) => t.ms !== 520);
  timers.slice().forEach((t) => t.fn()); // 旧逻辑 900ms 清零在此暴露
  sb.toolTilePressCancel();
  sb.toolTileTap(ev, 'ck');
  ok(calls.includes('secondary'), 'QF 长按进二级菜单');
  ok(!calls.includes('main-ck'), 'QF 长按超时松手不误触主操作');
  // 短按仍走主操作
  calls.length = 0; timers = [];
  sb.toolTilePressStart(ev, 'openCkResultView');
  sb.toolTilePressCancel();
  sb.toolTileTap(ev, 'ck');
  ok(calls.includes('main-ck') && !calls.includes('secondary'), 'QF 短按主操作不变');
  ok(/toolTileKey\(event/.test(m02), 'QF 键盘等价入口存在');
  ok(/tool-hero-cta[^>]*onpointerdown="event\.stopPropagation\(\)"/.test(m02),
    'QF hero CTA pointerdown 不冒泡触发长按');
}

// Q二审补充对照：普通通道被拒不翻案 / pointerleave 延时清零窗口
{
  const m03 = src('web/src/modules/03-adapters-refresh.js');
  ok(/r\.authDead \? 'authDead' : undefined/.test(m03) &&
     !/verdict: 'rejected', authDead: true, echo: 'HTTP 200/.test(m03),
    'QA2 普通通道被拒（非明示钥死）不走 authDead 翻案');
  const m02 = src('web/src/modules/02-views-render.js');
  ok(/function toolTilePressAbort\(\) \{[\s\S]{0,200}400/.test(m02),
    'QF2 pointerleave/cancel 400ms 延时清零防吞短按');
}
console.log(`q403-tools-qfix: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
