import fs from 'node:fs';
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m1 = read('../src/modules/01-core-bridge-state.js');
const m2 = read('../src/modules/02-views-render.js');
const m4 = read('../src/modules/04-checkin-engine.js');
const m11 = read('../src/modules/11-chat-connectors-files.js');
const m17 = read('../src/modules/17-local-gateway.js');
const m18 = read('../src/modules/18-demo-motion.js');
const m19 = read('../src/modules/19-community.js');
const body = read('../src/body.html');
const css06 = read('../src/styles/06-demo-motion.css');
const css08 = read('../src/styles/08-consistency.css');
let n = 0, f = 0;
const ok = (c, name) => { n++; if (!c) { f++; console.log('FAIL', name); } };
const sliceFn = (src, start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));

/* ===== A: _toolsDirty 完整性 + 切页合并补同步 ===== */
const syncTools = sliceFn(m1, 'function syncToolsBodyInPlace', 'function isAppLockedNow');
ok(/function syncToolsBodyInPlace\(animBars, force\)/.test(syncTools), 'A1 syncTools force param');
ok(/activeTab !== 'tools' && !force/.test(syncTools) && /_toolsDirty = true/.test(syncTools), 'A2 syncTools self-gate marks dirty (all callers covered)');
ok(/isMotionBusy\(\) && !force/.test(syncTools), 'A3 motion gate bypassed only by force');
const switchTab = sliceFn(m1, 'function switchTab(tab)', 'function stampEl(');
const content = sliceFn(m1,'function resumeTabContent(tab)', 'var switchTiming');
ok(/syncToolsBodyInPlace\(false, true\)/.test(content), 'A4 visible dirty tools synced');
ok(/syncOverviewInPlace\(true, \{ force: true \}\)/.test(content), 'A5 visible dirty overview synced');
ok(switchTab.includes('afterTabFrame(tab,') && !/syncToolsBodyInPlace|syncOverviewInPlace|ensureChatStudioReady|refreshVaultSecurityState/.test(switchTab) && m1.includes('id !== tabWorkId || visible !== tab'), 'A6 no blocking tab work or stale callback');
const syncOv = sliceFn(m2, 'function syncOverviewInPlace', 'var _uiSyncRaf');
ok(/activeTab !== 'stations'/.test(syncOv) && /_ovDirty = true/.test(syncOv), 'A7 overview self-gate marks dirty off-tab');
ok((syncOv.match(/syncToolsBodyInPlace\(\)/g) || []).length >= 3, 'A8 overview all exit paths mark tools (manage/morph/tail)');
const renderAll = sliceFn(m2, 'function renderAll(keepId, forceHome)', 'function syncOverviewMetaInPlace');
ok(/_ovDirty = true/.test(renderAll) && /activeTab === 'stations'/.test(renderAll), 'A9 renderAll skips invisible overview, marks dirty');
const leftCard = sliceFn(m2, 'function syncToolsLeftCardInPlace', 'function cycleToolsLeftCard');
ok(/activeTab !== 'tools' && !force/.test(leftCard), 'A10 left-card self-gate');
const ckStat = sliceFn(m4, 'function syncCkStatInline(force)', 'function stopCheckinStatusBatch');
ok(/activeTab !== 'tools' && !force/.test(ckStat), 'A11 ck-stat self-gate');
ok(/valW\.innerHTML !==/.test(ckStat) && /subR\.innerHTML !==/.test(ckStat), 'A12 ck-stat no unconditional innerHTML rewrite');
const gwUi = sliceFn(m17, 'function syncGwUiAll()', 'var _gwDeferredUntilUnlock');
ok(/activeTab !== 'tools'/.test(gwUi) && /_toolsDirty = true/.test(gwUi), 'A13 gateway card self-gate marks dirty');
const flush = sliceFn(m1, 'function flushDeferredUiSyncs()', 'function markTabSliding');
ok(/syncToolsBodyInPlace\(false, true\)/.test(flush) && /force: true/.test(flush), 'A14 deferred flush force-syncs active tab');

