
/* ===== 分享：公告聚合 / 新站分享（内置分享我的站点）/ 活动分享（自定义）/ 我的投稿 =====
   接口层对接 community-cloud 云函数（listStations/listAnnouncements/
   listActivities/submitStation/submissionStatus）。接口地址默认预置在
   COMMUNITY_DEFAULT_API_BASE 常量（部署后回填，普通用户无需也看不到配置）；
   仅长按分享标题可打开隐蔽覆盖配置（存 localStorage
   'mirror_community_api'，供迁移/调试覆盖预置地址）。预置未回填且无覆盖时用
   演示数据兜底并明确标注，演示站禁止真实添加；已拉到真实数据后刷新
   失败保留上次数据，绝不被演示数据整体替换。投稿绝不带账号/密钥/令牌。 */
var COMMUNITY_LS_API = 'mirror_community_api';
/* 分享接口默认预置地址：部署 community-cloud 并开通 HTTP 访问服务后，
   把基础地址回填到这里（如 https://xxx.ap-shanghai.app.tcloudbase.com/community，
   其下挂 /listStations 等路径），发版后所有用户开箱即真实分享。
   留空 = 尚未部署，演示数据兜底并标注。普通用户界面不显示此地址。 */
var COMMUNITY_DEFAULT_API_BASE = 'https://adcc-ai-01-d8g5w0y0t00839d57-1539708611.ap-shanghai.app.tcloudbase.com';
var COMMUNITY_LS_MINE = 'mirror_community_mine';
var COMMUNITY_LS_DEVICE = 'mirror_community_device';
var communityState = { tab: 'ann', annFilter: '', annDetail: null, demo: true, actDemo: true, stations: null, anns: null, activities: null, shareSel: {}, shareInvite: {}, shareInviteBusy: {}, shareInviteNote: {}, shareKind: {}, shareRemark: {}, shareOpen: false, actForm: { title: '', description: '', url: '', remark: '', expiresAt: '' }, actPaste: '', loading: false, loadErr: '', apiCfgOpen: false, apiCfgDraft: null, _loadSeq: 0, _hasReal: false, _hasRealAct: false, _hasRealSt: false, _hasRealAnn: false, _tabFetchedAt: { stations: 0, anns: 0, activities: 0 }, _loadPromise: null, _enter: '', _prevTab: 'ann', _enteredOnce: false, _shareAnim: false, _shareClosing: false, actOpen: false, _actAnim: false, _actClosing: false, customStOpen: false, _customStAnim: false, _customStClosing: false, customStForm: { name: '', url: '', stationKind: 'charity', type: 'unknown', inviteUrl: '', remark: '' }, submittingShare: false, submittingActivity: false, submittingCustomSt: false, submitProgress: '' };
function communityOpenExternalUrl(url) {
  var u = String(url || '').trim();
  if (!u || !/^https?:\/\//i.test(u)) return false;
  if (typeof openExternalUrlDirect === 'function') {
    try { openExternalUrlDirect(u); return true; } catch (e0) {}
  }
  try {
    if (window.MuseBridge && typeof window.MuseBridge.openExternalBrowser === 'function') {
      window.MuseBridge.openExternalBrowser(u);
      return true;
    }
  } catch (e1) {}
  try { window.open(u, '_blank', 'noopener,noreferrer'); return true; } catch (e2) {}
  return false;
}
var COMMUNITY_TAB_ORDER = { ann: 0, stations: 1, activities: 2, mine: 3 };
/* 动效总闸与 youth/demo 一致：fx-simple 或系统减少动态时全部即时切换 */
function communityCanMotion() {
  if (typeof fxMode !== 'undefined' && fxMode === 'simple') return false;
  if (typeof reduceMotion !== 'undefined' && reduceMotion && reduceMotion.matches) return false;
  return true;
}
var COMMUNITY_DEMO_STATIONS = [
  { id: 'demo1', name: '示例公益站', url: 'https://demo-newapi.example.com', type: 'newapi', stationKind: 'charity', inviteUrl: 'https://demo-newapi.example.com/register?aff=demo', modelCount: 42, registerCount: 12, note: '演示数据' },
  { id: 'demo2', name: '示例 Sub2 站', url: 'https://demo-sub2.example.com', type: 'sub2api', stationKind: 'paid', inviteUrl: '', modelCount: 18, registerCount: 5, note: '演示数据' }
];
var COMMUNITY_DEMO_ANNS = [
  { id: 'da1', kind: 'station', stationName: '示例公益站', title: '演示公告：新模型上线', content: '这是演示数据。', publishedAt: '2026-12-22T08:00:00+08:00' },
  { id: 'da2', kind: 'station', stationName: '示例 Sub2 站', title: '演示公告：维护通知', content: '演示数据。', publishedAt: '2026-12-21T20:00:00+08:00' },
  { id: 'da3', kind: 'activity', stationName: '活动分享', title: '演示活动：支付宝 API 活动', content: '邀请别人注册可得额度，详情见活动分享页。', publishedAt: '2026-12-22T09:00:00+08:00' }
];
function communityDemoActivities() {
  return [{ id: 'dact1', kind: 'activity', title: '演示活动：支付宝 API 活动', description: '演示数据：邀请别人注册可得额度。', url: 'https://promo.example.com/invite?aff=demo', registerCount: 23, expiresAt: new Date(Date.now() + 7 * 86400e3).toISOString() }];
}
/* 付费/公益标记：分享者填写，添加者继承（costTier 0=公益 2=付费，与全 App 同口径）。
   未标注就是未标注：套餐档（tier 1）/未知绝不默认标成公益站误导添加者。 */
function communityKindLabel(k) { return k === 'paid' ? '付费站' : (k === 'charity' ? '公益站' : '未标注'); }
function communityKindOf(s) {
  if (!s) return 'unknown';
  if (s.stationKind === 'paid' || s.costTier === 2) return 'paid';
  if (s.stationKind === 'charity' || s.costTier === 0) return 'charity';
  return 'unknown';
}
function communityKindPillCls(k) { return k === 'paid' ? 'warn' : (k === 'charity' ? 'ok' : 'info'); }
/* 生效地址：隐蔽覆盖（长按标题配置）优先，其次预置常量。 */
function communityApiOverride() {
  try { return (localStorage.getItem(COMMUNITY_LS_API) || '').replace(/\/+$/, ''); } catch (e) { return ''; }
}
function communityApiBase() {
  return communityApiOverride() || String(COMMUNITY_DEFAULT_API_BASE || '').replace(/\/+$/, '');
}
function communityDeviceId() {
  try {
    var d = localStorage.getItem(COMMUNITY_LS_DEVICE);
    if (!d) { d = 'dev-' + Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem(COMMUNITY_LS_DEVICE, d); }
    return d;
  } catch (e) { return 'dev-anon'; }
}
function communityMine() {
  try { var a = JSON.parse(localStorage.getItem(COMMUNITY_LS_MINE) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function communitySaveMine(a) { try { localStorage.setItem(COMMUNITY_LS_MINE, JSON.stringify(a.slice(0, 100))); } catch (e) {} }
function communityTypeLabel(t) { return t === 'newapi' ? 'New API' : (t === 'sub2api' ? 'Sub2API' : '未知类型'); }
function communityHostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
/* 站点身份键：host(去 www)+非默认端口+子路径。同域不同端口/子路径是不同站，
   不能只比 hostname 合并；子路径站分享/添加也绝不截成根域名。 */
function communitySiteKey(u) {
  try {
    var p = new URL(String(u || ''));
    var host = p.hostname.toLowerCase().replace(/^www\./, '');
    var port = (p.port && p.port !== '443' && p.port !== '80') ? ':' + p.port : '';
    var path = p.pathname.replace(/\/+$/, '');
    return host + port + path;
  } catch (e) { return ''; }
}
/* 站点地址规范化：保留 origin+子路径，去掉 query/hash（与云端一致） */
function communityStationUrl(u) {
  try {
    var p = new URL(String(u || ''));
    p.search = ''; p.hash = '';
    p.pathname = p.pathname.replace(/\/+$/, '') || '/';
    return p.toString().replace(/\/$/, p.pathname === '/' ? '' : '/');
  } catch (e) { return String(u || ''); }
}
function communityIsDemoItem(s) {
  if (!s) return true;
  if (communityState.demo) return true;
  var id = String(s.id || '');
  if (id.indexOf('demo') === 0 || id === 'dact1') return true;
  return /(^|\.)example\.(com|net|org)$/i.test(communityHostOf(s.url || ''));
}

/* 违禁词：骂人及谐音梗（谐音字/拼音/拆字/符号间隔）全拦截。
   与云端 community-cloud/lib/profanity.js 同词表同逻辑，改一处同步另一处。
   归一化：全角折半角、leet 折叠、去分隔符、叠字折叠、谐音字折叠后比对，
   所以 傻*逼/傻 逼/煞笔/沙比/shabi/草泥马 都命中；牛逼（夸赞）、麻痹（医疗）、
   草莓等不误伤。命中只提示含违禁词，不回显具体词。 */
var COMMUNITY_PROFANITY_WORDS = [
  '傻逼', '傻屄', '傻比', '煞笔', '沙比', '傻叉', '傻缺', '傻吊', '傻帽',
  'shabi', 'shab', '脑残', '智障', '弱智', '白痴', '蠢货', '蠢猪', '笨猪',
  '猪头', '猪脑子', '废物点心', '没脑子', '二百五', '二逼', '2逼',
  '操你妈', '草泥马', '艹你妈', '干你妈', '日你妈', '去你妈', '滚你妈',
  '你妈逼', '你妈的', '尼玛', '泥马', '妈逼', '妈比', '麻痹的', '他妈的',
  '他娘的', '娘的', '奶奶的', 'cnm', 'cnmb', 'nmsl', 'nmb', 'mlgb', 'tmd',
  'tamade', 'caonima', 'nimabi', 'wocao', '卧槽', '我操', '我艹', '我草',
  '操蛋', '操你', '干你', '日你', '艹你', '肏你', '特么', '特麽', '他么',
  '去你大爷', '你大爷的', '扑街', '仆街', '冚家铲', '丢你老母', '靠北',
  '狗东西', '狗杂种', '狗日的', '狗娘养', '杂种', '畜生', '禽兽', '王八蛋',
  '混蛋', '浑蛋', '人渣', '败类', '贱人', '贱货', '贱逼', '婊子', '骚货',
  '荡妇', '绿茶婊', '臭婊', '卖逼', '鸡巴', '鸡儿', '屁眼', '装逼犯',
  '死全家', '全家死', '断子绝孙', '去死吧', '滚蛋', '滚开点', '垃圾人',
  '下贱', '不要脸的', '没教养', '野种', '私生子骂', '龟儿子', '龟孙子',
  '鳖孙', '瘪三', '流氓头', '痞子骂',
  'fuck', 'fucking', 'shit', 'bitch', 'asshole', 'bastard', 'dickhead',
  'motherfucker', 'sonofabitch', 'pussy', 'whore', 'slut'
];
var COMMUNITY_HOMOPHONE_MAP = {
  '沙': '傻', '煞': '傻', '屄': '逼', '笔': '逼', '艹': '操', '肏': '操',
  '草': '操', '槽': '操', '泥': '你', '尼': '你', '马': '妈', '玛': '妈',
  '曰': '日', '剑': '贱', '表': '婊', '叭': '巴', '屌': '吊', '旦': '蛋',
  '棍': '滚', '屎': '死'
};
function communityNormalizeProfanity(text) {
  var s = String(text || '');
  s = s.replace(/[\uFF01-\uFF5E]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
    .replace(/\u3000/g, ' ').toLowerCase();
  s = s.replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e')
    .replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't')
    .replace(/@/g, 'a').replace(/\$/g, 's');
  s = s.replace(/[\s\-_*·.。~!！?？,，、/\\|()（）【】[\]{}<>《》"'“”‘’#%^&+=:：;；`+]+/g, '');
  s = s.replace(/(.)\1+/g, '$1');
  return s;
}
function communityFindProfanity(text) {
  var norm = communityNormalizeProfanity(text);
  if (!norm) return '';
  var folded = norm.split('').map(function (c) { return COMMUNITY_HOMOPHONE_MAP[c] || c; }).join('');
  for (var i = 0; i < COMMUNITY_PROFANITY_WORDS.length; i++) {
    var w = communityNormalizeProfanity(COMMUNITY_PROFANITY_WORDS[i]);
    var fw = w.split('').map(function (c) { return COMMUNITY_HOMOPHONE_MAP[c] || c; }).join('');
    if ((w && norm.indexOf(w) >= 0) || (fw && folded.indexOf(fw) >= 0)) return COMMUNITY_PROFANITY_WORDS[i];
  }
  return '';
}
/* fields: [[label, text], ...] -> first offending label or '' */
function communityProfanityField(fields) {
  for (var i = 0; i < fields.length; i++) {
    if (communityFindProfanity(fields[i][1])) return fields[i][0];
  }
  return '';
}

/* 账号是否真登录：会话/token 登录态才算；只有 API Key 的直连账号不算
   「已登录站点」，已过期（needlogin/expired 且无会话）也不算。 */
function communityAcctLoggedIn(st, acct) {
  var cred = null;
  try { cred = (typeof getCredFor === 'function') ? getCredFor(st, acct) : null; } catch (e) {}
  if (!cred && acct && acct.id === st.activeAcctId && typeof getCred === 'function') {
    try { cred = getCred(st); } catch (e2) {}
  }
  if (!cred) return false;
  var hasSess = !!(cred.sessionOk || cred.webToken || cred.webAccessToken);
  if (hasSess) return true;
  if (cred.token && (cred.userId || cred.webUserId)) return true;
  return false;
}
/* 类型判型只认实测结论：adapterResolved sub2/newapi 才报对应类型；
   voapi/generic/未探测一律未知类型，绝不因非 webview 就默认 New API、
   也绝不因 webview 就默认 Sub2API（公益站模板也是 webview）。 */
function communityCandidateType(st) {
  if (st.adapterResolved === 'sub2') return 'sub2api';
  if (st.adapterResolved === 'newapi') return 'newapi';
  if (st.adapterResolved) return 'unknown';
  if (st.type === 'newapi') return 'newapi';
  return 'unknown';
}
/* 已登录站点提取：只取有登录账号的站；同站（host+端口+子路径）多账号/
   多站只取一个；只取站名/地址/类型/签到方式，绝不带账号密钥。 */
function communityShareCandidates() {
  var seen = {}, out = [];
  (typeof stations !== 'undefined' ? stations : []).forEach(function (st) {
    if (!st || !st.siteUrl) return;
    var key = communitySiteKey(st.siteUrl);
    if (!key || seen[key]) return;
    var accts = [];
    try { accts = ensureAccounts(st); } catch (e) { accts = [{ id: st.activeAcctId || 'default' }]; }
    var loggedN = accts.filter(function (a) { return communityAcctLoggedIn(st, a); }).length;
    if (!loggedN) return;
    seen[key] = true;
    var ck = '未知';
    try {
      if (isCheckinDisabled(st)) ck = '免签';
      else if (st.visitCk) ck = '访问发放';
      else if (st.reloginCk) ck = '重登发放';
      else if (st.ckApi && st.ckApi.url) ck = '接口签到';
      else if (st.type === 'newapi') ck = '接口签到';
      else if (st.type === 'webview') ck = '网页签到';
      else if (st.type === 'apikey') ck = '免签';
    } catch (e2) {}
    var tier = null;
    try { tier = (typeof stationCostTierOf === 'function') ? stationCostTierOf(st) : st.costTier; } catch (e4) { tier = st.costTier; }
    out.push({
      key: key, host: communityHostOf(st.siteUrl), name: st.name || st.defName || communityHostOf(st.siteUrl),
      url: communityStationUrl(st.siteUrl),
      type: communityCandidateType(st),
      stationKind: communityKindOf({ stationKind: st.stationKind, costTier: tier }),
      checkin: ck, acctN: loggedN, stId: st.id, cachedInvite: String(st.affUrl || '').trim()
    });
  });
  return out;
}

/* 接口地址隐蔽配置：普通用户界面无入口，长按分享标题 520ms 才展开。
   填的地址只作覆盖（迁移/调试），不填则用预置常量；只收 https
   （本机调试可 http://localhost），保存后立即重拉；清除覆盖后回到
   预置地址（预置未回填时回到演示数据）。 */
var _cmTitlePressTimer = null, _cmTitlePressXY = null;
function communityTitlePressStart(ev) {
  communityTitlePressCancel();
  _cmTitlePressXY = ev ? [ev.clientX, ev.clientY] : null;
  _cmTitlePressTimer = setTimeout(function () {
    _cmTitlePressTimer = null;
    _cmLongPressAt = Date.now();
    if (!communityState.apiCfgOpen) communityToggleApiCfg();
  }, 520);
}
function communityTitlePressMove(ev) {
  if (!_cmTitlePressTimer || !_cmTitlePressXY || !ev) return;
  if (Math.abs(ev.clientX - _cmTitlePressXY[0]) > 8 || Math.abs(ev.clientY - _cmTitlePressXY[1]) > 8) communityTitlePressCancel();
}
function communityTitlePressCancel() {
  if (_cmTitlePressTimer) { clearTimeout(_cmTitlePressTimer); _cmTitlePressTimer = null; }
}
function communityToggleApiCfg() {
  communityState.apiCfgOpen = !communityState.apiCfgOpen;
  if (communityState.apiCfgOpen && communityState.apiCfgDraft == null) {
    communityState.apiCfgDraft = communityApiBase();
  }
  renderCommunity();
}
function communitySaveApiBase() {
  var v = String(communityState.apiCfgDraft || '').trim().replace(/\/+$/, '');
  if (!v) { tipMsg('请填覆盖地址，或点恢复默认'); return; }
  var u;
  try { u = new URL(v); } catch (e) { tipMsg('接口地址不是合法 URL'); return; }
  var local = /^(localhost|127\.0\.0\.1)$/i.test(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) {
    tipMsg('接口地址须为 https'); return;
  }
  if (u.username || u.password || u.search || u.hash) { tipMsg('接口地址不能带账号、参数或锚点'); return; }
  try { localStorage.setItem(COMMUNITY_LS_API, v); } catch (e2) { tipMsg('保存失败：本地存储不可用'); return; }
  communityState.apiCfgOpen = false;
  communityState._hasReal = false; communityState._hasRealAct = false; communityState._hasRealSt = false; communityState._hasRealAnn = false;
  communityState.stations = null; communityState.anns = null; communityState.activities = null;
  tipMsg('覆盖地址已保存，正在拉取真实数据');
  communityLoad();
}
function communityClearApiBase() {
  try { localStorage.removeItem(COMMUNITY_LS_API); } catch (e) {}
  communityState.apiCfgDraft = '';
  communityState.apiCfgOpen = false;
  communityState._hasReal = false; communityState._hasRealAct = false; communityState._hasRealSt = false; communityState._hasRealAnn = false;
  communityState.stations = null; communityState.anns = null; communityState.activities = null;
  tipMsg(COMMUNITY_DEFAULT_API_BASE ? '已恢复预置接口地址' : '已清除覆盖地址，回到演示数据');
  communityLoad();
}
function communityApiCfgHtml() {
  if (!communityState.apiCfgOpen) return '';
  var cur = communityApiBase();
  var ovr = communityApiOverride();
  return '<article class="card cm-form-card cm-api-card"><div class="doc-sec-head" style="margin-top:0"><h2 class="doc-h2">分享接口地址</h2></div>' +
    '<p class="f-note">' + (ovr ? '当前为覆盖地址：' + esc(ovr)
      : (cur ? '当前为预置地址：' + esc(cur) : '预置地址尚未回填，显示的是演示数据。')) +
    '普通用户无需配置；这里仅供迁移/调试时覆盖基础地址（其下挂 /listStations、/listAnnouncements、/listActivities、/submitStation、/submissionStatus）。</p>' +
    '<div class="f-row"><label class="f-label lab" for="cmApiBase">接口基础地址</label>' +
    '<input class="f-input" id="cmApiBase" type="url" placeholder="https://xxx.ap-shanghai.app.tcloudbase.com/community" value="' +
    esc(communityState.apiCfgDraft == null ? cur : communityState.apiCfgDraft) +
    '" oninput="communityState.apiCfgDraft=this.value"></div>' +
    '<div class="cm-actions"><button type="button" class="btn btn-primary" onclick="communitySaveApiBase()">保存并拉取</button>' +
    (ovr ? '<button type="button" class="btn btn-ghost" onclick="communityClearApiBase()">恢复默认</button>' : '') +
    '<button type="button" class="btn btn-ghost" onclick="communityToggleApiCfg()">取消</button></div></article>';
}

/* 批一: 这是双通道全程总预算, 不是每通道各一份。此前桥 15s 超时
   后 fetch 再来 15s, 投稿最长 30s+ 且 POST 被重发两次。 */
var COMMUNITY_FETCH_TIMEOUT_MS = 15000;
var COMMUNITY_LIST_TIMEOUT_MS = 8000;
function communityNewClientSubmissionId() {
  var rnd = '';
  try {
    var a = new Uint8Array(9);
    (window.crypto || crypto).getRandomValues(a);
    rnd = Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  } catch (e) { rnd = Math.random().toString(36).slice(2, 12); }
  return 'cs-' + Date.now().toString(36) + '-' + rnd;
}
/* 超时/未确认的旧记录重试时复用同一 clientSubmissionId, 云端去重
   回原投稿; 已确认失败(服务端明确拒绝)才换新 id。 */
function communityReusableClientId(kind, url, name) {
  var hit = communityMine().filter(function (m) {
    return (m.kind || 'station') === kind && m.clientSubmissionId &&
      (m.status === 'unknown' || m.status === 'sending') &&
      (m.url === url || m.name === name);
  })[0];
  return hit ? hit.clientSubmissionId : '';
}
/* 我的投稿对账合并（真机视频）：旧失败/未确认卡与后来成功的审核中卡
   是同一次活动时，旧卡必须自动消失，否则用户以为还是失败、还会重试
   重复投稿。判定：同 kind + 归一化 URL；活动再核标题或 clientId
   （同链接不同标题是不同活动，不合并）。无 clientId 的旧记录同样
   按 URL+标题对账。归一化与云端 activityKey/stationKey 同口径：
   www/默认端口/尾斜杠/锚点/aff 等推广参数/utm 不算不同链接。 */
var COMMUNITY_REFERRAL_PARAMS = { aff: 1, affiliate: 1, invite: 1, invite_code: 1, invitecode: 1, ref: 1, referrer: 1, referral: 1, code: 1, channel: 1, source: 1, from: 1, share: 1, sharer: 1, uid: 1, user_id: 1, userid: 1, pid: 1, sid2: 1 };
function communityNormMineUrl(kind, u) {
  if (!u) return '';
  if (kind !== 'activity') return communitySiteKey(u);
  try {
    var p = new URL(String(u));
    var host = p.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
    var port = (p.port && p.port !== '443' && p.port !== '80') ? ':' + p.port : '';
    var path = p.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
    var kept = [];
    p.searchParams.forEach(function (v, k) {
      var lk = k.toLowerCase();
      if (COMMUNITY_REFERRAL_PARAMS[lk] || lk.indexOf('utm_') === 0) return;
      kept.push(lk + '=' + v);
    });
    kept.sort();
    return host + port + path + (kept.length ? '?' + kept.join('&') : '');
  } catch (e) { return ''; }
}
function communityMineTitleKey(t) {
  var s = String(t || '');
  try { s = s.normalize('NFKC'); } catch (e) {}
  try { return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''); }
  catch (e2) { return s.toLowerCase().replace(/[\s\-_*·.。~!！?？,，、/\\|()（）【】[\]{}<>《》"'“”‘’#%^&+=:：;；`+]+/g, ''); }
}
function communityMineIsLive(st) {
  return st === 'pending' || st === 'needs_human' || st === 'approved' || st === 'listed' || st === 'duplicate';
}
/* 自动审核状态口径（与云端一致）：listed/approved=已通过并上架，
   pending=审核中，needs_human=待人工。文案只认状态，不认旧记录里
   残留的「已进入审核队列」——自动通过回包曾无 message，前端兜底
   把已上架卡写成审核队列文案，与状态 pill 冲突（真机反馈）。 */
function communityMineNormStatus(st) { return st === 'approved' ? 'listed' : st; }
function communityMineStatusMessage(status, kind, fallback, reviewReason) {
  var st = communityMineNormStatus(status);
  /* 下架/拒绝原因回传投稿人（2026-12-23 定）：云端 reviewReason 优先，
     旧云端 message 已带「已下架：原因」时直接用 fallback，不吞原因。 */
  var reason = String(reviewReason || '').trim();
  if (st === 'listed') return kind === 'activity' ? '已通过并上架，可在「活动分享」查看' : '已通过并上架，可在「新站分享」查看';
  if (st === 'needs_human') return fallback || '待人工审核，通过后会自动上架';
  if (st === 'pending') return fallback || '审核中，通过后会自动上架';
  if (st === 'delisted') return reason ? '已下架：' + reason : (/^已下架[：:]/.test(String(fallback || '')) ? fallback : '已下架');
  if (st === 'expired') return '活动已过期下架';
  if (st === 'rejected') return reason ? '审核未通过：' + reason : (/^审核未通过[：:]/.test(String(fallback || '')) ? fallback : '审核未通过');
  if (st === 'auto_rejected') return reason ? '未通过自动检查：' + reason : (/^未通过自动检查[：:]/.test(String(fallback || '')) ? fallback : '未通过自动检查');
  return fallback || '';
}
function communityMineHasReviewing(mine) {
  return (mine || communityMine()).some(function (m) {
    return m.status === 'pending' || m.status === 'needs_human' || m.status === 'sending' || m.status === 'unknown';
  });
}
function communityMineSameSubmission(a, b) {
  if (!a || !b) return false;
  var kind = a.kind || 'station';
  if (kind !== (b.kind || 'station')) return false;
  var ua = communityNormMineUrl(kind, a.url), ub = communityNormMineUrl(kind, b.url);
  if (!ua || ua !== ub) return false;
  if (kind !== 'activity') return true;
  if (a.clientSubmissionId && b.clientSubmissionId && a.clientSubmissionId === b.clientSubmissionId) return true;
  var ta = communityMineTitleKey(a.name || a.title), tb = communityMineTitleKey(b.name || b.title);
  return !!ta && ta === tb;
}
/* 失败/未确认卡若已有同投稿的审核中/已上架卡，删旧卡只留真状态。 */
function communityReconcileMineList(mine) {
  var live = mine.filter(function (m) { return communityMineIsLive(m.status); });
  if (!live.length) return mine;
  return mine.filter(function (m) {
    if (m.status !== 'failed' && m.status !== 'unknown') return true;
    return !live.some(function (l) { return l !== m && communityMineSameSubmission(m, l); });
  });
}
function communityReconcileMine() {
  var mine = communityMine();
  var next = communityReconcileMineList(mine);
  if (next.length !== mine.length) communitySaveMine(next);
  return { mine: next, removed: mine.length - next.length };
}
function communityUpsertMine(rec) {
  if (rec && rec.status) rec = Object.assign({}, rec, { status: communityMineNormStatus(rec.status) });
  var mine = communityMine();
  var idx = -1;
  for (var i = 0; i < mine.length; i++) {
    if (rec.clientSubmissionId && mine[i].clientSubmissionId === rec.clientSubmissionId) { idx = i; break; }
    if (rec.submissionId && mine[i].submissionId === rec.submissionId) { idx = i; break; }
  }
  if (idx >= 0) mine[idx] = Object.assign({}, mine[idx], rec);
  else mine.unshift(rec);
  mine = communityReconcileMineList(mine);
  communitySaveMine(mine);
  return mine;
}
/* 服务端/网关英文原文（云函数超时 Invoking task timed out…、Failed to
   fetch 等）绝不原样露给用户：一律映射中文。旧记录里已存的英文同样
   在展示时清洗。 */
function communityZhErrText(m) {
  var t = String(m || '');
  if (/Invoking task timed out|FUNCTIONS_TIME_LIMIT|time limit exceeded/i.test(t)) return '投稿服务核验超时，投稿可能已收到，请在「我的投稿」刷新状态确认，不要重复投稿';
  if (/Failed to fetch|NetworkError|network error|Load failed/i.test(t)) return '网络连接失败，请检查网络后重试';
  if (/^timeout$/i.test(t.trim())) return '接口请求超时';
  if (/[A-Za-z]{4,}/.test(t) && !/[\u4e00-\u9fff]/.test(t)) return '投稿服务异常，请稍后重试';
  return t;
}
function communityNetErrText(e) {
  var m = String((e && e.message) || e || '');
  if (/timeout|超时/i.test(m)) return '接口请求超时';
  return '网络连接失败，请检查网络后重试';
}
/* 真实失败原因必须露出来（截断防刷屏）：此前原生桥的 error（安全拦截/
   DNS/TLS/代理）被吞成一句「网络连接失败」，真机截图看不出根因。 */
function communityErrDetail(s) {
  var d = String(s || '').replace(/\s+/g, ' ').trim();
  if (!d || d === 'timeout' || d === 'network error' || d === 'Failed to fetch') return '';
  if (d.indexOf('；') >= 0) {
    d = d.split('；').map(function (seg) {
      var idx = seg.indexOf('：');
      if (idx > 0) {
        var k = seg.slice(0, idx + 1), v = seg.slice(idx + 1).trim();
        return k + (communityZhErrText(v) || v);
      }
      return communityZhErrText(seg);
    }).filter(Boolean).join('；');
  } else d = communityZhErrText(d);
  return d.length > 140 ? d.slice(0, 140) + '…' : d;
}
function communityNetError(rawErr) {
  var base = communityNetErrText(rawErr);
  var detail = communityErrDetail(rawErr);
  var msg = (detail && detail !== base) ? (base + '（' + detail + '）') : base;
  var ne = new Error(msg);
  ne.code = /超时/.test(msg) ? 'timeout' : 'network';
  return ne;
}
/* 双通道：原生桥优先（绕 CORS/预检）；桥在网络层失败（status 0，无
   HTTP 响应：DNS 假 IP 被安全拦截、代理/TLS 不通、超时等）时自动改走
   WebView fetch 兜底——两条是完全不同的网络栈（Rust reqwest vs
   Chromium 系统网络），一条不通另一条通常通。服务端已答（有 HTTP
   状态码）绝不兜底重试，避免重复投稿。fetch 兜底 POST 把
   Content-Type 换成 text/plain 做简单请求免预检（file:// 源预检
   真机失败过），云函数按 JSON 解析 body 不看 Content-Type；桥超时
   后兜底重发投稿靠云端重复投稿判定兜底（已收录/已在审核友好提示）。
   GET 恒带 Accept: application/json，与浏览器/curl 形状一致。 */
function communityFetch(path, opts) {
  var base = communityApiBase();
  if (!base) return Promise.reject(new Error('no_api'));
  opts = opts || {};
  var url = base + path;
  var headers = { 'Accept': 'application/json' };
  var oh = opts.headers || {};
  Object.keys(oh).forEach(function (k) { headers[k] = oh[k]; });
  var budgetMs = opts.timeoutMs || COMMUNITY_FETCH_TIMEOUT_MS;
  var startedAt = Date.now();
  /* bridgeCall 的 JS 守卫是 timeoutMs+2500, 传 budget-2500 使桥通道
     全程不超总预算; fetch 兜底只用剩余时间。 */
  var req = { method: opts.method || 'GET', headers: headers, body: opts.body || '', timeoutMs: Math.max(3000, budgetMs - 2500) };
  function remainingMs() { return budgetMs - (Date.now() - startedAt); }
  function viaFetch() {
    var foHeaders = {};
    Object.keys(req.headers).forEach(function (k) {
      foHeaders[k] = /^content-type$/i.test(k) ? 'text/plain;charset=UTF-8' : req.headers[k];
    });
    var ctrl = null, timer = null, fo = { method: req.method, headers: foHeaders, cache: 'no-store' };
    if (req.body) fo.body = req.body;
    if (typeof AbortController !== 'undefined') {
      ctrl = new AbortController(); fo.signal = ctrl.signal;
      timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, Math.max(500, remainingMs()));
    }
    return fetch(url, fo).then(function (r) {
      if (timer) clearTimeout(timer);
      return { ok: r.ok, status: r.status, text: function () { return r.text(); }, _err: '' };
    }, function (e) {
      if (timer) clearTimeout(timer);
      if (e && e.name === 'AbortError') throw new Error('timeout');
      throw e;
    });
  }
  var transport;
  if (typeof bridgeFetch === 'function' && typeof hasNativeBridge === 'function' && hasNativeBridge()) {
    transport = bridgeFetch(url, req).then(function (r) {
      if (r && r.status) {
        return { ok: r.ok, status: r.status, text: function () { return Promise.resolve(r.text || ''); }, _err: '' };
      }
      var bridgeErr = (r && r.error) || 'network error';
      if (remainingMs() < 800) {
        return { ok: false, status: 0, text: function () { return Promise.resolve(''); },
                 _err: 'timeout（原生通道：' + bridgeErr + '）' };
      }
      return viaFetch().then(null, function (fe) {
        var feMsg = (fe && fe.message) || String(fe || '');
        return { ok: false, status: 0, text: function () { return Promise.resolve(''); },
                 _err: '原生通道：' + bridgeErr + '；网页通道：' + feMsg };
      });
    });
  } else {
    transport = viaFetch();
  }
  return transport.then(function (r) {
    return r.text().then(function (txt) {
      var j = null;
      try { j = txt ? JSON.parse(txt) : null; } catch (e) {}
      if (!r.ok || (j && j.ok === false)) {
        if (!r.status) throw communityNetError(r._err);
        var rawMsg = (j && ((j.error && j.error.message) || j.message)) || '';
        var rawCode = (j && ((j.error && j.error.code) || j.code)) || '';
        var isTimeout = /Invoking task timed out|FUNCTIONS_TIME_LIMIT|time limit exceeded/i.test(rawCode + ' ' + rawMsg) || r.status === 504;
        var msg = rawMsg ? communityZhErrText(rawMsg) : (isTimeout ? '投稿服务核验超时，投稿可能已收到，请在「我的投稿」刷新状态确认，不要重复投稿' : ('接口异常（HTTP ' + r.status + '），请稍后重试'));
        var err = new Error(msg);
        err.code = isTimeout ? 'timeout' : rawCode;
        err.status = r.status;
        throw err;
      }
      if (!j) throw new Error('接口返回异常，请稍后重试');
      return (j && j.data) || j;
    });
  }, function (e) {
    throw communityNetError((e && e.message) || e);
  });
}
function communitySettle(p) {
  return p.then(function (v) { return { ok: true, v: v }; }, function (e) { return { ok: false, e: e }; });
}
/* 重复投稿不是失败：站点已收录/已在审核队列说明分享已生效，
   友好提示不标红、不保留勾选逼用户重试。 */
function communityIsDuplicateErr(e) {
  return !!e && (e.code === 'duplicate_station' || e.status === 409 ||
    /已收录或已在审核|已在审核队列/.test(String(e.message || '')));
}
function communitySubmitErrText(e) {
  if (e && (e.code === 'timeout' || e.code === 'network')) return '投稿结果未确认（可能已送达），已保留记录；在「我的投稿」刷新状态可对账，重试同一条不会重复投稿';
  return '投稿失败：' + communityZhErrText((e && e.message) || '网络异常') + '，可重试';
}
/* 加载：序号防竞态（旧请求晚回来不覆盖新结果）、单请求 10s 超时、
   三路各自结算。已有真实数据时刷新失败保留上次数据并明说，绝不被
   演示数据整体替换；从未拉到真实数据才演示兜底并标注。 */
var COMMUNITY_PTR_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>';
function communitySyncTopRefreshBtn() {
  var host = document.getElementById('communityHost');
  var btn = host ? host.querySelector('.cm-top-refresh') : null;
  if (!btn) return;
  var busy = !!communityState.loading;
  if (btn.disabled !== busy) btn.disabled = busy;
  btn.setAttribute('aria-busy', busy ? 'true' : 'false');
  btn.classList.toggle('spinning', busy);
  var lbl = btn.querySelector('.cm-rf-txt');
  var text = busy ? '刷新中…' : '刷新';
  if (lbl) { if (lbl.textContent !== text) lbl.textContent = text; }
  else if (btn.textContent !== text) btn.textContent = text;
}
function communityLoad(opts) {
  opts = opts || {};
  var isManual = !!opts.manual;
  if (communityState.loading && communityState._loadPromise && !opts.force) {
    return communityState._loadPromise;
  }
  var seq = ++communityState._loadSeq;
  /* 已有数据时刷新后台静默：保留旧画面原地更新，绝不先重渲染一帧
     制造空白/重影，只同步顶栏刷新钮，回来后 morph patch。 */
  var _host0 = document.getElementById('communityHost');
  var silentMine = !!(_host0 && _host0.classList.contains('open') &&
    communityState.tab === 'mine' && communityState.stations);
  var silentRefresh = !!(_host0 && _host0.classList.contains('open') && communityState.stations);
  communityState.loading = true;
  if (silentRefresh) communitySyncTopRefreshBtn(); else renderCommunity();

  var fa = communityState._tabFetchedAt || (communityState._tabFetchedAt = { stations: 0, anns: 0, activities: 0 });
  /* 统一总览刷新：四路并行刷新全部数据与投稿状态（新站/公告/活动/我的投稿状态），
     当前页签数据返回后立即渐进更新，不等待最慢一路，彻底消除冗余刷新按钮。 */
  var readOpts = { timeoutMs: COMMUNITY_LIST_TIMEOUT_MS };
  var p1 = communitySettle(communityFetch('/listStations?pageSize=100', readOpts).then(function (d) {
    var items = d.items || [];
    if (seq === communityState._loadSeq) {
      communityState.stations = items; communityState._hasRealSt = true; fa.stations = Date.now();
      if (communityState.tab === 'stations') renderCommunity();
    }
    return items;
  }));
  var p2 = communitySettle(communityFetch('/listAnnouncements?pageSize=100', readOpts).then(function (d) {
    var items = d.items || [];
    if (seq === communityState._loadSeq) {
      communityState.anns = items; communityState._hasRealAnn = true; fa.anns = Date.now();
    }
    return items;
  }));
  var p3 = communitySettle(communityFetch('/listActivities?pageSize=100', readOpts).then(function (d) {
    var items = d.items || [];
    if (seq === communityState._loadSeq) {
      communityState.activities = items; communityState.actDemo = false; communityState._hasRealAct = true; fa.activities = Date.now();
      if (communityState.tab === 'activities') renderCommunity();
    }
    return items;
  }));
  var pMine = communitySettle(Promise.resolve(communityRefreshMineStatus()));

  var prom = Promise.all([p1, p2, p3, pMine]).then(function (r) {
    if (seq !== communityState._loadSeq) return;
    /* 批二·列表部分失败误报：逐表记真实/演示/陈旧。旧逻辑任一成功
       即 _hasReal, 另一表首载失败留空冒充真实空列表; 活动失败被吞,
       陈旧活动冒充新鲜; 文案笼统「已保留上次数据」与实际更新不符。 */
    var failed = [], demoFilled = [], staleKept = [];
    if (r[0].ok) { communityState.stations = r[0].v; if (!r[0].skipped) { communityState._hasRealSt = true; fa.stations = Date.now(); } }
    else if (!communityState._hasRealSt) { communityState.stations = COMMUNITY_DEMO_STATIONS; demoFilled.push('新站分享'); failed.push('新站分享'); }
    else { staleKept.push('新站分享'); failed.push('新站分享'); }
    if (r[1].ok) { communityState.anns = r[1].v; if (!r[1].skipped) { communityState._hasRealAnn = true; fa.anns = Date.now(); } }
    else if (!communityState._hasRealAnn) { communityState.anns = COMMUNITY_DEMO_ANNS; demoFilled.push('公告'); failed.push('公告'); }
    else { staleKept.push('公告'); failed.push('公告'); }
    if (r[2].ok) { communityState.activities = r[2].v; communityState.actDemo = false; if (!r[2].skipped) { communityState._hasRealAct = true; fa.activities = Date.now(); } }
    else if (!communityState._hasRealAct) { communityState.activities = communityDemoActivities(); communityState.actDemo = true; demoFilled.push('活动'); failed.push('活动'); }
    else { staleKept.push('活动'); failed.push('活动'); }
    communityState._hasReal = communityState._hasRealSt || communityState._hasRealAnn;
    communityState.demo = !(communityState._hasRealSt && communityState._hasRealAnn);
    var noApi = !communityApiBase();
    if (noApi || !failed.length) communityState.loadErr = '';
    else {
      var parts = [failed.join('、') + '刷新失败'];
      if (staleKept.length) parts.push(staleKept.join('、') + '已保留上次数据');
      if (demoFilled.length) parts.push(demoFilled.join('、') + '暂为演示数据');
      var okNames = ['新站分享', '公告', '活动'].filter(function (n) { return failed.indexOf(n) < 0; });
      if (okNames.length) parts.push(okNames.join('、') + '已更新');
      communityState.loadErr = parts.join('；');
    }
    communityState.loading = false;
    communityState._loadPromise = null;
    if (silentMine && communityState.tab === 'mine') {
      communitySyncTopRefreshBtn();
      communityPatchMineDom(communityMine());
    } else renderCommunity();

    if (isManual) {
      if (noApi) tipMsg('当前为演示模式，未配置分享接口', 2200, 'warn');
      else if (!failed.length) tipMsg('已刷新成功', 1800, 'ok');
      else tipMsg(communityState.loadErr || '刷新失败，请稍后重试', 2600, 'warn');
    }
  });
  communityState._loadPromise = prom;
  return prom;
}

function communitySyncNav(open) {
  var bar = document.getElementById('liquidTabbar');
  var nCm = document.getElementById('navCommunity');
  if (open) {
    ['navStations', 'navChat', 'navTools'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { el.classList.remove('active'); el.setAttribute('aria-current', 'false'); }
    });
    if (nCm) { nCm.classList.add('active'); nCm.setAttribute('aria-current', 'page'); }
    if (bar) {
      var wasAtCm = bar.classList.contains('at-community');
      var wasPressing = bar.classList.contains('bar-pressing');
      bar.classList.remove('dragging', 'bar-pressing', 'at-chat', 'at-tools');
      var pill = bar.querySelector('.tab-liquid-pill'); if (pill) pill.style.transform = '';
      bar.classList.add('at-community');
      if (!wasAtCm && window.YouthMotion && typeof window.YouthMotion.pulseTabLiquid === 'function') {
        window.YouthMotion.pulseTabLiquid(bar);
      }
      var nowB = Date.now();
      if (!wasAtCm && !wasPressing && communityCanMotion() && (!bar._lastBounceAt || nowB - bar._lastBounceAt > 260)) {
        bar._lastBounceAt = nowB;
        if (bar._jellyRaf) { cancelAnimationFrame(bar._jellyRaf); bar._jellyRaf = null; }
        clearTimeout(bar._jellyT); bar.classList.remove('bar-jelly'); if (nCm) nCm.classList.remove('tab-bounce');
        bar._jellyRaf = requestAnimationFrame(function () {
          bar._jellyRaf = null; bar.classList.add('bar-jelly'); if (nCm) nCm.classList.add('tab-bounce');
          bar._jellyT = setTimeout(function () { bar.classList.remove('bar-jelly'); if (nCm) nCm.classList.remove('tab-bounce'); }, 440);
        });
      }
    }
  } else {
    if (nCm) { nCm.classList.remove('active'); nCm.setAttribute('aria-current', 'false'); }
    var tab = (typeof activeTab !== 'undefined' && activeTab) || 'stations';
    var map = { stations: 'navStations', chat: 'navChat', tools: 'navTools' };
    Object.keys(map).forEach(function (k) {
      var el = document.getElementById(map[k]);
      if (el) { el.classList.toggle('active', k === tab); el.setAttribute('aria-current', k === tab ? 'page' : 'false'); }
    });
    if (bar && typeof applyTabTrackClasses === 'function') applyTabTrackClasses(document.getElementById('tabTrack'), bar, tab);
  }
}
var _cmOpenGen = 0;
function openCommunity() {
  var host = document.getElementById('communityHost');
  if (!host) return;
  var gen = ++_cmOpenGen;
  var wasOpen = host.classList.contains('open');
  if (!wasOpen && !communityState._enteredOnce) communityState._enter = 'open';
  /* 登记打开层栈：返回键关分享、横滑手势见层栈非空自动让行（07/08 模块） */
  if (typeof layerPush === 'function') layerPush('community');
  /* 方向与底栏顺序一致（站点0/助手1/分享2/工具3）：从工具切入自左侧滑入，从站点/助手切入自右侧滑入，统一 400ms var(--page-ease) */
  if (!wasOpen) {
    var fromTools = (typeof activeTab !== 'undefined' && activeTab === 'tools');
    host.classList.add('no-anim');
    host.classList.toggle('from-left', fromTools);
    if (typeof markTabSliding === 'function') markTabSliding(communityCanMotion() ? 440 : 240);
  }
  if (!wasOpen || !communityState.stations) communityLoad();
  else if (communityState.tab === 'mine') communityRefreshMineStatus();
  else renderCommunity();
  host.setAttribute('aria-hidden', 'false');
  if (!wasOpen) {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (gen === _cmOpenGen) {
          host.classList.remove('no-anim', 'from-left');
          host.classList.add('open');
        }
      });
    });
  }
  communitySyncNav(true);
}
function closeCommunity(restoreNav, targetTab) {
  var host = document.getElementById('communityHost');
  if (!host) return;
  _cmOpenGen++; /* 作废待执行的打开 rAF，防关了又自己打开 */
  if (communityState.annDetail) communityCloseAnnDetail(true);
  if (!host.classList.contains('open')) { if (typeof layerPop === 'function') layerPop('community'); return; }
  if (typeof layerPop === 'function') layerPop('community');
  /* 退场方向与目标页一致：去工具(右)则分享向左滑出，回站点/助手(左)则向右滑出，统一 400ms var(--page-ease) */
  var toTools = targetTab === 'tools' || (restoreNav !== false && typeof activeTab !== 'undefined' && activeTab === 'tools');
  host.classList.toggle('from-left', toTools);
  host.classList.remove('open'); host.setAttribute('aria-hidden', 'true');
  if (typeof markTabSliding === 'function') markTabSliding(communityCanMotion() ? 440 : 240);
  if (restoreNav !== false) communitySyncNav(false);
}
function communitySetTab(t) {
  if (communityState.tab === t) {
    /* 真机: 状态与正文脱节时点当前页签(尤其公告)毫无反应像点不进去;
       正文标记对不上就强制重渲染纠偏, 对得上才忽略重复点击。 */
    var _b = document.querySelector('#communityHost .cm-body');
    if (_b && _b.getAttribute('data-cm-body-tab') === t) return;
    communityState._enter = 'tab'; communityState._prevTab = t;
    renderCommunity(); return;
  }
  communityState._prevTab = communityState.tab;
  communityState.tab = t;
  communityState.annDetail = null;
  communityState._enter = 'tab';
  renderCommunity();
  if (t === 'mine') communityRefreshMineStatus();
}
var _cmSwipe = null;
var _cmLongPressAt = 0;
function communitySwipeStart(ev) {
  var t = ev.touches ? ev.touches[0] : ev;
  if (!t) return;
  if (ev.pointerType === 'mouse' && ev.button !== 0) return;
  if (ev.target.closest && ev.target.closest('input,textarea,select,button,a,label')) { _cmSwipe = null; return; }
  _cmSwipe = { x: t.clientX, y: t.clientY, t: Date.now() };
}
function communitySwipeCancel() { _cmSwipe = null; }
function communitySwipeMove(ev) {
  /* 滑动锁定(>24px 横向)即取消长按, 防慢滑触发删除/配置 */
  if (!_cmSwipe || !ev) return;
  if (Math.abs(ev.clientX - _cmSwipe.x) > 24) { communityMinePressCancel(); communityTitlePressCancel(); }
}
function communitySwipeEnd(ev) {
  /* 长按刚触发(600ms 内)的抬手不切页签, 防确认框后页签乱跳 */
  if (Date.now() - _cmLongPressAt < 600) { _cmSwipe = null; return; }
  if (!_cmSwipe) return;
  var t = ev.changedTouches ? ev.changedTouches[0] : ev;
  if (!t) { _cmSwipe = null; return; }
  var dx = t.clientX - _cmSwipe.x, dy = t.clientY - _cmSwipe.y;
  _cmSwipe = null;
  if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
  communityState._swipeSuppressUntil = Date.now() + 400;
  var order = ['ann', 'stations', 'activities', 'mine'];
  var i = order.indexOf(communityState.tab); if (i < 0) return;
  var next = dx < 0 ? order[i + 1] : order[i - 1];
  if (next) communitySetTab(next);
}
function communitySetAnnFilter(v) { communityState.annFilter = v; communityState._enter = 'filter'; renderCommunity(); }
/* 页签滑块：与总览 syncSegThumb 同几何（offsetLeft-3），.anim 走
   var(--dur-bar) var(--spring-jelly-bar)，再叠 YouthMotion 液态拉伸 */
function communitySyncSegThumb(animateFromPrev) {
  var wrap = document.getElementById('cmSegWrap');
  var thumb = document.getElementById('cmSegThumb');
  if (!wrap || !thumb) return;
  var active = wrap.querySelector('.seg-btn.on');
  if (!active) return;
  var place = function (btn) {
    thumb.style.width = btn.offsetWidth + 'px';
    thumb.style.transform = 'translate3d(' + (btn.offsetLeft - 3) + 'px, 0, 0)';
  };
  var prev = animateFromPrev ? wrap.querySelector('[data-cm-tab="' + communityState._prevTab + '"]') : null;
  if (prev && prev !== active && communityCanMotion()) {
    thumb.classList.remove('anim');
    place(prev);
    /* 双 rAF 后再挂 .anim 滑向新页签（不做同步强制回流，UI 审计 P1） */
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (!thumb.isConnected) return;
        thumb.classList.add('anim');
        place(active);
      });
    });
    var dir = (COMMUNITY_TAB_ORDER[communityState.tab] || 0) - (COMMUNITY_TAB_ORDER[communityState._prevTab] || 0);
    if (window.YouthMotion && typeof window.YouthMotion.pulseSegLiquid === 'function') {
      window.YouthMotion.pulseSegLiquid(thumb, dir);
    }
  } else {
    thumb.classList.remove('anim');
    place(active);
  }
}
/* 卡片入场：jz-rise（.82s var(--jz-spring)，--i*85ms 交错），与总览入场同上限 10；
   只在打开/切页签/筛选时触发，勾选投稿等普通重渲染不重播 */
