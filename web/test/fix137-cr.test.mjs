// 镜站 v4.1.16 终审 Critical 修复测试：桥 mock 一律用 Java 真实回执形状
// （JSON 三态串 {"ok":..,"state":"confirmed/failed/unconfirmed","error":..}），
// 不再用 bool mock 掩盖跨层错位（终审 IM-7）。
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
  let depth = 0; const start = text.slice(Math.max(0, m.index - 6), m.index) === 'async ' ? m.index - 6 : m.index;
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
const M01 = '01-core-bridge-state.js', M09 = '09-native-ops-backup.js', M10 = '10-chat-core-sandbox.js';
// Java 真实回执形状（MainActivity 各桥方法逐字）
const R_OK = '{"ok":true,"state":"confirmed"}';
const R_FAIL_LOCK = '{"ok":false,"state":"failed","error":"app_locked"}';
const R_UNCONF = '{"ok":false,"state":"unconfirmed","error":"biometric_pending"}';

// ---- CR-1 bridgeCallReceipt 解析 JSON 三态串 + bool 兼容
{
  const { bridgeCallReceipt, parseBridgeReceipt } = load(M01, ['parseBridgeReceipt', 'bridgeReceiptState', 'bridgeCallReceiptEx', 'bridgeCallReceipt'], {
    MuseBridge: {
      setShellPolicy: () => R_OK,
      setPhoneControlEnabled: () => R_FAIL_LOCK,
      wsSaveArchive: () => R_UNCONF,
      saveSearchApiKey: () => '{"ok":false,"state":"failed","error":"vault_write_failed"}',
      setWebUa: () => R_OK,
      setProxyMap: () => R_OK,
      legacyTrue: () => true,
      legacyFalse: () => false,
      legacyVoid: () => undefined,
      garbage: () => 'not-json',
      okNoState: () => '{"ok":true,"boundOrigin":"https://x.example"}',
      failNoState: () => '{"ok":false,"error":"app_locked_binding"}',
    },
    window: {},
  });
  eq(bridgeCallReceipt('setShellPolicy', [true, false]), 'ok', 'CR1 shell confirmed=ok');
  eq(bridgeCallReceipt('setPhoneControlEnabled', [true]), 'fail', 'CR1 phone app_locked=fail(触发回滚)');
  eq(bridgeCallReceipt('wsSaveArchive', ['w', '{}']), 'unconfirmed', 'CR1 archive unconfirmed');
  eq(bridgeCallReceipt('saveSearchApiKey', ['k']), 'fail', 'CR1 searchKey failed=fail');
  eq(bridgeCallReceipt('setWebUa', ['ua']), 'ok', 'CR1 webUa confirmed=ok');
  eq(bridgeCallReceipt('setProxyMap', ['{}']), 'ok', 'CR1 proxyMap confirmed=ok');
  eq(bridgeCallReceipt('legacyTrue', []), 'ok', 'CR1 bool true 兼容');
  eq(bridgeCallReceipt('legacyFalse', []), 'fail', 'CR1 bool false 兼容');
  eq(bridgeCallReceipt('legacyVoid', []), 'unconfirmed', 'CR1 void=unconfirmed');
  eq(bridgeCallReceipt('garbage', []), 'unconfirmed', 'CR1 非JSON串不假成功');
  eq(bridgeCallReceipt('okNoState', []), 'ok', 'CR1 ok无state=ok');
  eq(bridgeCallReceipt('failNoState', []), 'fail', 'CR1 ok=false无state=fail');
  eq(bridgeCallReceipt('missing', []), 'fail', 'CR1 桥缺失=fail');
  const p = parseBridgeReceipt('{"ok":false,"error":"app_locked_binding","message":"锁定"}');
  ok(p && p.ok === false && p.error === 'app_locked_binding', 'CR1 parseBridgeReceipt 保留 error');
  ok(parseBridgeReceipt(true).ok === true && parseBridgeReceipt(false).ok === false, 'CR1 parse bool');
  ok(parseBridgeReceipt(undefined) === null && parseBridgeReceipt('junk') === null, 'CR1 parse 无回执=null');
}

