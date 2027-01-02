#!/usr/bin/env node
/*
 * LiZi 签到无反应修复专项测试（真机形状模拟，非真机验证）。
 * 跑法：node scripts/test-lizi-checkin.mjs
 * 选型：放 scripts/ 与 test-bg-page-exec / test-j18-vpn-gate 同级，
 * 不并入 web/test 链（本测试跨 web 纯函数 + 原生 AUTOCK/ACT 两份脚本）。
 * 方法：抽真实函数实跑——守卫决策/回落决策/dry 判定（04）、
 * runVisibleCheckinRelay 全函数配桩（守卫预置/CF 超时/已点击无回执）、
 * 原生 innerBtnOf 选择器 + ckClickGate 点击门配最小 fake DOM；
 * 源码断言只作辅助（日志点位、超时回传、硬编码清零）。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
}
function section(t) { console.log('\n== ' + t); }

/* 从 JS 源码抽一个具名函数（花括号配平，跳过字符串/正则字面量近似） */
function extractFn(text, name) {
  const m = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(text);
  if (!m) throw new Error('未找到函数 ' + name);
  let i = text.indexOf('{', m.index), depth = 0, inStr = null, esc = false, inRe = false, inCls = false;
  for (; i < text.length; i++) {
    const c = text[i], p = text[i - 1];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === inStr) inStr = null; continue; }
    if (inRe) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '[') inCls = true;
      else if (c === ']') inCls = false;
      else if (c === '/' && !inCls) inRe = false;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '/' && /[(,=:[!&|?{};]/.test(p || '')) { inRe = true; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return text.slice(m.index, i + 1); }
  }
  throw new Error('提取不完整 ' + name);
}
/* 从 Java 源码抽字符串常量拼接成的 JS（AUTOCK_JS / ACT_JS） */
function extractJavaJs(rel, name) {
  const s = read(rel);
  // 长脚本拆 _1/_2 两段常量（Java 常量字符串 65535 上限），拼接还原
  const seg = (n) => {
    const mm = new RegExp(n + '\\s*=\\s*([\\s\\S]*?);\\s*\\n').exec(s);
    if (!mm) return null;
    return [...mm[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1])
      .map((l) => l.replace(/\\(.)/g, (a2, c) =>
        ({ n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'" }[c] || c))).join('');
  };
  const p1 = seg(name + '_1'), p2 = seg(name + '_2');
  if (p1 !== null && p2 !== null) return p1 + p2;
  const m = new RegExp(name + '\\s*=\\s*([\\s\\S]*?);\\s*\\n\\s*// ==').exec(s);
  if (!m) throw new Error('未找到 ' + name);
  const lits = [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]);
  return lits.map((l) => l.replace(/\\(.)/g, (a, c) =>
    ({ n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'" }[c] || c))).join('');
}
function loadFns(file, names, globals) {
  const text = read(file);
  const ctx = vm.createContext(Object.assign(
    { console, setTimeout, clearTimeout, Promise, Date, Math, JSON, Number, String, Object, Array, ckIsAbortedNow: () => false }, globals || {}));
  vm.runInContext(names.map((n) => extractFn(text, n)).join('\n'), ctx);
  return ctx;
}

const M04 = 'web/src/modules/04-checkin-engine.js';
const M03 = 'web/src/modules/03-adapters-refresh.js';
const LOGIN = 'native-patch/src/com/adcc/relaypreview/LoginActivity.java';
const MAIN = 'native-patch/src/com/adcc/relaypreview/MainActivity.java';

/* ---------- fake DOM（最小：选择器目标选择只依赖树/文本/禁用/可见） ---------- */
class El {
  constructor(tag, text, opts) {
    opts = opts || {};
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this._text = text || '';
    this.children = [];
    this.parentElement = null;
    this.disabled = !!opts.disabled;
    this.className = opts.className || '';
    this.id = opts.id || '';
    this._attrs = opts.attrs || {};
    this._cursor = opts.cursor || '';
    this._rect = opts.rect || null;
    this._visible = opts.visible !== false;
    this.clicks = 0;
    this.ownerDocument = null;
    this.style = opts.style || {};
    this.contentDocument = opts.contentDocument || null;
    this.contentWindow = opts.contentWindow || null;
    this.src = opts.src || '';
    this.hidden = !!opts.hidden;
  }
  append(c) { c.parentElement = this; c.ownerDocument = this.ownerDocument; this.children.push(c); return c; }
  get textContent() { return [this._text, ...this.children.map((c) => c.textContent)].filter(Boolean).join(' '); }
  get innerText() { return this.textContent; }
  getAttribute(k) { return k in this._attrs ? this._attrs[k] : null; }
  hasAttribute(k) { return k in this._attrs; }
  matchesSel(sel) {
    return String(sel || '').split(',').some((part) => {
      part = part.trim(); if (!part) return false;
      if (part === '*') return true;
      let rest = part;
      const tagM = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
      if (tagM) { if (this.tagName !== tagM[0].toUpperCase()) return false; rest = rest.slice(tagM[0].length); }
      while (rest.length) {
        let m;
        if ((m = rest.match(/^\.([a-zA-Z0-9_-]+)/))) {
          if (!String(this.className || '').split(/\s+/).includes(m[1])) return false;
        } else if ((m = rest.match(/^#([a-zA-Z0-9_-]+)/))) {
          if (this.id !== m[1]) return false;
        } else if ((m = rest.match(/^\[([a-zA-Z-]+)(?:([*^$]?=)["']?([^"'\]]*)["']?\s*i?)?\]/))) {
          const v = m[1] === 'class' ? String(this.className || '')
            : m[1] === 'id' ? this.id : this.getAttribute(m[1]);
          if (v == null) return false;
          if (m[2] === '=' && String(v) !== m[3]) return false;
          if (m[2] === '*=' && !String(v).toLowerCase().includes(String(m[3]).toLowerCase())) return false;
          if (m[2] === '^=' && !String(v).startsWith(m[3])) return false;
          if (m[2] === '$=' && !String(v).endsWith(m[3])) return false;
        } else if ((m = rest.match(/^:[a-z-]+(?:\([^)]*\))?/))) {
          /* 伪类近似放行 */
        } else return false;
        rest = rest.slice(m[0].length);
      }
      return true;
    });
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (e) => { for (const c of e.children) { if (!sel || c.matchesSel(sel)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  removeAttribute(k) { delete this._attrs[k]; }
  remove() { if (this.parentElement) { const i = this.parentElement.children.indexOf(this); if (i >= 0) this.parentElement.children.splice(i, 1); } }
  appendChild(c) { return this.append(c); }
  click() { this.clicks++; }
  get isConnected() { return true; }
  closest(sel) { let e=this; while(e){ const r=e.getAttribute&&e.getAttribute('role'); if(/tablist/.test(sel)&&r==='tablist')return e; if(/\bnav\b/.test(sel)&&e.tagName==='NAV')return e; if(/header/.test(sel)&&e.tagName==='HEADER')return e; if(/aside/.test(sel)&&e.tagName==='ASIDE')return e; if(/\[role=menu\]/.test(sel)&&r==='menu')return e; if(/\[role=menubar\]/.test(sel)&&r==='menubar')return e; if(/sidebar|sidenav|navbar/.test(sel)&&/sidebar|sidenav|navbar/i.test(e.className||''))return e; if(/\[class\*=menu i\]/.test(sel)&&/menu/i.test(e.className||''))return e; e=e.parentElement; } return null; }
  scrollIntoView() {}
  getBoundingClientRect() { return this._rect || { width: 120, height: 40, left: 10, top: 10, right: 130, bottom: 50 }; }
  contains(e) { let n=e; while(n){ if(n===this) return true; n=n.parentElement; } return false; }
  getClientRects() { return [this.getBoundingClientRect()]; }
}
function nativeCtx(jsText) {
  const win = {
    innerWidth: 390, innerHeight: 800,
    getComputedStyle: (e) => ({
      cursor: e._cursor || (e.style && e.style.cursor) || '',
      display: (e.style && e.style.display) || (e._visible === false ? 'none' : 'block'),
      visibility: (e.style && e.style.visibility) || 'visible',
      opacity: (e.style && e.style.opacity) || '1',
      pointerEvents: (e.style && e.style.pointerEvents) || 'auto',
      position: (e.style && e.style.position) || 'static',
    }),
  };
  const ctx = vm.createContext({ console, Date, Math, JSON, Number, String, Object, Array, window: win });
  // 真实正则词库 + tx/isDis 从原生脚本抽，vs 用 fake 可见标志（布局不在本测范围）
  for (const v of ['CL', 'EXACT', 'STRONG', 'AL', 'BD', 'DEL_BD', 'INTER_SEL']) {
    const m = new RegExp('var ' + v + '=([^;]+);').exec(jsText);
    if (!m) throw new Error('原生脚本缺 var ' + v);
    vm.runInContext('var ' + v + '=' + m[1] + ';', ctx);
  }
  vm.runInContext(extractFn(jsText, 'tx'), ctx);
  vm.runInContext(extractFn(jsText, 'isDis'), ctx);
  ctx.vs = (e) => (e && e._visible !== false ? 1 : 0);
  vm.runInContext(extractFn(jsText, 'innerBtnOf'), ctx);
  vm.runInContext(extractFn(jsText, 'innerDisOf'), ctx);
  vm.runInContext(extractFn(jsText, 'ckClickGate'), ctx);
  ctx.__all = [];
  ctx.qaAll = () => ctx.__all.slice();
  ctx.triedEls = []; ctx.disSeen = []; ctx.net = { raw: 0, hits: 0 }; ctx.clicked = 1; ctx.armedClick = 1;
  ctx.H = {}; ctx.clickedNavs = {}; ctx.__metaCache = null; ctx.__metaAt = 0; ctx.__exactMissAt = 0; ctx.__exactMissSig = ''; ctx.__exactForce = 0; ctx.__regionCleared = 0; ctx.startAt = Date.now(); ctx.preDelayMs = 0;
  ctx.D = { body: { innerText: '', textContent: '', children: [] } }; ctx.chDom = () => 0; ctx.cf = () => 0; ctx.hasSkeleton = () => 0; ctx.__regionJustPicked = 0; ctx.allDocs = () => [{ querySelectorAll: () => [] }];
  for (const fn of ['inNav','isActTab','elKey','isTabLike','btnKind','candScore','userKws','userHit','isStructInter','findStructBtn','findStructBtns','preferStructBtn','ckRetryDecision','markTried','isTried','findNextCand','hasBtnDesc','elDist','noteRaw','pathQ','normFuz','splitKw','elCtxText','ctxOverlap','posScore','isCardLike','findByAnchor','scRaw','sc','inTabTitle','isOperable','customTag','regionBtnOf','exactCustomBtn','structKind','srcTag','elDesc','disWait','allDocsMeta','bodyAll','findCustomExact','findCustomVariant','normCustomTxt','customVariantKind','isRealControl','isBadAncestor','topRect','normRegion','inCkRegion','regionBtnIn','exactStable','waitWord','regionPrompt','resolveExactTarget','docFrameItem','stripDynAmt']) {
    try { vm.runInContext(extractFn(jsText, fn), ctx); } catch (e) { /* 红阶段缺失 */ }
  }
  for (const v of ['WEAK_ACT','WEAK_LBL','LOAD_RE','IGN','BADREQ','CKURL']) {
    const m = new RegExp('var ' + v + '=([^;]+);').exec(jsText);
    if (m) vm.runInContext('var ' + v + '=' + m[1] + ';', ctx);
  }
  return ctx;
}

/* ---------- relay 全函数配桩 ---------- */
function relayHarness(ckResult, evidence) {
  const log = [];
  const st = { name: 'LiZi Ai', ckNeedVisible: true, ckPage: '/checkin', siteUrl: 'https://lizi.example.com' };
  const ctx = loadFns(M04, ['ckGuardDecision', 'ckFallbackDecision', 'ckGuardActionForOutcome',
    'ckDiagLog', 'ckGuardGate', 'fmtChTag', 'dropLearnedCkApiAfterChallenge', 'prepareAccountWebRequest', 'runVisibleCheckinRelay'], {
    sameOriginUrlResolve: (s, u) => u,
    ckSubmitGuardTs: () => 1700000000000,
    ckSubmittedUnconfirmed: () => true,
    ckGuardBlocks: () => true, // 旧路径：守卫预置盲拦（红）
    ckResolveGuardEvidence: async () => evidence,
    ckClearSubmitGuard: () => log.push('clearGuard'),
    ckMarkSubmitted: () => log.push('markGuard'),
    buildCkHint: (s, extra) => Object.assign({ needVisible: 1 }, extra || {}),
    acctDisplayName: () => 'LiZi Ai',
    activeAcctOf: () => ({}),
    acctKeyOf: () => 'ak1',
    tipMsg: (t) => log.push('tip:' + t),
    withOriginWebLock: async (org, fn) => fn(),
    switchRefreshSession: async () => true,
    switchNativeAcctSession: () => {},
    syncAcctWebStorage: async () => {},
    getCred: () => ({}),
    siteOrigin: () => 'https://lizi.example.com',
    openWebNative: async (url, mode, title, hint) => {
      log.push('open:' + mode + ':resume=' + !!(hint && hint.resume));
      return { ok: true, ckResult };
    },
    saveTaughtCkPage: () => false,
    describeTaughtCk: () => '',
    verifyBalanceCredited: async () => ({ credited: false }),
    verifyReloginCheckinLog: async () => null,
    ckConfirmAlreadyByLog: async () => null,
    recordCkIncome: () => log.push('income'),
    markCheckinDone: () => log.push('stamp'),
    saveStations: () => {},
    fmtMoneyDelta: () => '+1',
    ckClaimedText: () => false,
    hasCustomCheckinPage: () => true,
    hasWebBridge: () => true,
    ckDiagLog: (s, msg) => log.push('diag:' + msg),
    pushLocalDiag: () => {},
    diagSwallow: () => {},
  });
  return { ctx, st, log };
}

async function main() {
  /* ① 守卫预置 + 状态证实未签 → 续跑 autock，而非 browse/盲拦 */
  section('① 守卫预置+证实未签→续跑 autock');
  try {
    const { ctx, st, log } = relayHarness(
      { clicked: true, netOk: true, netAmt: 1, netHits: 1, chPassed: true, text: '立即签到' },
      { state: 'unchecked', source: 'status' });
    const d = ctx.ckGuardDecision({ guardTs: 1700000000000, evidence: { state: 'unchecked' } });
    ok(d.action === 'clear-proceed' && d.clearGuard === true, '守卫决策：证实未签→清守卫续跑');
    const r = await ctx.runVisibleCheckinRelay(st, 'https://lizi.example.com/checkin', 10, {});
    ok(log.some((x) => x.startsWith('open:autock')), 'relay 真开 autock 页（非 browse/盲拦）log=' + log.join(','));
    ok(log.indexOf('clearGuard') >= 0 && log.indexOf('clearGuard') < log.findIndex((x) => x.startsWith('open:')),
      '开页前先清旧守卫');
    ok(r && r.kind === 'done', '续跑点击+金额回执→done');
    const fb = ctx.ckFallbackDecision({ gck: { kind: 'unconfirmed', notSubmitted: true, resumeOk: true }, resumeTried: false });
    ok(fb.mode === 'autock' && fb.resume === true, '回落决策：unconfirmed 未提交→autock resume（非 browse）');
  } catch (e) { ok(false, '① 异常：' + e.message); }

  /* ② 锚点卡片 + 内层立即签到 + Turnstile token 延迟 → 只点内层按钮一次 */
  section('② 卡片+内层按钮+token 延迟→只点内层一次');
  for (const [label, rel, name] of [['AUTOCK', LOGIN, 'AUTOCK_JS'], ['ACT', MAIN, 'ACT_JS']]) {
    try {
      const ctx = nativeCtx(extractJavaJs(rel, name));
      const card = new El('div', '每日签到 今日可领 1 刀', { cursor: 'pointer' });
      const btn = card.append(new El('button', '立即签到', { disabled: true }));
      ok(ctx.innerBtnOf(card) === null, label + ' C1 禁用内层按钮不报可触发（innerBtnOf=null）');
      ok(ctx.innerDisOf(card) === btn, label + ' C1 禁用内层按钮走 innerDisOf（waitEnable/alreadyHint 路径）');
      btn.disabled = false;
      const inner = ctx.innerBtnOf(card);
      ok(inner === btn, label + ' 启用后锚点卡片内优先内层「立即签到」按钮');
      // token 延迟：挑战中/按钮禁用→wait；token 到+启用→click；互斥只点一次
      let clicked = 0;
      const ticks = [
        { needVisible: true, challenge: true, token: false, btnDisabled: true, elapsedMs: 1000 },
        { needVisible: true, challenge: true, token: false, btnDisabled: true, elapsedMs: 4000 },
        { needVisible: true, challenge: false, token: true, btnDisabled: false, elapsedMs: 4500 },
        { needVisible: true, challenge: false, token: true, btnDisabled: false, elapsedMs: 5000 },
      ];
      for (const t of ticks) {
        if (ctx.ckClickGate(t) === 'click' && !clicked) { clicked = 1; inner.click(); }
      }
      ok(btn.clicks === 1 && card.clicks === 0, label + ' 等 token+启用后只点内层按钮一次、不点卡片');
      ok(ctx.ckClickGate({ needVisible: true, challenge: false, token: false, btnDisabled: false, elapsedMs: 1000 }) === 'wait',
        label + ' 安全验证型无信号先等加载（通用等待）');
      ok(ctx.ckClickGate({ needVisible: true, challenge: false, token: false, btnDisabled: false, elapsedMs: 6000 }) === 'click',
        label + ' 无挑战信号超时后放行点击（不盲等）');
    } catch (e) { ok(false, '② ' + label + ' 异常：' + e.message); }
  }

  /* ③ dry 探针命中卡片无内层按钮 → 不报绿 */
  section('③ dry 命中卡片无按钮→不报绿');
  try {
    const ctx = loadFns(M04, ['ckDryVerdict', 'ckDryProvesUnchecked'], {});
    const cardText = '每日签到 今日可领 1 刀 连续签到有奖励 明日再来看看';
    const v = ctx.ckDryVerdict({ triggerable: true, found: true, cardOnly: true, matchedBy: 'anchor', text: cardText });
    ok(v.ok === false && /签到卡片/.test(v.text) && /没定位到按钮/.test(v.text),
      'dry 卡片命中无按钮→不报绿且明说没定位到按钮：' + v.text);
    const v2 = ctx.ckDryVerdict({ triggerable: true, found: true, btnEnabled: true, btnDisabled: false, matchedBy: 'anchor', text: '立即签到' });
    ok(v2.ok === true && v2.btnEnabled === true && /未实点/.test(v2.text), 'dry 定位到启用按钮→绿但注明未实点：' + v2.text);
    const vDis = ctx.ckDryVerdict({ dry: true, triggerable: true, found: true, waitEnable: true, btnEnabled: false, btnDisabled: true, matchedBy: 'btn', text: '立即签到（待人机验证后启用）' });
    ok(vDis && vDis.ok === false && vDis.btnEnabled === false && vDis.btnDisabled === true,
      'C1 dry 禁用按钮→不报绿且显式 btnDisabled：' + (vDis && vDis.text));
    ok(ctx.ckDryProvesUnchecked(vDis) === false, 'C1 禁用按钮 dry 证据不证实未签（不清守卫）');
    ok(ctx.ckDryProvesUnchecked(v2) === true, 'C1 启用按钮 dry 证据才证实未签');
    ok(ctx.ckDryProvesUnchecked({ ok: true, triggerable: true, found: true }) === false,
      'C1 无显式 btnEnabled 的旧 dry 结果不证实未签');
    const actSrc = read(MAIN);
    ok(/DRY&&s\.waitEnable[\s\S]{0,300}btnDisabled:true/.test(actSrc)
      && !/DRY&&s\.waitEnable[^}]*triggerable:true/.test(actSrc),
      'C1 ACT dry waitEnable 回 btnDisabled 且不回 triggerable:true');
    const actCtx = nativeCtx(extractJavaJs(MAIN, 'ACT_JS'));
    const bareCard = new El('div', cardText, { cursor: 'pointer' });
    bareCard.append(new El('span', '连续签到有奖励'));
    ok(actCtx.innerBtnOf(bareCard) === null, 'ACT 卡片无内层按钮→innerBtnOf=null（不拿卡片充按钮）');
  } catch (e) { ok(false, '③ 异常：' + e.message); }

  /* ④ 已点击无回执 → 守卫保留，状态核验后才许重试（ambiguous 不重提） */
  section('④ 已点击无回执→守卫保留不重提');
  try {
    const { ctx, st, log } = relayHarness(
      { clicked: true, netHits: 1, chPassed: true, text: '立即签到' },
      { state: 'unchecked', source: 'status' });
    const r = await ctx.runVisibleCheckinRelay(st, 'https://lizi.example.com/checkin', 10, {});
    ok(r && r.kind === 'unconfirmed' && r.submitted === true, '已点击无回执→unconfirmed 且标 submitted');
    const openIdx = log.findIndex((x) => x.startsWith('open:'));
    ok(log.indexOf('markGuard') > openIdx, '守卫在实际点击提交后才落（非开页前）log=' + log.join(','));
    ok(!log.slice(openIdx).includes('clearGuard'), 'ambiguous 出口不清守卫');
    const dHold = ctx.ckGuardDecision({ guardTs: 1700000000000, evidence: { state: 'unknown' } });
    ok(dHold.action === 'hold' && !dHold.clearGuard, '守卫命中+状态不明→hold 不重提');
    const fb = ctx.ckFallbackDecision({ gck: r, resumeTried: false });
    ok(fb.mode === 'none', '已提交 ambiguous 回落不再开页重提（mode=none）');
  } catch (e) { ok(false, '④ 异常：' + e.message); }

  /* ⑤ CF 超时 → 回传 verify 原因且清守卫（未提交出口） */
  section('⑤ CF 超时→verify 原因+清守卫');
  try {
    const { ctx, st, log } = relayHarness(
      { verify: true, challenge: true, clicked: false, netHits: 0, chPassed: false, text: '安全验证等待超时' },
      { state: 'unchecked', source: 'status' });
    const r = await ctx.runVisibleCheckinRelay(st, 'https://lizi.example.com/checkin', 10, {});
    ok(r && r.kind === 'verify' && /安全验证等待超时/.test(r.text || ''),
      'CF 超时回传 verify+原因：' + (r && r.kind) + '/' + (r && r.text));
    ok(log.includes('clearGuard') && !log.includes('markGuard'),
      '未提交出口清守卫且不落守卫 log=' + log.join(','));
    const autock = extractJavaJs(LOGIN, 'AUTOCK_JS');
    ok(/verify:true/.test(autock) && /安全验证等待超时/.test(autock),
      'AUTOCK 超时真回传 rp({verify:true,…})（非只改横幅）');
  } catch (e) { ok(false, '⑤ 异常：' + e.message); }

  /* ⑥ C2 relay 结果未知 ckr=null（非 browser）→ 落守卫 unconfirmed ambiguous 不 resume */
  section('⑥ C2 relay ckr=null→ambiguous 落守卫');
  try {
    const { ctx, st, log } = relayHarness(null, { state: 'unchecked', source: 'status' });
    const r = await ctx.runVisibleCheckinRelay(st, 'https://lizi.example.com/checkin', 10, {});
    ok(r && r.kind === 'unconfirmed' && r.ambiguous === true && r.submitted === true && !r.resumeOk && !r.notSubmitted,
      'ckr=null→unconfirmed ambiguous 不给 resumeOk：' + JSON.stringify(r));
    const oi = log.findIndex((x) => x.startsWith('open:'));
    ok(log.indexOf('markGuard') > oi && !log.slice(oi).includes('clearGuard'),
      'ckr=null 落守卫不清守卫 log=' + log.join(','));
    ok(ctx.ckFallbackDecision({ gck: r, resumeTried: false }).mode === 'none', 'ckr=null 回落不 resume 重提');
  } catch (e) { ok(false, '⑥ 异常：' + e.message); }

  /* ⑦ C2 clicked netHits=0 → 落守卫不 resume（relay + 守卫动作纯决策） */
  section('⑦ C2 clicked netHits=0→ambiguous 落守卫');
  try {
    const { ctx, st, log } = relayHarness(
      { clicked: true, netHits: 0, chPassed: true, text: '立即签到' },
      { state: 'unchecked', source: 'status' });
    ok(ctx.ckGuardActionForOutcome({ clicked: true, netHits: 0 }) === 'mark',
      'ckGuardActionForOutcome clicked+netHits=0→mark');
    const r = await ctx.runVisibleCheckinRelay(st, 'https://lizi.example.com/checkin', 10, {});
    ok(r && r.kind === 'unconfirmed' && r.ambiguous === true && r.submitted === true && !r.resumeOk && !r.notSubmitted,
      'clicked netHits=0→unconfirmed ambiguous 不 resume：' + JSON.stringify(r));
    const oi = log.findIndex((x) => x.startsWith('open:'));
    ok(log.indexOf('markGuard') > oi && !log.slice(oi).includes('clearGuard'),
      'clicked netHits=0 落守卫不清守卫 log=' + log.join(','));
    ok(ctx.ckFallbackDecision({ gck: r, resumeTried: false }).mode === 'none', 'clicked netHits=0 回落不 resume');
    const src04b = read(M04);
    ok(!src04b.includes('ckr.clicked && ckr.netHits !== 0') && !src04b.includes('res.clicked && res.netHits !== 0'),
      'C2 submitted 口径不再以 netHits!==0 为条件（relay/ckPageAct）');
  } catch (e) { ok(false, '⑦ 异常：' + e.message); }


  /* ⑧ 真站形状：tab「每日签到」+卡片标题「每日签到」+按钮「立即签到」→点按钮不点 tab/标题 */
  section('⑧ 真站形状 tab/标题同名→动作按钮优先');
  for (const [label, rel, name] of [['AUTOCK', LOGIN, 'AUTOCK_JS'], ['ACT', MAIN, 'ACT_JS']]) {
    try {
      const ctx = nativeCtx(extractJavaJs(rel, name));
      const page = new El('div', '', {});
      const tablist = page.append(new El('div', '', { attrs: { role: 'tablist' } }));
      const tab = tablist.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' }, className: 'tab-item' }));
      const plainTab = page.append(new El('button', '每日签到', { className: 'segmented-item' }));
      const card = page.append(new El('div', '', { cursor: 'pointer', className: 'checkin-card' }));
      const title = card.append(new El('h3', '每日签到', { cursor: 'pointer' }));
      const btn = card.append(new El('button', '立即签到', {}));
      const all = [tablist, tab, plainTab, card, title, btn];
      all.forEach((e) => { e.ownerDocument = { defaultView: ctx.window }; });
      ctx.__all = all;
      ok(ctx.innerBtnOf(card) === btn, label + ' 卡片内 innerBtnOf 选「立即签到」按钮非标题（got=' + (ctx.innerBtnOf(card) && ctx.innerBtnOf(card).textContent) + '/' + (ctx.innerBtnOf(card) && ctx.innerBtnOf(card).tagName) + '）');
      ok(typeof ctx.candScore === 'function' && ctx.candScore(btn, '立即签到') > ctx.candScore(tab, '每日签到')
        && ctx.candScore(btn, '立即签到') > ctx.candScore(title, '每日签到')
        && ctx.candScore(btn, '立即签到') > ctx.candScore(plainTab, '每日签到'),
        label + ' candScore 动作按钮 > tab/标题/无role同名钮');
      ok(typeof ctx.preferStructBtn === 'function' && ctx.preferStructBtn({ e: tab, t: '每日签到', nav: 0 }).e === btn,
        label + ' preferStructBtn(tab候选)→换成立即签到按钮');
      ok(typeof ctx.preferStructBtn === 'function' && ctx.preferStructBtn({ e: plainTab, t: '每日签到', nav: 0 }).e === btn,
        label + ' preferStructBtn(无role同名钮)→换成立即签到按钮');
      ok(typeof ctx.btnKind === 'function' && ctx.btnKind(btn) === 'button' && ctx.btnKind(tab) === 'tab',
        label + ' btnKind 如实区分 button/tab（横幅/日志用）');
      // 无响应换候选 vs 已发出不重提（纯决策）
      ok(typeof ctx.ckRetryDecision === 'function'
        && ctx.ckRetryDecision({ clicked: true, rawHits: 0, netHits: 0, preHits: 0, elapsedMs: 6500, stateChanged: false, attempts: 1 }) === 'retry-next',
        label + ' 点击后无请求无状态变化→retry-next 换候选');
      ok(typeof ctx.ckRetryDecision === 'function'
        && ctx.ckRetryDecision({ clicked: true, rawHits: 1, netHits: 0, preHits: 0, elapsedMs: 4500, stateChanged: false, attempts: 1 }) === 'hold-ambiguous',
        label + ' 已发出请求(rawHits>0)→hold-ambiguous 绝不重提');
      ok(typeof ctx.ckRetryDecision === 'function'
        && ctx.ckRetryDecision({ clicked: true, rawHits: 0, netHits: 1, preHits: 0, elapsedMs: 4500, stateChanged: false, attempts: 1 }) === 'hold-ambiguous',
        label + ' 已有签到网络命中→hold-ambiguous');
      ok(typeof ctx.ckRetryDecision === 'function'
        && ctx.ckRetryDecision({ clicked: true, rawHits: 0, netHits: 0, preHits: 0, elapsedMs: 1200, stateChanged: false, attempts: 1 }) === 'wait',
        label + ' 点击后短时间无响应→先 wait 不急换');
      ok(typeof ctx.ckRetryDecision === 'function'
        && ctx.ckRetryDecision({ clicked: true, rawHits: 0, netHits: 0, preHits: 0, elapsedMs: 4500, stateChanged: true, attempts: 1 }) === 'hold-ambiguous',
        label + ' 状态已变化→不换候选');
      const srcJ = extractJavaJs(rel, name);
      ok(/triedEls/.test(srcJ) && /markTried/.test(srcJ) && /retry-next/.test(srcJ), label + ' 执行器真接 triedEls 身份记录+retry-next');
      ok(/rawHits|net\.raw/.test(srcJ), label + ' 原生计数原始发出请求 raw（确认未发出才换）');
    } catch (e) { ok(false, '⑧ ' + label + ' 异常：' + e.message); }
  }


  /* ⑨ sc() 全链：H.text/H.anchor/通用三路都落到动作按钮；tried 后不再选它 */
  section('⑨ sc() 全链三路→动作按钮');
  for (const [label, rel, name] of [['AUTOCK', LOGIN, 'AUTOCK_JS'], ['ACT', MAIN, 'ACT_JS']]) {
    try {
      const ctx = nativeCtx(extractJavaJs(rel, name));
      const page = new El('div', '', {});
      const tablist = page.append(new El('div', '', { attrs: { role: 'tablist' } }));
      const tab = tablist.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' }, className: 'tab-item' }));
      const plainTab = page.append(new El('button', '每日签到', { className: 'segmented-item' }));
      const card = page.append(new El('div', '', { cursor: 'pointer', className: 'checkin-card' }));
      const title = card.append(new El('h3', '每日签到', { cursor: 'pointer' }));
      const btn = card.append(new El('button', '立即签到', {}));
      const all = [tablist, tab, plainTab, card, title, btn];
      all.forEach((e) => { e.ownerDocument = { defaultView: ctx.window }; });
      ctx.__all = all;
      // 第四轮口径：手填每日签到全等只有 tab/标题→不评分兜底，稳定后 needRegion 圈选
      ctx.H = { text: '每日签到' }; ctx.startAt = Date.now() - 10000;
      ok(!ctx.sc().c && ctx.sc().needRegion === 1, label + ' H.text=每日签到全等仅 tab/标题→needRegion 不点立即签到（got=' + (ctx.sc().c && ctx.sc().c.t) + '）');
      ctx.H = { anchor: { kw: '每日签到' } }; ctx.startAt = Date.now();
      ok(ctx.sc().c && ctx.sc().c.e === btn, label + ' H.anchor kw=每日签到（无手填）→sc 选立即签到按钮');
      ctx.H = {};
      ok(ctx.sc().c && ctx.sc().c.e === btn, label + ' 通用扫描→sc 选立即签到按钮非同名 tab');
      ctx.markTried(btn);
      const after = ctx.sc();
      ok(!after.c || after.c.e !== btn, label + ' markTried 后 sc 不再选已试按钮（换候选/候选耗尽）');
    } catch (e) { ok(false, '⑨ ' + label + ' 异常：' + e.message); }
  }


  /* ⑩ 终审探针：身份 tried / 非动作词真按钮 / aria 误杀 / 多卡片 / sel 路 / noteRaw 口径 */
  section('⑩ 终审五洞探针');
  for (const [label, rel, name] of [['AUTOCK', LOGIN, 'AUTOCK_JS'], ['ACT', MAIN, 'ACT_JS']]) {
    const mk = () => nativeCtx(extractJavaJs(rel, name));
    try {
      // I1 button>span：试过 button 后不选内层 span（冒泡重触发）
      let ctx = mk();
      let page = new El('div', '', {});
      let card = page.append(new El('div', '', { className: 'checkin-card' }));
      let btn = card.append(new El('button', '', {}));
      let span = btn.append(new El('span', '立即签到', { cursor: 'pointer' }));
      ctx.__all = [card, btn, span];
      ctx.markTried(btn);
      ok(ctx.isTried(span) && ctx.innerBtnOf(card) !== span, label + ' I1 已试 button 的内层 span 被身份排除');
      // I1 多卡片相同按钮：试过第一个，第二个仍可选
      ctx = mk(); page = new El('div', '', {});
      const tab0 = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' } }));
      const b1 = page.append(new El('div', '', { className: 'card' })).append(new El('button', '立即签到', {}));
      const b2 = page.append(new El('div', '', { className: 'card' })).append(new El('button', '立即签到', {}));
      ctx.__all = [tab0, b1, b2]; ctx.H = {};
      ctx.markTried(b1);
      const nx = ctx.sc();
      ok(nx.c && nx.c.e === b2, label + ' I1 相同文案第二张卡按钮不被 elKey 误排（got=' + (nx.c && nx.c.t) + '）');
      // I2 tab+真按钮同为每日签到：试 tab 后回落通用池选真按钮
      ctx = mk(); page = new El('div', '', {});
      const tab = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' } }));
      const real = page.append(new El('button', '每日签到', {}));
      ctx.__all = [tab, real]; ctx.H = { text: '每日签到' };
      const first = ctx.sc();
      ctx.markTried(tab);
      const second = ctx.sc();
      ok(first.c && first.c.e === real && second.c && second.c.e === real,
        label + ' I2 每日签到真按钮首选直达、tab 已试后通用池仍选真按钮');
      // I4 aria-selected=false 真按钮不误杀
      ctx = mk(); page = new El('div', '', {});
      const ab = page.append(new El('button', '立即签到', { attrs: { 'aria-selected': 'false' }, className: 'tab-btn' }));
      ctx.__all = [ab]; ctx.H = {};
      ok(!ctx.isTabLike(ab) && ctx.candScore(ab, '立即签到') >= 50 && ctx.sc().c.e === ab,
        label + ' I4 aria-selected=false button 不判 tab、正常选中');
      // I5 多卡片 preferStructBtn 取距离最近而非页级首个
      ctx = mk(); page = new El('div', '', {});
      const R = (y) => ({ width: 120, height: 40, left: 10, top: y, right: 130, bottom: y + 40 });
      const tabM = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' }, rect: R(1000) }));
      const btnA = page.append(new El('button', '立即签到', { rect: R(100) }));
      const btnB = page.append(new El('button', '立即签到', { rect: R(940) }));
      ctx.__all = [tabM, btnA, btnB];
      ok(ctx.preferStructBtn({ e: tabM, t: '每日签到', nav: 0 }).e === btnB,
        label + ' I5 多卡片 preferStructBtn 取最近卡按钮非首个');
      // sel 路：选择器命中 tab → 换动作按钮
      ctx = mk(); page = new El('div', '', {});
      const tabS = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' } }));
      const btnS = page.append(new El('div', '', { className: 'card' })).append(new El('button', '立即签到', {}));
      ctx.__all = [tabS, btnS]; ctx.H = { sel: '.tab-item', text: '每日签到' }; ctx.startAt = Date.now() - 10000;
      ctx.allDocs = () => [{ querySelectorAll: () => [tabS] }];
      ok(!ctx.sc().c && ctx.sc().needRegion === 1, label + ' sel 路命中 tab+手填全等无可点→needRegion 不换按钮');
      // loop 端到端换候选序列：点 tab 无请求→6s 换→点按钮有请求→hold
      ctx = mk(); page = new El('div', '', {});
      const tabL = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' } }));
      const realL = page.append(new El('button', '每日签到', {}));
      ctx.__all = [tabL, realL]; ctx.H = { text: '每日签到' };
      const c1 = ctx.sc().c; c1.e.click();
      const d1 = ctx.ckRetryDecision({ clicked: true, rawHits: 0, netHits: 0, preHits: 0, elapsedMs: 6500, stateChanged: false, attempts: 1 });
      ctx.markTried(tabL);
      const c2 = ctx.sc().c;
      const d2 = ctx.ckRetryDecision({ clicked: true, rawHits: 1, netHits: 1, preHits: 0, elapsedMs: 6500, stateChanged: false, attempts: 2 });
      ok(d1 === 'retry-next' && c1.e === realL && c2 && c2.e === realL && realL.clicks === 1 && d2 === 'hold-ambiguous',
        label + ' loop 序列：首点真按钮、无请求决策换候选、已发出 hold');
      ok(ctx.ckRetryDecision({ clicked: true, rawHits: 0, netHits: 0, preHits: 0, elapsedMs: 4500, stateChanged: false, attempts: 1 }) === 'wait',
        label + ' I3 无响应窗口 6s（4.5s 仍 wait）');
      // noteRaw 口径
      ctx = mk(); ctx.net = { raw: 0 }; ctx.clicked = 1; ctx.armedClick = 1;
      ctx.noteRaw(null, 'https://x.example/api/signin', 'GET');
      ctx.noteRaw(null, 'https://x.example/api/attendance', 'GET');
      const afterCk = ctx.net.raw;
      ctx.noteRaw(null, 'https://x.example/api/login', 'POST');
      ctx.noteRaw(null, 'https://x.example/api/user/checkin', 'POST');
      ok(afterCk === 2 && ctx.net.raw === 3, label + ' I3 noteRaw 计 signin/attendance GET、过滤 login、计 checkin POST（raw=' + ctx.net.raw + '）');
      const srcJ = extractJavaJs(rel, name);
      ok(/sendBeacon/.test(srcJ) && /addEventListener\('submit'/.test(srcJ), label + ' I3 form submit+sendBeacon 已钩');
      ok(/clickHref|wtHref/.test(srcJ) && /clickTok|wtTok/.test(srcJ), label + ' I3 DOM 导航/token 变化进 stateChanged');
      ok(!/已换'\+clickAttempts\+'个候选/.test(srcJ) && /未观测到签到请求/.test(srcJ), label + ' Minor 文案如实（已试N个/未观测到）');
    } catch (e) { ok(false, '⑩ ' + label + ' 异常：' + e.message); }
  }


  /* ⑪ 用户新口径：候选词自定义优先，内置词仅弱参考，tab/按钮靠结构区分 */
  section('⑪ 自定义候选词优先·内置弱参考·结构区分');
  for (const [label, rel, name] of [['AUTOCK', LOGIN, 'AUTOCK_JS'], ['ACT', MAIN, 'ACT_JS']]) {
    const mk = () => nativeCtx(extractJavaJs(rel, name));
    const setup = (ctx, els, H) => { els.forEach((e) => { e.ownerDocument = { defaultView: ctx.window }; }); ctx.__all = els; ctx.H = H; };
    try {
      // ① tab「每日签到」+按钮「每日签到」→点按钮（text 与 anchor 两路）
      let ctx = mk(); let page = new El('div', '', {});
      let tab = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' }, className: 'tab-item' }));
      let btn = page.append(new El('button', '每日签到', {}));
      setup(ctx, [tab, btn], { text: '每日签到' });
      ok(ctx.sc().c && ctx.sc().c.e === btn, label + ' ① tab+按钮同名每日签到(text)→点按钮');
      ctx = mk(); page = new El('div', '', {});
      tab = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' }, className: 'tab-item' }));
      btn = page.append(new El('button', '每日签到', {}));
      setup(ctx, [tab, btn], { anchor: { kw: '每日签到' }, text: '每日签到' });
      ok(ctx.sc().c && ctx.sc().c.e === btn, label + ' ① tab+按钮同名每日签到(anchor)→点按钮');
      // ② 自定义怪词按钮 +「立即签到」tab/标题→点自定义；同卡另有立即签到按钮也不劫持
      ctx = mk(); page = new El('div', '', {});
      tab = page.append(new El('button', '立即签到', { attrs: { role: 'tab', 'aria-selected': 'true' }, className: 'tab-item' }));
      const title2 = page.append(new El('h3', '立即签到', { cursor: 'pointer' }));
      btn = page.append(new El('button', '领取星球能量', {}));
      setup(ctx, [tab, title2, btn], { text: '领取星球能量' });
      ok(ctx.sc().c && ctx.sc().c.e === btn, label + ' ② 自定义领取星球能量 vs 立即签到tab/标题→点自定义');
      ctx = mk(); page = new El('div', '', {});
      const card2 = page.append(new El('div', '', { className: 'checkin-card' }));
      btn = card2.append(new El('button', '领取星球能量', {}));
      const actBtn = card2.append(new El('button', '立即签到', {}));
      setup(ctx, [card2, btn, actBtn], { anchor: { kw: '领取星球能量' }, text: '领取星球能量' });
      ok(ctx.sc().c && ctx.sc().c.e === btn, label + ' ② 同卡有立即签到按钮也不劫持自定义按钮');
      ok(ctx.candScore(btn, '领取星球能量') > ctx.candScore(actBtn, '立即签到'),
        label + ' ② 自定义命中分 > 内置动作词弱加分');
      // ③ 只填每日签到、页面只有该按钮无 tab→正常点
      ctx = mk(); page = new El('div', '', {});
      btn = page.append(new El('button', '每日签到', {}));
      setup(ctx, [btn], { text: '每日签到' });
      ok(ctx.sc().c && ctx.sc().c.e === btn, label + ' ③ 只有每日签到按钮→正常点');
      // ④ 无自定义通用兜底仍工作（含按钮就叫每日签到）
      ctx = mk(); page = new El('div', '', {});
      tab = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' } }));
      btn = page.append(new El('button', '立即签到', {}));
      setup(ctx, [tab, btn], {});
      ok(ctx.sc().c && ctx.sc().c.e === btn, label + ' ④ 无自定义通用兜底→立即签到按钮');
      ctx = mk(); page = new El('div', '', {});
      tab = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' } }));
      btn = page.append(new El('button', '每日签到', {}));
      setup(ctx, [tab, btn], {});
      ok(ctx.sc().c && ctx.sc().c.e === btn, label + ' ④ 无自定义时每日签到按钮不被降权排除');
      const bAct = new El('button', '立即签到', {}); const bLbl = new El('button', '每日签到', {});
      ok(ctx.candScore(bLbl, '每日签到') >= 50
        && ctx.candScore(bAct, '立即签到') - ctx.candScore(bLbl, '每日签到') <= 10,
        label + ' ④ 内置词仅弱加分（动作/标签按钮分差≤10 且标签按钮过阈值）');
      // ⑤ 原 LiZi 形状：tab/标题每日签到+按钮立即签到、锚点每日签到→结构区分点按钮
      ctx = mk(); page = new El('div', '', {});
      tab = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' }, className: 'tab-item' }));
      const card5 = page.append(new El('div', '', { cursor: 'pointer', className: 'checkin-card' }));
      const title5 = card5.append(new El('h3', '每日签到', { cursor: 'pointer' }));
      btn = card5.append(new El('button', '立即签到', {}));
      setup(ctx, [tab, card5, title5, btn], { anchor: { kw: '每日签到' } });
      ok(ctx.sc().c && ctx.sc().c.e === btn, label + ' ⑤ LiZi形状锚点每日签到→结构区分点按钮');
      const srcJ = extractJavaJs(rel, name);
      ok(/候选词以你的自定义为准/.test(srcJ) && !/请手动点「立即签到」/.test(srcJ),
        label + ' ⑤ 横幅文案：候选词自定义优先、内置仅弱参考');
    } catch (e) { ok(false, '⑪ ' + label + ' 异常：' + e.message); }
  }

  /* ⑫ 终审两 Important：I-A 自定义非按钮元素不被内置动作按钮劫持；
        I-B link 形态真按钮进结构池。候选词自定义优先、内置仅弱加分、
        tab/标题靠结构区分的口径不变。 */
  section('⑫ I-A 自定义div/span不被劫持 · I-B link真按钮进池');
  for (const [label, rel, name] of [['AUTOCK', LOGIN, 'AUTOCK_JS'], ['ACT', MAIN, 'ACT_JS']]) {
    const mk = () => nativeCtx(extractJavaJs(rel, name));
    const setup = (ctx, els, H) => { els.forEach((e) => { e.ownerDocument = { defaultView: ctx.window }; }); ctx.__all = els; ctx.H = H; };
    try {
      // I-A：自定义 div/span onClick（无 pointer）同卡有「立即签到」按钮，
      // text/sel/anchor 三路都应保留自定义元素，不换内置动作按钮。
      for (const tag of ['div', 'span']) {
        // text 路
        let ctx = mk(); let page = new El('div', '', {});
        let card = page.append(new El('div', '', { className: 'checkin-card' }));
        let custom = card.append(new El(tag, '领取星球能量', { className: 'ck-custom' }));
        let btn = card.append(new El('button', '立即签到', {}));
        setup(ctx, [card, custom, btn], { text: '领取星球能量' }); ctx.startAt = Date.now() - 10000;
        // 第四轮口径：全等 div/span 无可点信号→不点内置按钮、needRegion 圈选确认
        ok(!ctx.sc().c && ctx.sc().needRegion === 1,
          label + ' I-A 自定义' + tag + '(无pointer) text路不被劫持→needRegion（got=' + (ctx.sc().c && ctx.sc().c.t) + '）');
        // sel 路（选择器直指自定义元素）
        ctx = mk(); page = new El('div', '', {});
        card = page.append(new El('div', '', { className: 'checkin-card' }));
        custom = card.append(new El(tag, '领取星球能量', { className: 'ck-custom' }));
        btn = card.append(new El('button', '立即签到', {}));
        setup(ctx, [card, custom, btn], { sel: '.ck-custom', text: '领取星球能量' }); ctx.startAt = Date.now() - 10000;
        ctx.allDocs = () => [{ querySelectorAll: () => [custom] }];
        ok(ctx.sc().c && ctx.sc().c.e === custom,
          label + ' I-A 自定义' + tag + '(无pointer) sel路不被立即签到按钮劫持（got=' + (ctx.sc().c && ctx.sc().c.t) + '）');
        // anchor 路（图标+文案的自定义元素，无 pointer，锚点词=自定义词）
        ctx = mk(); page = new El('div', '', {});
        card = page.append(new El('div', '', { className: 'checkin-card' }));
        custom = card.append(new El(tag, '领取星球能量', { className: 'ck-custom' }));
        const icon = custom.append(new El('i', '', {}));
        btn = card.append(new El('button', '立即签到', {}));
        setup(ctx, [card, custom, icon, btn], { anchor: { kw: '领取星球能量' } });
        ok(ctx.sc().c && ctx.sc().c.e === custom,
          label + ' I-A 自定义' + tag + '(无pointer) anchor路不被立即签到按钮劫持（got=' + (ctx.sc().c && ctx.sc().c.t) + '）');
      }
      // I-A 守卫：自定义词落在 tab/标题上仍换结构按钮（结构区分不放松）
      let ctx = mk(); let page = new El('div', '', {});
      let tab = page.append(new El('button', '领取星球能量', { attrs: { role: 'tab', 'aria-selected': 'true' }, className: 'tab-item' }));
      let btn = page.append(new El('div', '', { className: 'card' })).append(new El('button', '立即签到', {}));
      setup(ctx, [tab, btn], { sel: '.tab-item', text: '领取星球能量' }); ctx.startAt = Date.now() - 10000;
      ctx.allDocs = () => [{ querySelectorAll: () => [tab] }];
      ok(!ctx.sc().c && ctx.sc().needRegion === 1,
        label + ' I-A 自定义词在tab上→needRegion 不换按钮');
      ctx = mk(); page = new El('div', '', {});
      const cardT = page.append(new El('div', '', { className: 'checkin-card' }));
      const titleT = cardT.append(new El('h3', '领取星球能量', {}));
      btn = cardT.append(new El('button', '立即签到', {}));
      setup(ctx, [cardT, titleT, btn], { sel: 'h3', text: '领取星球能量' }); ctx.startAt = Date.now() - 10000;
      ctx.allDocs = () => [{ querySelectorAll: () => [titleT] }];
      ok(!ctx.sc().c && ctx.sc().needRegion === 1,
        label + ' I-A 自定义词在标题上→needRegion 不换按钮');
      // I-B：sel 命中 tab + 页面只有 <a>立即签到</a> → 换 link，不点 tab 本身
      ctx = mk(); page = new El('div', '', {});
      tab = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' }, className: 'tab-item' }));
      const link = page.append(new El('div', '', { className: 'card' })).append(new El('a', '立即签到', {}));
      setup(ctx, [tab, link], { sel: '.tab-item', text: '每日签到' }); ctx.startAt = Date.now() - 10000;
      ctx.allDocs = () => [{ querySelectorAll: () => [tab] }];
      ok(!ctx.sc().c && ctx.sc().needRegion === 1,
        label + ' I-B sel命中tab+手填全等无可点→needRegion 不点tab/link（got=' + (ctx.sc().c && ctx.sc().c.t) + '）');
      // I-B：卡片内 innerBtnOf 能选 link 真按钮；结构池含 link
      ctx = mk(); page = new El('div', '', {});
      const cardL = page.append(new El('div', '', { className: 'checkin-card' }));
      const titleL = cardL.append(new El('h3', '每日签到', {}));
      const linkL = cardL.append(new El('a', '立即签到', {}));
      setup(ctx, [cardL, titleL, linkL], {});
      ok(ctx.innerBtnOf(cardL) === linkL,
        label + ' I-B innerBtnOf 卡内选<a>立即签到</a>非标题');
      ok(ctx.findStructBtns().some((a) => a.e === linkL),
        label + ' I-B findStructBtns 结构池含 link 真按钮');
      // I-B 边界：link 就叫「每日签到」也是真按钮，sel 命中 tab 时换 link
      ctx = mk(); page = new El('div', '', {});
      tab = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' }, className: 'tab-item' }));
      const linkLbl = page.append(new El('div', '', { className: 'card' })).append(new El('a', '每日签到', {}));
      setup(ctx, [tab, linkLbl], { sel: '.tab-item' });
      ctx.allDocs = () => [{ querySelectorAll: () => [tab] }];
      ok(ctx.sc().c && ctx.sc().c.e === linkLbl,
        label + ' I-B sel命中tab+<a>每日签到</a>→点link（标签词link也进池）');
      // I-B 守卫：tabLike 的 link（导航/tab 类）不进池靠排除兜底
      ctx = mk(); page = new El('div', '', {});
      const navLink = page.append(new El('a', '立即签到', { className: 'tab-item' }));
      setup(ctx, [navLink], {});
      ok(!ctx.findStructBtns().some((a) => a.e === navLink),
        label + ' I-B tabLike link 不进结构池（排除兜底）');
    } catch (e) { ok(false, '⑫ ' + label + ' 异常：' + e.message); }
  }


  /* ⑬ 第三轮真机形状：自定义「立即签到」被学到的模糊词「每日签到」抢先、
        tab 内层 span / 标题 span 逃逸结构降权、换候选后误判 cardOnly。
        页面：tab>span每日签到、卡片标题每日签到、内卡标题 span每日签到、
        CF 成功、button>span立即签到。 */
  section('⑬ 真站形状·自定义立即签到第一优先·tab/标题 span 不逃逸');
  for (const [label, rel, name] of [['AUTOCK', LOGIN, 'AUTOCK_JS'], ['ACT', MAIN, 'ACT_JS']]) {
    const mk = () => nativeCtx(extractJavaJs(rel, name));
    const buildPage = (btnText, btnTag, btnCursor) => {
      const page = new El('div', '', { className: 'page' });
      const tabs = page.append(new El('div', '', { className: 'tabs' }));
      const tab = tabs.append(new El('div', '', { className: 'tab-item active', cursor: 'pointer' }));
      tab.append(new El('i', '', {}));
      const tabSpan = tab.append(new El('span', '每日签到', { cursor: 'pointer' }));
      const tab2 = tabs.append(new El('div', '', { className: 'tab-item', cursor: 'pointer' }));
      tab2.append(new El('span', '能量星球', { cursor: 'pointer' }));
      const outer = page.append(new El('div', '', { className: 'card' }));
      const hTitle = outer.append(new El('h2', '每日签到', {}));
      outer.append(new El('p', '每日签到领取额度，连续签到奖励递增。', {}));
      const inner = outer.append(new El('div', '', { className: 'inner-card' }));
      inner.append(new El('div', 'DAILY CHECK-IN', { className: 'eyebrow' }));
      const cardTitle = inner.append(new El('div', '', { className: 'card-title' }));
      const titleSpan = cardTitle.append(new El('span', '每日签到', {}));
      inner.append(new El('div', '今天签到可获得 $10', {}));
      inner.append(new El('div', '成功！', { className: 'cf-ok' }));
      const btn = inner.append(new El(btnTag || 'button', '', { className: 'btn-primary', cursor: btnCursor || '' }));
      const btnSpan = btn.append(new El('span', btnText || '立即签到', {}));
      const acct = outer.append(new El('div', '当前账号', { className: 'card' }));
      const all = [];
      const walk = (e) => { all.push(e); e.children.forEach(walk); };
      walk(page);
      return { page, tabs, tab, tabSpan, hTitle, cardTitle, titleSpan, inner, btn, btnSpan, all };
    };
    const setup = (ctx, fx, H) => {
      fx.all.forEach((e) => { e.ownerDocument = { defaultView: ctx.window }; });
      ctx.__all = fx.all; ctx.H = H;
    };
    try {
      // 主形状：手填 text=立即签到 + 学到 anchor.kw=每日签到 → 点 button，不点 span
      let ctx = mk(); let fx = buildPage();
      setup(ctx, fx, { text: '立即签到', anchor: { kw: '每日签到' }, needVisible: 1 });
      let r = ctx.sc();
      ok(r.c && r.c.e === fx.btn, label + ' ⑬ 自定义立即签到+模糊词每日签到→点 button（got=' + (r.c && r.c.t) + '/' + (r.c && r.c.e.tagName) + ' cardOnly=' + !!r.cardOnly + '）');
      ok(typeof ctx.inTabTitle === 'function' && ctx.inTabTitle(fx.tabSpan) && ctx.inTabTitle(fx.titleSpan) && ctx.inTabTitle(fx.hTitle) && !ctx.inTabTitle(fx.btn),
        label + ' ⑬ 祖先判定：tab内span/标题span/h2 排除、真按钮不排除');
      ok(ctx.candScore(fx.tabSpan, '每日签到') < 0 && ctx.candScore(fx.titleSpan, '每日签到') < 0
        && ctx.candScore(fx.btn, '立即签到') >= 250,
        label + ' ⑬ 评分账：tab/标题 span 自定义全等也不能救活(<0)，button 立即签到≥250（tabSpan=' + ctx.candScore(fx.tabSpan, '每日签到') + ' btn=' + ctx.candScore(fx.btn, '立即签到') + '）');
      ok(typeof ctx.customTag === 'function' && /自定义配置『立即签到』\(ckBtnText/.test(ctx.customTag())
        && /每日签到/.test(ctx.customTag()) && /ckBtnAnchor\.kw/.test(ctx.customTag()),
        label + ' ⑬ 横幅明示采用自定义词与来源：' + (ctx.customTag && ctx.customTag()));
      // 换候选：已试 tab span / 标题 span 后仍换到真按钮，不误判 cardOnly/triedOnly
      ctx.markTried(fx.tabSpan); ctx.markTried(fx.titleSpan);
      r = ctx.sc();
      ok(r.c && r.c.e === fx.btn && !r.cardOnly && !r.triedOnly,
        label + ' ⑬ 已试 tab/标题 span 后换候选真换到 button（cardOnly=' + !!r.cardOnly + ' triedOnly=' + !!r.triedOnly + '）');
      ok(ctx.findNextCand(fx.tabSpan) && ctx.findNextCand(fx.tabSpan).e === fx.btn,
        label + ' ⑬ findNextCand 池含区域内真按钮');
      // 只有手填 text
      ctx = mk(); fx = buildPage(); setup(ctx, fx, { text: '立即签到', needVisible: 1 });
      ok(ctx.sc().c && ctx.sc().c.e === fx.btn, label + ' ⑬ 只有 ckBtnText=立即签到→点 button');
      // 只有模糊词每日签到（锚点定位区域→区域内按钮，按钮文本不同也可点）
      ctx = mk(); fx = buildPage(); setup(ctx, fx, { anchor: { kw: '每日签到' } });
      r = ctx.sc();
      ok(r.c && r.c.e === fx.btn, label + ' ⑬ 只有 anchor.kw=每日签到→区域内点立即签到 button（got=' + (r.c && r.c.t) + '）');
      // 自定义就是每日签到、真按钮叫立即签到
      ctx = mk(); fx = buildPage(); setup(ctx, fx, { text: '每日签到', anchor: { kw: '每日签到' } }); ctx.startAt = Date.now() - 10000;
      ok(!ctx.sc().c && ctx.sc().needRegion === 1, label + ' ⑬ 自定义每日签到全等仅 tab/标题→needRegion（第四轮口径）');
      // 按钮就叫每日签到
      ctx = mk(); fx = buildPage('每日签到'); setup(ctx, fx, { text: '每日签到', anchor: { kw: '每日签到' } });
      ok(ctx.sc().c && ctx.sc().c.e === fx.btn, label + ' ⑬ 按钮叫每日签到→点 button 不点 tab/标题 span');
      // 自定义怪词按钮不被劫持
      ctx = mk(); fx = buildPage('领取星球能量'); setup(ctx, fx, { text: '领取星球能量', anchor: { kw: '每日签到' } });
      ok(ctx.sc().c && ctx.sc().c.e === fx.btn, label + ' ⑬ 自定义怪词按钮→点怪词 button');
      // 无自定义
      ctx = mk(); fx = buildPage(); setup(ctx, fx, {});
      ok(ctx.sc().c && ctx.sc().c.e === fx.btn, label + ' ⑬ 无自定义→通用点立即签到 button');
      ok(typeof ctx.customTag === 'function' && /无自定义/.test(ctx.customTag()),
        label + ' ⑬ 无自定义横幅明示无：' + (ctx.customTag && ctx.customTag()));
      // sel 指向 tab span（DOM 漂移）+ 手填立即签到 → 不点 sel 误指、点 button
      ctx = mk(); fx = buildPage(); setup(ctx, fx, { sel: '.tab-item span', text: '立即签到' });
      ctx.allDocs = () => [{ querySelectorAll: () => [fx.tabSpan] }];
      ok(ctx.sc().c && ctx.sc().c.e === fx.btn, label + ' ⑬ sel 误指 tab span→手填全等 button 优先');
      // div 形态真按钮（无 pointer、文本在内层 span）也不能漏
      ctx = mk(); fx = buildPage('立即签到', 'div', ''); setup(ctx, fx, { text: '立即签到', anchor: { kw: '每日签到' } });
      ok(ctx.sc().c && ctx.sc().c.e === fx.btn, label + ' ⑬ div形态按钮(无pointer,内层span文本)→点 div 按钮（got=' + (ctx.sc().c && ctx.sc().c.t) + '/' + (ctx.sc().c && ctx.sc().c.e.tagName) + '）');
      ctx = mk(); fx = buildPage('立即签到', 'div', 'pointer'); setup(ctx, fx, { anchor: { kw: '每日签到' } });
      ok(ctx.sc().c && ctx.sc().c.e === fx.btn, label + ' ⑬ div形态按钮(pointer)+只有模糊词→区域内点 div');
      const srcJ = extractJavaJs(rel, name);
      ok(/customTag\(\)/.test(srcJ) && /已点击/.test(srcJ),
        label + ' ⑬ 结果/日志带 customTag（横幅一句话见⑭）');
    } catch (e) { ok(false, '⑬ ' + label + ' 异常：' + e.message); }
  }
  /* ⑬c 终审+Q 复核对抗形状：tab-panel 边界 / ant·el-tabs / 结构按钮祖先 class 豁免 /
        exact 分层（手填>模糊>contains）/ region 相关性下限+全层级相关优先 /
        sel 与手填不符走 exact / nav 链接排除 / tried 包装层 / 身份+路径措辞 / isDis 稳定窗口 */
  section('⑬c 终审+Q 对抗形状');
  for (const [label, rel, name] of [['AUTOCK', LOGIN, 'AUTOCK_JS'], ['ACT', MAIN, 'ACT_JS']]) {
    const mk = () => nativeCtx(extractJavaJs(rel, name));
    const setup = (ctx, page, H) => {
      const all = []; const walk = (e) => { all.push(e); e.children.forEach(walk); }; walk(page);
      all.forEach((e) => { e.ownerDocument = { defaultView: ctx.window }; });
      ctx.__all = all; ctx.H = H; return all;
    };
    try {
      // P1-1/Q-P0-2：div.tabs > div.tab-panel > button 不被祖先 tabs 击穿
      let ctx = mk(); let page = new El('div', '', { className: 'page' });
      let tabs = page.append(new El('div', '', { className: 'tabs' }));
      let tabItem = tabs.append(new El('div', '', { className: 'tab-item', cursor: 'pointer' }));
      let tabSpan = tabItem.append(new El('span', '每日签到', { cursor: 'pointer' }));
      let panel = tabs.append(new El('div', '', { className: 'tab-panel' }));
      let btn = panel.append(new El('button', '立即签到', { className: 'btn-primary' }));
      setup(ctx, page, { text: '立即签到', anchor: { kw: '每日签到' } });
      ok(ctx.inTabTitle(btn) === 0 && ctx.inTabTitle(tabSpan) === 1 && ctx.sc().c && ctx.sc().c.e === btn,
        label + ' ⑬c tabs>tab-panel>button 可点、tab span 仍排除');
      // ant-tabs 形状
      ctx = mk(); page = new El('div', '', { className: 'ant-tabs' });
      const antNav = page.append(new El('div', '', { className: 'ant-tabs-nav' }));
      const antTab = antNav.append(new El('div', '', { className: 'ant-tabs-tab', cursor: 'pointer' }));
      const antSpan = antTab.append(new El('span', '每日签到', { cursor: 'pointer' }));
      const antHolder = page.append(new El('div', '', { className: 'ant-tabs-content-holder' }));
      const antPane = antHolder.append(new El('div', '', { className: 'ant-tabs-tabpane' }));
      btn = antPane.append(new El('button', '立即签到', { className: 'ant-btn ant-btn-primary' }));
      setup(ctx, page, { text: '立即签到', anchor: { kw: '每日签到' } });
      ok(ctx.inTabTitle(btn) === 0 && ctx.inTabTitle(antSpan) === 1 && ctx.sc().c && ctx.sc().c.e === btn,
        label + ' ⑬c ant-tabs panel 内 button 可点、ant tab span 排除');
      // el-tabs 形状
      ctx = mk(); page = new El('div', '', { className: 'el-tabs' });
      const elHead = page.append(new El('div', '', { className: 'el-tabs__header' }));
      const elNav = elHead.append(new El('div', '', { className: 'el-tabs__nav' }));
      const elItem = elNav.append(new El('div', '', { className: 'el-tabs__item', cursor: 'pointer' }));
      const elSpan = elItem.append(new El('span', '每日签到', { cursor: 'pointer' }));
      const elContent = page.append(new El('div', '', { className: 'el-tabs__content' }));
      const elPane = elContent.append(new El('div', '', { className: 'el-tab-pane' }));
      btn = elPane.append(new El('button', '立即签到', { className: 'el-button el-button--primary' }));
      setup(ctx, page, { text: '立即签到', anchor: { kw: '每日签到' } });
      ok(ctx.inTabTitle(btn) === 0 && ctx.inTabTitle(elSpan) === 1 && ctx.sc().c && ctx.sc().c.e === btn,
        label + ' ⑬c el-tabs panel 内 button 可点、el tab span 排除');
      // Q-P0-2：结构按钮不因祖先 title/tab class 排除；祖先 role 语义仍排除；role=tab 本体排除
      ctx = mk(); page = new El('div', '', { className: 'page' });
      const titleBar = page.append(new El('div', '', { className: 'title-bar' }));
      btn = titleBar.append(new El('button', '立即签到', {}));
      const ariaWrap = page.append(new El('div', '', { attrs: { 'aria-selected': 'true' } }));
      const ariaSpan = ariaWrap.append(new El('span', '每日签到', { cursor: 'pointer' }));
      const tabBtn = page.append(new El('button', '每日签到', { attrs: { role: 'tab', 'aria-selected': 'true' } }));
      const tablistWrap = page.append(new El('div', '', { attrs: { role: 'tablist' } }));
      const inTablistBtn = tablistWrap.append(new El('button', '立即签到', {}));
      setup(ctx, page, { text: '立即签到', anchor: { kw: '每日签到' } });
      ok(ctx.inTabTitle(btn) === 0 && ctx.inTabTitle(ariaSpan) === 1 && ctx.inTabTitle(tabBtn) === 1
        && ctx.inTabTitle(inTablistBtn) === 1 && ctx.sc().c && ctx.sc().c.e === btn,
        label + ' ⑬c title-bar 祖先不误杀结构 button、aria span/role=tab/tablist 内 button 仍排除');
      ctx = mk(); page = new El('div', '', { className: 'page' });
      const ariaWrap2 = page.append(new El('div', '', { attrs: { 'aria-selected': 'true' } }));
      btn = ariaWrap2.append(new El('button', '立即签到', {}));
      setup(ctx, page, { text: '立即签到' });
      ok(ctx.inTabTitle(btn) === 0 && ctx.sc().c && ctx.sc().c.e === btn,
        label + ' ⑬c aria-selected 祖先不误杀结构 button');
      // P1-2 分层：怪词 span（手填）+ anchor button → 手填层胜
      ctx = mk(); page = new El('div', '', { className: 'card' });
      const weirdSpan = page.append(new El('span', '领取星球能量', { className: 'ck-custom' }));
      const kwBtn = page.append(new El('button', '每日签到', {}));
      setup(ctx, page, { text: '领取星球能量', anchor: { kw: '每日签到' } }); ctx.startAt = Date.now() - 10000;
      ok(!ctx.sc().c && ctx.sc().needRegion === 1,
        label + ' ⑬c 怪词 span 非控件全等→needRegion 不点 anchor button（got=' + (ctx.sc().c && ctx.sc().c.t) + '）');
      // 手填 div.btn + anchor button → 手填层胜
      ctx = mk(); page = new El('div', '', { className: 'card' });
      const divBtn = page.append(new El('div', '领取星球能量', { className: 'btn ck-custom' }));
      const kwBtn2 = page.append(new El('button', '每日签到', {}));
      setup(ctx, page, { text: '领取星球能量', anchor: { kw: '每日签到' } });
      ok(ctx.sc().c && ctx.sc().c.e === divBtn,
        label + ' ⑬c 手填 div.btn > anchor button（got=' + (ctx.sc().c && ctx.sc().c.t) + '/' + (ctx.sc().c && ctx.sc().c.e.tagName) + '）');
      // 手填禁用 + 模糊 enabled → waitEnable，不点模糊
      ctx = mk(); page = new El('div', '', { className: 'card' });
      const disBtn = page.append(new El('button', '立即签到', { disabled: true }));
      const enBtn = page.append(new El('button', '每日签到', {}));
      setup(ctx, page, { text: '立即签到', anchor: { kw: '每日签到' } });
      const rDis = ctx.sc();
      ok(!rDis.c && rDis.waitEnable === 1 && ctx.exactCustomBtn() && ctx.exactCustomBtn().dis === 1
        && ctx.exactCustomBtn().e === disBtn,
        label + ' ⑬c 手填禁用+模糊 enabled→waitEnable 不劫持（c=' + (rDis.c && rDis.c.t) + ' waitEnable=' + rDis.waitEnable + '）');
      // 手填含「打开」BD 词全等不被过滤；AL 手填全等 exact 也不过滤
      ctx = mk(); page = new El('div', '', { className: 'card' });
      const openBtn = page.append(new El('button', '打开签到', {}));
      const actBtn2 = page.append(new El('button', '立即签到', {}));
      setup(ctx, page, { text: '打开签到', anchor: { kw: '立即签到' } });
      ok(ctx.sc().c && ctx.sc().c.e === openBtn,
        label + ' ⑬c 手填「打开签到」全等不被 BD 过滤（got=' + (ctx.sc().c && ctx.sc().c.t) + '）');
      ctx = mk(); page = new El('div', '', { className: 'card' });
      const alBtn = page.append(new El('button', '已签到', {}));
      page.append(new El('button', '立即签到', {}));
      setup(ctx, page, { text: '已签到', anchor: { kw: '立即签到' } });
      ok(ctx.exactCustomBtn() && ctx.exactCustomBtn().e === alBtn,
        label + ' ⑬c 手填「已签到」全等 exact 不被 AL 过滤');
      // contains 第三层：anchor 全等 > 手填 contains
      ctx = mk(); page = new El('div', '', { className: 'card' });
      const containsBtn = page.append(new El('button', '领取星球能量', {}));
      const kwBtn3 = page.append(new El('button', '每日签到', {}));
      setup(ctx, page, { text: '星球能量', anchor: { kw: '每日签到' } }); ctx.startAt = Date.now() - 10000;
      ok(!ctx.sc().c && ctx.sc().needRegion === 1,
        label + ' ⑬c 手填无全等→needRegion，kw/contains 不抢先（got=' + (ctx.sc().c && ctx.sc().c.t) + '）');
      // P1-3 region：购买/查看详情无关按钮不点
      ctx = mk(); page = new El('div', '', { className: 'card' });
      const cardTitle2 = page.append(new El('div', '', { className: 'card-title' }));
      const regionTitle = cardTitle2.append(new El('span', '每日签到', {}));
      const buyBtn = page.append(new El('button', '购买套餐', {}));
      const detailBtn = page.append(new El('button', '查看详情', {}));
      setup(ctx, page, { anchor: { kw: '每日签到' } });
      ok(ctx.regionBtnOf(regionTitle) === null && !(ctx.sc().c && (ctx.sc().c.e === buyBtn || ctx.sc().c.e === detailBtn)),
        label + ' ⑬c 区域购买/查看详情无关按钮不点（region=' + (ctx.regionBtnOf(regionTitle) && ctx.regionBtnOf(regionTitle).t) + '）');
      // region 唯一无关 operable 可点；弱词 div.btn 相关可点（购买被 BD 挡）
      ctx = mk(); page = new El('div', '', { className: 'card' });
      const ct3 = page.append(new El('div', '', { className: 'card-title' }));
      const rt3 = ct3.append(new El('span', '每日签到', {}));
      const onlyBtn = page.append(new El('button', '开始探索', {}));
      setup(ctx, page, { anchor: { kw: '每日签到' } });
      ok(ctx.regionBtnOf(rt3) && ctx.regionBtnOf(rt3).e === onlyBtn && ctx.regionBtnOf(rt3).by === 'region',
        label + ' ⑬c 区域唯一无关 operable 可点');
      ctx = mk(); page = new El('div', '', { className: 'card' });
      const ct4 = page.append(new El('div', '', { className: 'card-title' }));
      const rt4 = ct4.append(new El('span', '每日签到', {}));
      const weakDivBtn = page.append(new El('div', '每日签到', { className: 'btn' }));
      page.append(new El('button', '充值订阅', {}));
      setup(ctx, page, { anchor: { kw: '每日签到' } });
      ok(ctx.regionBtnOf(rt4) && ctx.regionBtnOf(rt4).e === weakDivBtn,
        label + ' ⑬c 区域弱词 div.btn 相关候选可点、充值订阅 BD 挡下');
      // Q-P0-3：近层唯一无关 vs 远层文本相关 → 全层级先找相关
      ctx = mk(); page = new El('div', '', { className: 'page' });
      const nearCard = page.append(new El('div', '', { className: 'card' }));
      const ct5 = nearCard.append(new El('div', '', { className: 'card-title' }));
      const rt5 = ct5.append(new El('span', '每日签到', {}));
      const nearDetail = nearCard.append(new El('button', '查看详情', {}));
      const farCard = page.append(new El('div', '', { className: 'card' }));
      const farBtn = farCard.append(new El('button', '立即签到', {}));
      setup(ctx, page, { anchor: { kw: '每日签到' } });
      ok(ctx.regionBtnOf(rt5) && ctx.regionBtnOf(rt5).e === farBtn,
        label + ' ⑬c region 全层级文本相关优先于近层无关回落（got=' + (ctx.regionBtnOf(rt5) && ctx.regionBtnOf(rt5).t) + '）');
      // Q-P0-1：sel 命中结构元素但文本与手填明显不符 → 走 exact 比较
      ctx = mk(); page = new El('div', '', { className: 'page' });
      const selBtn = page.append(new El('button', '每日签到', { className: 'sel-target' }));
      const handBtn = page.append(new El('button', '立即签到', {}));
      setup(ctx, page, { sel: '.sel-target', text: '立即签到' });
      ctx.allDocs = () => [{ querySelectorAll: () => [selBtn] }];
      ok(ctx.sc().c && ctx.sc().c.e === handBtn,
        label + ' ⑬c sel 文本与手填不符→exact 手填 button 优先（got=' + (ctx.sc().c && ctx.sc().c.t) + '）');
      // sel 文本相符仍采用 sel；sel 不符且无手填全等候选时回落 sel（选择器配置不丢）
      ctx = mk(); page = new El('div', '', { className: 'page' });
      const selBtn2 = page.append(new El('button', '立即签到', { className: 'sel-target' }));
      const otherBtn = page.append(new El('button', '每日签到', {}));
      setup(ctx, page, { sel: '.sel-target', text: '立即签到', anchor: { kw: '每日签到' } });
      ctx.allDocs = () => [{ querySelectorAll: () => [selBtn2] }];
      ok(ctx.sc().c && ctx.sc().c.e === selBtn2 && ctx.sc().c.by === 'exact-text',
        label + ' ⑬c sel 文本相符→全等直点同一按钮（exact 在 sel 前）');
      ctx = mk(); page = new El('div', '', { className: 'page' });
      const selBtn3 = page.append(new El('button', '开始签到', { className: 'sel-target' }));
      setup(ctx, page, { sel: '.sel-target', text: '立即签到' }); ctx.startAt = Date.now() - 10000;
      ctx.allDocs = () => [{ querySelectorAll: () => [selBtn3] }];
      ok(!ctx.sc().c && ctx.sc().needRegion === 1,
        label + ' ⑬c sel 文本不符且无全等→needRegion 不猜点 sel');
      // P2 exact 排除 nav 链接
      ctx = mk(); page = new El('div', '', { className: 'page' });
      const nav = page.append(new El('nav', '', {}));
      const navLink = nav.append(new El('a', '立即签到', { className: 'nav-link' }));
      const kwBtn4 = page.append(new El('button', '每日签到', {}));
      setup(ctx, page, { text: '立即签到', anchor: { kw: '每日签到' } }); ctx.startAt = Date.now() - 10000;
      ok(!ctx.sc().c && ctx.sc().needRegion === 1,
        label + ' ⑬c exact 排除 nav 链接→needRegion 不落 anchor（got=' + (ctx.sc().c && ctx.sc().c.t) + '）');
      // P2 tried div.btn 包装层不误伤内含 button
      ctx = mk(); page = new El('div', '', { className: 'card' });
      const wrapBtn = page.append(new El('div', '', { className: 'btn wrap' }));
      const innerReal = wrapBtn.append(new El('button', '立即签到', {}));
      setup(ctx, page, { text: '立即签到' });
      ctx.markTried(wrapBtn);
      ok(ctx.isTried(innerReal) === 0 && ctx.sc().c && ctx.sc().c.e === innerReal,
        label + ' ⑬c tried div.btn 包装层不误伤内含 button');
      // P2/Q-P1 customTag 来源标 + 实际来源/身份措辞
      ctx = mk(); page = new El('div', '', { className: 'card' });
      btn = page.append(new El('button', '立即签到', { className: 'btn-primary', id: 'ckBtn' }));
      setup(ctx, page, { text: '立即签到', textFrom: 'manual', sel: '.x', selFrom: 'pick', anchor: { kw: '每日签到' }, kwFrom: 'learned' });
      const tag = ctx.customTag();
      ok(/manual/.test(tag) && /pick/.test(tag) && /learned/.test(tag) && !/采用自定义/.test(tag),
        label + ' ⑬c customTag 标 manual/pick/learned 且不误称采用：' + tag);
      ok(typeof ctx.srcTag === 'function' && /区域候选/.test(ctx.srcTag('region')) && /通用候选/.test(ctx.srcTag('generic'))
        && /手填全等/.test(ctx.srcTag('exact-text')) && typeof ctx.elDesc === 'function'
        && /button/.test(ctx.elDesc(btn)) && /btn-primary/.test(ctx.elDesc(btn)),
        label + ' ⑬c srcTag/elDesc 身份+命中路径措辞');
      // 通用候选 by 标
      ctx = mk(); page = new El('div', '', { className: 'card' });
      btn = page.append(new El('button', '立即签到', {}));
      setup(ctx, page, {});
      ok(ctx.sc().c && ctx.sc().c.e === btn && /通用/.test(ctx.srcTag(ctx.sc().c.by || '')),
        label + ' ⑬c 通用候选 by 标通用（by=' + (ctx.sc().c && ctx.sc().c.by) + '）');
      // Q-P1 isDis 稳定窗口：首次禁用先等、窗口后确认、启用清记录
      ctx = mk();
      const disEl = new El('button', '立即签到', { disabled: true });
      const firstWait = typeof ctx.disWait === 'function' ? ctx.disWait(disEl) : -1;
      if (ctx.disSeen && ctx.disSeen[0]) ctx.disSeen[0].t -= 3000;
      const stableWait = typeof ctx.disWait === 'function' ? ctx.disWait(disEl) : -1;
      disEl.disabled = false;
      const enabledWait = typeof ctx.disWait === 'function' ? ctx.disWait(disEl) : -1;
      disEl.disabled = true;
      const againWait = typeof ctx.disWait === 'function' ? ctx.disWait(disEl) : -1;
      ok(firstWait === 1 && stableWait === 0 && enabledWait === 0 && againWait === 1,
        label + ' ⑬c isDis 稳定窗口复检（first=' + firstWait + ' stable=' + stableWait + ' again=' + againWait + '）');
      // 横幅等待/超时带 customTag + 身份路径（AUTOCK 横幅 / ACT 结果文本）
      const srcJ = extractJavaJs(rel, name);
      if (label === 'AUTOCK') {
        ok(/等待点击『'\+waitWord\(\)/.test(srcJ)
          && /签到失败：验证未通过，请手动完成/.test(srcJ)
          && /签到失败：等待超时，请手动签到/.test(srcJ)
          && !/ban\([^)]*customTag/.test(srcJ)
          && /elDesc\(targetEl\)/.test(srcJ) && /srcTag\(/.test(srcJ),
          label + ' ⑬c 横幅一句话、身份+路径只进结果/日志');
      } else {
        ok(/安全验证等待超时· '\+customTag\(\)/.test(srcJ) && /clickedBy/.test(srcJ) && /clickedDesc/.test(srcJ),
          label + ' ⑬c ACT 超时/结果带 customTag+clickedBy/Desc');
      }
      ok(/购买\|充值\|支付\|订阅/.test(srcJ), label + ' ⑬c BD 扩购买/充值/支付/订阅');
    } catch (e) { ok(false, '⑬c ' + label + ' 异常：' + e.message); }
  }
  /* ⑬d 复审残留 P1：a.btn 型链接按钮结构豁免漏放——div.card-title>a.btn 立即签到
        sc=null；segmented/h2/aria 祖先、无自定义 a.btn 在 title 内均漏。
        口径：带 btn/button/ant-btn/el-button class 的 link 按结构按钮豁免祖先
        class/h/aria；普通 a 不豁免（tab-item 内普通链接不放行）；
        role=tab/tablist/menuitem 语义祖先与本体 role=tab 仍排除。
        P2：region 深层 ref 不再 body 全页回落冒充区域候选；
        AUTOCK 终局/手动横幅补 customTag。 */
  section('⑬d a.btn 链接按钮豁免 + region body 回落 + 横幅 customTag');
  for (const [label, rel, name] of [['AUTOCK', LOGIN, 'AUTOCK_JS'], ['ACT', MAIN, 'ACT_JS']]) {
    const mk = () => nativeCtx(extractJavaJs(rel, name));
    const setup = (ctx, page, H) => {
      const all = []; const walk = (e) => { all.push(e); e.children.forEach(walk); }; walk(page);
      all.forEach((e) => { e.ownerDocument = { defaultView: ctx.window }; });
      ctx.__all = all; ctx.H = H; return all;
    };
    try {
      // 主形状：card-title > a.btn 立即签到 + tab span 每日签到，手填+模糊异词
      let ctx = mk(); let page = new El('div', '', { className: 'page' });
      const tabItem = page.append(new El('div', '', { className: 'tab-item', cursor: 'pointer' }));
      const tabSpan = tabItem.append(new El('span', '每日签到', { cursor: 'pointer' }));
      const card = page.append(new El('div', '', { className: 'card' }));
      const cardTitle = card.append(new El('div', '', { className: 'card-title' }));
      cardTitle.append(new El('span', '每日签到', {}));
      let linkBtn = cardTitle.append(new El('a', '立即签到', { className: 'btn btn-primary' }));
      setup(ctx, page, { text: '立即签到', anchor: { kw: '每日签到' } });
      let r = ctx.sc();
      ok(ctx.inTabTitle(linkBtn) === 0 && ctx.candScore(linkBtn, '立即签到') > 0
        && r.c && r.c.e === linkBtn && !r.cardOnly,
        label + ' ⑬d card-title>a.btn 立即签到可点（sc=' + (r.c && r.c.t) + '/' + (r.c && r.c.e.tagName) + ' cardOnly=' + !!r.cardOnly + '）');
      // segmented 祖先 > a.ant-btn；h2 祖先 > a.el-button；aria-selected 祖先 > a.button
      for (const [shape, wrapTag, wrapOpts, linkCls] of [
        ['segmented>a.ant-btn', 'div', { className: 'segmented' }, 'ant-btn ant-btn-primary'],
        ['h2>a.el-button', 'h2', {}, 'el-button el-button--primary'],
        ['aria-selected>a.button', 'div', { attrs: { 'aria-selected': 'true' } }, 'button primary'],
        ['card-heading>a.btn', 'div', { className: 'card-heading' }, 'btn'],
      ]) {
        ctx = mk(); page = new El('div', '', { className: 'page' });
        const wrap = page.append(new El(wrapTag, '', wrapOpts));
        linkBtn = wrap.append(new El('a', '立即签到', { className: linkCls }));
        setup(ctx, page, { text: '立即签到', anchor: { kw: '每日签到' } });
        r = ctx.sc();
        ok(ctx.inTabTitle(linkBtn) === 0 && r.c && r.c.e === linkBtn,
          label + ' ⑬d ' + shape + ' 立即签到可点（sc=' + (r.c && r.c.t) + '）');
      }
      // 无自定义：a.btn 在 title 内走通用候选
      ctx = mk(); page = new El('div', '', { className: 'card' });
      const ctNo = page.append(new El('div', '', { className: 'card-title' }));
      ctNo.append(new El('span', '每日签到', {}));
      linkBtn = ctNo.append(new El('a', '立即签到', { className: 'btn' }));
      setup(ctx, page, {});
      r = ctx.sc();
      ok(r.c && r.c.e === linkBtn,
        label + ' ⑬d 无自定义 card-title>a.btn 通用可点（sc=' + (r.c && r.c.t) + '）');
      // 只有模糊词：区域内 a.btn（anchor 定位每日签到标题→区域按钮）
      ctx = mk(); page = new El('div', '', { className: 'card' });
      const ctKw = page.append(new El('div', '', { className: 'card-title' }));
      ctKw.append(new El('span', '每日签到', {}));
      linkBtn = ctKw.append(new El('a', '立即签到', { className: 'ant-btn' }));
      setup(ctx, page, { anchor: { kw: '每日签到' } });
      r = ctx.sc();
      ok(r.c && r.c.e === linkBtn,
        label + ' ⑬d 只有模糊词 card-title>a.ant-btn 区域可点（sc=' + (r.c && r.c.t) + '）');
      // 普通 a 不豁免：card-title 内普通 a、tab-item 内普通链接均不放行
      ctx = mk(); page = new El('div', '', { className: 'page' });
      const ctPlain = page.append(new El('div', '', { className: 'card-title' }));
      const plainA = ctPlain.append(new El('a', '立即签到', { className: 'ck-link' }));
      const tiPlain = page.append(new El('div', '', { className: 'tab-item', cursor: 'pointer' }));
      const tabPlainA = tiPlain.append(new El('a', '立即签到', {}));
      setup(ctx, page, { text: '立即签到', anchor: { kw: '每日签到' } });
      r = ctx.sc();
      ok(ctx.inTabTitle(plainA) === 1 && ctx.inTabTitle(tabPlainA) === 1
        && !(r.c && (r.c.e === plainA || r.c.e === tabPlainA)),
        label + ' ⑬d 普通 a 不豁免：card-title/tab-item 内普通链接不放行（sc=' + (r.c && r.c.t) + '）');
      // role 语义仍排除：a.btn 本体 role=tab、tablist 祖先内 a.btn
      ctx = mk(); page = new El('div', '', { className: 'page' });
      const roleTabA = page.append(new El('a', '立即签到', { className: 'btn', attrs: { role: 'tab', 'aria-selected': 'true' } }));
      const tablistWrap = page.append(new El('div', '', { attrs: { role: 'tablist' } }));
      const inTablistA = tablistWrap.append(new El('a', '立即签到', { className: 'btn' }));
      const menuWrap = page.append(new El('div', '', { attrs: { role: 'menuitem' } }));
      const inMenuA = menuWrap.append(new El('a', '立即签到', { className: 'el-button' }));
      setup(ctx, page, { text: '立即签到' });
      r = ctx.sc();
      ok(ctx.inTabTitle(roleTabA) === 1 && ctx.inTabTitle(inTablistA) === 1 && ctx.inTabTitle(inMenuA) === 1
        && !(r.c && (r.c.e === roleTabA || r.c.e === inTablistA || r.c.e === inMenuA)),
        label + ' ⑬d a.btn 本体 role=tab / tablist·menuitem 祖先仍排除');
      // P2 region body 回落：深层 ref（>6 层祖先才到 body）+ 异分支远按钮，
      // region 不得全页扫描冒充区域候选；手填全等仍由 exact 全局找到远按钮
      ctx = mk();
      const body = new El('body', '', {});
      let deep = body.append(new El('div', '', { className: 'branch-a' }));
      for (let i = 0; i < 7; i++) deep = deep.append(new El('div', '', { className: 'nest' }));
      const deepTitle = deep.append(new El('div', '', { className: 'card-title' }));
      const deepRef = deepTitle.append(new El('span', '每日签到', {}));
      const farBranch = body.append(new El('div', '', { className: 'branch-b' }));
      const farBtn = farBranch.append(new El('button', '立即签到', {}));
      setup(ctx, body, { text: '立即签到', anchor: { kw: '每日签到' } });
      ctx.D = { body };
      ok(ctx.regionBtnOf(deepRef) === null,
        label + ' ⑬d region 深层 ref 不 body 全页回落（region=' + (ctx.regionBtnOf(deepRef) && ctx.regionBtnOf(deepRef).t) + '）');
      r = ctx.sc();
      ok(r.c && r.c.e === farBtn && r.c.by === 'exact-text',
        label + ' ⑬d 深层 ref 时远按钮由 exact 全局命中、非 region 冒充（by=' + (r.c && r.c.by) + '）');
      // 深层 ref 但按钮在 6 层祖先区域内：region 仍可点
      ctx = mk(); page = new El('div', '', { className: 'page' });
      const nearCard = page.append(new El('div', '', { className: 'card' }));
      let nest = nearCard;
      for (let i = 0; i < 3; i++) nest = nest.append(new El('div', '', { className: 'nest' }));
      const nearTitle = nest.append(new El('div', '', { className: 'card-title' }));
      const nearRef = nearTitle.append(new El('span', '每日签到', {}));
      const nearBtn = nearCard.append(new El('a', '立即签到', { className: 'btn' }));
      setup(ctx, page, { anchor: { kw: '每日签到' } });
      ok(ctx.regionBtnOf(nearRef) && ctx.regionBtnOf(nearRef).e === nearBtn,
        label + ' ⑬d region 区域内 a.btn 仍可点');
      // P2 横幅 customTag：AUTOCK 终局/手动横幅全带；ACT 结果文本已带（⑬c 覆盖）
      const srcJ = extractJavaJs(rel, name);
      if (label === 'AUTOCK') {
        ok(/ban\('今日已签到',1\)/.test(srcJ)
          && /ban\('签到失败：按钮不可点，请手动确认',0\)/.test(srcJ)
          && /ban\('签到失败：'\+String\(net\.err\)/.test(srcJ)
          && /ban\('正在查找签到按钮…',0\)/.test(srcJ)
          && /ban\('签到失败：登录已失效，请重新登录',0\)/.test(srcJ)
          && !/ban\([^)]*customTag/.test(srcJ),
          label + ' ⑬d AUTOCK 横幅一句话（已签/禁用/失败/查找/登录）');
      }
    } catch (e) { ok(false, '⑬d ' + label + ' 异常：' + e.message); }
  }
  /* ⑭ 第四轮真站形状：顶层→iframe.custom-embed-frame(benefits: sidebar tab span
        每日签到)→section#pane-checkin>iframe#checkinFrame(button#checkinButton
        立即签到)。旧 allDocs 只穿一层、真按钮从未入池、区域候选选 sidebar span。
        新口径：递归全文档全等直接识别（不用评分）→找不到圈选区域→横幅一句话。 */
  section('⑭ 第四轮·两层 iframe 全等直接识别+圈选+横幅一句话');
  for (const [label, rel, name] of [['AUTOCK', LOGIN, 'AUTOCK_JS'], ['ACT', MAIN, 'ACT_JS']]) {
    const srcJ = extractJavaJs(rel, name);
    const mkWin = () => ({
      innerWidth: 390, innerHeight: 800,
      getComputedStyle: (e) => ({
        cursor: e._cursor || (e.style && e.style.cursor) || '',
        display: (e.style && e.style.display) || (e._visible === false ? 'none' : 'block'),
        visibility: (e.style && e.style.visibility) || 'visible',
        opacity: (e.style && e.style.opacity) || '1',
        pointerEvents: (e.style && e.style.pointerEvents) || 'auto',
        position: (e.style && e.style.position) || 'static',
      }),
    });
    const mkDoc = (win) => {
      const body = new El('body', '', {});
      const doc = {
        body, documentElement: body, readyState: 'complete', defaultView: win,
        querySelectorAll: (sel) => body.querySelectorAll(sel),
        querySelector: (sel) => body.querySelector(sel),
        getElementById: (id) => body.querySelectorAll('*').find((e) => e.id === id) || null,
        createElement: (t) => new El(t, '', {}),
      };
      body.ownerDocument = doc;
      const setDoc = (e) => { e.ownerDocument = doc; e.children.forEach(setDoc); };
      doc._setDoc = () => setDoc(body);
      return doc;
    };
    const buildLiZi = (opts) => {
      opts = opts || {};
      const win = mkWin();
      const topDoc = mkDoc(win), benDoc = mkDoc(mkWin()), ckDoc = mkDoc(mkWin());
      // checkin 文档：h1 每日签到 + button#checkinButton 立即签到
      ckDoc.body.append(new El('h1', '每日签到', {}));
      const btn = ckDoc.body.append(new El('button', opts.btnText === undefined ? '立即签到' : opts.btnText, {
        id: 'checkinButton', className: 'checkin-button', disabled: !!opts.btnDisabled,
        rect: { left: 100, top: 100, width: 190, height: 44, right: 290, bottom: 144 },
      }));
      if (opts.extraBtn) ckDoc.body.append(opts.extraBtn);
      ckDoc._setDoc();
      // benefits 文档：sidebar tab span + paneTitle + section>iframe#checkinFrame
      const aside = benDoc.body.append(new El('aside', '', { className: 'benefits-sidebar' }));
      const nav = aside.append(new El('nav', '', {}));
      const tabBtn = nav.append(new El('button', '', {
        className: 'benefits-sidebar-item', cursor: 'pointer', attrs: { 'data-tab': 'checkin' },
        rect: { left: 0, top: 120, width: 110, height: 48, right: 110, bottom: 168 },
      }));
      const tabSpan = tabBtn.append(new El('span', '', { className: 'benefits-sidebar-copy', cursor: 'pointer' }));
      const strong = tabSpan.append(new El('strong', '每日签到', { cursor: 'pointer' }));
      benDoc.body.append(new El('h2', '每日签到', { id: 'paneTitle' }));
      const section = benDoc.body.append(new El('section', '', { id: 'pane-checkin' }));
      const ckFrame = section.append(new El('iframe', '', {
        id: 'checkinFrame', src: 'https://lizi.example.com/checkin',
        rect: { left: 110, top: 200, width: 280, height: 300, right: 390, bottom: 500 },
        style: opts.frameHidden ? { display: 'none' } : {},
      }));
      ckFrame.contentDocument = ckDoc; ckFrame.contentWindow = ckDoc.defaultView;
      benDoc._setDoc();
      // 顶层：iframe.custom-embed-frame
      const benFrame = topDoc.body.append(new El('iframe', '', {
        className: 'custom-embed-frame', src: 'https://lizi.example.com/custom/benefits',
        rect: { left: 0, top: 80, width: 390, height: 620, right: 390, bottom: 700 },
      }));
      benFrame.contentDocument = benDoc; benFrame.contentWindow = benDoc.defaultView;
      if (opts.crossFrame) {
        const cf = topDoc.body.append(new El('iframe', '', {
          src: 'https://challenges.cloudflare.com/turnstile', rect: { left: 0, top: 720, width: 300, height: 65, right: 300, bottom: 785 },
        }));
        cf.contentDocument = null;
      }
      topDoc._setDoc();
      return { win, topDoc, benDoc, ckDoc, btn, tabBtn, tabSpan, strong, ckFrame, benFrame };
    };
    const setupReal = (ctx, fx, H) => {
      // 装真实 allDocs/qaAll/walkRoots/vs（nativeCtx 默认桩只供旧形状）
      for (const fn of ['walkRoots', 'allDocs', 'qaAll', 'vs']) {
        try { vm.runInContext(extractFn(srcJ, fn), ctx); } catch (e) { /* 红阶段缺失 */ }
      }
      ctx.D = fx.topDoc; ctx.window = fx.win; ctx.H = H;
      ctx.startAt = Date.now(); ctx.preDelayMs = 0;
      return ctx;
    };
    try {
      // 主形状：ckBtnText=立即签到 + kw=签到 → 穿两层 iframe 点真按钮，不点 sidebar span
      let fx = buildLiZi(); let ctx = setupReal(nativeCtx(srcJ), fx, { text: '立即签到', anchor: { kw: '签到' }, needVisible: 1 });
      let r = ctx.sc();
      ok(r.c && r.c.e === fx.btn && r.c.by === 'exact-text',
        label + ' ⑭ 两层iframe+sidebar span+kw签到→全等直点 button#checkinButton（got=' + (r.c && r.c.t) + '/' + (r.c && r.c.e.tagName) + '.' + (r.c && r.c.e.className) + ' by=' + (r.c && r.c.by) + '）');
      ok(typeof ctx.allDocs === 'function' && ctx.allDocs().length === 3,
        label + ' ⑭ allDocs 递归三层文档（n=' + (ctx.allDocs && ctx.allDocs().length) + '）');
      ok(typeof ctx.findCustomExact === 'function' && ctx.findCustomExact() && ctx.findCustomExact().e === fx.btn,
        label + ' ⑭ findCustomExact 全层全等命中真按钮');
      ok(typeof ctx.topRect === 'function' && ctx.topRect(fx.btn).left === 210 && ctx.topRect(fx.btn).top === 380,
        label + ' ⑭ 跨 iframe rect 平移顶层视口（left=' + (ctx.topRect && ctx.topRect(fx.btn).left) + ' top=' + (ctx.topRect && ctx.topRect(fx.btn).top) + '）');
      // disabled（CF 未过）→ waitEnable 等待，绝不回落 sidebar span
      fx = buildLiZi({ btnDisabled: true });
      ctx = setupReal(nativeCtx(srcJ), fx, { text: '立即签到', anchor: { kw: '签到' }, needVisible: 1 });
      r = ctx.sc();
      ok(!r.c && r.waitEnable === 1,
        label + ' ⑭ 全等按钮 disabled→waitEnable 不兜底（c=' + (r.c && r.c.t) + ' waitEnable=' + r.waitEnable + '）');
      // 1/2/3 字全等任意长度
      for (const w of ['签', '签到', '去签到']) {
        fx = buildLiZi({ btnText: w });
        ctx = setupReal(nativeCtx(srcJ), fx, { text: w, anchor: { kw: '签到' } });
        r = ctx.sc();
        ok(r.c && r.c.e === fx.btn, label + ' ⑭ ' + w.length + '字全等「' + w + '」直点（got=' + (r.c && r.c.t) + '）');
      }
      // 按钮叫每日签到（自定义=每日签到）→ 点 button 不点 tab span/标题
      fx = buildLiZi({ btnText: '每日签到' });
      ctx = setupReal(nativeCtx(srcJ), fx, { text: '每日签到', anchor: { kw: '签到' } });
      r = ctx.sc();
      ok(r.c && r.c.e === fx.btn, label + ' ⑭ 按钮叫每日签到→点 button（got=' + (r.c && r.c.e.tagName) + '.' + (r.c && r.c.e.className) + '）');
      // 怪词
      fx = buildLiZi({ btnText: '领取星球能量' });
      ctx = setupReal(nativeCtx(srcJ), fx, { text: '领取星球能量', anchor: { kw: '签到' } });
      ok(ctx.sc().c && ctx.sc().c.e === fx.btn, label + ' ⑭ 怪词全等直点');
      // 无自定义 → 通用兜底真控件白名单，不点 sidebar span
      fx = buildLiZi();
      ctx = setupReal(nativeCtx(srcJ), fx, {});
      r = ctx.sc();
      ok(r.c && r.c.e === fx.btn, label + ' ⑭ 无自定义通用兜底点真按钮非 sidebar span（got=' + (r.c && r.c.t) + '/' + (r.c && r.c.e.className) + '）');
      // 全等找不到：未稳定先等待（不提前兜底/不点 span），稳定后 needRegion
      fx = buildLiZi({ btnText: '马上领取' });
      ctx = setupReal(nativeCtx(srcJ), fx, { text: '立即签到', anchor: { kw: '签到' } });
      r = ctx.sc();
      ok(!r.c && !r.needRegion && (r.loading || r.waitExact),
        label + ' ⑭ 全等未找到未稳定→等待不兜底（c=' + (r.c && r.c.t) + ' needRegion=' + r.needRegion + '）');
      ctx.startAt = Date.now() - 10000;
      r = ctx.sc();
      ok(!r.c && r.needRegion === 1,
        label + ' ⑭ 全等稳定未找到→needRegion 圈选（c=' + (r.c && r.c.t) + '/' + (r.c && r.c.e.className) + ' needRegion=' + r.needRegion + '）');
      ok(typeof ctx.regionPrompt === 'function' && ctx.regionPrompt() === '没找到『立即签到』，请圈出点击区域',
        label + ' ⑭ 圈选横幅一句话：' + (ctx.regionPrompt && ctx.regionPrompt()));
      // 已存区域：先全页全等（找不到）→只在区域内找；区域外同名不点
      const region = { x: 0.5, y: 0.4, w: 0.5, h: 0.25 }; // 顶层视口：x195-390,y320-520，含真按钮(210,380,190x44)
      fx = buildLiZi({ btnText: '马上领取' });
      ctx = setupReal(nativeCtx(srcJ), fx, { text: '立即签到', anchor: { kw: '签到' }, region });
      ctx.startAt = Date.now() - 10000;
      r = ctx.sc();
      ok(r.c && r.c.e === fx.btn && r.c.by === 'region-custom',
        label + ' ⑭ 区域内找主按钮（got=' + (r.c && r.c.t) + ' by=' + (r.c && r.c.by) + '）');
      fx = buildLiZi({ btnText: '马上领取' });
      ctx = setupReal(nativeCtx(srcJ), fx, { text: '立即签到', region: { x: 0, y: 0, w: 0.3, h: 0.2 } });
      ctx.startAt = Date.now() - 10000;
      r = ctx.sc();
      ok(!r.c && r.needRegion === 1, label + ' ⑭ 区域外按钮不点→needRegion（c=' + (r.c && r.c.t) + '）');
      // 区域内唯一/最大主按钮：小链接+大按钮取大按钮；区域内 tab span 不点
      const smallLink = new El('a', '查看规则', { attrs: { href: '/rules' }, rect: { left: 120, top: 160, width: 60, height: 20, right: 180, bottom: 180 } });
      fx = buildLiZi({ btnText: '马上领取', extraBtn: smallLink });
      ctx = setupReal(nativeCtx(srcJ), fx, { text: '立即签到', region });
      ctx.startAt = Date.now() - 10000;
      r = ctx.sc();
      ok(r.c && r.c.e === fx.btn, label + ' ⑭ 区域内取最大主按钮非小链接（got=' + (r.c && r.c.t) + '）');
      // 全等文案 span（非控件）拒绝；内层 span 全等→点结构祖先 button
      fx = buildLiZi({ btnText: '马上领取' });
      const p = fx.ckDoc.body.append(new El('p', '', {}));
      p.append(new El('span', '立即签到', { cursor: 'pointer' }));
      fx.ckDoc._setDoc();
      ctx = setupReal(nativeCtx(srcJ), fx, { text: '立即签到', anchor: { kw: '签到' } });
      ctx.startAt = Date.now() - 10000;
      r = ctx.sc();
      ok(!r.c && r.needRegion === 1, label + ' ⑭ 全等文案 span 非控件拒绝→needRegion（c=' + (r.c && r.c.t) + '/' + (r.c && r.c.e.tagName) + '）');
      fx = buildLiZi({ btnText: '' });
      fx.btn.append(new El('span', '立即签到', {}));
      fx.ckDoc._setDoc();
      ctx = setupReal(nativeCtx(srcJ), fx, { text: '立即签到' });
      r = ctx.sc();
      ok(r.c && r.c.e === fx.btn, label + ' ⑭ 内层 span 全等→点祖先 button（got=' + (r.c && r.c.e.tagName) + '）');
      // iframe 隐藏（tab 未激活）→ 按钮不可见不点
      fx = buildLiZi({ frameHidden: true });
      ctx = setupReal(nativeCtx(srcJ), fx, { text: '立即签到', anchor: { kw: '签到' } });
      ctx.startAt = Date.now() - 10000;
      r = ctx.sc();
      ok(!r.c && ctx.vs(fx.btn) === 0, label + ' ⑭ checkinFrame 隐藏→vs 跨层判不可见不点（c=' + (r.c && r.c.t) + ' vs=' + ctx.vs(fx.btn) + '）');
      // 跨源 iframe 跳过标记不中断；深度上限+防环
      fx = buildLiZi({ crossFrame: true });
      ctx = setupReal(nativeCtx(srcJ), fx, { text: '立即签到' });
      r = ctx.sc();
      ok(r.c && r.c.e === fx.btn && ctx.allDocsMeta && ctx.allDocsMeta().cross >= 1,
        label + ' ⑭ 跨源 iframe 跳过标记且不中断（cross=' + (ctx.allDocsMeta && ctx.allDocsMeta().cross) + '）');
      // 归一化区域
      ok(typeof ctx.normRegion === 'function'
        && JSON.stringify(ctx.normRegion({ x: 0.1234, y: 0.2, w: 0.5, h: 0.1 })) === JSON.stringify({ x: 0.123, y: 0.2, w: 0.5, h: 0.1 })
        && ctx.normRegion({ x: 0, y: 0, w: 0, h: 0 }) === null
        && ctx.normRegion(null) === null && ctx.normRegion({ x: 'a', y: 0, w: 1, h: 1 }) === null,
        label + ' ⑭ 区域归一化/非法拒绝');
      // 横幅一句话（AUTOCK）：等待/成功/失败短句，无类名/字段/评分/来源细节
      if (label === 'AUTOCK') {
        const bans = [...srcJ.matchAll(/ban\('([^']*)'/g)].map((m) => m[1]);
        ok(/等待点击『/.test(srcJ) && /签到成功/.test(srcJ) && /今日已签到/.test(srcJ),
          label + ' ⑭ 横幅等待「等待点击『词』」+成功一句话');
        ok(!/ban\([^)]*(customTag|elDesc|srcTag|lastClickDesc|lastClickKind|candScore)/.test(srcJ),
          label + ' ⑭ 横幅不进类名/字段/评分/来源（诊断只进日志/结果）');
        ok(bans.every((b) => b.length <= 26), label + ' ⑭ 横幅文案砍最短（最长=' + Math.max(...bans.map((b) => b.length)) + '）');
        ok(/没找到『/.test(srcJ) && /请圈出点击区域/.test(srcJ) && /__jz_pick_bar/.test(srcJ) && /__jz_pick_box/.test(srcJ)
          && /RelayPickSink/.test(srcJ) && /重圈/.test(srcJ) && /确认/.test(srcJ) && /取消/.test(srcJ) && /清除/.test(srcJ),
          label + ' ⑭ 圈选覆盖层复用 PICK bar/box+RelayPickSink，含确认/重圈/取消/清除');
      } else {
        ok(/needRegion/.test(srcJ), label + ' ⑭ 后台无区域 needRegion 回落不猜点');
      }
      // 终审探针：深度上限/防环/shadow DOM/区域禁用/多全等视口优先/armAll 覆盖内层
      ok(/function armAll\(\)\{var ds=allDocs\(\)/.test(srcJ), label + ' ⑭ armAll 走递归 allDocs 覆盖内层 iframe');
      {
        // 6 层嵌套：深度上限 5 不崩、最深按钮不入池→needRegion（不猜点外层）
        let docs = []; let parentDoc = null; let topFx = null;
        for (let d = 0; d < 7; d++) { const doc = mkDoc(mkWin()); docs.push(doc); }
        for (let d = 0; d < 6; d++) {
          const fr = docs[d].body.append(new El('iframe', '', { src: 'https://x.example.com/f' + d, rect: { left: 0, top: 0, width: 390, height: 800, right: 390, bottom: 800 } }));
          fr.contentDocument = docs[d + 1]; fr.contentWindow = docs[d + 1].defaultView;
          docs[d]._setDoc();
        }
        const deepBtn = docs[6].body.append(new El('button', '立即签到', {}));
        docs[6]._setDoc();
        let cctx = setupReal(nativeCtx(srcJ), { topDoc: docs[0], win: docs[0].defaultView }, { text: '立即签到' });
        cctx.startAt = Date.now() - 10000;
        const rr = cctx.sc();
        ok(cctx.allDocs().length === 6 && !rr.c && rr.needRegion === 1,
          label + ' ⑭ iframe 深度上限5：6层文档入池、7层按钮不猜点→needRegion（docs=' + cctx.allDocs().length + '）');
        // 防环：iframe 指回顶层文档不死循环
        const cyc = docs[1].body.append(new El('iframe', '', { src: 'https://x.example.com/cyc' }));
        cyc.contentDocument = docs[0]; docs[1]._setDoc();
        cctx.__metaCache = null;
        ok(cctx.allDocs().length === 6, label + ' ⑭ iframe 防环不重复入池');
      }
      {
        // shadow DOM 内全等按钮
        const fxS = buildLiZi({ btnText: '马上领取' });
        const host = fxS.ckDoc.body.append(new El('div', '', {}));
        const shadowBtn = new El('button', '立即签到', { rect: { left: 10, top: 10, width: 120, height: 40, right: 130, bottom: 50 } });
        host.shadowRoot = { querySelectorAll: (sel) => [shadowBtn].filter((e) => e.matchesSel(sel)) };
        shadowBtn.ownerDocument = fxS.ckDoc;
        fxS.ckDoc._setDoc(); shadowBtn.ownerDocument = fxS.ckDoc;
        const cctx = setupReal(nativeCtx(srcJ), fxS, { text: '立即签到' });
        const rr = cctx.sc();
        ok(rr.c && rr.c.e === shadowBtn, label + ' ⑭ shadow DOM 全等按钮可达（got=' + (rr.c && rr.c.t) + '）');
      }
      {
        // 区域内按钮 disabled → waitEnable 不点区域外
        const fxD = buildLiZi({ btnText: '马上领取', btnDisabled: true });
        const cctx = setupReal(nativeCtx(srcJ), fxD, { text: '立即签到', region: { x: 0.5, y: 0.4, w: 0.5, h: 0.25 } });
        cctx.startAt = Date.now() - 10000;
        const rr = cctx.sc();
        ok(!rr.c && rr.waitEnable === 1, label + ' ⑭ 区域内按钮 disabled→waitEnable');
      }
      {
        // 多个全等：视口内优先于视口外（DOM 顺序在后也胜）
        const fxM = buildLiZi({ btnText: '立即签到' });
        fxM.btn._rect = { left: 100, top: 900, width: 190, height: 44, right: 290, bottom: 944 };
        const inBtn = fxM.ckDoc.body.append(new El('button', '立即签到', { rect: { left: 100, top: 100, width: 190, height: 44, right: 290, bottom: 144 } }));
        fxM.ckDoc._setDoc();
        const cctx = setupReal(nativeCtx(srcJ), fxM, { text: '立即签到' });
        const rr = cctx.sc();
        ok(rr.c && rr.c.e === inBtn, label + ' ⑭ 多全等视口内优先');
      }
      /* ⑮ 终审3个P2：①区域内只有sidebar tab不点 ②CF/骨架/iframe空窗
            未过不弹圈选盖Turnstile ③圈选确认后仍needRegion终局manual不成环 */
      {
        // P2-1 区域只圈住 sidebar tab button「每日签到」→ 不点、needRegion
        const sideRegion = { x: 0, y: 0.2, w: 0.35, h: 0.1 }; // 含 tab(0,200,110x48) 不含真按钮(210,380)
        let fx1 = buildLiZi({ btnText: '马上领取' });
        let ctx1 = setupReal(nativeCtx(srcJ), fx1, { text: '立即签到', region: sideRegion });
        ctx1.startAt = Date.now() - 10000;
        ok(ctx1.regionBtnIn(sideRegion) === null,
          label + ' ⑮ P2-1 区域内只有sidebar tab→regionBtnIn null（got=' + (ctx1.regionBtnIn(sideRegion) && ctx1.regionBtnIn(sideRegion).t) + '）');
        let r1 = ctx1.sc();
        ok(!r1.c && r1.needRegion === 1,
          label + ' ⑮ P2-1 区域内只有sidebar tab→needRegion不点tab（c=' + (r1.c && r1.c.t) + '/' + (r1.c && r1.c.e.className) + '）');
        // P2-1 正控：区域同时含 tab 与真按钮→点真按钮（坏祖先排除不过杀）
        fx1 = buildLiZi({ btnText: '马上领取' });
        ctx1 = setupReal(nativeCtx(srcJ), fx1, { text: '立即签到', region: { x: 0, y: 0.2, w: 1, h: 0.45 } });
        ctx1.startAt = Date.now() - 10000;
        r1 = ctx1.sc();
        ok(r1.c && r1.c.e === fx1.btn,
          label + ' ⑮ P2-1 区域含tab+真按钮→点真按钮（got=' + (r1.c && r1.c.t) + '/' + (r1.c && r1.c.e.className) + '）');
        // P2-2 CF未过+按钮未渲染：过6s/10s硬顶也不needRegion（不弹圈选盖Turnstile）
        for (const el of [7000, 10000]) {
          const fx2 = buildLiZi({ btnText: '马上领取' });
          const ctx2 = setupReal(nativeCtx(srcJ), fx2, { text: '立即签到' });
          ctx2.chDom = () => 1; ctx2.cf = () => 0; ctx2.hasSkeleton = () => 0;
          ctx2.startAt = Date.now() - el;
          const r2 = ctx2.sc();
          ok(!r2.c && !r2.needRegion && r2.waitExact === 1,
            label + ' ⑮ P2-2 CF未过+按钮未渲染 elapsed=' + el + '→waitExact不圈选（needRegion=' + r2.needRegion + '）');
        }
        // P2-2 骨架未消 / iframe reload空窗(notReady)：过10s也不needRegion
        {
          const fx2 = buildLiZi({ btnText: '马上领取' });
          const ctx2 = setupReal(nativeCtx(srcJ), fx2, { text: '立即签到' });
          ctx2.chDom = () => 0; ctx2.cf = () => 0; ctx2.hasSkeleton = () => 1;
          ctx2.startAt = Date.now() - 10000;
          const r2 = ctx2.sc();
          ok(!r2.c && !r2.needRegion && r2.waitExact === 1,
            label + ' ⑮ P2-2 骨架未消 elapsed=10000→waitExact不圈选（needRegion=' + r2.needRegion + '）');
        }
        {
          const fx2 = buildLiZi({ btnText: '马上领取' });
          fx2.ckDoc.readyState = 'loading'; // iframe reload空窗
          const ctx2 = setupReal(nativeCtx(srcJ), fx2, { text: '立即签到' });
          ctx2.chDom = () => 0; ctx2.cf = () => 0; ctx2.hasSkeleton = () => 0;
          ctx2.startAt = Date.now() - 10000;
          const r2 = ctx2.sc();
          ok(!r2.c && !r2.needRegion && r2.waitExact === 1,
            label + ' ⑮ P2-2 iframe空窗notReady elapsed=10000→waitExact不圈选（needRegion=' + r2.needRegion + '）');
        }
        {
          const fx2 = buildLiZi({ btnText: '马上领取' });
          fx2.ckDoc.body.children = []; // iframe reload空窗：about:blank空文档、readyState complete
          const ctx2 = setupReal(nativeCtx(srcJ), fx2, { text: '立即签到' });
          ctx2.chDom = () => 0; ctx2.cf = () => 0; ctx2.hasSkeleton = () => 0;
          ctx2.startAt = Date.now() - 10000;
          const r2 = ctx2.sc();
          ok(!r2.c && !r2.needRegion && r2.waitExact === 1,
            label + ' ⑮ P2-2 iframe空文档空窗 elapsed=10000→waitExact不圈选（needRegion=' + r2.needRegion + '）');
        }
        // P2-2 正控：CF已过→稳定needRegion照常圈选（不永久堵死）
        {
          const fx2 = buildLiZi({ btnText: '马上领取' });
          const ctx2 = setupReal(nativeCtx(srcJ), fx2, { text: '立即签到' });
          ctx2.chDom = () => 1; ctx2.cf = () => 1; ctx2.hasSkeleton = () => 0;
          ctx2.startAt = Date.now() - 10000;
          const r2 = ctx2.sc();
          ok(!r2.c && r2.needRegion === 1,
            label + ' ⑮ P2-2 CF已过→needRegion照常（needRegion=' + r2.needRegion + '）');
        }
        // P2-2 圈选确认force不绕CF；无CF时force立即续跑照常
        {
          const fx2 = buildLiZi({ btnText: '马上领取' });
          const ctx2 = setupReal(nativeCtx(srcJ), fx2, { text: '立即签到', region: { x: 0, y: 0, w: 0.3, h: 0.2 } });
          ctx2.chDom = () => 1; ctx2.cf = () => 0; ctx2.hasSkeleton = () => 0; ctx2.__exactForce = 1;
          const r2 = ctx2.sc();
          ok(!r2.c && !r2.needRegion && r2.waitExact === 1,
            label + ' ⑮ P2-2 确认force+CF未过→waitExact（needRegion=' + r2.needRegion + '）');
          const fx3 = buildLiZi({ btnText: '马上领取' });
          const ctx3 = setupReal(nativeCtx(srcJ), fx3, { text: '立即签到', region: { x: 0, y: 0, w: 0.3, h: 0.2 } });
          ctx3.chDom = () => 0; ctx3.cf = () => 0; ctx3.hasSkeleton = () => 0; ctx3.__exactForce = 1;
          const r3 = ctx3.sc();
          ok(!r3.c && r3.needRegion === 1,
            label + ' ⑮ P2-2 确认force+无CF→立即needRegion续跑判定（needRegion=' + r3.needRegion + '）');
        }
        if (label === 'AUTOCK') {
          // P2-2/P2-3 loop行为：chPend不弹覆盖层 / 确认后终局manual / 普通needRegion照弹
          const mkLoop = (scRes, chVal, justPicked, ticks) => {
            const fxL = buildLiZi();
            const ctxL = setupReal(nativeCtx(srcJ), fxL, { text: '立即签到' });
            vm.runInContext(extractFn(srcJ, 'loop'), ctxL);
            const st = { overlay: 0, bans: [], rps: [], timers: 0 };
            ctxL.dn = 0; ctxL.armAll = () => {}; ctxL.location = { href: 'https://x.example.com/checkin' };
            ctxL.lastHref = ctxL.location.href; ctxL.chScr = 0; ctxL.pt = () => '';
            ctxL.clicked = 0; ctxL.clicking = 0; ctxL.OK = /__ok__/; ctxL.CH_ERR = /__cherr__/;
            ctxL.net = { exp: 0, al: 0, err: '', chErr: 0, hits: 0, raw: 0, ok: 0 };
            ctxL.hasSkeleton = () => 0; ctxL.ticks = ticks || 0; ctxL.stepIdx = 0; ctxL.steps = []; ctxL.stepTicks = 0;
            ctxL.sawDisBtn = 0; ctxL.chDone = 0; ctxL.chMs = 0; ctxL.sc0 = 0; ctxL.preHits = 0;
            ctxL.hasCfField = () => 1; ctxL.cf = () => 0; ctxL.ch = () => chVal;
            ctxL.sc = () => scRes; ctxL.__regionJustPicked = justPicked;
            ctxL.ban = (m) => st.bans.push(m); ctxL.rp = (o) => st.rps.push(o);
            ctxL.showRegionOverlay = () => { st.overlay++; };
            ctxL.setTimeout = () => { st.timers++; return 0; };
            ctxL.loop();
            return st;
          };
          let stL = mkLoop({ needRegion: 1 }, 1, 0, 0);
          ok(stL.overlay === 0 && stL.rps.length === 0 && stL.timers > 0
            && stL.bans.some((b) => /等待安全验证/.test(b)),
            label + ' ⑮ P2-2 loop needRegion+chPend→不弹圈选等验证（overlay=' + stL.overlay + ' bans=' + stL.bans.join('|') + '）');
          stL = mkLoop({ needRegion: 1 }, 0, 1, 0);
          ok(stL.overlay === 0 && stL.rps.length === 1 && stL.rps[0].needRegion === true
            && !stL.rps[0].clicked && /区域内没找到/.test(stL.rps[0].text || '')
            && /手动签到/.test(stL.rps[0].text || '')
            && stL.bans.length === 1 && stL.bans[0].length <= 26,
            label + ' ⑮ P2-3 确认后仍needRegion→一句话终局manual不重开（overlay=' + stL.overlay + ' rp=' + JSON.stringify(stL.rps[0] || null) + ' ban=' + stL.bans.join('|') + '）');
          stL = mkLoop({ needRegion: 1 }, 0, 0, 0);
          ok(stL.overlay === 1 && stL.rps.length === 0,
            label + ' ⑮ P2-3 普通needRegion照弹圈选（overlay=' + stL.overlay + '）');
          stL = mkLoop({ waitExact: 1, loading: 1 }, 1, 0, 60);
          ok(stL.overlay === 0 && stL.rps.length === 1 && stL.rps[0].verify === true,
            label + ' ⑮ P2-2 waitExact超限+chPend→verify终局不无限等（rp=' + JSON.stringify(stL.rps[0] || null) + ' timers=' + stL.timers + '）');
          stL = mkLoop({ waitExact: 1, loading: 1 }, 1, 0, 0);
          ok(stL.overlay === 0 && stL.rps.length === 0 && stL.timers > 0,
            label + ' ⑮ P2-2 waitExact未超限→继续等不弹圈选');
          ok(/__regionJustPicked=1/.test(srcJ),
            label + ' ⑮ P2-3 圈选确认置__regionJustPicked');
        } else {
          ok(!/showRegionOverlay/.test(srcJ) && /needRegion:true/.test(srcJ),
            label + ' ⑮ P2-3 后台无覆盖层、needRegion回落前台manual');
        }
      }
    } catch (e) { ok(false, '⑭ ' + label + ' 异常：' + e.message + ' ' + (e.stack || '').split('\n')[1]); }
  }
  /* ⑭b 区域传递链：SHARED_FIELDS/buildCkHint/Bg hint/saveCkCfg 清除/PICK 圈选入口 */
  section('⑭b 区域传递链');
  try {
    const ctxR = loadFns(M03, ['normalizeCkPos', 'normalizeCkAnchor', 'normalizeCkSteps', 'normalizeCkRegion', 'resolveCkDelayMs', 'buildCkHint'], {});
    const hintR = ctxR.buildCkHint({ ckBtnText: '立即签到', ckBtnRegion: { x: 0.5, y: 0.4, w: 0.5, h: 0.25 } }, {});
    ok(hintR && hintR.region && hintR.region.x === 0.5 && hintR.text === '立即签到',
      'buildCkHint 带 region：' + JSON.stringify(hintR));
    ok(ctxR.normalizeCkRegion({ x: -0.5, y: 0, w: 2, h: 0.1 }) === null
      || (ctxR.normalizeCkRegion({ x: 0.1, y: 0.1, w: 0.01, h: 0.01 }) === null),
      'normalizeCkRegion 过小/越界拒绝');
    const src01r = read('web/src/modules/01-core-bridge-state.js');
    ok(/SHARED_FIELDS[\s\S]{0,600}ckBtnRegion/.test(src01r), 'SHARED_FIELDS 含 ckBtnRegion（多账号共享）');
    const srcBg = read('native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java');
    ok(/ckBtnRegion/.test(srcBg) && /"region"/.test(srcBg), 'Bg hint 带 region（后台只用已存区域）');
    const src04r = read(M04);
    ok(/delete st\.ckBtnRegion/.test(src04r), 'saveCkCfg/reset 清除 ckBtnRegion');
    const srcLogin = read(LOGIN);
    ok(/pickedRegion/.test(srcLogin) && /regionPicked/.test(srcLogin) && /RESULT_CK_REGION/.test(srcLogin)
      && /圈选区域/.test(srcLogin), 'PICK 圈选入口+RelayPickSink pickedRegion/regionPicked+结果回传');
    ok(/ckBtnRegion/.test(read(MAIN)), 'Main 结果透传 ckBtnRegion');
    const ctxT = loadFns(M03, ['normalizeCkPos', 'normalizeCkAnchor', 'normalizeCkSteps', 'normalizeCkRegion', 'saveTaughtCkPage'], {
      siteOrigin: () => 'https://x.example.com', originOf: (u) => { try { return new URL(u).origin; } catch (e) { return ''; } },
      saveStations: () => {}, URL,
    });
    const stR = { ckBtnText: '立即签到', ckBtnTextSrc: 'manual' };
    ctxT.saveTaughtCkPage(stR, { ckPicked: true, ckBtnRegion: { x: 0.5, y: 0.4, w: 0.5, h: 0.25 } });
    ok(stR.ckBtnRegion && stR.ckBtnRegion.x === 0.5 && stR.ckBtnText === '立即签到',
      'saveTaughtCkPage 保存圈选区域且不覆盖手填词：' + JSON.stringify(stR));
  } catch (e) { ok(false, '⑭b 异常：' + e.message); }

  /* ⑬b 传递链：buildCkHint 带来源、检测学到不覆盖手填、显式点选可覆盖 */
  section('⑬b hint 来源与手填保护');
  try {
    const ctxH = loadFns(M03, ['normalizeCkPos', 'normalizeCkAnchor', 'normalizeCkSteps', 'normalizeCkRegion', 'resolveCkDelayMs', 'buildCkHint'], {});
    const hint = ctxH.buildCkHint({ ckBtnText: '立即签到', ckBtnTextSrc: 'manual', ckBtnAnchor: { kw: '每日签到' }, ckNeedVisible: true }, {});
    ok(hint && hint.text === '立即签到' && hint.anchor && hint.anchor.kw === '每日签到'
      && hint.textSrc === 'ckBtnText' && hint.kwSrc === 'ckBtnAnchor.kw',
      'buildCkHint 传 text+anchor 且标来源：' + JSON.stringify(hint));
    const ctxS = loadFns(M03, ['normalizeCkPos', 'normalizeCkAnchor', 'normalizeCkSteps', 'normalizeCkRegion', 'saveTaughtCkPage'], {
      siteOrigin: () => 'https://x.example.com', originOf: (u) => { try { return new URL(u).origin; } catch (e) { return ''; } },
      saveStations: () => {}, URL,
    });
    const st1 = { ckBtnText: '立即签到', ckBtnTextSrc: 'manual', ckBtnAnchor: { kw: '立即签到' }, ckAnchorKwSrc: 'manual' };
    ctxS.saveTaughtCkPage(st1, { ckBtnText: '每日签到', ckAnchor: { kw: '每日签到', ctx: '每日签到领取额度' } });
    ok(st1.ckBtnText === '立即签到' && st1.ckBtnAnchor && st1.ckBtnAnchor.kw === '立即签到',
      '检测学到每日签到不覆盖手填立即签到（text=' + st1.ckBtnText + ' kw=' + (st1.ckBtnAnchor && st1.ckBtnAnchor.kw) + '）');
    const st2 = { ckBtnText: '立即签到', ckBtnTextSrc: 'manual', ckBtnAnchor: { kw: '立即签到' }, ckAnchorKwSrc: 'manual' };
    ctxS.saveTaughtCkPage(st2, { ckPicked: true, ckBtnText: '每日签到', ckAnchor: { kw: '每日签到' } });
    ok(st2.ckBtnText === '每日签到' && st2.ckBtnAnchor.kw === '每日签到',
      '显式点选(ckPicked)可覆盖手填');
    const st3 = {};
    ctxS.saveTaughtCkPage(st3, { ckBtnText: '每日签到', ckAnchor: { kw: '每日签到' } });
    ok(st3.ckBtnText === '每日签到', '无手填时学到值正常保存');
    const hint2 = ctxH.buildCkHint({ ckBtnSelector: '.ck', ckBtnTextSrc: 'pick', ckBtnAnchor: { kw: '每日签到' }, ckAnchorKwSrc: 'learned' }, {});
    ok(hint2 && hint2.selFrom === 'pick' && hint2.kwFrom === 'learned',
      'buildCkHint sel/kw 标 pick/learned 来源：' + JSON.stringify(hint2));
    // kw 存量无出处保护 + ctx/pos 不被学到值带偏
    const st4 = { ckBtnAnchor: { kw: '立即签到', ctx: '旧上下文', pos: { rx: 0.5, ry: 0.5 } } };
    ctxS.saveTaughtCkPage(st4, { ckBtnText: '每日签到', ckAnchor: { kw: '每日签到', ctx: '新上下文', pos: { rx: 0.1, ry: 0.1 } } });
    ok(st4.ckBtnAnchor && st4.ckBtnAnchor.kw === '立即签到' && st4.ckBtnAnchor.ctx === '旧上下文'
      && st4.ckBtnAnchor.pos && st4.ckBtnAnchor.pos.rx === 0.5,
      'kw 存量无出处保护且 ctx/pos 不带偏：' + JSON.stringify(st4.ckBtnAnchor));
    // steps 保护：存量 steps 不被学到 steps 覆盖/删除（无 text/sel 时也保护）
    const st5 = { ckSteps: [{ sel: '', text: '福利中心' }] };
    ctxS.saveTaughtCkPage(st5, { ckBtnText: '每日签到', ckSteps: [{ sel: '', text: '活动中心' }] });
    ok(st5.ckSteps && st5.ckSteps[0].text === '福利中心', '存量 steps 不被学到 steps 覆盖');
    const st6 = { ckSteps: [{ sel: '', text: '福利中心' }] };
    ctxS.saveTaughtCkPage(st6, { ckBtnText: '每日签到' });
    ok(st6.ckSteps && st6.ckSteps[0].text === '福利中心', '学到无 steps 不删存量 steps');
    // learned 值不锁死：src=learned 时新学到值可更新 text/kw
    const st7 = { ckBtnText: '每日签到', ckBtnTextSrc: 'learned', ckBtnAnchor: { kw: '每日签到' }, ckAnchorKwSrc: 'learned' };
    ctxS.saveTaughtCkPage(st7, { ckBtnText: '立即签到', ckAnchor: { kw: '立即签到' } });
    ok(st7.ckBtnText === '立即签到' && st7.ckBtnAnchor.kw === '立即签到',
      'learned 值不锁死、新学到可更新（text=' + st7.ckBtnText + ' kw=' + st7.ckBtnAnchor.kw + '）');
    // ckUrl 页变更不删手填/存量无出处，只清 learned
    const st8 = { ckPage: '/old', ckBtnText: '立即签到', ckBtnTextSrc: 'manual', ckBtnAnchor: { kw: '立即签到' }, ckAnchorKwSrc: 'manual', ckSteps: [{ sel: '', text: '福利中心' }] };
    ctxS.saveTaughtCkPage(st8, { ckUrl: 'https://x.example.com/new' });
    ok(st8.ckPage === '/new' && st8.ckBtnText === '立即签到' && st8.ckBtnAnchor.kw === '立即签到'
      && st8.ckSteps && st8.ckSteps[0].text === '福利中心',
      'ckUrl 页变更不删手填 text/kw/steps：' + JSON.stringify(st8));
    const st9 = { ckPage: '/old', ckBtnText: '每日签到', ckBtnTextSrc: 'learned', ckBtnAnchor: { kw: '每日签到' }, ckAnchorKwSrc: 'learned' };
    ctxS.saveTaughtCkPage(st9, { ckUrl: 'https://x.example.com/new' });
    ok(st9.ckPage === '/new' && !st9.ckBtnText && !st9.ckBtnAnchor,
      'ckUrl 页变更清 learned 旧值：' + JSON.stringify(st9));
  } catch (e) { ok(false, '⑬b 异常：' + e.message); }

  /* 辅助：buildCkHint 带 needVisible/resume + 通用等待无逐站硬编码 */
  section('辅助 buildCkHint / 硬编码清零 / 日志点位');
  try {
    const ctx = loadFns(M03, ['resolveCkDelayMs', 'buildCkHint'], {
      normalizeCkSteps: (s) => (Array.isArray(s) ? s : []),
      normalizeCkAnchor: (a) => a || null,
      normalizeCkRegion: (r) => r || null,
      hostOf: (u) => { try { return new URL(u).hostname; } catch (e) { return ''; } },
      URL,
    });
    const h = ctx.buildCkHint({ ckNeedVisible: true, siteUrl: 'https://x.example.com' }, { resume: true });
    ok(h && h.needVisible === 1 && h.resume === 1, 'buildCkHint 带 needVisible/resume');
    const legacyHost = 'https://' + 'token' + 'router.cv';
    ok(ctx.resolveCkDelayMs({ siteUrl: legacyHost, ckDelaySec: 0 }) === 0,
      '逐站硬编码 5 秒已删（通用信号等待）');
    ok(ctx.resolveCkDelayMs({ siteUrl: 'https://x.example.com', ckDelaySec: 3 }) === 3000,
      '用户配置等待秒数仍生效');
  } catch (e) { ok(false, '辅助 hint 异常：' + e.message); }
  const needle = 'token' + 'router';
  for (const rel of [M03, LOGIN, MAIN,
    'native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java', 'web/src/body.html']) {
    ok(!read(rel).includes(needle), rel + ' 无逐站硬编码');
  }
  const src04 = read(M04);
  for (const tag of ['relay-entry', 'doCheckin-result', 'autock-result', 'fallback-open']) {
    ok(src04.includes(tag), '最小日志点位含 ' + tag);
  }
  ok(!src04.includes('转打开页面确认'), '回落文案不再含糊「转打开页面确认」');
  ok(!src04.includes('接口/页面均生效'), 'dry 文案不再夸大「接口/页面均生效」');

  const src01 = read('web/src/modules/01-core-bridge-state.js');
  ok(/function ckClearSubmitGuard[\s\S]{0,900}ckClearNativeGuard/.test(src01),
    'I3 ckClearSubmitGuard 同步清原生 ck_guard pref（桥调用）');
  ok(read(MAIN).includes('ckClearNativeGuard') && read(MAIN).includes('ck_guard|'),
    'I3 原生桥 ckClearNativeGuard 删 ck_guard|acct|day');
  ok(read('native-patch/src/com/adcc/relaypreview/BridgeRegistry.java')
    .includes('put("MainActivity.ckClearNativeGuard", SENSITIVE)'),
    'I3 桥方法已登记 registry SENSITIVE');

  /* ⑮ chat 形状：自定义『领取』变体/已领取/aria/iframe 递归，检测与执行同链 */
  section('⑮ chat 自定义领取变体与已签识别');
  for (const [label, rel, name] of [['AUTOCK', LOGIN, 'AUTOCK_JS'], ['ACT', MAIN, 'ACT_JS']]) {
    const mk = () => nativeCtx(extractJavaJs(rel, name));
    const setup = (ctx, els, H) => { els.forEach((e) => { if (!e.ownerDocument) e.ownerDocument = { defaultView: ctx.window }; }); ctx.__all = els; ctx.H = H; ctx.startAt = Date.now() - 10000; };
    try {
      let ctx = mk(); let btn = new El('button', '领取额度', {});
      setup(ctx, [btn], { text: '领取' });
      let r = ctx.sc();
      ok(r.c && r.c.e === btn && r.c.by === 'custom-variant', label + ' 领取→领取额度变体命中（got=' + JSON.stringify(r.c && { t: r.c.t, by: r.c.by }) + ' needRegion=' + r.needRegion + '）');
      ctx = mk(); btn = new El('button', '立即领取', {});
      setup(ctx, [btn], { text: '领取' });
      r = ctx.sc();
      ok(r.c && r.c.e === btn, label + ' 领取→立即领取变体命中');
      ctx = mk(); btn = new El('button', '已领取', { disabled: true });
      setup(ctx, [btn], { text: '领取' });
      r = ctx.sc();
      ok(!r.c && r.a && r.a.alTxt, label + ' 已领取→already(alTxt) 不报 needRegion（got=' + JSON.stringify({ c: !!r.c, a: r.a && r.a.t, needRegion: r.needRegion }) + '）');
      ctx = mk(); btn = new El('button', '今日已领取', { disabled: true });
      setup(ctx, [btn], { text: '领取' });
      r = ctx.sc();
      ok(!r.c && r.a && r.a.alTxt, label + ' 今日已领取→already');
      ctx = mk();
      let tab = new El('button', '领取额度', { attrs: { role: 'tab', 'aria-selected': 'true' }, className: 'tab-item' });
      btn = new El('button', '领取奖励', {});
      setup(ctx, [tab, btn], { text: '领取' });
      r = ctx.sc();
      ok(r.c && r.c.e === btn, label + ' 变体不点 tab、点真按钮');
      ctx = mk(); btn = new El('button', '立即签到', {});
      setup(ctx, [btn], { text: '每日签到' });
      r = ctx.sc();
      ok(!r.c && r.needRegion === 1, label + ' 不变式：每日签到不误点立即签到');
      ctx = mk(); btn = new El('button', '🎁', { attrs: { 'aria-label': '领取额度' } });
      setup(ctx, [btn], { text: '领取' });
      r = ctx.sc();
      ok(r.c && r.c.e === btn, label + ' aria-label 变体命中（图标按钮）');
      ctx = mk();
      let banner = new El('div', '今日已领取，明日再来', {});
      btn = new El('button', '领取额度', {});
      setup(ctx, [banner, btn], { text: '领取' });
      r = ctx.sc();
      ok(r.c && r.c.e === btn, label + ' 横幅已领取文案不压真按钮');
      // Q④ 说明性文字不误判 already：明细/记录类 + 非交互容器
      ctx = mk(); let note = new El('div', '已领取额度明细', {});
      setup(ctx, [note], { text: '领取' });
      r = ctx.sc();
      ok(!r.a && r.needRegion === 1, label + ' 说明文字『已领取额度明细』不误判 already（got a=' + JSON.stringify(r.a && r.a.t) + '）');
      ctx = mk(); btn = new El('button', '已领取额度明细', {});
      setup(ctx, [btn], { text: '领取' });
      r = ctx.sc();
      ok(!(r.a && r.a.alTxt), label + ' 按钮『已领取额度明细』(查看明细)不误判 already');
      ctx = mk(); note = new El('div', '今日已领取', {});
      setup(ctx, [note], { text: '领取' });
      r = ctx.sc();
      ok(!r.a && r.needRegion === 1, label + ' 非交互 div『今日已领取』说明不误判 already');
      ctx = mk(); note = new El('span', '已领取记录', {});
      btn = new El('button', '领取额度', {});
      setup(ctx, [note, btn], { text: '领取' });
      r = ctx.sc();
      ok(r.c && r.c.e === btn, label + ' 已领取记录说明不压真按钮');
      ctx = mk(); note = new El('div', '已领取额度明细', { cursor: 'pointer' });
      setup(ctx, [note], { text: '领取' });
      r = ctx.sc();
      ok(!(r.a && r.a.alTxt), label + ' 可点说明卡『已领取额度明细』不误判 already');
      ctx = mk(); note = new El('div', '今日已领取', { cursor: 'pointer' });
      setup(ctx, [note], { text: '领取' });
      r = ctx.sc();
      ok(!(r.a && r.a.alTxt), label + ' 可点 div『今日已领取』非按钮容器不误判 already');
      ctx = mk(); btn = new El('div', '今日已领取', { className: 'btn disabled' });
      setup(ctx, [btn], { text: '领取' });
      r = ctx.sc();
      ok(r.a && r.a.alTxt, label + ' div.btn.disabled『今日已领取』仍认 already');
      // 同源 iframe 内变体（qaAll 已递归收集，ownerDocument 异于 D 标 inIf）
      ctx = mk(); btn = new El('button', '领取额度', {});
      btn.ownerDocument = { defaultView: ctx.window };
      setup(ctx, [btn], { text: '领取' });
      r = ctx.sc();
      ok(r.c && r.c.e === btn && r.c.inIf, label + ' iframe 内变体命中且标 inIf');
    } catch (e) { ok(false, '⑮ ' + label + ' 异常：' + e.message); }
  }

  console.log('\nTOTAL pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
}
main();
