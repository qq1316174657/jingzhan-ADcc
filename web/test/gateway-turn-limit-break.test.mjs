import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const gwRs = readRustGatewaySource();
const m17 = read('web/src/modules/17-local-gateway.js');
const body = read('web/src/body.html');

let pass = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  pass++;
}

// 1. Per-session epoch rotation (fixes static route_key session_id bug)
ok(gwRs.includes('SESSION_EPOCH_MAP') && gwRs.includes('fn derive_epoch_uuids(') && gwRs.includes('fn bump_session_epoch('),
  'gateway tracks per-session epochs and derives isolated session UUIDs');
ok(gwRs.includes('record_session_epoch_turn(&rk, &session_fp, rot_at)'),
  'gateway proactively rotates session epoch before hitting 100 turns');

// 2. Lossless segmented turn folding (Chat / Anthropic / Responses / Gemini)
ok(gwRs.includes('fn fold_long_conversation_turns(') && gwRs.includes('fn is_tool_result_msg('),
  'gateway implements tool-boundary-safe segmented turn folding');
ok(gwRs.includes('fold_long_conversation_turns(&mut gj, "gemini"'),
  'Gemini native proxy also supports proactive & reactive turn folding');

// 3. SessionTurnLimit error classification + self-healing retry + failover
ok(gwRs.includes('UpstreamErrClass::SessionTurnLimit') && gwRs.includes('新开会话') && gwRs.includes('turn_limit_exceeded'),
  'gateway classifies 100-turn / start-new-session errors as SessionTurnLimit');
ok(gwRs.includes('->sess#{}+fold'),
  'gateway auto-retries with new session epoch + folded history before failing over');

// 4. Frontend control pane selector + config sync
ok(body.includes('id="gwOptTurnGuard"') && body.includes('无限续聊 (满80轮折卷)') && body.includes('onGwTurnGuardChange('),
  'body.html exposes clear unlimited continuation selector');
ok(!gwRs.includes('"session-id", "x-client-request-id"'),
  'router.rs does not pollute session fingerprint with per-request x-client-request-id');
ok(gwRs.includes('status == 500 && matches!(cls, UpstreamErrClass::ServerError)'),
  'translate.rs classifies HTTP 500 turn limit errors as SessionTurnLimit');
ok(gwRs.includes('pieces.into_iter().rev()') && gwRs.includes('let chunks = ((excess + step - 1) / step).max(1)'),
  'translate.rs uses reverse-priority recent archive retention & fixed-stride chunked folding');
ok(m17.includes('function onGwTurnGuardChange(') && m17.includes('turnLimitGuard:') && m17.includes('turnFoldThreshold:'),
  '17-local-gateway.js persists & syncs turnLimitGuard and turnFoldThreshold');

console.log(`gateway-turn-limit-break ${pass}/${pass}`);
