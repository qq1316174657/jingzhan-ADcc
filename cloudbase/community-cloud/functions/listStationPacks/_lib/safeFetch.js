'use strict';
// SSRF-guarded outbound fetch. The submission endpoint takes arbitrary URLs
// from the public, so every probe must refuse private / loopback / link-local
// targets, re-validate every redirect hop, and cap time + body size.
//
// Hardening (P1 batch 2):
//  - IPv6 is fully parsed, not prefix-matched: IPv4-mapped (::ffff:7f00:1
//    hex form included), IPv4-compatible, NAT64 (64:ff9b::/96,
//    64:ff9b:1::/48), 6to4 (2002::/16) and Teredo (2001::/32) all have
//    their embedded IPv4 extracted and judged by the IPv4 rules — the old
//    string prefixes let ::ffff:7f00:0001 and 64:ff9b::a9fe:a9fe
//    (169.254.169.254) straight through.
//  - DNS rebinding TOCTOU is closed by pinning: the addresses validated
//    here are the addresses connected to (custom lookup + TLS SNI/cert
//    still against the hostname). The old check-then-fetch resolved twice.
//  - One deadline covers connect + headers + body: a drip-feeding body
//    (1 byte/second) used to hold the function until the platform timeout
//    because the abort timer was cleared once headers arrived.
//  - C14: only 80/443 (plus an explicit COMMUNITY_ALLOWED_PROBE_PORTS
//    whitelist) are ever connected to. The old blacklist let any other
//    port through as a live port-probe oracle against third parties;
//    non-standard-port stations now degrade to human review in verify.js
//    without a connection ever being made.
const dns = require('dns').promises;
const net = require('net');
const http = require('http');
const https = require('https');
const config = require('./config');

function isPrivateIpv4(p) {
  if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  if (p[0] === 169 && p[1] === 254) return true;
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
  if (p[0] === 192 && p[1] === 0) return true;
  if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true;
  if (p[0] === 198 && p[1] === 51) return true;
  if (p[0] === 203 && p[1] === 0) return true;
  if (p[0] === 192 && p[1] === 88) return true;
  if (p[0] >= 224) return true;
  return false;
}
function parseIpv6(ip) {
  let s = String(ip || '').toLowerCase().split('%')[0];
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const v4 = s.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const p = v4.slice(1).map(Number);
    if (p.some((n) => n > 255)) return null;
    s = s.slice(0, s.length - v4[0].length) +
      ((p[0] << 8) | p[1]).toString(16) + ':' + ((p[2] << 8) | p[3]).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (head.length + tail.length > 8) return null;
  const groups = head.concat(Array(8 - head.length - tail.length).fill('0'), tail);
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return nums.some((n) => Number.isNaN(n)) ? null : nums;
}
function embeddedV4(g) { return [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]; }
function isPrivateIp(ip) {
  const s = String(ip || '').trim().replace(/^\[/, '').replace(/\]$/, '').split('%')[0];
  if (net.isIPv4(s)) return isPrivateIpv4(s.split('.').map(Number));
  if (net.isIPv6(s)) {
    const g = parseIpv6(s);
    if (!g) return true;
    if (g.every((n) => n === 0)) return true;
    if (g.slice(0, 7).every((n) => n === 0) && g[7] === 1) return true;
    if (g.slice(0, 5).every((n) => n === 0) && (g[5] === 0xffff || g[5] === 0)) {
      return isPrivateIpv4(embeddedV4(g));
    }
    // RFC 6052 Well-Known Prefix is strictly 64:ff9b::/96; RFC 8215 64:ff9b:1::/48
    // is Local-Use NAT64 (private/internal) and any other 64:ff9b::/32 prefix is non-global.
    if (g[0] === 0x64 && g[1] === 0xff9b) {
      if (g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
        return isPrivateIpv4(embeddedV4(g));
      }
      return true;
    }
    if (g[0] === 0x2002) {
      return isPrivateIpv4([g[1] >> 8, g[1] & 0xff, g[2] >> 8, g[2] & 0xff]);
    }
    if (g[0] === 0x2001 && g[1] === 0x0000) return true;
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    if ((g[0] & 0xff00) === 0xff00) return true;
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0010) return true;
    if ((g[0] & 0xe000) !== 0x2000) return true;
    return false;
  }
  return true;
}
const BLOCKED_PORTS = new Set([21, 22, 23, 25, 53, 110, 111, 135, 139, 143,
  445, 465, 587, 993, 995, 1433, 1521, 2049, 2375, 2376, 2379, 2380, 3306,
  3389, 5432, 5900, 5985, 5986, 6379, 6443, 7001, 8086, 8500, 9200, 9300,
  11211, 27017, 27018, 50070]);

