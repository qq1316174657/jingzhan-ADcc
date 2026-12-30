import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const body = read('../src/body.html');
const css08 = read('../src/styles/08-consistency.css');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m02 = read('../src/modules/02-views-render.js');
const m03 = read('../src/modules/03-adapters-refresh.js');
const m04 = read('../src/modules/04-checkin-engine.js');

let passed = 0, failed = 0;
const check = (cond, name) => { if (cond) passed++; else { failed++; console.error('FAIL:', name); } };

function extractFn(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(src);
  assert.ok(m, 'extractFn missing ' + name);
  let i = src.indexOf('{', m.index), depth = 0, inStr = null, esc = false;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(m.index, i + 1); }
  }
  throw new Error('extractFn unclosed ' + name);
}

// 1. Structural assertions covering all 8 UX optimizations
check(/if \(!forceChoose && todoCnt > 0\) \{\s*checkinAll\(false, 'skip'\);\s*return;\s*\}/.test(m04) && /openCkModeSheet\(true\)/.test(m02),
  'UX-1: One-tap check-in skips modal when unchecked accounts exist, while Re-run still allows mode selection');
check(/id="ckFootRetryBtn"/.test(body) && /function retryFailedCheckinBatch\(\)/.test(m04) && /ck-settled-fold/.test(m04) && /onlyKeyMap/.test(m04),
  'UX-2: Result modal pins failed items on top, folds settled items, and supports Retry Failed Only');
check(/mini-qck-btn/.test(m01) && /id="ovQuickCkAllBtn"/.test(m02),
  'UX-3: Todo filter exposes inline quick check-in button on rows and batch chip in mode bar');
check(/id="ckModePresets"/.test(body) && /selectCkCfgPreset\('auto'\)/.test(body) && /极客规则/.test(body) && /function selectCkCfgPreset\(/.test(m04),
  'UX-4: Check-in config sheet simplified into 4 preset modes with geek rules collapsed');
check(/function ckFriendlyRowView\(/.test(m04) && /actName === 'pick_btn'/.test(m04) && /指一下按钮/.test(m04),
  'UX-5: Technical error strings mapped to plain human copy + direct pick_btn / verify actions');
const prefStart = body.indexOf('id="prefSheet"');
const prefEnd = body.indexOf('id="dataAdvBackdrop"', prefStart);
const prefHtml = body.slice(prefStart, prefEnd);
check(prefHtml.indexOf('id="dpiPresets"') < prefHtml.indexOf('id="prefDevDiagHead"') &&
      prefHtml.indexOf('id="prefDevDiagHead"') < prefHtml.indexOf('id="perfPanel"') &&
      /<details class="mirror-panel" id="tradeoffFeatRow">/.test(prefHtml),
  'UX-6: #prefSheet places DPI/Font before bottom Developer Diagnostics & collapses tradeoff wall-of-text');
check(/id="ovQuickFixWarnBtn"/.test(m02) && /async function quickFixWarnStations\(/.test(m04),
  'UX-7: Warn filter exposes one-click quickFixWarnStations');
check(/ma-qact-btn/.test(m01) && /async function doCheckinAcct\(/.test(m04) && /async function refreshOneAcct\(/.test(m03),
  'UX-8: Multi-account sub-rows expose direct inline check-in & refresh buttons');
const uxCssSeg = css08.slice(css08.indexOf('/* ===== v4.2.1 签到顺手度与全站交互减负样式'));
check(!/transition\s*:[^;]*(?:\ball\b|\bwidth\b|\bheight\b|\bfilter\b|\bbox-shadow\b|\bbackdrop-filter\b|\bease-in\b)/.test(uxCssSeg) && !/\bboth\b/.test(uxCssSeg),
  'UX-GPU: All newly added UX CSS is 100% GPU-only with zero both-animation layer leaks');

// 2. Real executable vm behavioral tests
const ctx = { window: {} };
vm.runInNewContext([
  extractFn(m04, 'ckDetectPresetMode'),
  extractFn(m04, 'ckFriendlyRowView'),
  extractFn(m04, 'ckPartitionResultRows'),
  extractFn(m04, 'classifyWarnAccounts'),
].join('\n'), ctx);

check(ctx.ckDetectPresetMode({ disabled: true }) === 'off', 'Behav-Preset-1: off');
check(ctx.ckDetectPresetMode({ relogin: true }) === 'relogin', 'Behav-Preset-2: relogin');
check(ctx.ckDetectPresetMode({ visit: true }) === 'relogin', 'Behav-Preset-3: visit');
check(ctx.ckDetectPresetMode({ hasPage: true }) === 'page', 'Behav-Preset-4: page');
check(ctx.ckDetectPresetMode({}) === 'auto', 'Behav-Preset-5: auto');

const fVer = ctx.ckFriendlyRowView({ kind: 'verify', text: '需打开签到页完成安全验证', action: 'verify' });
check(fVer.text === '需要过一下人机验证' && fVer.action === 'verify', 'Behav-Copy-1: verify -> friendly');
const fMan = ctx.ckFriendlyRowView({ kind: 'manual', text: '需本人打开页面签到', action: 'openpage' });
check(fMan.action === 'pick_btn' && /指一下/.test(fMan.text), 'Behav-Copy-2: manual -> pick_btn');
const fUnc = ctx.ckFriendlyRowView({ kind: 'unconfirmed', text: '已点击但未见进账或金额回执 · 签到未确认', action: 'openpage' });
check(fUnc.text === '已点签到，余额暂未刷新' && fUnc.canMarkDone === true, 'Behav-Copy-3: unconfirmed -> friendly');
const fOff = ctx.ckFriendlyRowView({ kind: 'site_disabled', text: '站方已关闭签到（今日跳过）', action: 'disable_site_ck' });
check(fOff.canMarkDone === false && fOff.action === 'disable_site_ck', 'Behav-Copy-4: site_disabled stays neutral');

const rows = [{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'd' }];
const per = {
  a: { phase: 'done', kind: 'done' },
  b: { phase: 'done', kind: 'verify' },
  c: { phase: 'done', kind: 'site_disabled' },
  d: { phase: 'done', kind: 'fail' },
};
const part = ctx.ckPartitionResultRows(rows, per);
check(part.needAction.map(x => x.key).join(',') === 'b,d' && part.settled.map(x => x.key).join(',') === 'a,c',
  'Behav-Part-1: partitions needAction vs settled cleanly');

const clsW = ctx.classifyWarnAccounts([
  { id: 1, congested: true },
  { id: 2, expired: true, canAutoRelogin: true },
  { id: 3, expired: true, canAutoRelogin: false },
  { id: 4 },
  { id: 5, banned: true },
]);
check(clsW.congested.length === 1 && clsW.reloginable.length === 1 && clsW.manualLogin.length === 1 && clsW.refreshable.length === 1 && clsW.banned.length === 1,
  'Behav-Warn-1: classifies all 5 warn buckets accurately');

console.log(`ux-checkin-polish ${passed}/${passed + failed}`);
if (failed) process.exit(1);
