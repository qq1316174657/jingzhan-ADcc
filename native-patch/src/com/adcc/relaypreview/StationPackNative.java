package com.adcc.relaypreview;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;

/**
 * Phase2 站型包原生层：代注取值、manifest 同步、规范化哈希、后台裁定。
 *
 * 红线（Q）：cookie/localStorage/userInput 的值永不回 JS；只按 spec 声明的
 * 精确 key 从账号快照/加密快照/vault 取值，交给 Rust 代注。缺值 fail-closed
 * 不发请求；CRLF 拒；未签名降级包禁声明三来源。userInput 值只进 vault，
 * 不进 pluginVars/备份/日志。
 */
public final class StationPackNative {
    private StationPackNative() {}

    public static final String KEY_SP_PACKS = "sp_packs_v2";
    private static final String ACCT_COOKIE_PREFS = "relay_acct_cookies";

    public static final class SpException extends Exception {
        public final String code;
        public SpException(String code, String msg) {
            super(msg);
            this.code = code;
        }
    }

    public static String userInputVaultKey(String acctKey, String packId, String varKey) {
        return "spui:" + acctKey + ":" + packId + ":" + varKey;
    }

    private static boolean exactKeyOk(String key) {
        return key != null && key.matches("^[A-Za-z0-9_][A-Za-z0-9_.\\-]{0,63}$");
    }

    private static String requireClean(String name, String value, boolean optional)
            throws SpException {
        if (value == null || value.length() == 0) {
            if (optional) return null;
            throw new SpException("SP_AUTH_MISSING", "SP_AUTH_MISSING: " + name);
        }
        if (value.indexOf('\r') >= 0 || value.indexOf('\n') >= 0) {
            throw new SpException("SP_CRLF", "SP_CRLF: " + name);
        }
        return value;
    }

    /**
     * 按 spec.auth 固定映射取值。返回 {varName: value}，只给 Rust 代注，
     * 调用方不得回 JS、不得写日志。session 缺值可空（cookie 携带），
     * 其余缺值抛 SpException，请求不发出。
     */
    public static JSONObject resolveAuthValues(Context ctx, JSONObject spec, String acctKey)
            throws SpException {
        JSONObject out = new JSONObject();
        if (ctx == null || spec == null || !MirrorNativeKit.isValidAcctKey(acctKey)) {
            throw new SpException("SP_ACCT", "SP_ACCT: acctKey 无效");
        }
        boolean downgraded = spec.optBoolean("downgraded", true);
        String packId = spec.optString("packId", "");
        String stationOrigin = "";
        JSONArray origins = spec.optJSONArray("stationOrigins");
        if (origins != null && origins.length() > 0) stationOrigin = origins.optString(0, "");
        JSONObject auth = spec.optJSONObject("auth");
        if (auth == null) return out;

        JSONObject cred = null;
        Iterator<String> names = auth.keys();
        while (names.hasNext()) {
            String name = names.next();
            JSONObject decl = auth.optJSONObject(name);
            if (decl == null) continue;
            String source = decl.optString("source", "");
            String key = decl.optString("key", "");
            boolean optional = decl.optBoolean("optional", "session".equals(source));
            boolean nativeThree = "cookie".equals(source)
                    || "localStorage".equals(source) || "userInput".equals(source);
            if (nativeThree && downgraded) {
                throw new SpException("SP_UNSIGNED_NATIVE_AUTH",
                        "SP_UNSIGNED_NATIVE_AUTH: 未签名包禁 " + source);
            }
            if (nativeThree && !exactKeyOk(key)) {
                throw new SpException("SP_NATIVE_KEY", "SP_NATIVE_KEY: " + name);
            }
            String value = null;
            try {
                if ("session".equals(source) || "token".equals(source)
                        || "userId".equals(source) || "apiKey".equals(source)) {
                    if (cred == null) {
                        String raw = MirrorNativeKit.storeGet(ctx, "cred_" + acctKey);
                        cred = (raw != null && raw.length() > 2)
                                ? new JSONObject(raw) : new JSONObject();
                    }
                    if ("session".equals(source)) {
                        value = firstNonEmpty(cred, "webToken", "webAccessToken");
                    } else if ("token".equals(source)) {
                        value = firstNonEmpty(cred, "token", "accessToken");
                    } else if ("userId".equals(source)) {
                        value = firstNonEmpty(cred, "userId", "webUserId");
                    } else {
                        value = firstNonEmpty(cred, "apiKey");
                        if (value.length() == 0) {
                            JSONArray keys = cred.optJSONArray("keys");
                            if (keys == null || keys.length() == 0) keys = cred.optJSONArray("apiKeys");
                            if (keys != null && keys.length() > 0) {
                                Object k0 = keys.opt(0);
                                if (k0 instanceof String) value = (String) k0;
                                else if (k0 instanceof JSONObject) {
                                    value = firstNonEmpty((JSONObject) k0, "key", "apiKey", "token");
                                }
                            }
                        }
                    }
                } else if ("cookie".equals(source)) {
                    value = cookieSnapshotValue(ctx, stationOrigin, acctKey, key);
                } else if ("localStorage".equals(source)) {
                    value = localStorageSnapshotValue(ctx, stationOrigin, acctKey, key);
                } else if ("userInput".equals(source)) {
                    value = MirrorNativeKit.vaultRead(ctx,
                            userInputVaultKey(acctKey, packId, key));
                    if (value == null || value.length() == 0) {
                        throw new SpException("SP_USER_INPUT_REQUIRED",
                                "SP_USER_INPUT_REQUIRED: " + name);
                    }
                } else {
                    throw new SpException("SP_AUTH_SOURCE", "SP_AUTH_SOURCE: " + source);
                }
            } catch (SpException e) {
                throw e;
            } catch (Exception e) {
                value = null;
            }
            String clean = requireClean(name, value, optional);
            if (clean != null) {
                try { out.put(name, clean); }
                catch (Exception e) {
                    throw new SpException("SP_AUTH", "SP_AUTH: " + name);
                }
            }
        }
        return out;
    }

