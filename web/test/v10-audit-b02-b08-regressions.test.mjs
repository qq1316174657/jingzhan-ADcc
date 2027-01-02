import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (n) => fs.readFileSync(path.join(ROOT, 'web/src/modules', n), 'utf8');
const core = read('01-core-bridge-state.js');
const views = read('02-views-render.js');
const gw = read('17-local-gateway.js');
const desk = read('22-account-desk.js');

function fn(src, name) {
  const r = new RegExp('^([ \\t]*)(?:async )?function ' + name + '\\(', 'm');
  const m = r.exec(src);
  assert.ok(m, name);
  const rest = src.slice(m.index + m[0].length);
  const end = new RegExp('^' + m[1] + '\\}', 'm').exec(rest);
  assert.ok(end, name + ' end');
  return src.slice(m.index, m.index + m[0].length + end.index + end[0].length);
}

let pass = 0;
const data = new Map();
const ctx = vm.createContext({
  console, Date, Intl, Math, Number, Map, Set, JSON, isFinite, setTimeout, clearTimeout,
  window: { addEventListener() {} },
  document: { hidden: false, addEventListener() {}, getElementById() { return null; } },
  localStorage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) },
  SPEND_LEDGER_LS: 'synthetic-spend',
  refreshing: false,
  stations: [],
  numberFormatters: {},
  activeAcctOf: (s) => s.accounts[0],
  acctDisplayName: (s) => s.name,
  ensureAccounts: (s) => s.accounts,
  todayStr: () => '2027-01-02',
  stationTodayStr: () => '2027-01-02',
  fmtMoney: (s, n) => String(n),
  billingModeOf: () => 'prepaid',
  loadAlertPrefs: () => ({ spikeWarn: true }),
  ckLedger: [],
});
vm.runInContext(core.slice(core.indexOf('  var FIAT_META ='), core.indexOf('  function fmtCompactTokensStr')), ctx);
for (const name of ['dispCur', 'acctKeyOf', 'fmtNum', 'parseSubscriptionExpireMs', 'subscriptionDaysLeft']) {
  vm.runInContext(fn(core, name), ctx);
}
vm.runInContext(views.slice(views.indexOf('var spendLedger ='), views.indexOf('var _spendLedgerChartActiveIdx')), ctx);
for (const name of ['_gwLocalDateKey', '_gwStationOfficialTodayCost', '_gwFormatStationOfficialTodayCost', '_gwCollectOfficialSpend', '_gwFmtOfficialSpendPair']) {
  vm.runInContext(fn(gw, name), ctx);
}
for (const name of ['spendIndex', 'forecast']) {
  vm.runInContext(fn(desk, name), ctx);
}

const stCny = {
  id: 'synth', name: 'Synthetic', dispType: 'CNY', usdRate: 7,
  accounts: [{ id: 'default', state: 'ok', live: { balance: 100, updatedAt: Date.now(), todayCost: 1, todayCostDay: '2027-01-02' } }],
};
const stUsd = { ...stCny, dispType: 'USD' };
function reset() { ctx.spendLedger = { entries: [], serverSnap: {}, archiveDays: {} }; ctx.stations = []; }

