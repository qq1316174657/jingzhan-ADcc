// R52/J-37 后台页面真执行 JS 契约测试：真函数提取实跑 + 原因码文案形状。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'modules');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
function extract(file, name) {
  const text = read(file);
  const m = new RegExp('function\\s+' + name + '\\s*\\(').exec(text);
  if (!m) throw new Error('未找到 ' + name);
  let i = text.indexOf('{', m.index), depth = 0, inStr = null, esc = false;
  for (; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === inStr) inStr = null; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return text.slice(m.index, i + 1); }
  }
  throw new Error('提取不完整 ' + name);
}
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n); } };

const ctx = vm.createContext({ console, Date, Math, JSON, Number, String, Object });
vm.runInContext(extract('09-native-ops-backup.js', 'bgReasonApply'), ctx);
vm.runInContext(extract('02-views-render.js', 'bgPendingText'), ctx);
const apply = ctx.bgReasonApply, pendingText = ctx.bgPendingText;
const today = '2026-12-24';

// 真执行成功：pending 清除 + 原因码不残留误报
{
  const acct = { pageModePending: true, pageModePendingAt: 1, bgReasonCode: 'page_exec_human', bgReasonDay: today };
  apply(acct, { checkinDone: true, pageModePending: false, reasonCode: 'page_exec_done', at: 2, gen: 5 }, today);
  ok(!acct.pageModePending, 'page_exec_done 清 pending');
  ok(!acct.bgReasonCode, 'checkinDone 清旧原因码');
}
// 人机回落：pending 明示未签到
{
  const acct = {};
  apply(acct, { pageModePending: true, reasonCode: 'page_exec_human', ckSkipText: '后台页面签到遇人机验证，需打开 App 前台处理', at: 2, gen: 5 }, today);
  ok(acct.pageModePending === true && acct.bgReasonCode === 'page_exec_human', 'page_exec_human 标 pending+原因码');
  ok(pendingText(acct).includes('未签到'), 'pending 文案明示未签到');
}
// 登录失效：pending 显式 false 清除
{
  const acct = { pageModePending: true };
  apply(acct, { pageModePending: false, reasonCode: 'page_exec_relogin', expired: true, at: 2, gen: 5 }, today);
  ok(!acct.pageModePending && acct.bgReasonCode === 'page_exec_relogin', 'page_exec_relogin 清 pending 留原因');
}
// 超时未确认：pending 保留
{
  const acct = {};
  apply(acct, { pageModePending: true, reasonCode: 'page_exec_timeout', at: 2, gen: 5 }, today);
  ok(acct.pageModePending === true, 'page_exec_timeout 保留 pending');
}
// 原因码文案表齐全
{
  const src02 = read('02-views-render.js');
  for (const code of ['page_exec_done', 'page_exec_already', 'page_exec_human', 'page_exec_relogin',
    'page_exec_timeout', 'page_exec_unconfirmed', 'page_exec_mismatch', 'page_exec_failed',
    'page_exec_proxy', 'page_exec_session', 'page_exec_capped']) {
    ok(src02.includes(code + ':'), '文案表含 ' + code);
  }
  const src09 = read('09-native-ops-backup.js');
  ok(/ckPage: st\.ckPage[^}]*webUrl:/s.test(src09), 'bgMeta 下发 webUrl');
  ok(src09.includes("ckFound: (st.ckFound"), 'bgMeta 下发 ckFound 发现页');
}
console.log('\nTOTAL pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