/* ===== 全局: 非当前页不渲染 ===== */
const renderChat = sliceFn(m11, 'function renderChatMessages(scrollBottom, opts)', 'var _chatLoadingEarlier');
ok(/activeTab !== 'chat'/.test(renderChat) && /_chatRenderDirty = true/.test(renderChat), 'G1 chat render gated off-tab (streaming)');
const schedChat = sliceFn(m11, 'function scheduleChatRender', 'function fillChatPrompt');
ok(/activeTab !== 'chat'/.test(schedChat), 'G2 scheduleChatRender gated off-tab');
const renderCm = sliceFn(m19, 'function renderCommunity()', 'function communityChipsHtml');
ok(/_cmDirty = true/.test(renderCm) && /_cmVisible/.test(renderCm), 'G3 community render gated when closed');
ok(/communityState\._cmVisible = true/.test(m19) && /communityState\._cmVisible = false/.test(m19), 'G4 community visibility flag set on open/close');
ok(/used = new Set\(\)/.test(m11.slice(m11.indexOf('function morphChatChildren'), m11.indexOf('function renderChatMessages'))), 'G5 chat morph Set not indexOf');
ok(/sigBuckets/.test(m1), 'G6 morph sig fallback bucketed (no O(n^2) scan)');
ok(/_chatScrollRaf/.test(m11), 'G7 chat scroll handler rAF-coalesced');
const m5 = read('../src/modules/05-connectivity-probe.js');
const m7 = read('../src/modules/07-station-modals-accounts.js');
ok(/function renderModelItems\(force\)/.test(m7) && /function renderCkList\(force\)/.test(m4) && /function renderCkHub\(force\)/.test(m4) && /function renderConnList\(force\)/.test(m5), 'G8 modal list renders gated when closed');

/* ===== P1: 防抖 flush/取消 + 新增防抖 ===== */
ok(/function flushOvSearchDebounce/.test(m1) && /function cancelOvSearchDebounce/.test(m1), 'P1 ov search flush/cancel');
ok(/flushOvSearchDebounce\(\)/.test(sliceFn(m1, 'function onOvSearchFocus', 'function cancelOvSearch')), 'P2 ov search blur flush');
ok(/cancelOvSearchDebounce\(\)/.test(switchTab), 'P3 switchTab cancels pending ov debounce -> dirty');
ok(/function flushChatModelSearchDebounce/.test(read('../src/modules/10-chat-core-sandbox.js')), 'P4 chat model search flush exists');
ok(body.includes('onConnRepoFilterInput()') && body.includes('onChatSessSearchInput()') && body.includes('onChatFilesSearchInput()'), 'P5 repo/sess/files search debounced wrappers');
ok(/function onConnRepoFilterInput/.test(m11) && /function onChatSessSearchInput/.test(m11) && /function onChatFilesSearchInput/.test(m11), 'P6 debounce wrapper fns exist');

/* ===== C: 气泡暂停源 Set + 相位快照 (static) ===== */
ok(/pauseSources = new Set\(\)/.test(m18), 'C1 bubble pause sources Set');
ok(/phaseSnap/.test(m18) && /bubblePauseAdd/.test(m18) && /bubblePauseRemove/.test(m18), 'C2 bubble phase snapshot add/remove');
ok(!/scrollPaused/.test(m18), 'C3 no single-boolean scrollPaused');
ok(/wakeDeadline/.test(m18), 'C4 wake timer earliest-deadline');
ok(css06.includes('body.msf-folding #toolsBody .jz-mesh-blob'), 'C5 tools mesh pauses on msf-folding too');

