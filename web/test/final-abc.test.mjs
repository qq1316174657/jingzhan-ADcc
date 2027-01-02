// 最终包 A/B/C 红测试：模型不显示全查 / 真实测逐个 / 网关聚合。
import fs from 'node:fs';
import { readRustGatewaySource } from './_rust-gateway-src.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..', '..');
const src = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) pass++; else { fail++; console.log('FAIL', l); } };
const m01 = src('web/src/modules/01-core-bridge-state.js');
const m02 = src('web/src/modules/02-views-render.js');
const m03 = src('web/src/modules/03-adapters-refresh.js');
const m05 = src('web/src/modules/05-connectivity-probe.js');
const m07 = src('web/src/modules/07-station-modals-accounts.js');
const m10 = src('web/src/modules/10-shared-core-tools.js');
const m12 = m10;
const m17 = src('web/src/modules/17-local-gateway.js');
const gw = readRustGatewaySource();

// A 模型不显示
ok(/out\.count\s*=/.test(m03) && /filteredDeleted/.test(m03), 'A1 apply 回 post-filter count/filteredDeleted');
ok(/catRes\.count/.test(m03), 'A2 单拉提示用 post-filter count 不用 res.models.length 冒充');
ok(!/count: r\.models\.length/.test(m03) && !/totalM \+= r\.models\.length/.test(m03), 'A3 批量/重试计数 post-filter');
ok(/function stationModelsOf\(/.test(m01), 'A4 有效模型 helper（账号目录兜底）');
ok(/stationModelsOf\(st, actA\)/.test(m02), 'A5 详情可用模型行用有效模型');
ok(/modelsFilteredDeleted/.test(m02), 'A6 全被删除过滤时详情明示不回点按拉取');
ok(/pullAcctId/.test(m03), 'A7 拉取捕获账号，切换账号不串写');
ok(/saveNow: true/.test(m03.slice(m03.indexOf('async function pullModelsOne'), m03.indexOf('async function refreshCurrentModels'))), 'A8 单拉成功立即落盘');
ok(/syncDetailInPlace\(id\)/.test(m03.slice(m03.indexOf('async function pullModelsOne'), m03.indexOf('async function refreshCurrentModels'))), 'A9 拉完直接回写详情不只靠 rAF');
ok(!/catalog = fetched\.models\.slice\(\)/.test(m05) && !/models = fetched\.models\.slice\(\)/.test(m10), 'A10 预拉目录 post-filter（已删模型不进实测）');

// B 真实测逐个
ok(!/MAX_VERIFY_PER_ACCT/.test(m05), 'B1 全模型实测无 80 上限');
ok(!/wrappedReason/.test(m05), 'B2 全模型实测无连续失败提前收尾跳过');
ok(!/chatModels\.slice\(0, 60\)/.test(m10) && !/stInfo\.wrapped/.test(m10), 'B3 聊天全部测无 60 上限/无收尾跳过');
ok(!/ks\.slice\(0, 3\)/.test(m10) && !/Math\.min\(keys\.length, 3\)/.test(m05), 'B4 逐钥不截 3 把');
ok(/SKIP_KINDS|isNeutralSkipKind/.test(m05), 'B5 中性跳过类型白名单显式');
ok(!/ki\.kind !== 'chat' && ki\.kind !== 'embedding'/.test(m12), 'B6 OCR/视觉/3D 不中性跳过（真发）');
ok(/probeUserId/.test(m05.slice(m05.indexOf('async function probeNonChatKind'), m05.indexOf('async function probeWithEscalationInner'))), 'B7 向量真测带身份 uid');
ok(/_budget: \{ left: PROBE_REQ_CAP \* 2/.test(m05) || /PROBE_REQ_CAP \+ 18/.test(m05), 'B8 逐模型预算不掐断结论');

// C 网关聚合
ok(!/candidates\.len\(\)\.min\(6\)/.test(gw), 'C1 失败转移不截 6 候选');
ok(/502 \| 503 \| 504/.test(gw), 'C2 网关型 5xx 自动转移换可用');
ok(/ClientRejected => \{[\s\S]{0,900}?record_failure_cooldown/.test(gw), 'C3 身份被拒真实失败降权冷却不粘首选');
ok(/FAIL_STREAK_MAP/.test(gw.slice(gw.indexOf('let mut affinity_hit'), gw.indexOf('let mut affinity_hit') + 900)), 'C4 亲和不粘最近失败候选');
ok(/chatOk/.test(gw) && /stream/.test(gw.slice(gw.indexOf('pub fn gateway_self_test_json'), gw.indexOf('pub fn gateway_self_test_json') + 6000)), 'C5 自测真发流式聊天同口径');
ok(/chatModelHealth/.test(m17.slice(m17.indexOf('function buildGatewayRoutesPayload'), m17.indexOf('function summarizeGwRouteGroups'))), 'C6 选模健康实时进路由载荷');
ok(/lastStatus >= 400|lastStatus > 0 && gs\.lastStatus/.test(m17.slice(m17.indexOf('function applyGwStationStatsWriteback'), m17.indexOf('function gatewayAllowPrivate'))), 'C7 网关真实失败回写健康降权');
ok(/chatOk/.test(m17), 'C8 自测文案报真实聊天结果');

console.log(`final-abc: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
