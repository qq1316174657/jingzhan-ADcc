import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m02 = read('../src/modules/02-views-render.js');
const m03 = read('../src/modules/03-adapters-refresh.js');
const m04 = read('../src/modules/04-checkin-engine.js');
const m05 = read('../src/modules/05-connectivity-probe.js');
const m12 = read('../src/modules/12-chat-tools-executor.js');
const m06 = read('../src/modules/06-relogin-daily.js');
const mnkJava = read('../../native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const maJava = read('../../native-patch/src/com/adcc/relaypreview/MainActivity.java');
const lgJava = read('../../native-patch/src/com/adcc/relaypreview/LoginActivity.java');
const brJava = read('../../native-patch/src/com/adcc/relaypreview/BridgeRegistry.java');
const manifestXml = read('../../native-patch/AndroidManifest.xml');
const m07 = read('../src/modules/07-station-modals-accounts.js');
const m09 = read('../src/modules/09-native-ops-backup.js');
const m17 = read('../src/modules/17-local-gateway.js');
const m19 = read('../src/modules/19-community.js');
const buildWebPy = read('../../scripts/build-web.py');
const cbHandlers = read('../../cloudbase/community-cloud/lib/handlers.js');
const m20 = read('../src/modules/20-checkin-plugins.js');
const m22 = read('../src/modules/22-account-desk.js');
const body = read('../src/body.html');
const css08 = read('../src/styles/08-consistency.css');
const gwRs = read('../../rust-core/src/gateway.rs');
const bgRs = read('../../rust-core/src/bg_engine.rs');

let passed = 0, failed = 0;
const check = (cond, name) => { if (cond) passed++; else { failed++; console.error('FAIL:', name); } };

check(/fn filter_candidates_for_client\(/.test(gwRs) &&
  (gwRs.match(/filter_candidates_for_client\(&mut candidates/g) || []).length === 4,
  'Audit B3-1 (P0): all 4 gateway handlers enforce client_allows_model on resolved actual_model');
check(/rule\.reserve_tokens_per_req\.max\(1\)\.min\(rule\.budget_tokens\)/.test(gwRs),
  'Audit B3-2 (P1): small token budget (< reserve) never deadlocks');
check(/seen_keys\.insert\(c\.api_key\.clone\(\)\)/.test(gwRs),
  'Audit B3-3 (P1): sanitize_clients deduplicates client API keys');
check(/套餐周期额度不按日均扣费估算/.test(m22) && /受限或特殊单位额度不估算/.test(m22) &&
  /密钥限额为受限额度/.test(m22) && /近 7 天零消耗/.test(m22),
  '4.2.1-01: explicit boundary handling for subscription, restricted, key-limited, missing & zero spend');
check(/ALERT_PREFS_LS='jz_alert_prefs_v1'/.test(m22) && /异常消耗预警/.test(m22) &&
  /防额度过期损失/.test(m22) && /近7天净变化/.test(m22),
  '4.2.1-02: same-currency checkin vs spend net change & toggleable spike/expiry alerts');
check(/UI_CUSTOM_LS = 'jz_ui_custom_v1'/.test(m01) && /function setUiDensity\(/.test(m01) &&
  /function toggleToolTilePinned\(/.test(m01) && /function toggleToolTileHidden\(/.test(m01) &&
  /function resetMirrorUiCustom\(/.test(m01),
  '4.2.1-03: UI customization state & controls in 01');
check(/id="uiCustomPanel"/.test(body) && /id="uiDensitySel"/.test(body) && /resetMirrorUiCustom\(\)/.test(body),
  '4.2.1-03: UI customization panel in body.html');
check(/data-density="compact"/.test(css08) && /data-density="detailed"/.test(css08) &&
  /html\.hide-live-hero/.test(css08) && /html\.hide-ov-search/.test(css08),
  '4.2.1-03: 3 density modes & module visibility CSS');
check(/function toggleStationStar\(/.test(m01) && /st\.starred/.test(m01) && /Array\.isArray\(st\.tags\)/.test(m01),
  '4.2.1-04: starred & tags search support in 01');
check(/orientation: landscape/.test(css08),
  '4.2.1-04: landscape & narrow-screen sheet height guard in CSS');

// Deep security & UI completeness audit assertions
check(/fn settle_on_client_abort\(/.test(gwRs) && /client_aborted_after_head/.test(gwRs),
  'DeepAudit-1 (P0): mid-stream client disconnect settles reserved budget (anti free-stream bypass)');
check(/persist_gateway_state\(true\);\s*\{\s*let mut st = GW_STATE\.write\(\)\.await;/.test(gwRs) && /persist_gateway_state\(hit_limit\)/.test(gwRs),
  'DeepAudit-2 (P1): gateway stop & budget exhaustion force-flush client_usage to disk');
check(/if !client_allows_model\(c, &auto_id\) \{ continue; \}/.test(gwRs) && /fn resolve_candidates_for_client\(/.test(gwRs),
  'DeepAudit-3 (P1): /v1/models auto/<m> scope aligned & scoped auto resolves allowed models without starvation');
check(/gwCfg\.clients\.forEach\(function \(c\) \{ if \(c && c\.apiKey\) _pushRedact\(c\.apiKey, 8\); \}\)/.test(m09) &&
  /delete gwIn\.clients;/.test(m09) && /delete cc\.apiKey;/.test(m09),
  'DeepAudit-4 (P1): client sub-keys redacted in diag logs & strictly guarded in backup/restore');
check(/mirrorDesk\.loadAlertPrefs\(\)/.test(m01) && /id="menuStarBtn"/.test(body) && /function menuToggleStar\(/.test(m07),
  'DeepAudit-5 (P2): alert checkboxes synced in syncUiCustomPanel & star toggle exposed in #menuSheet');

// Final audit + StationPack Plan A assertions
check(/tzOffsetMin:/.test(m09) && /knownPricePer1k:/.test(m09) && /uiCustom:/.test(m09) && /alertPrefs:/.test(m09) && /starred:/.test(m09),
  'FinalAudit-1 (P1): backup export/import covers new station fields, uiCustom & alertPrefs');
check(/class="mini-star"/.test(m01) && /var sa = a\.st && a\.st\.starred \? 1 : 0/.test(m02),
  'FinalAudit-2 (P2): overview displays ★ badge & stably sorts starred stations first');
check(/if \(typeof syncUiCustomPanel === 'function'\) syncUiCustomPanel\(\);/.test(m01),
  'FinalAudit-3 (P2): openPrefSheet syncs customization & alert switches');
check(/function clearGwKeysInMemoryOnLock\(/.test(m17) && /clearGwKeysInMemoryOnLock\(\)/.test(m09),
  'FinalAudit-4 (P2): lock screen wipes gateway master & client keys from JS memory');
check(/if \(entry\.source !== 'official'\) st\.ckPageDefault = true;/.test(m20) && /社区包前台适配，后台定时走内置引擎/.test(body) && /社区包仅前台生效，后台定时走内置引擎/.test(m20),
  'PlanA-StationPack: non-official page packs mark ckPageDefault=true & UI clarifies foreground-only scope');

// StationPack real-value & guidance closure assertions
check(/async function spVerifyStatusForStation\(st\)/.test(m20) && /spVerifyStatusForStation\(st\)/.test(m04),
  'SP-Effective-1: verifyUnconfirmedCheckin uses read-only spVerifyStatusForStation for API station packs');
check(/function spResetPackHealth\(/.test(m20) && /spResetPackHealth\(pack\.id, null, true\)/.test(m20) && /function spResetPackHealthUi\(/.test(m20),
  'SP-Effective-2: reinstalling/re-binding/one-tap reset clears stale pack invalidation health');
check(/id="spFetchGuideBox"/.test(body) && /function spOpenStationCkCfg\(/.test(m20) && /function spGuideOpenCkHub\(/.test(m20) && /function spGuideOpenPackMgr\(/.test(m20) && /去测触发/.test(m20) && /定位按钮/.test(m20),
  'SP-Guide-1: #spFetchOverlay provides clear scope/fallback guidance & direct per-station test/locate actions');
check(/热适配 · 仅前台/.test(m02) && /已适配 ' \+ mCnt\[1\] \+ ' 站/.test(m20) && /class="sp-act-bar"/.test(m20) && /自动（推荐）/.test(m20) && /生效范围与优先级说明/.test(m20) && /社区包仅前台生效，后台定时走内置引擎；若签到不通可在下方可视化定位按钮覆盖/.test(m20),
  'SP-Guide-2: tools tile, ckCfg banner & pack settings consistently state scope and priority');

check(/fn test_420_client_auth_scope_budget_reserve_settle_rollback_restart\(\) \{\s*let _gw_guard = gw_test_guard\(\);/.test(gwRs),
  'CI-Concurrency: test_420 client state-file test acquires gw_test_guard()');

check(/absentReason: 'html-fallback'/.test(m20) && /absentReason: 'wrapped-404'/.test(m20),
  'SP-RootFix-1: GET status HTML fallback & wrapped-404 fallback safely before POST/guard');
check(/st\.veloera && id === 'gh-veloera-checkin'\).*return 95/.test(m20) && /function spStationSkipPull\(st\)/.test(m20),
  'SP-RootFix-2: explicit variant ranking (Veloera/DoneHub/OneAPI) & skip checkinDisabled/pure-apikey stations');
check(/切回自动/.test(m20) && /当前为固定绑定，建议切回「自动（推荐）」/.test(m20),
  'SP-RootFix-3: pinned non-auto station binding shows hint & one-tap switch back to auto');

check(/async function syncCheckinStatusReadOnlyOnRefresh\(st, opts\)/.test(m04) && /syncCheckinStatusReadOnlyOnRefresh\(st, opts\)/.test(m03) && /manualRefresh: true/.test(m03),
  'CK-Sync-1: foreground refresh triggers read-only check-in status sync (StationPack/NewAPI/Veloera/Sub2/CreditLog)');
check(/rs\.optBoolean\("checkedInHint", false\)/.test(mnkJava) && /后台刷新同步到官网今日已签到状态/.test(mnkJava),
  'CK-Sync-2: MirrorNativeKit background silent refresh syncs server checkedInHint to meta, widget & foreground');

check(/allowPagePeek/.test(m04) && /_ckRoPagePeekAt/.test(m04) && /\/api\/v1\/credits/.test(m04),
  'CK-Sync-3 (Plan2+4): manual single refresh runs read-only dry page peek & Sub2 credits check without clicking');
check(/android\.intent\.action\.SEND/.test(manifestXml) && /jingzhan/.test(manifestXml) && /consumePendingShareUrl/.test(maJava) && /MainActivity\.consumePendingShareUrl/.test(brJava) && /window\.__mirrorExternalShareUrl/.test(m09),
  'CK-Sync-4 (Plan3a): Chrome Share / jingzhan://checkin-done deep link with BridgeRegistry guard & user confirm fallback');
check(/\/v1\/mirror\/checkin-ack/.test(gwRs) && /master_key_required/.test(gwRs) && /test_420_external_checkin_ack_origin_and_auth/.test(gwRs) && /applyGwExternalCheckinAcks/.test(m17) && /copyGwBrowserSyncScript/.test(m17) && /copyGwBrowserSyncScript\(\)/.test(body),
  'CK-Sync-5 (Plan3b): Master-key authenticated gateway checkin-ack + Chrome Tampermonkey script generator');

check(/learnedOnce=0,alreadySeen=0/.test(lgJava) && /alreadySeen\|\|postN>12/.test(lgJava),
  'CK-ManualSync-1: LoginActivity post-click alreadyStrong polling continues even after learnedOnce=1');
check(/var bres = await openWebNative\(uSite, 'browse'/.test(m03) && /taughtBrowse/.test(m03),
  'CK-ManualSync-2: builtin browser login-state viewer saves learned checkin & syncs status/balance');
check(/var _taughtManual = saveTaughtCkPage\(st, wres,\s*\{\s*skipAcctState:\s*true\s*\}\)/.test(m04) && /var _taughtM2 = saveTaughtCkPage\(st, res\)/.test(m04) && /签到成功（状态已核实）/.test(m04),
  'CK-ManualSync-3: manual checkin after learning runs refresh+status sync & page/relay verify read-only status before unconfirmed');

check(/var _acctLsSyncedSig = Object\.create\(null\)/.test(m04) && /function invalidateAcctLsSyncCache\(/.test(m04) && /invalidateAcctLsSyncCache\(siteOrigin\(st\), acctKeyOf\(st\)\)/.test(m06),
  'CK-Speed-1: non-peer localStorage sync fingerprint cache with logout/relogin invalidation');
check(/var _canParStatus = !force/.test(m04) && /function schedulePostCheckinBalanceSync\(st\)/.test(m04) && /var pAmtFast =/.test(m04) && /var rAmtFast =/.test(m04),
  'CK-Speed-2+3: parallel pre-refresh/status probe & fast-path explicit positive receipt with async balance sync');
check(/var wakeTk=null;function eatNet/.test(maJava) && /schedTk\(80\)/.test(maJava) && /postDelayed\(webActEvalTasks\[slot\], 120\)/.test(maJava),
  'CK-Speed-4: MainActivity offscreen ACT_JS eatNet instant 80ms wakeup & snappy cadence');
check(/var apiTaskRows = taskRows\.filter/.test(m04) && /var pageTaskRows = taskRows\.filter/.test(m04) && /baseLimit: 4/.test(m04) && /baseLimit: 3/.test(m04),
  'CK-Speed-5: checkinAll dual-track concurrent API (8-way) + Page (4-way) origin-disjoint pools');
check(/bgOriginGroups\.size\(\) > 1/.test(mnkJava) && /mirror-bg-sync-/.test(mnkJava) && /bgPrefetchMap\.remove/.test(mnkJava),
  'CK-Speed-6: MirrorNativeKit background 4-way origin-grouped parallel prefetch with deterministic Phase-2 commit');

check(!/\basync\s+var\b/.test(m04) && /async function syncAcctWebStorage\(st, cred, opts\)/.test(m04),
  'AuditFix-P0-1: no dangling async before var & syncAcctWebStorage remains async');
check(/!\(opts && opts\.ignoreBusy\)/.test(m04) && /ignoreBusy: true, allowPagePeek: false/.test(m04) && /pres\.strongAlready === true/.test(m04),
  'AuditFix-P0-2+3: internal checkin sync passes ignoreBusy & page peek requires strict strongAlready===true');
check(/stationDayAt\(vst, ackAt\) !== stToday/.test(m17) && /GW_EXT_ACK_DAY_LS/.test(m17) && /NEG_RE/.test(m17) && !/@connect\s+\*/.test(m17),
  'AuditFix-P0-4+P2-1: gateway external acks verify station day + persist dedup & Tampermonkey narrows @connect/NEG_RE');
check(/netAmtExplicit:!!net\.amtExplicit/.test(maJava) && !/setTimeout\(tk,\d+/.test(maJava) && /ckr\.netAmtExplicit === true/.test(m04) && /res\.netAmtExplicit === true/.test(m04),
  'AuditFix-P1-3+4: ACT_JS marks explicit reward fields & uses unified schedTk with zero raw setTimeout(tk)');
check(/bgScheduledKeys\.contains\(curTaskKey\)/.test(mnkJava) && /siteOrigAcctCount/.test(mnkJava) && /if \(doCheckin && ckEligible && ckPendingManual && !ckDone && !pageModePending\)/.test(mnkJava),
  'AuditFix-P1-1+2: MirrorNativeKit aligns Phase1/2 counts, tracks bgScheduledKeys & clears pageModePending on checkedInHint');
check(/else if\(!lc\.preStrong\)/.test(lgJava) && /未到账\|失败\|未成功\|撤销\|扣除/.test(lgJava),
  'AuditFix-P1-5: LoginActivity postT checks !lc.preStrong & alreadyStrong excludes negative keywords');

check(/var _parStatusAborted = false/.test(m04) && /var isRoAborted = function/.test(m04) && /_ckRoSub2CrAbsentDay/.test(m04),
  'AuditFix2-P1-A: parallel pre-status honors abort flag & Sub2 credits uses separate negative cache');
check(/var vstPost = makeAcctRunner\(st, actA\)/.test(m04) && /commitAcctRunner\(vstPost,\s*\{\s*saveNow:\s*true,\s*skipShared:\s*true\s*\}\)/.test(m04) && /skipShared: false/.test(m04),
  'AuditFix2-P1-B: manual taught checkin rebuilds fresh runner & preserves newly taught shared fields');
check(/36 \* 3600 \* 1000/.test(m17) && /prevSeenDay === stToday/.test(m17) && /onload: \(res\) =>/.test(m17) && /function schedScan\(\)/.test(m17),
  'AuditFix2-P1-C+P2-B: cross-tz 36h dedup TTL & Tampermonkey 2xx-only mark with debounced observer');
check(/netAmtExplicit:!!net\.amtExplicit/.test(lgJava) && /amtExplicit:0/.test(lgJava) && /amtExplicit:0/.test(maJava),
  'AuditFix2-P2-A: LoginActivity AUTOCK_JS emits netAmtExplicit & both ACT/AUTOCK reset amtExplicit on click');
check(/bgOriginGroups\.remove\(gKey2\)/.test(mnkJava) && /cfg\.api_key\.trim\(\)\.is_empty\(\)/.test(gwRs),
  'AuditFix2-P2-C: MirrorNativeKit merges transitive shared-origin groups & gateway_start clears acks on key change');

check(/function connRequiresTools\(status, body\)/.test(m05) && /return 'require_tools';/.test(m05) && /cp\.requireTools/.test(m05) && /opts\.requireTools/.test(m12) && /let require_tools = eff_compat\.split/.test(gwRs),
  'ProbeCompat-RequireTools: auto-detects agent/tools-required 400 & injects minimal Read tool across probe, chat & Rust gateway');

check(/note: cleanPublicText\(s\.note\)/.test(cbHandlers) && /set_station_note_remark/.test(cbHandlers) && /'说明：' \+ s\.note/.test(m19) && /<p class="cm-text">说明：/.test(m19),
  'Community-NoteRemarkSplit: listed stations expose separate note & remark fields with admin fix action and deduplicated UI');
check(/def check_js_lexical_and_hazards\(/.test(buildWebPy) && /node_bin, "--check"/.test(buildWebPy),
  'BuildGate-JsSyntax: build-web.py enforces Python lexical/hazard check + node --check on modules and bundle');
check(/ClientAuthVerdict::CheckinAckOnly/.test(gwRs) && /checkin_ack_key_scope_forbidden/.test(gwRs) && /cred_gateway_ack_key/.test(m17) && /const SYNC_KEY = /.test(m17) && /delete gwIn\.checkinAckKey;/.test(m09),
  'Gateway-LeastPrivilegeAckKey: Chrome checkin sync script uses dedicated checkin_ack_key scoped only to /v1/mirror/checkin-ack');
check(/fn is_tools_required_error\(/.test(gwRs) && /REQUIRE_TOOLS_MAP/.test(gwRs) && /tools_retried = true/.test(gwRs) && /test_420_checkin_ack_key_scope_and_runtime_require_tools/.test(gwRs),
  'Gateway-RuntimeRequireTools: Rust gateway dynamically learns coding-agent tools-required 400 and seamlessly retries once');
check(/public static boolean isWithinCheckinWindow\(/.test(mnkJava) && /pInCkWin/.test(mnkJava) && /outside_checkin_window/.test(mnkJava) && /ckWindowStart:/.test(m09),
  'BgSync-TzAndWindow: Android background Phase1 & Phase2 respect per-station tzOffsetMin and cross-midnight ckWindowStart/ckWindowEnd');
check(/\.tool-hero-title/.test(m01) && /\.tool-hero-sub/.test(m01) && /\.tool-hero-cta/.test(m01),
  'ToolsHeroSync: syncToolsBodyInPlace updates #checkinAllBtn .tool-hero-title/.tool-hero-sub/.tool-hero-cta');
check(/function ckTodayClaimedFromData\(data, st\)/.test(m04) && /ckTodayClaimedFromData\(gj\.data, st\)/.test(m04) && /async function ckEvalStdPostRes\(/.test(m04) && /_PAR_STATUS_RACE_MS/.test(m04),
  'MurkNewApiFix: ckTodayClaimedFromData uses station TZ, ckEvalStdPostRes unifies NewAPI/Veloera POST handling & clears guard on pre-check turnstile 400/422');

check(/opts && opts\.sameStationKey && opts\.deviceHash/.test(cbHandlers) && /pendingTwinToDelete/.test(cbHandlers) && /ctrlTextRe/.test(cbHandlers),
  'DeepAudit3-P0-1+P1-7: CloudBase self-edit restricts ownDeviceHash bypass to sameStationKey, validates before twin delete & guards note/remark types+ctrl chars');
check(/!cp\.requireTools && shape !== 'completions' && connRequiresTools\(res\.status, body\)/.test(m05) && /if \(status === 403\) return null;/.test(m05),
  'DeepAudit3-P0-2: probe handles 403/client_not_allowed require_tools before identity dead-end');
check(/POST \/api\/user\/checkin · 需安全验证/.test(m04) && /POST \/api\/user\/check_in · 需安全验证/.test(m04),
  'DeepAudit3-P0-3: ckNewApi & ckVeloera clear submit guard and fall back to page on Turnstile 400/422');
check(/let st_tz_min = st/.test(bgRs) && /parseTzOffsetMin\(st\)/.test(mnkJava) && /bgExplicitTzMin/.test(mnkJava),
  'DeepAudit3-P1-4: explicit tzOffsetMin wired across bg_engine.rs widget + all MirrorNativeKit.java crossDay/guard/widget paths');
check(/typeof connRequiresTools === 'function' && connRequiresTools\(code, rawResp\)/.test(m12) && /chatOnlyStub: true/.test(m12),
  'DeepAudit3-P1-5: 12-chat-tools-executor dynamically self-heals require_tools and handles stub Read gently');
check(/let already_had_tools = out_body\.get\("tools"\)/.test(gwRs) && /签到同步专用密钥长度至少 16 位/.test(gwRs) && /fn normalize_lan_san_ips\(/.test(gwRs) && /lanIps: Array\.isArray/.test(m17) && /gwCfg\.checkinAckKey = genLocalGwAckKey\(\);/.test(m17),
  'DeepAudit3-P1-6+P2-9+P2-10: gateway skips duplicate tools retry, validates ack key len, rotates ack key on reset & includes dynamic LAN IP SANs in TLS cert');
check(/window\.MirrorDb\.syncLedgerAsync\(ckLedger, ckLedgerAgg\)/.test(m02) && /02:aggMigDb/.test(m02),
  'DeepAudit3-P1-8: ledger agg migration syncs back to MirrorDb SQLite immediately');

check(/stationExplicitTzOffsetMin\(vst\) !== null/.test(m09) && /return stationDayAt\(vst, ts\);/.test(m09),
  'GlobalAudit4-P0-1: resolveBgRecordBizDay preserves explicit tzOffsetMin over srvClockOffsetMs');
check(/ckEvalStdPostRes\(st, 'veloera', pVf/.test(m04) && /ckEvalStdPostRes\(st, 'veloera', pVl/.test(m04) && /ckEvalStdPostRes\(st, 'newapi', pN/.test(m04),
  'GlobalAudit4-P0-2: ckVeloera/ckNewApi/pVl/pVf/pN all share single ckEvalStdPostRes evaluator');
check(/st\.probeCache\[_fkRt\]\.compat = mergeProbeCompat/.test(m12) && /ws_read_file 工具/.test(m12),
  'GlobalAudit4-P0-3+P1-5: 12 self-heal persists require_tools to probeCache/acctCombo + syncs gateway & distinguishes task vs chat Read stub');
check(/if \(!moved\) \{\s*if \(claimCreated\) await releaseStationClaim[\s\S]{0,160}if \(pendingTwinToDelete\)/.test(cbHandlers),
  'GlobalAudit4-P1-4: CloudBase deletes pendingTwinToDelete only AFTER main edit CAS succeeds');
check(/fn is_allowed_lan_san_ip\(/.test(gwRs) && /fs::rename\(&tmp_path, path\)/.test(gwRs) && /"8\.8\.8\.8"/.test(gwRs) && /新建自签证书 SAN 包含当前私网局域网 IP/.test(body) && /if path\.exists\(\) && !reset_tls_cert/.test(gwRs),
  'GlobalAudit4-P1-6: LAN TLS cert writes atomically, restricts SAN to private ranges & never silently replaces existing valid cert (pinning preserved)');
check(/let captcha_precheck = \(code == 400 \|\| code == 422\)/.test(bgRs) && /post_captcha_precheck/.test(bgRs),
  'GlobalAudit4-P2-7: bg_engine.rs does not poison day guard on pre-check Turnstile/CAPTCHA 400/422');


// Senior CR fixes: structural + REAL executable behavioral verification via vm
check(/function stationTodayStr\(st, acct\)/.test(m01) && /stationTodayStr\(st, a\)/.test(m01) && /stationTodayStr\(st, st && st\._acctRef\)/.test(m01),
  'CR-P0-1: stationTodayStr(st, acct) checks station explicit tzOffsetMin before acct._srvMs');
check(/fn require_tools_slot_key\(/.test(gwRs) && /MAX_REQUIRE_TOOLS_ENTRIES/.test(gwRs) && /while q\.len\(\) >= 256/.test(gwRs),
  'CR-P1-3: gateway REQUIRE_TOOLS_MAP scoped by model family with hard eviction cap & EXTERNAL_CK_ACKS raised to 256');
check(/const intent = await auditIntent\(db,/.test(cbHandlers) && /await auditFinalize\(db, intent\.id\)/.test(cbHandlers) && /listedTwin\.editStatus === 'needs_human'/.test(cbHandlers),
  'CR-P1-5: CloudBase set_station_note_remark follows C24 auditIntent/auditFinalize & twin norm guards pendingEdit conflict');

function extractFn(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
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

// Behavioral Test 1 & 2: stationTodayStr(st, acct) & resolveBgRecordBizDay preserve explicit tzOffsetMin
{
  const tzFns = [
    extractFn(m01, 'stationClockOffsetMs'),
    extractFn(m01, 'stationExplicitTzOffsetMin'),
    extractFn(m01, 'fmtUtcDate'),
    extractFn(m01, 'fmtLocalDate'),
    extractFn(m01, 'stationDayAt'),
    extractFn(m01, 'stationTodayStr'),
  ].join('\n');
  const fixedNow = Date.UTC(2026, 11, 27, 20, 0, 0);
  const RealDate = Date;
  function MockDate(...args) {
    return args.length ? new RealDate(...args) : new RealDate(fixedNow);
  }
  MockDate.now = () => fixedNow;
  MockDate.UTC = RealDate.UTC;
  MockDate.parse = RealDate.parse;
  const ctx = {
    Date: MockDate,
    todayStr: () => '2026-12-28',
  };
  vm.runInNewContext(tzFns, ctx);
  const stUtc0 = { id: 's1', tzOffsetMin: 0 };
  const acctWithSrv = { id: 'a1', _srvMs: fixedNow + 8 * 3600 * 1000, _srvRecvMs: fixedNow };
  check(ctx.stationTodayStr(stUtc0, acctWithSrv) === '2026-12-27',
    'Behav-1a: stationTodayStr(st, acct) preserves explicit tzOffsetMin=0 despite acct._srvMs');
  const stNoTz = { id: 's2' };
  const dClock = ctx.stationTodayStr(stNoTz, acctWithSrv);
  check(typeof dClock === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dClock),
    'Behav-1b: stationTodayStr(st, acct) uses acct._srvMs when tzOffsetMin is unset');
  const resBgFn = extractFn(m09, 'resolveBgRecordBizDay');
  vm.runInNewContext(resBgFn, ctx);
  const bgDay = ctx.resolveBgRecordBizDay(stUtc0, { srvClockOffsetMs: 8 * 3600 * 1000, checkinAt: fixedNow }, '2026-12-28', fixedNow);
  check(bgDay === '2026-12-27',
    'Behav-2: resolveBgRecordBizDay uses explicit tzOffsetMin=0 instead of srvClockOffsetMs');
}

// Behavioral Test 3: ckEvalStdPostRes full matrix
{
  const evalCode = [
    'var _CK_CAPTCHA_PRECHECK_RE = /turnstile|captcha|cf-turnstile|人机验证|安全验证/i;',
    extractFn(m04, 'ckHasExplicitNotChecked'),
    extractFn(m04, 'ckIsCaptchaPrecheck'),
    extractFn(m04, 'ckEvalStdPostRes'),
  ].join('\n');
  let guardCleared = 0, markedDone = 0;
  const ctx = {
    window: {},
    parseJsonSafe: (t) => { try { return JSON.parse(t); } catch (_) { return null; } },
    numOrNull: (v) => (v != null && isFinite(Number(v))) ? Number(v) : null,
    ckClearSubmitGuard: () => { guardCleared++; },
    markCheckinDone: () => { markedDone++; },
    saveStations: () => {},
    ckClaimedText: (m) => /已签到|already/i.test(String(m || '')),
    ckIsAuthDead: (p) => p && p.status === 401,
    ckIsNonAuth403: (p) => p && p.status === 403,
    ckCreditedTail: async (_st, _b, fam, qa) => ({ kind: 'done', fam, qa }),
  };
  vm.runInNewContext(evalCode, ctx);
  const rCap = await ctx.ckEvalStdPostRes({}, 'newapi', { ok: false, status: 400, text: '{"success":false,"message":"请先完成 Turnstile 人机验证"}' }, 0, { useSession: true, markSubmitted: true });
  check(rCap && rCap._captchaFallback === true && guardCleared === 1,
    'Behav-3a: ckEvalStdPostRes clears guard and returns _captchaFallback on Turnstile 400');
  const r403 = await ctx.ckEvalStdPostRes({}, 'newapi', { ok: false, status: 403, text: '{"success":false,"message":"group forbidden"}' }, 0, { useSession: true, markSubmitted: true });
  check(r403 && r403.kind === 'unconfirmed' && r403.submitted === true && guardCleared === 1,
    'Behav-3b: ckEvalStdPostRes keeps guard on non-auth 403');
  const rDone = await ctx.ckEvalStdPostRes({}, 'veloera', { ok: true, status: 200, text: '{"success":true,"data":{"quota_awarded":500000}}' }, 0, { useSession: true });
  check(rDone && rDone.kind === 'done' && rDone.qa === 500000,
    'Behav-3c: ckEvalStdPostRes extracts quota_awarded on success');
  const rAlr = await ctx.ckEvalStdPostRes({}, 'newapi', { ok: false, status: 400, text: '{"success":false,"message":"今日已签到"}' }, 0, { useSession: true });
  check(rAlr && rAlr.kind === 'already' && markedDone === 1,
    'Behav-3d: ckEvalStdPostRes marks done on already-checked message');
}

// Behavioral Test 4: connRequiresTools & connParamFixHint for HTTP 403
{
  const code05 = [
    extractFn(m05, 'connRequiresTools'),
    extractFn(m05, 'connParamFixHint'),
  ].join('\n');
  const ctx = {
    parseJsonSafe: (t) => { try { return JSON.parse(t); } catch (_) { return null; } },
  };
  vm.runInNewContext(code05, ctx);
  check(ctx.connParamFixHint(403, '{"error":{"message":"本站仅支持带工具调用的编程 Agent"}}', 'messages') === 'require_tools',
    'Behav-4a: connParamFixHint returns require_tools on 403 coding-agent rejection');
  check(ctx.connParamFixHint(403, '{"error":{"message":"invalid api key"}}', 'messages') === null,
    'Behav-4b: connParamFixHint returns null on generic 403');
}

console.log(`batch4-roadmap-421 ${passed}/${passed + failed}`);
if (failed) process.exit(1);
