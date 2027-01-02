  /* ================= 站型包 Phase 2 声明式引擎（20-checkin-plugins） =================
     三条铁律落地口径：
     1) 网络隔离：JS 层先查 match.domains 白名单，请求再带合成头
        X-Mirror-Stationpack-Allow 交 Rust 通道逐跳强制（重定向亦然），
        越界报错并留信号（signals/diag），不静默丢弃。
     2) 密钥不进插件作用域（Phase2 Rust 代注）：JS 只发 ${auth.xxx}
        占位符 + stationpack 规格，新桥 spSessionFetch 由 Java 按 acctKey
        读 vault 固定映射、Rust 逐跳白名单+代注+脱敏；无新桥 fail-closed，
        绝不回落 JS 代注。cookie/localStorage/userInput 值永不回 JS。
     3) 签到认定权归 App：插件只汇报 evidence，done/already 必须经
        delta 或状态复查独立裁定（spAdjudicate + ckGuardDecision），
        自报 ok/already 不直接落戳。
     隔离原则：本模块自包含；对 03/04/body/01 只留最小挂载钩子，
     无 pluginId 的站行为与旧版完全一致。 */
  var SP_SCHEMA_VERSION = 1;
  var SP_ALLOWLIST_HEADER = 'X-Mirror-Stationpack-Allow';
  var SP_LS_KEY = 'relayStationPacks';
  /* GitHub 社区拉取：只拉硬编码白名单仓索引（raw 直连 + 既有更新镜像池
     同款镜像兜底），不接受包内/用户指定 registry。索引内容综合 GitHub
     成熟签到方式（All API Hub 站型分类、anyrouter-check-in provider、
     newapi-checkin 声明模式等，AGPL 只借鉴接口事实不抄代码），以方法
     模板下发，App 自动转换为声明式站型包。未审条目不可见不可装。 */
  /* 保底镜像全拉进链并发竞速，哪条通走哪条（2026-12-25 逐条实测
     200 且哈希一致的在前；ghfast/ghproxy.net 本地实测堵但真机网络
     可能通，留链尾保底）。索引内容仍经格式/哈希/白名单校验，
     镜像只搬运不信任。 */
  var SP_GITHUB_SOURCES = [
    { label: 'GitHub 直连 raw', group: 'raw', auth: true,
      url: 'https://raw.githubusercontent.com/qq1316174657/jingzhan-ADcc/main/station-packs/index.json' },
    { label: 'GitHub API', group: 'api', auth: true,
      url: 'https://api.github.com/repos/qq1316174657/jingzhan-ADcc/contents/station-packs/index.json' },
    { label: 'gh-proxy.com', group: 'gh-proxy', url: 'https://gh-proxy.com/https://raw.githubusercontent.com/qq1316174657/jingzhan-ADcc/main/station-packs/index.json' },
    { label: 'gh-proxy.org', group: 'gh-proxy', url: 'https://gh-proxy.org/https://raw.githubusercontent.com/qq1316174657/jingzhan-ADcc/main/station-packs/index.json' },
    { label: 'ghproxy.com', group: 'ghproxy-com', url: 'https://ghproxy.com/https://raw.githubusercontent.com/qq1316174657/jingzhan-ADcc/main/station-packs/index.json' },
    { label: 'jsDelivr', group: 'jsdelivr', url: 'https://cdn.jsdelivr.net/gh/qq1316174657/jingzhan-ADcc@main/station-packs/index.json' },
    { label: 'jsDelivr fastly', group: 'jsdelivr', url: 'https://fastly.jsdelivr.net/gh/qq1316174657/jingzhan-ADcc@main/station-packs/index.json' },
    { label: 'jsDelivr gcore', group: 'jsdelivr', url: 'https://gcore.jsdelivr.net/gh/qq1316174657/jingzhan-ADcc@main/station-packs/index.json' },
    { label: 'jsDelivr testingcf', group: 'jsdelivr', url: 'https://testingcf.jsdelivr.net/gh/qq1316174657/jingzhan-ADcc@main/station-packs/index.json' },
    { label: 'jsDelivr 镜像', group: 'jsdelivr-mirror', url: 'https://jsdelivr.pai233.top/gh/qq1316174657/jingzhan-ADcc@main/station-packs/index.json' },
    { label: 'Statically', group: 'statically', url: 'https://cdn.statically.io/gh/qq1316174657/jingzhan-ADcc/main/station-packs/index.json' },
    { label: 'ghfast', group: 'ghfast', url: 'https://ghfast.top/https://raw.githubusercontent.com/qq1316174657/jingzhan-ADcc/main/station-packs/index.json' },
    { label: 'ghproxy.net', group: 'ghproxy-net', url: 'https://ghproxy.net/https://raw.githubusercontent.com/qq1316174657/jingzhan-ADcc/main/station-packs/index.json' }
  ];
  var SP_GITHUB_INDEX_URLS = SP_GITHUB_SOURCES.map(function (x) { return x.url; });
  var SP_GITHUB_SOURCE_WHITELIST = [
    'https://github.com/qixing-jk/all-api-hub',
    'https://github.com/millylee/anyrouter-check-in',
    'https://github.com/JINGTU0V0/newapi-checkin',
    'https://github.com/QuantumNous/new-api',
    'https://github.com/Wei-Shaw/sub2api',
    'https://github.com/VoAPI/VoAPI',
    'https://github.com/songquanpeng/one-api',
    'https://github.com/qq1316174657/jingzhan-ADcc'
  ];
  var SP_GITHUB_METHODS = ['api_checkin', 'sign_in', 'self_trigger', 'claim',
    'visit', 'page', 'relogin', 'check_in', 'proof', 'ocr', 'none'];
  var SP_LIMITS = {
    manifestBytes: 65536, depth: 8, keys: 400, strLen: 2000, exprLen: 500,
    exprDepth: 12, exprNodes: 100, evalSteps: 200, domains: 8, steps: 8,
    paths: 8, headers: 16, bodyLen: 4000
  };
  var SP_PERMISSIONS = ['checkin', 'balance', 'models', 'page-visit', 'relogin'];
  var SP_AUTH_SOURCES = ['session', 'token', 'userId', 'apiKey', 'cookie', 'localStorage', 'userInput'];
  var SP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
  var SP_CURRENCIES = ['USD', 'CNY', 'POINTS', 'TOKENS'];
  var SP_TOP_KEYS = ['schemaVersion', 'id', 'name', 'version', 'author', 'description',
    'bgCapable', 'bg', 'permissions', 'match', 'auth', 'metrics', 'checkin', 'evidence'];
  /* 敏感字段按词段判定：子串匹配会误杀 description（de-SCRIPT-ion），
     2026-12-25 真机 12 模板全被自家校验拒的第二层真因。 */
  var SP_SENSITIVE_KEY_WORDS = ['script', 'code', 'eval', 'exec', 'shell',
    'cookie', 'password', 'passwd', 'secret', 'private', 'credential'];
  function spSensitiveKey(k) {
    var parts = String(k || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return parts.some(function (w) { return SP_SENSITIVE_KEY_WORDS.indexOf(w) >= 0; });
  }
  var SP_SENSITIVE_VAR_RE = /token|secret|session|cookie|auth|csrf|password|passwd|credential/i;
  /* 公共后缀黑名单（防 *.co.uk 类过宽通配；完整 PSL 为后续项） */
  var SP_PUBLIC_SUFFIX2 = ['co.uk', 'org.uk', 'ac.uk', 'com.cn', 'net.cn', 'org.cn', 'gov.cn',
    'com.tw', 'com.hk', 'com.au', 'co.jp', 'co.kr', 'com.br', 'com.sg', 'edu.kg',
    'github.io', 'gitlab.io', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev',
    'herokuapp.com', 'appspot.com', 'azurewebsites.net', 'cloudfront.net', 'firebaseapp.com',
    'web.app', 'r2.dev', 'deno.dev', 'fly.dev', 'onrender.com', 'railway.app'];

  function spIsObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function spClone(v) { return JSON.parse(JSON.stringify(v)); }
  function spErr(code, msg, signal) {
    var e = new Error(msg || code); e.code = code;
    if (signal) e.signal = signal;
    return e;
  }

  /* ---------- 域名通配：只许最左子域标签通配，注册域+TLD 必须具体 ---------- */
  function spDomainPatternOk(pat) {
    if (typeof pat !== 'string') return false;
    var p = pat.trim().toLowerCase();
    if (!p || p.length > 253) return false;
    if (/[\s/:@\\?#\[\]]/.test(p)) return false;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(p)) return false; /* IP 字面量不进站型包 */
    var labels = p.split('.');
    if (labels[0] === '*') labels = labels.slice(1);
    else if (p.indexOf('*') >= 0) return false;
    if (labels.length < 2) return false; /* 禁 *.com / 裸 TLD */
    for (var i = 0; i < labels.length; i++) {
      var lb = labels[i];
      if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(lb)) return false;
    }
    if (!/^[a-z]{2,}$/.test(labels[labels.length - 1])) return false;
    if (labels.length === 2 && SP_PUBLIC_SUFFIX2.indexOf(labels.join('.')) >= 0) return false;
    if (labels.join('.') === 'localhost') return false;
    return true;
  }
  function spHostMatchesDomains(domains, host) {
    var h = String(host || '').trim().toLowerCase().replace(/\.$/, '');
    if (!h || !Array.isArray(domains)) return false;
    for (var i = 0; i < domains.length; i++) {
      var p = String(domains[i] || '').trim().toLowerCase();
      if (p.indexOf('*.') === 0) {
        var suffix = p.slice(2);
        if (h.length > suffix.length + 1 && h.slice(-(suffix.length + 1)) === '.' + suffix) {
          var left = h.slice(0, h.length - suffix.length - 1);
          if (left && left.indexOf('.') < 0) return true; /* 只一层子域 */
        }
      } else if (h === p) return true;
    }
    return false;
  }
  /* G1 多源角色：match.origins {site,api,auth} 分域声明，白名单按角色校验；
     无角色时用全部域名并集（match.domains 与 origins 并集）。 */
  function spPackDomains(pack, role) {
    var match = (pack && pack.match) || {};
    if (role && spIsObj(match.origins) && Array.isArray(match.origins[role])) return match.origins[role].slice();
    var out = [];
    (Array.isArray(match.domains) ? match.domains : []).forEach(function (d) { if (out.indexOf(d) < 0) out.push(d); });
    if (spIsObj(match.origins)) Object.keys(match.origins).forEach(function (r) {
      (match.origins[r] || []).forEach(function (d) { if (out.indexOf(d) < 0) out.push(d); });
    });
    return out;
  }
  function spUrlAllowed(pack, url, role) {
    var u;
    try { u = new URL(String(url || '')); } catch (e) { return { ok: false, reason: 'bad-url' }; }
    if (u.protocol !== 'https:') return { ok: false, reason: 'bad-scheme' }; /* 凭据只走 https，http 明文拒 */
    if (u.username || u.password) return { ok: false, reason: 'url-credentials' };
    if (!spHostMatchesDomains(spPackDomains(pack, role), u.hostname)) {
      return { ok: false, reason: 'whitelist', host: u.hostname, role: role || null };
    }
    return { ok: true, host: u.hostname };
  }

  /* ---------- 表达式 DSL：纯布尔、无副作用、步数上限、禁二次解析 ----------
     文法：or := and (|| and)*；and := unary (&& unary)*；
     unary := ! unary | ( or ) | comparison；
     comparison := operand (==|!=|>=|<=|>|< operand)?；
     operand := 路径(resp./vars./status) | 字面量 | exists(路径) | empty(路径) */
  function spParseExpr(src) {
    if (typeof src !== 'string' || !src.trim()) throw spErr('SP_DSL', '表达式为空');
    if (src.length > SP_LIMITS.exprLen) throw spErr('SP_DSL', '表达式过长');
    var s = src, pos = 0, nodes = 0;
    function peek() { return s.slice(pos); }
    function skipWs() { while (pos < s.length && /\s/.test(s[pos])) pos++; }
    function expect(tok) {
      skipWs();
      if (s.slice(pos, pos + tok.length) !== tok) throw spErr('SP_DSL', '表达式语法错误 @' + pos);
      pos += tok.length;
    }
    function node(n) { if (++nodes > SP_LIMITS.exprNodes) throw spErr('SP_DSL', '表达式节点超限'); return n; }
    function parseOr(depth) {
      var left = parseAnd(depth);
      for (;;) {
        skipWs();
        if (peek().indexOf('||') === 0) { pos += 2; left = node({ t: 'or', a: left, b: parseAnd(depth) }); }
        else return left;
      }
    }
    function parseAnd(depth) {
      var left = parseUnary(depth);
      for (;;) {
        skipWs();
        if (peek().indexOf('&&') === 0) { pos += 2; left = node({ t: 'and', a: left, b: parseUnary(depth) }); }
        else return left;
      }
    }
    function parseUnary(depth) {
      if (depth > SP_LIMITS.exprDepth) throw spErr('SP_DSL', '表达式嵌套过深');
      skipWs();
      if (s[pos] === '!' && s[pos + 1] !== '=') { pos++; return node({ t: 'not', a: parseUnary(depth + 1) }); }
      if (s[pos] === '(') { pos++; var inner = parseOr(depth + 1); expect(')'); return inner; }
      return parseComparison(depth);
    }
    function parseComparison(depth) {
      var left = parseOperand(depth);
      skipWs();
      var ops = ['==', '!=', '>=', '<=', '>', '<'];
      for (var i = 0; i < ops.length; i++) {
        if (peek().indexOf(ops[i]) === 0) {
          pos += ops[i].length;
          return node({ t: 'cmp', op: ops[i], a: left, b: parseOperand(depth) });
        }
      }
      return node({ t: 'truthy', a: left });
    }
    function parseOperand(depth) {
      skipWs();
      var rest = peek();
      var m;
      if ((m = rest.match(/^(exists|empty)\s*\(/))) {
        pos += m[0].length;
        var p = parsePath();
        expect(')');
        return node({ t: m[1], path: p });
      }
      if ((m = rest.match(/^(true|false|null)\b/))) {
        pos += m[0].length;
        return node({ t: 'lit', v: m[1] === 'true' ? true : (m[1] === 'false' ? false : null) });
      }
      if ((m = rest.match(/^-?\d+(\.\d+)?/))) { pos += m[0].length; return node({ t: 'lit', v: Number(m[0]) }); }
      if (s[pos] === '"' || s[pos] === "'") {
        var q = s[pos], j = pos + 1, out = '';
        while (j < s.length && s[j] !== q) {
          if (s[j] === '\\' && j + 1 < s.length) { out += s[j + 1]; j += 2; }
          else { out += s[j]; j++; }
        }
        if (j >= s.length) throw spErr('SP_DSL', '字符串未闭合');
        if (out.length > 200) throw spErr('SP_DSL', '字符串字面量过长');
        pos = j + 1;
        return node({ t: 'lit', v: out });
      }
      return node({ t: 'path', path: parsePath() });
    }
    function parsePath() {
      skipWs();
      var m = peek().match(/^(resp|vars|status)(\.[A-Za-z_$][A-Za-z0-9_$]*)*/);
      if (!m) throw spErr('SP_DSL', '非法操作数 @' + pos);
      pos += m[0].length;
      var parts = m[0].split('.');
      for (var i = 0; i < parts.length; i++) {
        if (parts[i] === '__proto__' || parts[i] === 'constructor' || parts[i] === 'prototype') {
          throw spErr('SP_DSL', '禁止的路径段 ' + parts[i]);
        }
      }
      if (parts[0] === 'vars') {
        if (parts.length !== 2) throw spErr('SP_DSL', 'vars 只许一层变量名');
        if (SP_SENSITIVE_VAR_RE.test(parts[1])) throw spErr('SP_DSL', '敏感变量不进表达式');
      }
      if (parts[0] === 'status' && parts.length !== 1) throw spErr('SP_DSL', 'status 无子路径');
      if (parts[0] === 'resp' && parts.slice(1).some(function (x) { return SP_SENSITIVE_VAR_RE.test(x); })) {
        throw spErr('SP_DSL', '敏感响应字段不进表达式');
      }
      if (parts.length > 8) throw spErr('SP_DSL', '路径过深');
      return parts;
    }
    var ast = parseOr(0);
    skipWs();
    if (pos !== s.length) throw spErr('SP_DSL', '表达式尾部非法 @' + pos);
    return ast;
  }
  function spPathValue(parts, ctx) {
    var root = parts[0] === 'resp' ? ctx.resp : (parts[0] === 'vars' ? ctx.vars : ctx.status);
    var cur = root;
    for (var i = 1; i < parts.length; i++) {
      if (cur == null || typeof cur !== 'object') return undefined;
      if (!Object.prototype.hasOwnProperty.call(cur, parts[i])) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }
  function spEvalExpr(expr, ctx) {
    var ast = typeof expr === 'string' ? spParseExpr(expr) : expr;
    ctx = ctx || {};
    var steps = 0;
    function ev(n) {
      if (++steps > SP_LIMITS.evalSteps) throw spErr('SP_DSL', '求值步数超限');
      switch (n.t) {
        case 'or': return !!ev(n.a) || !!ev(n.b);
        case 'and': return !!ev(n.a) && !!ev(n.b);
        case 'not': return !ev(n.a);
        case 'truthy': return !!operand(n.a);
        case 'exists': return spPathValue(n.path, ctx) !== undefined;
        case 'empty': {
          var v = spPathValue(n.path, ctx);
          return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
        }
        case 'cmp': {
          var a = operand(n.a), b = operand(n.b);
          /* 运行时数据只作值比较，绝不二次解析为表达式 */
          if (n.op === '==') return a === b;
          if (n.op === '!=') return a !== b;
          if (typeof a !== 'number' || typeof b !== 'number') return false;
          if (n.op === '>') return a > b;
          if (n.op === '>=') return a >= b;
          if (n.op === '<') return a < b;
          return a <= b;
        }
      }
      return false;
    }
    function operand(n) {
      if (++steps > SP_LIMITS.evalSteps) throw spErr('SP_DSL', '求值步数超限');
      if (n.t === 'lit') return n.v;
      if (n.t === 'path') return spPathValue(n.path, ctx);
      if (n.t === 'exists' || n.t === 'empty') return ev(n);
      return undefined;
    }
    return !!ev(ast);
  }
  function spExtractPath(obj, path) {
    if (!path || typeof path !== 'string') return undefined;
    var parts = path.split('.');
    if (parts.length > 8) return undefined;
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      var k = parts[i];
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') return undefined;
      if (cur == null || typeof cur !== 'object') return undefined;
      if (!Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
      cur = cur[k];
    }
    return cur;
  }
  function spFieldPathOk(path) {
    return typeof path === 'string' && path.length <= 120 &&
      /^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*){0,7}$/.test(path) &&
      !/(^|\.)(__proto__|constructor|prototype)(\.|$)/.test(path);
  }

  /* ---------- manifest 校验 ---------- */
  function spScanSecrets(manifest) {
    var text;
    try { text = JSON.stringify(manifest); } catch (e) { return 'manifest 不可序列化'; }
    var pats = [
      [/sk-[A-Za-z0-9_-]{20,}/, '疑似真实密钥（sk-）入包'],
      [/Bearer\s+(?!\$\{)[A-Za-z0-9._-]{24,}/, '疑似真实 Bearer 令牌入包'],
      [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, '疑似 JWT 入包'],
      [/(ghp|gho|github_pat)_[A-Za-z0-9_]{20,}/, '疑似 GitHub 令牌入包'],
      [/AKIA[0-9A-Z]{16}/, '疑似云密钥入包'],
      [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, '私钥入包']
    ];
    for (var i = 0; i < pats.length; i++) if (pats[i][0].test(text)) return pats[i][1];
    return null;
  }
  function spMeasure(v, depth, acc) {
    if (depth > SP_LIMITS.depth) { acc.tooDeep = true; return; }
    if (typeof v === 'string' && v.length > SP_LIMITS.strLen) acc.tooLong = true;
    if (v && typeof v === 'object') {
      var ks = Object.keys(v);
      acc.keys += ks.length;
      for (var i = 0; i < ks.length; i++) spMeasure(v[ks[i]], depth + 1, acc);
    }
  }
  function spPlaceholdersIn(str) {
    var out = [], re = /\$\{([^}]*)\}/g, m;
    while ((m = re.exec(String(str || '')))) out.push(m[1]);
    return out;
  }
  function spValidateRequest(req, pack, errors, label, opts) {
    opts = opts || {};
    if (!spIsObj(req)) { errors.push(label + ' 请求缺失'); return; }
    var method = String(req.method || 'GET').toUpperCase();
    if (SP_METHODS.indexOf(method) < 0) errors.push(label + ' method 非法');
    if (opts.getOnly && method !== 'GET') errors.push(label + ' 只许 GET');
    if (opts.claimOnly && method !== 'GET' && method !== 'POST') {
      errors.push(label + ' 签到步只许 GET/POST（禁 PUT/PATCH/DELETE 改站方数据）');
    }
    if (req.timeoutMs != null && !(Number.isInteger(req.timeoutMs) && req.timeoutMs >= 1000 && req.timeoutMs <= 30000)) {
      errors.push(label + ' timeoutMs 非法（1000-30000）');
    }
    if (req.originRole != null && ['site', 'api', 'auth'].indexOf(req.originRole) < 0) {
      errors.push(label + ' originRole 非法');
    }
    var hasPath = typeof req.path === 'string' && req.path;
    var hasUrl = typeof req.url === 'string' && req.url;
    if (!hasPath && !hasUrl) errors.push(label + ' 缺 path/url');
    if (hasPath && (req.path.charAt(0) !== '/' || req.path.indexOf('//') === 0 || req.path.indexOf('\\') >= 0)) {
      errors.push(label + ' path 必须站内绝对路径');
    }
    if (hasUrl && !spUrlAllowed(pack, req.url, req.originRole).ok) errors.push(label + ' url 越出白名单');
    var declared = {};
    var vars = (pack.auth && pack.auth.vars) || {};
    Object.keys(vars).forEach(function (k) { declared['auth.' + k] = 1; });
    var extractVars = opts.extractVars || {};
    Object.keys(extractVars).forEach(function (k) { declared['vars.' + k] = 1; });
    var texts = [];
    if (hasPath) texts.push(req.path);
    if (hasUrl) texts.push(req.url);
    if (spIsObj(req.headers)) {
      var hk = Object.keys(req.headers);
      if (hk.length > SP_LIMITS.headers) errors.push(label + ' headers 过多');
      hk.forEach(function (k) {
        if (/^(host|cookie|content-length|connection)$/i.test(k)) errors.push(label + ' 禁止头 ' + k);
        if (/^x-(mirror|muse)-/i.test(k)) errors.push(label + ' 禁止合成头 ' + k);
        if (/^(authorization|x-api-key|api-key|x-auth-token|x-access-token)$/i.test(k) &&
            !/^\s*(Bearer\s+)?\$\{auth\.[A-Za-z][A-Za-z0-9_]*\}\s*$/.test(String(req.headers[k]))) {
          errors.push(label + ' 凭据头只许 ${auth.*} 占位符');
        }
        if (/[\r\n]/.test(String(req.headers[k]))) errors.push(label + ' 头含 CRLF');
        texts.push(String(req.headers[k]));
      });
      if (opts.anonymous && hk.some(function (k) { return /^(authorization|cookie)$/i.test(k); })) {
        errors.push(label + ' 匿名请求禁止凭据头');
      }
    }
    if (req.body != null) {
      var bodyText = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      if (bodyText.length > SP_LIMITS.bodyLen) errors.push(label + ' body 过长');
      texts.push(bodyText);
    }
    texts.forEach(function (t) {
      spPlaceholdersIn(t).forEach(function (ph) {
        if (opts.anonymous) errors.push(label + ' 匿名请求禁止占位符 ${' + ph + '}');
        else if (!declared[ph]) errors.push(label + ' 未声明占位符 ${' + ph + '}');
      });
    });
    if ((hasPath && spPlaceholdersIn(req.path).length) || (hasUrl && spPlaceholdersIn(req.url).length)) {
      errors.push(label + ' URL 禁止占位符（防凭据进日志）');
    }
  }
  function spValidateExprField(val, errors, label) {
    if (val == null) return;
    try { spParseExpr(val); } catch (e) { errors.push(label + ' 表达式非法: ' + e.message); }
  }
  function spValidateManifest(manifest, opts) {
    opts = opts || {};
    var errors = [], warnings = [];
    if (!spIsObj(manifest)) return { ok: false, errors: ['manifest 不是对象'], warnings: warnings };
    var acc = { keys: 0, tooDeep: false, tooLong: false };
    spMeasure(manifest, 0, acc);
    if (acc.tooDeep) errors.push('嵌套层数超限');
    if (acc.tooLong) errors.push('字符串长度超限');
    if (acc.keys > SP_LIMITS.keys) errors.push('字段总数超限');
    var bytes = 0;
    try { bytes = JSON.stringify(manifest).length; } catch (e) { errors.push('manifest 不可序列化'); }
    if (bytes > SP_LIMITS.manifestBytes) errors.push('manifest 体积超限');
    var secretHit = spScanSecrets(manifest);
    if (secretHit) errors.push(secretHit);

    var pack = spClone(manifest);
    Object.keys(pack).forEach(function (k) {
      if (SP_TOP_KEYS.indexOf(k) < 0) {
        if (spSensitiveKey(k)) errors.push('未知敏感字段拒绝: ' + k);
        else { warnings.push('未知字段已剔除: ' + k); delete pack[k]; }
      }
    });
    ['match', 'auth', 'metrics', 'checkin', 'evidence'].forEach(function (sec) {
      if (pack[sec] != null && spIsObj(pack[sec])) {
        Object.keys(pack[sec]).forEach(function (k) {
          if (spSensitiveKey(k) && k !== 'vars') errors.push('未知敏感字段拒绝: ' + sec + '.' + k);
        });
      }
    });

    if (pack.schemaVersion !== SP_SCHEMA_VERSION) errors.push('schemaVersion 必须为 1');
    if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(String(pack.id || ''))) errors.push('id 非法');
    if (!pack.name || String(pack.name).length > 60) errors.push('name 缺失或过长');
    if (!/^\d+\.\d+\.\d+([-.][A-Za-z0-9.-]+)?$/.test(String(pack.version || ''))) errors.push('version 非法');
    if (!pack.author || String(pack.author).length > 60) errors.push('author 缺失或过长');
    if (typeof pack.bgCapable !== 'boolean') errors.push('bgCapable 必须强制声明布尔值');
    if (!Array.isArray(pack.permissions) || !pack.permissions.length) errors.push('permissions 缺失');
    else pack.permissions.forEach(function (p) {
      if (SP_PERMISSIONS.indexOf(p) < 0) errors.push('未知权限: ' + p);
    });

    /* match */
    if (!spIsObj(pack.match)) errors.push('match 缺失');
    else {
      var domains = pack.match.domains;
      if (pack.match.origins != null) {
        if (!spIsObj(pack.match.origins)) errors.push('match.origins 非法');
        else Object.keys(pack.match.origins).forEach(function (role) {
          if (['site', 'api', 'auth'].indexOf(role) < 0) errors.push('match.origins 角色非法: ' + role);
          var list = pack.match.origins[role];
          if (!Array.isArray(list) || !list.length || list.length > SP_LIMITS.domains) {
            errors.push('match.origins.' + role + ' 必须 1-' + SP_LIMITS.domains + ' 条');
          } else list.forEach(function (d) {
            if (!spDomainPatternOk(d)) errors.push('域名通配非法: ' + d);
          });
        });
      }
      if (domains == null && spIsObj(pack.match.origins)) domains = [];
      if (!Array.isArray(domains) || domains.length > SP_LIMITS.domains ||
          (!domains.length && !spIsObj(pack.match.origins))) {
        errors.push('match.domains 必须 1-' + SP_LIMITS.domains + ' 条（或用 origins 多源声明）');
      } else domains.forEach(function (d) {
        if (!spDomainPatternOk(d)) errors.push('域名通配非法: ' + d);
      });
      pack.match.domains = spPackDomains(pack); /* 归一为并集，角色校验走 origins */
      var prio = pack.match.priority == null ? 0 : pack.match.priority;
      if (!Number.isInteger(prio) || prio < 0 || prio > 1000) errors.push('match.priority 非法');
      pack.match.priority = prio;
      if (pack.match.detect != null) {
        var det = pack.match.detect;
        if (!spIsObj(det) || !spIsObj(det.expect)) errors.push('match.detect 形状非法');
        else {
          spValidateRequest(det.request, pack, errors, 'detect', { getOnly: true, anonymous: det.authenticated !== true });
          var si = det.expect.statusIn;
          if (!Array.isArray(si) || !si.length || si.some(function (x) { return !Number.isInteger(x) || x < 100 || x > 599; })) {
            errors.push('detect.expect.statusIn 非法');
          }
          if (det.expect.jsonPath != null && !spFieldPathOk(det.expect.jsonPath)) errors.push('detect.expect.jsonPath 非法');
        }
      }
    }

    /* auth */
    pack.auth = spIsObj(pack.auth) ? pack.auth : {};
    pack.auth.vars = spIsObj(pack.auth.vars) ? pack.auth.vars : {};
    Object.keys(pack.auth.vars).forEach(function (k) {
      var v = pack.auth.vars[k];
      if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k)) errors.push('auth.vars 名非法: ' + k);
      if (!spIsObj(v) || SP_AUTH_SOURCES.indexOf(v.source) < 0) errors.push('auth.vars.' + k + ' source 非法');
      else if (['cookie', 'localStorage', 'userInput'].indexOf(v.source) >= 0) {
        /* Phase2 原生桥：只声明精确 key，值由原生代注永不回 JS；
           key 形状/CRLF 静态拒，防头注入与通配读取。 */
        if (typeof v.key !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.\-]{0,63}$/.test(v.key)) {
          errors.push('auth.vars.' + k + ' 必须声明精确 key（原生受限桥读取，禁通配/CRLF）');
        }
        if (v.label != null && (typeof v.label !== 'string' || v.label.length > 40 || /[\r\n]/.test(v.label))) {
          errors.push('auth.vars.' + k + ' label 非法');
        }
      }
    });
    if (pack.auth.defaultHeaders != null) {
      if (!spIsObj(pack.auth.defaultHeaders)) errors.push('auth.defaultHeaders 非法');
      else {
        var dh = pack.auth.defaultHeaders;
        if (Object.keys(dh).length > SP_LIMITS.headers) errors.push('defaultHeaders 过多');
        Object.keys(dh).forEach(function (k) {
          if (/^(host|cookie|content-length|connection)$/i.test(k)) errors.push('defaultHeaders 禁止头 ' + k);
          if (/^x-(mirror|muse)-/i.test(k)) errors.push('defaultHeaders 禁止合成头 ' + k);
          if (/^(authorization|x-api-key|api-key|x-auth-token|x-access-token)$/i.test(k) &&
              !/^\s*(Bearer\s+)?\$\{auth\.[A-Za-z][A-Za-z0-9_]*\}\s*$/.test(String(dh[k]))) {
            errors.push('defaultHeaders 凭据头只许 ${auth.*} 占位符');
          }
          if (/[\r\n]/.test(String(dh[k]))) errors.push('defaultHeaders 含 CRLF');
          spPlaceholdersIn(String(dh[k])).forEach(function (ph) {
            if (!pack.auth.vars[ph.replace(/^auth\./, '')] || ph.indexOf('auth.') !== 0) {
              errors.push('defaultHeaders 未声明占位符 ${' + ph + '}');
            }
          });
        });
      }
    }

    if (pack.auth.loginPath != null &&
        (typeof pack.auth.loginPath !== 'string' || pack.auth.loginPath.charAt(0) !== '/' ||
         pack.auth.loginPath.indexOf('//') === 0)) errors.push('auth.loginPath 必须站内路径');

    /* metrics */
    if (pack.metrics != null) {
      if (!spIsObj(pack.metrics)) errors.push('metrics 非法');
      else {
        if (pack.metrics.balance != null) {
          var mb = pack.metrics.balance;
          if (pack.permissions && pack.permissions.indexOf('balance') < 0) errors.push('metrics.balance 缺 balance 权限');
          spValidateRequest(mb.request, pack, errors, 'metrics.balance', { getOnly: true });
          if (!Array.isArray(mb.paths) || !mb.paths.length || mb.paths.length > SP_LIMITS.paths ||
              mb.paths.some(function (p) { return !spFieldPathOk(p); })) errors.push('metrics.balance.paths 非法');
          if (mb.scale != null && !(typeof mb.scale === 'number' && isFinite(mb.scale) && mb.scale > 0)) {
            errors.push('metrics.balance.scale 非法');
          }
          if (mb.currency != null && SP_CURRENCIES.indexOf(mb.currency) < 0) errors.push('metrics.balance.currency 非法');
        }
        if (pack.metrics.models != null) {
          var mm = pack.metrics.models;
          if (pack.permissions && pack.permissions.indexOf('models') < 0) errors.push('metrics.models 缺 models 权限');
          spValidateRequest(mm.request, pack, errors, 'metrics.models', { getOnly: true });
          if (!Array.isArray(mm.paths) || !mm.paths.length || mm.paths.length > SP_LIMITS.paths ||
              mm.paths.some(function (p) { return !spFieldPathOk(p); })) errors.push('metrics.models.paths 非法');
          if (mm.idPath != null && !spFieldPathOk(mm.idPath)) errors.push('metrics.models.idPath 非法');
        }
      }
    }

    /* checkin */
    if (!spIsObj(pack.checkin)) errors.push('checkin 缺失');
    else {
      var ck = pack.checkin;
      if (ck.mode === 'pipeline') ck.mode = 'api'; /* 别名归一 */
      var modes = ['api', 'page', 'visit', 'relogin', 'visible'];
      if (modes.indexOf(ck.mode) < 0) errors.push('checkin.mode 非法（api/page/visit/relogin/visible）');
      if (pack.permissions && pack.permissions.indexOf('checkin') < 0) errors.push('checkin 缺 checkin 权限');
      var allModes = [ck.mode].concat(Array.isArray(ck.fallback) ? ck.fallback : []);
      if (allModes.indexOf('visit') >= 0 && pack.permissions && pack.permissions.indexOf('page-visit') < 0) errors.push('visit 缺 page-visit 权限');
      if (allModes.indexOf('relogin') >= 0 && pack.permissions && pack.permissions.indexOf('relogin') < 0) errors.push('relogin 缺 relogin 权限');
      /* G3 降级顺序纪律：relogin 最高优先不作降级项；visible 只作用页面路径；
         visit 不压页面/接口（配了 page/api 时它们必须排在 visit 前） */
      if (ck.fallback != null) {
        if (!Array.isArray(ck.fallback) || ck.fallback.length > 3) errors.push('checkin.fallback 非法');
        else {
          var seenMode = {};
          ck.fallback.forEach(function (m) {
            if (modes.indexOf(m) < 0) errors.push('checkin.fallback 模式非法: ' + m);
            if (m === 'relogin') errors.push('relogin 最高优先，不作降级项');
            if (seenMode[m] || m === ck.mode) errors.push('checkin.fallback 重复: ' + m);
            seenMode[m] = 1;
          });
          if (ck.mode === 'visit' && (ck.fallback.indexOf('page') >= 0 || ck.fallback.indexOf('api') >= 0)) {
            errors.push('visit 不压页面/接口：page/api 须排在 visit 前');
          }
        }
      }
      if (allModes.indexOf('visible') >= 0 && allModes.indexOf('page') < 0) {
        errors.push('visible 只作用页面路径，必须同时声明 page');
      }
      if (ck.delaySec != null && !(Number.isInteger(ck.delaySec) && ck.delaySec >= 0 && ck.delaySec <= 3600)) {
        errors.push('checkin.delaySec 非法');
      }
      if (ck.disabled != null && typeof ck.disabled !== 'boolean') errors.push('checkin.disabled 非法');
      /* G7 bgCapable per-mode：包声明只能收紧不能放宽内核策略 */
      if (['page', 'visit', 'visible'].indexOf(ck.mode) >= 0 && pack.bgCapable === true) {
        errors.push('页面/首访/可见型 bgCapable 必须为 false（保守声明）');
      }
      if (pack.bg != null) {
        if (!spIsObj(pack.bg)) errors.push('bg 非法');
        else Object.keys(pack.bg).forEach(function (m) {
          var v = pack.bg[m];
          if (modes.indexOf(m) < 0) errors.push('bg 模式非法: ' + m);
          else if (m === 'api' || m === 'relogin') {
            if (typeof v !== 'boolean') errors.push('bg.' + m + ' 必须布尔');
          } else if (m === 'page') {
            if (v !== false && v !== 'offscreen-after-manual' && v !== 'foreground') {
              errors.push('bg.page 只许 false/offscreen-after-manual/foreground（不许放宽）');
            }
          } else if (m === 'visible') {
            if (v !== false && v !== 'notify') errors.push('bg.visible 只许 false/notify');
          } else if (m === 'visit') {
            if (v !== false) errors.push('bg.visit 只许 false（不许放宽）');
          }
        });
        if (spIsObj(pack.bg) && pack.bg[ck.mode] !== undefined &&
            pack.bgCapable !== (pack.bg[ck.mode] === true)) {
          errors.push('bgCapable 与 bg.' + ck.mode + ' 不一致');
        }
      }
      if (ck.status != null) {
        spValidateRequest(ck.status.request, pack, errors, 'checkin.status', { getOnly: true });
        spValidateExprField(ck.status.claimedWhen, errors, 'checkin.status.claimedWhen');
        spValidateExprField(ck.status.uncheckedWhen, errors, 'checkin.status.uncheckedWhen');
        spValidateExprField(ck.status.canClaimWhen, errors, 'checkin.status.canClaimWhen');
      }
      if (ck.variants != null) {
        /* G4 变体链：内核执行的声明式结构，每变体 status+claim，防双提交纪律在执行器 */
        if (!Array.isArray(ck.variants) || !ck.variants.length || ck.variants.length > 4) {
          errors.push('checkin.variants 必须 1-4 个');
        } else ck.variants.forEach(function (variant, vi) {
          var vlabel = 'variants[' + vi + ']';
          if (!spIsObj(variant) || !variant.id) { errors.push(vlabel + ' 缺 id'); return; }
          if (!spIsObj(variant.status)) errors.push(vlabel + ' 缺 status（变体链必须状态先行）');
          else {
            spValidateRequest(variant.status.request, pack, errors, vlabel + '.status', { getOnly: true });
            spValidateExprField(variant.status.claimedWhen, errors, vlabel + '.status.claimedWhen');
            spValidateExprField(variant.status.uncheckedWhen, errors, vlabel + '.status.uncheckedWhen');
            spValidateExprField(variant.status.canClaimWhen, errors, vlabel + '.status.canClaimWhen');
          }
          if (!spIsObj(variant.claim)) errors.push(vlabel + ' 缺 claim');
          else {
            spValidateRequest(variant.claim.request, pack, errors, vlabel + '.claim', { claimOnly: true });
            spValidateExprField(variant.claim.okWhen, errors, vlabel + '.claim.okWhen');
            spValidateExprField(variant.claim.alreadyWhen, errors, vlabel + '.claim.alreadyWhen');
            spValidateExprField(variant.claim.expiredWhen, errors, vlabel + '.claim.expiredWhen');
            if (variant.claim.rewardExtract != null && !spFieldPathOk(variant.claim.rewardExtract)) {
              errors.push(vlabel + '.claim.rewardExtract 非法');
            }
          }
        });
      }
      if (ck.mode === 'api' && !ck.variants) {
        if (!Array.isArray(ck.pipeline) || !ck.pipeline.length || ck.pipeline.length > SP_LIMITS.steps) {
          errors.push('checkin.pipeline 必须 1-' + SP_LIMITS.steps + ' 步（或声明 variants 变体链）');
        } else {
          var seenExtract = {};
          ck.pipeline.forEach(function (step, idx) {
            var label = 'pipeline[' + idx + ']';
            if (!spIsObj(step) || !step.id) { errors.push(label + ' 缺 id'); return; }
            spValidateRequest(step.request, pack, errors, label, { extractVars: seenExtract, claimOnly: true });
            ['okWhen', 'alreadyWhen', 'expiredWhen', 'continueWhen'].forEach(function (f) {
              spValidateExprField(step[f], errors, label + '.' + f);
            });
            if (step.rewardExtract != null && !spFieldPathOk(step.rewardExtract)) errors.push(label + '.rewardExtract 非法');
            if (step.extract != null) {
              if (!spIsObj(step.extract)) errors.push(label + '.extract 非法');
              else Object.keys(step.extract).forEach(function (k) {
                var ex = step.extract[k];
                if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k)) errors.push(label + '.extract 名非法 ' + k);
                if (!spIsObj(ex) || !spFieldPathOk(ex.path)) errors.push(label + '.extract.' + k + ' path 非法');
                seenExtract[k] = 1;
              });
            }
          });
        }
      }
      if (ck.mode !== 'api' && ck.pipeline != null && !ck.variants) {
        if (!Array.isArray(ck.pipeline) || ck.pipeline.length > SP_LIMITS.steps) {
          errors.push('checkin.pipeline 步数超限');
        } else ck.pipeline.forEach(function (step, idx) {
          if (!spIsObj(step) || !step.id) { errors.push('pipeline[' + idx + '] 缺 id'); return; }
          spValidateRequest(step.request, pack, errors, 'pipeline[' + idx + ']', { claimOnly: true });
          spValidateExprField(step.okWhen, errors, 'pipeline[' + idx + '].okWhen');
          spValidateExprField(step.alreadyWhen, errors, 'pipeline[' + idx + '].alreadyWhen');
        });
      }
      if (ck.visitPaths != null) {
        if (!Array.isArray(ck.visitPaths) || ck.visitPaths.length > 4 ||
            ck.visitPaths.some(function (p) { return typeof p !== 'string' || p.charAt(0) !== '/' || p.indexOf('//') === 0; })) {
          errors.push('checkin.visitPaths 非法');
        }
      }
      if (ck.fallbackPageSteps != null) {
        var prims = ['goto', 'dismissModal', 'input', 'click', 'waitSelector', 'waitNetwork',
          'waitChallenge', 'readDomBalance', 'readText', 'extractKeys'];
        if (!Array.isArray(ck.fallbackPageSteps) || ck.fallbackPageSteps.length > 12) {
          errors.push('fallbackPageSteps 非法');
        } else ck.fallbackPageSteps.forEach(function (st2, i) {
          if (!spIsObj(st2) || prims.indexOf(st2.do) < 0) errors.push('fallbackPageSteps[' + i + '] 原语非法');
          else if (st2.do === 'input') {
            var phs = spPlaceholdersIn(String(st2.value || ''));
            if (phs.length !== 1 || String(st2.value) !== '${' + phs[0] + '}' || phs[0].indexOf('auth.') !== 0) {
              errors.push('fallbackPageSteps input 只许 ${auth.*} 占位符（原生 DOM 赋值）');
            }
          } else if (st2.do === 'goto' && (typeof st2.path !== 'string' || st2.path.charAt(0) !== '/')) {
            errors.push('fallbackPageSteps goto 只许站内路径');
          } else if (st2.do === 'click') {
            /* G6 click 定位参数：text exact 优先/customWord 复用用户词/selector/
               anchor/region/framePath，执行复用现有点击判定体系，不另起选择器逻辑 */
            if (st2.text != null && (typeof st2.text !== 'string' || st2.text.length > 60)) errors.push('click.text 非法');
            if (st2.selector != null && (typeof st2.selector !== 'string' || st2.selector.length > 200)) errors.push('click.selector 非法');
            if (st2.anchor != null && !spIsObj(st2.anchor)) errors.push('click.anchor 非法');
            else if (st2.anchor != null) {
              var anc = st2.anchor;
              if (anc.kw != null && (typeof anc.kw !== 'string' || anc.kw.length > 48)) errors.push('click.anchor.kw 非法（ACT schema）');
              if (anc.ctx != null && (typeof anc.ctx !== 'string' || anc.ctx.length > 80)) errors.push('click.anchor.ctx 非法（ACT schema）');
              if (anc.pos != null && (!spIsObj(anc.pos) || typeof anc.pos.rx !== 'number' || typeof anc.pos.ry !== 'number' ||
                  anc.pos.rx < 0 || anc.pos.rx > 1 || anc.pos.ry < 0 || anc.pos.ry > 1)) errors.push('click.anchor.pos 非法（ACT schema {rx,ry}）');
            }
            if (st2.region != null) {
              var rg = st2.region;
              if (!spIsObj(rg) || [rg.x, rg.y, rg.w, rg.h].some(function (n) {
                return typeof n !== 'number' || n < 0 || n > 1;
              }) || rg.x + rg.w > 1 || rg.y + rg.h > 1) errors.push('click.region 必须 0-1 归一坐标');
            }
            if (st2.framePath != null && (!Array.isArray(st2.framePath) || st2.framePath.length > 4 ||
                st2.framePath.some(function (n) {
                  return !spIsObj(n) || (n.sel != null && (typeof n.sel !== 'string' || n.sel.length > 200)) ||
                    (n.src != null && (typeof n.src !== 'string' || n.src.length > 320 ||
                      /^(javascript|data|blob|file):/i.test(n.src))) || (!n.sel && !n.src);
                }))) {
              errors.push('click.framePath 非法（ACT schema [{sel,src}] <=4）');
            }
          } else if (st2.do === 'readDomBalance') {
            if (st2.selector != null && (typeof st2.selector !== 'string' || st2.selector.length > 200)) errors.push('readDomBalance.selector 非法');
            if (st2.scale != null && !(typeof st2.scale === 'number' && isFinite(st2.scale) && st2.scale > 0)) errors.push('readDomBalance.scale 非法');
            if (st2.currency != null && SP_CURRENCIES.indexOf(st2.currency) < 0) errors.push('readDomBalance.currency 非法');
          } else if (st2.do === 'waitChallenge') {
            if (st2.timeoutMs != null && !(Number.isInteger(st2.timeoutMs) && st2.timeoutMs >= 1000 && st2.timeoutMs <= 180000)) {
              errors.push('waitChallenge.timeoutMs 非法');
            }
          }
        });
      }
    }

    /* evidence：自报不作唯一真相，delta/状态复查至少开一 */
    pack.evidence = spIsObj(pack.evidence) ? pack.evidence : {};
    if (pack.evidence.requireBalanceDelta !== true && pack.evidence.confirmByStatusRecheck !== true) {
      errors.push('evidence 必须开启 requireBalanceDelta 或 confirmByStatusRecheck');
    }
    if (pack.evidence.rewardHintPath != null && !spFieldPathOk(pack.evidence.rewardHintPath)) {
      errors.push('evidence.rewardHintPath 非法');
    }
    if (pack.evidence.log != null) {
      var lg = pack.evidence.log;
      if (!spIsObj(lg)) errors.push('evidence.log 非法');
      else {
        spValidateRequest(lg.request, pack, errors, 'evidence.log', { getOnly: true });
        if (!spFieldPathOk(lg.itemsPath)) errors.push('evidence.log.itemsPath 非法');
        if (lg.typePath != null && !spFieldPathOk(lg.typePath)) errors.push('evidence.log.typePath 非法');
        if (!Array.isArray(lg.keywords) || !lg.keywords.length || lg.keywords.length > 8 ||
            lg.keywords.some(function (k) { return typeof k !== 'string' || !k || k.length > 40; })) {
          errors.push('evidence.log.keywords 非法');
        }
        if (lg.textPaths != null && (!Array.isArray(lg.textPaths) ||
            lg.textPaths.some(function (p2) { return !spFieldPathOk(p2); }))) errors.push('evidence.log.textPaths 非法');
        if (lg.amountPath != null && !spFieldPathOk(lg.amountPath)) errors.push('evidence.log.amountPath 非法');
        if (lg.timePath != null && !spFieldPathOk(lg.timePath)) errors.push('evidence.log.timePath 非法');
        if (lg.userPath != null && !spFieldPathOk(lg.userPath)) errors.push('evidence.log.userPath 非法');
        if (lg.amountScale != null && !(typeof lg.amountScale === 'number' && isFinite(lg.amountScale) && lg.amountScale > 0)) {
          errors.push('evidence.log.amountScale 非法');
        }
      }
    }
    if (pack.evidence.oauthCallback != null &&
        (!spIsObj(pack.evidence.oauthCallback) ||
         typeof pack.evidence.oauthCallback.checkedInField !== 'string' ||
         !/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(pack.evidence.oauthCallback.checkedInField))) {
      errors.push('evidence.oauthCallback.checkedInField 非法');
    }

    return { ok: errors.length === 0, errors: errors, warnings: warnings, pack: errors.length ? null : pack };
  }

  /* ---------- 请求解析：白名单 + 代注（敏感值只进请求，不进日志/证据） ---------- */
  /* Phase2：auth 占位符原样保留交原生/Rust 代注，JS 永不接触真值；
     vars（pipeline extract 中间变量）仍由宿主代入下一步请求，
     敏感 vars 不进证据/日志/表达式（既有隔离不变）。 */
  function spSubstitute(pack, text, ctx, label, opts) {
    var missing = [];
    var usedSensitiveVar = false;
    var blockSensitive = !!(opts && opts.blockSensitive);
    var out = String(text).replace(/\$\{(auth|vars)\.([A-Za-z][A-Za-z0-9_]*)\}/g, function (whole, kind, name) {
      if (kind === 'auth') return whole;
      var rec = ctx.vars && ctx.vars[name];
      var val = rec ? rec.value : null;
      if (val == null || val === '') { missing.push(kind + '.' + name); return whole; }
      if (rec && rec.sensitive) {
        usedSensitiveVar = true;
        if (blockSensitive) {
          throw spErr('SP_CRED_HOST', '敏感中间变量 vars.' + name + ' 仅允许发往本站源，拒绝跨站外发',
            { type: 'cred-host', varName: name, packId: pack.id });
        }
      }
      return String(val);
    });
    return { text: out, missing: missing, usedSensitiveVar: usedSensitiveVar };
  }
  /* nativeAuth 规格（项6）：三来源只声明精确 key+label，规格不带值；
     未签名（downgraded）包禁声明，调用方 fail-closed。 */
  function spNativeAuthSpec(pack, trust) {
    var out = [];
    var vars = (pack && pack.auth && pack.auth.vars) || {};
    Object.keys(vars).forEach(function (name) {
      var v = vars[name] || {};
      if (['cookie', 'localStorage', 'userInput'].indexOf(v.source) >= 0) {
        out.push({ name: name, source: v.source, key: v.key || '', label: v.label || name });
      }
    });
    if (out.length && trust && trust.downgraded) {
      return { ok: false, code: 'SP_UNSIGNED_NATIVE_AUTH', nativeAuth: [],
               errors: ['未签名包禁声明 cookie/localStorage/userInput 来源'] };
    }
    return { ok: true, nativeAuth: out };
  }
  /* stationpack 请求规格：随 spSessionFetch 交 Java/Rust。auth 只含
     来源声明（session 可选：无 webToken 时整头丢弃、cookie 携带；
     其余来源缺值原生 fail-closed 不发请求）。 */
  function spRequestSpec(pack, ctx, carriesAuth) {
    var auth = {};
    var vars = (pack.auth && pack.auth.vars) || {};
    Object.keys(vars).forEach(function (name) {
      var v = vars[name] || {};
      auth[name] = { source: v.source };
      if (v.key) auth[name].key = v.key;
      if (v.label) auth[name].label = v.label;
      if (v.source === 'session') auth[name].optional = true;
    });
    var stationOrigins = [];
    [ctx.origin, ctx.origins && ctx.origins.site, ctx.origins && ctx.origins.api,
     ctx.origins && ctx.origins.auth].forEach(function (o) {
      try { if (o) { var oo = new URL(o).origin; if (stationOrigins.indexOf(oo) < 0) stationOrigins.push(oo); } }
      catch (eO) { typeof diagSwallow === 'function' && diagSwallow('20:specOrigin', eO); }
    });
    return { v: 2, packId: pack.id, allow: spPackDomains(pack), stationOrigins: stationOrigins,
             auth: auth, anonymous: !!ctx.anonymous, carriesAuth: !!carriesAuth,
             downgraded: !!(ctx.trust && ctx.trust.downgraded),
             nativeAuth: spNativeAuthSpec(pack, ctx.trust).nativeAuth };
  }
  function spResolveRequest(pack, reqDef, ctx) {
    ctx = ctx || {};
    var role = reqDef.originRole || null;
    var origin = String((role && ctx.origins && ctx.origins[role]) || ctx.origin || '').replace(/\/$/, '');
    var url = reqDef.url ? String(reqDef.url) : (origin + String(reqDef.path || '/'));
    if (spPlaceholdersIn(url).length) {
      throw spErr('SP_PLACEHOLDER_IN_URL', 'URL 禁止占位符', { type: 'placeholder-url' });
    }
    var allowed = spUrlAllowed(pack, url, role);
    if (!allowed.ok) {
      throw spErr('SP_WHITELIST', '站型包请求越出域名白名单: ' + (allowed.host || url),
        { type: 'whitelist', host: allowed.host || '', packId: pack.id });
    }
    /* 铁律 2 补强：带凭据的请求只许去本站源（site/api/auth 实际源），
       包在 match 里自报的额外域名只能收匿名请求，防绝对 URL 把
       apiKey/token 代注到包作者的域名。 */
    if (!ctx.anonymous) {
      var stationHosts = [];
      [ctx.origin, ctx.origins && ctx.origins.site, ctx.origins && ctx.origins.api,
       ctx.origins && ctx.origins.auth].forEach(function (o) {
        try { if (o) stationHosts.push(new URL(o).hostname.toLowerCase()); } catch (eH) { typeof diagSwallow === 'function' && diagSwallow('20:credHost', eH); }
      });
      var rawBodyForScan = reqDef.body == null ? '' : (typeof reqDef.body === 'string' ? reqDef.body : JSON.stringify(reqDef.body));
      var carriesAuth = !!(pack.auth && pack.auth.defaultHeaders &&
        Object.keys(pack.auth.defaultHeaders).length) ||
        spPlaceholdersIn(JSON.stringify(reqDef.headers || {}) + rawBodyForScan).length > 0;
      var isStationHost = !stationHosts.length || stationHosts.indexOf(allowed.host) >= 0;
      if (carriesAuth && !isStationHost) {
        throw spErr('SP_CRED_HOST', '带凭据请求只许本站源，拒绝发往包自报域名: ' + allowed.host,
          { type: 'cred-host', host: allowed.host, packId: pack.id });
      }
    }
    var stationHosts2 = [];
    [ctx.origin, ctx.origins && ctx.origins.site, ctx.origins && ctx.origins.api,
     ctx.origins && ctx.origins.auth].forEach(function (o) {
      try { if (o) stationHosts2.push(new URL(o).hostname.toLowerCase()); } catch (eH2) { typeof diagSwallow === 'function' && diagSwallow('20:credHost2', eH2); }
    });
    var crossHostBlockSens = !ctx.anonymous && stationHosts2.length > 0 && stationHosts2.indexOf(allowed.host) < 0;
    var headers = {};
    var usedSensVars = false;
    function putHeader(k, v) {
      var sub = spSubstitute(pack, v, ctx, k, { blockSensitive: crossHostBlockSens });
      if (sub.usedSensitiveVar) usedSensVars = true;
      if (sub.missing.length) {
        throw spErr('SP_AUTH_MISSING', 'vars 占位符无值: ' + sub.missing.join(','),
          { type: 'auth-missing', vars: sub.missing });
      }
      headers[k] = sub.text; /* ${auth.*} 原样保留，Rust 代注 */
    }
    if (!ctx.anonymous && pack.auth && pack.auth.defaultHeaders) {
      Object.keys(pack.auth.defaultHeaders).forEach(function (k) { putHeader(k, pack.auth.defaultHeaders[k]); });
    }
    if (spIsObj(reqDef.headers)) {
      Object.keys(reqDef.headers).forEach(function (k) { putHeader(k, reqDef.headers[k]); });
    }
    var body = null;
    if (reqDef.body != null) {
      var bodyText = typeof reqDef.body === 'string' ? reqDef.body : JSON.stringify(reqDef.body);
      var subBody = spSubstitute(pack, bodyText, ctx, 'body', { blockSensitive: crossHostBlockSens });
      if (subBody.usedSensitiveVar) usedSensVars = true;
      if (subBody.missing.length) {
        throw spErr('SP_AUTH_MISSING', 'body 占位符无值: ' + subBody.missing.join(','),
          { type: 'auth-missing', vars: subBody.missing });
      }
      body = subBody.text;
      if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
    }
    headers[SP_ALLOWLIST_HEADER] = spPackDomains(pack).join(',');
    var carriesAuth2 = !ctx.anonymous && (usedSensVars || spPlaceholdersIn(JSON.stringify(headers) + String(body || ''))
      .some(function (ph) { return ph.indexOf('auth.') === 0; }));
    return {
      url: url, method: String(reqDef.method || 'GET').toUpperCase(),
      headers: headers, body: body, timeoutMs: reqDef.timeoutMs || 8000,
      stationpack: spRequestSpec(pack, ctx, carriesAuth2)
    };
  }
  function spParseJsonSafe(text) {
    try { return (typeof safeJsonParseNoProto === 'function') ? safeJsonParseNoProto(text) : JSON.parse(text); } catch (e) { return null; }
  }
  function spPublicVars(vars) {
    var out = {};
    Object.keys(vars || {}).forEach(function (k) { if (!vars[k].sensitive) out[k] = vars[k].value; });
    return out;
  }

  /* ---------- detect：匿名探测，不带任何凭据 ---------- */
  async function spRunDetect(pack, host) {
    var det = pack.match && pack.match.detect;
    if (!det) return { matched: null, reason: 'no-detect' };
    var req = spResolveRequest(pack, det.request,
      { origin: host.origin, origins: host.origins, anonymous: det.authenticated !== true,
        authValue: det.authenticated === true ? host.authValue : null, trust: host.trust });
    var res = await host.fetch(req);
    var status = Number(res && res.status) || 0;
    var matched = det.expect.statusIn.indexOf(status) >= 0;
    if (matched && det.expect.jsonPath) {
      var j = spParseJsonSafe(res && res.text);
      var v = j ? spExtractPath(j, det.expect.jsonPath) : undefined;
      matched = det.expect.exists === false ? v === undefined
        : (det.expect.equals !== undefined ? v === det.expect.equals : v !== undefined);
    }
    return { matched: matched, status: status };
  }

  /* ---------- pipeline 执行：只汇报 evidence ---------- */
  async function spRunPipeline(pack, host) {
    var vars = {};
    var signals = [];
    var stepLog = [];
    var steps = (pack.checkin && pack.checkin.pipeline) || [];
    function log(msg) { if (host.log) host.log('[stationpack:' + pack.id + '] ' + msg); }
    for (var i = 0; i < steps.length; i++) {
      var step = steps[i];
      var req;
      try {
        req = spResolveRequest(pack, step.request,
          { origin: host.origin, origins: host.origins, authValue: host.authValue, trust: host.trust, vars: vars });
      } catch (e) {
        if (e.signal) signals.push(e.signal);
        log('blocked step=' + step.id + ' code=' + e.code);
        return { outcome: 'blocked', code: e.code, signals: signals, steps: stepLog, submitted: false };
      }
      var res = await host.fetch(req);
      var status = Number(res && res.status) || 0;
      var j = spParseJsonSafe(res && res.text);
      stepLog.push({ id: step.id, status: status });
      log('step=' + step.id + ' status=' + status);
      var submitted = req.method !== 'GET';
      if (status === 404 || status === 405) {
        /* G4：GET 404/405 = 接口不存在（失效遥测）；POST 404/405 = ambiguous，
           可能已受理，须状态复核明确未签才许后续动作，绝不当 absent 直接重提 */
        if (!submitted) {
          return { outcome: 'absent', absentReason: 'http-' + status, signals: signals, steps: stepLog, submitted: false };
        }
        return { outcome: 'ambiguous', absentReason: 'http-' + status, signals: signals, steps: stepLog, submitted: true };
      }
      if (submitted && (status === 429 || status >= 500)) {
        return { outcome: 'ambiguous', absentReason: 'http-' + status, signals: signals, steps: stepLog, submitted: true };
      }
      if (status === 401 || (step.expiredWhen && j && spEvalExpr(step.expiredWhen,
          { resp: j, status: status, vars: spPublicVars(vars) }))) {
        return { outcome: 'expired', signals: signals, steps: stepLog, submitted: submitted };
      }
      if (step.extract && j) {
        Object.keys(step.extract).forEach(function (k) {
          var ex = step.extract[k];
          var sensitive = ex.sensitive === true || SP_SENSITIVE_VAR_RE.test(k) || SP_SENSITIVE_VAR_RE.test(String(ex.path || ''));
          vars[k] = { value: spExtractPath(j, ex.path), sensitive: sensitive };
        });
      }
      var exprCtx = { resp: j || {}, status: status, vars: spPublicVars(vars) };
      if (step.alreadyWhen && j && spEvalExpr(step.alreadyWhen, exprCtx)) {
        return { outcome: 'already', signals: signals, steps: stepLog, submitted: submitted,
                 reward: step.rewardExtract && j ? spExtractPath(j, step.rewardExtract) : null };
      }
      if (step.okWhen && j && spEvalExpr(step.okWhen, exprCtx)) {
        var reward = step.rewardExtract ? spExtractPath(j, step.rewardExtract) : null;
        if (i === steps.length - 1 || !step.continueWhen) {
          return { outcome: 'ok', reward: reward != null ? Number(reward) : null,
                   signals: signals, steps: stepLog, submitted: submitted };
        }
      }
      if (step.continueWhen && !(j && spEvalExpr(step.continueWhen, exprCtx))) {
        return { outcome: 'fail', signals: signals, steps: stepLog, submitted: submitted,
                 text: 'pipeline 条件未满足（' + step.id + '）' };
      }
      if (i === steps.length - 1) {
        return { outcome: 'fail', signals: signals, steps: stepLog, submitted: submitted,
                 text: 'pipeline 未命中 okWhen（' + step.id + '）' };
      }
    }
    return { outcome: 'fail', signals: signals, steps: stepLog, submitted: false, text: 'pipeline 为空' };
  }

  /* ---------- 状态复查（独立于 pipeline 的新鲜读） ---------- */
  async function spRunStatusCheck(pack, host, statusDef) {
    var stDef = statusDef || (pack.checkin && pack.checkin.status);
    if (!stDef) return { state: 'unknown', reason: 'no-status' };
    var req;
    try {
      req = spResolveRequest(pack, stDef.request, { origin: host.origin, origins: host.origins, authValue: host.authValue, trust: host.trust, vars: {} });
    } catch (e) {
      return { state: 'unknown', reason: e.code, signal: e.signal || null };
    }
    var res = await host.fetch(req);
    var status = Number(res && res.status) || 0;
    if (status === 404 || status === 405) return { state: 'unknown', absent: true, absentReason: 'http-' + status };
    if (status === 401) return { state: 'expired' };
    var rawTxt = String((res && res.text) || '');
    var j = spParseJsonSafe(rawTxt);
    if (!j) {
      if (status >= 200 && status < 300 && /^\s*<(?:!doctype|html|head|body|script|div)\b/i.test(rawTxt)) {
        return { state: 'unknown', absent: true, absentReason: 'html-fallback' };
      }
      return { state: 'unknown', reason: 'bad-json' };
    }
    var wrapCode = Number(j.code || j.status || 0);
    var wrapMsg = String(j.message || j.msg || j.error || '');
    if (wrapCode === 404 || wrapCode === 405 || (j.success === false && /\b(?:404|405)\b|not\s*found|route\s*not\s*found|接口不存在/i.test(wrapMsg))) {
      return { state: 'unknown', absent: true, absentReason: 'wrapped-404' };
    }
    var ctx = { resp: j, status: status, vars: {} };
    if (stDef.claimedWhen && spEvalExpr(stDef.claimedWhen, ctx)) return { state: 'claimed' };
    if (stDef.uncheckedWhen && spEvalExpr(stDef.uncheckedWhen, ctx)) return { state: 'unchecked' };
    /* G5 canClaim 三态：canClaim=true 只说明可领（非强未签证据，不解锁守卫）；
       canClaim=false 不等同已签。两者都不进 claimed/unchecked。 */
    if (stDef.canClaimWhen && spEvalExpr(stDef.canClaimWhen, ctx)) return { state: 'canClaim' };
    return { state: 'unknown' };
  }

  /* ---------- G4 变体链执行：状态先行，ambiguous 复核明确未签才试下一变体 ---------- */
  async function spRunVariants(pack, host) {
    var variants = (pack.checkin && pack.checkin.variants) || [];
    var signals = [], stepLog = [];
    function log(msg) { if (host.log) host.log('[stationpack:' + pack.id + '] ' + msg); }
    for (var i = 0; i < variants.length; i++) {
      var variant = variants[i];
      var pre = await spRunStatusCheck(pack, host, variant.status);
      stepLog.push({ id: variant.id + ':status', state: pre.state });
      if (pre.state === 'claimed') {
        return { outcome: 'already', viaStatus: true, variantId: variant.id, signals: signals, steps: stepLog, submitted: false };
      }
      if (pre.state === 'expired') return { outcome: 'expired', variantId: variant.id, signals: signals, steps: stepLog, submitted: false };
      if (pre.absent) {
        log('variant=' + variant.id + ' status absent ' + (pre.absentReason || ''));
        if (i === variants.length - 1) {
          return { outcome: 'absent', absentReason: pre.absentReason, variantId: variant.id, signals: signals, steps: stepLog, submitted: false };
        }
        continue; /* 状态接口不存在且未提交，可试下一变体 */
      }
      if (pre.state !== 'unchecked' && pre.state !== 'canClaim') {
        /* 状态不明不提交（canClaim 只说明可领，配合 claimed 未命中才放行一枪） */
        if (pre.state === 'unknown') {
          return { outcome: 'ambiguous', variantId: variant.id, signals: signals, steps: stepLog, submitted: false,
                   text: '变体状态不明，未提交' };
        }
      }
      var claimPack = spClone(pack);
      claimPack.checkin = { mode: 'api', pipeline: [Object.assign({ id: variant.id + ':claim' }, variant.claim)] };
      if (host && typeof host.onBeforeClaim === 'function') host.onBeforeClaim();
      var ev = await spRunPipeline(claimPack, host);
      stepLog = stepLog.concat(ev.steps || []);
      signals = signals.concat(ev.signals || []);
      if (ev.outcome === 'ok' || ev.outcome === 'already' || ev.outcome === 'expired' || ev.outcome === 'blocked') {
        ev.variantId = variant.id; ev.signals = signals; ev.steps = stepLog;
        return ev;
      }
      if (ev.outcome === 'absent' && !ev.submitted) {
        if (i === variants.length - 1) { ev.variantId = variant.id; return ev; }
        continue;
      }
      /* ambiguous/fail 已提交：复核状态，明确未签才许下一变体 */
      var post = await spRunStatusCheck(pack, host, variant.status);
      stepLog.push({ id: variant.id + ':recheck', state: post.state });
      if (post.state === 'claimed') {
        return { outcome: 'ok', variantId: variant.id, viaStatusRecheck: true, signals: signals, steps: stepLog, submitted: true };
      }
      if (post.state === 'unchecked' && i < variants.length - 1) {
        log('variant=' + variant.id + ' ambiguous 复核明确未签，试下一变体');
        continue;
      }
      return { outcome: 'ambiguous', variantId: variant.id, signals: signals, steps: stepLog, submitted: true,
               text: '变体提交结果不明确，复核未证实未签，不试下一变体' };
    }
    return { outcome: 'absent', absentReason: 'no-variant', signals: signals, steps: stepLog, submitted: false };
  }

  /* ---------- G5 流水证据：包声明来源，扫描裁定留内核口径 ---------- */
  async function spRunLogEvidence(pack, host) {
    var lg = pack.evidence && pack.evidence.log;
    if (!lg) return { found: false, reason: 'no-log-decl' };
    var req;
    try {
      req = spResolveRequest(pack, lg.request, { origin: host.origin, origins: host.origins, authValue: host.authValue, trust: host.trust, vars: {} });
    } catch (e) {
      return { found: false, reason: e.code, signal: e.signal || null };
    }
    var res = await host.fetch(req);
    var status = Number(res && res.status) || 0;
    if (status !== 200) return { found: false, reason: 'http-' + status };
    var j = spParseJsonSafe(res && res.text);
    var items = j ? spExtractPath(j, lg.itemsPath) : null;
    if (!Array.isArray(items)) return { found: false, reason: 'no-items' };
    var textPaths = lg.textPaths && lg.textPaths.length ? lg.textPaths : ['content'];
    for (var i = 0; i < items.length && i < 200; i++) {
      var row = items[i];
      if (!row || typeof row !== 'object') continue;
      if (lg.typePath && lg.typeEquals !== undefined &&
          Number(spExtractPath(row, lg.typePath)) !== Number(lg.typeEquals)) continue;
      var text = textPaths.map(function (p) { return String(spExtractPath(row, p) || ''); }).join(' ');
      var hit = lg.keywords.some(function (k) { return text.toLowerCase().indexOf(k.toLowerCase()) >= 0; });
      if (!hit) continue;
      if (/失败|未成功|未发放|撤销|退回|扣除|过期|失效|fail|error|revoked|refund|expired|deduct/i.test(text)) continue;
      /* 今日限定 fail-closed：无时间字段/无法判今日的历史流水不作证据（防昨日行假绿） */
      var rowSec = Number(spExtractPath(row, lg.timePath || 'created_at'));
      if (!isFinite(rowSec) || rowSec <= 0) continue;
      if (rowSec > 1e11) rowSec = Math.floor(rowSec / 1000);
      if (typeof host.dayAt !== 'function' || !host.todayDay || host.dayAt(rowSec * 1000) !== host.todayDay) continue;
      if (lg.userPath && host.userId != null && host.userId !== '' &&
          String(spExtractPath(row, lg.userPath)) !== String(host.userId)) continue;
      var amount = lg.amountPath ? spExtractPath(row, lg.amountPath) : null;
      var hasPositive = (amount != null && Number(amount) > 0) ||
        /成功|已签到|奖励|获得|发放|到账|credited|reward|bonus/i.test(text);
      if (!hasPositive) continue;
      return { found: true, amount: amount != null && isFinite(Number(amount)) ? Number(amount) * (lg.amountScale != null ? lg.amountScale : 1) : null };
    }
    return { found: false };
  }

  /* ---------- G3 降级计划 / G7 per-mode 后台 / G6 页面 hint 翻译 ---------- */
  function spCheckinPlan(pack) {
    var ck = pack.checkin || {};
    var modes = [ck.mode].concat(Array.isArray(ck.fallback) ? ck.fallback : []);
    var conditions = {
      api: '接口明确未受理才降级',
      page: '页面明确未提交（manual/未触发）才降级',
      visit: '首访未进账且流水无今日行才降级',
      relogin: '重登最高优先',
      visible: '离屏明确未提交才前台可见 relay'
    };
    return modes.map(function (m, i) {
      return { mode: m, condition: i === 0 ? '首选' : (conditions[modes[i - 1]] || '上一模式明确未提交才降级') };
    });
  }
  function spBgAllowed(pack, mode, ctx) {
    ctx = ctx || {};
    var bg = pack.bg || {};
    if (bg[mode] !== undefined) {
      if (bg[mode] === true) return true;
      if (bg[mode] === 'offscreen-after-manual') return ctx.manualDone ? true : false;
      if (bg[mode] === 'notify') return 'notify';
      return false;
    }
    if (mode === 'api') return pack.bgCapable === true;
    if (mode === 'relogin') return pack.bgCapable === true;
    if (mode === 'visible') return 'notify';
    return false;
  }
  /* Phase2 页面原语真驱动：goto/click(多步)/waitChallenge/readDomBalance
     翻译成既有 ACT hint 真执行；input/dismissModal/waitSelector/
     waitNetwork/readText/extractKeys 显式未支持（notSubmitted），
     绝不静默跳过后假装已执行。input 若将来做须 nonce sink 原生赋值，
     禁拼口令 JS，本期明确未支持。 */
  var SP_PAGE_SUPPORTED = ['goto', 'click', 'waitChallenge', 'readDomBalance'];
  var SP_PAGE_UNSUPPORTED = ['input', 'dismissModal', 'waitSelector', 'waitNetwork', 'readText', 'extractKeys'];
  function spPagePlan(pack, st) {
    var steps = (pack.checkin && pack.checkin.fallbackPageSteps) || [];
    var plan = { pagePath: '', clicks: [], unsupported: [], waitChallengeMs: 0,
                 readDomBalance: null, needVisible: false };
    steps.forEach(function (step, idx) {
      if (SP_PAGE_UNSUPPORTED.indexOf(step.do) >= 0) {
        plan.unsupported.push({ do: step.do, index: idx, notSubmitted: true,
          text: '站型包页面原语 ' + step.do + ' 未支持，未提交' });
      } else if (step.do === 'goto') {
        if (!plan.pagePath) plan.pagePath = step.path;
      } else if (step.do === 'click') {
        plan.clicks.push(step);
      } else if (step.do === 'waitChallenge') {
        /* 钳预算：前台 ACT 总预算内人机等待上限 25s，包声明再大也钳 */
        plan.waitChallengeMs = Math.max(plan.waitChallengeMs,
          Math.min(25000, Math.max(1000, Number(step.timeoutMs) || 60000)));
        plan.needVisible = true;
      } else if (step.do === 'readDomBalance') {
        plan.readDomBalance = { selector: step.selector || '', scale: step.scale != null ? step.scale : 1,
                                currency: step.currency || null };
      }
    });
    if ((pack.checkin && pack.checkin.mode) === 'visible' ||
        ((pack.checkin && pack.checkin.fallback) || []).indexOf('visible') >= 0) plan.needVisible = true;
    return plan;
  }
  function spPageHintFromPack(pack, st) {
    var plan = spPagePlan(pack, st);
    var hint = {};
    if (plan.pagePath) hint.pagePath = plan.pagePath;
    plan.clicks.forEach(function (step) {
      if (step.customWord) { if (st && st.ckBtnText) hint.text = st.ckBtnText; }
      else if (step.text && !hint.text) hint.text = step.text;
      if (step.selector && !hint.sel) hint.sel = step.selector;
      if (step.anchor && !hint.anchor) hint.anchor = step.anchor;
      if (step.region && !hint.region) hint.region = step.region;
      if (step.framePath && !hint.framePath) hint.framePath = step.framePath;
      if (step.dry) hint.dry = 1;
    });
    if (plan.clicks.length > 1) {
      hint.steps = plan.clicks.slice(0, 4).map(function (step) {
        var o = { sel: step.selector || '', text: step.customWord ? ((st && st.ckBtnText) || '') : (step.text || '') };
        if (step.anchor && step.anchor.kw) o.kw = step.anchor.kw;
        if (step.anchor && step.anchor.ctx) o.ctx = step.anchor.ctx;
        if (step.anchor && step.anchor.pos) o.pos = step.anchor.pos;
        return o;
      }).filter(function (o) { return o.sel || o.text || o.kw; });
    }
    if (plan.waitChallengeMs) {
      hint.needVisible = 1;
      hint.waitChallengeMs = plan.waitChallengeMs;
      hint.chWaitSec = Math.min(25, Math.max(5, Math.round(plan.waitChallengeMs / 1000)));
    }
    if (plan.readDomBalance) {
      hint.readBalance = true;
      if (plan.readDomBalance.selector) hint.domBalanceSelector = plan.readDomBalance.selector;
      hint.domBalanceScale = plan.readDomBalance.scale;
      if (plan.readDomBalance.currency) hint.domBalanceCurrency = plan.readDomBalance.currency;
    }
    if (plan.needVisible) hint.needVisible = 1;
    if (plan.unsupported.length) hint.spUnsupported = plan.unsupported.map(function (u) { return u.do; });
    return hint;
  }
  /* spHintForStation：包 hint 与 buildCkHint（用户配置）合并，用户优先。
     04 ckPageAct/dryProbe 与后台 BgPageExecLogic 共用此口径。 */
  function spHintForStation(st, entry) {
    var userHint = (typeof buildCkHint === 'function') ? buildCkHint(st) : null;
    if (!userHint && st && (st.ckBtnText || st.ckBtnSelector || (st.ckSteps && st.ckSteps.length))) {
      userHint = {};
      if (st.ckBtnText) { userHint.text = st.ckBtnText; userHint.textSrc = 'ckBtnText'; }
      if (st.ckBtnSelector) { userHint.sel = st.ckBtnSelector; userHint.selSrc = 'ckBtnSelector'; }
      if (st.ckSteps && st.ckSteps.length) userHint.steps = st.ckSteps.slice(0, 4);
      if (st.ckBtnAnchor) userHint.anchor = st.ckBtnAnchor;
      if (st.ckBtnRegion) userHint.region = st.ckBtnRegion;
      if (st.ckFramePath) userHint.framePath = st.ckFramePath;
    }
    var e = entry || (st && st.pluginId ? spResolveForStation(st).active : null);
    if (!e) return userHint;
    var packHint = spPageHintFromPack(e.pack, st);
    var hint = Object.assign({}, packHint, userHint || {});
    /* 用户没配的字段用包的；用户配了的（text/sel/steps/anchor/region/
       framePath）buildCkHint 已在 userHint 里，Object.assign 顺序保证优先 */
    ['pagePath', 'waitChallengeMs', 'chWaitSec', 'readBalance', 'domBalanceSelector',
     'domBalanceScale', 'domBalanceCurrency', 'spUnsupported'].forEach(function (k) {
      if (packHint[k] !== undefined && hint[k] === undefined) hint[k] = packHint[k];
    });
    if (packHint.needVisible) hint.needVisible = 1;
    /* steps：用户步优先在前，包 click 多步追加（上限 4，不丢包内确认步） */
    if (packHint.steps && packHint.steps.length) {
      var mergedSteps = (hint.steps || []).slice(0, 4);
      packHint.steps.forEach(function (ps) {
        if (mergedSteps.length >= 4) return;
        var dup = mergedSteps.some(function (ms) {
          return (ms.text || '') === (ps.text || '') && (ms.sel || '') === (ps.sel || '');
        });
        if (!dup) mergedSteps.push(ps);
      });
      hint.steps = mergedSteps;
    }
    hint.spPackId = e.pack.id;
    return Object.keys(hint).length ? hint : null;
  }

  /* ---------- Phase2 官方验签（JS 侧只做形状/规范化，验签在 Rust） ---------- */
  function spCanonicalJson(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(spCanonicalJson).join(',') + ']';
    return '{' + Object.keys(v).sort().map(function (k) {
      return JSON.stringify(k) + ':' + spCanonicalJson(v[k]);
    }).join(',') + '}';
  }
  var SP_ENVELOPE_DOMAIN = 'jingzhan-stationpack-v1\n';
  function spVerifyEnvelopeShape(env) {
    if (!spIsObj(env) || !spIsObj(env.pack)) return { ok: false, errors: ['信封缺 pack'] };
    if (typeof env.sig !== 'string' || !/^[A-Za-z0-9+/=_-]{40,}$/.test(env.sig)) {
      return { ok: false, errors: ['信封 sig 形状非法'] };
    }
    if (typeof env.keyId !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(env.keyId)) {
      return { ok: false, errors: ['信封 keyId 非法'] };
    }
    return { ok: true, domain: SP_ENVELOPE_DOMAIN };
  }
  /* 验签权威在原生：桥 spVerifyPackSync 返回 {ok,keyId} 才算数；
     JS 自报 signed/signatureVerified 布尔一律不采信。无桥=未验。 */
  function spVerifyEnvelopeNative(env) {
    var shape = spVerifyEnvelopeShape(env);
    if (!shape.ok) return { ok: false, errors: shape.errors };
    try {
      if (typeof MuseBridge !== 'undefined' && MuseBridge &&
          typeof MuseBridge.spVerifyPackSync === 'function') {
        var r = spParseJsonSafe(MuseBridge.spVerifyPackSync(JSON.stringify(env)));
        if (r && r.ok === true && r.keyId === env.keyId) return { ok: true, keyId: r.keyId };
        return { ok: false, errors: ['原生验签未通过'] };
      }
    } catch (eV) { typeof diagSwallow === 'function' && diagSwallow('20:verifyEnv', eV); }
    return { ok: false, errors: ['无原生验签桥，未验签'] };
  }

  /* ---------- Phase2 后台 TierA / 社区哈希 ---------- */
  /* TierA/B bgAllowed 判断源统一原生同步表：有桥时以 spBgStateSync
     为准（未同步先同步一次再查），无桥才回落 JS 信任口径（测试/旧壳）。 */
  function spNativeBgState(packId) {
    var mark = typeof window !== 'undefined' && window.mirrorPerf ? mirrorPerf.begin() : null;
    try { return spNativeBgStateImpl(packId); }
    finally { if (mark !== null) mirrorPerf.part('站型包同步校验',mark); }
  }
  function spNativeBgStateImpl(packId) {
    try {
      if (typeof MuseBridge === 'undefined' || !MuseBridge ||
          typeof MuseBridge.spBgStateSync !== 'function') return null;
      var state = spParseJsonSafe(MuseBridge.spBgStateSync(packId || ''));
      if (state && state.found) return state;
      spSyncPacksToNative();
      state = spParseJsonSafe(MuseBridge.spBgStateSync(packId || ''));
      return state && state.found ? state
        : { found: false, bgAllowed: false, downgraded: true };
    } catch (e) { return null; }
  }
  // Only share native decisions inside a single snapshot. Missing IDs,
  // cancellation and lock transitions never grant background permission.
  function spReadBgStates() {
    return new Promise(function (resolve) {
      var id = genUniqueId('packStates');
      var timer = freezeAwareTimeout(function () {
        delete httpCallbacks[id];
        resolve(null);
      }, 6000);
      httpCallbacks[id] = function (res) {
        timer.cancel();
        if (!res || !Array.isArray(res.states)) { resolve(null); return; }
        var states = new Map();
        res.states.forEach(function (item) {
          if (!item || !item.id || states.has(item.id)) return;
          states.set(item.id, {mode:item.mode || '', downgraded:item.downgraded !== false,
            bgAllowed:item.bgAllowed === true && item.downgraded === false});
        });
        resolve(states);
      };
      try { MuseBridge.spBgStatesAsync(id); }
      catch (_) { window.__museHttpResult(id, {}); }
    });
  }
  async function spStatesForMeta() {
    var states = await spReadBgStates();
    if (!states) return new Map();
    // Restore a missing native registry at most once, never once per station.
    if (stations.some(function (st) {
      var entry = st.pluginId && spResolveForStation(st).active;
      return entry && !states.has(entry.pack.id);
    })) {
      var synced = spSyncPacksToNative();
      if (synced && synced.ok) states = await spReadBgStates();
    }
    return states || new Map();
  }
  function spBgMetaForStation(st, entry, states) {
    var e = entry || (st && st.pluginId ? spResolveForStation(st).active : null);
    if (!e) return { plugin: null };
    var mode = e.pack.checkin.mode;
    var downgraded = !!(e.trust && e.trust.downgraded);
    var bg = spBgAllowed(e.pack, mode, {});
    var hint = spPageHintFromPack(e.pack, st);
    var nativeState = states ? (states.get(e.pack.id) || {bgAllowed:false,downgraded:true}) : spNativeBgState(e.pack.id);
    return { plugin: {
      id: e.pack.id, version: e.pack.version,
      mode: nativeState && nativeState.mode ? nativeState.mode : mode, source: e.source,
      downgraded: nativeState ? !!nativeState.downgraded : downgraded,
      /* bgAllowed 以原生同步表为准；无桥回落 JS 口径（未签名降级 bg 关） */
      bgAllowed: nativeState ? !!nativeState.bgAllowed : (!downgraded && bg === true),
      bgNotify: bg === 'notify',
      hint: hint, pagePath: hint.pagePath || '',
      unsupported: spPagePlan(e.pack, st).unsupported.map(function (u) { return u.do; })
    } };
  }
  /* bgVerdict 策略门：后台回报先过门才落状态。降级包的 done/already
     不接受（防 JS 自报信任绕后台）；失效信号回传健康遥测。 */
  function spBgVerdictPolicy(up) {
    up = up || {};
    var plugin = up.plugin || null;
    /* 判断源统一原生同步表：回报里 plugin 自报 bgAllowed/downgraded
       不算数，按 packId 查原生覆盖（already 同样剥，见 09 落账处）。 */
    if (plugin && plugin.id) {
      var nativeState = spNativeBgState(plugin.id);
      if (nativeState) {
        plugin = Object.assign({}, plugin, {
          bgAllowed: !!nativeState.bgAllowed,
          downgraded: !!nativeState.downgraded
        });
      }
    }
    if (up.reasonCode === 'sp_invalidated' || up.spInvalidated) {
      return { accept: false, invalidate: true, packId: plugin && plugin.id };
    }
    if (plugin && plugin.downgraded && (up.outcome === 'done' || up.outcome === 'already' ||
        up.checkinDone)) {
      return { accept: false, invalidate: false, reason: 'downgraded-bg-done-rejected' };
    }
    if (plugin && plugin.bgAllowed === false && (up.checkinDone || up.outcome === 'done' || up.outcome === 'already')) {
      return { accept: false, invalidate: false, reason: 'bg-not-allowed' };
    }
    return { accept: true, invalidate: false };
  }
  function spCommunityHashOk(expected, actual) {
    return typeof expected === 'string' && typeof actual === 'string' &&
      /^[0-9a-f]{64}$/.test(expected) && expected === actual;
  }

  /* ---------- metrics：balance/models 同义字段链 ---------- */
  async function spFetchMetrics(pack, host) {
    var out = { balance: null, currency: null, models: null, fieldsEmpty: false, absentReason: null, signals: [] };
    var metrics = pack.metrics || {};
    if (metrics.balance) {
      var req;
      try {
        req = spResolveRequest(pack, metrics.balance.request,
          { origin: host.origin, origins: host.origins, authValue: host.authValue, trust: host.trust, vars: {} });
      } catch (e) {
        if (e.signal) out.signals.push(e.signal);
        out.absentReason = e.code;
        return out;
      }
      var res = await host.fetch(req);
      var status = Number(res && res.status) || 0;
      if (status === 404 || status === 405) { out.absentReason = 'http-' + status; return out; }
      if (status === 401) { out.absentReason = 'expired'; return out; }
      var j = spParseJsonSafe(res && res.text);
      var found = null;
      if (j) {
        for (var i = 0; i < metrics.balance.paths.length; i++) {
          var v = spExtractPath(j, metrics.balance.paths[i]);
          if (v != null && isFinite(Number(v))) { found = Number(v); break; }
        }
      }
      if (found == null) out.fieldsEmpty = true;
      else {
        out.balance = found * (metrics.balance.scale != null ? metrics.balance.scale : 1);
        out.currency = metrics.balance.currency || null;
      }
    }
    if (metrics.models) {
      try {
        var mReq = spResolveRequest(pack, metrics.models.request,
          { origin: host.origin, origins: host.origins, authValue: host.authValue, trust: host.trust, vars: {} });
        var mRes = await host.fetch(mReq);
        var mj = spParseJsonSafe(mRes && mRes.text);
        if (mj) {
          for (var k = 0; k < metrics.models.paths.length; k++) {
            var arr = spExtractPath(mj, metrics.models.paths[k]);
            if (Array.isArray(arr) && arr.length) {
              out.models = arr.map(function (it) {
                if (typeof it === 'string') return it;
                var idv = metrics.models.idPath ? spExtractPath(it, metrics.models.idPath) : (it && it.id);
                return idv != null ? String(idv) : null;
              }).filter(Boolean);
              break;
            }
          }
        }
      } catch (e2) {
        if (e2.signal) out.signals.push(e2.signal);
        /* models 拉不到整行不显示，不拖垮余额 */
      }
    }
    return out;
  }

  /* ---------- 证据裁定：认定权归 App ---------- */
  function spAdjudicate(pack, evidence, confirm) {
    evidence = evidence || {}; confirm = confirm || {};
    var delta = confirm.delta != null && isFinite(Number(confirm.delta)) ? Number(confirm.delta) : null;
    var statusState = confirm.statusState || 'unknown';
    /* 守卫门：有未确认提交守卫时先经 ckGuardDecision（或等价逻辑） */
    if (confirm.guardTs) {
      var d = (typeof ckGuardDecision === 'function')
        ? ckGuardDecision({ guardTs: confirm.guardTs, evidence: { state: statusState }, force: !!confirm.force })
        : (statusState === 'claimed' ? { action: 'already' }
          : statusState === 'unchecked' ? { action: 'clear-proceed' }
          : confirm.force ? { action: 'clear-proceed', forced: true } : { action: 'hold' });
      if (d.action === 'hold') {
        return { kind: 'unconfirmed', guardAction: 'hold', submitted: true, ambiguous: true,
                 text: '已提交待确认·守卫未解除，不重提' };
      }
      if (d.action === 'already') return { kind: 'already', guardAction: 'already', via: 'guard-status', text: '状态已核实今日已签到' };
    }
    if (evidence.outcome === 'expired') return { kind: 'expired', text: '登录已失效' };
    if (evidence.outcome === 'blocked') {
      return { kind: 'fail', blocked: true, signals: evidence.signals || [],
               text: '站型包请求被白名单拦截，已留信号' };
    }
    if (evidence.outcome === 'absent') return { kind: 'sp-fallback', absentReason: evidence.absentReason };
    var deltaOk = delta != null && delta > 0.0001;
    var statusOk = statusState === 'claimed';
    var logOk = confirm.logFound === true;
    if (evidence.outcome === 'ambiguous') {
      if (deltaOk || statusOk || logOk) {
        return { kind: 'done', via: deltaOk ? 'delta' : (statusOk ? 'status' : 'log'),
                 amt: deltaOk ? delta : (confirm.logAmount != null ? Number(confirm.logAmount) : null),
                 text: '签到已确认（复核证实）' };
      }
      return { kind: 'unconfirmed', submitted: true, ambiguous: true,
               text: '提交结果不明确，复核未证实，只查状态不重提' };
    }
    if (evidence.outcome === 'ok') {
      if (deltaOk) return { kind: 'done', via: 'delta', amt: delta, text: '签到成功' };
      /* 社区包回归修复：okWhen 明确命中且带正奖励回执，与通用引擎
         explicit 口径一致直接 done（奖励按余额 scale 折算，旧版
         未折算且必须等 delta/状态，包一装就签不上/记错金额）。 */
      var rewardAmt = (evidence.reward != null && Number(evidence.reward) > 0)
        ? Number(evidence.reward) * (Number(confirm.rewardScale) > 0 ? Number(confirm.rewardScale) : 1) : null;
      if (rewardAmt != null && rewardAmt > 0) return { kind: 'done', via: 'api', amt: rewardAmt, text: '签到成功（回执已核，余额稍后同步）' };
      if (statusOk || logOk) return { kind: 'done', via: statusOk ? 'status' : 'log', amt: rewardAmt != null ? rewardAmt : (confirm.logAmount != null ? Number(confirm.logAmount) : null), text: '签到已确认（状态已核）' };
      return { kind: 'unconfirmed', submitted: true, ambiguous: true,
               text: '站型包自报成功但未见进账/状态证实，只查状态未重提' };
    }
    if (evidence.outcome === 'already') {
      if (statusOk || deltaOk || logOk) return { kind: 'already', via: statusOk ? 'status' : (deltaOk ? 'delta' : 'log'), text: '今日已签到（已核实）' };
      return { kind: 'unconfirmed', submitted: !!evidence.submitted, ambiguous: true,
               text: '站型包自报已签但复查未证实，不落已签' };
    }
    if (evidence.submitted) {
      return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: evidence.text || '提交结果不明确，只查状态未重提' };
    }
    return { kind: 'sp-fallback', text: evidence.text || '站型包未完成，回落通用' };
  }

  /* ---------- 官方标杆包（端点/字段均取自现有代码已证实路径） ---------- */
  var SP_OFFICIAL_PACKS = [
    {
      schemaVersion: 1, id: 'official-chatgpt2api', name: 'chatgpt2api 直调', version: '1.0.0',
      author: '镜站官方', description: 'chatgpt2api 家族：/auth/status 探测、/api/user/check-in 直调签到、积分余额',
      bgCapable: true, bg: { api: true }, permissions: ['checkin', 'balance', 'models'],
      match: { domains: ['a-j.app', '*.a-j.app'], origins: { site: ['a-j.app', '*.a-j.app'], api: ['a-j.app', '*.a-j.app'] }, priority: 50,
        detect: { request: { method: 'GET', path: '/auth/status' },
                  expect: { statusIn: [200, 401], jsonPath: 'schema_version', exists: true } } },
      auth: { vars: { webToken: { source: 'session' } },
              defaultHeaders: { Authorization: 'Bearer ${auth.webToken}' } },
      metrics: {
        balance: { request: { method: 'GET', path: '/api/user/profile' },
                   paths: ['data.balance_points', 'data.points', 'data.balance', 'balance_points'],
                   scale: 1, currency: 'POINTS' },
        models: { request: { method: 'GET', path: '/v1/models' }, paths: ['data'], idPath: 'id' }
      },
      checkin: { mode: 'api',
        status: { request: { method: 'GET', path: '/api/user/check-in' },
                  claimedWhen: 'resp.data.checked_in == true',
                  uncheckedWhen: 'resp.data.checked_in == false && resp.data.can_claim == true',
                  canClaimWhen: 'resp.data.can_claim == true' },
        pipeline: [{ id: 'claim',
          request: { method: 'POST', path: '/api/user/check-in', body: '{}' },
          okWhen: 'resp.data.checked_in == true',
          alreadyWhen: 'resp.data.already_checked_in == true',
          rewardExtract: 'data.reward_points' }] },
      evidence: { requireBalanceDelta: true, confirmByStatusRecheck: true, rewardHintPath: 'data.reward_points' }
    },
    {
      schemaVersion: 1, id: 'official-freegg-visit', name: 'freegg 首访即领', version: '1.0.0',
      author: '镜站官方', description: 'freegg/wududu 每日首登/首访发额：访问 /dashboard/overview 与 /keys 触发，delta/流水裁定',
      bgCapable: false, bg: { visit: false }, permissions: ['checkin', 'balance', 'models', 'page-visit'],
      match: { domains: ['freegg.app', '*.freegg.app', 'wududu.edu.kg'], priority: 50 },
      auth: { vars: { userId: { source: 'userId' }, webToken: { source: 'session' } }, loginPath: '/sign-in',
              defaultHeaders: { 'New-Api-User': '${auth.userId}' } },
      metrics: {
        balance: { request: { method: 'GET', path: '/api/user/self' },
                   paths: ['data.quota'], scale: 0.000002, currency: 'USD' },
        models: { request: { method: 'GET', path: '/v1/models' }, paths: ['data'], idPath: 'id' }
      },
      checkin: { mode: 'visit', visitPaths: ['/dashboard/overview', '/keys'] },
      evidence: { requireBalanceDelta: true, confirmByStatusRecheck: false }
    },
    {
      schemaVersion: 1, id: 'official-agentrouter-relogin', name: 'AgentRouter 重登', version: '1.0.0',
      author: '镜站官方', description: 'AgentRouter 退出重登即签到；站方 checked_in 标志不可靠，只认重登前后 delta/流水',
      bgCapable: false, bg: { relogin: false }, permissions: ['checkin', 'balance', 'models', 'relogin'],
      match: { domains: ['agentrouter.org', '*.agentrouter.org', 'ps.air-outer.com'], priority: 50 },
      auth: { vars: { userId: { source: 'userId' }, webToken: { source: 'session' } }, loginPath: '/login',
              defaultHeaders: { 'New-Api-User': '${auth.userId}' } },
      metrics: {
        balance: { request: { method: 'GET', path: '/api/user/self' },
                   paths: ['data.quota'], scale: 0.000002, currency: 'USD' },
        models: { request: { method: 'GET', path: '/v1/models' }, paths: ['data'], idPath: 'id' }
      },
      checkin: { mode: 'relogin',
        status: { request: { method: 'GET', path: '/api/user/checkin' },
                  claimedWhen: 'resp.data.stats.checked_in_today == true',
                  uncheckedWhen: 'resp.data.stats.checked_in_today == false' } },
      evidence: { requireBalanceDelta: true, confirmByStatusRecheck: false,
        log: { request: { method: 'GET', path: '/api/log/self?p=1&page_size=50&type=0' },
               itemsPath: 'data.items', typePath: 'type', typeEquals: 4,
               textPaths: ['content'], keywords: ['签到', 'check-in'], amountPath: 'quota', amountScale: 0.000002,
               timePath: 'created_at', userPath: 'user_id' },
        oauthCallback: { checkedInField: 'checked_in' } }
    },
    {
      schemaVersion: 1, id: 'official-omniai-page', name: 'omniai 页面签到', version: '1.0.0',
      author: '镜站官方', description: 'Sub2 系页面型：/checkin/ 页自定义词点击（复用现有点击判定），delta 裁定；家族直调仍留内核',
      bgCapable: false, bg: { page: 'offscreen-after-manual', visible: 'notify' },
      permissions: ['checkin', 'balance', 'models'],
      match: { domains: ['sub.omniai.cc'], origins: { site: ['sub.omniai.cc'], api: ['sub.omniai.cc'] }, priority: 50 },
      auth: { vars: { webToken: { source: 'session' } },
              defaultHeaders: { Authorization: 'Bearer ${auth.webToken}' } },
      metrics: {
        balance: { request: { method: 'GET', path: '/api/v1/auth/me' },
                   paths: ['data.balance', 'balance'], scale: 1, currency: 'USD' },
        models: { request: { method: 'GET', path: '/v1/models' }, paths: ['data'], idPath: 'id' }
      },
      checkin: { mode: 'page', fallback: ['visible'],
        fallbackPageSteps: [
          { do: 'goto', path: '/checkin/' },
          { do: 'waitChallenge', timeoutMs: 60000 },
          { do: 'click', customWord: true }
        ] },
      evidence: { requireBalanceDelta: true, confirmByStatusRecheck: false }
    }
  ];
  function spOfficialPacks() { return spClone(SP_OFFICIAL_PACKS); }

  /* ---------- 注册表：官方内置 + 本地导入（社区未审不可见不可装） ---------- */
  var _spRegistry = null;
  var _spNativeSyncedOnce = false, _spRevision = 0;
  function spRegistry() {
    if (_spRegistry) return _spRegistry;
    _spRegistry = { installed: [], health: {}, history: {} };
    SP_OFFICIAL_PACKS.forEach(function (p) {
      _spRegistry.installed.push({ pack: spClone(p), source: 'official', signed: true,
        trust: { level: 'official', downgraded: false, rateLimitMs: 0 } });
    });
    try {
      var raw = (typeof localStorage !== 'undefined') ? localStorage.getItem(SP_LS_KEY) : null;
      var saved = raw ? spParseJsonSafe(raw) : null;
      if (saved && Array.isArray(saved.installed)) {
        saved.installed.forEach(function (entry) {
          if (!entry || !entry.pack || entry.source === 'official') return;
          var v = spValidateManifest(entry.pack, { source: entry.source });
          if (!v.ok) return; /* 存量包过不了新校验则不载入（不静默生效） */
          _spRegistry.installed = _spRegistry.installed.filter(function (e) { return e.pack.id !== v.pack.id; });
          /* 存量信任不采信落盘自报：验签未落地前，非官方包一律未签名降级重载，
             社区来源存量同样降级（防改 localStorage 冒充已审/已签） */
          /* 落盘重载重验：信封经原生验签通过才恢复 signed 信任，
             否则一律未签名降级（改 localStorage 冒充已签无效） */
          var reVerified = entry.envelope ? spVerifyEnvelopeNative(entry.envelope).ok : false;
          /* 社区落盘重验：listedHash 对 listedPack 原包哈希全等，且
             listedPack 归一化后与落盘执行 pack canonical 全等（篡改
             执行 pack 或原包任一处都降级）；旧条目无 listedPack 时
             按执行 pack 哈希核对（兼容存量）。 */
          var communityReVerified = false;
          if (!reVerified && entry.source === 'community' && entry.listedHash &&
              typeof MuseBridge !== 'undefined' && MuseBridge &&
              typeof MuseBridge.spHashPackSync === 'function') {
            if (entry.listedPack) {
              var listedNorm = spValidateManifest(entry.listedPack, { source: 'community' });
              communityReVerified = listedNorm.ok &&
                spCommunityHashOk(entry.listedHash,
                  MuseBridge.spHashPackSync(JSON.stringify(entry.listedPack))) &&
                spCanonicalJson(listedNorm.pack) === spCanonicalJson(v.pack);
            } else {
              communityReVerified = spCommunityHashOk(entry.listedHash,
                MuseBridge.spHashPackSync(JSON.stringify(v.pack)));
            }
          }
          if (reVerified) {
            _spRegistry.installed.push({ pack: v.pack, source: entry.source === 'community' ? 'community' : 'local',
              signed: true, envelope: entry.envelope,
              trust: { level: 'local-signed', downgraded: false, rateLimitMs: 0 } });
          } else if (communityReVerified) {
            _spRegistry.installed.push({ pack: v.pack, source: 'community',
              signed: false, listedHash: entry.listedHash,
              listedPack: entry.listedPack || null,
              trust: { level: 'community-reviewed', downgraded: false, rateLimitMs: 0 } });
          } else {
            v.pack.bgCapable = false;
            v.pack.bg = { api: false, page: false, visit: false, relogin: false, visible: 'notify' };
            _spRegistry.installed.push({ pack: v.pack, source: 'local', signed: false,
              trust: { level: 'local-unsigned', downgraded: true, rateLimitMs: 60000 } });
          }
        });
      }
      if (saved && spIsObj(saved.health)) _spRegistry.health = saved.health;
      if (saved && spIsObj(saved.history)) {
        Object.keys(saved.history).forEach(function (hid) {
          var arr = Array.isArray(saved.history[hid]) ? saved.history[hid].slice(-3) : [];
          if (arr.length) _spRegistry.history[hid] = arr;
        });
      }
    } catch (e) { /* 存储不可用时只用官方包 */ }
    return _spRegistry;
  }
  function spPersistRegistry(healthOnly) {
    try {
      if (typeof localStorage === 'undefined') return;
      var reg = spRegistry();
      localStorage.setItem(SP_LS_KEY, JSON.stringify({
        installed: reg.installed.filter(function (e) { return e.source !== 'official'; }),
        health: reg.health,
        history: reg.history || {}
      }));
    } catch (e) { /* 落盘失败不阻断当次使用 */ }
    // Health is local to the page and is never included in the native manifest.
    if (healthOnly) return;
    _spRevision++;
    _spNativeSyncedOnce = true;
    spSyncPacksToNative();
  }
  /* TierB manifest 原生同步：原生重判信任，未签名降级 bg 关。
     只传 pack/envelope/source/listedHash，不传任何凭据值。 */
  function spSyncPacksToNative() {
    var mark = typeof window !== 'undefined' && window.mirrorPerf ? mirrorPerf.begin() : null;
    try { return spSyncPacksToNativeImpl(); }
    finally { if (mark !== null) mirrorPerf.part('站型包写入',mark); }
  }
  function spSyncPacksToNativeImpl() {
    try {
      if (typeof MuseBridge === 'undefined' || !MuseBridge ||
          typeof MuseBridge.spSyncPacks !== 'function') return null;
      var items = spRegistry().installed.map(function (e) {
        return { pack: e.pack, envelope: e.envelope || null,
                 source: e.source, listedHash: e.listedHash || '',
                 listedPack: e.listedPack || null };
      });
      return spParseJsonSafe(MuseBridge.spSyncPacks(JSON.stringify(items)));
    } catch (e) { return null; }
  }
  /* 社区包安装：原生算哈希与 listedHash 全等才不降级（未审不可见由云端
     where 写死 listed 保证，客户端再核哈希防篡改）。 */
  function spCommunityInstall(pack, listedHash) {
    var computed = '';
    try {
      if (typeof MuseBridge !== 'undefined' && MuseBridge &&
          typeof MuseBridge.spHashPackSync === 'function') {
        computed = MuseBridge.spHashPackSync(JSON.stringify(pack || {}));
      }
    } catch (e) { computed = ''; }
    if (!spCommunityHashOk(listedHash, computed)) {
      return { ok: false, code: 'SP_COMMUNITY_HASH',
               errors: ['社区包哈希核对未过，不安装'] };
    }
    return spInstallPack(pack, { source: 'community',
      listedHash: listedHash, computedHash: computed,
      listedPack: spClone(pack) });
  }
  function spResetRegistryForTest() { _spRegistry = null; return spRegistry(); }
  function spListPacks() {
    return spRegistry().installed.map(function (e) {
      return { pack: e.pack, source: e.source, signed: e.signed, trust: e.trust };
    });
  }
  function spInstallPack(manifest, opts) {
    opts = opts || {};
    var source = opts.source || 'local';
    /* Phase2 信任布尔删权威：opts.signed/signatureVerified/reviewed
       都是 JS 自报，不算数。官方只认原生验签信封；社区只认带哈希的
       已上架条目（listedHash 与本地算得哈希一致由调用方核对后传入
       envelope 形状对象），否则一律按未签名本地降级。 */
    var nativeVerified = false;
    if (opts.envelope) {
      var vEnv = spVerifyEnvelopeNative(opts.envelope);
      nativeVerified = vEnv.ok === true;
      if (source === 'official' && !nativeVerified) {
        return { ok: false, code: 'SP_OFFICIAL_UNSIGNED', visible: false,
                 errors: ['官方包必须经原生验签（JS 自报不算数）'] };
      }
    } else if (source === 'official') {
      return { ok: false, code: 'SP_OFFICIAL_UNSIGNED', visible: false,
               errors: ['官方包必须带签名信封经原生验签'] };
    }
    if (source === 'community' && !opts.listedHash) {
      return { ok: false, code: 'SP_COMMUNITY_UNREVIEWED', visible: false,
               errors: ['社区包未审核/无上架哈希：普通用户不可见不可安装'] };
    }
    var v = spValidateManifest(manifest, opts);
    if (!v.ok) return { ok: false, code: 'SP_INVALID', errors: v.errors, warnings: v.warnings };
    if (source !== 'official' && SP_OFFICIAL_PACKS.some(function (p) { return p.id === v.pack.id; })) {
      return { ok: false, code: 'SP_OFFICIAL_ID', visible: false,
               errors: ['本地/社区包不许冒用官方包 id: ' + v.pack.id] };
    }
    var pack = v.pack;
    var trust;
    if (source === 'official' && nativeVerified) trust = { level: 'official', downgraded: false, rateLimitMs: 0 };
    else if (source === 'community' && opts.listedHash && spCommunityHashOk(opts.listedHash, opts.computedHash || '')) {
      trust = { level: 'community-reviewed', downgraded: false, rateLimitMs: 0 };
    } else if (nativeVerified) trust = { level: 'local-signed', downgraded: false, rateLimitMs: 0 };
    else {
      /* 未签名本地包权限降级：只声明式（本期全声明式）、禁后台、限频、二次确认 */
      trust = { level: 'local-unsigned', downgraded: true, rateLimitMs: 60000 };
      var credSources = Object.keys(pack.auth.vars || {}).map(function (k) {
        return pack.auth.vars[k] && pack.auth.vars[k].source;
      });
      if (credSources.indexOf('apiKey') >= 0 || credSources.indexOf('token') >= 0) {
        return { ok: false, code: 'SP_UNSIGNED_CRED', visible: false,
                 errors: ['未签名本地包不许声明 apiKey/token 凭据来源（降级实质收紧）'] };
      }
      if (credSources.some(function (src2) {
        return ['cookie', 'localStorage', 'userInput'].indexOf(src2) >= 0;
      })) {
        return { ok: false, code: 'SP_UNSIGNED_NATIVE_AUTH', visible: false,
                 errors: ['未签名包禁声明 cookie/localStorage/userInput 来源'] };
      }
      pack.bgCapable = false;
      pack.bg = { api: false, page: false, visit: false, relogin: false, visible: 'notify' };
      if (!opts.confirmed) {
        return { ok: false, code: 'SP_NEEDS_CONFIRM', needsConfirm: true, downgraded: true,
                 pack: pack, trust: trust, warnings: v.warnings,
                 errors: ['未签名本地包将降级安装（禁后台、限频、仅声明式），需二次确认'] };
      }
    }
    var reg = spRegistry();
    var prevEntry = reg.installed.find(function (e) { return e.pack.id === pack.id && e.source !== 'official'; });
    if (prevEntry && !opts.skipHistory && (prevEntry.pack.version !== pack.version || spCanonicalJson(prevEntry.pack) !== spCanonicalJson(pack))) {
      reg.history = reg.history || {};
      var stack = Array.isArray(reg.history[pack.id]) ? reg.history[pack.id] : [];
      stack.push(spClone({
        pack: prevEntry.pack,
        source: prevEntry.source,
        envelope: prevEntry.envelope || null,
        listedHash: prevEntry.listedHash || '',
        listedPack: prevEntry.listedPack || null,
        savedAt: Date.now()
      }));
      reg.history[pack.id] = stack.slice(-3);
    }
    reg.installed = reg.installed.filter(function (e) { return e.pack.id !== pack.id; });
    reg.installed.push({ pack: pack, source: source, signed: nativeVerified, trust: trust, envelope: opts.envelope || null, listedHash: opts.listedHash || '', listedPack: opts.listedPack || null });
    if (typeof spResetPackHealth === 'function') spResetPackHealth(pack.id, null, true);
    if (!opts.deferPersist) spPersistRegistry();
    return { ok: true, pack: pack, trust: trust, warnings: v.warnings };
  }
  function spCanRollback(packId) {
    var reg = spRegistry();
    return !!(reg.history && Array.isArray(reg.history[packId]) && reg.history[packId].length > 0);
  }
  function spRollbackPack(packId) {
    var reg = spRegistry();
    var stack = (reg.history && Array.isArray(reg.history[packId])) ? reg.history[packId] : [];
    if (!stack.length) return { ok: false, code: 'SP_NO_HISTORY', errors: ['该站型包暂无可回退的历史版本'] };
    var snap = stack[stack.length - 1];
    if (!snap || !snap.pack) return { ok: false, code: 'SP_BAD_HISTORY', errors: ['历史快照损坏'] };
    var computedHash = '';
    if (snap.source === 'community' && snap.listedHash && typeof MuseBridge !== 'undefined' && MuseBridge && typeof MuseBridge.spHashPackSync === 'function') {
      try { computedHash = MuseBridge.spHashPackSync(JSON.stringify(snap.listedPack || snap.pack)); } catch (_) { void _; }
    }
    var res = spInstallPack(snap.pack, {
      source: snap.source || 'local',
      envelope: snap.envelope || null,
      listedHash: snap.listedHash || '',
      listedPack: snap.listedPack || null,
      computedHash: computedHash,
      confirmed: true,
      skipHistory: true,
      deferPersist: true
    });
    if (res && res.ok) {
      stack.pop();
      if (!stack.length) delete reg.history[packId];
      spPersistRegistry();
      return { ok: true, pack: res.pack, trust: res.trust, remaining: stack.length };
    }
    return res || { ok: false, code: 'SP_ROLLBACK_FAILED', errors: ['回退校验失败'] };
  }
  function spUninstallPack(packId) {
    var reg = spRegistry();
    var before = reg.installed.length;
    reg.installed = reg.installed.filter(function (e) {
      return !(e.pack.id === packId && e.source !== 'official');
    });
    spPersistRegistry();
    return reg.installed.length !== before;
  }

  /* ---------- 生效解析：pluginId 单一生效源 + priority 冲突可见 ---------- */
  function spStationHost(st) {
    var url = String((st && (st.siteUrl || st.webUrl || st.apiBase || st.baseUrl || st.url || st.origin || st.host)) || '');
    try { return new URL(url.indexOf('://') >= 0 ? url : 'https://' + url).hostname.toLowerCase(); } catch (e) { return ''; }
  }
  function spCandidatesForHost(host) {
    return spRegistry().installed
      .filter(function (e) { return spHostMatchesDomains(e.pack.match.domains, host); })
      .sort(function (a, b) {
        var pa = a.pack.match.priority || 0, pb = b.pack.match.priority || 0;
        if (pb !== pa) return pb - pa;
        if (a.source !== b.source) return a.source === 'official' ? -1 : 1;
        return a.pack.id < b.pack.id ? -1 : 1;
      });
  }
  function spHealthKey(st, packId) { return String((st && st.id) || '') + '|' + packId; }
  function spPackHealth(st, packId) {
    var h = spRegistry().health[spHealthKey(st, packId)];
    return h ? spClone(h) : { streak: 0, invalidated: false, lastSignal: null, lastAt: 0, lastRunAt: 0 };
  }
  function spNotePackOutcome(st, packId, outcome, signal) {
    var reg = spRegistry();
    var key = spHealthKey(st, packId);
    var h = reg.health[key] || { streak: 0, invalidated: false, lastSignal: null, lastAt: 0, lastRunAt: 0 };
    h.lastAt = Date.now();
    h.lastRunAt = Date.now();
    if (outcome === 'absent' || outcome === 'blocked') {
      h.streak = (h.streak || 0) + 1;
      if (signal) h.lastSignal = signal;
      if (h.streak >= 2) h.invalidated = true; /* 连续 2 次 404/405/字段全空/越界 -> 失效回落 */
    } else if (outcome === 'run') { /* 只记运行时刻供限频，不动失效 streak */
    } else if (outcome === 'ok' || outcome === 'done' || outcome === 'already') {
      h.streak = 0; h.invalidated = false;
    }
    reg.health[key] = h;
    spPersistRegistry(true);
    return spClone(h);
  }
  function spResetPackHealth(packId, st, skipPersist) {
    if (!packId) return 0;
    var reg = spRegistry();
    var hMap = reg.health || {};
    var cleared = 0;
    if (st) {
      var k1 = spHealthKey(st, packId);
      if (hMap[k1]) { delete hMap[k1]; cleared++; }
    } else {
      var suffix = '|' + packId;
      Object.keys(hMap).forEach(function (k) {
        if (k.slice(-suffix.length) === suffix) { delete hMap[k]; cleared++; }
      });
    }
    if (cleared && !skipPersist) spPersistRegistry(true);
    return cleared;
  }
  /* Q 复审 P0-4：兼容校验独立于安装校验——存量/高版本包在重同步前
     再核 schema 与模式，不兼容绝不写任何绑定标志。 */
  var SP_CHECKIN_MODES = ['api', 'page', 'visit', 'relogin', 'visible'];
  var SP_MODE_CN = { api: '接口签到', page: '页面签到', visible: '安全验证页面签到',
    visit: '首登/访问即领', relogin: '重登签到', generic: '通用判定' };
  function spPackCompat(entry) {
    var pack = entry && entry.pack ? entry.pack : entry;
    var errors = [];
    if (!pack || typeof pack !== 'object') errors.push('站型包缺失');
    else {
      if (pack.schemaVersion !== SP_SCHEMA_VERSION) {
        errors.push('schemaVersion ' + pack.schemaVersion + ' 与当前版本不兼容（需 ' + SP_SCHEMA_VERSION + '）');
      }
      if (!pack.checkin || SP_CHECKIN_MODES.indexOf(pack.checkin.mode) < 0) {
        errors.push('签到模式 ' + ((pack.checkin && pack.checkin.mode) || '缺失') + ' 与当前版本不兼容');
      }
      if (!pack.match || !Array.isArray(pack.match.domains) || !pack.match.domains.length) {
        errors.push('域名匹配缺失，与当前版本不兼容');
      }
    }
    return { ok: !errors.length, errors: errors };
  }
  /* Q 复审 P0-1：手动已学判定不分官方/社区。包自己设的页面/API
     （pluginCkPage/pluginCkApi 标记）不算已学，其余按钮/步骤/锚点/
     区域/自定义页/手动或学到的 API 一律算已学。 */
  function spLearnedCheckin(st) {
    if (!st) return false;
    return !!(st.ckBtnText || st.ckBtnSelector ||
      (Array.isArray(st.ckSteps) && st.ckSteps.length) || st.ckBtnAnchor || st.ckBtnRegion ||
      (st.ckPage && st.ckPage !== st.pluginCkPage) ||
      (st.ckApi && st.ckApi.url && st.ckApi.url !== st.pluginCkApi));
  }
  function spDerivedCheckinMode(st) {
    if (!st) return 'generic';
    if (st.reloginCk) return 'relogin';
    if (st.visitCk) return 'visit';
    if (st.ckNeedVisible) return 'visible';
    if (st.ckApi && st.ckApi.url) return 'api';
    if (st.ckPage || st.ckBtnText || st.ckBtnSelector) return 'page';
    return 'generic';
  }
  /* Q 复审 P0-2：设置横幅与实际执行同源的唯一运行时状态结构。
     横幅文案、执行短路判定都只读这里，不再各拼各的包模式。 */
  function spEffectiveCheckinState(st) {
    var flags = { visitCk: !!(st && st.visitCk), reloginCk: !!(st && st.reloginCk),
      ckNeedVisible: !!(st && st.ckNeedVisible), ckPage: (st && st.ckPage) || null,
      ckApi: (st && st.ckApi) ? spClone(st.ckApi) : null,
      checkinPath: (st && st.checkinPath) || null,
      pluginCheckinMode: (st && st.pluginCheckinMode) || null };
    var learned = spLearnedCheckin(st);
    /* 已学失效戳独立于已学字段：重学失败会清掉失效按钮，
       提示仍须在设置页留痕到重新学回为止 */
    var stale = !!(st && st.ckLearnedStaleAt);
    var res = (st && st.pluginId) ? spResolveForStation(st)
      : { active: null, candidates: [], conflict: false, fallback: null, visibleText: '' };
    var entry = res.active || null;
    var packName = entry ? entry.pack.name
      : ((res.incompatibleEntry && res.incompatibleEntry.pack.name) || '');
    var out = { source: 'generic', mode: spDerivedCheckinMode(st), modeCn: '',
      learned: learned, stale: stale, packName: packName, entry: entry,
      resolve: res, flags: flags, bannerText: '' };
    if (res.incompatible) {
      out.source = 'incompatible';
      out.bannerText = '⚠ 站型包「' + packName + '」与当前版本不兼容，未同步设置，当前走' +
        (learned ? '手动已学路径' : '通用判定');
    } else if (learned) {
      out.source = 'learned';
      out.bannerText = '✓ 手动已学路径优先 · 当前方式：' + SP_MODE_CN[out.mode] +
        (packName ? '（站型包「' + packName + '」已适配但不覆盖手动已学）' : '') +
        (stale ? '；⚠ 已学路径已失效，请打开签到页手动点一次，App 会重新记住路径' : '');
    } else if (entry) {
      var packMode = entry.pack.checkin.mode;
      /* fallback visible 只是兜底可前台，不等于必须前台（P0-2） */
      var wantVisible = packMode === 'visible';
      var diverged = st.pluginCheckinMode === packMode &&
        (flags.visitCk !== (packMode === 'visit') ||
         flags.reloginCk !== (packMode === 'relogin') ||
         ((typeof ckEffectiveNeedVisible === 'function' ? ckEffectiveNeedVisible(st) : flags.ckNeedVisible) !== wantVisible));
      if (diverged) {
        out.source = 'manual';
        out.bannerText = '⚠ 设置已手动改动，当前以手动设置为准 · 当前方式：' + SP_MODE_CN[out.mode] +
          '（站型包「' + packName + '」方式：' + SP_MODE_CN[packMode] + ' 未生效；重新拉取站型包可恢复同步）';
      } else {
        out.source = 'pack';
        out.mode = packMode;
        out.bannerText = '✓ 生效站型包：「' + packName + '」· 签到方式：' + SP_MODE_CN[packMode] +
          (entry.source !== 'official'
            ? '（社区包仅前台生效，后台定时走内置引擎；若签到不通可在下方可视化定位按钮覆盖，手动已学优先）'
            : '（已同步到下方设置；手动已学路径优先，不会被站型包覆盖）');
      }
    } else if (st && st.pluginId) {
      out.bannerText = res.visibleText || '';
    }
    if (stale && out.bannerText.indexOf('已失效') < 0) {
      out.bannerText = '⚠ 已学路径已失效，请打开签到页手动点一次，App 会重新记住路径' +
        (out.bannerText ? '；' + out.bannerText : '');
    }
    out.modeCn = SP_MODE_CN[out.mode] || out.mode;
    return out;
  }
  function spResolveForStation(st) {
    var host = spStationHost(st);
    var candidates = host ? spCandidatesForHost(host) : [];
    var out = { active: null, candidates: candidates, conflict: candidates.length > 1,
                fallback: null, visibleText: '' };
    var candNames = candidates.map(function (e) { return e.pack.name + '（' + e.pack.id + '）'; }).join('、');
    if (!st || !st.pluginId) {
      out.visibleText = candidates.length
        ? '未绑定站型包 · 可用：' + candNames
        : '未绑定站型包 · 无匹配包，走通用判定';
      return out;
    }
    var entry = null;
    if (st.pluginId === 'auto') entry = candidates[0] || null;
    else entry = candidates.filter(function (e) { return e.pack.id === st.pluginId; })[0] || null;
    if (!entry) {
      out.fallback = 'generic';
      out.visibleText = '站型包 ' + st.pluginId + ' 不可用（未安装或域名不匹配），已回落通用判定';
      return out;
    }
    var compat = spPackCompat(entry);
    if (!compat.ok) {
      out.fallback = 'generic';
      out.incompatible = true;
      out.incompatibleEntry = entry;
      out.visibleText = '站型包「' + entry.pack.name + '」与当前版本不兼容（' +
        compat.errors.join('；') + '），未同步设置，已回落通用判定';
      return out;
    }
    var health = spPackHealth(st, entry.pack.id);
    if (health.invalidated) {
      out.fallback = 'generic';
      out.invalidated = true;
      out.visibleText = '站型包「' + entry.pack.name + '」已失效（连续异常），已回落通用判定' +
        (health.lastSignal ? ' · 信号：' + (health.lastSignal.type || '') : '');
      return out;
    }
    out.active = entry;
    out.visibleText = '生效站型包：「' + entry.pack.name + '」' +
      (out.conflict ? ' · 另有候选 ' + candNames + '（按 priority/绑定生效此包）' : '');
    return out;
  }
  /* P1 旧绑定迁移：快照字段补齐 7 标志（ckApi/pluginCheckinMode 此前
     不在快照内，解绑还原不了）；旧 pluginPrev 缺字段时按当前值补齐，
     只补缺失不覆盖已有快照。 */
  var SP_BIND_FIELDS = ['visitCk', 'reloginCk', 'ckNeedVisible', 'ckNeedVisibleSrc', 'ckVisibleFallback', 'ckPage', 'ckApi',
    'checkinPath', 'pluginCheckinMode', 'loginPath', 'ckDelaySec', 'checkinDisabled'];
  function spMigrateBoundSnapshot(st) {
    if (!st.pluginPrev || typeof st.pluginPrev !== 'object') st.pluginPrev = {};
    SP_BIND_FIELDS.forEach(function (f) {
      if (!Object.prototype.hasOwnProperty.call(st.pluginPrev, f)) {
        st.pluginPrev[f] = (f === 'ckApi' && st[f]) ? spClone(st[f]) : st[f];
      }
    });
    return st.pluginPrev;
  }
  function spSyncBoundFlags(st, entry) {
    /* 冲突裁定（Q 复审 P0-1）：兼容校验与已学短路都先于任何写入。
       手动已学优先不分官方/社区：已学时 7 标志（visitCk/reloginCk/
       ckNeedVisible/ckPage/ckApi/checkinPath/pluginCheckinMode）
       一个不写，精确重同步不得误清手动已学；未已学才按生效包
       精确同步，设置页勾选与适配结果一致。 */
    var compat = spPackCompat(entry);
    if (!compat.ok) return { ok: false, incompatible: true, errors: compat.errors };
    if (spLearnedCheckin(st)) return { ok: true, skipped: 'learned' };
    var mode = entry.pack.checkin.mode;
    /* 社区包回归修复：种子 visit/relogin 型（freegg 首访/AgentRouter
       重登）不被不匹配的社区包模式覆盖清掉——拉包自动适配后
       visitCk 被清正是「装了插件不能正常签到」一类根因。 */
    var seedModeMismatch = entry.source !== 'official'
      && (st.adapterResolved === 'newapi' || st.type === 'newapi')
      && ((st.visitCk && mode !== 'visit') || (st.reloginCk && mode !== 'relogin'));
    var prev = (st.pluginPrev && typeof st.pluginPrev === 'object') ? st.pluginPrev : {};
    var protect = entry.source !== 'official';
    st.pluginCheckinMode = mode;
    /* 种子标志保留不清除（执行端 spRun 见 mismatch 回通用） */
    st.visitCk = mode === 'visit' || (seedModeMismatch && !!st.visitCk);
    st.reloginCk = mode === 'relogin' || (seedModeMismatch && !!st.reloginCk);
    if (mode === 'visit' && entry.pack.checkin.visitPaths && entry.pack.checkin.visitPaths.length &&
        (!st.checkinPath || st.checkinPath === prev.checkinPath ||
         st.checkinPath === st.pluginCheckinPath)) {
      st.checkinPath = entry.pack.checkin.visitPaths[0];
      st.pluginCheckinPath = st.checkinPath;
    }
    if ((mode === 'page' || mode === 'visible') && entry.pack.checkin.fallbackPageSteps) {
      var gotoStep = entry.pack.checkin.fallbackPageSteps.filter(function (x) { return x.do === 'goto'; })[0];
      if (gotoStep && (!st.ckPage || st.ckPage === prev.ckPage || st.ckPage === st.pluginCkPage)) {
        st.ckPage = gotoStep.path;
        st.pluginCkPage = gotoStep.path;
        if (entry.source !== 'official') st.ckPageDefault = true;
      }
    }
    if (mode === 'api' && Array.isArray(entry.pack.checkin.pipeline)) {
      var claim = entry.pack.checkin.pipeline.filter(function (x) { return x && x.request && x.request.path; })[0];
      if (claim && (!(st.ckApi && st.ckApi.url) || st.ckApi.url === st.pluginCkApi)) {
        st.ckApi = { url: claim.request.path, method: claim.request.method || 'POST' };
        st.pluginCkApi = st.ckApi.url;
      }
    }
    /* P0-2 拆语义：mode=visible 才真需前台；fallback 含 visible
       只写 ckVisibleFallback 兜底标记，绝不写 ckNeedVisible 关掉
       标准家族/generic 接口优先。来源标记供存量迁移判定。 */
    st.ckNeedVisible = mode === 'visible';
    st.ckNeedVisibleSrc = mode === 'visible' ? 'pack-visible' : 'pack-fallback';
    st.ckVisibleFallback = ((entry.pack.checkin.fallback || []).indexOf('visible') >= 0);
    if (entry.pack.checkin.delaySec != null && st.ckDelaySec == null) st.ckDelaySec = entry.pack.checkin.delaySec;
    if (entry.pack.checkin.disabled != null && st.checkinDisabled == null) st.checkinDisabled = entry.pack.checkin.disabled === true;
    if (entry.pack.auth && entry.pack.auth.loginPath) {
      st.pluginLoginPath = entry.pack.auth.loginPath;
      if (!protect || !st.loginPath) st.loginPath = entry.pack.auth.loginPath;
    }
    return { ok: true, synced: true };
  }
  function spBindStation(st, packId) {
    if (!st) return { ok: false, errors: ['站点缺失'] };
    if (!packId) {
      delete st.pluginId;
      delete st.pluginLoginPath;
      delete st.pluginCkPage;
      delete st.pluginCkApi;
      delete st.pluginCheckinPath;
      /* 还原绑定前用户/内核配置（含迁移补齐的 ckApi/pluginCheckinMode），
         不把种子 visit/relogin 等标志清掉 */
      if (st.pluginPrev && typeof st.pluginPrev === 'object') {
        SP_BIND_FIELDS.forEach(function (f) {
          if (st.pluginPrev[f] === undefined) delete st[f];
          else st[f] = (f === 'ckApi' && st.pluginPrev[f]) ? spClone(st.pluginPrev[f]) : st.pluginPrev[f];
        });
        delete st.pluginPrev;
      } else { delete st.pluginCheckinMode; /* 无 pluginPrev 不清种子配置 */ }
      return { ok: true, visibleText: '已解绑站型包，走通用判定' };
    }
    var entry = null;
    if (packId === 'auto') {
      var res = spResolveForStation(Object.assign({}, st, { pluginId: 'auto' }));
      entry = res.active;
      if (!entry) return { ok: false, incompatible: !!res.incompatible,
        errors: [res.visibleText || '无匹配站型包可自动生效'] };
    } else {
      entry = spRegistry().installed.filter(function (e) { return e.pack.id === packId; })[0] || null;
      if (!entry) return { ok: false, errors: ['站型包未安装: ' + packId] };
      if (!spHostMatchesDomains(entry.pack.match.domains, spStationHost(st))) {
        return { ok: false, errors: ['站型包域名与本站不匹配'] };
      }
    }
    /* 不兼容先于快照/pluginId 写入：拒绝绑定且不写任何标志 */
    var compat = spPackCompat(entry);
    if (!compat.ok) return { ok: false, incompatible: true,
      errors: ['站型包「' + entry.pack.name + '」与当前版本不兼容，未同步设置：' + compat.errors.join('；')] };
    spMigrateBoundSnapshot(st);
    st.pluginId = packId;
    if (packId !== 'auto' && entry && entry.pack) spResetPackHealth(entry.pack.id, st);
    var syncRes = spSyncBoundFlags(st, entry);
    if (!syncRes.ok) return { ok: false, incompatible: !!syncRes.incompatible, errors: syncRes.errors };
    return { ok: true, entry: entry, skipped: syncRes.skipped || null,
      visibleText: syncRes.skipped === 'learned'
        ? '已适配站型包「' + entry.pack.name + '」，手动已学路径优先，未覆盖设置'
        : '已绑定站型包「' + entry.pack.name + '」' };
  }

  /* ---------- 离线干跑：语法校验与真检测分开，不冒充真验证 ---------- */
  function spDryRun(manifest) {
    var v = spValidateManifest(manifest, { source: 'local' });
    if (!v.ok) {
      return { ok: false, offline: true, verified: false, errors: v.errors,
               text: '离线干跑未通过（语法校验，未联网）：' + v.errors.join('；') };
    }
    var p = v.pack;
    var lines = ['离线干跑通过（语法校验，未联网，未验证站点真实可用）',
      '包：' + p.name + ' v' + p.version + ' · 域名白名单：' + p.match.domains.join(', '),
      '签到模式：' + p.checkin.mode + ' · 后台：' + (p.bgCapable ? '可' : '否')];
    if (p.checkin.pipeline) lines.push('pipeline 步数：' + p.checkin.pipeline.length);
    if (v.warnings.length) lines.push('告警：' + v.warnings.join('；'));
    return { ok: true, offline: true, verified: false, pack: p, warnings: v.warnings, text: lines.join('\n') };
  }

  /* ---------- 宿主集成（03/04 钩子调用；无生效包时快速返回 null） ---------- */
  function spHostForStation(st) {
    var cred = (typeof getCred === 'function') ? (getCred(st) || {}) : {};
    var origin = (typeof siteOrigin === 'function') ? siteOrigin(st) : '';
    var entry0 = st.pluginId ? spResolveForStation(st).active : null;
    return {
      trust: entry0 ? entry0.trust : null,
      origin: origin,
      todayDay: (typeof stationTodayStr === 'function') ? stationTodayStr(st) : null,
      dayAt: (typeof stationDayAt === 'function') ? function (tsMs) { return stationDayAt(st, tsMs); } : null,
      userId: cred.userId || cred.webUserId || null,
      origins: { site: origin, api: (st.apiBase ? String(st.apiBase).replace(/\/v1\/?$/, '') : origin), auth: origin },
      /* Phase2：JS 不再读凭据真值。authValue 保留为空实现兼容旧调用点，
         占位符由原生/Rust 代注；缺值原生 fail-closed。 */
      authValue: function () { return ''; },
      fetch: async function (req) {
        /* 只走新桥 spSessionFetch（Java 读 vault + Rust 代注/白名单）。
           无新桥 fail-closed，绝不回落 sessionFetch/JS 代注。 */
        if (typeof spSessionFetch !== 'function' ||
            typeof MuseBridge === 'undefined' || !MuseBridge ||
            typeof MuseBridge.spSessionFetch !== 'function') {
          return { status: 0, text: '', error: 'SP_NO_NATIVE_BRIDGE: 无 spSessionFetch 新桥，站型包请求 fail-closed（不回落 JS 代注）' };
        }
        /* spec 信任起点在原生同步表：首请求前确保已同步（官方指纹/
           社区 listedHash 原生重判），未同步原生 fail-closed。 */
        if (!_spNativeSyncedOnce) { _spNativeSyncedOnce = true; spSyncPacksToNative(); }
        var opts = { method: req.method, headers: req.headers, timeoutMs: req.timeoutMs || 8000,
                     stationpack: req.stationpack || null };
        if (req.body != null) opts.body = req.body;
        if (typeof acctKeyOf === 'function') opts.acctKey = acctKeyOf(st);
        var res = await spSessionFetch(req.url, opts);
        if (res && /SP_USER_INPUT_REQUIRED/.test(String(res.error || '')) &&
            typeof spUserInputPrompt === 'function' && req.stationpack) {
          var uiVar = (req.stationpack.nativeAuth || []).filter(function (n) {
            return n.source === 'userInput';
          })[0];
          if (uiVar) {
            var prompted = await spUserInputPrompt(opts.acctKey || '',
              req.stationpack.packId || '', uiVar.key, uiVar.label || uiVar.name);
            if (prompted && prompted.ok) res = await spSessionFetch(req.url, opts);
          }
        }
        return { status: Number(res && res.status) || 0, text: (res && (res.text != null ? res.text : res.body)) || '',
                 url: res && res.url, error: res && res.error };
      },
      log: function (msg) {
        if (typeof pushLocalDiag === 'function') pushLocalDiag('stationpack', st.name || '', 0, msg, 'INFO');
      }
    };
  }
  function spRateLimited(st, entry) {
    var limit = entry && entry.trust ? Number(entry.trust.rateLimitMs) || 0 : 0;
    if (!limit) return false;
    var h = spPackHealth(st, entry.pack.id);
    return h.lastRunAt && (Date.now() - h.lastRunAt < limit);
  }
  async function spTryMetricsLive(st, cred, opts) {
    if (!st || !st.pluginId) return null;
    var res = spResolveForStation(st);
    var entry = res.active;
    if (!entry || !entry.pack.metrics || !entry.pack.metrics.balance) return null;
    /* 家族留内核：visit/relogin/page 型包只同步配置，余额走家族适配器
       （币种/quotaPerUnit/身份链更全）；api 型包才接管 metrics */
    if (entry.pack.checkin.mode !== 'api') return null;
    if (spRateLimited(st, entry)) return null;
    var host = spHostForStation(st);
    var met;
    try { met = await spFetchMetrics(entry.pack, host); }
    catch (e) { return null; }
    if (met.balance == null) {
      if ((met.absentReason === 'http-404' || met.absentReason === 'http-405' || met.fieldsEmpty)) {
        spNotePackOutcome(st, entry.pack.id, 'absent',
          met.signals && met.signals[0] ? met.signals[0] : { type: met.absentReason || 'fields-empty' });
      }
      return null; /* 回落通用适配器 */
    }
    if (met.currency && met.currency !== 'POINTS' && st.dispType &&
        st.dispType !== 'POINTS' && met.currency !== st.dispType) {
      return null; /* 币种与站展示口径不符不猜汇率，回落通用 */
    }
    spNotePackOutcome(st, entry.pack.id, 'ok');
    if (met.currency === 'POINTS' && (!st.dispType || st.dispType === 'USD' || st.dispType === 'POINTS')) {
      st.dispType = 'POINTS';
    }
    if (met.models && met.models.length && typeof applyStationModelsCatalog === 'function') {
      try { applyStationModelsCatalog(st, met.models, { complete: false, source: 'stationpack' }); } catch (eM) { typeof diagSwallow === 'function' && diagSwallow('20:models', eM); }
    }
    return { balance: met.balance, totalCost: null, requests: null, todayCost: null,
             sess: null, cumMissing: true, pluginId: entry.pack.id, pluginCurrency: met.currency };
  }
  /* 站型包只读状态核实（供 verifyUnconfirmedCheckin 查账使用，绝不发签到 POST） */
  async function spVerifyStatusForStation(st) {
    if (!st || !st.pluginId) return null;
    var eff = spEffectiveCheckinState(st);
    if (!eff || eff.source !== 'pack' || !eff.entry) return null;
    var pack = eff.entry.pack;
    if (!pack || !pack.checkin || pack.checkin.mode !== 'api' || !pack.checkin.status) return null;
    var naSpec = spNativeAuthSpec(pack, eff.entry.trust);
    if (!naSpec.ok) return null;
    try {
      var host = spHostForStation(st);
      var pre = await spRunStatusCheck(pack, host);
      if (!pre || pre.absent) return null;
      if (pre.state === 'claimed') return { claimed: true, packName: pack.name || pack.id };
      if (pre.state === 'unchecked') return { unchecked: true, packName: pack.name || pack.id };
    } catch (eVsp) {
      if (typeof diagSwallow === 'function') diagSwallow('20:spVerifyStatus', eVsp);
    }
    return null;
  }
  async function spRunCheckinForStation(st, opts) {
    opts = opts || {};
    if (!st || !st.pluginId) return null;
    /* Q 复审 P0-2：执行与设置横幅同读 spEffectiveCheckinState。
       已学/手动改动优先于站型包：短路回通用引擎按站上实际标志执行，
       包模式不抢跑；不兼容明示回落且不写标志。 */
    var eff = spEffectiveCheckinState(st);
    if (eff.source === 'learned' || eff.source === 'manual') return null;
    var res = eff.resolve;
    var entry = eff.entry;
    if (!entry) return { kind: 'sp-fallback', text: res.visibleText };
    var pack = entry.pack;
    var syncRes = spSyncBoundFlags(st, entry); /* auto 候选变化时标志跟随生效包 */
    if (!syncRes.ok) return { kind: 'sp-fallback', text: '站型包与当前版本不兼容，未同步设置，已回落通用判定' };
    if (syncRes.skipped === 'learned') return null;
    if (entry.source !== 'official' && pack.checkin.mode !== 'visit' && pack.checkin.mode !== 'relogin'
        && (st.adapterResolved === 'newapi' || st.type === 'newapi')
        && (st.visitCk || st.reloginCk)) return null; /* 种子型回通用，包不抢跑 */
    var naSpec = spNativeAuthSpec(pack, entry.trust);
    if (!naSpec.ok) return { kind: 'manual', notSubmitted: true, text: naSpec.errors.join('；') };
    if (pack.checkin.mode !== 'api') {
      /* 页面型真驱动在 04 ckPageAct（spHintForStation 合并 hint）；
         未支持原语在此显式拦截 notSubmitted，不静默跳过。 */
      var plan0 = spPagePlan(pack, st);
      if (plan0.unsupported.length) {
        return { kind: 'manual', notSubmitted: true, unsupported: plan0.unsupported.map(function (u) { return u.do; }),
                 text: plan0.unsupported[0].text + '（' + plan0.unsupported.map(function (u) { return u.do; }).join('/') + '）' };
      }
      return null; /* visit/relogin/page/visible 走既有引擎（bind 已同步标志+hint） */
    }
    if (pack.checkin.disabled === true) return { kind: 'skip', skipTerminal: true, skipped: true, text: '站型包声明已关签到 · 已跳过' };
    if (typeof ckIsAbortedNow === 'function' && ckIsAbortedNow(opts)) {
      return { kind: 'skip', text: '已超时/取消，未执行签到', skipReason: 'deadline_or_aborted' };
    }
    if (spRateLimited(st, entry)) return { kind: 'sp-fallback', text: '未签名站型包限频中，回落通用' };
    if (typeof shouldWaitCkDelay === 'function' && shouldWaitCkDelay(st, opts) &&
        typeof ckDelayWait === 'function') {
      await ckDelayWait(st, opts);
      if (typeof ckIsAbortedNow === 'function' && ckIsAbortedNow(opts)) {
        return { kind: 'skip', text: '已超时/取消，未执行签到', skipReason: 'deadline_or_aborted' };
      }
    }
    var host = spHostForStation(st);
    /* 新鲜基线：陈旧余额差不作 delta 证据（与通用引擎同口径） */
    var liveFresh = (typeof ckBalFresh === 'function') ? ckBalFresh(st)
      : !!(st.live && st.live.balance != null && st.live.balanceAt &&
        (Date.now() - st.live.balanceAt < 60000));
    if (!liveFresh && typeof refreshStation === 'function') {
      try { await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true }); }
      catch (ePre) { typeof diagSwallow === 'function' && diagSwallow('20:baseline', ePre); }
    }
    var before = (typeof readLiveBal === 'function') ? readLiveBal(st) : null;
    /* 状态预检：已签直接进裁定，不提交 */
    var preState = 'unknown';
    if (pack.checkin.status) {
      var pre = await spRunStatusCheck(pack, host);
      preState = pre.state;
      if (pre.absent) {
        spNotePackOutcome(st, pack.id, 'absent', { type: pre.absentReason || 'status-absent' });
        var absTxt = pre.absentReason === 'html-fallback'
          ? '站型包状态接口返回网页（非 JSON），已回落通用'
          : '站型包状态接口失效，回落通用';
        return { kind: 'sp-fallback', text: absTxt };
      }
      if (preState === 'claimed') { /* force 也不重提：状态已证已签 */
        var adjAlready = spAdjudicate(pack, { outcome: 'already' }, { statusState: 'claimed' });
        if (adjAlready.kind === 'already') {
          spNotePackOutcome(st, pack.id, 'already');
          if (typeof markCheckinDone === 'function') markCheckinDone(st);
          if (typeof saveStations === 'function') saveStations();
          return { kind: 'already', text: '今日已签到（站型包状态核实）' };
        }
      }
      if (preState === 'expired') return { kind: 'expired', text: '登录已失效' };
    }
    /* 防双提交守卫门：已有未确认提交时，状态明确未签才清守卫续跑，
       已签落戳，其余 hold 不重提（与通用引擎 ckGuardGate 同纪律） */
    var guardTs0 = (typeof ckSubmitGuardTs === 'function') ? ckSubmitGuardTs(st) : 0;
    if (guardTs0) { /* force 同样过守卫门：未证实未签不重提 */
      if (preState === 'claimed') {
        if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
        if (typeof markCheckinDone === 'function') markCheckinDone(st);
        if (typeof saveStations === 'function') saveStations();
        return { kind: 'already', text: '今日已签到（站型包状态核实）' };
      }
      if (preState !== 'unchecked') {
        return { kind: 'unconfirmed', submitted: true, ambiguous: true,
                 text: '已提交待确认·先核验状态，未证实未签不重提' };
      }
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
    }
    if (typeof ckIsAbortedNow === 'function' && ckIsAbortedNow(opts)) {
      return { kind: 'skip', text: '已超时/取消，未执行签到', skipReason: 'deadline_or_aborted' };
    }
    spNotePackOutcome(st, pack.id, 'run');
    /* 提交前落守卫（GET 领取型同样）：variants 须在预检通过、真正触发 claim 前落守卫，
       避免 variant 状态预检已签/未明时误种守卫。 */
    var evidence;
    if (pack.checkin.variants) {
      var varHost = Object.assign({}, host, {
        onBeforeClaim: function () { if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st); }
      });
      evidence = await spRunVariants(pack, varHost);
    } else {
      if (typeof ckMarkSubmitted === 'function') ckMarkSubmitted(st);
      evidence = await spRunPipeline(pack, host);
    }
    if (!evidence.submitted && typeof ckClearSubmitGuard === 'function') {
      if (evidence.outcome === 'already' || evidence.outcome === 'expired' || evidence.outcome === 'absent' || evidence.outcome === 'blocked') {
        ckClearSubmitGuard(st);
      }
    }
    if (evidence.outcome === 'absent') {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      spNotePackOutcome(st, pack.id, 'absent', { type: evidence.absentReason || 'absent' });
      return { kind: 'sp-fallback', text: '站型包接口失效（' + (evidence.absentReason || '') + '），回落通用' };
    }
    if (evidence.outcome === 'blocked') {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
    }
    if (evidence.outcome === 'blocked' && evidence.code === 'SP_AUTH_MISSING') {
      return { kind: 'sp-fallback', text: '站型包凭据占位符无值，回落通用' };
    }
    if (evidence.outcome === 'blocked') {
      spNotePackOutcome(st, pack.id, 'blocked', evidence.signals && evidence.signals[0]);
      if (typeof pushLocalDiag === 'function') {
        pushLocalDiag('stationpack', st.name || '', 0,
          '站型包 ' + pack.id + ' 请求被白名单拦截：' + JSON.stringify(evidence.signals || []), 'WARN');
      }
      return { kind: 'fail', text: '站型包请求越出域名白名单，已拦截并留信号' };
    }
    /* 独立裁定材料：delta（刷新后余额差）+ 状态复查 */
    var delta = null, statusState = 'unknown', logFound = false, logAmount = null;
    if (evidence.outcome === 'ok' || evidence.outcome === 'already' || evidence.outcome === 'ambiguous') {
      /* delta 核验与状态复查并行（P0-3）：旧版先跑满 3 次全量刷新
         再串行状态复查，判定早定也要等满。 */
      var deltaP = (async function () {
        if (pack.evidence.requireBalanceDelta && typeof verifyBalanceCredited === 'function' && before != null) {
          var v = await verifyBalanceCredited(st, before, { wait1: 200, wait2: 900, wait3: 1600, deadlineAt: opts && opts.deadlineAt });
          return v.delta != null ? v.delta : null;
        }
        if (typeof refreshStation === 'function') {
          try { await refreshStation(st, { fast: true, skipCheckinMark: true, forceBalance: true }); } catch (eR) { typeof diagSwallow === 'function' && diagSwallow('20:refresh', eR); }
          var after = (typeof readLiveBal === 'function') ? readLiveBal(st) : null;
          return (before != null && after != null) ? after - before : null;
        }
        return null;
      })();
      var statusP = (pack.evidence.confirmByStatusRecheck && pack.checkin.status)
        ? spRunStatusCheck(pack, host) : Promise.resolve(null);
      var bothEv = await Promise.all([deltaP, statusP]);
      delta = bothEv[0];
      if (bothEv[1]) statusState = bothEv[1].state;
      if (pack.evidence.log && statusState !== 'claimed' && !(delta != null && delta > 0.0001)) {
        var logEv = await spRunLogEvidence(pack, host);
        logFound = !!logEv.found;
        logAmount = logEv.amount;
      }
    }
    var adjStatusState = (evidence && evidence.viaStatus && evidence.outcome === 'already') ? 'claimed' : statusState;
    var adj = spAdjudicate(pack, evidence,
      { delta: delta, statusState: adjStatusState, logFound: logFound, logAmount: logAmount, guardTs: 0, force: !!opts.force,
        rewardScale: pack.metrics && pack.metrics.balance ? pack.metrics.balance.scale : null });
    if (adj.kind === 'done' || adj.kind === 'already') {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      spNotePackOutcome(st, pack.id, adj.kind);
      if (adj.kind === 'done' && adj.amt != null && adj.amt > 0 && typeof recordCkIncome === 'function') {
        recordCkIncome(st, adj.amt, 'stationpack:' + pack.id);
      }
      if (typeof markCheckinDone === 'function') markCheckinDone(st);
      if (typeof saveStations === 'function') saveStations();
      return { kind: adj.kind, amtSrc: adj.via, text: adj.text + '（站型包「' + pack.name + '」）' };
    }
    if (adj.kind === 'expired') {
      if (typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return { kind: 'expired', text: '登录已失效' };
    }
    if (adj.kind === 'sp-fallback') {
      if (!evidence.submitted && typeof ckClearSubmitGuard === 'function') ckClearSubmitGuard(st);
      return adj;
    }
    return { kind: 'unconfirmed', submitted: true, ambiguous: true, text: adj.text };
  }

  /* ---------- 设置页最小入口（复用 prefSheet auto-row 风格） ---------- */
  var _spPendingImport = null;
  function spJsArg(v) { return esc(JSON.stringify(String(v == null ? '' : v))); }
  function spPackRowHtml(entry) {
    var p = entry.pack;
    var trustText = entry.source === 'official' ? '官方内置'
      : entry.trust.downgraded ? '本地未签名 · 已降级（禁后台/限频）' : entry.source;
    return '<div class="auto-row"><div class="ar-main">' +
      '<div class="ar-tx">' + esc(p.name) + ' v' + esc(p.version) + '</div>' +
      '<div class="ar-state">' + esc(trustText) + ' · ' + esc(p.checkin.mode) +
      ' · 后台' + (p.bgCapable ? '可' : '否') + ' · 白名单 ' + esc(p.match.domains.join(', ')) + '</div></div>' +
      '<button type="button" class="disp-reset-btn" onclick="spDryRunPackUi(' + spJsArg(p.id) + ')">干跑</button>' +
      (entry.source !== 'official' && spCanRollback(p.id)
        ? '<button type="button" class="disp-reset-btn" onclick="spRollbackPackUi(' + spJsArg(p.id) + ')">回退</button>' : '') +
      (entry.source !== 'official'
        ? '<button type="button" class="disp-reset-btn" onclick="spUninstallPackUi(' + spJsArg(p.id) + ')">卸载</button>' : '') +
      '</div>';
  }
  function spRenderPackSettings() {
    var box = (typeof document !== 'undefined') ? document.getElementById('stationPackSettings') : null;
    if (!box) return;
    /* 重渲染重建 innerHTML 会冲掉结果文案（真机拉取成功后文案消失、
       看着像点击没反应）：先存旧文案，渲染后回填。 */
    var prevMsgEl = document.getElementById('spImportMsg');
    var prevMsg = prevMsgEl ? prevMsgEl.textContent : '';
    var html = '<div class="disp-sec-head"><span class="disp-sec-title">站型包（声明式插件）</span></div>' +
      '<div class="tool-group"><div class="auto-row"><div class="ar-main">' +
      '<div class="ar-tx">生效范围与优先级说明</div>' +
      '<div class="ar-state">优先级：手动已学 ＞ 官方/社区站型包 ＞ 内置通用引擎。社区站型包仅在前台签到生效（后台定时走内置引擎）；若某站使用自定义页面按钮或人机验证，推荐在「自定义签到」中可视化定位按钮。</div></div>' +
      '<button type="button" class="disp-reset-btn" onclick="if(typeof closePrefSheet===\'function\')closePrefSheet();if(typeof openCkHub===\'function\')openCkHub();">自定义签到</button></div></div>' +
      '<div class="tool-group">' + spListPacks().map(spPackRowHtml).join('') + '</div>';
    var sts = (typeof stations !== 'undefined' && Array.isArray(stations)) ? stations : [];
    var bindRows = sts.map(function (st) {
      var res = spResolveForStation(st);
      if (!res.candidates.length && !st.pluginId) return '';
      var optsHtml = '<option value="">不用站型包（通用）</option>' +
        '<option value="auto"' + (st.pluginId === 'auto' ? ' selected' : '') + '>自动（推荐）</option>' +
        res.candidates.map(function (e) {
          var shortPackName = String(e.pack.name || e.pack.id).replace(/[（(][^）)]+\.[a-z]{2,}[）)]$/i, '').trim() || e.pack.name;
          return '<option value="' + esc(e.pack.id) + '"' +
            (st.pluginId === e.pack.id ? ' selected' : '') + '>' + esc(shortPackName) + '</option>';
        }).join('');
      var isPinnedPack = !!(st.pluginId && st.pluginId !== 'auto');
      var resetInvBtn = (res.invalidated && res.candidates && res.candidates[0])
        ? ('<button type="button" class="disp-reset-btn" onclick="spResetPackHealthUi(' + spJsArg(st.id) + ',' + spJsArg(res.candidates[0].pack.id) + ')">重置失效</button>')
        : '';
      var toAutoBtn = isPinnedPack
        ? ('<button type="button" class="disp-reset-btn" onclick="spBindPackUi(' + spJsArg(st.id) + ',\'auto\')">切回自动</button>')
        : '';
      var stateLine = res.visibleText + (isPinnedPack ? ' · 当前为固定绑定，建议切回「自动（推荐）」' : '');
      return '<div class="auto-row"><div class="ar-main"><div class="ar-tx">' + esc(st.name || st.id) + '</div>' +
        '<div class="ar-state">' + esc(stateLine) + '</div></div>' +
        resetInvBtn + toAutoBtn +
        '<select class="f-input sp-bind-select" aria-label="站型包绑定" onchange="spBindPackUi(' + spJsArg(st.id) + ', this.value)">' + optsHtml + '</select></div>';
    }).join('');
    if (bindRows) html += '<div class="tool-group">' + bindRows + '</div>';
    html += '<div class="tool-group"><div class="auto-row"><div class="ar-main">' +
      '<div class="ar-tx">本地导入站型包（JSON）</div>' +
      '<div class="ar-state">未签名包降级安装（禁后台、限频、二次确认）；GitHub 未审包不可见不可装。干跑只做离线语法校验，不冒充真验证。</div></div></div>' +
      '<textarea id="spImportText" rows="5" style="width:100%;box-sizing:border-box" aria-label="站型包 JSON" placeholder="粘贴站型包 manifest JSON"></textarea>' +
      '<div class="sp-act-bar">' +
      '<button type="button" class="disp-reset-btn" onclick="spDryRunImportUi()">离线干跑</button>' +
      '<button type="button" class="disp-reset-btn" onclick="spImportPackUi(false)">导入</button>' +
      '<button type="button" class="disp-reset-btn" id="spFetchBtn" onclick="spFetchCommunityPacksUi()">拉取社区站型包</button>' +
      '<button type="button" class="disp-reset-btn" id="spImportConfirmBtn" style="display:none" onclick="spImportPackUi(true)">确认降级安装</button></div>' +
      '<div class="ar-state" id="spImportMsg" style="white-space:pre-wrap;margin-top:8px"></div></div>';
    box.innerHTML = html;
    if (prevMsg) spImportMsg(prevMsg);
    if (typeof _spFetchBusy !== 'undefined' && _spFetchBusy) {
      var fb = document.getElementById('spFetchBtn');
      if (fb) { fb.disabled = true; fb.textContent = '拉取中…'; }
    }
  }
  function spImportMsg(text) {
    var el = document.getElementById('spImportMsg');
    if (el) el.textContent = text;
    /* 工具页显眼拉取磁贴同步结果，不用进弹窗看 */
    var tile = document.getElementById('spFetchTileDesc');
    var tileName = document.getElementById('spFetchTileName');
    if (!text) {
      if (tile) tile.textContent = '热适配 · 仅前台';
      if (tileName) tileName.textContent = '拉取站型包';
    } else if (/拉取|自动适配|不能适配|暂无已审核|GitHub 站型包/.test(text)) {
      /* 磁贴半宽文本区约 100px，仅展示超短摘要避免截断关键数字，明细在二级窗口 */
      var mCnt = text.match(/自动适配安装\/更新\s*(\d+)\s*个/);
      if (tile) tile.textContent = /正在拉取/.test(text) ? '拉取中…'
        : /拉取失败/.test(text) ? '拉取失败 · 点查看'
        : mCnt ? ('已适配 ' + mCnt[1] + ' 站')
        : /自动适配/.test(text) ? '已自动适配'
        : /暂无已审核/.test(text) ? '暂无已审核包'
        : '热适配 · 仅前台';
      if (tileName) tileName.textContent = /正在拉取/.test(text) ? '拉取中…' : '拉取站型包';
    }
  }
  function spDryRunImportUi() {
    var ta = document.getElementById('spImportText');
    var manifest = spParseJsonSafe(ta ? ta.value : '');
    if (!manifest) { spImportMsg('JSON 解析失败'); return; }
    spImportMsg(spDryRun(manifest).text);
  }
  function spDryRunPackUi(packId) {
    var entry = spListPacks().filter(function (e) { return e.pack.id === packId; })[0];
    if (entry) spImportMsg(spDryRun(entry.pack).text);
  }
  function spImportPackUi(confirmed) {
    var ta = document.getElementById('spImportText');
    var manifest = confirmed && _spPendingImport ? _spPendingImport : spParseJsonSafe(ta ? ta.value : '');
    if (!manifest) { spImportMsg('JSON 解析失败'); return; }
    var envelope = (manifest.pack && manifest.sig) ? manifest : null;
    var r = spInstallPack(envelope ? envelope.pack : manifest,
      { source: 'local', confirmed: !!confirmed, envelope: envelope });
    if (!r.ok && r.needsConfirm) {
      _spPendingImport = envelope || manifest;
      var btn = document.getElementById('spImportConfirmBtn');
      if (btn) btn.style.display = '';
      spImportMsg(r.errors.join('；') + '。确认后点「确认降级安装」。');
      return;
    }
    _spPendingImport = null;
    if (!r.ok) { spImportMsg('导入拒绝：' + (r.errors || []).join('；')); return; }
    spImportMsg('已导入站型包「' + r.pack.name + '」' + (r.trust.downgraded ? '（未签名降级）' : ''));
    spRenderPackSettings();
  }
  /* 版本比较：semver 字符串与云端整数版本同口径（2 == 2.0.0）。 */
  function spVersionParts(v) {
    if (typeof v === 'number' && isFinite(v)) return [Math.floor(v), 0, 0];
    var m = String(v == null ? '' : v).trim().match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    if (!m) return null;
    return [Number(m[1]) || 0, Number(m[2]) || 0, Number(m[3]) || 0];
  }
  function spVersionCompare(a, b) {
    var pa = spVersionParts(a), pb = spVersionParts(b);
    if (!pa || !pb) return 0;
    for (var i = 0; i < 3; i++) {
      if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
    }
    return 0;
  }
  /* tombstone 按 packId+version 处理：只有 tombstone 版本 >= 已装版本
     才卸载；旧版 tombstone（新版替换旧版时产生）不误杀已装新版；
     无版本 tombstone 不卸（fail-closed 防误杀）。 */
  function spTombstoneApplies(entry, tombstone) {
    if (!entry || entry.source !== 'community' || !tombstone) return false;
    if (!entry.pack || entry.pack.id !== tombstone.packId) return false;
    if (tombstone.version == null || tombstone.version === '') return false;
    if (!spVersionParts(tombstone.version) || !spVersionParts(entry.pack.version)) return false;
    return spVersionCompare(tombstone.version, entry.pack.version) >= 0;
  }
  /* ---------- GitHub 社区站型包拉取 + 方法模板自动转换 ----------
     索引条目两种形态：pack（完整声明包）或 template（成熟签到方法
     模板）。template 按用户已添加站点的域名/家族自动实例化为包，
     一人适配全社区复用。安全门：reviewed===true 且 status=active
     且 sourceRepo 在白名单且 hash 与原生 canonical sha256 全等，
     任一不过整条拒绝（未审不可见，连名称都不展示）。 */
  function spGithubSourceOk(src) {
    if (typeof src !== 'string') return false;
    return SP_GITHUB_SOURCE_WHITELIST.some(function (w) {
      return src === w || src.indexOf(w + '/') === 0 || src.indexOf(w + '#') === 0;
    });
  }
  function spNativeHash(obj) {
    try {
      if (typeof MuseBridge !== 'undefined' && MuseBridge &&
          typeof MuseBridge.spHashPackSync === 'function') {
        return MuseBridge.spHashPackSync(JSON.stringify(obj || {}));
      }
    } catch (e) { return ''; }
    return '';
  }
  function spGhStationHost(st) {
    var raw = String((st && (st.siteUrl || st.webUrl || st.apiBase || st.apiHost || st.baseUrl || st.url || st.origin || st.host)) || '');
    try { return new URL(raw.indexOf('://') >= 0 ? raw : 'https://' + raw).hostname.toLowerCase(); }
    catch (e) { return ''; }
  }
  function spGhStationSiteTypes(st) {
    var out = [];
    var fam = '';
    try { fam = (typeof stationFamily === 'function') ? String(stationFamily(st) || '') : ''; } catch (e) { fam = ''; }
    var resolved = String((st && st.adapterResolved) || '').toLowerCase();
    /* 家族只认 adapterResolved/stationFamily；st.type 是账号类型
       （newapi/webview/apikey）不是家族，混入会把 generic 站误判
       newapi。无家族记录时才按 stationFamily 同口径兜底。 */
    var primary = (fam || resolved).toLowerCase();
    if (!primary) primary = (st && st.type === 'webview') ? 'sub2' : 'newapi';
    out.push(primary);
    if (out.indexOf('newapi') >= 0) ['new-api', 'one-api', 'one-hub', 'veloera', 'done-hub'].forEach(function (v) {
      if (out.indexOf(v) < 0) out.push(v);
    });
    if (out.indexOf('sub2') >= 0 && out.indexOf('sub2api') < 0) out.push('sub2api');
    if (st && st.veloera && out.indexOf('veloera') < 0) out.push('veloera');
    if (!out.length || out.indexOf('generic') >= 0 || out.indexOf('custom') >= 0) {
      ['generic', 'custom'].forEach(function (v) { if (out.indexOf(v) < 0) out.push(v); });
    }
    return out;
  }
  /* 方法模板 -> 声明式包。method 枚举综合社区成熟方式：
     api_checkin New API 标准 /api/user/checkin；sign_in AnyRouter 式
     /api/user/sign_in；self_trigger AgentRouter 访问 self 触发；
     claim/check_in 直调领取；visit 首访即领；page 页面自定义词点击；
     relogin 重登即签；proof/ocr 无执行器 -> 前台页面兜底不假装能签。 */
  var SP_GITHUB_TEMPLATE_KEYS = ['id', 'name', 'version', 'method', 'siteTypes',
    'domains', 'statusPath', 'actionPath', 'visitPath', 'visitPaths', 'pagePath',
    'loginPath', 'balancePath', 'balancePaths', 'balanceScale', 'currency',
    'claimedWhen', 'uncheckedWhen', 'okWhen', 'alreadyWhen', 'rewardPath',
    'description', 'priority', 'bgCapable'];
  function spGithubTemplateOk(tpl) {
    /* 插槽白名单：未知字段/脚本类字段/非相对路径整条拒绝，防注入 */
    if (!spIsObj(tpl)) return false;
    var keys = Object.keys(tpl);
    for (var i = 0; i < keys.length; i++) {
      if (SP_GITHUB_TEMPLATE_KEYS.indexOf(keys[i]) < 0) return false;
      if (spSensitiveKey(keys[i])) return false;
    }
    var paths = ['statusPath', 'actionPath', 'visitPath', 'pagePath', 'loginPath', 'balancePath'];
    for (var j = 0; j < paths.length; j++) {
      var v = tpl[paths[j]];
      if (v != null && (typeof v !== 'string' || !/^\/[A-Za-z0-9_\-./?=&%]*$/.test(v) || v.indexOf('//') === 0)) return false;
    }
    var allPaths = paths.map(function (k) { return tpl[k]; })
      .concat(Array.isArray(tpl.visitPaths) ? tpl.visitPaths : [])
      .concat(Array.isArray(tpl.balancePaths) ? [] : []);
    for (var d = 0; d < allPaths.length; d++) {
      var pv = allPaths[d];
      if (typeof pv === 'string' && /(delete|remove|admin|token|password|passwd|secret|transfer|withdraw|redeem|revoke|disable|ban)/i.test(pv)) return false;
    }
    if (tpl.actionPath != null && !/(checkin|check-in|sign|claim|daily|reward|bonus)/i.test(String(tpl.actionPath))) return false;
    if (Array.isArray(tpl.domains) && !tpl.domains.every(spDomainPatternOk)) return false;
    if (Array.isArray(tpl.visitPaths) && !tpl.visitPaths.every(function (v) {
      return typeof v === 'string' && /^\/[A-Za-z0-9_\-./]*$/.test(v);
    })) return false;
    return true;
  }
  function spConvertGithubTemplate(tpl, host, mine) {
    if (!spGithubTemplateOk(tpl) || SP_GITHUB_METHODS.indexOf(tpl.method) < 0) return null;
    var domains = (Array.isArray(tpl.domains) && tpl.domains.length)
      ? tpl.domains.slice(0, 8) : (host ? [host] : []);
    if (!domains.length) return null;
    var slug = host ? host.replace(/[^a-z0-9]+/g, '-') : 'site';
    var id = String(tpl.id || 'gh-pack') + (tpl.domains && tpl.domains.length ? '' : '-' + slug);
    var isSub2 = mine ? mine.indexOf('sub2api') >= 0 : (tpl.siteTypes || []).indexOf('sub2api') >= 0;
    var auth = isSub2
      ? { vars: { webToken: { source: 'session' } },
          defaultHeaders: { Authorization: 'Bearer ${auth.webToken}' } }
      : { vars: { userId: { source: 'userId' }, webToken: { source: 'session' } },
          loginPath: tpl.loginPath || '/login',
          defaultHeaders: { 'New-Api-User': '${auth.userId}' } };
    var metrics = {
      balance: { request: { method: 'GET', path: tpl.balancePath || (isSub2 ? '/api/v1/auth/me' : '/api/user/self') },
                 paths: tpl.balancePaths || (isSub2 ? ['data.balance', 'balance'] : ['data.quota']),
                 scale: tpl.balanceScale != null ? tpl.balanceScale : (isSub2 ? 1 : 0.000002),
                 currency: tpl.currency || 'USD' },
      models: { request: { method: 'GET', path: '/v1/models' }, paths: ['data'], idPath: 'id' }
    };
    var checkin;
    var statusPath = tpl.statusPath || '/api/user/checkin';
    var actionPath = tpl.actionPath || statusPath;
    if (tpl.method === 'api_checkin' || tpl.method === 'sign_in' ||
        tpl.method === 'claim' || tpl.method === 'check_in') {
      checkin = { mode: 'api',
        status: { request: { method: 'GET', path: statusPath },
                  claimedWhen: tpl.claimedWhen || 'resp.data.stats.checked_in_today == true',
                  uncheckedWhen: tpl.uncheckedWhen || 'resp.data.stats.checked_in_today == false' },
        pipeline: [{ id: 'claim',
          request: { method: 'POST', path: actionPath, body: '{}' },
          okWhen: tpl.okWhen || 'resp.success == true',
          alreadyWhen: tpl.alreadyWhen || 'resp.data.stats.checked_in_today == true',
          rewardExtract: tpl.rewardPath || 'data.quota_awarded' }] };
    } else if (tpl.method === 'self_trigger') {
      checkin = { mode: 'visit', visitPaths: [tpl.visitPath || '/api/user/self'] };
    } else if (tpl.method === 'visit') {
      checkin = { mode: 'visit', visitPaths: (tpl.visitPaths || ['/dashboard/overview', '/keys']).slice(0, 4) };
    } else if (tpl.method === 'relogin') {
      checkin = { mode: 'relogin',
        status: { request: { method: 'GET', path: statusPath },
                  claimedWhen: tpl.claimedWhen || 'resp.data.stats.checked_in_today == true',
                  uncheckedWhen: tpl.uncheckedWhen || 'resp.data.stats.checked_in_today == false' } };
    } else { /* page / proof / ocr / none：前台页面兜底，自定义词优先 */
      checkin = { mode: 'page', fallback: ['visible'],
        fallbackPageSteps: [
          { do: 'goto', path: tpl.pagePath || '/checkin/' },
          { do: 'waitChallenge', timeoutMs: 60000 },
          { do: 'click', customWord: true }
        ] };
    }
    return {
      schemaVersion: 1, id: id,
      name: String(tpl.name || id) + (host && !(tpl.domains && tpl.domains.length) ? '（' + host + '）' : ''),
      version: String(tpl.version || '1.0.0'),
      author: 'GitHub 社区',
      description: String(tpl.description || ('GitHub 成熟签到方式转换：' + tpl.method)),
      bgCapable: false, /* community 来源权限子集：永不后台，page/relogin/proof 前台 */
      bg: { visible: 'notify' },
      permissions: ['checkin', 'balance', 'models'].concat(tpl.method === 'relogin' ? ['relogin'] : []).concat(['visit', 'self_trigger'].indexOf(tpl.method) >= 0 ? ['page-visit'] : []),
      match: { domains: domains, priority: ['page','relogin','proof','ocr'].indexOf(tpl.method) >= 0 ? 10 : 40 },
      auth: auth, metrics: metrics, checkin: checkin,
      evidence: { requireBalanceDelta: true, confirmByStatusRecheck: tpl.method !== 'visit' }
    };
  }
  function spGithubTemplateRank(tpl, mine, domainHit, st) {
    if (domainHit) return 100;
    var id = String(tpl.id || '');
    var stHint = st ? String(st.adapterResolved || st.providerKind || '').toLowerCase() : '';
    if (st && st.veloera && id === 'gh-veloera-checkin') return 95;
    if (/done[-_]?hub|one[-_]?hub/.test(stHint) && id === 'gh-donehub-checkin') return 95;
    if (/one[-_]?api/.test(stHint) && id === 'gh-one-api-signin') return 95;
    if (id === 'gh-new-api-checkin' && mine.indexOf('newapi') >= 0) return 90;
    if (id === 'gh-sub2api-page' && mine.indexOf('sub2api') >= 0) return 90;
    if (id === 'gh-voapi-page' && mine.indexOf('voapi') >= 0) return 90;
    if (id === 'gh-veloera-checkin' || id === 'gh-donehub-checkin') return 80;
    if (id === 'gh-one-api-signin') return 75;
    if (tpl.method === 'claim' || tpl.method === 'check_in') return 60;
    if (tpl.method === 'api_checkin' || tpl.method === 'sign_in') return 70;
    if (tpl.method === 'relogin') return 40;
    if (tpl.method === 'visit' || tpl.method === 'self_trigger') return 30;
    if (id === 'gh-proof-page') return 25; /* generic 首选人机兜底 */
    if (id === 'gh-sub2api-page' || id === 'gh-voapi-page') return 15;
    return 20; /* page/proof 前台兜底 */
  }
  function spGithubItemCandidates(item, stationsList) {
    /* 返回 null=校验未过；否则逐站候选（每站后续只选 rank 最高一条，
       不再每模板×每站全装）。hash 先核模板/包本体。 */
    /* GitHub 拉取只许 template 子集（前台、域名=本站、鉴权仅
       session/userId）；完整 pack 形态可声明后台+凭据代注，
       索引未签名之前整条拒绝（Q P0）。 */
    if (item.pack) return null;
    var body = item.template;
    if (!body || !spCommunityHashOk(item.hash, spNativeHash(body))) return null;
    var itemName = String((item.template && item.template.name) ||
      (item.pack && item.pack.name) || item.packId || '').slice(0, 24);
    var out = [];
    (stationsList || []).forEach(function (st) {
      var host = spGhStationHost(st);
      if (!host) return;
      var mine = spGhStationSiteTypes(st);
      var pack = null, rank = 0;
      {
        var tpl = item.template;
        var types = tpl.siteTypes || [];
        var domainHit = Array.isArray(tpl.domains) && tpl.domains.length &&
          spHostMatchesDomains(tpl.domains, host);
        if (Array.isArray(tpl.domains) && tpl.domains.length && !domainHit) return;
        var familyHit = types.some(function (t) { return mine.indexOf(t) >= 0; });
        /* generic/未知家族：page/proof 前台兜底也算适配（LiZi/mengmaai 类） */
        var genericFallback = (mine.indexOf('generic') >= 0 || mine.indexOf('custom') >= 0) &&
          ['page', 'proof', 'ocr'].indexOf(tpl.method) >= 0;
        if (!domainHit && !familyHit && !genericFallback) return;
        pack = spConvertGithubTemplate(tpl, domainHit ? '' : host, mine);
        if (!pack) return;
        rank = spGithubTemplateRank(tpl, mine, domainHit, st);
      }
      var listedHash = spNativeHash(pack);
      if (!/^[0-9a-f]{64}$/.test(listedHash)) return;
      out.push({ station: st, host: host, famKey: host + '|' + mine.slice().sort().join(','), rank: rank, pack: pack,
        listedHash: listedHash, itemName: itemName,
        method: (item.template && item.template.method) || pack.checkin.mode });
    });
    return out;
  }
  async function spGithubFetchText(url, timeoutMs) {
    var accept = /api\.github\.com/.test(url) ? 'application/vnd.github.raw+json' : 'application/json';
    var nativeErr = null;
    if (typeof bridgeFetch === 'function' &&
        (typeof hasNativeBridge !== 'function' || hasNativeBridge())) {
      try {
        var r = await bridgeFetch(url, { method: 'GET',
          headers: { Accept: accept }, body: '', timeoutMs: timeoutMs });
        if (r && r.status) {
          if (r.truncated) throw new Error('索引文件过大被截断');
          return { status: r.status, text: r.text || '' };
        }
        nativeErr = new Error((r && r.error) || 'network error');
      } catch (e) { nativeErr = e; }
      /* 代理下原生通道全堵真因：Rust reqwest 直连不走系统 VPN 分流/
         浏览器代理栈（真机挂代理 13 通道全连接失败、关代理即通）。
         原生失败回落 WebView fetch（走系统代理/VPN，索引源均带 CORS），
         内容仍经格式+逐条哈希+白名单校验，通道不信任。 */
      if (typeof fetch !== 'function') throw nativeErr;
    }
    var ctrl = null, timer = null, fo = { method: 'GET', cache: 'no-store',
      headers: { Accept: accept } };
    if (typeof AbortController !== 'undefined') {
      ctrl = new AbortController(); fo.signal = ctrl.signal;
      timer = setTimeout(function () { try { ctrl.abort(); } catch (e) { typeof diagSwallow === 'function' && diagSwallow('20:ghAbort', e); } }, timeoutMs);
    }
    try {
      var resp = await fetch(url, fo);
      return { status: resp.status, text: await resp.text() };
    } catch (e) {
      throw nativeErr || e;
    } finally { if (timer) clearTimeout(timer); }
  }
  function spMirrorGroup(url) {
    if (/jsdelivr/.test(url)) return 'jsdelivr';
    if (/gh-proxy\./.test(url)) return 'gh-proxy';
    if (/ghproxy\.com/.test(url)) return 'ghproxy-com';
    if (/statically/.test(url)) return 'statically';
    if (/ghfast/.test(url)) return 'ghfast';
    if (/ghproxy\.net/.test(url)) return 'ghproxy-net';
    return 'raw';
  }
  function spMirrorErrText(e, status) {
    var m = String((e && e.message) || e || '');
    if (status === 403 || status === 429) return '限流 HTTP ' + status;
    if (status) return 'HTTP ' + status;
    if (/timeout|timed out|超时|abort/i.test(m)) return '超时';
    if (/DNS|resolve|UnknownHost|域名解析/i.test(m)) return 'DNS 失败';
    if (/安全拦截|private|私网/i.test(m)) return '被安全拦截';
    if (/format|格式|size|过大|截断/i.test(m)) return '内容异常';
    return m ? ('连接失败：' + m.replace(/https?:\/\/\S+/g, '').slice(0, 40)) : '连接失败';
  }
  async function spFetchGithubIndex(onMirror) {
    /* 分阶段（真机代理实证修复）：此前 12 条并发 + 3 组 quorum，
       挂代理时 raw 直连通、国内镜像被代理规则堵/超时，仍误报
       「镜像全堵」。现：①权威源（raw/API，TLS 直达 GitHub）逐条
       试，任一通即采信不需 quorum；②镜像限并发 4（防 DNS 信号量
       排队挤爆）、超时 12s，2 个独立组字节一致采信防单镜像投毒。
       每条状态回调进度窗口。 */
    var formatErr = 0;
    function note(src, state, detail) {
      /* Q 复审 P0-3：镜像列表 UI 不显示，但镜像级失败原因必须留
         本地诊断（通道名/分组/原因，脱敏不带 URL 与凭据），
         否则全堵后无从排查。pushLocalDiag 自带打码。 */
      if (state === 'fail' && typeof pushLocalDiag === 'function') {
        try {
          pushLocalDiag('stationpack-pull', src.label, 0,
            '拉取通道失败 group=' + src.group + ' reason=' +
            String(detail || '连接失败').replace(/https?:\/\/\S+/g, '').slice(0, 80), 'WARN');
        } catch (eDiag) { if (typeof diagSwallow === 'function') diagSwallow('20:spPullDiag', eDiag); }
      }
      if (typeof onMirror === 'function') {
        try { onMirror({ label: src.label, group: src.group, state: state, detail: detail || '' }); } catch (e) { if (typeof diagSwallow === 'function') diagSwallow('20:spFetchProg', e); }
      }
    }
    async function tryOne(src, timeoutMs) {
      note(src, 'trying', '连接中');
      var r = await spGithubFetchText(src.url, timeoutMs);
      if (r.status < 200 || r.status >= 300) throw Object.assign(new Error('http'), { status: r.status });
      if (!r.text || r.text.length > 1048576) { formatErr++; throw new Error('size'); }
      var j = spParseJsonSafe(r.text);
      if (!j || j.schemaVersion !== 2 || !Array.isArray(j.items) || !Array.isArray(j.tombstones)) {
        formatErr++; throw new Error('format');
      }
      note(src, 'ok', '已通');
      return { data: j, text: r.text };
    }
    var auth = SP_GITHUB_SOURCES.filter(function (x) { return x.auth; });
    var mirrors = SP_GITHUB_SOURCES.filter(function (x) { return !x.auth; });
    mirrors.forEach(function (src) { note(src, 'wait', '等待'); });
    for (var ai = 0; ai < auth.length; ai++) {
      try { return (await tryOne(auth[ai], 10000)).data; }
      catch (e) { note(auth[ai], 'fail', spMirrorErrText(e, e && e.status)); }
    }
    var byHash = {}, idx = 0, settled = 0;
    return await new Promise(function (resolve, reject) {
      var done = false;
      function launch() {
        while (!done && idx < mirrors.length && (idx - settled) < 4) {
          (function (src) {
            idx++;
            tryOne(src, 12000).then(function (r) {
              if (done) return;
              var h = (typeof spNativeHash === 'function' && spNativeHash(r.text)) || (r.text.length + ':' + r.text);
              byHash[h] = byHash[h] || { groups: {}, data: r.data };
              byHash[h].groups[src.group] = 1;
              if (Object.keys(byHash[h].groups).length >= 2) { done = true; resolve(r.data); }
            }).catch(function (e) {
              note(src, 'fail', spMirrorErrText(e, e && e.status));
            }).then(function () {
              settled++;
              if (done) return;
              if (settled >= mirrors.length) {
                done = true;
                /* 单镜像不采信：hash 与 template 同在索引内自洽可伪造，
                   不是信任根。权威源全堵时须 ≥2 独立镜像组字节一致，
                   否则宁可报全堵用上次已校验缓存。 */
                reject(Object.assign(
                  new Error(formatErr ? '索引格式异常' : '镜像全堵'),
                  { code: formatErr ? 'SP_PULL_FORMAT' : 'SP_PULL_NETWORK' }));
              } else launch();
            });
          })(mirrors[idx]);
        }
      }
      launch();
    });
  }
  var _spGithubPending = null;
  function spGithubSeqOk(data) {
    try {
      var cur = Number(localStorage.getItem('spGithubIndexSeq') || 0);
      var seq = Number(data && data.seq) || 0;
      if (seq && cur && seq < cur) return false; /* 防回滚旧索引，只读不落盘 */
    } catch (e) { if (typeof diagSwallow === 'function') diagSwallow('20:spSeq', e); }
    return true;
  }
  async function spFetchCommunityPacks(confirmed, onProgress) {
    var data, fromCache = false;
    try {
      data = await spFetchGithubIndex(onProgress && onProgress.onMirror);
      if (!spGithubSeqOk(data)) throw new Error('索引版本回退已拒绝');
      /* seq/缓存等条目校验全过后才落盘，防伪造高 seq 锁死真索引 */
    } catch (fetchErr) {
      var cached = null;
      try { cached = spParseJsonSafe(localStorage.getItem('spGithubIndexCache') || ''); }
      catch (e) { if (typeof diagSwallow === 'function') diagSwallow('20:spCache', e); }
      if (!cached || !Array.isArray(cached.items)) {
        /* 失败分类供 UI 区分网络不可达 / 适配（格式）失败，不显示镜像列表 */
        if (fetchErr && !fetchErr.code) {
          fetchErr.code = /格式|回退/.test(String(fetchErr.message || fetchErr))
            ? 'SP_PULL_FORMAT' : 'SP_PULL_NETWORK';
        }
        throw fetchErr;
      }
      data = cached; fromCache = true; /* stale-while-error：用上次已校验索引 */
    }
    var items = data.items || [];
    var tombstones = data.tombstones || [];
    var installed = 0, rejected = 0, removed = 0, skipped = 0, hidden = 0, converted = 0;
    var unadapted = []; var adapted = []; /* 适配了什么：逐站名称+包名 */
    var sts = (typeof stations !== 'undefined' && Array.isArray(stations)) ? stations : [];
    /* 同 id 多条取最高版，其余拒绝计数 */
    var byId = {};
    items.forEach(function (it) {
      var key = String(it.packId || (it.template && it.template.id) || (it.pack && it.pack.id) || '');
      if (!key) { rejected++; return; }
      if (!byId[key] || spVersionCompare(it.version, byId[key].version) > 0) {
        if (byId[key]) rejected++;
        byId[key] = it;
      } else rejected++;
    });
    var itemKeys = Object.keys(byId);
    var bestByStation = {}; /* host -> 最高 rank 候选，每站只装一条 */
    for (var ik = 0; ik < itemKeys.length; ik++) { var key = itemKeys[ik];
      if (onProgress && onProgress.onAdapt) { try { onProgress.onAdapt(ik, itemKeys.length); } catch (e) { if (typeof diagSwallow === 'function') diagSwallow('20:spFetchProg', e); } }
      await new Promise(function (r) { setTimeout(r, 0); });
      var it = byId[key];
      if (it.reviewed !== true || it.status !== 'active' || !spGithubSourceOk(it.sourceRepo)) {
        hidden++; continue; /* 未审/未白名单：不可见不安装不报名称 */
      }
      var itemName = String((it.template && it.template.name) || (it.pack && it.pack.name) || key).replace(/[<>&"'\u0000-\u001f]/g, '').slice(0, 24) || '未命名包';
      var cands = spGithubItemCandidates(it, sts);
      if (!cands) { rejected++; unadapted.push(itemName + '（校验未过）'); continue; }
      cands.forEach(function (c) {
        var cur = bestByStation[c.famKey || c.host];
        if (!cur || c.rank > cur.rank) bestByStation[c.famKey || c.host] = c;
      });
    }
    /* 逐站落地：官方包已生效的站不重复装社区包，报已适配官方；
       其余装最佳候选并自动绑定 auto（装了不绑定不生效是旧坑）。 */
    function spStationSkipPull(st) {
      if (!st) return '';
      if (st.checkinDisabled === true || (typeof isCheckinDisabled === 'function' && isCheckinDisabled(st))) {
        return '已关闭签到，跳过站型包';
      }
      if (st.type === 'apikey' && st.webLogin === false) {
        return '纯密钥直连站（无网页签到），跳过站型包';
      }
      return '';
    }
    var skippedStations = [];
    var boundChanged = false;
    sts.forEach(function (st) {
      var host = spGhStationHost(st);
      var stName = st.name || host;
      var skipWhy = spStationSkipPull(st);
      if (skipWhy) {
        skipped++;
        skippedStations.push({ station: stName, stationId: st.id, reason: skipWhy });
        return;
      }
      var official = spRegistry().installed.filter(function (e) {
        return e.source === 'official' && spHostMatchesDomains(e.pack.match.domains, host);
      })[0];
      if (official) {
        var br0 = spBindStation(st, st.pluginId || 'auto');
        var bound0 = br0.ok; if (bound0) boundChanged = true;
        if (bound0) adapted.push({ station: stName, stationId: st.id, pack: official.pack.name, method: official.pack.checkin.mode, official: true });
        else unadapted.push(stName + (br0.incompatible
          ? '（官方包与当前版本不兼容，未同步设置）' : '（官方包绑定失败，未生效）'));
        return;
      }
      var c = bestByStation[host + '|' + spGhStationSiteTypes(st).slice().sort().join(',')] || bestByStation[host];
      if (!c) return;
      var cur = spRegistry().installed.filter(function (e) {
        return e.pack.id === c.pack.id && e.source === 'community';
      })[0];
      if (cur && spVersionCompare(cur.pack.version, c.pack.version) > 0) {
        skipped++;
        /* Q 复审 P0-4：跳过高版本重同步前先过兼容校验（spBindStation
           内置），不兼容不写标志、不报已适配 */
        var brS = spBindStation(st, st.pluginId || 'auto'); if (brS.ok) boundChanged = true;
        if (brS.ok && st.pluginId) adapted.push({ station: stName, stationId: st.id, pack: cur.pack.name, method: c.method });
        else unadapted.push(stName + (brS.incompatible
          ? '（已装更高版与当前版本不兼容，未同步设置）' : '（已装未绑定，未生效）'));
        return;
      }
      var r = spCommunityInstall(c.pack, c.listedHash);
      if (r.ok) {
        installed++; converted++;
        var br = spBindStation(st, st.pluginId || 'auto');
        var boundOk = br.ok; if (boundOk) boundChanged = true;
        if (boundOk) adapted.push({ station: stName, stationId: st.id, pack: c.pack.name, method: c.method, unverified: c.rank <= 25 });
        else unadapted.push(stName + '（已安装未生效：绑定被覆盖或失败）');
      } else { rejected++; unadapted.push(stName + '（' + c.itemName + '安装失败）'); }
    });
    if (boundChanged && typeof saveStations === 'function') { try { saveStations(); } catch (e) { if (typeof diagSwallow === 'function') diagSwallow('20:spBindSave', e); } }
    if (!fromCache) { /* 缓存可更新，seq 只在全校验过后落盘防伪造锁死 */
      try {
        var seqN = Number(data.seq) || 0;
        if (seqN && rejected === 0) localStorage.setItem('spGithubIndexSeq', String(seqN));
        localStorage.setItem('spGithubIndexCache', JSON.stringify(data));
      } catch (e) { if (typeof diagSwallow === 'function') diagSwallow('20:spCache', e); }
    }
    tombstones.forEach(function (t) {
      spRegistry().installed.filter(function (e) {
        return spTombstoneApplies(e, t) ||
          (e.source === 'community' && t.packId && e.pack.id.indexOf(t.packId + '-') === 0 &&
           t.version && spVersionCompare(t.version, e.pack.version) >= 0);
      }).forEach(function (entry) {
        if (spUninstallPack(entry.pack.id)) removed++;
      });
    });
    if ((rejected || unadapted.length) && typeof pushLocalDiag === 'function') {
      try {
        pushLocalDiag('stationpack-pull', '适配汇总', 0,
          '拉取适配失败汇总 rejected=' + rejected + ' skipped=' + skipped +
          ' unadapted=' + unadapted.join('、').slice(0, 200), 'WARN');
      } catch (eDiag2) { if (typeof diagSwallow === 'function') diagSwallow('20:spAdaptDiag', eDiag2); }
    }
    return { ok: true, listed: Object.keys(byId).length - hidden, installed: installed,
             rejected: rejected, removed: removed, skipped: skipped, skippedStations: skippedStations,
             hidden: hidden, converted: converted, unadapted: unadapted, adapted: adapted,
             fromCache: fromCache, stations: sts.map(function (x) { return x.name || spGhStationHost(x); }), stationIds: sts.map(function (x) { return x.id; }) };
  }
  var _spFetchBusy = false;
  var _spFetchProg = null;
  function spFetchProgRender() {
    if (!_spFetchProg) return;
    var pct = document.getElementById('spFetchProgPct');
    var fill = document.getElementById('spFetchProgFill');
    var label = document.getElementById('spFetchProgLabel');
    var list = document.getElementById('spFetchList');
    if (pct) pct.textContent = Math.round(_spFetchProg.pct) + '%';
    if (fill && fill.style) fill.style.transform = 'scaleX(' + Math.max(0.02, _spFetchProg.pct / 100) + ')';
    if (fill && fill.classList) { fill.classList.toggle('active', _spFetchBusy); fill.classList.toggle('done', !_spFetchBusy && _spFetchProg.pct >= 100); }
    if (label) label.textContent = _spFetchProg.label;
    if (!list) return;
    /* 用户定：不显示连通镜像通道列表，只看进度与逐站适配结果 */
    var guideEl = document.getElementById('spFetchGuideBox');
    if (guideEl) {
      if (!_spFetchBusy && _spFetchProg.failed) {
        guideEl.className = 'sp-guide-box warn';
        guideEl.innerHTML =
          '<div class="sp-guide-title">拉取未成功 · 排查与替代方案</div>' +
          '<div class="sp-guide-text">· 若提示网络不可达：请检查代理设置，或确认 GitHub 仓库 main 分支已推送 station-packs/index.json。\n' +
          '· 不影响日常使用：内置通用引擎与 4 个官方包仍正常工作，也可直接用「自定义签到」手动可视化定位按钮（优先级高于站型包）。</div>' +
          '<div class="sp-guide-ops">' +
            '<button type="button" class="disp-reset-btn" onclick="spGuideOpenCkHub()">去自定义签到</button>' +
            '<button type="button" class="disp-reset-btn" onclick="spGuideOpenPackMgr()">管理/导入本地包</button>' +
          '</div>';
      } else {
        guideEl.className = 'sp-guide-box';
        guideEl.innerHTML =
          '<div class="sp-guide-title">使用范围与引导</div>' +
          '<div class="sp-guide-text">· 适用：热适配 AnyRouter / One API / DoneHub / Veloera / claim 等接口与官方包，免重装更新。\n' +
          '· 边界：社区包仅前台签到生效，后台定时与常规 New API 站仍走内置引擎。\n' +
          '· 兜底：标「建议定位」或「未适配」的站点，点右侧按钮可视化定位一次即可永久生效（不会被拉包覆盖）。</div>';
      }
    }
    var html = '';
    if (_spFetchProg.stations.length) {
      var okCnt = _spFetchProg.stations.filter(function (x) { return !!x.ok; }).length;
      html += '<div class="ck-row head"><span class="ck-name">逐站适配结果（已成功适配 ' + okCnt + ' / ' + _spFetchProg.stations.length + ' 站 · 社区包仅前台生效，后台定时走内置引擎）</span></div>' +
        _spFetchProg.stations.map(function (r) {
          var rowCls = r.ok ? (r.unverified ? 'ck-row sub' : 'ck-row sub st-ok') : 'ck-row sub';
          var stCls = r.ok ? (r.unverified ? 'ck-st warn' : 'ck-st ok') : 'ck-st';
          var actBtn = r.stationId
            ? ('<button type="button" class="sp-row-act" onclick="spOpenStationCkCfg(' + spJsArg(r.stationId) + ')">' +
                (r.ok && !r.unverified ? '去测触发' : '定位按钮') + '</button>')
            : '';
          return '<div class="' + rowCls + '"><span class="ck-name">' + esc(r.ok ? (r.unverified ? '⚠ ' : '✓ ') : '· ') +
            esc(r.station) + '</span><span class="sp-row-right"><span class="' + stCls + '">' + esc(r.detail) + '</span>' + actBtn + '</span></div>';
        }).join('');
    } else if (!_spFetchBusy && _spFetchProg.failed) {
      html += '<div class="ck-row sub st-err"><span class="ck-name">未获取到站型索引</span><span class="ck-st err">可使用自定义签到或重试</span></div>';
    } else if (!_spFetchBusy) {
      html += '<div class="ck-row sub"><span class="ck-name">当前无待适配站点或暂无已审核包</span><span class="ck-st">内置引擎正常生效</span></div>';
    } else {
      html += '<div class="ck-row sub st-doing"><span class="ck-name">正在比对站型规则…</span><span class="ck-st warn"><i class="mini-spin"></i>适配中</span></div>';
    }
    list.innerHTML = html;
  }
  function openSpFetchOverlay() {
    var ov = document.getElementById('spFetchOverlay');
    if (ov && ov.classList) ov.classList.add('open');
    if (typeof layerPush === 'function') { try { layerPush('spFetch'); } catch (e) { if (typeof diagSwallow === 'function') diagSwallow('20:spFetchProg', e); } }
    if (ov && typeof staggerModalRows === 'function') { try { staggerModalRows(ov, '.ck-row'); } catch (e) { if (typeof diagSwallow === 'function') diagSwallow('20:spFetchProg', e); } }
    spFetchProgRender();
  }
  function closeSpFetchOverlay() {
    var ov = document.getElementById('spFetchOverlay');
    if (ov && ov.classList) ov.classList.remove('open');
    if (typeof layerPop === 'function') { try { layerPop('spFetch'); } catch (e) { if (typeof diagSwallow === 'function') diagSwallow('20:spFetchProg', e); } }
  }
  function spFetchCommunityPacksUi() {
    if (_spFetchBusy) { openSpFetchOverlay(); return; } /* 拉取中再点只看进度 */
    _spFetchBusy = true;
    _spFetchProg = { pct: 2, label: '正在拉取 GitHub 索引…',
      mirrors: SP_GITHUB_SOURCES.map(function (x) {
        return { label: x.label, group: x.group, state: 'wait', detail: '等待' };
      }), stations: [] };
    openSpFetchOverlay(); /* 弹二级窗口看进度（用户定） */
    var btn = document.getElementById('spFetchBtn');
    if (btn) { btn.disabled = true; btn.textContent = '拉取中…'; }
    spImportMsg('正在拉取 GitHub 社区站型包…');
    var mirrorDone = 0;
    function done(text, okFlag) {
      _spFetchBusy = false;
      _spFetchProg.pct = 100;
      _spFetchProg.label = text;
      var btnDone = document.getElementById('spFetchBtn');
      if (btnDone) { btnDone.disabled = false; btnDone.textContent = '拉取社区站型包'; }
      spFetchProgRender();
      spRenderPackSettings();
      if (typeof renderAll === 'function') { try { renderAll(); } catch (e) { if (typeof diagSwallow === 'function') diagSwallow('20:spFetchRenderAll', e); } }
      spImportMsg(text);
    }
    spFetchCommunityPacks(true, {
      onMirror: function (m) {
        var row = _spFetchProg.mirrors.filter(function (x) { return x.label === m.label; })[0];
        if (row) { row.state = m.state; row.detail = m.detail; }
        if (m.state === 'ok' || m.state === 'fail') mirrorDone++;
        _spFetchProg.pct = m.state === 'ok' ? 55 : Math.min(50, 5 + mirrorDone / SP_GITHUB_SOURCES.length * 45);
        _spFetchProg.label = m.state === 'ok' ? '已拉取索引，逐站适配中…' : '正在拉取 GitHub 索引…';
        spFetchProgRender();
      },
      onAdapt: function (doneN, totalN) {
        _spFetchProg.pct = 55 + (totalN ? doneN / totalN * 40 : 40);
        _spFetchProg.label = '逐站适配中 ' + doneN + '/' + totalN;
        spFetchProgRender();
      }
    }).then(function (r) {
      _spGithubPending = null;
      var adaptedStations = {};
      (r.adapted || []).forEach(function (a) { adaptedStations[a.stationId || a.station] = a; });
      var skippedMap = {};
      (r.skippedStations || []).forEach(function (sk) { skippedMap[sk.stationId || sk.station] = sk; });
      _spFetchProg.failed = false;
      _spFetchProg.stations = (r.stations || []).map(function (name, si) {
        var stId = (r.stationIds || [])[si] || '';
        var sk = skippedMap[stId || name];
        if (sk) return { station: name, stationId: '', ok: false, unverified: false, skipped: true, detail: sk.reason };
        var a = adaptedStations[stId || name];
        if (!a) return { station: name, stationId: stId, ok: false, unverified: false, detail: '未适配（走内置引擎或点右侧定位）' };
        var dTxt = a.official
          ? ('官方已适配：' + a.pack)
          : (a.unverified ? ('仅兜底入口(建议定位)：' + a.pack) : ('已适配(仅前台)：' + a.pack));
        return { station: name, stationId: stId, ok: true, unverified: !!a.unverified, detail: dTxt };
      });
      (r.unadapted || []).forEach(function (u) {
        _spFetchProg.stations.push({ station: u, ok: false, detail: '不能适配' });
      });
      if (!r.ok) { done('拉取失败，可再点重试'); return; }
      if (!r.listed && !r.removed) { done('GitHub 站型包：暂无已审核包，拉取已完成'); return; }
      if (!r.listed && r.removed) { done('GitHub 站型包：无新增，已移除 ' + r.removed + ' 个已下架包'); return; }
      var unadaptedStations = (r.stations || []).filter(function (n, si) {
        var k = (r.stationIds || [])[si] || n;
        return !adaptedStations[k] && !skippedMap[k];
      });
      done('GitHub 站型包：' + (r.fromCache ? '网络异常已用上次索引，' : '') + '自动适配安装/更新 ' + r.installed + ' 个' +
        (unadaptedStations.length ? '；不能适配：' + unadaptedStations.join('、') : '') +
        (r.unadapted && r.unadapted.length ? '；' + r.unadapted.join('、') : '') +
        (r.removed ? '；下架卸载 ' + r.removed + ' 个' : ''));
    }).catch(function (e) {
      _spGithubPending = null;
      /* Q 复审 P0-3：UI 只区分网络不可达 / 适配（格式）失败，
         镜像级原因只进本地诊断，不显示镜像列表 */
      _spFetchProg.failed = true;
      var isFormat = (e && e.code === 'SP_PULL_FORMAT') ||
        /格式异常|版本回退/.test(String((e && e.message) || e));
      done(isFormat
        ? '拉取失败：索引格式异常（适配失败），等更新'
        : '拉取失败：网络不可达，可再点重试');
    });
  }
  function spOpenStationCkCfg(stationId) {
    closeSpFetchOverlay();
    if (stationId && typeof openCkCfg === 'function') {
      openCkCfg(stationId);
    } else if (typeof openCkHub === 'function') {
      openCkHub();
    }
  }
  function spGuideOpenCkHub() {
    closeSpFetchOverlay();
    if (typeof openCkHub === 'function') openCkHub();
  }
  function spGuideOpenPackMgr() {
    closeSpFetchOverlay();
    if (typeof openPrefSheet === 'function') {
      openPrefSheet();
      setTimeout(function () {
        var el = document.getElementById('stationPackSettings');
        if (el && typeof el.scrollIntoView === 'function') {
          try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) { void _; }
        }
      }, 120);
    }
  }
  function spResetPackHealthUi(stationId, packId) {
    var st = (typeof stations !== 'undefined' ? stations : []).filter(function (s) { return s && s.id === stationId; })[0];
    if (!st || !packId) return;
    spResetPackHealth(packId, st);
    spRenderPackSettings();
    if (typeof tipMsg === 'function') tipMsg('已重置站型包失效状态，可重新试跑验证');
  }
  function spRollbackPackUi(packId) {
    var r = spRollbackPack(packId);
    if (r && r.ok) {
      spImportMsg('已回退站型包：' + r.pack.name + ' v' + r.pack.version);
      spRenderPackSettings();
      if (typeof syncOverviewInPlace === 'function') syncOverviewInPlace(true);
      if (typeof syncToolsBodyInPlace === 'function') syncToolsBodyInPlace();
      if (typeof current === 'number' && current > 0 && stations[current - 1] && typeof syncDetailInPlace === 'function') syncDetailInPlace(stations[current - 1].id);
    } else {
      spImportMsg('回退失败：' + ((r && r.errors && r.errors.join('；')) || '无可用历史版本'));
    }
  }
  function spUninstallPackUi(packId) {
    if (spUninstallPack(packId)) {
      if (typeof tipMsg === 'function') tipMsg('站型包已卸载');
      spRenderPackSettings();
      spImportMsg(''); /* 无关操作清旧结果文案防串台 */
    }
  }
  function spBindPackUi(stationId, packId) {
    var st = (typeof stations !== 'undefined' ? stations : []).filter(function (s) { return s.id === stationId; })[0];
    if (!st) return;
    var r = spBindStation(st, packId || null);
    if (!r.ok) { if (typeof tipMsg === 'function') tipMsg(r.errors.join('；')); }
    else if (typeof saveStations === 'function') saveStations();
    spRenderPackSettings();
    spImportMsg('');
  }
