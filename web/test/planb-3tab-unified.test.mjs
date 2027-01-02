// Plan B 架构与全站视觉统一回归测试（三 Tab 站点·网关·工具 + 顶栏分享直达 + 重型助手彻底清理 + 单轮试聊）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0, fail = 0;
const ok = (c, name) => { if (c) pass++; else { fail++; console.error('FAIL:', name); } };

const manifest = JSON.parse(read('web/manifest.json'));
const body = read('web/src/body.html');
const m01 = read('web/src/modules/01-core-bridge-state.js');
const m02 = read('web/src/modules/02-views-render.js');
const m07 = read('web/src/modules/07-station-modals-accounts.js');
const m08 = read('web/src/modules/08-theme-gestures-motion.js');
const m10 = read('web/src/modules/10-shared-core-tools.js');
const m17 = read('web/src/modules/17-local-gateway.js');
const c01 = read('web/src/styles/01-base-layout.css');
const c08 = read('web/src/styles/08-consistency.css');
const c09 = read('web/src/styles/09-unified-refresh.css');

for (const oldMod of ['10-chat-core-sandbox.js', '11-chat-connectors-files.js', '12-chat-tools-executor.js', '13-chat-continuous-loop.js', '14-chat-canvas-pk-voice.js']) {
  ok(!fs.existsSync(path.join(ROOT, 'web/src/modules', oldMod)), 'retired module removed: ' + oldMod);
}
ok(manifest.modules.includes('src/modules/10-shared-core-tools.js'), 'manifest loads 10-shared-core-tools.js');
ok(manifest.styles.includes('src/styles/09-unified-refresh.css'), 'manifest loads 09-unified-refresh.css');

ok(body.includes('id="navStations"') && body.includes('id="navGateway"') && body.includes('id="navTools"')
  && !body.includes('id="navChat"') && !body.includes('id="navCommunity"'), 'bottom bar has exactly 3 tabs (Stations/Gateway/Tools)');
ok(m01.includes("var TAB_ORDER = ['stations', 'gateway', 'tools'];"), 'TAB_ORDER is 3-tab stations/gateway/tools');
ok(c01.includes('grid-template-columns: 1fr 1fr 1fr;') && c01.includes('calc((100% - 0.5rem) / 3)') && c08.includes('calc((100% - 10px) / 3)'),
  'CSS grid & pill width aligned to 3 tabs');
ok(m08.includes("var navIds = ['navStations', 'navGateway', 'navTools'];") && m08.includes('var slotW = w / 3;'),
  'Glasmio dock scrub aligned to 3 slots');

ok(body.includes('<section id="gatewayView"') && !body.includes('id="chatView"') && body.includes('id="gwQuickChatOverlay"'),
  'gateway promoted to #gatewayView with lightweight #gwQuickChatOverlay');
ok(m17.includes('function ensureGatewayTabReady(') && m17.includes('function isGatewayViewActive(') && m17.includes('function pauseGatewayTabIfNeeded('),
  '17-local-gateway manages first-class tab lifecycle');
ok(m02.includes('id="ovCommunityBtn"') && body.includes('id="addCommunityBanner"'),
  'high-frequency community entry in overview topbar & add sheet');
ok(m07.includes('gwQuickChat:') && m10.includes('function openGwQuickChat(') && m10.includes('window.__museContinuousAction'),
  'gwQuickChat registered in LAYER_DEFS & native notification stop handler preserved');

ok(c09.includes('#gatewaySheet.gw-tab-host') && c09.includes('.ov-cm-btn') && c09.includes('#detailHost .det-hero') && c09.includes('#toolsBody .tool-tile'),
  '09-unified-refresh.css unifies Overview, Gateway, Tools & Detail pages');
ok(!body.includes('id="gwAnTabDot"') && !body.includes('id="gwLogTabBadge"') && c09.includes('--u-dock-pill') && c09.includes('--u-seg-thumb'),
  'Gateway analytics green dot & log badge removed + 1:1 clean UI tokens active');
ok(c09.includes('backdrop-filter: blur(') && !c09.includes('.tab-pill-sheen,') && !c09.includes('.gl-seg-sheen,') && c09.includes('url(#liquidGlassLens)'),
  'Liquid Glass frosted backdrop, specular sheen & lens refraction preserved');
ok(m02.includes('ov-twin-grid') && m02.includes('分币种资产') && m02.includes('ovSearchToggleBtn') && !read('web/src/modules/18-demo-motion.js').includes('at-chat') && !read('web/src/modules/19-community.js').includes('navChat'),
  '1:1 twin hero + search toggle + zero stale navChat/at-chat across 18/19');
ok(c09.includes('flex-direction: column !important;') && c09.includes('#detailHost #detailHero') && c09.includes('#jzBubbles') && m02.includes('ov-cat-right-min') && read('web/src/modules/01-core-bridge-state.js').includes('mini mini-multi ov-card-row') && !read('web/src/modules/19-community.js').includes('问助手</button>'),
  '16-item UI glitch fix verified (column topbar, detailHero, clean streaks, chevron, multi-acct row, no dead 问助手 button)');
ok(m02.includes('id="ovGwPulseBar"') && m02.includes('ov-mini-bars') && c09.includes('@keyframes ovDotHalo') && c09.includes('#liquidTabbar .tab-item.active::before') && m17.includes('syncOverviewGwPulseInPlace()'),
  'S2 Gateway Pulse bar + 7-day mini bars + spacious buttons + GPU dot FX verified');
ok(!/transition\s*:[^;]*(?:all|width|height|filter|box-shadow|backdrop-filter)/.test(c09),
  '09-unified-refresh.css uses GPU-only transitions');

console.log(`planb-3tab-unified ${pass}/${pass + fail}`);
if (fail > 0) process.exit(1);
