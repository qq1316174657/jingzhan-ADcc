import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const m01 = read('web/src/modules/01-core-bridge-state.js');
const m03 = read('web/src/modules/03-adapters-refresh.js');
const m09 = read('web/src/modules/09-native-ops-backup.js');
const coreJs = read('web/src/native/checkin-page-core.js');
const pkgJson = JSON.parse(read('web/package.json'));
const viteCfg = read('web/vite.config.ts');
const ma = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const mnk = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const bre = read('native-patch/src/com/adcc/relaypreview/BgReloginExecutor.java');
const errPol = read('rust-core/src/gateway/error_policy.rs');
const gwTests = read('rust-core/src/gateway/tests.rs');

// JZ-01: Detail clear & save custom headers route through splitAndStoreStationCustomHeaders and verify Vault delete
assert.ok(m01.includes('splitAndStoreStationCustomHeaders(st, null)')
  && m01.includes('splitAndStoreStationCustomHeaders(st, clean)')
  && m01.includes('st.hasSensitiveHeaders = false;')
  && m03.includes('st._hdrVaultClearFailed = true;')
  && ma.includes('public boolean deleteStationSensitiveHeaders(String stationId)')
  && mnk.includes('public static boolean deleteStationSensitiveHeaders(Context ctx, String stationId)'),
  'JZ-01: Detail custom header clear & save delete/verify native Vault');

// JZ-02: Sensitive header family + fail-closed unknown keys + strict public allowlist in ordinary backups
const fn03Start = m03.indexOf('var PUBLIC_CUSTOM_HEADER_ALLOWLIST =');
const fn03End = m03.indexOf('function sanitizeCustomHeaders(', fn03Start);
assert.ok(fn03Start > 0 && fn03End > fn03Start, 'JZ-02 block located');
const hdrCtx = {};
vm.runInNewContext(m03.slice(fn03Start, fn03End), hdrCtx);
for (const sensKey of ['Authorization', 'X-Session-Id', 'X-Password', 'X-Cookie', 'Set-Cookie', 'X-Credential', 'X-Opaque-Custom-Secret', 'X-Auth-Ticket']) {
  assert.equal(hdrCtx.isSensitiveHeaderKey(sensKey), true, `JZ-02 must classify ${sensKey} as sensitive`);
  assert.equal(hdrCtx.isPublicAllowlistedHeaderKey(sensKey), false, `JZ-02 must reject ${sensKey} from public allowlist`);
}
for (const pubKey of ['User-Agent', 'Accept', 'Content-Type', 'Anthropic-Version', 'OpenAI-Beta']) {
  assert.equal(hdrCtx.isSensitiveHeaderKey(pubKey), false, `JZ-02 keeps ${pubKey} public`);
  assert.equal(hdrCtx.isPublicAllowlistedHeaderKey(pubKey), true, `JZ-02 allowlists ${pubKey}`);
}
assert.ok(m09.includes('isPublicAllowlistedHeaderKey(k)'), 'JZ-02 publicBackupHeaders enforces explicit allowlist');

// JZ-03: Atomic WebDAV config + Vault password transaction with rollback & frontend readback verification
assert.ok(mnk.includes('static final Object WEBDAV_CFG_LOCK = new Object();')
  && mnk.includes('public static boolean saveWebDavConfig(')
  && mnk.includes('restoreVaultSlotBestEffort(ctx, "sys:webdav_pass", prevPass)')
  && ma.includes('public boolean saveWebDavConfigEx(')
  && m09.includes('if (!saveOk)') && m09.includes('WebDAV 目标回读不一致'),
  'JZ-03: Atomic WebDAV save with Vault rollback & JS readback verification');

// JZ-04: Single-read immutable encPass snapshot under WEBDAV_CFG_LOCK + _wdBusy UI guard
assert.ok(ma.includes('synchronized (MirrorNativeKit.WEBDAV_CFG_LOCK)')
  && ma.includes('MirrorNativeKit.webdavUpload(\n                                MainActivity.this, root.toString(2), encPassSnapshot')
  && mnk.includes('String encPassSnapshot, boolean requireEncrypted')
  && mnk.includes('备份含敏感凭据但加密口令为空，已中止明文上传')
  && m09.includes("typeof _wdBusy !== 'undefined' && _wdBusy"),
  'JZ-04: WebDAV upload locks and passes immutable encPassSnapshot with fail-closed guard');

// JZ-05: Exact normalized HTTPS origin for password autofill (no cross-port, no bare<->www)
assert.ok(ma.includes('static boolean isExactOriginForPw(String urlOrOriginA, String urlOrOriginB)')
  && ma.includes('isExactOriginForPw(boundOrigin, reqOrigin)')
  && ma.includes('isExactOriginForPw(webLoginOrigin, curUrl)')
  && bre.includes('MainActivity.isExactOriginForPw(boundOrigin, siteOrigin)')
  && bre.includes('MainActivity.isExactOriginForPw(fSiteOrigin, curUrl)')
  && ma.includes('function sameSite(curOrig,curHost,expected)')
  && !ma.includes("a=a.replace(/^www\\\\./,'')"),
  'JZ-05: Password autofill strictly requires exact origin across Java & LOGIN_PW_JS');

// JZ-06: Patched Vite >= 6.4.6 + loopback bind + vulnerable lockfile removed
assert.ok(String(pkgJson.devDependencies.vite || '').includes('6.4.6')
  && viteCfg.includes("host: '127.0.0.1'")
  && !fs.existsSync(path.join(ROOT, 'web/package-lock.json')),
  'JZ-06: Vite upgraded to ^6.4.6, loopback bound, stale lockfile removed');

// JZ-07: Gateway redact_upstream_error scrubs route.custom_headers secret values + Rust unit test
assert.ok(errPol.includes('for (hk, hv) in &r.custom_headers')
  && errPol.includes('custom_secrets.sort_by(|a, b| b.len().cmp(&a.len()));')
  && gwTests.includes('fn test_redact_upstream_error_scrubs_custom_header_secret_values()'),
  'JZ-07: Rust gateway error redaction covers non-public custom header values');

// JZ-R01: Check-in injected scripts strictly compare exact origin for iframe top-level navigation
assert.ok(coreJs.includes("var o1=(location.origin||'').toLowerCase(),o2=(pu.origin||'').toLowerCase();return (o1&&o2&&o1===o2)?1:0;")
  && !coreJs.includes('return regDom(h1)===regDom(h2)?1:0;'),
  'JZ-R01: Check-in iframe navigation strictly checks exact origin');

console.log('security-audit-jz01-jz07 8/8');
