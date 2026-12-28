const {chromium}=require('playwright');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox','--disable-dev-shm-usage']});
  try {
    const scenarios=process.env.BASELINE ? ['batch','normal','denied','shield','slow-parse'] :
      ['batch','normal','denied','shield','partial','cancel','rotate','slow-parse','slow-write','revoked'];
    for(const scenario of scenarios){
      const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
      const errors=[];
      p.on('pageerror',e=>errors.push(e.message));
      await p.route(/^https?:/,r=>r.abort());
      await p.goto(pathToFileURL(process.argv[2]||'design-final.html').href);
      await p.waitForTimeout(500);
      const result=await p.evaluate(async scenario=>{
        setFxMode('jelly');
        kickAutoRelogin=async()=>[];
        dailyCk={day:todayStr(),source:'auto',per:{}};
        const count={},hits={}, wait=ms=>new Promise(r=>setTimeout(r,ms));
        stations=Array.from({length:scenario==='batch'?17:3},(_,i)=>{
          const origin='https://mock'+i+'.invalid';
          const st={id:'mock'+i,name:'测试站点 '+i,type:'sub2',siteUrl:origin,apiBase:origin+'/v1',
            webLogin:true,adapterResolved:'sub2',hasCred:true,state:'ok',dataKind:'live',checkin:'todo',
            live:{balance:20,todayCost:0,updatedAt:Date.now()},models:['known']};
          ensureAccounts(st);
          Store.put(credKeyOf(st),JSON.stringify({keys:scenario==='batch'&&i<7?['test-a']:['test-a','test-b'],webUserId:'42',webUserName:'demo',webUserRaw:'{"id":42,"username":"demo"}',webToken:'mockBearer',webHasCookie:true,sessionOk:true,sessionAt:Date.now()}));
          return st;
        });
        function request(kind,url,method,headers,body,...args){
          const id=args.pop(),path=new URL(url).pathname;
          if(method!=='GET') throw Error('refresh submitted a non-GET request');
          if(scenario==='rotate' && path.endsWith('/usage')) {
            const st=stations.find(s=>s.siteUrl===new URL(url).origin);
            const cred=getCred(st);
            cred.keys=['replacement'];cred.keyMeta=[];
            setCred(st,cred);
          }
          const name=kind+' '+path;
          count[name]=(count[name]||0)+1;
          let status=200, data={code:0,data:{}};
          if(path.endsWith('/auth/me')) data.data={id:42,username:'demo',balance:21};
          else if(path.endsWith('/models')){
            if(!['denied','shield','partial'].includes(scenario)||(scenario==='partial'&&headers.includes('test-a'))) data.data=[{id:'model-'+(headers.includes('test-a')?'a':'b')}];
            else {status=403;data=scenario==='shield'?'<html><title>Just a moment...</title>cf-chl-</html>':{error:'forbidden'};}
          }else if(path.endsWith('/usage')) data.data={isValid:true};
          else if(path.includes('/stats')) data.data={today_input_tokens:1,today_output_tokens:2,today_actual_cost:1};
          else status=404;
          if (scenario==='revoked'&&headers.includes('test-a')&&(/\/(usage|models)$/.test(path))) {
            data={error:'invalid api key'};status=401;
          }
          setTimeout(()=>window.__museHttpResult(id,{status,body:typeof data==='string'?data:JSON.stringify(data)}),9);
        }
        // 人工延迟模拟同步解析/写入，仅验证等待是否阻塞页面，不能当成原生实测。
        function block(ms){const until=performance.now()+ms;while(performance.now()<until){}}
        const db=new Map();
        for(const st of stations)db.set(credKeyOf(st),JSON.stringify(getCred(st)));
        function mark(k){hits[k]=(hits[k]||0)+1;}
        window.MuseBridge={
          storeGet(k){mark('read');return db.get(k)||null;},
          storePut(k,v){if(scenario==='slow-write'&&!hits.write)block(80);mark('write');db.set(k,v);return true;},
          storePutSync(k,v){mark('syncWrite');db.set(k,v);return true;},
          acctLsSave(){mark('lsSave');return true;},
          acctLsGet(){mark('lsGet');return '{}';},
          hasOriginCookies(){mark('cookies');return true;},
          parseRefreshAsync(kind,body,id){
            mark('async-'+kind);
            const json=JSON.parse(body);
            const response=kind==='models'?{hasStruct:true,models:json.data.map(x=>x.id)}:{ok:true,balance:json.data.balance};
            if(scenario==='cancel' && !hits.cancelled){mark('cancelled');stopRefreshAll();}
            setTimeout(()=>window.__museHttpResult(id,response),scenario==='slow-parse'?70:12);
          },
          rustParseModelsCatalog(){mark('catalog');if(scenario==='slow-parse')block(70);return '{}';},
          rustParseStationSnapshot(){mark('snapshot');if(scenario==='slow-parse')block(70);return '{}';},
          httpFetch:request.bind(null,'h'),sessionFetch:request.bind(null,'s'),webFetch:request.bind(null,'w'),
          acctSessionSwitchAsync(origin,ak,id){setTimeout(()=>window.__museHttpResult(id,{ok:true}),3);}
        };
        syncOverviewInPlace(true);
        await wait(200);
        for(const k of ['getCred','setCred','refreshStation','applyKeyChannels','buildClientIdentityHeaders','syncOverviewInPlace','fetchSub2','fetchModels','syncOvRefreshProg','hasSameOriginPeer','saveStations']){
          const orig=window[k];window[k]=function(...args){hits[k]=(hits[k]||0)+1;return orig.apply(this,args);};
        }
        mirrorPerf.toggle();
        await refreshAll(false);
        await wait(400);
        mirrorPerf.stop();
        let report='';
        copyTextWithTip=s=>report=s;
        mirrorPerf.copy();
        if (scenario==='normal' && typeof parseRefreshBody==='function') {
          let replied=false;
          MuseBridge.acctSessionSaveAsync=(origin,key,id)=>setTimeout(()=>{
            replied=true;window.__museHttpResult(id,{ok:false});
          },16);
          if (await switchRefreshSession(stations[0],null,true) || !replied) throw Error('snapshot receipt ignored');
          delete MuseBridge.acctSessionSaveAsync;
          MuseBridge.acctSessionSave=()=>true;
          if (!await switchRefreshSession(stations[0],null,true)) throw Error('legacy snapshot receipt');
        }
        return {count,hits,tab:activeTab,balances:stations.map(s=>s.live.balance),models:stations[0].models,
          validated:stations.map(s=>keyMetaOf(getCred(s)).filter(m=>m&&m.state==='ok').length),
          invalidated:stations.some(s=>keyMetaOf(getCred(s)).some(m=>m&&m.state==='rejected')),
          report};
      },scenario);
      const {report,...stats}=result;
      console.log(scenario,JSON.stringify(stats));
      if(process.env.DETAIL) console.log(report);
      assert.deepEqual(errors,[]);
      assert.equal(stats.tab,'stations');
      assert.doesNotMatch(report,/mockBearer|mock[0-9]|test-a|test-b|https:|\/v1\//);
      if (!process.env.BASELINE) {
        assert.equal(stats.invalidated,scenario==='revoked');
        if(scenario==='slow-write'){
          assert.match(report,/普通写入\s+3 \/ \d+ \/ [0-9.]+ \/ 1/);
          assert.match(report,/重叠至少 40 ms 的长任务\s+[1-9]/);
        }
        assert.equal(stats.hits.catalog,undefined);
        assert.equal(stats.hits.snapshot,undefined);
        if(scenario==='cancel'){
          assert.equal(stats.hits.cancelled,1);
          assert.equal(stats.hits.write,undefined);
          assert.deepEqual(stats.models,['known']);
        }else{
          assert.ok(stats.balances.every(v=>v===21));
          assert.equal(stats.count['h /v1/models'],scenario==='batch'?27:6);
          assert.equal(stats.hits['async-sub2'],scenario==='batch'?17:3);
          assert.equal(stats.hits.syncWrite,undefined);
          if(scenario==='batch'){
            assert.equal(stats.hits.write,17);
            assert.equal(stats.hits['async-models'],27);
            assert.equal(stats.validated.reduce((a,b)=>a+b,0),27);
            assert.match(report,/模型目录\s+27 \/ 0 \/ 0/);
            assert.match(report,/签到相关\s+34/);
          }
          if(scenario==='normal') assert.deepEqual(stats.models,['model-a','model-b']);
          if(scenario==='rotate') assert.deepEqual(stats.validated,[0,0,0]);
          if(scenario==='partial') assert.deepEqual(stats.models,['model-a','known']);
          if(scenario==='shield'||scenario==='denied'){
            assert.deepEqual(stats.models,['known']);
            assert.match(report,/模型目录\s+(6|18) \/ (0|6) \/ (6|18)/);
          }
        }
      }
      await p.close();
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
