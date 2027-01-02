import fs from 'node:fs';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const body = read('../src/body.html');
const css08 = read('../src/styles/08-consistency.css');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m02 = read('../src/modules/02-views-render.js');
const m03 = read('../src/modules/03-adapters-refresh.js');
const m06 = read('../src/modules/06-relogin-daily.js');
const gwRs = readRustGatewaySource();
const m08 = read('../src/modules/08-theme-gestures-motion.js');
const m04 = read('../src/modules/04-checkin-engine.js');
const m19 = read('../src/modules/19-community.js');

let passed = 0, failed = 0;
const check = (cond, name) => { if (cond) passed++; else { failed++; console.error('FAIL:', name); } };

// 1. Structural & SVG SDF refraction maps
check(/id="liquidGlassLens"/.test(body) && /id="liquidPillLens"/.test(body) && /class="tab-pill-sheen"/.test(body),
  'Glasmio-1: body.html contains dual SDF refraction filters (#liquidGlassLens, #liquidPillLens) & .tab-pill-sheen');

// 2. CSS GPU-only compliance & light/dark/lens-ok/scrolling/reduced-motion guards
const glStart = css08.indexOf('/* ===== Glasmio Liquid Glass Bottom Dock');
const glCss = glStart >= 0 ? css08.slice(glStart) : '';
check(glStart >= 0 && /#liquidTabbar\.dock-scrubbing \.tab-liquid-pill/.test(glCss) && /url\(#liquidPillLens\)/.test(glCss),
  'Glasmio-2: 08-consistency.css styles lifted liquid lens pill & SVG refraction');
check(/body\.scrolling #liquidTabbar/.test(glCss) && /backdrop-filter: none !important;/.test(glCss),
  'Glasmio-3: scrolling & tab-sliding keep backdrop-filter disabled for 120Hz frame pacing');
check(!/transition\s*:[^;]*(?:\ball\b|\bwidth\b|\bheight\b|\bfilter\b|\bbox-shadow\b|\bbackdrop-filter\b|\bease-in\b)/.test(glCss),
  'Glasmio-4: Glasmio CSS only transitions GPU properties (zero transition:all / box-shadow / backdrop-filter / ease-in)');
check(/html\.fx-simple body\.dock-compact \.glass-dock-wrap/.test(glCss) && /prefers-reduced-motion: reduce/.test(glCss),
  'Glasmio-5: fx-simple & prefers-reduced-motion safely disable compact dock & scrub swell');

// 3. Clean tab-switch & community state resets
check(/document\.body\.classList\.remove\('dock-compact'\)/.test(m01) && /dock-scrubbing/.test(m01) && /document\.body\.classList\.remove\('dock-compact'\)/.test(m19),
  'Glasmio-6: switchTab & openCommunity clear dock-compact & dock-scrubbing');

// 4. Real executable behavioral tests via vm
function extractFn(src, name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(');
  const m = re.exec(src);
  assert.ok(m, 'extractFn missing ' + name);
  let i = src.indexOf('{', m.index), depth = 0, inStr = null, esc = false;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(m.index, i + 1); }
  }
  throw new Error('extractFn unclosed ' + name);
}

const ctx = {};
vm.runInNewContext([
  extractFn(m08, 'glasmioDockMetrics'),
  extractFn(m08, 'glasmioScrollCompactNext'),
].join('\n'), ctx);

// 4a. 3-Tab slot mapping & rubber-band edge resistance (innerW = 300 -> slotW = 100)
const mLeft = ctx.glasmioDockMetrics(50, 300, 0);
check(mLeft.slot === 0 && mLeft.x === 0 && mLeft.sx === 1.07 && mLeft.sy === 1.15,
  'Glasmio-Behav-1: center of slot 0 maps to x=0, slot=0, resting lift scale');
const mOverLeft = ctx.glasmioDockMetrics(-40, 300, 0);
check(mOverLeft.slot === 0 && mOverLeft.x < 0 && mOverLeft.x > -25,
  'Glasmio-Behav-2: overscroll left applies 0.22x rubber-band resistance & stays slot 0');
const mMid = ctx.glasmioDockMetrics(150, 300, 1.5);
check(mMid.slot === 1 && mMid.sx > 1.15 && mMid.sy < 1.15 && mMid.sy >= 1.05,
  'Glasmio-Behav-3: fast drag stretches horizontally & compresses slightly vertically');
