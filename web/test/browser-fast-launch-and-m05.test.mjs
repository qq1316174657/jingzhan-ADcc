import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const m01 = read('web/src/modules/01-core-bridge-state.js');
const m02 = read('web/src/modules/02-views-render.js');
const m03 = read('web/src/modules/03-adapters-refresh.js');
const m04 = read('web/src/modules/04-checkin-engine.js');
const m07 = read('web/src/modules/07-station-modals-accounts.js');

let pass = 0;

// P3: doLoginInner caps pre-clean probe at 2200ms and launchBrowserLoginStateAction skips OAuth restore + caps LS sync for single-account
{
  assert.ok(m03.includes('sleepMs(2200).then(function () { if (_probeCtl) _probeCtl.stop(); return \'timeout\'; })'),
    'P3 doLoginInner pre-clean probe must have 2200ms hard cap');
  assert.ok(m03.includes("if (kind !== 'builtin_site') {"),
    'P1/P3 launchBrowserLoginStateAction skips blocking 4-origin OAuth restore for builtin_site');
  assert.ok(m03.includes('else await Promise.race([_lsSyncP, sleepMs(500)]);'),
    'P3 launchBrowserLoginStateAction caps single-account LS sync to 500ms');
  assert.ok(m07.includes('else await Promise.race([_keyLsP, sleepMs(500)]);'),
    'P3 openStationKeyPage caps single-account LS sync to 500ms');
  pass += 4;
}

// P4: manual openWebNative preempts background auto webLogin holding _webLoginGate
{
  assert.ok(m01.includes('preemptAutoWebLogin()'), 'P4 openWebNative calls preemptAutoWebLogin');
  assert.ok(m04.includes('function preemptAutoWebLogin()'), 'P4 04-checkin-engine defines preemptAutoWebLogin');
  assert.ok(m04.includes("reason: 'preempted_by_manual'"), 'P4 preemptAutoWebLogin resolves preempted auto login');
  pass += 3;
}

// M05: spend ledger trend chart renders CNY (¥) when only CNY entries exist
{
  const a = m02.indexOf('var _spendLedgerChartActiveIdx = -1;');
  const b = m02.indexOf('function setSpendLedgerBranch(', a);
  assert.ok(a >= 0 && b > a, 'spend ledger chart section found');
  const chartSrc = m02.slice(a, b);
  let statsHtml = '';
  const fakeEl = () => ({ style: {}, textContent: '', innerHTML: '', classList: { toggle: () => {} } });
  const statsEl = fakeEl();
  const titleEl = fakeEl();
  const svgWrap = fakeEl();
  const boxEl = fakeEl();
  const ctx = {
    Date, Number, Object, Array, Math,
    spendLedger: { entries: [{ day: '2027-01-01', amount: 7, currency: 'CNY', source: 'server' }] },
    spendLedgerChartDays: 7,
    fmtLocalDate: (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
    fmtNum: (n, dec) => Number(n).toFixed(dec),
    esc: (s) => String(s),
    document: {
      getElementById: (id) => ({
        spendLedgerChartBox: boxEl,
        spendLedgerChartSvg: svgWrap,
        spendLedgerChartTitle: titleEl,
        spendLedgerChartStats: statsEl,
      })[id] || null,
    },
  };
  vm.createContext(ctx);
  vm.runInContext(chartSrc, ctx);
  const todayDs = ctx.fmtLocalDate(new Date());
  ctx.renderSpendLedgerTrendChart(false, { byDayUsd: {}, byDayCny: { [todayDs]: 7 } });
  statsHtml = statsEl.innerHTML;
  assert.ok(statsHtml.includes('¥7.00'), 'M05 stats display shows ¥7.00 for CNY-only spend');
  assert.ok(!statsHtml.includes('$'), 'M05 stats display does not hardcode $ for CNY spend');
  assert.ok(svgWrap.innerHTML.includes('¥7.0'), 'M05 actual SVG bar label formats with ¥');
  assert.equal(ctx._spendLedgerChartCache.cur, 'CNY', 'M05 chart cache records CNY currency');
  pass += 4;
}

console.log(`browser-fast-launch-and-m05 ${pass}/${pass} passed`);
