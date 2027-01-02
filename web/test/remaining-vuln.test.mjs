import assert from 'node:assert/strict';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const mod = (n) => read(`web/src/modules/${n}`);
let pass = 0;
function ok(cond, msg) { assert.ok(cond, msg); pass++; }
function has(src, needle, msg) { ok(src.includes(needle), `${msg}: missing ${needle}`); }
function extract(src, name) {
  const i = src.search(new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`));
  assert.ok(i >= 0, `function ${name} not found`);
  let j = src.indexOf('{', i), depth = 0, inS = '', esc = false;
  for (let k = j; k < src.length; k++) {
    const c = src[k];
    if (inS) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === inS) inS = ''; continue; }
    if (c === '"' || c === "'" || c === '`') { inS = c; continue; }
    if (c === '{') depth++;
    if (c === '}' && --depth === 0) {
      const cand = src.slice(i, k + 1);
      try { new vm.Script(cand); return cand; } catch (e) { break; }
    }
  }
  const rest = src.slice(i + 10);
  const mNext = rest.search(/\n  (?:async\s+)?function\s+\w+\s*\(/);
  if (mNext > 0) return src.slice(i, i + 10 + mNext);
  throw new Error(`unbalanced ${name}`);
}
function extractVarDecl(src, name) {
  const re = new RegExp(`(?:var|const|let)\\s+${name}\\s*=[\\s\\S]*?;`);
  const m = src.match(re);
  assert.ok(m, `var ${name} not found`);
  return m[0];
}
function loadFns(src, names, sandbox = {}, varNames = []) {
  const ctx = vm.createContext(Object.assign({ console, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Promise, setTimeout, clearTimeout }, sandbox));
  const preamble = varNames.map((v) => extractVarDecl(src, v)).join('\n');
  vm.runInContext((preamble ? preamble + '\n' : '') + names.map((n) => extract(src, n)).join('\n'), ctx);
  return ctx;
}

const m01 = mod('01-core-bridge-state.js'), m03 = mod('03-adapters-refresh.js'),
  m04 = mod('04-checkin-engine.js'), m05 = mod('05-connectivity-probe.js'),
  m06 = mod('06-relogin-daily.js'), m07 = mod('07-station-modals-accounts.js'),
  m09 = mod('09-native-ops-backup.js'), m10 = mod('10-shared-core-tools.js'),
  m17 = mod('17-local-gateway.js'), m19 = mod('19-community.js'),
  m00 = mod('00-rust-core-runtime.js'), body = read('web/src/body.html');
const javaDb = read('native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java');
const javaMain = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const javaKit = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const javaWs = read('native-patch/src/com/adcc/relaypreview/WorkspaceKit.java');
const javaBg = read('native-patch/src/com/adcc/relaypreview/BgReloginExecutor.java');
const rustGw = readRustGatewaySource();
const rustSearch = read('rust-core/src/search.rs');

/* 1-16 login/checkin */
has(m06, 'identityUnverifiable', '1 refresh identity fail-closed');
ok((m06.match(/expectGen/g) || []).length >= 3, '1 refresh CAS expectGen on writes');
has(m04, '_lsWriteTailByOrigin', '2 LS writes serialized per origin');
{
  const i = m04.indexOf('async function ckPageAct');
  const seg = m04.slice(i, i + 6000);
  ok(seg.indexOf('ckMarkSubmitted(st)') >= 0 && seg.indexOf('ckMarkSubmitted(st)') < seg.indexOf('webActNative(url'), '3 page checkin write-ahead guard (slot+lock 内、native 发出前)');
}
ok(!/ckCreditedTail[\s\S]{0,2500}?res\.text/.test(m04.slice(m04.indexOf('function ckCreditedTail'), m04.indexOf('function ckCreditedTail') + 2500)), '4 ckCreditedTail no undefined res');
ok(!m04.slice(m04.indexOf('async function ckVisitGrant'), m04.indexOf('async function ckVisitGrant') + 3000).includes('res.text'), '4 visit no undefined res');
for (const f of ['apiMethod', 'apiHeaders', 'apiBody', 'okMatch', 'apiFirst', 'region']) has(m04.slice(m04.indexOf('function ckOverrideMatchesSaved'), m04.indexOf('function ckOverrideMatchesSaved') + 3000), f, `5 detection compares ${f}`);
has(m04, 'ckCfgPrevalidate', '6 saveCkCfg prevalidates before mutation');
has(m03, 'ckRegionCleared', '7 relearn clears stale region/framePath');
has(m03, 'stripSensitiveLearnedUrl', '8 learned URL sensitive params stripped');
has(m04, 'learnedTemplateTooLong', '8 truncated learned template rejected');
has(m09, 'ckReloginUnconfirmedAt', '9 bgMeta sends ckReloginUnconfirmedAt');
has(m09, 'reloginBlockCooling', '9 transient reloginBlock only suppresses during cooldown');
has(javaBg + javaKit, 'identityBindable', '10 uid-less bg relogin can bind');
has(m01, 'stationClockOffsetMs(st)', '11 stationTodayStr clamped offset');
has(m01, 'bareCheckedInNeedsDate', '12 bare checked_in needs same-day date');
{
  const i = m04.indexOf('async function ckVisitGrant');
  const seg = m04.slice(i, i + 3500);
  has(seg, 'ckGuardGate', '13 visit guard gate');
  has(seg, 'ckFreshBaseline', '13 visit fresh baseline');
}
has(m03, 'manualReloginSnapshot', '14 manual relogin cancel rollback snapshot');
ok(!extract(m01, 'toggleManualCheckinDone').includes('ckWitnessDay = stationTodayStr'), '15 manual mark does not set witness');
has(m01, 'ckManualDay', '15 manual marker separate');
ok(!/useSession\s*&&\s*ckIsAuthDead/.test(m04), '16 token-mode 401 classified expired');

/* 17-28 probe/drawing */
{
  const m10s = mod('10-shared-core-tools.js');
  const ctx = loadFns(m10s, ['modelKindOf']);
  for (const m of ['nano-banana-pro', 'sdxl-turbo', 'cogview-4', 'wanx2.1', 'jimeng-3', 'grok-imagine', 'hidream-i1', 'foo-t2i'])
    assert.equal(ctx.modelKindOf(m).kind, 'image', `17 ${m} image`);
  pass++;
  assert.equal(ctx.modelKindOf('sora-image-1').kind, 'image', '17 sora-image before video');
  assert.equal(ctx.modelKindOf('seedance-1').kind, 'video', '17 seedance video');
  assert.equal(ctx.modelKindOf('paddleocr-vl').kind, 'ocr', '18 ocr root');
  assert.equal(ctx.modelKindOf('bge-colbert-v2').kind, 'embedding', '18 colbert embedding');
  assert.equal(ctx.modelKindOf('llama-guard-3').kind, 'moderation', '18 guard moderation');
  assert.equal(ctx.modelKindOf('depth-anything-v2').kind, 'vision', '18 depth vision');
  pass += 5;
}
{
  const ctx = loadFns(m05, ['connNeedsStream', 'connShapeDead', 'connModelMissing', 'connRespModelMatches']);
  assert.equal(ctx.connNeedsStream(400, '不支持流式输出'), false, '19 negation zh');
  assert.equal(ctx.connNeedsStream(400, 'streaming is not supported'), false, '19 negation en');
  assert.equal(ctx.connNeedsStream(400, '不支持非流式，请使用流式'), true, '19 non-stream negation positive');
  assert.equal(ctx.connModelMissing('model not available'), true, '20 modelMissing expanded');
  assert.equal(ctx.connShapeDead(410, 'model retired'), false, '20 shapeDead not model-level');
  assert.equal(ctx.connRespModelMatches('claude-sonnet-4', 'claude-sonnet-4-5-20250929'), false, '23 4 != 4.5');
  assert.equal(ctx.connRespModelMatches('claude-sonnet-4', 'claude-sonnet-4-20250514'), true, '23 date snapshot ok');
  pass += 7;
}
has(m05, 'connKeyRejected', '21 explicit key rejection classified first');
has(m05, 'modelLevelRateLimit', '22 model-level 429/503 not hard stop');
has(m05, 'incomplete_details', '23 incomplete status handled');
has(m05, 'sseIncompleteUnconfirmed', '23 SSE incomplete unconfirmed');
has(m03, 'wafResendUnsafe', '24 WAF 503 non-idempotent not resent');
{
  const ctx = loadFns(
    m03,
    ['isSensitiveHeaderKey', 'sanitizeCustomHeaders', 'applyStationCustomHeaders'],
    { getMergedStationCustomHeaders: () => ({ Authorization: 'Bearer custom', 'X-Foo': 'bar' }) },
    ['PUBLIC_CUSTOM_HEADER_ALLOWLIST', 'SENSITIVE_HEADER_FAMILY_RE']
  );
  const out = ctx.applyStationCustomHeaders({}, { Authorization: 'Bearer perkey' });
  assert.equal(out.Authorization, 'Bearer perkey', '24 custom auth does not override per-key');
  assert.equal(out['X-Foo'], 'bar', '24 other custom headers applied');
  pass += 2;
}
/* 25-28: Legacy drawing module (14-chat-drawing.js) retired in Plan B */

/* 29-36 search/chat stop */
ok(!javaWs.includes('return (entityCount + 1) / 2'), '29 entity 2放1 removed');
has(javaWs, 'freshnessStaleDate', '29 freshness stale dated results filtered');
has(javaWs, 'engineNoResultsMarker', '30 empty engine response not responded');
has(javaWs, 'weatherMergedResults', '31 weather merges prior results');
ok(javaWs.includes('\\\\b(?:weather|forecast'), '31 place cleaning word boundaries');
ok(!javaWs.includes('optDouble("temperature_2m", 0)'), '32 weather missing temp not fabricated 0');
has(javaWs, 'weatherStaleObservation', '32 weather freshness checked');
has(rustSearch, 'balanced_tag_text', '33 balanced article extraction');
has(rustSearch, 'no_readable_body', '33 empty body not ok');
has(rustSearch, 'final_url', '33 final URL returned');
ok(!rustSearch.includes('max_chars > 24000') || rustSearch.includes('.min(24000)'), '33 cap clamps not falls back');
has(m05, 'stRun.gen', '34 protocol detection generation guard');
has(m05, 'connDrainingByAcct', '35 per-account draining, no global 30s ban');
ok(!m05.includes('connDrainingUntil = Date.now() + 30000'), '35 global 30s ban removed');
has(javaWs, 'cancelSearch', '36 native search cancellation registry');

/* 37-54 community frontend (cloud in cloud test) */
has(m19, 'pinnedAnnKept', '37 pinned activity announcement not deduped');
has(m19, 'communityMineAllPages', '44 mine fetches all pages');
has(m19, 'communityDemoByKind', '45 demo state per kind');
has(m19, 'annSourceIsRegisterLink', '46 announcement original not counted as registration');
has(m19, 'githubSystemSeg', '49 GitHub system paths not download');
ok(m19.includes('\\u3000-\\u303f') || m19.includes('u3000'), '49 CJK brackets stripped from copied URLs');
has(m19, 'sabi', '52 frontend profanity list synced');

/* 55-72 assistant/archive (heavy chat workstation retired under Plan B; retain core security/gateway/DB guards) */
ok(!javaWs.includes('phoneAction('), '55 phone control retired from WorkspaceKit');
ok(!body.includes('chatOptPhoneEnable') && !body.includes('id="chatView"'), '55 Root控屏与重型助手入口已彻底移除');
ok(/明文备份恢复后[^<]{0,60}(LAN|局域网)[^<]{0,40}网关密钥[^<]{0,40}手动重新配置/.test(body),
  '55 明文备份恢复披露局域网/网关密钥手动重配');
ok(!extract(m17, 'saveGwCfg').includes('JSON.stringify(gwCfg)'), '60 gateway key not saved to localStorage');
has(m17, 'cred_gateway_key', '60 gateway key in encrypted store');
has(m00, 'scrubJournalSecrets', '60 journal secrets scrubbed');
has(m00, 'syncChatSessionsNow', '61 delete session synchronous prune');
has(javaDb, 'scrubSoftDeleted', '66 soft-deleted plaintext scrubbed');
has(m09, 'liveWsMemoriesForBackup', '68 backup uses live memories not shadow');

/* 73-87 gateway */
has(rustGw, 'app_locked_gateway', '73 gateway rejects forwarding while locked');
has(m09, "'lanTls'", '74 backup restore keeps LAN TLS');
has(m17, 'gwRuntime.allowLan', '75 UI uses runtime LAN state');
has(m17, 'await syncGatewayRoutesNow()', '76 reset/timeout await sync');
has(javaMain, '__jzOnNetworkChanged', '77 network/VPN change resyncs gateway');
ok(/r\.put\("allowPrivate", WorkspaceKit\.isUserConfiguredStationUrl\(MainActivity\.this, apiBase\)\s*\|\| WorkspaceKit\.isVpnConfiguredStationAllowed\(MainActivity\.this, apiBase\)\)/.test(javaMain), '77 gateway allowPrivate native-only authority (configured || VPN-configured, never caller-supplied)');
has(javaMain, 'gatewayStillRunning', '78 start/stop failure keeps keep-alive if running');
has(m17, 'gwStatusStaleAt', '79 refresh failure marks stale state');
has(m07, 'syncGatewayRoutesNow()', '80 delete station immediate gateway sync');
has(rustGw, 'tls_cert_corrupt', '81 corrupt TLS cert not silently replaced');
has(m17, 'proxyMode:', '82 per-station proxy mode sent (same-origin no collision)');
ok(m17.includes('attempt < 3') && m17.includes('await sendGatewayRoutes()') && m17.includes('800 * (attempt + 1)'), '82 sync failure retries bounded and backed off');
has(javaKit, 'ok && scheduleBgTasks(ctx)', '83 bg schedule failure reported');
has(m04, 'anchorAt', '83 auto-refresh anchor');
ok(!rustGw.includes('!is_image_model(m) { continue; }') || !/only_verified[^}]*is_image_model/.test(rustGw), '84 onlyVerified no image exemption');
has(m07, '_prevStationJson', '85 edit station full rollback snapshot');
has(m17, '_gwStartFailed', '86 silent autostart failure keeps enabled');
ok(!body.includes('所有请求强制校验'), '87 untruthful wording removed');

console.log(`remaining-vuln: ${pass} assertions passed`);