function communityApplyEntrance(host, mode) {
  if (!communityCanMotion()) return;
  var items = [];
  if (mode === 'open') {
    items = Array.prototype.slice.call(host.querySelectorAll('.cm-wrap > .ov-head-row, .cm-wrap > .cm-seg, .cm-wrap > .cm-hint'));
  }
  var cards = host.querySelectorAll('.cm-body .cm-share-entry, .cm-body .cm-group, .cm-body .cm-form-card, .cm-body .cm-empty');
  items = items.concat(Array.prototype.slice.call(cards));
  for (var i = 0; i < items.length && i < 10; i++) {
    items[i].style.setProperty('--i', i);
    items[i].classList.add('jz-rise');
    /* 入场结束摘类：jz-rise fill both 会盖住后续 .pressing 按压 transform */
    (function (el) {
      el.addEventListener('animationend', function () { el.classList.remove('jz-rise'); }, { once: true });
    })(items[i]);
  }
}

function renderCommunity() {
  var host = document.getElementById('communityHost');
  if (!host) return;
  var tab = communityState.tab;
  if (tab === 'share') { tab = 'stations'; communityState.tab = 'stations'; communityState.shareOpen = true; }
  var demoBadge = communityState.demo ? '<span class="mini-pill info">演示数据</span>'
    : (tab === 'activities' && communityState.actDemo ? '<span class="mini-pill info">活动演示数据</span>' : '');
  var tabs = [['ann', '公告'], ['stations', '新站分享'], ['activities', '活动分享'], ['mine', '我的投稿']];
  var enter = communityState._enter;
  var bodyHtml = '';
  if (communityState.loading && !communityState.stations) bodyHtml = '<div class="cm-empty">加载中…</div>';
  else if (tab === 'ann') bodyHtml = communityAnnHtml();
  else if (tab === 'stations') bodyHtml = communityStationsHtml();
  else if (tab === 'activities') bodyHtml = communityActivitiesHtml();
  else bodyHtml = communityMineHtml();

  var existingWrap = host.querySelector('.cm-wrap');
  var existingBody = existingWrap ? existingWrap.querySelector('.cm-body') : null;
  var _keepScroll = (enter === 'tab' || enter === 'open') ? 0 : (existingWrap ? existingWrap.scrollTop : 0);
  var _focusSt = (typeof captureFocusState === 'function') ? captureFocusState(host) : null;

  if (existingWrap && existingBody && enter !== 'open') {
    /* 原地复用顶栏与页签滑块：刷新/切页签绝不重绘头部或清除 #cmSegThumb 内联位置，零闪烁 */
    var badgeHost = existingWrap.querySelector('.cm-demo-badge-slot');
    if (badgeHost && badgeHost.innerHTML !== demoBadge) badgeHost.innerHTML = demoBadge;
    communitySyncTopRefreshBtn();
    var segWrap = existingWrap.querySelector('#cmSegWrap');
    if (segWrap) {
      Array.prototype.forEach.call(segWrap.querySelectorAll('.seg-btn'), function (b) {
        b.classList.toggle('on', b.getAttribute('data-cm-tab') === tab);
      });
    }
    var cfgSlot = existingWrap.querySelector('.cm-cfg-slot');
    var cfgHtml = communityApiCfgHtml();
    if (cfgSlot && cfgSlot.innerHTML !== cfgHtml) morphHtmlInPlace(cfgSlot, cfgHtml, {});
    var errSlot = existingWrap.querySelector('.cm-err-slot');
    var errHtml = communityState.loadErr ? '<p class="cm-hint cm-load-err">' + esc(communityState.loadErr) + '</p>' : '';
    if (errSlot && errSlot.innerHTML !== errHtml) errSlot.innerHTML = errHtml;

    existingBody.setAttribute('data-cm-body-tab', tab);
    if (enter === 'tab' || enter === 'filter') {
      existingBody.innerHTML = bodyHtml;
      if (communityCanMotion()) {
        var cmDir = (enter === 'tab' && (COMMUNITY_TAB_ORDER[tab] || 0) < (COMMUNITY_TAB_ORDER[communityState._prevTab] || 0))
          ? 'filter-swap-l' : 'filter-swap-r';
        clearTimeout(existingBody._cmSwapT);
        if (existingBody._cmSwapRaf) { cancelAnimationFrame(existingBody._cmSwapRaf); existingBody._cmSwapRaf = null; }
        existingBody.classList.remove('filter-swap-r', 'filter-swap-l');
        existingBody._cmSwapRaf = requestAnimationFrame(function () {
          existingBody._cmSwapRaf = null;
          if (!existingBody || !existingBody.isConnected) return;
          existingBody.classList.add(cmDir);
          existingBody._cmSwapT = setTimeout(function () {
            if (existingBody && existingBody.isConnected) existingBody.classList.remove('filter-swap-r', 'filter-swap-l');
          }, 380);
        });
      }
    } else {
      morphHtmlInPlace(existingBody, bodyHtml, {
        listSelector: '.cm-row', animateRemove: false, animateAdd: false
      });
    }
    if (_focusSt && typeof restoreFocusState === 'function') restoreFocusState(_focusSt);
    if (enter === 'tab') existingWrap.scrollTop = 0;
    else if (_keepScroll && existingWrap.scrollTop !== _keepScroll) existingWrap.scrollTop = _keepScroll;
    if (enter === 'tab') communitySyncSegThumb(true);
  } else {
    var ptrSvg = (typeof PTR_SVG !== 'undefined' && PTR_SVG) ? PTR_SVG : COMMUNITY_PTR_SVG;
    var h = '<div id="cmPtrIndicator"><div class="ptr-pill" id="cmPtrPill">' + ptrSvg + '<span id="cmPtrText">下拉刷新</span></div></div>' +
      '<div class="wrap cm-wrap">' +
      '<div class="ov-head-row"><div class="cm-head-left">' +
      '<button type="button" class="tb-pill icon-only" onclick="closeCommunity()" aria-label="返回"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg></button>' +
      '<h1 class="ov-title" onpointerdown="communityTitlePressStart(event)" onpointermove="communityTitlePressMove(event)" onpointerup="communityTitlePressCancel()" onpointerleave="communityTitlePressCancel()" onpointercancel="communityTitlePressCancel()" oncontextmenu="return false">分享</h1><span class="cm-demo-badge-slot">' + demoBadge + '</span></div>' +
      '<div class="cm-head-actions">' +
      '<button type="button" class="tb-pill" onclick="communityAskAssistantTab()">问助手</button>' +
      '<button type="button" class="tb-pill cm-top-refresh' + (communityState.loading ? ' spinning' : '') + '" ' + (communityState.loading ? 'disabled aria-busy="true"' : 'aria-busy="false"') + ' onclick="communityLoad({manual:true})">' + ptrSvg + '<span class="cm-rf-txt">' + (communityState.loading ? '刷新中…' : '刷新') + '</span></button></div></div>' +
      '<div class="seg-wrap cm-seg" id="cmSegWrap"><div class="seg-thumb" id="cmSegThumb"></div>' + tabs.map(function (p) {
        return '<button type="button" class="seg-btn' + (tab === p[0] ? ' on' : '') + '" data-cm-tab="' + p[0] + '" onclick="communitySetTab(\'' + p[0] + '\')">' + p[1] + '</button>';
      }).join('') + '</div>' +
      '<p class="cm-hint">可以分享公益站和活动链接，不可发广告、钓鱼等违规内容</p>' +
      '<div class="cm-cfg-slot">' + communityApiCfgHtml() + '</div>' +
      '<div class="cm-err-slot">' + (communityState.loadErr ? '<p class="cm-hint cm-load-err">' + esc(communityState.loadErr) + '</p>' : '') + '</div>' +
      '<div class="cm-body" data-cm-body-tab="' + tab + '" onpointerdown="communitySwipeStart(event)" onpointermove="communitySwipeMove(event)" onpointerup="communitySwipeEnd(event)" onpointercancel="communitySwipeCancel()">' +
      bodyHtml + '</div></div>';
    host.innerHTML = h;
    if (_focusSt && typeof restoreFocusState === 'function') restoreFocusState(_focusSt);
    var _newWrap = host.querySelector('.cm-wrap');
    if (_newWrap) _newWrap.scrollTop = 0;
    communitySyncSegThumb(false);
  }
  /* 详情抽屉挂载在 document.body，刷新时若状态存在但节点缺失则补回 */
  if (communityState.annDetail && !document.getElementById('cmAnnSheet')) communityMountAnnDetail(true);
  /* 首帧加载中不消费入场标记，数据回来那一帧再播；只在首次打开播一次，后续切页不重复弹跳 */
  if (enter && !(communityState.loading && !communityState.stations)) {
    communityState._enter = '';
    if (enter === 'open' && !communityState._enteredOnce) {
      communityState._enteredOnce = true;
      communityApplyEntrance(host, enter);
    }
  }
}
function communityChipsHtml(items, cur, fn) {
  return '<div class="cm-chips">' + items.map(function (p) {
    return '<button type="button" class="ov-mode-chip' + (cur === p[0] ? ' on' : '') + '" onclick="' + fn + '(\'' + escJs(p[0]) + '\')">' + esc(p[1]) + '</button>';
  }).join('') + '</div>';
}
/* 公告页改版：公告 = 所有已发布站点 + 活动 + 站点公告的合并流，
   按发布时间倒序；活动上架自动生成的公告与活动本身同链接去重，
   不重复出现。点击任意一条开详情抽屉，邀请链接/邀请码/备注
   等主要信息逐行可复制。 */
