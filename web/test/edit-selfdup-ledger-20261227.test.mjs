import assert from 'node:assert';import fs from 'node:fs';
const r=f=>fs.readFileSync(new URL(f,import.meta.url),'utf8');
const v=r('../src/modules/02-views-render.js'),b=r('../src/modules/09-native-ops-backup.js'),c=r('../src/modules/19-community.js');
assert.ok(v.includes('function ckLedgerSeenKey'));assert.ok(v.includes('function ckLedgerNormalizeSeen'));
assert.ok(!v.includes("it.day + '|' + (it.currency"));assert.ok(!v.includes("entry.day + '|' + (entry.currency"));
assert.ok(b.includes("rawParts.slice(0, -2)"));assert.ok(c.includes('_rank(it.status)'));
console.log('edit-selfdup-ledger PASS');
