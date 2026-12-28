import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const mainJava = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const bgPageJava = read('native-patch/src/com/adcc/relaypreview/BgPageActExecutor.java');
const kitJava = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const alarmJava = read('native-patch/src/com/adcc/relaypreview/BgAlarmReceiver.java');
const dbJava = read('native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java');
const wsJava = read('native-patch/src/com/adcc/relaypreview/WorkspaceKit.java');
const js05 = read('web/src/modules/05-connectivity-probe.js');
const js07 = read('web/src/modules/07-station-modals-accounts.js');
const js09 = read('web/src/modules/09-native-ops-backup.js');

let passed = 0;
function t(name, fn) {
  fn();
  passed++;
  console.log('  OK ' + name);
}

t('1. MainActivity onResume resumes webActViews pool', () => {
  const onRes = mainJava.slice(mainJava.indexOf('protected void onResume()'), mainJava.indexOf('protected void onPause()'));
  assert.ok(onRes.includes('webActViews[i].onResume()'), 'onResume must resume webActViews pool');
});

t('2. switchStationAccount checks switchNativeAcctSession boolean receipt before LS sync', () => {
  const fnBody = js07.slice(js07.indexOf('function switchStationAccount'), js07.indexOf('function renderAcctSheetList'));
  assert.ok(fnBody.includes('swCookieOk = switchNativeAcctSession(st) !== false'),
    'switchStationAccount must inspect switchNativeAcctSession receipt');
  assert.ok(fnBody.includes('if (!swCookieOk)'),
    'switchStationAccount must retry and abort LS sync when cookie switch fails');
});

t('3. importBackupData advances credGen, clears tombstone, and uses Store.putSync', () => {
  const impStart = js09.indexOf('function importBackupData');
  const impBody = js09.slice(impStart, impStart + 12000);
  assert.ok(impBody.includes('delete mergedC.__authTombstoneGen'), 'import must clear stale tombstone');
  assert.ok(impBody.includes('mergedC.credGen = _baseImpGen + 1'), 'import must advance credGen');
  assert.ok(impBody.includes('Store.putSync(_ck, JSON.stringify(mergedC))'), 'import must sync-commit cred');
  assert.ok(impBody.includes('if (_putImpRes === false) throw new Error'), 'import must abort & rollback on putSync false');
});

t('4. Unauthenticated/keyless stations cannot lock manual protocol via row click or selectStationProto', () => {
  const sheetBody = js05.slice(js05.indexOf('function renderProtoSheet()'), js05.indexOf('function showProtoErrDetail'));
  assert.ok(sheetBody.includes('if (_hasKeyP) {'), 'protoSheetList must gate rowClick on _hasKeyP');
  const selBody = js05.slice(js05.indexOf('function selectStationProto'), js05.indexOf('function applyProtoDetectResult'));
  assert.ok(selBody.includes("typeof getCred === 'function' && typeof callKeysOf === 'function'"),
    'selectStationProto must gate manual lock on auth/key availability');
});

t('5. MirrorNativeKit & BgAlarmReceiver use synchronous commit() for BG updates and catch-up counters', () => {
  const ackSec = kitJava.slice(kitJava.indexOf('public static void ackBgUpdates'));
  assert.ok(!ackSec.includes('.apply()'), 'ackBgUpdates/Selective/consumeBgUpdatesJson must not use async .apply()');
  assert.ok(!alarmJava.includes('.apply()'), 'BgAlarmReceiver must not use async .apply()');
});

t('6. BgPageActExecutor & MainActivity.mergeAcctSetCookies await CookieManager barrier', () => {
  assert.ok(bgPageJava.includes('MainActivity.awaitCookieManagerBarrier(cmSave, org)'),
    'BgPageActExecutor must await CookieManager barrier before snapshot');
  const mergeBody = mainJava.slice(mainJava.indexOf('private void mergeAcctSetCookies'), mainJava.indexOf('private void cancelAllWebFetchInternal'));
  assert.ok(mergeBody.includes('awaitCookieManagerBarrier(cm, origin)'),
    'mergeAcctSetCookies must await CookieManager barrier');
});

t('7. MirrorDbHelper has zero INSERT OR REPLACE / CONFLICT_REPLACE', () => {
  assert.ok(!dbJava.includes('INSERT OR REPLACE'), 'MirrorDbHelper must not use INSERT OR REPLACE');
  assert.ok(!dbJava.includes('CONFLICT_REPLACE'), 'MirrorDbHelper must not use CONFLICT_REPLACE');
  assert.ok(dbJava.includes('insertedModels.add(mid)'), 'models_cache insert must deduplicate model_id');
});

t('8. WorkspaceKit phoneCheckRoot lock guard & phoneLaunchApp strict package whitelist', () => {
  const chkBody = wsJava.slice(wsJava.indexOf('public static JSONObject phoneCheckRoot'), wsJava.indexOf('public static JSONObject phoneListApps'));
  assert.ok(chkBody.includes('isSensitiveActionBlockedByLock(ctx)'), 'phoneCheckRoot must enforce lock guard');
  const launchBody = wsJava.slice(wsJava.indexOf('public static JSONObject phoneLaunchApp'), wsJava.indexOf('private static boolean isPurePrintableAscii'));
  assert.ok(launchBody.includes('^[A-Za-z][A-Za-z0-9_]*'), 'phoneLaunchApp must validate Android package name regex');
});

console.log(`ALL ${passed} full-security-audit checks passed.`);