/* ===== P1: 动画数值 16 项全抽查 (零改动) ===== */
const anim = [
  ['mesh32', css08.includes('animation: jzMeshDrift1 32s')],
  ['mesh38', css08.includes('animation: jzMeshDrift2 38s')],
  ['tile.56/.96', /tool-grid-2x2 \.tool-tile \{ transition: transform 560ms/.test(css08) && /\.tool-tile:active \{ transform: scale\(\.96\)/.test(css08)],
  ['entrance.96 delay60+80n', css08.includes('animation: jzRise 960ms') && css08.includes('animation-delay: calc(60ms + var(--i, 0) * 80ms)')],
  ['KPI.96', /ckstat-bar > i \{ transition: transform 960ms/.test(css08)],
  ['hero.6/.975', /tool-hero-checkin \{ transition: transform 600ms/.test(css08) && /tool-hero-checkin:active \{ transform: scale\(\.975\)/.test(css08)],
  ['CTA.52/.93', /tool-hero-cta \{ transition: transform 520ms/.test(css08) && /tool-hero-cta:active \{ transform: scale\(\.93\)/.test(css08)],
  ['gateway.56/.975', /gw-tools-card \{ transition: transform 560ms/.test(css08) && /gw-tools-card:active \{ transform: scale\(\.975\)/.test(css08)],
  ['switch.48/.68', /ar-sw input \{ transition: background-color 480ms/.test(css08) && /ar-sw input::after \{ transition: transform 680ms/.test(css08)],
  ['chev.68', /\.jz-chev \{[^}]*transition: transform 680ms/.test(css08)],
  ['expand.64', /jz-group-item\.open \.jz-group-body \{ animation: jzRise 640ms/.test(css08)],
  ['modal.52/.76', /pop-root \{[^}]*transition: opacity 520ms/.test(css08) && /pop-card \{[^}]*transition: transform 760ms/.test(css08)],
  ['rowpop.72', css08.includes('animation: jzRowPop05x 720ms')],
  ['progress.72', /ov-lh-bar > i,[\s\S]{0,200}transition: transform 720ms/.test(css08)],
  ['capsule.52/.92', /jz-mini-pill \{[^}]*transition: transform 520ms/.test(css08) && /jz-mini-pill:active \{ transform: scale\(\.92\)/.test(css08)],
  ['tabbar.56/.93', /#liquidTabbar \.tab-item \{[^}]*transition: transform 560ms/.test(css08) && /#liquidTabbar \.tab-item:active \{ transform: scale\(\.93\)/.test(css08)],
];
anim.forEach(([name, c]) => ok(c, 'ANIM ' + name));

/* ===== B: morph 等价性 + FLIP (functional fake DOM) ===== */
class FakeText { constructor(v) { this.nodeType = 3; this.nodeName = '#text'; this.nodeValue = v; this.parentNode = null; } get textContent() { return this.nodeValue; } }
class FakeEl {
  constructor(tag) {
    this.nodeType = 1; this.nodeName = tag.toUpperCase(); this.tagName = this.nodeName;
    this.childNodes = []; this.attributes = []; this.parentNode = null; this._cls = new Set();
    this.style = {}; this.checked = false; this.value = ''; this._rectReads = 0;
    const self = this;
    this.classList = {
      contains: c => self._cls.has(c),
      add: (...cs) => cs.forEach(c => self._cls.add(c)),
      remove: (...cs) => cs.forEach(c => self._cls.delete(c)),
      toggle: (c, on) => { if (on) self._cls.add(c); else self._cls.delete(c); },
    };
  }
  get className() { return [...this._cls].join(' '); }
  set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); this._syncAttr('class', this.className); }
  _syncAttr(k, v) { const a = this.attributes.find(a => a.name === k); if (a) a.value = v; else if (v) this.attributes.push({ name: k, value: v }); }
  get id() { return this.getAttribute('id') || ''; }
  get firstChild() { return this.childNodes[0] || null; }
  get firstElementChild() { return this.childNodes.find(c => c.nodeType === 1) || null; }
  get nextSibling() { if (!this.parentNode) return null; const s = this.parentNode.childNodes; return s[s.indexOf(this) + 1] || null; }
  get childElementCount() { return this.childNodes.filter(c => c.nodeType === 1).length; }
  get isConnected() { let p = this; while (p.parentNode) p = p.parentNode; return !!p._isRoot; }
  get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
  set textContent(v) { this.childNodes = [new FakeText(v)]; this.childNodes[0].parentNode = this; }
  getAttribute(k) { const a = this.attributes.find(a => a.name === k); return a ? a.value : null; }
  hasAttribute(k) { return this.attributes.some(a => a.name === k); }
  setAttribute(k, v) { v = String(v); const a = this.attributes.find(a => a.name === k); if (a) a.value = v; else this.attributes.push({ name: k, value: v }); if (k === 'class') this._cls = new Set(v.split(/\s+/).filter(Boolean)); if (k === 'value') this.value = v; }
  removeAttribute(k) { this.attributes = this.attributes.filter(a => a.name !== k); if (k === 'class') this._cls.clear(); }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
  insertBefore(c, ref) { if (c.parentNode) c.parentNode.removeChild(c); const i = ref ? this.childNodes.indexOf(ref) : -1; c.parentNode = this; if (i < 0) this.childNodes.push(c); else this.childNodes.splice(i, 0, c); return c; }
  removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) this.childNodes.splice(i, 1); c.parentNode = null; return c; }
  replaceChild(nw, old) { const i = this.childNodes.indexOf(old); if (nw.parentNode) nw.parentNode.removeChild(nw); this.childNodes[i] = nw; nw.parentNode = this; old.parentNode = null; return old; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  get offsetHeight() { return 10 + this.textContent.length; }
  get offsetTop() { if (!this.parentNode) return 0; let t = 0; for (const s of this.parentNode.childNodes) { if (s === this) break; if (s.nodeType === 1) t += s.offsetHeight; } return t; }
  getBoundingClientRect() { this._rectReads++; return { top: this.offsetTop, height: this.offsetHeight }; }
  matches(sel) {
    return sel.split(',').some(part => {
      part = part.trim();
      const m = part.match(/^(?:([a-z]+))?((?:\.[a-zA-Z0-9_-]+)*)((?:\[[a-zA-Z0-9_-]+\])*)$/);
      if (!m) return false;
      if (m[1] && this.nodeName !== m[1].toUpperCase()) return false;
      const classes = (m[2] || '').split('.').filter(Boolean);
      if (!classes.every(c => this._cls.has(c))) return false;
      const attrs = [...(m[3] || '').matchAll(/\[([a-zA-Z0-9_-]+)\]/g)].map(x => x[1]);
      return attrs.every(a => this.hasAttribute(a));
    });
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = el => { for (const c of el.childNodes) { if (c.nodeType === 1) { if (sel === '*' || c.matches(sel)) out.push(c); walk(c); } } };
    walk(this); return out;
  }
  getElementsByTagName(t) { return this.querySelectorAll('*'); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  get outerHTML() {
    const attrs = this.attributes.map(a => ` ${a.name}="${a.value}"`).join('');
    const inner = this.childNodes.map(c => c.nodeType === 3 ? c.nodeValue : c.outerHTML).join('');
    return `<${this.nodeName.toLowerCase()}${attrs}>${inner}</${this.nodeName.toLowerCase()}>`;
  }
  set innerHTML(html) { this.childNodes = []; parseHtml(html).forEach(c => this.appendChild(c)); }
  get innerHTML() { return this.childNodes.map(c => c.nodeType === 3 ? c.nodeValue : c.outerHTML).join(''); }
}
function parseHtml(html) {
  const roots = [], stack = [];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)\s*>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[4] != null) { const t = new FakeText(m[4]); (stack.length ? stack[stack.length - 1].childNodes : roots).push(t); t.parentNode = stack[stack.length - 1] || null; continue; }
    if (m[1] === '/') { stack.pop(); continue; }
    const el = new FakeEl(m[2]);
    const attrRe = /([a-zA-Z-]+)(?:="([^"]*)")?/g; let a;
    while ((a = attrRe.exec(m[3] || ''))) el.setAttribute(a[1], a[2] == null ? '' : a[2]);
    if (el.nodeName === 'INPUT') el.type = el.getAttribute('type') || 'text';
    const parent = stack[stack.length - 1];
    if (parent) parent.appendChild(el); else roots.push(el);
    if (!/^(INPUT|BR|IMG)$/.test(el.nodeName)) stack.push(el);
  }
  return roots;
}
const fakeDocument = {
  activeElement: null,
  createElement: tag => new FakeEl(tag),
};
const morphSrc = sliceFn(m1, 'var MORPH_TRANSIENT_CLS =', 'function isAnyModalOpen()');
const flipCalls = [];
const MirrorMotion = { flipY: (el, dy) => flipCalls.push({ id: el.getAttribute('data-stid'), dy }), staggerIn: () => {} };
const morphApi = new Function('document', 'MirrorMotion', 'reduceMotion', 'fxMode',
  morphSrc + '\nreturn { morphNodeInPlace, morphHtmlInPlace, setMax: v => { MORPH_OUTER_HTML_MAX = v; }, getMax: () => MORPH_OUTER_HTML_MAX };'
)(fakeDocument, MirrorMotion, { matches: false }, 'jelly');

function buildTree(descendants, text) {
  const root = new FakeEl('div'); root._isRoot = true;
  const wrap = new FakeEl('section'); root.appendChild(wrap);
  let left = descendants - 1; // wrap counts 1
  while (left > 0) {
    const d = new FakeEl('div'); d.className = 'row'; wrap.appendChild(d); left--;
    const take = Math.min(5, left);
    for (let i = 0; i < take; i++) { const s = new FakeEl('span'); s.appendChild(new FakeText(text)); d.appendChild(s); left--; }
  }
  return { root, wrap };
}
for (const desc of [23, 24, 25]) {
  for (const max of [24, 0]) {
    morphApi.setMax(max);
    const a = buildTree(desc, 'x'), b = buildTree(desc, 'x');
    const opts = { _usedSet: new Set(), _usedPool: [] };
    const out = morphApi.morphNodeInPlace(a.wrap, b.wrap, opts);
    ok(out === a.wrap && a.wrap.outerHTML === b.wrap.outerHTML, `B-boundary desc=${desc} max=${max} unchanged identity+html`);
  }
  // changed text must land on both paths
  for (const max of [24, 0]) {
    morphApi.setMax(max);
    const a = buildTree(desc, 'x'), b = buildTree(desc, 'y');
    morphApi.morphNodeInPlace(a.wrap, b.wrap, { _usedSet: new Set(), _usedPool: [] });
    ok(a.wrap.outerHTML === b.wrap.outerHTML, `B-boundary desc=${desc} max=${max} changed text applied`);
  }
}
morphApi.setMax(24);
{ // checkbox property divergence: outerHTML equal, property differs -> must sync like recursive path
  const oldN = parseHtml('<label><input type="checkbox"></label>')[0];
  const newN = parseHtml('<label><input type="checkbox"></label>')[0];
  oldN.childNodes[0].checked = true;
  morphApi.morphNodeInPlace(oldN, newN, { _usedSet: new Set(), _usedPool: [] });
  ok(oldN.childNodes[0].checked === false, 'B-checkbox property synced despite outerHTML equal');
}
{ // input value property divergence
  const oldN = parseHtml('<div><input type="text" value="a"></div>')[0];
  const newN = parseHtml('<div><input type="text" value="a"></div>')[0];
  oldN.childNodes[0].value = 'typed-by-user';
  morphApi.morphNodeInPlace(oldN, newN, { _usedSet: new Set(), _usedPool: [] });
  ok(oldN.childNodes[0].value === 'a', 'B-input value property synced despite outerHTML equal');
}
function flipCase(html1, html2) {
  flipCalls.length = 0;
  const box = new FakeEl('div'); box._isRoot = true;
  box.innerHTML = html1;
  morphApi.morphHtmlInPlace(box, html2, { flipSelector: '.mini[data-stid]', listSelector: '.mini' });
  ok(box.innerHTML === html2, 'B DOM order and content match after update');
  ok(box.childNodes.every(n=>!n._rectReads), 'B no per-row animation measurements');
  return [...flipCalls];
}
const rows = (a, b, c) => `<div class="mini" data-stid="a">${a}</div><div class="mini" data-stid="b">${b}</div><div class="mini" data-stid="c">${c}</div>`;
ok(flipCase(rows('aa', 'bb', 'cc'), rows('aa', 'bb', 'cc')).length === 0, 'B-FLIP same order+heights: skip (no flip)');
{ const calls = flipCase(rows('aa', 'bb', 'cc'), rows('aaaaaa', 'bb', 'cc'));
  ok(calls.length === 0, 'B row height updates in place'); }
{ const calls = flipCase(rows('aa', 'bb', 'cc'), rows('cc', 'aa', 'bb').replace('data-stid="a">cc', 'data-stid="c">cc').replace('data-stid="b">aa', 'data-stid="a">aa').replace('data-stid="c">bb', 'data-stid="b">bb'));
  ok(calls.length === 0, 'B reorder without moving layers'); }

/* ===== C functional: bubble pause/resume phase, 5 cycles, multi-source ===== */
{
  const src = sliceFn(m18, 'function initBubbles(cvs)', 'function animateProgressBars');
  const listeners = {};
  let rafQ = [], timers = [], nowMs = 0, arcs = [];
  const ctx = { clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc(x, y) { arcs.push([x, y]); }, fill() {} };
  const cvs = { style: {}, width: 0, height: 0, getContext: () => ctx };
  const bodyCls = new Set();
  const fakeWindow = { innerWidth: 390, innerHeight: 844, addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); } };
  const fakeDoc = {
    hidden: false, body: { classList: { contains: c => bodyCls.has(c) } },
    documentElement: { classList: { contains: () => false } },
    addEventListener: (t, fn) => { (listeners['doc:' + t] = listeners['doc:' + t] || []).push(fn); },
  };
  const fakeSetTimeout = (fn, ms) => { const t = { fn, at: nowMs + (ms || 0), id: timers.length + 1 }; timers.push(t); return t.id; };
  const fakeClearTimeout = id => { timers = timers.filter(t => t.id !== id); };
  const runTimers = () => { const due = timers.filter(t => t.at <= nowMs); timers = timers.filter(t => t.at > nowMs); due.forEach(t => t.fn()); };
  const runFrame = ts => { const q = rafQ; rafQ = []; q.forEach(fn => fn(ts)); };
  new Function('window', 'document', 'requestAnimationFrame', 'setTimeout', 'clearTimeout', 'canRunMotion', 'getBubblePalette', 'Date',
    src + '\ninitBubbles(arguments[8]);'
  )(fakeWindow, fakeDoc, fn => { rafQ.push(fn); return rafQ.length; }, fakeSetTimeout, fakeClearTimeout,
    () => true, () => ['#000', '#111', '#222', '#333', '#444'], { now: () => nowMs }, cvs);
  let ts = 0;
  const stepFrames = count => { for (let i = 0; i < count; i++) { ts += 34; nowMs += 34; runTimers(); arcs = []; runFrame(ts); } return arcs.map(a => [...a]); };
  stepFrames(3);
  let prev = stepFrames(1);
  let maxJump = 0;
  for (let cycle = 0; cycle < 5; cycle++) {
    (listeners.scroll || []).forEach(fn => fn());       // source 1: scroll
    bodyCls.add('jz-modal-open');                        // source 2: modal gate
    nowMs += 5000; runTimers();                          // scroll timer expires, modal still holds
    ts += 5000; arcs = []; runFrame(ts);                 // gated frame: must not move
    ok(arcs.length === 0, `C-cycle${cycle} multi-source: still paused after scroll expiry`);
    bodyCls.delete('jz-modal-open');
    nowMs += 1000; runTimers();                          // wake fires
    const after = stepFrames(1);
    ok(after.length === prev.length && after.length > 0, `C-cycle${cycle} resumed drawing`);
    for (let i = 0; i < Math.min(prev.length, after.length); i++) {
      const jump = Math.hypot(after[i][0] - prev[i][0], after[i][1] - prev[i][1]);
      maxJump = Math.max(maxJump, jump);
    }
    prev = stepFrames(2);
  }
  ok(maxJump < 3, `C-phase no drift over 5 pause/resume cycles (maxJump=${maxJump.toFixed(2)}px, one fixed step)`);
}

console.log(`perf-qfix ${n - f}/${n}`);
if (f) process.exit(1);
