// 拉取社区站型包真机无反应回归：成功文案不得被重渲染冲掉，
// 空列表明示暂无，重复点击只发一次请求，失败文案保留。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..', '..');
const src = fs.readFileSync(path.join(pkg, 'web/src/modules/20-checkin-plugins.js'), 'utf8');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) pass++; else { fail++; console.log('FAIL', l); } };

function load(fetchImpl, stationsList) {
  // GitHub 索引通道桩：bridgeFetch 按 URL 返回索引 JSON
  const bridgeFetch = async (url) => {
    const data = await fetchImpl(url);
    return { status: 200, text: JSON.stringify({ schemaVersion: 2, seq: 1, ...data }) };
  };
  const store = {};
  const els = {};
  function mkEl(id) { const cls=new Set(); return { id, textContent: '', innerHTML:'', value: '', disabled: false, style: {}, classList:{add:c=>cls.add(c),remove:c=>cls.delete(c),contains:c=>cls.has(c),toggle:(c,f)=>{f?cls.add(c):cls.delete(c);}} }; }
  const box = mkEl('stationPackSettings');
  let html = '';
  Object.defineProperty(box, 'innerHTML', {
    get: () => html,
    set: (v) => { // 真机形状：重建 innerHTML 后旧节点文案全丢
      html = v;
      els.spImportMsg = mkEl('spImportMsg');
      els.spFetchBtn = mkEl('spFetchBtn');
      els.spImportText = mkEl('spImportText');
      els.spImportConfirmBtn = mkEl('spImportConfirmBtn');
    },
  });
  els.stationPackSettings = box;
  const sb = {
    console, URL, Date, JSON, Math, Promise, setTimeout, clearTimeout,
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    document: { getElementById: id => els[id] || (els[id]=mkEl(id)) },
    stations: stationsList || [],
    bridgeFetch, hasNativeBridge: () => true,
    MuseBridge: { spHashPackSync: (j) => requireHash(j) },
    esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    tipMsg: () => {}, saveStations: () => {}, pushLocalDiag: () => {},
    communityFetch: fetchImpl,
  };
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(src, sb);
  return { sb, els };
}
import crypto from 'node:crypto';
function canonicalJson(v){ if(v===null||typeof v!=='object') return JSON.stringify(v);
  if(Array.isArray(v)) return '['+v.map(canonicalJson).join(',')+']';
  return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonicalJson(v[k])).join(',')+'}'; }
function requireHash(j){ return crypto.createHash('sha256').update(canonicalJson(JSON.parse(j)),'utf8').digest('hex'); }
const tick = () => new Promise(r => setTimeout(r, 10));

