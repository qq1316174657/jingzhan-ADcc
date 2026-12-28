import fs from 'node:fs';
import assert from 'node:assert';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m02 = read('../src/modules/02-views-render.js');
const m04 = read('../src/modules/04-checkin-engine.js');
const m20 = read('../src/modules/20-checkin-plugins.js');

let pass = 0, fail = 0;
const pending = [];
const t = (name, fn) => {
  pending.push((async () => {
    try { await fn(); pass++; console.log('PASS', name); }
    catch (e) { fail++; console.log('FAIL', name, e && e.message ? e.message : e); }
  })());
};

function extract(src, name) {
  const sig = src.indexOf('async function ' + name + '(');
  const idx = sig >= 0 ? sig : src.indexOf('function ' + name + '(');
  assert(idx >= 0, name + ' missing');
  let d = 0;
  const start = src.indexOf('{', idx);
  for (let k = start; k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}') {
      d--;
      if (d === 0) return src.slice(idx, k + 1);
    }
  }
  throw new Error('unterminated ' + name);
}

// 1. withWebActSlot 180s 有界队列超时 + 幂等 _rel 释放（成功/reject/同步抛错均不死锁）
t('Q1 withWebActSlot 有界排队超时与单次释放', async () => {
  const seg = m04.slice(m04.indexOf('var WEB_ACT_JS_MAX = 4;'), m04.indexOf('function webActNativeRaw'));
  assert(/WEB_ACT_QUEUE_WAIT_MAX_MS\s*=\s*180000/.test(seg), '180s 队列上限常量缺失');
  const factory = new Function(seg + '; return { withWebActSlot, cancelQueuedWebActSlots, getActive: () => _webActActive, getWaitLen: () => _webActWaiters.length };');
  const gate = factory();

  // 占满 4 槽
  const blockers = [];
  const running = [];
  for (let i = 0; i < 4; i++) {
    running.push(gate.withWebActSlot(() => new Promise(res => blockers.push(res))));
  }
  assert.equal(gate.getActive(), 4, '4 槽应满');

  // 第 5 个排队超时返回 queue_timeout + notSubmitted + preClick
  const qRes = await gate.withWebActSlot(async () => ({ ok: true }), { waitTimeoutMs: 30 });
  assert.equal(qRes.timeout, true);
  assert.equal(qRes.queued, true);
  assert.equal(qRes.notSubmitted, true);
  assert.equal(qRes.preClick, true);
  assert.equal(qRes.error, 'queue_timeout');
  assert.equal(gate.getWaitLen(), 0, '超时项已从排队列表移除');

  // 释放全部 4 槽后测试同步抛错与异步 reject 均能释放槽位
  blockers.forEach(r => r({ ok: true }));
  await Promise.all(running);
  assert.equal(gate.getActive(), 0, '释放后 active 归零');

  let threwSync = false;
  try { await gate.withWebActSlot(() => { throw new Error('boom-sync'); }); } catch { threwSync = true; }
  assert.equal(threwSync, true);
  assert.equal(gate.getActive(), 0, '同步抛错后 active 归零');

  let threwAsync = false;
  try { await gate.withWebActSlot(async () => { throw new Error('boom-async'); }); } catch { threwAsync = true; }
  assert.equal(threwAsync, true);
  assert.equal(gate.getActive(), 0, '异步 reject 后 active 归零');
});

