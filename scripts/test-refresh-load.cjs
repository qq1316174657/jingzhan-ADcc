// SCENARIO=manual|auto|same|switch COOKIE=1 MOTION=on
// NODE_PATH=$(npm root -g) CHROME=$(which chromium) node scripts/test-refresh-load.cjs
const { chromium } = require('playwright');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox','--disable-dev-shm-usage'] });
  try {
    const motion = process.env.MOTION === 'on';
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: motion ? 'no-preference' : 'reduce' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:/, r => r.abort());
    await page.goto(pathToFileURL(process.argv[2] || 'design-final.html').href);
    await page.waitForTimeout(1000);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', {rate: 3});
    const metrics = await page.evaluate(async ({motion, cookie, scenario}) => {
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      setFxMode(motion ? 'jelly' : 'simple');
      kickAutoRelogin = async () => [];
      const n = 48;
      stations = Array.from({length:n}, (_, i) => {
        const origin = 'https://mock' + (scenario==='same' ? i%3 : i) + '.invalid';
        const st = {id:'mock'+i, name:'测试站点 '+i, type:'newapi', siteUrl:origin, apiBase:origin+'/v1',
          webLogin:true, adapterResolved:'newapi', hasCred:true, state:'ok', dataKind:'live', checkin:'todo',
          live:{balance:20,todayCost:0,updatedAt:Date.now()}, models:Array.from({length:60},(_,j)=>'model-'+j)};
        ensureAccounts(st);
        Store.put(credKeyOf(st), JSON.stringify({token:cookie?'':'mock',userId:1,webHasCookie:cookie,sessionAt:Date.now(),sessionOk:true}));
        return st;
      });
      dailyCk = {day:todayStr(),source:'auto',per:{}};
      bridgeFetch = async () => ({ok:true,status:200,text:'{"success":true,"data":{}}'});
      let pending=0, peak=0, calls=0, collision=0;
      const active=new Set();
      fetchNewApi = async st => {
        const key=siteOrigin(st);if(active.has(key))collision++;active.add(key);
        peak = Math.max(peak, ++pending);
        calls++;
        await wait(180 + (Number(st.id.slice(4))%3)*10);
        active.delete(key);pending--;
        return {balance:21,todayCost:1,updatedAt:Date.now()};
      };
      let syncCalls=0, asyncCalls=0;
      if (cookie) {
        // 仅模拟会话桥延迟，未访问 Android 或真实站点。
        window.MuseBridge = {
          acctSessionSwitch() {
            syncCalls++;
            const until=performance.now()+8;
            while(performance.now()<until) {}
            return true;
          },
          acctSessionSwitchAsync(origin, key, id) {
            asyncCalls++;
            setTimeout(()=>window.__museHttpResult(id, {ok:true}), 8);
          }
        };
        fetchSessionAuto = st => fetchNewApi(st);
      }
      syncOverviewInPlace(true);
      await wait(500);
      const stats = {};
      for (const name of ['buildOverview','syncOverviewInPlace','syncOvRefreshProg','flushSaveStations','acctRefreshable','recomputeDailySummary','syncServerTodayCostToSpendLedger','makeAcctRunner']) {
        const original=window[name];
        stats[name]={calls:0,ms:0};
        window[name]=function(...args) {
          const start=performance.now();
          try { return original.apply(this,args); }
          finally { stats[name].calls++; stats[name].ms+=Math.round((performance.now()-start)*10)/10; }
        };
      }
      const row=()=>document.querySelector('.mini[data-stid="mock0"] .m-bal');
      const initial=row().textContent;
      let firstText=0, peakChangedAt=0, firstCount=0, last=0, measuring=true;
      const frames=[];
      function frame() {
        const now=performance.now();
        if(last){
          frames.push(now-last);
          if(row() && row().textContent!==initial && !firstText && row().getBoundingClientRect().height>0){firstText=Math.round(now-start);peakChangedAt=calls}
          if(row()?.dataset.count==='21'&&!firstCount)firstCount=Math.round(now-start);
        }
        last=now;
        if(measuring) requestAnimationFrame(frame);
      }
      frame();
      const start=performance.now();
      const refreshingNow=refreshAll(scenario==="auto");
      if (scenario==='switch') {
        document.querySelector('#navChat').click();
        document.querySelector('#navStations').click();
      }
      await refreshingNow;
      const elapsed=Math.round(performance.now()-start);
      await wait(1050);
      measuring=false;
      const updated=stations.filter(st=>st.live.balance===21 && st.state==='ok').length;
      const ledger=spendLedger.entries.filter(entry=>entry.source==='server').length;
      const savedEntries=JSON.parse(localStorage.getItem(SPEND_LEDGER_LS) || '{}').entries || [];
      const persisted=savedEntries.filter(entry=>entry.source==='server').length;
      const sample = JSON.parse(JSON.stringify(stats));
      const result={firstText,firstCount,peakChangedAt,collision,scenario,final:row()?.textContent,motion,cookie,syncCalls,asyncCalls,n,persisted,updated,ledger,calls,peak,elapsed,frames:frames.length,maxFrame:Math.round(Math.max(...frames)),
        gapsOver50:frames.filter(x=>x>50).length,stats:sample};
      fetchNewApi = async () => { await wait(180); return {balance:555,todayCost:2,updatedAt:Date.now()}; };
      const batch=refreshAll(false);
      setTimeout(stopRefreshAll,90);
      await batch;
      await wait(400);
      result.stopped=!refreshing && !ovRefreshProg.active && stations.every(s=>s.state!=='loading' && s.live.balance===21);
      // Replace an account while its response is pending, without changing its id.
      const first=stations[0];
      const before=activeAcctOf(first);
      const stale=refreshStationAllAccounts(first, null, {batchRefresh:true});
      await wait(45);
      first.accounts[0]={...before};
      result.replaced=(await stale)==='skip' && first.live.balance===21 && first.accounts[0].live.balance===21;
      if(cookie) {
        // 同源站由更底层的会话锁处理。单独模拟唯一来源，才能进入批量 Cookie 切换的取消分支。
        if (scenario==='same') {
          first.siteUrl='https://single.invalid';
          first.apiBase=first.siteUrl+'/v1';
          if(hasSameOriginPeer(first))throw Error('fixture still shared');
        }
        first._lastDroppedCookieProbeAt=0;
        let restorePending=false;
        window.MuseBridge.acctSessionSwitchAsync=(origin, key, id)=>{
          restorePending=true;
          setTimeout(()=>window.__museHttpResult(id,{ok:true}),90);
        };
        let requests=0;
        fetchSessionAuto=async () => { requests++; throw Object.assign(new Error('late'),{needLogin:true}); };
        const ctl=makeBatchAbort();
        const task=refreshStationAllAccounts(first, null, {batchRefresh:true,abortCtl:ctl});
        await wait(10);
        ctl.stop();
        result.cancelDuringSwitch=restorePending && (await task)==='skip' && !requests && getCred(first).sessionOk;
      }
      return result;
    },{motion,scenario:process.env.SCENARIO || "manual",cookie:process.env.COOKIE === '1'});
    console.log(JSON.stringify(metrics,null,2));
    assert.deepEqual(errors,[]);
    for (const k of ['calls','updated','ledger','persisted']) assert.equal(metrics[k],metrics.n,k);
    assert.ok(metrics.stopped && metrics.replaced);
    if(metrics.cookie) {
      assert.ok(metrics.cancelDuringSwitch);
      assert.equal(metrics.syncCalls,0);
      assert.equal(metrics.asyncCalls,metrics.scenario==='same'?0:metrics.n);
    }
    assert.equal(metrics.collision,0);
    const cap=metrics.scenario==='same'?3:(['auto','switch'].includes(metrics.scenario)?5:8);
    assert.equal(metrics.peak,cap);
    assert.ok(metrics.final.includes('21.00'));
    if(metrics.scenario==='manual'&&metrics.motion) assert.ok(metrics.firstText>0 && metrics.firstText<metrics.elapsed && metrics.peakChangedAt<48);
    assert.ok(metrics.stats.buildOverview.calls<=1);
    assert.ok(metrics.stats.recomputeDailySummary.calls<=1);
  } finally { await browser.close(); }
})().catch(err=>{ console.error(err); process.exitCode=1; });