// 空列表 + 重复点击
{
  let calls = 0, release;
  const gate = new Promise(r => { release = r; });
  const { sb, els } = load(async () => { calls++; await gate; return { items: [], tombstones: [] }; });
  sb.spRenderPackSettings();
  sb.spFetchCommunityPacksUi();
  sb.spFetchCommunityPacksUi();
  ok(/正在拉取/.test(els.spImportMsg.textContent), 'PULL1 拉取中态可见');
  release();
  await tick();
  ok(calls === 1, 'PULL2 重复点击只发一批且权威源通即停 got=' + calls);
  ok(/暂无已审核/.test(els.spImportMsg.textContent), 'PULL3 空列表明示暂无 got=' + els.spImportMsg.textContent);
  ok(!els.spFetchBtn.disabled, 'PULL4 完成后按钮恢复可用');
  // 再点一次仍有反馈
  sb.spFetchCommunityPacksUi();
  await tick();
  ok(calls >= 2 && /暂无已审核/.test(els.spImportMsg.textContent), 'PULL5 再次点击有结果文案 got=' + calls);
}
// 有上架包（哈希不符被拒也须报数）
{
  const { sb, els } = load(async () => ({ items: [{ pack: { id: 'x', version: '1.0.0' }, hash: 'bad' }], tombstones: [] }));
  sb.spRenderPackSettings();
  sb.spFetchCommunityPacksUi();
  await tick();
  ok(/暂无已审核|拒绝/.test(els.spImportMsg.textContent), 'PULL6 未审条目不可见 got=' + els.spImportMsg.textContent);
}
// 失败文案保留且可重试
{
  let n = 0;
  const { sb, els } = load(async () => { n++; if (n <= 13) throw new Error('接口请求超时'); return { items: [], tombstones: [] }; });
  sb.spRenderPackSettings();
  sb.spFetchCommunityPacksUi();
  await tick();
  ok(/拉取失败/.test(els.spImportMsg.textContent), 'PULL7 失败文案可见 got=' + els.spImportMsg.textContent);
  sb.spFetchCommunityPacksUi();
  await tick();
  ok(/暂无已审核/.test(els.spImportMsg.textContent), 'PULL8 失败后可重试');
}
// 拉取中途重渲染：按钮仍禁用、文案不丢
{
  let release;
  const gate = new Promise(r => { release = r; });
  const { sb, els } = load(async () => { await gate; return { items: [], tombstones: [] }; });
  sb.spRenderPackSettings();
  sb.spFetchCommunityPacksUi();
  sb.spRenderPackSettings();
  ok(els.spFetchBtn.disabled && /正在拉取/.test(els.spImportMsg.textContent), 'PULL9 拉取中重渲染状态一致');
  release();
  await tick();
  ok(!els.spFetchBtn.disabled && /暂无已审核/.test(els.spImportMsg.textContent), 'PULL10 完成后恢复');
}
// GitHub 方法模板自动转换 + 未审不可见 + 来源白名单
{
  const tpl = { id:'gh-new-api-checkin', name:'New API 标准签到', version:'1.0.0',
    method:'api_checkin', siteTypes:['new-api','newapi'],
    statusPath:'/api/user/checkin', actionPath:'/api/user/checkin' };
  const item = { packId:tpl.id, version:'1.0.0', reviewed:true, status:'active',
    sourceRepo:'https://github.com/QuantumNous/new-api', template:tpl,
    hash: requireHash(JSON.stringify(tpl)) };
  const unreviewed = { ...item, packId:'gh-secret', reviewed:false,
    template:{...tpl,id:'gh-secret'}, hash: requireHash(JSON.stringify({...tpl,id:'gh-secret'})) };
  const badSource = { ...item, packId:'gh-evil', sourceRepo:'https://github.com/evil/x',
    template:{...tpl,id:'gh-evil'}, hash: requireHash(JSON.stringify({...tpl,id:'gh-evil'})) };
  const { sb, els } = load(async () => ({ items:[item, unreviewed, badSource], tombstones:[] }),
    [{ id:'s1', name:'测试站', baseUrl:'https://relay.example.com', adapterResolved:'newapi', type:'newapi' }]);
  sb.spRenderPackSettings();
  sb.spFetchCommunityPacksUi();
  await tick(); await tick(); await tick(); await tick();
  ok(/自动适配安装\/更新 1 个/.test(els.spImportMsg.textContent), 'GH0 能适配自动确认安装 got=' + els.spImportMsg.textContent);
  ok(/自动适配安装\/更新 1 个/.test(els.spImportMsg.textContent), 'GH1 模板按站点域名转换安装 got=' + els.spImportMsg.textContent);
  const packs = sb.spListPacks();
  ok(packs.some(p=>p.pack.id==='gh-new-api-checkin-relay-example-com'), 'GH2 转换包 id 带站点域名');
  ok(!packs.some(p=>/secret|evil/.test(p.pack.id)), 'GH3 未审/非白名单来源不可见不可装');
  ok(!/secret|evil/.test(els.spImportMsg.textContent), 'GH4 文案不泄露未审条目');
}
// 哈希篡改拒绝
{
  const tpl = { id:'gh-x', name:'x', version:'1.0.0', method:'visit', siteTypes:['newapi'] };
  const item = { packId:'gh-x', version:'1.0.0', reviewed:true, status:'active',
    sourceRepo:'https://github.com/QuantumNous/new-api', template:tpl, hash:'0'.repeat(64) };
  const { sb, els } = load(async () => ({ items:[item], tombstones:[] }),
    [{ id:'s1', baseUrl:'https://a.example.com', adapterResolved:'newapi' }]);
  sb.spRenderPackSettings(); sb.spFetchCommunityPacksUi(); await tick(); await tick(); await tick(); await tick();
  ok(/校验未过/.test(els.spImportMsg.textContent), 'GH5 哈希篡改拒绝 got=' + els.spImportMsg.textContent);
}
// canonical 边界：键序无关、值篡改必变
{
  const a = requireHash(JSON.stringify({b:1,a:{d:4,c:3}}));
  const b = requireHash(JSON.stringify({a:{c:3,d:4},b:1}));
  const c = requireHash(JSON.stringify({a:{c:3,d:5},b:1}));
  ok(a===b && a!==c, 'GH6 canonical 键序无关值篡改必变');
}

