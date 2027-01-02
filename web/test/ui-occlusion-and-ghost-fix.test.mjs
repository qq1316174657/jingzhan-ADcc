import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const ma = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const c09 = read('web/src/styles/09-unified-refresh.css');

// 1. Background offscreen WebView ghost-text fix (0.02f -> 0.0004f + immediate demote on finish)
assert.ok(!ma.includes('wv.setAlpha(0.02f)')
  && ma.includes('wv.setAlpha(0.0004f)')
  && ma.includes('if (webActPromoted[slot]) {\n            promoteWebActForChallenge(slot, false);'),
  'Fix1: promoted challenge WebView uses 0.0004f (invisible) and demotes immediately on finish');

// 2. Gateway 3rd-tier filter bar: no 30天 truncation & no log-filter vertical offset
assert.ok(c09.includes('#gatewaySheet .gw-lite-seg .gw-an-btn { flex: 0 0 auto !important;')
  && c09.includes('overflow: visible !important;')
  && c09.includes('#gatewaySheet .gw-tier3-bar .gw-lite-seg {')
  && c09.includes('margin: 0 !important;')
  && c09.includes('#gatewaySheet .gw-tier3-bar .gw-log-ops {'),
  'Fix2: .gw-lite-seg buttons size naturally without clipping 30天 and align flush in .gw-tier3-bar');

// 3. Bottom dock bleed-through occlusion fix (curtain + high-opacity dock + generous pane bottom padding)
assert.ok(c09.includes('.glass-dock-wrap::before')
  && c09.includes('rgba(246, 249, 254, .93)')
  && c09.includes('rgba(22, 25, 32, .93)')
  && c09.includes('calc(7.25rem + var(--safe-b))'),
  'Fix3: bottom dock curtain + opaque frosted surface + generous pane bottom padding prevent text clash');

console.log('ui-occlusion-and-ghost-fix 3/3');
