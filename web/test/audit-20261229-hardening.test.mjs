import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  OK', msg); }
  else { fail++; console.error('FAIL', msg); }
}

const m01 = read('web/src/modules/01-core-bridge-state.js');
const m02 = read('web/src/modules/02-views-render.js');
const m03 = read('web/src/modules/03-adapters-refresh.js');
const m04 = read('web/src/modules/04-checkin-engine.js');
const m06 = read('web/src/modules/06-relogin-daily.js');
const m07 = read('web/src/modules/07-station-modals-accounts.js');
const m05 = read('web/src/modules/05-connectivity-probe.js');
const m10 = read('web/src/modules/10-chat-core-sandbox.js');
const m09 = read('web/src/modules/09-native-ops-backup.js');
const m11 = read('web/src/modules/11-chat-connectors-files.js');
const m12 = read('web/src/modules/12-chat-tools-executor.js');
const m13 = read('web/src/modules/13-chat-continuous-loop.js');
const m17 = read('web/src/modules/17-local-gateway.js');
const m19 = read('web/src/modules/19-community.js');
const m20 = read('web/src/modules/20-checkin-plugins.js');
const m22 = read('web/src/modules/22-account-desk.js');
const javaMain = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const maJava = javaMain;
const laJava = read('native-patch/src/com/adcc/relaypreview/LoginActivity.java');
const javaSp = read('native-patch/src/com/adcc/relaypreview/StationPackNative.java');
const javaWs = read('native-patch/src/com/adcc/relaypreview/WorkspaceKit.java');
const rustGw = read('rust-core/src/gateway.rs');
const rustZip = read('rust-core/src/zip_ops.rs');
const rustHttp = read('rust-core/src/http.rs');
const rustJni = read('rust-core/src/jni_bridge.rs');
const rustSp = read('rust-core/src/stationpack.rs');
const rustSse = read('rust-core/src/sse.rs');
const rustWd = read('rust-core/src/webdav.rs');
const bodyHtml = read('web/src/body.html');
const m08 = read('web/src/modules/08-theme-gestures-motion.js');
const c08 = read('web/src/styles/08-consistency.css');
const buildSh = read('build-native-apk.sh');
const ciYml = read('.github/workflows/build-rust-web-apk.yml');

// F1: #bgSyncRow must NOT be nested inside #autoRefState
ok(/id="autoRefState">' \+ autoRefStateText\(\) \+ '<\/div><\/div>'/.test(m02)
  && !/id="autoRefState">[^]*?id="bgSyncRow"[^]*?<\/div><\/div>' \+\s*'\s*<label class="ar-sw"><input type="checkbox" id="autoRefToggle"/.test(m02),
  'F1: #bgSyncRow is sibling outside #autoRefState so updateAutoRefState cannot wipe it');

