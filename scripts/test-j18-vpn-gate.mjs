#!/usr/bin/env node
// J-18 VPN gate regression: VPN/proxy presence must NOT blanket-allow
// private DNS answers for arbitrary public hostnames (DNS rebinding).
// Allowed paths only:
//  - Fake-IP answers (198.18/15, sing-box fc00::/18, mihomo fdfe:dcba:9876::/64)
//    pass per-address in Rust filter_resolved_addrs / is_fake_ip, with
//    allowPrivate=false; true private answers (192.168/10/172.16/ULA/CGNAT)
//    are filtered/blocked there (cargo unit tests cover the address logic).
//  - User-configured station origins under VPN/proxy (DB row exists).
//  - Explicit private-host opt-in three-condition gate (privateHostGate).
//  - Gateway routes: allowPrivate rechecked natively in gatewayInvoke
//    (JS opt-in || isUserConfiguredStationUrl || isVpnConfiguredStationAllowed);
//    http/socks route with empty/invalid proxySpec is removed + proxyInvalid,
//    never silently direct (Rust empty proxySpec = no_proxy).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const wk = read('native-patch/src/com/adcc/relaypreview/WorkspaceKit.java');
const ma = read('native-patch/src/com/adcc/relaypreview/MainActivity.java');
const kit = read('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const httpRs = read('rust-core/src/http.rs');
const secRs = read('rust-core/src/security.rs');

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } };

// Blanket VPN allow is gone.
ok(!wk.includes('isVpnPublicHostAllowed'), 'old blanket isVpnPublicHostAllowed removed from WorkspaceKit');
ok(!ma.includes('isVpnPublicHostAllowed'), 'old blanket isVpnPublicHostAllowed removed from MainActivity');

// Narrowed gate exists and requires a configured station origin.
ok(wk.includes('isVpnConfiguredStationAllowed'), 'narrowed isVpnConfiguredStationAllowed exists');
ok(/isVpnConfiguredStationAllowed[\s\S]{0,1200}isConfiguredStationOrigin/.test(wk),
  'VPN allow requires configured station origin');
ok(kit.includes('public static boolean isConfiguredStationOrigin'),
  'MirrorNativeKit exposes configured-station origin check');
ok(/isConfiguredStationOrigin[\s\S]{0,400}dbStationRowForOrigin/.test(kit),
  'configured check is backed by stations DB row');
ok((ma.match(/isVpnConfiguredStationAllowed/g) || []).length >= 2,
  'MainActivity call sites use narrowed gate (incl. gatewayInvoke native recheck)');
// Gateway route allowPrivate native recheck: JS explicit opt-in OR
// user-configured station OR VPN+configured station. JS alone no longer
// decides, and VPN alone never blanket-allows.
ok(/r\.put\("allowPrivate", r\.optBoolean\("allowPrivate", false\)\s*\|\| WorkspaceKit\.isUserConfiguredStationUrl\(MainActivity\.this, apiBase\)\s*\|\| WorkspaceKit\.isVpnConfiguredStationAllowed\(MainActivity\.this, apiBase\)\)/.test(ma),
  'gatewayInvoke allowPrivate = JS opt-in || isUserConfiguredStationUrl || isVpnConfiguredStationAllowed');
ok(!ma.includes('explicit JS opt-in only'), 'old JS-opt-in-only gateway allowPrivate removed');
// http/socks proxySpec empty/invalid must never silently go direct
// (Rust treats empty proxySpec as direct/no_proxy): route is removed
// and surfaced as proxyInvalid in the reply.
ok(ma.includes('isValidGatewayProxySpec'), 'gateway proxySpec validator exists');
ok(/proxyInvalidRoutes\.put\(bad\);\s*routes\.remove\(i\);/.test(ma),
  'proxy-invalid route removed before Rust, not kept with empty spec');
ok(ma.includes('ro3.put("proxyInvalidRoutes", proxyInvalidRoutes)'),
  'proxyInvalidRoutes surfaced in gateway reply');
ok(ma.includes('gateway_payload_invalid'),
  'routes transform failure returns explicit error, never raw payload fallthrough');
ok(/"http"\.equals\(scheme\)/.test(ma) && ma.includes('socks5h') && ma.includes('u.getUserInfo() == null'),
  'proxySpec scheme/host/port/userinfo validated');
ok((wk.match(/isVpnConfiguredStationAllowed/g) || []).length >= 2,
  'WorkspaceKit fetchFull uses narrowed gate');

// Literal private hosts still never pass the VPN gate.
ok(/isVpnConfiguredStationAllowed[\s\S]{0,600}isDisallowedHostLiteral/.test(wk),
  'literal private host rejected in VPN gate');

// Three-condition opt-in gate untouched.
ok(kit.includes('public static boolean privateHostGate'), 'privateHostGate retained');
ok(wk.includes('MirrorNativeKit.privateHostGate(ctx, rawUrl, null)'),
  'isUserConfiguredStationUrl still routes through privateHostGate');

// Rust per-address filtering: fake-ip allowed, private filtered.
ok(secRs.includes('oct[0] == 198'), 'Rust fake-ip 198.18/15 recognised');
ok(secRs.includes('0xfdfe'), 'Rust mihomo fake-ip v6 recognised');
ok(httpRs.includes('fn filter_resolved_addrs'), 'Rust per-address filter retained');
ok(httpRs.includes('test_filter_resolved_addrs_mixed_fake_and_ula'),
  'Rust mixed fake/private filter test retained');

// I1: streaming + background paths also use the narrowed VPN gate.
ok(/boolean allowLan = isUserConfiguredStationUrl\(ctx, url\)\s*\|\| isVpnConfiguredStationAllowed\(ctx, url\)/.test(wk),
  'I1 WorkspaceKit streaming allowLan includes VPN configured-station gate');
ok(/req\.put\("allowPrivate", WorkspaceKit\.isUserConfiguredStationUrl\(ctx, siteUrl\)\s*\|\| WorkspaceKit\.isVpnConfiguredStationAllowed\(ctx, siteUrl\)\)/.test(kit),
  'I1 MirrorNativeKit background allowPrivate includes VPN configured-station gate');
console.log(`J-18 VPN gate: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
