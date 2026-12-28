import fs from 'node:fs';
import assert from 'node:assert';
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m02 = read('../src/modules/02-views-render.js');
const m04 = read('../src/modules/04-checkin-engine.js');
let pass = 0, fail = 0; const pending = [];
const t = (n, f) => { pending.push((async () => { try { await f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, e.message); } })()); };
function extract(src, name) {
  let i = src.indexOf('function ' + name + '('); assert(i >= 0, name + ' missing');
  if (src.slice(Math.max(0, i - 6), i) === 'async ') i -= 6;
  let d = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') d++; if (src[k] === '}') { d--; if (!d) return src.slice(i, k + 1); } }
  throw new Error('unterminated ' + name);
}

/* ---------- 重登型：provider 文案不再写死 GitHub ---------- */
t('ckReloginProviderLabel 按 reloginMode', () => {
  const fn = new Function(extract(m01, 'isLinuxDoReloginMode') + extract(m01, 'isGithubReloginMode') + extract(m01, 'isReloginCk') + extract(m01, 'ckReloginProviderLabel') + ';return ckReloginProviderLabel;')();
  assert.equal(fn({ reloginMode: 'github' }), 'GitHub');
  assert.equal(fn({ reloginMode: 'linuxdo' }), 'Linux.do');
  assert.equal(fn({ reloginMode: 'password' }), '账号密码');
  assert.equal(fn({}), '第三方账号');
  assert.equal(fn({ id: 'agentrouter', webLogin: true, reloginCk: true }), 'GitHub', 'AgentRouter 内置重登未推断 GitHub');
  assert.equal(fn({ webLogin: true, reloginCk: true, hasPw: true }), '账号密码', '有密码材料未报账号密码');
  assert(!m04.includes("'重登 GitHub 签到'") && !m02.includes("'重登 GitHub 签到'"), '标签仍写死 GitHub');
  assert(!m04.includes('自动重登 GitHub，后台'), '检测文案仍写死 GitHub');
});

/* ---------- 执行顺序提示：重登型优先于直调接口（截图自相矛盾） ---------- */
t('ckModeHintText 重登型不报直调接口', () => {
  const fn = new Function(extract(m04, 'ckModeHintText') + ';return ckModeHintText;')();
  const h = fn(['api'], { relogin: true, provider: 'GitHub' });
  assert(/重登/.test(h) && !/直调接口签到（后台可执行）/.test(h), h);
  assert(/后台/.test(h) && /通知/.test(h), h);
  assert(/直调接口/.test(fn(['api'], {})), '非重登保持原提示');
});

/* ---------- 检测决策纯函数 ---------- */
t('ckReloginDetectDecision 分流', () => {
  const fn = new Function(extract(m04, 'ckReloginDetectDecision') + ';return ckReloginDetectDecision;')();
  const base = { live: true, hasWeb: true, blocked: false, hasMaterial: true, witnessToday: false, logFound: false, recentUnconfirmed: false, verifiedDiag: false };
  assert.equal(fn(base).action, 'live');
  assert.equal(fn({ ...base, witnessToday: true }).action, 'already-witness');
  assert.equal(fn({ ...base, logFound: true }).action, 'already-log');
  assert.equal(fn({ ...base, blocked: true }).action, 'blocked');
  assert.equal(fn({ ...base, hasWeb: false }).action, 'noweb');
  assert.equal(fn({ ...base, hasMaterial: false }).action, 'nomaterial');
  assert.equal(fn({ ...base, recentUnconfirmed: true }).action, 'recent-unconfirmed');
  // 非显式（保存后/批量）：不偷跑 OAuth；已实测不被覆盖；亲历已签直接绿
  assert.equal(fn({ ...base, live: false }).action, 'config-ready');
  assert.equal(fn({ ...base, live: false, verifiedDiag: true }).action, 'preserve-verified');
  assert.equal(fn({ ...base, live: false, witnessToday: true }).action, 'already-witness');
  // 已签证据优先于冷却/无材料：不重复 OAuth
  assert.equal(fn({ ...base, witnessToday: true, blocked: true, hasMaterial: false }).action, 'already-witness');
});

/* ---------- 结果→diag 映射：绿灯只给真证据 ---------- */
t('ckReloginDiagFromResult 映射', () => {
  const fn = new Function(extract(m04, 'ckReloginDiagFromResult') + ';return ckReloginDiagFromResult;')();
  const done = fn({ kind: 'done', reloginOk: true, text: '签到成功 +$1' }, 'GitHub');
  assert(done.ok && !done.unverifiedLive && done.mode === 'relogin' && /实测通过/.test(done.text), JSON.stringify(done));
  const already = fn({ kind: 'already', reloginOk: true, text: '重登回调已确认今日已签到（余额稍后同步）' }, 'Linux.do');
  assert(already.ok && !already.unverifiedLive && /已签/.test(already.text), JSON.stringify(already));
  const unc = fn({ kind: 'unconfirmed', reloginOk: true, text: '已重登，余额已读通但未见进账' }, 'GitHub');
  assert(unc.unverifiedLive && unc.reloginOk && /未核实/.test(unc.text) && /不重复/.test(unc.text), JSON.stringify(unc));
  const man = fn({ kind: 'manual', text: '需重登 · 自动重登冷却中' }, 'GitHub');
  assert(!man.ok && /冷却/.test(man.text), JSON.stringify(man));
});

