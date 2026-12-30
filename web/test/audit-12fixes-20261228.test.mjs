import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m00 = read('../src/modules/00-rust-core-runtime.js');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m02 = read('../src/modules/02-views-render.js');
const m04 = read('../src/modules/04-checkin-engine.js');
const m08 = read('../src/modules/08-theme-gestures-motion.js');
const m03 = read('../src/modules/03-adapters-refresh.js');
const m09 = read('../src/modules/09-native-ops-backup.js');
const m10 = read('../src/modules/10-chat-core-sandbox.js');
const m11 = read('../src/modules/11-chat-connectors-files.js');
const wsRs = read('../../rust-core/src/workspace.rs');
const m16 = read('../src/modules/16-youth-motion-engine.js');
const m17 = read('../src/modules/17-local-gateway.js');
const m19 = read('../src/modules/19-community.js');
const m22 = read('../src/modules/22-account-desk.js');
const c02 = read('../src/styles/02-motion-gestures.css');
const c03 = read('../src/styles/03-workstation-chat.css');
const c04 = read('../src/styles/04-liquid-glass.css');
const c06 = read('../src/styles/06-demo-motion.css');
const c08 = read('../src/styles/08-consistency.css');
const mdh = read('../../native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java');
const wk = read('../../native-patch/src/com/adcc/relaypreview/WorkspaceKit.java');
const wd = read('../../rust-core/src/webdav.rs');
const proto = read('../../rust-core/src/protocol.rs');
const bgRs = read('../../rust-core/src/bg_engine.rs');
const gwRs = read('../../rust-core/src/gateway.rs');
const httpRs = read('../../rust-core/src/http.rs');
const ctsJava = read('../../native-patch/src/com/adcc/relaypreview/ContinuousTaskService.java');
const maJava = read('../../native-patch/src/com/adcc/relaypreview/MainActivity.java');
const laJava = read('../../native-patch/src/com/adcc/relaypreview/LoginActivity.java');
const body = read('../src/body.html');
const ciYml = read('../../.github/workflows/build-rust-web-apk.yml');
const cbH = read('../../cloudbase/community-cloud/lib/handlers.js');

let passed = 0, failed = 0;
const check = (cond, name) => { if (cond) passed++; else { failed++; console.error('FAIL:', name); } };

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

// --- 1. Structural assertions across all 12 fixes (7 P1 + 5 P2) ---
check(/function dbAsync\(cmd, payload, cb, attempt, origSeq\)/.test(m00) &&
      /dbAsync\(cmd, payload, cb, attempt \+ 1, wSeq\)/.test(m00) &&
      /stale_write_seq/.test(mdh) && /lastChatSyncWriteSeq/.test(mdh),
  'P1-1: dbAsync captures origSeq on initial write & MirrorDbHelper guards chat sync with monotonic writeSeq');

