import fs from 'node:fs';
import assert from 'node:assert';
const read=(p)=>fs.readFileSync(new URL(p,import.meta.url),'utf8');
const m01=read('../src/modules/01-core-bridge-state.js');
const m04=read('../src/modules/04-checkin-engine.js');
const m06=read('../src/modules/06-relogin-daily.js');
const m02=read('../src/modules/02-views-render.js');
const m03=read('../src/modules/03-adapters-refresh.js');
const m09=read('../src/modules/09-native-ops-backup.js');
const java=read('../../native-patch/src/com/adcc/relaypreview/MainActivity.java');
let pass=0,fail=0;const pending=[];const t=(n,f)=>{pending.push((async()=>{try{await f();pass++;console.log('PASS',n)}catch(e){fail++;console.log('FAIL',n,e.message)}})())};
function extract(src,name){const i=src.indexOf('function '+name+'(');assert(i>=0,name+' missing');let d=0,j=src.indexOf('{',i);for(let k=j;k<src.length;k++){if(src[k]==='{')d++;if(src[k]==='}'){d--;if(!d)return src.slice(i,k+1)}}throw new Error('unterminated '+name)}

// 文案：拥堵/超时不甩锅代理；配了自定义代理且网络类才提代理；失效单独
t('reloginReasonText 分类',()=>{
  const fn=new Function('var RELOGIN_REASON_TEXT={unknown:"未识别",verify:"登录后仍未读到账号数据"};'+extract(m06,'reloginReasonText')+';return reloginReasonText;')();
  const plain=fn({},'timeout','卡在 github.com');
  assert(!/检查代理/.test(plain),plain); assert(/GitHub|拥堵|响应慢/.test(plain),plain);
  const queued=fn({},'queue_timeout','');
  assert(/排队|拥堵/.test(queued)&&!/代理/.test(queued),queued);
  const proxied=fn({proxy:{mode:'socks5'}},'net-error','');
  assert(/代理/.test(proxied),proxied);
  const expired=fn({},'verify','');
  assert(!/检查代理/.test(expired),expired);
  assert(!/请检查代理后点/.test(m06),'旧甩锅文案仍在');
});

// 后台页面：ckNeedVisible 只是历史提示，离屏先行；未提交才前台；已提交不确定不重提
t('ckPageNextStep 离屏优先判定',()=>{
  const fn=new Function(extract(m04,'ckPageNextStep')+';return ckPageNextStep;')();
  assert.equal(fn({kind:'done'},false),'return');
  assert.equal(fn({kind:'unconfirmed',submitted:true},true),'return');
  assert.equal(fn({kind:'verify',notSubmitted:true},true),'relay');
  assert.equal(fn({kind:'verify',notSubmitted:true},false),'verify');
  assert.equal(fn({kind:'manual',notSubmitted:true},true),'relay');
  assert.equal(fn({kind:'manual',notSubmitted:true},false),'return');
});
t('runPagePath 不再因 ckNeedVisible 跳过离屏',()=>{
  assert(!/ckNeedVisible && !opts\.allowVisibleRelay/.test(m04),'仍有 needVisible 硬门');
  assert(/ckPageAct\(st, pageUrl, before, opts\)/.test(m04));
  assert(/delete st\.ckNeedVisible/.test(m04),'离屏成功未清 needVisible');
});

// 拥堵证据：只重试读数/流水，不重复 OAuth；有上限
t('ckEvidenceRetryDecision 拥堵有界重试',()=>{
  const fn=new Function(extract(m04,'ckEvidenceRetryDecision')+';return ckEvidenceRetryDecision;')();
  assert.equal(fn({rr:'net',logCongested:true,attempt:0}),true);
  assert.equal(fn({rr:'ok',logCongested:true,attempt:1}),true);
  assert.equal(fn({rr:'ok',logCongested:false,attempt:0}),false);
  assert.equal(fn({rr:'needlogin',logCongested:true,attempt:0}),false);
  assert.equal(fn({rr:'net',logCongested:true,attempt:2}),false);
});
t('流水拥堵与未找到分开',()=>{
  assert(/congested:\s*true/.test(m04),'verifyReloginCheckinLog 未报 congested');
  assert(/ckVerifyReloginEvidence/.test(m04),'无统一证据核实');
});

