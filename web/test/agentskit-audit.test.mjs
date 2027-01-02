// AgentsKit 审计组B专项：网关画图已验证 / 手动协议未验证 / 详情徽章中性 /
// write-ahead 回执与锁 lost / 详情 0.5x 特异性与 ticker 死代码 / 文档 / 审计扩查。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const mod = (n) => fs.readFileSync(path.join(pkg, 'web/src/modules', n), 'utf8');
const src01 = mod('01-core-bridge-state.js'), src02 = mod('02-views-render.js');
const src04 = mod('04-checkin-engine.js'), src05 = mod('05-connectivity-probe.js');
const src06 = mod('06-relogin-daily.js'), src17 = mod('17-local-gateway.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

function extract(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(src); assert(m, '未找到 ' + name);
  let i = src.indexOf('{', m.index), depth = 0;
  let inStr = null, inLine = false, inBlock = false, esc = false, inRe = false, inCls = false, prev = '';
  for (; i < src.length; i++) {
    const c = src[i], nx = src[i + 1] || '';
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && nx === '/') { inBlock = false; i++; } continue; }
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === inStr) { inStr = null; prev = c; } continue; }
    if (inRe) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '[') inCls = true; else if (c === ']') inCls = false; else if (c === '/' && !inCls) { inRe = false; prev = '/'; } continue; }
    if (c === '/' && nx === '/') { inLine = true; i++; continue; }
    if (c === '/' && nx === '*') { inBlock = true; i++; continue; }
    if (c === '/' && (prev === '' || '=(:,!&|?{};+-*%<>~^'.includes(prev))) { inRe = true; inCls = false; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return src.slice(m.index, i + 1);
    if (!/\s/.test(c)) prev = c;
  }
  throw new Error('提取不完整 ' + name);
}
function load(src, names, globals) {
  const ctx = vm.createContext(Object.assign({ console, Promise, Date, Math, JSON, diagSwallow: () => {} }, globals || {}));
  vm.runInContext(names.map((x) => extract(src, x)).join('\n'), ctx);
  const out = {}; for (const x of names) out[x] = ctx[x]; return out;
}
const kindOf = (m) => ({ kind: /image/.test(m) ? 'image' : (/embed/.test(m) ? 'embedding' : 'chat') });

// ---- 1 网关 onlyVerified 画图候选 ----
function gwFixture(extra) {
  const st = Object.assign({ id: 's1', name: '生图站', activeAcctId: 'default', models: ['gpt-image-2'],
    accounts: [{ id: 'default', models: ['gpt-image-2'] }] }, extra || {});
  const g = { stations: [st], gwCfg: { onlyVerified: true }, drawModelHealth: {}, chatModelHealth: {},
    ensureGwInit: () => {}, syncActiveToAccount: () => {}, ensureAccounts: (s) => s.accounts,
    effApiBase: () => 'https://x.example/v1', getMergedStationCustomHeaders: () => ({}),
    acctKeyOf: (s, a) => s.id, getCredReadOnly: () => ({ keys: ['k'] }), stationNoKeyAllowed: () => false,
    callKeysOf: () => ['k'], connSummaryFor: () => null, modelKindOf: kindOf,
    isDrawingCapableModel: (m) => /image/.test(m), orderGatewayKeys: () => ['k'], pickBestGatewayKey: () => 'k', isNoKeySentinel: () => false,
    stationCostTierOf: () => 1, normalizeKnownClientUa: (u) => u, gwSlugOf: () => 's1',
    gatewayAllowPrivate: () => false, isAcctUsageDisabled: () => false, isAcctBanned: () => false, gwRuntime: {}, saveChatHealthStore: () => {}, _gwScheduleVerifySave: () => {} };
  const fns = load(src17, ['_gwRenewVerifyMapFromLive', '_gwRecordLiveModelOk', 'buildGatewayRoutesPayload', 'applyGwStationStatsWriteback'], g);
  return { st, g, fns };
}
{
  let f = gwFixture(); ok(f.fns.buildGatewayRoutesPayload().length === 0, 'onlyVerified 无验证画图不导出');
  f = gwFixture(); f.g.drawModelHealth['s1::default::gpt-image-2'] = { ok: true, at: Date.now() };
  let r = f.fns.buildGatewayRoutesPayload();
  ok(r.length === 1 && r[0].models.includes('gpt-image-2') && r[0].okModels.includes('gpt-image-2'), 'drawModelHealth.ok 纳入画图已验证');
  f = gwFixture({ _gwStat: { okReq: 1, lastStatus: 200, lastModel: 'gpt-image-2' } });
  ok(f.fns.buildGatewayRoutesPayload().length === 1, '网关生图成功记录纳入已验证');
  f = gwFixture({ _gwStat: { okReq: 1, lastStatus: 500, lastModel: 'gpt-image-2' } });
  ok(f.fns.buildGatewayRoutesPayload().length === 0, '网关最近失败不冒充已验证');
  f = gwFixture(); f.g.drawModelHealth['s1::default::gpt-image-2'] = { ok: false, at: Date.now() };
  ok(f.fns.buildGatewayRoutesPayload().length === 0, 'drawModelHealth 失败不导出');
  f = gwFixture();
  f.fns.applyGwStationStatsWriteback({ s1: { totalReq: 1, okReq: 1, lastStatus: 200, lastModel: 'gpt-image-2', lastAt: Date.now() } });
  ok(f.g.drawModelHealth['s1::default::gpt-image-2']?.ok === true && !f.g.chatModelHealth['s1::default::gpt-image-2'], '网关生图成功记 drawModelHealth 不记聊天健康');
  ok(src17.includes('在助手里成功画一次图即记为已验证'), '空态文案给出画图验证路径非死路');
}

