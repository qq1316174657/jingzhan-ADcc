// Browser regression for the performance recorder, account snapshot, forecast and routing inspector.
const {chromium}=require('playwright');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox']});
 try {
 const p=await b.newPage({viewport:{width:360,height:760},isMobile:true,hasTouch:true});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.route(/^https?:/,r=>r.abort());
 await p.goto(pathToFileURL(process.argv[2]||'design-final.html').href);await p.waitForTimeout(1200);
 const result=await p.evaluate(async()=>{
   const q=s=>document.querySelector(s), wait=ms=>new Promise(y=>setTimeout(y,ms));
   const check=(c,m)=>{if(!c)throw Error(m)};
   const stats={};
   var orig=buildTools, calls=0, idle;
   buildTools=function(){calls++;return orig()};
   const ric=window.requestIdleCallback;
   window.requestIdleCallback=fn=>{idle=fn;return 1};
   q('#toolsBody').textContent='';_toolsDirty=true;
   warmToolsOnce();idle({timeRemaining:()=>30});
   window.requestIdleCallback=ric;
   check(calls===1 && !_toolsDirty && q('#toolsPrefTile'),'prewarm failed '+calls);
   let opened=0,closed=0,token,clip;
   window.MuseBridge={
     startFrameCapture(id){opened++;token=id},
     endFrameCapture(id){closed++;check(id===token,'capture token');window.__museHttpResult(id,{n:17,peak:52,p95:29,lost:2})},
     getVaultSecurityStateAsync(id){setTimeout(()=>window.__museHttpResult(id,{}),3)}
   };
   q('#navTools').click();await wait(140);
   check(calls===1 && q('#toolsPrefTile'),'duplicate build after warm-up '+calls);
   stats.warmBuilds=calls;
   _toolsDirty=true;resumeTabContent('tools');check(calls===2,'missed invalidation');
   refreshing=true;
   syncToolsBodyInPlace(false);check(!!window.__toolsSyncTrailT,'not coalesced');
   syncToolsBodyInPlace(false,true);
   check(!window.__toolsSyncTrailT,'stale deferred tools task');
   refreshing=false;
   openPrefSheet();q('#perfPanel').open=true;copyTextWithTip=t=>{clip=t};
   q('#perfToggle').click();closePrefSheet();
   q('#navStations').click();await wait(160);q('#navTools').click();await wait(160);openPrefSheet();
   q('#perfToggle').click();q('#perfCopy').click();
   check(clip && clip.includes('17 帧') && clip.includes('P95 29') && clip.includes('工具　') && !clip.includes(token),'report '+clip);
   check(!httpCallbacks[token] && closed===1,'old capture leaked');
   q('#perfClear').click();check(q('#perfCopy').disabled,'copy enabled after clear');
   q('#perfToggle').click();window.__jzSetNativeHidden(true);window.__jzSetNativeHidden(false);
   check(closed===2 && opened===2 && !httpCallbacks[token],'background cleanup');
   const old=window.MuseBridge;
   old.endFrameCapture=()=>{};
   q('#perfToggle').click();q('#perfToggle').click();const late=token;
   q('#perfToggle').click();check(!httpCallbacks[late],'stale pending summary');
   window.__museHttpResult(late,{n:99,p95:9,peak:99,lost:0});
   window.__museHttpResult(token,{n:11,peak:14,p95:11,lost:0});q('#perfToggle').click();
   check(q('#perfReport').textContent.includes('11 帧'),'late report overwrite');
   delete window.MuseBridge;
   let autoStop;
   const timer=window.setTimeout;
   window.setTimeout=(fn,delay,...args)=>{if(delay===30000){autoStop=fn;return 0;}return timer(fn,delay,...args);};
   q('#perfToggle').click();window.setTimeout=timer;autoStop();
   check(q('#perfReport').textContent.includes('未采集')&&!q('#perfCopy').disabled,'no native fallback');
   stats.recording='manual, hidden, stale, auto, fallback';
   closePrefSheet();
   stations=['alpha','beta','gamma'].map((id,i)=>{
     let st={id,name:id+'<b>',type:'newapi',siteUrl:'https://'+id+'.invalid',apiBase:'https://'+id+'.invalid/v1',webLogin:true,
      adapterResolved:'newapi',hasCred:true,state:'ok',dataKind:'live',checkin:'todo',models:['sample','hidden'],
      live:{balance:20,todayCost:0,updatedAt:Date.now()}};
     if (i===1) st.loginCheck={state:'net',at:Date.now()};
     if (i===2) st.acctStatus='banned';
     st.deletedModels=['hidden'];ensureAccounts(st);
     Store.put(credKeyOf(st),JSON.stringify({userId:1,apiKey:'example-must-stay-private',sessionAt:Date.now(),sessionOk:true,
       connLog:[{ok:true,ms:135,at:Date.now()},{ok:false,at:Date.now()}]}));
     return st;
   });
   ckMarkSubmitted(stations[0]);
   openDataAdvSheet();q('#accountDesk').open=true;await wait(250);
   const content=()=>q('#deskRows').textContent;
   check(content().includes('已提交待核实')&&content().includes('网络超时')&&content().includes('已封禁'),'missing classifications '+q('#deskCount').textContent+' '+content());
   check(getComputedStyle(q('#deskMore')).display==='none','visible empty pagination');
   check(!q('#deskRows b') && content().includes('1/2') && !content().includes('example-must-stay-private'),'unsafe or wrong sample');
   q('#deskSearch').value='alpha';mirrorDesk.filter();
   check(!content().includes('beta') && content().includes('不足以预测'),'search and no samples');
   let st=stations[0],k=acctKeyOf(st);
   spendLedger={serverSnap:{},entries:[]};
   for(let i=1;i<=7;i++){
     let d=new Date();d.setDate(d.getDate()-i);
     const day=fmtLocalDate(d);
     spendLedger.serverSnap[k+'|'+day]=2;
     spendLedger.entries.push({acctKey:k,stId:st.id,day,source:'server',amount:2,currency:'USD'});
     spendLedger.entries.push({acctKey:k,stId:st.id,day,source:'server',amount:100,currency:'CNY'});
   }
   mirrorDesk.toggle(true);await wait(180);
   check(content().includes('10.0 天'),'forecast '+content());
   spendLedger.entries.shift();mirrorDesk.toggle(true);await wait(180);
   check(content().includes('6/7'),'partial days');
   q('#deskSearch').value='';mirrorDesk.filter();
   stats.desk=q('#deskCount').textContent;
   check(ckSubmittedUnconfirmed(st),'guard removed');
   q('#routeName').value='hidden';mirrorDesk.inspectRoute();
   check(q('#routeResult').textContent.includes('已删除') && !q('#routeResult').textContent.includes('example-must-stay-private'),'route leak');
   gwCfg.onlyVerified=false;q('#routeName').value='auto/sample';mirrorDesk.inspectRoute();
   stats.routes=q('#routeResult').textContent;
   check(stats.routes.includes('已封禁') && stats.routes.includes('候选 ·'),'route filtering '+stats.routes);
   check(!q('#routeResult b'),'unsafe model text');
   q('#deskRows button').click();await wait(200);
   check(current===1 && activeTab==='stations','account drilldown');
   return stats;
 });
 assert.deepEqual(errors,[]);console.log('PASS',result);
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
