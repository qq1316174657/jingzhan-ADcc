import fs from 'node:fs';
import assert from 'node:assert';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m03 = read('../src/modules/03-adapters-refresh.js');
const m04 = read('../src/modules/04-checkin-engine.js');
const m06 = read('../src/modules/06-relogin-daily.js');
const m07 = read('../src/modules/07-station-modals-accounts.js');
const m09 = read('../src/modules/09-native-ops-backup.js');
const jMain = read('../../native-patch/src/com/adcc/relaypreview/MainActivity.java');
const jKit = read('../../native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const jBg = read('../../native-patch/src/com/adcc/relaypreview/BgReloginExecutor.java');
const jDb = read('../../native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java');
const jLogin = read('../../native-patch/src/com/adcc/relaypreview/LoginActivity.java');
const popAnim = read('../../native-patch/res/anim/ios_pop_enter.xml');
const nightStyles = read('../../native-patch/res/values-night/styles.xml');

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('PASS', name); }
  catch (e) { fail++; console.log('FAIL', name, e && e.message ? e.message : e); }
};
function extract(src, name) {
  const sig = src.indexOf('async function ' + name + '(');
  const idx = sig >= 0 ? sig : src.indexOf('function ' + name + '(');
  assert(idx >= 0, name + ' missing');
  let d = 0;
  const start = src.indexOf('{', idx);
  for (let k = start; k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}') { d--; if (d === 0) return src.slice(idx, k + 1); }
  }
  throw new Error('unterminated ' + name);
}

// 1 填表失败冷却 30 分钟非锁整天；串号/密码错仍当日硬锁
t('cooldown password 30min, cross/bad midnight', () => {
  const code = extract(m06, 'reloginCooldownRemainingMs');
  const fn = new Function('stubs', `
    const { todayStr, isGithubReloginBlock, reloginNetSig, getCred, acctKeyOf, parseJsonSafe, diagSwallow } = stubs;
    const RELOGIN_COOLDOWN_MS = 8*60*1000, RELOGIN_GITHUB_COOLDOWN_MS = 2*60*60*1000, RELOGIN_GITHUB_FIRST_COOLDOWN_MS = 30*60*1000;
    ${code}
    return reloginCooldownRemainingMs;
  `)({
    todayStr: () => new Date().toISOString().slice(0, 10),
    isGithubReloginBlock: r => r.startsWith('github') || r.startsWith('linuxdo'),
    reloginNetSig: () => 'sig', getCred: () => ({}), acctKeyOf: () => 'k',
    parseJsonSafe: () => null, diagSwallow: () => {},
  });
  const now = Date.now();
  const pw = fn({ reloginBlock: 'password', reloginBlockAt: now - 29 * 60 * 1000, reloginBlockDay: new Date().toISOString().slice(0, 10) });
  assert(pw > 0 && pw <= 61 * 1000, 'password 29min ago should cool ~1min, got ' + pw);
  const pw2 = fn({ reloginBlock: 'password', reloginBlockAt: now - 31 * 60 * 1000, reloginBlockDay: new Date().toISOString().slice(0, 10) });
  assert.strictEqual(pw2, 0, 'password 31min ago free');
  const cross = fn({ reloginBlock: 'cross-account', reloginBlockAt: now - 31 * 60 * 1000, reloginBlockDay: new Date().toISOString().slice(0, 10) });
  assert(cross > 30 * 60 * 1000, 'cross still day-locked');
});

// 2 reloginMode 账号级 + 存量迁移
t('reloginMode account-level + migration', () => {
  assert(m01.includes("'pwUser', 'reloginMode', 'reloginBlock'"), 'ACCT_FIELDS has reloginMode');
  assert(!m01.includes("'remark', 'reloginMode'"), 'SHARED_FIELDS no reloginMode');
  assert(m01.includes('reloginMode 账号级迁移'), 'migration present');
});

// 3 入口先自动登
t('entries auto-login first', () => {
  assert(m06.includes('async function tryAutoReloginFirst'), 'helper');
  assert(m03.includes('tryAutoReloginFirst(st, activeAcctOf(st))'), 'doLoginThenCheckin');
  assert(m04.includes('tryAutoReloginFirst(st, actA)'), 'doCheckin');
  assert(m06.includes('password-fallback'), 'mode fallback');
  assert(m06.includes("'oauth_restore_failed':"), 'reason text');
  assert(m06.includes('(lockRes && lockRes.reason)'), 'reason passthrough');
});

// 4 保存弹窗：绑账号/空密码切模式/保存后真登
t('savePwEdit account-bound + empty-pw mode switch + verify', () => {
  assert(m07.includes('pwEditingAcctId'), 'acct capture');
  assert(m07.includes('空框保存 = 只切到账号密码模式'), 'empty pw switch');
  assert(m07.includes('vaultKeyOf(st, acct)'), 'vault per acct');
  assert(m07.includes('正在自动登录验证'), 'save then auto login');
  assert(m07.includes('尚未保存会话'), 'oauth no-snapshot honest');
});

