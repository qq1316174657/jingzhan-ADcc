import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const actJs = read('web/src/native/checkin-act-entry.js');
const autoCkJs = read('web/src/native/checkin-autock-entry.js');
const ma = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const la = read('native-patch/src/com/adcc/relaypreview/LoginActivity.java');
const m04 = read('web/src/modules/04-checkin-engine.js');
const m06 = read('web/src/modules/06-relogin-daily.js');

assert.ok(!actJs.includes('if(st===401||st===403){if(j||')
  && !autoCkJs.includes('if(st===401||st===403){if(j||')
  && actJs.includes('unauthenticated|not logged in|login required')
  && autoCkJs.includes('unauthenticated|not logged in|login required')
  && ma.includes('unauthenticated|not logged in|login required')
  && la.includes('unauthenticated|not logged in|login required'),
  'Fix1: ACT_JS & AUTOCK_JS & Java bundles enforce strict 403 auth-dead semantics');

assert.ok(m06.includes('var lsOut = { auth_token: at, token: at, access_token: at };')
  && m06.includes('invalidateAcctLsSyncCache(webOrigin, akSub)'),
  'Fix2: trySub2TokenRefresh writes all 3 LS token keys and invalidates LS sync cache');

assert.ok(m04.includes('function sub2CkOriginOf(st)')
  && m04.includes("h['Origin'] = org;")
  && m04.includes('function getFreshCredForCk(st)')
  && m04.includes('async function sub2RefreshCredForCk(st, cred, on401)')
  && m04.includes('var baseB = sub2CkOriginOf(st);')
  && m04.includes('var baseBC = sub2CkOriginOf(st);'),
  'Fix3: Sub2 checkin unifies apiHost, sends Origin/Referer, reads fresh cred & refreshes on 401');

assert.ok(m04.includes('page-needLogin-force-ls-resync-retry')
  && m04.includes('_lsForceRetried: true'),
  'Fix4: ckPageAct self-heals WebView localStorage desync on needLogin');

assert.ok(m04.includes('expired-contradiction-downgraded')
  && m04.includes('登录态仍有效，但签到通道鉴权被拒')
  && m04.includes("syncAcctLoginState(st, 'expired'"),
  'Fix5: autoCheckinInner cross-verifies live session & synchronizes login badge');

assert.ok(m04.includes("return (full && res.info) ? ('签到失败：登录过期（' + short(res.info) + '）') : '签到失败：登录过期';")
  && m04.includes('var expHint = ckFailReasonText(gck, { full: true });'),
  'Fix6: diagnostic detail surfaced without breaking short banner contract');

console.log('wave9-1-login-checkin-parity 6/6');
