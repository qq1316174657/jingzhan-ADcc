import fs from 'node:fs';
const read=p=>fs.readFileSync(new URL(p,import.meta.url),'utf8');
const m0=read('../src/modules/00-rust-core-runtime.js'),m4=read('../src/modules/04-checkin-engine.js'),
m8=read('../src/modules/08-theme-gestures-motion.js'),m18=read('../src/modules/18-demo-motion.js');
const main=read('../../native-patch/src/com/adcc/relaypreview/MainActivity.java');
let n=0,f=0;const ok=(c,name)=>{n++;if(!c){f++;console.log('FAIL',name);}};
ok(!/passive:\s*false/.test(m8),'no non-passive document touchmove in gestures');
ok(!/webView\.setLayerType\(View\.LAYER_TYPE_HARDWARE/.test(main),'no forced hardware layer');
ok(!/LOAD_NO_CACHE/.test(main)&&/lastUpdateTime/.test(main),'cache default + install-time bust');
ok(/scheduleBubbleWake\(24\)/.test(m18),'bubbles timer wake not 120hz raf spin');
ok(!/ovObs\.observe|observe\(pagesRoot/.test(m18),'no overview subtree observer during sync');
ok(/_dbJournalKnownEmpty !== true/.test(m0),'db success skips journal load when known empty');
ok(/queueKvWrite/.test(m0)&&/putKvBatch/.test(m0)&&/350/.test(m0),'kv write-through batched 350ms');
ok(/_patrolDeferT/.test(m4)&&/bc\.contains\('scrolling'\)/.test(m4),'patrol defers while scrolling');
console.log(`lag-report-merge ${n-f}/${n}`);process.exit(f?1:0);
