import { readFileSync, existsSync } from 'node:fs';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dir = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dir, '../..');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');

let pass = 0, fail = 0;
function check(cond, msg) {
  if (cond) { pass++; }
  else { fail++; console.error('FAIL:', msg); }
}

const m00 = read('web/src/modules/00-rust-core-runtime.js');
const m01 = read('web/src/modules/01-core-bridge-state.js');
const m02 = read('web/src/modules/02-views-render.js');
const m03 = read('web/src/modules/03-adapters-refresh.js');
const m04 = read('web/src/modules/04-checkin-engine.js');
const m06 = read('web/src/modules/06-relogin-daily.js');
const m07 = read('web/src/modules/07-station-modals-accounts.js');
const m09 = read('web/src/modules/09-native-ops-backup.js');
const m17 = read('web/src/modules/17-local-gateway.js');
const m18 = read('web/src/modules/18-demo-motion.js');
const m20 = read('web/src/modules/20-checkin-plugins.js');
const m22 = read('web/src/modules/22-account-desk.js');
const bodyHtml = read('web/src/body.html');
const css06 = read('web/src/styles/06-demo-motion.css');
const css08 = read('web/src/styles/08-consistency.css');
const bgRs = read('rust-core/src/bg_engine.rs');
const spRs = read('rust-core/src/stationpack.rs');
const gwRs = readRustGatewaySource();
const httpRs = read('rust-core/src/http.rs');
const wdRs = read('rust-core/src/webdav.rs');
const mainJava = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const kitJava = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const dbJava = read('native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java');
const ctsJava = read('native-patch/src/com/adcc/relaypreview/ContinuousTaskService.java');

// ==== Batch 1: Check-in ====
const guardFnIdx = m04.indexOf('async function ckResolveGuardEvidence');
const guardFnBody = m04.slice(guardFnIdx, guardFnIdx + 1200);
check(guardFnIdx > 0 && !/if \(fam === 'generic'\)\s*\{[^}]*return null;/.test(guardFnBody),
  'F-01: ckResolveGuardEvidence must not return null on fam===generic');
check(m04.includes("var evidence = (await ckResolveGuardEvidence(st)) || { state: 'unknown', source: 'none' };"),
  'F-01: ckGuardGate defensively normalizes evidence');
check(m04.includes("var evUni = (await ckResolveGuardEvidence(st)) || { state: 'unknown', source: 'none' };") && m04.includes('idempotentDaily: !!((typeof isVisitCk'),
  'F-02: verifyUnconfirmedCheckin delegates to unified ckResolveGuardEvidence + 30m TTL');
check(m04.includes('/^\\$\\{origin\\}/i.test(rawApiT)') && m04.includes('var expandedOriginU = rawU.replace(/\\$\\{origin\\}/gi'),
  'F-03: ${origin} ckApi URL preserved & expanded before prelimSameOrg');
check(bgRs.includes('code == 400 || code == 409 || code == 422') && bgRs.includes('ck_api_reward: Option<f64>'),
  'F-04 & F-14: bg_engine preserves guard on 409/200-unconfirmed and captures API reward');
check(kitJava.includes('!"relogin_bg_done".equals(bgReasonCode)'),
  'F-05: relogin_bg_done excluded from reloginCkN++ catch-up loop');
check(kitJava.includes('double rewardScale = 1.0;') && kitJava.includes('boolean spApiPreempt = false;'),
  'F-06: mergeBgStationPackApi scales reward and preempts st.ckApi');
check(m20.includes('viaStatus: true') && m20.includes('host.onBeforeClaim'),
  'F-07 JS: variants marks guard only before claim and marks viaStatus');
check(spRs.includes('pack["match"]["origins"].as_object()') && spRs.includes('let has_continue = !is_last'),
  'F-07 Rust: stationpack supports object match.origins & multi-step continueWhen');
check(bgRs.includes('for ep in ["/api/check_in/stats", "/api/user/info"]'),
  'F-08: VoAPI precheck probes /api/check_in/stats first');
check(m01.includes('delete cr.ckPrecheckUnknownBlockedAt;') && m01.includes("'banned', 'banReason'"),
  'F-09 & F-16: ckClearSubmitGuard clears ckPrecheckUnknownBlockedAt and ACCT_FIELDS has banned');
check(bgRs.includes('if ctx.req.gen_style == "chatgpt2api" && !has_ck_api') && bgRs.includes('"can_claim_false"'),
  'F-10: chatgpt2api yields to custom ckApi and respects can_claim=false');
check(kitJava.includes('"relogin_bg_proxy".equals(skippedReason)'),
  'F-12: mergeBgReloginExec checks relogin_bg_proxy');