/* ---------- testCheckinTriggerOne 集成（桩） ---------- */
function triggerHarness(over) {
  const calls = { live: 0, log: 0 };
  const g = Object.assign({
    isCheckinDisabled: () => false,
    getCred: () => ({}),
    hasAnyAuth: () => false,
    isReloginCk: () => true,
    hasWebLogin: () => true,
    reloginBlockedNow: () => false,
    ckReloginCooldownText: () => '自动重登冷却中 · 10 分钟后自动重试',
    checkinToday: () => false,
    stationTodayStr: () => '2026-12-25',
    verifyReloginCheckinLog: async () => { calls.log++; return { found: false }; },
    recordCkIncome: () => {}, markCheckinDone: () => {}, saveStations: () => {},
    getOAuthCookieStatus: () => ({ github: true, githubSaved: true, linuxdo: false }),
    runReloginCheckinOnce: async () => { calls.live++; return { kind: 'done', reloginOk: true, text: '签到成功 +$1' }; },
    acctKeyOf: () => 'agentrouter', ckDiagLog: () => {},
    isVisitCk: () => false, hasCustomCheckinPage: () => false, normalizeCkAnchor: () => null,
  }, over || {});
  const names = Object.keys(g);
  const body = 'var _ckReloginDetectInFlight={};'
    + extract(m01, 'ckReloginProviderLabel')
    + extract(m04, 'ckReloginDetectDecision')
    + extract(m04, 'ckReloginDiagFromResult')
    + extract(m04, 'ckDiagVerified')
    + exOpt(m04, 'ckReloginUnconfirmedAtOf') + exOpt(m04, 'ckMarkReloginUnconfirmed') + exOpt(m04, 'ckReloginUnconfirmedRecent') + exOpt(m04, 'ckWriteTriggerDiag')
    + extract(m04, 'testReloginTrigger')
    + extract(m04, 'testCheckinTriggerOne')
    + ';return testCheckinTriggerOne;';
  const fn = new Function(...names, body)(...names.map((n) => g[n]));
  return { fn, calls };
}
const exOpt = (src, name) => src.includes('function ' + name + '(') ? extract(src, name) : '';
const stBase = () => ({ id: 'agentrouter', name: 'AgentRouter', type: 'newapi', webLogin: true, reloginCk: true, reloginMode: 'github' });

