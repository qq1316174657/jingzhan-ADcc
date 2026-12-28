// 签到全盘复查专项：新站学习 / 路径复用失效重学 / 后台静默（含重登型）/ 手动已签同步。
// 纯函数真跑 + 跨层契约断言（JS/Java/ACT_JS/STEP_REC_JS 同口径）。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..', '..');
const src = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(pkg, rel));
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) pass++; else { fail++; console.log('FAIL', l); } };

const m03 = src('web/src/modules/03-adapters-refresh.js');
const m04 = src('web/src/modules/04-checkin-engine.js');
const m09 = src('web/src/modules/09-native-ops-backup.js');
const main = src('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const login = src('native-patch/src/com/adcc/relaypreview/LoginActivity.java');
const kit = src('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const bgLogic = src('native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java');

function extractFn(text, name) {
  const m = new RegExp('function\\s+' + name + '\\s*\\(').exec(text);
  if (!m) return null;
  let i = text.indexOf('{', m.index), depth = 0, inStr = null, esc = false;
  for (; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === inStr) inStr = null; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(m.index, i + 1);
  }
  return null;
}
function loadFn(text, name, extra = {}) {
  const code = extractFn(text, name);
  if (!code) return null;
  const sb = Object.assign({ console }, extra);
  vm.createContext(sb);
  vm.runInContext(code + '\nthis.__fn = ' + name + ';', sb);
  return sb.__fn;
}

// ---- 1 手动已签强/弱证据分级（纯函数真跑）----
const strong = loadFn(m04, 'ckStrongAlreadyText');
ok(typeof strong === 'function', 'ckStrongAlreadyText 存在');
if (strong) {
  ok(strong('今日已签到') === true, '强: 今日已签到');
  ok(strong('今日已领取') === true, '强: 今日已领取');
  ok(strong('已完成今日签到') === true, '强: 已完成今日签到');
  ok(strong('Already checked in today') === true, '强: already checked in today');
  ok(strong('已签到') === false, '弱: 裸已签到不算强（须 disabled 按钮语境另判）');
  ok(strong('已领取额度明细') === false, '弱: 明细说明不算强');
  ok(strong('尚未签到') === false, '否定: 尚未签到不算强');
  ok(strong('未签到') === false, '否定: 未签到不算强');
  ok(strong('签到') === false, '弱: 签到按钮本身不算强');
  ok(strong('') === false, '弱: 空文本');
}
// ACT_JS 必须产出 strongAlready 且 disabled 弱信号不冒充强
ok(main.includes('strongAlready'), 'ACT_JS 产出 strongAlready');
ok(!/disabled-btn[^}]*strongAlready\s*:\s*true/.test(main), 'ACT disabled-btn 弱信号不标 strongAlready');
// 前台页面签到：强证据同步已签（非重登型），弱证据仍走流水
ok(m04.includes('strongAlready'), 'ckPageAct 消费 strongAlready');
ok(/strongAlready[\s\S]{0,400}markCheckinDone/.test(m04), '强证据落戳 markCheckinDone');
// 后台 mapResult：强证据 already，弱 already 仍 pending
ok(bgLogic.includes('strongAlready'), 'Bg mapResult 消费 strongAlready');
ok(/strongAlready[\s\S]{0,300}"already"/.test(bgLogic), 'Bg 强证据判 already');

