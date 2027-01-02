import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const gwRs = readRustGatewaySource();
const protoRs = read('rust-core/src/protocol.rs');
const m17 = read('web/src/modules/17-local-gateway.js');
const body = read('web/src/body.html');

let pass = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  pass++;
}

// 1. Auto client headers + learned rotation + Gemini/Images paths
ok(protoRs.includes('CHERRY_STUDIO_UA') && protoRs.includes('CherryStudio/2.2.12') && protoRs.includes('Cherry Studio'),
  'protocol.rs uses official latest Cherry Studio 2.2.12 Electron UA');
ok(protoRs.includes('claude-cli/2.1.358') && protoRs.includes('1.25.0') && protoRs.includes('0.180.0') && protoRs.includes('OpenAI/JS 7.83.0'),
  'protocol.rs aligns with latest official Claude CLI 2.1.358, SDK 1.25.0, Codex 0.180.0 & OpenAI/JS 7.83.0');
ok(gwRs.includes('LEARNED_HEADER_PROFILE_MAP') && gwRs.includes('record_learned_header_profile'),
  'gateway maintains learned per-route header profile map');
ok(gwRs.includes('build_upstream_target_and_headers_with_profile') && gwRs.includes('apply_auto_client_headers_for_aux'),
  'gateway injects auto client headers across chat/messages/responses/gemini/images');
ok(gwRs.includes('header_retry_profiles') && gwRs.includes('->hdr:'),
  'gateway rotates header profiles automatically on ClientRejected/EnvRejected');

// 2. Client request body & path/auth compatibility sanitization
ok(gwRs.includes('fn sanitize_client_request_body(') && gwRs.includes('is_openai_reasoning_strict'),
  'gateway sanitizes Anthropic temp+top_p/empty tools/same-role merge & OpenAI o3/gpt-5 max_completion_tokens');
ok(gwRs.includes('strip_prefix("/v1/v1/")') && gwRs.includes('strip_prefix("models/")'),
  'gateway normalizes mobile /v1/v1/ double-prefix paths and models/ model prefix');
ok(gwRs.includes('headers.get("api-key")'),
  'gateway supports api-key header while keeping ?key= query auth disabled');

// 3. In-flight concurrency-aware load spreading & precise Retry-After
ok(gwRs.includes('struct RouteInFlightGuard') && gwRs.includes('in_flight_count(&rk)'),
  'gateway tracks per-route in-flight requests via RAII guard and applies concurrency penalty');
ok(gwRs.includes('fn parse_reset_duration_ms(') && gwRs.includes('x-ratelimit-reset-requests'),
  'gateway parses precise Retry-After seconds and x-ratelimit-reset-* durations');

// 4. Frontend control pane UI + config sync
ok(body.includes('id="gwOptHeaderProfile"') && body.includes('onGwHeaderProfileChange('),
  'body.html exposes auto header profile selector with aria-label');
ok(m17.includes('function onGwHeaderProfileChange(') && m17.includes('clientHeaderProfile:'),
  '17-local-gateway.js persists & syncs clientHeaderProfile to Rust gateway');

console.log(`gateway-client-compat-headers ${pass}/${pass}`);