// GitHub 静默：JS 串行门（排队不耗预算）+ 进度续期 + 总上限
t('webLogin 串行门与进度预算',()=>{
  assert(/createWebLoginGate/.test(m04),'无 JS 串行门');
  assert(/armTimer\(Math.min\(90000, capMs\)\)/.test(m04) && /budgetMs: 45000/.test(m06),'后台重登限时45s/手动90s初始预算');
  assert(/activeWebLoginExtendFn\(String\(stageText\)/.test(m04)&&/75000/.test(m04),'进度未续期');
  assert(!/armTimer\(40000\)/.test(m04),'旧 40s 预算仍在');
});

// 多账号：prepareBlank 不毁目标账号快照备份；失败可回滚
function extractJavaMethod(src,name){const i=src.indexOf(name+'(');assert(i>=0,name+' missing');let d=0,j=src.indexOf('{',i);for(let k=j;k<src.length;k++){if(src[k]==='{')d++;if(src[k]==='}'){d--;if(!d)return src.slice(i,k+1)}}throw new Error('unterminated '+name)}
t('prepareBlank 保留目标快照（真实删除语句核查）',()=>{
  const seg=extractJavaMethod(java,'prepareBlankOriginForAcct');
  assert(!/\.remove\s*\(/.test(seg),'prepareBlank 内仍有真实删除语句: '+(seg.match(/[^\n]*\.remove\s*\([^\n]*/)||[])[0]);
  assert(!/clearAcctCookieSnapshot|acctSessionClear/.test(seg),'prepareBlank 仍走清快照');
  assert(/ckblank\|/.test(seg),'prepareBlank 未落 blank 回滚标记');
  const clr=extractJavaMethod(java,'clearAcctCookieSnapshot');
  assert(/\.remove\(acctCookieKey/.test(clr),'真删除应只在 clearAcctCookieSnapshot');
});
t('OAuth 回调 checked_in 证据捕获',()=>{
  assert(/__WL_OAUTH_CB__/.test(java),'LOGIN_JS 未捕获 oauth 回调');
  assert(/oauthCb/.test(m04)||/oauthCb/.test(m06),'JS 未消费 oauthCb');
});

// ===== 第二轮终审红测试 =====
t('OAuth checked_in 戳绑定账号键+ACCT_FIELDS',()=>{
  assert(/'_oauthCheckedInDay'/.test(m01)&&/'_oauthCheckedInAcct'/.test(m01),'ACCT_FIELDS 未含 oauth 戳字段');
  const fn=new Function(extract(m04,'oauthCheckedInFor')+';return oauthCheckedInFor;')();
  const stA={_oauthCheckedInDay:'2026-12-25',_oauthCheckedInAcct:'st1'};
  assert.equal(fn(stA,'st1','2026-12-25'),true);
  assert.equal(fn(stA,'st1__ac2','2026-12-25'),false,'跨账号戳假报');
  assert.equal(fn(stA,'st1','2026-12-26'),false);
  assert.equal(fn({_oauthCheckedInDay:'2026-12-25'},'st1','2026-12-25'),false,'无账号绑定的旧戳不可信');
  assert(/_oauthCheckedInAcct\s*=\s*acctKeyOf\(st\)/.test(m06),'落戳未绑定 acctKey');
});
t('AIcodex 二次 relay 不重复',()=>{
  const next=new Function(extract(m04,'ckPageNextStep')+';return ckPageNextStep;')();
  assert.equal(next({kind:'verify',notSubmitted:true,relayed:true},true),'return','已 relay 外层又 relay');
  assert.equal(next({kind:'manual',notSubmitted:true,relayed:true},true),'return');
  const fb=new Function(extract(m04,'ckUnconfirmedScope')+extract(m04,'ckFallbackDecision')+';return ckFallbackDecision;')();
  assert.equal(fb({gck:{kind:'unconfirmed',notSubmitted:true,relayed:true}}).mode,'none','回落又开 autock');
  assert.equal(fb({gck:{kind:'unconfirmed',notSubmitted:true}}).mode,'autock');
  assert(/relayed\s*=\s*true/.test(m04),'relay 结果未标记 relayed');
});
t('unconfirmed 范围明确',()=>{
  const fn=new Function(extract(m04,'ckUnconfirmedScope')+';return ckUnconfirmedScope;')();
  assert.equal(fn({kind:'unconfirmed',submitted:true,ambiguous:true}),'submitted');
  assert.equal(fn({kind:'unconfirmed',notSubmitted:true}),'not-submitted');
  assert.equal(fn({kind:'unconfirmed',reloginOk:true}),'relogin-unverified');
  assert.equal(fn({kind:'done'}),'none');
});
t('预算与原生硬帽同步+JS总上限硬',()=>{
  assert(/rescheduleWebLoginTimeout\(cbId, 90000L\)/.test(java),'原生初始帽未同步 90s');
  assert(/rescheduleWebLoginTimeout\(callbackId, 75000L\)/.test(java),'原生 acted 续期未同步 75s');
  assert(/rescheduleWebLoginTimeout\(webLoginCurrent, 135000L\)/.test(java),'原生验证页帽未同步 135s');
  assert(!/remainCap < 5000/.test(m04)&&!/remainCapPw < 5000/.test(m04),'JS 总上限仍有 5s 续命地板');
  assert(/WEB_LOGIN_QUEUE_TTL_MS = 45000L/.test(java),'原生队列 TTL 未与 JS 90s 首臂预算对齐(90-45余量)');
});
t('12300 回滚补齐：切回+refresh回填+prepareClean绕过堵上',()=>{
  const ens=extractJavaMethod(java,'ensureOriginAcctActive');
  assert(/ckblank\|/.test(ens),'ensure 未消费 blank 标记');
  assert(/blankPending[^)]*isRefreshCookieName|isRefreshCookieName[^)]*blankPending/.test(ens),'blank 回滚未放行 refresh 回填');
  const prep=extract(m06,'prepareCleanRelogin');
  assert(!/clearNativeAcctSessionAllOrigins\s*\(/.test(prep),'prepareCleanRelogin 仍删原生快照绕过保留');
  assert(/keepNativeSnapshot/.test(prep),'prepareCleanRelogin 未保留快照');
  assert(/rollbackBlankSession/.test(m06),'重登失败未主动切回快照');
});
t('证据 rr 真实取值判定',()=>{
  const fn=new Function(extract(m04,'ckEvidenceRetryDecision')+';return ckEvidenceRetryDecision;')();
  assert.equal(fn({rr:'error',logCongested:false,attempt:0}),true,'rr=error 读数失败应重试读数');
  assert.equal(fn({rr:'net',logCongested:false,attempt:0}),false,'rr=net 是死判定');
  assert.equal(fn({rr:'skip',logCongested:false,attempt:0}),false);
});
t('OAuth 捕获清零+绑 CB',()=>{
  assert(/__WL_OAUTH_CB__=null/.test(java),'LOGIN_JS 未清零旧捕获');
  assert(/__WL_OAUTH_CB_FOR__/.test(java),'捕获未绑本次 CB');
});
t('密码重登超时有界重试',()=>{
  const seg=extract(m06,'pwReloginStation');
  assert(/queue_timeout/.test(seg)&&/sleepMs\(2500\)/.test(seg),'pw 超时未有界重试一枪');
});
t('串行门排队上限熔断+可取消',async()=>{
  const create=new Function(extract(m04,'createWebLoginGate')+';return createWebLoginGate;')();
  const gate=create({cap:2,waitMs:60000});
  let release; const blocker=new Promise(r=>release=r);
  const p0=gate.run(()=>blocker,{tag:'a'});
  const p1=gate.run(()=>({stage:'done'}),{tag:'b',onCancel:()=>({stage:'human',reason:'skipped'})});
  const p2=gate.run(()=>({stage:'done'}),{tag:'c'});
  const pFull=await gate.run(()=>({stage:'done'}),{tag:'d',onFull:()=>({stage:'human',reason:'queue_full'})});
  assert.equal(pFull.reason,'queue_full','排队总量无上限熔断');
  assert.equal(gate.cancelQueued('b'),1,'排队项不可取消');
  assert.equal((await p1).reason,'skipped');
  release({stage:'done'}); await p0; assert.equal((await p2).stage,'done');
  const gate2=create({cap:4,waitMs:30});
  let rel2; const blk2=new Promise(r=>rel2=r);
  const q0=gate2.run(()=>blk2,{tag:'x'});
  const q1=await gate2.run(()=>({stage:'done'}),{tag:'y',onWaitTimeout:()=>({stage:'human',reason:'queue_timeout'})});
  assert.equal(q1.reason,'queue_timeout','排队等待无总上限');
  rel2({stage:'done'}); await q0;
});
t('所有登录入口纳入串行门',()=>{
  assert(/openWebNativeInner/.test(m01),'openWebNative 未拆内层');
  assert(/mode === 'login' \|\| mode === 'autock'/.test(m01),'可见 login/autock 未进串行门');
  assert(/withWebLoginGate/.test(m01));
});
t('旧代理文案清',()=>{
  for(const [n,s] of [['02',m02],['03',m03],['06',m06],['09',m09]]){
    assert(!/请检查网络\/代理|检查网络\/代理后|切换代理节点|代理分流|请检查网络或代理|先检查代理/.test(s),n+' 仍有旧代理文案');
  }
});
t('freegg 进账文案拆具体原因',()=>{
  const fn=new Function(extract(m04,'ckReloginEvidenceText')+';return ckReloginEvidenceText;')();
  assert(/拥堵|读数/.test(fn({rr:'error',congested:true},'已首登触发')));
  assert(/已读通|未见进账/.test(fn({rr:'ok'},'已首登触发')));
  assert.notEqual(fn({rr:'error',congested:true},'已首登触发'),fn({rr:'ok'},'已首登触发'));
});
await Promise.all(pending);
console.log(`\nTOTAL pass=${pass} fail=${fail}`);
process.exit(fail?1:0);
