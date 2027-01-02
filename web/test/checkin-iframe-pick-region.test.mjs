import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function extractJavaString(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, 'start marker found: ' + startMarker);
  const e = endMarker ? src.indexOf(endMarker, s + startMarker.length) : src.length;
  assert.ok(e > s, 'end marker found: ' + endMarker);
  const seg = src.slice(s, e);
  const lits = seg.match(/"(?:\\.|[^"\\])*"/g) || [];
  return lits.map((l) => JSON.parse(l)).join('');
}

const laJava = read('native-patch/src/com/adcc/relaypreview/LoginActivity.java');
const maJava = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const bgJava = read('native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java');
const m03 = read('web/src/modules/03-adapters-refresh.js');

const pickJs = extractJavaString(laJava, 'private static final String PICK_ON_JS =', 'private static final String PICK_OFF_JS =');
const stepRecJs = extractJavaString(laJava, 'private static final String STEP_REC_JS =', 'private static final String PICK_ON_JS =');
const autockJs = extractJavaString(laJava, 'private static String AUTOCK_JS_1 =', 'private static final String STEP_REC_JS =');
const actJs = extractJavaString(maJava, '// ==ACT-JS-BEGIN==', 'static String actJs()');

let pass = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  pass++;
}

// 1. All 4 extracted inline JS bundles parse cleanly with zero syntax errors
new vm.Script(pickJs, { filename: 'PICK_ON_JS' });
new vm.Script(stepRecJs, { filename: 'STEP_REC_JS' });
new vm.Script(autockJs, { filename: 'AUTOCK_JS' });
new vm.Script(actJs, { filename: 'ACT_JS' });
pass += 4;

// 2. Fix 1: PICK_ON_JS showPickBox & extractAnchor add iframe frameOffsetOf
ok(pickJs.includes('function frameOffsetOf(el)') && pickJs.includes("left:'+(r.left+fo.x-3)+'px;top:'+(r.top+fo.y-3)+'px;"),
  'PICK_ON_JS showPickBox applies iframe frameOffsetOf (no skewed green box)');
ok(stepRecJs.includes('function frameOffsetOf(el)') && stepRecJs.includes('bl=b.left+fo.x,bt=b.top+fo.y'),
  'STEP_REC_JS extractAnchor converts iframe coords to top-level viewport coords');
ok(pickJs.includes('function attachTree(w,dp)'), 'PICK_ON_JS attaches nested same-origin iframes');

// 3. Fix 2: Dynamic amount button ($300 -> $320) save + match without breaking unrelated strict checks
ok(pickJs.includes("var saveTxt=(kwVal&&!/[\\/|]/.test(kwVal))?kwVal:pf.txt;"),
  'PICK_ON_JS confirm save uses clean kwVal as ckBtnText');
for (const [label, js] of [['ACT_JS', actJs], ['AUTOCK_JS', autockJs]]) {
  ok(js.includes('function stripDynAmt(s)'), `${label} defines stripDynAmt`);
  ok(js.includes('_qs=stripDynAmt(_qt),_hs=stripDynAmt(H.text)'), `${label} H.sel allows dynamic-amount stem match`);
  const fnSrc = js.slice(js.indexOf('function stripDynAmt(s)'), js.indexOf('function findCustomVariant()'));
  const sandbox = {
    AL: /已签到|今日已签|已领取/,
    BD: /退出|删除|充值|购买/,
  };
  vm.runInNewContext(fnSrc, sandbox);
  assert.equal(sandbox.customVariantKind(sandbox.normCustomTxt('签到领取 $320'), sandbox.normCustomTxt('签到领取 $300')), 'variant', `${label}: $300 -> $320 matches as variant`);
  assert.equal(sandbox.customVariantKind(sandbox.normCustomTxt('签到领取 $320'), sandbox.normCustomTxt('签到领取')), 'variant', `${label}: 签到领取 -> 签到领取 $320 matches as variant`);
  assert.equal(sandbox.customVariantKind(sandbox.normCustomTxt('领取星球能量'), sandbox.normCustomTxt('星球能量')), '', `${label}: unrelated extra text still rejected`);
  assert.equal(sandbox.customVariantKind(sandbox.normCustomTxt('签到领取 $300 明细'), sandbox.normCustomTxt('签到领取 $300')), '', `${label}: detail/history label rejected`);
  pass += 4;
}

// 4. Fix 3: findByAnchor & findStepEl use deepElFromPoint (no top-only D.elementFromPoint)
for (const [label, js] of [['ACT_JS', actJs], ['AUTOCK_JS', autockJs]]) {
  ok(!js.includes('D.elementFromPoint(wantPos.rx*vw,wantPos.ry*vh)') && js.includes('deepElFromPoint(wantPos.rx*vw,wantPos.ry*vh)'),
    `${label} findByAnchor uses deepElFromPoint`);
  ok(!js.includes('D.elementFromPoint(st.pos.rx*vwS,st.pos.ry*vhS)') && js.includes('deepElFromPoint(st.pos.rx*vwS,st.pos.ry*vhS)'),
    `${label} findStepEl uses deepElFromPoint`);
  ok(js.includes('var b=topRect(e);'), `${label} posScore uses topRect(e)`);
}

// 5. Fix 4: Region capture & replay (fsy/csy/csel/fx..fh/bsel/bkw) across all 4 sanitizers
ok(pickJs.includes('reg.fsy=') && pickJs.includes('reg.csy=') && pickJs.includes('reg.bsel='),
  'PICK_ON_JS showRegionPick captures iframe/container scroll & button anchor');
ok(autockJs.includes('rawR.fsy=') && autockJs.includes('rawR.csy=') && autockJs.includes('rawR.bsel='),
  'AUTOCK_JS showRegionOverlay captures iframe/container scroll & button anchor');
for (const [label, src] of [['LoginActivity', laJava], ['BgPageExecLogic', bgJava], ['03-adapters-refresh', m03]]) {
  ok(src.includes('fsy') && src.includes('csy') && src.includes('bsel') && src.includes('bkw'),
    `${label} region sanitizer preserves fsy/csy/bsel/bkw`);
}
for (const [label, js] of [['ACT_JS', actJs], ['AUTOCK_JS', autockJs]]) {
  ok(js.includes('if(reg.fsy>0)') && js.includes('if(reg.csy>0)'), `${label} ensureRegionScroll restores iframe & container scroll`);
  ok(js.includes('if(reg.bsel){'), `${label} regionBtnIn/regionAlreadyIn check bsel anchor first`);
}

console.log(`checkin-iframe-pick-region ${pass}/${pass}`);
