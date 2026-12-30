'use strict';
// Automatic station verification: liveness, New API / Sub2API fingerprinting,
// /v1/models presence, duplicate + keyword screening. Produces a report and a
// verdict (pass | needs_human | fail). Pass auto-lists (handlers, user
// decision 2026-12-22); fail/needs_human go to the human queue, with
// Muse patrolling listed content for takedown.
const { safeGet } = require('./safeFetch');
const keywords = require('./keywords');
const { stripHtml, stationKey, sameSiteDomain, isMultiTenantHost } = require('./util');
const { hasSecretText } = require('./validate');
const { findProfanity } = require('./profanity');
// Station-controlled strings (system_name/site_name) end up in the public
// list unreviewed; screen them like a submission: secret shapes, profanity
// and phishing/scam block-words all drop the name (never republish).
function cleanSystemName(v) {
  const s = stripHtml(String(v || '')).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
  if (!s) return '';
  if (hasSecretText(s) || findProfanity(s) || keywords.scan(s).blockHits.length) return '';
  return s;
}
function portOf(urlStr) {
  try { const u = new URL(urlStr); return u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80); }
  catch (e) { return 443; }
}
// Redirect-final recheck: the submitted URL answering is not enough — where
// it lands is what users will open. Cross-domain landing, https->http
// downgrade, or landing on a non-standard port all block auto-pass.
function redirectIssue(submittedUrl, finalUrl) {
  if (!finalUrl || finalUrl === submittedUrl) return '';
  let a; let b;
  try { a = new URL(submittedUrl); b = new URL(finalUrl); } catch (e) { return '重定向终点不合法'; }
  if (a.protocol === 'https:' && b.protocol !== 'https:') return '重定向降级到 http';
  if (!sameSiteDomain(finalUrl, submittedUrl)) return '重定向到异域 ' + b.hostname;
  if (portOf(finalUrl) !== 443 && portOf(submittedUrl) === 443) return '重定向到非标准端口 ' + portOf(finalUrl);
  return '';
}

function tryJson(text) { try { return JSON.parse(text); } catch (e) { return null; } }
// A homepage <title> only counts as official name when it is a real name,
// not a panel/login placeholder.
const GENERIC_TITLES = new Set(['new api', 'newapi', 'sub2api', 'login', 'home', 'index',
  '登录', '注册', '首页', 'welcome', 'dashboard', '控制台']);
function oauthMethods(data) {
  if (!data || typeof data !== 'object') return [];
  const known = [['github_oauth', 'github'], ['github_oauth_enabled', 'github'],
    ['linuxdo_oauth', 'linuxdo'], ['linuxdo_oauth_enabled', 'linuxdo'],
    ['google_oauth', 'google'], ['google_oauth_enabled', 'google'],
    ['oidc_enabled', 'oidc'], ['wechat_login', 'wechat'], ['wechat_oauth', 'wechat'],
    ['telegram_oauth', 'telegram'], ['passkey_login', 'passkey'], ['discord_oauth', 'discord']];
  const out = [];
  for (const [k, label] of known) if (data[k] && !out.includes(label)) out.push(label);
  for (const k of Object.keys(data)) {
    if (/oauth/i.test(k) && data[k] === true && !out.length) out.push('oauth');
  }
  return out;
}
// C06: registration state from the station's own public config.
// open = general registration explicitly on; oauth_only = general off but
// OAuth sign-up exists (明示并转人工, never auto); closed = off, no OAuth;
// unknown = no explicit signal.
function registerStateOf(data) {
  if (!data || typeof data !== 'object') return null;
  const flag = 'register_enabled' in data ? data.register_enabled
    : 'registration_enabled' in data ? data.registration_enabled
    : 'registerEnabled' in data ? data.registerEnabled : undefined;
  const methods = oauthMethods(data);
  if (flag === true) return { state: 'open', methods: ['email'].concat(methods) };
  if (flag === false) return methods.length
    ? { state: 'oauth_only', methods } : { state: 'closed', methods: [] };
  return null;
}
// Probe errors are internal codes; reports/user copy must be Chinese, never
// raw English codes/stacks (真机曾把云函数英文超时原文露给用户)。
function probeErrText(e) {
  const m = String((e && e.message) || e || '');
  if (/probe_timeout|timeout/i.test(m)) return '探测超时';
  if (/dns_failed/i.test(m)) return '域名解析失败';
  if (/private|not_allowed/i.test(m)) return '目标地址不允许探测';
  if (/too_many_redirects/i.test(m)) return '重定向次数过多';
  if (/invalid_url/i.test(m)) return '链接不合法';
  return '探测失败';
}
// One shared deadline for the whole verification: the deployed function
// timeout is 3s, so a single 6s probe (let alone 5 serial probes) used to
// kill submitStation mid-verify AFTER the row was stored, and the client
// reported 投稿失败 for a submission that had actually landed. Probes now
// run in parallel inside budgetMs; anything unfinished degrades to
// needs_human instead of blowing the function deadline.
function makeProbe(d) {
  const budgetMs = d.budgetMs > 0 ? d.budgetMs : 1200;
  const deadline = Date.now() + budgetMs;
  let timedOut = false;
  async function probe(url) {
    const remaining = deadline - Date.now();
    if (remaining <= 30) { timedOut = true; throw new Error('probe_timeout'); }
    try {
      return await safeGet(url, {
        fetchImpl: d.fetchImpl, skipDnsCheck: !!d.skipDnsCheck, timeoutMs: remaining,
      });
    } catch (e) {
      if (/probe_timeout|timeout/i.test(String((e && e.message) || e))) timedOut = true;
      throw e;
    }
  }
  return { probe, timedOut: () => timedOut, remaining: () => deadline - Date.now() };
}
const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));
function joinUrl(base, path) { return base.replace(/\/+$/, '') + path; }

