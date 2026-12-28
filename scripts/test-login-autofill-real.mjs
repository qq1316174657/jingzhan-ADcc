// 真形状实测：抽原生 LOGIN_PW_JS 原文，在真 Chrome 里跑真实登录表单形状，
// 验证自动填入账号密码并提交成功。后续改填表逻辑必须跑此脚本（需 Chrome）。
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const src = fs.readFileSync(new URL('../native-patch/src/com/adcc/relaypreview/MainActivity.java', import.meta.url), 'utf8');
function extract(begin, end) {
  const seg = src.slice(src.indexOf(begin), src.indexOf(end));
  const lits = seg.match(/"(?:\\.|[^"\\])*"/g) || [];
  return lits.map(l => JSON.parse(l)).join('');
}
const PW_JS = extract('==LOGIN-PW-JS-BEGIN==', '==LOGIN-PW-JS-END==');
const CHROME = process.env.CHROME || (fs.existsSync(process.env.HOME + '/sdk/pw-browser/chrome/chrome-headless-shell-linux64/chrome-headless-shell') ? process.env.HOME + '/sdk/pw-browser/chrome/chrome-headless-shell-linux64/chrome-headless-shell' : '/opt/meta-chromium/chrome');
const USER = 'tester@example.com', PASS = 'Test-Pass-123!';

