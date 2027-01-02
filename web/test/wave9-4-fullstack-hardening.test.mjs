import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const m01 = read('web/src/modules/01-core-bridge-state.js');
const m02 = read('web/src/modules/02-views-render.js');
const m03 = read('web/src/modules/03-adapters-refresh.js');
const m04 = read('web/src/modules/04-checkin-engine.js');
const m06 = read('web/src/modules/06-relogin-daily.js');
const m09 = read('web/src/modules/09-native-ops-backup.js');
const s09 = read('web/src/styles/09-unified-refresh.css');
const act = read('web/src/native/checkin-act-entry.js');
const bpa = read('native-patch/src/com/adcc/relaypreview/BgPageActExecutor.java');
const bpl = read('native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java');
const mnk = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const ma = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const br = read('native-patch/src/com/adcc/relaypreview/BridgeRegistry.java');
const bgRs = read('rust-core/src/bg_engine.rs');
const prRs = read('rust-core/src/protocol.rs');
const epRs = read('rust-core/src/gateway/error_policy.rs');
const tsRs = read('rust-core/src/gateway/tests.rs');
const cbH = read('cloudbase/community-cloud/lib/handlers.js');

assert.ok(m01.includes('function getCredFresh(st)') && m01.includes('remarkHtml +') && s09.includes('#overviewWrap .m-remark'), 'W94+Remark');
assert.ok(m06.includes("var cInitRt = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};") && m02.includes('var diskSubC = getCredFresh(st);') && m03.includes("var cred = (typeof getCredFresh === 'function' ? getCredFresh(st) : getCred(st)) || {};"), 'W94 P0-1');
assert.ok(!bpa.includes('}\n            pairs.put("__clearSess", "1");') && bpa.includes('pairs.put("token", webToken);'), 'W94 P0-2');
assert.ok(act.includes('httpAuthRejected:true') && ma.includes('httpAuthRejected:true') && bpl.includes('if (clicked && act.optBoolean("httpAuthRejected", false))'), 'W94 P0-3');
assert.ok(mnk.includes('static void syncBgAcctLsFromCred(') && m04.includes('if (!org && !ak) { _acctLsSyncedSig = Object.create(null); return; }') && m09.includes("if (typeof invalidateAcctLsSyncCache === 'function') invalidateAcctLsSyncCache();"), 'W94 P0-4');
assert.ok(bgRs.includes('fn parse_jwt_exp_ms(tok: &str) -> Option<i64>') && bgRs.includes('fn extract_generic_points_val(root: &Value) -> Option<f64>') && prRs.includes('"remaining_credits"'), 'W94 P1-5/6');
assert.ok(epRs.includes('\\"max_tokens\\"') && !epRs.includes('"unsupported parameter: "max_tokens""') && tsRs.includes('r#"{"error":{"message":"当前会话已达100轮限制，请新开会话"}}"#') && tsRs.includes('r#"{"error":{"message":"已达到100轮对话限制，请新开会话"}}"#'), 'RUST-FIX');
for (const dead of ['connApiFetch', 'connApiFetchEx', 'connHasToken', 'connSaveToken(', 'ghApiFetch', 'hasGhToken', 'saveGhToken']) {
  assert.ok(!ma.includes(dead), 'W94 P2-7 pruned: ' + dead);
}
assert.ok(!br.includes('MainActivity.connApiFetch') && cbH.includes("crypto.randomBytes(12).toString('hex')"), 'W94 P2-7/8');
console.log('wave9-4-fullstack-hardening 9/9');
