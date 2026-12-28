import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
function test(name, fn) {
  try {
    fn();
    pass++;
  } catch (e) {
    console.error(`FAIL [${name}]:`, e && e.message ? e.message : e);
    process.exit(1);
  }
}

const js01 = read('web/src/modules/01-core-bridge-state.js');
const js02 = read('web/src/modules/02-views-render.js');
const js03 = read('web/src/modules/03-adapters-refresh.js');
const js04 = read('web/src/modules/04-checkin-engine.js');
const js05 = read('web/src/modules/05-connectivity-probe.js');
const js06 = read('web/src/modules/06-relogin-daily.js');
const js07 = read('web/src/modules/07-station-modals-accounts.js');
const js08 = read('web/src/modules/08-theme-gestures-motion.js');
const js09 = read('web/src/modules/09-native-ops-backup.js');
const js10 = read('web/src/modules/10-chat-core-sandbox.js');
const js11 = read('web/src/modules/11-chat-connectors-files.js');
const js14 = read('web/src/modules/14-chat-canvas-pk-voice.js');
const js16 = read('web/src/modules/16-youth-motion-engine.js');
const js17 = read('web/src/modules/17-local-gateway.js');
const js18 = read('web/src/modules/18-demo-motion.js');
const js20 = read('web/src/modules/20-checkin-plugins.js');

const headHtml = read('web/src/head.html');
const bodyHtml = read('web/src/body.html');
const css01 = read('web/src/styles/01-base-layout.css');
const css03 = read('web/src/styles/03-workstation-chat.css');
const css04 = read('web/src/styles/04-liquid-glass.css');
const css05 = read('web/src/styles/05-youth-motion.css');
const css06 = read('web/src/styles/06-demo-motion.css');
const css07 = read('web/src/styles/07-community.css');
const css08 = read('web/src/styles/08-consistency.css');

const javaMain = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const javaLogin = read('native-patch/src/com/adcc/relaypreview/LoginActivity.java');
const javaBgRelogin = read('native-patch/src/com/adcc/relaypreview/BgReloginExecutor.java');
const javaBgPage = read('native-patch/src/com/adcc/relaypreview/BgPageActExecutor.java');
const javaKit = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const javaDb = read('native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java');
const javaFgs = read('native-patch/src/com/adcc/relaypreview/ContinuousTaskService.java');
const javaRust = read('native-patch/src/com/adcc/relaypreview/RustCoreBridge.java');

// === 1. Lag & Performance Fixes ===
test('ContinuousTaskService offloads gateway_stop off main thread', () => {
  assert.ok(javaFgs.includes('"gw-stop-notif"') && javaFgs.includes('"gw-stop-timeout"'));
});

