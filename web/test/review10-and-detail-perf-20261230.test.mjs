import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const require = createRequire(import.meta.url);

function extractFn(src, name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(');
  const m = re.exec(src);
  if (!m) throw new Error('Function not found: ' + name);
  let i = src.indexOf('{', m.index);
  let depth = 0;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(m.index, i + 1);
    }
  }
  throw new Error('Unclosed function: ' + name);
}

let pass = 0;
function test(name, fn) {
  try {
    fn();
    pass++;
    console.log('  PASS:', name);
  } catch (e) {
    console.error('  FAIL:', name, '-', e.message);
    process.exitCode = 1;
  }
}

console.log('Running review10 + detail-page perf regression tests...');

const css01 = read('web/src/styles/01-base-layout.css');
const css04 = read('web/src/styles/04-liquid-glass.css');
const css08 = read('web/src/styles/08-consistency.css');
const m01 = read('web/src/modules/01-core-bridge-state.js');
const m02 = read('web/src/modules/02-views-render.js');
const m04 = read('web/src/modules/04-checkin-engine.js');
const m06 = read('web/src/modules/06-relogin-daily.js');
const m07 = read('web/src/modules/07-station-modals-accounts.js');
const m08 = read('web/src/modules/08-theme-gestures-motion.js');
const m09 = read('web/src/modules/09-native-ops-backup.js');
const m16 = read('web/src/modules/16-youth-motion-engine.js');
const m17 = read('web/src/modules/17-local-gateway.js');
const m18 = read('web/src/modules/18-demo-motion.js');
const m20 = read('web/src/modules/20-checkin-plugins.js');
const mainJava = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const kitJava = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const wsJava = read('native-patch/src/com/adcc/relaypreview/WorkspaceKit.java');
const spRs = read('rust-core/src/stationpack.rs');
const cbUtil = require(path.join(ROOT, 'cloudbase/community-cloud/lib/util.js'));
const cbHandlersSrc = read('cloudbase/community-cloud/lib/handlers.js');

/* ---------- Detail Open & In-Detail Swipe Jank Fixes ---------- */
test('Perf-1: MainActivity OAuth status caches results and filters slots before Keystore decrypt', () => {
  assert.match(mainJava, /OAUTH_STATUS_CACHE/, 'OAUTH_STATUS_CACHE exists');
  assert.match(mainJava, /scanOAuthSlotsForAcct/, 'filtered slot scanner exists');
  assert.match(mainJava, /invalidateOAuthStatusCache\(\)/, 'cache invalidated on snapshot save/clear');
});

test('Perf-2: buildDetailInner avoids synchronous JNI oauthCookieStatus when #detailMore is collapsed & lazy-hydrates on expand', () => {
  assert.match(m01, /opts && opts\.cachedOnly/, 'getOAuthCookieStatus supports cachedOnly');
  assert.match(m02, /getOAuthCookieStatus\(st,\s*moreOpen\s*\?\s*undefined\s*:\s*\{\s*cachedOnly:\s*true\s*\}\)/, 'collapsed #detailMore uses cachedOnly');
  assert.match(m02, /data-lazy="1"/, '#detailMore marked lazy when collapsed');
  assert.match(m07, /targetCard\.getAttribute\('data-lazy'\) === '1'/, 'toggleDetailFold hydrates lazy fold synchronously');
  assert.match(m02, /getCredReadOnly/, 'buildDetailInner uses getCredReadOnly');
  assert.match(m01, /_remarkTagsCache/, 'getRemarkQuickTags cached in memory');
  assert.match(m01, /typeof bgSchedCfg === 'object'/, 'globalLowBalThresh reads in-memory bgSchedCfg');
});

test('Perf-3: renderDetailHost reuses persistent #detailTopbar and #detailDock on station switch', () => {
  const idx = m02.indexOf('function renderDetailHost(');
  const block = m02.slice(idx, idx + 2200);
  assert.match(block, /oldTop && oldWrap && oldDock/, 'reuses persistent topbar/wrap/dock');
  assert.match(block, /oldWrap\.innerHTML = newWrap\.innerHTML/, 'replaces only #detailWrap innerHTML on switch');
});

