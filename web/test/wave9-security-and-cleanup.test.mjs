import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const m02 = read('web/src/modules/02-views-render.js');
const m09 = read('web/src/modules/09-native-ops-backup.js');
const ma = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const mnk = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const cb = read('cloudbase/community-cloud/lib/handlers.js');
const httpRs = read('rust-core/src/http.rs');
const gwRs = readRustGatewaySource();

assert.ok(m02.includes("typeof openCommunity===\\'function\\'"), 'REL-01a');
assert.ok(!/try\s*\{\s*else if/.test(m09), 'REL-01b');
assert.ok(ma.includes('"firebaseapp.com"') && ma.includes('"net.au"') && !ma.includes('ra.equals(rb) && pa[pa.length - 2].length() >= 3'), 'NW-01');
assert.ok(mnk.includes('passBoundTarget') && mnk.includes('readBoundWebDavPassword(') && m09.includes('_wdTargetChanged'), 'NW-02');
assert.ok(cb.includes('const approveCond = {') && cb.includes('hash: row.hash,') && cb.includes('const transferred = await casWhere(') && cb.includes("'pack_owner_conflict'"), 'CLOUD-01/02');
assert.ok(gwRs.includes('rest.as_bytes().len() >= 7 && rest.as_bytes()[..7].eq_ignore_ascii_case(b"bearer ")') && !gwRs.includes('rest[..7].eq_ignore_ascii_case'), 'GW-UTF8');
assert.ok(gwRs.includes('fn try_reserve_for_request(') && gwRs.includes('fn cap_request_tokens_to_budget(') && gwRs.includes('fn mark_upstream_sent(&mut self)') && gwRs.includes('static STATE_PERSIST_LOCK:') && gwRs.includes('static STATE_PERSIST_FAILED:') && gwRs.includes('if STATE_FILE_CORRUPT.load(Ordering::Acquire) { return; }'), 'GWB-01~05');
assert.ok(httpRs.includes('list.iter().any(|sa| is_disallowed_ip(sa.ip()))') && httpRs.includes('fail-closed 拦截'), 'FB-01');

console.log('wave9-security-and-cleanup 8/8');
