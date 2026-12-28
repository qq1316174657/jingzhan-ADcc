'use strict';
// C43: one-command deploy packages. sync-lib -> check -> zip each
// function -> verify each zip (file list, _lib byte-identical to lib/,
// new-logic keywords present, no secret files). Deterministic stored
// (uncompressed) zip written in pure Node: no external zip dependency,
// stable bytes for identical input. Output: deploy-zips/<fn>.zip +
// deploy-zips/manifest.json (sha256 per package).
// This script only GENERATES and VERIFIES packages; it never deploys.
// Function roster comes from cloudbaserc.json (single source of truth),
// cross-checked against the functions/ directory set — no hardcoded count.
// Optional argv[2] overrides the output dir (e.g. a temp dir for a
// verification run that must not leave zips in the tree).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const outDir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'deploy-zips');

// --- CRC32 (zip) ---
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// Stored-method zip with fixed timestamp (1980-01-01) for determinism.
function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 flag
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(0, 10);
    cen.writeUInt16LE(0, 12);
    cen.writeUInt16LE(0x21, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}
// Minimal zip reader for verification (stored entries only, which is
// all this script writes; CRC re-checked per entry).
function readZip(buf) {
  const entries = {};
  let off = 0;
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const method = buf.readUInt16LE(off + 8);
    const crc = buf.readUInt32LE(off + 14);
    const size = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const name = buf.slice(off + 30, off + 30 + nameLen).toString('utf8');
    const dataStart = off + 30 + nameLen + extraLen;
    const data = buf.slice(dataStart, dataStart + size);
    if (method !== 0) throw new Error('unsupported zip method ' + method + ' in ' + name);
    if (crc32(data) !== crc) throw new Error('crc mismatch: ' + name);
    entries[name] = data;
    off = dataStart + size;
  }
  return entries;
}

function walk(dir, base) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
    if (e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(p, rel));
    else out.push({ rel, abs: p });
  }
  return out;
}

// New-logic keywords that must be inside every package (guards against
// packaging a stale _lib — the v2.3.0 lesson: verify embedded content,
// not just that a zip exists).
const REQUIRED_KEYWORDS = [
  'pending_review', // 公告审核
  'officialName', // 官方名
  'recent_deletes', // 删除留痕入口
  'cleanPublicReviewReason', // 原因双剥离
  'claimedAt', // C09 claim 字段
  'dev-anon', // C07
  'ops_state', // C12/C42 DB 桶/锁
  'idempotencyKey', // C35
  'registerState', // C06
];
const FORBIDDEN = [/^\.env($|\.)/, /keystore/i, /\.pem$/, /\.key$/];

