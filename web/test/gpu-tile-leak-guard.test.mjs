import fs from 'node:fs';
import assert from 'node:assert/strict';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const c01 = read('../src/styles/01-base-layout.css');
const c04 = read('../src/styles/04-liquid-glass.css');
const c05 = read('../src/styles/05-youth-motion.css');
const c06 = read('../src/styles/06-demo-motion.css');
const c07 = read('../src/styles/07-community.css');
const c08 = read('../src/styles/08-consistency.css');
const m04 = read('../src/modules/04-checkin-engine.js');
const m05 = read('../src/modules/05-connectivity-probe.js');
const m08 = read('../src/modules/08-theme-gestures-motion.js');
const m20 = read('../src/modules/20-checkin-plugins.js');

let passed = 0, failed = 0;
const check = (cond, name) => { if (cond) passed++; else { failed++; console.error('FAIL:', name); } };

// 1. One-shot transform animations must use `backwards`, never `both`, so they release GPU PictureLayers after completion
check(!/jzRowPop05x[^;]*\bboth\b/.test(c08),
  'GpuGuard-1: .st-just-done uses backwards (never permanently locks GPU layer via both)');
check(!/jzRise[^;]*\bboth\b/.test(c06 + '\n' + c08),
  'GpuGuard-2: .jz-rise / .jz-drise / .jz-group-body use backwards instead of both');
check(!/ymInkIn[^;]*\bboth\b/.test(c05) && !/morphIn[^;]*\bboth\b/.test(c08) && !/cmMineIn[^;]*\bboth\b/.test(c07),
  'GpuGuard-3: ymInkIn / morphIn / cmMineIn use backwards instead of both');
check(!/\.jz-rise\s*\{[^}]*backface-visibility:\s*hidden/.test(c06) && !/\.jz-drise\s*\{[^}]*backface-visibility:\s*hidden/.test(c06),
  'GpuGuard-4: .jz-rise / .jz-drise do not force permanent backface-visibility compositing layers');

// 2. Modal cards (.pop-card / .sheet2 / #renameSheet) must disable backdrop-filter to prevent WebView scroll RenderPass tile loss
check(/html:not\(\.fx-simple\) \.pop-card,\s*\nhtml:not\(\.fx-simple\) \.sheet2,\s*\nhtml:not\(\.fx-simple\) #renameSheet \{\s*\n\s*backdrop-filter: none !important;/.test(c08),
  'GpuGuard-5: .pop-card / .sheet2 / #renameSheet explicitly lock backdrop-filter: none');
check(!/\.pop-card\s*\{[^}]*backdrop-filter:\s*blur/.test(c01) && !/\.sheet2,\s*#renameSheet\s*\{[^}]*backdrop-filter:\s*blur/.test(c01),
  'GpuGuard-6: base layout .pop-card / .sheet2 have no blur backdrop-filter');

// 3. .ck-row transition & global [onclick] scale conflict removed
check(/\[onclick\]:not\(input\):not\(textarea\):not\(\.ck-row\)/.test(c08),
  'GpuGuard-7: .ck-row excluded from global [onclick] scale override');
check(/\.mo-list \.ck-row:not\(\.head\)\s*\{[^}]*transition:\s*none;/.test(c08),
  'GpuGuard-8: .mo-list .ck-row:not(.head) removes conflicting background/border/transform transition');

// 4. JS auto-cleanup of st-just-done & no hardcoded st-just-done in StationPack template & delegated animationend cleanup
check(/row\._ckPopT = setTimeout\(/.test(m04) && !/if \(stEl\) stampEl\(stEl\);/.test(m04.slice(m04.indexOf('function ckSetRight'), m04.indexOf('function ckSetRight') + 1200)),
  'GpuGuard-9: ckSetRight auto-clears st-just-done and avoids nested stampEl transform layer');
check(!/ck-row sub st-ok st-just-done/.test(m20),
  'GpuGuard-10: 20-checkin-plugins does not hardcode permanent st-just-done on StationPack rows');
check(/function bindTransientAnimCleanup\(\)/.test(m08) && /jzRowPop05x:\s*'st-just-done'/.test(m08) && /chatMsgPop:\s*'msg-enter'/.test(m08),
  'GpuGuard-11: delegated animationend listener reclaims transient animation classes globally');

// 5. renderConnList distinguishes true failure (err -> .st-err) from existent/rate-limited warning (warn)
check(/var _connStCls = e && e\.ok \? 'ok' : \(e && e\.skipped \? '' : \(\(e && \(e\.existent \|\| e\.rateLimited \|\| e\.upstreamUnavailable\)\) \? 'warn' : 'err'\)\);/.test(m05),
  'GpuGuard-12: renderConnList marks hard failures as ck-st err so .st-err red tint applies cleanly');

console.log(`gpu-tile-leak-guard ${passed}/${passed + failed}`);
if (failed) process.exit(1);