function isPortAllowed(port, protocol) {
  if (protocol === 'https:' && port === 443) return true;
  if (protocol === 'http:' && port === 80) return true;
  return (config.allowedProbePorts || []).includes(port);
}
// C10: skipDnsCheck is a test-only escape hatch. It is honoured ONLY in a
// test environment (memory DB / NODE_ENV=test); in production a caller
// passing it (bug or injected deps) is ignored with a loud warning and
// the full DNS/private-IP check runs. The renamed option
// unsafeSkipDnsCheckForTests says what it is; skipDnsCheck stays as an
// alias under the same guard.
function skipDnsAllowed(opts) {
  const o = opts || {};
  if (!o.skipDnsCheck && !o.unsafeSkipDnsCheckForTests) return false;
  if (process.env.COMMUNITY_DB === 'memory' || process.env.NODE_ENV === 'test') return true;
  console.warn('[safeFetch] skipDnsCheck ignored outside test environment');
  return false;
}
function checkUrlShape(u) {
  if (u.protocol !== 'https:' && !(config.allowHttpStations && u.protocol === 'http:')) {
    throw new Error('only_https_allowed');
  }
  if (u.username || u.password) throw new Error('url_credentials_not_allowed');
  const host = u.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') ||
      host.endsWith('.local') || host.endsWith('.internal') ||
      host.endsWith('.home.arpa') || host === 'metadata.google.internal') {
    throw new Error('private_host_not_allowed');
  }
  const port = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
  if (!isPortAllowed(port, u.protocol)) throw new Error('port_not_allowed');
  return { host, port };
}
async function resolvePublicUrl(urlStr, lookupImpl, deadlineMs) {
  let u;
  try { u = new URL(urlStr); } catch (e) { throw new Error('invalid_url'); }
  const { host, port } = checkUrlShape(u);
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('private_ip_not_allowed');
    return { url: u, host, port, addresses: [{ address: host, family: net.isIPv6(host) ? 6 : 4 }] };
  }
  let addrs;
  try {
    addrs = await lookupWithDeadline(host, lookupImpl, deadlineMs);
  } catch (e) { throw new Error(e && e.message === 'dns_timeout' ? 'dns_timeout' : 'dns_failed'); }
  if (!addrs || !addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error('private_ip_not_allowed');
  }
  return { url: u, host, port, addresses: addrs };
}
async function assertPublicUrl(urlStr, lookupImpl, deadlineMs) {
  const r = await resolvePublicUrl(urlStr, lookupImpl, deadlineMs);
  return r.url;
}
// C13: DNS lookup with a hard deadline on EVERY path. The underlying
// resolver cannot be cancelled, so on timeout we abandon the promise
// (its late result is discarded) instead of holding the function.
async function lookupWithDeadline(host, lookupImpl, deadlineMs) {
  const lookup = lookupImpl || ((h) => dns.lookup(h, { all: true, verbatim: true }));
  const budget = Math.max(50, Math.min(Number(deadlineMs) || 4000, 8000));
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('dns_timeout')), budget);
    Promise.resolve().then(() => lookup(host)).then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}