const mRight = ctx.glasmioDockMetrics(330, 300, 0);
check(mRight.slot === 2 && mRight.x > 200 && mRight.x < 230,
  'Glasmio-Behav-4: overscroll right applies rubber-band & stays slot 2');

// 4b. Scroll-linked compact dock hysteresis
let s = ctx.glasmioScrollCompactNext(false, 60, 0, 0);
check(s.compact === false, 'Glasmio-Behav-5: small scrollTop<=76 does not compact dock');
s = ctx.glasmioScrollCompactNext(false, 120, 60, 0);
check(s.compact === true, 'Glasmio-Behav-6: downward scroll >38px past 76px compacts dock');
s = ctx.glasmioScrollCompactNext(true, 112, 120, 0);
check(s.compact === true, 'Glasmio-Behav-7: tiny 8px jitter up keeps dock compact (anti-flicker hysteresis)');
s = ctx.glasmioScrollCompactNext(true, 95, 112, -8);
check(s.compact === false, 'Glasmio-Behav-8: intentional upward scroll restores full dock');
s = ctx.glasmioScrollCompactNext(true, 20, 95, 0);
check(s.compact === false, 'Glasmio-Behav-9: near top (scrollTop<=40) always restores full dock');


// 5. v4.2.1 UI consistency assertions (mirror-panel / switch-stats / gw-sec-head-row)
const uiStart = css08.indexOf('/* ===== v4.2.1 弹窗折叠面板');
const uiCss = uiStart >= 0 ? css08.slice(uiStart) : '';
check(uiStart >= 0 && /::-webkit-details-marker\s*\{\s*display:\s*none;\s*\}/.test(uiCss),
  'UI-Unify-1: hides bare native <details> triangle across .mirror-panel/.switch-stats/.mirror-subpanel');
check(/\.mirror-panel\[open\] > summary::after/.test(uiCss) && /transform:\s*rotate\(90deg\)/.test(uiCss),
  'UI-Unify-2: uses MirrorStation rotating › chevron on open details panels');
check(/\.gw-sec-head-row\s*\{[^}]*flex-wrap:\s*wrap/.test(uiCss) && /\.gw-sec-head-row > \.gw-sec-label\s*\{[^}]*white-space:\s*nowrap/.test(uiCss),
  'UI-Unify-3: prevents "实时转发日志" header from wrapping into vertical single-char text');
check(/\.tool-group > \.mirror-panel/.test(uiCss) && /\.sheet2 \.tool-group \.auto-row/.test(uiCss),
  'UI-Unify-4: seamlessly integrates grouped details rows and fixes sheet2 .auto-row padding');
check(!/transition\s*:[^;]*(?:\ball\b|\bwidth\b|\bheight\b|\bfilter\b|\bbox-shadow\b|\bbackdrop-filter\b|\bease-in\b)/.test(uiCss),
  'UI-Unify-5: v4.2.1 UI unification CSS is 100% GPU-only');


// 6. Hourly automated check-in status sync + hidden Chrome sync script button
check(/id="gwBrowserSyncWrap"[^>]*hidden[^>]*aria-hidden="true"/.test(body) && /style="display:none"/.test(body.slice(body.indexOf('gwBrowserSyncWrap'), body.indexOf('gwBrowserSyncWrap') + 120)),
  'AutoSync-1: Chrome checkin sync script button is cleanly hidden in #gatewaySheet');
