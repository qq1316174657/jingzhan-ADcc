// 投稿长按编辑/删除 + 编辑重审（Web 册）：抽真实函数实跑。
// 口径（用户拍板）：旧内容不先下架，编辑待审期间旧版照常展示；
// 通过原子替换、拒绝旧版保留，注册次数全程保留。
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
  out._ctx = ctx;
  return out;
}
let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) pass++;
  else { fail++; console.log('FAIL', label); }
}
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/* ---- 可编辑口径：已上架/待审/待人工/已拒绝/已过期可编辑；
        已下架/失败/发送中/无云端 id 不可编辑（只删） ---- */
{
  const { communityMineCanEdit } = load(['communityMineCanEdit'], {});
  for (const st of ['listed', 'approved', 'pending', 'needs_human', 'rejected', 'auto_rejected', 'expired']) {
    ok(communityMineCanEdit({ submissionId: 's1', status: st }) === true, 'canEdit ' + st);
  }
  for (const st of ['delisted', 'failed', 'unknown', 'sending', 'demo_pending', 'duplicate']) {
    ok(communityMineCanEdit({ submissionId: 's1', status: st }) === false, 'cannotEdit ' + st);
  }
  ok(communityMineCanEdit({ status: 'listed' }) === false, '无 submissionId 不可编辑');
  ok(communityMineCanEdit(null) === false, 'null 不可编辑');
}

/* ---- 预填：待审版优先（最新待审为底），其次 payload，其次本地记录 ---- */
{
  const { communityMineEditPrefill } = load(['communityMineEditPrefill'], {});
  const listed = {
    kind: 'station', submissionId: 's1', status: 'listed', name: '旧名',
    url: 'https://demo.example.com', stationKind: 'charity', type: 'newapi',
    inviteUrl: 'https://demo.example.com/register?aff=u1', remark: '旧备注',
    note: '签到方式：接口签到', editSeq: 2, editStatus: 'needs_human',
    pendingEdit: {
      name: '待审名', url: 'https://new.example.com', stationKind: 'paid',
      type: 'sub2api', inviteUrl: 'https://new.example.com/register?aff=u2',
      remark: '待审备注', note: '待审说明',
    },
  };
  const f = communityMineEditPrefill(listed);
  ok(f.name === '待审名' && f.url === 'https://new.example.com' &&
     f.stationKind === 'paid' && f.type === 'sub2api' &&
     f.inviteUrl.endsWith('aff=u2') && f.remark === '待审备注' && f.note === '待审说明',
     '站点预填以待审版为底 got=' + JSON.stringify(f));
  const noPending = communityMineEditPrefill(Object.assign({}, listed, { pendingEdit: null }));
  ok(noPending.name === '旧名' && noPending.remark === '旧备注', '无待审版预填旧版');
  const fromPayload = communityMineEditPrefill({
    kind: 'station', submissionId: 's2', status: 'listed', name: '站名',
    url: 'https://a.example.com',
    payload: { name: '站名', url: 'https://a.example.com', stationKind: 'paid', inviteUrl: 'https://a.example.com/register?aff=p', remark: 'payload备注', note: 'payload说明' },
  });
  ok(fromPayload.inviteUrl.endsWith('aff=p') && fromPayload.remark === 'payload备注',
     '本地记录缺字段时预填 payload');
  const act = communityMineEditPrefill({
    kind: 'activity', submissionId: 's3', status: 'listed', name: '旧活动',
    url: 'https://promo.example.com/x?aff=1', description: '旧说明',
    inviteCode: 'CODE1', remark: '旧备注', expiresAt: '2026-12-31T15:59:59.000Z',
    pendingEdit: {
      title: '待审活动', description: '待审说明', url: 'https://promo.example.com/y?aff=2',
      inviteCode: 'CODE2', remark: '待审备注', expiresAt: null, category: 'welfare',
    },
  });
  ok(act.title === '待审活动' && act.inviteCode === 'CODE2' && act.expiresAt === '' &&
     act.category === 'welfare', '活动预填待审版+空有效期 got=' + JSON.stringify(act));
  const actDate = communityMineEditPrefill({
    kind: 'activity', submissionId: 's4', status: 'expired', name: '活动',
    expiresAt: '2026-12-31T15:59:59.000Z',
  });
  ok(/^\d{4}-\d{2}-\d{2}$/.test(actDate.expiresAt), '活动有效期预填为日期 got=' + actDate.expiresAt);
}