function main() {
  // 1) sync-lib + check gates first; a drifted tree never packages.
  execFileSync(process.execPath, [path.join(__dirname, 'sync-lib.js')], { stdio: 'inherit' });
  execFileSync(process.execPath, [path.join(__dirname, 'check.js')], { stdio: 'inherit' });

  const libDir = path.join(root, 'lib');
  const libFiles = fs.readdirSync(libDir).filter((f) => f.endsWith('.js')).sort();
  if (libFiles.length === 0) throw new Error('lib/ has no .js files');
  const funcsDir = path.join(root, 'functions');

  // Roster from cloudbaserc.json, validated against functions/ on disk:
  // any drift (declared-but-missing, present-but-undeclared, duplicate
  // or malformed name) fails before anything is packaged.
  const rc = JSON.parse(fs.readFileSync(path.join(root, 'cloudbaserc.json'), 'utf8'));
  if (!Array.isArray(rc.functions) || rc.functions.length === 0) {
    throw new Error('cloudbaserc.json: functions[] missing or empty');
  }
  const declared = rc.functions.map((f) => (f && typeof f.name === 'string' ? f.name.trim() : ''));
  if (declared.some((n) => !n)) throw new Error('cloudbaserc.json: function with empty name');
  if (new Set(declared).size !== declared.length) {
    throw new Error('cloudbaserc.json: duplicate function names: ' + declared.join(','));
  }
  const onDisk = fs.readdirSync(funcsDir)
    .filter((fn) => fs.statSync(path.join(funcsDir, fn)).isDirectory()).sort();
  const declaredSorted = declared.slice().sort();
  if (JSON.stringify(declaredSorted) !== JSON.stringify(onDisk)) {
    const missing = declaredSorted.filter((n) => !onDisk.includes(n));
    const undeclared = onDisk.filter((n) => !declaredSorted.includes(n));
    throw new Error('function roster drift vs cloudbaserc.json'
      + (missing.length ? ' missing-on-disk=' + missing.join(',') : '')
      + (undeclared.length ? ' undeclared-on-disk=' + undeclared.join(',') : ''));
  }
  const functions = declaredSorted;

  // Per-function completeness BEFORE zipping: index.js + package.json +
  // _lib/ holding exactly the lib/ file set (sync-lib just ran, so any
  // gap here is real drift, not staleness).
  for (const fn of functions) {
    const dir = path.join(funcsDir, fn);
    for (const req of ['index.js', 'package.json']) {
      if (!fs.existsSync(path.join(dir, req))) throw new Error(fn + ' missing ' + req);
    }
    const libDest = path.join(dir, '_lib');
    if (!fs.existsSync(libDest) || !fs.statSync(libDest).isDirectory()) {
      throw new Error(fn + ' missing _lib/');
    }
    const destFiles = fs.readdirSync(libDest).filter((f) => f.endsWith('.js')).sort();
    if (JSON.stringify(destFiles) !== JSON.stringify(libFiles)) {
      throw new Error(fn + ' _lib incomplete: has ' + destFiles.join(',')
        + ' expected ' + libFiles.join(','));
    }
  }

  fs.mkdirSync(outDir, { recursive: true });
  const manifest = { generatedAt: new Date().toISOString(), functions: {} };
  for (const fn of functions) {
    const files = walk(path.join(funcsDir, fn), '');
    const entries = files.map((f) => ({ name: f.rel, data: fs.readFileSync(f.abs) }));
    const zip = makeZip(entries);
    const zipPath = path.join(outDir, fn + '.zip');
    fs.writeFileSync(zipPath, zip);

    // 2) verify the package just written, from disk.
    const read = readZip(fs.readFileSync(zipPath));
    const names = Object.keys(read).sort();
    const expected = ['index.js', 'package.json']
      .concat(libFiles.map((f) => '_lib/' + f))
      .concat(fs.existsSync(path.join(funcsDir, fn, 'config.json')) ? ['config.json'] : []).sort();
    if (JSON.stringify(names) !== JSON.stringify(expected)) {
      throw new Error(fn + ' file list mismatch: ' + names.join(','));
    }
    for (const f of libFiles) {
      if (!read['_lib/' + f].equals(fs.readFileSync(path.join(libDir, f)))) {
        throw new Error(fn + ' _lib/' + f + ' differs from lib/' + f);
      }
    }
    const handlers = read['_lib/handlers.js'].toString('utf8');
    for (const kw of REQUIRED_KEYWORDS) {
      if (!handlers.includes(kw)) throw new Error(fn + ' missing keyword: ' + kw);
    }
    for (const name of names) {
      if (FORBIDDEN.some((re) => re.test(name))) throw new Error(fn + ' forbidden file: ' + name);
    }
    const sha256 = crypto.createHash('sha256').update(zip).digest('hex');
    manifest.functions[fn] = { file: fn + '.zip', bytes: zip.length, sha256, entries: names.length };
    console.log('deploy-zip ok: ' + fn + '.zip ' + zip.length + ' bytes sha256=' + sha256.slice(0, 16) + '… entries=' + names.length);
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log('deploy-zips: ' + functions.length + ' packages verified -> ' + outDir);
}
if (require.main === module) {
  try { main(); } catch (e) { console.error('make-deploy-zips FAILED:', e.message); process.exit(1); }
}
module.exports = { makeZip, readZip, crc32 };
