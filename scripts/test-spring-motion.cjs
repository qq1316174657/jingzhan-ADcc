// CHROME=$(which chromium) NODE_PATH=$(npm root -g) node scripts/test-spring-motion.cjs [unpacked HTML]
const {chromium}=require('playwright');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
(async()=>{
  const b=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox','--disable-dev-shm-usage']});
  try {
    const p=await b.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.route(/^https?:/,r=>r.abort());
    await p.goto(pathToFileURL(process.argv[2]||'design-final.html').href);
    await p.waitForTimeout(1050);
    // Real pointer events. Android can delay :active until the finger has lifted.
    const cdp=await p.context().newCDPSession(p);
    const head=p.locator('.ov-cat-head').first();
    const pre=await head.getAttribute('aria-expanded');
    const rect=await head.boundingBox();
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:rect.x+rect.width-18,y:rect.y+rect.height/2}]});
    await p.waitForFunction(()=>document.querySelector('.ov-cat-head').classList.contains('pressing'),null,{timeout:1000});
    assert.equal(await head.getAttribute('aria-expanded'),pre);
    const down=await head.evaluate(e=>{
      const s=getComputedStyle(e);
      return {scale:Number(s.scale),instant:parseFloat(s.transitionDuration)===0};
    });
    assert.ok(down.scale<1 && down.instant);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await p.waitForTimeout(370);
    assert.notEqual(await head.getAttribute('aria-expanded'),pre);
    assert.equal(await head.evaluate(e=>e.classList.contains('pressing')),false);
    const report=await p.evaluate(async()=>{
      const q=s=>document.querySelector(s);
      const ok=(value,key)=>{if(!value)throw Error(key)};
      const anim=el=>el.getAnimations().find(a=>a.constructor.name==='Animation');
      const turn=el=>el.getAnimations().find(a=>a.transitionProperty==='transform');
      const wait=ms=>new Promise(done=>setTimeout(done,ms));
      const report={};
      setFxMode('jelly');
      const head=q('.ov-cat-head'),arrow=q('.ov-cat-chev svg'),drawer=q('.ov-cat-drawer'),card=q('.ov-cat-card');
      if(card.classList.contains('open'))head.click();
      await wait(355);
      ok(!drawer.offsetHeight,'closed');
      head.click();
      ok(drawer.offsetHeight>0 && head.ariaExpanded==='true','immediate open');
      const enter=anim(drawer),spin=turn(arrow);
      ok(enter && spin,'drawer and arrow animation');
      report.open=enter.effect.getTiming().duration;
      report.arrow=spin.effect.getTiming().duration;
      ok(report.open===300 && report.arrow===300,'half duration');
      const k=enter.effect.getKeyframes();
       ok(k.length===4 && k[1].transform.includes('1.021') && k.every(f=>!('height' in f)),'transform spring');
      spin.pause(); spin.currentTime=62;
      const angle=()=>Math.atan2(new DOMMatrix(getComputedStyle(arrow).transform).b,new DOMMatrix(getComputedStyle(arrow).transform).a);
      const at=angle();
      ok(at>0 && at<Math.PI/2,'part way through turn');
      head.click();
      ok(drawer.offsetHeight===0 && head.ariaExpanded==='false','immediate close');
      ok(enter.playState==='idle' && anim(card),'cancel entrance + close spring');
      report.close=anim(card).effect.getTiming().duration;
      ok(Math.abs(at-angle())<.05 && turn(arrow)!==spin,'reverse without jumping');
      head.click();
      ok(!anim(card) && anim(drawer),'reopen cancels exit');
      for(let i=0;i<20;i++){
        head.click();
        ok(!!drawer.offsetHeight===!!(i%2),'rapid toggle '+i);
      }
      await wait(380);
      ok(drawer.offsetHeight>0 && !anim(drawer) && !anim(card) && !turn(arrow),'no late writes');
      q('#navTools').click();
      ok(anim(q('#toolsView')) && turn(q('.tab-liquid-pill')),'page and nav');
      if(!q('#toolsLookFoldBtn')) await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
      const look=q('#toolsLookFoldBtn');
      if(look.ariaExpanded==='true')look.click();
      look.click();
      ok(anim(q('#toolsLookBody')),'tools');
      setFxMode('simple');
      ok(!anim(q('#toolsLookBody')),'disable mid-flight');
      setFxMode('jelly');
      communityLoad=async()=>{};
      q('#navCommunity').click();
      for(const [tab,entry,id] of [['stations','.cm-share-entry:not(.cm-cus-entry)','#cmShareDrawer'],
        ['stations','.cm-cus-entry','#cmCustomStDrawer'],['activities','.cm-act-entry','#cmActDrawer']]){
        communitySetTab(tab);
        for(let i=0;i<4;i++){
          q('#communityHost '+entry).click();
          if(i%2)ok(!q(id),'close '+id);
          else ok(q(id)?.offsetHeight && anim(q(id)),'open '+id);
        }
      }
      q('#navStations').click();
      goPage(1);
      ok(anim(q('#detailHost')),'detail page');
      const more=q('#detailUsageCard .detail-more-head');
      if(more.ariaExpanded==='true')more.click();
      more.click();
      ok(anim(q('#detailUsageCard .msf-drawer')),'detail drawer');
      openSheet2('menu');
      ok(q('#menuSheet').getAnimations().some(a=>a.animationName==='mirrorPop'),'sheet');
      closeSheet2('menu');
      goHome();
      setFxMode('soft');
      const h=q('.ov-cat-head');
      h.click();
      const soft=anim(q('.ov-cat-card'))||anim(q('.ov-cat-drawer'));
      ok(soft.effect.getKeyframes().length===2 && soft.effect.getTiming().duration===140,'soft');
      setFxMode('simple');
      window.assertStill=()=>{
        const hd=q('.ov-cat-head'),arr=q('.ov-cat-chev svg');
        const was=hd.ariaExpanded;
        hd.click();
        ok(was!==hd.ariaExpanded,'still switches');
        ok(!turn(arr)&&!anim(q('.ov-cat-card'))&&!anim(q('.ov-cat-drawer')),'motion disabled');
      };
      assertStill();
      setFxMode('jelly');
      return report;
    });
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.evaluate(()=>assertStill());
    assert.deepEqual(errors,[]);
    console.log('PASS spring, reverse, rapid taps, tools, community, detail, sheet, soft, off, reduced',report);
  }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
