#!/usr/bin/env node
/*
 * GitHub 登录掉态残余全修专项测试（真机形状模拟，非真机验证）。
 *
 * 跑法（在工程根目录）：
 *   node scripts/test-github-login.mjs
 * 需要 PATH 里有 node 与 javac/java（Java 纯函数抽取编译真跑；本机
 * javac 在 ~/sdk/jdk-21/bin，PATH 没有时脚本会自动探测该路径）。
 * 退出码 0 = 全部断言通过；任一失败打印 FAIL 并以 1 退出。
 *
 * 方法（不重写一份假逻辑自证）：
 *  1. JS：从 web/src/modules/*.js 原文按函数名抽取真实函数体，
 *     放进 file:// WebView 形状的 vm 沙箱（window.MuseBridge 原生桥
 *     mock、location.protocol=file:），驱动备份 scrub、清授权身份
 *     判定、冷却退避、verify 先验后清、签到回滚退避。
 *  2. Java：从 MainActivity.java 原文抽取 OAuth 纯函数
 *     （partial/savable、身份、TTL、合并、槽键判定）+ 常量，
 *     配最小 org.json.JSONObject 桩编译后真跑断言。
 *  3. 内联决策（restore 模式选择、清授权墓碑、Authorize 落快照、
 *     原生备份排除、peer 同步前缀、手动登录前恢复）无法纯函数
 *     抽取的，用源码形状断言钉住关键判定行，防回归时静默消失。
 *
 * 真机未验（本测试不能证明）：真实 GitHub cookie 轮换/authorize
 * 跳转、WebView CookieManager 落盘与杀进程恢复、真机代理出口
 * 变化触发的风控、后台冻结/切后台时序。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0, failed = 0;
function ok(cond, name) {
  if (cond) { passed++; console.log('  PASS ' + name); }
  else { failed++; console.log('  FAIL ' + name); }
}
function section(t) { console.log('\n== ' + t); }

/* ---------- 抽函数工具：按名定位 + 花括号配平（跳字符串/注释） ---------- */
function extractBlock(src, startIdx) {
  let i = src.indexOf('{', startIdx);
  if (i < 0) throw new Error('no brace at ' + startIdx);
  let depth = 0;
  for (; i < src.length; i++) {
    const c = src[i], n = src[i + 1] || '';
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i++; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(startIdx, i + 1); }
  }
  throw new Error('unbalanced block');
}
function extractJsFn(src, name) {
  let idx = src.indexOf('async function ' + name + '(');
  if (idx < 0) idx = src.indexOf('function ' + name + '(');
  if (idx < 0) throw new Error('JS fn not found: ' + name);
  return extractBlock(src, idx);
}
function extractJsVar(src, name) {
  const idx = src.indexOf('var ' + name);
  if (idx < 0) throw new Error('JS var not found: ' + name);
  const semi = src.indexOf(';', idx);
  const brace = src.indexOf('{', idx);
  if (brace >= 0 && brace < semi) return extractBlock(src, idx) + ';';
  return src.slice(idx, semi + 1);
}
function extractJavaMethod(src, name) {
  const re = new RegExp('private static [^;{]*\\b' + name + '\\s*\\(');
  const m = re.exec(src);
  if (!m) throw new Error('Java method not found: ' + name);
  return extractBlock(src, m.index);
}
function extractJavaConst(src, name) {
  const idx = src.indexOf(name + ' =');
  if (idx < 0) throw new Error('Java const not found: ' + name);
  const start = src.lastIndexOf('private static final', idx);
  // 数组常量以 "};" 结尾、标量以 ";" 结尾：取到第一个 ";\n" 且花括号配平
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') depth--;
    else if (src[i] === ';' && depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('Java const unbalanced: ' + name);
}

const src01 = read('web/src/modules/01-core-bridge-state.js');
const src03 = read('web/src/modules/03-adapters-refresh.js');
const src04 = read('web/src/modules/04-checkin-engine.js');
const src06 = read('web/src/modules/06-relogin-daily.js');
const src09 = read('web/src/modules/09-native-ops-backup.js');
const mainJava = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const loginJava = read('native-patch/src/com/adcc/relaypreview/LoginActivity.java');

/* =====================================================================
 * 1. JS 真函数 + file:// WebView 桥模拟
 * ===================================================================== */
section('JS 备份 scrub 不泄漏 OAuth 快照（09 真函数）');
{
  const code = extractJsVar(src09, 'BACKUP_OAUTH_FIELD_RE') + '\n' +
    extractJsFn(src09, 'scrubBackupOAuthFields') + '\nscrubBackupOAuthFields;';
  const scrub = vm.runInNewContext(code, {});
  const payload = {
    stations: [{
      name: '站A', token: 'keep-me',
      accounts: [{ cred: {
        token: 'keep-cred',
        'ck|https://github.com|__oauth__:ak1': '{"user_session":"SECRET1"}',
        'ck|https://github.com|__oauth_global__': '{"user_session":"SECRET2"}',
        'ck|https://github.com|__oauth_global__:github:alice': '{"user_session":"SECRET3"}',
        'ck|https://linux.do|__oauth_cleared__:ak1': '{"__jz_oauth_identity":"linuxdo:fp00"}',
        __jz_oauth_identity: 'github:alice', __jz_oauth_ts: 1,
        oauthCookieSnapshot: { user_session: 'SECRET4' },
        oauthSnapshot: 'SECRET5', _pendingClearOAuth: true,
        nested: [{ deep: { oauthCookie: 'SECRET6', keep: 1 } }]
      } }]
    }],
    extras: { chatCfg: { keep: true }, oauthSnapshot: 'SECRET7' }
  };
  scrub(payload.stations); scrub(payload.extras);
  const out = JSON.stringify(payload);
  ok(!/SECRET/.test(out), 'scrub 后无任何 OAuth 快照值残留');
  ok(!/__oauth|__jz_oauth|oauthCookie|oauthSnapshot|_pendingClearOAuth/.test(out),
    'scrub 后无 OAuth 快照键/元数据键残留');
  ok(out.includes('keep-me') && out.includes('keep-cred') && out.includes('"keep":1'),
    'scrub 不误删正常凭据/字段');
  // 深度上限：超 12 层不无限递归（不抛错即可，出口另有原生排除兜底）
  let deep = { oauthSnapshot: 'x' }; for (let i = 0; i < 20; i++) deep = { a: deep };
  let threw = false; try { scrub(deep); } catch (e) { threw = true; }
  ok(!threw, 'scrub 深层嵌套不抛错');
}

section('JS 清授权不复活判定（01 clearOAuthCookies 真函数，file:// 桥）');
function runClearOAuth({ st, ownUser, globalUser }) {
  const calls = { oauthClear: [], acctClear: [], clearFor: [] };
  const sandbox = {
    window: { MuseBridge: {
      oauthCookieClear: (ak) => calls.oauthClear.push(ak),
      acctSessionClear: (org, ak) => calls.acctClear.push(org + '|' + ak),
      clearSessionFor: (u) => calls.clearFor.push(u)
    } },
    location: { protocol: 'file:', href: 'file:///android_asset/design-final.html' },
    acctKeyOf: (s) => (s ? 'ak-' + s.id : ''),
    getOAuthCookieStatus: (s) => ({ githubUser: s ? ownUser : globalUser }),
    invalidateOAuthStatusCache: () => {}
  };
  sandbox.MuseBridge = sandbox.window.MuseBridge;
  const code = extractJsFn(src01, 'clearOAuthCookies') + '\nclearOAuthCookies;';
  const fn = vm.runInNewContext(code, sandbox);
  fn(st);
  return calls;
}
{
  let c = runClearOAuth({ st: { id: 1 }, ownUser: 'Alice', globalUser: 'alice' });
  ok(c.oauthClear.length === 1 && c.oauthClear[0] === 'ak-1', '同身份：删本账号快照槽');
  ok(c.acctClear.length === 4 && c.acctClear.every((x) => x.endsWith('|__oauth_global__')),
    '同身份：四 OAuth 域全局槽一并删（防 restore 复活）');
  ok(c.clearFor.includes('https://github.com'), '同身份：live GitHub cookie 一并清');

  c = runClearOAuth({ st: { id: 1 }, ownUser: 'alice', globalUser: 'bob' });
  ok(c.oauthClear.length === 1, '异身份：仍删本账号槽');
  ok(c.acctClear.length === 0, '异身份：全局槽是他人身份，保留不连带');

  c = runClearOAuth({ st: { id: 1 }, ownUser: '', globalUser: '' });
  ok(c.acctClear.length === 4, '双无身份（纯 Linux.do/Google）：全局槽一并删');

  c = runClearOAuth({ st: { id: 1 }, ownUser: 'alice', globalUser: '' });
  ok(c.acctClear.length === 0, '本账号有身份/全局无身份：不连带删全局槽');

  c = runClearOAuth({ st: null, ownUser: '', globalUser: 'alice' });
  ok(c.oauthClear[0] === '' && c.acctClear.length === 4, '全清（无 st）：空键删全部 + 全局槽');
}

section('JS 冷却退避（06 reloginCooldownRemainingMs 真函数）');
{
  const sandbox = {
    window: { MuseBridge: { netEnvSig: () => sandbox._sig || 'wifi' } },
    todayStr: () => '2026-12-23'
  };
  sandbox.MuseBridge = sandbox.window.MuseBridge;
  const code = [
    extractJsVar(src06, 'RELOGIN_COOLDOWN_MS'),
    extractJsVar(src06, 'RELOGIN_GITHUB_COOLDOWN_MS'),
    extractJsFn(src06, 'reloginNetSig'),
    extractJsFn(src06, 'isGithubReloginBlock'),
    extractJsFn(src06, 'reloginCooldownRemainingMs'),
    extractJsFn(src06, 'reloginBlockedNow'),
    '({ reloginCooldownRemainingMs, reloginBlockedNow, RELOGIN_COOLDOWN_MS, RELOGIN_GITHUB_COOLDOWN_MS });'
  ].join('\n');
  const api = vm.runInNewContext(code, sandbox);
  const now = Date.now();
  const near = (a, b) => Math.abs(a - b) < 5000;
  ok(api.RELOGIN_COOLDOWN_MS === 8 * 60 * 1000, 'verify/瞬时冷却 = 8 分钟');
  ok(api.RELOGIN_GITHUB_COOLDOWN_MS === 2 * 60 * 60 * 1000, 'GitHub 风控冷却 = 2 小时');
  ok(near(api.reloginCooldownRemainingMs({ reloginBlock: 'verify', reloginBlockAt: now }),
    8 * 60 * 1000), 'verify 刚落戳：剩约 8 分钟（短冷却非永久 block）');
  ok(api.reloginCooldownRemainingMs({ reloginBlock: 'verify', reloginBlockAt: now - 9 * 60 * 1000 }) === 0,
    'verify 冷却过期：放行');
  ok(near(api.reloginCooldownRemainingMs({ reloginBlock: 'github-password', reloginBlockAt: now, reloginBlockNetSig: 'wifi|px:system::' }),
    2 * 60 * 60 * 1000), 'GitHub 密码同网络环境：剩约 2 小时');
  sandbox._sig = 'vpn';
  ok(api.reloginCooldownRemainingMs({ reloginBlock: 'github-password', reloginBlockAt: now, reloginBlockNetSig: 'wifi|px:system::' }) === 0,
    'GitHub 风控遇网络环境变化：立即解冷却重试一次');
  sandbox._sig = 'wifi';
  ok(near(api.reloginCooldownRemainingMs({ reloginBackoffUntil: now + 30 * 60 * 1000 }),
    30 * 60 * 1000), '无 block 的回滚退避戳也生效（30 分钟）');
  ok(api.reloginCooldownRemainingMs({}) === 0, '无 block 无退避：不拦');
  ok(api.reloginBlockedNow({ reloginBlock: 'verify', reloginBlockAt: now }, true) === false,
    '手动 force 绕过冷却');
  ok(api.reloginBlockedNow({ reloginBlock: 'verify', reloginBlockAt: now }, false) === true,
    '自动路径冷却期内被拦');
  const pw = api.reloginCooldownRemainingMs({ reloginBlock: 'password', reloginBlockDay: '2026-12-23', reloginBlockAt: now });
  ok(pw > 0, '站点密码错：当日硬锁');
  ok(api.reloginCooldownRemainingMs({ reloginBlock: 'password', reloginBlockDay: '2026-12-22', reloginBlockAt: now - 86400000 }) === 0,
    '密码硬锁次日解除');
}

section('JS verify 先验后清（06 autoReloginStation 真函数）');
async function runVerifyScenario() {
  const log = [];
  let cred = { sessionOk: true, sessionAt: 1 };
  let refreshResult = 'fail';
  const st = { id: 1, name: '站A', state: 'idle', reloginMode: 'github' };
  const sandbox = {
    window: {}, console, setTimeout, clearTimeout,
    hasSameOriginPeer: () => false,
    siteOrigin: () => 'https://station.example',
    acctKeyOf: () => 'ak-1',
    activeAcctOf: () => ({ id: 'default' }),
    withOriginWebLock: async (org, fn) => fn(),
    switchNativeAcctSession: () => log.push('switch'),
    syncAcctWebStorage: async () => {},
    prepareBlankNativeAcctSession: () => log.push('blank'),
    clearSharedWebStorageOnly: async () => log.push('clearLs'),
    clearOriginCookies: () => log.push('clearOrigin'),
    hasSessionCred: (c) => !!(c && c.sessionOk),
    getCred: () => cred,
    setCred: (s, c) => { cred = c; },
    restoreOAuthCookieSnapshot: () => log.push('restoreOAuth'),
    stationLoginUrl: () => 'https://station.example/login',
    webLoginNative: async () => ({ stage: 'done', oauth: true, oauthProvider: 'github', hits: [1], userId: 7 }),
    sleepMs: async () => {},
    applyWebLoginResult: (s, c) => { c.sessionOk = true; c.sessionAt = Date.now(); },
    findDuplicateAccountMatch: () => null,
    clearNativeAcctSessionAllOrigins: () => log.push('clearNativeAll'),
    saveNativeAcctSession: () => log.push('saveNative'),
    saveOAuthCookieSnapshot: () => log.push('saveOAuth'),
    saveNativeAcctLsSnapshot: () => log.push('saveLs'),
    refreshStation: async () => { log.push('refresh:' + refreshResult); return refreshResult; },
    mergeProbeDiag: () => {},
    syncAcctLoginState: (s, state) => log.push('syncState:' + state),
    saveStations: () => {},
    runPostLoginChain: () => log.push('postLogin'),
    autoFetchNewApiSystemToken: async () => {},
    pushLocalDiag: () => {},
    reloginNetSig: () => 'wifi|px:system::',
    todayStr: () => '2026-12-23',
    RELOGIN_COOLDOWN_MS: 8 * 60 * 1000
  };
  const code = [
    extractJsVar(src06, 'RELOGIN_REASON_TEXT'),
    extractJsFn(src06, 'clearReloginBlock'),
    extractJsFn(src06, 'autoReloginStation'),
    'autoReloginStation;'
  ].join('\n');
  const autoReloginStation = vm.runInNewContext(code, sandbox);

  // 第 1 轮：登录 done 但 verify 回读失败（preserveBackup=签到事前备份形状）
  let r = await autoReloginStation(st, { preserveSession: true, preserveBackup: true });
  ok(r.ok === false && r.reason === 'verify', 'verify 失败如实回报 reason=verify');
  ok(st.reloginBlock === 'verify', 'verify 失败只落 verify 短冷却 block');
  ok(st.reloginBackoffUntil > Date.now() + 7 * 60 * 1000 &&
     st.reloginBackoffUntil < Date.now() + 9 * 60 * 1000, 'verify 退避约 8 分钟');
  ok(st.state !== 'needlogin', '刚建会话仍在：不判 needlogin/expired');
  ok(!log.includes('saveOAuth') && !log.includes('saveNative'),
    'preserveBackup：verify 未通过前不落快照覆盖事前备份');
  ok(!log.includes('clearOrigin') && !log.includes('blank'),
    'preserveSession：不清站点 cookie、不 prepareBlank 毁备份');

  // 第 2 轮：verify block + 会话仍在 —— 先验后清，绝不预清刚建会话
  log.length = 0;
  r = await autoReloginStation(st, {});
  ok(!log.includes('clearOrigin'), '下轮 verify 残留 block：不预清刚建会话（先验后清）');
  ok(log.includes('switch') && log.includes('restoreOAuth'),
    '下轮走 switchNativeAcctSession + OAuth 快照恢复再验');
  ok(r.reason === 'verify', '第 2 轮仍 verify 失败如实回报');

  // 第 3 轮：verify 通过 —— 才落快照、清 block
  refreshResult = 'ok'; log.length = 0;
  r = await autoReloginStation(st, { preserveSession: true, preserveBackup: true });
  ok(r.ok === true, 'verify 通过回报 ok');
  const refreshIdx = log.indexOf('refresh:ok');
  ok(log.indexOf('saveOAuth') > refreshIdx && log.indexOf('saveNative') > refreshIdx,
    'verify 真通过后才落原生/OAuth 快照');
  ok(!st.reloginBlock && !st.reloginBackoffUntil, '成功后清 block 与退避戳');
}
await runVerifyScenario();

section('JS 签到回滚退避（04 ckRollbackReloginSession 真函数）');
async function runRollback() {
  let cred = { sessionOk: false };
  const log = [];
  const sandbox = {
    window: {}, console, setTimeout, clearTimeout,
    setCred: (s, c) => { cred = c; log.push('setCred'); },
    switchNativeAcctSession: () => log.push('switch'),
    syncAcctWebStorage: async () => log.push('syncLs'),
    clearReloginBlock: (s) => { delete s.reloginBlock; delete s.reloginBackoffUntil; },
    saveStations: () => log.push('save')
  };
  const code = extractJsFn(src04, 'ckRollbackReloginSession') + '\nckRollbackReloginSession;';
  const fn = vm.runInNewContext(code, sandbox);
  const st = { state: 'needlogin', reloginBlock: 'verify', loginCheck: { state: 'expired' } };
  const backup = { sessionOk: true, sessionAt: 42 };
  const done = await fn(st, backup, { reason: 'verify' });
  ok(done === true && cred.sessionOk === true && cred.sessionAt === 42,
    '回滚恢复事前 cred 副本');
  ok(!st.reloginBlock && st.state === 'idle' && !st.loginCheck,
    '回滚清 block/expired 标记，健康站不被打成需重登');
  ok(st.reloginBackoffUntil > Date.now() + 29 * 60 * 1000 &&
     st.reloginBackoffUntil < Date.now() + 31 * 60 * 1000,
    '回滚落 30 分钟退避（不再 800/900ms 立即重试）');
  const st2 = { state: 'needlogin', reloginBlock: 'banned' };
  ok(await fn(st2, backup, { reason: 'banned' }) === false && st2.reloginBlock === 'banned',
    'banned 不回滚');
  const st3 = { state: 'needlogin', reloginBlock: 'cross-account' };
  ok(await fn(st3, backup, { reason: 'cross-account' }) === false,
    'cross-account 不回滚（防串号会话被恢复）');
}
await runRollback();

/* =====================================================================
 * 2. Java 纯函数抽取编译真跑（partial / TTL / 身份隔离 / 合并）
 * ===================================================================== */
section('Java OAuth 纯函数（MainActivity 原文抽取编译真跑）');
{
  const methods = [
    'oauthSessNamesFor', 'oauthProviderOf', 'hasOAuthLiveSession',
    'hasOAuthSavableSession', 'isOAuthPartialSession', 'oauthLiveIdentity',
    'oauthIdentityOf', 'oauthObjToMap', 'oauthIdentityOfObj',
    'oauthSnapExpired', 'oauthSnapExpiry', 'oauthGlobalIdentityKey',
    'oauthCoreOverlap', 'isOAuthGlobalSlotKey', 'mergeOAuthSnapshot'
  ].map((n) => extractJavaMethod(mainJava, n)).join('\n');
  const consts = ['OAUTH_COOKIE_ORIGINS', 'OAUTH_SESSION_COOKIES', 'OAUTH_SNAP_TTL_MS']
    .map((n) => extractJavaConst(mainJava, n)).join('\n');

  const jsonStub = `
package org.json;
import java.util.*;
public class JSONObject {
  public final LinkedHashMap<String, Object> map = new LinkedHashMap<String, Object>();
  public JSONObject() {}
  public JSONObject put(String k, Object v) { map.put(k, v); return this; }
  public JSONObject put(String k, long v) { map.put(k, Long.valueOf(v)); return this; }
  public JSONObject put(String k, boolean v) { map.put(k, Boolean.valueOf(v)); return this; }
  public String optString(String k, String def) {
    Object v = map.get(k); return v == null ? def : String.valueOf(v);
  }
  public long optLong(String k, long def) {
    Object v = map.get(k);
    if (v instanceof Number) return ((Number) v).longValue();
    try { return v == null ? def : Long.parseLong(String.valueOf(v)); }
    catch (Exception e) { return def; }
  }
  public boolean optBoolean(String k, boolean def) {
    Object v = map.get(k);
    if (v instanceof Boolean) return ((Boolean) v).booleanValue();
    return v == null ? def : Boolean.parseBoolean(String.valueOf(v));
  }
  public Iterator<String> keys() { return new ArrayList<String>(map.keySet()).iterator(); }
  public String toString() { return map.toString(); }
}`;
  const harness = `
import org.json.JSONObject;
import java.util.*;
import java.security.MessageDigest;
public class GithubLoginHarness {
  static int pass = 0, fail = 0;
  static void ok(boolean c, String name) {
    if (c) { pass++; System.out.println("  PASS " + name); }
    else { fail++; System.out.println("  FAIL " + name); }
  }
  static LinkedHashMap<String, String> mapOf(String... kv) {
    LinkedHashMap<String, String> m = new LinkedHashMap<String, String>();
    for (int i = 0; i + 1 < kv.length; i += 2) m.put(kv[i], kv[i + 1]);
    return m;
  }
  // 与 MainActivity.acctCookieKey 同形（origin 已归一化时）
  private static String acctCookieKey(String origin, String acctKey) {
    return "ck|" + origin + "|" + acctKey;
  }
${consts}
${methods}
  public static void main(String[] args) {
    String GH = "https://github.com";
    String LD = "https://linux.do";
    String[] ghSess = oauthSessNamesFor(GH);
    long now = 1800000000000L;
    long TTL = OAUTH_SNAP_TTL_MS;
    ok(TTL == 30L * 24L * 3600L * 1000L, "快照 TTL = 30 天");

    // partial 快照：单核心 cookie 也可存，不再双齐门槛整槽丢弃
    LinkedHashMap<String, String> lone = mapOf("user_session", "US1");
    ok(hasOAuthSavableSession(GH, lone, ghSess), "partial: 只有 user_session 也可存");
    ok(isOAuthPartialSession(GH, lone, ghSess), "partial: 单核心判为 partial");
    ok(!hasOAuthLiveSession(GH, lone, ghSess), "partial: 单核心不算完整 live 会话");
    LinkedHashMap<String, String> loneTwin = mapOf("__Host-user_session_same_site", "SS1");
    ok(hasOAuthSavableSession(GH, loneTwin, ghSess), "partial: 只有 same-site twin 也可存");
    LinkedHashMap<String, String> full = mapOf(
      "user_session", "US1", "__Host-user_session_same_site", "SS1", "dotcom_user", "Alice");
    ok(hasOAuthLiveSession(GH, full, ghSess) && !isOAuthPartialSession(GH, full, ghSess),
      "双核心齐 = 完整会话非 partial");
    LinkedHashMap<String, String> loggedOut = mapOf(
      "user_session", "US1", "__Host-user_session_same_site", "SS1", "logged_in", "no");
    ok(!hasOAuthSavableSession(GH, loggedOut, ghSess), "logged_in=no 不存（已登出不落快照）");
    ok(!hasOAuthSavableSession(GH, mapOf("dotcom_user", "Alice"), ghSess),
      "只有用户名无核心 cookie 不存");

    // 身份隔离判定
    ok("github:alice".equals(oauthIdentityOf(GH, full)), "GitHub 身份 = github:用户名小写");
    String ldA = oauthIdentityOf(LD, mapOf("_t", "TOKEN-A"));
    String ldB = oauthIdentityOf(LD, mapOf("_t", "TOKEN-B"));
    String ldA2 = oauthIdentityOf(LD, mapOf("_t", "TOKEN-A"));
    ok(ldA.startsWith("linuxdo:fp") && !ldA.equals(ldB) && ldA.equals(ldA2),
      "Linux.do 无用户名 cookie：核心指纹分身份，不同账号不同槽");
    ok(oauthGlobalIdentityKey(GH, "github:alice")
        .equals("ck|https://github.com|__oauth_global__:github_alice"),
      "身份全局槽键按身份分槽");
    ok(isOAuthGlobalSlotKey("ck|https://github.com|__oauth_global__")
        && isOAuthGlobalSlotKey("ck|https://github.com|__oauth_global__:github_alice")
        && isOAuthGlobalSlotKey("ck|https://github.com|__oauth__:__global__")
        && !isOAuthGlobalSlotKey("ck|https://github.com|__oauth__:ak1"),
      "全局槽键判定覆盖 identity/legacy/orphan 三形、不误伤账号槽");
    ok(oauthCoreOverlap(GH, lone, full), "partial 与完整同核心 = 同会话重叠");
    ok(!oauthCoreOverlap(GH, lone, mapOf("user_session", "OTHER")),
      "核心冲突 = 不同会话，不重叠");

    // TTL 过期
    JSONObject noTs = new JSONObject(); noTs.put("user_session", "US1");
    ok(oauthSnapExpired(noTs, now), "TTL: 无时间戳旧快照判过期（年龄不可证）");
    JSONObject fresh = new JSONObject();
    fresh.put("__jz_oauth_ts", now - 1000L); fresh.put("__jz_oauth_exp", now - 1000L + TTL);
    ok(!oauthSnapExpired(fresh, now), "TTL: 30 天内未过期");
    JSONObject boundary = new JSONObject();
    boundary.put("__jz_oauth_ts", now - TTL);
    ok(oauthSnapExpired(boundary, now), "TTL: 恰满 30 天判过期");
    JSONObject earlyExp = new JSONObject();
    earlyExp.put("__jz_oauth_ts", now - 1000L); earlyExp.put("__jz_oauth_exp", now - 1L);
    ok(oauthSnapExpired(earlyExp, now), "TTL: 更早的存储 exp 为上限");
    JSONObject inflated = new JSONObject();
    inflated.put("__jz_oauth_ts", now - TTL - 1000L);
    inflated.put("__jz_oauth_exp", now + TTL);
    ok(oauthSnapExpired(inflated, now), "TTL: exp 被写大也不能越过 ts+30 天");

    // 合并：未变核心不续命、partial 补齐、辅助 cookie 不丢、换代不混搭
    JSONObject existing = new JSONObject();
    existing.put("user_session", "US1");
    existing.put("__Host-user_session_same_site", "SS1");
    existing.put("dotcom_user", "Alice");
    existing.put("_device_id", "DEV1");
    existing.put("__jz_oauth_ts", now - 10L * 24L * 3600L * 1000L);
    existing.put("__jz_oauth_exp", now - 10L * 24L * 3600L * 1000L + TTL);
    existing.put("__jz_oauth_identity", "github:alice");
    existing.put("__jz_oauth_user", "Alice");
    JSONObject mergedPartial = mergeOAuthSnapshot(GH, existing, lone, "ak1", now, false, false);
    ok("SS1".equals(mergedPartial.optString("__Host-user_session_same_site", "")),
      "合并: partial live 与旧核心一致时保留互补核心");
    ok("DEV1".equals(mergedPartial.optString("_device_id", "")),
      "合并: 旧快照辅助 cookie 不被整槽覆盖丢弃");
    ok(mergedPartial.optLong("__jz_oauth_ts", 0L) == now - 10L * 24L * 3600L * 1000L,
      "合并: 核心未变不续命 TTL（ts 保留）");
    ok("github:alice".equals(mergedPartial.optString("__jz_oauth_identity", "")),
      "合并: partial 无 dotcom_user 时保留已绑定用户名身份");
    ok(!mergedPartial.optBoolean("__jz_oauth_partial", true),
      "合并: 补齐后不再标 partial");

    LinkedHashMap<String, String> rotated = mapOf(
      "user_session", "US2", "__Host-user_session_same_site", "SS2", "dotcom_user", "Alice");
    JSONObject mergedRotated = mergeOAuthSnapshot(GH, existing, rotated, "ak1", now, false, false);
    ok("US2".equals(mergedRotated.optString("user_session", ""))
        && "SS2".equals(mergedRotated.optString("__Host-user_session_same_site", "")),
      "合并: 核心轮换整组换新");
    ok(mergedRotated.optLong("__jz_oauth_ts", 0L) == now,
      "合并: 核心真变化才刷新 ts");
    LinkedHashMap<String, String> rotatedPartial = mapOf("user_session", "US2");
    JSONObject mergedRp = mergeOAuthSnapshot(GH, existing, rotatedPartial, "ak1", now, false, false);
    ok("US2".equals(mergedRp.optString("user_session", ""))
        && mergedRp.optString("__Host-user_session_same_site", "").length() == 0,
      "合并: 新代 partial 不混搭旧代互补核心");
    ok(mergedRp.optBoolean("__jz_oauth_partial", false), "合并: 新代 partial 如实标记");

    JSONObject expiredExisting = new JSONObject();
    expiredExisting.put("user_session", "OLD");
    expiredExisting.put("_device_id", "OLDDEV");
    expiredExisting.put("__jz_oauth_ts", now - TTL - 1000L);
    JSONObject mergedExpired = mergeOAuthSnapshot(GH, expiredExisting, full, "ak1", now, false, false);
    ok(mergedExpired.optString("_device_id", "").length() == 0
        && "US1".equals(mergedExpired.optString("user_session", "")),
      "合并: 过期旧快照不参与合并（僵尸不回填）");

    System.out.println("JAVA_HARNESS pass=" + pass + " fail=" + fail);
    if (fail > 0) System.exit(1);
  }
}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jz-github-login-'));
  try {
    fs.mkdirSync(path.join(tmp, 'org', 'json'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'org', 'json', 'JSONObject.java'), jsonStub);
    fs.writeFileSync(path.join(tmp, 'GithubLoginHarness.java'), harness);
    const javac = ['javac', path.join(os.homedir(), 'sdk/jdk-21/bin/javac')]
      .find((p) => { try { execFileSync(p, ['-version'], { stdio: 'pipe' }); return true; } catch { return false; } });
    if (!javac) throw new Error('javac not found (PATH or ~/sdk/jdk-21/bin)');
    const java = javac === 'javac' ? 'java' : path.join(path.dirname(javac), 'java');
    execFileSync(javac, ['-encoding', 'UTF-8', '-d', tmp,
      path.join(tmp, 'org/json/JSONObject.java'),
      path.join(tmp, 'GithubLoginHarness.java')], { stdio: 'pipe' });
    const out = execFileSync(java,
      ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-cp', tmp, 'GithubLoginHarness'],
      { encoding: 'utf8', env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
    process.stdout.write(out);
    const m = /JAVA_HARNESS pass=(\d+) fail=(\d+)/.exec(out);
    if (!m) throw new Error('java harness summary missing');
    passed += Number(m[1]); failed += Number(m[2]);
  } catch (e) {
    failed++;
    console.log('  FAIL Java 纯函数真跑: ' + (e.stdout || '') + (e.stderr || e.message));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/* =====================================================================
 * 3. 内联决策源码形状断言（防关键判定被静默改回）
 * ===================================================================== */
section('源码形状：清授权墓碑 / restore 身份隔离 / 备份排除 / Authorize 落快照');
const has = (src, needle, name) => ok(src.includes(needle), name);

// 原生备份排除：导出与导入两侧都排除全部 __oauth 槽形 + live OAuth 域
ok((mainJava.match(/!k\.contains\("\|__oauth"\)/g) || []).length >= 2,
  '原生备份导出+导入均排除全部 __oauth 槽形（含全局/孤儿/墓碑）');
has(mainJava, 'if (oauthOrg) continue; // live OAuth cookies stay out of backups too',
  '原生备份 live cookie 排除 OAuth 域');
// JS 备份出口硬闸
has(src09, 'scrubBackupOAuthFields(payload.stations);', 'JS 备份 stations 出口 scrub');
has(src09, 'if (payload.extras) scrubBackupOAuthFields(payload.extras);', 'JS 备份 extras 出口 scrub');

// 清授权墓碑 + restore 不复活
has(mainJava, '"__oauth_cleared__:" + acctKey', '清授权落墓碑槽');
has(mainJava, 'String tombId = (tomb != null && !oauthSnapExpired(tomb, nowMs))',
  'restore 读墓碑身份');
has(mainJava, 'if (tombId != null && (tombId.length() == 0 || tombId.equals(cid))) continue;',
  'restore 跳过已被清身份的共享池候选（不复活）');
has(mainJava, 'ed.remove(acctCookieKey(origin, "__oauth_cleared__:" + acctKey));',
  '真保存 supersede 墓碑（重新登录后可再存）');
// restore 身份隔离：多身份共享池不猜、live 新会话不回滚
has(mainJava, 'else if (identities.size() == 1)', 'restore 无本账号槽时共享池仅单身份才用');
has(mainJava, 'mode = MODE_SKIP; // opaque/unknown: live wins entirely',
  'restore live 完整且与快照不同：live 胜出不回滚旧快照');
has(mainJava, 'mode = coreConflict ? MODE_SKIP : MODE_GROUP;',
  'restore partial live 核心冲突不补齐混搭');
has(mainJava, 'if (oauthSnapExpired(o, nowMs)) { ed.remove(k); edChanged = true; continue; }',
  'restore 过期快照删除且永不恢复');
// save 身份隔离：不覆盖他人、peer 同步前缀含 ck|、peer 墓碑
has(mainJava, 'String peerPrefix = "ck|" + origin + "|__oauth__:";',
  'peer 同步前缀含 ck|（旧死代码已修）');
has(mainJava, 'boolean compat = peerIdentity.length() > 0',
  'peer 同步只同步同 provider+identity（或轮换 lineage）');
has(mainJava, 'if (boundUser.length() > 0 && liveUser.length() > 0',
  'save 不把他人 GitHub 会话覆盖进本账号槽');
// Authorize 页落快照（LoginActivity）
has(loginJava, 'if (isOAuthKeepAliveHost(u)) {\n                    saveOAuthOnlyAsync();',
  'Authorize/login 页到达即落 OAuth 快照');
has(loginJava, 'if (popupWebView != null && isOAuthKeepAliveHost(popupWebView.getUrl()))',
  'Authorize 弹窗关闭前落快照');
ok((loginJava.match(/saveOAuthOnly\(\)/g) || []).length >= 3,
  '取消/销毁等路径 saveOAuthOnly 落快照');
has(loginJava, 'suppressOAuthSave = true;',
  '显式清 OAuth 时抑制弹窗关闭快照（防清后复活）');
// 手动登录前恢复 + 待清授权不恢复
has(src03, 'if (!wantClearOAuth) {\n        try { restoreOAuthCookieSnapshot(st); }',
  '手动登录前恢复快照、待清授权时不恢复');
// 签到冷却检查与无立即重试
ok((src04.match(/reloginBlockedNow\(st, !ckBatch\.silent\)/g) || []).length >= 2,
  '签到两条重登路径自动模式查冷却、手动绕过');
ok(!/sleepMs\(800\)|sleepMs\(900\)/.test(
    extractJsFn(src04, 'ckVisitGrant') + extractJsFn(src04, 'autoCheckinInner')),
  '签到两条重登路径失败无 800/900ms 立即重试第二枪');
// verify 先验后清的 JS 判定行
has(src06, "var transientBlk = st.reloginBlock === 'timeout'",
  'verify/timeout 等瞬时 block 判定存在');
has(src06, 'if (!hasSessNow || (!transientBlk && (st.state === \'needlogin\' || !!st.reloginBlock))) clearOriginCookies(st);',
  '仅确认失效/无会话才预清，瞬时 block 先验后清');

console.log('\n========================================');
console.log('GitHub 登录专项测试: ' + passed + ' passed, ' + failed + ' failed');
console.log('（真机未验：真实 GitHub 轮换/authorize 跳转、CookieManager 落盘与杀进程、代理风控、后台时序）');
process.exit(failed ? 1 : 0);
