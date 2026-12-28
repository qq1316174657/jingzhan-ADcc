// Run with CHROME=$(which chromium) NODE_PATH=$(npm root -g) node scripts/test-tab-latency.cjs [APK HTML]
const {chromium}=require('playwright');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox']});
 try {
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route(/^https?:/,r=>r.abort());
  await p.goto(pathToFileURL(process.argv[2]||'design-final.html').href);
  await p.waitForTimeout(1200);
  const c=await p.context().newCDPSession(p);
  await c.send('Emulation.setCPUThrottlingRate',{rate:3});
  const results=await p.evaluate(async()=>{
    const check=(ok,msg)=>{if(!ok)throw Error(msg)};
    const q=s=>document.querySelector(s), wait=n=>new Promise(done=>setTimeout(done,n));
    const after=()=>new Promise(done=>requestAnimationFrame(()=>setTimeout(done,0)));
    const report={}, n=48;
      stations=Array.from({length:n},(_,i)=>{
        const origin='https://mock'+i+'.invalid';
        const st={id:'mock'+i,name:'演示站点 '+i,type:'newapi',siteUrl:origin,apiBase:origin+'/v1',
          webLogin:true,adapterResolved:'newapi',hasCred:true,state:'ok',dataKind:'live',checkin:'todo',
          live:{balance:20,todayCost:0,updatedAt:Date.now()},models:Array.from({length:60},(_,j)=>'model-'+j)};
        ensureAccounts(st);
        Store.put(credKeyOf(st),JSON.stringify({userId:1,webHasCookie:true,sessionAt:Date.now(),sessionOk:true}));
        return st;
      });
    let single=0,batch=0,keys=0,asyncReads=0,syncReads=0,token;
    window.MuseBridge={
      storeGet(){single++;return null},
      storeGetBatch(raw){
        const list=JSON.parse(raw);batch++;keys+=list.length;
        return JSON.stringify(Object.fromEntries(list.map(k=>[k,null])));
      },
      hasOriginCookies(){return false},
      getVaultSecurityState(){syncReads++;return '{}'},
      getVaultSecurityStateAsync(id){asyncReads++;token=id}
    };
    for(const [name,f] of Object.entries({tools:buildTools,chat:pickDefaultChatTarget,detail:()=>buildDetailInner(stations[0])})){
      Store.clearCache();single=batch=keys=0;f();
      report[name]={single,batch,keys};
      check(name==='detail' ? keys+single<=1 : batch===1 && keys===48 && single===0, name+' '+JSON.stringify(report[name]));
    }
    let loads=0,chats=0,tools=0,overview=0;
    communityLoad=()=>{loads++;communityState.stations=[];renderCommunity()};
    const origChat=ensureChatStudioReady,origTools=buildTools,origOv=syncOverviewInPlace;
    ensureChatStudioReady=()=>{chats++;return origChat()};
    buildTools=()=>{tools++;return origTools()};
    syncOverviewInPlace=(...args)=>{overview++;return origOv(...args)};
    const nav=id=>q('#nav'+id).click();
    for(const mode of ['jelly','simple']){
      setFxMode(mode);await wait(120);refreshing=true;
      _ovDirty=_toolsDirty=true;
      const start=[loads,chats,tools,overview,asyncReads].join(',');
      for(let i=0;i<6;i++){nav('Tools');nav('Chat');nav('Community');nav('Stations')}
      check(activeTab==='stations'&&!q('#pagesRoot').inert&&!q('#communityHost.open'),'immediate selection');
      const st=stations[0],acct=st.accounts[0];
      const pending=new Map([[st.id,{st,acct,generation:acct._refGen}]]);
      previewRefreshRows(pending);
      check(pending.size===1,'row preview ran before first frame');
      check([loads,chats,tools,overview,asyncReads].join(',')===start,'work during click');
      await after();
      check(!loads&&!chats&&!tools&&_toolsDirty&&!_ovDirty,'only visible page repainted');
      check(!document.body.classList.contains('tab-sliding'),'tap left swipe gate active');
      if(mode==='jelly'){
        MirrorSpringFold.enterPage(q('#pagesRoot'));
        previewRefreshRows(pending);
        check(MirrorSpringFold.pageActive() && pending.size===1,'row preview ran during entry');
        MirrorSpringFold.cancelPage();
      }
      previewRefreshRows(pending);
      check(!pending.size,'row preview did not resume');
      const before=overview;
      setFilter('ok');setFilter('todo');setFilter('all');
      check(overview===before,'filter click did full redraw');
      await after();
      check(overview===before+1&&stationFilter==='all','filter changes not merged');
      refreshing=false;
    }
    setFxMode('jelly');
    nav('Tools');await after();
    check(q('#toolsPrefTile') && asyncReads===1 && !syncReads,'async vault request');
    openPrefSheet();
    check(asyncReads===1,'two vault reads in flight');
    window.__museHttpResult(token,{softwareFallback:true,swRemaining:1});
    check(q('#vaultSecState').textContent.includes('降级')&&!vaultPending,'vault response');
    closePrefSheet();
    nav('Chat');await after();
    nav('Community');await after();
    check(loads===1&&chats===1,'visible destinations initialized');
    await wait(400);
    check(!document.getAnimations().some(a=>a.playState==='running'&&a.effect.target.closest('#chatView')),'covered chat motion');
    nav('Stations');await after();
    return report;
  });
  for(const tab of ['Chat','Stations','Community','Tools']){
    await p.tap('#nav'+tab);
    await p.waitForTimeout(360);
    assert.equal(await p.locator('#nav'+tab).getAttribute('aria-current'),'page');
  }
  const rows=await p.evaluate(()=>{
    openPrefSheet();document.querySelector('.switch-stats').open=true;
    return document.querySelector('#switchStats').innerText.split('\n');
  });
  assert.equal(rows.length,12);
  assert.ok(rows.slice(0,4).every(row=>/^\S+\s+\d+ \/ \d+ \/ \d+ \/ \d+$/.test(row)),rows.join(','));
  assert.deepEqual(errors,[]);
  console.log('PASS',results,rows.slice(0,4));
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