function page(body, extra = '') {
  return `<!doctype html><html><head><meta charset=utf-8></head><body>${body}
<script>
window.__report=null;window.__submitted=null;
window.MuseWebLoginSink={report:function(n,cb,json){var r=JSON.parse(json);window.__report=r;document.body.setAttribute('data-report',json);if(r.stage==='acted'||r.stage==='wait'||r.stage==='challenge'){setTimeout(function(){window.__pwRun();},300);}}};
var _fetch=window.fetch;
window.fetch=function(u,o){var us=String(u);
  if(us.indexOf('/api/user/self')>=0||us.indexOf('/api/user/auth/refresh')>=0){
    if(window.__submitted) return Promise.resolve(new Response(JSON.stringify({success:true,data:{id:7,username:'tester',email:'${USER}',quota:1000}}),{status:200,headers:{'Content-Type':'application/json'}}));
    return Promise.resolve(new Response(JSON.stringify({success:false}),{status:401}));
  }
  if(us.indexOf('/api/status')>=0) return Promise.resolve(new Response(JSON.stringify({success:true,data:{system_name:'Test'}}),{status:200}));
  return Promise.resolve(new Response('{}',{status:200}));
};
function onLogin(ev){if(ev)ev.preventDefault();
  var u=document.querySelector('#u,#username,input[name=username],input[type=email],input[type=text]');
  var p=document.querySelector('input[type=password]');
  window.__submitted={u:u?u.value:'',p:p?p.value:''};
  localStorage.setItem('auth_user',JSON.stringify({id:7,username:'tester',email:window.__submitted.u}));
  localStorage.setItem('auth_token','test-token-1234567890');
  history.pushState({},'','/');document.body.innerHTML='<div>欢迎 tester 余额 $10</div>';
}
${extra}
</script>
<script>window.__pwFn=eval(${JSON.stringify(PW_JS)});window.__pwRun=function(){window.__pwFn('nonce1','cb1','127.0.0.1','${USER}','${PASS}');};window.__pwRun();</script>
</body></html>`;
}
const cases = [
  ['plain-email', page(`<form onsubmit="onLogin(event)"><input id=u type=email placeholder="邮箱"><input type=password placeholder="密码"><button type=submit>登录</button></form>`)],
  ['chinese-username', page(`<form onsubmit="onLogin(event)"><label>账号<input name=username type=text placeholder="请输入账号"></label><label>密码<input type=password placeholder="请输入密码"></label><label><input type=checkbox>同意用户协议</label><button type=submit>立即登录</button></form>`)],
  ['delayed-render', page(`<div id=app>加载中</div>`, `setTimeout(function(){document.getElementById('app').innerHTML='<form onsubmit="onLogin(event)"><input type=text name=account placeholder="账号"><input type=password><button>Sign in</button></form>';},900);`)],
  ['react-controlled', page(`<form onsubmit="onLogin(event)"><input id=u type=text placeholder="Email"><input id=p type=password placeholder="Password"><button type=submit>Login</button></form>`,
    // React value-tracker shape: own value descriptor + input listener syncing state
    `['u','p'].forEach(function(id){var el=document.getElementById(id);var proto=Object.getPrototypeOf(el);var d=Object.getOwnPropertyDescriptor(proto,'value');var cur='';Object.defineProperty(el,'value',{get:function(){return cur;},set:function(v){cur=v;}});el.addEventListener('input',function(){cur=d.get.call(el);window.__state=window.__state||{};window.__state[id]=cur;});});`)],
  ['prefilled-overwrite', page(`<form onsubmit="onLogin(event)"><input id=u type=email value="old@example.com"><input type=password value="oldpass"><button type=submit>登录</button></form>`)],
  ['turnstile-fill-no-submit', page(`<form onsubmit="onLogin(event)"><input id=u type=email><input type=password><div class="cf-turnstile" data-sitekey="x"></div><iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x" style="width:300px;height:65px"></iframe><button type=submit>登录</button></form>`), 'challenge'],
  // 贾维斯形状：勾选同意（按钮下方）+ Turnstile 双门控，未满足前输入框/按钮 disabled，
  // token 1.5s 后进 hidden input；提交时校验勾选+token，缺一不算登录成功。
  ['jarvis-agree-turnstile-gated', page(`<form onsubmit="onLogin(event)"><label>邮箱<input id=u type=email placeholder="请输入邮箱" disabled></label><label>密码<input type=password placeholder="请输入密码" disabled></label><div class="cf-turnstile" data-sitekey="x"><iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x" style="width:300px;height:65px"></iframe><input type=hidden name="cf-turnstile-response" value=""></div><button id=lb type=submit disabled>登录</button><label><input id=agree type=checkbox> 我已阅读并同意<a href="/terms">服务协议</a>、<a href="/rules">用户守则</a></label></form>`,
    `var _orig=window.onLogin;window.onLogin=function(ev){var ag=document.getElementById('agree');var tk=document.querySelector('input[name="cf-turnstile-response"]');if(!ag.checked||!tk.value){if(ev)ev.preventDefault();window.__blocked=true;return;}_orig(ev);};
     function gate(){var ok=document.getElementById('agree').checked&&document.querySelector('input[name="cf-turnstile-response"]').value;document.querySelectorAll('#u,input[type=password],#lb').forEach(function(e){e.disabled=!ok;});}
     document.getElementById('agree').addEventListener('change',gate);
     setTimeout(function(){document.querySelector('input[name="cf-turnstile-response"]').value='tok-1234567890abcdef';gate();},1500);`)],
  // 勾选框被 span 包裹、同意文字在兄弟节点（父元素无文字）
  ['jarvis-agree-sibling-text', page(`<form onsubmit="onLogin(event)"><input id=u type=email placeholder="请输入邮箱" disabled><input type=password placeholder="请输入密码" disabled><div class="cf-turnstile" data-sitekey="x"><iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x" style="width:300px;height:65px"></iframe><input type=hidden name="cf-turnstile-response" value=""></div><button id=lb type=submit disabled>登录</button><div class="agree-row"><span class="cb-wrap"><input id=agree type=checkbox></span><span>我已阅读并同意服务协议、用户守则</span></div></form>`,
    `var _orig=window.onLogin;window.onLogin=function(ev){var ag=document.getElementById('agree');var tk=document.querySelector('input[name="cf-turnstile-response"]');if(!ag.checked||!tk.value){if(ev)ev.preventDefault();window.__blocked=true;return;}_orig(ev);};
     function gate(){var ok=document.getElementById('agree').checked&&document.querySelector('input[name="cf-turnstile-response"]').value;document.querySelectorAll('#u,input[type=password],#lb').forEach(function(e){e.disabled=!ok;});}
     document.getElementById('agree').addEventListener('change',gate);
     setTimeout(function(){document.querySelector('input[name="cf-turnstile-response"]').value='tok-1234567890abcdef';gate();},1500);`)],
  // 自定义勾选框：div role=checkbox，无原生 input
  ['jarvis-agree-custom-checkbox', page(`<form onsubmit="onLogin(event)"><input id=u type=email placeholder="请输入邮箱" disabled><input type=password placeholder="请输入密码" disabled><div class="cf-turnstile" data-sitekey="x"><iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x" style="width:300px;height:65px"></iframe><input type=hidden name="cf-turnstile-response" value=""></div><button id=lb type=submit disabled>登录</button><div class="agree-row"><div id=agree role="checkbox" aria-checked="false" tabindex="0" style="width:18px;height:18px;border:1px solid #888;display:inline-block"></div><span>我已阅读并同意服务协议、用户守则</span></div></form>`,
    `window.__agree=false;var _orig=window.onLogin;window.onLogin=function(ev){var tk=document.querySelector('input[name="cf-turnstile-response"]');if(!window.__agree||!tk.value){if(ev)ev.preventDefault();window.__blocked=true;return;}_orig(ev);};
     function gate(){var ok=window.__agree&&document.querySelector('input[name="cf-turnstile-response"]').value;document.querySelectorAll('#u,input[type=password],#lb').forEach(function(e){e.disabled=!ok;});}
     document.getElementById('agree').addEventListener('click',function(){window.__agree=!window.__agree;this.setAttribute('aria-checked',String(window.__agree));gate();});
     setTimeout(function(){document.querySelector('input[name="cf-turnstile-response"]').value='tok-1234567890abcdef';gate();},1500);`)],
  // token 只进 JS 状态、无 hidden input；勾选+验证通过后表单才启用
  ['jarvis-token-state-only', page(`<form onsubmit="onLogin(event)"><input id=u type=email placeholder="请输入邮箱" disabled><input type=password placeholder="请输入密码" disabled><div class="cf-turnstile" data-sitekey="x"><iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x" style="width:300px;height:65px"></iframe></div><button id=lb type=submit disabled>登录</button><label><input id=agree type=checkbox> 我已阅读并同意服务协议、用户守则</label></form>`,
    `window.__tok='';var _orig=window.onLogin;window.onLogin=function(ev){if(!document.getElementById('agree').checked||!window.__tok){if(ev)ev.preventDefault();window.__blocked=true;return;}_orig(ev);};
     function gate(){var ok=document.getElementById('agree').checked&&window.__tok;document.querySelectorAll('#u,input[type=password],#lb').forEach(function(e){e.disabled=!ok;});}
     document.getElementById('agree').addEventListener('change',gate);
     setTimeout(function(){window.__tok='tok-1234567890abcdef';gate();},1500);`)],
];
import http from 'node:http';
let currentHtml = '';
const server = http.createServer((req, res) => { res.writeHead(200, {'Content-Type':'text/html'}); res.end(currentHtml); });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
let fail = 0;
for (const [name, html, expect] of cases) {
  currentHtml = html;
  const dom = await new Promise(resolve => {
    execFile(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--virtual-time-budget=12000', '--timeout=15000', '--dump-dom', `http://127.0.0.1:${port}/login`], { encoding: 'utf8', timeout: 60000 }, (e, stdout) => resolve(String(stdout || '')));
  });
  const m = dom.match(/data-report="([^"]*)"/);
  let rep = null;
  try { rep = m ? JSON.parse(m[1].replace(/&quot;/g, '"')) : null; } catch {}
  const ok = expect === 'challenge' ? !!(rep && rep.stage === 'challenge') : !!(rep && (rep.stage === 'done' || rep.ok || rep.userId || rep.bearer || rep.token));
  console.log((ok ? 'PASS' : 'FAIL'), name, rep ? JSON.stringify(rep).slice(0, 220) : 'no-report');
  if (!ok) { fail++; console.log('DOM:', dom.slice(0,400)); }
}
server.close();
console.log(`login-autofill-real ${cases.length - fail}/${cases.length}`);
process.exit(fail ? 1 : 0);
