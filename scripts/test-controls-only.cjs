// CHROME=$(which chromium) NODE_PATH=$(npm root -g) node scripts/test-controls-only.cjs [extracted APK HTML]
const { chromium }=require('playwright');
const { pathToFileURL }=require('node:url');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox','--disable-dev-shm-usage']});
 try {
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route(/^https?:/,r=>r.abort());
  await page.goto(pathToFileURL(process.argv[2]||'design-final.html').href);
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:3});
  await page.waitForTimeout(1100);
  const report=await page.evaluate(async()=>{
    const wait=n=>new Promise(done=>setTimeout(done,n));
    const q=s=>document.querySelector(s);
    const check=(ok,label)=>{if(!ok)throw Error(label)};
    const active=()=>document.getAnimations().filter(a=>a.playState==='running');
    const report={};
    setFxMode('jelly');
    await wait(320);
    check(q('#jzBubbles') && window.JZSpringBurst && YouthMotion.burstConfetti,'background and burst restored');
    const repeated=()=>active().filter(a=>a.effect.target.matches('.mini,.mg-row-wrap,#ovHeroBal,.ov-cat-card,.ov-cat-drawer'));
    check(!repeated().length,'no idle list replay');
    let canvasAdds=0;
    const observer=new MutationObserver(rs=>rs.forEach(r=>r.addedNodes.forEach(n=>{if(n.nodeName==='CANVAS')canvasAdds++})));
    observer.observe(document.body,{subtree:true,childList:true});
    const row=document.createElement('div');
    row.innerHTML='<div class="ck-right">准备</div>';
    q('#ckList').appendChild(row);
    ckSetRight(row,'<span class="ck-st ok">成功</span>');
    check(row.classList.contains('st-ok')&&row.textContent==='成功','check-in result');
    await wait(80);
    YouthMotion.burstConfetti(22); YouthMotion.burstConfetti(24);
    await wait(60);
    check(canvasAdds===1 && document.querySelectorAll('#jzBurstCanvas').length===1,'single shared burst canvas');
    observer.disconnect();row.remove();
    kickAutoRelogin=async()=>[];
    bridgeFetch=async()=>({ok:true,status:200,text:'{"success":true,"data":{}}'});
    window.MuseBridge={acctSessionSwitchAsync(origin,key,id){setTimeout(()=>window.__museHttpResult(id,{ok:true}),6)}};
    for(const [n,mode] of [[16,'jelly'],[48,'jelly'],[48,'simple']]){
      setFxMode(mode);
      ovViewMode='group';ovGrpCollapsedMap={};stationFilter='all';
      stations=Array.from({length:n},(_,i)=>{
        const origin='https://mock'+i+'.invalid';
        const st={id:'mock'+i,name:'演示站点 '+i,type:'newapi',siteUrl:origin,apiBase:origin+'/v1',
          webLogin:true,adapterResolved:'newapi',hasCred:true,state:'ok',dataKind:'live',checkin:'todo',
          live:{balance:20,todayCost:0,updatedAt:Date.now()},models:Array.from({length:60},(_,j)=>'model-'+j)};
        ensureAccounts(st);
        Store.put(credKeyOf(st),JSON.stringify({userId:1,webHasCookie:true,sessionAt:Date.now(),sessionOk:true}));
        return st;
      });
      dailyCk={day:todayStr(),source:'auto',per:{}};
      syncOverviewInPlace(true,{force:true});
      check(overviewAccountPass===null,'account pass leaked');
      await wait(470);
      const sample=()=>q('.mini[data-stid="mock'+(n===16?4:32)+'"]');
      if(n===48){sample().scrollIntoView({block:'center'});await wait(700)}
      check(sample().innerText.includes('20.00'),'pre-refresh '+n);
      let completed=0;
      fetchSessionAuto=fetchNewApi=async()=>{
        await wait(100);
        if(++completed===n && n===16){
          q('.ov-cat-head').click();
          await wait(55);
          q('.ov-cat-head').click();
        }
        return {balance:21,todayCost:1,updatedAt:Date.now()};
      };
      let running=true,maxFold=0,other=new Set();
      function inspect(){
        let fold=0;
        for(const a of active()){
          if(a.effect.target.matches('.ov-cat-card,.ov-cat-drawer,.ov-cat-chev svg'))fold++;
          else other.add([a.effect.target.id||a.effect.target.className,a.animationName||a.transitionProperty||'WAAPI'].join('/'));
        }
        maxFold=Math.max(maxFold,fold);
        if(running)requestAnimationFrame(inspect);
      }
      inspect();
      await refreshAll(false);await wait(750);running=false;
      const visible=sample().innerText;
      check(completed===n&&stations.every(s=>s.live.balance===21),'mock data '+completed);
      check(visible.includes('21.00') && !visible.includes('20.00'),'visible balance '+visible);
      check(![...other].some(s=>s.includes('mg-row-wrap')||s.includes('ovHeroBal/WAAPI')),'unexpected reorder during sync');
      check(n!==16||maxFold>0,'missing fold');
      check(!repeated().length,'repeated row animation after sync');
      report[mode+n]={completed,maxFold,other:[...other],visibleBalance:21};
    }
    return report;
  });
  assert.deepEqual(errors,[]);
  console.log('PASS',JSON.stringify(report));
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