function communityInviteCodeOf(item) {
  if (!item) return '';
  if (item.inviteCode) return String(item.inviteCode);
  var link = String(item.inviteUrl || item.url || '');
  if (!link) return '';
  try {
    var u = new URL(link);
    var keys = ['aff', 'invite_code', 'inviteCode', 'code', 'ref', 'invite'];
    for (var i = 0; i < keys.length; i++) {
      var v = u.searchParams.get(keys[i]);
      if (v) return v;
    }
    var m = u.pathname.match(/\/invite\/([^\/]+)/i);
    if (m) return decodeURIComponent(m[1]);
  } catch (e) {}
  return '';
}
function communityFmtTime(t) {
  var d = new Date(t);
  if (isNaN(d.getTime())) return String(t || '').slice(0, 16).replace('T', ' ');
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function communityAnnFeed() {
  var now = Date.now();
  var feed = [];
  (communityState.stations || []).forEach(function (s, i) {
    feed.push({ kind: 'station', idx: i, item: s, time: s.listedAt || s.updatedAt || '',
      title: s.name || '', sub: communityKindLabel(communityKindOf(s)) + ' · ' + communityTypeLabel(s.type),
      text: s.remark ? '备注：' + s.remark : (s.note || s.url || '') });
  });
  (communityState.activities || []).forEach(function (a, i) {
    if (a.expiresAt && new Date(a.expiresAt).getTime() <= now) return;
    feed.push({ kind: 'activity', idx: i, item: a, time: a.listedAt || a.updatedAt || '',
      title: a.title || '', sub: '活动 · ' + (a.expiresAt ? '有效期至 ' + String(a.expiresAt).slice(0, 10) : '长期有效'),
      text: a.description || '' });
  });
  var listedLinks = {};
  feed.forEach(function (f) {
    [f.item.url, f.item.inviteUrl].forEach(function (u) { if (u) listedLinks[String(u)] = 1; });
  });
  (communityState.anns || []).forEach(function (a, i) {
    if (a.sourceUrl && listedLinks[String(a.sourceUrl)]) return;
    feed.push({ kind: 'ann', idx: i, item: a, time: a.publishedAt || a.fetchedAt || '',
      title: a.title || '', sub: (a.stationName || '') + (a.kind === 'activity' ? ' · 活动' : ' · 中转站'),
      text: a.content || '' });
  });
  feed.sort(function (x, y) { return String(y.time).localeCompare(String(x.time)); });
  return feed;
}
function communityAnnHtml() {
  var f = communityState.annFilter;
  if (f !== 'station' && f !== 'activity') f = '';
  var feed = communityAnnFeed();
  var list = feed.filter(function (a) { return !f || (a.kind === 'activity' ? 'activity' : 'station') === f; });
  var h = communityChipsHtml([['', '全部'], ['station', '中转站'], ['activity', '活动']], f, 'communitySetAnnFilter');
  if (!list.length) return h + '<div class="cm-empty">暂无公告</div>';
  return h + '<div class="doc-list-group cm-group"><div class="mini-list">' + list.map(function (a) {
    var isDemo = a.kind === 'activity' ? (communityState.actDemo || communityIsDemoItem(a.item)) : communityIsDemoItem(a.item);
    var dotCls = a.kind === 'station' ? 'live' : (a.kind === 'activity' ? 'warn' : 'info');
    var kindPill = a.kind === 'activity' ? '<span class="mini-pill warn">活动</span>'
      : (a.kind === 'station' ? '<span class="mini-pill ok">中转站</span>' : '<span class="mini-pill info">公告</span>');
    return '<article class="mini cm-row cm-ann-row" role="button" tabindex="0" data-cm-key="ann:' + a.kind + ':' + esc(String(a.item.id || a.title) + '|' + a.time) + '"' +
      ' onclick="communityOpenAnnDetail(\'' + a.kind + '\',' + a.idx + ')"><span class="dot ' + dotCls + '"></span><div class="m-main">' +
      '<div class="m-name-line"><span class="m-name">' + esc(a.title) + '</span>' + kindPill +
      (isDemo ? '<span class="mini-pill info">演示</span>' : '') +
      '<span class="cm-time">' + esc(communityFmtTime(a.time).slice(5)) + '</span></div>' +
      '<div class="m-status">' + esc(a.sub) + '</div>' +
      (a.text ? '<p class="cm-text">' + esc(a.text) + '</p>' : '') +
      '</div><span class="cm-chev">›</span></article>';
  }).join('') + '</div></div>';
}
function communityMountAnnDetail(alreadyOpen) {
  if (!document.body || !communityState.annDetail) return;
  var old = document.getElementById('cmAnnSheet');
  if (old) old.remove();
  var oldMask = document.getElementById('cmAnnMask');
  if (oldMask) oldMask.remove();
  /* 挂在 document.body（z-index 120/121），脱离 #communityHost(z-index 40) 层叠上下文，
     确保绝不被底部导航栏(.glass-dock-wrap z-index 45)遮挡 */
  document.body.insertAdjacentHTML('beforeend', communityAnnDetailHtml());
  var sh = document.getElementById('cmAnnSheet');
  var mk = document.getElementById('cmAnnMask');
  if (alreadyOpen) {
    if (sh) sh.classList.add('open');
    if (mk) mk.classList.add('open');
  } else {
    requestAnimationFrame(function () {
      if (sh) sh.classList.add('open');
      if (mk) mk.classList.add('open');
    });
  }
}
function communityOpenAnnDetail(kind, idx) {
  if (communityState._swipeSuppressUntil && Date.now() < communityState._swipeSuppressUntil) return;
  communityState.annDetail = { kind: kind, idx: idx };
  communityMountAnnDetail(false);
}
function communityCloseAnnDetail(immediate) {
  var sh = document.getElementById('cmAnnSheet');
  var mk = document.getElementById('cmAnnMask');
  if (sh) sh.classList.remove('open');
  if (mk) mk.classList.remove('open');
  communityState.annDetail = null;
  var wait = (!immediate && communityCanMotion()) ? 300 : 0;
  if (!wait) {
    if (sh) sh.remove();
    if (mk) mk.remove();
    return;
  }
  setTimeout(function () {
    if (sh) sh.remove();
    if (mk) mk.remove();
  }, wait);
}
function communityAnnDetailItem() {
  var d = communityState.annDetail;
  if (!d) return null;
  var arr = d.kind === 'station' ? communityState.stations
    : (d.kind === 'activity' ? communityState.activities : communityState.anns);
  var item = arr && arr[d.idx];
  return item ? { kind: d.kind, idx: d.idx, item: item } : null;
}
function communityAnnDetailFields(d) {
  var it = d.item, fields = [];
  var fmtTime = communityFmtTime;
  if (d.kind === 'station') {
    if (it.inviteUrl) fields.push(['邀请链接', it.inviteUrl, 1]);
    var code = communityInviteCodeOf(it);
    if (code) fields.push(['邀请码', code, 1]);
    if (it.url) fields.push(['站点地址', it.url, 1]);
    if (it.remark) fields.push(['备注', it.remark, 1]);
    if (it.note) fields.push(['说明', it.note, 1]);
    fields.push(['类型', communityKindLabel(communityKindOf(it)) + ' · ' + communityTypeLabel(it.type), 0]);
    if (it.modelCount != null) fields.push(['模型数', String(it.modelCount) + ' 个模型', 0]);
    fields.push(['已被注册', communityRegisterCountText(it, communityIsDemoItem(it)).replace('已被注册 ', ''), 0]);
    if (it.listedAt) fields.push(['发布时间', fmtTime(it.listedAt), 0]);
  } else if (d.kind === 'activity') {
    if (it.url) fields.push(['邀请链接', it.url, 1]);
    var acode = communityInviteCodeOf(it);
    if (acode) fields.push(['邀请码', acode, 1]);
    if (it.description) fields.push(['活动说明', it.description, 1]);
    if (it.remark) fields.push(['备注', it.remark, 1]);
    fields.push(['有效期', it.expiresAt ? '至 ' + String(it.expiresAt).slice(0, 10) : '长期有效', 0]);
    fields.push(['已被注册', communityRegisterCountText(it, communityState.actDemo || communityIsDemoItem(it)).replace('已被注册 ', ''), 0]);
    if (it.listedAt) fields.push(['发布时间', fmtTime(it.listedAt), 0]);
  } else {
    if (it.content) fields.push(['公告内容', it.content, 1]);
    if (it.stationName) fields.push(['来源', it.stationName, 0]);
    if (it.sourceUrl) fields.push(['原文链接', it.sourceUrl, 1]);
    var t = it.publishedAt || it.fetchedAt;
    if (t) fields.push(['发布时间', fmtTime(t), 0]);
  }
  return fields;
}
function communityAnnDetailHtml() {
  var d = communityAnnDetailItem();
  if (!d) return '';
  var it = d.item;
  var title = d.kind === 'station' ? (it.name || '') : (it.title || '');
  var sub = d.kind === 'station' ? communityKindLabel(communityKindOf(it)) + ' · ' + communityTypeLabel(it.type)
    : (d.kind === 'activity' ? '活动 · ' + (it.expiresAt ? '有效期至 ' + String(it.expiresAt).slice(0, 10) : '长期有效')
      : (it.stationName || '') + (it.kind === 'activity' ? ' · 活动' : ' · 中转站'));
  var kindPill = d.kind === 'activity' ? '<span class="mini-pill warn">活动</span>'
    : (d.kind === 'station' ? '<span class="mini-pill ok">中转站</span>' : '<span class="mini-pill info">公告</span>');
  var isDemo = d.kind === 'activity' ? (communityState.actDemo || communityIsDemoItem(it)) : communityIsDemoItem(it);
  var fields = communityAnnDetailFields(d);
  var h = '<div class="cm-ann-mask" id="cmAnnMask" onclick="communityCloseAnnDetail()"></div>' +
    '<div class="cm-ann-sheet" id="cmAnnSheet" role="dialog" aria-label="详情">' +
    '<div class="cm-ann-head">' +
    '<div class="cm-ann-grab"></div>' +
    '<div class="m-name-line"><span class="cm-ann-title">' + esc(title) + '</span>' + kindPill +
    (isDemo ? '<span class="mini-pill info">演示</span>' : '') + '</div>' +
    '<div class="m-status">' + esc(sub) + '</div></div>' +
    '<div class="cm-ann-scroll">' +
    fields.map(function (fld) {
      return '<div class="cm-ann-field"><span class="cm-ann-lab">' + esc(fld[0]) + '</span>' +
        '<span class="cm-ann-val">' + esc(fld[1]) + '</span>' +
        (fld[2] ? '<button type="button" class="cm-ann-copy" onclick="communityCopyText(\'' + escJs(fld[1]) + '\',\'' + escJs(fld[0]) + '已复制\')">复制</button>' : '') +
        '</div>';
    }).join('') + '</div>' +
    '<div class="cm-actions cm-ann-acts">';
  if (d.kind === 'station') {
    var added = (typeof stations !== 'undefined' ? stations : []).some(function (st) { return communitySiteKey(st.siteUrl) === communitySiteKey(it.url); });
    if (it.inviteUrl && !isDemo) h += '<button type="button" class="btn btn-primary" onclick="communityOpenStationInvite(' + d.idx + ')">去注册</button>';
    h += isDemo ? '<button type="button" class="btn btn-ghost" disabled>演示站不可添加</button>'
      : added ? '<button type="button" class="btn btn-ghost" disabled>已添加</button>'
      : '<button type="button" class="btn btn-ghost" onclick="communityDoAdd(' + d.idx + ',false)">一键添加</button>';
  } else if (d.kind === 'activity') {
    h += isDemo ? '<button type="button" class="btn btn-ghost" disabled>演示活动不可打开</button>'
      : (it.url ? '<button type="button" class="btn btn-primary" onclick="communityAnnDetailOpenActivity()">去注册</button>' : '');
  } else if (it.sourceUrl && !isDemo) {
    h += '<button type="button" class="btn btn-primary" onclick="communityAnnDetailOpenSource()">打开原文</button>';
  }
  h += '<button type="button" class="btn btn-ghost" onclick="communityAnnDetailCopyAll()">复制全部信息</button>' +
    '</div></div>';
  return h;
}
function communityAnnDetailOpenActivity() {
  var d = communityAnnDetailItem();
  if (!d || d.kind !== 'activity') return;
  if (communityState.actDemo || communityIsDemoItem(d.item)) { tipMsg('这是演示活动，不能打开'); return; }
  var link = communityFullInviteLink(d.item);
  if (link) { communityReportRegisterClick('activity', d.item); communityOpenExternalUrl(link); }
}
function communityAnnDetailOpenSource() {
  var d = communityAnnDetailItem();
  if (!d || !d.item.sourceUrl) return;
  communityOpenExternalUrl(d.item.sourceUrl);
}
function communityAnnDetailCopyAll() {
  var d = communityAnnDetailItem();
  if (!d) return;
  var title = d.kind === 'station' ? (d.item.name || '') : (d.item.title || '');
  var text = title + '\n' + communityAnnDetailFields(d).map(function (fld) { return fld[0] + '：' + fld[1]; }).join('\n');
  communityCopyText(text, '全部信息已复制');
}
function communityToggleSharePanel() {
  if (communityState._shareClosing) return;
  if (communityState.shareOpen) {
    /* 收起：先播抽屉 240ms var(--jz-ease) 收拢，再重渲染移除 */
    var drawer = document.getElementById('cmShareDrawer');
    if (drawer && communityCanMotion()) {
      communityState._shareClosing = true;
      var entryBtn = document.querySelector('#communityHost .cm-share-entry');
      if (entryBtn) entryBtn.textContent = '分享我的站点';
      drawer.classList.remove('open');
      setTimeout(function () {
        communityState._shareClosing = false;
        communityState.shareOpen = false;
        if (communityState.tab === 'stations') renderCommunity();
      }, 250);
      return;
    }
    communityState.shareOpen = false;
    renderCommunity();
    return;
  }
  /* 展开：先以收拢态渲染，下一帧加 .open 播 400ms var(--jz-spring) 展开 */
  communityState.customStOpen = false;
  communityState._customStClosing = false;
  communityState.shareOpen = true;
  communityState._shareAnim = communityCanMotion();
  renderCommunity();
  if (communityState._shareAnim) {
    requestAnimationFrame(function () {
      var d = document.getElementById('cmShareDrawer');
      if (d) d.classList.add('open');
      communityState._shareAnim = false;
    });
  }
}
/* 注册计数：点击打开邀请链接注册时上报云端（同设备同目标只计一次防刷，
   本地也记一笔避免乐观 +1 重复）。演示数据不真上报，计数标演示。 */
var COMMUNITY_LS_CLICKED = 'mirror_community_clicked';
function communityClickedSet() {
  try { var a = JSON.parse(localStorage.getItem(COMMUNITY_LS_CLICKED) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function communityReportRegisterClick(kind, item) {
  if (!item || !item.id || communityIsDemoItem(item) || !communityApiBase()) return;
  var key = kind + ':' + item.id;
  var clicked = communityClickedSet();
  var firstLocal = clicked.indexOf(key) < 0;
  if (firstLocal) {
    clicked.push(key);
    try { localStorage.setItem(COMMUNITY_LS_CLICKED, JSON.stringify(clicked.slice(-500))); } catch (e) {}
    item.registerCount = (item.registerCount || 0) + 1;
    renderCommunity();
  }
  communityFetch('/registerClick', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: kind, id: item.id, deviceId: communityDeviceId() })
  }).then(function (d) {
    if (d && typeof d.registerCount === 'number' && item.registerCount !== d.registerCount) {
      item.registerCount = d.registerCount;
      renderCommunity();
    }
  }).catch(function () {
    if (firstLocal) {
      item.registerCount = Math.max(0, (item.registerCount || 1) - 1);
      try { localStorage.setItem(COMMUNITY_LS_CLICKED, JSON.stringify(communityClickedSet().filter(function (k) { return k !== key; }))); } catch (e) {}
      renderCommunity();
    }
  });
}
function communityRegisterCountText(item, isDemo) {
  var n = item && typeof item.registerCount === 'number' ? item.registerCount : 0;
  return '已被注册 ' + n + ' 次' + (isDemo ? '（演示计数）' : '');
}
function communityToggleCustomStationPanel() {
  if (communityState._customStClosing) return;
  if (communityState.customStOpen) {
    var drawer = document.getElementById('cmCustomStDrawer');
    if (drawer && communityCanMotion()) {
      communityState._customStClosing = true;
      var entryBtn = document.querySelector('#communityHost .cm-cus-entry');
      if (entryBtn) entryBtn.textContent = '上传未适配公益站';
      drawer.classList.remove('open');
      setTimeout(function () {
        communityState._customStClosing = false;
        communityState.customStOpen = false;
        if (communityState.tab === 'stations') renderCommunity();
      }, 250);
      return;
    }
    communityState.customStOpen = false;
    renderCommunity();
    return;
  }
  communityState.shareOpen = false;
  communityState._shareClosing = false;
  communityState.customStOpen = true;
  communityState._customStAnim = communityCanMotion();
  renderCommunity();
  if (communityState._customStAnim) {
    requestAnimationFrame(function () {
      var d = document.getElementById('cmCustomStDrawer');
      if (d) d.classList.add('open');
      communityState._customStAnim = false;
    });
  }
}
function communityCustomStationFormHtml() {
  var fm = communityState.customStForm || { name: '', url: '', stationKind: 'charity', type: 'unknown', inviteUrl: '', remark: '' };
  return '<article class="card cm-form-card"><div class="doc-sec-head" style="margin-top:0"><h2 class="doc-h2">上传未适配公益站</h2></div>' +
    '<div class="f-row"><label class="f-label lab" for="cmCusName">站点名称</label>' +
    '<input class="f-input" id="cmCusName" type="text" maxlength="60" placeholder="如：某某公益中转站" value="' + esc(fm.name || '') + '" oninput="communityState.customStForm.name=this.value"></div>' +
    '<div class="f-row"><label class="f-label lab" for="cmCusUrl">站点网址（必填，https）</label>' +
    '<input class="f-input" id="cmCusUrl" type="url" placeholder="https://example.com" value="' + esc(fm.url || '') + '" oninput="communityState.customStForm.url=this.value"></div>' +
    '<div class="f-row"><label class="f-label lab" for="cmCusKind">站点性质</label>' +
    '<select class="f-input" id="cmCusKind" aria-label="站点性质" onchange="communityState.customStForm.stationKind=this.value">' +
      '<option value="charity"' + (fm.stationKind !== 'paid' ? ' selected' : '') + '>公益站</option>' +
      '<option value="paid"' + (fm.stationKind === 'paid' ? ' selected' : '') + '>付费站</option></select></div>' +
    '<div class="f-row"><label class="f-label lab" for="cmCusType">站点架构 / 适配状态</label>' +
    '<select class="f-input" id="cmCusType" aria-label="站点架构或适配状态" onchange="communityState.customStForm.type=this.value">' +
      '<option value="unknown"' + ((fm.type !== 'newapi' && fm.type !== 'sub2api') ? ' selected' : '') + '>未适配 / 未知类型</option>' +
      '<option value="newapi"' + (fm.type === 'newapi' ? ' selected' : '') + '>New API</option>' +
      '<option value="sub2api"' + (fm.type === 'sub2api' ? ' selected' : '') + '>Sub2API</option></select></div>' +
    '<div class="f-row"><label class="f-label lab" for="cmCusInvite">邀请链接（可选，https）</label>' +
    '<input class="f-input" id="cmCusInvite" type="url" placeholder="https://…/register?aff=…" value="' + esc(fm.inviteUrl || '') + '" oninput="communityState.customStForm.inviteUrl=this.value"></div>' +
    '<div class="f-row"><label class="f-label lab" for="cmCusRemark">备注（可选）</label>' +
    '<textarea class="f-input" id="cmCusRemark" maxlength="2048" rows="3" placeholder="可填写未适配说明、额度/签到方式、长注册码等补充信息" oninput="communityState.customStForm.remark=this.value">' + esc(fm.remark || '') + '</textarea></div>' +
    '<p class="f-note">适用于镜站暂未适配、无法在站内登录的公益站手动投稿。只收站名、网址、邀请链接与备注，绝不收密钥与令牌。</p>' +
    '<button type="button" class="btn btn-primary cm-submit cm-cus-submit" ' + (communityState.submittingCustomSt ? 'disabled aria-busy="true"' : '') + ' onclick="communitySubmitCustomStation()">' + (communityState.submittingCustomSt ? '投稿中…请稍候' : '投稿未适配公益站') + '</button></article>';
}
function communitySubmitCustomStation() {
  if (communityState.submittingCustomSt) return;
  var fm = communityState.customStForm || {};
  var name = (fm.name || '').trim();
  var rawUrl = (fm.url || '').trim();
  var inviteUrl = (fm.inviteUrl || '').trim();
  var remark = (fm.remark || '').trim();
  var stationKind = fm.stationKind === 'paid' ? 'paid' : 'charity';
  var type = (fm.type === 'newapi' || fm.type === 'sub2api') ? fm.type : 'unknown';
  if (name.length < 2) { tipMsg('站点名称至少 2 个字符'); return; }
  if (/[<>"'`]/.test(name)) { tipMsg('站点名称不能包含非法字符'); return; }
  if (!rawUrl) { tipMsg('请填写站点网址'); return; }
  if (!/^https:\/\//i.test(rawUrl)) { tipMsg('站点网址须为 https:// 开头'); return; }
  var normUrl = '';
  try {
    var pu = new URL(rawUrl);
    if (pu.username || pu.password) { tipMsg('站点网址不能包含账号密码'); return; }
    normUrl = communityStationUrl(pu.toString());
  } catch (eU) { tipMsg('站点网址格式不正确'); return; }
  if (inviteUrl) {
    if (!/^https:\/\//i.test(inviteUrl)) { tipMsg('邀请链接须为 https:// 开头'); return; }
    try {
      var piu = new URL(inviteUrl);
      if (piu.username || piu.password) { tipMsg('邀请链接不能包含账号密码'); return; }
    } catch (eIu) { tipMsg('邀请链接格式不正确'); return; }
  }
  var badField = communityProfanityField([['站名', name], ['备注', remark]]);
  if (badField) { tipMsg(badField + '含违禁词（骂人及谐音变体），请修改后再投稿'); return; }
  var clientId = communityReusableClientId('station', normUrl, name) || communityNewClientSubmissionId();
  var payload = {
    name: name, url: normUrl, type: type, stationKind: stationKind,
    note: '未适配站点手动投稿', deviceId: communityDeviceId(), clientSubmissionId: clientId
  };
  if (inviteUrl) payload.inviteUrl = inviteUrl;
  if (remark) payload.remark = remark;
  communityUpsertMine({ name: name, url: normUrl, remark: remark, payload: payload, clientSubmissionId: clientId, status: 'sending', message: '投稿发送中，结果未确认', at: Date.now() });
  communityState.submittingCustomSt = true;
  renderCommunity();
  communityFetch('/submitStation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  }).then(function (d) {
    communityState.submittingCustomSt = false;
    communityUpsertMine({ name: name, url: normUrl, remark: remark, clientSubmissionId: clientId, submissionId: d.submissionId || '', status: d.status || 'pending', message: communityMineStatusMessage(d.status || 'pending', 'station', d.message), at: Date.now() });
    communityState.customStForm = { name: '', url: '', stationKind: 'charity', type: 'unknown', inviteUrl: '', remark: '' };
    communityState.customStOpen = false;
    communityState.tab = 'mine';
    renderCommunity();
    if (communityMineNormStatus(d.status) === 'listed') communityLoad();
    tipMsg(d.status === 'listed' ? '站点已自动通过并上架' : d.status === 'needs_human' ? '已提交人工审核，状态在「我的投稿」' : '投稿完成，审核状态在「我的投稿」');
  }).catch(function (e) {
    communityState.submittingCustomSt = false;
    var demo = !communityApiBase();
    var dup = !demo && communityIsDuplicateErr(e);
    var unknown = !demo && !dup && e && (e.code === 'timeout' || e.code === 'network');
    communityUpsertMine({ name: name, url: normUrl, remark: remark, clientSubmissionId: clientId, status: demo ? 'demo_pending' : (dup ? 'duplicate' : (unknown ? 'unknown' : 'failed')), message: demo ? '演示：未真正投稿' : (dup ? '这个站点已收录或已在审核队列中，分享已生效，不用重复投稿' : communitySubmitErrText(e)), at: Date.now() });
    communityState.tab = 'mine';
    renderCommunity();
    tipMsg(demo ? '演示投稿已记录' : (dup ? '已在分享中，不用重复投稿' : (e && e.code === 'timeout' ? '投稿超时，请检查网络后重试' : '投稿失败，可在「我的投稿」重试')));
  });
}
function communityStationsHtml() {
  var list = communityState.stations || [];
  var h = '<div class="cm-share-bar">' +
    '<button type="button" class="btn btn-primary cm-submit cm-share-entry" onclick="communityToggleSharePanel()">' +
    ((communityState.shareOpen && !communityState._shareClosing) ? '收起分享我的站点' : '分享我的站点') + '</button>' +
    '<button type="button" class="btn btn-ghost cm-submit cm-share-entry cm-cus-entry" onclick="communityToggleCustomStationPanel()">' +
    ((communityState.customStOpen && !communityState._customStClosing) ? '收起未适配上传' : '上传未适配公益站') + '</button>' +
    '</div>';
  if (communityState.shareOpen) {
    h += '<div class="cm-share-drawer' + ((communityState._shareAnim || communityState._shareClosing) ? '' : ' open') + '" id="cmShareDrawer">' +
      '<div class="cm-share-inner">' + communityShareHtml() + '</div></div>';
  }
  if (communityState.customStOpen) {
    h += '<div class="cm-share-drawer' + ((communityState._customStAnim || communityState._customStClosing) ? '' : ' open') + '" id="cmCustomStDrawer">' +
      '<div class="cm-share-inner">' + communityCustomStationFormHtml() + '</div></div>';
  }
  if (!list.length) return h + '<div class="cm-empty">暂无分享站点，点上方「分享我的站点」或「上传未适配公益站」投稿吧</div>';
  return h + '<div class="doc-list-group cm-group"><div class="mini-list">' + list.map(function (s, i) {
    var added = (typeof stations !== 'undefined' ? stations : []).some(function (st) { return communitySiteKey(st.siteUrl) === communitySiteKey(s.url); });
    var isDemo = communityIsDemoItem(s);
    return '<article class="mini cm-row" data-cm-key="st:' + esc(s.id || s.url || s.name || String(i)) + '"><span class="dot live"></span><div class="m-main">' +
      '<div class="m-name-line"><span class="m-name">' + esc(s.name) + '</span>' +
      '<span class="mini-pill info">' + communityTypeLabel(s.type) + '</span>' +
      '<span class="mini-pill ' + communityKindPillCls(communityKindOf(s)) + '">' + communityKindLabel(communityKindOf(s)) + '</span>' +
      (isDemo ? '<span class="mini-pill info">演示</span>' : '') +
      (s.inviteUrl ? '<span class="mini-pill warn">含邀请入口</span>' : '') + '</div>' +
      '<div class="cm-url">' + esc(s.url) + '</div>' +
      (s.modelCount != null ? '<div class="m-status">' + esc(String(s.modelCount)) + ' 个模型</div>' : '') +
      '<div class="m-status">' + communityRegisterCountText(s, isDemo) + '</div>' +
      (s.remark ? '<p class="cm-text">备注：' + esc(s.remark) + '</p>' : '') +
      '<div class="cm-actions">' + (isDemo
        ? '<button type="button" class="btn btn-ghost" disabled>演示站不可添加</button>'
        : added
        ? '<button type="button" class="btn btn-ghost" disabled>已添加</button>'
        : '<button type="button" class="btn btn-primary" onclick="communityAddStation(' + i + ')">一键添加</button>') +
      (s.inviteUrl && !isDemo ? '<button type="button" class="btn btn-ghost" onclick="communityOpenStationInvite(' + i + ')">去注册</button>' : '') +
      (s.inviteUrl ? '<button type="button" class="btn btn-ghost" onclick="communityCopyText(\'' + escJs(s.inviteUrl) + '\',\'邀请链接已复制\')">复制邀请链接</button>' : '') +
      (s.remark ? '<button type="button" class="btn btn-ghost" onclick="communityCopyText(\'' + escJs(s.remark) + '\',\'备注已复制\')">复制备注</button>' : '') +
      '</div>' +
      '<div class="cm-actions" id="cmAddChoice' + i + '"></div>' +
      '</div></article>';
  }).join('') + '</div></div>';
}
function communityAddStation(i) {
  var s = (communityState.stations || [])[i];
  if (!s) return;
  if (s.inviteUrl) {
    var box = document.getElementById('cmAddChoice' + i);
    if (box) {
      box.classList.add('stagger-in');
      box.innerHTML = '<button type="button" class="btn btn-primary" onclick="communityDoAdd(' + i + ',true)">打开注册并添加</button>' +
        '<button type="button" class="btn btn-ghost" onclick="communityDoAdd(' + i + ',false)">直接添加</button>';
      return;
    }
  }
  communityDoAdd(i, false);
}
function communityOpenStationInvite(i) {
  var s = (communityState.stations || [])[i];
  if (!s || !s.inviteUrl) return;
  if (communityIsDemoItem(s)) { tipMsg('这是演示站，不能打开'); return; }
  communityReportRegisterClick('station', s);
  communityOpenExternalUrl(s.inviteUrl);
}
function communityDoAdd(i, viaInvite) {
  var s = (communityState.stations || [])[i];
  if (!s) return;
  if (communityIsDemoItem(s)) { tipMsg('这是演示站，不能真实添加'); return; }
  if (!/^https:\/\//i.test(String(s.url || ''))) { tipMsg('这个站点地址不是 https，已拒绝添加'); return; }
  if (viaInvite && s.inviteUrl) { communityReportRegisterClick('station', s); communityOpenExternalUrl(s.inviteUrl); }
  var exists = stations.some(function (st) { return communitySiteKey(st.siteUrl) === communitySiteKey(s.url); });
  if (exists) { tipMsg('这个站点已经在你的列表里了'); renderCommunity(); return; }
  var st = {
    id: genUniqueId('s'), defName: s.name, name: s.name,
    siteUrl: communityStationUrl(s.url), webUrl: null,
    type: s.type === 'sub2api' ? 'webview' : 'newapi', apiBase: null,
    webLogin: s.type === 'sub2api', checkinPath: '/', ckPage: null,
    dataKind: 'none', checkin: 'pending', note: null, seed: null, extraRows: null,
    addedAt: Date.now(), state: 'idle', live: null, models: null, quotaPerUnit: null,
    proxy: null, customHeaders: null, hasSensitiveHeaders: false,
    remark: '分享页添加 · ' + communityKindLabel(communityKindOf(s)), customGroup: null,
    providerKind: communityKindOf(s) === 'paid' ? 'paid_relay' : null,
    stationKind: communityKindOf(s) === 'unknown' ? null : communityKindOf(s),
    adapterResolved: s.type === 'sub2api' ? 'sub2' : (s.type === 'newapi' ? 'newapi' : null),
    billingMode: 'prepaid', costTier: communityKindOf(s) === 'paid' ? 2 : (communityKindOf(s) === 'charity' ? 0 : 1), lowBalThreshold: null, subExpireAt: null,
    noKeyRequired: false, checkinDisabled: false
  };
  ensureAccounts(st);
  stations.push(st);
  saveStations('now');
  if (typeof renderAll === 'function') renderAll(null);
  tipMsg('已添加 ' + s.name + '，去站点页登录吧');
  renderCommunity();
}

/* ===== 自定义分享智能提取：粘贴一键复制文案 -> 标题/网址/有效期 =====
   邀请码一般已包含在邀请链接里（aff 后缀逐字保留），不再单独提取/回填；
   长注册码与邀请码不是一回事，由用户填备注框。提取只回填表单、结果可编辑。 */
/* 链接尾巴清理：Markdown [文案](链接) 的右括号、中文标点不属于链接；
   链接内部成对括号保留（右括号多于左括号才逐个剥）。 */
function communityTrimUrlTail(u) {
  var out = String(u || '').replace(/[，。；、,.!?！？;：:]+$/, '');
  while (out && /[)）\]}>]$/.test(out)) {
    var last = out.charAt(out.length - 1);
    var open = last === ')' ? '(' : (last === '）' ? '（' : (last === ']' ? '[' : (last === '}' ? '{' : '<')));
    var opens = out.split(open).length - 1, closes = out.split(last).length - 1;
    if (closes > opens) out = out.slice(0, -1).replace(/[，。；、,.!?！？;：:]+$/, '');
    else break;
  }
  return out;
}
/* 折行长链接拼接：链接被文案折行时，下一行若是纯链接字符且像续段
   （含 =/?&#% 或上一段以 =/?&#%-._~ 结尾）就拼回去，aff 不再静默丢失；
   普通下一行文字不拼。 */
function communityUnfoldUrls(raw) {
  var lines = String(raw || '').split(/\r?\n/);
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    while (/(?:https?:\/\/|www\.)\S*$/.test(line.trim()) && i + 1 < lines.length) {
      var nextLine = lines[i + 1].trim();
      var nm = nextLine.match(/^([A-Za-z0-9._~%/?#&=+\-]+)(\s+[\s\S]*)?$/);
      if (!nm) break;
      var tail = line.trim();
      if (!/[=/?&#%\-._~]$/.test(tail) && !/[=/?&#%]/.test(nm[1])) break;
      line = tail + nm[1];
      i++;
      if (nm[2]) { lines[i] = nm[2].trim(); i--; break; }
    }
    out.push(line);
  }
  return out.join('\n');
}
function communityValidDate(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  var dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}
function communityExtractActivity(text) {
  var raw0 = String(text || '').replace(/&amp;/gi, '&');
  var raw = communityUnfoldUrls(raw0);
  var out = { title: '', description: '', url: '', expiresAt: '' };
  if (!raw.trim()) return out;
  // 网址：https/http 原样保留（不强制改 https，改不改由用户确认），其次 www. 裸域名补 https
  var um = raw.match(/https?:\/\/[^\s<>"'）】》」』]+/i) || raw.match(/www\.[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?:\/[^\s<>"'）】》」』]*)?/i);
  if (um) out.url = communityTrimUrlTail(um[0]);
  if (out.url && !/^https?:\/\//i.test(out.url)) out.url = 'https://' + out.url;
  // 有效期：取文案里最晚的合法日期（活动区间取结束日）；2026-02-31 这类
  // 非法日期直接丢弃、绝不回填。支持 2026年12月31日/2026-12-31/12月31日
  var dates = [];
  var dm, dre = /(\d{4})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})\s*日?/g;
  while ((dm = dre.exec(raw))) {
    if (communityValidDate(+dm[1], +dm[2], +dm[3])) dates.push([+dm[1], +dm[2], +dm[3]]);
  }
  if (!dates.length) {
    var mdre = /(\d{1,2})\s*月\s*(\d{1,2})\s*日/g, nowY = new Date().getFullYear();
    while ((dm = mdre.exec(raw))) {
      if (!communityValidDate(nowY, +dm[1], +dm[2]) && !communityValidDate(nowY + 1, +dm[1], +dm[2])) continue;
      var y = nowY;
      if (new Date(y, +dm[1] - 1, +dm[2]).getTime() < Date.now() - 86400e3) y += 1;
      if (communityValidDate(y, +dm[1], +dm[2])) dates.push([y, +dm[1], +dm[2]]);
    }
  }
  if (dates.length) {
    dates.sort(function (a, b) { return (a[0] * 10000 + a[1] * 100 + a[2]) - (b[0] * 10000 + b[1] * 100 + b[2]); });
    var d0 = dates[dates.length - 1];
    out.expiresAt = d0[0] + '-' + ('0' + d0[1]).slice(-2) + '-' + ('0' + d0[2]).slice(-2);
  }
  // 标题：《》/【】优先，其次首个有意义行（跳过链接/码/日期行）
  var tm = raw.match(/《([^》]{2,60})》/) || raw.match(/【([^】]{2,60})】/);
  if (tm) out.title = tm[1].trim();
  var lines = raw.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
  if (!out.title) {
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i].replace(/^[\s🎉🔥✨⭐💥👉➡\-—·•#]+/u, '').trim();
      if (l.length < 4 || l.length > 80) continue;
      if (/https?:\/\/|www\./i.test(l)) continue;
      if (/^(邀请码|邀请口令|口令|兑换码|活动码|优惠码|注册码|推荐码|code|链接|地址|有效期|活动时间|截止)/i.test(l)) continue;
      if (/^\d{4}\s*[年\-/.]/.test(l)) continue;
      out.title = l.replace(/[：:]\s*$/, '').slice(0, 60);
      break;
    }
  }
  // 说明：去掉网址与纯码行后的文案（截 500）
  var descLines = lines.map(function (l) {
    return out.url ? l.replace(out.url, '').replace(/链接[:：]?\s*$/, '').trim() : l;
  }).filter(function (l) {
    if (!l) return false;
    if (/^(邀请码|邀请口令|口令|兑换码|活动码|优惠码|注册码|推荐码|code)\s*(?:为|是)?\s*[:：=]?\s*[A-Za-z0-9._~-]+\s*$/i.test(l)) return false;
    return true;
  });
  out.description = descLines.join('\n').replace(out.url, '').trim().slice(0, 500);
  if (out.description === out.title) out.description = '';
  return out;
}
function communityApplyExtract() {
  var ta = document.getElementById('cmActPaste');
  var text = ta ? ta.value : communityState.actPaste;
  communityState.actPaste = text || '';
  var r = communityExtractActivity(text);
  var got = [];
  if (r.title) { communityState.actForm.title = r.title; got.push('标题'); }
  if (r.description) { communityState.actForm.description = r.description; got.push('说明'); }
  if (r.url) { communityState.actForm.url = r.url; got.push('网址'); }
  if (r.expiresAt) { communityState.actForm.expiresAt = r.expiresAt; got.push('有效期 ' + r.expiresAt); }
  renderCommunity();
  tipMsg(got.length ? '已提取：' + got.join('、') + '，确认无误再投稿' : '没提取到关键信息，请手动填写');
}
/* 复制如实报：剪贴板 API 失败走 execCommand 兜底，两路都失败就明说
   复制失败，绝不假报已复制（真实性规矩）。 */
function communityCopyText(text, msg) {
  var fallback = function () {
    try {
      var ta = document.createElement('textarea');
      ta.value = String(text || '');
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:.01;font-size:16px;z-index:9999';
      document.body.appendChild(ta);
      ta.focus(); ta.select();
      try { ta.setSelectionRange(0, ta.value.length); } catch (e0) {}
      var okCopy = !!(document.execCommand && document.execCommand('copy'));
      document.body.removeChild(ta);
      tipMsg(okCopy ? msg : '复制失败，请长按手动复制');
      return okCopy;
    } catch (e) { tipMsg('复制失败，请长按手动复制'); return false; }
  };
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      /* 真机 WebView file:// 下 clipboard 可能挂住不 resolve 也不 reject，
         备注复制点了没反应就是它。600ms 超时强制走 execCommand 兜底。 */
      return Promise.race([
        navigator.clipboard.writeText(text),
        new Promise(function (_, rej) { setTimeout(function () { rej(new Error('clipboard-timeout')); }, 600); })
      ]).then(
        function () { tipMsg(msg); return true; },
        function () { return fallback(); });
    }
  } catch (e2) {}
  return Promise.resolve(fallback());
}
/* 完整邀请链接：有链接原样复制链接（aff 后缀逐字保留，不拼参数），
   点击打开注册走同一链接 */
function communityFullInviteLink(a) {
  // Verbatim: aff= suffix and every query param exactly as shared.
  // Never append/rewrite params (a spliced invite_code can break registration).
  if (!a || !a.url) return '';
  return String(a.url);
}

function communityToggleActPanel() {
  if (communityState._actClosing) return;
  if (communityState.actOpen) {
    var drawer = document.getElementById('cmActDrawer');
    if (drawer && communityCanMotion()) {
      communityState._actClosing = true;
      var entryBtn = document.querySelector('#communityHost .cm-act-entry');
      if (entryBtn) entryBtn.textContent = '分享我的活动';
      drawer.classList.remove('open');
      setTimeout(function () {
        communityState._actClosing = false;
        communityState.actOpen = false;
        if (communityState.tab === 'activities') renderCommunity();
      }, 250);
      return;
    }
    communityState.actOpen = false;
    renderCommunity();
    return;
  }
  communityState.actOpen = true;
  communityState._actAnim = communityCanMotion();
  renderCommunity();
  if (communityState._actAnim) {
    requestAnimationFrame(function () {
      var d = document.getElementById('cmActDrawer');
      if (d) d.classList.add('open');
      communityState._actAnim = false;
    });
  }
}
function communityActFormHtml() {
  var fm = communityState.actForm;
  return '<article class="card cm-form-card"><div class="doc-sec-head" style="margin-top:0"><h2 class="doc-h2">自定义分享投稿</h2></div>' +
    '<div class="f-row"><label class="f-label lab" for="cmActPaste">粘贴活动文案智能提取</label>' +
    '<textarea class="f-input" id="cmActPaste" rows="4" placeholder="把一键复制的活动文案粘贴到这里，自动提取标题、网址、有效期" oninput="communityState.actPaste=this.value" onpaste="setTimeout(communityApplyExtract,50)">' + esc(communityState.actPaste || '') + '</textarea></div>' +
    '<button type="button" class="btn btn-ghost cm-submit" onclick="communityApplyExtract()">智能提取并回填</button>' +
    '<div class="f-row"><label class="f-label lab" for="cmActTitle">标题</label>' +
    '<input class="f-input" id="cmActTitle" type="text" maxlength="60" placeholder="如：支付宝 API 活动邀请得额度" value="' + esc(fm.title) + '" oninput="communityState.actForm.title=this.value"></div>' +
    '<div class="f-row"><label class="f-label lab" for="cmActDesc">活动说明</label>' +
    '<textarea class="f-input" id="cmActDesc" maxlength="500" rows="3" placeholder="怎么参加、得什么额度、有什么门槛" oninput="communityState.actForm.description=this.value">' + esc(fm.description) + '</textarea></div>' +
    '<div class="f-row"><label class="f-label lab" for="cmActUrl">邀请链接（必填，含邀请码）</label>' +
    '<input class="f-input" id="cmActUrl" type="url" placeholder="https://…/register?aff=…" value="' + esc(fm.url) + '" oninput="communityState.actForm.url=this.value"></div>' +
    '<div class="f-row"><label class="f-label lab" for="cmActRemark">备注（长注册码等补充信息，可选）</label>' +
    '<textarea class="f-input" id="cmActRemark" maxlength="2048" rows="3" placeholder="长注册码、参加方式等补充信息，完整保留" oninput="communityState.actForm.remark=this.value">' + esc(fm.remark || '') + '</textarea></div>' +
    '<div class="f-row"><label class="f-label lab" for="cmActExp">有效期（选填，空=长期有效）</label>' +
    '<input class="f-input" id="cmActExp" type="date" aria-label="有效期" value="' + esc(fm.expiresAt) + '" onchange="communityState.actForm.expiresAt=this.value"></div>' +
    '<p class="f-note">邀请链接必填（邀请码已含在链接里）；有效期选填，不填长期有效；长注册码填备注。只收标题/说明/链接/备注/有效期，绝不收账号密钥。短链、钓鱼词会被拦下转人工。</p>' +
    '<button type="button" class="btn btn-primary cm-submit cm-share-submit" ' + (communityState.submittingActivity ? 'disabled aria-busy="true"' : '') + ' onclick="communitySubmitActivity()">' + (communityState.submittingActivity ? '投稿中…请稍候' : '投稿活动分享') + '</button></article>';
}
function communityActivitiesHtml() {
  var now = Date.now();
  var list = (communityState.activities || []).filter(function (a) {
    return !a.expiresAt || new Date(a.expiresAt).getTime() > now;
  });
  var shown = list;
  var h = '<button type="button" class="btn btn-primary cm-submit cm-share-entry cm-act-entry" onclick="communityToggleActPanel()">' +
    ((communityState.actOpen && !communityState._actClosing) ? '收起分享我的活动' : '分享我的活动') + '</button>';
  if (communityState.actOpen) {
    h += '<div class="cm-share-drawer' + ((communityState._actAnim || communityState._actClosing) ? '' : ' open') + '" id="cmActDrawer">' +
      '<div class="cm-share-inner">' + communityActFormHtml() + '</div></div>';
  }
  if (communityState.actDemo) {
    h += '<p class="cm-hint cm-load-err">以下为演示活动，演示链接不可打开。</p>';
  }
  if (!shown.length) h += '<div class="cm-empty">暂无活动分享，点上方「分享我的活动」投稿吧</div>';
  else h += '<div class="doc-list-group cm-group"><div class="mini-list">' + shown.map(function (a, i) {
    var days = a.expiresAt ? Math.max(0, Math.ceil((new Date(a.expiresAt).getTime() - now) / 86400e3)) : null;
    var isDemoAct = communityState.actDemo || communityIsDemoItem(a);
    return '<article class="mini cm-row" data-cm-key="act:' + esc(a.id || ((a.url || '') + '|' + (a.title || ''))) + '"><span class="dot warn"></span><div class="m-main">' +
      '<div class="m-name-line"><span class="m-name">' + esc(a.title || '') + '</span>' +
      (isDemoAct ? '<span class="mini-pill info">演示</span>' : '') + '</div>' +
      '<p class="cm-text">' + esc(a.description || '') + '</p>' +
      (a.url ? '<div class="cm-url">' + esc(a.url) + '</div>' : '') +
      (a.remark ? '<p class="cm-text">备注：' + esc(a.remark) + '</p>' : '') +
      '<div class="m-status">' + (a.expiresAt ? '有效期至 ' + esc(String(a.expiresAt).slice(0, 10)) + (days != null ? ' · 还剩 ' + days + ' 天' : '') : '长期有效') + '</div>' +
      '<div class="m-status">' + communityRegisterCountText(a, isDemoAct) + '</div>' +
      '<div class="cm-actions">' + (isDemoAct
        ? '<button type="button" class="btn btn-ghost" disabled>演示活动不可打开</button>'
        : a.url
        ? '<button type="button" class="btn btn-primary" onclick="communityOpenActivity(' + i + ')">去注册</button>' +
          '<button type="button" class="btn btn-ghost" onclick="communityCopyText(\'' + escJs(communityFullInviteLink(a)) + '\',\'邀请链接已复制\')">复制邀请链接</button>'
        : '') +
        (a.remark ? '<button type="button" class="btn btn-ghost" onclick="communityCopyText(\'' + escJs(a.remark) + '\',\'备注已复制\')">复制备注</button>' : '') +
      '</div>' +
      '</div></article>';
  }).join('') + '</div></div>';
  return h;
}
function communityOpenActivity(i) {
  var now = Date.now();
  var shown = (communityState.activities || []).filter(function (a) {
    return !a.expiresAt || new Date(a.expiresAt).getTime() > now;
  });
  var a = shown[i];
  if (communityState.actDemo || communityIsDemoItem(a)) { tipMsg('这是演示活动，不能打开'); return; }
  var link = communityFullInviteLink(a);
  if (link) { communityReportRegisterClick('activity', a); communityOpenExternalUrl(link); }
}
function communitySubmitActivity() {
  if (communityState.submittingActivity) return; // 防连点：投稿中重复点击直接忽略
  var fm = communityState.actForm;
  var title = (fm.title || '').trim(), desc = (fm.description || '').trim(), url = (fm.url || '').trim(), remark = (fm.remark || '').trim();
  if (title.length < 2) { tipMsg('活动标题至少 2 个字符'); return; }
  if (desc.length < 4) { tipMsg('活动说明至少 4 个字符'); return; }
  if (!url) { tipMsg('请填写邀请链接'); return; }
  if (!/^https:\/\//i.test(url)) { tipMsg('活动链接须为 https'); return; }
  /* 同一活动本人最多分享 3 条（云端同规则权威拦截，这里先提示） */
  var sameMine = communityMine().filter(function (m) {
    return m.kind === 'activity' && m.status !== 'failed' && m.status !== 'rejected' &&
      m.status !== 'auto_rejected' && (m.url === url || m.name === title);
  }).length;
  if (sameMine >= 3) { tipMsg('同一活动你最多分享 3 条，已达上限'); return; }
  var badActField = communityProfanityField([['标题', title], ['活动说明', desc], ['备注', remark]]);
  if (badActField) { tipMsg(badActField + '含违禁词（骂人及谐音变体），请修改后再投稿'); return; }
  var expIso = null; // 有效期非必填：空=长期有效，不自动下架
  if (fm.expiresAt) {
    var exp = new Date(fm.expiresAt + 'T23:59:59+08:00');
    if (isNaN(exp.getTime()) || exp.getTime() <= Date.now()) { tipMsg('有效期必须在未来'); return; }
    expIso = exp.toISOString();
  }
  var clientId = communityReusableClientId('activity', url, title) || communityNewClientSubmissionId();
  var payload = { kind: 'activity', title: title, description: desc, url: url, remark: remark, expiresAt: expIso, deviceId: communityDeviceId(), clientSubmissionId: clientId };
  /* 发送前先落本地记录: 投稿途中杀进程/超时, 记录与幂等 id 都在,
     下次打开可按 clientId 对账, 不会变成无头重复投稿。 */
  communityUpsertMine({ kind: 'activity', name: title, url: url, remark: remark, payload: payload, clientSubmissionId: clientId, status: 'sending', message: '投稿发送中，结果未确认', at: Date.now() });
  communityState.submittingActivity = true; renderCommunity(); // 立即 loading 禁用，不让用户以为卡住连点
  communityFetch('/submitStation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  }).then(function (d) {
    communityState.submittingActivity = false;
    communityUpsertMine({ kind: 'activity', name: title, url: url, remark: remark, clientSubmissionId: clientId, submissionId: d.submissionId || '', status: d.status || 'pending', message: communityMineStatusMessage(d.status || 'pending', 'activity', d.message), at: Date.now() });
    communityState.actForm = { title: '', description: '', url: '', remark: '', expiresAt: '' }; communityState.actPaste = ''; communityState.actOpen = false;
    communityState.tab = 'mine'; renderCommunity();
    if (communityMineNormStatus(d.status) === 'listed') communityLoad();
    tipMsg(d.status === 'listed' ? '活动已自动通过并上架' : d.status === 'needs_human' ? '活动已转人工审核，状态在「我的投稿」' : '活动投稿完成，审核状态在「我的投稿」');
  }).catch(function (e) {
    communityState.submittingActivity = false;
    var demo = !communityApiBase();
    var dup = !demo && communityIsDuplicateErr(e);
    var unknown = !demo && !dup && e && (e.code === 'timeout' || e.code === 'network');
    communityUpsertMine({ kind: 'activity', name: title, url: url, remark: remark, clientSubmissionId: clientId, status: demo ? 'demo_pending' : (dup ? 'duplicate' : (unknown ? 'unknown' : 'failed')), message: demo ? '演示：未真正投稿' : (dup ? '这个活动已在分享中或审核队列中，不用重复投稿' : communitySubmitErrText(e)), at: Date.now() });
    communityState.tab = 'mine'; renderCommunity();
    tipMsg(demo ? '演示投稿已记录' : (dup ? '已在分享中，不用重复投稿' : (e && e.code === 'timeout' ? '投稿超时，请检查网络后重试' : '投稿失败，可重试')));
  });
}
function communityCandidateShareStatus(key) {
  if (!key) return '';
  if (!communityState.demo && Array.isArray(communityState.stations)) {
    for (var i = 0; i < communityState.stations.length; i++) {
      var s = communityState.stations[i];
      if (!s || communityIsDemoItem(s)) continue;
      var sk = communitySiteKey(s.url || s.inviteUrl || '');
      if (sk && sk === key) return 'shared';
    }
  }
  var mine = communityMine();
  var foundPending = false;
  for (var j = 0; j < mine.length; j++) {
    var m = mine[j];
    if (!m || m.kind === 'activity') continue;
    var mk = communitySiteKey(m.url || '');
    if (!mk || mk !== key) continue;
    var st = communityMineNormStatus(m.status);
    if (st === 'listed' || st === 'duplicate') return 'shared';
    if (st === 'pending' || st === 'needs_human' || st === 'sending' || st === 'unknown') foundPending = true;
  }
  return foundPending ? 'pending' : '';
}
function communityShareHtml() {
  var cands = communityShareCandidates();
  if (!cands.length) return '<div class="cm-empty">还没有已登录站点，先去站点页添加登录吧</div>';
  var h = '';
  h += '<div class="doc-list-group cm-group"><div class="mini-list">' + cands.map(function (c) {
    var shSt = communityCandidateShareStatus(c.key);
    var isShared = shSt === 'shared';
    var isPending = shSt === 'pending';
    var locked = isShared || isPending;
    if (locked && communityState.shareSel[c.key]) delete communityState.shareSel[c.key];
    var sel = !locked && !!communityState.shareSel[c.key];
    var kind = communityState.shareKind[c.key] || c.stationKind;
    var statusTail = isShared ? ' · 已在新站分享中' : (isPending ? ' · 已投稿审核中' : '');
    return '<article class="mini cm-row' + (locked ? ' cm-row-shared' : '') + '" data-cm-key="share:' + esc(c.key) + '"><div class="m-main">' +
      '<div class="m-name-line"><span class="m-name">' + esc(c.name) + '</span>' +
      '<span class="mini-pill info">' + communityTypeLabel(c.type) + '</span>' +
      '<span class="mini-pill ' + communityKindPillCls(kind) + '">' + communityKindLabel(kind) + '</span>' +
      (isShared ? '<span class="mini-pill ok">已分享</span>' : (isPending ? '<span class="mini-pill warn">审核中</span>' : '')) + '</div>' +
      '<div class="cm-url">' + esc(c.url) + '</div>' +
      '<div class="m-status">签到：' + esc(c.checkin) + (c.acctN > 1 ? ' · ' + c.acctN + ' 个已登录账号已去重' : '') + statusTail + '</div>' +
      (locked ? '' : (
      '<div class="cm-share-fields' + (sel ? ' open' : '') + '" data-fields="' + esc(c.key) + '"><div class="cm-share-fields-inner">' +
      '<select class="f-input cm-invite" aria-label="付费站还是公益站" onchange="communityState.shareKind[\'' + escJs(c.key) + '\']=this.value">' +
        '<option value="unknown"' + (kind === 'unknown' ? ' selected' : '') + '>请选择：付费站还是公益站</option>' +
        '<option value="charity"' + (kind === 'charity' ? ' selected' : '') + '>公益站</option>' +
        '<option value="paid"' + (kind === 'paid' ? ' selected' : '') + '>付费站</option></select>' +
        '<div class="cm-invite-row"><input class="f-input cm-invite" data-focus-key="invite:' + esc(c.key) + '" type="url" placeholder="你的邀请链接（可选）" value="' + esc(communityState.shareInvite[c.key] || '') + '" oninput="communityState.shareInvite[\'' + escJs(c.key) + '\']=this.value">' +
        '<button type="button" class="btn btn-ghost cm-invite-btn" data-invite-btn="' + esc(c.key) + '" ' + (communityState.shareInviteBusy[c.key] ? 'disabled' : '') + ' onclick="communityAutoFetchInvite(\'' + escJs(c.key) + '\',false)">' + (communityState.shareInviteBusy[c.key] ? '获取中…' : '自动获取') + '</button></div>' +
        '<div class="cm-invite-st' + ((communityState.shareInviteNote[c.key] && communityState.shareInviteNote[c.key].indexOf('已') === 0) ? ' ok' : '') + '" data-invite-st="' + esc(c.key) + '">' + esc(communityState.shareInviteNote[c.key] || '') + '</div>' +
        '<textarea class="f-input cm-invite" data-focus-key="remark:' + esc(c.key) + '" maxlength="2048" rows="2" placeholder="备注：长注册码等补充信息（可选）" aria-label="备注" oninput="communityState.shareRemark[\'' + escJs(c.key) + '\']=this.value">' + esc(communityState.shareRemark[c.key] || '') + '</textarea></div></div>')) +
      '</div>' + (locked
        ? '<span class="cm-shared-badge ' + (isShared ? 'ok' : 'warn') + '">' + (isShared ? '已分享' : '审核中') + '</span>'
        : '<label class="ar-sw"><input type="checkbox" class="cm-check" data-key="' + esc(c.key) + '"' + (sel ? ' checked' : '') + ' onchange="communityToggleShare(this)" aria-label="分享 ' + esc(c.name) + '"></label>') + '</article>';
  }).join('') + '</div></div>';
  var n = Object.keys(communityState.shareSel).filter(function (k) { return communityState.shareSel[k] && !communityCandidateShareStatus(k); }).length;
  h += '<button type="button" class="btn btn-primary cm-submit cm-share-submit" ' + ((n && !communityState.submittingShare) ? '' : 'disabled') + (communityState.submittingShare ? ' aria-busy="true"' : '') + ' onclick="communitySubmitShare()">' + (communityState.submittingShare ? ('投稿中…请稍候' + (communityState.submitProgress ? '（' + esc(communityState.submitProgress) + '）' : '')) : ('一键投稿分享（' + n + ' 个）')) + '</button>';
  return h;
}
function communityExtractInviteFromObj(st, obj, isNewApi) {
  if (!obj || typeof obj !== 'object') return '';
  var d = (obj.data && typeof obj.data === 'object') ? obj.data : obj;
  var directKeys = ['invite_url', 'inviteUrl', 'aff_url', 'affUrl', 'referral_url', 'referralUrl', 'share_url', 'shareUrl'];
  for (var i = 0; i < directKeys.length; i++) {
    var v = d[directKeys[i]] || obj[directKeys[i]];
    if (typeof v === 'string' && /^https:\/\//i.test(v.trim()) && v.trim().length <= 2048) {
      if (!/[?&](token|access_token|api_key|key|secret|password)=/i.test(v)) return v.trim();
    }
  }
  if (isNewApi) {
    var code = '';
    if (typeof obj.data === 'string' && obj.success !== false) code = obj.data.trim();
    else code = String(d.aff_code || d.affCode || d.code || obj.aff_code || '').trim();
    if (/^[A-Za-z0-9_-]{2,64}$/.test(code)) {
      var baseUrl = communityStationUrl(st.siteUrl).replace(/\/+$/, '');
      if (/^https:\/\//i.test(baseUrl)) return baseUrl + '/register?aff=' + encodeURIComponent(code);
    }
  }
  return '';
}
function communitySyncInviteRowDom(key) {
  var inp = document.querySelector('[data-focus-key="invite:' + key + '"]');
  if (inp && document.activeElement !== inp && typeof communityState.shareInvite[key] === 'string') {
    inp.value = communityState.shareInvite[key];
  }
  var b = document.querySelector('[data-invite-btn="' + key + '"]');
  if (b) {
    var busy = !!communityState.shareInviteBusy[key];
    b.disabled = busy;
    b.textContent = busy ? '获取中…' : '自动获取';
  }
  var stEl = document.querySelector('[data-invite-st="' + key + '"]');
  if (stEl) {
    var note = communityState.shareInviteNote[key] || '';
    stEl.textContent = note;
    stEl.classList.toggle('ok', note.indexOf('已') === 0);
  }
}
async function communityAutoFetchInvite(key, silent) {
  if (!key || communityState.shareInviteBusy[key]) return '';
  var st = (typeof stations !== 'undefined' ? stations : []).find(function (s) {
    return s && s.siteUrl && communitySiteKey(s.siteUrl) === key;
  });
  if (!st) return '';
  var isNewApi = false;
  try { isNewApi = (typeof stationFamily === 'function' && stationFamily(st) === 'newapi') || st.type === 'newapi' || st.adapterResolved === 'newapi'; } catch (eF) { isNewApi = st.type === 'newapi'; }
  /* 第 1 层：本地缓存（st.affUrl 或已拉取的 webUserRaw），零网络耗时 */
  if (silent && st.affUrl && /^https:\/\//i.test(String(st.affUrl))) {
    communityState.shareInvite[key] = String(st.affUrl).trim();
    communityState.shareInviteNote[key] = '已自动填入本站邀请链接';
    communitySyncInviteRowDom(key);
    return communityState.shareInvite[key];
  }
  var acct = null, cred = null;
  try {
    var accts = typeof ensureAccounts === 'function' ? ensureAccounts(st) : [{ id: st.activeAcctId || 'default' }];
    acct = accts.find(function (a) { return communityAcctLoggedIn(st, a); }) || accts[0];
    cred = (typeof getCredFor === 'function' && acct) ? getCredFor(st, acct) : (typeof getCred === 'function' ? getCred(st) : null);
  } catch (eAc) {}
  if (silent && cred && cred.webUserRaw) {
    try {
      var rawObj = typeof cred.webUserRaw === 'string' ? JSON.parse(cred.webUserRaw) : cred.webUserRaw;
      var hit0 = communityExtractInviteFromObj(st, rawObj, isNewApi);
      if (hit0) {
        st.affUrl = hit0;
        if (typeof saveStations === 'function') saveStations();
        communityState.shareInvite[key] = hit0;
        communityState.shareInviteNote[key] = '已自动填入本站邀请链接';
        communitySyncInviteRowDom(key);
        return hit0;
      }
    } catch (eRaw) {}
  }
  /* 第 2/3 层：复用已登录会话/系统访问令牌实拉接口 */
  if (typeof stationFetcher !== 'function' || typeof siteOrigin !== 'function') {
    if (!silent) tipMsg('当前环境不支持自动获取邀请链接');
    return '';
  }
  communityState.shareInviteBusy[key] = true;
  communityState.shareInviteNote[key] = '正在自动获取邀请链接…';
  communitySyncInviteRowDom(key);
  var found = '';
  try {
    var runner = (typeof makeAcctRunner === 'function' && acct) ? makeAcctRunner(st, acct) : st;
    var base = siteOrigin(runner);
    var fetcher = stationFetcher(runner);
    var headers = {};
    var uid = cred ? (cred.userId || cred.webUserId) : '';
    if (uid && typeof attachNewApiUser === 'function') attachNewApiUser(headers, runner, uid);
    if (cred) {
      if (cred.webAccessToken) headers['Authorization'] = 'Bearer ' + cred.webAccessToken;
      else if (cred.webToken) headers['Authorization'] = 'Bearer ' + cred.webToken;
      else if (cred.token) headers['Authorization'] = 'Bearer ' + cred.token;
    }
    var paths = isNewApi
      ? ['/api/user/aff', '/api/user/self']
      : ['/api/v1/user/aff', '/api/v1/user/invite', '/api/v1/auth/me', '/api/user/profile', '/api/user/info'];
    for (var pi = 0; pi < paths.length; pi++) {
      var res = null;
      try { res = await fetcher(base + paths[pi], { method: 'GET', headers: headers, timeoutMs: 6500 }); } catch (eReq) {}
      if (!res || !res.ok || !res.text) continue;
      var parsed = null;
      try { parsed = JSON.parse(res.text); } catch (eJ) {}
      if (!parsed || typeof parsed !== 'object') continue;
      found = communityExtractInviteFromObj(st, parsed, isNewApi);
      if (found) break;
    }
  } catch (eAll) {}
  communityState.shareInviteBusy[key] = false;
  if (found) {
    st.affUrl = found;
    if (typeof saveStations === 'function') saveStations();
    communityState.shareInvite[key] = found;
    communityState.shareInviteNote[key] = '已自动获取邀请链接，可按需修改';
    if (!silent) tipMsg('已自动获取邀请链接');
  } else {
    communityState.shareInviteNote[key] = '该站未返回邀请链接，可手动粘贴';
    if (!silent) tipMsg('该站未开启邀请或暂不支持自动获取，请手动填写');
  }
  communitySyncInviteRowDom(key);
  return found;
}
function communityToggleShare(el) {
  /* 原地展开/收起，不整页重渲染：重渲染会让列表跳动闪烁（真机实证） */
  var key = el.getAttribute('data-key');
  if (communityCandidateShareStatus(key)) {
    el.checked = false;
    delete communityState.shareSel[key];
    tipMsg('该站点已在分享列表，无需重复投稿');
    return;
  }
  communityState.shareSel[key] = el.checked;
  var fields = document.querySelector('[data-fields="' + key + '"]');
  if (fields) fields.classList.toggle('open', el.checked);
  var n = Object.keys(communityState.shareSel).filter(function (k) { return communityState.shareSel[k]; }).length;
  var btn = document.querySelector('.cm-share-submit');
  if (btn && !communityState.submittingShare) {
    btn.disabled = !n;
    btn.textContent = '一键投稿分享（' + n + ' 个）';
  }
  if (el.checked && !(communityState.shareInvite[key] || '').trim()) {
    communityAutoFetchInvite(key, true);
  }
}
/* 串行投稿：逐个发、逐个记结果。并行投稿会撞限频且部分失败被报成
   全部完成；这里成功/失败/演示分别计数如实汇报，失败的保留勾选可重试。 */
function communitySubmitShare() {
  if (communityState.submittingShare) return Promise.resolve(); // 防连点：投稿中重复点击直接忽略
  var cands = communityShareCandidates().filter(function (c) { return communityState.shareSel[c.key] && !communityCandidateShareStatus(c.key); });
  if (!cands.length) return Promise.resolve();
  var badShare = null;
  cands.forEach(function (c) {
    if (badShare) return;
    var f = communityProfanityField([['站名', c.name], ['备注', communityState.shareRemark[c.key] || '']]);
    if (f) badShare = { name: c.name, field: f };
  });
  if (badShare) {
    tipMsg('「' + badShare.name + '」的' + badShare.field + '含违禁词（骂人及谐音变体），请修改后再投稿');
    return Promise.resolve();
  }
  var unmarked = cands.filter(function (c) {
    return (communityState.shareKind[c.key] || c.stationKind) === 'unknown';
  });
  if (unmarked.length) {
    tipMsg('请先给「' + unmarked[0].name + '」选付费站还是公益站，不能默认标公益');
    return Promise.resolve();
  }
  var mine = communityMine();
  var okN = 0, failN = 0, demoN = 0, dupN = 0, listedN = 0, humanN = 0, pendingN = 0, failNames = [], doneN = 0, _shareRateStopped = false, rateLeftN = 0;
  communityState.submittingShare = true;
  communityState.submitProgress = '0/' + cands.length;
  renderCommunity(); // 立即 loading 禁用，慢请求也有反馈
  var chain = Promise.resolve();
  cands.forEach(function (c) {
    chain = chain.then(function () {
      /* 批二·限频停批：撞 rate_limited 后剩余逐个发只会逐个落盘
         被拒。停发剩余, 保留勾选, 如实报未发送数。 */
      if (_shareRateStopped) { rateLeftN++; doneN++; return; }
      var clientId = communityReusableClientId('station', c.url, c.name) || communityNewClientSubmissionId();
      var shareName = (c.name && String(c.name).trim().length >= 2) ? c.name : (c.host || c.name);
      var payload = { name: shareName, url: c.url, type: c.type, stationKind: communityState.shareKind[c.key] || c.stationKind, note: '签到方式：' + c.checkin, deviceId: communityDeviceId(), clientSubmissionId: clientId };
      communityUpsertMine({ name: c.name, url: c.url, payload: payload, clientSubmissionId: clientId, status: 'sending', message: '投稿发送中，结果未确认', at: Date.now() });
      var inv = (communityState.shareInvite[c.key] || '').trim();
      if (inv) payload.inviteUrl = inv;
      var rmk = (communityState.shareRemark[c.key] || '').trim();
      if (rmk) payload.remark = rmk;
      return communityFetch('/submitStation', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      }).then(function (d) {
        okN++;
        if (communityMineNormStatus(d.status) === 'listed') listedN++;
        else if (d.status === 'needs_human') humanN++;
        else pendingN++;
        delete communityState.shareSel[c.key];
        communityUpsertMine({ name: c.name, url: c.url, clientSubmissionId: clientId, submissionId: d.submissionId || '', status: d.status || 'pending', message: communityMineStatusMessage(d.status || 'pending', 'station', d.message), at: Date.now() });
      }).catch(function (e) {
        var demo = !communityApiBase();
        if (!demo && e && (e.code === 'rate_limited' || e.code === 'rate_limited_global' || e.status === 429)) _shareRateStopped = true;
        var dup = !demo && communityIsDuplicateErr(e);
        if (demo) { demoN++; delete communityState.shareSel[c.key]; }
        else if (dup) { dupN++; delete communityState.shareSel[c.key]; }
        else { failN++; failNames.push(c.name); }
        var unknown = !demo && !dup && e && (e.code === 'timeout' || e.code === 'network');
        communityUpsertMine({ name: c.name, url: c.url, clientSubmissionId: clientId, status: demo ? 'demo_pending' : (dup ? 'duplicate' : (unknown ? 'unknown' : 'failed')), message: demo ? '演示：未真正投稿' : (dup ? '这个站点已收录或已在审核队列中，分享已生效，不用重复投稿' : communitySubmitErrText(e)), at: Date.now() });
      }).then(function () {
        doneN++;
        communityState.submitProgress = doneN + '/' + cands.length;
        if (communityState.submittingShare) renderCommunity();
      });
    });
  });
  return chain.then(function () {
    communityState.submittingShare = false;
    communityState.submitProgress = '';
    communityState.tab = 'mine';
    renderCommunity();
    if (demoN && !okN && !failN && !dupN) tipMsg('演示投稿已记录（未真正投稿）');
    else if (_shareRateStopped) tipMsg('投稿太频繁已暂停：完成 ' + (okN + dupN) + ' 个，失败 ' + failN + ' 个' + (rateLeftN ? ('，剩余 ' + rateLeftN + ' 个未发送') : '') + '，已保留勾选稍后再试');
    else if (failN && (okN || dupN)) tipMsg('投稿完成 ' + (okN + dupN) + ' 个，失败 ' + failN + ' 个（' + failNames.join('、') + '），失败的已保留勾选可重试');
    else if (failN) tipMsg('投稿失败 ' + failN + ' 个（' + failNames.join('、') + '），已保留勾选可重试');
    else if (dupN && !okN) tipMsg('已收录或已在审核中，分享已生效，不用重复投稿');
    else if (dupN) tipMsg('投稿完成，其中 ' + dupN + ' 个已收录或已在审核中');
    else if (listedN && listedN === okN) { communityLoad(); tipMsg(listedN > 1 ? ('已自动通过并上架 ' + listedN + ' 个，可在「新站分享」查看') : '已自动通过并上架，可在「新站分享」查看'); }
    else if (listedN || humanN) { if (listedN) communityLoad(); tipMsg('投稿完成：已上架 ' + listedN + ' 个' + (humanN ? '，待人工审核 ' + humanN + ' 个' : '') + (pendingN ? '，审核中 ' + pendingN + ' 个' : '')); }
    else tipMsg('投稿完成，审核状态在「我的投稿」');
  });
}
/* ===== 我的投稿流畅化（真机反馈：删除/自动刷新不要整页闪烁刷新） =====
   删除：确认后立刻原地折叠移除卡片（云端删除后台跑），不 renderCommunity。
   自动刷新：状态回查后只 patch 变化的卡片字段/增删卡片，DOM 节点不换、
   滚动位置不动、入场动画不重播。卡片以 submissionId/clientSubmissionId/
   字段元组为稳定 key 匹配，删除后剩余卡片索引原地重绑（防删错下一条）。 */
function communityMineDisplay(m) {
  var label = { sending: '发送中', unknown: '结果未确认', pending: '审核中', needs_human: '待人工审核', listed: '已通过', approved: '已通过', rejected: '审核未通过', delisted: '已下架', expired: '已过期', auto_rejected: '未通过自动检查', demo_pending: '演示待审', failed: '投稿失败', duplicate: '已收录/审核中' };
  var pill = { listed: 'ok', approved: 'ok', auto_rejected: 'err', rejected: 'err', failed: 'err', needs_human: 'warn', delisted: 'warn', expired: 'warn', unknown: 'warn', sending: 'warn' };
  /* 旧版连点留下的「投稿失败：已收录…」记录按已生效展示，不再标红吓用户 */
  var st = (m.status === 'failed' && /已收录或已在审核|已在审核队列/.test(String(m.message || ''))) ? 'duplicate' : m.status;
  var msg = st === 'duplicate' && m.status === 'failed'
    ? '这个站点已收录或已在审核队列中，分享已生效，不用重复投稿'
    : communityMineStatusMessage(st, m.kind || 'station',
        /已进入审核队列|已转人工审核队列/.test(String(m.message || '')) && (st === 'listed' || st === 'approved')
          ? '' : communityZhErrText(m.message || ''), m.reviewReason || '');
  return { st: st, label: label[st] || st, pillCls: pill[st] || 'info', msg: msg };
}
function communityMineBaseKey(m) {
  if (m.submissionId) return 's:' + m.submissionId;
  if (m.clientSubmissionId) return 'c:' + m.clientSubmissionId;
  return 't:' + [m.kind || 'station', m.name || '', m.url || '', m.at || ''].join('\u0001');
}
function communityMineEntries(mine) {
  var seen = {};
  return mine.map(function (m) {
    var base = communityMineBaseKey(m);
    var occ = seen[base] || 0;
    seen[base] = occ + 1;
    return { m: m, key: base + '#' + occ };
  });
}
function communityMineCardHtml(m, mi, key) {
  var d = communityMineDisplay(m);
  var showActions = d.st === 'failed' || d.st === 'unknown';
  return '<article class="mini cm-row cm-mine-row" data-cm-mine-key="' + esc(key) + '"' +
    ' data-cm-submission="' + esc(m.submissionId || '') + '" data-cm-client="' + esc(m.clientSubmissionId || '') + '"' +
    ' onpointerdown="communityMinePressStart(event,' + mi + ')" onpointermove="communityMinePressMove(event)" onpointerup="communityMinePressCancel()" onpointerleave="communityMinePressCancel()" onpointercancel="communityMinePressCancel()" oncontextmenu="return false"><div class="m-main">' +
    '<div class="m-name-line"><span class="m-name" data-cm-field="name">' + esc(m.name) + '</span>' +
    '<span class="mini-pill" data-cm-field="kind">' + (m.kind === 'activity' ? '活动' : '站点') + '</span>' +
    '<span class="mini-pill ' + d.pillCls + '" data-cm-field="status">' + esc(d.label) + '</span></div>' +
    '<div class="cm-url" data-cm-field="url">' + esc(m.url || '') + '</div><p class="cm-text" data-cm-field="msg">' + esc(d.msg) + '</p>' +
    '<div class="m-status" data-cm-field="register"' + (typeof m.registerCount === 'number' ? '' : ' style="display:none"') + '>' +
    (typeof m.registerCount === 'number' ? '你的链接已被注册 ' + m.registerCount + ' 次' : '') + '</div>' +
    '<div class="cm-actions" data-cm-field="actions"' + (showActions ? '' : ' style="display:none"') + '>' +
    '<button type="button" class="btn btn-primary" data-cm-act="retry" onclick="event.stopPropagation();communityRetryMine(' + mi + ')">重试投稿</button>' +
    '<button type="button" class="btn btn-ghost" data-cm-act="delete" onclick="event.stopPropagation();communityMineDelete(' + mi + ')">删除</button></div>' +
    '</div></article>';
}
function communityMineDomCards() {
  var host = document.getElementById('communityHost');
  if (!host) return [];
  return Array.prototype.slice.call(host.querySelectorAll('.cm-mine-list .cm-mine-row:not(.cm-mine-leaving)'));
}
/* 删除/合并后剩余卡片与存储顺序对齐：原地重绑长按与按钮索引，
   否则下一条删除会按旧索引删错卡。 */
function communityMineReindexDom() {
  communityMineDomCards().forEach(function (card, i) {
    card.setAttribute('onpointerdown', 'communityMinePressStart(event,' + i + ')');
    var retry = card.querySelector('[data-cm-act="retry"]');
    var del = card.querySelector('[data-cm-act="delete"]');
    if (retry) retry.setAttribute('onclick', 'event.stopPropagation();communityRetryMine(' + i + ')');
    if (del) del.setAttribute('onclick', 'event.stopPropagation();communityMineDelete(' + i + ')');
  });
}
function communityMineSyncEmptyDom() {
  var host = document.getElementById('communityHost');
  if (!host || communityState.tab !== 'mine') return;
  var body = host.querySelector('.cm-body');
  if (!body || communityMineDomCards().length) return;
  if (host.querySelector('.cm-mine-list .cm-mine-leaving')) return;
  ['.cm-mine-refresh', '.cm-mine-hint', '.cm-mine-group'].forEach(function (sel) {
    var el = body.querySelector(sel);
    if (el) el.remove();
  });
  if (!body.querySelector('.cm-mine-empty')) {
    body.insertAdjacentHTML('beforeend', '<div class="cm-empty cm-mine-empty cm-mine-enter">还没有投稿，去「新站分享」或「活动分享」投稿吧</div>');
  }
}
function communityMineEnsureListDom(body) {
  var listEl = body.querySelector('.cm-mine-list');
  if (listEl) return listEl;
  var empty = body.querySelector('.cm-mine-empty');
  if (empty) empty.remove();
  var h = '<p class="cm-hint cm-mine-hint">长按卡片可删除投稿</p>' +
    '<div class="doc-list-group cm-group cm-mine-group"><div class="mini-list cm-mine-list"></div></div>';
  body.insertAdjacentHTML('beforeend', h);
  communitySyncMineRefreshBtn();
  return body.querySelector('.cm-mine-list');
}
/* 原地折叠移除：高度+淡出+右滑，兄弟卡片随布局平滑上移；
   减少动态/fx-simple 时即时移除。动画中不挡下一条删除。 */
function communityMineAnimateRemove(card) {
  return new Promise(function (resolve) {
    if (!card || !card.isConnected) { resolve(); return; }
    var finished = false;
    var finish = function () {
      if (finished) return;
      finished = true;
      if (card.isConnected) card.remove();
      communityMineReindexDom();
      communityMineSyncEmptyDom();
      resolve();
    };
    if (!communityCanMotion()) { finish(); return; }
    card.classList.add('cm-mine-leaving');
    card.setAttribute('aria-hidden', 'true');
    card.style.height = card.offsetHeight + 'px';
    card.style.minHeight = '0px';
    card.style.overflow = 'hidden';
    communityMineReindexDom();
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (!card.isConnected) return;
        card.classList.add('cm-mine-leave-to');
        card.style.height = '0px';
      });
    });
    card.addEventListener('transitionend', function (e) {
      if (e.propertyName === 'height') finish();
    });
    setTimeout(finish, 480);
  });
}
function communityMineUpdateCard(card, m, key) {
  var d = communityMineDisplay(m);
  card.setAttribute('data-cm-mine-key', key);
  card.setAttribute('data-cm-submission', m.submissionId || '');
  card.setAttribute('data-cm-client', m.clientSubmissionId || '');
  var setText = function (field, text) {
    var el = card.querySelector('[data-cm-field="' + field + '"]');
    if (el && el.textContent !== text) el.textContent = text;
    return el;
  };
  setText('name', m.name || '');
  setText('kind', m.kind === 'activity' ? '活动' : '站点');
  setText('url', m.url || '');
  setText('msg', d.msg);
  var pillEl = setText('status', d.label);
  if (pillEl) {
    var cls = 'mini-pill ' + d.pillCls;
    if (pillEl.className !== cls) pillEl.className = cls;
  }
  var reg = card.querySelector('[data-cm-field="register"]');
  if (reg) {
    if (typeof m.registerCount === 'number') {
      var regText = '你的链接已被注册 ' + m.registerCount + ' 次';
      if (reg.textContent !== regText) reg.textContent = regText;
      if (reg.style.display === 'none') reg.style.display = '';
    } else if (reg.style.display !== 'none') reg.style.display = 'none';
  }
  var actions = card.querySelector('[data-cm-field="actions"]');
  if (actions) {
    var show = d.st === 'failed' || d.st === 'unknown';
    var want = show ? '' : 'none';
    if (actions.style.display !== want) actions.style.display = want;
  }
}
/* 静默 patch：只增删/更新变化的卡片，整页 DOM、滚动、入场动画都不动。
   不在我的投稿页时返回 false（调用方无需兜底渲染，切页时自然渲染）。 */
function communityPatchMineDom(mine) {
  var host = document.getElementById('communityHost');
  if (!host || !host.classList.contains('open') || communityState.tab !== 'mine') return false;
  var body = host.querySelector('.cm-body');
  if (!body) return false;
  if (!mine.length) {
    var cards = communityMineDomCards();
    if (!cards.length) communityMineSyncEmptyDom();
    else cards.forEach(function (c) { communityMineAnimateRemove(c); });
    return true;
  }
  var listEl = communityMineEnsureListDom(body);
  if (!listEl) return false;
  var entries = communityMineEntries(mine);
  var domCards = communityMineDomCards();
  var used = [];
  var matched = entries.map(function (entry) {
    var m = entry.m;
    var card = null;
    for (var i = 0; i < domCards.length; i++) {
      var c = domCards[i];
      if (used.indexOf(c) >= 0) continue;
      if (c.getAttribute('data-cm-mine-key') === entry.key ||
          (m.submissionId && c.getAttribute('data-cm-submission') === m.submissionId) ||
          (m.clientSubmissionId && c.getAttribute('data-cm-client') === m.clientSubmissionId)) {
        card = c;
        break;
      }
    }
    if (card) {
      used.push(card);
      communityMineUpdateCard(card, m, entry.key);
    } else {
      var tpl = document.createElement('div');
      tpl.innerHTML = communityMineCardHtml(m, 0, entry.key);
      card = tpl.firstElementChild;
      card.classList.add('cm-mine-enter');
    }
    return card;
  });
  /* 按存储顺序原地排位（跳过正在离场的卡，不打断其动画） */
  var ref = listEl.firstElementChild;
  var nextRef = function (el) {
    var n = el ? el.nextElementSibling : null;
    while (n && n.classList.contains('cm-mine-leaving')) n = n.nextElementSibling;
    return n;
  };
  while (ref && ref.classList.contains('cm-mine-leaving')) ref = ref.nextElementSibling;
  matched.forEach(function (card) {
    if (card === ref) ref = nextRef(ref);
    else listEl.insertBefore(card, ref);
  });
  domCards.forEach(function (c) {
    if (used.indexOf(c) < 0) communityMineAnimateRemove(c);
  });
  communityMineReindexDom();
  communitySyncMineRefreshBtn();
  return true;
}
function communitySyncMineRefreshBtn() {
  var host = document.getElementById('communityHost');
  var btn = host ? host.querySelector('.cm-mine-refresh') : null;
  if (!btn) return;
  var busy = !!communityMineRefreshing;
  if (btn.disabled !== busy) btn.disabled = busy;
  btn.setAttribute('aria-busy', busy ? 'true' : 'false');
  var text = busy ? '刷新中…' : (communityMineHasReviewing() ? '刷新审核状态' : '刷新投稿状态');
  if (btn.textContent !== text) btn.textContent = text;
}
function communityMineManualRefresh() {
  if (communityMineRefreshing) return;
  communityRefreshMineStatus().then(function (r) {
    communitySyncMineRefreshBtn();
    tipMsg(r === 'ok' ? (communityMineHasReviewing() ? '审核状态已刷新' : '投稿状态已刷新') : (r === 'busy' ? '正在刷新中…' : '刷新失败，显示的是上次状态'));
  });
}

/* 我的投稿状态回查：带 submissionId+deviceId 问云端，只更新自己的记录；
   失败静默保留本地状态（不把审核中改成别的假状态）。 */
var communityMineRefreshing = false;
var _cmMineRefreshPromise = null;
function communityRefreshMineStatus() {
  /* 先本地合并：旧失败卡与审核中卡同投稿时立刻原地折叠消失，不等网络、
     不整页重渲染。 */
  var reconciledLocal = communityReconcileMine();
  if (reconciledLocal.removed) communityPatchMineDom(reconciledLocal.mine);
  if (_cmMineRefreshPromise) return _cmMineRefreshPromise;
  if (!communityApiBase()) return Promise.resolve('noapi');
  var mine = communityMine();
  var ids = mine.map(function (m) { return m.submissionId; }).filter(Boolean);
  var clientIds = mine.filter(function (m) { return !m.submissionId && m.clientSubmissionId; })
    .map(function (m) { return m.clientSubmissionId; });
  /* 无 clientId 的旧失败/未确认卡按 kind+URL+标题向云端对账：
     当时其实已送达的，云端会回审核中记录，前端转真状态不重发。 */
  var lookups = mine.filter(function (m) {
    return (m.status === 'failed' || m.status === 'unknown') && m.url;
  }).slice(0, 20).map(function (m) {
    return { kind: m.kind || 'station', url: m.url, title: m.name || '' };
  });
  /* 本地一张卡都没有也要查：卡丢光时正是靠 mode:'mine' 从云端找回。
     旧云端不认 mode 时只按 ids 回，行为与以前一致、不会假找回。 */
  communityMineRefreshing = true;
  communitySyncMineRefreshBtn();
  _cmMineRefreshPromise = communityFetch('/submissionStatus', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: communityDeviceId(), mode: 'mine', ids: ids, clientIds: clientIds, lookups: lookups })
  }).then(function (d) {
    var items = d.items || [];
    var byId = {}, byClientId = {};
    items.forEach(function (it) {
      byId[it.submissionId] = it;
      if (it.clientSubmissionId) byClientId[it.clientSubmissionId] = it;
    });
    var changed = false;
    var next = communityMine().map(function (m) {
      var it = (m.submissionId && byId[m.submissionId]) ||
        (m.clientSubmissionId && byClientId[m.clientSubmissionId]);
      if (!it) return m;
      if (m.status !== it.status || m.message !== it.message || (m.reviewReason || '') !== (it.reviewReason || '') || m.registerCount !== it.registerCount || !m.submissionId) changed = true;
      return Object.assign({}, m, { submissionId: it.submissionId || m.submissionId, status: communityMineNormStatus(it.status), message: communityMineStatusMessage(it.status, m.kind || it.kind || 'station', it.message || m.message, it.reviewReason || ''), reviewReason: it.reviewReason || '', registerCount: it.registerCount });
    });
    /* URL 对账命中：云端已有同投稿且在审核/已上架。本地已有该
       submissionId 的卡则删旧失败卡；没有则把旧卡转成真状态。 */
    var represented = {};
    next.forEach(function (m) {
      if (m.submissionId && m.status !== 'failed' && m.status !== 'unknown') represented[m.submissionId] = true;
    });
    next = next.filter(function (m) {
      if (m.status !== 'failed' && m.status !== 'unknown') return true;
      var hit = null;
      for (var i = 0; i < items.length; i++) {
        if (communityMineIsLive(items[i].status) && communityMineSameSubmission(m, items[i])) { hit = items[i]; break; }
      }
      if (!hit) return true;
      changed = true;
      if (represented[hit.submissionId]) return false;
      represented[hit.submissionId] = true;
      m.submissionId = hit.submissionId;
      if (hit.clientSubmissionId && !m.clientSubmissionId) m.clientSubmissionId = hit.clientSubmissionId;
      m.status = communityMineNormStatus(hit.status);
      m.message = communityMineStatusMessage(hit.status, m.kind || hit.kind || 'station', hit.message || m.message, hit.reviewReason || '');
      m.reviewReason = hit.reviewReason || '';
      m.registerCount = hit.registerCount;
      return true;
    });
    /* 找回回填：云端有、本地没有的本人投稿重建本地卡。去重按
       submissionId/clientSubmissionId；无 id 的旧卡按同投稿判定合并
       进旧卡不新增（发送中的卡不合并，那是另一条在途投稿）。
       本人已删除的云端不回（mode:'mine' 已排除），这里再挡一层
       deleted，绝不复活。按投稿时间插入，不打乱已有卡顺序。 */
    var haveSub = {}, haveClient = {};
    next.forEach(function (m) {
      if (m.submissionId) haveSub[m.submissionId] = true;
      if (m.clientSubmissionId) haveClient[m.clientSubmissionId] = true;
    });
    items.forEach(function (it) {
      if (!it.submissionId || it.status === 'deleted') return;
      if (haveSub[it.submissionId]) return;
      if (it.clientSubmissionId && haveClient[it.clientSubmissionId]) return;
      var twin = null;
      for (var i = 0; i < next.length; i++) {
        if (next[i].status !== 'sending' && communityMineSameSubmission(next[i], it)) { twin = next[i]; break; }
      }
      if (twin) {
        twin.submissionId = it.submissionId;
        if (it.clientSubmissionId && !twin.clientSubmissionId) twin.clientSubmissionId = it.clientSubmissionId;
        twin.status = communityMineNormStatus(it.status);
        twin.message = communityMineStatusMessage(it.status, twin.kind || it.kind || 'station', it.message || twin.message, it.reviewReason || '');
        twin.reviewReason = it.reviewReason || '';
        twin.registerCount = it.registerCount;
        haveSub[it.submissionId] = true;
        if (twin.clientSubmissionId) haveClient[twin.clientSubmissionId] = true;
        changed = true;
        return;
      }
      var at = Date.parse(it.createdAt || it.updatedAt || '') || Date.now();
      var card = {
        kind: it.kind || 'station', name: it.name || '', url: it.url || '',
        type: it.type || 'unknown', stationKind: it.stationKind || 'unknown',
        inviteUrl: it.inviteUrl || '', inviteCode: it.inviteCode || '', remark: it.remark || '',
        description: it.description || '', expiresAt: it.expiresAt || null,
        clientSubmissionId: it.clientSubmissionId || '', submissionId: it.submissionId,
        status: communityMineNormStatus(it.status),
        message: communityMineStatusMessage(it.status, it.kind || 'station', it.message || '', it.reviewReason || ''),
        reviewReason: it.reviewReason || '', registerCount: it.registerCount, at: at
      };
      var pos = next.length;
      for (var j = 0; j < next.length; j++) {
        if ((next[j].at || 0) < at) { pos = j; break; }
      }
      next.splice(pos, 0, card);
      haveSub[it.submissionId] = true;
      if (card.clientSubmissionId) haveClient[card.clientSubmissionId] = true;
      changed = true;
    });
    var reconciled = communityReconcileMineList(next);
    if (reconciled.length !== next.length) changed = true;
    if (changed) {
      communitySaveMine(reconciled);
      /* 后台静默刷新：只 patch 变化卡片，不整页重渲染闪烁 */
      communityPatchMineDom(reconciled);
    }
    return 'ok';
  }).catch(function () { return 'fail'; }).then(function (r) {
    communityMineRefreshing = false; _cmMineRefreshPromise = null;
    communitySyncMineRefreshBtn();
    return r;
  });
  return _cmMineRefreshPromise;
}
function communityMineHtml() {
  var mine = communityReconcileMine().mine;
  if (!mine.length) return '<div class="cm-empty cm-mine-empty">还没有投稿，去「新站分享」或「活动分享」投稿吧</div>';
  return '<p class="cm-hint cm-mine-hint">长按卡片可删除投稿</p><div class="doc-list-group cm-group cm-mine-group"><div class="mini-list cm-mine-list">' +
    communityMineEntries(mine).map(function (entry, mi) {
      return communityMineCardHtml(entry.m, mi, entry.key);
    }).join('') + '</div></div>';
}