// ---- 2 首次手动学习：GET 型 / 纯页面型 / login 模式 / iframe 层级 ----
ok(!login.includes("if(ml==='GET')return;"), 'STEP_REC 不再一刀切丢弃 GET 型签到');
ok(login.includes('framePath'), 'STEP_REC 记录 iframe 层级 framePath');
ok(/login[\s\S]{0,200}STEP_REC|STEP_REC[\s\S]{0,200}login/.test(login), 'login 模式同站页也注入学习记录器');
ok(login.includes('alreadyStrong'), 'learnedCheckin 回传今日已签强证据 alreadyStrong');
const normFrame = loadFn(m03, 'normalizeCkFramePath');
ok(typeof normFrame === 'function', 'normalizeCkFramePath 存在');
if (normFrame) {
  const f = normFrame([{ sel: 'iframe#ck', src: '/embed/checkin' }, { sel: 'iframe.inner', src: 'https://x.example/a' }]);
  ok(Array.isArray(f) && f.length === 2 && f[0].sel === 'iframe#ck', 'framePath 规范化保留层级');
  const badFrame = normFrame([{ sel: 'x'.repeat(500), src: 'javascript:alert(1)' }]);
  ok(badFrame === null || badFrame.length === 0, 'framePath 拒绝 javascript src 与超长选择器');
  ok(normFrame('nope') === null || (Array.isArray(normFrame('nope')) && normFrame('nope').length === 0), 'framePath 非数组安全');
  ok(normFrame(Array.from({ length: 9 }, (_, i) => ({ sel: 'iframe' + i, src: '/a' + i }))).length <= 4, 'framePath 层级上限 4');
}
ok(m03.includes('ckFramePath'), 'saveTaughtCkPage 落盘 ckFramePath');
ok(bgLogic.includes('framePath'), 'Bg buildHint 透传 framePath');
ok(m03.includes('h.framePath = framePath'), '前台 buildCkHint 透传 framePath');

// ---- 3 路径失效自动重学 ----
ok(m04.includes('ckRelearnGenericOnce') || m04.includes('relearn'), '前台路径失效通用重学重试存在');
ok(/learned[\s\S]{0,120}(clear|失效|重学)/i.test(m04), 'learned 路径失效清理/重学逻辑存在');

// ---- 4 后台静默：首次手动后自动开启，明确关闭尊重 ----
const decide = loadFn(m09, 'bgCheckinAutoEnableDecision');
ok(typeof decide === 'function', 'bgCheckinAutoEnableDecision 存在');
if (decide) {
  /* 第二轮：决策改四态，存量旧配置首次确认 */
  ok(decide({ bgCheckin: false }) === 'enable', '从未明确关闭 -> 自动开启');
  ok(decide({ bgCheckin: false, bgCheckinExplicit: true }) === 'respect', '明确关闭过 -> 尊重不开启');
  ok(decide({ bgCheckin: false, bgCheckinLegacy: true }) === 'confirm', '存量旧配置 -> 首次确认');
  ok(decide({ bgCheckin: true }) === 'already', '已开启 -> 不重复');
  ok(decide(null) === 'enable', '无配置 -> 自动开启');
}
ok(m09.includes('bgCheckinExplicit'), 'bgSchedCfg 记录明确选择标记');
ok(m09.includes('enableBgCheckinAfterManual'), '手动签到/学习成功后自动开启后台签到入口存在');
ok(!m04.includes('后台不自动重登'), '文案不再写后台不自动重登');
ok(!m09.includes('后台签到（默认关）'), '文案不再写后台签到默认关');

// ---- 5 重登型后台静默 ----
ok(exists('native-patch/src/com/adcc/relaypreview/BgReloginExecutor.java'), 'BgReloginExecutor 存在');
ok(!kit.includes('relogin_ck_fg_only'), 'MirrorNativeKit 不再以 relogin_ck_fg_only 排除后台重登');
ok(kit.includes('BgReloginExecutor'), 'MirrorNativeKit 接入后台重登执行器');
ok(m09.includes('loginUrl'), 'bgMeta 下发 loginUrl 供后台重登');
ok(m09.includes('reloginMode'), 'bgMeta 下发 reloginMode');
if (exists('native-patch/src/com/adcc/relaypreview/BgReloginExecutor.java')) {
  const bgRelogin = src('native-patch/src/com/adcc/relaypreview/BgReloginExecutor.java');
  ok(bgRelogin.includes('loginJs') || bgRelogin.includes('LOGIN_JS'), '后台重登复用 LOGIN_JS 协议');
  ok(bgRelogin.includes('interact'), '后台重登人机/2FA interact 回落 pending 不假报');
  ok(bgRelogin.includes('isMainResumed'), '后台重登前台活跃时避让不切槽');
}
ok(kit.includes('checked_in') || kit.includes('oauthCb'), '后台重登证据认 OAuth checked_in 回调');

console.log(`checkin-learn-bg: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
