// 镜站 v4.1.16「137项全修」Web JS 册行为测试：从真实模块源码提取命名函数实跑，
// 依赖用 stub 注入（只 stub 外部环境，不 stub 被测逻辑本身）。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'modules');
const cache = {};
function src(file) {
  if (!cache[file]) cache[file] = fs.readFileSync(path.join(root, file), 'utf8');
  return cache[file];
}
// 提取 `function name(...) { ... }` 全文（括号平衡，跳过字符串/注释/正则粗略处理）
function extract(file, name) {
  const text = src(file);
  const re = new RegExp('function\\s+' + name + '\\s*\\(');
  const m = re.exec(text);
  if (!m) throw new Error('未找到函数 ' + name + ' @ ' + file);
  let i = text.indexOf('{', m.index);
  let depth = 0, start = m.index;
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
  const ctx = vm.createContext(Object.assign({ console, setTimeout, clearTimeout, Promise, Date, Math, JSON, URL, diagSwallow: () => {} }, globals || {}));
  vm.runInContext(code, ctx);
  const out = {};
  for (const n of names) out[n] = ctx[n];
  return out;
}

let pass = 0, fail = 0;
const failures = [];
function ok(cond, label) {
  if (cond) { pass++; } else { fail++; failures.push(label); console.log('FAIL', label); }
}
function eq(a, b, label) { ok(JSON.stringify(a) === JSON.stringify(b), label + ' got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b)); }

const M01 = '01-core-bridge-state.js', M03 = '03-adapters-refresh.js', M04 = '04-checkin-engine.js',
  M09 = '09-native-ops-backup.js', M10 = '10-chat-core-sandbox.js', M11 = '11-chat-connectors-files.js',
  M12 = '12-chat-tools-executor.js', M14 = '14-chat-canvas-pk-voice.js', M17 = '17-local-gateway.js',
  M19 = '19-community.js';

// ---- W13 hasAnyAuth：token/cookie/refresh 任一有效即真，纯 cookie 认标志，api key 不算 web 会话
{
  const { hasAnyAuth } = load(M01, ['hasAnyAuth'], { hasNativeOriginCookies: () => false });
  ok(hasAnyAuth(null, { sessionOk: true }) === true, 'W13 sessionOk');
  ok(hasAnyAuth(null, { webToken: 't' }) === true, 'W13 webToken');
  ok(hasAnyAuth(null, { webRefresh: 'r' }) === true, 'W13 webRefresh');
  ok(hasAnyAuth(null, { webHasCookie: true }) === true, 'W13 纯cookie标志');
  ok(hasAnyAuth(null, { webSid: 's' }) === true, 'W13 webSid');
  ok(hasAnyAuth(null, { token: 'api-key', keys: ['k'] }) === false, 'W13 api key不算web会话');
  ok(hasAnyAuth(null, {}) === false, 'W13 空凭据');
  ok(hasAnyAuth({ siteUrl: 'https://a.example' }, {}) === false, 'W13 无原生cookie');
  const withCookie = load(M01, ['hasAnyAuth'], { hasNativeOriginCookies: () => true });
  ok(withCookie.hasAnyAuth({ siteUrl: 'https://a.example' }, {}) === true, 'W13 原生cookie存在');
}

// ---- W01 copyTextUnified：桥优先、clipboard 超时、execCommand 兜底、全失败返回 false
{
  const never = () => new Promise(() => {});
  let bridgeCalls = 0;
  const env1 = load(M01, ['parseBridgeReceipt', 'bridgeReceiptState', 'copyTextUnified'], {
    MuseBridge: { copyToClipboard: (t) => { bridgeCalls++; return t === 'x' ? '{"ok":true,"state":"confirmed"}' : '{"ok":false,"state":"failed","error":"app_locked"}'; } },
    navigator: { clipboard: { writeText: never } }, document: null, window: {},
  });
  ok(await env1.copyTextUnified('x') === true && bridgeCalls === 1, 'W01 原生桥成功即返回');
  const env2 = load(M01, ['parseBridgeReceipt', 'bridgeReceiptState', 'copyTextUnified'], {
    MuseBridge: { copyToClipboard: () => '{"ok":false,"state":"failed","error":"app_locked"}' },
    navigator: { clipboard: { writeText: async () => {} } }, document: null, window: {},
  });
  ok(await env2.copyTextUnified('x') === true, 'W01 桥失败降级clipboard');
  const env3 = load(M01, ['parseBridgeReceipt', 'bridgeReceiptState', 'copyTextUnified'], {
    MuseBridge: null,
    navigator: { clipboard: { writeText: never } },
    document: {
      createElement: () => ({ style: {}, setAttribute() {}, select() {}, value: '' }),
      body: { appendChild() {}, removeChild() {} },
      execCommand: () => true,
    },
    window: {},
  });
  const t0 = Date.now();
  ok(await env3.copyTextUnified('x') === true, 'W01 clipboard挂死超时后execCommand兜底');
  ok(Date.now() - t0 < 3000, 'W01 超时有界');
  const env4 = load(M01, ['parseBridgeReceipt', 'bridgeReceiptState', 'copyTextUnified'], {
    MuseBridge: { copyToClipboard: () => { throw new Error('x'); } },
    navigator: {}, document: null, window: {},
  });
  ok(await env4.copyTextUnified('x') === false, 'W01 全失败返回false不明示成功');
}

// ---- W18/CR-1 bridgeCallReceipt：Java JSON三态串 confirmed=ok failed/抛错/缺失=fail unconfirmed/undefined=unconfirmed，bool兼容
{
  const { bridgeCallReceipt } = load(M01, ['parseBridgeReceipt', 'bridgeReceiptState', 'bridgeCallReceiptEx', 'bridgeCallReceipt'], {
    MuseBridge: { a: () => '{"ok":true,"state":"confirmed"}', b: () => '{"ok":false,"state":"failed","error":"app_locked"}', c: () => undefined, d: () => { throw new Error('x'); }, e: () => true, f: () => '{"ok":false,"state":"unconfirmed","error":"biometric_pending"}' },
    window: {},
  });
  eq(bridgeCallReceipt('a', []), 'ok', 'W18 JSON confirmed=ok');
  eq(bridgeCallReceipt('e', []), 'ok', 'W18 bool true兼容');
  eq(bridgeCallReceipt('f', []), 'unconfirmed', 'W18 JSON unconfirmed');
  eq(bridgeCallReceipt('b', []), 'fail', 'W18 JSON failed=fail');
  eq(bridgeCallReceipt('c', []), 'unconfirmed', 'W18 undefined=unconfirmed');
  eq(bridgeCallReceipt('d', []), 'fail', 'W18 抛错=fail');
  eq(bridgeCallReceipt('nope', []), 'fail', 'W18 桥缺失=fail');
}

// ---- W11 clearWebStoragePayload：单一入口 payload，LS+SS 同等 preserve
{
  const _tk = [...src(M01).match(/var _WEB_TOKEN_KEYS = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  const { clearWebStoragePayload } = load(M01, ['clearWebStoragePayload'], { _WEB_TOKEN_KEYS: _tk });
  const p1 = clearWebStoragePayload({ shared: true, preserveRefresh: true });
  const m1 = Object.fromEntries(p1);
  ok(m1.__clearSess === '1' && m1.__preserveRefresh === '1', 'W11 shared+preserve标记');
  ok(m1.__clearSessionStorage === '1' && m1.__preserveSessionStorageTokens === '1', 'W11 SS同等preserve');
  ok(!('token' in m1), 'W11 shared+preserve不置空token键(INT-9对齐preserve表)');
  const m1b = Object.fromEntries(clearWebStoragePayload({ shared: true }));
  ok(_tk.every((k) => m1b[k] === ''), 'W11 shared非preserve逐键置空token表');
  const p2 = clearWebStoragePayload({});
  const m2 = Object.fromEntries(p2);
  ok(m2.__clearAll === '1' && m2.__clearSessionStorage === '1' && !('__preserveSessionStorageTokens' in m2), 'W11 整清含SS不清preserve');
  const srcAll = fs.readdirSync(root).map((f) => src(f)).join('\n');
  ok(!/function clearSharedWebStorageOnly/.test(srcAll), 'W11 双入口已删');
}

// ---- W47 墓碑：旧代次带 auth 的写被拒，新代次/无 auth 放行
{
  const { credTombstoneReject } = load(M01, ['credTombstoneReject'], {});
  ok(credTombstoneReject({ __authTombstoneGen: 5 }, { credGen: 3, webToken: 'old' }) === true, 'W47 旧代次auth写拒绝');
  ok(credTombstoneReject({ __authTombstoneGen: 5 }, { credGen: 6, webToken: 'new' }) === false, 'W47 新代次放行');
  ok(credTombstoneReject({ __authTombstoneGen: 5 }, { credGen: 3, note: 'x' }) === false, 'W47 无auth字段放行');
  ok(credTombstoneReject({}, { credGen: 3, webToken: 'x' }) === false, 'W47 无墓碑放行');
}

// ---- W31 diagSwallow 节流：同 tag+msg 窗口内只记一次，不同 tag 各记
{
  const seen = [];
  const { diagSwallow } = load('00-rust-core-runtime.js', ['diagSwallow'], {
    pushLocalDiag: (cat, target, status, msg) => seen.push(cat + '|' + target + '|' + msg),
  });
  diagSwallow('a.js:1', new Error('boom'));
  diagSwallow('a.js:1', new Error('boom'));
  diagSwallow('b.js:2', new Error('boom'));
  eq(seen.length, 2, 'W31 节流去重');
  const srcAll = fs.readdirSync(root).filter((f) => f.endsWith('.js')).map((f) => src(f)).join('\n');
  const empty = (srcAll.match(/catch\s*(\([^)]*\))?\s*\{\s*\}/g) || []).length;
  ok(empty === 0, 'W31 空catch清零 got=' + empty);
}

// ---- W05 gatewayAllowPrivate：只认显式 opt-in，内网 host 本身不自授权
{
  const { gatewayAllowPrivate } = load(M17, ['gatewayAllowPrivate'], {});
  ok(gatewayAllowPrivate({ siteUrl: 'http://192.168.1.5:3000' }) === false, 'W05 内网host不自授权');
  ok(gatewayAllowPrivate({ siteUrl: 'http://192.168.1.5:3000', allowPrivateHost: true }) === true, 'W05 显式开启才放行');
  ok(gatewayAllowPrivate({ allowPrivateHost: 'yes' }) === false, 'W05 非true不放行');
}

// ---- W06 connOriginNeedsConfirm
{
  const { connOriginNeedsConfirm } = load(M11, ['connOriginNeedsConfirm'], {});
  ok(connOriginNeedsConfirm('custom', null, 'https://git.example.com') === true, 'W06 首次保存须确认');
  ok(connOriginNeedsConfirm('custom', { boundOrigin: 'https://git.example.com' }, 'https://git.example.com') === false, 'W06 同origin已绑定免确认');
  ok(connOriginNeedsConfirm('custom', { boundOrigin: 'https://a.example.com' }, 'https://b.example.com') === true, 'W06 换origin须确认');
  ok(connOriginNeedsConfirm('github', null, 'https://github.com') === false, 'W06 固定origin免确认');
  ok(connOriginNeedsConfirm('gitea', null, 'https://gitea.example.com') === true, 'W06 gitea任意origin须确认');
}

// ---- W25 snippetHasDetail：长空泛判无细节，短而具体判有细节
{
  const { snippetHasDetail } = load(M12, ['snippetHasDetail'], {});
  const longVague = '这款产品非常值得关注，功能丰富体验出色，很多用户都给出了积极评价，整体表现令人满意，值得深入了解和尝试，相信会带来不错的使用感受。'.repeat(4);
  ok(snippetHasDetail(longVague, 'RTX 5070 价格 功耗', '显卡评测') === false, 'W25 长空泛无细节');
  ok(snippetHasDetail('RTX 5070 售价 4599 元，功耗 250W，显存 12GB。', 'RTX 5070 价格 功耗', '显卡') === true, 'W25 短具体有细节');
  ok(snippetHasDetail('明天多云转晴，气温 18 到 26 度，南风 3 级。', '明天天气气温', '天气') === true, 'W25 天气强信号');
  ok(snippetHasDetail('', 'q', 't') === false, 'W25 空摘要');
}

// ---- W26 占位符随机 token + 预清洗
{
  const { mdStashCreate } = load(M11, ['mdStashCreate'], {});
  const a = mdStashCreate(), b = mdStashCreate();
  ok(a.token !== b.token && a.token.length >= 8, 'W26 token随机');
  const evil = '正文 \x00MD0\x00 与 \x00' + a.token + '0\x00 伪造';
  const cleaned = a.clean(evil);
  ok(cleaned.indexOf('\x00') < 0, 'W26 预清洗NUL');
  const ph = a.stash('<code>x</code>');
  ok(a.restore('前' + ph + '后') === '前<code>x</code>后', 'W26 stash还原');
  ok(a.restore(cleaned).indexOf('<code>') < 0, 'W26 伪造占位符不还原');
}

// ---- W28 drawTerminalKind
{
  const { drawTerminalKind } = load(M14, ['drawTerminalKind'], {});
  eq(drawTerminalKind(401, 'unauthorized'), 'auth', 'W28 401终局');
  eq(drawTerminalKind(403, 'forbidden'), 'auth', 'W28 403终局');
  eq(drawTerminalKind(404, 'model not found'), 'notfound', 'W28 普通404停候选');
  eq(drawTerminalKind(404, 'endpoint not supported: /v1/images'), null, 'W28 protocolUnsupported的404换协议不终局');
  eq(drawTerminalKind(500, 'server error'), null, 'W28 500不终局');
  eq(drawTerminalKind(0, 'network timeout'), null, 'W28 网络错误不终局');
}

// ---- W35 ckModeOrder / W37 mergeCkStepsEdit / W38 inferCkApiCt / W41 shouldWaitCkDelay
{
  const { ckModeOrder } = load(M04, ['ckModeOrder'], {});
  eq(ckModeOrder({ hasPage: true, hasApi: true }), ['page', 'api'], 'W35 有页面配置页面优先');
  eq(ckModeOrder({ hasPage: false, hasApi: true }), ['api'], 'W35 纯ckApi不变');
  eq(ckModeOrder({ hasPage: true, hasApi: false }), ['page'], 'W35 纯页面');
  const { mergeCkStepsEdit } = load(M03, ['mergeCkStepsEdit', 'parseCkStepsInput'], { normalizeCkSteps: (s) => s, isCssSelectorToken: (t) => /^[#.]/.test(t), HTML_TAG_RE: /^</ });
  const oldSteps = [
    { text: '签到', sel: '#a', kw: '每日', ctx: '顶部', pos: 1 },
    { text: '领取', sel: '#b', kw: '奖励', ctx: '弹窗', pos: 2 },
  ];
  const merged = mergeCkStepsEdit(oldSteps, '签到\n领取奖励', '签到\n领取');
  ok(merged[0].kw === '每日' && merged[0].sel === '#a', 'W37 未改步保留锚点');
  ok(merged[1].text === '领取奖励', 'W37 改后文本生效');
  const { inferCkApiCt } = load(M04, ['inferCkApiCt'], {});
  eq(inferCkApiCt('a=1&b=2', null, 'application/json', '{"x":1}'), 'application/x-www-form-urlencoded', 'W38 form body不回落json');
  eq(inferCkApiCt('{"a":1}', null, 'application/x-www-form-urlencoded', 'a=1'), 'application/json', 'W38 json body判json');
  eq(inferCkApiCt('', null, 'application/x-www-form-urlencoded', ''), 'application/x-www-form-urlencoded', 'W38 空body保留旧ct');
  eq(inferCkApiCt('a=1', { 'Content-Type': 'text/plain' }, null, ''), 'text/plain', 'W38 headers优先');
  const { shouldWaitCkDelay } = load(M04, ['shouldWaitCkDelay'], {});
  ok(shouldWaitCkDelay({ ckDelaySec: 5 }, {}) === true, 'W41 单独设等待能触发');
  ok(shouldWaitCkDelay({}, {}) === false, 'W41 未设不等待');
  ok(shouldWaitCkDelay({ ckDelaySec: 5 }, { manual: true }) === false, 'W41 手动不等待');
}

// ---- W56 catchupCheckinDecision
{
  const { catchupCheckinDecision } = load(M03, ['catchupCheckinDecision'], {});
  const base = { wasExpiredOrTodo: true, checkedToday: false, disabled: false, inFlight: false, lastDay: '', today: '2026-12-24' };
  ok(catchupCheckinDecision(base) === true, 'W56 expired待签补签');
  ok(catchupCheckinDecision({ ...base, checkedToday: true }) === false, 'W56 今日已签不补');
  ok(catchupCheckinDecision({ ...base, inFlight: true }) === false, 'W56 防重入');
  ok(catchupCheckinDecision({ ...base, lastDay: '2026-12-24' }) === false, 'W56 当日只补一次');
  ok(catchupCheckinDecision({ ...base, wasExpiredOrTodo: false }) === false, 'W56 非expired/待签不补');
}

// ---- W16/W39/W57 bgReasonApply：代次守卫、跨日清、manualRelogin 清除、done 清
{
  const { bgReasonApply } = load(M09, ['bgReasonApply'], {});
  const acct = { bgGenApplied: 10, bgReasonCode: 'old', bgReasonDay: '2026-12-24' };
  ok(bgReasonApply(acct, { gen: 9, reasonCode: 'stale' }, '2026-12-24') === false && acct.bgReasonCode === 'old', 'W57 旧代次不盖新状态');
  ok(bgReasonApply(acct, { gen: 11, reasonCode: 'waf', manualReloginRequired: true, expiredAt: 123 }, '2026-12-24') === true
    && acct.bgReasonCode === 'waf' && acct.manualReloginRequired === true && acct.expiredAt === 123, 'W16 消费reasonCode/manual/expiredAt');
  ok(bgReasonApply(acct, { gen: 12, manualReloginRequired: false }, '2026-12-24') === true && !acct.manualReloginRequired, 'W39 manual显式false清除');
  const acct2 = { bgReasonCode: 'waf', bgReasonAt: 1, bgReasonDay: '2026-12-23' };
  bgReasonApply(acct2, {}, '2026-12-24');
  ok(!acct2.bgReasonCode && !acct2.bgReasonAt, 'W16 跨日清旧原因码');
  const acct3 = { bgReasonCode: 'waf', bgReasonAt: 1, bgReasonDay: '2026-12-24' };
  bgReasonApply(acct3, { checkinDone: true }, '2026-12-24');
  ok(!acct3.bgReasonCode && !acct3.bgReasonAt, 'W16 done清原因码含At');
}

// ---- W27 kbViewportStep：旋转/分屏基线重算
{
  const { kbViewportStep } = load(M10, ['kbViewportStep'], {});
  let s = { baseH: 800, baseW: 400 };
  let r = kbViewportStep(s, { innerH: 800, innerW: 400, vvH: 500, typing: true });
  ok(r.keyboardClosed === false && r.state.baseH === 800, 'W27 键盘弹起不误判关闭');
  r = kbViewportStep(r.state, { innerH: 800, innerW: 400, vvH: 790, typing: true });
  ok(r.keyboardClosed === true, 'W27 键盘收起判定');
  // 旋转到横屏：宽高互换，基线必须重算而非只增
  r = kbViewportStep({ baseH: 800, baseW: 400 }, { innerH: 400, innerW: 800, vvH: 400, typing: true });
  ok(r.state.baseH === 400 && r.keyboardClosed === true, 'W27 旋转基线重算');
  // 分屏变窄
  r = kbViewportStep({ baseH: 800, baseW: 400 }, { innerH: 500, innerW: 400, vvH: 500, typing: false });
  ok(r.state.baseH === 500, 'W27 分屏基线重算');
}

// ---- W49/W50/W51/W23 社区纯函数
{
  const { communityRegisterUrlInfo, communityDisplayName, registerClickIdempotencyKey, communityPageInfo } =
    load(M19, ['communityRegisterUrlInfo', 'communityDisplayName', 'registerClickIdempotencyKey', 'communityPageInfo'], {});
  eq(communityRegisterUrlInfo({ registerUrl: 'https://a.example/reg', url: 'https://a.example' }),
    { url: 'https://a.example/reg', guessed: false }, 'W50 用云端registerUrl');
  eq(communityRegisterUrlInfo({ url: 'https://a.example/path' }),
    { url: 'https://a.example/register', guessed: true }, 'W50 合成标注推测');
  eq(communityRegisterUrlInfo({ registerEnabled: false, url: 'https://a.example' }),
    { url: '', guessed: false }, 'W50 关闭注册无链接');
  eq(communityDisplayName({ name: '投稿名', officialName: '官方名' }), { title: '官方名', sub: '投稿名' }, 'W50 官方名主标题投稿名副标题');
  eq(communityDisplayName({ name: '只有投稿名' }), { title: '只有投稿名', sub: '' }, 'W50 无官方名回落');
  ok(/^[A-Za-z0-9_-]{8,80}$/.test(registerClickIdempotencyKey('dev1', 'station', 's9')), 'W51 幂等键过云端校验');
  eq(registerClickIdempotencyKey('dev1', 'station', 's9'), registerClickIdempotencyKey('dev1', 'station', 's9'), 'W51 幂等键稳定');
  eq(communityPageInfo({ items: new Array(100), total: 250 }, 100, 100), { total: 250, hasMore: true }, 'W23 total判hasMore');
  eq(communityPageInfo({ items: new Array(30) }, 30, 100), { total: 30, hasMore: false }, 'W23 不满页无更多');
  eq(communityPageInfo({ items: new Array(100) }, 100, 100), { total: null, hasMore: true }, 'W23 满页推断hasMore');
  const src19 = src(M19);
  ok(!/dev-anon/.test(src19), 'W49 永不回落dev-anon');
}

// ---- W30 backdrop-filter 数量（标准属性，不含 -webkit- 前缀重复）
{
  const stylesDir = path.join(root, '..', 'styles');
  let std = 0, webkit = 0, bytes = 0;
  for (const f of fs.readdirSync(stylesDir)) {
    const t = fs.readFileSync(path.join(stylesDir, f), 'utf8');
    bytes += Buffer.byteLength(t);
    std += (t.match(/(^|[^-])backdrop-filter\s*:/g) || []).length;
    webkit += (t.match(/-webkit-backdrop-filter\s*:/g) || []).length;
  }
  console.log('W30 backdrop 标准=' + std + ' webkit前缀=' + webkit + ' styles字节=' + bytes);
  ok(webkit === 0, 'W30 去掉-webkit-重复声明');
}

// ---- 留存修复轮 JS 切片（2026-12-24）：批量分母/假绿/visit/文案/字段残余/P1/P2/动画
{
  const M02 = '02-views-render.js';
  const bodyHtml = fs.readFileSync(path.join(root, '..', 'body.html'), 'utf8');
  const css08 = fs.readFileSync(path.join(root, '..', 'styles', '08-consistency.css'), 'utf8');
  const src01 = src(M01), src02 = src(M02), src03 = src(M03), src04 = src(M04), src09 = src(M09);

  // 1. 四套分母同一 eligible 口径：ckBatchEligible = acctCheckinEligible && !banned
  const eligEnv = load(M01, ['isCheckinDisabled', 'acctCheckinEligible', 'ckBatchEligible'], {
    activeAcctOf: (st) => st.accounts[0],
    isAcctBanned: (st, a) => !!(a && a.acctStatus === 'banned'),
  });
  const stE = { id: 's1', accounts: [{ id: 'default', checkin: 'todo' }] };
  ok(eligEnv.ckBatchEligible(stE, { checkin: 'todo' }) === true, 'R1 todo可签');
  ok(eligEnv.ckBatchEligible(stE, { checkin: 'done' }) === true, 'R1 done可签(分母含已签)');
  ok(eligEnv.ckBatchEligible(stE, { checkin: 'pending' }) === false, 'R1 pending不可签不入批量');
  ok(eligEnv.ckBatchEligible(stE, { checkin: 'none' }) === false, 'R1 关签不入批量');
  ok(eligEnv.ckBatchEligible(stE, { checkin: 'todo', acctStatus: 'banned' }) === false, 'R1 封禁不入批量');
  ok(eligEnv.ckBatchEligible({ id: 's2', checkinDisabled: true, accounts: [{}] }, { checkin: 'todo' }) === false, 'R1 站级关签不入批量');
  // 签到指标/触发指标/批量任务/结果页全走 ckBatchEligible
  ok(/function aggregateCheckinMetrics[\s\S]{0,900}ckBatchEligible\(st, a\)/.test(src01), 'R1 签到指标用ckBatchEligible');
  ok(/function aggregateCheckinTriggerMetrics[\s\S]{0,700}ckBatchEligible\(st, a\)/.test(src01), 'R1 触发指标用ckBatchEligible');
  ok((src04.match(/ckBatchEligible\(r\.st, r\.acct\)/g) || []).length >= 4, 'R1 批量任务/模式单/状态检测/管理中心批量检测用ckBatchEligible');
  ok(/function renderCkList[\s\S]{0,600}ckBatchEligible\(r\.st, r\.acct\)/.test(src04), 'R1 结果页用ckBatchEligible');
  ok(!/ckEligibleN \|\| ckEnabledStN/.test(src02), 'R1 总览分母不回落enabledStN');
  ok(!/aggCk\.elig \|\| aggCk\.enabledAcctTotal/.test(src02), 'R1 账本分母不回落enabledAcctTotal');

  // 2. 检测假绿：管理中心按 unverifiedLive 口径
  const { ckDiagVerified } = load(M04, ['ckDiagVerified'], {});
  ok(ckDiagVerified({ ok: true }) === true, 'R2 实测ok计可触发');
  ok(ckDiagVerified({ ok: true, unverifiedLive: true }) === false, 'R2 未实测不计可触发');
  ok(ckDiagVerified({ ok: false }) === false && ckDiagVerified(null) === false, 'R2 失败/空不计');
  ok(!/if \(diag && diag\.ok\) okTrigN\+\+/.test(src04), 'R2 管理中心入口不按diag.ok计数');
  ok(!/if \(diag && diag\.ok\) okCnt\+\+/.test(src04), 'R2 管理中心批量不按diag.ok计数');

  // 3. visit token / 不压页面 / 单签顺序
  const { visitAuthHeaders } = load(M04, ['visitAuthHeaders'], { stationFamily: () => 'newapi' });
  eq(visitAuthHeaders({ veloera: false }, { webToken: 'tok1', webUserId: 7 }),
    { Authorization: 'Bearer tok1', 'New-Api-User': '7' }, 'R3 visit带webToken+用户ID头');
  eq(visitAuthHeaders({}, { webAccessToken: 'at1' }), { Authorization: 'Bearer at1' }, 'R3 visit带webAccessToken');
  eq(visitAuthHeaders({}, {}), {}, 'R3 无token不带头');
  ok((src04.match(/headers: visitAuthHeaders\(st, getCred\(st\) \|\| \{\}\)/g) || []).length >= 2, 'R3 visit两阶段GET都带token(重登后重读凭据)');
  ok(/headers: visitAuthHeaders\(st, cred\)/.test(src04), 'R3 visit检测GET带token');
  ok(!/customPageFirst = !!\(!isVisitCk\(st\)/.test(src04), 'R3 visit不压页面类(自动签)');
  ok(/isVisitCk\(vstC\) && !isReloginCk\(vstC\) && !hasCustomCheckinPage\(vstC\)/.test(src04), 'R3 单签首登顺序与自动签一致(relogin/页面优先)');

  // 4. 过期文案
  ok(!/仅前台/.test(bodyHtml), 'R4 body.html无仅前台过期文案');
  ok(!/仅前台|极速接口签到/.test(src04), 'R4 JS无仅前台/极速接口过期文案');
  ok(/后台离屏/.test(bodyHtml) && /后台离屏/.test(src04), 'R4 明示后台离屏真执行');

  // 5. ckSteps 重排+改字锚点不错位
  const { mergeCkStepsEdit } = load(M03, ['mergeCkStepsEdit', 'parseCkStepsInput'], { normalizeCkSteps: (s) => s, isCssSelectorToken: (t) => /^[#.]/.test(t), HTML_TAG_RE: /^</ });
  const old2 = [
    { text: '菜单', sel: '#a', kw: 'kwA', ctx: 'ctxA', pos: { rx: .1, ry: .1 } },
    { text: '领取', sel: '#b', kw: 'kwB', ctx: 'ctxB', pos: { rx: .2, ry: .2 } },
  ];
  const reord = mergeCkStepsEdit(old2, '领取\n菜单改名', '菜单 → 领取');
  ok(reord[0].kw === 'kwB', 'R5 重排后领取保留自己锚点');
  ok(!reord[1].kw && !reord[1].ctx, 'R5 重排+改字不把旧锚点带到错步');
  const ins = mergeCkStepsEdit(old2, '新步\n菜单\n领取', '菜单 → 领取');
  ok(!ins[0].kw && ins[1].kw === 'kwA' && ins[2].kw === 'kwB', 'R5 插入新步不串锚点');
  const ren = mergeCkStepsEdit(old2, '菜单\n领取奖励', '菜单 → 领取');
  ok(ren[1].kw === 'kwB', 'R5 同序改字仍按位置携带锚点(W37不回退)');
  ok(/anchorClearedNote/.test(src04), 'R5 ckBtnAnchor改文字清ctx保存有提示');
  // ckApi legacy 跨站：检测与执行拦截一致
  ok(/跨站接口非手填模板，执行时会拦截/.test(src04), 'R5 ckApi legacy跨站检测文案与执行拦截一致');
  // relogin 冲突动态警告 + 模式互斥
  const { ckModeConflictText } = load(M04, ['ckModeConflictText'], {});
  ok(/重登型优先级最高/.test(ckModeConflictText({ relogin: true, visit: true })), 'R5 relogin+visit冲突警告');
  ok(/重登型优先级最高/.test(ckModeConflictText({ relogin: true, visible: true })), 'R5 relogin+visible冲突警告');
  ok(/页面按钮\/接口优先于首登即领/.test(ckModeConflictText({ visit: true, hasPage: true })), 'R5 visit+页面顺序明示');
  eq(ckModeConflictText({ relogin: true }), '', 'R5 无冲突不警告');
  ok(/ckModeConflictText\(\{ relogin: isReloginCk\(st\)/.test(src04), 'R5 打开设置时已有冲突组合动态警告');
  // ckDelaySec 重登型等待 + 检测明示
  ok(/isReloginCk\(st\)\) \{\s*if \(shouldWaitCkDelay\(st, opts\)\) await ckDelayWait\(st, opts\);/.test(src04), 'R5 重登型签到前真等待');
  ok(/检测不实际等待/.test(src04), 'R5 检测等待明示不真等');
  // teach 覆盖/删 ckApi 提示
  ok(/_overwriteNote/.test(src03) && /已覆盖旧/.test(src03), 'R5 teach覆盖旧配置有提示');
  ok(/dropLearnedCkApiAfterChallenge/.test(src04) && /已移除自动记录的接口/.test(src04), 'R5 过验证删ckApi有提示');
  // SHARED_FIELDS 删除传播父站
  const commitEnv = load(M01, ['commitAcctRunner'], {
    byId: () => true, acctByIdExact: (st, id) => st.accounts[0], siteOrigin: () => 'https://a.example',
    saveStations: () => true, SHARED_FIELDS: ['ckApi', 'ckPage'], ACCT_FIELDS: ['state'],
  });
  const parent = { id: 's1', activeAcctId: 'default', accounts: [{ id: 'default', state: 'ok' }], ckApi: { url: 'x' }, ckPage: '/p', state: 'ok' };
  const runner = { _isRunner: true, _parentSt: parent, _acctRef: parent.accounts[0], _initOrigin: 'https://a.example',
    _initShared: { ckApi: parent.ckApi, ckPage: '/p' }, _initAcct: { state: 'ok' }, ckPage: '/p', state: 'ok' };
  commitEnv.commitAcctRunner(runner, {});
  ok(!('ckApi' in parent), 'R5 runner删共享字段传播到父站');
  const parent2 = { id: 's1', activeAcctId: 'default', accounts: [{ id: 'default', state: 'ok' }], ckApi: { url: 'new' }, state: 'ok' };
  const runner2 = { _isRunner: true, _parentSt: parent2, _acctRef: parent2.accounts[0], _initOrigin: 'https://a.example',
    _initShared: { ckApi: { url: 'old' } }, _initAcct: { state: 'ok' }, state: 'ok' };
  commitEnv.commitAcctRunner(runner2, {});
  ok(parent2.ckApi.url === 'new', 'R5 父站已改新值时runner删除不误删');

  // 6. P1-2 先探活再决定清
  const { loginCleanDecision } = load(M03, ['loginCleanDecision'], {});
  eq(loginCleanDecision({ clean: true, clearOAuth: false, hasAuth: true, probeOk: true }), 'keep', 'R6 探活有效不清站');
  eq(loginCleanDecision({ clean: true, clearOAuth: false, hasAuth: true, probeOk: false }), 'clean', 'R6 探活失效才清');
  eq(loginCleanDecision({ clean: true, clearOAuth: true, hasAuth: true, probeOk: true }), 'clean', 'R6 清第三方授权必须真清');
  eq(loginCleanDecision({ clean: true, clearOAuth: false, hasAuth: false, probeOk: null }), 'clean', 'R6 新账号无凭据直接清(防串号)');
  eq(loginCleanDecision({ clean: false, clearOAuth: false, hasAuth: true, probeOk: null }), 'keep', 'R6 默认不清');
  ok(/loginCleanDecision\(/.test(src03.split('function loginCleanDecision')[1] || ''), 'R6 doLoginInner接入探活决策');
  // P1-6 probe bearer 后补 sessionOk + hasCookie 收紧
  const applyEnv = load(M03, ['applyWebLoginResult'], {
    mergeUserByStation: {}, probeHitsByStation: {}, acctKeyOf: () => 'k1',
    extractUserIdentity: () => ({}), noteCheckinFromUser: () => {}, noteCheckinFromUserJson: () => {},
    stationFamily: () => 'newapi', markCheckinDone: () => {}, markCheckinWired: () => {},
    syncAcctLoginState: () => {}, clearRefresh403Cooldown: () => {}, clearNewApiRefreshCooldown: () => {},
    keysOf: () => [], keyMetaOf: () => [], keyOwnedByOtherStation: () => false, hasSameOriginPeer: () => false,
  });
  const credB = {};
  applyEnv.applyWebLoginResult({ id: 's1' }, credB, { ok: true, probe: { bearer: 'bearer-token-123' } }, {});
  ok(credB.webToken === 'bearer-token-123' && !credB.sessionOk && !credB._loginVerified, 'R6 单独的 bearer 不能充当网页登录成功证明');
  const credC = {};
  applyEnv.applyWebLoginResult({ id: 's1' }, credC, { ok: true, hasCookie: true, probe: { hasCookie: true } }, {});
  ok(credC.webHasCookie === true && !credC.sessionOk, 'R6 hasCookie未verified不落sessionOk');
  const credV = {};
  applyEnv.applyWebLoginResult({ id: 's1' }, credV, { ok: true, hasCookie: true, verified: true }, {});
  ok(credV.sessionOk === true, 'R6 verified落sessionOk');
  // P1-15 ckEligible=false 原因回传
  const { bgReasonApply } = load(M09, ['bgReasonApply'], {});
  const acct15 = {};
  bgReasonApply(acct15, { ckEligible: false, ckEligibleReason: 'no_login', at: 123 }, '2026-12-24');
  ok(acct15.bgReasonCode === 'no_login' && /不可签|未登录/.test(acct15.bgReasonText || ''), 'R6 ckEligible=false原因回传前台');
  const acct15b = {};
  bgReasonApply(acct15b, { ckEligible: false, at: 124 }, '2026-12-24');
  ok(!!acct15b.bgReasonCode, 'R6 ckEligible=false无原因码也合成原因');
  // P1-19 设置桥回执 false 前台提示
  const { metaSyncReceiptOk } = load(M09, ['metaSyncReceiptState', 'metaSyncReceiptOk'], {});
  ok(metaSyncReceiptOk(true) === true && metaSyncReceiptOk(undefined) === true, 'R6 设置桥回执ok/无回执兼容');
  ok(metaSyncReceiptOk(false) === false, 'R6 设置桥回执false判定');
  ok(metaSyncReceiptOk('{"ok":false,"state":"failed"}') === false, 'R6 设置桥JSON失败回执判定');
  ok(/notifySettingsBridgeFail/.test(src09), 'R6 设置桥失败前台提示(节流)');
  // P2 reset 文案一致 / expired 回写不盖新状态 / 冷却取舍注明
  ok(/已清除自定义签到配置/.test(src04) && /签到开关保持不变/.test(src04), 'R6 reset文案与保留项一致');
  const syncEnv = load(M01, ['syncAcctLoginState'], {
    activeAcctOf: () => null, todayStr: () => '2026-12-24', clearBanFields: () => {},
    getCred: () => ({}), setCred: () => {},
  });
  const stExp = { state: 'ok', loginCheck: { state: 'valid', at: 2000, text: '有效' } };
  syncEnv.syncAcctLoginState(stExp, 'expired', { at: 1000, skipCred: true });
  ok(stExp.state === 'ok' && stExp.loginCheck.state === 'valid', 'R6 旧expired回写不盖新valid状态');
  syncEnv.syncAcctLoginState(stExp, 'expired', { at: 3000, skipCred: true });
  ok(stExp.state === 'needlogin' && stExp.loginCheck.state === 'expired', 'R6 新expired正常回写');
  ok(/可点「立即重试」手动绕过冷却/.test(src04), 'R6 冷却文案注明手动可绕过(取舍保留)');

  // 7. fx-simple + 总览折叠可选(默认全展开)
  ok(/html\.fx-simple\s*\{[^}]*--dur-detail-in:\s*2[0-9]{2}ms/.test(css08), 'R7 fx-simple详情切入回简化时长');
  ok(!/#detailHost\.active,\s*\nhtml:not\(\.fx-simple\) #detailHost\.active/.test(css08), 'R7 详情选择器不再无条件慢放');
  const src08 = src('08-theme-gestures-motion.js');
  ok(src08.includes("host.classList.toggle('settled', i > 0)") && !src08.slice(src08.indexOf('function goPage(i)'),src08.indexOf("host.classList.toggle('settled', i > 0)")).includes('setTimeout('), 'R7 详情页立即切换并同步 settled');
  ok(/var ovExpanded = true;/.test(src01), 'R7 总览默认全展开(不改观感)');
  ok(/needFold = !manageMode && !isGroupedView && !hasSearchQ && matched\.length > VISIBLE_CAP/.test(src02), 'R7 总览折叠能力恢复(平铺/非搜索)');
  ok(/ov-fold-row/.test(src02) && /toggleOvFold\(\)/.test(src02), 'R7 折叠按钮恢复');
  ok(/shown = needFold && !ovExpanded \? matched\.slice\(0, VISIBLE_CAP\) : matched/.test(src02), 'R7 前五折叠可选');
}

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
if (fail) { console.log('失败项:\n' + failures.join('\n')); process.exit(1); }
