'use strict';
// Normalise the two invocation shapes CloudBase gives us:
//  1) HTTP access service / API gateway: {httpMethod, headers, queryStringParameters, body, requestContext}
//  2) Direct SDK invoke (console test / Muse review tooling): plain JSON object.
//
// CORS: the app WebView calls these endpoints cross-origin with
// Content-Type: application/json, which triggers an OPTIONS preflight.
// Every HTTP response therefore carries CORS headers and each handler
// short-circuits OPTIONS via preflight(req) before doing any work.
// Allow-Origin is '*' because no cookies/credentials are used: public
// reads are public, submissions are rate-limited, review needs the
// admin token header (never ambient authority).
const net = require('net');
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, x-admin-token, x-human-token',
  'access-control-max-age': '86400',
};
// Normalise an IP literal for rate-limit identity: lowercase, strip
// brackets/zone, fold IPv4-mapped IPv6 (::ffff:1.2.3.4) to IPv4 so the
// same client cannot split its quota across spellings. '' if not an IP.
function normalizeIp(v) {
  let s = String(v || '').trim().toLowerCase();
  s = s.replace(/^\[/, '').replace(/\]$/, '').split('%')[0];
  if (s.startsWith('::ffff:')) {
    const v4 = s.slice(7);
    if (net.isIPv4(v4)) s = v4;
  }
  return net.isIP(s) ? s : '';
}
// Client IP for rate limiting. NEVER trust the first X-Forwarded-For entry:
// it is client-supplied, so rotating it used to mint a fresh rate-limit
// identity per request. The gateway-set requestContext.sourceIp wins; the
// fallback is the LAST XFF entry (the gateway appends the real peer last,
// spoofed entries precede it), then X-Real-IP. Residual: if a deployment's
// gateway neither sets sourceIp nor appends to XFF, the last entry can
// still be spoofed — the per-device + global caps still bound abuse.
function clientIp(e, headers) {
  const sourceIp = normalizeIp(e.requestContext && e.requestContext.sourceIp);
  if (sourceIp) return sourceIp;
  const xff = String(headers['x-forwarded-for'] || '').split(',')
    .map(normalizeIp).filter(Boolean);
  if (xff.length) return xff[xff.length - 1];
  return normalizeIp(headers['x-real-ip']);
}
function parseEvent(event) {
  const e = event || {};
  if (e.httpMethod || e.requestContext || e.headers) {
    let body = {};
    if (e.body) {
      const raw = e.isBase64Encoded ? Buffer.from(e.body, 'base64').toString('utf8') : e.body;
      try { body = JSON.parse(raw); } catch (err) { body = {}; }
    }
    const headers = {};
    Object.entries(e.headers || {}).forEach(([k, v]) => { headers[k.toLowerCase()] = v; });
    const ip = clientIp(e, headers);
    const method = (e.httpMethod ||
      (e.requestContext && e.requestContext.httpMethod) || 'GET').toUpperCase();
    return {
      method,
      query: e.queryStringParameters || {},
      body, headers, ip, isHttp: true,
    };
  }
  return { method: 'POST', query: e.query || e, body: e, headers: {}, ip: normalizeIp(e._ip), isHttp: false };
}
function respond(req, statusCode, payload) {
  if (!req.isHttp) return Object.assign({ statusCode }, payload);
  return {
    statusCode,
    headers: Object.assign({
      'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    }, CORS_HEADERS),
    body: JSON.stringify(payload),
  };
}
function ok(req, data) { return respond(req, 200, { ok: true, data }); }
function fail(req, statusCode, code, message) {
  // Top-level code/message mirror error.* so older clients that read
  // j.message / j.code still surface the real reason, not just HTTP xxx.
  return respond(req, statusCode, { ok: false, code, message, error: { code, message } });
}
// Returns a ready OPTIONS response, or null when not a preflight.
function preflight(req) {
  if (req.method !== 'OPTIONS') return null;
  if (!req.isHttp) return { ok: true, data: {} };
  return { statusCode: 204, headers: Object.assign({}, CORS_HEADERS), body: '' };
}
module.exports = { parseEvent, respond, ok, fail, preflight, CORS_HEADERS, normalizeIp, clientIp };
