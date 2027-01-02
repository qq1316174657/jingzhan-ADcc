import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const gwRs = readRustGatewaySource();
const protoRs = read('rust-core/src/protocol.rs');
const profJson = JSON.parse(read('web/src/client-profiles.json'));
const bwPy = read('scripts/build-web.py');
const m17 = read('web/src/modules/17-local-gateway.js');
const body = read('web/src/body.html');

assert.ok(gwRs.includes('was_running && (prev_bind == bind_addr || prev_port == req.port)')
  && gwRs.includes('e.kind() == std::io::ErrorKind::AddrInUse && req.port > 0')
  && gwRs.includes('for _attempt in 1..=20')
  && gwRs.includes('"portFallback": port_fallback')
  && m17.includes('res.portFallback && gwRuntime.port'),
  'XC-1: Same-port rebind + external AddrInUse port fallback & frontend port sync');

for (const key of ['cursorUa', 'clineUa', 'rooCodeUa', 'kiloCodeUa', 'copilotUa', 'grokCliUa', 'traeUa', 'qoderUa']) {
  assert.ok(typeof profJson[key] === 'string' && profJson[key].length > 5, `XC-2: client-profiles.json has ${key}`);
  assert.ok(bwPy.includes(`prof["${key}"]`), `XC-2: build-web.py enforces SSOT for ${key}`);
}
for (const sym of ['CURSOR_UA', 'CLINE_UA', 'ROO_CODE_UA', 'KILO_CODE_UA', 'COPILOT_UA', 'GROK_CLI_UA', 'TRAE_UA', 'QODER_UA']) {
  assert.ok(protoRs.includes(`pub const ${sym}:`), `XC-2: protocol.rs exports ${sym}`);
}
for (const opt of ['value="cursor"', 'value="cline"', 'value="roo"', 'value="kilo"', 'value="copilot"', 'value="grok-cli"', 'value="trae"', 'value="qoder"']) {
  assert.ok(body.includes(opt), `XC-2: body.html includes ${opt}`);
}

assert.ok(gwRs.includes('for field in ["summary", "content"]')
  && gwRs.includes('ev_type.starts_with("response.reasoning") && ev_type.ends_with(".done")')
  && gwRs.includes('format!("output:{}", oi)'),
  'XC-3: Responses reasoning & parallel tool output_index fallback');

assert.ok(gwRs.includes('hl == "api.xingchiapi.com" || hl.ends_with(".xingchiapi.com")'),
  'XC-4: Proactive stream-only detection for xingchiapi.com');

assert.ok(gwRs.includes('fn derive_models_url_from_api_base(')
  && gwRs.includes('async fn probe_single_upstream_chat_model(')
  && gwRs.includes('fn is_safe_followed_model_id(')
  && gwRs.includes('(404->follow:{})')
  && gwRs.includes('fn test_xingchi_upgrades_profiles_stream_only_and_reasoning_nonstream()'),
  'XC-5: Single-model 404 auto-follow with endpoint-stripping URL normalizer');

console.log('gateway-xingchi-upgrades 5/5');
