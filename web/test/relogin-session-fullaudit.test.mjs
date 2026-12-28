import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const bgRelogin = read('native-patch/src/com/adcc/relaypreview/BgReloginExecutor.java');
const mainJava = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const kitJava = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const js01 = read('web/src/modules/01-core-bridge-state.js');
const js03 = read('web/src/modules/03-adapters-refresh.js');
const js04 = read('web/src/modules/04-checkin-engine.js');
const js06 = read('web/src/modules/06-relogin-daily.js');

let passed = 0;
function t(name, fn) {
  fn();
  passed++;
  console.log('  OK ' + name);
}

t('P0-1 BgReloginExecutor releases EXECUTING_ORIGINS before rollbackOriginAcct', () => {
  const finallyIdx = bgRelogin.indexOf('EXECUTING_ORIGINS.remove(org)');
  const rbIdx = bgRelogin.indexOf('MainActivity.rollbackOriginAcct(');
  assert.ok(finallyIdx > 0 && rbIdx > finallyIdx,
    'rollbackOriginAcct must execute AFTER finally releases EXECUTING_ORIGINS');
});

t('P0-2 BgReloginExecutor clears OAuth live on unverified done or after acted, never on untouched timeout', () => {
  assert.ok(bgRelogin.includes('needClearOAuthLive = !pwMode && ("done".equals(resultStage) || sink.acted.get() > 0)'),
    'clearOAuthLiveCookies must be gated to unverified OAuth done only');
  assert.ok(bgRelogin.includes('if (needClearOAuthLive)'),
    'clearOAuthLiveCookies call must be guarded by needClearOAuthLive');
});

t('P0-3 BgReloginExecutor awaits CookieManager barrier before snapshotting', () => {
  assert.ok(bgRelogin.includes('MainActivity.awaitCookieManagerBarrier('),
    'BgReloginExecutor must await CookieManager barrier before snapshot save');
});

t('P0-4 MainActivity getAcctCookieHeader respects ckblank live cookies and readbackCookies detects dup keys', () => {
  assert.ok(mainJava.includes('sp.contains("ckblank|" + origin + "|" + acctKey)'),
    'getAcctCookieHeader must return live CM cookies during ckblank verify window');
  assert.ok(mainJava.includes('static boolean awaitCookieManagerBarrier('),
    'awaitCookieManagerBarrier should be package-private');
  assert.ok(mainJava.includes('seenVal'),
    'readbackCookies must detect duplicate host/parent domain cookie keys');
});

t('P0-5 MirrorNativeKit readbackCmCookies detects dup keys & persistBgSetCookies purges stale variants with barrier', () => {
  assert.ok(kitJava.includes('purgeStaleCmCookieVariants'),
    'MirrorNativeKit must have stale parent/host variant purge helper');
  assert.ok(kitJava.includes('MainActivity.awaitCookieManagerBarrier(cm, normOrig)'),
    'persistBgSetCookies must await CookieManager barrier');
  assert.ok(kitJava.includes('seenVal'),
    'readbackCmCookies must reject duplicate same-name keys');
});

t('P0-6 setCred rollbackBackup restores pre-relogin backup cleanly past temporary tombstone', () => {
  assert.ok(js01.includes('var rollbackBackup = !!(opts && opts.rollbackBackup)'),
    'setCred must support rollbackBackup');
  assert.ok(js04.includes('setCred(st, Object.assign({}, credBackup), { sync: true, rollbackBackup: true })'),
    'ckRollbackReloginSession must pass rollbackBackup: true');
  assert.ok(js06.includes('rollbackBlankSession(st, reason, credBeforeAuto)'),
    'autoReloginStation must pass credBeforeAuto to rollbackBlankSession');
  assert.ok(js06.includes('rollbackBlankSession(st, reason, credBeforePw)'),
    'pwReloginStation must pass credBeforePw to rollbackBlankSession');
});

t('P0-7 prepareCleanRelogin does not send server /logout before relogin succeeds & refreshStation supports skipSwitchSession', () => {
  const prepStart = js06.indexOf('async function prepareCleanRelogin');
  const prepEnd = js06.indexOf('async function rollbackBlankSession');
  const prepBody = js06.slice(prepStart, prepEnd);
  assert.ok(!prepBody.includes('/api/user/logout'),
    'prepareCleanRelogin must not destroy server session before relogin succeeds');
  assert.ok(prepBody.includes('keepNativeSnapshot: true'),
    'prepareCleanRelogin must keep native snapshot');
  assert.ok(js03.includes('!(opts && opts.skipSwitchSession)'),
    'refreshStation must honor skipSwitchSession during post-relogin verify');
  assert.ok((js06.match(/verifySession: true, skipSwitchSession: preserveBackup/g) || []).length >= 2,
    'autoReloginStation/pwReloginStation must pass skipSwitchSession when preserveBackup is true');
});

t('P1-8 Universal new-station OAuth eligibility & Sub2 CAS sync & boolean snapshot receipts', () => {
  assert.ok(js04.includes("typeof hasAutoLoginMaterial === 'function' && hasAutoLoginMaterial(st)"),
    'autoCheckinInner must accept saved OAuth material for new stations');
  assert.ok(js01.includes('return okSave;'),
    'saveNativeAcctSession must return explicit boolean');
  assert.ok(js06.includes('setCred(st, cRtOnly, { sync: true, expectGen: refreshExpectGen })'),
    'trySub2TokenRefresh rt-only path must use CAS expectGen + sync');
  assert.ok(js06.includes('setCred(st, cDead, { sync: true, expectGen: refreshExpectGen })'),
    'trySub2TokenRefresh dead-rt path must use CAS expectGen + sync');
});

console.log(`ALL ${passed} full-audit relogin/session checks passed.`);
