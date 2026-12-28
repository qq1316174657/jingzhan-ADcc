// 签到全盘复查第二轮（Muse 终审 + Q 必修）：红测试探针场景。
// 纯函数真跑 + 跨层契约断言；并发交错集成场景在文末。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..', '..');
const src = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) pass++; else { fail++; console.log('FAIL', l); } };
const m03 = src('web/src/modules/03-adapters-refresh.js');
const m04 = src('web/src/modules/04-checkin-engine.js');
const m09 = src('web/src/modules/09-native-ops-backup.js');
const main = src('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const login = src('native-patch/src/com/adcc/relaypreview/LoginActivity.java');
const kit = src('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const bgLogic = src('native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java');
const bgRelogin = src('native-patch/src/com/adcc/relaypreview/BgReloginExecutor.java');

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
function loadFns(text, names, extra = {}) {
  const sb = Object.assign({ console }, extra);
  vm.createContext(sb);
  for (const n of names) {
    const code = extractFn(text, n);
    if (!code) return null;
    vm.runInContext(code, sb);
  }
  const out = {};
  for (const n of names) out[n] = vm.runInContext(n, sb);
  return out;
}

// ---- P0 路径失效重学：已点击结果原样采纳，绝不回落 manual/API ----
const adopt = loadFns(m04, ['ckCancelledAmbiguous', 'ckRelearnAdoptDecision']);
ok(!!adopt, 'P0 ckRelearnAdoptDecision 存在');
if (adopt) {
  const d = adopt.ckRelearnAdoptDecision;
  ok(d({ kind: 'unconfirmed', clicked: true, submitted: true, ambiguous: true }) === 'adopt', 'P0 重试已点击 ambiguous 原样采纳');
  ok(d({ kind: 'manual', clicked: true }) === 'adopt', 'P0 重试 clicked 即使 manual 也不回落');
  ok(d({ kind: 'fail', submitted: true }) === 'adopt', 'P0 重试 submitted 采纳');
  ok(d({ kind: 'expired', ambiguous: true }) === 'adopt', 'P0 重试 ambiguous 采纳');
  ok(d({ kind: 'done' }) === 'adopt' && d({ kind: 'already' }) === 'adopt', 'P0 重试 done/already 采纳');
  ok(d({ kind: 'manual', notSubmitted: true }) === 'adopt', 'P0 重试明确未提交 manual 采纳明示');
  ok(d({ kind: 'verify', notSubmitted: true }) === 'restore', 'P0 重试人机未提交恢复旧配置走 relay');
  ok(d({ kind: 'fail', notSubmitted: true }) === 'restore', 'P0 重试明确未提交失败恢复旧配置');
  ok(d(null) === 'restore', 'P0 重试无结果恢复');
}
ok(/ckRelearnAdoptDecision\(retry\)/.test(m04), 'P0 ckRelearnGenericOnce 用采纳判定');
ok(/submitted\s*=\s*true[\s\S]{0,200}ambiguous\s*=\s*true/.test(m04), 'P0 采纳已点击结果强制 submitted+ambiguous 保留守卫');
ok(/act2\.optBoolean\("clicked"/.test(kit) && /verdict2\.optBoolean\("ambiguous"/.test(kit), 'P0 后台 act2 clicked/ambiguous 原样采纳');
ok(!/if \("done"\.equals\(outcome2\) \|\| "already"\.equals\(outcome2\)\s*\n?\s*\|\| verdict2\.optBoolean\("needsBalanceVerify", false\)\)/.test(kit), 'P0 后台 act2 不再只采纳 done/already/needsBalanceVerify');

// ---- P1-1 强已签结构判定：子串/公告/历史/自定义可点钮不假标 ----
const strongF = loadFns(m04, ['ckStrongAlreadyText']);
ok(!!strongF, 'P1-1 ckStrongAlreadyText 存在');
if (strongF) {
  const s = strongF.ckStrongAlreadyText;
  ok(s('今日已签到') === true, '强: 今日已签到整句');
  ok(s('今日已领取') === true, '强: 今日已领取整句');
  ok(s('今日已签到，明日再来') === true, '强: 今日已签到+明日再来短后缀');
  ok(s('今日已领取额度明细') === false, '弱: 今日已领取额度明细子串不假标');
  ok(s('公告：今日已签到的用户请注意') === false, '弱: 公告含强词不假标');
  ok(s('历史记录 今日已签到') === false, '弱: 历史含强词不假标');
  ok(s("claimed today's reward yesterday") === false, '弱: claimed today+yesterday 不假标');
  ok(s('already claimed today') === true, '强: already claimed today 整句');
  ok(s('claimed today') === false, '弱: 裸 claimed today 不算强');
  ok(s('昨日已签到') === false, '弱: 昨日已签到不假标');
  ok(s('今日已签到'.repeat(6)) === false, '弱: 超长文本不假标');
  ok(s('已领取') === false, '弱: 裸已领取不算强');
}
const dryF = loadFns(m04, ['ckStrongAlreadyText', 'ckDryVerdict']);
if (dryF) {
  const v = dryF.ckDryVerdict;
  const disClaimed = v({ text: '已领取', btnDisabled: true, alreadyHint: true });
  ok(!(disClaimed && disClaimed.already), 'Q 禁用已领取（额度耗尽语义）不假标已签');
  const disSigned = v({ text: '已签到', btnDisabled: true, already: true, strongAlready: true });
  ok(!!(disSigned && disSigned.already), '禁用已签到按钮带结构强证据仍认已签（R1 口径）');
  const strongButEnabled = v({ text: '今日已签到', strongAlready: true, btnEnabled: true, triggerable: true, found: true });
  ok(!(strongButEnabled && strongButEnabled.already), 'P1-1 强文案+可点钮并存不判已签');
}
ok(main.includes('strongAlreadyStruct'), 'P1-1 ACT_JS 结构判定 strongAlreadyStruct');
ok(login.includes('strongAlreadyStruct') || login.includes('strongAlreadyPage'), 'P1-1 AUTOCK/学习结构判定');
ok(main.includes('hasClickableCkBtn'), 'P1-1 ACT 无任何可点签到钮（含自定义变体）检查');
ok(!main.includes("strongAlready:true,btnEnabled:false,btnDisabled:false,clicked:false,stepsUsed:stepsDone,navUsed:navd,expanded:subExpCnt+drawerOpened,text:'page-text'"), 'P1-1 ACT 全文正则 page-text 不再直接标强');
ok(login.includes('preStrong'), 'P1-1 纯页面学习点击前基线 preStrong');
ok(/!lc2\.preStrong|preStrong===false|!preStrong/.test(login), 'P1-1 学习须基线无强已签、点击后出现才学');
ok(bgLogic.includes('strongStruct'), 'P1-1 后台 mapResult 认结构强证据标记');
ok(/isReloginCk\(st\)[\s\S]{0,120}ckAlreadyStrong|ckAlreadyStrong[\s\S]{0,200}isReloginCk/.test(m03), 'Q 重登型排除页面文案落戳（ckAlreadyStrong）明示');

// ---- Q GET 学习副作用判别：状态查询不学 ----
ok(login.includes('isCkStatusQuery'), 'Q STEP_REC 状态查询判别 isCkStatusQuery');
ok(/isCkStatusQuery\(pq/.test(login), 'Q GET 状态查询不学接口');
const apiAllow = loadFns(m03, ['ckApiPathTokens', 'ckApiIsStatusQuery', 'ckLearnedApiAllowed']);
ok(!!apiAllow, 'Q ckLearnedApiAllowed 存在（落盘层二次判别）');
if (apiAllow) {
  const a = apiAllow.ckLearnedApiAllowed;
  ok(a({ url: 'https://x.example/api/checkin/status', method: 'GET' }) === false, 'Q GET /checkin/status 不学');
  ok(a({ url: 'https://x.example/api/user/checkin', method: 'GET' }) === false, 'Q GET 状态型 checkin 不学');
  ok(a({ url: 'https://x.example/api/checkin/claim', method: 'GET' }) === true, 'Q GET claim 型可学');
  ok(a({ url: 'https://x.example/api/checkin', method: 'POST' }) === true, 'Q POST checkin 可学');
  ok(a({ url: 'https://x.example/api/checkin/history', method: 'POST' }) === false, 'Q history 查询不学');
}

// ---- P1-2/P1-4 后台重登串号与 pwMode ----
ok(!/boolean pwMode = "password"\.equals\(mode\) \|\| st\.optBoolean\("hasPw", false\);/.test(bgRelogin), 'P1-4 pwMode 不覆盖 OAuth 模式');
ok(/"password"\.equals\(mode\) \|\| \(mode\.length\(\) == 0 && st\.optBoolean\("hasPw"/.test(bgRelogin), 'P1-4 仅 password 或模式未定+hasPw 才走密码');
ok(!bgRelogin.includes('saveOAuthCookieSnapshot(appCtx, sink.acctKey);\n                                catch'), 'P1-2 onPageFinished 不再提前存 OAuth 快照');
ok(bgRelogin.includes('identityVerified'), 'P1-2 身份核实后才存快照 identityVerified');
ok(bgRelogin.includes('rollbackOriginAcct'), 'P1-2 身份不一致回滚会话槽');
ok(/checkedInCb = "done"\.equals\(stage\)/.test(kit), 'P1-2 checkedInCb 须 stage=done');
ok(kit.includes('credUid.length() == 0'), 'P1-2 credUid 空不写凭据判定');
ok(/identityVerified[\s\S]{0,300}lsPatch|lsPatch[\s\S]{0,100}identityVerified/.test(kit) || kit.includes('if (identityVerified && credKey'), 'P1-2 凭据回收须身份核实');

// ---- P1-3 证据链：基线失效 delta / req2 新凭据 / 守卫释放 ----
ok(kit.includes('baselineFromPrev'), 'P1-3 beforeBal 失效时 prevBalance 基线 delta 路径');
ok(/req2\.put\("webToken", capTok\)|req2\.put\("webToken"/.test(kit), 'P1-3 req2 注入新凭据 webToken');
ok(/req2\.put\("cookie"/.test(kit), 'P1-3 req2 注入新鲜 cookie');
ok(kit.includes('guardRelease') || kit.includes('守卫释放'), 'P1-3 守卫释放条件明示');
ok(kit.includes('reloginNoEvidence'), 'P1-3 无 checked_in 站不天天 pending（无证据计数/降噪）');
ok(kit.includes('其他入账') || kit.includes('充值'), 'Q delta 污染披露文案不言之凿凿');

// ---- P1-5 自动开启：存量确认 / saveBgSyncForm / 仅签到成功 ----
const decideF = loadFns(m09, ['bgCheckinAutoEnableDecision']);
ok(!!decideF, 'P1-5 bgCheckinAutoEnableDecision 存在');
if (decideF) {
  const d = decideF.bgCheckinAutoEnableDecision;
  ok(d({ bgCheckin: false }) === 'enable', 'P1-5 新用户未表态 -> 自动开启');
  ok(d({ bgCheckin: false, bgCheckinExplicit: true }) === 'respect', 'P1-5 明确关闭 -> 尊重');
  ok(d({ bgCheckin: false, bgCheckinLegacy: true }) === 'confirm', 'P1-5 存量旧配置 -> 首次确认');
  ok(d({ bgCheckin: true }) === 'already', 'P1-5 已开启 -> 不重复');
  ok(d(null) === 'enable', 'P1-5 无配置 -> 自动开启');
}
ok(m09.includes('bgCheckinLegacy'), 'P1-5 存量迁移推断 bgCheckinLegacy');
ok(/nextCfg\.bgCheckin !== prevCfg\.bgCheckin/.test(m09), 'P1-5 saveBgSyncForm 只改时间不置 explicit（仅开关变化置）');
ok(m09.includes('appConfirm'), 'Q 存量自动开启首次确认弹窗');
ok(!/enableBgCheckinAfterManual\('learned'\)/.test(m03) || /ckAlreadyStrong[\s\S]{0,300}enableBgCheckinAfterManual/.test(m03), 'P1-5 学习落盘仅签到成功（强已签同步）才触发开启');

// ---- 并发交错集成场景（纯决策链真跑）----
const chain = loadFns(m04, ['ckGuardDecision', 'ckFallbackDecision', 'ckCancelledAmbiguous', 'ckRelearnAdoptDecision', 'ckGuardActionForOutcome', 'ckUnconfirmedScope']);
ok(!!chain, '并发交错决策函数齐备');
if (chain) {
  // 场景1：前台手动已点击 ambiguous -> 后台守卫 hold -> 前台补核证实未签才续跑
  ok(chain.ckGuardActionForOutcome({ clicked: true }) === 'mark', '交错1 前台已点击落守卫');
  ok(chain.ckGuardDecision({ guardTs: 1, evidence: { state: 'unknown' } }).action === 'hold', '交错1 后台/前台守卫 hold 不重提');
  ok(chain.ckGuardDecision({ guardTs: 1, evidence: { state: 'unchecked' } }).action === 'clear-proceed', '交错1 证实未签清守卫续跑（前台可补）');
  ok(chain.ckGuardDecision({ guardTs: 1, evidence: { state: 'claimed' } }).action === 'already', '交错1 流水证实已签落戳');
  // 场景2：后台重学已点击 -> 不回落 API/manual；前台 fallback 也不 relay
  const retry = { kind: 'unconfirmed', clicked: true, submitted: true, ambiguous: true };
  ok(chain.ckRelearnAdoptDecision(retry) === 'adopt', '交错2 重学已点击采纳');
  ok(chain.ckFallbackDecision({ gck: retry }).mode === 'none', '交错2 已提交不 relay 不回落');
  ok(chain.ckUnconfirmedScope(retry) === 'submitted', '交错2 unconfirmed 范围=submitted 只查状态');
  // 场景3：人机未提交 -> relay 续跑；与已提交交错时已提交优先
  ok(chain.ckFallbackDecision({ gck: { kind: 'unconfirmed', notSubmitted: true, resumeOk: true } }).mode === 'autock', '交错3 未提交人机续跑');
  ok(chain.ckRelearnAdoptDecision({ kind: 'verify', notSubmitted: true }) === 'restore', '交错3 重学人机恢复旧配置');
  // 场景4：重登无证据守卫 -> 次日/证实未签释放，不天天堵前台
  ok(chain.ckGuardDecision({ guardTs: 0, evidence: { state: 'unknown' } }).action === 'proceed', '交错4 守卫过期/新日放行');
}


// ---- 原生注入 JS 语法探针：ACT/AUTOCK/STEP_REC 抽出编译不运行 ----
function extractJavaJs(text, name) {
  const seg = (n) => {
    const mm = new RegExp(n + '\\s*=\\s*([\\s\\S]*?);\\s*\\n').exec(text);
    if (!mm) return null;
    return [...mm[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1])
      .map((l) => l.replace(/\\(.)/g, (a2, c) =>
        ({ n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"', "'": "'" }[c] || c))).join('');
  };
  const p1 = seg(name + '_1'), p2 = seg(name + '_2');
  if (p1 !== null && p2 !== null) return p1 + p2;
  return seg(name);
}
for (const [label, text, name] of [['ACT_JS', main, 'ACT_JS'], ['AUTOCK_JS', login, 'AUTOCK_JS'], ['STEP_REC_JS', login, 'STEP_REC_JS']]) {
  const js = extractJavaJs(text, name);
  ok(!!js && js.length > 1000, label + ' 可抽出');
  let compiles = false;
  try { new vm.Script(js); compiles = true; } catch (e) { console.log(label + ' compile error: ' + e.message); }
  ok(compiles, label + ' 语法编译通过');
}
ok(extractJavaJs(main, 'ACT_JS').includes('strongAlreadyStruct'), 'ACT_JS 含结构判定实现');
ok(extractJavaJs(login, 'STEP_REC_JS').includes('isCkStatusQuery'), 'STEP_REC 含状态查询判别实现');

console.log(`checkin-round2: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
