// 在独立 Chromium 配置中运行实际打包页。只模拟站点回包和设备桥，禁用外网。
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
async function exercise() {
  const results = [];
  const check = (ok, label) => {
    results.push((ok ? 'PASS ' : 'FAIL ') + label);
  };
  try {
    const st = {id:'trial', name:'trial', siteUrl:'https://trial.invalid', webLogin:true,
      type:'newapi', activeAcctId:'default', accounts:[{id:'default'}]};
    stations = [st];
    const cred = {sessionAt:1, sessionOk:true, userId:1, token:'simulated', keys:['simulated']};
    const probe = (path, body) => {
      const c = {};
      applyWebLoginResult(st, c, {ok:true, probe:{hits:[{path,body,status:200}]}}, {deferState:true});
      return !!c.sessionOk;
    };
    check(!probe('/api/status','{"success":true}'), 'public status is not login');
    check(!probe('/api/user/self','{"success":false,"data":{"id":7}}'), 'HTTP 200 with business error');
    check(probe('/api/user/self','{"success":true,"data":{"id":7}}'), 'fresh identity');
    let sent = 0;
    probeHitsByStation.trial = {'/api/user/checkin':'old'};
    sessionFetch = async () => {sent++; return {ok:true,status:200,text:'new'}};
    const fetcher = stationFetcher(st);
    await fetcher(st.siteUrl+'/api/user/checkin',{method:'POST'});
    await fetcher(st.siteUrl+'/api/user/checkin',{noResend:true});
    check(sent===2,'claim requests bypass read cache');
    let switches = 0, writes = 0;
    getCred = getCredFor = () => ({...cred});
    setCred = () => true;
    saveStations = () => true;
    switchNativeAcctSession = () => {switches++;return true};
    hasWebLs = () => true;
    webWriteLsNative = async () => {writes++;return true};
    const samePeer = hasSameOriginPeer;
    hasSameOriginPeer = () => true;
    await prepareAccountWebRequest(st);
    check(switches===1 && writes===1, 'one switch per peer request');
    webWriteLsNative = async () => false;
    check(await prepareAccountWebRequest(st).then(()=>false,()=>true),'failed storage blocks request');
    hasSameOriginPeer = samePeer;
    webWriteLsNative = async () => true;
    setCred = () => false;
    const before = switches;
    check(!await ckRollbackReloginSession(st,cred,{}) && switches===before, 'failed rollback stops before switching');
    setCred = () => true;
    switchNativeAcctSession = () => false;
    check(!await ckRollbackReloginSession(st,cred,{}),'failed switch does not confirm rollback');
    switchNativeAcctSession = () => true;
    let tokenReads=0, keyReads=0;
    fetchNewApi = async () => {tokenReads++;return {balance:2}};
    fetchModels = async () => {keyReads++;return ['test']};
    fetchSessionAuto = async () => {throw Object.assign(new Error('expired'),{needLogin:true})};
    const status = await refreshStation(st,{verifySession:true});
    check(status==='needlogin' && !tokenReads && !keyReads, 'expired web session with working direct credentials');
    prepareCleanWebLogin = async () => {};
    restoreOAuthCookieSnapshot = () => true;
    openWebNative = async () => ({ok:false});
    tipMsg = () => {};
    const lock=withOriginWebLock;
    let acquisitions=0;
    withOriginWebLock = (org,fn) => { acquisitions++;return lock(org,fn,{timeoutMs:15}) };
    const cancel = await doLoginInner(st.id,{clean:true},st);
    check(cancel==='fail' && acquisitions===1,'cancel does not reenter origin lock');
    ensureGwInit();
    let builds=0;
    buildGatewayRoutesPayload = () => { builds++;return [{},{}] };
    hasNativeGateway = () => true;
    gwRuntime.running = true;
    gwRuntime.routeCount = 0;
    for(let i=0;i<100;i++) buildLocalGatewayCard();
    check(!builds && buildLocalGatewayCard().includes('0 通道'),'100 card renders without route builds');
    const calls=[];
    callNativeGatewayAsync = async cmd => {calls.push(cmd);return {ok:true,routeCount:0}};
    syncGwUiAll = () => {};
    await Promise.all([syncGatewayRoutesNow(),syncGatewayRoutesNow()]);
    check(calls.length===1 && gwRuntime.routeCount===0,'coalesced sync and native zero route count');
    calls.length=0;
    await Promise.all([startOrRestartGatewayAsync(true),stopGatewayAsync(true)]);
    check(calls.join(',')==='gateway_start,gateway_stop' && !gwRuntime.running,'fast start then stop');
    gwRuntime.running=true;
    builds=0;
    isAppLockedNow = () => true;
    check((await syncGatewayRoutesNow()).error==='app_locked' && !builds,'locked gateway skips secret payload');
  } catch(e) {results.push('FAIL '+e.stack)}
  document.documentElement.setAttribute('data-test-results',encodeURIComponent(JSON.stringify(results)));
}
const dir = mkdtempSync(join(tmpdir(),'mirror-regression-'));
try {
  const file = join(dir,'trial.html');
  const html = readFileSync(new URL('../design-final.html',import.meta.url),'utf8');
  writeFileSync(file,html.slice(0,html.lastIndexOf('</script>'))+'\n;('+exercise.toString()+')();</script></body></html>');
  const raw=execFileSync(process.env.CHROME || 'chromium',['--headless','--no-sandbox','--disable-gpu','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND','--user-data-dir='+dir,'--virtual-time-budget=300','--dump-dom',pathToFileURL(file).href],{encoding:'utf8',timeout:45000,maxBuffer:24*1024*1024,stdio:['ignore','pipe','pipe']});
  const report=raw.match(/<html[^>]*data-test-results="([^"]+)"/);
  if(!report) throw Error('Page did not complete');
  const lines=JSON.parse(decodeURIComponent(report[1]));
  console.log(lines.join('\n'));
  if(lines.some(x=>x.startsWith('FAIL'))) process.exitCode=1;
} finally {rmSync(dir,{recursive:true,force:true})}