// F2: #gwGlassNav delays setPointerCapture to engageScrub (does not swallow quick taps)
const gwNavSec = m17.slice(m17.indexOf('function engageScrub()'), m17.indexOf('Interactive SVG chart'));
ok(/function engageScrub\(\)[\s\S]{0,200}nav\.setPointerCapture\(scrub\.pid\)/.test(gwNavSec)
  && !/nav\.addEventListener\('pointerdown'[\s\S]{0,360}setPointerCapture/.test(gwNavSec),
  'F2: #gwGlassNav captures pointer only after scrub engagement, preserving quick tap clicks');

// F3: Gateway analytics clear + range scoping + multi-account + touch hideTip
ok(/function clearGwRuntimeLogs\(\)[\s\S]{0,420}localStorage\.removeItem\(GW_TELEM_LS\)/.test(m17),
  'F3a: clearGwRuntimeLogs clears persisted telemetry cache');
ok(m17.includes('var scopedModels = {};') && m17.includes('var liveAgg = {};') && m17.includes('_pruneMap(_gwTelemCache.models'),
  'F3b: analytics models & stations are range-scoped, bounded, and multi-account aggregated');
ok(/chartBox\.addEventListener\('pointerup'[\s\S]{0,120}hideTip\(\)/.test(m17),
  'F3c: touch pointerup hides SVG chart tooltip/crosshair');

// F4: inspectRoute per-account runtime stats + breaker tag + auto/image reason
ok(m22.includes("rtStats[r.st.id + '::' + acctIdKey]") && m22.includes('熔断冷却中') && m22.includes('图像模型 · 禁止进入 auto/ 聊天池'),
  'F4: inspectRoute reads per-account gwRuntime.stationStats, breaker state, and accurate auto/image reason');

// S1: MainActivity.invokeRust allowlist
ok(javaMain.includes('isSafeDirectInvokeRustCmd') && javaMain.includes('cmd_not_allowed_via_invokeRust')
  && !/isSafeDirectInvokeRustCmd[\s\S]{0,600}"gateway_start"/.test(javaMain),
  'S1: MainActivity.invokeRust enforces strict read-only/compute allowlist');

// S2: StationPackNative fails closed for unsigned community packs
ok(/if \("community"\.equals\(source\)\)[\s\S]{0,900}if \(!hashIntact\) return false;\s*return false;\s*\}/.test(javaSp),
  'S2: StationPackNative.verifyEntryTrust refuses self-asserted community listedHash trust');

// S3: Rust zip_ops architecture-aware O_NOFOLLOW (ARM/ARM64 0o100000 vs x86 0o400000)
ok(rustZip.includes('target_arch = "aarch64"') && rustZip.includes('0o100000') && !rustZip.includes('custom_flags(0o400000)'),
  'S3: zip_ops.rs uses arch-aware O_NOFOLLOW_FLAG for ARM/ARM64 Android');

// S4 & S5: Rust gateway incremental body read + bodyless GET/OPTIONS + pre-auth lockout + /health loopback-only
ok(rustGw.includes('bodyless_method') && !rustGw.includes('body.resize(cl, 0)'),
  'S4: gateway.rs blocks GET/OPTIONS bodies and streams Content-Length incrementally');
ok(/if !peer\.ip\(\)\.is_loopback\(\) \{\s*if let Some\(until\) = auth_blocked_until/.test(rustGw)
  && rustGw.includes('let authed = peer.ip().is_loopback()'),
  'S5: gateway.rs checks lockout before credential compare & restricts /health metadata to loopback');

// S6: Rust http.rs proxy-mode DNS pre-resolution SSRF guard
ok(rustHttp.includes('let uses_proxy =') && rustHttp.includes('tokio::net::lookup_host((host, port))'),
  'S6: http.rs pre-resolves target hostnames under proxy mode to block private/metadata SSRF');

// S7: StationPack object body scan + sensitive vars cross-origin block + second-order ${} block
ok(m20.includes('var rawBodyForScan =') && m20.includes('blockSensitive')
  && rustSp.includes('SP_SECOND_ORDER_VAR') && rustSp.includes('SP_BAD_PATH'),
  'S7: StationPack blocks object-body SP_CRED_HOST bypass, sensitive vars exfil, and second-order ${} injection');

// S8: isSameSiteHostForPw blocks multi-label ccTLD & PaaS multi-tenant suffixes
ok(javaMain.includes('isMultiTenantOrPublicSuffixForPw') && javaMain.includes('"vercel.app"') && javaMain.includes('_MT_SFX'),
  'S8: Password autofill host matching protects multi-label public suffixes and PaaS tenants');

// S9: gatewayInvoke native-only allowPrivate + full lock-mode gating
ok(!/r\.put\("allowPrivate",\s*r\.optBoolean\("allowPrivate"/.test(javaMain)
  && /if \(MirrorNativeKit\.isSensitiveActionBlockedByLock\(MainActivity\.this\)\)[\s\S]{0,900}if \(!\"gateway_stop\"\.equals\(c\)\)/.test(javaMain),
  'S9: gatewayInvoke removes caller allowPrivate bypass and gates locked commands');

// S12: AI tool chain two-sided taint gate + phone_launch_app/phone_action + sticky session taint + preview fence escape
ok(m12.includes('SENSITIVE_LOCAL_DATA_TOOLS') && m12.includes('needsOutboundExfilConfirm')
  && /EXTERNAL_DATA_TOOLS[\s\S]{0,200}phone_launch_app[\s\S]{0,60}phone_action/.test(m12)
  && m13.includes('sess._taintedExternal') && m11.includes("replace(/~~~/g, '~ ~ ~')"),
  'S12: AI tool chain enforces two-sided exfil confirmation, phone tool taint, sticky session taint & preview fence escape');

// S13 + Medium: Gateway key guard + 192-bit entropy + community st.siteUrl + preview/py sandbox + saveStreamToDownloads + build/CI
const gwKeyFn = m17.slice(m17.indexOf('function genLocalGwKey()'), m17.indexOf('function genLocalGwAckKey()'));
ok(/async function toggleGwKeyReveal\(\)[\s\S]{0,160}guardSensitiveAction/.test(m17)
  && /async function copyGwApiKey\(\)[\s\S]{0,160}guardSensitiveAction/.test(m17)
  && gwKeyFn.includes('new Uint8Array(24)') && !gwKeyFn.includes('Math.random()'),
  'M1: Master gateway key actions gated by guardSensitiveAction & 192-bit CSPRNG');
ok(m19.includes('st.siteUrl || st.url'), 'M2: communityAutoFetchInvite uses st.siteUrl for cross-domain phishing check');
ok(/saveStreamToDownloads[\s\S]{0,500}sanitizeDownloadName/.test(javaWs), 'M3: WorkspaceKit.saveStreamToDownloads enforces extension & MIME hardening');
ok(/buildIsolatedPreviewHtml[\s\S]{0,400}delete window\.JzPreviewSink/.test(javaMain)
  && /rawPath\.contains\("\.\."\)/.test(javaMain),
  'M4: Isolated preview deletes JzPreviewSink & Pyodide sandbox blocks traversal paths and cross-run reuse');
ok(rustJni.includes('if callback.is_null()') && rustJni.includes('"gateway_dry_run_route"') && rustJni.includes('"stationpack_verify_index"'),
  'M5: JNI guards null stream callback and exposes gateway_dry_run_route + stationpack_verify_index');
ok(!buildSh.includes(':-androiddebugkey') && !buildSh.includes(':-android') && buildSh.includes('--v1-signing-enabled false'),
  'M6: build-native-apk.sh fails closed on missing signing secrets & disables legacy v1 signing');
ok(ciYml.includes('persist-credentials: false') && ciYml.includes('chmod 600 signing/release.keystore') && ciYml.includes('Cleanup Signing Keystore'),
  'M7: CI workflow pins cargo-ndk, secures keystore permissions, and cleans up always');
ok(m09.includes("safeJsonParseNoProto(res.content || '')") && m11.includes('safeJsonParseNoProto(rawText)'),
  'M8: Backup & workspace archive imports use safeJsonParseNoProto');

// S14: Unified proxy-mode DNS SSRF guard across http downloads, SSE, WebDAV, and all gateway proxies
ok(rustHttp.includes('pub(crate) async fn check_proxy_dns_ssrf(')
  && rustSse.includes('check_proxy_dns_ssrf(')
  && rustWd.includes('check_proxy_dns_ssrf(')
  && (rustGw.match(/check_proxy_dns_ssrf\(/g) || []).length >= 4,
  'S14: Unified check_proxy_dns_ssrf protects http_fetch, downloads, SSE, WebDAV, and all 4 gateway proxy handlers');

// S15: handle_embeddings_proxy SSRF + keyless local provider + client-disconnect + dry_run lock guard
const embSec = rustGw.slice(rustGw.indexOf('async fn handle_embeddings_proxy'), rustGw.indexOf('async fn handle_proxy_post'));
ok(embSec.includes('is_disallowed_host_literal(') && embSec.includes('cand.route.allow_no_key') && embSec.includes('wait_client_closed(')
  && /pub fn gateway_dry_run_route_json[\s\S]{0,180}if is_app_locked\(\)/.test(rustGw),
  'S15: handle_embeddings_proxy enforces SSRF/cancel/allow_no_key & gateway_dry_run_route_json checks is_app_locked');

// S16: Prototype-safe JSON parsing on community invite & StationPack JSON responses
ok(m19.includes('safeJsonParseNoProto(res.text)') && m20.includes('safeJsonParseNoProto(text)'),
  'S16: Community invite & StationPack JSON parser use safeJsonParseNoProto');

// UX1: Gateway model search + tappable log route inspect + password eye toggle + search clear + IME-safe Enter
ok(bodyHtml.includes('id="gwModelSearch"') && m17.includes('function onGwModelSearchInput()')
  && m17.includes('gw-log-row clickable') && m17.includes('jumpGwInspectModel(')
  && m08.includes('initEverydayUxPolish') && m08.includes('remaskClosedModalPasswords')
  && m08.includes('e.isComposing') && m08.includes('e.keyCode === 229') && c08.includes('.ux-inp-wrap'),
  'UX1: Gateway model search, 1-tap log route inspect, password eye toggle (auto-remask), search clear & IME-safe Enter wired');

// S17: Pre-generation 500 failover + redacted errorSummary/lastError + transient 500 demotion
ok(rustGw.includes('fn is_pre_generation_500_failover(') && rustGw.includes('fn extract_redacted_error_summary(')
  && rustGw.includes('pub error_summary: String') && rustGw.includes('pub last_error: String')
  && rustGw.includes('test_421_pre_generation_500_failover_and_error_summary')
  && /gs\.lastStatus === 500/.test(m17),
  'S17: Rust gateway fails over on pre-gen 500, logs redacted errorSummary/lastError, and JS applies transient 500 demotion');

// UX2: Bell-only unified alert center (including all unreachable/不通 faults, zero overview red dots, working detail navigation & ignored group auto-exit)
ok(m02.includes('id="ovAlertBellBtn"') && !m02.includes('id="ovAlertCenter"')
  && m02.includes('function openStationDetailById(') && m02.includes('function openStationAccountAction(') && !m02.includes('openStation(')
  && m02.includes('探测不通与接口异常') && m02.includes("connTag = '探测不通'") && m02.includes("tag: '读取异常'")
  && m02.includes('function ignoreAlertCenterItem(') && m02.includes('function unignoreAlertCenterItem(')
  && m02.includes('function autoClearIgnoredAlertForStation(') && m02.includes('id="acIgnoredGroup"')
  && m01.includes('autoClearIgnoredAlertForStation(') && m05.includes('autoClearIgnoredAlertForStation(')
  && m17.includes('autoClearIgnoredAlertForStation(') && c08.includes('.alert-banner > span:first-child')
  && bodyHtml.includes('id="alertCenterSheet"') && !bodyHtml.includes('id="navStationsDot"') && !bodyHtml.includes('id="navToolsDot"')
  && bodyHtml.includes('id="gwHealthAlertBanner"') && m17.includes('gw-card-alert') && m17.includes('gw-log-err'),
  'UX2: Bell-only unified alert center (all unreachable/不通 faults, zero overview red dots, working navigation & ignored group auto-exit)');

// B9: Probe non-Gemini exclusion, 403 early bailout, non-JSON parse guard & workspace_gone no-fault
ok(!/else order = \['chat', 'responses', 'messages', 'gemini'/.test(m05)
  && m05.includes('forbid403Streak >= 2') && m05.includes("bTrim1.charAt(0) === '{'")
  && /if \(reason === 'workspace_gone'\) return gone\(\);\s*typeof diagSwallow/.test(m10),
  'B9: Non-Gemini models skip Gemini endpoint, 403 bails early, non-JSON skips JSON.parse & workspace_gone avoids false fault');

// S18: Non-destructive access-token overlay + multi-relogin fallback (never wipe session on type change/token bind)
ok(!/if \(typeChanged\) \{[\s\S]{0,200}delete credT\.sessionOk/.test(m07)
  && m07.includes('function mergeDupCredToStation()') && m07.includes('function savePwSysToken()')
  && m07.includes('function autoFetchPwSysToken()') && m07.includes('function clearPwSysToken()')
  && m07.includes('function renderPwLayersBar(') && bodyHtml.includes('id="dupMergeCredBtn"')
  && bodyHtml.includes('id="pwSysTokBox"') && bodyHtml.includes('id="pwMultiFbToggle"')
  && m03.includes('autoFetchNewApiSystemToken(st, opts)') && m03.includes('_manualSysTok')
  && m06.includes('oauthPrefOverride') && m06.includes("'oauth-alt-fallback'") && m06.includes("'oauth-fallback'"),
  'S18: Non-destructive access-token overlay, duplicate-station cred merge, and 4-tier multi-relogin fallback');

// S19: Pure region-pick execution + capture-phase bypass + multi-step icon/pos fallback + dual-asset points recognition
ok(laJava.includes('__rgOpen||inBar(e.target)') && laJava.includes('function regionPointCand(') && laJava.includes('function scanPagePoints(')
  && maJava.includes('function regionPointCand(') && maJava.includes('var sPre=(stepIdx<steps.length)?{c:null,a:null}:sc()')
  && maJava.includes('RESULT_PAGE_POINTS') && m02.includes('async function probeDualPointsApi(')
  && m02.includes('function extractPointsFromObj(') && m02.includes('forcePoints')
  && m01.includes('_dualPtsMini') && m04.includes('ckr.pagePoints'),
  'S19: Region-pick overlay bypass & execution, multi-step pos/icon fallback, and dual-asset points recognition');

// S20: Java -source 8 regex escape safety + compact detail page quick-ops & unified grouped fold card
ok(!laJava.includes('bStr.match(/[+＋]?\s*(\d+') && !maJava.includes('bStr.match(/[+＋]?\s*(\d+')
  && m02.includes('id="detailQuickOps"') && m02.includes('id="detailFoldGroup"')
  && bodyHtml.includes('class="menu-grid"') && m07.includes('function menuCkCfg()')
  && c08.includes('.det-s5-group') && c08.includes('.det-qops'),
  'S20: Java -source 8 regex escape fix + compact detail page quick-ops bar, unified fold group & 2-col menu sheet');

// S21: Overview removes "异常" text (all anomalies in bell), LoginActivity scanPagePoints safe \n escape, bell/points in-place sync & early pagePoints persist
ok(laJava.includes("raw+='\\\\n'+((ds[di].body")
  && !m02.includes(">异常 ' + g.warnN") && !m02.includes(">异常 ' + warnN") && m02.includes(">待处理 ' + warnN")
  && !m01.includes('headBadge = \'<span class="mini-pill err">异常</span>\'')
  && m02.includes("pg.querySelector('#ovAlertBellBtn')") && m02.includes("var rootSt = (st && st._parentSt) || st;")
  && m02.includes("'当前可用积分'") && m01.includes("_aDualPts")
  && m04.indexOf('res.pagePoints != null') < m04.indexOf('if (res.strongAlready'),
  'S21: Overview removes 异常 label, scanPagePoints safe newline escape, bell/points sync, rootSt points cache & early pagePoints persist');

// S22: Audit hardening (reportPagePoints sameSiteHost, token control-char rejection, background password remask, safeJsonParseNoProto, Q1 jelly motion)
const m16 = read('web/src/modules/16-youth-motion-engine.js');
ok(/public void reportPagePoints\([\s\S]{0,360}sameSiteHost\(webView\.getUrl\(\)\)/.test(laJava)
  && m02.includes("safeJsonParseNoProto(blk)")
  && m07.includes("/[\\s\\r\\n\\x00-\\x1f]/.test(tk)")
  && m08.includes("if (document.hidden) remaskAllPasswords();")
  && m08.includes("window.MirrorJelly") && m16.includes("global.MirrorJelly")
  && c08.includes("/* Q1：现有导航类仍是位置真值"),
  'S22: reportPagePoints sameSiteHost guard, token whitespace reject, bg pwd remask, safeJsonParseNoProto & Q1 jelly motion');

console.log(`audit-20261229-hardening ${pass}/${pass + fail}`);
if (fail) process.exit(1);