test('Perf-4: Single compositor transition per action (no enterPage on full #detailHost, no opacity FBO, no .jz-drise flash)', () => {
  const idxGo = m08.indexOf('function goPage(i)');
  const goBlock = m08.slice(idxGo, idxGo + 1900);
  assert.match(goBlock, /var prevPage = current;/, 'tracks prevPage');
  assert.match(goBlock, /if \(prevPage > 0 && i > 0\)/, 'only animates #detailWrap on in-detail station switch');
  assert.match(goBlock, /i > prevPage \? 1 : -1/, 'animates in actual swipe direction');
  assert.match(m08, /edgeDragAbort\(commitSw\)/, 'keeps detail-sliding continuous on swipe commit');
  assert.ok(!/body\.detail-sliding\s+#tabTrack/.test(css01), '01-base-layout.css does not promote 300%-wide #tabTrack on detail-sliding');
  assert.ok(!/body\.detail-sliding\s+#tabTrack/.test(css04), '04-liquid-glass.css does not promote 300%-wide #tabTrack on detail-sliding');
  assert.match(css08, /:not\(\.detail-sliding\):not\(\.detail-open\):not\(\.msf-folding\)\s+#liquidTabbar/, '#liquidTabbar disables SVG lens during detail-sliding/detail-open');
  assert.match(css08, /body\.detail-sliding #liquidTabbar/, '#liquidTabbar disables backdrop-filter during detail-sliding');
  assert.match(css08, /visibility 0s linear 320ms/, '#detailHost restores close visibility delay');
  assert.ok(!/el\.classList\.add\('jz-drise'\)/.test(m18), 'runDetailEntrance no longer causes 1-frame flash with deferred .jz-drise');
  assert.ok(!/_msfFoldSafetyT/.test(m16), '16-youth-motion-engine uses rAF instead of setTimeout in fold cleanup');
});

/* ---------- 10-Item Audit Fixes Verification ---------- */
test('Fix1: StationPack disabled is skipTerminal, verifyQueue & stopCheckinAll use skip_deferred, dailySummary handles skip_deferred', () => {
  assert.match(m20, /pack\.checkin\.disabled === true\) return \{ kind: 'skip', skipTerminal: true/, 'StationPack disabled sets skipTerminal: true');
  assert.match(m04, /var _vrKind = \(vr\.kind === 'skip' && !vr\.skipTerminal\) \? 'skip_deferred' : vr\.kind/, 'verifyQueue normalizes skip_deferred');
  const idxStop = m04.indexOf('function stopCheckinAll(');
  assert.match(m04.slice(idxStop, idxStop + 900), /kind: 'skip_deferred', deferred: true, skipReason: 'stopped'/, 'stopCheckinAll marks skip_deferred');
  assert.match(m06, /kind === 'skip_deferred'/, 'recomputeDailySummary promotes skip_deferred when checked in');
  assert.match(m06, /k2 === 'site_disabled'/, 'recomputeDailySummary includes site_disabled');
});

test('Fix2: Non-USD ledger import keeps unified acct|day seen keys & boot agg rebuild handles non-USD', () => {
  const idxImp = m09.indexOf('function ledgerEntryMeta(');
  const block = m09.slice(idxImp, idxImp + 2600);
  assert.ok(!block.includes("xm.curIso !== 'USD' ? ('|' + xm.curIso)"), 'nextSeen keys do not append |CUR');
  assert.ok(!block.includes("im.curIso !== 'USD' ? ('|' + im.curIso)"), 'import nextSeen keys do not append |CUR');
  assert.match(m02, /var curIso0 = String\(it\.currency/, 'boot agg rebuild handles non-USD entries');
});

test('Fix3: Encrypted import checks res.content (not res.data), native decrypt enforces 12MB, WebDAV & file pick unified', () => {
  assert.ok(!m09.includes('backupUtf8ByteLen(String(res.data'), 'res.data typo eliminated');
  assert.match(m09, /backupUtf8ByteLen\(String\(res\.content \|\| ''\)\)/, 'encrypted & WebDAV import measure res.content UTF-8 bytes');
  const syncDelegateJava = read('native-patch/src/com/adcc/relaypreview/SyncBackupDelegate.java');
  assert.ok(mainJava.includes('SyncBackupDelegate.isDecryptedBackupOversize(plain)') && /12 \* 1024 \* 1024/.test(syncDelegateJava),
    'native decryptBackupText enforces 12MB plaintext limit (via SyncBackupDelegate)');
  const idxSel = m09.indexOf('function onBackupFileSelected(');
  const selBlock = m09.slice(idxSel, idxSel + 500);
  assert.ok(selBlock.indexOf('BACKUP_MAX_ENC_UTF8_BYTES') < selBlock.indexOf('reader.readAsText'), 'file size rejected BEFORE FileReader.readAsText');
});

test('Fix4-7: Backup late-callback race guard, haptics commit-first, SAF ZIP primary error preservation, gateway Y-axis currency', () => {
  assert.match(m09, /supersededByNewer/, 'late superseded backup export does not clobber active export');
  assert.match(m09, /_completedBackupExports/, 'backup export idempotency tracking present');
  assert.match(mainJava, /DocumentsContract\.deleteDocument\(getContentResolver\(\), uri\)/, 'REQ_CREATE_BACKUP cleans up partial file on failure');
  assert.match(kitJava, /if \(ok\) sHapticsEnabled = Boolean\.valueOf\(on\)/, 'setHapticsEnabled updates static cache only after commit succeeds');
  assert.match(wsJava, /Throwable primaryErr = null/, 'WorkspaceKit preserves primary error over empty-ZIP close exception');
  assert.ok(!m17.includes("('¥' + rv.toFixed"), 'gateway cost Y-axis no longer hardcodes ¥');
});

test('Fix8: Rust stationpack purges public_vars on sensitive overwrite and blocks all SP_ errors', () => {
  assert.match(spRs, /public_vars\.remove\(name\)/, 'sensitive overwrite purges public_vars');
  assert.match(spRs, /if e\.contains\("SP_"\)/, 'all SP_ errors produce blocked');
});

test('Fix9: CloudBase multi-tenant 4-label & regional cloud suffixes work accurately', () => {
  assert.equal(cbUtil.isMultiTenantHost('https://a.web.core.windows.net'), true);
  assert.equal(cbUtil.sameSiteDomain('https://victim.web.core.windows.net', 'https://attacker.web.core.windows.net'), false);
  assert.equal(cbUtil.isMultiTenantHost('https://victim.tcloudbaseapp.com'), true);
  assert.equal(cbUtil.sameSiteDomain('https://victim.tcloudbaseapp.com', 'https://attacker.tcloudbaseapp.com'), false);
  assert.equal(cbUtil.isMultiTenantHost('https://a.duckdns.org'), true);
  assert.equal(cbUtil.sameSiteDomain('https://a.duckdns.org', 'https://b.duckdns.org'), false);
  assert.equal(cbUtil.isMultiTenantHost('https://victim.s3-us-east-1.amazonaws.com'), true);
  assert.equal(cbUtil.sameSiteDomain('https://victim.cos.ap-guangzhou.myqcloud.com', 'https://attacker.cos.ap-guangzhou.myqcloud.com'), false);
  assert.equal(cbUtil.sameSiteDomain('https://victim.oss-cn-hangzhou.aliyuncs.com', 'https://attacker.oss-cn-hangzhou.aliyuncs.com'), false);
  assert.equal(cbUtil.sameSiteDomain('https://victim.obs.cn-north-4.myhuaweicloud.com', 'https://attacker.obs.cn-north-4.myhuaweicloud.com'), false);
  assert.equal(cbUtil.isMultiTenantHost('https://myrelay.eu.org'), false, 'independent registry eu.org is not falsely flagged as PaaS multi-tenant');
  assert.equal(cbUtil.sameSiteDomain('https://a.eu.org', 'https://b.eu.org'), false, 'independent eu.org tenants remain distinct sites');
  assert.equal(typeof cbUtil.isMultiTenantHost('https://api.example.com'), 'boolean');
});

test('Fix10: CloudBase listAnnouncements checks cache BEFORE full-table scans & fixes hasMore / post-write invalidation', () => {
  const idxList = cbHandlersSrc.indexOf('async function listAnnouncements(');
  const idxNextFn = cbHandlersSrc.indexOf('\nasync function findDuplicate(', idxList);
  const block = cbHandlersSrc.slice(idxList, idxNextFn > idxList ? idxNextFn : idxList + 8000);
  const idxCache = block.indexOf('_annCacheGet(cacheKey)');
  const idxQueryAll = block.indexOf("queryAllEx(db, 'stations'");
  assert.ok(idxCache > 0 && idxQueryAll > idxCache, '_annCacheGet runs BEFORE stations/activities full-table scan');
  assert.match(block, /scanTruncated && pageRows\.length > 0/, 'hasMore does not loop forever on empty out-of-range pages');
  assert.match(cbHandlersSrc, /finally\s*\{\s*invalidateAnnCache\(\);/, 'invalidateAnnCache runs in finally after DB writes');
});

test('Behav-1: stationIsWarn detects warn accounts and enables gateway autoDegraded banner', () => {
  const ctx = vm.createContext({
    syncActiveToAccount: () => {},
    ensureAccounts: (s) => s.accounts || [],
    acctIsWarn: (_s, a) => !!a.warn,
  });
  vm.runInContext(extractFn(m01, 'stationIsWarn'), ctx);
  assert.equal(ctx.stationIsWarn({ accounts: [{ warn: false }, { warn: true }] }), true);
  assert.equal(ctx.stationIsWarn({ accounts: [{ warn: false }] }), false);
  assert.equal(ctx.stationIsWarn(null), false);
});

test('Behav-2: ledgerEntryMeta accepts non-USD PTS/CNY with usd=0 and rejects zero-value rows', () => {
  const ctx = vm.createContext({});
  vm.runInContext(extractFn(m09, 'ledgerEntryMeta'), ctx);
  const pts = ctx.ledgerEntryMeta({ day: '2026-12-30', currency: 'PTS', points: true, usd: 0, origAmt: 120 });
  assert.deepEqual({ ...pts }, { isNonUsd: true, curIso: 'PTS', usdNum: 0, origAmt: 120 });
  const cny = ctx.ledgerEntryMeta({ day: '2026-12-30', currency: 'CNY', usd: 0, origAmt: 8.5 });
  assert.deepEqual({ ...cny }, { isNonUsd: true, curIso: 'CNY', usdNum: 0, origAmt: 8.5 });
  const eur = ctx.ledgerEntryMeta({ day: '2026-12-30', currency: 'EUR', usd: 0, origAmt: 2.2 });
  assert.deepEqual({ ...eur }, { isNonUsd: true, curIso: 'EUR', usdNum: 0, origAmt: 2.2 });
  assert.equal(ctx.ledgerEntryMeta({ day: '2026-12-30', currency: 'USD', usd: 0, origAmt: 0 }), null);
});

test('Behav-3: renderDetailHost fast-path reuses #detailTopbar/#detailDock AND still calls setFinal(host)', () => {
  let setFinalCalls = 0;
  const oldTop = { innerHTML: 'old-top' };
  const oldWrap = { innerHTML: 'old-wrap', scrollTop: 99 };
  const btnO = { className: 'a', disabled: false, innerHTML: 'b', _oc: 'f1()', getAttribute: () => btnO._oc, setAttribute: (_k, v) => { btnO._oc = v; }, removeAttribute: () => { btnO._oc = null; } };
  const oldDock = { innerHTML: 'old-dock', querySelectorAll: () => [btnO] };
  const host = {
    _attrs: { 'data-stid': 's1' },
    firstChild: oldTop,
    getAttribute: (k) => host._attrs[k] || null,
    setAttribute: (k, v) => { host._attrs[k] = v; },
    querySelector: (sel) => ({ '#detailTopbar': oldTop, '#detailWrap': oldWrap, '#detailDock': oldDock }[sel] || null),
  };
  const newBtn = { className: 'a2', disabled: true, innerHTML: 'b2', getAttribute: () => 'f2()' };
  const tmpDiv = {
    innerHTML: '',
    querySelector: (sel) => ({
      '#detailTopbar': { innerHTML: 'new-top' },
      '#detailWrap': { innerHTML: 'new-wrap' },
      '#detailDock': { innerHTML: 'new-dock', querySelectorAll: () => [newBtn] },
    }[sel] || null),
  };
  const ctx = vm.createContext({
    stations: [{ id: 's1' }, { id: 's2' }],
    document: { getElementById: (id) => (id === 'detailHost' ? host : null), createElement: () => tmpDiv },
    buildDetailInner: () => '<div>new</div>',
    morphHtmlInPlace: () => { throw new Error('should not morph on station switch'); },
    setFinal: (h) => { if (h === host) setFinalCalls++; },
  });
  vm.runInContext(extractFn(m02, 'renderDetailHost'), ctx);
  ctx.renderDetailHost(2, false);
  assert.equal(host._attrs['data-stid'], 's2');
  assert.equal(oldTop.innerHTML, 'new-top');
  assert.equal(oldWrap.innerHTML, 'new-wrap');
  assert.equal(oldWrap.scrollTop, 0);
  assert.equal(btnO._oc, 'f2()');
  assert.equal(setFinalCalls, 1, 'setFinal(host) must run on persistent-shell fast path');
});

test('Behav-4: recordCkIncome + forecast match EUR & POINTS/PTS consistently + MainActivity restore invalidates OAuth cache', () => {
  const m22 = read('web/src/modules/22-account-desk.js');
  assert.match(m02, /nativeFiatIso/, 'recordCkIncome preserves native non-USD fiat ISO');
  assert.match(m22, /if \(u === 'PTS'\) return 'POINTS'/, 'forecast maps PTS <-> POINTS');
  assert.match(m22, /if \(u === 'TOK'\) return 'TOKENS'/, 'forecast maps TOK <-> TOKENS');
  const idxRest = mainJava.indexOf('static boolean restoreOAuthCookieSnapshot(Context ctx, String acctKey, long expectedGen)');
  assert.ok(idxRest > 0);
  assert.match(mainJava.slice(idxRest, idxRest + 500), /invalidateOAuthStatusCache\(\);/, 'restoreOAuthCookieSnapshot invalidates OAuth status cache');
});

if (!process.exitCode) {
  console.log(`ALL ${pass} REVIEW10 + DETAIL PERF REGRESSION TESTS PASSED!`);
}
