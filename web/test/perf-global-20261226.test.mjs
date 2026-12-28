import fs from 'node:fs';
const read=p=>fs.readFileSync(new URL(p,import.meta.url),'utf8');
const m1=read('../src/modules/01-core-bridge-state.js'),m2=read('../src/modules/02-views-render.js'),
m4=read('../src/modules/04-checkin-engine.js'),m5=read('../src/modules/05-connectivity-probe.js'),
m9=read('../src/modules/09-native-ops-backup.js'),m17=read('../src/modules/17-local-gateway.js'),
m18=read('../src/modules/18-demo-motion.js');
const java=read('../../native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const main=read('../../native-patch/src/com/adcc/relaypreview/MainActivity.java');
let n=0,f=0;const ok=(c,name)=>{n++;if(!c){f++;console.log('FAIL',name);}};
// native async storePut
ok(/STORE_PENDING/.test(java)&&/flushStorePending/.test(java),'native pending coalesce');
const put=java.slice(java.indexOf('public static boolean storePut('),java.indexOf('public static boolean storePutSync'));
ok(!/\.commit\(\)/.test(put),'storePut no sync commit on bridge thread');
ok(/STORE_DRAIN_SCHED\.schedule/.test(put)&&!/Thread\.sleep/.test(put),'storePut async 250ms scheduled drain no queue sleep');
const sync=java.slice(java.indexOf('public static boolean storePutSync'),java.indexOf('public static boolean storeDelSync'));
ok(/\.commit\(\)/.test(sync)&&/dropStorePendingLocked\(key\)/.test(sync),'auth sync commit + drop pending');
ok(/flushStorePending\(\)/.test(main),'onPause flush pending');
ok(/wantHash\.equals\(getNativeMetaHashDisk/.test(java),'native meta hash skip');
// JS throttles
ok(/_CK_UI_THROTTLE_MS = 500/.test(m4),'ck ui 500ms');
ok(/_waitUi = 500/.test(m2)&&/_uiSyncTrailT/.test(m2),'overview batch throttle trailing');
ok(/_waitTools = 500/.test(m1)&&/__toolsSyncTrailT/.test(m1),'tools batch throttle trailing');
ok(/_waitConn = 250/.test(m5),'conn list 250ms');
ok(/isAnyBatchActiveForSave\(\) \? 900 : 160/.test(m1),'save defer 900 batch');
ok(/_compactDue/.test(m1),'verify compact throttled');
ok(/_ph === _metaLastHash/.test(m9)&&/_metaLastHash = _ph/.test(m9),'meta hash skip on landed');
ok(/_metaWait = 1500/.test(m9),'meta min interval 1.5s');
ok(m17.includes('Date.now() - _gwRouteDirtyAt < 4800') && m17.includes('&& isAnyBatchActiveForSave()') && m17.includes('if (_gwRouteSyncT) return;'),'gateway bounded batch defer');
ok(/bubblePauseAdd\('batch'\)/.test(m18),'bubbles pause batch');
ok(/function ckLedgerTodayEntry/.test(m2)&&/ckLedgerTodayEntry\(_akT/.test(m1),'ledger index');
ok(/getCredReadOnly\(st\)/.test(m1.slice(m1.indexOf('function connSummaryOf'),m1.indexOf('function connSummaryOf')+300)),'connSummary cached cred');
// animation values unchanged spot check
const css08=read('../src/styles/08-consistency.css');
ok(css08.includes('animation: jzMeshDrift1 32s'),'anim mesh32 unchanged');
ok(/tool-grid-2x2 \.tool-tile \{ transition: transform 560ms/.test(css08),'anim tile unchanged');

const m0=read('../src/modules/00-rust-core-runtime.js'),m3=read('../src/modules/03-adapters-refresh.js'),m2b=m2;
ok(/_dbStSyncTimer/.test(m0)&&/1200/.test(m0),'db stations debounce latest');
ok(/_dbLedSyncTimer/.test(m0),'db ledger debounce');
ok(/_waitLat = 250/.test(m2b),'latency list throttle');
ok(/_waitMb = 250/.test(m3)&&/_waitKeys = 250/.test(m3),'keys/models list throttle');
ok(/DiscardOldestPolicy/.test(java),'persist pool no caller-runs');
console.log(`perf-global ${n-f}/${n}`);process.exit(f?1:0);
