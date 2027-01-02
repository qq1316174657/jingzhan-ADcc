  /* ================= v2.4.0 检测连通（总览手动按钮，全 App 唯一入口） =================
     测法（用户定版）：测模型有没有真的响应——用本站密钥发一次极小的
     真实模型请求（ping、非流式；chat 形状输出 token 8，responses
     形状按 Codex 原生完整格式、不带输出上限字段——v2.5.1 方言修复，
     依据见 probeOnce 内注释），带编程客户端身份的
     User-Agent（星驰这类站查客户端身份，不带会被误报不通）。UA 不用
     单一身份：UA_POOL 备了多个真实客户端身份轮换——只有回包是身份
     被拒（client_not_allowed 类）时才换下一个继续试，命中的那个记进
     st.probeUa 随清单持久化，下次先用它；401 密钥被拒/网络/模型不
     存在等错误不触发轮换（换头也没用，不浪费请求）；全池都被拒才
     报「客户端身份被拒」。
     端点按站型选：Sub2 系（webview 型/已判型 sub2）先 POST /responses，
     New API 系先 POST /chat/completions，body 都是完整格式（极简 body
     在星驰曾回 upstream_error）；回包是「端点已停用」类错误（或端点
     不存在的 Invalid URL）就换另一种形状重试一次，命中的形状记进
     st.probeShape 随清单持久化，下次直达（同 adapterResolved 的法子）。
     模型名取该站模型列表第一个：有缓存（st.models）直接用，没有才
     用同一把密钥 GET /models 拿名单——这一步只为挑模型名，不作连通
     判定；名单 401 直接判密钥被拒。
     成功口径：回包是结构化成功响应（有 id/object 字段）就算通——
     正文为空也算（8 个 token 可能被推理吃光）。结果行带模型名与往返
     耗时。失败按真实回包分类：密钥被拒／客户端身份被拒（全池 UA
     都回 client_not_allowed 才报）／该模型不可用／网络不通／接口
     异常＋状态码，不许编。
     传输走 bridgeFetch（原生 httpFetch 通道）：原生层逐字透传调用方
     headers、只在没给 UA 时才补 WebView 默认 UA（MainActivity
     fetchInternal），所以 Codex UA 能真正带上；不走页面内 fetch 的
     那条通道（UA 由 WebView 定、盖不住）。
     手动唯一（用户明令）：testConnectivity 只许被总览「检测连通」
     按钮的 onclick 调用——不许挂进启动流程、5 分钟自动刷新、回前台
     补刷、每日首开链、签到链的任何一处；verify_v240 有静态断言守着
     （全文该函数的调用形态只许出现定义与按钮两处）。
     无密钥的站不发任何请求，直接在清单里提示去详情页添加。 */
  var connBatch = { running: false, entries: [] };
  var connDrainingByAcct = {}; var connGenByAcct = {};
  /* 客户端身份 UA 池（集中一处、方便增删；每个都带真实出处，不凭空编）：
     ① Codex —— openai/codex：codex-rs 的客户端 originator 即
        codex_cli_rs，其 app-server-daemon 的 UA 解析测试里就是
        「codex_cli_rs/<版本>」这一令牌；且 2026-12-06 本项目实测
        该身份通过星驰的客户端白名单。
     ② Claude Code —— 拼法 claude-cli/<版本> (external, cli)：
        dagger/dagger 的 core/llm_anthropic.go、
        PawanOsman/OpenCursor 的 src/agent/oauth/claude.ts 等开源
        互操作项目同款拼写。
     ③ pi —— mariozechner/pi-coding-agent 的 pi-user-agent：
        pi/<版本> (<平台>; <运行时>; <架构>)，此处按哥哥本机在用的
        pi 0.73.1 / Node 24 实例化。
     ④ Kilo —— Kilo-Org/kilocode 的 kilo-gateway：constants 里
        USER_AGENT_BASE = opencode-kilo-provider，headers 的
        getUserAgent() 在其后拼 /<版本>。
     ⑤ OpenCode —— 真实格式 opencode/<版本>（decolua/9router PR #4723
        抓包对照 opencode/1.18.31，0xgetz 提交升至 1.19.3，当前 npm
        @opencode/cli 已到 2.4.3）：2026-12-06 本项目对星驰实测，
        裸令牌 opencode 与 codex_cli_rs、claude-cli 并列通过其客户
        端白名单（子串匹配的功劳）；本次改用带版本号的正格式
        opencode/2.6.7，同属一个白名单子串，同样能过、更像真客户端。
     版本号订正（2026-12-06 GitHub 复核，见 ua-pool-research-20261206.md）：
     codex_cli_rs 0.20.0 → 0.179.0（rust-v0.179.0，12-04 发布），
     claude-cli 2.0.14 → 2.1.258（当前 2.1.x，12-04 已发 2.1.337）。
     Cline/Roo 查无专属模型请求 UA（走 SDK/默认 fetch），不入池。 */
  var CLAUDE_CLI_VER = '2.1.358';
  var CODEX_CLI_VER = '0.180.0';
  var CLAUDE_VER_LS = 'relay_claude_cli_ver_v1';
  var _ccVerSyncAt = 0;
  var _ccVerSyncP = null;
  function _cmpSemver(a, b) {
    var pa = String(a || '').split('.').map(function (x) { return parseInt(x, 10) || 0; });
    var pb = String(b || '').split('.').map(function (x) { return parseInt(x, 10) || 0; });
    for (var i = 0; i < 3; i++) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    }
    return 0;
  }
  function _applyClaudeCliVer(ver) {
    var v = String(ver || '').trim();
    if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(v)) return false;
    if (_cmpSemver(v, CLAUDE_CLI_VER) <= 0) return false;
    CLAUDE_CLI_VER = v;
    try { localStorage.setItem(CLAUDE_VER_LS, JSON.stringify({ v: v, at: Date.now() })); } catch (eLs) { typeof diagSwallow === 'function' && diagSwallow('05:79', eLs); }
    if (Array.isArray(UA_POOL)) {
      for (var ui = 0; ui < UA_POOL.length; ui++) {
        if (/^claude-cli\/[0-9]+\.[0-9]+\.[0-9]+/.test(UA_POOL[ui])) {
          UA_POOL[ui] = UA_POOL[ui].replace(/^claude-cli\/[0-9]+\.[0-9]+\.[0-9]+/, 'claude-cli/' + CLAUDE_CLI_VER);
        }
      }
    }
    return true;
  }
  (function _loadCachedClaudeVer() {
    try {
      var raw = localStorage.getItem(CLAUDE_VER_LS);
      if (!raw) return;
      var o = JSON.parse(raw);
      if (o && o.v && /^[0-9]+\.[0-9]+\.[0-9]+$/.test(o.v) && _cmpSemver(o.v, CLAUDE_CLI_VER) > 0) {
        CLAUDE_CLI_VER = o.v;
      }
      if (o && o.at) _ccVerSyncAt = Number(o.at) || 0;
    } catch (eCv) { typeof diagSwallow === 'function' && diagSwallow('05:98', eCv); }
  })();
  function ensureLatestClaudeCliVer(force) {
    var now = Date.now();
    if (!force && _ccVerSyncAt && (now - _ccVerSyncAt < 6 * 3600 * 1000)) return Promise.resolve(false);
    if (_ccVerSyncP) return _ccVerSyncP;
    _ccVerSyncP = (async function () {
      var urls = [
        'https://registry.npmmirror.com/@anthropic-ai/claude-code/latest',
        'https://registry.npmjs.org/@anthropic-ai/claude-code/latest'
      ];
      for (var i = 0; i < urls.length; i++) {
        try {
          var r = await bridgeFetch(urls[i], { method: 'GET', headers: { 'Accept': 'application/json' }, timeoutMs: 2800 });
          if (r && r.ok && r.text) {
            var j = parseJsonSafe(r.text);
            if (j && typeof j.version === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+$/.test(j.version.trim())) {
              _ccVerSyncAt = Date.now();
              var updated = _applyClaudeCliVer(j.version.trim());
              if (!updated) {
                try { localStorage.setItem(CLAUDE_VER_LS, JSON.stringify({ v: CLAUDE_CLI_VER, at: _ccVerSyncAt })); } catch (eLs2) { typeof diagSwallow === 'function' && diagSwallow('05:118', eLs2); }
              }
              return updated;
            }
          }
        } catch (eF) { typeof diagSwallow === 'function' && diagSwallow('05:123', eF); }
      }
      _ccVerSyncAt = Date.now() - 5 * 3600 * 1000;
      return false;
    })();
    _ccVerSyncP.then(function () { _ccVerSyncP = null; }, function () { _ccVerSyncP = null; });
    return _ccVerSyncP;
  }
  setTimeout(function () { try { ensureLatestClaudeCliVer(false); } catch (eBootCc) { typeof diagSwallow === 'function' && diagSwallow('05:131', eBootCc); } }, 2500);
  function normalizeKnownClientUa(ua) {
    var u = String(ua || '').trim();
    if (!u) return '';
    if (/^claude-cli\/[0-9]+\.[0-9]+\.[0-9]+/.test(u)) {
      return u.replace(/^claude-cli\/[0-9]+\.[0-9]+\.[0-9]+/, 'claude-cli/' + CLAUDE_CLI_VER);
    }
    if (/^(codex_cli_rs|codex_vscode)\/[0-9]+\.[0-9]+\.[0-9]+/.test(u)) {
      return u.replace(/^(codex_cli_rs|codex_vscode)\/[0-9]+\.[0-9]+\.[0-9]+/, '$1/' + CODEX_CLI_VER);
    }
    return u;
  }
  var UA_POOL = [
    'codex_cli_rs/' + CODEX_CLI_VER + ' (Linux 6.6.0; aarch64) xterm-256color',
    'claude-cli/' + CLAUDE_CLI_VER + ' (external, cli)',
    'claude-cli/' + CLAUDE_CLI_VER + ' (external, sdk-cli)',
    'codex_cli_rs/' + CODEX_CLI_VER,
    'codex_vscode/' + CODEX_CLI_VER + ' (Linux 6.6.0; aarch64)',
    'opencode/2.6.7',
    'opencode-kilo-provider/1.0.0',
    'RooCode/3.18.0',
    'Cline/3.15.0',
    'GeminiCLI/0.1.21',
    'pi/0.73.1 (linux; node/v24.22.1; arm64)',
    'AiCode/1.0.0',
    'OpenAI/JS 7.83.0'
  ];
  var _clientUuidCache = {};
  function _genPseudoUuidV4() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : ((r & 0x3) | 0x8)).toString(16);
    });
  }
  function _getClientSessionUuid(stId, kind) {
    var k = String(stId || 'global') + ':' + String(kind || 'cli');
    if (!_clientUuidCache[k]) _clientUuidCache[k] = _genPseudoUuidV4();
    return _clientUuidCache[k];
  }
  /* 同步纯 JS SHA-256（用于计算 Claude Code 2.1.x x-anthropic-billing-header 真实指纹） */
  function _sha256HexSync(str) {
    var bytes = [];
    var s = String(str || '');
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) { bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f)); }
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        var c2 = s.charCodeAt(++i);
        var cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
        bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else { bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)); }
    }
    var K = [
      0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
      0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
      0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
      0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
      0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
      0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
      0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
      0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
    ];
    var H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0);
    var hi = Math.floor(bitLen / 4294967296), lo = bitLen >>> 0;
    bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255, (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    var W = new Array(64);
    for (var o = 0; o < bytes.length; o += 64) {
      for (var t = 0; t < 16; t++) W[t] = ((bytes[o + t * 4] << 24) | (bytes[o + t * 4 + 1] << 16) | (bytes[o + t * 4 + 2] << 8) | bytes[o + t * 4 + 3]) >>> 0;
      for (var t2 = 16; t2 < 64; t2++) {
        var s0 = ((W[t2 - 15] >>> 7) | (W[t2 - 15] << 25)) ^ ((W[t2 - 15] >>> 18) | (W[t2 - 15] << 14)) ^ (W[t2 - 15] >>> 3);
        var s1 = ((W[t2 - 2] >>> 17) | (W[t2 - 2] << 15)) ^ ((W[t2 - 2] >>> 19) | (W[t2 - 2] << 13)) ^ (W[t2 - 2] >>> 10);
        W[t2] = (W[t2 - 16] + s0 + W[t2 - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c0 = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (var j = 0; j < 64; j++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ ((~e) & g);
        var temp1 = (h + S1 + ch + K[j] + W[j]) >>> 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c0) ^ (b & c0);
        var temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c0; c0 = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c0) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    var out = '';
    for (var hi2 = 0; hi2 < 8; hi2++) out += ('00000000' + H[hi2].toString(16)).slice(-8);
    return out;
  }
  function _buildClaudeCodeBillingHeader(msgText, ver, entrypoint) {
    var txt = String(msgText || '');
    var v = String(ver || CLAUDE_CLI_VER || '2.1.358');
    var ep = String(entrypoint || 'cli');
    var sampled = (txt.charAt(4) || '0') + (txt.charAt(7) || '0') + (txt.charAt(20) || '0');
    var verHash = _sha256HexSync('59cf53e54c78' + sampled + v).slice(0, 3);
    var cch = _sha256HexSync(txt).slice(0, 5);
    return 'x-anthropic-billing-header: cc_version=' + v + '.' + verHash + '; cc_entrypoint=' + ep + '; cch=' + cch + ';';
  }
  function _getClaudeDeviceHex64(stId) {
    var k = 'cc_dev:' + String(stId || 'global');
    if (!_clientUuidCache[k]) {
      var hex64 = '';
      while (hex64.length < 64) hex64 += Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
      _clientUuidCache[k] = hex64.slice(0, 64);
    }
    return _clientUuidCache[k];
  }
  function _buildClaudeCodeUserId(stId, useJsonFormat) {
    var hex64 = _getClaudeDeviceHex64(stId);
    var sid = _getClientSessionUuid(stId, 'claude');
    if (useJsonFormat) {
      return JSON.stringify({ device_id: hex64, account_uuid: '', session_id: sid });
    }
    var k = 'cc_uid:' + String(stId || 'global');
    if (!_clientUuidCache[k]) {
      _clientUuidCache[k] = 'user_' + hex64 + '_account_' + _getClientSessionUuid(stId, 'claude_acct') + '_session_' + sid;
    }
    return _clientUuidCache[k];
  }
  function uaShortLabel(ua) {
    var u = String(ua || '');
    if (u.indexOf('codex_cli_rs') === 0 || u.indexOf('codex_vscode') === 0) return 'Codex';
    if (u.indexOf('claude-cli') === 0) return 'Claude Code';
    if (u.indexOf('opencode-kilo') === 0) return 'Kilo';
    if (u.indexOf('opencode') === 0) return 'OpenCode';
    if (u.indexOf('GeminiCLI') === 0) return 'Gemini CLI';
    if (u.indexOf('RooCode') === 0) return 'Roo Code';
    if (u.indexOf('Cline') === 0) return 'Cline';
    if (u.indexOf('AiCode') === 0 || u.indexOf('aicode') === 0) return 'AiCode';
    if (u.indexOf('OpenAI/JS') === 0) return 'OpenAI SDK';
    if (u.indexOf('pi/') === 0 || u === 'pi') return 'Pi';
    return u.split('/')[0] || u;
  }
  function isUaCompatibleWithFamily(ua, model, ep) {
    var u = String(ua || '').trim();
    if (!u) return false;
    var fk = typeof probeFamilySlotKey === 'function' ? probeFamilySlotKey(model || '') : 'openai';
    if ((ep === 'responses' || fk === 'codex') && u.indexOf('claude-cli') === 0) return false;
    if ((ep === 'messages' || fk === 'claude') && u.indexOf('codex_cli_rs') === 0) return false;
    return true;
  }
  function defaultSdkUaForModel(model, shape) {
    var fk = typeof probeFamilySlotKey === 'function' ? probeFamilySlotKey(model || '') : 'openai';
    if (shape === 'messages' || fk === 'claude') return 'claude-cli/' + CLAUDE_CLI_VER + ' (external, cli)';
    if (shape === 'responses' || fk === 'codex') return 'codex_cli_rs/' + CODEX_CLI_VER + ' (Linux 6.6.0; aarch64) xterm-256color';
    if (shape === 'gemini' || fk === 'gemini') return 'GeminiCLI/0.1.21';
    return 'OpenAI/JS 7.83.0';
  }
  function uaOrderForModel(st, model, ep) {
    var out = [];
    function pushU(u) {
      if (u && out.indexOf(u) < 0) out.push(u);
    }
    var fk = typeof probeFamilySlotKey === 'function' ? probeFamilySlotKey(model || '') : 'openai';
    var slot = (st && typeof getStationProbeSlot === 'function') ? getStationProbeSlot(st, model || '') : null;
    if (slot && slot.ua && isUaCompatibleWithFamily(slot.ua, model, ep)) pushU(normalizeKnownClientUa(slot.ua));
    if (st && st.probeUa && probeSharedAllowed(st) && isUaCompatibleWithFamily(st.probeUa, model, ep)) pushU(normalizeKnownClientUa(st.probeUa));
    if (ep === 'responses' || fk === 'codex') {
      pushU('codex_cli_rs/' + CODEX_CLI_VER + ' (Linux 6.6.0; aarch64) xterm-256color');
      pushU('codex_cli_rs/' + CODEX_CLI_VER);
      pushU('codex_vscode/' + CODEX_CLI_VER + ' (Linux 6.6.0; aarch64)');
      pushU('opencode/2.6.7');
      pushU('AiCode/1.0.0');
      pushU('claude-cli/' + CLAUDE_CLI_VER + ' (external, cli)');
      pushU('RooCode/3.18.0');
      pushU('Cline/3.15.0');
    } else if (ep === 'messages' || fk === 'claude') {
      pushU('claude-cli/' + CLAUDE_CLI_VER + ' (external, cli)');
      pushU('claude-cli/' + CLAUDE_CLI_VER + ' (external, sdk-cli)');
      pushU('opencode/2.6.7');
      pushU('AiCode/1.0.0');
      pushU('RooCode/3.18.0');
      pushU('Cline/3.15.0');
    } else if (ep === 'gemini' || fk === 'gemini') {
      pushU('GeminiCLI/0.1.21');
      pushU('opencode/2.6.7');
      pushU('AiCode/1.0.0');
      pushU('RooCode/3.18.0');
    } else {
      pushU('codex_cli_rs/' + CODEX_CLI_VER + ' (Linux 6.6.0; aarch64) xterm-256color');
      pushU('claude-cli/' + CLAUDE_CLI_VER + ' (external, cli)');
      pushU('opencode/2.6.7');
      pushU('AiCode/1.0.0');
      pushU('RooCode/3.18.0');
      pushU('Cline/3.15.0');
    }
    UA_POOL.forEach(function (u) {
      if (isUaCompatibleWithFamily(u, model, ep)) pushU(u);
    });
    UA_POOL.forEach(pushU);
    return out;
  }
  /* v4.0.61 统一客户端身份请求头构建器：按 UA + 协议形状精确配套官方客户端头，绝不跨族串头 */
  function buildClientIdentityHeaders(ua, shape, opts) {
    var mark = window.mirrorPerf ? mirrorPerf.begin() : null;
    try { return buildClientIdentityHeadersImpl(ua, shape, opts); }
    finally { if (mark !== null) mirrorPerf.part('请求头生成',mark); }
  }
  function buildClientIdentityHeadersImpl(ua, shape, opts) {
    opts = opts || {};
    var u = String(ua || '').trim();
    if (window.MuseBridge && typeof MuseBridge.rustBuildClientHeadersEx === 'function') {
      try {
        var rSid = (u.indexOf('codex_cli_rs') === 0 || u.indexOf('codex_vscode') === 0)
          ? _getClientSessionUuid(opts.stId, 'codex')
          : (u.indexOf('claude-cli') === 0 ? _getClientSessionUuid(opts.stId, 'claude') : '');
        var rRaw = MuseBridge.rustBuildClientHeadersEx(
          u, String(shape || ''), String(rSid || ''), !!opts.stripBeta,
          opts.uid ? String(opts.uid) : '', !!opts.veloera
        );
        var rObj = parseJsonSafe(rRaw);
        if (rObj && rObj.ok && rObj.headers && typeof rObj.headers === 'object') {
          return rObj.headers;
        }
      } catch (eRustHdr) { typeof diagSwallow === 'function' && diagSwallow('05:345', eRustHdr); }
    }
    var h = {};
    if (u) h['User-Agent'] = u;
    if (u.indexOf('codex_cli_rs') === 0 || u.indexOf('codex_vscode') === 0) {
      var isVs = u.indexOf('codex_vscode') === 0;
      h['originator'] = isVs ? 'codex_vscode' : 'codex_cli_rs';
      var vm = u.match(/\/([0-9]+\.[0-9]+\.[0-9]+)/);
      h['version'] = vm ? vm[1] : '0.180.0';
      if (!opts.stripBeta) {
        /* v4.3.4：对齐 GitHub openai/codex rust-v0.179.0 完整官方请求头集
           (codex-rs/core/src/client.rs + codex-api/src/endpoint/responses.rs) */
        var codexSid = _getClientSessionUuid(opts.stId, 'codex');
        h['session_id'] = codexSid;
        h['session-id'] = codexSid;
        h['thread_id'] = codexSid;
        h['thread-id'] = codexSid;
        h['x-client-request-id'] = codexSid;
        h['x-codex-window-id'] = codexSid + ':0';
        if (shape === 'responses') {
          h['OpenAI-Beta'] = 'responses=experimental';
        }
      }
    } else if (u.indexOf('claude-cli') === 0) {
      /* v4.0.85：Claude Code 完整身份头集不分形状——走 chat/
         responses 形状时 anthropic-beta/x-stainless 一并带上，
         查完整头集的站不再因形状不同缺头被拒 */
      h['x-app'] = 'cli';
      h['anthropic-client-platform'] = 'claude-code';
      h['x-claude-code-session-id'] = _getClientSessionUuid(opts.stId, 'claude');
      {
        h['anthropic-version'] = '2023-06-01';
        if (!opts.stripBeta) {
          h['anthropic-beta'] = 'claude-code-20250219,interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14,prompt-caching-2024-07-31';
          h['anthropic-dangerous-direct-browser-access'] = 'true';
          h['x-stainless-lang'] = 'js';
          h['x-stainless-package-version'] = '1.25.0';
          h['x-stainless-os'] = 'Linux';
          h['x-stainless-arch'] = 'arm64';
          h['x-stainless-runtime'] = 'node';
          h['x-stainless-runtime-version'] = 'v22.14.0';
          h['x-stainless-retry-count'] = '0';
          h['x-stainless-timeout'] = '600';
          if (shape === 'messages') h['x-stainless-helper-method'] = 'stream';
        }
      }
    } else if (u.indexOf('opencode') === 0 && u.indexOf('opencode-kilo') !== 0) {
      h['HTTP-Referer'] = 'https://opencode.ai';
      h['X-Title'] = 'opencode';
    } else if (u.indexOf('AiCode') === 0 || u.indexOf('aicode') === 0) {
      h['X-Title'] = 'AiCode';
      h['x-aicode-client'] = 'aicode';
    } else if (u.indexOf('RooCode') === 0) {
      h['HTTP-Referer'] = 'https://roocode.com';
      h['X-Title'] = 'Roo Code';
    } else if (u.indexOf('Cline') === 0) {
      h['HTTP-Referer'] = 'https://cline.bot';
      h['X-Title'] = 'Cline';
    }
    if (opts.uid && shape !== 'messages' && shape !== 'gemini') {
      h['New-API-User'] = String(opts.uid);
      if (opts.veloera) h['Veloera-User'] = String(opts.uid);
    }
    return h;
  }
  /* 胜出组合按账号隔离：多账号站各存 acct.probeCombo，互不继承；
     共享字段只镜像当前活跃账号（聊天侧读共享字段），非活跃账号
     探针绝不覆盖。单账号站保持旧共享口径 */
  function probeAcctOf(st) {
    if (!st) return null;
    if (st._acctRef) return st._acctRef;
    var root = st._parentSt || st;
    if (typeof activeAcctOf === 'function') { try { return activeAcctOf(root); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('05:417', e); } }
    return null;
  }
  function probeMultiAcct(st) {
    var root = (st && st._parentSt) || st;
    return !!(root && Array.isArray(root.accounts) && root.accounts.length > 1);
  }
  function probeSharedAllowed(st) {
    if (!probeMultiAcct(st)) return true;
    var root = st._parentSt || st;
    var acct = probeAcctOf(st);
    return !!(acct && root.activeAcctId === acct.id);
  }
  function probeAcctCombo(st, fk) {
    var acct = probeAcctOf(st);
    if (acct && acct.probeCombo && typeof acct.probeCombo === 'object' && acct.probeCombo[fk]) return acct.probeCombo[fk];
    if (st && st._probeCombo && st._probeCombo[fk]) return st._probeCombo[fk];
    return null;
  }
  function probeSaveAcctCombo(st, fk, slot) {
    var acct = probeAcctOf(st);
    if (acct) {
      if (!acct.probeCombo || typeof acct.probeCombo !== 'object') acct.probeCombo = {};
      acct.probeCombo[fk] = Object.assign({}, slot);
    }
    if (st) {
      if (!st._probeCombo || typeof st._probeCombo !== 'object') st._probeCombo = {};
      st._probeCombo[fk] = Object.assign({}, slot);
    }
  }
  function persistLearnedHeader(st, model, shape, ua, extra) {
    if (!st) return;
    extra = extra || {};
    var fk = typeof probeFamilySlotKey === 'function' ? probeFamilySlotKey(model || '') : 'openai';
    var prevAcct = probeAcctCombo(st, fk) || {};
    var sharedOk = probeSharedAllowed(st);
    var targets = sharedOk ? [st] : [];
    if (sharedOk && st._isRunner && st._parentSt && st._parentSt !== st) targets.push(st._parentSt);
    if (!targets.length) targets = [{}]; /* 仅算 slot 落账号，不碰共享字段 */
    targets.forEach(function (tg) {
      if (!tg.probeCache || typeof tg.probeCache !== 'object') tg.probeCache = {};
      var prev = tg.probeCache[fk] || prevAcct;
      var nextCompat = extra.compat !== undefined ? extra.compat : (prev.compat || tg.probeCompat || null);
      if (extra.bearerAuth === true) nextCompat = mergeProbeCompat(nextCompat, 'bearer_auth');
      if (extra.stripBeta === true) nextCompat = mergeProbeCompat(nextCompat, 'no_beta');
      var nextSlot = {
        shape: shape || prev.shape || tg.probeShape || null,
        path: extra.path !== undefined ? extra.path : (prev.path || tg.probePath || null),
        dialect: extra.dialect !== undefined ? extra.dialect : (prev.dialect || 0),
        stream: extra.stream !== undefined ? !!extra.stream : !!prev.stream,
        streamOnly: extra.streamOnly !== undefined ? !!extra.streamOnly : !!prev.streamOnly,
        compat: nextCompat,
        ua: ua ? ua : (prev.ua || null),
        /* v4.0.85：成功的完整身份头集随 slot 持久化，聊天发送
           复用（会话类头发送时以新鲜值覆盖，见 resolveChatEndpointSpec） */
        identityHeaders: ua ? buildClientIdentityHeaders(ua, shape || prev.shape || 'chat', { stripBeta: !!(nextCompat && String(nextCompat).indexOf('no_beta') >= 0), stId: tg.id }) : (prev.identityHeaders || null)
      };
      var clonedCache = Object.assign({}, tg.probeCache);
      clonedCache[fk] = nextSlot;
      tg.probeCache = clonedCache;
      if (ua && (!tg.probeUa || tg.probeShape === shape || fk === 'openai' || fk === 'codex' || fk === 'claude')) {
        tg.probeUa = ua;
      }
      if (shape && !tg.probeShape) { tg.probeShape = shape; tg.probeShapeSrc = 'probe'; }
      if (nextCompat && !tg.probeCompat) tg.probeCompat = nextCompat;
      probeSaveAcctCombo(st, fk, nextSlot);
    });
    saveStations(true);
  }
  function connKeyRejected(status, body) {
    if (status !== 400 && status !== 401 && status !== 403) return false;
    return /invalid[_ ]?(?:api[_ ]?)?(?:key|token)|incorrect[_ ]?api[_ ]?key|api[_ ]?key[^\n]{0,30}(?:invalid|revoked|disabled|expired)|密钥(?:无效|已失效|被拒|错误)|令牌(?:无效|已失效)|(?:api[_ ]?key|密钥|令牌)[^\n]{0,20}所属分组[^\n]{0,10}(?:已删除|不存在|被禁用)|分组(?:已删除|不存在)|group (?:has been )?deleted/i.test(String(body || ''));
  }
  function connClientBlocked(body) {
    return /client_not_allowed|unauthorized_client|client_forbidden|invalid_client_header/i.test(body || '');
  }
  function connIdentityBlocked(status, body) {
    if (connClientBlocked(body)) return true;
    if (status !== 400 && status !== 401 && status !== 403 && status !== 500 && status !== 502 && status !== 503 && status !== 504 && status !== 520) return false;
    var t = '';
    try {
      var j = JSON.parse(body || '');
      if (j) {
        var e = (j.error && typeof j.error === 'object') ? j.error : {};
        t = [e.code, e.type, e.message, j.code, j.type, j.message, j.msg]
          .filter(function (x) { return typeof x === 'string'; }).join(' ');
      }
    } catch (err) { typeof diagSwallow === 'function' && diagSwallow('05:500', err); }
    if (!t) t = String(body || '').slice(0, 360);
    /* v4.0.71：接口停用/协议改道类 400 不是身份被拒——如星驰「本站已停用
       /v1/chat/completions 接口，请改用 /v1/responses（Responses API），
       例如 Codex CLI 或在客户端里把接口类型选为 Responses」，文案带
       「客户端/Codex CLI」会误触身份判定，报「客户端身份被拒」误导为
       请求头没生效；这类应按接口不通处理并走 responses 端点 */
    if (/停用[^\n]{0,40}(?:chat\/completions|接口)|改用[^\n]{0,30}responses|接口类型选为|endpoint[^\n]{0,30}(?:disabled|deprecated)|use[^\n]{0,30}\/v1\/responses/i.test(t)) return false;
    /* 带工具调用的编程 Agent 限制属于请求体缺 tools，交 connParamFixHint(require_tools) 自适应补工具重探，不判终局身份被拒 */
    if (connRequiresTools(status, t)) return false;
    if (connKeyRejected(status, t)) return false; /* 明示钥拒不被身份吞 */
    return /unauthorized[_ ]client|client[_ ]?not[_ ]?allowed|client[_ ]?forbidden|invalid[_ ]?client|official[^\n]{0,24}client|user[-_ ]?agent|originator|x-app|x-stainless|x-claude-code-session-id|anthropic-beta|claude[-_ ]?code|codex[-_ ]?cli|only[^\n]{0,24}(?:allow|allows|support|supports)[^\n]{0,30}(?:client|cli|claude|codex)|missing[^\n]{0,20}header|invalid[^\n]{0,20}header|access[_ ]?denied|仅支持[^\n]{0,28}客户端|仅限[^\n]{0,24}(?:客户端|claude|codex|官方)|请使用[^\n]{0,24}(?:客户端|官方|claude|codex)|请升级客户端|身份不符|请求头不合法|request_rejected/i.test(t);
  }
  /* v2.5.3 权限类拒绝信号（freegg VIP 钥根因，用户告知）：钥本
     身有效、能验存在能拉模型，但生成调用被会员/分组权限挡住
     ——站方回 403 带 vip/会员/permission/权限/group/分组/套餐
     类语义，或模型访问被拒类原话。这不是钥坏了、也不是站坏
     了，是「对钥不对站」：探针据此换下一把钥再探（与鉴权类
     换钥各自独立触发），分级里这把钥只配落「仅存在」 */
  function connPermDenied(status, body) {
    if (status !== 401 && status !== 403) return false;
    var t = '';
    try {
      var j = JSON.parse(body || '');
      if (j) {
        var e = (j.error && typeof j.error === 'object') ? j.error : {};
        t = [e.code, e.type, e.message, j.code, j.type, j.message]
          .filter(function (x) { return typeof x === 'string'; }).join(' ');
      }
    } catch (err) { typeof diagSwallow === 'function' && diagSwallow('05:526', err); }
    if (!t) t = String(body || '').slice(0, 300);
    if (connKeyRejected(status, t)) return false; /* 明示钥拒先于权限 */
    return /vip|permission|权限|会员|分组|套餐|无权|model[^\n]{0,40}(access|allowed|permission)/i.test(t) ||
      /\bgroup\b/i.test(t);
  }
  /* v2.5.3 探针 200 形状识别放宽（freegg 类定点）：生成端点回
     200 时按端点形状认结构指纹——responses 形认 output /
     output_text / object==='response' / id 以 resp_ 开头任一；
     chat/completions 认 choices / output_text；messages 认
     content / type==='message'；gemini 认 candidates。内容为
     空也算通（结构在就是真应答）。全不认时由调用方记回包摘
     要，不许再裸报无码「接口异常」 */
  function connJsonIsError(j) {
    if (!j || typeof j !== 'object') return false;
    if (Array.isArray(j)) return j.some(connJsonIsError);
    if (j.error || j.success === false) return true;
    var tp = typeof j.type === 'string' ? j.type.toLowerCase() : '';
    if (tp === 'error' || tp === 'response.failed' || tp === 'response.incomplete') return true;
    var st = typeof j.status === 'string' ? j.status.toLowerCase() : '';
    if (st === 'failed' || st === 'error' || st === 'incomplete') return true;
    if (j.incomplete_details) return true;
    if (j.response && typeof j.response === 'object') {
      if (j.response.error) return true;
      if (j.response.incomplete_details) return true;
      var rst = typeof j.response.status === 'string' ? j.response.status.toLowerCase() : '';
      if (rst === 'failed' || rst === 'error' || rst === 'incomplete') return true;
    }
    return false;
  }
  function connExtractRespModel(j) {
    if (!j || typeof j !== 'object') return null;
    if (Array.isArray(j)) {
      for (var i = 0; i < j.length; i++) {
        var rm = connExtractRespModel(j[i]);
        if (rm) return rm;
      }
      return null;
    }
    if (typeof j.model === 'string' && j.model.trim()) return j.model.trim();
    if (j.response && typeof j.response === 'object' && typeof j.response.model === 'string' && j.response.model.trim()) return j.response.model.trim();
    if (j.message && typeof j.message === 'object' && typeof j.message.model === 'string' && j.message.model.trim()) return j.message.model.trim();
    if (typeof j.modelVersion === 'string' && j.modelVersion.trim()) return j.modelVersion.trim();
    return null;
  }
  function connIsCatalogPayload(j) {
    if (!j || typeof j !== 'object' || Array.isArray(j)) return false;
    var obj = typeof j.object === 'string' ? j.object.toLowerCase() : '';
    var hasGenField = Array.isArray(j.choices) || Array.isArray(j.output) || typeof j.output_text === 'string' || Array.isArray(j.content) || Array.isArray(j.candidates);
    if (hasGenField) return false;
    return obj === 'list' || obj === 'model' || obj === 'models' || Array.isArray(j.data) || Array.isArray(j.models);
  }
  function connIsProgressOnlyEvent(j, evName) {
    var en = String(evName || '').toLowerCase(), jt = (j && typeof j.type === 'string') ? j.type.toLowerCase() : '';
    if (en === 'response.created' || en === 'response.queued' || en === 'response.in_progress' || en === 'message_start') return true;
    if (jt === 'response.created' || jt === 'response.queued' || jt === 'response.in_progress' || jt === 'message_start') return true;
    if (j && typeof j === 'object' && !Array.isArray(j)) {
      var st = typeof j.status === 'string' ? j.status.toLowerCase() : '';
      var hasOut = (Array.isArray(j.output) && j.output.length > 0) || (typeof j.output_text === 'string' && j.output_text.length > 0);
      if ((st === 'queued' || st === 'in_progress') && !hasOut) return true;
      if (j.response && typeof j.response === 'object') {
        var rst = typeof j.response.status === 'string' ? j.response.status.toLowerCase() : '';
        var rOut = (Array.isArray(j.response.output) && j.response.output.length > 0) || (typeof j.response.output_text === 'string' && j.response.output_text.length > 0);
        if ((rst === 'queued' || rst === 'in_progress') && !rOut) return true;
      }
    }
    return false;
  }
  /* P1 假绿收紧：空 delta/空 content/finish_reason/usage 存在本身
     都不是生成证据；须有非空文本/推理/工具调用，或 usage 明示
     输出 token > 0。安全拦截（refusal/content_filter）单独标记，
     不算连通 */
  function connTextHasOutput(v) {
    if (typeof v === 'string') return v.trim().length > 0;
    if (Array.isArray(v)) return v.some(function (part) {
      if (!part || typeof part !== 'object') return typeof part === 'string' && part.trim().length > 0;
      if (part.type === 'refusal') return false;
      return connTextHasOutput(part.text) || connTextHasOutput(part.content) || connTextHasOutput(part.thinking);
    });
    return false;
  }
  function connUsageOutputTokens(j) {
    if (!j || typeof j !== 'object') return 0;
    var u = (j.usage && typeof j.usage === 'object') ? j.usage : null;
    if (u) {
      var vals = [u.completion_tokens, u.output_tokens, u.candidatesTokenCount];
      for (var i = 0; i < vals.length; i++) {
        var n = Number(vals[i]);
        if (isFinite(n) && n > 0) return n;
      }
      if (u.usageMetadata && Number(u.usageMetadata.candidatesTokenCount) > 0) return Number(u.usageMetadata.candidatesTokenCount);
    }
    var um = (j.usageMetadata && typeof j.usageMetadata === 'object') ? j.usageMetadata : null;
    if (um) {
      var candTok = Number(um.candidatesTokenCount);
      if (isFinite(candTok) && candTok > 0) return candTok;
      var thoughtTok = Number(um.thoughtsTokenCount);
      if (isFinite(thoughtTok) && thoughtTok > 0) return thoughtTok;
    }
    return 0;
  }
  function connSafetyBlocked(j) {
    if (!j || typeof j !== 'object') return false;
    if (Array.isArray(j)) return j.some(connSafetyBlocked);
    var fr = String(j.finish_reason || j.finishReason || '').toLowerCase();
    if (fr === 'content_filter' || fr === 'safety' || fr === 'blocked') return true;
    if (j.message && typeof j.message === 'object' && connTextHasOutput(j.message.refusal)) return true;
    if (connTextHasOutput(j.refusal)) return true;
    var jt = typeof j.type === 'string' ? j.type.toLowerCase() : '';
    if (jt === 'response.refusal.delta' || jt === 'response.refusal.done') return true;
    if (Array.isArray(j.choices) && j.choices.some(connSafetyBlocked)) return true;
    if (Array.isArray(j.output) && j.output.some(function (o) {
      return o && Array.isArray(o.content) && o.content.some(function (c) { return c && c.type === 'refusal'; });
    })) return true;
    if (Array.isArray(j.candidates) && j.candidates.some(connSafetyBlocked)) return true;
    if (j.promptFeedback && j.promptFeedback.blockReason) return true;
    if (j.response && typeof j.response === 'object' && connSafetyBlocked(j.response)) return true;
    return false;
  }
  /* 回包模型核对：允许 provider 前缀与日期快照后缀，异模型回包
     （代理偷换/目录回声）不算该模型连通 */
  function connRespModelMatches(reqModel, respModel) {
    if (!respModel) return true;
    var req = String(reqModel || '').trim().toLowerCase();
    var resp = String(respModel || '').trim().toLowerCase();
    if (!req || !resp) return true;
    if (req === resp) return true;
    var reqBase = req.split('/').pop(), respBase = resp.split('/').pop();
    if (reqBase === respBase) return true;
    /* 只认日期快照后缀（-YYYYMMDD / -YYYY-MM-DD），版本后缀
       （4 → 4-5）是不同模型，不假绿 */
    var dateSuffix = /^-\d{4}-?\d{2}-?\d{2}$/;
    if (respBase.indexOf(reqBase) === 0 && dateSuffix.test(respBase.slice(reqBase.length))) return true;
    if (reqBase.indexOf(respBase) === 0 && dateSuffix.test(reqBase.slice(respBase.length))) return true;
    return false;
  }
  function connChoiceHasOutput(ch) {
    if (!ch || typeof ch !== 'object') return false;
    if (connSafetyBlocked(ch)) return false;
    if (connTextHasOutput(ch.text)) return true;
    if (ch.message && typeof ch.message === 'object') {
      if (connTextHasOutput(ch.message.content) || connTextHasOutput(ch.message.reasoning_content)) return true;
      if (Array.isArray(ch.message.tool_calls) && ch.message.tool_calls.length > 0) return true;
    }
    if (ch.delta && typeof ch.delta === 'object') {
      if (connTextHasOutput(ch.delta.content) || connTextHasOutput(ch.delta.reasoning_content) || connTextHasOutput(ch.delta.text)) return true;
      if (Array.isArray(ch.delta.tool_calls) && ch.delta.tool_calls.length > 0) return true;
    }
    return false;
  }
  function connResponsesHasOutput(j) {
    if (!j || typeof j !== 'object') return false;
    if (connTextHasOutput(j.output_text)) return true;
    if (Array.isArray(j.output) && j.output.some(function (o) {
      if (!o || typeof o !== 'object') return false;
      if (o.type === 'function_call' || o.type === 'tool_call') return true;
      if (connTextHasOutput(o.text) || connTextHasOutput(o.content)) return true;
      if (Array.isArray(o.content) && o.content.some(function (c) {
        return c && c.type !== 'refusal' && (connTextHasOutput(c.text) || connTextHasOutput(c.content));
      })) return true;
      if (Array.isArray(o.summary) && o.summary.some(function (x) { return x && connTextHasOutput(x.text); })) return true;
      return false;
    })) return true;
    if (connUsageOutputTokens(j) > 0 && (j.status === 'completed' || Array.isArray(j.output))) return true;
    if (j.response && typeof j.response === 'object') return connResponsesHasOutput(j.response);
    return false;
  }
  function connMessagesHasOutput(j) {
    if (!j || typeof j !== 'object') return false;
    if (Array.isArray(j.content) && j.content.some(function (c) {
      if (!c || typeof c !== 'object') return false;
      if (c.type === 'tool_use') return true;
      return connTextHasOutput(c.text) || connTextHasOutput(c.thinking);
    })) return true;
    if (j.delta && typeof j.delta === 'object' &&
        (connTextHasOutput(j.delta.text) || connTextHasOutput(j.delta.thinking))) return true;
    if (connUsageOutputTokens(j) > 0 && (j.type === 'message' || j.type === 'message_delta')) return true;
    if (Array.isArray(j.choices) && j.choices.some(connChoiceHasOutput)) return true;
    return false;
  }
  function connGeminiHasOutput(j) {
    if (!j || !Array.isArray(j.candidates)) return false;
    var hasPart = j.candidates.some(function (c) {
      if (!c || typeof c !== 'object' || connSafetyBlocked(c)) return false;
      var parts = c.content && Array.isArray(c.content.parts) ? c.content.parts : [];
      return parts.some(function (part) { return part && (connTextHasOutput(part.text) || !!part.functionCall); });
    });
    if (hasPart) return true;
    // Gemini thinking 模型可能在 maxOutputTokens 预算内全输出 thoughts（parts 为空但 usageMetadata.thoughtsTokenCount/candidatesTokenCount > 0）
    return connUsageOutputTokens(j) > 0 && j.candidates.some(function (c) {
      return c && typeof c === 'object' && !connSafetyBlocked(c) && typeof c.finishReason === 'string' && c.finishReason.length > 0;
    });
  }
  function connShapeOk200(shape, j) {
    if (!j || typeof j !== 'object' || connJsonIsError(j)) return false;
    if (connSafetyBlocked(j)) return false;
    if (Array.isArray(j)) return j.length > 0 && connShapeOk200(shape, j[0]);
    if (connIsCatalogPayload(j) || connIsProgressOnlyEvent(j, '')) return false;
    if (shape === 'responses') return connResponsesHasOutput(j);
    if (shape === 'chat' || shape === 'completions') {
      if (connTextHasOutput(j.output_text)) return true;
      if (!Array.isArray(j.choices) || !j.choices.length) return false;
      if (j.choices.some(connChoiceHasOutput)) return true;
      return connUsageOutputTokens(j) > 0 && j.choices.some(function (c) {
        return c && typeof c.finish_reason === 'string' && c.finish_reason.length > 0 && !connSafetyBlocked(c);
      });
    }
    if (shape === 'messages') return connMessagesHasOutput(j);
    if (shape === 'gemini') return connGeminiHasOutput(j);
    return false;
  }
  function connSseParse200(shape, body) {
    var txt = String(body || '');
    if (!txt) return { ok: false, connected: false, hasContent: false, completed: false };
    var blocks = txt.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split(/\n\n+/);
    var connected = false, hasContent = false, completed = false, sawChatChunk = false, errChunk = '', respModel = null, safety = false;
    for (var bi = 0; bi < blocks.length; bi++) {
      var blk = blocks[bi]; if (!blk || !blk.trim()) continue;
      var blines = blk.split('\n'), evName = '', dataParts = [];
      for (var li = 0; li < blines.length; li++) {
        var ln = blines[li], tr = ln.trim();
        if (!tr || tr.charAt(0) === ':') continue;
        if (tr.indexOf('event:') === 0) evName = tr.slice(6).trim().toLowerCase();
        else if (tr.indexOf('data:') === 0) { var v = ln.slice(ln.indexOf('data:') + 5); if (v.charAt(0) === ' ') v = v.slice(1); dataParts.push(v); }
      }
      if (evName === 'ping') continue;
      var payload = dataParts.join('\n').trim();
      if (evName === 'error' || evName === 'response.failed' || evName === 'response.incomplete') { errChunk = payload || JSON.stringify({ error: { message: evName } }); continue; }
      if (!payload) continue;
      if (payload === '[DONE]') { if ((shape === 'chat' || shape === 'completions') && (sawChatChunk || hasContent)) completed = true; continue; }
      try {
        var j = JSON.parse(payload); if (!j || typeof j !== 'object') continue;
        var jt = typeof j.type === 'string' ? j.type.toLowerCase() : '';
        if (connSafetyBlocked(j)) safety = true;
        if (jt === 'ping') continue; if (connJsonIsError(j)) { if (!errChunk) errChunk = payload; continue; }
        if (connIsCatalogPayload(j)) continue; if (!respModel) respModel = connExtractRespModel(j);
        if (connIsProgressOnlyEvent(j, evName)) { connected = true; continue; }
        if (shape === 'responses') {
          if (connResponsesHasOutput(j)) { connected = true; hasContent = true; }
          if (evName === 'response.completed' || evName === 'response.done' || jt === 'response.completed' || jt === 'response.done' || (j.response && j.response.status === 'completed') || j.status === 'completed') {
            connected = true;
            if (hasContent || connResponsesHasOutput(j)) completed = true;
          } else if ((jt.indexOf('response.output_text.') === 0 || jt.indexOf('response.reasoning') === 0) && connTextHasOutput(j.delta)) { connected = true; hasContent = true; }
          else if (jt.indexOf('response.function_call') === 0) { connected = true; hasContent = true; }
        } else if (shape === 'chat' || shape === 'completions') {
          if (Array.isArray(j.choices)) { connected = true; sawChatChunk = true; for (var ci = 0; ci < j.choices.length; ci++) { var ch = j.choices[ci]; if (connChoiceHasOutput(ch)) hasContent = true; if (hasContent && ch && typeof ch.finish_reason === 'string' && ch.finish_reason.length > 0 && !connSafetyBlocked(ch)) completed = true; } if (connUsageOutputTokens(j) > 0 && j.choices.some(function (c2) { return c2 && c2.finish_reason && !connSafetyBlocked(c2); })) { hasContent = true; completed = true; } }
          else if (connTextHasOutput(j.output_text)) { connected = true; hasContent = true; }
        } else if (shape === 'messages') {
          if (connMessagesHasOutput(j)) { connected = true; hasContent = true; }
          if (evName === 'message_stop' || jt === 'message_stop') { connected = true; if (hasContent) completed = true; }
        } else if (shape === 'gemini') {
          if (connGeminiHasOutput(j)) { connected = true; hasContent = true; }
          if (Array.isArray(j.candidates) && j.candidates.some(function (c) { return c && c.finishReason && !connSafetyBlocked(c); })) {
            connected = true;
            if (hasContent || connUsageOutputTokens(j) > 0) { hasContent = true; completed = true; }
          }
        }
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('05:759', e); }
    }
    if (safety && !hasContent) return { ok: false, safetyBlocked: true, connected: connected, hasContent: false, completed: false };
    if (errChunk) return { ok: false, errBody: errChunk, connected: connected, hasContent: hasContent, completed: false };
    if (hasContent && completed) return { ok: true, respModel: respModel, connected: true, hasContent: hasContent, completed: completed };
    if (hasContent) return { ok: false, unconfirmed: true, sseIncompleteUnconfirmed: true, respModel: respModel, connected: true, hasContent: hasContent, completed: false, reason: '流式未见完成标记，未确认生成完整' };
    if (connected) return { ok: false, unconfirmed: true, connected: true, hasContent: false, completed: false, reason: '仅收到创建事件，未确认生成' };
    return { ok: false, connected: false, hasContent: false, completed: false };
  }
  /* v4.0.27：识别“本站仅支持流式请求（stream: true）”类报错 */
  function connNeedsStream(status, body) {
    if (status !== 400 && status !== 401 && status !== 403 && status !== 406 && status !== 422 && status !== 500) return false;
    var b = String(body || '');
    if (!b) return false;
    var hay = b;
    var bTrim0 = String(b || '').trim();
    if (bTrim0 && (bTrim0.charAt(0) === '{' || bTrim0.charAt(0) === '[')) try {
      var j = JSON.parse(bTrim0);
      if (j) {
        var e = (j.error && typeof j.error === 'object') ? j.error : {};
        var parts = [e.code, e.type, e.message, j.code, j.type, j.message]
          .filter(function (x) { return typeof x === 'string'; });
        if (parts.length) hay = parts.join(' ');
      }
    } catch (err) { typeof diagSwallow === 'function' && diagSwallow('05:782', err); }
    /* 否定句不误判：不支持流式/禁止流式/streaming not supported
       不是 needsStream；不支持非流式才是 */
    var negStream = /(?:不支持|禁止|不要|勿|不允许|禁用)[^\n]{0,8}流式(?!.*非流式)|stream(?:ing)?\s+(?:is\s+)?(?:not\s+supported|unsupported|disabled|forbidden)|stream\s+must\s+be\s+(?:set\s+to\s+)?false|do\s+not\s+(?:use|enable)\s+stream/i.test(hay)
      && !/不支持非流式|non[- ]?stream(?:ing)?\s+(?:is\s+)?not\s+supported/i.test(hay);
    if (negStream) return false;
    return /只支持流式|仅支持流式|必须[^\n]{0,12}流式|流式请求|流式输出|开启流式|请使用流式|不支持非流式|stream["']?\s*[:=]\s*true|stream\s+must\s+be\s+(?:set\s+to\s+)?true|must\s+(?:be\s+)?(?:set\s+to\s+)?stream|only\s+support(?:s|ed)?\s+stream|streaming\s+(?:is\s+)?required|require(?:s|d)?\s+stream|non[- ]?stream(?:ing)?\s+(?:is\s+)?not\s+supported|unsupported[^\n]{0,30}stream\s*[:=]\s*false/i.test(hay);
  }
  /* v4.0.27 S4：识别参数形态差异报错，支持参数名与最小额度下限正交叠加 */
  function connRequiresTools(status, body) {
    if (status !== 400 && status !== 422 && status !== 403) return false;
    var s = String(body || '');
    if (!s) return false;
    return /(?:仅支持|只支持|需要|必须)[^\n]{0,30}(?:工具调用|带工具|编程\s*agent|tool[s_\s-]*(?:call|use)|function\s*call)|不支持[^\n]{0,24}(?:纯聊天|无工具|不带工具)|(?:pure\s*chat|chat[-_ ]?only|without\s*tools?)[^\n]{0,30}(?:not\s*(?:supported|allowed)|forbidden|rejected)|\btools?\b[^\n]{0,30}(?:required|must\s*(?:be\s*provided|not\s*be\s*empty)|cannot\s*be\s*empty)/i.test(s);
  }
  function connParamFixHint(status, body, shape) {
    if (status !== 400 && status !== 422 && status !== 403) return null;
    var b = String(body || '');
    if (!b) return null;
    var hay = b;
    var bTrim0 = String(b || '').trim();
    if (bTrim0 && (bTrim0.charAt(0) === '{' || bTrim0.charAt(0) === '[')) try {
      var j = JSON.parse(bTrim0);
      if (j) {
        var e = (j.error && typeof j.error === 'object') ? j.error : {};
        var parts = [e.code, e.type, e.message, e.param, j.code, j.type, j.message]
          .filter(function (x) { return typeof x === 'string'; });
        if (parts.length) hay = parts.join(' ');
      }
    } catch (err) { typeof diagSwallow === 'function' && diagSwallow('05:799', err); }
    var minM = hay.match(/(?:max_(?:output_|completion_)?tokens)[^\n]{0,45}(?:at least|minimum|greater than|>=|must be >=?|不能小于|至少)\s*(\d+)/i);
    if (minM || /(?:max_(?:output_|completion_)?tokens)[^\n]{0,45}(?:at least|minimum|greater than|>=|too small|不能小于|至少)/i.test(hay)) {
      var reqMin = minM ? Math.max(32, Math.min(256, parseInt(minM[1], 10) || 32)) : 32;
      return 'min_max_tokens:' + reqMin;
    }
    if (/max_completion_tokens/i.test(hay)) return 'max_completion_tokens';
    if (shape === 'responses' && (/instructions[^\n]{0,35}(?:required|missing|must|empty|cannot be empty)|missing[^\n]{0,30}instructions|\bstore\b[^\n]{0,35}(?:must be false|false|not supported|unsupported)/i.test(hay))) {
      return 'codex_instructions';
    }
    if (connRequiresTools(status, hay)) {
      return 'require_tools';
    }
    if (status === 403) return null;
    if (/anthropic-beta|x-stainless|openai-beta|invalid[_ ]?beta|unsupported[_ ]?beta|beta[^\n]{0,25}(?:not supported|invalid|unknown)/i.test(hay)) {
      return 'no_beta';
    }
    if (/(?:unsupported|unknown|unrecognized|invalid|not allowed|not supported)[^\n]{0,40}max_(?:output_)?tokens|max_(?:output_)?tokens[^\n]{0,40}(?:not supported|unsupported|unknown|not allowed)/i.test(hay)) {
      return 'no_max_tokens';
    }
    return null;
  }
  function mergeProbeCompat(curCompat, fixToken) {
    if (!fixToken) return curCompat || null;
    var list = curCompat ? String(curCompat).split(',').filter(Boolean) : [];
    if (fixToken.indexOf('min_max_tokens:') === 0) {
      list = list.filter(function (x) { return x.indexOf('min_max_tokens') !== 0 && x !== 'no_max_tokens'; });
      list.push(fixToken);
    } else if (fixToken === 'no_max_tokens') {
      list = list.filter(function (x) { return x.indexOf('min_max_tokens') !== 0 && x !== 'max_completion_tokens'; });
      if (list.indexOf('no_max_tokens') < 0) list.push('no_max_tokens');
    } else if (list.indexOf(fixToken) < 0) {
      list.push(fixToken);
    }
    return list.join(',') || null;
  }
  function parseProbeCompat(compatStr) {
    var out = { maxCompletion: false, noMaxTokens: false, minTokens: 0, codexInstructions: false, bearerAuth: false, noBeta: false, oneToken: false, ccBilling: false, requireTools: false };
    if (!compatStr) return out;
    String(compatStr).split(',').forEach(function (tok) {
      if (tok === 'max_completion_tokens') out.maxCompletion = true;
      else if (tok === 'no_max_tokens') out.noMaxTokens = true;
      else if (tok === 'codex_instructions') out.codexInstructions = true;
      else if (tok === 'bearer_auth') out.bearerAuth = true;
      else if (tok === 'no_beta') out.noBeta = true;
      else if (tok === 'one_token') out.oneToken = true;
      else if (tok === 'cc_billing') out.ccBilling = true;
      else if (tok === 'require_tools') out.requireTools = true;
      else if (tok === 'min_max_tokens') out.minTokens = Math.max(out.minTokens, 32);
      else if (tok.indexOf('min_max_tokens:') === 0) out.minTokens = Math.max(out.minTokens, parseInt(tok.slice(15), 10) || 32);
    });
    return out;
  }
  /* 200 形状全不认时的回包摘要：压空白取前约 80 字，写进结果
     行与 connLog，下次用户截图即可自诊断是哪种没见过的回包 */
  /* v4.0.81：HTML 回包＝打到网站页面（SPA），不是 API——多半
     base 多/少 /v1 或路径拼错。识别后走 base 变体重打，结论行
     绝不塞 HTML 原文 */
  function connIsHtmlBody(body) {
    var t = String(body || '').slice(0, 512).trim().toLowerCase();
    return t.indexOf('<!doctype html') === 0 || t.indexOf('<html') === 0
      || (t.indexOf('<head') >= 0 && t.indexOf('<meta') >= 0 && t.charAt(0) === '<');
  }
  function connIsUpstreamUnavailable(status, body) {
    if (status !== 502 && status !== 503 && status !== 504) return false;
    /* 503 不吞身份/密钥/权限/模型判定：带明确信号时按信号分类，
       身份被拒才有机会升档 UA，而不是整站报暂时不可用 */
    if (connClientBlocked(body) || connIdentityBlocked(status, body)) return false;
    if (connModelMissing(body)) return false;
    if (/invalid[_ ]?(api[_ ]?)?key|invalid[_ ]?token|密钥|令牌/i.test(String(body || ''))) return false;
    return /temporarily unavailable|service unavailable|no available (?:accounts|channels|providers)|upstream.*(?:unavailable|overloaded)|池子?空|暂无可用|服务暂时不可用/i.test(String(body || ''))
      || status === 503;
  }
  function connDigest(text) {
    if (connIsHtmlBody(text)) return '回包是网页，不是接口';
    var t = String(text || '').replace(/\s+/g, ' ').trim();
    return t ? '回包：' + t.slice(0, 80) : '回包为空';
  }
  /* 「端点已停用/不存在」类错误才配换形状重试：错误码 *_disabled、
     停用文案、或对该端点的 Invalid URL（404 路由不存在）。
     v2.5.2 放宽为信号组（freegg 定点，主 Agent 2026-12-06 实测：
     POST /v1/chat/completions 回 410、error.type=endpoint_retired、
     code=endpoint_gone、原话明说只供 Responses API——旧识别只认
     *_disabled 类标记、没触发换形、白落一个不带码的接口异常）：
     HTTP 410 本身即信号；或 error 的 code/type/message（不分大小
     写）命中 endpoint_gone / endpoint_retired / retired / no longer
     available / exclusively serves … responses api / use
     /v1/responses 任一。字段优先：能解析出 error 字段就只在字段
     里找（精度高），解析不出才退回整包文本 */
  function connShapeDead(status, body) {
    var b = body || '';
    if (connModelMissing(b)) return false; /* 模型级不吞成端点死 */
    if (status === 410 || status === 501) return true;
    /* v2.5.2 多端点矩阵：405（方法/端点不允许）与 404（路由不存在）
       都是端点级信号——404 唯一例外是回包明说模型不存在（那是
       模型级问题、归顺延管），故以 !connModelMissing 作护栏 */
    if (status === 405) return true;
    if (status === 404 && !connModelMissing(b)) return true;
    if (/_disabled/i.test(b)) return true;
    if (/已停用|改用\s*\/v1\/|请使用[^\n]{0,20}(?:\/v1\/|\/v1beta\/|responses|messages|gemini)/i.test(b)) return true;
    var hay = b;
    var bTrim0 = String(b || '').trim();
    if (bTrim0 && (bTrim0.charAt(0) === '{' || bTrim0.charAt(0) === '[')) try {
      var j = JSON.parse(bTrim0);
      if (j) {
        var e = (j.error && typeof j.error === 'object') ? j.error : {};
        var parts = [e.code, e.type, e.message, j.code, j.type, j.message]
          .filter(function (x) { return typeof x === 'string'; });
        if (parts.length) hay = parts.join(' ');
      }
    } catch (err) { typeof diagSwallow === 'function' && diagSwallow('05:902', err); }
    if (/endpoint_gone|endpoint_retired|chat_completions_disabled/i.test(hay)) return true;
    if (/retired|not implemented/i.test(hay)) return true;
    if (/no longer available|route not found|invalid (?:url|endpoint|path)/i.test(hay)) return true;
    if (/exclusively serves|unsupported (?:endpoint|protocol|api)|not supported (?:on|by) this endpoint/i.test(hay)) return true;
    if (/use \/v1\/(?:responses|messages|chat\/completions|completions)/i.test(hay)) return true;
    if (/only supports? (?:responses|messages|chat|gemini)/i.test(hay)) return true;
    /* v4.0.80：分组不允许某端点（keyrou「This group does not
       allow /v1/messages…」）是端点级 dead——换端点继续，绝不
       能当密钥权限不足成为最终结论。必须带路径才算，防误伤
       真正的模型/分组权限拒绝 */
    if (/(?:does not allow|not allowed|not permitted|is forbidden)[^\n]{0,60}\/(?:v1|v1beta|claude|gemini|backend-api)\//i.test(hay)) return true;
    if (/\/(?:v1\/(?:messages|responses|chat\/completions|completions)|v1beta\/)[^\n]{0,40}(?:not allowed|does not allow|disabled|unsupported)/i.test(hay)) return true;
    return false;
  }
  function connModelMissing(body) {
    return /model_not_found|no such model|model[^\n]{0,40}(?:not found|does not exist|not available|unavailable|disabled|retired|deprecated|not enabled)|unknown model|invalid model|deployment[^\n]{0,20}not found|no available channel[^\n]{0,30}model|模型(?:不存在|不可用|已下线|已停用|未开通)|无可用渠道/i.test(body || '');
  }
  function modelLevelRateLimit(status, body) {
    if (status !== 429 && status !== 503) return false;
    return /model|channel|deployment|模型|渠道/i.test(String(body || ''));
  }
  /* v2.5.1：接口异常类结论把站方回包里的错误原话带出来（error.message
     / error 字符串 / 顶层 message，取到哪个算哪个），截到约 40 字拼在
     状态后——「接口异常 503」 alone 分不清是池子空了还是别的问题，
     原话（如 No available accounts）一带就明白。拿不到原话就不拼，
     维持原结论，不许编 */
  function connErrMsg(body, maxLen) {
    if (!body) return '';
    var limit = maxLen || 120;
    var msg = '';
    var bTrim1 = String(body || '').trim();
    if (bTrim1 && (bTrim1.charAt(0) === '{' || bTrim1.charAt(0) === '[')) try {
      var j = JSON.parse(bTrim1);
      if (Array.isArray(j) && j.length) j = j[0];
      if (j && typeof j === 'object') {
        if (typeof j.error === 'string' && j.error.trim()) msg = j.error;
        else if (j.error && typeof j.error === 'object') {
          msg = j.error.message || j.error.detail || j.error.msg || j.error.reason || j.error.code || j.error.type || '';
          if (typeof msg !== 'string') msg = '';
        }
        if (!msg && typeof j.detail === 'string' && j.detail.trim()) msg = j.detail;
        else if (!msg && j.detail && typeof j.detail === 'object') {
          if (Array.isArray(j.detail) && j.detail[0]) msg = j.detail[0].msg || j.detail[0].message || '';
          else msg = j.detail.message || j.detail.msg || '';
        }
        if (!msg && typeof j.message === 'string' && j.message.trim()) msg = j.message;
        if (!msg && typeof j.msg === 'string' && j.msg.trim()) msg = j.msg;
        if (!msg && typeof j.reason === 'string' && j.reason.trim()) msg = j.reason;
        if (!msg && Array.isArray(j.errors) && j.errors.length) {
          var e0 = j.errors[0];
          msg = typeof e0 === 'string' ? e0 : ((e0 && (e0.message || e0.msg || e0.detail)) || '');
        }
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('05:951', e); }
    if (!msg && !connIsHtmlBody(body)) {
      var rawPlain = String(body || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (rawPlain && rawPlain.charAt(0) !== '{' && rawPlain.charAt(0) !== '[') msg = rawPlain;
    }
    msg = String(msg || '').replace(/\s+/g, ' ').trim();
    if (msg.length > limit) msg = msg.slice(0, limit).replace(/\s+$/, '') + '…';
    return msg;
  }
  function connWithUpMsg(prefix, status, body) {
    var um = connErrMsg(body, 120);
    var stPart = (status && prefix.indexOf(String(status)) < 0) ? (' ' + status) : '';
    return prefix + stPart + (um ? (' · ' + um) : '');
  }
  function connNetFailText(res, err) {
    var msg = String((res && res.error) || (err && (err.message || err)) || '').replace(/\s+/g, ' ').trim();
    var shortMsg = msg.length > 80 ? (msg.slice(0, 80).replace(/\s+$/, '') + '…') : msg;
    var tail = shortMsg ? (' · ' + shortMsg) : '';
    if ((res && res.dnsFail) || /DNS_FAIL|UnknownHostException/i.test(msg)) return '不通 · 域名解析失败' + tail;
    if (/timeout|timed?\s*out|SocketTimeoutException|超时/i.test(msg)) return '不通 · 模型响应超时' + tail;
    return '不通 · 连接中断/网络不通' + tail;
  }
  function connApiErrText(status, body) {
    if (connIsHtmlBody(body)) return '不通 · 接口路径不对 · 回包是网页，不是接口';
    if (connIsUpstreamUnavailable(status, body)) {
      var um = connErrMsg(body);
      return '不通 · 站方暂时不可用' + (status ? ' ' + status : '') + (um ? ' · ' + um : '');
    }
    var m = connErrMsg(body);
    return '不通 · 接口异常' + (status ? ' ' + status : '') + (m ? ' · ' + m : '');
  }
  /* ---------- v2.5.2 多端点矩阵（最终清单，主 Agent 裁定） ----------
     端点备齐五类（GitHub 源码级证据，覆盖 new-api/sub2api/
     one-api/one-hub/done-hub/Veloera 六家）：
       chat        POST /v1/chat/completions（Bearer）——六家全覆盖
       responses   POST /v1/responses（Bearer，四式方言）——除
                   one-api 外五家
       messages    POST /v1/messages（x-api-key＋anthropic-version、
                   体 {model, max_tokens:1, messages}）——new-api/
                   sub2api/Veloera 原生
       gemini      POST /v1beta/models/{model}:generateContent
                   （Gemini 原生形，Bearer 与 x-goog-api-key 双头
                   齐发）——new-api/sub2api 原生
       completions POST /v1/completions（Bearer，{model, prompt,
                   max_tokens:1}）——老站兜底末位，只打一枪
     路径变体（同式异路径，仅当正路回 dead 类信号时才试，不许
     每轮全打）：
       messages → /claude/v1/messages（OneHub/DoneHub 的 Claude 入口）
       gemini   → /gemini/v1beta/models/{model}:generateContent
       responses → /responses、/backend-api/codex/responses
                   （仅 Sub2 家、基地址填站点根时）
     明确不纳入：embeddings/images/audio/rerank/moderations/
     realtime/count_tokens 等非文本生成或覆盖不稳的端点。
     搜索纪律（防组合爆炸）：端点/方言/路径变体的搜索只用首个
     模型；决出胜出组合（端点＋方言＋路径，记 probeShape/
     probeDialect/probePath 按站持久化）后，模型不可用才在胜出
     端点内顺延（≤3 个模型）；全灭最坏十余枪、稳态一枪。鉴权
     被拒全局立即停、UA 轮换与端点矩阵正交 */
  function probeRootBase(st) {
    /* 变体路径与 Gemini 原生路径都挂在站点根下：把接口基地址
       尾的 /v1 剥掉作根（默认 apiBase 恒以 /v1 结尾；自定义基
       地址不以 /v1 结尾时原样作根，尽力而为） */
    return effApiBase(st).replace(/\/v1$/, '');
  }
  function probeUrl(st, ep, path, model, streamMode) {
    var base = effApiBase(st);
    var u;
    if (path) {
      u = probeRootBase(st) + path.replace('{model}', encodeURIComponent(model));
    } else {
      switch (ep) {
        case 'chat': u = base + '/chat/completions'; break;
        case 'responses': u = base + '/responses'; break;
        case 'messages': u = base + '/messages'; break;
        case 'gemini': u = probeRootBase(st) + '/v1beta/models/' +
          encodeURIComponent(model) + ':generateContent'; break;
        case 'completions': u = base + '/completions'; break;
        default: u = base;
      }
    }
    if (ep === 'gemini' && streamMode && u.indexOf(':generateContent') >= 0) {
      u = u.replace(':generateContent', ':streamGenerateContent?alt=sse');
    }
    return u;
  }
  function probePathVariants(st, ep) {
    if (ep === 'messages') return ['/claude/v1/messages'];
    if (ep === 'gemini') return ['/gemini/v1beta/models/{model}:generateContent'];
    if (ep === 'responses' && stationFamily(st) === 'sub2') {
      return ['/responses', '/backend-api/codex/responses'];
    }
    return [];
  }
  /* 本端点要试的路径顺序：同端点的胜出路径（probePath）排最前
     （下次直打胜出组合），再正路、再其余变体；opts.pathLock 时
     只打锁定路径（阶段二端点内顺延用）。变体与正路同 URL 的
     去掉（基地址没带 /v1 后缀时 /responses 变体会与正路重合） */
  function probePathOrder(st, ep, opts) {
    opts = opts || {};
    if (opts.pathLock !== undefined) return [opts.pathLock];
    var list = [null].concat(probePathVariants(st, ep));
    var slotP = getStationProbeSlot(st, '');
    var want = (slotP && slotP.shape === ep) ? slotP.path : ((probeSharedAllowed(st) && st.probeShape === ep) ? st.probePath : null);
    if (want) {
      var ix = list.indexOf(want);
      if (ix > 0) { list.splice(ix, 1); list.unshift(want); }
      else if (ix < 0) list.unshift(want);
    }
    var main = probeUrl(st, ep, null, 'M');
    return list.filter(function (p) {
      return !p || probeUrl(st, ep, p, 'M') !== main;
    });
  }
  function probeFamilySlotKey(model) {
    var m = String(model || '').toLowerCase();
    if (/(^|[\/:_])claude/.test(m)) return 'claude';
    if (/(^|[\/:_])gemini/.test(m)) return 'gemini';
    if (/codex|(^|[\/:_])(o1|o3|o4|gpt-5|gpt-6)/.test(m)) return 'codex';
    return 'openai';
  }
  function getStationProbeSlot(st, model) {
    var fk = probeFamilySlotKey(model);
    var acctSlot = probeAcctCombo(st, fk);
    if (acctSlot) return acctSlot;
    if (probeMultiAcct(st)) {
      /* 多账号无本账号组合时不继承共享组合，防串账号 */
      return { shape: null, dialect: 0, path: null, stream: false, compat: null, ua: null };
    }
    if (st && st.probeCache && st.probeCache[fk]) return st.probeCache[fk];
    return {
      shape: st && st.probeShape || null,
      dialect: st && st.probeDialect || 0,
      path: st && st.probePath || null,
      stream: !!(st && st.probeStream),
      compat: st && st.probeCompat || null,
      ua: st && st.probeUa || null
    };
  }
  function probeDialectOrder(st, opts, model) {
    opts = opts || {};
    var slot = getStationProbeSlot(st, model);
    var order = [];
    var w = (opts.dialectFirst >= 1 && opts.dialectFirst <= 5)
      ? opts.dialectFirst : (slot && slot.shape === 'responses' ? slot.dialect : (probeSharedAllowed(st) ? st.probeDialect : 0));
    if (w >= 1 && w <= 5) order.push(w);
    [5, 3, 1, 2, 4].forEach(function (d) {
      if (order.indexOf(d) < 0) order.push(d);
    });
    return order;
  }
  /* 一个端点在当前 UA 下的完整试探：路径变体 ×（responses 时）
     方言矩阵。返回 { r, path, dialect }：r 为定案结论或最后一
     次的真实回包，path/dialect 为产出该结论的组合（连通时即
     胜出组合，由 probeStation 一并持久化）。换路径只认 dead
     （端点/路径不支持类信号）；换方言只认「接口异常类＋4xx 且
     非 dead」。方言矩阵（responses 专用，单一形状赌不起——星驰
     吃朴素体、omniai 认 canonical 严格体）：
       1 朴素串 {model, input:'ping'}（无多余字段）
       2 串内容项 {model, input:[{role, content:'ping'}], stream:false}
       3 canonical 严格体（v2.5.1：type:'message'＋input_text 分片、
         无 max_output_tokens）
       4 旧宽松体（v2.5.0：无 type 项＋max_output_tokens） */
  function probeIsAborted(cred) {
    if (!cred) return false;
    if (cred._abort && cred._abort.stopped) return true;
    if (cred._deadlineAt && Date.now() > cred._deadlineAt) return true;
    return false;
  }
  function probeAbortText(cred) { return probeIsTimedOut(cred) ? '测通超时（慢站未在时限内回应）' : '已停止'; }
  function probeIsTimedOut(cred) {
    return !!(cred && cred._deadlineAt && Date.now() > cred._deadlineAt && !(cred._abort && cred._abort.stopped));
  }
  /* v4.0.80 结论排名（跨端点共用）：permDenied 压到最低档——
     它经常是次要端点（messages/gemini）被分组挡的误标，绝不
     能盖过 chat/responses 的真实结果；dead 只比 needsStream
     高一档，全端点 dead 时结论落接口异常而非权限不足。
     主端点（chat/responses）结果额外 +5，同档优先主端点 */
  function probeVerdictRank(rr, ep) {
    if (!rr) return -1;
    var base;
    if (rr.ok) base = 100;
    else if (rr.accountBanned || rr.keyRejected || rr.modelMissing || rr.rateLimited || rr.upstreamUnavailable) base = 92;
    else if (rr.blocked || (rr.identity && !rr.identityGeneric)) base = 80;
    else if (rr.apiErr && !rr.needsStream && !rr.dead) base = 70;
    else if (rr.identityGeneric) base = 40;
    else if (rr.unconfirmed || rr.digest) base = 35;
    else if (rr.permDenied) base = 25;
    else if (rr.dead) base = 22;
    else if (rr.needsStream) base = 20;
    else if (rr.netFail) base = 10;
    else base = 15;
    if (ep === 'chat' || ep === 'responses') base += 5;
    return base;
  }
  async function probeEndpointAdaptive(st, cred, model, ep, tier2, dialect, path, initStream, initCompat) {
    var curStream = (ep === 'responses' && dialect === 5) ? true : (!!initStream || !!(cred && cred._budget && cred._budget._streamOnly));
    var curCompat = (ep === 'responses' && dialect === 5) ? mergeProbeCompat(initCompat, 'codex_instructions') : (initCompat || null);
    var triedStream = curStream, triedNonStream = !curStream, triedCompat = {};
    /* v4.0.74 只支持流式修复：needsStream 是站方明示的硬约束，见过
       就记 streamOnly——之后禁止非流式回退，且必须真打一枪
       stream:true（哪怕此前流式已试过：推理模型/responses 默认
       流式起手，首枪因别的 4xx 回退非流式撞 needsStream 时，
       旧逻辑因 triedStream 已置位不再重试流式，结论停在
       「请开启流式输出」误报）
       v4.0.79 通用自适应（用户定：做成自动的，不能每家站改一次）：
       不依赖文案识别——非终局失败自动翻模式补一枪（非流式→流式、
       流式→非流式），每端点每模式最多一枪通用兜底，forceBudget
       保底；终局类（密钥真拒绝/模型不存在/限流/网络不通/明确身份
       被拒）不重试，省额度且结论不被稀释。通用 403（无明确身份
       文案、只是兜底标 identity）与权限误标不算终局，照样翻模式 */
    var streamOnly = false, streamRetriedAfterNeeds = false, genericFlipDone = false;
    var attempts = [];
    function noteAttempt(rr, wasStream) { if (rr) attempts.push({ r: rr, stream: !!wasStream }); }
    function isTerminal(rr) {
      if (!rr || rr.ok || rr.aborted || rr.budgetOut || rr.rateLimited || rr.modelMissing || rr.netFail || rr.blocked || rr.dead) return true;
      if (rr.keyRejected || (rr.text && rr.text.indexOf('密钥被拒') >= 0)) return true;
      if (rr.identity && !rr.identityGeneric) return true;
      return false;
    }
    function flipCandidate(rr) {
      if (rr.needsStream || rr.permDenied || rr.identityGeneric) return true;
      var stt = Number(rr.status || 0);
      if ([400, 401, 403, 404, 405, 422, 500].indexOf(stt) >= 0) return true;
      if (rr.apiErr && stt >= 400) return true;
      if (rr.digest || rr.unconfirmed) return true;
      return false;
    }
    function attemptRank(rr) { return probeVerdictRank(rr, ep); }
    if (curCompat) triedCompat[curCompat] = true;
    if (probeIsAborted(cred)) return { r: { ok: false, aborted: true, text: probeAbortText(cred) }, stream: curStream, compat: curCompat };
    var r = await probeOnceAttempt(st, cred, model, ep, tier2, dialect, path, { stream: curStream, compat: curCompat });
    noteAttempt(r, curStream);
    for (var retry = 0; retry < 6; retry++) {
      if (probeIsAborted(cred)) return { r: { ok: false, aborted: true, text: probeAbortText(cred) }, stream: curStream, compat: curCompat };
      if (isTerminal(r)) break;
      if (r.needsStream) { streamOnly = true; if (cred && cred._budget) cred._budget._streamOnly = true; }
      /* 站方明示只支持流式：必须真打流式一枪（forceBudget 保底） */
      if (r.needsStream && !curStream && !streamRetriedAfterNeeds) {
        streamRetriedAfterNeeds = true;
        curStream = true;
        triedStream = true;
        if (ep === 'responses') curCompat = mergeProbeCompat(curCompat, 'codex_instructions');
        r = await probeOnceAttempt(st, cred, model, ep, tier2, dialect, path, { stream: true, compat: curCompat });
        noteAttempt(r, true);
        continue;
      }
      /* 参数形态差异：同模式先修参数（定向修复优先于翻模式） */
      if (r.paramFix) {
        var nextCompat = mergeProbeCompat(curCompat, r.paramFix);
        if (nextCompat && nextCompat !== curCompat && !triedCompat[nextCompat]) {
          curCompat = nextCompat;
          triedCompat[curCompat] = true;
          r = await probeOnceAttempt(st, cred, model, ep, tier2, dialect, path, { stream: curStream, compat: curCompat });
          noteAttempt(r, curStream);
          continue;
        }
      }
      /* messages 鉴权头形态：同模式先翻 Bearer（定向修复优先） */
      if (ep === 'messages' && (r.status === 401 || r.status === 403) && !r.keyRejected && !r.permDenied && !(r.text && r.text.indexOf('密钥被拒') >= 0)) {
        var nextB = mergeProbeCompat(curCompat, 'bearer_auth');
        if (nextB && nextB !== curCompat && !triedCompat[nextB]) {
          curCompat = nextB;
          triedCompat[curCompat] = true;
          r = await probeOnceAttempt(st, cred, model, ep, tier2, dialect, path, { stream: curStream, compat: curCompat });
          noteAttempt(r, curStream);
          continue;
        }
      }
      /* 通用兜底：翻模式补一枪，不看文案。每端点（方言/路径/身份）
         每目标模式最多一枪——记录挂在共享预算对象上，UA 升档克隆
         cred 时不重复烧；forceBudget 全程保底一枪，预算已尽且保底
         已用则不再硬打 */
      var targetStream = !curStream;
      var targetTried = targetStream ? triedStream : triedNonStream;
      if (!genericFlipDone && !targetTried && flipCandidate(r)
          && (ep === 'chat' || ep === 'responses' || ep === 'messages' || ep === 'gemini')
          && !((streamOnly || (cred && cred._budget && cred._budget._streamOnly)) && !targetStream)
          && !(ep === 'responses' && dialect === 5 && !targetStream)) {
        var budget = cred && cred._budget;
        var flipKey = ep + '|' + dialect + '|' + path + '|' + (targetStream ? 's' : 'n') + '|' + ((cred && cred._probeUa) || '');
        if (budget) {
          if (!budget._genericFlipKeys) budget._genericFlipKeys = {};
          if (budget._genericFlipKeys[flipKey]) break;
          if (budget.left <= 0) break; /* 硬顶内翻模式，不穿顶 */
        }
        genericFlipDone = true;
        if (budget) budget._genericFlipKeys[flipKey] = true;
        curStream = targetStream;
        if (targetStream) {
          triedStream = true;
          if (ep === 'responses') curCompat = mergeProbeCompat(curCompat, 'codex_instructions');
        } else {
          triedNonStream = true;
        }
        r = await probeOnceAttempt(st, cred, model, ep, tier2, dialect, path, { stream: curStream, compat: curCompat });
        noteAttempt(r, curStream);
        continue;
      }
      break;
    }
    /* 结论取信息量最大的一枪：成功枪优先；都失败优先真实错误，
       不让 needsStream/权限误标/通用 403 盖住真因。dead/identity/
       blocked 控制标记合并保留，供上层换路径/升档 UA 继续 */
    var best = null;
    attempts.forEach(function (a) { if (!best || attemptRank(a.r) > attemptRank(best.r)) best = a; });
    if (best && best.r !== r) {
      var merged = Object.assign({}, best.r);
      attempts.forEach(function (a) {
        if (a.r.dead) merged.dead = true;
        if (a.r.identity) merged.identity = true;
        if (a.r.blocked) merged.blocked = true;
        if (a.r.needsStream) merged.needsStream = true;
        if (a.r.budgetOut) merged.budgetOut = true;
      });
      r = merged;
      curStream = best.stream;
    }
    /* 流式枪已照打仍回 needsStream：文案换成真实结论，不再报
       「请开启流式输出」；needsStream 标记保留供落 streamOnly 记忆 */
    if (r && r.needsStream && (streamRetriedAfterNeeds || triedStream) && attemptRank(r) <= 25) {
      r = Object.assign({}, r, { text: (r.text && r.text.indexOf('·') !== r.text.lastIndexOf('·')) ? (r.text + '（流式仍被拒）') : ('不通 · 接口异常 ' + (r.status || 400) + ' · 流式请求仍被拒') });
    }
    return { r: r, stream: curStream, compat: curCompat, streamOnly: streamOnly };
  }
  async function probeEndpointTry(st, cred, model, ep, tier2, opts) {
    var paths = probePathOrder(st, ep, opts);
    var slot = getStationProbeSlot(st, model);
    var sameEp = slot && slot.shape === ep;
    var defaultStream = (ep === 'responses' || ep === 'messages' || (typeof isReasoningLikeModel === 'function' && isReasoningLikeModel(model)));
    var initStream = (opts && opts.streamLock !== undefined) ? !!opts.streamLock : (((slot && slot.streamOnly) || (cred && cred._budget && cred._budget._streamOnly)) ? true : (sameEp ? !!slot.stream : defaultStream));
    var initCompat = (opts && opts.compatLock !== undefined) ? opts.compatLock : (sameEp ? (slot.compat || null) : null);
    var last = null, lastPath = paths[0], lastDialect = 0, lastStream = initStream, lastCompat = initCompat;
    for (var pi = 0; pi < paths.length; pi++) {
      if (probeIsAborted(cred)) return { r: { ok: false, aborted: true, text: probeAbortText(cred) }, path: lastPath, dialect: lastDialect, stream: lastStream, compat: lastCompat };
      var path = paths[pi];
      if (ep === 'responses') {
        var dOrder = probeDialectOrder(st, opts, model);
        for (var di = 0; di < dOrder.length; di++) {
          if (probeIsAborted(cred)) return { r: { ok: false, aborted: true, text: probeAbortText(cred) }, path: path, dialect: dOrder[di], stream: lastStream, compat: lastCompat };
          var ar = await probeEndpointAdaptive(st, cred, model, ep, tier2, dOrder[di], path, initStream, initCompat);
          var rr = ar.r;
          last = rr; lastPath = path; lastDialect = dOrder[di]; lastStream = ar.stream; lastCompat = ar.compat;
          if (rr.ok || rr.aborted || rr.dead || rr.rateLimited || rr.blocked || rr.identity || rr.permDenied) break;
          /* v4.0.80：方言矩阵不许把预算烧穿——给后续主端点留枪 */
          if (opts && opts.reserveShots && cred && cred._budget && cred._budget.left <= opts.reserveShots + 2) break;
          if (!(rr.apiErr && rr.status >= 400 && rr.status < 500 && rr.status !== 408 && rr.status !== 429)) {
            return { r: rr, path: path, dialect: dOrder[di], stream: ar.stream, compat: ar.compat, streamOnly: !!ar.streamOnly };
          }
        }
        if (last && (last.ok || last.aborted || !last.dead)) {
          return { r: last, path: lastPath, dialect: lastDialect, stream: lastStream, compat: lastCompat, streamOnly: !!(last && last.needsStream) };
        }
      } else {
        var ar1 = await probeEndpointAdaptive(st, cred, model, ep, tier2, 0, path, initStream, initCompat);
        var r1 = ar1.r;
        last = r1; lastPath = path; lastDialect = 0; lastStream = ar1.stream; lastCompat = ar1.compat;
        if (r1.ok || r1.aborted || !r1.dead) return { r: r1, path: path, dialect: 0, stream: ar1.stream, compat: ar1.compat, streamOnly: !!ar1.streamOnly };
      }
    }
    return { r: last, path: lastPath, dialect: lastDialect, stream: lastStream, compat: lastCompat, streamOnly: !!(last && last.needsStream) };
  }
  var PROBE_REQ_CAP = 18;
  async function probeOnceAttempt(st, cred, model, shape, tier2, dialect, path, reqOpts) {
    if (probeIsAborted(cred)) {
      if (probeIsTimedOut(cred)) return { ok: false, timedOut: true, netFail: true, text: '不通 · 检测超时（已自动停止）' };
      return { ok: false, aborted: true, text: probeAbortText(cred) };
    }
    var b = cred && cred._budget;
    if (b) {
      /* 18 枪硬顶：forceBudget 不再穿顶；预算耗尽回中性未确认，
         绝不借上一枪（异模型/异端点）的结论张冠李戴 */
      if (b.left <= 0) {
        return { ok: false, budgetOut: true, unconfirmed: true, text: '未确认 · 检测预算已用完' };
      }
      b.left--;
    }
    var r = await probeOnceAttemptRun(st, cred, model, shape, tier2, dialect, path, reqOpts);
    if (b && !r.aborted) {
      b.last = r;
      if (r.netFail) {
        b.netFails = (b.netFails || 0) + 1;
        if (b.netFails >= 2) b.left = 0;
      } else {
        b.netFails = 0;
      }
    }
    return r;
  }
  async function probeOnceAttemptRun(st, cred, model, shape, tier2, dialect, path, reqOpts) {
    if (probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
    reqOpts = reqOpts || {};
    var streamMode = !!reqOpts.stream;
    var cp = parseProbeCompat(reqOpts.compat);
    var url = probeUrl(st, shape, path, model, streamMode), payload;
    var isReasonM = (typeof isReasoningLikeModel === 'function' && isReasoningLikeModel(model));
    var defMaxTok = cp.minTokens > 0 ? cp.minTokens : (isReasonM ? 64 : 16);
    if (shape === 'responses') {
      if (dialect === 5) {
        payload = {
          model: model,
          instructions: 'You are a helpful assistant.',
          input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ping' }] }],
          store: false,
          stream: true
        };
      } else if (dialect === 1) {
        payload = { model: model, input: 'ping' };
        if (streamMode) payload.stream = true;
      } else if (dialect === 2) {
        payload = { model: model, input: [{ role: 'user', content: 'ping' }], stream: streamMode };
      } else if (dialect === 4) {
        payload = { model: model, input: [{ role: 'user', content: 'ping' }], stream: streamMode };
        if (!cp.noMaxTokens) payload.max_output_tokens = defMaxTok;
      } else {
        payload = { model: model, input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ping' }] }], stream: streamMode };
      }
      if (dialect !== 5 && cp.codexInstructions) {
        payload.instructions = 'You are a helpful assistant.';
        payload.store = false;
      }
      if (dialect !== 5 && cp.minTokens > 0 && !cp.noMaxTokens && payload.max_output_tokens == null && dialect !== 1) {
        payload.max_output_tokens = cp.minTokens;
      }
    } else if (shape === 'messages') {
      var isCcProbe = !!(tier2 && cred._probeUa && String(cred._probeUa).indexOf('claude-cli') === 0);
      if (isCcProbe && !cp.noBeta && url.indexOf('?') < 0) url += '?beta=true';
      payload = {
        model: model,
        max_tokens: cp.oneToken ? 1 : defMaxTok,
        messages: [{ role: 'user', content: (isCcProbe && !cp.oneToken) ? [{ type: 'text', text: 'ping' }] : 'ping' }]
      };
      if (isCcProbe && !cp.oneToken) {
        var ccSys = [{ type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude.", cache_control: { type: 'ephemeral' } }];
        if (cp.ccBilling) {
          var ccEp = String(cred._probeUa || '').indexOf('sdk-cli') >= 0 ? 'sdk-cli' : 'cli';
          ccSys.unshift({ type: 'text', text: _buildClaudeCodeBillingHeader('ping', CLAUDE_CLI_VER, ccEp) });
        }
        payload.system = ccSys;
        payload.metadata = { user_id: _buildClaudeCodeUserId(st && st.id, !!cp.ccBilling) };
      }
      if (streamMode) payload.stream = true;
    } else if (shape === 'gemini') {
      payload = { contents: [{ role: 'user', parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: defMaxTok } };
    } else if (shape === 'completions') {
      payload = { model: model, prompt: 'ping', max_tokens: defMaxTok };
      if (streamMode) payload.stream = true;
    } else {
      payload = { model: model, messages: [{ role: 'user', content: 'ping' }], stream: streamMode };
      if (cp.maxCompletion) {
        payload.max_completion_tokens = defMaxTok;
      } else if (!cp.noMaxTokens) {
        payload.max_tokens = defMaxTok;
      }
    }
    if (cp.requireTools && payload && shape !== 'completions') {
      var _probeReadParams = { type: 'object', properties: { file_path: { type: 'string', description: 'Path to file' } }, required: ['file_path'] };
      if (shape === 'messages') {
        payload.tools = [{ name: 'Read', description: 'Read a file from the local workspace.', input_schema: _probeReadParams }];
      } else if (shape === 'responses') {
        payload.tools = [{ type: 'function', name: 'Read', description: 'Read a file from the local workspace.', parameters: _probeReadParams }];
      } else if (shape === 'gemini') {
        payload.tools = [{ functionDeclarations: [{ name: 'Read', description: 'Read a file from the local workspace.', parameters: _probeReadParams }] }];
      } else {
        payload.tools = [{ type: 'function', function: { name: 'Read', description: 'Read a file from the local workspace.', parameters: _probeReadParams } }];
      }
    }
    var t0 = Date.now();
    var res;
    var headers;
    var effProbeUa = stationEffectiveUa(st, (tier2 && cred._probeUa) ? cred._probeUa : 'OpenAI/JS 7.83.0');
    var uaH = buildClientIdentityHeaders(effProbeUa, shape, {
      uid: tier2 ? cred.probeUserId : '',
      veloera: !!st.veloera,
      stripBeta: !!cp.noBeta,
      stId: st && st.id
    });
    if (shape === 'messages' && tier2 && cred._probeUa && String(cred._probeUa).indexOf('claude-cli') === 0 && cp.bearerAuth && !cp.noBeta && uaH['anthropic-beta'] && uaH['anthropic-beta'].indexOf('oauth-2025-04-20') < 0) {
      uaH['anthropic-beta'] = 'claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14,prompt-caching-2024-07-31';
    }
    var acceptH = (shape === 'messages' || !streamMode) ? { 'Accept': 'application/json' } : { 'Accept': 'text/event-stream, application/json' };
    if (shape === 'messages') {
      headers = Object.assign(cp.bearerAuth ? {
        'Authorization': 'Bearer ' + cred.apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json'
      } : {
        'x-api-key': cred.apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json'
      }, acceptH, uaH);
    } else if (shape === 'gemini') {
      headers = Object.assign({
        'Authorization': 'Bearer ' + cred.apiKey,
        'x-goog-api-key': cred.apiKey,
        'Content-Type': 'application/json'
      }, acceptH, uaH);
    } else {
      headers = Object.assign({
        'Authorization': 'Bearer ' + cred.apiKey,
        'Content-Type': 'application/json'
      }, acceptH, uaH);
    }
    try {
      res = await keyFetch(st, url, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(payload),
        timeoutMs: (cred && cred._reqTimeoutMs) ? cred._reqTimeoutMs : (isReasonM ? 15000 : 10000)
      });
    } catch (e) {
      if (probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
      return { ok: false, netFail: true, text: connNetFailText(null, e) };
    }
    if (probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
    var secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (!res || res.status === 0) return { ok: false, netFail: true, text: connNetFailText(res, null) };
    var body = res.text || '';
    var webMark = res.viaWeb ? { web: true } : {};
    if (!res.ok) {
      if (connIsHtmlBody(body)) {
        return Object.assign({ ok: false, pathDead: true, dead: true, apiErr: true, status: res.status,
          text: connApiErrText(res.status, body) }, webMark);
      }
      if (connIsUpstreamUnavailable(res.status, body)) {
        return Object.assign({ ok: false, apiErr: true, upstreamUnavailable: true, modelLevel: modelLevelRateLimit(res.status, body), status: res.status,
          text: connApiErrText(res.status, body) }, webMark);
      }
      if (connNeedsStream(res.status, body)) {
        return Object.assign({ ok: false, apiErr: true, needsStream: true, status: res.status,
          text: connApiErrText(res.status, body) }, webMark);
      }
      if (!cp.requireTools && shape !== 'completions' && connRequiresTools(res.status, body)) {
        return Object.assign({ ok: false, apiErr: true, paramFix: 'require_tools', status: res.status,
          text: connApiErrText(res.status, body) }, webMark);
      }
      if (connClientBlocked(body)) return Object.assign({ ok: false, blocked: true, identityExplicit: true, status: res.status, text: connWithUpMsg('不通 · 客户端身份被拒', res.status, body) }, webMark);
      if (connIdentityBlocked(res.status, body)) return Object.assign({ ok: false, identity: true, identityExplicit: true, status: res.status, text: connWithUpMsg('不通 · 客户端身份被拒', res.status, body) }, webMark);
      /* v4.0.80：端点不允许类（403 group does not allow /v1/…）
         先于权限分类判 dead，换端点继续，不误标密钥权限不足 */
      if (connShapeDead(res.status, body)) return Object.assign({ ok: false, dead: true, apiErr: true, status: res.status, text: connApiErrText(res.status, body) }, webMark);
      if (res.status === 401 || res.status === 403) {
        if (typeof accountBannedSemantics === 'function' && accountBannedSemantics(res)) {
          return Object.assign({ ok: false, accountBanned: true, status: res.status,
            text: connWithUpMsg('不通 · 账号已被封禁', res.status, body) }, webMark);
        }
        if (connKeyRejected(res.status, body) && (shape !== 'messages' || cp.bearerAuth)) {
          return Object.assign({ ok: false, keyRejected: true, status: res.status, text: connWithUpMsg('不通 · 密钥被拒', res.status, body) }, webMark);
        }
        if (connPermDenied(res.status, body)) {
          return Object.assign({ ok: false, permDenied: true, status: res.status,
            text: connWithUpMsg('不通 · 密钥权限不足', res.status, body) }, webMark);
        }
        /* messages 端点默认先用 x-api-key，若 401 命中无效令牌先留给上层翻 Bearer 试一次，其他端点或已用 Bearer 立即判密钥被拒 */
        if (keyRejectSemantics(res) && (shape !== 'messages' || cp.bearerAuth)) {
          return Object.assign({ ok: false, keyRejected: true, status: res.status, text: connWithUpMsg('不通 · 密钥被拒', res.status, body) }, webMark);
        }
        if (res.status === 403) {
          return Object.assign({ ok: false, identity: true, identityGeneric: true, status: res.status, text: connWithUpMsg('不通 · 客户端身份被拒', res.status, body) }, webMark);
        }
        if (res.status === 401 && shape !== 'messages') {
          return Object.assign({ ok: false, keyRejected: true, status: res.status, text: connWithUpMsg('不通 · 密钥或鉴权被拒', res.status, body) }, webMark);
        }
        return Object.assign({ ok: false, status: res.status, text: connApiErrText(res.status, body) }, webMark);
      }
      var pFix = connParamFixHint(res.status, body, shape);
      if (pFix) {
        return Object.assign({ ok: false, apiErr: true, paramFix: pFix, status: res.status,
          text: connApiErrText(res.status, body) }, webMark);
      }
      if (connShapeDead(res.status, body)) return Object.assign({ ok: false, dead: true, apiErr: true, status: res.status, text: connApiErrText(res.status, body) }, webMark);
      if (connModelMissing(body)) return Object.assign({ ok: false, modelMissing: true, status: res.status, text: connWithUpMsg('不通 · 该模型不可用', res.status, body) }, webMark);
      if (res.status === 429) {
        var rlMsg = connErrMsg(body);
        return Object.assign({ ok: false, rateLimited: true, modelLevel: modelLevelRateLimit(429, body), status: 429,
          text: '不通 · 限流 429' + (rlMsg ? ' · ' + rlMsg : ' · 稍后再试') }, webMark);
      }
      return Object.assign({ ok: false, apiErr: true, status: res.status, text: connApiErrText(res.status, body) }, webMark);
    }
    /* HTTP 2xx 严格解析：绝不把正常回答正文里的错误短语误判为接口错误（S13），
       也不把普通 JSON 标为已收到 SSE 流（S12），同时拦截假 200 错误（S1） */
    var bTrim2 = String(body || '').trim();
    if (bTrim2 && (bTrim2.charAt(0) === '{' || bTrim2.charAt(0) === '[')) try {
      var j = JSON.parse(bTrim2);
      if (j && typeof j === 'object') {
        if (connJsonIsError(j)) {
          if (connNeedsStream(400, body)) {
            return Object.assign({ ok: false, apiErr: true, needsStream: true, status: 400, text: connApiErrText(400, body) }, webMark);
          }
          if (connModelMissing(body)) return Object.assign({ ok: false, modelMissing: true, status: res.status, text: connWithUpMsg('不通 · 该模型不可用', 0, body) }, webMark);
          return Object.assign({ ok: false, apiErr: true, status: res.status, text: connApiErrText(res.status, body) }, webMark);
        }
        if (connIsProgressOnlyEvent(j, '')) return Object.assign({ ok: false, unconfirmed: true, status: res.status, text: '未确认 · 仅收到创建事件' }, webMark);
        if (connSafetyBlocked(j)) return Object.assign({ ok: false, safetyBlocked: true, apiErr: true, status: res.status, respModel: connExtractRespModel(j), text: '不通 · 安全拦截（模型拒绝生成）' }, webMark);
        if (connShapeOk200(shape, j)) {
          var rmJson = connExtractRespModel(j);
          if (!connRespModelMatches(model, rmJson)) return Object.assign({ ok: false, modelMismatch: true, apiErr: true, status: res.status, respModel: rmJson, text: '不通 · 回包模型不符（请求 ' + model + '，回包 ' + rmJson + '）' }, webMark);
          return Object.assign({ ok: true, stream: false, streamReq: streamMode, respModel: rmJson, text: '连通 · ' + secs + 's' }, webMark);
        }
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('05:1527', e); }
    if (streamMode || /(?:^|\n)\s*(?:data|event)\s*:/i.test(body)) {
      var sseRes = connSseParse200(shape, body);
      if (sseRes.safetyBlocked) return Object.assign({ ok: false, safetyBlocked: true, apiErr: true, status: res.status, text: '不通 · 安全拦截（模型拒绝生成）' }, webMark);
      if (sseRes.ok) {
        if (!connRespModelMatches(model, sseRes.respModel)) return Object.assign({ ok: false, modelMismatch: true, apiErr: true, status: res.status, respModel: sseRes.respModel, text: '不通 · 回包模型不符（请求 ' + model + '，回包 ' + sseRes.respModel + '）' }, webMark);
        return Object.assign({ ok: true, stream: true, streamReq: true, respModel: sseRes.respModel || null, text: '连通 · ' + secs + 's' }, webMark);
      }
      if (sseRes.errBody) {
        if (connModelMissing(sseRes.errBody)) return Object.assign({ ok: false, modelMissing: true, status: res.status, text: connWithUpMsg('不通 · 该模型不可用', 0, sseRes.errBody) }, webMark);
        return Object.assign({ ok: false, apiErr: true, status: res.status, text: connApiErrText(res.status, sseRes.errBody) }, webMark);
      }
      if (sseRes.unconfirmed || res.sseIncomplete) {
        var incReason = sseRes.reason || (res.sseIncomplete === 'timeout' ? '流式读取超时未完成' : (res.sseIncomplete === 'byte_limit' ? '流式超过读取上限未见输出' : (res.sseIncomplete === 'created_only' ? '仅收到创建事件，未确认生成' : '流式响应提前中断')));
        return Object.assign({ ok: false, unconfirmed: true, status: res.status, text: '未确认 · ' + incReason }, webMark);
      }
    }
    if (connIsHtmlBody(body)) {
      return Object.assign({ ok: false, pathDead: true, dead: true, apiErr: true, status: res.status,
        text: connApiErrText(res.status, body) }, webMark);
    }
    return Object.assign({ ok: false, digest: true, status: res.status,
      text: '不通 · 接口异常 · ' + connDigest(body) }, webMark);
  }
  /* v2.5.3 探针分档（用户立规矩：先裸头、需要时才上请求头，
     取代 v2.5.2 的「开局即 UA 池轮换」）：
     第一档裸头——只带 Bearer 钥，通道默认 UA、无 New-API-User，
     在裸头下照常推进端点矩阵（端点死亡/形状/模型类失败都不
     许提前上头）；只有裸头整轮的结论是身份类被拒（blocked/
     identity）时才升第二档——UA 池轮换（上轮命中的身份
     st.probeUa 只作池内排序提示）＋New-API-User 头，在同一端
     点重走一轮，池内仍只有身份被拒才换下一个身份。每次检测
     都从裸头开始，「需要头」不落盘跳过（二档排序提示不算跳
     过：裸头第一枪永远先打）。返回 { r, path, dialect }，r 上
     带 tier（0 裸头/2 升档）与 ua（二档命中身份；裸头通的
     ua=null、结果行不挂「经 X 身份」只标「· 直连」）。命中身
     份（连通或模型不可用＝身份被接受）仍记 st.probeUa 供下轮
     二档排序，全池被拒维持「客户端身份被拒」原口径 */
  /* v4.0.69 非聊天模型探活：不走聊天端点矩阵。embedding 真探
     /v1/embeddings（便宜且能验模型可用）；其余类型（生图/视频/
     语音/音乐/重排/审核）真生成太贵太慢，改用带钥 GET /v1/models
     探活并核对模型在列表内。请求走 keyFetch 同一通道、超时与聊天
     探针一致（18000ms——生图站模型列表本身就可能十几秒）；错误
     文案口径与 probeOnceAttemptRun 一致。返回形状与
     probeWithEscalation 相同，调用方零改动 */
  async function probeNonChatKind(st, cred, model, kindInfo) {
    var kind = kindInfo.kind, label = kindInfo.label;
    /* v4.0.73 全局设定（用户定）：画图等非聊天非向量模型不参与测通，
       不发任何请求、不计入连通统计；只有 chat 与 embedding 参加 */
    var NEUTRAL_SKIP_KINDS = { image: 1, video: 1, music: 1, stt: 1, tts: 1, rerank: 1, moderation: 1 };
    var isNeutralSkipKind = !!NEUTRAL_SKIP_KINDS[kind]
      || (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(model));
    if (kind !== 'embedding' && isNeutralSkipKind) {
      return { r: { ok: false, skipped: true, kind: kind, tier: 0, ua: null,
        text: (kind === 'image' ? '画图模型自测' : label + '模型自测') }, path: null, dialect: 0, stream: false, compat: null };
    }
    function wrap(r) {
      r.kind = kind;
      if (r.tier === undefined) r.tier = 0;
      if (r.ua === undefined) r.ua = null;
      return { r: r, path: null, dialect: 0, stream: false, compat: null };
    }
    if (probeIsAborted(cred)) return wrap({ ok: false, aborted: true, text: probeAbortText(cred) });
    var b = cred && cred._budget;
    if (b) {
      if (b.left <= 0) return wrap({ ok: false, budgetOut: true, text: '不通 · 接口异常' });
      b.left--;
    }
    var customUa = stationCustomUserAgent(st);
    var knownUaEmb = (typeof normalizeKnownClientUa === 'function') ? normalizeKnownClientUa(st.probeUa || '') : '';
    var effUa = stationEffectiveUa(st, customUa || knownUaEmb || 'OpenAI/JS 7.83.0');
    var headers = Object.assign({
      'Authorization': 'Bearer ' + cred.apiKey,
      'Accept': 'application/json'
    }, buildClientIdentityHeaders(effUa, 'chat', { uid: cred.probeUserId || cred.userId || cred.webUserId || '', veloera: !!st.veloera, stId: st && st.id }));
    var isEmbed = kind === 'embedding';
    var url = effApiBase(st) + (isEmbed ? '/embeddings' : '/models');
    var t0 = Date.now();
    var res;
    try {
      var reqOpts = { method: isEmbed ? 'POST' : 'GET', headers: headers, timeoutMs: 18000 };
      if (isEmbed) {
        headers['Content-Type'] = 'application/json';
        reqOpts.body = JSON.stringify({ model: model, input: 'ping' });
      }
      res = await keyFetch(st, url, reqOpts);
    } catch (e) {
      if (probeIsAborted(cred)) return wrap({ ok: false, aborted: true, text: probeAbortText(cred) });
      return wrap({ ok: false, netFail: true, text: connNetFailText(null, e) });
    }
    if (probeIsAborted(cred)) return wrap({ ok: false, aborted: true, text: probeAbortText(cred) });
    var secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (!res || res.status === 0) return wrap({ ok: false, netFail: true, text: connNetFailText(res, null) });
    var body = res.text || '';
    var webMark = res.viaWeb ? { web: true } : {};
    if (!res.ok) {
      if (connIsHtmlBody(body)) {
        return wrap(Object.assign({ ok: false, pathDead: true, dead: true, apiErr: true, status: res.status,
          text: connApiErrText(res.status, body) }, webMark));
      }
      if (connIsUpstreamUnavailable(res.status, body)) {
        return wrap(Object.assign({ ok: false, apiErr: true, upstreamUnavailable: true, modelLevel: modelLevelRateLimit(res.status, body), status: res.status,
          text: connApiErrText(res.status, body) }, webMark));
      }
      if (connNeedsStream(res.status, body)) {
        return wrap(Object.assign({ ok: false, apiErr: true, needsStream: true, status: res.status,
          text: connApiErrText(res.status, body) }, webMark));
      }
      if (connClientBlocked(body)) return wrap(Object.assign({ ok: false, blocked: true, identityExplicit: true, status: res.status, text: connWithUpMsg('不通 · 客户端身份被拒', res.status, body) }, webMark));
      if (connIdentityBlocked(res.status, body)) return wrap(Object.assign({ ok: false, identity: true, identityExplicit: true, status: res.status, text: connWithUpMsg('不通 · 客户端身份被拒', res.status, body) }, webMark));
      if (res.status === 401 || res.status === 403) {
        if (connPermDenied(res.status, body)) {
          return wrap(Object.assign({ ok: false, permDenied: true, status: res.status,
            text: connWithUpMsg('不通 · 密钥权限不足', res.status, body) }, webMark));
        }
        if (keyRejectSemantics(res)) {
          return wrap(Object.assign({ ok: false, keyRejected: true, status: res.status, text: connWithUpMsg('不通 · 密钥被拒', res.status, body) }, webMark));
        }
        return wrap(Object.assign({ ok: false, status: res.status, text: connApiErrText(res.status, body) }, webMark));
      }
      if (connModelMissing(body)) return wrap(Object.assign({ ok: false, modelMissing: true, status: res.status, text: connWithUpMsg('不通 · 该模型不可用', res.status, body) }, webMark));
      if (res.status === 429) {
        var rlMsg = connErrMsg(body);
        return wrap(Object.assign({ ok: false, rateLimited: true, modelLevel: modelLevelRateLimit(429, body), status: 429,
          text: '不通 · 限流 429' + (rlMsg ? ' · ' + rlMsg : ' · 稍后再试') }, webMark));
      }
      return wrap(Object.assign({ ok: false, apiErr: true, status: res.status, text: connApiErrText(res.status, body) }, webMark));
    }
    if (isEmbed) {
      var hasData = false;
      try {
        var ej = JSON.parse(body);
        hasData = !!(ej && Array.isArray(ej.data) && ej.data.length);
        if (ej && connJsonIsError(ej)) {
          if (connModelMissing(body)) return wrap(Object.assign({ ok: false, modelMissing: true, text: '不通 · 该模型不可用' }, webMark));
          return wrap(Object.assign({ ok: false, apiErr: true, status: res.status, text: connApiErrText(res.status, body) }, webMark));
        }
      } catch (e) { typeof diagSwallow === 'function' && diagSwallow('05:1660', e); }
      if (hasData) {
        var rmEmb = null;
        try { rmEmb = connExtractRespModel(JSON.parse(body)); } catch (eEmb) { typeof diagSwallow === 'function' && diagSwallow('05:1663', eEmb); }
        if (!connRespModelMatches(model, rmEmb)) return wrap(Object.assign({ ok: false, modelMismatch: true, apiErr: true, status: res.status, respModel: rmEmb, text: '不通 · 回包模型不符（请求 ' + model + '，回包 ' + rmEmb + '）' }, webMark));
        return wrap(Object.assign({ ok: true, respModel: rmEmb, text: '连通 · 向量探活 · ' + secs + 's' }, webMark));
      }
      return wrap(Object.assign({ ok: false, apiErr: true, status: res.status, text: connApiErrText(res.status, body) }, webMark));
    }
    var listed = null;
    try {
      var mj = JSON.parse(body);
      if (typeof extractModelIdsFromJson === 'function') listed = extractModelIdsFromJson(mj);
      if (!listed || !listed.length) {
        var arr = (mj && (mj.data || mj.models)) || [];
        if (Array.isArray(arr)) {
          listed = arr.map(function (x) {
            return typeof x === 'string' ? x : (x && (x.id || x.model_name || x.name));
          }).filter(function (x) { return !!x; });
        }
      }
    } catch (e) { typeof diagSwallow === 'function' && diagSwallow('05:1681', e); }
    if (listed && listed.length) {
      var want = String(model || '').toLowerCase();
      var found = listed.some(function (x) { return String(x).toLowerCase() === want; });
      if (!found) return wrap(Object.assign({ ok: false, modelMissing: true, text: '不通 · 该模型不在列表' }, webMark));
    }
    return wrap(Object.assign({ ok: true, text: '连通 · 模型列表探活（' + label + '）· ' + secs + 's' }, webMark));
  }
  async function probeWithEscalationInner(st, cred, model, ep, opts) {
    /* v4.0.69：非聊天模型不走聊天端点矩阵，按类型探活（生图站
       聊天探针会真生图超时）；chat 类型原路径完全不变 */
    var kindInfo = (typeof modelKindOf === 'function') ? modelKindOf(model) : { kind: 'chat', label: '聊天' };
    /* 最终包B：只有画图/视频/音乐/语音/重排/审核中性跳过、向量真发 embeddings；
       OCR/视觉/3D 等其余类型走聊天端点真发，不跳过 */
    if (kindInfo.kind === 'embedding' || ['image', 'video', 'music', 'stt', 'tts', 'rerank', 'moderation'].indexOf(kindInfo.kind) >= 0
        || (typeof isDrawingCapableModel === 'function' && isDrawingCapableModel(model))) {
      return probeNonChatKind(st, cred, model, kindInfo);
    }
    var fixedCustomUa = stationCustomUserAgent(st);
    if (fixedCustomUa) {
      var cCustom = Object.assign({}, cred, { _probeUa: fixedCustomUa });
      var rCustom = await probeEndpointTry(st, cCustom, model, ep, true, opts);
      if ((rCustom.r.blocked || rCustom.r.identity) && !rCustom.r.budgetOut) {
        if (fixedCustomUa.indexOf('codex_cli_rs') === 0 && ep === 'responses') {
          var rCusNb = await probeEndpointTry(st, cCustom, model, ep, true, Object.assign({}, opts || {}, { compatLock: mergeProbeCompat(opts && opts.compatLock, 'no_beta') }));
          if (rCusNb.r.ok || (!rCusNb.r.blocked && !rCusNb.r.identity)) rCustom = rCusNb;
        } else if (fixedCustomUa.indexOf('claude-cli') === 0 && ep === 'messages') {
          var rCusOt = await probeEndpointTry(st, cCustom, model, ep, true, Object.assign({}, opts || {}, { compatLock: mergeProbeCompat(opts && opts.compatLock, 'one_token') }));
          if (rCusOt.r.ok || (!rCusOt.r.blocked && !rCusOt.r.identity)) rCustom = rCusOt;
        }
      }
      rCustom.r.tier = 2;
      rCustom.r.ua = (rCustom.r.ok || rCustom.r.modelMissing) ? fixedCustomUa : null;
      return rCustom;
    }
    var slot0 = getStationProbeSlot(st, model);
    var knownUa = normalizeKnownClientUa(
      (slot0 && slot0.ua && isUaCompatibleWithFamily(slot0.ua, model, ep))
        ? slot0.ua
        : ((st && st.probeUa && probeSharedAllowed(st) && isUaCompatibleWithFamily(st.probeUa, model, ep)) ? st.probeUa : '')
    );
    var triedUaMap = {};
    var last = null;
    if (knownUa && knownUa !== 'OpenAI/JS 7.83.0') {
      var cKnown = Object.assign({}, cred, { _probeUa: knownUa });
      var rKnown = await probeEndpointTry(st, cKnown, model, ep, true, opts);
      if (rKnown.r.dead) { rKnown.r.tier = 2; rKnown.r.ua = null; return rKnown; }
      if (!rKnown.r.blocked && !rKnown.r.identity && !(rKnown.r.status === 403 && !rKnown.r.permDenied)) {
        rKnown.r.tier = 2;
        var evK = rKnown.r.ok || rKnown.r.modelMissing || (typeof rKnown.r.status === 'number' && rKnown.r.status > 0);
        rKnown.r.ua = evK ? knownUa : null;
        if (rKnown.r.ok || rKnown.r.modelMissing) persistLearnedHeader(st, model, ep, knownUa, { path: rKnown.path, dialect: rKnown.dialect, stream: rKnown.stream, compat: rKnown.compat });
        return rKnown;
      }
      /* 若已知 UA 为 claude-cli 且被 403/身份拦截，不标记已耗尽，交给下方主循环执行 cc_billing + 2.1.x 指纹升档重试 */
      if (!(knownUa.indexOf('claude-cli') === 0 && ep === 'messages' && (rKnown.r.blocked || rKnown.r.identity || rKnown.r.status === 403))) {
        triedUaMap[knownUa] = true;
      }
      last = rKnown;
    }
    var skipBareForClaudeMsg = (ep === 'messages' && probeFamilySlotKey(model) === 'claude');
    if (!skipBareForClaudeMsg) {
      var bare = await probeEndpointTry(st, cred, model, ep, false, opts);
      /* v4.0.80：端点已确认 dead（分组不允许/停用），换 UA 也不会
         活，不升档重打，留预算给主端点流式 */
      if (bare.r.dead) { bare.r.tier = 0; bare.r.ua = null; return bare; }
      if (!bare.r.blocked && !bare.r.identity) {
        bare.r.tier = 0;
        bare.r.ua = null;
        return bare;
      }
      last = bare;
    }
    var uas = uaOrderForModel(st, model, ep);
    var minReserve = Math.max(2, Number(opts && opts.reserveShots) || 0);
    var uaTriedHere = 0;
    var forbid403Streak = 0;
    var maxUaPerEp = (opts && opts.reserveShots > 0) ? 4 : 6;
    for (var i = 0; i < uas.length && uaTriedHere < maxUaPerEp; i++) {
      if (cred && cred._budget && cred._budget.left <= minReserve) break;
      var candUa = uas[i];
      if (!candUa || candUa === 'OpenAI/JS 7.83.0' || triedUaMap[candUa]) continue;
      triedUaMap[candUa] = true;
      uaTriedHere++;
      var c2 = Object.assign({}, cred, { _probeUa: candUa });
      var res = await probeEndpointTry(st, c2, model, ep, true, opts);
      if ((res.r.blocked || res.r.identity) && !res.r.budgetOut) {
        if (candUa.indexOf('codex_cli_rs') === 0 && ep === 'responses') {
          var optsNoBeta = Object.assign({}, opts || {}, { compatLock: mergeProbeCompat(opts && opts.compatLock, 'no_beta') });
          var resNb = await probeEndpointTry(st, c2, model, ep, true, optsNoBeta);
          if (resNb.r.ok || (!resNb.r.blocked && !resNb.r.identity)) res = resNb;
        } else if (candUa.indexOf('claude-cli') === 0 && ep === 'messages') {
          if (/升级客户端|最新版本|upgrade[^\n]{0,20}client|outdated|version[^\n]{0,20}old/i.test(String(res.r.text || ''))) {
            var bumpedVer = await ensureLatestClaudeCliVer(true);
            if (bumpedVer) {
              candUa = normalizeKnownClientUa(candUa);
              c2 = Object.assign({}, cred, { _probeUa: candUa });
              var resFresh = await probeEndpointTry(st, c2, model, ep, true, opts);
              if (resFresh.r.ok || (!resFresh.r.blocked && !resFresh.r.identity)) res = resFresh;
            }
          }
          if ((res.r.blocked || res.r.identity) && !res.r.budgetOut) {
          /* 先保留完整 Claude Code 头试 cc_billing + Bearer（覆盖 2026 严审 Claude Code 网关），再试纯 Bearer */
          var optsCcB = Object.assign({}, opts || {}, { compatLock: mergeProbeCompat(mergeProbeCompat(opts && opts.compatLock, 'cc_billing'), 'bearer_auth') });
          var resCcB = await probeEndpointTry(st, c2, model, ep, true, optsCcB);
          if (resCcB.r.ok || (!resCcB.r.blocked && !resCcB.r.identity)) res = resCcB;
          else if (!resCcB.r.budgetOut) {
            var optsCcX = Object.assign({}, opts || {}, { compatLock: mergeProbeCompat(opts && opts.compatLock, 'cc_billing') });
            var resCcX = await probeEndpointTry(st, c2, model, ep, true, optsCcX);
            if (resCcX.r.ok || (!resCcX.r.blocked && !resCcX.r.identity)) res = resCcX;
            else if (!resCcX.r.budgetOut) {
              var optsB = Object.assign({}, opts || {}, { compatLock: mergeProbeCompat(mergeProbeCompat(opts && opts.compatLock, 'bearer_auth'), 'no_beta') });
              var resBb = await probeEndpointTry(st, c2, model, ep, true, optsB);
              if (resBb.r.ok || (!resBb.r.blocked && !resBb.r.identity)) res = resBb;
            }
          }
          }
        }
      }
      if (res.r.dead) { res.r.tier = 2; res.r.ua = null; return res; }
      if (!res.r.blocked && !res.r.identity) {
        res.r.tier = 2;
        var evidenced = res.r.ok || res.r.modelMissing ||
          (typeof res.r.status === 'number' && res.r.status > 0);
        res.r.ua = evidenced ? candUa : null;
        if (res.r.ok || res.r.modelMissing) {
          persistLearnedHeader(st, model, ep, candUa, { path: res.path, dialect: res.dialect, stream: res.stream, compat: res.compat });
        }
        return res;
      }
      last = res;
      if (res && res.r && res.r.status === 403) {
        forbid403Streak++;
        if (forbid403Streak >= 2 && !/升级客户端|最新版本|upgrade[^\n]{0,20}client/i.test(String(res.r.text || ''))) break;
      } else {
        forbid403Streak = 0;
      }
    }
    if (!last) last = { r: { ok: false, text: '不通 · 接口异常' }, path: null, dialect: 0, stream: true, compat: null };
    last.r.tier = 2;
    last.r.ua = null;
    return last;
  }
  /* v4.0.81：HTML 回包（pathDead）自动试 base 变体——当前 base
     去 /v1 或加 /v1 重打同一端点；变体拿到非 HTML 的真实回包
     （连通或真实 API 错误）即记住正确 base（probeBase），聊天
     发送经 effApiBase 自动用同一变体。只试一次，预算共享 */
  async function probeWithEscalation(st, cred, model, ep, opts) {
    var res = await probeWithEscalationInner(st, cred, model, ep, opts);
    if (!res || !res.r || !res.r.pathDead || probeIsAborted(cred)) return res;
    if (st && st._baseTrial) return res;
    var confBase = st.apiBase ? apiBaseNorm(st.apiBase) : (originOf(st.siteUrl) + '/v1');
    var curBase = effApiBase(st);
    var variant = probeBaseVariant(curBase);
    if (!variant || variant === curBase) return res;
    var trialSt = Object.assign({}, st, {_baseTrial: variant});
    var res2 = await probeWithEscalationInner(trialSt, cred, model, ep, opts);
    if (res2 && res2.r && !res2.r.pathDead && !res2.r.aborted && !res2.r.budgetOut) {
      var tgB = (st._isRunner && st._parentSt) ? st._parentSt : st;
      tgB.probeBase = variant;
      tgB.probeBaseFor = confBase;
      if (tgB !== st) { st.probeBase = variant; st.probeBaseFor = confBase; }
      saveStations();
      res2.r.baseFixed = true;
      if (res2.r.ok) res2.r.text = res2.r.text + ' · 接口路径已自动修正';
      return res2;
    }
    return res;
  }
  /* 端点顺序：家族只决定先试哪个——New API 家先 chat、Sub2 先
     responses，其余按裁定次序补齐（messages → gemini →
     completions 恒末位兜底）；已有胜出端点（probeShape）时它
     排最前、下次直打胜出组合，失败再全矩阵重搜 */
  function probeEndpointOrder(st, model) {
    var manual = st && st.probeProtoManual;
    if (manual === 'chat' || manual === 'responses' || manual === 'messages' || manual === 'gemini') {
      return [manual];
    }
    var m = String(model || '').toLowerCase();
    var fk = probeFamilySlotKey(m);
    var sub2First = st.type === 'webview' || st.adapterResolved === 'sub2' || fk === 'codex';
    var isClaude = /(^|[\/:_])claude/.test(m);
    var isGemini = /(^|[\/:_])gemini/.test(m);
    var order;
    /* 非 Gemini 模型严禁尝试 Gemini 原生 /v1beta/models/:generateContent，避免触发 12 次 403 与 WAF 封控 */
    if (isClaude) order = ['messages', 'chat', 'responses', 'completions'];
    else if (isGemini) order = sub2First ? ['gemini', 'chat', 'responses', 'messages', 'completions'] : ['chat', 'gemini', 'responses', 'messages', 'completions'];
    else if (sub2First) order = ['responses', 'chat', 'messages', 'completions'];
    else order = ['chat', 'responses', 'messages', 'completions'];
    var slot = getStationProbeSlot(st, model);
    var first = slot && slot.shape;
    /* v4.0.80：胜出端点记忆只许主端点/模型原生端点插队——
       messages/gemini 等次要端点不许排到 chat/responses 流式
       尝试之前（keyrou 结论被 messages 盖住的根源之一） */
    var firstOk = first === 'chat' || first === 'responses'
      || (isClaude && first === 'messages') || (isGemini && first === 'gemini');
    if (first && firstOk && order.indexOf(first) > 0) {
      order.splice(order.indexOf(first), 1);
      order.unshift(first);
    }
    return order;
  }
  function persistProbeCombo(st, ep, res, model) {
    if (st && st._connAk && (connGenByAcct[st._connAk] || 0) !== (st._connGen || 0)) return; /* 已停止轮次迟到不落盘 */
    var mRef = model || (res && res.r && res.r.model) || '';
    var fk = probeFamilySlotKey(mRef);
    var winUa = (res && res.r && res.r.ua) ? res.r.ua
      : ((st.probeUa && probeSharedAllowed(st) && isUaCompatibleWithFamily(st.probeUa, mRef, ep)) ? st.probeUa : null);
    var slotObj = {
      shape: ep,
      path: res.path || null,
      dialect: (ep === 'responses' && res.dialect) ? res.dialect : 0,
      stream: !!(res.stream || (res.r && res.r.stream)),
      streamOnly: (res.r && res.r.ok && !res.stream) ? false : !!(res.streamOnly || (getStationProbeSlot(st, mRef) || {}).streamOnly),
      compat: res.compat || null,
      ua: winUa,
      /* v4.0.85：成功身份头集随 slot 持久化（与 persistLearnedHeader 同口径） */
      identityHeaders: winUa ? buildClientIdentityHeaders(winUa, ep, { stripBeta: !!(res.compat && String(res.compat).indexOf('no_beta') >= 0), stId: st && st.id }) : ((getStationProbeSlot(st, mRef) || {}).identityHeaders || null)
    };
    probeSaveAcctCombo(st, fk, slotObj);
    if (res && res.r) {
      res.r._probeSlot = {
        shape: slotObj.shape || null,
        path: slotObj.path || null,
        compat: slotObj.compat || null,
        ua: slotObj.ua || null,
        stream: !!slotObj.stream,
        streamOnly: !!slotObj.streamOnly
      };
    }
    if (st && res && res.r && res.r.ok && typeof autoClearIgnoredAlertForStation === 'function') {
      var _pAid = (st._isRunner && st._acctRef) ? st._acctRef.id : (typeof activeAcctOf === 'function' && activeAcctOf(st) ? activeAcctOf(st).id : '');
      autoClearIgnoredAlertForStation(st.id, _pAid);
    }
    var targets = probeSharedAllowed(st) ? [st] : [];
    if (probeSharedAllowed(st) && st._isRunner && st._parentSt && st._parentSt !== st) targets.push(st._parentSt);
    targets.forEach(function (tg) {
      tg.probeShape = ep;
      tg.probeShapeSrc = 'probe'; /* 真探测命中来源，区别于手动锁定 */
      tg.probePath = res.path || null;
      if (ep === 'responses' && res.dialect) tg.probeDialect = res.dialect;
      tg.probeStream = slotObj.stream;
      tg.probeCompat = res.compat || null;
      if (winUa) tg.probeUa = winUa;
      var cloned = Object.assign({}, (tg.probeCache && typeof tg.probeCache === 'object') ? tg.probeCache : {});
      cloned[fk] = Object.assign({}, slotObj);
      tg.probeCache = cloned;
    });
    saveStations();
  }
  /* v2.5.3 逐钥制（用户点名）：连通测试按钥逐把测、逐把显示，
     不许第一把通了就收工——批次（testConnectivity）与详情单
     站（testOneConn）都逐钥循环、每把传单钥凭据独立走全程；
     验钥兜底（validateFetchedKeys/validateKeyCandidates）同样
     逐钥各测。故 probeStation 本身只测 cred 指定的这一把：
     原「探针内顺延换钥」并入逐钥制废除（不再顺延、每把各测
     各的）；16 枪硬顶按钥计——每次 probeStation 调用（＝一
     把钥）独立一本预算账，站总枪数＝钥数×16 */
  async function probeStation(st, cred) {
    /* v2.5.3 无钥短路（用户点名）：站里一把钥都没有时不发任何
       请求、直接落「未检测到密钥」——不许再出现无钥站被记成
       接口异常/密钥被拒的假结论（探针式验钥同走此短路） */
    if (!callKeysOf(cred || {}, st).length && !(cred && cred.apiKey)) {
      return { ok: false, text: '未检测到密钥', noKey: true };
    }
    /* v2.5.3：New-API-User 的用户 ID 在探针总入口统一附带为
       probeUserId 标记（与 probeCredFor 同口径）——标记本身不
       发头，只有升档时 probeOnceAttemptRun 才真带上（裸头纪
       律不变）；此前只有验钥兜底路径带标记，批次/单站检测升
       档时缺这个头，AG 形站永远过不去 */
    if (cred && !cred.probeUserId && stationFamily(st) === 'newapi') {
      var puid = cred.userId || cred.webUserId;
      if (puid) cred = Object.assign({}, cred, { probeUserId: puid });
    }
    /* v2.4.0 多密钥：本函数按「一把钥」工作（cred.apiKey）；调用方
       若给的是整份凭据（keys 列表），这里取第一把补齐，保证直调
       也走通——检测连通的逐把循环仍由 testConnectivity 显式传钥 */
    if (cred && !cred.apiKey) {
      var fk = callKeysOf(cred, st);
      if (fk.length) cred = Object.assign({}, cred, { apiKey: fk[0] });
    }
    /* F4 + v3.9.7 并发隔离：每把钥独享独立 16 枪预算对象（挂在
       克隆后的 cred._budget 上），多站同时检测连通互不踩踏预算 */
    var _dl = (cred && cred._deadlineAt) ? cred._deadlineAt : (Date.now() + 25000);
    cred = Object.assign({}, cred || {}, { _budget: { left: PROBE_REQ_CAP, last: null, netFails: 0 }, _deadlineAt: _dl });
    var r = await probeStationWithKey(st, cred);
    r.keyUsed = cred && cred.apiKey;
    return r;
  }
  /* 单钥检测全程：挑模型名 → 阶段一首模型端点搜索 → 阶段二
     胜出端点内模型顺延（见函数内注）。预算由 probeStation 入
     口统一管，本函数不重置 */
  async function probeStationWithKey(st, cred) {
    if (probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
    /* v4.0.27 S14：已有自选测试模型（st.testModel）时直接按指定模型发起生成探测，不被 /models 目录失败阻断 */
    var models = st.testModel ? [st.testModel] : ((st.models && st.models.length) ? st.models : null);
    var pfWeb = false;
    if (!models) {
      var lr;
      if (cred && cred._budget) {
        if (cred._budget.left <= 0) return { ok: false, budgetOut: true, unconfirmed: true, text: '未确认 · 检测预算已用完' };
        cred._budget.left--;
      }
      try {
        lr = await keyFetch(st, effApiBase(st) + '/models', {
          headers: { 'Authorization': 'Bearer ' + cred.apiKey },
          timeoutMs: 5000
        });
      } catch (e) {
        if (probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
        return { ok: false, netFail: true, text: connNetFailText(null, e) };
      }
      if (probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
      if (!lr || lr.status === 0) return { ok: false, netFail: true, text: connNetFailText(lr, null) };
      if (lr.viaWeb) pfWeb = true;
      var needModelsUaEsc = !stationCustomUserAgent(st) && (connClientBlocked(lr.text) || connIdentityBlocked(lr.status, lr.text)
        || ((lr.status === 401 || lr.status === 403) && !keyRejectSemantics(lr)));
      if (needModelsUaEsc) {
        var mUas = uaOrderForModel(st, '', 'chat');
        for (var mui = 0; mui < mUas.length; mui++) {
          if (probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
          var mCandUa = mUas[mui];
          var escHeaders = Object.assign(
            { 'Authorization': 'Bearer ' + cred.apiKey, 'Accept': 'application/json' },
            buildClientIdentityHeaders(mCandUa, mCandUa.indexOf('claude-cli') === 0 ? 'messages' : 'chat', { uid: cred.probeUserId, veloera: !!st.veloera })
          );
          if (cred && cred._budget && cred._budget.left <= 0) break;
          try {
            if (cred && cred._budget) cred._budget.left--;
            var lr2 = await keyFetch(st, effApiBase(st) + '/models', { headers: escHeaders, timeoutMs: 5000 });
            if (lr2 && lr2.status) { lr = lr2; if (lr2.viaWeb) pfWeb = true; }
            if (lr && lr.ok) {
              persistLearnedHeader(st, '', '', mCandUa, {});
              break;
            }
            if (lr && (lr.status === 401 || lr.status === 403) && !keyRejectSemantics(lr) && !connClientBlocked(lr.text) && !connIdentityBlocked(lr.status, lr.text)) {
              var xhPre = Object.assign({}, escHeaders, { 'x-api-key': cred.apiKey, 'anthropic-version': '2023-06-01' });
              if (cred && cred._budget && cred._budget.left > 0) cred._budget.left--;
              var lrX = (cred && cred._budget && cred._budget.left < 0) ? null : await keyFetch(st, effApiBase(st) + '/models', { headers: xhPre, timeoutMs: 5000 });
              if (lrX && lrX.ok) { lr = lrX; persistLearnedHeader(st, '', '', mCandUa, {}); break; }
            }
          } catch (e) { typeof diagSwallow === 'function' && diagSwallow('05:1993', e); }
          if (lr && !connClientBlocked(lr.text) && !connIdentityBlocked(lr.status, lr.text) && lr.status !== 403) break;
        }
        if (probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
        if (connClientBlocked(lr.text) || connIdentityBlocked(lr.status, lr.text)) {
          return { ok: false, text: '不通 · 客户端身份被拒', web: pfWeb || undefined };
        }
      }
      if (lr.status === 401 || lr.status === 403) {
        return keyRejectSemantics(lr)
          ? { ok: false, text: '不通 · 密钥被拒' }
          : { ok: false, text: '不通 · 接口异常 ' + lr.status };
      }
      if (!lr.ok) return { ok: false, text: connApiErrText(lr.status, lr.text) };
      try {
        var j = JSON.parse(lr.text);
        /* v4.0.27 S5：冷启动连通目录复用通用 extractModelIdsFromJson 解析器 */
        models = typeof extractModelIdsFromJson === 'function' ? extractModelIdsFromJson(j) : [];
        if (!models.length) {
          var arr = (j && (j.data || j.models)) || [];
          if (Array.isArray(arr)) {
            models = arr.map(function (m) {
              return typeof m === 'string' ? m : (m && (m.id || m.model_name || m.name));
            }).filter(function (x) { return !!x; });
          }
        }
      } catch (e) {
        return { ok: false, text: connApiErrText(0, lr.text) };
      }
      if (!models.length) return { ok: false, text: connApiErrText(0, lr.text) };
      applyStationModelsCatalog(st, models, { complete: !lr.truncated, source: 'key' });
      models = (st.models || []).slice();
      if (!models.length && !st.testModel) return { ok: false, text: '模型均在已删除名单 · 未实测' };
      if (!st._isRunner) saveStations();
    }
    if (st.testModel) {
      models = [st.testModel];
    } else {
      /* v4.0.73：自动挑探针模型只在参与测通的类型里挑（chat/向量）；
         全站无参与类型（如纯生图站）保留原列表，首模型走不参与结论 */
      var chatOnlyMs = models.filter(function (m) {
        var k = (typeof modelKindOf === 'function') ? modelKindOf(m).kind : 'chat';
        if (k === 'embedding') return true;
        return k === 'chat' && (typeof isNonChatUtilityModel !== 'function' || !isNonChatUtilityModel(m));
      });
      if (chatOnlyMs.length) models = chatOnlyMs;
      if (typeof sortModelsForDisplayAndProbe === 'function') {
        models = sortModelsForDisplayAndProbe(models, st, st._acctRef || activeAcctOf(st));
      }
      var lastOkM = (probeAcctOf(st) && probeAcctOf(st).lastOkModel) || (probeSharedAllowed(st) ? st.lastOkModel : null);
      if (lastOkM && models.indexOf(lastOkM) > 0) {
        models = [lastOkM].concat(models.filter(function (m) { return m !== lastOkM; }));
      }
    }
    var order = probeEndpointOrder(st, models[0]);
    var tryN = Math.min(models.length, 3);
    var first = models[0];
    var located = null, verdict = null, verdictRank = -1;
    for (var ei = 0; ei < order.length; ei++) {
      if (probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
      var res = await probeWithEscalation(st, cred, first, order[ei],
        { reserveShots: ei === 0 ? 8 : (ei === 1 ? 4 : 0) });
      if (res.r.aborted || probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
      /* v4.0.74：站方明示只支持流式就落记忆，下次探针直接流式起手
         （哪怕本轮最终没通）；只写 stream 偏好，不动胜出组合字段 */
      if (res.streamOnly || res.r.needsStream) {
        var fkS = probeFamilySlotKey(first);
        var slotS = Object.assign({}, probeAcctCombo(st, fkS) || {}, { stream: true, streamOnly: true });
        probeSaveAcctCombo(st, fkS, slotS);
        if (probeSharedAllowed(st)) {
          var tgS = (st._isRunner && st._parentSt) ? st._parentSt : st;
          tgS.probeStream = true;
          var cacheS = Object.assign({}, (tgS.probeCache && typeof tgS.probeCache === 'object') ? tgS.probeCache : {});
          cacheS[fkS] = Object.assign({}, cacheS[fkS] || {}, { stream: true, streamOnly: true });
          tgS.probeCache = cacheS;
          if (tgS !== st) { st.probeStream = true; st.probeCache = cacheS; }
        }
        saveStations();
      }
      if (res.r.ok) {
        if (probeAcctOf(st)) probeAcctOf(st).lastOkModel = first;
        if (probeSharedAllowed(st)) st.lastOkModel = first;
        persistProbeCombo(st, order[ei], res, first);
        res.r.model = first;
        res.r.protocol = order[ei];
        if (pfWeb) res.r.web = true;
        return res.r;
      }
      /* v4.0.80：跨端点结论按排名取最优，不许最后一枪覆盖——
         次要端点 permDenied/dead 盖不住 chat/responses 的结果；
         permDenied 不再 hardStop（常是端点级误标，换端点继续） */
      var rkS = probeVerdictRank(res.r, order[ei]);
      if (rkS > verdictRank) { verdictRank = rkS; verdict = res.r; }
      if (res.r.dead) continue;
      /* 模型 404/权限是模型级问题：不整站定案，先换端点、再顺延模型 */
      var hardStop = !!(res.r.accountBanned || (res.r.upstreamUnavailable && !res.r.modelLevel) || res.r.timedOut || (res.r.rateLimited && !res.r.modelLevel) || res.r.keyRejected || (res.r.text && res.r.text.indexOf('密钥被拒') >= 0));
      if (!located) located = { ep: order[ei], path: res.path, dialect: res.dialect, stream: res.stream, compat: res.compat };
      if (hardStop) break;
      if (ei < 2 && !res.r.netFail && (res.r.apiErr || res.r.digest || res.r.unconfirmed || res.r.blocked || res.r.identity || res.r.permDenied || res.r.modelMissing)) continue;
      if (ei >= 2 && verdictRank <= 30 && (res.r.permDenied || res.r.dead || res.r.modelMissing)) continue;
      break;
    }
    if (!located) {
      if (!verdict) verdict = { ok: false, text: '不通 · 接口异常' };
      verdict.model = first;
      if (pfWeb) verdict.web = true;
      return verdict;
    }
    verdict.model = first;
    if (pfWeb) verdict.web = true;
    if (verdict.accountBanned && typeof syncAcctLoginState === 'function') {
      syncAcctLoginState(st, 'banned', { skipCred: true, reason: typeof extractBanReason === 'function' ? extractBanReason(verdict.text || '') : '账号已被封禁' });
    }
    if (verdict.accountBanned || verdict.keyRejected || verdict.upstreamUnavailable || verdict.rateLimited || verdict.timedOut || verdict.netFail) return verdict;
    var firstFk = probeFamilySlotKey(first);
    var isIdBlockOnly = !!(verdict.blocked || verdict.identity);
    if (isIdBlockOnly && !st.testModel && models.length > 1) {
      var diffFamM = models.filter(function (mx) { return probeFamilySlotKey(mx) !== firstFk; })[0];
      if (diffFamM) {
        var diffOrder = probeEndpointOrder(st, diffFamM);
        for (var dei = 0; dei < Math.min(2, diffOrder.length); dei++) {
          if (probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
          var rDiff = await probeWithEscalation(st, cred, diffFamM, diffOrder[dei], { reserveShots: dei === 0 ? 4 : 0 });
          if (rDiff.r.aborted || probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
          if (rDiff.r.ok) {
            if (probeAcctOf(st)) probeAcctOf(st).lastOkModel = diffFamM;
            if (probeSharedAllowed(st)) st.lastOkModel = diffFamM;
            persistProbeCombo(st, diffOrder[dei], rDiff, diffFamM);
            rDiff.r.model = diffFamM;
            rDiff.r.protocol = diffOrder[dei];
            if (pfWeb) rDiff.r.web = true;
            return rDiff.r;
          }
          if (!rDiff.r.dead) break;
        }
      }
      return verdict;
    }
    if (!(verdict.modelMissing || verdict.permDenied || verdict.safetyBlocked || verdict.modelMismatch || (verdict.apiErr && !verdict.dead))) return verdict;
    for (var mi = 1; mi < tryN; mi++) {
      if (probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
      var candM = models[mi];
      var r2 = await probeWithEscalation(st, cred, candM, located.ep,
        { pathLock: located.path, dialectFirst: located.dialect, streamLock: located.stream, compatLock: located.compat });
      if (r2.r.aborted || probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
      if (r2.r.ok) {
        if (probeAcctOf(st)) probeAcctOf(st).lastOkModel = candM;
        if (probeSharedAllowed(st)) st.lastOkModel = candM;
        persistProbeCombo(st, located.ep, r2, candM);
        r2.r.model = candM;
        r2.r.protocol = located.ep;
        if (pfWeb) r2.r.web = true;
        return r2.r;
      }
      /* v4.0.27 S15：顺延模型若明确返回协议不匹配（dead），在既有预算内对其他协议重新探测 */
      if (r2.r.dead) {
        var altOrder = probeEndpointOrder(st, candM).filter(function (eName) { return eName !== located.ep; });
        for (var ai = 0; ai < altOrder.length; ai++) {
          if (probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
          var rAlt = await probeWithEscalation(st, cred, candM, altOrder[ai]);
          if (rAlt.r.aborted || probeIsAborted(cred)) return { ok: false, aborted: true, text: probeAbortText(cred) };
          if (rAlt.r.ok) {
            if (probeAcctOf(st)) probeAcctOf(st).lastOkModel = candM;
        if (probeSharedAllowed(st)) st.lastOkModel = candM;
            persistProbeCombo(st, altOrder[ai], rAlt, candM);
            rAlt.r.model = candM;
            rAlt.r.protocol = altOrder[ai];
            if (pfWeb) rAlt.r.web = true;
            return rAlt.r;
          }
          r2 = rAlt;
          if (!rAlt.r.dead) break;
        }
      }
      r2.r.model = candM;
      if (!(r2.r.modelMissing || r2.r.permDenied || r2.r.safetyBlocked || r2.r.modelMismatch || (r2.r.apiErr && !r2.r.dead))) return r2.r;
      if (probeVerdictRank(r2.r, located.ep) >= probeVerdictRank(verdict, located.ep)) verdict = r2.r;
    }
    return verdict;
  }
  /* v2.5.3 检测留痕标记（结果行与详情「上次检测」行共用）：
     升档命中的挂「· 经 X 身份」（v2.5.1 旧口径）、裸头直通的挂
     「· 直连」、走了网页通道兜底的挂「· 网页通道」——档位一
     眼可辨，不许再出现全程伪装却看不出的情况 */
  function connMarks(e) {
    var s = '';
    if (e && e.ok && e.stream) s += ' · 流式';
    if (e && e.baseFixed) s += ' · 接口路径已自动修正';
    if (e && e.ua) s += ' · 经 ' + uaShortLabel(e.ua) + ' 身份';
    else if (e && e.ok && e.tier === 0) s += ' · 直连';
    if (e && e.web) s += ' · 网页通道';
    return s;
  }
async function onConnRowTap(idx) {
  var rows = connBatch.entries && connBatch.entries.length ? connBatch.entries : null;
  if (!rows || idx < 0 || idx >= rows.length) return;
  var e = rows[idx];
  if (!e || e.phase === 'head' || !e.phase || e.phase === 'doing') return;
  var detail = String(e.text || '') + connMarks(e);
  if (!detail) return;
  doHaptic('tick');
  if (typeof appConfirm === 'function') {
    var wantCopy = await appConfirm(detail, { title: (e.label || '检测结果') + ' · 完整详情', okText: '复制详情', cancelText: '关闭' });
    if (wantCopy && typeof copyText === 'function') copyText((e.label || '') + ': ' + detail, '已复制检测详情');
  } else {
    tipMsg((e.label || '') + ' · ' + detail);
  }
}
function renderConnList(force) {
  var _ov = document.getElementById('connOverlay');
  if (!force && _ov && !_ov.classList.contains('open')) return;
  var el = document.getElementById('connList');
  if (!el) return;
  /* v2.4.0 多密钥：结果行按「站 × 钥」展开（entries）——单钥站一行、
     与原版式无异；多钥站多行，行名带尾号区分。entries 还没建时
     （浮层刚打开）回落到按站的等待行 */
  var rows = connBatch.entries.length ? connBatch.entries : stations.map(function (st) {
    return { label: st.name, phase: '' };
  });
  var sig = rows.map(function (e) {
    return (e ? e.label : '') + (e && e.phase === 'head' ? '/h' : '') + (e && e.sub ? '/s' : '');
  }).join('|');
  if (el.getAttribute('data-sig') !== sig) {
    el.innerHTML = rows.map(function (e, idx) {
      if (e && e.phase === 'head') {
        return '<div class="ck-row head">' + ckRowShell(e.label) + '</div>';
      }
      return '<div class="ck-row' + (e && e.sub ? ' sub' : '') + '" style="cursor:pointer" onclick="onConnRowTap(' + idx + ')">' + ckRowShell(e ? e.label : '') + '</div>';
    }).join('');
    el.setAttribute('data-sig', sig);
  }
  var rowEls = el.querySelectorAll('.ck-row');
  rows.forEach(function (e, i) {
    var row = rowEls[i]; if (!row) return; if (e && e.phase === 'head') return;
    var _connStCls = e && e.ok ? 'ok' : (e && e.skipped ? '' : ((e && (e.existent || e.rateLimited || e.upstreamUnavailable)) ? 'warn' : 'err'));
    var right = (!e || !e.phase) ? ('<span class="ck-st">' + esc((e && e.staleModel && e.text) ? e.text : '等待中') + '</span>')
      : (e.phase === 'doing' ? '<span class="ck-st warn"><i class="mini-spin"></i>检测中…</span>'
        : ((e.phase === 'stopped' || e.stopped) ? '<span class="ck-st warn">已停止</span>' : '<span class="ck-st' + (_connStCls ? (' ' + _connStCls) : '') + '" title="' + esc(e.text + connMarks(e)) + '">' + esc(e.text) + esc(connMarks(e)) + '</span>'));
    ckSetRight(row, right);
  });
  var titleEl = document.getElementById('connTitle'), isAllModelsMode = connBatch.mode === 'allModels';
  if (titleEl) titleEl.textContent = isAllModelsMode ? '全目录逐模型验证' : '检测连通';
  var sub = document.getElementById('connSub'), activeRows = connBatch.entries.filter(function (e) { return e && e.phase !== 'head'; });
  var testedN = 0, okN = 0, noKeyN = 0, stoppedN = 0, skippedN = 0, disabledN = 0, wrappedN = 0;
  activeRows.forEach(function (e) {
    if (!e) return;
    if (e.stopped || e.phase === 'stopped') stoppedN++;
    else if (e.skipped && e.phase === 'done') { skippedN++; if (e.disabledSkip) disabledN++; }
    else if (e.noKey && (e.phase === 'done' || !connBatch.running)) noKeyN++;
    else if (e.phase === 'done' && e.untested) wrappedN++;
    else if (e.phase === 'done') { testedN++; if (e.ok) okN++; }
  });
  var totalN = Math.max(0, (connBatch.running ? (connBatch.total || activeRows.length) : (activeRows.length || connBatch.total || stations.length)) - skippedN);
  var settledN = Math.min(totalN, testedN + wrappedN + noKeyN);
  var wasStopped = !!(connBatch.stop || stoppedN > 0), remUntested = Math.max(0, totalN - settledN);
  var disSuffix = (disabledN ? (' · 停用跳过 ' + disabledN) : '') + ((skippedN - disabledN) > 0 ? (' · 不参与测通跳过 ' + (skippedN - disabledN) + '（不计分母）') : '');
  if (sub) {
    if (connBatch.running) sub.textContent = '已实测 ' + testedN + ' / ' + totalN + (isAllModelsMode ? (' · 畅通 ' + okN) : '') + (wrappedN ? (' · 跳过 ' + wrappedN) : '') + (noKeyN ? (' · 缺配置 ' + noKeyN) : '') + disSuffix;
    else if (wasStopped) sub.textContent = '已停止 · 实测 ' + testedN + '/' + totalN + (wrappedN ? (' · 跳过 ' + wrappedN) : '') + (noKeyN ? (' · 缺配置 ' + noKeyN) : '') + (remUntested ? (' · 未测 ' + remUntested) : '') + disSuffix;
    else if (totalN === 0 && disabledN > 0) sub.textContent = '未执行检测 · ' + disabledN + ' 个账号已停用';
    else if (testedN === 0 && noKeyN > 0) sub.textContent = '未执行检测 · 缺配置 ' + noKeyN + ' 项' + disSuffix;
    else if (testedN === 0 && wrappedN === 0) sub.textContent = '尚未检测' + disSuffix;
    else if (wrappedN > 0 || remUntested > 0 || noKeyN > 0 || disabledN > 0) {
      var sp = [(isAllModelsMode ? '验证完成 · 实测 ' : '已测 ') + testedN + '/' + totalN];
      if (isAllModelsMode) sp.push('畅通 ' + okN);
      if (wrappedN) sp.push('提前跳过 ' + wrappedN);
      if (noKeyN) sp.push('缺配置 ' + noKeyN);
      if (disabledN) sp.push('停用跳过 ' + disabledN);
      if (remUntested) sp.push('未测 ' + remUntested);
      sub.textContent = sp.join(' · ');
    }
    else sub.textContent = isAllModelsMode ? ('验证完成 · 畅通 ' + okN + ' / ' + totalN) : ('连通检测结果 · 已测 ' + testedN + '/' + totalN);
  }
  var doingEnt = connBatch.entries.filter(function (e) { return e && e.phase === 'doing'; })[0];
  var ratio = totalN ? Math.min(1, settledN / totalN) : (!connBatch.running && !wasStopped ? 1 : 0);
  var pf = document.getElementById('connProgFill'), pp = document.getElementById('connProgPct'), pl = document.getElementById('connProgLabel');
  if (pp) pp.textContent = Math.round(ratio * 100) + '%';
  if (pl) {
    if (connBatch.running) { var dn = doingEnt ? (doingEnt.targetModel ? (doingEnt.st ? (doingEnt.st.name + ' · ' + doingEnt.targetModel) : doingEnt.label) : (doingEnt.st ? doingEnt.st.name : doingEnt.label)) : ''; pl.textContent = dn ? ('正在检测：' + dn + '（' + settledN + '/' + totalN + '）') : ('已处理 ' + settledN + ' / ' + totalN); }
    else if (wasStopped) pl.textContent = '已停止 · 实测 ' + testedN + '/' + totalN + (wrappedN ? (' · 提前跳过 ' + wrappedN) : '') + (remUntested ? (' · 剩余未测 ' + remUntested) : '') + disSuffix;
    else if (totalN === 0 && disabledN > 0) pl.textContent = '相关账号已停用 · 跳过 ' + disabledN + ' 项';
    else if (testedN === 0 && noKeyN > 0) pl.textContent = '未执行检测 · 缺配置 ' + noKeyN + ' / ' + totalN + ' 项' + disSuffix;
    else if (testedN === 0 && wrappedN === 0) pl.textContent = '待检测 · 共 ' + totalN + ' 项' + disSuffix;
    else if (wrappedN > 0 || remUntested > 0 || noKeyN > 0 || disabledN > 0) {
      var pp2 = ['验证完成 · 实测 ' + testedN + '/' + totalN];
      if (isAllModelsMode) pp2.push('畅通 ' + okN);
      if (wrappedN) pp2.push('提前跳过 ' + wrappedN);
      if (noKeyN) pp2.push('缺配置 ' + noKeyN);
      if (disabledN) pp2.push('停用跳过 ' + disabledN);
      if (remUntested) pp2.push('未测 ' + remUntested);
      pl.textContent = pp2.join(' · ');
    }
    else pl.textContent = isAllModelsMode ? ('全目录验证完成 · 畅通 ' + okN + '/' + totalN + ' 项') : ('检测完成 · 共 ' + totalN + ' 项');
  }
  if (pf) { var _cnTf = 'scaleX(' + (connBatch.running ? Math.max(0.06, ratio) : ratio) + ')'; var _cnChg = pf.style.transform !== _cnTf; if (_cnChg) pf.style.transform = _cnTf; pf.classList.toggle('active', !!connBatch.running); pf.classList.toggle('done', !connBatch.running && totalN > 0 && settledN >= totalN && !wasStopped); if (_cnChg) pulseBarTrack(pf); }
  var csb = document.getElementById('connFootStopBtn'), crb = document.getElementById('connFootReBtn'), cab = document.getElementById('connFootAllModelsBtn');
  if (csb) csb.style.display = connBatch.running ? '' : 'none';
  if (crb) { crb.style.display = connBatch.running ? 'none' : ''; crb.textContent = isAllModelsMode ? '快速检测' : '重新检测'; }
  if (cab) { cab.style.display = connBatch.running ? 'none' : ''; cab.textContent = (isAllModelsMode && connBatch.scopeStationId) ? '重测本站目录' : '全目录验证'; }
}


  function openConnOverlay() {
    renderConnList(true);
    var cl = document.getElementById('connList');
    if (cl) cl.scrollTop = 0;
    var ov = document.getElementById('connOverlay');
    ov.classList.add('open');
    layerPush('conn');
    staggerModalRows(ov, '.ck-row');
  }
  function closeConnOverlay() {
    document.getElementById('connOverlay').classList.remove('open');
    layerPop('conn');
  }
  /* v2.5.3 详情页单站检测（用户点名）：只测当前站，走与总览批
     次完全同一套口径——逐钥单钥凭据探针（裸头起、升档、矩阵、
     16 枪顶）、无钥短路「未检测到密钥」、探针未通但通道验活改
     写「已验存在」结论、分级落账、connLog 留痕（详情「上次检
     测」行即时刷新）。与批次互斥：批次跑时钮禁用且本函数拒
     入，单站跑时批次拒入（testConnectivity 头部守卫） */
  function syncConnBatchFromSingle(st, acct, keyResults) {
    if (!connBatch.entries || !connBatch.entries.length) return;
    var aid = (acct && acct.id) || st.activeAcctId || 'default';
    var acctSum = connSummaryFromKeyResults(keyResults);
    connBatch.entries.forEach(function (ent) {
      if (!ent || !ent.st || ent.st.id !== st.id || ent.phase === 'head') return;
      if (ent.acct && ent.acct.id !== aid) return;
      ent.untested = false;
      if (!keyResults.length) {
        ent.phase = 'done'; ent.ok = false; ent.noKey = true; ent.text = '未检测到密钥';
        ent.ua = null; ent.tier = null; ent.web = false; ent.stream = false; ent.ms = 0; ent.model = null; ent.respModel = null;
        return;
      }
      if (ent.targetModel) return;
      if (ent.keyIdx === undefined) {
        ent.phase = 'done'; ent.stopped = false; ent.staleModel = false; ent.ok = !!acctSum.ok; ent.noKey = !!acctSum.noKey; ent.existent = !!acctSum.existent;
        ent.ms = acctSum.ms || 0; ent.ua = acctSum.ua || null; ent.tier = acctSum.tier; ent.web = !!acctSum.web; ent.stream = !!acctSum.stream;
        ent.model = acctSum.model || null; ent.respModel = acctSum.respModel || null; ent.text = formatConnRowText(acctSum); return;
      }
      var kr = keyResults[ent.keyIdx] || keyResults[0]; if (!kr) return;
      ent.phase = 'done'; ent.stopped = false; ent.staleModel = false; ent.ok = !!kr.ok; ent.ms = kr.ms || 0; ent.ua = kr.ua || null; ent.tier = kr.tier;
      ent.web = !!kr.web; ent.stream = !!kr.stream; ent.model = kr.model || null; ent.respModel = kr.respModel || null; ent.existent = !!kr.existent; ent.text = formatConnRowText(kr);
    });
    renderConnList();
  }
  /* v3.9.7 详情页「检测连通」支持多站/多账号同时并发点击：
     每个账号独占独立 runner、独立进度条 detailConnProgs[ak] 与独立 16 枪预算，
     在 A 站点击后切到 B 站可立即点击并发运行，互不灰掉、互不串结果、不抢切页面 */
  /* 统一连通状态单一数据源同步：无论来自单站检测、逐模型验证、助手探测还是实测对话成功，
     均同步回写 _modelVerifyMap、connSummary、connLog（「上次检测」）与 keyMeta(callable) */
  function syncConnFromModelProbe(st, acct, model, info, opts) {
    if (!st || !model || !info) return;
    opts = opts || {};
    var realSt = (st._isRunner && st._parentSt) ? st._parentSt : st;
    var a = acct || (st._isRunner ? st._acctRef : activeAcctOf(realSt));
    if (!a) return;
    var ak = acctKeyOf(realSt, a);
    var nowAt = Number(info.at) || Date.now();
    var ok = !!info.ok;
    var ms = Math.max(0, Number(info.ms) || 0);
    if (!realSt._modelVerifyMap) realSt._modelVerifyMap = {};
    if (!realSt._modelVerifyMap[ak]) realSt._modelVerifyMap[ak] = {};
    var _prevVmSync = realSt._modelVerifyMap[ak][model];
    var _probeSnapSync = info.probe || info._probeSlot || (_prevVmSync && _prevVmSync.probe) || null;
    realSt._modelVerifyMap[ak][model] = {
      ok: ok, skipped: !!info.skipped, ms: ms, stream: !!info.stream,
      protocol: info.protocol || (_probeSnapSync && _probeSnapSync.shape) || null,
      probe: _probeSnapSync,
      respModel: info.respModel || model, text: ok ? '' : String(info.text || '').slice(0, 72), at: nowAt
    };
    if (ok && typeof scheduleGatewayRouteSync === 'function') scheduleGatewayRouteSync();
    var vst = makeAcctRunner(realSt, a);
    var curTarget = a.testModel || (realSt.activeAcctId === a.id ? realSt.testModel : null);
    var curSum = connSummaryOf(vst);
    var shouldPromoteStation = !!opts.forceStation || (curTarget && curTarget === model) || (ok && (!curSum || !curSum.ok));
    if (shouldPromoteStation) {
      var cred = getCred(vst) || {};
      var ks = callKeysOf(cred);
      var kIdx = (typeof opts.keyIdx === 'number' && opts.keyIdx >= 0) ? opts.keyIdx : 0;
      if (ok && keysOf(cred).length) {
        noteKeyResult(vst, Math.min(kIdx, keysOf(cred).length - 1), 'ok', info.web ? 'probe+web' : undefined, 'callable');
      }
      var resObj = {
        ok: ok, skipped: !!info.skipped, existent: false,
        reason: ok ? '' : String(info.text || '接口异常').replace(/^不通 · /, ''),
        text: ok ? ('连通 · ' + (ms ? ((ms / 1000).toFixed(1) + 's') : '可用')) : (info.text || '不通 · 接口异常'),
        ua: info.ua || null, tier: (info.tier === 0 || info.tier === 2) ? info.tier : null,
        web: !!info.web, stream: !!info.stream, model: model, respModel: info.respModel || null, ms: ms
      };
      setConnSummary(vst, connSummaryFromKeyResults([resObj]));
      pushConnLog(vst, {
        tail: ks[kIdx] ? keyTail(ks[kIdx]) : null,
        ok: ok, skipped: info.skipped || undefined,
        cat: ok ? '连通' : (info.skipped ? (info.text || '模型自测') : resObj.reason),
        model: model, respModel: info.respModel || null, ua: info.ua || null,
        tier: resObj.tier, web: info.web || undefined, stream: info.stream || undefined,
        ms: ms, at: nowAt
      });
      if (!opts.noUi) {
        syncDetailInPlace(realSt.id);
        syncOverviewInPlace(true);
      }
    }
  }
  function stopOneConn(id) {
    var st = byId(id);
    if (!st) return;
    var actA = activeAcctOf(st);
    var ak = acctKeyOf(st, actA);
    var rec = connSingles[ak];
    if (!rec) return;
    if (rec.stopping) { tipMsg(acctDisplayName(st, actA) + ' · 正在停止，稍候再测'); return; }
    rec.stopping = true; connDrainingByAcct[ak] = Date.now(); connGenByAcct[ak] = (connGenByAcct[ak] || 0) + 1;
    if (rec.abort) rec.abort.stop();
    /* 不立即删 busy：底层探针收尾前不放行重开，防僵尸探针并发重复计费；
       testOneConn finally 负责清理 */
    syncDetailInPlace(id);
    tipMsg(acctDisplayName(st, actA) + ' · 已停止连通检测（收尾中）');
  }
  async function testOneConn(id) {
    var st = byId(id);
    if (!st) return;
    var actA = activeAcctOf(st);
    if (typeof isAcctBanned === 'function' && isAcctBanned(st, actA)) {
      tipMsg(acctDisplayName(st, actA) + ' · 该账号已被封禁，不执行连通性检测');
      return;
    }
    if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st, actA)) {
      tipMsg(acctDisplayName(st, actA) + ' · 该账号已停用（仅保留签到），不执行连通性检测');
      return;
    }
    var ak = acctKeyOf(st, actA);
    if (connSingles[ak]) { stopOneConn(id); return; }
    if (connDrainingByAcct[ak] && !connSingles[ak]) {
      // 安全 TTL 兜底：若已无活跃批次或超过 30 秒则自愈清理，绝不永久锁死单站测通
      if (!connBatch.running || (Date.now() - Number(connDrainingByAcct[ak] || 0)) > 30000) {
        delete connDrainingByAcct[ak];
      } else {
        tipMsg('该账号上一轮检测收尾中 · 稍候再测'); return;
      }
    }
    if (connBatch.running && (connBatch.entries||[]).some(function(e){return e&&e.st&&e.acct&&acctKeyOf(e.st,e.acct)===ak;})) { tipMsg('该账号正在批次检测中 · 稍等再测'); return; }
    if (window.MuseBridge && typeof MuseBridge.clearDnsCache === 'function') { try { MuseBridge.clearDnsCache(); } catch (eD) { typeof diagSwallow === 'function' && diagSwallow('05:2419', eD); } }
    var sCtl = makeBatchAbort();
    connSingles[ak] = { id: id, acctId: actA.id, startedAt: Date.now(), abort: sCtl };
    var vst = makeAcctRunner(st, actA);
    vst._connGen = connGenByAcct[ak] || 0; vst._connAk = ak;
    var cred = getCred(vst) || {};
    var keys = callKeysOf(cred, vst);
    var realKeyCount = keysOf(cred).length;
    detailConnProgs[ak] = {
      active: true, id: id, done: 0, total: Math.max(1, keys.length),
      label: keys.length > 1 ? ('并发检测 ' + keys.length + ' 把密钥…') : ('正在检测 ' + (vst.testModel || '连通性') + '…')
    };
    syncDetailInPlace(id);
    var summary = '';
    var keyResults = [];
    var connSumSingle = null;
    try {
      if (!keys.length) {
        pushConnLog(vst, {
          tail: null, ok: false, cat: '未检测到密钥',
          model: null, ua: null, tier: null, ms: 0, at: Date.now()
        });
        summary = '未检测到密钥';
      } else {
        if (keys.length > 1 && !(vst.models && vst.models.length)) {
          try { var mPre = await sCtl.race(fetchModels(vst, cred)); if (mPre && mPre !== BATCH_ABORTED) applyStationModelsCatalog(vst, mPre, { source: 'key' }); } catch (eM) { typeof diagSwallow === 'function' && diagSwallow('05:2443', eM); }
        }
        var resSlots = new Array(keys.length);
        var lineSlots = new Array(keys.length);
        var kiNext = 0, kiDone = 0;
        async function testOneKeyWorker() {
          while (kiNext < keys.length && !sCtl.stopped) {
            var ki = kiNext++;
            var t0 = Date.now();
            var keyCred = Object.assign({}, cred, { apiKey: keys[ki], keys: [keys[ki]], _abort: sCtl, _deadlineAt: Date.now() + 25000 });
            var r;
            try { r = await sCtl.race(probeStation(vst, keyCred)); }
            catch (e) { r = { ok: false, text: '不通 · 接口异常' + (e && e.message ? (' · ' + String(e.message).slice(0, 80)) : '') }; }
            if (r === BATCH_ABORTED || sCtl.stopped) break;
            if (r && r.aborted) { resSlots[ki] = r; lineSlots[ki] = (r.text || '测通超时'); kiDone++; continue; }
            var text = r.text, existent = false;
            var reasonRaw = String(r.text || '').replace(/^不通 · /, '');
            if (r.ok) {
              if (ki < realKeyCount) noteKeyResult(vst, ki, 'ok', r.web ? 'probe+web' : undefined, 'callable');
            } else if (r.keyRejected || (r.text && r.text.indexOf('密钥被拒') >= 0)) {
              if (ki < realKeyCount) noteKeyResult(vst, ki, 'rejected', 'authDead');
            } else if (!r.accountBanned && !r.skipped && !r.netFail && !r.timedOut && !(r.text && r.text.indexOf('网络不通') >= 0)) {
              var kcv = null;
              try { kcv = await sCtl.race(keyChannelVerify(vst, keys[ki])); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('05:2466', e2); }
              if (kcv === BATCH_ABORTED || sCtl.stopped) break;
              if (kcv && kcv.verdict === 'ok') {
                text = '已验存在 · 探针未通（' + reasonRaw + '）';
                existent = true;
                if (kcv.web) r.web = true;
                if (ki < realKeyCount) {
                  noteKeyResult(vst, ki, 'ok',
                    kcv.web && kcv.via ? kcv.via + '+web' : kcv.via, 'existent');
                }
              }
            }
            var msElapsed = Date.now() - t0;
            var tierVal = (r.tier === 0 || r.tier === 2) ? r.tier : null;
            if (r.model) {
              if (!st._modelVerifyMap) st._modelVerifyMap = {};
              if (!st._modelVerifyMap[ak]) st._modelVerifyMap[ak] = {};
              // 多把密钥并发测同一模型：本轮已有 ok 结果时不许被后回来的死钥 fail 覆盖
              var prevVm = st._modelVerifyMap[ak][r.model];
              var prevOkSameRun = !!(prevVm && prevVm.ok && prevVm.at && prevVm.at >= connSingles[ak].startedAt);
              if (r.ok || !prevOkSameRun) {
                st._modelVerifyMap[ak][r.model] = {
                  ok: !!r.ok, skipped: !!r.skipped, ms: msElapsed, stream: !!r.stream, web: !!r.web,
                  protocol: r.protocol || null,
                  probe: r._probeSlot || (prevVm && prevVm.probe) || null,
                  keyTail: (r.ok && keys[ki]) ? keyTail(keys[ki]) : null,
                  respModel: r.respModel || r.model, text: r.ok ? '' : String(r.text || '').slice(0, 72), at: Date.now()
                };
                if (r.ok && typeof scheduleGatewayRouteSync === 'function') scheduleGatewayRouteSync();
              }
            }
            pushConnLog(vst, {
              tail: keyTail(keys[ki]), ok: !!r.ok, skipped: r.skipped || undefined,
              cat: existent ? '已验存在' : (r.ok ? '连通' : (r.skipped ? (r.text || '模型自测') : reasonRaw)),
              model: r.model || null, respModel: r.respModel || null, ua: r.ua || null,
              tier: tierVal, web: r.web || undefined, stream: r.stream || undefined,
              ms: msElapsed, at: Date.now()
            });
            resSlots[ki] = {
              ok: !!r.ok, existent: existent, skipped: !!r.skipped,
              upstreamUnavailable: !!r.upstreamUnavailable, rateLimited: !!r.rateLimited,
              reason: reasonRaw, text: existent ? text : r.text, ua: r.ua || null, tier: tierVal,
              web: !!r.web, stream: !!r.stream, model: r.model || null, respModel: r.respModel || null, ms: msElapsed
            };
            var ln = (existent ? text : r.text) +
              connMarks({ ok: !!r.ok, ua: r.ua || null, tier: tierVal, web: !!r.web, stream: !!r.stream });
            if (keys.length > 1) ln = '钥 …' + keyTail(keys[ki]) + ' ' + ln;
            lineSlots[ki] = ln;
            kiDone++;
            if (detailConnProgs[ak]) {
              detailConnProgs[ak].done = kiDone;
              detailConnProgs[ak].label = keys.length > 1 ? ('已完成 ' + kiDone + ' / ' + keys.length + ' 把密钥') : '检测完成';
              syncDetailInPlace(id);
            }
          }
        }
        var kwPool = [];
        for (var kw = 0; kw < Math.min(3, keys.length); kw++) kwPool.push(testOneKeyWorker());
        await Promise.all(kwPool);
        for (var kIdx = 0; kIdx < keys.length; kIdx++) {
          if (resSlots[kIdx]) keyResults.push(resSlots[kIdx]);
          if (lineSlots[kIdx]) summary = summary ? (summary + '；' + lineSlots[kIdx]) : lineSlots[kIdx];
        }
      }
      if (!sCtl.stopped && (keyResults.length || !keys.length)) {
        connSumSingle = connSummaryFromKeyResults(keyResults);
        setConnSummary(vst, connSumSingle);
        if (byId(id)) commitAcctRunner(vst, { skipFields: ['testModel', 'testModelStale', 'testModelPendingVerify'] });
      }
    } finally {
      delete detailConnProgs[ak];
      if (connSingles[ak] && connSingles[ak].abort === sCtl) delete connSingles[ak];
      delete connDrainingByAcct[ak];
    }
    if (!byId(id)) return;
    if (!sCtl.stopped) syncConnBatchFromSingle(st, actA, keyResults);
    syncDetailInPlace(id);
    syncOverviewInPlace(true);
    syncToolsBodyInPlace();
    syncNativeMetaToAndroid(true);
    if (typeof syncGatewayRoutesNow === 'function') syncGatewayRoutesNow();
    if (!sCtl.stopped && summary) {
      var connTipType = (connSumSingle && connSumSingle.skipped) ? 'info'
        : ((connSumSingle && connSumSingle.ok)
          ? ((connSumSingle.totalKeys > 1 && connSumSingle.okCount < connSumSingle.totalKeys) ? 'warn' : 'ok')
          : 'err');
      tipMsg(acctDisplayName(st, actA) + ' · ' + summary, 0, connTipType);
    }
  }
  function stopConnBatch() {
    if (!connBatch.running) return;
    connBatch.stop = true; (connBatch.entries || []).forEach(function (e) { if (e && e.st && e.acct) { var _dak = acctKeyOf(e.st, e.acct); connDrainingByAcct[_dak] = Date.now(); connGenByAcct[_dak] = (connGenByAcct[_dak] || 0) + 1; } });
    if (connBatch.abort) connBatch.abort.stop();
    cancelNativeActiveOps({ webAct: false, http: true, exclude: 'conn' });
    (connBatch.entries || []).forEach(function (ent) {
      if (ent && ent.phase !== 'head' && ent.phase !== 'done' && ent.phase !== 'stopped') {
        ent.phase = 'stopped'; ent.ok = false; ent.stopped = true; ent.text = '已停止';
      }
    });
    renderConnList();
    tipMsg('已停止连通检测');
  }
  async function testConnectivity() {
    if (connBatch.running) { openConnOverlay(); return; }
    if (Object.keys(connDrainingByAcct).length && Object.keys(connSingles).length === 0 && !connBatch.running) { /* 仅同账号收尾不禁全站批次 */ }
    if (isAnyModalOpen()) return;
    if (refreshing) return enqueueAfterRefresh('检测连通性', testConnectivity);
    if (ckBatch.running) { tipMsg('正在签到中 · 稍等再检测'); return; }
    if (keyBatch.running) { tipMsg('正在获取密钥 · 稍等再检测'); return; }
    if (ckStatBatch.running) { tipMsg('正在核验签到状态 · 稍等再检测'); return; }
    if (modelsBatch.running) { tipMsg('正在拉取模型 · 稍等再检测'); return; }
    if (reloginBatch.running) { tipMsg('正在重登恢复 · 稍等再检测'); return; }
    if (anyCkSingleRunning() || anyRefreshOneRunning()) { tipMsg('单站任务进行中 · 稍等再检测'); return; }
    if (window.MuseBridge && typeof MuseBridge.clearDnsCache === 'function') { try { MuseBridge.clearDnsCache(); } catch (eDb) { typeof diagSwallow === 'function' && diagSwallow('05:2568', eDb); } }
    var cCtl = makeBatchAbort();
    connBatch = { running: true, stop: false, abort: cCtl, mode: 'quick', scopeStationId: null, startedAt: Date.now(), entries: [], total: 0 };
    taskKeepAliveAcquire('镜站 · 连通检测运行中');
    var disabledSkipN = 0, bannedSkipN = 0, runnableN = 0;
    stations.forEach(function (s2) {
      var accts = ensureAccounts(s2);
      var isMultiA = accts.length > 1;
      var stRows = [];
      accts.forEach(function (a) {
        var aLbl = isMultiA ? (a.label || '主号') : s2.name;
        if (typeof isAcctBanned === 'function' && isAcctBanned(s2, a)) {
          bannedSkipN++;
          stRows.push({ label: aLbl, phase: 'done', ok: false, skipped: true, disabledSkip: true, text: '该账号已封禁 · 跳过', st: s2, acct: a, sub: isMultiA });
          return;
        }
        if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(s2, a)) {
          disabledSkipN++;
          stRows.push({ label: aLbl, phase: 'done', ok: false, skipped: true, disabledSkip: true, text: '该账号已停用 · 跳过', st: s2, acct: a, sub: isMultiA });
          return;
        }
        if (connSingles[acctKeyOf(s2, a)]) return;
        var ks = callKeysOf(getCredFor(s2, a) || {}, s2);
        runnableN++;
        if (!ks.length) {
          stRows.push({ label: aLbl, phase: '', noKey: true, st: s2, acct: a, sub: isMultiA });
        } else if (ks.length === 1) {
          stRows.push({ label: aLbl, phase: '', st: s2, acct: a, keyIdx: 0, sub: isMultiA });
        } else {
          if (!isMultiA) stRows.push({ label: s2.name, phase: 'head', st: s2 });
          ks.forEach(function (k, ki) {
            stRows.push({
              label: (isMultiA ? (aLbl + ' · ') : '') + '钥 …' + keyTail(k),
              phase: '', st: s2, acct: a, keyIdx: ki, sub: true
            });
          });
        }
      });
      if (stRows.length) {
        if (isMultiA) connBatch.entries.push({ label: s2.name + ' · ' + accts.length + ' 账号', phase: 'head', st: s2 });
        stRows.forEach(function (r0) { connBatch.entries.push(r0); });
      }
    });
    if (runnableN === 0) {
      connBatch.running = false; connBatch.abort = null;
      taskKeepAliveRelease();
      if (disabledSkipN > 0 || bannedSkipN > 0) {
        tipMsg('所有账号均已停用或封禁，未执行连通检测');
      } else {
        tipMsg('暂无可检测账号');
      }
      return;
    }
    if (disabledSkipN > 0) {
      tipMsg('已跳过 ' + disabledSkipN + ' 个已停用账号，不参与连通检测');
    }
    connBatch.total = connBatch.entries.filter(function (e) {
      return e.phase !== 'head';
    }).length;
    openConnOverlay();
    try {
      var connGroups = [], connBySt = {};
      connBatch.entries.forEach(function (ent) {
        if (!ent || ent.phase === 'head' || ent.skipped || !ent.st) return;
        var sid = siteOrigin(ent.st) || ent.st.id;
        if (!connBySt[sid]) { connBySt[sid] = []; connGroups.push(connBySt[sid]); }
        connBySt[sid].push(ent);
      });
      var _connListRaf = null, _connListLastAt = 0, _connListTrailT = null;
      function scheduleConnList() {
        /* 全局流畅:测速列表全表扫描最多4次/秒,尾随补齐 */
        var _waitConn = 250 - (Date.now() - _connListLastAt);
        if (_waitConn > 0) {
          if (!_connListTrailT) _connListTrailT = setTimeout(function () { _connListTrailT = null; scheduleConnList(); }, _waitConn);
          return;
        }
        if (_connListRaf) return;
        _connListRaf = requestAnimationFrame(function () { _connListRaf = null; _connListLastAt = Date.now(); renderConnList(); });
      }
      var cgNext = 0;
      async function connWorker() {
        while (cgNext < connGroups.length && !cCtl.stopped) {
          var grp = connGroups[cgNext++];
          var stDone = grp[0].st;
          if (grp.length > 1 && !(stDone.models && stDone.models.length)) {
            var firstKeyEnt = grp.filter(function (x) { return !x.noKey; })[0];
            if (firstKeyEnt) {
              var vstPre = makeAcctRunner(stDone, firstKeyEnt.acct || activeAcctOf(stDone));
              try { var mp = await cCtl.race(fetchModels(vstPre, getCred(vstPre) || {})); if (mp && mp !== BATCH_ABORTED) { applyStationModelsCatalog(vstPre, mp, { complete: true, source: 'key' }); applyStationModelsCatalog(stDone, mp, { complete: true, source: 'key' }); } } catch (eM2) { typeof diagSwallow === 'function' && diagSwallow('05:2650', eM2); }
            }
          }
          var acctChunks = [], acctChunkMap = {};
          grp.forEach(function (ent0) {
            var st0 = ent0.st || stDone;
            var a0 = ent0.acct || activeAcctOf(st0);
            var ak0 = acctKeyOf(st0, a0);
            if (!acctChunkMap[ak0]) { acctChunkMap[ak0] = []; acctChunks.push(acctChunkMap[ak0]); }
            acctChunkMap[ak0].push(ent0);
          });
          for (var aci = 0; aci < acctChunks.length && !cCtl.stopped; aci++) {
            var chunk = acctChunks[aci];
            var giNext = 0;
            async function keyItemWorker() {
              while (giNext < chunk.length && !cCtl.stopped) {
                var ent = chunk[giNext++];
                var st = ent.st;
                var acct = ent.acct || activeAcctOf(st);
                var vst = makeAcctRunner(st, acct);
                var cred = getCred(vst) || {};
                if (ent.noKey) {
                  ent.phase = 'done';
                  ent.ok = false;
                  ent.text = '未检测到密钥';
                  pushConnLog(vst, {
                    tail: null, ok: false, cat: '未检测到密钥',
                    model: null, ua: null, tier: null, ms: 0, at: Date.now()
                  });
                  commitAcctRunner(vst);
                  scheduleConnList();
                  continue;
                }
                var ki = ent.keyIdx;
                var keys = callKeysOf(cred, vst);
                ent.phase = 'doing';
                scheduleConnList();
                var t0 = Date.now();
                var keyCred = Object.assign({}, cred, { apiKey: keys[ki], keys: [keys[ki]], _abort: cCtl });
                var r;
                try { r = await cCtl.race(probeStation(vst, keyCred)); }
                catch (e) { r = { ok: false, text: '不通 · 接口异常' + (e && e.message ? (' · ' + String(e.message).slice(0, 80)) : '') }; }
                if (r === BATCH_ABORTED || (r && r.aborted) || cCtl.stopped) { ent.phase = 'stopped'; ent.ok = false; ent.stopped = true; ent.text = '已停止'; scheduleConnList(); break; }
                ent.phase = 'done'; ent.untested = false; ent.stopped = false; ent.ok = r.ok; ent.skipped = !!r.skipped; ent.ms = r.skipped ? 0 : Math.max(1, Date.now() - t0);
                ent.model = r.model || null; ent.respModel = r.respModel || null;
                ent.rawReason = String(r.text || '').replace(/^不通 · /, '');
                ent.upstreamUnavailable = !!r.upstreamUnavailable;
                ent.rateLimited = !!r.rateLimited;
                ent.text = formatConnRowText({ ok: !!r.ok, ms: ent.ms, model: ent.model, respModel: ent.respModel, text: r.text });
                ent.ua = r.ua || null;
                ent.tier = (r.tier === 0 || r.tier === 2) ? r.tier : null;
                ent.web = !!r.web;
                ent.stream = !!r.stream;
                if (r.ok) {
                  noteKeyResult(vst, ki, 'ok', r.web ? 'probe+web' : undefined, 'callable');
                } else if (r.keyRejected || (r.text && r.text.indexOf('密钥被拒') >= 0)) {
                  noteKeyResult(vst, ki, 'rejected', 'authDead');
                } else if (!r.accountBanned && !r.skipped && !r.netFail && !r.timedOut && !(r.text && r.text.indexOf('网络不通') >= 0)) {
                  var kcv = null;
                  try { kcv = await cCtl.race(keyChannelVerify(vst, keys[ki])); } catch (e2) { typeof diagSwallow === 'function' && diagSwallow('05:2709', e2); }
                  if (kcv === BATCH_ABORTED || cCtl.stopped) {
                    ent.phase = 'stopped'; ent.ok = false; ent.stopped = true; ent.text = '已停止';
                    scheduleConnList(); break;
                  }
                  if (kcv && kcv.verdict === 'ok') {
                    var reason = String(r.text || '').replace(/^不通 · /, '');
                    ent.rawReason = reason;
                    var mdlSfx = (ent.model && reason.indexOf(ent.model) < 0) ? (' · ' + ent.model) : '';
                    ent.text = '已验存在 · 探针未通（' + reason + mdlSfx + '）';
                    ent.existent = true;
                    if (kcv.web) ent.web = true;
                    noteKeyResult(vst, ki, 'ok',
                      kcv.web && kcv.via ? kcv.via + '+web' : kcv.via, 'existent');
                  }
                }
                if (r.model) {
                  var akBatch = acctKeyOf(st, acct);
                  if (!st._modelVerifyMap) st._modelVerifyMap = {};
                  if (!st._modelVerifyMap[akBatch]) st._modelVerifyMap[akBatch] = {};
                  var prevVmB = st._modelVerifyMap[akBatch][r.model];
                  var prevOkBatch = !!(prevVmB && prevVmB.ok && prevVmB.at && prevVmB.at >= (connBatch.startedAt || 0));
                  if (r.ok || !prevOkBatch) {
                    st._modelVerifyMap[akBatch][r.model] = {
                      ok: !!r.ok, skipped: !!r.skipped, ms: ent.ms, stream: !!r.stream, web: !!r.web,
                      protocol: r.protocol || null,
                      probe: r._probeSlot || (prevVmB && prevVmB.probe) || null,
                      keyTail: (r.ok && keys[ki]) ? keyTail(keys[ki]) : null,
                      respModel: r.respModel || r.model, text: r.ok ? '' : String(r.text || '').slice(0, 72), at: Date.now()
                    };
                    if (r.ok && typeof scheduleGatewayRouteSync === 'function') scheduleGatewayRouteSync();
                  }
                }
                pushConnLog(vst, {
                  tail: keyTail(keys[ki]), ok: !!r.ok, skipped: r.skipped || undefined,
                  cat: ent.existent ? '已验存在'
                    : (r.ok ? '连通' : (r.skipped ? (r.text || '模型自测') : String(r.text || '').replace(/^不通 · /, ''))),
                  model: r.model || null, respModel: r.respModel || null, ua: r.ua || null,
                  tier: ent.tier, web: ent.web || undefined, stream: ent.stream || undefined,
                  ms: Date.now() - t0, at: Date.now()
                });
                commitAcctRunner(vst, { skipFields: ['testModel', 'testModelStale', 'testModelPendingVerify'] });
                scheduleConnList();
              }
            }
            var kiWs = [];
            for (var kw2 = 0; kw2 < Math.min(3, chunk.length); kw2++) kiWs.push(keyItemWorker());
            await Promise.all(kiWs);
          }
          var byA = {};
          grp.forEach(function (e) {
            if (!e || e.phase !== 'done' || e.stopped) return;
            var stE = e.st || stDone;
            var a = e.acct || activeAcctOf(stE);
            var ak = acctKeyOf(stE, a);
            if (!byA[ak]) byA[ak] = { st: stE, a: a, items: [], hasAny: false };
            byA[ak].hasAny = true;
            if (!e.noKey) {
              byA[ak].items.push({
                ok: !!e.ok, existent: !!e.existent, skipped: !!e.skipped,
                upstreamUnavailable: !!e.upstreamUnavailable, rateLimited: !!e.rateLimited,
                reason: e.rawReason || String(e.text || '').replace(/^不通 · /, '').replace(/^已验存在 · 探针未通（|）$/g, ''),
                text: e.text, ua: e.ua || null, tier: e.tier, web: !!e.web,
                stream: !!e.stream, model: e.model || null, respModel: e.respModel || null, ms: e.ms || 0
              });
            }
          });
          Object.keys(byA).forEach(function (ak) {
            if (!byA[ak].hasAny) return;
            var vstS = makeAcctRunner(byA[ak].st, byA[ak].a);
            setConnSummary(vstS, connSummaryFromKeyResults(byA[ak].items));
            commitAcctRunner(vstS, { skipFields: ['testModel', 'testModelStale', 'testModelPendingVerify'] });
          });
        }
      }
      var cws = [];
      for (var cw = 0; cw < Math.min(8, connGroups.length); cw++) cws.push(connWorker());
      await Promise.all(cws);
      flushSaveStations();
    } finally {
      (connBatch.entries || []).forEach(function (e) {
        if (e && e.st && e.acct) delete connDrainingByAcct[acctKeyOf(e.st, e.acct)];
      });
      connBatch.running = false;
      connBatch.abort = null;
      taskKeepAliveRelease();
      syncNativeMetaToAndroid(true);
      /* GW403 联动：检测结果（ok/fail）必须立即推网关路由，
         否则网关还按旧 verified 选已删分组的死钥。 */
      if (typeof syncGatewayRoutesNow === 'function') syncGatewayRoutesNow();
      renderAll(null);
      renderConnList();
      flushQueuedShortcut();
    }
  }
  async function probeExplicitModelWithKey(st, cred, modelName) {
    if (probeIsAborted(cred)) return { ok: false, aborted: true, model: modelName, text: probeAbortText(cred) };
    var puidM = (cred && cred.probeUserId) || ((stationFamily(st) === 'newapi' && cred) ? (cred.userId || cred.webUserId || '') : '');
    var _dlM = (cred && cred._deadlineAt) ? cred._deadlineAt : (Date.now() + 60000);
    var c = Object.assign({}, cred || {}, { _budget: { left: PROBE_REQ_CAP * 2, last: null, netFails: 0 }, _deadlineAt: _dlM }, puidM ? { probeUserId: puidM } : {}), order = probeEndpointOrder(st, modelName), verdict = null, verdictRank = -1;
    for (var ei = 0; ei < order.length; ei++) {
      if (probeIsAborted(c)) return { ok: false, aborted: true, model: modelName, text: probeAbortText(c) };
      var res = await probeWithEscalation(st, c, modelName, order[ei],
        { reserveShots: ei === 0 ? 8 : (ei === 1 ? 4 : 0) });
      if (res.r.aborted || probeIsAborted(c)) return { ok: false, aborted: true, model: modelName, text: probeAbortText(c) };
      /* v4.0.80：全目录验证同样落 streamOnly 记忆，下个模型直接流式起手 */
      if (res.streamOnly || res.r.needsStream) {
        var fkE = probeFamilySlotKey(modelName);
        var slotE = Object.assign({}, probeAcctCombo(st, fkE) || {}, { stream: true, streamOnly: true });
        probeSaveAcctCombo(st, fkE, slotE);
        if (probeSharedAllowed(st)) {
          var tgE = (st._isRunner && st._parentSt) ? st._parentSt : st;
          tgE.probeStream = true;
          var cacheE = Object.assign({}, (tgE.probeCache && typeof tgE.probeCache === 'object') ? tgE.probeCache : {});
          cacheE[fkE] = Object.assign({}, cacheE[fkE] || {}, { stream: true, streamOnly: true });
          tgE.probeCache = cacheE;
          if (tgE !== st) { st.probeStream = true; st.probeCache = cacheE; }
        }
        saveStations();
      }
      if (res.r.ok) { persistProbeCombo(st, order[ei], res, modelName); res.r.model = modelName; res.r.protocol = order[ei]; return res.r; }
      var rkE = probeVerdictRank(res.r, order[ei]);
      if (rkE > verdictRank) { verdictRank = rkE; verdict = res.r; }
      var hardStop = !!(res.r.accountBanned || (res.r.upstreamUnavailable && !res.r.modelLevel) || res.r.timedOut || (res.r.rateLimited && !res.r.modelLevel) || res.r.keyRejected || (res.r.text && res.r.text.indexOf('密钥被拒') >= 0));
      if (res.r.dead) continue;
      if (hardStop) break;
      if (ei < 2 && !res.r.netFail && (res.r.apiErr || res.r.digest || res.r.unconfirmed || res.r.blocked || res.r.identity || res.r.permDenied || res.r.modelMissing)) continue;
      if (ei >= 2 && verdictRank <= 30 && (res.r.permDenied || res.r.dead || res.r.modelMissing)) continue;
      break;
    }
    if (!verdict) verdict = { ok: false, text: '不通 · 接口异常' };
    verdict.model = modelName; return verdict;
  }
  async function verifyStationAllModels(stationId) {
    var st = byId(stationId || modelsId); if (!st) return;
    if (document.getElementById('modelOverlay') && document.getElementById('modelOverlay').classList.contains('open')) closeModels();
    await testAllModelsConnectivity(st.id);
  }
  async function testAllModelsConnectivity(scopeStationId) {
    if (connBatch.running) { openConnOverlay(); return; }
    if (refreshing) { tipMsg('正在刷新中 · 稍等再检测'); return; }
    if (ckBatch.running) { tipMsg('正在签到中 · 稍等再检测'); return; }
    if (keyBatch.running) { tipMsg('正在获取密钥 · 稍等再检测'); return; }
    if (ckStatBatch.running) { tipMsg('正在核验签到状态 · 稍等再检测'); return; }
    if (modelsBatch.running) { tipMsg('正在拉取模型 · 稍等再检测'); return; }
    if (reloginBatch.running) { tipMsg('正在重登恢复 · 稍等再检测'); return; }
    var targetSts = scopeStationId ? [byId(scopeStationId)].filter(Boolean) : stations.slice();
    if (!targetSts.length) { tipMsg('暂无可验证站点'); return; }
    if (scopeStationId) {
      var _scSt = targetSts[0], _scAct = activeAcctOf(_scSt);
      if (typeof isAcctBanned === 'function' && isAcctBanned(_scSt, _scAct)) {
        tipMsg(acctDisplayName(_scSt, _scAct) + ' · 该账号已被封禁，不参与逐模型验证');
        return;
      }
      if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(_scSt, _scAct)) {
        tipMsg(acctDisplayName(_scSt, _scAct) + ' · 该账号已停用，不参与逐模型验证');
        return;
      }
    } else {
      var _hasAvailAm = false, _disAmPre = 0;
      targetSts.forEach(function (stP) {
        ensureAccounts(stP).forEach(function (aP) {
          if ((typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(stP, aP))
              || (typeof isAcctBanned === 'function' && isAcctBanned(stP, aP))) { _disAmPre++; }
          else { _hasAvailAm = true; }
        });
      });
      if (!_hasAvailAm) {
        tipMsg(_disAmPre > 0 ? '所有账号均已停用或封禁，未执行逐模型验证' : '暂无可验证账号');
        return;
      }
      if (_disAmPre > 0) tipMsg('已跳过 ' + _disAmPre + ' 个已停用或封禁账号');
    }
    var cCtl = makeBatchAbort();
    connBatch = { running: true, stop: false, abort: cCtl, mode: 'allModels', scopeStationId: scopeStationId || null, startedAt: Date.now(), entries: [], total: 0 };
    taskKeepAliveAcquire('镜站 · 连通检测运行中');
    openConnOverlay();
    try {
      var planGroups = [];
      /* 最终包B：逐个真测不设上限——目录多大测多大，只画图/视频/音乐/语音/重排/审核中性跳过 */
      for (var ti = 0; ti < targetSts.length && !cCtl.stopped; ti++) {
        var st0 = targetSts[ti]; if (!byId(st0.id)) continue; syncActiveToAccount(st0);
        var acctList = scopeStationId ? [activeAcctOf(st0)] : ensureAccounts(st0);
        for (var ai = 0; ai < acctList.length && !cCtl.stopped; ai++) {
          var actA = acctList[ai]; if (!actA) continue;
          if (typeof isAcctBanned === 'function' && isAcctBanned(st0, actA)) {
            connBatch.entries.push({ label: acctDisplayName(st0, actA), phase: 'done', ok: false, skipped: true, disabledSkip: true, text: '该账号已封禁 · 跳过', st: st0, acct: actA });
            continue;
          }
          if (typeof isAcctUsageDisabled === 'function' && isAcctUsageDisabled(st0, actA)) {
            connBatch.entries.push({ label: acctDisplayName(st0, actA), phase: 'done', ok: false, skipped: true, disabledSkip: true, text: '该账号已停用 · 跳过', st: st0, acct: actA });
            continue;
          }
          if (connSingles[acctKeyOf(st0, actA)]) continue;
          var cred0 = getCredFor(st0, actA) || {}, ks0 = callKeysOf(cred0, st0);
          if (!ks0.length) { connBatch.entries.push({ label: acctDisplayName(st0, actA), phase: 'done', ok: false, noKey: true, text: '未检测到密钥', st: st0, acct: actA }); continue; }
          var catalog = (actA.models && actA.models.length) ? actA.models.slice() : ((st0.models && st0.models.length) ? st0.models.slice() : []);
          if (!catalog.length) {
            var vstPre = makeAcctRunner(st0, actA);
            try {
              var fetched = await cCtl.race(fetchModelsSmart(vstPre, cred0));
              if (fetched === BATCH_ABORTED || cCtl.stopped) break;
              if (fetched && fetched.ok && fetched.models && fetched.models.length) { applyStationModelsCatalog(vstPre, fetched.models, { complete: fetched.complete !== false, source: fetched.source }); commitAcctRunner(vstPre, { onlyFields: ['models', 'modelsSource', 'modelsPulledAt', 'modelsFilteredDeleted', 'testModel', 'testModelStale', 'testModelPendingVerify'] }); catalog = (vstPre.models || []).slice(); }
            } catch (eCat) { typeof diagSwallow === 'function' && diagSwallow('05:2898', eCat); }
          }
          if (!catalog.length) { connBatch.entries.push({ label: acctDisplayName(st0, actA), phase: 'done', ok: false, noKey: true, text: '未拉取到模型目录', st: st0, acct: actA }); continue; }
          var orderedCat = (typeof sortModelsForDisplayAndProbe === 'function') ? sortModelsForDisplayAndProbe(catalog, st0, actA) : catalog;
          var probeCat = orderedCat.slice();
          var capNote = probeCat.length + ' 模型';
          connBatch.entries.push({ label: acctDisplayName(st0, actA) + ' · ' + capNote, phase: 'head', st: st0 });
          var stEntries = [];
          for (var mi = 0; mi < probeCat.length; mi++) { var entM = { label: probeCat[mi], phase: '', st: st0, acct: actA, keyIdx: 0, targetModel: probeCat[mi], sub: true }; connBatch.entries.push(entM); stEntries.push(entM); }
          planGroups.push({ st: st0, acct: actA, entries: stEntries });
        }
      }
      connBatch.total = connBatch.entries.filter(function (e) { return e && e.phase !== 'head'; }).length;
      renderConnList(); if (cCtl.stopped || !planGroups.length) return;
      var _amRaf = null; function scheduleAmList() { if (_amRaf) return; _amRaf = requestAnimationFrame(function () { _amRaf = null; renderConnList(); }); }
      var pgNext = 0;
      async function amStationWorker() {
        while (pgNext < planGroups.length && !cCtl.stopped) {
          var grp = planGroups[pgNext++], st = grp.st, acct = grp.acct, ak = acctKeyOf(st, acct), cred = getCredFor(st, acct) || {}, keys = callKeysOf(cred, st);
          if (!keys.length) continue;
          if (!st._modelVerifyMap) st._modelVerifyMap = {}; if (!st._modelVerifyMap[ak]) st._modelVerifyMap[ak] = {};
          var mIdx = 0, mResults = [];
          /* 最终包B：不许跳过——连续失败/身份被拒/密钥被拒都不提前收尾，
             聊天与向量逐个真发请求逐个结论；只画图/视频/音乐/语音/重排/审核
             在探针入口中性跳过。用户手动停止除外。 */
          async function amModelWorker() {
            while (mIdx < grp.entries.length && !cCtl.stopped) {
              var ent = grp.entries[mIdx++];
              ent.phase = 'doing'; scheduleAmList();
              var vst = makeAcctRunner(st, acct), t0 = Date.now(), r = null, usedKeyIdx = 0;
              var maxKeyProbe = keys.length;
              var bestAmR = null, bestAmRank = -1;
              for (var kTry = 0; kTry < maxKeyProbe && !cCtl.stopped; kTry++) {
                usedKeyIdx = kTry;
                try { r = await cCtl.race(probeExplicitModelWithKey(vst, Object.assign({}, cred, { apiKey: keys[kTry], keys: [keys[kTry]], _abort: cCtl }), ent.targetModel)); }
                catch (eP) { r = { ok: false, model: ent.targetModel, text: '不通 · 接口异常' + (eP && eP.message ? (' · ' + String(eP.message).slice(0, 80)) : '') }; }
                if (r === BATCH_ABORTED || (r && r.aborted) || cCtl.stopped) break;
                if (r && (r.ok || r.skipped)) { bestAmR = r; break; }
                var amRk = probeVerdictRank(r, (r && r.protocol) || 'chat');
                if (!bestAmR || amRk > bestAmRank) { bestAmR = r; bestAmRank = amRk; }
                if (r && (r.accountBanned || r.netFail)) break;
              }
              if (r === BATCH_ABORTED || (r && r.aborted) || cCtl.stopped) { ent.phase = 'stopped'; ent.ok = false; ent.stopped = true; ent.text = '已停止'; scheduleAmList(); break; }
              r = bestAmR || r || { ok: false, model: ent.targetModel, text: '不通 · 接口异常' };
              ent.phase = 'done'; ent.untested = false; ent.stopped = false; ent.ok = !!r.ok; ent.skipped = !!r.skipped; ent.ms = r.skipped ? 0 : Math.max(1, Date.now() - t0);
              ent.model = ent.targetModel; ent.respModel = r.respModel || null; ent.ua = r.ua || null; ent.tier = (r.tier === 0 || r.tier === 2) ? r.tier : null; ent.web = !!r.web; ent.stream = !!r.stream;
              ent.text = formatConnRowText({ ok: ent.ok, ms: ent.ms, model: ent.model, respModel: ent.respModel, text: r.text, hideModelSuffix: true });
              var _prevAmVm = st._modelVerifyMap[ak][ent.targetModel];
              st._modelVerifyMap[ak][ent.targetModel] = { ok: ent.ok, skipped: ent.skipped, ms: ent.ms, stream: ent.stream, web: ent.web, protocol: r.protocol || null, probe: r._probeSlot || (_prevAmVm && _prevAmVm.probe) || null, keyTail: (ent.ok && keys[usedKeyIdx]) ? keyTail(keys[usedKeyIdx]) : null, respModel: ent.respModel, text: ent.ok ? '' : String(ent.text || '').slice(0, 72), at: Date.now() };
              if (ent.ok && typeof scheduleGatewayRouteSync === 'function') scheduleGatewayRouteSync();
              mResults.push({ ok: ent.ok, skipped: ent.skipped, model: ent.model, respModel: ent.respModel, ms: ent.ms, ua: ent.ua, tier: ent.tier, web: ent.web, stream: ent.stream, reason: String(r.text || '').replace(/^不通 · /, ''), text: r.text });
              if (ent.ok) noteKeyResult(vst, usedKeyIdx, 'ok', ent.web ? 'probe+web' : undefined, 'callable');
              commitAcctRunner(vst, { onlyFields: [], noSave: true, skipFields: ['testModel', 'testModelStale', 'testModelPendingVerify'] }); scheduleAmList();
            }
          }
          var mWs = []; for (var mw = 0; mw < Math.min(2, grp.entries.length); mw++) mWs.push(amModelWorker());
          await Promise.all(mWs);
          if (mResults.length && byId(st.id)) {
            var curTarget = acct.testModel || (st.activeAcctId === acct.id ? st.testModel : null);
            var matchedForSummary = curTarget ? mResults.filter(function (x) { return x.model === curTarget; }) : mResults;
            if (matchedForSummary.length) {
              var vstSum = makeAcctRunner(st, acct);
              var sumM = connSummaryFromKeyResults(matchedForSummary, { unit: 'model' });
              setConnSummary(vstSum, sumM);
              var bestM = matchedForSummary.filter(function (x) { return x && x.ok; })[0] || matchedForSummary[0];
              if (bestM) {
                pushConnLog(vstSum, {
                  tail: keys[0] ? keyTail(keys[0]) : null,
                  ok: !!bestM.ok, skipped: bestM.skipped || undefined,
                  cat: bestM.ok ? '连通' : (bestM.skipped ? (bestM.text || '模型自测') : String(bestM.reason || '接口异常')),
                  model: bestM.model || null, respModel: bestM.respModel || null, ua: bestM.ua || null,
                  tier: bestM.tier, web: bestM.web || undefined, stream: bestM.stream || undefined,
                  ms: bestM.ms || 0, at: Date.now()
                });
              }
              commitAcctRunner(vstSum, { skipFields: ['testModel', 'testModelStale', 'testModelPendingVerify'] });
            }
          }
        }
      }
      var sWs = []; for (var sw = 0; sw < Math.min(3, planGroups.length); sw++) sWs.push(amStationWorker());
      await Promise.all(sWs); flushSaveStations();
    } finally {
      (connBatch.entries || []).forEach(function (e) {
        if (e && e.st && e.acct) delete connDrainingByAcct[acctKeyOf(e.st, e.acct)];
      });
      connBatch.running = false; connBatch.abort = null; taskKeepAliveRelease(); syncNativeMetaToAndroid(true);
      if (typeof syncGatewayRoutesNow === 'function') syncGatewayRoutesNow();
      renderAll(null); renderConnList();
      if (document.getElementById('modelOverlay') && document.getElementById('modelOverlay').classList.contains('open')) renderModelItems();
      flushQueuedShortcut();
    }
  }

  /* ===== 探针连通协议：手动选择 + 自动全协议测通（对齐 GitHub yetone/magpie detect.go / test.go） ===== */
  var PROTO_SPECS = [
    { id: '', pill: '自动识别', label: '自动', short: '自动', path: '' },
    { id: 'chat', pill: 'OpenAI 兼容', label: 'OpenAI', short: 'Chat', path: '/v1/chat/completions' },
    { id: 'responses', pill: 'OpenAI Responses', label: 'Responses', short: 'Responses', path: '/v1/responses' },
    { id: 'messages', pill: 'Anthropic 兼容', label: 'Anthropic', short: 'Messages', path: '/v1/messages' },
    { id: 'gemini', pill: 'Gemini 兼容', label: 'Gemini', short: 'Gemini', path: '/v1beta/models/{model}:generateContent' }
  ];
  var _protoSheetStId = null;
  var _protoTestState = Object.create(null); /* stId -> { running, abort, modelPick, results: { ep -> { state, ok, ms, text, fullErr, status, model, url, stream, res } } } */

  function protoShortName(ep) {
    for (var i = 0; i < PROTO_SPECS.length; i++) {
      if (PROTO_SPECS[i].id === ep) return PROTO_SPECS[i].short;
    }
    return ep || '自动';
  }
  function probeProtoManualVerified(st) {
    var m = st && st.probeProtoManual;
    return !!(m && st.probeShape === m && st.probeShapeSrc === 'probe');
  }
  function probeProtoSummaryText(st) {
    if (!st) return '自动识别';
    var m = st.probeProtoManual;
    if (m === 'chat' || m === 'responses' || m === 'messages' || m === 'gemini') {
      return '手动锁定 · ' + protoShortName(m) + (probeProtoManualVerified(st) ? ' · 已验证' : ' · 未验证');
    }
    if (st.probeShape && st.probeShapeSrc !== 'manual') return '自动 · ' + protoShortName(st.probeShape);
    return '自动识别';
  }
  function _protoStateOf(stId) {
    if (!_protoTestState[stId]) {
      _protoTestState[stId] = { running: false, abort: null, modelPick: '', results: {} };
    }
    return _protoTestState[stId];
  }
  function _isProtoChatModel(m) {
    if (!m) return false;
    var k = (typeof modelKindOf === 'function') ? modelKindOf(m).kind : 'chat';
    return k === 'chat' && (typeof isNonChatUtilityModel !== 'function' || !isNonChatUtilityModel(m));
  }
  function _pickProtoTestModel(st, ep, catalog, manualModel) {
    /* 协议检测只选聊天模型：画图/向量等非聊天模型测协议无意义，
       无聊天模型返回 '' 由调用方禁用明示，不再拿画图模型或
       写死 gpt-4o-mini 冒充候选。 */
    if (manualModel && _isProtoChatModel(manualModel)) return manualModel;
    var list = (Array.isArray(catalog) ? catalog.filter(Boolean) : []).filter(_isProtoChatModel);
    var pinned0 = st && st.testModel ? String(st.testModel) : '';
    var pinned = _isProtoChatModel(pinned0) ? pinned0 : '';
    var lastOk0 = (probeAcctOf(st) && probeAcctOf(st).lastOkModel) || (probeSharedAllowed(st) ? st.lastOkModel : '') || '';
    var lastOk = _isProtoChatModel(lastOk0) ? lastOk0 : '';
    if (!list.length) return pinned || lastOk || '';
    var shared = pinned || lastOk || list[0];
    if (ep === 'messages') {
      if (/(^|[\/:_])claude/i.test(pinned)) return pinned;
      /* 参考 magpie #7135：优先选 haiku 等轻量模型，避开昂贵/受限旗舰 */
      var ch = list.find(function (m) { return /(^|[\/:_])claude.*haiku/i.test(m); });
      var cm = ch || list.find(function (m) { return /(^|[\/:_])claude/i.test(m); });
      return cm || shared;
    }
    if (ep === 'gemini') {
      if (/(^|[\/:_])gemini/i.test(pinned)) return pinned;
      var gf = list.find(function (m) { return /(^|[\/:_])gemini.*flash/i.test(m); });
      var gm = gf || list.find(function (m) { return /(^|[\/:_])gemini/i.test(m); });
      return gm || shared;
    }
    if (ep === 'responses') {
      if (pinned) return pinned;
      var rm = list.find(function (m) { return /codex|(^|[\/:_])(gpt-5|gpt-6|gpt-4o|o3|o4)/i.test(m); });
      return rm || shared;
    }
    if (pinned) return pinned;
    var om = list.find(function (m) { return /(^|[\/:_])(gpt-|deepseek|qwen|glm|kimi|minimax)/i.test(m); });
    return om || shared;
  }
  function _formatProtoFailBrief(rr) {
    if (!rr) return '检测失败';
    if (rr.timedOut) return '超时（>20s）';
    var raw = String(rr.text || '不通');
    /* 提取 HTTP 状态码与真实报错正文，对齐 magpie 的 "400 · 原文" 格式 */
    raw = raw.replace(/^不通\s*·\s*/, '');
    var status = rr.status ? String(rr.status) : '';
    if (status && raw.indexOf(status) === 0) return raw;
    if (status) {
      var cleaned = raw.replace(/^接口异常\s*\d+\s*·?\s*/, '').replace(/^客户端身份被拒\s*·?\s*/, '');
      if (cleaned) return status + ' · ' + cleaned;
      return status + ' · ' + raw;
    }
    return raw;
  }
  function _renderProtoModelSelect(st, stRun) {
    var sel = document.getElementById('protoModelSel');
    if (!sel) return;
    var rawList = (Array.isArray(st.models) && st.models.length) ? st.models.slice() : [];
    var list = rawList.filter(_isProtoChatModel); /* 只列聊天模型 */
    var seen = Object.create(null);
    var ordered = [];
    function pushM(m) { if (m && _isProtoChatModel(m) && !seen[m]) { seen[m] = true; ordered.push(m); } }
    if (st.testModel) pushM(st.testModel);
    if (st.lastOkModel) pushM(st.lastOkModel);
    list.slice(0, 60).forEach(pushM);
    var curPick = stRun.modelPick || '';
    if (curPick && !_isProtoChatModel(curPick)) curPick = '';
    if (curPick && !seen[curPick]) ordered.unshift(curPick);
    var noChatKnown = rawList.length > 0 && !list.length;
    var optsHtml = (noChatKnown
      ? '<option value="">无聊天模型 · 协议检测禁用</option>'
      : '<option value="">试用的模型 · 自动选模（仅聊天模型）</option>') + ordered.map(function (m) {
      return '<option value="' + esc(m) + '"' + (curPick === m ? ' selected' : '') + '>' + esc(m) + '</option>';
    }).join('');
    if (sel.getAttribute('data-sig') !== (st.id + '|' + ordered.length + '|' + curPick)) {
      sel.innerHTML = optsHtml;
      sel.setAttribute('data-sig', st.id + '|' + ordered.length + '|' + curPick);
    }
    sel.disabled = !!stRun.running || noChatKnown;
  }
  function onProtoModelChange() {
    var st = byId(_protoSheetStId);
    if (!st) return;
    var sel = document.getElementById('protoModelSel');
    var stRun = _protoStateOf(st.id);
    stRun.modelPick = sel ? String(sel.value || '') : '';
  }
  function renderProtoSheet() {
    var st = byId(_protoSheetStId);
    if (!st) return;
    var actA = activeAcctOf(st);
    var disp = acctDisplayName(st, actA);
    var cur = (st.probeProtoManual && ['chat', 'responses', 'messages', 'gemini'].indexOf(st.probeProtoManual) >= 0) ? st.probeProtoManual : '';
    var stRun = _protoStateOf(st.id);
    var titleEl = document.getElementById('protoSheetTitle');
    if (titleEl) titleEl.textContent = disp + ' · 探针连通协议';
    var okEps = ['chat', 'responses', 'messages', 'gemini'].filter(function (ep) {
      return stRun.results[ep] && stRun.results[ep].ok;
    });
    var _credP = (typeof getCred === 'function' ? getCred(st) : null) || {};
    var _hasKeyP = (typeof callKeysOf === 'function' && callKeysOf(_credP, st).length > 0)
      || (typeof hasSessionCred === 'function' && hasSessionCred(_credP))
      || (typeof stationNoKeyAllowed === 'function' && stationNoKeyAllowed(st));
    var _rawModelsP = (Array.isArray(st.models) && st.models.length) ? st.models : [];
    var _noChatP = _rawModelsP.length > 0 && !_rawModelsP.some(_isProtoChatModel);
    var subEl = document.getElementById('protoSheetSub');
    if (subEl) {
      if (stRun.running) {
        subEl.textContent = '正在并发检测 4 种协议的真实连通性…';
      } else if (!_hasKeyP) {
        subEl.textContent = '需先登录或配置密钥，才能锁定/检测协议';
      } else if (_noChatP) {
        subEl.textContent = '本站无聊天模型，协议检测禁用（画图等非聊天模型不参与协议检测）';
      } else if (Object.keys(stRun.results || {}).length) {
        subEl.textContent = okEps.length
          ? ('检测完成：' + okEps.map(protoShortName).join(' · ') + ' 连通（' + okEps.length + '/4）')
          : '检测完成：暂无连通协议，点红条可查看/复制完整报错';
      } else {
        subEl.textContent = cur
          ? ('当前手动锁定：' + protoShortName(cur) + (probeProtoManualVerified(st) ? ' · 已验证' : ' · 未验证（点「检测协议」实测）'))
          : ('当前：自动识别' + ((st.probeShape && st.probeShapeSrc !== 'manual') ? ('（已记命中 ' + protoShortName(st.probeShape) + '）') : ''));
      }
    }
    var pillsEl = document.getElementById('protoPills');
    if (pillsEl) {
      pillsEl.innerHTML = PROTO_SPECS.map(function (sp) {
        var active = cur === sp.id;
        var disP = !_hasKeyP && sp.id !== ''; /* 无钥/未登录：协议 pill 禁用并提示，仅自动可点清锁定 */
        return '<button type="button" class="proto-pill-btn' + (active ? ' active' : '') + '"'
          + (disP ? ' disabled title="需先登录或配置密钥"' : '')
          + ' onclick="selectStationProto(\'' + escJs(st.id) + '\',\'' + escJs(sp.id) + '\')">'
          + esc(sp.pill) + (disP ? ' · 需登录/密钥' : '') + '</button>';
      }).join('');
    }
    var baseEl = document.getElementById('protoBaseUrl');
    if (baseEl) {
      baseEl.textContent = effApiBase(st);
    }
    _renderProtoModelSelect(st, stRun);
    var btn = document.getElementById('protoAutoTestBtn');
    if (btn) {
      btn.disabled = !stRun.running && (!_hasKeyP || _noChatP);
      btn.textContent = stRun.running ? '停止检测'
        : (!_hasKeyP ? '需登录/密钥' : (_noChatP ? '无聊天模型 · 检测禁用' : '检测协议'));
      btn.classList.toggle('btn-primary', !stRun.running);
      btn.classList.toggle('btn-ghost', !!stRun.running);
    }
    var listEl = document.getElementById('protoSheetList');
    if (listEl) {
      var eps = PROTO_SPECS.slice(1);
      var apiBaseDisp = effApiBase(st);
      listEl.innerHTML = eps.map(function (sp) {
        var rr = stRun.results && stRun.results[sp.id];
        var isSel = cur === sp.id;
        var mainHtml = '';
        var rowCls = 'proto-res-row' + (isSel ? ' selected' : '');
        var rowClick = '';
        if (rr && rr.state === 'testing') {
          mainHtml = '<span class="proto-res-url muted">' + esc(rr.model || sp.path) + '</span>' +
            '<span class="proto-badge warn"><i class="mini-spin"></i>检测中…</span>';
        } else if (rr && rr.ok) {
          rowCls += ' clickable';
          rowClick = ' onclick="selectStationProto(\'' + escJs(st.id) + '\',\'' + escJs(sp.id) + '\')"';
          var secTxt = ((rr.ms || 0) / 1000).toFixed(1) + ' 秒';
          var showUrl = rr.baseDisp || apiBaseDisp;
          mainHtml = '<span class="proto-res-url" title="' + esc(rr.model || '') + '">' + esc(showUrl) + '</span>' +
            '<span class="proto-badge ok">✓ ' + esc(secTxt) + '</span>';
        } else if (rr && rr.state === 'done') {
          var brief = _formatProtoFailBrief(rr);
          mainHtml = '<span class="proto-badge err" onclick="showProtoErrDetail(\'' + escJs(st.id) + '\',\'' + escJs(sp.id) + '\')" title="' + esc(rr.fullErr || brief) + '">× ' + esc(brief) + '</span>' +
            '<button type="button" class="proto-copy-btn" aria-label="复制报错" onclick="copyProtoErr(\'' + escJs(st.id) + '\',\'' + escJs(sp.id) + '\')">⧉</button>';
        } else {
          if (_hasKeyP) {
            rowCls += ' clickable';
            rowClick = ' onclick="selectStationProto(\'' + escJs(st.id) + '\',\'' + escJs(sp.id) + '\')"';
          }
          var _hitP = st.probeShape === sp.id && st.probeShapeSrc !== 'manual';
          var hint = _hitP ? '已记命中' : ((cur === sp.id) ? '手动锁定未验证' : '待检测');
          mainHtml = '<span class="proto-res-url muted">' + esc(sp.path) + '</span>' +
            '<span class="ck-st' + (_hitP ? ' ok' : '') + '" style="flex:none">' + esc(hint) + '</span>';
        }
        return '<div class="' + rowCls + '"' + rowClick + '>' +
          '<span class="proto-res-lbl">' + esc(sp.label) + '</span>' +
          '<div class="proto-res-main">' + mainHtml + '</div>' +
        '</div>';
      }).join('');
    }
    var applyRow = document.getElementById('protoApplyRow');
    var applyBtn = document.getElementById('protoApplyBtn');
    if (applyRow && applyBtn) {
      applyRow.style.display = (!stRun.running && okEps.length > 0) ? 'flex' : 'none';
      if (okEps.length === 1) {
        applyBtn.textContent = '使用检测结果（' + protoShortName(okEps[0]) + '）';
      } else if (okEps.length > 1) {
        applyBtn.textContent = '使用检测结果（应用 ' + okEps.length + ' 项）';
      }
    }
  }
  function showProtoErrDetail(stId, ep) {
    var stRun = _protoTestState[stId];
    var rr = stRun && stRun.results && stRun.results[ep];
    if (!rr) return;
    var msg = (protoShortName(ep) + (rr.model ? (' · ' + rr.model) : '') + '\n' + (rr.fullErr || rr.text || '检测失败'));
    tipMsg(msg, 4500, 'warn');
  }
  function copyProtoErr(stId, ep) {
    var stRun = _protoTestState[stId];
    var rr = stRun && stRun.results && stRun.results[ep];
    if (!rr) return;
    var txt = rr.fullErr || rr.text || '';
    if (!txt) return;
    /* W01：桥优先 + clipboard 超时 + execCommand 兜底，失败明示 */
    return copyTextUnified(txt).then(function (ok) {
      tipMsg(ok ? '已复制报错信息' : '复制失败，请长按手动复制', 0, ok ? 'ok' : 'err');
      return ok;
    });
  }
  function openProtoSheet(id) {
    var st = byId(id);
    if (!st) return;
    _protoSheetStId = st.id;
    renderProtoSheet();
    openSheet2('proto');
  }
  function closeProtoSheet() {
    var stId = _protoSheetStId;
    if (stId && _protoTestState[stId] && _protoTestState[stId].running && _protoTestState[stId].abort) {
      _protoTestState[stId].abort.stop();
      _protoTestState[stId].gen = (_protoTestState[stId].gen || 0) + 1;
      _protoTestState[stId].running = false;
    }
    closeSheet2('proto');
  }
  function selectStationProto(id, ep) {
    var st = byId(id);
    if (!st) return;
    var val = (ep === 'chat' || ep === 'responses' || ep === 'messages' || ep === 'gemini') ? ep : null;
    if (val && typeof getCred === 'function' && typeof callKeysOf === 'function') {
      var _cSel = getCred(st) || {};
      var _hasSelAuth = callKeysOf(_cSel, st).length > 0
        || (typeof hasSessionCred === 'function' && hasSessionCred(_cSel))
        || (typeof stationNoKeyAllowed === 'function' && stationNoKeyAllowed(st));
      if (!_hasSelAuth) {
        if (typeof tipMsg === 'function') tipMsg('需先登录或配置密钥，才能手动锁定协议', 2600, 'warn');
        return;
      }
    }
    st.probeProtoManual = val;
    if (val) {
      /* 手动锁定只记手动来源，不冒充探测命中：probeShape 供路由沿用，
         但 probeShapeSrc='manual' 时 UI 一律显示未验证；同协议已有真
         探测命中（src='probe'）才保留已验证。 */
      if (!(st.probeShape === val && st.probeShapeSrc === 'probe')) {
        st.probeShape = val;
        st.probeShapeSrc = 'manual';
      }
    } else if (st.probeShapeSrc === 'manual') {
      /* 切自动清手动来源：手动写的 probeShape 一并清，真命中保留 */
      st.probeShape = null;
      st.probeShapeSrc = null;
    }
    saveStations();
    if (typeof syncGatewayRoutesNow === 'function') syncGatewayRoutesNow();
    renderProtoSheet();
    if (typeof syncDetailInPlace === 'function') syncDetailInPlace(st.id); else if (typeof renderAll === 'function') renderAll(st.id);
    tipMsg(val ? ('已手动锁定协议：' + protoShortName(val) + (probeProtoManualVerified(st) ? '（已验证）' : '（未验证）')) : '已切回自动识别协议', 0, 'ok');
  }
  function applyProtoDetectResult() {
    var st = byId(_protoSheetStId);
    if (!st) return;
    var stRun = _protoTestState[st.id];
    if (!stRun || !stRun.results) return;
    var okEps = ['chat', 'responses', 'messages', 'gemini'].filter(function (ep) {
      return stRun.results[ep] && stRun.results[ep].ok;
    });
    if (!okEps.length) return;
    okEps.forEach(function (ep) {
      var item = stRun.results[ep];
      if (item && item.res) persistProbeCombo(st, ep, item.res, item.model);
    });
    if (okEps.length === 1) {
      st.probeProtoManual = okEps[0];
      st.probeShape = okEps[0];
      st.probeShapeSrc = 'probe';
      saveStations();
      if (typeof syncGatewayRoutesNow === 'function') syncGatewayRoutesNow();
      renderProtoSheet();
      if (typeof syncDetailInPlace === 'function') syncDetailInPlace(st.id); else if (typeof renderAll === 'function') renderAll(st.id);
      tipMsg('✓ 已锁定连通协议：' + protoShortName(okEps[0]), 0, 'ok');
    } else {
      st.probeProtoManual = null;
      st.probeShape = okEps[0];
      st.probeShapeSrc = 'probe';
      saveStations();
      if (typeof syncGatewayRoutesNow === 'function') syncGatewayRoutesNow();
      renderProtoSheet();
      if (typeof syncDetailInPlace === 'function') syncDetailInPlace(st.id); else if (typeof renderAll === 'function') renderAll(st.id);
      tipMsg('✓ 已保存 ' + okEps.length + ' 种连通协议组合（自动识别）', 0, 'ok');
    }
  }
  async function runProtoAutoTest() {
    var st = byId(_protoSheetStId);
    if (!st) return;
    var stId = st.id;
    var stRun = _protoStateOf(stId);
    if (stRun.running) {
      if (stRun.abort) stRun.abort.stop();
      stRun.gen = (stRun.gen || 0) + 1;
      stRun.running = false;
      renderProtoSheet();
      tipMsg('已停止协议检测');
      return;
    }
    var cred = getCred(st) || {};
    var keys = callKeysOf(cred, st);
    var prefPk = (typeof pickPrimaryKey === 'function') ? pickPrimaryKey(cred) : '';
    if (prefPk && keys.indexOf(prefPk) > 0) {
      keys = [prefPk].concat(keys.filter(function (x) { return x !== prefPk; }));
    }
    var apiKey = keys[0] || cred.apiKey || '';
    if (!apiKey) {
      tipMsg('当前站点暂无可用 API 密钥，请先获取密钥', 0, 'warn');
      return;
    }
    if (window.MuseBridge && typeof MuseBridge.clearDnsCache === 'function') {
      try { MuseBridge.clearDnsCache(); } catch (eDnsP) { typeof diagSwallow === 'function' && diagSwallow('05:protoClearDns', eDnsP); }
    }
    var ctl = makeBatchAbort();
    var eps = ['chat', 'responses', 'messages', 'gemini'];
    var resMap = {};
    eps.forEach(function (ep) { resMap[ep] = { state: 'testing', ok: false, text: '检测中…', model: '' }; });
    stRun.gen = (stRun.gen || 0) + 1;
    var myGen = stRun.gen;
    stRun.running = true;
    stRun.abort = ctl;
    stRun.results = resMap;
    renderProtoSheet();
    var puid = (stationFamily(st) === 'newapi') ? (cred.userId || cred.webUserId || '') : '';
    var catalog = (Array.isArray(st.models) && st.models.length) ? st.models.slice() : [];
    if (!catalog.length && !stRun.modelPick && !st.testModel) {
      try {
        var lr = await keyFetch(st, effApiBase(st) + '/models', {
          headers: { 'Authorization': 'Bearer ' + apiKey },
          timeoutMs: 8000
        });
        if (lr && lr.ok && lr.text) {
          var j = JSON.parse(lr.text);
          var extracted = (typeof extractModelIdsFromJson === 'function') ? extractModelIdsFromJson(j) : [];
          if (extracted && extracted.length) {
            catalog = extracted;
            applyStationModelsCatalog(st, extracted, { complete: !lr.truncated, source: 'key' });
            saveStations();
          }
        }
      } catch (eCat) { typeof diagSwallow === 'function' && diagSwallow('05:3358', eCat); }
    }
    if (ctl.stopped || stRun.gen !== myGen) {
      if (stRun.gen === myGen) { stRun.running = false; renderProtoSheet(); }
      return;
    }
    if (!catalog.some(_isProtoChatModel) && !_isProtoChatModel(stRun.modelPick) && !_isProtoChatModel(st.testModel)) {
      stRun.running = false;
      stRun.results = {};
      renderProtoSheet();
      tipMsg('本站无聊天模型，协议检测禁用（画图等非聊天模型不参与协议检测）', 0, 'warn');
      return;
    }
    var apiBaseNow = effApiBase(st);
    async function testOneEp(ep) {
      if (ctl.stopped) return;
      var m = _pickProtoTestModel(st, ep, catalog, stRun.modelPick);
      if (!m) { resMap[ep] = { state: 'done', ok: false, text: '无聊天模型 · 检测禁用', fullErr: '本站无聊天模型，协议检测禁用', model: '' }; renderProtoSheet(); return; }
      resMap[ep] = { state: 'testing', ok: false, text: '检测中…', model: m };
      renderProtoSheet();
      var t0 = Date.now();
      /* 参考 magpie testWait=20s：给每条协议独立 35s 窗口与 18 枪预算，并支持多钥回退 */
      var res = null, rr = { ok: false, text: '不通' };
      var protoKeys = keys.length ? keys : [apiKey];
      try {
        for (var pki = 0; pki < protoKeys.length && !ctl.stopped; pki++) {
          var epCred = Object.assign({}, cred, {
            apiKey: protoKeys[pki],
            keys: [protoKeys[pki]],
            _abort: ctl,
            _budget: { left: PROBE_REQ_CAP, last: null, netFails: 0 },
            _deadlineAt: Date.now() + 35000,
            _reqTimeoutMs: 20000
          }, puid ? { probeUserId: puid } : {});
          /* 参考 magpie DetectBase：先锁定主路径探测，避免主路径返回真实 JSON 403/400 后被次级路径变体 HTML 404 覆盖 */
          var curRes = await probeWithEscalation(st, epCred, m, ep, { reserveShots: 0, pathLock: null });
          var curRr = (curRes && curRes.r) || { ok: false, text: '不通' };
          /* 仅当主路径明确 404/HTML (pathDead) 时再放开路径变体兜底 */
          if (!ctl.stopped && !curRr.ok && curRr.pathDead && !curRr.timedOut && epCred._budget.left > 1) {
            var resVar = await probeWithEscalation(st, epCred, m, ep, { reserveShots: 0 });
            if (resVar && resVar.r && (resVar.r.ok || !resVar.r.pathDead)) {
              curRes = resVar;
              curRr = resVar.r;
            }
          }
          if (!res || curRr.ok || probeVerdictRank(curRr, ep) > probeVerdictRank(rr, ep)) {
            res = curRes;
            rr = curRr;
          }
          if (curRr.ok || curRr.aborted || curRr.accountBanned || curRr.netFail) break;
        }
        var ms = Date.now() - t0;
        if (ctl.stopped) {
          resMap[ep] = { state: 'done', ok: false, ms: ms, text: '已停止', fullErr: '用户已停止检测', model: m };
        } else {
          var isTimeout = !!(rr.timedOut || (rr.aborted && !ctl.stopped));
          var baseDisp = (ep === 'gemini') ? (probeRootBase(st) + '/v1beta') : apiBaseNow;
          resMap[ep] = {
            state: 'done',
            ok: !!rr.ok,
            timedOut: isTimeout,
            status: rr.status || 0,
            ms: ms,
            stream: !!(res && res.stream),
            baseDisp: baseDisp,
            text: isTimeout ? '超时（>20s）' : (rr.text || (rr.ok ? '连通' : '不通')),
            fullErr: isTimeout ? '检测超时（上游未在时限内回应）' : (rr.text || ''),
            model: m,
            res: res
          };
          if (rr.ok && stRun.gen === myGen && (!st.probeShape || st.probeProtoManual === ep)) {
            persistProbeCombo(st, ep, res, m);
          }
        }
      } catch (eEp) {
        resMap[ep] = { state: 'done', ok: false, ms: Date.now() - t0, text: '网络异常', fullErr: String((eEp && eEp.message) || eEp || '网络异常'), model: m };
      }
      renderProtoSheet();
    }
    /* 参考 magpie Detect()：4 种协议并发探测，总耗时取决于最慢单协议 */
    await Promise.all(eps.map(testOneEp));
    if (stRun.gen !== myGen) return; /* 旧轮不误杀新轮 */
    stRun.running = false;
    renderProtoSheet();
    if (typeof syncDetailInPlace === 'function') syncDetailInPlace(stId); else if (typeof renderAll === 'function') renderAll(stId);
    if (!ctl.stopped) {
      var passed = eps.filter(function (ep) { return resMap[ep] && resMap[ep].ok; });
      if (passed.length) {
        tipMsg('检测到 ' + passed.map(protoShortName).join(' / ') + ' 连通，点「使用检测结果」一键应用', 0, 'ok');
      } else {
        tipMsg('4 种协议均未连通，可点击红条查看完整报错', 0, 'warn');
      }
    }
  }

