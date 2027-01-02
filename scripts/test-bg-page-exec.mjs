#!/usr/bin/env node
/*
 * R52/J-37 后台页面模式签到真执行专项测试（真机形状模拟，非真机验证）。
 * 跑法：node scripts/test-bg-page-exec.mjs
 * 方法：BgPageExecLogic 纯判定类配 org.json 桩编译真跑；执行器/锁/守卫/
 * 通知/JS 明示用源码形状断言钉住。真机未验：无 attach 离屏 WebView 的
 * 可见性/Turnstile、Doze 下 Job 存活、CookieManager 落盘、耗电。
 */
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import path from 'node:path';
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

section('源码形状：真执行链路存在且复用前台 ACT_JS');
const kit = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const main = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
ok(exists('native-patch/src/com/adcc/relaypreview/BgPageActExecutor.java'), 'BgPageActExecutor 存在');
ok(exists('native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java'), 'BgPageExecLogic 存在');
const execSrc = exists('native-patch/src/com/adcc/relaypreview/BgPageActExecutor.java')
  ? read('native-patch/src/com/adcc/relaypreview/BgPageActExecutor.java') : '';
ok(execSrc.includes('MainActivity.actJs()'), '复用前台 ACT_JS（无双份实现）');
ok(!execSrc.includes('__JZ_ACT_CB__'), '执行器不复制 ACT_JS 本体');
ok(execSrc.includes('ensureOriginAcctActive'), '执行前切账号会话槽');
ok(execSrc.includes('saveOriginCookieSnapshotChecked'), '执行后回收轮换 Cookie 快照');
ok(execSrc.includes('Looper.getMainLooper()'), 'WebView 主线程创建/操作');
ok(execSrc.includes('.destroy()'), '执行完销毁 WebView');
ok(execSrc.includes('CountDownLatch'), '子线程阻塞等结果');
ok(kit.includes('BgPageActExecutor.execute'), '后台链调用真执行器');
ok(!/wantCheckin =[^;]*!isNeedVisibleBg/.test(kit), 'needVisible 站不再被 Java 门挡在 Rust 外');
ok(kit.includes('pageExecTask'), 'Java 只对 Rust pageExecTask 真执行');
ok(kit.includes('ck_guard|'), 'write-ahead 守卫仍在');
ok(/\n    static String ACT_JS_1/.test(main) && /static String actJs\(\)/.test(main), 'ACT_JS 提升为包内可见供复用（拆段防常量超长）');

section('源码形状：JS 明示与原因码');
const src02 = read('web/src/modules/02-views-render.js');
for (const code of ['page_exec_done', 'page_exec_already', 'page_exec_human', 'page_exec_relogin', 'page_exec_timeout', 'page_exec_mismatch']) {
  ok(src02.includes(code), 'JS 原因文案含 ' + code);
}
ok(/ckPage: st\.ckPage[^}]*webUrl:/s.test(read('web/src/modules/09-native-ops-backup.js')), 'bgMeta 下发 webUrl');
ok(read('native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java').includes('meta.put("webUrl"'), 'DbHelper meta 下发 webUrl');