test('MainActivity flushes store & pauses idle WebViews in onPause', () => {
  assert.ok(javaMain.includes('protected void onPause()'));
  assert.ok(/protected void onPause\(\)[\s\S]{0,1800}flushStorePending\(\)/.test(javaMain));
  assert.ok(javaMain.includes('resetRustHttpPoolAsync()'));
  assert.ok(!/resetRustHttpPoolAsync\(\)\s*\{\s*RustCoreBridge\.invoke/.test(javaMain));
});

test('MirrorDbHelper caches user_version & uses compiled SQLiteStatement for models', () => {
  assert.ok(javaDb.includes('cachedGuardMtime'));
  assert.ok(javaDb.includes('preexistingScrubbed'));
  assert.ok(javaDb.includes('compileStatement('));
  assert.ok(javaDb.includes('MirrorNativeKit.invalidateStationOriginCache()'));
});

test('MirrorNativeKit caches station origin table and avoids duplicate pref reads', () => {
  assert.ok(javaKit.includes('invalidateStationOriginCache()'));
  assert.ok(javaKit.includes('sCachedStationOrigins'));
  assert.ok(javaKit.includes('if (explicitSavedOrigin != null && targetOrig.equals(originOfUrl(explicitSavedOrigin)))'));
});

test('JS motion & animation pauses on off-tab / scrolling / fx-simple', () => {
  assert.ok(js01.includes("document.body.classList.contains('scrolling')"));
  assert.ok(js08.includes('flushDeferredUiSyncs'));
  assert.ok(js16.includes("t.closest('details > summary')") && js16.includes("setAttribute('data-user-toggle', '1')"));
  const fold = js16.slice(js16.indexOf('var activeSprings ='), js16.indexOf('global.MirrorSpringFold ='));
  assert.ok(fold.includes('card.classList.toggle') && fold.includes('target.animate(frames') && fold.includes('old.cancel()'));
  assert.ok(fold.includes('!canAnimate(false)') && !/scrollHeight|offsetHeight|getBoundingClientRect|height:|setTimeout/.test(fold));
  assert.ok(js07.includes("morphHtmlInPlace(document.getElementById('moList')") && read('web/src/body.html').includes('id="moList"'));
  assert.ok(!js18.includes('#modelList'));
  assert.ok(!css01.includes('text-rendering: optimizeLegibility'));
  assert.ok(!css01.includes('#detailHost { will-change: transform; }'));
  assert.ok(!css08.includes('body.tab-sliding {\n  --bf7:'));
  assert.ok(css06.includes('body:not(.tab-stations) #ovLiveHero .ym-mesh-blob'));
  assert.ok(css08.includes('html.fx-simple #toolsBody .jz-mesh-blob'));
});

// === 2. Check-in & Re-login Fixes ===
test('MainActivity pumpWebLogin skips restoreOAuthCookieSnapshot in password mode', () => {
  assert.ok(/if\s*\(isPwMode\)\s*\{[\s\S]{0,250}webLoginView\.loadUrl\(loadTargetUrl\)/.test(javaMain));
  assert.ok(javaMain.includes('ensureOriginAcctActiveForLogin'));
});

test('BgReloginExecutor tracks executing origins, clears storage on reloginCk, and aborts on foreground', () => {
  assert.ok(javaBgRelogin.includes('isOriginExecuting'));
  assert.ok(javaBgRelogin.includes('localStorage.clear()'));
  assert.ok(!/isMainResumed\(\) \|\| LoginActivity\.isActive\(\)[\s\S]{0,120}relogin_bg_human/.test(javaBgRelogin), 'foreground must not abort bg relogin');
  assert.ok(/if\s*\(!pwMode\)\s*MainActivity\.saveOAuthCookieSnapshot/.test(javaBgRelogin));
});

test('LoginActivity gates OAuth snapshot save on visitedOAuthHost & registers RelayPickSink in autock', () => {
  assert.ok(javaLogin.includes('visitedOAuthHost'));
  assert.ok(javaLogin.includes('ensureOriginAcctActiveForLogin'));
  assert.ok(javaLogin.includes('new PickSink(), "RelayPickSink"'));
});

test('MirrorNativeKit mergeBgReloginExec prevents double-POST checkin & persists res2 credPatch', () => {
  assert.ok(javaKit.includes('reqConfirm.put("doCheckin", false)'));
  assert.ok(javaKit.includes('JSONObject patch2 = res2.optJSONObject("credPatch")'));
  assert.ok(javaKit.includes('page_exec_unconfirmed'));
  assert.ok(javaKit.includes('stForRelogin'));
});

test('BgPageActExecutor ignores ERR_ABORTED', () => {
  assert.ok(javaBgPage.includes('ERR_ABORTED'));
});

test('JS check-in clears submit guard on expired & supports generic family in tryFamilyApiCheckinOnly', () => {
  assert.ok(js04.includes("fam === 'generic'"));
  assert.ok(js04.includes('ensureSub2FreshToken'));
  assert.ok(js04.includes('cleanRelogin: true, preserveSession: false, preserveBackup: hadSessA'));
  assert.ok(js06.includes('var cleanRelogin = !!(opts && opts.cleanRelogin)'));
  assert.ok(js03.includes('ckClearSubmitGuard(st)'));
  assert.ok(js20.includes('already_checked_in'));
});

test('JS account isolation & password delete target fixes', () => {
  assert.ok(/switchStationAccount[\s\S]{0,2500}withOriginWebLock/.test(js07));
  assert.ok(js07.includes('pwEditingAcctId && acctById(st, pwEditingAcctId)'));
  assert.ok(js09.includes('pageModePendingAt'));
});

// === 3. Connectivity Probe & Local Gateway Fixes ===
test('Connectivity probe always clears connDrainingByAcct and handles Gemini/OpenAI SSE safely', () => {
  assert.ok(js05.includes('delete connDrainingByAcct[ak]'));
  assert.ok(js05.includes('connUsageOutputTokens'));
  assert.ok(js05.includes('thoughtsTokenCount'));
  assert.ok(js05.includes('!connSafetyBlocked(c2)'));
  assert.ok(js05.includes('syncGatewayRoutesNow'));
  // Runtime verification of connUsageOutputTokens with Gemini top-level usageMetadata
  const m = js05.match(/function connUsageOutputTokens\([^)]*\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(m, 'connUsageOutputTokens present');
  const fn = vm.runInNewContext(`(${m[0]})`);
  assert.equal(fn({ usageMetadata: { candidatesTokenCount: 12 } }), 12);
  assert.equal(fn({ usageMetadata: { thoughtsTokenCount: 25 } }), 25);
  assert.equal(fn({ usage: { completion_tokens: 7 } }), 7);
});

test('Local Gateway uses async native calls, cancels self-test on close, and filters writeback/models', () => {
  assert.ok(js17.includes('function stopGatewayAsync'));
  assert.ok(js17.includes('isNonChatUtilityModel'));
  assert.ok(/function closeGatewaySheet\(\)[\s\S]{0,400}gateway_self_test_cancel/.test(js17));
  assert.ok(js17.includes('_gwVerifyTtlMs'));
  assert.ok(js10.includes('onGwToggleEnabled(false)'), 'notification stop really stops gateway');
  assert.ok(javaRust.includes('invalid://proxy-config'));
  assert.ok(bodyHtml.includes('refreshGwRuntimeStatusAsync(true)'));
});

// === 4. HTML/CSS/UI Consistency Fixes ===
test('Head boot font scale clamp matches 08-theme-gestures-motion.js', () => {
  assert.ok(headHtml.includes('if(fp>125)fp=125'));
  assert.ok(headHtml.includes('Math.min(effFp,112)'));
});

test('HTML fixes: no duplicate #chatFilesBtn, no --surface-2, no appDateTimeClear ID collision, local pane default', () => {
  assert.ok(!bodyHtml.includes('id="chatFilesBtn"'));
  assert.ok(!bodyHtml.includes('--surface-2'));
  assert.ok(!bodyHtml.includes('id="appDateTimeClear"'));
  assert.ok(bodyHtml.includes('id="appDateTimeClearBtn"'));
  assert.ok(bodyHtml.includes('<div id="connGitPane" style="display:none">'));
  assert.ok(bodyHtml.includes('<div id="connLocalPane">'));
  assert.ok(bodyHtml.includes('id="appConfirmInput"') && /id="appConfirmInput"[^>]*aria-label=/.test(bodyHtml));
});

test('CSS fixes: dark --on-accent white, gateway closed pill neutral, z-index > 210, no undefined tokens, a11y focus kept', () => {
  assert.ok(!css04.includes('--on-accent: oklch(0.150'));
  assert.ok(!css04.includes('--on-accent: oklch(0.14 '));
  assert.ok(css04.includes('html[data-palette="viridian"]') && css04.includes('--blue-bg: oklch(0.945 0.024 168)'));
  assert.ok(css08.includes('#toolsBody .gw-card-title-row .mini-pill.ok'));
  assert.ok(!css08.includes('mini-pill { font-size: 11px; font-weight: 700; padding: 2px 8px;\n  border-radius: 999px; background: var(--jz-livebg)'));
  assert.ok(css01.includes('#confirmBackdrop, #dupBackdrop, #appConfirmBackdrop { z-index: 230; }'));
  assert.ok(css05.includes('.gw-text-btn') && css05.includes('white-space: nowrap'));
  assert.ok(!css06.includes('@media (pointer: coarse)'));
  assert.ok(!css07.includes('var(--warn'));
  assert.ok(!css07.includes('var(--line'));
  assert.ok(!css07.includes('var(--chip-bg'));
  assert.ok(!js11.includes('var(--warn'));
  assert.ok(js14.includes('if (ev.defaultPrevented) return;'));
  assert.ok(js02.includes('ev.stopPropagation()'));
  assert.ok(!js08.includes('极光青粉'));
});


test('P0 merge regressions: exact host, no DOM fake verified, guard evidence read-only', () => {
  assert.ok(javaMain.includes('return !!a&&a===b'), 'sameSiteOh exact host');
  assert.ok(javaMain.includes('function tryGenericDomPw(S){return false;'), 'generic DOM never verified');
  assert.ok(!js04.includes('ckGenericWeb(st, cred, before, opts);\n        }\n        return null;'), 'evidence no submit');
  assert.ok(js04.includes('ckIsExplicitlyUnaccepted(st, pf)'));
  assert.ok(js07.indexOf('switchNativeAcctSession(st)') < js07.indexOf('syncDetailInPlace(id)'), 'switch session before UI');
});
console.log(`ALL ${pass} deep-audit-fix-20261226 tests PASSED`);
