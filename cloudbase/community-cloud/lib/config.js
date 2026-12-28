'use strict';
// All secrets / tunables come from environment variables. Nothing secret is
// hard-coded here; see .env.example for the full list.
// C41: every numeric tunable is clamped to a safe ceiling; a mis-typed
// huge value (extra zeros) must not silently disable a cap / blow a
// budget. Clamping warns loudly instead of failing the function.
function intClamped(name, dflt, max) {
  const v = parseInt(process.env[name] || '', 10);
  if (!Number.isFinite(v) || v <= 0) return dflt;
  if (max && v > max) {
    console.warn('[config] ' + name + '=' + v + ' exceeds safe ceiling ' + max + ', clamped');
    return max;
  }
  return v;
}
function bool(name, dflt) {
  const v = (process.env[name] || '').toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return dflt;
}
// C14: explicit probe-port whitelist beyond 80/443 (comma separated).
// Empty = only 80/443 are ever connected to.
function portList(name) {
  return String(process.env[name] || '').split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n) && n > 0 && n < 65536 && n !== 80 && n !== 443);
}
module.exports = {
  intClamped,
  // Secrets (set in CloudBase console -> function -> environment variables)
  adminToken: process.env.COMMUNITY_ADMIN_TOKEN || '',
  // Separate human-only token: reviewer=human must present this in addition
  // to the admin token, so automation holding only the admin token cannot
  // self-report as human to bypass the invite-domain human gate. Must differ
  // from adminToken; unset = human review unavailable (fail closed).
  humanToken: process.env.COMMUNITY_HUMAN_TOKEN || '',
  ipSalt: process.env.COMMUNITY_IP_SALT || '',
  envId: process.env.COMMUNITY_ENV_ID || '',
  // Behaviour
  // User decision 2026-12-22: verify-pass auto-lists, anything else
  // (profanity/ad/phishing/shortener/mismatch/timeout) goes to human
  // review; Muse patrols the queue + listed content. Env=false is
  // the kill switch back to fully manual review.
  autoApprove: bool('COMMUNITY_AUTO_APPROVE', true),
  allowHttpStations: bool('COMMUNITY_ALLOW_HTTP_STATIONS', false),
  allowedProbePorts: portList('COMMUNITY_ALLOWED_PROBE_PORTS'),
  // Rate limits for submissions (per hashed IP and per hashed device id)
  ratePerHour: intClamped('COMMUNITY_RATE_PER_HOUR', 3, 1000),
  ratePerDay: intClamped('COMMUNITY_RATE_PER_DAY', 10, 10000),
  rateGlobalPerHour: intClamped('COMMUNITY_RATE_GLOBAL_PER_HOUR', 200, 100000),
  // C17: reserve slice of the global bucket only for verified traffic
  // (device with an already-listed submission), so a flood of fresh
  // anonymous submissions cannot 429 known contributors out.
  rateGlobalVerifiedReservePerHour: intClamped('COMMUNITY_RATE_GLOBAL_VERIFIED_RESERVE_PER_HOUR', 50, 100000),
  // Outbound probing budgets
  probeTimeoutMs: intClamped('COMMUNITY_PROBE_TIMEOUT_MS', 6000, 30000),
  // Submit-time verify budget: function timeout is 60s (cloudbaserc,
  // C19), but submit must still answer fast; the row is stored BEFORE
  // verify and an overrun degrades to needs_human, never a failure.
  submitVerifyBudgetMs: intClamped('COMMUNITY_SUBMIT_VERIFY_BUDGET_MS', 1200, 10000),
  probeMaxBytes: intClamped('COMMUNITY_PROBE_MAX_BYTES', 262144, 5242880),
  announceBatchSize: intClamped('COMMUNITY_ANNOUNCE_BATCH_SIZE', 50, 500),
  announceConcurrency: intClamped('COMMUNITY_ANNOUNCE_CONCURRENCY', 5, 50),
  announceMaxContentChars: intClamped('COMMUNITY_ANNOUNCE_MAX_CONTENT_CHARS', 4000, 100000),
  // Notices longer than this are long product intros: summary only.
  announceShortMaxChars: intClamped('COMMUNITY_ANNOUNCE_SHORT_MAX_CHARS', 600, 10000),
  // Announcement ingestion caps (station-controlled content)
  announceMaxItemsPerStation: intClamped('COMMUNITY_ANNOUNCE_MAX_ITEMS', 20, 200),
  // registerClick anti-brush caps (counted clicks only)
  clickPerIpTargetPerDay: intClamped('COMMUNITY_CLICK_PER_IP_TARGET_DAY', 5, 10000),
  clickPerDevicePerDay: intClamped('COMMUNITY_CLICK_PER_DEVICE_DAY', 30, 100000),
  clickPerTargetPerHour: intClamped('COMMUNITY_CLICK_PER_TARGET_HOUR', 300, 1000000),
  // Same-activity cap per IP (device cap is 3; IP gets NAT headroom)
  activitySharePerIp: intClamped('COMMUNITY_ACTIVITY_SHARE_PER_IP', 5, 1000),
  // Edit-resubmit caps per submission (user 2026-12-24): editing re-runs
  // the full verify/review pipeline, so cap edits per hour/day to stop
  // queue flooding while leaving room to fix a rejected edit.
  editPerHour: intClamped('COMMUNITY_EDIT_PER_HOUR', 5, 1000),
  editPerDay: intClamped('COMMUNITY_EDIT_PER_DAY', 20, 10000),
  // Approve-time verify-report freshness: older than this, Muse cannot
  // approve on the stale report (human with rationale still can).
  verifyStaleDays: intClamped('COMMUNITY_VERIFY_STALE_DAYS', 7, 365),
  // reviewQueue brute-force / flood guard (DB buckets, C12)
  reviewFailPer10Min: intClamped('COMMUNITY_REVIEW_FAIL_PER_10MIN', 10, 10000),
  reviewPer10Min: intClamped('COMMUNITY_REVIEW_PER_10MIN', 600, 100000),
  // fetchAnnouncements cooldown (DB lock doc, C42; timer runs every 2h).
  fetchCooldownMs: intClamped('COMMUNITY_FETCH_COOLDOWN_MINUTES', 10, 1440) * 60e3,
  // C09: station claim stale window (owner stuck in 'received').
  claimStaleMinutes: intClamped('COMMUNITY_CLAIM_STALE_MINUTES', 15, 1440),
  // C26: approved-but-not-listed crash recovery window.
  approvedStuckMinutes: intClamped('COMMUNITY_APPROVED_STUCK_MINUTES', 15, 1440),
};