// ---- CR-1/W01 copyTextUnified 认 JSON 回执，原生已复制不靠兜底误报
{
  const never = () => new Promise(() => {});
  const env1 = load(M01, ['parseBridgeReceipt', 'bridgeReceiptState', 'copyTextUnified'], {
    MuseBridge: { copyToClipboard: () => R_OK },
    navigator: { clipboard: { writeText: never } }, document: null, window: {},
  });
  ok(await env1.copyTextUnified('x') === true, 'CR1/W01 原生JSON confirmed 即成功');
  let clipTried = false;
  const env2 = load(M01, ['parseBridgeReceipt', 'bridgeReceiptState', 'copyTextUnified'], {
    MuseBridge: { copyToClipboard: () => R_FAIL_LOCK },
    navigator: { clipboard: { writeText: async () => { clipTried = true; } } }, document: null, window: {},
  });
  ok(await env2.copyTextUnified('x') === true && clipTried, 'CR1/W01 原生failed降级clipboard');
  const env3 = load(M01, ['parseBridgeReceipt', 'bridgeReceiptState', 'copyTextUnified'], {
    MuseBridge: { copyToClipboard: () => '{"ok":false,"state":"unconfirmed","error":"clipboard_timeout"}' },
    navigator: {}, document: null, window: {},
  });
  ok(await env3.copyTextUnified('x') === false, 'CR1/W01 unconfirmed不假报成功');
}

// ---- CR-2 saveConnTokenNative 解析 JSON 回执，app_locked_binding 明示不假成功不写绑定
{
  const tips = [];
  const cfg = {};
  let gotArgs = null;
  const env = load(M10, ['saveConnTokenNative'], {
    window: { MuseBridge: {} },
    MuseBridge: {
      connSaveTokenEx: (...a) => { gotArgs = a; return '{"ok":false,"error":"app_locked_binding","message":"应用锁定期间不能记录新的连接器绑定，请先解锁"}'; },
    },
    tipMsg: (t) => tips.push(String(t)),
    appConfirm: async () => true,
    chatConnCfg: cfg,
    connOriginNeedsConfirm: () => false,
    saveChatConnCfg: () => {},
    parseBridgeReceipt: load(M01, ['parseBridgeReceipt'], {}).parseBridgeReceipt,
  });
  const r = await env.saveConnTokenNative('custom', 'tok', 'https://api.example.com/v1');
  ok(r === false, 'CR2 app_locked_binding 返回失败');
  ok(!cfg.custom || !cfg.custom.boundOrigin, 'CR2 失败不写 boundOrigin 本地配置');
  ok(tips.some((t) => /锁定|解锁/.test(t)), 'CR2 失败明示锁定原因 got=' + tips.join('|'));
  eq(gotArgs && gotArgs.length, 4, 'CR2 JS 传4参');
  eq(gotArgs && gotArgs[3], 'https://api.example.com', 'CR2 第4参 bindOrigin=base origin');

  const cfg2 = {};
  const env2 = load(M10, ['saveConnTokenNative'], {
    window: { MuseBridge: {} },
    MuseBridge: { connSaveTokenEx: () => '{"ok":true,"boundOrigin":"https://api.example.com"}' },
    tipMsg: () => {},
    appConfirm: async () => true,
    chatConnCfg: cfg2,
    connOriginNeedsConfirm: () => false,
    saveChatConnCfg: () => {},
    parseBridgeReceipt: load(M01, ['parseBridgeReceipt'], {}).parseBridgeReceipt,
  });
  ok(await env2.saveConnTokenNative('custom', 'tok', 'https://api.example.com/v1') === true
    && cfg2.custom.boundOrigin === 'https://api.example.com', 'CR2 ok回执才写绑定');
  // Java 侧签名与绑定校验
  const main = pkgSrc('native-patch/src/com/adcc/relaypreview/MainActivity.java');
  ok(/connSaveTokenEx\(final String provider, final String token, final String baseUrl, final String bindOrigin\)/.test(main),
    'CR2 Java connSaveTokenEx 4参');
  const wk = pkgSrc('native-patch/src/com/adcc/relaypreview/WorkspaceKit.java');
  ok(/bind_origin_mismatch/.test(wk), 'CR2 Java 校验 bindOrigin 与 baseUrl origin 一致');
  ok(/app_locked_binding/.test(wk), 'CR2 未锁定才绑（锁定拒新绑定保留）');
  const dts = pkgSrc('web/src/types/muse-bridge.d.ts');
  ok(/connSaveTokenEx\(provider: string, token: string, baseUrl: string, bindOrigin\?: string\): string/.test(dts),
    'CR2 types 回执 string 与 Java 一致');
  ok(/copyToClipboard\(text: string\): string/.test(dts) && /setShellPolicy\(enable: boolean, allowRoot: boolean\): string/.test(dts),
    'CR1 types 三态桥回执 string');
}

