// 镜站 v4.1.16「137项全修」跨层集成测试：真实函数提取实跑 + 跨层契约源码断言。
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
  let inStr = null, inLine = false, inBlock = false, escNext = false, inRe = false, inClass = false, prevSig = '';
  for (; i < text.length; i++) {
    const c = text[i], n = text[i + 1] || '';
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
    if (inStr) {
      if (escNext) { escNext = false; continue; }
      if (c === '\\') { escNext = true; continue; }
      if (c === inStr) { inStr = null; prevSig = c; }
      continue;
    }
    if (inRe) {
      if (escNext) { escNext = false; continue; }
      if (c === '\\') { escNext = true; continue; }
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) { inRe = false; prevSig = '/'; }
      continue;
    }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    if (c === '/' && (prevSig === '' || '=(:,!&|?{};+-*%<>~^'.includes(prevSig))) { inRe = true; inClass = false; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return text.slice(start, i + 1); }
    if (!/\s/.test(c)) prevSig = c;
  }
  throw new Error('函数提取不完整 ' + name);
}
function load(file, names, globals) {
  const code = names.map((n) => extract(file, n)).join('\n');
  const ctx = vm.createContext(Object.assign(
    { console, setTimeout, clearTimeout, Promise, Date, Math, JSON, URL, diagSwallow: () => {} }, globals || {}));
  vm.runInContext(code, ctx);
  const out = {};
  for (const n of names) out[n] = ctx[n];
  return out;
}
let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) pass++;
  else { fail++; console.log('FAIL', label); }
}
function eq(a, b, label) {
  ok(JSON.stringify(a) === JSON.stringify(b), label + ' got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b));
}
const M01 = '01-core-bridge-state.js', M02 = '02-views-render.js', M06 = '06-relogin-daily.js',
  M09 = '09-native-ops-backup.js', M19 = '19-community.js';

// ---- INT-3 sub2NoRefresh 24h TTL：未到期跳过，到期/无时间戳清标记重试
{
  const { sub2NoRefreshSkip } = load(M06, ['sub2NoRefreshSkip']);
  const now = 1_800_000_000_000;
  ok(sub2NoRefreshSkip({ sub2NoRefresh: true, sub2NoRefreshAt: now - 3600e3 }, now) === true, 'INT3 TTL内跳过');
  const expired = { sub2NoRefresh: true, sub2NoRefreshAt: now - 25 * 3600e3 };
  ok(sub2NoRefreshSkip(expired, now) === false && !expired.sub2NoRefresh && !expired.sub2NoRefreshAt, 'INT3 TTL到期清标记重试');
  const legacy = { sub2NoRefresh: true };
  ok(sub2NoRefreshSkip(legacy, now) === false && !legacy.sub2NoRefresh, 'INT3 无时间戳旧标记视为过期');
  ok(sub2NoRefreshSkip({}, now) === false, 'INT3 无标记不跳过');
  const s06 = src(M06);
  ok((s06.match(/sub2NoRefreshAt = Date\.now\(\)/g) || []).length >= 2, 'INT3 两处标记同时写时间戳');
  ok(/sub2NoRefreshSkip\(st\)/.test(s06), 'INT3 skip判定走TTL函数');
}

// ---- INT-3/5 meta 与 bgReasonApply 消费新字段
{
  const s09 = src(M09);
  ok(/sub2NoRefreshAt: Number\(st\.sub2NoRefreshAt\) \|\| 0/.test(s09), 'INT3 stMeta带sub2NoRefreshAt');
  ok(/credGen: Number\(a\.credGen\) \|\| 0/.test(s09), 'INT3 账号meta带credGen');
  ok(/quarantineAction: a\.quarantineAction \|\| ''/.test(s09), 'INT3 账号meta带quarantineAction');
  const { bgReasonApply } = load(M09, ['bgReasonApply']);
  const acct = {};
  bgReasonApply(acct, {
    reasonCode: 'page_mode_foreground_required', pageModePending: true,
    checkinConfirmPending: true, serverDateUntrusted: 'Wed, 24 Dec 2026 00:00:00 GMT',
    identityQuarantine: { present: true, atMs: 123, reason: 'identity_mismatch', hasRefreshToken: true },
    credGen: 7, at: 1000,
  }, '2026-12-24');
  ok(acct.pageModePending === true && acct.checkinConfirmPending === true, 'INT5 pending字段落账号');
  ok(acct.serverDateUntrusted && acct.credGen === 7, 'INT5 serverDateUntrusted/credGen落账号');
  ok(acct.identityQuarantineSummary && acct.identityQuarantineSummary.atMs === 123, 'INT5 隔离摘要落账号');
  bgReasonApply(acct, { checkinDone: true, identityQuarantine: null, at: 2000 }, '2026-12-24');
  ok(!acct.pageModePending && !acct.checkinConfirmPending && !acct.identityQuarantineSummary, 'INT5 done/清除后pending与摘要清掉');
}

// ---- INT-5 展示文案：pending 明示、隔离摘要不含密钥
{
  const { bgPendingText, quarantineSummaryText } = load(M02, ['bgPendingText', 'quarantineSummaryText']);
  ok(/后台页面签到未完成/.test(bgPendingText({ pageModePending: true })) && /未签到/.test(bgPendingText({ pageModePending: true })), 'INT5 pageModePending明示');
  ok(/待确认/.test(bgPendingText({ checkinConfirmPending: true })), 'INT5 checkinConfirmPending明示');
  ok(/不可信/.test(bgPendingText({ serverDateUntrusted: 'x' })), 'INT5 serverDateUntrusted明示');
  const txt = quarantineSummaryText({ present: true, atMs: 1766500000000, reason: 'identity_mismatch', hasAccessToken: true, hasRefreshToken: true, accessToken: 'SECRET-VALUE', refreshToken: 'SECRET2' });
  ok(/身份不符/.test(txt) && !txt.includes('SECRET'), 'INT5 隔离摘要展示原因且不展示密钥明文');
  const s02 = src(M02);
  ok(/quarantineAction\('adopt'\)|setQuarantineAction\([^)]*'adopt'\)/.test(s02) || /'adopt'/.test(s02), 'INT5 采用隔离凭据入口');
  ok(/'discard'/.test(s02), 'INT5 丢弃隔离凭据入口');
}