// ---- 2 手动协议 / 聊天模型 / 无钥 pill ----
{
  const st = { id: 's1', models: ['gpt-image-2'], testModel: 'gpt-image-2' };
  const g = { PROTO_SPECS: [{ id: '', short: '自动' }, { id: 'chat', short: 'Chat' }, { id: 'responses', short: 'Responses' }],
    modelKindOf: kindOf, isNonChatUtilityModel: () => false, probeAcctOf: () => ({}), probeSharedAllowed: () => true,
    byId: () => st, saveStations: () => {}, renderProtoSheet: () => {}, renderAll: () => {}, tipMsg: () => {} };
  const f = load(src05, ['protoShortName', 'probeProtoManualVerified', 'probeProtoSummaryText', '_isProtoChatModel', '_pickProtoTestModel', 'selectStationProto'], g);
  f.selectStationProto('s1', 'responses');
  ok(st.probeProtoManual === 'responses' && st.probeShapeSrc === 'manual', '手动只记手动来源');
  ok(f.probeProtoSummaryText(st).includes('手动锁定') && f.probeProtoSummaryText(st).includes('未验证'), 'UI 显示手动锁定未验证');
  ok(!f.probeProtoManualVerified(st), '手动不冒充命中');
  f.selectStationProto('s1', '');
  ok(st.probeProtoManual === null && st.probeShape === null && st.probeShapeSrc === null, '切自动清手动来源与手动 shape');
  st.probeShape = 'chat'; st.probeShapeSrc = 'probe';
  f.selectStationProto('s1', 'chat');
  ok(f.probeProtoManualVerified(st) && f.probeProtoSummaryText(st).includes('已验证'), '同协议真命中手动锁定显示已验证');
  f.selectStationProto('s1', '');
  ok(st.probeShape === 'chat' && st.probeShapeSrc === 'probe', '切自动保留真命中');
  ok(f._pickProtoTestModel(st, 'chat', ['gpt-image-2', 'text-embedding-3'], '') === '', '无聊天模型不选画图/向量');
  ok(f._pickProtoTestModel(st, 'chat', ['gpt-image-2', 'gpt-4o-mini'], 'gpt-image-2') === 'gpt-4o-mini', '手动选非聊天被忽略只选聊天');
  ok(src05.includes('需登录/密钥') && src05.includes('无聊天模型 · 检测禁用') && src05.includes('手动锁定未验证'), '无钥 pill/无聊天禁用/未验证文案齐');
  ok(src01.includes("'probeShapeSrc'"), 'probeShapeSrc 进共享字段持久化');
}

// ---- 3 详情聚合徽章 ----
ok(src02.includes("var mdlPillCls = 'det-mdl-pill';") && src02.includes("' 个模型 · 未测'"), '未测默认中性徽章');
ok(!src02.includes("' 个可用'"), '不再默认绿可用');
ok(src02.includes("mdlPillTxt = _mTot + ' 个全通'") && src02.includes("' 个模型 · 探针通'"), '全通/探针通才 ok 文案保留');