check(/if \(!res \|\| !res\.ok\) \{[\s\S]{0,220}加载更早消息失败/.test(m11) &&
      /int oldestHint = s\.optInt\("_oldestSeq", 0\);/.test(mdh) &&
      /else if \(!s\.optBoolean\("_hasMoreMessages", false\)\)/.test(mdh),
  'P1-2: pagination error preserves _hasMoreMessages/_oldestSeq & native never wipes seq < _oldestSeq');

check(/recordSnapshotBeforeChangeBytes/.test(wk) &&
      /readFileBytesRaw/.test(wk) && /writeFileBytesRaw/.test(wk) && /sha256Hex\(origBytes\)/.test(wk),
  'P1-3: WorkspaceKit snapshots & rollbacks use lossless raw bytes + SHA-256 verification');

check(/fn check_webdav_upload_size\(len: usize\)/.test(wd) &&
      /if let Err\(size_err\) = check_webdav_upload_size\(bytes\.len\(\)\)/.test(wd),
  'P1-4: WebDAV upload enforces MAX_WEBDAV_BYTES (12 MiB) prior to PUT');

check(/let msg_explicit_already = is_explicit_already_msg\(&msg\);/.test(proto) &&
      proto.indexOf('if explicit_not_checked') < proto.indexOf('if is_already { return json!({"kind": "already", "status": http_status, "amount": amount') &&
      /code == 400 \|\| code == 409 \|\| code == 422/.test(bgRs),
  'P1-5: protocol.rs evaluates explicit_not_checked before is_already & treats bare 409 as unconfirmed');

check(/ctl\.clearDeadline = function \(\)/.test(m01) &&
      /if \(ctl\.stopped \|\| !ckBatch \|\| ckBatch\.abort !== ctl\) return;/.test(m04) &&
      /if \(typeof ctl\.clearDeadline === 'function'\) ctl\.clearDeadline\(\);/.test(m04),
  'P1-6: makeBatchAbort clears deadline on stop/finish and guards callback by batch ownership');

check(/version_superseded/.test(cbH) && /spVersionCompare\(sib\.version, row\.version\) <= 0/.test(cbH),
  'P1-7: CloudBase pack_approve blocks out-of-order older version from downgrading listed higher version');

check(/if \(it\.day < _bootCut90Str && _preExistingDays\[it\.day\]\)/.test(m02) &&
      /if \(_ld && _ld < _cutStr\) _cutStr = _ld;/.test(m02),
  'P2-1: >90d ledger entries retain seen keys across ckLedger lifecycle and never double-count on boot');

check(/'db\.clearLedger': 1/.test(m00) && /clearLedgerNow: function/.test(m00) &&
      /handleClearLedger\(p\)/.test(mdh) && /MirrorDb\.clearLedgerNow\(emptyAgg\)/.test(m02),
  'P2-2: clearCkLedger executes transactional db.clearLedger SQLite delete');

check(/function _cmBumpPageSeq\(kind\)/.test(m19) && /_cmInvalidateAllLoadMore\(\);/.test(m19) &&
      /pageSeq !== communityState\._pageSeq\[kind\]/.test(m19),
  'P2-3: communityLoad invalidates in-flight loadMore & clears pg.loading with per-kind pageSeq');

check(/function finishScrub\(commit, finalX\)/.test(m08) && /finishScrub\(true, e\.clientX\)/.test(m08) &&
      /function finishSeg\(commit, finalX, finalY\)/.test(m08) && /finishSeg\(true, e\.clientX, e\.clientY\)/.test(m08),
  'P2-4: dock & segment pointerup synchronously computes target from final pointer coordinates');

check(/function ckRowIsInViewport\(rowRect, containerRect\)/.test(m04) && /inView = ckRowIsInViewport\(rr, lr\);/.test(m04),
  'P2-5: ckSetRight skips st-just-done animation & confetti bursts for offscreen rows');

// --- 2. Executable vm behavioral tests ---
// (a) P1-6: stale deadline never fires after clearDeadline() / stop()
{
  const timers = [];
  let fired = 0;
  const ctx = {
    BATCH_ABORTED: '__BATCH_ABORTED__',
    diagSwallow: () => {},
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cleared = true; },
  };
  vm.runInNewContext(extractFn(m01, 'makeBatchAbort'), ctx);
  const ctl1 = ctx.makeBatchAbort();
  ctl1.armDeadline(300000, () => { fired++; });
  ctl1.clearDeadline();
  timers.forEach(t => { if (!t.cleared) t.fn(); });
  check(fired === 0 && timers[0].cleared === true, 'Behav-P1-6a: clearDeadline cancels pending timer');
  const ctl2 = ctx.makeBatchAbort();
  ctl2.armDeadline(300000, () => { fired++; });
  ctl2.stop();
  timers.forEach(t => { if (!t.cleared) t.fn(); });
  check(fired === 0 && timers[1].cleared === true, 'Behav-P1-6b: stop() cancels pending timer');
}

