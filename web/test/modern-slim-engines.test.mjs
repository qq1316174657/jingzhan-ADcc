import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const appGradle = read('app/build.gradle.kts');
const manifest = read('app/src/main/AndroidManifest.xml');
const profBridge = read('app/src/main/java/com/adcc/relaypreview/WebViewProfileBridge.java');
const ctLauncher = read('app/src/main/java/com/adcc/relaypreview/CustomTabsLauncher.java');
const wmSched = read('app/src/main/java/com/adcc/relaypreview/MirrorWorkScheduler.java');
const wmWorker = read('app/src/main/java/com/adcc/relaypreview/MirrorBgWorker.java');
const ma = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const la = read('native-patch/src/com/adcc/relaypreview/LoginActivity.java');
const bpa = read('native-patch/src/com/adcc/relaypreview/BgPageActExecutor.java');
const bre = read('native-patch/src/com/adcc/relaypreview/BgReloginExecutor.java');
const mnk = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const bar = read('native-patch/src/com/adcc/relaypreview/BgAlarmReceiver.java');
const br = read('native-patch/src/com/adcc/relaypreview/BridgeRegistry.java');
const m01 = read('web/src/modules/01-core-bridge-state.js');
const m07 = read('web/src/modules/07-station-modals-accounts.js');
const m08 = read('web/src/modules/08-theme-gestures-motion.js');
const m19 = read('web/src/modules/19-community.js');

assert.ok(!appGradle.includes('compose-bom') && !appGradle.includes('kotlin.android')
  && appGradle.includes('androidx.webkit:webkit:1.12.1')
  && appGradle.includes('androidx.browser:browser:1.8.0')
  && appGradle.includes('androidx.work:work-runtime:2.9.1'),
  'MS-1: Lean Gradle with 3 modern AndroidX engines and 0 Compose/Kotlin bloat');
assert.ok(!fs.existsSync(path.join(ROOT, 'app/src/main/kotlin')),
  'MS-2: app/src/main/kotlin completely removed');

assert.ok(profBridge.includes('WebViewCompat.getProfile(webView)')
  && profBridge.includes('getOrCreateProfile(name)')
  && profBridge.includes('PROFILE_CM_CACHE')
  && bpa.includes('MainActivity.awaitCookieManagerBarrier(profileCmSave, org)')
  && bre.includes('MainActivity.awaitCookieManagerBarrier(profileCmSave, org)')
  && bre.includes('activeCm.flush()'),
  'MS-3: ProfileStore first-create safe getProfile + background barrier & flush');

assert.ok(la.includes('activeCookieManager = attachAccountWebViewProfile(webView, acctKey)')
  && ma.includes('resolveAccountProfileCookieManager(acctKey, false)')
  && ma.includes('resolveAccountProfileCookieManager(acctKey, true)')
  && ma.includes('resolveAccountProfileCookieManager(targetAcctKey, true)')
  && ma.includes('public boolean deleteAccountProfile(final String acctKey)')
  && br.includes('MainActivity.deleteAccountProfile')
  && m07.includes('MuseBridge.deleteAccountProfile('),
  'MS-4: ProfileStore closed loop (Station + OAuth + Upgrade migration + Reclaim)');

assert.ok(ctLauncher.includes('CustomTabsClient.getPackageName(ctx, PREFERRED_PACKAGES, true)')
  && la.includes('openWithCustomTabs(this, target, isUiNightMode(), true)')
  && ma.includes('com.adcc.relaypreview.CustomTabsLauncher'),
  'MS-5: Chrome Custom Tabs strictly prefers Chrome (ignoreDefault=true)');

assert.ok(wmSched.includes('ExistingPeriodicWorkPolicy.UPDATE') && wmWorker.includes('runBackgroundSyncAndCheckin')
  && mnk.includes('com.adcc.relaypreview.MirrorWorkScheduler')
  && bar.includes('enqueueCheckinCatchup'),
  'MS-6: WorkManager scheduler & worker wired into MirrorNativeKit & BgAlarmReceiver');

assert.ok(manifest.includes('android:enableOnBackInvokedCallback="true"')
  && ma.includes('public void setBackInterceptActive(final boolean active)')
  && ma.includes('private void syncPredictiveBackRegistration()')
  && br.includes('MainActivity.setBackInterceptActive')
  && m07.includes('MuseBridge.setBackInterceptActive(want)')
  && m01.includes('syncNativeBackIntercept()')
  && m08.includes('syncNativeBackIntercept()')
  && m19.includes('syncNativeBackIntercept(true)'),
  'MS-7: True Dynamic Predictive Back synced across JS layers/tabs/detail/community & native overlays');

assert.ok(m01.includes('function stationHasPaidTag(st)')
  && m01.includes("return { key: 'fam:付费中转', label: '付费中转', custom: false, order: 1 };"),
  'MS-8: Overview grouping by station type with dedicated 付费中转 top row');

console.log('modern-slim-engines 8/8');
