// CHROME=$(which chromium) NODE_PATH=$(npm root -g) node scripts/test-instant-controls.cjs
const { chromium } = require('playwright');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox','--disable-dev-shm-usage']});
  try{
    const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.route(/^https?:/,r=>r.abort());
    await p.goto(pathToFileURL('design-final.html').href);
    await p.waitForTimeout(1000);
    const metrics=await p.evaluate(async()=>{
      const failures=[], slow=new Set();
      const check=(val,key)=>{if(!val) failures.push(key)};
      const q=sel=>document.querySelector(sel);
      const visible=el=>el && el.getClientRects().length>0 && getComputedStyle(el).visibility==='visible' && +getComputedStyle(el).opacity>0;
      let count=0;
      function audit(){
        for(const el of document.querySelectorAll('button,[role="button"],[role="switch"],[role="tab"],summary,.sheet2,.backdrop2,.pop-root,.pop-card,.tab-liquid-pill,.seg-thumb,#detailHost,#tabTrack,#communityHost,.jz-chev,.ov-cat-chev svg,.ar-sw input')){
          count++;
          const s=getComputedStyle(el);
          const props=s.transitionProperty.split(',').map(x=>x.trim());
          const ms=x=>parseFloat(x)*(x.endsWith('ms')?1:1000);
          const durations=s.transitionDuration.split(',').map(ms);
          const delayed=s.transitionDelay.split(',').some(x=>ms(x)!==0);
          const blocked=props.some((prop,i)=>{
            const d=durations[i%durations.length];
            if(prop==='none'||d===0)return false;
            return fxMode==='simple'||d>340||!['transform','opacity','scale'].includes(prop);
          });
          if(delayed||blocked)slow.add([fxMode,el.id||el.className.baseVal||el.className||el.tagName,s.transition].join(' '));
        }
      }
      communityLoad=async()=>{};
      for(const mode of ['jelly','soft','simple']){
        setFxMode(mode);
        audit();
        q('#navTools').click();
        check(activeTab==='tools' && Math.abs(q('#toolsView').getBoundingClientRect().left)<1,'tools');
        if(!q('#toolsLookFoldBtn')) await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
        const btn=q('#toolsLookFoldBtn'), body=q('#toolsLookBody');
        const was=visible(body);
        btn.click();
        check(visible(body)!==was && btn.getAttribute('aria-expanded')===String(!was),'tools fold');
        btn.click();
        check(visible(body)===was,'tools reopen');
        audit();
        q('#navCommunity').click();
        check(visible(q('#communityHost')) && q('#communityHost').classList.contains('open'),'community');
        q('#navChat').click();
        check(activeTab==='chat' && Math.abs(q('#chatView').getBoundingClientRect().left)<1 && !visible(q('#communityHost')),'chat');
        q('#navStations').click();
        check(activeTab==='stations' && Math.abs(q('#pagesRoot').getBoundingClientRect().left)<1,'home');
        goPage(1);
        check(visible(q('#detailHost')) && q('#detailHost').classList.contains('active'),'detail');
        const fold=q('#detailUsageCard .detail-more-head');
        const panel=q('#detailUsageCard .msf-drawer');
        const before=visible(panel);
        fold.click();
        check(visible(panel)!==before,'detail fold');
        fold.click();
        check(visible(panel)===before,'detail reopen');
        openSheet2('menu');
        check(visible(q('#menuSheet')),'sheet open');
        audit();
        closeSheet2('menu');
        check(!visible(q('#menuSheet')),'sheet close');
        goHome();
        check(!visible(q('#detailHost')),'detail close');
        const d=q('details');
        const sum=d.querySelector('summary');
        const orig=d.open;
        sum.click();
        check(d.open!==orig && d.dataset.userToggle==='1','summary');
        sum.click();
        check(d.open===orig,'summary close');
      }
      return {count,slow:[...slow].slice(0,25),failures};
    });
    console.log(JSON.stringify(metrics));
    assert.deepEqual(metrics.failures,[]);
    assert.deepEqual(metrics.slow,[]);
    await p.waitForTimeout(250);
    await p.evaluate(()=>{
      setFxMode('jelly');
      window.testTaps=0;
      document.querySelector('.ov-cat-head').addEventListener('click',()=>testTaps++);
    });
    const pos=await p.locator('.ov-cat-head').first().boundingBox();
    const x=pos.x+pos.width-15, y=pos.y+pos.height/2;
    const cdp=await p.context().newCDPSession(p);
    const touch=(type,dy)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:dy==null?[]:[{x,y:y+dy}]});
    await touch('touchStart',0);
    await touch('touchMove',-42);
    await touch('touchEnd');
    await p.waitForTimeout(200);
    assert.equal(await p.evaluate(()=>testTaps),0);
    await p.evaluate(()=>{suppressClick=true});
    await p.locator('.ov-cat-head').first().tap();
    assert.equal(await p.evaluate(()=>testTaps),1);
    assert.deepEqual(errors,[]);
    console.log('PASS swipe + next tap');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