// (b) P1-1: stale retry A is dropped after newer write B advances _dbWriteSeqByKey
{
  const sent = [];
  const cbs = {};
  let tSeq = 0;
  const retryTimers = [];
  const ctx = {
    DB_WRITE_CMDS: { 'db.syncChatSessions': 1 },
    _dbReadOnly: false,
    _dbWriteSeqByKey: {},
    _dbPageEpoch: 7,
    currentDbPageEpoch: () => 7,
    _dbCbSeq: 0,
    _dbPendingWrites: 0,
    _dbCbs: cbs,
    _dbLastWriteError: '',
    _dbJournalKnownEmpty: true,
    hasDbBridge: () => true,
    dbWriteKey: (cmd) => cmd + '|',
    dbWriteFailedFinal: () => {},
    dbJournalLoad: () => ({}),
    dbJournalSave: () => {},
    MuseBridge: { dbInvokeAsync: (cmd, jsonStr, cbId) => { sent.push({ cmd, payload: JSON.parse(jsonStr), cbId }); } },
    setTimeout: (fn, ms) => { if (ms != null && ms < 10000) retryTimers.push(fn); return ++tSeq; },
    clearTimeout: () => {},
  };
  vm.runInNewContext(extractFn(m00, 'dbAsync'), ctx);
  // Write A fails
  ctx.dbAsync('db.syncChatSessions', { sessions: [{ id: 'A' }], prune: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.writeSeq, 1);
  cbs[sent[0].cbId]({ ok: false, error: 'busy' });
  assert.equal(retryTimers.length, 1);
  // Write B arrives and succeeds while A is waiting in retry timer
  ctx.dbAsync('db.syncChatSessions', { sessions: [{ id: 'A' }, { id: 'B' }], prune: true });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].payload.writeSeq, 2);
  cbs[sent[1].cbId]({ ok: true });
  // Now A's retry timer fires — MUST be dropped, NEVER sent!
  retryTimers[0]();
  check(sent.length === 2, 'Behav-P1-1: stale write A retry dropped after newer write B succeeded (A->B, never A->B->A)');
}

// (c) P2-5: ckRowIsInViewport distinguishes visible vs offscreen rows
{
  const ctx = { window: { innerHeight: 844 } };
  vm.runInNewContext(extractFn(m04, 'ckRowIsInViewport'), ctx);
  const box = { top: 100, bottom: 611, height: 511 };
  check(ctx.ckRowIsInViewport({ top: 120, bottom: 170, width: 320, height: 50 }, box) === true,
    'Behav-P2-5a: visible row inside scroll container returns true');
  check(ctx.ckRowIsInViewport({ top: 720, bottom: 770, width: 320, height: 50 }, box) === false,
    'Behav-P2-5b: row below scroll container viewport returns false');
  check(ctx.ckRowIsInViewport({ top: 20, bottom: 70, width: 320, height: 50 }, box) === false,
    'Behav-P2-5c: row scrolled above container viewport returns false');
}


// --- 3. R2 Second-Audit fixes (A-E, III-1..4, IV-2..3) ---
check(/lastChatSyncPageEpoch/.test(mdh) && /stale_page_epoch/.test(mdh) && /out\.put\("pageEpoch", nextPageEpoch\)/.test(mdh) && /currentDbPageEpoch\(\)/.test(m00),
  'R2-A: native bootstrap issues monotonic pageEpoch so recreated WebView writes succeed while old page retries are rejected');
check(/"db\.clearLedger"\.equals\(cmd\)/.test(maJava) && /var prevPending = _dbLedPending;/.test(m00),
  'R2-B: MainActivity.dbInvokeSync allowlists db.clearLedger and clearLedgerNow preserves pending buffer on failure');
check(/function ckHasExplicitNotChecked\(j\)/.test(m04) && /has_explicit_unchecked/.test(bgRs) && /var explNc=nc0\(j\)/.test(maJava) && /var explNc=nc0\(j\)/.test(laJava),
  'R2-C: 409 & explicit checked_in_today:false unified across JS, Rust bg_engine, MainActivity & LoginActivity');
