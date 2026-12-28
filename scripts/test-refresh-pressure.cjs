// Exercise extra refresh workers with deterministic slow and normal frame timestamps.
const {chromium}=require('playwright'),{pathToFileURL}=require('node:url'),assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox']});
 try {
  const p=await b.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await p.route(/^https?:/,r=>r.abort());
  await p.goto(pathToFileURL(process.argv[2]||'design-final.html').href);await p.waitForTimeout(1000);
  const result=await p.evaluate(async()=>{
    const orig=window.requestAnimationFrame, report=[];
    const tasks=Array.from({length:24},(_,i)=>({id:'d'+i,siteUrl:'https://demo'+i+'.invalid'}));
    for(const step of [16,52]){
      let frame=10, active=0, peak=0, total=0;
      window.requestAnimationFrame=function(fn){
        if(fn.name==='sample')return setTimeout(()=>fn(frame+=step),3);
        return orig(fn);
      };
      refreshStationAllAccounts=async st=>{
        peak=Math.max(peak,++active);await new Promise(r=>setTimeout(r,175));active--;total++;return 'ok';
      };
      const results=await refreshPool(tasks,8,null,{taskCounts:tasks.map(()=>1)});
      report.push({step,total,peak,ok:results.filter(r=>r==='ok').length});
    }
    window.requestAnimationFrame=orig;return report;
  });
  console.log(result);assert.ok(result.every(r=>r.total===24&&r.ok===24));assert.equal(result[0].peak,8);assert.ok(result[1].peak>=5 && result[1].peak<8);
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
