#!/usr/bin/env node
/*
 * 镜站留存问题修复轮 Java 切片专项测试（真机形状模拟，非真机验证）。
 * 跑法：node scripts/test-residual-java.mjs
 * 方法：ResidualFixLogic 纯判定类配 org.json 桩编译真跑；LS_WRITE_JS /
 * ckClickGate 从 Java 原文抽取在 vm 里真跑；其余接线用源码形状断言钉住。
 * 真机未验：CookieManager.flush 落盘/杀进程、离屏 WebView Turnstile、
 * Doze、真实站点 cookie 轮换。flush 非落盘保证不假装修（见报告）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
let passed = 0, failed = 0;
function ok(cond, name) {
  if (cond) { passed++; console.log('  PASS ' + name); }
  else { failed++; console.log('  FAIL ' + name); }
}
function section(t) { console.log('\n== ' + t); }

const J = 'native-patch/src/com/adcc/relaypreview/';
const kit = read(J + 'MirrorNativeKit.java');
const main = read(J + 'MainActivity.java');
const login = read(J + 'LoginActivity.java');
const job = read(J + 'BgTaskJobService.java');
const alarm = read(J + 'BgAlarmReceiver.java');
const execSrc = read(J + 'BgPageActExecutor.java');
const ws = read(J + 'WorkspaceKit.java');

section('1 sub2NoRefresh 取源一致/TTL + webNoRefresh 绑基址');
ok(exists(J + 'ResidualFixLogic.java'), 'ResidualFixLogic 纯判定类存在');
ok(kit.includes('ResidualFixLogic.mergeNoRefresh'), 'Kit 下发 sub2NoRefresh 走 cred/st 合并');
ok(!kit.includes('req.put("sub2NoRefresh", st.optBoolean'), '不再只读站级 st.sub2NoRefresh');
ok(kit.includes('webNoRefreshOrigin'), 'webNoRefresh 绑定基址字段接线');
ok(kit.includes('ResidualFixLogic.webNoRefreshActive'), '下发前按基址+TTL 判定 webNoRefresh');
ok(kit.includes('ResidualFixLogic.stampWebNoRefreshOrigin'), 'credPatch 落盘时盖基址戳');

section('2 reloginCk 后台不计 manual/retryable');
ok(kit.includes('reloginCkN'), 'Kit 单列 reloginCk 计数');
ok(!/relogin_ck_fg_only[\s\S]{0,200}manualCk\+\+/.test(kit), 'reloginCk 门不再 manualCk++');
ok(kit.includes('summary.put("reloginCk"'), 'summary 回传 reloginCk');
ok(job.includes('reloginCk'), 'Job 消费 reloginCk（终局不标 done、不重试）');

section('3 P1-6/9/10/11');
ok(main.includes('ResidualFixLogic.probeVerified'), 'probe bearer/hit 证据上提 verified（补 sessionOk）');
ok(main.includes('res.put("verified", true)'), '登录回传顶层 verified');
ok(kit.includes('ResidualFixLogic.pruneExpiredCookies'), '过期 cookie 删除而非跳过（bg 读槽）');
ok(main.includes('pruneExpiredCookies'), '过期 cookie 删除（切槽恢复）');
ok(kit.includes('ResidualFixLogic.isSessionCookieName'), '未知命名 session cookie 识别放宽');
ok(main.includes('ResidualFixLogic.shouldRemoveLegacyGlobal'), '清授权删 legacy 全局槽（非只靠墓碑）');
ok(!login.includes('if (!"login".equals(mode) && acctKey'), 'mode=login 自切槽（不再排除 login）');
ok(login.includes('isOAuthKeepAliveHost(startOrigin)'), 'login 自切槽排除 OAuth 保活域');
ok(main.includes('ResidualFixLogic.isRefreshCookieName'), '同账号补齐不填回旧 refresh cookie');

section('4 P2 Java 项');
ok(login.includes('captureOAuthGens'), '异步快照调用时捕获 OAuth generation（非 worker 内）');
ok(main.includes('ResidualFixLogic.parentDomains'), 'clear 父域 cookie 枚举父域');
ok(main.includes('ResidualFixLogic.oauthGithubAggregate'), '聚合 github 已保活口径改准（partial 不算）');
ok(kit.includes('DESKTOP_WEB_UA') && kit.includes('getWebUaForOrigin'), 'UA 桌面切换统一单源+按 origin 持久');
ok(!login.includes('Chrome/131') && !ws.includes('Chrome/128'), '桌面 UA 版本分叉消除');
ok(login.includes('setDesktopUaForOrigin'), '桌面 UA 切换持久化到 origin');
ok(main.includes('ResidualFixLogic.fillImportCookieAttrs'), '导入 cookie session 型补属性表');
ok(alarm.includes('refundCatchupAttempt'), 'expired 终局退还补签次数（当天不只一次）');
ok(main.includes('ResidualFixLogic.sessionRestoreMaxAgeSec'), 'session cookie 恢复给有界 Max-Age 缓解杀进程');

section('5 ckNeedVisible 隐藏执行 + 等待秒数真等');
ok(execSrc.includes('resumeTimers'), '离屏执行 resumeTimers（隐藏不冻结）');
ok(execSrc.includes('getWebUaForOrigin'), '离屏执行 UA 与登录桌面切换一致');
ok(kit.includes('ckDelaySec') && !kit.includes('!pageCandidateBg'), 'ckDelay 不因页面候选被吞（真等一遍）');

section('LS_WRITE_JS 真跑：嵌套 rt / 未列名 token 键保留回填');
function extractJavaStringConst(src, name) {
  const idx = src.indexOf('String ' + name + ' =');
  if (idx < 0) throw new Error('const not found ' + name);
  // 收集到分号为止的全部 "..." 字面量并拼接（Java 字符串拼接）
  let i = src.indexOf('=', idx) + 1, out = '';
  while (i < src.length) {
    const c = src[i];
    if (c === ';') break;
    if (c === '"') {
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '\\') { s += src[j] + src[j + 1]; j += 2; }
        else { s += src[j]; j++; }
      }
      out += JSON.parse('"' + s.replace(/\\'/g, "'") + '"');
      i = j + 1;
    } else i++;
  }
  return out;
}
function fakeStorage(init) {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
    _map: m,
  };
}
{
  const lsJs = extractJavaStringConst(read(J + 'OffscreenWebExecutor.java'), 'LS_WRITE_JS');
  const ls = fakeStorage({
    refresh_token: 'rt-top-1234567890',
    custom_refresh_token_v2: 'rt-custom-1234567890',
    my_bearer_credential: 'bearer-custom-123456',
    auth_state: JSON.stringify({ user: { id: 7 }, tokens: { refresh_token: 'rt-nested-1234567890' } }),
    app_settings: JSON.stringify({ theme: 'dark', session: { accessToken: 'at-nested-1234567890' } }),
    my_api_key: 'sk-should-be-cleared-123456',
    theme: 'dark',
    junk: 'x',
  });
  const ss = fakeStorage({ refresh_token: 'rt-ss-1234567890', junk2: 'y' });
  let report = null;
  const ctx = {
    localStorage: ls, sessionStorage: ss,
    document: { cookie: '' }, location: { hostname: 'a.example.com' },
    window: {}, MuseWebLsSink: { report: (n, cb, p) => { report = JSON.parse(p); } },
    setTimeout, Promise, JSON, Object, Array, String, Number, Boolean, RegExp, Error,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const pairs = JSON.stringify({ __clearAll: true, __preserveRefresh: true });
  vm.runInContext(lsJs + "('nonce','cb'," + JSON.stringify(pairs) + ')', ctx);
  ok(ls.getItem('refresh_token') === 'rt-top-1234567890', '顶层 refresh_token 保留');
  ok(ls.getItem('custom_refresh_token_v2') === 'rt-custom-1234567890', '未列名 refresh 键保留');
  ok(ls.getItem('my_bearer_credential') === 'bearer-custom-123456', '未列名 bearer 键保留');
  ok((ls.getItem('auth_state') || '').includes('rt-nested'), '嵌套 JSON 内 rt 整条保留回填');
  ok((ls.getItem('app_settings') || '').includes('at-nested'), '嵌套 JSON 内 accessToken 整条保留');
  ok(ls.getItem('my_api_key') === null, 'api_key 类似键仍清除（不误留）');
  ok(ls.getItem('theme') === null && ls.getItem('junk') === null, '普通键清除');
  ok(ss.getItem('refresh_token') === 'rt-ss-1234567890' && ss.getItem('junk2') === null, 'sessionStorage 同口径');
}

section('ckClickGate 真跑：等待秒数真等（有 token 也不跳过 delay）');
function extractGate(src) {
  const idx = src.indexOf('function ckClickGate(o){');
  if (idx < 0) throw new Error('ckClickGate not found');
  let depth = 0, end = -1;
  for (let i = src.indexOf('{', idx); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(src.slice(idx, end) + ';this.g=ckClickGate;', ctx);
  return ctx.g;
}
for (const [label, src] of [['Main ACT', main], ['Login autock', login]]) {
  const g = extractGate(src);
  ok(g({ delayMs: 8000, token: true, chDone: true, elapsedMs: 3000 }) === 'wait', label + ' delay 未满有 token 也真等');
  ok(g({ delayMs: 8000, token: true, chDone: true, elapsedMs: 8000 }) === 'click', label + ' delay 满后点击');
  ok(g({ needVisible: true, challenge: false, token: false, elapsedMs: 1000 }) === 'wait', label + ' needVisible 等验证窗口');
  ok(g({ challenge: true, token: false, elapsedMs: 99999 }) === 'wait', label + ' 人机未过不点');
}

section('ResidualFixLogic 纯判定真跑');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'residual-java-'));
fs.mkdirSync(path.join(tmp, 'org', 'json'), { recursive: true });
fs.mkdirSync(path.join(tmp, 'com', 'adcc', 'relaypreview'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'org', 'json', 'JSONException.java'),
  'package org.json; public class JSONException extends Exception { public JSONException(String m){super(m);} }');
fs.writeFileSync(path.join(tmp, 'org', 'json', 'JSONObject.java'), `
package org.json;
import java.util.*;
public class JSONObject {
  public static final Object NULL = new Object(){ public String toString(){return "null";} };
  public final LinkedHashMap<String,Object> map = new LinkedHashMap<String,Object>();
  public JSONObject() {}
  public JSONObject(String s) throws JSONException { throw new JSONException("stub no parse"); }
  public JSONObject put(String k, Object v) throws JSONException { map.put(k, v==null?NULL:v); return this; }
  public JSONObject put(String k, long v) throws JSONException { map.put(k, Long.valueOf(v)); return this; }
  public JSONObject put(String k, double v) throws JSONException { map.put(k, Double.valueOf(v)); return this; }
  public JSONObject put(String k, boolean v) throws JSONException { map.put(k, Boolean.valueOf(v)); return this; }
  public JSONObject put(String k, int v) throws JSONException { map.put(k, Integer.valueOf(v)); return this; }
  public boolean has(String k){ return map.containsKey(k); }
  public boolean isNull(String k){ Object v=map.get(k); return v==null||v==NULL; }
  public Object opt(String k){ return map.get(k); }
  public JSONObject optJSONObject(String k){ Object v=map.get(k); return v instanceof JSONObject?(JSONObject)v:null; }
  public JSONArray optJSONArray(String k){ Object v=map.get(k); return v instanceof JSONArray?(JSONArray)v:null; }
  public String optString(String k, String def){ Object v=map.get(k); return (v==null||v==NULL)?def:String.valueOf(v); }
  public String optString(String k){ return optString(k,""); }
  public boolean optBoolean(String k, boolean def){ Object v=map.get(k); if(v instanceof Boolean)return ((Boolean)v).booleanValue(); return v==null?def:Boolean.parseBoolean(String.valueOf(v)); }
  public double optDouble(String k, double def){ Object v=map.get(k); if(v instanceof Number)return ((Number)v).doubleValue(); try{return v==null?def:Double.parseDouble(String.valueOf(v));}catch(Exception e){return def;} }
  public long optLong(String k, long def){ Object v=map.get(k); if(v instanceof Number)return ((Number)v).longValue(); try{return v==null?def:Long.parseLong(String.valueOf(v));}catch(Exception e){return def;} }
  public int optInt(String k, int def){ return (int)optLong(k,def); }
  public Iterator<String> keys(){ return new ArrayList<String>(map.keySet()).iterator(); }
  public JSONObject remove(String k){ map.remove(k); return this; }
  public int length(){ return map.size(); }
  public String toString(){ return map.toString(); }
}`);
fs.writeFileSync(path.join(tmp, 'org', 'json', 'JSONArray.java'), `
package org.json;
import java.util.*;
public class JSONArray {
  public final ArrayList<Object> list = new ArrayList<Object>();
  public JSONArray() {}
  public JSONArray put(Object v){ list.add(v); return this; }
  public JSONArray put(long v){ list.add(Long.valueOf(v)); return this; }
  public JSONArray put(boolean v){ list.add(Boolean.valueOf(v)); return this; }
  public JSONArray put(int v){ list.add(Integer.valueOf(v)); return this; }
  public int length(){ return list.size(); }
  public Object opt(int i){ return i>=0&&i<list.size()?list.get(i):null; }
  public JSONObject optJSONObject(int i){ Object v=opt(i); return v instanceof JSONObject?(JSONObject)v:null; }
  public String optString(int i, String def){ Object v=opt(i); return v==null?def:String.valueOf(v); }
  public String toString(){ return list.toString(); }
}`);
if (exists(J + 'ResidualFixLogic.java')) {
  fs.copyFileSync(path.join(ROOT, J + 'ResidualFixLogic.java'),
    path.join(tmp, 'com', 'adcc', 'relaypreview', 'ResidualFixLogic.java'));
}
fs.writeFileSync(path.join(tmp, 'com', 'adcc', 'relaypreview', 'Harness.java'), `
package com.adcc.relaypreview;
import org.json.*;
import java.util.*;
public class Harness {
  static int pass=0, fail=0;
  static void ok(boolean c,String n){ if(c){pass++;System.out.println("  PASS "+n);}else{fail++;System.out.println("  FAIL "+n);} }
  public static void main(String[] a) throws Exception {
    long now = 1700000000000L;
    // 1 mergeNoRefresh: cred 写源优先于陈旧 st，TTL 时间戳成对
    long[] m = ResidualFixLogic.mergeNoRefresh(true, now-1000, false, 0);
    ok(m[0]==1 && m[1]==now-1000, "cred sub2NoRefresh 下发（TTL 接线通）");
    m = ResidualFixLogic.mergeNoRefresh(false, 0, true, now-2000);
    ok(m[0]==1 && m[1]==now-2000, "st 前台写源仍下发");
    m = ResidualFixLogic.mergeNoRefresh(true, now-90000000L, true, now-1000);
    ok(m[1]==now-1000, "双源取较新时间戳");
    m = ResidualFixLogic.mergeNoRefresh(true, 0, false, 0);
    ok(m[0]==1 && m[1]==0, "legacy 无时间戳保留 flag（Rust 按过期重试）");
    m = ResidualFixLogic.mergeNoRefresh(false, now, false, now);
    ok(m[0]==0, "双 false 不下发");
    m = ResidualFixLogic.mergeNoRefresh(false, now, true, now-1000);
    ok(m[0]==0, "cred 负墓碑较新压 st 旧标记（后台成功后不被旧标记挡）");
    m = ResidualFixLogic.mergeNoRefresh(false, now-5000, true, now-1000);
    ok(m[0]==1 && m[1]==now-1000, "st 标记较新胜 cred 旧墓碑");
    // webNoRefresh 绑基址
    ok(ResidualFixLogic.webNoRefreshActive(true, now-1000, "https://a.example.com", "https://a.example.com", "", now), "同基址 TTL 内生效");
    ok(!ResidualFixLogic.webNoRefreshActive(true, now-1000, "https://old.example.com", "https://new.example.com", "https://new.example.com", now), "换基址后旧 404 标记不挡新基址");
    ok(ResidualFixLogic.webNoRefreshActive(true, now-1000, "https://api.example.com", "https://a.example.com", "https://api.example.com", now), "绑 API 基址也生效");
    ok(!ResidualFixLogic.webNoRefreshActive(true, now-90000000L, "https://a.example.com", "https://a.example.com", "", now), "TTL 过期不生效");
    ok(ResidualFixLogic.webNoRefreshActive(true, now-1000, "", "https://a.example.com", "", now), "legacy 未绑基址兼容生效");
    JSONObject patch = new JSONObject(); patch.put("webNoRefresh", true); patch.put("webNoRefreshAt", now);
    ResidualFixLogic.stampWebNoRefreshOrigin(patch, "https://a.example.com");
    ok("https://a.example.com".equals(patch.optString("webNoRefreshOrigin","")), "落盘盖基址戳");
    // 2 Job 判定: relogin/expired/skipped 终局不重试不标 done; manual 真剩余重试
    ok(ResidualFixLogic.checkinOutcomeDecision(false,false,0,0,0,0,1,0,0,false)==2, "reloginCk 单独=终局不标done不重试");
    ok(ResidualFixLogic.checkinOutcomeDecision(false,false,1,0,0,0,1,0,0,false)==1, "真 manual 剩余仍重试");
    ok(ResidualFixLogic.checkinOutcomeDecision(false,false,0,0,0,2,0,0,0,false)==2, "expired 单独=终局不标done");
    ok(ResidualFixLogic.checkinOutcomeDecision(false,false,0,0,0,0,0,0,0,false)==0, "全清=标done");
    ok(ResidualFixLogic.checkinOutcomeDecision(false,true,0,0,0,0,0,0,0,false)==3, "noEligible 不标done不重试");
    ok(ResidualFixLogic.checkinOutcomeDecision(true,false,0,0,0,0,0,0,0,false)==1, "threw 重试");
    ok(ResidualFixLogic.checkinOutcomeDecision(false,false,1,1,0,0,0,0,0,false)==2, "pageModeTerminal manual 不重试空转");
    // 3 probeVerified
    JSONObject pr = new JSONObject(); pr.put("via","bearer"); pr.put("bearer","tok1234567890");
    ok(ResidualFixLogic.probeVerified(pr), "probe bearer via=verified 补 sessionOk");
    pr = new JSONObject(); pr.put("bearer","tok1234567890"); pr.put("hasCookie",true);
    ok(!ResidualFixLogic.probeVerified(pr), "只有 bearer/hasCookie 无 hit 不假 verified");
    pr = new JSONObject(); JSONObject rb=new JSONObject(); rb.put("access_token","at1234567890"); pr.put("refreshed",rb);
    ok(ResidualFixLogic.probeVerified(pr), "probe refreshed access_token=verified");
    pr = new JSONObject(); JSONArray hits=new JSONArray(); JSONObject h=new JSONObject();
    h.put("path","/api/user/self"); h.put("status",200); h.put("body","{\\"id\\":1}"); hits.put(h); pr.put("hits",hits);
    ok(ResidualFixLogic.probeVerified(pr), "probe 数据 hit 2xx=verified");
    pr = new JSONObject(); hits=new JSONArray(); h=new JSONObject();
    h.put("path","/api/status"); h.put("status",200); h.put("body","{}"); hits.put(h); pr.put("hits",hits);
    ok(!ResidualFixLogic.probeVerified(pr), "只有 /api/status 不算 verified");
    // 过期 cookie 删除
    JSONObject obj=new JSONObject(); obj.put("session","v1"); obj.put("old","v2"); obj.put("keep","v3");
    JSONObject attrs=new JSONObject();
    JSONObject ao=new JSONObject(); ao.put("expiresAt",now-1000); ao.put("attrsKnown",true); attrs.put("old",ao);
    JSONObject ak=new JSONObject(); ak.put("expiresAt",now+100000); ak.put("attrsKnown",true); attrs.put("keep",ak);
    int pruned = ResidualFixLogic.pruneExpiredCookies(obj, attrs, now);
    ok(pruned==1 && !obj.has("old") && !attrs.has("old") && obj.has("keep") && obj.has("session"), "过期 cookie 从槽+属性表删除");
    // session cookie 识别放宽
    ok(ResidualFixLogic.isSessionCookieName("xyz_sso_ticket","abcdefgh12345678"), "未知 sso_ticket 识别");
    ok(ResidualFixLogic.isSessionCookieName("member_credential","abcdefgh12345678"), "未知 credential 识别");
    ok(ResidualFixLogic.isSessionCookieName("opaque","eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123"), "JWT 值形状识别");
    ok(ResidualFixLogic.isSessionCookieName("__Secure-next-auth.session-token","abcdefgh12345678"), "next-auth 识别");
    ok(!ResidualFixLogic.isSessionCookieName("cf_clearance","abcdefgh12345678"), "cf_clearance 非会话");
    ok(!ResidualFixLogic.isSessionCookieName("_ga","GA1.2.123456789"), "统计 cookie 非会话");
    ok(!ResidualFixLogic.isSessionCookieName("theme","dark-dark-dark"), "偏好 cookie 非会话");
    ok(!ResidualFixLogic.isSessionCookieName("csrf_token","abcdefgh12345678"), "孤立 csrf 非会话");
    // legacy 全局槽清除判定
    ok(ResidualFixLogic.shouldRemoveLegacyGlobal("", "ak1", "github:alice", "github:alice", false, false), "legacy 身份=已清身份则删");
    ok(ResidualFixLogic.shouldRemoveLegacyGlobal("", "ak1", "", "", false, false), "legacy 无绑定无 peer 则删");
    ok(!ResidualFixLogic.shouldRemoveLegacyGlobal("", "ak1", "github:bob", "github:alice", false, true), "legacy 属他人且 peer 在用不删");
    ok(!ResidualFixLogic.shouldRemoveLegacyGlobal("ak2", "ak1", "github:alice", "github:alice", false, false), "绑他账号不删");
    ok(ResidualFixLogic.shouldRemoveLegacyGlobal("ak1", "ak1", "", "", false, false), "绑本账号删");
    // refresh cookie 名
    ok(ResidualFixLogic.isRefreshCookieName("refresh_token") && ResidualFixLogic.isRefreshCookieName("x-refresh"), "refresh cookie 名识别");
    ok(!ResidualFixLogic.isRefreshCookieName("session"), "session 非 refresh");
    // 4 父域
    List<String> pd = ResidualFixLogic.parentDomains("a.b.example.com");
    ok(pd.contains("b.example.com") && pd.contains("example.com") && !pd.contains("com"), "父域枚举到注册域为止");
    ok(ResidualFixLogic.parentDomains("example.com").isEmpty(), "注册域无父域");
    ok(ResidualFixLogic.parentDomains("127.0.0.1").isEmpty(), "IP 无父域");
    // github 聚合口径
    ok(!ResidualFixLogic.oauthGithubAggregate(false,true,false,false), "live partial 不算已保活");
    ok(!ResidualFixLogic.oauthGithubAggregate(false,false,false,true), "saved partial 不算已保活");
    ok(ResidualFixLogic.oauthGithubAggregate(true,false,false,false), "live full 已保活");
    ok(ResidualFixLogic.oauthGithubAggregate(false,false,true,false), "saved full 已保活");
    ok(!ResidualFixLogic.oauthSlotCountsForAcct("ak2","ak1",false,true), "全局槽绑他账号不计入本账号状态");
    ok(ResidualFixLogic.oauthSlotCountsForAcct("","ak1",false,true), "legacy 未绑计入（兼容）");
    ok(!ResidualFixLogic.oauthSlotCountsForAcct("","ak1",true,true), "legacy multi_user 不计入");
    // 导入 attrs + session 恢复 Max-Age
    JSONObject ck=new JSONObject(); ck.put("session","v1"); ck.put("persist","v2");
    JSONObject at2=new JSONObject(); JSONObject ap=new JSONObject();
    ap.put("attrsKnown",true); ap.put("session",false); ap.put("expiresAt",now+100000); at2.put("persist",ap);
    ResidualFixLogic.fillImportCookieAttrs(ck, at2);
    JSONObject as=at2.optJSONObject("session");
    ok(as!=null && as.optBoolean("attrsKnown",false) && as.optBoolean("session",false), "导入缺属性 cookie 标 session 型");
    ok(at2.optJSONObject("persist").optLong("expiresAt",0)==now+100000, "导入已有属性不覆盖");
    ok(ResidualFixLogic.sessionRestoreMaxAgeSec(as, now)==604800L, "session 恢复有界 7 天 Max-Age 缓解杀进程");
    ok(ResidualFixLogic.sessionRestoreMaxAgeSec(ap, now)==100L, "持久 cookie 按剩余寿命");
    JSONObject aexp=new JSONObject(); aexp.put("attrsKnown",true); aexp.put("session",false); aexp.put("expiresAt",now-1);
    ok(ResidualFixLogic.sessionRestoreMaxAgeSec(aexp, now)==-1L, "过期恢复拒绝");
    // 补签退还上限
    ok(ResidualFixLogic.catchupRefundAllowed(0) && ResidualFixLogic.catchupRefundAllowed(5), "补签退还上限内");
    ok(!ResidualFixLogic.catchupRefundAllowed(6), "补签退还达上限停（防空转）");
    System.out.println("HARNESS pass="+pass+" fail="+fail);
    if (fail>0) System.exit(1);
  }
}`);
let harnessOk = false;
try {
  const javac = fs.existsSync(path.join(os.homedir(), 'sdk/jdk-21/bin/javac'))
    ? path.join(os.homedir(), 'sdk/jdk-21/bin/javac') : 'javac';
  const java = javac.replace(/javac$/, 'java');
  execFileSync(javac, ['-encoding', 'UTF-8', '-d', tmp,
    path.join(tmp, 'org/json/JSONException.java'),
    path.join(tmp, 'org/json/JSONObject.java'),
    path.join(tmp, 'org/json/JSONArray.java'),
    path.join(tmp, 'com/adcc/relaypreview/ResidualFixLogic.java'),
    path.join(tmp, 'com/adcc/relaypreview/Harness.java')], { stdio: 'pipe' });
  const out = execFileSync(java, ['-Dfile.encoding=UTF-8', '-cp', tmp, 'com.adcc.relaypreview.Harness'], { encoding: 'utf8' });
  process.stdout.write(out);
  const m = out.match(/HARNESS pass=(\d+) fail=(\d+)/);
  if (m) { passed += Number(m[1]); failed += Number(m[2]); harnessOk = Number(m[2]) === 0; }
} catch (e) {
  console.log('  FAIL harness 编译/运行: ' + String(e.stdout || e.message || e).slice(0, 600));
  failed++;
}
ok(harnessOk, 'ResidualFixLogic harness 全过');

console.log('\nTOTAL pass=' + passed + ' fail=' + failed);
process.exit(failed ? 1 : 0);
