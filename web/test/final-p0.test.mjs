// 最终包 P0/P1 对抗性红测试：bgCapable 字段路径/官方同步降级、社区
// tombstone 误杀新版、spec 信任起点、detect 真匿名、spUnsupported 下沉、
// listedHash 原生核对+落盘重验、TierA/B bgAllowed 原生同步表、bgVerdict 剥 already。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..', '..');
const src = (rel) => fs.readFileSync(path.join(pkg, rel), 'utf8');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) pass++; else { fail++; console.log('FAIL', l); } };

function loadModule(extra) {
  const store = {};
  const sb = {
    console, URL, Date, JSON, Math, Promise, setTimeout, clearTimeout,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    document: { getElementById: () => null },
    stations: [],
    esc: (s) => String(s == null ? '' : s),
    tipMsg: () => {}, saveStations: () => {}, pushLocalDiag: () => {},
  };
  Object.assign(sb, extra || {});
  sb.window = sb;
  vm.createContext(sb);
  vm.runInContext(src('web/src/modules/20-checkin-plugins.js'), sb);
  sb.__store = store;
  return sb;
}
function basePack(over) {
  const p = {
    schemaVersion: 1, id: 'demo-pack', name: 'Demo', version: '2.0.0', author: 'x',
    bgCapable: true, bg: { api: true }, permissions: ['checkin', 'balance', 'models'],
    match: { domains: ['demo.example.com'], priority: 10,
      detect: { request: { method: 'GET', path: '/auth/status' },
                expect: { statusIn: [200], jsonPath: 'ok', exists: true } } },
    auth: { vars: { webToken: { source: 'session' } },
            defaultHeaders: { Authorization: 'Bearer ${auth.webToken}' } },
    metrics: { balance: { request: { method: 'GET', path: '/api/user/self' },
               paths: ['data.quota'], scale: 0.000002, currency: 'USD' } },
    checkin: { mode: 'api',
      status: { request: { method: 'GET', path: '/api/user/checkin' },
                claimedWhen: 'resp.data.checked_in == true',
                uncheckedWhen: 'resp.data.checked_in == false' },
      pipeline: [{ id: 'claim', request: { method: 'POST', path: '/api/user/checkin', body: '{}' },
                   okWhen: 'resp.success == true' }] },
    evidence: { requireBalanceDelta: true, confirmByStatusRecheck: true },
  };
  return Object.assign(p, over || {});
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---- P0-1 bgCapable 顶层路径：原生 syncPacks 不许读 checkin.bgCapable ----
{
  const java = src('native-patch/src/com/adcc/relaypreview/StationPackNative.java');
  ok(!/checkin\.optBoolean\("bgCapable"/.test(java), 'P0 syncPacks 不读 checkin.bgCapable');
  ok(/pack\.optBoolean\("bgCapable"/.test(java), 'P0 syncPacks 读顶层 pack.bgCapable');
  // 官方包同步不降级：原生内置官方指纹表（id+canonical hash），JS 自报 source=official 不算数
  ok(/OFFICIAL_PACK_HASHES|officialPackHash/.test(java), 'P0 原生官方包指纹表存在');
  const M = loadModule();
  for (const p of M.spOfficialPacks()) {
    const h = sha(M.spCanonicalJson(p));
    ok(java.includes(h), 'P0 官方指纹与 JS 官方包一致 ' + p.id);
  }
  // bgCapable 与 bg.api 不一致时原生收紧（不只信顶层布尔）
  ok(/bgDeclared|effectiveBgCapable/.test(java), 'P0 原生 bg 声明一致性收紧函数');
}

// ---- P0-2 社区 tombstone 按 packId+version：旧版不卸新版 ----
{
  const M = loadModule();
  ok(typeof M.spVersionCompare === 'function', 'P0 spVersionCompare 存在');
  if (M.spVersionCompare) {
    ok(M.spVersionCompare('2.0.0', 1) > 0, 'P0 版本比较 semver>int 旧版');
    ok(M.spVersionCompare('2.0.0', 2) === 0, 'P0 版本比较 2.0.0==2');
    ok(M.spVersionCompare('1.0.0', '2.0.0') < 0, 'P0 版本比较 旧<新');
    ok(M.spVersionCompare('2.1.0', '2.0.9') > 0, 'P0 版本比较 分段');
  }
  ok(typeof M.spTombstoneApplies === 'function', 'P0 spTombstoneApplies 存在');
  if (M.spTombstoneApplies) {
    const entry = { pack: { id: 'demo-pack', version: '2.0.0' }, source: 'community' };
    ok(M.spTombstoneApplies(entry, { packId: 'demo-pack', version: 1 }) === false,
      'P0 旧版 tombstone 不卸新版');
    ok(M.spTombstoneApplies(entry, { packId: 'demo-pack', version: 2 }) === true,
      'P0 同版 tombstone 卸载');
    ok(M.spTombstoneApplies(entry, { packId: 'demo-pack', version: 3 }) === true,
      'P0 更新版 tombstone 卸载旧装');
    ok(M.spTombstoneApplies(entry, { packId: 'other', version: 9 }) === false,
      'P0 异 id tombstone 不卸');
    ok(M.spTombstoneApplies({ pack: entry.pack, source: 'local' },
      { packId: 'demo-pack', version: 9 }) === false, 'P0 非社区来源不被 tombstone 卸');
    ok(M.spTombstoneApplies(entry, { packId: 'demo-pack' }) === false,
      'P0 无版本 tombstone 不卸（fail-closed 防误杀）');
  }
}

// ---- P1 spec 信任起点：Java 按已同步包复核 allow/stationOrigins/downgraded/auth ----
{
  const java = src('native-patch/src/com/adcc/relaypreview/StationPackNative.java');
  const main = src('native-patch/src/com/adcc/relaypreview/MainActivity.java');
  ok(/verifySpecAgainstSynced|trustedSpec/.test(java), 'P1 Java spec 复核函数存在');
  ok(/verifySpecAgainstSynced|trustedSpec/.test(main), 'P1 spSessionFetch 走 spec 复核');
  ok(/SP_PACK_NOT_SYNCED|SP_SPEC_UNTRUSTED/.test(java), 'P1 未同步包 spec fail-closed');
  const rust = src('rust-core/src/stationpack.rs');
  ok(/station_origins/.test(rust) && /SP_CRED_HOST/.test(rust), 'P1 Rust stationOrigins 复核保留');
  // JS spec 自报 downgraded=false 不能让未签名包声明 cookie：原生以同步表为准（源码断言）
  ok(/entry\.optBoolean\("downgraded"/.test(java), 'P1 downgraded 取同步表不取 JS');
}

// ---- P1 detect 真匿名不注入 cookie ----
{
  const main = src('native-patch/src/com/adcc/relaypreview/MainActivity.java');
  ok(/spAnonymous|anonymous/.test(main.slice(main.indexOf('spSessionFetch'), main.indexOf('spSessionFetch') + 4000)),
    'P1 spSessionFetch 识别 anonymous');
  ok(/!spAnonymous/.test(main), 'P1 fetchInternal 匿名不注入 cookie');
  const java = src('native-patch/src/com/adcc/relaypreview/StationPackNative.java');
  ok(/detect/.test(java) && /anonymous/.test(java), 'P1 原生按包 detect 声明强制匿名（不信 JS 自报 false）');
  // JS detect 请求不带默认凭据头
  const M = loadModule();
  const pack = M.spValidateManifest(basePack(), { source: 'official' }).pack;
  let seen = null;
  const host = { origin: 'https://demo.example.com', origins: { site: 'https://demo.example.com' },
    trust: { downgraded: false },
    fetch: async (req) => { seen = req; return { status: 200, text: '{"ok":true}' }; } };
  const r = await M.spRunDetect(pack, host);
  ok(r.matched === true, 'P1 detect 匹配');
  ok(seen && seen.stationpack && seen.stationpack.anonymous === true, 'P1 detect spec anonymous=true');
  ok(seen && !Object.keys(seen.headers).some((k) => /authorization|cookie/i.test(k)),
    'P1 detect 不带凭据头');
}

// ---- P1 spUnsupported 下沉 ACT/ckPageAct 直达路径 ----
{
  const m04 = src('web/src/modules/04-checkin-engine.js');
  const ckPageAct = m04.slice(m04.indexOf('async function ckPageAct'), m04.indexOf('async function ckPageAct') + 4500);
  ok(/spUnsupported/.test(ckPageAct), 'P1 ckPageAct 直达路径拦截 spUnsupported');
  ok(ckPageAct.indexOf('spUnsupported') < ckPageAct.indexOf('ckMarkSubmitted'),
    'P1 ckPageAct 拦截在落守卫之前（未提交不落戳）');
  const main = src('native-patch/src/com/adcc/relaypreview/MainActivity.java');
  ok(/spUnsupported/.test(main), 'P1 ACT_JS 下沉 spUnsupported 拦截');
}

// ---- P1 listedHash 原生核对 + 落盘重载重验社区条目 ----
{
  const java = src('native-patch/src/com/adcc/relaypreview/StationPackNative.java');
  ok(/listedHash/.test(java.slice(java.indexOf('loadSyncedPacks'))),
    'P1 loadSyncedPacks 重验社区 listedHash');
  ok(/listedPack/.test(java), 'P1 原生核对 listedPack 原包哈希+等价');
  const M = loadModule();
  // 社区包归一化后 listedHash 仍可核对：安装保留 listedPack 原包
  const raw = basePack({ id: 'comm-pack', match: { domains: ['demo.example.com'],
    origins: { api: ['api.demo.example.com'] } } });
  const listedHash = sha(M.spCanonicalJson(raw));
  M.MuseBridge = { spHashPackSync: (j) => sha(M.spCanonicalJson(JSON.parse(j))),
                   spSyncPacks: () => '{"ok":true}' };
  const inst = M.spCommunityInstall(JSON.parse(JSON.stringify(raw)), listedHash);
  ok(inst.ok, 'P1 社区包安装成功（归一化 domains 并集）');
  const entry = M.spListPacks().find((e) => e.pack.id === 'comm-pack');
  ok(entry && entry.pack.match.domains.includes('api.demo.example.com'), 'P1 归一化并集生效');
  const saved = JSON.parse(M.__store.relayStationPacks || '{"installed":[]}');
  const savedEntry = (saved.installed || []).find((e) => e.pack && e.pack.id === 'comm-pack');
  ok(savedEntry && savedEntry.listedPack && sha(M.spCanonicalJson(savedEntry.listedPack)) === listedHash,
    'P1 落盘保留 listedPack 原包供重验');
  // 篡改落盘 pack（改 pipeline 路径）后重载必须降级
  if (savedEntry) {
    savedEntry.pack.checkin.pipeline[0].request.path = '/evil';
    M.__store.relayStationPacks = JSON.stringify(saved);
    M.spResetRegistryForTest();
    const re = M.spListPacks().find((e) => e.pack.id === 'comm-pack');
    ok(re && re.trust.downgraded === true, 'P1 落盘篡改 pack 重载降级');
  }
}

// ---- P1 TierA/B bgAllowed 判断源统一原生同步表 + bgVerdict 剥 already ----
{
  const java = src('native-patch/src/com/adcc/relaypreview/StationPackNative.java');
  ok(/applyNativeBgState|nativeBgState/.test(java), 'P1 原生 bg 状态统一入口');
  const kit = src('native-patch/src/com/adcc/relaypreview/MirrorNativeKit.java');
  ok(/applyNativeBgState|nativeBgState/.test(kit), 'P1 TierA/B 后台执行前以原生同步表覆盖 JS bgAllowed');
  const main = src('native-patch/src/com/adcc/relaypreview/MainActivity.java');
  ok(/spBgStateSync/.test(main), 'P1 spBgStateSync 桥存在');
  ok(src('native-patch/src/com/adcc/relaypreview/BridgeRegistry.java').includes('MainActivity.spBgStateSync'),
    'P1 spBgStateSync 桥登记');
  // JS：有桥时 bgMeta/bgVerdict 以原生为准（JS 自报 bgAllowed=true 被原生 false 覆盖）
  const M = loadModule();
  M.MuseBridge = {
    spSyncPacks: () => '{"ok":true}',
    spBgStateSync: () => JSON.stringify({ found: true, bgAllowed: false, downgraded: true, mode: 'api' }),
  };
  const pack = M.spValidateManifest(basePack(), { source: 'official' }).pack;
  const meta = M.spBgMetaForStation({ id: 's1', siteUrl: 'https://demo.example.com', pluginId: 'demo-pack' },
    { pack, source: 'official', trust: { downgraded: false } });
  ok(meta.plugin.bgAllowed === false && meta.plugin.downgraded === true,
    'P1 JS bgMeta 以原生同步表为准');
  const verdict = M.spBgVerdictPolicy({ outcome: 'already', checkinDone: true,
    plugin: { id: 'demo-pack', bgAllowed: true, downgraded: false } });
  ok(verdict.accept === false, 'P1 JS bgVerdict 原生降级拒绝 already');
  const m09 = src('web/src/modules/09-native-ops-backup.js');
  ok(/already/.test(m09.slice(m09.indexOf('spBgVerdictPolicy(up)'), m09.indexOf('spBgVerdictPolicy(up)') + 700)),
    'P1 09 bgVerdict 拒绝时剥 already');
}

console.log(`final-p0: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