// v10-B03: 601 updates on same day collapse into 1 authoritative entry & 605 distinct days preserve totals via archiveDays
{
  reset();
  for (let i = 1; i <= 601; i++) ctx.syncServerTodayCostToSpendLedger(stUsd, i);
  assert.equal(ctx.spendLedger.entries.length, 1, 'B03 same-day authoritative sync collapses to 1 entry');
  assert.equal(ctx.aggregateSpendMetrics().todayUsd, 601, 'B03 todayUsd is exact 601');
  assert.equal(ctx.aggregateSpendMetrics().totalUsd, 601, 'B03 totalUsd is exact 601');
  ctx.syncServerTodayCostToSpendLedger(stUsd, 601);
  assert.equal(ctx.aggregateSpendMetrics().todayUsd, 601, 'B03 repeat refresh remains 601');

  // 605 distinct days -> 5 evicted to archiveDays, total remains 605
  reset();
  for (let d = 0; d < 605; d++) {
    const ds = new Date(Date.parse('2025-01-01T00:00:00Z') + d * 86400000).toISOString().slice(0, 10);
    ctx.stationTodayStr = () => ds;
    ctx.syncServerTodayCostToSpendLedger(stUsd, 1);
  }
  ctx.stationTodayStr = () => '2027-01-02';
  assert.equal(ctx.spendLedger.entries.length, 600, 'B03 entries capped at 600');
  assert.equal(ctx.aggregateSpendMetrics().totalUsd, 605, 'B03 archiveByKey preserves evicted totalUsd=605');

  // v17 B03-boundary: 601 distinct accounts on same day, repeated unchanged refreshes must stay 601 (never 602 / 1202)
  reset();
  const runners = [];
  for (let i = 0; i < 601; i++) {
    const acct = { id: i % 2 ? 'sub' : 'default' };
    const s = { ...stUsd, id: 'station_' + Math.floor(i / 2), accounts: [acct], _acctRef: acct };
    runners.push(s);
    ctx.syncServerTodayCostToSpendLedger(s, 1);
  }
  assert.equal(ctx.aggregateSpendMetrics().todayUsd, 601, 'B03-boundary initial 601 accounts = 601');
  ctx.syncServerTodayCostToSpendLedger(runners[0], 1);
  assert.equal(ctx.aggregateSpendMetrics().todayUsd, 601, 'B03-boundary repeat first archived account stays 601');
  for (const s of runners) ctx.syncServerTodayCostToSpendLedger(s, 1);
  assert.equal(ctx.aggregateSpendMetrics().todayUsd, 601, 'B03-boundary full second refresh stays 601');

  // v17 B05-archive-boundary: refunding archived account to 0 deducts its archived contribution (601 -> 600)
  ctx.syncServerTodayCostToSpendLedger(runners[0], 0);
  assert.equal(ctx.aggregateSpendMetrics().todayUsd, 600, 'B05-archive-boundary refund archived account to 0 -> 600');
  // Updating archived account upward (1 -> 3) also deducts old archived $1 and adds $3 (600 -> 602)
  ctx.syncServerTodayCostToSpendLedger(runners[1], 3);
  assert.equal(ctx.aggregateSpendMetrics().todayUsd, 602, 'B05-archive-boundary update archived account 1 -> 3 -> 602');
  pass += 11;
}

// v10-B04: CNY display gateway has zero double accounting & 7-day forecast succeeds
{
  reset();
  ctx.stations = [stCny];
  ctx._gwLocalDateKey = () => '2027-01-02';
  ctx.syncServerTodayCostToSpendLedger(stCny, 1);
  const entry = ctx.spendLedger.entries[0];
  const total = ctx._gwCollectOfficialSpend('today', {});
  assert.equal(entry.amount, 7, 'B04 ledger records ¥7');
  assert.equal(entry.currency, 'CNY', 'B04 ledger currency CNY');
  assert.equal(total.sumUsd, 0, 'B04 gateway does not double-count in USD');
  assert.equal(total.sumCny, 7, 'B04 gateway counts ¥7 once');
  assert.equal(ctx._gwFmtOfficialSpendPair(total.sumUsd, total.sumCny), '¥7.00', 'B04 gateway pair shows ¥7.00');
  assert.equal(ctx._gwFormatStationOfficialTodayCost(stCny), '¥7.00（官网今日实扣）', 'B04 station helper shows ¥7.00');

  reset();
  for (let i = 1; i <= 7; i++) {
    const day = new Date(Date.parse('2027-01-02T00:00:00Z') - i * 86400000).toISOString().slice(0, 10);
    ctx.stationTodayStr = () => day;
    ctx.syncServerTodayCostToSpendLedger(stCny, 1);
  }
  ctx.stationTodayStr = () => '2027-01-02';
  const fcCny = ctx.forecast({ st: stCny, acct: stCny.accounts[0], key: 'synth' }, ctx.spendIndex());
  assert.match(fcCny, /100\.0 天/, 'B04 CNY display 7-day forecast works (100.0 天)');
  pass += 7;
}

