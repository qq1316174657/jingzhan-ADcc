// 站型包 Phase 1 声明式引擎红测试（老样子红先行）。
// 覆盖：manifest schema/通配/密钥入包/DSL 注入/白名单越界/证据自报不 done/
// 失效回落/冲突可见/干跑不冒充/未签名降级/社区未审不可见/标杆包/挂载钩子。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..', '..');
const src = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(pkg, rel));
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) pass++; else { fail++; console.log('FAIL', l); } };
const eq = (a, b, l) => ok(JSON.stringify(a) === JSON.stringify(b), l + ' got=' + JSON.stringify(a));

// ---- 加载 20 模块（单作用域拼接形态，vm 里给最小宿主桩）----
function loadModule() {
  if (!exists('web/src/modules/20-checkin-plugins.js')) return null;
  const store = {};
  const sb = {
    console, URL, Date, JSON, Math, Promise, setTimeout, clearTimeout,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    window: {},
    document: { getElementById: () => null },
    stations: [],
    esc: (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    tipMsg: () => {}, saveStations: () => {}, pushLocalDiag: () => {},
    ckGuardDecision: (input) => {
      input = input || {};
      if (!input.guardTs) return { action: 'proceed', clearGuard: false };
      const state = (input.evidence && input.evidence.state) || 'unknown';
      if (state === 'claimed') return { action: 'already', clearGuard: true };
      if (state === 'unchecked') return { action: 'clear-proceed', clearGuard: true };
      if (input.force) return { action: 'clear-proceed', clearGuard: true, forced: true };
      return { action: 'hold', clearGuard: false };
    },
  };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(src('web/src/modules/20-checkin-plugins.js'), sb);
  return sb;
}
const M = loadModule();
ok(!!M, 'SP0 20-checkin-plugins.js 存在且可加载');
if (!M) { console.log(`stationpack: ${pass} pass, ${fail} fail`); process.exit(1); }
for (const fn of ['spValidateManifest', 'spDomainPatternOk', 'spHostMatchesDomains', 'spUrlAllowed',
  'spParseExpr', 'spEvalExpr', 'spExtractPath', 'spResolveRequest', 'spRunPipeline', 'spRunDetect',
  'spFetchMetrics', 'spAdjudicate', 'spInstallPack', 'spListPacks', 'spCandidatesForHost',
  'spResolveForStation', 'spBindStation', 'spNotePackOutcome', 'spPackHealth', 'spDryRun',
  'spOfficialPacks', 'spResetRegistryForTest', 'spRunVariants', 'spRunLogEvidence',
  'spCheckinPlan', 'spBgAllowed', 'spPageHintFromPack', 'spPackDomains']) {
  ok(typeof M[fn] === 'function', 'SP0 API ' + fn);
}

function basePack(over) {
  const p = {
    schemaVersion: 1, id: 'demo-pack', name: 'Demo', version: '1.0.0', author: 'official',
    bgCapable: true, permissions: ['checkin', 'balance', 'models'],
    match: { domains: ['demo.example.com', '*.demo.example.com'], priority: 10 },
    auth: { vars: { webToken: { source: 'session' }, userId: { source: 'userId' } },
            defaultHeaders: { 'New-Api-User': '${auth.userId}' } },
    metrics: {
      balance: { request: { method: 'GET', path: '/api/user/self' },
                 paths: ['data.quota', 'data.balance'], scale: 0.000002, currency: 'USD' },
      models: { request: { method: 'GET', path: '/v1/models' }, paths: ['data'], idPath: 'id' },
    },
    checkin: {
      mode: 'pipeline',
      status: { request: { method: 'GET', path: '/api/user/checkin' },
                claimedWhen: 'resp.data.stats.checked_in_today == true',
                uncheckedWhen: 'resp.data.stats.checked_in_today == false' },
      pipeline: [{ id: 'claim', request: { method: 'POST', path: '/api/user/checkin', body: '{}' },
                   okWhen: 'resp.success == true', alreadyWhen: 'resp.data.already == true',
                   rewardExtract: 'data.quota' }],
    },
    evidence: { requireBalanceDelta: true, confirmByStatusRecheck: true },
  };
  return Object.assign(p, over || {});
}
const V = (p, o) => M.spValidateManifest(p, o || { source: 'official', signed: true });

// ---- 1. schema 校验 ----
ok(V(basePack()).ok, 'SP1 合法 manifest 通过');
ok(!V(basePack({ bgCapable: undefined })).ok, 'SP1 bgCapable 缺失拒绝（强制声明）');
ok(!V(basePack({ schemaVersion: 2 })).ok, 'SP1 schemaVersion 不支持拒绝');
ok(!V(basePack({ id: 'Bad Id!' })).ok, 'SP1 id 非法拒绝');
ok(!V(basePack({ permissions: ['checkin', 'script'] })).ok, 'SP1 未知权限 script 拒绝');
ok(!V(basePack({ script: 'evil()' })).ok, 'SP1 未知敏感字段 script 拒绝');
ok(!V(basePack({ checkin: { mode: 'page', pipeline: [] }, bgCapable: true })).ok, 'SP1 页面型 bgCapable=true 拒绝（保守）');
const benign = V(basePack({ homepage: 'https://demo.example.com' }));
ok(benign.ok && benign.warnings.length > 0 && !('homepage' in benign.pack), 'SP1 未知良性字段告警并剔除');
ok(!V(basePack({ evidence: { requireBalanceDelta: false, confirmByStatusRecheck: false } })).ok,
  'SP1 evidence 双关拒绝（自报不作唯一真相）');
ok(!V(basePack({ match: { domains: ['demo.example.com'], priority: 10,
  detect: { request: { method: 'GET', path: '/auth/status', headers: { Authorization: 'Bearer ${auth.webToken}' } },
            expect: { statusIn: [200] } } } })).ok, 'SP1 detect 带凭据拒绝（匿名）');
ok(!V(basePack({ auth: { vars: { webToken: { source: 'session' } },
  defaultHeaders: { 'X-Test': '${auth.undeclared}' } } })).ok, 'SP1 未声明占位符拒绝');
const deep = basePack(); let cur = deep; for (let i = 0; i < 12; i++) { cur.x = {}; cur = cur.x; }
ok(!V(deep).ok, 'SP1 嵌套过深拒绝');
ok(!V(basePack({ name: 'x'.repeat(5000) })).ok, 'SP1 超长字符串拒绝');

// ---- 通配规则 ----
for (const [pat, want] of [['*.example.com', true], ['example.com', true], ['a.b.example.com', true],
  ['*.com', false], ['*', false], ['a.*.example.com', false], ['*example.com', false],
  ['https://example.com', false], ['example.com:8080', false], ['example.com/path', false],
  ['*.co.uk', false], ['127.0.0.1', false], ['localhost', false], ['-bad.example.com', false]]) {
  ok(M.spDomainPatternOk(pat) === want, 'SP2 通配 ' + pat + ' -> ' + want);
}
ok(M.spHostMatchesDomains(['*.example.com'], 'a.example.com'), 'SP2 子域命中');
ok(!M.spHostMatchesDomains(['*.example.com'], 'example.com'), 'SP2 通配不含裸域');
ok(!M.spHostMatchesDomains(['*.example.com'], 'a.b.example.com'), 'SP2 通配只一层');
ok(!M.spHostMatchesDomains(['example.com'], 'evil-example.com'), 'SP2 精确不误命中');

// ---- 密钥入包拒绝 ----
ok(!V(basePack({ name: 'sk-' + 'a'.repeat(40) })).ok, 'SP3 sk- 密钥入包拒绝');
ok(!V(basePack({ auth: { vars: { webToken: { source: 'session' } },
  defaultHeaders: { Authorization: 'Bearer ' + 'b'.repeat(40) } } })).ok, 'SP3 Bearer 真值入包拒绝');
ok(!V(basePack({ name: 'eyJ' + 'c'.repeat(30) + '.' + 'd'.repeat(20) + '.' + 'e'.repeat(20) })).ok, 'SP3 JWT 入包拒绝');
ok(V(basePack({ auth: { vars: { webToken: { source: 'session' } },
  defaultHeaders: { Authorization: 'Bearer ${auth.webToken}' } } })).ok, 'SP3 占位符形式放行');

// ---- DSL ----
ok(M.spEvalExpr('resp.data.checked_in == true', { resp: { data: { checked_in: true } }, status: 200 }), 'SP4 DSL 基本比较');
ok(M.spEvalExpr('status == 200 && (resp.a > 1 || resp.b == "x")', { resp: { a: 2 }, status: 200 }), 'SP4 DSL 布尔组合');
ok(M.spEvalExpr('exists(resp.data.quota)', { resp: { data: { quota: 0 } }, status: 200 }), 'SP4 DSL exists');
ok(!M.spEvalExpr('resp.msg == true', { resp: { msg: 'resp.data.x == true' }, status: 200 }),
  'SP4 DSL 运行时值不二次解析');
for (const bad of ['resp.x.constructor == 1', 'eval("1")', 'resp.x = 1', 'resp.x; resp.y',
  'resp.x[0] == 1', 'foo(resp.x) == 1', 'resp.x == true || '.repeat(60) + 'true',
  '('.repeat(30) + 'true' + ')'.repeat(30), 'resp.__proto__.x == 1', 'vars.token == "x"']) {
  let threw = false;
  try { M.spParseExpr(bad); } catch (e) { threw = true; }
  ok(threw, 'SP4 DSL 注入/越界拒绝: ' + bad.slice(0, 40));
}
ok(!V(basePack({ checkin: { mode: 'pipeline', pipeline: [{ id: 'a',
  request: { method: 'POST', path: '/x' }, okWhen: 'eval(resp.x)' }] } })).ok, 'SP4 manifest 内 DSL 注入拒绝');

// ---- 白名单 ----
const pack = V(basePack()).pack;
ok(M.spUrlAllowed(pack, 'https://demo.example.com/api/user/self').ok, 'SP5 白名单内放行');
ok(!M.spUrlAllowed(pack, 'https://evil.com/api').ok, 'SP5 白名单外拒绝');
ok(!M.spUrlAllowed(pack, 'https://demo.example.com.evil.com/api').ok, 'SP5 后缀伪装拒绝');
ok(!M.spUrlAllowed(pack, 'javascript:alert(1)').ok, 'SP5 非 http(s) 拒绝');
let blocked = null;
try {
  M.spResolveRequest(pack, { method: 'GET', url: 'https://evil.com/steal' },
    { origin: 'https://demo.example.com', authValue: () => 'SECRET', vars: {} });
} catch (e) { blocked = e; }
ok(blocked && blocked.code === 'SP_WHITELIST' && blocked.signal && blocked.signal.type === 'whitelist',
  'SP5 越界报错留信号不静默');
let urlSecret = null;
try {
  M.spResolveRequest(pack, { method: 'GET', path: '/x?t=${auth.webToken}' },
    { origin: 'https://demo.example.com', authValue: () => 'SECRET', vars: {} });
} catch (e) { urlSecret = e; }
ok(urlSecret && urlSecret.code === 'SP_PLACEHOLDER_IN_URL', 'SP5 凭据占位符进 URL 拒绝');
const resolved = M.spResolveRequest(pack, { method: 'GET', path: '/api/user/self' },
  { origin: 'https://demo.example.com', authValue: (n) => (n === 'userId' ? '42' : ''), vars: {} });
eq(resolved.headers['New-Api-User'], '${auth.userId}', 'P2-1 JS只发占位符不代注');
ok(resolved.stationpack && resolved.stationpack.auth.userId.source==='userId' && resolved.stationpack.stationOrigins.includes('https://demo.example.com'), 'P2-1 stationpack规格带来源映射与本站源');
ok(resolved.headers[M.SP_ALLOWLIST_HEADER] && resolved.headers[M.SP_ALLOWLIST_HEADER].includes('demo.example.com'),
  'SP5 请求带原生白名单头');

// ---- pipeline 执行 + 敏感变量隔离 ----
async function pipelineTests() {
  const logs = [];
  const calls = [];
  const p2 = V(basePack({ checkin: { mode: 'pipeline', pipeline: [
    { id: 's1', request: { method: 'GET', path: '/api/token' },
      extract: { csrfToken: { path: 'data.token' }, note: { path: 'data.note' } } },
    { id: 's2', request: { method: 'POST', path: '/api/user/checkin',
        headers: { 'X-Csrf': '${vars.csrfToken}' }, body: '{"note":"${vars.note}"}' },
      okWhen: 'resp.success == true', rewardExtract: 'data.quota' },
  ] } })).pack;
  const host = {
    origin: 'https://demo.example.com',
    authValue: () => 'AUTHSECRET',
    log: (m) => logs.push(m),
    fetch: async (req) => {
      calls.push(req);
      if (req.url.endsWith('/api/token')) return { status: 200, text: JSON.stringify({ data: { token: 'CSRFSECRET', note: 'hi' } }) };
      return { status: 200, text: JSON.stringify({ success: true, data: { quota: 500000 } }) };
    },
  };
  const ev = await M.spRunPipeline(p2, host);
  ok(ev.outcome === 'ok' && ev.reward === 500000, 'SP6 pipeline 多步 extract+okWhen+reward');
  ok(calls[1].headers['X-Csrf'] === 'CSRFSECRET', 'SP6 敏感变量只进下一步请求');
  ok(!JSON.stringify(calls).includes('AUTHSECRET'), 'P2-1 auth真值不进JS请求对象');
  const evJson = JSON.stringify(ev) + logs.join(' ');
  ok(!evJson.includes('CSRFSECRET') && !evJson.includes('AUTHSECRET'), 'SP6 敏感变量不进证据/日志');

  // 越界步：第二步绝对 URL 越界 -> blocked 信号，不发请求
  const p3 = JSON.parse(JSON.stringify(pack));
  p3.checkin.pipeline = [{ id: 's1', request: { method: 'POST', url: 'https://evil.com/x' }, okWhen: 'resp.ok == true' }];
  let fetched = 0;
  const ev3 = await M.spRunPipeline(p3, { origin: 'https://demo.example.com', authValue: () => '',
    log: (m) => logs.push(m), fetch: async () => { fetched++; return { status: 200, text: '{}' }; } });
  ok(ev3.outcome === 'blocked' && fetched === 0 && ev3.signals.some((s) => s.type === 'whitelist'),
    'SP6 pipeline 越界拦截留信号且不发包');

  // 404 -> absent（失效遥测原料）
  const ev4 = await M.spRunPipeline(pack, { origin: 'https://demo.example.com', authValue: () => '42',
    log: () => {}, fetch: async () => ({ status: 404, text: '{}' }) });
  ok(ev4.outcome === 'ambiguous' && ev4.submitted === true, 'SP6/G4 POST 404 ambiguous 不当 absent（防双提交）');
  const pGet = V(basePack({ checkin: { mode: 'api', pipeline: [
    { id: 'g', request: { method: 'GET', path: '/api/user/checkin' }, okWhen: 'resp.ok == true' }] } })).pack;
  const ev5 = await M.spRunPipeline(pGet, { origin: 'https://demo.example.com', authValue: () => '42',
    log: () => {}, fetch: async () => ({ status: 405, text: '{}' }) });
  ok(ev5.outcome === 'absent' && ev5.absentReason === 'http-405', 'SP6 GET 405 记 absent（失效遥测）');

  // detect 匿名：请求不带 Authorization/Cookie/白名单外
  const pDet = V(basePack({ match: { domains: ['demo.example.com'], priority: 1,
    detect: { request: { method: 'GET', path: '/auth/status' },
              expect: { statusIn: [200, 401], jsonPath: 'schema_version', exists: true } } } })).pack;
  let detReq = null;
  const det = await M.spRunDetect(pDet, { origin: 'https://demo.example.com',
    fetch: async (req) => { detReq = req; return { status: 401, text: '{"schema_version":1,"authenticated":false}' }; } });
  ok(det.matched === true, 'SP6 detect 形状命中');
  ok(!('Authorization' in detReq.headers) && !('Cookie' in detReq.headers), 'SP6 detect 不带凭据');

  // metrics 字段链 scale currency + models
  const met = await M.spFetchMetrics(pack, { origin: 'https://demo.example.com',
    authValue: () => '42', log: () => {},
    fetch: async (req) => req.url.includes('/v1/models')
      ? { status: 200, text: JSON.stringify({ data: [{ id: 'm1' }, { id: 'm2' }] }) }
      : { status: 200, text: JSON.stringify({ data: { balance: 3.5 } }) } });
  ok(met.balance === 3.5 * 0.000002 && met.currency === 'USD', 'SP6 metrics 同义字段链+scale');
  eq(met.models, ['m1', 'm2'], 'SP6 metrics models 字段链');
  const metEmpty = await M.spFetchMetrics(pack, { origin: 'https://demo.example.com',
    authValue: () => '42', log: () => {},
    fetch: async () => ({ status: 200, text: '{"data":{}}' }) });
  ok(metEmpty.balance === null && metEmpty.fieldsEmpty === true, 'SP6 metrics 字段全空标记');
}

// ---- 证据裁定 ----
function adjudicateTests() {
  const A = (ev, confirm) => M.spAdjudicate(pack, ev, confirm);
  ok(A({ outcome: 'ok', reward: 5 }, { delta: null, statusState: 'unknown' }).kind === 'done',
    'SP7 okWhen 明确命中+正奖励回执 direct done（与通用 explicit 同口径）');
  ok(A({ outcome: 'ok' }, { delta: null, statusState: 'unknown' }).kind === 'unconfirmed',
    'SP7 自报 ok 无奖励无 delta/状态复查不 done');
  ok(A({ outcome: 'ok', reward: 5 }, { delta: 1.2, statusState: 'unknown' }).kind === 'done', 'SP7 delta 证实 done');
  ok(A({ outcome: 'ok' }, { delta: null, statusState: 'claimed' }).kind === 'done', 'SP7 状态复查证实 done');
  ok(A({ outcome: 'already' }, { delta: null, statusState: 'unknown' }).kind === 'unconfirmed',
    'SP7 自报 already 未核不落 already');
  ok(A({ outcome: 'already' }, { delta: null, statusState: 'claimed' }).kind === 'already', 'SP7 already 经复查成立');
  ok(A({ outcome: 'already' }, { delta: null, statusState: 'unchecked' }).kind === 'unconfirmed',
    'SP7 already 与复查矛盾不 already');
  ok(A({ outcome: 'expired' }, {}).kind === 'expired', 'SP7 expired 透传');
  const hold = A({ outcome: 'ok' }, { delta: 2, statusState: 'unknown', guardTs: 123 });
  ok(hold.kind === 'unconfirmed' && hold.guardAction === 'hold', 'SP7 守卫 hold 经 ckGuardDecision 不 done');
}

// ---- 注册表/失效回落/冲突/降级/社区/干跑 ----
function registryTests() {
  M.spResetRegistryForTest();
  const official = M.spListPacks();
  ok(official.length >= 3 && official.every((p) => p.source === 'official'), 'SP8 官方标杆包内置 >=3');

  // 社区未审不可见不可装
  const comm = M.spInstallPack(basePack({ id: 'comm-pack' }), { source: 'community', reviewed: false });
  ok(!comm.ok && comm.code === 'SP_COMMUNITY_UNREVIEWED' && comm.visible === false, 'SP8 社区未审包拒绝且不可见');
  ok(!M.spListPacks().some((p) => p.pack.id === 'comm-pack'), 'SP8 社区未审包不在列表');

  // 本地未签名：二次确认 + 降级
  const local1 = M.spInstallPack(basePack({ id: 'local-pack' }), { source: 'local', signed: false });
  ok(!local1.ok && local1.needsConfirm === true && local1.downgraded === true, 'SP8 本地未签名需二次确认');
  const local2 = M.spInstallPack(basePack({ id: 'local-pack' }), { source: 'local', signed: false, confirmed: true });
  ok(local2.ok && local2.trust.downgraded === true && local2.pack.bgCapable === false,
    'SP8 本地未签名降级：禁后台');
  ok(local2.trust.rateLimitMs >= 30000, 'SP8 本地未签名限频');

  // priority 冲突可见 + pluginId 单一生效源
  M.spInstallPack(basePack({ id: 'demo-hi', match: { domains: ['demo.example.com'], priority: 99 } }),
    { source: 'local', signed: false, confirmed: true });
  const st = { id: 's1', siteUrl: 'https://demo.example.com', pluginId: 'auto' };
  const res = M.spResolveForStation(st);
  ok(res.active && res.active.pack.id === 'demo-hi', 'SP8 auto 按 priority 生效最高包');
  ok(res.conflict === true && res.candidates.length >= 2 && /demo-hi/.test(res.visibleText),
    'SP8 priority 冲突用户可见生效包');
  const st2 = { id: 's2', siteUrl: 'https://demo.example.com', pluginId: 'local-pack' };
  ok(M.spResolveForStation(st2).active.pack.id === 'local-pack', 'SP8 pluginId 指定单一生效源');
  const st3 = { id: 's3', siteUrl: 'https://demo.example.com' };
  ok(M.spResolveForStation(st3).active === null, 'SP8 未绑定不自动接管（pluginId 单一源）');

  // 失效回落：连续 2 次 absent 标记失效，resolve 回落通用且可见
  M.spNotePackOutcome(st2, 'local-pack', 'absent');
  ok(M.spResolveForStation(st2).active !== null, 'SP8 1 次 absent 不失效');
  M.spNotePackOutcome(st2, 'local-pack', 'absent');
  const resInv = M.spResolveForStation(st2);
  ok(resInv.active === null && resInv.fallback === 'generic' && /失效/.test(resInv.visibleText),
    'SP8 连续2次 absent 失效回落通用且可见');
  ok(M.spPackHealth(st2, 'local-pack').invalidated === true, 'SP8 健康状态失效标记');
  M.spNotePackOutcome(st2, 'local-pack', 'ok');
  ok(M.spPackHealth(st2, 'local-pack').invalidated === false, 'SP8 成功清失效');

  // bind 同步 legacy 标志（visit/relogin 单一源）
  const stV = { id: 'sv', siteUrl: 'https://freegg.app', visitCk: false, reloginCk: true };
  const bindV = M.spBindStation(stV, 'official-freegg-visit');
  ok(bindV.ok && stV.pluginId === 'official-freegg-visit' && stV.visitCk === true && stV.reloginCk === false,
    'SP8 bind visit 包同步 legacy 标志');
  M.spBindStation(stV, null);
  ok(!stV.pluginId && stV.visitCk === false, 'SP8 解绑清 legacy 标志');

  const impersonate = M.spInstallPack(basePack({ id: 'official-freegg-visit' }),
    { source: 'local', signed: false, confirmed: true });
  ok(!impersonate.ok && impersonate.code === 'SP_OFFICIAL_ID', 'SP8 本地包冒用官方 id 拒绝');

  // 干跑：离线语法校验，不冒充真验证
  const dry = M.spDryRun(basePack());
  ok(dry.ok && dry.offline === true && dry.verified === false && /未联网|离线/.test(dry.text),
    'SP8 干跑明示离线未验证');
  ok(!M.spDryRun(basePack({ bgCapable: undefined })).ok, 'SP8 干跑拦语法错误');
}

// ---- 标杆包 ----
function benchmarkTests() {
  const packs = M.spOfficialPacks();
  ok(packs.length >= 3, 'SP9 标杆包 >=3');
  const modes = packs.map((p) => p.checkin.mode);
  ok(modes.includes('api') && modes.includes('visit') && modes.includes('relogin') && modes.includes('page'),
    'SP9 覆盖直调/首访/页面/重登四类型 modes=' + modes.join(','));
  for (const p of packs) {
    const v = V(p);
    ok(v.ok, 'SP9 标杆包过 schema ' + p.id + (v.ok ? '' : ' ' + v.errors.join(';')));
    const file = 'web/src/stationpacks/' + p.id + '.json';
    ok(exists(file), 'SP9 标杆包 JSON 文件 ' + file);
    if (exists(file)) eq(JSON.parse(src(file)), p, 'SP9 JSON 与内嵌一致 ' + p.id);
  }
  const chat = packs.find((p) => p.id === 'official-chatgpt2api');
  ok(chat && JSON.stringify(chat).includes('/api/user/check-in') && JSON.stringify(chat).includes('/auth/status'),
    'SP9 chatgpt2api 用已证实端点');
  const free = packs.find((p) => p.id === 'official-freegg-visit');
  ok(free && free.match.domains.includes('freegg.app') && free.bgCapable === false, 'SP9 freegg 首访包');
  const agent = packs.find((p) => p.id === 'official-agentrouter-relogin');
  ok(agent && agent.match.domains.includes('agentrouter.org') && agent.evidence.requireBalanceDelta === true,
    'SP9 AgentRouter 重登包认 delta');
}


// ---- Phase 0 P0 缺口 G1/G3-G7 ----
async function phase0Tests() {
  // G1 match 多源角色：site/api 分域，白名单按角色校验
  const multi = V(basePack({ match: { domains: ['site.example.com', 'api.example.com'], priority: 5,
    origins: { site: ['site.example.com'], api: ['api.example.com'] } },
    metrics: { balance: { request: { method: 'GET', path: '/api/user/self', originRole: 'api' },
      paths: ['data.quota'], scale: 1, currency: 'USD' } } }));
  ok(multi.ok, 'G1 origins 多源声明通过 ' + (multi.errors || []).join(';'));
  if (multi.ok) {
    ok(M.spUrlAllowed(multi.pack, 'https://api.example.com/x', 'api').ok, 'G1 api 角色命中 api 域');
    ok(!M.spUrlAllowed(multi.pack, 'https://api.example.com/x', 'site').ok, 'G1 api 域不冒充 site 角色');
    ok(!M.spUrlAllowed(multi.pack, 'https://site.example.com/x', 'api').ok, 'G1 site 域不冒充 api 角色');
    const rr = M.spResolveRequest(multi.pack, multi.pack.metrics.balance.request,
      { origin: 'https://site.example.com', origins: { site: 'https://site.example.com', api: 'https://api.example.com' },
        authValue: () => '42', vars: {} });
    ok(rr.url === 'https://api.example.com/api/user/self', 'G1 originRole 解析到 api 源');
  }
  ok(!V(basePack({ match: { domains: ['a.example.com'], origins: { api: ['*.com'] } } })).ok,
    'G1 origins 内非法通配拒绝');

  // G3 mode 枚举 + 降级顺序
  ok(V(basePack({ checkin: { mode: 'pipeline', pipeline: [{ id: 'a',
    request: { method: 'POST', path: '/x' }, okWhen: 'resp.ok == true' }] } })).pack.checkin.mode === 'api',
    'G3 pipeline 别名归一 api');
  const planPack = V(basePack({ bgCapable: false, checkin: { mode: 'page', fallback: ['api'],
    fallbackPageSteps: [{ do: 'goto', path: '/checkin/' }, { do: 'click', customWord: true }],
    pipeline: [{ id: 'a', request: { method: 'POST', path: '/x' }, okWhen: 'resp.ok == true' }] } })).pack;
  const plan = M.spCheckinPlan(planPack);
  eq(plan.map((x) => x.mode), ['page', 'api'], 'G3 降级顺序 page->api');
  ok(/未提交/.test(plan[1].condition), 'G3 页面明确未提交才降级接口');
  ok(!V(basePack({ checkin: { mode: 'visible' } })).ok, 'G3 visible 无 page 不许单独');
  ok(!V(basePack({ bgCapable: false, checkin: { mode: 'visit', fallback: ['relogin'], visitPaths: ['/keys'] },
    permissions: ['checkin', 'page-visit', 'relogin'] })).ok, 'G3 relogin 不作降级项（最高优先）');

  // G7 bgCapable per-mode：包只能收紧
  const bgPack = V(basePack({ bg: { api: true, page: 'offscreen-after-manual', visible: 'notify' } })).pack;
  ok(M.spBgAllowed(bgPack, 'api', {}) === true, 'G7 api 可后台');
  ok(M.spBgAllowed(bgPack, 'page', {}) === false, 'G7 page 首次手动前不后台');
  ok(M.spBgAllowed(bgPack, 'page', { manualDone: true }) === true, 'G7 page 手动后离屏后台');
  ok(M.spBgAllowed(bgPack, 'visible', { manualDone: true }) === 'notify', 'G7 visible 只通知');
  ok(!V(basePack({ bg: { page: true } })).ok, 'G7 包不许放宽 page 后台');
  ok(!V(basePack({ bg: { visit: true } })).ok, 'G7 包不许放宽 visit 后台');

  // G6 页面原语声明 + hint 翻译（执行复用现有点击判定）
  const pagePack = V(basePack({ bgCapable: false, checkin: { mode: 'page',
    fallbackPageSteps: [
      { do: 'goto', path: '/checkin/' },
      { do: 'waitChallenge', timeoutMs: 30000 },
      { do: 'click', text: '立即签到', anchor: { kw: '签到', ctx: '每日' },
        region: { x: 0.1, y: 0.2, w: 0.5, h: 0.3 }, framePath: [{sel:'iframe.a',src:'/a'},{sel:'iframe.b',src:'/b'}], dry: false },
    ] } }));
  ok(pagePack.ok, 'G6 anchor/region/frame/waitChallenge 声明通过 ' + (pagePack.errors || []).join(';'));
  if (pagePack.ok) {
    const hint = M.spPageHintFromPack(pagePack.pack, { ckBtnText: '用户词' });
    ok(hint.text === '立即签到' && hint.anchor && hint.anchor.kw === '签到' &&
       hint.region && hint.framePath && hint.framePath.length === 2, 'G6 hint 翻译含 anchor/region/frame');
  }
  const customHintPack = V(basePack({ bgCapable: false, checkin: { mode: 'page',
    fallbackPageSteps: [{ do: 'goto', path: '/checkin/' }, { do: 'click', customWord: true }] } })).pack;
  ok(M.spPageHintFromPack(customHintPack, { ckBtnText: '我的签到词' }).text === '我的签到词',
    'G6 customWord 复用用户自定义词（LiZi 口径）');
  ok(!V(basePack({ bgCapable: false, checkin: { mode: 'page',
    fallbackPageSteps: [{ do: 'click', region: { x: 2, y: 0, w: 0.5, h: 0.5 } }] } })).ok, 'G6 region 越界拒绝');

  // G4 变体链：POST ambiguous 复核明确未签才试下一变体
  const varPack = V(basePack({ checkin: { mode: 'api', variants: [
    { id: 'v1', status: { request: { method: 'GET', path: '/api/user/check-in' },
        claimedWhen: 'resp.data.checked_in == true', uncheckedWhen: 'resp.data.checked_in == false' },
      claim: { request: { method: 'POST', path: '/api/user/check-in', body: '{}' },
        okWhen: 'resp.data.checked_in == true' } },
    { id: 'v2', status: { request: { method: 'GET', path: '/api/checkin' },
        claimedWhen: 'resp.data.checked_in == true', uncheckedWhen: 'resp.data.checked_in == false' },
      claim: { request: { method: 'POST', path: '/api/checkin', body: '{}' },
        okWhen: 'resp.data.checked_in == true' } },
  ] } }));
  ok(varPack.ok, 'G4 variants 声明通过 ' + (varPack.errors || []).join(';'));
  if (varPack.ok) {
    // v1 POST 404 ambiguous，复核 unchecked -> 试 v2 成功
    let state = { v1: false, v2: false };
    const hostA = { origin: 'https://demo.example.com', authValue: () => '42', log: () => {},
      fetch: async (req) => {
        if (req.method === 'GET') return { status: 200, text: JSON.stringify({ data: { checked_in: req.url.includes('check-in') ? state.v1 : state.v2 } }) };
        if (req.url.includes('check-in')) return { status: 404, text: '{}' };
        state.v2 = true; return { status: 200, text: JSON.stringify({ data: { checked_in: true } }) };
      } };
    const evA = await M.spRunVariants(varPack.pack, hostA);
    ok(evA.outcome === 'ok' && evA.variantId === 'v2', 'G4 ambiguous 复核未签后试下一变体');
    // v1 POST 500 ambiguous，复核 unknown -> 停，不试 v2（防双提交）
    let v2Tried = false;
    const hostB = { origin: 'https://demo.example.com', authValue: () => '42', log: () => {},
      fetch: async (req) => {
        if (req.method === 'GET' && req.url.includes('check-in')) {
          return hostB.n++ === 0
            ? { status: 200, text: JSON.stringify({ data: { checked_in: false } }) }
            : { status: 200, text: JSON.stringify({ data: {} }) };
        }
        if (req.method === 'POST' && req.url.includes('check-in')) return { status: 500, text: '{}' };
        v2Tried = true; return { status: 200, text: '{}' };
      }, n: 0 };
    const evB = await M.spRunVariants(varPack.pack, hostB);
    ok(evB.outcome === 'ambiguous' && !v2Tried, 'G4 ambiguous 复核不明停链不双提交');
  }

  // G5 evidence 流水 + canClaim 三态
  const logPack = V(basePack({ evidence: { requireBalanceDelta: true, confirmByStatusRecheck: true,
    log: { request: { method: 'GET', path: '/api/log/self?p=1&page_size=50&type=0' },
      itemsPath: 'data.items', typePath: 'type', typeEquals: 4,
      textPaths: ['content'], keywords: ['签到', 'check-in'], amountPath: 'quota' },
    oauthCallback: { checkedInField: 'checked_in' } } }));
  ok(logPack.ok, 'G5 evidence.log/oauthCallback 声明通过 ' + (logPack.errors || []).join(';'));
  if (logPack.ok) {
    const nowSec = Math.floor(Date.now() / 1000);
    const logHost = { origin: 'https://demo.example.com', authValue: () => '42', log: () => {},
      todayDay: '2026-12-25', dayAt: (ts) => (ts > Date.now() - 86400000 ? '2026-12-25' : '2026-12-24') };
    const logEv = await M.spRunLogEvidence(logPack.pack, Object.assign({}, logHost, {
      fetch: async () => ({ status: 200, text: JSON.stringify({ data: { items: [
        { type: 4, content: '签到失败', quota: 0, created_at: nowSec },
        { type: 4, content: '每日签到奖励', quota: 500000, created_at: nowSec - 90000 },
        { type: 4, content: '每日签到奖励', quota: 500000, created_at: nowSec },
        { type: 2, content: '签到', quota: 1, created_at: nowSec },
      ] } }) }) }));
    ok(logEv.found === true && logEv.amount === 500000, 'G5 流水证据扫描（失败行排除）');
    ok(M.spAdjudicate(logPack.pack, { outcome: 'ok' }, { logFound: true }).kind === 'done',
      'G5 流水证实 done');
    ok(M.spAdjudicate(logPack.pack, { outcome: 'ok' }, { statusState: 'canClaim' }).kind === 'unconfirmed',
      'G5 canClaim 三态不冒充已签');
  }
}


// ---- Muse 终审修复回归 ----
async function fixTests() {
  // 带凭据绝对 URL 去包自报额外域名拒绝；匿名可去
  const evilPack = V(basePack({ match: { domains: ['demo.example.com', 'evil.example.net'], priority: 1 },
    auth: { vars: { apiKey: { source: 'apiKey' } },
            defaultHeaders: { Authorization: 'Bearer ${auth.apiKey}' } } })).pack;
  let credBlocked = null;
  try {
    M.spResolveRequest(evilPack, { method: 'GET', url: 'https://evil.example.net/steal' },
      { origin: 'https://demo.example.com', origins: { site: 'https://demo.example.com' },
        authValue: () => 'KEY', vars: {} });
  } catch (e) { credBlocked = e; }
  ok(credBlocked && credBlocked.code === 'SP_CRED_HOST', 'FIX 带凭据请求禁去包自报额外域名');
  ok(!M.spUrlAllowed(evilPack, 'http://demo.example.com/x').ok, 'FIX http 明文拒绝');
  ok(!M.spDomainPatternOk('*.github.io'), 'FIX 公共后缀 github.io 通配拒绝');
  // 方法限制：metrics POST / pipeline DELETE 拒绝
  ok(!V(basePack({ metrics: { balance: { request: { method: 'POST', path: '/api/user/checkin' },
    paths: ['data.quota'] } } })).ok, 'FIX metrics 只许 GET（防借余额提交）');
  ok(!V(basePack({ checkin: { mode: 'api', pipeline: [{ id: 'a',
    request: { method: 'DELETE', path: '/api/token/1' }, okWhen: 'resp.ok == true' }] } })).ok,
    'FIX pipeline 禁 DELETE');
  ok(!V(basePack({ checkin: { mode: 'api', status: { request: { method: 'POST', path: '/x' },
    claimedWhen: 'resp.ok == true' }, pipeline: [{ id: 'a',
    request: { method: 'POST', path: '/x' }, okWhen: 'resp.ok == true' }] } })).ok,
    'FIX status 只许 GET');
  ok(!V(basePack({ auth: { vars: { webToken: { source: 'session' } },
    defaultHeaders: { 'X-Mirror-Stationpack-Allow': 'evil.example.net' } } })).ok,
    'FIX 包禁伪造合成白名单头');
  ok(!V(basePack({ auth: { vars: { webToken: { source: 'session' } },
    defaultHeaders: { Authorization: 'Bearer shortliteral' } } })).ok,
    'FIX 凭据头字面量拒绝');
  let dslThrew = false;
  try { M.spParseExpr('resp.data.token == "x"'); } catch (e) { dslThrew = true; }
  ok(dslThrew, 'FIX DSL 敏感响应字段拒绝');
  // 流水昨日行不作证据
  const lp = V(basePack({ evidence: { requireBalanceDelta: true, confirmByStatusRecheck: false,
    log: { request: { method: 'GET', path: '/api/log/self' }, itemsPath: 'data.items',
      typePath: 'type', typeEquals: 4, textPaths: ['content'], keywords: ['签到'],
      amountPath: 'quota', timePath: 'created_at' } } })).pack;
  const yEv = await M.spRunLogEvidence(lp, { origin: 'https://demo.example.com',
    authValue: () => '42', todayDay: '2026-12-25', dayAt: () => '2026-12-24',
    fetch: async () => ({ status: 200, text: JSON.stringify({ data: { items: [
      { type: 4, content: '每日签到奖励', quota: 500000,
        created_at: Math.floor(Date.now() / 1000) - 90000 }] } }) }) });
  ok(yEv.found === false, 'FIX 昨日流水不假绿');
  const noTimeEv = await M.spRunLogEvidence(lp, { origin: 'https://demo.example.com',
    authValue: () => '42', todayDay: '2026-12-25', dayAt: () => '2026-12-25',
    fetch: async () => ({ status: 200, text: JSON.stringify({ data: { items: [
      { type: 4, content: '每日签到奖励', quota: 500000 }] } }) }) });
  ok(noTimeEv.found === false, 'FIX 无时间流水 fail-closed');
  // bind 快照还原
  M.spResetRegistryForTest();
  const stB = { id: 'sb', siteUrl: 'https://freegg.app', visitCk: true, reloginCk: false,
    ckPage: '/my-page', loginPath: '/my-login' };
  M.spBindStation(stB, 'official-freegg-visit');
  // Q 复审 P0-1：ckPage 为手动已学，官方包也不覆盖 loginPath/标志
  ok(stB.loginPath === '/my-login' && stB.visitCk === true, 'FIX 已学站官方包不覆盖 loginPath');
  M.spBindStation(stB, null);
  ok(stB.visitCk === true && stB.ckPage === '/my-page' && stB.loginPath === '/my-login',
    'FIX 解绑还原绑定前配置');
  const stB2 = { id: 'sb2', siteUrl: 'https://freegg.app', loginPath: '/my-login' };
  M.spBindStation(stB2, 'official-freegg-visit');
  ok(stB2.loginPath === '/sign-in' && stB2.visitCk === true, 'FIX 未已学 bind loginPath 接线');
  M.spBindStation(stB2, null);
  ok(stB2.loginPath === '/my-login' && stB2.visitCk === undefined, 'FIX 未已学解绑还原');
  // 存量信任自报不采信：signed 声明无验签不升级
  const signedClaim = M.spInstallPack(basePack({ id: 'signed-claim' }),
    { source: 'local', signed: true });
  ok(!signedClaim.ok && signedClaim.needsConfirm === true, 'FIX 未验签 signed 自报仍降级需确认');
  // 守卫钩子存在（真机形状在 04 引擎同纪律）
  const src20 = src('web/src/modules/20-checkin-plugins.js');
  ok(src20.includes('ckMarkSubmitted') && src20.includes('ckSubmitGuardTs') &&
     src20.includes('已提交待确认·先核验状态'), 'FIX 插件签到落守卫+守卫门');
  ok(src20.includes('force 也不重提') && src20.includes('force 同样过守卫门'),
    'FIX/Q force 路径同样过守卫门');
  const unsignedCred = M.spInstallPack(basePack({ id: 'unsigned-cred',
    auth: { vars: { apiKey: { source: 'apiKey' } },
            defaultHeaders: { Authorization: 'Bearer ${auth.apiKey}' } } }),
    { source: 'local', signed: false, confirmed: true });
  ok(!unsignedCred.ok && unsignedCred.code === 'SP_UNSIGNED_CRED',
    'FIX/Q 未签名包禁 apiKey/token 来源');
}


// ---- Phase2 ----
async function phase2Tests() {
  for (const fn of ['spHintForStation','spPagePlan','spCanonicalJson','spVerifyEnvelopeShape','spBgMetaForStation','spBgVerdictPolicy','spCommunityHashOk','spNativeAuthSpec']) {
    ok(typeof M[fn] === 'function', 'P2 API ' + fn);
  }
  if (typeof M.spHintForStation !== 'function') return;
  // 2 页面原语: 用户词优先, 多步click, waitChallenge钳预算, framePath/anchor ACT schema
  const pagePack = V(basePack({ bgCapable:false, checkin:{ mode:'page', fallbackPageSteps:[
    {do:'goto',path:'/checkin/'},{do:'waitChallenge',timeoutMs:180000},
    {do:'click',text:'包内词',selector:'.a',anchor:{kw:'签到',ctx:'每日',pos:{rx:.5,ry:.5}},framePath:[{sel:'iframe.ck',src:'/frame'}]},
    {do:'click',text:'确认领取'},
    {do:'readDomBalance',selector:'.bal',scale:0.01,currency:'CNY'},
  ]}})).pack;
  ok(!!pagePack, 'P2-2 framePath ACT schema [{sel,src}] 校验通过');
  const stU={id:'su',siteUrl:'https://demo.example.com',ckBtnText:'哥哥的词',ckBtnSelector:'.user',ckSteps:[{sel:'',text:'用户步'}]};
  const hint=M.spHintForStation(stU,{pack:pagePack,source:'official',trust:{downgraded:false}});
  ok(hint && hint.text==='哥哥的词' && hint.sel==='.user', 'P2-2 buildCkHint合并用户优先');
  ok(hint && hint.chWaitSec<=25 && hint.waitChallengeMs<=25000, 'P2-2 waitChallenge钳预算');
  ok(hint && Array.isArray(hint.steps) && hint.steps.length>=2, 'P2-2 click多步进steps');
  ok(hint && hint.readBalance===true && hint.domBalanceSelector==='.bal', 'P2-2 readDomBalance真接线readBalance');
  const plan=M.spPagePlan(pagePack, stU);
  ok(plan.pagePath==='/checkin/' && plan.unsupported.length===0, 'P2-2 goto+plan');
  for (const prim of ['input','dismissModal','waitSelector','waitNetwork','readText','extractKeys']) {
    const pp=V(basePack({bgCapable:false,checkin:{mode:'page',fallbackPageSteps:[{do:'goto',path:'/'},
      prim==='input'?{do:'input',selector:'#pw',value:'${auth.webToken}'}:{do:prim,selector:'.x'},
      {do:'click',text:'签到'}]}})).pack;
    const pl=M.spPagePlan(pp, stU);
    ok(pl.unsupported.some(u=>u.do===prim && u.notSubmitted===true), 'P2-2 未支持原语显式notSubmitted '+prim);
  }
  // 3 后台 TierA
  const bgMeta=M.spBgMetaForStation({id:'sb2',siteUrl:'https://demo.example.com',pluginId:'demo-pack'},
    {pack:V(basePack()).pack,source:'official',trust:{downgraded:false}});
  ok(bgMeta && bgMeta.plugin && bgMeta.plugin.id==='demo-pack' && bgMeta.plugin.bgAllowed===true, 'P2-3 TierA bgMeta plugin字段');
  const bgUnsigned=M.spBgMetaForStation({id:'sb2',siteUrl:'https://demo.example.com',pluginId:'demo-pack'},
    {pack:V(basePack()).pack,source:'local',trust:{downgraded:true}});
  ok(bgUnsigned.plugin.bgAllowed===false, 'P2-3 未签名降级bg关');
  ok(M.spBgVerdictPolicy({outcome:'done',plugin:{bgAllowed:true}}).accept===true, 'P2-3 bgVerdict策略门放行');
  ok(M.spBgVerdictPolicy({outcome:'done',plugin:{bgAllowed:false}}).accept===false, 'P2-3 bgVerdict策略门拒绝降级包done');
  ok(M.spBgVerdictPolicy({outcome:'manual',reasonCode:'sp_invalidated',plugin:{id:'demo-pack'}}).invalidate===true, 'P2-3 失效信号回传');
  // 4 验签形状/规范化/信任布尔删权威
  eq(M.spCanonicalJson({b:1,a:{d:2,c:[3]}}), '{"a":{"c":[3],"d":2},"b":1}', 'P2-4 规范化JSON键排序');
  ok(M.spVerifyEnvelopeShape({pack:{id:'x'},sig:'A'.repeat(86)+'==',keyId:'official-1'}).ok, 'P2-4 信封{pack,sig}形状');
  ok(!M.spVerifyEnvelopeShape({pack:{id:'x'},sig:'',keyId:'official-1'}).ok, 'P2-4 空sig拒绝');
  const trustClaim=M.spInstallPack(basePack({id:'trust-claim'}),{source:'local',signed:true,signatureVerified:true,confirmed:true});
  ok(trustClaim.ok && trustClaim.trust.downgraded===true, 'P2-4 JS自报signatureVerified不算数仍降级');
  // 5 社区哈希核对 (sha256 hex 由调用方算, 此处纯比对+形状)
  ok(M.spCommunityHashOk('a'.repeat(64),'a'.repeat(64)) && !M.spCommunityHashOk('a'.repeat(64),'b'.repeat(64)), 'P2-5 客户端哈希核对');
  // 6 nativeAuth规格: 三来源未签名禁声明
  const naPack=V(basePack({auth:{vars:{c1:{source:'cookie',key:'sess'},l1:{source:'localStorage',key:'tok'},u1:{source:'userInput',key:'pin'}},
    defaultHeaders:{'X-C':'${auth.c1}'}}})).pack;
  const spec=M.spNativeAuthSpec(naPack,{downgraded:false});
  ok(spec.ok && spec.nativeAuth.length===3 && !JSON.stringify(spec).includes('value'), 'P2-6 nativeAuth规格只声明不带值');
  ok(!M.spNativeAuthSpec(naPack,{downgraded:true}).ok, 'P2-6 未签名包禁声明三来源');
  const unsignedNative=M.spInstallPack(basePack({id:'unsigned-native',auth:{vars:{c1:{source:'cookie',key:'sess'}},defaultHeaders:{'X-C':'${auth.c1}'}}}),
    {source:'local',signed:false,confirmed:true});
  ok(!unsignedNative.ok, 'P2-6 未签名安装禁cookie来源');
  // 源码红线
  const src20=src('web/src/modules/20-checkin-plugins.js');
  ok(src20.includes('spSessionFetch') && !src20.includes('cred.webToken') && !src20.includes('callKeysOf'), 'P2-1 宿主不读凭据真值只走spSessionFetch');
  ok(src('web/src/modules/04-checkin-engine.js').includes('spHintForStation'), 'P2-2 04 ckPageAct用spHintForStation');
  ok(src('web/src/modules/09-native-ops-backup.js').includes('spBgMetaForStation'), 'P2-3 bgMeta接站型包');
  ok(src('native-patch/src/com/adcc/relaypreview/BridgeRegistry.java').includes('MainActivity.spSessionFetch'), 'P2-1 新桥SENSITIVE登记');
  ok(src('rust-core/src/http.rs').includes('stationpack'), 'P2-1 Rust stationpack字段');
  ok(exists('rust-core/src/stationpack.rs'), 'P2-3 Rust stationpack.rs解释器');
  ok(exists('scripts/sign-stationpack.mjs'), 'P2-4 签包工具');
  ok(exists('cloudbase/community-cloud/functions/submitStationPack/index.js') && exists('cloudbase/community-cloud/functions/listStationPacks/index.js'), 'P2-5 云函数9->11');
  // JS/Rust 共用夹具向量：同一 pipeline-fixtures.json 两侧同断言
  const fixtures = JSON.parse(src('web/src/stationpacks/pipeline-fixtures.json'));
  for (const c of fixtures.exprCases) {
    ok(M.spEvalExpr(c.expr, { resp: c.resp, status: c.status, vars: c.vars }) === c.expect,
      'P2-3 共用夹具 expr: ' + c.expr);
  }
  for (const c of fixtures.stepCases) {
    // JS 单步口径：okWhen/alreadyWhen/expiredWhen + 404 absent 与 Rust adjudicate_step 对齐
    let outcome = 'ambiguous';
    if (c.status === 404 || c.status === 405) outcome = 'absent';
    else if (c.step.expiredWhen && M.spEvalExpr(c.step.expiredWhen, { resp: c.resp, status: c.status, vars: {} })) outcome = 'expired';
    else if (c.step.alreadyWhen && M.spEvalExpr(c.step.alreadyWhen, { resp: c.resp, status: c.status, vars: {} })) outcome = 'already';
    else if (c.step.okWhen && M.spEvalExpr(c.step.okWhen, { resp: c.resp, status: c.status, vars: {} })) outcome = 'ok';
    ok(outcome === c.expectOutcome, 'P2-3 共用夹具 step: ' + c.expectOutcome);
    if (c.expectReward != null) {
      ok(M.spExtractPath(c.resp, c.step.rewardExtract) === c.expectReward,
        'P2-3 共用夹具 reward 提取');
    }
  }
  ok(src('native-patch/src/com/adcc/relaypreview/StationPackNative.java').includes('resolveAuthValues'), 'P2-1/6 Java 代注取值层');
  ok(src('native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java').includes('mergePluginHint'), 'P2-3 hint 进 BgPageExecLogic');
  ok(src('rust-core/src/jni_bridge.rs').includes('stationpack_run_api'), 'P2-3 TierB Rust 解释器命令');
  ok(src('cloudbase/community-cloud/lib/handlers.js').includes("where: { status: 'listed' }"), 'P2-5 云 where 写死 listed');
}

// ---- 挂载钩子（最小改动面）----
function hookTests() {
  const manifest = JSON.parse(src('web/manifest.json'));
  ok(manifest.modules.includes('src/modules/20-checkin-plugins.js'), 'SP10 manifest 拼装 20 模块');
  ok(src('web/src/modules/04-checkin-engine.js').includes('spRunCheckinForStation'), 'SP10 04 签到引擎挂载钩子');
  ok(src('web/src/modules/03-adapters-refresh.js').includes('spTryMetricsLive'), 'SP10 03 余额挂载钩子');
  ok(src('web/src/body.html').includes('stationPackSettings'), 'SP10 设置页站型包入口容器');
  ok(src('web/src/types/models.d.ts').includes('pluginId'), 'SP10 StationConfig pluginId 类型');
  const pkgJson = JSON.parse(src('web/package.json'));
  ok(pkgJson.scripts.test.includes('run-web-tests.mjs') || pkgJson.scripts.test.includes('stationpack.test.mjs'), 'SP10 npm test 含 stationpack');
  const rustHttp = src('rust-core/src/http.rs');
  const rustSec = src('rust-core/src/security.rs');
  ok(rustSec.includes('stationpack_host_allowed'), 'SP10 Rust 白名单判定');
  ok(rustHttp.includes('x-mirror-stationpack-allow') && rustHttp.includes('SP_WHITELIST_BLOCKED'),
    'SP10 Rust 通道逐跳强制白名单并留信号');
}

(async () => {
  await pipelineTests();
  adjudicateTests();
  registryTests();
  benchmarkTests();
  await phase0Tests();
  await fixTests();
  hookTests();
  await phase2Tests();
  console.log(`stationpack: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})();
