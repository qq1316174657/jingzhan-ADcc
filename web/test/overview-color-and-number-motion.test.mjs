import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const c09 = read('web/src/styles/09-unified-refresh.css');
const m01 = read('web/src/modules/01-core-bridge-state.js');
const m02 = read('web/src/modules/02-views-render.js');
const m10 = read('web/src/modules/10-shared-core-tools.js');
const m16 = read('web/src/modules/16-youth-motion-engine.js');

let pass = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  pass++;
}

// 1. No brick-red #C93400 override leak on cobalt palette; warm amber dot token defined
ok(c09.includes('html:root[data-palette="cobalt"]') && c09.includes('--amber-dot: #f59e0b;'),
  '09-unified-refresh.css overrides cobalt --amber specificity & adds warm golden --amber-dot');
ok(c09.includes('.ov-cat-bal.warn { color: var(--ink) !important; }') && c09.includes('.m-bal.warn { color: var(--ink) !important; }'),
  '09-unified-refresh.css prevents balance numbers from turning red/rusty');
ok(c09.includes('.ov-twin-card.ov-asset-card') && c09.includes('.ov-twin-card.ov-spend-card .ov-twin-val'),
  '09-unified-refresh.css applies cohesive dual glass tint & cobalt spend number');

// 2. Group balances carry data-count & data-ckey and never add warn class
ok(m02.includes('data-ckey="grp:') && !m02.includes("ov-cat-bal' + (g.warnN > 0 ? ' warn'"),
  '02-views-render.js attaches data-count/data-ckey to .ov-cat-bal without red warn class');

// 3. Number rolling covers #ovHeroBal, #ovThirdVal, .ov-cat-bal & visible .m-bal with post-paint intro
ok(m16.includes('#ovHeroBal, #ovThirdVal, #ovHeroSpend, .ov-cat-bal, .mini .m-bal'),
  '16-youth-motion-engine.js animates hero, today spend, group balances & station balances');
ok(m16.includes('var duration = intro ? (canAnimate(true) ? 620 : 320) : (canAnimate(true) ? 300 : 150);'),
  '16-youth-motion-engine.js uses silky 620ms intro roll while keeping 300ms refresh contract');
ok(m10.includes('requestAnimationFrame(function () {\n        requestAnimationFrame(function () {'),
  '10-shared-core-tools.js starts intro number roll after WebView first paint');
ok(m01.includes(".ov-cat-body .m-bal[data-count]"),
  '01-core-bridge-state.js triggers number roll when expanding a group card');

console.log(`overview-color-and-number-motion ${pass}/${pass}`);
