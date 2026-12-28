'use strict';
// CloudBase deploys each function folder separately, so the shared lib/ is
// copied into functions/*/_lib before deploy. lib/ is the source of truth:
// edit there, then run `node scripts/sync-lib.js`.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const libDir = path.join(root, 'lib');
const funcsDir = path.join(root, 'functions');
const files = fs.readdirSync(libDir).filter((f) => f.endsWith('.js'));
const fileSet = new Set(files);
for (const fn of fs.readdirSync(funcsDir)) {
  const dest = path.join(funcsDir, fn, '_lib');
  fs.mkdirSync(dest, { recursive: true });
  for (const existing of fs.readdirSync(dest)) {
    if (existing.endsWith('.js') && !fileSet.has(existing)) {
      fs.unlinkSync(path.join(dest, existing));
    }
  }
  for (const f of files) fs.copyFileSync(path.join(libDir, f), path.join(dest, f));
  console.log('synced lib -> functions/' + fn + '/_lib (' + files.length + ' files)');
}