section('Java 纯判定真跑');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-page-exec-'));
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
  public static String quote(String s){ return "\\""+String.valueOf(s).replace("\\\\","\\\\\\\\").replace("\\"","\\\\\\"")+"\\""; }
}`);
fs.writeFileSync(path.join(tmp, 'org', 'json', 'JSONArray.java'), `
package org.json;
import java.util.*;
public class JSONArray {
  public final ArrayList<Object> list = new ArrayList<Object>();
  public JSONArray() {}
  public JSONArray put(Object v){ list.add(v); return this; }
  public JSONArray put(long v){ list.add(Long.valueOf(v)); return this; }
  public JSONArray put(double v){ list.add(Double.valueOf(v)); return this; }
  public JSONArray put(boolean v){ list.add(Boolean.valueOf(v)); return this; }
  public JSONArray put(int v){ list.add(Integer.valueOf(v)); return this; }
  public int length(){ return list.size(); }
  public Object opt(int i){ return i>=0&&i<list.size()?list.get(i):null; }
  public JSONObject optJSONObject(int i){ Object v=opt(i); return v instanceof JSONObject?(JSONObject)v:null; }
  public String optString(int i, String def){ Object v=opt(i); return v==null?def:String.valueOf(v); }
  public String toString(){ return list.toString(); }
}`);
if (exists('native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java')) {
  fs.copyFileSync(path.join(ROOT, 'native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java'),
    path.join(tmp, 'com', 'adcc', 'relaypreview', 'BgPageExecLogic.java'));
}
fs.writeFileSync(path.join(tmp, 'com', 'adcc', 'relaypreview', 'Harness.java'), `
package com.adcc.relaypreview;
import org.json.*;
public class Harness {
  static int pass=0, fail=0;
  static void ok(boolean c,String n){ if(c){pass++;System.out.println("  PASS "+n);}else{fail++;System.out.println("  FAIL "+n);} }
  static JSONObject act(Object... kv) throws Exception { JSONObject o=new JSONObject(); for(int i=0;i+1<kv.length;i+=2)o.put(String.valueOf(kv[i]),kv[i+1]); return o; }
  public static void main(String[] a) throws Exception {
    JSONObject m;
    m=BgPageExecLogic.mapResult(act("clicked",true,"netOk",true,"netAmt",0.5),500000);
    ok("done".equals(m.optString("outcome"))&&"page_exec_done".equals(m.optString("reasonCode"))&&!m.optBoolean("pageModePending",true)&&m.optBoolean("clearGuard",false)&&Math.abs(m.optDouble("amount",0)-0.5)<1e-9,"clicked+netOk+金额=done");
    m=BgPageExecLogic.mapResult(act("clicked",true,"successHint",true,"netQuota",250000.0),500000);
    ok("done".equals(m.optString("outcome"))&&Math.abs(m.optDouble("amount",0)-0.5)<1e-9,"successHint+quota 折算 done");
    JSONObject nr=new JSONObject(); nr.put("url","https://a.example.com/api/checkin");
    m=BgPageExecLogic.mapResult(act("clicked",true,"netAlready",true,"text","今日已领取","netReq",nr),500000);
    ok("already".equals(m.optString("outcome"))&&"page_exec_already".equals(m.optString("reasonCode")),"clicked+netAlready+已领文案=already");
    m=BgPageExecLogic.mapResult(act("clicked",true,"netHits",1),500000);
    ok("manual".equals(m.optString("outcome"))&&m.optBoolean("ambiguous",false)&&!m.optBoolean("clearGuard",true)&&m.optBoolean("pageModePending",false),"clicked 未确认=ambiguous 保留守卫 pending");
    m=BgPageExecLogic.mapResult(act("challenge",true,"clicked",false),500000);
    ok("manual".equals(m.optString("outcome"))&&"page_exec_human".equals(m.optString("reasonCode"))&&m.optBoolean("clearGuard",false)&&m.optBoolean("pageModePending",false),"人机回落 pending 清守卫");
    m=BgPageExecLogic.mapResult(act("needLogin",true),500000);
    ok("expired".equals(m.optString("outcome"))&&"page_exec_relogin".equals(m.optString("reasonCode"))&&!m.optBoolean("pageModePending",true),"登录失效=expired 不 pending");
    m=BgPageExecLogic.mapResult(act("timeout",true),500000);
    ok(m.optBoolean("ambiguous",false)&&"page_exec_timeout".equals(m.optString("reasonCode"))&&!m.optBoolean("clearGuard",true),"超时未知=ambiguous 不重提");
    m=BgPageExecLogic.mapResult(act("error","load failed"),500000);
    ok(m.optBoolean("ambiguous",false)&&!m.optBoolean("clearGuard",true),"加载错误未知=ambiguous");
    m=BgPageExecLogic.mapResult(act("found",false,"clicked",false),500000);
    ok("page_exec_mismatch".equals(m.optString("reasonCode"))&&m.optBoolean("clearGuard",false),"未找到按钮=页面不符回落");
    m=BgPageExecLogic.mapResult(act("alreadyHint",true,"clicked",false),500000);
    ok(!"already".equals(m.optString("outcome"))&&m.optBoolean("pageModePending",false),"alreadyHint 文案不落戳");
    m=BgPageExecLogic.mapResult(act("already",true,"clicked",false,"text","已签到"),500000);
    ok(!"already".equals(m.optString("outcome")),"未点击 already 无流水不落戳");
    m=BgPageExecLogic.mapResult(act("clicked",true,"netErr","turnstile required"),500000);
    ok("page_exec_human".equals(m.optString("reasonCode")),"netErr 人机回落");
    m=BgPageExecLogic.mapResult(act("clicked",true,"netErr","already checked in"),500000);
    ok(!"done".equals(m.optString("outcome"))&&m.optBoolean("ambiguous",false)&&!m.optBoolean("clearGuard",true),"netErr 不假标 done 且保留守卫");
    m=BgPageExecLogic.mapResult(act("error","load failed","preClick",true),500000);
    ok("page_exec_mismatch".equals(m.optString("reasonCode"))&&m.optBoolean("clearGuard",false),"未点击加载错误清守卫回落");
    m=BgPageExecLogic.mapResult(act("needLogin",true,"clicked",true),500000);
    ok(m.optBoolean("ambiguous",false)&&m.optBoolean("pageModePending",false),"点击后掉线 ambiguous pending");
    m=BgPageExecLogic.mapResult(act("clicked",true,"successHint",true,"netAmt",0.5),500000);
    ok(m.optBoolean("needsBalanceVerify",false),"successHint 单独须 delta 核验");
    m=BgPageExecLogic.mapResult(act("clicked",true,"netAlready",true,"text","今日已领取"),500000);
    ok(!"already".equals(m.optString("outcome")),"already 无签到接口回执不落戳");
    m=BgPageExecLogic.mapResult(act("clicked",true,"netHits",0),500000);
    ok("manual".equals(m.optString("outcome"))&&m.optBoolean("ambiguous",false)&&!m.optBoolean("clearGuard",true)&&m.optBoolean("pageModePending",false)&&m.optBoolean("needsBalanceVerify",false),"C2 后台 clicked netHits=0 ambiguous 不清守卫");
    // URL 同源解析
    JSONObject st=act("siteUrl","https://a.example.com","ckPage","/checkin","checkinPath","/");
    ok("https://a.example.com/checkin".equals(BgPageExecLogic.resolvePageUrl(st)),"ckPage 路径同源");
    st=act("siteUrl","https://a.example.com","ckPage","https://evil.example.net/x","checkinPath","/me");
    ok("https://a.example.com/me".equals(BgPageExecLogic.resolvePageUrl(st)),"跨源 ckPage 拦截回落 checkinPath");
    st=act("siteUrl","https://a.example.com","webUrl","https://a.example.com/welfare","checkinPath","/");
    ok("https://a.example.com/welfare".equals(BgPageExecLogic.resolvePageUrl(st)),"webUrl 深链");
    st=act("siteUrl","https://a.example.com","ckPage","javascript:alert(1)","checkinPath","/c");
    ok("https://a.example.com/c".equals(BgPageExecLogic.resolvePageUrl(st)),"javascript: 拦截");
    JSONObject found=new JSONObject(); found.put("kind","page"); found.put("url","https://a.example.com/found");
    st=act("siteUrl","https://a.example.com","ckFound",found,"checkinPath","/");
    ok("https://a.example.com/found".equals(BgPageExecLogic.resolvePageUrl(st)),"ckFound 发现页");
    // hint 清洗
    JSONArray steps=new JSONArray();
    for(int i=0;i<6;i++){ JSONObject s=new JSONObject(); s.put("text","步"+i); steps.put(s); }
    JSONObject anc=new JSONObject(); anc.put("kw","  签到  领取 "); anc.put("ctx","福利中心");
    st=act("siteUrl","https://a.example.com","ckSteps",steps,"ckBtnAnchor",anc,"ckBtnSelector"," #ck ","ckNeedVisible",true);
    JSONObject hint=BgPageExecLogic.buildHint(st);
    ok(hint!=null&&hint.optJSONArray("steps")!=null&&hint.optJSONArray("steps").length()==4,"steps 上限 4");
    ok(hint!=null&&hint.optJSONObject("anchor")!=null&&"签到 领取".equals(hint.optJSONObject("anchor").optString("kw")),"anchor kw 清洗");
    ok(hint!=null&&hint.optLong("delayMs",0)==0&&hint.optInt("needVisible",0)==1,"安全验证型 hint 带 needVisible 且无逐站硬编码延迟");
    // LiZi 后台形状：自定义全等 + 圈选区域 + 来源标记进 hint，人机等待放宽到后台预算内
    JSONObject region=new JSONObject(); region.put("x",0.5); region.put("y",0.4); region.put("w",0.5); region.put("h",0.25);
    st=act("siteUrl","https://lizi.example.com","ckBtnText","立即签到","ckBtnTextSrc","manual","ckBtnRegion",region,"ckNeedVisible",true);
    hint=BgPageExecLogic.buildHint(st);
    ok(hint!=null&&"立即签到".equals(hint.optString("text"))&&"manual".equals(hint.optString("textFrom")),"LiZi hint 带自定义全等字眼+来源");
    ok(hint!=null&&hint.optJSONObject("region")!=null&&Math.abs(hint.optJSONObject("region").optDouble("x",0)-0.5)<1e-9,"LiZi hint 带已存圈选区域");
    ok(hint!=null&&hint.optInt("chWaitSec",0)==25,"后台 hint 人机等待 25s（60s 预算内，前台默认 14s 不变）");
    JSONObject hint0=BgPageExecLogic.buildHint(act("siteUrl","https://a.example.com"));
    ok(hint0!=null&&hint0.optInt("chWaitSec",0)==25,"无自定义配置站后台 hint 仍带 chWaitSec");
    m=BgPageExecLogic.mapResult(act("needRegion",true,"clicked",false),500000);
    ok("manual".equals(m.optString("outcome"))&&m.optBoolean("pageModePending",false)&&m.optBoolean("clearGuard",false)&&!m.optBoolean("ambiguous",true),"needRegion 后台不猜点清守卫回落圈选");
    m=BgPageExecLogic.mapResult(act("challenge",true,"clicked",true),500000);
    ok("page_exec_human".equals(m.optString("reasonCode"))&&m.optBoolean("ambiguous",false)&&!m.optBoolean("clearGuard",true),"点击后撞人机 ambiguous 保留守卫不重提");
    ok(BgPageExecLogic.attemptAllowed(0)&&BgPageExecLogic.attemptAllowed(2)&&!BgPageExecLogic.attemptAllowed(3),"每日真执行上限 3 次");
    ok(BgPageExecLogic.deltaCredited(10.0,10.5,null)&&!BgPageExecLogic.deltaCredited(10.0,10.0,null)
      &&BgPageExecLogic.deltaCredited(10.0,10.5,0.5)&&!BgPageExecLogic.deltaCredited(10.0,20.0,0.5)
      &&!BgPageExecLogic.deltaCredited(null,10.5,null),"余额 delta 核验口径");
    System.out.println("HARNESS pass="+pass+" fail="+fail);
    if(fail>0)System.exit(1);
  }
}`);
const javac = fs.existsSync(path.join(os.homedir(), 'sdk/jdk-21/bin/javac'))
  ? path.join(os.homedir(), 'sdk/jdk-21/bin/javac') : 'javac';
const java = javac.replace(/javac$/, 'java');
try {
  execFileSync(javac, ['-encoding', 'UTF-8', '-d', tmp,
    path.join(tmp, 'org/json/JSONException.java'), path.join(tmp, 'org/json/JSONObject.java'),
    path.join(tmp, 'org/json/JSONArray.java'),
    path.join(tmp, 'com/adcc/relaypreview/BgPageExecLogic.java'),
    path.join(tmp, 'com/adcc/relaypreview/Harness.java')], { stdio: 'pipe' });
  const out = execFileSync(java, ['-cp', tmp, 'com.adcc.relaypreview.Harness'], { encoding: 'utf8' });
  process.stdout.write(out);
  const mm = /HARNESS pass=(\d+) fail=(\d+)/.exec(out);
  if (mm) { passed += Number(mm[1]); failed += Number(mm[2]); }
} catch (e) {
  failed++;
  console.log('  FAIL Java 纯判定编译/运行: ' + String(e.stdout || '') + String(e.stderr || e.message || ''));
}
const job = read('native-patch/src/com/adcc/relaypreview/BgTaskJobService.java');
const executor = read('native-patch/src/com/adcc/relaypreview/BgPageActExecutor.java');
ok(executor.includes('hasStationProxy') && !executor.includes('resolveProxySpec'), 'proxy direct not skipped');
ok(executor.includes('public static final class Sink'), 'Sink public static');
ok(executor.includes('EXECUTING_ORIGINS') && main.includes('isOriginExecuting'), 'origin mutex gate');
ok(executor.includes('destroyDeadline') && executor.includes('genWatchdog'), 'destroy confirm + gen watchdog');
ok(kit.includes('res.optBoolean("refOk", false)'), 'fresh baseline only');
ok(kit.includes('committedEnd.toString()'), 'cred CAS expected advance');
ok(job.includes('pageModeTerminal'), 'terminal pending no retry spin');

section('LiZi 后台形状：meta 下发 + ACT 两层 iframe 自定义全等 disabled→enabled');
{
  const src09 = read('web/src/modules/09-native-ops-backup.js');
  const design = read('design-final.html');
  const db = read('native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java');
  ok(/ckBtnText: st\.ckBtnText \|\| ''[\s\S]{0,400}ckBtnRegion:/.test(src09), 'bgMeta(JS) 下发 ckBtnRegion');
  ok(/ckBtnText: st\.ckBtnText \|\| ''[\s\S]{0,400}ckBtnRegion:/.test(design), 'bgMeta(design-final) 下发 ckBtnRegion');
  ok(/ckBtnTextSrc:/.test(src09) && /ckAnchorKwSrc:/.test(src09), 'bgMeta(JS) 下发自定义来源标记');
  ok(db.includes('meta.put("ckBtnRegion"') && db.includes('meta.put("ckBtnTextSrc"')
    && db.includes('meta.put("ckAnchorKwSrc"'), 'DbHelper meta 下发 region+来源标记（杀 App 后 DB 路径）');

  // ACT_JS 抽取（与 test-lizi 同法）+ 最小 fake DOM 真跑 findCustomExact/scRaw
  const extractJavaJs = (rel, name) => {
    const s = read(rel);
    const seg = (n) => {
      const mm = new RegExp(n + '\\s*=\\s*([\\s\\S]*?);\\s*\\n').exec(s);
      if (!mm) return null;
      return [...mm[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1])
        .map((l) => l.replace(/\\(.)/g, (a, c) =>
          ({ n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'" }[c] || c))).join('');
    };
    const p1 = seg(name + '_1'), p2 = seg(name + '_2');
    if (p1 !== null && p2 !== null) return p1 + p2;
    throw new Error('未找到 ' + name);
  };
  const extractFn = (text, name) => {
    const m = new RegExp('function\\s+' + name + '\\s*\\(').exec(text);
    if (!m) throw new Error('未找到函数 ' + name);
    let i = text.indexOf('{', m.index), depth = 0, inStr = null, esc = false, inRe = false, inCls = false;
    for (; i < text.length; i++) {
      const c = text[i], p = text[i - 1];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === inStr) inStr = null; continue; }
      if (inRe) {
        if (esc) esc = false; else if (c === '\\') esc = true;
        else if (c === '[') inCls = true; else if (c === ']') inCls = false;
        else if (c === '/' && !inCls) inRe = false;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
      if (c === '/' && /[(,=:[!&|?{};]/.test(p || '')) { inRe = true; continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) return text.slice(m.index, i + 1); }
    }
    throw new Error('提取不完整 ' + name);
  };
  const act = extractJavaJs('native-patch/src/com/adcc/relaypreview/MainActivity.java', 'ACT_JS');
  ok(/allDocsMeta[\s\S]{0,1200}depth>=5/.test(act) && act.includes('f.contentDocument'),
    'ACT allDocsMeta 递归同源 iframe（depth 上限 5）');
  ok(/function qaAll\(sel\)\{var out=\[\],ds=allDocs\(\)/.test(act), 'ACT qaAll 跨全部递归文档查询');
  ok(act.includes('cw<chWaitN') && /chWaitSec/.test(act), 'ACT 人机等待认 hint chWaitSec（后台放宽）');
  ok(!act.includes('cw<14'), 'ACT 人机等待不再写死 14');

  class El {
    constructor(tag, text, opts = {}) {
      this.tagName = tag.toUpperCase(); this.nodeType = 1; this._text = text || '';
      this.children = []; this.parentElement = null; this.disabled = !!opts.disabled;
      this.className = opts.className || ''; this.id = ''; this._attrs = opts.attrs || {};
      this._cursor = opts.cursor || ''; this.clicks = 0; this.ownerDocument = null;
      this.style = {}; this.hidden = false; this.src = opts.src || '';
      this.contentDocument = opts.contentDocument || null;
    }
    append(c) { c.parentElement = this; c.ownerDocument = this.ownerDocument; this.children.push(c); return c; }
    get textContent() { return [this._text, ...this.children.map((c) => c.textContent)].filter(Boolean).join(' '); }
    get innerText() { return this.textContent; }
    getAttribute(k) { return k in this._attrs ? this._attrs[k] : null; }
    hasAttribute(k) { return k in this._attrs; }
    querySelectorAll() { return []; }
    querySelector() { return null; }
    click() { this.clicks++; }
    get isConnected() { return true; }
    scrollIntoView() {}
    getBoundingClientRect() { return { width: 120, height: 40, left: 10, top: 10, right: 130, bottom: 50 }; }
    contains(e) { let n = e; while (n) { if (n === this) return true; n = n.parentElement; } return false; }
    getClientRects() { return [this.getBoundingClientRect()]; }
  }
  try {
    const win = {
      innerWidth: 390, innerHeight: 800,
      getComputedStyle: (e) => ({ cursor: e._cursor || '', display: 'block', visibility: 'visible',
        opacity: '1', pointerEvents: 'auto', position: 'static' }),
    };
    const ctx = vm.createContext({ console, Date, Math, JSON, Number, String, Object, Array, window: win });
    for (const v of ['CL', 'EXACT', 'STRONG', 'AL', 'BD', 'DEL_BD', 'INTER_SEL', 'WEAK_ACT', 'WEAK_LBL', 'LOAD_RE', 'IGN', 'BADREQ', 'CKURL']) {
      const m = new RegExp('var ' + v + '=([^;]+);').exec(act);
      if (m) vm.runInContext('var ' + v + '=' + m[1] + ';', ctx);
    }
    ctx.vs = (e) => (e ? 1 : 0);
    ctx.__all = []; ctx.qaAll = () => ctx.__all.slice();
    ctx.triedEls = []; ctx.disSeen = []; ctx.clickedNavs = {};
    ctx.__metaCache = null; ctx.__metaAt = 0; ctx.__exactMissAt = 0; ctx.__exactMissSig = '';
    ctx.__exactForce = 0; ctx.__regionJustPicked = 0; ctx.startAt = Date.now(); ctx.preDelayMs = 0;
    ctx.D = { body: { innerText: '', textContent: '', children: [] } };
    ctx.allDocs = () => [{ querySelectorAll: () => [] }];
    ctx.hasSkeleton = () => 0;
    let chOn = 1; ctx.chDom = () => chOn; ctx.cf = () => (chOn ? 0 : 1);
    for (const fn of ['tx', 'isDis', 'innerBtnOf', 'innerDisOf', 'inNav', 'isActTab', 'elKey',
      'isTabLike', 'btnKind', 'candScore', 'userKws', 'userHit', 'isStructInter', 'findStructBtn',
      'findStructBtns', 'preferStructBtn', 'markTried', 'isTried', 'findNextCand', 'hasBtnDesc',
      'elDist', 'noteRaw', 'pathQ', 'normFuz', 'splitKw', 'elCtxText', 'ctxOverlap', 'posScore',
      'isCardLike', 'findByAnchor', 'scRaw', 'sc', 'inTabTitle', 'isOperable', 'customTag',
      'regionBtnOf', 'exactCustomBtn', 'structKind', 'srcTag', 'elDesc', 'disWait', 'allDocsMeta',
      'bodyAll', 'findCustomExact', 'findCustomVariant', 'normCustomTxt', 'customVariantKind', 'isRealControl', 'isBadAncestor', 'topRect', 'normRegion',
      'inCkRegion', 'regionBtnIn', 'exactStable', 'waitWord', 'regionPrompt',
      'resolveExactTarget', 'docFrameItem', 'stripDynAmt']) {
      try { vm.runInContext(extractFn(act, fn), ctx); } catch (e) { /* 缺失在断言暴露 */ }
    }
    // 两层 iframe 形状：顶层 sidebar「每日签到」span + doc2 真按钮「立即签到」disabled
    const doc2 = { body: { innerText: '立即签到', children: [1] }, readyState: 'complete', querySelectorAll: () => [] };
    const doc1 = { body: { innerText: '', children: [1] }, readyState: 'complete', querySelectorAll: () => [] };
    const sidebar = new El('span', '每日签到', { className: 'sidebar-item' });
    const btn = new El('button', '立即签到', { disabled: true });
    btn.ownerDocument = doc2; sidebar.ownerDocument = ctx.D;
    ctx.__all = [sidebar, btn];
    ctx.H = { text: '立即签到', textSrc: 'ckBtnText', textFrom: 'manual', needVisible: 1, chWaitSec: 25,
      region: { x: 0, y: 0, w: 1, h: 1 } };
    const found = ctx.findCustomExact();
    ok(found && found.e === btn && found.by === 'exact-text' && found.dis === 1,
      '后台形状：两层 iframe 内自定义全等命中真按钮（disabled 标记，不点 sidebar）');
    const wait = ctx.sc();
    ok(!wait.c && wait.waitEnable === 1, '后台形状：Turnstile 未过+disabled→waitEnable 等待不点');
    chOn = 0; btn.disabled = false;
    const ready = ctx.sc();
    ok(ready.c && ready.c.e === btn && ready.c.by === 'exact-text',
      '后台形状：token 到+enabled→全等按钮可点');
    ctx.__all = [sidebar]; ctx.startAt = Date.now() - 10000;
    const miss = ctx.sc();
    ok(!miss.c && miss.needRegion === 1, '后台形状：全等未找到→needRegion 回落圈选不评分猜点');
  } catch (e) {
    ok(false, 'LiZi 后台形状模拟异常：' + e.message);
  }
}
console.log('\nTOTAL pass=' + passed + ' fail=' + failed);
process.exit(failed ? 1 : 0);
