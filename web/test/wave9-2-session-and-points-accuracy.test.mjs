import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const m03 = read('web/src/modules/03-adapters-refresh.js');
const m04 = read('web/src/modules/04-checkin-engine.js');
const owe = read('native-patch/src/com/adcc/relaypreview/OffscreenWebExecutor.java');
const act = read('web/src/native/checkin-act-entry.js');
const ma = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');

assert.ok(m04.includes("if (isPeer && hasNativeLsOnlyClear()) pairs.__clearLsOnly = '1';")
  && m04.includes('var basePairs = isPeer ? {'),
  'A1: single-account syncAcctWebStorage preserves custom LS/SS keys');

const postRecSeg = m04.slice(m04.indexOf('if (rc1 && rc1.ok)'), m04.indexOf('expired-contradiction-downgraded'));
assert.ok(postRecSeg.includes('ckRes = isSub2b ? await ckSub2(st, cred2, before2, opts)')
  && !postRecSeg.includes('if (isSub2b) return await ckSub2('),
  'A2: post-recover checkin flows through final cross-verification');

assert.ok(m04.includes('_recSub2Retried: true') && m04.includes('/^authorization$/i.test(kClean)'),
  'A3: tryRecordedCkApi protects latest Bearer & refreshes on Sub2 401');

assert.ok(m04.includes("lastExpInfo = sres.info || ('GET sub2-' + style + ' 401');"),
  'A4: ckSub2 tries alternate style / page fallback before declaring expired');

assert.ok(!owe.includes("'total_credit'") && !owe.includes("'free_credit'") && !owe.includes("'credit_amount'")
  && owe.includes('BAD_URL=') && owe.includes('transactions?') && owe.includes('Array.isArray(o)'),
  'B1: READ_BAL_NET_HOOK_JS filters out totals, buckets, deltas and log endpoints');

assert.ok(!act.includes("'total_credit'") && !act.includes("'score'")
  && act.includes('EXPLICIT_POS=') && act.includes('总获得|总计|累计获得|获赠|赠送')
  && ma.includes('EXPLICIT_POS='),
  'B2: scanDomBal/scanStorageBal hardened and synced to MainActivity.java');

assert.ok(m03.includes('ptsExplicit: foundPtsExplicit') && m03.includes('var preferPts = !!(deepB.ptsExplicit'),
  'B3: fetchGenericWeb respects explicit points fields');

console.log('wave9-2-session-and-points-accuracy 7/7');
