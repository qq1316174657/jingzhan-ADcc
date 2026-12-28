'use strict';
// node --check every .js file in the package (lib, functions incl. _lib copies,
// scripts, tests). Exits non-zero on the first syntax error.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js')) files.push(p);
  }
})(root);
let failed = 0;
for (const f of files.sort()) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { failed++; console.error('SYNTAX FAIL', path.relative(root, f)); console.error(String(e.stderr)); }
}
// Verify every functions/*/_lib/*.js is byte-identical to lib/*.js
const libDir = path.join(root, 'lib');
const funcsDir = path.join(root, 'functions');
const libFiles = fs.readdirSync(libDir).filter((f) => f.endsWith('.js')).sort();
let drift = 0;
for (const fn of fs.readdirSync(funcsDir)) {
  const dest = path.join(funcsDir, fn, '_lib');
  if (!fs.existsSync(dest)) { drift++; console.error('MISSING _lib:', fn); continue; }
  const destFiles = fs.readdirSync(dest).filter((f) => f.endsWith('.js')).sort();
  if (JSON.stringify(destFiles) !== JSON.stringify(libFiles)) {
    drift++; console.error('LIB FILE LIST DRIFT:', fn); continue;
  }
  for (const f of libFiles) {
    if (!fs.readFileSync(path.join(libDir, f)).equals(fs.readFileSync(path.join(dest, f)))) {
      drift++; console.error('LIB CONTENT DRIFT:', fn, f);
    }
  }
}
console.log('node --check: ' + (files.length - failed) + '/' + files.length + ' passed; _lib sync drift: ' + drift);
process.exit((failed || drift) ? 1 : 0);
