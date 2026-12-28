// 签到全盘复查第四轮小修（R4 残余：状态查询误学三变体）：红测试探针。
// 变体1 回包状态字段名归一化（去下划线小写）递归扫描含嵌套 data.status；
// 变体2 query 键值一并词元判别（action=status / mode=eligibility 不学）；
// 变体3 POST body action=status 不学不重放。
// 学习（saveTaughtCkPage/saveRecordedCkApi）/重放（tryRecordedCkApi）/
// STEP_REC/bgMeta 同口径。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..', '..');
const src = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) pass++; else { fail++; console.log('FAIL', l); } };
const m03 = src('web/src/modules/03-adapters-refresh.js');
const m04 = src('web/src/modules/04-checkin-engine.js');
const m09 = src('web/src/modules/09-native-ops-backup.js');
const login = src('native-patch/src/com/adcc/relaypreview/LoginActivity.java');

function extractFn(text, name) {
  const m = new RegExp('function\\s+' + name + '\\s*\\(').exec(text);
  if (!m) return null;
  let i = text.indexOf('{', m.index), depth = 0, inStr = null, esc = false;
  for (; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === inStr) inStr = null; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(m.index, i + 1);
  }
  return null;
}
function loadFns(text, names, extra = {}) {
  const sb = Object.assign({ console, URL }, extra);
  vm.createContext(sb);
  for (const n of names) {
    const code = extractFn(text, n);
    if (!code) return null;
    vm.runInContext(code, sb);
  }
  const out = {};
  for (const n of names) out[n] = vm.runInContext(n, sb);
  return out;
}

// ---- 变体2+3：query 键值 / POST body 状态判别（学习/重放/bgMeta 共用口径）----
const apiAllow = loadFns(m03, ['ckApiPathTokens', 'ckApiIsStatusQuery', 'ckLearnedApiAllowed']);
ok(!!apiAllow, 'R4b ckLearnedApiAllowed 存在');
if (apiAllow) {
  const a = apiAllow.ckLearnedApiAllowed;
  const cases = [
    // 变体2 query 值
    [{ url: 'https://x.example/api/checkin?action=status', method: 'POST' }, false, 'query action=status 不学'],
    [{ url: 'https://x.example/api/checkin?mode=eligibility', method: 'POST' }, false, 'query mode=eligibility 不学'],
    [{ url: 'https://x.example/api/claim?action=status', method: 'GET' }, false, 'GET claim?action=status 不学'],
    [{ url: 'https://x.example/api/checkin?op=checkinStatus', method: 'POST' }, false, 'query op=checkinStatus 驼峰值不学'],
    [{ url: 'https://x.example/api/checkin?canClaim=1', method: 'POST' }, false, 'query canClaim 键不学'],
    [{ url: 'https://x.example/api/checkin?action=claim', method: 'POST' }, true, 'query action=claim 可学'],
    [{ url: 'https://x.example/api/checkin?mode=daily', method: 'POST' }, true, 'query mode=daily 可学'],
    [{ url: 'https://x.example/api/claim?from=app', method: 'GET' }, true, 'GET claim?from=app 可学'],
    // 变体3 POST body
    [{ url: 'https://x.example/api/checkin', method: 'POST', body: '{"action":"status"}' }, false, 'body JSON action=status 不学不重放'],
    [{ url: 'https://x.example/api/checkin', method: 'POST', body: 'action=status&x=1' }, false, 'body form action=status 不学'],
    [{ url: 'https://x.example/api/checkin', method: 'POST', body: '{"mode":"eligibility"}' }, false, 'body mode=eligibility 不学'],
    [{ url: 'https://x.example/api/checkin', method: 'POST', body: '{"data":{"action":"status"}}' }, false, 'body 嵌套 action=status 不学'],
    [{ url: 'https://x.example/api/checkin', method: 'POST', body: '{"action":"checkin_status"}' }, false, 'body action=checkin_status 不学'],
    [{ url: 'https://x.example/api/checkin', method: 'POST', body: '{"op":"canClaim"}' }, false, 'body op=canClaim 不学'],
    [{ url: 'https://x.example/api/checkin', method: 'POST', body: '{"action":"claim"}' }, true, 'body action=claim 可学'],
    [{ url: 'https://x.example/api/checkin', method: 'POST', body: '{"action":"do_checkin"}' }, true, 'body action=do_checkin 可学'],
    [{ url: 'https://x.example/api/checkin', method: 'POST', body: '{}' }, true, 'body {} 可学'],
    [{ url: 'https://x.example/api/checkin', method: 'POST', body: '' }, true, 'body 空可学'],
    [{ url: 'https://x.example/api/checkin', method: 'POST', body: '{"turnstileToken":"abc-def_ghi"}' }, true, 'body 人机 token 不误拦'],
    [{ url: 'https://x.example/api/checkin', method: 'POST', body: '{"type":"daily_checkin"}' }, true, 'body type=daily_checkin 可学'],
  ];
  for (const [api, want, label] of cases) ok(a(api) === want, 'R4b ' + label);
}