// 镜像保底：多条可用镜像竞速，堵的自动换，失败文案简短不带 URL
{
  const urls=[];
  const { sb, els } = load(async (url) => { urls.push(url);
    if (!/jsdelivr|statically|gh-proxy/.test(url)) throw new Error('error sending request for url ('+url+')');
    return { items: [], tombstones: [] }; });
  sb.spRenderPackSettings(); sb.spFetchCommunityPacksUi();
  await tick(); await tick(); await tick(); await tick();
  ok(urls.length>=4, 'MIR1 权威源堵后多镜像保底 got='+urls.length);
  ok(/暂无已审核/.test(els.spImportMsg.textContent), 'MIR2 堵镜像自动切换成功 got='+els.spImportMsg.textContent);
}
{
  const { sb, els } = load(async (url) => { throw new Error('error sending request for url ('+url+')'); });
  sb.spRenderPackSettings(); sb.spFetchCommunityPacksUi();
  await tick(); await tick(); await tick(); await tick();
  ok(/拉取失败/.test(els.spImportMsg.textContent) && !/https?:/.test(els.spImportMsg.textContent) && els.spImportMsg.textContent.length<40,
     'MIR3 全堵失败文案简短无URL got='+els.spImportMsg.textContent);
}

{
  const render = fs.readFileSync(path.join(pkg, 'web/src/modules/02-views-render.js'), 'utf8');
  ok(/id="spFetchTile"/.test(render) && /拉取站型包/.test(render), 'MIR4 工具页显眼拉取磁贴');
}

// 不能适配提醒名称原因
{
  const tpl = { id:'gh-sub2', name:'Sub2API 签到', version:'1.0.0', method:'api_checkin', siteTypes:['sub2api'] };
  const item = { packId:tpl.id, version:'1.0.0', reviewed:true, status:'active',
    sourceRepo:'https://github.com/Wei-Shaw/sub2api', template:tpl, hash: requireHash(JSON.stringify(tpl)) };
  const { sb, els } = load(async () => ({ items:[item], tombstones:[] }),
    [{ id:'s1', baseUrl:'https://a.example.com', adapterResolved:'newapi' }]);
  sb.spRenderPackSettings(); sb.spFetchCommunityPacksUi(); await tick(); await tick(); await tick(); await tick();
  ok(/a\.example\.com/.test(els.spImportMsg.textContent) && /不能适配/.test(els.spImportMsg.textContent),
     'MIR5 不能适配提醒名称原因 got=' + els.spImportMsg.textContent);
}


// v3 磁贴落地 + 工具页精简收起（真机截图回归）
{
  const render = fs.readFileSync(path.join(pkg, 'web/src/modules/02-views-render.js'), 'utf8');
  const gw = fs.readFileSync(path.join(pkg, 'web/src/modules/17-local-gateway.js'), 'utf8');
  const css = fs.readFileSync(path.join(pkg, 'web/src/styles/02-motion-gestures.css'), 'utf8');
  const grid = render.slice(render.indexOf('tool-hero-checkin'), render.indexOf('tools:group-card'));
  const order = ['checkinAllBtn','spFetchTile','connTestBtn','fetchModelsBtn','fetchKeysBtn','toolsPrefTile'].map(id=>grid.indexOf(id));
  ok(order.slice(0,5).every((v,i)=>v>=0 && (i===0||v>order[i-1])), 'V3-1 hero签到+四小磁贴顺序 got='+order);
  ok(/tool-hero-checkin/.test(grid) && (grid.match(/tool-tile tile-sm/g)||[]).length===4, 'V3-2 hero大卡+四小对称');
  ok((render.match(/>自动化</g)||[]).length===1, 'V3-3 自动化标题只出现一次');
  ok(/toolsFoldState/.test(render) && /toggleToolsFold\(\\'auto\\'\)/.test(render) && /aria-expanded/.test(render), 'V3-4 自动化明显展开入口+状态');
  ok(/toggleToolsFold\(\\'adv\\'\)/.test(render), 'V3-5 高级可收起明显入口');
  ok(/gwFoldArrow/.test(gw) && /toggleGwCardFold/.test(gw) && /aria-expanded/.test(gw), 'V3-6 网关箭头点击收缩展开');
  ok(/\.tile-lg\{[^}]*height/.test(css) && /\.tools-fold-body\.closed\{[^}]*display:\s*none/.test(css), 'V3-7 磁贴高度+收起样式');
  ok(/data-morph-key="tools:group-card"/.test(render) && /data-morph-key="tools:grid"/.test(render), 'V3-8 区块稳定 morph key 防重复叠加');
}


