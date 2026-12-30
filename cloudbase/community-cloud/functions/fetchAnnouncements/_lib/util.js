'use strict';
const crypto = require('crypto');
const net = require('net');

function nowIso() { return new Date().toISOString(); }
function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function hmac(salt, s) {
  return crypto.createHmac('sha256', String(salt || 'missing-salt')).update(String(s)).digest('hex');
}
function timingSafeEqualStr(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb) return false;
  const ha = crypto.createHash('sha256').update(sa).digest();
  const hb = crypto.createHash('sha256').update(sb).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function stripHtml(s) {
  return String(s || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    // Re-strip any tags reconstituted by decoding &lt;...&gt; entities.
    .replace(/<[^>]+>/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ').trim();
}
function clampStr(s, max) {
  const v = String(s == null ? '' : s).trim();
  return v.length > max ? v.slice(0, max) : v;
}
// clampStr + explicit truncation flag so callers can tell the user instead
// of silently cutting their text (name/title/description/note).
function clampWithFlag(s, max) {
  const v = String(s == null ? '' : s).trim();
  return { value: v.length > max ? v.slice(0, max) : v, truncated: v.length > max, max };
}
// Normalised path for identity keys: collapse duplicate slashes, drop the
// trailing slash, decode percent-encoded unreserved chars (%73ub == /sub)
// so trivial respellings cannot revive a delisted station/activity or
// dodge the same-activity cap. Path case is kept (paths are case-sensitive).
function normalizePath(p) {
  let path = String(p || '/').replace(/\/{2,}/g, '/');
  path = path.replace(/%([0-9a-fA-F]{2})/g, (m, h) => {
    const c = String.fromCharCode(parseInt(h, 16));
    return /[A-Za-z0-9\-._~]/.test(c) ? c : m.toUpperCase();
  });
  path = path.replace(/\/+$/, '') || '/';
  return path;
}
// Normalised identity of a station site: scheme-insensitive host + port +
// path, so https://EXAMPLE.com/ and http://example.com dedupe to the same
// key, while example.com:8443/sub and example.com/other stay distinct
// stations (same domain, different deployment). Default ports fold away,
// a trailing dot on the host and a leading www. fold away too.
function stationKey(urlStr) {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '').replace(/^www\./, '');
    const port = u.port && u.port !== '443' && u.port !== '80' ? ':' + u.port : '';
    const path = normalizePath(u.pathname);
    return host + port + (path === '/' ? '' : path);
  } catch (e) { return ''; }
}
function normalizeStationUrl(urlStr) {
  const u = new URL(urlStr);
  u.hash = ''; u.search = '';
  u.hostname = u.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  u.pathname = normalizePath(u.pathname);
  return u.toString().replace(/\/$/, u.pathname === '/' ? '' : '/');
}
function parseSince(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
// Deep-pagination guard: skip is capped so a public list endpoint cannot be
// made to scan arbitrarily deep (page=999999). Callers reject when
// `tooDeep` instead of silently serving a clamped page.
const MAX_SKIP = 10000;
function pageParams(q) {
  const rawPage = parseInt(q && q.page, 10);
  const page = Math.max(1, Number.isFinite(rawPage) ? rawPage : 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(q && q.pageSize, 10) || 20));
  const skip = (page - 1) * pageSize;
  return { page, pageSize, skip, tooDeep: skip > MAX_SKIP, maxSkip: MAX_SKIP };
}
// Public-suffix approximation (eTLD+1) without shipping the full PSL.
// Two families matter here:
//  1) country second-level suffixes (com.cn, co.uk, ...): registrable is
//     the last THREE labels.
//  2) private suffixes where anyone can register a subdomain
//     (github.io, pages.dev, vercel.app, ...): two tenants of the same
//     platform are DIFFERENT sites. Treating github.io as one registrable
//     domain used to let evil.github.io pass as "same domain" as a station
//     on victim.github.io — the invite-phishing gate was wide open there.
const SECOND_LEVEL = new Set([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn', 'mil.cn',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk', 'sch.uk',
  'com.hk', 'org.hk', 'net.hk', 'edu.hk', 'gov.hk',
  'com.tw', 'org.tw', 'net.tw', 'edu.tw', 'gov.tw', 'idv.tw',
  'co.jp', 'or.jp', 'ne.jp', 'ac.jp', 'go.jp',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'asn.au', 'id.au',
  'com.br', 'com.mx', 'com.ar', 'com.co', 'com.pe', 'com.ve', 'com.ec',
  'co.kr', 'or.kr', 'ne.kr', 'ac.kr', 'go.kr',
  'co.in', 'com.in', 'net.in', 'org.in', 'ac.in', 'gov.in',
  'co.nz', 'org.nz', 'net.nz', 'ac.nz', 'govt.nz',
  'co.za', 'org.za', 'net.za', 'gov.za',
  'com.sg', 'net.sg', 'org.sg', 'edu.sg', 'gov.sg',
  'com.my', 'net.my', 'org.my', 'edu.my', 'gov.my',
  'co.id', 'or.id', 'ac.id', 'go.id', 'web.id', 'my.id',
  'com.ph', 'net.ph', 'org.ph', 'gov.ph',
  'com.vn', 'net.vn', 'org.vn', 'edu.vn', 'gov.vn',
  'co.th', 'ac.th', 'go.th', 'or.th', 'net.th',
  'com.tr', 'net.tr', 'org.tr', 'edu.tr', 'gov.tr',
  'com.pl', 'net.pl', 'org.pl', 'edu.pl', 'gov.pl',
  'com.ru', 'net.ru', 'org.ru', 'ac.ru',
  'com.ua', 'net.ua', 'org.ua', 'edu.ua', 'gov.ua',
  'co.il', 'org.il', 'ac.il', 'gov.il', 'net.il',
  'com.eg', 'com.sa', 'com.ae', 'com.qa', 'com.kw', 'com.ng', 'com.pk',
  'com.bd', 'com.np', 'com.lk', 'com.mm', 'com.kh',
]);
const MULTI_TENANT_SUFFIXES = new Set([
  'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'r2.dev',
  'vercel.app', 'netlify.app', 'herokuapp.com', 'appspot.com',
  'blogspot.com', 'wordpress.com', 'tumblr.com', 'ghost.io',
  's3.amazonaws.com', 'cloudfront.net', 'azurewebsites.net',
  'azurestaticapps.net', 'cloudapp.net', 'firebaseapp.com', 'web.app',
  'deno.dev', 'deno.net', 'fly.dev', 'railway.app', 'up.railway.app',
  'onrender.com', 'streamlit.app', 'hf.space', 'zeabur.app', 'koyeb.app',
  'ondigitalocean.app', 'amplifyapp.com', 'run.app', 'cloudrun.app',
  'glitch.me', 'replit.app', 'repl.co', 'codesandbox.io', 'stackblitz.io',
  'surge.sh', 'bitbucket.io', 'sourceforge.io', 'readthedocs.io',
  'gitbook.io', 'notion.site', 'framer.website', 'webflow.io',
  'bubbleapps.io', 'softr.app', 'glide.page', 'carrd.co', 'typedream.app',
  'ngrok.io', 'ngrok-free.app', 'ngrok-free.dev', 'trycloudflare.com',
  'cfargotunnel.com', 'loca.lt',
  'tcloudbaseapp.com', 'app.tcloudbase.com', 'service.tcloudbase.com',
  'myqcloud.com', 'aliyuncs.com', 'myhuaweicloud.com',
  'web.core.windows.net', 'duckdns.org', 'ddns.net', 'no-ip.org', 'dynu.net',
]);
const INDEPENDENT_REGISTRIES = new Set([
  'eu.org', 'us.org', 'uk.net', 'gb.net', 'cn.com', 'hk.com', 'tw.com',
  'br.com', 'ru.com', 'de.com', 'jpn.com', 'kr.com', 'no.com', 'se.com',
  'za.com', 'gr.com', 'hu.com', 'qc.com', 'uy.com', 'ae.org',
]);
const PRIVATE_SUFFIXES = new Set([...MULTI_TENANT_SUFFIXES, ...INDEPENDENT_REGISTRIES]);
function _matchSuffixLabelCount(parts, suffixSet) {
  for (let n = Math.min(4, parts.length - 1); n >= 2; n--) {
    if (suffixSet.has(parts.slice(-n).join('.'))) return n;
  }
  return 0;
}
function _regionalCloudTenantDomain(parts) {
  const len = parts.length;
  if (len < 3) return '';
  const last2 = parts.slice(-2).join('.');
  // AWS regional S3 / S3-website / EC2 / execute-api
  if (last2 === 'amazonaws.com') {
    const svc = parts[len - 3] || '';
    const svc2 = parts[len - 4] || '';
    if (svc === 's3' || svc === 'compute' || /^s3[-.]/.test(svc) || /^s3-website[-.]/.test(svc) || /^execute-api$/.test(svc)) {
      return parts.slice(len >= 5 ? -5 : -4).join('.');
    }
    if (svc2 === 's3' || svc2 === 's3-website' || svc2 === 'compute' || svc2 === 'execute-api') {
      return parts.slice(-5).join('.');
    }
    if (len === 4 && (parts[0] === 's3' || parts[0] === 's3-website')) {
      return parts.join('.');
    }
  }
  // Tencent Cloud COS: <bucket>.cos.<region>.myqcloud.com (5+ labels)
  if (last2 === 'myqcloud.com' && len >= 5 && parts[len - 4] === 'cos') {
    return parts.slice(-5).join('.');
  }
  // Alibaba Cloud OSS: <bucket>.oss-<region>.aliyuncs.com (4+ labels)
  if (last2 === 'aliyuncs.com' && len >= 4 && /^oss-/.test(parts[len - 3] || '')) {
    return parts.slice(-4).join('.');
  }
  // Huawei Cloud OBS: <bucket>.obs.<region>.myhuaweicloud.com (5+ labels)
  if (last2 === 'myhuaweicloud.com' && len >= 5 && parts[len - 4] === 'obs') {
    return parts.slice(-5).join('.');
  }
  return '';
}
function isPublicSuffix(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  return PRIVATE_SUFFIXES.has(host) || SECOND_LEVEL.has(host);
}
function isMultiTenantHost(urlOrHost) {
  try {
    const raw = /^https?:\/\//i.test(String(urlOrHost || '')) ? new URL(String(urlOrHost)).hostname : String(urlOrHost || '');
    const host = raw.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
    const parts = host.split('.').filter(Boolean);
    if (parts.length < 3) return false;
    if (_regionalCloudTenantDomain(parts)) return true;
    return _matchSuffixLabelCount(parts, MULTI_TENANT_SUFFIXES) > 0;
  } catch (e) { return false; }
}
function registrableDomain(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  if (!host || net.isIP(host)) return host;
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const regional = _regionalCloudTenantDomain(parts);
  if (regional) return regional;
  const privN = _matchSuffixLabelCount(parts, PRIVATE_SUFFIXES);
  if (privN > 0) return parts.slice(-(privN + 1)).join('.');
  const last2 = parts.slice(-2).join('.');
  if (SECOND_LEVEL.has(last2)) {
    return parts.slice(-3).join('.');
  }
  return last2;
}
// Invite link must live on the same registrable domain as the station itself
// (subdomains ok: invite.example.com vs example.com), otherwise it is a
// phishing-redirect risk and must go to human review. IP hosts only match
// themselves exactly; a bare public suffix matches nothing.
function sameSiteDomain(urlA, urlB) {
  try {
    const a = new URL(urlA); const b = new URL(urlB);
    const ha = a.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
    const hb = b.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
    if (ha === hb) return true;
    if (net.isIP(ha) || net.isIP(hb)) return false;
    if (isPublicSuffix(ha) || isPublicSuffix(hb)) return false;
    return registrableDomain(ha) === registrableDomain(hb);
  } catch (e) { return false; }
}
// --- Same-activity identity -------------------------------------------------
// Referral/tracking params do not make a new activity: the same promo with
// aff=A vs aff=B (or a trailing slash, www., fragment, utm_*) is the same
// activity for the per-user 3-share cap and for delisted-revival blocking.
// Non-referral query params are kept (sorted) because some promos differ
// only by e.g. ?campaign=spring vs ?campaign=summer.
const REFERRAL_PARAMS = new Set(['aff', 'affiliate', 'invite', 'invite_code',
  'invitecode', 'ref', 'referrer', 'referral', 'code', 'channel', 'source',
  'from', 'share', 'sharer', 'uid', 'user_id', 'userid', 'pid', 'sid2']);
