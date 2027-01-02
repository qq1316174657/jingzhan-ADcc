package com.adcc.relaypreview;

import android.net.Uri;
import android.view.ViewGroup;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import java.io.ByteArrayInputStream;
import java.util.Locale;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * Offscreen WebView execution boundary & resource-blocking helper extracted from MainActivity (ADR-008).
 */
final class OffscreenWebExecutor {
    private OffscreenWebExecutor() {}

    static void configureHardenedOffscreenSettings(WebSettings s) {
        if (s == null) return;
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
    }

    private static final Pattern OFFSCREEN_BLOCK_EXT_RE = Pattern.compile(
            "\\.(png|jpe?g|gif|webp|avif|ico|bmp|mp4|webm|ogg|mp3|wav|m4a)(?:[?#]|$)",
            Pattern.CASE_INSENSITIVE);

    private static final Pattern OFFSCREEN_BLOCK_MEDIA_RE = Pattern.compile(
            "\\.(mp4|webm|ogg|mp3|wav|m4a)(?:[?#]|$)",
            Pattern.CASE_INSENSITIVE);

    private static final Pattern OFFSCREEN_BLOCK_HOST_RE = Pattern.compile(
            "(?:^|\\.)(google-analytics\\.com|googletagmanager\\.com|doubleclick\\.net|clarity\\.ms|hm\\.baidu\\.com|sentry\\.io|hotjar\\.com|mixpanel\\.com|segment\\.io|umami\\.is)$",
            Pattern.CASE_INSENSITIVE);

    private static final Pattern OFFSCREEN_ALLOW_CHALLENGE_RE = Pattern.compile(
            "(cloudflare|turnstile|hcaptcha|recaptcha|captcha|arkoselabs|geetest|github\\.com|linux\\.do|telegram\\.org|t\\.me)",
            Pattern.CASE_INSENSITIVE);

    static WebResourceResponse maybeBlockOffscreenResource(WebResourceRequest req) {
        return maybeBlockOffscreenResource(req, false);
    }