var _cmRetryBusy = {};
function communityRetryMine(idx) {
  var m0 = communityMine()[idx]; if (!m0) return;
  var key = m0.clientSubmissionId || ('idx' + idx + ':' + (m0.url || ''));
  if (_cmRetryBusy[key]) return; _cmRetryBusy[key] = true;
  function done() { delete _cmRetryBusy[key]; }
  function liveMatch() {
    return communityMine().some(function (m) {
      return communityMineIsLive(m.status) && communityMineSameSubmission(m0, m);
    });
  }
  /* 重试前先对账（本地）：已有同投稿审核中卡，旧失败卡合并删除，
     绝不重发。 */
  var _rec = communityReconcileMine();
  if (_rec.removed) communityPatchMineDom(_rec.mine);
  if (m0.status !== 'failed' && m0.status !== 'unknown') {
    communityPatchMineDom(communityMine()); tipMsg('这条已在审核中或已上架，不用重复投稿'); done(); return;
  }
  if (liveMatch()) {
    communityPatchMineDom(communityMine()); tipMsg('这条已在审核中，旧失败记录已合并，不用重复投稿'); done(); return;
  }
  function proceed() {
    /* 对账后重新定位目标卡（索引可能已漂移），无 clientId 的旧卡
       先把新 id 写回本卡再 upsert，避免多出一张发送中卡。 */
    var mine = communityMine();
    var m = null;
    for (var i = 0; i < mine.length; i++) {
      if (m0.clientSubmissionId && mine[i].clientSubmissionId === m0.clientSubmissionId) { m = mine[i]; break; }
    }
    if (!m) {
      for (var j = 0; j < mine.length; j++) {
        if ((mine[j].status === 'failed' || mine[j].status === 'unknown') &&
            communityMineSameSubmission(m0, mine[j])) { m = mine[j]; break; }
      }
    }
    if (!m) { communityPatchMineDom(communityMine()); tipMsg('这条已对账完成，不用重复投稿'); done(); return; }
    if (!m.clientSubmissionId) {
      m.clientSubmissionId = communityNewClientSubmissionId();
      communitySaveMine(mine);
    }
    var payload = Object.assign({}, m.payload || (m.kind === 'activity'
      ? { kind: 'activity', title: m.name, description: m.description || m.name, url: m.url, remark: m.remark || '', expiresAt: m.expiresAt || null }
      : { name: m.name, url: m.url, type: m.type || 'newapi', stationKind: m.stationKind || 'unknown', note: m.note || '' }));
    /* 旧卡存的旧 payload 形状可能与现行云端校验不一致（活动没带 kind、
       标题装在 name 里），重试前按 kind 归一化，绝不原样重发让云端
       把活动当站点报 invalid_name 站名至少 2 字符。 */
    if (m.kind === 'activity') {
      payload.kind = 'activity';
      if (!payload.title) payload.title = payload.name || m.name || '';
      if (!payload.description) payload.description = m.description || payload.title;
      if (!payload.url) payload.url = m.url || '';
      delete payload.name;
    } else {
      if (!payload.name) payload.name = payload.title || m.name || '';
      if (!payload.url) payload.url = m.url || '';
      delete payload.kind; delete payload.title; delete payload.description;
    }
    payload.deviceId = communityDeviceId();
    payload.clientSubmissionId = m.clientSubmissionId;
    var cid = m.clientSubmissionId;
    communityPatchMineDom(communityUpsertMine({ clientSubmissionId: cid, payload: payload, status: 'sending', message: '投稿发送中，结果未确认', at: Date.now() }));
    communityFetch('/submitStation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function (d) {
        communityUpsertMine({ clientSubmissionId: cid, submissionId: d.submissionId || '', status: d.status || 'pending', message: communityMineStatusMessage(d.status || 'pending', m.kind || 'station', d.message), at: Date.now() });
        communityPatchMineDom(communityMine());
        if (communityMineNormStatus(d.status) === 'listed') { communityLoad(); tipMsg('已自动通过并上架'); }
        else if (d.status === 'needs_human') tipMsg('已转人工审核，状态在「我的投稿」');
        else tipMsg('投稿已送达，审核状态在「我的投稿」');
      }).catch(function (e) {
        var unknown = e && (e.code === 'timeout' || e.code === 'network');
        communityUpsertMine({ clientSubmissionId: cid, status: unknown ? 'unknown' : 'failed', message: communitySubmitErrText(e), at: Date.now() });
        communityPatchMineDom(communityMine()); tipMsg(unknown ? '投稿结果未确认，可刷新对账' : '投稿失败，可重试');
      }).then(done);
  }
  if (!communityApiBase()) { proceed(); return; }
  /* 再向云端对账（submissionStatus，含无 clientId 按 URL 查）：
     云端已有就转真状态不重发；对账本身失败也不盲目重发。 */
  tipMsg('正在对账确认云端状态…');
  communityRefreshMineStatus().then(function (r) {
    if (r === 'fail') {
      communityPatchMineDom(communityMine()); tipMsg('对账失败，未重新投稿，请检查网络后重试'); done(); return;
    }
    if (liveMatch()) {
      communityPatchMineDom(communityMine()); tipMsg('云端已有这条投稿，已对账为最新状态，不用重复投稿'); done(); return;
    }
    proceed();
  });
}

