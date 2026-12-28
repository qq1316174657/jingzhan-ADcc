// Use BASELINE=1 for comparison with the previous HTML. All network access is disabled.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
(async()=>{
  const b=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox','--disable-dev-shm-usage']});
  try{
    for(const scenario of ['rollover','delayed','combined','changed','denied']){
      const p=await b.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
      const errors=[];
      p.on('pageerror',e=>errors.push(e.message));
      await p.route(/^https?:/,r=>r.abort());
      await p.goto(pathToFileURL(process.argv[2]||'design-final.html').href);
      await p.waitForTimeout(600);
      const stats=await p.evaluate(async scenario=>{
        const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        let saves=0,builds=0,writes=0,legacy=0,batches=0,registryWrites=0;
        const started=Date.now(), day=todayStr();
        const old={bgReasonDay:'2001-01-01',bgReasonCode:'old',pageModePending:true,pageModePendingAt:1,
          checkinConfirmPending:true,checkinConfirmPendingAt:1};
        const binding=scenario!=='rollover';
        const rollover=scenario==='rollover'||scenario==='combined';
        const slow=scenario==='delayed'||scenario==='combined';
        const fixture=spRegistry().installed[0].pack;
        fixture.match.domains=['*.invalid'];
        const packId=fixture.id;
        stations=Array.from({length:17},(_,i)=>{
          const origin='https://test'+i+'.invalid';
          const st={id:'test'+i,name:'fixture'+i,siteUrl:origin,apiBase:origin+'/v1',type:'webview',
            webLogin:true,adapterResolved:'sub2',pluginId:binding?packId:'',checkin:'todo',
            state:'ok',live:{balance:20,updatedAt:started},hasCred:true};
          if(rollover&&i===0)Object.assign(st,old);
          ensureAccounts(st);
          Store.put(credKeyOf(st),JSON.stringify({webToken:'dummy',sessionOk:true,ckSubmittedAt:started-1000,ckSubmittedDay:day}));
          return st;
        });
        if(binding && !rollover){
          const sibling={id:'second',label:'secondary',checkin:'todo',bgReasonCode:'fresh',bgReasonDay:day,
            pageModePending:true,pageModePendingAt:started};
          stations[0].accounts.push(sibling);
          Store.put(credKeyOf(stations[0],sibling),JSON.stringify({webToken:'other',ckSubmittedAt:started-5000,ckSubmittedDay:day}));
        }
        const baseSave=flushSaveStations;
        flushSaveStations=function(...args){saves++;return baseSave(...args);};
        const baseHash=metaPayloadHash;
        metaPayloadHash=function(...args){builds++;return baseHash(...args);};
        const state={id:packId,found:true,downgraded:false,bgAllowed:true,mode:'api'};
        const payloads=[];
        window.MuseBridge={
          syncNativeMeta(){throw Error('expected async write');},
          syncNativeMetaAsync(bg,widget,id){
            writes++;payloads.push(JSON.parse(bg));
            setTimeout(()=>window.__museHttpResult(id,{state:'confirmed',payloadHash:baseHash(bg,widget)}),2);
          },
          spBgStateSync(){
            legacy++;
            if(slow){const until=performance.now()+28;while(performance.now()<until){}}
            return JSON.stringify(state);
          },
          spBgStatesAsync(id){
            batches++;
            const delay=scenario==='changed'&&batches===1?160:28;
            const res=scenario==='denied'?{}:{states:[state]};
            setTimeout(()=>window.__museHttpResult(id,res),delay);
          },
          spSyncPacks(){registryWrites++;return '{"ok":true}';}
        };
        refreshing=true;
        clearTimeout(_metaSyncT);_metaSyncT=null;_metaLastHash='';_metaLastAt=0;
        mirrorPerf.toggle();
        await wait(40);
        const start=performance.now();
        let tick=0;
        setTimeout(()=>tick=Math.round(performance.now()-start),0);
        syncNativeMetaToAndroid(true);
        if(scenario==='changed'){
          stations[0].name='latest';_metaLastAt=0;
          syncNativeMetaToAndroid(true);
        }
        await wait(rollover?4600:700);
        mirrorPerf.stop();
        let report='';copyTextWithTip=s=>report=s;mirrorPerf.copy();
        const s=stations[0], a=s.accounts[0], latest=payloads.at(-1)?.[0];
        const fresh=s.accounts[1];
        if(binding)spNotePackOutcome(s,packId,'ok');
        const clean=x=>!x.bgReasonCode&&!x.bgReasonDay&&!x.pageModePending&&!x.checkinConfirmPending;
        return {saves,builds,writes,legacy,batches,registryWrites,tick,cleared:clean(a)&&clean(s),
          guards:latest?.accounts.map(item=>started-item.ckSubmittedAt),fresh:fresh?.bgReasonCode==='fresh'&&fresh?.pageModePending,
          allowed:latest?.plugin?.bgAllowed,latest:latest?.name==='latest',rescheduled:!!_metaSyncT,
          long:report.match(/主线程长任务　([^\n]+)/)?.[1],leak:/dummy|fixture|test0|https?:|\.invalid/.test(report)};
      },scenario);
      console.log(scenario,JSON.stringify(stats));
      assert.deepEqual(errors,[]);
      assert.equal(stats.leak,false);
      if(!process.env.BASELINE){
        assert.equal(stats.saves,['rollover','combined'].includes(scenario)?1:0);
        assert.equal(stats.writes,1);
        assert.equal(stats.builds,1);
        assert.equal(stats.legacy,0);
        assert.equal(stats.registryWrites,0);
        assert.equal(stats.rescheduled,false);
        assert.equal(stats.cleared,true);
        if(scenario!=='rollover'){
          assert.equal(stats.batches,scenario==='changed'?2:1);
          if(scenario!=='combined'){
            assert.deepEqual(stats.guards,[1000,5000]);
            assert.equal(stats.fresh,true);
          }
          assert.equal(stats.allowed,scenario!=='denied');
        }
        if(scenario==='changed')assert.equal(stats.latest,true);
      }
      await p.close();
    }
  }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