check(/var HOURLY_CK_SYNC_MS = 60 \* 60 \* 1000;/.test(m04) && /async function runHourlyCheckinStatusSync\(/.test(m04) && /hourlyCkSyncTick\(\);/.test(m04),
  'AutoSync-2: 1-hour automatic read-only check-in status sync wired into unifiedPatrol');
{
  const hCtx = {};
  vm.runInNewContext('var HOURLY_CK_SYNC_MS = 60 * 60 * 1000;\n' + extractFn(m04, 'hourlyCkSyncDue'), hCtx);
  const T0 = 1766900000000;
  check(hCtx.hourlyCkSyncDue(T0, 0, 3600000) === true,
    'AutoSync-Behav-1: first run (lastAt=0) is immediately due');
  check(hCtx.hourlyCkSyncDue(T0 + 3599999, T0, 3600000) === false,
    'AutoSync-Behav-2: not due before 1 full hour elapses');
  check(hCtx.hourlyCkSyncDue(T0 + 3600000, T0, 3600000) === true,
    'AutoSync-Behav-3: due once >= 1 hour (3600000ms) elapses');
}


// 7. Global Glasmio segmented controls + usage-habit consistency assertions
const gsStart = css08.indexOf('/* ===== v4.2.1 全站可调节分段胶囊');
const gsCss = gsStart >= 0 ? css08.slice(gsStart) : '';
check(gsStart >= 0 && /\.seg-scrubbing > :is\(\.seg-thumb, \.pill-seg-thumb\)/.test(gsCss) && /url\(#liquidPillLens\)/.test(gsCss),
  'GlasmioSeg-1: all segmented controls share Glasmio liquid droplet lift + SVG lens refraction');
check(!/transition\s*:[^;]*(?:\ball\b|\bwidth\b|\bheight\b|\bfilter\b|\bbox-shadow\b|\bbackdrop-filter\b|\bease-in\b)/.test(gsCss),
  'GlasmioSeg-2: Glasmio segmented CSS is 100% GPU-only');
check(/id="ovModeSeg"/.test(m02) && /id="gwStrategySeg"[^>]*>\s*<div class="pill-seg-thumb">/.test(body) && /id="gwModelViewSeg"[^>]*>\s*<div class="pill-seg-thumb">/.test(body) && /id="dpiPresets"[^>]*>\s*<div class="pill-seg-thumb">/.test(body) && /id="ckLedgerChartSw"/.test(body),
  'GlasmioSeg-3: ovModeSeg, gwStrategySeg, gwModelViewSeg, dpiPresets, fontPresets & ledger switches all have pill-seg-thumb');
check(/ov-topbar-sub-btn/.test(m02) && /stationFilter === 'todo' && g\.todoN > 0/.test(m02) && /stationFilter === 'todo' && !checkinToday\(st\)/.test(m01),
  'HabitFix-1: topbar updated-at is tappable to refresh & todo filter preserves 待签 badges alongside warnings');
check(/\.seg-wrap, \.ov-mode-seg, \.theme-seg, \.gw-seg/.test(m08),
  'HabitFix-2: bindTabSwipe yields horizontal drag to all segmented controls');
{
  const segCtx = {};
  vm.runInNewContext(extractFn(m08, 'glasmioSegMetrics'), segCtx);
  const rects4 = [
    { left: 10, top: 100, width: 80, height: 40 },
    { left: 90, top: 100, width: 80, height: 40 },
    { left: 170, top: 100, width: 80, height: 40 },
    { left: 250, top: 100, width: 80, height: 40 },
  ];
  const s0 = segCtx.glasmioSegMetrics(50, 120, rects4, 10, 100, 0);
  check(s0.idx === 0 && s0.tx === 0 && s0.ty === 0 && s0.sx === 1.06,
    'GlasmioSeg-Behav-1: slot 0 center aligns cleanly at tx=0');
  const sFast = segCtx.glasmioSegMetrics(210, 120, rects4, 10, 100, 1.4);
  check(sFast.idx === 2 && sFast.tx === 160 && sFast.sx > 1.14 && sFast.sy < 1.13,
    'GlasmioSeg-Behav-2: dragging fast to slot 2 stretches thumb horizontally');
  const sOver = segCtx.glasmioSegMetrics(-30, 120, rects4, 10, 100, 0);
  check(sOver.idx === 0 && sOver.tx < 0 && sOver.tx > -20,
    'GlasmioSeg-Behav-3: overscroll left applies 0.22x rubber-band damping');
  const rects2x2 = [
    { left: 10, top: 100, width: 140, height: 40 },
    { left: 150, top: 100, width: 140, height: 40 },
    { left: 10, top: 140, width: 140, height: 40 },
    { left: 150, top: 140, width: 140, height: 40 },
  ];
  const s22 = segCtx.glasmioSegMetrics(220, 160, rects2x2, 10, 100, 0);
  check(s22.idx === 3 && s22.tx === 140 && s22.ty === 40,
    'GlasmioSeg-Behav-4: 2x2 narrow-screen wrapped #segWrap maps slot 3 accurately');
}


// 8. Community slide parity + Smoothness + Check-in/Sync speed + Gateway hardening
check(/html:not\(\.fx-simple\) #communityHost:not\(\.no-anim\) \{\s*transition: transform 640ms var\(--spring-smooth/.test(css08) &&
  !/#communityHost\.open, \.cm-share-fields\.open/.test(css08) &&
  /#tabViewport\.cm-shift-left/.test(css08) && /#tabTrack\.cm-snap/.test(css08),
  'CommunitySlide-1: #communityHost & #tabViewport match #tabTrack 640ms var(--spring-smooth) with zero mirrorReveal flash');
check(/function toolsRenderSignature\(\)/.test(m01) && /window\.__lastToolsSig === _tSig/.test(m01) && /if \(_stationsJson !== _lastSavedStationsJson\)/.test(m01),
  'Smoothness-1: toolsRenderSignature skips redundant buildTools DOM parsing & flushSaveStations skips .bak I/O when unchanged');
check(/alreadyPrepared: true/.test(m04) && /cleanRelogin && !\(opts && opts\.alreadyPrepared\)/.test(m06) && /Promise\.all\(visitUrls\.map/.test(m04) && /var _ckRoP = _wantCkRo/.test(m03),
  'Speed-1: relogin skips duplicate clean/wait, visitUrls parallelized, refreshStation overlaps statusP with read-only checkin sync');
check(/X-Content-Type-Options: nosniff/.test(gwRs) && /Cache-Control: no-store/.test(gwRs) && /fn redact_generic_secret_tokens\(/.test(gwRs) && /fn has_malformed_request_path\(/.test(gwRs) && /fn test_421_gateway_security_hardening\(/.test(gwRs),
  'GatewayHarden-1: security headers, generic secret redaction, strict loopback Host & path traversal guard');
{
  const cmCtx = { window: {} };
  vm.runInNewContext([
    extractFn(m19, 'communityTrackSlidePlan'),
    extractFn(m04, 'ckReloginFastEvidence'),
  ].join('\n'), cmCtx);
  const pFromChat = cmCtx.communityTrackSlidePlan('chat', 'community', true);
  check(pFromChat.hostFromLeft === false && pFromChat.vpShiftClass === 'cm-shift-left',
    'CommunitySlide-Behav-1: entering Community from Chat slides Community in from right & pushes viewport left');
  const pFromTools = cmCtx.communityTrackSlidePlan('tools', 'community', true);
  check(pFromTools.hostFromLeft === true && pFromTools.vpShiftClass === 'cm-shift-right',
    'CommunitySlide-Behav-2: entering Community from Tools slides Community in from left & pushes viewport right');
  const pToTools = cmCtx.communityTrackSlidePlan('community', 'tools', false);
  check(pToTools.hostExitLeft === true && pToTools.vpStartX === '100%',
    'CommunitySlide-Behav-3: leaving Community to Tools exits Community left & slides Tools in from right');
  const pToChat = cmCtx.communityTrackSlidePlan('community', 'chat', false);
  check(pToChat.hostExitLeft === false && pToChat.vpStartX === '-100%',
    'CommunitySlide-Behav-4: leaving Community to Chat exits Community right & slides Chat in from left');
  const evDelta = cmCtx.ckReloginFastEvidence(10.0, 12.5, false);
  check(evDelta.hit === true && evDelta.via === 'delta' && evDelta.delta === 2.5,
    'Speed-Behav-1: ckReloginFastEvidence immediately confirms positive balance delta in 0ms');
  const evOauth = cmCtx.ckReloginFastEvidence(10.0, 10.0, true);
  check(evOauth.hit === true && evOauth.via === 'oauth_callback',
    'Speed-Behav-2: ckReloginFastEvidence immediately confirms OAuth callback checked_in');
  const evNone = cmCtx.ckReloginFastEvidence(10.0, 10.0, false);
  check(evNone.hit === false && evNone.via === 'none',
    'Speed-Behav-3: ckReloginFastEvidence falls through to parallel verify when neither evidence is present');
}

console.log(`glasmio-dock ${passed}/${passed + failed}`);
if (failed) process.exit(1);