var _cmMinePressTimer = null, _cmMinePressXY = null;
function communityMinePressStart(ev, idx) {
  /* 按钮上的按下不启动卡片长按，防点删除/重试同时触发长按删除 */
  if (ev && ev.target && ev.target.closest && ev.target.closest('button,a,input,textarea,select,label')) return;
  communityMinePressCancel();
  _cmMinePressXY = ev ? [ev.clientX, ev.clientY] : null;
  _cmMinePressTimer = setTimeout(function () { _cmLongPressAt = Date.now(); communityMineDelete(idx); }, 520);
}
function communityMinePressMove(ev) {
  if (!_cmMinePressTimer || !_cmMinePressXY || !ev) return;
  if (Math.abs(ev.clientX - _cmMinePressXY[0]) > 8 || Math.abs(ev.clientY - _cmMinePressXY[1]) > 8) communityMinePressCancel();
}
function communityMinePressCancel() { if (_cmMinePressTimer) { clearTimeout(_cmMinePressTimer); _cmMinePressTimer = null; } }
async function communityMineDelete(idx) {
  var mine = communityMine(); var m = mine[idx]; if (!m) return;
  var card0 = communityMineDomCards()[idx] || null;
  if (card0 && card0.getAttribute('data-cm-deleting')) return;
  if (card0) card0.setAttribute('data-cm-deleting', '1');
  var listed = m.status === 'listed' || m.status === 'approved';
  var reviewing = m.status === 'pending' || m.status === 'needs_human';
  /* 文案按实际行为分档如实写：有 submissionId 且连着接口时一律调云端
     deleteSubmission（已上架同步下架、审核中撤回审核、其余删云端记录）；
     无 submissionId 或未连接口时只删本地，云端不受影响。 */
  var hasCloud = !!(m.submissionId && communityApiBase());
  var delText = !hasCloud
    ? (m.submissionId ? '仅删本地记录（当前未连接分享接口，云端记录不受影响）。' : '仅删本地记录（没有云端投稿记录）。')
    : listed ? '已上架的会同步请求云端下架，并删除本地记录。'
    : reviewing ? '投稿还在审核中，删除会撤回审核，并删除本地记录。'
    : '云端记录将一并删除，本地记录也会删除。';
  if (!(await appConfirm(delText, { title: '删除投稿「' + (m.name || '') + '」？', okText: '删除', danger: true }))) {
    if (card0) card0.removeAttribute('data-cm-deleting');
    return;
  }
  /* 确认后立刻原地移除：本地先删、卡片折叠动画、剩余卡片索引重绑，
     云端删除后台跑，不等网络、不整页刷新闪烁。连删下一条不受动画影响。 */
  var list = communityMine(), removed = false;
  var next = list.filter(function (x) {
    if (removed) return true;
    var hit = m.submissionId ? x.submissionId === m.submissionId
      : m.clientSubmissionId ? x.clientSubmissionId === m.clientSubmissionId
      : (x.kind === m.kind && x.name === m.name && x.url === m.url &&
         x.status === m.status && x.at === m.at && x.message === m.message);
    if (hit) { removed = true; return false; }
    return true;
  });
  /* 兜底：字段被对账改过对不上时，按原索引删（须同名同链接防删错） */
  if (!removed && idx >= 0 && idx < next.length &&
      next[idx].name === m.name && next[idx].url === m.url) next.splice(idx, 1);
  communitySaveMine(next);
  var card = null;
  var cards = communityMineDomCards();
  for (var i = 0; i < cards.length; i++) {
    if ((m.submissionId && cards[i].getAttribute('data-cm-submission') === m.submissionId) ||
        (m.clientSubmissionId && cards[i].getAttribute('data-cm-client') === m.clientSubmissionId)) {
      card = cards[i];
      break;
    }
  }
  if (!card && card0 && card0.isConnected) card = card0;
  if (card) communityMineAnimateRemove(card);
  else communityPatchMineDom(next);
  if (hasCloud) {
    tipMsg('已删除，云端同步中…');
    communityFetch('/deleteSubmission', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deviceId: communityDeviceId(), id: m.submissionId }) })
      .then(function (d) { tipMsg(d && d.delisted ? '已删除并下架' : (reviewing ? '已撤回审核并删除' : '已删除投稿')); })
      .catch(function () { tipMsg('本地已删除，云端删除未确认'); });
  } else tipMsg('已删除投稿');
}