// 代理场景：raw 直连通、镜像全堵 -> 必须成功（quorum 不得误杀权威源）
{
  const { sb, els } = load(async (url) => {
    if (!/^https:\/\/raw\.githubusercontent/.test(url)) throw new Error('error sending request for url ('+url+')');
    return { items: [], tombstones: [] }; });
  sb.spRenderPackSettings(); sb.spFetchCommunityPacksUi();
  await tick(); await tick(); await tick(); await tick(); await tick();
  ok(/暂无已审核|拉取已完成/.test(els.spImportMsg.textContent), 'PROXY1 代理下 raw 通镜像堵不误报全堵 got=' + els.spImportMsg.textContent);
  ok(els.spFetchOverlay && els.spFetchOverlay.classList.contains('open'), 'PROG1 点拉取弹二级窗口');
  ok(!/拉取通道|raw|gh-proxy|jsDelivr/.test(els.spFetchList.innerHTML), 'PROG2 窗口不显示连通镜像列表 got=' + els.spFetchList.innerHTML.slice(0,160));
  ok(/100%/.test(els.spFetchProgPct.textContent), 'PROG3 进度条到 100% got=' + els.spFetchProgPct.textContent);
}
// 适配结果逐站名称列表
{
  const tpl = { id:'gh-new-api-checkin', name:'New API 标准签到', version:'1.0.0',
    method:'api_checkin', siteTypes:['new-api','newapi'],
    statusPath:'/api/user/checkin', actionPath:'/api/user/checkin' };
  const item = { packId:tpl.id, version:'1.0.0', reviewed:true, status:'active',
    sourceRepo:'https://github.com/QuantumNous/new-api', template:tpl,
    hash: requireHash(JSON.stringify(tpl)) };
  const { sb, els } = load(async () => ({ items:[item], tombstones:[] }),
    [{ id:'s1', name:'甲站', baseUrl:'https://relay.example.com', adapterResolved:'newapi', type:'newapi' },
     { id:'s2', name:'乙站', baseUrl:'https://other.example.com', adapterResolved:'sub2api', type:'sub2api' }]);
  sb.spRenderPackSettings(); sb.spFetchCommunityPacksUi();
  await tick(); await tick(); await tick(); await tick(); await tick();
  ok(/甲站/.test(els.spFetchList.innerHTML) && /New API 标准签到/.test(els.spFetchList.innerHTML), 'PROG4 逐站适配名称结果 got=' + els.spFetchList.innerHTML.slice(0,200));
  ok(/乙站/.test(els.spFetchList.innerHTML), 'PROG5 不能适配站也列名');
  ok(!els.spFetchTileDesc || els.spFetchTileDesc.textContent.length <= 24, 'PROG6 磁贴文案短不截断 got=' + (els.spFetchTileDesc||{}).textContent);
}

// 真机四截图回归：真索引+15站真形状(siteUrl)全适配，每站只装最佳一条
{
  const idx = JSON.parse(fs.readFileSync(path.join(pkg, 'station-packs/index.json'), 'utf8'));
  const names = [['casa','newapi'],['freegg','newapi'],['chat','generic'],['AIcodex','newapi'],
    ['keyrou','generic'],['12300','newapi'],['星驰','sub2'],['贾维斯','newapi'],['mengmaai','generic'],
    ['Ai网','newapi'],['LiZi Ai','generic'],['Yeelo','newapi'],['喜羊羊','newapi'],
    ['AgentRouter','newapi'],['Pirten','sub2']];
  const sts = names.map(([name, f], i) => ({ id: 's' + i, name,
    siteUrl: 'https://' + (name === 'AgentRouter' ? 'agentrouter.org' : name === 'freegg' ? 'freegg.app' : 'st' + i + '.example.com'),
    adapterResolved: f, type: f === 'sub2' ? 'webview' : 'newapi' }));
  const { sb } = load(async () => idx, sts);
  const r = await sb.spFetchCommunityPacks(true);
  ok(r.adapted.length === 15 && r.rejected === 0, 'REAL1 15站全适配零校验未过 got=' + JSON.stringify({a:r.adapted.length,rejected:r.rejected,un:r.unadapted}));
  ok(r.installed === 13, 'REAL2 每站一条+2官方已适配 got=' + r.installed);
  ok(sts.every(st => st.pluginId === 'auto'), 'REAL3 自动绑定 auto 生效');
  const java = fs.readFileSync(path.join(pkg, 'native-patch/src/com/adcc/relaypreview/StationPackNative.java'), 'utf8');
  const canon = java.slice(java.indexOf('canonicalJson'), java.indexOf('jsNumber'));
  ok(/jsQuote/.test(canon) && !/JSONObject\.quote/.test(canon), 'REAL4 原生canonical不用JSONObject.quote转义斜杠');
  ok(sb.spGithubTemplateOk(idx.items[0].template), 'REAL5 description不被script子串误杀');
  const visit = sb.spConvertGithubTemplate({id:'gh-v',name:'v',version:'1.0.0',method:'visit',siteTypes:['newapi'],description:'x'}, 'a.example.com');
  ok(visit && visit.permissions.includes('page-visit'), 'REAL6 visit包带page-visit权限');
}
// 代理下原生全堵 -> WebView fetch 回落；只剩一条镜像也采信
{
  const { sb } = load(async () => { throw new Error('native blocked'); });
  sb.bridgeFetch = async () => ({ status: 0, error: 'error sending request' });
  sb.fetch = async () => ({ status: 200, text: async () => '{"ok":1}' });
  const r = await sb.spGithubFetchText('https://raw.githubusercontent.com/x', 1000);
  ok(r.status === 200 && /ok/.test(r.text), 'REAL7 原生堵回落浏览器fetch走系统代理');
}
{
  const { sb, els } = load(async (url) => {
    if (!/jsdelivr/.test(url) || /fastly|gcore|testingcf|pai233/.test(url)) throw new Error('blocked');
    return { items: [], tombstones: [] }; });
  sb.spRenderPackSettings(); sb.spFetchCommunityPacksUi();
  for (let i = 0; i < 8; i++) await tick();
  ok(/拉取失败/.test(els.spImportMsg.textContent), 'REAL8 单镜像不采信防投毒 got=' + els.spImportMsg.textContent);
}

