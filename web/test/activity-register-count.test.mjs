// 活动注册次数修复：幂等键格式与云端校验一致 + 各入口计数显示。
// 根因：App 幂等键 dev-<uuid>:activity:act_<40hex> 带冒号且 94 字符，
// 云端 /^[A-Za-z0-9_-]{8,80}$/ 直接 400，活动计数永远 0。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'modules');
const src19 = fs.readFileSync(path.join(root, '19-community.js'), 'utf8');
function extract(name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\(');
  const m = re.exec(src19);
  if (!m) throw new Error('未找到函数 ' + name);
  let i = src19.indexOf('{', m.index);
  let depth = 0; const start = m.index;
  let inStr = null, inLine = false, inBlock = false, esc = false, inRe = false, inCls = false, prev = '';
  for (; i < src19.length; i++) {
    const c = src19[i], n = src19[i + 1] || '';
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === inStr) { inStr = null; prev = c; } continue; }
    if (inRe) {
      if (esc) esc = false; else if (c === '\\') esc = true;
      else if (c === '[') inCls = true; else if (c === ']') inCls = false;
      else if (c === '/' && !inCls) { inRe = false; prev = '/'; }
      continue;
    }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    if (c === '/' && (prev === '' || '=(:,!&|?{};+-*%<>~^'.includes(prev))) { inRe = true; inCls = false; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src19.slice(start, i + 1); }
    if (!/\s/.test(c)) prev = c;
  }
  throw new Error('提取不完整 ' + name);
}
function load(names, globals) {
  const ctx = vm.createContext(Object.assign(
    { console, Promise, Date, Math, JSON, URL, diagSwallow: () => {} }, globals || {}));
  vm.runInContext(names.map(extract).join('\n'), ctx);
  const out = {};
  for (const n of names) out[n] = ctx[n];
  return out;
}
let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) pass++;
  else { fail++; console.log('FAIL', label); }
}

const CLOUD_IDEM_RE = /^[A-Za-z0-9_-]{8,80}$/;
{
  const { registerClickIdempotencyKey } = load(['registerClickIdempotencyKey']);
  const dev = 'dev-123e4567-e89b-12d3-a456-426614174000';
  const act = 'act_00f985dd1cb50014a280a21a84213f87fa50ad56';
  const st = 'st_6e1b0b78acb33a0a1aaad566cd58f580fd0e2f23';
  const k1 = registerClickIdempotencyKey(dev, 'activity', act);
  ok(CLOUD_IDEM_RE.test(k1), '活动幂等键过云端校验: ' + k1);
  ok(CLOUD_IDEM_RE.test(registerClickIdempotencyKey(dev, 'station', st)), '站点幂等键过云端校验');
  ok(k1 === registerClickIdempotencyKey(dev, 'activity', act), '同设备同目标幂等键稳定');
  ok(k1 !== registerClickIdempotencyKey(dev, 'station', act), 'kind 不同键不同');
  ok(k1 !== registerClickIdempotencyKey('dev-other', 'activity', act), '设备不同键不同');
  ok(k1 !== registerClickIdempotencyKey(dev, 'activity', 'act_1099acbda3f018c1122e3d03869f835ef1caa237'), '目标不同键不同');
  ok(k1.indexOf(dev) < 0, '幂等键不带 deviceId 明文');
}
{
  const { communityRegisterCountText, communityRegisterCountOf } =
    load(['communityLinkKind', 'communityLinkLabels', 'communityItemLinkUrl', 'communityRegisterCountOf', 'communityRegisterCountText']);
  ok(communityRegisterCountText({ registerCount: 3 }, false) === '去注册点击 3 次', '数字计数');
  ok(communityRegisterCountText({}, false) === '去注册点击 0 次', '缺字段兜底 0');
  ok(communityRegisterCountText({ registerCount: null }, false) === '去注册点击 0 次', 'null 兜底 0');
  ok(communityRegisterCountText({ registerCount: '7' }, false) === '去注册点击 7 次', '字符串计数强转');
  ok(communityRegisterCountText({ registerCount: -2 }, false) === '去注册点击 0 次', '负数钳 0');
  ok(communityRegisterCountText({ registerCount: 2.9 }, false) === '去注册点击 2 次', '小数取整');
  ok(communityRegisterCountOf({ registerCount: 'x' }) === 0, '脏值兜底 0');
}
{
  const { communityLinkKind, communityLinkLabels, communityRegisterCountText } =
    load(['communityLinkKind', 'communityLinkLabels', 'communityItemLinkUrl', 'communityRegisterCountOf', 'communityRegisterCountText']);
  ok(communityLinkKind('https://github.com/jieapi/AiCode') === 'download', 'GitHub 仓库识别下载');
  ok(communityLinkKind('https://github.com/a/b/releases') === 'download', 'GitHub Releases 识别下载');
  ok(communityLinkKind('https://www.github.com/a/b/releases/download/v1/app.apk') === 'download', 'GitHub 直链识别下载');
  ok(communityLinkKind('https://github.com/login') === 'register', 'GitHub 登录页不误判');
  ok(communityLinkKind('https://github.com/someuser') === 'register', 'GitHub 个人页不误判');
  ok(communityLinkKind('https://workbuddy.ai/invite?code=x') === 'register', '普通邀请识别注册');
  ok(communityLinkKind('https://example.com/app.apk') === 'download', '直链文件识别下载');
  ok(communityLinkKind('not a url') === 'register', '脏链接回落注册');
  const dl = communityLinkLabels('https://github.com/jieapi/AiCode');
  ok(dl.link === '下载链接' && dl.action === '去下载' && dl.verb === '去下载点击', '下载文案三件套');
  const rg = communityLinkLabels('https://a.example/register?aff=1');
  ok(rg.link === '邀请链接' && rg.action === '去注册' && rg.verb === '去注册点击', '注册文案三件套');
  ok(communityRegisterCountText({ url: 'https://github.com/a/b', registerCount: 2 }, false) === '去下载点击 2 次', 'GitHub 计数文案去下载点击不冒充真下载');
  ok(communityRegisterCountText({ url: 'https://a.example/invite', registerCount: 2 }, false) === '去注册点击 2 次', '邀请计数文案去注册点击不冒充真注册');
}
// 各入口源码接线：公告 feed 行、公告详情、活动列表、我的投稿都显示计数
ok(/communityAnnHtml[\s\S]{0,4000}communityRegisterCountText/.test(src19), '公告 feed 行显示注册次数');
ok(/communityReportRegisterClick[\s\S]{0,3000}communityMountAnnDetail/.test(src19), '点击回写刷新详情抽屉');
console.log(`activity-register-count: ${pass} pass, ${fail} fail`);
if (fail) process.exit(1);
