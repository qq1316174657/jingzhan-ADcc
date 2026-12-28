const {chromium}=require('playwright'),{pathToFileURL}=require('url'),assert=require('node:assert/strict');
(async()=>{
const b=await chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox']});
try{for(const file of (process.argv[2] ? process.argv.slice(2) : ['design-final.html'])){
 const p=await b.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 await p.route(/^https?:/,r=>r.abort());await p.goto(pathToFileURL(file).href);await p.waitForTimeout(800);
 const result=await p.evaluate(()=>{
   let report={};
   for(const name of ['banned','congested','direct','valid','expired','net']){
    let st={id:'demo'+name,name:'Test',type:'newapi',webLogin:true,siteUrl:'https://site.invalid',apiBase:'https://site.invalid/v1',state:'ok',dataKind:'live',hasCred:true,live:{balance:20,updatedAt:Date.now()}};
    if(name==='banned') st.acctStatus='banned';
    if(!['direct','banned'].includes(name)) st.loginCheck={state:name,at:Date.now()};
    if(name==='expired') st.state='needlogin';
    stations=[st];ensureAccounts(st);
    let cred=['direct','banned'].includes(name)?{apiKey:'test'}:{webHasCookie:true,sessionAt:Date.now()-999,sessionOk:name!=='expired'};
    Store.put(credKeyOf(st),JSON.stringify(cred));
    const html=buildDetailInner(st),doc=document.createElement('div');doc.innerHTML=html;
    report[name]={state:resolveAcctLoginView(st,activeAcctOf(st)).state,detail:[...doc.querySelectorAll('.sess-row')].find(r=>r.textContent.startsWith('登录状态'))?.textContent,labels:[...doc.querySelectorAll('.det-fold-chip')].map(m=>m.textContent.split(' · ')[0]).slice(0,3)};
   }return report
 });
 console.log(file,JSON.stringify(result));
 for(const [n,expected] of Object.entries({banned:'已封禁',congested:'渠道拥堵',valid:'已登录',direct:'密钥直连',expired:'已失效',net:'网络超时'})){
   assert.equal(result[n].state,n);assert.ok(result[n].labels.includes(expected));
 }
 await p.close()
}}finally{await b.close()}})();
