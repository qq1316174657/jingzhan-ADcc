import fs from 'node:fs';
import assert from 'node:assert';
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m02 = read('../src/modules/02-views-render.js');
const m03 = read('../src/modules/03-adapters-refresh.js');
const m04 = read('../src/modules/04-checkin-engine.js');
const m05 = read('../src/modules/05-connectivity-probe.js');
const m07 = read('../src/modules/07-station-modals-accounts.js');
const m09 = read('../src/modules/09-native-ops-backup.js');
const m17 = read('../src/modules/17-local-gateway.js');
const pkg = JSON.parse(read('../package.json'));
const prebuild = read('../../scripts/prebuild-verify.sh');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('PASS', m); };
function extract(src, name) {
  let i = src.indexOf('function ' + name + '('); assert(i >= 0, name + ' missing');
  if (src.slice(Math.max(0, i - 6), i) === 'async ') i -= 6;
  let d = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; if (src[k] === '}' && --d === 0) return src.slice(i, k + 1); }
  throw new Error('unterminated ' + name);
}

/* F1 安全验证型遇人机验证不得绿灯计可触发 */
ok(/mode: 'visible', bgSupport: true, unverifiedLive: true/.test(m04), 'F1 visible challenge diag unverifiedLive');
/* F2 veloera/sub2/generic 明确不可签不得绿灯 */
ok(m04.includes("当前不可签（未确认已签）· 接口直连', at: Date.now() }") === false || /unverifiedLive: true, text: '当前不可签/.test(m04), 'F2 veloera canCheckIn=false unverified');
ok(/sres\.canCheckIn === false/.test(m04), 'F2 sub2 canCheckIn=false 分流');
ok(m03.includes('canClaimKnown'), 'F2 generic can_claim 显式 false 保留');
ok(/gs0\.canClaimKnown && !gs0\.canClaim && !gs0\.claimed/.test(m04), 'F2 generic can_claim=false 不绿灯');
/* F3 显式单测 ckApi/visit 真跑，批量/保存不真跑 */
ok(m04.includes('liveExplicit'), 'F3 liveExplicit 显式真跑标记');
ok(/liveExplicit && !overrideCfg && st\.ckApi[\s\S]{0,1600}tryRecordedCkApi/.test(m04), 'F3 ckApi 显式检测真发直调接口');
ok(/wantVisitCk[\s\S]{0,2600}verifyBalanceCredited/.test(m04), 'F3 visit 显式检测真访后核进账/流水');
ok(m04.includes('已真发直调签到接口'), 'F3 ckApi 真跑文案明示');
/* F4 单模型 skipped 回写 */
ok(!m07.includes('skipped: false,\n      ms: ms,'), 'F4 testSingleModel 不强制 skipped=false');
ok(/skipped: !!\(r && r\.skipped\)/.test(m07), 'F4 skipped 真回写');
/* F5 最终包B：不许跳过——无提前收尾 wrapped，未测行不存在 */
ok(!m05.includes('wrappedReason'), 'F5 无提前收尾跳过');
ok(!m05.includes('MAX_VERIFY_PER_ACCT'), 'F5 无逐模型上限');
/* F6 网关预览/鉴权文案 */
ok(!m17.includes("gw-test-echo ok'; echo.textContent = '预览模式模拟通过"), 'F6 预览自检不绿');
ok(m17.includes('预览模式未实测'), 'F6 预览自检明示未实测');
ok(!m17.includes("authGuardOk ? '正常(401)' : '已启用'"), 'F6 鉴权未拦截不说已启用');
ok(m17.includes('鉴权未拦截'), 'F6 鉴权失败明示');
ok(!m17.includes("hasNativeGateway() ? callNativeGateway('gateway_clear_logs', {}) : { ok: true }"), 'F6 清日志预览不假成功');
/* F7 陈旧检测不计今日可触发/正常 */
const staleFn = new Function(extract(m01, 'fmtLocalDate') + extract(m01, 'todayStr') + extract(m01, 'ckDiagStale') + ';return ckDiagStale;')();
ok(staleFn({ at: Date.now() - 86400000 }) === true, 'F7 昨日 diag 判陈旧');
ok(staleFn({ at: Date.now() }) === false, 'F7 今日 diag 不陈旧');
ok(m01.includes('ckDiagStale(dg, st)'), 'F7 aggregate 用陈旧判定');
ok(/24 \* 3600 \* 1000/.test(m02) && m02.includes('pruneNodeLatCache'), 'F7 测速缓存过期');
ok(m02.includes('cs.at') && /86400000|24 \* 3600/.test(m02), 'F7 连通汇总陈旧不计正常');
/* F8 门禁真跑全部测试 */
ok(pkg.scripts.test.includes('run-web-tests.mjs') || pkg.scripts.test.includes('checkin-status-copy.test.mjs'), 'F8 npm test 含签到文案测试');
ok(pkg.scripts.test.includes('run-web-tests.mjs') || pkg.scripts.test.includes('fake-detect-audit.test.mjs'), 'F8 npm test 含本审计测试');
ok(prebuild.includes('web/test') || prebuild.includes('npm test') || prebuild.includes('node test/'), 'F8 prebuild 跑 web 测试');
ok(prebuild.includes('test-lizi-checkin') && prebuild.includes('community-cloud'), 'F8 prebuild 跑 scripts+cloud 测试');
/* F9 通用化：无站名特判残留（种子默认配置除外） */
ok(!m04.includes("st.id !== 'agentrouter'"), 'F9 清配置无 agentrouter 特判');
ok(!m03.includes("st.id === 'omniai'"), 'F9 hasCustomCheckinPage 无 omniai 特判');
ok(m03.includes('ckPageDefault'), 'F9 种子默认页用通用标记');
ok(m01.includes("reloginCk: true"), 'F9 种子重登型显式配置');
ok(m09.includes('reloginCk: isReloginCk(st)'), 'F9 备份导出重登型有效值');
/* F10 后台宣称带条件 */
ok(m04.includes('首次手动后后台离屏静默签到，设置明确关闭则不执行') && !m04.includes('后台签到（默认关）'), 'F10 页面 diag 后台宣称带自动开启条件+明确关闭尊重');
/* 通用类型夹具：任意站开重登/首访都走同一判定 */
const isRelogin = new Function('hostOf', extract(m01, 'isReloginCk') + ';return isReloginCk;')((u) => String(u || '').replace(/^https?:\/\//, '').split('/')[0]);
ok(isRelogin({ id: 'any-new-station', siteUrl: 'https://example.com', reloginCk: true }) === true, '通用 任意站 reloginCk=true 走重登型');
ok(isRelogin({ id: 'any-new-station', siteUrl: 'https://example.com', reloginCk: false }) === false, '通用 任意站 reloginCk=false 不走重登型');
const isVisit = new Function('hostOf', extract(m03, 'isVisitCk') + ';return isVisitCk;')((u) => String(u || '').replace(/^https?:\/\//, '').split('/')[0]);
ok(isVisit({ id: 'any-new-station', siteUrl: 'https://example.com', visitCk: true }) === true, '通用 任意站 visitCk=true 走首访型');
console.log('fake-detect-audit ' + n + '/' + n);

/* 行为级：任意类型新站（非种子站名）显式检测真跑、批量不偷跑 */
{
  const fnSrc = extract(m04, 'testCheckinTriggerOne');
  const names = ['isCheckinDisabled','getCred','hasAnyAuth','isReloginCk','isVisitCk','normalizeCkAnchor','hasCustomCheckinPage','ckOverrideMatchesSaved','checkinToday','stationTodayStr','siteOrigin','sub2CkPageUrl','originOf','readLiveBal','tryRecordedCkApi','markCheckinDone','saveStations','recordCkIncome','verifyBalanceCredited','ckConfirmAlreadyByLog','sessionFetch','wafShielded','ckIsAuthDead','ckIsNonAuth403','visitAuthHeaders','acctKeyOf','testReloginTrigger','dryProbeCheckinPage','ckPageUrlResolved','stationFamily','newApiCkAuth','parseJsonSafe','ckTodayClaimedFromData','markCheckinWired','sub2CkStatusA','sub2CkStatusB','voapiCkStats','genericCkStats','veloeraCkStatus','ckGuardGate','ckFreshBaseline','ckLiveDetectEnter','ckLiveDetectExit'];
  const mk = (impl) => new Function(...names, fnSrc + ';return testCheckinTriggerOne;')(...names.map((x) => impl[x] || (() => null)));
  let apiCalls = 0;
  const baseImpl = {
    isCheckinDisabled: () => false, getCred: () => ({ token: 't', userId: '1' }),
    hasAnyAuth: () => true, isReloginCk: () => false, isVisitCk: () => false,
    normalizeCkAnchor: () => null, hasCustomCheckinPage: () => false,
    ckOverrideMatchesSaved: () => true, checkinToday: () => false,
    stationTodayStr: () => '2026-12-25', siteOrigin: () => 'https://new.example.com',
    sub2CkPageUrl: () => 'https://new.example.com/checkin', originOf: (u) => new URL(u).origin,
    readLiveBal: () => 10, markCheckinDone: () => {}, saveStations: () => {},
    recordCkIncome: () => {}, acctKeyOf: () => 'k1', visitAuthHeaders: () => ({}),
    wafShielded: () => false, ckIsAuthDead: () => false, ckIsNonAuth403: () => false,
    tryRecordedCkApi: async () => { apiCalls++; return { kind: 'done', text: '签到成功' }; },
    ckGuardGate: async () => null,
    ckFreshBaseline: async () => ({ bal: 10, fresh: true }),
    ckLiveDetectEnter: () => true, ckLiveDetectExit: () => {},
  };
  const stApi = { id: 'brand-new-station', name: '新站', type: 'newapi', siteUrl: 'https://new.example.com', ckApi: { url: 'https://new.example.com/api/checkin', custom: true } };
  let diag = await mk(baseImpl)(stApi, null, true, { liveRelogin: true });
  ok(apiCalls === 1 && diag.ok && !diag.unverifiedLive && diag.text.includes('已真发'), '行为 任意新站直调型显式检测真发核实');
  diag = await mk(baseImpl)(stApi, null, true, {});
  ok(apiCalls === 1 && diag.unverifiedLive, '行为 批量/保存检测不偷发直调接口');
  let visitCalls = 0;
  const visitImpl = { ...baseImpl, isVisitCk: () => true,
    sessionFetch: async () => { visitCalls++; return { status: 200, ok: true, text: '' }; },
    verifyBalanceCredited: async () => ({ credited: false }),
    ckConfirmAlreadyByLog: async () => ({ kind: 'already', text: '流水已核实' }) };
  const stVisit = { id: 'another-new-station', name: '首访新站', type: 'newapi', siteUrl: 'https://new.example.com', visitCk: true, checkinPath: '/dashboard/overview' };
  diag = await mk(visitImpl)(stVisit, null, true, { liveRelogin: true });
  ok(visitCalls === 1 && diag.ok && !diag.unverifiedLive && diag.already, '行为 任意新站首访型显式检测真访核流水回写已签');
  const visitCallsBeforeBatch = visitCalls;
  diag = await mk(visitImpl)(stVisit, null, true, {});
  ok(visitCalls === visitCallsBeforeBatch && diag.unverifiedLive && diag.text.includes('未实测'), '行为 首访批量检测不发 GET 只报未实测');
  console.log('fake-detect-audit behavioral done, total assertions=' + n);
}
