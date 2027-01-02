import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const source = (name) => fs.readFileSync(path.join(ROOT, 'web/src/modules', name), 'utf8');
const m01 = source('01-core-bridge-state.js');
const m02 = source('02-views-render.js');
const m03 = source('03-adapters-refresh.js');
const m07 = source('07-station-modals-accounts.js');
const m09 = source('09-native-ops-backup.js');

function section(src, start, end) {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `source section unavailable: ${start}`);
  return src.slice(a, b);
}
function declared(src, name, nextName) {
  return section(src, `  function ${name}(`, `  function ${nextName}(`);
}
const importFn = section(m09, '  function importBackupData(', '\n\n\n  /* 批二');
const noop = () => {};
let pass = 0;

function makeImportContext(initialStations = []) {
  const kv = new Map();
  const ls = new Map();
  const ctx = {
    console, URL, Date, Math, Map, Set, Intl,
    window: {}, document: { hidden: false },
    localStorage: {
      getItem: (k) => ls.get(k) ?? null,
      setItem: (k, v) => ls.set(k, String(v)),
      removeItem: (k) => ls.delete(k),
    },
    stations: structuredClone(initialStations),
    ckLedger: [],
    ckLedgerAgg: { days: {}, seen: {} },
    themeMode: 'auto', fxMode: 'full', displayScaleCfg: {}, toolsLeftCard: 'balance', hapticEnabled: true,
    bgSchedCfg: {}, autoRef: { enabled: false }, autoReloginCfg: { enabled: false }, autoCkCfg: {},
    SAFE_ENTITY_ID_RE: /^[A-Za-z0-9_-]{1,64}$/, overviewAccountPass: null, _uidSeq: 0,
    Store: {
      get: (k) => kv.get(k) ?? null,
      getFresh: (k) => kv.get(k) ?? null,
      put: (k, v) => { kv.set(k, v); return true; },
      putSync: (k, v) => { kv.set(k, v); return true; },
      del: (k) => kv.delete(k),
    },
    getCredFor: (st, a) => JSON.parse(kv.get(a.id === 'default' ? `cred_${st.id}` : `cred_${st.id}__${a.id}`) || '{}'),
    computeHasCred: (st) => {
      const c = JSON.parse(kv.get(st.activeAcctId === 'default' ? `cred_${st.id}` : `cred_${st.id}__${st.activeAcctId}`) || '{}');
      return Boolean(c.token || (c.keys && c.keys.length));
    },
    normalizeRemark: (x) => String(x || '').trim(),
    normalizeCustomGroup: (x) => String(x || '').trim(),
    normalizeCkSteps: (x) => (Array.isArray(x) ? x : []),
    hasCkSteps: (st) => Boolean(st.ckSteps?.length),
    normalizeCkAnchor: () => null,
    isCheckinDisabled: (st) => Boolean(st.checkinDisabled),
    saveStations: () => true,
    ckApiFirstImportValue: () => false,
    saveCkLedger: noop,
    hydrateAccountToStation: undefined,
    syncNativeProxyMap: noop, syncNativeMetaToAndroid: noop, closeBackupSheet: noop,
    renderAll: noop, doHaptic: noop, tipMsg: noop, setBackupFileNote: noop,
    saveAutoRef: noop, syncAutoRefRow: noop, saveAutoReloginCfg: noop, saveAutoCkCfg: noop,
    setThemeMode: noop, setFxMode: noop, saveDisplayScale: noop, applyDisplayScale: noop,
    TOOLS_CARD_LS: 'tools',
    APP_VERSION: 'test-only',
    getBackupOptions: () => ({}),
    isReloginCk: () => false,
    vaultKeyOf: undefined,
    activeAcctOf: undefined,
    BACKUP_MAX_UTF8_BYTES: 12 * 1024 * 1024,
    splitAndStoreStationCustomHeaders: noop,
    getMergedStationCustomHeaders: () => null,
    publicBackupHeaders: () => null,
  };
  vm.createContext(ctx);
  vm.runInContext(section(m01, '  var ACCT_FIELDS = [', '  /* 4.2.1-03'), ctx);
  vm.runInContext(section(m01, '  function genUniqueId(', '  /* ================= MirrorMotion'), ctx);
  return { ctx, kv, ls };
}

