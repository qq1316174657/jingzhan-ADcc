'use strict';
// Announcement fetching per station type. Candidate endpoints are tried in
// order and every known payload shape is normalised to
// {title, content, publishedAt, sourceUrl}. Shapes:
//  New API:  GET /api/notice -> {success,data:"<markdown/html string>"}
//            GET /api/status -> {success,data:{announcements:[{content,publishDate,type}]}}
//  Sub2API:  GET /api/v1/announcements -> {code:0,data:[{title,content,created_at}]}
//            (public availability varies by deployment; failures are recorded,
//             never fabricated)
const { safeGet } = require('./safeFetch');
const { stripHtml, clampStr, sha256 } = require('./util');
const { joinUrl, tryJson } = require('./verify');
const { hasSecretText } = require('./validate');
const { findProfanity } = require('./profanity');
const keywords = require('./keywords');
const { sameSiteDomain } = require('./util');
const config = require('./config');

// Station notices are usually Markdown (New API /api/notice returns a whole
// Markdown document). stripHtml alone left "# **AiCode** ..." raw in the
// feed and the title was the first 40 chars of that raw text. Clean to
// plain readable text, preserving line breaks and link targets.
// v10-B09: Match real HTML tags/comments only (starting with ASCII tag name or <!--),
// never arbitrary `< ... >` math comparisons such as `积分 < 100 且签到天数 > 7`.
const REAL_HTML_TAG_RE = /<\/[a-zA-Z][a-zA-Z0-9:-]*\s*>|<[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[a-zA-Z_:][a-zA-Z0-9_.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>|<!--[\s\S]*?-->/g;
const DANGEROUS_TAG_RE = /<(?:script|style|iframe|object|embed|svg)\b[\s\S]*?<\/(?:script|style|iframe|object|embed|svg)>|<\/?(?:script|style|iframe|object|embed|svg)\b[^>]*>/gi;

function cleanAnnouncementText(raw, opts) {
  let s = String(raw == null ? '' : raw);
  if (opts && opts.plainText) {
    // Plain-text activity descriptions preserve math comparisons and user punctuation verbatim
    // while still neutralizing dangerous HTML script/style blocks.
    s = s.replace(DANGEROUS_TAG_RE, ' ').replace(/\r\n?/g, '\n');
    const plainLines = s.split('\n').map((line) => line.replace(/[ \t]{2,}/g, ' ').trim());
    return plainLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|h[1-6]|tr|blockquote)\s*>/gi, '\n')
    .replace(REAL_HTML_TAG_RE, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(REAL_HTML_TAG_RE, ' ');
  s = s.replace(/```[^\n]*\n?/g, '\n').replace(/~~~/g, '');
  const lines = s.split(/\r?\n/).map((line) => {
    let l = line.trim();
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(l)) return '';
    if (/^\|?[\s:|-]+\|?$/.test(l) && l.includes('-')) return ''; // table separator
    l = l.replace(/^#{1,6}\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/^[-*+]\s+/, '· ')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)[^)]*\)/g,
        (m, text, url) => (text.trim() === url ? url : text.trim() + '（' + url + '）'))
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1').replace(/~~([^~]+)~~/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\|/g, ' ')
      .replace(/\s+/g, ' ').trim();
    return l;
  });
  return lines.filter((l, i, a) => l || (i > 0 && a[i - 1])).join('\n').trim();
}
function truncateTitle(s, max) {
  const v = String(s || '').replace(/\s+/g, ' ').trim();
  const m = max || 60;
  return v.length > m ? v.slice(0, m - 1).trim() + '…' : v;
}
function announcementTitle(title, content, opts) {
  const t = cleanAnnouncementText(title, opts).split('\n')[0] || '';
  const first = cleanAnnouncementText(content, opts).split('\n').find((l) => l.trim()) || '';
  // Legacy rows: title was the first 40 chars of raw Markdown content, so it
  // starts with the cleaned first line plus the next sentence. Prefer the
  // first line (e.g. the "# AiCode" heading) over that run-on title.
  if (first && first.length <= 60 && t && t !== first && t.startsWith(first)) return first;
  if (t) return truncateTitle(t, 60);
  return truncateTitle(first, 60);
}

// List view shows title + short summary only (user 2026-12-23: 公告太长);
// full text is fetched per-item for the detail sheet. Summary drops a
// leading line that merely repeats the title (e.g. "# AiCode" heading),
// flattens line breaks, and truncates with an ellipsis.
const ANNOUNCE_SUMMARY_MAX = 90;
function announcementSummary(title, content, maxOrOpts, opts) {
  const o = (maxOrOpts && typeof maxOrOpts === 'object') ? maxOrOpts : (opts || undefined);
  const m = (typeof maxOrOpts === 'number' && maxOrOpts > 0)
    ? maxOrOpts
    : ((o && typeof o.max === 'number' && o.max > 0) ? o.max : ANNOUNCE_SUMMARY_MAX);
  const t = announcementTitle(title, content, o);
  let lines = cleanAnnouncementText(content, o).split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1 && t && lines[0] === t) lines = lines.slice(1);
  const s = lines.join(' ').replace(/\s+/g, ' ').trim();
  return s.length > m ? s.slice(0, m - 1).trim() + '…' : s;
}

function normaliseItems(raw, station) {
  const items = [];
  const seenKeys = new Set();
  const maxItems = config.announceMaxItemsPerStation || 20;
  const push = (title, content, publishedAt) => {
    // Per-station item cap: a station returning thousands of notices must
    // not flood the announcements collection / public feed in one sweep.
    if (items.length >= maxItems) return;
    const full = clampStr(cleanAnnouncementText(content), config.announceMaxContentChars);
    if (!full) return;
    const t = announcementTitle(title, full);
    // Only short notices are collected whole (user 2026-12-23): a long
    // product-intro document from /api/notice must not be republished
    // entire — keep just its short summary as the stored content.
    const shortMax = config.announceShortMaxChars || 600;
    const c = full.length > shortMax ? announcementSummary(t, full) : full;
    // Station-controlled announcement text goes to the public feed
    // unreviewed; screen it like a submission. Secret-shaped, profane, or
    // phishing/scam block-word notices are dropped, never republished.
    // (Flag-tier promo words like 充值返 are normal station notices and
    // stay.) Read-time filtering is the second line.
    if (hasSecretText(t, c) || findProfanity(t) || findProfanity(c)) return;
    if (keywords.scan(t + ' ' + c).blockHits.length) return;
    const dedupeKey = sha256(station._id + '|' + t + '|' + c);
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    // Future-dated notices would pin themselves atop a time-ordered feed;
    // clamp anything beyond a small clock-skew allowance to null.
    let pub = null;
    if (publishedAt && !Number.isNaN(Date.parse(publishedAt))) {
      const ms = Date.parse(publishedAt);
      pub = ms <= Date.now() + 3600e3 ? new Date(ms).toISOString() : null;
    }
    items.push({
      kind: 'station', stationId: station._id, stationName: station.officialName || station.systemName || station.name,
      title: t, content: c, publishedAt: pub, dedupeKey,
    });
  };
  if (typeof raw === 'string') { push('', raw, null); return items; }
  const list = Array.isArray(raw) ? raw
    : Array.isArray(raw && raw.items) ? raw.items
    : Array.isArray(raw && raw.announcements) ? raw.announcements : [];
  list.slice(0, (config.announceMaxItemsPerStation || 20) * 5).forEach((it) => {
    if (typeof it === 'string') push('', it, null);
    else if (it && typeof it === 'object') {
      push(it.title || it.subject || '', it.content || it.body || it.text || '',
        it.publishDate || it.published_at || it.created_at || it.createdAt || it.date);
    }
  });
  return items;
}

async function fetchStationAnnouncements(station, deps) {
  const d = deps || {};
  const fetchOpts = { fetchImpl: d.fetchImpl, skipDnsCheck: !!d.skipDnsCheck };
  const candidates = station.type === 'sub2api'
    ? ['/api/v1/announcements', '/api/notice']
    : ['/api/notice', '/api/status', '/api/v1/announcements'];
  const errors = [];
  let okEmptySource = null;
  for (const path of candidates) {
    try {
      const r = await safeGet(joinUrl(station.url, path), fetchOpts);
      if (r.status !== 200) { errors.push(path + ' HTTP ' + r.status); continue; }
      // C15: truncated payload is incomplete evidence; never ingest half
      // a notice (JSON parse would usually fail, but a truncated string
      // payload could otherwise publish a cut-off announcement).
      if (r.truncated) { errors.push(path + ' truncated'); continue; }
      // Announcements must come from the station's own domain: an endpoint
      // redirecting cross-domain would let a third party publish into the
      // feed under this station's name.
      if (r.finalUrl && !sameSiteDomain(r.finalUrl, station.url)) {
        errors.push(path + ' redirect_cross_domain'); continue;
      }
      const j = tryJson(r.text);
      if (!j) { errors.push(path + ' non-json'); continue; }
      const payload = j.data !== undefined ? j.data : j;
      const items = normaliseItems(payload, station)
        .map((it) => Object.assign(it, { sourceUrl: joinUrl(station.url, path) }));
      if (items.length) return { items, source: path, errors };
      // okEmpty: explicit successful empty payload (data:"" / [] /
      // {announcements:[]}) is evidence the station cleared notices,
      // distinct from failure/non-json/blocked-content emptiness.
      const explicitEmpty = payload === '' || (Array.isArray(payload) && payload.length === 0)
        || (payload && typeof payload === 'object'
          && ((Array.isArray(payload.announcements) && payload.announcements.length === 0)
            || (Array.isArray(payload.items) && payload.items.length === 0)));
      if (explicitEmpty && !okEmptySource) okEmptySource = path;
      errors.push(path + ' empty');
    } catch (e) { errors.push(path + ' ' + e.message); }
  }
  if (okEmptySource) return { items: [], okEmpty: true, source: okEmptySource, errors };
  return { items: [], source: null, errors };
}
module.exports = { fetchStationAnnouncements, normaliseItems, cleanAnnouncementText, announcementTitle, announcementSummary, ANNOUNCE_SUMMARY_MAX };