// ---- 4 write-ahead 回执 + 锁 lost ----
ok((src06.match(/setCred\(st, \w+, \{[^}]*expectGen: refreshExpectGen \}\) === false/g) || []).length === 5, '06 五处 setCred 回执检查');
ok((src06.match(/保留 pending|保留待核/g) || []).length >= 5, 'false 即中止保留 pending 文案/路径');
ok(src06.includes('_lockLost()') && src06.includes('trySub2TokenRefresh(st, lockState)'), '刷新提交前查 lock lost');
ok(src01.includes('lockState.lost = true') && src01.includes('refreshLockRenewToken(lockKey, lockTok, 30000) === false'), '01 续租失败置 lost');
ok(src04.includes('ckLockState.lost = true') && src04.includes("kind: 'unconfirmed'"), '04 续租失败 lost 且结果降未确认');
ok(src01.includes('st._ckLockState.lost') && src01.includes('!(opts && opts.manual)'), '落戳提交前 lost 中止（手动除外）');
{
  // 行为：续租返回 false -> fn 内 lockState.lost 为真
  let renewCb = null;
  const g = { window: {}, sleepMs: () => Promise.resolve(), nativeRefreshLockKey: () => 'o|s1',
    setInterval: (cb) => { renewCb = cb; return 1; }, clearInterval: () => {} };
  g.window.MuseBridge = { refreshLockAcquireToken: () => 'tok', refreshLockReleaseToken: () => {},
    refreshLockRenewToken: () => false };
  g.MuseBridge = g.window.MuseBridge;
  const f = load(src01, ['withNativeRefreshLock'], g);
  let seenLost = null;
  const p = f.withNativeRefreshLock({ id: 's1' }, async (ls) => { renewCb(); seenLost = ls.lost; return 'x'; });
  const r = await p;
  ok(seenLost === true && r.lost === true, '续租 false 后提交点可见 lost');
}

// ---- 5 详情 0.5x 特异性 + ticker ----
{
  const css08 = fs.readFileSync(path.join(pkg, 'web/src/styles/08-consistency.css'), 'utf8');
  ok(css08.includes('html:not(.fx-simple) #detailHost.active') && css08.includes('--dur-detail-in: 800ms'), '08 层同级靠后 800ms');
  const all = ['01-core-bridge-state.js', '02-views-render.js', '08-theme-gestures-motion.js'].map(mod).join('')
    + fs.readFileSync(path.join(pkg, 'web/src/styles/06-demo-motion.css'), 'utf8');
  ok(!all.includes('ovActionTicker') && !mod('08-theme-gestures-motion.js').includes('.ov-ticker'), 'ticker 死代码三处+08 选择器已删');
}

// ---- 6 文档 ----
{
  const gw = fs.readFileSync(path.join(pkg, 'agents/skills/gateway-and-protocol/SKILL.md'), 'utf8');
  ok((gw.includes('定义在 `rust-core/src/gateway/http_framing.rs`') || gw.includes('定义在 `rust-core/src/gateway.rs`')) && !gw.includes('在 `rust-core/src/http.rs` 中始终使用 `read_line_bounded'), 'gateway 技能定位修正');
  const agents = fs.readFileSync(path.join(pkg, 'AGENTS.md'), 'utf8');
  ok(agents.includes('native-patch/src/com/adcc/relaypreview/') && !agents.includes('- `app/`'), 'AGENTS native-patch 路径');
  const drive = fs.readFileSync(path.join(pkg, 'agents/skills/drive-release-sync/SKILL.md'), 'utf8');
  ok(/^description:.*已停用/m.test(drive), 'drive 技能描述标已停用');
  const ui = fs.readFileSync(path.join(pkg, 'agents/skills/ui-and-motion/SKILL.md'), 'utf8');
  ok(ui.includes('家族分组') && ui.includes('不是分组标签'), '分组技能条款与家族分组实现一致');
}

// ---- 7 审计扩查 ----
{
  const audit = fs.readFileSync(path.join(pkg, 'scripts/impeccable-ui-audit.py'), 'utf8');
  ok(audit.includes('_LAYOUT_TRANSITION_BASELINE') && audit.includes('grid-template-rows') && audit.includes('padding(?:-') && audit.includes('margin(?:-'), '审计扩查布局属性+例外清单');
  ok(audit.includes('Layout transition stock') && audit.includes('baseline'), '存量警告级明示、超基线失败');
}
console.log('agentskit-audit ' + n + '/' + n);