function activityKey(urlStr, inviteCode) {
  if (!urlStr && inviteCode) return 'code:' + String(inviteCode).trim().toLowerCase();
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '').replace(/^www\./, '');
    const port = u.port && u.port !== '443' && u.port !== '80' ? ':' + u.port : '';
    const path = normalizePath(u.pathname);
    const kept = [];
    for (const [k, v] of u.searchParams.entries()) {
      const lk = k.toLowerCase();
      if (REFERRAL_PARAMS.has(lk) || lk.startsWith('utm_')) continue;
      kept.push(lk + '=' + v);
    }
    kept.sort();
    return host + port + (path === '/' ? '' : path) +
      (kept.length ? '?' + kept.join('&') : '');
  } catch (e) { return ''; }
}
// Title identity: NFKC + case/punctuation/space/emoji-insensitive, so
// "支付宝 API 活动！" and "支付宝API活动" are the same activity title.
function titleKey(title) {
  let s = String(title || '');
  try { s = s.normalize('NFKC'); } catch (e) { /* older runtime */ }
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}
module.exports = {
  nowIso, sha256, hmac, timingSafeEqualStr, stripHtml, clampStr, clampWithFlag,
  stationKey, normalizeStationUrl, normalizePath, parseSince, pageParams,
  registrableDomain, sameSiteDomain, isPublicSuffix, isMultiTenantHost, activityKey, titleKey,
  MAX_SKIP,
};
