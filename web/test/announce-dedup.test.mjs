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
// 公告去重：置顶公告与活动同 activityId 只显一条，置顶优先且信息补全。
const DESC = 'AiCode：安卓上的 AI 编程助手，内置 Linux 终端。GitHub：https://github.com/jieapi/AiCode QQ 交流群：1107110698';
function fixture(annExtra) {
  const act = { id: 'act_1', title: 'AiCode 软件介绍', url: 'https://github.com/jieapi/AiCode',
    description: DESC, remark: 'QQ 交流群：1107110698', registerCount: 5, listedAt: '2026-12-24T22:25:00+08:00' };
  const ann = Object.assign({ id: 'ann_1', kind: 'activity', activityId: 'act_1', title: 'AiCode 软件介绍',
    content: DESC.slice(0, 90) + '…', sourceUrl: 'https://github.com/jieapi/AiCode',
    publishedAt: '2026-12-24T22:25:00+08:00' }, annExtra || {});
  const state = { stations: [], activities: [act], anns: [ann], actDemo: false };
  const fns = load(['communityDisplayName','communityKindOf','communityKindLabel','communityTypeLabel',
    'communityAnnFeed','communityAnnLinkedEntity','communityInviteCodeOf','communityFmtTime',
    'communityAnnKeyInfosMeta','communityAnnKeyInfos','communityAnnDetailFields','communityLinkKind',
    'communityLinkLabels','communityItemLinkUrl','communityRegisterCountOf','communityRegisterCountText',
    'communityIsDemoItem','communityRegisterUrl','communityRegisterUrlInfo','communityHostOf','communitySiteKey'],
    { communityState: state });
  return { act, ann, state, fns };
}
{
  const { fns } = fixture({ pinned: true, pinnedAt: '2026-12-25T14:01:44+08:00' });
  const feed = fns.communityAnnFeed();
  const rows = feed.filter(r => r.title === 'AiCode 软件介绍');
  ok(rows.length === 1, '置顶公告+活动只显一条,实际' + rows.length);
  ok(rows[0] && rows[0].pinned === true, '保留置顶条');
  ok(rows[0] && rows[0].text.indexOf('1107110698') >= 0, '列表正文含完整QQ群号');
  ok(rows[0] && rows[0].text.indexOf('https://github.com/jieapi/AiCode') >= 0, '列表正文含完整GitHub地址');
  ok(rows[0] && rows[0].text.indexOf('…') < 0, '列表正文无摘要截断号');
  const fields = fns.communityAnnDetailFields({ kind: 'ann', item: rows[0].item });
  const flat = fields.map(f => f[0] + '：' + f[1]).join('\n');
  ok(flat.indexOf('1107110698') >= 0, '详情含QQ群号');
  ok(flat.indexOf('https://github.com/jieapi/AiCode') >= 0, '详情含GitHub地址逐字');
  ok(flat.indexOf('QQ 交流群：1107110698') >= 0, '详情备注逐字');
  ok(flat.indexOf('5 次') >= 0, '详情计数不丢');
  ok(flat.indexOf('长期有效') >= 0, '详情有效期不丢');
}
{
  const { fns } = fixture({});
  const feed = fns.communityAnnFeed();
  const rows = feed.filter(r => r.title === 'AiCode 软件介绍');
  ok(rows.length === 1 && rows[0].kind === 'activity', '非置顶关联公告只显活动一条');
}
{
  // 旧云无 activityId，靠 sourceUrl 对上活动，置顶仍去重
  const { fns, ann } = fixture({ pinned: true, pinnedAt: '2026-12-25T14:01:44+08:00' });
  delete ann.activityId;
  const feed = fns.communityAnnFeed();
  ok(feed.filter(r => r.title === 'AiCode 软件介绍').length === 1, '旧云sourceUrl去重');
}
{
  // 同活动两条置顶公告只留最新置顶一条
  const { fns, state } = fixture({ pinned: true, pinnedAt: '2026-12-25T10:00:00+08:00' });
  state.anns.push({ id: 'ann_2', kind: 'activity', activityId: 'act_1', title: 'AiCode 软件介绍',
    content: '新公告', sourceUrl: 'https://github.com/jieapi/AiCode', pinned: true,
    pinnedAt: '2026-12-25T14:01:44+08:00', publishedAt: '2026-12-25T09:00:00+08:00' });
  const feed = fns.communityAnnFeed();
  const rows = feed.filter(r => r.title === 'AiCode 软件介绍');
  ok(rows.length === 1 && rows[0].item.id === 'ann_2', '同活动多置顶只留最新');
}
{
  const { fns, act } = fixture({ pinned: true, pinnedAt: '2026-12-25T14:01:44+08:00' });
  act.expiresAt = '2020-01-01T00:00:00+08:00';
  ok(fns.communityAnnFeed().filter(r => r.title === 'AiCode 软件介绍').length === 0, '过期活动置顶公告不显');
}
{
  const { fns, ann } = fixture({ pinned: true, pinnedAt: '2026-12-25T14:01:44+08:00' });
  ann.kind = 'station';
  ok(fns.communityAnnFeed().filter(r => r.title === 'AiCode 软件介绍').length === 2, '站点公告不误杀活动行');
}
{
  const { fns, ann, state } = fixture({ pinned: true, pinnedAt: '2026-12-25T14:01:44+08:00' });
  delete ann.activityId;
  state.activities.push({ id: 'act_2', title: '另一活动', url: 'https://github.com/jieapi/AiCode', description: 'x', listedAt: '2026-12-24T22:25:00+08:00' });
  ok(fns.communityAnnFeed().filter(r => r.kind === 'activity').length === 2, '多候选fail-open不抑制');
}
console.log('announce-dedup: ' + pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);