// ---- 变体1：回包状态字段归一化递归扫描拦假标 ----
const respF = loadFns(m03, ['ckRespShowsUnclaimed']);
ok(!!respF, 'R4b ckRespShowsUnclaimed 存在（回包归一化递归扫描）');
if (respF) {
  const r = respF.ckRespShowsUnclaimed;
  const cases = [
    [{ success: true, data: { canClaim: true } }, true, 'data.canClaim=true 拦假标'],
    [{ success: true, data: { checkedInToday: false } }, true, 'data.checkedInToday=false 拦'],
    [{ success: true, data: { hasCheckedIn: false } }, true, 'data.hasCheckedIn=false 拦'],
    [{ success: true, data: { status: 'unclaimed' } }, true, '嵌套 data.status=unclaimed 拦'],
    [{ success: true, data: { result: { can_claim: true } } }, true, '深嵌套 can_claim=true 拦'],
    [{ success: true, data: { checked_in_today: false } }, true, '蛇形 checked_in_today=false 仍拦'],
    [{ success: true, data: { canCheckIn: true } }, true, 'canCheckIn=true 拦'],
    [{ success: true, data: { status: 'not_checked_in' } }, true, 'data.status=not_checked_in 拦'],
    [{ success: true, data: { eligibility: true } }, true, 'eligibility=true 拦'],
    [{ success: true, data: { claimable: true } }, true, 'claimable=true 拦'],
    [{ success: true, data: { claimed: true, amount: 5 } }, false, 'claimed=true 真领取不拦'],
    [{ success: true, data: { checkedInToday: true, canClaim: false } }, false, '已签 canClaim=false 不拦'],
    [{ success: true, data: { status: 'success', amount: 5 } }, false, 'data.status=success 不拦'],
    [{ success: true, data: { status: 'claimed' } }, false, 'data.status=claimed 不拦'],
    [{ success: true, data: { history: [{ checkedIn: false, day: 'yesterday' }] } }, false, '历史数组旧 false 不误拦'],
    [{ success: true, message: '签到成功' }, false, '无状态字段成功回包不拦'],
    [null, false, 'null 不拦'],
  ];
  for (const [j, want, label] of cases) ok(r(j) === want, 'R4b 回包 ' + label);
}
ok(/ckRespShowsUnclaimed\(j\)/.test(m04), 'R4b 重放回包走 ckRespShowsUnclaimed 拦假标');
ok(!/_sd\.checked_in_today === false/.test(m04), 'R4b 重放删除蛇形顶层旧判别');

// ---- 学习/重放/bgMeta 同口径接线 ----
ok(/function saveTaughtCkPage[\s\S]{0,1200}ckLearnedApiAllowed\(res\.ckApi\)/.test(m03), 'R4b 学习落盘 ckLearnedApiAllowed');
ok(/function saveRecordedCkApi[\s\S]{0,900}ckLearnedApiAllowed/.test(m04), 'R4b ACT netReq 学习 saveRecordedCkApi 同判别');
ok(/tryRecordedCkApi[\s\S]{0,600}ckLearnedApiAllowed\(st\.ckApi\)/.test(m04), 'R4b 重放前 ckLearnedApiAllowed（body/query 变体不重放）');
ok(/ckLearnedApiAllowed\(st\.ckApi\)/.test(m09), 'R4b bgMeta 不下发状态变体接口');

// ---- STEP_REC 同口径：抽出嵌入 JS 真跑 isCkStatusQuery ----
function extractStepRecFns(text) {
  const start = text.indexOf('function ckToks');
  const end = text.indexOf('function isCkClaimPath');
  if (start < 0 || end < 0) return null;
  const end2 = text.indexOf('}"', end);
  if (end2 < 0) return null;
  const raw = text.slice(start, end2 + 1);
  // Java 字符串转义还原
  return raw.replace(/\\(.)/g, (a2, c) => ({ n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'" }[c] || c));
}
const stepCode = extractStepRecFns(login);
ok(!!stepCode, 'R4b STEP_REC 判别函数可抽出');
if (stepCode) {
  const sb = { console };
  vm.createContext(sb);
  let compiled = true;
  try { vm.runInContext(stepCode, sb); } catch (e) { compiled = false; console.log('STEP_REC compile: ' + e.message); }
  ok(compiled, 'R4b STEP_REC 判别函数语法编译');
  if (compiled) {
    const isQ = vm.runInContext('isCkStatusQuery', sb);
    const cases = [
      [['/api/checkin?action=status', '{"success":true}', ''], true, 'STEP_REC query action=status 不学'],
      [['/api/checkin?mode=eligibility', '{"success":true}', ''], true, 'STEP_REC query mode=eligibility 不学'],
      [['/api/checkin', '{"success":true,"data":{"canClaim":true}}', ''], true, 'STEP_REC 回包 canClaim 归一化不学'],
      [['/api/checkin', '{"success":true,"data":{"checkedInToday":false}}', ''], true, 'STEP_REC 回包 checkedInToday 不学'],
      [['/api/checkin', '{"success":true,"data":{"status":"unclaimed"}}', ''], true, 'STEP_REC 回包嵌套 data.status 不学'],
      [['/api/checkin', '{"success":true}', '{"action":"status"}'], true, 'STEP_REC POST body action=status 不学'],
      [['/api/checkin', '{"success":true}', 'action=status'], true, 'STEP_REC form body action=status 不学'],
      [['/api/checkin?action=claim', '{"success":true,"message":"签到成功"}', '{"action":"claim"}'], false, 'STEP_REC 真 claim 不误拦'],
      [['/api/checkin', '{"success":true,"data":{"status":"success","amount":5}}', '{}'], false, 'STEP_REC status=success 不误拦'],
    ];
    for (const [args, want, label] of cases) ok(isQ(...args) === want, 'R4b ' + label);
  }
}
ok(/isCkStatusQuery\(pqRaw,body,rb\)/.test(login), 'R4b STEP_REC 调用传请求 body rb');

console.log(`checkin-round4: ${pass} pass / ${fail} fail`);
if (fail) process.exit(1);
