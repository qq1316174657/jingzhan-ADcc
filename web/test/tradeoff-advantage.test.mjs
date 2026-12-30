// 取舍优势落地专项：A 有优势保留成明确特性 / B 便利换安全加固 / C 豁免维持
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..', '..');
const src = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) pass++; else { fail++; console.log('FAIL', l); } };

const body = src('web/src/body.html');
const m01 = src('web/src/modules/01-core-bridge-state.js');
const m04 = src('web/src/modules/04-checkin-engine.js');
const m06 = src('web/src/modules/06-relogin-daily.js');
const m12 = src('web/src/modules/12-chat-tools-executor.js');
const m17 = src('web/src/modules/17-local-gateway.js');
const bg = src('rust-core/src/bg_engine.rs');
const gw = src('rust-core/src/gateway.rs');
const kit = src('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
const css08 = src('web/src/styles/08-consistency.css');

// A1 未知字段：良性告警、敏感拒绝（含 ckApi 内层）
ok(bg.includes('unknown_sensitive_field'), 'A1 敏感未知字段拒绝码');
ok(bg.includes('ckApi 敏感字段已拒绝') && bg.includes('sensitive_unknown_keys(&c.unknown_fields)'), 'A1 ckApi 内层敏感未知字段同样拒绝');
ok(bg.includes('检测到未识别后台请求字段'), 'A1 良性未知字段只告警兼容');
ok(body.includes('未知字段兼容'), 'A1 设置可见文案');

// A2 重登冷却分级 + 手动绕冷却可见可用
ok(m06.includes('RELOGIN_GITHUB_FIRST_COOLDOWN_MS = 30 * 60 * 1000'), 'A2 首撞30分钟');
ok(m06.includes('RELOGIN_GITHUB_COOLDOWN_MS = 2 * 60 * 60 * 1000'), 'A2 复撞2小时');
ok(m06.includes('linuxdo-password'), 'A2 LinuxDo 同分级');
ok(m04.includes('可点「立即重试」手动绕过冷却'), 'A2 冷却文案明示手动绕过');
ok(src('web/src/modules/02-views-render.js').includes('retryReloginNow'), 'A2 立即重试按钮可见');
ok(body.includes('首撞 30 分钟'), 'A2 设置可见文案');

// A3 复制统一兜底
ok(m01.includes('function copyTextUnified'), 'A3 copyTextUnified 存在');
ok(!/clipboard\.writeText|execCommand\('copy'\)|copyToClipboard/.test(
  ['02-views-render.js','05-connectivity-probe.js','07-station-modals-accounts.js','10-chat-core-sandbox.js','17-local-gateway.js','19-community.js']
    .map((f) => src('web/src/modules/' + f)).join('\n')), 'A3 调用方无旁路复制');
ok(body.includes('复制统一兜底'), 'A3 设置可见文案');

// A4 shell 黑名单强制确认不硬禁
ok(m12.includes('isCatastrophicShellCmd'), 'A4 黑名单判定存在');
ok(m12.includes('必须人工确认后方可执行'), 'A4 命中强制确认文案');
ok(/isCatastrophicShellCmd\(extra\.cmd/.test(m12) && m12.includes('noSessAuto'), 'A4 命中不可免确认但不硬禁');
ok(body.includes('危险命令强制确认'), 'A4 设置可见文案');

// A5 动画数值不动
ok(css08.includes('--dur-detail-in: 800ms'), 'A5 scrim/detail 800ms 不动');
ok(css08.includes('#pageScrim.active'), 'A5 scrim 同变量');
ok(body.includes('动画数值保持'), 'A5 设置可见文案');

// A6 auto_continue usage + 头明示
ok(gw.includes('X-Mirror-Auto-Continue'), 'A6 auto-continue 头明示');
ok(/auto_cont_rounds > 0[\s\S]{0,300}usage/.test(gw) || gw.includes('sum_in'), 'A6 usage 汇总');
ok(body.includes('自动续写明示'), 'A6 设置可见文案');

// B7 LAN TLS 可选真接线：默认关不破坏、开则 LAN 明文拒绝+https+指纹
ok(m17.includes('lanTls: false'), 'B7 lanTls 默认关');
ok(body.includes('gwOptLanTls'), 'B7 设置开关可见');
ok(body.includes('gwTlsFingerprint'), 'B7 指纹展示位');
ok(m17.includes('lanTls: !!gwCfg.lanTls'), 'B7 启动 payload 真下发 lanTls');
ok(/gwLanBaseUrl[\s\S]{0,400}https/.test(m17), 'B7 开 TLS 后局域网地址 https');
ok(m17.includes('tlsFingerprint'), 'B7 指纹回读/复制配置');
ok(gw.includes('lan_tls'), 'B7 Rust 认 lan_tls');
ok(gw.includes('lan_plaintext_forbidden'), 'B7 Rust LAN 明文拒绝码');
ok(gw.includes('tls_fingerprint') || gw.includes('tlsFingerprint'), 'B7 Rust 指纹产出');
ok(gw.includes('tokio_rustls') || gw.includes('TlsAcceptor'), 'B7 Rust 真 TLS 终止');
ok(src('rust-core/Cargo.toml').includes('tokio-rustls'), 'B7 Cargo 依赖 tokio-rustls');

// B8 软件钥自动升硬件 + 删包裹 + 等级明示
ok(kit.includes('upgradeSoftwareVaultIfPossible'), 'B8 自动升硬件扫描');
ok(!kit.includes('preferStableSw'), 'B8 pw 不再固定软件钥');
ok(/remove\(KEY_SW_AES_WRAPPED\)/.test(kit), 'B8 迁移后删软件包裹');
ok(kit.includes('storageLevel'), 'B8 存储等级产出');
ok(kit.includes('swRemaining'), 'B8 软件残余计数产出');
ok(kit.includes('isInsideSecureHardware') || kit.includes('getSecurityLevel'), 'B8 硬件等级实查');
{
  const ctx = { console };
  vm.createContext(ctx);
  const m = m01.match(/function vaultSecurityText[\s\S]*?\n  \}/);
  ok(!!m, 'B8 vaultSecurityText 可提取');
  if (m) {
    vm.runInContext(m[0], ctx);
    ok(/硬件|Keystore/.test(ctx.vaultSecurityText({ softwareFallback: false, storageLevel: 'hardware', swRemaining: 0 })), 'B8 硬件等级文案');
    ok(/软件|降级/.test(ctx.vaultSecurityText({ softwareFallback: true, storageLevel: 'software', swRemaining: 3 })), 'B8 软件等级文案');
    ok(/3/.test(ctx.vaultSecurityText({ softwareFallback: false, storageLevel: 'keystore', swRemaining: 3 })), 'B8 残余条数明示');
  }
}


// 终审 P1-1 B7 证书失败：停旧明文网关 + JS 失败回读 status 如实显示
ok(gw.includes('stoppedPrevious') && gw.includes('tls_cert_failed'), 'P1-1 Rust 证书失败停旧网关回执');
ok(gw.includes('已停止旧网关') && gw.includes('未回落明文'), 'P1-1 Rust 失败明示停旧未回落明文');
{
  const seg = m17.slice(m17.indexOf('function startOrRestartGateway'), m17.indexOf('function stopGateway'));
  ok(seg.includes("callNativeGateway('gateway_status'"), 'P1-1 JS 启动失败回读 gateway_status');
  ok(seg.includes('stillRunning') && seg.includes('仍在运行'), 'P1-1 JS 旧网关仍跑如实显示');
  ok(seg.includes('明文，未启用 TLS'), 'P1-1 JS 仍明文运行时明示');
  ok(!/gwRuntime\.running = false;\s*syncGwUiAll\(\);\s*if \(!silent\) tipMsg\(\(res/.test(seg), 'P1-1 JS 失败不再无条件置 running=false');
}
ok(body.includes('SAN') && body.includes('局域网 IP') && body.includes('pinning'), 'Q UI 明说自签须 pinning 与局域网 IP SAN');
ok(m17.includes('SAN') && m17.includes('局域网 IP') && m17.includes('pinning'), 'Q 开启确认明说自签须 pinning 与局域网 IP SAN');

// 终审 P1-2 B8 unknown 不假报硬件、keystore 非硬件级
{
  const ctx = { console };
  vm.createContext(ctx);
  const m = m01.match(/function vaultSecurityText[\s\S]*?\n  \}/);
  if (m) {
    vm.runInContext(m[0], ctx);
    const unk = ctx.vaultSecurityText({ softwareFallback: false, storageLevel: 'unknown', swRemaining: 0 });
    ok(unk.includes('加密等级未确认'), 'P1-2 unknown 显示加密等级未确认');
    ok(!unk.includes('硬件加密正常') && !unk.includes('（硬件级）'), 'P1-2 unknown 不假报硬件');
    const ks = ctx.vaultSecurityText({ softwareFallback: false, storageLevel: 'keystore', swRemaining: 0 });
    ok(ks.includes('软件级 Keystore') && ks.includes('非硬件级') && !ks.includes('硬件加密正常'), 'P1-2 keystore 级不等于 hardware 级');
    const miss = ctx.vaultSecurityText({ softwareFallback: false, swRemaining: 0 });
    ok(miss.includes('加密等级未确认') && !miss.includes('硬件加密正常'), 'P1-2 缺等级同样未确认不假报');
    const hw = ctx.vaultSecurityText({ softwareFallback: false, storageLevel: 'hardware', swRemaining: 0 });
    ok(hw.includes('硬件级'), 'P1-2 hardware 仍明示硬件级');
  }
}

// P2 B8 迁移落盘前复核原值（并发新值不被旧迁移覆盖）
ok(kit.includes('落盘前复核原值'), 'P2 迁移落盘前复核原值注释/实现');
ok((kit.match(/\.equals\(sp\.getString\(e\.getKey\(\), null\)\)/g) || []).length >= 2, 'P2 两处 prefs 迁移均复核原值');
ok(kit.includes('raw.equals(sp.getString(key, null))'), 'P2 读路径迁移复核原值');

// C signing 豁免 + C18 强信号 sync 一致（部署待扫码，不在本包部署）
const signingPath = process.env.KEYSTORE_PATH || path.join(pkg, 'signing/release.keystore');
if (process.env.KEYSTORE_PATH || fs.existsSync(signingPath)) {
  ok(fs.existsSync(signingPath) && fs.statSync(signingPath).size > 0, 'C 构建脚本所用签名文件可用（支持外置签名）');
} else {
  console.log('SKIP C 构建脚本所用签名文件可用（clean checkout 不含私钥，CI 经 KEYSTORE_BASE64/KEYSTORE_PATH 注入）');
}
const verify = src('cloudbase/community-cloud/lib/verify.js');
ok(verify.includes('dualStrongFingerprint') && verify.includes('configFieldRichness'), 'C18 强信号在 lib');
for (const fn of fs.readdirSync(path.join(pkg, 'cloudbase/community-cloud/functions'))) {
  const p = path.join(pkg, 'cloudbase/community-cloud/functions', fn, '_lib/verify.js');
  if (fs.existsSync(p)) ok(fs.readFileSync(p, 'utf8') === verify, 'C18 sync 一致 ' + fn);
}

console.log(`tradeoff-advantage: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