// 2. 出队清 180s 计时，与内层 70s freezeAwareTimeout 不嵌套
t('Q2 180s 排队计时出队即清，与内层 70s 不嵌套', () => {
  const seg = m04.slice(m04.indexOf('var WEB_ACT_JS_MAX = 4;'), m04.indexOf('function webActNative('));
  assert(/if \(w\.clearWait\) w\.clearWait\(\);/.test(seg), '出队未清排队 timer');
  assert(/entry\.clearWait\(\);/.test(seg), 'run 入口未清排队 timer');
  assert(/freezeAwareTimeout\(/.test(seg) && /offscreenCancel/.test(seg), '内层 70s freezeAwareTimeout/offscreenCancel 缺失');
  assert(/queue\[_ \]timeout\|queue\[_ \]full/.test(m04), 'ckPageAct 未识别 queue_timeout 下划线');
});

// 3. tryFamilyApiCheckinOnly: Sub2 error/ambiguous/absent 及落守卫后异常绝不返回 null 回页面
t('Q3 接口异常与落守卫后 catch 绝不返回 null 回页面', async () => {
  const fnSrc = extract(m04, 'tryFamilyApiCheckinOnly');
  let guardTs = 0;
  const makeRunner = (stubs) => new Function('stubs', `
    const { ckIsAbortedNow, stationFamily, ckSubmitGuardTs, ckMarkSubmitted, ckClearSubmitGuard,
            ckGuardBlocks, sub2CkStatusA, sub2CkStatusB, sub2CkClaimA, sub2CkClaimB,
            ckCreditedTail, ckAmbigText, markCheckinDone, saveStations, diagSwallow } = stubs;
    return (${fnSrc});
  `)(stubs);

  // 3a: Sub2 claim 返回 WAF error -> unconfirmed submitted，不返回 null
  guardTs = 0;
  const runWaf = makeRunner({
    ckIsAbortedNow: () => false,
    stationFamily: () => 'sub2',
    ckSubmitGuardTs: () => guardTs,
    ckMarkSubmitted: () => { guardTs = Date.now(); },
    ckClearSubmitGuard: () => { guardTs = 0; },
    ckGuardBlocks: () => false,
    sub2CkStatusA: async () => ({ enabled: true, claimed: false, canCheckIn: true }),
    sub2CkStatusB: async () => ({ absent: true }),
    sub2CkClaimA: async () => { guardTs = Date.now(); return { error: 'POST /api/v1/user/checkin · 人机盾拦截' }; },
    sub2CkClaimB: async () => ({ absent: true }),
    ckCreditedTail: async () => ({ kind: 'done' }),
    ckAmbigText: () => '人机盾',
    markCheckinDone: () => {},
    saveStations: () => {},
    diagSwallow: () => {},
  });
  const rWaf = await runWaf({ id: 's1' }, {}, 0, {});
  assert(rWaf && rWaf.kind === 'unconfirmed' && rWaf.submitted === true, 'Sub2 WAF error 必须返回 unconfirmed submitted');

  // 3b: POST 前落守卫后抛异常 -> catch 检守卫水位新落，返回 unconfirmed 绝不返回 null
  guardTs = 0;
  const runThrow = makeRunner({
    ckIsAbortedNow: () => false,
    stationFamily: () => 'sub2',
    ckSubmitGuardTs: () => guardTs,
    ckMarkSubmitted: () => { guardTs = Date.now(); },
    ckClearSubmitGuard: () => { guardTs = 0; },
    ckGuardBlocks: () => false,
    sub2CkStatusA: async () => ({ enabled: true, claimed: false, canCheckIn: true }),
    sub2CkStatusB: async () => ({ absent: true }),
    sub2CkClaimA: async () => { guardTs = Date.now() + 1; throw new Error('network reset'); },
    sub2CkClaimB: async () => ({ absent: true }),
    ckCreditedTail: async () => ({ kind: 'done' }),
    ckAmbigText: () => '异常',
    markCheckinDone: () => {},
    saveStations: () => {},
    diagSwallow: () => {},
  });
  const rThrow = await runThrow({ id: 's2' }, {}, 0, {});
  assert(rThrow && rThrow.kind === 'unconfirmed' && rThrow.submitted === true, '落守卫后抛错必须返 unconfirmed 不回页面');

  // 3c: 未落守卫（状态接口明确 !enabled）-> 返回 null 允许回页面
  guardTs = 0;
  const runDisabled = makeRunner({
    ckIsAbortedNow: () => false,
    stationFamily: () => 'sub2',
    ckSubmitGuardTs: () => guardTs,
    ckMarkSubmitted: () => { guardTs = Date.now(); },
    ckClearSubmitGuard: () => { guardTs = 0; },
    ckGuardBlocks: () => false,
    sub2CkStatusA: async () => ({ enabled: false, claimed: false }),
    sub2CkStatusB: async () => ({ absent: true }),
    sub2CkClaimA: async () => { throw new Error('should not call'); },
    sub2CkClaimB: async () => { throw new Error('should not call'); },
    ckCreditedTail: async () => ({ kind: 'done' }),
    ckAmbigText: () => '',
    markCheckinDone: () => {},
    saveStations: () => {},
    diagSwallow: () => {},
  });
  const rDis = await runDisabled({ id: 's3' }, {}, 0, {});
  assert.equal(rDis, null, '未启用且未落守卫应返 null 回页面');
});

// 4. 标准 API 家族接口优先与 ckNeedVisible / 手动页面保护
t('Q4 标准 API 家族自动接口优先，ckNeedVisible 与手动页面保持页面优先', () => {
  const code = [
    extract(m04, 'ckHasManualPageCfg'),
    extract(m04, 'ckEffectiveNeedVisible'),
    extract(m04, 'ckShouldAutoApiFirst'),
    extract(m04, 'ckModeOrder'),
  ].join('\n');
  const fns = new Function(`
    function normalizeCkAnchor(a) { return a || null; }
    function hasCkSteps(st) { return !!(st && Array.isArray(st.ckSteps) && st.ckSteps.length); }
    function stationFamily(st) { return st.adapterResolved || (st.type === 'webview' ? 'sub2' : 'newapi'); }
    ${code}
    return { ckShouldAutoApiFirst, ckModeOrder };
  `)();

  // 标准家族 + 站型包自动写入的 ckPage -> 自动接口优先
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'newapi', ckPage: '/checkin', pluginCkPage: '/checkin' }), true);
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'sub2', ckBtnText: '签到', ckBtnTextSrc: 'learned' }), true);
  // ckNeedVisible -> 保持页面优先
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'sub2', ckPage: '/checkin', pluginCkPage: '/checkin', ckNeedVisible: true }), false);
  // 用户手动配置页面 -> 保持页面优先
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'newapi', ckPage: '/my-custom-page' }), false);
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'newapi', ckBtnText: '立即签到', ckBtnTextSrc: 'manual' }), false);
  // 显式勾 ckApiFirst -> 接口优先
  assert.equal(fns.ckShouldAutoApiFirst({ adapterResolved: 'newapi', ckPage: '/my-custom-page', ckApiFirst: true }), true);
});