check(m09.includes('{ forcePoints: true }') && dbJava.includes('up.optJSONArray("deltaLedger")'),
  'F-16: consumeNativeBgUpdates passes forcePoints and MirrorDbHelper sums deltaLedger');

// ==== Batch 2: Login & Session ====
check(m01.includes('var keepRefreshOnClean = !isPeer && !opts.isLogout && !opts.clearOAuth && !opts.cleanLogin'),
  'L-P0-1: prepareCleanWebLogin disables keepRefreshOnClean for peers/cleanLogin');
check(m06.includes("var rt = usingPending ? String(cInitRt.webRefreshPending) : (cInitRt.webRefresh ? String(cInitRt.webRefresh) : '');"),
  'L-P0-2: trySub2TokenRefresh prefers stored webRefresh over stale WebView localStorage');
check(mainJava.includes('out.put("githubTs", githubTs);') && mainJava.includes('out.put("linuxdoTs", linuxdoTs);'),
  'L-P1-1: getOAuthCookieStatusJson emits githubTs/linuxdoTs/ts');
check(mainJava.includes('if (BgPageActExecutor.isOriginExecuting(normOrigin) || BgReloginExecutor.isOriginExecuting(normOrigin)) return false;'),
  'L-P1-2: prepareBlankOriginForAcct guards against concurrent bg execution');
check(!m01.includes('if (status && !hasSaved && !status.githubLive && !status.linuxdoLive) return true;'),
  'L-P1-3: restoreOAuthCookieSnapshot does not short-circuit shared-pool/Google fallback');
check(m01.includes('var isTransientBlk = /^(waf|challenge|timeout|net-error|verify|queue_full|queue_timeout|session_switched)$/.test(blkReason);'),
  'L-P1-4: resolveAcctLoginView distinguishes transient reloginBlock from expired');
check(m03.includes('var _probeAuthRejected =') && m03.includes('!(freshUser && freshUser.id !== undefined'),
  'L-P1-5: applyWebLoginResult preserves freshUser.id & res.verified');
check(mainJava.includes('boolean blankPending = sp.contains("ckblank|" + origin + "|" + acctKey);') && mainJava.includes('L-P1-6:'),
  'L-P1-6: mergeAcctSetCookies respects ckblank & error path persists setCookies');

// ==== Batch 3: Gateway ====
check(gwRs.includes('struct ClientWriteProbe') && gwRs.includes('final_stream_status = if stream_ok { status } else if client_aborted_after_head { 499 } else { 502 }'),
  'G-P0-1: ClientWriteProbe prevents healthy upstream breaker poisoning & charges client abort');
check(gwRs.includes('let img_toks = g.res_toks;') && gwRs.includes('let settle_toks = if total_toks > 0 { total_toks } else { g.res_toks };'),
  'G-P0-2: no-usage responses settle at least g.res_toks');
check(gwRs.includes('LIVE_VERIFIED_MAP.remove(&live_verified_key(st_id, acct_id, model))') && m17.includes('if (!prevH || (effTs > prevHAt))'),
  'G-P1-1: LIVE_VERIFIED_MAP purged on 401/404 and JS enforces effTs > prevHAt');
check(ctsJava.includes('releaseWakeLockOnlyLocked(!gatewayKeepAlive)'),
  'G-P1-3: ContinuousTaskService keeps WifiLock for active LAN gateway');
check(bodyHtml.includes('id="fKnownPrice"') && bodyHtml.includes('id="fGwPriorityWeight"') && m07.includes("document.getElementById('fKnownPrice')"),
  'G-P1-4: UI inputs for knownPricePer1k and gwPriorityWeight wired');
check(m22.includes("callNativeGateway('gateway_dry_run_route'"),
  'G-P1-5: inspectRoute uses Rust gateway_dry_run_route with enhanced fallback');
check(gwRs.includes('fn resolve_image_candidates(cfg: &RuntimeConfig, requested_model: &str, client: Option<&GatewayClientRule>)') && gwRs.includes('format!("{}/v1", base_raw)'),
  'G-P1-6 & G-P1-7: image auto respects client allowlist and normalizes /v1');
check(gwRs.includes('async fn next_batch_with_keepalive') && gwRs.includes('in_reasoning_block'),
  'G-P1-8 & G-P1-9: SSE translators emit keepalive & split Anthropic reasoning/content blocks');
check(httpRs.includes('list.iter().any(|sa| is_disallowed_ip(sa.ip()))'),
  'G-P1-10/FB-01: check_proxy_dns_ssrf fails closed & rejects when any resolved IP is disallowed');
check(bodyHtml.includes('onclick="resetGwTlsCert()"') && m17.includes('async function resetGwTlsCert()'),
  'G-P1-11: LAN TLS reset cert button wired');
