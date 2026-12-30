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
const body = read('../src/body.html');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('PASS', m); };
function extract(src, name) {
  let i = src.indexOf('function ' + name + '('); assert(i >= 0, name + ' missing');
  if (src.slice(Math.max(0, i - 6), i) === 'async ') i -= 6;
  let d = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; if (src[k] === '}' && --d === 0) return src.slice(i, k + 1); }
  throw new Error('unterminated ' + name);
}
const hostOf = (u) => String(u || '').replace(/^https?:\/\//, '').split('/')[0].split(':')[0];

/* P1-1/Q: 纯配置判定 + 一次性迁移补标（存量 omniai/agentrouter/freegg） */
const isRelogin = new Function(extract(m01, 'isReloginCk') + ';return isReloginCk;')();
ok(isRelogin({ id: 'agentrouter', siteUrl: 'https://agentrouter.org' }) === false, 'R2 isReloginCk 纯配置：无显式配置不靠站名/域名');
ok(isRelogin({ id: 'zz-new', siteUrl: 'https://zz.example.com', reloginCk: true }) === true, 'R2 非种子重登型（id/域名不命中硬编码）显式配置走重登型');
const isVisit = new Function(extract(m03, 'isVisitCk') + ';return isVisitCk;')();
ok(isVisit({ id: 'freegg', siteUrl: 'https://freegg.app' }) === false, 'R2 isVisitCk 纯配置');
const migrate = new Function('hostOf', extract(m01, 'migrateCkTypeDefaults') + ';return migrateCkTypeDefaults;')(hostOf);
let st = { id: 'omniai', siteUrl: 'https://sub.omniai.cc', ckPage: '/checkin/' };
migrate(st); ok(st.ckPageDefault === true, 'R2 存量 omniai ckPageDefault 迁移补标');
st = { id: 'omniai', siteUrl: 'https://sub.omniai.cc', ckPage: '/checkin/', ckPageDefault: false };
migrate(st); ok(st.ckPageDefault === false, 'R2 用户真改回 /checkin/ 的显式摘标不被迁移覆盖');
st = { id: 'agentrouter', siteUrl: 'https://agentrouter.org' };
migrate(st); ok(st.reloginCk === true, 'R2 存量 agentrouter 一次性迁移补 reloginCk');
st = { id: 'zz', siteUrl: 'https://ps.air-outer.com' };
migrate(st); ok(st.reloginCk === true, 'R2 存量已知域名迁移补 reloginCk');
st = { id: 'agentrouter', siteUrl: 'https://agentrouter.org', reloginCk: false };
migrate(st); ok(st.reloginCk === false, 'R2 用户显式关重登不被迁移打开');
st = { id: 'freegg', siteUrl: 'https://freegg.app' };
migrate(st); ok(st.visitCk === true, 'R2 存量 freegg 迁移补 visitCk');
ok(m01.includes('migrateCkTypeDefaults(st)'), 'R2 loadStations 调用迁移');
/* saveCkCfg / 07 编辑仅 URL 真变摘标（显式 false 防迁移回标） */
ok(/ckPagePrevSave|prevCkPage/.test(m04) && m04.includes('ckPageDefault = false'), 'R2 saveCkCfg 仅真变摘标且显式 false');
ok(m07.includes('ckPageDefault = false'), 'R2 07 编辑真变摘标显式 false');
/* 备份带标记：导出 + 导入（合并与新建）+ bg meta */
ok(m09.includes('ckPageDefault:'), 'R2 备份导出带 ckPageDefault');
ok((m09.match(/ckPageDefault/g) || []).length >= 4, 'R2 备份导入合并/新建带 ckPageDefault');

/* diag 时区：按站服务器时钟判陈旧，未来远戳陈旧 */
const stale = new Function(
  extract(m01, 'fmtLocalDate') + extract(m01, 'fmtUtcDate') + extract(m01, 'stationExplicitTzOffsetMin') + extract(m01, 'todayStr') + extract(m01, 'stationClockOffsetMs')
  + extract(m01, 'stationDayAt') + extract(m01, 'stationTodayStr') + extract(m01, 'ckDiagStale')
  + ';return ckDiagStale;')();
const now = Date.now();
ok(stale({ at: now }, {}) === false, 'R2 diag 今日不陈旧');
ok(stale({ at: now - 86400000 }, {}) === true, 'R2 diag 昨日陈旧');
ok(stale({ at: now + 7 * 86400000 }, {}) === true, 'R2 diag 远未来戳陈旧不冒充今日绿');
ok(stale({}, {}) === true, 'R2 diag 无 at 陈旧');
{ // diag 时区机制：判陈旧走站日期口径（stationDayAt vs stationTodayStr），
  // 与落戳/checkinToday 同框；站日已翻篇则旧 diag 陈旧，同站日不陈旧。
  const staleSrv = new Function('fmtLocalDate', 'todayStr', 'stationDayAt', 'stationTodayStr',
    extract(m01, 'ckDiagStale') + ';return ckDiagStale;')(
    () => '2026-12-25', () => '2026-12-25',
    (st, t) => st.diagDay, (st) => st.todayDay);
  ok(staleSrv({ at: now }, { diagDay: '2026-12-24', todayDay: '2026-12-25' }) === true, 'R2 diag 按站服务器日期判陈旧');
  ok(staleSrv({ at: now }, { diagDay: '2026-12-25', todayDay: '2026-12-25' }) === false, 'R2 diag 同站日不陈旧');
}
ok(m01.includes('ckDiagStale(dg, st)'), 'R2 aggregate 传站判陈旧');
ok(m02.includes('ckDiagStale(ckDiag, st)'), 'R2 详情传站判陈旧');
ok(m04.includes('ckDiagStale(diag, st)'), 'R2 Hub 传站判陈旧');

/* preserve 旧绿口径：陈旧绿/异 mode 绿不保留 */
const write = new Function('ckDiagStale', extract(m04, 'ckDiagVerified') + extract(m04, 'ckWriteTriggerDiag') + ';return ckWriteTriggerDiag;')(stale);
let wst = { ckTriggerDiag: { ok: true, kind: 'ok', mode: 'api', text: '绿', at: now - 86400000 } };
write(wst, { ok: true, kind: 'ok', mode: 'api', unverifiedLive: true, text: '未实测', at: now });
ok(wst.ckTriggerDiag.text === '未实测', 'R2 陈旧绿不 preserve 盖住新鲜未实测');
wst = { ckTriggerDiag: { ok: true, kind: 'ok', mode: 'api', text: '绿', at: now } };
write(wst, { ok: true, kind: 'ok', mode: 'page', unverifiedLive: true, text: '页面未实测', at: now });
ok(wst.ckTriggerDiag.text === '页面未实测', 'R2 异 mode 旧绿不 preserve');
wst = { ckTriggerDiag: { ok: true, kind: 'ok', mode: 'api', text: '绿', at: now } };
write(wst, { ok: true, kind: 'ok', mode: 'api', unverifiedLive: true, text: '未实测', at: now });
ok(wst.ckTriggerDiag.text === '绿', 'R2 今日同 mode 绿仍 preserve');

/* 网关 1ms 编数 + 后台默认关披露 + skipped 分母披露 */
ok(!m17.includes('(res.ms || 1)'), 'R2 网关自检不编 1ms');
ok(m17.includes('耗时未测'), 'R2 网关无耗时明示未测');
ok(body.includes('首次手动签到后后台静默签到自动开启'), 'R2 设置提示披露首次手动后自动开启');
ok(m04.includes('首次手动后后台离屏静默签到'), 'R2 模式提示披露首次手动后后台静默');
ok(m05.includes('不参与测通跳过'), 'R2 skipped 分母排除并披露');

/* 行为级：同类型各选一非种子站夹具 */
{
  const fnSrc = extract(m04, 'testCheckinTriggerOne');
  const names = ['isCheckinDisabled','getCred','hasAnyAuth','isReloginCk','isVisitCk','normalizeCkAnchor','hasCustomCheckinPage','ckOverrideMatchesSaved','checkinToday','stationTodayStr','siteOrigin','sub2CkPageUrl','originOf','readLiveBal','tryRecordedCkApi','markCheckinDone','saveStations','recordCkIncome','verifyBalanceCredited','ckConfirmAlreadyByLog','sessionFetch','wafShielded','ckIsAuthDead','ckIsNonAuth403','visitAuthHeaders','acctKeyOf','testReloginTrigger','dryProbeCheckinPage','ckPageUrlResolved','stationFamily','newApiCkAuth','parseJsonSafe','ckTodayClaimedFromData','markCheckinWired','sub2CkStatusA','sub2CkStatusB','voapiCkStats','genericCkStats','veloeraCkStatus','ckGuardGate','ckFreshBaseline','ckLiveDetectEnter','ckLiveDetectExit'];
  const mk = (impl) => new Function(...names, fnSrc + ';return testCheckinTriggerOne;')(...names.map((x) => impl[x] || (() => null)));
  let sessionFetchN = 0, apiN = 0, guardN = 0, order = [];
  const base = {
    isCheckinDisabled: () => false, getCred: () => ({ token: 't', userId: '1' }),
    hasAnyAuth: () => true, isReloginCk: () => false, isVisitCk: () => false,
    normalizeCkAnchor: () => null, hasCustomCheckinPage: () => false,
    ckOverrideMatchesSaved: () => true, checkinToday: () => false,
    stationTodayStr: () => '2026-12-25', siteOrigin: () => 'https://zz.example.com',
    sub2CkPageUrl: () => 'https://zz.example.com/checkin', originOf: (u) => new URL(u).origin,
    readLiveBal: () => 10, markCheckinDone: () => {}, saveStations: () => {},
    recordCkIncome: () => {}, acctKeyOf: () => 'k-zz', visitAuthHeaders: () => ({}),
    wafShielded: () => false, ckIsAuthDead: () => false, ckIsNonAuth403: () => false,
    sessionFetch: async () => { sessionFetchN++; order.push('get'); return { status: 200, ok: true, text: '' }; },
    ckGuardGate: async () => { guardN++; order.push('guard'); return null; },
    ckFreshBaseline: async () => { order.push('baseline'); return { bal: 10, fresh: true }; },
    ckLiveDetectEnter: () => true, ckLiveDetectExit: () => {},
    verifyBalanceCredited: async () => ({ credited: true, delta: 1 }),
    ckConfirmAlreadyByLog: async () => null,
    tryRecordedCkApi: async (s, c, before) => { apiN++; order.push('api:' + before); return { kind: 'done', text: '签到成功' }; },
  };
  // 首访型非种子站：批量/保存不发 GET
  const visitImpl = { ...base, isVisitCk: () => true };
  const stVisit = { id: 'zz-visit', name: '首访新站', type: 'newapi', siteUrl: 'https://zz.example.com', visitCk: true, checkinPath: '/dashboard/overview' };
  let diag = await mk(visitImpl)(stVisit, null, true, {});
  ok(sessionFetchN === 0 && diag.unverifiedLive && /未实测/.test(diag.text), 'R2 批量首访不发 GET 只报未实测 sessionFetch=0');
  diag = await mk(visitImpl)(stVisit, { visitCk: true }, false, { liveRelogin: true });
  ok(sessionFetchN === 0 && diag.unverifiedLive, 'R2 未保存首访配置不发 GET');
  // 首访显式：基线→防重→GET 顺序
  order = [];
  diag = await mk(visitImpl)(stVisit, null, true, { liveRelogin: true });
  ok(sessionFetchN === 1 && diag.ok && !diag.unverifiedLive, 'R2 首访显式真访核进账');
  ok(order.join(',') === 'baseline,guard,get', 'R2 首访发送前新鲜基线+防重检查顺序: ' + order.join(','));
  // 首访今日已签：不重复 GET
  sessionFetchN = 0;
  diag = await mk({ ...visitImpl, checkinToday: () => true })(stVisit, null, true, { liveRelogin: true });
  ok(sessionFetchN === 0 && diag.already, 'R2 首访今日已签不重复访问');
  // 首访基线不新鲜：不认 delta 只认流水
  let deltaCalled = 0;
  diag = await mk({ ...visitImpl,
    ckFreshBaseline: async () => ({ bal: null, fresh: false }),
    verifyBalanceCredited: async () => { deltaCalled++; return { credited: true, delta: 99 }; },
    ckConfirmAlreadyByLog: async () => ({ kind: 'already', text: '流水已核实' }),
  })(stVisit, null, true, { liveRelogin: true });
  ok(deltaCalled === 0 && diag.ok && diag.already, 'R2 首访基线不新鲜只认流水不认 delta');
  // 首访防重守卫命中：不发 GET
  sessionFetchN = 0;
  diag = await mk({ ...visitImpl, ckGuardGate: async () => ({ kind: 'unconfirmed', text: '已提交待确认' }) })(stVisit, null, true, { liveRelogin: true });
  ok(sessionFetchN === 0 && diag.unverifiedLive, 'R2 首访守卫命中不重复访问');
  // 直调型非种子站：基线不新鲜传 null（只认回执/流水），发送前防重
  const stApi = { id: 'zz-api', name: '直调新站', type: 'newapi', siteUrl: 'https://zz.example.com', ckApi: { url: 'https://zz.example.com/api/checkin', custom: true } };
  order = []; apiN = 0;
  diag = await mk({ ...base, ckFreshBaseline: async () => { order.push('baseline'); return { bal: null, fresh: false }; } })(stApi, null, true, { liveRelogin: true });
  ok(apiN === 1 && order.includes('api:null') && order.indexOf('guard') < order.findIndex((x) => x.startsWith('api:')), 'R2 直调基线不新鲜传 null 且防重在发送前: ' + order.join(','));
  // 直调守卫命中不发送
  apiN = 0;
  diag = await mk({ ...base, ckGuardGate: async () => ({ kind: 'already', text: '流水已核实今日已签到' }) })(stApi, null, true, { liveRelogin: true });
  ok(apiN === 0 && diag.ok && diag.already, 'R2 直调守卫已签不重复发送');
  // 页面型非种子站 dry 未实点明示
  diag = await mk({ ...base, hasCustomCheckinPage: () => true,
    dryProbeCheckinPage: async () => ({ ok: true, kind: 'ok', mode: 'page', text: '按钮可点（检测未实点）', at: Date.now() }),
  })({ id: 'zz-page', name: '页面新站', type: 'newapi', siteUrl: 'https://zz.example.com', ckPage: '/checkin', ckBtnText: '立即签到' }, null, true, { liveRelogin: true });
  ok(diag.ok && /未实点/.test(diag.text) && /首次手动后后台/.test(diag.text), 'R2 页面型 dry 未实点+后台自动开启披露');
  // 安全验证型非种子站 challenge 不绿
  diag = await mk({ ...base, hasCustomCheckinPage: () => true,
    dryProbeCheckinPage: async () => ({ ok: false, kind: 'challenge', mode: 'page', text: '人机验证', at: Date.now() }),
  })({ id: 'zz-visible', name: '验证新站', type: 'newapi', siteUrl: 'https://zz.example.com', ckPage: '/checkin', ckNeedVisible: true }, null, true, { liveRelogin: true });
  ok(diag.unverifiedLive && /验证未通过/.test(diag.text), 'R2 安全验证型未过验证不绿');
  // 家族型非种子站 can_check_in=false 不绿（sub2）
  diag = await mk({ ...base, stationFamily: () => 'sub2',
    sub2CkStatusA: async () => ({ claimed: false, canCheckIn: false, enabled: true }),
    sub2CkStatusB: async () => ({ absent: true }),
  })({ id: 'zz-sub2', name: 'Sub2新站', type: 'webview', siteUrl: 'https://zz.example.com', checkinStyle: 'a' }, null, true, { liveRelogin: true });
  ok(diag.unverifiedLive && /can_check_in=false/.test(diag.text), 'R2 Sub2 家族不可签不绿');
}
console.log('fake-detect-round2 ' + n + '/' + n);

/* 重登型非种子站夹具：id/域名不命中硬编码，显式配置走重登检测链 */
{
  const zz = { id: 'zz-relogin', name: '重登新站', siteUrl: 'https://zz.example.com', reloginCk: true };
  ok(isRelogin(zz) === true, 'R2 重登型非种子站纯配置判定');
  const zz2 = { id: 'zz-relogin2', siteUrl: 'https://zz.example.com' };
  migrate(zz2); ok(zz2.reloginCk === undefined && isRelogin(zz2) === false, 'R2 非种子站迁移不误标重登型');
}
/* 新鲜基线单元：陈旧余额刷新后仍不新鲜 -> bal null */
{
  const readLiveBal = extract(m04, 'readLiveBal');
  const mkBase = (refreshStation) => new Function('refreshStation', 'diagSwallow',
    readLiveBal + extract(m04, 'ckBalFresh') + extract(m04, 'ckFreshBaseline') + ';return ckFreshBaseline;')(refreshStation, () => {});
  let r = await mkBase(async () => {})({ live: { balance: 10, balanceAt: Date.now() - 3600000 } });
  ok(r.fresh === false && r.bal === null, 'R2 基线陈旧且刷新未更新不认 delta');
  r = await mkBase(async (st) => { st.live = { balance: 12, balanceAt: Date.now() }; })({ live: { balance: 10, balanceAt: Date.now() - 3600000 } });
  ok(r.fresh === true && r.bal === 12, 'R2 基线真刷新后新鲜可用');
  r = await mkBase(async () => { throw new Error('x'); })({ live: { balance: 10, balanceAt: Date.now(), balanceStale: true } });
  ok(r.fresh === false && r.bal === null, 'R2 stale 回填余额不作基线');
}
console.log('fake-detect-round2 total ' + n + '/' + n);