/* ===== 分享 × 助手联动（不带任何账号密钥） ===== */
function communityEnsureLoaded() {
  if (communityState.stations && !communityState.loading) return Promise.resolve();
  return communityLoad();
}
/* 助手工具 community_query 的执行端：查公告/新站/活动，返回可引用数据 */
function communityQueryForAssistant(args) {
  args = args || {};
  var kind = args.kind || 'all';
  var q = String(args.query || '').trim().toLowerCase();
  var limit = Math.max(1, Math.min(20, args.limit || 10));
  return communityEnsureLoaded().then(function () {
    var now = Date.now();
    function match(o) {
      if (!q) return true;
      return JSON.stringify(o).toLowerCase().indexOf(q) >= 0;
    }
    var actDemo = !!communityState.actDemo;
    var anyDemo = !!communityState.demo || ((kind === 'all' || kind === 'activities') && actDemo);
    var out = { ok: true, demo: anyDemo, actDemo: actDemo, note: communityState.demo ? '分享页以下为演示数据，回答时须明说' : (actDemo && (kind === 'all' || kind === 'activities') ? '站点/公告为实时数据，活动为演示数据，回答活动时须明说' : '分享页实时数据'), openCommunityHint: '用户可在底部导航「分享」查看详情；需要时提示用户点底部分享入口' };
    if (kind === 'all' || kind === 'announcements') {
      out.announcements = (communityState.anns || []).filter(match).slice(0, limit).map(function (a) {
        return { station: a.stationName, title: a.title, content: a.content, publishedAt: a.publishedAt || a.fetchedAt };
      });
    }
    if (kind === 'all' || kind === 'stations') {
      out.stations = (communityState.stations || []).filter(match).slice(0, limit).map(function (s) {
        return { name: s.name, url: s.url, type: communityTypeLabel(s.type), stationKind: communityKindLabel(communityKindOf(s)), modelCount: s.modelCount, hasInvite: !!s.inviteUrl, inviteUrl: s.inviteUrl || '', remark: s.remark || '', registerCount: s.registerCount || 0, demo: communityIsDemoItem(s) };
      });
    }
    if (kind === 'all' || kind === 'activities') {
      out.activities = (communityState.activities || []).filter(function (a) {
        return (!a.expiresAt || new Date(a.expiresAt).getTime() > now) && match(a);
      }).slice(0, limit).map(function (a) {
        return { title: a.title, description: a.description, url: communityFullInviteLink(a), remark: a.remark || '', registerCount: a.registerCount || 0, expiresAt: a.expiresAt, demo: actDemo || communityIsDemoItem(a) };
      });
    }
    return out;
  });
}
/* 分享右上角统一问助手：带当前页签上下文进助手会话并发送 */
var _cmAskAt = 0;
function communityAskAssistantTab() {
  if (Date.now() - _cmAskAt < 3000) return;
  _cmAskAt = Date.now();
  var tab = communityState.tab;
  var demoNote = communityState.demo ? '（当前是演示数据）' : (tab === 'activities' && communityState.actDemo ? '（当前活动是演示数据）' : '');
  var text = '';
  if (tab === 'ann') {
    var f = communityState.annFilter;
    var list = (communityState.anns || []).filter(function (a) { return (f !== 'station' && f !== 'activity') || (a.kind === 'activity' ? 'activity' : 'station') === f; });
    text = '我在「分享」公告页' + (f === 'station' ? '（中转站）' : (f === 'activity' ? '（活动）' : '')) + demoNote + '，现有公告：' +
      (list.length ? list.map(function (a) { return '「' + (a.stationName || '') + '」《' + (a.title || '') + '》'; }).join('；') : '暂无') +
      '。帮我总结重点，哪些对我有影响。';
  } else if (tab === 'stations') {
    var sts = communityState.stations || [];
    text = '我在「分享」新站分享页' + demoNote + '，现有新站：' +
      (sts.length ? sts.map(function (x) { return x.name + '（' + communityTypeLabel(x.type) + '）'; }).join('；') : '暂无') +
      "。帮我看看哪些值得添加、怎么接入。" + (communityState.shareOpen ? '我已展开分享我的站点，我已登录的站点有：' + (communityShareCandidates().length ? communityShareCandidates().map(function (c) { return c.name; }).join('；') : '暂无') + '，也帮我看看哪些适合分享给大家。' : '');
  } else if (tab === 'activities') {
    var now = Date.now();
    var shown = (communityState.activities || []).filter(function (x) {
      return !x.expiresAt || new Date(x.expiresAt).getTime() > now;
    });
    text = '我在「分享」活动分享页' + demoNote + '，现有活动：' +
      (shown.length ? shown.map(function (x) { return '《' + x.title + '》'; }).join('；') : '暂无') +
      '。帮我看看哪些值得参加、靠不靠谱。';
  } else {
    var mine = communityMine();
    text = '我在「分享」我的投稿页，投稿记录：' +
      (mine.length ? mine.map(function (m) { return m.name + '（' + m.status + '）'; }).join('；') : '暂无') +
      '。帮我看看审核状态是什么意思、下一步怎么办。';
  }
  closeCommunity(false);
  if (typeof switchTab === 'function') switchTab('chat');
  setTimeout(function () {
    if (typeof sendChatPrompt === 'function') sendChatPrompt(text);
    else if (typeof fillChatPrompt === 'function') fillChatPrompt(text);
  }, 60);
}

/* 批二·启动遮罩：全部模块执行完 + 双 rAF(首帧已绘)才通知原生撤
   遮罩, 慢机不再 700ms 定时撤罩露白屏/半成品。带 APP_VERSION
   供原生日志核对实际页面版本(缓存旧页可识别)。 */
(function () {
  var signal = function () {
    try {
      if (window.MuseBridge && typeof MuseBridge.pageReady === 'function') {
        MuseBridge.pageReady(typeof APP_VERSION !== 'undefined' ? APP_VERSION : '');
      }
    } catch (e) {}
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(function () { requestAnimationFrame(signal); });
  } else signal();
})();