/* ---- payload：editSubmissionId + baseEditSeq + 全字段（可清空邀请/备注） ---- */
{
  const { communityMineEditPayload } = load(['communityMineEditPayload'], {});
  const m = { kind: 'station', submissionId: 's1', status: 'listed', editSeq: 3 };
  const p = communityMineEditPayload(m, {
    name: ' 新名 ', url: 'https://demo.example.com/', stationKind: 'paid',
    type: 'newapi', inviteUrl: '', remark: '', note: '说明',
  }, 'dev-1');
  ok(p.editSubmissionId === 's1' && p.baseEditSeq === 3 && p.deviceId === 'dev-1',
     'payload 带 editSubmissionId/baseEditSeq/deviceId');
  ok(p.name === '新名' && p.inviteUrl === '' && p.remark === '' && !('kind' in p),
     '站点 payload 可清空邀请/备注 got=' + JSON.stringify(p));
  const pa = communityMineEditPayload(
    { kind: 'activity', submissionId: 's9', editSeq: 0 },
    { title: '活动', description: '说明内容', url: '', inviteCode: 'CODE9', remark: '', expiresAt: '', category: 'activity' },
    'dev-1');
  ok(pa.kind === 'activity' && pa.expiresAt === null && pa.inviteCode === 'CODE9',
     '活动 payload 空有效期=null（长期有效）');
  const pa2 = communityMineEditPayload(
    { kind: 'activity', submissionId: 's9', editSeq: 1 },
    { title: '活动', description: '说明内容', url: 'https://promo.example.com/x', inviteCode: '', remark: '', expiresAt: '2027-01-15', category: 'activity' },
    'dev-1');
  ok(typeof pa2.expiresAt === 'string' && pa2.expiresAt > new Date().toISOString(),
     '活动 payload 有效期转 ISO got=' + pa2.expiresAt);
}

/* ---- 长按菜单：编辑/删除/取消；不可编辑时编辑禁用并说明 ---- */
{
  const { communityMineMenuHtml } = load(
    ['communityMineCanEdit', 'communityMineMenuHtml'], { esc });
  const h = communityMineMenuHtml(
    { kind: 'station', submissionId: 's1', status: 'listed', name: 'Demo站' }, 2);
  ok(h.includes('编辑投稿') && h.includes('删除投稿') && h.includes('取消'),
     '菜单含编辑/删除/取消');
  ok(h.includes('communityMineMenuEdit(2)') && h.includes('communityMineMenuDelete(2)'),
     '菜单按钮绑索引');
  ok(!/cm-mine-menu-edit[^>]*disabled/.test(h), '已上架编辑可用');
  const h2 = communityMineMenuHtml(
    { kind: 'station', submissionId: 's1', status: 'delisted', name: 'Demo站' }, 0);
  ok(/cm-mine-menu-edit[^>]*disabled/.test(h2) && h2.includes('已下架'),
     '已下架编辑禁用并说明');
  ok(h.includes('旧内容保持上架') || h.includes('审核通过后替换'),
     '菜单说明编辑不下架旧内容');
}

/* ---- 编辑表单：原字段预填 + 提交按钮文案 ---- */
{
  const state = {
    mineEdit: {
      idx: 0, kind: 'station', submitting: false,
      form: { name: 'Demo站', url: 'https://demo.example.com', stationKind: 'paid', type: 'newapi', inviteUrl: 'https://demo.example.com/register?aff=u1', remark: '备注x', note: '说明x' },
    },
  };
  const { communityMineEditFormHtml } = load(['communityMineEditFormHtml'],
    { esc, communityState: state });
  const h = communityMineEditFormHtml();
  ok(h.includes('value="Demo站"') && h.includes('aff=u1') && h.includes('备注x'),
     '站点编辑表单预填');
  ok(h.includes('公益站') && h.includes('付费站') && h.includes('提交编辑'),
     '站点表单含公益/付费+提交编辑');
  ok(h.includes('旧内容保持上架') && h.includes('审核通过后'),
     '表单说明旧版不下架、通过后替换');
  state.mineEdit = {
    idx: 1, kind: 'activity', submitting: true,
    form: { title: '活动', description: '说明', url: 'https://promo.example.com/x', inviteCode: 'CODE1', remark: '', expiresAt: '2027-01-15', category: 'activity' },
  };
  const ha = communityMineEditFormHtml();
  ok(ha.includes('CODE1') && ha.includes('2027-01-15') && ha.includes('disabled'),
     '活动编辑表单预填邀请码/有效期，提交中禁用');
}

