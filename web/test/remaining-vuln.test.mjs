import assert from 'node:assert/strict';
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
function loadFns(src, names, sandbox = {}) {
  const ctx = vm.createContext(Object.assign({ console, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Promise, setTimeout, clearTimeout }, sandbox));
  vm.runInContext(names.map((n) => extract(src, n)).join('\n'), ctx);
  return ctx;
}

const m01 = mod('01-core-bridge-state.js'), m03 = mod('03-adapters-refresh.js'),
  m04 = mod('04-checkin-engine.js'), m05 = mod('05-connectivity-probe.js'),
  m06 = mod('06-relogin-daily.js'), m07 = mod('07-station-modals-accounts.js'),
  m09 = mod('09-native-ops-backup.js'), m10 = mod('10-chat-core-sandbox.js'),
  m11 = mod('11-chat-connectors-files.js'), m12 = mod('12-chat-tools-executor.js'),
  m13 = mod('13-chat-continuous-loop.js'), m14 = mod('14-chat-canvas-pk-voice.js'),
  m17 = mod('17-local-gateway.js'), m19 = mod('19-community.js'),
  m00 = mod('00-rust-core-runtime.js'), body = read('web/src/body.html');
const javaDb = read('native-patch/src/com/adcc/relaypreview/MirrorDbHelper.java');
const javaMain = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const javaKit = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const javaWs = read('native-patch/src/com/adcc/relaypreview/WorkspaceKit.java');
const javaBg = read('native-patch/src/com/adcc/relaypreview/BgReloginExecutor.java');
const rustGw = read('rust-core/src/gateway.rs');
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
  const ctx = loadFns(m12, ['modelKindOf']);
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
  const ctx = loadFns(m03, ['isSensitiveHeaderKey', 'sanitizeCustomHeaders', 'applyStationCustomHeaders'], {
    getMergedStationCustomHeaders: () => ({ Authorization: 'Bearer custom', 'X-Foo': 'bar' }),
  });
  const out = ctx.applyStationCustomHeaders({}, { Authorization: 'Bearer perkey' });
  assert.equal(out.Authorization, 'Bearer perkey', '24 custom auth does not override per-key');
  assert.equal(out['X-Foo'], 'bar', '24 other custom headers applied');
  pass += 2;
}
{
  const ctx = loadFns(m14, ['drawProtocolUnsupportedInfo', 'drawAmbiguousFailure', 'drawTerminalKind']);
  for (const s of [402, 409, 403]) assert.equal(ctx.drawAmbiguousFailure({ status: s }), true, `25 ${s} ambiguous`);
  pass++;
}
has(m14, 'respOnlyHint', '26 respOnly only on explicit hint');
has(m14, 'drawErrorEnvelope', '27 drawing error envelope rejected');
has(m14, 'actualSizeNote', '28 actual size/ratio disclosed');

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
has(m13, 'restorePendingInterjections', '36 interjections preserved on stop');
has(javaWs, 'cancelSearch', '36 native search cancellation registry');
has(m13 + m12 + m10, 'wsCancel', '36 JS cancels native search');

/* 37-54 community frontend (cloud in cloud test) */
has(m19, 'pinnedAnnKept', '37 pinned activity announcement not deduped');
has(m19, 'communityMineAllPages', '44 mine fetches all pages');
has(m19, 'communityDemoByKind', '45 demo state per kind');
has(m19, 'annSourceIsRegisterLink', '46 announcement original not counted as registration');
has(m19, 'githubSystemSeg', '49 GitHub system paths not download');
ok(m19.includes('\\u3000-\\u303f') || m19.includes('u3000'), '49 CJK brackets stripped from copied URLs');
has(m19, 'sabi', '52 frontend profanity list synced');

