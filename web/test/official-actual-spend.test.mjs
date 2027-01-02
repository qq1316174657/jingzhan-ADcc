import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const m01 = read('web/src/modules/01-core-bridge-state.js');
const m02 = read('web/src/modules/02-views-render.js');
const m17 = read('web/src/modules/17-local-gateway.js');
const body = read('web/src/body.html');

let pass = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  pass++;
}

// 1. Balance delta guesses no longer enter spendLedger
ok(!m01.includes("recordSpendLedgerEntry(st, spent, { source: 'delta'"), '01 does not record balance-delta guesses into spendLedger');
ok(m02.includes("if (opts.source && opts.source !== 'server') return;"), 'recordSpendLedgerEntry rejects non-server sources');
ok(m02.includes("if (it.source !== 'server') return;"), 'aggregateSpendMetrics strictly counts official server entries');
ok(m02.includes('byDayCny: byDayCny'), 'aggregateSpendMetrics tracks official CNY daily series separately');

// 2. New API /api/log/self official quota sum fallback (zero extra requests)
ok(m02.includes('rSess._quotaSum = sumQuota') && m02.includes('today = Number(_logRes._quotaSum) / unit'),
  'New API falls back to official /api/log/self quota sum when /api/log/self/stat is absent');

// 3. Gateway analytics & log details use official station spend, zero token*price estimation
ok(!m17.includes('单次预估费用') && !m17.includes('预估消耗') && !m17.includes('按站点单价估算') && !m17.includes('预估额度消耗趋势'),
  '17-local-gateway removes all token*price estimate labels');
ok(m17.includes('function _gwCollectOfficialSpend(') && m17.includes('function _gwStationOfficialTodayCost('),
  '17-local-gateway aggregates official station actual spend');
ok(m17.includes('function _gwScheduleOfficialSpendRefresh('),
  '17-local-gateway schedules throttled official spend refresh after gateway requests');
ok(body.includes('>官网实扣</button>'), 'body.html gateway metric button labeled 官网实扣');

console.log(`official-actual-spend ${pass}/${pass}`);
