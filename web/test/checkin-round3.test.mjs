// 签到全盘复查第三轮小修（复审残余 R1-R5）：红测试探针。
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
const bgPage = src('native-patch/src/com/adcc/relaypreview/BgPageActExecutor.java');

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

// ---- R1 dry 判定只认 strongAlready，文本层不覆盖显式 false ----
const dryF = loadFns(m04, ['ckStrongAlreadyText', 'ckDryVerdict']);
ok(!!dryF, 'R1 ckDryVerdict 存在');
if (dryF) {
  const v = dryF.ckDryVerdict;
  const explicitFalse = v({ text: '今日已签到', strongAlready: false, strongStruct: false, already: true, triggerable: true, btnDisabled: true });
  ok(!(explicitFalse && explicitFalse.already), 'R1 strongAlready=false 时强文本不覆盖结构判定假标');
  const noStrong = v({ text: '今日已签到', already: true, triggerable: true, btnDisabled: true });
  ok(!(noStrong && noStrong.already), 'R1 无 strongAlready 时 dry 不判已签');
  const disSignedNoStrong = v({ text: '已签到', btnDisabled: true, already: true });
  ok(!(disSignedNoStrong && disSignedNoStrong.already), 'R1 禁用已签到无结构强证据不判已签');
  const strong = v({ text: '今日已签到', strongAlready: true, already: true, btnDisabled: true });
  ok(!!(strong && strong.already && strong.strongAlready), 'R1 strongAlready=true 才判已签且带强标记');
  const strongEnabled = v({ text: '今日已签到', strongAlready: true, btnEnabled: true, triggerable: true, found: true });
  ok(!(strongEnabled && strongEnabled.already), 'R1 强证据+可点钮不判已签');
}
ok(/pr\.strongAlready[\s\S]{0,160}pr\.already|pr\.already[\s\S]{0,80}pr\.strongAlready/.test(m04)
  && !/if \(!overrideCfg && pr\.already\) \{/.test(m04), 'R1 pr.already 落戳须强证据');
ok(!/strongStruct", false\) \|\| strongAlreadyText/.test(bgLogic), 'R1 后台 mapResult 文本层不覆盖 strongStruct=false');

// ---- R2 cancelled/session-switched 重学重试双提 ----
const adopt = loadFns(m04, ['ckCancelledAmbiguous', 'ckRelearnAdoptDecision']);
ok(!!adopt, 'R2 ckRelearnAdoptDecision 存在');
if (adopt) {
  const d = adopt.ckRelearnAdoptDecision;
  ok(d({ kind: 'skip', cancelled: true }) === 'adopt', 'R2 cancelled 无 preClick 证据采纳 ambiguous');
  ok(d({ kind: 'skip', cancelled: true, sessionSwitched: true }) === 'adopt', 'R2 session-switched 无 preClick 采纳');
  ok(d({ kind: 'skip', cancelled: true, preClick: true, notSubmitted: true }) === 'restore', 'R2 cancelled 有 preClick 证据才恢复旧配置');
  ok(d({ kind: 'verify', notSubmitted: true }) === 'restore', 'R2 人机未提交仍恢复');
}
ok(/res\.cancelled[\s\S]{0,400}preClick/.test(m04), 'R2 ckPageAct cancelled 区分 preClick');
ok(!/unknown: unknownRes && !\(res && res\.cancelled\)/.test(m04), 'R2 cancelled 无 preClick 不清守卫（unknown 落标）');
ok(main.includes('\\"preClick\\":true'), 'R2 原生排队取消带 preClick 证据');
ok(/act2\.optBoolean\("cancelled"/.test(kit), 'R2 后台 act2 cancelled 原样采纳');

// ---- R3 回滚 prev==cur + OAuth 活 Cookie + LS 快照 uid ----
ok(!/prevAcct\.equals\(curAcct\)\) return;/.test(main), 'R3 rollback prev==cur 不再直接返回不清 live');
ok(main.includes('clearOAuthLive'), 'R3 身份不一致/半成品清 OAuth live（github/linuxdo origin）');
ok(/clearOAuthLive/.test(bgRelogin), 'R3 后台重登未核实调用 OAuth live 清理');
ok(/lsSnapUid|snapUid|lsUserIdOf/.test(bgPage), 'R3 BgPageActExecutor LS 快照 uid 校验');
ok(/uidMismatch|mismatch/.test(bgPage), 'R3 LS 快照 uid 不一致丢弃/不落盘');

// ---- R4 状态查询判别绕过 ----
const apiAllow = loadFns(m03, ['ckApiPathTokens', 'ckApiIsStatusQuery', 'ckLearnedApiAllowed']);
ok(!!apiAllow, 'R4 ckLearnedApiAllowed 存在');
if (apiAllow) {
  const a = apiAllow.ckLearnedApiAllowed;
  const cases = [
    ['https://x.example/api/checkinStatus', 'GET', false, 'checkinStatus camelCase 状态不学'],
    ['https://x.example/api/todayCheckin', 'GET', false, 'todayCheckin 状态不学'],
    ['https://x.example/api/checkin/eligibility', 'GET', false, 'eligibility 不学'],
    ['https://x.example/api/checkin/preview', 'POST', false, 'preview POST 不学'],
    ['https://x.example/api/reward/claimable', 'GET', false, 'claimable 不学（claim 子串不算 claim 型）'],
    ['https://x.example/api/reward/unclaimed', 'GET', false, 'unclaimed 不学'],
    ['https://x.example/api/checkin/claimHistory', 'GET', false, 'claimHistory 不学'],
    ['https://x.example/api/dailyCheckIn/status', 'POST', false, 'dailyCheckIn/status 不学'],
    ['https://x.example/api/checkin/claim', 'GET', true, 'GET checkin/claim 整段可学'],
    ['https://x.example/api/daily/claim', 'GET', true, 'GET daily/claim 可学'],
    ['https://x.example/api/claim', 'GET', true, 'GET /claim 整段可学'],
    ['https://x.example/api/checkin', 'POST', true, 'POST checkin 可学'],
    ['https://x.example/api/checkin/claim', 'POST', true, 'POST claim 可学'],
  ];
  for (const [url, method, want, label] of cases) {
    ok(a({ url, method }) === want, 'R4 ' + label);
  }
}
ok(/eligibility/.test(login) && /claimable/.test(login) && /preview/.test(login), 'R4 STEP_REC 状态词含 eligibility/preview/claimable');
ok(!/var getClaimPath=\/\(claim\|grant\|/.test(login), 'R4 STEP_REC GET claim 不再子串匹配');
ok(/ckLearnedApiAllowed\(st\.ckApi\)|ckLearnedApiAllowed\(\{/.test(m04), 'R4 误学接口重放前判别（success 不假标 done）');
ok(/ckLearnedApiAllowed/.test(m09), 'R4 bgMeta 不下发误学状态接口给后台重放');

// ---- R5 尽量：自定义词 / 英文强文案长度 / 批量自动开启 ----
ok(/strongAlreadyPage\(window\.__jzCkText|strongAlreadyPage\(CK_TEXT|strongAlreadyPage\(__CK_TEXT__|strongAlreadyPage\(custom/.test(login)
  || /STEP_REC_JS \+ "\(" \+ JSONObject\.quote\(sessionNonce\) \+ ","/.test(login), 'R5 strongAlreadyPage 传自定义词');
const strongF = loadFns(m04, ['ckStrongAlreadyText']);
if (strongF) {
  ok(strongF.ckStrongAlreadyText('already checked in today') === true, 'R5 英文强文案 already checked in today（25字）认强');
  ok(strongF.ckStrongAlreadyText("claimed today's reward") === true, 'R5 claimed today\'s reward 认强');
  ok(strongF.ckStrongAlreadyText('already checked in today yesterday') === false, 'R5 英文强文案+yesterday 不假标');
}
ok(bgLogic.includes('s.length() > 40'), 'R5 后台强文案长度放宽英文（上限 40，中文仍 24）');
ok(/checkinAll[\s\S]*enableBgCheckinAfterManual\('batch/.test(m04), 'R5 批量成功触发自动开启');

console.log(`checkin-round3: ${pass} pass / ${fail} fail`);
if (fail) process.exit(1);
