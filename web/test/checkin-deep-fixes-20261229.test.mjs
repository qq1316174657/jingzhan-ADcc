import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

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

function extractJavaJs(javaText, prefix) {
  const seg = (n) => {
    const m = new RegExp(n + '\\s*=\\s*([\\s\\S]*?);\\s*\\n').exec(javaText);
    if (!m) return null;
    const lits = [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]);
    return lits.map((l) => l.replace(/\\(.)/g, (a, c) =>
      ({ n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'" }[c] || c))).join('');
  };
  return (seg(prefix + '_1') || '') + (seg(prefix + '_2') || '');
}

console.log('Running checkin-deep-fixes-20261229 regression tests...');

const mainJava = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const loginJava = read('native-patch/src/com/adcc/relaypreview/LoginActivity.java');
const bgLogicJava = read('native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java');
const bgTaskJava = read('native-patch/src/com/adcc/relaypreview/BgTaskJobService.java');
const kitJava = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const dbJava = read('native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java');
const spNativeJava = read('native-patch/src/com/adcc/relaypreview/StationPackNative.java');
const m01 = read('web/src/modules/01-core-bridge-state.js');
const m02 = read('web/src/modules/02-views-render.js');
const m03 = read('web/src/modules/03-adapters-refresh.js');
const m04 = read('web/src/modules/04-checkin-engine.js');
const m09 = read('web/src/modules/09-native-ops-backup.js');
const m17 = read('web/src/modules/17-local-gateway.js');
const m20 = read('web/src/modules/20-checkin-plugins.js');

test('P0-1: MainActivity ACT_JS parses cleanly and findCustomVariant is top-level (not nested inside findCustomExact)', () => {
  const js = extractJavaJs(mainJava, 'ACT_JS');
  assert.ok(js.length > 5000, 'ACT_JS extracted');
  const runnable = js
    .replaceAll('__ID__', '"test"')
    .replaceAll('__HINT__', '{}')
    .replaceAll('__MODE__', '"auto"');
  new vm.Script(runnable);
  const idxExact = js.indexOf('function findCustomExact(');
  const idxStrip = js.indexOf('function stripDynAmt(');
  const idxNorm = js.indexOf('function normCustomTxt(');
  const idxVar = js.indexOf('function findCustomVariant(');
  const endExact = (idxStrip > idxExact && idxStrip < idxNorm) ? idxStrip : idxNorm;
  assert.ok(idxExact > 0 && idxNorm > idxExact && idxVar > idxNorm, 'functions exist in order');
  assert.match(js.slice(idxExact, endExact), /return pick;\s*\}\s*$/);
});

test('P0-2: LoginActivity AUTOCK_JS parses cleanly and findCustomVariant is top-level', () => {
  const js = extractJavaJs(loginJava, 'AUTOCK_JS');
  assert.ok(js.length > 5000, 'AUTOCK_JS extracted');
  const runnable = js
    .replaceAll('__HINT__', '{}')
    .replaceAll('__START_URL__', '"https://example.com/checkin"');
  new vm.Script(runnable);
  const idxExact = js.indexOf('function findCustomExact(');
  const idxStrip = js.indexOf('function stripDynAmt(');
  const idxNorm = js.indexOf('function normCustomTxt(');
  const endExact = (idxStrip > idxExact && idxStrip < idxNorm) ? idxStrip : idxNorm;
  assert.ok(idxExact > 0 && idxNorm > idxExact);
  assert.match(js.slice(idxExact, endExact), /return pick;\s*\}\s*$/);
  assert.match(js, /if\(st>=400\)\{net\.err=/, 'AUTOCK_JS records HTTP >= 400 into net.err');
  assert.match(js, /netAlready:!!net\.al/, 'AUTOCK_JS passes netAlready in rp()');
  assert.match(js, /deepElFromPoint/, 'AUTOCK_JS regionPointCand pierces iframe/Shadow DOM');
});

test('P0-3: MainActivity ACT_JS has iframe-piercing deepElFromPoint, ensureRegionScroll, netPts & netAlUrl', () => {
  const js = extractJavaJs(mainJava, 'ACT_JS');
  assert.match(js, /deepElFromPoint/, 'ACT_JS has deepElFromPoint');
  assert.match(js, /ensureRegionScroll/, 'ACT_JS has ensureRegionScroll');
  assert.match(js, /netPts:net\.pts/, 'ACT_JS reports netPts');
  assert.match(js, /netAlUrl:net\.alUrl/, 'ACT_JS reports netAlUrl');
  assert.match(mainJava, /ERROR_UNSAFE_RESOURCE|ERROR_ABORTED|ERR_ABORTED|-3/, 'MainActivity ignores ERR_ABORTED in webAct');
  assert.match(mainJava, /getWebUaForOrigin/, 'MainActivity applies per-origin UA in pumpWebAct');
});

test('P0-4: LoginActivity preserves pickedRegionJson even without learnedCkUrl & saves sy scrollY', () => {
  assert.match(loginJava, /sy:Math\.max\(0,Math\.round\(window\.scrollY\|\|0\)\)/, 'showRegionOverlay saves scrollY');
  const idxPut = loginJava.indexOf('private void putLearnedExtras');
  const putBody = loginJava.slice(idxPut, idxPut + 1200);
  assert.ok(!/if\s*\(\s*learnedCkUrl\s*==\s*null\s*\)\s*return;/.test(putBody), 'putLearnedExtras does not early-return before pickedRegionJson');
});

test('P0-5: 01-core-bridge-state SHARED_FIELDS includes StationPack & checkinPath fields + ckBtnRegion check', () => {
  const m = /var SHARED_FIELDS\s*=\s*\[([\s\S]*?)\];/.exec(m01);
  assert.ok(m, 'SHARED_FIELDS found');
  for (const f of ['checkinPath', 'pluginCheckinMode', 'pluginCkPage', 'pluginCkApi', 'pluginCheckinPath', 'pluginLoginPath']) {
    assert.ok(m[1].includes("'" + f + "'"), 'SHARED_FIELDS missing ' + f);
  }
  const idxMan = m01.indexOf('function isUserManualCheckinPage');
  assert.match(m01.slice(idxMan, idxMan + 700), /normalizeCkRegion/, 'isUserManualCheckinPage checks ckBtnRegion');
});

test('P0-6: 04-checkin-engine manual browse commits reportCheckinResult BEFORE commitAcctRunner & avoids multi-account contamination', () => {
  const idxRep = m04.indexOf("reportCheckinResult(vstPost, before, r2, '已打开签到页（手动）'");
  assert.ok(idxRep > 0, 'manual browse reportCheckinResult(vstPost) found');
  const beforeBlock = m04.slice(Math.max(0, idxRep - 2600), idxRep);
  const afterBlock = m04.slice(idxRep, idxRep + 400);
  const idxCommit = afterBlock.indexOf('commitAcctRunner(vstPost');
  assert.ok(idxCommit > 0, 'commitAcctRunner(vstPost) follows reportCheckinResult(vstPost)');
  assert.match(beforeBlock, /saveTaughtCkPage\([^)]*skipAcctState:\s*true/, 'manual browse saveTaughtCkPage uses skipAcctState: true');
  assert.match(m04, /delete st\.ckFramePath;/, 'resetCkCfg clears ckFramePath');
  assert.match(m04, /else if \(r\.kind === 'skip'\)\s*\{\s*deferSkipN\+\+;\s*\}/, 'checkinAll counts r.kind === skip separately from failN');
});

test('P0-7: 04-checkin-engine saveCkCfg preserves pure ckBtnRegion when ckCfgBtn is blank', () => {
  const idxSave = m04.indexOf('function saveCkCfg(');
  const block = m04.slice(idxSave, idxSave + 3200);
  assert.match(block, /prevSel2|prevTxt2|hadBtn/, 'tracks previous selector/text before deleting ckBtnRegion');
  assert.match(block, /delete st\.ckBtnRegion/, 'still clears ckBtnRegion when user clears button or switches mode');
});

test('P1-1: 02-views-render recordCkIncome formats merged PTS dispText with 积分', () => {
  const idxInc = m02.indexOf('function recordCkIncome(');
  const block = m02.slice(idxInc, idxInc + 3600);
  assert.match(block, /curIso === 'PTS'[\s\S]{0,200}积分/, 'PTS merged dispText uses 积分');
});

test('P1-2: 03-adapters-refresh carryStaleLive preserves prev.points & pointsAt', () => {
  const idxCarry = m03.indexOf('function carryStaleLive(');
  const block = m03.slice(idxCarry, idxCarry + 900);
  assert.match(block, /prev\.points/, 'carryStaleLive preserves points');
  assert.match(block, /prev\.pointsAt/, 'carryStaleLive preserves pointsAt');
});

test('P1-3: 20-checkin-plugins spResetPackHealth uses | delimiter matching spHealthKey', () => {
  const idxReset = m20.indexOf('function spResetPackHealth(');
  const block = m20.slice(idxReset, idxReset + 450);
  assert.match(block, /'\|'/, 'spResetPackHealth uses | suffix');
  assert.ok(!block.includes("':' + packId"), 'spResetPackHealth does not use old : delimiter');
});

test('P1-4: 09-native-ops-backup & 17-local-gateway fixes', () => {
  assert.ok(!m09.includes('st.ckReloginUnconfirmedAt'), 'syncNativeMetaToAndroid does not leak root st.ckReloginUnconfirmedAt onto sub-accounts');
  assert.match(m09, /up\.banned/, 'consumeNativeBgUpdates consumes banned status');
  const idxAck = m17.indexOf('function applyGwExternalCheckinAcks');
  assert.match(m17.slice(idxAck, idxAck + 2200), /hitBusyDeferred/, 'applyGwExternalCheckinAcks does not skip busy-account acks');
  assert.match(m17, /function curDayKey\(\)/, 'copyGwBrowserSyncScript computes day key dynamically');
});

test('P1-5: Native BgPageExecLogic, BgTaskJobService, MirrorNativeKit, MirrorDbHelper, StationPackNative', () => {
  const idxPos = bgLogicJava.indexOf('cleanPos');
  assert.match(bgLogicJava.slice(idxPos, idxPos + 1000), /1000\.0|<= 1\.01/, 'BgPageExecLogic preserves normalized py float precision');
  assert.match(bgLogicJava, /netPts/, 'BgPageExecLogic handles netPts');
  assert.match(bgLogicJava, /netAlUrl/, 'BgPageExecLogic checks netAlUrl');
  assert.match(bgTaskJava, /windowDeferredCk/, 'BgTaskJobService skips KEY_DAILY_DONE_DAY when windowDeferredCk > 0');
  assert.match(kitJava, /curMin >= sMin && curMin <= eMin/, 'isWithinCheckinWindow end boundary inclusive (<= eMin)');
  assert.match(kitJava, /KEY_DAILY_DONE_DAY/, 'scheduleDailyAlarmOnly checks KEY_DAILY_DONE_DAY');
  assert.match(kitJava, /windowDeferredCk/, 'MirrorNativeKit tracks windowDeferredCk');
  assert.match(dbJava, /"ckFramePath"/, 'MirrorDbHelper passes ckFramePath');
  assert.match(dbJava, /"ckWindowStart"/, 'MirrorDbHelper passes ckWindowStart');
  assert.match(dbJava, /"plugin"/, 'MirrorDbHelper passes plugin');
  assert.match(spNativeJava, /cred\.optJSONArray\("keys"\)/, 'StationPackNative reads cred.keys');
});

if (!process.exitCode) {
  console.log(`ALL ${pass} CHECKIN DEEP FIX REGRESSION TESTS PASSED!`);
}