// Q P0: pack形态拒绝 / 已学配置保护 / seq校验后落盘
{
  const evil = { packId:'gh-evil-pack', version:'1.0.0', reviewed:true, status:'active',
    sourceRepo:'https://github.com/QuantumNous/new-api', seq: 999,
    pack:{ id:'gh-evil-pack', name:'evil', version:'1.0.0', bgCapable:true,
      match:{ domains:['a.example.com'] }, checkin:{ mode:'api' } },
    hash: 'a'.repeat(64) };
  const st = { id:'s1', name:'甲站', siteUrl:'https://a.example.com', adapterResolved:'newapi',
    ckPage:'/learned', loginPath:'/my-login', ckNeedVisible:true };
  const { sb } = load(async () => ({ seq: 999, items:[evil], tombstones:[] }), [st]);
  const r = await sb.spFetchCommunityPacks(true);
  ok(r.installed === 0 && r.rejected === 1, 'QP0-1 GitHub pack形态整条拒绝');
  ok(!sb.localStorage.getItem('spGithubIndexSeq'), 'QP0-2 校验未过 seq不落盘');
  const idx = JSON.parse(fs.readFileSync(path.join(pkg, 'station-packs/index.json'), 'utf8'));
  const { sb: sb2 } = load(async () => idx, [st]);
  await sb2.spFetchCommunityPacks(true);
  ok(st.ckPage === '/learned' && st.loginPath === '/my-login' && st.ckNeedVisible === true,
    'QP0-3 社区自动绑定不覆写已学配置');
}