// 5. ckCreditedTail 明确正金额跳过余额复核 + liveFresh 120s
t('Q5 明确正金额跳过余额复核且基线窗 60s', async () => {
  const tailSrc = extract(m04, 'ckCreditedTail');
  let pollCount = 0;
  let recorded = 0;
  const tail = new Function('deps', `
    const { verifyBalanceCredited, recordCkIncome, markCheckinDone, saveStations, fmtMoneyDelta } = deps;
    return (${tailSrc});
  `)({
    verifyBalanceCredited: async () => { pollCount++; return { credited: false }; },
    recordCkIncome: (_st, amt) => { recorded = amt; },
    markCheckinDone: () => {},
    saveStations: () => {},
    fmtMoneyDelta: (_st, amt) => '+' + amt,
  });
  const res = await tail({ quotaPerUnit: 500000 }, 10, 'newapi', 1000000, { quotaAmt: true, explicit: true });
  assert.equal(res.kind, 'done');
  assert.equal(res.amtSrc, 'api');
  assert.equal(recorded, 2);
  assert.equal(pollCount, 0, '明确正金额不应触发 verifyBalanceCredited 轮询');
  assert(/Math\.abs\(now - at\) <= 60000/.test(m04), '04 基线窗应为 balanceAt 60s');
  assert(/ckBalFresh\(st\)/.test(m20), '20 基线应走 ckBalFresh');
});

// 6. syncCkUi 500ms 节流末帧 + 弹窗期间免总览 morph + 关弹窗补同步
t('Q6 syncCkUi 500ms 节流与开关弹窗时序', () => {
  const seg04 = m04.slice(m04.indexOf('var _ckUiRaf = null;'), m04.indexOf('function openCkModeSheet'));
  assert(/_CK_UI_THROTTLE_MS\s*=\s*500/.test(seg04), '缺 500ms 节流常量');
  assert(/_ckUiTimer/.test(seg04) && /_ckUiDirty/.test(seg04), '缺 trailing timer / dirty 标记');
  assert(/ovOpen[\s\S]*_ovDirty = true/.test(seg04), '弹窗打开期总览未标脏跳过');
  const closeFn = extract(m04, 'closeCkOverlay');
  assert(/clearTimeout\(_ckUiTimer\)/.test(closeFn) && /renderCkList\(true\)/.test(closeFn) && /refreshUiSync\(\)/.test(closeFn), 'closeCkOverlay 必须清 timer + flush + refreshUiSync');
  const openFn = extract(m04, 'openCkOverlay');
  assert(/renderCkList\(true\)/.test(openFn), 'openCkOverlay 必须 renderCkList(true) 读最新');
  const refSync = extract(m02, 'refreshUiSync');
  assert(/ckOverlay/.test(refSync) && /_ovDirty = true/.test(refSync), 'refreshUiSync 弹窗打开期应标脏跳过 morph');
});

await Promise.all(pending);
console.log(`q-ck-timeout: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
