// CHROME=$(which chromium) NODE_PATH=$(npm root -g) node scripts/test-number-order.cjs [extracted APK page]
const {chromium}=require('playwright');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route(/^https?:/,r=>r.abort());
  await p.goto(pathToFileURL(process.argv[2]||'design-final.html').href);
  await p.waitForTimeout(1200);
  const report=await p.evaluate(async()=>{
    const wait=ms=>new Promise(r=>setTimeout(r,ms)),q=s=>document.querySelector(s);
    const check=(cond,label)=>{if(!cond)throw Error(label)};
    setFxMode('jelly');
    stations=Array.from({length:12},(_,i)=>{
      const st={id:'local'+i,name:'演示 '+i,addedAt:Date.now()+i,type:'newapi',siteUrl:'https://mock'+i+'.invalid',
        webLogin:true,adapterResolved:'newapi',hasCred:true,state:'ok',dataKind:'live',checkin:'todo',
        live:{balance:20,todayCost:0,updatedAt:Date.now()}};
      ensureAccounts(st);
      return st;
    });
    ovViewMode='group';ovGrpCollapsedMap={};
    const sync=()=>syncOverviewInPlace(true,{force:true,batchRefresh:true});
    const set=n=>{stations.forEach(st=>{st.live.balance=n});sync()};
    sync();
    await wait(480);
    const read=()=>Number(q('#ovHeroBal').textContent.replace(/[^0-9.]/g,''));
    check(read()===240,'starting amount '+read());
    set(30);
    await wait(75);
    const mid=read();
    check(mid>240 && mid<360,'no visible number roll '+mid);
    check(!document.getAnimations().some(a=>a.effect.target.matches('.mg-row-wrap,.mini,#ovHeroBal')),'unexpected scale or reorder on normal refresh');
    set(25);
    await wait(425);
    check(read()===300 && q('#ovHeroBal .money-dec'),'roll must finish with latest formatted target');
    const func=window.requestAnimationFrame, testFrames=[];
    window.requestAnimationFrame=cb=>{if(cb.name==='updateFrame'){testFrames.push(cb);return 888888}return func.call(window,cb)};
    // 模拟折叠保护阻止整页刷新。解除保护后仍有数字滚动，但不再叠加完整的第二轮。
    protectFoldInput(1000);
    stations.forEach(st=>{st.live.balance=35});
    syncOverviewInPlace(false,{batchRefresh:true});
    check(_ovDirty && read()===300 && !testFrames.length,'changed fold target while protected');
    await wait(190);
    clearTimeout(foldInputTimer);foldInputTimer=null;
    flushDeferredUiSyncs();
    const resumed=performance.now();
    for(const ms of [0,33,66,99,132,165]){
      check(testFrames.length===1,'missing deferred number frame');
      testFrames.shift()(resumed+ms);
      if(ms===66)check(read()>300 && read()<420,'deferred roll skipped');
    }
    check(read()===420 && !testFrames.length,'fold wait was followed by a second full roll');
    set(40);
    const start=performance.now();
    for(const ms of [0,51,102]){
      check(testFrames.length===1,'expected one shared callback, found '+testFrames.length);
      testFrames.shift()(start+ms);
    }
    window.requestAnimationFrame=func;
    check(read()===480 && !testFrames.length,'two slow frames must complete roll');
    set(20);setFxMode('simple');
    check(read()===240,'disable finishes immediately');
    setFxMode('jelly');enterManage();await wait(260);
    const ids=()=>Array.from(document.querySelectorAll('#stationListBox .mg-row-wrap'),el=>el.dataset.stid);
    const moves=()=>document.getAnimations().filter(a=>a.effect.target.matches('.mg-row-wrap'));
    check(ids().length===12,'manage rows');
    sortStationsBy('time');
    const firstSort=moves().length;
    check(ids()[0]==='local11' && firstSort>0 && firstSort<=12,'reorder '+firstSort);
    moveStationTop('local10');
    check(ids()[0]==='local10' && moves().length>0,'interruptible pin');
    await wait(380);
    renderManageHost(true);
    check(!moves().length && ids()[0]==='local10','no animation for unchanged order');
    setFxMode('simple');moveStationTop('local8');
    check(!moves().length && ids()[0]==='local8','off');
    return {mid,firstSort,slowFrames:'final',latestValue:300};
  });
  assert.deepEqual(errors,[]);
  console.log('PASS',report);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
