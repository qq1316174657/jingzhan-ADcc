import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m02 = read('../src/modules/02-views-render.js');
const m04 = read('../src/modules/04-checkin-engine.js');
const m06 = read('../src/modules/06-relogin-daily.js');
const m09 = read('../src/modules/09-native-ops-backup.js');
const mnk = read('../../native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const proto = read('../../rust-core/src/protocol.rs');
const bgRs = read('../../rust-core/src/bg_engine.rs');

let passed = 0, failed = 0;
const check = (cond, name) => { if (cond) passed++; else { failed++; console.error('FAIL:', name); } };

function extractFn(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(src);
  assert.ok(m, 'extractFn missing ' + name);
  let i = src.indexOf('{', m.index), depth = 0, inStr = null, esc = false;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(m.index, i + 1); }
  }
  throw new Error('extractFn unclosed ' + name);
}

// 1. Structural assertions across JS / Java / Rust
check(/'checkinDisabled', 'siteCkOffDay', 'siteCkOffReason', 'siteCkOffAt'/.test(m01),
  'SiteOff-1: SHARED_FIELDS propagates soft site-disabled state across multi-account runners');
check(/var _ckEnRaw = \('checkin_enabled' in d\)/.test(m01) && /markSiteCheckinDisabledBySite\(st, '\/api\/status 返回签到未开启'\)/.test(m01),
  'SiteOff-2: applyStatusData reads /api/status checkin_enabled & auto-heals on true');
