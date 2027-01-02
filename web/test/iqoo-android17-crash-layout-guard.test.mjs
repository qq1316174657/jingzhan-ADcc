import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const m01 = read('web/src/modules/01-core-bridge-state.js');
const m07 = read('web/src/modules/07-station-modals-accounts.js');
const m08 = read('web/src/modules/08-theme-gestures-motion.js');
const m19 = read('web/src/modules/19-community.js');

let pass = 0;

// 1. flushSaveStations('durable') preserves 'durable' mode and triggers syncStationsNow in sqlite_only mode
{
  const a = m01.indexOf('  var _lastSavedStationsJson = null;');
  const b = m01.indexOf('  function finishRefreshSave()', a);
  assert.ok(a >= 0 && b > a, 'saveStations block found');
  const code = m01.slice(a, b);
  let syncNowCalls = 0;
  let syncAsyncCalls = 0;
  let metaSyncCalls = 0;
  let proxySyncCalls = 0;
  const ctx = {
    Date, Object, Array, JSON, setTimeout, clearTimeout,
    window: {
      MirrorDb: {
        isSqliteOnly: () => true,
        syncStationsNow: () => { syncNowCalls++; return true; },
        syncStationsAsync: () => { syncAsyncCalls++; },
      },
    },
    stations: [{ id: 's_new', name: 'New Relay', siteUrl: 'https://relay.example.com' }],
    _saveStationsT: null,
    refreshing: false,
    isAnyBatchActiveForSave: () => false,
    syncActiveToAccount: () => {},
    compactStationVerifyMap: () => {},
    isSensitiveHeaderKey: () => false,
    splitAndStoreStationCustomHeaders: () => {},
    syncNativeMetaToAndroid: () => { metaSyncCalls++; },
    syncNativeProxyMap: () => { proxySyncCalls++; },
    scheduleGatewayRouteSync: () => {},
    pushLocalDiag: () => {},
    diagSwallow: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const ok = ctx.saveStations('now');
  assert.equal(ok, true, 'saveStations("now") succeeds');
  assert.equal(syncNowCalls, 1, 'saveStations("now") invokes MirrorDb.syncStationsNow synchronously');
  assert.equal(syncAsyncCalls, 0, 'saveStations("now") does not duplicate async write after sync commit');
  assert.equal(metaSyncCalls, 1, 'saveStations("now") syncs native meta immediately');
  assert.equal(proxySyncCalls, 1, 'saveStations("now") syncs native proxy map immediately');
  pass += 5;
}

// 2. Keyboard height-only resize must NOT trigger applyDisplayScale() layout thrash
{
  const a = m08.indexOf('  var DISP_SCALE_LS =');
  const b = m08.indexOf('  window.__nativeDark =', a);
  assert.ok(a >= 0 && b > a, 'displayScale block found');
  const code = m08.slice(a, b);
  let resizeHandler = null;
  let scheduledTimers = [];
  let fontScale = 1.0;
  let setPropCount = 0;
  const ctx = {
    Number, Math, JSON, Object, Array, String, isFinite,
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {
      documentElement: {
        clientWidth: 390,
        classList: { toggle: () => {} },
        style: { setProperty: () => { setPropCount++; } },
      },
      getElementById: () => null,
    },
    window: {
      innerWidth: 390,
      innerHeight: 844,
      MuseBridge: { getSystemFontScale: () => fontScale },
      addEventListener: (ev, fn) => { if (ev === 'resize') resizeHandler = fn; },
    },
    MuseBridge: { getSystemFontScale: () => fontScale },
    setTimeout: (fn) => { scheduledTimers.push(fn); return scheduledTimers.length; },
    clearTimeout: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    diagSwallow: () => {},
    doHaptic: () => {},
    tipMsg: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  assert.equal(typeof resizeHandler, 'function', 'resize handler registered');
  assert.equal(typeof ctx.window.__jzOnNativeConfigChanged, 'function', '__jzOnNativeConfigChanged exposed');

  // Simulate soft keyboard opening: innerHeight shrinks 844 -> 500, innerWidth stays 390
  scheduledTimers = [];
  ctx.window.innerHeight = 500;
  resizeHandler();
  assert.equal(scheduledTimers.length, 0, 'height-only keyboard resize does NOT reschedule applyDisplayScale');

  // Simulate actual width change (orientation / fold / split-screen): 390 -> 430
  ctx.window.innerWidth = 430;
  ctx.document.documentElement.clientWidth = 430;
  resizeHandler();
  assert.equal(scheduledTimers.length, 1, 'real width change schedules applyDisplayScale');

  // Simulate native config change callback (fontScale/density)
  scheduledTimers = [];
  fontScale = 1.15;
  ctx.window.__jzOnNativeConfigChanged();
  assert.equal(scheduledTimers.length, 1, 'native config change schedules applyDisplayScale');
  pass += 5;
}

// 3. saveStation & communityDoAdd blur active input before close/render and stagger post-save refresh
{
  const saveIdx = m07.indexOf('function saveStation()');
  const saveBody = m07.slice(saveIdx, m07.indexOf('var _autoAdaptInFlight', saveIdx));
  assert.ok(saveBody.includes('document.activeElement.blur()'), 'saveStation blurs active input to dismiss IME cleanly');
  assert.ok(saveBody.indexOf('document.activeElement.blur()') < saveBody.lastIndexOf('closeEdit();'), 'saveStation blurs before closeEdit');
  assert.ok(saveBody.includes('}, 160);'), 'saveStation staggers post-save network refresh off transition frame');

  const cmIdx = m19.indexOf('function communityDoAdd(');
  const cmBody = m19.slice(cmIdx, cmIdx + 1800);
  assert.ok(cmBody.includes('document.activeElement.blur()'), 'communityDoAdd blurs active input before save/render');
  pass += 4;
}

console.log(`iqoo-android17-crash-layout-guard ${pass}/${pass} passed`);