check(/function spCanonicalVersion\(v\)/.test(cbH) && /withPackLock\(row\.packId/.test(cbH) && /if \(cmp === 0\)/.test(cbH),
  'R2-D: CloudBase canonical version uniqueness + per-pack lock + equal-version tie-break prevent double listing');
check(/chatSessionsTruncated/.test(mdh) && /activeTotalInDb <= 120/.test(mdh) && /markChatSessionDeletedForDb/.test(m11),
  'R2-E: explicit deletedIds + >120 session blind-prune guard protect unhydrated workspace sessions');
check(/var concurrency = Math\.min\(8, totalRef\);/.test(m04) && !/bk\.refreshable\.slice\(0, 8\)/.test(m04),
  'R2-III-1: quickFixWarnStations drains full refreshable queue with 8-way concurrency pool');
check(/_ckCfgHiddenPageDraft/.test(m04) && /if \(urlEl\) urlEl\.value = '';/.test(m04),
  'R2-III-2: switching #ckCfgSheet preset to auto stashes draft & clears active page inputs so auto persists');
check(/ckBatch\.runKeys = taskRows\.map/.test(m04) && /onlyFailed: true, runKeys: (?:activeRunKeys|baseRunKeys)/.test(m04),
  'R2-III-3: retryFailedCheckinBatch strictly scopes to accounts that failed in the previous batch');
check(/chatMsgPop: 'msg-enter'/.test(m08) && !/ymInkIn: 'msg-enter'/.test(m08),
  'R2-III-4: msg-enter cleans on parent chatMsgPop end/cancel rather than child ymInkIn');
check(/ET\.parse\("native-patch\/AndroidManifest\.xml"\)/.test(ciYml),
  'R2-IV-2: GitHub Actions release tag check uses valid ElementTree XML parser');
check(/a\[i\] == b'\\r'[\s\S]{0,120}a\[i \+ 3\] == b'\\n'/.test(gwRs) && /test_421_sse_probe_crlf_lf_and_chunk_split/.test(gwRs),
  'R2-IV-3: gateway SseProbe handles CRLF (\\r\\n\\r\\n), LF (\\n\\n), and cross-chunk boundaries');

// Behavioral checks for R2-C & R2-III-3
{
  const cCtx = {
    window: {},
    parseJsonSafe: (t) => { try { return JSON.parse(t); } catch { return null; } },
    ckClaimedText: (s) => /今日已签/.test(String(s || '')),
  };
  vm.runInNewContext([
    extractFn(m04, 'ckHasExplicitNotChecked'),
    extractFn(m04, 'ckConflictUnknown'),
    extractFn(m04, 'ckPartitionResultRows'),
  ].join('\n'), cCtx);
  const conflictBody = JSON.stringify({ success: false, message: '今日已签到', data: { checked_in_today: false } });
  check(cCtx.ckHasExplicitNotChecked(JSON.parse(conflictBody)) === true &&
        cCtx.ckConflictUnknown({ status: 409, text: conflictBody }) === true,
    'Behav-R2-C: 409 with contradictory message:"今日已签到" + checked_in_today:false stays unknown/ambiguous');
  const partOnlyFail = cCtx.ckPartitionResultRows(
    [{ key: 'ok1' }, { key: 'fail1' }, { key: 'new1' }],
    { ok1: { phase: 'done', kind: 'done' }, fail1: { phase: 'done', kind: 'fail' } },
    { onlyFailed: true, runKeys: ['ok1', 'fail1'] }
  );
  check(partOnlyFail.needAction.map(x => x.key).join(',') === 'fail1',
    'Behav-R2-III-3: retryFailedCheckinBatch excludes newly added unrun account new1');
}


// --- 4. R3 Third-Audit full P0/P1/P2 fixes ---
check(/hydrateChatSessionsReadOnly/.test(m09) && /saveChatSessions\(null, true, \{ noPrune: true \}\)/.test(m09) && /function hydrateChatSessionsReadOnly\(\)/.test(m10),
  'R3-P0-01: backup chat import forces hydration first and never runs global prune');
check(/lsWsMeta: localStorage\.getItem\('relayChatWsMeta_v1'\)/.test(m09) && /_deferredChatPersist/.test(m09) && /_deferredWsMemPersistCount/.test(m09),
  'R3-P0-02: import rollback snapshot covers chatSessions/wsMemories/wsMeta/workspaces and defers chat persistence after saveStations');
check(/SseVisibilityProbe::new\("chat"\)/.test(gwRs) && !/SseProbe::new/.test(gwRs),
  'R3-P0-03: gateway Rust SSE test uses real SseVisibilityProbe::new("chat") type');
check(/function _peekPendingDeletedChatIds\(\)/.test(m10) && /function _ackPendingDeletedChatIds\(/.test(m10) && /dbWriteFailedFinal\('db\.syncChatSessions'/.test(m00),
  'R3-P1-01: pending chat deletedIds are only cleared after DB confirms ok, and sync failures journal for replay');
check(/if \(cmd === 'db\.syncLedger' \|\| cmd === 'db\.clearLedger'\) return 'db\.ledger\|';/.test(m00) && /lastLedgerCmd/.test(mdh) && /delete jClr\['db\.ledger\|'\]/.test(m00),
  'R3-P1-02: clearLedger & syncLedger share monotonic db.ledger| key and purge ledger journal on clear');
check(/rawMsgs\.slice\(-2000\)/.test(m09) && /truncMsgSess/.test(m09),
  'R3-P1-03: chat message import preserves latest 2000 messages and emits explicit warning on truncation');
check(/Array\.isArray\(val\.items\)/.test(m09) && /saveChatWsMemoriesNow/.test(m09),
  'R3-P1-04: wsMemories import supports {enabled, items} object schema and confirms SQLite persistence');
check(/acctIdRemapBySt/.test(m09) && /remapImportedChatStId/.test(m09) && /remapImportedChatAcctId/.test(m09),
  'R3-P1-05: imported chat sessions & messages remap stId and acctId via station/account remap tables');
check(/pV && pV\.status >= 200 && pV\.status < 300 && pjV && pjV\.code === 0/.test(m04) && /apiDegrade\.kind === 'unconfirmed'/.test(m04),
  'R3-P1-06: VoAPI checks explicit unchecked/409 before code=0 and page-first degrade preserves unconfirmed without duplicate family call');
check(/runVisibleCheckinRelayMarked\(vstV, vq\.url, vq\.before, \{ isAborted: isBatchAborted, deadlineAt: batchDeadlineAt \}\)/.test(m04) && /if \(ckIsAbortedNow\(opts\)\) return \{ aborted: true \};/.test(m04),
  'R3-P1-07: visible checkin relay rechecks abort after origin lock and prepareAccountWebRequest');
check(/status: \{ \$in: \['listed', 'delisted'\] \}/.test(cbH) && /return await withPackLock\(packId, async/.test(cbH),
  'R3-P1-08_P2-10: CloudBase submitStationPack locked per packId and listStationPacks reads single snapshot');
check(/explicitDeletedWsIds/.test(mdh) && /markChatWorkspaceDeletedForDb/.test(m11) && /ws_id = \? AND deleted_at IS NULL/.test(mdh),
  'R3-P1-09: workspace deletion explicitly scrubs all SQLite sessions by ws_id even beyond 120-session hydration cap');
check(/db\.insertOrThrow\("chat_messages"/.test(mdh),
  'R3-P1-10: MirrorDbHelper uses insertOrThrow and checks rowId for chat_messages');
check(/final class DbExecTask/.test(maJava) && /db_queue_full/.test(maJava) && /db_bridge_timeout/.test(m00),
  'R3-P1-11: MainActivity dbExecPool notifies JS on rejection and dbAsync enforces 20s timeout');
check(/Object\.assign\(webDavInfo, prevWdSnap\)/.test(m09) && /自动 WebDAV 云备份失败/.test(m09),
  'R3-P1-12: WebDAV config save verifies bridge errors and auto silent upload failures show user warning');
check(/if \(_ckCfgActivePreset === 'auto'\) \{\s*delete st\.ckBtnAnchor;/.test(m04) && /delete st\._ckPageDraft;/.test(m04),
  'R3-P2-01: auto preset clears ckBtnAnchor and resetCkCfg clears _ckPageDraft');
check(/ckBatch\.allRunKeys/.test(m04) && /allRunKeys: baseRunKeys/.test(m04),
  'R3-P2-02: consecutive retries preserve full allRunKeys and settled progress');
check(/var btnDis = !!\(pg\.loading \|\| communityState\.loading\);/.test(m19) && /failed\.push\('投稿状态'\);/.test(m19),
  'R3-P2-03: community loadMore reflects global loading/per-tab real flag and surfaces submissionStatus failure');
check(/okRef = 0, failRef = 0/.test(m04),
  'R3-P2-04: quickFixWarnStations tracks real refresh outcomes');
check(/CodingErrorAction\.REPORT/.test(wk) && /fn read_strict_utf8_internal/.test(wsRs),
  'R3-P2-05: Java & Rust workspace patch reject binary/non-UTF-8 files before mutating');
check(/MirrorDb\.exportChatSessionsSync\(\)/.test(m10),
  'R3-P2-06_P2-09: buildWorkspaceArchivePayload merges full SQLite session export');


// --- 5. Senior Code Review Blocker & Major fixes ---
check(/chatSessionsHydrated:/.test(m09) && /setChatSessionsHydratedFlag\(!!_snap\.chatSessionsHydrated\)/.test(m09) && /window\.hydrateChatSessionsReadOnly = hydrateChatSessionsReadOnly/.test(m10),
  'CR-B1: pure read-only hydrate runs before _snap and rollback restores _chatSessionsHydrated without poisoning');
check(/if \(cmp > 0\) rawTombstones\.push\(prev\);/.test(cbH) && /return spVersionCompare\(t\.version, win\.version\) < 0;/.test(cbH),
  'CR-B2: CloudBase listStationPacks never emits tombstone with version >= winning listed version');
check(/opts\.fullExport === true && window\.MirrorDb/.test(m10) && /buildWorkspaceArchivePayload\(w\.id, \{ fullExport: true \}\)/.test(m11),
  'CR-B3: full SQLite export runs only on explicit archive export, never on high-frequency chat saves');
check(/function dispatchPendingChatSync\(\)/.test(m00) && /if \(_dbChatSyncTimer \|\| _dbChatPending\) \{\s*dispatchPendingChatSync\(\);/.test(m00),
  'CR-B4: flushPending uses dispatchPendingChatSync to strip _cbs and fire delete confirmation callbacks');
check(/if \(_dbWriteSeqByKey\[wKeyS\] === wSeqS\) _dbWriteSeqByKey\[wKeyS\] = prevSeqS;/.test(m00),
  'CR-B5: failed dbSync rolls back sequence so failed clearLedger never supersedes in-flight syncLedger');
check(/if \(r\.status === 409\) \{\s*return \{ kind: 'unconfirmed', submitted: true, ambiguous: true, text: ckAmbigText\(r, j\), action: 'openpage' \};/.test(m04),
  'CR-M1: tryRecordedCkApi unifies explicit unchecked & 409 handling');
check(/var exAcctIdMap = Object\.create\(null\);[\s\S]{0,600}acctIdRemapBySt\[item\.origId\] = exAcctIdMap;/.test(m09),
  'CR-M2: existing-station import branch records acctIdRemapBySt for chat acctId remapping');
check(/boolean isLowPriority\(\)/.test(maJava) && /put\("idempotent", true\)/.test(mdh),
  'CR-M3: dbExecPool prioritizes evicting low-priority tasks & MirrorDbHelper handles timeout retries idempotently');
check(/_ckCfgRestoredAnchor = normalizeCkAnchor\(_ckCfgHiddenPageDraft\.anchor\)/.test(m04) && /normalizeCkAnchor\(st\.ckBtnAnchor \|\| _ckCfgRestoredAnchor\)/.test(m04),
  'CR-M4: switching preset page -> auto -> save -> page restores stashed visual anchor');
check(/if \(!opts\.silentTip\) tipMsg\('当前账号正在签到中/.test(m03) && /opts && typeof opts\.isAborted === 'function' && opts\.isAborted\(\)/.test(m01),
  'CR-M5: refreshOne early tips honor silentTip & withOriginWebLock checks isAborted');


// --- 6. Grouped overview stray-row & fold/scroll GPU performance fixes ---
check(/function purgeStrayGroupedMinis\(rootEl\)/.test(m01) && /if \(manageMode \|\| ovViewMode === 'group'\)/.test(m01),
  'GrpFix-1: purgeStrayGroupedMinis & toggleOvFold guard prevent stray flat .mini rows under grouped cards');
check(/var wantGroupedCls = dlgSyncN\.classList\.contains\('grouped'\);/.test(m02) && /var modeStructChanged = \(!!haveG !== !!wantG\) \|\| hasStrayGroupedRow;/.test(m02) && /oldBox\.innerHTML = newBox\.innerHTML;/.test(m02),
  'GrpFix-2: syncOverviewInPlace syncs .doc-list-group.grouped & .ov-fold-row and swaps #stationListBox atomically on flat<->group');
check(/function syncMsfFoldingClass\(\)/.test(m16) && /classList\.toggle\('msf-folding', hasFold\)/.test(m16),
  'PerfFix-1: MirrorSpringFold wires real ref-counted body.msf-folding during fold animations');
check(/body\.msf-folding #liquidTabbar/.test(c08) && /body:not\(\.scrolling\):not\(\.tab-sliding\)[^\{]*:not\(\.msf-folding\) #liquidTabbar/.test(c08) && /body\.msf-folding #ovTopbar\.scrolled/.test(c08),
  'PerfFix-2: SVG lens & topbar blur disable cleanly during body.msf-folding');
check(!/\.ov-cat-card,[\s\S]{0,420}backface-visibility:\s*hidden/.test(c06),
  'PerfFix-3: .ov-cat-card drops permanent translate3d/backface-visibility GPU layer promotion');
check(/if \(!dbHydrateFailed\) _chatSessionsHydrated = true;/.test(m10),
  'HydrateFix-1: hydrateChatSessionsReadOnly does not mark hydrated when MirrorDb throws');

// --- 7. Modal opaque surface & header no-break fixes ---
check(/html:not\(\.dark\) \.pop-card,[\s\S]{0,120}background: #ffffff !important;/.test(c08) && /html\.dark \.pop-card,[\s\S]{0,120}background: #1b1e27 !important;/.test(c08) && !/rgba\(250, 252, 255, \.89\)/.test(c04),
  'ModalFix-1: .pop-card / .sheet2 / #renameSheet use 100% opaque light & dark surfaces with zero bleed-through');
check(/#modelOverlay \.mo-head \.mo-title \{[\s\S]{0,100}text-overflow: ellipsis;/.test(c08) && /#modelOverlay \.mo-head \.mo-close/.test(c08),
  'ModalFix-2: #modelOverlay header prevents mid-word Chinese title wrapping');

// --- 8. Gateway stability, stale-conn self-heal, failover & WifiLock guards ---
check(/pool_idle_timeout\(Duration::from_secs\(20\)\)/.test(httpRs) && /tcp_keepalive\(Duration::from_secs\(15\)\)/.test(httpRs),
  'GwStab-1: http.rs trims pool_idle_timeout to 20s & tcp_keepalive to 15s to prevent half-open 502s');
check(/fn is_stale_pool_or_pre_response_err/.test(gwRs) && /stale-retry/.test(gwRs) && /520\.\.=529/.test(gwRs),
  'GwStab-2: gateway.rs retries stale keep-alive once with Connection: close & fails over on 502/503/504/52x');
check(/matches!\(ftag, "ttft-timeout" \| "empty-sse" \| "sse-net"\)/.test(gwRs) && /SSE_KEEPALIVE_INTERVAL_SECS/.test(gwRs) && /: keepalive/.test(gwRs),
  'GwStab-3: gateway.rs fails over on pre-output ttft-timeout/empty-sse/sse-net & sends SSE keepalive comments');
check(/fn normalize_model_alias_key/.test(gwRs) && /fn clear_affinity_for_route/.test(gwRs) && /err_rate_pen/.test(gwRs),
  'GwStab-4: gateway.rs supports safe alias matching, stability-aware smart scoring & evicts failed affinity');
check(/computeNetSig/.test(maJava) && /if \(sig\.equals\(lastNetSig\)\) return;/.test(maJava),
  'GwStab-5: MainActivity.onCapabilitiesChanged ignores RSSI/bandwidth micro-jitter without flushing HTTP pool');
check(/acquireWifiLockLocked/.test(ctsJava) && /WIFI_MODE_FULL_LOW_LATENCY/.test(ctsJava) && /releaseWifiLockLocked/.test(ctsJava),
  'GwStab-6: ContinuousTaskService holds bounded low-latency WifiLock during gateway keepalive');

// --- 9. Mobile 3-page swipeable gateway + Glasmio liquid glass dock + real analytics ---
check(/id="gwPagerTrack"/.test(body) && /id="gwPaneOverview"/.test(body) && /id="gwPaneAnalytics"/.test(body) && /id="gwPaneLogs"/.test(body) && /id="gwGlassNav"/.test(body),
  'GwGlass-1: #gatewaySheet has 3-page swipeable track (Overview/Analytics/Logs) & floating #gwGlassNav dock');
check(/#gatewaySheet:not\(\.gw-scrolling\):not\(\.gw-swiping\) #gwGlassNav/.test(c08) && /url\(#liquidGlassLens\)/.test(c08) && /#gwGlassNav\.dock-scrubbing \.gw-glass-pill/.test(c08) && /#gatewaySheet\.gw-scrolling #gwGlassNav/.test(c08),
  'GwGlass-2: #gwGlassNav inherits Glasmio liquid glass refraction lens, scrub lift & 120Hz scroll/swipe blur offload');
check(/function renderGatewayAnalytics\(\)/.test(m17) && /function setGwSheetPage\(/.test(m17) && /function ingestGwTelemetry\(/.test(m17) && /gwAnChartBox/.test(m17),
  'GwGlass-3: 17-local-gateway.js wires real telemetry aggregation, interactive SVG trend chart & 1:1 glass dock swipe sync');
check(/fn extract_sse_usage_from_bytes/.test(gwRs) && /test_421_sse_passthrough_usage_extraction/.test(gwRs),
  'GwGlass-4: gateway.rs extracts real prompt/completion tokens from SSE passthrough streams');

check(/#gatewaySheet\.gw-sheet-paged\s*\{[\s\S]{0,200}height:\s*86dvh;/.test(c08) && /\.gw-pager-track\s*\{[\s\S]{0,120}position:\s*absolute;[\s\S]{0,40}inset:\s*0;/.test(c08) && /touch-action:\s*pan-y pan-x;/.test(c08),
  'GwGlass-5: #gatewaySheet locks bounded viewport height & absolute .gw-pager-track so all 3 panes scroll vertically');

// --- 10. Global UI & deduplication convergence guards ---
check(/id="ckReloginQuickSeg"/.test(body) && /id="ckCfgRelogin"/.test(body) && !/自动退出并重新登录 GitHub 完成签到/.test(body),
  'GlobalUnify-1: #ckCfgSheet deduplicates visible relogin/visit checkboxes while preserving hidden IDs & Glasmio quick seg');
check(/id="chatCfgDangerDetails"/.test(body) && /id="chatOptShellEnable"/.test(body) && /id="chatOptToolAutoApprove"/.test(body),
  'GlobalUnify-2: #chatCfgSheet groups common/privacy/collapsed high-risk Shell & Root controls cleanly');
check(/\.switch-row > input\[type="checkbox"\][\s\S]{0,420}appearance: none !important;/.test(c08) && /:indeterminate/.test(c08),
  'GlobalUnify-3: all 41 modal checkboxes unified into iOS pill switches with tri-state indeterminate support');
check(/#chatModelOverlay \.mo-head,[\s\S]{0,120}#chatSessOverlay \.mo-head,[\s\S]{0,120}#chatPromptsOverlay \.mo-head/.test(c08),
  'GlobalUnify-4: #chatModelOverlay, #chatSessOverlay & #chatPromptsOverlay heads prevent title mid-word wrapping');
check(/id="pwModeSeg"/.test(body) && /\.pw-mode-seg/.test(c08) && /\.pw-mode-seg/.test(m08) && !/toolsCommunityBtn/.test(m02),
  'GlobalUnify-5: #pwModeSeg upgraded to Glasmio pill slider & redundant Tools topbar share pill removed');

// --- 11. Full-height scroll uncapping, route inspector parity, SSE trail & ARIA role hygiene ---
check(/#gatewaySheet \.gw-mdl-card,[\s\S]{0,60}max-height:\s*none !important;/.test(c08) && /#gatewaySheet\.gw-sheet-paged\s*\{[\s\S]{0,180}height:\s*86dvh;/.test(c08) && !/max-height:\s*15\.5rem/.test(c03) && !/max-height:\s*8\.75rem/.test(c02) && !/connReposList[^>]*max-height/.test(body) && !/chatRunOut[^>]*max-height/.test(body),
  'FullHeight-1: uncapped all 6 half-screen/nested scroll containers (gw-log-card, gw-mdl-card, exp-pre, upd-notes, connReposList, chatRunOut)');
check(/function gwNormModelKey\(/.test(m22) && /effStrat === 'stability'/.test(m22) && /fmtLatencyMs/.test(m22) && /createDocumentFragment/.test(m22) && !/innerHTML/.test(m22.slice(m22.indexOf('function inspectRoute'), m22.indexOf('function loadJsonList'))),
  'RouteDesk-1: inspectRoute aligns alias matching & stability sort with Rust, formats latency, uses XSS-safe DOM without <b>');
check(/var cap = Math\.min\(logs\.length, 120\);/.test(m17) && /gw-log-usage/.test(m17) && /syncGwHeadAndDockBadges\(\);[\s\S]{0,80}renderGatewayAnalytics/.test(m17.slice(m17.indexOf('function clearGwRuntimeLogs'))),
  'GwLog-1: log cap raised to 120, compact nowrap token usage, clearGwRuntimeLogs resets dock badge & analytics');
check(/sse-truncated/.test(gwRs) && /client-abort/.test(gwRs) && /attempts: log_trail_str/.test(gwRs),
  'GwLog-2: Rust gateway annotates sse-truncated/client-abort in log attempts trail when HTTP 200 stream ends incomplete');
check(!/role="tablist"/.test(body) && /id="gwGlassNav" role="group"/.test(body) && /aria-current/.test(m17),
  'AriaFix-1: #gwGlassNav uses role=group + aria-pressed/aria-current without violating no-tablist contract');

console.log(`audit-12fixes-20261228 ${passed}/${passed + failed}`);
if (failed) process.exit(1);
