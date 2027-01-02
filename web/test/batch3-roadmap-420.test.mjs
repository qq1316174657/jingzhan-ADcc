import fs from 'node:fs';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';
import assert from 'node:assert/strict';

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const m01 = read('../src/modules/01-core-bridge-state.js');
const m02 = read('../src/modules/02-views-render.js');
const m07 = read('../src/modules/07-station-modals-accounts.js');
const m17 = read('../src/modules/17-local-gateway.js');
const m22 = read('../src/modules/22-account-desk.js');
const body = read('../src/body.html');
const css08 = read('../src/styles/08-consistency.css');
const gwRs = readRustGatewaySource();

let passed = 0, failed = 0;
const check = (cond, name) => { if (cond) passed++; else { failed++; console.error('FAIL:', name); } };

check(/function clearAcctLoginFaults\(/.test(m01) && /function recordAcctCheckinDay\(/.test(m01) && /function getAcctCheckinDays30d\(/.test(m01),
  'Audit B2-1: 30d checkin day recorder & login fault cleanup in 01');
check(/getAcctCheckinDays30d\(root, a\)/.test(m02),
  'Audit B2-2: computeStationCheckinStats merges 0-delta checkin days');
check(/clearAcctLoginFaults\(st, target\)/.test(m07) && /clearAcctCheckinDays\(delSt, a\)/.test(m07),
  'Audit B2-3: deleteAccount & doDelete clean health/checkin caches');
check(/MirrorBgScheduler\.begin\('recover'\)/.test(m22) && /if \(isAppLockedNow\(\)\) \{ lockedStop=true; break; \}/.test(m22),
  'Audit B2-4: batchRecover uses MirrorBgScheduler & aborts on app lock');
check(!/（样本不足）\)/.test(m22) && /，样本不足/.test(m22) && /max-width:100%; overflow:hidden; text-overflow:ellipsis;/.test(css08),
  'Audit B2-5: health single-paren formatting & select narrow-screen overflow guard');
check(/未知价格（不默认免费）/.test(m22) && /生效策略：/.test(m22) && /禁止进入 auto\/ 聊天池/.test(m22) &&
  /实际命中仍受运行时熔断与实时健康度影响/.test(m22),
  '4.2.0-01: inspectRoute explains policy, unknown pricing, image exclusion & preview boundary');
check(/pub struct ModelPolicyRule/.test(gwRs) && /fn effective_policy_for_model\(/.test(gwRs) &&
  /fn route_price_sort_key\(/.test(gwRs) && /\(1, u64::MAX, r\.cost_tier\)/.test(gwRs) && /1e15_f64/.test(gwRs) &&
  /fn route_expiry_sort_key\(/.test(gwRs) && /fn route_stability_penalty\(/.test(gwRs),
  '4.2.0-02 Rust: ModelPolicyRule, unknown-price-last, expiry/stability/priority strategies');
check(/id="gwPolicyDesk"/.test(body) && /function addGwModelPolicy\(/.test(m17) && /function gwMatchModelPolicy\(/.test(m17),
  '4.2.0-02 Web: model independent policy UI & matcher');
check(/pub struct GatewayClientRule/.test(gwRs) && /struct ClientBudgetGuard/.test(gwRs) &&
  /impl Drop for ClientBudgetGuard/.test(gwRs) && /client_key_revoked/.test(gwRs) &&
  /client_model_forbidden/.test(gwRs) && /client_budget_exceeded/.test(gwRs) &&
  /build_models_list_json_for_client/.test(gwRs) && /client_usage: BTreeMap/.test(gwRs),
  '4.2.0-03 Rust: client auth/revoke, model scope, RAII budget reserve/settle/rollback & persistence');
check(/cred_gateway_clients/.test(m17) && /delete copy\.apiKey;/.test(m17) &&
  /id="gwClientDesk"/.test(body) && /function addGwClient\(/.test(m17) && /function toggleRevokeGwClient\(/.test(m17),
  '4.2.0-03 Web: client keys stored only in encrypted Store, UI issue/copy/revoke/delete');
check(/pub ttft_ms: u64/.test(gwRs) && /pub prompt_tokens: u64/.test(gwRs) &&
  /pub failover_reason: String/.test(gwRs) && /pub client_name: String/.test(gwRs) &&
  /pub policy_used: String/.test(gwRs) && /fn failover_reason_from_trail\(/.test(gwRs),
  '4.2.0-04 Rust: GatewayLogItem extended with TTFT, tokens, failoverReason, clientName, policyUsed');
check(/TTFT /.test(m17) && /回退链：/.test(m17) && /lg\.policyUsed/.test(m17),
  '4.2.0-04 Web: renderGatewayLogs displays TTFT, usage, failover reason, client & policy');
check(/fn test_420_model_policy_and_unknown_price_not_free/.test(gwRs) &&
  /fn test_420_client_auth_scope_budget_reserve_settle_rollback_restart/.test(gwRs) &&
  /fn test_420_request_log_details_and_no_secret_leak/.test(gwRs),
  '4.2.0-04 Rust tests: all 3 new regression unit tests present');

console.log(`batch3-roadmap-420 ${passed}/${passed + failed}`);
if (failed) process.exit(1);
