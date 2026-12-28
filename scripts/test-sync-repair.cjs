// Offline production-page regression: node scripts/test-sync-repair.cjs [unpacked design-final.html]
const assert = require('node:assert/strict');
const {chromium}=require('playwright'), {pathToFileURL}=require('node:url');
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
 const page=await b.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route(/^https?:/,r=>r.abort());
 await page.goto(pathToFileURL(process.argv[2]||'design-final.html').href);await page.waitForTimeout(1100);
 const results=await page.evaluate(async motion=>{
 const out={}, vault={}, wait=t=>new Promise(r=>setTimeout(r,t));
 let counts,paths,balance=20,scenario='good',held=[],reject=false,tips=[];
 const clear=()=>{counts={sync:0,lsRead:0,lsWrite:0,header:0,diag:0};paths=[]};
 clear();
 function request(url,...args){
   const id=args.at(-1),path=new URL(url).pathname;paths.push(path);
   const me=path.endsWith('/auth/me');
   let status=200,body=me?{data:{id:7,balance}}:{data:{total_requests:1,today_actual_cost:1,total_tokens:1}};
   if(['busy','allBusy'].includes(scenario)){status=(scenario==='allBusy'||path.startsWith('/api/v1/')||path==='/profile')?503:401;body={message:status===503?'busy':'unauthorized'}}
   if(scenario==='expired'||scenario==='late'){status=401;body={message:'token expired'}}
   if(scenario==='semantic'){body={success:false,message:'token expired'}}
   if(scenario==='empty'){body={}}
   if(scenario==='staleTrue'||scenario==='staleFalse'||scenario==='todayOnly'){
     const positive=scenario==='staleTrue';
     body=args[0]==='POST'?{success:true,data:{}}:{success:true,data:{enabled:true,...(scenario==='todayOnly'?{}:{claimed:positive}),stats:{checked_in_today:!positive}}};
     paths[paths.length-1]=args[0]+' '+path;
   }
   if(scenario==='style'){if(path.endsWith('/status'))body={data:{checked_in_today:false,enabled:true}};else status=404}
   if(scenario==='models')body={data:args[1].includes('mock-slot-4')?[{id:'gpt-4o'}]:[]};
   if(scenario==='storage')body={data:{id:7,balance,username:'new-name'}};
   if(scenario==='conflict'){status=409;body={success:false,message:'database conflict, transaction failed'}}
   if(scenario==='newapi'){body={success:true,data:{id:7,username:'test',quota:0}}}
   const reply=()=>window.__museHttpResult(id,{status,body:JSON.stringify(body)});
   if(scenario==='late'||scenario==='hold')held.push(reply);else setTimeout(reply,0);
 }
 window.MuseBridge={httpFetch:request,sessionFetch:request,sessionFetchEx2:request,
 storeGet(k){return vault[k]??null},storePut(k,v){vault[k]=v;return true},
 storePutSync(k,v){counts.sync++;if(reject)return false;vault[k]=v;return true},
 acctLsGet(){counts.lsRead++;return '{}'},acctLsSave(){counts.lsWrite++;return true},
 getStationSensitiveHeaders(){counts.header++;return '{}'},logDiagEx(){counts.diag++}};
 tipMsg=s=>tips.push(s);MuseBridge.webLogin=()=>{throw Error('unexpected login')};autoReloginCfg.enabled=true;
 let seq=0;function setup(n){
  const prefix='sample'+(++seq)+'x';
  stations=Array.from({length:n},(_,i)=>{
    const origin='https://'+prefix+i+'.invalid';
    const st={id:prefix+i,name:'站点'+i,type:'webview',adapterResolved:'sub2',webLogin:true,siteUrl:origin,apiBase:origin+'/v1',hasCred:true,checkin:'todo',state:'ok',dataKind:'live',live:{balance:20,todayCost:0,updatedAt:Date.now()}};
    ensureAccounts(st);
    Store.put(credKeyOf(st),JSON.stringify({webUserId:'7',webUserRaw:JSON.stringify({id:7,balance:20}),webToken:'mock-session',sessionAt:Date.now(),sessionOk:true,webHasCookie:true}));
    return st;
  });
  dailyCk={day:todayStr(),source:'auto',per:{}};
  clear();return stations[0];
 }
 const opts={skipCheckinMark:true,fast:true};
 function state(st,r){const c=getCred(st)||{};return {r,state:st.state,balance:st.live?.balance,session:c.sessionOk,token:!!c.webToken,login:st.loginCheck?.state,dropped:isAccountDropped(st,c),relogin:reloginEligible(st,false),paths:[...paths],...counts}}
 const run=st=>refreshStationAllAccounts(st,null,{...opts,verifySession:true});
 appUpdateCfg.autoCheck=false;_ccVerSyncAt=Date.now();
 setFxMode(motion);setup(16);refreshing=true;
 out.batch=[];
 for(balance of [20,21,21]){
  clear();const r=await refreshPool(stations.slice(0,11),5,null,opts);
  out.batch.push({balance,result:r,correct:stations.slice(0,11).filter(s=>s.live?.balance===balance).length,network:paths.length,...counts});
 }
 refreshing=false;
 clear();for(let i=0;i<16;i++)pushLocalDiag('refresh','same',0,'identical','WARN');
 out.repeat={...counts};
 clear();for(let i=0;i<16;i++)pushLocalDiag('refresh','station'+i,0,'failed','WARN');
 out.unique={...counts};
 for(scenario of ['semantic','empty','allBusy','busy','expired']){
   const st=setup(1);out[scenario]=state(st,await run(st));
   if(scenario==='expired'){scenario='good';clear();out.retry=state(st,await run(st))}
 }
 scenario='late';let st=setup(1);
 const pending=run(st);await wait(35);
 const c=getCred(st);setCred(st,{...c,webToken:'new-session',sessionAt:Date.now()});counts.sync=0;
 const before=getCred(st).webToken==='new-session';const amount=held.length;scenario='expired';held.splice(0).forEach(f=>f());
 out.late={amount,before,...state(st,await pending),newKept:getCred(st)?.webToken==='new-session'};
 scenario='storage';st=setup(1);balance=25;reject=true;
 out.failedWrite=state(st,await run(st));reject=false;
 out.failedWrite.persistedBalance=JSON.parse(JSON.parse(vault[credKeyOf(st)]).webUserRaw).balance;
 scenario='newapi';st=setup(1);st.type=st.adapterResolved='newapi';
 const auth={...getCred(st),webAccessToken:'simulated-access',webAccessExp:Date.now()+60000};
 Store.put(credKeyOf(st),JSON.stringify(auth));out.newapi=state(st,await run(st));
 scenario='late';clear();
 const staleNew=run(st);await wait(35);
 setCred(st,{...getCred(st),webAccessToken:'simulated-next',sessionAt:Date.now()});
 scenario='expired';held.splice(0).forEach(f=>f());
 out.lateNew={r:await staleNew,kept:getCred(st).webAccessToken==='simulated-next'};
 scenario='hold';setup(16);autoRef.enabled=false;tips=[];
 const task=maybeAutoRefresh();await wait(60);
 const started=refreshing,initial=paths.length;
 await Promise.all([testConnectivity(),fetchAllModels(),fetchAllKeys()]);
 out.start={started,initial,tips:[...tips],extraRequests:paths.length-initial};
 stopRefreshAll();scenario='good';held.splice(0).forEach(f=>f());await task;await wait(150);
 out.start.loading=stations.filter(s=>s.state==='loading').length;
 out.start.refreshing=refreshing;
 out.start.cleared=!afterRefreshAction;
 scenario='good';st=setup(1);let orders=0;
 const job=async()=>{if(!refreshing)orders++};
 const cycle=maybeAutoRefresh();enqueueAfterRefresh('test',job);await cycle;
 enqueueAfterRefresh('test',job);enqueueAfterRefresh('test',job);await runAfterRefresh(null);
 out.queue=orders;
 scenario='conflict';st=setup(1);st.ckApi={custom:true,url:'/claim',method:'POST'};
 out.conflict=(await tryRecordedCkApi(st,getCred(st),20,{})).kind;
 const savedFetch=window.fetch;
 window.fetch=async()=>new Response(JSON.stringify({success:true,message:'already claimed today'}),{status:200});
 st=setup(1);st.ckApi={custom:true,url:'https://example.invalid/claim',method:'POST'};
 out.crossOrigin=(await tryRecordedCkApi(st,getCred(st),20,{})).kind;
 window.fetch=savedFetch;
 
 scenario='good';balance=21;setup(16);refreshing=true;
 const all=await refreshPool(stations.slice(0,11),9,null,{skipDroppedSession:true});
 out.full={ok:all.filter(x=>x==='ok').length,paths:[...new Set(paths)],requests:paths.length,...counts};
 refreshing=false;
 out.checkin=[];
 for(scenario of ['staleTrue','staleFalse','todayOnly']){
   st=setup(1);st.type=st.adapterResolved='newapi';
   const r=await ckNewApi(st,{token:'mock',userId:'7'},20,{});
   out.checkin.push({scenario,kind:r.kind,checkin:st.checkin,paths:[...paths]});
 }
 scenario='style';out.style=[];
 for(const style of ['a','']){
   st=setup(1);st.checkin='pending';st.checkinStyle=style;
   await probeSub2Checkin(st,getCred(st));syncActiveToAccount(st);
   out.style.push({style,checkin:st.checkin,eligible:ckBatchEligible(st,activeAcctOf(st)),paths:[...paths]});
 }
 scenario='models';st=setup(1);st.models=['gpt-4o'];syncActiveToAccount(st);
 const a=activeAcctOf(st);st.accounts.push({id:'second',label:'secondary',models:[]});
 for(const ac of st.accounts)Store.put(credKeyOf(st,ac),JSON.stringify({keys:['mock-'+ac.id]}));
 ensureGwInit();
 const routes=()=>buildGatewayRoutesPayload().map(r=>[r.acctId,r.models,r.fallbackModels]);
 const chats=()=>collectAutoModelCandidates('general',{}).map(c=>[c.acct.id,c.model]);
 gwCfg.onlyVerified=false;out.catalog={routes:routes(),assistant:chats()};
 gwCfg.onlyVerified=true;out.catalog.verified=routes();
 gwCfg.onlyVerified=false;st.accounts[1].models=['gpt-4o-mini'];out.catalog.own=routes();out.catalog.ownAssistant=chats();
 clear();const extraKeys={keys:Array.from({length:5},(_,i)=>'mock-slot-'+i)};
 Store.put(credKeyOf(st),JSON.stringify(extraKeys));
 out.keys={five:await fetchModels(st,extraKeys,{}),paths:[...paths]};clear();
 out.keys.fifth=await fetchModels(st,{keys:extraKeys.keys.slice(-1)},{});out.keys.fifthCalls=paths.length;
 scenario='semantic';
 try{const r=await communityFetch('/listStations',{method:'GET'});out.community={resolved:true,success:r?.success}}catch(e){out.community={resolved:false,error:e.message}}
 scenario='good';await wait(450);
 const original=metaPayloadHash;let hashes=0,ms=0,size=0,writes=0;
 metaPayloadHash=(...args)=>{const t=performance.now();const res=original(...args);ms+=performance.now()-t;hashes++;return res};
 MuseBridge.syncNativeMeta=(a,b)=>{writes++;size=new TextEncoder().encode(a+b).length;return true};
 out.meta=[];
 for(const n of [16,48]){
   setup(n);hashes=ms=size=writes=0;
   _metaLastAt=0;_metaLastHash='';const t=performance.now();syncNativeMetaToAndroid(true);
   out.meta.push({n,hashes,size,writes,hashMs:+ms.toFixed(1),totalMs:+(performance.now()-t).toFixed(1)});
 }
 const vector=(x,y)=>{
   let h=0xcbf29ce484222325n;
   for(const v of new TextEncoder().encode(x+'\n'+y))h=((h^BigInt(v))*0x100000001b3n)&0xffffffffffffffffn;
   return h.toString(16).padStart(16,'0')
 };
 out.compatible=['','a','☀镜站🧪','long'.repeat(50000)].every(x=>vector(x,x)===original(x,x));
 const receipts=[];
 MuseBridge.syncNativeMetaAsync=(a,b,id)=>receipts.push([id,vector(a,b)]);
 writes=0;st=setup(1);
 for(const name of ['one','two']){st.name=name;_metaLastAt=0;syncNativeMetaToAndroid(true)}
 for(const [id,hash] of receipts.slice().reverse()){
    window.__museHttpResult(id,{state:'confirmed',ok:true,payloadHash:hash});
    await Promise.resolve();
 }
 out.asyncMeta={writes,sent:receipts.length,latest:_metaLastHash===receipts[1]?.[1]};
 st=setup(1);
 let redacted=redactDiagText('mock-session');
 Store.put(credKeyOf(st),JSON.stringify({webToken:'rotated-sample'}));
 out.hidden=redacted==='***'&&redactDiagText('rotated-sample')==='***';
 return out;
 },process.env.MOTION||'simple');
 console.log(JSON.stringify({browser:b.version(),errors,...results},null,2));
 const d=results;
 assert.deepEqual(errors,[]);
 assert.ok(d.batch.every(x=>x.correct===11 && x.sync===0 && x.lsRead===0 && x.lsWrite===0));
 assert.equal(d.repeat.diag,1);assert.equal(d.unique.diag,16);
 assert.ok(d.repeat.header+d.unique.header<=16 && d.hidden);
 assert.ok(d.late.newKept&&d.late.r==='skip'&&d.late.session);
 assert.ok(d.newapi.r==='ok' && d.lateNew.r==='skip'&& d.lateNew.kept);
 assert.ok(d.busy.paths.length===1 && d.busy.login==='congested' && d.busy.token && !d.busy.relogin);
 assert.ok(d.semantic.r==='needlogin' && d.empty.r==='error' && d.empty.login!=='valid');
 assert.ok(d.expired.r==='needlogin' && !d.expired.token && d.retry.paths.length && d.retry.r==='ok');
 assert.ok(d.failedWrite.sync===1 && d.failedWrite.lsWrite===0 && d.failedWrite.r==='error');
 assert.ok(d.start.started && d.start.loading===0 && !d.start.refreshing && d.start.cleared && d.queue===1);
 assert.ok(d.full.ok===11 && d.full.sync===0);
 assert.deepEqual(d.checkin.map(x=>x.kind),['done','already','already']);
 assert.deepEqual(d.checkin.map(x=>x.paths.length),[2,1,1]);
 assert.ok(d.style.every(x=>x.eligible) && d.conflict==='unconfirmed' && d.crossOrigin==='already');
 assert.ok(d.catalog.routes.length===1 && d.catalog.assistant.length===1 && d.catalog.verified.length===1);
 assert.equal(d.catalog.own[1][1][0],'gpt-4o-mini');assert.equal(d.catalog.ownAssistant[1][1],'gpt-4o-mini');
 assert.ok(d.keys.paths.length===5 && d.keys.five[0]==='gpt-4o' && !d.community.resolved);
 assert.ok(d.compatible && d.meta.every(x=>x.hashes===1 && x.writes===1));
 assert.deepEqual(d.asyncMeta,{writes:0,sent:2,latest:true});
 console.log('PASS sync/session/check-in/gateway regression');
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