t('显式检测真跑重登链（无会话但有 OAuth 快照也不报未登录）', async () => {
  const { fn, calls } = triggerHarness();
  const d = await fn(stBase(), null, false, { liveRelogin: true });
  assert.equal(calls.live, 1, '未真跑 runReloginCheckinOnce');
  assert(d.ok && !d.unverifiedLive && /实测通过/.test(d.text), JSON.stringify(d));
});
t('非显式检测不偷跑 OAuth，文案明说点检测实测', async () => {
  const { fn, calls } = triggerHarness();
  const d = await fn(stBase(), null, true);
  assert.equal(calls.live, 0);
  assert(d.unverifiedLive && /尚未实测/.test(d.text) && /检测/.test(d.text), JSON.stringify(d));
});
t('非显式检测不覆盖已实测绿灯', async () => {
  const { fn, calls } = triggerHarness();
  const st = stBase();
  st.ckTriggerDiag = { ok: true, kind: 'ok', mode: 'relogin', text: '实测通过 · 重登签到成功', at: Date.now() };
  const d = await fn(st, null, true);
  assert.equal(calls.live, 0);
  assert.equal(d.at, st.ckTriggerDiag.at); assert(!d.unverifiedLive);
});
t('今日亲历已签：显式检测只核证据不重复 OAuth', async () => {
  const { fn, calls } = triggerHarness({ checkinToday: () => true });
  const st = stBase(); st.ckWitnessDay = '2026-12-25';
  const d = await fn(st, null, false, { liveRelogin: true });
  assert.equal(calls.live, 0);
  assert(d.ok && !d.unverifiedLive && /未重复重登/.test(d.text), JSON.stringify(d));
});
t('流水已签：显式检测不重复 OAuth', async () => {
  const { fn, calls } = triggerHarness({ hasAnyAuth: () => true, verifyReloginCheckinLog: async () => ({ found: true, amount: 1 }) });
  const d = await fn(stBase(), null, false, { liveRelogin: true });
  assert.equal(calls.live, 0);
  assert(d.ok && !d.unverifiedLive && /流水/.test(d.text), JSON.stringify(d));
});
t('冷却中显式检测不撞限流', async () => {
  const { fn, calls } = triggerHarness({ reloginBlockedNow: () => true });
  const d = await fn(stBase(), null, false, { liveRelogin: true });
  assert.equal(calls.live, 0);
  assert(!d.ok && d.kind === 'blocked' && /冷却/.test(d.text), JSON.stringify(d));
});
t('无登录材料明说先手动登录一次', async () => {
  const { fn, calls } = triggerHarness({ getOAuthCookieStatus: () => ({ github: false, linuxdo: false }) });
  const d = await fn(stBase(), null, false, { liveRelogin: true });
  assert.equal(calls.live, 0);
  assert(!d.ok && /手动登录/.test(d.text), JSON.stringify(d));
});
t('未开启网页登录明说替代验法', async () => {
  const { fn, calls } = triggerHarness();
  const st = stBase(); st.webLogin = false;
  const d = await fn(st, null, false, { liveRelogin: true });
  assert.equal(calls.live, 0);
  assert(!d.ok && /网页登录/.test(d.text), JSON.stringify(d));
});
t('重复显式检测并发只跑一枪', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const { fn, calls } = triggerHarness({
    runReloginCheckinOnce: async () => { calls.live++; await gate; return { kind: 'already', reloginOk: true, text: '已签' }; },
  });
  const p1 = fn(stBase(), null, false, { liveRelogin: true });
  const p2 = fn(stBase(), null, false, { liveRelogin: true });
  release();
  const [d1, d2] = await Promise.all([p1, p2]);
  assert.equal(calls.live, 1, '并发重复 OAuth');
  assert(d1.ok && d2.ok);
});
t('调用方接线：弹窗/Hub单测显式 live，批量/保存不 live', () => {
  assert(/testCheckinTriggerOne\(st, overrideCfg, false, \{ liveRelogin: true \}\)/.test(m04), '弹窗检测未传 liveRelogin');
  assert(/ckHubTestOne[\s\S]{0,1400}liveRelogin: true/.test(m04), 'Hub 单测未传 liveRelogin');
  assert(!/ckHubTestAllTriggers[\s\S]{0,2000}liveRelogin: true/.test(m04), '批量检测偷跑 OAuth');
  assert(/runReloginCheckinOnce\(st\)/.test(m04), 'autoCheckin 未复用共享重登链');
});