/* ---- 卡片状态文案：编辑待审/拒绝时旧版上架口径如实 ---- */
{
  const env = load(
    ['communityMineNormStatus', 'communityMineStatusMessage', 'communityMineDisplay'],
    { communityZhErrText: (s) => s || '' });
  const pending = env.communityMineDisplay({
    kind: 'station', status: 'listed', editStatus: 'needs_human', name: 'x',
  });
  ok(pending.label === '已通过' && /编辑.*人工|人工.*编辑/.test(pending.msg) &&
     pending.msg.includes('旧内容保持上架'),
     '编辑待人工卡片文案 got=' + pending.msg);
  const rejected = env.communityMineDisplay({
    kind: 'station', status: 'listed', editStatus: 'rejected',
    editReviewReason: '邀请链接域名不一致', name: 'x',
  });
  ok(rejected.msg.includes('邀请链接域名不一致') && rejected.msg.includes('旧内容'),
     '编辑拒绝卡片文案带原因+旧版保留 got=' + rejected.msg);
}

/* ---- 长按手势：520ms 触发菜单+触觉；移动/松手取消不触发 ---- */
{
  let timerFn = null, timerMs = 0, cleared = 0, menuIdx = -1, haptics = [];
  const card = {
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      contains(c) { return this._s.has(c); },
    },
  };
  const env = load(
    ['communityMinePressStart', 'communityMinePressMove', 'communityMinePressCancel'],
    {
      setTimeout: (fn, ms) => { timerFn = fn; timerMs = ms; return 7; },
      clearTimeout: () => { cleared++; timerFn = null; },
      communityMineOpenMenu: (idx) => { menuIdx = idx; },
      doHaptic: (k) => haptics.push(k),
      Date,
    });
  env._ctx._cmMinePressTimer = null;
  env._ctx._cmMinePressXY = null;
  env._ctx._cmMinePressCard = null;
  env._ctx._cmLongPressAt = 0;
  const ev = { clientX: 100, clientY: 200, target: { closest: () => null }, currentTarget: card };
  env.communityMinePressStart(ev, 3);
  ok(timerMs === 520 && card.classList.contains('cm-mine-pressing'),
     '长按启动 520ms+按压视觉反馈');
  env.communityMinePressMove({ clientX: 104, clientY: 205 });
  ok(timerFn !== null, '小幅移动不取消长按');
  const fire = timerFn;
  fire();
  ok(menuIdx === 3 && haptics.length >= 1, '长按到时弹菜单+触觉反馈');
  ok(!card.classList.contains('cm-mine-pressing'), '菜单弹出后撤按压态');
  // 滑动取消
  menuIdx = -1;
  env.communityMinePressStart(ev, 1);
  env.communityMinePressMove({ clientX: 140, clientY: 200 });
  ok(timerFn === null && menuIdx === -1, '滑动>8px 取消长按不弹菜单');
  // 松手取消（误触不触发）
  env.communityMinePressStart(ev, 1);
  env.communityMinePressCancel();
  ok(timerFn === null && menuIdx === -1, '松手取消长按不弹菜单');
  // 按钮上按下不启动
  env.communityMinePressStart(
    { clientX: 0, clientY: 0, target: { closest: () => ({}) }, currentTarget: card }, 1);
  ok(timerFn === null, '按钮上按下不启动卡片长按');
}

/* ---- 源码接线：提示文案/菜单挂载/删除确认走 App 内 UI ---- */
ok(src19.includes('长按卡片可编辑或删除投稿'), '我的投稿提示更新为编辑或删除');
ok(!/communityMinePressStart[\s\S]{0,400}communityMineDelete\(idx\)/.test(src19),
   '长按不再直达删除（先弹菜单）');
ok(src19.includes('communityMineOpenMenu') && src19.includes('cmMineMenuSheet'),
   '长按菜单抽屉挂载');
ok(src19.includes("communityFetch('/submitStation'") &&
   src19.includes('editSubmissionId'), '编辑提交走 submitStation 编辑模式');

console.log('TOTAL pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
