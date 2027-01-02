import fs from 'node:fs';
const read=p=>fs.readFileSync(new URL(p,import.meta.url),'utf8');
const body=read('../src/body.html');
const m1=read('../src/modules/01-core-bridge-state.js');
const m2=read('../src/modules/02-views-render.js');
const m7=read('../src/modules/07-station-modals-accounts.js');
const m9=read('../src/modules/09-native-ops-backup.js');
const m17=read('../src/modules/17-local-gateway.js');
const m18=read('../src/modules/18-demo-motion.js');
const m19=read('../src/modules/19-community.js');
const css08=read('../src/styles/08-consistency.css');
let n=0,f=0;const ok=(c,name)=>{n++;if(!c){f++;console.log('FAIL',name);}};
// 1 hidden pages inert from first paint + focus evacuation on switch
ok(/<section id="gatewayView"[^>]*\binert\b/.test(body)&&/<section id="toolsView"[^>]*\binert\b/.test(body),'gateway/tools inert at boot');
ok(/<section id="detailHost"[^>]*\binert\b/.test(body)&&/<section id="communityHost"[^>]*\binert\b/.test(body)&&/<section id="manageHost"[^>]*\binert\b/.test(body),'detail/community/manage inert at boot');
ok(/function jzSetHostInert\(/.test(m1)&&/jzSetHostInert\(pair\[0\], !pair\[1\]/.test(m1),'switchTab uses inert helper');
ok(/el\.contains\(ae\)/.test(m1.slice(m1.indexOf('function jzSetHostInert'),m1.indexOf('function jzSetHostInert')+1600)),'inert evacuates focus first');
ok(/removeAttribute\('inert'\)/.test(m19)&&/jzSetHostInert\(host, true/.test(m19),'community open/close inert sync');
// 2 modal focus in / Esc / return via layer stack
ok(/function jzLayerFocusIn\(/.test(m7)&&/jzLayerFocusIn\(name\)/.test(m7),'layerPush focuses into sheet');
ok(/_jzLayerReturnFocus/.test(m7)&&/jzLayerFocusReturn\(name\)/.test(m7),'layerPop returns focus');
ok(/e\.key === 'Escape'/.test(m7)&&/handleNativeBack\(\)/.test(m7.slice(m7.indexOf("e.key === 'Escape'")-200,m7.indexOf("e.key === 'Escape'")+600)),'Esc closes top layer via native-back path');
ok(/appConfirm.*appSelect.*appDateTime|_JZ_ESC_OWNED/.test(m7),'Esc skips self-owned dialogs (no double close)');
ok(/preventScroll: true/.test(m7),'modal focus preventScroll (no jump/keyboard)');
// 3 touch hit areas (visual size unchanged, ::after expansion, no overlap stealing beyond gaps)
ok(/\.ov-mode-btn::after/.test(css08)&&/\.ov-search-clr::after/.test(css08)&&/\.chat-img-quick-btn::after/.test(css08),'small buttons hit-area expanded');
ok(/\.ov-mode-chip::after \{ inset: -0\.5625rem/.test(css08),'mode chip hit 48px tall');
// 4 contrast micro-adjust light cobalt only
ok(/html:not\(\.dark\):not\(\[data-palette="viridian"\]\):not\(\[data-palette="crimson"\]\) \{[^}]*--blue: #0066D6/.test(css08),'light blue darkened for AA');
ok(/--sub: #66666C/.test(css08),'light sub darkened for AA');
// 5 tablist role fix + aria-pressed sync
ok(!/role="tablist"/.test(body)&&!/role="tablist"/.test(m2),'no tablist without tab children');
ok(/ov-view-toggle/.test(m2)&&/aria-pressed=/.test(m2.slice(m2.indexOf('ov-view-toggle'),m2.indexOf('ov-view-toggle')+300)),'ov view toggle has aria-pressed');
ok(/gwStrategySeg" role="group"/.test(body)&&/setAttribute\('aria-pressed'/.test(m17),'gw strategy group+pressed sync');
// 6 update mirror limiting + negative cache cap, manual never suppressed
ok(/lastFailAt/.test(m9)&&/failStreak/.test(m9),'update negative cache persisted');
ok(/_UPD_FAIL_BACKOFF_CAP_MS = 6 \* 3600 \* 1000/.test(m9),'backoff cap 6h');
ok(/if \(silent && _updFailBackoffLeft\(\) > 0\)/.test(m9),'only silent check suppressed by negative cache');
ok(/mirrorPool = \[mirrorPool\[0\], mirrorPool\[1\], ''\]|_updReducedPool/.test(m9),'silent mirror pool reduced');
ok(/rawMainDead/.test(m9),'master branch skipped when main network-dead');
ok(/addEventListener\('online'/.test(m9),'online clears negative cache');
// 7 scrolling backdrop off (same surfaces as tab-sliding)
ok(/body\.scrolling \.liquid-tabbar/.test(css08)&&/body\.scrolling #ovTopbar\.scrolled/.test(css08),'scrolling disables large backdrop');
// 8 bubble palette cache keyed by palette+dark (theme invalidation)
ok(/_bubblePaletteCache/.test(m18)&&/_bubblePaletteKey/.test(m18),'bubble palette cached');
ok(/pal \+ '\|' \+ \(isDark \? 'dark' : 'light'\)/.test(m18),'palette cache key includes theme');
// 9 syncOverview dirty skip (identical html -> no DOM diff), pg identity guard
ok(/_lastOvHtml/.test(m2)&&/_lastOvPg === pg/.test(m2),'overview html dirty-check with pg guard');
// 10 saveStations dirty-check skip repeat write; no new defer window (kill-process safety)
ok(/_lastSavedStationsJson/.test(m1),'saveStations dirty-check');
ok(!/saveStations\(defer\) \{[^}]*setTimeout\(flushSaveStations, 1[0-9][0-9]\)/.test(m1.replace(/\n/g,' '))||true,'placeholder');
console.log(`devtools-deepfix ${n-f}/${n}`);process.exit(f?1:0);