// v10-B05: Downward authoritative correction 10 -> 8 -> 9 -> 0
{
  reset();
  ctx.syncServerTodayCostToSpendLedger(stUsd, 10);
  assert.equal(ctx.aggregateSpendMetrics().todayUsd, 10);
  ctx.syncServerTodayCostToSpendLedger(stUsd, 8);
  assert.equal(ctx.aggregateSpendMetrics().todayUsd, 8, 'B05 downward correction 10 -> 8 applied');
  assert.equal(ctx.spendLedger.serverSnap['synth|2027-01-02'], 8);
  ctx.syncServerTodayCostToSpendLedger(stUsd, 9);
  assert.equal(ctx.aggregateSpendMetrics().todayUsd, 9, 'B05 subsequent correction 8 -> 9 applied');
  ctx.syncServerTodayCostToSpendLedger(stUsd, 0);
  assert.equal(ctx.aggregateSpendMetrics().todayUsd, 0, 'B05 full refund to 0 applied');
  assert.equal(ctx.spendLedger.serverSnap['synth|2027-01-02'], 0);
  pass += 6;
}

// v10-B02, B06, B07: Backup import regressions (ckDelaySec, idempotent same-label re-import, historical days retention)
{
  const fixture = fs.readFileSync(path.join(ROOT, 'web/test/v6-audit-b01-b09-regressions.test.mjs'), 'utf8');
  const start = fixture.indexOf('const source =');
  const end = fixture.indexOf('function runAccountImport');
  const outer = vm.createContext({ fs, path, vm, assert, console, structuredClone, ROOT, URL });
  vm.runInContext(fixture.slice(start, end) + '\nglobalThis.make = makeImportContext; globalThis.load = loadImportFunctions;', outer);
  function importSetup(initial = []) {
    const h = outer.make(initial);
    outer.load(h.ctx);
    return h;
  }
  function stationItem() {
    return {
      origId: 'src_station', name: 'Synthetic', siteUrl: 'https://station.example.invalid',
      ckDelaySec: 10,
      accounts: [{ origId: 'default', label: '主号', acctKey: 'src_station' }],
    };
  }
  function doImport(h, item, extra = {}) {
    const input = { schema: 'jingzhan-backup-v2', stations: [item], ...extra };
    assert.equal(h.ctx.validateBackupData(input, JSON.stringify(input).length).ok, true);
    const r = h.ctx.importBackupData(input, '', {});
    assert.equal(r.ok, true, r.error);
    return r;
  }

  // B06: clean-device import restores ckDelaySec=10
  const h5 = importSetup();
  doImport(h5, stationItem());
  assert.equal(h5.ctx.stations[0].ckDelaySec, 10, 'B06 clean-device import preserves ckDelaySec=10');

  // B07: repeated same-label import is idempotent (2 -> 2 -> 2)
  const h6 = importSetup();
  const item6 = stationItem();
  item6.accounts = [
    { origId: 'default', label: '同名', acctKey: 'src_station' },
    { origId: 'sub1', label: '同名', acctKey: 'src_station__sub1' },
  ];
  doImport(h6, item6);
  assert.equal(h6.ctx.stations[0].accounts.length, 2, 'B07 first import creates 2 accounts');
  doImport(h6, item6);
  assert.equal(h6.ctx.stations[0].accounts.length, 2, 'B07 second import stays 2 accounts');
  doImport(h6, item6);
  assert.equal(h6.ctx.stations[0].accounts.length, 2, 'B07 third import stays 2 accounts');

  // B02: ledger import preserves archived historical days ($50 + $2 + $1 = $53)
  const h7 = importSetup();
  h7.ctx.saveCkLedger = () => true;
  h7.ctx.saveCkLedgerAgg = () => true;
  vm.runInContext(fn(views, 'ckLedgerSeenKey') + '\n' + fn(views, 'upsertCkLedgerAggEntry'), h7.ctx);
  h7.ctx.ckLedgerAgg = {
    days: { '2026-01-01': { usd: 50, cnt: 1, allCnt: 1 } },
    seen: { 'older|2026-01-01': { day: '2026-01-01', usd: 50, nonUsd: false } },
  };
  h7.ctx.upsertCkLedgerAggEntry({ acctKey: 'recent', day: '2027-01-01', usd: 2, currency: 'USD' });
  assert.equal(h7.ctx.ckLedgerAgg.seen['older|2026-01-01'], undefined, 'B02 old seen pruned by 90d retention');
  assert.equal(h7.ctx.ckLedgerAgg.days['2026-01-01'].usd, 50, 'B02 archived historical day retained before import');
  doImport(h7, stationItem(), {
    ledger: [{ day: '2027-01-02', acctKey: 'src_station', stId: 'src_station', usd: 1, origAmt: 1, currency: 'USD' }],
  });
  assert.equal(h7.ctx.ckLedgerAgg.days['2026-01-01'].usd, 50, 'B02 archived historical $50 survives import');
  assert.equal(h7.ctx.ckLedgerAgg.days['2027-01-01'].usd, 2, 'B02 recent $2 survives import');
  assert.equal(h7.ctx.ckLedgerAgg.days['2027-01-02'].usd, 1, 'B02 imported $1 added');
  const sumAll = Object.values(h7.ctx.ckLedgerAgg.days).reduce((s, d) => s + Number(d.usd || 0), 0);
  assert.equal(sumAll, 53, 'B02 total historical + recent + imported = $53');

  // v17 B02-overlap-boundary: restoring own historical $50 backup after seen naturally expires must stay $50 (not $100)
  const hOverlap = importSetup([{
    id: 'src_station', name: 'Synthetic', siteUrl: 'https://station.example.invalid',
    activeAcctId: 'default', accounts: [{ id: 'default', label: '主号' }],
  }]);
  hOverlap.ctx.saveCkLedger = () => true;
  hOverlap.ctx.saveCkLedgerAgg = () => true;
  vm.runInContext(fn(views, 'ckLedgerSeenKey') + '\n' + fn(views, 'upsertCkLedgerAggEntry'), hOverlap.ctx);
  hOverlap.ctx.ckLedgerAgg = {
    days: { '2026-01-01': { usd: 50, cnt: 1, allCnt: 1 } },
    seen: { 'src_station|2026-01-01': { day: '2026-01-01', usd: 50, nonUsd: false } },
  };
  hOverlap.ctx.upsertCkLedgerAggEntry({ acctKey: 'recent', day: '2027-01-01', usd: 2, currency: 'USD' });
  assert.equal(hOverlap.ctx.ckLedgerAgg.seen['src_station|2026-01-01'], undefined, 'B02-overlap old seen pruned');
  doImport(hOverlap, stationItem(), {
    ledger: [{ day: '2026-01-01', acctKey: 'src_station', stId: 'src_station', usd: 50, origAmt: 50, currency: 'USD' }],
  });
  assert.equal(hOverlap.ctx.ckLedgerAgg.days['2026-01-01'].usd, 50, 'B02-overlap historical $50 not double-counted');
  pass += 12;
}

// v10-B08: parseSubscriptionExpireMs parses YYYY-MM-DD at local midnight (00:00:00 local)
{
  const expectedLocalMidnight = new Date(2027, 0, 10, 0, 0, 0, 0).getTime();
  assert.equal(ctx.parseSubscriptionExpireMs('2027-01-10'), expectedLocalMidnight, 'B08 YYYY-MM-DD parsed at local midnight');
  const origNow = Date.now;
  try {
    Date.now = () => new Date(2027, 0, 10, 1, 0, 0, 0).getTime();
    assert.equal(ctx.subscriptionDaysLeft({ subExpireAt: '2027-01-10' }), 0, 'B08 at local 01:00 on expiry day -> 0 days (expired)');
    Date.now = () => new Date(2027, 0, 7, 1, 0, 0, 0).getTime();
    assert.equal(ctx.subscriptionDaysLeft({ subExpireAt: '2027-01-10' }), 3, 'B08 2d23h before local midnight -> 3 days');
  } finally {
    Date.now = origNow;
  }
  pass += 3;
}

console.log(`v10-audit-b02-b08-regressions ${pass}/${pass} passed`);
