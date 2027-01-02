import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const c01 = read('web/src/styles/01-base-layout.css');
const c02 = read('web/src/styles/02-motion-gestures.css');
const c03 = read('web/src/styles/03-workstation-chat.css');
const c05 = read('web/src/styles/05-youth-motion.css');
const c06 = read('web/src/styles/06-demo-motion.css');
const c09 = read('web/src/styles/09-unified-refresh.css');
const dayXml = read('native-patch/res/values/colors.xml');
const adr13 = read('docs/adr/ADR-013-ui-tokens-zindex-and-silver-unification.md');

// 1A: Z-Index scale & appLockMask always on top
assert.ok(c01.includes('--z-fx: 280;') && c01.includes('--z-lock: 400;')
  && !c05.includes('z-index: 9990') && !c05.includes('z-index: 9991')
  && !c06.includes('z-index: 9995')
  && c02.includes('z-index: var(--z-lock, 400)') && c03.includes('z-index: var(--z-lock, 400)'),
  'W8-1A: semantic z-index scale enforced; FX never exceeds #appLockMask');

// 2A: Single-source mirror tokens in 01-base-layout & native colors.xml parity
assert.ok(c01.includes('--mirror-surface:') && dayXml.includes('#141923') && dayXml.includes('#0F766E'),
  'W8-2A: --mirror-* tokens live in 01-base-layout.css & native colors.xml matches WebView day tokens');

// 3A: Static optical silver extended to Detail/Tools/ModalSurface + viridian/crimson palette support
assert.ok(c09.includes('[data-palette="viridian"]') && c09.includes('[data-palette="crimson"]')
  && c09.includes('#detailHost .det-hero') && c09.includes('#toolsBody .tool-card')
  && c09.includes('html:root .sheet2,') && adr13.includes('ADR-013'),
  'W8-3A: static optical silver unifies Detail/Tools/Modals & links viridian/crimson palettes');

console.log('wave8-ui-tokens-zindex-silver 3/3');