// 5 bgMeta 账号模式下发 + 有材料不跳过
t('bgMeta account mode + eligibility', () => {
  assert(m09.includes("reloginMode: (a.reloginMode"), 'acct mode in meta');
  assert(m09.includes('hasPw: !!a.hasPw'), 'acct hasPw in meta');
  assert(m09.includes('webLogin: !!st.webLogin'), 'webLogin in meta');
});

// 6 原生后台触发扩大 + 会话恢复证据拆分
t('native bg session recovery trigger', () => {
  assert(jKit.includes('三模式全自动触发'), 'trigger');
  assert(jKit.includes('req.put("sessionRecovery", true)'), 'flag');
  assert(jKit.includes('session_recovered'), 'evidence split');
  assert(jKit.includes('relogin_session_attempt|'), 'separate attempts');
  assert(jKit.includes('hasAutoMatBg'), 'no-auth gate');
  assert(jDb.includes('ma.put("reloginMode"'), 'db meta acct mode');
  assert(jDb.includes('meta.put("webLogin"'), 'db meta webLogin');
});

// 7 填表 JS：先填后等 challenge、uid 核验优先、challenge 上限
t('login pw js fill-first + uid + challenge cap', () => {
  assert(jMain.includes('eCf'), 'fill before challenge wait');
  assert((jMain.match(/var uid=\(vUser/g) || []).length >= 2, 'uid verified first both js');
  assert(jMain.includes("new InputEvent('input'"), 'InputEvent');
  assert(jBg.includes('challengeCount.incrementAndGet() >= 60'), 'challenge cap');
});

// 8 已签显示：刷新后主动回读核实清守卫（只读不重提）
t('sync already checkin after refresh', () => {
  assert(m04.includes('async function syncAlreadyCheckinAfterRefresh'), 'helper');
  assert(m04.includes('syncAlreadyCheckinAfterRefresh(targets)'), 'refreshAll hook');
  assert(m04.includes('ckGuardGate(runner, {})'), 'read-only guard gate');
});

// 9 黑屏观感：底色对齐 Web 深色底 + onDestroy 异步落盘 + pop 不压暗
t('black screen perception', () => {
  assert(jMain.includes('BG_DARK = Color.parseColor("#080A0F")'), 'bg dark aligned');
  assert(jLogin.includes('0xFF080A0F'), 'login bar aligned');
  assert(jLogin.includes('saveOAuthOnlyAsync();\n        if (activeInstance == this)'), 'onDestroy async');
  assert(popAnim.includes('android:fromAlpha="1.0"'), 'pop no dim');
  assert(nightStyles.includes('#080A0F'), 'night window bg');
});

// 10 freegg 登录算签到：真退出重登（前台两路 + 后台 blank）
t('freegg true relogin not soft', () => {
  assert(!m04.includes('soft: hadSessV') && !m04.includes('soft: hadSessA'), 'no soft relogin ck');
  assert((m04.match(/prepareCleanRelogin\(st, \{ soft: false \}\)/g) || []).length >= 2, 'hard relogin both');
  const jBg2 = read('../../native-patch/src/com/adcc/relaypreview/BgReloginExecutor.java');
  assert(jBg2.includes('prepareBlankOriginForAcct(ctx, org, acctKey)'), 'bg blank station session');
});

// 11 登录算签到全覆盖：真重登成功即 done（前台+后台）
t('relogin counts as checkin success', () => {
  assert((m04.match(/重新登录成功 · 今日签到已完成/g) || []).length >= 3, 'web relogin done');
  assert(!m04.includes("ckReloginEvidenceText(evA, '已重登')"), 'no unconfirmed after relogin');
  assert(jKit.includes('登录算签到全覆盖'), 'native relogin evidence');
  assert(jKit.includes('"relogin"'), 'evidenceKind relogin');
});

// 12 审计 P0：已签字段组/弹窗回落/首帧后投递
t('audit p0 claimed variants + popup fallback + first frame', () => {
  assert(m04.includes("'claimed_today', 'checkedInToday'"), 'claimed variants');
  assert(m03.includes('strongUnchecked: d.checked_in === false'), 'generic strongUnchecked');
  assert(m04.includes('acctCheckinToday(r.st, r.acct)'), 'popup fallback');
  assert(jMain.includes('postVisualStateCallback'), 'first frame deliver');
  assert(jLogin.includes('isFinishing()'), 'onPause skip duplicate snapshot');
});

console.log(`login-autofill-20261226: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