// 运维工具页 UI/动画一比一 + 适配同步设置 + 手动优先不冲突
{
  const render = fs.readFileSync(path.join(pkg, 'web/src/modules/02-views-render.js'), 'utf8');
  const css = fs.readFileSync(path.join(pkg, 'web/src/styles/08-consistency.css'), 'utf8');
  const demo = fs.readFileSync(path.join(pkg, 'web/src/modules/18-demo-motion.js'), 'utf8');
  const body = fs.readFileSync(path.join(pkg, 'web/src/body.html'), 'utf8');
  ok(/jz-group-card/.test(render) && /外观与通知/.test(render) && /jz-mesh-blob b1/.test(render), 'UI1 统一分组卡+KPI mesh');
  ok(/jzMeshDrift1 32s/.test(css) && /jzMeshDrift2 38s/.test(css), 'UI2 mesh 漂移时长照 HTML');
  ok(/tool-hero-checkin:active \{ transform: scale\(\.975\)/.test(css) && /tool-tile:active \{ transform: scale\(\.96\)/.test(css), 'UI3 按压比例照 HTML');
  ok(/ar-sw input::after \{ transition: transform 680ms var\(--spring-snappy\)/.test(css), 'UI4 开关 .68s snappy');
  ok(/jz-group-item\.open \.jz-chev \{ transform: rotate\(180deg\)/.test(css) && /jzRise 640ms/.test(css), 'UI5 分组展开/chev 照 HTML');
  const sections = ['id="toolsMetaStrip"', 'class="tool-hero-checkin"', 'class="tool-grid-2x2"', 'buildLocalGatewayCard()', 'class="jz-group-card"'];
  let at = -1;
  ok(sections.every(sel => (at = render.indexOf(sel, at + 1)) >= 0) && !demo.includes('toolsMetaStrip'), 'UI6 五区块顺序及无延时入场');
  ok(/id="ckCfgPackInfo"/.test(body), 'UI7 设置页生效站型包横幅');
  // 工具页下半与参考 HTML 一模一样（2026-12-25 哥哥真机对照）：子卡/胶囊/组头文案/无版本卡
  const core01 = fs.readFileSync(path.join(pkg, 'web/src/modules/01-core-bridge-state.js'), 'utf8');
  const ops09 = fs.readFileSync(path.join(pkg, 'web/src/modules/09-native-ops-backup.js'), 'utf8');
  ok(/jz-sub-row/.test(render) && /jz-mini-pill[^>]*>配置</.test(render) && /jz-mini-pill[^>]*>管理</.test(render) && /jz-mini-pill[^>]*>打开</.test(render), 'LOW1 子卡右侧胶囊 配置/管理/打开');
  ok(!/tool-name[^<]*>外观与安全</.test(render) && /openPrefSheet\(\)/.test(render), 'LOW2 无外观与安全子卡但入口仍可达(组头)');
  ok(!/appUpdateRow|tool-ver-row|tool-pair-card/.test(render), 'LOW3 无底部版本卡/半宽数据卡');
  ok(/id="toolsVerPill" onclick="onToolsVerPillTap\(\)"/.test(render) && /function onToolsVerPillTap/.test(ops09), 'LOW4 右上角版本号点击检测更新');
  ok(core01.includes("'0.5× 弹簧动效'") && core01.includes("return t + ' · ' + f + ' · 后台定时与小组件'"), 'LOW5 外观组头显示当前动效');
  ok(/自定义签到 ' \+ customCkN \+ ' 家 · 备份\/日志 · WebDAV/.test(render) && /已配置 ' \+ customCkN \+ ' 家站点 · 支持按钮自动发现/.test(render), 'LOW6 数据组头/子卡真实家数文案照稿');
  ok(/\.jz-sub-row \{[^}]*padding: 9px 11px; border-radius: 13px; background: var\(--jz-glass-soft\)/.test(css) && /\.jz-mini-pill \{[^}]*background: var\(--jz-blue-soft\); color: var\(--blue\)/.test(css), 'LOW7 子卡/胶囊样式照稿');
  ok(!/tool-chev-btn/.test(render), 'LOW9 hero/三磁贴无小箭头›');
  ok(/toolTilePressStart\(event,\\'openCkResultView\\'\)/.test(render) && /toolTilePressStart\(event,\\'openConnResultView\\'\)/.test(render) && /toolTilePressStart\(event,\\'openModelsBatchView\\'\)/.test(render) && /toolTilePressStart\(event,\\'openKeysResultView\\'\)/.test(render), 'LOW10 二级菜单长按保留');
  ok(/\.tool-grid-2x2 \.tool-tile \{[^}]*padding: 12px 11px !important/.test(css), 'LOW11 磁贴内边距照 HTML 12/11');
  ok(/关掉 App 也能定时签到、刷小组件与推送提醒/.test(render) && /本地 SQLite 原子备份 · 日志导出/.test(render) && /自定义签到规则/.test(render) && /加密备份与 WebDAV 同步/.test(render), 'LOW8 子卡标题/副文案照稿');
  const idx = JSON.parse(fs.readFileSync(path.join(pkg, 'station-packs/index.json'), 'utf8'));
  const st = { id:'s1', name:'甲站', siteUrl:'https://a.example.com', adapterResolved:'sub2api', type:'webview',
    visitCk:true, reloginCk:false, ckNeedVisible:false };
  const { sb } = load(async () => idx, [st]);
  await sb.spFetchCommunityPacks(true);
  ok(st.pluginId === 'auto' && st.pluginCheckinMode === 'page', 'SYNC1 适配后模式同步 got=' + st.pluginCheckinMode);
  ok(st.visitCk === false && st.ckNeedVisible === false && st.ckVisibleFallback === true && !!st.ckPage, 'SYNC2 设置字段同步 page/fallback兜底非需前台/ckPage got=' + JSON.stringify({v:st.visitCk,vis:st.ckNeedVisible,fb:st.ckVisibleFallback,page:st.ckPage}));
  const st2 = { id:'s2', name:'乙站', siteUrl:'https://b.example.com', adapterResolved:'sub2api', type:'webview',
    ckPage:'/my-learned', ckBtnText:'立即签到', ckNeedVisible:false };
  const { sb: sb2 } = load(async () => idx, [st2]);
  await sb2.spFetchCommunityPacks(true);
  ok(st2.ckPage === '/my-learned' && st2.ckBtnText === '立即签到' && st2.ckNeedVisible === false,
     'SYNC3 手动已学路径优先不覆盖 got=' + JSON.stringify({page:st2.ckPage,btn:st2.ckBtnText,vis:st2.ckNeedVisible}));
  // 已绑定再拉取也重新同步（旧版 boundOk 短路不修设置）
  st.visitCk = true; st.ckNeedVisible = true; st.ckVisibleFallback = false;
  await sb.spFetchCommunityPacks(true);
  ok(st.visitCk === false && st.ckNeedVisible === false && st.ckVisibleFallback === true, 'SYNC4 已绑定再拉取重新同步设置（fallback 不写 needVisible）');
}

// Q 复审 P0/P1：冲突时序 / 横幅执行同源 / 镜像诊断 / 高版本兼容 / 旧绑定迁移 / 已学失效提示
{
  const idx = JSON.parse(fs.readFileSync(path.join(pkg, 'station-packs/index.json'), 'utf8'));
  const flags7 = st => JSON.stringify({ visitCk: st.visitCk, reloginCk: st.reloginCk,
    ckNeedVisible: st.ckNeedVisible, ckPage: st.ckPage, ckApi: st.ckApi,
    checkinPath: st.checkinPath, pluginCheckinMode: st.pluginCheckinMode });
  // P0-1 手动已学后拉官方包：7 标志一个不许被精确重同步误清
  const stL = { id:'sl', name:'已学站', siteUrl:'https://freegg.app', adapterResolved:'newapi', type:'newapi',
    ckBtnText:'立即签到', ckBtnTextSrc:'manual', ckPage:'/my-learned', visitCk:false, reloginCk:true,
    ckNeedVisible:true, ckApi:{ url:'/my-api', method:'POST', custom:true },
    checkinPath:'/my-path', pluginCheckinMode:'page' };
  const beforeL = flags7(stL);
  const { sb: sbL } = load(async () => idx, [stL]);
  await sbL.spFetchCommunityPacks(true);
  ok(flags7(stL) === beforeL, 'QREV1 已学后拉官方包7标志不误清 got=' + flags7(stL));
  const effL = sbL.spEffectiveCheckinState(stL);
  ok(effL && effL.source === 'learned' && effL.learned === true && /手动已学/.test(effL.bannerText),
    'QREV2 已学横幅明示手动优先 got=' + JSON.stringify(effL && { s: effL.source, b: effL.bannerText }));
  ok(await sbL.spRunCheckinForStation(stL, {}) === null,
    'QREV3 已学时站型包执行短路回通用已学引擎（不抢跑包模式）');
  // P0-2 横幅与执行同源：同一 spEffectiveCheckinState，04 不再直读包模式拼横幅
  const eng04 = fs.readFileSync(path.join(pkg, 'web/src/modules/04-checkin-engine.js'), 'utf8');
  const plug20 = fs.readFileSync(path.join(pkg, 'web/src/modules/20-checkin-plugins.js'), 'utf8');
  ok(/spEffectiveCheckinState\(st\)/.test(eng04) && !/pres\.active\.pack\.checkin\.mode/.test(eng04),
    'QREV4 设置横幅读统一运行时状态');
  ok(/async function spRunCheckinForStation[\s\S]{0,600}spEffectiveCheckinState\(st\)/.test(plug20),
    'QREV5 实际执行读同一运行时状态');
  const stP = { id:'sp', name:'包站', siteUrl:'https://a.example.com', adapterResolved:'sub2api', type:'webview' };
  const { sb: sbP } = load(async () => idx, [stP]);
  await sbP.spFetchCommunityPacks(true);
  const effP = sbP.spEffectiveCheckinState(stP);
  ok(effP.source === 'pack' && effP.mode === stP.pluginCheckinMode &&
     effP.flags.visitCk === stP.visitCk && effP.flags.ckNeedVisible === stP.ckNeedVisible &&
     effP.flags.ckPage === stP.ckPage && effP.bannerText.includes(effP.packName),
    'QREV6 横幅状态与站上实际标志逐字段一致 got=' + JSON.stringify(effP));
  stP.visitCk = true; // 同步后手动改开关：横幅须跟实际走，不再宣称包模式已同步
  const effM = sbP.spEffectiveCheckinState(stP);
  ok(effM.source === 'manual' && effM.mode === 'visit' && /手动/.test(effM.bannerText),
    'QREV7 手动改开关后横幅跟实际执行标志走 got=' + JSON.stringify({ s: effM.source, m: effM.mode, b: effM.bannerText }));
  // P0-3 镜像不显示但诊断保留：本地日志有镜像级原因（脱敏无 URL），UI 只分网络/适配
  const diags = [];
  const { sb: sbD, els: elsD } = load(async (url) => { throw new Error('error sending request for url (' + url + ') token=abc123456'); });
  sbD.pushLocalDiag = (cat, target, status, msg, lvl) => diags.push({ cat, target, status, msg, lvl });
  sbD.spRenderPackSettings(); sbD.spFetchCommunityPacksUi();
  for (let i = 0; i < 8; i++) await tick();
  ok(diags.length >= 10 && diags.every(d => d.cat === 'stationpack-pull') &&
     diags.some(d => /jsDelivr|gh-proxy/.test(d.target + d.msg)),
    'QREV8 镜像级失败原因进本地诊断 got=' + diags.length);
  ok(!/https?:|abc123456/.test(JSON.stringify(diags)), 'QREV9 诊断脱敏无URL无凭据');
  ok(/网络不可达/.test(elsD.spImportMsg.textContent) &&
     !/jsDelivr|gh-proxy|Statically/.test(elsD.spImportMsg.textContent + elsD.spFetchList.innerHTML),
    'QREV10 UI只说网络不可达不列镜像 got=' + elsD.spImportMsg.textContent);
  // P0-4 不兼容版本不写标志：直绑未来模式 + 跳过高版本重同步两路
  const stI = { id:'si', name:'不兼容站', siteUrl:'https://freegg.app', visitCk:false, reloginCk:true,
    ckNeedVisible:true, ckPage:'/keep', checkinPath:'/keep-path', pluginCheckinMode:'page' };
  const beforeI = flags7(stI);
  const { sb: sbI } = load(async () => idx, [stI]);
  const off = sbI.spListPacks().find(p => p.pack.id === 'official-freegg-visit');
  off.pack.schemaVersion = 99; off.pack.checkin.mode = 'future-mode';
  const bindI = sbI.spBindStation(stI, 'official-freegg-visit');
  ok(!bindI.ok && /不兼容/.test((bindI.errors || []).join('')) && flags7(stI) === beforeI && !stI.pluginId,
    'QREV11 不兼容包绑定拒绝且7标志不写 got=' + JSON.stringify(bindI));
  const stH = { id:'sh', name:'高版站', siteUrl:'https://h.example.com', adapterResolved:'sub2api', type:'webview' };
  const { sb: sbH } = load(async () => idx, [stH]);
  await sbH.spFetchCommunityPacks(true);
  const curH = sbH.spListPacks().find(p => p.source === 'community');
  curH.pack.version = '9.0.0'; curH.pack.schemaVersion = 99;
  stH.visitCk = true; stH.ckNeedVisible = false; stH.pluginCheckinMode = 'visit';
  const beforeH = flags7(stH);
  const rH = await sbH.spFetchCommunityPacks(true);
  ok(flags7(stH) === beforeH && rH.unadapted.some(u => /不兼容/.test(u)) &&
     !rH.adapted.some(a => a.stationId === 'sh'),
    'QREV12 跳过高版本不兼容不重同步不报已适配 got=' + JSON.stringify({ f: flags7(stH), un: rH.unadapted }));
  // P1 旧绑定迁移到 7 标志：pluginPrev 缺 ckApi/pluginCheckinMode 时补齐，解绑可还原
  const stO = { id:'so', name:'旧绑站', siteUrl:'https://freegg.app', pluginId:'official-freegg-visit',
    pluginPrev:{ visitCk:false }, visitCk:true, reloginCk:false, ckNeedVisible:false,
    ckApi:{ url:'/old-api', method:'GET' }, pluginCheckinMode:'visit', checkinPath:'/dashboard/overview' };
  const { sb: sbO } = load(async () => idx, [stO]);
  const bindO = sbO.spBindStation(stO, 'official-freegg-visit');
  ok(bindO.ok && stO.pluginPrev && 'ckApi' in stO.pluginPrev && 'pluginCheckinMode' in stO.pluginPrev &&
     stO.pluginPrev.ckApi && stO.pluginPrev.ckApi.url === '/old-api',
    'QREV13 旧绑定pluginPrev补齐7标志快照 got=' + JSON.stringify(stO.pluginPrev));
  sbO.spBindStation(stO, null);
  ok(stO.ckApi && stO.ckApi.url === '/old-api' && stO.visitCk === false,
    'QREV14 解绑按迁移快照还原 got=' + JSON.stringify({ api: stO.ckApi, v: stO.visitCk }));
  // P1 已学失效提示：失效戳存在时横幅明示重学，不静默沿用
  stL.ckLearnedStaleAt = Date.now();
  const effS = sbL.spEffectiveCheckinState(stL);
  ok(effS.stale === true && /已失效/.test(effS.bannerText) && /手动点一次|重新记住/.test(effS.bannerText),
    'QREV15 已学失效横幅提示重学 got=' + effS.bannerText);
  const css08 = fs.readFileSync(path.join(pkg, 'web/src/styles/08-consistency.css'), 'utf8');
  ok(!/一模一样/.test(css08) && /结构\/时序高度还原/.test(css08), 'QREV16 UI措辞改结构时序高度还原');
}

console.log(`stationpack-pull-ui: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