function loadImportFunctions(ctx) {
  const code = [
    declared(m01, 'credKeyOf', 'vaultKeyOf'),
    declared(m01, 'vaultKeyOf', 'acctKeyOf'),
    declared(m01, 'acctKeyOf', 'nativeRefreshLockKey'),
    declared(m01, 'ensureAccounts', 'activeAcctOf'),
    declared(m01, 'activeAcctOf', 'stationModelsOf'),
    declared(m01, 'acctById', 'acctByIdExact'),
    declared(m01, 'acctByIdExact', 'syncActiveToAccount'),
    declared(m01, 'syncActiveToAccount', 'hydrateAccountToStation'),
    declared(m01, 'hydrateAccountToStation', 'makeAcctRunner'),
    section(m01, '  function keysOf(', '  /* v4.0.90'),
    declared(m01, 'keyMetaOf', 'noteKeyResult'),
    declared(m03, 'isLoopbackHost', 'upHttps'),
    declared(m03, 'upHttps', 'siteOrigin'),
    declared(m03, 'siteOrigin', 'originOf'),
    section(m03, '  function originOf(', '  /* 接口地址归一'),
    declared(m03, 'apiBaseNorm', 'stationWebUrl'),
    declared(m07, 'effApiBase', 'probeBaseVariant'),
    declared(m09, 'sanitizeImportCkPage', 'sanitizeImportCkApi'),
    section(m09, '  function sanitizeImportCkApi(', '  /* v4.0.92'),
    declared(m09, 'sanitizeImportProxy', 'makeImportedSubAccount'),
    declared(m09, 'makeImportedSubAccount', 'importBackupData'),
    section(m09, '  function validateBackupData(', '  /* P1 导入确认披露'),
    importFn,
  ].join('\n');
  vm.runInContext(code, ctx);
}

function runAccountImport(existingAccounts, importLabels) {
  const { ctx, kv } = makeImportContext([{
    id: 'station1',
    name: 'Synthetic Station',
    siteUrl: 'https://station.example.invalid',
    type: 'newapi',
    activeAcctId: 'default',
    accounts: existingAccounts,
  }]);
  loadImportFunctions(ctx);
  const data = {
    schema: 'jingzhan-backup-v2',
    stations: [{
      origId: 'station1',
      name: 'Synthetic Station',
      siteUrl: 'https://station.example.invalid',
      accounts: importLabels.map((lbl, idx) => ({
        origId: idx === 0 ? 'src_a' : `src_${idx}`,
        label: lbl,
        acctKey: idx === 0 ? 'station1' : `station1__src_${idx}`,
        cred: { keys: [`SYNTHETIC_ACCOUNT_KEY_${idx + 1}`] },
      })),
    }],
  };
  assert.equal(ctx.validateBackupData(data, JSON.stringify(data).length).ok, true);
  const result = ctx.importBackupData(data, '', { encrypted: true });
  assert.equal(result.ok, true, result.error);
  return { ctx, kv, result };
}

// B01 Scenario 1: Two distinct source accounts with the same label must NOT merge into one slot
{
  const { ctx, kv, result } = runAccountImport(
    [{ id: 'default', label: '主号', checkin: 'todo' }],
    ['同名', '同名']
  );
  const st = ctx.stations[0];
  const imported = st.accounts.filter((a) => a.label === '同名');
  assert.equal(result.creds, 2, 'B01 both credential groups restored');
  assert.equal(imported.length, 2, 'B01 two same-label source accounts stay two distinct accounts');
  assert.equal(st.accounts.length, 3, 'B01 original main + 2 distinct imported accounts');
  const keys0 = JSON.parse(kv.get(ctx.credKeyOf(st, imported[0]))).keys;
  const keys1 = JSON.parse(kv.get(ctx.credKeyOf(st, imported[1]))).keys;
  assert.deepEqual(keys0, ['SYNTHETIC_ACCOUNT_KEY_1'], 'B01 slot 0 holds only source 1 key');
  assert.deepEqual(keys1, ['SYNTHETIC_ACCOUNT_KEY_2'], 'B01 slot 1 holds only source 2 key');
  pass += 5;
}

// B01 Scenario 2: Existing local account shares label with two imported accounts -> 1:1 reuse + 1 new
{
  const { ctx, kv } = runAccountImport(
    [{ id: 'default', label: '备用', checkin: 'todo' }],
    ['备用', '备用']
  );
  const st = ctx.stations[0];
  const sameLbl = st.accounts.filter((a) => a.label === '备用');
  assert.equal(sameLbl.length, 2, 'B01 local same-label account claimed at most once, second creates new slot');
  const k0 = JSON.parse(kv.get(ctx.credKeyOf(st, sameLbl[0]))).keys;
  const k1 = JSON.parse(kv.get(ctx.credKeyOf(st, sameLbl[1]))).keys;
  assert.equal(k0.length, 1, 'B01 first slot has 1 key');
  assert.equal(k1.length, 1, 'B01 second slot has 1 key');
  assert.notEqual(k0[0], k1[0], 'B01 keys stay isolated');
  pass += 4;
}

