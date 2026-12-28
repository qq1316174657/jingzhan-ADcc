// 生成 station-packs/index.json：综合 GitHub 成熟签到方式的方法模板索引。
// 来源只借鉴接口事实（AGPL 不抄代码）；每条 reviewed 后才进索引，
// App 端再验 reviewed/status/sourceRepo 白名单/hash，未审不可见。
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export function canonicalJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(v[k])).join(',') + '}';
}
export const packHash = o => crypto.createHash('sha256').update(canonicalJson(o), 'utf8').digest('hex');

const AAH = 'https://github.com/qixing-jk/all-api-hub';
const ARC = 'https://github.com/millylee/anyrouter-check-in';
const NAC = 'https://github.com/JINGTU0V0/newapi-checkin';
const NEWAPI = 'https://github.com/QuantumNous/new-api';
const SUB2 = 'https://github.com/Wei-Shaw/sub2api';
const VOAPI = 'https://github.com/VoAPI/VoAPI';
const ONEAPI = 'https://github.com/songquanpeng/one-api';

const T = (id, name, method, siteTypes, sourceRepo, sourceLicense, extra = {}) => ({
  packId: id, version: '1.0.0', reviewed: true, status: 'active',
  sourceRepo, sourceLicense,
  template: { id, name, version: '1.0.0', method, siteTypes, ...extra },
});
const items = [
  T('gh-new-api-checkin', 'New API 标准签到', 'api_checkin', ['new-api', 'newapi'], NEWAPI, 'AGPL-3.0 facts-only',
    { statusPath: '/api/user/checkin', actionPath: '/api/user/checkin', description: 'New API 上游标准签到端点，社区广泛验证' }),
  T('gh-one-api-signin', 'One API 签到', 'sign_in', ['one-api'], ONEAPI, 'MIT',
    { statusPath: '/api/user/checkin', actionPath: '/api/user/sign_in', description: 'One API 家族 sign_in 式签到' }),
  T('gh-anyrouter-signin', 'AnyRouter 签到', 'sign_in', ['anyrouter'], ARC, 'BSD-2-Clause',
    { domains: ['anyrouter.top', '*.anyrouter.top'], statusPath: '/api/user/self', actionPath: '/api/user/sign_in',
      claimedWhen: 'resp.data.checked_in == true', uncheckedWhen: 'resp.data.checked_in == false',
      okWhen: 'resp.success == true', alreadyWhen: 'resp.data.checked_in == true',
      description: 'AnyRouter 显式 POST sign_in（anyrouter-check-in 社区验证）' }),
  T('gh-agentrouter-self', 'AgentRouter 访问触发', 'self_trigger', ['agentrouter'], ARC, 'BSD-2-Clause',
    { domains: ['agentrouter.org', '*.agentrouter.org'], visitPath: '/api/user/self',
      description: 'AgentRouter 无独立签到 API，访问 self 自动触发（社区验证）' }),
  T('gh-veloera-checkin', 'Veloera 签到', 'api_checkin', ['veloera'], AAH, 'AGPL-3.0 facts-only',
    { statusPath: '/api/user/checkin', actionPath: '/api/user/checkin', description: 'Veloera 为 New API 下游，标准签到端点（All API Hub 兼容桶）' }),
  T('gh-donehub-checkin', 'DoneHub 签到', 'api_checkin', ['done-hub', 'one-hub'], AAH, 'AGPL-3.0 facts-only',
    { statusPath: '/api/user/checkin', actionPath: '/api/user/checkin', description: 'one-hub/DoneHub 家族标准签到（All API Hub 兼容桶）' }),
  T('gh-sub2api-page', 'Sub2API 页面签到', 'page', ['sub2api', 'sub2'], SUB2, 'LGPL-3.0 facts-only',
    { pagePath: '/checkin/', description: 'Sub2API 独立 JWT 鉴权，页面自定义词点击签到' }),
  T('gh-voapi-page', 'VoAPI 页面签到', 'page', ['voapi'], VOAPI, 'facts-only',
    { pagePath: '/checkin', description: 'VoAPI 新版与 common 适配不兼容，页面兜底（All API Hub 兼容关系）' }),
  T('gh-claim-generic', '通用领取式签到', 'claim', ['new-api', 'newapi', 'one-api'], NAC, 'facts-only',
    { statusPath: '/api/user/check-in', actionPath: '/api/user/check-in',
      claimedWhen: 'resp.data.checked_in == true', uncheckedWhen: 'resp.data.checked_in == false',
      okWhen: 'resp.data.checked_in == true', alreadyWhen: 'resp.data.checked_in == true',
      rewardPath: 'data.reward_points', description: 'claim 模式直调领取（newapi-checkin 声明模式）' }),
  T('gh-visit-generic', '首访即领', 'visit', ['new-api', 'newapi'], NAC, 'facts-only',
    { visitPaths: ['/dashboard/overview', '/keys'], description: '首访/首登发额站型，delta 裁定' }),
  T('gh-relogin-generic', '重登即签', 'relogin', ['new-api', 'newapi'], ARC, 'BSD-2-Clause',
    { statusPath: '/api/user/checkin', description: '登录即签到站型，退出重登触发' }),
  T('gh-proof-page', '人机验证站页面兜底', 'proof', ['new-api', 'newapi', 'sub2api', 'sub2', 'voapi'], NAC, 'facts-only',
    { pagePath: '/checkin/', description: 'proof/ocr 反自动化模式无执行器，前台页面自定义词兜底，不假装能签' }),
];
for (const it of items) it.hash = packHash(it.template);
const index = { schemaVersion: 2, seq: 1, generatedAt: '2026-12-25T00:00:00Z', items, tombstones: [] };
const out = path.join(root, 'station-packs', 'index.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(index, null, 2) + '\n');
console.log('station-packs/index.json items=' + items.length);
