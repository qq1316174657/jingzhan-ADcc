import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const GW_DIR = path.join(ROOT, 'rust-core/src/gateway');

let pass = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  pass++;
}

ok(!fs.existsSync(path.join(ROOT, 'rust-core/src/gateway.rs')), 'legacy single gateway.rs removed (no rustc E0761 conflict)');
const expectedFiles = ['mod.rs', 'budget.rs', 'http_framing.rs', 'router.rs', 'translate.rs', 'handlers.rs', 'tls.rs', 'tests.rs'];
for (const f of expectedFiles) {
  ok(fs.existsSync(path.join(GW_DIR, f)), `gateway submodule exists: ${f}`);
}

const modRs = fs.readFileSync(path.join(GW_DIR, 'mod.rs'), 'utf8');
for (const f of expectedFiles.filter((x) => x !== 'mod.rs')) {
  ok(modRs.includes(`include!("${f}");`), `mod.rs includes ${f}`);
}

const testsRs = fs.readFileSync(path.join(GW_DIR, 'tests.rs'), 'utf8');
ok(testsRs.trimStart().startsWith('#[cfg(test)]'), 'tests.rs starts with #[cfg(test)] for prebuild zero-unwrap gate');

const allGw = readRustGatewaySource();
for (const sym of [
  'pub fn gateway_start_json',
  'pub fn gateway_stop_json',
  'pub fn gateway_sync_routes_json',
  'pub fn gateway_dry_run_route_json',
  'async fn read_line_bounded',
  'struct ClientBudgetGuard',
  'async fn handle_proxy_post',
  'async fn handle_embeddings_proxy',
  'async fn handle_images_proxy',
  'async fn handle_gemini_native_proxy',
]) {
  ok(allGw.includes(sym), `symbol preserved across gateway/: ${sym}`);
}

console.log(`wave3-rust-gateway-modular ${pass}/${pass}`);
