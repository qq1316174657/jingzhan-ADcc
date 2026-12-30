// Q1 regression: real bundled page, isolated profile, synthetic stations, no network.
// CHROME=/path/to/chromium NODE_PATH=$(npm root -g) node scripts/test-jelly-q1.cjs
const {chromium}=require('playwright');
const {pathToFileURL}=require('node:url');
const {resolve}=require('node:path');
const assert=require('node:assert/strict');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox','--disable-dev-shm-usage']});
  const report={};
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route(/^https?:/,r=>r.abort());
    await page.goto(pathToFileURL(resolve(process.argv[2]||'design-final.html')).href);
    await page.evaluate(()=>{
      communityLoad=async()=>{};
      hapticEnabled=false;
      stations=Array.from({length:12},(_,i)=>{
        const st={id:'q1_'+i,name:'Q1 测试 '+i,customGroup:i<8?'长列表':'短列表',siteUrl:'https://q1-'+i+'.invalid',
          addedAt:1700000000000+i,type:'newapi',adapterResolved:'newapi',webLogin:true,
          hasCred:true,state:'ok',dataKind:'live',checkin:'todo',live:{balance:20,updatedAt:Date.now(),todayCost:0}};
        ensureAccounts(st);return st;
      });
      stationFilter='all';ovViewMode='group';ovUseCustomGroup=true;ovGrpCollapsedMap={};
      renderAll(null,true);setFxMode('jelly');
      const b=document.createElement('button');b.id='q1Button';b.className='btn';b.textContent='测试回弹';
      b.style.cssText='position:fixed;top:5px;left:5px;width:100px;height:44px;z-index:100001';
      window.q1Clicks=0;b.onclick=()=>q1Clicks++;document.body.appendChild(b);
      window.q1Anim=el=>el&&el.getAnimations().find(a=>a.constructor.name==='Animation'&&a.playState!=='finished'&&a.playState!=='idle');
      window.q1Pointer=(el,type,x,y)=>el.dispatchEvent(new PointerEvent(type,{pointerId:27,isPrimary:true,button:0,buttons:type==='pointerup'?0:1,pointerType:'touch',bubbles:true,clientX:x,clientY:y}));
    });
    await page.waitForFunction(()=>document.querySelectorAll('#stationListBox .ov-cat-card').length===2);
    report.folds=await page.evaluate(async()=>{
      const wait=ms=>new Promise(r=>setTimeout(r,ms));
      const cards=[...document.querySelectorAll('.ov-cat-card')];
      const short=cards.find(c=>c.querySelectorAll('.mini').length===4),long=cards.find(c=>c.querySelectorAll('.mini').length===8);
      const play=c=>{if(c.classList.contains('open'))c.querySelector('.ov-cat-head').click();c.querySelector('.ov-cat-head').click();return q1Anim(c.querySelector('.ov-cat-drawer'))};
      const a=play(short),s=a.effect.getKeyframes();
      const b=play(long),l=b.effect.getKeyframes();
      const data={shortFrames:s.length,peak:s[1].transform,longFrames:l.length,longScales:l.some(f=>f.transform.includes('scale')),mask:document.body.classList.contains('msf-folding')};
      for(let i=0;i<20;i++)short.querySelector('.ov-cat-head').click();
      await wait(420);
      data.clean=!document.body.classList.contains('msf-folding')&&!q1Anim(short)&&!q1Anim(short.querySelector('.ov-cat-drawer'));
      return data;
    });
    assert.equal(report.folds.shortFrames,4);assert.ok(report.folds.peak.includes('1.021'));
    assert.equal(report.folds.longScales,false);assert.ok(report.folds.mask&&report.folds.clean);
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:40,y:25}]});
    assert.equal(await page.locator('#q1Button').getAttribute('class'),'btn pressing');
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    report.button=await page.evaluate(()=>({clicks:q1Clicks,frames:q1Anim(document.getElementById('q1Button'))?.effect.getKeyframes().length,
      marked:document.getElementById('q1Button').classList.contains('jz-q-settle')}));
    assert.equal(report.button.clicks,1);assert.equal(report.button.frames,4);assert.ok(report.button.marked);
    report.cancel=await page.evaluate(()=>{
      const b=document.getElementById('q1Button');q1Pointer(b,'pointerdown',40,25);q1Pointer(b,'pointercancel',40,25);
      return {animation:!!q1Anim(b),pressed:b.classList.contains('pressing'),marked:b.classList.contains('jz-q-settle')};
    });
    assert.deepEqual(report.cancel,{animation:false,pressed:false,marked:false});
    report.dock=await page.evaluate(()=>{
      switchTab('stations');const bar=document.getElementById('liquidTabbar'),pill=bar.querySelector('.tab-liquid-pill'),r=bar.getBoundingClientRect();
      const x=i=>r.left+5+(r.width-10)*(i+.5)/4,y=r.top+r.height/2;
      q1Pointer(bar,'pointerdown',x(0),y);q1Pointer(bar,'pointermove',x(1),y);q1Pointer(bar,'pointerup',x(3),y);
      const result={tab:activeTab,end:q1Anim(pill)?.effect.getKeyframes().at(-1).transform,marked:pill.classList.contains('jz-q-settle')};
      q1Pointer(bar,'pointerdown',x(3),y);q1Pointer(bar,'pointermove',x(0),y);q1Pointer(bar,'pointercancel',x(0),y);
      result.afterCancel=activeTab;result.cancelled=!q1Anim(pill);return result;
    });
    assert.equal(report.dock.tab,'tools');assert.equal(report.dock.afterCancel,'tools');assert.ok(report.dock.end.includes('300%'));
    assert.ok(report.dock.marked&&report.dock.cancelled);
    for(const mode of ['soft','simple']){
      report[mode]=await page.evaluate(mode=>{
        setFxMode(mode);const b=document.getElementById('q1Button');MirrorJelly.button(b);
        return {extra:!!q1Anim(b),residue:b.classList.contains('jz-q-settle')};
      },mode);
      assert.deepEqual(report[mode],{extra:false,residue:false});
    }
    await page.evaluate(()=>setFxMode('jelly'));
    await page.emulateMedia({reducedMotion:'reduce'});
    report.reduced=await page.evaluate(()=>{
      const b=document.getElementById('q1Button');MirrorJelly.button(b);
      const c=document.querySelector('.ov-cat-card');c.querySelector('.ov-cat-head').click();
      return {extra:!!q1Anim(b),fold:!!q1Anim(c)||!!q1Anim(c.querySelector('.ov-cat-drawer')),mask:document.body.classList.contains('msf-folding')};
    });
    assert.deepEqual(report.reduced,{extra:false,fold:false,mask:false});
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.evaluate(()=>{
      document.getElementById('q1Button').remove();switchTab('stations');setFxMode('jelly');
      window.q1SaveN=0;saveStations=()=>{q1SaveN++;return true};if(!manageMode)toggleManage();
    });
    await page.waitForFunction(()=>document.querySelectorAll('#stationListBox .mg-row-wrap').length===12);
    await page.locator('#stationListBox .drag-handle').first().scrollIntoViewIfNeeded();
    await page.waitForFunction(()=>!document.body.classList.contains('scrolling'));
    // Native touchcancel must restore both DOM order and model without saving.
    const first=await page.locator('#stationListBox .drag-handle').first().boundingBox();
    const x=first.x+first.width/2,y=first.y+first.height/2;
    const before=await page.evaluate(()=>stations.map(s=>s.id));
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    assert.ok(await page.evaluate(()=>dragSortActive),'touch inside visible drag handle starts sorting');
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+95}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
    report.sortCancel=await page.evaluate(()=>({ids:stations.map(s=>s.id),dom:[...document.querySelectorAll('#stationListBox .mg-row-wrap')].map(e=>e.dataset.stid),saves:q1SaveN,active:dragSortActive}));
    assert.deepEqual(report.sortCancel.ids,before);assert.deepEqual(report.sortCancel.dom,before);assert.equal(report.sortCancel.saves,0);assert.equal(report.sortCancel.active,false);
    // The initiating finger commits once; another finger may not end the drag.
    const grip=await page.locator('#stationListBox .drag-handle').first().boundingBox();
    const point={x:grip.x+grip.width/2,y:grip.y+grip.height/2,id:0};
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
    const secondary=await page.evaluate(()=>{
      document.dispatchEvent(new TouchEvent('touchend',{bubbles:true,changedTouches:[new Touch({identifier:57,target:document.body,clientY:400})]}));
      return {active:dragSortActive,saves:q1SaveN};
    });
    assert.deepEqual(secondary,{active:true,saves:0});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{...point,y:point.y+90}]});
    const moved=await page.evaluate(()=>[...document.querySelectorAll('#stationListBox .mg-row-wrap')].map(e=>e.dataset.stid));
    assert.notDeepEqual(moved,before,'sort moved before release');
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    report.sort=await page.evaluate(()=>({ids:stations.map(s=>s.id),dom:[...document.querySelectorAll('#stationListBox .mg-row-wrap')].map(e=>e.dataset.stid),saves:q1SaveN,active:dragSortActive,
      drop:[...document.querySelectorAll('.mg-row-wrap')].flatMap(e=>e.getAnimations()).filter(a=>a.constructor.name==='Animation').map(a=>a.effect.getKeyframes().length)}));
    assert.equal(report.sort.saves,1);assert.deepEqual(report.sort.ids,moved);assert.deepEqual(report.sort.ids,report.sort.dom);assert.ok(report.sort.drop.includes(4));assert.equal(report.sort.active,false);
    await page.waitForFunction(()=>![...document.querySelectorAll('.mg-row-wrap')].some(e=>e.getAnimations().some(a=>a.constructor.name==='Animation')));
    await page.waitForFunction(()=>document.querySelectorAll('.jz-q-settle,.pressing,.dragging-row').length===0);
    assert.deepEqual(errors,[]);
    console.log('PASS Q1 folds, long-list guard, real touch, cancel, dock final frame, fallback, sorting, cleanup');
    console.log(JSON.stringify(report,null,2));
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
