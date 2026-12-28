// CHROME=$(which chromium) NODE_PATH=$(npm root -g) node scripts/test-overview-fold.cjs
const {chromium}=require('playwright');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox','--disable-dev-shm-usage']});
  try {
    const errors=[];
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    page.on('pageerror',e=>errors.push(e.message));
    await page.route(/^https?:/,r=>r.abort());
    await page.goto(pathToFileURL(process.argv[2]||'design-final.html').href);
    await page.waitForTimeout(1050);
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate',{rate:3});
    await page.evaluate(()=>{
      setFxMode('jelly');
      stations=Array.from({length:16},(_,i)=>{
        const origin='https://demo'+i+'.invalid';
        const st={id:'demo'+i,name:'测试站点 '+i,type:'newapi',siteUrl:origin,apiBase:origin+'/v1',
          webLogin:true,adapterResolved:i<11?'sub2':i<14?'newapi':'generic',hasCred:true,state:'ok',
          dataKind:'live',live:{balance:20,todayCost:0,updatedAt:Date.now()},checkin:'todo'};
        const accts=ensureAccounts(st);
        if(i===0)accts.push({...accts[0],id:'alt',label:'副号'});
        for(const a of accts) Store.put(credKeyOf(st,a),JSON.stringify({userId:1,webHasCookie:true,sessionAt:Date.now(),sessionOk:true}));
        return st;
      });
      ovGrpCollapsedMap={};
      stations.forEach(s=>{ovGrpCollapsedMap[stationGroupInfo(s).key]=true});
      ovViewMode='group';
      syncOverviewInPlace(true,{force:true});
      window.group=()=>document.querySelector('#stationListBox .ov-cat-card');
      window.rows=()=>group().querySelector('.ov-cat-drawer');
      window.shown=()=>rows().offsetHeight>40 && +getComputedStyle(rows().firstChild).opacity>.5;
      window.m={calls:0,heightAnimations:0,blockingHaptics:0};
      let inside=false;
      const animate=Element.prototype.animate;
      Element.prototype.animate=function(k,o){
        if(this.matches('.ov-cat-drawer,.ma-drawer')&&k.some(f=>'height' in f)) m.heightAnimations++;
        return animate.call(this,k,o);
      };
      const toggle=toggleOvGroupCard;
      toggleOvGroupCard=function(...args){
        const start=performance.now();
        inside=true;
        m.calls++;
        toggle.apply(this,args);
        inside=false;
        if(m.calls===1){
          m.handler=+(performance.now()-start).toFixed(1);
          requestAnimationFrame(function check(){
            if(shown())m.firstVisible=Math.round(performance.now()-start);
            else if(performance.now()-start<500)requestAnimationFrame(check);
          });
        }
      };
      hapticEnabled=true;
      window.MuseBridge={haptic(){
        // Simulate one blocking Android bridge call.
        if(inside)m.blockingHaptics++;
        const until=performance.now()+18;
        while(performance.now()<until){}
      }};
      kickAutoRelogin=async()=>[];
      bridgeFetch=async()=>({ok:true,status:200,text:'{}'});
      fetchSessionAuto=async()=>{await new Promise(r=>setTimeout(r,160));return {balance:21,todayCost:1,updatedAt:Date.now()}};
    });
    await page.waitForTimeout(500);
    await page.evaluate(()=>{window.batch=refreshAll(true)});
    await page.locator('#stationListBox .ov-cat-chev').first().tap();
    await page.waitForTimeout(375);
    const result=await page.evaluate(async()=>{
      const wait=ms=>new Promise(r=>setTimeout(r,ms));
      m.duringSync=refreshing;
      m.count=rows().querySelectorAll('.mini').length;
      const head=()=>group().querySelector('.ov-cat-head');
      head().click();
      await wait(45);
      head().click();
      await batch;
      await wait(490);
      m.reopened=shown() && head().getAttribute('aria-expanded')==='true';
      if(!shown()){head().click();await wait(375)}
      const sub=group().querySelector('.m-exp-btn');
      sub.click();
      m.account=sub.getAttribute('aria-expanded')==='true' && group().querySelector('.ma-drawer').offsetHeight>0;
      sub.click();
      toggleAllOvGroups();
      const cards=()=>[...document.querySelectorAll('#stationListBox .ov-cat-card')];
      m.openAll=cards().every(c=>c.classList.contains('open'));
      toggleAllOvGroups();
      m.closedAll=cards().every(c=>!c.classList.contains('open')) && document.getElementById('ovGrpAllBtn').textContent==='全部展开';
      await wait(410);
      setFxMode('simple');
      head().click();
      m.simple=shown();
      await wait(275);
      m.saved=JSON.parse(localStorage.getItem(OV_GRP_COL_LS))[group().dataset.gkey]===false;
      m.savedAccounts=!JSON.parse(localStorage.getItem(MULTI_EXP_LS)).demo0;
      m.fresh=stations.every(s=>s.live.balance===21);
      return m;
    });
    console.log(JSON.stringify(result));
    assert.deepEqual(errors,[]);
    assert.equal(result.count,11);
    for(const k of ['duringSync','reopened','openAll','closedAll','account','simple','saved','savedAccounts','fresh'])assert.ok(result[k],k);
    assert.equal(result.heightAnimations,0);
    assert.equal(result.blockingHaptics,0);
    assert.ok(result.firstVisible>=0);
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
