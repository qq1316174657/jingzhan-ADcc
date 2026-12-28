import fs from 'node:fs';
import assert from 'node:assert';
const src = fs.readFileSync(new URL('../src/modules/04-checkin-engine.js', import.meta.url), 'utf8');
const main = fs.readFileSync(new URL('../../native-patch/src/com/adcc/relaypreview/MainActivity.java', import.meta.url), 'utf8');
function extract(name) {
  const i = src.indexOf('function ' + name + '(');
  assert(i >= 0, name + ' exists');
  let d = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; if (src[k] === '}' && --d === 0) return src.slice(i, k + 1); }
  throw new Error(name);
}
const ctx = {};
new Function('ctx', extract('ckDisplayPath') + extract('ckDryVerdict') + ';ctx.ckDisplayPath=ckDisplayPath;ctx.ckDryVerdict=ckDryVerdict;')(ctx);
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
// 已签禁用按钮 -> 绿色已签到不警告
let v = ctx.ckDryVerdict({ triggerable: true, found: true, btnDisabled: true, waitEnable: true, strongAlready: true, text: '今日已签到' });
ok(v.ok && v.already && v.text.startsWith('今日已签到'), 'already disabled green');
v = ctx.ckDryVerdict({ already: true, strongAlready: true, btnDisabled: true, text: '今日已签到' });
ok(v.ok && v.already, 'already flag first');
/* R1：文本层不覆盖显式 strongAlready=false */
v = ctx.ckDryVerdict({ already: true, strongAlready: false, btnDisabled: true, text: '今日已签到' });
ok(!v.already, 'explicit strong false not overridden by text');
// 真待启用仍警告但人话
v = ctx.ckDryVerdict({ waitEnable: true, btnDisabled: true, text: '立即签到' });
ok(!v.ok && v.text.includes('立即签到') && v.text.includes('不可点') && !v.text.includes('dry'), 'waitenable copy 带按钮文字');
// 没找到文案引导选页/圈选
v = ctx.ckDryVerdict({ needRegion: true, text: '没找到『立即签到』，请圈出点击区域' });
ok(!v.ok && v.text.includes('选页') && v.text.includes('圈选') && !v.text.includes('dry'), 'needregion copy');
// 可定位
v = ctx.ckDryVerdict({ triggerable: true, found: true, btnEnabled: true, matchedBy: 'text', text: '立即签到' });
ok(v.ok && v.text.includes('检测未实点'), 'locatable copy');
// URL 脱敏只留路径
ok(ctx.ckDisplayPath('/checkin/?user_id=1&token=SECRET') === '/checkin/', 'path strip query');
ok(ctx.ckDisplayPath('https://a.example/custom/benefits?token=SECRET#x') === '/custom/benefits', 'full url path only');
ok(!src.includes('dry未实点'), 'no dry copy in 04');
ok(src.includes("ckDisplayPath(st.ckPage)"), 'hub desc desensitized');
// 检测等待：needRegion dry 重试展开/滚动，cardOnly/waitEnable 放宽
ok(main.includes('if(DRY&&tr<14){tryExpandMenu();tryScrollScan();'), 'dry needRegion waits+expands');
ok(main.includes('tr<(DRY?10:20)'), 'dry cardOnly waits');
ok(main.includes('DRY&&s.waitEnable&&tr>=8'), 'dry waitEnable waits');
console.log('checkin-status-copy ' + n + '/' + n);
// 圈选落地 + 已签自动同步（源码证据）
const login = fs.readFileSync(new URL('../../native-patch/src/com/adcc/relaypreview/LoginActivity.java', import.meta.url), 'utf8');
const bg = fs.readFileSync(new URL('../../native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java', import.meta.url), 'utf8');
const meta = fs.readFileSync(new URL('../../native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java', import.meta.url), 'utf8');
assert(login.includes('touchstart') && login.includes('pickedRegion'), 'region touch+callback');
assert(login.includes('overflow') && login.includes('__jz_region_overlay'), 'region scroll lock overlay');
assert(meta.includes('ckBtnRegion'), 'region bg downlink');
assert(bg.includes('cleanRegion'), 'region bg exec');
assert(src.includes('强证据已签') && src.includes('markCheckinDone(st); saveStations();'), 'already auto sync');
console.log('region+already-sync 5/5');
