import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m02 = read('../src/modules/02-views-render.js');
const m03 = read('../src/modules/03-adapters-refresh.js');
const m04 = read('../src/modules/04-checkin-engine.js');
const m05 = read('../src/modules/05-connectivity-probe.js');
const m06 = read('../src/modules/06-relogin-daily.js');
const m08 = read('../src/modules/08-theme-gestures-motion.js');
const m09 = read('../src/modules/09-native-ops-backup.js');
const m10 = read('../src/modules/10-chat-core-sandbox.js');
const m11 = read('../src/modules/11-chat-connectors-files.js');
const m13 = read('../src/modules/13-chat-continuous-loop.js');
const m14 = read('../src/modules/14-chat-canvas-pk-voice.js');
const m16 = read('../src/modules/16-youth-motion-engine.js');
const m17 = read('../src/modules/17-local-gateway.js');
const m18 = read('../src/modules/18-demo-motion.js');
const m19 = read('../src/modules/19-community.js');
const m20 = read('../src/modules/20-checkin-plugins.js');
const css01 = read('../src/styles/01-base-layout.css');
const css08 = read('../src/styles/08-consistency.css');
const mainJava = read('../../native-patch/src/com/adcc/relaypreview/MainActivity.java');
const loginJava = read('../../native-patch/src/com/adcc/relaypreview/LoginActivity.java');
const kitJava = read('../../native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const spJava = read('../../native-patch/src/com/adcc/relaypreview/StationPackNative.java');
const cgptPack = read('../src/stationpacks/official-chatgpt2api.json');

let passed = 0, failed = 0;
const check = (cond, name) => {
  if (cond) passed++;
  else { failed++; console.error('FAIL:', name); }
};

/* 1. Android 120Hz high refresh rate & non-blocking startup/haptics */
check(/static void applyHighRefreshRate\(Activity act\)/.test(mainJava) &&
  /preferredDisplayModeId/.test(mainJava) && /preferredRefreshRate/.test(mainJava),
  'Android: MainActivity applies 120Hz preferredDisplayModeId + preferredRefreshRate');
check(/MainActivity\.applyHighRefreshRate\(this\)/.test(loginJava),
  'Android: LoginActivity applies high refresh rate');
check(/MirrorNativeKit\.enqueuePersist\([\s\S]{0,400}ensureBgScheduleAndCatchUp/.test(mainJava),
  'Android: BgAlarmReceiver startup catch-up moved off UI thread');
check(/sCachedVibrator/.test(kitJava) && /sHapticsEnabled/.test(kitJava) &&
  /enqueuePersist\(new Runnable\(\)/.test(kitJava),
  'Android: MirrorNativeKit caches vibrator/haptics and dispatches vibrate async');

/* 2. Core station / login / checkin fixes */
check(!/checked_in == true \|\| resp\.data\.already_checked_in == true/.test(cgptPack) &&
  cgptPack.includes('"alreadyWhen": "resp.data.already_checked_in == true"'),
  'Checkin pack: official-chatgpt2api alreadyWhen does not shadow okWhen');
function canonicalJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(v[k])).join(',') + '}';
}
const cgptSha = crypto.createHash('sha256').update(canonicalJson(JSON.parse(cgptPack)), 'utf8').digest('hex');
check(spJava.includes(cgptSha), 'Checkin pack: StationPackNative SHA-256 matches official-chatgpt2api.json');
check(!/checked_in == true \|\| resp\.data\.already_checked_in == true/.test(m20),
  'Checkin pack: 20-checkin-plugins.js alreadyWhen matches JSON');
check(/fresh \? \(Number\(fresh\.credGen\) \|\| 0\) : 0/.test(m01),
  'Cred: setCred requireGen allows first write when fresh===null');
check(/prepareBlankNativeAcctSession\(st\)/.test(m01.slice(m01.indexOf('function prepareCleanWebLogin'), m01.indexOf('function prepareCleanWebLogin') + 2600)),
  'Login: prepareCleanWebLogin snapshots single-account session too');
check(/if \(typeof armOvVirtual === 'function'\) armOvVirtual\(\);/.test(m02.slice(m02.indexOf('function toggleManage'), m02.indexOf('function toggleManage') + 1800)),
  'Manage: exiting toggleManage re-arms overview virtualization');
check(/!\(fOpts && fOpts\.skipSwitchSession\)/.test(m02),
  'Session: skipSwitchSession honored in refreshNewApiSession and stationFetcher');
check(/tryReadRenderedDomBalance/.test(m03) && /noWebOnlyFallback/.test(m03) &&
  !/if\s*\(!\s*\(opts\s*&&\s*opts\.noWebOnlyFallback\)\)\s*\{[\s\S]{0,120}tryReadRenderedDomBalance/.test(m03),
  'Adapters: webdom fallback decoupled from noWebOnlyFallback');
check(/state === 'loading'/.test(m03) && /vst\.state =/.test(m03),
  'Login: transient post-login error clears stuck loading state');
check(/if \(vstC\.state === 'loading'\) vstC\.state =/.test(m04),
  'Checkin: transient post-login error clears stuck loading state');
check(/getOAuthCookieStatus\(st\)/.test(m06),
  'Relogin: 06 uses cached OAuth cookie status');

/* 3. Gateway, probe, chat, backup, community fixes */
check(/gwCfg\._keyPendingUnlock = true/.test(m17) && /function reloadGwKeyAfterUnlock\(\)/.test(m17),
  'Gateway: app-lock prevents rotating cred_gateway_key on cold boot');
check(/reloadGwKeyAfterUnlock\(\)/.test(m09),
  'Gateway: unlockAppLaunchMask reloads gateway key after clearing store cache');
check(/Number\(gwCfg\.port\) !== Number\(gwRuntime\.port\)/.test(m17) &&
  /await stopGatewayAsync\(true\)/.test(m17),
  'Gateway: cfgPending detects port mismatch and LAN toggle stops old listener first');
check((m05.match(/startedAt: Date\.now\(\)/g) || []).length >= 2,
  'Connectivity: connBatch records startedAt in quick & allModels modes');
check(/typeof sessIdArg === 'string' && sessIdArg/.test(m11) &&
  /attachBrowserImageFileObj\(fl, sid\)/.test(m11),
  'Chat files: multi-image drop/paste passes string session id instead of array index');
check(/out\.replace\(cssMatches\[i\], function \(\) \{ return cssInlined; \}\)/.test(m11) &&
  /out\.replace\(jsMatches\[j\], function \(\) \{ return jsInlined; \}\)/.test(m11),
  'Chat preview: HTML inlining uses function replacers to protect $&/$');
check(/_chatStreamScrollRaf/.test(m11),
  'Chat 120fps: streaming auto-scroll coalesced via rAF');
check(/_chatInpResizeRaf/.test(m10),
  'Chat 120fps: textarea auto-resize coalesced via rAF');
check(/var _builtinModalGen = 0;/.test(m10) && /function cancelBuiltInModalRuns\(\)/.test(m10),
  'Chat sandbox: modal run generation counter & cancellation prevent cross-contamination');
check(/isAcctBanned\(st, a\)/.test(m10.slice(m10.indexOf('updateChatModelProbeBtn(true'))) &&
  /noteKeyResult\(vst, usedKeyIdx, 'ok'/.test(m10),
  'Chat models: probeAllChatModels skips banned accounts and records usedKeyIdx');
check(/if \(sess\) sess\._draft = sess\._draft/.test(m13),
  'Chat interjections: restores to sess._draft instead of sess.draft');
check(/sendChatPkPrompt\(userText, pinnedSnap, attachSnap, imgSnap,/.test(m13) &&
  /refillChatInputIfEmpty\(restoreInputText \|\| userText\)/.test(m14),
  'Chat draw/PK: preserves user input when model missing');
check(/lastUserMsg\._attachSnap/.test(m14),
  'Chat PK retry: re-attaches user message _attachSnap context');
check(/ccAllow = \['sysPrompt','temp','maxSteps'/.test(m09) &&
  /outM\.at = m\.at/.test(m09) && /webSearch: !!s\.webSearch/.test(m09),
  'Backup: importBackupData restores real chatCfg schema and session/msg metadata');
check(/var loadSeq = communityState\._loadSeq;/.test(m19) &&
  /if \(loadSeq !== communityState\._loadSeq(?: \|\| [^)]+)?\)/.test(m19),
  'Community: pagination loadMore guarded by _loadSeq and _pageSeq against stale races');

/* 4. Restored animations & 120fps CSS/JS invariants */
check(!/\.jz-rise, \.jz-drise, \.det-rise, \.intro-rise, \.stagger-in[\s\S]{0,60}animation: none !important/.test(css08),
  'Motion CSS: entrance/stagger/bounce animations no longer force-killed');
check(/html:not\(\.fx-simple\) #tabTrack:not\(\.dragging\)/.test(css08) &&
  /html:not\(\.fx-simple\) #detailHost:not\(\.dragging\)/.test(css08) &&
  /html:not\(\.fx-simple\) #communityHost:not\(\.no-anim\)/.test(css08),
  'Motion CSS: smooth GPU transitions restored for tabTrack, detailHost, communityHost');
check(/body:is\(\.scrolling, \.tab-sliding, \.detail-sliding, \.ptr-pulling, \.msf-folding\) :is\(\.jz-blob, \.jz-mesh-blob, \.ym-mesh-blob\)/.test(css08),
  'Motion 120fps: background blobs pause during scrolling/sliding/folding');
check(!/#pagesRoot, #chatView, #toolsView \{[^}]*transform: translateZ\(0\)/.test(css01),
  'Motion 120fps: removed permanent translateZ(0) layer promotion on offscreen tabs');
check(/var MirrorMotion = \(function \(\)/.test(m01) && /bar-jelly/.test(m01) && /animateProgressBarsIn/.test(m01),
  'Motion JS 01: MirrorMotion RK4 spring, bar-jelly/tab-bounce, progress bar animation restored');
check(/animateSwap && !reduceMotion\.matches/.test(m02),
  'Motion JS 02: tools left card swap WAAPI animation restored');
check(/startDominoWave/.test(m04) && /pulseStationReturn/.test(m04),
  'Motion JS 04: manual refresh domino wave & per-station return pulse restored');
check(/function bindGlobalRubberBand\(\)/.test(m08) && /ptr-snap/.test(m08) && /MirrorMotion\.springSettle/.test(m08),
  'Motion JS 08: global rubber-band overscroll, PTR elastic snapback & swipe spring settle restored');
check(/function onNumberRoll\(/.test(m16) && /function flushBalanceDeltas\(/.test(m16) && /function startDominoWave\(/.test(m16),
  'Motion JS 16: balance delta float, domino wave, station return & 2D confetti fallback restored');
check(/function runToolsEntranceOnce\(/.test(m18) && /function animateModelOverlayRows\(/.test(m18) &&
  /jz-card-pressing/.test(m18) && !m18.includes('toolsMetaStrip'),
  'Motion JS 18: overview/tools/detail/model entrance & card-press restored without toolsMetaStrip');
check(/function communityApplyEntrance\(/.test(m19) && /filter-swap-l/.test(m19),
  'Motion JS 19: community entrance & sub-tab filter-swap restored');

console.log(`audit-20261227-motion-func ${passed}/${passed + failed}`);
if (failed) process.exit(1);