/* 55-72 assistant/archive */
has(javaWs, '"bounds"', '55 UI nodes carry bounds');
has(m12, 'phoneNodeVerified', '55 tap verified inside bounds');
has(m12, 'batchStaleNodes', '55 batch stale nodes force confirm');
{
  /* Q 复核 P0-55:已验证良性节点与模型 label 不一致仍放行。
     label 只能升风险不能降:不一致(哪怕双良性)恒 forceConfirm
     重新验证;一致/无 label 不误伤。真跑策略块,不是查字符串。 */
  const ps = m12.indexOf('/* AUTOEXEC_POLICY_START */'), pe = m12.indexOf('/* AUTOEXEC_POLICY_END */');
  ok(ps >= 0 && pe > ps, '55 policy block present');
  const sb = { console, chatCfg: { toolAutoApprove: true, phoneControlAuto: true, shellAuto: true, autoApply: true } };
  vm.createContext(sb);
  vm.runInContext(m12.slice(ps, pe), sb);
  const nodes55 = [
    { t: '保存', x: 500, y: 900, bounds: [420, 860, 580, 940], click: true },
    { t: '删除账号', x: 500, y: 1100, bounds: [420, 1060, 580, 1140], click: true },
    { t: '网址', x: 500, y: 400, bounds: [200, 360, 800, 440], edit: true },
    { t: '', d: '', x: 200, y: 200, bounds: [160, 160, 240, 240], click: true },
    { t: 'Save', x: 500, y: 700, bounds: [420, 660, 580, 740], click: true },
  ];
  const risk55 = (a) => sb.classifyPhoneRisk('phone_action', a, nodes55);
  const mismatch = risk55({ type: 'tap', x: 500, y: 900, label: '确定' });
  ok(mismatch.forceConfirm && mismatch.level === 'high', '55 双良性不一致(自报确定/节点保存)恒确认');
  ok(/不一致/.test(mismatch.reason) && /重新验证/.test(mismatch.reason), '55 不一致原因明示重新验证: ' + mismatch.reason);
  ok(risk55({ type: 'long_press', x: 500, y: 900, target_text: '设置' }).forceConfirm,
    '55 long_press 不一致恒确认');
  ok(risk55({ type: 'input_text', text: 'hello', label: '搜索', tap_x: 500, tap_y: 400 }).forceConfirm,
    '55 input 双良性不一致(自报搜索/节点网址)恒确认');
  ok(risk55({ type: 'batch', actions: [{ type: 'tap', x: 500, y: 900, label: '确定' }] }).forceConfirm,
    '55 batch 内不一致子步整批恒确认');
  ok(risk55({ type: 'tap', x: 200, y: 200, label: '设置' }).forceConfirm,
    '55 节点无文本时自报 label 不可验证恒确认');
  /* label 只能升不能降 */
  ok(risk55({ type: 'tap', x: 500, y: 1100, label: '保存' }).forceConfirm,
    '55 良性 label 盖不住删除节点');
  ok(risk55({ type: 'tap', x: 500, y: 900, label: '删除账号' }).forceConfirm,
    '55 危险 label 盖良性节点升风险');
  /* 一致/无 label 不误伤(归一化:空白/标点/大小写不算不一致) */
  ok(!risk55({ type: 'tap', x: 500, y: 900, label: '保存' }).forceConfirm, '55 label 与节点一致放行');
  ok(!risk55({ type: 'tap', x: 500, y: 900, label: ' 保 存。' }).forceConfirm, '55 归一化后一致放行');
  ok(!risk55({ type: 'tap', x: 500, y: 700, label: 'save' }).forceConfirm, '55 大小写差异不算不一致');
  ok(!risk55({ type: 'tap', x: 500, y: 900 }).forceConfirm, '55 无 label 已验证良性节点放行');
  ok(!risk55({ type: 'input_text', text: 'hello', label: '网址', tap_x: 500, tap_y: 400 }).forceConfirm,
    '55 input label 一致放行');
  ok(!sb.shouldAutoApproveTool('phone_action', { sessId: 's55', sessionAutoApproveCats: { phone: true } },
    { risk: mismatch }), '55 不一致独立于免确认/会话授权恒确认');
  /* 文案披露:归一化局限 + 明文备份恢复后 LAN/网关 key 手动重配 */
  has(body, '同音字', '55 文案明示同音字绕过');
  ok(/归一化[^<]{0,40}(不能|无法|仍)/.test(body), '55 文案明示归一化不能消除绕过');
  ok(/明文备份恢复后[^<]{0,60}(LAN|局域网)[^<]{0,40}网关密钥[^<]{0,40}手动重新配置/.test(body),
    '55 文案明示明文备份恢复后 LAN 与网关密钥需手动重新配置');
}
{
  const ctx = loadFns(m12, ['isCatastrophicShellCmd', 'isDestructiveCode']);
  for (const c of ['rm file.txt', 'unlink file.txt', 'truncate -s 0 a.log', 'echo x > a.txt', 'tee a.txt'])
    assert.equal(ctx.isCatastrophicShellCmd(c), true, `56 shell ${c}`);
  assert.equal(ctx.isCatastrophicShellCmd('echo x >> a.txt'), false, '56 append not destructive');
  for (const c of ['open(p,"w").write(x)', 'Path(p).write_text(x)', 'fs.writeFileSync(p,x)', 'os.truncate(p,0)'])
    assert.equal(ctx.isDestructiveCode(c), true, `56 code ${c}`);
  pass += 3;
}
has(m12, 'connectorHighRiskWrite', '57 connector high-risk writes force confirm');
has(m12, 'phone_capture_screen: 1', '58 screenshot provenance');
has(m12, 'shellOutputProvenance', '58 shell/code output provenance');
has(m13, '_hadAttachments = true', '58 image attachment provenance');
has(m13, 'historyProvenanceTaint', '58 cross-turn provenance');
has(m13, 'phoneControlApproved = false', '59 phone approval reset per turn');
ok(!extract(m17, 'saveGwCfg').includes('JSON.stringify(gwCfg)'), '60 gateway key not saved to localStorage');
has(m17, 'cred_gateway_key', '60 gateway key in encrypted store');
has(m00, 'scrubJournalSecrets', '60 journal secrets scrubbed');
has(m00, 'syncChatSessionsNow', '61 delete session synchronous prune');
has(m10, 'saveChatWsMemoriesNow', '61 memory clear synchronous');
{
  const seg = m12.slice(m12.indexOf('HIGH_PRIVILEGE_TOOL_NAMES'), m12.indexOf('HIGH_PRIVILEGE_TOOL_NAMES') + 600);
  has(seg, 'generate_image', '62 drawing default confirm');
  has(seg, 'save_memory', '62 write-memory default confirm');
}
has(m12, 'forceAddStation', '63 add_station key/sensitive headers force confirm');
has(m12, 'clearSessionAutoApproveCategory', '64 closing special toggle clears session auth');
has(m12, 'sessDrawRatio(s)', '65 tool drawing uses session ratio');
has(javaDb, 'scrubSoftDeleted', '66 soft-deleted plaintext scrubbed');
has(m10, 'mergeSessionsByUpdatedAt', '67 hydrate compares updatedAt');
has(m09, 'liveWsMemoriesForBackup', '68 backup uses live memories not shadow');
has(m11, '明文存档', '69 archive export plaintext disclosed');
has(m12, 'configureHeadersPrevalidate', '70 configure_headers prevalidates all');
has(m12, 'sessChatMode(targetSess)', '71 pause uses target session mode');
has(m10, 'saveChatWsMetaFailed', '72 meta write failure surfaced');

/* 73-87 gateway */
has(rustGw, 'app_locked_gateway', '73 gateway rejects forwarding while locked');
has(m09, "'lanTls'", '74 backup restore keeps LAN TLS');
has(m17, 'gwRuntime.allowLan', '75 UI uses runtime LAN state');
has(m17, 'await syncGatewayRoutesNow()', '76 reset/timeout await sync');
has(javaMain, '__jzOnNetworkChanged', '77 network/VPN change resyncs gateway');
ok(/r\.put\("allowPrivate", r\.optBoolean\("allowPrivate", false\)\s*\|\| WorkspaceKit\.isUserConfiguredStationUrl\(MainActivity\.this, apiBase\)\s*\|\| WorkspaceKit\.isVpnConfiguredStationAllowed\(MainActivity\.this, apiBase\)\)/.test(javaMain), '77 gateway allowPrivate native recheck (JS opt-in || configured || VPN-configured)');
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