// Fingerprint heuristics (scored, not single-signal):
//  New API:  GET /api/status -> {success:true,data:{system_name,...}}
//            GET /api/notice -> {success:true,data:"..."}
//  Sub2API:  GET /api/v1/settings/public -> {code:0,data:{site_name,...}}
//            GET /api/v1/auth/me (no auth) -> 401 {code,message}
//            GET /health -> {status:"ok"} (weak, shared by many Go services)
async function verifyStation(input, deps) {
  const d = deps || {};
  const { probe, timedOut, remaining } = makeProbe(d);
  const url = input.url;
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: String(detail || '').slice(0, 300) });
  let score = 0;
  let detectedType = 'unknown';
  let typeConfidence = 0;
  let homepageText = '';
  const nonStandardPort = !!input.nonStandardPort || portOf(url) !== 443;
  let homeRedirect = '';

  // All primary probes in parallel inside one budget (was up to 6 serial
  // 6s probes = guaranteed 3s function timeout on a slow station).
  const dupPromise = d.findDuplicate
    ? settle(Promise.resolve().then(() => d.findDuplicate(stationKey(url))))
    : Promise.resolve({ ok: true, v: null });
  const [homeR, statusR, settingsR, modelsR, inviteR, publicSiteR] = await Promise.all([
    settle(probe(url)),
    settle(probe(joinUrl(url, '/api/status'))),
    settle(probe(joinUrl(url, '/api/v1/settings/public'))),
    settle(probe(joinUrl(url, '/v1/models'))),
    input.inviteUrl ? settle(probe(input.inviteUrl)) : Promise.resolve(null),
    // 自研生图站等非 New/Sub2 面板（如 mengmaai）官方名在 /api/public/site
    settle(probe(joinUrl(url, '/api/public/site'))),
  ]);

  // C15: any truncated primary probe =判型依据不完整, never auto-pass.
  const truncated = [homeR, statusR, settingsR, modelsR, inviteR, publicSiteR]
    .some((r) => r && r.ok && r.v && r.v.truncated);
  if (truncated) add('response_truncated', false, '探测响应超限截断，判型依据不完整');

  // 1) Liveness + homepage
  let home = null;
  if (homeR.ok) {
    home = homeR.v;
    add('alive', home.status >= 200 && home.status < 400, 'HTTP ' + home.status);
    if (home.status >= 200 && home.status < 400) score += 20;
    homeRedirect = redirectIssue(url, home.finalUrl);
    add('redirect_final_same_site', !homeRedirect, homeRedirect || (home.finalUrl || url));
    if (homeRedirect) score = Math.min(score, 40);
    homepageText = stripHtml(home.text).slice(0, 4000);
  } else {
    add('alive', false, probeErrText(homeR.e));
  }
  if (!home) {
    const earlyInviteMatch = input.inviteUrl ? (sameSiteDomain(input.inviteUrl, url) && portOf(input.inviteUrl) === 443) : null;
    const earlyReasons = [timedOut()
      ? '自动核验超时（站点响应慢），已转人工复核，投稿已收到'
      : '站点当前探测不到（可能临时宕机/拦截机房 IP），转人工复核，不直接拒绝'];
    if (nonStandardPort) earlyReasons.push('非标准端口（' + portOf(url) + '），不真连接探测，须人工确认');
    if (truncated) earlyReasons.push('探测响应超限截断，判型依据不完整，须人工确认');
    return finish({ checks, score, detectedType, typeConfidence, verdict: 'needs_human',
      inviteDomainMatch: earlyInviteMatch, verifyTimedOut: timedOut(), truncated,
      registerEnabled: null, registerState: 'unknown', registerMethods: [], systemName: '',
      reasons: earlyReasons });
  }

  // 2) Type fingerprinting (enforce same-site redirect check on API probes to prevent
  // cross-domain impersonation where an attacker redirects /api/status or /v1/models
  // to a legitimate station).
  let newapiScore = 0; let sub2Score = 0; let systemName = ''; let systemNameFromTitleOnly = false;
  let statusData = null; let settingsData = null;
  let registerInfo = null; // C06 {state, methods} from public config
  let apiRedirectIssue = '';
  const checkApiRedir = (r, label) => {
    if (!r || !r.ok || !r.v || !r.v.finalUrl) return false;
    const iss = redirectIssue(url, r.v.finalUrl);
    if (iss) {
      if (!apiRedirectIssue) apiRedirectIssue = label + ' ' + iss;
      add(label + '_redirect_same_site', false, iss);
      return true;
    }
    return false;
  };
  if (statusR.ok && !checkApiRedir(statusR, 'newapi_status')) {
    const stOkHttp = statusR.v.status >= 200 && statusR.v.status < 300;
    const j = stOkHttp ? tryJson(statusR.v.text) : null;
    if (j && j.success === true && j.data && typeof j.data === 'object') {
      newapiScore += 50;
      statusData = j.data;
      systemName = cleanSystemName(j.data.system_name);
      registerInfo = registerStateOf(j.data) || registerInfo;
      add('newapi_status', true, 'system_name=' + (systemName || '(空)'));
    } else add('newapi_status', false, 'HTTP ' + statusR.v.status);
  } else add('newapi_status', false, probeErrText(statusR.e));
  if (settingsR.ok && !checkApiRedir(settingsR, 'sub2api_settings')) {
    const setOkHttp = settingsR.v.status >= 200 && settingsR.v.status < 300;
    const j = setOkHttp ? tryJson(settingsR.v.text) : null;
    if (j && (j.code === 0 || j.code === 200) && j.data && typeof j.data === 'object' &&
        ('site_name' in j.data || 'registration_enabled' in j.data || 'version' in j.data)) {
      sub2Score += 50;
      settingsData = j.data;
      systemName = systemName || cleanSystemName(j.data.site_name);
      registerInfo = registerStateOf(j.data) || registerInfo;
      add('sub2api_public_settings', true, 'site_name=' + (cleanSystemName(j.data.site_name) || '(空)'));
    } else add('sub2api_public_settings', false, 'HTTP ' + settingsR.v.status);
  } else add('sub2api_public_settings', false, probeErrText(settingsR.e));
  add('register_open', !!(registerInfo && registerInfo.state === 'open'),
    !registerInfo ? '注册开放状态未明示'
    : registerInfo.state === 'open' ? '开放注册（' + registerInfo.methods.join('/') + '）'
    : registerInfo.state === 'oauth_only' ? '仅 OAuth 注册（' + registerInfo.methods.join('/') + '），无邮箱注册'
    : '站点接口显示未开放注册');
  if (newapiScore === 0 && sub2Score === 0 && remaining() > 150) {
    const [noticeR, meR] = await Promise.all([
      settle(probe(joinUrl(url, '/api/notice'))),
      settle(probe(joinUrl(url, '/api/v1/auth/me'))),
    ]);
    if (noticeR.ok) {
      const j = tryJson(noticeR.v.text);
      if (j && j.success === true && typeof j.data === 'string') { newapiScore += 25; add('newapi_notice', true, ''); }
    }
    if (meR.ok) {
      const j = tryJson(meR.v.text);
      if (meR.v.status === 401 && j && 'code' in j && 'message' in j) { sub2Score += 25; add('sub2api_auth_me_401', true, ''); }
    }
  }
  if (!systemName && publicSiteR && publicSiteR.ok && !checkApiRedir(publicSiteR, 'public_site')) {
    const j = tryJson(publicSiteR.v.text);
    const d = j && (j.data && typeof j.data === 'object' ? j.data : j);
    if (d && typeof d === 'object') {
      systemName = cleanSystemName(d.site_name || d.system_name || d.name || d.title);
      if (systemName) add('public_site_name', true, 'name=' + systemName);
      if (!registerInfo) registerInfo = registerStateOf(d);
    }
  }
  if (!systemName && home && home.text) {
    const tm = String(home.text).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (tm) {
      const t = cleanSystemName(tm[1]);
      if (t && !GENERIC_TITLES.has(t.toLowerCase())) { systemName = t; systemNameFromTitleOnly = true; add('homepage_title', true, 'title=' + systemName); }
    }
  }
  if (newapiScore > sub2Score && newapiScore >= 25) { detectedType = 'newapi'; typeConfidence = newapiScore; }
  else if (sub2Score > newapiScore && sub2Score >= 25) { detectedType = 'sub2api'; typeConfidence = sub2Score; }
  add('type_detected', detectedType !== 'unknown', detectedType + ' confidence=' + typeConfidence);
  if (typeConfidence >= 50) score += 30; else if (typeConfidence >= 25) score += 15;
  const typeMismatch = !!(input.type && input.type !== 'unknown' && detectedType !== 'unknown' && input.type !== detectedType);
  if (typeMismatch) {
    add('type_matches_submission', false, '投稿填 ' + input.type + '，探测为 ' + detectedType);
  }
  // C18 强信号一致性（不改自动通过模式，只把临界/矛盾样本转人工）：
  // 双强指纹并存=伪造或反代拼凑；真面板公开配置字段丰富，极简伪造
  // 配置（只有名字+注册开关）字段贫瘠，两者都不自动通过。
  const dualStrongFingerprint = newapiScore >= 50 && sub2Score >= 50;
  const NEWAPI_KNOWN = ['system_name', 'register_enabled', 'email_verification', 'github_oauth',
    'linuxdo_oauth', 'turnstile_check', 'version', 'server_address', 'quota_per_unit',
    'display_in_currency', 'price', 'start_time', 'setup', 'logo', 'footer_html'];
  const SUB2_KNOWN = ['site_name', 'registration_enabled', 'version', 'email_verify_enabled',
    'github_oauth_enabled', 'linuxdo_oauth_enabled', 'turnstile_enabled', 'api_base_url',
    'site_subtitle', 'site_logo', 'invite_code_enabled', 'password_reset_enabled'];
  const richnessOf = (data, known) => (data ? known.filter((k) => k in data).length : 0);
  const configFieldRichness = detectedType === 'newapi' ? richnessOf(statusData, NEWAPI_KNOWN)
    : detectedType === 'sub2api' ? richnessOf(settingsData, SUB2_KNOWN) : 0;
  const configRichEnough = configFieldRichness >= 4;
  add('fingerprint_consistency', !dualStrongFingerprint && configRichEnough,
    dualStrongFingerprint ? 'NewAPI 与 Sub2API 双强指纹并存'
      : '公开配置已知字段 ' + configFieldRichness + ' 个');

  if (apiRedirectIssue && !homeRedirect) {
    homeRedirect = apiRedirectIssue;
    score = Math.min(score, 40);
  }
  // 3) /v1/models presence (probed in parallel above; no key sent, ever)
  let modelsOk = false; let modelCount = null;
  if (modelsR.ok && !checkApiRedir(modelsR, 'models')) {
    const r = modelsR.v;
    const j = tryJson(r.text);
    // 空模型数组不算强信号：伪造站最容易回 {"data":[]}。
    if (r.status === 200 && j && Array.isArray(j.data) && j.data.length > 0) { modelsOk = true; modelCount = j.data.length; }
    else if ((r.status === 401 || r.status === 403) && j && (j.error || j.message || j.code !== undefined)) modelsOk = true;
    add('models_endpoint', modelsOk, 'HTTP ' + r.status + (modelCount != null ? ' models=' + modelCount : ''));
  } else add('models_endpoint', false, probeErrText(modelsR.e));
  if (modelsOk) score += 30;

  // 4) Keyword screen on name + homepage
  const officialName = systemName;
  const kw = keywords.scan([input.name || '', officialName || '', input.note || '', input.remark || '', input.inviteUrl || '', url, homepageText].join(' '));
  add('keyword_block', kw.blockHits.length === 0, kw.blockHits.join(','));
  add('keyword_flag', kw.flagHits.length === 0, kw.flagHits.join(','));
  if (kw.blockHits.length) score = 0;
  else if (kw.flagHits.length) score = Math.min(score, 40);
  else score += 20;

  // 5) Duplicate (caller supplies lookup so this stays pure/testable; fail-closed on lookup error)
  const dupR = await dupPromise;
  const dupCheckFailed = !dupR.ok;
  const duplicateOf = dupR.ok ? dupR.v : null;
  add('not_duplicate', !dupCheckFailed && !duplicateOf,
    dupCheckFailed ? '重复检查异常，须人工确认' : (duplicateOf ? '与已收录/待审站点重复' : ''));

  // 6) Invite link domain must match the station's registrable domain.
  //    Mismatch is not an instant reject (a few stations host invites on a
  //    sister domain) but it can never pass automatically or via Muse:
  //    it is forced to human review to stop phishing redirects.
  let inviteDomainMatch = null;
  let inviteRedirect = '';
  let inviteDead = false;
  let inviteLoginOnly = false; // C06 invite lands on login, not register
  let inviteReferralStripped = false;
  let inviteRegisterEvidence = false;
  if (input.inviteUrl) {
    inviteDomainMatch = sameSiteDomain(input.inviteUrl, url) &&
      portOf(input.inviteUrl) === 443;
    add('invite_domain_match', inviteDomainMatch,
      inviteDomainMatch ? '邀请链接与站点同主域'
        : (portOf(input.inviteUrl) !== 443 ? '邀请链接为非标准端口' : '邀请链接域名与站点不一致'));
    if (!inviteDomainMatch) score = Math.min(score, 40);
    // Invite landing was probed in parallel above: a same-domain invite
    // that 302s elsewhere is the phishing shape the domain check misses.
    if (inviteR && inviteR.ok) {
      const inv = inviteR.v;
      inviteRedirect = redirectIssue(input.inviteUrl, inv.finalUrl) ||
        (sameSiteDomain(inv.finalUrl, url) ? '' : '邀请链接重定向到异域 ' + new URL(inv.finalUrl).hostname);
      add('invite_redirect_final', !inviteRedirect, inviteRedirect || inv.finalUrl);
      if (inviteRedirect) { inviteDomainMatch = false; score = Math.min(score, 40); }
      // C37: 403/500 (and 401/429/5xx) are失效证据, never auto-pass —
      // the old code only treated 404/410 as dead, so a walled/broken
      // invite link sailed through on domain match alone.
      if (inv.status >= 400) {
        inviteDead = true;
        add('invite_alive', false, 'HTTP ' + inv.status);
      } else {
        add('invite_alive', true, 'HTTP ' + inv.status);
        let finalPath = ''; let finalHash = '';
        try { const fu = new URL(inv.finalUrl || input.inviteUrl); finalPath = fu.pathname.toLowerCase(); finalHash = fu.hash.toLowerCase(); } catch (e) { /* ignore */ }
        const invText = stripHtml(inv.text || '').slice(0, 2000);
        const loginLandingOnly = /\/login(\/|$)/.test(finalPath) || /^#\/?login(\/|$|\?)/.test(finalHash);
        const registerLanding = /\/register(\/|$)/.test(finalPath) || /^#\/?register(\/|$|\?)/.test(finalHash);
        if (loginLandingOnly && !registerLanding) {
          inviteLoginOnly = true;
          add('invite_register_page', false, '邀请链接落登录页，不是注册页（登录页上的注册字样不算落注册页）');
        } else if (registerLanding || (/注册|register|sign up/i.test(invText) && /type=["']password["']|password|密码/i.test(inv.text || ''))) {
          inviteRegisterEvidence = true;
          add('invite_register_page', true, '邀请链接落注册页');
        }
        // aff/referral params must survive the redirect verbatim.
        try {
          const submitted = new URL(input.inviteUrl);
          const landed = new URL(inv.finalUrl || input.inviteUrl);
          const referralKeys = ['aff', 'invite_code', 'inviteCode', 'code', 'ref', 'invite', 'referral'];
          const landedParams = new URLSearchParams(landed.search);
          const landedHashParams = new URLSearchParams(String(landed.hash || '').replace(/^#\/?[^?]*\??/, ''));
          for (const k of referralKeys) {
            const want = submitted.searchParams.get(k);
            if (want == null) continue;
            const got = landedParams.get(k) != null ? landedParams.get(k) : landedHashParams.get(k);
            if (got !== want) {
              inviteReferralStripped = true;
              add('invite_referral_preserved', false, '邀请参数 ' + k + ' 跳转后丢失/改变');
            }
          }
        } catch (eAff) { /* parse already validated */ }
      }
    } else if (inviteR) {
      inviteDead = true;
      add('invite_alive', false, probeErrText(inviteR.e));
    }
  }

  const finalRegisterState = registerInfo ? registerInfo.state : 'unknown';
  const finalRegisterMethods = registerInfo ? registerInfo.methods : [];
  // Explicit oauth_only/closed is not overridden by an invite landing
  // page (it may hold only OAuth buttons); invite evidence only fills
  // an unknown register state.
  const registerOpenEvidence = finalRegisterState === 'open' ||
    (finalRegisterState === 'unknown' && inviteRegisterEvidence);
  const reasons = [];
  let verdict;
  if (kw.blockHits.length) { verdict = 'fail'; reasons.push('命中钓鱼/广告拦截词: ' + kw.blockHits.join('、')); }
  else if (duplicateOf) { verdict = 'fail'; reasons.push('与已收录/待审站点重复'); }
  // C18: fingerprint is forgeable by whoever controls the domain, so
  // auto-pass demands the full set of server-verifiable signals together:
  // strong type fingerprint (>=50, not a lone notice/auth-me), models
  // endpoint, official name from the station's own config (C02),
  // explicit registration-open evidence (C06), live invite landing on a
  // register page (C37), no truncation (C15). Anything less is human
  // review; patrol delist remains the backstop (user取舍, see report).
  else if (!timedOut() && !dupCheckFailed && registerOpenEvidence && score >= 80 &&
      detectedType !== 'unknown' && typeConfidence >= 50 && modelsOk && systemName && !systemNameFromTitleOnly &&
      !typeMismatch && !dualStrongFingerprint && configRichEnough &&
      (!input.inviteUrl || inviteRegisterEvidence) &&
      inviteDomainMatch !== false && !isMultiTenantHost(url) && !(input.inviteUrl && isMultiTenantHost(input.inviteUrl)) &&
      !nonStandardPort && !homeRedirect &&
      !inviteRedirect && !inviteDead && !inviteLoginOnly && !inviteReferralStripped && !truncated && home.status < 400) {
    verdict = 'pass'; reasons.push('存活、强指纹、官方名与开放注册明示、/v1/models 存在、无关键词命中');
  } else {
    verdict = 'needs_human';
    if (timedOut()) reasons.push('自动核验超时（站点响应慢），已转人工复核，投稿已收到');
    if (dupCheckFailed) reasons.push('重复检查异常，须人工确认');
    if (finalRegisterState === 'closed') reasons.push('站点接口显示未开放注册，须人工确认');
    else if (finalRegisterState === 'oauth_only') reasons.push('仅 OAuth 注册（' + finalRegisterMethods.join('/') + '），无邮箱注册，须人工确认注册方式');
    else if (!registerOpenEvidence) reasons.push('注册开放状态未明示，须人工确认');
    if (!systemName) reasons.push('未取到官方名（system_name/site_name/标题），须人工核实官方名后上架');
    if (truncated) reasons.push('探测响应超限截断，判型依据不完整，须人工确认');
    if (isMultiTenantHost(url) || (input.inviteUrl && isMultiTenantHost(input.inviteUrl))) reasons.push('使用多租户公共托管/动态域名后缀，按防钓鱼策略转人工复核');
    if (inviteRedirect) reasons.push(inviteRedirect + '，防钓鱼跳转，须人工确认');
    else if (inviteDomainMatch === false) reasons.push('邀请链接域名与站点不一致或为非标准端口，防钓鱼跳转，须人工确认');
    if (inviteLoginOnly) reasons.push('邀请链接落登录页，不是注册页，须人工确认');
    if (inviteReferralStripped) reasons.push('邀请参数跳转后丢失/改变，分享人可能拿不到邀请奖励，须人工确认');
    if (inviteDead) reasons.push('邀请链接当前打不开或已失效，须人工确认');
    if (homeRedirect) reasons.push('站点' + homeRedirect + '，须人工确认');
    if (home.status >= 400) reasons.push('站点首页 HTTP ' + home.status);
    if (detectedType === 'unknown') reasons.push('类型判不出（可能是自研/改版面板）');
    else if (typeConfidence < 50) reasons.push('类型指纹偏弱，须人工确认');
    if (!modelsOk) reasons.push('/v1/models 未确认存在');
    if (typeMismatch) reasons.push('投稿类型与探测类型不一致，须人工确认');
    if (dualStrongFingerprint) reasons.push('双强指纹并存，疑似伪造/拼凑，须人工确认');
    else if (detectedType !== 'unknown' && !configRichEnough) reasons.push('公开配置字段过少，指纹可信度不足，须人工确认');
    if (input.inviteUrl && !inviteRegisterEvidence && !inviteDead && !inviteLoginOnly) reasons.push('邀请链接未确认落注册页，须人工确认');
    if (kw.flagHits.length) reasons.push('命中需人工看的词: ' + kw.flagHits.join('、'));
    if (nonStandardPort) reasons.push('非标准端口（' + portOf(url) + '），不真连接探测，须人工确认');
  }
  return finish({ checks, score, detectedType, typeConfidence, systemName, officialName: systemName, modelCount, registerEnabled: finalRegisterState === 'open' ? true : finalRegisterState === 'unknown' ? null : false, registerState: finalRegisterState, registerMethods: finalRegisterMethods, truncated, verdict, reasons, keywordHits: kw, inviteDomainMatch, verifyTimedOut: timedOut() });

  function finish(r) {
    return Object.assign({ stationKey: stationKey(url), checkedAt: new Date().toISOString() }, r);
  }
}
// Custom activity verification: link liveness + domain sanity + phishing
// keyword screen. No station fingerprinting (activity links point anywhere,
// e.g. a payment platform promo page). Shortener / punycode hosts are not
// auto-passable: they hide the real destination, so Muse/human must look.
const SHORTENER_HOSTS = ['bit.ly', 't.co', 'tinyurl.com', 'is.gd', 'rb.gy', 'cutt.ly', 's.id', 'dwz.cn', 'url.cn', 't.cn'];
async function verifyActivity(input, deps) {
  const d = deps || {};
  const { probe, timedOut } = makeProbe(d);
  const url = input.url;
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: String(detail || '').slice(0, 300) });
  // Code-only share (no link): nothing to probe, destination unverifiable,
  // so it can never auto-pass; keyword screen still applies.
  if (!url) {
    const kw0 = keywords.scan([input.title || '', input.description || '', input.remark || '', input.inviteCode || ''].join(' '));
    add('invite_code_present', !!input.inviteCode, input.inviteCode ? '只有邀请码，无链接可验' : '');
    add('keyword_block', kw0.blockHits.length === 0, kw0.blockHits.join(','));
    add('keyword_flag', kw0.flagHits.length === 0, kw0.flagHits.join(','));
    if (kw0.blockHits.length) {
      return { checks, verdict: 'fail', reasons: ['命中钓鱼/广告拦截词: ' + kw0.blockHits.join('、')], keywordHits: kw0, host: '', checkedAt: new Date().toISOString() };
    }
    return { checks, verdict: 'needs_human', reasons: ['只有邀请码无链接，无法自动验活动真实性，须人工确认'], keywordHits: kw0, host: '', checkedAt: new Date().toISOString() };
  }
  let host = '';
  try { host = new URL(url).hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, ''); } catch (e) { /* validate already ran */ }
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
  const isShortener = SHORTENER_HOSTS.includes(host.replace(/^www\./, ''));
  const isPunycode = host.split('.').some((p) => p.startsWith('xn--'));
  add('domain_sane', !!host && !isIp, host || '(无域名)');
  add('not_shortener', !isShortener, isShortener ? '短链隐藏真实去向' : '');
  add('not_punycode', !isPunycode, isPunycode ? 'punycode 域名防仿冒' : '');

  let home = null; let homepageText = ''; let truncated = false;
  const nonStandardPort = !!input.nonStandardPort || portOf(url) !== 443;
  let homeRedirect = '';
  try {
    home = await probe(url);
    truncated = !!home.truncated;
    if (truncated) add('response_truncated', false, '探测响应超限截断，判型依据不完整');
    add('alive', home.status >= 200 && home.status < 400, 'HTTP ' + home.status);
    homeRedirect = redirectIssue(url, home.finalUrl);
    add('redirect_final_same_site', !homeRedirect, homeRedirect || (home.finalUrl || url));
    homepageText = stripHtml(home.text).slice(0, 4000);
  } catch (e) { add('alive', false, probeErrText(e)); }

  const kw = keywords.scan([input.title || '', input.description || '', input.remark || '', url, homepageText].join(' '));
  add('keyword_block', kw.blockHits.length === 0, kw.blockHits.join(','));
  add('keyword_flag', kw.flagHits.length === 0, kw.flagHits.join(','));

  const reasons = [];
  let verdict;
  if (kw.blockHits.length) { verdict = 'fail'; reasons.push('命中钓鱼/广告拦截词: ' + kw.blockHits.join('、')); }
  else if (isIp) { verdict = 'fail'; reasons.push('活动链接是 IP 地址，不收'); }
  else if (!home || home.status >= 400) {
    // 404/410/403 is NOT a pass: the link is dead or walled. The old
    // status<500 check auto-passed dead activity links.
    verdict = 'needs_human';
    reasons.push(home ? '活动链接 HTTP ' + home.status + '，未确认存活，转人工复核'
      : timedOut() ? '自动核验超时（链接响应慢），已转人工复核，投稿已收到'
      : '活动链接当前探测不到，转人工复核');
    if (nonStandardPort) reasons.push('非标准端口（' + portOf(url) + '），不真连接探测，须人工确认');
  } else if (isShortener || isPunycode || kw.flagHits.length || nonStandardPort || homeRedirect || truncated) {
    verdict = 'needs_human';
    if (isShortener) reasons.push('短链隐藏真实去向，须人工确认');
    if (isPunycode) reasons.push('punycode 域名，防仿冒须人工确认');
    if (nonStandardPort) reasons.push('非标准端口（' + portOf(url) + '），任意端口不自动通过，须人工确认');
    if (homeRedirect) reasons.push('活动链接' + homeRedirect + '，须人工确认');
    if (kw.flagHits.length) reasons.push('命中需人工看的词: ' + kw.flagHits.join('、'));
    if (truncated) reasons.push('探测响应超限截断，判型依据不完整，须人工确认');
  } else { verdict = 'pass'; reasons.push('链接存活、域名正常、无关键词命中'); }
  return { checks, verdict, reasons, keywordHits: kw, host, truncated, verifyTimedOut: timedOut(), checkedAt: new Date().toISOString() };
}
module.exports = { verifyStation, verifyActivity, joinUrl, tryJson, cleanSystemName, redirectIssue, portOf, probeErrText, registerStateOf };
