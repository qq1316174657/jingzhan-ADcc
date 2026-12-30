'use strict';
const config = require('./config');
const { clampStr, clampWithFlag } = require('./util');
const { findProfanity } = require('./profanity');

const STATION_TYPES = ['newapi', 'sub2api', 'unknown'];
// C36: control characters in public text are refused (they smuggle
// terminal/log escapes and invisible-name tricks past review). Name/title
// refuse all C0/DEL; longer text allows only newline.
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const CTRL_TEXT_RE = /[\u0000-\u0009\u000b-\u001f\u007f]/;
function hasControl(v, allowNewline) {
  return (allowNewline ? CTRL_TEXT_RE : CTRL_RE).test(String(v == null ? '' : v));
}
// C36: the URL parser silently strips tab/newline, so the string we
// validate is not the string a client later opens. Refuse any raw
// whitespace/control in a URL before parsing (same口径 as the parser's
// destination, no吞没).
function rawUrlBad(v) { return /[\u0000-\u0020\u007f]/.test(String(v == null ? '' : v).trim()); }
// C40: public fields must be strings when present; an object/array value
// must never be String()-coerced into "[object Object]" and stored.
function badFieldTypes(b, fields) {
  return fields.filter((f) => b[f] != null && typeof b[f] !== 'string');
}

