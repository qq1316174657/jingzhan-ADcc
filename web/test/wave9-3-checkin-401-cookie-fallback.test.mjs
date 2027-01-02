import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const m04 = read('web/src/modules/04-checkin-engine.js');
const ma = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const mnk = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');

// Fix 1: ckPageAct clears own submit guard on 401/needLogin and retries even when res.clicked === true
assert.ok(m04.includes('var authRejectedOnPage = !!(res && res.needLogin);')
  && m04.includes('!authRejectedOnPage && ckGuardActionForOutcome(')
  && m04.includes('page-needLogin-force-ls-resync-retry clicked=')
  && m04.includes("04:ckPageAct:sub2Ref"),
  'Fix1: ckPageAct clears submit guard on needLogin and retries clicked+401 with Sub2 refresh & force LS resync');

// Fix 2: MainActivity & MirrorNativeKit capture, clear, backfill & readback /checkin & /checkin/api & dynamic expectPaths
assert.ok(ma.includes('"/checkin/"') && ma.includes('"/checkin/api"')
  && ma.includes('readbackCookies(cm, normOrigin, filled, filledPaths)')
  && ma.includes('readbackCookies(cm, normOrigin, expect, expectPaths)')
  && ma.includes('LinkedHashMap<String, String> expectPaths')
  && ma.includes('urls.add(origin + "/checkin/api");')
  && mnk.includes('origin + "/checkin/api"'),
  'Fix2: /checkin & /checkin/api & dynamic path-scoped Cookie readback enforced in MainActivity & MirrorNativeKit');

// Fix 3: manual doCheckin auto-opens built-in check-in page on sessionStillValid fail and saves session on return
assert.ok(m04.includes("if (gck.kind === 'fail' && gck.sessionStillValid && gck.action === 'openpage')")
  && m04.includes("if (gck && gck.kind === 'fail' && !(gck.sessionStillValid && gck.action === 'openpage' && hasWebBridge()))")
  && m04.includes('正在打开内置签到页，请在页面内完成授权或点击签到')
  && m04.includes('04:authAssist:saveSess'),
  'Fix3: doCheckin auto-opens built-in page on sessionStillValid 401 and persists updated session');

console.log('wave9-3-checkin-401-cookie-fallback 3/3');