function pinnedGet(target, deadlineMs, maxBytes) {
  return new Promise((resolve, reject) => {
    const { url: u, host, addresses } = target;
    const isHttps = u.protocol === 'https:';
    const lib = isHttps ? https : http;
    const lookup = (hostname, opts, cb) => {
      if (typeof opts === 'function') { cb = opts; opts = {}; }
      if (opts && opts.all) return cb(null, addresses);
      return cb(null, addresses[0].address, addresses[0].family);
    };
    let settled = false;
    const req = lib.request({
      protocol: u.protocol, hostname: host,
      port: u.port ? Number(u.port) : (isHttps ? 443 : 80),
      path: (u.pathname || '/') + u.search,
      method: 'GET', lookup,
      servername: net.isIP(host) ? undefined : host,
      headers: {
        'user-agent': 'JingzhanCommunityBot/1.0 (+station verification)',
        accept: 'application/json,text/html;q=0.8',
        'accept-encoding': 'identity', host: u.host,
      },
    }, (res) => {
      const chunks = []; let total = 0; let truncated = false;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) { truncated = true; finish(); return; } // C15
        chunks.push(chunk);
      });
      res.on('end', finish);
      res.on('error', fail);
      function finish() {
        if (settled) return; settled = true;
        clearTimeout(timer);
        try { res.destroy(); } catch (e) { /* closed */ }
        const headers = {};
        Object.entries(res.headers || {}).forEach(([k, v]) => {
          headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
        });
        resolve({ status: res.statusCode, headers, text: Buffer.concat(chunks).toString('utf8'), truncated });
      }
    });
    const timer = setTimeout(() => {
      const e = new Error('probe_timeout'); e.code = 'probe_timeout';
      req.destroy(e);
    }, Math.max(1, deadlineMs));
    function fail(e) {
      if (settled) return; settled = true;
      clearTimeout(timer); reject(e);
    }
    req.on('error', fail);
    req.end();
  });
}
function raceDeadline(promise, remaining, ctrl) {
  const ms = remaining();
  if (ms <= 0) { if (ctrl) ctrl.abort(); return Promise.reject(new Error('probe_timeout')); }
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (ctrl) ctrl.abort();
        reject(new Error('probe_timeout'));
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
async function readFetchBody(res, maxBytes, remaining, ctrl) {
  let text = ''; let truncated = false; // C15
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = []; let total = 0;
    for (;;) {
      const { done, value } = await raceDeadline(reader.read(), remaining, ctrl);
      if (done) break;
      total += value.length;
      if (total > maxBytes) { truncated = true; try { await reader.cancel(); } catch (e) { /* noop */ } break; }
      chunks.push(Buffer.from(value));
    }
    text = Buffer.concat(chunks).toString('utf8');
  } else if (typeof res.text === 'function') {
    const full = await raceDeadline(res.text(), remaining, ctrl);
    truncated = full.length > maxBytes;
    text = full.slice(0, maxBytes);
  }
  return { status: res.status, headers: res.headers, text, truncated };
}
async function safeGet(urlStr, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs || config.probeTimeoutMs;
  const maxBytes = o.maxBytes || config.probeMaxBytes;
  const deadline = Date.now() + timeoutMs;
  const remaining = () => deadline - Date.now();
  let current = urlStr;
  for (let hop = 0; hop <= 3; hop++) {
    if (remaining() <= 0) throw new Error('probe_timeout');
    let res;
    const skipDns = skipDnsAllowed(o);
    if (o.fetchImpl) {
      // C13: DNS check inside the same deadline as the fetch itself.
      if (!skipDns) await assertPublicUrl(current, o.lookupImpl, remaining());
      else checkUrlShape(new URL(current));
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), remaining());
      try {
        res = await raceDeadline(o.fetchImpl(current, {
          method: 'GET', redirect: 'manual', signal: ctrl.signal,
          headers: { 'user-agent': 'JingzhanCommunityBot/1.0 (+station verification)', accept: 'application/json,text/html;q=0.8' },
        }), remaining, ctrl);
        res = await readFetchBody(res, maxBytes, remaining, ctrl);
      } finally { clearTimeout(timer); }
    } else if (skipDns) {
      const u = new URL(current);
      const { host } = checkUrlShape(u);
      // C13: even the skip path resolves under deadline (was a bare
      // dns.lookup that could hang the function indefinitely).
      const addresses = net.isIP(host)
        ? [{ address: host, family: net.isIPv6(host) ? 6 : 4 }]
        : await lookupWithDeadline(host, o.lookupImpl, remaining());
      res = await pinnedGet({ url: u, host, addresses }, remaining(), maxBytes);
    } else {
      const target = await resolvePublicUrl(current, o.lookupImpl, remaining());
      res = await pinnedGet(target, remaining(), maxBytes);
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers && (typeof res.headers.get === 'function'
        ? res.headers.get('location') : res.headers.location);
      if (!loc || hop === 3) throw new Error('too_many_redirects');
      current = new URL(loc, current).toString();
      continue;
    }
    const headers = {};
    if (res.headers && typeof res.headers.forEach === 'function') {
      res.headers.forEach((v, k) => { headers[String(k).toLowerCase()] = v; });
    } else if (res.headers) {
      Object.entries(res.headers).forEach(([k, v]) => { headers[k.toLowerCase()] = v; });
    }
    return { status: res.status, finalUrl: current, headers, text: res.text || '', truncated: !!res.truncated };
  }
  throw new Error('too_many_redirects');
}
module.exports = {
  safeGet, assertPublicUrl, resolvePublicUrl, isPrivateIp, parseIpv6, BLOCKED_PORTS,
  isPortAllowed, skipDnsAllowed, checkUrlShape,
};