/* ---------- chat 站：页面型检测与执行一致 ---------- */
t('ckDryVerdict 自定义词变体绿灯注明未实点', () => {
  const fn = new Function(extract(m04, 'ckDryVerdict') + ';return ckDryVerdict;')();
  const v = fn({ triggerable: true, found: true, btnEnabled: true, btnDisabled: false, matchedBy: 'custom-variant', text: '领取额度' });
  assert(v.ok && /变体/.test(v.text) && /未实点/.test(v.text), JSON.stringify(v));
  /* 第二轮 Q 必修：禁用「已领取」可能是额度耗尽，不假标已签，须佐证；
     禁用「已签到」仍认已签。 */
  const a = fn({ triggerable: true, found: true, already: true, btnEnabled: false, btnDisabled: true, matchedBy: 'custom-variant', text: '已领取' });
  assert(!a.already && a.waitEnable, JSON.stringify(a));
  /* 第三轮 R1：dry 只认结构 strongAlready，文本层不覆盖显式 false。 */
  const b = fn({ triggerable: true, found: true, already: true, strongAlready: true, btnEnabled: false, btnDisabled: true, matchedBy: 'custom-variant', text: '已签到' });
  assert(b.ok && b.already && /已签/.test(b.text), JSON.stringify(b));
  const b2 = fn({ triggerable: true, found: true, already: true, strongAlready: false, btnEnabled: false, btnDisabled: true, matchedBy: 'custom-variant', text: '今日已签到' });
  assert(!b2.already, JSON.stringify(b2));
});
t('ckDisplayPath 脱敏 user_ 参数', () => {
  const fn = new Function(extract(m04, 'ckDisplayPath') + ';return ckDisplayPath;')();
  const p = fn('https://ai.chatflowsai.com/checkin/?user_id=secret123&token=abc');
  assert.equal(p, '/checkin/');
  assert(!/secret|token/.test(p));
  assert(!/已设 · ' \+ st\.ckPage/.test(m02), '详情标签仍明文 ckPage 参数');
});
t('dryProbe needRegion 重试一次后绿灯', async () => {
  let n = 0;
  const g = {
    hasWebAct: () => true,
    prepareAccountWebRequest: async () => true,
    buildCkHint: () => ({ text: '领取', dry: 1 }),
    withOriginWebLock: async (o, f) => f(),
    switchNativeAcctSession: () => {}, syncAcctWebStorage: async () => {},
    getCred: () => ({}), siteOrigin: () => 'https://ai.chatflowsai.com',
    sleepMs: async () => {},
    webActNative: async () => {
      n++;
      if (n === 1) return { needRegion: true, text: "没找到『领取』" };
      return { triggerable: true, found: true, btnEnabled: true, btnDisabled: false, matchedBy: 'custom-variant', text: '领取额度' };
    },
  };
  const names = Object.keys(g);
  const body = extract(m04, 'ckDisplayPath') + extract(m04, 'ckDryVerdict') + extract(m04, 'dryProbeCheckinPage') + ';return dryProbeCheckinPage;';
  const fn = new Function(...names, body)(...names.map((x) => g[x]));
  const v = await fn({ name: 'chat' }, 'https://ai.chatflowsai.com/checkin/?user_id=x', '', '领取', [], null);
  assert.equal(n, 2, 'dry 未重试');
  assert(v.ok && /领取额度/.test(v.text), JSON.stringify(v));
});
t('执行成功后橙 diag 同步绿灯（markCheckinDone 覆盖 unverified）', () => {
  const g = {
    isCheckinDisabled: () => false, ckClearSubmitGuard: () => {},
    stationTodayStr: () => '2026-12-25', clearStaleCkBatchEntry: () => {},
  };
  const names = Object.keys(g);
  const fn = new Function(...names, extract(m01, 'markCheckinDone') + ';return markCheckinDone;')(...names.map((x) => g[x]));
  const st = { ckTriggerDiag: { ok: true, unverifiedLive: true, text: '配置就绪未实测', at: 1 } };
  fn(st);
  assert(st.ckTriggerDiag.ok && !st.ckTriggerDiag.unverifiedLive, JSON.stringify(st.ckTriggerDiag));
  const st2 = { ckTriggerDiag: { ok: false, kind: 'needregion', text: "没找到『领取』", at: 1 } };
  fn(st2);
  assert(st2.ckTriggerDiag.ok && !st2.ckTriggerDiag.unverifiedLive);
});

t('ckOverrideMatchesSaved 弹窗回填不变视为未改配置', () => {
  const fn = new Function(extract(m04, 'ckOverrideMatchesSaved') + ';return ckOverrideMatchesSaved;')();
  const st = { ckPage: '/checkin/?user_id=x', ckBtnText: '领取' };
  const ov = { url: 'https://ai.chatflowsai.com/checkin/?user_id=x', sel: '', text: '领取', steps: [], anchor: null, api: '', relogin: false, visitCk: false, visible: false, disabled: false };
  assert.equal(fn(st, ov, 'https://ai.chatflowsai.com/checkin/?user_id=x', false, false), true);
  assert.equal(fn(st, { ...ov, text: '签到' }, 'https://ai.chatflowsai.com/checkin/?user_id=x', false, false), false);
  assert.equal(fn(st, null, '', false, false), true);
});

/* ---------- 第二轮 P1/Q：未核实守卫独立字段 ---------- */
t('P1 批量 config-ready 冲掉 diag 后未核实守卫仍防重复 OAuth', async () => {
  const { fn, calls } = triggerHarness();
  const st = stBase();
  const guardAt = Date.now() - 5 * 60 * 1000;
  st.ckReloginUnconfirmedAt = guardAt;
  st.ckTriggerDiag = { ok: true, kind: 'unconfirmed', mode: 'relogin', unverifiedLive: true, reloginOk: true, text: '进账未核实', at: guardAt };
  // 批量/保存非显式检测：返回 config-ready 并按批量写口落 diag
  const batchDiag = await fn(st, null, true);
  const write = new Function(extract(m04, 'ckDiagVerified') + extract(m04, 'ckWriteTriggerDiag') + ';return ckWriteTriggerDiag;')();
  write(st, batchDiag);
  assert.equal(st.ckReloginUnconfirmedAt, guardAt, '批量写 diag 冲掉独立守卫字段');
  // 冷却 diag 同样冲写一遍
  write(st, { ok: false, kind: 'blocked', mode: 'relogin', text: '冷却中', at: Date.now() });
  assert.equal(st.ckReloginUnconfirmedAt, guardAt, '冷却 diag 冲掉守卫');
  const d = await fn(st, null, false, { liveRelogin: true });
  assert.equal(calls.live, 0, '守卫被冲后重复 OAuth');
  assert(d.unverifiedLive && d.reloginOk && /未核实/.test(d.text), JSON.stringify(d));
  assert.equal(d.at, guardAt, 'recent-unconfirmed 不许刷新守卫窗口起点');
});
t('P1 ckWriteTriggerDiag：unverified/冷却不降级已实测绿，鲜失败可覆盖', () => {
  const write = new Function('ckDiagStale', extract(m04, 'ckDiagVerified') + extract(m04, 'ckWriteTriggerDiag') + ';return ckWriteTriggerDiag;')(() => false);
  const greenAt = Date.now();
  const green = { ok: true, kind: 'ok', mode: 'relogin', text: '实测通过', at: greenAt };
  const st = { ckTriggerDiag: green, ckReloginUnconfirmedAt: 999 };
  write(st, { ok: true, kind: 'ok', mode: 'relogin', unverifiedLive: true, text: '配置就绪尚未实测', at: greenAt + 1 });
  assert.equal(st.ckTriggerDiag.at, greenAt, 'config-ready 覆盖已实测绿');
  write(st, { ok: false, kind: 'blocked', mode: 'relogin', text: '冷却中', at: greenAt + 2 });
  assert.equal(st.ckTriggerDiag.at, greenAt, '冷却 diag 覆盖已实测绿');
  assert.equal(st.ckReloginUnconfirmedAt, 999);
  write(st, { ok: false, kind: 'fail', mode: 'relogin', text: '实测未通过', at: greenAt + 3 });
  assert.equal(st.ckTriggerDiag.at, greenAt + 3, '显式鲜失败应覆盖旧绿');
  // 守卫字段进账号字段表（多账号隔离/落盘）
  assert(/ACCT_FIELDS[\s\S]{0,400}ckReloginUnconfirmedAt/.test(m01), '守卫字段未进 ACCT_FIELDS');
  // 所有 diag 写点走统一写口或明确保留（源码全表）
  for (const site of ['autoVerifyCkTrigger', 'ckHubTestAllTriggers', 'checkAllCheckinStatus']) {
    const seg = m04.slice(m04.indexOf('function ' + site), m04.indexOf('function ' + site) + 3500);
    assert(seg.includes('ckWriteTriggerDiag'), site + ' 未走 ckWriteTriggerDiag');
  }
});
t('Q① runReloginCheckinOnce 中途已签（witness/流水）不重复 OAuth，重登成功算签到', async () => {
  const mk = (over) => {
    const calls = { oauth: 0, income: 0, mark: 0 };
    const g = Object.assign({
      ckIsAbortedNow: () => false,
      runWithReloginCkLock: async (f) => f(),
      getCred: () => ({ sessionOk: true }), hasSessionCred: () => true,
      refreshStation: async () => {}, readLiveBal: () => 10,
      saveNativeAcctSession: () => {}, saveNativeAcctLsSnapshot: () => {},
      withOriginWebLock: async (o, f) => f(), siteOrigin: () => 'https://agentrouter.org',
      prepareCleanRelogin: async () => {}, hasWebLoginPw: () => false,
      pwReloginStation: async () => { calls.oauth++; return { ok: true }; },
      autoReloginStation: async () => { calls.oauth++; return { ok: true }; },
      ckRollbackReloginSession: async () => {},
      ckVerifyReloginEvidence: async () => ({ credited: false, rr: 'ok' }),
      ckReloginEvidenceText: () => '已重登但未见进账',
      verifyReloginCheckinLog: async () => ({ found: false }),
      checkinToday: () => false, stationTodayStr: () => '2026-12-25',
      recordCkIncome: () => { calls.income++; },
      markCheckinDone: (st) => { calls.mark++; delete st.ckReloginUnconfirmedAt; },
      saveStations: () => {}, fmtMoneyDelta: (st, n) => '+$' + n,
    }, over || {});
    const names = Object.keys(g);
    const body = exOpt(m04, 'ckMarkReloginUnconfirmed') + extract(m04, 'runReloginCheckinOnce') + ';return runReloginCheckinOnce;';
    return { fn: new Function(...names, body)(...names.map((n) => g[n])), calls };
  };
  let h = mk({ checkinToday: () => true });
  let st = { id: 'agentrouter', ckWitnessDay: '2026-12-25' };
  let r = await h.fn(st);
  assert.equal(h.calls.oauth, 0, 'witness 已签仍重复 OAuth');
  assert(r.kind === 'already' && r.noRelogin, JSON.stringify(r));
  h = mk({ verifyReloginCheckinLog: async () => ({ found: true, amount: 2 }) });
  st = { id: 'agentrouter' };
  r = await h.fn(st);
  assert.equal(h.calls.oauth, 0, '流水已签仍重复 OAuth 发额度');
  assert(r.kind === 'already' && r.noRelogin && h.calls.income === 1 && h.calls.mark === 1, JSON.stringify(r));
  assert(st.ckWitnessDay === '2026-12-25');
  h = mk();
  st = { id: 'agentrouter' };
  r = await h.fn(st);
  assert.equal(h.calls.oauth, 1);
  assert(r.kind === 'done' && r.reloginOk && st.ckWitnessDay === '2026-12-25' && !st.ckReloginUnconfirmedAt, '登录算签到：真重登成功即 done（2026-12-26 哥哥定）');
  // 正式签到非 force 同样认守卫（不只检测）
  assert(/!force && ckReloginUnconfirmedRecent\(st\)[\s\S]{0,900}runReloginCheckinOnce\(st, opts\)/.test(m04), 'autoCheckin 未在重登前核未核实守卫');
});
t('P2 witness 文案不冒称亲历重登/执行核实', async () => {
  assert(!m04.includes('本机亲历重登核实'), 'witness 文案仍冒称亲历重登');
  const { fn } = triggerHarness({ checkinToday: () => true });
  const st = stBase(); st.ckWitnessDay = '2026-12-25';
  const d = await fn(st, null, false, { liveRelogin: true });
  assert(/未重复重登/.test(d.text) && !/亲历/.test(d.text), d.text);
});
t('P2 markCheckinDone mode 归一 + 手动标记文案 + 清守卫', () => {
  const g = {
    isCheckinDisabled: () => false, ckClearSubmitGuard: () => {},
    stationTodayStr: () => '2026-12-25', clearStaleCkBatchEntry: () => {},
    isReloginCk: (st) => !!st.reloginCk,
  };
  const names = Object.keys(g);
  const fn = new Function(...names, extract(m01, 'markCheckinDone') + ';return markCheckinDone;')(...names.map((x) => g[x]));
  const st = { reloginCk: true, ckReloginUnconfirmedAt: 123, ckTriggerDiag: { ok: true, kind: 'disabled', mode: 'none', unverifiedLive: true, text: 'x', at: 1 } };
  fn(st);
  assert.equal(st.ckTriggerDiag.mode, 'relogin', 'mode none 未归一到重登型');
  assert(!st.ckReloginUnconfirmedAt, '已核实未清未核实守卫');
  const st2 = { ckTriggerDiag: { ok: false, kind: 'fail', mode: 'page', text: 'x', at: 1 } };
  fn(st2, { manual: true });
  assert(/手动标记/.test(st2.ckTriggerDiag.text) && !/执行已核实/.test(st2.ckTriggerDiag.text), st2.ckTriggerDiag.text);
});
t('P2 禁用变体文案带实际按钮文字且不只归因安全验证', () => {
  const fn = new Function(extract(m04, 'ckDryVerdict') + ';return ckDryVerdict;')();
  const v = fn({ triggerable: false, found: true, btnDisabled: true, matchedBy: 'custom-variant', text: '领取额度' });
  assert(v && !v.ok && /领取额度/.test(v.text), JSON.stringify(v));
  assert(/已签|未到|不可点/.test(v.text), v.text);
});
t('Q③ config-ready 统计消费：不计可触发/异常，工具页绿条认 unverified', () => {
  const g = {
    stations: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    syncActiveToAccount: () => {}, isCheckinDisabled: () => false,
    ensureAccounts: (st) => [st._a], ckBatchEligible: () => true,
    acctDisplayName: (st) => st.id,
  };
  g.stations[0]._a = { ckTriggerDiag: { ok: true, unverifiedLive: true, at: 1 } };
  g.stations[1]._a = { ckTriggerDiag: { ok: true, at: 1 } };
  g.stations[2]._a = { ckTriggerDiag: { ok: false, kind: 'fail', at: 1 } };
  const names = Object.keys(g);
  const fn = new Function(...names, extract(m01, 'aggregateCheckinTriggerMetrics') + ';return aggregateCheckinTriggerMetrics;')(...names.map((n) => g[n]));
  const m = fn();
  assert(m.ok === 1 && m.unverified === 1 && m.bad === 1 && m.total === 3, JSON.stringify(m));
  assert(/ckStatFill[\s\S]{0,220}!trig\.unverified/.test(m02), '工具页签到状态绿条未认 unverified');
});
t('P1 ckOverrideMatchesSaved 逐字段全等：清空 URL/步骤/锚点即已改', () => {
  const fn = new Function(extract(m04, 'ckOverrideMatchesSaved') + ';return ckOverrideMatchesSaved;')();
  const savedUrl = 'https://ai.chatflowsai.com/checkin/?user_id=x';
  const st = { ckPage: '/checkin/?user_id=x', ckBtnText: '领取', ckSteps: [{ sel: '', text: '签到中心' }], ckBtnAnchor: { kw: '领取', ctx: '每日福利' }, ckDelaySec: 5 };
  const ov = { url: savedUrl, sel: '', text: '领取', steps: [{ sel: '', text: '签到中心' }], anchor: { kw: '领取', ctx: '每日福利' }, api: '', relogin: false, visitCk: false, visible: false, delaySec: 5, disabled: false };
  assert.equal(fn(st, ov, savedUrl, false, false), true, '全等（含步骤/锚点）应判未改');
  assert.equal(fn(st, { ...ov, url: '' }, savedUrl, false, false), false, '清空 URL 误判未改→假绿');
  assert.equal(fn(st, { ...ov, steps: [] }, savedUrl, false, false), false, '清空步骤误判未改→假绿');
  assert.equal(fn(st, { ...ov, anchor: null }, savedUrl, false, false), false, '清空锚点误判未改→假绿');
  assert.equal(fn(st, { ...ov, steps: [{ sel: '', text: '别的' }] }, savedUrl, false, false), false);
  assert.equal(fn(st, { ...ov, anchor: { kw: '别的', ctx: '每日福利' } }, savedUrl, false, false), false);
  assert.equal(fn(st, { ...ov, delaySec: 0 }, savedUrl, false, false), false, '清空等待误判未改');
  assert.equal(fn(st, { ...ov, text: '' }, savedUrl, false, false), false, '清空按钮词误判未改');
  assert.equal(fn(st, { ...ov, api: 'https://ai.chatflowsai.com/api/ck' }, savedUrl, false, false), false);
});


/* ---------- 第三轮 P1：弹窗 testCkCfgTrigger 构造 overrideCfg 比已存值 ----------
   此前构造条件只看新值非空（ovUrl||ovSel||ovTxt）：清空唯一配置字段时
   overrideCfg=null，testCheckinTriggerOne 拿已存配置判未改，今日已签
   短路假绿。调用方级用例：真跑 testCkCfgTrigger 捕获传给检测的 override。 */
function ckCfgCallerHarness(st, fields) {
  const captured = { override: 'UNSET', opts: null };
  const els = {};
  for (const [id, v] of Object.entries(fields)) els[id] = v;
  const g = {
    ckCfgId: st.id, ckTriggerBusy: false, ckCfgStepsOrigStr: fields.__stepsOrig || '',
    byId: () => st,
    document: { getElementById: (id) => els[id] || { value: '', checked: false } },
    mergeCkStepsEdit: (saved, raw, orig) => (raw === orig ? (saved || []) : []),
    normalizeCkPageInput: (raw) => raw,
    siteOrigin: () => 'https://ai.chatflowsai.com',
    sub2CkPageUrl: (s) => (s.ckPage ? (/^https?:\/\//i.test(s.ckPage) ? s.ckPage : 'https://ai.chatflowsai.com' + s.ckPage) : ''),
    isCssSelectorToken: (v) => /^[.#\[]/.test(v),
    normalizeCkAnchor: (a) => (a && (a.kw || a.ctx || a.pos) ? a : null),
    upHttps: (u) => u,
    isReloginCk: () => false, isVisitCk: () => false, isCheckinDisabled: () => false,
    renderCkCfgTestBox: () => {},
    testCheckinTriggerOne: async (s, ov, trig, opts) => { captured.override = ov; captured.opts = opts; return { ok: false, kind: 'needregion', text: '探针结果' }; },
    ckWriteTriggerDiag: () => {}, saveStations: () => {}, syncCkTriggerViews: () => {},
  };
  const names = Object.keys(g);
  const fn = new Function(...names, extract(m04, 'testCkCfgTrigger') + ';return testCkCfgTrigger;')(...names.map((n) => g[n]));
  return { fn, captured };
}
const ckCfgFields = (over) => Object.assign({
  ckCfgUrl: { value: '' }, ckCfgBtn: { value: '' }, ckCfgSteps: { value: '' },
  ckCfgKw: { value: '' }, ckCfgApi: { value: '' },
  ckCfgRelogin: { checked: false }, ckCfgVisit: { checked: false },
  ckCfgVisible: { checked: false }, ckCfgDelaySec: { value: '' },
  ckCfgEnabled: { checked: true },
}, over || {});

t('P1调用方 清空唯一 URL/按钮词/选择器都构造 override（不许 null 假绿）', async () => {
  // 唯一配置=URL，弹窗清空
  let st = { id: 'chat', ckPage: '/checkin/?user_id=x' };
  let h = ckCfgCallerHarness(st, ckCfgFields());
  await h.fn();
  assert(h.captured.override && h.captured.override.url === '', '清空唯一 URL 时 overrideCfg=null→今日已签假绿: ' + JSON.stringify(h.captured.override));
  // 唯一配置=按钮词，弹窗清空
  st = { id: 'chat', ckBtnText: '领取' };
  h = ckCfgCallerHarness(st, ckCfgFields());
  await h.fn();
  assert(h.captured.override && h.captured.override.text === '', '清空唯一按钮词时 overrideCfg=null: ' + JSON.stringify(h.captured.override));
  // 唯一配置=选择器，弹窗清空
  st = { id: 'chat', ckBtnSelector: '.ck-btn' };
  h = ckCfgCallerHarness(st, ckCfgFields());
  await h.fn();
  assert(h.captured.override && h.captured.override.sel === '', '清空唯一选择器时 overrideCfg=null: ' + JSON.stringify(h.captured.override));
  // 未改回填仍 null（保留已签短路/已签同步语义，不无条件构造）
  st = { id: 'chat', ckPage: '/checkin/?user_id=x' };
  h = ckCfgCallerHarness(st, ckCfgFields({ ckCfgUrl: { value: 'https://ai.chatflowsai.com/checkin/?user_id=x' } }));
  await h.fn();
  assert.equal(h.captured.override, null, 'URL 未改应 null（按已存配置检测）');
  st = { id: 'chat', ckBtnText: '领取' };
  h = ckCfgCallerHarness(st, ckCfgFields({ ckCfgBtn: { value: '领取' } }));
  await h.fn();
  assert.equal(h.captured.override, null, '按钮词未改应 null');
  st = { id: 'chat', ckBtnSelector: '.ck-btn', ckBtnText: '领取' };
  h = ckCfgCallerHarness(st, ckCfgFields({ ckCfgBtn: { value: '.ck-btn' } }));
  await h.fn();
  assert.equal(h.captured.override, null, '选择器+按钮词未改应 null');
});

t('P1调用方 清空唯一 URL 后今日已签不短路假绿、照常真探', async () => {
  const st = { id: 'chat', ckPage: '/checkin/?user_id=x' };
  const h = ckCfgCallerHarness(st, ckCfgFields());
  await h.fn();
  let dry = 0;
  const g = {
    isCheckinDisabled: () => false, getCred: () => ({}), hasAnyAuth: () => true,
    isReloginCk: () => false, isVisitCk: () => false,
    hasCustomCheckinPage: (s) => !!s.ckPage,
    normalizeCkAnchor: () => null,
    sub2CkPageUrl: (s) => 'https://ai.chatflowsai.com' + s.ckPage,
    checkinToday: () => true, stationTodayStr: () => '2026-12-25',
    ckPageUrlResolved: async () => 'https://ai.chatflowsai.com/checkin/',
    dryProbeCheckinPage: async () => { dry++; return { ok: false, kind: 'needregion', mode: 'page', text: "没找到『领取』（检测未实点）", at: Date.now() }; },
    ckConfirmAlreadyByLog: async () => null, markCheckinDone: () => {}, markCheckinWired: () => {}, saveStations: () => {},
  };
  const names = Object.keys(g);
  const body = extract(m04, 'ckOverrideMatchesSaved') + extract(m04, 'testCheckinTriggerOne') + ';return testCheckinTriggerOne;';
  const fn = new Function(...names, body)(...names.map((n) => g[n]));
  const d = await fn(st, h.captured.override, false, { liveRelogin: true });
  assert.equal(dry, 1, '清空配置后未真探，今日已签短路盖住新配置');
  assert(!d.already && !/检测未重复执行/.test(d.text), '清空配置仍报今日已签假绿: ' + JSON.stringify(d));
});

/* ---------- 第三轮 P2：正式签到守卫未来戳上限 ----------
   检测侧 recentUnconfirmed 有未来 30 分钟上限，正式签到侧此前只有
   (now-guardAt)<30m：守卫戳被写到远未来（时钟回拨/坏数据）时负差恒
   小于 30m，正式签到被无限期只查流水。统一 ckReloginUnconfirmedRecent。 */
t('P2 未核实守卫 recent 判定：远未来戳失效，检测/正式签到共用', () => {
  const fn = new Function(extract(m04, 'ckReloginUnconfirmedAtOf') + extract(m04, 'ckReloginUnconfirmedRecent') + ';return ckReloginUnconfirmedRecent;')();
  const now = 1766620800000;
  assert.equal(fn({ ckReloginUnconfirmedAt: now - 5 * 60 * 1000 }, now), true, '5 分钟前应守卫');
  assert.equal(fn({ ckReloginUnconfirmedAt: now - 31 * 60 * 1000 }, now), false, '31 分钟前应过期');
  assert.equal(fn({ ckReloginUnconfirmedAt: now + 5 * 60 * 1000 }, now), true, '小幅时钟偏差未来戳仍守卫（与检测侧原口径一致）');
  assert.equal(fn({ ckReloginUnconfirmedAt: now + 31 * 60 * 1000 }, now), false, '未来超 30 分钟应失效');
  assert.equal(fn({ ckReloginUnconfirmedAt: now + 365 * 24 * 3600 * 1000 }, now), false, '远未来戳不许无限期挡正式签到');
  assert.equal(fn({}, now), false);
  assert.equal(fn({ ckTriggerDiag: { mode: 'relogin', reloginOk: true, unverifiedLive: true, at: now + 365 * 24 * 3600 * 1000 } }, now), false, '旧 diag 远未来戳同样失效');
  // 两处消费点都走统一判定，不留裸 (now-guardAt) 写法
  assert(!/\(Date\.now\(\) - _guardAt\) < 30 \* 60 \* 1000/.test(m04), '正式签到守卫仍无未来戳上限');
  const formal = m04.slice(m04.indexOf('async function autoCheckinInner'), m04.indexOf('async function autoCheckinInner') + 4000);
  assert(formal.includes('ckReloginUnconfirmedRecent(st)'), '正式签到未走统一守卫判定');
  const detect = m04.slice(m04.indexOf('async function testReloginTrigger'), m04.indexOf('async function testReloginTrigger') + 1500);
  assert(detect.includes('ckReloginUnconfirmedRecent(st)'), '检测侧未走统一守卫判定');
});

await Promise.all(pending);
console.log(`TOTAL pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
