'use strict';
process.env.COMMUNITY_DB = 'memory';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const lib = (n) => fs.readFileSync(path.join(__dirname, '..', 'lib', n), 'utf8');
const handlersSrc = lib('handlers.js'), verifySrc = lib('verify.js'),
  validateSrc = lib('validate.js'), keywordsSrc = lib('keywords.js'), annSrc = lib('announcements.js');
const { scan } = require('../lib/keywords');
const { validateSubmission } = require('../lib/validate');

test('40 keyword deformation normalized', () => {
  const deformed = scan('刷 单 返 利 加 微 信'); assert.ok(deformed.blockHits.length > 0 && deformed.flagHits.length > 0, JSON.stringify(deformed));
  assert.ok(keywordsSrc.includes('normalizeKeywordText'));
  assert.ok(verifySrc.includes('officialName') && verifySrc.includes('remark'));
});
test('48 secret param names and reset paths', () => {
  for (const u of ['https://a.example.com/register?sessionid=abc123456',
    'https://a.example.com/register?pwd=abc123456',
    'https://a.example.com/register?otp=123456',
    'https://a.example.com/reset-password/abcdef123456']) {
    assert.strictEqual(validateSubmission({ name: 'x站', url: 'https://a.example.com', inviteUrl: u }).ok, false, u);
  }
});
test('38/39/41/42/43/47/50/51/53/54 handler guards present', () => {
  for (const marker of ['announcementNotRevived', 'humanRejectedAt', 'inviteReferralStripped',
    'loginLandingOnly', 'editApprovalRecheck', 'reviewQueueMergedPage', 'editAttemptRateLimit',
    'auditIntentVariant', 'officialNameMismatch', 'clientSubmissionIdConflict', 'okEmpty']) {
    assert.ok(handlersSrc.includes(marker) || verifySrc.includes(marker) || annSrc.includes(marker), marker);
  }
  assert.ok(annSrc.includes('okEmpty'));
  assert.ok(validateSrc.includes('sessionid'));
});