    private static String firstNonEmpty(JSONObject obj, String... keys) {
        if (obj == null) return "";
        for (String k : keys) {
            Object v = obj.opt(k);
            if (v instanceof Number) return String.valueOf(v);
            String s = obj.optString(k, "");
            if (s != null && s.length() > 0 && !"null".equals(s)) return s;
        }
        return "";
    }

    /** cookie 精确 key：只读该账号该源快照，不枚举、不回 JS。 */
    public static String cookieSnapshotValue(Context ctx, String origin,
                                             String acctKey, String cookieName) {
        try {
            String norm = MirrorNativeKit.originOfUrl(origin);
            if (norm.length() == 0 || !exactKeyOk(cookieName)) return null;
            SharedPreferences sp = ctx.getApplicationContext()
                    .getSharedPreferences(ACCT_COOKIE_PREFS, Context.MODE_PRIVATE);
            String prefKey = "ck|" + norm + "|" + acctKey;
            synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
                String raw = MirrorNativeKit.decryptAndMigratePref(
                        ctx, sp, prefKey, sp.getString(prefKey, null));
                if (raw == null || raw.length() <= 2) return null;
                JSONObject obj = new JSONObject(raw);
                String v = obj.optString(cookieName, "");
                return v.length() > 0 ? v : null;
            }
        } catch (Exception e) {
            return null;
        }
    }

    /** 账号 cookie 快照整串（只给 Rust 后台 pipeline，不回 JS）。 */
    public static String cookieHeader(Context ctx, String origin, String acctKey) {
        try {
            String norm = MirrorNativeKit.originOfUrl(origin);
            if (norm.length() == 0) return "";
            SharedPreferences sp = ctx.getApplicationContext()
                    .getSharedPreferences(ACCT_COOKIE_PREFS, Context.MODE_PRIVATE);
            String prefKey = "ck|" + norm + "|" + acctKey;
            synchronized (MirrorNativeKit.COOKIE_VAULT_LOCK) {
                String raw = MirrorNativeKit.decryptAndMigratePref(
                        ctx, sp, prefKey, sp.getString(prefKey, null));
                if (raw == null || raw.length() <= 2) return "";
                JSONObject obj = new JSONObject(raw);
                StringBuilder sb = new StringBuilder();
                Iterator<String> it = obj.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    String v = obj.optString(k, "");
                    if (k.length() == 0 || v.length() == 0) continue;
                    if (sb.length() > 0) sb.append("; ");
                    sb.append(k).append('=').append(v);
                }
                return sb.toString();
            }
        } catch (Exception e) {
            return "";
        }
    }

    /** localStorage 精确 key：加密快照 pairs（对象或 [[k,v]] 两形态）。 */
    public static String localStorageSnapshotValue(Context ctx, String origin,
                                                   String acctKey, String lsKey) {
        try {
            if (!exactKeyOk(lsKey)) return null;
            String raw = MirrorNativeKit.getAcctLs(ctx, origin, acctKey);
            if (raw == null || raw.length() <= 2) return null;
            String t = raw.trim();
            if (t.startsWith("{")) {
                JSONObject obj = new JSONObject(t);
                String v = obj.optString(lsKey, "");
                return v.length() > 0 ? v : null;
            }
            if (t.startsWith("[")) {
                JSONArray arr = new JSONArray(t);
                for (int i = 0; i < arr.length(); i++) {
                    JSONArray pair = arr.optJSONArray(i);
                    if (pair != null && pair.length() >= 2
                            && lsKey.equals(pair.optString(0, ""))) {
                        String v = pair.optString(1, "");
                        return v.length() > 0 ? v : null;
                    }
                    JSONObject item = arr.optJSONObject(i);
                    if (item != null && lsKey.equals(item.optString("key", ""))) {
                        String v = item.optString("value", "");
                        return v.length() > 0 ? v : null;
                    }
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    /** 规范化 JSON（键排序递归），与 JS spCanonicalJson / Rust canonical_json 同口径。 */
    public static String canonicalJson(Object value) {
        StringBuilder sb = new StringBuilder();
        writeCanonical(value, sb);
        return sb.toString();
    }

    private static void writeCanonical(Object value, StringBuilder sb) {
        try {
            if (value == null || value == JSONObject.NULL) {
                sb.append("null");
            } else if (value instanceof JSONObject) {
                JSONObject obj = (JSONObject) value;
                List<String> keys = new ArrayList<String>();
                Iterator<String> it = obj.keys();
                while (it.hasNext()) keys.add(it.next());
                Collections.sort(keys);
                sb.append('{');
                boolean first = true;
                for (String k : keys) {
                    if (!first) sb.append(',');
                    first = false;
                    sb.append(jsQuote(k)).append(':');
                    writeCanonical(obj.opt(k), sb);
                }
                sb.append('}');
            } else if (value instanceof JSONArray) {
                JSONArray arr = (JSONArray) value;
                sb.append('[');
                for (int i = 0; i < arr.length(); i++) {
                    if (i > 0) sb.append(',');
                    writeCanonical(arr.opt(i), sb);
                }
                sb.append(']');
            } else if (value instanceof Number) {
                sb.append(jsNumber(((Number) value).doubleValue()));
            } else if (value instanceof Boolean) {
                sb.append(String.valueOf(value));
            } else {
                sb.append(jsQuote(String.valueOf(value)));
            }
        } catch (Exception e) {
            sb.append("null");
        }
    }

    /** JS JSON.stringify 字符串格式（canonical 跨端同口径）。
     *  禁用 JSONObject.quote：Android org.json 把每个 '/' 转义成
     *  "\/"，与 JS/Rust/Node canonical 不一致，含路径的模板/包
     *  哈希全对不上（2026-12-25 真机 12 模板校验未过真因）。 */
    static String jsQuote(String s) {
        if (s == null) return "\"\"";
        StringBuilder sb = new StringBuilder(s.length() + 2);
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\b': sb.append("\\b"); break;
                case '\f': sb.append("\\f"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) sb.append(String.format(Locale.US, "\\u%04x", (int) c));
                    else sb.append(c);
            }
        }
        return sb.append('"').toString();
    }

    /** JS JSON.stringify 数字格式（canonical 跨端同口径：0.000002 不写 2.0E-6）。 */
    static String jsNumber(double d) {
        if (Double.isNaN(d) || Double.isInfinite(d)) return "null";
        if (d == 0) return "0";
        double abs = Math.abs(d);
        if (abs >= 1e-6 && abs < 1e21) {
            return java.math.BigDecimal.valueOf(d).stripTrailingZeros().toPlainString();
        }
        String raw = String.valueOf(d); // 如 2.0E-7 / 1.0E21
        int e = raw.indexOf('E');
        if (e < 0) return raw;
        String mant = raw.substring(0, e);
        if (mant.endsWith(".0")) mant = mant.substring(0, mant.length() - 2);
        int exp = Integer.parseInt(raw.substring(e + 1));
        return mant + "e" + (exp >= 0 ? "+" + exp : String.valueOf(exp));
    }

    public static String sha256Hex(String text) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) sb.append(String.format(Locale.US, "%02x", b & 0xff));
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    public static String packHashHex(JSONObject pack) {
        return sha256Hex(canonicalJson(pack));
    }


    /**
     * 内置官方包指纹（id -> canonical sha256，与 JS SP_OFFICIAL_PACKS
     * 逐字对应；改官方包必须同步更新此处，否则同步降级 fail-closed）。
     * JS 自报 source=official 不算数，只有指纹全等才算内置官方。
     */
    private static final java.util.Map<String, String> OFFICIAL_PACK_HASHES =
            new java.util.HashMap<String, String>();
    static {
        OFFICIAL_PACK_HASHES.put("official-chatgpt2api",
                "32699fd1a834dc7bfb2d84f2e32f316227f6ea697c3f064105b6fae59ae45754");
        OFFICIAL_PACK_HASHES.put("official-freegg-visit",
                "a8d0e5241bf086220731bbdeecad3ce51a1e57f5a9a71a0e3deccf0f8506155e");
        OFFICIAL_PACK_HASHES.put("official-agentrouter-relogin",
                "d09c13fa4f7cb46be9f422f070a30142e8c66845d389445d1fc71702da4fcafc");
        OFFICIAL_PACK_HASHES.put("official-omniai-page",
                "2c5ca7e193488a4c60b2eb0b96cd1870dc344de4f968af041d484072585c0081");
    }

    public static boolean isBuiltinOfficialPack(JSONObject pack) {
        if (pack == null) return false;
        String expect = OFFICIAL_PACK_HASHES.get(pack.optString("id", ""));
        return expect != null && expect.equals(packHashHex(pack));
    }

    public static boolean isOfficialPackId(String packId) {
        return packId != null && OFFICIAL_PACK_HASHES.containsKey(packId);
    }

    /**
     * bg 声明有效值：顶层 pack.bgCapable 为准（不是 checkin.bgCapable），
     * 且与 bg.<mode> 一致、页面/首访/可见型必须 false；不一致收紧为 false。
     */
    public static boolean bgDeclared(JSONObject pack) {
        if (pack == null || !pack.optBoolean("bgCapable", false)) return false;
        JSONObject checkin = pack.optJSONObject("checkin");
        String mode = checkin == null ? "" : checkin.optString("mode", "");
        if ("pipeline".equals(mode)) mode = "api";
        if ("page".equals(mode) || "visit".equals(mode) || "visible".equals(mode)) {
            return false;
        }
        if (!"api".equals(mode) && !"relogin".equals(mode)) return false;
        JSONObject bg = pack.optJSONObject("bg");
        if (bg != null && bg.has(mode) && !bg.optBoolean(mode, false)) return false;
        return true;
    }

    /** 包域名并集（match.domains + match.origins 各角色），与 JS spPackDomains 同口径。 */
    public static JSONArray packDomains(JSONObject pack) {
        JSONArray out = new JSONArray();
        try {
            JSONObject match = pack == null ? null : pack.optJSONObject("match");
            if (match == null) return out;
            JSONArray domains = match.optJSONArray("domains");
            if (domains != null) {
                for (int i = 0; i < domains.length(); i++) {
                    String d = domains.optString(i, "");
                    if (d.length() > 0 && !jsonArrayContains(out, d)) out.put(d);
                }
            }
            JSONObject origins = match.optJSONObject("origins");
            if (origins != null) {
                Iterator<String> roles = origins.keys();
                while (roles.hasNext()) {
                    JSONArray list = origins.optJSONArray(roles.next());
                    if (list == null) continue;
                    for (int i = 0; i < list.length(); i++) {
                        String d = list.optString(i, "");
                        if (d.length() > 0 && !jsonArrayContains(out, d)) out.put(d);
                    }
                }
            }
        } catch (Exception ignored) {}
        return out;
    }

    private static boolean jsonArrayContains(JSONArray arr, String v) {
        for (int i = 0; i < arr.length(); i++) {
            if (v.equals(arr.optString(i, ""))) return true;
        }
        return false;
    }

    /** 域名通配匹配（只一层子域，与 JS spHostMatchesDomains 同口径）。 */
    public static boolean hostMatchesDomains(JSONArray domains, String host) {
        if (domains == null || host == null) return false;
        String h = host.trim().toLowerCase(Locale.US);
        if (h.endsWith(".")) h = h.substring(0, h.length() - 1);
        if (h.length() == 0) return false;
        for (int i = 0; i < domains.length(); i++) {
            String pat = domains.optString(i, "").trim().toLowerCase(Locale.US);
            if (pat.startsWith("*.")) {
                String suffix = pat.substring(2);
                if (h.length() > suffix.length() + 1 && h.endsWith("." + suffix)) {
                    String left = h.substring(0, h.length() - suffix.length() - 1);
                    if (left.length() > 0 && left.indexOf('.') < 0) return true;
                }
            } else if (h.equals(pat)) {
                return true;
            }
        }
        return false;
    }

    private static final String[] SP_TOP_KEYS = {"schemaVersion", "id", "name", "version",
            "author", "description", "bgCapable", "bg", "permissions", "match", "auth",
            "metrics", "checkin", "evidence"};

    /**
     * listedPack（云端原包）与执行 pack 等价核对：只容忍 JS 归一化差异
     * （未知顶层字段剔除、match.domains 并集、priority 缺省 0、
     * checkin.mode pipeline->api），其余 canonical 全等。
     */
    public static boolean packEquivalentForTrust(JSONObject listed, JSONObject pack) {
        try {
            if (listed == null || pack == null) return false;
            JSONObject norm = new JSONObject(listed.toString());
            List<String> drop = new ArrayList<String>();
            Iterator<String> keys = norm.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                boolean known = false;
                for (String t : SP_TOP_KEYS) if (t.equals(k)) { known = true; break; }
                if (!known) drop.add(k);
            }
            for (String k : drop) norm.remove(k);
            JSONObject match = norm.optJSONObject("match");
            if (match != null) {
                match.put("domains", packDomains(norm));
                if (!match.has("priority")) match.put("priority", 0);
            }
            JSONObject checkin = norm.optJSONObject("checkin");
            if (checkin != null && "pipeline".equals(checkin.optString("mode", ""))) {
                checkin.put("mode", "api");
            }
            return canonicalJson(norm).equals(canonicalJson(pack));
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * 信任重判（sync 与落盘重载共用）：信封 Rust 验签 / 内置官方指纹 /
     * 社区 listedHash 对 listedPack 原包哈希全等且与执行 pack 等价。
     * 官方 id 非指纹包一律不验（防社区/本地冒用官方 id）。
     */
    static boolean verifyEntryTrust(JSONObject pack, JSONObject envelope, String source,
                                    String listedHash, JSONObject listedPack) {
        if (pack == null) return false;
        String packId = pack.optString("id", "");
        if (isOfficialPackId(packId)) return isBuiltinOfficialPack(pack);
        if (envelope != null) {
            try {
                JSONObject envPack = envelope.optJSONObject("pack");
                if (envPack == null || !packEquivalentForTrust(envPack, pack)) return false;
                String verdict = RustCoreBridge.invoke(
                        "stationpack_verify", envelope.toString());
                return new JSONObject(verdict).optBoolean("ok", false);
            } catch (Exception e) {
                return false;
            }
        }
        if ("community".equals(source)) {
            // Security: self-asserted JS source="community" + listedHash has no cryptographic
            // trust root (JS can compute packHashHex itself). Require an Ed25519-signed envelope
            // (handled above) to grant verified=true / bgAllowed=true / native-three auth.
            // Keep integrity check for logging only, always fail-closed to downgraded=true.
            if (listedHash == null || listedHash.length() != 64) return false;
            boolean hashIntact = (listedPack != null)
                    ? (listedHash.equals(packHashHex(listedPack)) && packEquivalentForTrust(listedPack, pack))
                    : listedHash.equals(packHashHex(pack));
            if (!hashIntact) return false;
            return false;
        }
        return false;
    }

    /** 未支持页面原语（与 JS SP_PAGE_UNSUPPORTED 同表），原生从同步包派生。 */
    public static JSONArray unsupportedPrimitives(JSONObject pack) {
        JSONArray out = new JSONArray();
        try {
            JSONObject checkin = pack == null ? null : pack.optJSONObject("checkin");
            JSONArray steps = checkin == null ? null
                    : checkin.optJSONArray("fallbackPageSteps");
            if (steps == null) return out;
            String[] unsupported = {"input", "dismissModal", "waitSelector",
                    "waitNetwork", "readText", "extractKeys"};
            for (int i = 0; i < steps.length(); i++) {
                JSONObject step = steps.optJSONObject(i);
                if (step == null) continue;
                String doing = step.optString("do", "");
                for (String u : unsupported) {
                    if (u.equals(doing) && !jsonArrayContains(out, u)) out.put(u);
                }
            }
        } catch (Exception ignored) {}
        return out;
    }

    /**
     * TierB manifest 原生同步：JS 传 [{pack, envelope?, source, listedHash?}]，
     * 原生重判信任（信封 Rust 验签 / 社区 listedHash 与本地哈希全等），
     * 未验一律 downgraded 且 bgAllowed=false，不信 JS 自报布尔。
     * 落加密 pref，供后台读取。返回 {ok,total,bgAllowed} 摘要（无凭据）。
     */
    public static String syncPacks(Context ctx, String packsJson) {
        try {
            JSONArray input = new JSONArray(packsJson == null ? "[]" : packsJson);
            JSONArray stored = new JSONArray();
            int bgAllowedCount = 0;
            for (int i = 0; i < input.length() && i < 64; i++) {
                JSONObject item = input.optJSONObject(i);
                if (item == null) continue;
                JSONObject pack = item.optJSONObject("pack");
                if (pack == null || pack.optString("id", "").length() == 0) continue;
                String source = item.optString("source", "local");
                JSONObject envelope = item.optJSONObject("envelope");
                String listedHash = item.optString("listedHash", "");
                JSONObject listedPack = item.optJSONObject("listedPack");
                boolean verified = verifyEntryTrust(
                        pack, envelope, source, listedHash, listedPack);
                boolean downgraded = !verified;
                // P0：bgCapable 在包顶层（pack.bgCapable），不是 checkin.bgCapable；
                // 官方内置包靠指纹 verified，不再同步降级致 TierB 永不触发。
                boolean bgAllowed = verified && bgDeclared(pack);
                if (bgAllowed) bgAllowedCount++;
                JSONObject entry = new JSONObject();
                entry.put("pack", pack);
                if (envelope != null) entry.put("envelope", envelope);
                if (listedPack != null) entry.put("listedPack", listedPack);
                entry.put("listedHash", listedHash);
                entry.put("source", source);
                entry.put("verified", verified);
                entry.put("downgraded", downgraded);
                entry.put("bgAllowed", bgAllowed);
                entry.put("hash", packHashHex(pack));
                stored.put(entry);
            }
            boolean committed = MirrorNativeKit.nativePrefs(ctx).edit()
                    .putString(KEY_SP_PACKS,
                            MirrorNativeKit.encryptPrefValue(ctx, stored.toString()))
                    .commit();
            JSONObject out = new JSONObject();
            out.put("ok", committed);
            out.put("total", stored.length());
            out.put("bgAllowed", bgAllowedCount);
            return out.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"sp_sync_failed\"}";
        }
    }

    /** 后台读取同步包；落盘重载时信封重验，验不过降级 bg 关。 */
    public static JSONArray loadSyncedPacks(Context ctx) {
        try {
            SharedPreferences sp = MirrorNativeKit.nativePrefs(ctx);
            String raw = MirrorNativeKit.decryptAndMigratePref(
                    ctx, sp, KEY_SP_PACKS, sp.getString(KEY_SP_PACKS, null));
            if (raw == null || raw.length() <= 2) return new JSONArray();
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject entry = arr.optJSONObject(i);
                if (entry == null) continue;
                // 落盘重载全量重验：信封/官方指纹/社区 listedHash 对
                // listedPack 原包哈希+等价，verified/downgraded/bgAllowed
                // 一律重算，不信落盘自报布尔（改 pref 冒充已验无效）。
                JSONObject pack = entry.optJSONObject("pack");
                boolean verified = verifyEntryTrust(pack,
                        entry.optJSONObject("envelope"),
                        entry.optString("source", "local"),
                        entry.optString("listedHash", ""),
                        entry.optJSONObject("listedPack"));
                entry.put("verified", verified);
                entry.put("downgraded", !verified);
                entry.put("bgAllowed", verified && bgDeclared(pack));
                if (pack != null) entry.put("hash", packHashHex(pack));
            }
            return arr;
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    public static JSONObject findSyncedPack(Context ctx, String packId) {
        JSONArray arr = loadSyncedPacks(ctx);
        for (int i = 0; i < arr.length(); i++) {
            JSONObject entry = arr.optJSONObject(i);
            if (entry == null) continue;
            JSONObject pack = entry.optJSONObject("pack");
            if (pack != null && packId != null && packId.equals(pack.optString("id", ""))) {
                return entry;
            }
        }
        return null;
    }


    /**
     * spec 信任起点复核：JS 自报 allow/stationOrigins/downgraded/auth
     * 一律不采信，全部按已同步包（原生重判信任后的条目）派生：
     * allow=包域名并集、downgraded=同步表、auth=包 auth.vars 声明、
     * stationOrigins 只留 https 且 host 命中包域名的源。
     * detect 请求（method+path 与包 match.detect 声明全等且未声明
     * authenticated）强制 anonymous=true，真匿名不注入 cookie。
     * 包未同步 fail-closed（SP_PACK_NOT_SYNCED），不回落 JS 自报。
     */
    public static JSONObject verifySpecAgainstSynced(Context ctx, JSONObject jsSpec,
                                                     String url, String method)
            throws SpException {
        String packId = jsSpec == null ? "" : jsSpec.optString("packId", "");
        JSONObject entry = packId.length() == 0 ? null : findSyncedPack(ctx, packId);
        if (entry == null) {
            throw new SpException("SP_PACK_NOT_SYNCED",
                    "SP_PACK_NOT_SYNCED: 站型包未同步原生表，spec 不采信 JS 自报");
        }
        JSONObject pack = entry.optJSONObject("pack");
        if (pack == null) {
            throw new SpException("SP_SPEC_UNTRUSTED", "SP_SPEC_UNTRUSTED: 同步包缺失");
        }
        try {
            JSONObject spec = new JSONObject();
            spec.put("v", 2);
            spec.put("packId", packId);
            JSONArray allow = packDomains(pack);
            spec.put("allow", allow);
            JSONArray stationOrigins = new JSONArray();
            JSONArray jsOrigins = jsSpec.optJSONArray("stationOrigins");
            if (jsOrigins != null) {
                for (int i = 0; i < jsOrigins.length(); i++) {
                    String origin = MirrorNativeKit.originOfUrl(jsOrigins.optString(i, ""));
                    if (!origin.startsWith("https://")) continue;
                    String host = MirrorNativeKit.hostOfUrl(origin);
                    if (hostMatchesDomains(allow, host)
                            && !jsonArrayContains(stationOrigins, origin)) {
                        stationOrigins.put(origin);
                    }
                }
            }
            spec.put("stationOrigins", stationOrigins);
            JSONObject auth = new JSONObject();
            JSONObject vars = pack.optJSONObject("auth") != null
                    ? pack.optJSONObject("auth").optJSONObject("vars") : null;
            if (vars != null) {
                Iterator<String> names = vars.keys();
                while (names.hasNext()) {
                    String name = names.next();
                    JSONObject decl = vars.optJSONObject(name);
                    if (decl == null) continue;
                    JSONObject out = new JSONObject();
                    out.put("source", decl.optString("source", ""));
                    if (decl.optString("key", "").length() > 0) {
                        out.put("key", decl.optString("key", ""));
                    }
                    if (decl.optString("label", "").length() > 0) {
                        out.put("label", decl.optString("label", ""));
                    }
                    if ("session".equals(decl.optString("source", ""))) {
                        out.put("optional", true);
                    }
                    auth.put(name, out);
                }
            }
            spec.put("auth", auth);
            boolean anonymous = jsSpec.optBoolean("anonymous", false);
            // detect 真匿名：按包声明判定，不信 JS 自报 anonymous=false
            JSONObject match = pack.optJSONObject("match");
            JSONObject detect = match == null ? null : match.optJSONObject("detect");
            if (detect != null && !detect.optBoolean("authenticated", false)) {
                JSONObject detReq = detect.optJSONObject("request");
                String detMethod = detReq == null ? "GET"
                        : detReq.optString("method", "GET").toUpperCase(Locale.US);
                String detPath = detReq == null ? "" : detReq.optString("path", "");
                String reqMethod = method == null || method.length() == 0
                        ? "GET" : method.toUpperCase(Locale.US);
                if (detPath.length() > 0 && detMethod.equals(reqMethod)
                        && detPath.equals(urlPathOf(url))) {
                    anonymous = true;
                }
            }
            spec.put("anonymous", anonymous);
            spec.put("carriesAuth", jsSpec.optBoolean("carriesAuth", false));
            spec.put("downgraded", entry.optBoolean("downgraded", true));
            JSONArray nativeAuth = new JSONArray();
            if (vars != null) {
                Iterator<String> names = vars.keys();
                while (names.hasNext()) {
                    String name = names.next();
                    JSONObject decl = vars.optJSONObject(name);
                    if (decl == null) continue;
                    String source = decl.optString("source", "");
                    if ("cookie".equals(source) || "localStorage".equals(source)
                            || "userInput".equals(source)) {
                        JSONObject na = new JSONObject();
                        na.put("name", name);
                        na.put("source", source);
                        na.put("key", decl.optString("key", ""));
                        na.put("label", decl.optString("label", name));
                        nativeAuth.put(na);
                    }
                }
            }
            spec.put("nativeAuth", nativeAuth);
            return spec;
        } catch (Exception e) {
            throw new SpException("SP_SPEC_UNTRUSTED", "SP_SPEC_UNTRUSTED: spec 复核失败");
        }
    }

    private static String urlPathOf(String url) {
        try {
            String path = new java.net.URI(url == null ? "" : url).getPath();
            return path == null ? "" : path;
        } catch (Exception e) {
            return "";
        }
    }

    /**
     * TierA/B bgAllowed 判断源统一原生同步表：按 packId 查同步条目，
     * 返回 {found,bgAllowed,downgraded,verified,mode,source,unsupported}。
     * 未找到 found=false 且 bgAllowed=false（fail-closed）。
     */
    public static JSONObject nativeBgState(Context ctx, String packId) {
        JSONObject out = new JSONObject();
        try {
            JSONObject entry = packId == null || packId.length() == 0
                    ? null : findSyncedPack(ctx, packId);
            if (entry == null) {
                out.put("found", false);
                out.put("bgAllowed", false);
                out.put("downgraded", true);
                return out;
            }
            JSONObject pack = entry.optJSONObject("pack");
            JSONObject checkin = pack == null ? null : pack.optJSONObject("checkin");
            out.put("found", true);
            out.put("bgAllowed", entry.optBoolean("bgAllowed", false));
            out.put("downgraded", entry.optBoolean("downgraded", true));
            out.put("verified", entry.optBoolean("verified", false));
            out.put("mode", checkin == null ? "" : checkin.optString("mode", ""));
            out.put("source", entry.optString("source", "local"));
            out.put("unsupported", unsupportedPrimitives(pack));
        } catch (Exception ignored) {}
        return out;
    }

    /**
     * 后台执行前把 bgMeta plugin 的 bgAllowed/downgraded/mode/unsupported
     * 覆盖为原生同步表口径（JS 自报只留 id/hint/pagePath 展示字段）。
     * 同步表无此包时 bgAllowed=false、downgraded=true。
     */
    public static void applyNativeBgState(Context ctx, JSONObject st) {
        try {
            if (st == null) return;
            JSONObject plugin = st.optJSONObject("plugin");
            if (plugin == null) return;
            JSONObject state = nativeBgState(ctx, plugin.optString("id", ""));
            plugin.put("bgAllowed", state.optBoolean("bgAllowed", false));
            plugin.put("downgraded", state.optBoolean("downgraded", true));
            if (state.optBoolean("found", false)) {
                plugin.put("mode", state.optString("mode", plugin.optString("mode", "")));
                plugin.put("unsupported", state.optJSONArray("unsupported"));
            }
        } catch (Exception ignored) {}
    }

    /**
     * 后台裁定策略门（与 JS spBgVerdictPolicy 同口径）：降级包/未开后台的
     * done/already 自报不落戳；失效信号回传 App 记账。
     * 返回 {accept, invalidate}。
     */
    public static JSONObject bgVerdictPolicy(JSONObject up) {
        JSONObject out = new JSONObject();
        try {
            if (up == null) {
                out.put("accept", true);
                out.put("invalidate", false);
                return out;
            }
            JSONObject plugin = up.optJSONObject("plugin");
            boolean invalidated = up.optBoolean("spInvalidated", false)
                    || (plugin != null && plugin.optBoolean("invalidated", false));
            if (invalidated) {
                out.put("accept", false);
                out.put("invalidate", true);
                return out;
            }
            String outcome = up.optString("outcome", "");
            boolean doneLike = up.optBoolean("checkinDone", false)
                    || "done".equals(outcome) || "already".equals(outcome)
                    || "checked-in".equals(outcome);
            boolean downgraded = plugin != null && plugin.optBoolean("downgraded", false);
            boolean bgOff = plugin != null && plugin.has("bgAllowed")
                    && !plugin.optBoolean("bgAllowed", false);
            out.put("accept", !(doneLike && (downgraded || bgOff)));
            out.put("invalidate", false);
        } catch (Exception ignored) {}
        return out;
    }
}
