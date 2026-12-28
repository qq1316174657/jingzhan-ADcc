import fs from 'node:fs';
import assert from 'node:assert/strict';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m02 = read('../src/modules/02-views-render.js');
const m04 = read('../src/modules/04-checkin-engine.js');
const m06 = read('../src/modules/06-relogin-daily.js');
const m07 = read('../src/modules/07-station-modals-accounts.js');
const m20 = read('../src/modules/20-checkin-plugins.js');
const m21 = read('../src/modules/21-performance.js');
const m22 = read('../src/modules/22-account-desk.js');
const body = read('../src/body.html');

let passed = 0, failed = 0;
const check = (cond, name) => { if (cond) passed++; else { failed++; console.error('FAIL:', name); } };

check(/function overviewRenderSignature\(mountedIds\)/.test(m02) && /_lastOvSig === _ovSig/.test(m02),
  '4.1.17-03: overviewRenderSignature skips redundant buildOverview');
check(/_savedOvScroll >= 0/.test(m02) && /_ovScrollWrap2\.scrollTop = _savedOvScroll/.test(m02),
  '4.1.17-03: syncOverviewInPlaceImpl preserves #overviewWrap scrollTop across morph');
check(/var MirrorBgScheduler = \(function \(\)/.test(m04) && /window\.MirrorBgScheduler = MirrorBgScheduler/.test(m04),
  '4.1.17-04: MirrorBgScheduler exposed globally');
check(/MirrorBgScheduler\.begin\('refresh'\)/.test(m04) && /MirrorBgScheduler\.createThrottle\(/.test(m04),
  '4.1.17-04: refreshPool uses MirrorBgScheduler');
check(/runAcctTasksByStationPool\(taskRows, limit, fn, poolOpts\)/.test(m04) && /throttle\.shouldYieldExtra\(workerIndex\)/.test(m04),
  '4.1.17-04: runAcctTasksByStationPool applies unified throttle & abort');
check(/MirrorBgScheduler\.snapshot\(\)/.test(m21) && /在途批量任务/.test(m21),
  '4.1.17-04: 21-performance.js records anonymized active batch tasks');
check(/网站会话　/.test(m22) && /调用密钥　/.test(m22) && /签到状态　/.test(m22) && /站点同步　/.test(m22) && /网关配置　/.test(m22),
  '4.1.18-01: mirrorDesk separates 6 evidence dimensions');
check(/网络超时（凭据未失效）/.test(m22) && /渠道拥堵（凭据未失效）/.test(m22) && /未实测/.test(m22),
  '4.1.18-01: distinguishes network errors from credential expiry and marks untested keys');
check(/function bumpAcctSlotGen\(st, acct\)/.test(m01) && /function isRunnerSlotStale\(vst\)/.test(m01) &&
  /vst\._initSlotGen = Number\(acct\._slotGen\) \|\| 0/.test(m01),
  '4.1.18-02: _slotGen tracked in makeAcctRunner and guarded in commitAcctRunner');
check(/isRunnerSlotStale\(st\)/.test(m06) && /account_replaced/.test(m06) && /_slotSuffix/.test(m06),
  '4.1.18-02: recoverStationLoginRun & recoverInFlight isolate replaced accounts');
check(/bumpAcctSlotGen\(st, target\)/.test(m07),
  '4.1.18-02: deleteAccount bumps _slotGen');
check(/function _ckGuardEntryNormalize\(/.test(m01) && /ent\.day !== todayD/.test(m01),
  '4.1.18-03: _ckSubmitGuard binds station day and expires across midnight');
check(/async function verifyUnconfirmedCheckin\(st, opts\)/.test(m04) &&
  /function ckManualConfirmDone\(/.test(m04) && /function ckManualConfirmNotDone\(/.test(m04),
  '4.1.18-03: verifyUnconfirmedCheckin & manual confirm handlers present');
check(/verifyUnconfirmedCheckin\(vst\)/.test(m22) && /ckManualConfirmDone/.test(m22),
  '4.1.18-03: account desk exposes read-only verify & manual confirm actions');
check(/function stationExplicitTzOffsetMin\(/.test(m01) && /function isWithinStationCheckinWindow\(/.test(m01),
  '4.1.18-04: per-station timezone & checkin window helpers in 01');
check(/id="ckCfgTzOffset"/.test(body) && /id="ckCfgWinStart"/.test(body) && /id="ckCfgWinEnd"/.test(body),
  '4.1.18-04: timezone & checkin window UI controls in body.html');
check(/function computeStationCheckinStats\(st, acct\)/.test(m02) && /computeStationCheckinStats\(st,a\)/.test(m22),
  '4.1.18-04: streak & currency-isolated 30d checkin income in 02 & 22');
check(/function spCanRollback\(packId\)/.test(m20) && /function spRollbackPack\(packId\)/.test(m20) &&
  /function spRollbackPackUi\(packId\)/.test(m20) && /reg\.history/.test(m20),
  '4.1.18-04: station pack version history & safe rollback in 20');

console.log(`batch1-roadmap-4117-4118 ${passed}/${passed + failed}`);
if (failed) process.exit(1);