// B01 Control: Distinct labels remain distinct
{
  const { ctx } = runAccountImport(
    [{ id: 'default', label: '主号', checkin: 'todo' }],
    ['甲号', '乙号']
  );
  assert.equal(ctx.stations[0].accounts.length, 3, 'B01 distinct-label control retains 2 imported accounts');
  pass += 1;
}

// B09: USD-billed CNY-display spend ledger converts amount by usdRate and aligns currency/sym/dispText
{
  const ctx = {
    console, Date, Intl,
    spendLedger: { entries: [], serverSnap: {} },
    saveSpendLedger: noop,
    numberFormatters: {},
    activeAcctOf: (st) => st.accounts[0],
    acctKeyOf: (st) => st.id,
    acctDisplayName: (st) => st.name,
    todayStr: () => '2027-01-01',
    stationTodayStr: () => '2027-01-01',
  };
  vm.createContext(ctx);
  const code = [
    section(m01, '  function fmtNum(', '  /* v2.5.2 站点货币'),
    section(m01, '  var FIAT_META = {', '  function assetBucketOf('),
    section(m01, '  function dispVal(', '  function fmtNumHtml('),
    section(m02, 'function fmtSpendAmt(', 'function aggregateSpendMetrics('),
    section(m02, 'function aggregateSpendMetrics(', 'var _spendLedgerChartActiveIdx'),
  ].join('\n');
  vm.runInContext(code, ctx);

  // USD internal -> CNY display (rate=7)
  const stCnyDisp = { id: 'cny1', name: 'CNY display station', dispType: 'CNY', usdRate: 7, accounts: [{ id: 'default' }] };
  ctx.syncServerTodayCostToSpendLedger(stCnyDisp, 1);
  const e1 = ctx.spendLedger.entries[0];
  assert.equal(e1.currency, 'CNY', 'B09 stored currency matches displayKey CNY');
  assert.equal(e1.amount, 7, 'B09 amount converted by usdRate');
  assert.equal(e1.sym, '¥', 'B09 symbol matches CNY');
  assert.equal(e1.dispText, '¥7.00', 'B09 display text is ¥7.00');
  const agg1 = ctx.aggregateSpendMetrics();
  assert.equal(agg1.todayCny, 7, 'B09 aggregateSpendMetrics counts converted CNY');
  assert.equal(agg1.todayUsd, 0, 'B09 aggregateSpendMetrics does not double-count in USD');

  // Native CNY control
  ctx.spendLedger = { entries: [], serverSnap: {} };
  const stNativeCny = { id: 'native1', name: 'Native CNY', dispType: '', nativeCurrency: 'CNY', usdRate: 7, accounts: [{ id: 'default' }] };
  ctx.syncServerTodayCostToSpendLedger(stNativeCny, 7);
  const e2 = ctx.spendLedger.entries[0];
  assert.equal(e2.currency, 'CNY', 'B09 native CNY currency');
  assert.equal(e2.amount, 7, 'B09 native CNY not multiplied twice');
  assert.equal(e2.dispText, '¥7.00', 'B09 native CNY display');

  // Pure USD control
  ctx.spendLedger = { entries: [], serverSnap: {} };
  const stUsd = { id: 'usd1', name: 'USD station', dispType: 'USD', usdRate: 7, accounts: [{ id: 'default' }] };
  ctx.syncServerTodayCostToSpendLedger(stUsd, 1);
  const e3 = ctx.spendLedger.entries[0];
  assert.equal(e3.currency, 'USD', 'B09 USD currency');
  assert.equal(e3.amount, 1, 'B09 USD amount untouched');
  assert.equal(e3.sym, '$', 'B09 USD symbol');
  assert.equal(e3.dispText, '$1.00', 'B09 USD display');

  // Legacy mixed-record symbol calibration guard in renderSpendLedger
  assert.ok(
    m02.includes("var safeSym = g.currency === 'USD' ? '$' : (g.currency === 'CNY' ? '¥' : g.sym);"),
    'B09 renderSpendLedger guards legacy USD+¥ records by currency'
  );
  pass += 14;
}

console.log(`v6-audit-b01-b09-regressions ${pass}/${pass} passed`);
