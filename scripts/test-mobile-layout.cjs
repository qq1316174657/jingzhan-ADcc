// NODE_PATH=$(npm root -g) CHROME=$(which chromium) node scripts/test-mobile-layout.cjs
const {chromium}=require('playwright');
const {resolve}=require('node:path');
const {pathToFileURL}=require('node:url');
(async()=>{
  const b=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox','--disable-dev-shm-usage']});
  let bad=0,tests=0;
  function check(cond,label) { tests++; if(!cond){console.error('FAIL',label);bad++} }
  try {
    const p=await b.newPage({viewport:{width:320,height:740},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
    p.on('pageerror',e=>check(false,e.message));
    await p.route(/^https?:/,r=>r.abort());
    await p.goto(pathToFileURL(resolve(process.argv[2] || 'design-final.html')).href);
    await p.waitForTimeout(300);
    for(const width of [320,360,390,440]) {
      await p.setViewportSize({width,height:740});
      for(const font of [100,125]) {
        const out=await p.evaluate(async font=>{
          displayScaleCfg.fontMode='manual';
          displayScaleCfg.fontPct=font;
          applyDisplayScale();
          stations[0].name='很长的站点名称 ABCDEFGHIJKLMNOPQRSTUVWXYZ 123456789';
          renderAll(null,true);
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          const rect=sel=>document.querySelector(sel).getBoundingClientRect();
          const checks={};
          for(const f of ['ok','todo','warn','all']) {
            document.querySelector('#segWrap [data-f="'+f+'"]').click();
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            const a=rect('#segWrap .seg-btn.on'),t=rect('#segThumb');
            checks[f]=stationFilter===f && ['top','left','width','height'].every(k=>Math.abs(a[k]-t[k])<=1.25);
          }
          renderAll(stations[0].id);
          const head=rect('#detailTopbar'),name=rect('#detailTopbar .site-name');
          checks.title=name.top>=head.top-1 && name.bottom<=head.bottom+1 && name.right<=rect('#detailTopbar .detail-pager').left;
          document.querySelector('#detailTopbar').classList.add('show-bal');
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          const nav=rect('#detailTopbar .detail-nav-bal');
          checks.balance=nav.bottom<=head.bottom+1 && nav.top>=rect('#detailTopbar .site-name').bottom-1;
          renderAll(null,true);
          return checks;
        },font);
        for(const [k,v] of Object.entries(out))check(v,width+'px '+font+'% '+k);
      }
    }
    const next=await p.evaluate(()=>{
      stations.forEach(s=>s.checkinDisabled=true);
      stationFilter='todo';
      syncOverviewInPlace(true,{force:true});
      const reset=stationFilter==='all';
      const third=document.querySelectorAll('#segWrap .seg-btn')[2];
      third.click();
      return [reset,third.dataset.f,stationFilter];
    });
    check(next[0],'obsolete filter reset');
    check(next[1]==='direct' && next[2]==='direct','third filter action');
    const perf=await p.evaluate(()=>{
      const samples=[];
      for(let round=0;round<9;round++){
        const t=performance.now();
        for(let i=0;i<1000;i++)fmtNum(i/100,2,'$','');
        if(round)samples.push(performance.now()-t);
      }
      return samples.sort((a,b)=>a-b)[4];
    });
    console.log('1000 formats, upper median of 8 runs (ms)',perf.toFixed(2));
    console.log('layout checks',tests,'failed',bad);
    if(bad)process.exitCode=1;
  }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