    static WebResourceResponse maybeBlockOffscreenResource(WebResourceRequest req, boolean allowImages) {
        if (req == null) return null;
        Uri u = req.getUrl();
        if (u == null) return null;
        // N-03: block private/local hosts for main-frame redirects and
        // subresources alike (shouldOverrideUrlLoading is not called for
        // server redirects). Public cross-origin OAuth hosts stay allowed.
        String navScheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.US);
        if (("http".equals(navScheme) || "https".equals(navScheme))
                && NetSafetyKit.isDisallowedHostLiteral(u.getHost())) {
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", null,
                    new ByteArrayInputStream(new byte[0]));
        }
        if (req.isForMainFrame()) return null;
        String urlStr = u.toString();
        if (OFFSCREEN_ALLOW_CHALLENGE_RE.matcher(urlStr).find()) return null;
        String host = u.getHost();
        if (host != null && OFFSCREEN_BLOCK_HOST_RE.matcher(host).find()) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Blocked", null, new ByteArrayInputStream(new byte[0]));
        }
        String path = u.getPath();
        Pattern extRe = allowImages ? OFFSCREEN_BLOCK_MEDIA_RE : OFFSCREEN_BLOCK_EXT_RE;
        if (path != null && extRe.matcher(path).find()) {
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Blocked", null, new ByteArrayInputStream(new byte[0]));
        }
        return null;
    }

    static boolean isReadOnlyWebActHint(String hintJson) {
        if (hintJson == null || hintJson.length() == 0) return false;
        try {
            JSONObject o = new JSONObject(hintJson);
            return o.optBoolean("dry", false)
                    || o.optInt("dry", 0) == 1
                    || o.optBoolean("readBalance", false);
        } catch (Exception ignored) {
            return false;
        }
    }

    static String normalizeWebLoginAcctKey(String raw) {
        if (raw == null) return "";
        String t = raw.trim();
        if (t.length() == 0 || "__global__".equals(t) || "__oauth_global__".equals(t)) return "";
        // 无碰撞编码：% 先编码，分隔/控制字符百分号编码，a|b 与 a_b 不撞槽
        t = t.replace("%", "%25").replace("|", "%7C").replace("\r", "%0D").replace("\n", "%0A").replace("\u0000", "%00");
        if (t.length() > 128) {
            try {
                byte[] h = java.security.MessageDigest.getInstance("SHA-256").digest(t.getBytes("UTF-8"));
                StringBuilder sb = new StringBuilder("h:");
                for (byte b : h) sb.append(String.format("%02x", b & 0xff));
                t = sb.toString();
            } catch (Exception eH) { t = t.substring(0, 128); }
        }
        return MirrorNativeKit.isValidAcctKey(t) ? t : "";
    }

    static boolean isSafeApkDownloadUrl(String url) {
        if (url == null || url.trim().length() == 0) return false;
        String s = url.trim();
        if (!MirrorNativeKit.isHttpOrHttpsUrl(s)) return false;
        try {
            Uri u = Uri.parse(s);
            String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.US);
            if ("https".equals(scheme)) {
                if (u.getUserInfo() != null && u.getUserInfo().length() > 0) return false;
                String h = u.getHost();
                if (h == null || h.length() == 0 || WorkspaceKit.isDisallowedHostLiteral(h)) return false;
                return true;
            }
        } catch (Exception ignored) {}
        return false;
    }

    static void safeDestroyWebView(WebView wv) {
        if (wv == null) return;
        try { wv.stopLoading(); } catch (Exception ignored) {}
        try {
            if (wv.getParent() instanceof ViewGroup) {
                ((ViewGroup) wv.getParent()).removeView(wv);
            }
        } catch (Exception ignored) {}
        try { wv.destroy(); } catch (Exception ignored) {}
    }

    static final String WEBFETCH_SCAN_USER_JS =
            "function scanUser(){try{function walkU(o,d,k){if(!o||typeof o!=='object'||d>3)return '';"
            + "var uid=(o.id!==undefined&&o.id!==null&&o.id!==''&&String(o.id)!=='-1')?o.id:(o.uid!==undefined&&o.uid!==null&&o.uid!==''?o.uid:(o.user_id!==undefined&&o.user_id!==null&&o.user_id!==''?o.user_id:''));"
            + "if(uid!==''&&(k==='auth_user'||k==='user'||o.username!==undefined||o.email!==undefined||o.quota!==undefined||o.balance!==undefined||o.points!==undefined||o.credits!==undefined))return JSON.stringify(o);"
            + "if(d<3){var ks=Object.keys(o);for(var i=0;i<ks.length&&i<24;i++){var v=o[ks[i]];if(v&&typeof v==='object'){var r=walkU(v,d+1,ks[i]);if(r)return r;}}}return '';}"
            + "var keys=['auth_user','user'];try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k&&keys.indexOf(k)<0)keys.push(k);}}catch(e){}"
            + "for(var j=0;j<keys.length;j++){var v='';try{v=localStorage.getItem(keys[j])||'';}catch(e){}if(!v)continue;"
            + "var o=null;try{o=JSON.parse(v);}catch(e){}var u=walkU(o,0,keys[j]);if(u)return u;}"
            + "return localStorage.getItem('auth_user')||localStorage.getItem('user')||'';}catch(e){return '';}}";

    static final String READ_BAL_NET_HOOK_JS =
            "(function(){if(window.__JZ_BAL_HOOK__)return;window.__JZ_BAL_HOOK__=1;window.__JZ_BAL_NET__=null;"
            + "var KS=['remaining_credits','remaining_credit','credit_balance','available_credit','available_credits','usable_credits','usable_points','balance_points','point_balance','points_balance','available_balance','remain_balance','wallet_balance','user_balance','remain_quota','left_quota','compute_points','user_credits','user_credit','credits','credit','points','balance','quota'];"
            + "var SUBS=['data','user','wallet','account','quota_info','balance_info','credit_info','credits_info','profile','info','result','summary'];"
            + "var BAD_URL=/\\/(login|signin|register|logout|pricing|models|config|status|public|rank|leaderboard|logs?|transactions?|bills?|history|records?|orders?|usage|packages?|plans?|tasks?|gallery|images?|videos?|generations?|check[_-]?in|redeem|invite|referral|notifications?|messages?)(?:[/?#]|$)/i;"
            + "function pNum(v){if(v==null||v===''||typeof v==='boolean')return null;var n=Number(String(v).replace(/,/g,'').trim());return (isFinite(n)&&n>=0&&n<1e8)?n:null;}"
            + "function iUnit(k,cur){var t=String(cur||'')+' '+String(k||'');if(/\\$|USD/i.test(t))return 'USD';if(/[¥￥]|CNY|RMB/i.test(t))return 'CNY';if(/token/i.test(t))return 'TOKENS';if(/point|credit|quota/i.test(t))return 'POINTS';return 'USD';}"
            + "function eatJson(txt,url){if(!txt||txt.length<2||txt.length>220000||txt.charAt(0)!=='{')return;var uStr=String(url||'');if(BAD_URL.test(uStr))return;try{var j=JSON.parse(txt);if(!j||typeof j!=='object'||Array.isArray(j)||j.success===false)return;if(typeof j.code==='number'&&j.code!==0&&j.code!==200)return;var best=window.__JZ_BAL_NET__;var cur='';function wk(o,d){if(!o||typeof o!=='object'||Array.isArray(o)||d>4)return;if(o.delta!=null||o.change!=null||o.price!=null||o.unit_price!=null||o.cost!=null)return;if(!cur&&typeof o.currency==='string')cur=o.currency;for(var i=0;i<KS.length;i++){var k=KS[i];if(o[k]!=null&&o[k]!==''){var v=pNum(o[k]);if(v!=null){var isExplicit=i<14;if(k==='quota'&&v>=50000&&(o.quota_per_unit||/\\/api\\/user\\/self/i.test(uStr))){var qpu=Number(o.quota_per_unit)||500000;v=v/qpu;cur='USD';}var sc=145-i*2+(isExplicit?24:0)+(v>0?18:(isExplicit?8:-45))+(/credit|wallet|balance|user[-_]?info|profile|account|\\/me(?:[/?#]|$)/i.test(uStr)?28:0);if(!best||sc>best.sc)best={v:v,unit:iUnit(k,cur),label:'api:'+k,sc:sc};}}}for(var s=0;s<SUBS.length;s++){var sv=o[SUBS[s]];if(sv&&typeof sv==='object'&&!Array.isArray(sv))wk(sv,d+1);}}wk(j,0);if(best)window.__JZ_BAL_NET__=best;}catch(e){}}"
            + "try{var of=window.fetch;if(of)window.fetch=function(i,o){var u=(typeof i==='string')?i:(i&&i.url)||'';return of.apply(this,arguments).then(function(r){try{if(r&&r.ok)r.clone().text().then(function(t){eatJson(t,u);});}catch(e){}return r;});};}catch(e){}"
            + "try{var xo=XMLHttpRequest.prototype.open,xs=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.open=function(m,u){this.__jbu=u;return xo.apply(this,arguments);};XMLHttpRequest.prototype.send=function(){this.addEventListener('load',function(){try{if(this.status>=200&&this.status<300)eatJson(this.responseText||'',this.__jbu||'');}catch(e){}});return xs.apply(this,arguments);};}catch(e){}"
            + "})();";

    static final String LS_CAPTURE_JS =
            "(function(__NONCE__,CB){"
            + "function ls(k){try{return localStorage.getItem(k)||'';}catch(e){return '';}}"
            + "var S={token:ls('auth_token'),refresh:ls('refresh_token'),userRaw:'',userId:'',bearer:''};var keys=['auth_user','user'];try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k&&keys.indexOf(k)<0)keys.push(k);}}catch(e){}for(var j=0;j<keys.length;j++){var v=ls(keys[j]);if(!v)continue;var o=null;try{o=JSON.parse(v);}catch(e){}if(o&&typeof o==='object'){if(!S.userId&&o.id!==undefined&&o.id!==null&&o.id!==''&&String(o.id)!=='-1'&&(keys[j]==='auth_user'||keys[j]==='user'||o.username!==undefined||o.email!==undefined||o.quota!==undefined||o.balance!==undefined)){S.userId=String(o.id);S.userRaw=v;}var tk=o.token||o.access_token||'';if(tk&&!S.bearer)S.bearer=String(tk);}}if(!S.userRaw)S.userRaw=ls('auth_user')||ls('user');S.bearer=S.token||ls('access_token')||ls('token')||S.bearer||'';"
            + "try{MuseWebLsSink.report(__NONCE__,CB,JSON.stringify(S));}catch(e){}})";

    static final String LS_WRITE_JS =
            "(function(__NONCE__,CB,__PAIRS__){var P={};try{P=JSON.parse(__PAIRS__||'{}');}catch(e){}var rb={},ok=true,ca=false,psWait=[];var _KEEP={'refresh_token':1,'access_token':1,'auth_token':1,'token':1,'bearer':1,'bearer_token':1,'jwt':1,'auth_user':1,'user':1,'session_id':1,'sid':1,'session':1,'user_session':1,'refreshToken':1,'accessToken':1,'authToken':1,'id_token':1};function _tokKey(k){var lk=String(k||'').toLowerCase();if(/api[_-]?key|apikey|secret|password|passwd|csrf|xsrf/.test(lk))return 0;return /(^|[._-])(refresh|access|auth|id)?[_-]?(token|bearer|jwt)([._-]|$)|(^|[._-])(session|sid|credential)([._-]|$)/.test(lk)||/refresh|bearer/.test(lk)?1:0;}function _nestedTok(v,d){if(!v||typeof v!=='object'||d>3)return 0;for(var kk in v){var vv=v[kk];if(typeof vv==='string'&&vv.length>=10&&/^(refresh_?token|access_?token|auth_?token|token|bearer|jwt|refreshToken|accessToken|authToken|id_token)$/i.test(kk))return 1;if(vv&&typeof vv==='object'&&_nestedTok(vv,d+1))return 1;}return 0;}function _keepEntry(k,v){if(_KEEP[k])return 1;if(v==null)return 0;var sv=String(v);if(sv.length>65536)return 0;if(_tokKey(k)&&sv.length>=10)return 1;if(sv.charAt(0)==='{'||sv.charAt(0)==='['){try{return _nestedTok(JSON.parse(sv),0);}catch(eP){return 0;}}return 0;}function _clearStore(st,keep){var kept={},keptN=0;if(keep){try{for(var i=0;i<st.length&&keptN<32;i++){var kn=st.key(i);if(kn&&_keepEntry(kn,st.getItem(kn))){kept[kn]=st.getItem(kn);keptN++;}}}catch(eK){}}st.clear();if(keep){try{for(var rk in kept){if(kept[rk]!=null)st.setItem(rk,kept[rk]);}}catch(eK2){}}}var _keepLs=!!P.__preserveRefresh,_keepSs=!!(P.__preserveSessionTokens||P.__preserveSessionStorageTokens||P.__preserveRefresh);try{if(P.__clearAll){ca=true;try{_clearStore(localStorage,_keepLs);}catch(e1){ok=false;}try{_clearStore(sessionStorage,_keepSs);}catch(e2){ok=false;}try{var cs=(document.cookie||'').split(';');var hn=location.hostname||'';var segs=hn.split('.');var doms=['',hn,'.'+hn];for(var si=1;si<=segs.length-2;si++){doms.push('.'+segs.slice(si).join('.'));doms.push(segs.slice(si).join('.'));}var ps=['/','/api','/api/user','/api/v1','/api/admin','/admin','/admin/user-info','/console','/auth','/login','/dashboard'];for(var ci=0;ci<cs.length;ci++){var cn=cs[ci].split('=')[0].trim();if(!cn)continue;for(var pi=0;pi<ps.length;pi++){for(var di=0;di<doms.length;di++){var dm=doms[di]?('; domain='+doms[di]):'';document.cookie=cn+'=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path='+ps[pi]+dm;document.cookie=cn+'=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path='+ps[pi]+dm+'; secure';}}}}catch(e3){}try{if(window.caches&&caches.keys)psWait.push(caches.keys().then(function(ks){return Promise.all(ks.map(function(k){return caches.delete(k).catch(function(){});}));}).catch(function(){}));}catch(e4){}try{if(window.indexedDB&&indexedDB.databases)psWait.push(indexedDB.databases().then(function(dbs){dbs.forEach(function(db){if(db&&db.name)try{indexedDB.deleteDatabase(db.name);}catch(e){}});}).catch(function(){}));}catch(e5){}rb.__cleared=localStorage.length;}if(P.__clearLsOnly){try{_clearStore(localStorage,_keepLs);}catch(eL1){}try{_clearStore(sessionStorage,_keepSs);}catch(eL2){}}for(var k in P){if(k==='__clearAll'||k==='__clearLsOnly'||k==='__preserveRefresh'||k==='__preserveSessionTokens'||k==='__preserveSessionStorageTokens')continue;if(k==='__clearSess'||k==='__clearSessionStorage'){try{_clearStore(sessionStorage,_keepSs);}catch(se){}continue;}var v=P[k];if(v===null||v===''){localStorage.removeItem(k);rb[k]=localStorage.getItem(k);if(rb[k]!==null)ok=false;}else{localStorage.setItem(k,String(v));rb[k]=localStorage.getItem(k)||'';if(rb[k]!==String(v))ok=false;}}}catch(e){ok=false;}function done(){try{MuseWebLsSink.report(__NONCE__,CB,JSON.stringify({ok:ok,readback:rb}));}catch(e){}}if(psWait.length){var settled=0;function fin(){if(settled)return;settled=1;done();}Promise.all(psWait).then(fin,fin);setTimeout(fin,250);}else{done();}})";

    static final String COPY_NET_HOOK_JS =
            "(function(){if(window.__jzCopyNetHook)return;window.__jzCopyNetHook=1;window.__jzCopyNetKeys=window.__jzCopyNetKeys||[];"
            + "function fullKey(s){if(!s)return null;var t=String(s).trim();if(t.length<12||t.length>260||/\\*{3,}|•{3,}/.test(t))return null;"
            + "var m=t.match(/(?:sk|pk|ak|rk|vk|api|key)[-_][A-Za-z0-9_\\-]{12,}/);if(m)return m[0];"
            + "m=t.match(/(?:cr|gr|tr|xr)_[A-Za-z0-9_\\-]{12,}/);if(m)return m[0];"
            + "if(/^[A-Za-z0-9_\\-]{32,200}$/.test(t)&&/[A-Za-z]/.test(t)&&/[0-9]/.test(t))return t;return null;}"
            + "function add(k){var fk=fullKey(k);if(fk&&window.__jzCopyNetKeys.indexOf(fk)<0&&window.__jzCopyNetKeys.length<20)window.__jzCopyNetKeys.push(fk);}"
            + "function scanObj(o,dep){if(!o||dep>5)return;if(typeof o==='string'){var fk=fullKey(o);if(fk&&/^(?:sk|pk|ak|rk|vk|api|key|cr|gr|tr|xr)[-_]/i.test(fk))add(fk);return;}"
            + "if(Array.isArray(o)){for(var i=0;i<o.length&&i<100;i++)scanObj(o[i],dep+1);return;}"
            + "if(typeof o==='object'){var ks=Object.keys(o);for(var j=0;j<ks.length&&j<60;j++){var kk=ks[j],vv=o[kk];"
            + "if(typeof vv==='string'&&/(key|token|secret)/i.test(kk)&&!/(refresh|access_token|session|csrf|jwt|bearer|id_token)/i.test(kk)){add(vv);}else if(typeof vv==='object'&&vv){scanObj(vv,dep+1);}}}}"
            + "function eat(t){if(!t||t.length<12||t.length>400000)return;try{scanObj(JSON.parse(t),0);}catch(e){}}"
            + "try{var of=window.fetch;if(of){window.fetch=function(){return of.apply(this,arguments).then(function(r){try{if(r.status>=200&&r.status<300){r.clone().text().then(eat).catch(function(){});}}catch(e){}return r;});};}}catch(e){}"
            + "try{var xo=XMLHttpRequest.prototype.open,xs=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.open=function(m,u){this.__cu=u;return xo.apply(this,arguments);};XMLHttpRequest.prototype.send=function(){this.addEventListener('load',function(){try{if(this.status>=200&&this.status<300)eat(this.responseText||'');}catch(e){}});return xs.apply(this,arguments);};}catch(e){}"
            + "})();";

    static final String COPY_JS =
            "(function(__NONCE__,CB){var done=false;function report(o){if(done)return;done=true;try{MuseWebCopySink.report(__NONCE__,CB,JSON.stringify(o||{}));}catch(e){}}"
            + "function vis(el){if(!el||el.nodeType!==1)return false;var p=el;while(p&&p.nodeType===1){if(p.hidden||p.getAttribute('aria-hidden')==='true')return false;try{var s=getComputedStyle(p);if(s.display==='none'||s.visibility==='hidden'||s.opacity==='0')return false;}catch(e){}if(p.tagName==='BODY')break;p=p.parentElement;}if(window.innerWidth>40){var r=el.getClientRects();if(!r||!r.length)return false;}return true;}"
            + "function txt(el){var t=(el&&(el.value||el.innerText||el.textContent))||'';return String(t).replace(/\\s+/g,' ').trim();}"
            + "function fullKeyIn(text){if(!text)return null;var s=String(text);if(/\\*{3,}|•{3,}/.test(s))return null;"
            + "var m=s.match(/(?:sk|pk|ak|rk|vk|api|key)[-_][A-Za-z0-9_\\-]{12,}/);if(m)return m[0];"
            + "m=s.match(/(?:cr|gr|tr|xr)_[A-Za-z0-9_\\-]{12,}/);if(m)return m[0];"
            + "m=s.match(/[A-Za-z0-9_\\-]{40,200}/);if(m&&/[A-Za-z]/.test(m[0])&&/[0-9]/.test(m[0]))return m[0];return null;}"
            + "function hasMask(text){return /\\*{3,}|•{3,}/.test(text||'');}"
            + "function hasKeyLike(text){return /(?:sk|pk|ak|rk|vk|api|key|cr|gr|tr|xr)[-_][A-Za-z0-9]/i.test(text||'');}"
            + "function attrText(el){if(!el||!el.getAttribute)return '';var parts=[];['value','data-clipboard-text','data-copy','data-key','data-token','title'].forEach(function(a){var v=el.getAttribute(a);if(v)parts.push(v);});if(el.value)parts.push(String(el.value));return parts.join(' ');}"
            + "function harvestDirect(root){var found=[];function push(k){if(k&&found.indexOf(k)<0&&found.length<12)found.push(k);}"
            + "if(Array.isArray(window.__jzCopyNetKeys)){for(var ni=0;ni<window.__jzCopyNetKeys.length;ni++)push(fullKeyIn(window.__jzCopyNetKeys[ni]));}"
            + "var els=(root||document).querySelectorAll('input,textarea,code,pre,[data-clipboard-text],[data-copy],[data-key],[data-token]');"
            + "for(var i=0;i<els.length&&found.length<12;i++){var el=els[i];var at=attrText(el);if(at)push(fullKeyIn(at));if(el.tagName==='CODE'||el.tagName==='PRE'){var tx=txt(el);if(tx&&tx.length<=400)push(fullKeyIn(tx));}}"
            + "return found;}"
            + "function findRows(){var out=[];var all=document.querySelectorAll('tr,li,[class*=row],[class*=Row],[class*=item],[class*=Item],[class*=card],[class*=Card],[class*=token],[class*=Token],[class*=key],[class*=Key],[class*=panel],[class*=box],section,article');"
            + "for(var i=0;i<all.length;i++){var el=all[i];if(!vis(el))continue;var t=txt(el)+' '+attrText(el);if(!t||t.length>700)continue;if(hasMask(t)||hasKeyLike(t)||el.querySelector('input[readonly],code,pre,[data-clipboard-text],[data-copy]')){"
            + "if(hasMask(t)||hasKeyLike(t)||/复制|拷贝|copy|api.?key|密钥|令牌/i.test(t))out.push(el);}}return out;}"
            + "function isLogin(){if(/login|sign-?in/i.test(location.pathname))return true;var pw=document.querySelector('input[type=password]');return !!pw&&!findRows().length&&!harvestDirect(document).length;}"
            + "var REVEAL=/显示|查看|揭示|展开|show|reveal|eye|visible/i;var COPYRE=/复制|拷贝|copy/i;"
            + "function findBtn(row,re){var els=row.querySelectorAll('button,a,[role=button],span,i,svg');for(var i=0;i<els.length;i++){var el=els[i];var lab=txt(el)+' '+(el.getAttribute('title')||'')+' '+(el.getAttribute('aria-label')||'');if(re.test(lab)){var host=el.closest?el.closest('button,a,[role=button]'):null;return host||el;}}return null;}"
            + "var captured=null;"
            + "function armCapture(){try{if(navigator.clipboard&&navigator.clipboard.writeText&&!navigator.clipboard.__museArmed){var orig=navigator.clipboard.writeText.bind(navigator.clipboard);navigator.clipboard.writeText=function(t){captured=String(t||'');try{return orig(t);}catch(e){return Promise.resolve();}};navigator.clipboard.__museArmed=true;}}catch(e){}try{if(!document.__museExecArmed){var oe=document.execCommand.bind(document);document.execCommand=function(cmd){if(String(cmd).toLowerCase()==='copy'){var ae=document.activeElement;var sel='';try{sel=String(window.getSelection()||'');}catch(e){}captured=(ae&&ae.value)?String(ae.value):sel;}return oe.apply(document,arguments);};document.__museExecArmed=true;}}catch(e){}try{if(!document.__museCopyEvArmed){document.addEventListener('copy',function(ev){try{var t='';if(ev.clipboardData&&ev.clipboardData.getData)t=ev.clipboardData.getData('text/plain')||'';if(!t){var ae=document.activeElement;t=(ae&&ae.value)?String(ae.value):String(window.getSelection()||'');}if(t)captured=t;}catch(e){}},true);document.__museCopyEvArmed=true;}}catch(e){}}"
            + "var tries=0;function attempt(){tries++;if(isLogin()){report({ok:false,login:true});return;}"
            + "var direct=harvestDirect(document);if(direct.length){report({ok:true,keys:direct,via:(window.__jzCopyNetKeys&&window.__jzCopyNetKeys.length)?'net':'dom',rows:true});return;}"
            + "var rs=findRows();if(!rs.length){if(tries<7){setTimeout(attempt,900);return;}report({ok:false,rows:false,reason:'norows'});return;}"
            + "var keys=[],via='',pendingCopy=false,idx=0;"
            + "function pushKey(k,v){if(k&&keys.indexOf(k)<0){keys.push(k);if(!via)via=v;}}"
            + "function finish(){var netNow=harvestDirect(document);for(var ni=0;ni<netNow.length;ni++)pushKey(netNow[ni],'net');if(keys.length){report({ok:true,keys:keys,via:via||'dom',rows:true});return;}if(pendingCopy){report({clipboardPending:true,rows:true});return;}report({ok:false,rows:true,reason:'nocapture'});}"
            + "function tryCopy(row,cont){var cp=findBtn(row,COPYRE);if(!cp){cont();return;}armCapture();captured=null;try{cp.click();}catch(e){}setTimeout(function(){var k=captured?fullKeyIn(captured):null;if(!k){var dh=harvestDirect(row);if(dh.length)k=dh[0];}if(k){pushKey(k,'clipboard');}else if(captured===null){pendingCopy=true;}cont();},650);}"
            + "function nextRow(){if(idx>=rs.length||keys.length>=10){finish();return;}var row=rs[idx++];var dh0=harvestDirect(row);if(dh0.length){for(var d0=0;d0<dh0.length;d0++)pushKey(dh0[d0],'dom');nextRow();return;}var k=fullKeyIn(txt(row)+' '+attrText(row));if(k){pushKey(k,'dom');nextRow();return;}var rv=findBtn(row,REVEAL);if(rv){try{rv.click();}catch(e){}setTimeout(function(){var dh1=harvestDirect(row);if(dh1.length){for(var d1=0;d1<dh1.length;d1++)pushKey(dh1[d1],'dom');nextRow();return;}var k2=fullKeyIn(txt(row)+' '+attrText(row));if(k2){pushKey(k2,'dom');nextRow();return;}tryCopy(row,nextRow);},750);return;}tryCopy(row,nextRow);}nextRow();}setTimeout(attempt,400);})";
}