check(/function acctCheckinTodo\(/.test(m01) && /if \(isSiteCheckinDisabledToday\(st\)\) return false;/.test(m01) && /siteOffSt/.test(m01),
  'SiteOff-3: acctCheckinTodo & aggregateCheckinMetrics exclude today soft-disabled stations');
check(/站方未开签/.test(m01) && /站方未开签/.test(m02) && /st\.siteCkOffDay/.test(m02),
  'SiteOff-4: overview & group header render neutral 站方未开签 pill and track siteCkOffDay in render signature');
check(/isUserManualCheckinPage\(st\)/.test(m04) && !/return \{ kind: 'fail', text: '该站签到未开启' \}/.test(m04),
  'SiteOff-5: ckNewApi/ckSub2/tryFamilyApiCheckinOnly return site_disabled & only fall back to manual user page');
check(/siteDisabledMap\[origKeyCk\]/.test(m04) && /同站已关闭签到 · 自动跳过/.test(m04) && /action: 'disable_site_ck'/.test(m04),
  'SiteOff-6: multi-account checkinAll short-circuits subsequent accounts in 0ms without failing');
check(/kind === 'site_disabled'/.test(m06) && /isSiteCheckinDisabledToday\(row\.st\)/.test(m06),
  'SiteOff-7: writeDailyCk & autoCkNeedsCatchup treat site_disabled as settled (no endless retry loop)');
check(/up\.siteDisabledToday/.test(m09) && /up\.siteEnabled/.test(m09),
  'SiteOff-8: 09 drains native bg siteDisabledToday & heals on siteEnabled/checkinDone');
check(/"site_disabled"\.equals\(outcome0\)/.test(mnk) && /"site_disabled"\.equals\(ckOutcome\)/.test(mnk) && /up\.put\("siteDisabledToday", true\)/.test(mnk),
  'SiteOff-9: MirrorNativeKit skips StationPack fallback & propagates site_disabled without manualCk++');
check(/pub fn is_explicit_site_disabled_msg/.test(proto) && /if !is_auth_fail && is_explicit_site_disabled_msg\(&msg\)/.test(proto) && /fn test_421_site_disabled_detection_and_false_positive_guards/.test(proto),
  'SiteOff-10: protocol.rs handles 403/enabled:false/message site_disabled with false-positive guards');
check(/if can_vals\.iter\(\)\.any\(\|b\| !\*b\) \{ return "blocked"; \}/.test(bgRs) && /is_explicit_site_disabled_msg\(msg0\)/.test(bgRs) && /fn sim_421_site_disabled_vs_can_check_in_false/.test(bgRs),
  'SiteOff-11: bg_engine.rs fixes can_check_in:false conflict & handles envelope_failed 400 early return');

// 2. Real executable vm behavioral tests
let clearedGuard = 0;
const ctx = {
  window: {},
  Date,
  todayStr: () => '2026-12-28',
  stationTodayStr: (st) => (st && st._mockToday) || '2026-12-28',
  isCheckinDisabled: (st) => !!(st && (st.checkinDisabled === true || st.checkin === 'none')),
  ckClearSubmitGuard: () => { clearedGuard++; },
  hasCkSteps: (st) => Array.isArray(st && st.ckSteps) && st.ckSteps.length > 0,
  normalizeCkAnchor: (a) => a || null,
  diagSwallow: () => {},
};
vm.runInNewContext([
  extractFn(m01, 'isSiteCheckinDisabledToday'),
  extractFn(m01, 'isExplicitSiteDisabledMsg'),
  extractFn(m01, 'markSiteCheckinDisabledBySite'),
  extractFn(m01, 'clearSiteCheckinDisabledBySite'),
  extractFn(m01, 'ckSiteDisabledResult'),
  extractFn(m01, 'isUserManualCheckinPage'),
  extractFn(m04, 'ckBatchRetryable'),
].join('\n'), ctx);

// L2 positive matching
for (const msg of ['签到功能未开启', '管理员已关闭签到', '该站签到未开启', '暂未开放签到', 'Check-in is disabled by administrator', 'daily check-in unavailable']) {
  check(ctx.isExplicitSiteDisabledMsg(msg) === true, 'Behav-Pos: ' + msg);
}
// L3 false-positive rejection (account-level / ban / group / already)
for (const msg of ['账号已被封禁，签到已关闭', '当前用户组不支持签到', '等级不足无法签到', 'account is disabled', 'user is disabled', 'check-in is disabled for your group', '今日已签到', '签到功能已开启，请稍后重试', '签到已开启', '签到已开放']) {
  check(ctx.isExplicitSiteDisabledMsg(msg) === false, 'Behav-Neg: ' + msg);
}
// Soft state lifecycle + midnight auto-heal + guard clear
const st = { id: 's1', _mockToday: '2026-12-28' };
check(ctx.markSiteCheckinDisabledBySite(st, '签到功能未开启') === true, 'Behav-Life-1: mark returns true');
check(clearedGuard === 1, 'Behav-Life-2: marking site disabled clears submit guard');
check(ctx.isSiteCheckinDisabledToday(st) === true, 'Behav-Life-3: active same day');
st._mockToday = '2026-12-29';
check(ctx.isSiteCheckinDisabledToday(st) === false, 'Behav-Life-4: auto-heals across midnight');
st._mockToday = '2026-12-28';
check(ctx.clearSiteCheckinDisabledBySite(st) === true && !st.siteCkOffDay, 'Behav-Life-5: explicit clear heals same day');
// User-manual vs auto-learned page check
check(ctx.isUserManualCheckinPage({ ckPage: '/checkin', ckPageDefault: true, ckBtnText: '签到', ckBtnTextSrc: 'learned' }) === false, 'Behav-Page-1: learned-only page does not override site_disabled');
check(ctx.isUserManualCheckinPage({ ckPage: '/welfare', ckPageDefault: false }) === true, 'Behav-Page-2: manual page URL allowed');
check(ctx.isUserManualCheckinPage({ ckPage: '/checkin', ckPageDefault: true, ckBtnText: '领积分', ckBtnTextSrc: 'manual' }) === true, 'Behav-Page-3: manual picked button allowed');
// Result shape & non-retryable check
const sdRes = ctx.ckSiteDisabledResult('签到未开启');
check(sdRes.kind === 'site_disabled' && sdRes.notSubmitted === true && sdRes.siteLevel === true && sdRes.reason === 'checkin_disabled_by_site', 'Behav-Res-1: exact contract shape');
check(ctx.ckBatchRetryable(sdRes, st) === false, 'Behav-Res-2: never retried by batch loop');

console.log(`site-checkin-disabled ${passed}/${passed + failed}`);
if (failed) process.exit(1);
