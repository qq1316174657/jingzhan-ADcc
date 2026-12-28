const {chromium}=require('playwright'),{pathToFileURL}=require('url'),assert=require('node:assert/strict');
(async()=>{
const b=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox']});
try {
 const p=await b.newPage({viewport:{width:320,height:712},isMobile:true,hasTouch:true});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.route(/^https?:/,r=>r.abort());await p.goto(pathToFileURL(process.argv[2]||'design-final.html').href);await p.waitForTimeout(1400);
 await p.addStyleTag({content:'.mirror-panel, .mirror-panel .btn, .mirror-panel input,.mirror-panel summary { font-size:20px !important; }'});
 await p.evaluate(()=>switchTab('tools'));await p.waitForTimeout(250);
 const checks=await p.evaluate(async()=>{
   const q=s=>document.querySelector(s), wait=n=>new Promise(r=>setTimeout(r,n));
   let boxes={};
   async function inspect(id) {
    const box=q(id);box.open=true;
    await wait(300);
    box.scrollIntoView({block:'center'});await wait(160);
    const buttons=[...box.querySelectorAll('button')].filter(el=>el.offsetWidth>0);
    const r=box.getBoundingClientRect();
    boxes[id]={left:r.left,right:r.right,width:box.clientWidth,content:box.scrollWidth,buttons:buttons.length,
      clip:buttons.filter(b=>b.scrollWidth>b.clientWidth+1||b.scrollHeight>b.clientHeight+1).length};
   }
   openPrefSheet();q('#perfPanel').open=true;mirrorPerf.toggle();await wait(200);mirrorPerf.stop();
   await inspect('#perfPanel');closePrefSheet();openDataAdvSheet();q('#accountDesk').open=true;await wait(240);mirrorDesk.scope();
   await inspect('#accountDesk');closeDataAdvSheet();openGatewaySheet();
   await inspect('#routeDesk');closeGatewaySheet();return boxes;
 });
 console.log(JSON.stringify(checks));
 for(const v of Object.values(checks))assert.ok(v.width>0&&v.content<=v.width+1&&v.buttons>0&&v.clip===0&&v.left>=0&&v.right<=321);
 assert.deepEqual(errors,[]);
} finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
