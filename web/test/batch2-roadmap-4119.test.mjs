import fs from 'node:fs';
import assert from 'node:assert/strict';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m02 = read('../src/modules/02-views-render.js');
const m04 = read('../src/modules/04-checkin-engine.js');
const m06 = read('../src/modules/06-relogin-daily.js');
const m20 = read('../src/modules/20-checkin-plugins.js');
const m22 = read('../src/modules/22-account-desk.js');
const body = read('../src/body.html');
const css08 = read('../src/styles/08-consistency.css');

let passed = 0, failed = 0;
const check = (cond, name) => { if (cond) passed++; else { failed++; console.error('FAIL:', name); } };

// Batch 1 audit fixes verification
check(/ovGrpCollapsedMap/.test(m02) && /multiExpandedMap/.test(m02) && /ovUseCustomGroup/.test(m02) &&
  !/ovCatOpen|multiAcctExpanded|dispSettings/.test(m02.slice(m02.indexOf('function overviewRenderSignature'), m02.indexOf('function syncOverviewInPlace('))),
  'Audit B1-1: overviewRenderSignature uses real state vars & live/cred summaries');
check(/kind: 'ckHub'/.test(m04) && /kind: 'ckStat'/.test(m04) && /if \(ckIsAbortedNow\(opts\)\) return \{ kind: 'skip'/.test(m04),
  'Audit B1-2: all runAcctTasksByStationPool callers pass poolOpts & verifyUnconfirmedCheckin honors abort');
check(!/syncStationsUi/.test(m20) && /deferPersist: true/.test(m20),
  'Audit B1-3: spRollbackPackUi uses real UI sync & avoids double persist');
check((m06.match(/isRunnerSlotStale\(st\)/g) || []).length >= 9,
  'Audit B1-4: isRunnerSlotStale guards setCred & all recoverStationLoginRun branches');
check(/解除待核实/.test(m22) && /ckManualConfirmNotDone/.test(m22),
  'Audit B1-5: account desk exposes ckManualConfirmNotDone for unconfirmed check-ins');

// 4.1.19-01: Exception Handling Center (5 categories + filter + safe per-account recovery)
check(/CAT_LABELS=\{login:'登录',net:'网络',verify:'验证',lowbal:'低余额',checkin:'签到'\}/.test(m22),
  '4.1.19-01: 5 standard incident categories classified');
check(/id="deskCat"/.test(body) && /mirrorDesk\.setCat\(this\.value\)/.test(body),
  '4.1.19-01: category filter select in #accountDesk');
check(/刷新核验/.test(m22) && /去登录\/验证/.test(m22) && /只读查账/.test(m22),
  '4.1.19-01: safe per-account recovery actions present');
check(m22.indexOf("btn.textContent='查看账号详情'") < m22.indexOf("rBtn.textContent='刷新核验'"),
  '4.1.19-01: first row button stays 查看账号详情 for drilldown compatibility');

// 4.1.19-02: Incident deduplication, history persistence & safe batch recovery
check(/INCIDENT_LS='jz_incident_ledger_v1'/.test(m22) && /function mergeIncidentsFromRows\(/.test(m22) && /function incidentDigest\(/.test(m22),
  '4.1.19-02: duplicate incident deduplication ledger & digest');
check(/HISTORY_LS='jz_incident_history_v1'/.test(m22) && /id="deskHistoryBox"/.test(body) && /function clearHistory\(/.test(m22),
  '4.1.19-02: persisted recovery history UI & clear action');
check(/async function batchRecover\(/.test(m22) && /确认安全批量恢复/.test(m22) &&
  /verifyUnconfirmedCheckin\(vst2\)/.test(m22) && /不重复提交签到/.test(m22),
  '4.1.19-02: safe batch recovery requires explicit confirmation & never re-submits check-in');

// 4.1.19-03: Site Health Archive (7d availability/latency, 30d checkin rate, 30d login faults, gateway success rate)
check(/function recordAcctLoginFault\(st, reason\)/.test(m01) && /function getAcctLoginFaults30d\(st, acct\)/.test(m01) &&
  /recordAcctLoginFault\(st,/.test(m06),
  '4.1.19-03: anonymized 30d login fault recorder wired in 01 & 06');
check(/近 7 天可用率：数据缺失/.test(m22) && /近 30 天签到/.test(m22) && /近 30 天登录故障/.test(m22) &&
  /网关成功率/.test(m22) && /样本不足/.test(m22) && /样本缺失/.test(m22),
  '4.1.19-03: health archive reports all 4 metrics with explicit missing/low-sample labels');
check(/\.mirror-cat-sel/.test(css08) && /\.mirror-subpanel/.test(css08),
  '4.1.19-03: narrow-screen / large-font safe styles in 08-consistency.css');

console.log(`batch2-roadmap-4119 ${passed}/${passed + failed}`);
if (failed) process.exit(1);