// Secret-shaped content scan, applied to EVERY public text field (name,
// note, remark, title, description, inviteCode) and to invite/activity
// links. A long registration code in remark is legitimate and must pass,
// so only known secret shapes and explicitly labelled secrets are refused:
// sk-/sk-ant- keys, Bearer tokens, JWTs, GitHub/AWS keys, private keys,
// and "密码/token/api_key: <value>" style labels.
const SECRET_TEXT_RE = /(sk[-_](?:ant[-_]|proj[-_])?[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._~-]{8,}|Basic\s+[A-Za-z0-9+/=]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|(?:AKIA|ASIA)[A-Z0-9]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
// Labelled secrets: "key: xxx" / "令牌：xxx" / "密码 xxx" / "密钥是xxx" all
// count — a colon is not required. Latin labels need a credential-shaped
// value (8+ token chars) so prose like "token 额度活动" still passes;
// Chinese labels accept any 6+ non-space value. 注册码/邀请码 are NOT
// labels: long registration codes in remark are legitimate by design.
// ReDoS-safe: normalizeForSecretScan collapses whitespace to single spaces, and
// each optional separator is strictly non-overlapping (linear O(N) scan).
const SECRET_LABEL_RE = /\b(?:api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|secret[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|auth[-_ ]?token|sessionid|pwd|otp|key|token|secret|password|passwd|credential)(?: ?(?:为|是))? ?[:：=] ?[A-Za-z0-9][A-Za-z0-9._~+/=-]{3,}|\b(?:api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|secret[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|auth[-_ ]?token|key|token|secret|password|passwd|credential)(?: ?(?:为|是))? ?[:：=]? ?[A-Za-z0-9][A-Za-z0-9._~+/=-]{7,}/i;
const SECRET_LABEL_CN_RE = /(?:密钥|令牌|密码|口令|凭证|私钥)(?:\s*(?:为|是)\s*\S{6,}|\s*[:：=]\s*\S{6,}|\s+[A-Za-z0-9][A-Za-z0-9._~+/=-]{5,}|[A-Za-z0-9][A-Za-z0-9._~+/=-]{5,})/;
// Undo trivial obfuscation before scanning: fullwidth forms (NFKC),
// zero-width/BOM characters, HTML numeric entities, percent-encoding.
function normalizeForSecretScan(s) {
  let t = String(s == null ? '' : s);
  try { t = t.normalize('NFKC'); } catch (e) { /* older runtime */ }
  t = t.replace(/[\u200b-\u200d\ufeff\u00ad]/g, '');
  t = t.replace(/&#x([0-9a-f]+);?/gi, (m, h) => {
    const n = parseInt(h, 16); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  }).replace(/&#(\d+);?/g, (m, d) => {
    const n = parseInt(d, 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  });
  for (let i = 0; i < 2; i++) {
    try {
      const dec = decodeURIComponent(t);
      if (dec === t) break;
      t = dec;
    } catch (e) { break; }
  }
  // Collapse whitespace runs to a single space to eliminate ReDoS backtracking
  // on adversarial multi-space payloads before secret regex scanning.
  t = t.replace(/\s+/g, ' ');
  return t;
}
function hasSecretText() {
  const text = normalizeForSecretScan(Array.prototype.slice.call(arguments).join(' '));
  return SECRET_TEXT_RE.test(text) || SECRET_LABEL_RE.test(text) || SECRET_LABEL_CN_RE.test(text);
}
// Query AND fragment params that carry credentials. Param names are split
// into segments (snake/kebab/camelCase) and any credential segment blocks:
// secret_key, x-api-key, session_id, accessToken, auth_code all refuse.
// aff / invite_code / ref style referral params stay legal ('code' alone
// is not a credential segment; auth_code still blocks via 'auth').
const SECRET_PARAM_SEGMENTS = new Set(['key', 'token', 'auth', 'secret', 'password',
  'passwd', 'pwd', 'otp', 'credential', 'credentials', 'cookie', 'session', 'sessionid', 'sid', 'jwt', 'bearer', 'apikey']);
function paramNameIsSecret(name) {
  const segments = String(name || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return segments.some((s) => SECRET_PARAM_SEGMENTS.has(s));
}
function urlHasSecretPath(u) {
  const parts = String(u.pathname || '').toLowerCase().split('/').filter(Boolean);
  for (let i = 0; i < parts.length - 1; i++) {
    if (/^(?:reset[-_]?password|password[-_]?reset|forgot[-_]?password|reset|recover)$/.test(parts[i])
        && /^[A-Za-z0-9._~-]{6,}$/.test(parts[i + 1])) return true;
  }
  return false;
}
function urlHasSecretParam(u) {
  if (urlHasSecretPath(u)) return true;
  for (const k of u.searchParams.keys()) if (paramNameIsSecret(k)) return true;
  const hash = String(u.hash || '').replace(/^#/, '');
  if (hash) {
    for (const k of new URLSearchParams(hash).keys()) if (paramNameIsSecret(k)) return true;
    if (hasSecretText(hash)) return true;
  }
  return false;
}
// String form for read-time / approve-time re-scans of stored rows.
function hasSecretUrl(v) {
  if (!v) return false;
  if (hasSecretText(v)) return true;
  try { return urlHasSecretParam(new URL(String(v))); } catch (e) { return true; }
}


// Validate a submission payload. Deliberately accepts ONLY name/url/type/note:
// any key-like field is rejected outright so users can never paste a station
// API key into the community backend (the app keeps keys on-device only).
function validateSubmission(body) {
  const b = body || {};
  const forbidden = Object.keys(b).filter((k) =>
    /key|token|secret|password|passwd|credential|cookie/i.test(k));
  if (forbidden.length) {
    return { ok: false, code: 'secret_field_not_accepted', message: '投稿不收密钥/令牌，请勿提交: ' + forbidden.join(',') };
  }
  const badTypes = badFieldTypes(b, ['name', 'title', 'url', 'note', 'remark', 'inviteUrl', 'type', 'stationKind']);
  if (badTypes.length) return { ok: false, code: 'invalid_field_type', message: '字段类型无效: ' + badTypes.join(',') };
  if (hasControl(b.name || b.title) || hasControl(b.note, true) || hasControl(b.remark, true)) {
    return { ok: false, code: 'invalid_control_char', message: '站名/说明/备注含控制字符，已拒绝' };
  }
  if (rawUrlBad(b.url) || (b.inviteUrl && rawUrlBad(b.inviteUrl))) {
    return { ok: false, code: 'invalid_url', message: '地址含空白或控制字符，已拒绝' };
  }
  const warnings = [];
  const nameC = clampWithFlag(b.name || b.title, 60); // 字段别名兼容，防形状不一致误报 invalid_name
  if (nameC.truncated) warnings.push('站名超过 60 字，已截断');
  const name = nameC.value;
  if (name.length < 2) return { ok: false, code: 'invalid_name', message: '站名至少 2 个字符' };
  if (/[<>"'`]/.test(name)) return { ok: false, code: 'invalid_name', message: '站名含非法字符' };
  let url;
  try { url = new URL(String(b.url || '').trim()); }
  catch (e) { return { ok: false, code: 'invalid_url', message: '地址不是合法 URL' }; }
  if (url.protocol !== 'https:' && !(config.allowHttpStations && url.protocol === 'http:')) {
    return { ok: false, code: 'only_https_allowed', message: '只收 https 站点地址' };
  }
  if (url.username || url.password) return { ok: false, code: 'invalid_url', message: '地址不能带账号密码' };
  if (urlHasSecretParam(url)) return { ok: false, code: 'secret_field_not_accepted', message: '地址疑似带密钥参数，已拒绝' };
  if (String(b.url || '').trim().length > 2048) return { ok: false, code: 'invalid_url', message: '地址过长（上限 2048 字）' };
  // The stored station URL drops query/fragment (identity is host+path);
  // say so instead of silently stripping a parameter the user meant to keep.
  if (url.search || url.hash) {
    warnings.push('站点地址中的参数（?/# 后内容）不会保存，如需带邀请参数请填到邀请链接');
  }
  if (url.port && url.port !== '443') {
    warnings.push('非标准端口地址将转人工审核');
  }
  const type = STATION_TYPES.includes(b.type) ? b.type : 'unknown';
  // Contributor-declared paid/charity mark; adders inherit it. Undeclared
  // stays 'unknown' — never silently label a possibly-paid station 公益.
  const stationKind = b.stationKind === 'paid' ? 'paid'
    : b.stationKind === 'charity' ? 'charity' : 'unknown';
  const noteC = clampWithFlag(b.note, 300);
  if (noteC.truncated) warnings.push('说明超过 300 字，已截断');
  const note = noteC.value;
  const remark = String(b.remark || '').trim(); // long registration code etc, kept whole
  if (remark.length > 2048) return { ok: false, code: 'invalid_remark', message: '备注过长（上限 2048 字）' };
  // Optional contributor invite/referral link. Domain consistency with the
  // station is checked in verify.js (mismatch -> human review, never auto).
  let inviteUrl = '';
  if (b.inviteUrl) {
    let iu;
    try { iu = new URL(String(b.inviteUrl).trim()); }
    catch (e) { return { ok: false, code: 'invalid_invite_url', message: '邀请链接不是合法 URL' }; }
    if (iu.protocol !== 'https:') return { ok: false, code: 'invalid_invite_url', message: '邀请链接只收 https' };
    if (iu.username || iu.password) return { ok: false, code: 'invalid_invite_url', message: '邀请链接不能带账号密码' };
    if (String(b.inviteUrl).trim().length > 2048) return { ok: false, code: 'invalid_invite_url', message: '邀请链接过长' };
    if (urlHasSecretParam(iu)) {
      return { ok: false, code: 'secret_field_not_accepted', message: '邀请链接疑似带密钥参数，已拒绝' };
    }
    inviteUrl = String(b.inviteUrl).trim(); // verbatim: aff suffix/query exactly as shared
    if (iu.port && iu.port !== '443') warnings.push('邀请链接为非标准端口，将转人工审核');
  }
  if (hasSecretText(name, note, remark, inviteUrl, url.toString())) {
    return { ok: false, code: 'secret_field_not_accepted', message: '内容疑似含密钥，已拒绝（备注里也不能填密钥）' };
  }
  const badWord = findProfanity(name) || findProfanity(note) || findProfanity(remark);
  if (badWord) {
    return { ok: false, code: 'profanity_blocked', message: '内容含违禁词（骂人及谐音变体），请修改后重新投稿' };
  }
  return { ok: true, value: { name, url: url.toString(), type, stationKind, note, remark, inviteUrl, warnings,
    nonStandardPort: !!(url.port && url.port !== '443'),
    inviteNonStandardPort: !!(inviteUrl && (() => { try { const p = new URL(inviteUrl).port; return p && p !== '443'; } catch (e) { return false; } })()) } };
}
const ACTIVITY_CATEGORIES = ['activity', 'newstation', 'welfare'];

// Custom activity share (kind=activity): e.g. a payment-platform API promo
// where inviting others to register earns quota. Same no-secrets rule; the
// link itself is the invite link, so secret-looking query params are refused.
function validateActivitySubmission(body) {
  const b = body || {};
  const forbidden = Object.keys(b).filter((k) =>
    /key|token|secret|password|passwd|credential|cookie/i.test(k));
  if (forbidden.length) {
    return { ok: false, code: 'secret_field_not_accepted', message: '投稿不收密钥/令牌，请勿提交: ' + forbidden.join(',') };
  }
  const badTypes = badFieldTypes(b, ['title', 'name', 'description', 'remark', 'url', 'inviteCode', 'category', 'expiresAt']);
  if (badTypes.length) return { ok: false, code: 'invalid_field_type', message: '字段类型无效: ' + badTypes.join(',') };
  if (hasControl(b.title || b.name) || hasControl(b.description, true) || hasControl(b.remark, true) || hasControl(b.inviteCode)) {
    return { ok: false, code: 'invalid_control_char', message: '标题/说明/备注含控制字符，已拒绝' };
  }
  if (b.url && rawUrlBad(b.url)) {
    return { ok: false, code: 'invalid_url', message: '活动链接含空白或控制字符，已拒绝' };
  }
  const warnings = [];
  const titleC = clampWithFlag(b.title || b.name, 60); // 旧 payload 用 name 装标题时兼容
  if (titleC.truncated) warnings.push('活动标题超过 60 字，已截断');
  const title = titleC.value;
  if (title.length < 2) return { ok: false, code: 'invalid_title', message: '活动标题至少 2 个字符' };
  if (/[<>"'`]/.test(title)) return { ok: false, code: 'invalid_title', message: '活动标题含非法字符' };
  const descC = clampWithFlag(b.description, 500);
  if (descC.truncated) warnings.push('活动说明超过 500 字，已截断');
  const description = descC.value;
  const remark = String(b.remark || '').trim();
  if (remark.length > 2048) return { ok: false, code: 'invalid_remark', message: '备注过长（上限 2048 字）' };
  if (description.length < 4) return { ok: false, code: 'invalid_description', message: '活动说明至少 4 个字符' };
  // URL and invite code: at least one. Code-only shares are common (the
  // activity is joined by entering the code in some app, no link needed).
  const inviteCode = String(b.inviteCode || '').trim(); // never clamp: long codes kept whole, overlong rejected below
  if (inviteCode && !/^[\p{L}\p{N}][\p{L}\p{N}._~-]{3,1023}$/u.test(inviteCode)) {
    return { ok: false, code: 'invalid_invite_code', message: '邀请码格式不对（4-1024 位）' };
  }
  let url = null;
  if (String(b.url || '').trim()) {
    try { url = new URL(String(b.url).trim()); }
    catch (e) { return { ok: false, code: 'invalid_url', message: '活动链接不是合法 URL' }; }
    if (url.protocol !== 'https:') return { ok: false, code: 'only_https_allowed', message: '活动链接只收 https' };
    if (url.username || url.password) return { ok: false, code: 'invalid_url', message: '活动链接不能带账号密码' };
    if (String(b.url).trim().length > 2048) return { ok: false, code: 'invalid_url', message: '活动链接过长' };
    if (urlHasSecretParam(url)) {
      return { ok: false, code: 'secret_field_not_accepted', message: '活动链接疑似带密钥参数，已拒绝' };
    }
  }
  if (!url && !inviteCode) {
    return { ok: false, code: 'url_or_invite_code_required', message: '网址与邀请码至少填一个' };
  }
  // Category UI removed (duplicated new-station share); keep field for compat, default activity.
  const category = ACTIVITY_CATEGORIES.includes(b.category) ? b.category : 'activity';
  // 有效期非必填：空/null = 长期有效，不自动下架；填了才校验并到期。
  let expiresAt = null;
  if (b.expiresAt != null && String(b.expiresAt).trim() !== '') {
    const exp = new Date(String(b.expiresAt));
    if (isNaN(exp.getTime())) return { ok: false, code: 'invalid_expires_at', message: '有效期不是合法时间' };
    const now = Date.now();
    if (exp.getTime() <= now) return { ok: false, code: 'invalid_expires_at', message: '有效期必须在未来' };
    if (exp.getTime() > now + 180 * 86400e3) return { ok: false, code: 'invalid_expires_at', message: '有效期最长 180 天' };
    expiresAt = exp.toISOString();
  }
  if (hasSecretText(title, description, remark, inviteCode, url ? String(b.url) : '')) {
    return { ok: false, code: 'secret_field_not_accepted', message: '内容疑似含密钥，已拒绝（备注里也不能填密钥）' };
  }
  const badWord = findProfanity(title) || findProfanity(description) || findProfanity(remark);
  if (badWord) {
    return { ok: false, code: 'profanity_blocked', message: '内容含违禁词（骂人及谐音变体），请修改后重新投稿' };
  }
  if (url && url.port && url.port !== '443') warnings.push('活动链接为非标准端口，将转人工审核');
  return { ok: true, value: { title, description, url: url ? String(b.url).trim() : '', inviteCode, remark, category, expiresAt, warnings,
    nonStandardPort: !!(url && url.port && url.port !== '443') } };
}
module.exports = { validateSubmission, validateActivitySubmission, STATION_TYPES, ACTIVITY_CATEGORIES, hasSecretText, urlHasSecretParam, hasSecretUrl, normalizeForSecretScan, hasControl, rawUrlBad };