// ---- INT-4 前台刷新锁键与 Java 后台同键 (apiOrigin|acctKey)
{
  const { nativeRefreshLockKey } = load(M01, ['nativeRefreshLockKey'], {
    originOf: (u) => { try { return new URL(u).origin; } catch (e) { return ''; } },
    siteOrigin: (st) => { try { return new URL(st.siteUrl).origin; } catch (e) { return ''; } },
    acctKeyOf: (st) => st._acctKey || st.id,
  });
  eq(nativeRefreshLockKey({ id: 's1', siteUrl: 'https://a.example/x', apiHost: 'https://api.example' }),
    'https://api.example|s1', 'INT4 锁键=apiOrigin|acctKey');
  eq(nativeRefreshLockKey({ id: 's1', _acctKey: 's1__ac2', siteUrl: 'https://a.example' }),
    'https://a.example|s1__ac2', 'INT4 无apiHost回落siteOrigin');
  const s02 = src(M02);
  ok(/withNativeRefreshLock\(st/.test(s02), 'INT4 NewAPI前台刷新进原生刷新锁');
  const s06 = src(M06);
  ok(/withNativeRefreshLock\(st/.test(s06), 'INT4 Sub2前台刷新进同一把锁');
  ok(/withNativeCheckinLock/.test(src('04-checkin-engine.js')), 'INT4 前台签到进原生签到锁(既有)');
}

// ---- INT-7 W49/W50
{
  const s19 = src(M19);
  const mineFn = extract(M19, 'communityRefreshMineStatus');
  ok(/communityRequireDeviceId\(\)/.test(mineFn), 'INT7 mine入口deviceId守卫');
  const delFn = extract(M19, 'communityMineDelete');
  ok(/communityRequireDeviceId\(\)/.test(delFn), 'INT7 删除投稿deviceId守卫');
  const { communityAddName } = load(M19, ['communityAddName'], {
    communityKindLabel: () => '公益', communityKindOf: () => 'charity',
  });
  const named = communityAddName({ name: '投稿名X', officialName: '官方名Y' });
  ok(named.name === '官方名Y' && /投稿名X/.test(named.remark), 'INT7 一键添加用officialName建站投稿名留备注');
  const plain = communityAddName({ name: '只有投稿名', officialName: '' });
  ok(plain.name === '只有投稿名', 'INT7 无officialName回落投稿名');
}

// ---- INT-8 sensitive 冷启动锁提示决策
{
  const { lockPromptDecision } = load(M09, ['lockPromptDecision']);
  ok(lockPromptDecision('sensitive', 0, false, 1000) === 'prompt', 'INT8 sensitive冷启动弹认证');
  ok(lockPromptDecision('sensitive', 0, true, 1000) === 'none', 'INT8 sensitive本进程已提示过不重复弹');
  ok(lockPromptDecision('sensitive', 5000, false, 1000) === 'none', 'INT8 已解锁窗口内不弹');
  ok(lockPromptDecision('launch', 0, true, 1000) === 'prompt', 'INT8 launch回前台仍弹');
  ok(lockPromptDecision('off', 0, false, 1000) === 'none', 'INT8 off不弹');
}

// ---- INT-9 W11 token 键表：JS 置空表 = preserve 保留表 = Java _KEEP 三处
{
  const s01 = src(M01);
  const m = s01.match(/var _WEB_TOKEN_KEYS = \[([\s\S]*?)\];/);
  ok(!!m, 'INT9 JS单一token键表存在');
  const jsKeys = m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : [];
  const java = pkgSrc('native-patch/src/com/adcc/relaypreview/MainActivity.java') + '\n' + pkgSrc('native-patch/src/com/adcc/relaypreview/OffscreenWebExecutor.java');
  const keeps = [...java.matchAll(/_KEEP=\{([^}]*)\}/g)].map((x) =>
    [...x[1].matchAll(/'([^']+)':1/g)].map((y) => y[1]));
  ok(keeps.length >= 3, 'INT9 Java _KEEP三处 got=' + keeps.length);
  for (const [i, k] of keeps.entries()) {
    eq([...k].sort(), [...jsKeys].sort(), 'INT9 Java _KEEP#' + i + '与JS键表逐键一致');
  }
  const { clearWebStoragePayload } = load(M01, ['clearWebStoragePayload'], {
    window: {}, hasNativeLsOnlyClear: () => false,
    _WEB_TOKEN_KEYS: jsKeys,
  });
  const shared = clearWebStoragePayload({ shared: true });
  const emptied = shared.filter((kv) => kv[1] === '').map((kv) => kv[0]);
  eq([...emptied].sort(), [...jsKeys].sort(), 'INT9 shared非preserve置空表=键表');
  const sharedPres = clearWebStoragePayload({ shared: true, preserveRefresh: true });
  ok(sharedPres.every((kv) => kv[1] !== ''), 'INT9 shared preserve不置空token键');
  ok(/__clearSessionStorage/.test(java) && /__preserveSessionStorageTokens/.test(java),
    'INT9 Java消费SS信号不写进站点LS');
}

// ---- INT-1/2/6 Java 跨层契约源码断言
{
  const kit = pkgSrc('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
  for (const f of ['sub2NoRefreshAt', 'credGen', 'identityQuarantine', 'quarantineAction', 'manual', 'webRefreshQuarantined']) {
    ok(new RegExp('req\\.put\\("' + f + '"').test(kit), 'INT1 Java req带' + f);
  }
  ok(/filterCredRemovalsCas/.test(kit), 'INT2 credRemovals CAS过滤存在');
  ok((kit.match(/filterCredRemovalsCas\(/g) || []).length >= 3, 'INT2 waCb+patch-back两处都走CAS过滤');
  ok(/credRemovalsExpectGen/.test(kit) && /credRemovalGuards/.test(kit), 'INT2 消费expectGen与guards');
  ok(!/rs\.optString\("date"/.test(kit), 'INT6 后台结果不再用date定日');
  ok(/pageModePending/.test(kit) && /checkinConfirmPending/.test(kit) && /serverDateUntrusted/.test(kit),
    'INT5 Java bg回写透传pending/隔离相关字段');
  const dbh = pkgSrc('native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java');
  ok(/sub2NoRefreshAt/.test(dbh) && /quarantineAction/.test(dbh), 'INT1 DB meta回落带新字段');
}

console.log(`fix137-int: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
