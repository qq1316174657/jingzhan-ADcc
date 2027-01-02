import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const gwRs = readRustGatewaySource();
const jniRs = read('rust-core/src/jni_bridge.rs');
const gwDel = read('native-patch/src/com/adcc/relaypreview/GatewayDelegate.java');
const body = read('web/src/body.html');
const css08 = read('web/src/styles/08-consistency.css');
const m17 = read('web/src/modules/17-local-gateway.js');
const c19 = read('web/src/modules/19-community.js');

assert.ok(gwRs.includes('static ACTIVE_REQUESTS: Lazy<DashMap<u64, ActiveRequestEntry>>')
  && gwRs.includes('impl Drop for ActiveRequestGuard')
  && gwRs.includes('"activeRequests": snapshot_active_requests()')
  && gwRs.includes('first_sse_chunk_at.unwrap_or_else(now_ms).saturating_sub(req_t0)')
  && gwRs.includes('let _active_emb_guard = ActiveRequestGuard::begin(')
  && gwRs.includes('let _active_img_guard = ActiveRequestGuard::begin(')
  && gwRs.includes('_active_gem_guard.mark_streaming(now_ms().saturating_sub(t0), "streaming")')
  && body.includes('id="gwActiveLogsBox"')
  && m17.includes('function renderGwActiveRequestsBoard()'),
  'OBS-1: Real-time active requests + real first-chunk TTFT');

assert.ok(m17.includes('var _gwPollBusy = false;')
  && m17.includes('}, 1000);')
  && m17.includes("var _gwLastActiveSig = '';")
  && m17.includes("var _gwLastBreakerSig = '';")
  && m17.includes("var _gwLastAnalyticsSig = '';"),
  'OBS-2: Fast 1s anti-overlap polling + signature short-circuits');

assert.ok(gwRs.includes('struct TailTapStream<S>')
  && gwRs.includes('buf.len() > 65536')
  && gwRs.includes('fn scan_json_u64_key(')
  && gwRs.includes('extract_sse_cached_tokens_from_bytes(&first_bytes, &tapped_tail)')
  && gwRs.includes('prompt_cache_hit_tokens')
  && gwRs.includes('cached_tokens: gem_cached_toks')
  && !gwRs.includes('extract_sse_cached_tokens_from_bytes(&first_bytes, b"")'),
  'OBS-3a: 64KB TailTapStream + truncated-line cached_tokens fallback + Gemini cached_tokens');

assert.ok(m17.includes('if (cT < 1 || totalMs < 100) return 0;')
  && m17.includes('return totalMs;')
  && m17.includes("var mdlStripped = mdl.replace(/^auto\\//i, '').trim();")
  && m17.includes("_foTrim !== _attTrim && (_foTrim.indexOf('->') >= 0 || lg.failoverUsed)")
  && m17.includes("'输出 TPS / 缓存命中'")
  && m17.includes("'均速 ' + esc(_avgTpsTxt)"),
  'OBS-3b: True end-to-end output TPS (matching relay sites), auto/ arrow dedupe & single-station foLine dedupe');

assert.ok(gwRs.includes('fn sanitize_http_header_value(')
  && gwRs.includes('fn get_cached_models_list_string(')
  && gwRs.includes('clean_path == "/v1beta/models"')
  && gwRs.includes('const MAX_PREAUTH_PER_LOOPBACK_IP: usize = 32;')
  && gwRs.includes('let is_tiny_probe_cap = req_max_out.map(|n| n <= 32).unwrap_or(false);')
  && gwRs.includes('saw_terminal_ok: bool'),
  'OBS-4: RFC 7230 ASCII headers, cached O(N) /v1/models, loopback concurrency & short-probe compatibility');

assert.ok(c19.includes('function communityCanonicalSiteKey(')
  && c19.includes("if (!communityDemoByKind('station') && Array.isArray(communityState.stations))")
  && c19.includes('function communitySyncSharePanelData()')
  && c19.includes('if (communityState.shareOpen) communitySyncSharePanelData();'),
  'OBS-5: Community share status persists accurately across station delete & re-add');

assert.ok(gwRs.includes('fn snapshot_breakers_and_cooldowns(')
  && gwRs.includes('pub fn gateway_unblock_route_json(')
  && jniRs.includes('"gateway_unblock_route" => crate::gateway::gateway_unblock_route_json(payload_json)')
  && gwDel.includes('"gateway_unblock_route".equals(cmd)')
  && m17.includes('function _gwBindBreakerBoardClick(box)')
  && m17.includes('data-unblock-key="')
  && css08.includes('@keyframes gwLiveDotFade') && !css08.includes('-webkit-backdrop-filter'),
  'OBS-6: Breaker board + stable-key unblock + GPU-only CSS');

console.log('gateway-realtime-observability 7/7');
