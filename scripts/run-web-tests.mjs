#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const testDir = path.join(root, 'web', 'test');

const files = fs.readdirSync(testDir)
  .filter((f) => f.endsWith('.test.mjs'))
  .sort();

let passed = 0;
const failed = [];

for (const file of files) {
  const full = path.join(testDir, file);
  const res = spawnSync(process.execPath, [full], {
    cwd: root,
    encoding: 'utf8',
    env: process.env,
  });
  if (res.status === 0) {
    passed++;
    const lastLine = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || 'OK';
    console.log(`PASS ${file} (${lastLine})`);
  } else {
    failed.push({ file, status: res.status, out: (res.stdout || '') + '\n' + (res.stderr || '') });
    console.error(`FAIL ${file} (exit ${res.status})`);
  }
}

console.log(`\n=== web/test summary: ${passed}/${files.length} passed, ${failed.length} failed ===`);
if (failed.length) {
  for (const item of failed) {
    console.error(`\n--- ${item.file} ---`);
    console.error(item.out.trim().split(/\r?\n/).slice(-25).join('\n'));
  }
  process.exit(1);
}
