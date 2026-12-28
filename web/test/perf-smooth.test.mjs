import fs from 'node:fs';
const read=p=>fs.readFileSync(new URL(p,import.meta.url),'utf8');
const m1=read('../src/modules/01-core-bridge-state.js');
const m2=read('../src/modules/02-views-render.js');
const m18=read('../src/modules/18-demo-motion.js');
const css06=read('../src/styles/06-demo-motion.css');
const css08=read('../src/styles/08-consistency.css');
let n=0,f=0;const ok=(c,name)=>{n++;if(!c){f++;console.log('FAIL',name)}};
// PERF1 renderAll 不构建不可见工具页，置 dirty 切页补
ok(/activeTab === 'tools'[\s\S]{0,300}buildTools\(\)/.test(m2)&&/_toolsDirty = true/.test(m2.slice(m2.indexOf('function renderAll'),m2.indexOf('function syncOverviewMetaInPlace'))),'PERF1 renderAll defer tools');
// PERF2 morph Set + FLIP order gate + outerHTML small only
ok(m1.includes('new Set()')&&m1.includes('_usedSet'),'PERF2 morph Set');
ok(m1.includes('MirrorUpdates.beforeOrder') && !m1.includes('pendingFlips'),'PERF2 FLIP order+height gate');
ok(m1.includes('MORPH_OUTER_HTML_MAX'),'PERF2 outerHTML cap');
// PERF3 bubble gated stop RAF
ok(m18.includes('scheduleBubbleWake')&&m18.includes('bubbleWakeTimer'),'PERF3 bubble wake timer');
ok(!/rafId = requestAnimationFrame\(loop\);\s*\n\s*if \(scrollPaused/.test(m18),'PERF3 no RAF spin when paused');
// PERF4 tools mesh pause + fx-simple topbar guard
ok(css06.includes('#toolsBody .jz-mesh-blob')&&css06.includes('animation-play-state: paused'),'PERF4 tools mesh pause');
ok(css06.includes('html:not(.fx-simple):not(.dark) #ovTopbar.scrolled'),'PERF4 fx-simple topbar');
// PERF5 search debounce + cred cache
ok(m1.includes('_ovSearchDebT'),'PERF5 search debounce');
ok(m1.includes('function getCredReadOnly'),'PERF5 cred readonly cache exists');
// PERF6 animation values unchanged spot checks
ok(css08.includes('animation: jzMeshDrift1 32s'),'PERF6 mesh 32s unchanged');
ok(css08.includes('transition: transform 560ms'),'PERF6 tile 560 unchanged');
console.log(`perf-smooth ${n-f}/${n}`);if(f)process.exit(1);
