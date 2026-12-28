// Run with CHROME=$(which chromium) NODE_PATH=$(npm root -g) node scripts/bench-tab-refresh.cjs [APK HTML]
// afterPaint estimates the first render opportunity via rAF + timer. The array holds the 5th and 10th sorted sample of 10.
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
    communityLoad=()=>{communityState.stations=[];renderCommunity()};
    dailyCk={day:todayStr(),source:'auto',per:{}};
    kickAutoRelogin=async()=>[];
    bridgeFetch=async()=>({ok:true,status:200,text:'{"success":true,"data":{}}'});
    window.MuseBridge={acctSessionSwitchAsync(origin,key,id){setTimeout(()=>window.__museHttpResult(id,{ok:true}),6)},
      getVaultSecurityState(){return '{}'}, getVaultSecurityStateAsync(id){setTimeout(()=>window.__museHttpResult(id,{}),20)}};
    const profile=[];
    for(const mode of ['jelly','simple']){
      setFxMode(mode);syncOverviewInPlace(true,{force:true});await wait(480);
      let completed=0;
      fetchSessionAuto=fetchNewApi=async()=>{
        await wait(160);completed++;
        return {balance:mode==='jelly'?21:22,todayCost:1,updatedAt:Date.now()};
      };
      const sequence=['Tools','Chat','Stations','Community','Chat','Tools','Stations','Community','Tools','Stations'];
      const times={};
      const tap=async phase=>{
        const js=[],frame=[],gaps=[];
        let tickId=0,last=performance.now();
        function sampleFrame(){const now=performance.now();gaps.push(now-last);last=now;tickId=requestAnimationFrame(sampleFrame)}
        tickId=requestAnimationFrame(sampleFrame);
        for(const tab of sequence){
          const st=performance.now(),shown=after();q('#nav'+tab).click();js.push(performance.now()-st);
          await shown;frame.push(performance.now()-st);
          await wait(105);
        }
        const stat=arr=>[...arr].sort((a,b)=>a-b).filter((v,i)=>i===4||i===9).map(Math.round);
        cancelAnimationFrame(tickId);times[phase]={clickMax:Math.round(Math.max(...js)),afterPaint:stat(frame),framesMs:frame.map(Math.round),gapsOver50:gaps.filter(x=>x>50).length,maxGap:Math.round(Math.max(...gaps)),completed};
      };
      await tap('idle');
      const task=refreshAll(false);await wait(20);await tap('sync');await task;await wait(490);
      await tap('settled');
      check(completed===48,'completed '+completed);
      check(stations.every(s=>s.live.balance===(mode==='jelly'?21:22)),'balance mismatch');
      profile.push([mode,times]);
    }
    return profile;
  });
  assert.deepEqual(errors,[]); console.log(process.argv[2],JSON.stringify(results));
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