// ---- CR-3 privateHostOptInOrigins 写进 bgMeta 每站 stMeta，不再只进 widget 快照
{
  const m09 = src(M09);
  const stMetaBlock = m09.slice(m09.indexOf('var stMeta = {'), m09.indexOf('bgMeta.push(stMeta)'));
  ok(/privateHostOptInOrigins:/.test(stMetaBlock), 'CR3 stMeta 带 privateHostOptInOrigins（Java metaOptInContainsOrigin 读处）');
  const kit = pkgSrc('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
  // WebDAV 不传 base 自证：upload/download 用已保存配置来源 helper，门内再核保存来源
  ok(!/privateHostGate\(ctx, normalizeHttpUrl\(base\), base\)/.test(kit), 'CR3 WebDAV 不再传 base 本身自证');
  ok(/savedWebDavOrigin\(ctx\)/.test(kit), 'CR3 WebDAV 传真实保存来源');
  ok(/explicitSaved[\s\S]{0,400}savedWebDavOrigin/.test(kit), 'CR3 门内核 explicitSavedOrigin 与已保存 WebDAV 配置一致');
  const dbh = pkgSrc('native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java');
  ok(/allowPrivateHost/.test(dbh) && /bgEligible/.test(dbh) && /manualReloginRequired/.test(dbh),
    'CR3/CR4 DB回落 meta 带 opt-in 派生与 bgEligible/manual');
}

// ---- CR-4 gen 回写 + bgEligible 消费 + manual false 生产者 + summary ok
{
  const kit = pkgSrc('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
  ok(/up\.put\("gen",/.test(kit), 'CR4a Java bg回写带 gen');
  ok(/KEY_BG_GEN|nextBgGen/.test(kit), 'CR4a gen 单调计数持久化');
  ok(/optBoolean\("bgEligible"/.test(kit) && /optBoolean\("manualReloginRequired"/.test(kit),
    'CR4b Java 后台消费 bgEligible/manualReloginRequired');
  ok(/manual_relogin_required/.test(kit), 'CR4b 跳过带 reasonCode=manual_relogin_required');
  ok(!/up\.put\("manualReloginRequired", false\)/.test(kit), 'CR4c Java 无死分支 false 回写（清标志靠 JS 两生产者，见行为断言）');
  ok(/skippedManual/.test(kit) && /pageModePendingN == 0/.test(kit), 'J-44 summary ok 含 pageMode/skippedManual 语义');
  const job = pkgSrc('native-patch/src/com/adcc/relaypreview/BgTaskJobService.java');
  ok(/skippedManual/.test(job), 'J-44 BgTask 消费 skippedManual 不标 done 不空转重试');

  // JS 代次守卫整条拒绝 + checkinDone 清 manual
  const { bgReasonApply } = load(M09, ['bgReasonApply'], {});
  const acct = { bgGenApplied: 10, bgReasonCode: 'old', manualReloginRequired: true };
  ok(bgReasonApply(acct, { gen: 9, reasonCode: 'newer-looking', manualReloginRequired: false }, '2026-12-24') === false
    && acct.bgReasonCode === 'old' && acct.manualReloginRequired === true, 'CR4a 旧代次整条拒绝');
  ok(bgReasonApply(acct, { gen: 11, checkinDone: true }, '2026-12-24') === true
    && !acct.manualReloginRequired && acct.bgGenApplied === 11, 'CR4c checkinDone 清 manual 并推进代次');

  // 前台登录成功（valid）清 manual，不永真
  const env = load(M01, ['clearBanFields', 'syncAcctLoginState'], {
    activeAcctOf: (st) => st._acct || null,
    todayStr: () => '2026-12-24',
    getCred: () => ({}), setCred: () => {},
  });
  const a2 = { manualReloginRequired: true, manualReloginRequiredAt: 1, reloginBlock: 'cross-account', state: 'needlogin' };
  const st2 = { _acct: a2, webLogin: true };
  env.syncAcctLoginState(st2, 'valid', {});
  ok(!a2.manualReloginRequired && !a2.reloginBlock && a2.state === 'ok', 'CR4c 手动登录成功清 manualReloginRequired');
}

// ---- IM-1/J-05 getVaultSecurityState JS 调用方 + 设置页展示
{
  const m01 = src(M01);
  ok(/getVaultSecurityState/.test(m01), 'J-05 JS 调用 getVaultSecurityState');
  ok(/refreshVaultSecurityState/.test(m01) && /vaultSecState/.test(m01), 'J-05 设置页展示降级状态');
  const body = pkgSrc('web/src/body.html');
  ok(/id="vaultSecState"/.test(body), 'J-05 外观与安全页有凭据加密状态行');
  const { vaultSecurityText } = load(M01, ['vaultSecurityText'], {});
  ok(/降级|软件/.test(vaultSecurityText({ softwareFallback: true, sinceMs: 1735000000000 })), 'J-05 降级文案明示');
  ok(/Keystore/.test(vaultSecurityText({ softwareFallback: false })), 'J-05 正常文案明示 Keystore');
  ok(/锁定|未确认|无法/.test(vaultSecurityText(null)), 'J-05 查不到不假报正常');
}

console.log(`fix137-cr: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