check(m17.includes("if (gwAnRange === 'all' || (!hasScopedSt && gwAnRange === 'today'))") && !m17.includes("if (range === 'all'"),
  'G-P1-12: analytics uses gwAnRange (no ReferenceError blocking openGatewaySheet)');
check(bodyHtml.includes('id="gatewayView"') && bodyHtml.includes('id="gwQuickChatOverlay"') && !bodyHtml.includes('id="chatView"'),
  '3-Tab Arch: heavy chatView retired and replaced by first-class #gatewayView + lightweight quick-chat');
const searchRs = read('rust-core/src/search.rs');
check(searchRs.includes('image.so.com/j?q=') && searchRs.includes('pic.sogou.com/pics?query=') && searchRs.includes('parse_sogou_initial_state') && searchRs.includes('.replace("表情包", " ")') && mainJava.includes('runWebViewImageSearchFallbackSync'),
  'Search: 4-engine resilient image search (Bing dual-host + 360 JSON + Sogou SSR + Wikimedia + WebView fallback) & diagnostics');
check(gwRs.includes('X-Mirror-Self-Test: 1') && gwRs.includes('let self_test_early_ok =') && gwRs.includes('is_self_test_meta_probe'),
  'Gateway self-test: early first-token close logs 200 (not 499 client-abort) and meta probes do not inflate request counters');

// ==== Batch 4: Smoothness & Subsystems ====
check(dbJava.includes('SELECT value FROM kv_settings WHERE key = ?') && !dbJava.includes('SELECT val FROM kv_settings'),
  'S-P0-1: MirrorDbHelper uses column value instead of val');
check(dbJava.includes('GROUP BY session_id') && dbJava.includes('ORDER BY session_id ASC, seq DESC'),
  'S-P0-1: MirrorDbHelper batches chat_messages query instead of N+1');
check(kitJava.includes('private static final ThreadPoolExecutor HAPTIC_EXEC'),
  'S-P1: MirrorNativeKit isolates haptic on dedicated HAPTIC_EXEC');
check(css06.includes('body.tab-gateway .jz-blob') && css06.includes('body.tab-gateway #ovLiveHero .ym-mesh-blob'),
  'S-P0-3: jz-blob & ovLiveHero paused on non-overview tabs');
check(m18.includes('idleSleep') && m18.includes('safeBottomH'),
  'S-P0-3: jzBubbles clips above liquidTabbar and sleeps when idle');
check(css08.includes('html.lens-ok.lens-svg-opt:not(.fx-simple)') && !/html\.lens-ok:not\(\.fx-simple\) #liquidTabbar\.dock-scrubbing \.tab-liquid-pill \{\s*backdrop-filter: url\(#liquidPillLens\)/.test(css08),
  'S-P0-4: expensive SVG liquidPillLens gated off mobile scrubbing hot path');
check(m02.indexOf('var moreOpen =') < m02.indexOf('if (moreOpen && (st.webLogin'),
  'S-P0-5: moreOpen declared before read and skips collapsed rowsMore');
check(!existsSync(resolve(root, 'web/src/modules/11-chat-connectors-files.js')),
  'S-P0-6: legacy 11-chat workstation retired (Plan B)');
check(m17.includes('_gwModelSearchTimer') && m03.includes('_sensHeadersCache'),
  'S-P0-7: gateway model search debounced and native sensitive headers cached');
check(wdRs.includes('"encrypted": was_encrypted') && m09.includes('if (trustedEncrypted) {') && m09.includes('var wdEncrypted = !!(res.encrypted || parsed.vaultStageId);'),
  'O-P0-1: encrypted backup restore with 0 passwords preserves tokens/cookies/proxies/headers');
check(m02.includes("dmBodyN.hasAttribute('data-lazy')"),
  'O-P1-1: syncDetailInPlace preserves data-lazy on collapsed #detailMore');
check(m01.includes('JSON.stringify(mirrorUiCustom)') && m01.includes("tb.querySelector('.tool-grid-2x2')"),
  'O-P1-2: tools grid pin/hide/reset takes effect live without restart');
check(read('web/src/modules/02-views-render.js').includes('id="ovCommunityBtn"'),
  'O-P1-3: high-frequency community entry mounted in overview topbar');
check(m02.includes('g.sum * _tokScale') && m02.includes('ledgerAmt = ledgerAmt * Number(c.rate)'),
  'O-P1-4: spend ledger converts CNY rate and scales TOKENS by TOKENS_PER_USD');
check(m00.includes("'jz_ui_custom_v1'"),
  'P2: v4.2.1 settings persisted in SQLite KV_KEYS');

console.log(`fullaudit-5dir-20261230: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
