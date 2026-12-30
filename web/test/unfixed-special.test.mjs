// 未修复项专项红→绿测试：65 部分项残余 + 提醒 P2 五项 + 取舍复核 + C18 强信号
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', 'src', 'modules');
const pkg = path.resolve(here, '..', '..');
const src = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const pkgSrc = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');
function extract(file, name) {
  const text = src(file);
  const re = new RegExp('function\\s+' + name + '\\s*\\(');
  const m = re.exec(text);
  if (!m) throw new Error('未找到函数 ' + name + ' @ ' + file);
  let i = text.indexOf('{', m.index), depth = 0;
  let inStr = null, inLine = false, inBlock = false, esc = false, inRe = false, inClass = false, prevSig = '';
  for (; i < text.length; i++) {
    const c = text[i], n = text[i + 1] || '';
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
    if (inStr) { if (esc) { esc = false; continue; } if (c === '\\') { esc = true; continue; } if (c === inStr) { inStr = null; prevSig = 'x'; } continue; }
    if (inRe) { if (esc) { esc = false; continue; } if (c === '\\') { esc = true; continue; }
      if (c === '[') inClass = true; else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) { inRe = false; prevSig = 'x'; } continue; }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '/' && /[=(,:!&|?{};+\-*%<>~^]/.test(prevSig)) { inRe = true; continue; }
    if (!/\s/.test(c)) prevSig = c;
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return text.slice(m.index, i + 1); }
  }
  throw new Error('提取不完整 ' + name);
}
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) pass++; else { fail++; console.log('FAIL', l); } };
const eq = (a, b, l) => ok(JSON.stringify(a) === JSON.stringify(b), l + ' got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b));
const ctx = { console };
vm.createContext(ctx);
const run = (code) => vm.runInContext(code, ctx);

// U1 页+接口顺序：默认页面优先（前后台统一），显式 ckApiFirst 才接口优先
run(extract('04-checkin-engine.js', 'ckModeOrder'));
eq(run(`ckModeOrder({hasPage:true,hasApi:true})`), ['page', 'api'], 'U1 默认页面优先');
eq(run(`ckModeOrder({hasPage:true,hasApi:true,apiFirst:true})`), ['api', 'page'], 'U1 显式接口优先');
const rust = pkgSrc('rust-core/src/bg_engine.rs');
ok(!rust.includes('api_first_explicit'), 'U1 Rust 不再无 needVisible 接口优先');
ok(rust.includes('ck_api_first'), 'U1 Rust 认显式 ckApiFirst');
ok(rust.includes('ck_suppress_page_exec'), 'U1 页面明确未提交可降级接口（抑制二次页面）');
const kit = pkgSrc('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
ok(kit.includes('ckSuppressPageExec'), 'U1 Java 页面未提交降级接口接线');
ok(src('09-native-ops-backup.js').includes('ckApiFirst'), 'U1 meta 下发 ckApiFirst');
ok(pkgSrc('web/src/body.html').includes('ckCfgApiFirst'), 'U1 设置页显式接口优先开关');

// U2 abort 真取消：bg http 带 batch=runId，cancel_bg_run 取消在飞请求
ok(rust.includes('cancel_http_batch'), 'U2 cancel_bg_run 取消在飞 HTTP');
ok(/batch_id:\s*if self\.req\.run_id/.test(rust) || rust.includes('bg-run:'), 'U2 bg http batch_id=runId');

// U3 提醒1 payload 哈希回读
run(extract('09-native-ops-backup.js', 'metaPayloadHash'));
const h1 = run(`metaPayloadHash('[{"id":1}]','{"a":1}')`);
ok(typeof h1 === 'string' && h1.length >= 8, 'U3 payloadHash 产出');
eq(run(`metaPayloadHash('[{"id":1}]','{"a":1}')`), h1, 'U3 哈希确定性');
ok(run(`metaPayloadHash('[{"id":2}]','{"a":1}')`) !== h1, 'U3 payload 变哈希变');
ok(kit.includes('KEY_BG_META_HASH') && kit.includes('payloadHash'), 'U3 原生同 commit 写哈希+回执带哈希');
ok(src('09-native-ops-backup.js').includes('payloadHash'), 'U3 JS 回读比哈希不只看版本');

// U4 提醒2 5003 多站原因汇总
ok(!kit.includes('pageModeReason.length() == 0'), 'U4 5003 不再只首个原因');
ok(kit.includes('pageModeReasons'), 'U4 5003 逐站原因汇总');

// U5 提醒3 重试快照重建
ok(/write:\s*function\s*\(isRetry\)/.test(src('09-native-ops-backup.js')), 'U5 重试重建快照（write 收 isRetry）');

// U6 提醒4 40字截断：全文版
run(extract('04-checkin-engine.js', 'ckFailReasonText'));
const longErr = '站点拒绝：' + '原因很长'.repeat(30);
ok(run(`ckFailReasonText({netErr:${JSON.stringify(longErr)}},{full:true})`).includes(longErr), 'U6 全文原因不截断');
ok(run(`ckFailReasonText({netErr:${JSON.stringify(longErr)}})`).length <= 50, 'U6 横幅版仍短');

// U7 提醒5 bridge 分类细化
run(extract('01-core-bridge-state.js', 'bridgeReceiptReasonCode'));
eq(run(`bridgeReceiptReasonCode({state:'fail',error:'bridge_missing'})`), 'bridge_missing', 'U7 bridge_missing 独立');
eq(run(`bridgeReceiptReasonCode({state:'fail',error:'bridge_throw'})`), 'bridge_throw', 'U7 bridge_throw 独立');
eq(run(`bridgeReceiptReasonCode({state:'fail',error:'proxy_map_commit_failed'})`), 'commit_failed', 'U7 commit_failed 独立');
eq(run(`bridgeReceiptReasonCode({state:'fail',error:'meta_write_failed'})`), 'write_failed', 'U7 write_failed');
eq(run(`bridgeReceiptReasonCode({state:'fail',error:'app_locked'})`), 'app_locked', 'U7 app_locked');
eq(run(`bridgeReceiptReasonCode({state:'unconfirmed',error:'timeout'})`), 'timeout', 'U7 timeout');
eq(run(`bridgeReceiptReasonCode({state:'fail',error:''})`), 'unknown', 'U7 未知不冒充 write_failed');

// U8 P1-2 探活三态：网络未知不清站，鉴权死才清
run(extract('03-adapters-refresh.js', 'loginCleanDecision'));
eq(run(`loginCleanDecision({clean:true,hasAuth:true,probe:'ok'})`), 'keep', 'U8 探活 ok 保留');
eq(run(`loginCleanDecision({clean:true,hasAuth:true,probe:'unknown'})`), 'keep', 'U8 探活未知不清站');
eq(run(`loginCleanDecision({clean:true,hasAuth:true,probe:'dead'})`), 'clean', 'U8 探活鉴权死清站');
eq(run(`loginCleanDecision({clean:true,clearOAuth:true,hasAuth:true,probe:'ok'})`), 'clean', 'U8 清授权必清');

// U9 reset 完整：ckApiFirst/checkinPath 一并清，保留项文案明示 freegg
const m04 = src('04-checkin-engine.js');
const resetSeg = m04.slice(m04.indexOf('function resetCkCfg'), m04.indexOf('function resetCkCfg') + 4500);
ok(resetSeg.includes('delete st.ckApiFirst'), 'U9 reset 清 ckApiFirst');
ok(resetSeg.includes('访问即领为内置默认已保留') && resetSeg.includes('isVisitCk(st)'), 'U9 reset 文案通用明示内置访问型保留（不写死站名）');

// U10 取舍：重登冷却首撞短、复撞长
const m06 = src('06-relogin-daily.js');
ok(m06.includes('RELOGIN_GITHUB_FIRST_COOLDOWN_MS'), 'U10 GitHub 首撞冷却分级');
ok(m06.includes('reloginBlockCount'), 'U10 冷却按当日撞次分级');

// U11 取舍 shell 黑名单扩面
run(extract('12-chat-tools-executor.js', 'isCatastrophicShellCmd'));
eq(run(`isCatastrophicShellCmd('pm uninstall com.example.app')`), true, 'U11 pm uninstall 强制确认');
eq(run(`isCatastrophicShellCmd('echo aGVsbG8= | base64 -d | sh')`), true, 'U11 base64 管道 sh 强制确认');
eq(run(`isCatastrophicShellCmd('ls -la /sdcard')`), false, 'U11 普通命令不误拦');

// U12 C18 强信号：类型不一致/双强指纹/字段贫瘠不自动过（包内源码，未部署）
const verify = pkgSrc('cloudbase/community-cloud/lib/verify.js');
ok(verify.includes('typeMismatch'), 'U12 C18 投稿类型与探测不一致转人工');
ok(verify.includes('dualStrongFingerprint'), 'U12 C18 双强指纹矛盾转人工');
ok(verify.includes('configFieldRichness'), 'U12 C18 配置字段丰富度强信号');

// U13 CM 双写回读校验
ok(kit.includes('cmReadbackOk') || kit.includes('readbackCmCookies'), 'U13 CM 写入后回读校验');
ok(kit.includes('persistBgSetCookies(ctx, st, siteOrig, acctKey, allowCmFallback, allowApiCmFallback, scArr)'), 'U13 终局信封与 write-ahead 同一落盘路径');

// U14 软件回退密钥不再明文存
ok(kit.includes('sw_aes_256_wrapped') || kit.includes('wrapSoftwareKey'), 'U14 软件密钥包裹存储+旧明文迁移');


// ---- 终审修复行为断言（P1/P2/Q P0）----
const tryExtract=(f,n)=>{try{return extract(f,n)}catch(e){return ''}};
const seg=(text,a,b)=>{const i=text.indexOf(a); if(i<0) return ''; const j=b?text.indexOf(b,i+a.length):-1; return text.slice(i,j<0?i+4000:j)};
// U15 P1-1 软件钥：wrapped 存在解包失败绝不生成新钥覆盖，抛错停用+诊断
const swSeg=seg(kit,'private static SecretKey softwareFallbackKey','private static String encryptWithSoftwareKey');
ok(swSeg.includes('sw_key_unwrap_failed'),'U15 wrapped 解包失败抛 sw_key_unwrap_failed');
ok(swSeg.indexOf('sw_key_unwrap_failed')>0 && swSeg.indexOf('sw_key_unwrap_failed')<swSeg.indexOf('SW_GCM_RNG.nextBytes(raw)'),'U15 解包失败在生成新钥之前停用');
ok(/putString\(KEY_SW_AES_WRAPPED,[^)]*\)\s*\.remove\(KEY_SW_AES\)\.commit\(\)/.test(swSeg.replace(/\s+/g,' '))||swSeg.includes('.remove(KEY_SW_AES).commit()'),'U15 迁移同 commit 写 wrapped 删明文');
ok(!/putString\(KEY_SW_AES_WRAPPED[^\n]*\.commit\(\)\)\s*\{\s*sp\.edit\(\)\.remove/.test(swSeg),'U15 无两步 commit 迁移');
ok(swSeg.includes('残留明文')||swSeg.includes('residual'),'U15 wrapped 成功后清理残留明文');
// U16 P1-2 ckApiFirst 家族站前台生效
const famFn=tryExtract('04-checkin-engine.js','ckStdApiFam'); const hasApiFn=tryExtract('04-checkin-engine.js','ckHasApiPath'); const hintFn=tryExtract('04-checkin-engine.js','ckModeHintText');
ok(!!famFn&&!!hasApiFn&&!!hintFn,'U16 家族接口判定/提示纯函数存在');
if(famFn&&hasApiFn&&hintFn){run(famFn);run(hasApiFn);run(hintFn);
 eq(run(`ckHasApiPath({adapterResolved:'newapi',ckPage:'/checkin'})`),true,'U16 newapi 家族站有接口路径');
 eq(run(`ckHasApiPath({type:'webview'})`),true,'U16 sub2(webview) 家族站有接口路径');
 eq(run(`ckHasApiPath({adapterResolved:'generic',genStyle:'chatgpt2api'})`),true,'U16 generic chatgpt2api 有接口路径');
 eq(run(`ckHasApiPath({adapterResolved:'generic'})`),false,'U16 纯 generic 无标准接口');
 eq(run(`ckModeOrder({hasPage:true,hasApi:ckHasApiPath({adapterResolved:'sub2'}),apiFirst:true})`),['api','page'],'U16 家族站勾接口优先真接口优先');
 ok(run(`ckModeHintText(['api','page'])`).includes('接口优先'),'U16 提示文案随开关变接口优先');
 ok(run(`ckModeHintText(['page','api'])`).includes('页面')&&run(`ckModeHintText(['page','api'])`).includes('优先'),'U16 提示文案页面优先');}
ok(m04.includes('hasApi: hasCustomCkApi || isStdApiFamFg'),'U16 前台 ckOrder hasApi 认标准家族');
ok(m04.includes('ckHasApiPath(st)'),'U16 设置页提示 hasApi 认家族接口');
// U9 补 checkinPath
ok(resetSeg.includes('delete st.checkinPath'),'U9 reset 清 checkinPath');
// U17 守卫落盘失败不降级 + abort ambiguous 传导降级决策
const guardSeg=seg(kit,'if (!guardPrefOk || !guardCredOk)','nativePrefs(ctx).edit().putInt(attemptKey');
ok(guardSeg.length>0&&!guardSeg.includes('tryBgApiFallback'),'U17 守卫落盘失败不降级接口');
const fbSeg=seg(kit,'private static boolean tryBgApiFallback','private static void mergeBgPageExec');
ok(fbSeg.includes('ckAmbiguousManual'),'U17 降级入口认 ambiguous 标记');
ok(/ckAmbiguousManual[^;]*return false|return false[^;]*ckAmbiguousManual/.test(fbSeg.replace(/\s+/g,' '))||fbSeg.includes('ambiguous'),'U17 ambiguous 绝不降级');
ok(fbSeg.includes('allowApiCmFallback'),'U17 降级 CM 参数与主路径一致(site/api 分开)');
ok(fbSeg.includes('resF.optJSONArray("diag")')||fbSeg.includes('diagF'),'U17 降级 diag 合并回 res');
const logic=pkgSrc('native-patch/src/com/adcc/relaypreview/BgPageExecLogic.java');
ok(logic.includes('optBoolean("aborted"'),'U17 页面 abort 标记进判定 ambiguous');
// U18 relogin 冷却计数只算风控类
const riskFn=tryExtract('06-relogin-daily.js','reloginRiskCountNext');
ok(!!riskFn,'U18 风控计数纯函数存在');
if(riskFn){run(tryExtract('06-relogin-daily.js','isGithubReloginBlock'));run(riskFn);
 eq(run(`reloginRiskCountNext({reloginBlockCount:0},'net-error','2026-12-24')`),null,'U18 网络失败不计数');
 eq(run(`reloginRiskCountNext({reloginBlockCount:0},'timeout','2026-12-24')`),null,'U18 超时不计数');
 eq(run(`reloginRiskCountNext({reloginBlockCount:5,reloginRiskDay:'2026-12-23'},'github-2fa','2026-12-24')`),1,'U18 风控首撞计数1(跨日重置)');
 eq(run(`reloginRiskCountNext({reloginBlockCount:1,reloginRiskDay:'2026-12-24'},'linuxdo-password','2026-12-24')`),2,'U18 风控复撞计数2');}
// U19 ckApiFirst 旧备份导入缺失字段
const impFn=tryExtract('09-native-ops-backup.js','ckApiFirstImportValue');
ok(!!impFn,'U19 导入判定纯函数存在');
if(impFn){run(impFn);
 eq(run(`ckApiFirstImportValue({}, {ckApiFirst:true})`),true,'U19 旧备份缺失字段保留现值');
 eq(run(`ckApiFirstImportValue({}, null)`),false,'U19 旧备份新建站默认页面优先(false)');
 eq(run(`ckApiFirstImportValue({ckApiFirst:false},{ckApiFirst:true})`),false,'U19 新备份显式 false 可关');
 eq(run(`ckApiFirstImportValue({ckApiFirst:true},{})`),true,'U19 新备份显式 true 可开');}
// U20 bridge encrypt_failed 有产生源 / meta widget 哈希 / 脚本接线
ok(kit.includes('"encrypt_failed"')||kit.includes('encrypt_failed'),'U20 原生 encrypt_failed 产生源');
const metaSeg=seg(kit,'private static long syncNativeMetaNow','public static JSONObject getWidgetSnapshot');
ok(metaSeg.includes('hasWidget')&&metaSeg.includes('hasMeta || hasWidget')&&metaSeg.includes('KEY_BG_META_HASH'),'U20 widget-only 分支同步维护哈希');
const webPkg=JSON.parse(pkgSrc('web/package.json')); ok(webPkg.scripts.test.includes('run-web-tests.mjs') || webPkg.scripts.test.includes('unfixed-special'),'U20 web test 接 unfixed-special');
const cloudPkg=JSON.parse(pkgSrc('cloudbase/community-cloud/package.json')); ok(cloudPkg.scripts.test.includes('c18-strong-signal'),'U20 cloud test 接 c18');
ok(pkgSrc('cloudbase/community-cloud/test/c18-strong-signal.test.js').includes("COMMUNITY_DB = 'memory'"),'U20 c18 自设 COMMUNITY_DB=memory');

// U21 自动登录深挖：拥堵/超时不判掉线、真掉线才判、手动绕冷却、退避到期再试
const verdictFn=tryExtract('02-views-render.js','loginProbeVerdict');
ok(!!verdictFn,'U21 登录探活判定纯函数存在');
if(verdictFn){run(tryExtract('02-views-render.js','loginStructuredMsg'));run(tryExtract('02-views-render.js','isCongestedText'));run(tryExtract('02-views-render.js','isAuthDead403'));run(verdictFn);
 eq(run(`loginProbeVerdict({status:429,text:'{"message":"too many requests"}'})`),'congested','U21 429拥堵不判掉线');
 eq(run(`loginProbeVerdict({status:503,text:'{"message":"server busy, please retry later"}'})`),'congested','U21 503拥堵不判掉线');
 eq(run(`loginProbeVerdict({status:200,text:'{"success":false,"message":"系统繁忙，请稍后再试"}'})`),'congested','U21 200 success:false拥堵不判掉线');
 eq(run(`loginProbeVerdict({status:403,text:'{"message":"请求过于频繁"}'})`),'congested','U21 403拥堵不判掉线');
 eq(run(`loginProbeVerdict({status:0,text:'timeout'})`),'unknown','U21 超时未知不判掉线');
 eq(run(`loginProbeVerdict({status:401,text:'{"message":"unauthorized"}'})`),'dead','U21 401真掉线');
 eq(run(`loginProbeVerdict({status:403,text:'{"message":"未登录，请先登录"}'})`),'dead','U21 403结构化未登录真掉线');
 eq(run(`loginProbeVerdict({status:403,text:'<html>unauthorized_client docs token expired</html>'})`),'unknown','U21 403非结构化文本不判掉线');
 eq(run(`loginProbeVerdict({status:200,text:'{"success":false,"message":"未登录"}'})`),'dead','U21 success:false未登录真掉线');
 eq(run(`loginProbeVerdict({status:200,text:'{"success":true,"data":{}}'})`),'valid','U21 200成功有效');}
const m02=src('02-views-render.js'), m03=src('03-adapters-refresh.js'), m01=src('01-core-bridge-state.js');
ok(m03.includes("'congested'")||m03.includes('"congested"'),'U21 刷新拥堵保留状态明示');
ok(!m03.includes("syncAcctLoginState(st, 'expired', { skipCred: true, text: '登录已失效' });\n        }\n      } else {"),'U21 skipDropped 不无探活判失效');
ok(m01.includes("'congested'"),'U21 登录视图拥堵文案区分');
ok(m06.includes('scheduleAutoReloginRetry'),'U21 退避到期自动再试调度');
ok(m06.includes('reloginBlockedNow(st, force)'),'U21 手动force绕冷却保留');
const droppedFn=tryExtract('06-relogin-daily.js','isAccountDropped');
ok(droppedFn.includes('sessionOk === false'),'U21 sessionOk明确false可触发自动重登');

console.log(`unfixed-special: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
